import { randomUUID } from 'node:crypto';
import type { HttpMethod } from '@qa/contracts';
import { redactHeaders, redactText, redactUrl } from '@qa/evidence';
import { load as loadYaml } from 'js-yaml';

const SUPPORTED_METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const EXTERNAL_REF_RE = /^(https?:|file:|ftp:|data:|\/\/)/i;
const SENSITIVE_KEY_RE = /^(authorization|cookie|set-cookie|x-api-key|x-auth-token|proxy-authorization|.*token.*|.*secret.*|.*password.*|.*api[-_]?key.*)$/i;

export interface ParsedOpenApiEndpoint {
  method: HttpMethod;
  path: string;
  summary: string;
  operationId: string | null;
  responseSchema: Record<string, unknown> | null;
}

export interface ParsedOpenApiSpec {
  specVersion: string;
  title: string;
  version: string;
  servers: string[];
  endpoints: ParsedOpenApiEndpoint[];
}

export interface PostmanHeader {
  key: string;
  value: string;
  disabled?: boolean;
}

export interface ImportedPostmanRequest {
  name: string;
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  queryParams: Record<string, string>;
  body: unknown;
}

export interface ParsedPostmanCollection {
  name: string;
  schema: string;
  requests: ImportedPostmanRequest[];
}

export interface ExportPostmanRequestInput {
  name: string;
  method: HttpMethod;
  url: string;
  headers?: Record<string, string>;
  queryParams?: Record<string, string>;
  body?: unknown;
}

export interface PostmanCollectionV21 {
  info: {
    _postman_id: string;
    name: string;
    schema: string;
  };
  item: Array<{
    name: string;
    request: {
      method: HttpMethod;
      header: PostmanHeader[];
      url: {
        raw: string;
        query?: Array<{ key: string; value: string }>;
      };
      body?: {
        mode: 'raw';
        raw: string;
        options?: { raw: { language: 'json' | 'text' } };
      };
    };
  }>;
}

function assertNoExternalRefs(node: unknown, path = '$'): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      assertNoExternalRefs(node[i], `${path}[${i}]`);
    }
    return;
  }

  const record = node as Record<string, unknown>;
  for (const [key, val] of Object.entries(record)) {
    if (key === '$ref' && typeof val === 'string') {
      const trimmed = val.trim();
      if (EXTERNAL_REF_RE.test(trimmed) || !trimmed.startsWith('#')) {
        throw new Error(`External $ref rejected for SSRF protection at ${path}.$ref: ${trimmed}`);
      }
    } else {
      assertNoExternalRefs(val, `${path}.${key}`);
    }
  }
}

function resolveLocalRef(
  root: Record<string, unknown>,
  ref: string,
  seen: Set<string>,
): Record<string, unknown> | null {
  if (!ref.startsWith('#/')) return null;
  if (seen.has(ref)) return null;
  const parts = ref
    .slice(2)
    .split('/')
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));

  let current: unknown = root;
  for (const part of parts) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) {
      return null;
    }
    current = (current as Record<string, unknown>)[part];
  }
  if (current === null || typeof current !== 'object' || Array.isArray(current)) {
    return null;
  }
  const nextSeen = new Set(seen);
  nextSeen.add(ref);
  return dereferenceLocalSchema(root, current as Record<string, unknown>, nextSeen);
}

function dereferenceLocalSchema(
  root: Record<string, unknown>,
  schema: Record<string, unknown>,
  seen = new Set<string>(),
): Record<string, unknown> {
  if (typeof schema.$ref === 'string') {
    const resolved = resolveLocalRef(root, schema.$ref, seen);
    if (resolved) return resolved;
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(schema)) {
    if (Array.isArray(val)) {
      out[key] = val.map((item) =>
        item !== null && typeof item === 'object' && !Array.isArray(item)
          ? dereferenceLocalSchema(root, item as Record<string, unknown>, seen)
          : item,
      );
    } else if (val !== null && typeof val === 'object') {
      out[key] = dereferenceLocalSchema(root, val as Record<string, unknown>, seen);
    } else {
      out[key] = val;
    }
  }
  return out;
}

function extractSuccessResponseSchema(
  root: Record<string, unknown>,
  operation: Record<string, unknown>,
): Record<string, unknown> | null {
  const responses = operation.responses;
  if (responses === null || typeof responses !== 'object' || Array.isArray(responses)) {
    return null;
  }
  const respMap = responses as Record<string, unknown>;
  const candidateKeys = ['200', '201', '202', '2XX', 'default'];
  const pickedKey =
    candidateKeys.find((k) => k in respMap) ??
    Object.keys(respMap).find((k) => k.startsWith('2'));

  if (!pickedKey) return null;
  let respObj = respMap[pickedKey];
  if (respObj === null || typeof respObj !== 'object' || Array.isArray(respObj)) {
    return null;
  }
  const respRecord = respObj as Record<string, unknown>;
  if (typeof respRecord.$ref === 'string') {
    const resolved = resolveLocalRef(root, respRecord.$ref, new Set());
    if (resolved) respObj = resolved;
  }

  const r = respObj as Record<string, unknown>;
  // OpenAPI 3.x: responses[code].content['application/json'].schema
  if (r.content !== null && typeof r.content === 'object' && !Array.isArray(r.content)) {
    const content = r.content as Record<string, unknown>;
    const jsonMedia =
      (content['application/json'] as Record<string, unknown> | undefined) ??
      (Object.entries(content).find(([mt]) => mt.toLowerCase().includes('json'))?.[1] as
        | Record<string, unknown>
        | undefined);
    if (jsonMedia && typeof jsonMedia.schema === 'object' && jsonMedia.schema !== null) {
      return dereferenceLocalSchema(root, jsonMedia.schema as Record<string, unknown>);
    }
  }

  // Swagger 2.0: responses[code].schema
  if (r.schema !== null && typeof r.schema === 'object' && !Array.isArray(r.schema)) {
    return dereferenceLocalSchema(root, r.schema as Record<string, unknown>);
  }

  return null;
}

export function parseOpenApiSpec(rawText: string): ParsedOpenApiSpec {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('OpenAPI specification input is empty');
  }

  let parsed: unknown;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    parsed = JSON.parse(trimmed);
  } else {
    parsed = loadYaml(trimmed);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('OpenAPI specification must parse to an object');
  }

  // SSRF protection: reject any external $ref before processing
  assertNoExternalRefs(parsed);

  const doc = parsed as Record<string, unknown>;
  const openapiVersion = typeof doc.openapi === 'string' ? doc.openapi : null;
  const swaggerVersion = typeof doc.swagger === 'string' ? doc.swagger : null;

  if (
    (!openapiVersion || !openapiVersion.startsWith('3.')) &&
    swaggerVersion !== '2.0'
  ) {
    throw new Error('Unsupported spec version: expected OpenAPI 3.x or Swagger 2.0');
  }

  const info =
    doc.info !== null && typeof doc.info === 'object' && !Array.isArray(doc.info)
      ? (doc.info as Record<string, unknown>)
      : {};
  const title = typeof info.title === 'string' ? info.title : 'Untitled API';
  const version = typeof info.version === 'string' ? info.version : '0.0.0';

  const servers: string[] = [];
  if (Array.isArray(doc.servers)) {
    for (const s of doc.servers) {
      if (s && typeof s === 'object' && typeof (s as Record<string, unknown>).url === 'string') {
        servers.push((s as Record<string, unknown>).url as string);
      }
    }
  } else if (typeof doc.host === 'string') {
    const schemes = Array.isArray(doc.schemes) && typeof doc.schemes[0] === 'string'
      ? doc.schemes[0]
      : 'https';
    const basePath = typeof doc.basePath === 'string' ? doc.basePath : '';
    servers.push(`${schemes}://${doc.host}${basePath}`);
  }

  const paths = doc.paths;
  if (paths === null || typeof paths !== 'object' || Array.isArray(paths)) {
    throw new Error('OpenAPI specification is missing a valid paths object');
  }

  const endpoints: ParsedOpenApiEndpoint[] = [];
  for (const [pathKey, pathItem] of Object.entries(paths as Record<string, unknown>)) {
    if (pathItem === null || typeof pathItem !== 'object' || Array.isArray(pathItem)) {
      continue;
    }
    for (const [methodKey, opValue] of Object.entries(pathItem as Record<string, unknown>)) {
      const upper = methodKey.toUpperCase() as HttpMethod;
      if (!SUPPORTED_METHODS.has(upper)) continue;
      if (opValue === null || typeof opValue !== 'object' || Array.isArray(opValue)) {
        continue;
      }
      const op = opValue as Record<string, unknown>;
      const summary =
        typeof op.summary === 'string'
          ? op.summary
          : typeof op.description === 'string'
            ? op.description
            : `${upper} ${pathKey}`;
      const operationId = typeof op.operationId === 'string' ? op.operationId : null;
      const responseSchema = extractSuccessResponseSchema(doc, op);
      endpoints.push({
        method: upper,
        path: pathKey,
        summary,
        operationId,
        responseSchema,
      });
    }
  }

  return {
    specVersion: openapiVersion ?? swaggerVersion ?? 'unknown',
    title,
    version,
    servers,
    endpoints,
  };
}

function sanitizeHeadersRecord(headers: Record<string, string>): Record<string, string> {
  const base = redactHeaders(headers);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactText(v);
    }
  }
  return out;
}

function extractPostmanUrl(rawOrObj: unknown): { url: string; queryParams: Record<string, string> } {
  const queryParams: Record<string, string> = {};
  if (typeof rawOrObj === 'string') {
    const cleanUrl = redactUrl(rawOrObj);
    try {
      const parsed = new URL(cleanUrl);
      for (const [k, v] of parsed.searchParams.entries()) {
        queryParams[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : v;
      }
    } catch {
      // Relative or template URL (e.g. {{baseUrl}}/items)
    }
    return { url: cleanUrl, queryParams };
  }

  if (rawOrObj !== null && typeof rawOrObj === 'object' && !Array.isArray(rawOrObj)) {
    const u = rawOrObj as Record<string, unknown>;
    if (Array.isArray(u.query)) {
      for (const q of u.query) {
        if (q && typeof q === 'object') {
          const qr = q as Record<string, unknown>;
          if (qr.disabled === true) continue;
          const key = typeof qr.key === 'string' ? qr.key : '';
          const val = typeof qr.value === 'string' ? qr.value : '';
          if (key) {
            queryParams[key] = SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : val;
          }
        }
      }
    }
    if (typeof u.raw === 'string') {
      return { url: redactUrl(u.raw), queryParams };
    }
    const protocol = typeof u.protocol === 'string' ? u.protocol : 'https';
    const host = Array.isArray(u.host)
      ? u.host.filter((h): h is string => typeof h === 'string').join('.')
      : typeof u.host === 'string'
        ? u.host
        : '';
    const path = Array.isArray(u.path)
      ? u.path.filter((p): p is string => typeof p === 'string').join('/')
      : typeof u.path === 'string'
        ? u.path
        : '';
    const constructed = host ? `${protocol}://${host}/${path.replace(/^\/+/, '')}` : `/${path.replace(/^\/+/, '')}`;
    return { url: redactUrl(constructed), queryParams };
  }

  return { url: '', queryParams };
}

function flattenPostmanItems(
  items: unknown[],
  prefix: string,
  out: ImportedPostmanRequest[],
): void {
  for (const item of items) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const itemName = typeof rec.name === 'string' ? rec.name : 'Unnamed Request';
    const fullName = prefix ? `${prefix} / ${itemName}` : itemName;

    if (Array.isArray(rec.item)) {
      flattenPostmanItems(rec.item, fullName, out);
      continue;
    }

    if (rec.request === null || typeof rec.request !== 'object' || Array.isArray(rec.request)) {
      continue;
    }
    const req = rec.request as Record<string, unknown>;
    const methodRaw = typeof req.method === 'string' ? req.method.toUpperCase() : 'GET';
    const method = (SUPPORTED_METHODS.has(methodRaw as HttpMethod) ? methodRaw : 'GET') as HttpMethod;

    const rawHeaders: Record<string, string> = {};
    if (Array.isArray(req.header)) {
      for (const h of req.header) {
        if (h && typeof h === 'object') {
          const hr = h as Record<string, unknown>;
          if (hr.disabled === true) continue;
          const k = typeof hr.key === 'string' ? hr.key.trim() : '';
          const v = typeof hr.value === 'string' ? hr.value : '';
          if (k) rawHeaders[k] = v;
        }
      }
    }

    const { url, queryParams } = extractPostmanUrl(req.url);

    let body: unknown = null;
    if (req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body)) {
      const b = req.body as Record<string, unknown>;
      if (b.mode === 'raw' && typeof b.raw === 'string') {
        const redactedRaw = redactText(b.raw);
        try {
          body = JSON.parse(redactedRaw);
        } catch {
          body = redactedRaw;
        }
      } else if (b.mode === 'urlencoded' && Array.isArray(b.urlencoded)) {
        const form: Record<string, string> = {};
        for (const field of b.urlencoded) {
          if (field && typeof field === 'object') {
            const f = field as Record<string, unknown>;
            if (typeof f.key === 'string' && f.key) {
              const val = typeof f.value === 'string' ? f.value : '';
              form[f.key] = SENSITIVE_KEY_RE.test(f.key) ? '[REDACTED]' : redactText(val);
            }
          }
        }
        body = form;
      }
    }

    out.push({
      name: fullName,
      method,
      url,
      headers: sanitizeHeadersRecord(rawHeaders),
      queryParams,
      body,
    });
  }
}

export function parsePostmanCollection(rawJson: string): ParsedPostmanCollection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(`Invalid Postman collection JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Postman collection must be a JSON object');
  }

  const col = parsed as Record<string, unknown>;
  const info =
    col.info !== null && typeof col.info === 'object' && !Array.isArray(col.info)
      ? (col.info as Record<string, unknown>)
      : null;
  if (!info || typeof info.name !== 'string') {
    throw new Error('Postman collection is missing info.name');
  }
  const schema = typeof info.schema === 'string' ? info.schema : '';
  if (!Array.isArray(col.item)) {
    throw new Error('Postman collection is missing item array');
  }

  const requests: ImportedPostmanRequest[] = [];
  flattenPostmanItems(col.item, '', requests);

  return {
    name: info.name,
    schema,
    requests,
  };
}

export function exportPostmanCollection(
  name: string,
  requests: ExportPostmanRequestInput[],
): PostmanCollectionV21 {
  return {
    info: {
      _postman_id: randomUUID(),
      name,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: requests.map((req) => {
      const sanitizedHeaders = sanitizeHeadersRecord(req.headers ?? {});
      const headerList: PostmanHeader[] = Object.entries(sanitizedHeaders).map(([key, value]) => ({
        key,
        value,
      }));

      const cleanUrl = redactUrl(req.url);
      const queryEntries = Object.entries(req.queryParams ?? {}).map(([key, value]) => ({
        key,
        value: SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : redactText(value),
      }));

      let serializedBody:
        | {
            mode: 'raw';
            raw: string;
            options: { raw: { language: 'json' | 'text' } };
          }
        | undefined;

      if (req.body !== undefined && req.body !== null) {
        if (typeof req.body === 'string') {
          serializedBody = {
            mode: 'raw',
            raw: redactText(req.body),
            options: { raw: { language: 'text' } },
          };
        } else {
          serializedBody = {
            mode: 'raw',
            raw: redactText(JSON.stringify(req.body, null, 2)),
            options: { raw: { language: 'json' } },
          };
        }
      }

      return {
        name: req.name,
        request: {
          method: req.method,
          header: headerList,
          url: {
            raw: cleanUrl,
            ...(queryEntries.length > 0 ? { query: queryEntries } : {}),
          },
          ...(serializedBody ? { body: serializedBody } : {}),
        },
      };
    }),
  };
}

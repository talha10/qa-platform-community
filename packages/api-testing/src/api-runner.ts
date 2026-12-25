import type { ApiAssertion, HttpMethod } from '@qa/contracts';
import { type EgressPolicy, safeFetch, validateTargetUrl } from '@qa/discovery';
import { redactHeaders, redactText, redactUrl } from '@qa/evidence';
import { Ajv } from 'ajv';

const STATE_CHANGING_METHODS = new Set<HttpMethod>(['POST', 'PUT', 'PATCH', 'DELETE']);
const ajv = new Ajv({ allErrors: true, strict: false });

export interface ExecuteApiRequestParams {
  method: HttpMethod;
  url: string;
  egressPolicy: EgressPolicy;
  headers?: Record<string, string>;
  queryParams?: Record<string, string>;
  body?: unknown;
  assertions?: ApiAssertion[];
  allowStateChange?: boolean;
  timeoutMs?: number;
}

export interface ApiAssertionResult {
  type: ApiAssertion['type'];
  target: string;
  expected: string;
  passed: boolean;
  actual: string;
  message: string;
}

export interface ExecuteApiRequestResult {
  status: 'passed' | 'failed' | 'error' | 'blocked';
  statusCode: number | null;
  latencyMs: number;
  sanitizedRequest: {
    method: HttpMethod;
    url: string;
    headers: Record<string, string>;
  };
  sanitizedResponse: {
    statusCode: number | null;
    headers: Record<string, string>;
    bodyPreview: string;
  };
  assertionResults: ApiAssertionResult[];
  errorMessage: string | null;
}

function buildTargetUrl(rawUrl: string, queryParams?: Record<string, string>): string {
  if (!queryParams || Object.keys(queryParams).length === 0) {
    return rawUrl;
  }
  const parsed = new URL(rawUrl);
  for (const [k, v] of Object.entries(queryParams)) {
    parsed.searchParams.set(k, v);
  }
  return parsed.toString();
}

function evaluateAssertion(
  assertion: ApiAssertion,
  ctx: {
    statusCode: number;
    headers: Record<string, string>;
    bodyText: string;
    parsedJson: unknown;
    hasValidJson: boolean;
    latencyMs: number;
  },
): ApiAssertionResult {
  switch (assertion.type) {
    case 'status_equals': {
      const expectedNum = Number(assertion.expected.trim());
      const passed = Number.isFinite(expectedNum) && ctx.statusCode === expectedNum;
      return {
        type: assertion.type,
        target: assertion.target,
        expected: assertion.expected,
        passed,
        actual: String(ctx.statusCode),
        message: passed
          ? `Status ${ctx.statusCode} equals ${expectedNum}`
          : `Expected status ${assertion.expected}, got ${ctx.statusCode}`,
      };
    }

    case 'header_contains': {
      const targetKey = assertion.target.toLowerCase();
      const matchedEntry = Object.entries(ctx.headers).find(
        ([k]) => k.toLowerCase() === targetKey,
      );
      const actualVal = matchedEntry?.[1] ?? '';
      const passed =
        matchedEntry !== undefined &&
        actualVal.toLowerCase().includes(assertion.expected.toLowerCase());
      return {
        type: assertion.type,
        target: assertion.target,
        expected: assertion.expected,
        passed,
        actual: actualVal,
        message: passed
          ? `Header "${assertion.target}" contains "${assertion.expected}"`
          : `Header "${assertion.target}" (${actualVal || 'missing'}) does not contain "${assertion.expected}"`,
      };
    }

    case 'body_contains': {
      const passed = ctx.bodyText.includes(assertion.expected);
      return {
        type: assertion.type,
        target: assertion.target,
        expected: assertion.expected,
        passed,
        actual: redactText(ctx.bodyText.slice(0, 200)),
        message: passed
          ? `Response body contains "${assertion.expected}"`
          : `Response body does not contain "${assertion.expected}"`,
      };
    }

    case 'latency_under_ms': {
      const maxMs = Number(assertion.expected.trim());
      const passed = Number.isFinite(maxMs) && ctx.latencyMs <= maxMs;
      return {
        type: assertion.type,
        target: assertion.target,
        expected: assertion.expected,
        passed,
        actual: String(ctx.latencyMs),
        message: passed
          ? `Latency ${ctx.latencyMs}ms is within ${maxMs}ms`
          : `Latency ${ctx.latencyMs}ms exceeded ${maxMs}ms`,
      };
    }

    case 'json_schema': {
      if (!ctx.hasValidJson) {
        return {
          type: assertion.type,
          target: assertion.target,
          expected: assertion.expected,
          passed: false,
          actual: 'invalid_json',
          message: 'Response body is not valid JSON for schema validation',
        };
      }
      let schemaObj: Record<string, unknown>;
      try {
        schemaObj = JSON.parse(assertion.expected) as Record<string, unknown>;
      } catch (err) {
        return {
          type: assertion.type,
          target: assertion.target,
          expected: assertion.expected,
          passed: false,
          actual: 'invalid_schema',
          message: `Invalid JSON schema: ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      const validate = ajv.compile(schemaObj);
      const valid = Boolean(validate(ctx.parsedJson));
      const errMsg = validate.errors
        ? validate.errors.map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`).join('; ')
        : '';
      return {
        type: assertion.type,
        target: assertion.target,
        expected: assertion.expected,
        passed: valid,
        actual: valid ? 'valid' : errMsg,
        message: valid ? 'Response JSON matches schema' : `JSON schema validation failed: ${errMsg}`,
      };
    }
  }
}

export async function executeApiRequest(
  params: ExecuteApiRequestParams,
): Promise<ExecuteApiRequestResult> {
  let targetUrl: string;
  try {
    targetUrl = buildTargetUrl(params.url, params.queryParams);
  } catch (err) {
    return {
      status: 'error',
      statusCode: null,
      latencyMs: 0,
      sanitizedRequest: {
        method: params.method,
        url: redactUrl(params.url),
        headers: redactHeaders(params.headers ?? {}),
      },
      sanitizedResponse: {
        statusCode: null,
        headers: {},
        bodyPreview: '',
      },
      assertionResults: [],
      errorMessage: `Invalid URL: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const sanitizedRequest = {
    method: params.method,
    url: redactUrl(targetUrl),
    headers: redactHeaders(params.headers ?? {}),
  };

  if (STATE_CHANGING_METHODS.has(params.method) && params.allowStateChange !== true) {
    return {
      status: 'blocked',
      statusCode: null,
      latencyMs: 0,
      sanitizedRequest,
      sanitizedResponse: {
        statusCode: null,
        headers: {},
        bodyPreview: '',
      },
      assertionResults: [],
      errorMessage: `State-changing method ${params.method} blocked because allowStateChange is not true`,
    };
  }

  const timeoutMs = params.timeoutMs ?? 15000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    const headers: Record<string, string> = { ...(params.headers ?? {}) };
    let serializedBody: string | undefined;
    if (params.body !== undefined && params.body !== null && params.method !== 'GET') {
      if (typeof params.body === 'string') {
        serializedBody = params.body;
      } else {
        serializedBody = JSON.stringify(params.body);
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          headers['Content-Type'] = 'application/json';
        }
      }
    }

    const res = await safeFetch(targetUrl, params.egressPolicy, {
      method: params.method,
      headers,
      body: serializedBody,
      signal: controller.signal,
    });

    const bodyText = await res.text();
    const latencyMs = Date.now() - startedAt;

    const rawRespHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      rawRespHeaders[key] = value;
    });
    const sanitizedRespHeaders = redactHeaders(rawRespHeaders);

    let parsedJson: unknown = null;
    let hasValidJson = false;
    try {
      parsedJson = JSON.parse(bodyText);
      hasValidJson = true;
    } catch {
      hasValidJson = false;
    }

    const assertionResults = (params.assertions ?? []).map((a) =>
      evaluateAssertion(a, {
        statusCode: res.status,
        headers: sanitizedRespHeaders,
        bodyText,
        parsedJson,
        hasValidJson,
        latencyMs,
      }),
    );

    const allPassed = assertionResults.every((r) => r.passed);
    return {
      status: allPassed ? 'passed' : 'failed',
      statusCode: res.status,
      latencyMs,
      sanitizedRequest,
      sanitizedResponse: {
        statusCode: res.status,
        headers: sanitizedRespHeaders,
        bodyPreview: redactText(bodyText.slice(0, 2000)),
      },
      assertionResults,
      errorMessage: null,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message : String(err);
    const isBlocked = msg.includes('SSRF/egress policy blocked');
    return {
      status: isBlocked ? 'blocked' : 'error',
      statusCode: null,
      latencyMs,
      sanitizedRequest,
      sanitizedResponse: {
        statusCode: null,
        headers: {},
        bodyPreview: '',
      },
      assertionResults: [],
      errorMessage: redactText(msg),
    };
  } finally {
    clearTimeout(timer);
  }
}

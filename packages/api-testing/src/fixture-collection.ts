// Test-only collection. Never export a general-purpose collection runner from this package.
import type { Server } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { type EgressPolicy, safeFetch, validateTargetUrl } from '@qa/discovery';
import { parsePostmanCollection } from './openapi-postman.js';

const paths = ['/api/health', '/api/items'] as const;
const names = ['Health Check', 'List Items'] as const;

export function fixtureCollection() {
  return {
    info: {
      name: 'Local fixture API',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: paths.map((path, i) => ({
      name: names[i],
      request: { method: 'GET', url: '{{baseUrl}}' + path },
    })),
  };
}

type Plan =
  | { status: 'ready'; urls: string[] }
  | { status: 'blocked' | 'error'; errorMessage: string };

export async function prepareFixtureCollection(input: {
  collection: unknown;
  baseUrl: string;
  egressPolicy: EgressPolicy;
}): Promise<Plan> {
  const { collection, baseUrl, egressPolicy } = input;
  const items = (collection as { item?: unknown } | null)?.item;
  if (!Array.isArray(items) || !items.length) {
    return { status: 'error', errorMessage: 'Empty collection' };
  }
  const blocked = { status: 'blocked', errorMessage: 'Only the two fixed fixture GETs are allowed' } as const;
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(baseUrl) || items.length > paths.length) return blocked;
  for (const item of items) {
    const req = item?.request;
    if (req?.method !== 'GET' || typeof req.url !== 'string') return blocked;
    const url = req.url.replace('{{baseUrl}}', baseUrl);
    // Never resolve a supplied hostname. Validate even a denied private target before dispatch.
    if (!url.startsWith(baseUrl + '/') || !(await validateTargetUrl(url, egressPolicy)).ok) {
      return { status: 'blocked', errorMessage: 'SSRF/egress policy blocked fixture request' };
    }
  }

  // The general importer can skip fields or default an unknown method. Check raw input first.
  const expected = fixtureCollection();
  if (!isDeepStrictEqual(collection, expected)) return blocked;
  const parsed = parsePostmanCollection(JSON.stringify(collection));
  if (parsed.schema !== expected.info.schema || parsed.name !== expected.info.name ||
      parsed.requests.length !== paths.length) return blocked;
  const urls: string[] = [];
  for (const [i, request] of parsed.requests.entries()) {
    const url = request.url.replace('{{baseUrl}}', baseUrl);
    if (request.name !== names[i] || request.method !== 'GET' || request.body !== null ||
        Object.keys(request.headers).length || Object.keys(request.queryParams).length ||
        request.url !== expected.item[i]?.request.url || url !== baseUrl + paths[i]) return blocked;
    urls.push(url);
  }
  return { status: 'ready', urls };
}

interface Execution {
  statusCode: number | null;
  service?: string;
  itemCount?: number;
  error?: string;
}

export function assessFixture(
  executions: Execution[],
  expected = { status: 200, service: 'qa-fixture-api', count: 2 },
) {
  const [health, items] = executions;
  const assertions: boolean[] = [];
  if (health && !health.error) {
    assertions.push(health.statusCode === expected.status, health.service === expected.service);
  }
  if (items && !items.error) assertions.push(items.itemCount === expected.count);
  const failedRequests = executions.filter(r =>
    r.error || r.statusCode === null || r.statusCode < 200 || r.statusCode >= 300).length;
  const failedAssertions = assertions.filter(passed => !passed).length;
  const errorMessage = executions.find(r => r.error)?.error;
  const complete = executions.length === paths.length && assertions.length === 3;
  return {
    status: errorMessage ? 'error' : complete && !failedRequests && !failedAssertions ? 'passed' : 'failed',
    totalRequests: executions.length,
    failedRequests,
    totalAssertions: assertions.length,
    failedAssertions,
    assertions,
    executions,
    errorMessage,
  };
}

export async function runFixtureCollection(server: Server, collection: unknown, timeoutMs = 4000) {
  const address = server.address();
  if (!address || typeof address === 'string' || address.address !== '127.0.0.1') {
    throw new Error('Expected a listening IPv4 loopback fixture');
  }
  const baseUrl = 'http://127.0.0.1:' + address.port;
  const egressPolicy: EgressPolicy = {
    allowedOrigins: [baseUrl],
    allowedLocalOrigins: [baseUrl],
    allowPrivateTargets: true,
    allowedPathGroups: [[...paths]],
  };
  const plan = await prepareFixtureCollection({ collection, baseUrl, egressPolicy });
  if (plan.status !== 'ready') return { ...assessFixture([]), ...plan };

  const executions: Execution[] = [];
  for (const [i, url] of plan.urls.entries()) {
    let statusCode: number | null = null;
    try {
      const res = await safeFetch(url, egressPolicy, {
        method: 'GET', maxRedirects: 0, signal: AbortSignal.timeout(timeoutMs),
      });
      statusCode = res.status;
      if (res.url !== url) throw new Error('Unexpected response URL');
      const body = await res.json() as { service?: unknown; items?: unknown } | null;
      executions.push(i === 0
        ? { statusCode, service: typeof body?.service === 'string' ? body.service : undefined }
        : { statusCode, itemCount: Array.isArray(body?.items) ? body.items.length : undefined });
    } catch (err) {
      // Never echo raw URLs, response text, headers or exception details.
      const error = err instanceof Error && err.name === 'TimeoutError' ? 'Fixture timeout'
        : err instanceof Error && /Exceeded max redirects/.test(err.message) ? 'Fixture redirect blocked'
        : 'Fixture request or JSON decoding failed';
      executions.push({ statusCode, error });
      break;
    }
  }
  return assessFixture(executions);
}

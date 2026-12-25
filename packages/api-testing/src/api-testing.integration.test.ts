import { assessFixture, fixtureCollection, runFixtureCollection } from './fixture-collection.js';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, type Pool } from '@qa/db';
import type { EgressPolicy } from '@qa/discovery';
import { createFixtureServer } from '@qa/fixture-site';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  executeApiRequest,
  executeReadOnlyDbCheck,
} from './index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

async function loadEnv(): Promise<void> {
  if (process.env.DATABASE_URL) return;
  const raw = await readFile(resolve(__dirname, '../../../.env'), 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i > -1 && !process.env[t.slice(0, i).trim()]) {
      process.env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
    }
  }
}

describe('@qa/api-testing integration against @qa/fixture-site and PostgreSQL', () => {
  let server: http.Server;
  let baseUrl: string;
  let egressPolicy: EgressPolicy;
  let pool: Pool;
  const hits: string[] = [];

  beforeEach(() => { hits.length = 0; });

  beforeAll(async () => {
    await loadEnv();
    pool = createPool(process.env.DATABASE_URL);

    const fixture = createFixtureServer();
    server = fixture.server;
    server.on('request', req => { hits.push(req.method + ' ' + req.url); });
    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', () => resolveListen());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    egressPolicy = {
      allowedOrigins: [baseUrl],
      allowPrivateTargets: true,
      allowedLocalOrigins: [baseUrl],
    };
  });

  afterAll(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    await pool.end();
  });

  it('executes GET /api/health and /api/items with ApiAssertion evaluation and header redaction', async () => {
    const healthRes = await executeApiRequest({
      method: 'GET',
      url: `${baseUrl}/api/health`,
      egressPolicy,
      headers: {
        Authorization: 'Bearer fixture-secret-token',
      },
      assertions: [
        { type: 'status_equals', target: '', expected: '200' },
        { type: 'header_contains', target: 'content-type', expected: 'application/json' },
        { type: 'body_contains', target: '', expected: 'qa-fixture-api' },
        { type: 'latency_under_ms', target: '', expected: '5000' },
        {
          type: 'json_schema',
          target: '',
          expected: JSON.stringify({
            type: 'object',
            required: ['ok', 'service', 'timestamp'],
            properties: {
              ok: { type: 'boolean', const: true },
              service: { type: 'string' },
              timestamp: { type: 'string' },
            },
          }),
        },
      ],
    });

    expect(healthRes.status).toBe('passed');
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.sanitizedRequest.headers.Authorization).toBe('[REDACTED]');
    expect(healthRes.assertionResults.every((r) => r.passed)).toBe(true);

    const itemsFailRes = await executeApiRequest({
      method: 'GET',
      url: `${baseUrl}/api/items`,
      egressPolicy,
      assertions: [
        { type: 'status_equals', target: '', expected: '200' },
        {
          type: 'json_schema',
          target: '',
          expected: JSON.stringify({
            type: 'object',
            required: ['nonExistentField'],
          }),
        },
      ],
    });

    expect(itemsFailRes.status).toBe('failed');
    expect(itemsFailRes.assertionResults[1]?.passed).toBe(false);
  });

  it('blocks POST /api/echo by default and succeeds when allowStateChange === true', async () => {
    const blocked = await executeApiRequest({
      method: 'POST',
      url: `${baseUrl}/api/echo`,
      egressPolicy,
      body: { hello: 'world' },
    });
    expect(blocked.status).toBe('blocked');

    const allowed = await executeApiRequest({
      method: 'POST',
      url: `${baseUrl}/api/echo`,
      egressPolicy,
      allowStateChange: true,
      body: { hello: 'fixture' },
      assertions: [
        { type: 'status_equals', target: '', expected: '200' },
        { type: 'body_contains', target: '', expected: '"hello":"fixture"' },
      ],
    });

    expect(allowed.status).toBe('passed');
    expect(allowed.statusCode).toBe(200);
  });

  it('imports and executes exactly the two script-free Postman v2.1 fixture GETs', async () => {
    const result = await runFixtureCollection(server, fixtureCollection());
    expect(hits).toEqual(['GET /api/health', 'GET /api/items']);
    expect(result.status).toBe('passed');
    expect(result.totalRequests).toBe(2);
    expect(result.failedRequests).toBe(0);
    expect(result.totalAssertions).toBe(3);
    expect(result.failedAssertions).toBe(0);
    expect(result.assertions).toEqual([true, true, true]);
    expect(result.executions).toEqual([
      { statusCode: 200, service: 'qa-fixture-api' },
      { statusCode: 200, itemCount: 2 },
    ]);

    // Change only the expectations and re-evaluate the same real HTTP responses.
    const expected = { status: 200, service: 'qa-fixture-api', count: 2 };
    for (const [index, change] of [{ status: 201 }, { service: 'other' }, { count: 3 }].entries()) {
      const failed = assessFixture(result.executions, { ...expected, ...change });
      expect(failed.status).toBe('failed');
      expect(failed.failedRequests).toBe(0);
      expect(failed.failedAssertions).toBe(1);
      expect(failed.assertions).toEqual([index !== 0, index !== 1, index !== 2]);
    }
  });

  it('rejects a changed collection in full before the first HTTP request', async () => {
    const mutations: Array<(input: ReturnType<typeof fixtureCollection>) => void> = [
      ...['POST', 'PUT', 'PATCH', 'DELETE', 'UNKNOWN'].map(method =>
        (input: ReturnType<typeof fixtureCollection>) => { input.item[1]!.request.method = method; }),
      x => { x.item[0]!.request.url += '?q=a'; },
      x => { x.item[0]!.request.url += '#fragment'; },
      x => { x.item[1]!.request.url = '{{other}}/api/items'; },
      x => { x.item[0]!.request.url = 'http://user@127.0.0.1/api/health'; },
      x => { x.item[1]!.request.url = '{{baseUrl}}/admin'; },
      x => { x.item[1]!.request.url = '{{baseUrl}}/api/items/extra'; },
      x => { x.item[1]!.request.url = 'http://127.0.0.1:1/api/items'; },
      x => { Object.assign(x.item[1]!.request, { header: [] }); },
      x => { Object.assign(x.item[1]!.request, { body: {} }); },
      x => { Object.assign(x.item[1]!, { event: [{ listen: 'test' }] }); },
      x => { Object.assign(x, { event: [] }); },
      x => { x.item.push(x.item[0]!); },
      x => { x.item.reverse(); },
      x => { x.item.pop(); },
    ];
    for (const mutate of mutations) {
      const input = fixtureCollection();
      mutate(input);
      expect(await runFixtureCollection(server, input)).toMatchObject({
        status: 'blocked', totalRequests: 0, totalAssertions: 0, executions: [],
      });
    }
    expect(await runFixtureCollection(server, { item: [] })).toMatchObject({
      status: 'error', errorMessage: 'Empty collection', totalRequests: 0, executions: [],
    });
    expect(hits).toEqual([]);
  });

  it('stops on redirects, timeouts and malformed JSON without leaking response text', async () => {
    const requests: string[] = [];
    let mode: 'redirect' | 'timeout' | 'malformed' = 'redirect';
    const controls = http.createServer((req, res) => {
      requests.push(req.method + ' ' + req.url);
      if (mode === 'redirect') res.writeHead(302, { Location: '/api/items' }).end();
      if (mode === 'malformed') res.end('private-response-marker');
    });
    await new Promise<void>(resolve => controls.listen(0, '127.0.0.1', resolve));
    try {
      for (const [scenario, message] of [
        ['redirect', 'Fixture redirect blocked'],
        ['timeout', 'Fixture timeout'],
        ['malformed', 'Fixture request or JSON decoding failed'],
      ] as const) {
        mode = scenario;
        requests.length = 0;
        const result = await runFixtureCollection(controls, fixtureCollection(), mode === 'timeout' ? 500 : 4000);
        expect(requests).toEqual(['GET /api/health']);
        expect(result).toMatchObject({
          status: 'error', errorMessage: message, totalRequests: 1, failedRequests: 1, totalAssertions: 0,
        });
        expect(JSON.stringify(result)).not.toContain('private-response-marker');
      }
    } finally {
      controls.closeAllConnections();
      await new Promise<void>(resolve => controls.close(() => resolve()));
    }
  });

  it('executes read-only PostgreSQL checks inside BEGIN READ ONLY and blocks writes', async () => {
    const roPass = await executeReadOnlyDbCheck(
      pool,
      "SELECT table_name, 'Bearer secret_val_123' AS sample_secret FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
      { minRows: 1, maxRows: 500 },
    );

    expect(roPass.status).toBe('passed');
    expect(roPass.rowCount).toBeGreaterThanOrEqual(1);
    expect(roPass.sanitizedSample[0]?.sample_secret).toBe('[REDACTED]');

    const roExactFail = await executeReadOnlyDbCheck(
      pool,
      'SELECT 1 AS num',
      { exactRows: 2 },
    );
    expect(roExactFail.status).toBe('failed');
    expect(roExactFail.rowCount).toBe(1);

    const blockedWrite = await executeReadOnlyDbCheck(
      pool,
      'DELETE FROM organizations',
      { exactRows: 0 },
    );
    expect(blockedWrite.status).toBe('blocked');
    expect(blockedWrite.errorMessage).toMatch(/SELECT or WITH/i);
  });
});

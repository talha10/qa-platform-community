import { describe, expect, it, vi } from 'vitest';
import type { Pool } from '@qa/db';
import { handleMcpJsonRpc } from './index.js';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const USER_1 = '33333333-3333-4333-8333-333333333333';
const FINDING_1 = '44444444-4444-4444-8444-444444444444';
const RUN_1 = '55555555-5555-4555-8555-555555555555';

function createMockPool(queryHandler: (sql: string, params?: unknown[]) => { rows: unknown[] }) {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (
        sql === 'BEGIN' ||
        sql === 'COMMIT' ||
        sql === 'ROLLBACK' ||
        sql.startsWith('SELECT set_config(')
      ) {
        return { rows: [] };
      }
      return queryHandler(sql, params);
    }),
    release: vi.fn(),
  };

  const pool = {
    connect: vi.fn(async () => client),
  } as unknown as Pool;

  return { pool, client, queries };
}

describe('mcp-server', () => {
  it('supports initialize and hides mutating tools in tools/list when readOnly is true', async () => {
    const { pool } = createMockPool(() => ({ rows: [] }));

    const initRes = await handleMcpJsonRpc(
      pool,
      { orgId: ORG_A, userId: USER_1, readOnly: true },
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
    );
    expect('result' in initRes).toBe(true);

    const listRes = await handleMcpJsonRpc(
      pool,
      { orgId: ORG_A, userId: USER_1, readOnly: true },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    );
    expect('result' in listRes).toBe(true);
    if ('result' in listRes) {
      const tools = (listRes.result as { tools: Array<{ name: string }> }).tools;
      const names = tools.map((t) => t.name);
      expect(names).toContain('list_projects');
      expect(names).toContain('preview_retest');
      expect(names).not.toContain('request_approved_retest');
    }
  });

  it('denies request_approved_retest when readOnly is true and enforces orgId tenant scoping', async () => {
    const { pool, queries } = createMockPool((sql, params) => {
      if (sql.includes('FROM findings') && params?.[0] === ORG_A) {
        return {
          rows: [
            {
              id: FINDING_1,
              lifecycle: 'verified_open',
              title: 'Exposed token https://example.com?token=secret123',
              affected_urls: ['https://example.com/login?token=abc'],
              retest_recipe: { header: 'Bearer supersecret' },
            },
          ],
        };
      }
      if (sql.includes('FROM artifacts') && params?.[0] === ORG_A) {
        return {
          rows: [
            {
              id: '66666666-6666-4666-8666-666666666666',
              run_id: RUN_1,
              job_id: null,
              kind: 'har',
              object_key: `${ORG_A}/${RUN_1}/trace.har`,
              sha256: 'abc',
              mime_type: 'application/json',
              byte_size: 120,
              redacted: true,
              created_at: '2026-12-15T00:00:00Z',
            },
          ],
        };
      }
      return { rows: [] };
    });

    // Mutation denied in readOnly mode before touching DB
    const denied = await handleMcpJsonRpc(
      pool,
      { orgId: ORG_A, userId: USER_1, readOnly: true },
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'request_approved_retest',
          arguments: { findingId: FINDING_1, approved: true },
        },
      },
    );
    expect('error' in denied).toBe(true);
    if ('error' in denied) {
      expect(denied.error.code).toBe(-32003);
    }
    expect(queries.length).toBe(0);

    // Cross-tenant isolation: ORG_B cannot see ORG_A finding
    const crossTenant = await handleMcpJsonRpc(
      pool,
      { orgId: ORG_B, userId: USER_1, readOnly: true },
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'get_finding',
          arguments: { findingId: FINDING_1 },
        },
      },
    );
    expect('error' in crossTenant).toBe(true);
    if ('error' in crossTenant) {
      expect(crossTenant.error.code).toBe(-32004);
    }
    const tenantConfigQuery = queries.find((q) => q.sql.includes('app.current_org_id'));
    expect(tenantConfigQuery?.params?.[0]).toBe(ORG_B);

    // Sanitized evidence & preview redaction
    const preview = await handleMcpJsonRpc(
      pool,
      { orgId: ORG_A, userId: USER_1, readOnly: true },
      {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'preview_retest', arguments: { findingId: FINDING_1 } },
      },
    );
    expect('result' in preview).toBe(true);
    if ('result' in preview) {
      const serialized = JSON.stringify(preview.result);
      expect(serialized).not.toContain('secret123');
      expect(serialized).not.toContain('supersecret');
      expect(serialized).toContain('[REDACTED]');
    }

    // Approved mutation succeeds when readOnly is false
    const allowed = await handleMcpJsonRpc(
      pool,
      { orgId: ORG_A, userId: USER_1, role: 'qa_engineer', readOnly: false },
      {
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: {
          name: 'request_approved_retest',
          arguments: { findingId: FINDING_1, approved: true, reason: 'Verified fix' },
        },
      },
    );
    expect('result' in allowed).toBe(true);
  });

  it('rejects invalid orgId tenant context', async () => {
    const { pool } = createMockPool(() => ({ rows: [] }));
    const res = await handleMcpJsonRpc(
      pool,
      { orgId: 'not-a-uuid', userId: null, readOnly: true },
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    );
    expect('error' in res).toBe(true);
    if ('error' in res) {
      expect(res.error.code).toBe(-32001);
    }
  });
});

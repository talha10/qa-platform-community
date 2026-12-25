import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, hashPassword, withTenantTx, type Pool } from './index.js';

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

describe('PostgreSQL RLS cross-tenant isolation', () => {
  let appPool: Pool;
  let migrationPool: Pool;
  let orgA: string;
  let orgB: string;
  let userA: string;
  let projA: string;
  let projB: string;

  beforeAll(async () => {
    await loadEnv();
    appPool = createPool(process.env.DATABASE_URL);
    migrationPool = createPool(process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL);

    // Create two isolated orgs via migrationPool
    const uRes = await migrationPool.query(
      `INSERT INTO users (email, display_name, password_hash) VALUES ($1, 'RLS User', $2)
       ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name RETURNING id`,
      [`rls-test-${Date.now()}@local`, hashPassword('testpass')],
    );
    userA = uRes.rows[0].id as string;

    const oARes = await migrationPool.query(
      `INSERT INTO organizations (name, slug) VALUES ('RLS Org A', $1) RETURNING id`,
      [`rls-a-${Date.now()}`],
    );
    orgA = oARes.rows[0].id as string;

    const oBRes = await migrationPool.query(
      `INSERT INTO organizations (name, slug) VALUES ('RLS Org B', $1) RETURNING id`,
      [`rls-b-${Date.now()}`],
    );
    orgB = oBRes.rows[0].id as string;

    const pARes = await migrationPool.query(
      `INSERT INTO projects (org_id, name, type, created_by) VALUES ($1, 'Secret Project A', 'website', $2) RETURNING id`,
      [orgA, userA],
    );
    projA = pARes.rows[0].id as string;

    const pBRes = await migrationPool.query(
      `INSERT INTO projects (org_id, name, type, created_by) VALUES ($1, 'Secret Project B', 'website', $2) RETURNING id`,
      [orgB, userA],
    );
    projB = pBRes.rows[0].id as string;
  });

  afterAll(async () => {
    await migrationPool.query('DELETE FROM organizations WHERE id = ANY($1)', [[orgA, orgB]]).catch(() => undefined);
    await migrationPool.query('DELETE FROM users WHERE id = $1', [userA]).catch(() => undefined);
    await appPool.end();
    await migrationPool.end();
  });

  it('verifies qa_app role is NOT superuser and does NOT bypass RLS', async () => {
    const res = await appPool.query(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    expect(res.rows[0].rolsuper).toBe(false);
    expect(res.rows[0].rolbypassrls).toBe(false);
  });

  it('restricts identity writes to login, logout and password rotation', async () => {
    const { rows: [rights] } = await appPool.query(`SELECT
      has_table_privilege(current_user, 'memberships', 'INSERT, UPDATE, DELETE') AS membership_write,
      has_table_privilege(current_user, 'organizations', 'INSERT, UPDATE, DELETE') AS org_write,
      has_table_privilege(current_user, 'schema_migrations', 'INSERT, UPDATE, DELETE') AS migration_write,
      has_column_privilege(current_user, 'users', 'is_suspended', 'UPDATE') AS suspension_write,
      has_column_privilege(current_user, 'users', 'password_hash', 'UPDATE') AS password_write,
      has_column_privilege(current_user, 'sessions', 'revoked_at', 'UPDATE') AS revoke_write,
      has_column_privilege(current_user, 'sessions', 'token_hash', 'INSERT') AS login_write,
      has_column_privilege(current_user, 'sessions', 'token_hash', 'UPDATE') AS token_overwrite`);
    expect(rights).toEqual({
      membership_write: false, org_write: false, migration_write: false, suspension_write: false,
      password_write: true, revoke_write: true, login_write: true, token_overwrite: false,
    });
    await expect(appPool.query('UPDATE organizations SET is_suspended = false WHERE id = $1', [orgA]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(appPool.query("UPDATE memberships SET role = 'org_owner' WHERE false"))
      .rejects.toMatchObject({ code: '42501' });
  });

  it('returns zero projects when app.current_org_id is unset', async () => {
    const res = await appPool.query('SELECT id FROM projects WHERE id = ANY($1)', [[projA, projB]]);
    expect(res.rowCount).toBe(0);
  });

  it('isolates Org A from Org B on read and write', async () => {
    const rowsA = await withTenantTx(appPool, orgA, userA, async (c) => {
      const r = await c.query('SELECT id, name FROM projects');
      return r.rows;
    });
    expect(rowsA.some((r) => r.id === projA)).toBe(true);
    expect(rowsA.some((r) => r.id === projB)).toBe(false);

    // Attempting to insert a project for Org B while scoped to Org A must fail RLS WITH CHECK
    await expect(
      withTenantTx(appPool, orgA, userA, async (c) => {
        await c.query(
          `INSERT INTO projects (org_id, name, type, created_by) VALUES ($1, 'Cross-tenant hijack', 'website', $2)`,
          [orgB, userA],
        );
      }),
    ).rejects.toThrow();
  });
});

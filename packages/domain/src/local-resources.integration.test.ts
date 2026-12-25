import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  commitResourceReservation,
  getCurrentPeriodKey,
  LOCAL_RESOURCE_LIMITS,
  releaseResourceReservation,
  reserveTenantResource,
  type ResourcePool,
} from './local-resources.js';

interface TestPool extends ResourcePool {
  end(): Promise<void>;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const dbRequire = createRequire(resolve(__dirname, '../../db/package.json'));
const { Pool } = dbRequire('pg') as {
  Pool: new (opts: {
    connectionString: string;
    max?: number;
    idleTimeoutMillis?: number;
    connectionTimeoutMillis?: number;
  }) => TestPool;
};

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

describe('PostgreSQL atomic tenant resource reservations', () => {
  let appPool: TestPool;
  let migrationPool: TestPool;
  let orgId: string;
  let userId: string;

  beforeAll(async () => {
    await loadEnv();
    const appUrl = process.env.DATABASE_URL;
    if (!appUrl) {
      throw new Error('DATABASE_URL is not configured');
    }
    const migrationUrl = process.env.DATABASE_MIGRATION_URL ?? appUrl;

    appPool = new Pool({ connectionString: appUrl, max: 10, connectionTimeoutMillis: 5000 });
    migrationPool = new Pool({ connectionString: migrationUrl, max: 5, connectionTimeoutMillis: 5000 });

    const uRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO users (email, display_name, password_hash)
       VALUES ($1, 'Resource Test User', 'scrypt:test:test')
       ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
      [`resource-test-${Date.now()}@local`],
    );
    userId = uRes.rows[0]!.id;

    const oRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO organizations (name, slug)
       VALUES ('Resource Test Org', $1)
       RETURNING id`,
      [`resource-test-${Date.now()}`],
    );
    orgId = oRes.rows[0]!.id;

  });

  afterAll(async () => {
    if (orgId) {
      await migrationPool.query('DELETE FROM organizations WHERE id = $1', [orgId]).catch(() => undefined);
    }
    if (userId) {
      await migrationPool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => undefined);
    }
    await appPool?.end();
    await migrationPool?.end();
  });

  it('uses fixed local resource ceilings and rejects unknown resources', async () => {
    expect(LOCAL_RESOURCE_LIMITS).toEqual({
      concurrentJobs: 2, pagesPerScan: 50, scanRunsPerMonth: 100,
      pagesPerMonth: 2000, artifactStorageMb: 512, scheduledMonitors: 5,
    });
    expect(Object.isFrozen(LOCAL_RESOURCE_LIMITS)).toBe(true);
    expect((await reserveTenantResource(appPool, orgId, userId, 'unknown', 1)).ok).toBe(false);
  });

  it('allows only 2 concurrent reservations against a limit of 2 and rejects 3rd+', async () => {
    const attempts = await Promise.all(
      Array.from({ length: 5 }, () =>
        reserveTenantResource(appPool, orgId, userId, 'concurrentJobs', 1),
      ),
    );

    const succeeded = attempts.filter((r) => r.ok);
    const rejected = attempts.filter((r) => !r.ok);

    expect(succeeded).toHaveLength(2);
    expect(rejected).toHaveLength(3);
    for (const r of rejected) {
      if (!r.ok) {
        expect(r.limit).toBe(2);
        expect(r.used + r.reserved).toBe(2);
      }
    }

    // Release one reservation on cancellation and verify available resource is restored
    const firstId = succeeded[0]!.ok ? succeeded[0]!.reservationId : '';
    const released = await releaseResourceReservation(appPool, orgId, userId, firstId);
    expect(released.ok).toBe(true);

    const retry = await reserveTenantResource(appPool, orgId, userId, 'concurrentJobs', 1);
    expect(retry.ok).toBe(true);

    // Clean up remaining active concurrentJobs reservations
    const secondId = succeeded[1]!.ok ? succeeded[1]!.reservationId : '';
    const thirdId = retry.ok ? retry.reservationId : '';
    await releaseResourceReservation(appPool, orgId, userId, secondId);
    await releaseResourceReservation(appPool, orgId, userId, thirdId);
  });

  it('commits reservations into usage_counters and releases unused reservations', async () => {
    // Leave exactly two launches available to exercise the original boundary.
    const baseline = LOCAL_RESOURCE_LIMITS.scanRunsPerMonth - 2;
    await migrationPool.query(
      "INSERT INTO usage_counters (org_id,period_key,resource_key,used_amount) VALUES ($1,$2,'scanRunsPerMonth',$3)",
      [orgId, getCurrentPeriodKey(), baseline],
    );
    const r1 = await reserveTenantResource(appPool, orgId, userId, 'scanRunsPerMonth', 1);
    const r2 = await reserveTenantResource(appPool, orgId, userId, 'scanRunsPerMonth', 1);
    const r3 = await reserveTenantResource(appPool, orgId, userId, 'scanRunsPerMonth', 1);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(false);

    if (r1.ok) {
      const committed = await commitResourceReservation(appPool, orgId, userId, r1.reservationId);
      expect(committed.ok).toBe(true);
    }

    if (r2.ok) {
      const released = await releaseResourceReservation(appPool, orgId, userId, r2.reservationId);
      expect(released.ok).toBe(true);
    }

    // One additional commitment and no reservations leave one launch.
    const r4 = await reserveTenantResource(appPool, orgId, userId, 'scanRunsPerMonth', 1);
    expect(r4.ok).toBe(true);
    if (r4.ok) {
      expect(r4.used).toBe(baseline + 1);
      await releaseResourceReservation(appPool, orgId, userId, r4.reservationId);
    }

    // Verify usage_counters directly under tenant RLS
    const periodKey = getCurrentPeriodKey();
    const client = await appPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      const res = await client.query<{ used_amount: string }>(
        `SELECT used_amount FROM usage_counters WHERE org_id = $1 AND period_key = $2 AND resource_key = 'scanRunsPerMonth'`,
        [orgId, periodKey],
      );
      await client.query('COMMIT');
      expect(Number(res.rows[0]?.used_amount ?? 0)).toBe(baseline + 1);
    } finally {
      client.release();
    }
  });
});

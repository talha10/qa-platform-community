import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, hashPassword, hashToken, withTenantTx, type Pool } from '@qa/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  claimNextJob,
  completeJobWithLease,
  heartbeatJobLease,
  quarantineDeadLetterJob,
  reclaimExpiredLeases,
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

describe('@qa/orchestrator runner concurrency, lease recovery, and dead-letter RLS', () => {
  let appPool: Pool;
  let migrationPool: Pool;
  let orgA: string;
  let orgB: string;
  let userId: string;
  let projectA: string;
  let envA: string;
  let runPlanA: string;
  let runnerA1: string;
  let runnerA2: string;

  beforeAll(async () => {
    await loadEnv();
    appPool = createPool(process.env.DATABASE_URL);
    migrationPool = createPool(process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL);

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const uRes = await migrationPool.query(
      `INSERT INTO users (email, display_name, password_hash)
       VALUES ($1, 'Runner Concurrency User', $2)
       RETURNING id`,
      [`runner-conc-${suffix}@local`, hashPassword('testpass')],
    );
    userId = uRes.rows[0].id as string;

    const oARes = await migrationPool.query(
      `INSERT INTO organizations (name, slug) VALUES ('Runner Org A', $1) RETURNING id`,
      [`runner-org-a-${suffix}`],
    );
    orgA = oARes.rows[0].id as string;

    const oBRes = await migrationPool.query(
      `INSERT INTO organizations (name, slug) VALUES ('Runner Org B', $1) RETURNING id`,
      [`runner-org-b-${suffix}`],
    );
    orgB = oBRes.rows[0].id as string;

    const pRes = await migrationPool.query(
      `INSERT INTO projects (org_id, name, type, created_by)
       VALUES ($1, 'Runner Project A', 'website', $2) RETURNING id`,
      [orgA, userId],
    );
    projectA = pRes.rows[0].id as string;

    const eRes = await migrationPool.query(
      `INSERT INTO environments (org_id, project_id, name, kind, base_url)
       VALUES ($1, $2, 'local', 'local', 'http://127.0.0.1') RETURNING id`,
      [orgA, projectA],
    );
    envA = eRes.rows[0].id as string;

    const taRes = await migrationPool.query(
      `INSERT INTO target_authorizations (org_id, project_id, environment_id, allowed_origins, allow_private_network, approved_by)
       VALUES ($1, $2, $3, '["http://127.0.0.1"]'::jsonb, true, $4) RETURNING id`,
      [orgA, projectA, envA, userId],
    );
    const targetAuthA = taRes.rows[0].id as string;

    const rpRes = await migrationPool.query(
      `INSERT INTO run_plans (org_id, project_id, environment_id, initiated_by, target_authorization_id, profile_name, scope, modules, browser_profiles, config_hash)
       VALUES ($1, $2, $3, $4, $5, 'default', '{}'::jsonb, '["playwright_health"]'::jsonb, '["chromium"]'::jsonb, 'hash-conc-1') RETURNING id`,
      [orgA, projectA, envA, userId, targetAuthA],
    );
    runPlanA = rpRes.rows[0].id as string;

    const r1Res = await migrationPool.query(
      `INSERT INTO runners (org_id, name, token_hash, status, capabilities)
       VALUES ($1, 'runner-1', $2, 'online', '["playwright_health"]'::jsonb) RETURNING id`,
      [orgA, hashToken(`runner-1-${suffix}`)],
    );
    runnerA1 = r1Res.rows[0].id as string;

    const r2Res = await migrationPool.query(
      `INSERT INTO runners (org_id, name, token_hash, status, capabilities)
       VALUES ($1, 'runner-2', $2, 'online', '["playwright_health"]'::jsonb) RETURNING id`,
      [orgA, hashToken(`runner-2-${suffix}`)],
    );
    runnerA2 = r2Res.rows[0].id as string;
  });

  afterAll(async () => {
    if (migrationPool) {
      if (orgA) await migrationPool.query(`DELETE FROM organizations WHERE id = $1`, [orgA]).catch(() => undefined);
      if (orgB) await migrationPool.query(`DELETE FROM organizations WHERE id = $1`, [orgB]).catch(() => undefined);
      if (userId) await migrationPool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => undefined);
      await migrationPool.end();
    }
    if (appPool) {
      await appPool.end();
    }
  });

  it('never claims the same job twice across two concurrent claimNextJob calls', async () => {
    const runRes = await migrationPool.query(
      `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, status)
       VALUES ($1, $2, $3, $4, 'running') RETURNING id`,
      [orgA, projectA, envA, runPlanA],
    );
    const runId = runRes.rows[0].id as string;

    const jobRes = await migrationPool.query(
      `INSERT INTO jobs (org_id, run_id, job_kind, engine_id, required_capabilities, idempotency_key, state, max_attempts)
       VALUES ($1, $2, 'audit_page', 'playwright_health', '["playwright_health"]'::jsonb, 'single-job-1', 'pending', 2)
       RETURNING id`,
      [orgA, runId],
    );
    const jobId = jobRes.rows[0].id as string;

    const [claim1, claim2] = await Promise.all([
      claimNextJob(appPool, {
        orgId: orgA,
        runnerId: runnerA1,
        capabilities: ['playwright_health'],
      }),
      claimNextJob(appPool, {
        orgId: orgA,
        runnerId: runnerA2,
        capabilities: ['playwright_health'],
      }),
    ]);

    const claimed = [claim1, claim2].filter((c) => c !== null);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.id).toBe(jobId);
  });

  it('reclaims expired leases and re-queues abandoned jobs when attempts < max_attempts', async () => {
    const runRes = await migrationPool.query(
      `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, status)
       VALUES ($1, $2, $3, $4, 'running') RETURNING id`,
      [orgA, projectA, envA, runPlanA],
    );
    const runId = runRes.rows[0].id as string;

    const jobRes = await migrationPool.query(
      `INSERT INTO jobs (org_id, run_id, job_kind, engine_id, required_capabilities, idempotency_key, state, max_attempts)
       VALUES ($1, $2, 'audit_page', 'playwright_health', '["playwright_health"]'::jsonb, 'lease-expire-1', 'pending', 2)
       RETURNING id`,
      [orgA, runId],
    );
    const jobId = jobRes.rows[0].id as string;

    const firstClaim = await claimNextJob(appPool, {
      orgId: orgA,
      runnerId: runnerA1,
      capabilities: ['playwright_health'],
    });
    expect(firstClaim?.id).toBe(jobId);
    expect(firstClaim?.attempts).toBe(1);

    // Simulate runner crash / expired lease
    await migrationPool.query(
      `UPDATE jobs SET lease_expires_at = NOW() - INTERVAL '30 seconds' WHERE id = $1`,
      [jobId],
    );
    const receipt = { orgId: orgA, jobId, runId, leaseToken: firstClaim!.leaseToken };
    const expired = await withTenantTx(appPool, orgA, null, async (client) => ({
      heartbeat: await heartbeatJobLease(client, receipt),
      result: await completeJobWithLease(client, { ...receipt, finalState: 'succeeded' }),
    }));
    expect(expired.heartbeat.ok).toBe(false);
    expect(expired.result.accepted).toBe(false);

    const reclaimed = await reclaimExpiredLeases(appPool, orgA);
    expect(reclaimed).toBeGreaterThanOrEqual(1);

    const checkRow = await migrationPool.query(
      `SELECT state, lease_owner, lease_token, lease_expires_at FROM jobs WHERE id = $1`,
      [jobId],
    );
    expect(checkRow.rows[0].state).toBe('pending');
    expect(checkRow.rows[0].lease_owner).toBeNull();
    expect(checkRow.rows[0].lease_token).toBeNull();
    expect(checkRow.rows[0].lease_expires_at).toBeNull();

    // Another runner can now re-claim the re-queued job
    const secondClaim = await claimNextJob(appPool, {
      orgId: orgA,
      runnerId: runnerA2,
      capabilities: ['playwright_health'],
    });
    expect(secondClaim?.id).toBe(jobId);
    expect(secondClaim?.attempts).toBe(2);
    await migrationPool.query('UPDATE runs SET cancel_requested_at = clock_timestamp() WHERE id = $1', [runId]);
    const cancelled = await withTenantTx(appPool, orgA, null, (client) => completeJobWithLease(client, {
      ...receipt, leaseToken: secondClaim!.leaseToken, finalState: 'succeeded',
      artifacts: [{ id: jobId, objectKey: `${orgA}/${runId}/${jobId}.txt`, kind: 'fixture', mimeType: 'text/plain', byteSize: 2, sha256: '00' }],
    }));
    expect(cancelled).toEqual({ accepted: true, state: 'cancelled' });
    const result = await migrationPool.query(`SELECT r.status, j.state, EXISTS(SELECT 1 FROM artifacts WHERE job_id = j.id) AS has_artifact
      FROM runs r JOIN jobs j ON j.run_id = r.id WHERE j.id = $1`, [jobId]);
    expect(result.rows[0]).toEqual({ status: 'cancelled', state: 'cancelled', has_artifact: false });
  });

  it('quarantines exhausted jobs into job_dead_letters with strict RLS tenant isolation', async () => {
    const runRes = await migrationPool.query(
      `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, status)
       VALUES ($1, $2, $3, $4, 'failed') RETURNING id`,
      [orgA, projectA, envA, runPlanA],
    );
    const runId = runRes.rows[0].id as string;

    const jobRes = await migrationPool.query(
      `INSERT INTO jobs (org_id, run_id, job_kind, engine_id, required_capabilities, idempotency_key, state, attempts, max_attempts)
       VALUES ($1, $2, 'audit_page', 'playwright_health', '["playwright_health"]'::jsonb, 'dlq-job-1', 'lease_expired', 2, 2)
       RETURNING id`,
      [orgA, runId],
    );
    const jobId = jobRes.rows[0].id as string;

    const dlq = await quarantineDeadLetterJob(appPool, orgA, userId, {
      runId,
      jobId,
      engine: 'playwright_health',
      targetUrl: 'http://127.0.0.1/dead',
      attempts: 2,
      lastError: 'Exhausted max attempts after lease expiry',
    });

    expect(dlq.orgId).toBe(orgA);
    expect(dlq.runId).toBe(runId);
    expect(dlq.jobId).toBe(jobId);
    expect(dlq.engine).toBe('playwright_health');
    expect(dlq.attempts).toBe(2);

    // Org A can read its own dead-letter record
    const orgARows = await withTenantTx(appPool, orgA, userId, async (client) => {
      const res = await client.query(`SELECT id FROM job_dead_letters WHERE id = $1`, [dlq.id]);
      return res.rows;
    });
    expect(orgARows).toHaveLength(1);

    // Org B cannot see Org A's dead-letter record under FORCE ROW LEVEL SECURITY
    const orgBRows = await withTenantTx(appPool, orgB, userId, async (client) => {
      const res = await client.query(`SELECT id FROM job_dead_letters WHERE id = $1`, [dlq.id]);
      return res.rows;
    });
    expect(orgBRows).toHaveLength(0);
  });
});

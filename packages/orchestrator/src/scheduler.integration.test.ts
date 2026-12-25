import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, hashPassword, hashToken, type Pool } from '@qa/db';
import { LOCAL_RESOURCE_LIMITS } from '@qa/domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  claimDueSchedules,
  computeNextRunAt,
  runUptimeCheck,
  type MonitorWorker,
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

describe('@qa/orchestrator scheduler and local uptime', () => {
  let appPool: Pool;
  let migrationPool: Pool;
  let orgA: string;
  let orgB: string;
  let userId: string;
  let projectA: string;
  let envA: string;
  let targetAuthA: string;
  let runPlanA: string;
  let server: http.Server;
  let baseUrl: string;
  let worker: MonitorWorker;
  const requests: string[] = [];

  beforeAll(async () => {
    await loadEnv();
    appPool = createPool(process.env.DATABASE_URL);
    migrationPool = createPool(process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL);

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const uRes = await migrationPool.query(
      `INSERT INTO users (email, display_name, password_hash)
       VALUES ($1, 'Scheduler Test User', $2)
       RETURNING id`,
      [`sched-${suffix}@local`, hashPassword('testpass')],
    );
    userId = uRes.rows[0].id as string;

    const oARes = await migrationPool.query(
      `INSERT INTO organizations (name, slug) VALUES ('Sched Org A', $1) RETURNING id`,
      [`sched-a-${suffix}`],
    );
    orgA = oARes.rows[0].id as string;

    const oBRes = await migrationPool.query(
      `INSERT INTO organizations (name, slug) VALUES ('Sched Org B', $1) RETURNING id`,
      [`sched-b-${suffix}`],
    );
    orgB = oBRes.rows[0].id as string;

    const pRes = await migrationPool.query(
      `INSERT INTO projects (org_id, name, type, created_by)
       VALUES ($1, 'Sched Project A', 'website', $2) RETURNING id`,
      [orgA, userId],
    );
    projectA = pRes.rows[0].id as string;

    server = http.createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      if (req.url === '/healthy') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('OK');
        return;
      }
      if (req.url === '/broken') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Error');
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', () => resolveListen());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind local test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const runner = await migrationPool.query(
      `INSERT INTO runners (org_id, name, token_hash, status, capabilities, last_heartbeat_at)
       VALUES ($1, 'Monitor test worker', $2, 'online', '["http_fetch"]', clock_timestamp()) RETURNING id`,
      [orgA, hashToken(`monitor-${suffix}`)],
    );
    worker = { runnerId: runner.rows[0].id, allowedLocalOrigins: [baseUrl] };

    const eRes = await migrationPool.query(
      `INSERT INTO environments (org_id, project_id, name, kind, base_url)
       VALUES ($1, $2, 'local', 'local', $3) RETURNING id`,
      [orgA, projectA, baseUrl],
    );
    envA = eRes.rows[0].id as string;

    const taRes = await migrationPool.query(
      `INSERT INTO target_authorizations (org_id, project_id, environment_id, allowed_origins, allowed_paths, allow_private_network, approved_by)
       VALUES ($1, $2, $3, $4::jsonb, '["/"]', true, $5) RETURNING id`,
      [orgA, projectA, envA, JSON.stringify([baseUrl]), userId],
    );
    targetAuthA = taRes.rows[0].id as string;

    const rpRes = await migrationPool.query(
      `INSERT INTO run_plans (org_id, project_id, environment_id, initiated_by, target_authorization_id, profile_name, scope, modules, browser_profiles, config_hash)
       VALUES ($1, $2, $3, $4, $5, 'default', '{}'::jsonb, '["playwright_health"]'::jsonb, '["chromium"]'::jsonb, 'hash-1') RETURNING id`,
      [orgA, projectA, envA, userId, targetAuthA],
    );
    runPlanA = rpRes.rows[0].id as string;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
    if (orgA || orgB) {
      await migrationPool.query(`DELETE FROM organizations WHERE id = ANY($1::uuid[])`, [
        [orgA, orgB].filter(Boolean),
      ]);
    }
    if (userId) {
      await migrationPool.query(`DELETE FROM users WHERE id = $1`, [userId]);
    }
    await appPool?.end();
    await migrationPool?.end();
  });

  it('computes nextRunAt for one_time, interval_seconds, and timezone-aware cron', () => {
    const base = new Date('2026-06-01T12:00:00.000Z');

    // one_time future vs already-ran
    expect(
      computeNextRunAt(
        { scheduleKind: 'one_time', nextRunAt: '2026-06-01T13:00:00.000Z', lastRunAt: null },
        base,
      )?.toISOString(),
    ).toBe('2026-06-01T13:00:00.000Z');

    expect(
      computeNextRunAt(
        {
          scheduleKind: 'one_time',
          nextRunAt: '2026-06-01T13:00:00.000Z',
          lastRunAt: '2026-06-01T12:00:00.000Z',
        },
        base,
      ),
    ).toBeNull();

    // recurring interval_seconds
    expect(
      computeNextRunAt({ scheduleKind: 'recurring', intervalSeconds: 90 }, base)?.toISOString(),
    ).toBe('2026-06-01T12:01:30.000Z');

    // recurring cron in UTC: */15 * * * *
    expect(
      computeNextRunAt(
        { scheduleKind: 'recurring', cronExpression: '*/15 * * * *', timezone: 'UTC' },
        new Date('2026-06-01T12:03:20.000Z'),
      )?.toISOString(),
    ).toBe('2026-06-01T12:15:00.000Z');

    // recurring cron in America/New_York (EDT = UTC-4 in June): 09:00 EDT == 13:00 UTC
    expect(
      computeNextRunAt(
        { scheduleKind: 'recurring', cronExpression: '0 9 * * *', timezone: 'America/New_York' },
        new Date('2026-06-01T12:00:00.000Z'),
      )?.toISOString(),
    ).toBe('2026-06-01T13:00:00.000Z');
  });

  it('claims due schedules with FOR UPDATE SKIP LOCKED, enforces missed_policy=run_once and overlap_policy', async () => {
    const now = new Date('2026-06-01T12:00:00.000Z');
    const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);

    // 1. Recurring schedule missed by 2 hours -> run_once (no catch-up flood)
    const missedRes = await migrationPool.query(
      `INSERT INTO schedules
       (org_id, project_id, environment_id, name, schedule_kind, target_kind, interval_seconds, state, overlap_policy, missed_policy, next_run_at, created_by)
       VALUES ($1, $2, $3, 'Missed RunOnce', 'recurring', 'technical_audit', 60, 'active', 'skip', 'run_once', $4, $5)
       RETURNING id`,
      [orgA, projectA, envA, twoHoursAgo.toISOString(), userId],
    );
    const missedId = missedRes.rows[0].id as string;

    // 2. One-time schedule due now -> becomes disabled with next_run_at = NULL
    const oneTimeRes = await migrationPool.query(
      `INSERT INTO schedules
       (org_id, project_id, environment_id, name, schedule_kind, target_kind, state, overlap_policy, missed_policy, next_run_at, created_by)
       VALUES ($1, $2, $3, 'OneTime Due', 'one_time', 'functional_suite', 'active', 'skip', 'run_once', $4, $5)
       RETURNING id`,
      [orgA, projectA, envA, now.toISOString(), userId],
    );
    const oneTimeId = oneTimeRes.rows[0].id as string;

    // 3. Paused schedule due now -> must NOT be claimed
    const pausedRes = await migrationPool.query(
      `INSERT INTO schedules
       (org_id, project_id, environment_id, name, schedule_kind, target_kind, interval_seconds, state, next_run_at, created_by)
       VALUES ($1, $2, $3, 'Paused', 'recurring', 'technical_audit', 60, 'paused', $4, $5)
       RETURNING id`,
      [orgA, projectA, envA, now.toISOString(), userId],
    );
    const pausedId = pausedRes.rows[0].id as string;

    const firstClaim = await claimDueSchedules(appPool, orgA, now);
    const claimedIds = firstClaim.map((r) => r.schedule.id);
    expect(claimedIds).toContain(missedId);
    expect(claimedIds).toContain(oneTimeId);
    expect(claimedIds).not.toContain(pausedId);

    const missedItem = firstClaim.find((r) => r.schedule.id === missedId)!;
    expect(missedItem.action).toBe('claimed');
    // Next run must be computed from `now` (+60s), NOT from twoHoursAgo
    expect(missedItem.updatedNextRunAt?.toISOString()).toBe('2026-06-01T12:01:00.000Z');
    expect(missedItem.updatedLastRunAt?.toISOString()).toBe(now.toISOString());

    // Second claim at the same `now` must return empty (no catch-up flood, one_time disabled)
    const secondClaim = await claimDueSchedules(appPool, orgA, now);
    expect(secondClaim).toHaveLength(0);

    // Cross-tenant: orgB sees 0 schedules
    const orgBClaim = await claimDueSchedules(appPool, orgB, now);
    expect(orgBClaim).toHaveLength(0);

    // Now test overlap_policy: insert an active 'running' run in (orgA, projectA, envA)
    const activeRunRes = await migrationPool.query(
      `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, status)
       VALUES ($1, $2, $3, $4, 'running') RETURNING id`,
      [orgA, projectA, envA, runPlanA],
    );
    const activeRunId = activeRunRes.rows[0].id as string;

    const queueSchedRes = await migrationPool.query(
      `INSERT INTO schedules
       (org_id, project_id, environment_id, name, schedule_kind, target_kind, interval_seconds, state, overlap_policy, next_run_at, created_by)
       VALUES ($1, $2, $3, 'Queue Overlap', 'recurring', 'technical_audit', 60, 'active', 'queue', $4, $5)
       RETURNING id`,
      [orgA, projectA, envA, '2026-06-01T12:01:00.000Z', userId],
    );
    const queueId = queueSchedRes.rows[0].id as string;

    const overlapTime = new Date('2026-06-01T12:01:00.000Z');
    const overlapClaim = await claimDueSchedules(appPool, orgA, overlapTime);
    const skipped = overlapClaim.find((r) => r.schedule.id === missedId)!;
    const queued = overlapClaim.find((r) => r.schedule.id === queueId)!;

    expect(skipped.action).toBe('skipped_overlap');
    expect(skipped.hasActiveOverlap).toBe(true);
    expect(queued.action).toBe('claimed');
    expect(queued.hasActiveOverlap).toBe(true);

    // Clean up test rows so subsequent tests aren't affected
    await migrationPool.query(`DELETE FROM runs WHERE id = $1`, [activeRunId]);
    await migrationPool.query(`DELETE FROM schedules WHERE id = ANY($1::uuid[])`, [
      [missedId, oneTimeId, pausedId, queueId],
    ]);
  });

  describe('local HTTP monitor authorization and dispatch', () => {
    let due: Date;
    let scheduleId: string;

    beforeEach(async () => {
      requests.length = 0;
      due = new Date();
      await migrationPool.query('UPDATE runners SET last_heartbeat_at=clock_timestamp() WHERE id=$1', [worker.runnerId]);
      const result = await migrationPool.query(
        `INSERT INTO schedules
         (org_id, project_id, environment_id, name, schedule_kind, target_kind, target_url, interval_seconds,
          state, next_run_at, created_by)
         VALUES ($1, $2, $3, 'Local Uptime', 'uptime_check', 'uptime_http', $4, 60, 'active', $5, $6) RETURNING id`,
        [orgA, projectA, envA, baseUrl + '/healthy', due, userId],
      );
      scheduleId = result.rows[0].id;
    });

    afterEach(async () => {
      await migrationPool.query("DELETE FROM schedules WHERE org_id=$1 AND target_kind='uptime_http'", [orgA]);
      await migrationPool.query('DELETE FROM target_authorizations WHERE environment_id=$1 AND id<>$2', [envA, targetAuthA]);
      await migrationPool.query('UPDATE organizations SET is_suspended=false WHERE id=$1', [orgA]);
      await migrationPool.query(
        `UPDATE runners SET revoked_at=NULL, capabilities='["http_fetch"]', last_heartbeat_at=clock_timestamp() WHERE id=$1`,
        [worker.runnerId],
      );
    });

    async function claim() {
      const results = await claimDueSchedules(appPool, orgA, due, worker);
      expect(results).toHaveLength(1);
      const result = results[0]!;
      expect(result.action).toBe('claimed');
      expect(result.schedule.id).toBe(scheduleId);
      expect(result.schedule.lastRunAt).toEqual(due);
      expect(result.updatedNextRunAt).toEqual(new Date(due.getTime() + 60_000));
      due = result.updatedNextRunAt!;
      return result.schedule;
    }

    async function newerGrant(paths: string[], allowPrivate: boolean) {
      await migrationPool.query(
        `INSERT INTO target_authorizations
         (org_id, project_id, environment_id, allowed_origins, allowed_paths, allow_private_network, approved_by, approved_at)
         SELECT org_id, project_id, environment_id, allowed_origins, $2::jsonb, $3, approved_by,
                greatest(clock_timestamp(), approved_at + interval '1 millisecond')
         FROM target_authorizations WHERE id=$1`,
        [targetAuthA, JSON.stringify(paths), allowPrivate],
      );
    }

    async function recordedChecks() {
      const checks = await migrationPool.query('SELECT status_code FROM uptime_checks WHERE schedule_id=$1', [scheduleId]);
      return checks.rows.map(row => row.status_code);
    }

    it('records HTTP 500 failures, deduplicates alerts and resets the count on recovery', async () => {
      await migrationPool.query('UPDATE schedules SET target_url=$1 WHERE id=$2', [baseUrl + '/broken', scheduleId]);
      const first = await runUptimeCheck(appPool, await claim(), worker);
      expect(first).toMatchObject({ ok: false, statusCode: 500, consecutiveFailures: 1, notificationCreated: true });
      const second = await runUptimeCheck(appPool, await claim(), worker);
      expect(second).toMatchObject({ ok: false, statusCode: 500, consecutiveFailures: 2, notificationCreated: false });
      const notifications = await migrationPool.query(
        'SELECT COUNT(*)::int AS cnt FROM notifications WHERE org_id=$1 AND dedup_key=$2',
        [orgA, 'uptime_down:' + scheduleId],
      );
      expect(notifications.rows[0].cnt).toBe(1);
      await migrationPool.query('UPDATE schedules SET target_url=$1 WHERE id=$2', [baseUrl + '/healthy', scheduleId]);
      const recovery = await runUptimeCheck(appPool, await claim(), worker);
      expect(recovery).toMatchObject({ ok: true, statusCode: 200, consecutiveFailures: 0 });
      expect(requests).toEqual(['GET /broken', 'GET /broken', 'GET /healthy']);
      expect((await recordedChecks()).sort()).toEqual([200, 500, 500]);
    });

    const denials = [
      'suspended organization', 'revoked runner', 'paused schedule', 'narrowed paths',
      'private network denied', 'stale heartbeat', 'missing capability', 'monitor limit exceeded',
    ] as const;

    async function invalidate(reason: typeof denials[number]) {
      switch (reason) {
        case 'suspended organization':
          return migrationPool.query('UPDATE organizations SET is_suspended=true WHERE id=$1', [orgA]);
        case 'revoked runner':
          return migrationPool.query('UPDATE runners SET revoked_at=clock_timestamp() WHERE id=$1', [worker.runnerId]);
        case 'paused schedule':
          return migrationPool.query("UPDATE schedules SET state='paused' WHERE id=$1", [scheduleId]);
        case 'narrowed paths':
          return newerGrant(['/other'], true);
        case 'private network denied':
          return newerGrant(['/'], false);
        case 'stale heartbeat':
          return migrationPool.query("UPDATE runners SET last_heartbeat_at=clock_timestamp()-interval '2 minutes' WHERE id=$1", [worker.runnerId]);
        case 'missing capability':
          return migrationPool.query("UPDATE runners SET capabilities='[]' WHERE id=$1", [worker.runnerId]);
        case 'monitor limit exceeded':
          return migrationPool.query(
            `INSERT INTO schedules (org_id, project_id, environment_id, name, schedule_kind, target_kind, target_url,
                                    interval_seconds, state, next_run_at, created_by)
             SELECT org_id, project_id, environment_id, name, schedule_kind, target_kind, target_url,
                    interval_seconds, 'paused', next_run_at, created_by
               FROM schedules CROSS JOIN generate_series(1, $2::int) WHERE id=$1`,
            [scheduleId, LOCAL_RESOURCE_LIMITS.scheduledMonitors],
          );
      }
    }

    it.each(denials)('does not claim a due monitor with %s', async reason => {
      await invalidate(reason);
      expect(await claimDueSchedules(appPool, orgA, due, worker)).toEqual([]);
      const result = await migrationPool.query('SELECT last_status, last_run_at, next_run_at FROM schedules WHERE id=$1', [scheduleId]);
      expect(result.rows[0]).toEqual({ last_status: null, last_run_at: null, next_run_at: due });
      expect(requests).toEqual([]);
      expect(await recordedChecks()).toEqual([]);
    });

    it.each(denials)('rechecks %s after claim and sends zero requests', async reason => {
      const claimed = await claim();
      await invalidate(reason);
      const rejection = reason === 'paused schedule' ? /Stale or inactive uptime claim/ : /SSRF\/egress policy blocked/;
      await expect(runUptimeCheck(appPool, claimed, worker)).rejects.toThrow(rejection);
      expect(requests).toEqual([]);
      expect(await recordedChecks()).toEqual([]);
    });

    it('requires an eligible local worker with the bound origin at claim and dispatch', async () => {
      const noOrigin: MonitorWorker = { runnerId: worker.runnerId, allowedLocalOrigins: [] };
      expect(await claimDueSchedules(appPool, orgA, due)).toEqual([]);
      expect(await claimDueSchedules(appPool, orgA, due, noOrigin)).toEqual([]);
      const claimed = await claim();
      await expect(runUptimeCheck(appPool, claimed, noOrigin)).rejects.toThrow(/SSRF\/egress policy blocked/);
      expect(requests).toEqual([]);
      expect(await recordedChecks()).toEqual([]);
    });

    it('allows only one concurrent claim and one dispatch, including replay attempts', async () => {
      const claims = (await Promise.all([
        claimDueSchedules(appPool, orgA, due, worker),
        claimDueSchedules(appPool, orgA, due, worker),
      ])).flat();
      expect(claims).toHaveLength(1);
      expect(claims[0]!.action).toBe('claimed');
      const claimed = claims[0]!.schedule;
      expect(claimed.id).toBe(scheduleId);
      const outcomes = await Promise.allSettled([
        runUptimeCheck(appPool, claimed, worker),
        runUptimeCheck(appPool, claimed, worker),
      ]);
      expect(outcomes.filter(item => item.status === 'fulfilled')).toEqual([
        { status: 'fulfilled', value: expect.objectContaining({ ok: true, statusCode: 200 }) },
      ]);
      const rejected = outcomes.find(item => item.status === 'rejected');
      expect(rejected?.reason).toHaveProperty('message', 'Stale or inactive uptime claim');
      await expect(runUptimeCheck(appPool, claimed, worker)).rejects.toThrow(/Stale or inactive uptime claim/);
      expect(requests).toEqual(['GET /healthy']);
      expect(await recordedChecks()).toEqual([200]);
    });
  });
});

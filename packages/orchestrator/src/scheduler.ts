import { withTenantTx, type Pool, type PoolClient } from '@qa/db';
import { LOCAL_RESOURCE_LIMITS } from '@qa/domain';
import { safeFetch, validateTargetUrl, type EgressPolicy } from '@qa/discovery';

export type ScheduleKind = 'one_time' | 'recurring' | 'uptime_check';
export type TargetKind = 'technical_audit' | 'functional_suite' | 'visual_regression' | 'uptime_http';
export type ScheduleState = 'active' | 'paused' | 'disabled';
export type OverlapPolicy = 'skip' | 'queue';
export type MissedPolicy = 'skip' | 'run_once';

export interface ScheduleRecord {
  id: string;
  orgId: string;
  projectId: string;
  environmentId: string;
  name: string;
  scheduleKind: ScheduleKind;
  targetKind: TargetKind;
  targetRefId: string | null;
  targetUrl: string | null;
  scopeMode: string;
  modules: string[];
  cronExpression: string | null;
  intervalSeconds: number | null;
  timezone: string;
  state: ScheduleState;
  overlapPolicy: OverlapPolicy;
  missedPolicy: MissedPolicy;
  maxRetries: number;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  lastStatus: string | null;
  consecutiveFailures: number;
  createdBy: string;
  createdAt: Date;
}

export interface ScheduleTimingInput {
  scheduleKind: ScheduleKind;
  cronExpression?: string | null;
  intervalSeconds?: number | null;
  timezone?: string;
  nextRunAt?: Date | string | null;
  lastRunAt?: Date | string | null;
}

export interface ClaimedScheduleResult {
  schedule: ScheduleRecord;
  action: 'claimed' | 'skipped_overlap' | 'skipped_missed';
  hasActiveOverlap: boolean;
  previousNextRunAt: Date | null;
  updatedNextRunAt: Date | null;
  updatedLastRunAt: Date | null;
}

export interface UptimeCheckResult {
  checkId: string;
  scheduleId: string;
  targetUrl: string;
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  errorMessage: string | null;
  consecutiveFailures: number;
  notificationCreated: boolean;
  notificationId: string | null;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function parseCronField(expr: string, min: number, max: number, normalizeSeven = false): Set<number> {
  const values = new Set<number>();
  const parts = expr.split(',');

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) throw new Error(`Invalid empty cron segment in "${expr}"`);

    const [rangePart, stepPart] = part.split('/');
    if (!rangePart) throw new Error(`Invalid cron segment "${part}"`);
    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step "${part}"`);
    }

    let start: number;
    let end: number;

    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const [aStr, bStr] = rangePart.split('-');
      start = Number(aStr);
      end = Number(bStr);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
        throw new Error(`Invalid cron range "${part}"`);
      }
    } else {
      const single = Number(rangePart);
      if (!Number.isInteger(single)) {
        throw new Error(`Invalid cron value "${part}"`);
      }
      start = single;
      end = stepPart !== undefined ? max : single;
    }

    for (let v = start; v <= end; v += step) {
      const normalized = normalizeSeven && v === 7 ? 0 : v;
      if (normalized < min || normalized > max) {
        throw new Error(`Cron value ${v} out of range [${min}, ${max}]`);
      }
      values.add(normalized);
    }
  }

  return values;
}

function getZonedParts(
  date: Date,
  formatter: Intl.DateTimeFormat,
): { month: number; day: number; hour: number; minute: number; weekday: number } {
  const parts = formatter.formatToParts(date);
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let weekday = 0;

  for (const p of parts) {
    if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'weekday') weekday = WEEKDAY_MAP[p.value] ?? 0;
  }

  return { month, day, hour, minute, weekday };
}

function computeNextCronDate(cronExpression: string, timezone: string, fromDate: Date): Date {
  const fields = cronExpression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Unsupported cron expression "${cronExpression}": expected 5 fields`);
  }

  const [minExpr, hourExpr, domExpr, monthExpr, dowExpr] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  const minutes = parseCronField(minExpr, 0, 59);
  const hours = parseCronField(hourExpr, 0, 23);
  const doms = parseCronField(domExpr, 1, 31);
  const months = parseCronField(monthExpr, 1, 12);
  const dows = parseCronField(dowExpr, 0, 6, true);

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hour12: false,
  });

  // Start at the next whole minute strictly after fromDate
  let cursorMs = Math.floor(fromDate.getTime() / 60_000) * 60_000 + 60_000;
  const maxIterations = 366 * 24 * 60;

  for (let i = 0; i < maxIterations; i++) {
    const candidate = new Date(cursorMs);
    const z = getZonedParts(candidate, formatter);

    if (!months.has(z.month) || !doms.has(z.day) || !dows.has(z.weekday)) {
      cursorMs += (60 - z.minute) * 60_000;
      continue;
    }
    if (!hours.has(z.hour)) {
      cursorMs += (60 - z.minute) * 60_000;
      continue;
    }
    if (minutes.has(z.minute)) {
      return candidate;
    }
    cursorMs += 60_000;
  }

  throw new Error(`Could not find next cron run within 366 days for "${cronExpression}"`);
}

/**
 * Compute the next run timestamp for a schedule starting from `fromDate`.
 * Returns `null` for completed/past `one_time` schedules or unconfigured schedules.
 */
export function computeNextRunAt(schedule: ScheduleTimingInput, fromDate: Date = new Date()): Date | null {
  const timezone = schedule.timezone || 'UTC';

  if (schedule.scheduleKind === 'one_time') {
    if (schedule.lastRunAt) return null;
    if (!schedule.nextRunAt) return null;
    const scheduled = new Date(schedule.nextRunAt);
    if (Number.isNaN(scheduled.getTime())) return null;
    return scheduled.getTime() > fromDate.getTime() ? scheduled : null;
  }

  if (schedule.intervalSeconds !== undefined && schedule.intervalSeconds !== null) {
    if (schedule.intervalSeconds <= 0) {
      throw new Error(`intervalSeconds must be positive, got ${schedule.intervalSeconds}`);
    }
    return new Date(fromDate.getTime() + schedule.intervalSeconds * 1000);
  }

  if (schedule.cronExpression) {
    return computeNextCronDate(schedule.cronExpression, timezone, fromDate);
  }

  return null;
}

function mapScheduleRow(row: Record<string, unknown>): ScheduleRecord {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    projectId: row.project_id as string,
    environmentId: row.environment_id as string,
    name: row.name as string,
    scheduleKind: row.schedule_kind as ScheduleKind,
    targetKind: row.target_kind as TargetKind,
    targetRefId: (row.target_ref_id as string | null) ?? null,
    targetUrl: (row.target_url as string | null) ?? null,
    scopeMode: row.scope_mode as string,
    modules: Array.isArray(row.modules) ? (row.modules as string[]) : [],
    cronExpression: (row.cron_expression as string | null) ?? null,
    intervalSeconds: (row.interval_seconds as number | null) ?? null,
    timezone: (row.timezone as string) ?? 'UTC',
    state: row.state as ScheduleState,
    overlapPolicy: row.overlap_policy as OverlapPolicy,
    missedPolicy: row.missed_policy as MissedPolicy,
    maxRetries: Number(row.max_retries ?? 1),
    nextRunAt: row.next_run_at ? new Date(row.next_run_at as string | Date) : null,
    lastRunAt: row.last_run_at ? new Date(row.last_run_at as string | Date) : null,
    lastStatus: (row.last_status as string | null) ?? null,
    consecutiveFailures: Number(row.consecutive_failures ?? 0),
    createdBy: row.created_by as string,
    createdAt: new Date(row.created_at as string | Date),
  };
}

export interface MonitorWorker {
  runnerId: string;
  allowedLocalOrigins: string[];
}

// Read the effective grant at claim time and again at dispatch. A previous
// schedule approval cannot authorize a suspended organization or stale worker.
async function monitorPolicy(
  client: PoolClient, schedule: ScheduleRecord, worker: MonitorWorker,
): Promise<EgressPolicy | null> {
  if (schedule.state !== 'active' || schedule.targetKind !== 'uptime_http' || !schedule.targetUrl) return null;
  const { rows: [grant] } = await client.query(
    `SELECT a.allowed_origins, a.allowed_paths, a.allow_private_network
       FROM target_authorizations a
       JOIN environments e ON e.org_id=a.org_id AND e.project_id=a.project_id AND e.id=a.environment_id
       JOIN organizations o ON o.id=a.org_id AND NOT o.is_suspended
       JOIN runners w ON w.org_id=a.org_id AND w.id=$4
      WHERE a.org_id=$1 AND a.project_id=$2 AND a.environment_id=$3
        AND w.status='online' AND NOT w.draining AND NOT w.maintenance_mode AND w.revoked_at IS NULL
        AND w.last_heartbeat_at > clock_timestamp() - interval '60 seconds'
        AND (w.credential_expires_at IS NULL OR w.credential_expires_at>clock_timestamp())
        AND w.capabilities @> '["http_fetch"]'::jsonb
        AND (SELECT count(*) FROM jobs j WHERE j.org_id=w.org_id AND j.lease_owner=w.id
             AND j.state IN ('leased','executing') AND j.lease_expires_at>clock_timestamp()) < w.max_concurrency
        AND (SELECT count(*) FROM schedules s WHERE s.org_id=a.org_id AND s.target_kind='uptime_http') <= $5
      ORDER BY a.approved_at DESC, a.id LIMIT 1 FOR SHARE OF a, e, w`,
    [schedule.orgId, schedule.projectId, schedule.environmentId, worker.runnerId, LOCAL_RESOURCE_LIMITS.scheduledMonitors],
  );
  if (!grant?.allow_private_network || !Array.isArray(grant.allowed_paths) || !grant.allowed_paths.length ||
      !grant.allowed_paths.every((p: unknown) => typeof p === 'string' && p.startsWith('/')) ||
      !Array.isArray(grant.allowed_origins)) return null;
  const allowedOrigins = worker.allowedLocalOrigins.filter(origin => grant.allowed_origins.includes(origin));
  const policy = { allowedOrigins, allowedLocalOrigins: allowedOrigins, allowPrivateTargets: true,
    allowedPathGroups: [grant.allowed_paths] };
  const target = await validateTargetUrl(schedule.targetUrl, policy);
  if (!target.ok || !['127.0.0.1','localhost'].includes(target.url.hostname) || target.url.search || target.url.hash) return null;
  return policy;
}

/**
 * Claim due active schedules for an organization using `FOR UPDATE SKIP LOCKED`.
 * Respects `overlap_policy` ('skip' vs 'queue') and `missed_policy` ('run_once' - no catch-up flood, vs 'skip').
 */
export async function claimDueSchedules(
  pool: Pool,
  orgId: string,
  now: Date = new Date(),
  worker?: MonitorWorker,
): Promise<ClaimedScheduleResult[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);

    const dueRes = await client.query(
      `SELECT *
       FROM schedules
       WHERE org_id = $1
         AND state = 'active'
         AND next_run_at IS NOT NULL
         AND next_run_at <= $2
       ORDER BY next_run_at ASC
       FOR UPDATE SKIP LOCKED`,
      [orgId, now.toISOString()],
    );

    const results: ClaimedScheduleResult[] = [];

    for (const rawRow of dueRes.rows) {
      const schedule = mapScheduleRow(rawRow as Record<string, unknown>);
      if (schedule.targetKind === 'uptime_http' && (!worker || !await monitorPolicy(client, schedule, worker))) continue;
      const previousNextRunAt = schedule.nextRunAt;

      // Check for any active in-flight run in the same project & environment
      const activeRunRes = await client.query(
        `SELECT 1 FROM runs
         WHERE org_id = $1
           AND project_id = $2
           AND environment_id = $3
           AND status IN ('queued', 'discovering', 'running', 'verifying')
         LIMIT 1`,
        [orgId, schedule.projectId, schedule.environmentId],
      );
      const hasActiveOverlap = (activeRunRes.rowCount ?? 0) > 0;

      // Always compute nextRunAt from `now` so missed runs never cause a catch-up flood
      const nextRunAt =
        schedule.scheduleKind === 'one_time'
          ? null
          : computeNextRunAt(schedule, now);

      const missedWindowMs =
        schedule.intervalSeconds !== null
          ? schedule.intervalSeconds * 1000
          : 60_000;
      const isMissedWindow =
        schedule.missedPolicy === 'skip' &&
        previousNextRunAt !== null &&
        now.getTime() - previousNextRunAt.getTime() > missedWindowMs;

      if (hasActiveOverlap && schedule.overlapPolicy === 'skip') {
        await client.query(
          `UPDATE schedules
           SET next_run_at = $2,
               last_status = 'skipped_overlap',
               state = CASE WHEN schedule_kind = 'one_time' THEN 'disabled' ELSE state END
           WHERE id = $1`,
          [schedule.id, nextRunAt ? nextRunAt.toISOString() : null],
        );
        results.push({
          schedule: { ...schedule, nextRunAt, lastStatus: 'skipped_overlap' },
          action: 'skipped_overlap',
          hasActiveOverlap: true,
          previousNextRunAt,
          updatedNextRunAt: nextRunAt,
          updatedLastRunAt: schedule.lastRunAt,
        });
        continue;
      }

      if (isMissedWindow) {
        await client.query(
          `UPDATE schedules
           SET next_run_at = $2,
               last_status = 'skipped_missed',
               state = CASE WHEN schedule_kind = 'one_time' THEN 'disabled' ELSE state END
           WHERE id = $1`,
          [schedule.id, nextRunAt ? nextRunAt.toISOString() : null],
        );
        results.push({
          schedule: { ...schedule, nextRunAt, lastStatus: 'skipped_missed' },
          action: 'skipped_missed',
          hasActiveOverlap,
          previousNextRunAt,
          updatedNextRunAt: nextRunAt,
          updatedLastRunAt: schedule.lastRunAt,
        });
        continue;
      }

      await client.query(
        `UPDATE schedules
         SET next_run_at = $2,
             last_run_at = $3,
             last_status = 'claimed',
             state = CASE WHEN schedule_kind = 'one_time' AND target_kind <> 'uptime_http' THEN 'disabled' ELSE state END
         WHERE id = $1`,
        [schedule.id, nextRunAt ? nextRunAt.toISOString() : null, now.toISOString()],
      );

      results.push({
        schedule: {
          ...schedule,
          nextRunAt,
          lastRunAt: now,
          lastStatus: 'claimed',
          state: schedule.scheduleKind === 'one_time' && schedule.targetKind !== 'uptime_http' ? 'disabled' : schedule.state,
        },
        action: 'claimed',
        hasActiveOverlap,
        previousNextRunAt,
        updatedNextRunAt: nextRunAt,
        updatedLastRunAt: now,
      });
    }

    await client.query('COMMIT');
    return results;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Perform an SSRF-safe HTTP uptime check for a schedule, record an `uptime_checks` row,
 * update `consecutive_failures`, and create a deduplicated `notifications` row when failing.
 */
export async function runUptimeCheck(
  pool: Pool,
  claim: ScheduleRecord,
  worker: MonitorWorker,
  options?: { timeoutMs?: number },
): Promise<UptimeCheckResult> {
  // Consume exactly one pending claim. Never dispatch a caller-supplied URL.
  const { schedule, egressPolicy } = await withTenantTx(pool, claim.orgId, null, async (client) => {
    const { rows: [row] } = await client.query(
      `SELECT * FROM schedules WHERE org_id=$1 AND id=$2 AND last_status='claimed'
         AND state='active' AND last_run_at=$3 AND target_kind='uptime_http' FOR UPDATE`,
      [claim.orgId, claim.id, claim.lastRunAt],
    );
    if (!row || row.target_url !== claim.targetUrl || row.project_id !== claim.projectId ||
        row.environment_id !== claim.environmentId) throw new Error('Stale or inactive uptime claim');
    const current = mapScheduleRow(row);
    const policy = await monitorPolicy(client, current, worker);
    if (!policy) throw new Error('SSRF/egress policy blocked or monitor worker ineligible');
    await client.query("UPDATE schedules SET last_status='checking' WHERE id=$1", [current.id]);
    return { schedule: current, egressPolicy: policy };
  });
  if (!schedule.targetUrl) throw new Error('Missing monitor URL');

  const timeoutMs = options?.timeoutMs ?? 10_000;
  const started = performance.now();
  let ok = false;
  let statusCode: number | null = null;
  let errorMessage: string | null = null;

  try {
    const res = await safeFetch(schedule.targetUrl, egressPolicy, {
      method: 'GET',
      maxRedirects: 0,
      signal: AbortSignal.timeout(timeoutMs),
    });
    statusCode = res.status;
    ok = res.status >= 200 && res.status < 400;
    if (!ok) {
      errorMessage = `HTTP ${res.status}`;
    }
    await res.body?.cancel().catch(() => undefined);
  } catch (err) {
    ok = false;
    statusCode = null;
    errorMessage = err instanceof Error ? err.message : String(err);
  }

  const latencyMs = Math.max(0, Math.round(performance.now() - started));

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [schedule.orgId]);

    const current = await client.query(
      `SELECT * FROM schedules WHERE id=$1 AND org_id=$2 AND state='active' AND last_status='checking'
         AND last_run_at=$3 AND target_url=$4 FOR UPDATE`,
      [schedule.id, schedule.orgId, schedule.lastRunAt, schedule.targetUrl],
    );
    if (!current.rows[0] || !await monitorPolicy(client, mapScheduleRow(current.rows[0]), worker)) {
      throw new Error('Discarded late or unauthorized monitor result');
    }
    const checkRes = await client.query(
      `INSERT INTO uptime_checks
       (org_id, schedule_id, project_id, environment_id, target_url, status_code, latency_ms, ok, error_message)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        schedule.orgId,
        schedule.id,
        schedule.projectId,
        schedule.environmentId,
        schedule.targetUrl,
        statusCode,
        latencyMs,
        ok,
        errorMessage,
      ],
    );
    const checkId = checkRes.rows[0].id as string;

    const schedRes = await client.query(
      `UPDATE schedules
       SET state = CASE WHEN schedule_kind='one_time' THEN 'disabled' ELSE state END,
           consecutive_failures = CASE WHEN $2 THEN 0 ELSE consecutive_failures + 1 END,
           last_status = CASE WHEN $2 THEN 'up' ELSE 'down' END,
           last_run_at = NOW()
       WHERE id = $1
       RETURNING consecutive_failures`,
      [schedule.id, ok],
    );
    const consecutiveFailures = Number(schedRes.rows[0]?.consecutive_failures ?? (ok ? 0 : 1));

    let notificationCreated = false;
    let notificationId: string | null = null;

    if (!ok) {
      const dedupKey = `uptime_down:${schedule.id}`;
      const existingNotif = await client.query(
        `SELECT id FROM notifications
         WHERE org_id = $1
           AND dedup_key = $2
           AND acknowledged_at IS NULL
         LIMIT 1`,
        [schedule.orgId, dedupKey],
      );

      if ((existingNotif.rowCount ?? 0) === 0) {
        const notifRes = await client.query(
          `INSERT INTO notifications
           (org_id, project_id, severity, category, dedup_key, title, body)
           VALUES ($1, $2, $3, 'uptime', $4, $5, $6)
           RETURNING id`,
          [
            schedule.orgId,
            schedule.projectId,
            consecutiveFailures >= 3 ? 'critical' : 'high',
            dedupKey,
            `Uptime check failed: ${schedule.name || schedule.targetUrl}`,
            `Target ${schedule.targetUrl} failed (${errorMessage ?? 'unknown error'}). Consecutive failures: ${consecutiveFailures}.`,
          ],
        );
        notificationCreated = true;
        notificationId = notifRes.rows[0].id as string;
      }
    }

    await client.query('COMMIT');
    return {
      checkId,
      scheduleId: schedule.id,
      targetUrl: schedule.targetUrl,
      ok,
      statusCode,
      latencyMs,
      errorMessage,
      consecutiveFailures,
      notificationCreated,
      notificationId,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

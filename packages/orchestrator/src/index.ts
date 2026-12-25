import { randomUUID } from 'node:crypto';
import type { EngineResult, JobState, RunStatus } from '@qa/contracts';
import { computeFindingFingerprint } from '@qa/domain';
import type { Pool, PoolClient } from '@qa/db';

export interface LeasedJob {
  id: string;
  orgId: string;
  runId: string;
  jobKind: 'discover' | 'audit_page' | 'aggregate_run' | 'retest_finding';
  engineId: string | null;
  pageId: string | null;
  profileId: string | null;
  inputPayload: Record<string, unknown>;
  leaseToken: string;
  attempts: number;
  maxAttempts: number;
}

export type JobLeaseIdentity = Pick<LeasedJob, 'orgId' | 'runId'> & { jobId: string; leaseToken: string };
export interface JobArtifact {
  id: string;
  objectKey: string;
  kind: string;
  sha256: string;
  mimeType: string;
  byteSize: number;
}

// Lock the run before the job, matching the cancellation route's lock order.
export async function lockCurrentJobLease(client: PoolClient, lease: JobLeaseIdentity) {
  const { rows: [run] } = await client.query<{ cancelled: boolean; project_id: string; environment_id: string }>(
    `SELECT cancel_requested_at IS NOT NULL AS cancelled, project_id, environment_id FROM runs
     WHERE org_id = $1 AND id = $2 AND status IN ('queued', 'discovering', 'running', 'verifying', 'cancelled') FOR UPDATE`,
    [lease.orgId, lease.runId],
  );
  if (!run) return null;
  const { rows: [job] } = await client.query<{ engine_id: string | null }>(
    `SELECT j.engine_id FROM jobs j JOIN runners w ON w.id = j.lease_owner AND w.org_id = j.org_id
     WHERE j.id = $1 AND j.org_id = $2 AND j.run_id = $3 AND j.lease_token = $4
       AND j.state IN ('leased', 'executing') AND j.lease_expires_at > clock_timestamp()
       AND w.status = 'online' AND NOT w.maintenance_mode AND w.revoked_at IS NULL
       AND (w.credential_expires_at IS NULL OR w.credential_expires_at > clock_timestamp())
     FOR UPDATE OF j`, [lease.jobId, lease.orgId, lease.runId, lease.leaseToken],
  );
  return job ? { ...run, engineId: job.engine_id } : null;
}

/**
 * Reclaim expired leases back to pending (if attempts < max_attempts) or mark lease_expired.
 * Scoped to orgId so qa_app (FORCE ROW LEVEL SECURITY) can reclaim leases safely.
 */
export async function reclaimExpiredLeases(pool: Pool, orgId?: string): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (orgId) {
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
    }
    const res = await client.query<{ run_id: string }>(`
      UPDATE jobs j
      SET
        state = CASE WHEN r.cancel_requested_at IS NOT NULL THEN 'cancelled'
                     WHEN attempts < max_attempts THEN 'pending' ELSE 'lease_expired' END,
        lease_owner = NULL,
        lease_token = NULL,
        lease_expires_at = NULL,
        ended_at = CASE WHEN attempts >= max_attempts OR r.cancel_requested_at IS NOT NULL THEN NOW() ELSE j.ended_at END
      FROM runs r
      WHERE r.id = j.run_id AND r.org_id = j.org_id AND j.state IN ('leased', 'executing')
        AND j.lease_expires_at <= clock_timestamp()
      RETURNING j.run_id
    `);
    await client.query('COMMIT');
    if (res.rows.length) {
      await client.query('BEGIN');
      if (orgId) await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      await client.query(`UPDATE runs r SET ended_at = now(), status = CASE
          WHEN r.cancel_requested_at IS NOT NULL THEN 'cancelled'
          WHEN EXISTS (SELECT 1 FROM jobs j WHERE j.run_id = r.id AND j.org_id = r.org_id AND j.state = 'succeeded') THEN 'partial'
          ELSE 'failed' END
        WHERE r.id = ANY($1::uuid[]) AND r.status IN ('queued','discovering','running','verifying')
          AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.run_id = r.id AND j.org_id = r.org_id AND j.state IN ('pending','leased','executing'))`,
      [[...new Set(res.rows.map((row) => row.run_id))]]);
      await client.query('COMMIT');
    }
    return res.rowCount ?? 0;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Claim the next available job matching runner's org and capabilities using FOR UPDATE SKIP LOCKED.
 */
export async function claimNextJob(
  pool: Pool,
  params: {
    orgId: string;
    runnerId: string;
    capabilities: string[];
    leaseDurationSeconds?: number;
  },
): Promise<LeasedJob | null> {
  const leaseSec = params.leaseDurationSeconds ?? 60;
  const leaseToken = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [params.orgId]);

    const { rows: [runner] } = await client.query<{ capabilities: string[]; max_concurrency: number }>(
      `SELECT capabilities, max_concurrency FROM runners WHERE id = $1 AND org_id = $2
        AND EXISTS (SELECT 1 FROM organizations o WHERE o.id=$2 AND NOT o.is_suspended)
        AND status = 'online' AND NOT draining AND NOT maintenance_mode AND revoked_at IS NULL
        AND (credential_expires_at IS NULL OR credential_expires_at > clock_timestamp()) FOR UPDATE`, [params.runnerId, params.orgId],
    );
    if (!runner) {
      await client.query('COMMIT');
      return null;
    }

    // Find next pending job whose run is not cancelled and whose required_capabilities are a subset of runner capabilities
    const pick = await client.query(
      `SELECT j.id, j.org_id, j.run_id, j.job_kind, j.engine_id, j.page_id, j.profile_id,
              j.input_payload, j.attempts, j.max_attempts
       FROM jobs j
       JOIN runs r ON r.id = j.run_id AND r.org_id = j.org_id
       WHERE j.org_id = $1
         AND j.state = 'pending'
         AND r.cancel_requested_at IS NULL
         AND r.status IN ('queued', 'discovering', 'running', 'verifying')
         AND j.required_capabilities <@ $2::jsonb
         AND (SELECT count(*) FROM jobs active WHERE active.org_id = $1 AND active.lease_owner = $3
              AND active.state IN ('leased','executing') AND active.lease_expires_at > clock_timestamp()) < $4
       ORDER BY
         CASE j.job_kind
           WHEN 'discover' THEN 1
           WHEN 'audit_page' THEN 2
           WHEN 'retest_finding' THEN 2
           WHEN 'aggregate_run' THEN 3
         END,
         j.created_at ASC
       LIMIT 1
       FOR UPDATE OF j SKIP LOCKED`,
      [params.orgId, JSON.stringify(params.capabilities.filter((capability) => runner.capabilities.includes(capability))), params.runnerId, runner.max_concurrency],
    );

    if (!pick.rows[0]) {
      await client.query('COMMIT');
      return null;
    }

    const row = pick.rows[0];
    await client.query(
      `UPDATE jobs
       SET state = 'executing',
           attempts = attempts + 1,
           lease_owner = $2,
           lease_token = $3,
           lease_expires_at = NOW() + ($4 || ' seconds')::interval,
           started_at = COALESCE(started_at, NOW())
       WHERE id = $1`,
      [row.id, params.runnerId, leaseToken, String(leaseSec)],
    );

    await client.query('COMMIT');
    return {
      id: row.id as string,
      orgId: row.org_id as string,
      runId: row.run_id as string,
      jobKind: row.job_kind as LeasedJob['jobKind'],
      engineId: (row.engine_id as string | null) ?? null,
      pageId: (row.page_id as string | null) ?? null,
      profileId: (row.profile_id as string | null) ?? null,
      inputPayload: (row.input_payload as Record<string, unknown>) ?? {},
      leaseToken,
      attempts: (row.attempts as number) + 1,
      maxAttempts: row.max_attempts as number,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function heartbeatJobLease(
  client: PoolClient,
  params: { jobId: string; leaseToken: string; extendSeconds?: number },
): Promise<{ ok: boolean; cancelRequested: boolean }> {
  const sec = params.extendSeconds ?? 60;
  const res = await client.query(
    `UPDATE jobs j
     SET lease_expires_at = NOW() + ($3 || ' seconds')::interval
     FROM runs r, runners w
     WHERE j.id = $1
       AND j.lease_token = $2
       AND j.state IN ('leased', 'executing')
       AND j.lease_expires_at > clock_timestamp()
       AND r.id = j.run_id AND r.org_id = j.org_id
       AND w.id = j.lease_owner AND w.org_id = j.org_id AND w.status = 'online'
       AND NOT w.maintenance_mode AND w.revoked_at IS NULL
       AND (w.credential_expires_at IS NULL OR w.credential_expires_at > clock_timestamp())
     RETURNING (r.cancel_requested_at IS NOT NULL) AS cancel_requested`,
    [params.jobId, params.leaseToken, String(sec)],
  );
  if (!res.rows[0]) {
    return { ok: false, cancelRequested: false };
  }
  return { ok: true, cancelRequested: Boolean(res.rows[0].cancel_requested) };
}

export async function completeJobWithLease(
  client: PoolClient,
  params: {
    orgId: string;
    runId: string;
    jobId: string;
    leaseToken: string;
    finalState: Extract<JobState, 'succeeded' | 'failed' | 'skipped' | 'cancelled'>;
    result?: EngineResult;
    projectId?: string;
    environmentId?: string;
    artifacts?: JobArtifact[];
  },
): Promise<{ accepted: false; reason: string } | { accepted: true; state: 'succeeded' | 'failed' | 'skipped' | 'cancelled' }> {
  const lease = await lockCurrentJobLease(client, params);
  if (!lease) return { accepted: false, reason: 'lease_unavailable' };
  if (params.result && (params.result.jobId !== params.jobId || params.result.runId !== params.runId || params.result.engineId !== lease.engineId ||
      (params.projectId && params.projectId !== lease.project_id) || (params.environmentId && params.environmentId !== lease.environment_id))) {
    return { accepted: false, reason: 'result_scope_mismatch' };
  }
  const state = lease.cancelled ? 'cancelled' : params.finalState;
  const updated = await client.query(
    `UPDATE jobs
     SET state = $2, lease_token = NULL, lease_expires_at = NULL, ended_at = NOW()
     WHERE id = $1 AND lease_expires_at > clock_timestamp()`,
    [params.jobId, state],
  );
  if (!updated.rowCount) return { accepted: false, reason: 'lease_unavailable' };

  if (state === 'cancelled') {
    if (lease.cancelled) await client.query(`UPDATE runs r SET status = 'cancelled', ended_at = now() WHERE r.id = $1
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.run_id = r.id AND j.org_id = r.org_id AND j.state IN ('pending','leased','executing'))`, [params.runId]);
    return { accepted: true, state };
  }

  for (const art of params.artifacts ?? []) {
    if (!art.objectKey.startsWith(`${params.orgId}/${params.runId}/${art.id}`)) throw new Error('Artifact scope mismatch.');
    await client.query(`INSERT INTO artifacts (id, org_id, run_id, job_id, kind, object_key, sha256, mime_type, byte_size, redacted)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)`,
    [art.id, params.orgId, params.runId, params.jobId, art.kind, art.objectKey, art.sha256, art.mimeType, art.byteSize]);
  }

  if (params.result) {
    await client.query(
      `INSERT INTO engine_results
       (org_id, run_id, job_id, engine_id, engine_version, page_url, profile_id, outcome, metrics, coverage_note, diagnostic_code, diagnostic_message, started_at, ended_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14)
       ON CONFLICT (job_id) DO NOTHING`,
      [
        params.orgId,
        params.runId,
        params.jobId,
        params.result.engineId,
        params.result.engineVersion,
        params.result.pageUrl,
        params.result.profileId,
        params.result.outcome,
        JSON.stringify(params.result.metrics),
        params.result.coverageNote,
        params.result.diagnosticCode,
        params.result.diagnosticMessage,
        params.result.startedAt,
        params.result.endedAt,
      ],
    );

    if (params.projectId && params.environmentId && params.result.observations.length > 0) {
      for (const obs of params.result.observations) {
        const fingerprint = computeFindingFingerprint(obs);
        const fRes = await client.query(
          `INSERT INTO findings
           (org_id, project_id, environment_id, fingerprint, rule_id, category, severity, confidence, lifecycle, title, description, remediation, tool_reference, affected_urls, reproduction_count, retest_recipe, first_seen_run_id, last_seen_run_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'verified_open', $9, $10, $11, $12, $13::jsonb, 1, $14::jsonb, $15, $15)
           ON CONFLICT (org_id, project_id, environment_id, fingerprint)
           DO UPDATE SET
             reproduction_count = findings.reproduction_count + 1,
             last_seen_run_id = EXCLUDED.last_seen_run_id,
             affected_urls = (
               SELECT jsonb_agg(DISTINCT u)
               FROM jsonb_array_elements_text(findings.affected_urls || EXCLUDED.affected_urls) AS u
             ),
             lifecycle = CASE WHEN findings.lifecycle = 'fixed' THEN 'reopened' ELSE findings.lifecycle END,
             updated_at = NOW()
           RETURNING id`,
          [
            params.orgId,
            params.projectId,
            params.environmentId,
            fingerprint,
            obs.ruleId,
            obs.category,
            obs.severity,
            obs.confidence,
            obs.title,
            obs.description,
            obs.remediation,
            obs.toolReference,
            JSON.stringify([obs.url]),
            JSON.stringify({
              engineId: params.result.engineId,
              ruleId: obs.ruleId,
              targetUrl: obs.url,
              profileId: obs.profileId,
              selector: obs.selector,
              expected: obs.expected,
            }),
            params.runId,
          ],
        );

        const findingId = fRes.rows[0].id as string;
        await client.query(
          `INSERT INTO occurrences
           (org_id, finding_id, run_id, job_id, url, selector, profile_id, actual, expected, expectation_source, evidence_ids, reproducible_steps, limitations)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13)`,
          [
            params.orgId,
            findingId,
            params.runId,
            params.jobId,
            obs.url,
            obs.selector,
            obs.profileId,
            obs.actual,
            obs.expected,
            obs.expectationSource,
            JSON.stringify(obs.evidenceIds),
            JSON.stringify(obs.reproducibleSteps),
            obs.limitations,
          ],
        );
      }
    }
  }

  return { accepted: true, state };
}

export function deriveRunTerminalStatus(stats: {
  totalJobs: number;
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: number;
  leaseExpired: number;
  budgetTruncated: boolean;
  cancelRequested: boolean;
}): RunStatus {
  if (stats.cancelRequested) return 'cancelled';
  if (stats.totalJobs === 0) return 'failed';
  if (stats.succeeded === 0 && (stats.failed > 0 || stats.leaseExpired > 0 || stats.cancelled > 0)) return 'failed';
  if (stats.failed > 0 || stats.skipped > 0 || stats.leaseExpired > 0 || stats.cancelled > 0 || stats.budgetTruncated) {
    return 'partial';
  }
  return 'completed';
}

export * from './scheduler.js';
export * from './runner-isolation.js';

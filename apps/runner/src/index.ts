import { readFile } from 'node:fs/promises';
import { hostname, platform, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUTH_SESSION_ENGINES,
  BrowserProfileSchema,
  EngineIdSchema,
  READ_ONLY_AUTH_CAPABILITY,
  ReadOnlySessionSchema,
  RunScopeSchema,
  type BrowserProfile,
  type EngineId,
  type EngineResult,
} from '@qa/contracts';
import {
  createPool,
  generateOpaqueToken,
  hashToken,
  withTenantTx,
  type Pool,
} from '@qa/db';
import { runDiscovery, type AuthorizedReadOnlySession } from '@qa/discovery';
import { ENGINE_REGISTRY, auditEngineCapabilities, isProfileIndependentEngine, probeAuditBrowserCapabilities } from '@qa/engines';
import { LocalEvidenceStore } from '@qa/evidence';
import { analyzeSeoInSandbox, hasIsolatedSeoRuntime } from './isolated-seo.js';
import {
  claimDueSchedules,
  claimNextJob,
  completeJobWithLease,
  deriveRunTerminalStatus,
  heartbeatJobLease,
  lockCurrentJobLease,
  reclaimExpiredLeases,
  runUptimeCheck,
  type JobArtifact,
  type LeasedJob,
} from '@qa/orchestrator';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const RUNNER_CAPABILITIES = [
  'playwright_chromium',
  'axe_core',
  'lighthouse_local',
  'http_fetch',
  'html_parser',
  'playwright_cdp_har',
  'pixelmatch',
  ...ENGINE_REGISTRY.passive_security.capabilities(),
];


export async function loadEnvIfNeeded(): Promise<void> {
  if (process.env.DATABASE_URL) return;
  try {
    const raw = await readFile(resolve(__dirname, '../../../.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const i = t.indexOf('=');
      if (i > -1 && !process.env[t.slice(0, i).trim()]) {
        process.env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
      }
    }
  } catch {
    // ignore
  }
}

export async function ensureLocalRunner(pool: Pool, orgId: string, name: string, capabilities = RUNNER_CAPABILITIES): Promise<string> {
  return withTenantTx(pool, orgId, null, async (c) => {
    const existing = await c.query('SELECT id FROM runners WHERE org_id = $1 AND name = $2', [orgId, name]);
    if (existing.rows[0]) {
      const id = existing.rows[0].id as string;
      await c.query(
        `UPDATE runners SET status = 'online', capabilities = $2::jsonb, os_info = $3, last_heartbeat_at = NOW()
         WHERE id = $1 AND status <> 'suspended' AND revoked_at IS NULL`,
        [id, JSON.stringify(capabilities), `${platform()} ${release()} (${hostname()})`],
      );
      return id;
    }
    const tokenHash = hashToken(generateOpaqueToken(16));
    const ins = await c.query(
      `INSERT INTO runners (org_id, name, token_hash, status, capabilities, os_info, last_heartbeat_at)
       VALUES ($1, $2, $3, 'online', $4::jsonb, $5, NOW()) RETURNING id`,
      [orgId, name, tokenHash, JSON.stringify(capabilities), `${platform()} ${release()} (${hostname()})`],
    );
    return ins.rows[0].id as string;
  });
}

export async function executeLeasedJob(params: {
  pool: Pool;
  job: LeasedJob;
  evidenceStore: LocalEvidenceStore;
  allowedLocalOrigins: string[];
  runnerId?: string;
}): Promise<void> {
  const { pool, job, evidenceStore, allowedLocalOrigins } = params;
  const lease = { orgId: job.orgId, runId: job.runId, jobId: job.id, leaseToken: job.leaseToken };
  const stagedArtifacts: JobArtifact[] = [];
  const onArtifact = async (artifact: JobArtifact) => { stagedArtifacts.push(artifact); };
  let discardStagedArtifacts = true;
  let wallTimer: NodeJS.Timeout | undefined;

  const ac = new AbortController();
  let checkingLease = false;
  let renewalDeadline = Date.now() + 30_000;
  const hbInterval = setInterval(async () => {
    if (ac.signal.aborted || checkingLease) return;
    checkingLease = true;
    try {
      await withTenantTx(pool, job.orgId, null, async (c) => {
        const hb = await heartbeatJobLease(c, { jobId: job.id, leaseToken: job.leaseToken, extendSeconds: 60 });
        if (hb.cancelRequested || !hb.ok) ac.abort();
        else renewalDeadline = Date.now() + 30_000;
      });
    } catch {
      if (Date.now() >= renewalDeadline) ac.abort();
    } finally { checkingLease = false; }
  }, 5000);

  try {
    // Load run & run_plan metadata
    const meta = await withTenantTx(pool, job.orgId, null, async (c) => {
      const currentLease = await lockCurrentJobLease(c, lease);
      if (!currentLease) return null;
      if (currentLease.cancelled) {
        await completeJobWithLease(c, { ...lease, finalState: 'cancelled' });
        return null;
      }
      const res = await c.query(
        `SELECT r.id, r.project_id, r.environment_id, r.inventory_id, r.cancel_requested_at,
                rp.scope, rp.modules, rp.browser_profiles, rp.allow_private_targets,
                ta.allowed_origins, ta.allowed_paths, ta.allow_private_network
         FROM runs r
         JOIN run_plans rp ON rp.id = r.run_plan_id
         JOIN target_authorizations ta ON ta.id = rp.target_authorization_id
           AND ta.org_id = r.org_id AND ta.project_id = r.project_id AND ta.environment_id = r.environment_id
         WHERE r.id = $1 AND ta.id = (SELECT latest.id FROM target_authorizations latest
           WHERE latest.org_id = r.org_id AND latest.project_id = r.project_id AND latest.environment_id = r.environment_id
           ORDER BY latest.approved_at DESC, latest.id LIMIT 1)`,
        [job.runId],
      );
      if (!res.rows[0]) {
        const completed = await completeJobWithLease(c, { ...lease, finalState: 'failed' });
        if (completed.accepted && job.jobKind === 'discover') await c.query(
          `UPDATE runs SET status = 'failed', error_summary = 'The target authorization changed before execution.', ended_at = now() WHERE id = $1`, [job.runId]);
      }
      return res.rows[0] ?? null;
    });

    if (!meta) return;

    const scope = RunScopeSchema.parse(meta.scope);
    wallTimer = setTimeout(() => ac.abort(), scope.wallTimeMs);
    const egressPolicy = {
      allowedOrigins: (meta.allowed_origins as string[]).filter((origin) =>
        scope.allowedOrigins.some((requested) => requested.toLowerCase() === origin.toLowerCase())),
      allowedPathGroups: [meta.allowed_paths as string[], scope.allowedPaths],
      excludedPaths: scope.excludes,
      allowPrivateTargets: Boolean(meta.allow_private_targets && meta.allow_private_network),
      allowedLocalOrigins,
    };
    const needsSession = Boolean(scope.mode === 'AUTHENTICATED' || scope.roleContextRef);
    let readOnlySession: AuthorizedReadOnlySession | undefined;
    if (needsSession && job.jobKind !== 'aggregate_run' && params.runnerId) {
      try {
        const url = new URL(`http://127.0.0.1:${Number(process.env.API_PORT ?? 14000)}/internal/runner/auth-session`);
        const requestSession = (generation?: string, requestSignal = ac.signal) => fetch(url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([requestSignal, AbortSignal.timeout(5000)]),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orgId: job.orgId, runnerId: params.runnerId, jobId: job.id, leaseToken: job.leaseToken, generation }),
        });
        const response = await requestSession();
        if (response.ok) {
          const { session, generation } = await response.json();
          if (typeof generation === 'string' && /^[a-f0-9]{64}$/.test(generation)) readOnlySession = {
            ...ReadOnlySessionSchema.parse(session),
            authorizeRequest: async (signal) => {
              const current = await requestSession(generation, signal);
              await current.body?.cancel();
              return current.status === 204;
            },
          };
        }
        else await response.body?.cancel();
      } catch { /* A failed broker request leaves protected execution disabled for this lease. */ }
    }

    const unresolvedSession = needsSession && !readOnlySession;
    const analyzeSeo = !needsSession && process.env.QA_ISOLATED_SEO === '1' ? analyzeSeoInSandbox : undefined;
    const scopeObservationIdentity = (result: EngineResult): EngineResult => scope.roleContextRef ? {
      ...result, observations: result.observations.map((observation) => ({
        ...observation, fingerprintParts: [...observation.fingerprintParts, `auth:${scope.roleContextRef}`],
      })),
    } : result;
    const protectedUnavailable = (engineId: EngineId, pageUrl: string, profileId: string): EngineResult => ({
      schemaVersion: '1.0', engineId, engineVersion: ENGINE_REGISTRY[engineId].version, runId: job.runId, jobId: job.id,
      pageUrl, profileId, outcome: 'error', startedAt: new Date().toISOString(), endedAt: new Date().toISOString(),
      observations: [], metrics: [], evidenceIds: [], coverageNote: null, diagnosticCode: 'protected_session_unavailable',
      diagnosticMessage: 'Protected execution requires a current approved session and a compatible engine.',
    });

    if (job.jobKind === 'discover') {
      const failDiscovery = async (message: string) => withTenantTx(pool, job.orgId, null, async (c) => {
        const state = ac.signal.aborted ? 'cancelled' : 'failed';
        const completed = await completeJobWithLease(c, {
          orgId: job.orgId, runId: job.runId, jobId: job.id, leaseToken: job.leaseToken, finalState: state,
        });
        if (completed.accepted) {
          await c.query(
            "UPDATE runs SET status = CASE WHEN cancel_requested_at IS NULL THEN $2 ELSE 'cancelled' END, error_summary = $3, ended_at = NOW() WHERE id = $1",
            [job.runId, state, message],
          );
        }
      });
      await withTenantTx(pool, job.orgId, null, async (c) => {
        const current = await lockCurrentJobLease(c, lease);
        if (current?.cancelled) await completeJobWithLease(c, { ...lease, finalState: 'cancelled' });
        else if (current) await c.query(`UPDATE runs SET status = 'discovering', started_at = COALESCE(started_at, NOW()) WHERE id = $1`, [job.runId]);
        if (!current || current.cancelled) ac.abort();
      });
      if (ac.signal.aborted) return;

      if (unresolvedSession) {
        await failDiscovery('Authenticated audit blocked because the runner could not verify an authorized session.');
        return;
      }
      const modules = (meta.modules as string[]).map((m) => EngineIdSchema.parse(m));
      const profiles = (meta.browser_profiles as unknown[]).map((p) => BrowserProfileSchema.parse(p));
      const inventoryId = meta.inventory_id as string;

      const disc = await runDiscovery({
        inventoryId,
        scope,
        egressPolicy,
        readOnlySession,
        signal: ac.signal,
      }).catch(() => null);
      if (ac.signal.aborted || !disc || (readOnlySession && !disc.authVerified)) {
        await failDiscovery(readOnlySession ? 'The protected session could not be verified.' : 'Discovery did not complete. Check runner and target availability before retrying.');
        return;
      }
      if (scope.mode === 'SITEMAP' && disc.sitemapErrors.length > 0 && disc.pages.length === 0) {
        await failDiscovery(disc.sitemapErrors[0]!);
        return;
      }

      await withTenantTx(pool, job.orgId, null, async (c) => {
        const completed = await completeJobWithLease(c, { ...lease, finalState: 'succeeded' });
        if (!completed.accepted || completed.state !== 'succeeded') return;
        const pageIdsByRequestedUrl = new Map<string, string>();
        for (const p of disc.pages) {
          const ins = await c.query(
            `INSERT INTO pages
             (org_id, inventory_id, requested_url, normalized_key, final_url, canonical_hint, role_key, title, status_code, mime_type, depth, discovery_source, referring_url, disposition, reason, redirects, visited_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17)
             ON CONFLICT (inventory_id, normalized_key) DO UPDATE SET disposition = EXCLUDED.disposition
             RETURNING id`,
            [
              job.orgId,
              inventoryId,
              p.requestedUrl,
              p.normalizedKey,
              p.finalUrl,
              p.canonicalHint,
              p.roleKey,
              p.title,
              p.statusCode,
              p.mimeType,
              p.depth,
              p.discoverySource,
              p.referringUrl,
              p.disposition,
              p.reason,
              JSON.stringify(p.redirects),
              p.visitedAt,
            ],
          );
          pageIdsByRequestedUrl.set(p.requestedUrl, ins.rows[0].id as string);
        }

        for (const e of disc.edges) {
          await c.query(
            `INSERT INTO page_edges (org_id, inventory_id, source_url, target_url, edge_type, anchor_text)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [job.orgId, inventoryId, e.sourceUrl, e.targetUrl, e.edgeType, e.anchorText],
          );
        }

        await c.query(
          `UPDATE inventories SET frozen_at = NOW(), summary = $2::jsonb WHERE id = $1`,
          [inventoryId, JSON.stringify({ ...disc.summary, budgetTruncated: disc.budgetTruncated })],
        );

        await c.query(
          `UPDATE runs SET status = 'running', coverage_summary = $2::jsonb WHERE id = $1`,
          [job.runId, JSON.stringify({ ...disc.summary, budgetTruncated: disc.budgetTruncated })],
        );

        // Fan out audit_page jobs for eligible pages (and unreachable pages for playwright_health)
        const targetPages = disc.pages.filter((p) => p.disposition === 'eligible' || p.disposition === 'unreachable');
        for (const p of targetPages) {
          const pageId = pageIdsByRequestedUrl.get(p.requestedUrl);
          if (!pageId) throw new Error('Discovered page was not saved in the run inventory.');
          const outgoingLinks = disc.edges
            .filter((e) => e.sourceUrl === (p.finalUrl ?? p.requestedUrl) && e.edgeType === 'link')
            .map((e) => ({ targetUrl: e.targetUrl, anchorText: e.anchorText }));

          for (const mod of modules) {
            if (p.disposition === 'unreachable' && mod !== 'playwright_health') {
              continue; // 404/unreachable contributes health observation, not fake Lighthouse/SEO scores
            }
            const modProfiles: BrowserProfile[] = isProfileIndependentEngine(mod) ? [profiles[0]!] : profiles;
            for (const prof of modProfiles) {
              const requiredCapabilities = new Set(auditEngineCapabilities(mod, prof.browser));
              if (readOnlySession) requiredCapabilities.add(READ_ONLY_AUTH_CAPABILITY);
              await c.query(
                `INSERT INTO jobs (org_id, run_id, job_kind, engine_id, page_id, profile_id, required_capabilities, input_payload, idempotency_key)
                 VALUES ($1, $2, 'audit_page', $3, $4, $5, $6::jsonb, $7::jsonb, $8)
                 ON CONFLICT (run_id, idempotency_key) DO NOTHING`,
                [
                  job.orgId,
                  job.runId,
                  mod,
                  pageId,
                  prof.id,
                  JSON.stringify([...requiredCapabilities]),
                  JSON.stringify({ pageUrl: p.requestedUrl, profile: prof, outgoingLinks }),
                  `audit:${job.runId}:${mod}:${pageId}:${prof.id}`,
                ],
              );
            }
          }
        }

        // Enqueue aggregate_run job
        await c.query(
          `INSERT INTO jobs (org_id, run_id, job_kind, required_capabilities, input_payload, idempotency_key)
           VALUES ($1, $2, 'aggregate_run', '[]'::jsonb, $3::jsonb, $4)
           ON CONFLICT (run_id, idempotency_key) DO NOTHING`,
          [job.orgId, job.runId, JSON.stringify({ budgetTruncated: disc.budgetTruncated }), `aggregate:${job.runId}`],
        );

      });
      return;
    }

    if (job.jobKind === 'audit_page') {
      const engineId = EngineIdSchema.parse(job.engineId);
      const adapter = ENGINE_REGISTRY[engineId];
      const payload = job.inputPayload as {
        pageUrl: string;
        profile: BrowserProfile;
        outgoingLinks?: Array<{ targetUrl: string; anchorText: string | null }>;
      };

      let visualBaseline = null;
      let perfConfig = undefined;

      if (engineId === 'visual_regression') {
        visualBaseline = await withTenantTx(pool, job.orgId, null, async (c) => {
          const vb = await c.query(
            `SELECT vb.id, vb.approved_at, vb.artifact_id, vb.mask_selectors, vb.diff_threshold, a.object_key, a.sha256
             FROM visual_baselines vb
             JOIN artifacts a ON a.id = vb.artifact_id AND a.org_id = vb.org_id
             JOIN jobs source ON source.id = a.job_id AND source.org_id = vb.org_id AND source.engine_id = 'visual_regression'
             JOIN runs source_run ON source_run.id = a.run_id AND source_run.org_id = vb.org_id
             WHERE vb.project_id = $1 AND vb.environment_id = $2
               AND vb.page_url = $3 AND vb.profile_id = $4 AND vb.browser = $5 AND vb.is_active = TRUE
               AND source_run.project_id = vb.project_id AND source_run.environment_id = vb.environment_id
               AND source.input_payload->>'pageUrl' = vb.page_url AND source.profile_id = vb.profile_id
               AND source.input_payload->'profile' = $6::jsonb
               AND a.mime_type = 'image/png' AND left(a.kind, 15) = 'visual_current_'
               AND (a.expires_at IS NULL OR a.expires_at > now())
             ORDER BY vb.approved_at DESC
             LIMIT 1`,
            [meta.project_id, meta.environment_id, payload.pageUrl, payload.profile.id, payload.profile.browser, JSON.stringify(payload.profile)],
          );
          if (!vb.rows[0]) return null;
          return {
            id: vb.rows[0].id as string,
            approvedAt: (vb.rows[0].approved_at as Date).toISOString(),
            baselineArtifactId: vb.rows[0].artifact_id as string,
            baselineArtifactObjectKey: vb.rows[0].object_key as string,
            baselineArtifactSha256: vb.rows[0].sha256 as string,
            maskSelectors: (vb.rows[0].mask_selectors as string[]) ?? [],
            diffThreshold: Number(vb.rows[0].diff_threshold ?? 0.01),
          };
        });
      }

      if (engineId === 'sitespeed_perf' || engineId === 'playwright_cdp_har') {
        perfConfig = await withTenantTx(pool, job.orgId, null, async (c) => {
          const pb = await c.query(
            `SELECT max_lcp_ms, max_total_bytes, max_requests FROM performance_budgets
             WHERE project_id = $1 AND environment_id = $2 AND profile_id = $3
             LIMIT 1`,
            [meta.project_id, meta.environment_id, payload.profile.id],
          );
          if (!pb.rows[0]) return undefined;
          return {
            iterations: 3,
            throttling: 'none' as const,
            budgetLcpMs: (pb.rows[0].max_lcp_ms as number | null) ?? null,
            budgetTotalBytes: (pb.rows[0].max_total_bytes as number | null) ?? null,
            budgetMaxRequests: (pb.rows[0].max_requests as number | null) ?? null,
          };
        });
      }

      const result = unresolvedSession || (needsSession && !AUTH_SESSION_ENGINES.some((engine) => engine === engineId))
        ? protectedUnavailable(engineId, payload.pageUrl, payload.profile.id) : await adapter.run(
        {
          orgId: job.orgId,
          runId: job.runId,
          jobId: job.id,
          evidenceStore,
          egressPolicy,
          readOnlySession,
          analyzeSeo,
          onArtifact,
        },
        {
          pageUrl: payload.pageUrl,
          profile: payload.profile,
          outgoingLinks: payload.outgoingLinks,
          visualBaseline,
          perfConfig,
        },
        ac.signal,
      );

      discardStagedArtifacts = false;
      const completed = await withTenantTx(pool, job.orgId, null, (c) =>
        completeJobWithLease(c, {
          orgId: job.orgId,
          runId: job.runId,
          jobId: job.id,
          leaseToken: job.leaseToken,
          finalState: ac.signal.aborted || result.outcome === 'cancelled' ? 'cancelled' : result.outcome === 'error' ? 'failed'
            : ['unsupported', 'skipped'].includes(result.outcome) ? 'skipped' : 'succeeded',
          result: scopeObservationIdentity(result),
          projectId: meta.project_id as string,
          environmentId: meta.environment_id as string,
          artifacts: stagedArtifacts,
        }));
      discardStagedArtifacts = !completed.accepted || completed.state === 'cancelled';
      return;
    }

    if (job.jobKind === 'retest_finding') {
      const payload = job.inputPayload as {
        findingId: string;
        ruleId: string;
        targetUrl: string;
        profileId: string;
        selector?: string | null;
      };
      const engineId = EngineIdSchema.parse(job.engineId ?? 'playwright_health');
      const adapter = ENGINE_REGISTRY[engineId];
      const profiles = (meta.browser_profiles as unknown[]).map((p) => BrowserProfileSchema.parse(p));
      const profile = profiles.find((p) => p.id === payload.profileId);

      const attemptTime = new Date().toISOString();
      const result: EngineResult = unresolvedSession || (needsSession && !AUTH_SESSION_ENGINES.some((engine) => engine === engineId))
        ? protectedUnavailable(engineId, payload.targetUrl, payload.profileId) : profile ? await adapter.run(
        {
          orgId: job.orgId,
          runId: job.runId,
          jobId: job.id,
          evidenceStore,
          egressPolicy,
          readOnlySession,
          analyzeSeo,
          onArtifact,
        },
        { pageUrl: payload.targetUrl, profile },
        ac.signal,
      ) : {
        schemaVersion: '1.0', engineId, engineVersion: adapter.version, runId: job.runId, jobId: job.id,
        pageUrl: payload.targetUrl, profileId: payload.profileId, outcome: 'unsupported',
        startedAt: attemptTime, endedAt: attemptTime, observations: [], metrics: [], evidenceIds: [],
        coverageNote: null, diagnosticCode: 'missing_retest_profile',
        diagnosticMessage: 'The original browser profile is missing from the frozen retest plan.',
      };

      let retestOutcome: 'fixed' | 'reopened' | 'inconclusive' = 'inconclusive';
      if (result.outcome === 'passed' || result.outcome === 'failed_checks') {
        const ruleMatches = result.observations.filter((o) => o.ruleId === payload.ruleId);
        if (ruleMatches.length === 0) retestOutcome = 'fixed';
        else if (ruleMatches.some((o) => !payload.selector || o.selector === payload.selector)) retestOutcome = 'reopened';
      }

      discardStagedArtifacts = false;
      const stored = await withTenantTx(pool, job.orgId, null, async (c) => {
        const completed = await completeJobWithLease(c, {
          orgId: job.orgId,
          runId: job.runId,
          jobId: job.id,
          leaseToken: job.leaseToken,
          finalState: ac.signal.aborted || result.outcome === 'cancelled' ? 'cancelled' : result.outcome === 'error' ? 'failed'
            : result.outcome === 'unsupported' || result.outcome === 'skipped' ? 'skipped' : 'succeeded',
          result: scopeObservationIdentity(result),
          projectId: meta.project_id as string,
          environmentId: meta.environment_id as string,
          artifacts: stagedArtifacts,
        });
        if (!completed.accepted || completed.state === 'cancelled') return false;

        await c.query(
          `UPDATE retest_runs SET outcome = $3, after_details = $4::jsonb
           WHERE run_id = $1 AND finding_id = $2`,
          [
            job.runId,
            payload.findingId,
            retestOutcome,
            JSON.stringify({
              engineOutcome: result.outcome,
              diagnosticMessage: result.diagnosticMessage,
              observationCount: result.observations.length,
              evidenceIds: result.evidenceIds,
            }),
          ],
        );

        await c.query(`UPDATE findings SET lifecycle = $2, updated_at = NOW() WHERE id = $1`, [
          payload.findingId,
          retestOutcome,
        ]);

        await c.query(
          `INSERT INTO finding_history (org_id, finding_id, from_state, to_state, comment, retest_run_id)
           VALUES ($1, $2, 'retesting', $3, $4, $5)`,
          [
            job.orgId,
            payload.findingId,
            retestOutcome,
            `Automated retest outcome: ${retestOutcome} (engine outcome: ${result.outcome})`,
            job.runId,
          ],
        );

        // If all retest jobs for this run are done, finalize run status
        const rem = await c.query(
          `SELECT count(*)::int AS pending FROM jobs WHERE run_id = $1 AND state IN ('pending','leased','executing')`,
          [job.runId],
        );
        if ((rem.rows[0]?.pending as number) === 0) {
          await c.query(
            `UPDATE runs SET status = CASE WHEN EXISTS (
               SELECT 1 FROM retest_runs WHERE run_id = $1 AND outcome IN ('pending', 'inconclusive')
             ) THEN 'partial' ELSE 'completed' END, ended_at = NOW() WHERE id = $1`,
            [job.runId],
          );
        }
        return true;
      });
      discardStagedArtifacts = !stored;
      return;
    }

    if (job.jobKind === 'aggregate_run') {
      await withTenantTx(pool, job.orgId, null, async (c) => {
        const current = await lockCurrentJobLease(c, lease);
        if (!current) return;
        if (current.cancelled) {
          await completeJobWithLease(c, { ...lease, finalState: 'cancelled' });
          return;
        }
        // Check if any audit_page jobs are still running
        const active = await c.query(
          `SELECT count(*)::int AS cnt FROM jobs WHERE run_id = $1 AND id <> $2 AND state IN ('pending','leased','executing')`,
          [job.runId, job.id],
        );
        if ((active.rows[0]?.cnt as number) > 0) {
          // Put back to pending so remaining audit_page jobs finish first
          await c.query(
            `UPDATE jobs SET state = 'pending', lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL WHERE id = $1`,
            [job.id],
          );
          return;
        }

        const statsRes = await c.query(
          `SELECT
             count(*) FILTER (WHERE job_kind <> 'aggregate_run')::int AS total,
             count(*) FILTER (WHERE job_kind <> 'aggregate_run' AND state = 'succeeded')::int AS succeeded,
             count(*) FILTER (WHERE job_kind <> 'aggregate_run' AND state = 'failed')::int AS failed,
             count(*) FILTER (WHERE job_kind <> 'aggregate_run' AND state = 'skipped')::int AS skipped,
             count(*) FILTER (WHERE job_kind <> 'aggregate_run' AND state = 'cancelled')::int AS cancelled,
             count(*) FILTER (WHERE job_kind <> 'aggregate_run' AND state = 'lease_expired')::int AS lease_expired
           FROM jobs WHERE run_id = $1`,
          [job.runId],
        );
        const s = statsRes.rows[0];
        const terminal = deriveRunTerminalStatus({
          totalJobs: s.total as number,
          succeeded: s.succeeded as number,
          failed: s.failed as number,
          skipped: s.skipped as number,
          cancelled: s.cancelled as number,
          leaseExpired: s.lease_expired as number,
          budgetTruncated: Boolean(job.inputPayload?.budgetTruncated),
          cancelRequested: Boolean(meta.cancel_requested_at),
        });

        const completed = await completeJobWithLease(c, {
          orgId: job.orgId,
          runId: job.runId,
          jobId: job.id,
          leaseToken: job.leaseToken,
          finalState: 'succeeded',
        });

        if (completed.accepted && completed.state === 'succeeded') {
          await c.query(`UPDATE runs SET status = $2, ended_at = NOW() WHERE id = $1`, [job.runId, terminal]);
        }
      });
    }
  } finally {
    clearInterval(hbInterval);
    clearTimeout(wallTimer);
    if (discardStagedArtifacts) await Promise.all(stagedArtifacts.map((artifact) => evidenceStore.delete(artifact.objectKey)));
  }
}

export async function runWorkerLoop(opts?: { once?: boolean; pollIntervalMs?: number }): Promise<void> {
  await loadEnvIfNeeded();
  const pool = createPool(process.env.DATABASE_URL);
  const evidenceDir = resolve(__dirname, '../../../', process.env.EVIDENCE_DIR ?? '.data/evidence');
  const evidenceStore = new LocalEvidenceStore(evidenceDir);
  const allowedLocalOrigins = (process.env.ALLOWED_LOCAL_ORIGINS ?? 'http://127.0.0.1:13100,http://localhost:13100')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const runnerName = process.env.RUNNER_NAME ?? 'local-runner-1';
  const browserCapabilities = await probeAuditBrowserCapabilities();
  const seoReady = process.env.QA_ISOLATED_SEO !== '1' || await hasIsolatedSeoRuntime();
  const capabilities = [
    ...RUNNER_CAPABILITIES.filter((capability) => capability !== 'playwright_chromium' && (seoReady || capability !== 'html_parser')),
    ...browserCapabilities,
    ...(browserCapabilities.includes('playwright_chromium') ? [READ_ONLY_AUTH_CAPABILITY] : []),
  ];

  // Ensure runners exist for active orgs
  const orgsRes = await pool.query('SELECT id FROM organizations WHERE is_suspended = FALSE');
  const orgRunners = new Map<string, string>();
  for (const row of orgsRes.rows) {
    const orgId = row.id as string;
    const runnerId = await ensureLocalRunner(pool, orgId, runnerName, capabilities);
    orgRunners.set(orgId, runnerId);
  }

  console.log(`QA Runner "${runnerName}" online for ${orgRunners.size} org(s). Capabilities:`, capabilities);

  let heartbeatPending = false;
  const heartbeat = setInterval(async () => {
    if (heartbeatPending) return;
    heartbeatPending = true;
    try {
      for (const [orgId, runnerId] of orgRunners) {
        await withTenantTx(pool, orgId, null, async (c) => {
          await c.query("UPDATE runners SET last_heartbeat_at = NOW() WHERE id = $1 AND status = 'online' AND revoked_at IS NULL", [runnerId]);
        });
      }
    } catch (error) {
      console.error('[runner] Could not update runner heartbeat', error instanceof Error ? error.message : error);
    } finally {
      heartbeatPending = false;
    }
  }, 15_000);
  heartbeat.unref();

  let running = true;
  process.on('SIGINT', () => {
    running = false;
  });
  process.on('SIGTERM', () => {
    running = false;
  });

  while (running) {
    let didWork = false;
    for (const [orgId, runnerId] of orgRunners.entries()) {
      await reclaimExpiredLeases(pool, orgId).catch(() => 0);

      // Claim due schedules (uptime checks) without catch-up flood
      const worker = { runnerId, allowedLocalOrigins };
      const dueSchedules = await claimDueSchedules(pool, orgId, new Date(), worker).catch(() => []);
      for (const claimed of dueSchedules) {
        if (claimed.action === 'claimed' && claimed.schedule.targetKind === 'uptime_http' && claimed.schedule.targetUrl) {
          didWork = true;
          await runUptimeCheck(pool, claimed.schedule, worker).catch(() => {
            console.warn('[runner] Monitor skipped or result discarded after revalidation');
          });
        }
      }

      const job = await claimNextJob(pool, {
        orgId,
        runnerId,
        capabilities,
        leaseDurationSeconds: 90,
      });
      if (job) {
        didWork = true;
        console.log(`[runner] Executing ${job.jobKind} (${job.engineId ?? 'core'}) job=${job.id} run=${job.runId}`);
        await executeLeasedJob({ pool, job, evidenceStore, allowedLocalOrigins, runnerId }).catch(() => {
          console.error(`[runner] Job ${job.id} interrupted. The lease will be reclaimed if it remains open.`);
        });
      }
    }

    if (opts?.once && !didWork) break;
    if (!didWork) {
      await new Promise((r) => setTimeout(r, opts?.pollIntervalMs ?? 1500));
    }
  }

  clearInterval(heartbeat);
  await pool.end();
}

const isMain = process.argv[1]?.endsWith('index.ts') || process.argv[1]?.endsWith('index.js');
if (isMain) {
  runWorkerLoop().catch((err) => {
    console.error('Runner fatal error:', err);
    process.exit(1);
  });
}

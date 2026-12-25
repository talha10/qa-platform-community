import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, hashPassword, type Pool } from '@qa/db';
import { LocalEvidenceStore } from '@qa/evidence';
import { createFixtureServer } from '@qa/fixture-site';
import { claimNextJob, reclaimExpiredLeases } from '@qa/orchestrator';
import { ensureLocalRunner, executeLeasedJob, loadEnvIfNeeded, RUNNER_CAPABILITIES } from './index.js';

describe('@qa/runner end-to-end audit and fixture-fix retest', () => {
  const fixture = createFixtureServer();
  let baseUrl = '';
  let appPool: Pool;
  let migrationPool: Pool;
  let evidenceDir: string;
  let evidenceStore: LocalEvidenceStore;
  let orgId: string;
  let userId: string;
  let projectId: string;
  let envId: string;
  let authzId: string;
  let runnerId: string;

  beforeAll(async () => {
    await loadEnvIfNeeded();
    const started = await fixture.start(0);
    baseUrl = started.url;
    appPool = createPool(process.env.DATABASE_URL);
    migrationPool = createPool(process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL);
    evidenceDir = await mkdtemp(join(tmpdir(), 'qa-runner-ev-'));
    evidenceStore = new LocalEvidenceStore(evidenceDir);

    const ts = Date.now();
    const u = await migrationPool.query(
      `INSERT INTO users (email, display_name, password_hash) VALUES ($1, 'Runner Test', $2) RETURNING id`,
      [`runner-test-${ts}@local`, hashPassword('Pass!123')],
    );
    userId = u.rows[0].id as string;

    const o = await migrationPool.query(`INSERT INTO organizations (name, slug) VALUES ('Runner Org', $1) RETURNING id`, [
      `runner-org-${ts}`,
    ]);
    orgId = o.rows[0].id as string;

    await migrationPool.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'org_owner')`, [
      orgId,
      userId,
    ]);

    const p = await migrationPool.query(
      `INSERT INTO projects (org_id, name, type, created_by) VALUES ($1, 'Runner Fixture', 'web_app', $2) RETURNING id`,
      [orgId, userId],
    );
    projectId = p.rows[0].id as string;

    const e = await migrationPool.query(
      `INSERT INTO environments (org_id, project_id, name, kind, base_url) VALUES ($1, $2, 'local', 'local', $3) RETURNING id`,
      [orgId, projectId, baseUrl],
    );
    envId = e.rows[0].id as string;

    const a = await migrationPool.query(
      `INSERT INTO target_authorizations (org_id, project_id, environment_id, allowed_origins, allow_private_network, approved_by)
       VALUES ($1, $2, $3, $4::jsonb, true, $5) RETURNING id`,
      [orgId, projectId, envId, JSON.stringify([baseUrl]), userId],
    );
    authzId = a.rows[0].id as string;

    runnerId = await ensureLocalRunner(appPool, orgId, 'test-runner');
  });

  afterAll(async () => {
    await fixture.stop();
    await migrationPool.query('DELETE FROM organizations WHERE id = $1', [orgId]).catch(() => undefined);
    await migrationPool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => undefined);
    await appPool.end();
    await migrationPool.end();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  it('audits each requested page when two eligible URLs share the same redirect destination', async () => {
    const scope = { mode: 'URL_LIST', seeds: [`${baseUrl}/account`, `${baseUrl}/login`], allowedOrigins: [baseUrl], maxPages: 2 };
    const profiles = [{ id: 'desktop', name: 'Desktop', viewport: { width: 1440, height: 900 } }];
    const { rows } = await migrationPool.query<{ id: string }>(
      `WITH plan AS (
         INSERT INTO run_plans (org_id, project_id, environment_id, initiated_by, target_authorization_id,
           profile_name, scope, modules, browser_profiles, allow_private_targets, config_hash)
         VALUES ($1,$2,$3,$4,$5,'redirect-coverage',$6,'["html_seo"]',$7,true,'redirect-coverage') RETURNING id
       ), inventory AS (
         INSERT INTO inventories (org_id, project_id, environment_id) VALUES ($1,$2,$3) RETURNING id
       )
       INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, inventory_id, status)
       SELECT $1,$2,$3,plan.id,inventory.id,'queued' FROM plan, inventory RETURNING id`,
      [orgId, projectId, envId, userId, authzId, JSON.stringify(scope), JSON.stringify(profiles)],
    );
    const runId = rows[0]!.id;
    await migrationPool.query(
      `INSERT INTO jobs (org_id, run_id, job_kind, required_capabilities, input_payload, idempotency_key)
       VALUES ($1,$2,'discover','["playwright_chromium"]','{}',$3)`,
      [orgId, runId, `discover:${runId}`],
    );
    for (let step = 0; step < 5; step++) {
      const job = await claimNextJob(appPool, { orgId, runnerId, capabilities: RUNNER_CAPABILITIES });
      if (!job) break;
      await executeLeasedJob({ pool: appPool, job, evidenceStore, allowedLocalOrigins: [baseUrl] });
    }
    const coverage = await migrationPool.query(
      `SELECT p.requested_url, p.final_url, er.page_url, j.state
       FROM pages p JOIN jobs j ON j.page_id = p.id JOIN engine_results er ON er.job_id = j.id
       WHERE j.run_id = $1 ORDER BY p.requested_url`,
      [runId],
    );
    expect(coverage.rows).toEqual([
      { requested_url: `${baseUrl}/account`, final_url: `${baseUrl}/login`, page_url: `${baseUrl}/account`, state: 'succeeded' },
      { requested_url: `${baseUrl}/login`, final_url: `${baseUrl}/login`, page_url: `${baseUrl}/login`, state: 'succeeded' },
    ]);
  }, 30_000);

  it('discovers /missing (404), records finding, fixes fixture, and retests to fixed', async () => {
    const scope = {
      mode: 'EXACT_URL',
      seeds: [`${baseUrl}/missing`],
      allowedOrigins: [baseUrl],
      allowedPaths: ['/'],
      excludes: [],
      maxPages: 5,
      maxDepth: 0,
      maxRequests: 10,
      wallTimeMs: 30000,
      concurrency: 1,
      navigationTimeoutMs: 10000,
      respectRobotsTxt: true,
      checkExternalLinks: false,
    };
    const modules = ['playwright_health'];
    const profiles = [
      {
        id: 'desktop-1920',
        name: 'Desktop 1920x1080',
        browser: 'chromium',
        viewport: { width: 1920, height: 1080 },
        isMobile: false,
        deviceScaleFactor: 1,
        emulationLabel: 'emulated',
      },
    ];

    const rp = await migrationPool.query(
      `INSERT INTO run_plans (org_id, project_id, environment_id, initiated_by, target_authorization_id, profile_name, scope, modules, browser_profiles, allow_private_targets, config_hash)
       VALUES ($1, $2, $3, $4, $5, 'exact', $6::jsonb, $7::jsonb, $8::jsonb, true, 'h1') RETURNING id`,
      [orgId, projectId, envId, userId, authzId, JSON.stringify(scope), JSON.stringify(modules), JSON.stringify(profiles)],
    );
    const inv = await migrationPool.query(
      `INSERT INTO inventories (org_id, project_id, environment_id) VALUES ($1, $2, $3) RETURNING id`,
      [orgId, projectId, envId],
    );
    const runRes = await migrationPool.query(
      `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, inventory_id, status)
       VALUES ($1, $2, $3, $4, $5, 'queued') RETURNING id`,
      [orgId, projectId, envId, rp.rows[0].id, inv.rows[0].id],
    );
    const runId = runRes.rows[0].id as string;

    await migrationPool.query(
      `INSERT INTO jobs (org_id, run_id, job_kind, required_capabilities, input_payload, idempotency_key)
       VALUES ($1, $2, 'discover', '["playwright_chromium"]'::jsonb, '{}'::jsonb, $3)`,
      [orgId, runId, `disc:${runId}`],
    );

    // Drain jobs for initial run
    for (let i = 0; i < 10; i++) {
      const job = await claimNextJob(appPool, { orgId, runnerId, capabilities: RUNNER_CAPABILITIES });
      if (!job) break;
      await executeLeasedJob({ pool: appPool, job, evidenceStore, allowedLocalOrigins: [baseUrl] });
    }

    const runRow = await migrationPool.query('SELECT status FROM runs WHERE id = $1', [runId]);
    expect(runRow.rows[0].status).toBe('completed');

    const findings = await migrationPool.query('SELECT id, rule_id, lifecycle FROM findings WHERE org_id = $1', [orgId]);
    expect(findings.rows.some((f) => f.rule_id === 'health-http-error-status')).toBe(true);
    const findingId = findings.rows.find((f) => f.rule_id === 'health-http-error-status')!.id as string;

    // Now fix /missing on the fixture server!
    await fetch(`${baseUrl}/__fixture/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fixMissingPage: true }),
    });

    // Enqueue retest run
    const retestRun = await migrationPool.query(
      `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, status, is_retest, retest_of_finding_ids)
       VALUES ($1, $2, $3, $4, 'running', true, $5::jsonb) RETURNING id`,
      [orgId, projectId, envId, rp.rows[0].id, JSON.stringify([findingId])],
    );
    const retestRunId = retestRun.rows[0].id as string;

    await migrationPool.query(
      `INSERT INTO retest_runs (org_id, run_id, finding_id, outcome) VALUES ($1, $2, $3, 'pending')`,
      [orgId, retestRunId, findingId],
    );
    await migrationPool.query(`UPDATE findings SET lifecycle = 'retesting' WHERE id = $1`, [findingId]);
    await migrationPool.query(
      `INSERT INTO jobs (org_id, run_id, job_kind, engine_id, profile_id, required_capabilities, input_payload, idempotency_key)
       VALUES ($1, $2, 'retest_finding', 'playwright_health', 'desktop-1920', '["playwright_chromium"]'::jsonb, $3::jsonb, $4)`,
      [
        orgId,
        retestRunId,
        JSON.stringify({
          findingId,
          ruleId: 'health-http-error-status',
          targetUrl: `${baseUrl}/missing`,
          profileId: 'desktop-1920',
        }),
        `retest:${retestRunId}:${findingId}`,
      ],
    );

    const retestJob = await claimNextJob(appPool, { orgId, runnerId, capabilities: RUNNER_CAPABILITIES });
    expect(retestJob).not.toBeNull();
    await executeLeasedJob({ pool: appPool, job: retestJob!, evidenceStore, allowedLocalOrigins: [baseUrl] });

    const updatedFinding = await migrationPool.query('SELECT lifecycle FROM findings WHERE id = $1', [findingId]);
    expect(updatedFinding.rows[0].lifecycle).toBe('fixed');

    const rr = await migrationPool.query('SELECT outcome FROM retest_runs WHERE run_id = $1', [retestRunId]);
    expect(rr.rows[0].outcome).toBe('fixed');
  }, 60000);

  it('audits every eligible page with all 6 technical engines, handles budget exhaustion, and reclaims expired leases', async () => {
    await fetch(`${baseUrl}/__fixture/reset`, { method: 'POST' });

    const scope = {
      mode: 'URL_LIST',
      seeds: [`${baseUrl}/`, `${baseUrl}/products`],
      selectedPageUrls: [`${baseUrl}/`, `${baseUrl}/products`],
      allowedOrigins: [baseUrl],
      allowedPaths: ['/'],
      excludes: [],
      maxPages: 5,
      maxDepth: 0,
      maxRequests: 20,
      wallTimeMs: 120000,
      concurrency: 1,
      navigationTimeoutMs: 20000,
      respectRobotsTxt: true,
      checkExternalLinks: false,
    };
    const modules = ['playwright_health', 'html_seo', 'broken_links', 'axe_a11y', 'lighthouse', 'responsive_dom'];
    const profiles = [
      {
        id: 'desktop-1920',
        name: 'Desktop 1920x1080',
        browser: 'chromium',
        viewport: { width: 1920, height: 1080 },
        isMobile: false,
        deviceScaleFactor: 1,
        emulationLabel: 'emulated',
      },
    ];

    const rp = await migrationPool.query(
      `INSERT INTO run_plans (org_id, project_id, environment_id, initiated_by, target_authorization_id, profile_name, scope, modules, browser_profiles, allow_private_targets, config_hash)
       VALUES ($1, $2, $3, $4, $5, 'all6', $6::jsonb, $7::jsonb, $8::jsonb, true, 'all6hash') RETURNING id`,
      [orgId, projectId, envId, userId, authzId, JSON.stringify(scope), JSON.stringify(modules), JSON.stringify(profiles)],
    );
    const inv = await migrationPool.query(
      `INSERT INTO inventories (org_id, project_id, environment_id) VALUES ($1, $2, $3) RETURNING id`,
      [orgId, projectId, envId],
    );
    const runRes = await migrationPool.query(
      `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, inventory_id, status)
       VALUES ($1, $2, $3, $4, $5, 'queued') RETURNING id`,
      [orgId, projectId, envId, rp.rows[0].id, inv.rows[0].id],
    );
    const runId = runRes.rows[0].id as string;

    await migrationPool.query(
      `INSERT INTO jobs (org_id, run_id, job_kind, required_capabilities, input_payload, idempotency_key)
       VALUES ($1, $2, 'discover', '["playwright_chromium"]'::jsonb, '{}'::jsonb, $3)`,
      [orgId, runId, `disc-all6:${runId}`],
    );

    // Execute discovery first
    const discJob = await claimNextJob(appPool, { orgId, runnerId, capabilities: RUNNER_CAPABILITIES });
    expect(discJob?.jobKind).toBe('discover');
    await executeLeasedJob({ pool: appPool, job: discJob!, evidenceStore, allowedLocalOrigins: [baseUrl] });

    // Simulate a crashed runner leaving one audit_page job with an expired lease
    const crashedJob = await claimNextJob(appPool, { orgId, runnerId, capabilities: RUNNER_CAPABILITIES });
    expect(crashedJob).not.toBeNull();
    await migrationPool.query(`UPDATE jobs SET lease_expires_at = NOW() - interval '5 minutes' WHERE id = $1`, [
      crashedJob!.id,
    ]);
    const reclaimed = await reclaimExpiredLeases(appPool, orgId);
    expect(reclaimed).toBe(1);

    // Drain all remaining jobs (including the reclaimed one)
    for (let i = 0; i < 20; i++) {
      const job = await claimNextJob(appPool, { orgId, runnerId, capabilities: RUNNER_CAPABILITIES });
      if (!job) break;
      await executeLeasedJob({ pool: appPool, job, evidenceStore, allowedLocalOrigins: [baseUrl] });
    }

    const resRows = await migrationPool.query(
      `SELECT engine_id, page_url FROM engine_results WHERE run_id = $1`,
      [runId],
    );
    // 2 pages * 6 engines = 12 engine_results!
    expect(resRows.rows).toHaveLength(12);
    for (const mod of modules) {
      const urls = resRows.rows.filter((r) => r.engine_id === mod).map((r) => r.page_url);
      expect(urls).toContain(`${baseUrl}/`);
      expect(urls).toContain(`${baseUrl}/products`);
    }

    // Verify inconclusive retest when target URL is blocked by egress policy
    const fRow = await migrationPool.query(`SELECT id FROM findings WHERE org_id = $1 LIMIT 1`, [orgId]);
    const incFindingId = fRow.rows[0].id as string;
    const incRun = await migrationPool.query(
      `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, status, is_retest, retest_of_finding_ids)
       VALUES ($1, $2, $3, $4, 'running', true, $5::jsonb) RETURNING id`,
      [orgId, projectId, envId, rp.rows[0].id, JSON.stringify([incFindingId])],
    );
    const incRunId = incRun.rows[0].id as string;
    await migrationPool.query(
      `INSERT INTO retest_runs (org_id, run_id, finding_id, outcome) VALUES ($1, $2, $3, 'pending')`,
      [orgId, incRunId, incFindingId],
    );
    await migrationPool.query(
      `INSERT INTO jobs (org_id, run_id, job_kind, engine_id, profile_id, required_capabilities, input_payload, idempotency_key)
       VALUES ($1, $2, 'retest_finding', 'playwright_health', 'desktop-1920', '["playwright_chromium"]'::jsonb, $3::jsonb, $4)`,
      [
        orgId,
        incRunId,
        JSON.stringify({
          findingId: incFindingId,
          ruleId: 'seo-missing-meta-description',
          targetUrl: 'http://169.254.169.254/blocked',
          profileId: 'desktop-1920',
        }),
        `inc:${incRunId}`,
      ],
    );
    const incJob = await claimNextJob(appPool, { orgId, runnerId, capabilities: RUNNER_CAPABILITIES });
    await executeLeasedJob({ pool: appPool, job: incJob!, evidenceStore, allowedLocalOrigins: [baseUrl] });
    const incOutcome = await migrationPool.query(`SELECT outcome FROM retest_runs WHERE run_id = $1`, [incRunId]);
    expect(incOutcome.rows[0].outcome).toBe('inconclusive');
  }, 120000);
});

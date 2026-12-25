import { mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, hashPassword, withTenantTx, type Pool } from '@qa/db';
import { createApiApp, loadEnvIfNeeded } from './server.js';
import { validateInventorySelection } from './inventory-selection.js';

describe('@qa/api integration, RBAC, SSRF, and cross-tenant isolation', () => {
  let appPool: Pool;
  let migrationPool: Pool;
  let evidenceDir: string;
  let orgA: string;
  let orgB: string;
  let userA: string;
  let userB: string;
  let viewerA: string;
  let tokenA = '';
  let tokenB = '';
  let tokenViewerA = '';
  let projectA: string;
  let envA: string;
  const ts = Date.now();

  beforeAll(async () => {
    await loadEnvIfNeeded();
    appPool = createPool(process.env.DATABASE_URL);
    migrationPool = createPool(process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL);
    evidenceDir = await mkdtemp(join(tmpdir(), 'qa-api-ev-'));

    const uA = await migrationPool.query(
      `INSERT INTO users (email, display_name, password_hash) VALUES ($1, 'Owner A', $2) RETURNING id`,
      [`owner-a-${ts}@qaplatform.local`, hashPassword('PassA!123')],
    );
    userA = uA.rows[0].id as string;

    const uB = await migrationPool.query(
      `INSERT INTO users (email, display_name, password_hash) VALUES ($1, 'Owner B', $2) RETURNING id`,
      [`owner-b-${ts}@qaplatform.local`, hashPassword('PassB!123')],
    );
    userB = uB.rows[0].id as string;

    const vA = await migrationPool.query(
      `INSERT INTO users (email, display_name, password_hash) VALUES ($1, 'Viewer A', $2) RETURNING id`,
      [`viewer-a-${ts}@qaplatform.local`, hashPassword('PassV!123')],
    );
    viewerA = vA.rows[0].id as string;

    const oA = await migrationPool.query(`INSERT INTO organizations (name, slug) VALUES ('Org A', $1) RETURNING id`, [
      `org-a-${ts}`,
    ]);
    orgA = oA.rows[0].id as string;

    const oB = await migrationPool.query(`INSERT INTO organizations (name, slug) VALUES ('Org B', $1) RETURNING id`, [
      `org-b-${ts}`,
    ]);
    orgB = oB.rows[0].id as string;

    await migrationPool.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'org_owner')`, [
      orgA,
      userA,
    ]);
    await migrationPool.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'viewer')`, [
      orgA,
      viewerA,
    ]);
    await migrationPool.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'org_owner')`, [
      orgB,
      userB,
    ]);

    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();

    const loginA = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: `owner-a-${ts}@qaplatform.local`, password: 'PassA!123' },
    });
    expect(loginA.statusCode).toBe(200);
    tokenA = loginA.json().token as string;

    const loginB = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: `owner-b-${ts}@qaplatform.local`, password: 'PassB!123' },
    });
    tokenB = loginB.json().token as string;

    const loginV = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: `viewer-a-${ts}@qaplatform.local`, password: 'PassV!123' },
    });
    tokenViewerA = loginV.json().token as string;

    const createProj = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        name: 'Tenant A Project',
        type: 'web_app',
        baseUrl: 'http://127.0.0.1:13100',
        allowPrivateNetwork: true,
      },
    });
    expect(createProj.statusCode).toBe(201);
    projectA = createProj.json().project.id as string;
    envA = createProj.json().environment.id as string;
    // Admission contract fixture. The runner integration suite separately verifies real execution.
    await migrationPool.query(
      `INSERT INTO runners (org_id, name, token_hash, status, capabilities, last_heartbeat_at)
       VALUES ($1, 'Admission contract runner', $2, 'online', '["playwright_chromium","http_fetch","html_parser"]'::jsonb, NOW())`,
      [orgA, `admission-runner-${ts}`],
    );

    await app.close();
  });

  afterAll(async () => {
    await migrationPool.query('DELETE FROM organizations WHERE id = ANY($1)', [[orgA, orgB]]).catch(() => undefined);
    await migrationPool.query('DELETE FROM users WHERE id = ANY($1)', [[userA, userB, viewerA]]).catch(() => undefined);
    await appPool.end();
    await migrationPool.end();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  it('denies non-passive dispatch and checks ownership and scope before saving load configurations', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    const target = { projectId: projectA, environmentId: envA, targetUrl: 'http://127.0.0.1:13100/about' };
    const config = { ...target, name: 'Configuration only' };
    const saved = '/api/v1/load-tests/configs';
    const scans = '/api/v1/security/scans';
    const post = (url: string, token?: string, payload?: Record<string, unknown>) => app.inject({
      method: 'POST', url, ...(token ? { headers: { authorization: 'Bearer ' + token } } : {}),
      ...(payload ? { payload } : {}),
    });
    const counts = async () => (await migrationPool.query(`SELECT
      (SELECT count(*)::int FROM jobs WHERE org_id = $1) AS jobs,
      (SELECT count(*)::int FROM security_scans WHERE org_id = $1) AS scans,
      (SELECT count(*)::int FROM load_test_runs WHERE org_id = $1) AS runs,
      to_regclass('public.mobile_test_runs') AS mobile`, [orgA])).rows[0];
    try {
      const before = await counts();
      expect(before.mobile).toBeNull();
      expect((await post(saved, tokenViewerA, config)).statusCode).toBe(403);
      expect((await post(saved, tokenB, config)).statusCode).toBe(404);
      const denied = 'http://127.0.0.1:15432/';
      expect((await post(saved, tokenA, { ...config, targetUrl: denied })).statusCode).toBe(409);
      expect((await post(scans, tokenA, { ...target, profile: 'passive_baseline', targetUrl: denied })).statusCode).toBe(409);
      expect((await post(scans, tokenB, { ...target, profile: 'passive_baseline' })).statusCode).toBe(404);
      const create = await post(saved, tokenA, config);
      expect(create.statusCode).toBe(201);
      const run = saved + '/' + create.json().config.id + '/run';
      expect((await post(run)).statusCode).toBe(401);
      expect((await post(run, tokenViewerA)).statusCode).toBe(403);
      expect((await post(run, tokenB)).statusCode).toBe(404);
      expect((await post(run, tokenA)).statusCode).toBe(409);

      const active = { ...target, profile: 'dynamic_active' };
      expect((await post(scans, undefined, active)).statusCode).toBe(401);
      expect((await post(scans, tokenViewerA, active)).statusCode).toBe(403);
      for (const profile of ['dynamic_active', 'repo_sast_sca', 'dependency_container']) {
        expect((await post(scans, tokenA, { ...target, profile })).statusCode).toBe(409);
      }
      const mobile = '/api/v1/mobile/suites/' + randomUUID() + '/run';
      expect((await post(mobile, tokenViewerA)).statusCode).toBe(403);
      expect((await post(mobile, tokenA)).statusCode).toBe(409);
      for (const url of ['/api/v1/load-tests/status', '/api/v1/security/tools']) {
        expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
        const probe = await app.inject({ method: 'GET', url, headers: { authorization: 'Bearer ' + tokenA } });
        expect(probe.statusCode).toBe(200);
        expect(probe.json()).toMatchObject({ executionEnabled: false, probeOnly: true });
      }
      expect(await counts()).toEqual(before);
    } finally { await app.close(); }
  }, 30000);

  it('limits local monitors atomically and validates the latest authorization before exploration or reactivation', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    const target = { projectId: projectA, environmentId: envA };
    const origin = 'http://127.0.0.1:13100';
    const schedule = { ...target, name: 'Local test', scheduleKind: 'uptime_check', targetKind: 'uptime_http',
      targetUrl: origin + '/about', intervalSeconds: 300 };
    const headers = { authorization: 'Bearer ' + tokenA };
    const create = (token = tokenA) => app.inject({
      method: 'POST', url: '/api/v1/schedules', headers: { authorization: 'Bearer ' + token }, payload: schedule,
    });
    const explore = (seedUrl: string) => app.inject({
      method: 'POST', url: '/api/v1/agent/explore-and-plan', headers, payload: { ...target, seedUrl },
    });
    let grantId: string | undefined;
    try {
      expect((await create(tokenViewerA)).statusCode).toBe(403);
      expect((await create(tokenB)).statusCode).toBe(404);
      await migrationPool.query('UPDATE runners SET revoked_at = NOW() WHERE org_id = $1', [orgA]);
      expect((await create()).statusCode).toBe(409);
      await migrationPool.query('UPDATE runners SET revoked_at = NULL, last_heartbeat_at = NOW() WHERE org_id = $1', [orgA]);
      const results = await Promise.all(Array.from({ length: 6 }, () => create()));
      expect(results.map(r => r.statusCode).sort()).toEqual([201, 201, 201, 201, 201, 409]);
      const accepted = results.filter(r => r.statusCode === 201);
      const path = (index: number) => '/api/v1/schedules/' + accepted[index]!.json().schedule.id;
      const state = (value: string) => app.inject({
        method: 'PATCH', url: path(0) + '/state', headers, payload: { state: value },
      });
      expect((await state('paused')).statusCode).toBe(200);
      expect((await create()).statusCode).toBe(409);
      expect((await app.inject({ method: 'DELETE', url: path(1), headers })).statusCode).toBe(200);
      const { rows: [grant] } = await migrationPool.query(
        `INSERT INTO target_authorizations (org_id,project_id,environment_id,allowed_origins,allowed_paths,
           allow_private_network,approved_by,approved_at)
         VALUES ($1,$2,$3,$4::jsonb,'["/products"]',true,$5,clock_timestamp()) RETURNING id`,
        [orgA, projectA, envA, JSON.stringify([origin, 'http://127.0.0.1:15432']), userA],
      );
      grantId = grant.id;
      expect((await create()).statusCode).toBe(409);
      expect((await state('active')).statusCode).toBe(409);
      expect((await explore(origin + '/about')).statusCode).toBe(409);
      expect((await explore(origin + '/products-extra')).statusCode).toBe(409);
      expect((await explore('http://127.0.0.1:15432/products')).statusCode).toBe(409);
      const remaining = await migrationPool.query('SELECT id, state FROM schedules WHERE org_id = $1', [orgA]);
      expect(remaining.rowCount).toBe(4);
      expect(remaining.rows.filter(row => row.state === 'paused')).toHaveLength(1);
    } finally {
      await migrationPool.query('DELETE FROM schedules WHERE org_id = $1', [orgA]);
      if (grantId) await migrationPool.query('DELETE FROM target_authorizations WHERE id = $1', [grantId]);
      await migrationPool.query('UPDATE runners SET revoked_at = NULL, last_heartbeat_at = NOW() WHERE org_id = $1', [orgA]);
      await app.close();
    }
  });

  it('blocks unavailable engines, missing auth profiles, incompatible browsers and stale launch readiness', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();

    const config = {
      projectId: projectA,
      environmentId: envA,
      scope: { mode: 'EXACT_URL', seeds: ['http://127.0.0.1:13100/about'], allowedOrigins: ['http://127.0.0.1:13100'] },
      modules: ['html_seo'],
    };
    const post = (route: string, payload: Record<string, unknown>) => app.inject({
      method: 'POST', url: `/api/v1/runs${route}`, headers: { authorization: `Bearer ${tokenA}` }, payload,
    });
    try {
      const pending = await post('/preflight', { ...config, modules: ['html_seo', 'sitespeed_perf'] });
      expect(pending.json()).toMatchObject({
        valid: false, issues: expect.arrayContaining([expect.objectContaining({ code: 'engine_unavailable', moduleId: 'sitespeed_perf' })]),
      });
      expect(pending.json()).not.toHaveProperty('preflightToken');

      const registry = await app.inject({ method: 'GET', url: '/api/v1/capabilities/registry', headers: { authorization: `Bearer ${tokenA}` } });
      expect(registry.statusCode).toBe(200);
      expect(registry.json().runners).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Admission contract runner', eligible: true })]));
      expect(registry.json().registry).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'html_seo', auditBrowsers: expect.arrayContaining(['chromium']),
          available: true, operationalStatus: 'configured', executableHealth: 'unverified',
          lastSuccessfulExecution: null, qualificationEvidence: null }),
        ...['k6_load', 'zap_nuclei_trivy'].map((id) => expect.objectContaining({
          id, available: false, runtimeAvailable: false, operationalStatus: 'blocked_by_authorization',
          lastSuccessfulExecution: null, qualificationEvidence: null,
        })),
        expect.objectContaining({ id: 'sitespeed_docker', auditBrowsers: [] }),
          expect.objectContaining({ id: 'ro_postgres', installedVersion: expect.stringMatching(/^\d+\.\d+\.\d+/), qualification: 'protocol_tested' }),
      ]));

      expect(registry.json().registry.some((entry: { qualification: string }) => entry.qualification === 'genuinely_qualified')).toBe(false);
      expect(registry.json().registry.find((entry: { id: string }) => entry.id === 'http_api'))
        .toMatchObject({ available: true, operationalStatus: 'configured', probeScope: 'api_host', lastSuccessfulExecution: null });
      const ids = registry.json().registry.map((entry: { id: string }) => entry.id);
      for (const absent of ['newman_api', 'android_native', 'ios_simulator', 'mobsf_static', 'ai_eval_deterministic',
        'live_llm_provider', 'promptfoo_cli', 'plugin_framework']) expect(ids).not.toContain(absent);
      for (const forbidden of ['k6_load', 'zap_nuclei_trivy', 'dynamic_active']) {
        expect((await post('/preflight', { ...config, modules: [forbidden] })).statusCode).toBe(400);
      }

      const authenticated = await post('/preflight', { ...config, scope: { ...config.scope, mode: 'AUTHENTICATED' } });
      expect(authenticated.json()).toMatchObject({
        valid: false, issues: expect.arrayContaining([expect.objectContaining({ code: 'auth_profile_required' })]),
      });
      const missingRef = await post('/preflight', {
        ...config, scope: { ...config.scope, mode: 'AUTHENTICATED', roleContextRef: '90bd514b-2c6d-48a8-b199-781530508c7a' },
      });
      expect(missingRef.json()).toMatchObject({
        valid: false, issues: expect.arrayContaining([expect.objectContaining({ code: 'auth_profile_invalid' })]),
      });

      const incompatible = await post('/preflight', {
        ...config,
        modules: ['lighthouse'],
        browserProfiles: [{ id: 'firefox-desktop', name: 'Firefox desktop', browser: 'firefox', viewport: { width: 1440, height: 900 } }],
      });
      expect(incompatible.json()).toMatchObject({
        valid: false, issues: expect.arrayContaining([expect.objectContaining({ code: 'incompatible_profile', profileId: 'firefox-desktop' })]),
      });
      expect((await post('/preflight', { ...config, browserProfiles: [] })).statusCode).toBe(400);
      expect((await post('/preflight', { ...config, scope: { ...config.scope, maxPages: 0 } })).statusCode).toBe(400);

      const approved = await post('/preflight', config);
      expect(approved.json()).toMatchObject({ valid: true, preflightToken: expect.any(String) });
      const launch = { ...config, preflightToken: approved.json().preflightToken };
      await migrationPool.query("UPDATE runners SET last_heartbeat_at = NOW() - INTERVAL '10 minutes' WHERE org_id = $1", [orgA]);
      const staleRunner = await post('', launch);
      expect(staleRunner.statusCode).toBe(409);
      expect(staleRunner.json().error).toMatch(/no healthy runner/i);
      await migrationPool.query('UPDATE runners SET last_heartbeat_at = NOW() WHERE org_id = $1', [orgA]);

      await migrationPool.query(`UPDATE target_authorizations SET allowed_paths = '["/products"]' WHERE org_id = $1`, [orgA]);
      const changedPolicy = await post('', launch);
      expect(changedPolicy.statusCode).toBe(409);
      const wrongPath = await post('/preflight', config);
      expect(wrongPath.json()).toMatchObject({
        valid: false, invalidSeeds: [expect.objectContaining({ reason: 'out_of_scope_path' })],
      });
      const count = await migrationPool.query('SELECT COUNT(*)::int AS count FROM runs WHERE org_id = $1', [orgA]);
      expect(count.rows[0]?.count).toBe(0);
    } finally {
      await migrationPool.query('UPDATE runners SET last_heartbeat_at = NOW() WHERE org_id = $1', [orgA]);
      await migrationPool.query(`UPDATE target_authorizations SET allowed_paths = '["/"]' WHERE org_id = $1`, [orgA]);
      await app.close();
    }
  });

  it('replays concurrent fixture project creation without conflating same-name projects or tenants', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    const key = randomUUID();
    const payload = { name: 'Same-name fixture', type: 'web_app', tags: ['fixture'], allowPrivateNetwork: true, baseUrl: 'http://127.0.0.1:13100/about' };
    const post = (token: string, idempotencyKey: string, baseUrl = payload.baseUrl) => app.inject({
      method: 'POST', url: '/api/v1/projects', headers: { authorization: `Bearer ${token}`, 'Idempotency-Key': idempotencyKey }, payload: { ...payload, baseUrl },
    });
    try {
      const [first, second] = await Promise.all([post(tokenA, key), post(tokenA, key)]);
      expect([first.statusCode, second.statusCode].sort()).toEqual([200, 201]);
      expect(second.json()).toMatchObject({ project: { id: first.json().project.id }, environment: { id: first.json().environment.id } });
      expect(first.json().project.tags).toContain('fixture');
      expect((await post(tokenA, key, 'http://127.0.0.1:13100/products')).statusCode).toBe(409);
      const distinct = await post(tokenA, randomUUID(), 'http://127.0.0.1:13100/products');
      expect(distinct.statusCode).toBe(201);
      expect(distinct.json().project.id).not.toBe(first.json().project.id);
      const foreign = await post(tokenB, key);
      expect(foreign.statusCode).toBe(201);
      expect(foreign.json().environment.id).not.toBe(first.json().environment.id);
      expect((await post(tokenA, randomUUID(), 'https://fixture:secret@127.0.0.1:13100/')).statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('seals authentication material and rejects foreign, expired, revoked and unleased profile access', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();
    try {
      const owner = { authorization: `Bearer ${tokenA}` };
      const foreign = { authorization: `Bearer ${tokenB}` };
      const payload = {
        projectId: projectA, environmentId: envA, name: 'Credential isolation fixture', origin: 'http://127.0.0.1:13100',
        verificationUrl: 'http://127.0.0.1:13100/account', approvedPages: ['/account'], marker: '[data-testid=logged-in-user]',
        cookieName: 'qa_fixture_sid', cookieValue: randomUUID(), expiresAt: new Date(Date.now() + 600000).toISOString(),
      };
      const create = (headers = owner, fields = payload) => app.inject({ method: 'POST', url: '/api/v1/auth-profiles', headers, payload: fields });
      expect((await create(foreign)).statusCode).toBe(403);
      expect((await create({ authorization: `Bearer ${tokenViewerA}` })).statusCode).toBe(403);
      expect((await create(owner, { ...payload, approvedPages: ['/account', '/logout'] })).statusCode).toBe(403);
      expect((await create(owner, { ...payload, expiresAt: new Date(Date.now() - 1000).toISOString() })).statusCode).toBe(400);
      const created = await create();
      expect(created.statusCode).toBe(201);
      const { profile } = created.json();
      expect(created.body.includes(payload.cookieValue)).toBe(false);
      const { rows } = await withTenantTx(appPool, orgA, userA, (c) => c.query(
        'SELECT sealed_session IS NOT NULL AND POSITION($2 IN sealed_session) = 0 AS encrypted FROM credentials_refs WHERE id = $1',
        [profile.id, payload.cookieValue],
      ));
      expect(rows[0].encrypted).toBe(true);
      const list = `/api/v1/auth-profiles?projectId=${projectA}&environmentId=${envA}`;
      expect((await app.inject({ url: list, headers: foreign })).json().profiles).toHaveLength(0);
      expect((await app.inject({ url: list, headers: owner })).body.includes(payload.cookieValue)).toBe(false);
      const revoke = (headers = owner) => app.inject({ method: 'POST', url: `/api/v1/auth-profiles/${profile.id}/revoke`, headers });
      expect((await revoke(foreign)).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: `/api/v1/auth-profiles/${profile.id}/rotate`, headers: foreign,
        payload: { cookieValue: randomUUID(), expiresAt: payload.expiresAt } })).statusCode).toBe(404);
      const lease = await app.inject({ method: 'POST', url: '/internal/runner/auth-session', payload: {
        orgId: orgA, runnerId: randomUUID(), jobId: randomUUID(), leaseToken: randomUUID(),
      } });
      expect(lease.statusCode).toBe(403);
      expect(lease.body.includes(payload.cookieValue)).toBe(false);
      const { rows: [worker] } = await migrationPool.query(`INSERT INTO runners (org_id, name, token_hash, status, capabilities, last_heartbeat_at)
        VALUES ($1, 'Protected lease fixture', $2, 'online', '["auth_session_readonly_v1"]', now()) RETURNING id`, [orgA, randomUUID()]);
      const { rows: [plan] } = await migrationPool.query(`INSERT INTO run_plans (org_id, project_id, environment_id, initiated_by,
          target_authorization_id, profile_name, scope, modules, browser_profiles, config_hash, credentials_ref_id)
        SELECT org_id, project_id, environment_id, $2, authorization_id, 'Protected lease fixture', jsonb_build_object('roleContextRef', id::text),
          '["axe_a11y"]', '[]', $3, id FROM credentials_refs WHERE id = $1 RETURNING id`, [profile.id, userA, randomUUID()]);
      const { rows: [run] } = await migrationPool.query(`INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, status)
        VALUES ($1,$2,$3,$4,'running') RETURNING id`, [orgA, projectA, envA, plan.id]);
      const leaseToken = randomUUID();
      const { rows: [job] } = await migrationPool.query(`INSERT INTO jobs (org_id, run_id, job_kind, required_capabilities, idempotency_key,
          state, lease_owner, lease_token, lease_expires_at) VALUES ($1,$2,'discover','["auth_session_readonly_v1"]',$3,'executing',$4,$5,now() + interval '1 minute')
          RETURNING id`, [orgA, run.id, randomUUID(), worker.id, leaseToken]);
      const activeLease = { orgId: orgA, runnerId: worker.id, jobId: job.id, leaseToken };
      const session = (fields: Record<string, unknown>) => app.inject({ method: 'POST', url: '/internal/runner/auth-session', payload: fields });
      expect((await session({ ...activeLease, runnerId: randomUUID() })).statusCode).toBe(403);
      expect((await session({ ...activeLease, orgId: orgB })).statusCode).toBe(403);
      const released = await session(activeLease);
      expect(released.statusCode).toBe(200);
      expect(released.json().session.cookieValue === payload.cookieValue).toBe(true);
      const generation = released.json().generation;
      expect((await session({ ...activeLease, generation })).statusCode).toBe(204);
      await withTenantTx(appPool, orgA, userA, (c) => c.query(`UPDATE credentials_refs SET session_expires_at = now() - interval '1 minute' WHERE id = $1`, [profile.id]));
      expect((await session({ ...activeLease, generation })).statusCode).toBe(403);
      const preflight = await app.inject({ method: 'POST', url: '/api/v1/runs/preflight', headers: owner, payload: {
        projectId: projectA, environmentId: envA,
        scope: { mode: 'AUTHENTICATED', seeds: [payload.verificationUrl], allowedOrigins: [payload.origin], roleContextRef: profile.id },
        modules: ['axe_a11y'],
      } });
      expect(preflight.statusCode).toBe(200);
      expect(preflight.json()).toMatchObject({ valid: false, issues: expect.arrayContaining([expect.objectContaining({ code: 'auth_profile_invalid' })]) });
      expect((await revoke()).statusCode).toBe(200);
      expect((await session(activeLease)).statusCode).toBe(403);
      const cleared = await withTenantTx(appPool, orgA, userA, (c) => c.query(
        'SELECT revoked_at IS NOT NULL AND sealed_session IS NULL AS revoked FROM credentials_refs WHERE id = $1', [profile.id],
      ));
      expect(cleared.rows[0].revoked).toBe(true);
      await withTenantTx(appPool, orgA, userA, async (c) => {
        await c.query(`UPDATE jobs SET state = 'cancelled', lease_token = NULL, lease_expires_at = NULL WHERE id = $1`, [job.id]);
        await c.query(`UPDATE runs SET status = 'cancelled', ended_at = now() WHERE id = $1`, [run.id]);
      });
    } finally { await app.close(); }
  });

  it('versions an approved healing change and rejects stale or unapproved rollback', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();
    const headers = { authorization: `Bearer ${tokenA}` };
    try {
      const suite = await app.inject({ method: 'POST', url: '/api/v1/test-suites', headers, payload: {
        name: 'Healing revision fixture', projectId: projectA, environmentId: envA,
      } });
      expect(suite.statusCode).toBe(201);
      const assertions = [{ type: 'text_visible', expected: 'Fixture state', target: '' }];
      const created = await app.inject({ method: 'POST', url: `/api/v1/test-suites/${suite.json().suite.id}/cases`, headers, payload: {
        title: 'Fixture action', steps: [{ action: 'click', target: '#fixture-old' }], assertions,
      } });
      expect(created.statusCode).toBe(201);
      const caseId = created.json().testCase.id;
      const { rows: [proposal] } = await migrationPool.query(`INSERT INTO healing_proposals
        (org_id,case_id,step_index,old_locator,proposed_locator,semantic_rationale)
        VALUES ($1,$2,0,'#fixture-old','[data-testid=fixture]','Fixture locator verified') RETURNING id`, [orgA, caseId]);
      const decide = (decision: string) => app.inject({ method: 'POST', url: `/api/v1/healing-proposals/${proposal.id}/decision`, headers, payload: { decision } });
      expect((await decide('rolled_back')).statusCode).toBe(409);
      expect((await decide('approved')).statusCode).toBe(200);
      expect((await decide('approved')).statusCode).toBe(409);
      expect((await decide('rolled_back')).statusCode).toBe(200);
      const versions = await app.inject({ url: `/api/v1/test-cases/${caseId}/versions`, headers });
      expect(versions.statusCode).toBe(200);
      expect(versions.json().versions.map((version: { steps: Array<{ target: string }>; assertions: unknown[] }) =>
        [version.steps[0]?.target, version.assertions])).toEqual([
        ['#fixture-old', assertions], ['[data-testid=fixture]', assertions], ['#fixture-old', assertions],
      ]);
    } finally { await app.close(); }
  });

  it('exposes only same-tenant frozen discovery inventories and validates exact eligible selection', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    const path = `/api/v1/projects/${projectA}/environments/${envA}/inventories/latest`;
    const headers = { authorization: `Bearer ${tokenA}` };
    const fixtureBase = 'http://127.0.0.1:13100';
    try {
      expect((await app.inject({ url: path, headers })).json()).toEqual({ inventory: null });

      // These rows exercise the persisted-inventory contract. The discovery integration
      // suite checks rendered and sitemap links against the running fixture server.
      const { id: inventoryId } = (await migrationPool.query<{ id: string }>(
        'INSERT INTO inventories (org_id, project_id, environment_id, frozen_at) VALUES ($1,$2,$3,NOW()) RETURNING id',
        [orgA, projectA, envA],
      )).rows[0]!;
      const { id: planId } = (await migrationPool.query<{ id: string }>(
        `INSERT INTO run_plans (org_id, project_id, environment_id, initiated_by, target_authorization_id,
                                profile_name, scope, modules, browser_profiles, config_hash)
         SELECT $1,$2,$3,$4,id,'inventory_test','{"mode":"FULL_SITE"}','[]','[]','fixture'
           FROM target_authorizations WHERE environment_id = $3 RETURNING id`,
        [orgA, projectA, envA, userA],
      )).rows[0]!;
      await migrationPool.query(
        `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, inventory_id, status)
         VALUES ($1,$2,$3,$4,$5,'completed')`, [orgA, projectA, envA, planId, inventoryId],
      );
      await migrationPool.query(
        `INSERT INTO pages (org_id, inventory_id, requested_url, normalized_key, discovery_source, disposition)
         VALUES ($1,$2,$3,'1','rendered_link','eligible'), ($1,$2,$4,'2','sitemap','eligible'),
                ($1,$2,$5,'3','rendered_link','pending_budget')`,
        [orgA, inventoryId, `${fixtureBase}/about`, `${fixtureBase}/help`, `${fixtureBase}/products`],
      );

      const response = await app.inject({ url: path, headers });
      expect(response.statusCode).toBe(200);
      expect(response.json().inventory).toMatchObject({ id: inventoryId, pages: [
        { url: `${fixtureBase}/about`, source: 'rendered_link', disposition: 'eligible' },
        { url: `${fixtureBase}/help`, source: 'sitemap', disposition: 'eligible' },
        { url: `${fixtureBase}/products`, source: 'rendered_link', disposition: 'pending_budget' },
      ] });
      expect((await app.inject({ url: path, headers: { authorization: `Bearer ${tokenB}` } })).statusCode).toBe(404);
      expect((await app.inject({ url: path })).statusCode).toBe(401);

      const selection = { orgId: orgA, projectId: projectA, environmentId: envA, inventoryId };
      await withTenantTx(appPool, orgA, userA, async (c) => {
        expect(await validateInventorySelection(c, { ...selection, urls: [`${fixtureBase}/about`, `${fixtureBase}/help`] })).toBe(true);
        expect(await validateInventorySelection(c, { ...selection, urls: [`${fixtureBase}/products`] })).toBe(false);
        expect(await validateInventorySelection(c, { ...selection, urls: [`${fixtureBase}/missing`] })).toBe(false);
      });
      await withTenantTx(appPool, orgB, userB, async (c) => {
        expect(await validateInventorySelection(c, { ...selection, urls: [`${fixtureBase}/about`] })).toBe(false);
      });
    } finally {
      await app.close();
    }
  });

  it('denies unauthenticated access, viewer writes, cross-tenant reads, and SSRF metadata seeds', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();

    // 1. Unauthenticated denied
    const unauth = await app.inject({ method: 'GET', url: '/api/v1/projects' });
    expect(unauth.statusCode).toBe(401);

    // 2. Viewer denied on project creation & run start
    const viewerCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${tokenViewerA}` },
      payload: { name: 'Should Fail', baseUrl: 'http://127.0.0.1:13100' },
    });
    expect(viewerCreate.statusCode).toBe(403);

    // 3. Cross-tenant Org B cannot see Org A's project
    const listB = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(listB.statusCode).toBe(200);
    expect(listB.json().projects.some((p: { id: string }) => p.id === projectA)).toBe(false);

    // 4. A disallowed origin is rejected during preflight and an unreviewed launch is denied.
    const rejectedPayload = {
      projectId: projectA,
      environmentId: envA,
      scope: {
        mode: 'EXACT_URL',
        seeds: ['http://169.254.169.254/latest/meta-data/'],
        allowedOrigins: ['http://127.0.0.1:13100'],
      },
      modules: ['html_seo'],
    };
    const ssrfPreflight = await app.inject({
      method: 'POST', url: '/api/v1/runs/preflight', headers: { authorization: `Bearer ${tokenA}` }, payload: rejectedPayload,
    });
    expect(ssrfPreflight.statusCode).toBe(200);
    expect(ssrfPreflight.json()).toMatchObject({ valid: false, invalidSeeds: [expect.objectContaining({ reason: 'out_of_scope_origin' })] });
    const ssrfRun = await app.inject({
      method: 'POST',
      url: '/api/v1/runs',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: rejectedPayload,
    });
    expect(ssrfRun.statusCode).toBe(400);

    // 5. Create a real run, finding, and artifact in Org A, then verify Org B is denied on all indirect references
    const launchConfig = {
      projectId: projectA,
      environmentId: envA,
      scope: {
        mode: 'EXACT_URL',
        seeds: ['http://127.0.0.1:13100/about'],
        allowedOrigins: ['http://127.0.0.1:13100'],
      },
      modules: ['html_seo'],
    };
    const preflight = await app.inject({
      method: 'POST', url: '/api/v1/runs/preflight',
      headers: { authorization: `Bearer ${tokenA}` }, payload: launchConfig,
    });
    expect(preflight.statusCode).toBe(200);
    expect(preflight.json()).toMatchObject({ valid: true, preflightToken: expect.any(String) });
    const payload = { ...launchConfig, preflightToken: preflight.json().preflightToken as string };
    const launch = (token: string, body = payload) => app.inject({
      method: 'POST', url: '/api/v1/runs', headers: { authorization: `Bearer ${token}` }, payload: body,
    });
    expect((await launch(tokenA, { ...payload, scope: { ...payload.scope, seeds: ['http://127.0.0.1:13100/help'] } })).statusCode).toBe(400);
    expect((await launch(tokenB)).statusCode).toBe(400);
    expect((await launch(tokenViewerA)).statusCode).toBe(403);
    const parallelLaunches = await Promise.all([launch(tokenA), launch(tokenA)]);
    expect(parallelLaunches.map((run) => run.statusCode).sort()).toEqual([200, 201]);
    const runIdA = parallelLaunches[0]!.json().run.id as string;
    expect(parallelLaunches[1]!.json().run.id).toBe(runIdA);
    const admission = await migrationPool.query(
      `SELECT COUNT(*)::int AS count FROM jobs WHERE org_id = $1 AND run_id = $2 AND job_kind = 'discover'`, [orgA, runIdA],
    );
    expect(admission.rows[0]?.count).toBe(1);
    const competing = await Promise.all(['/help', '/products'].map(async (path) => {
      const nextConfig = { ...launchConfig, scope: { ...launchConfig.scope, seeds: [`http://127.0.0.1:13100${path}`] } };
      const result = await app.inject({
        method: 'POST', url: '/api/v1/runs/preflight', headers: { authorization: `Bearer ${tokenA}` }, payload: nextConfig,
      });
      expect(result.json()).toMatchObject({ valid: true, preflightToken: expect.any(String) });
      return { ...nextConfig, preflightToken: result.json().preflightToken as string };
    }));
    const competingLaunches = await Promise.all(competing.map((body) => launch(tokenA, body)));
    expect(competingLaunches.map((run) => run.statusCode).sort()).toEqual([201, 409]);

    const charged = await migrationPool.query(
      'SELECT resource_key, used_amount::int AS used FROM usage_counters WHERE org_id = $1 ORDER BY resource_key', [orgA],
    );
    expect(charged.rows).toEqual([
      { resource_key: 'pagesPerMonth', used: 2 },
      { resource_key: 'scanRunsPerMonth', used: 2 },
    ]);

    // Seed a finding + artifact in Org A via migrationPool for negative cross-tenant checks
    const art = await app.inject({
      method: 'GET',
      url: `/api/v1/runs/${runIdA}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(art.statusCode).toBe(200);

    const fIns = await migrationPool.query(
      `INSERT INTO findings (org_id, project_id, environment_id, fingerprint, rule_id, category, severity, confidence, lifecycle, title, description, remediation, tool_reference, affected_urls, first_seen_run_id, last_seen_run_id)
       VALUES ($1, $2, $3, $4, 'seo-missing-title', 'seo', 'high', 'confirmed', 'verified_open', 'Missing title', 'Desc', 'Fix', 'html-seo', '["http://127.0.0.1:13100/"]'::jsonb, $5, $5)
       RETURNING id`,
      [orgA, projectA, envA, `fp-${Date.now()}`, runIdA],
    );
    const findingIdA = fIns.rows[0].id as string;

    const aIns = await migrationPool.query(
      `INSERT INTO artifacts (org_id, run_id, kind, object_key, sha256, mime_type, byte_size)
       VALUES ($1, $2, 'test_log', $3, 'abc', 'application/json', 2) RETURNING id`,
      [orgA, runIdA, `${orgA}/${runIdA}/fake.json`],
    );
    const artifactIdA = aIns.rows[0].id as string;

    // Cross-tenant Org B attempts on Org A resources
    expect((await app.inject({ method: 'GET', url: `/api/v1/projects/${projectA}/environments`, headers: { authorization: `Bearer ${tokenB}` } })).json().environments).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: `/api/v1/runs/${runIdA}`, headers: { authorization: `Bearer ${tokenB}` } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/v1/runs/${runIdA}/cancel`, headers: { authorization: `Bearer ${tokenB}` } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/runs/${runIdA}/pages`, headers: { authorization: `Bearer ${tokenB}` } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/runs/${runIdA}/results`, headers: { authorization: `Bearer ${tokenB}` } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/runs/${runIdA}/export?format=json`, headers: { authorization: `Bearer ${tokenB}` } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/findings/${findingIdA}`, headers: { authorization: `Bearer ${tokenB}` } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/findings/${findingIdA}/triage`, headers: { authorization: `Bearer ${tokenB}` }, payload: { lifecycle: 'acknowledged' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/v1/findings/retest`, headers: { authorization: `Bearer ${tokenB}` }, payload: { findingIds: [findingIdA] } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/artifacts/${artifactIdA}/download`, headers: { authorization: `Bearer ${tokenB}` } })).statusCode).toBe(404);

    // 6. Password rotation revokes old session
    const rot = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/rotate-password',
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { currentPassword: 'PassB!123', newPassword: 'NewStrongPassB!456' },
    });
    expect(rot.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/projects', headers: { authorization: `Bearer ${tokenB}` } })).statusCode).toBe(401);

    // 7. Phase 4 cross-tenant isolation checks (api_collections, load_test_configs, security_scans, db_connections)
    const apiImportA = await app.inject({
      method: 'POST',
      url: '/api/v1/api-specs/import',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        projectId: projectA,
        environmentId: envA,
        name: 'Tenant A API',
        specFormat: 'openapi',
        rawText: '{"openapi":"3.0.0","info":{"title":"A","version":"1"},"paths":{"/api/health":{"get":{"responses":{"200":{"description":"OK"}}}}}}',
      },
    });
    expect(apiImportA.statusCode).toBe(201);
    const colIdA = apiImportA.json().collection.id as string;

    const viewerAImport = await app.inject({
      method: 'POST',
      url: '/api/v1/api-specs/import',
      headers: { authorization: `Bearer ${tokenViewerA}` },
      payload: {
        projectId: projectA,
        environmentId: envA,
        name: 'Viewer Denied',
        specFormat: 'openapi',
        rawText: '{"openapi":"3.0.0","info":{"title":"V","version":"1"},"paths":{}}',
      },
    });
    expect(viewerAImport.statusCode).toBe(403);

    // Org A's collection must NOT be visible to Org B (note: tokenB rotated above, so test with viewer/new user or check before rotation; let's re-login userB with new password)
    const reloginB = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: `owner-b-${ts}@qaplatform.local`, password: 'NewStrongPassB!456' },
    });
    const newTokenB = reloginB.json().token as string;
    const colsB = await app.inject({
      method: 'GET',
      url: '/api/v1/api-collections',
      headers: { authorization: `Bearer ${newTokenB}` },
    });
    expect(colsB.json().collections.some((c: { id: string }) => c.id === colIdA)).toBe(false);
    expect((await app.inject({ method: 'GET', url: `/api/v1/api-collections/${colIdA}/requests`, headers: { authorization: `Bearer ${newTokenB}` } })).json().requests).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: `/api/v1/api-collections/${colIdA}/export-postman`, headers: { authorization: `Bearer ${newTokenB}` } })).statusCode).toBe(404);

    const ownerHeaders = { authorization: `Bearer ${tokenA}` };
    const foreignHeaders = { authorization: `Bearer ${newTokenB}` };
    const apiRequest = { name: 'Health request fixture', method: 'GET', pathOrUrl: '/api/health', headers: { Accept: 'application/json' } };
    const requestList = `/api/v1/api-collections/${colIdA}/requests`;
    expect((await app.inject({ method: 'POST', url: requestList, headers: foreignHeaders, payload: apiRequest })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: requestList, headers: ownerHeaders, payload: { ...apiRequest, headers: { Authorization: 'Bearer fixture-sentinel' } } })).statusCode).toBe(400);
    const savedRequest = await app.inject({ method: 'POST', url: requestList, headers: ownerHeaders, payload: apiRequest });
    expect(savedRequest.statusCode).toBe(201);
    const requestRoute = `/api/v1/api-requests/${savedRequest.json().request.id}`;
    expect((await app.inject({ method: 'PUT', url: requestRoute, headers: foreignHeaders, payload: apiRequest })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `${requestRoute}/executions`, headers: foreignHeaders })).statusCode).toBe(404);
    const updatedRequest = await app.inject({ method: 'PUT', url: requestRoute, headers: ownerHeaders,
      payload: { ...apiRequest, assertions: [{ type: 'status_equals', target: '', expected: '418' }] } });
    expect(updatedRequest.statusCode).toBe(200);
    const execution = await app.inject({ method: 'POST', url: `${requestRoute}/run`, headers: ownerHeaders });
    expect(execution.statusCode).toBe(200);
    expect(execution.json().execution).toMatchObject({ status: 'failed', status_code: 200 });
    const history = await app.inject({ url: `${requestRoute}/executions`, headers: ownerHeaders });
    expect(history.json().executions).toMatchObject([{ id: execution.json().execution.id, status_code: 200 }]);

    // RO DB validator rejects unsafe PG functions
    const dbConnA = await app.inject({
      method: 'POST',
      url: '/api/v1/db-connections',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { projectId: projectA, name: 'Local RO', dsn: process.env.DATABASE_URL! },
    });
    expect(dbConnA.statusCode).toBe(201);
    const connIdA = dbConnA.json().connection.id as string;
    const badSql = await app.inject({
      method: 'POST',
      url: '/api/v1/db-checks',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { connectionId: connIdA, name: 'Unsafe', sqlQuery: "SELECT pg_read_file('/etc/passwd')", expectedAssertion: { minRows: 0 } },
    });
    expect(badSql.statusCode).toBe(400);

    await app.close();
  });
});

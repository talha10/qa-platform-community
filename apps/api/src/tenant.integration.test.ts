import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, hashPassword, type Pool } from '@qa/db';
import { hasPermission } from '@qa/domain';
import { createApiApp, loadEnvIfNeeded } from './server.js';

describe('@qa/api tenant isolation, local permissions, suspension and edition boundary', () => {
  let appPool: Pool;
  let migrationPool: Pool;
  let evidenceDir: string;

  const ts = Date.now();
  let orgA = '';
  let orgB = '';
  let orgSuspend = '';

  const userIds: string[] = [];
  let ownerAId = '';
  let adminAId = '';
  let qaManagerAId = '';
  let qaEngineerAId = '';
  let devAId = '';
  let viewerAId = '';
  let ownerBId = '';
  let suspendedUserId = '';
  let suspendOrgOwnerId = '';

  let tokenOwnerA = '';
  let tokenAdminA = '';
  let tokenQaManagerA = '';
  let tokenQaEngineerA = '';
  let tokenDevA = '';
  let tokenViewerA = '';
  let tokenOwnerB = '';
  let tokenSuspendedUser = '';
  let tokenSuspendOrgOwner = '';

  let projectB = '';
  let envB = '';
  let runB = '';
  let findingB = '';
  let artifactB = '';

  async function createAndLoginUser(opts: {
    email: string;
    displayName: string;
    orgId: string;
    role: string;
  }): Promise<{ userId: string; token: string }> {
    const res = await migrationPool.query(
      `INSERT INTO users (email, display_name, password_hash)
       VALUES ($1, $2, $3) RETURNING id`,
      [
        opts.email,
        opts.displayName,
        hashPassword('Pass7C!123'),
      ],
    );
    const userId = res.rows[0].id as string;
    userIds.push(userId);

    await migrationPool.query(
      `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)`,
      [opts.orgId, userId, opts.role],
    );

    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: opts.email, password: 'Pass7C!123' },
    });
    await app.close();
    expect(login.statusCode).toBe(200);
    return { userId, token: login.json().token as string };
  }

  beforeAll(async () => {
    await loadEnvIfNeeded();
    appPool = createPool(process.env.DATABASE_URL);
    migrationPool = createPool(process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL);
    evidenceDir = await mkdtemp(join(tmpdir(), 'qa-tenant-sa-'));

    const oA = await migrationPool.query(
      `INSERT INTO organizations (name, slug) VALUES ('Tenant A 7C', $1) RETURNING id`,
      [`tenant-a-7c-${ts}`],
    );
    orgA = oA.rows[0].id as string;

    const oB = await migrationPool.query(
      `INSERT INTO organizations (name, slug) VALUES ('Tenant B 7C', $1) RETURNING id`,
      [`tenant-b-7c-${ts}`],
    );
    orgB = oB.rows[0].id as string;

    const oS = await migrationPool.query(
      `INSERT INTO organizations (name, slug) VALUES ('Tenant Suspend 7C', $1) RETURNING id`,
      [`tenant-suspend-7c-${ts}`],
    );
    orgSuspend = oS.rows[0].id as string;

    const ownerA = await createAndLoginUser({
      email: `owner-a-7c-${ts}@qaplatform.local`,
      displayName: 'Owner A',
      orgId: orgA,
      role: 'org_owner',
    });
    ownerAId = ownerA.userId;
    tokenOwnerA = ownerA.token;

    const adminA = await createAndLoginUser({
      email: `admin-a-7c-${ts}@qaplatform.local`,
      displayName: 'Admin A',
      orgId: orgA,
      role: 'org_admin',
    });
    adminAId = adminA.userId;
    tokenAdminA = adminA.token;

    const qaMgrA = await createAndLoginUser({
      email: `qamgr-a-7c-${ts}@qaplatform.local`,
      displayName: 'QA Manager A',
      orgId: orgA,
      role: 'qa_manager',
    });
    qaManagerAId = qaMgrA.userId;
    tokenQaManagerA = qaMgrA.token;

    const qaEngA = await createAndLoginUser({
      email: `qaeng-a-7c-${ts}@qaplatform.local`,
      displayName: 'QA Engineer A',
      orgId: orgA,
      role: 'qa_engineer',
    });
    qaEngineerAId = qaEngA.userId;
    tokenQaEngineerA = qaEngA.token;

    const devA = await createAndLoginUser({
      email: `dev-a-7c-${ts}@qaplatform.local`,
      displayName: 'Developer A',
      orgId: orgA,
      role: 'developer',
    });
    devAId = devA.userId;
    tokenDevA = devA.token;

    const viewerA = await createAndLoginUser({
      email: `viewer-a-7c-${ts}@qaplatform.local`,
      displayName: 'Viewer A',
      orgId: orgA,
      role: 'viewer',
    });
    viewerAId = viewerA.userId;
    tokenViewerA = viewerA.token;

    const ownerB = await createAndLoginUser({
      email: `owner-b-7c-${ts}@qaplatform.local`,
      displayName: 'Owner B',
      orgId: orgB,
      role: 'org_owner',
    });
    ownerBId = ownerB.userId;
    tokenOwnerB = ownerB.token;

    const suspUser = await createAndLoginUser({
      email: `suspended-a-7c-${ts}@qaplatform.local`,
      displayName: 'Suspended User A',
      orgId: orgA,
      role: 'org_owner',
    });
    suspendedUserId = suspUser.userId;
    tokenSuspendedUser = suspUser.token;

    const suspOrgOwner = await createAndLoginUser({
      email: `owner-susp-7c-${ts}@qaplatform.local`,
      displayName: 'Suspended Org Owner',
      orgId: orgSuspend,
      role: 'org_owner',
    });
    suspendOrgOwnerId = suspOrgOwner.userId;
    tokenSuspendOrgOwner = suspOrgOwner.token;

    // Seed Tenant B project, environment, run_plan, run, finding, artifact
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();

    const projBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${tokenOwnerB}` },
      payload: {
        name: 'Tenant B Secret Project',
        type: 'web_app',
        baseUrl: 'http://127.0.0.1:13100',
        allowPrivateNetwork: true,
      },
    });
    expect(projBRes.statusCode).toBe(201);
    projectB = projBRes.json().project.id as string;
    envB = projBRes.json().environment.id as string;
    await app.close();

    const authzRes = await migrationPool.query(
      `SELECT id FROM target_authorizations WHERE environment_id = $1 LIMIT 1`,
      [envB],
    );
    const targetAuthzId = authzRes.rows[0].id as string;

    const rpRes = await migrationPool.query(
      `INSERT INTO run_plans (org_id, project_id, environment_id, initiated_by, target_authorization_id, profile_name, scope, modules, browser_profiles, config_hash)
       VALUES ($1, $2, $3, $4, $5, 'standard', '{}'::jsonb, '["functional"]'::jsonb, '["chromium"]'::jsonb, $6)
       RETURNING id`,
      [orgB, projectB, envB, ownerBId, targetAuthzId, `hash-b-${ts}`],
    );
    const runPlanB = rpRes.rows[0].id as string;

    const runRes = await migrationPool.query(
      `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, status)
       VALUES ($1, $2, $3, $4, 'completed')
       RETURNING id`,
      [orgB, projectB, envB, runPlanB],
    );
    runB = runRes.rows[0].id as string;

    const findRes = await migrationPool.query(
      `INSERT INTO findings (org_id, project_id, environment_id, fingerprint, rule_id, category, severity, confidence, lifecycle, title, description, remediation, tool_reference, first_seen_run_id, last_seen_run_id)
       VALUES ($1, $2, $3, $4, 'rule-7c', 'functional', 'high', 0.9, 'verified_open', 'Tenant B Private Finding', 'Desc', 'Fix', 'playwright', $5, $5)
       RETURNING id`,
      [orgB, projectB, envB, `fp-b-${ts}`, runB],
    );
    findingB = findRes.rows[0].id as string;

    const artRes = await migrationPool.query(
      `INSERT INTO artifacts (org_id, run_id, kind, mime_type, object_key, byte_size, sha256)
       VALUES ($1, $2, 'log', 'text/plain', $3, 12, '0000000000000000000000000000000000000000000000000000000000000000')
       RETURNING id`,
      [orgB, runB, `tenant-b/${ts}/log.txt`],
    );
    artifactB = artRes.rows[0].id as string;
  });

  afterAll(async () => {
    await migrationPool
      .query('DELETE FROM organizations WHERE id = ANY($1)', [[orgA, orgB, orgSuspend]])
      .catch(() => undefined);
    await migrationPool.query('DELETE FROM users WHERE id = ANY($1)', [userIds]).catch(() => undefined);
    await appPool.end();
    await migrationPool.end();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  it('enforces permission boundaries for all six tenant roles', async () => {
    expect(hasPermission('org_owner', 'org:manage_members')).toBe(true);
    expect(hasPermission('org_admin', 'org:manage_members')).toBe(true);
    expect(hasPermission('qa_manager', 'target_authz:write')).toBe(true);
    expect(hasPermission('qa_manager', 'org:manage_members')).toBe(false);
    expect(hasPermission('qa_engineer', 'run:start')).toBe(true);
    expect(hasPermission('qa_engineer', 'target_authz:write')).toBe(false);
    expect(hasPermission('developer', 'finding:triage')).toBe(true);
    expect(hasPermission('developer', 'run:start')).toBe(false);
    expect(hasPermission('viewer', 'project:read')).toBe(true);
    expect(hasPermission('viewer', 'finding:triage')).toBe(false);

    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();

    // 3. org_owner & org_admin: allowed org:manage_members (invitations)
    for (const [label, tok] of [
      ['owner', tokenOwnerA],
      ['admin', tokenAdminA],
    ] as const) {
      const inv = await app.inject({
        method: 'POST',
        url: '/api/v1/tenant/invitations',
        headers: { authorization: `Bearer ${tok}` },
        payload: { email: `inv-${label}-${ts}@qaplatform.local`, role: 'viewer' },
      });
      expect(inv.statusCode).toBe(201);
    }

    // 4. qa_manager & qa_engineer: denied org:manage_members, allowed project:write
    for (const [label, tok] of [
      ['qamgr', tokenQaManagerA],
      ['qaeng', tokenQaEngineerA],
    ] as const) {
      const invDenied = await app.inject({
        method: 'POST',
        url: '/api/v1/tenant/invitations',
        headers: { authorization: `Bearer ${tok}` },
        payload: { email: `denied-${label}-${ts}@qaplatform.local`, role: 'viewer' },
      });
      expect(invDenied.statusCode).toBe(403);

      const projOk = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: { authorization: `Bearer ${tok}` },
        payload: { name: `Proj ${label}`, type: 'web_app', baseUrl: 'http://127.0.0.1:13100' },
      });
      expect(projOk.statusCode).toBe(201);
    }

    // 5. developer: denied project:write & run:start, allowed finding read
    const devProjDenied = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${tokenDevA}` },
      payload: { name: 'Dev Fail', baseUrl: 'http://127.0.0.1:13100' },
    });
    expect(devProjDenied.statusCode).toBe(403);

    const devFindings = await app.inject({
      method: 'GET',
      url: '/api/v1/findings',
      headers: { authorization: `Bearer ${tokenDevA}` },
    });
    expect(devFindings.statusCode).toBe(200);

    // 6. viewer: denied project:write, run:start, finding:triage; allowed project:read
    const viewerProjDenied = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${tokenViewerA}` },
      payload: { name: 'Viewer Fail', baseUrl: 'http://127.0.0.1:13100' },
    });
    expect(viewerProjDenied.statusCode).toBe(403);

    const viewerTriageDenied = await app.inject({
      method: 'PATCH',
      url: `/api/v1/findings/${findingB}/triage`,
      headers: { authorization: `Bearer ${tokenViewerA}` },
      payload: { lifecycle: 'confirmed' },
    });
    expect(viewerTriageDenied.statusCode).toBe(403);

    const viewerRead = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${tokenViewerA}` },
    });
    expect(viewerRead.statusCode).toBe(200);

    await app.close();
  });

  it('pages equal-time findings once per identity and keeps every page tenant scoped', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();
    try {
      await migrationPool.query(
        `INSERT INTO findings (org_id, project_id, environment_id, fingerprint, rule_id, category, severity,
            confidence, lifecycle, title, description, remediation, tool_reference, first_seen_run_id, last_seen_run_id)
         SELECT $1, $2, $3, 'paging-' || i, 'shared-rule', 'functional', 'high', 0.9, 'verified_open',
            'Pagination fixture', 'Description', 'Fix', 'playwright', $4, $4 FROM generate_series(1, 201) AS i`,
        [orgB, projectB, envB, runB],
      );
      const read = (token: string, offset: number) => app.inject({
        method: 'GET', url: `/api/v1/findings?projectId=${projectB}&offset=${offset}`,
        headers: { authorization: `Bearer ${token}` },
      });
      const first = await read(tokenOwnerB, 0);
      const last = await read(tokenOwnerB, 200);
      expect(first.statusCode).toBe(200);
      expect(last.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ workspace: orgB + ':' + ownerBId, hasMore: true });
      expect(first.json().findings).toHaveLength(200);
      expect(last.json().hasMore).toBe(false);
      const rows = [...first.json().findings, ...last.json().findings];
      expect(new Set(rows.map((f) => f.id)).size).toBe(202);
      expect(rows).toHaveLength(202);
      for (const offset of [0, 200]) {
        const denied = await read(tokenOwnerA, offset);
        expect(denied.statusCode).toBe(200);
        expect(denied.json()).toEqual({ workspace: orgA + ':' + ownerAId, hasMore: false, findings: [] });
      }
      expect((await read(tokenOwnerB, -1)).statusCode).toBe(400);
    } finally {
      await migrationPool.query("DELETE FROM findings WHERE org_id = $1 AND project_id = $2 AND rule_id = 'shared-rule'", [orgB, projectB]);
      await app.close();
    }
  });

  it('isolates Tenant A from Tenant B projects, runs, findings, artifacts and usage', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();

    // Tenant A cannot see Tenant B's project in list
    const listProjectsA = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${tokenOwnerA}` },
    });
    expect(listProjectsA.statusCode).toBe(200);
    expect(listProjectsA.json().projects.some((p: { id: string }) => p.id === projectB)).toBe(false);

    // Tenant A cannot read Tenant B's project environments (RLS returns empty)
    const envsBFromA = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectB}/environments`,
      headers: { authorization: `Bearer ${tokenOwnerA}` },
    });
    expect(envsBFromA.statusCode).toBe(200);
    expect(envsBFromA.json().environments).toEqual([]);

    // Tenant A cannot start a run against Tenant B's project/environment
    const crossRun = await app.inject({
      method: 'POST',
      url: '/api/v1/runs',
      headers: { authorization: `Bearer ${tokenOwnerA}` },
      payload: {
        projectId: projectB,
        environmentId: envB,
        scope: { seeds: ['http://127.0.0.1:13100'] },
        modules: ['functional'],
      },
    });
    expect([400, 403, 404]).toContain(crossRun.statusCode);

    // Tenant A cannot read Tenant B's run, finding, or artifact
    const runBFromA = await app.inject({
      method: 'GET',
      url: `/api/v1/runs/${runB}`,
      headers: { authorization: `Bearer ${tokenOwnerA}` },
    });
    expect(runBFromA.statusCode).toBe(404);

    const findingBFromA = await app.inject({
      method: 'GET',
      url: `/api/v1/findings/${findingB}`,
      headers: { authorization: `Bearer ${tokenOwnerA}` },
    });
    expect(findingBFromA.statusCode).toBe(404);

    const artBFromA = await app.inject({
      method: 'GET',
      url: `/api/v1/artifacts/${artifactB}/download`,
      headers: { authorization: `Bearer ${tokenOwnerA}` },
    });
    expect(artBFromA.statusCode).toBe(404);

    await migrationPool.query(
      "INSERT INTO usage_counters (org_id, period_key, resource_key, used_amount) VALUES ($1,'2026-01','pagesPerMonth',17)", [orgB],
    );
    const client = await appPool.connect();
    try {
      await client.query('BEGIN');
      for (const [orgId, expected] of [[orgA, 0], [orgB, 1]] as const) {
        await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
        const rows = await client.query('SELECT * FROM usage_counters WHERE org_id = $1', [orgB]);
        expect(rows.rowCount).toBe(expected);
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    await app.close();
  });

  it('blocks suspended users and suspended tenants with 401/403 and prevents starting new runs', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    await app.ready();

    const suspendUser = await migrationPool.query('UPDATE users SET is_suspended = true WHERE id = $1', [suspendedUserId]);
    expect(suspendUser.rowCount).toBe(1);

    // Suspended user login rejected with 403
    const loginSusp = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: `suspended-a-7c-${ts}@qaplatform.local`, password: 'Pass7C!123' },
    });
    expect(loginSusp.statusCode).toBe(403);

    // Suspended user existing session rejected with 401
    const suspProjects = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${tokenSuspendedUser}` },
    });
    expect(suspProjects.statusCode).toBe(401);

    const suspRun = await app.inject({
      method: 'POST',
      url: '/api/v1/runs',
      headers: { authorization: `Bearer ${tokenSuspendedUser}` },
      payload: { projectId: projectB, environmentId: envB },
    });
    expect(suspRun.statusCode).toBe(401);

    const suspendTenant = await migrationPool.query('UPDATE organizations SET is_suspended = true WHERE id = $1', [orgSuspend]);
    expect(suspendTenant.rowCount).toBe(1);

    // Suspended tenant owner existing session rejected with 401 and cannot start new runs
    const tenantSuspProjects = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${tokenSuspendOrgOwner}` },
    });
    expect(tenantSuspProjects.statusCode).toBe(401);

    const tenantSuspRun = await app.inject({
      method: 'POST',
      url: '/api/v1/runs',
      headers: { authorization: `Bearer ${tokenSuspendOrgOwner}` },
      payload: { projectId: projectB, environmentId: envB },
    });
    expect(tenantSuspRun.statusCode).toBe(401);

    await app.close();
  });

  it('uses tenant-authorized metrics and reports actual worker states', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    const url = '/api/v1/metrics/prometheus';
    const read = (token: string) => app.inject({ url, headers: { authorization: `Bearer ${token}` } });
    try {
      expect((await app.inject({ url })).statusCode).toBe(401);
      expect((await read(tokenViewerA)).statusCode).toBe(403);
      await migrationPool.query(
        `INSERT INTO jobs (org_id, run_id, job_kind, state, idempotency_key)
         VALUES ($1, $2, 'discover', 'pending', 'one'), ($1, $2, 'discover', 'executing', 'two')`, [orgB, runB],
      );
      const own = await read(tokenOwnerB);
      const other = await read(tokenOwnerA);
      expect(own.statusCode).toBe(200);
      expect(own.headers['cache-control']).toBe('private, no-store');
      expect(other.statusCode).toBe(200);
      for (const status of ['pending', 'executing']) {
        expect(own.body).toContain(`qa_jobs_total{status="${status}"} 1`);
        expect(other.body).toContain(`qa_jobs_total{status="${status}"} 0`);
      }
      expect(own.body).toContain('qa_jobs_total{status="leased"} 0');
    } finally { await app.close(); }
  });

  it('omits reserved routes, privileged identity fields and storage', async () => {
    const { app } = createApiApp({ pool: appPool, evidenceDir });
    const headers = { authorization: `Bearer ${tokenOwnerA}` };
    try {
      const identity = await app.inject({ url: '/api/v1/auth/me', headers });
      expect(identity.statusCode).toBe(200);
      expect(identity.json().auth.role).toBe('org_owner');
      for (const flag of ['isPlatformOperator', 'isPlatformSuperadmin']) {
        expect(identity.json().auth).not.toHaveProperty(flag);
      }
      const absent = {
        GET: ['superadmin/overview', 'superadmin/tenants', 'superadmin/users', 'superadmin/plans',
          'superadmin/executions', 'tenant/quotas', 'mobile/capabilities', 'mobile/apps', 'providers',
          'webhooks', 'ai-eval/datasets', 'ai-eval/runs', 'ai-eval/compare', 'plugins', 'mcp/connections', 'integrations'],
        POST: ['runners/enroll', 'tenant/support-access', 'mobile/apps', 'mobile/devices', 'mobile/explorer',
          'providers', 'webhooks', 'ai-eval/datasets', 'plugins/install', 'mcp/connections', 'integrations',
          `webhooks/${projectB}/deliver`, `providers/${projectB}/test`, `ai-eval/datasets/${projectB}/run`],
        PATCH: [`superadmin/tenants/${orgB}`, `superadmin/users/${ownerBId}`, 'superadmin/flags/feature', `superadmin/runners/${projectB}`],
        PUT: ['superadmin/plans/test'],
      };
      for (const method of ['GET', 'POST', 'PATCH', 'PUT'] as const) {
        for (const path of absent[method]) {
          const response = await app.inject({ method, url: '/api/v1/' + path, headers });
          expect(response.statusCode, path).toBe(404);
          expect(response.json().message, path).toContain('not found');
        }
      }
      const tables = await migrationPool.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1)",
        [['plan_definitions', 'tenant_quotas', 'quota_reservations', 'support_access_grants', 'global_feature_flags',
          'feature_flags', 'backup_records', 'provider_connections', 'ai_usage_ledger', 'mobile_apps', 'mobile_test_runs',
          'mobile_devices', 'device_leases', 'webhook_triggers', 'webhook_deliveries', 'ai_eval_datasets', 'ai_eval_runs',
          'plugin_manifests', 'mcp_connections', 'integration_connections']],
      );
      expect(tables.rows).toEqual([]);
      const columns = await migrationPool.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public'
         AND table_name IN ('users','organizations') AND column_name IN ('is_platform_operator','is_platform_superadmin','plan_tier','feature_flags')`,
      );
      expect(columns.rows).toEqual([]);
    } finally { await app.close(); }
  });
});

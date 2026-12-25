import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import { z } from 'zod';
import { getLatestDiscoveryInventory } from './inventory-selection.js';
import { localDependencyProbe } from './local-dependencies.js';
import { loadExactFunctionalSession, registerReadOnlyAuthProfiles } from './read-only-auth-profiles.js';
import {
  ApiAssertionSchema,
  BrowserProfileSchema,
  AUTH_SESSION_ENGINES,
  READ_ONLY_AUTH_CAPABILITY,
  EngineIdSchema,
  EnvironmentKindSchema,
  FindingLifecycleSchema,
  HttpMethodSchema,
  MetricRecordSchema,
  ProjectTypeSchema,
  RoleSchema,
  RunScopeSchema,
  ScheduleKindSchema,
  ScheduleStateSchema,
  ScheduleTargetKindSchema,
  SecurityProfileSchema,
  TestAssertionSchema,
  TestStepSchema,
} from '@qa/contracts';
import {
  executeApiRequest,
  executeReadOnlyDbCheck,
  exportPostmanCollection,
  parseOpenApiSpec,
  parsePostmanCollection,
  validateReadOnlySql,
} from '@qa/api-testing';
import {
  detectK6Available,
  detectSecurityTools,
  ENGINE_REGISTRY,
  auditEngineCapabilities,
  runPassiveSecurityBaseline,
} from '@qa/engines';
import {
  decryptSecret,
  encryptSecret,
  executeFunctionalCase,
  generatePlaywrightSpec,
  planDeterministicCases,
  proposeLocatorHeal,
  runBoundedExplorer,
} from '@qa/agent-runtime';
import {
  createPool,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  verifyPassword,
  withTenantTx,
  type Pool,
  type PoolClient,
} from '@qa/db';
import { isApprovedSessionPage, isDestructiveUrl, validateTargetUrl } from '@qa/discovery';
import {
  buildExtendedCapabilityRegistry,
  canTransitionFinding,
  compareRunFindings,
  generateRegressionCaseFromFinding,
  LOCAL_RESOURCE_LIMITS,
  hasPermission,
  type Permission,
} from '@qa/domain';
import { handleMcpJsonRpc } from '@qa/plugins-mcp';
import { computeNextRunAt } from '@qa/orchestrator';
import { LocalEvidenceStore, redactHeaders, redactText, redactUrl } from '@qa/evidence';
import {
  checkAuditPreflight,
  chargeAuditAdmission,
  createAuditTickets,
  CreateAuditSchema,
  LaunchAuditSchema,
  listAuditRunners,
  listReadyAuditRunners,
  lockAuditAdmission,
  supportsAuditEngine,
} from './run-preflight.js';
import {
  assembleAuditMeasurements,
  reportExecutionOutcome,
  exportAiCodingAgentReport,
  exportRunCsv,
  exportRunHtml,
  exportRunJson,
  exportRunMarkdown,
  exportSecuritySarif,
  reportDevice,
  type AuditArtifactRecord,
  type AuditResultRecord,
  type RunReportData,
  type RunReportRecord,
} from '@qa/reporting';

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface AuthContext {
  userId: string;
  email: string;
  displayName: string;
  orgId: string;
  orgName: string;
  role: z.infer<typeof RoleSchema>;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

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

export function createApiApp(opts?: {
  pool?: Pool;
  evidenceDir?: string;
}): { app: FastifyInstance; pool: Pool; evidenceStore: LocalEvidenceStore } {
  const pool = opts?.pool ?? createPool(process.env.DATABASE_URL);
  const evidenceDir = opts?.evidenceDir ?? resolve(__dirname, '../../../', process.env.EVIDENCE_DIR ?? '.data/evidence');
  const evidenceStore = new LocalEvidenceStore(evidenceDir);
  const allowedLocalOrigins = (process.env.ALLOWED_LOCAL_ORIGINS ?? 'http://127.0.0.1:13100,http://localhost:13100')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const app = Fastify({ logger: false });

  app.register(cookie);
  app.register(cors, {
    origin: ['http://127.0.0.1:13300', 'http://localhost:13300'],
    credentials: true,
  });

  async function requireAuth(req: FastifyRequest, permission?: Permission): Promise<AuthContext> {
    const cookieToken = req.cookies?.qa_ce_session;
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const rawToken = bearer ?? cookieToken;
    if (!rawToken) {
      throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
    }

    const tokenHash = hashToken(rawToken);
    const res = await pool.query(
      `SELECT u.id AS user_id, u.email, u.display_name,
              m.org_id, o.name AS org_name, m.role
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN memberships m ON m.user_id = u.id
       JOIN organizations o ON o.id = m.org_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > NOW()
         AND u.is_suspended = FALSE
         AND o.is_suspended = FALSE
       ORDER BY m.created_at ASC
       LIMIT 1`,
      [tokenHash],
    );

    const row = res.rows[0];
    if (!row) {
      throw Object.assign(new Error('Invalid or expired session'), { statusCode: 401 });
    }

    const ctx: AuthContext = {
      userId: row.user_id as string,
      email: row.email as string,
      displayName: row.display_name as string,
      orgId: row.org_id as string,
      orgName: row.org_name as string,
      role: RoleSchema.parse(row.role),
    };

    if (permission && !hasPermission(ctx.role, permission)) {
      throw Object.assign(new Error(`Insufficient role permission (${permission})`), { statusCode: 403 });
    }

    req.auth = ctx;
    return ctx;
  }

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) {
      return reply.status(400).send({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) console.error('[api error]', err);
    const msg = err instanceof Error ? err.message : 'Error';
    const message = status >= 500 ? 'Internal server error' : msg;
    return reply.status(status).send({ error: message });
  });

  const apiBuild = {
    sha256: createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex'),
    modifiedAt: statSync(fileURLToPath(import.meta.url)).mtime.toISOString(),
  };
  app.get('/health', async (_req, reply) => {
    const timestamp = new Date().toISOString();
    try {
      await pool.query('SELECT 1');
      return { ok: true, service: 'qa-api', database: 'reachable', build: apiBuild, timestamp };
    } catch {
      return reply.code(503).send({ ok: false, service: 'qa-api', database: 'unavailable', build: apiBuild, timestamp });
    }
  });

  // --- Auth ---
  registerReadOnlyAuthProfiles(app, pool, requireAuth, allowedLocalOrigins);
  app.post('/api/v1/auth/login', async (req, reply) => {
    const body = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const uRes = await pool.query(
      'SELECT id, email, display_name, password_hash, is_suspended FROM users WHERE email = $1',
      [body.email.toLowerCase().trim()],
    );
    const user = uRes.rows[0];
    if (!user || !verifyPassword(body.password, user.password_hash as string)) {
      return reply.status(401).send({ error: 'Invalid email or password' });
    }
    if (user.is_suspended) {
      return reply.status(403).send({ error: 'Account is suspended' });
    }

    const token = generateOpaqueToken(32);
    const tokenHash = hashToken(token);
    await pool.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + interval '7 days')`,
      [user.id, tokenHash],
    );

    reply.setCookie('qa_ce_session', token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 3600,
    });
    return { user: { id: user.id, email: user.email, displayName: user.display_name }, token };
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const raw = req.cookies?.qa_ce_session;
    if (raw) {
      await pool.query('UPDATE sessions SET revoked_at = NOW() WHERE token_hash = $1', [hashToken(raw)]);
    }
    reply.clearCookie('qa_ce_session', { path: '/' });
    return { ok: true };
  });

  app.get('/api/v1/auth/me', async (req) => {
    const auth = await requireAuth(req);
    return { auth };
  });

  app.post('/api/v1/auth/rotate-password', async (req, reply) => {
    const auth = await requireAuth(req);
    const body = z
      .object({
        currentPassword: z.string().min(1),
        newPassword: z.string().min(12).max(128),
      })
      .parse(req.body);

    const uRes = await pool.query('SELECT password_hash FROM users WHERE id = $1', [auth.userId]);
    const row = uRes.rows[0];
    if (!row || !verifyPassword(body.currentPassword, row.password_hash as string)) {
      return reply.status(401).send({ error: 'Current password is incorrect' });
    }

    await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [
      auth.userId,
      hashPassword(body.newPassword),
    ]);
    // Revoke all existing sessions for this user so rotated credentials take effect everywhere
    await pool.query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [
      auth.userId,
    ]);
    reply.clearCookie('qa_ce_session', { path: '/' });
    return { ok: true };
  });

  // --- Projects & Environments ---
  app.get('/api/v1/projects', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `SELECT p.*,
                (SELECT count(*)::int FROM runs r WHERE r.project_id = p.id) AS run_count,
                (SELECT count(*)::int FROM findings f WHERE f.project_id = p.id AND f.lifecycle IN ('verified_open','reopened','candidate')) AS open_findings
         FROM projects p
         ORDER BY p.created_at DESC`,
      );
      return { projects: res.rows };
    });
  });

  app.post('/api/v1/projects', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const key = z.string().uuid().optional().parse(req.headers['idempotency-key']);
    const body = z
      .object({
        name: z.string().min(2).max(120),
        type: ProjectTypeSchema.default('web_app'),
        description: z.string().max(1000).default(''),
        tags: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
        environmentName: z.string().min(1).max(60).default('local'),
        environmentKind: EnvironmentKindSchema.default('local'),
        baseUrl: z.string().url(),
        allowPrivateNetwork: z.boolean().default(false),
      })
      .parse(req.body);

    const parsedUrl = new URL(body.baseUrl);
    const origin = parsedUrl.origin;
    if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
      return reply.code(400).send({ error: 'Use an HTTP or HTTPS project URL without credentials.' });
    }
    const fingerprint = key ? createHash('sha256').update(JSON.stringify(body)).digest('hex') : null;

    const created = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      if (key) {
        await c.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [`project-create:${auth.orgId}`, `${auth.userId}:${key}`]);
        const { rows: [receipt] } = await c.query<{ resource_id: string; environment_id: string; authorization_id: string; fingerprint: string }>(
          `SELECT resource_id, metadata->>'environmentId' AS environment_id, metadata->>'authorizationId' AS authorization_id,
                  metadata->>'fingerprint' AS fingerprint FROM audit_events
           WHERE org_id = $1 AND actor_id = $2 AND action = 'project.created' AND metadata->>'idempotencyKey' = $3 LIMIT 1`,
          [auth.orgId, auth.userId, key],
        );
        if (receipt) {
          if (receipt.fingerprint !== fingerprint) return null;
          const { rows: [existing] } = await c.query(`SELECT to_jsonb(p) AS project, to_jsonb(e) AS environment, to_jsonb(t) AS "targetAuthorization"
            FROM projects p JOIN environments e ON e.project_id = p.id AND e.org_id = p.org_id
            JOIN target_authorizations t ON t.environment_id = e.id AND t.project_id = p.id AND t.org_id = p.org_id
            WHERE p.org_id = $1 AND p.id = $2 AND e.id = $3 AND t.id = $4`,
          [auth.orgId, receipt.resource_id, receipt.environment_id, receipt.authorization_id]);
          return existing ? { status: 200 as const, data: existing } : null;
        }
      }
      const pRes = await c.query(
        `INSERT INTO projects (org_id, name, type, description, created_by, tags)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING *`,
        [auth.orgId, body.name, body.type, body.description, auth.userId, JSON.stringify([...new Set(body.tags)])],
      );
      const project = pRes.rows[0];

      const eRes = await c.query(
        `INSERT INTO environments (org_id, project_id, name, kind, base_url)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [auth.orgId, project.id, body.environmentName, body.environmentKind, body.baseUrl],
      );
      const env = eRes.rows[0];

      const aRes = await c.query(
        `INSERT INTO target_authorizations
         (org_id, project_id, environment_id, allowed_origins, allowed_paths, allow_private_network, approved_by, notes)
         VALUES ($1, $2, $3, $4::jsonb, '["/"]'::jsonb, $5, $6, 'Created with project') RETURNING *`,
        [auth.orgId, project.id, env.id, JSON.stringify([origin]), body.allowPrivateNetwork, auth.userId],
      );
      const targetAuthorization = aRes.rows[0];
      if (key) await c.query(`INSERT INTO audit_events (org_id, actor_id, action, resource_type, resource_id, metadata)
        VALUES ($1, $2, 'project.created', 'project', $3, $4::jsonb)`, [auth.orgId, auth.userId, project.id,
        JSON.stringify({ idempotencyKey: key, fingerprint, environmentId: env.id, authorizationId: targetAuthorization.id })]);
      return { status: 201 as const, data: { project, environment: env, targetAuthorization } };
    });

    return created ? reply.status(created.status).send(created.data)
      : reply.status(409).send({ error: 'This request key is already bound to another project configuration.' });
  });

  app.get('/api/v1/projects/:projectId/environments', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    const { projectId } = z.object({ projectId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const envs = await c.query('SELECT * FROM environments WHERE project_id = $1 ORDER BY created_at ASC', [projectId]);
      const authzs = await c.query('SELECT * FROM target_authorizations WHERE project_id = $1', [projectId]);
      return { environments: envs.rows, authorizations: authzs.rows };
    });
  });

  app.get('/api/v1/projects/:projectId/environments/:environmentId/inventories/latest', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const params = z.object({ projectId: z.string().uuid(), environmentId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const environment = await c.query(
        'SELECT 1 FROM environments WHERE org_id = $1 AND project_id = $2 AND id = $3',
        [auth.orgId, params.projectId, params.environmentId],
      );
      if (!environment.rowCount) return reply.code(404).send({ error: 'Environment not found' });
      return { inventory: await getLatestDiscoveryInventory(c, { orgId: auth.orgId, ...params }) };
    });
  });

  // --- Run Preflight & Creation ---
  const auditTickets = createAuditTickets();

  app.post('/api/v1/runs/preflight', async (req) => {
    const auth = await requireAuth(req, 'run:start');
    const body = CreateAuditSchema.parse(req.body);

    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const readiness = await checkAuditPreflight(c, auth, body, allowedLocalOrigins);
      return {
        valid: readiness.valid,
        issues: readiness.issues,
        invalidSeeds: readiness.invalidSeeds,
        configFingerprint: readiness.configFingerprint,
        maxPages: readiness.maxPages,
        resourceChecks: readiness.resourceChecks,
        estimatedMaxPageChecks: readiness.estimatedMaxPageChecks,
        privateNetworkWarning: readiness.privateNetworkWarning,
        ...(readiness.valid ? auditTickets.issue(auth, readiness.configFingerprint, readiness.policyFingerprint) : {}),
      };
    });
  });

  app.post('/api/v1/runs', async (req, reply) => {
    const auth = await requireAuth(req, 'run:start');
    const { preflightToken, ...body } = LaunchAuditSchema.parse(req.body);
    const ticket = preflightToken ? auditTickets.verify(preflightToken, auth, body) : null;
    if (!ticket) {
      return reply.code(400).send({ error: 'A successful preflight for the current configuration is required.' });
    }

    const created = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      await lockAuditAdmission(c, auth.orgId);
      const existing = await c.query(
        `SELECT r.* FROM runs r JOIN run_plans rp ON rp.id = r.run_plan_id
         WHERE r.id = $1 AND r.org_id = $2 AND rp.initiated_by = $3`,
        [ticket.runId, auth.orgId, auth.userId],
      );
      if (existing.rows[0]) return { run: existing.rows[0], replayed: true };

      if (ticket.expiresAt <= Date.now()) {
        throw Object.assign(new Error('Preflight expired. Recheck the configuration before starting the audit.'), { statusCode: 409 });
      }
      const readiness = await checkAuditPreflight(c, auth, body, allowedLocalOrigins);
      const authz = readiness.authorization;
      if (!readiness.valid || !authz || readiness.policyFingerprint !== ticket.policyFingerprint) {
        const reason = readiness.issues[0]?.message ?? readiness.invalidSeeds[0]?.reason ?? 'Target authorization changed.';
        throw Object.assign(new Error(`Run preflight again. ${reason}`), { statusCode: 409 });
      }

      const rpRes = await c.query(
        `INSERT INTO run_plans
         (org_id, project_id, environment_id, initiated_by, target_authorization_id, profile_name, scope, modules, browser_profiles, allow_private_targets, config_hash, credentials_ref_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11, $12)
         RETURNING id`,
        [
          auth.orgId,
          body.projectId,
          body.environmentId,
          auth.userId,
          authz.id,
          body.profileName,
          JSON.stringify(body.scope),
          JSON.stringify(body.modules),
          JSON.stringify(body.browserProfiles),
          authz.allow_private_network,
          readiness.configFingerprint,
          readiness.authProfile?.id ?? null,
        ],
      );
      const runPlanId = rpRes.rows[0].id as string;

      const invRes = await c.query(
        `INSERT INTO inventories (org_id, project_id, environment_id) VALUES ($1, $2, $3) RETURNING id`,
        [auth.orgId, body.projectId, body.environmentId],
      );
      const inventoryId = invRes.rows[0].id as string;

      const runRes = await c.query(
        `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, inventory_id, status, id)
         VALUES ($1, $2, $3, $4, $5, 'queued', $6) RETURNING *`,
        [auth.orgId, body.projectId, body.environmentId, runPlanId, inventoryId, ticket.runId],
      );
      const run = runRes.rows[0];

      await c.query(
        `INSERT INTO jobs (org_id, run_id, job_kind, required_capabilities, input_payload, idempotency_key)
         VALUES ($1, $2, 'discover', $3::jsonb, $4::jsonb, $5)`,
        [auth.orgId, run.id,
          JSON.stringify(readiness.authProfile ? ['playwright_chromium', READ_ONLY_AUTH_CAPABILITY] : ['playwright_chromium']),
          JSON.stringify({ runPlanId, inventoryId }), `discover:${run.id}`],
      );

      await chargeAuditAdmission(c, auth.orgId, readiness.period, readiness.maxPages);
      return { run, replayed: false };
    });

    return reply.status(created.replayed ? 200 : 201).send(created);
  });

  app.get('/api/v1/runs', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    const filters = z.object({
      query: z.string().trim().max(200).default(''),
      status: z.enum(['draft', 'queued', 'discovering', 'running', 'verifying', 'completed', 'partial', 'failed', 'cancelled']).optional(),
      projectId: z.string().uuid().optional(),
      engine: EngineIdSchema.optional(),
      since: z.string().datetime().optional(),
      order: z.enum(['newest', 'oldest']).default('newest'),
      limit: z.coerce.number().int().min(1).max(100).default(100),
      offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
    }).parse(req.query);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `SELECT r.*, p.name AS project_name, e.name AS environment_name, e.base_url, rp.profile_name,
                rp.scope->>'mode' AS scope_mode, COALESCE(rp.scope->'seeds'->>0, e.base_url) AS target_url
         FROM runs r
         JOIN projects p ON p.id = r.project_id
         JOIN environments e ON e.id = r.environment_id
         JOIN run_plans rp ON rp.id = r.run_plan_id
         WHERE ($1 = '' OR strpos(lower(concat_ws(' ', p.name, e.name, e.base_url, rp.scope->'seeds', r.id)), lower($1)) > 0)
           AND ($2::text IS NULL OR r.status = $2)
           AND ($3::uuid IS NULL OR r.project_id = $3)
           AND ($4::text IS NULL OR rp.modules ? $4)
           AND ($5::timestamptz IS NULL OR r.created_at >= $5)
         ORDER BY r.created_at ${filters.order === 'oldest' ? 'ASC' : 'DESC'}, r.id
         LIMIT $6 OFFSET $7`,
        [filters.query, filters.status ?? null, filters.projectId ?? null, filters.engine ?? null,
          filters.since ?? null, filters.limit + 1, filters.offset],
      );
      return { runs: res.rows.slice(0, filters.limit), hasMore: res.rows.length > filters.limit };
    });
  });

  app.get('/api/v1/runs/:runId', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const { runId } = z.object({ runId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const rRes = await c.query(
        `SELECT r.*, p.name AS project_name, e.name AS environment_name, e.base_url, rp.scope, rp.modules, rp.browser_profiles
         FROM runs r
         JOIN projects p ON p.id = r.project_id
         JOIN environments e ON e.id = r.environment_id
         JOIN run_plans rp ON rp.id = r.run_plan_id
         WHERE r.id = $1`,
        [runId],
      );
      if (!rRes.rows[0]) return reply.status(404).send({ error: 'Run not found' });
      const jobsRes = await c.query(
        `SELECT id, job_kind, engine_id, profile_id, state, attempts, started_at, ended_at FROM jobs WHERE run_id = $1 ORDER BY created_at ASC`,
        [runId],
      );
      const artifactsRes = await c.query(
        `SELECT id, kind, mime_type, byte_size, sha256, created_at FROM artifacts WHERE run_id = $1 ORDER BY created_at ASC`,
        [runId],
      );
      return { run: rRes.rows[0], jobs: jobsRes.rows, artifacts: artifactsRes.rows };
    });
  });

  app.post('/api/v1/runs/:runId/cancel', async (req, reply) => {
    const auth = await requireAuth(req, 'run:cancel');
    const { runId } = z.object({ runId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `SELECT * FROM runs WHERE id = $1 FOR UPDATE`,
        [runId],
      );
      if (!res.rows[0]) return reply.status(404).send({ error: 'Run not found' });
      if (!['draft', 'queued', 'discovering', 'running', 'verifying'].includes(res.rows[0].status)) return { run: res.rows[0] };
      await c.query(
        `UPDATE jobs SET state = 'cancelled', cancel_reason = 'user_requested', ended_at = NOW()
         WHERE run_id = $1 AND state = 'pending'`,
        [runId],
      );
      const { rows: [run] } = await c.query(`UPDATE runs SET cancel_requested_at = COALESCE(cancel_requested_at, now()),
          status = CASE WHEN outstanding.active THEN status ELSE 'cancelled' END,
          ended_at = CASE WHEN outstanding.active THEN ended_at ELSE now() END
        FROM (SELECT EXISTS (SELECT 1 FROM jobs WHERE run_id = $1 AND state IN ('leased','executing')) AS active) outstanding
        WHERE runs.id = $1 RETURNING runs.*`, [runId]);
      return { run };
    });
  });

  app.get('/api/v1/runs/:runId/pages', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const { runId } = z.object({ runId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const run = await c.query('SELECT inventory_id FROM runs WHERE id = $1', [runId]);
      if (!run.rows[0]) return reply.status(404).send({ error: 'Run not found' });
      const pages = await c.query('SELECT * FROM pages WHERE inventory_id = $1 ORDER BY depth ASC, requested_url ASC', [
        run.rows[0].inventory_id,
      ]);
      return { pages: pages.rows };
    });
  });

  app.get('/api/v1/runs/:runId/results', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const { runId } = z.object({ runId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const run = await c.query('SELECT id FROM runs WHERE id = $1', [runId]);
      if (!run.rows[0]) return reply.status(404).send({ error: 'Run not found' });
      const results = await c.query('SELECT * FROM engine_results WHERE run_id = $1 ORDER BY created_at ASC', [runId]);
      const occurrences = await c.query(
        `SELECT o.*, f.rule_id, f.category, f.severity, f.confidence, f.lifecycle, f.title
         FROM occurrences o
         JOIN findings f ON f.id = o.finding_id
         WHERE o.run_id = $1
         ORDER BY o.created_at ASC`,
        [runId],
      );
      return { results: results.rows, occurrences: occurrences.rows };
    });
  });

  async function readAuditReport(auth: AuthContext, runId: string) {
    type ReportRun = {
      inventory_id: string | null; project_id: string; environment_id: string; project_name: string; environment_name: string;
      base_url: string; status: string; started_at: Date | null; ended_at: Date | null; scope: { mode?: string } | null;
      modules: string[] | null; coverage_summary: Record<string, number> | null; browser_profiles: unknown;
    };
    const detail = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const rRes = await c.query<ReportRun>(
        `SELECT r.*, p.name AS project_name, e.name AS environment_name, e.base_url, rp.scope, rp.modules, rp.browser_profiles
         FROM runs r
         JOIN projects p ON p.id = r.project_id
         JOIN environments e ON e.id = r.environment_id
         JOIN run_plans rp ON rp.id = r.run_plan_id
         WHERE r.id = $1`,
        [runId],
      );
      const run = rRes.rows[0];
      if (!run) return null;

      const jobsRes = await c.query(
        `SELECT j.id, j.job_kind, j.engine_id, j.profile_id, j.page_id, j.state, j.attempts,
                j.started_at, j.ended_at, j.cancel_reason, COALESCE(pg.final_url, pg.requested_url) AS page_url
         FROM jobs j LEFT JOIN pages pg ON pg.id = j.page_id AND pg.org_id = j.org_id
         WHERE j.run_id = $1 ORDER BY j.created_at ASC`,
        [runId],
      );
      const resultsRes = await c.query<AuditResultRecord>(
        `SELECT er.*, j.page_id, COALESCE(er.profile_id, j.profile_id) AS profile_id FROM engine_results er JOIN jobs j ON j.id = er.job_id AND j.org_id = er.org_id
         WHERE er.run_id = $1 ORDER BY er.created_at ASC`, [runId],
      );
      const pagesRes = await c.query('SELECT * FROM pages WHERE inventory_id = $1 ORDER BY depth ASC, requested_url ASC', [
        run.inventory_id,
      ]);
      const occRes = await c.query(
        `SELECT o.*, COALESCE(o.profile_id, j.profile_id) AS profile_id, o.url AS page_url, j.engine_id, j.page_id, f.rule_id, f.category, f.severity,
                f.confidence, f.lifecycle, f.title, f.description, f.remediation, f.tool_reference
         FROM occurrences o
         JOIN findings f ON f.id = o.finding_id AND f.org_id = o.org_id
         JOIN jobs j ON j.id = o.job_id AND j.org_id = o.org_id
         WHERE o.run_id = $1
         ORDER BY o.created_at ASC`,
        [runId],
      );
      const retestsRes = await c.query<{ before_occurrence_id: string; run_id: string; outcome: string; created_at: Date }>(
        `SELECT rr.before_occurrence_id, rr.run_id, rr.outcome, rr.created_at
         FROM retest_runs rr JOIN occurrences o ON o.id = rr.before_occurrence_id AND o.org_id = rr.org_id
         WHERE o.run_id = $1 ORDER BY rr.created_at DESC`, [runId],
      );
      const artRes = await c.query<AuditArtifactRecord & { created_at: Date; engine_id: string | null; profile_id: string | null; page_id: string | null; page_url: string | null }>(
        `SELECT a.id, a.kind, a.mime_type, a.byte_size, a.sha256, a.created_at,
                a.job_id, a.object_key, a.redacted, a.expires_at,
                j.engine_id, j.profile_id, j.page_id, COALESCE(pg.final_url, pg.requested_url) AS page_url
         FROM artifacts a
         LEFT JOIN jobs j ON j.id = a.job_id AND j.org_id = a.org_id
         LEFT JOIN pages pg ON pg.id = j.page_id AND pg.org_id = j.org_id
         WHERE a.run_id = $1
         ORDER BY a.created_at ASC`,
        [runId],
      );

      return {
        run,
        jobs: jobsRes.rows,
        engineResults: resultsRes.rows,
        pages: pagesRes.rows,
        occurrences: occRes.rows,
        retests: retestsRes.rows,
        artifacts: artRes.rows,
      };
    });
    if (!detail) return null;
    const measurements = await assembleAuditMeasurements(detail.engineResults, detail.artifacts, (key) => evidenceStore.get(key));
    const visualByJob = new Map(measurements.visualComparisons.map((comparison) => [comparison.jobId, comparison.state]));
    const performanceByJob = new Map(measurements.performanceEvidence.map((sample) => [sample.jobId, sample.state]));
    const engineResults = detail.engineResults.map((result) => ({ ...result,
      display_outcome: reportExecutionOutcome('', result, { visualState: visualByJob.get(result.job_id),
        measuredPerformance: performanceByJob.get(result.job_id) === 'measured' }),
    }));
    const outcomesByJob = new Map(engineResults.map((result) => [result.job_id, result.display_outcome]));
    const jobs = detail.jobs.map((job) => ({ ...job, display_outcome: outcomesByJob.get(job.id) ??
      (job.engine_id ? reportExecutionOutcome(job.state) : job.state) }));
    const artifacts = detail.artifacts.map(({ object_key: _objectKey, ...artifact }) => artifact);
    const browserProfiles = (Array.isArray(detail.run.browser_profiles) ? detail.run.browser_profiles : []) as Array<{
      id: string; name?: string; browser?: string; isMobile?: boolean;
    }>;
    const run = { ...detail.run, browser_profiles: browserProfiles.map((profile) => ({ ...profile, device: reportDevice(profile) })) };
    return { ...detail, run, jobs, engineResults, artifacts, ...measurements };
  }

  app.get('/api/v1/runs/:runId/report-detail', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const { runId } = z.object({ runId: z.string().uuid() }).parse(req.params);
    return await readAuditReport(auth, runId) ?? reply.status(404).send({ error: 'Run not found' });
  });

  app.get('/api/v1/runs/:runId/export', async (req, reply) => {
    const auth = await requireAuth(req, 'report:export');
    const { runId } = z.object({ runId: z.string().uuid() }).parse(req.params);
    const { format, mode, pageId, profileId, browser, device } = z.object({
      format: z.enum(['json', 'csv', 'md', 'html', 'ai_agent']).default('json'),
      mode: z.enum(['full', 'view']).default('full'), pageId: z.string().uuid().optional(), profileId: z.string().max(120).optional(),
      browser: z.enum(['chromium', 'firefox', 'webkit']).optional(), device: z.enum(['desktop', 'tablet', 'mobile']).optional(),
    }).strict().parse(req.query);
    if (mode === 'full' && (pageId || profileId || browser || device)) return reply.code(400).send({ error: 'Select filtered-view export to use report filters.' });
    const report = await readAuditReport(auth, runId);
    if (!report) return reply.status(404).send({ error: 'Run not found' });
    const r = report.run;
    const profileById = new Map(r.browser_profiles.map((profile) => [profile.id, profile]));
    const labelForProfile = (id?: string | null) => {
      const profile = id ? profileById.get(id) : undefined;
      return profile ? [profile.name ?? profile.id, profile.browser, profile.device].filter(Boolean).join(' · ') : id ?? null;
    };
    if ((pageId && !report.pages.some((page) => page.id === pageId)) || (profileId && !profileById.has(profileId))) {
      return reply.code(400).send({ error: 'The selected page or profile does not belong to the report.' });
    }
    const scopedProfiles = Boolean(profileId || browser || device);
    const matches = (page?: string | null, profile?: string | null) => {
      const entry = profile ? profileById.get(profile) : undefined;
      return (!pageId || page === pageId) && (!profileId || profile === profileId) &&
        (!browser || entry?.browser === browser) && (!device || entry?.device === device);
    };
    const jobs = report.jobs.filter((job) => matches(job.page_id, job.profile_id));
    const pages = report.pages.filter((page) => (!pageId || page.id === pageId) && (!scopedProfiles || jobs.some((job) => job.page_id === page.id)));
    const occurrences = report.occurrences.filter((occurrence) => matches(occurrence.page_id, occurrence.profile_id));
    const results = report.engineResults.filter((result) => matches(result.page_id, result.profile_id));
    const artifacts = hasPermission(auth.role, 'artifact:read') ? report.artifacts.filter((artifact) =>
      artifact.redacted && (!artifact.expires_at || artifact.expires_at > new Date()) && matches(artifact.page_id, artifact.profile_id)) : [];
    const artifactIds = new Set(artifacts.map((artifact) => artifact.id));
    const occurrenceById = new Map(occurrences.map((finding) => [finding.id, finding]));
    const retests = report.retests.filter((retest) => occurrenceById.has(retest.before_occurrence_id));
    const records: RunReportRecord[] = [
      ...pages.map((page): RunReportRecord => ({ type: 'page', label: page.disposition, url: page.final_url ?? page.requested_url, value: page.status_code, source: page.discovery_source })),
      ...jobs.map((job): RunReportRecord => {
        const result = results.find((item) => item.job_id === job.id);
        return { type: 'execution', label: job.display_outcome, value: job.state, engine: job.engine_id ?? job.job_kind,
          url: job.page_url, profile: labelForProfile(job.profile_id), source: result ? `${result.engine_version}${result.diagnostic_code ? ` · ${result.diagnostic_code}` : ''}` : 'job' };
      }),
      ...artifacts.map((artifact): RunReportRecord => ({ type: 'evidence', label: artifact.kind, value: artifact.byte_size,
        url: artifact.page_url, profile: labelForProfile(artifact.profile_id), engine: artifact.engine_id, source: artifact.sha256, artifactId: artifact.id })),
      ...retests.map((retest): RunReportRecord => {
        const occurrence = occurrenceById.get(retest.before_occurrence_id);
        return { type: 'retest', label: retest.outcome, value: retest.created_at.toISOString(), source: retest.run_id,
          url: occurrence?.page_url, profile: labelForProfile(occurrence?.profile_id), engine: occurrence?.engine_id };
      }),
    ];
    for (const sample of [...report.lighthouseSamples, ...report.performanceSamples]) {
      if (!matches(sample.pageId, sample.profileId)) continue;
      for (const [label, value] of Object.entries(sample.metrics)) records.push({ type: 'measurement', label, value,
        url: sample.pageUrl, profile: labelForProfile(sample.profileId), engine: sample.engineId, source: sample.measurementSource,
        artifactId: sample.artifactId && artifactIds.has(sample.artifactId) ? sample.artifactId : undefined });
    }
    for (const result of results) {
      if (!['passed', 'failed_checks'].includes(result.outcome) || ['lighthouse', 'sitespeed_perf', 'playwright_cdp_har'].includes(result.engine_id)) continue;
      const metrics = z.array(MetricRecordSchema).safeParse(result.metrics);
      if (!metrics.success) continue;
      for (const metric of metrics.data) {
        if (metric.profileId && metric.profileId !== result.profile_id) continue;
        records.push({ type: 'measurement', label: metric.name, value: metric.value, unit: metric.unit,
          url: result.page_url, profile: labelForProfile(result.profile_id), engine: result.engine_id, source: `${result.engine_version} · ${metric.labVsField}` });
      }
    }
    const cov = pageId || scopedProfiles ? {} : r.coverage_summary;
    const data: RunReportData = {
      runId, projectName: r.project_name, environmentName: r.environment_name, baseUrl: r.base_url, status: r.status,
      startedAt: r.started_at ? new Date(r.started_at).toISOString() : null, endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
      scopeMode: r.scope?.mode ?? 'UNKNOWN', modules: r.modules ?? [],
      selection: { mode, projectId: r.project_id, environmentId: r.environment_id, pageId, profileId, browser, device },
      coverage: {
        discovered: cov?.discovered ?? pages.length, eligible: cov?.eligible ?? pages.filter((page) => page.disposition === 'eligible').length,
        excluded: cov?.excluded ?? pages.filter((page) => ['out_of_scope','blocked_robots','forbidden_action','non_html','duplicate_alias'].includes(page.disposition)).length,
        unreachable: cov?.unreachable ?? pages.filter((page) => ['unreachable','timeout','error','auth_required'].includes(page.disposition)).length,
        pendingBudget: cov?.pendingBudget ?? pages.filter((page) => page.disposition === 'pending_budget').length,
        jobsTotal: jobs.length, jobsSucceeded: jobs.filter((job) => job.state === 'succeeded').length,
        jobsFailed: jobs.filter((job) => job.state === 'failed' || job.state === 'lease_expired').length,
      },
      findings: occurrences.map((finding) => ({
        id: finding.finding_id, ruleId: finding.rule_id, engineId: finding.engine_id ?? undefined, category: finding.category,
        severity: finding.severity, confidence: finding.confidence, lifecycle: finding.lifecycle, title: finding.title,
        description: finding.description, remediation: finding.remediation, affectedUrls: finding.page_url ? [finding.page_url] : [],
        browserOrDevice: labelForProfile(finding.profile_id) ?? undefined, reproductionSteps: finding.reproducible_steps ?? [],
        expectedResult: finding.expected ?? undefined, actualResult: finding.actual ?? undefined,
        evidenceRefs: (finding.evidence_ids as string[] ?? []).filter((id) => artifactIds.has(id)), reproductionCount: 1,
        retestHistory: retests.filter((retest) => retest.before_occurrence_id === finding.id).map((retest) =>
          ({ retestedAt: retest.created_at.toISOString(), outcome: retest.outcome, notes: retest.run_id })),
      })),
      records,
      limitations: ['Local lab and deterministic rule checks. The selected report omits unmeasured metrics.'],
    };
    reply.header('Cache-Control', 'private, no-store');

    if (format === 'html') {
      return reply
        .header('Content-Type', 'text/html; charset=utf-8')
        .header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'")
        .header('X-Content-Type-Options', 'nosniff')
        .send(exportRunHtml(data));
    }
    if (format === 'csv') {
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="run-${runId}.csv"`)
        .send(exportRunCsv(data));
    }
    if (format === 'md') {
      return reply.header('Content-Type', 'text/markdown; charset=utf-8').send(exportRunMarkdown(data));
    }
    if (format === 'ai_agent') {
      return reply
        .header('Content-Type', 'text/markdown; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="run-${runId}-ai-agent.md"`)
        .send(exportAiCodingAgentReport(data));
    }
    return reply.header('Content-Type', 'application/json; charset=utf-8').send(exportRunJson(data));
  });

  // --- Findings & Targeted Retests ---
  app.get('/api/v1/findings', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    const q = z
      .object({
        projectId: z.string().uuid().optional(),
        runId: z.string().uuid().optional(),
        severity: z.string().optional(),
        category: z.string().optional(),
        lifecycle: z.string().optional(),
        offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
      })
      .parse(req.query);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (q.projectId) {
        params.push(q.projectId);
        clauses.push(`f.project_id = $${params.length}`);
      }
      if (q.runId) {
        params.push(q.runId);
        clauses.push(`EXISTS (SELECT 1 FROM occurrences o WHERE o.finding_id = f.id AND o.run_id = $${params.length})`);
      }
      if (q.severity) {
        params.push(q.severity);
        clauses.push(`f.severity = $${params.length}`);
      }
      if (q.category) {
        params.push(q.category);
        clauses.push(`f.category = $${params.length}`);
      }
      if (q.lifecycle) {
        params.push(q.lifecycle);
        clauses.push(`f.lifecycle = $${params.length}`);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      params.push(q.offset);
      const res = await c.query(
        `SELECT f.*, p.name AS project_name, e.name AS environment_name
         FROM findings f
         JOIN projects p ON p.id = f.project_id
         JOIN environments e ON e.id = f.environment_id
         ${where}
         ORDER BY f.updated_at DESC, f.id DESC
         LIMIT 201 OFFSET $${params.length}`,
        params,
      );
      return {
        findings: res.rows.slice(0, 200),
        hasMore: res.rows.length > 200,
        workspace: auth.orgId + ':' + auth.userId,
      };
    });
  });

  app.get('/api/v1/findings/:findingId', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const { findingId } = z.object({ findingId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const fRes = await c.query('SELECT * FROM findings WHERE id = $1', [findingId]);
      if (!fRes.rows[0]) return reply.status(404).send({ error: 'Finding not found' });
      const occRes = await c.query(`SELECT o.*, o.url AS page_url, j.engine_id, COALESCE(o.profile_id, j.profile_id) AS profile_id,
              profile.info->>'name' AS profile_name
        FROM occurrences o LEFT JOIN jobs j ON j.id = o.job_id AND j.org_id = o.org_id
        JOIN runs r ON r.id = o.run_id AND r.org_id = o.org_id
        JOIN run_plans p ON p.id = r.run_plan_id AND p.org_id = r.org_id
        LEFT JOIN LATERAL (SELECT item AS info FROM jsonb_array_elements(p.browser_profiles) item
          WHERE item->>'id' = COALESCE(o.profile_id, j.profile_id) LIMIT 1) profile ON true
        WHERE o.finding_id = $1 ORDER BY o.created_at DESC, o.id LIMIT 25`, [findingId]);
      const histRes = await c.query('SELECT * FROM finding_history WHERE finding_id = $1 ORDER BY created_at DESC', [
        findingId,
      ]);
      const retestRes = await c.query('SELECT * FROM retest_runs WHERE finding_id = $1 ORDER BY created_at DESC', [
        findingId,
      ]);
      return {
        finding: fRes.rows[0],
        occurrences: occRes.rows,
        history: histRes.rows,
        retests: retestRes.rows,
      };
    });
  });

  app.patch('/api/v1/findings/:findingId/triage', async (req, reply) => {
    const auth = await requireAuth(req, 'finding:triage');
    const { findingId } = z.object({ findingId: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        lifecycle: FindingLifecycleSchema,
        comment: z.string().max(1000).default(''),
      })
      .parse(req.body);

    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const cur = await c.query('SELECT lifecycle FROM findings WHERE id = $1 FOR UPDATE', [findingId]);
      if (!cur.rows[0]) return reply.status(404).send({ error: 'Finding not found' });
      const fromState = cur.rows[0].lifecycle as z.infer<typeof FindingLifecycleSchema>;
      if (!canTransitionFinding(fromState, body.lifecycle)) {
        return reply.status(400).send({ error: `Invalid transition from ${fromState} to ${body.lifecycle}` });
      }
      const upd = await c.query(
        'UPDATE findings SET lifecycle = $2, updated_at = NOW() WHERE id = $1 RETURNING *',
        [findingId, body.lifecycle],
      );
      await c.query(
        `INSERT INTO finding_history (org_id, finding_id, actor_id, from_state, to_state, comment)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [auth.orgId, findingId, auth.userId, fromState, body.lifecycle, body.comment],
      );
      return { finding: upd.rows[0] };
    });
  });

  app.post('/api/v1/findings/retest', async (req, reply) => {
    const auth = await requireAuth(req, 'finding:retest');
    const body = z.object({ findingIds: z.array(z.string().uuid()).min(1).max(50) }).parse(req.body);

    const created = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const findingIds = [...new Set(body.findingIds)];
      const fRes = await c.query(`SELECT f.*, original.occurrence_id, original.browser_profiles, original.source_scope, original.credential_id
        FROM findings f LEFT JOIN LATERAL (
          SELECT o.id AS occurrence_id, rp.browser_profiles, rp.scope AS source_scope, rp.credentials_ref_id AS credential_id
          FROM occurrences o JOIN runs r ON r.id = o.run_id AND r.org_id = o.org_id
          JOIN run_plans rp ON rp.id = r.run_plan_id AND rp.org_id = r.org_id
          WHERE o.finding_id = f.id AND o.org_id = f.org_id AND NOT r.is_retest
            AND o.profile_id = f.retest_recipe->>'profileId'
          ORDER BY o.created_at DESC LIMIT 1
        ) original ON TRUE
        WHERE f.id = ANY($1) ORDER BY f.id FOR UPDATE OF f`, [findingIds]);
      if (fRes.rows.length !== findingIds.length) {
        throw Object.assign(new Error('One or more findings were not found.'), { statusCode: 404 });
      }

      const first = fRes.rows[0];
      const projectId = first.project_id as string;
      const environmentId = first.environment_id as string;
      if (fRes.rows.some((finding) => finding.project_id !== projectId || finding.environment_id !== environmentId)) {
        throw Object.assign(new Error('Retest findings from one project and environment at a time.'), { statusCode: 409 });
      }
      if (fRes.rows.some((finding) => finding.lifecycle === 'retesting')) {
        throw Object.assign(new Error('A selected finding already has a retest in progress.'), { statusCode: 409 });
      }

      const authzRes = await c.query(
        'SELECT * FROM target_authorizations WHERE project_id = $1 AND environment_id = $2 ORDER BY approved_at DESC, id LIMIT 1',
        [projectId, environmentId],
      );
      const authz = authzRes.rows[0];
      if (!authz) {
        throw Object.assign(new Error('Target authorization missing'), { statusCode: 400 });
      }

      const authRef = first.credential_id as string | null;
      if (fRes.rows.some((finding) => finding.credential_id !== authRef)) {
        throw Object.assign(new Error('Retest findings from one original authentication profile at a time.'), { statusCode: 409 });
      }
      const protectedProfile = authRef ? (await c.query<{ session_origin: string; approved_pages: string[] }>(
        `SELECT session_origin, approved_pages FROM credentials_refs WHERE id = $1 AND org_id = $2
          AND project_id = $3 AND environment_id = $4 AND authorization_id = $5 AND revoked_at IS NULL
          AND session_expires_at > now() AND sealed_session IS NOT NULL AND secret_vault_ref = 'managed_readonly_cookie_v1' FOR SHARE`,
        [authRef, auth.orgId, projectId, environmentId, authz.id],
      )).rows[0] : undefined;
      if (authRef && !protectedProfile) throw Object.assign(new Error('The original authentication profile is expired, revoked or unavailable.'), { statusCode: 409 });
      const runners = (await listReadyAuditRunners(c, auth.orgId)).filter((runner) =>
        !authRef || runner.capabilities.includes(READ_ONLY_AUTH_CAPABILITY));
      const browserProfiles = new Map<string, z.infer<typeof BrowserProfileSchema>>();
      const tasks = [];
      for (const finding of fRes.rows) {
        const recipe = z.object({ engineId: EngineIdSchema, targetUrl: z.string().url(), profileId: z.string(),
          selector: z.string().nullable().optional() }).safeParse(finding.retest_recipe);
        if (!recipe.success || !finding.occurrence_id || (finding.source_scope?.mode === 'AUTHENTICATED' && !authRef) ||
            (finding.source_scope?.roleContextRef ?? null) !== authRef) {
          throw Object.assign(new Error('The original authorized retest recipe is unavailable.'), { statusCode: 409 });
        }
        const { engineId, profileId, targetUrl, selector } = recipe.data;
        if (protectedProfile && (!AUTH_SESSION_ENGINES.some((engine) => engine === engineId) ||
            !isApprovedSessionPage(new URL(targetUrl), protectedProfile.session_origin, protectedProfile.approved_pages))) {
          throw Object.assign(new Error('The original protected retest is outside the current profile authorization.'), { statusCode: 409 });
        }
        const profile = BrowserProfileSchema.safeParse((finding.browser_profiles as Array<{ id?: string }> | null)?.find((item) => item.id === profileId));
        if (!profile.success || !supportsAuditEngine(runners, engineId, profile.data)) {
          throw Object.assign(new Error('The original engine and browser profile are unavailable for retest.'), { statusCode: 409 });
        }
        if (browserProfiles.has(profileId) && JSON.stringify(browserProfiles.get(profileId)) !== JSON.stringify(profile.data)) {
          throw Object.assign(new Error('The selected findings use different revisions of the same browser profile.'), { statusCode: 409 });
        }
        browserProfiles.set(profileId, profile.data);
        const target = await validateTargetUrl(targetUrl, {
          allowedOrigins: authz.allowed_origins, allowedPathGroups: [authz.allowed_paths],
          allowPrivateTargets: Boolean(authz.allow_private_network), allowedLocalOrigins,
        });
        if (!target.ok || isDestructiveUrl(target.url)) {
          throw Object.assign(new Error('A retest target is outside the current authorization.'), { statusCode: 409 });
        }
        tasks.push({ finding, engineId, profileId, profile: profile.data, targetUrl, selector });
      }

      const targetUrls = [...new Set(tasks.map(({ targetUrl }) => targetUrl))];

      const scope = RunScopeSchema.parse({
        mode: 'FINDING_RETEST',
        seeds: targetUrls,
        selectedPageUrls: targetUrls,
        retestFindingIds: findingIds,
        allowedOrigins: protectedProfile ? [protectedProfile.session_origin] : authz.allowed_origins as string[],
        allowedPaths: authz.allowed_paths as string[],
        roleContextRef: authRef,
        maxPages: targetUrls.length,
        maxDepth: 0,
      });

      const modules = [...new Set(tasks.map(({ engineId }) => engineId))];

      const allowPrivate = Boolean(authz.allow_private_network);
      const configHash = createHash('sha256').update(JSON.stringify({ scope, modules })).digest('hex');

      const rpRes = await c.query(
        `INSERT INTO run_plans
         (org_id, project_id, environment_id, initiated_by, target_authorization_id, profile_name, scope, modules, browser_profiles, allow_private_targets, config_hash, credentials_ref_id)
         VALUES ($1, $2, $3, $4, $5, 'finding_retest', $6::jsonb, $7::jsonb, $8::jsonb, $9, $10, $11) RETURNING id`,
        [
          auth.orgId,
          projectId,
          environmentId,
          auth.userId,
          authz.id,
          JSON.stringify(scope),
          JSON.stringify(modules),
          JSON.stringify([...browserProfiles.values()]),
          allowPrivate,
          configHash,
          authRef,
        ],
      );

      const runRes = await c.query(
        `INSERT INTO runs (org_id, project_id, environment_id, run_plan_id, status, is_retest, retest_of_finding_ids)
         VALUES ($1, $2, $3, $4, 'running', true, $5::jsonb) RETURNING *`,
        [auth.orgId, projectId, environmentId, rpRes.rows[0].id, JSON.stringify(findingIds)],
      );
      const run = runRes.rows[0];

      for (const { finding: f, engineId, profileId, profile, targetUrl, selector } of tasks) {
        await c.query(
          `INSERT INTO retest_runs (org_id, run_id, finding_id, outcome, before_occurrence_id)
           VALUES ($1, $2, $3, 'pending', $4)`,
          [auth.orgId, run.id, f.id, f.occurrence_id],
        );
        await c.query(
          `UPDATE findings SET lifecycle = 'retesting', updated_at = NOW() WHERE id = $1`,
          [f.id],
        );
        await c.query(
          `INSERT INTO jobs (org_id, run_id, job_kind, engine_id, profile_id, required_capabilities, input_payload, idempotency_key)
           VALUES ($1, $2, 'retest_finding', $3, $4, $5::jsonb, $6::jsonb, $7)`,
          [
            auth.orgId,
            run.id,
            engineId,
            profileId,
            JSON.stringify([...new Set([...auditEngineCapabilities(engineId, profile.browser),
              ...(authRef ? [READ_ONLY_AUTH_CAPABILITY] : [])])]),
            JSON.stringify({
              findingId: f.id,
              ruleId: f.rule_id,
              targetUrl,
              profileId,
              selector,
            }),
            `retest:${run.id}:${f.id}`,
          ],
        );
      }

      return run;
    });

    return reply.status(201).send({ run: created });
  });

  // --- Artifacts (strictly tenant-scoped + sandboxed headers) ---
  app.get('/api/v1/artifacts/:artifactId/download', async (req, reply) => {
    const auth = await requireAuth(req, 'artifact:read');
    const { artifactId } = z.object({ artifactId: z.string().uuid() }).parse(req.params);

    const art = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query('SELECT * FROM artifacts WHERE id = $1 AND redacted AND (expires_at IS NULL OR expires_at > now())', [artifactId]);
      return res.rows[0] ?? null;
    });

    if (!art) return reply.status(404).send({ error: 'Artifact not found' });

    const data = await evidenceStore.get(art.object_key as string).catch(() => null);
    if (!data) return reply.status(404).send({ error: 'Artifact file not found' });
    if (data.byteLength !== art.byte_size || createHash('sha256').update(data).digest('hex') !== art.sha256) {
      return reply.status(409).send({ error: 'Artifact integrity check failed' });
    }
    if (!['image/png', 'image/jpeg', 'application/json', 'text/plain'].includes(art.mime_type as string)) {
      reply.header('Content-Disposition', `attachment; filename="${artifactId}"`);
    }
    return reply
      .header('Content-Type', art.mime_type as string)
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "sandbox; default-src 'none'")
      .send(data);
  });

  // --- Runners ---
  app.get('/api/v1/runners', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => ({ runners: await listAuditRunners(c, auth.orgId) }));
  });

  function requireMasterSecret() {
    const key = process.env.SESSION_SECRET;
    if (!key || key.length < 32) {
      throw Object.assign(new Error('Configure a strong session secret before storing private settings.'), { statusCode: 503 });
    }
    return key;
  }

  // --- Visual Baselines ---
  app.get('/api/v1/visual-baselines', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query('SELECT * FROM visual_baselines WHERE is_active = TRUE ORDER BY approved_at DESC');
      return { baselines: res.rows };
    });
  });

  app.post('/api/v1/visual-baselines', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const body = z
      .object({
        projectId: z.string().uuid(),
        environmentId: z.string().uuid(),
        pageUrl: z.string().url(),
        profileId: z.string(),
        browser: z.enum(['chromium', 'firefox', 'webkit']).default('chromium'),
        artifactId: z.string().uuid(),
        maskSelectors: z.array(z.string()).default([]),
        diffThreshold: z.number().min(0).max(1).default(0.01),
      })
      .parse(req.body);

    const baseline = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const environment = await c.query(
        'SELECT id FROM environments WHERE id = $1 AND project_id = $2 AND org_id = $3 FOR UPDATE',
        [body.environmentId, body.projectId, auth.orgId],
      );
      if (!environment.rows[0]) return null;
      const artifact = await c.query(
        `SELECT a.object_key, a.sha256, a.byte_size FROM artifacts a
         JOIN runs r ON r.id = a.run_id AND r.org_id = a.org_id
         JOIN jobs j ON j.id = a.job_id AND j.run_id = r.id AND j.org_id = a.org_id
         WHERE a.id = $1 AND r.project_id = $2 AND r.environment_id = $3 AND a.org_id = $4
           AND a.mime_type = 'image/png' AND left(a.kind, 15) = 'visual_current_' AND a.redacted
           AND j.engine_id = 'visual_regression' AND j.input_payload->>'pageUrl' = $5 AND j.profile_id = $6
           AND j.input_payload->'profile'->>'browser' = $7 AND (a.expires_at IS NULL OR a.expires_at > now())`,
        [body.artifactId, body.projectId, body.environmentId, auth.orgId, body.pageUrl, body.profileId, body.browser],
      );
      const candidate = artifact.rows[0];
      if (!candidate || candidate.byte_size < 8 || candidate.byte_size > 25 * 1024 * 1024) return null;
      const bytes = await evidenceStore.get(candidate.object_key as string).catch(() => null);
      if (!bytes || bytes.byteLength !== candidate.byte_size || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
          createHash('sha256').update(bytes).digest('hex') !== candidate.sha256) return null;
      await c.query(
        `UPDATE visual_baselines SET is_active = FALSE
         WHERE project_id = $1 AND environment_id = $2 AND page_url = $3 AND profile_id = $4 AND browser = $5`,
        [body.projectId, body.environmentId, body.pageUrl, body.profileId, body.browser],
      );
      const ins = await c.query(
        `INSERT INTO visual_baselines
         (org_id, project_id, environment_id, page_url, profile_id, browser, artifact_id, mask_selectors, diff_threshold, approved_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) RETURNING *`,
        [
          auth.orgId,
          body.projectId,
          body.environmentId,
          body.pageUrl,
          body.profileId,
          body.browser,
          body.artifactId,
          JSON.stringify(body.maskSelectors),
          body.diffThreshold,
          auth.userId,
        ],
      );
      return ins.rows[0];
    });
    if (!baseline) return reply.status(404).send({ error: 'Eligible visual candidate not found for the project, environment, page and browser profile' });
    return reply.status(201).send({ baseline });
  });

  // --- Performance Budgets ---
  app.get('/api/v1/performance-budgets', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query('SELECT * FROM performance_budgets ORDER BY created_at DESC');
      return { budgets: res.rows };
    });
  });

  app.post('/api/v1/performance-budgets', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const body = z
      .object({
        projectId: z.string().uuid(),
        environmentId: z.string().uuid(),
        routePattern: z.string().default('/'),
        profileId: z.string().default('desktop-1920'),
        maxTotalBytes: z.number().int().positive().nullable().default(null),
        maxRequests: z.number().int().positive().nullable().default(null),
      })
      .parse(req.body);

    const budget = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `INSERT INTO performance_budgets (org_id, project_id, environment_id, route_pattern, profile_id, max_total_bytes, max_requests)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (project_id, environment_id, route_pattern, profile_id)
         DO UPDATE SET max_total_bytes = EXCLUDED.max_total_bytes, max_requests = EXCLUDED.max_requests
         RETURNING *`,
        [auth.orgId, body.projectId, body.environmentId, body.routePattern, body.profileId, body.maxTotalBytes, body.maxRequests],
      );
      return res.rows[0];
    });
    return reply.status(201).send({ budget });
  });

  // --- Functional Testing Workspace ---
  app.get('/api/v1/requirements', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query('SELECT * FROM requirements ORDER BY created_at DESC');
      return { requirements: res.rows };
    });
  });

  app.post('/api/v1/requirements', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const body = z
      .object({
        projectId: z.string().uuid(),
        externalKey: z.string().min(1).max(40),
        title: z.string().min(2).max(200),
        acceptanceCriteria: z.string().min(2).max(2000),
      })
      .parse(req.body);

    const row = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `INSERT INTO requirements (org_id, project_id, external_key, title, acceptance_criteria)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [auth.orgId, body.projectId, body.externalKey, body.title, body.acceptanceCriteria],
      );
      return res.rows[0];
    });
    return reply.status(201).send({ requirement: row });
  });

  app.get('/api/v1/test-suites', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const suites = await c.query(
        `SELECT ts.*, p.name AS project_name, e.base_url,
                (SELECT count(*)::int FROM test_cases tc WHERE tc.suite_id = ts.id) AS case_count
         FROM test_suites ts
         JOIN projects p ON p.id = ts.project_id
         JOIN environments e ON e.id = ts.environment_id
         ORDER BY ts.created_at DESC`,
      );
      return { suites: suites.rows };
    });
  });

  app.post('/api/v1/test-suites', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const body = z
      .object({
        projectId: z.string().uuid(),
        environmentId: z.string().uuid(),
        name: z.string().min(2).max(120),
        description: z.string().max(1000).default(''),
      })
      .parse(req.body);

    const suite = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `INSERT INTO test_suites (org_id, project_id, environment_id, name, description, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [auth.orgId, body.projectId, body.environmentId, body.name, body.description, auth.userId],
      );
      return res.rows[0];
    });
    return reply.status(201).send({ suite });
  });

  app.get('/api/v1/test-suites/:suiteId/cases', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    const { suiteId } = z.object({ suiteId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query('SELECT * FROM test_cases WHERE suite_id = $1 ORDER BY created_at DESC', [suiteId]);
      return { cases: res.rows };
    });
  });

  app.post('/api/v1/test-suites/:suiteId/cases', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const { suiteId } = z.object({ suiteId: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        title: z.string().min(2).max(200),
        caseType: z.enum(['functional', 'positive', 'negative', 'boundary']).default('functional'),
        priority: z.enum(['critical', 'high', 'medium', 'low']).default('medium'),
        provenance: z.enum(['manual', 'deterministic_planned', 'ai_planned', 'recorded']).default('manual'),
        requirementId: z.string().uuid().nullable().default(null),
        steps: z.array(TestStepSchema).min(1),
        assertions: z.array(TestAssertionSchema).min(1),
      })
      .parse(req.body);

    const tc = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const suite = await c.query('SELECT id FROM test_suites WHERE id = $1', [suiteId]);
      if (suite.rowCount === 0) return null;
      const res = await c.query(
        `INSERT INTO test_cases (org_id, suite_id, requirement_id, title, case_type, priority, provenance, steps, assertions)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) RETURNING *`,
        [
          auth.orgId,
          suiteId,
          body.requirementId,
          body.title,
          body.caseType,
          body.priority,
          body.provenance,
          JSON.stringify(body.steps),
          JSON.stringify(body.assertions),
        ],
      );
      return res.rows[0];
    });
    if (!tc) return reply.code(404).send({ error: 'Test suite not found' });
    return reply.status(201).send({ testCase: tc });
  });

  app.post('/api/v1/test-cases/:caseId/run', async (req, reply) => {
    const auth = await requireAuth(req, 'run:start');
    const { caseId } = z.object({ caseId: z.string().uuid() }).parse(req.params);
    const { authProfileId } = z.object({ authProfileId: z.string().uuid().optional() }).strict().parse(req.body ?? {});

    const tcMeta = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `SELECT tc.*, ts.project_id, ts.environment_id, e.base_url, ta.id AS authorization_id,
                ta.allowed_origins, ta.allowed_paths, ta.allow_private_network
         FROM test_cases tc
         JOIN test_suites ts ON ts.id = tc.suite_id
         JOIN environments e ON e.id = ts.environment_id
         JOIN target_authorizations ta ON ta.environment_id = ts.environment_id AND ta.project_id = ts.project_id AND ta.org_id = ts.org_id
         WHERE tc.id = $1 ORDER BY ta.approved_at DESC, ta.id LIMIT 1`,
        [caseId],
      );
      return res.rows[0] ?? null;
    });
    if (!tcMeta) return reply.status(404).send({ error: 'Test case not found' });

    const readOnlySession = authProfileId ? await loadExactFunctionalSession(pool, auth, tcMeta.project_id, tcMeta.environment_id,
      tcMeta.authorization_id, authProfileId, allowedLocalOrigins) : undefined;
    if (authProfileId && !readOnlySession) return reply.code(409).send({ error: 'The authentication profile is unavailable for this suite.' });
    const steps = (tcMeta.steps as unknown[]).map((s) => TestStepSchema.parse(s));
    if (readOnlySession && (!steps.length || steps.some((step) => {
      try {
        return step.action !== 'goto' || !isApprovedSessionPage(new URL(step.target, tcMeta.base_url), readOnlySession.origin, readOnlySession.approvedPages);
      } catch { return true; }
    }))) {
      return reply.code(409).send({ error: 'Protected functional cases only navigate to pages approved by their profile.' });
    }

    const out = await executeFunctionalCase({
      orgId: auth.orgId,
      runId: caseId,
      baseUrl: tcMeta.base_url as string,
      steps,
      assertions: (tcMeta.assertions as unknown[]).map((a) => TestAssertionSchema.parse(a)),
      egressPolicy: {
        allowedOrigins: tcMeta.allowed_origins as string[],
        allowedPathGroups: [tcMeta.allowed_paths as string[]],
        allowPrivateTargets: Boolean(tcMeta.allow_private_network),
        allowedLocalOrigins,
      },
      evidenceStore,
      readOnlySession,
    });

    const recorded = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const execRes = await c.query(
        `INSERT INTO test_case_executions
         (org_id, suite_id, case_id, case_version, status, duration_ms, step_results, error_message, evidence_ids, executed_by, auth_profile_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb,$10,$11) RETURNING *`,
        [
          auth.orgId,
          tcMeta.suite_id,
          caseId,
          tcMeta.version,
          out.status,
          out.durationMs,
          JSON.stringify(out.stepResults),
          out.errorMessage,
          JSON.stringify(out.evidenceIds),
          auth.userId,
          authProfileId ?? null,
        ],
      );

      let healingProposal = null;
      if (out.failedLocator && out.failedLocator.pageHtmlSample) {
        const steps = tcMeta.steps as Array<{ description?: string }>;
        const proposal = proposeLocatorHeal({
          oldLocator: out.failedLocator.locator,
          pageHtml: out.failedLocator.pageHtmlSample,
          stepDescription: steps[out.failedLocator.stepIndex]?.description ?? '',
        });
        if (proposal) {
          const hp = await c.query(
            `INSERT INTO healing_proposals (org_id, case_id, step_index, old_locator, proposed_locator, semantic_rationale, assertion_preserved)
             SELECT $1,id,$3,$4,$5,$6,true FROM test_cases WHERE id = $2 AND org_id = $1 AND version = $7 FOR UPDATE RETURNING *`,
            [
              auth.orgId,
              caseId,
              out.failedLocator.stepIndex,
              out.failedLocator.locator,
              proposal.proposedLocator,
              proposal.semanticRationale,
              tcMeta.version,
            ],
          );
          healingProposal = hp.rows[0];
        }
      }

      return { execution: execRes.rows[0], healingProposal };
    });

    return recorded;
  });

  app.get('/api/v1/test-cases/:caseId/export-playwright', async (req, reply) => {
    const auth = await requireAuth(req, 'report:export');
    const { caseId } = z.object({ caseId: z.string().uuid() }).parse(req.params);
    const tc = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `SELECT tc.*, ts.name AS suite_name, e.base_url
         FROM test_cases tc
         JOIN test_suites ts ON ts.id = tc.suite_id
         JOIN environments e ON e.id = ts.environment_id
         WHERE tc.id = $1`,
        [caseId],
      );
      return res.rows[0] ?? null;
    });
    if (!tc) return reply.status(404).send({ error: 'Test case not found' });

    const code = generatePlaywrightSpec({
      suiteName: tc.suite_name as string,
      caseTitle: tc.title as string,
      baseUrl: tc.base_url as string,
      steps: (tc.steps as unknown[]).map((s) => TestStepSchema.parse(s)),
      assertions: (tc.assertions as unknown[]).map((a) => TestAssertionSchema.parse(a)),
    });
    return reply.header('Content-Type', 'text/plain; charset=utf-8').send(code);
  });

  // --- Healing Proposals (Approve / Reject / Rollback, Never Weakens Assertions) ---
  app.get('/api/v1/healing-proposals', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query('SELECT * FROM healing_proposals ORDER BY created_at DESC LIMIT 100');
      return { proposals: res.rows };
    });
  });

  app.post('/api/v1/healing-proposals/:proposalId/decision', async (req, reply) => {
    const auth = await requireAuth(req, 'finding:triage');
    const { proposalId } = z.object({ proposalId: z.string().uuid() }).parse(req.params);
    const { decision } = z.object({ decision: z.enum(['approved', 'rejected', 'rolled_back']) }).parse(req.body);

    const updated = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const pRes = await c.query('SELECT * FROM healing_proposals WHERE id = $1 FOR UPDATE', [proposalId]);
      const prop = pRes.rows[0];
      if (!prop) return null;

      const prior = decision === 'rolled_back' ? 'approved' : 'proposed';
      if (prop.status !== prior || (decision !== 'rejected' && !prop.assertion_preserved)) return false;
      if (decision !== 'rejected') {
        const { rows: [tc] } = await c.query(`SELECT id, steps, assertions, version, updated_at FROM test_cases WHERE id = $1 AND org_id = $2 FOR UPDATE`,
          [prop.case_id, auth.orgId]);
        if (!tc) return null;
        const steps = z.array(TestStepSchema).parse(tc.steps);
        const step = steps[prop.step_index];
        if (!step || !['click', 'fill', 'select'].includes(step.action)) return false;
        if (decision === 'approved' && (step.target !== prop.old_locator || tc.updated_at > prop.created_at)) return false;
        if (decision === 'rolled_back') {
          const revision = await c.query(`SELECT id FROM test_case_versions WHERE case_id = $1 AND version = $2 AND change_reason = $3`,
            [tc.id, tc.version, `Healing ${proposalId} approved`]);
          if (!revision.rowCount || step.target !== prop.proposed_locator) return false;
        }
        const assertions = JSON.stringify(tc.assertions);
        await c.query(`INSERT INTO test_case_versions (org_id,case_id,version,steps,assertions,changed_by,change_reason)
          VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,'Version before healing decision') ON CONFLICT (case_id,version) DO NOTHING`,
        [auth.orgId, tc.id, tc.version, JSON.stringify(steps), assertions, auth.userId]);
        step.target = decision === 'approved' ? prop.proposed_locator : prop.old_locator;
        const next = JSON.stringify(steps);
        await c.query(`UPDATE test_cases SET steps = $2::jsonb, version = version + 1, updated_at = NOW() WHERE id = $1`, [tc.id, next]);
        await c.query(`INSERT INTO test_case_versions (org_id,case_id,version,steps,assertions,changed_by,change_reason)
          VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)`, [auth.orgId, tc.id, tc.version + 1, next, assertions, auth.userId, `Healing ${proposalId} ${decision}`]);
      }

      const upd = await c.query(
        'UPDATE healing_proposals SET status = $2, reviewed_by = $3, reviewed_at = NOW() WHERE id = $1 RETURNING *',
        [proposalId, decision, auth.userId],
      );
      return upd.rows[0];
    });
    if (updated === null) return reply.status(404).send({ error: 'Proposal not found' });
    if (updated === false) return reply.status(409).send({ error: 'The proposal cannot be applied to the current test case revision.' });
    return { proposal: updated };
  });

  // Deterministic exploration and case generation
  app.post('/api/v1/agent/explore-and-plan', async (req, reply) => {
    const auth = await requireAuth(req, 'run:start');
    const body = z
      .object({
        projectId: z.string().uuid(),
        environmentId: z.string().uuid(),
        seedUrl: z.string().url(),
        maxStates: z.number().int().min(1).max(20).default(6),
      })
      .parse(req.body);

    const { targetUrl, policy } = await requireFixtureTarget(auth, body.projectId, body.environmentId, body.seedUrl);
    const graph = await runBoundedExplorer({
      seedUrl: targetUrl,
      egressPolicy: policy,
      maxStates: body.maxStates,
    });
    const proposals = planDeterministicCases(graph);
    return { graph, proposals };
  });

  // =========================================================================
  // Phase 3 Endpoints: Schedules, Uptime, Notifications, Run Compare,
  // Regression Generation, Case Versions, Monitoring Trends
  // =========================================================================

  // Serialize local schedule creation and reactivation within a tenant. Paused monitors count too.
  async function admitMonitor(c: PoolClient, auth: AuthContext, projectId: string, environmentId: string,
    url: string | undefined, creating: boolean) {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [auth.orgId, 'local-monitors']);
    const { targetUrl } = await fixtureTarget(c, auth.orgId, projectId, environmentId, url);
    const runners = await listReadyAuditRunners(c, auth.orgId, 60);
    if (!runners.some(runner => runner.capabilities.includes('http_fetch'))) {
      throw Object.assign(new Error('No eligible local HTTP runner is available.'), { statusCode: 409 });
    }
    const { rows: [count] } = await c.query(
      'SELECT COUNT(*)::int AS total FROM schedules WHERE org_id = $1', [auth.orgId],
    );
    if (Number(count.total) + Number(creating) > LOCAL_RESOURCE_LIMITS.scheduledMonitors) {
      throw Object.assign(new Error('Local monitor limit reached.'), { statusCode: 409 });
    }
    return targetUrl;
  }

  // --- Persistent Schedules ---
  app.get('/api/v1/schedules', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `SELECT s.*, p.name AS project_name, e.base_url
         FROM schedules s
         JOIN projects p ON p.id = s.project_id
         JOIN environments e ON e.id = s.environment_id
         ORDER BY s.created_at DESC`,
      );
      return { schedules: res.rows };
    });
  });

  app.post('/api/v1/schedules', async (req, reply) => {
    const auth = await requireAuth(req, 'run:start');
    const body = z
      .object({
        projectId: z.string().uuid(),
        environmentId: z.string().uuid(),
        name: z.string().min(2).max(120),
        scheduleKind: ScheduleKindSchema,
        targetKind: ScheduleTargetKindSchema,
        targetRefId: z.string().uuid().nullable().default(null),
        targetUrl: z.string().url().nullable().default(null),
        scopeMode: z.string().default('EXACT_URL'),
        modules: z.array(EngineIdSchema).default(['playwright_health']),
        intervalSeconds: z.number().int().min(30).max(31_536_000).default(300),
        timezone: z.string().default('UTC'),
        overlapPolicy: z.enum(['skip', 'queue']).default('skip'),
        missedPolicy: z.enum(['skip', 'run_once']).default('run_once'),
      })
      .parse(req.body);

    const nextRun = computeNextRunAt({
      scheduleKind: body.scheduleKind,
      intervalSeconds: body.intervalSeconds,
      cronExpression: null,
      timezone: body.timezone,
    });

    const schedule = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      if (body.targetKind !== 'uptime_http') {
        throw Object.assign(new Error('The active scheduler supports uptime checks. This schedule target is unavailable.'), { statusCode: 409 });
      }
      const targetUrl = await admitMonitor(c, auth, body.projectId, body.environmentId, body.targetUrl ?? undefined, true);
      const res = await c.query(
        `INSERT INTO schedules
         (org_id, project_id, environment_id, name, schedule_kind, target_kind, target_ref_id, target_url,
          scope_mode, modules, interval_seconds, timezone, overlap_policy, missed_policy, next_run_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16)
         RETURNING *`,
        [
          auth.orgId,
          body.projectId,
          body.environmentId,
          body.name,
          body.scheduleKind,
          body.targetKind,
          body.targetRefId,
          targetUrl,
          body.scopeMode,
          JSON.stringify(body.modules),
          body.intervalSeconds,
          body.timezone,
          body.overlapPolicy,
          body.missedPolicy,
          nextRun?.toISOString() ?? new Date().toISOString(),
          auth.userId,
        ],
      );
      return res.rows[0];
    });
    return reply.status(201).send({ schedule });
  });

  app.patch('/api/v1/schedules/:scheduleId/state', async (req, reply) => {
    const auth = await requireAuth(req, 'run:start');
    const { scheduleId } = z.object({ scheduleId: z.string().uuid() }).parse(req.params);
    const { state } = z.object({ state: ScheduleStateSchema }).parse(req.body);

    const updated = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      if (state === 'active') {
        const { rows: [existing] } = await c.query(
          'SELECT project_id, environment_id, target_kind, target_url FROM schedules WHERE org_id = $1 AND id = $2 FOR UPDATE',
          [auth.orgId, scheduleId],
        );
        if (!existing) return null;
        if (existing.target_kind !== 'uptime_http' || !existing.target_url) {
          throw Object.assign(new Error('Only local uptime monitors can be activated.'), { statusCode: 409 });
        }
        await admitMonitor(c, auth, existing.project_id, existing.environment_id, existing.target_url, false);
      }
      const res = await c.query(
        `UPDATE schedules SET state = $2 WHERE id = $1 RETURNING *`,
        [scheduleId, state],
      );
      return res.rows[0] ?? null;
    });
    if (!updated) return reply.status(404).send({ error: 'Schedule not found' });
    return { schedule: updated };
  });

  app.delete('/api/v1/schedules/:scheduleId', async (req, reply) => {
    const auth = await requireAuth(req, 'run:start');
    const { scheduleId } = z.object({ scheduleId: z.string().uuid() }).parse(req.params);
    const deleted = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query('DELETE FROM schedules WHERE id = $1 RETURNING id', [scheduleId]);
      return res.rows[0] ?? null;
    });
    if (!deleted) return reply.status(404).send({ error: 'Schedule not found' });
    return { ok: true };
  });

  // --- Uptime & Notifications ---
  app.get('/api/v1/uptime', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const { scheduleId } = z.object({ scheduleId: z.string().uuid().optional() }).parse(req.query);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      if (scheduleId && !(await c.query('SELECT 1 FROM schedules WHERE id = $1 AND org_id = $2', [scheduleId, auth.orgId])).rowCount) {
        return reply.code(404).send({ error: 'Schedule not found' });
      }
      const res = await c.query(`SELECT * FROM uptime_checks WHERE org_id = $1 AND ($2::uuid IS NULL OR schedule_id = $2)
        ORDER BY checked_at DESC, id DESC LIMIT 100`, [auth.orgId, scheduleId ?? null]);
      return { checks: res.rows };
    });
  });

  app.get('/api/v1/notifications', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100');
      return { notifications: res.rows };
    });
  });

  app.post('/api/v1/notifications/:notificationId/acknowledge', async (req, reply) => {
    const auth = await requireAuth(req, 'finding:triage');
    const { notificationId } = z.object({ notificationId: z.string().uuid() }).parse(req.params);
    const updated = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `UPDATE notifications SET acknowledged_by = $2, acknowledged_at = NOW() WHERE id = $1 RETURNING *`,
        [notificationId, auth.userId],
      );
      return res.rows[0] ?? null;
    });
    if (!updated) return reply.status(404).send({ error: 'Notification not found' });
    return { notification: updated };
  });

  // --- Monitoring Trends Summary ---
  app.get('/api/v1/monitoring/trends', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const uptimeStats = await c.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE ok)::int AS ok_count,
                COALESCE(round(avg(latency_ms))::int, 0) AS avg_latency_ms
         FROM uptime_checks`,
      );
      const runStats = await c.query(
        `SELECT status, count(*)::int AS cnt FROM runs GROUP BY status`,
      );
      const findingStats = await c.query(
        `SELECT lifecycle, count(*)::int AS cnt FROM findings GROUP BY lifecycle`,
      );
      const caseExecStats = await c.query(
        `SELECT status, count(*)::int AS cnt FROM test_case_executions GROUP BY status`,
      );
      return {
        uptime: uptimeStats.rows[0],
        runsByStatus: runStats.rows,
        findingsByLifecycle: findingStats.rows,
        caseExecutionsByStatus: caseExecStats.rows,
      };
    });
  });

  // --- Run-to-Run Comparison & Regression Case Generation ---
  app.get('/api/v1/runs/:runId/compare', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const { runId } = z.object({ runId: z.string().uuid() }).parse(req.params);
    const { baselineRunId } = z.object({ baselineRunId: z.string().uuid() }).parse(req.query);

    const comparison = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const loadRunFindings = async (rid: string) => {
        const r = await c.query('SELECT status FROM runs WHERE id = $1', [rid]);
        if (!r.rows[0]) return null;
        const fRes = await c.query(
          `SELECT DISTINCT f.id, f.fingerprint, f.rule_id, f.lifecycle, f.title
           FROM findings f
           JOIN occurrences o ON o.finding_id = f.id
           WHERE o.run_id = $1`,
          [rid],
        );
        return {
          status: r.rows[0].status as string,
          findings: fRes.rows.map((row) => ({
            findingId: row.id as string,
            fingerprint: row.fingerprint as string,
            ruleId: row.rule_id as string,
            lifecycle: row.lifecycle as z.infer<typeof FindingLifecycleSchema>,
            title: row.title as string,
          })),
        };
      };

      const cur = await loadRunFindings(runId);
      const prev = await loadRunFindings(baselineRunId);
      if (!cur || !prev) return null;
      return compareRunFindings(cur.findings, prev.findings);
    });

    if (!comparison) return reply.status(404).send({ error: 'Run or baseline run not found' });
    return { comparison };
  });

  app.post('/api/v1/findings/:findingId/generate-regression', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const { findingId } = z.object({ findingId: z.string().uuid() }).parse(req.params);
    const { suiteId } = z.object({ suiteId: z.string().uuid() }).parse(req.body);

    const created = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const fRes = await c.query('SELECT * FROM findings WHERE id = $1', [findingId]);
      const f = fRes.rows[0];
      if (!f) return null;

      const recipe = (f.retest_recipe as Record<string, unknown>) ?? {};
      const urls = (f.affected_urls as string[]) ?? [];
      const generated = generateRegressionCaseFromFinding({
        id: f.id as string,
        ruleId: f.rule_id as string,
        category: f.category as string,
        severity: f.severity as 'critical' | 'high' | 'medium' | 'low' | 'info',
        lifecycle: f.lifecycle as z.infer<typeof FindingLifecycleSchema>,
        title: f.title as string,
        retestRecipe: {
          engineId: recipe.engineId as string | undefined,
          ruleId: (recipe.ruleId as string | undefined) ?? (f.rule_id as string),
          targetUrl: (recipe.targetUrl as string | undefined) ?? urls[0] ?? '/',
          profileId: recipe.profileId as string | undefined,
          selector: (recipe.selector as string | null | undefined) ?? null,
          expected: recipe.expected as string | undefined,
        },
      });

      const ins = await c.query(
        `INSERT INTO test_cases (org_id, suite_id, title, case_type, priority, provenance, steps, assertions)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb) RETURNING *`,
        [
          auth.orgId,
          suiteId,
          generated.title,
          generated.caseType,
          generated.priority,
          generated.provenance,
          JSON.stringify(generated.steps),
          JSON.stringify(generated.assertions),
        ],
      );
      return ins.rows[0];
    });

    if (!created) return reply.status(404).send({ error: 'Finding not found' });
    return reply.status(201).send({ testCase: created });
  });

  app.get('/api/v1/test-cases/:caseId/versions', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    const { caseId } = z.object({ caseId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query('SELECT * FROM test_case_versions WHERE case_id = $1 ORDER BY version DESC', [caseId]);
      return { versions: res.rows };
    });
  });

  app.get('/api/v1/test-cases/:caseId/executions', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const { caseId } = z.object({ caseId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      if (!(await c.query('SELECT 1 FROM test_cases WHERE id = $1 AND org_id = $2', [caseId, auth.orgId])).rowCount) {
        return reply.code(404).send({ error: 'Test case not found' });
      }
      const res = await c.query(`SELECT id, case_version, status, duration_ms, executed_at, auth_profile_id
        FROM test_case_executions WHERE case_id = $1 AND org_id = $2 ORDER BY executed_at DESC, id DESC LIMIT 25`, [caseId, auth.orgId]);
      return { executions: res.rows };
    });
  });

  // Phase 4 Endpoints: API Testing, k6 Load Testing, Security & RO DB Checks
  // =========================================================================

  // --- API Testing Workspace ---
  app.get('/api/v1/api-collections', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `SELECT ac.*, p.name AS project_name, e.base_url,
                (SELECT count(*)::int FROM api_requests ar WHERE ar.collection_id = ac.id) AS request_count
         FROM api_collections ac
         JOIN projects p ON p.id = ac.project_id
         JOIN environments e ON e.id = ac.environment_id
         ORDER BY ac.created_at DESC`,
      );
      return { collections: res.rows };
    });
  });

  app.post('/api/v1/api-specs/import', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const body = z
      .object({
        projectId: z.string().uuid(),
        environmentId: z.string().uuid(),
        name: z.string().min(2).max(120),
        specFormat: z.enum(['openapi', 'postman']),
        rawText: z.string().min(2).max(2_000_000),
      })
      .parse(req.body);

    const parsedEndpoints =
      body.specFormat === 'openapi'
        ? parseOpenApiSpec(body.rawText).endpoints.map((ep) => ({
            name: ep.summary || `${ep.method} ${ep.path}`,
            method: ep.method,
            pathOrUrl: ep.path,
            headers: {} as Record<string, string>,
            queryParams: {} as Record<string, string>,
            responseSchema: ep.responseSchema,
          }))
        : parsePostmanCollection(body.rawText).requests.map((r) => ({
            name: r.name,
            method: r.method,
            pathOrUrl: r.url,
            headers: r.headers,
            queryParams: r.queryParams,
            responseSchema: null as Record<string, unknown> | null,
          }));

    const created = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const sRes = await c.query(
        `INSERT INTO api_specs (org_id, project_id, environment_id, name, spec_format, raw_spec, parsed_endpoints, created_by)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) RETURNING id`,
        [auth.orgId, body.projectId, body.environmentId, body.name, body.specFormat, JSON.stringify({ imported: true }), JSON.stringify(parsedEndpoints), auth.userId],
      );
      const colRes = await c.query(
        `INSERT INTO api_collections (org_id, project_id, environment_id, spec_id, name, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [auth.orgId, body.projectId, body.environmentId, sRes.rows[0].id, body.name, auth.userId],
      );
      const collection = colRes.rows[0];

      for (let idx = 0; idx < parsedEndpoints.length; idx++) {
        const ep = parsedEndpoints[idx] as {
          name?: string;
          method: string;
          path?: string;
          pathOrUrl?: string;
          headers?: Record<string, string>;
          queryParams?: Record<string, string>;
          responseSchema?: Record<string, unknown> | null;
        };
        const method = HttpMethodSchema.catch('GET').parse(ep.method);
        await c.query(
          `INSERT INTO api_requests (org_id, collection_id, name, method, path_or_url, headers, query_params, assertions, response_schema, allow_state_change, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,false,$10)`,
          [
            auth.orgId,
            collection.id,
            ep.name ?? `${method} ${ep.path ?? ep.pathOrUrl ?? '/'}`,
            method,
            ep.pathOrUrl ?? ep.path ?? '/',
            JSON.stringify(ep.headers ?? {}),
            JSON.stringify(ep.queryParams ?? {}),
            JSON.stringify([{ type: 'status_equals', target: '', expected: '200' }]),
            ep.responseSchema ? JSON.stringify(ep.responseSchema) : null,
            idx,
          ],
        );
      }
      return { collection, endpointCount: parsedEndpoints.length };
    });
    return reply.status(201).send(created);
  });

  const apiRequestInput = z.object({
    name: z.string().trim().min(1).max(120), method: HttpMethodSchema, pathOrUrl: z.string().trim().min(1).max(2048),
    headers: z.record(z.string(), z.string().max(1024)).default({}), queryParams: z.record(z.string(), z.string().max(1024)).default({}),
    body: z.unknown().nullable().default(null),
    assertions: z.array(ApiAssertionSchema).min(1).max(20).default([{ type: 'status_equals', target: '', expected: '200' }]),
    allowStateChange: z.boolean().default(false),
  }).strict().superRefine((body, ctx) => {
    const fields = JSON.stringify([body.headers, body.queryParams, body.body, body.assertions]);
    let url: URL | undefined;
    try { url = new URL(body.pathOrUrl, 'http://127.0.0.1'); } catch { /* Report through validation below. */ }
    if (!url || !['http:', 'https:'].includes(url.protocol)) {
      ctx.addIssue({ code: 'custom', path: ['pathOrUrl'], message: 'Use an HTTP path or URL.' });
    }
    if ((url && redactUrl(url.href) !== url.href) || redactText(fields) !== fields ||
        Object.keys(body.headers).some((header) => /authorization|cookie|token|secret|api[-_]?key/i.test(header))) {
      ctx.addIssue({ code: 'custom', message: 'Keep credentials out of the request editor.' });
    }
  });

  function apiRequestView(row: Record<string, unknown>) {
    return { ...row, path_or_url: redactText(redactUrl(String(row.path_or_url))), headers: redactHeaders(row.headers as Record<string, string>),
      query_params: JSON.parse(redactText(JSON.stringify(row.query_params ?? {}))),
      body: JSON.parse(redactText(JSON.stringify(row.body ?? null))), assertions: JSON.parse(redactText(JSON.stringify(row.assertions ?? []))) };
  }

  app.get('/api/v1/api-collections/:collectionId/requests', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    const { collectionId } = z.object({ collectionId: z.string().uuid() }).parse(req.params);
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query('SELECT * FROM api_requests WHERE collection_id = $1 ORDER BY sort_order ASC, created_at ASC', [collectionId]);
      return { requests: res.rows.map(apiRequestView) };
    });
  });

  app.post('/api/v1/api-collections/:collectionId/requests', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const { collectionId } = z.object({ collectionId: z.string().uuid() }).parse(req.params);
    const body = apiRequestInput.parse(req.body);

    const created = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `INSERT INTO api_requests (org_id, collection_id, name, method, path_or_url, headers, query_params, body, assertions, allow_state_change)
         SELECT org_id,id,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10 FROM api_collections WHERE org_id = $1 AND id = $2 RETURNING *`,
        [
          auth.orgId,
          collectionId,
          body.name,
          body.method,
          body.pathOrUrl,
          JSON.stringify(body.headers),
          JSON.stringify(body.queryParams),
          body.body !== null ? JSON.stringify(body.body) : null,
          JSON.stringify(body.assertions),
          body.allowStateChange,
        ],
      );
      return res.rows[0];
    });
    return created ? reply.status(201).send({ request: apiRequestView(created) }) : reply.code(404).send({ error: 'API collection not found' });
  });

  app.put('/api/v1/api-requests/:requestId', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const { requestId } = z.object({ requestId: z.string().uuid() }).parse(req.params);
    const body = apiRequestInput.parse(req.body);
    const { rows: [request] } = await withTenantTx(pool, auth.orgId, auth.userId, (c) => c.query(
      `UPDATE api_requests AS ar SET name = $3, method = $4, path_or_url = $5, headers = $6::jsonb, query_params = $7::jsonb,
          body = $8::jsonb, assertions = $9::jsonb, allow_state_change = $10
       FROM api_collections col WHERE ar.id = $1 AND ar.org_id = $2 AND col.id = ar.collection_id AND col.org_id = ar.org_id RETURNING ar.*`,
      [requestId, auth.orgId, body.name, body.method, body.pathOrUrl, JSON.stringify(body.headers), JSON.stringify(body.queryParams),
        JSON.stringify(body.body), JSON.stringify(body.assertions), body.allowStateChange],
    ));
    return request ? { request: apiRequestView(request) } : reply.code(404).send({ error: 'API request not found' });
  });

  app.get('/api/v1/api-requests/:requestId/executions', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const { requestId } = z.object({ requestId: z.string().uuid() }).parse(req.params);
    const data = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const existing = await c.query('SELECT id FROM api_requests WHERE id = $1 AND org_id = $2', [requestId, auth.orgId]);
      if (!existing.rowCount) return null;
      return (await c.query(`SELECT id, status, status_code, latency_ms, executed_at, sanitized_request, sanitized_response, assertion_results
        FROM api_executions WHERE request_id = $1 AND org_id = $2 ORDER BY executed_at DESC, id LIMIT 50`, [requestId, auth.orgId])).rows.map((execution) => ({
        ...execution, sanitized_response: { ...execution.sanitized_response, bodyPreview: redactText(execution.sanitized_response?.bodyPreview ?? '') },
      }));
    });
    return data ? { executions: data } : reply.code(404).send({ error: 'API request not found' });
  });

  app.post('/api/v1/api-requests/:requestId/run', async (req, reply) => {
    const auth = await requireAuth(req, 'run:start');
    const { requestId } = z.object({ requestId: z.string().uuid() }).parse(req.params);

    const meta = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `SELECT ar.*, e.base_url, ta.allowed_origins, ta.allowed_paths, ta.allow_private_network
         FROM api_requests ar
         JOIN api_collections ac ON ac.id = ar.collection_id AND ac.org_id = ar.org_id
         JOIN environments e ON e.id = ac.environment_id AND e.org_id = ac.org_id AND e.project_id = ac.project_id
         JOIN target_authorizations ta ON ta.environment_id = e.id AND ta.org_id = e.org_id AND ta.project_id = e.project_id
         WHERE ar.id = $1 ORDER BY ta.approved_at DESC, ta.id LIMIT 1`,
        [requestId],
      );
      return res.rows[0] ?? null;
    });
    if (!meta) return reply.status(404).send({ error: 'API request not found' });

    const targetUrl = (meta.path_or_url as string).startsWith('http')
      ? (meta.path_or_url as string)
      : `${(meta.base_url as string).replace(/\/$/, '')}${(meta.path_or_url as string).startsWith('/') ? '' : '/'}${meta.path_or_url as string}`;

    const out = await executeApiRequest({
      method: HttpMethodSchema.parse(meta.method),
      url: targetUrl,
      headers: (meta.headers as Record<string, string>) ?? {},
      queryParams: (meta.query_params as Record<string, string>) ?? {},
      body: meta.body,
      assertions: (meta.assertions as unknown[]).map((a) => ApiAssertionSchema.parse(a)),
      allowStateChange: Boolean(meta.allow_state_change),
      egressPolicy: {
        allowedOrigins: meta.allowed_origins as string[],
        allowedPathGroups: [meta.allowed_paths as string[]],
        allowPrivateTargets: Boolean(meta.allow_private_network),
        allowedLocalOrigins,
      },
    });

    const recorded = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `INSERT INTO api_executions
         (org_id, collection_id, request_id, status, status_code, latency_ms, sanitized_request, sanitized_response, assertion_results, executed_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10) RETURNING *`,
        [
          auth.orgId,
          meta.collection_id,
          requestId,
          out.status,
          out.statusCode,
          out.latencyMs,
          JSON.stringify(out.sanitizedRequest),
          JSON.stringify(out.sanitizedResponse),
          JSON.stringify(out.assertionResults),
          auth.userId,
        ],
      );
      return res.rows[0];
    });
    return { execution: recorded };
  });

  app.get('/api/v1/api-collections/:collectionId/export-postman', async (req, reply) => {
    const auth = await requireAuth(req, 'report:export');
    const { collectionId } = z.object({ collectionId: z.string().uuid() }).parse(req.params);
    const data = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const col = await c.query('SELECT name FROM api_collections WHERE id = $1', [collectionId]);
      if (!col.rows[0]) return null;
      const reqs = await c.query('SELECT * FROM api_requests WHERE collection_id = $1 ORDER BY sort_order ASC', [collectionId]);
      return { name: col.rows[0].name as string, reqs: reqs.rows };
    });
    if (!data) return reply.status(404).send({ error: 'Collection not found' });

    const exported = exportPostmanCollection(
      data.name,
      data.reqs.map((r) => ({
        name: r.name as string,
        method: HttpMethodSchema.parse(r.method),
        url: r.path_or_url as string,
        headers: (r.headers as Record<string, string>) ?? {},
        queryParams: (r.query_params as Record<string, string>) ?? {},
        body: r.body,
      })),
    );
    return reply.header('Content-Type', 'application/json; charset=utf-8').send(JSON.stringify(exported, null, 2));
  });

  // Use one current grant for the project and environment, including during schedule admission.
  async function fixtureTarget(c: PoolClient, orgId: string, projectId: string, environmentId: string, requested?: string) {
    const { rows: [grant] } = await c.query(
      `SELECT ta.allowed_origins, ta.allowed_paths, ta.allow_private_network, e.base_url
       FROM target_authorizations ta
       JOIN environments e ON e.id = ta.environment_id AND e.project_id = ta.project_id AND e.org_id = ta.org_id
       JOIN organizations o ON o.id = ta.org_id AND NOT o.is_suspended
       WHERE ta.org_id = $1 AND ta.project_id = $2 AND ta.environment_id = $3
       ORDER BY ta.approved_at DESC, ta.id LIMIT 1 FOR SHARE OF ta, e`, [orgId, projectId, environmentId],
    );
    if (!grant) throw Object.assign(new Error('Target authorization not found'), { statusCode: 404 });
    const paths = z.array(z.string().regex(/^\/(?!\/)[^?#]*$/)).min(1).safeParse(grant.allowed_paths);
    const origins = z.array(z.string()).safeParse(grant.allowed_origins);
    if (!paths.success || !origins.success || grant.allow_private_network !== true) {
      throw Object.assign(new Error('Explicit local fixture authorization is required.'), { statusCode: 409 });
    }
    const policy = {
      allowedOrigins: origins.data.filter(origin => allowedLocalOrigins.includes(origin) &&
        ['127.0.0.1', 'localhost'].includes(new URL(origin).hostname)),
      allowedPathGroups: [paths.data],
      allowPrivateTargets: true,
      allowedLocalOrigins,
    };
    const target = await validateTargetUrl(requested ?? grant.base_url, policy);
    if (!target.ok || target.url.search || target.url.hash || isDestructiveUrl(target.url)) {
      throw Object.assign(new Error('Use an approved local fixture URL without a query or fragment.'), { statusCode: 409 });
    }
    return { targetUrl: target.url.toString(), policy };
  }

  async function requireFixtureTarget(auth: AuthContext, projectId: string, environmentId: string, requested?: string) {
    return withTenantTx(pool, auth.orgId, auth.userId, (c) =>
      fixtureTarget(c, auth.orgId, projectId, environmentId, requested));
  }

  // --- Load profiles are configuration only. No workload dispatch. ---
  app.get('/api/v1/load-tests/status', async (req) => {
    await requireAuth(req, 'project:read');
    const k6 = await detectK6Available();
    return { k6, executionEnabled: false, probeOnly: true };
  });

  app.get('/api/v1/load-tests/configs', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const configs = await c.query('SELECT * FROM load_test_configs ORDER BY created_at DESC');
      const runs = await c.query('SELECT * FROM load_test_runs ORDER BY started_at DESC LIMIT 50');
      return { configs: configs.rows, runs: runs.rows };
    });
  });

  app.post('/api/v1/load-tests/configs', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const body = z
      .object({
        projectId: z.string().uuid(),
        environmentId: z.string().uuid(),
        name: z.string().min(2).max(120),
        targetUrl: z.string().url(),
        method: z.enum(['GET', 'HEAD']).default('GET'),
        vus: z.number().int().min(1).max(100).default(5),
        durationSeconds: z.number().int().min(1).max(300).default(10),
        p95ThresholdMs: z.number().int().min(50).default(1000),
      })
      .parse(req.body);

    const { targetUrl } = await requireFixtureTarget(auth, body.projectId, body.environmentId, body.targetUrl);
    const cfg = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `INSERT INTO load_test_configs (org_id, project_id, environment_id, name, target_url, method, vus, duration_seconds, p95_threshold_ms, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [auth.orgId, body.projectId, body.environmentId, body.name, targetUrl, body.method, body.vus, body.durationSeconds, body.p95ThresholdMs, auth.userId],
      );
      return res.rows[0];
    });
    return reply.status(201).send({ config: cfg });
  });

  app.post('/api/v1/load-tests/configs/:configId/run', async (req, reply) => {
    const auth = await requireAuth(req, 'run:start');
    const { configId } = z.object({ configId: z.string().uuid() }).parse(req.params);

    const config = await withTenantTx(pool, auth.orgId, auth.userId, (c) => c.query(
      'SELECT id FROM load_test_configs WHERE id = $1 AND org_id = $2', [configId, auth.orgId],
    ));
    if (!config.rowCount) return reply.status(404).send({ error: 'Load config not found' });
    return reply.code(409).send({ error: 'Platform load execution requires a qualified isolated runner.' });
  });

  // --- Security Testing Workspace ---
  app.get('/api/v1/security/tools', async (req) => {
    await requireAuth(req, 'project:read');
    const tools = await detectSecurityTools();
    return { tools, executionEnabled: false, probeOnly: true };
  });

  app.get('/api/v1/security/scans', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const scans = await c.query('SELECT * FROM security_scans ORDER BY started_at DESC LIMIT 50');
      const findings = await c.query('SELECT * FROM security_findings ORDER BY created_at DESC LIMIT 200');
      return { scans: scans.rows, findings: findings.rows };
    });
  });

  app.post('/api/v1/security/scans', async (req, reply) => {
    const auth = await requireAuth(req, 'run:start');
    const body = z
      .object({
        projectId: z.string().uuid(),
        environmentId: z.string().uuid(),
        profile: SecurityProfileSchema,
        targetUrl: z.string().url().optional(),
        repoPath: z.string().optional(),
      })
      .parse(req.body);

    if (body.profile !== 'passive_baseline' || body.repoPath !== undefined) {
      return reply.code(409).send({ error: 'This edition supports passive fixture checks only.' });
    }
    const { targetUrl, policy } = await requireFixtureTarget(auth, body.projectId, body.environmentId, body.targetUrl);
    const scanOut = await runPassiveSecurityBaseline(targetUrl, policy);

    const saved = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const toolsUsed = ['passive_http'];
      const scanStatus = scanOut.status === 'blocked_ssrf' ? 'blocked_unauthorized' : scanOut.status;
      const sRes = await c.query(
        `INSERT INTO security_scans (org_id, project_id, environment_id, profile, target_url, repo_path, status, tools_used, limitations, ended_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,NOW()) RETURNING *`,
        [
          auth.orgId,
          body.projectId,
          body.environmentId,
          body.profile,
          targetUrl,
          null,
          scanStatus,
          JSON.stringify(toolsUsed),
          scanOut.limitation,
        ],
      );
      const scan = sRes.rows[0];

      for (const f of scanOut.findings) {
        const fp = createHash('sha256').update(`${f.ruleId}|${f.url}`).digest('hex').slice(0, 32);
        await c.query(
          `INSERT INTO security_findings (org_id, scan_id, project_id, fingerprint, title, severity, confidence, scanner_id, rule_id, cwe_id, cve_id, affected_target, evidence, remediation)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            auth.orgId,
            scan.id,
            body.projectId,
            fp,
            f.title,
            f.severity,
            f.confidence,
            toolsUsed[0] ?? 'passive_http',
            f.ruleId,
            f.cweId ?? null,
            null,
            f.url,
            f.evidence,
            f.remediation,
          ],
        );
      }
      return { scan, findingCount: scanOut.findings.length };
    });

    return reply.status(201).send(saved);
  });

  app.get('/api/v1/security/scans/:scanId/sarif', async (req, reply) => {
    const auth = await requireAuth(req, 'report:export');
    const { scanId } = z.object({ scanId: z.string().uuid() }).parse(req.params);
    const data = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const sRes = await c.query('SELECT * FROM security_scans WHERE id = $1', [scanId]);
      if (!sRes.rows[0]) return null;
      const fRes = await c.query('SELECT * FROM security_findings WHERE scan_id = $1', [scanId]);
      return { scan: sRes.rows[0], findings: fRes.rows };
    });
    if (!data) return reply.status(404).send({ error: 'Security scan not found' });

    const sarif = exportSecuritySarif(
      {
        toolName: 'qa-platform-security',
        toolVersion: '1.0.0',
      },
      data.findings.map((f) => ({
        ruleId: f.rule_id as string,
        title: f.title as string,
        description: f.evidence as string,
        severity: f.severity as 'critical' | 'high' | 'medium' | 'low' | 'info',
        cweId: (f.cwe_id as string | null) ?? null,
        url: f.affected_target as string,
        remediation: f.remediation as string,
      })),
    );
    return reply.header('Content-Type', 'application/sarif+json; charset=utf-8').send(sarif);
  });

  // --- Read-Only Database Testing Foundations ---
  app.get('/api/v1/db-checks', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    return withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const conns = await c.query('SELECT id, project_id, name, db_kind, read_only_enforced, created_at FROM db_connections ORDER BY created_at DESC');
      const checks = await c.query('SELECT * FROM db_validation_checks ORDER BY created_at DESC');
      const execs = await c.query('SELECT * FROM db_check_executions ORDER BY executed_at DESC LIMIT 50');
      return { connections: conns.rows, checks: checks.rows, executions: execs.rows };
    });
  });

  app.post('/api/v1/db-connections', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const body = z
      .object({
        projectId: z.string().uuid(),
        name: z.string().min(2).max(100),
        dsn: z.string().min(10),
      })
      .parse(req.body);

    const enc = encryptSecret(body.dsn, requireMasterSecret());
    const conn = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `INSERT INTO db_connections (org_id, project_id, name, db_kind, encrypted_dsn, read_only_enforced)
         VALUES ($1,$2,$3,'postgres',$4,true)
         RETURNING id, project_id, name, db_kind, read_only_enforced, created_at`,
        [auth.orgId, body.projectId, body.name, enc],
      );
      return res.rows[0];
    });
    return reply.status(201).send({ connection: conn });
  });

  app.post('/api/v1/db-checks', async (req, reply) => {
    const auth = await requireAuth(req, 'project:write');
    const body = z
      .object({
        connectionId: z.string().uuid(),
        name: z.string().min(2).max(120),
        sqlQuery: z.string().min(6).max(4000),
        expectedAssertion: z.object({
          minRows: z.number().int().min(0).optional(),
          maxRows: z.number().int().min(0).optional(),
          exactRows: z.number().int().min(0).optional(),
        }),
      })
      .parse(req.body);

    const v = validateReadOnlySql(body.sqlQuery);
    if (!v.ok) {
      return reply.status(400).send({ error: `SQL rejected by read-only policy: ${v.reason}` });
    }

    const chk = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `INSERT INTO db_validation_checks (org_id, connection_id, name, sql_query, expected_assertion)
         VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING *`,
        [auth.orgId, body.connectionId, body.name, body.sqlQuery, JSON.stringify(body.expectedAssertion)],
      );
      return res.rows[0];
    });
    return reply.status(201).send({ check: chk });
  });

  app.post('/api/v1/db-checks/:checkId/run', async (req, reply) => {
    const auth = await requireAuth(req, 'run:start');
    const { checkId } = z.object({ checkId: z.string().uuid() }).parse(req.params);

    const meta = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `SELECT dc.encrypted_dsn, dvc.sql_query, dvc.expected_assertion
         FROM db_validation_checks dvc
         JOIN db_connections dc ON dc.id = dvc.connection_id
         WHERE dvc.id = $1`,
        [checkId],
      );
      return res.rows[0] ?? null;
    });
    if (!meta) return reply.status(404).send({ error: 'DB check not found' });

    const dsn = decryptSecret(meta.encrypted_dsn as string, requireMasterSecret());
    const out = await executeReadOnlyDbCheck(
      dsn,
      meta.sql_query as string,
      (meta.expected_assertion as { minRows?: number; maxRows?: number; exactRows?: number }) ?? {},
    );

    const recorded = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `INSERT INTO db_check_executions (org_id, check_id, status, row_count, sanitized_sample, duration_ms, error_message)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7) RETURNING *`,
        [auth.orgId, checkId, out.status, out.rowCount ?? null, JSON.stringify(out.sanitizedSample ?? []), out.durationMs, out.errorMessage ?? null],
      );
      return res.rows[0];
    });
    return { execution: recorded };
  });

  // =========================================================================
  // Native dispatch is deliberately denied without loading device adapters.
  app.post('/api/v1/mobile/suites/:suiteId/run', async (req, reply) => {
    await requireAuth(req, 'run:start');
    return reply.code(409).send({ error: 'Native device dispatch is disabled in this edition.' });
  });

  async function readCapabilityRegistry(req: FastifyRequest) {
    const auth = await requireAuth(req, 'project:read');
    const [k6Status, secTools, runners] = await Promise.all([
      detectK6Available().catch(() => ({ available: false, version: null })),
      detectSecurityTools().catch(() => [] as Array<{ tool: string; available: boolean; version: string | null }>),
      withTenantTx(pool, auth.orgId, auth.userId, (c) => listAuditRunners(c, auth.orgId)),
    ]);

    const checkedAt = new Date().toISOString();
    const eligible = runners.filter((runner) => runner.eligible);
    const canDiscover = eligible.some((runner) => runner.capabilities.includes('playwright_chromium'));
    const profiles = ['chromium', 'firefox', 'webkit'] as const;
    const runnerByCapability = new Map<string, { runnerIds: string[]; auditBrowsers: string[]; versions: string[] }>();
    const runnerProbe = (engineId: z.infer<typeof EngineIdSchema>) => {
      const adapter = ENGINE_REGISTRY[engineId];
      if (engineId === 'sitespeed_perf') {
        runnerByCapability.set('sitespeed_docker', { runnerIds: [], auditBrowsers: [], versions: [] });
        return { available: false, version: null, qualification: 'implemented_pending_binary' as const,
          lastVerificationResult: 'No qualified Sitespeed.io runner. Playwright CDP/HAR is a separate capability.' };
      }
      const auditBrowsers = canDiscover ? profiles.filter((browser) => supportsAuditEngine(eligible, engineId, { browser, isMobile: false })) : [];
      const matching = eligible.filter((runner) => auditBrowsers.some((browser) => supportsAuditEngine([runner], engineId, { browser, isMobile: false })));
      runnerByCapability.set(engineId, { auditBrowsers, runnerIds: matching.map((runner) => runner.id), versions: [...new Set(matching
        .flatMap((runner) => runner.capabilities.filter((capability) => auditBrowsers.some((browser) => capability.startsWith(`browser_version:${browser}:`)))))] });
      const available = auditBrowsers.length > 0;
      return {
        available,
        version: available ? `Adapter ${adapter.version}` : null,
        executableHealth: 'unverified' as const,
        lastVerificationResult: available
          ? `Required capabilities reported by ${matching.length} online ${matching.length === 1 ? 'runner' : 'runners'}.`
          : canDiscover ? `No eligible runner reported ${adapter.capabilities().join(', ')} for a supported browser.` : 'No eligible runner supports Chromium discovery.',
      };
    };
    const activeSecTools = secTools.filter((t) => ['zap', 'nuclei', 'trivy'].includes(t.tool) && t.available);
    const anyActiveSec = activeSecTools.length > 0;
    const auditPassive = runnerProbe('passive_security');
    const registry = buildExtendedCapabilityRegistry({
      playwrightHealth: runnerProbe('playwright_health'),
      htmlSeo: runnerProbe('html_seo'),
      brokenLinks: runnerProbe('broken_links'),
      axeA11y: runnerProbe('axe_a11y'),
      lighthouse: runnerProbe('lighthouse'),
      responsiveDom: runnerProbe('responsive_dom'),
      playwrightCdpHar: runnerProbe('playwright_cdp_har'),
      sitespeedDocker: runnerProbe('sitespeed_perf'),
      visualRegression: runnerProbe('visual_regression'),
      functionalPlaywright: localDependencyProbe('playwright'),
      httpApi: { available: true, version: '1.0.0', executableHealth: 'unverified',
        lastVerificationResult: 'The local HTTP adapter is loaded. This check sends no requests.' },
      roPostgres: localDependencyProbe('pg'),
      passiveSecurity: { available: true, version: '1.0.0',
        lastVerificationResult: `Read-only baseline on the API host. ${auditPassive.lastVerificationResult}` },
      k6Load: {
        available: false,
        installed: k6Status.available,
        blockedByAuthorization: true,
        version: k6Status.version,
        qualification: 'unavailable',
        lastVerificationResult: k6Status.available ? 'k6 detected. Load execution is disabled.' : 'k6 version probe did not detect a usable binary.',
      },
      zapNucleiTrivy: {
        available: false,
        installed: anyActiveSec,
        blockedByAuthorization: true,
        version: activeSecTools[0]?.version ?? null,
        qualification: 'unavailable',
        lastVerificationResult: anyActiveSec ? 'Local scanner version detected. Scanner execution is disabled.' : 'Optional scanner binaries were not detected.',
      },
      mcpServer: { available: true, version: '1.0.0' },
    });

    return { runners, tools: secTools, registry: registry.map(({ licenseSpdx: _license, resourceRequirements: _estimate, ...entry }) => ({
      ...entry,
      checkedAt,
      probeScope: entry.id === 'passive_security' ? 'api_host_and_tenant_runner' : runnerByCapability.has(entry.id) ? 'tenant_runner' : 'api_host',
      ...(runnerByCapability.get(entry.id) ?? { runnerIds: [], versions: [] }),
    })) };
  }

  app.get('/api/v1/capabilities/registry', async (req) => readCapabilityRegistry(req));
  app.get('/api/v1/capabilities', async (req) => {
    const { registry } = await readCapabilityRegistry(req);
    const capabilities = registry.map((entry) => ({
      id: entry.id,
      name: entry.name,
      phase: entry.phase,
      state: entry.available ? 'available' : 'unavailable',
      version: entry.installedVersion,
      reason: entry.lastVerificationResult,
      requiresApiKey: false,
    }));
    return { capabilities };
  });

  app.post('/api/v1/mcp/rpc', async (req) => {
    const auth = await requireAuth(req, 'project:read');
    const allowWriteHeader = req.headers['x-mcp-allow-write'] === 'true';
    const canWrite = allowWriteHeader && hasPermission(auth.role, 'run:start');
    return handleMcpJsonRpc(
      pool,
      {
        orgId: auth.orgId,
        userId: auth.userId,
        role: auth.role,
        readOnly: !canWrite,
      },
      req.body,
    );
  });

  app.post('/api/v1/tenant/invitations', async (req, reply) => {
    const auth = await requireAuth(req, 'org:manage_members');
    const body = z
      .object({
        email: z.string().email(),
        role: z.enum(['org_admin', 'qa_manager', 'qa_engineer', 'developer', 'viewer']),
        expiresInHours: z.number().int().min(1).max(168).default(48),
      })
      .parse(req.body);

    const token = generateOpaqueToken(24);
    const tokenHash = hashToken(token);
    const invitation = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const res = await c.query(
        `INSERT INTO tenant_invitations (org_id, email, role, token_hash, invited_by, expires_at)
         VALUES ($1,$2,$3,$4,$5, NOW() + make_interval(hours => $6))
         RETURNING id, org_id, email, role, expires_at, created_at`,
        [auth.orgId, body.email.toLowerCase().trim(), body.role, tokenHash, auth.userId, body.expiresInHours],
      );
      return res.rows[0];
    });
    return reply.code(201).send({ invitation, inviteToken: token });
  });

  app.get('/api/v1/metrics/prometheus', async (req, reply) => {
    const auth = await requireAuth(req, 'audit:read');
    const lines = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const { rows } = await c.query<{ state: string; count: number }>(
        'SELECT state, count(*)::int AS count FROM jobs WHERE org_id = $1 GROUP BY state', [auth.orgId],
      );
      const counts = new Map(rows.map(({ state, count }) => [state, count]));
      const runners = await listReadyAuditRunners(c, auth.orgId);
      return [
        '# HELP qa_jobs_total Current organization jobs by worker state',
        '# TYPE qa_jobs_total gauge',
        ...['pending', 'leased', 'executing', 'succeeded', 'failed', 'skipped', 'cancelled', 'lease_expired']
          .map(state => `qa_jobs_total{status="${state}"} ${counts.get(state) ?? 0}`),
        '# HELP qa_runners_active Eligible runners for this organization',
        '# TYPE qa_runners_active gauge',
        `qa_runners_active ${runners.length}`,
        '',
      ].join('\n');
    });
    return reply.header('Cache-Control', 'private, no-store')
      .header('Content-Type', 'text/plain; version=0.0.4').send(lines);
  });

  return { app, pool, evidenceStore };
}

const isMain = process.argv[1]?.endsWith('server.ts') || process.argv[1]?.endsWith('server.js');
if (isMain) {
  loadEnvIfNeeded().then(async () => {
    const { app } = createApiApp();
    const host = process.env.API_HOST ?? '127.0.0.1';
    const port = Number(process.env.API_PORT ?? 14000);
    await app.listen({ host, port });
    console.log(`QA Platform API listening on http://${host}:${port}`);
  });
}

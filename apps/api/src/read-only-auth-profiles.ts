import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { READ_ONLY_AUTH_CAPABILITY, ReadOnlySessionSchema, type ReadOnlySession } from '@qa/contracts';
import { withTenantTx, type Pool } from '@qa/db';
import { isApprovedSessionPage, validateTargetUrl, verifyReadOnlySession, type AuthorizedReadOnlySession } from '@qa/discovery';
import { z } from 'zod';

type Principal = { orgId: string; userId: string };
type Auth = (request: FastifyRequest, permission: 'project:read' | 'target_authz:write') => Promise<Principal>;

const profileContext = z.object({ projectId: z.string().uuid(), environmentId: z.string().uuid() });
const profileInput = profileContext.merge(ReadOnlySessionSchema).extend({ name: z.string().trim().min(2).max(80) }).strict();
const leaseInput = z.object({ orgId: z.string().uuid(), runnerId: z.string().uuid(), jobId: z.string().uuid(), leaseToken: z.string().uuid(),
  generation: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
const replacementInput = ReadOnlySessionSchema.pick({ cookieValue: true, expiresAt: true }).strict();
const sessionPurpose = 'managed_readonly_cookie_v1';

function sessionGeneration(ciphertext: string): string { return createHash('sha256').update(ciphertext).digest('hex'); }

function isValidExpiry(expiresAt: string): boolean {
  const remainingMs = Date.parse(expiresAt) - Date.now();
  return remainingMs > 0 && remainingMs <= 24 * 3600_000;
}

function vaultKey() {
  const secret = process.env.QA_AUTH_PROFILE_KEY ?? process.env.SESSION_SECRET;
  return secret && secret.length >= 32 ? createHash('sha256').update('qa-read-only-profile-v1\0').update(secret).digest() : null;
}

export function hasReadOnlyProfileVault(): boolean { return vaultKey() !== null; }

function associatedData(id: string, org: string, project: string, environment: string): Buffer {
  return Buffer.from(JSON.stringify([id, org, project, environment]));
}

function sealSession(session: ReadOnlySession, key: Buffer, aad: Buffer): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const bytes = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString('base64');
}

function openSession(sealed: string, key: Buffer, aad: Buffer): ReadOnlySession {
  const data = Buffer.from(sealed, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  cipher.setAAD(aad);
  cipher.setAuthTag(data.subarray(12, 28));
  return ReadOnlySessionSchema.parse(JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8')));
}

export async function loadExactFunctionalSession(pool: Pool, auth: Principal, projectId: string, environmentId: string,
  authorizationId: string, profileId: string, allowedLocalOrigins: string[]): Promise<AuthorizedReadOnlySession | undefined> {
  const key = vaultKey();
  if (!key) return undefined;
  const readBinding = () => withTenantTx(pool, auth.orgId, auth.userId, async (c) => (await c.query<{ sealed_session: string; session_origin: string }>(
    `SELECT sealed_session, session_origin FROM credentials_refs cr
     WHERE org_id = $1 AND project_id = $2 AND environment_id = $3 AND authorization_id = $4 AND id = $5
       AND secret_vault_ref = $6 AND revoked_at IS NULL AND sealed_session IS NOT NULL AND session_expires_at > clock_timestamp()
       AND authorization_id = (SELECT ta.id FROM target_authorizations ta WHERE ta.org_id = cr.org_id
         AND ta.project_id = cr.project_id AND ta.environment_id = cr.environment_id ORDER BY approved_at DESC, id LIMIT 1)`,
    [auth.orgId, projectId, environmentId, authorizationId, profileId, sessionPurpose],
  )).rows[0]);
  const binding = await readBinding();
  if (!binding || !allowedLocalOrigins.includes(binding.session_origin)) return undefined;
  try {
    const session = openSession(binding.sealed_session, key, associatedData(profileId, auth.orgId, projectId, environmentId));
    if (session.origin !== binding.session_origin) return undefined;
    return { ...session, expiresAt: new Date(Math.min(Date.parse(session.expiresAt), Date.now() + 90000)).toISOString(),
      authorizeRequest: async () => (await readBinding())?.sealed_session === binding.sealed_session,
    };
  } catch { return undefined; }
}

export function registerReadOnlyAuthProfiles(app: FastifyInstance, pool: Pool, requireAuth: Auth, allowedLocalOrigins: string[]) {
  app.get('/api/v1/auth-profiles', async (req, reply) => {
    const auth = await requireAuth(req, 'project:read');
    const match = profileContext.parse(req.query);
    const profiles = await withTenantTx(pool, auth.orgId, auth.userId, async (client) => (await client.query(
      `SELECT id, role_label AS name, session_origin AS origin, approved_pages AS "approvedPages",
              session_expires_at AS "expiresAt", revoked_at AS "revokedAt"
       FROM credentials_refs WHERE org_id = $1 AND project_id = $2 AND environment_id = $3 AND secret_vault_ref = $4
       ORDER BY created_at DESC LIMIT 100`, [auth.orgId, match.projectId, match.environmentId, sessionPurpose],
    )).rows);
    return reply.header('Cache-Control', 'no-store').send({ profiles });
  });

  app.post('/api/v1/auth-profiles', async (req, reply) => {
    const auth = await requireAuth(req, 'target_authz:write');
    const { projectId, environmentId, name, ...session } = profileInput.parse(req.body);
    const key = vaultKey();
    if (!key) return reply.code(503).send({ error: 'The local authentication vault key is unavailable.' });
    const verificationUrl = new URL(session.verificationUrl);
    if (!isValidExpiry(session.expiresAt) || !allowedLocalOrigins.includes(session.origin) ||
        !isApprovedSessionPage(verificationUrl, session.origin, session.approvedPages) ||
        session.approvedPages.some((path) => path.includes('//') || new URL(path, session.origin).pathname !== path)) {
      return reply.code(400).send({ error: 'Use approved loopback pages and a session expiry within 24 hours.' });
    }
    const id = randomUUID();
    const profile = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => {
      const { rows: [policy] } = await c.query(`SELECT ta.id, ta.allowed_origins, ta.allowed_paths, ta.allow_private_network, e.base_url
        FROM target_authorizations ta JOIN environments e ON e.id = ta.environment_id AND e.org_id = ta.org_id AND e.project_id = ta.project_id
        WHERE ta.org_id = $1 AND ta.project_id = $2 AND ta.environment_id = $3
        ORDER BY ta.approved_at DESC, ta.id LIMIT 1 FOR SHARE OF ta, e`, [auth.orgId, projectId, environmentId]);
      if (!policy || new URL(String(policy.base_url)).origin !== session.origin) return null;
      const egress = { allowedOrigins: policy.allowed_origins as string[], allowedPathGroups: [policy.allowed_paths as string[]],
        allowPrivateTargets: Boolean(policy.allow_private_network), allowedLocalOrigins };
      for (const path of session.approvedPages) {
        const url = new URL(path, session.origin);
        if (!isApprovedSessionPage(url, session.origin, session.approvedPages) || !(await validateTargetUrl(url.href, egress)).ok) return null;
      }
      const { rows } = await c.query(`INSERT INTO credentials_refs
        (id, org_id, project_id, environment_id, role_label, auth_mode, secret_vault_ref, sealed_session,
         session_origin, approved_pages, session_expires_at, authorization_id)
        VALUES ($1,$2,$3,$4,$5,'storage_state_ref',$6,$7,$8,$9::jsonb,$10,$11)
        RETURNING id, role_label AS name, session_origin AS origin, approved_pages AS "approvedPages", session_expires_at AS "expiresAt"`,
      [id, auth.orgId, projectId, environmentId, name, sessionPurpose,
        sealSession(session, key, associatedData(id, auth.orgId, projectId, environmentId)), session.origin,
        JSON.stringify(session.approvedPages), session.expiresAt, policy.id]);
      return rows[0];
    });
    return profile ? reply.code(201).header('Cache-Control', 'no-store').send({ profile })
      : reply.code(403).send({ error: 'The profile pages are outside this environment authorization.' });
  });

  app.post('/api/v1/auth-profiles/:id/rotate', async (req, reply) => {
    const auth = await requireAuth(req, 'target_authz:write');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const replacement = replacementInput.parse(req.body);
    if (!isValidExpiry(replacement.expiresAt)) return reply.code(400).send({ error: 'Use a replacement expiry within 24 hours.' });
    const key = vaultKey();
    if (!key) return reply.code(503).send({ error: 'The local authentication vault key is unavailable.' });
    const scope = [id, auth.orgId, sessionPurpose];
    const { rows: [binding] } = await withTenantTx(pool, auth.orgId, auth.userId, (c) => c.query(
      `SELECT cr.project_id, cr.environment_id, cr.sealed_session, ta.allowed_origins, ta.allowed_paths, ta.allow_private_network
       FROM credentials_refs cr JOIN target_authorizations ta ON ta.id = cr.authorization_id AND ta.org_id = cr.org_id
       WHERE cr.id = $1 AND cr.org_id = $2 AND secret_vault_ref = $3 AND revoked_at IS NULL AND sealed_session IS NOT NULL
         AND ta.id = (SELECT latest.id FROM target_authorizations latest WHERE latest.org_id = cr.org_id
           AND latest.project_id = cr.project_id AND latest.environment_id = cr.environment_id ORDER BY latest.approved_at DESC, latest.id LIMIT 1)`, scope));
    if (!binding) return reply.code(404).send({ error: 'The active authentication profile was not found.' });
    const aad = associatedData(id, auth.orgId, binding.project_id, binding.environment_id);
    let session: ReadOnlySession;
    try { session = { ...openSession(binding.sealed_session, key, aad), ...replacement }; }
    catch { return reply.code(409).send({ error: 'The existing profile cannot be opened. Create a new profile.' }); }
    if (!await verifyReadOnlySession(session, { allowedOrigins: binding.allowed_origins, allowedPathGroups: [binding.allowed_paths],
      allowPrivateTargets: binding.allow_private_network, allowedLocalOrigins })) {
      return reply.code(422).send({ error: 'The replacement session could not verify the approved role and page.' });
    }
    const updated = await withTenantTx(pool, auth.orgId, auth.userId, (c) => c.query(
      `UPDATE credentials_refs cr SET sealed_session = $4, session_expires_at = $5
       WHERE id = $1 AND org_id = $2 AND secret_vault_ref = $3 AND sealed_session = $6 AND revoked_at IS NULL
         AND authorization_id = (SELECT ta.id FROM target_authorizations ta WHERE ta.org_id = cr.org_id
           AND ta.project_id = cr.project_id AND ta.environment_id = cr.environment_id ORDER BY approved_at DESC, id LIMIT 1)
       RETURNING id, role_label AS name, session_origin AS origin, approved_pages AS "approvedPages", session_expires_at AS "expiresAt"`,
      [...scope, sealSession(session, key, aad), session.expiresAt, binding.sealed_session]));
    return updated.rowCount ? reply.header('Cache-Control', 'no-store').send({ profile: updated.rows[0] })
      : reply.code(409).send({ error: 'The profile or authorization changed while the replacement was verified.' });
  });

  app.post('/api/v1/auth-profiles/:id/revoke', async (req, reply) => {
    const auth = await requireAuth(req, 'target_authz:write');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const updated = await withTenantTx(pool, auth.orgId, auth.userId, async (c) => c.query(
      `UPDATE credentials_refs SET revoked_at = COALESCE(revoked_at, now()), sealed_session = NULL
       WHERE id = $1 AND org_id = $2 AND secret_vault_ref = $3 RETURNING id`, [id, auth.orgId, sessionPurpose],
    ));
    return updated.rowCount ? reply.send({ id, revoked: true }) : reply.code(404).send({ error: 'Authentication profile not found.' });
  });

  app.post('/internal/runner/auth-session', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip) || req.headers.origin) {
      return reply.code(403).send({ error: 'Runner lease required.' });
    }
    const input = leaseInput.parse(req.body);
    const key = vaultKey();
    if (!key) return reply.code(503).send({ error: 'The local authentication vault key is unavailable.' });
    const session = await withTenantTx(pool, input.orgId, null, async (c) => {
      const { rows: [binding] } = await c.query(`SELECT cr.id, cr.project_id, cr.environment_id, cr.sealed_session,
          cr.session_origin, cr.session_expires_at, j.lease_expires_at
        FROM jobs j
        JOIN runs r ON r.id = j.run_id AND r.org_id = j.org_id
        JOIN run_plans rp ON rp.id = r.run_plan_id AND rp.org_id = j.org_id
        JOIN runners w ON w.id = j.lease_owner AND w.org_id = j.org_id
        JOIN credentials_refs cr ON cr.id = rp.credentials_ref_id AND cr.org_id = j.org_id
          AND cr.project_id = r.project_id AND cr.environment_id = r.environment_id AND cr.authorization_id = rp.target_authorization_id
        JOIN target_authorizations ta ON ta.id = cr.authorization_id AND ta.org_id = j.org_id
          AND ta.project_id = cr.project_id AND ta.environment_id = cr.environment_id
        WHERE j.org_id = $1 AND j.id = $2 AND j.lease_token = $3 AND j.lease_owner = $4
          AND j.state = 'executing' AND j.lease_expires_at > clock_timestamp() AND j.required_capabilities ? $5
          AND j.job_kind IN ('discover','audit_page','retest_finding') AND r.cancel_requested_at IS NULL
          AND w.status='online' AND NOT w.draining AND NOT w.maintenance_mode AND w.revoked_at IS NULL
          AND (w.credential_expires_at IS NULL OR w.credential_expires_at > now())
          AND w.last_heartbeat_at > now() - interval '90 seconds' AND w.capabilities ? $5
          AND cr.secret_vault_ref = $6 AND cr.revoked_at IS NULL AND cr.sealed_session IS NOT NULL AND cr.session_expires_at > now()
          AND ta.allow_private_network AND ta.allowed_origins ? cr.session_origin AND rp.scope->>'roleContextRef' = cr.id::text
          AND ta.id = (SELECT latest.id FROM target_authorizations latest
            WHERE latest.org_id = cr.org_id AND latest.project_id = cr.project_id AND latest.environment_id = cr.environment_id
            ORDER BY latest.approved_at DESC, latest.id LIMIT 1)
        LIMIT 1`, [input.orgId, input.jobId, input.leaseToken, input.runnerId, READ_ONLY_AUTH_CAPABILITY, sessionPurpose]);
      if (!binding) return null;
      const generation = sessionGeneration(binding.sealed_session);
      if (input.generation) return generation === input.generation && allowedLocalOrigins.includes(binding.session_origin) ? { generation } : null;
      try {
        const saved = openSession(binding.sealed_session, key, associatedData(binding.id, input.orgId, binding.project_id, binding.environment_id));
        if (saved.origin !== binding.session_origin || !allowedLocalOrigins.includes(saved.origin)) return null;
        return { generation, session: { ...saved, expiresAt: new Date(Math.min(Date.parse(saved.expiresAt), binding.session_expires_at.getTime(), binding.lease_expires_at.getTime())).toISOString() } };
      } catch { return null; }
    });
    if (!session) return reply.code(403).send({ error: 'The protected session is unavailable for this runner lease.' });
    return input.generation ? reply.code(204).send() : reply.send(session);
  });
}

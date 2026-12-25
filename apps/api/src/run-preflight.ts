import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { AUTH_SESSION_ENGINES, BrowserProfileSchema, EngineIdSchema, READ_ONLY_AUTH_CAPABILITY, RunScopeSchema } from '@qa/contracts';
import type { BrowserProfile, EngineId } from '@qa/contracts';
import type { PoolClient } from '@qa/db';
import { isApprovedSessionPage, isDestructiveUrl, normalizePageUrl, validateTargetUrl } from '@qa/discovery';
import { getCurrentPeriodKey, LOCAL_RESOURCE_LIMITS } from '@qa/domain';
import { auditEngineCapabilities, isProfileIndependentEngine, supportsEngineProfile } from '@qa/engines';
import { evaluateRunnerEligibility } from '@qa/orchestrator';
import { z } from 'zod';
import { validateInventorySelection } from './inventory-selection.js';
import { hasReadOnlyProfileVault } from './read-only-auth-profiles.js';

const PREFLIGHT_TTL_MS = 5 * 60 * 1000;
const ScopePath = z.string().max(512).regex(/^\/(?!\/)[^?#]*$/, 'Use an absolute path on the target origin');
const TargetUrl = z.string().max(2048).url();

export const CreateAuditSchema = z.object({
  projectId: z.string().uuid(),
  environmentId: z.string().uuid(),
  profileName: z.string().min(1).max(100).default('technical_custom'),
  scope: RunScopeSchema.extend({
    seeds: z.array(TargetUrl).max(1000).default([]),
    selectedPageUrls: z.array(TargetUrl).max(1000).default([]),
    allowedOrigins: z.array(z.string().max(512)).min(1).max(20),
    allowedPaths: z.array(ScopePath).max(50).default(['/']),
    excludes: z.array(ScopePath).max(50).default([]),
    roleContextRef: z.string().max(100).nullable().default(null),
  }).strict(),
  modules: z.array(EngineIdSchema).min(1).max(10),
  browserProfiles: z.array(BrowserProfileSchema).min(1).max(16).default([{
    id: 'desktop-1920',
    name: 'Desktop Chromium 1920x1080',
    browser: 'chromium',
    viewport: { width: 1920, height: 1080 },
    orientation: 'landscape',
    isMobile: false,
    deviceScaleFactor: 1,
    emulationLabel: 'emulated',
  }]),
}).strict();

export const LaunchAuditSchema = CreateAuditSchema.extend({
  preflightToken: z.string().max(1800).optional(),
});

export type AuditConfig = z.infer<typeof CreateAuditSchema>;
type Principal = { orgId: string; userId: string };

type Authorization = {
  id: string;
  allowed_origins: string[];
  allowed_paths: string[];
  allow_private_network: boolean;
  base_url: string;
};

export type AuditRunner = Parameters<typeof evaluateRunnerEligibility>[0] & {
  id: string;
  name: string;
  capabilities: string[];
  os_info: string | null;
  last_heartbeat_at: Date | null;
  created_at: Date;
  heartbeat_fresh: boolean;
};

type ReadinessIssue = { code: string; message: string; moduleId?: string; profileId?: string };
type SeedIssue = { url: string; reason: string };

export async function listAuditRunners(c: PoolClient, orgId: string, heartbeatSeconds = 90) {
  const { rows } = await c.query<AuditRunner>(
    `SELECT w.id, w.name, w.status, w.capabilities, w.os_info, w.last_heartbeat_at, w.created_at,
            w.trust_tier, w.draining, w.maintenance_mode, w.max_concurrency, w.credential_expires_at, w.revoked_at,
            COALESCE(w.last_heartbeat_at > clock_timestamp() - $2::int * INTERVAL '1 second', false) AS heartbeat_fresh,
            (SELECT count(*)::int FROM jobs j WHERE j.org_id = w.org_id AND j.lease_owner = w.id
              AND j.state IN ('leased','executing') AND j.lease_expires_at > NOW()) AS active_jobs
     FROM runners w WHERE w.org_id = $1 ORDER BY w.created_at DESC`,
    [orgId, heartbeatSeconds],
  );
  return rows.map((runner) => {
    const { eligible, reasons } = evaluateRunnerEligibility(runner);
    return { ...runner, eligible: eligible && runner.heartbeat_fresh,
      readiness_reasons: runner.heartbeat_fresh ? reasons : [...reasons, 'heartbeat_stale'] };
  });
}

export async function listReadyAuditRunners(c: PoolClient, orgId: string, heartbeatSeconds = 90) {
  return (await listAuditRunners(c, orgId, heartbeatSeconds)).filter((runner) => runner.eligible);
}

export function supportsAuditEngine(runners: Pick<AuditRunner, 'capabilities'>[], moduleId: EngineId, profile?: Pick<BrowserProfile, 'browser' | 'isMobile'>): boolean {
  if (moduleId === 'sitespeed_perf' || (profile && !supportsEngineProfile(moduleId, profile))) return false;
  const requirements = auditEngineCapabilities(moduleId, profile?.browser ?? 'chromium');
  return runners.some((runner) => requirements.every((capability) => runner.capabilities.includes(capability)));
}

function hashConfig(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function auditUrlLabel(raw: string): string {
  const url = new URL(raw);
  return `${url.origin}${url.pathname}`;
}

export async function checkAuditPreflight(
  c: PoolClient, auth: Principal, config: AuditConfig, allowedLocalOrigins: string[],
) {
  const { scope, modules, browserProfiles } = config;
  const issues: ReadinessIssue[] = [];
  const invalidSeeds: SeedIssue[] = [];
  const authzRes = await c.query<Authorization>(
    `SELECT ta.id, ta.allowed_origins, ta.allowed_paths, ta.allow_private_network, e.base_url
     FROM target_authorizations ta
     JOIN environments e ON e.id = ta.environment_id AND e.org_id = ta.org_id AND e.project_id = ta.project_id
     WHERE ta.org_id = $1 AND ta.project_id = $2 AND ta.environment_id = $3
     ORDER BY ta.approved_at DESC, ta.id LIMIT 1 FOR SHARE OF ta, e`,
    [auth.orgId, config.projectId, config.environmentId],
  );
  const authorization = authzRes.rows[0];
  if (!authorization) {
    issues.push({ code: 'target_unauthorized', message: 'No target authorization was found for this project and environment.' });
  }

  const targets = scope.mode === 'INVENTORY_SELECTION'
    ? scope.selectedPageUrls
    : scope.mode === 'URL_LIST' && scope.selectedPageUrls.length > 0 ? scope.selectedPageUrls : scope.seeds;
  const uniqueTargetCount = new Set(targets.map((url) => normalizePageUrl(url)?.href)).size;
  const exact = scope.mode === 'HOME_ONLY' || scope.mode === 'EXACT_URL';
  const singleUrlMode = exact || scope.mode === 'SITEMAP';
  if (targets.length === 0 || (singleUrlMode && targets.length !== 1)) {
    issues.push({ code: 'invalid_scope', message: singleUrlMode ? 'This scope requires exactly one target URL.' : 'Select at least one target URL for this scope.' });
  }
  if (targets.length !== uniqueTargetCount || uniqueTargetCount > scope.maxPages) {
    issues.push({ code: 'scope_page_count', message: 'Use unique target URLs and keep the selection within the page budget.' });
  }
  if (scope.mode === 'WORKFLOWS' || scope.mode === 'FINDING_RETEST') {
    issues.push({ code: 'unsupported_scope', message: 'Start functional workflows and finding retests from their dedicated workspace.' });
  }
  if (scope.mode === 'HOME_ONLY' && authorization && targets.length === 1 &&
      normalizePageUrl(targets[0]!)?.href !== normalizePageUrl(authorization.base_url)?.href) {
    issues.push({ code: 'home_url_mismatch', message: 'Home Only requires the authorized environment base URL.' });
  }
  if (scope.mode === 'INVENTORY_SELECTION' && targets.length > 0) {
    const inventoryId = scope.selectionInventoryId;
    if (!inventoryId || !await validateInventorySelection(c, {
      orgId: auth.orgId, projectId: config.projectId, environmentId: config.environmentId, inventoryId, urls: targets,
    })) {
      issues.push({ code: 'invalid_inventory_selection', message: 'Select eligible pages from the latest discovery inventory for this environment.' });
    }
  }
  let authProfile: { id: string; session_origin: string; approved_pages: string[]; session_expires_at: Date } | undefined;
  if (scope.mode === 'AUTHENTICATED') {
    const parsedRef = z.string().uuid().safeParse(scope.roleContextRef);
    if (!parsedRef.success) {
      issues.push({ code: 'auth_profile_required', message: 'Authenticated audits require an authorized authentication profile.' });
    } else {
      const profile = await c.query<NonNullable<typeof authProfile>>(
        `SELECT id, session_origin, approved_pages, session_expires_at FROM credentials_refs
         WHERE org_id = $1 AND project_id = $2 AND environment_id = $3 AND id = $4 AND authorization_id = $5
           AND secret_vault_ref = 'managed_readonly_cookie_v1' AND revoked_at IS NULL AND sealed_session IS NOT NULL
           AND session_expires_at > now() FOR SHARE`,
        [auth.orgId, config.projectId, config.environmentId, parsedRef.data, authorization?.id ?? null],
      );
      authProfile = profile.rows[0];
      if (!authProfile) {
        issues.push({ code: 'auth_profile_invalid', message: 'The profile is expired, revoked, or unavailable for this environment authorization.' });
      } else if (!hasReadOnlyProfileVault()) {
        issues.push({ code: 'auth_runtime_unavailable', message: 'The local authentication vault is unavailable.' });
      } else if (scope.allowedOrigins.length !== 1 || scope.allowedOrigins[0] !== authProfile.session_origin ||
                 !allowedLocalOrigins.includes(authProfile.session_origin) || !authorization?.allow_private_network ||
                 !targets.every((target) => isApprovedSessionPage(new URL(target), authProfile!.session_origin, authProfile!.approved_pages))) {
        issues.push({ code: 'auth_target_out_of_scope', message: 'Select the profile origin and explicitly approved page URLs.' });
      }
    }
  } else if (scope.roleContextRef) {
    issues.push({ code: 'auth_scope_required', message: 'Choose the authenticated testing scope before selecting a profile.' });
  }
  if (scope.checkExternalLinks) {
    issues.push({ code: 'external_links_unsupported', message: 'External-link requests are unavailable for this audit. Clear the option to keep testing inside the authorized target.' });
  }

  if (authorization) {
    const approvedOrigins = new Set(authorization.allowed_origins.map((origin) => origin.toLowerCase()));
    const configuredOrigins = scope.allowedOrigins.map((origin) => origin.toLowerCase());
    if (configuredOrigins.some((origin) => !approvedOrigins.has(origin))) {
      issues.push({ code: 'origin_unauthorized', message: 'Every configured origin must be approved by the target authorization.' });
    }
    const policy = {
      allowedOrigins: configuredOrigins.filter((origin) => approvedOrigins.has(origin)),
      allowedPathGroups: [authorization.allowed_paths, scope.allowedPaths],
      excludedPaths: scope.excludes,
      allowPrivateTargets: authorization.allow_private_network,
      allowedLocalOrigins,
    };
    const checkUrls = [...new Set([...targets, ...scope.seeds])];
    // Bound outstanding DNS requests when checking a large URL list.
    for (let i = 0; i < checkUrls.length; i += 16) {
      const batch = await Promise.all(checkUrls.slice(i, i + 16).map(async (raw): Promise<SeedIssue | null> => {
        const check = await validateTargetUrl(raw, policy);
        if (!check.ok) return { url: auditUrlLabel(raw), reason: check.reason.split(':', 1)[0] ?? check.reason };
        return isDestructiveUrl(check.url) ? { url: auditUrlLabel(raw), reason: 'unsafe_navigation_path' } : null;
      }));
      for (const result of batch) if (result) invalidSeeds.push(result);
    }
  }

  const eligibleRunners = (await listReadyAuditRunners(c, auth.orgId)).filter((runner) =>
    scope.mode !== 'AUTHENTICATED' || runner.capabilities.includes(READ_ONLY_AUTH_CAPABILITY));
  const discoveryRunners = eligibleRunners.filter((runner) => runner.capabilities.includes('playwright_chromium'));
  if (!discoveryRunners.length) {
    issues.push({ code: 'runner_unavailable', message: 'No healthy runner with a recent heartbeat and Chromium discovery support is available.' });
  }

  if (new Set(modules).size !== modules.length || new Set(browserProfiles.map((profile) => profile.id)).size !== browserProfiles.length) {
    issues.push({ code: 'duplicate_selection', message: 'Engine selections and browser profile IDs must be unique.' });
  }
  for (const moduleId of modules) {
    if (scope.mode === 'AUTHENTICATED' && !AUTH_SESSION_ENGINES.some((engine) => engine === moduleId)) {
      issues.push({ code: 'auth_engine_unsupported', moduleId, message: 'The selected engine is unavailable for protected read-only pages.' });
      continue;
    }
    if (moduleId === 'sitespeed_perf') {
      issues.push({ code: 'engine_unavailable', moduleId, message: 'Sitespeed.io has no qualified runner for this audit. Deselect it to continue with the other engines.' });
      continue;
    }
    for (const profile of isProfileIndependentEngine(moduleId) ? browserProfiles.slice(0, 1) : browserProfiles) {
      if (!supportsEngineProfile(moduleId, profile)) {
        issues.push({ code: 'incompatible_profile', moduleId, profileId: profile.id, message: 'This engine does not support the requested browser or device emulation.' });
        continue;
      }
      if (!supportsAuditEngine(eligibleRunners, moduleId, profile)) {
        issues.push({ code: 'engine_unavailable', moduleId, profileId: profile.id, message: 'No healthy runner reports the capabilities required for this engine and profile.' });
      }
    }
  }

  const maxPages = exact ? 1 : scope.mode === 'URL_LIST' || scope.mode === 'INVENTORY_SELECTION' ? uniqueTargetCount : scope.maxPages;
  const period = getCurrentPeriodKey();
  const limits = LOCAL_RESOURCE_LIMITS;
  const resources = await c.query<{ active: number; runs_used: number; pages_used: number; artifact_bytes: number }>(
    `SELECT
       (SELECT COUNT(*)::int FROM runs WHERE org_id = $1 AND status IN ('queued', 'discovering', 'running', 'verifying')) AS active,
       (SELECT COALESCE(MAX(used_amount), 0)::int FROM usage_counters WHERE org_id = $1 AND period_key = $2 AND resource_key = 'scanRunsPerMonth') AS runs_used,
       (SELECT COALESCE(MAX(used_amount), 0)::int FROM usage_counters WHERE org_id = $1 AND period_key = $2 AND resource_key = 'pagesPerMonth') AS pages_used,
       (SELECT COALESCE(SUM(byte_size), 0)::float8 FROM artifacts WHERE org_id = $1) AS artifact_bytes`,
    [auth.orgId, period],
  );
  const usage = resources.rows[0]!;
  const resourceChecks = [
    { label: 'Pages per audit', required: maxPages, available: limits.pagesPerScan },
    { label: 'Monthly audit launches', required: 1, available: Math.max(0, limits.scanRunsPerMonth - usage.runs_used) },
    { label: 'Monthly page budget', required: maxPages, available: Math.max(0, limits.pagesPerMonth - usage.pages_used) },
    { label: 'Active audit slots', required: 1, available: Math.max(0, limits.concurrentJobs - usage.active) },
    { label: 'Requested concurrency', required: scope.concurrency, available: limits.concurrentJobs },
  ];
  for (const limit of resourceChecks) {
    if (limit.required > limit.available) {
      issues.push({ code: 'resource_limit_exceeded', message: `${limit.label} requires ${limit.required}; ${limit.available} available.` });
    }
  }
  if (usage.artifact_bytes >= limits.artifactStorageMb * 1024 * 1024) {
    issues.push({ code: 'artifact_storage_exceeded', message: 'Artifact storage limit is full.' });
  }

  return {
    valid: issues.length === 0 && invalidSeeds.length === 0,
    issues,
    invalidSeeds,
    authorization,
    authProfile,
    configFingerprint: hashConfig(config),
    policyFingerprint: hashConfig([authorization ?? null, authProfile ?? null]),
    maxPages,
    period,
    resourceChecks,
    estimatedMaxPageChecks: maxPages * modules.reduce((count, moduleId) => count + (isProfileIndependentEngine(moduleId) ? 1 : browserProfiles.length), 0),
    privateNetworkWarning: authorization?.allow_private_network ? 'Private target access requires a configured local origin.' : null,
  };
}

export async function lockAuditAdmission(c: PoolClient, orgId: string): Promise<void> {
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [orgId, 'audit-admission-v1']);
}

export async function chargeAuditAdmission(c: PoolClient, orgId: string, period: string, pages: number): Promise<void> {
  await c.query(
    `INSERT INTO usage_counters (org_id, period_key, resource_key, used_amount)
     VALUES ($1, $2, 'scanRunsPerMonth', 1), ($1, $2, 'pagesPerMonth', $3)
     ON CONFLICT (org_id, period_key, resource_key) DO UPDATE
       SET used_amount = usage_counters.used_amount + EXCLUDED.used_amount, updated_at = NOW()`,
    [orgId, period, pages],
  );
}

const TicketSchema = z.object({
  runId: z.string().uuid(),
  orgId: z.string().uuid(),
  userId: z.string().uuid(),
  configFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  policyFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.number().int(),
});

export function createAuditTickets() {
  const key = randomBytes(32);
  const sign = (encoded: string) => createHmac('sha256', key).update(encoded).digest();

  return {
    issue(auth: Principal, configFingerprint: string, policyFingerprint: string) {
      const expiresAt = Date.now() + PREFLIGHT_TTL_MS;
      const ticket = { orgId: auth.orgId, userId: auth.userId, configFingerprint, policyFingerprint, runId: randomUUID(), expiresAt };
      const encoded = Buffer.from(JSON.stringify(ticket)).toString('base64url');
      return { preflightToken: `${encoded}.${sign(encoded).toString('base64url')}`, expiresAt: new Date(expiresAt).toISOString() };
    },
    verify(token: string, auth: Principal, config: AuditConfig) {
      const parts = token.split('.');
      if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]!) || !/^[A-Za-z0-9_-]{43}$/.test(parts[1]!)) return null;
      const [encoded, signature] = parts as [string, string];
      if (!timingSafeEqual(sign(encoded), Buffer.from(signature, 'base64url'))) return null;
      const ticket = TicketSchema.safeParse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')));
      if (!ticket.success || ticket.data.orgId !== auth.orgId || ticket.data.userId !== auth.userId
        || ticket.data.configFingerprint !== hashConfig(config)) return null;
      return ticket.data;
    },
  };
}

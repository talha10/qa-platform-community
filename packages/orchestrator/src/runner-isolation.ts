import { existsSync } from 'node:fs';
import type { RunnerTrustTier } from '@qa/contracts';
import { withTenantTx, type Pool } from '@qa/db';

export interface RunnerEligibilityInput {
  id?: string;
  status?: string;
  trust_tier?: RunnerTrustTier;
  draining: boolean;
  maintenance_mode: boolean;
  max_concurrency: number;
  active_jobs: number;
  credential_expires_at: Date | string | null;
  revoked_at: Date | string | null;
}

export interface RunnerEligibilityResult {
  eligible: boolean;
  reasons: string[];
}

/**
 * Evaluate whether a distributed runner is eligible to claim and execute jobs.
 */
export function evaluateRunnerEligibility(
  runner: RunnerEligibilityInput,
  now: Date = new Date(),
): RunnerEligibilityResult {
  const reasons: string[] = [];

  if (runner.revoked_at != null) {
    reasons.push('runner_revoked');
  }
  if (runner.draining) {
    reasons.push('runner_draining');
  }
  if (runner.maintenance_mode) {
    reasons.push('runner_in_maintenance');
  }
  if (runner.status !== undefined && runner.status !== 'online') {
    reasons.push('runner_not_online');
  }
  if (runner.credential_expires_at != null) {
    const expiresAt =
      runner.credential_expires_at instanceof Date
        ? runner.credential_expires_at
        : new Date(runner.credential_expires_at);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now.getTime()) {
      reasons.push('credential_expired');
    }
  }
  if (runner.max_concurrency <= 0 || runner.active_jobs >= runner.max_concurrency) {
    reasons.push('concurrency_limit_reached');
  }

  return {
    eligible: reasons.length === 0,
    reasons,
  };
}

export type RunnerNetworkMode = 'egress-restricted' | 'private-authorized';

export interface IsolatedRunnerSpecOptions {
  trustTier?: RunnerTrustTier;
  networkMode?: RunnerNetworkMode;
  allowPrivateNetwork?: boolean;
  cpuQuota?: number;
  memoryMb?: number;
  timeoutMs?: number;
  pidsLimit?: number;
  envWhitelist?: string[];
}

export interface IsolatedRunnerSpec {
  user: '65534:65534';
  capDrop: ['ALL'];
  readOnlyRootfs: true;
  dockerSocketMounted: false;
  noNewPrivileges: true;
  seccompProfile: 'runtime/default';
  cpuQuota: number;
  memoryMb: number;
  timeoutMs: number;
  pidsLimit: number;
  networkMode: RunnerNetworkMode;
  tmpfs: string[];
  envWhitelist: string[];
}

/**
 * Build a concrete Linux container/sandbox execution specification with least-privilege defaults.
 */
export function buildIsolatedRunnerSpec(opts: IsolatedRunnerSpecOptions = {}): IsolatedRunnerSpec {
  const trustTier = opts.trustTier ?? 'standard_isolated';
  const requestedPrivate =
    opts.networkMode === 'private-authorized' ||
    (trustTier === 'private_network_authorized' && opts.allowPrivateNetwork === true);

  if (requestedPrivate && trustTier === 'standard_isolated') {
    throw new Error('standard_isolated runner cannot use private-authorized networkMode');
  }

  const networkMode: RunnerNetworkMode = requestedPrivate
    ? 'private-authorized'
    : 'egress-restricted';

  const cpuQuota = opts.cpuQuota ?? 100_000;
  const memoryMb = opts.memoryMb ?? 1024;
  const timeoutMs = opts.timeoutMs ?? 300_000;
  const pidsLimit = opts.pidsLimit ?? 256;

  if (cpuQuota <= 0 || !Number.isFinite(cpuQuota)) {
    throw new Error('cpuQuota must be a positive finite number');
  }
  if (memoryMb <= 0 || !Number.isFinite(memoryMb)) {
    throw new Error('memoryMb must be a positive finite number');
  }
  if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) {
    throw new Error('timeoutMs must be a positive finite number');
  }
  if (pidsLimit <= 0 || !Number.isFinite(pidsLimit)) {
    throw new Error('pidsLimit must be a positive finite number');
  }

  return {
    user: '65534:65534',
    capDrop: ['ALL'],
    readOnlyRootfs: true,
    dockerSocketMounted: false,
    noNewPrivileges: true,
    seccompProfile: 'runtime/default',
    cpuQuota,
    memoryMb,
    timeoutMs,
    pidsLimit,
    networkMode,
    tmpfs: ['/tmp:rw,noexec,nosuid,size=256m'],
    envWhitelist: opts.envWhitelist ? [...opts.envWhitelist] : ['PATH', 'NODE_ENV', 'HOME'],
  };
}

export interface HostIsolationSupport {
  platform: NodeJS.Platform;
  fullContainerIsolationSupported: boolean;
  namespacesSupported: boolean;
  cgroupsSupported: boolean;
  isolationLevel: 'linux_namespaces_cgroups' | 'limited' | 'host_process_only';
  limitations: string[];
  summary: string;
}

/**
 * Truthfully report host OS support for Linux namespaces and cgroups isolation.
 * Never claims that subprocess environment stripping on Windows/macOS is a full sandbox.
 */
export function detectHostIsolationSupport(
  platformOverride?: NodeJS.Platform,
  pathExists: (path: string) => boolean = existsSync,
): HostIsolationSupport {
  const platform = platformOverride ?? process.platform;

  if (platform === 'linux') {
    const namespacesSupported =
      pathExists('/proc/self/ns/user') && pathExists('/proc/self/ns/pid');
    const cgroupsSupported = pathExists('/sys/fs/cgroup');
    const fullContainerIsolationSupported = namespacesSupported && cgroupsSupported;

    const limitations: string[] = [];
    if (!namespacesSupported) {
      limitations.push('Linux user/pid namespaces not detected under /proc/self/ns');
    }
    if (!cgroupsSupported) {
      limitations.push('Linux cgroups v1/v2 filesystem not detected at /sys/fs/cgroup');
    }

    return {
      platform,
      fullContainerIsolationSupported,
      namespacesSupported,
      cgroupsSupported,
      isolationLevel: fullContainerIsolationSupported ? 'linux_namespaces_cgroups' : 'limited',
      limitations,
      summary: fullContainerIsolationSupported
        ? 'Linux host supports namespaces and cgroups container isolation.'
        : `Linux host has partial isolation support: ${limitations.join('; ')}.`,
    };
  }

  const limitations = [
    `Host platform "${platform}" lacks native Linux namespaces and cgroups.`,
    'Subprocess environment stripping is NOT a full sandbox and does not isolate filesystem, network, or kernel resources.',
    'Use a Linux container runtime (Docker/WSL2 or remote Linux worker) for untrusted or active security workloads.',
  ];

  return {
    platform,
    fullContainerIsolationSupported: false,
    namespacesSupported: false,
    cgroupsSupported: false,
    isolationLevel: 'host_process_only',
    limitations,
    summary: `Full container/namespace isolation is unavailable on "${platform}"; subprocess env stripping is not a sandbox.`,
  };
}

export interface DeadLetterJobInput {
  runId: string | null;
  jobId: string | null;
  engine: string;
  targetUrl?: string;
  attempts: number;
  lastError: string;
}

export interface DeadLetterRecord {
  id: string;
  orgId: string;
  runId: string | null;
  jobId: string | null;
  engine: string;
  targetUrl: string;
  attempts: number;
  lastError: string;
  quarantinedAt: Date;
}

/**
 * Quarantine an exhausted job into job_dead_letters under tenant RLS isolation.
 */
export async function quarantineDeadLetterJob(
  pool: Pool,
  orgId: string,
  userId: string | null,
  job: DeadLetterJobInput,
): Promise<DeadLetterRecord> {
  return withTenantTx(pool, orgId, userId, async (client) => {
    const res = await client.query(
      `INSERT INTO job_dead_letters (org_id, run_id, job_id, engine, target_url, attempts, last_error)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, org_id, run_id, job_id, engine, target_url, attempts, last_error, quarantined_at`,
      [
        orgId,
        job.runId,
        job.jobId,
        job.engine,
        job.targetUrl ?? '',
        job.attempts,
        job.lastError,
      ],
    );
    const row = res.rows[0];
    return {
      id: row.id as string,
      orgId: row.org_id as string,
      runId: (row.run_id as string | null) ?? null,
      jobId: (row.job_id as string | null) ?? null,
      engine: row.engine as string,
      targetUrl: row.target_url as string,
      attempts: row.attempts as number,
      lastError: row.last_error as string,
      quarantinedAt: row.quarantined_at as Date,
    };
  });
}

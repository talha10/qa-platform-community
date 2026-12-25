import { describe, expect, it } from 'vitest';
import {
  buildIsolatedRunnerSpec,
  detectHostIsolationSupport,
  evaluateRunnerEligibility,
} from './index.js';

describe('evaluateRunnerEligibility', () => {
  const now = new Date('2026-06-01T12:00:00.000Z');

  it('allows an active, non-draining, non-revoked runner with available concurrency', () => {
    const result = evaluateRunnerEligibility(
      {
        status: 'online',
        draining: false,
        maintenance_mode: false,
        max_concurrency: 4,
        active_jobs: 1,
        credential_expires_at: new Date('2026-07-01T00:00:00.000Z'),
        revoked_at: null,
      },
      now,
    );

    expect(result).toEqual({ eligible: true, reasons: [] });
  });

  it('rejects revoked, draining, maintenance, expired credential, and full concurrency runners', () => {
    const result = evaluateRunnerEligibility(
      {
        status: 'online',
        draining: true,
        maintenance_mode: true,
        max_concurrency: 2,
        active_jobs: 2,
        credential_expires_at: '2026-05-01T00:00:00.000Z',
        revoked_at: '2026-05-15T00:00:00.000Z',
      },
      now,
    );

    expect(result.eligible).toBe(false);
    expect(result.reasons).toEqual([
      'runner_revoked',
      'runner_draining',
      'runner_in_maintenance',
      'credential_expired',
      'concurrency_limit_reached',
    ]);
  });

  it('rejects offline or suspended runner when status is provided', () => {
    const result = evaluateRunnerEligibility(
      {
        status: 'offline',
        draining: false,
        maintenance_mode: false,
        max_concurrency: 2,
        active_jobs: 0,
        credential_expires_at: null,
        revoked_at: null,
      },
      now,
    );

    expect(result.eligible).toBe(false);
    expect(result.reasons).toContain('runner_not_online');
  });
});

describe('buildIsolatedRunnerSpec', () => {
  it('returns least-privilege Linux container defaults with egress-restricted network', () => {
    const spec = buildIsolatedRunnerSpec();

    expect(spec.user).toBe('65534:65534');
    expect(spec.capDrop).toEqual(['ALL']);
    expect(spec.readOnlyRootfs).toBe(true);
    expect(spec.dockerSocketMounted).toBe(false);
    expect(spec.noNewPrivileges).toBe(true);
    expect(spec.networkMode).toBe('egress-restricted');
    expect(spec.cpuQuota).toBeGreaterThan(0);
    expect(spec.memoryMb).toBeGreaterThan(0);
    expect(spec.timeoutMs).toBeGreaterThan(0);
  });

  it('allows private-authorized networkMode only for private_network_authorized runners', () => {
    const spec = buildIsolatedRunnerSpec({
      trustTier: 'private_network_authorized',
      allowPrivateNetwork: true,
      cpuQuota: 50_000,
      memoryMb: 512,
      timeoutMs: 60_000,
    });

    expect(spec.networkMode).toBe('private-authorized');
    expect(spec.cpuQuota).toBe(50_000);
    expect(spec.memoryMb).toBe(512);
    expect(spec.timeoutMs).toBe(60_000);
  });

  it('rejects private-authorized networkMode for standard_isolated runners', () => {
    expect(() =>
      buildIsolatedRunnerSpec({
        trustTier: 'standard_isolated',
        networkMode: 'private-authorized',
      }),
    ).toThrow(/standard_isolated/);
  });

  it('rejects non-positive resource limits', () => {
    expect(() => buildIsolatedRunnerSpec({ memoryMb: 0 })).toThrow(/memoryMb/);
    expect(() => buildIsolatedRunnerSpec({ cpuQuota: -10 })).toThrow(/cpuQuota/);
    expect(() => buildIsolatedRunnerSpec({ timeoutMs: 0 })).toThrow(/timeoutMs/);
  });
});

describe('detectHostIsolationSupport', () => {
  it('truthfully reports Windows host limitation without claiming env stripping is a sandbox', () => {
    const support = detectHostIsolationSupport('win32');

    expect(support.platform).toBe('win32');
    expect(support.fullContainerIsolationSupported).toBe(false);
    expect(support.namespacesSupported).toBe(false);
    expect(support.cgroupsSupported).toBe(false);
    expect(support.isolationLevel).toBe('host_process_only');
    expect(support.limitations.join(' ')).toMatch(/not a full sandbox/i);
    expect(support.summary).toMatch(/not a sandbox/i);
  });

  it('reports full Linux isolation when namespaces and cgroups are present', () => {
    const support = detectHostIsolationSupport('linux', () => true);

    expect(support.platform).toBe('linux');
    expect(support.fullContainerIsolationSupported).toBe(true);
    expect(support.namespacesSupported).toBe(true);
    expect(support.cgroupsSupported).toBe(true);
    expect(support.isolationLevel).toBe('linux_namespaces_cgroups');
    expect(support.limitations).toEqual([]);
  });

  it('reports limited Linux isolation when cgroups or namespaces are missing', () => {
    const support = detectHostIsolationSupport(
      'linux',
      (p) => p !== '/sys/fs/cgroup',
    );

    expect(support.platform).toBe('linux');
    expect(support.fullContainerIsolationSupported).toBe(false);
    expect(support.namespacesSupported).toBe(true);
    expect(support.cgroupsSupported).toBe(false);
    expect(support.isolationLevel).toBe('limited');
  });
});

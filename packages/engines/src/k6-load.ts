import { runIsolatedProcess, type ExecFileLike } from './runner-isolation.js';

export const K6_PREREQUISITE =
  'Install Grafana k6 (https://k6.io/docs/get-started/installation/) and ensure `k6` is available on PATH.';

export interface K6AvailabilityResult {
  available: boolean;
  version: string | null;
  reason: string | null;
  prerequisite: string | null;
}

export interface K6RunOptions {
  signal?: AbortSignal;
  execFileImpl?: ExecFileLike;
}

export async function detectK6Available(opts?: K6RunOptions): Promise<K6AvailabilityResult> {
  const res = await runIsolatedProcess('k6', ['version'], {
    timeoutMs: 5000,
    maxBuffer: 256 * 1024,
    signal: opts?.signal,
    execFileImpl: opts?.execFileImpl,
  });

  if (!res.ok) {
    return {
      available: false,
      version: null,
      reason: res.errorCode === 'ENOENT' ? 'k6 binary not found in PATH' : (res.errorMessage ?? 'k6 version check failed'),
      prerequisite: K6_PREREQUISITE,
    };
  }

  const versionMatch = res.stdout.match(/k6\s+v?([0-9]+\.[0-9]+\.[0-9]+[^\s]*)/i);
  const version = versionMatch?.[1] ?? (res.stdout.trim() || 'unknown');

  return {
    available: true,
    version,
    reason: null,
    prerequisite: null,
  };
}

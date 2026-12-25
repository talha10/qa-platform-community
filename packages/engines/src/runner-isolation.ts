import { execFile } from 'node:child_process';
import { validateTargetUrl, type EgressPolicy } from '@qa/discovery';

export const ALLOWED_RUNNER_BINARIES = new Set<string>([
  'k6',
  'nuclei',
  'zap-cli',
  'zap.sh',
]);

export const FORBIDDEN_ENV_KEYS = new Set<string>([
  'DATABASE_URL',
  'DATABASE_MIGRATION_URL',
  'SESSION_SECRET',
  'RUNNER_ENROLLMENT_SECRET',
]);

const FORBIDDEN_ENV_PATTERN = /(secret|token|password|api_key|private_key|credential|database_url)/i;

const ALLOWED_BASE_ENV_KEYS = new Set<string>([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'COMSPEC',
  'WINDIR',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'LANG',
  'LC_ALL',
  'NO_COLOR',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
]);

const DEFAULT_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_ALLOWED_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_ALLOWED_TIMEOUT_MS = 600_000;

export type ExecFileLike = typeof execFile;

export interface IsolatedProcessOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs: number;
  maxBuffer?: number;
  signal?: AbortSignal;
  execFileImpl?: ExecFileLike;
}

export interface IsolatedProcessResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

function isForbiddenEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  return FORBIDDEN_ENV_KEYS.has(upper) || FORBIDDEN_ENV_PATTERN.test(key);
}

/**
 * Builds a minimal, sanitized environment for isolated runner subprocesses.
 * Never passes platform secrets or database credentials.
 */
export function buildSanitizedEnv(
  extraEnv?: Record<string, string | undefined>,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const sanitized: Record<string, string> = {};

  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (isForbiddenEnvKey(key)) continue;
    if (ALLOWED_BASE_ENV_KEYS.has(key.toUpperCase())) {
      sanitized[key] = value;
    }
  }

  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (value === undefined) continue;
      if (isForbiddenEnvKey(key)) continue;
      sanitized[key] = value;
    }
  }

  // Defense in depth: explicitly ensure forbidden keys are absent.
  for (const forbidden of FORBIDDEN_ENV_KEYS) {
    delete sanitized[forbidden];
  }

  return sanitized;
}

function assertAllowedBinary(cmd: string): void {
  if (!cmd || typeof cmd !== 'string') {
    throw new Error('Runner binary must be a non-empty string');
  }
  if (/[\\/\s;&|`$<>]/.test(cmd) || !ALLOWED_RUNNER_BINARIES.has(cmd)) {
    throw new Error(`Binary "${cmd}" is not in the strict runner allowlist`);
  }
}

/**
 * Executes an allowlisted external QA/security binary with shell disabled,
 * sanitized environment, explicit timeout, maxBuffer, and AbortSignal cancellation.
 */
export async function runIsolatedProcess(
  cmd: string,
  args: readonly string[],
  opts: IsolatedProcessOptions,
): Promise<IsolatedProcessResult> {
  assertAllowedBinary(cmd);

  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0 || opts.timeoutMs > MAX_ALLOWED_TIMEOUT_MS) {
    throw new Error(`Invalid timeoutMs: ${String(opts.timeoutMs)}`);
  }

  const maxBuffer = opts.maxBuffer ?? DEFAULT_MAX_BUFFER_BYTES;
  if (!Number.isFinite(maxBuffer) || maxBuffer <= 0 || maxBuffer > MAX_ALLOWED_BUFFER_BYTES) {
    throw new Error(`Invalid maxBuffer: ${String(maxBuffer)}`);
  }

  if (opts.signal?.aborted) {
    return Promise.resolve({
      ok: false,
      exitCode: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: true,
      errorCode: 'ABORT_ERR',
      errorMessage: 'Process aborted before execution',
    });
  }

  const sanitizedEnv = buildSanitizedEnv(opts.env);
  const execImpl = opts.execFileImpl ?? execFile;

  return new Promise<IsolatedProcessResult>((resolve) => {
    execImpl(
      cmd,
      [...args],
      {
        shell: false,
        cwd: opts.cwd,
        env: sanitizedEnv,
        timeout: opts.timeoutMs,
        maxBuffer,
        signal: opts.signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const outStr = typeof stdout === 'string' ? stdout : String(stdout ?? '');
        const errStr = typeof stderr === 'string' ? stderr : String(stderr ?? '');

        if (!error) {
          resolve({
            ok: true,
            exitCode: 0,
            stdout: outStr,
            stderr: errStr,
            timedOut: false,
            aborted: false,
            errorCode: null,
            errorMessage: null,
          });
          return;
        }

        const errObj = error as NodeJS.ErrnoException & {
          killed?: boolean;
          signal?: NodeJS.Signals | null;
          code?: string | number;
        };

        const aborted = Boolean(opts.signal?.aborted || errObj.name === 'AbortError' || errObj.code === 'ABORT_ERR');
        const timedOut = !aborted && Boolean(errObj.killed || errObj.code === 'ETIMEDOUT');
        const exitCode = typeof errObj.code === 'number' ? errObj.code : null;
        const errorCode = typeof errObj.code === 'string' ? errObj.code : null;

        resolve({
          ok: false,
          exitCode,
          stdout: outStr,
          stderr: errStr,
          timedOut,
          aborted,
          errorCode,
          errorMessage: error.message,
        });
      },
    );
  });
}

export type ActiveOrLoadMode = 'load' | 'active_security';

export interface ValidateActiveOrLoadPolicyParams {
  mode: ActiveOrLoadMode;
  targetUrl: string;
  allowLoadTest?: boolean;
  allowActiveSecurity?: boolean;
  egressPolicy: EgressPolicy;
}

export type ActiveOrLoadPolicyResult =
  | { ok: true; url: URL }
  | { ok: false; status: 'blocked_unauthorized'; reason: string };

/**
 * Enforces explicit authorization flags for active security / load testing
 * and validates target URL against SSRF/egress policy via @qa/discovery.
 */
export async function validateActiveOrLoadPolicy(
  params: ValidateActiveOrLoadPolicyParams,
): Promise<ActiveOrLoadPolicyResult> {
  if (params.mode === 'load') {
    if (params.allowLoadTest !== true) {
      return {
        ok: false,
        status: 'blocked_unauthorized',
        reason: 'load_test_not_authorized',
      };
    }
  } else if (params.mode === 'active_security') {
    if (params.allowActiveSecurity !== true) {
      return {
        ok: false,
        status: 'blocked_unauthorized',
        reason: 'active_security_not_authorized',
      };
    }
  } else {
    return {
      ok: false,
      status: 'blocked_unauthorized',
      reason: 'invalid_policy_mode',
    };
  }

  const urlCheck = await validateTargetUrl(params.targetUrl, params.egressPolicy);
  if (!urlCheck.ok) {
    return {
      ok: false,
      status: 'blocked_unauthorized',
      reason: urlCheck.reason,
    };
  }

  return { ok: true, url: urlCheck.url };
}

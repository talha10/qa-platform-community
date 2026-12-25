import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ObservationSchema } from '@qa/contracts';
import { buildIsolatedRunnerSpec } from '@qa/orchestrator';

const win = process.platform === 'win32';
const desktopDocker = join(process.env.LOCALAPPDATA ?? '', 'Programs/DockerDesktop/resources/bin/docker.exe');
const docker = win && existsSync(desktopDocker) ? desktopDocker : 'docker';
const connection = ['--host', win ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock'];
const image = 'node:22.23.4-bookworm@sha256:7702d8aa4d5910871692af4480eb3ba86f23047a6417a44d857d06c95d060d3f';
const limits = buildIsolatedRunnerSpec({ cpuQuota: 50_000, memoryMb: 128, pidsLimit: 32, timeoutMs: 20_000, envWhitelist: [] });

function invokeDocker(args: string[], options: { input?: string; timeout: number; signal?: AbortSignal }) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(docker, [...connection, ...args], {
      windowsHide: true, timeout: options.timeout, signal: options.signal, maxBuffer: 1024 * 1024,
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(options.input);
  });
}

async function getImageId(signal?: AbortSignal): Promise<string> {
  const inspected = (await invokeDocker(['image', 'inspect', '--format', '{{.Os}} {{.Id}}', image], { timeout: 4000, signal })).trim();
  const id = /^linux (sha256:[a-f0-9]{64})$/.exec(inspected)?.[1];
  if (!id) throw new Error('The cached Linux image is unavailable.');
  return id;
}

export async function hasIsolatedSeoRuntime(): Promise<boolean> {
  const bundle = fileURLToPath(import.meta.resolve('@qa/engines/seo-sandbox.cjs'));
  return existsSync(bundle) && Boolean(await getImageId().catch(() => null));
}

export async function analyzeSeoInSandbox(input: { html: string; pageUrl: string; statusCode: number }, signal: AbortSignal) {
  signal.throwIfAborted();
  const container = `qa-seo-${randomUUID()}`;
  try {
    const imageId = await getImageId(signal);
    const bundle = fileURLToPath(import.meta.resolve('@qa/engines/seo-sandbox.cjs'));
    const stdout = await invokeDocker([
      'run', '--interactive', '--rm', '--name', container, '--label', 'qa-platform.job=static-seo', '--pull=never',
      '--network=none', '--read-only', '--user', limits.user, '--cap-drop=ALL', '--security-opt=no-new-privileges',
      `--cpus=${limits.cpuQuota / 100_000}`, `--memory=${limits.memoryMb}m`, `--memory-swap=${limits.memoryMb}m`,
      `--pids-limit=${limits.pidsLimit}`, '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=8m', '--workdir', '/tmp', '--log-driver=none',
      '--mount', `type=bind,src=${bundle},dst=/qa-seo.cjs,readonly`, '--entrypoint', 'timeout', imageId,
      '--kill-after=2s', `${limits.timeoutMs / 1000}s`, 'node', '/qa-seo.cjs',
    ], { input: JSON.stringify(input), timeout: limits.timeoutMs + 5000, signal });
    const { isolated, analysis } = JSON.parse(stdout);
    if (isolated !== true || !analysis || !Number.isSafeInteger(analysis.h1Count) || analysis.h1Count < 0 ||
        !['title', 'metaDescription', 'lang', 'canonical', 'robotsMeta'].every((key) => analysis[key] === null || typeof analysis[key] === 'string')) {
      throw new Error('Isolated analyzer returned invalid evidence.');
    }
    const observations = ObservationSchema.array().max(200).parse(analysis.observations);
    if (observations.some((observation) => observation.url !== input.pageUrl || observation.evidenceIds.length)) {
      throw new Error('Isolated analyzer returned out-of-scope evidence.');
    }
    return { ...analysis, observations };
  } catch {
    // On client or worker interruption, the in-container deadline remains in effect.
    await invokeDocker(['container', 'rm', '--force', container], { timeout: 4000 }).catch(() => undefined);
    throw new Error('The isolated SEO analyzer did not return a valid result.');
  }
}

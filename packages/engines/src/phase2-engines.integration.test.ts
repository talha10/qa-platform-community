import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserProfile } from '@qa/contracts';
import { LocalEvidenceStore, type StoredArtifact } from '@qa/evidence';
import { createFixtureServer } from '@qa/fixture-site';
import { ENGINE_REGISTRY } from './index.js';
import { detectSitespeedDocker } from './sitespeed-perf.js';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

const DESKTOP_CHROMIUM: BrowserProfile = {
  id: 'desktop-1920',
  name: 'Desktop Chromium 1920x1080',
  browser: 'chromium',
  viewport: { width: 1920, height: 1080 },
  orientation: 'landscape',
  isMobile: false,
  deviceScaleFactor: 1,
  emulationLabel: 'emulated',
};

const DESKTOP_FIREFOX: BrowserProfile = {
  id: 'desktop-firefox',
  name: 'Desktop Firefox 1280x720',
  browser: 'firefox',
  viewport: { width: 1280, height: 720 },
  orientation: 'landscape',
  isMobile: false,
  deviceScaleFactor: 1,
  emulationLabel: 'emulated',
};

const DESKTOP_WEBKIT: BrowserProfile = {
  id: 'desktop-webkit',
  name: 'Desktop WebKit 1280x720',
  browser: 'webkit',
  viewport: { width: 1280, height: 720 },
  orientation: 'landscape',
  isMobile: false,
  deviceScaleFactor: 1,
  emulationLabel: 'emulated',
};

const baselineFixture = (artifact: StoredArtifact) => ({
  id: '44444444-4444-4444-8444-444444444444',
  approvedAt: '2026-12-16T00:00:00.000Z',
  baselineArtifactId: artifact.id,
  baselineArtifactObjectKey: artifact.objectKey,
  baselineArtifactSha256: artifact.sha256,
});

describe('@qa/engines Phase 2 integration (Playwright CDP/HAR + visual regression)', () => {
  const fixture = createFixtureServer();
  let baseUrl = '';
  let evidenceDir = '';
  let store: LocalEvidenceStore;

  beforeAll(async () => {
    const started = await fixture.start(0);
    baseUrl = started.url;
    evidenceDir = await mkdtemp(join(tmpdir(), 'qa-p2-ev-'));
    store = new LocalEvidenceStore(evidenceDir);
  });

  afterAll(async () => {
    await fixture.stop();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  const makeCtx = () => ({
    orgId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    jobId: '33333333-3333-4333-8333-333333333333',
    evidenceStore: store,
    egressPolicy: { allowedOrigins: [baseUrl], allowPrivateTargets: true, allowedLocalOrigins: [baseUrl] },
  });

  it('Playwright CDP/HAR measures timings and enforces budgets without reporting a Sitespeed.io execution', async () => {
    const captured: StoredArtifact[] = [];
    const res = await ENGINE_REGISTRY.playwright_cdp_har.run({ ...makeCtx(), onArtifact: async (a) => { captured.push(a); } }, {
      pageUrl: `${baseUrl}/about`,
      profile: DESKTOP_CHROMIUM,
      perfConfig: {
        iterations: 2,
        throttling: 'slow_4g',
        budgetLcpMs: null,
        budgetTotalBytes: 10, // intentionally tiny budget to verify budget breach observation!
        budgetMaxRequests: null,
      },
    });
    expect(res.engineId).toBe('playwright_cdp_har');
    expect(res.outcome).toBe('failed_checks');
    expect(res.metrics.some((m) => m.name === 'perf_ttfb_median_ms')).toBe(true);
    expect(res.metrics.some((m) => m.name === 'perf_total_bytes')).toBe(true);
    expect(res.observations.some((o) => o.ruleId === 'perf-budget-bytes-exceeded')).toBe(true);
    expect(res.observations[0]?.toolReference).toBe('playwright_cdp_har@1.0.0');
    expect(res.coverageNote).toContain('driver=playwright_cdp_har');
    expect(res.evidenceIds).toHaveLength(1);
    const har = JSON.parse((await store.get(captured[0]!.objectKey)).toString('utf8'));
    expect(har.driver).toBe('playwright_cdp_har');
    expect(har.waterfall[0]).toMatchObject({ url: `${baseUrl}/about`, type: 'navigation', startMs: 0, durationMs: expect.any(Number) });
    expect(har.iterations).toHaveLength(2);

    const unavailable = await ENGINE_REGISTRY.sitespeed_perf.run(makeCtx(), { pageUrl: `${baseUrl}/about`, profile: DESKTOP_CHROMIUM });
    expect(unavailable).toMatchObject({ engineId: 'sitespeed_perf', outcome: 'unsupported', diagnosticCode: 'engine_unavailable', metrics: [], evidenceIds: [] });

    const dockerStatus = await detectSitespeedDocker();
    expect(typeof dockerStatus.available).toBe('boolean');
    expect(['sitespeed_docker', 'playwright_cdp_har']).toContain(dockerStatus.driver);
  }, 30000);

  it('visual_regression captures baseline, passes identical page, and detects diff when page changes', async () => {
    const capturedArtifacts: Array<StoredArtifact & { kind: string }> = [];
    const ctx = {
      ...makeCtx(),
      onArtifact: async (a: StoredArtifact & { kind: string }) => {
        capturedArtifacts.push(a);
      },
    };

    // 1. Capture initial screenshot (no baseline yet)
    const initRes = await ENGINE_REGISTRY.visual_regression.run(ctx, {
      pageUrl: `${baseUrl}/missing`,
      profile: DESKTOP_CHROMIUM,
    });
    expect(initRes).toMatchObject({ outcome: 'skipped', diagnosticCode: 'missing_baseline', metrics: [] });
    const baselineArt = capturedArtifacts[0]!;

    // 2. Compare identical page against baseline -> 0 diff
    const sameRes = await ENGINE_REGISTRY.visual_regression.run(ctx, {
      pageUrl: `${baseUrl}/missing`,
      profile: DESKTOP_CHROMIUM,
      visualBaseline: {
        ...baselineFixture(baselineArt),
        maskSelectors: [],
        diffThreshold: 0.01,
      },
    });
    expect(sameRes.outcome).toBe('passed');
    expect(sameRes.metrics.find((m) => m.name === 'visual_diff_pixels')?.value).toBe(0);

    // 3. Mutate fixture (/missing -> 200 fixed page) -> visual diff detected!
    await fetch(`${baseUrl}/__fixture/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fixMissingPage: true }),
    });

    const diffRes = await ENGINE_REGISTRY.visual_regression.run(ctx, {
      pageUrl: `${baseUrl}/missing`,
      profile: DESKTOP_CHROMIUM,
      visualBaseline: {
        ...baselineFixture(baselineArt),
        maskSelectors: [],
        diffThreshold: 0.0001,
      },
    });
    expect(diffRes.outcome).toBe('failed_checks');
    expect(diffRes.observations.some((o) => o.ruleId === 'visual-regression-diff')).toBe(true);
    expect(diffRes.evidenceIds).toHaveLength(4);
    const proof = capturedArtifacts.filter((artifact) => artifact.kind === 'visual_comparison').pop()!;
    expect(JSON.parse((await store.get(proof.objectKey)).toString('utf8'))).toMatchObject({
      baselineArtifactId: baselineArt.id, currentArtifactId: diffRes.evidenceIds[1], diffArtifactId: diffRes.evidenceIds[2],
      threshold: 0.0001, diffRatio: expect.any(Number),
    });
  }, 30000);

  it('executes engines on Firefox and WebKit browser profiles', async () => {
    for (const profile of [DESKTOP_FIREFOX, DESKTOP_WEBKIT]) {
      const healthRes = await ENGINE_REGISTRY.playwright_health.run(makeCtx(), {
        pageUrl: `${baseUrl}/about`,
        profile,
      });
      expect(healthRes.outcome).toBe('passed');

      const perfRes = await ENGINE_REGISTRY.playwright_cdp_har.run(makeCtx(), {
        pageUrl: `${baseUrl}/about`,
        profile,
        perfConfig: {
          iterations: 1,
          throttling: 'none',
          budgetLcpMs: null,
          budgetTotalBytes: null,
          budgetMaxRequests: null,
        },
      });
      expect(perfRes.outcome).toBe('passed');
      expect(perfRes.coverageNote).toContain('driver=playwright_cdp_har');
    }
  }, 60000);

  it('visual_regression dynamic-region masking suppresses diff on a changing element', async () => {
    await fetch(`${baseUrl}/__fixture/reset`, { method: 'POST' });

    const capturedArtifacts: Array<StoredArtifact & { kind: string }> = [];
    const ctx = {
      ...makeCtx(),
      onArtifact: async (a: StoredArtifact & { kind: string }) => {
        capturedArtifacts.push(a);
      },
    };

    // 1. Capture initial unmasked artifact to seed visualBaseline
    const initRes = await ENGINE_REGISTRY.visual_regression.run(ctx, {
      pageUrl: `${baseUrl}/products`,
      profile: DESKTOP_CHROMIUM,
    });
    expect(initRes).toMatchObject({ outcome: 'skipped', diagnosticCode: 'missing_baseline' });
    const seedArt = capturedArtifacts[capturedArtifacts.length - 1]!;

    // 2. Capture masked baseline (with main > div hidden)
    await ENGINE_REGISTRY.visual_regression.run(ctx, {
      pageUrl: `${baseUrl}/products`,
      profile: DESKTOP_CHROMIUM,
      visualBaseline: {
        ...baselineFixture(seedArt),
        maskSelectors: ['main > div'],
        diffThreshold: 1,
      },
    });
    const maskedBaseline = capturedArtifacts.filter((a) => a.kind.startsWith('visual_current_')).pop()!;

    // 3. Mutate the element inside main > div
    await fetch(`${baseUrl}/__fixture/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fixProductsOverflow: true }),
    });

    // 4. With maskSelectors: ['main > div'], the changing element is masked -> 0 diff!
    const maskedRes = await ENGINE_REGISTRY.visual_regression.run(ctx, {
      pageUrl: `${baseUrl}/products`,
      profile: DESKTOP_CHROMIUM,
      visualBaseline: {
        ...baselineFixture(maskedBaseline),
        maskSelectors: ['main > div'],
        diffThreshold: 0.0001,
      },
    });
    expect(maskedRes.outcome).toBe('passed');
    expect(maskedRes.metrics.find((m) => m.name === 'visual_diff_pixels')?.value).toBe(0);

    // 5. Without masking, the same mutation triggers a visual diff
    const unmaskedRes = await ENGINE_REGISTRY.visual_regression.run(ctx, {
      pageUrl: `${baseUrl}/products`,
      profile: DESKTOP_CHROMIUM,
      visualBaseline: {
        ...baselineFixture(maskedBaseline),
        maskSelectors: [],
        diffThreshold: 0.0001,
      },
    });
    expect(unmaskedRes.outcome).toBe('failed_checks');
    expect(unmaskedRes.observations.some((o) => o.ruleId === 'visual-regression-diff')).toBe(true);

    await fetch(`${baseUrl}/__fixture/reset`, { method: 'POST' });
  }, 45000);

  it('executes a generated Playwright .spec.ts from @qa/agent-runtime against @qa/fixture-site for passing and failing cases', async () => {
    // Resolve the built sibling from this file. A relative variable import can resolve
    // against the Vitest workspace root instead of this test module.
    const agentRuntimeModulePath = new URL('../../agent-runtime/dist/functional-runner.js', import.meta.url).href;
    const { generatePlaywrightSpec } = (await import(agentRuntimeModulePath)) as {
      generatePlaywrightSpec: (params: {
        suiteName: string;
        caseTitle: string;
        baseUrl: string;
        steps: Array<{ action: string; target: string; value: string; description: string }>;
        assertions: Array<{ type: string; target: string; expected: string }>;
      }) => string;
    };

    const specDir = await mkdtemp(join(tmpdir(), 'qa-gen-spec-'));
    try {
      const configPath = join(specDir, 'playwright.config.mjs');
      await writeFile(configPath, 'export default { testDir: ".", timeout: 15000 };\n', 'utf8');

      const passSpec = generatePlaywrightSpec({
        suiteName: 'Generated Auth',
        caseTitle: 'Valid Login',
        baseUrl,
        steps: [
          { action: 'goto', target: '/login', value: '', description: 'Open login' },
          { action: 'fill', target: '#username', value: 'testuser', description: 'Username' },
          { action: 'fill', target: '#password', value: process.env.QA_FIXTURE_INPUT!, description: 'Password' },
          { action: 'click', target: 'button[type="submit"]', value: '', description: 'Submit' },
        ],
        assertions: [
          { type: 'url_contains', target: '', expected: 'account' },
          { type: 'text_visible', target: '', expected: 'Welcome, testuser' },
        ],
      });
      const passSpecPath = join(specDir, 'pass.spec.ts');
      await writeFile(passSpecPath, passSpec, 'utf8');

      const failSpec = generatePlaywrightSpec({
        suiteName: 'Generated Auth',
        caseTitle: 'Invalid Login Expects Account',
        baseUrl,
        steps: [
          { action: 'goto', target: '/login', value: '', description: 'Open login' },
          { action: 'fill', target: '#username', value: 'baduser', description: 'Bad username' },
          { action: 'fill', target: '#password', value: 'wrong', description: 'Wrong password' },
          { action: 'click', target: 'button[type="submit"]', value: '', description: 'Submit' },
        ],
        assertions: [{ type: 'url_contains', target: '', expected: 'account' }],
      });
      const failSpecPath = join(specDir, 'fail.spec.ts');
      await writeFile(failSpecPath, failSpec, 'utf8');

      const dashboardPkgJson = resolve(process.cwd(), '../../apps/dashboard/package.json');
      const pwTestCli = createRequire(dashboardPkgJson).resolve('@playwright/test/cli');
      const pwTestDir = resolve(pwTestCli, '..');
      await mkdir(join(specDir, 'node_modules', '@playwright'), { recursive: true });
      await symlink(pwTestDir, join(specDir, 'node_modules', '@playwright', 'test'), 'junction');

      const passRun = await execFileAsync(
        process.execPath,
        [pwTestCli, 'test', 'pass.spec.ts', '--config', 'playwright.config.mjs'],
        {
          cwd: specDir,
          timeout: 30000,
        },
      );
      expect(passRun.stdout).toContain('1 passed');

      let failExitCode = 0;
      let failOutput = '';
      try {
        await execFileAsync(process.execPath, [pwTestCli, 'test', 'fail.spec.ts', '--config', 'playwright.config.mjs'], {
          cwd: specDir,
          timeout: 30000,
        });
      } catch (err) {
        const execErr = err as { code?: number; stdout?: string; stderr?: string };
        failExitCode = execErr.code ?? 1;
        failOutput = `${execErr.stdout ?? ''}\n${execErr.stderr ?? ''}`;
      }
      expect(failExitCode).not.toBe(0);
      expect(failOutput).toContain('1 failed');
    } finally {
      await rm(specDir, { recursive: true, force: true });
    }
  }, 60000);
});

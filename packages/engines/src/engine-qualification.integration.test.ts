import { execFile } from 'node:child_process';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserProfile, RunScope } from '@qa/contracts';
import { runDiscovery, type EgressPolicy } from '@qa/discovery';
import { LocalEvidenceStore } from '@qa/evidence';
import {
  ENGINE_REGISTRY,
  analyzeHtmlSeo,
  detectK6Available,
  detectSecurityTools,
  detectSitespeedDocker,
  runPassiveSecurityBaseline,
  type EngineContext,
  type ExecFileLike,
} from './index.js';

const DESKTOP_PROFILE: BrowserProfile = {
  id: 'desktop-1280',
  name: 'Desktop 1280x720',
  browser: 'chromium',
  viewport: { width: 1280, height: 720 },
  orientation: 'landscape',
  isMobile: false,
  deviceScaleFactor: 1,
  emulationLabel: 'emulated',
};

describe('Phase 7A Engine Qualification Integration (Local In-Process HTTP Server)', () => {
  let server: http.Server;
  let baseUrl = '';
  let egressPolicy: EgressPolicy;
  let evidenceDir = '';
  let ctx: EngineContext;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const urlPath = (req.url ?? '/').split('?')[0];

      if (urlPath === '/seo-bad') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body><p>Minimal page without title, meta description, or h1</p></body></html>');
        return;
      }

      if (urlPath === '/seo-good') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><html lang="en"><head><title>Valid Page</title><meta name="description" content="Valid description"><link rel="canonical" href="/seo-good"></head><body><h1>Main Heading</h1></body></html>',
        );
        return;
      }

      if (urlPath === '/ok') {
        res.writeHead(200, {
          'Content-Type': 'text/plain',
          'Set-Cookie': ['sid=abc123; Path=/'],
          'Access-Control-Allow-Origin': '*',
          Server: 'local-test-httpd/1.0',
        });
        res.end('ok');
        return;
      }

      if (urlPath === '/missing') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }

      if (urlPath === '/error') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('internal error');
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Index</title></head><body><h1>Index</h1></body></html>');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind local HTTP server');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
    const origin = new URL(baseUrl).origin;
    egressPolicy = {
      allowedOrigins: [origin],
      allowPrivateTargets: true,
      allowedLocalOrigins: [origin],
    };

    evidenceDir = await mkdtemp(join(tmpdir(), 'qa-p7a-qual-'));
    ctx = {
      orgId: 'org-qual-test',
      runId: 'run-qual-test',
      jobId: 'job-qual-test',
      evidenceStore: new LocalEvidenceStore(evidenceDir),
      egressPolicy,
    };
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    if (evidenceDir) {
      await rm(evidenceDir, { recursive: true, force: true });
    }
  });

  it('detectK6Available reports truthful availability and never mocks missing binary as available', async () => {
    const realProbe = await detectK6Available();
    expect(typeof realProbe.available).toBe('boolean');
    if (!realProbe.available) {
      expect(realProbe.version).toBeNull();
      expect(realProbe.reason).toBeTruthy();
      expect(realProbe.prerequisite).toBeTruthy();
    }

    const missingExec = ((
      _cmd: string,
      _args: readonly string[],
      _options: Record<string, unknown>,
      cb: (err: NodeJS.ErrnoException | null, stdout: string, stderr: string) => void,
    ) => {
      const err = new Error('spawn k6 ENOENT') as NodeJS.ErrnoException;
      err.code = 'ENOENT';
      cb(err, '', '');
      return {} as ReturnType<ExecFileLike>;
    }) as unknown as ExecFileLike;

    const missingResult = await detectK6Available({ execFileImpl: missingExec });
    expect(missingResult.available).toBe(false);
    expect(missingResult.version).toBeNull();
    expect(missingResult.reason).toBe('k6 binary not found in PATH');
    expect(missingResult.prerequisite).toContain('k6');
  });

  it('detectSecurityTools probes all 6 tools within bounded timeout and reports missing binaries truthfully', async () => {
    const tools = await detectSecurityTools(2000);
    expect(tools.map((t) => t.tool)).toEqual([
      'zap',
      'nuclei',
      'trivy',
      'gitleaks',
      'semgrep',
      'testssl.sh',
    ]);

    for (const tool of tools) {
      expect(typeof tool.available).toBe('boolean');
      expect(tool.installPrerequisite.length).toBeGreaterThan(5);
      if (!tool.available) {
        expect(tool.version).toBeNull();
        expect(tool.reason).toBeTruthy();
      }
    }
  });

  it('runPassiveSecurityBaseline inspects local HTTP server headers/cookies and enforces egress policy', async () => {
    const result = await runPassiveSecurityBaseline(`${baseUrl}/ok`, egressPolicy, {
      timeoutMs: 3000,
    });

    expect(result.status).toBe('completed');
    expect(result.statusCode).toBe(200);

    const ruleIds = result.findings.map((f) => f.ruleId);
    expect(ruleIds).toContain('passive-insecure-http');
    expect(ruleIds).toContain('passive-missing-hsts');
    expect(ruleIds).toContain('passive-missing-csp');
    expect(ruleIds).toContain('passive-missing-x-content-type-options');
    expect(ruleIds).toContain('passive-missing-clickjacking-protection');
    expect(ruleIds).toContain('passive-missing-referrer-policy');
    expect(ruleIds).toContain('passive-insecure-cookie');
    expect(ruleIds).toContain('passive-wildcard-cors');
    expect(ruleIds).toContain('passive-server-version-disclosure');

    const blocked = await runPassiveSecurityBaseline('http://127.0.0.1:59999/blocked', egressPolicy, {
      timeoutMs: 2000,
    });
    expect(blocked.status).toBe('blocked_ssrf');
  });

  it('html_seo adapter and analyzeHtmlSeo detect missing SEO tags against local HTTP server', async () => {
    const badResult = await ENGINE_REGISTRY.html_seo.run(ctx, {
      pageUrl: `${baseUrl}/seo-bad`,
      profile: DESKTOP_PROFILE,
      timeoutMs: 3000,
    });

    expect(badResult.outcome).toBe('failed_checks');
    const badRuleIds = badResult.observations.map((o) => o.ruleId);
    expect(badRuleIds).toContain('seo-missing-title');
    expect(badRuleIds).toContain('seo-missing-meta-description');
    expect(badRuleIds).toContain('seo-missing-h1');

    const goodSeo = analyzeHtmlSeo(
      '<!doctype html><html lang="en"><head><title>Valid</title><meta name="description" content="Desc"><link rel="canonical" href="/seo-good"></head><body><h1>Hello</h1></body></html>',
      `${baseUrl}/seo-good`,
      200,
    );
    expect(goodSeo.observations).toHaveLength(0);
  });

  it('broken_links adapter detects 404 and 500 links while passing 200 OK links on local HTTP server', async () => {
    const result = await ENGINE_REGISTRY.broken_links.run(ctx, {
      pageUrl: `${baseUrl}/`,
      profile: DESKTOP_PROFILE,
      timeoutMs: 3000,
      outgoingLinks: [
        { targetUrl: `${baseUrl}/ok`, anchorText: 'Healthy Link' },
        { targetUrl: `${baseUrl}/missing`, anchorText: 'Missing Page' },
        { targetUrl: `${baseUrl}/error`, anchorText: 'Server Error Page' },
      ],
    });

    expect(result.outcome).toBe('failed_checks');
    const ruleIds = result.observations.map((o) => o.ruleId);
    expect(ruleIds).toContain('broken-link-404');
    expect(ruleIds).toContain('broken-link-5xx');
    expect(result.observations).toHaveLength(2);
  });
});

const execFileAsync = promisify(execFile);

const MOBILE_PROFILE: BrowserProfile = {
  id: 'mobile-390',
  name: 'Mobile 390x844',
  browser: 'chromium',
  viewport: { width: 390, height: 844 },
  orientation: 'portrait',
  isMobile: true,
  deviceScaleFactor: 2,
  emulationLabel: 'emulated',
};

describe('Phase 7C Engine Qualification: Multi-Page Audit, Linux Container Isolation & Optional Engines', () => {
  let server: http.Server;
  let baseUrl = '';
  let egressPolicy: EgressPolicy;
  let evidenceDir = '';
  let ctx: EngineContext;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const urlPath = (req.url ?? '/').split('?')[0];

      if (urlPath === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="en">
<head>
  <title>Landing Page</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Multi-page audit landing page">
  <link rel="canonical" href="${baseUrl}/">
</head>
<body>
  <h1>Welcome</h1>
  <nav>
    <a href="/products">Products</a>
    <a href="/broken">Broken Page</a>
    <a href="/redirect">Redirect Page</a>
    <a href="/admin">Admin Area</a>
  </nav>
</body>
</html>`);
        return;
      }

      if (urlPath === '/products') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="en">
<head>
  <title>Products</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Products catalog">
  <link rel="canonical" href="${baseUrl}/products">
</head>
<body>
  <h1>Products</h1>
  <img src="/missing.png">
  <div style="width: 900px; height: 40px; background: #eee;">Wide overflow element</div>
</body>
</html>`);
        return;
      }

      if (urlPath === '/redirect') {
        res.writeHead(302, { Location: '/products' });
        res.end();
        return;
      }

      if (urlPath === '/broken') {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><head><title>404 Not Found</title></head><body><h1>404 Not Found</h1></body></html>');
        return;
      }

      if (urlPath === '/missing.png') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('missing image');
        return;
      }

      if (urlPath === '/admin') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><head><title>Admin</title></head><body><h1>Admin</h1></body></html>');
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind Phase 7C multi-page HTTP server');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
    const origin = new URL(baseUrl).origin;
    egressPolicy = {
      allowedOrigins: [origin],
      allowPrivateTargets: true,
      allowedLocalOrigins: [origin],
    };

    evidenceDir = await mkdtemp(join(tmpdir(), 'qa-p7c-qual-'));
    ctx = {
      orgId: 'org-p7c-qual',
      runId: 'run-p7c-qual',
      jobId: 'job-p7c-qual',
      evidenceStore: new LocalEvidenceStore(evidenceDir),
      egressPolicy,
    };
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    if (evidenceDir) {
      await rm(evidenceDir, { recursive: true, force: true });
    }
  });

  it('executes multi-page technical audit across discovered inventory distinguishing passed, failed, and excluded pages', async () => {
    const scope: RunScope = {
      mode: 'FULL_SITE',
      seeds: [`${baseUrl}/`],
      allowedOrigins: [new URL(baseUrl).origin],
      allowedPaths: ['/'],
      excludes: ['/admin'],
      roleContextRef: null,
      selectedPageUrls: [],
      retestFindingIds: [],
      maxPages: 20,
      maxDepth: 2,
      maxRequests: 50,
      wallTimeMs: 15000,
      concurrency: 2,
      navigationTimeoutMs: 5000,
      respectRobotsTxt: false,
      checkExternalLinks: false,
    };

    const discovery = await runDiscovery({
      inventoryId: 'inv-p7c-qual',
      scope,
      egressPolicy,
    });

    const eligiblePages = discovery.pages.filter((p) => p.disposition === 'eligible');
    const excludedPages = discovery.pages.filter((p) => p.disposition === 'out_of_scope');
    const unreachablePages = discovery.pages.filter((p) => p.disposition === 'unreachable');

    expect(eligiblePages.some((p) => p.requestedUrl === `${baseUrl}/`)).toBe(true);
    expect(eligiblePages.some((p) => p.requestedUrl === `${baseUrl}/products`)).toBe(true);
    expect(excludedPages.some((p) => p.requestedUrl.endsWith('/admin'))).toBe(true);
    expect(unreachablePages.some((p) => p.requestedUrl.endsWith('/broken'))).toBe(true);

    // Skipped/excluded pages must not be audited by engines
    const auditedUrls = eligiblePages.map((p) => p.requestedUrl);
    expect(auditedUrls).not.toContain(`${baseUrl}/admin`);

    // 1. html_seo passes on landing page
    const seoHome = await ENGINE_REGISTRY.html_seo.run(ctx, {
      pageUrl: `${baseUrl}/`,
      profile: DESKTOP_PROFILE,
      timeoutMs: 5000,
    });
    expect(seoHome.outcome).toBe('passed');

    // 2. broken_links catches /broken (404) and /missing.png (404)
    const brokenRes = await ENGINE_REGISTRY.broken_links.run(ctx, {
      pageUrl: `${baseUrl}/`,
      profile: DESKTOP_PROFILE,
      timeoutMs: 5000,
      outgoingLinks: [
        { targetUrl: `${baseUrl}/products`, anchorText: 'Products' },
        { targetUrl: `${baseUrl}/broken`, anchorText: 'Broken Page' },
        { targetUrl: `${baseUrl}/missing.png`, anchorText: 'Missing Image' },
      ],
    });
    expect(brokenRes.outcome).toBe('failed_checks');
    expect(brokenRes.observations.filter((o) => o.ruleId === 'broken-link-404')).toHaveLength(2);

    // 3. playwright_health passes on / and fails on /broken (404)
    const healthHome = await ENGINE_REGISTRY.playwright_health.run(ctx, {
      pageUrl: `${baseUrl}/`,
      profile: DESKTOP_PROFILE,
      timeoutMs: 5000,
    });
    expect(healthHome.outcome).toBe('passed');

    const healthBroken = await ENGINE_REGISTRY.playwright_health.run(ctx, {
      pageUrl: `${baseUrl}/broken`,
      profile: DESKTOP_PROFILE,
      timeoutMs: 5000,
    });
    expect(healthBroken.outcome).toBe('failed_checks');
    expect(healthBroken.observations.some((o) => o.ruleId === 'health-http-error-status')).toBe(true);

    // 4. axe_a11y catches missing img alt on /products
    const axeProducts = await ENGINE_REGISTRY.axe_a11y.run(ctx, {
      pageUrl: `${baseUrl}/products`,
      profile: DESKTOP_PROFILE,
      timeoutMs: 5000,
    });
    expect(axeProducts.outcome).toBe('failed_checks');
    expect(axeProducts.observations.some((o) => o.ruleId === 'axe-image-alt')).toBe(true);

    // 5. responsive_dom passes on / mobile and fails overflow on /products mobile
    const respHome = await ENGINE_REGISTRY.responsive_dom.run(ctx, {
      pageUrl: `${baseUrl}/`,
      profile: MOBILE_PROFILE,
      timeoutMs: 5000,
    });
    expect(respHome.outcome).toBe('passed');

    const respProducts = await ENGINE_REGISTRY.responsive_dom.run(ctx, {
      pageUrl: `${baseUrl}/products`,
      profile: MOBILE_PROFILE,
      timeoutMs: 5000,
    });
    expect(respProducts.outcome).toBe('failed_checks');
    expect(respProducts.observations.some((o) => o.ruleId === 'responsive-horizontal-overflow')).toBe(true);

    // 6. Playwright CDP/HAR enforces budget on /products
    const perfRes = await ENGINE_REGISTRY.playwright_cdp_har.run(ctx, {
      pageUrl: `${baseUrl}/products`,
      profile: DESKTOP_PROFILE,
      timeoutMs: 10000,
      perfConfig: {
        iterations: 1,
        throttling: 'none',
        budgetLcpMs: null,
        budgetTotalBytes: 10,
        budgetMaxRequests: null,
      },
    });
    expect(perfRes.outcome).toBe('failed_checks');
    expect(perfRes.coverageNote).toContain('driver=playwright_cdp_har');
    expect(perfRes.observations.some((o) => o.ruleId === 'perf-budget-bytes-exceeded')).toBe(true);

    // 7. visual_regression captures baseline screenshot on /
    const visualRes = await ENGINE_REGISTRY.visual_regression.run(ctx, {
      pageUrl: `${baseUrl}/`,
      profile: DESKTOP_PROFILE,
      timeoutMs: 5000,
    });
    expect(visualRes).toMatchObject({ outcome: 'skipped', diagnosticCode: 'missing_baseline' });
    expect(visualRes.evidenceIds.length).toBeGreaterThan(0);

    // 8. passive_security inspects headers on /
    const secRes = await runPassiveSecurityBaseline(`${baseUrl}/`, egressPolicy, {
      timeoutMs: 3000,
    });
    expect(secRes.status).toBe('completed');
    expect(secRes.findings.some((f) => f.ruleId === 'passive-missing-csp')).toBe(true);
  }, 60000);

  it('verifies real Linux container isolation (non-root UID 65534, read-only rootfs, network=none) on Docker Desktop', async () => {
    const script =
      "const fs=require('fs'), os=require('os'); let roErr=null; try{fs.writeFileSync('/ro-test.txt','x')}catch(e){roErr=e.code}; console.log(JSON.stringify({uid:process.getuid(), gid:process.getgid(), roErr, ifaces:Object.keys(os.networkInterfaces())}))";

    const { stdout } = await execFileAsync(
      'docker',
      [
        'run',
        '--rm',
        '--user',
        '65534:65534',
        '--cap-drop=ALL',
        '--read-only',
        '--memory=128m',
        '--cpus=0.5',
        '--network=none',
        'node:22.23.4-bookworm@sha256:7702d8aa4d5910871692af4480eb3ba86f23047a6417a44d857d06c95d060d3f',
        'node',
        '-e',
        script,
      ],
      { timeout: 10000 },
    );

    const parsed = JSON.parse(stdout.trim()) as {
      uid: number;
      gid: number;
      roErr: string | null;
      ifaces: string[];
    };

    expect(parsed.uid).toBe(65534);
    expect(parsed.gid).toBe(65534);
    expect(parsed.roErr).toBe('EROFS');
    expect(parsed.ifaces).toEqual(['lo']);
  }, 15000);

  it('probes optional engines within bounded timeout and reports unavailable engines as available: false without failing core qualification', async () => {
    const probeCli = async (
      name: string,
      bin: string,
      args: string[] = ['--version'],
    ): Promise<{ engine: string; available: boolean; reason: string | null }> => {
      try {
        await execFileAsync(bin, args, { timeout: 1500 });
        return { engine: name, available: true, reason: null };
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        return {
          engine: name,
          available: false,
          reason: e.code === 'ENOENT' ? `${bin} not found in PATH` : e.message.slice(0, 120),
        };
      }
    };

    const [k6, sitespeed, securityTools, schemathesis, promptfoo, mobsf] = await Promise.all([
      detectK6Available(),
      detectSitespeedDocker(),
      detectSecurityTools(1500),
      probeCli('schemathesis', 'schemathesis'),
      probeCli('promptfoo', 'promptfoo'),
      probeCli('mobsf', 'mobsf'),
    ]);

    const statuses: Array<{ engine: string; available: boolean; reason: string | null }> = [
      { engine: 'k6', available: k6.available, reason: k6.reason },
      schemathesis,
      promptfoo,
      { engine: 'sitespeed.io', available: sitespeed.available, reason: sitespeed.reason },
      ...securityTools.map((t) => ({ engine: t.tool, available: t.available, reason: t.reason })),
      mobsf,
    ];

    expect(statuses.map((s) => s.engine).sort()).toEqual(
      [
        'gitleaks',
        'k6',
        'mobsf',
        'nuclei',
        'promptfoo',
        'schemathesis',
        'semgrep',
        'sitespeed.io',
        'testssl.sh',
        'trivy',
        'zap',
      ].sort(),
    );

    for (const status of statuses) {
      expect(typeof status.available).toBe('boolean');
      if (!status.available) {
        expect(status.available).toBe(false);
        expect(status.reason).toBeTruthy();
      }
    }
  }, 15000);
});

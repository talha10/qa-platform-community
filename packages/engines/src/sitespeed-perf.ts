import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium, firefox, webkit } from 'playwright';
import type { MetricRecord, Observation, PerformanceConfig } from '@qa/contracts';
import { validateTargetUrl } from '@qa/discovery';
import { redactHeaders, redactUrl } from '@qa/evidence';
import type { EngineAdapter, EngineContext, EngineInput } from './types.js';

const execFileAsync = promisify(execFile);

export interface SitespeedDockerStatus {
  available: boolean;
  driver: 'sitespeed_docker' | 'playwright_cdp_har';
  image: string | null;
  reason: string | null;
}

/**
 * Checks whether Docker and the local `sitespeedio/sitespeed.io` image are available.
 * Never claims Playwright CDP/HAR fallback is Sitespeed.io Docker.
 */
export async function detectSitespeedDocker(
  imageName = 'sitespeedio/sitespeed.io:latest',
): Promise<SitespeedDockerStatus> {
  try {
    const { stdout } = await execFileAsync('docker', ['image', 'inspect', imageName, '--format', '{{.Id}}'], {
      timeout: 3000,
    });
    const imageId = stdout.trim();
    if (imageId) {
      return {
        available: true,
        driver: 'sitespeed_docker',
        image: imageName,
        reason: null,
      };
    }
    return {
      available: false,
      driver: 'playwright_cdp_har',
      image: null,
      reason: `Docker image ${imageName} not found locally`,
    };
  } catch (err) {
    return {
      available: false,
      driver: 'playwright_cdp_har',
      image: null,
      reason: (err as Error).message.slice(0, 200),
    };
  }
}

const THROTTLE_PROFILES = {
  none: null,
  slow_4g: { offline: false, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, latency: 150 },
  fast_3g: { offline: false, downloadThroughput: (1.5 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, latency: 562.5 },
} as const;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid]! : Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 100) / 100;
}

export const playwrightCdpHarAdapter: EngineAdapter = {
  id: 'playwright_cdp_har',
  version: '1.0.0',
  capabilities: () => ['playwright_chromium', 'playwright_cdp_har'],
  async run(ctx: EngineContext, input: EngineInput, signal?: AbortSignal) {
    const startedAt = new Date().toISOString();
    const check = await validateTargetUrl(input.pageUrl, ctx.egressPolicy);
    if (!check.ok) {
      return {
        schemaVersion: '1.0',
        engineId: 'playwright_cdp_har',
        engineVersion: '1.0.0',
        runId: ctx.runId,
        jobId: ctx.jobId,
        pageUrl: input.pageUrl,
        profileId: input.profile.id,
        outcome: 'error',
        startedAt,
        endedAt: new Date().toISOString(),
        observations: [],
        metrics: [],
        evidenceIds: [],
        coverageNote: null,
        diagnosticCode: 'policy_block',
        diagnosticMessage: check.reason,
      };
    }

    const cfg: PerformanceConfig = input.perfConfig ?? {
      iterations: 3,
      throttling: 'none',
      budgetLcpMs: null,
      budgetTotalBytes: null,
      budgetMaxRequests: null,
    };

    const launcher =
      input.profile.browser === 'firefox' ? firefox : input.profile.browser === 'webkit' ? webkit : chromium;

    const browser = await launcher.launch({ headless: true });
    const iterationMetrics: Array<{
      ttfbMs: number;
      domContentLoadedMs: number;
      loadMs: number;
      totalBytes: number;
      requestCount: number;
      waterfall: Array<{ url: string; type: string; startMs: number; durationMs: number; transferSize: number }>;
    }> = [];
    const harEntries: Array<Record<string, unknown>> = [];

    try {
      for (let iter = 0; iter < cfg.iterations; iter++) {
        if (signal?.aborted) break;
        const context = await browser.newContext({
          serviceWorkers: 'block',
          viewport: input.profile.viewport,
          isMobile: input.profile.isMobile,
          deviceScaleFactor: input.profile.deviceScaleFactor,
        });

        await context.route('**/*', async (route) => {
          const reqUrl = route.request().url();
          if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
            await route.continue();
            return;
          }
          const c = await validateTargetUrl(reqUrl, ctx.egressPolicy);
          if (!c.ok) {
            await route.abort('blockedbyclient');
            return;
          }
          await route.continue();
        });

        const page = await context.newPage();

        // Apply CDP network throttling when using Chromium
        const throttle = THROTTLE_PROFILES[cfg.throttling];
        if (throttle && input.profile.browser === 'chromium') {
          const cdp = await context.newCDPSession(page);
          await cdp.send('Network.enable');
          await cdp.send('Network.emulateNetworkConditions', throttle);
        }

        const iterEntries: Array<Record<string, unknown>> = [];
        page.on('response', async (resp) => {
          if (iter === 0) {
            const req = resp.request();
            iterEntries.push({
              startedDateTime: new Date().toISOString(),
              request: {
                method: req.method(),
                url: redactUrl(req.url()),
                headers: redactHeaders(req.headers()),
              },
              response: {
                status: resp.status(),
                statusText: resp.statusText(),
                headers: redactHeaders(resp.headers()),
                content: {
                  mimeType: resp.headers()['content-type'] ?? 'application/octet-stream',
                },
              },
            });
          }
        });

        await page.goto(input.pageUrl, {
          waitUntil: 'load',
          timeout: input.timeoutMs ?? 30000,
        });

        const timing = await page.evaluate(() => {
          const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
          const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
          const totalBytes = resources.reduce((acc, r) => acc + (r.transferSize || 0), 0) + (nav?.transferSize ?? 0);
          if (!nav || nav.responseStart <= 0 || nav.loadEventEnd <= 0) return null;
          return {
            ttfbMs: Math.round(nav.responseStart - nav.requestStart),
            domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd),
            loadMs: Math.round(nav.loadEventEnd),
            totalBytes,
            requestCount: resources.length + 1,
            waterfall: [nav, ...resources.slice(0, 100)].map((r) => ({
              url: r.name,
              type: r === nav ? 'navigation' : r.initiatorType,
              startMs: Math.round(r.startTime * 100) / 100,
              durationMs: Math.round(r.duration * 100) / 100,
              transferSize: r.transferSize || 0,
            })),
          };
        });

        if (timing) iterationMetrics.push({
          ...timing,
          waterfall: timing.waterfall.map((w) => ({ ...w, url: redactUrl(w.url) })),
        });
        if (iter === 0) harEntries.push(...iterEntries);
        await context.close();
      }

      if (iterationMetrics.length === 0) {
        return {
          schemaVersion: '1.0',
          engineId: 'playwright_cdp_har',
          engineVersion: '1.0.0',
          runId: ctx.runId,
          jobId: ctx.jobId,
          pageUrl: input.pageUrl,
          profileId: input.profile.id,
          outcome: signal?.aborted ? 'cancelled' : 'error',
          startedAt,
          endedAt: new Date().toISOString(),
          observations: [],
          metrics: [],
          evidenceIds: [],
          coverageNote: null,
          diagnosticCode: signal?.aborted ? 'cancelled' : 'navigation_timing_missing',
          diagnosticMessage: signal?.aborted ? null : 'Browser returned no completed navigation timing.',
        };
      }

      const medTtfb = median(iterationMetrics.map((m) => m.ttfbMs));
      const medDcl = median(iterationMetrics.map((m) => m.domContentLoadedMs));
      const medLoad = median(iterationMetrics.map((m) => m.loadMs));
      const medBytes = median(iterationMetrics.map((m) => m.totalBytes));
      const medReqs = median(iterationMetrics.map((m) => m.requestCount));

      const metrics: MetricRecord[] = [
        { name: 'perf_ttfb_median_ms', value: medTtfb, unit: 'ms', labVsField: 'lab', profileId: input.profile.id },
        { name: 'perf_dcl_median_ms', value: medDcl, unit: 'ms', labVsField: 'lab', profileId: input.profile.id },
        { name: 'perf_load_median_ms', value: medLoad, unit: 'ms', labVsField: 'lab', profileId: input.profile.id },
        { name: 'perf_total_bytes', value: medBytes, unit: 'bytes', labVsField: 'lab', profileId: input.profile.id },
        { name: 'perf_request_count', value: medReqs, unit: 'count', labVsField: 'lab', profileId: input.profile.id },
      ];

      // Store redacted HAR + waterfall evidence
      const harArtifact = await ctx.evidenceStore.put({
        orgId: ctx.orgId,
        runId: ctx.runId,
        ext: 'har.json',
        mimeType: 'application/json',
        data: JSON.stringify(
          {
            driver: 'playwright_cdp_har',
            log: {
              version: '1.2',
              creator: { name: 'qa-platform-playwright-cdp-har', version: '1.0.0' },
              entries: harEntries,
            },
            waterfall: iterationMetrics[0]?.waterfall ?? [],
            iterations: iterationMetrics.map(({ waterfall: _w, ...rest }) => rest),
          },
          null,
          2,
        ),
      });
      if (ctx.onArtifact) {
        await ctx.onArtifact({ ...harArtifact, kind: `har_waterfall_${input.profile.id}` });
      }

      // Check performance budgets
      const observations: Observation[] = [];
      if (cfg.budgetTotalBytes !== null && medBytes > cfg.budgetTotalBytes) {
        observations.push({
          ruleId: 'perf-budget-bytes-exceeded',
          category: 'performance',
          severity: 'medium',
          confidence: 'confirmed',
          title: `Page weight (${medBytes} B) exceeded budget (${cfg.budgetTotalBytes} B)`,
          description: `Median transfer size across ${iterationMetrics.length} iteration(s) exceeded configured budget.`,
          actual: `${medBytes} bytes`,
          expected: `<= ${cfg.budgetTotalBytes} bytes`,
          expectationSource: 'Configured performance budget',
          url: input.pageUrl,
          selector: null,
          profileId: input.profile.id,
          reproducibleSteps: [`Load ${input.pageUrl} (${cfg.iterations} iterations, throttling=${cfg.throttling})`],
          evidenceIds: [harArtifact.id],
          fingerprintParts: [input.pageUrl, input.profile.id, 'perf-budget-bytes-exceeded'],
          remediation: 'Compress assets, remove unused JS/CSS, or optimize images.',
          toolReference: 'playwright_cdp_har@1.0.0',
          limitations: 'Lab measurement via local Playwright CDP/HAR driver (not Sitespeed.io Docker); does not represent CrUX field data.',
        });
      }
      if (cfg.budgetMaxRequests !== null && medReqs > cfg.budgetMaxRequests) {
        observations.push({
          ruleId: 'perf-budget-requests-exceeded',
          category: 'performance',
          severity: 'medium',
          confidence: 'confirmed',
          title: `Request count (${medReqs}) exceeded budget (${cfg.budgetMaxRequests})`,
          description: `Median request count across ${iterationMetrics.length} iteration(s) exceeded configured budget.`,
          actual: `${medReqs} requests`,
          expected: `<= ${cfg.budgetMaxRequests} requests`,
          expectationSource: 'Configured performance budget',
          url: input.pageUrl,
          selector: null,
          profileId: input.profile.id,
          reproducibleSteps: [`Load ${input.pageUrl} and inspect HAR waterfall`],
          evidenceIds: [harArtifact.id],
          fingerprintParts: [input.pageUrl, input.profile.id, 'perf-budget-requests-exceeded'],
          remediation: 'Bundle or defer non-critical subresources.',
          toolReference: 'playwright_cdp_har@1.0.0',
          limitations: 'Lab measurement via local Playwright CDP/HAR driver (not Sitespeed.io Docker).',
        });
      }

      return {
        schemaVersion: '1.0',
        engineId: 'playwright_cdp_har',
        engineVersion: '1.0.0',
        runId: ctx.runId,
        jobId: ctx.jobId,
        pageUrl: input.pageUrl,
        profileId: input.profile.id,
        outcome: iterationMetrics.length < cfg.iterations ? 'partial' : observations.length > 0 ? 'failed_checks' : 'passed',
        startedAt,
        endedAt: new Date().toISOString(),
        observations,
        metrics,
        evidenceIds: [harArtifact.id],
        coverageNote: `${iterationMetrics.length} iteration(s), throttling=${cfg.throttling === 'none' || input.profile.browser === 'chromium' ? cfg.throttling : 'none (CDP throttling requires chromium)'}, driver=playwright_cdp_har (Playwright CDP/HAR, not Sitespeed.io Docker)`,
        diagnosticCode: iterationMetrics.length < cfg.iterations ? 'incomplete_iterations' : null,
        diagnosticMessage: iterationMetrics.length < cfg.iterations ? `${iterationMetrics.length} of ${cfg.iterations} requested iterations completed.` : null,
      };
    } catch (err) {
      return {
        schemaVersion: '1.0',
        engineId: 'playwright_cdp_har',
        engineVersion: '1.0.0',
        runId: ctx.runId,
        jobId: ctx.jobId,
        pageUrl: input.pageUrl,
        profileId: input.profile.id,
        outcome: 'error',
        startedAt,
        endedAt: new Date().toISOString(),
        observations: [],
        metrics: [],
        evidenceIds: [],
        coverageNote: null,
        diagnosticCode: 'engine_error',
        diagnosticMessage: (err as Error).message.slice(0, 300),
      };
    } finally {
      await browser.close().catch(() => undefined);
    }
  },
};

export const sitespeedPerfAdapter: EngineAdapter = {
  id: 'sitespeed_perf',
  version: '1.0.0',
  capabilities: () => ['sitespeed_docker'],
  async run(ctx, input) {
    const now = new Date().toISOString();
    return {
      schemaVersion: '1.0', engineId: 'sitespeed_perf', engineVersion: '1.0.0', runId: ctx.runId, jobId: ctx.jobId,
      pageUrl: input.pageUrl, profileId: input.profile.id, startedAt: now, endedAt: now, outcome: 'unsupported',
      metrics: [], observations: [], evidenceIds: [], coverageNote: null, diagnosticCode: 'engine_unavailable',
      diagnosticMessage: 'A qualified Sitespeed.io runtime is unavailable. Select Playwright CDP/HAR for browser measurements.',
    };
  },
};

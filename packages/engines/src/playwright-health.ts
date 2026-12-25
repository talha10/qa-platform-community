import { chromium } from 'playwright';
import type { Observation } from '@qa/contracts';
import { validateTargetUrl } from '@qa/discovery';
import { redactText, redactUrl } from '@qa/evidence';
import type { EngineAdapter, EngineContext, EngineInput } from './types.js';

export const playwrightHealthAdapter: EngineAdapter = {
  id: 'playwright_health',
  version: '1.50.1',
  capabilities: () => ['playwright_chromium'],
  async run(ctx: EngineContext, input: EngineInput, signal?: AbortSignal) {
    const startedAt = new Date().toISOString();
    const observations: Observation[] = [];
    const evidenceIds: string[] = [];
    const timeoutMs = input.timeoutMs ?? 20000;

    const urlCheck = await validateTargetUrl(input.pageUrl, ctx.egressPolicy);
    if (!urlCheck.ok) {
      return {
        schemaVersion: '1.0',
        engineId: 'playwright_health',
        engineVersion: '1.50.1',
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
        diagnosticMessage: urlCheck.reason,
      };
    }

    const browser = await chromium.launch({ headless: true });
    try {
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
        const check = await validateTargetUrl(reqUrl, ctx.egressPolicy);
        if (!check.ok) {
          await route.abort('blockedbyclient');
          return;
        }
        await route.continue();
      });

      const page = await context.newPage();
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      const failedRequests: Array<{ url: string; reason: string }> = [];
      const errorResponses: Array<{ url: string; status: number }> = [];

      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(redactText(msg.text()));
        }
      });
      page.on('pageerror', (err) => {
        pageErrors.push(redactText(err.message));
      });
      page.on('requestfailed', (req) => {
        failedRequests.push({
          url: redactUrl(req.url()),
          reason: req.failure()?.errorText ?? 'request_failed',
        });
      });
      page.on('response', (resp) => {
        if (resp.status() >= 400) {
          errorResponses.push({ url: redactUrl(resp.url()), status: resp.status() });
        }
      });

      if (signal?.aborted) {
        return {
          schemaVersion: '1.0',
          engineId: 'playwright_health',
          engineVersion: '1.50.1',
          runId: ctx.runId,
          jobId: ctx.jobId,
          pageUrl: input.pageUrl,
          profileId: input.profile.id,
          outcome: 'cancelled',
          startedAt,
          endedAt: new Date().toISOString(),
          observations: [],
          metrics: [],
          evidenceIds: [],
          coverageNote: 'Cancelled before navigation',
          diagnosticCode: 'cancelled',
          diagnosticMessage: null,
        };
      }

      const navStart = Date.now();
      const response = await page.goto(input.pageUrl, { waitUntil: 'networkidle', timeout: timeoutMs });
      const loadTimeMs = Date.now() - navStart;
      const status = response?.status() ?? 0;

      if (status >= 400) {
        observations.push({
          ruleId: 'health-http-error-status',
          category: 'health',
          severity: status >= 500 ? 'critical' : 'high',
          confidence: 'confirmed',
          title: `Page returned HTTP ${status}`,
          description: `Navigating to ${input.pageUrl} returned HTTP status ${status}.`,
          actual: `HTTP ${status}`,
          expected: 'HTTP 2xx/3xx',
          expectationSource: 'HTTP specification / technical health baseline',
          url: input.pageUrl,
          selector: null,
          profileId: input.profile.id,
          reproducibleSteps: [`Navigate to ${input.pageUrl}`],
          evidenceIds: [],
          fingerprintParts: [input.pageUrl, String(status)],
          remediation: 'Verify route handler, server health, or remove broken internal links.',
          toolReference: 'playwright@1.50.1',
          limitations: null,
        });
      }

      if (pageErrors.length > 0) {
        observations.push({
          ruleId: 'health-uncaught-js-error',
          category: 'health',
          severity: 'high',
          confidence: 'confirmed',
          title: `Uncaught JavaScript exception (${pageErrors.length})`,
          description: `Uncaught runtime error(s) observed during page load.`,
          actual: pageErrors.slice(0, 3).join('; '),
          expected: 'Zero uncaught pageerror exceptions',
          expectationSource: 'Browser runtime health',
          url: input.pageUrl,
          selector: null,
          profileId: input.profile.id,
          reproducibleSteps: [`Open ${input.pageUrl} in Chromium`],
          evidenceIds: [],
          fingerprintParts: [input.pageUrl, pageErrors[0] ?? 'pageerror'],
          remediation: 'Fix the uncaught JavaScript exception in the page bundle.',
          toolReference: 'playwright@1.50.1',
          limitations: null,
        });
      }

      if (consoleErrors.length > 0) {
        observations.push({
          ruleId: 'health-console-error',
          category: 'health',
          severity: 'medium',
          confidence: 'confirmed',
          title: `Console errors (${consoleErrors.length})`,
          description: `Browser console.error messages emitted during page load.`,
          actual: consoleErrors.slice(0, 3).join('; '),
          expected: 'Zero console.error messages',
          expectationSource: 'Browser runtime health',
          url: input.pageUrl,
          selector: null,
          profileId: input.profile.id,
          reproducibleSteps: [`Open ${input.pageUrl} and inspect DevTools console`],
          evidenceIds: [],
          fingerprintParts: [input.pageUrl, consoleErrors[0] ?? 'console'],
          remediation: 'Resolve the underlying error logged to console.',
          toolReference: 'playwright@1.50.1',
          limitations: null,
        });
      }

      const logArtifact = await ctx.evidenceStore.put({
        orgId: ctx.orgId,
        runId: ctx.runId,
        ext: 'json',
        mimeType: 'application/json',
        data: JSON.stringify(
          {
            url: redactUrl(input.pageUrl),
            status,
            loadTimeMs,
            pageErrors,
            consoleErrors,
            failedRequests,
            errorResponses,
          },
          null,
          2,
        ),
      });
      evidenceIds.push(logArtifact.id);
      if (ctx.onArtifact) {
        await ctx.onArtifact({ ...logArtifact, kind: 'health_log' });
      }
      for (const obs of observations) {
        obs.evidenceIds = [...evidenceIds];
      }

      return {
        schemaVersion: '1.0',
        engineId: 'playwright_health',
        engineVersion: '1.50.1',
        runId: ctx.runId,
        jobId: ctx.jobId,
        pageUrl: input.pageUrl,
        profileId: input.profile.id,
        outcome: observations.length > 0 ? 'failed_checks' : 'passed',
        startedAt,
        endedAt: new Date().toISOString(),
        observations,
        metrics: [
          { name: 'http_status', value: status, unit: 'code', labVsField: 'deterministic', profileId: input.profile.id },
          { name: 'navigation_ms', value: loadTimeMs, unit: 'ms', labVsField: 'lab', profileId: input.profile.id },
          { name: 'console_errors', value: consoleErrors.length, unit: 'count', labVsField: 'deterministic', profileId: input.profile.id },
        ],
        evidenceIds,
        coverageNote: 'Observed initial page load and networkidle state',
        diagnosticCode: null,
        diagnosticMessage: null,
      };
    } catch (err) {
      return {
        schemaVersion: '1.0',
        engineId: 'playwright_health',
        engineVersion: '1.50.1',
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
        diagnosticCode: (err as Error).message.toLowerCase().includes('timeout') ? 'timeout' : 'engine_error',
        diagnosticMessage: (err as Error).message.slice(0, 300),
      };
    } finally {
      await browser.close().catch(() => undefined);
    }
  },
};

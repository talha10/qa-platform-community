import net from 'node:net';
import lighthouse from 'lighthouse';
import { chromium } from 'playwright';
import type { MetricRecord, Observation } from '@qa/contracts';
import { validateTargetUrl } from '@qa/discovery';
import type { EngineAdapter, EngineContext, EngineInput } from './types.js';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to allocate debug port'));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export const lighthouseAdapter: EngineAdapter = {
  id: 'lighthouse',
  version: '12.4.0',
  capabilities: () => ['playwright_chromium', 'lighthouse_local'],
  async run(ctx: EngineContext, input: EngineInput, signal?: AbortSignal) {
    const startedAt = new Date().toISOString();
    const check = await validateTargetUrl(input.pageUrl, ctx.egressPolicy);
    if (!check.ok) {
      return {
        schemaVersion: '1.0',
        engineId: 'lighthouse',
        engineVersion: '12.4.0',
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

    if (signal?.aborted) {
      return {
        schemaVersion: '1.0',
        engineId: 'lighthouse',
        engineVersion: '12.4.0',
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
        coverageNote: null,
        diagnosticCode: 'cancelled',
        diagnosticMessage: null,
      };
    }

    let port: number;
    try {
      port = await getFreePort();
    } catch (err) {
      return {
        schemaVersion: '1.0',
        engineId: 'lighthouse',
        engineVersion: '12.4.0',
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
        diagnosticMessage: (err as Error).message,
      };
    }

    const browser = await chromium.launch({
      headless: true,
      args: [`--remote-debugging-port=${port}`, '--no-first-run', '--no-default-browser-check'],
    });

    try {
      const runnerResult = await lighthouse(input.pageUrl, {
        port,
        output: 'json',
        logLevel: 'error',
        onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
        formFactor: input.profile.isMobile ? 'mobile' : 'desktop',
        screenEmulation: {
          mobile: input.profile.isMobile,
          width: input.profile.viewport.width,
          height: input.profile.viewport.height,
          deviceScaleFactor: input.profile.deviceScaleFactor,
          disabled: false,
        },
      });

      const lhr = runnerResult?.lhr;
      if (!lhr) {
        throw new Error('Lighthouse returned empty LHR');
      }

      const metrics: MetricRecord[] = [];
      for (const [catKey, cat] of Object.entries(lhr.categories)) {
        if (typeof cat.score === 'number') {
          metrics.push({
            name: `lighthouse_${catKey}_score`,
            value: Math.round(cat.score * 100),
            unit: 'score_0_100',
            labVsField: 'lab',
            profileId: input.profile.id,
          });
        }
      }

      const auditIds = [
        ['largest-contentful-paint', 'lcp_ms', 'ms'],
        ['cumulative-layout-shift', 'cls', 'score'],
        ['first-contentful-paint', 'fcp_ms', 'ms'],
        ['total-blocking-time', 'tbt_ms', 'ms'],
        ['speed-index', 'speed_index_ms', 'ms'],
        ['server-response-time', 'ttfb_ms', 'ms'],
      ] as const;

      for (const [auditId, metricName, unit] of auditIds) {
        const val = lhr.audits[auditId]?.numericValue;
        if (typeof val === 'number' && Number.isFinite(val)) {
          metrics.push({
            name: metricName,
            value: Math.round(val * 100) / 100,
            unit,
            labVsField: 'lab',
            profileId: input.profile.id,
          });
        }
      }

      const observations: Observation[] = [];
      const perfScore = lhr.categories.performance?.score;
      if (typeof perfScore === 'number' && perfScore < 0.7) {
        observations.push({
          ruleId: 'perf-lighthouse-low-score',
          category: 'performance',
          severity: perfScore < 0.5 ? 'high' : 'medium',
          confidence: 'confirmed',
          title: `Low Lighthouse lab performance score (${Math.round(perfScore * 100)}/100)`,
          description: `Local Lighthouse lab audit scored ${Math.round(perfScore * 100)}/100 for profile ${input.profile.id}.`,
          actual: `${Math.round(perfScore * 100)}/100 (lab)`,
          expected: '>= 70/100 (lab baseline)',
          expectationSource: 'Lighthouse local lab audit T-04',
          url: input.pageUrl,
          selector: null,
          profileId: input.profile.id,
          reproducibleSteps: [`Run Lighthouse (${input.profile.isMobile ? 'mobile' : 'desktop'}) against ${input.pageUrl}`],
          evidenceIds: [],
          fingerprintParts: [input.pageUrl, input.profile.id, 'perf-lighthouse-low-score'],
          remediation: 'Inspect LCP/TBT/CLS lab metrics and optimize blocking assets.',
          toolReference: `lighthouse@${lhr.lighthouseVersion}`,
          limitations: 'Local lab simulation; does not represent CrUX real-user field data or INP.',
        });
      }

      const artifact = await ctx.evidenceStore.put({
        orgId: ctx.orgId,
        runId: ctx.runId,
        ext: 'json',
        mimeType: 'application/json',
        data: JSON.stringify(
          {
            lighthouseVersion: lhr.lighthouseVersion,
            finalDisplayedUrl: lhr.finalDisplayedUrl,
            categories: Object.fromEntries(
              Object.entries(lhr.categories).map(([k, v]) => [k, { score: v.score }]),
            ),
            metrics,
          },
          null,
          2,
        ),
      });
      if (ctx.onArtifact) {
        await ctx.onArtifact({ ...artifact, kind: 'lighthouse_lhr' });
      }
      for (const obs of observations) {
        obs.evidenceIds = [artifact.id];
      }

      return {
        schemaVersion: '1.0',
        engineId: 'lighthouse',
        engineVersion: lhr.lighthouseVersion ?? '12.4.0',
        runId: ctx.runId,
        jobId: ctx.jobId,
        pageUrl: input.pageUrl,
        profileId: input.profile.id,
        outcome: observations.length > 0 ? 'failed_checks' : 'passed',
        startedAt,
        endedAt: new Date().toISOString(),
        observations,
        metrics,
        evidenceIds: [artifact.id],
        coverageNote: `Local Lighthouse lab audit (${input.profile.emulationLabel})`,
        diagnosticCode: null,
        diagnosticMessage: null,
      };
    } catch (err) {
      return {
        schemaVersion: '1.0',
        engineId: 'lighthouse',
        engineVersion: '12.4.0',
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

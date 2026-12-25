import AxeBuilder from '@axe-core/playwright';
import { chromium } from 'playwright';
import type { Observation, Severity } from '@qa/contracts';
import { bindReadOnlySession, validateTargetUrl, verifyReadOnlySession } from '@qa/discovery';
import type { EngineAdapter, EngineContext, EngineInput } from './types.js';

function mapAxeImpact(impact: string | null | undefined): Severity {
  if (impact === 'critical') return 'critical';
  if (impact === 'serious') return 'high';
  if (impact === 'moderate') return 'medium';
  return 'low';
}

export const axeA11yAdapter: EngineAdapter = {
  id: 'axe_a11y',
  version: '4.10.2',
  capabilities: () => ['playwright_chromium', 'axe_core'],
  async run(ctx: EngineContext, input: EngineInput, signal?: AbortSignal) {
    const startedAt = new Date().toISOString();
    const check = await validateTargetUrl(input.pageUrl, ctx.egressPolicy);
    if (!check.ok) {
      return {
        schemaVersion: '1.0',
        engineId: 'axe_a11y',
        engineVersion: '4.10.2',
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

    const browser = await chromium.launch({ headless: true });
    const abortBrowser = () => { void browser.close().catch(() => undefined); };
    try {
      signal?.addEventListener('abort', abortBrowser, { once: true });
      signal?.throwIfAborted();
      const context = await browser.newContext({
        viewport: input.profile.viewport,
        isMobile: input.profile.isMobile,
        serviceWorkers: 'block',
      });
      if (ctx.readOnlySession) {
        if (!await verifyReadOnlySession(ctx.readOnlySession, ctx.egressPolicy, signal)) throw new Error('Protected session could not be verified.');
        // axe evaluates its trusted bundle through Playwright. The protected response CSP blocks all page scripts.
        await bindReadOnlySession(context, ctx.readOnlySession, ctx.egressPolicy, 1, signal, true);
      } else await context.route('**/*', async (route) => {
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
      const response = await page.goto(input.pageUrl, {
        waitUntil: 'networkidle',
        timeout: input.timeoutMs ?? 20000,
      });
      if (ctx.readOnlySession && (!response?.ok() || page.url() !== input.pageUrl)) throw new Error('Protected page unavailable.');
      if (signal?.aborted) {
        return {
          schemaVersion: '1.0',
          engineId: 'axe_a11y',
          engineVersion: '4.10.2',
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

      const axe = new AxeBuilder({ page });
      if (ctx.readOnlySession) axe.setLegacyMode().options({ iframes: false });
      const results = await axe.analyze();
      const observations: Observation[] = results.violations.map((v) => {
        const firstTarget = ctx.readOnlySession ? null : v.nodes[0]?.target.join(' ') ?? null;
        return {
          ruleId: `axe-${v.id}`,
          category: 'a11y',
          severity: mapAxeImpact(v.impact),
          confidence: 'confirmed',
          title: `${v.help} (${v.nodes.length} node(s))`,
          description: `${v.description} [Tags: ${v.tags.join(', ')}]`,
          actual: ctx.readOnlySession ? `Failed rule ${v.id} on ${v.nodes.length} element(s)`
            : v.nodes[0]?.failureSummary ?? `Failed rule ${v.id} on ${v.nodes.length} element(s)`,
          expected: `Zero violations for axe rule ${v.id}`,
          expectationSource: `axe-core@4.10.2 (${v.helpUrl})`,
          url: input.pageUrl,
          selector: firstTarget,
          profileId: input.profile.id,
          reproducibleSteps: [`Open ${input.pageUrl} and run axe-core rule "${v.id}"`],
          evidenceIds: [],
          fingerprintParts: [input.pageUrl, v.id, firstTarget ?? 'page'],
          remediation: `${v.help}. Reference: ${v.helpUrl}`,
          toolReference: 'axe-core@4.10.2',
          limitations: 'Automated accessibility checks do not prove full WCAG conformity; manual keyboard/screen-reader review required.',
        };
      });

      const artifact = await ctx.evidenceStore.put({
        orgId: ctx.orgId,
        runId: ctx.runId,
        ext: 'json',
        mimeType: 'application/json',
        data: JSON.stringify(
          {
            url: input.pageUrl,
            violations: results.violations.length,
            passes: results.passes.length,
            incomplete: results.incomplete.length,
            inapplicable: results.inapplicable.length,
          },
          null,
          2,
        ),
      });
      if (ctx.onArtifact) {
        await ctx.onArtifact({ ...artifact, kind: 'axe_summary' });
      }
      for (const obs of observations) {
        obs.evidenceIds = [artifact.id];
      }

      return {
        schemaVersion: '1.0',
        engineId: 'axe_a11y',
        engineVersion: '4.10.2',
        runId: ctx.runId,
        jobId: ctx.jobId,
        pageUrl: input.pageUrl,
        profileId: input.profile.id,
        outcome: observations.length > 0 ? 'failed_checks' : 'passed',
        startedAt,
        endedAt: new Date().toISOString(),
        observations,
        metrics: [
          { name: 'axe_violations', value: results.violations.length, unit: 'count', labVsField: 'deterministic', profileId: input.profile.id },
          { name: 'axe_incomplete', value: results.incomplete.length, unit: 'count', labVsField: 'deterministic', profileId: input.profile.id },
          { name: 'axe_passes', value: results.passes.length, unit: 'count', labVsField: 'deterministic', profileId: input.profile.id },
        ],
        evidenceIds: [artifact.id],
        coverageNote: `axe-core ran on ${ctx.readOnlySession ? (ctx.readOnlySession.inlineScriptSha256 ? 'approved HTML with one hash-approved inline script' : 'approved static HTML') : 'initial rendered DOM'} (${results.incomplete.length} incomplete rules require manual review).`,
        diagnosticCode: null,
        diagnosticMessage: null,
      };
    } catch (err) {
      return {
        schemaVersion: '1.0',
        engineId: 'axe_a11y',
        engineVersion: '4.10.2',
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
        diagnosticMessage: ctx.readOnlySession ? 'Protected accessibility check did not complete.' : (err as Error).message.slice(0, 300),
      };
    } finally {
      signal?.removeEventListener('abort', abortBrowser);
      await browser.close().catch(() => undefined);
    }
  },
};

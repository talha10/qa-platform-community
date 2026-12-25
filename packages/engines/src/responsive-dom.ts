import { chromium, firefox, webkit } from 'playwright';
import type { Observation } from '@qa/contracts';
import { validateTargetUrl } from '@qa/discovery';
import type { EngineAdapter, EngineContext, EngineInput } from './types.js';

export const responsiveDomAdapter: EngineAdapter = {
  id: 'responsive_dom',
  version: '1.0.0',
  capabilities: () => ['playwright_chromium'],
  async run(ctx: EngineContext, input: EngineInput, signal?: AbortSignal) {
    const startedAt = new Date().toISOString();
    const check = await validateTargetUrl(input.pageUrl, ctx.egressPolicy);
    if (!check.ok) {
      return {
        schemaVersion: '1.0',
        engineId: 'responsive_dom',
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

    const launcher =
      input.profile.browser === 'firefox' ? firefox : input.profile.browser === 'webkit' ? webkit : chromium;

    const browser = await launcher.launch({ headless: true });
    try {
      const vp =
        input.profile.orientation === 'portrait' && input.profile.viewport.width > input.profile.viewport.height
          ? { width: input.profile.viewport.height, height: input.profile.viewport.width }
          : input.profile.viewport;
      const context = await browser.newContext({
        serviceWorkers: 'block',
        viewport: vp,
        isMobile: input.profile.browser === 'firefox' ? false : input.profile.isMobile,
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
      await page.goto(input.pageUrl, {
        waitUntil: 'networkidle',
        timeout: input.timeoutMs ?? 20000,
      });

      if (signal?.aborted) {
        return {
          schemaVersion: '1.0',
          engineId: 'responsive_dom',
          engineVersion: '1.0.0',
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

      const layout = await page.evaluate((targetVw) => {
        const vw = targetVw;
        const docScrollWidth = Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0);

        // Find elements overflowing viewport that are NOT inside an intentional scroll container
        const overflowingSelectors: string[] = [];
        const all = Array.from(document.querySelectorAll('body *'));
        for (const el of all) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (rect.right > vw + 2) {
            // Check if ancestor has intentional scroll
            let parent: Element | null = el;
            let intentional = false;
            while (parent) {
              const style = window.getComputedStyle(parent);
              if (
                parent.getAttribute('data-intentional-scroll') === 'true' ||
                style.overflowX === 'auto' ||
                style.overflowX === 'scroll'
              ) {
                intentional = true;
                break;
              }
              parent = parent.parentElement;
            }
            if (!intentional) {
              const tag = el.tagName.toLowerCase();
              const id = el.id ? `#${el.id}` : '';
              overflowingSelectors.push(`${tag}${id} (right=${Math.round(rect.right)}px > vw=${vw}px)`);
              if (overflowingSelectors.length >= 5) break;
            }
          }
        }

        const brokenImages = Array.from(document.querySelectorAll('img')).filter(
          (img) => img.complete && img.naturalWidth === 0,
        ).length;

        return {
          viewportWidth: vw,
          docScrollWidth,
          hasPageOverflow: docScrollWidth > vw + 2,
          overflowingSelectors,
          brokenImages,
        };
      }, input.profile.viewport.width);

      const screenshotBuf = await page.screenshot({ fullPage: false, type: 'png' });
      const screenshotArtifact = await ctx.evidenceStore.put({
        orgId: ctx.orgId,
        runId: ctx.runId,
        ext: 'png',
        mimeType: 'image/png',
        data: screenshotBuf,
      });
      if (ctx.onArtifact) {
        await ctx.onArtifact({ ...screenshotArtifact, kind: `screenshot_${input.profile.id}` });
      }

      const observations: Observation[] = [];
      if (layout.hasPageOverflow && layout.overflowingSelectors.length > 0) {
        observations.push({
          ruleId: 'responsive-horizontal-overflow',
          category: 'responsive',
          severity: 'medium',
          confidence: 'confirmed',
          title: `Horizontal viewport overflow on ${input.profile.name}`,
          description: `Document scrollWidth (${layout.docScrollWidth}px) exceeds viewport width (${layout.viewportWidth}px) outside intentional scroll containers.`,
          actual: `scrollWidth=${layout.docScrollWidth}px; elements: ${layout.overflowingSelectors.join(', ')}`,
          expected: `scrollWidth <= ${layout.viewportWidth}px`,
          expectationSource: 'Responsive layout baseline T-06',
          url: input.pageUrl,
          selector: layout.overflowingSelectors[0] ?? null,
          profileId: input.profile.id,
          reproducibleSteps: [
            `Open ${input.pageUrl} at viewport ${input.profile.viewport.width}x${input.profile.viewport.height} (${input.profile.emulationLabel})`,
          ],
          evidenceIds: [screenshotArtifact.id],
          fingerprintParts: [input.pageUrl, input.profile.id, 'responsive-horizontal-overflow'],
          remediation: 'Use responsive max-width / flex / grid constraints so content fits within viewport.',
          toolReference: 'responsive-dom@1.0.0',
          limitations: `Tested using ${input.profile.emulationLabel} browser emulation; not physical device hardware.`,
        });
      }

      if (layout.brokenImages > 0) {
        observations.push({
          ruleId: 'responsive-broken-images',
          category: 'responsive',
          severity: 'high',
          confidence: 'confirmed',
          title: `Broken images detected (${layout.brokenImages})`,
          description: `Found ${layout.brokenImages} <img> element(s) with naturalWidth === 0.`,
          actual: `${layout.brokenImages} broken image(s)`,
          expected: 'All visible <img> elements load with naturalWidth > 0',
          expectationSource: 'Visual/DOM asset integrity T-06',
          url: input.pageUrl,
          selector: 'img',
          profileId: input.profile.id,
          reproducibleSteps: [`Open ${input.pageUrl} and inspect <img> elements`],
          evidenceIds: [screenshotArtifact.id],
          fingerprintParts: [input.pageUrl, 'responsive-broken-images'],
          remediation: 'Fix image src URLs or ensure assets are served properly.',
          toolReference: 'responsive-dom@1.0.0',
          limitations: null,
        });
      }

      return {
        schemaVersion: '1.0',
        engineId: 'responsive_dom',
        engineVersion: '1.0.0',
        runId: ctx.runId,
        jobId: ctx.jobId,
        pageUrl: input.pageUrl,
        profileId: input.profile.id,
        outcome: observations.length > 0 ? 'failed_checks' : 'passed',
        startedAt,
        endedAt: new Date().toISOString(),
        observations,
        metrics: [
          { name: 'viewport_width', value: layout.viewportWidth, unit: 'px', labVsField: 'deterministic', profileId: input.profile.id },
          { name: 'document_scroll_width', value: layout.docScrollWidth, unit: 'px', labVsField: 'deterministic', profileId: input.profile.id },
        ],
        evidenceIds: [screenshotArtifact.id],
        coverageNote: `Profile ${input.profile.name} (${input.profile.emulationLabel})`,
        diagnosticCode: null,
        diagnosticMessage: null,
      };
    } catch (err) {
      return {
        schemaVersion: '1.0',
        engineId: 'responsive_dom',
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

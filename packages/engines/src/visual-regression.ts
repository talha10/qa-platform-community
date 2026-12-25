import { createHash } from 'node:crypto';
import { chromium, firefox, webkit } from 'playwright';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import type { Observation } from '@qa/contracts';
import { validateTargetUrl } from '@qa/discovery';
import type { EngineAdapter, EngineContext, EngineInput } from './types.js';

export function comparePngBuffers(params: {
  baselineBuf: Buffer;
  currentBuf: Buffer;
}): {
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  diffRatio: number;
  diffPng: Buffer;
} {
  const basePng = PNG.sync.read(params.baselineBuf);
  const currPng = PNG.sync.read(params.currentBuf);

  const overlapWidth = Math.min(basePng.width, currPng.width);
  const overlapHeight = Math.min(basePng.height, currPng.height);
  const width = Math.max(basePng.width, currPng.width);
  const height = Math.max(basePng.height, currPng.height);
  const diffPng = new PNG({ width, height });
  const overlapDiffImage = Buffer.alloc(overlapWidth * overlapHeight * 4);

  // Compare shared pixels and explicitly count area added or removed by resizing.
  const cropTo = (src: PNG) => {
    if (src.width === overlapWidth && src.height === overlapHeight) return src.data;
    const out = Buffer.alloc(overlapWidth * overlapHeight * 4);
    for (let y = 0; y < overlapHeight; y++) {
      src.data.copy(out, y * overlapWidth * 4, y * src.width * 4, y * src.width * 4 + overlapWidth * 4);
    }
    return out;
  };

  const overlapDiff = pixelmatch(cropTo(basePng), cropTo(currPng), overlapDiffImage, overlapWidth, overlapHeight, {
    threshold: 0.1,
  });
  for (let y = 0; y < height; y++) {
    const sharedWidth = y < overlapHeight ? overlapWidth : 0;
    const occupiedWidth = Math.max(y < basePng.height ? basePng.width : 0, y < currPng.height ? currPng.width : 0);
    if (sharedWidth > 0) {
      overlapDiffImage.copy(diffPng.data, y * width * 4, y * sharedWidth * 4, (y + 1) * sharedWidth * 4);
    }
    for (let x = sharedWidth; x < occupiedWidth; x++) {
      const pixel = (y * width + x) * 4;
      diffPng.data.writeUInt32BE(0xff00ffff, pixel);
    }
  }
  const overlapPixels = overlapWidth * overlapHeight;
  const areaChanged = basePng.width * basePng.height + currPng.width * currPng.height - 2 * overlapPixels;
  const totalPixels = overlapPixels + areaChanged;
  const diffPixels = overlapDiff + areaChanged;
  const diffRatio = totalPixels > 0 ? diffPixels / totalPixels : 0;

  return {
    width,
    height,
    diffPixels,
    totalPixels,
    diffRatio,
    diffPng: PNG.sync.write(diffPng),
  };
}

export const visualRegressionAdapter: EngineAdapter = {
  id: 'visual_regression',
  version: '1.0.0',
  capabilities: () => ['playwright_chromium', 'pixelmatch'],
  async run(ctx: EngineContext, input: EngineInput, signal?: AbortSignal) {
    const startedAt = new Date().toISOString();
    const check = await validateTargetUrl(input.pageUrl, ctx.egressPolicy);
    if (!check.ok) {
      return {
        schemaVersion: '1.0',
        engineId: 'visual_regression',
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
      await page.goto(input.pageUrl, { waitUntil: 'networkidle', timeout: input.timeoutMs ?? 20000 });
      if (signal?.aborted) {
        return {
          schemaVersion: '1.0',
          engineId: 'visual_regression',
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

      // Apply dynamic-region masking before taking screenshot
      const masks = input.visualBaseline?.maskSelectors ?? [];
      if (masks.length > 0) {
        await page.evaluate((selectors) => {
          for (const sel of selectors) {
            for (const el of Array.from(document.querySelectorAll(sel))) {
              (el as HTMLElement).style.visibility = 'hidden';
            }
          }
        }, masks);
      }

      const currentPng = await page.screenshot({ fullPage: false, type: 'png' });
      const currentArt = await ctx.evidenceStore.put({
        orgId: ctx.orgId,
        runId: ctx.runId,
        ext: 'png',
        mimeType: 'image/png',
        data: currentPng,
      });
      if (ctx.onArtifact) {
        await ctx.onArtifact({ ...currentArt, kind: `visual_current_${input.profile.id}` });
      }

      if (!input.visualBaseline) {
        return {
          schemaVersion: '1.0',
          engineId: 'visual_regression',
          engineVersion: '1.0.0',
          runId: ctx.runId,
          jobId: ctx.jobId,
          pageUrl: input.pageUrl,
          profileId: input.profile.id,
          outcome: 'skipped',
          startedAt,
          endedAt: new Date().toISOString(),
          observations: [],
          metrics: [],
          evidenceIds: [currentArt.id],
          coverageNote: `Captured candidate screenshot (${input.profile.browser}, ${input.profile.emulationLabel}); no approved baseline exists yet (not auto-approved).`,
          diagnosticCode: 'missing_baseline',
          diagnosticMessage: 'Approve a candidate screenshot for this page, browser and profile before comparing.',
        };
      }

      const baselineBuf = await ctx.evidenceStore.get(input.visualBaseline.baselineArtifactObjectKey);
      if (createHash('sha256').update(baselineBuf).digest('hex') !== input.visualBaseline.baselineArtifactSha256) {
        throw new Error('Approved baseline artifact failed its integrity check');
      }
      const cmp = comparePngBuffers({ baselineBuf, currentBuf: currentPng });

      const diffArt = await ctx.evidenceStore.put({
        orgId: ctx.orgId,
        runId: ctx.runId,
        ext: 'png',
        mimeType: 'image/png',
        data: cmp.diffPng,
      });
      if (ctx.onArtifact) {
        await ctx.onArtifact({ ...diffArt, kind: `visual_diff_${input.profile.id}` });
      }

      const proof = await ctx.evidenceStore.put({
        orgId: ctx.orgId, runId: ctx.runId, ext: 'json', mimeType: 'application/json',
        data: JSON.stringify({
          baselineId: input.visualBaseline.id, baselineApprovedAt: input.visualBaseline.approvedAt,
          baselineArtifactId: input.visualBaseline.baselineArtifactId, currentArtifactId: currentArt.id, diffArtifactId: diffArt.id,
          threshold: input.visualBaseline.diffThreshold, diffRatio: cmp.diffRatio,
        }),
      });
      await ctx.onArtifact?.({ ...proof, kind: 'visual_comparison' });

      const evidenceIds = [input.visualBaseline.baselineArtifactId, currentArt.id, diffArt.id, proof.id];
      const observations: Observation[] = [];

      if (cmp.diffRatio > input.visualBaseline.diffThreshold) {
        observations.push({
          ruleId: 'visual-regression-diff',
          category: 'responsive',
          severity: 'medium',
          confidence: 'confirmed',
          title: `Visual regression detected (${(cmp.diffRatio * 100).toFixed(2)}% pixels changed)`,
          description: `Pixelmatch comparison against approved baseline exceeded threshold ${(input.visualBaseline.diffThreshold * 100).toFixed(2)}% on ${input.profile.browser} (${vp.width}x${vp.height}).`,
          actual: `${cmp.diffPixels} / ${cmp.totalPixels} pixels changed (${(cmp.diffRatio * 100).toFixed(2)}%)`,
          expected: `<= ${(input.visualBaseline.diffThreshold * 100).toFixed(2)}% pixel diff`,
          expectationSource: 'Approved immutable visual baseline',
          url: input.pageUrl,
          selector: null,
          profileId: input.profile.id,
          reproducibleSteps: [`Compare ${input.pageUrl} (${input.profile.browser} ${vp.width}x${vp.height}) against approved baseline`],
          evidenceIds,
          fingerprintParts: [input.pageUrl, input.profile.id, input.profile.browser, 'visual-regression-diff'],
          remediation: 'Review before/after/diff screenshots; fix unintended UI change or approve a new baseline.',
          toolReference: 'pixelmatch@8.0.0',
          limitations: `Tested via ${input.profile.emulationLabel} ${input.profile.browser}; font rendering may differ from physical hardware.`,
        });
      }

      return {
        schemaVersion: '1.0',
        engineId: 'visual_regression',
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
          { name: 'visual_diff_ratio', value: Math.round(cmp.diffRatio * 10000) / 10000, unit: 'ratio', labVsField: 'deterministic', profileId: input.profile.id },
          { name: 'visual_diff_pixels', value: cmp.diffPixels, unit: 'pixels', labVsField: 'deterministic', profileId: input.profile.id },
        ],
        evidenceIds,
        coverageNote: `Compared against approved baseline (${input.profile.browser}, ${vp.width}x${vp.height}, ${input.profile.emulationLabel})`,
        diagnosticCode: null,
        diagnosticMessage: null,
      };
    } catch (err) {
      return {
        schemaVersion: '1.0',
        engineId: 'visual_regression',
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

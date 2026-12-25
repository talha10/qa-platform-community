import { safeFetch, validateTargetUrl } from '@qa/discovery';
import { analyzeHtmlSeo } from './seo-analysis.js';
import type { EngineAdapter, EngineContext, EngineInput } from './types.js';

export { analyzeHtmlSeo } from './seo-analysis.js';

export const htmlSeoAdapter: EngineAdapter = {
  id: 'html_seo',
  version: '1.0.0',
  capabilities: () => ['http_fetch', 'html_parser'],
  async run(ctx: EngineContext, input: EngineInput, signal?: AbortSignal) {
    const startedAt = new Date().toISOString();
    const check = await validateTargetUrl(input.pageUrl, ctx.egressPolicy);
    if (!check.ok) {
      return {
        schemaVersion: '1.0',
        engineId: 'html_seo',
        engineVersion: '1.0.0',
        runId: ctx.runId,
        jobId: ctx.jobId,
        pageUrl: input.pageUrl,
        profileId: null,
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

    try {
      const timeout = AbortSignal.timeout(input.timeoutMs ?? 15000);
      const fetchSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const res = await safeFetch(check.url.toString(), ctx.egressPolicy, {
        signal: fetchSignal,
      });
      const reader = res.body?.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      if (reader) try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 2 * 1024 * 1024) {
            await reader.cancel();
            throw new Error('HTML response exceeded the analysis limit.');
          }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const html = Buffer.concat(chunks).toString('utf8');
      const analysis = ctx.analyzeSeo ? await ctx.analyzeSeo({ html, pageUrl: input.pageUrl, statusCode: res.status }, signal ?? timeout)
        : analyzeHtmlSeo(html, input.pageUrl, res.status);

      return {
        schemaVersion: '1.0',
        engineId: 'html_seo',
        engineVersion: '1.0.0',
        runId: ctx.runId,
        jobId: ctx.jobId,
        pageUrl: input.pageUrl,
        profileId: null,
        outcome: analysis.observations.length > 0 ? 'failed_checks' : 'passed',
        startedAt,
        endedAt: new Date().toISOString(),
        observations: analysis.observations,
        metrics: [
          { name: 'title_length', value: analysis.title?.length ?? 0, unit: 'chars', labVsField: 'deterministic', profileId: null },
          { name: 'meta_description_length', value: analysis.metaDescription?.length ?? 0, unit: 'chars', labVsField: 'deterministic', profileId: null },
          { name: 'h1_count', value: analysis.h1Count, unit: 'count', labVsField: 'deterministic', profileId: null },
        ],
        evidenceIds: [],
        coverageNote: ctx.analyzeSeo ? 'Static HTML SEO rules executed in an isolated container with network disabled.'
          : 'Static HTML SEO analysis (no search ranking/field claims)',
        diagnosticCode: null,
        diagnosticMessage: null,
      };
    } catch (err) {
      return {
        schemaVersion: '1.0',
        engineId: 'html_seo',
        engineVersion: '1.0.0',
        runId: ctx.runId,
        jobId: ctx.jobId,
        pageUrl: input.pageUrl,
        profileId: null,
        outcome: 'error',
        startedAt,
        endedAt: new Date().toISOString(),
        observations: [],
        metrics: [],
        evidenceIds: [],
        coverageNote: null,
        diagnosticCode: 'engine_error',
        diagnosticMessage: (err as Error).message.slice(0, 200),
      };
    }
  },
};

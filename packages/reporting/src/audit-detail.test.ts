import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assembleAuditMeasurements, type AuditArtifactRecord, type AuditResultRecord } from './audit-detail.js';

const result = (engine: string, extra: Partial<AuditResultRecord> = {}): AuditResultRecord => ({
  job_id: 'job', engine_id: engine, engine_version: '1.0.0', outcome: 'passed', metrics: [],
  profile_id: 'desktop', page_id: 'page', page_url: 'http://127.0.0.1:13100/about',
  diagnostic_code: null, coverage_note: null, ...extra,
});

function evidence() {
  const files = new Map<string, Buffer>();
  const add = (jobId: string, id: string, kind: string, data: unknown, mimeType = 'application/json'): AuditArtifactRecord => {
    const content = Buffer.from(JSON.stringify(data));
    files.set(id, content);
    return { id, job_id: jobId, kind, mime_type: mimeType, byte_size: content.length, object_key: id, redacted: true,
      expires_at: null, sha256: createHash('sha256').update(content).digest('hex') };
  };
  return { add, read: async (key: string) => files.get(key)! };
}

describe('audit report measurement provenance', () => {
  it('counts measurable failed checks and preserves zeros without coercing null scores', async () => {
    const report = await assembleAuditMeasurements([result('lighthouse', { outcome: 'failed_checks', metrics: [
      { name: 'lighthouse_performance_score', value: 42, profileId: 'desktop' },
      { name: 'lighthouse_accessibility_score', value: null, profileId: 'desktop' },
      { name: 'lighthouse_seo_score', value: 90, profileId: 'mobile' },
      { name: 'cls', value: 0, profileId: 'desktop' },
      { name: 'ttfb_ms', value: 17.35, profileId: 'desktop' },
    ] }), result('lighthouse', { job_id: 'error', outcome: 'error', metrics: [{ name: 'lcp_ms', value: 500 }] })], [], async () => Buffer.alloc(0));
    expect(report.lighthouseSummary).toMatchObject({ performance: 42, accessibility: null, seo: null, cls: 0, ttfbMs: 17.4, lcpMs: null, sampleCount: 1 });
    expect(report.lighthouseSamples[0]).toMatchObject({ outcome: 'failed_checks', measurementSource: 'engine_result' });
  });

  it('recovers verified legacy measurements while keeping Playwright and Sitespeed identities separate', async () => {
    const { add, read } = evidence();
    const report = await assembleAuditMeasurements([result('lighthouse'), result('sitespeed_perf', { job_id: 'legacy' }), result('sitespeed_perf', { job_id: 'unavailable', outcome: 'unsupported' })], [
      add('job', 'lhr', 'lighthouse_lhr', { lighthouseVersion: '12.4.0', categories: { performance: { score: 0.72 }, accessibility: { score: null } },
        audits: { 'speed-index': { numericValue: 200 } } }),
      add('legacy', 'har', 'har_waterfall_desktop', { driver: 'playwright_cdp_har',
        iterations: [{ ttfbMs: 10 }, { ttfbMs: 20 }, { ttfbMs: '0' }],
        waterfall: [{ url: 'https://fixture.test/about?token=secret', startMs: 3, durationMs: 2, transferSize: 12 }] }),
    ], read);
    expect(report.lighthouseSummary).toMatchObject({ performance: 72, accessibility: null, speedIndexMs: 200 });
    expect(report.lighthouseSamples[0]).toMatchObject({ artifactId: 'lhr', measurementSource: 'verified_artifact' });
    expect(report.performanceSamples).toHaveLength(1);
    expect(report.performanceSamples[0]).toMatchObject({ engineId: 'playwright_cdp_har', recordedEngineId: 'sitespeed_perf',
      metrics: { ttfbMs: 15 }, resources: [{ url: 'https://fixture.test/about?token=%5BREDACTED%5D', startMs: 3, durationMs: 2 }] });
    expect(report.performanceEvidence.at(-1)).toMatchObject({ engineId: 'sitespeed_perf', outcome: 'unsupported', state: 'no_measurement' });
  });

  it('does not recover from another job or from a corrupt artifact', async () => {
    const { add, read } = evidence();
    const verified = add('other-job', 'wrong', 'lighthouse_lhr', { lighthouseVersion: '12.4.0', categories: { performance: { score: 0.9 } } });
    const corrupt = { ...add('job', 'invalid', 'lighthouse_lhr', { lighthouseVersion: '12.4.0', categories: { performance: { score: 0.8 } } }), sha256: 'corrupted' };
    const report = await assembleAuditMeasurements([result('lighthouse')], [verified, corrupt], read);
    expect(report.lighthouseSummary.sampleCount).toBe(0);
    expect(report.performanceEvidence).toMatchObject([{ artifactId: 'invalid', state: 'artifact_unverified' }]);
  });

  it('requires a verified baseline manifest linked to the job and preserves current-only or legacy runs', async () => {
    const { add, read } = evidence();
    const baselineId = '44444444-4444-4444-8444-444444444444';
    const baselineArtifactId = '55555555-5555-4555-8555-555555555555';
    const report = await assembleAuditMeasurements([
      result('visual_regression', { job_id: 'candidate' }),
      result('visual_regression', { job_id: 'compared', outcome: 'failed_checks' }),
      result('visual_regression', { job_id: 'legacy' }),
    ], [
      add('candidate', 'candidate-image', 'visual_current_desktop', {}, 'image/png'),
      add('compared', 'current', 'visual_current_desktop', {}, 'image/png'),
      add('compared', 'diff', 'visual_diff_desktop', {}, 'image/png'),
      add('compared', 'proof', 'visual_comparison', { baselineId, baselineArtifactId, currentArtifactId: 'current', diffArtifactId: 'diff', threshold: 0.01, diffRatio: 0.02 }),
      add('legacy', 'old-current', 'visual_current_desktop', {}, 'image/png'),
      add('legacy', 'old-diff', 'visual_diff_desktop', {}, 'image/png'),
    ], read);
    expect(report.visualComparisons).toMatchObject([
      { state: 'missing_baseline', baselineId: null, currentArtifactId: 'candidate-image' },
      { state: 'failed_checks', baselineId, baselineArtifactId, threshold: 0.01, diffRatio: 0.02 },
      { state: 'legacy_incomplete', baselineId: null },
    ]);
  });
});

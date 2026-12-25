import { createHash } from 'node:crypto';
import { redactUrl } from '@qa/evidence';

export interface AuditResultRecord {
  job_id: string;
  engine_id: string;
  engine_version: string;
  profile_id: string | null;
  page_id: string | null;
  page_url: string | null;
  outcome: string;
  metrics: unknown;
  coverage_note: string | null;
  diagnostic_code: string | null;
}

export interface AuditArtifactRecord {
  id: string;
  job_id: string | null;
  kind: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  object_key: string;
  redacted: boolean;
  expires_at: Date | null;
}

interface ResourceTiming {
  url: string;
  type: string;
  startMs: number | null;
  durationMs: number;
  transferSize: number | null;
}

const LIGHTHOUSE_METRICS = {
  performance: 'lighthouse_performance_score',
  accessibility: 'lighthouse_accessibility_score',
  seo: 'lighthouse_seo_score',
  bestPractices: 'lighthouse_best-practices_score',
  lcpMs: 'lcp_ms',
  fcpMs: 'fcp_ms',
  cls: 'cls',
  tbtMs: 'tbt_ms',
  speedIndexMs: 'speed_index_ms',
  ttfbMs: 'ttfb_ms',
};

const HAR_METRICS = {
  ttfbMs: 'perf_ttfb_median_ms',
  domContentLoadedMs: 'perf_dcl_median_ms',
  loadMs: 'perf_load_median_ms',
  totalBytes: 'perf_total_bytes',
  requestCount: 'perf_request_count',
};

const completedMeasurement = new Set(['passed', 'failed_checks', 'partial']);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function number(value: unknown, max = Infinity): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : null;
}

function metricMap(value: unknown, profileId: string | null): Map<string, unknown> {
  const metrics = new Map<string, unknown>();
  if (!Array.isArray(value)) return metrics;
  for (const item of value) {
    const metric = record(item);
    if (typeof metric?.name === 'string' && (metric.profileId == null || metric.profileId === profileId)) {
      metrics.set(metric.name, metric.value);
    }
  }
  return metrics;
}

function readMetrics<T extends string>(names: Record<T, string>, metrics: Map<string, unknown>): Partial<Record<T, number>> {
  const measured: Partial<Record<T, number>> = {};
  for (const key of Object.keys(names) as T[]) {
    const name = names[key];
    const value = number(metrics.get(name), name.startsWith('lighthouse_') ? 100 : Infinity);
    if (value !== null) measured[key] = value;
  }
  return measured;
}

function readLighthouseArtifact(json: Record<string, unknown>, profileId: string | null) {
  if (typeof json.lighthouseVersion !== 'string') return new Map<string, unknown>();
  const metrics = metricMap(json.metrics, profileId);
  for (const category of ['performance', 'accessibility', 'seo', 'best-practices']) {
    const name = `lighthouse_${category}_score`;
    const score = number(record(record(json.categories)?.[category])?.score, 1);
    if (!metrics.has(name) && score !== null) metrics.set(name, Math.round(score * 100));
  }
  for (const [auditId, name] of Object.entries({
    'largest-contentful-paint': 'lcp_ms', 'first-contentful-paint': 'fcp_ms',
    'cumulative-layout-shift': 'cls', 'total-blocking-time': 'tbt_ms',
    'speed-index': 'speed_index_ms', 'server-response-time': 'ttfb_ms',
  })) {
    const value = number(record(record(json.audits)?.[auditId])?.numericValue);
    if (!metrics.has(name) && value !== null) metrics.set(name, value);
  }
  return metrics;
}

function readHarMetrics(json: Record<string, unknown>) {
  const iterations = Array.isArray(json.iterations) ? json.iterations.slice(0, 100) : [];
  const metrics: Partial<Record<keyof typeof HAR_METRICS, number>> = {};
  for (const key of Object.keys(HAR_METRICS) as (keyof typeof HAR_METRICS)[]) {
    const values = iterations.flatMap((item) => {
      const value = number(record(item)?.[key]);
      return value === null ? [] : [value];
    }).sort((a, b) => a - b);
    if (values.length > 0) {
      metrics[key] = (values[Math.floor((values.length - 1) / 2)]! + values[Math.floor(values.length / 2)]!) / 2;
    }
  }
  return metrics;
}

function readWaterfall(value: unknown): ResourceTiming[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 101).flatMap((item) => {
    const row = record(item);
    const durationMs = number(row?.durationMs);
    if (typeof row?.url !== 'string' || durationMs === null || !/^https?:\/\//i.test(row.url)) return [];
    return [{
      url: redactUrl(row.url), type: typeof row.type === 'string' ? row.type : 'resource',
      startMs: number(row.startMs), durationMs, transferSize: number(row.transferSize),
    }];
  });
}

export function summarizeLighthouse(samples: Array<{ metrics: Partial<Record<keyof typeof LIGHTHOUSE_METRICS, number>> }>) {
  const summary = {} as Record<keyof typeof LIGHTHOUSE_METRICS, number | null>;
  for (const key of Object.keys(LIGHTHOUSE_METRICS) as (keyof typeof LIGHTHOUSE_METRICS)[]) {
    const values = samples.flatMap(({ metrics }) => metrics[key] === undefined ? [] : [metrics[key]]);
    const average = values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
    summary[key] = average === null ? null : Number(average.toFixed(key === 'cls' ? 3 : 1));
  }
  return { ...summary, sampleCount: samples.length };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function assembleAuditMeasurements(
  results: AuditResultRecord[],
  artifacts: AuditArtifactRecord[],
  read: (objectKey: string) => Promise<Buffer>,
) {
  const byJob = new Map<string, AuditArtifactRecord[]>();
  for (const artifact of artifacts) {
    if (!artifact.job_id) continue;
    const siblings = byJob.get(artifact.job_id) ?? [];
    siblings.push(artifact);
    byJob.set(artifact.job_id, siblings);
  }

  // Bound per-report I/O for legacy recovery and previews.
  let remainingBytes = 16 * 1024 * 1024;
  const loadJson = async (artifact: AuditArtifactRecord | undefined) => {
    if (!artifact || !artifact.redacted || artifact.mime_type !== 'application/json' ||
        artifact.byte_size < 1 || artifact.byte_size > 2 * 1024 * 1024 || artifact.byte_size > remainingBytes ||
        (artifact.expires_at && artifact.expires_at.getTime() <= Date.now())) return null;
    remainingBytes -= artifact.byte_size;
    try {
      const bytes = await read(artifact.object_key);
      if (bytes.byteLength !== artifact.byte_size || createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) return null;
      return record(JSON.parse(bytes.toString('utf8')));
    } catch {
      return null;
    }
  };

  const lighthouseSamples = [];
  const performanceSamples = [];
  const performanceEvidence = [];
  const visualComparisons = [];
  for (const result of results) {
    const context = { jobId: result.job_id, pageId: result.page_id, pageUrl: result.page_url, profileId: result.profile_id };
    const jobArtifacts = byJob.get(result.job_id) ?? [];
    const measurable = completedMeasurement.has(result.outcome);
    const metrics = metricMap(result.metrics, result.profile_id);

    if (result.engine_id === 'lighthouse') {
      const artifact = jobArtifacts.find((item) => item.kind === 'lighthouse_lhr');
      const persisted = measurable ? readMetrics(LIGHTHOUSE_METRICS, metrics) : {};
      const payload = measurable && Object.keys(persisted).length < Object.keys(LIGHTHOUSE_METRICS).length ? await loadJson(artifact) : null;
      const recovered = payload ? readMetrics(LIGHTHOUSE_METRICS, readLighthouseArtifact(payload, result.profile_id)) : {};
      const measured = { ...recovered, ...persisted };
      const persistedKeys = Object.keys(persisted);
      const usedArtifact = Object.keys(recovered).some((key) => !persistedKeys.includes(key));
      const measurementSource = usedArtifact ? persistedKeys.length ? 'engine_result_and_verified_artifact' : 'verified_artifact' : 'engine_result';
      if (Object.keys(measured).length) {
        lighthouseSamples.push({ ...context, engineId: result.engine_id, engineVersion: result.engine_version,
          outcome: result.outcome, metrics: measured, artifactId: artifact?.id, measurementSource });
      }
      performanceEvidence.push({ ...context, engineId: result.engine_id, outcome: result.outcome, artifactId: artifact?.id,
        state: Object.keys(measured).length ? 'measured' : artifact ? 'artifact_unverified' : 'no_measurement' });
      continue;
    }

    if (result.engine_id === 'playwright_cdp_har' || result.engine_id === 'sitespeed_perf') {
      const artifact = jobArtifacts.find((item) => item.kind.startsWith('har_waterfall'));
      const payload = measurable ? await loadJson(artifact) : null;
      const verifiedHar = payload?.driver === 'playwright_cdp_har' ? payload : null;
      const isHar = result.engine_id === 'playwright_cdp_har' || verifiedHar !== null ||
        result.coverage_note?.includes('driver=playwright_cdp_har') === true;
      const engineId = isHar ? 'playwright_cdp_har' : 'sitespeed_perf';
      const persisted = measurable && isHar ? readMetrics(HAR_METRICS, metrics) : {};
      const recovered = verifiedHar ? readHarMetrics(verifiedHar) : {};
      const measured = { ...recovered, ...persisted };
      const resources = readWaterfall(verifiedHar?.waterfall);
      const persistedKeys = Object.keys(persisted);
      const usedArtifact = Object.keys(recovered).some((key) => !persistedKeys.includes(key));
      const measurementSource = usedArtifact ? persistedKeys.length ? 'engine_result_and_verified_artifact' : 'verified_artifact' : 'engine_result';
      if (Object.keys(measured).length) {
        performanceSamples.push({ ...context, engineId, recordedEngineId: result.engine_id, engineVersion: result.engine_version,
          outcome: result.outcome, metrics: measured, artifactId: artifact?.id, measurementSource, summary: result.coverage_note,
          resources, iterationCount: Array.isArray(verifiedHar?.iterations) ? verifiedHar.iterations.length : null });
      }
      performanceEvidence.push({ ...context, engineId, outcome: result.outcome, artifactId: artifact?.id,
        state: Object.keys(measured).length ? 'measured' : artifact ? 'artifact_unverified' : 'no_measurement' });
      continue;
    }

    if (result.engine_id !== 'visual_regression') continue;
    const current = jobArtifacts.find((item) => item.kind.startsWith('visual_current_') && item.mime_type === 'image/png');
    const diff = jobArtifacts.find((item) => item.kind.startsWith('visual_diff_') && item.mime_type === 'image/png');
    const artifact = jobArtifacts.find((item) => item.kind === 'visual_comparison');
    const proof = measurable ? await loadJson(artifact) : null;
    const baselineId = typeof proof?.baselineId === 'string' && UUID.test(proof.baselineId) ? proof.baselineId : null;
    const baselineArtifactId = typeof proof?.baselineArtifactId === 'string' && UUID.test(proof.baselineArtifactId) ? proof.baselineArtifactId : null;
    const threshold = number(proof?.threshold, 1);
    const diffRatio = number(proof?.diffRatio, 1);
    const comparisonVerified = baselineId && baselineArtifactId && current && diff &&
      proof?.currentArtifactId === current.id && proof?.diffArtifactId === diff.id &&
      threshold !== null && diffRatio !== null &&
      (diffRatio > threshold ? result.outcome === 'failed_checks' : result.outcome === 'passed');
    let state = result.outcome;
    if (comparisonVerified) state = diffRatio > threshold ? 'failed_checks' : 'passed';
    else if (result.diagnostic_code === 'missing_baseline' || (current && !diff && result.outcome === 'passed')) state = 'missing_baseline';
    else if (measurable) state = 'legacy_incomplete';
    visualComparisons.push({ ...context, state, currentArtifactId: current?.id, diffArtifactId: diff?.id,
      baselineId: comparisonVerified ? baselineId : null, baselineArtifactId: comparisonVerified ? baselineArtifactId : null,
      baselineApprovedAt: comparisonVerified && typeof proof?.baselineApprovedAt === 'string' ? proof.baselineApprovedAt : null,
      threshold: comparisonVerified ? threshold : null, diffRatio: comparisonVerified ? diffRatio : null });
  }

  return { lighthouseSummary: summarizeLighthouse(lighthouseSamples), lighthouseSamples, performanceSamples, performanceEvidence, visualComparisons };
}

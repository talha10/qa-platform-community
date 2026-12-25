'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  Gauge,
  Globe,
  Image as ImageIcon,
  Link2,
  Printer,
  RefreshCw,
  Shield,
  Smartphone,
  XCircle,
} from 'lucide-react';
import { API_BASE, apiFetch } from '@/lib/api';
import { auditReportHref } from '@/lib/report-link';

export type ReportTabId =
  | 'summary'
  | 'performance'
  | 'seo'
  | 'accessibility'
  | 'links_assets'
  | 'browser_health'
  | 'responsive'
  | 'visual_regression'
  | 'security'
  | 'page_inventory'
  | 'evidence';

export interface ReportRunRecord {
  id: string;
  project_id?: string;
  project_name?: string;
  environment_id?: string;
  environment_name?: string;
  base_url?: string;
  status: string;
  scope?: { mode?: string; seeds?: string[] };
  scope_mode?: string;
  modules?: string[];
  browser_profiles?: Array<{ id: string; name?: string; browser?: string; device?: string; viewport?: { width: number; height: number } }>;
  coverage_summary?: Record<string, number>;
  created_at?: string;
  started_at?: string | null;
  ended_at?: string | null;
  is_retest?: boolean;
}

export interface ReportJobRecord {
  id: string;
  job_kind: string;
  engine_id?: string | null;
  profile_id?: string | null;
  page_id?: string | null;
  page_url?: string | null;
  cancel_reason?: string | null;
  state: string;
  display_outcome?: string;
  attempts?: number;
  started_at?: string | null;
  ended_at?: string | null;
}

export interface ReportEngineResult {
  id: string;
  job_id: string;
  engine_id: string;
  engine_version?: string;
  page_id?: string | null;
  page_url?: string | null;
  profile_id?: string | null;
  outcome: string;
  display_outcome?: string;
  coverage_note?: string | null;
  diagnostic_code?: string | null;
  diagnostic_message?: string | null;
  started_at?: string | null;
  ended_at?: string | null;
}

export interface ReportPageRecord {
  id: string;
  requested_url: string;
  final_url?: string | null;
  title?: string | null;
  status_code?: number | null;
  mime_type?: string | null;
  depth?: number;
  discovery_source?: string;
  disposition: string;
  reason?: string | null;
}

export interface ReportOccurrenceRecord {
  id: string;
  finding_id: string;
  rule_id: string;
  category: string;
  severity: string;
  confidence: string;
  lifecycle: string;
  title: string;
  description: string;
  remediation: string;
  page_url?: string | null;
  page_id?: string | null;
  engine_id?: string | null;
  profile_id?: string | null;
  selector?: string | null;
  expected?: string | null;
  actual?: string | null;
  created_at?: string;
  evidence_ids?: string[];
  expectation_source?: string;
  reproducible_steps?: string[];
}

export interface ReportArtifactRecord {
  id: string;
  kind: string;
  mime_type: string;
  byte_size: number;
  redacted?: boolean;
  sha256?: string;
  created_at?: string;
  engine_id?: string | null;
  profile_id?: string | null;
  page_id?: string | null;
  page_url?: string | null;
}

export interface LighthouseSummary {
  performance: number | null;
  accessibility: number | null;
  seo: number | null;
  bestPractices: number | null;
  lcpMs: number | null;
  fcpMs: number | null;
  cls: number | null;
  tbtMs: number | null;
  speedIndexMs: number | null;
  ttfbMs?: number | null;
  sampleCount: number;
}

export interface PerformanceSample {
  jobId: string;
  engineId: string;
  recordedEngineId?: string;
  engineVersion?: string;
  pageId?: string | null;
  pageUrl?: string | null;
  profileId?: string | null;
  metrics: Record<string, number>;
  summary?: string | null;
  artifactId?: string;
  measurementSource: string;
  outcome: string;
  iterationCount?: number | null;
  resources?: Array<{ url: string; type: string; startMs: number | null; durationMs: number; transferSize: number | null }>;
}

interface PerformanceEvidence {
  jobId: string;
  engineId: string;
  pageId?: string | null;
  pageUrl?: string | null;
  profileId?: string | null;
  artifactId?: string;
  outcome: string;
  state: string;
}

interface VisualComparison {
  jobId: string;
  pageId?: string | null;
  pageUrl?: string | null;
  profileId?: string | null;
  state: string;
  currentArtifactId?: string;
  diffArtifactId?: string;
  baselineId: string | null;
  baselineArtifactId: string | null;
  baselineApprovedAt: string | null;
  threshold: number | null;
  diffRatio: number | null;
}

export interface RunReportDetailPayload {
  run: ReportRunRecord;
  jobs: ReportJobRecord[];
  engineResults: ReportEngineResult[];
  pages: ReportPageRecord[];
  occurrences: ReportOccurrenceRecord[];
  artifacts: ReportArtifactRecord[];
  lighthouseSummary: LighthouseSummary;
  lighthouseSamples: PerformanceSample[];
  performanceSamples: PerformanceSample[];
  performanceEvidence: PerformanceEvidence[];
  visualComparisons: VisualComparison[];
}

export interface AuditReportViewProps {
  runId: string | null;
  initialReportData?: RunReportDetailPayload | null;
  initialArtifactId?: string;
  capabilities?: ReadonlyArray<{ id: string; name: string; available: boolean; auditBrowsers?: string[]; checkedAt?: string }>;
  onRunSettled?: () => void;
  onSelectFinding?: (findingId: string) => void;
  onError?: (message: string) => void;
}

const REPORT_TABS: Array<{ id: ReportTabId; label: string }> = [
  { id: 'summary', label: 'Summary' },
  { id: 'performance', label: 'Performance' },
  { id: 'seo', label: 'SEO' },
  { id: 'accessibility', label: 'Accessibility' },
  { id: 'links_assets', label: 'Links & Assets' },
  { id: 'browser_health', label: 'Browser Health' },
  { id: 'responsive', label: 'Responsive' },
  { id: 'visual_regression', label: 'Visual Regression' },
  { id: 'security', label: 'Security' },
  { id: 'page_inventory', label: 'Page Inventory' },
  { id: 'evidence', label: 'Evidence' },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function statusBadgeClass(status?: string | null): string {
  const s = String(status ?? 'unknown').toLowerCase();
  if (s === 'completed' || s === 'succeeded' || s === 'passed' || s === 'eligible') {
    return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
  }
  if (s === 'running' || s === 'queued' || s === 'discovering' || s === 'verifying' || s === 'partial') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  }
  if (s === 'failed' || s === 'error' || s === 'failed_checks' || s === 'critical' || s === 'high') {
    return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  }
  return 'bg-slate-500/15 text-[var(--qa-muted,#a0b0c5)] border-[var(--qa-border,#2b394d)]';
}

function outcomeLabel(outcome: string) {
  return ({
    passed: 'Measured pass', failed_checks: 'Failed checks', error: 'Execution error', partial: 'Partial execution',
    skipped: 'Skipped', unsupported: 'Unsupported', unavailable: 'Unavailable', cancelled: 'Cancelled',
    pending: 'Pending execution', not_selected: 'Not selected', not_run: 'Not run', legacy_incomplete: 'Legacy incomplete data',
    missing_baseline: 'Missing approved baseline', findings_detected: 'Findings detected',
  } as Record<string, string>)[outcome] ?? outcome;
}

function outcomeAdvice(outcome: string): string | undefined {
  const advice: Record<string, string> = {
    error: 'Review the diagnostic and runner logs before retrying.', partial: 'Inspect which checks completed before retrying.',
    skipped: 'Review the recorded skip reason.', unavailable: 'Check Runners & Engines for the current prerequisite.',
    unsupported: 'Select a supported engine and browser profile.', legacy_incomplete: 'Run this check again to collect verifiable evidence.',
    missing_baseline: 'Approve a baseline for the same page and browser profile.', not_run: 'No successful checks were recorded for this selection.',
  };
  return advice[outcome];
}

type ModuleOutcome = { state: string; incomplete: Array<{ id: string; page?: string | null; profile?: string | null; outcome: string; detail?: string | null }> };

function ModuleStatus({ module, profiles, empty }: { module: ModuleOutcome; profiles: Map<string, string>; empty?: string }) {
  const advice = outcomeAdvice(module.state);
  return <div className="rounded-xl border border-[var(--qa-border)] bg-[var(--qa-surface-2)] p-3 text-xs">
    <strong>{outcomeLabel(module.state)}</strong>
    {empty && module.state === 'passed' && <p className="mt-1">{empty}</p>}
    {advice && <p className="mt-1">{advice}</p>}
    {module.incomplete.length > 0 && <ul className="mt-2 space-y-1 text-[var(--qa-muted)]">
      {module.incomplete.map((item) => <li key={item.id} className="break-all">
        {outcomeLabel(item.outcome)} · {item.page ?? 'Page unavailable'} · {profiles.get(item.profile ?? '') ?? item.profile ?? 'Profile unavailable'}
        {item.detail ? ` · ${item.detail}` : ''}
      </li>)}
    </ul>}
  </div>;
}

function ArtifactLink({ id, children }: { id: string; children: React.ReactNode }) {
  return <a className="text-[var(--qa-primary,#55dac2)] underline" href={`${API_BASE}/api/v1/artifacts/${encodeURIComponent(id)}/download`}
    target="_blank" rel="noreferrer">{children}</a>;
}

function ArtifactImage({ id, label }: { id: string; label: string }) {
  const [unavailable, setUnavailable] = useState(false);
  return <figure className="min-w-0 rounded border border-[var(--qa-border,#2b394d)] p-2">
    <figcaption className="mb-1"><ArtifactLink id={id}>{label}</ArtifactLink></figcaption>
    {unavailable ? <p>Preview unavailable</p> :
      // Evidence is served by the authenticated artifact endpoint with a restricted MIME type.
      // eslint-disable-next-line @next/next/no-img-element
      <img className="w-full rounded" src={`${API_BASE}/api/v1/artifacts/${encodeURIComponent(id)}/download`}
        alt={label} loading="lazy" onError={() => setUnavailable(true)} />}
  </figure>;
}

function EvidencePreview({ artifact, expanded = false }: { artifact: ReportArtifactRecord; expanded?: boolean }) {
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  if (!artifact.redacted) return <p>Preview unavailable.</p>;
  if (artifact.mime_type === 'image/png' && artifact.byte_size <= 8 * 1024 * 1024) return <details open={expanded || undefined} className="mt-2"><summary>Preview image</summary>
    <ArtifactImage id={artifact.id} label={artifact.kind} />
  </details>;
  if (artifact.byte_size > 256 * 1024 || artifact.mime_type !== 'application/json' || !/^(?:lighthouse_lhr|har_waterfall_|health_log|axe_summary|visual_comparison)/.test(artifact.kind)) return <p>Preview unavailable. Download the artifact to inspect it.</p>;
  const openPreview = async () => {
    setLoading(true);
    setError(null);
    try {
      const value = await apiFetch<unknown>(`/api/v1/artifacts/${encodeURIComponent(artifact.id)}/download`);
      const text = JSON.stringify(value, null, 2);
      setContent(text.length > 16000 ? `${text.slice(0, 16000)}\n… Download for all content.` : text);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setLoading(false);
    }
  };
  return <details open={expanded || undefined} className="mt-2" onToggle={(event) => { if (event.currentTarget.open && content === null && !error && !loading) void openPreview(); }}>
    <summary>Preview JSON</summary>
    {loading && <p role="status">Loading evidence…</p>}
    {error && <p role="alert">{error}</p>}
    {content && <pre className="max-h-56 max-w-sm overflow-auto whitespace-pre-wrap break-all text-[10px]">{content}</pre>}
  </details>;
}

function Waterfall({ resources }: { resources: NonNullable<PerformanceSample['resources']> }) {
  const timed = resources.filter((resource) => resource.startMs !== null);
  const end = Math.max(1, ...timed.map((resource) => resource.startMs! + resource.durationMs));
  const byType = new Map<string, { type: string; count: number; known: number; bytes: number }>();
  for (const resource of resources) {
    const group = byType.get(resource.type) ?? { type: resource.type, count: 0, known: 0, bytes: 0 };
    group.count++;
    if (resource.transferSize !== null) {
      group.known++;
      group.bytes += resource.transferSize;
    }
    byType.set(resource.type, group);
  }
  const slowest = resources.reduce<(typeof resources)[number] | undefined>((current, resource) =>
    !current || resource.durationMs > current.durationMs ? resource : current, undefined);
  return <details className="mt-3">
    <summary className="cursor-pointer">Resource timings ({resources.length})</summary>
    <p className="my-2">{timed.length > 0 ? `Timeline from navigation start · 0–${Math.ceil(end)} ms` : 'Legacy evidence contains duration only. Start offsets are unavailable.'}</p>
    {byType.size > 0 && <ul aria-label="Resource breakdown" className="mb-2 flex flex-wrap gap-x-4 gap-y-1">
      {[...byType.values()].map((group) => <li key={group.type}>
        {group.type} · {group.count} requests · {group.known === 0 ? 'Transfer size unavailable' : formatBytes(group.bytes)}{group.known > 0 && group.known < group.count ? ` across ${group.known} measured` : ''}
      </li>)}
    </ul>}
    {slowest && <p className="mb-2 break-all">Longest recorded request · {slowest.durationMs} ms · {slowest.url}</p>}
    <div className="overflow-x-auto"><table className="w-full text-left text-[11px]">
      <thead><tr><th>Resource</th><th>Type</th><th>Start</th><th>Duration</th><th>Transferred</th>{timed.length > 0 && <th>Timeline</th>}</tr></thead>
      <tbody>{resources.map((resource, index) => <tr key={`${resource.url}:${index}`} className="border-t border-[var(--qa-border)]">
        <td className="max-w-56 break-all py-1 pr-2 font-mono">{resource.url}</td><td>{resource.type}</td>
        <td>{resource.startMs === null ? 'Unavailable' : `${resource.startMs} ms`}</td><td>{resource.durationMs} ms</td>
        <td>{resource.transferSize === null ? 'Unavailable' : formatBytes(resource.transferSize)}</td>
        {timed.length > 0 && <td className="min-w-28"><div className="relative mx-1 h-2 rounded bg-[var(--qa-bg)]">
          {resource.startMs !== null && <span aria-hidden className="absolute h-2 min-w-px rounded bg-[var(--qa-primary)]"
            style={{ left: `${resource.startMs / end * 100}%`, width: `${resource.durationMs / end * 100}%` }} />}
        </div></td>}
      </tr>)}</tbody>
    </table></div>
  </details>;
}

function MetricCard({
  label,
  value,
  unit,
  reason,
}: {
  label: string;
  value: number | null | undefined;
  unit?: string;
  reason?: string;
}) {
  const measured = value !== null && value !== undefined && Number.isFinite(value);
  return (
    <div className="rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3.5">
      <div className="text-[11px] font-medium text-[var(--qa-muted,#a0b0c5)]">{label}</div>
      {measured ? (
        <div className="mt-1 text-2xl font-bold tabular-nums text-[var(--qa-text,#ecf1f8)]">
          {value}
          {unit ? <span className="ml-1 text-xs font-normal text-[var(--qa-muted,#a0b0c5)]">{unit}</span> : null}
        </div>
      ) : (
        <div className="mt-1">
          <div className="text-sm font-semibold text-amber-300">Not measured</div>
          <div className="mt-0.5 text-[11px] text-[var(--qa-subtle,#8192a8)]">
            {reason ?? 'Engine did not run or returned no valid measurement.'}
          </div>
        </div>
      )}
    </div>
  );
}

function FindingsTable({
  occurrences,
  emptyTitle,
  moduleState,
  profiles,
  onSelectFinding,
}: {
  occurrences: ReportOccurrenceRecord[];
  emptyTitle: string;
  moduleState: ModuleOutcome;
  profiles: Map<string, string>;
  onSelectFinding?: (findingId: string) => void;
}) {
  return (
    <>
      <ModuleStatus module={moduleState} profiles={profiles} empty={occurrences.length === 0 ? emptyTitle : undefined} />
    {occurrences.length > 0 && (
    <div className="overflow-x-auto rounded-xl border border-[var(--qa-border,#2b394d)]">
      <table className="w-full text-left text-xs">
        <thead className="bg-[var(--qa-surface-2,#192437)] text-[var(--qa-muted,#a0b0c5)]">
          <tr>
            <th className="px-3 py-2">Severity</th>
            <th className="px-3 py-2">Rule / Title</th>
            <th className="px-3 py-2">URL / Selector</th>
            <th className="px-3 py-2">Browser / Profile</th>
            <th className="px-3 py-2">Expected vs Actual</th>
            <th className="px-3 py-2">Remediation</th>
            <th className="px-3 py-2">Evidence</th>
            {onSelectFinding && <th className="px-3 py-2">Action</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--qa-border,#2b394d)]">
          {occurrences.map((occ) => (
            <tr key={occ.id} className="hover:bg-[var(--qa-surface-2,#192437)]/60">
              <td className="px-3 py-2.5">
                <span className={`qa-badge inline-block rounded border px-2 py-0.5 text-[11px] font-medium uppercase ${statusBadgeClass(occ.severity)}`}>
                  {occ.severity}
                </span>
              </td>
              <td className="px-3 py-2.5">
                <div className="font-semibold text-[var(--qa-text,#ecf1f8)]">{occ.title}</div>
                <div className="font-mono text-[10px] text-[var(--qa-subtle,#8192a8)]">{occ.rule_id}</div>
                <div className="text-[10px] text-[var(--qa-subtle,#8192a8)]">Occurrence {occ.id.slice(0, 8)}</div>
              </td>
              <td className="px-3 py-2.5 font-mono text-[11px] text-[var(--qa-muted,#a0b0c5)]">
                <div className="max-w-xs break-all">{occ.page_url ?? 'Page unavailable'}</div>
                {occ.selector && <div className="max-w-xs break-all text-[10px] text-[var(--qa-subtle,#8192a8)]">{occ.selector}</div>}
              </td>
              <td className="px-3 py-2.5">{profiles.get(occ.profile_id ?? '') ?? occ.profile_id ?? 'Profile unavailable'}</td>
              <td className="px-3 py-2.5 text-[11px] text-[var(--qa-muted,#a0b0c5)]">
                {occ.expected && <div>Exp: {occ.expected}</div>}
                {occ.actual && <div className="text-[var(--qa-text,#ecf1f8)]">Act: {occ.actual}</div>}
                {occ.expectation_source && <div>{occ.expectation_source}</div>}
                {!occ.expected && !occ.actual && <span>{occ.description}</span>}
              </td>
              <td className="max-w-xs px-3 py-2.5 text-[11px] text-[var(--qa-muted,#a0b0c5)]">{occ.remediation}</td>
              <td className="px-3 py-2.5">
                {occ.evidence_ids?.length ? occ.evidence_ids.map((id) => <div key={id}><ArtifactLink id={id}>{id.slice(0, 8)}</ArtifactLink></div>) : 'No linked artifact'}
                {!!occ.reproducible_steps?.length && <details className="mt-1"><summary>Reproduction steps</summary>
                  <ol className="list-decimal pl-3">{occ.reproducible_steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
                </details>}
              </td>
              {onSelectFinding && (
                <td className="px-3 py-2.5">
                  <button
                    type="button"
                    onClick={() => onSelectFinding(occ.finding_id)}
                    className="rounded border border-[var(--qa-border,#2b394d)] px-2 py-1 text-[11px] text-[var(--qa-primary,#55dac2)] hover:border-[var(--qa-primary,#55dac2)]"
                  >
                    Triage
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    )}
    </>
  );
}

export function AuditReportView({
  runId,
  initialReportData = null,
  initialArtifactId,
  capabilities = [],
  onRunSettled,
  onSelectFinding,
  onError,
}: AuditReportViewProps) {
  const [activeTab, setActiveTab] = useState<ReportTabId>('summary');
  useEffect(() => { if (initialArtifactId) setActiveTab('evidence'); }, [initialArtifactId]);
  const [data, setData] = useState<RunReportDetailPayload | null>(initialReportData);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [pageSearch, setPageSearch] = useState('');
  const [pageDispositionFilter, setPageDispositionFilter] = useState('all');
  const [reportProfile, setReportProfile] = useState('all');
  const [reportPage, setReportPage] = useState('all');
  const [reportBrowser, setReportBrowser] = useState('all');
  const [reportDevice, setReportDevice] = useState('all');
  const [exportMode, setExportMode] = useState('view');
  const [printing, setPrinting] = useState(false);
  const lastRequest = useRef(0);

  function printReport() {
    flushSync(() => setPrinting(true));
    window.print();
    setPrinting(false);
  }

  const loadReport = useCallback(async () => {
    if (!runId) return;
    const request = ++lastRequest.current;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<RunReportDetailPayload>(`/api/v1/runs/${runId}/report-detail`);
      if (request === lastRequest.current) setData(res);
    } catch (e) {
      if (request !== lastRequest.current) return;
      const msg = (e as Error).message;
      setError(msg);
      onError?.(msg);
    } finally {
      if (request === lastRequest.current) setLoading(false);
    }
  }, [runId, onError]);

  useEffect(() => {
    lastRequest.current++;
    if (initialReportData && initialReportData.run?.id === runId) {
      setData(initialReportData);
      return;
    }
    if (runId) {
      setData((current) => current?.run.id === runId ? current : null);
      void loadReport();
    } else {
      setData(null);
    }
  }, [runId, initialReportData, loadReport]);

  useEffect(() => {
    setReportProfile('all');
    setReportPage('all');
    setReportBrowser('all');
    setReportDevice('all');
  }, [runId]);

  const active = data?.run.id === runId && ['queued', 'discovering', 'running', 'verifying'].includes(data.run.status);
  useEffect(() => {
    if (!active) return;
    if (loading) return;
    const timer = window.setTimeout(() => void loadReport(), 4000);
    return () => window.clearTimeout(timer);
  }, [active, loading, loadReport]);

  const notifiedRun = useRef<string | null>(null);
  useEffect(() => {
    if (!runId || data?.run.id !== runId || active || notifiedRun.current === runId) return;
    if (!['completed', 'partial', 'failed', 'cancelled'].includes(data.run.status)) return;
    notifiedRun.current = runId;
    onRunSettled?.();
  }, [runId, active, data, onRunSettled]);

  const handleCancelRun = async () => {
    if (!runId || cancelling) return;
    setCancelling(true);
    try {
      await apiFetch(`/api/v1/runs/${runId}/cancel`, { method: 'POST' });
      await loadReport();
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      onError?.(msg);
    } finally {
      setCancelling(false);
    }
  };

  const profileById = useMemo(() => new Map(data?.run.browser_profiles?.map((profile) => [profile.id, profile])), [data]);
  const profileScoped = reportProfile !== 'all' || reportBrowser !== 'all' || reportDevice !== 'all';
  const matchesProfile = useCallback((id?: string | null) => {
    const profile = id ? profileById.get(id) : undefined;
    return (reportProfile === 'all' || reportProfile === id) && (reportBrowser === 'all' || reportBrowser === profile?.browser) &&
      (reportDevice === 'all' || reportDevice === profile?.device);
  }, [profileById, reportProfile, reportBrowser, reportDevice]);
  const filter = useCallback((pageId?: string | null, profileId?: string | null) =>
    (reportPage === 'all' || reportPage === pageId) && matchesProfile(profileId), [reportPage, matchesProfile]);

  const severityCounts = useMemo(() => {
    const counts: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    for (const occ of data?.occurrences ?? []) {
      if (!filter(occ.page_id, occ.profile_id)) continue;
      const k = occ.severity.toLowerCase();
      counts[k] = (counts[k] ?? 0) + 1;
    }
    return counts;
  }, [data, filter]);

  const filteredPages = useMemo(() => {
    const pages = data?.pages ?? [];
    return pages.filter((p) => {
      if (reportPage !== 'all' && p.id !== reportPage) return false;
      if (profileScoped && !data?.jobs.some((job) => job.page_id === p.id && matchesProfile(job.profile_id))) return false;
      if (pageDispositionFilter !== 'all' && p.disposition !== pageDispositionFilter) return false;
      if (pageSearch.trim()) {
        const q = pageSearch.toLowerCase();
        return (
          p.requested_url.toLowerCase().includes(q) ||
          (p.final_url ?? '').toLowerCase().includes(q) ||
          (p.title ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, pageDispositionFilter, pageSearch, reportPage, matchesProfile, profileScoped]);

  if (!runId) {
    return (
      <div className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-8 text-center">
        <FileText className="mx-auto h-8 w-8 text-[var(--qa-muted,#a0b0c5)]" />
        <h3 className="mt-3 text-base font-semibold text-[var(--qa-text,#ecf1f8)]">No Audit Run Selected</h3>
        <p className="mt-1 text-xs text-[var(--qa-muted,#a0b0c5)]">
          Select a run from Runs & Reports or launch a new audit from the Run Builder to inspect its 11-tab report.
        </p>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="qa-panel space-y-3 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-6">
        <div className="h-6 w-64 animate-pulse rounded bg-[var(--qa-surface-2,#192437)]" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-xl bg-[var(--qa-surface-2,#192437)]" />
          ))}
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div
        role="alert"
        className="qa-panel rounded-xl border border-[var(--qa-danger,#fb828c)]/50 bg-[var(--qa-danger,#fb828c)]/10 p-6"
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--qa-danger,#fb828c)]">
          <AlertTriangle className="h-4 w-4" />
          <span>Failed to load audit report</span>
        </div>
        <p className="mt-1 text-xs text-[var(--qa-text,#ecf1f8)]">{error}</p>
        <button
          type="button"
          onClick={() => void loadReport()}
          className="mt-3 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text,#ecf1f8)]"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!data || data.run.id !== runId) return null;

  const { run, pages } = data;
  const engineCapability = (id: string) => capabilities.find((capability) => capability.id === (id === 'sitespeed_perf' ? 'sitespeed_docker' : id));
  const scoped = reportPage !== 'all' || profileScoped;
  const profiles = new Map((run.browser_profiles ?? []).map((p) => [p.id, [p.name ?? p.id, p.browser].filter(Boolean).join(' · ')]));
  const scopeEntries = { pageId: reportPage, profileId: reportProfile, browser: reportBrowser, device: reportDevice };
  function exportUrl(format: string) {
    const query = new URLSearchParams({ format, mode: exportMode });
    if (exportMode === 'view') for (const [key, value] of Object.entries(scopeEntries)) if (value !== 'all') query.set(key, value);
    return `${API_BASE}/api/v1/runs/${run.id}/export?${query}`;
  }
  const engineResults = data.engineResults.filter((r) => filter(r.page_id, r.profile_id));
  const jobs = data.jobs.filter((j) => filter(j.page_id, j.profile_id));
  const occurrences = data.occurrences.filter((o) => filter(o.page_id, o.profile_id));
  const artifacts = data.artifacts.filter((a) => filter(a.page_id, a.profile_id));
  const performanceSamples = (data.performanceSamples ?? []).filter((s) => filter(s.pageId, s.profileId));
  const lighthouseSamples = (data.lighthouseSamples ?? []).filter((s) => filter(s.pageId, s.profileId));
  const performanceEvidence = (data.performanceEvidence ?? []).filter((s) => filter(s.pageId, s.profileId));
  const visualComparisons = (data.visualComparisons ?? []).filter((s) => filter(s.pageId, s.profileId));
  const cov = scoped ? {} : run.coverage_summary ?? {};
  const scopedPages = pages.filter((p) => (reportPage === 'all' || p.id === reportPage) && (!profileScoped || jobs.some((j) => j.page_id === p.id)));
  const isActive = ['queued', 'discovering', 'running', 'verifying'].includes(run.status);
  const terminalJobs = jobs.filter((job) => ['succeeded', 'failed', 'skipped', 'cancelled', 'lease_expired'].includes(job.state));
  const elapsedSeconds = run.started_at ? Math.max(0, Math.floor(((run.ended_at ? new Date(run.ended_at).getTime() : Date.now()) - new Date(run.started_at).getTime()) / 1000)) : null;

  const byCategory = (category: string, engine?: string) => occurrences.filter((o) => o.category === category && (!engine || o.engine_id === engine));
  const outcome = (result: ReportEngineResult) => result.display_outcome ?? result.outcome;
  const isMeasured = (state: string) => ['passed', 'failed_checks'].includes(state);
  const moduleState = (engine: string, hasFindings = false): ModuleOutcome => {
    const results = engineResults.filter((r) => r.engine_id === engine);
    const unreportedJobs = jobs.filter((j) => j.engine_id === engine && !results.some((r) => r.job_id === j.id));
    const incomplete = results.filter((r) => !isMeasured(outcome(r))).map((r) => ({
      id: r.id, page: r.page_url, profile: r.profile_id, outcome: outcome(r), detail: r.diagnostic_message ?? r.coverage_note,
    }));
    for (const job of unreportedJobs) {
      const jobState = job.display_outcome ?? job.state;
      incomplete.push({ id: job.id, page: job.page_url, profile: job.profile_id, outcome: jobState, detail: job.cancel_reason });
    }
    const completed = results.filter((r) => isMeasured(outcome(r)));
    if (incomplete.length) {
      const states = new Set(incomplete.map((r) => r.outcome));
      return { state: completed.length || states.size > 1 ? 'partial' : incomplete[0]!.outcome, incomplete };
    }
    if (completed.length) return { state: hasFindings ? 'findings_detected' : completed.some((r) => outcome(r) === 'failed_checks') ? 'failed_checks' : 'passed', incomplete };
    return { state: run.modules?.includes(engine) ? 'not_run' : 'not_selected', incomplete };
  };
  const lighthouseSummary = scoped ? {
    ...Object.fromEntries(Object.keys(data.lighthouseSummary).filter((key) => key !== 'sampleCount').map((key) => {
      const values = lighthouseSamples.flatMap((sample) => typeof sample.metrics[key] === 'number' ? [sample.metrics[key]] : []);
      return [key, values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(key === 'cls' ? 3 : 1)) : null];
    })), sampleCount: lighthouseSamples.length,
  } as LighthouseSummary : data.lighthouseSummary;
  const harTtfb = performanceSamples.flatMap((sample) => typeof sample.metrics.ttfbMs === 'number' ? [sample.metrics.ttfbMs] : []);
  const measuredTtfb = lighthouseSummary.ttfbMs ?? (harTtfb.length ? Math.round(harTtfb.reduce((sum, value) => sum + value, 0) / harTtfb.length) : null);
  const responsiveArtifacts = artifacts.filter((a) => a.engine_id === 'responsive_dom' && a.mime_type === 'image/png');

  const lhNotMeasuredReason =
    lighthouseSummary.sampleCount === 0
      ? `No valid Lighthouse measurements. ${outcomeLabel(moduleState('lighthouse').state)}.`
      : 'Category score was not present in the Lighthouse result payload.';

  return (
    <div className="space-y-4">
      {/* Report Header */}
      <div className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-[var(--qa-text,#ecf1f8)]">
                {run.project_name ?? 'Audit Run'} — {run.environment_name ?? 'Environment'}
              </h2>
              <span className={`qa-badge rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass(run.status)}`}>
                {run.status}
              </span>
              {run.is_retest && (
                <span className="rounded-full border border-indigo-500/30 bg-indigo-500/15 px-2.5 py-0.5 text-xs font-medium text-indigo-300">
                  Retest Run
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--qa-muted,#a0b0c5)]">
              <span className="font-mono">{run.id}</span>
              {run.base_url && <span className="font-mono">{run.base_url}</span>}
              <span>Scope: {run.scope?.mode ?? run.scope_mode ?? 'UNKNOWN'}</span>
              {run.started_at && <span>Started: {new Date(run.started_at).toLocaleString()}</span>}
              {run.ended_at && <span>Ended: {new Date(run.ended_at).toLocaleString()}</span>}
              {elapsedSeconds !== null && <span>Elapsed: {Math.floor(elapsedSeconds / 60)}m {elapsedSeconds % 60}s</span>}
              <span>{terminalJobs.length} / {jobs.length} jobs finished</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={() => void loadReport()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text,#ecf1f8)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            {isActive && (
              <button
                type="button"
                onClick={handleCancelRun}
                disabled={cancelling}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300"
              >
                <XCircle className="h-3.5 w-3.5" />
                {cancelling ? 'Cancelling...' : 'Cancel Run'}
              </button>
            )}
            <button
              type="button"
              onClick={printReport}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text,#ecf1f8)]"
            >
              <Printer className="h-3.5 w-3.5" />
              Print to PDF
            </button>
          </div>
        </div>

        {printing && <p className="mt-2 text-xs">{scoped ? 'Filtered view' : 'Full run view'} · Project {run.project_name} · Page {pages.find((page) => page.id === reportPage)?.requested_url ?? 'All'} · Browser {reportBrowser} · Device {reportDevice} · Profile {profiles.get(reportProfile) ?? 'All'}</p>}
        <div className="mt-3 flex flex-wrap gap-3 text-xs print:hidden">
          <label className="grid gap-1">Browser profile
            <select value={reportProfile} onChange={(event) => setReportProfile(event.target.value)} className="max-w-72 rounded border border-[var(--qa-border)] bg-[var(--qa-bg)] p-1.5">
              <option value="all">All profiles</option>
              {[...profiles].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="grid gap-1">Report browser
            <select value={reportBrowser} onChange={(event) => setReportBrowser(event.target.value)} className="rounded border border-[var(--qa-border)] bg-[var(--qa-bg)] p-1.5">
              <option value="all">All browsers</option>
              {[...new Set(run.browser_profiles?.flatMap((profile) => profile.browser ? [profile.browser] : []))].map((browser) => <option key={browser}>{browser}</option>)}
            </select>
          </label>
          <label className="grid gap-1">Report device
            <select value={reportDevice} onChange={(event) => setReportDevice(event.target.value)} className="rounded border border-[var(--qa-border)] bg-[var(--qa-bg)] p-1.5">
              <option value="all">All devices</option>
              {[...new Set(run.browser_profiles?.flatMap((profile) => profile.device ? [profile.device] : []))].map((device) => <option key={device}>{device}</option>)}
            </select>
          </label>
          <label className="grid gap-1">Report page
            <select value={reportPage} onChange={(event) => setReportPage(event.target.value)} className="max-w-72 rounded border border-[var(--qa-border)] bg-[var(--qa-bg)] p-1.5">
              <option value="all">All pages</option>
              {pages.map((page) => <option key={page.id} value={page.id}>{page.final_url ?? page.requested_url}</option>)}
            </select>
          </label>
        </div>

        {/* 11 Report Tabs */}
        <div className="mt-4 flex flex-wrap gap-1.5 border-t border-[var(--qa-border,#2b394d)] pt-3 print:hidden" role="tablist" aria-label="Audit Report Tabs">
          {REPORT_TABS.map((t, index) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onKeyDown={(event) => {
                  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? REPORT_TABS.length - 1
                    : step ? (index + step + REPORT_TABS.length) % REPORT_TABS.length : undefined;
                  if (next === undefined) return;
                  event.preventDefault();
                  setActiveTab(REPORT_TABS[next]!.id);
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
                }}
                onClick={() => setActiveTab(t.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'bg-[var(--qa-primary,#55dac2)] text-[var(--qa-primary-ink,#0b221f)]'
                    : 'bg-[var(--qa-bg,#0c111b)] text-[var(--qa-muted,#a0b0c5)] hover:text-[var(--qa-text,#ecf1f8)]'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 1. Summary Tab */}
      {(activeTab === 'summary' || printing) && (
        <div className="space-y-4">
          <section className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Gauge className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
                <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">
                  Measured Lighthouse Lab Scores
                </h3>
              </div>
              <span className="text-xs text-[var(--qa-muted,#a0b0c5)]">
                Samples: {lighthouseSummary.sampleCount}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <MetricCard label="Performance" value={lighthouseSummary.performance} unit="/ 100" reason={lhNotMeasuredReason} />
              <MetricCard label="Accessibility" value={lighthouseSummary.accessibility} unit="/ 100" reason={lhNotMeasuredReason} />
              <MetricCard label="SEO" value={lighthouseSummary.seo} unit="/ 100" reason={lhNotMeasuredReason} />
              <MetricCard label="Best Practices" value={lighthouseSummary.bestPractices} unit="/ 100" reason={lhNotMeasuredReason} />
            </div>
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
              <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Coverage Breakdown</h3>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
                  <div className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">Discovered</div>
                  <div className="mt-1 text-xl font-bold tabular-nums text-[var(--qa-text,#ecf1f8)]">
                    {cov.discovered ?? scopedPages.length}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
                  <div className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">Eligible</div>
                  <div className="mt-1 text-xl font-bold tabular-nums text-[var(--qa-text,#ecf1f8)]">
                    {cov.eligible ?? scopedPages.filter((p) => p.disposition === 'eligible').length}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
                  <div className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">Excluded</div>
                  <div className="mt-1 text-xl font-bold tabular-nums text-[var(--qa-text,#ecf1f8)]">
                    {cov.excluded ?? scopedPages.filter((p) => ['out_of_scope', 'blocked_robots', 'forbidden_action', 'non_html', 'duplicate_alias'].includes(p.disposition)).length}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
                  <div className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">Unreachable</div>
                  <div className="mt-1 text-xl font-bold tabular-nums text-[var(--qa-text,#ecf1f8)]">
                    {cov.unreachable ?? scopedPages.filter((p) => ['unreachable', 'timeout', 'error', 'auth_required'].includes(p.disposition)).length}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
                  <div className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">Budget Truncated</div>
                  <div className="mt-1 text-xl font-bold tabular-nums text-[var(--qa-text,#ecf1f8)]">
                    {cov.pendingBudget ?? scopedPages.filter((p) => p.disposition === 'pending_budget').length}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
                  <div className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">Artifacts</div>
                  <div className="mt-1 text-xl font-bold tabular-nums text-[var(--qa-text,#ecf1f8)]">
                    {artifacts.length}
                  </div>
                </div>
              </div>
            </section>

            <section className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
              <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Findings by Severity</h3>
              <div className="mt-3 grid grid-cols-5 gap-2">
                {(['critical', 'high', 'medium', 'low', 'info'] as const).map((sev) => (
                  <div key={sev} className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3 text-center">
                    <div className="text-[11px] uppercase text-[var(--qa-muted,#a0b0c5)]">{sev}</div>
                    <div className="mt-1 text-xl font-bold tabular-nums text-[var(--qa-text,#ecf1f8)]">
                      {severityCounts[sev] ?? 0}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <section className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
            <h3 className="mb-3 text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Engine Outcomes</h3>
            {engineResults.length === 0 && jobs.every((job) => !job.engine_id) ? (
              <p className="text-xs text-[var(--qa-muted,#a0b0c5)]">No engine execution results recorded yet.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-[var(--qa-border,#2b394d)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--qa-surface-2,#192437)] text-[var(--qa-muted,#a0b0c5)]">
                    <tr>
                      <th className="px-3 py-2">Engine</th>
                      <th className="px-3 py-2">Page</th>
                      <th className="px-3 py-2">Profile</th>
                      <th className="px-3 py-2">Check outcome</th>
                      <th className="px-3 py-2">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--qa-border,#2b394d)]">
                    {engineResults.map((er) => {
                      const erStatus = outcome(er);
                      const measuredEngine = performanceEvidence.find((sample) => sample.jobId === er.job_id)?.engineId;
                      const capability = engineCapability(measuredEngine ?? er.engine_id);
                      return (
                      <tr key={er.id}>
                        <td className="px-3 py-2 text-[var(--qa-text,#ecf1f8)]">{capability?.name ?? measuredEngine ?? er.engine_id}
                          <p className="text-[10px]">{measuredEngine ?? er.engine_id}{er.engine_version ? ` · Recorded adapter ${er.engine_version}` : ''}</p>
                          {capability?.checkedAt && <p className="text-[10px]">{(capability.auditBrowsers ? capability.auditBrowsers.length > 0 : capability.available) ? 'Runtime ready' : 'Runtime unavailable'} · {new Date(capability.checkedAt).toLocaleString()}</p>}
                          {measuredEngine && measuredEngine !== er.engine_id && <p className="text-[10px]">Legacy job label: {er.engine_id}</p>}
                        </td>
                        <td className="max-w-xs break-all px-3 py-2">{er.page_url ?? 'Page unavailable'}</td>
                        <td className="px-3 py-2 text-[var(--qa-muted,#a0b0c5)]">{profiles.get(er.profile_id ?? '') ?? er.profile_id ?? 'Profile unavailable'}</td>
                        <td className="px-3 py-2">
                          <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${statusBadgeClass(erStatus)}`}>
                            {outcomeLabel(erStatus)}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-[var(--qa-muted,#a0b0c5)]">{er.diagnostic_message ?? er.coverage_note ?? outcomeAdvice(erStatus) ?? 'No detail recorded'}</td>
                      </tr>
                      );
                    })}
                    {jobs.filter((job) => job.engine_id && !engineResults.some((result) => result.job_id === job.id)).map((job) => (
                      <tr key={job.id}>
                        <td className="px-3 py-2">{engineCapability(job.engine_id!)?.name ?? job.engine_id}</td>
                        <td className="max-w-xs break-all px-3 py-2">{job.page_url ?? 'Page unavailable'}</td>
                        <td className="px-3 py-2">{profiles.get(job.profile_id ?? '') ?? job.profile_id ?? 'Profile unavailable'}</td>
                        <td className="px-3 py-2">{outcomeLabel(job.display_outcome ?? job.state)}</td>
                        <td className="px-3 py-2">{job.cancel_reason ?? outcomeAdvice(job.display_outcome ?? job.state) ?? 'No result recorded'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* 2. Performance Tab */}
      {(activeTab === 'performance' || printing) && (
        <div className="space-y-4">
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            <strong>Lab vs Field Data Notice:</strong> All timings below are local lab measurements from Lighthouse, Playwright CDP HAR, or Sitespeed.io. Real-user CrUX field data (including INP) is not measured or inferred.
          </div>

          <section className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Core Web Vitals & Lab Timings</h3>
              <span className="text-xs text-[var(--qa-muted,#a0b0c5)]">
                Lighthouse Samples: {lighthouseSummary.sampleCount} · HAR/Perf Samples: {performanceSamples.length}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <MetricCard label="LCP (Largest Contentful Paint)" value={lighthouseSummary.lcpMs} unit="ms" reason={lhNotMeasuredReason} />
              <MetricCard label="FCP (First Contentful Paint)" value={lighthouseSummary.fcpMs} unit="ms" reason={lhNotMeasuredReason} />
              <MetricCard label="CLS (Cumulative Layout Shift)" value={lighthouseSummary.cls} reason={lhNotMeasuredReason} />
              <MetricCard label="TBT (Total Blocking Time)" value={lighthouseSummary.tbtMs} unit="ms" reason={lhNotMeasuredReason} />
              <MetricCard label="Speed Index" value={lighthouseSummary.speedIndexMs} unit="ms" reason={lhNotMeasuredReason} />
              <MetricCard
                label={`TTFB (Time to First Byte)${lighthouseSummary.ttfbMs != null ? ' · Lighthouse' : measuredTtfb != null ? ' · Playwright' : ''}`}
                value={measuredTtfb}
                unit="ms"
                reason="No TTFB sample recorded from HAR or Lighthouse."
              />
            </div>
          </section>

          <section className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
            <h3 className="mb-3 text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">
              HAR & Performance Samples ({performanceSamples.length})
            </h3>
            <div className="mb-3 grid gap-2 lg:grid-cols-3">
              {[['lighthouse', 'Lighthouse'], ['playwright_cdp_har', 'Playwright CDP/HAR'], ['sitespeed_perf', 'Sitespeed.io']].map(([engine, name]) => (
                <div key={engine} className="space-y-1"><h4 className="text-xs font-medium">{name}</h4><ModuleStatus module={moduleState(engine!)} profiles={profiles} /></div>
              ))}
            </div>
            {performanceSamples.length === 0 && lighthouseSamples.length === 0 ? (
              <p className="text-xs text-[var(--qa-muted,#a0b0c5)]">
                No valid lab samples for the current report selection.
              </p>
            ) : (
              <div className="space-y-3">
                {[...performanceSamples, ...lighthouseSamples].map((ps) => (
                  <div key={ps.jobId} className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-[var(--qa-primary,#55dac2)]">{ps.engineId}</span>
                      <span className="text-[var(--qa-muted,#a0b0c5)]">{profiles.get(ps.profileId ?? '') ?? ps.profileId ?? 'Profile unavailable'}</span>
                    </div>
                    <p className="mt-1 break-all">{ps.pageUrl ?? 'Page unavailable'} · {outcomeLabel(ps.outcome)}</p>
                    <p className="mt-1">Source: {ps.measurementSource.replaceAll('_', ' ')}{ps.iterationCount != null ? ` · ${ps.iterationCount} iterations` : ''}
                      {ps.artifactId && <> · <ArtifactLink id={ps.artifactId}>Raw evidence</ArtifactLink></>}
                    </p>
                    {ps.summary && <p className="mt-1 text-[var(--qa-text,#ecf1f8)]">{ps.summary}</p>}
                    <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-[var(--qa-muted,#a0b0c5)]">
                      {Object.entries(ps.metrics).map(([k, v]) => (
                        <span key={k} className="rounded border border-[var(--qa-border,#2b394d)] px-2 py-0.5 font-mono">
                          {k}: {v === null || v === undefined ? 'Not measured' : String(v)}
                        </span>
                      ))}
                    </div>
                    {!!ps.resources?.length && <Waterfall resources={ps.resources} />}
                  </div>
                ))}
              </div>
            )}
            {performanceEvidence.filter((evidence) => evidence.state !== 'measured').map((evidence) => (
              <p key={evidence.jobId} className="mt-2 break-all text-xs">
                {evidence.engineId} · {evidence.pageUrl ?? 'Page unavailable'} · {profiles.get(evidence.profileId ?? '') ?? evidence.profileId ?? 'Profile unavailable'} ·
                {' '}{outcomeLabel(evidence.outcome === 'passed' ? 'legacy_incomplete' : evidence.outcome)} ·
                {' '}{evidence.artifactId ? <ArtifactLink id={evidence.artifactId}>Artifact without a verified measurement</ArtifactLink> : 'No validated measurement'}
              </p>
            ))}
          </section>
        </div>
      )}

      {/* 3. SEO Tab */}
      {(activeTab === 'seo' || printing) && (
        <section className="qa-panel space-y-3 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
            <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">SEO Rules & Indexability</h3>
          </div>
          <FindingsTable
            occurrences={byCategory('seo')}
            emptyTitle="No SEO Findings"
            moduleState={moduleState('html_seo', byCategory('seo').length > 0)} profiles={profiles}
            onSelectFinding={onSelectFinding}
          />
        </section>
      )}

      {/* 4. Accessibility Tab */}
      {(activeTab === 'accessibility' || printing) && (
        <section className="qa-panel space-y-3 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
              <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Accessibility (axe-core)</h3>
            </div>
            <span className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">
              Automated rule check only — not a full WCAG compliance certification.
            </span>
          </div>
          <FindingsTable
            occurrences={byCategory('a11y')}
            emptyTitle="No Accessibility Violations Detected"
            moduleState={moduleState('axe_a11y', byCategory('a11y').length > 0)} profiles={profiles}
            onSelectFinding={onSelectFinding}
          />
        </section>
      )}

      {/* 5. Links & Assets Tab */}
      {(activeTab === 'links_assets' || printing) && (
        <section className="qa-panel space-y-3 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
            <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Links & Assets</h3>
          </div>
          <FindingsTable
            occurrences={byCategory('links')}
            emptyTitle="No Broken Links or Asset Errors"
            moduleState={moduleState('broken_links', byCategory('links').length > 0)} profiles={profiles}
            onSelectFinding={onSelectFinding}
          />
        </section>
      )}

      {/* 6. Browser Health Tab */}
      {(activeTab === 'browser_health' || printing) && (
        <section className="qa-panel space-y-3 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
            <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Browser Health (Console, Page Errors & Network)</h3>
          </div>
          <FindingsTable
            occurrences={byCategory('health')}
            emptyTitle="No Browser Health Errors"
            moduleState={moduleState('playwright_health', byCategory('health').length > 0)} profiles={profiles}
            onSelectFinding={onSelectFinding}
          />
        </section>
      )}

      {/* 7. Responsive Tab */}
      {(activeTab === 'responsive' || printing) && (
        <section className="qa-panel space-y-4 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
              <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Responsive DOM & Viewport Gallery</h3>
            </div>
          </div>

          <FindingsTable
            occurrences={byCategory('responsive', 'responsive_dom')}
            emptyTitle="No Responsive Overflow Issues"
            moduleState={moduleState('responsive_dom', byCategory('responsive', 'responsive_dom').length > 0)} profiles={profiles}
            onSelectFinding={onSelectFinding}
          />

          {responsiveArtifacts.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {responsiveArtifacts.map((art) => (
                <div key={art.id} className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--qa-text,#ecf1f8)]">
                      <ImageIcon className="h-3.5 w-3.5 text-[var(--qa-primary,#55dac2)]" />
                      {art.kind}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--qa-muted,#a0b0c5)]">{art.profile_id ?? 'default'}</span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] text-[var(--qa-subtle,#8192a8)]">
                    {art.page_url ?? art.page_id ?? 'Run artifact'}
                  </div>
                  <div className="mt-2"><ArtifactImage id={art.id} label={`Screenshot · ${formatBytes(art.byte_size)}`} /></div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 8. Visual Regression Tab */}
      {(activeTab === 'visual_regression' || printing) && (
        <section className="qa-panel space-y-3 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Visual Regression</h3>
          <ModuleStatus module={moduleState('visual_regression')} profiles={profiles} />
          {visualComparisons.length > 0 && (
            <div className="space-y-3">
              {visualComparisons.map((vr) => (
                <div key={vr.jobId} className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[var(--qa-text,#ecf1f8)]">{profiles.get(vr.profileId ?? '') ?? vr.profileId ?? 'Profile unavailable'}</span>
                    <span className={`rounded border px-2 py-0.5 text-[11px] ${statusBadgeClass(vr.state)}`}>{outcomeLabel(vr.state)}</span>
                  </div>
                  <p className="mt-1 break-all">{vr.pageUrl ?? 'Page unavailable'}</p>
                  {vr.baselineId && <p className="mt-1">Baseline revision {vr.baselineId}
                    {vr.baselineApprovedAt && ` · Approved ${new Date(vr.baselineApprovedAt).toLocaleString()}`}</p>}
                  {vr.diffRatio !== null && vr.threshold !== null && <p className="mt-1">Changed pixels {(vr.diffRatio * 100).toFixed(3)}% · Threshold {(vr.threshold * 100).toFixed(3)}%</p>}
                  {vr.state === 'missing_baseline' && <p className="mt-1">Approve a candidate for this page and profile to establish comparison coverage.</p>}
                  {vr.state === 'legacy_incomplete' && <p className="mt-1">Stored comparison provenance is incomplete.</p>}
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {vr.baselineArtifactId && <ArtifactImage id={vr.baselineArtifactId} label="Approved baseline" />}
                    {vr.currentArtifactId && <ArtifactImage id={vr.currentArtifactId} label="Current screenshot" />}
                    {vr.diffArtifactId && <ArtifactImage id={vr.diffArtifactId} label="Pixel diff" />}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 9. Security Tab */}
      {(activeTab === 'security' || printing) && (
        <section className="qa-panel space-y-3 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
              <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Passive Security Observations</h3>
            </div>
            <span className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">
              Passive header/cookie/exposure checks only — not a penetration test or certification.
            </span>
          </div>
          <FindingsTable
            occurrences={byCategory('security')}
            emptyTitle="No Passive Security Findings"
            moduleState={moduleState('passive_security', byCategory('security').length > 0)} profiles={profiles}
            onSelectFinding={onSelectFinding}
          />
        </section>
      )}

      {/* 10. Page Inventory Tab */}
      {(activeTab === 'page_inventory' || printing) && (
        <section className="qa-panel space-y-3 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">
              Page Inventory ({filteredPages.length} / {pages.length})
            </h3>
            <div className="flex flex-wrap gap-2">
              <input
                type="search"
                aria-label="Search Page Inventory"
                placeholder="Search URL or title..."
                value={pageSearch}
                onChange={(e) => setPageSearch(e.target.value)}
                className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
              />
              <select
                aria-label="Filter Page Disposition"
                value={pageDispositionFilter}
                onChange={(e) => setPageDispositionFilter(e.target.value)}
                className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
              >
                <option value="all">All Dispositions</option>
                <option value="eligible">eligible</option>
                <option value="excluded">excluded</option>
                <option value="unreachable">unreachable</option>
                <option value="blocked_robots">blocked_robots</option>
                <option value="pending_budget">pending_budget</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[var(--qa-border,#2b394d)]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--qa-surface-2,#192437)] text-[var(--qa-muted,#a0b0c5)]">
                <tr>
                  <th className="px-3 py-2">URL</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Source</th>
                  <th className="px-3 py-2">Disposition</th>
                  <th className="px-3 py-2">Reason</th>
                  <th className="px-3 py-2">Coverage</th>
                  <th className="px-3 py-2">Findings</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--qa-border,#2b394d)]">
                {filteredPages.map((pg) => {
                  const pageJobs = jobs.filter((job) => job.engine_id && job.page_id === pg.id);
                  const pageResults = engineResults.filter((result) => result.page_id === pg.id);
                  const findingCount = occurrences.filter((occurrence) => occurrence.page_id === pg.id).length;
                  return (
                  <tr key={pg.id}>
                    <td className="px-3 py-2">
                      <div className="max-w-md truncate font-mono text-[var(--qa-text,#ecf1f8)]">{pg.requested_url}</div>
                      {pg.title && <div className="max-w-md truncate text-[11px] text-[var(--qa-subtle,#8192a8)]">{pg.title}</div>}
                    </td>
                    <td className="px-3 py-2 font-mono text-[var(--qa-muted,#a0b0c5)]">{pg.status_code ?? '—'}</td>
                    <td className="px-3 py-2 text-[var(--qa-muted,#a0b0c5)]">{pg.discovery_source ?? '—'}</td>
                    <td className="px-3 py-2">
                      <span className={`rounded border px-2 py-0.5 text-[11px] ${statusBadgeClass(pg.disposition)}`}>
                        {pg.disposition}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-[var(--qa-muted,#a0b0c5)]">{pg.reason ?? '—'}</td>
                    <td className="px-3 py-2">
                      {pageJobs.length === 0 ? 'No audit jobs' : `${pageResults.filter((result) => ['passed', 'failed_checks'].includes(outcome(result))).length} / ${pageJobs.length} checks measured`}
                      {pageJobs.length > 0 && <details><summary>Engine and profile details</summary><ul className="space-y-1">
                        {pageJobs.map((job) => {
                          const result = pageResults.find((item) => item.job_id === job.id);
                          const state = job.display_outcome ?? (result ? outcome(result) : job.state);
                          return <li key={job.id}>{job.engine_id} · {profiles.get(job.profile_id ?? '') ?? job.profile_id ?? 'Profile unavailable'} · {outcomeLabel(state)}
                            {result?.diagnostic_message || job.cancel_reason ? ` · ${result?.diagnostic_message ?? job.cancel_reason}` : ''}</li>;
                        })}
                      </ul></details>}
                    </td>
                    <td className="px-3 py-2">{findingCount}</td>
                  </tr>
                  );
                })}
                {filteredPages.length === 0 && <tr><td colSpan={7} className="p-4 text-center">No pages match these filters.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 11. Evidence & Exports Tab */}
      {(activeTab === 'evidence' || printing) && (
        <div className="space-y-4">
          <section className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5 print:hidden">
            <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">Report Exports</h3>
            <p className="mt-1 text-xs text-[var(--qa-muted,#a0b0c5)]">
              Print to PDF uses the current report filters.
            </p>
            <label className="mt-2 inline-grid gap-1 text-xs">Download scope
              <select value={exportMode} onChange={(event) => setExportMode(event.target.value)} className="rounded border border-[var(--qa-border)] bg-[var(--qa-bg)] p-1.5">
                <option value="view">Filtered view</option>
                <option value="full">Full run</option>
              </select>
            </label>
            <div className="mt-3 flex flex-wrap gap-2">
              {([
                { fmt: 'json', label: 'Export JSON' },
                { fmt: 'csv', label: 'Export CSV' },
                { fmt: 'md', label: 'Export Markdown' },
                { fmt: 'html', label: 'Export HTML' },
                { fmt: 'ai_agent', label: 'Export AI-Agent Report' },
              ] as const).map((exp) => (
                <a
                  key={exp.fmt}
                  href={exportUrl(exp.fmt)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text,#ecf1f8)] hover:border-[var(--qa-primary,#55dac2)]"
                >
                  <Download className="h-3.5 w-3.5 text-[var(--qa-primary,#55dac2)]" />
                  {exp.label}
                </a>
              ))}
              <button
                type="button"
                onClick={printReport}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--qa-primary,#55dac2)] px-3 py-1.5 text-xs font-semibold text-[var(--qa-primary-ink,#0b221f)]"
              >
                <Printer className="h-3.5 w-3.5" />
                Print to PDF
              </button>
            </div>
          </section>

          <section className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
            <h3 className="mb-3 text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">
              Collected Artifacts ({artifacts.length})
            </h3>
            {initialArtifactId && !artifacts.some((artifact) => artifact.id === initialArtifactId) && <p role="status">Linked evidence is unavailable in this run or selection.</p>}
            {artifacts.length === 0 ? (
              <p className="text-xs text-[var(--qa-muted,#a0b0c5)]">No artifacts stored for this run.</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-[var(--qa-border,#2b394d)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--qa-surface-2,#192437)] text-[var(--qa-muted,#a0b0c5)]">
                    <tr>
                      <th className="px-3 py-2">Kind</th>
                      <th className="px-3 py-2">Engine</th>
                      <th className="px-3 py-2">Page URL</th>
                      <th className="px-3 py-2">Profile</th>
                      <th className="px-3 py-2">Size</th>
                      <th className="px-3 py-2">Download</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--qa-border,#2b394d)]">
                    {artifacts.map((art) => (
                      <tr key={art.id} className={art.id === initialArtifactId ? 'bg-[var(--qa-surface-3)]' : undefined}>
                        <td className="px-3 py-2 font-medium text-[var(--qa-text,#ecf1f8)]">{art.kind}</td>
                        <td className="px-3 py-2 font-mono text-[var(--qa-muted,#a0b0c5)]">{art.engine_id ?? '—'}</td>
                        <td className="max-w-xs truncate px-3 py-2 font-mono text-[11px] text-[var(--qa-muted,#a0b0c5)]">
                          {art.page_url ?? art.page_id ?? 'run-level'}
                        </td>
                        <td className="px-3 py-2 font-mono text-[var(--qa-muted,#a0b0c5)]">{art.profile_id ?? 'default'}</td>
                        <td className="px-3 py-2 tabular-nums text-[var(--qa-muted,#a0b0c5)]">
                          {formatBytes(art.byte_size)}
                        </td>
                        <td className="px-3 py-2">
                          <a
                            href={`${API_BASE}/api/v1/artifacts/${art.id}/download`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-[var(--qa-primary,#55dac2)] hover:underline"
                          >
                            <Download className="h-3.5 w-3.5" /> Download
                          </a>
                          <EvidencePreview artifact={art} expanded={art.id === initialArtifactId} />
                          <a className="block text-[var(--qa-primary)] underline" href={auditReportHref(run.id, art.id)}>Evidence link</a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

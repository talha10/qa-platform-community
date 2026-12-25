'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckSquare,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { auditReportHref } from '@/lib/report-link';

export interface TriageFinding {
  id: string;
  project_id?: string;
  project_name?: string;
  environment_id?: string;
  environment_name?: string;
  rule_id: string;
  category: string;
  severity: string;
  confidence: string;
  lifecycle: string;
  title: string;
  description: string;
  remediation: string;
  affected_urls: string[];
  reproduction_count: number;
  created_at?: string;
  updated_at?: string;
}

export interface FindingDetailResponse {
  finding: TriageFinding;
  occurrences: Array<{
    id: string;
    run_id?: string;
    page_url?: string | null;
    profile_id?: string | null;
    profile_name?: string | null;
    engine_id?: string | null;
    selector?: string | null;
    expected?: string | null;
    actual?: string | null;
    evidence_ids?: string[];
    reproducible_steps?: string[];
    limitations?: string | null;
    created_at?: string;
  }>;
  history: Array<{
    id: string;
    from_state: string;
    to_state: string;
    comment?: string | null;
    created_at?: string;
  }>;
  retests: Array<{
    id: string;
    run_id: string;
    outcome: string;
    before_occurrence_id?: string | null;
    created_at?: string;
  }>;
}

export interface FindingsTriageViewProps {
  findings?: TriageFinding[];
  projects?: Array<{ id: string; name: string }>;
  runs?: Array<{ id: string; project_name?: string; created_at?: string }>;
  initialSelectedFindingId?: string | null;
  onRetestStarted?: (runId: string) => void;
  onFindingsUpdated?: () => void;
  onError?: (message: string) => void;
}

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
const CATEGORIES = ['health', 'seo', 'links', 'a11y', 'performance', 'responsive', 'security'] as const;
const LIFECYCLES = [
  'candidate',
  'verified_open',
  'unconfirmed',
  'false_positive',
  'acknowledged',
  'ready_for_retest',
  'retesting',
  'fixed',
  'reopened',
  'inconclusive',
] as const;

function severityBadgeClass(sev: string): string {
  const s = sev.toLowerCase();
  if (s === 'critical' || s === 'high') return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  if (s === 'medium') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  if (s === 'low') return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  return 'bg-slate-500/15 text-[var(--qa-muted,#a0b0c5)] border-[var(--qa-border,#2b394d)]';
}

export function FindingsTriageView({
  findings: externalFindings,
  projects = [],
  runs = [],
  initialSelectedFindingId = null,
  onRetestStarted,
  onFindingsUpdated,
  onError,
}: FindingsTriageViewProps) {
  const [items, setItems] = useState<TriageFinding[]>(externalFindings ?? []);
  const [loading, setLoading] = useState(false);

  // Filters
  const [projectFilter, setProjectFilter] = useState('');
  const [runFilter, setRunFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [lifecycleFilter, setLifecycleFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Selection & Bulk Retest
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [retesting, setRetesting] = useState(false);

  // Detail Drawer
  const [activeFindingId, setActiveFindingId] = useState<string | null>(initialSelectedFindingId);
  const [detail, setDetail] = useState<FindingDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [triageLifecycle, setTriageLifecycle] = useState<string>('acknowledged');
  const [triageComment, setTriageComment] = useState('');
  const [triageSaving, setTriageSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (externalFindings && !runFilter) {
      setItems(externalFindings);
    }
  }, [externalFindings, runFilter]);

  useEffect(() => {
    if (initialSelectedFindingId) {
      setActiveFindingId(initialSelectedFindingId);
    }
  }, [initialSelectedFindingId]);

  const fetchFindings = useCallback(async () => {
    setLoading(true);
    setLocalError(null);
    try {
      const params = new URLSearchParams();
      if (projectFilter) params.set('projectId', projectFilter);
      if (runFilter) params.set('runId', runFilter);
      if (severityFilter) params.set('severity', severityFilter);
      if (categoryFilter) params.set('category', categoryFilter);
      if (lifecycleFilter) params.set('lifecycle', lifecycleFilter);
      const qs = params.toString();
      const res = await apiFetch<{ findings: TriageFinding[] }>(`/api/v1/findings${qs ? `?${qs}` : ''}`);
      setItems(res.findings ?? []);
    } catch (e) {
      const msg = (e as Error).message;
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setLoading(false);
    }
  }, [projectFilter, runFilter, severityFilter, categoryFilter, lifecycleFilter, onError]);

  useEffect(() => {
    // When runFilter is set or externalFindings is not provided, fetch from server
    if (runFilter || !externalFindings) {
      void fetchFindings();
    }
  }, [runFilter, externalFindings, fetchFindings]);

  const loadFindingDetail = useCallback(
    async (findingId: string) => {
      setDetailLoading(true);
      setLocalError(null);
      try {
        const res = await apiFetch<FindingDetailResponse>(`/api/v1/findings/${findingId}`);
        setDetail(res);
        setTriageLifecycle(res.finding.lifecycle);
      } catch (e) {
        const msg = (e as Error).message;
        setLocalError(msg);
        onError?.(msg);
      } finally {
        setDetailLoading(false);
      }
    },
    [onError],
  );

  useEffect(() => {
    if (activeFindingId) {
      void loadFindingDetail(activeFindingId);
    } else {
      setDetail(null);
    }
  }, [activeFindingId, loadFindingDetail]);

  const filteredItems = useMemo(() => {
    return items.filter((f) => {
      if (projectFilter && f.project_id && f.project_id !== projectFilter) {
        const proj = projects.find((p) => p.id === projectFilter);
        if (proj && f.project_name !== proj.name) return false;
      }
      if (severityFilter && f.severity !== severityFilter) return false;
      if (categoryFilter && f.category !== categoryFilter) return false;
      if (lifecycleFilter && f.lifecycle !== lifecycleFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const inUrls = (f.affected_urls ?? []).some((u) => u.toLowerCase().includes(q));
        if (
          !f.title.toLowerCase().includes(q) &&
          !f.rule_id.toLowerCase().includes(q) &&
          !f.description.toLowerCase().includes(q) &&
          !inUrls
        ) {
          return false;
        }
      }
      return true;
    });
  }, [items, projectFilter, projects, severityFilter, categoryFilter, lifecycleFilter, searchQuery]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAllFiltered = () => {
    const filteredIds = filteredItems.map((f) => f.id);
    const allSelected = filteredIds.length > 0 && filteredIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !filteredIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
    }
  };

  const triggerRetest = async (ids: string[]) => {
    if (ids.length === 0 || retesting) return;
    setRetesting(true);
    setLocalError(null);
    try {
      const res = await apiFetch<{ run: { id: string } }>('/api/v1/findings/retest', {
        method: 'POST',
        body: JSON.stringify({ findingIds: ids }),
      });
      setSelectedIds([]);
      await fetchFindings();
      if (activeFindingId && ids.includes(activeFindingId)) {
        await loadFindingDetail(activeFindingId);
      }
      onFindingsUpdated?.();
      onRetestStarted?.(res.run.id);
    } catch (e) {
      const msg = (e as Error).message;
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setRetesting(false);
    }
  };

  const handleSaveTriage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeFindingId || triageSaving) return;
    setTriageSaving(true);
    setLocalError(null);
    try {
      await apiFetch(`/api/v1/findings/${activeFindingId}/triage`, {
        method: 'PATCH',
        body: JSON.stringify({ lifecycle: triageLifecycle, comment: triageComment }),
      });
      setTriageComment('');
      await Promise.all([loadFindingDetail(activeFindingId), fetchFindings()]);
      onFindingsUpdated?.();
    } catch (e) {
      const msg = (e as Error).message;
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setTriageSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Filter & Bulk Action Bar */}
      <section className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
            <h2 className="text-base font-semibold text-[var(--qa-text,#ecf1f8)]">
              Findings & Retests ({filteredItems.length})
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchFindings()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text,#ecf1f8)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              disabled={selectedIds.length === 0 || retesting}
              onClick={() => void triggerRetest(selectedIds)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--qa-primary,#55dac2)] px-3 py-1.5 text-xs font-semibold text-[var(--qa-primary-ink,#0b221f)] disabled:opacity-40"
            >
              <Play className="h-3.5 w-3.5" />
              {retesting ? 'Starting Retest...' : `Retest Selected (${selectedIds.length})`}
            </button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--qa-subtle,#8192a8)]" />
            <input
              type="search"
              aria-label="Search Findings"
              placeholder="Search title, rule, URL..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] py-1.5 pl-8 pr-3 text-xs text-[var(--qa-text,#ecf1f8)]"
            />
          </div>

          <select
            aria-label="Filter by Project"
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-2.5 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
          >
            <option value="">All Projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Run"
            value={runFilter}
            onChange={(e) => setRunFilter(e.target.value)}
            className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-2.5 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
          >
            <option value="">All Runs</option>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.project_name ? `${r.project_name} · ` : ''}
                {r.id.slice(0, 8)}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Severity"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-2.5 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
          >
            <option value="">All Severities</option>
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <div className="flex gap-2">
            <select
              aria-label="Filter by Category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-1/2 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-2 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
            >
              <option value="">Category</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by Lifecycle"
              value={lifecycleFilter}
              onChange={(e) => setLifecycleFilter(e.target.value)}
              className="w-1/2 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-2 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
            >
              <option value="">Lifecycle</option>
              {LIFECYCLES.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {localError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-[var(--qa-danger,#fb828c)]/50 bg-[var(--qa-danger,#fb828c)]/10 px-4 py-3 text-xs text-[var(--qa-danger,#fb828c)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{localError}</span>
        </div>
      )}

      {/* Findings Table + Detail Drawer */}
      <div className={`grid grid-cols-1 gap-4 ${activeFindingId ? 'lg:grid-cols-12' : ''}`}>
        <div className={activeFindingId ? 'lg:col-span-7' : ''}>
          <div className="qa-panel overflow-x-auto rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)]">
            {filteredItems.length === 0 ? (
              <div className="p-8 text-center text-xs text-[var(--qa-muted,#a0b0c5)]">
                No findings match the current filters.
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--qa-surface-2,#192437)] text-[var(--qa-muted,#a0b0c5)]">
                  <tr>
                    <th className="px-3 py-2.5">
                      <button
                        type="button"
                        aria-label="Select all filtered findings"
                        onClick={toggleSelectAllFiltered}
                        className="inline-flex items-center gap-1 hover:text-[var(--qa-text,#ecf1f8)]"
                      >
                        <CheckSquare className="h-3.5 w-3.5" />
                      </button>
                    </th>
                    <th className="px-3 py-2.5">Finding</th>
                    <th className="px-3 py-2.5">Severity</th>
                    <th className="px-3 py-2.5">Category</th>
                    <th className="px-3 py-2.5">Lifecycle</th>
                    <th className="px-3 py-2.5">Count</th>
                    <th className="px-3 py-2.5">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--qa-border,#2b394d)]">
                  {filteredItems.map((f) => {
                    const checked = selectedIds.includes(f.id);
                    const isSelected = activeFindingId === f.id;
                    return (
                      <tr
                        key={f.id}
                        className={`transition ${
                          isSelected ? 'bg-[var(--qa-surface-2,#192437)]' : 'hover:bg-[var(--qa-surface-2,#192437)]/50'
                        }`}
                      >
                        <td className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            aria-label={`Select finding ${f.title}`}
                            checked={checked}
                            onChange={() => toggleSelect(f.id)}
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <button
                            type="button"
                            onClick={() => setActiveFindingId(f.id)}
                            className="text-left hover:underline"
                          >
                            <div className="font-semibold text-[var(--qa-text,#ecf1f8)]">{f.title}</div>
                            <div className="font-mono text-[10px] text-[var(--qa-subtle,#8192a8)]">
                              {f.rule_id} {f.project_name ? `· ${f.project_name}` : ''}
                            </div>
                          </button>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className={`rounded border px-2 py-0.5 text-[11px] font-medium uppercase ${severityBadgeClass(f.severity)}`}>
                            {f.severity}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-[var(--qa-muted,#a0b0c5)]">{f.category}</td>
                        <td className="px-3 py-2.5">
                          <span className="rounded border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-2 py-0.5 text-[11px] text-[var(--qa-text,#ecf1f8)]">
                            {f.lifecycle}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 tabular-nums text-[var(--qa-muted,#a0b0c5)]">
                          {f.reproduction_count}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setActiveFindingId(f.id)}
                              className="rounded border border-[var(--qa-border,#2b394d)] px-2 py-1 text-[11px] text-[var(--qa-text,#ecf1f8)] hover:border-[var(--qa-primary,#55dac2)]"
                            >
                              Details
                            </button>
                            <button
                              type="button"
                              disabled={retesting}
                              onClick={() => void triggerRetest([f.id])}
                              className="rounded border border-[var(--qa-primary,#55dac2)]/40 px-2 py-1 text-[11px] text-[var(--qa-primary,#55dac2)] hover:bg-[var(--qa-primary,#55dac2)]/10"
                            >
                              Retest
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* Finding Detail & Triage Drawer */}
        {activeFindingId && (
          <aside className="qa-panel space-y-4 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5 lg:col-span-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">
                  {detail?.finding.title ?? 'Loading finding...'}
                </h3>
                <div className="font-mono text-[11px] text-[var(--qa-subtle,#8192a8)]">{activeFindingId}</div>
              </div>
              <button
                type="button"
                aria-label="Close finding details"
                onClick={() => setActiveFindingId(null)}
                className="rounded-lg border border-[var(--qa-border,#2b394d)] p-1 text-[var(--qa-muted,#a0b0c5)] hover:text-[var(--qa-text,#ecf1f8)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {detailLoading && !detail ? (
              <div className="h-32 animate-pulse rounded-lg bg-[var(--qa-surface-2,#192437)]" />
            ) : detail ? (
              <div className="space-y-4 text-xs">
                <div className="flex flex-wrap gap-2">
                  <span className={`rounded border px-2 py-0.5 uppercase ${severityBadgeClass(detail.finding.severity)}`}>
                    {detail.finding.severity}
                  </span>
                  <span className="rounded border border-[var(--qa-border,#2b394d)] px-2 py-0.5 text-[var(--qa-muted,#a0b0c5)]">
                    Confidence: {detail.finding.confidence}
                  </span>
                  <span className="rounded border border-[var(--qa-border,#2b394d)] px-2 py-0.5 text-[var(--qa-muted,#a0b0c5)]">
                    Occurrences: {detail.finding.reproduction_count}
                  </span>
                </div>

                <div>
                  <div className="font-semibold text-[var(--qa-muted,#a0b0c5)]">Description</div>
                  <p className="mt-1 text-[var(--qa-text,#ecf1f8)]">{detail.finding.description}</p>
                </div>

                <div>
                  <div className="font-semibold text-[var(--qa-muted,#a0b0c5)]">Remediation</div>
                  <p className="mt-1 text-[var(--qa-text,#ecf1f8)]">{detail.finding.remediation}</p>
                </div>

                <div>
                  <div className="font-semibold text-[var(--qa-muted,#a0b0c5)]">
                    Affected URLs ({detail.finding.affected_urls?.length ?? 0})
                  </div>
                  <ul className="mt-1 max-h-28 space-y-1 overflow-y-auto rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] p-2 font-mono text-[11px] text-[var(--qa-text,#ecf1f8)]">
                    {(detail.finding.affected_urls ?? []).map((u) => (
                      <li key={u} className="truncate">
                        {u}
                      </li>
                    ))}
                  </ul>
                </div>

                <section aria-label="Recent occurrences" className="space-y-2">
                  <h3 className="font-semibold">Recent occurrences</h3>
                  {detail.occurrences.length === 0 && <p>No retained occurrences.</p>}
                  {detail.occurrences.map((occurrence) => (
                    <details key={occurrence.id} className="rounded border border-[var(--qa-border)] p-2">
                      <summary className="cursor-pointer break-all">
                        {occurrence.page_url} · {occurrence.profile_name ?? occurrence.profile_id ?? 'Page-level'}
                      </summary>
                      <div className="mt-2 space-y-1 break-words">
                        {occurrence.engine_id && <p>Engine {occurrence.engine_id}</p>}
                        {occurrence.selector && <p>Selector <code>{occurrence.selector}</code></p>}
                        {occurrence.expected && <p><strong>Expected</strong> {occurrence.expected}</p>}
                        {occurrence.actual && <p><strong>Observed</strong> {occurrence.actual}</p>}
                        {occurrence.limitations && <p>{occurrence.limitations}</p>}
                        {!!occurrence.reproducible_steps?.length && <ol className="list-decimal pl-5">{occurrence.reproducible_steps.map((step, index) => <li key={index}>{step}</li>)}</ol>}
                        {occurrence.run_id && <a className="block text-[var(--qa-primary)] underline" href={auditReportHref(occurrence.run_id)}>Open source run</a>}
                        {occurrence.run_id && occurrence.evidence_ids?.map((id) => (
                          <a key={id} className="block text-[var(--qa-primary)] underline" href={auditReportHref(occurrence.run_id!, id)}>Open evidence {id.slice(0, 8)}</a>
                        ))}
                      </div>
                    </details>
                  ))}
                </section>

                {/* Lifecycle Triage Form */}
                <form onSubmit={handleSaveTriage} className="space-y-2 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
                  <div className="font-semibold text-[var(--qa-text,#ecf1f8)]">Lifecycle Triage</div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <select
                      aria-label="Triage Lifecycle"
                      value={triageLifecycle}
                      onChange={(e) => setTriageLifecycle(e.target.value)}
                      className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-2.5 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
                    >
                      {LIFECYCLES.map((l) => (
                        <option key={l} value={l}>
                          {l}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      aria-label="Triage Comment"
                      placeholder="Triage note / rationale..."
                      value={triageComment}
                      onChange={(e) => setTriageComment(e.target.value)}
                      className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-2.5 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="submit"
                      disabled={triageSaving}
                      className="rounded-lg bg-[var(--qa-primary,#55dac2)] px-3 py-1.5 text-xs font-semibold text-[var(--qa-primary-ink,#0b221f)] disabled:opacity-50"
                    >
                      {triageSaving ? 'Saving...' : 'Update Lifecycle'}
                    </button>
                    <button
                      type="button"
                      disabled={retesting}
                      onClick={() => void triggerRetest([detail.finding.id])}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text,#ecf1f8)]"
                    >
                      <Play className="h-3 w-3 text-[var(--qa-primary,#55dac2)]" />
                      Run Targeted Retest
                    </button>
                  </div>
                </form>

                {/* Retest & Lifecycle History */}
                {detail.retests.length > 0 && (
                  <div>
                    <div className="font-semibold text-[var(--qa-muted,#a0b0c5)]">Retest History</div>
                    <ul className="mt-1 space-y-1 text-[11px] text-[var(--qa-muted,#a0b0c5)]">
                      {detail.retests.map((rt) => (
                        <li key={rt.id} className="flex justify-between rounded border border-[var(--qa-border,#2b394d)] px-2 py-1">
                          <a className="text-[var(--qa-primary)] underline" href={auditReportHref(rt.run_id)}>Retest {rt.run_id.slice(0, 8)}</a>
                          <span className="font-semibold text-[var(--qa-text,#ecf1f8)]">{rt.outcome}{rt.created_at ? ` · ${new Date(rt.created_at).toLocaleString()}` : ''}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {detail.history.length > 0 && (
                  <div>
                    <div className="font-semibold text-[var(--qa-muted,#a0b0c5)]">Audit History</div>
                    <ul className="mt-1 space-y-1 text-[11px] text-[var(--qa-muted,#a0b0c5)]">
                      {detail.history.slice(0, 5).map((h) => (
                        <li key={h.id} className="rounded border border-[var(--qa-border,#2b394d)] px-2 py-1">
                          {h.from_state} → <strong className="text-[var(--qa-text,#ecf1f8)]">{h.to_state}</strong>
                          {h.comment ? ` — ${h.comment}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : null}
          </aside>
        )}
      </div>
    </div>
  );
}

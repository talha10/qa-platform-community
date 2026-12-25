'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import { fetchFindingsList } from '@/lib/findings';
import { auditReportHref } from '@/lib/report-link';

export interface TriageFinding {
  id: string;
  org_id?: string;
  last_seen_run_id?: string | null;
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
    finding_id?: string;
    org_id?: string;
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
  workspace: string;
  findings: TriageFinding[];
  findingsLoading?: boolean;
  findingsError?: string | null;
  projects?: Array<{ id: string; name: string }>;
  runs?: Array<{ id: string; project_name?: string; created_at?: string; ended_at?: string | null }>;
  initialSelectedFindingId?: string | null;
  onRetestStarted: (runId: string) => void;
  onFindingsUpdated: () => void;
  onBackgroundChange: () => void;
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

// Tie results to the exact request, even if a user switches away and back to the same ID.
function useTriageRead<T>(read: ((signal: AbortSignal) => Promise<T>) | null, revision?: string | null) {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ read, attempt, revision }), [read, attempt, revision]);
  const [result, setResult] = useState<{ request: typeof request; data?: T; error?: string } | null>(null);

  useEffect(() => {
    if (!request.read) return;
    const controller = new AbortController();
    const { signal } = controller;
    void request.read(signal).then(
      (data) => { if (!signal.aborted) setResult({ request, data }); },
      (err: unknown) => {
        if (!signal.aborted) setResult({ request, error: (err instanceof Error && err.message) || 'Request failed.' });
      },
    );
    return () => controller.abort();
  }, [request]);

  const current = result?.request === request ? result : null;
  return {
    data: current?.data,
    error: current?.error,
    loading: !!read && !current,
    retry: () => setAttempt((value) => value + 1),
  };
}

export function FindingsTriageView({
  workspace,
  findings,
  findingsLoading = false,
  findingsError,
  projects = [],
  runs = [],
  initialSelectedFindingId = null,
  onRetestStarted,
  onFindingsUpdated,
  onBackgroundChange,
}: FindingsTriageViewProps) {
  // Filters
  const [projectFilter, setProjectFilter] = useState('');
  const [environmentFilter, setEnvironmentFilter] = useState('');
  const [runFilter, setRunFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [lifecycleFilter, setLifecycleFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Selection & Bulk Retest
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [retesting, setRetesting] = useState(false);

  // Detail Drawer
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);
  const [triageLifecycle, setTriageLifecycle] = useState('');
  const [triageComment, setTriageComment] = useState('');
  const [triageSaving, setTriageSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [savedFinding, setSavedFinding] = useState<TriageFinding | null>(null);
  // Leaving this tab cannot roll back a write. Let it settle before refreshing its workspace.
  const mutation = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const selectFinding = useCallback((id: string | null) => {
    setActiveFindingId(id);
    setTriageLifecycle('');
    setTriageComment('');
    setLocalError(null);
  }, []);

  useEffect(() => {
    if (initialSelectedFindingId) selectFinding(initialSelectedFindingId);
  }, [initialSelectedFindingId, selectFinding]);

  // Run membership is based on occurrences, not the finding's last-seen run.
  const readRun = useCallback((signal: AbortSignal) =>
    fetchFindingsList<TriageFinding>(new URLSearchParams({ runId: runFilter }), signal, workspace),
  [runFilter, workspace]);
  // Re-read membership once when an in-progress filtered run finishes.
  const filteredRun = runs.find((entry) => entry.id === runFilter);
  const run = useTriageRead(runFilter ? readRun : null, filteredRun?.ended_at);
  const loading = runFilter ? run.loading : findingsLoading;
  const listError = runFilter ? run.error : findingsError;
  const refresh = runFilter ? run.retry : onFindingsUpdated;

  const items = useMemo(() => {
    const shared = new Map(findings.map((finding) => [finding.id, finding]));
    const members = runFilter ? run.data ?? [] : findings;
    return members.map((finding) => {
      // Keep the run membership, but use a newer shared lifecycle after a retest.
      const latest = shared.get(finding.id);
      const row = latest?.updated_at && latest.updated_at > (finding.updated_at ?? '') ? latest : finding;
      if (savedFinding?.id === row.id && savedFinding.updated_at &&
          savedFinding.updated_at > (row.updated_at ?? '')) return { ...row, ...savedFinding };
      return row;
    });
  }, [findings, runFilter, run.data, savedFinding]);

  const environments = useMemo(() => {
    const options = new Map<string, string>();
    for (const finding of findings) {
      if (!finding.environment_id || (projectFilter && finding.project_id !== projectFilter)) continue;
      options.set(finding.environment_id, finding.environment_name ?? 'Environment');
    }
    return [...options];
  }, [findings, projectFilter]);

  const changeScope = () => {
    setSelectedIds([]);
    selectFinding(null);
  };

  const active = items.find((f) => f.id === activeFindingId);
  const revision = active?.updated_at;
  const readDetail = useCallback(async (signal: AbortSignal) => {
    const response = await apiFetch<FindingDetailResponse>(`/api/v1/findings/${activeFindingId}`, { signal });
    const { finding, occurrences } = response;
    const orgId = workspace.split(':')[0];
    if (finding.id !== activeFindingId || finding.org_id !== orgId ||
        occurrences.some((o) => o.finding_id !== finding.id || o.org_id !== orgId)) {
      throw new Error('Finding identity does not match the active workspace.');
    }
    if (revision && finding.updated_at && finding.updated_at < revision) {
      throw new Error('A newer finding revision is available.');
    }
    return response;
  }, [activeFindingId, workspace, revision]);
  const waitingForList = !active && loading;
  const detailRequest = useTriageRead(activeFindingId && !waitingForList ? readDetail : null);
  const detail = detailRequest.data;
  const detailLoading = waitingForList || detailRequest.loading;

  const filteredItems = useMemo(() => {
    return items.filter((f) => {
      if (projectFilter && f.project_id !== projectFilter) return false;
      if (environmentFilter && f.environment_id !== environmentFilter) return false;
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
  }, [items, projectFilter, environmentFilter, severityFilter, categoryFilter, lifecycleFilter, searchQuery]);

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

  const visibleSelection = filteredItems.filter((finding) => selectedIds.includes(finding.id)).map((f) => f.id);
  const mutating = retesting || triageSaving;
  const triggerRetest = async (ids: string[]) => {
    if (!ids.length || mutation.current) return;
    mutation.current = true;
    setRetesting(true);
    setLocalError(null);
    try {
      const res = await apiFetch<{ run: { id: string } }>('/api/v1/findings/retest', {
        method: 'POST',
        body: JSON.stringify({ findingIds: ids }),
      });
      if (!mounted.current) return onBackgroundChange();
      setSelectedIds([]);
      // The parent follows this run and refreshes the workspace on completion.
      onRetestStarted(res.run.id);
    } catch (e) {
      if (mounted.current) setLocalError((e as Error).message);
      else onBackgroundChange();
    } finally {
      mutation.current = false;
      if (mounted.current) setRetesting(false);
    }
  };

  const handleSaveTriage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || mutation.current) return;
    mutation.current = true;
    setTriageSaving(true);
    setLocalError(null);
    try {
      const { finding } = await apiFetch<{ finding: TriageFinding }>(`/api/v1/findings/${detail.finding.id}/triage`, {
        method: 'PATCH',
        body: JSON.stringify({ lifecycle: triageLifecycle || detail.finding.lifecycle, comment: triageComment }),
      });
      if (!mounted.current) return onBackgroundChange();
      if (finding.id !== detail.finding.id || finding.org_id !== workspace.split(':')[0]) {
        throw new Error('Updated finding does not match the active workspace.');
      }
      setSavedFinding(finding);
      setTriageLifecycle('');
      setTriageComment('');
      // A new revision also refreshes the open drawer and its history.
      onFindingsUpdated();
    } catch (e) {
      if (mounted.current) setLocalError((e as Error).message);
      else onBackgroundChange();
    } finally {
      mutation.current = false;
      if (mounted.current) setTriageSaving(false);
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
              Findings & Retests{!loading && !listError && ` (${filteredItems.length})`}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={refresh}
              disabled={loading || mutating}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text,#ecf1f8)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              disabled={visibleSelection.length === 0 || mutating || loading || !!listError}
              onClick={() => void triggerRetest(visibleSelection)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--qa-primary,#55dac2)] px-3 py-1.5 text-xs font-semibold text-[var(--qa-primary-ink,#0b221f)] disabled:opacity-40"
            >
              <Play className="h-3.5 w-3.5" />
              {retesting ? 'Starting Retest...' : `Retest Selected (${visibleSelection.length})`}
            </button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-7">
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
            onChange={(e) => {
              changeScope();
              setProjectFilter(e.target.value);
              setEnvironmentFilter('');
            }}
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
            aria-label="Filter by Environment"
            value={environmentFilter}
            onChange={(e) => { changeScope(); setEnvironmentFilter(e.target.value); }}
            className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-2.5 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
          >
            <option value="">All Environments</option>
            {environments.map(([id, name]) => (
              <option key={id} value={id}>{name} · {id.slice(0, 8)}</option>
            ))}
          </select>

          <select
            aria-label="Filter by Run"
            value={runFilter}
            onChange={(e) => { changeScope(); setRunFilter(e.target.value); }}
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
            {loading ? (
              <p role="status" className="p-5 text-sm">Loading findings…</p>
            ) : listError ? (
              <div role="alert" className="space-y-2 p-5 text-sm">
                <p>Could not load findings. {listError}</p>
                <button type="button" className="qa-btn-secondary" onClick={refresh}>Retry findings</button>
              </div>
            ) : filteredItems.length === 0 ? (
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
                        data-finding-id={f.id}
                        data-project-id={f.project_id}
                        data-environment-id={f.environment_id}
                        data-run-id={f.last_seen_run_id}
                        data-rule-id={f.rule_id}
                        data-lifecycle={f.lifecycle}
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
                            onClick={() => selectFinding(f.id)}
                            className="text-left hover:underline"
                          >
                            <div className="font-semibold text-[var(--qa-text,#ecf1f8)]">{f.title}</div>
                            <div className="font-mono text-[10px] text-[var(--qa-subtle,#8192a8)]">
                              <span>{f.rule_id}</span> {f.project_name ? `· ${f.project_name}` : ''}
                              {f.environment_name && ` · ${f.environment_name}`}
                            </div>
                            <div className="mt-1 break-all font-mono text-[11px]">
                              {f.affected_urls?.[0]}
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
                              onClick={() => selectFinding(f.id)}
                              className="rounded border border-[var(--qa-border,#2b394d)] px-2 py-1 text-[11px] text-[var(--qa-text,#ecf1f8)] hover:border-[var(--qa-primary,#55dac2)]"
                            >
                              Details
                            </button>
                            <button
                              type="button"
                              disabled={mutating}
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
          <aside
            role="region"
            aria-label="Finding details"
            data-finding-id={detail?.finding.id}
            data-project-id={detail?.finding.project_id}
            data-environment-id={detail?.finding.environment_id}
            data-run-id={detail?.finding.last_seen_run_id}
            data-rule-id={detail?.finding.rule_id}
            data-lifecycle={detail?.finding.lifecycle}
            className="qa-panel space-y-4 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5 lg:col-span-5"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">
                  {detail?.finding.title ?? 'Finding details'}
                </h3>
                <div className="font-mono text-[11px] text-[var(--qa-subtle,#8192a8)]">{activeFindingId}</div>
              </div>
              <button
                type="button"
                aria-label="Close finding details"
                onClick={() => selectFinding(null)}
                className="rounded-lg border border-[var(--qa-border,#2b394d)] p-1 text-[var(--qa-muted,#a0b0c5)] hover:text-[var(--qa-text,#ecf1f8)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {detailLoading ? (
              <p role="status" className="text-sm">Loading finding…</p>
            ) : detailRequest.error ? (
              <div role="alert" className="space-y-2 text-sm">
                <p>Could not load finding details. {detailRequest.error}</p>
                <button type="button" className="qa-btn-secondary" onClick={detailRequest.retry}>Retry details</button>
              </div>
            ) : detail ? (
              <div className="space-y-4 text-xs">
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 break-all">
                  <dt>Rule</dt><dd className="font-mono">{detail.finding.rule_id}</dd>
                  <dt>Project</dt><dd className="font-mono">{detail.finding.project_id}</dd>
                  <dt>Environment</dt><dd className="font-mono">{detail.finding.environment_id}</dd>
                  <dt>Last seen in</dt><dd className="font-mono">{detail.finding.last_seen_run_id ?? 'Unavailable'}</dd>
                  <dt>Lifecycle</dt><dd>{detail.finding.lifecycle}</dd>
                </dl>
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
                  <ul aria-label="Affected URLs" className="mt-1 max-h-28 space-y-1 overflow-y-auto rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] p-2 font-mono text-[11px] text-[var(--qa-text,#ecf1f8)]">
                    {(detail.finding.affected_urls ?? []).map((u) => (
                      <li key={u} className="break-all">
                        {u}
                      </li>
                    ))}
                  </ul>
                </div>

                <section aria-label="Recent occurrences" className="space-y-2">
                  <h3 className="font-semibold">Recent occurrences</h3>
                  {detail.occurrences.length === 0 && <p>No retained occurrences.</p>}
                  {detail.occurrences.map((occurrence) => (
                    <details key={occurrence.id} data-occurrence-id={occurrence.id} data-run-id={occurrence.run_id}
                      className="rounded border border-[var(--qa-border)] p-2">
                      <summary className="cursor-pointer break-all">
                        <span>{occurrence.page_url}</span> · {occurrence.profile_name ?? occurrence.profile_id ?? 'Page-level'}
                      </summary>
                      <div className="mt-2 space-y-1 break-words">
                        <p>Occurrence <code>{occurrence.id}</code></p>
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
                      value={triageLifecycle || detail.finding.lifecycle}
                      disabled={mutating}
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
                      disabled={mutating}
                      onChange={(e) => setTriageComment(e.target.value)}
                      className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-2.5 py-1.5 text-xs text-[var(--qa-text,#ecf1f8)]"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="submit"
                      disabled={mutating}
                      className="rounded-lg bg-[var(--qa-primary,#55dac2)] px-3 py-1.5 text-xs font-semibold text-[var(--qa-primary-ink,#0b221f)] disabled:opacity-50"
                    >
                      {triageSaving ? 'Saving...' : 'Update Lifecycle'}
                    </button>
                    <button
                      type="button"
                      disabled={mutating}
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

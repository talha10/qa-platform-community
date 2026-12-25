'use client';

import { useDeferredValue, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

interface HistoryRun {
  id: string;
  project_name: string;
  environment_name: string;
  target_url: string;
  status: string;
  scope_mode: string;
  is_retest: boolean;
  created_at: string;
}

const PAGE_SIZE = 10;
const STATUSES = ['queued', 'discovering', 'running', 'verifying', 'completed', 'partial', 'failed', 'cancelled'];

export function RunHistory({ selectedRunId, onSelect, projects, engines, revision }: {
  selectedRunId: string | null;
  onSelect: (id: string) => void;
  projects: Array<{ id: string; name: string }>;
  engines: Array<{ id: string; name: string }>;
  revision: unknown;
}) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [project, setProject] = useState('');
  const [engine, setEngine] = useState('');
  const [since, setSince] = useState('');
  const [order, setOrder] = useState('newest');
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<{ runs: HistoryRun[]; hasMore: boolean } | null>(null);
  const [error, setError] = useState('');
  const deferredQuery = useDeferredValue(query);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ query: deferredQuery, limit: String(PAGE_SIZE), offset: String(offset), order });
    if (status) params.set('status', status);
    if (project) params.set('projectId', project);
    if (engine) params.set('engine', engine);
    if (since) params.set('since', new Date(`${since}T00:00:00`).toISOString());
    setResult(null);
    setError('');
    void apiFetch<{ runs: HistoryRun[]; hasMore: boolean }>(`/api/v1/runs?${params}`, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setResult(data); })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Run history unavailable.');
      });
    return () => controller.abort();
  }, [deferredQuery, status, project, engine, since, order, offset, revision]);

  const resetPage = (set: (value: string) => void) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    set(event.target.value);
    setOffset(0);
  };

  return <section className="qa-panel min-w-0 space-y-3 p-4" aria-label="Run history" data-no-print="true">
    <h2 className="text-base font-semibold">Run history</h2>
    <label className="block text-xs">Search runs
      <input className="qa-input mt-1 w-full" value={query} onChange={resetPage(setQuery)} maxLength={200} placeholder="Project, URL, or run ID" />
    </label>
    <details className="text-xs">
      <summary className="cursor-pointer font-medium">Filters and sort</summary>
      <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
        <label>Project <select className="qa-input w-full" value={project} onChange={resetPage(setProject)}>
          <option value="">All projects</option>
          {projects.map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}
        </select></label>
        <label>Status <select className="qa-input w-full" value={status} onChange={resetPage(setStatus)}>
          <option value="">All statuses</option>
          {STATUSES.map((value) => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label>Engine <select className="qa-input w-full" value={engine} onChange={resetPage(setEngine)}>
          <option value="">All engines</option>
          {engines.map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}
        </select></label>
        <label>Created on or after <input className="qa-input w-full" type="date" value={since} onChange={resetPage(setSince)} /></label>
        <label>Order <select className="qa-input w-full" value={order} onChange={resetPage(setOrder)}>
          <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
        </select></label>
      </div>
    </details>
    {error ? <p role="alert" className="text-sm">{error}</p> : !result ? <p role="status" className="text-sm">Loading run history…</p> : (
      <>
        {result.runs.length === 0 && <p role="status" className="text-sm">No runs match these filters.</p>}
        <ul className="space-y-2">
          {result.runs.map((run) => <li key={run.id}>
            <button type="button" aria-current={run.id === selectedRunId ? 'true' : undefined} onClick={() => onSelect(run.id)}
              className={`w-full space-y-1 rounded-lg border bg-[var(--qa-surface)] p-3 text-left text-xs ${run.id === selectedRunId ? 'border-[var(--qa-primary)]' : 'border-[var(--qa-border)]'}`}>
              <span className="flex flex-wrap justify-between gap-1 font-medium"><span>{run.project_name}</span><span className="qa-badge">{run.status}</span></span>
              <span className="block break-all text-[var(--qa-muted)]">{run.target_url}</span>
              <span className="block text-[var(--qa-muted)]">{run.environment_name} · {run.scope_mode}{run.is_retest ? ' · Retest' : ''}</span>
              <span className="block text-[var(--qa-muted)]"><time dateTime={run.created_at}>{new Date(run.created_at).toLocaleString()}</time> · {run.id.slice(0, 8)}</span>
            </button>
          </li>)}
        </ul>
        {(offset > 0 || result.hasMore) && <div className="flex items-center justify-between gap-2 text-xs">
          <button type="button" className="qa-btn-secondary" disabled={offset === 0} onClick={() => setOffset(offset - PAGE_SIZE)}>Previous</button>
          <span>Page {offset / PAGE_SIZE + 1}</span>
          <button type="button" className="qa-btn-secondary" disabled={!result.hasMore} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</button>
        </div>}
      </>
    )}
  </section>;
}

'use client';

import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  Gauge,
  Globe,
  Lock,
  Play,
  RefreshCw,
  Shield,
  ShieldAlert,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import { API_BASE, apiFetch } from '@/lib/api';
import { ApiRequestEditor } from './ApiRequestEditor';

/* ============================================================================
 * Shared Helpers
 * ========================================================================== */

function StatusBadge({
  tone,
  label,
  icon,
}: {
  tone: 'emerald' | 'sky' | 'amber' | 'rose' | 'slate';
  label: string;
  icon?: React.ReactNode;
}) {
  const palette: Record<typeof tone, string> = {
    emerald: 'border-emerald-800/70 bg-emerald-950/80 text-emerald-300',
    sky: 'border-sky-800/70 bg-sky-950/80 text-sky-300',
    amber: 'border-amber-800/70 bg-amber-950/80 text-amber-300',
    rose: 'border-rose-800/70 bg-rose-950/80 text-rose-300',
    slate: 'border-slate-700 bg-slate-800/90 text-slate-300',
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${palette[tone]}`}>
      {icon}
      <span>{label}</span>
    </span>
  );
}

function ErrorNotice({ message, onDismiss }: { message: string | null; onDismiss?: () => void }) {
  if (!message) return null;
  return (
    <div className="flex items-start justify-between gap-2 rounded-lg border border-rose-800 bg-rose-950/60 p-3 text-xs text-rose-200">
      <div className="flex items-start gap-2">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
        <span>{message}</span>
      </div>
      {onDismiss && (
        <button type="button" onClick={onDismiss} className="text-rose-300 hover:text-white">
          Dismiss
        </button>
      )}
    </div>
  );
}

/* ============================================================================
 * 1. ApiAndDbView (OpenAPI/Postman + Read-Only DB Connections & SQL Checks)
 * ========================================================================== */

export interface DbChecksDataset {
  connections: Array<Record<string, unknown>>;
  checks: Array<Record<string, unknown>>;
  executions: Array<Record<string, unknown>>;
}

export interface ApiAndDbViewProps {
  projectId: string;
  environmentId: string;
  collections: Array<Record<string, unknown>>;
  dbChecksData: DbChecksDataset;
  onRefresh: () => Promise<void>;
  onNotify?: (msg: string) => void;
  initialSection?: 'api' | 'db';
}

export function ApiAndDbView({
  projectId,
  environmentId,
  collections,
  dbChecksData,
  onRefresh,
  onNotify,
  initialSection = 'api',
}: ApiAndDbViewProps) {
  const [section, setSection] = useState<'api' | 'db'>(initialSection);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // API import & execution state
  const [apiSpecName, setApiSpecName] = useState('');
  const [apiSpecFormat, setApiSpecFormat] = useState<'openapi' | 'postman'>('openapi');
  const [apiSpecText, setApiSpecText] = useState('');
  const [selectedColId, setSelectedColId] = useState('');
  const [colRequests, setColRequests] = useState<Array<Record<string, unknown>>>([]);
  const [lastApiExec, setLastApiExec] = useState<Record<string, unknown> | null>(null);
  const [editingRequest, setEditingRequest] = useState<Record<string, unknown> | null>();
  const [requestHistory, setRequestHistory] = useState<{ request: Record<string, unknown>; executions: Array<Record<string, unknown>> } | null>(null);

  // RO DB Connection state
  const [connName, setConnName] = useState('');
  const [connDsn, setConnDsn] = useState('');
  const [checkConnId, setCheckConnId] = useState('');
  const [checkName, setCheckName] = useState('');
  const [checkSql, setCheckSql] = useState('SELECT 1 AS ok');
  const [assertionMode, setAssertionMode] = useState<'exactRows' | 'minRows' | 'maxRows'>('minRows');
  const [assertionCount, setAssertionCount] = useState('1');
  const [healthTestResult, setHealthTestResult] = useState<Record<string, unknown> | null>(null);

  const activeConnId = checkConnId || (dbChecksData.connections[0] ? String(dbChecksData.connections[0].id) : '');

  const handleTestConnectionHealth = async (connectionId: string, connectionName: string) => {
    setErr(null);
    setBusy(`health-${connectionId}`);
    try {
      const existingHealth = dbChecksData.checks.find(
        (c) => String(c.connection_id) === connectionId && String(c.sql_query).trim().toLowerCase() === 'select 1 as ok',
      );
      let checkId = existingHealth ? String(existingHealth.id) : '';
      if (!checkId) {
        const created = await apiFetch<{ check: Record<string, unknown> }>('/api/v1/db-checks', {
          method: 'POST',
          body: JSON.stringify({
            connectionId,
            name: `Health Check (${connectionName})`,
            sqlQuery: 'SELECT 1 AS ok',
            expectedAssertion: { exactRows: 1 },
          }),
        });
        checkId = String(created.check.id);
      }
      const res = await apiFetch<{ execution: Record<string, unknown> }>(`/api/v1/db-checks/${checkId}/run`, {
        method: 'POST',
      });
      setHealthTestResult({ ...res.execution, connectionName });
      await onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Database health test failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4">
        <div>
          <h2 className="text-sm font-semibold text-white">API Collections &amp; Read-Only Database Checks</h2>
          <p className="text-xs text-slate-400">
            Import OpenAPI/Postman specs, execute scoped requests, and run validated single-statement read-only SQL checks.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setSection('api')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              section === 'api' ? 'bg-sky-600 text-white' : 'border border-slate-700 bg-slate-950 text-slate-300'
            }`}
          >
            <Globe className="h-3.5 w-3.5" />
            API Testing ({collections.length})
          </button>
          <button
            type="button"
            onClick={() => setSection('db')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              section === 'db' ? 'bg-sky-600 text-white' : 'border border-slate-700 bg-slate-950 text-slate-300'
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            Read-Only DB ({dbChecksData.connections.length})
          </button>
        </div>
      </div>

      <ErrorNotice message={err} onDismiss={() => setErr(null)} />

      {section === 'api' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
            <h3 className="text-sm font-semibold text-white">API Specs &amp; Collections ({collections.length})</h3>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <input
                aria-label="Collection name"
                value={apiSpecName}
                onChange={(e) => setApiSpecName(e.target.value)}
                placeholder="Collection name"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <select
                aria-label="API specification format"
                value={apiSpecFormat}
                onChange={(e) => setApiSpecFormat(e.target.value as 'openapi' | 'postman')}
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              >
                <option value="openapi">OpenAPI 3.x</option>
                <option value="postman">Postman v2.1</option>
              </select>
            </div>
            <textarea
              aria-label="API specification"
              rows={4}
              value={apiSpecText}
              onChange={(e) => setApiSpecText(e.target.value)}
              className="w-full rounded border border-slate-700 bg-slate-950 p-2 text-xs font-mono text-white"
            />
            <button
              type="button"
              disabled={!projectId || !environmentId || apiSpecName.trim().length < 2 || !apiSpecText.trim() || busy === 'import-spec'}
              onClick={async () => {
                if (!projectId || !environmentId) {
                  setErr('Select a project and environment before importing an API spec.');
                  return;
                }
                setErr(null);
                setBusy('import-spec');
                try {
                  await apiFetch('/api/v1/api-specs/import', {
                    method: 'POST',
                    body: JSON.stringify({
                      projectId,
                      environmentId,
                      name: apiSpecName.trim(),
                      specFormat: apiSpecFormat,
                      rawText: apiSpecText,
                    }),
                  });
                  await onRefresh();
                } catch (e) {
                  setErr(e instanceof Error ? e.message : 'Spec import failed');
                } finally {
                  setBusy(null);
                }
              }}
              className="rounded bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {busy === 'import-spec' ? 'Importing…' : 'Import Spec'}
            </button>
            <div className="space-y-2 pt-2">
              {collections.length === 0 ? (
                <div className="rounded border border-slate-800 bg-slate-950 p-3 text-xs text-slate-400">
                  No API collections imported yet.
                </div>
              ) : (
                collections.map((col) => {
                  const id = String(col.id);
                  const active = selectedColId === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={async () => {
                        setErr(null);
                        setSelectedColId(id);
                        setEditingRequest(undefined);
                        setRequestHistory(null);
                        setLastApiExec(null);
                        try {
                          const r = await apiFetch<{ requests: Array<Record<string, unknown>> }>(
                            `/api/v1/api-collections/${id}/requests`,
                          );
                          setColRequests(r.requests);
                        } catch (e) {
                          setErr(e instanceof Error ? e.message : 'Failed to load collection requests');
                        }
                      }}
                      className={`w-full rounded border p-3 text-left text-xs ${
                        active ? 'border-sky-600 bg-sky-950/30' : 'border-slate-800 bg-slate-950 hover:border-slate-700'
                      }`}
                    >
                      <div className="font-medium text-white">{String(col.name)}</div>
                      <div className="text-slate-400">
                        {String(col.request_count)} request(s) · {String(col.base_url)} · {id.slice(0, 8)}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
            {selectedColId && <button type="button" className="qa-btn-secondary" onClick={() => setEditingRequest(null)}>Add API request</button>}
            {selectedColId && editingRequest !== undefined && <ApiRequestEditor collectionId={selectedColId} request={editingRequest}
              key={String(editingRequest?.id ?? 'new')} onClose={() => setEditingRequest(undefined)} onSave={(request) => {
                setColRequests((previous) => previous.some((row) => row.id === request.id)
                  ? previous.map((row) => row.id === request.id ? request : row) : [...previous, request]);
                setEditingRequest(undefined);
              }} />}
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">API Requests</h3>
              {selectedColId && (
                <a
                  href={`${API_BASE}/api/v1/api-collections/${selectedColId}/export-postman`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-sky-400 hover:underline"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export Postman
                </a>
              )}
            </div>

            {colRequests.length === 0 ? (
              <div className="rounded border border-slate-800 bg-slate-950 p-4 text-xs text-slate-400">
                Select an imported collection on the left to inspect and run its requests.
              </div>
            ) : (
              colRequests.map((rq) => {
                const reqId = String(rq.id);
                return (
                  <div
                    key={reqId}
                    className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 p-3 text-xs"
                  >
                    <div className="min-w-0 truncate">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-sky-300">
                        {String(rq.method)}
                      </span>{' '}
                      <span className="font-medium text-white">{String(rq.path_or_url)}</span>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-1">
                    <button type="button" className="qa-btn-secondary" onClick={() => setEditingRequest(rq)}>Edit</button>
                    <button type="button" className="qa-btn-secondary" onClick={async () => {
                      setErr(null);
                      setRequestHistory(null);
                      try {
                        const { executions } = await apiFetch<{ executions: Array<Record<string, unknown>> }>(`/api/v1/api-requests/${reqId}/executions`);
                        setRequestHistory({ request: rq, executions });
                      } catch (failure) { setErr(failure instanceof Error ? failure.message : 'Could not load execution history.'); }
                    }}>History</button>
                    <button
                      type="button"
                      disabled={busy === `req-${reqId}`}
                      onClick={async () => {
                        setErr(null);
                        setBusy(`req-${reqId}`);
                        try {
                          const res = await apiFetch<{ execution: Record<string, unknown> }>(
                            `/api/v1/api-requests/${reqId}/run`,
                            { method: 'POST' },
                          );
                          setLastApiExec({
                            ...res.execution,
                            method: rq.method,
                            path_or_url: rq.path_or_url,
                          });
                          onNotify?.(
                            `API ${String(rq.method)} ${String(rq.path_or_url)}: ${String(res.execution.status)} (HTTP ${String(res.execution.status_code)}, ${String(res.execution.latency_ms)}ms)`,
                          );
                        } catch (e) {
                          setErr(e instanceof Error ? e.message : 'Request execution failed');
                        } finally {
                          setBusy(null);
                        }
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-700 px-2.5 py-1 text-white hover:bg-emerald-600 disabled:opacity-50"
                    >
                      <Play className="h-3 w-3" />
                      {busy === `req-${reqId}` ? 'Running…' : 'Run'}
                    </button>
                    </div>
                  </div>
                );
              })
            )}

            {requestHistory && <section aria-label="API execution history" className="space-y-2 text-xs">
              <h4 className="font-semibold">Recent executions of {String(requestHistory.request.name)}</h4>
              {requestHistory.executions.length ? requestHistory.executions.map((execution) => <button type="button" className="qa-btn-secondary block"
                key={String(execution.id)} onClick={() => setLastApiExec({ ...execution, ...(execution.sanitized_request as { method?: string; url?: string }),
                  path_or_url: (execution.sanitized_request as { url?: string }).url })}>
                {String(execution.status)} · HTTP {String(execution.status_code ?? 'Unavailable')} · {new Date(String(execution.executed_at)).toLocaleString()}
              </button>) : <p>No executions recorded for this request.</p>}
            </section>}

            {lastApiExec && (
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-white">
                    Last Execution: {String(lastApiExec.method ?? '')} {String(lastApiExec.path_or_url ?? '')}
                  </span>
                  <div className="flex items-center gap-2">
                    <StatusBadge
                      tone={lastApiExec.status === 'passed' ? 'emerald' : 'rose'}
                      label={String(lastApiExec.status ?? 'unknown')}
                    />
                    <span className="tabular-nums text-slate-300">HTTP {String(lastApiExec.status_code ?? '—')}</span>
                    <span className="tabular-nums text-slate-400">{String(lastApiExec.latency_ms ?? '—')} ms</span>
                  </div>
                </div>
                {lastApiExec.error_message ? (
                  <div className="text-rose-300">{String(lastApiExec.error_message)}</div>
                ) : null}
                {lastApiExec.sanitized_response != null && <details className="space-y-1">
                  <summary className="cursor-pointer">Sanitized response</summary>
                  <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words" aria-label="Response body">{String((lastApiExec.sanitized_response as { bodyPreview?: string }).bodyPreview ?? '')}</pre>
                  <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words" aria-label="Response headers">{JSON.stringify((lastApiExec.sanitized_response as { headers?: Record<string, string> }).headers ?? {}, null, 2)}</pre>
                </details>}
                {Array.isArray(lastApiExec.assertion_results) && lastApiExec.assertion_results.map((result, index) => (
                  <p key={index}>{result.passed === true ? 'Passed' : 'Failed'} · {String(result.message ?? result.type ?? 'Assertion')}</p>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="rounded-lg border border-sky-900/60 bg-sky-950/30 p-3 text-xs text-sky-200 flex items-start gap-2">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
            <div>
              <strong>Read-Only Enforcement:</strong> Credentials are encrypted at rest and never returned to the client.
              All SQL checks are validated as single-statement <code className="text-sky-300">SELECT</code> or{' '}
              <code className="text-sky-300">WITH</code> queries and executed inside{' '}
              <code className="text-sky-300">BEGIN READ ONLY</code>.
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Connections */}
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-4">
              <h3 className="text-sm font-semibold text-white">
                Read-Only Database Connections ({dbChecksData.connections.length})
              </h3>
              <form
                className="space-y-2 text-xs"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!projectId) {
                    setErr('Select a project first.');
                    return;
                  }
                  if (!connName.trim() || connDsn.trim().length < 10) {
                    setErr('Provide a connection name and a valid PostgreSQL DSN.');
                    return;
                  }
                  setErr(null);
                  setBusy('create-db-conn');
                  try {
                    await apiFetch('/api/v1/db-connections', {
                      method: 'POST',
                      body: JSON.stringify({ projectId, name: connName.trim(), dsn: connDsn.trim() }),
                    });
                    setConnName('');
                    setConnDsn('');
                    await onRefresh();
                  } catch (ex) {
                    setErr(ex instanceof Error ? ex.message : 'Failed to create DB connection');
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    value={connName}
                    onChange={(e) => setConnName(e.target.value)}
                    placeholder="Connection name (e.g. Staging RO)"
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                  />
                  <input
                    type="password"
                    value={connDsn}
                    onChange={(e) => setConnDsn(e.target.value)}
                    placeholder="Enter a read-only PostgreSQL connection string"
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy === 'create-db-conn'}
                  className="rounded bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {busy === 'create-db-conn' ? 'Saving…' : 'Add Read-Only Connection'}
                </button>
              </form>

              {healthTestResult && (
                <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-white">
                      Health Test: {String(healthTestResult.connectionName)}
                    </span>
                    <StatusBadge
                      tone={healthTestResult.status === 'passed' ? 'emerald' : 'rose'}
                      label={String(healthTestResult.status)}
                    />
                  </div>
                  <div className="text-slate-400 tabular-nums">
                    Rows: {String(healthTestResult.row_count ?? '—')} · Duration: {String(healthTestResult.duration_ms ?? '—')} ms
                  </div>
                  {healthTestResult.error_message ? (
                    <div className="text-rose-300">{String(healthTestResult.error_message)}</div>
                  ) : null}
                </div>
              )}

              <div className="space-y-2">
                {dbChecksData.connections.length === 0 ? (
                  <div className="rounded border border-slate-800 bg-slate-950 p-3 text-xs text-slate-400">
                    No read-only database connections configured yet.
                  </div>
                ) : (
                  dbChecksData.connections.map((conn) => {
                    const cid = String(conn.id);
                    const cname = String(conn.name);
                    return (
                      <div
                        key={cid}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 p-3 text-xs"
                      >
                        <div>
                          <div className="flex items-center gap-2 font-medium text-white">
                            <span>{cname}</span>
                            <StatusBadge tone="emerald" label={conn.read_only_enforced ? 'RO Enforced' : 'Restricted'} />
                          </div>
                          <div className="text-slate-400">
                            Engine: {String(conn.db_kind ?? 'postgres')}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy === `health-${cid}`}
                          onClick={() => void handleTestConnectionHealth(cid, cname)}
                          className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-sky-300 hover:bg-slate-700 disabled:opacity-50"
                        >
                          {busy === `health-${cid}` ? 'Testing…' : 'Test Health'}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* RO SQL Checks */}
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-4">
              <h3 className="text-sm font-semibold text-white">
                Validated Read-Only SQL Checks ({dbChecksData.checks.length})
              </h3>
              <form
                className="space-y-2 text-xs"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!activeConnId) {
                    setErr('Create or select a read-only database connection first.');
                    return;
                  }
                  if (!checkName.trim() || checkSql.trim().length < 6) {
                    setErr('Provide a check name and a SELECT/WITH query.');
                    return;
                  }
                  setErr(null);
                  setBusy('create-db-check');
                  try {
                    const countNum = Math.max(0, Number.parseInt(assertionCount || '0', 10) || 0);
                    await apiFetch('/api/v1/db-checks', {
                      method: 'POST',
                      body: JSON.stringify({
                        connectionId: activeConnId,
                        name: checkName.trim(),
                        sqlQuery: checkSql.trim(),
                        expectedAssertion: { [assertionMode]: countNum },
                      }),
                    });
                    setCheckName('');
                    await onRefresh();
                  } catch (ex) {
                    setErr(ex instanceof Error ? ex.message : 'Failed to create RO SQL check');
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <select
                    value={activeConnId}
                    onChange={(e) => setCheckConnId(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                  >
                    {dbChecksData.connections.length === 0 ? (
                      <option value="">No connections available</option>
                    ) : (
                      dbChecksData.connections.map((c) => (
                        <option key={String(c.id)} value={String(c.id)}>
                          {String(c.name)}
                        </option>
                      ))
                    )}
                  </select>
                  <input
                    value={checkName}
                    onChange={(e) => setCheckName(e.target.value)}
                    placeholder="Check name (e.g. Active Users Count)"
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                  />
                </div>
                <textarea
                  rows={3}
                  value={checkSql}
                  onChange={(e) => setCheckSql(e.target.value)}
                  placeholder="SELECT id, status FROM orders WHERE ..."
                  className="w-full rounded border border-slate-700 bg-slate-950 p-2 font-mono text-white"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={assertionMode}
                    onChange={(e) => setAssertionMode(e.target.value as 'exactRows' | 'minRows' | 'maxRows')}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-white"
                  >
                    <option value="minRows">Min rows &ge;</option>
                    <option value="maxRows">Max rows &le;</option>
                    <option value="exactRows">Exact rows =</option>
                  </select>
                  <input
                    type="number"
                    min={0}
                    value={assertionCount}
                    onChange={(e) => setAssertionCount(e.target.value)}
                    className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-white tabular-nums"
                  />
                  <button
                    type="submit"
                    disabled={busy === 'create-db-check' || dbChecksData.connections.length === 0}
                    className="rounded bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    {busy === 'create-db-check' ? 'Validating…' : 'Save RO Check'}
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                {dbChecksData.checks.map((chk) => {
                  const id = String(chk.id);
                  return (
                    <div
                      key={id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 p-3 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-white">{String(chk.name)}</div>
                        <div className="truncate font-mono text-[11px] text-slate-400">{String(chk.sql_query)}</div>
                      </div>
                      <button
                        type="button"
                        disabled={busy === `run-chk-${id}`}
                        onClick={async () => {
                          setErr(null);
                          setBusy(`run-chk-${id}`);
                          try {
                            await apiFetch(`/api/v1/db-checks/${id}/run`, { method: 'POST' });
                            await onRefresh();
                          } catch (ex) {
                            setErr(ex instanceof Error ? ex.message : 'RO SQL check failed');
                          } finally {
                            setBusy(null);
                          }
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-700 px-2.5 py-1 text-white hover:bg-emerald-600 disabled:opacity-50"
                      >
                        <Play className="h-3 w-3" />
                        {busy === `run-chk-${id}` ? 'Running…' : 'Run'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Execution History */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
            <h3 className="text-sm font-semibold text-white">
              Recent RO SQL Executions ({dbChecksData.executions.length})
            </h3>
            {dbChecksData.executions.length === 0 ? (
              <div className="text-xs text-slate-400">No read-only SQL executions recorded yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Rows</th>
                      <th className="py-2 pr-3">Duration</th>
                      <th className="py-2 pr-3">Executed</th>
                      <th className="py-2">Sample / Diagnostic</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {dbChecksData.executions.slice(0, 15).map((ex) => {
                      const sample = Array.isArray(ex.sanitized_sample) ? ex.sanitized_sample : [];
                      return (
                        <tr key={String(ex.id)} className="align-top">
                          <td className="py-2 pr-3">
                            <StatusBadge
                              tone={ex.status === 'passed' ? 'emerald' : 'rose'}
                              label={String(ex.status)}
                            />
                          </td>
                          <td className="py-2 pr-3 tabular-nums text-white">{String(ex.row_count ?? '—')}</td>
                          <td className="py-2 pr-3 tabular-nums text-slate-300">{String(ex.duration_ms ?? '—')} ms</td>
                          <td className="py-2 pr-3 text-slate-400">
                            {ex.executed_at ? new Date(String(ex.executed_at)).toLocaleString() : '—'}
                          </td>
                          <td className="py-2 text-slate-300">
                            {ex.error_message ? (
                              <span className="text-rose-300">{String(ex.error_message)}</span>
                            ) : sample.length > 0 ? (
                              <details>
                                <summary className="cursor-pointer text-sky-400 hover:underline">
                                  {sample.length} sanitized row(s)
                                </summary>
                                <pre className="mt-1 max-h-32 overflow-auto rounded bg-slate-950 p-2 text-[11px] text-slate-300">
                                  {JSON.stringify(sample, null, 2)}
                                </pre>
                              </details>
                            ) : (
                              <span className="text-slate-500">No rows returned</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 2. SecurityAndPerfView (Named Security Tools + k6 Load Testing)
 * ========================================================================== */

export interface SecurityAndPerfViewProps {
  projectId: string;
  environmentId: string;
  tools: Array<Record<string, unknown>>;
  scans: Array<Record<string, unknown>>;
  findings: Array<Record<string, unknown>>;
  k6Status: Record<string, unknown> | null;
  loadConfigs: Array<Record<string, unknown>>;
  loadRuns: Array<Record<string, unknown>>;
  onRefresh: () => Promise<void>;
  section: 'security' | 'performance';
  onSectionChange: (section: 'security' | 'performance') => void;
  onOpenAudits: () => void;
  onOpenReports: () => void;
}

export function SecurityAndPerfView({
  projectId,
  environmentId,
  tools,
  scans,
  findings,
  k6Status,
  loadConfigs,
  loadRuns,
  onRefresh,
  section,
  onSectionChange,
  onOpenAudits,
  onOpenReports,
}: SecurityAndPerfViewProps) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // k6 config form
  const [k6Name, setK6Name] = useState('Smoke Load Check');
  const [k6Url, setK6Url] = useState('http://127.0.0.1:13100');
  const [k6Vus, setK6Vus] = useState('5');
  const [k6Duration, setK6Duration] = useState('10');
  const [k6P95, setK6P95] = useState('1000');

  const [scanFilter, setScanFilter] = useState('');
  const [securitySeverity, setSecuritySeverity] = useState('');
  const [observationLimit, setObservationLimit] = useState(15);
  const scopedScans = scans.filter((scan) => scan.project_id === projectId && scan.environment_id === environmentId);
  const scanIds = new Set(scopedScans.map((scan) => String(scan.id)));
  const selectedScan = scanIds.has(scanFilter) ? scanFilter : '';
  const scopedFindings = findings.filter((finding) => scanIds.has(String(finding.scan_id)) &&
    (!selectedScan || finding.scan_id === selectedScan) && (!securitySeverity || finding.severity === securitySeverity));
  const targetLabel = (value: unknown) => {
    try {
      const url = new URL(String(value));
      if (url.protocol === 'https:' || url.protocol === 'http:') return `${url.origin}${url.pathname}`;
    } catch { /* Stored local artifact or missing target. */ }
    return 'Target URL unavailable';
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4">
        <div>
          <h2 className="text-sm font-semibold text-white">{section === 'security' ? 'Security workspace' : 'Performance lab'}</h2>
          <p className="text-xs text-slate-400">
            {section === 'security' ? 'Passive header and cookie observations, scoped tools, and SARIF export.' : 'Lighthouse and HAR browser measurements, with a separate load configuration.'}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            aria-pressed={section === 'security'}
            onClick={() => onSectionChange('security')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              section === 'security' ? 'bg-sky-600 text-white' : 'border border-slate-700 bg-slate-950 text-slate-300'
            }`}
          >
            <Shield className="h-3.5 w-3.5" />
            Security ({tools.length} tools)
          </button>
          <button
            type="button"
            aria-pressed={section === 'performance'}
            onClick={() => onSectionChange('performance')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              section === 'performance' ? 'bg-sky-600 text-white' : 'border border-slate-700 bg-slate-950 text-slate-300'
            }`}
          >
            <Gauge className="h-3.5 w-3.5" />
            k6 Load ({loadConfigs.length})
          </button>
        </div>
      </div>

      <ErrorNotice message={err} onDismiss={() => setErr(null)} />

      {section === 'performance' && (
        <section className="qa-panel space-y-3 p-4" aria-label="Browser performance measurements">
          <p className="text-xs text-[var(--qa-muted)]">Choose Lighthouse and Playwright HAR in Website Audits and inspect measurements in the Performance report tab.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="qa-btn-primary" onClick={onOpenAudits}>Configure browser audit</button>
            <button type="button" className="qa-btn-secondary" onClick={onOpenReports}>Open audit reports</button>
          </div>
        </section>
      )}

      {section === 'security' ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Security Workspace (Passive Baseline &amp; Scoped Tools)
                </h3>
                <p className="text-xs text-slate-400">
                  Passive observations report header/TLS/CSP hygiene and confidence. They do not constitute penetration certification.
                </p>
              </div>
              <button
                type="button"
                disabled={!projectId || !environmentId || busy === 'passive-scan'}
                onClick={async () => {
                  if (!projectId || !environmentId) {
                    setErr('Select a project and environment before starting a security scan.');
                    return;
                  }
                  setErr(null);
                  setBusy('passive-scan');
                  try {
                    await apiFetch('/api/v1/security/scans', {
                      method: 'POST',
                      body: JSON.stringify({ projectId, environmentId, profile: 'passive_baseline' }),
                    });
                    await onRefresh();
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : 'Passive security scan failed');
                  } finally {
                    setBusy(null);
                  }
                }}
                className="rounded bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {busy === 'passive-scan' ? 'Scanning…' : 'Run Passive Baseline'}
              </button>
            </div>

            {/* QA-002: Always use t.tool / t.name — NEVER t.id */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 text-xs">
              {tools.map((t, idx) => {
                const toolName = String(t.tool ?? t.name ?? 'unknown');
                const available = Boolean(t.available);
                return (
                  <div key={`${toolName}-${idx}`} className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-white">{toolName}</span>
                      <StatusBadge
                        tone={available ? 'emerald' : 'slate'}
                        icon={available ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                        label={available ? 'Detected only' : 'Unavailable'}
                      />
                    </div>
                    <div className="text-slate-400">
                      {available ? `Version: ${String(t.version ?? 'detected')}` : String(t.reason ?? 'Binary not installed in PATH')}
                    </div>
                  </div>
                );
              })}
            </div>

            {scopedScans.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Recent Scans</h4>
                {scopedScans.slice(0, 10).map((sc) => (
                  <div
                    key={String(sc.id)}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 p-3 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-2 font-medium text-white">
                        <span>{String(sc.profile)}</span>
                        <StatusBadge
                          tone={sc.status === 'completed' ? 'emerald' : sc.status === 'failed' ? 'rose' : 'amber'}
                          label={String(sc.status)}
                        />
                      </div>
                      <div className="mt-0.5 break-all text-slate-400">{targetLabel(sc.target_url)} · {String(sc.id).slice(0, 8)}</div>
                      <div className="mt-0.5 text-slate-400">{String(sc.limitations ?? '')}</div>
                    </div>
                    <a
                      href={`${API_BASE}/api/v1/security/scans/${String(sc.id)}/sarif`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-sky-300 hover:bg-slate-700"
                    >
                      <Download className="h-3 w-3" />
                      SARIF
                    </a>
                  </div>
                ))}
              </div>
            )}

            {scopedScans.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Security observations ({scopedFindings.length})
                </h4>
                <div className="flex flex-wrap gap-2 text-xs">
                  <label>Scan <select className="qa-input" value={selectedScan} onChange={(event) => { setScanFilter(event.target.value); setObservationLimit(15); }}>
                    <option value="">All scans in this environment</option>
                    {scopedScans.map((scan) => <option key={String(scan.id)} value={String(scan.id)}>{targetLabel(scan.target_url)} · {String(scan.id).slice(0, 8)}</option>)}
                  </select></label>
                  <label>Severity <select className="qa-input" value={securitySeverity} onChange={(event) => { setSecuritySeverity(event.target.value); setObservationLimit(15); }}>
                    <option value="">All severities</option>
                    {['critical', 'high', 'medium', 'low', 'info'].map((severity) => <option key={severity} value={severity}>{severity}</option>)}
                  </select></label>
                </div>
                {scopedFindings.length === 0 && <p role="status" className="text-xs">No stored observations match these filters.</p>}
                {scopedFindings.slice(0, observationLimit).map((sf) => (
                  <div key={String(sf.id)} className="rounded border border-slate-800 bg-slate-950 p-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-white">{String(sf.title)}</span>
                      <div className="flex items-center gap-1.5">
                        <StatusBadge
                          tone={sf.severity === 'critical' || sf.severity === 'high' ? 'rose' : sf.severity === 'medium' ? 'amber' : 'slate'}
                          label={String(sf.severity)}
                        />
                        {sf.cwe_id ? (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                            {String(sf.cwe_id)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="break-all text-slate-400">{targetLabel(sf.affected_target)} · Scan {String(sf.scan_id).slice(0, 8)}</div>
                    <div className="text-slate-400">
                      {String(sf.evidence ?? '')} · Confidence: {String(sf.confidence ?? 'unknown')}
                    </div>
                  </div>
                ))}
                {observationLimit < scopedFindings.length && <button type="button" className="qa-btn-secondary" onClick={() => setObservationLimit((limit) => limit + 15)}>Show more observations</button>}
              </div>
            )}
            {scopedScans.length === 0 && <p role="status" className="text-xs text-slate-400">No stored scans for the selected project and environment.</p>}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Structured k6 Status Card (no raw JSON dump) */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-white">k6 Load Engine Status</h3>
                <StatusBadge
                  tone="amber"
                  icon={<AlertTriangle className="h-3 w-3" />}
                  label="Execution disabled"
                />
              </div>
              {k6Status?.version ? (
                <span className="font-mono text-xs text-slate-300">{String(k6Status.version)}</span>
              ) : null}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                <div className="text-slate-400">Binary Detection</div>
                <div className="mt-0.5 font-medium text-white">
                  {String(k6Status?.reason ?? 'Detection pending')}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                <div className="text-slate-400">Authorization Gate</div>
                <div className="mt-0.5 font-medium text-amber-300">Requires allow_load_test = true</div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                <div className="text-slate-400">Prerequisite</div>
                <div className="mt-0.5 text-slate-300">{String(k6Status?.prerequisite ?? 'Configuration only')}</div>
              </div>
            </div>
            {k6Status && (
              <details className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-xs">
                <summary className="cursor-pointer text-slate-400 hover:text-slate-200">
                  Advanced: Raw k6 Probe Output
                </summary>
                <pre className="mt-2 max-h-32 overflow-auto text-[11px] text-slate-300">
                  {JSON.stringify(k6Status, null, 2)}
                </pre>
              </details>
            )}
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
              <h3 className="text-sm font-semibold text-white">Create Load Test Scenario</h3>
              <form
                className="space-y-2 text-xs"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!projectId || !environmentId) {
                    setErr('Select a project and environment first.');
                    return;
                  }
                  setErr(null);
                  setBusy('create-k6');
                  try {
                    await apiFetch('/api/v1/load-tests/configs', {
                      method: 'POST',
                      body: JSON.stringify({
                        projectId,
                        environmentId,
                        name: k6Name,
                        targetUrl: k6Url,
                        method: 'GET',
                        vus: Number.parseInt(k6Vus, 10) || 5,
                        durationSeconds: Number.parseInt(k6Duration, 10) || 10,
                        p95ThresholdMs: Number.parseInt(k6P95, 10) || 1000,
                      }),
                    });
                    await onRefresh();
                  } catch (ex) {
                    setErr(ex instanceof Error ? ex.message : 'Failed to create load test config');
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    value={k6Name}
                    onChange={(e) => setK6Name(e.target.value)}
                    placeholder="Scenario name"
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                  />
                  <input
                    value={k6Url}
                    onChange={(e) => setK6Url(e.target.value)}
                    placeholder="http://127.0.0.1:13100"
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1 text-slate-400">
                    <span>VUs (1–100)</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={k6Vus}
                      onChange={(e) => setK6Vus(e.target.value)}
                      className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white tabular-nums"
                    />
                  </label>
                  <label className="space-y-1 text-slate-400">
                    <span>Duration (s)</span>
                    <input
                      type="number"
                      min={1}
                      max={300}
                      value={k6Duration}
                      onChange={(e) => setK6Duration(e.target.value)}
                      className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white tabular-nums"
                    />
                  </label>
                  <label className="space-y-1 text-slate-400">
                    <span>p95 Limit (ms)</span>
                    <input
                      type="number"
                      min={50}
                      value={k6P95}
                      onChange={(e) => setK6P95(e.target.value)}
                      className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white tabular-nums"
                    />
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={busy === 'create-k6'}
                  className="rounded bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {busy === 'create-k6' ? 'Saving…' : 'Save Load Config'}
                </button>
              </form>

              <div className="space-y-2 pt-2">
                {loadConfigs.map((cfg) => {
                  const cid = String(cfg.id);
                  return (
                    <div
                      key={cid}
                      className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 p-3 text-xs"
                    >
                      <div>
                        <div className="font-medium text-white">{String(cfg.name)}</div>
                        <div className="text-slate-400 tabular-nums">
                          {String(cfg.vus)} VUs · {String(cfg.duration_seconds)}s · p95 &le; {String(cfg.p95_threshold_ms)}ms
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled
                        title="Workload execution is disabled in this edition"
                        className="rounded bg-slate-800 px-2.5 py-1 text-slate-300"
                      >
                        Configuration only
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
              <h3 className="text-sm font-semibold text-white">Load Test Runs ({loadRuns.length})</h3>
              {loadRuns.length === 0 ? (
                <div className="text-xs text-slate-400">No load test runs recorded yet.</div>
              ) : (
                loadRuns.map((lr) => (
                  <div key={String(lr.id)} className="rounded border border-slate-800 bg-slate-950 p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-white">Driver: {String(lr.driver)}</span>
                      <StatusBadge
                        tone={lr.status === 'completed' ? 'emerald' : lr.status === 'failed' ? 'rose' : 'amber'}
                        label={String(lr.status)}
                      />
                    </div>
                    {lr.diagnostic_message ? (
                      <div className="text-slate-400">{String(lr.diagnostic_message)}</div>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 3. MonitoringView (local trends, schedules and notifications)
 * ========================================================================== */

export interface MonitoringViewProps {
  projectId: string;
  environmentId: string;
  trends: Record<string, unknown> | null;
  schedules: Array<Record<string, unknown>>;
  notifications: Array<Record<string, unknown>>;
  onRefresh: () => Promise<void>;
}

export function MonitoringView({
  projectId,
  environmentId,
  trends,
  schedules,
  notifications,
  onRefresh,
}: MonitoringViewProps) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [newSchedName, setNewSchedName] = useState('');
  const [newSchedUrl, setNewSchedUrl] = useState('');
  const [cadenceMinutes, setCadenceMinutes] = useState('5');
  const cadence = Number(cadenceMinutes);
  const validCadence = Number.isInteger(cadence) && cadence >= 1 && cadence <= 1440;
  const [history, setHistory] = useState<{ id: string; name: string; checks: Array<{ id: string; checked_at: string; ok: boolean; status_code: number | null; latency_ms: number }> } | null>(null);

  const uptime = (trends?.uptime ?? null) as Record<string, unknown> | null;
  const uptimeTotal = typeof uptime?.total === 'number' ? uptime.total : null;
  const uptimeOk = typeof uptime?.ok_count === 'number' ? uptime.ok_count : null;
  const avgLatency = typeof uptime?.avg_latency_ms === 'number' ? uptime.avg_latency_ms : null;
  const passRate =
    uptimeTotal !== null && uptimeTotal > 0 && uptimeOk !== null
      ? `${Math.round((uptimeOk / uptimeTotal) * 1000) / 10}%`
      : uptimeTotal === 0
        ? 'No checks yet'
        : 'Unavailable';

  const runsByStatus = Array.isArray(trends?.runsByStatus)
    ? (trends.runsByStatus as Array<Record<string, unknown>>)
    : [];
  const findingsByLifecycle = Array.isArray(trends?.findingsByLifecycle)
    ? (trends.findingsByLifecycle as Array<Record<string, unknown>>)
    : [];

  return (
    <div className="space-y-6">
      <ErrorNotice message={err} onDismiss={() => setErr(null)} />

      {/* Structured Trends Cards (QA-008/009: no raw JSON dump by default) */}
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-white">Monitoring &amp; Uptime Overview</h2>
            <p className="text-xs text-slate-400">
              Measured uptime probes, latency averages, run execution distribution, and finding lifecycle counts.
            </p>
          </div>
          <Activity className="h-4 w-4 text-sky-400" />
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 text-xs">
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
            <div className="text-slate-400">Uptime Pass Rate</div>
            <div className="mt-1 text-xl font-semibold tabular-nums text-white">{passRate}</div>
            <div className="text-[11px] text-slate-500 tabular-nums">
              {uptimeOk ?? '—'} / {uptimeTotal ?? '—'} checks ok
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
            <div className="text-slate-400">Avg Probe Latency</div>
            <div className="mt-1 text-xl font-semibold tabular-nums text-white">
              {uptimeTotal === 0 ? 'No data' : avgLatency !== null ? `${avgLatency} ms` : 'Unavailable'}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
            <div className="text-slate-400">Runs by Status</div>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {runsByStatus.length === 0 ? (
                <span className="text-slate-500">No runs</span>
              ) : (
                runsByStatus.map((r) => (
                  <StatusBadge key={String(r.status)} tone="slate" label={`${String(r.status)}: ${String(r.cnt)}`} />
                ))
              )}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
            <div className="text-slate-400">Findings Lifecycle</div>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {findingsByLifecycle.length === 0 ? (
                <span className="text-slate-500">No findings</span>
              ) : (
                findingsByLifecycle.map((f) => (
                  <StatusBadge key={String(f.lifecycle)} tone="slate" label={`${String(f.lifecycle)}: ${String(f.cnt)}`} />
                ))
              )}
            </div>
          </div>
        </div>

        {trends && (
          <details className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-xs">
            <summary className="cursor-pointer text-slate-400 hover:text-slate-200">
              Advanced: Raw Trends Payload
            </summary>
            <pre className="mt-2 max-h-40 overflow-auto text-[11px] text-slate-300">
              {JSON.stringify(trends, null, 2)}
            </pre>
          </details>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">Persistent Schedules &amp; Uptime ({schedules.length})</h3>
          <div className="flex flex-wrap gap-2 text-xs">
            <input
              value={newSchedName}
              onChange={(e) => setNewSchedName(e.target.value)}
              placeholder="Schedule / Uptime Name"
              className="flex-1 rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-white"
            />
            <input
              value={newSchedUrl}
              onChange={(e) => setNewSchedUrl(e.target.value)}
              aria-label="Monitor URL"
              placeholder="Use environment URL"
              className="flex-1 rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-white"
            />
            <label className="flex items-center gap-1">Interval (minutes)
              <input type="number" min="1" max="1440" value={cadenceMinutes} onChange={(event) => setCadenceMinutes(event.target.value)} className="qa-input w-24" />
            </label>
            <button
              type="button"
              disabled={newSchedName.trim().length < 2 || !validCadence || !projectId || !environmentId || busy === 'add-sched'}
              onClick={async () => {
                if (!projectId || !environmentId) {
                  setErr('Select a project and environment first.');
                  return;
                }
                setErr(null);
                setBusy('add-sched');
                try {
                  await apiFetch('/api/v1/schedules', {
                    method: 'POST',
                    body: JSON.stringify({
                      projectId,
                      environmentId,
                      name: newSchedName.trim(),
                      scheduleKind: 'uptime_check',
                      targetKind: 'uptime_http',
                      targetUrl: newSchedUrl.trim() || undefined,
                      intervalSeconds: cadence * 60,
                    }),
                  });
                  setNewSchedName('');
                  await onRefresh();
                } catch (e) {
                  setErr(e instanceof Error ? e.message : 'Failed to create schedule');
                } finally {
                  setBusy(null);
                }
              }}
              className="rounded bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {busy === 'add-sched' ? 'Adding…' : 'Add Schedule'}
            </button>
          </div>
          {!validCadence && <p role="alert" className="text-xs">Enter a whole interval between 1 and 1,440 minutes.</p>}
          <div className="space-y-2">
            {schedules.map((sc) => {
              const sid = String(sc.id);
              const isActive = sc.state === 'active';
              return (
                <div key={sid} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 p-3 text-xs">
                  <div>
                    <div className="flex items-center gap-2 font-medium text-white">
                      <span>{String(sc.name)}</span>
                      <StatusBadge tone={isActive ? 'emerald' : 'amber'} label={String(sc.state)} />
                    </div>
                    <div className="break-all text-slate-400">{String(sc.project_name ?? 'Project unavailable')} · {sid.slice(0, 8)}</div>
                    <div className="break-all text-slate-400">{String(sc.target_url ?? 'Target URL unavailable').split(/[?#]/, 1)[0]}</div>
                    <div className="text-slate-400">{typeof sc.interval_seconds === 'number' ? `Every ${sc.interval_seconds / 60} min` : String(sc.cron_expression ?? 'One time')} · {String(sc.timezone ?? 'UTC')} · Overlap {String(sc.overlap_policy ?? 'unavailable')}</div>
                    <div className="text-slate-400">Next {sc.next_run_at ? new Date(String(sc.next_run_at)).toLocaleString() : 'unavailable'} · Last {sc.last_run_at ? new Date(String(sc.last_run_at)).toLocaleString() : 'pending'} · {String(sc.last_status ?? 'No checks recorded')}</div>
                  </div>
                  <div className="flex gap-1.5">
                    {sc.target_kind === 'uptime_http' && <button type="button" className="qa-btn-secondary" disabled={busy === 'uptime-history'}
                      onClick={async () => {
                        setHistory(null);
                        setErr(null);
                        setBusy('uptime-history');
                        try {
                          const result = await apiFetch<{ checks: NonNullable<typeof history>['checks'] }>(`/api/v1/uptime?scheduleId=${sid}`);
                          setHistory({ id: sid, name: String(sc.name), checks: result.checks });
                        } catch (error) {
                          setErr((error as Error).message);
                        } finally {
                          setBusy(null);
                        }
                      }}>Check history</button>}
                    <button
                      type="button"
                      onClick={async () => {
                        setErr(null);
                        try {
                          await apiFetch(`/api/v1/schedules/${sid}/state`, {
                            method: 'PATCH',
                            body: JSON.stringify({ state: isActive ? 'paused' : 'active' }),
                          });
                          await onRefresh();
                        } catch (e) {
                          setErr(e instanceof Error ? e.message : 'Failed to update schedule');
                        }
                      }}
                      className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700"
                    >
                      {isActive ? 'Pause' : 'Resume'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setErr(null);
                        try {
                          await apiFetch(`/api/v1/schedules/${sid}`, { method: 'DELETE' });
                          await onRefresh();
                        } catch (e) {
                          setErr(e instanceof Error ? e.message : 'Failed to delete schedule');
                        }
                      }}
                      className="rounded bg-red-900/60 px-2 py-1 text-red-200 hover:bg-red-800/70"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {history && schedules.some((schedule) => schedule.id === history.id) && <section aria-label="Uptime check history" className="space-y-2 text-xs">
            <h4 className="font-semibold">{history.name} · {history.id.slice(0, 8)}</h4>
            {history.checks.length === 0 && <p>No recorded checks for this schedule.</p>}
            {history.checks.length > 0 && <ul className="space-y-1">{history.checks.map((check) => (
              <li key={check.id} className="rounded border border-slate-800 p-2">
                <time dateTime={check.checked_at}>{new Date(check.checked_at).toLocaleString()}</time> · {check.ok ? 'Passed' : 'Failed'} · {check.status_code === null ? 'No HTTP response' : `HTTP ${check.status_code}`} · {check.latency_ms} ms
              </li>
            ))}</ul>}
          </section>}
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">Notifications ({notifications.length})</h3>
          {notifications.length === 0 && <p className="text-sm text-slate-400">No notifications yet.</p>}
          <div className="space-y-2">
            {notifications.map((n) => (
              <div key={String(n.id)} className="flex items-center justify-between rounded border border-slate-800 bg-slate-950 p-2.5 text-xs">
                <div>
                  <div className="font-medium text-white">
                    [{String(n.severity)}] {String(n.title)}
                  </div>
                  <div className="text-slate-400">{String(n.body)}</div>
                </div>
                {!n.acknowledged_at ? (
                  <button
                    type="button"
                    onClick={async () => {
                      setErr(null);
                      try {
                        await apiFetch(`/api/v1/notifications/${String(n.id)}/acknowledge`, { method: 'POST' });
                        await onRefresh();
                      } catch (e) {
                        setErr(e instanceof Error ? e.message : 'Failed to acknowledge notification');
                      }
                    }}
                    className="rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    Ack
                  </button>
                ) : (
                  <StatusBadge tone="slate" label="Acked" />
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 4. CapabilitiesView (engine registry and local runners)
 * ========================================================================== */

export interface CapabilitiesViewProps {
  capRegistry: Array<Record<string, unknown>>;
  runners: Array<Record<string, unknown>>;
}

type SevenStateKey =
  | 'genuinely_qualified'
  | 'protocol_tested'
  | 'configured'
  | 'installed'
  | 'degraded'
  | 'blocked_by_authorization'
  | 'unavailable';

function resolveSevenState(entry: Record<string, unknown>): SevenStateKey {
  const raw = String(entry.operationalStatus ?? entry.qualification ?? 'unavailable');
  if (raw === 'genuinely_qualified') return 'genuinely_qualified';
  if (raw === 'protocol_tested') return 'protocol_tested';
  if (raw === 'configured') return 'configured';
  if (raw === 'installed' || raw === 'implemented_pending_binary') return 'installed';
  if (raw === 'degraded') return 'degraded';
  if (raw === 'blocked_by_authorization') return 'blocked_by_authorization';
  return 'unavailable';
}

const SEVEN_STATE_META: Record<
  SevenStateKey,
  { label: string; tone: 'emerald' | 'sky' | 'amber' | 'rose' | 'slate'; icon: React.ReactNode }
> = {
  genuinely_qualified: {
    label: 'Genuinely Qualified',
    tone: 'emerald',
    icon: <CheckCircle2 className="h-3 w-3" />,
  },
  protocol_tested: {
    label: 'Protocol Tested',
    tone: 'sky',
    icon: <Terminal className="h-3 w-3" />,
  },
  configured: {
    label: 'Configured',
    tone: 'sky',
    icon: <Wrench className="h-3 w-3" />,
  },
  installed: {
    label: 'Detected only',
    tone: 'amber',
    icon: <RefreshCw className="h-3 w-3" />,
  },
  degraded: {
    label: 'Degraded',
    tone: 'amber',
    icon: <AlertTriangle className="h-3 w-3" />,
  },
  blocked_by_authorization: {
    label: 'Blocked by Auth',
    tone: 'rose',
    icon: <Lock className="h-3 w-3" />,
  },
  unavailable: {
    label: 'Unavailable',
    tone: 'slate',
    icon: <XCircle className="h-3 w-3" />,
  },
};

export function CapabilitiesView({ capRegistry, runners }: CapabilitiesViewProps) {
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<'all' | SevenStateKey>('all');

  const counts = useMemo(() => {
    const map: Record<SevenStateKey, number> = {
      genuinely_qualified: 0,
      protocol_tested: 0,
      configured: 0,
      installed: 0,
      degraded: 0,
      blocked_by_authorization: 0,
      unavailable: 0,
    };
    for (const entry of capRegistry) {
      map[resolveSevenState(entry)] += 1;
    }
    return map;
  }, [capRegistry]);

  const filteredRegistry = useMemo(() => {
    return capRegistry.filter((entry) => {
      const stateKey = resolveSevenState(entry);
      if (stateFilter !== 'all' && stateKey !== stateFilter) return false;
      if (!search.trim()) return true;
      const hay = `${String(entry.name)} ${String(entry.id)} ${String(entry.lastVerificationResult ?? '')}`.toLowerCase();
      return hay.includes(search.trim().toLowerCase());
    });
  }, [capRegistry, search, stateFilter]);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 lg:col-span-2">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">Registered Runners ({runners.length})</h2>
          <Cpu className="h-4 w-4 text-sky-400" />
        </div>
        {runners.length === 0 ? (
          <p className="mt-3 text-xs text-slate-400">
            No runners registered yet. Start the local runner with <code className="text-sky-300">pnpm start</code>.
          </p>
        ) : (
          <div className="mt-3 space-y-2">
            {runners.map((r) => (
              <div key={String(r.id)} className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between font-medium text-white">
                  <span>{String(r.name)}</span>
                  <StatusBadge
                    tone={r.eligible ? 'emerald' : 'amber'}
                    label={r.eligible ? 'Ready' : 'Unavailable'}
                  />
                </div>
                <div className="text-slate-400">
                  {String(r.os_info ?? 'local')} {r.trust_tier ? `· ${String(r.trust_tier)}` : ''}
                </div>
                <div className="text-slate-400">
                  <span title={String(r.id)}>ID {String(r.id).slice(0, 8)}</span>
                  {r.last_heartbeat_at ? ` · Last heartbeat ${new Date(String(r.last_heartbeat_at)).toLocaleString()}` : ' · No heartbeat recorded'}
                </div>
                {Array.isArray(r.readiness_reasons) && r.readiness_reasons.length > 0 &&
                  <div className="text-slate-400">{r.readiness_reasons.map(String).join(', ').replaceAll('_', ' ')}</div>}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 lg:col-span-2 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">
              Live Engine Capabilities ({capRegistry.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Check runtime availability, qualification, and dependencies for the API host and local runners.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter capabilities..."
              className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-white"
            />
            <select
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value as 'all' | SevenStateKey)}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white"
            >
              <option value="all">All states ({capRegistry.length})</option>
              {(Object.keys(SEVEN_STATE_META) as SevenStateKey[]).map((k) => (
                <option key={k} value={k}>
                  {SEVEN_STATE_META[k].label} ({counts[k]})
                </option>
              ))}
            </select>
          </div>
        </div>

        {capRegistry.length === 0 && <p className="text-xs text-slate-400">No capability results loaded.</p>}
        {capRegistry.length > 0 && filteredRegistry.length === 0 && <p className="text-xs text-slate-400">No capabilities match the current filters.</p>}
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {filteredRegistry.map((entry) => {
            const stateKey = resolveSevenState(entry);
            const meta = SEVEN_STATE_META[stateKey];
            return (
              <div key={String(entry.id)} className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-white">{String(entry.name)}</span>
                  <StatusBadge tone={meta.tone} icon={meta.icon} label={meta.label} />
                </div>
                <div className="text-slate-400">{String(entry.lastVerificationResult ?? '')}</div>
                <div className="text-slate-400">
                  {entry.probeScope === 'tenant_runner' ? 'Tenant runner' : entry.probeScope === 'api_host_and_tenant_runner' ? 'API host and tenant runner' : 'API host'}
                  {entry.installedVersion ? ` · ${String(entry.installedVersion)}` : ''}
                  {entry.checkedAt ? ` · Checked ${new Date(String(entry.checkedAt)).toLocaleString()}` : ''}
                </div>
                {Array.isArray(entry.runnerIds) && entry.runnerIds.length > 0 && (
                  <div className="text-slate-400">Runners {entry.runnerIds.map((id) => String(id).slice(0, 8)).join(', ')}</div>
                )}
                {Array.isArray(entry.versions) && entry.versions.length > 0 && <div className="text-slate-400">
                  {entry.versions.map((version) => String(version).replace('browser_version:', '').replace(':', ' ')).join(' · ')}
                </div>}
                {entry.limitations ? (
                  <div className="text-[11px] text-slate-500">Scope: {String(entry.limitations)}</div>
                ) : null}
                {entry.installPrerequisites ? (
                  <div className="text-[11px] text-amber-300/90">
                    Prerequisite: {String(entry.installPrerequisites)}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

'use client';

import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  FolderKanban,
  Globe,
  Play,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { AppNavTab } from './AppShell';
import { isFixtureProject, projectOptionLabel, type ProjectIdentity } from '@/lib/project-identity';

export interface ProjectSummary extends ProjectIdentity {
  type: string;
  description: string;
  run_count: number;
  open_findings: number;
}

export interface ProjectEnvironment {
  id: string;
  project_id: string;
  name: string;
  kind: string;
  base_url: string;
  allow_private_network?: boolean;
}

export interface RunSummaryItem {
  id: string;
  project_name: string;
  environment_name: string;
  base_url: string;
  status: string;
  scope_mode: string;
  is_retest: boolean;
  coverage_summary: Record<string, unknown>;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
}

export interface FindingSummaryItem {
  id: string;
  project_name?: string;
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
}

export type RunnerSummaryItem = Record<string, unknown>;

export type MonitoringTrends = Record<string, unknown> | null;

export interface CreateProjectInput {
  name: string;
  type: string;
  baseUrl: string;
  description: string;
  allowPrivateNetwork: boolean;
}

export interface AuthorizeTargetInput {
  projectId: string;
  environmentId?: string;
  baseUrl: string;
  allowPrivateNetwork: boolean;
}

export interface OverviewViewProps {
  projects: ProjectSummary[];
  runs: RunSummaryItem[];
  findings: FindingSummaryItem[];
  runners: RunnerSummaryItem[];
  trends: MonitoringTrends;
  envsByProject: Record<string, ProjectEnvironment[]>;
  onNavigate: (tab: AppNavTab) => void;
  onSelectRun: (runId: string) => void;
}

export interface ProjectsViewProps {
  projects: ProjectSummary[];
  envsByProject: Record<string, ProjectEnvironment[]>;
  onNavigate: (tab: AppNavTab) => void;
  onCreateProject: (input: CreateProjectInput) => Promise<void> | void;
  onAuthorizeTarget: (input: AuthorizeTargetInput) => Promise<void> | void;
}

const OPEN_LIFECYCLES = new Set(['verified_open', 'reopened', 'candidate']);

function runStatusBadgeClass(status: string): string {
  const s = status.toLowerCase();
  if (s === 'completed' || s === 'passed' || s === 'succeeded') return 'qa-badge qa-badge--success';
  if (s === 'running' || s === 'queued' || s === 'pending') return 'qa-badge qa-badge--info';
  if (s === 'partial' || s === 'degraded') return 'qa-badge qa-badge--warning';
  if (s === 'failed' || s === 'error' || s === 'cancelled') return 'qa-badge qa-badge--danger';
  return 'qa-badge';
}

function severityDotColor(severity: string): string {
  const s = severity.toLowerCase();
  if (s === 'critical') return 'var(--qa-danger)';
  if (s === 'high') return 'var(--qa-medium)';
  if (s === 'medium') return 'var(--qa-warning)';
  if (s === 'low') return 'var(--qa-info)';
  return 'var(--qa-muted)';
}

function formatTimestamp(ts: string | null | undefined): string {
  if (!ts) return 'Not recorded';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function parseTrends(trends: MonitoringTrends) {
  if (!trends || typeof trends !== 'object') {
    return null;
  }
  const t = trends as Record<string, unknown>;
  const uptimeRaw =
    t.uptime && typeof t.uptime === 'object'
      ? (t.uptime as Record<string, unknown>)
      : null;
  const uptimeTotal = typeof uptimeRaw?.total === 'number' ? uptimeRaw.total : 0;
  const uptimeOk = typeof uptimeRaw?.ok_count === 'number' ? uptimeRaw.ok_count : 0;
  const avgLatencyMs =
    typeof uptimeRaw?.avg_latency_ms === 'number' ? uptimeRaw.avg_latency_ms : null;

  const runsByStatus = Array.isArray(t.runsByStatus)
    ? (t.runsByStatus as Array<{ status?: string; cnt?: number }>)
    : [];
  const findingsByLifecycle = Array.isArray(t.findingsByLifecycle)
    ? (t.findingsByLifecycle as Array<{ lifecycle?: string; cnt?: number }>)
    : [];
  const caseExecutionsByStatus = Array.isArray(t.caseExecutionsByStatus)
    ? (t.caseExecutionsByStatus as Array<{ status?: string; cnt?: number }>)
    : [];

  return {
    uptimeTotal,
    uptimeOk,
    avgLatencyMs,
    runsByStatus,
    findingsByLifecycle,
    caseExecutionsByStatus,
  };
}

export function OverviewView({
  projects,
  runs,
  findings,
  runners,
  trends,
  envsByProject,
  onNavigate,
  onSelectRun,
}: OverviewViewProps) {
  const openFindings = useMemo(
    () => findings.filter((f) => OPEN_LIFECYCLES.has(f.lifecycle)),
    [findings],
  );

  const onlineRunners = useMemo(
    () => runners.filter((r) => r.status === 'online'),
    [runners],
  );

  const totalEnvironments = useMemo(
    () => Object.values(envsByProject).reduce((sum, list) => sum + list.length, 0),
    [envsByProject],
  );

  const severityCounts = useMemo(() => {
    const counts: Record<string, number> = {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      info: 0,
    };
    for (const f of openFindings) {
      const key = (f.severity || 'info').toLowerCase();
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [openFindings]);

  const parsedTrends = useMemo(() => parseTrends(trends), [trends]);

  const activeRunsCount = useMemo(
    () =>
      runs.filter((r) =>
        ['running', 'queued', 'pending'].includes(r.status.toLowerCase()),
      ).length,
    [runs],
  );

  const completedRunsCount = useMemo(
    () =>
      runs.filter((r) =>
        ['completed', 'passed', 'succeeded'].includes(r.status.toLowerCase()),
      ).length,
    [runs],
  );

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div
            className="text-[11px] font-bold uppercase tracking-wider"
            style={{ color: 'var(--qa-primary)' }}
          >
            Workspace / Overview
          </div>
          <h1
            className="mt-1 text-[28px] font-bold tracking-tight leading-tight"
            style={{ color: 'var(--qa-text)' }}
          >
            Quality Engineering Overview
          </h1>
          <p className="mt-1 text-[13px]" style={{ color: 'var(--qa-muted)' }}>
            Live workspace metrics across registered projects, audit runs, verified findings, and local runners.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('projects')}
            className="qa-btn-secondary"
          >
            <FolderKanban className="h-4 w-4" aria-hidden />
            <span>Manage Projects</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('run-builder')}
            className="qa-btn-primary"
          >
            <Play className="h-4 w-4" aria-hidden />
            <span>New Test Run</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => onNavigate('projects')}
          className="qa-panel p-4 text-left transition-colors hover:border-[var(--qa-primary)]"
        >
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--qa-muted)' }}>
            <span>Projects</span>
            <FolderKanban className="h-4 w-4" style={{ color: 'var(--qa-subtle)' }} aria-hidden />
          </div>
          <div
            className="mt-2.5 text-[30px] font-semibold tracking-tight tabular-nums leading-none"
            style={{ color: 'var(--qa-text)' }}
          >
            {projects.length}
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--qa-muted)' }}>
            {totalEnvironments} configured {totalEnvironments === 1 ? 'environment' : 'environments'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('runs')}
          className="qa-panel p-4 text-left transition-colors hover:border-[var(--qa-primary)]"
        >
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--qa-muted)' }}>
            <span>Total Runs</span>
            <Activity className="h-4 w-4" style={{ color: 'var(--qa-subtle)' }} aria-hidden />
          </div>
          <div
            className="mt-2.5 text-[30px] font-semibold tracking-tight tabular-nums leading-none"
            style={{ color: 'var(--qa-text)' }}
          >
            {runs.length}
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--qa-muted)' }}>
            {runs.length === 0
              ? 'No runs executed yet'
              : `${completedRunsCount} completed · ${activeRunsCount} active`}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('findings')}
          className="qa-panel p-4 text-left transition-colors hover:border-[var(--qa-primary)]"
        >
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--qa-muted)' }}>
            <span>Open Findings</span>
            <ShieldAlert className="h-4 w-4" style={{ color: 'var(--qa-warning)' }} aria-hidden />
          </div>
          <div
            className="mt-2.5 text-[30px] font-semibold tracking-tight tabular-nums leading-none"
            style={{
              color: openFindings.length > 0 ? 'var(--qa-warning)' : 'var(--qa-text)',
            }}
          >
            {openFindings.length}
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--qa-muted)' }}>
            {findings.length === 0
              ? 'No findings recorded'
              : `${severityCounts.critical} critical · ${severityCounts.high} high`}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('capabilities')}
          className="qa-panel p-4 text-left transition-colors hover:border-[var(--qa-primary)]"
        >
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--qa-muted)' }}>
            <span>Online Runners</span>
            <Cpu className="h-4 w-4" style={{ color: 'var(--qa-success)' }} aria-hidden />
          </div>
          <div
            className="mt-2.5 text-[30px] font-semibold tracking-tight tabular-nums leading-none"
            style={{
              color: onlineRunners.length > 0 ? 'var(--qa-success)' : 'var(--qa-warning)',
            }}
          >
            {onlineRunners.length}
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--qa-muted)' }}>
            {runners.length === 0
              ? 'No runners registered'
              : `${runners.length} total registered`}
          </div>
        </button>
      </div>

      {/* Findings Severity + Monitoring Trends */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Open Findings by Severity */}
        <section className="qa-panel p-5" aria-labelledby="overview-severity-heading">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h2
                id="overview-severity-heading"
                className="text-base font-semibold"
                style={{ color: 'var(--qa-text)' }}
              >
                Open Findings by Severity
              </h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--qa-muted)' }}>
                Includes verified open, reopened, and candidate findings
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('findings')}
              className="inline-flex items-center gap-1 text-xs font-semibold"
              style={{ color: 'var(--qa-primary)' }}
            >
              <span>Inspect findings</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>

          {openFindings.length === 0 ? (
            <div
              className="qa-panel-flat p-5 text-center text-xs"
              style={{ color: 'var(--qa-muted)' }}
            >
              <CheckCircle2
                className="mx-auto mb-2 h-5 w-5"
                style={{ color: 'var(--qa-success)' }}
                aria-hidden
              />
              <div>No open findings in this workspace.</div>
              <div className="mt-1">
                Total historical findings: {findings.length}.
              </div>
            </div>
          ) : (
            <div>
              {/* Proportional Severity Bar */}
              <div
                className="flex h-2.5 overflow-hidden rounded-full gap-0.5 mb-4"
                role="img"
                aria-label={`Severity distribution across ${openFindings.length} open findings`}
              >
                {(['critical', 'high', 'medium', 'low', 'info'] as const).map((sev) => {
                  const count = severityCounts[sev] ?? 0;
                  if (count === 0) return null;
                  const pct = (count / openFindings.length) * 100;
                  return (
                    <span
                      key={sev}
                      style={{
                        width: `${pct}%`,
                        backgroundColor: severityDotColor(sev),
                      }}
                      title={`${sev}: ${count}`}
                    />
                  );
                })}
              </div>

              <div className="divide-y" style={{ borderColor: 'var(--qa-border)' }}>
                {(['critical', 'high', 'medium', 'low', 'info'] as const).map((sev) => (
                  <button
                    key={sev}
                    type="button"
                    onClick={() => onNavigate('findings')}
                    className="flex w-full items-center justify-between py-2.5 text-xs hover:opacity-85"
                    style={{ borderColor: 'var(--qa-border)' }}
                  >
                    <span className="flex items-center gap-2 capitalize" style={{ color: 'var(--qa-muted)' }}>
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: severityDotColor(sev) }}
                        aria-hidden="true"
                      />
                      <span>{sev}</span>
                    </span>
                    <strong className="tabular-nums" style={{ color: 'var(--qa-text)' }}>
                      {severityCounts[sev] ?? 0}
                    </strong>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Monitoring & Execution Trends */}
        <section className="qa-panel p-5" aria-labelledby="overview-trends-heading">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h2
                id="overview-trends-heading"
                className="text-base font-semibold"
                style={{ color: 'var(--qa-text)' }}
              >
                Monitoring &amp; Execution Trends
              </h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--qa-muted)' }}>
                Aggregated from uptime checks, runs, and test case executions
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('monitoring')}
              className="inline-flex items-center gap-1 text-xs font-semibold"
              style={{ color: 'var(--qa-primary)' }}
            >
              <span>Monitoring</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>

          {!parsedTrends ? (
            <div
              className="qa-panel-flat p-5 text-center text-xs"
              style={{ color: 'var(--qa-muted)' }}
            >
              Monitoring trend data is not available yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="qa-panel-flat p-3.5">
                <div className="text-[11px]" style={{ color: 'var(--qa-muted)' }}>
                  Uptime Checks
                </div>
                <div className="mt-1 text-lg font-semibold tabular-nums" style={{ color: 'var(--qa-text)' }}>
                  {parsedTrends.uptimeTotal === 0
                    ? 'Not measured'
                    : `${Math.round((parsedTrends.uptimeOk / parsedTrends.uptimeTotal) * 100)}% ok`}
                </div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--qa-subtle)' }}>
                  {parsedTrends.uptimeTotal === 0
                    ? 'No uptime probes recorded'
                    : `${parsedTrends.uptimeOk}/${parsedTrends.uptimeTotal} passed · avg ${parsedTrends.avgLatencyMs ?? 0} ms`}
                </div>
              </div>

              <div className="qa-panel-flat p-3.5">
                <div className="text-[11px]" style={{ color: 'var(--qa-muted)' }}>
                  Test Case Executions
                </div>
                {parsedTrends.caseExecutionsByStatus.length === 0 ? (
                  <>
                    <div className="mt-1 text-lg font-semibold" style={{ color: 'var(--qa-text)' }}>
                      Not measured
                    </div>
                    <div className="mt-1 text-[11px]" style={{ color: 'var(--qa-subtle)' }}>
                      No functional case executions yet
                    </div>
                  </>
                ) : (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {parsedTrends.caseExecutionsByStatus.map((row, idx) => (
                      <span key={row.status ?? idx} className="qa-badge">
                        {row.status ?? 'unknown'}: {row.cnt ?? 0}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="qa-panel-flat p-3.5 sm:col-span-2">
                <div className="text-[11px] mb-2" style={{ color: 'var(--qa-muted)' }}>
                  Runs by Status
                </div>
                {parsedTrends.runsByStatus.length === 0 ? (
                  <div className="text-xs" style={{ color: 'var(--qa-subtle)' }}>
                    No runs recorded yet.
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {parsedTrends.runsByStatus.map((row, idx) => (
                      <span
                        key={row.status ?? idx}
                        className={runStatusBadgeClass(row.status ?? '')}
                      >
                        <span>{row.status ?? 'unknown'}</span>
                        <strong className="tabular-nums">{row.cnt ?? 0}</strong>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Recent Runs Table */}
      <section className="qa-panel p-5" aria-labelledby="overview-runs-heading">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div>
            <h2
              id="overview-runs-heading"
              className="text-base font-semibold"
              style={{ color: 'var(--qa-text)' }}
            >
              Recent Runs
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--qa-muted)' }}>
              Select any run to inspect job execution, pages, and evidence artifacts
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('runs')}
            className="inline-flex items-center gap-1 text-xs font-semibold"
            style={{ color: 'var(--qa-primary)' }}
          >
            <span>All runs</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>

        {runs.length === 0 ? (
          <div className="qa-panel-flat p-6 text-center">
            <p className="text-sm" style={{ color: 'var(--qa-muted)' }}>
              No runs executed yet. Open Website Audits to configure and launch a real scan.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('run-builder')}
              className="qa-btn-primary mt-3"
            >
              <Play className="h-4 w-4" aria-hidden />
              <span>Start First Run</span>
            </button>
          </div>
        ) : (
          <div
            className="overflow-x-auto rounded-lg border"
            style={{ borderColor: 'var(--qa-border)' }}
          >
            <table className="w-full border-collapse text-left text-xs whitespace-nowrap">
              <thead>
                <tr
                  style={{
                    backgroundColor: 'var(--qa-surface-2)',
                    color: 'var(--qa-muted)',
                    borderBottom: '1px solid var(--qa-border)',
                  }}
                >
                  <th className="px-3.5 py-2.5 font-semibold">Project / Target</th>
                  <th className="px-3.5 py-2.5 font-semibold">Scope</th>
                  <th className="px-3.5 py-2.5 font-semibold">Status</th>
                  <th className="px-3.5 py-2.5 font-semibold">Created</th>
                  <th className="px-3.5 py-2.5 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--qa-border)' }}>
                {runs.slice(0, 8).map((r) => (
                  <tr key={r.id} style={{ borderColor: 'var(--qa-border)' }}>
                    <td className="px-3.5 py-3">
                      <div className="font-semibold" style={{ color: 'var(--qa-text)' }}>
                        {r.project_name}
                        {r.is_retest && (
                          <span className="qa-badge qa-badge--info ml-2">Retest</span>
                        )}
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--qa-muted)' }}>
                        {r.environment_name} · {r.base_url}
                      </div>
                    </td>
                    <td className="px-3.5 py-3" style={{ color: 'var(--qa-muted)' }}>
                      {r.scope_mode}
                    </td>
                    <td className="px-3.5 py-3">
                      <span className={runStatusBadgeClass(r.status)}>{r.status}</span>
                    </td>
                    <td className="px-3.5 py-3" style={{ color: 'var(--qa-muted)' }}>
                      {formatTimestamp(r.created_at)}
                    </td>
                    <td className="px-3.5 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => onSelectRun(r.id)}
                        className="qa-btn-secondary py-1 px-2.5 min-h-[28px] text-xs"
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function ProjectsView({
  projects,
  envsByProject,
  onNavigate,
  onCreateProject,
  onAuthorizeTarget,
}: ProjectsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [fixtureFilter, setFixtureFilter] = useState('all');

  // Create project form state
  const [name, setName] = useState('');
  const [projectType, setProjectType] = useState('web_app');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:13100');
  const [description, setDescription] = useState('');
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(true);
  const [creating, setCreating] = useState(false);

  // Target authorization state
  const [authTargetProjectId, setAuthTargetProjectId] = useState<string>('');
  const [authTargetEnvId, setAuthTargetEnvId] = useState<string>('');
  const [authTargetUrl, setAuthTargetUrl] = useState('');
  const [authTargetPrivate, setAuthTargetPrivate] = useState(true);
  const [authorizing, setAuthorizing] = useState(false);
  const [formNotice, setFormNotice] = useState<string | null>(null);

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return projects.filter((p) => {
      const envs = envsByProject[p.id] ?? [];
      const fixture = isFixtureProject(p, envs);
      if ((fixtureFilter === 'fixture' && !fixture) || (fixtureFilter === 'other' && fixture)) return false;
      const envMatch = envs.some(
        (e) =>
          e.base_url.toLowerCase().includes(q) ||
          e.name.toLowerCase().includes(q),
      );
      return (
        projectOptionLabel(p, envs).toLowerCase().includes(q) ||
        p.type.toLowerCase().includes(q) ||
        (p.description ?? '').toLowerCase().includes(q) ||
        envMatch
      );
    });
  }, [projects, envsByProject, searchQuery, fixtureFilter]);

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !baseUrl.trim()) return;
    setCreating(true);
    setFormNotice(null);
    try {
      await onCreateProject({
        name: name.trim(),
        type: projectType,
        baseUrl: baseUrl.trim(),
        description: description.trim(),
        allowPrivateNetwork,
      });
      setName('');
      setDescription('');
      setFormNotice('Project created and target environment registered.');
    } finally {
      setCreating(false);
    }
  }

  async function handleAuthorizeSubmit(e: React.FormEvent) {
    e.preventDefault();
    const targetPid = authTargetProjectId || projects[0]?.id || '';
    if (!targetPid || !authTargetUrl.trim()) return;
    setAuthorizing(true);
    setFormNotice(null);
    try {
      await onAuthorizeTarget({
        projectId: targetPid,
        environmentId: authTargetEnvId || undefined,
        baseUrl: authTargetUrl.trim(),
        allowPrivateNetwork: authTargetPrivate,
      });
      setAuthTargetUrl('');
      setAuthTargetEnvId('');
      setFormNotice('Target authorization updated.');
    } finally {
      setAuthorizing(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div
            className="text-[11px] font-bold uppercase tracking-wider"
            style={{ color: 'var(--qa-primary)' }}
          >
            Workspace / Projects
          </div>
          <h1
            className="mt-1 text-[28px] font-bold tracking-tight leading-tight"
            style={{ color: 'var(--qa-text)' }}
          >
            Projects &amp; Target Authorization
          </h1>
          <p className="mt-1 text-[13px]" style={{ color: 'var(--qa-muted)' }}>
            Manage tenant-isolated projects, environment origins, and local/private network target permissions.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('run-builder')}
          className="qa-btn-primary"
        >
          <Play className="h-4 w-4" aria-hidden />
          <span>New Test Run</span>
        </button>
      </div>

      {formNotice && (
        <div
          role="status"
          className="qa-panel-flat flex items-center gap-2 px-4 py-3 text-xs"
          style={{
            borderColor: 'color-mix(in srgb, var(--qa-success) 35%, var(--qa-border))',
            color: 'var(--qa-success)',
          }}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
          <span>{formNotice}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        {/* Left: Registered Projects */}
        <section className="qa-panel p-5 space-y-4" aria-labelledby="projects-list-heading">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2
                id="projects-list-heading"
                className="text-base font-semibold"
                style={{ color: 'var(--qa-text)' }}
              >
                Registered Projects ({projects.length})
              </h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--qa-muted)' }}>
                Click into runs or findings filtered by workspace context
              </p>
            </div>

            <select aria-label="Project type filter" className="qa-input w-auto text-xs" value={fixtureFilter} onChange={(event) => setFixtureFilter(event.target.value)}>
              <option value="all">All projects</option>
              <option value="fixture">Fixture projects</option>
              <option value="other">Other projects</option>
            </select>
            <div className="relative w-full sm:w-60">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
                style={{ color: 'var(--qa-subtle)' }}
                aria-hidden
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter projects or URLs..."
                aria-label="Filter projects"
                className="qa-input pl-8 py-1.5 text-xs"
              />
            </div>
          </div>

          {projects.length === 0 ? (
            <div className="qa-panel-flat p-6 text-center">
              <FolderKanban
                className="mx-auto mb-2 h-6 w-6"
                style={{ color: 'var(--qa-subtle)' }}
                aria-hidden
              />
              <h3 className="text-sm font-semibold" style={{ color: 'var(--qa-text)' }}>
                No projects yet
              </h3>
              <p className="mt-1 text-xs" style={{ color: 'var(--qa-muted)' }}>
                Create your first project and authorize a target URL using the form on the right.
              </p>
            </div>
          ) : filteredProjects.length === 0 ? (
            <div className="qa-panel-flat p-5 text-center text-xs" style={{ color: 'var(--qa-muted)' }}>
              No projects match the current filters.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredProjects.map((project) => {
                const envs = envsByProject[project.id] ?? [];
                return (
                  <article
                    key={project.id}
                    className="qa-panel-flat p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3
                            className="text-sm font-semibold truncate"
                            style={{ color: 'var(--qa-text)' }}
                          >
                            {project.name}
                          </h3>
                          <span className="qa-badge">{project.type}</span>
                          {isFixtureProject(project, envs) && <span className="qa-badge">Fixture</span>}
                        </div>
                        <p className="mt-1 text-xs text-[var(--qa-muted)]">
                          <span className="font-mono" title={project.id}>{project.id.slice(0, 8)}</span>
                          {project.created_at && <> · Created <time dateTime={project.created_at}>{project.created_at.slice(0, 10)}</time></>}
                        </p>
                        {project.description && (
                          <p className="mt-1 text-xs" style={{ color: 'var(--qa-muted)' }}>
                            {project.description}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => onNavigate('runs')}
                          className="qa-badge hover:opacity-85"
                        >
                          Runs: <strong className="tabular-nums">{project.run_count}</strong>
                        </button>
                        <button
                          type="button"
                          onClick={() => onNavigate('findings')}
                          className={
                            project.open_findings > 0
                              ? 'qa-badge qa-badge--warning hover:opacity-85'
                              : 'qa-badge hover:opacity-85'
                          }
                        >
                          Open findings:{' '}
                          <strong className="tabular-nums">{project.open_findings}</strong>
                        </button>
                      </div>
                    </div>

                    {/* Environments for project */}
                    <div className="space-y-1.5">
                      <div
                        className="text-[11px] font-semibold uppercase tracking-wide"
                        style={{ color: 'var(--qa-subtle)' }}
                      >
                        Environments ({envs.length})
                      </div>
                      {envs.length === 0 ? (
                        <div className="text-xs" style={{ color: 'var(--qa-muted)' }}>
                          No environments configured for this project.
                        </div>
                      ) : (
                        <ul className="space-y-1.5">
                          {envs.map((env) => (
                            <li
                              key={env.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
                              style={{
                                backgroundColor: 'var(--qa-surface)',
                                borderColor: 'var(--qa-border)',
                              }}
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <Globe
                                  className="h-3.5 w-3.5 shrink-0"
                                  style={{ color: 'var(--qa-primary)' }}
                                  aria-hidden
                                />
                                <span className="font-semibold" style={{ color: 'var(--qa-text)' }}>
                                  {env.name}
                                </span>
                                <span className="qa-badge">{env.kind}</span>
                                <span
                                  className="truncate font-mono text-[11px]"
                                  style={{ color: 'var(--qa-muted)' }}
                                >
                                  {env.base_url}
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                {env.allow_private_network ? (
                                  <span className="qa-badge qa-badge--success">
                                    <ShieldCheck className="h-3 w-3" aria-hidden />
                                    Private net authorized
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void onAuthorizeTarget({
                                        projectId: project.id,
                                        environmentId: env.id,
                                        baseUrl: env.base_url,
                                        allowPrivateNetwork: true,
                                      })
                                    }
                                    className="qa-btn-secondary py-1 px-2 min-h-[26px] text-[11px]"
                                  >
                                    Authorize Target
                                  </button>
                                )}
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => onNavigate('run-builder')}
                        className="qa-btn-secondary py-1 px-2.5 min-h-[30px] text-xs"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden />
                        <span>Run Audit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAuthTargetProjectId(project.id);
                          const firstEnv = envs[0];
                          setAuthTargetEnvId(firstEnv?.id ?? '');
                          setAuthTargetUrl(firstEnv?.base_url ?? '');
                        }}
                        className="qa-btn-secondary py-1 px-2.5 min-h-[30px] text-xs"
                      >
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
                        <span>Configure Target Auth</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Create Project & Target Authorization Forms */}
        <div className="space-y-4">
          <form
            onSubmit={handleCreateSubmit}
            className="qa-panel p-5 space-y-4"
            aria-labelledby="create-project-heading"
          >
            <div className="flex items-center gap-2">
              <Plus className="h-4 w-4" style={{ color: 'var(--qa-primary)' }} aria-hidden />
              <h2
                id="create-project-heading"
                className="text-base font-semibold"
                style={{ color: 'var(--qa-text)' }}
              >
                Create Project &amp; Environment
              </h2>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="qa-proj-name"
                className="block text-xs font-semibold"
                style={{ color: 'var(--qa-muted)' }}
              >
                Project Name
              </label>
              <input
                id="qa-proj-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My Web App"
                className="qa-input"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="qa-proj-type"
                  className="block text-xs font-semibold"
                  style={{ color: 'var(--qa-muted)' }}
                >
                  Project Type
                </label>
                <select
                  id="qa-proj-type"
                  value={projectType}
                  onChange={(e) => setProjectType(e.target.value)}
                  className="qa-input"
                >
                  <option value="web_app">Web Application</option>
                  <option value="api">API Service</option>
                  <option value="fullstack">Full-Stack</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="qa-proj-url"
                  className="block text-xs font-semibold"
                  style={{ color: 'var(--qa-muted)' }}
                >
                  Environment Base URL
                </label>
                <input
                  id="qa-proj-url"
                  required
                  type="url"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="http://127.0.0.1:13100"
                  className="qa-input"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="qa-proj-desc"
                className="block text-xs font-semibold"
                style={{ color: 'var(--qa-muted)' }}
              >
                Description (optional)
              </label>
              <input
                id="qa-proj-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Staging / local target description"
                className="qa-input"
              />
            </div>

            <label
              className="flex items-start gap-2.5 text-xs cursor-pointer"
              style={{ color: 'var(--qa-muted)' }}
            >
              <input
                type="checkbox"
                checked={allowPrivateNetwork}
                onChange={(e) => setAllowPrivateNetwork(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--qa-primary)]"
              />
              <span>Authorize local/private network target on local runner</span>
            </label>

            <button
              type="submit"
              disabled={creating}
              className="qa-btn-primary w-full"
            >
              {creating ? 'Creating Project...' : 'Create Project'}
            </button>
          </form>

          {/* Target Authorization Form */}
          <form
            onSubmit={handleAuthorizeSubmit}
            className="qa-panel p-5 space-y-4"
            aria-labelledby="authorize-target-heading"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4" style={{ color: 'var(--qa-warning)' }} aria-hidden />
              <h2
                id="authorize-target-heading"
                className="text-base font-semibold"
                style={{ color: 'var(--qa-text)' }}
              >
                Authorize Target Origin
              </h2>
            </div>

            <p className="text-xs" style={{ color: 'var(--qa-muted)' }}>
              Explicitly authorize an origin or private-network target before running discovery or audits.
            </p>

            <div className="space-y-1.5">
              <label
                htmlFor="qa-auth-project"
                className="block text-xs font-semibold"
                style={{ color: 'var(--qa-muted)' }}
              >
                Project
              </label>
              <select
                id="qa-auth-project"
                value={authTargetProjectId || projects[0]?.id || ''}
                onChange={(e) => {
                  const pid = e.target.value;
                  setAuthTargetProjectId(pid);
                  const first = (envsByProject[pid] ?? [])[0];
                  setAuthTargetEnvId(first?.id ?? '');
                  setAuthTargetUrl(first?.base_url ?? '');
                }}
                disabled={projects.length === 0}
                className="qa-input"
              >
                {projects.length === 0 ? (
                  <option value="">Create a project first</option>
                ) : (
                  projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {projectOptionLabel(p, envsByProject[p.id])}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="qa-auth-url"
                className="block text-xs font-semibold"
                style={{ color: 'var(--qa-muted)' }}
              >
                Target Base URL
              </label>
              <input
                id="qa-auth-url"
                type="url"
                required
                value={authTargetUrl}
                onChange={(e) => setAuthTargetUrl(e.target.value)}
                placeholder="http://127.0.0.1:13100"
                disabled={projects.length === 0}
                className="qa-input"
              />
            </div>

            <label
              className="flex items-start gap-2.5 text-xs cursor-pointer"
              style={{ color: 'var(--qa-muted)' }}
            >
              <input
                type="checkbox"
                checked={authTargetPrivate}
                onChange={(e) => setAuthTargetPrivate(e.target.checked)}
                disabled={projects.length === 0}
                className="mt-0.5 h-4 w-4 accent-[var(--qa-primary)]"
              />
              <span>Allow loopback / RFC1918 private network access on local runner</span>
            </label>

            <button
              type="submit"
              disabled={authorizing || projects.length === 0}
              className="qa-btn-secondary w-full"
            >
              {authorizing ? 'Authorizing...' : 'Authorize Target'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

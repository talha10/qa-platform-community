'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { fetchFindingsList } from '@/lib/findings';
import { projectOptionLabel, type ProjectIdentity } from '@/lib/project-identity';
import { APP_NAV_ITEMS, AppShell, type AppNavTab } from '@/components/AppShell';
import { OverviewView, ProjectsView } from '@/components/OverviewAndProjects';
import { CANONICAL_ENGINES, RunBuilderWizard } from '@/components/RunBuilderWizard';
import { AuditReportView } from '@/components/AuditReportView';
import { RunHistory } from '@/components/RunHistory';
import { FunctionalCaseForm } from '@/components/FunctionalCaseForm';
import type { RunBuilderAuthProfile } from '@/components/AuthProfilePicker';
import { FindingsTriageView } from '@/components/FindingsTriageView';
import {
  ApiAndDbView,
  CapabilitiesView,
  MonitoringView,
  SecurityAndPerfView,
} from '@/components/SpecializedModules';
import { OrganizationView } from '@/components/OrganizationView';

type NavTab = AppNavTab;

const DASHBOARD_ROUTES = new Set<string>([...APP_NAV_ITEMS.map((item) => item.id), 'db-checks']);

interface AuthInfo {
  userId: string;
  email: string;
  displayName: string;
  orgId: string;
  orgName: string;
  role: string;
}

interface Project extends ProjectIdentity {
  type: string;
  description: string;
  run_count: number;
  open_findings: number;
}

interface Environment {
  id: string;
  project_id: string;
  name: string;
  kind: string;
  base_url: string;
}

interface CapabilityEntry extends Record<string, unknown> {
  id: string;
  name: string;
  available: boolean;
  installedVersion: string | null;
  lastVerificationResult: string;
  auditBrowsers?: Array<'chromium' | 'firefox' | 'webkit'>;
  checkedAt?: string;
  installedStatus?: string;
}

interface RunSummary {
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

interface Finding {
  id: string;
  project_id: string;
  environment_id: string;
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

const isActive = (run: RunSummary) => ['queued', 'discovering', 'running', 'verifying'].includes(run.status);
const isOpen = (finding: Finding) => ['verified_open', 'reopened', 'candidate'].includes(finding.lifecycle);

const PHASE1_MODULES = [
  { id: 'playwright_health', label: 'Page & Browser Health (Playwright)' },
  { id: 'html_seo', label: 'HTML SEO Rules' },
  { id: 'broken_links', label: 'Broken Link Checker' },
  { id: 'axe_a11y', label: 'Accessibility (axe-core)' },
  { id: 'lighthouse', label: 'Lighthouse Local Lab' },
  { id: 'responsive_dom', label: 'Responsive DOM & Screenshots' },
  { id: 'sitespeed_perf', label: 'Sitespeed / HAR Waterfall & Budgets (Phase 2)' },
  { id: 'visual_regression', label: 'Visual Regression / Pixelmatch (Phase 2)' },
];

export default function DashboardPage() {
  const [auth, setAuth] = useState<AuthInfo | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);

  const [tab, setTab] = useState<NavTab>('overview');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [requestedEvidence, setRequestedEvidence] = useState<{ runId: string; artifactId: string } | null>(null);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const navigateTo = useCallback((next: NavTab) => {
    if (window.location.hash !== `#${next}`) window.history.pushState(null, '', `#${next}`);
    setTab(next);
  }, []);

  useEffect(() => {
    const readRoute = () => {
      const [route = '', query] = window.location.hash.slice(1).split('?', 2);
      setTab(DASHBOARD_ROUTES.has(route) ? route as NavTab : 'overview');
      setRequestedEvidence(null);
      if (route === 'runs' && query) {
        const link = new URLSearchParams(query);
        const runId = link.get('run');
        const artifactId = link.get('evidence');
        const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
        if (runId && uuid.test(runId)) {
          setSelectedRunId(runId);
          if (artifactId && uuid.test(artifactId)) setRequestedEvidence({ runId, artifactId });
        }
      }
    };
    readRoute();
    window.addEventListener('hashchange', readRoute);
    window.addEventListener('popstate', readRoute);
    return () => {
      window.removeEventListener('hashchange', readRoute);
      window.removeEventListener('popstate', readRoute);
    };
  }, []);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [projects, setProjects] = useState<Project[]>([]);
  const [envsByProject, setEnvsByProject] = useState<Record<string, Environment[]>>({});
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [workspaceStatus, setWorkspaceStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [findings, setFindings] = useState<Finding[]>([]);
  const [runners, setRunners] = useState<Array<Record<string, unknown>>>([]);

  // Project create form
  const [newProjName, setNewProjName] = useState('');
  const [newProjUrl, setNewProjUrl] = useState('http://127.0.0.1:13100');
  const [newProjPrivate, setNewProjPrivate] = useState(true);

  // Run Builder state
  const [rbProjectId, setRbProjectId] = useState('');
  const [rbEnvId, setRbEnvId] = useState('');
  const [rbScopeMode, setRbScopeMode] = useState('FULL_SITE');
  const [rbSeeds, setRbSeeds] = useState('http://127.0.0.1:13100/');
  const [rbMaxPages, setRbMaxPages] = useState(20);
  const [rbMaxDepth, setRbMaxDepth] = useState(4);
  const [rbModules, setRbModules] = useState<string[]>(['playwright_health', 'html_seo', 'broken_links', 'axe_a11y', 'responsive_dom']);
  const [rbProfiles, setRbProfiles] = useState<string[]>(['desktop-1920', 'mobile-390']);
  const [preflightResult, setPreflightResult] = useState<Record<string, unknown> | null>(null);

  // Findings selection for retest
  const [selectedFindingIds, setSelectedFindingIds] = useState<string[]>([]);

  // Functional tests and reviewed locator proposals
  const [suites, setSuites] = useState<Array<Record<string, unknown>>>([]);
  const [selectedSuiteId, setSelectedSuiteId] = useState<string | null>(null);
  const [caseAuthProfiles, setCaseAuthProfiles] = useState<RunBuilderAuthProfile[]>([]);
  const [caseAuthProfileId, setCaseAuthProfileId] = useState('');
  const [suiteCases, setSuiteCases] = useState<Array<Record<string, unknown>>>([]);
  const [caseHistory, setCaseHistory] = useState<{
    id: string;
    executions: Array<{ id: string; status: string; case_version: number; duration_ms: number; executed_at: string; auth_profile_id?: string }>;
    versions: Array<{ id: string; version: number; change_reason: string; created_at: string }>;
  } | null>(null);
  const [loadingCaseHistory, setLoadingCaseHistory] = useState(false);
  const [newSuiteName, setNewSuiteName] = useState('');
  const [healingProposals, setHealingProposals] = useState<Array<Record<string, unknown>>>([]);
  const [exportedSpec, setExportedSpec] = useState<string | null>(null);

  // Local monitoring
  const [schedules, setSchedules] = useState<Array<Record<string, unknown>>>([]);
  const [notifications, setNotifications] = useState<Array<Record<string, unknown>>>([]);
  const [trends, setTrends] = useState<Record<string, unknown> | null>(null);

  // Phase 4: API Testing, Load Testing, Security, RO DB Checks
  const [apiCollections, setApiCollections] = useState<Array<Record<string, unknown>>>([]);
  const [loadConfigs, setLoadConfigs] = useState<Array<Record<string, unknown>>>([]);
  const [loadRuns, setLoadRuns] = useState<Array<Record<string, unknown>>>([]);
  const [k6Status, setK6Status] = useState<Record<string, unknown> | null>(null);
  const [secTools, setSecTools] = useState<Array<Record<string, unknown>>>([]);
  const [secScans, setSecScans] = useState<Array<Record<string, unknown>>>([]);
  const [secFindings, setSecFindings] = useState<Array<Record<string, unknown>>>([]);
  const [dbChecksData, setDbChecksData] = useState<{ connections: Array<Record<string, unknown>>; checks: Array<Record<string, unknown>>; executions: Array<Record<string, unknown>> }>({ connections: [], checks: [], executions: [] });

  const [capRegistry, setCapRegistry] = useState<CapabilityEntry[]>([]);

  const workspace = auth ? auth.orgId + ':' + auth.userId : '';
  const [findingsLoading, setFindingsLoading] = useState(true);
  const [findingsError, setFindingsError] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const workspaceLoad = useRef(0);
  const previousWorkspace = useRef('');

  // Read run state first. A terminal run has committed its findings by the
  // time we fetch the list. Only the latest request may publish either result.
  const refreshAudit = useCallback(async (reason: 'view' | 'mutation' | 'watch' = 'view') => {
    if (!workspace || previousWorkspace.current !== workspace) return;
    pending.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setWatching(true);
    setFindingsError(null);
    if (reason !== 'watch') setFindingsLoading(true);
    try {
      const result = reason === 'mutation' ? null :
        await apiFetch<{ runs: RunSummary[] }>('/api/v1/runs', { signal });
      if (signal.aborted) return;
      const next = await fetchFindingsList<Finding>(new URLSearchParams(), signal, workspace);
      if (signal.aborted) return;
      if (result) setRuns(result.runs);
      setFindings(next);
    } catch (err) {
      if (!signal.aborted) setFindingsError(err instanceof Error ? err.message : 'Refresh failed.');
    } finally {
      if (!signal.aborted) {
        setWatching(false);
        setFindingsLoading(false);
        pending.current = null;
      }
    }
  }, [workspace]);
  const refreshFindings = useCallback(() => {
    void refreshAudit(findingsError ? 'view' : 'mutation');
  }, [refreshAudit, findingsError]);

  useEffect(() => {
    const changed = previousWorkspace.current !== workspace;
    previousWorkspace.current = workspace;
    if (changed) {
      pending.current?.abort();
      setFindings([]);
      setRuns([]);
      setFindingsError(null);
    }
    if (tab !== 'findings') setSelectedFindingId(null);
    if (workspace && (changed || tab === 'overview' || tab === 'findings' || tab === 'projects')) {
      void refreshAudit();
    }
  }, [workspace, tab, refreshAudit]);

  // The open report already watches its own execution. Only watch other
  // outstanding work, and stop as soon as the last active run settles.
  useEffect(() => {
    if (!workspace || watching || findingsError || findingsLoading ||
        !runs.some((run) => isActive(run) && !(tab === 'runs' && run.id === selectedRunId))) return;
    const timer = window.setTimeout(() => void refreshAudit('watch'), 4000);
    return () => window.clearTimeout(timer);
  }, [workspace, watching, findingsError, findingsLoading, runs, selectedRunId, tab, refreshAudit]);

  // Use the same tenant-wide snapshot for the sidebar, project cards and
  // Overview. Triage filters and multiple occurrences do not change it.
  const openByProject = new Map<string, number>();
  for (const finding of findings) {
    if (isOpen(finding)) openByProject.set(finding.project_id, (openByProject.get(finding.project_id) ?? 0) + 1);
  }
  const projectSummaries = projects.map((project) => ({
    ...project, open_findings: openByProject.get(project.id) ?? 0,
  }));

  const loadAll = useCallback(async () => {
    const request = ++workspaceLoad.current;
    try {
      const [pRes, sRes, hRes, schRes, notifRes, trRes, apiColRes, ldRes, secScanRes, dbRes, regRes] = await Promise.all([
        apiFetch<{ projects: Project[] }>('/api/v1/projects'),
        apiFetch<{ suites: Array<Record<string, unknown>> }>('/api/v1/test-suites'),
        apiFetch<{ proposals: Array<Record<string, unknown>> }>('/api/v1/healing-proposals'),
        apiFetch<{ schedules: Array<Record<string, unknown>> }>('/api/v1/schedules'),
        apiFetch<{ notifications: Array<Record<string, unknown>> }>('/api/v1/notifications'),
        apiFetch<Record<string, unknown>>('/api/v1/monitoring/trends'),
        apiFetch<{ collections: Array<Record<string, unknown>> }>('/api/v1/api-collections'),
        apiFetch<{ configs: Array<Record<string, unknown>>; runs: Array<Record<string, unknown>> }>('/api/v1/load-tests/configs'),
        apiFetch<{ scans: Array<Record<string, unknown>>; findings: Array<Record<string, unknown>> }>('/api/v1/security/scans'),
        apiFetch<{ connections: Array<Record<string, unknown>>; checks: Array<Record<string, unknown>>; executions: Array<Record<string, unknown>> }>('/api/v1/db-checks'),
        apiFetch<{ registry: CapabilityEntry[]; runners: Array<Record<string, unknown>>; tools: Array<Record<string, unknown>> }>('/api/v1/capabilities/registry'),
      ]);
      if (request !== workspaceLoad.current) return;
      setRunners(regRes.runners);
      setSuites(sRes.suites);
      setHealingProposals(hRes.proposals);
      setSchedules(schRes.schedules);
      setNotifications(notifRes.notifications);
      setTrends(trRes);
      setApiCollections(apiColRes.collections);
      setLoadConfigs(ldRes.configs);
      setLoadRuns(ldRes.runs);
      const loadCapability = regRes.registry.find((entry) => entry.id === 'k6_load');
      setK6Status(loadCapability ? { available: loadCapability.available, version: loadCapability.installedVersion,
        reason: loadCapability.lastVerificationResult, prerequisite: loadCapability.installPrerequisites, checkedAt: loadCapability.checkedAt } : null);
      setSecTools(regRes.tools);
      setSecScans(secScanRes.scans);
      setSecFindings(secScanRes.findings);
      setDbChecksData(dbRes);
      setCapRegistry(regRes.registry);

      const envMap = Object.fromEntries(await Promise.all(pRes.projects.map(async (project) => {
        const { environments } = await apiFetch<{ environments: Environment[] }>(`/api/v1/projects/${project.id}/environments`);
        return [project.id, environments] as const;
      })));
      if (request !== workspaceLoad.current) return;
      // Publish the project list and its authorization choices in the same render.
      setProjects(pRes.projects);
      setEnvsByProject(envMap);
      setWorkspaceStatus('ready');

      if (pRes.projects[0] && !rbProjectId) {
        const firstProj = pRes.projects[0];
        setRbProjectId(firstProj.id);
        const firstEnv = envMap[firstProj.id]?.[0];
        if (firstEnv) {
          setRbEnvId(firstEnv.id);
          setRbSeeds((prev) => (prev === 'http://127.0.0.1:13100/' ? `${firstEnv.base_url.replace(/\/$/, '')}/` : prev));
        }
      }
    } catch (err) {
      if (request !== workspaceLoad.current) return;
      setWorkspaceStatus('unavailable');
      setErrorBanner((err as Error).message);
    }
  }, [rbProjectId]);

  useEffect(() => {
    apiFetch<{ auth: AuthInfo }>('/api/v1/auth/me')
      .then((res) => {
        setAuth(res.auth);
        setAuthLoading(false);
        void loadAll();
      })
      .catch(() => {
        setAuth(null);
        setAuthLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sessionEvents = useRef<BroadcastChannel | null>(null);
  const invalidateSession = useCallback(() => {
    pending.current?.abort();
    previousWorkspace.current = '';
    workspaceLoad.current++;
    setAuth(null);
    setFindings([]);
    setSelectedFindingId(null);
    setSelectedRunId(null);
    window.location.replace('/');
  }, []);

  useEffect(() => {
    // Cookies are shared between tabs. No user data goes through this channel.
    const events = new BroadcastChannel('qa-community-session');
    sessionEvents.current = events;
    events.onmessage = invalidateSession;
    return () => {
      sessionEvents.current = null;
      events.close();
      pending.current?.abort();
      workspaceLoad.current++;
    };
  }, [invalidateSession]);

  function announceSessionChange() {
    sessionEvents.current?.postMessage('changed');
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError(null);
    try {
      await apiFetch('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      const me = await apiFetch<{ auth: AuthInfo }>('/api/v1/auth/me');
      setLoginPassword('');
      announceSessionChange();
      setAuth(me.auth);
      await loadAll();
    } catch (err) {
      setLoginError((err as Error).message);
    }
  }

  async function handleLogout() {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
      announceSessionChange();
      invalidateSession();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Could not sign out. Please try again.');
    }
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    setErrorBanner(null);
    try {
      await apiFetch('/api/v1/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: newProjName,
          type: 'web_app',
          baseUrl: newProjUrl,
          allowPrivateNetwork: newProjPrivate,
        }),
      });
      setNewProjName('');
      await loadAll();
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  }

  function buildRunPayload() {
    const seeds = rbSeeds
      .split(/\r?\n|,/)
      .map((s) => s.trim())
      .filter(Boolean);
    const env = (envsByProject[rbProjectId] ?? []).find((e) => e.id === rbEnvId);
    const origin = env ? new URL(env.base_url).origin : seeds[0] ? new URL(seeds[0]).origin : 'http://127.0.0.1:13100';

    const browserProfiles = [];
    if (rbProfiles.includes('desktop-1920')) {
      browserProfiles.push({
        id: 'desktop-1920',
        name: 'Desktop Chromium 1920x1080',
        browser: 'chromium',
        viewport: { width: 1920, height: 1080 },
        isMobile: false,
        deviceScaleFactor: 1,
        emulationLabel: 'emulated',
      });
    }
    if (rbProfiles.includes('mobile-390')) {
      browserProfiles.push({
        id: 'mobile-390',
        name: 'Mobile Chromium 390x844',
        browser: 'chromium',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        deviceScaleFactor: 2,
        emulationLabel: 'emulated',
      });
    }

    return {
      projectId: rbProjectId,
      environmentId: rbEnvId,
      profileName: `phase1_${rbScopeMode.toLowerCase()}`,
      scope: {
        mode: rbScopeMode,
        seeds,
        selectedPageUrls: rbScopeMode === 'URL_LIST' ? seeds : [],
        allowedOrigins: [origin],
        maxPages: rbMaxPages,
        maxDepth: rbMaxDepth,
      },
      modules: rbModules,
      browserProfiles,
    };
  }

  async function handlePreflight() {
    setErrorBanner(null);
    try {
      const res = await apiFetch<Record<string, unknown>>('/api/v1/runs/preflight', {
        method: 'POST',
        body: JSON.stringify(buildRunPayload()),
      });
      setPreflightResult(res);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  }

  async function handleStartRun() {
    setErrorBanner(null);
    try {
      const res = await apiFetch<{ run: { id: string } }>('/api/v1/runs', {
        method: 'POST',
        body: JSON.stringify(buildRunPayload()),
      });
      setSelectedRunId(res.run.id);
      navigateTo('runs');
      await refreshAudit();
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  }

  async function handleRetestSelected() {
    if (selectedFindingIds.length === 0) return;
    setErrorBanner(null);
    try {
      const res = await apiFetch<{ run: { id: string } }>('/api/v1/findings/retest', {
        method: 'POST',
        body: JSON.stringify({ findingIds: selectedFindingIds }),
      });
      setSelectedFindingIds([]);
      setSelectedRunId(res.run.id);
      navigateTo('runs');
      await refreshAudit();
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  }

  if (authLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <p className="text-slate-400">Checking session...</p>
      </main>
    );
  }

  if (!auth) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900 p-8 shadow-xl">
          <h1 className="text-2xl font-semibold text-white">QA Platform Sign In</h1>
          <p className="mt-1 text-sm text-slate-400">Local-first quality engineering workspace.</p>
          {loginError && (
            <div role="alert" className="mt-4 rounded-lg border border-red-800 bg-red-950/60 p-3 text-sm text-red-200">
              {loginError}
            </div>
          )}
          <form onSubmit={handleLogin} className="mt-6 space-y-4">
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-slate-300">
                Email
              </label>
              <input
                id="email"
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="maintainer@example.test"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="password" className="block text-sm font-medium text-slate-300">
                Password
              </label>
              <input
                id="password"
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-sky-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-400"
            >
              Sign In
            </button>
          </form>
        </div>
      </main>
    );
  }

  return (
    <AppShell
      activeTab={tab}
      onSelectTab={navigateTo}
      onNewRun={() => navigateTo('run-builder')}
      onSignOut={handleLogout}
      user={{
        displayName: auth.displayName,
        role: auth.role,
        email: auth.email,
        orgName: auth.orgName,
      }}
      counts={{
        projects: projects.length,
        runs: runs.length,
        findings: findingsLoading || findingsError ? undefined : findings.filter(isOpen).length,
      }}
      runnerHealth={workspaceStatus === 'ready' ? {
        online: runners.filter((r) => String(r.status).toLowerCase() === 'online').length,
        total: runners.length,
      } : undefined}
    >
      {tab !== 'overview' && tab !== 'projects' && <div className="mb-4 flex items-center justify-between">
        <h1 className="text-[28px] font-bold tracking-tight text-[var(--qa-text)]">
          {APP_NAV_ITEMS.find((item) => item.id === tab)?.label ?? 'Read-only Database Checks'}
        </h1>
        {tab !== 'findings' && <button
          type="button"
          onClick={() => tab === 'runs' ? void refreshAudit() : void loadAll()}
          className="qa-btn-secondary inline-flex items-center gap-1.5 text-xs"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>}
      </div>}

      {errorBanner && (
        <div role="alert" className="mb-4 rounded-lg border border-red-800 bg-red-950/60 p-3 text-sm text-red-200">
          {errorBanner}
        </div>
      )}

      {['functional', 'api-testing', 'db-checks', 'security', 'load-testing', 'monitoring'].includes(tab) && projects.length > 0 && (
        <fieldset className="qa-panel mb-4 flex flex-wrap gap-3 p-3">
          <legend className="px-1 text-xs font-semibold">Workspace target</legend>
          <label className="min-w-0 flex-1 text-xs">Workspace project
            <select className="qa-input block w-full" value={rbProjectId} onChange={(event) => {
              const id = event.target.value;
              setRbProjectId(id);
              setRbEnvId(envsByProject[id]?.[0]?.id ?? '');
            }}>
              {projects.map((project) => <option key={project.id} value={project.id}>{projectOptionLabel(project, envsByProject[project.id])}</option>)}
            </select>
          </label>
          <label className="min-w-0 flex-1 text-xs">Workspace environment
            <select className="qa-input block w-full" value={rbEnvId} onChange={(event) => setRbEnvId(event.target.value)}>
              {(envsByProject[rbProjectId] ?? []).length === 0 && <option value="">No authorized environments</option>}
              {(envsByProject[rbProjectId] ?? []).map((environment) => <option key={environment.id} value={environment.id}>
                {environment.name} · {environment.base_url} · {environment.id.slice(0, 8)}
              </option>)}
            </select>
          </label>
        </fieldset>
      )}

      {tab === 'overview' && workspaceStatus !== 'ready' && <section aria-labelledby="overview-heading" className="qa-panel space-y-3 p-5">
        <h1 id="overview-heading" className="text-[28px] font-bold tracking-tight">Quality Engineering Overview</h1>
        <p role="status">{workspaceStatus === 'loading' ? 'Loading workspace metrics…' : 'Workspace metrics unavailable.'}</p>
        {workspaceStatus === 'unavailable' && <button type="button" className="qa-btn-secondary" onClick={() => void loadAll()}>Retry</button>}
      </section>}
      {(tab === 'overview' || tab === 'projects') && workspaceStatus === 'ready' && (findingsLoading || findingsError) && (
        <section className="qa-panel space-y-3 p-5">
          <h1>{tab === 'overview' ? 'Quality Engineering Overview' : 'Projects'}</h1>
          {findingsLoading ? <p role="status">Loading findings…</p> : <>
            <p role="alert">Could not load findings. {findingsError}</p>
            <button className="qa-btn-secondary" type="button" onClick={() => void refreshAudit()}>Retry findings</button>
          </>}
        </section>
      )}
      {tab === 'overview' && workspaceStatus === 'ready' && !findingsLoading && !findingsError && (
        <OverviewView
          projects={projects}
          runs={runs}
          findings={findings}
          runners={runners}
          trends={trends}
          envsByProject={envsByProject}
          onNavigate={navigateTo}
          onSelectRun={(runId) => {
            setSelectedRunId(runId);
            navigateTo('runs');
          }}
        />
      )}

      {tab === 'projects' && !(workspaceStatus === 'ready' && (findingsLoading || findingsError)) && (
        <ProjectsView
          projects={projectSummaries}
          envsByProject={envsByProject}
          onNavigate={navigateTo}
          onCreateProject={async (input) => {
            const created = await apiFetch<{ project: Project; environment: Environment }>('/api/v1/projects', {
              method: 'POST',
              body: JSON.stringify({
                name: input.name,
                type: input.type,
                baseUrl: input.baseUrl,
                allowPrivateNetwork: input.allowPrivateNetwork,
              }),
            });
            await loadAll();
            setRbProjectId(created.project.id);
            setRbEnvId(created.environment.id);
          }}
          onAuthorizeTarget={async (input) => {
            await apiFetch('/api/v1/target-authorizations', {
              method: 'POST',
              body: JSON.stringify(input),
            });
            await loadAll();
          }}
        />
      )}

      {tab === 'run-builder' && workspaceStatus !== 'ready' && (
        <section aria-label="Audit setup status" className="qa-panel space-y-3 p-5">
          <p role="status">{workspaceStatus === 'loading'
            ? 'Loading projects and authorized environments…'
            : 'Projects and authorized environments are unavailable.'}</p>
          {workspaceStatus === 'unavailable' && (
            <button type="button" className="qa-btn-secondary" onClick={() => void loadAll()}>Retry</button>
          )}
        </section>
      )}
      {tab === 'run-builder' && workspaceStatus === 'ready' && (
        <RunBuilderWizard
          projects={projects}
          environmentsByProject={envsByProject}
          capabilities={capRegistry.map((entry) => ({
            id: entry.id,
            name: entry.name,
            state: (entry.auditBrowsers ? entry.auditBrowsers.length > 0 : entry.available) ? 'available' : 'unavailable',
            auditBrowsers: entry.auditBrowsers,
            checkedAt: entry.checkedAt,
            version: entry.installedVersion,
            reason: entry.lastVerificationResult,
          }))}
          initialProjectId={rbProjectId}
          initialEnvironmentId={rbEnvId}
          onRunCreated={(runId) => {
            setSelectedRunId(runId);
            navigateTo('runs');
            void refreshAudit();
          }}
          onNavigateToProjects={() => navigateTo('projects')}
          onError={(msg) => setErrorBanner(msg)}
        />
      )}

      {tab === 'runs' && (
        <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(15rem,19rem)_minmax(0,1fr)]">
          <RunHistory selectedRunId={selectedRunId} onSelect={(runId) => { setSelectedRunId(runId); setRequestedEvidence(null); }}
            projects={projects.map((project) => ({ id: project.id, name: projectOptionLabel(project, envsByProject[project.id]) }))}
            engines={CANONICAL_ENGINES.map(({ id, label }) => ({ id, name: label }))}
            revision={runs} />
          <div className="min-w-0">
            <AuditReportView
              runId={selectedRunId}
              capabilities={capRegistry}
              initialArtifactId={requestedEvidence?.runId === selectedRunId ? requestedEvidence?.artifactId : undefined}
              onRunSettled={() => void refreshAudit()}
              onSelectFinding={(id) => { setSelectedFindingId(id); navigateTo('findings'); }}
              onError={setErrorBanner}
            />
          </div>
        </div>
      )}

      {tab === 'findings' && (
        <FindingsTriageView
          key={workspace}
          workspace={workspace}
          findingsLoading={findingsLoading}
          findingsError={findingsError}
          findings={findings}
          projects={projects.map((project) => ({ id: project.id, name: projectOptionLabel(project, envsByProject[project.id]) }))}
          runs={runs}
          initialSelectedFindingId={selectedFindingId}
          onRetestStarted={(runId) => {
            setSelectedRunId(runId);
            navigateTo('runs');
            void refreshAudit();
          }}
          onFindingsUpdated={refreshFindings}
          onBackgroundChange={() => void refreshAudit()}
          onError={setErrorBanner}
        />
      )}
        {tab === 'functional' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
                <h2 className="text-sm font-semibold text-white">Test Suites ({suites.length})</h2>
                <div className="flex gap-2">
                  <input
                    value={newSuiteName}
                    onChange={(e) => setNewSuiteName(e.target.value)}
                    placeholder="New Suite Name"
                    className="flex-1 rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (!newSuiteName || !rbProjectId || !rbEnvId) return;
                      await apiFetch('/api/v1/test-suites', {
                        method: 'POST',
                        body: JSON.stringify({ projectId: rbProjectId, environmentId: rbEnvId, name: newSuiteName }),
                      });
                      setNewSuiteName('');
                      await loadAll();
                    }}
                    className="rounded bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
                  >
                    Create Suite
                  </button>
                </div>
                <div className="space-y-2">
                  {suites.map((s) => (
                    <button
                      key={String(s.id)}
                      type="button"
                      onClick={async () => {
                        setSelectedSuiteId(String(s.id));
                        setCaseAuthProfileId('');
                        setCaseAuthProfiles([]);
                        const query = new URLSearchParams({ projectId: String(s.project_id), environmentId: String(s.environment_id) });
                        try {
                          const [cRes, pRes] = await Promise.all([
                            apiFetch<{ cases: Array<Record<string, unknown>> }>(`/api/v1/test-suites/${String(s.id)}/cases`),
                            apiFetch<{ profiles: RunBuilderAuthProfile[] }>(`/api/v1/auth-profiles?${query}`),
                          ]);
                          setSuiteCases(cRes.cases);
                          setCaseAuthProfiles(pRes.profiles);
                        } catch (error) {
                          setErrorBanner(error instanceof Error ? error.message : 'Could not load the suite.');
                        }
                      }}
                      className={`w-full rounded border p-3 text-left text-xs ${
                        selectedSuiteId === String(s.id) ? 'border-sky-500 bg-sky-950/30' : 'border-slate-800 bg-slate-950'
                      }`}
                    >
                      <div className="font-medium text-white">{String(s.name)}</div>
                      <div className="text-slate-400">{String(s.case_count)} case(s) • {String(s.base_url)}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3">
                <h2 className="text-sm font-semibold text-white">Test Cases &amp; Playwright Export</h2>
                {selectedSuiteId && caseAuthProfiles.length > 0 && <label className="block text-xs">Functional execution profile
                  <select className="qa-input block w-full" value={caseAuthProfileId} onChange={(event) => setCaseAuthProfileId(event.target.value)}>
                    <option value="">Anonymous</option>
                    {caseAuthProfiles.filter((profile) => !profile.revokedAt && Date.parse(profile.expiresAt) > Date.now()).map((profile) =>
                      <option key={profile.id} value={profile.id}>{profile.name} · read-only pages</option>)}
                  </select>
                </label>}
                {selectedSuiteId && <FunctionalCaseForm key={selectedSuiteId} suiteId={selectedSuiteId} onCreated={async () => {
                  const response = await apiFetch<{ cases: Array<Record<string, unknown>> }>(`/api/v1/test-suites/${selectedSuiteId}/cases`);
                  setSuiteCases(response.cases);
                  await loadAll();
                }} />}
                {!selectedSuiteId ? (
                  <p className="text-xs text-slate-400">Select a suite to inspect, execute, or export Playwright TypeScript specs.</p>
                ) : suiteCases.length === 0 ? (
                  <p className="text-xs text-slate-400">This suite has no saved test cases.</p>
                ) : (
                  <div className="space-y-2">
                    {suiteCases.map((tc) => (
                      <div key={String(tc.id)} className="rounded border border-slate-800 bg-slate-950 p-3 text-xs space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-white">{String(tc.title)}</span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px]">{String(tc.provenance)}</span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              const out = await apiFetch<{ execution: { status: string; error_message?: string } }>(
                                `/api/v1/test-cases/${String(tc.id)}/run`,
                                { method: 'POST', ...(caseAuthProfileId && { body: JSON.stringify({ authProfileId: caseAuthProfileId }) }) },
                              );
                              setErrorBanner(`Case execution: ${out.execution.status}${out.execution.error_message ? ` (${out.execution.error_message})` : ''}`);
                              await loadAll();
                            }}
                            className="rounded bg-emerald-700 px-2.5 py-1 text-white hover:bg-emerald-600"
                          >
                            Execute
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const spec = await apiFetch<string>(`/api/v1/test-cases/${String(tc.id)}/export-playwright`);
                              setExportedSpec(spec);
                            }}
                            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
                          >
                            Export .spec.ts
                          </button>
                          <button type="button" className="qa-btn-secondary" disabled={loadingCaseHistory} onClick={async () => {
                            const id = String(tc.id);
                            setLoadingCaseHistory(true);
                            setCaseHistory(null);
                            try {
                              type History = NonNullable<typeof caseHistory>;
                              const [executions, versions] = await Promise.all([
                                apiFetch<Pick<History, 'executions'>>(`/api/v1/test-cases/${id}/executions`),
                                apiFetch<Pick<History, 'versions'>>(`/api/v1/test-cases/${id}/versions`),
                              ]);
                              setCaseHistory({ id, ...executions, ...versions });
                            } catch (error) {
                              setErrorBanner((error as Error).message);
                            } finally {
                              setLoadingCaseHistory(false);
                            }
                          }}>Case history</button>
                        </div>
                        {caseHistory?.id === String(tc.id) && <section aria-label="Test case history" className="space-y-2">
                          <h3 className="font-semibold">Recent executions</h3>
                          {caseHistory.executions.length === 0 && <p>No recorded executions.</p>}
                          <ul className="space-y-1">{caseHistory.executions.map((execution) => <li key={execution.id}>
                            {execution.status} · revision {execution.case_version} · {execution.duration_ms} ms · {new Date(execution.executed_at).toLocaleString()}{execution.auth_profile_id ? ` · Profile ${execution.auth_profile_id.slice(0, 8)}` : ''}
                          </li>)}</ul>
                          <h3 className="font-semibold">Retained revisions</h3>
                          {caseHistory.versions.length === 0 && <p>No earlier revision snapshots.</p>}
                          <ul className="space-y-1">{caseHistory.versions.map((version) => <li key={version.id}>
                            Revision {version.version} · {version.change_reason || 'Saved revision'} · {new Date(version.created_at).toLocaleString()}
                          </li>)}</ul>
                        </section>}
                      </div>
                    ))}
                  </div>
                )}
                {exportedSpec && (
                  <pre className="overflow-x-auto rounded border border-slate-700 bg-slate-950 p-3 text-xs text-emerald-300">
                    {exportedSpec}
                  </pre>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
              <h2 className="text-sm font-semibold text-white">Self-Healing Proposals (Assertions Preserved)</h2>
              {healingProposals.length === 0 ? (
                <p className="mt-2 text-xs text-slate-400">No locator healing proposals pending.</p>
              ) : (
                <div className="mt-3 space-y-2">
                  {healingProposals.map((hp) => (
                    <div key={String(hp.id)} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 p-3 text-xs">
                      <div>
                        <div className="text-white">
                          <code>{String(hp.old_locator)}</code> → <code className="text-emerald-400">{String(hp.proposed_locator)}</code>
                        </div>
                        <div className="text-slate-400">{String(hp.semantic_rationale)} ({String(hp.status)})</div>
                      </div>
                      <div className="flex gap-2">
                        {hp.status === 'proposed' && (
                          <>
                            <button
                              type="button"
                              onClick={async () => {
                                await apiFetch(`/api/v1/healing-proposals/${String(hp.id)}/decision`, {
                                  method: 'POST',
                                  body: JSON.stringify({ decision: 'approved' }),
                                });
                                await loadAll();
                              }}
                              className="rounded bg-sky-600 px-2.5 py-1 text-white"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await apiFetch(`/api/v1/healing-proposals/${String(hp.id)}/decision`, {
                                  method: 'POST',
                                  body: JSON.stringify({ decision: 'rejected' }),
                                });
                                await loadAll();
                              }}
                              className="rounded bg-slate-800 px-2.5 py-1 text-slate-300"
                            >
                              Reject
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

      {(tab === 'api-testing' || tab === 'db-checks') && (
        <ApiAndDbView
          projectId={rbProjectId || projects[0]?.id || ''}
          environmentId={rbEnvId || envsByProject[rbProjectId || projects[0]?.id || '']?.[0]?.id || ''}
          collections={apiCollections}
          dbChecksData={dbChecksData}
          onRefresh={loadAll}
          initialSection={tab === 'db-checks' ? 'db' : 'api'}
        />
      )}

      {(tab === 'security' || tab === 'load-testing') && (
        <SecurityAndPerfView
          projectId={rbProjectId || projects[0]?.id || ''}
          environmentId={rbEnvId || envsByProject[rbProjectId || projects[0]?.id || '']?.[0]?.id || ''}
          tools={secTools}
          scans={secScans}
          findings={secFindings}
          k6Status={k6Status}
          loadConfigs={loadConfigs}
          loadRuns={loadRuns}
          onRefresh={loadAll}
          section={tab === 'load-testing' ? 'performance' : 'security'}
          onSectionChange={(section) => navigateTo(section === 'security' ? 'security' : 'load-testing')}
          onOpenAudits={() => navigateTo('run-builder')}
          onOpenReports={() => navigateTo('runs')}
        />
      )}

      {tab === 'monitoring' && (
        <MonitoringView
          projectId={rbProjectId || projects[0]?.id || ''}
          environmentId={rbEnvId || envsByProject[rbProjectId || projects[0]?.id || '']?.[0]?.id || ''}
          trends={trends}
          schedules={schedules}
          notifications={notifications}
          onRefresh={loadAll}
        />
      )}
      {tab === 'organization' && (
        <OrganizationView name={auth.orgName} email={auth.email} role={auth.role} />
      )}

      {tab === 'capabilities' && (
        <CapabilitiesView
          capRegistry={capRegistry}
          runners={runners}
        />
      )}
    </AppShell>
  );
}

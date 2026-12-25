'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Globe,
  Layers,
  Monitor,
  Play,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { projectOptionLabel, type ProjectIdentity } from '@/lib/project-identity';
import { InventorySelection } from './InventorySelection';
import { AuthProfilePicker } from './AuthProfilePicker';

export type WizardScopeMode =
  | 'HOME_ONLY'
  | 'EXACT_URL'
  | 'URL_LIST'
  | 'SITEMAP'
  | 'FULL_SITE'
  | 'INVENTORY_SELECTION'
  | 'AUTHENTICATED';

export type WizardPreset = 'quick' | 'comprehensive' | 'custom';

export type BrowserEngine = 'chromium' | 'firefox' | 'webkit';
export type ViewportKey = 'desktop' | 'desktop-1440' | 'tablet' | 'mobile';

export interface RunBuilderProject extends ProjectIdentity {
  type?: string;
}

export interface RunBuilderEnvironment {
  id: string;
  project_id: string;
  name: string;
  kind: string;
  base_url: string;
}

export interface RunBuilderCapability {
  id: string;
  name: string;
  phase?: number;
  state: string;
  version?: string | null;
  reason?: string | null;
  auditBrowsers?: BrowserEngine[];
  checkedAt?: string;
}

export interface DiscoveryPreviewPage {
  url: string;
  source?: string;
  status: 'normalized' | 'excluded' | 'invalid';
  reason?: string;
}

export interface BrowserProfileSelection {
  id: string;
  name: string;
  browser: BrowserEngine;
  viewport: { width: number; height: number };
  orientation: 'portrait' | 'landscape';
  isMobile: boolean;
  deviceScaleFactor: number;
  emulationLabel: string;
}

export interface RunBuilderConfig {
  projectId: string;
  environmentId: string;
  authProfileRef: string;
  scopeMode: WizardScopeMode;
  seedUrl: string;
  urlListText: string;
  sitemapUrl: string;
  selectionInventoryId: string | null;
  selectedInventoryUrls: string[];
  maxPages: number;
  maxDepth: number;
  allowedPaths: string;
  excludePatterns: string;
  respectRobotsTxt: boolean;
  checkExternalLinks: boolean;
  modules: string[];
  selectedMatrixKeys: string[];
  concurrency: number;
  navigationTimeoutMs: number;
}

export interface PreflightResult {
  valid: boolean;
  invalidSeeds?: Array<{ url: string; reason: string }>;
  issues?: Array<{ code: string; message: string; moduleId?: string; profileId?: string }>;
  resourceChecks?: Array<{ label: string; required: number; available: number }>;
  estimatedMaxPageChecks?: number;
  privateNetworkWarning?: string | null;
  preflightToken?: string;
  expiresAt?: string;
}

export interface RunBuilderWizardProps {
  projects: RunBuilderProject[];
  environmentsByProject: Record<string, RunBuilderEnvironment[]>;
  capabilities?: RunBuilderCapability[];
  initialProjectId?: string;
  initialEnvironmentId?: string;
  onRunCreated?: (runId: string) => void;
  onNavigateToProjects?: () => void;
  onError?: (message: string) => void;
}

interface CanonicalEngineMeta {
  id: string;
  label: string;
  description: string;
  category: string;
  capabilityId?: string;
  requiresBrowser?: boolean;
  note?: string;
}

export const CANONICAL_ENGINES: CanonicalEngineMeta[] = [
  {
    id: 'playwright_health',
    label: 'Page & Browser Health',
    description: 'Detects HTTP 4xx/5xx, uncaught page errors, console errors, and failed network requests.',
    category: 'Browser Health',
    capabilityId: 'playwright_health',
    requiresBrowser: true,
  },
  {
    id: 'html_seo',
    label: 'HTML SEO Rules',
    description: 'Checks title, meta description, canonical link, heading hierarchy, and indexability directives.',
    category: 'SEO',
    capabilityId: 'html_seo',
    requiresBrowser: false,
  },
  {
    id: 'broken_links',
    label: 'Broken Link Checker',
    description: 'Validates internal and optional external links, redirect chains, and asset status codes.',
    category: 'Links & Assets',
    capabilityId: 'broken_links',
    requiresBrowser: false,
  },
  {
    id: 'axe_a11y',
    label: 'Accessibility (axe-core)',
    description: 'Runs deterministic WCAG rules via axe-core with selector and node evidence.',
    category: 'Accessibility',
    capabilityId: 'axe_a11y',
    requiresBrowser: true,
  },
  {
    id: 'lighthouse',
    label: 'Lighthouse Local Lab',
    description: 'Measures local lab Performance, Accessibility, SEO, and Best Practices scores and Web Vitals.',
    category: 'Performance',
    capabilityId: 'lighthouse',
    requiresBrowser: true,
    note: 'Runs on Chromium profiles only.',
  },
  {
    id: 'responsive_dom',
    label: 'Responsive DOM & Screenshots',
    description: 'Captures viewport screenshots and checks horizontal overflow across configured viewports.',
    category: 'Responsive',
    capabilityId: 'responsive_dom',
    requiresBrowser: true,
  },
  {
    id: 'playwright_cdp_har',
    label: 'Playwright CDP / HAR Capture',
    description: 'Captures genuine Chromium DevTools Protocol HAR waterfall, TTFB, and resource timings.',
    category: 'Performance',
    capabilityId: 'playwright_cdp_har',
    requiresBrowser: true,
    note: 'Distinct from Sitespeed.io; uses Playwright CDP.',
  },
  {
    id: 'sitespeed_perf',
    label: 'Sitespeed.io Performance',
    description: 'Runs Sitespeed.io lab performance suite and budget checks when Sitespeed.io is qualified.',
    category: 'Performance',
    capabilityId: 'sitespeed_docker',
    requiresBrowser: true,
    note: 'Requires Sitespeed.io runner qualification.',
  },
  {
    id: 'visual_regression',
    label: 'Visual Regression (Pixelmatch)',
    description: 'Compares current screenshots against approved baselines with configurable diff thresholds.',
    category: 'Visual',
    capabilityId: 'visual_regression',
    requiresBrowser: true,
  },
  {
    id: 'passive_security',
    label: 'Passive Security Baseline',
    description: 'Inspects security headers, cookies, mixed content, and passive exposure signals.',
    category: 'Security',
    capabilityId: 'passive_security',
    requiresBrowser: false,
  },
];

const QUICK_MODULES = ['playwright_health', 'html_seo', 'broken_links', 'axe_a11y'];
const COMPREHENSIVE_MODULES = CANONICAL_ENGINES.map((engine) => engine.id);
const CHROMIUM_ONLY = ['playwright_health', 'axe_a11y', 'lighthouse', 'playwright_cdp_har'];

function moduleLabel(id: string): string {
  return CANONICAL_ENGINES.find((engine) => engine.id === id)?.label ?? id;
}

function outOfRange(value: number, min: number, max: number): boolean {
  return !Number.isInteger(value) || value < min || value > max;
}

const SCOPE_OPTIONS: Array<{ mode: WizardScopeMode; label: string; description: string }> = [
  { mode: 'HOME_ONLY', label: 'Home Page Only', description: 'Audits only the environment base/home URL.' },
  { mode: 'EXACT_URL', label: 'Exact URL', description: 'Audits a single specific URL without crawling links.' },
  { mode: 'URL_LIST', label: 'URL List', description: 'Audits an explicit list of target URLs.' },
  { mode: 'SITEMAP', label: 'Sitemap', description: 'Discovers and audits URLs from an XML sitemap.' },
  { mode: 'FULL_SITE', label: 'Full Site Crawl', description: 'Crawls within origin, depth, and page budget limits.' },
  { mode: 'INVENTORY_SELECTION', label: 'Inventory Selection', description: 'Preview discovered URLs and select specific pages.' },
  { mode: 'AUTHENTICATED', label: 'Authenticated Crawl', description: 'Audits using a referenced auth profile (no raw secrets).' },
];

const VIEWPORT_META: Record<
  ViewportKey,
  { label: string; width: number; height: number; orientation: 'portrait' | 'landscape'; isMobile: boolean; dpr: number }
> = {
  desktop: { label: 'Desktop 1920x1080', width: 1920, height: 1080, orientation: 'landscape', isMobile: false, dpr: 1 },
  'desktop-1440': { label: 'Desktop 1440x900', width: 1440, height: 900, orientation: 'landscape', isMobile: false, dpr: 1 },
  tablet: { label: 'Tablet 768x1024', width: 768, height: 1024, orientation: 'portrait', isMobile: true, dpr: 2 },
  mobile: { label: 'Mobile Emulation 390x844', width: 390, height: 844, orientation: 'portrait', isMobile: true, dpr: 3 },
};

const BROWSER_META: Array<{ id: BrowserEngine; label: string }> = [
  { id: 'chromium', label: 'Chromium' },
  { id: 'firefox', label: 'Firefox' },
  { id: 'webkit', label: 'WebKit' },
];

const STEPS = [
  '1. Target & Project',
  '2. Testing Scope',
  '3. Testing Modules',
  '4. Browsers & Devices',
  '5. Review & Preflight',
];

function setsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((x) => setB.has(x));
}

function derivePresetFromConfig(cfg: Pick<RunBuilderConfig, 'modules' | 'maxPages' | 'maxDepth'>): WizardPreset {
  if (
    setsEqual(cfg.modules, QUICK_MODULES) &&
    cfg.maxPages === 10 &&
    cfg.maxDepth === 2
  ) {
    return 'quick';
  }
  if (
    setsEqual(cfg.modules, COMPREHENSIVE_MODULES) &&
    cfg.maxPages === 50 &&
    cfg.maxDepth === 4
  ) {
    return 'comprehensive';
  }
  return 'custom';
}

function matrixKey(browser: BrowserEngine, viewport: ViewportKey): string {
  return `${browser}:${viewport}`;
}

function buildBrowserProfiles(keys: string[]): BrowserProfileSelection[] {
  const out: BrowserProfileSelection[] = [];
  for (const key of keys) {
    const [browser, viewport] = key.split(':') as [BrowserEngine, ViewportKey];
    const vp = VIEWPORT_META[viewport];
    if (!vp || !['chromium', 'firefox', 'webkit'].includes(browser)) continue;
    out.push({
      id: `${browser}-${viewport}-${vp.width}`,
      name: `${browser.charAt(0).toUpperCase() + browser.slice(1)} ${vp.label}`,
      browser,
      viewport: { width: vp.width, height: vp.height },
      orientation: vp.orientation,
      isMobile: vp.isMobile,
      deviceScaleFactor: vp.dpr,
      emulationLabel: vp.isMobile ? 'emulated' : 'desktop',
    });
  }
  return out;
}

export function RunBuilderWizard({
  projects,
  environmentsByProject,
  capabilities = [],
  initialProjectId,
  initialEnvironmentId,
  onRunCreated,
  onNavigateToProjects,
  onError,
}: RunBuilderWizardProps) {
  const [step, setStep] = useState<number>(0);

  const defaultProjectId = projects.find((project) => project.id === initialProjectId)?.id ?? projects[0]?.id ?? '';
  const defaultEnvs = environmentsByProject[defaultProjectId] ?? [];
  const defaultEnvironment = defaultEnvs.find((env) => env.id === initialEnvironmentId) ?? defaultEnvs[0];
  const defaultEnvId = defaultEnvironment?.id ?? '';
  const defaultBaseUrl = defaultEnvironment?.base_url ?? '';

  const [config, setConfig] = useState<RunBuilderConfig>({
    projectId: defaultProjectId,
    environmentId: defaultEnvId,
    authProfileRef: '',
    scopeMode: 'FULL_SITE',
    seedUrl: defaultBaseUrl,
    urlListText: defaultBaseUrl,
    sitemapUrl: defaultBaseUrl ? `${defaultBaseUrl.replace(/\/$/, '')}/sitemap.xml` : '',
    selectionInventoryId: null,
    selectedInventoryUrls: [],
    maxPages: 10,
    maxDepth: 2,
    allowedPaths: '/',
    excludePatterns: '/logout,/admin/delete',
    respectRobotsTxt: true,
    checkExternalLinks: false,
    modules: [...QUICK_MODULES],
    selectedMatrixKeys: ['chromium:desktop'],
    concurrency: 2,
    navigationTimeoutMs: 20000,
  });

  const [discoveryPreview, setDiscoveryPreview] = useState<DiscoveryPreviewPage[]>([]);
  const [preflightCheck, setPreflight] = useState<{ key: string; result: PreflightResult } | null>(null);
  const [customPreset, setCustomPreset] = useState(false);
  const [pendingPreset, setPendingPreset] = useState<'quick' | 'comprehensive' | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Sync project/environment defaults when projects arrive asynchronously
  useEffect(() => {
    if (projects.length > 0) {
      const pid = projects.find((project) => project.id === config.projectId)?.id ??
        projects.find((project) => project.id === initialProjectId)?.id ?? projects[0].id;
      const envs = environmentsByProject[pid] ?? [];
      const environment = envs.find((env) => env.id === config.environmentId) ??
        envs.find((env) => env.id === initialEnvironmentId) ?? envs[0];
      const eid = environment?.id ?? '';
      const base = environment?.base_url ?? '';
      if (pid !== config.projectId || eid !== config.environmentId) {
        setPreflight(null);
        setConfig((prev) => prev.projectId !== config.projectId || prev.environmentId !== config.environmentId ? prev : ({
          ...prev,
          projectId: pid,
          environmentId: eid,
          seedUrl: prev.seedUrl || base,
          urlListText: prev.urlListText || base,
          sitemapUrl: prev.sitemapUrl || (base ? `${base.replace(/\/$/, '')}/sitemap.xml` : ''),
        }));
      }
    }
  }, [projects, environmentsByProject, initialProjectId, initialEnvironmentId, config.projectId, config.environmentId]);

  // Load draft per project from localStorage
  useEffect(() => {
    if (!config.projectId || typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(`qa-run-builder-draft:${config.projectId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<RunBuilderConfig>;
        // A queued draft must never restore a target the user has already left.
        setConfig((prev) => prev.projectId !== config.projectId || prev.environmentId !== config.environmentId
          ? prev
          : { ...prev, ...parsed, projectId: prev.projectId, selectionInventoryId: null, selectedInventoryUrls: [] });
      }
    } catch {
      // Ignore corrupt draft
    }
  }, [config.projectId]);

  // Persist draft per project
  useEffect(() => {
    if (!config.projectId || typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(`qa-run-builder-draft:${config.projectId}`, JSON.stringify(config));
    } catch {
      // Ignore storage quota errors
    }
  }, [config]);

  const effectiveProjectId = config.projectId || initialProjectId || projects[0]?.id || '';
  const currentEnvs = environmentsByProject[effectiveProjectId] ?? [];
  const currentEnv = currentEnvs.find((e) => e.id === config.environmentId) ?? currentEnvs[0];

  const capabilityMap = useMemo(() => {
    const map = new Map<string, RunBuilderCapability>();
    for (const c of capabilities) map.set(c.id, c);
    return map;
  }, [capabilities]);

  const activePreset = customPreset ? 'custom' : derivePresetFromConfig(config);

  const applyPreset = (preset: WizardPreset) => {
    setPreflight(null);
    setPendingPreset(null);
    setCustomPreset(preset === 'custom');
    if (preset === 'quick') {
      setConfig((prev) => ({
        ...prev,
        modules: [...QUICK_MODULES],
        maxPages: 10,
        maxDepth: 2,
      }));
    } else if (preset === 'comprehensive') {
      setConfig((prev) => ({
        ...prev,
        modules: [...COMPREHENSIVE_MODULES],
        maxPages: 50,
        maxDepth: 4,
      }));
    }
  };

  const resolveSeeds = (): string[] => {
    const fallback = currentEnv?.base_url ?? '';
    if (config.scopeMode === 'HOME_ONLY') {
      return fallback ? [fallback] : [];
    }
    if (config.scopeMode === 'URL_LIST') {
      return config.urlListText
        .split(/\r?\n|,/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (config.scopeMode === 'SITEMAP') {
      return config.sitemapUrl.trim() ? [config.sitemapUrl.trim()] : [];
    }
    if (config.scopeMode === 'INVENTORY_SELECTION') {
      return [];
    }
    return config.seedUrl.trim() ? [config.seedUrl.trim()] : fallback ? [fallback] : [];
  };

  const buildPayload = () => {
    const seeds = resolveSeeds();
    const origin = (() => {
      try {
        return new URL(seeds[0] ?? currentEnv?.base_url ?? 'http://127.0.0.1').origin;
      } catch {
        return currentEnv?.base_url ?? 'http://127.0.0.1';
      }
    })();

    const browserProfiles = buildBrowserProfiles(config.selectedMatrixKeys);

    return {
      projectId: effectiveProjectId,
      environmentId: currentEnv?.id ?? '',
      profileName: `technical_${activePreset}`,
      scope: {
        mode: config.scopeMode,
        seeds,
        allowedOrigins: [origin],
        allowedPaths: config.allowedPaths
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        excludes: config.excludePatterns
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        roleContextRef: config.scopeMode === 'AUTHENTICATED' && config.authProfileRef ? config.authProfileRef : null,
        selectionInventoryId: config.scopeMode === 'INVENTORY_SELECTION' ? config.selectionInventoryId : null,
        selectedPageUrls: config.scopeMode === 'INVENTORY_SELECTION' ? config.selectedInventoryUrls : [],
        maxPages: config.scopeMode === 'HOME_ONLY' || config.scopeMode === 'EXACT_URL' ? 1 : config.maxPages,
        maxDepth: config.scopeMode === 'HOME_ONLY' || config.scopeMode === 'EXACT_URL' ? 0 : config.maxDepth,
        concurrency: config.concurrency,
        navigationTimeoutMs: config.navigationTimeoutMs,
        respectRobotsTxt: config.respectRobotsTxt,
        checkExternalLinks: config.checkExternalLinks,
      },
      modules: config.modules,
      browserProfiles,
    };
  };

  const payload = buildPayload();
  const configKey = JSON.stringify(payload);
  const preflight = preflightCheck?.key === configKey ? preflightCheck.result : null;
  const currentTicket = preflight?.valid && preflight.expiresAt &&
    Date.parse(preflight.expiresAt) > Date.now() ? preflight.preflightToken : undefined;
  const invalidPages = outOfRange(payload.scope.maxPages, 1, 1000);
  const invalidDepth = outOfRange(payload.scope.maxDepth, 0, 20);
  const invalidConcurrency = outOfRange(config.concurrency, 1, 10);
  const invalidTimeout = outOfRange(config.navigationTimeoutMs, 1000, 120000);
  const invalidSeed = payload.scope.seeds.some((seed) => {
    try {
      const url = new URL(seed);
      return !['http:', 'https:'].includes(url.protocol) || Boolean(url.username || url.password);
    } catch { return true; }
  });
  const seedError = invalidSeed ? 'Enter HTTP or HTTPS target URLs without embedded credentials.' : null;

  useEffect(() => {
    if (!preflightCheck) return;
    if (preflightCheck.key !== configKey) {
      setPreflight(null);
      return;
    }
    if (!preflightCheck.result.expiresAt) return;
    const remainingMs = Math.max(0, Date.parse(preflightCheck.result.expiresAt) - Date.now());
    const timer = window.setTimeout(() => {
      setPreflight(null);
      setLocalError('Preflight expired. Run the preflight check again.');
    }, remainingMs);
    return () => window.clearTimeout(timer);
  }, [preflightCheck, configKey]);

  const handleDiscoveryPreview = () => {
    const seeds = resolveSeeds();
    const excludes = config.excludePatterns
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const preview: DiscoveryPreviewPage[] = seeds.map((url) => {
      try {
        const parsed = new URL(url);
        const excluded = excludes.some((ex) => parsed.pathname.includes(ex));
        return {
          url: parsed.toString(),
          source: config.scopeMode === 'SITEMAP' ? 'sitemap' : 'seed',
          status: excluded ? 'excluded' : 'normalized',
          reason: excluded ? 'Matches exclude pattern' : 'Pending server validation',
        };
      } catch {
        return {
          url,
          source: 'seed',
          status: 'invalid',
          reason: 'Invalid URL format',
        };
      }
    });
    setDiscoveryPreview(preview);
  };

  const runPreflight = async () => {
    setLocalError(null);
    setPreflight(null);
    if (!payload.projectId || !payload.environmentId) {
      setLocalError('Select a project and an authorized environment before running preflight.');
      return;
    }
    if (payload.scope.mode === 'INVENTORY_SELECTION' ? payload.scope.selectedPageUrls.length === 0 : payload.scope.seeds.length === 0) {
      setLocalError('Provide a target URL or select eligible inventory pages for this scope.');
      return;
    }
    if (seedError) { setLocalError(seedError); return; }
    if (payload.modules.length === 0) {
      setLocalError('Select at least one testing module.');
      return;
    }
    if (payload.browserProfiles.length === 0) {
      setLocalError('Select at least one browser/viewport profile.');
      return;
    }
    if (invalidPages || invalidDepth || invalidConcurrency || invalidTimeout) {
      setLocalError('Correct out-of-range settings in Testing Scope or Browsers & Devices.');
      return;
    }

    setPreflightLoading(true);
    try {
      const res = await apiFetch<PreflightResult>('/api/v1/runs/preflight', {
        method: 'POST',
        body: configKey,
      });
      setPreflight({ key: configKey, result: res });
    } catch (e) {
      const msg = (e as Error).message;
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setPreflightLoading(false);
    }
  };

  const handleStartRun = async () => {
    if (submitting.current || !currentTicket || preflightLoading) return;
    submitting.current = true;
    setLocalError(null);
    setIsSubmitting(true);
    try {
      const res = await apiFetch<{ run: { id: string } }>('/api/v1/runs', {
        method: 'POST',
        body: JSON.stringify({ ...payload, preflightToken: currentTicket }),
      });
      setPreflight(null);
      onRunCreated?.(res.run.id);
    } catch (e) {
      const msg = (e as Error).message;
      setLocalError(msg);
      onError?.(msg);
    } finally {
      submitting.current = false;
      setIsSubmitting(false);
    }
  };

  const toggleModule = (moduleId: string) => {
    setPreflight(null);
    setConfig((prev) => {
      const exists = prev.modules.includes(moduleId);
      const next = exists ? prev.modules.filter((m) => m !== moduleId) : [...prev.modules, moduleId];
      return { ...prev, modules: next };
    });
  };

  const toggleMatrixCell = (browser: BrowserEngine, viewport: ViewportKey) => {
    setPreflight(null);
    const key = matrixKey(browser, viewport);
    setConfig((prev) => {
      const exists = prev.selectedMatrixKeys.includes(key);
      const next = exists
        ? prev.selectedMatrixKeys.filter((k) => k !== key)
        : [...prev.selectedMatrixKeys, key];
      return { ...prev, selectedMatrixKeys: next };
    });
  };

  if (projects.length === 0) {
    return (
      <div className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-6 text-center">
        <h2 className="text-base font-semibold text-[var(--qa-text,#ecf1f8)]">No Projects Configured</h2>
        <p className="mt-2 text-sm text-[var(--qa-muted,#a0b0c5)]">
          Create a project and authorize a target environment before configuring an audit run.
        </p>
        {onNavigateToProjects && (
          <button
            type="button"
            onClick={onNavigateToProjects}
            className="mt-4 rounded-lg bg-[var(--qa-primary,#55dac2)] px-4 py-2 text-sm font-semibold text-[var(--qa-primary-ink,#0b221f)]"
          >
            Go to Projects
          </button>
        )}
      </div>
    );
  }

  const seedsPreview = resolveSeeds();
  const browserProfilesPreview = buildBrowserProfiles(config.selectedMatrixKeys);
  const chromiumModules = config.modules.filter((id) => CHROMIUM_ONLY.includes(id));
  const hasIncompatibleBrowser = chromiumModules.length > 0 && browserProfilesPreview.some((profile) => profile.browser !== 'chromium');

  return (
    <div className="space-y-4">
      {/* Stepper Header */}
      <div className="qa-panel rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[var(--qa-text,#ecf1f8)]">Website Audit Run Builder</h2>
            <p className="text-xs text-[var(--qa-muted,#a0b0c5)]">
              5-step guided configuration with target authorization preflight and real capability checks.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="qa-badge rounded-full border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] px-3 py-1 text-xs font-medium text-[var(--qa-text,#ecf1f8)]">
              Active Preset: <strong className="capitalize text-[var(--qa-primary,#55dac2)]">{activePreset}</strong>
            </span>
          </div>
        </div>

        <div className="mt-4 grid gap-2 sm:grid-cols-3" role="group" aria-label="Scan preset">
          {([
            { id: 'quick', label: 'Quick', details: '4 engines · up to 10 pages · depth 2' },
            { id: 'comprehensive', label: 'Comprehensive', details: '10 engines · up to 50 pages · depth 4' },
            { id: 'custom', label: 'Custom', details: 'Keep your current selections' },
          ] as const).map((preset) => (
            <button key={preset.id} type="button" aria-pressed={activePreset === preset.id}
              onClick={() => preset.id === 'custom' ? applyPreset('custom') : setPendingPreset(preset.id)}
              className={`rounded-lg border p-2 text-left text-xs ${activePreset === preset.id ? 'border-[var(--qa-primary)] text-[var(--qa-primary)]' : 'border-[var(--qa-border)] text-[var(--qa-text)]'}`}
            >
              <strong className="block">{preset.label}</strong>
              <span className="text-[var(--qa-muted)]">{preset.details}</span>
            </button>
          ))}
        </div>
        {pendingPreset && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <p>Apply {pendingPreset} engine selections and page and depth limits to this draft?</p>
            <button type="button" onClick={() => applyPreset(pendingPreset)} className="rounded bg-[var(--qa-primary)] px-3 py-1 text-[var(--qa-primary-ink)]">Apply preset</button>
            <button type="button" onClick={() => setPendingPreset(null)} className="rounded border border-[var(--qa-border)] px-3 py-1">Cancel</button>
          </div>
        )}
        <p aria-label="Current audit configuration" className="mt-3 break-words text-xs text-[var(--qa-muted)]">
          {projects.find((project) => project.id === effectiveProjectId)?.name ?? 'Select a project'}
          {effectiveProjectId && ` · ${effectiveProjectId.slice(0, 8)}`}
          {' · '}{currentEnv ? `${currentEnv.name} (${currentEnv.kind}) · ${currentEnv.id.slice(0, 8)}` : 'Select an environment'}
          {' · '}{SCOPE_OPTIONS.find((option) => option.mode === config.scopeMode)?.label}
          {' · '}{config.modules.length} engines · {browserProfilesPreview.length} profiles · {Number.isFinite(payload.scope.maxPages) ? payload.scope.maxPages : 'Unset'} page limit
        </p>
        <nav aria-label="Run Builder Steps" className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {STEPS.map((label, idx) => {
            const active = idx === step;
            const completed = idx < step;
            return (
              <button
                key={label}
                type="button"
                onClick={() => setStep(idx)}
                aria-current={active ? 'step' : undefined}
                className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition ${
                  active
                    ? 'border-[var(--qa-primary,#55dac2)] bg-[var(--qa-surface-2,#192437)] text-[var(--qa-primary,#55dac2)]'
                    : completed
                      ? 'border-[var(--qa-success,#57d7a1)]/40 bg-[var(--qa-surface-2,#192437)] text-[var(--qa-text,#ecf1f8)]'
                      : 'border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] text-[var(--qa-muted,#a0b0c5)] hover:text-[var(--qa-text,#ecf1f8)]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </nav>
      </div>

      {localError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-[var(--qa-danger,#fb828c)]/50 bg-[var(--qa-danger,#fb828c)]/10 px-4 py-3 text-sm text-[var(--qa-danger,#fb828c)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{localError}</span>
        </div>
      )}

      {/* Step 1: Target & Project */}
      {step === 0 && (
        <section className="qa-panel space-y-4 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
            <h3 className="text-base font-semibold text-[var(--qa-text,#ecf1f8)]">1. Target & Project</h3>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block text-xs">
              <span className="mb-1.5 block font-medium text-[var(--qa-muted,#a0b0c5)]">Project</span>
              <select
                aria-label="Project"
                value={effectiveProjectId}
                onChange={(e) => {
                  const pid = e.target.value;
                  const envs = environmentsByProject[pid] ?? [];
                  const firstEnv = envs[0];
                  setPreflight(null);
                  setConfig((prev) => ({
                    ...prev,
                    projectId: pid,
                    environmentId: firstEnv?.id ?? '',
                    authProfileRef: '',
                    selectionInventoryId: null,
                    selectedInventoryUrls: [],
                    seedUrl: firstEnv?.base_url ?? '',
                    urlListText: firstEnv?.base_url ?? '',
                    sitemapUrl: firstEnv?.base_url ? `${firstEnv.base_url.replace(/\/$/, '')}/sitemap.xml` : '',
                  }));
                }}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-2 text-sm text-[var(--qa-text,#ecf1f8)]"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectOptionLabel(p, environmentsByProject[p.id])}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs">
              <span className="mb-1.5 block font-medium text-[var(--qa-muted,#a0b0c5)]">Authorized Environment</span>
              <select
                aria-label="Authorized Environment"
                value={currentEnv?.id ?? ''}
                onChange={(e) => {
                  const eid = e.target.value;
                  const env = currentEnvs.find((x) => x.id === eid);
                  setPreflight(null);
                  setConfig((prev) => ({
                    ...prev,
                    environmentId: eid,
                    authProfileRef: '',
                    selectionInventoryId: null,
                    selectedInventoryUrls: [],
                    seedUrl: env?.base_url ?? prev.seedUrl,
                  }));
                }}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-2 text-sm text-[var(--qa-text,#ecf1f8)]"
              >
                {currentEnvs.length === 0 ? (
                  <option value="">No authorized environments</option>
                ) : (
                  currentEnvs.map((env) => (
                    <option key={env.id} value={env.id}>
                      {env.name} ({env.kind}) — {env.base_url} · {env.id.slice(0, 8)}
                    </option>
                  ))
                )}
              </select>
            </label>
          </div>

          {currentEnv && (
            <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3 text-xs text-[var(--qa-muted,#a0b0c5)]">
              Authorized Origin: <span className="font-mono text-[var(--qa-text,#ecf1f8)]">{currentEnv.base_url}</span> ·
              Environment Kind: <span className="font-semibold text-[var(--qa-text,#ecf1f8)]">{currentEnv.kind}</span>
            </div>
          )}
          {currentEnv && <AuthProfilePicker key={currentEnv.id} projectId={effectiveProjectId} environmentId={currentEnv.id}
            baseUrl={currentEnv.base_url} value={config.authProfileRef} onChange={(profile) => {
              setPreflight(null);
              setConfig((previous) => ({ ...previous, authProfileRef: profile?.id ?? '', ...(profile && {
                scopeMode: 'AUTHENTICATED' as const, seedUrl: new URL(profile.approvedPages[0]!, profile.origin).href,
                modules: ['axe_a11y'],
              }) }));
            }} />}
        </section>
      )}

      {/* Step 2: Testing Scope */}
      {step === 1 && (
        <section className="qa-panel space-y-4 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
            <h3 className="text-base font-semibold text-[var(--qa-text,#ecf1f8)]">2. Testing Scope</h3>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {SCOPE_OPTIONS.map((opt) => {
              const selected = config.scopeMode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => {
                    setPreflight(null);
                    setDiscoveryPreview([]);
                    setConfig((prev) => prev.scopeMode === opt.mode ? prev : ({
                      ...prev, scopeMode: opt.mode, selectionInventoryId: null, selectedInventoryUrls: [],
                    }));
                  }}
                  className={`rounded-lg border p-3 text-left transition ${
                    selected
                      ? 'border-[var(--qa-primary,#55dac2)] bg-[var(--qa-surface-2,#192437)]'
                      : 'border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] hover:border-[var(--qa-muted,#a0b0c5)]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--qa-text,#ecf1f8)]">{opt.label}</div>
                  <div className="mt-1 text-[11px] text-[var(--qa-muted,#a0b0c5)]">{opt.description}</div>
                </button>
              );
            })}
          </div>

          {/* Scope-specific inputs */}
          {config.scopeMode === 'INVENTORY_SELECTION' ? (
            <InventorySelection
              key={`${effectiveProjectId}:${currentEnv?.id}`}
              projectId={effectiveProjectId}
              environmentId={currentEnv?.id ?? ''}
              inventoryId={config.selectionInventoryId}
              selectedUrls={config.selectedInventoryUrls}
              maxPages={config.maxPages}
              onChange={(selectionInventoryId, selectedInventoryUrls) => setConfig((prev) => ({
                ...prev, selectionInventoryId, selectedInventoryUrls,
              }))}
              onChooseFullSite={() => setConfig((prev) => ({
                ...prev, scopeMode: 'FULL_SITE', selectionInventoryId: null, selectedInventoryUrls: [],
              }))}
            />
          ) : config.scopeMode === 'URL_LIST' ? (
            <label className="block text-xs">
              <span className="mb-1.5 block font-medium text-[var(--qa-muted,#a0b0c5)]">
                Target URLs (one per line)
              </span>
              <textarea
                aria-label="Target URLs"
                rows={4}
                value={config.urlListText}
                onChange={(e) => setConfig((prev) => ({ ...prev, urlListText: e.target.value }))}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-2 font-mono text-xs text-[var(--qa-text,#ecf1f8)]"
              />
            </label>
          ) : config.scopeMode === 'SITEMAP' ? (
            <label className="block text-xs">
              <span className="mb-1.5 block font-medium text-[var(--qa-muted,#a0b0c5)]">Sitemap XML URL</span>
              <input
                type="url"
                aria-label="Sitemap XML URL"
                value={config.sitemapUrl}
                onChange={(e) => setConfig((prev) => ({ ...prev, sitemapUrl: e.target.value }))}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-2 font-mono text-xs text-[var(--qa-text,#ecf1f8)]"
              />
            </label>
          ) : (
            <label className="block text-xs">
              <span className="mb-1.5 block font-medium text-[var(--qa-muted,#a0b0c5)]">
                {config.scopeMode === 'HOME_ONLY' ? 'Home URL (from environment)' : 'Seed / Target URL'}
              </span>
              <input
                type="url"
                aria-label="Seed URL"
                disabled={config.scopeMode === 'HOME_ONLY'}
                value={config.scopeMode === 'HOME_ONLY' ? currentEnv?.base_url ?? '' : config.seedUrl}
                onChange={(e) => setConfig((prev) => ({ ...prev, seedUrl: e.target.value }))}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-2 font-mono text-xs text-[var(--qa-text,#ecf1f8)] disabled:opacity-60"
              />
            </label>
          )}

          {seedError && <p role="status" className="text-xs text-[var(--qa-danger)]">{seedError}</p>}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block text-xs">
              <span className="mb-1 block text-[var(--qa-muted,#a0b0c5)]">Max Pages</span>
              <input
                type="number"
                min={1}
                max={1000}
                aria-label="Max Pages"
                disabled={config.scopeMode === 'HOME_ONLY' || config.scopeMode === 'EXACT_URL'}
                value={Number.isFinite(payload.scope.maxPages) ? payload.scope.maxPages : ''}
                aria-invalid={invalidPages}
                aria-describedby={invalidPages ? 'max-pages-error' : undefined}
                onChange={(e) => setConfig((prev) => ({ ...prev, maxPages: e.target.valueAsNumber }))}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-1.5 text-sm text-[var(--qa-text,#ecf1f8)] disabled:opacity-60"
              />
              {invalidPages && <span id="max-pages-error" className="mt-1 block text-[var(--qa-danger)]">Enter a whole number from 1 to 1000.</span>}
            </label>

            <label className="block text-xs">
              <span className="mb-1 block text-[var(--qa-muted,#a0b0c5)]">Max Depth</span>
              <input
                type="number"
                min={0}
                max={20}
                aria-label="Max Depth"
                disabled={config.scopeMode === 'HOME_ONLY' || config.scopeMode === 'EXACT_URL'}
                value={Number.isFinite(payload.scope.maxDepth) ? payload.scope.maxDepth : ''}
                aria-invalid={invalidDepth}
                aria-describedby={invalidDepth ? 'max-depth-error' : undefined}
                onChange={(e) => setConfig((prev) => ({ ...prev, maxDepth: e.target.valueAsNumber }))}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-1.5 text-sm text-[var(--qa-text,#ecf1f8)] disabled:opacity-60"
              />
              {invalidDepth && <span id="max-depth-error" className="mt-1 block text-[var(--qa-danger)]">Enter a whole number from 0 to 20.</span>}
            </label>

            <label className="block text-xs">
              <span className="mb-1 block text-[var(--qa-muted,#a0b0c5)]">Allowed Paths (comma-sep)</span>
              <input
                type="text"
                aria-label="Allowed Paths"
                value={config.allowedPaths}
                onChange={(e) => setConfig((prev) => ({ ...prev, allowedPaths: e.target.value }))}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-1.5 font-mono text-xs text-[var(--qa-text,#ecf1f8)]"
              />
            </label>

            <label className="block text-xs">
              <span className="mb-1 block text-[var(--qa-muted,#a0b0c5)]">Exclude Patterns</span>
              <input
                type="text"
                aria-label="Exclude Patterns"
                value={config.excludePatterns}
                onChange={(e) => setConfig((prev) => ({ ...prev, excludePatterns: e.target.value }))}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-1.5 font-mono text-xs text-[var(--qa-text,#ecf1f8)]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="flex flex-wrap gap-4 text-xs text-[var(--qa-muted,#a0b0c5)]">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={config.respectRobotsTxt}
                  onChange={(e) => setConfig((prev) => ({ ...prev, respectRobotsTxt: e.target.checked }))}
                />
                Respect robots.txt
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={config.checkExternalLinks}
                  onChange={(e) => setConfig((prev) => ({ ...prev, checkExternalLinks: e.target.checked }))}
                />
                Check external links (HEAD/GET)
              </label>
            </div>
            {config.scopeMode !== 'INVENTORY_SELECTION' && <button
              type="button"
              onClick={handleDiscoveryPreview}
              className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] px-3 py-1.5 text-xs font-medium text-[var(--qa-text,#ecf1f8)] hover:border-[var(--qa-primary,#55dac2)]"
            >
              Preview Seed URLs
            </button>}
          </div>

          {config.scopeMode !== 'INVENTORY_SELECTION' && discoveryPreview.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-[var(--qa-border,#2b394d)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--qa-surface-2,#192437)] text-[var(--qa-muted,#a0b0c5)]">
                  <tr>
                    <th className="px-3 py-2">Normalized URL</th>
                    <th className="px-3 py-2">Source</th>
                    <th className="px-3 py-2">Disposition</th>
                    <th className="px-3 py-2">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--qa-border,#2b394d)]">
                  {discoveryPreview.map((item) => (
                    <tr key={item.url}>
                      <td className="px-3 py-2 font-mono text-[var(--qa-text,#ecf1f8)]">{item.url}</td>
                      <td className="px-3 py-2 text-[var(--qa-muted,#a0b0c5)]">{item.source ?? 'seed'}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                            item.status === 'normalized'
                              ? 'bg-slate-500/15 text-[var(--qa-muted)]'
                              : item.status === 'excluded'
                                ? 'bg-amber-500/15 text-amber-300'
                                : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {item.status}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-[var(--qa-muted,#a0b0c5)]">{item.reason ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Step 3: Testing Modules */}
      {step === 2 && (
        <section className="qa-panel space-y-4 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
              <h3 className="text-base font-semibold text-[var(--qa-text,#ecf1f8)]">3. Testing Modules</h3>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {CANONICAL_ENGINES.map((eng) => {
              const selected = config.modules.includes(eng.id);
              const cap = eng.capabilityId ? capabilityMap.get(eng.capabilityId) : undefined;
              const isUnavailable = cap ? cap.state === 'unavailable' || cap.state === 'planned_future_phase' : false;
              return (
                <label
                  key={eng.id}
                  className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition ${
                    selected
                      ? 'border-[var(--qa-primary,#55dac2)] bg-[var(--qa-surface-2,#192437)]'
                      : 'border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)]'
                  } ${isUnavailable ? 'opacity-70' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={() => toggleModule(eng.id)}
                    className="mt-1"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">{eng.label}</span>
                      <span className="rounded bg-[var(--qa-surface-3,#202d40)] px-2 py-0.5 font-mono text-[10px] text-[var(--qa-muted,#a0b0c5)]">
                        {eng.id}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[var(--qa-muted,#a0b0c5)]">{eng.description}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="rounded border border-[var(--qa-border,#2b394d)] px-1.5 py-0.5 text-[var(--qa-muted,#a0b0c5)]">
                        {eng.category}
                      </span>
                      {cap && (
                        <span
                          className={`rounded px-1.5 py-0.5 font-medium ${
                            cap.state === 'available'
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : cap.state === 'degraded'
                                ? 'bg-amber-500/15 text-amber-300'
                                : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {cap.state}
                          {cap.version ? ` (${cap.version})` : ''}
                        </span>
                      )}
                      {eng.note && <span className="text-[var(--qa-subtle,#8192a8)]">{eng.note}</span>}
                    </div>
                    {cap?.reason && cap.state !== 'available' && (
                      <p className="mt-1 text-[11px] text-amber-300">Prerequisite: {cap.reason}</p>
                    )}
                  </div>
                </label>
              );
            })}
          </div>
        </section>
      )}

      {/* Step 4: Browsers & Devices */}
      {step === 3 && (
        <section className="qa-panel space-y-4 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex items-center gap-2">
            <Monitor className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
            <h3 className="text-base font-semibold text-[var(--qa-text,#ecf1f8)]">4. Browsers & Devices</h3>
          </div>
          <p className="text-xs text-[var(--qa-muted,#a0b0c5)]">
            Choose a browser and viewport. Mobile profiles emulate phone and tablet screens in the browser.
          </p>

          <div className="overflow-x-auto rounded-lg border border-[var(--qa-border,#2b394d)]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--qa-surface-2,#192437)] text-[var(--qa-muted,#a0b0c5)]">
                <tr>
                  <th className="px-3 py-2">Browser Engine</th>
                  {(Object.keys(VIEWPORT_META) as ViewportKey[]).map((vp) => (
                    <th key={vp} className="px-3 py-2">
                      {VIEWPORT_META[vp].label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--qa-border,#2b394d)]">
                {BROWSER_META.map((br) => (
                  <tr key={br.id}>
                    <td className="px-3 py-2.5 font-medium text-[var(--qa-text,#ecf1f8)]">{br.label}</td>
                    {(Object.keys(VIEWPORT_META) as ViewportKey[]).map((vp) => {
                      const key = matrixKey(br.id, vp);
                      const checked = config.selectedMatrixKeys.includes(key);
                      const incompatible = (br.id !== 'chromium' && chromiumModules.length > 0) ||
                        (br.id === 'firefox' && VIEWPORT_META[vp].isMobile && config.modules.some((id) =>
                          CANONICAL_ENGINES.some((engine) => engine.id === id && engine.requiresBrowser)));
                      const missingRuntime = config.modules.some((id) => {
                        const engine = CANONICAL_ENGINES.find((candidate) => candidate.id === id);
                        const supported = engine?.capabilityId ? capabilityMap.get(engine.capabilityId)?.auditBrowsers : undefined;
                        return supported && !supported.includes(br.id);
                      });
                      return (
                        <td key={vp} className="px-3 py-2.5">
                          <label className="inline-flex cursor-pointer items-center gap-2 text-[var(--qa-muted,#a0b0c5)]">
                            <input
                              type="checkbox"
                              aria-label={`${br.label} ${VIEWPORT_META[vp].label}`}
                              checked={checked}
                              onChange={() => toggleMatrixCell(br.id, vp)}
                            />
                            <span>{incompatible ? 'Incompatible with selected engines' : missingRuntime ? 'Runtime unavailable' : checked ? 'Selected' : 'Off'}</span>
                          </label>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block text-xs">
              <span className="mb-1 block text-[var(--qa-muted,#a0b0c5)]">Concurrency limit</span>
              <input
                type="number"
                min={1}
                max={10}
                aria-label="Concurrency"
                value={Number.isFinite(config.concurrency) ? config.concurrency : ''}
                aria-invalid={invalidConcurrency}
                aria-describedby={invalidConcurrency ? 'concurrency-error' : undefined}
                onChange={(e) => setConfig((prev) => ({ ...prev, concurrency: e.target.valueAsNumber }))}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-1.5 text-sm text-[var(--qa-text,#ecf1f8)]"
              />
              {invalidConcurrency && <span id="concurrency-error" className="mt-1 block text-[var(--qa-danger)]">Enter a whole number from 1 to 10.</span>}
            </label>
            <label className="block text-xs">
              <span className="mb-1 block text-[var(--qa-muted,#a0b0c5)]">Discovery navigation timeout (ms)</span>
              <input
                type="number"
                min={1000}
                max={120000}
                aria-label="Navigation Timeout"
                value={Number.isFinite(config.navigationTimeoutMs) ? config.navigationTimeoutMs : ''}
                aria-invalid={invalidTimeout}
                aria-describedby={invalidTimeout ? 'navigation-timeout-error' : undefined}
                onChange={(e) => setConfig((prev) => ({ ...prev, navigationTimeoutMs: e.target.valueAsNumber }))}
                className="w-full rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-bg,#0c111b)] px-3 py-1.5 text-sm text-[var(--qa-text,#ecf1f8)]"
              />
              {invalidTimeout && <span id="navigation-timeout-error" className="mt-1 block text-[var(--qa-danger)]">Enter a whole number from 1000 to 120000 ms.</span>}
            </label>
          </div>

          <p className="rounded-lg border border-[var(--qa-border)] bg-[var(--qa-surface-2)] p-3 text-xs text-[var(--qa-muted)]">
            Audits use read-only navigation. Custom request rates, performance repetitions, traces and videos are unavailable in this builder.
          </p>
        </section>
      )}

      {/* Step 5: Review & Preflight */}
      {step === 4 && (
        <section className="qa-panel space-y-4 rounded-xl border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--qa-primary,#55dac2)]" />
            <h3 className="text-base font-semibold text-[var(--qa-text,#ecf1f8)]">5. Review & Preflight</h3>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
              <div className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">Target Environment</div>
              <div className="mt-1 text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">
                {currentEnv ? `${currentEnv.name} (${currentEnv.kind})` : 'Not selected'}
              </div>
              <div className="truncate font-mono text-[11px] text-[var(--qa-subtle,#8192a8)]">
                {seedsPreview[0] ?? (config.scopeMode === 'INVENTORY_SELECTION' ? 'Selected inventory pages' : 'No seed URL')}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
              <div className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">Scope & Budget</div>
              <div className="mt-1 text-sm font-semibold text-[var(--qa-text,#ecf1f8)]">{config.scopeMode}</div>
              <div className="text-[11px] text-[var(--qa-subtle,#8192a8)]">
                Max {config.scopeMode === 'HOME_ONLY' || config.scopeMode === 'EXACT_URL' ? 1 : config.maxPages} pages · Depth{' '}
                {config.scopeMode === 'HOME_ONLY' || config.scopeMode === 'EXACT_URL' ? 0 : config.maxDepth}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
              <div className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">Modules ({config.modules.length})</div>
              <div className="mt-1 text-xs font-medium text-[var(--qa-text,#ecf1f8)]">
                {config.modules.length > 0 ? config.modules.map(moduleLabel).join(', ') : 'None selected'}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] p-3">
              <div className="text-[11px] text-[var(--qa-muted,#a0b0c5)]">
                Browser Matrix ({browserProfilesPreview.length})
              </div>
              <div className="mt-1 text-xs font-medium text-[var(--qa-text,#ecf1f8)]">
                {browserProfilesPreview.length > 0
                  ? browserProfilesPreview.map((p) => p.name).join(', ')
                  : 'None selected'}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--qa-border)] p-3 text-xs text-[var(--qa-muted)]">
            <p>Concurrency limit {config.concurrency} · Discovery timeout {config.navigationTimeoutMs} ms · Read-only navigation</p>
            <p>Allowed paths {config.allowedPaths || '/'} · Excluded paths {config.excludePatterns || 'None'} · Robots.txt {config.respectRobotsTxt ? 'enforced where available' : 'ignored'}</p>
            <p>The selected engines capture evidence for this audit.</p>
            <p>Allowed origins {payload.scope.allowedOrigins.join(', ')} · External links {config.checkExternalLinks ? 'included where authorized' : 'excluded'}</p>
            {seedsPreview.length > 1 && <details><summary>{seedsPreview.length} target URLs</summary>
              <ul className="max-h-36 overflow-auto">{seedsPreview.map((seed, index) => <li className="break-all" key={`${index}:${seed}`}>{seed}</li>)}</ul>
            </details>}
          </div>

          {config.scopeMode === 'INVENTORY_SELECTION' && (
            <div className="rounded-lg border border-[var(--qa-border)] p-3 text-xs text-[var(--qa-muted)]">
              <p>{config.selectedInventoryUrls.length} selected pages · Inventory {config.selectionInventoryId?.slice(0, 8) ?? 'unselected'}</p>
              <ul className="mt-2 max-h-36 space-y-1 overflow-auto">
                {config.selectedInventoryUrls.map((url) => <li key={url} className="break-all">{url}</li>)}
              </ul>
            </div>
          )}

          {hasIncompatibleBrowser && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {chromiumModules.map(moduleLabel).join(', ')} require Chromium. Change the profiles or remove these engines.
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={runPreflight}
              disabled={preflightLoading || isSubmitting}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface-2,#192437)] px-4 py-2 text-sm font-medium text-[var(--qa-text,#ecf1f8)] hover:border-[var(--qa-primary,#55dac2)] disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${preflightLoading ? 'animate-spin' : ''}`} />
              {preflightLoading ? 'Running Preflight...' : 'Run Preflight Check'}
            </button>

            <button
              type="button"
              onClick={handleStartRun}
              disabled={isSubmitting || preflightLoading || !currentTicket}
              className="inline-flex items-center gap-2 rounded-lg bg-[var(--qa-primary,#55dac2)] px-4 py-2 text-sm font-semibold text-[var(--qa-primary-ink,#0b221f)] disabled:opacity-50"
            >
              <Play className="h-4 w-4" />
              {isSubmitting ? 'Dispatching Run...' : 'Start Audit Run'}
            </button>
          </div>

          {preflight && (
            <div
              className={`rounded-xl border p-4 text-xs ${
                preflight.valid
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                {preflight.valid ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
                <span>{preflight.valid ? 'Preflight passed. Ready to launch.' : 'Preflight blocked'}</span>
              </div>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div>Estimated Max Page Checks: {preflight.estimatedMaxPageChecks ?? '—'}</div>
                {preflight.privateNetworkWarning && <div>{preflight.privateNetworkWarning}</div>}
              </div>
              {preflight.resourceChecks && (
                <ul className="mt-2 space-y-1">
                  {preflight.resourceChecks.map((resource) => (
                    <li key={resource.label}>{resource.label} · {resource.required} requested of {resource.available} available</li>
                  ))}
                </ul>
              )}
              {preflight.issues && preflight.issues.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {preflight.issues.map((issue) => (
                    <li key={`${issue.code}:${issue.moduleId}:${issue.profileId}:${issue.message}`}>
                      {issue.moduleId && <strong>{moduleLabel(issue.moduleId)}{issue.profileId ? ` (${issue.profileId})` : ''}. </strong>}
                      {issue.message}
                    </li>
                  ))}
                </ul>
              )}
              {preflight.invalidSeeds && preflight.invalidSeeds.length > 0 && (
                <ul className="mt-2 list-disc pl-5">
                  {preflight.invalidSeeds.map((s) => (
                    <li key={s.url}>
                      <span className="font-mono">{s.url}</span>: {s.reason ?? 'Rejected'}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      )}

      {/* Wizard Footer Navigation */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => setStep((s) => Math.max(0, s - 1))}
          disabled={step === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--qa-border,#2b394d)] bg-[var(--qa-surface,#151e2d)] px-3 py-2 text-xs font-medium text-[var(--qa-text,#ecf1f8)] disabled:opacity-40"
        >
          <ChevronLeft className="h-4 w-4" /> Previous
        </button>
        {step < STEPS.length - 1 && (
          <button
            type="button"
            onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--qa-primary,#55dac2)] px-4 py-2 text-xs font-semibold text-[var(--qa-primary-ink,#0b221f)]"
          >
            Next <ChevronRight className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}

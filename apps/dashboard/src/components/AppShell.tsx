'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Users,
  ListTodo,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  FolderKanban,
  Gauge,
  Globe,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Play,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';

export type NavGroup = 'Workspace' | 'Testing' | 'Quality' | 'Configuration';

export type AppNavTab =
  | 'overview'
  | 'projects'
  | 'run-builder'
  | 'functional'
  | 'api-testing'
  | 'db-checks'
  | 'load-testing'
  | 'security'
  | 'runs'
  | 'findings'
  | 'monitoring'
  | 'capabilities'
  | 'organization';

export type ThemePreference = 'dark' | 'light' | 'system';

export interface NavItemConfig {
  id: AppNavTab;
  label: string;
  group: NavGroup;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
}

export const APP_NAV_GROUPS: NavGroup[] = [
  'Workspace',
  'Testing',
  'Quality',
  'Configuration',
];

export const APP_NAV_ITEMS: NavItemConfig[] = [
  { id: 'overview', label: 'Overview', group: 'Workspace', icon: LayoutDashboard },
  { id: 'projects', label: 'Projects', group: 'Workspace', icon: FolderKanban },
  { id: 'run-builder', label: 'Website Audits', group: 'Testing', icon: Globe },
  { id: 'functional', label: 'Functional Tests', group: 'Testing', icon: ListTodo },
  { id: 'api-testing', label: 'API & Database', group: 'Testing', icon: Server },
  { id: 'load-testing', label: 'Performance & Load', group: 'Testing', icon: Gauge },
  { id: 'security', label: 'Security', group: 'Testing', icon: ShieldCheck },
  { id: 'runs', label: 'Runs & Reports', group: 'Quality', icon: ListChecks },
  { id: 'findings', label: 'Findings & Retests', group: 'Quality', icon: ShieldAlert },
  { id: 'monitoring', label: 'Monitoring', group: 'Quality', icon: Activity },
  { id: 'capabilities', label: 'Runners & Engines', group: 'Configuration', icon: Cpu },
  { id: 'organization', label: 'Organization', group: 'Configuration', icon: Users },
];

export interface AppShellUser {
  displayName: string;
  role: string;
  email?: string;
  orgName?: string;
}

export interface AppShellProps {
  activeTab: AppNavTab;
  onSelectTab: (tab: AppNavTab) => void;
  onNewRun?: () => void;
  onSignOut: () => void;
  user: AppShellUser;
  counts?: Partial<Record<AppNavTab, number>>;
  runnerHealth?: { online: number; total: number };
  children: React.ReactNode;
}

const THEME_STORAGE_KEY = 'qa-platform-theme';
const SIDEBAR_COLLAPSE_KEY = 'qa-platform-sidebar-collapsed';

function resolveEffectiveTheme(pref: ThemePreference): 'dark' | 'light' {
  if (pref === 'dark' || pref === 'light') return pref;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'QA';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}

function normalizeActiveTab(tab: AppNavTab): AppNavTab {
  if (tab === 'db-checks') return 'api-testing';
  return tab;
}

export function AppShell({
  activeTab,
  onSelectTab,
  onNewRun,
  onSignOut,
  user,
  counts,
  runnerHealth,
  children,
}: AppShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Partial<Record<NavGroup, boolean>>>({});
  const [themePref, setThemePref] = useState<ThemePreference>('dark');

  // Hydrate theme and sidebar collapse preferences from localStorage
  useEffect(() => {
    try {
      const savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (savedTheme === 'dark' || savedTheme === 'light' || savedTheme === 'system') {
        setThemePref(savedTheme);
      }
      const savedCollapsed = window.localStorage.getItem(SIDEBAR_COLLAPSE_KEY);
      if (savedCollapsed === 'true') {
        setSidebarCollapsed(true);
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  // Apply theme to document.documentElement.dataset.theme and listen to system changes
  useEffect(() => {
    const apply = () => {
      const resolved = resolveEffectiveTheme(themePref);
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    };
    apply();

    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, themePref);
    } catch {
      // Ignore storage write errors
    }

    if (themePref !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const handler = () => apply();
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [themePref]);

  // Close mobile drawer on Escape
  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  const effectiveTab = normalizeActiveTab(activeTab);
  const activeItem = useMemo(
    () => APP_NAV_ITEMS.find((item) => item.id === effectiveTab) ?? APP_NAV_ITEMS[0],
    [effectiveTab],
  );

  const toggleSidebarCollapse = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const toggleGroup = (group: NavGroup) => {
    setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }));
  };

  const cycleTheme = () => {
    setThemePref((prev) => {
      if (prev === 'dark') return 'light';
      if (prev === 'light') return 'system';
      return 'dark';
    });
  };

  const handleSelectNav = (tab: AppNavTab) => {
    onSelectTab(tab);
    setMobileOpen(false);
  };

  const handleNewRunClick = () => {
    if (onNewRun) {
      onNewRun();
    } else {
      onSelectTab('run-builder');
    }
    setMobileOpen(false);
  };

  const themeIcon =
    themePref === 'light' ? (
      <Sun className="h-4 w-4" aria-hidden />
    ) : themePref === 'system' ? (
      <Monitor className="h-4 w-4" aria-hidden />
    ) : (
      <Moon className="h-4 w-4" aria-hidden />
    );

  const themeLabel =
    themePref === 'light' ? 'Light' : themePref === 'system' ? 'System' : 'Dark';

  return (
    <div
      className="min-h-screen grid grid-cols-1 min-[900px]:grid-cols-[var(--qa-shell-side)_minmax(0,1fr)]"
      style={
        {
          '--qa-shell-side': sidebarCollapsed
            ? 'var(--qa-side-collapsed-width)'
            : 'var(--qa-side-width)',
          backgroundColor: 'var(--qa-bg)',
          color: 'var(--qa-text)',
        } as React.CSSProperties
      }
    >
      <a href="#main-content" className="qa-skip-link">
        Skip to content
      </a>

      {/* Mobile drawer backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 min-[900px]:hidden"
          aria-hidden="true"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Persistent / Collapsible Grouped Sidebar */}
      <aside
        id="qa-sidebar"
        aria-label="Workspace navigation"
        data-no-print="true"
        className={`fixed inset-y-0 left-0 z-40 flex h-[100dvh] flex-col border-r transition-transform duration-200 min-[900px]:sticky min-[900px]:top-0 min-[900px]:z-20 min-[900px]:translate-x-0 ${
          mobileOpen ? 'translate-x-0 w-[min(280px,85vw)]' : '-translate-x-full'
        } ${sidebarCollapsed ? 'min-[900px]:w-[72px]' : 'min-[900px]:w-[246px]'}`}
        style={{
          backgroundColor: 'var(--qa-sidebar)',
          borderColor: 'var(--qa-border)',
        }}
      >
        {/* Brand & Collapse Controls */}
        <div className="flex items-center justify-between gap-2 px-3.5 pt-4 pb-3">
          <button
            type="button"
            onClick={() => handleSelectNav('overview')}
            aria-label="QA Platform home"
            className="flex min-w-0 items-center gap-2.5 rounded-lg p-1 text-left"
          >
            <span
              className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-base font-extrabold tracking-tight"
              style={{
                backgroundColor: 'var(--qa-primary)',
                color: 'var(--qa-primary-ink)',
              }}
              aria-hidden="true"
            >
              Q·
            </span>
            {!sidebarCollapsed && (
              <span className="min-w-0 truncate">
                <span
                  className="block truncate text-[15px] font-bold tracking-tight"
                  style={{ color: 'var(--qa-text)' }}
                >
                  QA Platform
                </span>
                <span
                  className="block truncate text-[11px]"
                  style={{ color: 'var(--qa-muted)' }}
                >
                  {user.orgName ?? 'Quality workspace'}
                </span>
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={toggleSidebarCollapse}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!sidebarCollapsed}
            className="hidden min-[900px]:inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border text-xs"
            style={{
              backgroundColor: 'var(--qa-surface)',
              borderColor: 'var(--qa-border)',
              color: 'var(--qa-muted)',
            }}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? (
              <ChevronRight className="h-4 w-4" aria-hidden />
            ) : (
              <ChevronLeft className="h-4 w-4" aria-hidden />
            )}
          </button>

          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
            className="inline-flex min-[900px]:hidden h-8 w-8 items-center justify-center rounded-md border"
            style={{
              backgroundColor: 'var(--qa-surface)',
              borderColor: 'var(--qa-border)',
              color: 'var(--qa-muted)',
            }}
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {/* Sidebar Primary CTA */}
        <div className="px-3 pb-3">
          <button
            type="button"
            onClick={handleNewRunClick}
            aria-label="New Test Run"
            className={`qa-btn-primary w-full ${sidebarCollapsed ? 'px-0 justify-center' : 'justify-start'}`}
            title="New Test Run"
          >
            <Play className="h-4 w-4 shrink-0" aria-hidden />
            {!sidebarCollapsed && <span>New Test Run</span>}
          </button>
        </div>

        {/* Grouped Navigation */}
        <nav
          aria-label="Primary"
          className="flex-1 overflow-y-auto px-2.5 pb-3 space-y-3"
        >
          {APP_NAV_GROUPS.map((group) => {
            const items = APP_NAV_ITEMS.filter((item) => item.group === group);
            const isGroupCollapsed = Boolean(collapsedGroups[group]) && !sidebarCollapsed;

            return (
              <div key={group} className="space-y-1">
                {!sidebarCollapsed && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(group)}
                    aria-expanded={!isGroupCollapsed}
                    className="flex w-full items-center justify-between px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--qa-subtle)' }}
                  >
                    <span>{group}</span>
                    <ChevronDown
                      className={`h-3 w-3 transition-transform ${
                        isGroupCollapsed ? '-rotate-90' : ''
                      }`}
                      aria-hidden
                    />
                  </button>
                )}

                {!isGroupCollapsed && (
                  <ul className="space-y-0.5">
                    {items.map((item) => {
                      const Icon = item.icon;
                      const isActive = effectiveTab === item.id;
                      const badgeCount = counts?.[item.id];

                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => handleSelectNav(item.id)}
                            aria-current={isActive ? 'page' : undefined}
                            aria-label={sidebarCollapsed ? item.label : undefined}
                            title={sidebarCollapsed ? item.label : undefined}
                            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[12.5px] transition-colors ${
                              sidebarCollapsed ? 'justify-center px-0' : ''
                            }`}
                            style={
                              isActive
                                ? {
                                    backgroundColor:
                                      'color-mix(in srgb, var(--qa-primary) 12%, var(--qa-sidebar))',
                                    color: 'var(--qa-primary)',
                                    fontWeight: 650,
                                    boxShadow: 'inset 2px 0 0 var(--qa-primary)',
                                  }
                                : {
                                    color: 'var(--qa-muted)',
                                    fontWeight: 500,
                                  }
                            }
                          >
                            <Icon className="h-4 w-4 shrink-0" aria-hidden />
                            {!sidebarCollapsed && (
                              <>
                                <span className="truncate">{item.label}</span>
                                {typeof badgeCount === 'number' && badgeCount > 0 && (
                                  <span
                                    className="ml-auto rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
                                    style={{
                                      backgroundColor: 'var(--qa-surface-3)',
                                      color: 'var(--qa-text)',
                                    }}
                                  >
                                    {badgeCount}
                                  </span>
                                )}
                              </>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </nav>

        {/* Sidebar Footer: Runner Health */}
        <div
          className="border-t px-3.5 py-3"
          style={{ borderColor: 'var(--qa-border)' }}
        >
          {runnerHealth ? (
            <div
              className={`flex items-center gap-2 text-xs ${
                sidebarCollapsed ? 'justify-center' : ''
              }`}
              title={`Runners: ${runnerHealth.online} online / ${runnerHealth.total} registered`}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{
                  backgroundColor:
                    runnerHealth.online > 0 ? 'var(--qa-success)' : 'var(--qa-warning)',
                }}
                aria-hidden="true"
              />
              {!sidebarCollapsed && (
                <div className="min-w-0">
                  <div
                    className="truncate font-semibold"
                    style={{ color: 'var(--qa-text)' }}
                  >
                    {runnerHealth.online > 0 ? 'Local runner online' : 'No runner online'}
                  </div>
                  <div
                    className="truncate text-[11px]"
                    style={{ color: 'var(--qa-muted)' }}
                  >
                    {runnerHealth.online} online · {runnerHealth.total} registered
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div
              className={`text-[11px] ${sidebarCollapsed ? 'text-center' : ''}`}
              style={{ color: 'var(--qa-muted)' }}
            >
              {sidebarCollapsed ? 'QA' : 'Local-first runner'}
            </div>
          )}
        </div>
      </aside>

      {/* Main Column: Topbar + Content */}
      <div className="flex min-w-0 flex-col">
        <header
          data-no-print="true"
          className="sticky top-0 z-10 flex h-[66px] items-center justify-between gap-3 border-b px-4 min-[900px]:px-7 backdrop-blur-md"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--qa-bg) 92%, transparent)',
            borderColor: 'var(--qa-border)',
          }}
        >
          {/* Left: Mobile Drawer Toggle & Breadcrumb */}
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen((prev) => !prev)}
              aria-label={mobileOpen ? 'Close navigation' : 'Open navigation'}
              aria-expanded={mobileOpen}
              aria-controls="qa-sidebar"
              className="inline-flex min-[900px]:hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg border"
              style={{
                backgroundColor: 'var(--qa-surface)',
                borderColor: 'var(--qa-border)',
                color: 'var(--qa-text)',
              }}
            >
              <Menu className="h-4 w-4" aria-hidden />
            </button>

            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-xs">
              <span className="hidden sm:inline" style={{ color: 'var(--qa-muted)' }}>
                {activeItem.group}
              </span>
              <span className="hidden sm:inline" style={{ color: 'var(--qa-subtle)' }} aria-hidden>
                /
              </span>
              <strong className="truncate font-semibold" style={{ color: 'var(--qa-text)' }}>
                {activeItem.label}
              </strong>
            </nav>
          </div>

          {/* Theme, account and sign-out controls */}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={cycleTheme}
              aria-label={`Theme: ${themeLabel}. Click to switch theme mode.`}
              title={`Theme: ${themeLabel} (click to cycle Dark / Light / System)`}
              className="qa-btn-secondary text-xs py-1.5 px-2.5 min-h-[34px]"
            >
              {themeIcon}
              <span className="hidden md:inline">{themeLabel}</span>
            </button>

            <div
              className="flex items-center gap-2 rounded-lg border px-2.5 py-1"
              style={{
                backgroundColor: 'var(--qa-surface)',
                borderColor: 'var(--qa-border)',
              }}
              aria-label={`Signed in as ${user.displayName}, role ${user.role}`}
            >
              <span
                className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-bold"
                style={{
                  backgroundColor: 'var(--qa-surface-3)',
                  color: 'var(--qa-primary)',
                }}
                aria-hidden="true"
              >
                {getInitials(user.displayName)}
              </span>
              <div className="hidden sm:block leading-tight">
                <div className="text-xs font-semibold" style={{ color: 'var(--qa-text)' }}>
                  {user.displayName}
                </div>
                <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--qa-muted)' }}>
                  {user.role}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="qa-btn-secondary text-xs py-1.5 px-2.5 min-h-[34px]"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden />
              <span className="hidden lg:inline">Sign out</span>
            </button>
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1480px] flex-1 px-4 py-6 min-[900px]:px-7"
        >
          {children}
        </main>
      </div>
    </div>
  );
}

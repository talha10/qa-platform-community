'use client';

import React, { useState } from 'react';

export interface ScanWorkflowPresetConfig {
  preset: 'quick' | 'comprehensive' | 'custom';
  scopeMode: 'EXACT_URL' | 'URL_LIST' | 'SITEMAP' | 'FULL_SITE' | 'INVENTORY_SELECTION' | 'AUTHENTICATED';
  maxPages: number;
  maxDepth: number;
  allowPatterns: string;
  excludePatterns: string;
  browserProfile: 'chromium' | 'firefox' | 'webkit';
  viewportProfile: 'desktop' | 'tablet' | 'mobile';
  concurrency: number;
  rateLimitRps: number;
  timeoutMs: number;
  perfRepetitions: number;
  captureScreenshots: boolean;
  captureVideo: boolean;
  captureTrace: boolean;
  safeInteractionPolicy: 'read_only_navigation' | 'safe_forms_only';
  modules: string[];
}

export interface DiscoveryPreviewPage {
  url: string;
  status: 'eligible' | 'excluded' | 'unreachable';
  reason?: string;
}

export interface ScanWorkflowBuilderProps {
  onApplyPreset: (config: ScanWorkflowPresetConfig) => void;
  previewPages?: DiscoveryPreviewPage[];
  onRunDiscoveryPreview?: () => void;
}

const ALL_MODULES = [
  'playwright_health',
  'html_seo',
  'broken_links',
  'axe_a11y',
  'lighthouse',
  'responsive_dom',
  'playwright_cdp_har',
  'visual_regression',
];

export function ScanWorkflowBuilder({
  onApplyPreset,
  previewPages = [],
  onRunDiscoveryPreview,
}: ScanWorkflowBuilderProps) {
  const [config, setConfig] = useState<ScanWorkflowPresetConfig>({
    preset: 'quick',
    scopeMode: 'FULL_SITE',
    maxPages: 15,
    maxDepth: 3,
    allowPatterns: '',
    excludePatterns: '/logout,/admin/delete',
    browserProfile: 'chromium',
    viewportProfile: 'desktop',
    concurrency: 2,
    rateLimitRps: 5,
    timeoutMs: 30000,
    perfRepetitions: 1,
    captureScreenshots: true,
    captureVideo: false,
    captureTrace: false,
    safeInteractionPolicy: 'read_only_navigation',
    modules: ['playwright_health', 'html_seo', 'broken_links', 'axe_a11y'],
  });

  const applyPreset = (preset: 'quick' | 'comprehensive' | 'custom') => {
    const next: ScanWorkflowPresetConfig =
      preset === 'quick'
        ? {
            ...config,
            preset: 'quick',
            maxPages: 10,
            maxDepth: 2,
            perfRepetitions: 1,
            captureVideo: false,
            captureTrace: false,
            modules: ['playwright_health', 'html_seo', 'broken_links', 'axe_a11y'],
          }
        : preset === 'comprehensive'
          ? {
              ...config,
              preset: 'comprehensive',
              maxPages: 50,
              maxDepth: 4,
              perfRepetitions: 3,
              captureScreenshots: true,
              captureVideo: true,
              captureTrace: true,
              modules: [...ALL_MODULES],
            }
          : { ...config, preset: 'custom' };
    setConfig(next);
    onApplyPreset(next);
  };

  const eligibleCount = previewPages.filter((p) => p.status === 'eligible').length;
  const excludedCount = previewPages.filter((p) => p.status === 'excluded').length;
  const unreachableCount = previewPages.filter((p) => p.status === 'unreachable').length;

  return (
    <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white">Scan Presets & Advanced Options</h3>
          <p className="text-xs text-slate-400">
            Configure scope, crawl limits, browser/viewport profile, safe interaction policy, and discovery preview.
          </p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Scan Presets">
          {(['quick', 'comprehensive', 'custom'] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => applyPreset(p)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize ${
                config.preset === p
                  ? 'bg-emerald-600 text-white'
                  : 'border border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
              }`}
            >
              {p} Scan
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-xs text-slate-300">
          <span className="mb-1 block text-slate-400">Browser Engine</span>
          <select
            aria-label="Browser Engine"
            value={config.browserProfile}
            onChange={(e) => {
              const next = { ...config, preset: 'custom' as const, browserProfile: e.target.value as ScanWorkflowPresetConfig['browserProfile'] };
              setConfig(next);
              onApplyPreset(next);
            }}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
          >
            <option value="chromium">Chromium</option>
            <option value="firefox">Firefox</option>
            <option value="webkit">WebKit</option>
          </select>
        </label>

        <label className="text-xs text-slate-300">
          <span className="mb-1 block text-slate-400">Viewport Profile</span>
          <select
            aria-label="Viewport Profile"
            value={config.viewportProfile}
            onChange={(e) => {
              const next = { ...config, preset: 'custom' as const, viewportProfile: e.target.value as ScanWorkflowPresetConfig['viewportProfile'] };
              setConfig(next);
              onApplyPreset(next);
            }}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
          >
            <option value="desktop">Desktop (1440x900)</option>
            <option value="tablet">Tablet (768x1024)</option>
            <option value="mobile">Mobile Emulation (390x844)</option>
          </select>
        </label>

        <label className="text-xs text-slate-300">
          <span className="mb-1 block text-slate-400">Concurrency / RPS</span>
          <div className="flex gap-2">
            <input
              type="number"
              min={1}
              max={8}
              aria-label="Concurrency"
              value={config.concurrency}
              onChange={(e) => {
                const next = { ...config, concurrency: Number(e.target.value) || 1 };
                setConfig(next);
                onApplyPreset(next);
              }}
              className="w-1/2 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-white"
            />
            <input
              type="number"
              min={1}
              max={50}
              aria-label="Rate Limit RPS"
              value={config.rateLimitRps}
              onChange={(e) => {
                const next = { ...config, rateLimitRps: Number(e.target.value) || 1 };
                setConfig(next);
                onApplyPreset(next);
              }}
              className="w-1/2 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-white"
            />
          </div>
        </label>

        <label className="text-xs text-slate-300">
          <span className="mb-1 block text-slate-400">Safe Interaction Policy</span>
          <select
            aria-label="Safe Interaction Policy"
            value={config.safeInteractionPolicy}
            onChange={(e) => {
              const next = { ...config, safeInteractionPolicy: e.target.value as ScanWorkflowPresetConfig['safeInteractionPolicy'] };
              setConfig(next);
              onApplyPreset(next);
            }}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
          >
            <option value="read_only_navigation">Read-Only Navigation</option>
            <option value="safe_forms_only">Safe Non-Destructive Forms</option>
          </select>
        </label>
      </div>

      {previewPages.length > 0 && (
        <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-white">
              Discovery Preview: {eligibleCount} eligible · {excludedCount} excluded · {unreachableCount} unreachable
            </span>
            {onRunDiscoveryPreview && (
              <button
                type="button"
                onClick={onRunDiscoveryPreview}
                className="rounded border border-slate-700 px-2 py-1 text-slate-300 hover:bg-slate-800"
              >
                Refresh Preview
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

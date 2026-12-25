import type { BrowserProfile, EngineId } from '@qa/contracts';
import { axeA11yAdapter } from './axe-a11y.js';
import { brokenLinksAdapter } from './broken-links.js';
import { htmlSeoAdapter } from './html-seo.js';
import { lighthouseAdapter } from './lighthouse-audit.js';
import { playwrightHealthAdapter } from './playwright-health.js';
import { responsiveDomAdapter } from './responsive-dom.js';
import { playwrightCdpHarAdapter, sitespeedPerfAdapter } from './sitespeed-perf.js';
import { visualRegressionAdapter } from './visual-regression.js';
import type { EngineAdapter } from './types.js';

export * from './types.js';
export { probeAuditBrowserCapabilities } from './audit-browser-capabilities.js';
export { analyzeHtmlSeo } from './html-seo.js';
export { comparePngBuffers } from './visual-regression.js';
export { detectSitespeedDocker } from './sitespeed-perf.js';
export * from './runner-isolation.js';
export * from './k6-load.js';
export * from './security-scanner.js';

import { runPassiveSecurityBaseline } from './security-scanner.js';

const passiveSecurityEngineAdapter: EngineAdapter = {
  id: 'passive_security',
  version: '1.0.0',
  capabilities: () => ['security_headers', 'cookies', 'tls'],
  async run(ctx, input, signal) {
    const startedAt = new Date().toISOString();
    const res = await runPassiveSecurityBaseline(input.pageUrl, ctx.egressPolicy, { signal });
    const observed = res.status === 'completed';
    return {
      schemaVersion: '1.0',
      engineId: 'passive_security',
      engineVersion: '1.0.0',
      runId: ctx.runId,
      jobId: ctx.jobId,
      pageUrl: input.pageUrl,
      profileId: input.profile.id,
      outcome: signal?.aborted ? 'cancelled' : !observed ? 'error' : res.findings.length > 0 ? 'failed_checks' : 'passed',
      startedAt,
      endedAt: new Date().toISOString(),
      observations: res.findings.map((f) => ({
        ruleId: f.ruleId,
        category: 'security',
        severity: f.severity,
        confidence: 'high',
        title: f.title,
        description: f.description,
        actual: f.evidence || f.description,
        expected: 'Recommended security header/cookie configuration present',
        expectationSource: 'passive_security_baseline',
        url: input.pageUrl,
        selector: null,
        profileId: input.profile.id,
        reproducibleSteps: [`GET ${input.pageUrl} and inspect response headers/cookies`],
        evidenceIds: [],
        fingerprintParts: [f.ruleId, input.pageUrl],
        remediation: f.remediation,
        toolReference: 'passive_security',
        limitations: 'Passive header/cookie/TLS observation only; not a penetration test.',
      })),
      metrics: observed ? [{ name: 'security.findings_count', value: res.findings.length, unit: 'count', profileId: input.profile.id, labVsField: 'deterministic' }] : [],
      evidenceIds: [],
      coverageNote: observed ? `Passive security baseline checked ${res.targetUrl}` : null,
      diagnosticCode: !observed ? res.status === 'blocked_ssrf' ? 'policy_block' : 'engine_error' : null,
      diagnosticMessage: !observed ? res.error : null,
    };
  },
};

const PROFILE_INDEPENDENT = new Set<EngineId>(['html_seo', 'broken_links', 'passive_security']);
const CHROMIUM_ONLY = new Set<EngineId>(['playwright_health', 'axe_a11y', 'lighthouse', 'playwright_cdp_har']);

export function isProfileIndependentEngine(engineId: EngineId): boolean {
  return PROFILE_INDEPENDENT.has(engineId);
}

export function supportsEngineProfile(engineId: EngineId, profile: Pick<BrowserProfile, 'browser' | 'isMobile'>): boolean {
  return isProfileIndependentEngine(engineId) ||
    ((!CHROMIUM_ONLY.has(engineId) || profile.browser === 'chromium') && !(profile.browser === 'firefox' && profile.isMobile));
}

export function auditEngineCapabilities(engineId: EngineId, browser: BrowserProfile['browser']): string[] {
  const adapter = ENGINE_REGISTRY[engineId];
  return [...new Set(isProfileIndependentEngine(engineId) ? adapter.capabilities() : [...adapter.capabilities(), `playwright_${browser}`])];
}

export const ENGINE_REGISTRY: Record<EngineId, EngineAdapter> = {
  playwright_health: playwrightHealthAdapter,
  html_seo: htmlSeoAdapter,
  broken_links: brokenLinksAdapter,
  axe_a11y: axeA11yAdapter,
  lighthouse: lighthouseAdapter,
  responsive_dom: responsiveDomAdapter,
  playwright_cdp_har: playwrightCdpHarAdapter,
  sitespeed_perf: sitespeedPerfAdapter,
  visual_regression: visualRegressionAdapter,
  passive_security: passiveSecurityEngineAdapter,
};

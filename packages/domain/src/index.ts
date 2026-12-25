import { createHash } from 'node:crypto';
import type { CapabilityDescriptor, FindingLifecycle, Observation, Role } from '@qa/contracts';

export type Permission =
  | 'org:read'
  | 'org:manage_members'
  | 'audit:read'
  | 'project:read'
  | 'project:write'
  | 'target_authz:write'
  | 'run:start'
  | 'run:cancel'
  | 'finding:triage'
  | 'finding:retest'
  | 'runner:manage'
  | 'artifact:read'
  | 'report:export';

const ROLE_PERMISSIONS: Record<Role, Set<Permission>> = {
  org_owner: new Set([
    'org:read',
    'org:manage_members',
    'audit:read',
    'project:read',
    'project:write',
    'target_authz:write',
    'run:start',
    'run:cancel',
    'finding:triage',
    'finding:retest',
    'runner:manage',
    'artifact:read',
    'report:export',
  ]),
  org_admin: new Set([
    'org:read',
    'org:manage_members',
    'audit:read',
    'project:read',
    'project:write',
    'target_authz:write',
    'run:start',
    'run:cancel',
    'finding:triage',
    'finding:retest',
    'runner:manage',
    'artifact:read',
    'report:export',
  ]),
  qa_manager: new Set([
    'org:read',
    'audit:read',
    'project:read',
    'project:write',
    'target_authz:write',
    'run:start',
    'run:cancel',
    'finding:triage',
    'finding:retest',
    'runner:manage',
    'artifact:read',
    'report:export',
  ]),
  qa_engineer: new Set([
    'org:read',
    'project:read',
    'project:write',
    'run:start',
    'run:cancel',
    'finding:triage',
    'finding:retest',
    'artifact:read',
    'report:export',
  ]),
  developer: new Set([
    'org:read',
    'project:read',
    'finding:triage',
    'finding:retest',
    'artifact:read',
    'report:export',
  ]),
  viewer: new Set(['org:read', 'project:read', 'artifact:read', 'report:export']),
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function computeFindingFingerprint(obs: Pick<Observation, 'ruleId' | 'category' | 'fingerprintParts'>): string {
  const canonical = [obs.category, obs.ruleId, ...obs.fingerprintParts].join('|');
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 32);
}

const VALID_TRANSITIONS: Record<FindingLifecycle, Set<FindingLifecycle>> = {
  candidate: new Set(['verified_open', 'unconfirmed', 'false_positive', 'acknowledged']),
  verified_open: new Set(['acknowledged', 'false_positive', 'ready_for_retest', 'retesting']),
  unconfirmed: new Set(['verified_open', 'false_positive']),
  false_positive: new Set(['verified_open', 'reopened']),
  acknowledged: new Set(['ready_for_retest', 'retesting', 'false_positive']),
  ready_for_retest: new Set(['retesting']),
  retesting: new Set(['fixed', 'reopened', 'inconclusive']),
  fixed: new Set(['reopened', 'ready_for_retest', 'retesting']),
  reopened: new Set(['acknowledged', 'ready_for_retest', 'retesting', 'false_positive']),
  inconclusive: new Set(['ready_for_retest', 'retesting', 'verified_open', 'false_positive']),
};

export function canTransitionFinding(from: FindingLifecycle, to: FindingLifecycle): boolean {
  if (from === to) return true;
  return VALID_TRANSITIONS[from]?.has(to) ?? false;
}

export function getPlatformCapabilities(opts: {
  playwrightAvailable: boolean;
  lighthouseAvailable: boolean;
  axeAvailable: boolean;
}): CapabilityDescriptor[] {
  return [
    {
      id: 'playwright_health',
      name: 'Playwright Page & Browser Health',
      phase: 1,
      state: opts.playwrightAvailable ? 'available' : 'unavailable',
      version: null,
      reason: opts.playwrightAvailable ? null : 'Playwright Chromium binary not detected',
      requiresApiKey: false,
    },
    {
      id: 'html_seo',
      name: 'Deterministic HTML & Site SEO Rules',
      phase: 1,
      state: 'available',
      version: '1.0.0',
      reason: null,
      requiresApiKey: false,
    },
    {
      id: 'broken_links',
      name: 'HTTP Broken Link & Asset Checker',
      phase: 1,
      state: 'available',
      version: '1.0.0',
      reason: null,
      requiresApiKey: false,
    },
    {
      id: 'axe_a11y',
      name: 'axe-core Accessibility Audit',
      phase: 1,
      state: opts.playwrightAvailable && opts.axeAvailable ? 'available' : 'unavailable',
      version: null,
      reason: opts.playwrightAvailable && opts.axeAvailable ? null : 'Requires Playwright + @axe-core/playwright',
      requiresApiKey: false,
    },
    {
      id: 'lighthouse',
      name: 'Lighthouse Local Lab Audit',
      phase: 1,
      state: opts.lighthouseAvailable ? 'available' : 'unavailable',
      version: null,
      reason: opts.lighthouseAvailable ? null : 'Requires local Chrome/Chromium and lighthouse package',
      requiresApiKey: false,
    },
    {
      id: 'responsive_dom',
      name: 'Responsive DOM & Screenshot Audit',
      phase: 1,
      state: opts.playwrightAvailable ? 'available' : 'unavailable',
      version: null,
      reason: opts.playwrightAvailable ? null : 'Requires Playwright Chromium binary',
      requiresApiKey: false,
    },
  ];
}

export * from './regression.js';
export * from './capability-registry.js';
export * from './local-resources.js';

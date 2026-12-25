import { describe, expect, it } from 'vitest';
import { RoleSchema, type Role } from '@qa/contracts';
import {
  canTransitionFinding,
  computeFindingFingerprint,
  getPlatformCapabilities,
  hasPermission,
} from './index.js';

describe('@qa/domain', () => {
  it('enforces RBAC role permissions across all 6 tenant roles', () => {


    expect(hasPermission('org_owner', 'target_authz:write')).toBe(true);

    expect(hasPermission('org_admin', 'org:manage_members')).toBe(true);

    expect(hasPermission('qa_manager', 'target_authz:write')).toBe(true);
    expect(hasPermission('qa_manager', 'audit:read')).toBe(true);
    expect(hasPermission('qa_manager', 'runner:manage')).toBe(true);

    expect(hasPermission('qa_engineer', 'run:start')).toBe(true);
    expect(hasPermission('qa_engineer', 'target_authz:write')).toBe(false);

    expect(hasPermission('developer', 'finding:retest')).toBe(true);
    expect(hasPermission('developer', 'project:write')).toBe(false);

    expect(hasPermission('viewer', 'artifact:read')).toBe(true);
    expect(hasPermission('viewer', 'run:start')).toBe(false);
  });

  it('rejects unsupported roles without granting access to evidence or credentials', () => {
    for (const role of ['platform_superadmin', 'platform_operator']) {
      expect(RoleSchema.safeParse(role).success).toBe(false);
      expect(hasPermission(role as Role, 'artifact:read')).toBe(false);
      expect(hasPermission(role as Role, 'target_authz:write')).toBe(false);
    }
  });

  it('computes deterministic finding fingerprints', () => {
    const f1 = computeFindingFingerprint({
      category: 'links',
      ruleId: 'broken-internal-link',
      fingerprintParts: ['http://127.0.0.1:13100/missing'],
    });
    const f2 = computeFindingFingerprint({
      category: 'links',
      ruleId: 'broken-internal-link',
      fingerprintParts: ['http://127.0.0.1:13100/missing'],
    });
    expect(f1).toBe(f2);
    expect(f1).toHaveLength(32);
  });

  it('validates finding lifecycle transitions', () => {
    expect(canTransitionFinding('verified_open', 'ready_for_retest')).toBe(true);
    expect(canTransitionFinding('retesting', 'fixed')).toBe(true);
    expect(canTransitionFinding('retesting', 'inconclusive')).toBe(true);
    expect(canTransitionFinding('viewer' as never, 'fixed')).toBe(false);
  });

  it('reports only included browser capabilities', () => {
    const caps = getPlatformCapabilities({
      playwrightAvailable: true,
      lighthouseAvailable: true,
      axeAvailable: true,
    });
    expect(caps.find((c) => c.id === 'html_seo')?.state).toBe('available');
    expect(caps.some((c) => c.id === 'mobile_lab')).toBe(false);
  });
});

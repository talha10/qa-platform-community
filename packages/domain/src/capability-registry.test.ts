import { describe, expect, it } from 'vitest';
import { CapabilityRegistryEntrySchema } from '@qa/contracts';
import {
  buildCapabilityRegistry,
  buildExtendedCapabilityRegistry,
  CAPABILITY_REGISTRY_IDS,
  type CapabilityRegistryId,
  type OperationalStatus,
} from './index.js';

const REQUIRED_IDS: CapabilityRegistryId[] = [
  'playwright_health',
  'html_seo',
  'broken_links',
  'axe_a11y',
  'lighthouse',
  'responsive_dom',
  'playwright_cdp_har',
  'sitespeed_docker',
  'visual_regression',
  'functional_playwright',
  'http_api',
  'ro_postgres',
  'k6_load',
  'passive_security',
  'zap_nuclei_trivy',
  'mcp_server',
];

describe('buildCapabilityRegistry', () => {
  it('covers all local engines and adapters with valid schema entries', () => {
    const entries = buildCapabilityRegistry({});
    const ids = entries.map((e) => e.id);

    for (const id of REQUIRED_IDS) {
      expect(ids).toContain(id);
    }
    expect(entries).toHaveLength(CAPABILITY_REGISTRY_IDS.length);

    for (const entry of entries) {
      expect(() => CapabilityRegistryEntrySchema.parse(entry)).not.toThrow();
    }
  });

  it('preserves pending qualification for unverified external binaries', () => {
    const entries = buildCapabilityRegistry({});
    const byId = new Map(entries.map((e) => [e.id, e]));

    const pendingBinaryIds: CapabilityRegistryId[] = [
      'sitespeed_docker',
      'k6_load',
      'zap_nuclei_trivy',
    ];

    for (const id of pendingBinaryIds) {
      const entry = byId.get(id);
      expect(entry, `missing ${id}`).toBeDefined();
      expect(entry?.available).toBe(false);
      expect(entry?.qualification).toBe('implemented_pending_binary');
      expect(entry?.installedVersion).toBeNull();
      expect(entry?.installPrerequisites).toBeTruthy();
    }

  });

  it('requires execution evidence in addition to availability or a qualification claim', () => {
    const registry = buildExtendedCapabilityRegistry({
      playwrightHealth: { available: true, version: '1.2.3', qualification: 'genuinely_qualified' },
      htmlSeo: { available: true, lastSuccessfulExecution: '2026-12-15T10:00:00Z' },
      brokenLinks: { available: true, qualificationEvidence: 'Version detected' },
    });
    for (const id of ['playwright_health', 'html_seo', 'broken_links']) {
      expect(registry.find(item => item.id === id)).toMatchObject({
        available: true, runtimeAvailable: true, operationalStatus: 'configured',
        executableHealth: 'unverified', qualificationEvidence: null, lastSuccessfulExecution: null,
      });
    }
  });

  it('strictly distinguishes genuinely_qualified, protocol_tested, implemented_pending_binary, and unavailable', () => {
    const executed = { available: true, lastSuccessfulExecution: '2026-12-15T10:00:00Z', qualificationEvidence: 'Controlled fixture execution' };
    const entries = buildCapabilityRegistry({
      playwrightHealth: { ...executed, version: '1.50.1' },
      htmlSeo: executed,
      axeA11y: { available: true, version: '4.10.2' },
      lighthouse: { available: false },
      playwrightCdpHar: { ...executed, version: '1.50.1' },
      httpApi: { available: false, protocolTested: true },
      roPostgres: { available: false, protocolTested: true },
      mcpServer: { available: true, protocolTested: true },
    });

    const byId = new Map(entries.map((e) => [e.id, e]));

    // genuinely_qualified
    expect(byId.get('playwright_health')?.qualification).toBe('genuinely_qualified');
    expect(byId.get('playwright_health')?.available).toBe(true);
    expect(byId.get('playwright_health')?.configurationStatus).toBe('configured');
    expect(byId.get('playwright_health')?.installPrerequisites).toBeNull();
    expect(byId.get('html_seo')?.qualification).toBe('genuinely_qualified');
    expect(byId.get('playwright_cdp_har')?.qualification).toBe('genuinely_qualified');

    // protocol_tested (test double / in-process protocol, not live external service)
    expect(byId.get('http_api')?.qualification).toBe('protocol_tested');
    expect(byId.get('http_api')?.available).toBe(false);
    expect(byId.get('http_api')?.configurationStatus).toBe('unconfigured');
    expect(byId.get('ro_postgres')?.qualification).toBe('protocol_tested');
    expect(byId.get('mcp_server')?.qualification).toBe('protocol_tested');

    // implemented_pending_binary
    expect(byId.get('sitespeed_docker')?.qualification).toBe('implemented_pending_binary');
    expect(byId.get('k6_load')?.qualification).toBe('implemented_pending_binary');

    // unavailable
    expect(byId.get('lighthouse')?.qualification).toBe('unavailable');
    expect(byId.get('lighthouse')?.available).toBe(false);
    expect(byId.get('lighthouse')?.configurationStatus).toBe('missing_dependency');
  });

  it('never conflates Playwright CDP/HAR with Sitespeed.io Docker', () => {
    const entries = buildCapabilityRegistry({
      playwrightCdpHar: { available: true, version: '1.50.1', lastSuccessfulExecution: '2026-12-15T10:00:00Z',
        qualificationEvidence: 'Controlled HAR fixture execution' },
      sitespeedDocker: { available: false },
    });

    const cdp = entries.find((e) => e.id === 'playwright_cdp_har');
    const sitespeed = entries.find((e) => e.id === 'sitespeed_docker');

    expect(cdp?.qualification).toBe('genuinely_qualified');
    expect(cdp?.limitations).toContain('distinct from Sitespeed.io Docker');
    expect(sitespeed?.qualification).toBe('implemented_pending_binary');
    expect(sitespeed?.available).toBe(false);
  });
});

describe('buildExtendedCapabilityRegistry', () => {
  const VALID_OPERATIONAL_STATES: OperationalStatus[] = [
    'installed',
    'configured',
    'protocol_tested',
    'genuinely_qualified',
    'degraded',
    'unavailable',
    'blocked_by_authorization',
  ];

  it('exposes all extended metadata fields for every local capability', () => {
    const entries = buildExtendedCapabilityRegistry({});
    expect(entries).toHaveLength(16);

    for (const entry of entries) {
      expect(() => CapabilityRegistryEntrySchema.parse(entry)).not.toThrow();
      expect(['installed', 'not_installed', 'built_in']).toContain(entry.installedStatus);
      expect(['configured', 'missing_dependency', 'unconfigured']).toContain(entry.configStatus);
      expect(typeof entry.runtimeAvailable).toBe('boolean');
      expect(['healthy', 'degraded', 'unavailable', 'unverified']).toContain(entry.executableHealth);
      expect(entry.lastSuccessfulExecution === null || typeof entry.lastSuccessfulExecution === 'string').toBe(true);
      expect(entry.qualificationEvidence === null || typeof entry.qualificationEvidence === 'string').toBe(true);
      expect(['mandatory', 'optional']).toContain(entry.mandatoryOrOptional);
      expect(entry.licenseSpdx.length).toBeGreaterThan(0);
      expect(entry.resourceRequirements.minRamMb).toBeGreaterThan(0);
      expect(entry.resourceRequirements.diskMb).toBeGreaterThan(0);
      expect(typeof entry.resourceRequirements.requiresDocker).toBe('boolean');
      expect(typeof entry.resourceRequirements.requiresNetwork).toBe('boolean');
      expect(VALID_OPERATIONAL_STATES).toContain(entry.operationalStatus);
    }
  });

  it('supports all 7 strict operationalStatus states without conflating them', () => {
    const entries = buildExtendedCapabilityRegistry({
      playwrightHealth: {
        available: true,
        version: '1.50.1',
        lastSuccessfulExecution: '2026-12-15T10:00:00.000Z',
        qualificationEvidence: 'vitest: phase1 playwright health passed',
      },
      httpApi: { available: false, protocolTested: true },
      k6Load: { available: false, installed: true },
      roPostgres: { available: true, qualification: 'unavailable' },
      lighthouse: { available: true, degraded: true },
      zapNucleiTrivy: { available: true, blockedByAuthorization: true },
      sitespeedDocker: { available: false },
    });

    const byId = new Map(entries.map((e) => [e.id, e]));

    expect(byId.get('playwright_health')?.operationalStatus).toBe('genuinely_qualified');
    expect(byId.get('playwright_health')?.runtimeAvailable).toBe(true);
    expect(byId.get('playwright_health')?.executableHealth).toBe('healthy');
    expect(byId.get('playwright_health')?.lastSuccessfulExecution).toBe('2026-12-15T10:00:00.000Z');
    expect(byId.get('playwright_health')?.qualificationEvidence).toBe('vitest: phase1 playwright health passed');

    expect(byId.get('http_api')?.operationalStatus).toBe('protocol_tested');
    expect(byId.get('http_api')?.runtimeAvailable).toBe(false);

    expect(byId.get('k6_load')?.operationalStatus).toBe('installed');
    expect(byId.get('k6_load')?.installedStatus).toBe('installed');
    expect(byId.get('k6_load')?.runtimeAvailable).toBe(false);

    expect(byId.get('ro_postgres')?.operationalStatus).toBe('configured');

    expect(byId.get('lighthouse')?.operationalStatus).toBe('degraded');
    expect(byId.get('lighthouse')?.executableHealth).toBe('degraded');
    expect(byId.get('lighthouse')?.runtimeAvailable).toBe(false);

    expect(byId.get('zap_nuclei_trivy')?.operationalStatus).toBe('blocked_by_authorization');
    expect(byId.get('zap_nuclei_trivy')?.runtimeAvailable).toBe(false);

    expect(byId.get('sitespeed_docker')?.operationalStatus).toBe('unavailable');
    expect(byId.get('sitespeed_docker')?.installedStatus).toBe('not_installed');
    expect(byId.get('sitespeed_docker')?.resourceRequirements.requiresDocker).toBe(true);
  });
});

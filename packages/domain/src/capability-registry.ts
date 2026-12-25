import {
  CapabilityRegistryEntrySchema,
  type CapabilityRegistryEntry,
  type QualificationLevel,
} from '@qa/contracts';

export type OperationalStatus =
  | 'installed'
  | 'configured'
  | 'protocol_tested'
  | 'genuinely_qualified'
  | 'degraded'
  | 'unavailable'
  | 'blocked_by_authorization';

export type InstalledStatus = 'installed' | 'not_installed' | 'built_in';
export type ExecutableHealth = 'healthy' | 'degraded' | 'unavailable' | 'unverified';
export type MandatoryOrOptional = 'mandatory' | 'optional';

export interface ResourceRequirements {
  minRamMb: number;
  diskMb: number;
  requiresDocker: boolean;
  requiresNetwork: boolean;
  notes?: string;
}

export interface ExtendedCapabilityEntry extends CapabilityRegistryEntry {
  installedStatus: InstalledStatus;
  configStatus: CapabilityRegistryEntry['configurationStatus'];
  runtimeAvailable: boolean;
  executableHealth: ExecutableHealth;
  lastSuccessfulExecution: string | null;
  qualificationEvidence: string | null;
  mandatoryOrOptional: MandatoryOrOptional;
  licenseSpdx: string;
  resourceRequirements: ResourceRequirements;
  operationalStatus: OperationalStatus;
}

export interface CapabilityProbeState {
  available?: boolean;
  version?: string | null;
  qualification?: QualificationLevel;
  protocolTested?: boolean;
  lastVerificationResult?: string;
  limitations?: string;
  installed?: boolean;
  configured?: boolean;
  degraded?: boolean;
  blockedByAuthorization?: boolean;
  executableHealth?: ExecutableHealth;
  lastSuccessfulExecution?: string | null;
  qualificationEvidence?: string | null;
}

export interface CapabilityProbes {
  playwrightHealth?: CapabilityProbeState;
  htmlSeo?: CapabilityProbeState;
  brokenLinks?: CapabilityProbeState;
  axeA11y?: CapabilityProbeState;
  lighthouse?: CapabilityProbeState;
  responsiveDom?: CapabilityProbeState;
  playwrightCdpHar?: CapabilityProbeState;
  sitespeedDocker?: CapabilityProbeState;
  visualRegression?: CapabilityProbeState;
  functionalPlaywright?: CapabilityProbeState;
  httpApi?: CapabilityProbeState;
  roPostgres?: CapabilityProbeState;
  k6Load?: CapabilityProbeState;
  passiveSecurity?: CapabilityProbeState;
  zapNucleiTrivy?: CapabilityProbeState;
  mcpServer?: CapabilityProbeState;
}

export const CAPABILITY_REGISTRY_IDS = [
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
] as const;

export type CapabilityRegistryId = (typeof CAPABILITY_REGISTRY_IDS)[number];

interface CapabilitySpec {
  id: CapabilityRegistryId;
  name: string;
  phase: number;
  requiredDependencies: string[];
  defaultAvailable: boolean;
  defaultVersion: string;
  defaultUnqualifiedLevel: Exclude<QualificationLevel, 'genuinely_qualified'>;
  defaultUnconfiguredStatus: 'missing_dependency' | 'unconfigured';
  availableLimitations: string;
  unavailableLimitations: string;
  installPrerequisites: string | null;
  availableVerificationResult: string;
  unavailableVerificationResult: string;
  protocolTestedVerificationResult?: string;
}

function resolveEntry(spec: CapabilitySpec, probe?: CapabilityProbeState): CapabilityRegistryEntry {
  const available = probe?.available ?? spec.defaultAvailable;
  const protocolTested = probe?.protocolTested ?? false;

  // Readiness and execution are independent. Version probes never supply run evidence.
  const executed = available && !probe?.blockedByAuthorization && !probe?.degraded &&
    Boolean(probe?.qualificationEvidence?.trim()) && Boolean(probe?.lastSuccessfulExecution) &&
    Number.isFinite(Date.parse(probe?.lastSuccessfulExecution ?? ''));
  const qualification: QualificationLevel = executed ? 'genuinely_qualified'
    : protocolTested || probe?.qualification === 'protocol_tested' ? 'protocol_tested'
    : probe?.qualification === 'implemented_pending_binary' ? 'implemented_pending_binary'
    : available || probe?.qualification ? 'unavailable'
    : spec.defaultUnqualifiedLevel;

  const configurationStatus: CapabilityRegistryEntry['configurationStatus'] = available
    ? 'configured'
    : spec.defaultUnconfiguredStatus;

  const installedVersion = probe?.installed || available ? (probe?.version ?? null) : null;

  const limitations =
    probe?.limitations ?? (available ? spec.availableLimitations : spec.unavailableLimitations);

  const lastVerificationResult = probe?.lastVerificationResult ??
    (executed ? probe?.qualificationEvidence ?? spec.availableVerificationResult
      : qualification === 'protocol_tested' ? spec.protocolTestedVerificationResult ?? 'Protocol checks only. Live execution is unverified.'
      : available ? 'Configured. No successful execution evidence supplied.'
      : spec.unavailableVerificationResult);

  return CapabilityRegistryEntrySchema.parse({
    id: spec.id,
    name: spec.name,
    phase: spec.phase,
    available,
    installedVersion,
    requiredDependencies: spec.requiredDependencies,
    configurationStatus,
    qualification,
    limitations,
    installPrerequisites: available ? null : spec.installPrerequisites,
    lastVerificationResult,
  });
}

interface EngineExtendedMetadata {
  mandatoryOrOptional: MandatoryOrOptional;
  licenseSpdx: string;
  builtIn: boolean;
  resourceRequirements: ResourceRequirements;
}

const EXTENDED_ENGINE_METADATA: Record<CapabilityRegistryId, EngineExtendedMetadata> = {
  playwright_health: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'Apache-2.0',
    builtIn: false,
    resourceRequirements: { minRamMb: 512, diskMb: 450, requiresDocker: false, requiresNetwork: false, notes: 'Headless Chromium browser binary' },
  },
  html_seo: {
    mandatoryOrOptional: 'mandatory',
    licenseSpdx: 'MIT',
    builtIn: true,
    resourceRequirements: { minRamMb: 64, diskMb: 5, requiresDocker: false, requiresNetwork: false },
  },
  broken_links: {
    mandatoryOrOptional: 'mandatory',
    licenseSpdx: 'MIT',
    builtIn: true,
    resourceRequirements: { minRamMb: 64, diskMb: 5, requiresDocker: false, requiresNetwork: true, notes: 'Scoped to authorized target origins' },
  },
  axe_a11y: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'MPL-2.0',
    builtIn: false,
    resourceRequirements: { minRamMb: 512, diskMb: 460, requiresDocker: false, requiresNetwork: false },
  },
  lighthouse: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'Apache-2.0',
    builtIn: false,
    resourceRequirements: { minRamMb: 1024, diskMb: 500, requiresDocker: false, requiresNetwork: false },
  },
  responsive_dom: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'Apache-2.0',
    builtIn: false,
    resourceRequirements: { minRamMb: 512, diskMb: 450, requiresDocker: false, requiresNetwork: false },
  },
  playwright_cdp_har: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'Apache-2.0',
    builtIn: false,
    resourceRequirements: { minRamMb: 512, diskMb: 450, requiresDocker: false, requiresNetwork: false },
  },
  sitespeed_docker: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'MIT',
    builtIn: false,
    resourceRequirements: { minRamMb: 2048, diskMb: 2500, requiresDocker: true, requiresNetwork: false, notes: 'Requires Docker daemon and sitespeedio/sitespeed.io image' },
  },
  visual_regression: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'ISC',
    builtIn: false,
    resourceRequirements: { minRamMb: 512, diskMb: 500, requiresDocker: false, requiresNetwork: false },
  },
  functional_playwright: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'Apache-2.0',
    builtIn: false,
    resourceRequirements: { minRamMb: 512, diskMb: 450, requiresDocker: false, requiresNetwork: false },
  },
  http_api: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'NOASSERTION',
    builtIn: true,
    resourceRequirements: { minRamMb: 128, diskMb: 5, requiresDocker: false, requiresNetwork: true },
  },
  ro_postgres: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'PostgreSQL',
    builtIn: false,
    resourceRequirements: { minRamMb: 128, diskMb: 10, requiresDocker: false, requiresNetwork: true, notes: 'Requires read-only PostgreSQL role' },
  },
  k6_load: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'AGPL-3.0',
    builtIn: false,
    resourceRequirements: { minRamMb: 256, diskMb: 80, requiresDocker: false, requiresNetwork: true },
  },
  passive_security: {
    mandatoryOrOptional: 'mandatory',
    licenseSpdx: 'MIT',
    builtIn: true,
    resourceRequirements: { minRamMb: 64, diskMb: 5, requiresDocker: false, requiresNetwork: true },
  },
  zap_nuclei_trivy: {
    mandatoryOrOptional: 'optional',
    licenseSpdx: 'Apache-2.0',
    builtIn: false,
    resourceRequirements: { minRamMb: 1024, diskMb: 800, requiresDocker: false, requiresNetwork: true, notes: 'ZAP (Apache-2.0), Trivy (Apache-2.0), Nuclei (MIT)' },
  },
  mcp_server: {
    mandatoryOrOptional: 'mandatory',
    licenseSpdx: 'MIT',
    builtIn: true,
    resourceRequirements: { minRamMb: 64, diskMb: 5, requiresDocker: false, requiresNetwork: false },
  },

};

function resolveOperationalStatus(
  base: CapabilityRegistryEntry,
  probe?: CapabilityProbeState,
): OperationalStatus {
  if (probe?.blockedByAuthorization) {
    return 'blocked_by_authorization';
  }
  if (probe?.degraded) {
    return 'degraded';
  }
  if (base.qualification === 'genuinely_qualified' && base.available) {
    return 'genuinely_qualified';
  }
  if (base.qualification === 'protocol_tested') {
    return 'protocol_tested';
  }
  if (base.available && base.configurationStatus === 'configured') {
    return 'configured';
  }
  if (probe?.installed) {
    return 'installed';
  }
  return 'unavailable';
}

function resolveExtendedEntry(
  spec: CapabilitySpec,
  probe?: CapabilityProbeState,
): ExtendedCapabilityEntry {
  const base = resolveEntry(spec, probe);
  const meta = EXTENDED_ENGINE_METADATA[spec.id];
  const operationalStatus = resolveOperationalStatus(base, probe);

  const installedStatus: InstalledStatus = meta.builtIn
    ? 'built_in'
    : base.available || probe?.installed
      ? 'installed'
      : 'not_installed';

  const qualified = base.qualification === 'genuinely_qualified';
  const executableHealth: ExecutableHealth = operationalStatus === 'degraded' ? 'degraded'
    : qualified ? 'healthy' : base.available || probe?.installed ? 'unverified' : 'unavailable';
  const qualificationEvidence = qualified ? probe?.qualificationEvidence ?? null : null;

  return {
    ...base,
    installedStatus,
    configStatus: base.configurationStatus,
    runtimeAvailable: base.available && operationalStatus !== 'degraded' && operationalStatus !== 'blocked_by_authorization',
    executableHealth,
    lastSuccessfulExecution: qualified ? probe?.lastSuccessfulExecution ?? null : null,
    qualificationEvidence,
    mandatoryOrOptional: meta.mandatoryOrOptional,
    licenseSpdx: meta.licenseSpdx,
    resourceRequirements: meta.resourceRequirements,
    operationalStatus,
  };
}

/**
 * Build the local capability qualification registry from runtime probe results.
 * Strictly distinguishes genuinely_qualified, protocol_tested, implemented_pending_binary,
 * and unavailable without ever claiming unverified binaries or external services are qualified.
 */
function buildCapabilitySpecs(
  probes: CapabilityProbes = {},
): Array<{ spec: CapabilitySpec; probe?: CapabilityProbeState }> {
  return [
    {
      spec: {
        id: 'playwright_health',
        name: 'Playwright Page & Browser Health',
        phase: 1,
        requiredDependencies: ['playwright', 'chromium'],
        defaultAvailable: false,
        defaultVersion: '1.50.1',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Local browser lab execution only; bounded by run scope and egress policy.',
        unavailableLimitations: 'Playwright Chromium binary not detected.',
        installPrerequisites: 'Install Playwright Chromium (`pnpm exec playwright install chromium`).',
        availableVerificationResult: 'Verified console, pageerror, and HTTP checks against @qa/fixture-site',
        unavailableVerificationResult: 'Not verified: Chromium binary not detected',
      },
      probe: probes.playwrightHealth,
    },
    {
      spec: {
        id: 'html_seo',
        name: 'Deterministic HTML & Site SEO Rules',
        phase: 1,
        requiredDependencies: ['node'],
        defaultAvailable: true,
        defaultVersion: '1.0.0',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Static HTML inspection only; client-rendered DOM mutations require Playwright.',
        unavailableLimitations: 'HTML/SEO analyzer disabled.',
        installPrerequisites: null,
        availableVerificationResult: 'Verified deterministic HTML & SEO rules against @qa/fixture-site',
        unavailableVerificationResult: 'Not verified: HTML/SEO analyzer disabled',
      },
      probe: probes.htmlSeo,
    },
    {
      spec: {
        id: 'broken_links',
        name: 'HTTP Broken Link & Asset Checker',
        phase: 1,
        requiredDependencies: ['node'],
        defaultAvailable: true,
        defaultVersion: '1.0.0',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Checks HTTP status codes within allowed origins; external link checks are opt-in.',
        unavailableLimitations: 'Broken link checker disabled.',
        installPrerequisites: null,
        availableVerificationResult: 'Verified SSRF-safe broken link detection against @qa/fixture-site',
        unavailableVerificationResult: 'Not verified: broken link checker disabled',
      },
      probe: probes.brokenLinks,
    },
    {
      spec: {
        id: 'axe_a11y',
        name: 'axe-core Accessibility Audit',
        phase: 1,
        requiredDependencies: ['playwright', '@axe-core/playwright'],
        defaultAvailable: false,
        defaultVersion: '4.10.2',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Automated WCAG checks cover a subset of accessibility criteria; manual review still required.',
        unavailableLimitations: 'Requires Playwright Chromium and @axe-core/playwright.',
        installPrerequisites: 'Install Playwright Chromium and @axe-core/playwright.',
        availableVerificationResult: 'Verified axe-core WCAG violation detection on @qa/fixture-site',
        unavailableVerificationResult: 'Not verified: missing Playwright or @axe-core/playwright',
      },
      probe: probes.axeA11y,
    },
    {
      spec: {
        id: 'lighthouse',
        name: 'Lighthouse Local Lab Audit',
        phase: 1,
        requiredDependencies: ['lighthouse', 'chromium'],
        defaultAvailable: false,
        defaultVersion: '12.4.0',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Local lab metrics only; scores depend on host CPU/network conditions.',
        unavailableLimitations: 'Requires local Chrome/Chromium and lighthouse package.',
        installPrerequisites: 'Install lighthouse and local Chromium binary.',
        availableVerificationResult: 'Verified Lighthouse local lab audit against @qa/fixture-site',
        unavailableVerificationResult: 'Not verified: Lighthouse or Chromium not detected',
      },
      probe: probes.lighthouse,
    },
    {
      spec: {
        id: 'responsive_dom',
        name: 'Responsive DOM & Screenshot Audit',
        phase: 1,
        requiredDependencies: ['playwright'],
        defaultAvailable: false,
        defaultVersion: '1.0.0',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Viewport emulation only; not physical device rendering.',
        unavailableLimitations: 'Requires Playwright browser binaries.',
        installPrerequisites: 'Install Playwright browser binaries.',
        availableVerificationResult: 'Verified multi-viewport overflow and screenshot capture on @qa/fixture-site',
        unavailableVerificationResult: 'Not verified: Playwright browser binary not detected',
      },
      probe: probes.responsiveDom,
    },
    {
      spec: {
        id: 'playwright_cdp_har',
        name: 'Playwright CDP & HAR Performance Lab',
        phase: 2,
        requiredDependencies: ['playwright', 'chromium'],
        defaultAvailable: false,
        defaultVersion: '1.50.1',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Playwright CDP/HAR lab timing only; distinct from Sitespeed.io Docker / Browsertime.',
        unavailableLimitations: 'Requires Playwright Chromium for CDP/HAR performance tracing.',
        installPrerequisites: 'Install Playwright Chromium (`pnpm exec playwright install chromium`).',
        availableVerificationResult: 'Verified Playwright CDP/HAR performance metrics against @qa/fixture-site',
        unavailableVerificationResult: 'Not verified: Chromium CDP runtime not detected',
      },
      probe: probes.playwrightCdpHar,
    },
    {
      spec: {
        id: 'sitespeed_docker',
        name: 'Sitespeed.io Docker Performance Runner',
        phase: 2,
        requiredDependencies: ['docker', 'sitespeedio/sitespeed.io'],
        defaultAvailable: false,
        defaultVersion: 'docker',
        defaultUnqualifiedLevel: 'implemented_pending_binary',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Local Docker lab execution; requires Docker daemon and host CPU budget.',
        unavailableLimitations: 'Adapter and detectSitespeedDocker() implemented; real Sitespeed.io Docker execution is pending Docker daemon and sitespeedio/sitespeed.io image.',
        installPrerequisites: 'Install Docker Engine and pull `sitespeedio/sitespeed.io`.',
        availableVerificationResult: 'Verified Sitespeed.io Docker container execution against local target',
        unavailableVerificationResult: 'Pending binary: Docker daemon or sitespeedio/sitespeed.io image not detected',
      },
      probe: probes.sitespeedDocker,
    },
    {
      spec: {
        id: 'visual_regression',
        name: 'Cross-Browser Visual Regression & Masking',
        phase: 2,
        requiredDependencies: ['playwright', 'pixelmatch', 'pngjs'],
        defaultAvailable: false,
        defaultVersion: '1.0.0',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Pixel diff sensitivity depends on font rendering and dynamic-region masks.',
        unavailableLimitations: 'Requires Playwright browser binaries (Chromium/Firefox/WebKit).',
        installPrerequisites: 'Install Playwright browsers (`pnpm exec playwright install`).',
        availableVerificationResult: 'Verified Chromium/Firefox/WebKit screenshot diffing and dynamic-region masking',
        unavailableVerificationResult: 'Not verified: Playwright browsers not detected',
      },
      probe: probes.visualRegression,
    },
    {
      spec: {
        id: 'functional_playwright',
        name: 'Functional Playwright Flow Runner',
        phase: 2,
        requiredDependencies: ['playwright'],
        defaultAvailable: false,
        defaultVersion: '1.0.0',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Executes bounded TestStep/TestAssertion flows within allowed origins.',
        unavailableLimitations: 'Requires Playwright browser binaries.',
        installPrerequisites: 'Install Playwright browsers (`pnpm exec playwright install`).',
        availableVerificationResult: 'Verified generated .spec.ts and structured flow execution on @qa/fixture-site',
        unavailableVerificationResult: 'Not verified: Playwright browser binary not detected',
      },
      probe: probes.functionalPlaywright,
    },
    {
      spec: {
        id: 'http_api',
        name: 'HTTP API requests (local adapter)',
        phase: 4,
        requiredDependencies: ['node'],
        defaultAvailable: false,
        defaultVersion: '1.0.0',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'unconfigured',
        availableLimitations: 'Local HTTP adapter. Imported collections are data only.',
        unavailableLimitations: 'HTTP request adapter unavailable.',
        installPrerequisites: null,
        availableVerificationResult: 'HTTP adapter loaded. No request executed by this probe.',
        unavailableVerificationResult: 'HTTP adapter unavailable.',
      },
      probe: probes.httpApi,
    },
    {
      spec: {
        id: 'ro_postgres',
        name: 'Read-Only PostgreSQL Invariant Verifier',
        phase: 4,
        requiredDependencies: ['pg', 'postgresql'],
        defaultAvailable: false,
        defaultVersion: '16',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'unconfigured',
        availableLimitations: 'Enforces read-only transaction/role boundaries and row/timeout limits.',
        unavailableLimitations: 'No read-only target PostgreSQL connection configured or reachable.',
        installPrerequisites: 'Configure a read-only PostgreSQL role and connection string.',
        availableVerificationResult: 'Verified read-only SQL invariant queries and mutation rejection',
        unavailableVerificationResult: 'Not verified: read-only PostgreSQL target not configured',
        protocolTestedVerificationResult: 'Protocol-tested read-only SQL guardrails against local test database',
      },
      probe: probes.roPostgres,
    },
    {
      spec: {
        id: 'k6_load',
        name: 'k6 Scoped Load & Performance Runner',
        phase: 4,
        requiredDependencies: ['k6'],
        defaultAvailable: false,
        defaultVersion: '0.50.0',
        defaultUnqualifiedLevel: 'implemented_pending_binary',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Capped VU/duration budgets; requires explicit target authorization.',
        unavailableLimitations: 'Configuration and binary detection only. Load execution is disabled.',
        installPrerequisites: 'Installing k6 does not enable load execution.',
        availableVerificationResult: 'Verified bounded k6 load execution against local fixture',
        unavailableVerificationResult: 'Pending binary: k6 CLI binary not detected',
      },
      probe: probes.k6Load,
    },
    {
      spec: {
        id: 'passive_security',
        name: 'Passive HTTP Security Header & Cookie Audit',
        phase: 4,
        requiredDependencies: ['node'],
        defaultAvailable: true,
        defaultVersion: '1.0.0',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Passive header, CSP, CORS, and cookie flag inspection only; no active exploitation.',
        unavailableLimitations: 'Passive security analyzer disabled.',
        installPrerequisites: null,
        availableVerificationResult: 'Verified passive HTTP security header and cookie checks on @qa/fixture-site',
        unavailableVerificationResult: 'Not verified: passive security analyzer disabled',
      },
      probe: probes.passiveSecurity,
    },
    {
      spec: {
        id: 'zap_nuclei_trivy',
        name: 'Active Security Scanners (OWASP ZAP / Nuclei / Trivy)',
        phase: 4,
        requiredDependencies: ['zap', 'nuclei', 'trivy'],
        defaultAvailable: false,
        defaultVersion: 'detected',
        defaultUnqualifiedLevel: 'implemented_pending_binary',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Requires explicit active-scan authorization and isolated worker egress.',
        unavailableLimitations: 'Only passive fixture observations are supported.',
        installPrerequisites: 'Installing scanner binaries does not enable execution.',
        availableVerificationResult: 'Verified active/dependency security scan against authorized local target',
        unavailableVerificationResult: 'Pending binary: ZAP, Nuclei, and Trivy binaries not detected',
      },
      probe: probes.zapNucleiTrivy,
    },
    {
      spec: {
        id: 'mcp_server',
        name: 'QA Platform MCP Server (local JSON-RPC)',
        phase: 6,
        requiredDependencies: ['node'],
        defaultAvailable: true,
        defaultVersion: '1.0.0',
        defaultUnqualifiedLevel: 'unavailable',
        defaultUnconfiguredStatus: 'missing_dependency',
        availableLimitations: 'Read/trigger actions enforce server-side tenant authorization and target scope.',
        unavailableLimitations: 'MCP server disabled.',
        installPrerequisites: null,
        availableVerificationResult: 'Verified MCP JSON-RPC tool discovery and invocation',
        unavailableVerificationResult: 'Not verified: MCP server disabled',
        protocolTestedVerificationResult: 'Protocol-tested MCP JSON-RPC request/response handling in-process',
      },
      probe: probes.mcpServer,
    },
  ];
}

/**
 * Build the local capability qualification registry from runtime probe results.
 * Strictly distinguishes genuinely_qualified, protocol_tested, implemented_pending_binary,
 * and unavailable without ever claiming unverified binaries or external services are qualified.
 */
export function buildCapabilityRegistry(probes: CapabilityProbes = {}): CapabilityRegistryEntry[] {
  return buildCapabilitySpecs(probes).map(({ spec, probe }) => resolveEntry(spec, probe));
}

/**
 * Build the extended Phase 7A capability qualification registry with full operational status,
 * license SPDX, resource requirements, executable health, and qualification evidence for all 24 engines.
 */
export function buildExtendedCapabilityRegistry(
  probes: CapabilityProbes = {},
): ExtendedCapabilityEntry[] {
  return buildCapabilitySpecs(probes).map(({ spec, probe }) => resolveExtendedEntry(spec, probe));
}

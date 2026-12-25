import { z } from 'zod';

export const RoleSchema = z.enum([
  'org_owner',
  'org_admin',
  'qa_manager',
  'qa_engineer',
  'developer',
  'viewer',
]);
export type Role = z.infer<typeof RoleSchema>;

export const ProjectTypeSchema = z.enum([
  'website',
  'web_app',
  'api',
  'combined',
]);
export type ProjectType = z.infer<typeof ProjectTypeSchema>;

export const EnvironmentKindSchema = z.enum(['local', 'staging', 'production']);
export type EnvironmentKind = z.infer<typeof EnvironmentKindSchema>;

export const ScopeModeSchema = z.enum([
  'HOME_ONLY',
  'EXACT_URL',
  'URL_LIST',
  'SITEMAP',
  'FULL_SITE',
  'AUTHENTICATED',
  'INVENTORY_SELECTION',
  'WORKFLOWS',
  'FINDING_RETEST',
]);
export type ScopeMode = z.infer<typeof ScopeModeSchema>;

export const EngineIdSchema = z.enum([
  'playwright_health',
  'html_seo',
  'broken_links',
  'axe_a11y',
  'lighthouse',
  'responsive_dom',
  'playwright_cdp_har',
  'sitespeed_perf',
  'visual_regression',
  'passive_security',
]);
export type EngineId = z.infer<typeof EngineIdSchema>;

export const CapabilityStateSchema = z.enum([
  'available',
  'unavailable',
  'degraded',
  'planned_future_phase',
]);
export type CapabilityState = z.infer<typeof CapabilityStateSchema>;

export const CapabilityDescriptorSchema = z.object({
  id: z.string(),
  name: z.string(),
  phase: z.number().int().min(1),
  state: CapabilityStateSchema,
  version: z.string().nullable(),
  reason: z.string().nullable(),
  requiresApiKey: z.boolean().default(false),
});
export type CapabilityDescriptor = z.infer<typeof CapabilityDescriptorSchema>;

export const RunScopeSchema = z.object({
  mode: ScopeModeSchema,
  seeds: z.array(z.string().url()).default([]),
  allowedOrigins: z.array(z.string()).min(1),
  allowedPaths: z.array(z.string()).default(['/']),
  excludes: z.array(z.string()).default([]),
  roleContextRef: z.string().nullable().default(null),
  selectionInventoryId: z.string().uuid().nullable().optional(),
  selectedPageUrls: z.array(z.string().url()).default([]),
  retestFindingIds: z.array(z.string().uuid()).default([]),
  maxPages: z.number().int().min(1).max(1000).default(100),
  maxDepth: z.number().int().min(0).max(20).default(5),
  maxRequests: z.number().int().min(1).max(5000).default(300),
  wallTimeMs: z.number().int().min(5000).max(3600000).default(900000),
  concurrency: z.number().int().min(1).max(10).default(2),
  navigationTimeoutMs: z.number().int().min(1000).max(120000).default(20000),
  respectRobotsTxt: z.boolean().default(true),
  checkExternalLinks: z.boolean().default(false),
});
export type RunScope = z.infer<typeof RunScopeSchema>;

export const READ_ONLY_AUTH_CAPABILITY = 'auth_session_readonly_v1';
export const AUTH_SESSION_ENGINES = ['axe_a11y'] as const;

export const ReadOnlySessionSchema = z.object({
  origin: z.string().url(),
  approvedPages: z.array(z.string().regex(/^\/(?:[a-zA-Z0-9_.~/-])*$/).max(512)).min(1).max(50),
  verificationUrl: z.string().url().max(600),
  marker: z.string().trim().min(1).max(200),
  expiresAt: z.string().datetime(),
  cookieName: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/),
  cookieValue: z.string().min(1).max(4096).regex(/^[a-zA-Z0-9_.~+%/=-]+$/),
  inlineScriptSha256: z.string().regex(/^[A-Za-z0-9+/]{43}=$/).optional(),
}).strict();
export type ReadOnlySession = z.infer<typeof ReadOnlySessionSchema>;

export const BrowserProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  browser: z.enum(['chromium', 'firefox', 'webkit']).default('chromium'),
  viewport: z.object({
    width: z.number().int().min(200).max(4000),
    height: z.number().int().min(200).max(4000),
  }),
  orientation: z.enum(['portrait', 'landscape']).default('landscape'),
  isMobile: z.boolean().default(false),
  deviceScaleFactor: z.number().min(1).max(4).default(1),
  emulationLabel: z.string().default('emulated'),
});
export type BrowserProfile = z.infer<typeof BrowserProfileSchema>;

export const RunPlanSchema = z.object({
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
  environmentId: z.string().uuid(),
  initiatedBy: z.string().uuid(),
  targetAuthorizationId: z.string().uuid(),
  profileName: z.string().default('technical_custom'),
  scope: RunScopeSchema,
  modules: z.array(EngineIdSchema).min(1),
  browserProfiles: z.array(BrowserProfileSchema).min(1),
  credentialsRefId: z.string().uuid().nullable().default(null),
  allowPrivateTargets: z.boolean().default(false),
  configHash: z.string(),
  createdAt: z.string(),
});
export type RunPlan = z.infer<typeof RunPlanSchema>;

export const RunStatusSchema = z.enum([
  'draft',
  'queued',
  'discovering',
  'running',
  'verifying',
  'completed',
  'partial',
  'failed',
  'cancelled',
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const PageDispositionSchema = z.enum([
  'eligible',
  'non_html',
  'blocked_robots',
  'out_of_scope',
  'unreachable',
  'auth_required',
  'timeout',
  'duplicate_alias',
  'pending_budget',
  'forbidden_action',
  'error',
]);
export type PageDisposition = z.infer<typeof PageDispositionSchema>;

export const PageRecordSchema = z.object({
  id: z.string().uuid().optional(),
  inventoryId: z.string().uuid(),
  requestedUrl: z.string(),
  normalizedKey: z.string(),
  finalUrl: z.string().nullable(),
  canonicalHint: z.string().nullable(),
  roleKey: z.string().default('anonymous'),
  title: z.string().nullable(),
  statusCode: z.number().int().nullable(),
  mimeType: z.string().nullable(),
  depth: z.number().int().min(0),
  discoverySource: z.enum(['seed', 'sitemap', 'html_link', 'rendered_link', 'import', 'retest']),
  referringUrl: z.string().nullable(),
  disposition: PageDispositionSchema,
  reason: z.string().nullable(),
  redirects: z.array(z.string()).default([]),
  visitedAt: z.string().nullable(),
});
export type PageRecord = z.infer<typeof PageRecordSchema>;

export const JobStateSchema = z.enum([
  'pending',
  'leased',
  'executing',
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
  'lease_expired',
]);
export type JobState = z.infer<typeof JobStateSchema>;

export const EngineOutcomeSchema = z.enum([
  'passed',
  'failed_checks',
  'partial',
  'error',
  'skipped',
  'unsupported',
  'cancelled',
]);
export type EngineOutcome = z.infer<typeof EngineOutcomeSchema>;

export const SeveritySchema = z.enum(['critical', 'high', 'medium', 'low', 'info']);
export type Severity = z.infer<typeof SeveritySchema>;

export const ConfidenceSchema = z.enum(['confirmed', 'high', 'medium', 'heuristic']);
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const FindingLifecycleSchema = z.enum([
  'candidate',
  'verified_open',
  'unconfirmed',
  'false_positive',
  'acknowledged',
  'ready_for_retest',
  'retesting',
  'fixed',
  'reopened',
  'inconclusive',
]);
export type FindingLifecycle = z.infer<typeof FindingLifecycleSchema>;

export const ObservationSchema = z.object({
  ruleId: z.string(),
  category: z.enum(['health', 'seo', 'links', 'a11y', 'performance', 'responsive', 'security']),
  severity: SeveritySchema,
  confidence: ConfidenceSchema,
  title: z.string(),
  description: z.string(),
  actual: z.string(),
  expected: z.string(),
  expectationSource: z.string(),
  url: z.string(),
  selector: z.string().nullable().default(null),
  profileId: z.string().nullable().default(null),
  reproducibleSteps: z.array(z.string()).default([]),
  evidenceIds: z.array(z.string().uuid()).default([]),
  fingerprintParts: z.array(z.string()).min(1),
  remediation: z.string(),
  toolReference: z.string(),
  limitations: z.string().nullable().default(null),
});
export type Observation = z.infer<typeof ObservationSchema>;

export const MetricRecordSchema = z.object({
  name: z.string(),
  value: z.number(),
  unit: z.string(),
  labVsField: z.enum(['lab', 'field', 'deterministic']).default('deterministic'),
  profileId: z.string().nullable().default(null),
});
export type MetricRecord = z.infer<typeof MetricRecordSchema>;

export const EngineResultSchema = z.object({
  schemaVersion: z.literal('1.0'),
  engineId: EngineIdSchema,
  engineVersion: z.string(),
  runId: z.string().uuid(),
  jobId: z.string().uuid(),
  pageUrl: z.string().nullable(),
  profileId: z.string().nullable(),
  outcome: EngineOutcomeSchema,
  startedAt: z.string(),
  endedAt: z.string(),
  observations: z.array(ObservationSchema),
  metrics: z.array(MetricRecordSchema).default([]),
  evidenceIds: z.array(z.string().uuid()).default([]),
  coverageNote: z.string().nullable().default(null),
  diagnosticCode: z.string().nullable().default(null),
  diagnosticMessage: z.string().nullable().default(null),
});
export type EngineResult = z.infer<typeof EngineResultSchema>;

export const RetestOutcomeSchema = z.enum(['fixed', 'reopened', 'inconclusive']);
export type RetestOutcome = z.infer<typeof RetestOutcomeSchema>;

// --- Phase 2 Contracts ---
export const PerformanceConfigSchema = z.object({
  iterations: z.number().int().min(1).max(5).default(3),
  throttling: z.enum(['none', 'fast_3g', 'slow_4g']).default('none'),
  budgetLcpMs: z.number().int().positive().nullable().default(null),
  budgetTotalBytes: z.number().int().positive().nullable().default(null),
  budgetMaxRequests: z.number().int().positive().nullable().default(null),
});
export type PerformanceConfig = z.infer<typeof PerformanceConfigSchema>;

export const TestStepSchema = z.object({
  action: z.enum(['goto', 'click', 'fill', 'select', 'wait', 'screenshot']),
  target: z.string().default(''),
  value: z.string().default(''),
  description: z.string().default(''),
});
export type TestStep = z.infer<typeof TestStepSchema>;

export const TestAssertionSchema = z.object({
  type: z.enum(['url_contains', 'text_visible', 'element_visible', 'status_ok', 'title_contains']),
  target: z.string().default(''),
  expected: z.string(),
});
export type TestAssertion = z.infer<typeof TestAssertionSchema>;

// --- Phase 3 Contracts ---
export const ScheduleKindSchema = z.enum(['one_time', 'recurring', 'uptime_check']);
export type ScheduleKind = z.infer<typeof ScheduleKindSchema>;

export const ScheduleTargetKindSchema = z.enum([
  'technical_audit',
  'functional_suite',
  'visual_regression',
  'uptime_http',
]);
export type ScheduleTargetKind = z.infer<typeof ScheduleTargetKindSchema>;

export const ScheduleStateSchema = z.enum(['active', 'paused', 'disabled']);
export type ScheduleState = z.infer<typeof ScheduleStateSchema>;

export const RunComparisonCategorySchema = z.enum([
  'newly_detected',
  'previously_known',
  'recurring',
  'ready_for_retest',
  'resolved',
  'reopened',
  'inconclusive',
]);
export type RunComparisonCategory = z.infer<typeof RunComparisonCategorySchema>;

// --- Phase 4 Contracts ---
export const HttpMethodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
export type HttpMethod = z.infer<typeof HttpMethodSchema>;

export const ApiAssertionSchema = z.object({
  type: z.enum(['status_equals', 'header_contains', 'body_contains', 'latency_under_ms', 'json_schema']),
  target: z.string().default(''),
  expected: z.string(),
});
export type ApiAssertion = z.infer<typeof ApiAssertionSchema>;

export const SecurityProfileSchema = z.enum([
  'passive_baseline',
  'dynamic_active',
  'repo_sast_sca',
  'dependency_container',
]);
export type SecurityProfile = z.infer<typeof SecurityProfileSchema>;

export const SecurityConfidenceSchema = z.enum(['scanner_observation', 'confirmed', 'false_positive']);
export type SecurityConfidence = z.infer<typeof SecurityConfidenceSchema>;

// Local capability registry
export const QualificationLevelSchema = z.enum([
  'genuinely_qualified',
  'protocol_tested',
  'implemented_pending_binary',
  'unavailable',
]);
export type QualificationLevel = z.infer<typeof QualificationLevelSchema>;

export const CapabilityRegistryEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  phase: z.number().int().min(1),
  available: z.boolean(),
  installedVersion: z.string().nullable(),
  requiredDependencies: z.array(z.string()),
  configurationStatus: z.enum(['configured', 'missing_dependency', 'unconfigured']),
  qualification: QualificationLevelSchema,
  limitations: z.string(),
  installPrerequisites: z.string().nullable(),
  lastVerificationResult: z.string(),
});
export type CapabilityRegistryEntry = z.infer<typeof CapabilityRegistryEntrySchema>;

export const RunnerTrustTierSchema = z.enum([
  'standard_isolated',
  'private_network_authorized',
]);
export type RunnerTrustTier = z.infer<typeof RunnerTrustTierSchema>;

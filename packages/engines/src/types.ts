import type { BrowserProfile, EngineId, EngineResult, PerformanceConfig } from '@qa/contracts';
import type { AuthorizedReadOnlySession, EgressPolicy } from '@qa/discovery';
import type { LocalEvidenceStore, StoredArtifact } from '@qa/evidence';
import type { SeoAnalysisOutput } from './seo-analysis.js';

export interface EngineContext {
  orgId: string;
  runId: string;
  jobId: string;
  evidenceStore: LocalEvidenceStore;
  egressPolicy: EgressPolicy;
  readOnlySession?: AuthorizedReadOnlySession;
  analyzeSeo?: (input: { html: string; pageUrl: string; statusCode: number }, signal: AbortSignal) => Promise<SeoAnalysisOutput>;
  onArtifact?: (artifact: StoredArtifact & { kind: string }) => Promise<void>;
}

export interface VisualBaselineInput {
  id: string;
  approvedAt: string;
  baselineArtifactObjectKey: string;
  baselineArtifactId: string;
  baselineArtifactSha256: string;
  maskSelectors: string[];
  diffThreshold: number;
}

export interface EngineInput {
  pageUrl: string;
  profile: BrowserProfile;
  timeoutMs?: number;
  outgoingLinks?: Array<{ targetUrl: string; anchorText: string | null }>;
  perfConfig?: PerformanceConfig;
  visualBaseline?: VisualBaselineInput | null;
}

export interface EngineAdapter {
  id: EngineId;
  version: string;
  capabilities(): string[];
  run(ctx: EngineContext, input: EngineInput, signal?: AbortSignal): Promise<EngineResult>;
}

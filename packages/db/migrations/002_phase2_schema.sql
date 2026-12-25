-- 002_phase2_schema.sql
-- Phase 2: Advanced Performance, Visual Baselines, Functional Workspace, and reviewed healing

-- 1. Performance Budgets & Historical Timelines
CREATE TABLE IF NOT EXISTS performance_budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  route_pattern TEXT NOT NULL DEFAULT '/',
  profile_id TEXT NOT NULL DEFAULT 'desktop-1920',
  max_lcp_ms INT,
  max_cls NUMERIC(6,4),
  max_ttfb_ms INT,
  max_total_bytes INT,
  max_requests INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, environment_id, route_pattern, profile_id)
);

-- 2. Visual Baselines & Masks
CREATE TABLE IF NOT EXISTS visual_baselines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  page_url TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  browser TEXT NOT NULL DEFAULT 'chromium',
  artifact_id UUID NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  mask_selectors JSONB NOT NULL DEFAULT '[]'::jsonb,
  diff_threshold NUMERIC(6,4) NOT NULL DEFAULT 0.0100,
  approved_by UUID NOT NULL REFERENCES users(id),
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX IF NOT EXISTS idx_visual_baselines_lookup ON visual_baselines(org_id, project_id, environment_id, page_url, profile_id);

-- 3. Functional Testing Workspace: Requirements, Suites, Cases, Executions
CREATE TABLE IF NOT EXISTS requirements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  external_key TEXT NOT NULL,
  title TEXT NOT NULL,
  acceptance_criteria TEXT NOT NULL,
  provenance TEXT NOT NULL CHECK (provenance IN ('explicit_user', 'inferred_candidate')) DEFAULT 'explicit_user',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, external_key)
);

CREATE TABLE IF NOT EXISTS test_suites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  credentials_ref_id UUID REFERENCES credentials_refs(id),
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS test_cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  suite_id UUID NOT NULL REFERENCES test_suites(id) ON DELETE CASCADE,
  requirement_id UUID REFERENCES requirements(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  case_type TEXT NOT NULL CHECK (case_type IN ('functional', 'positive', 'negative', 'boundary')) DEFAULT 'functional',
  priority TEXT NOT NULL CHECK (priority IN ('critical', 'high', 'medium', 'low')) DEFAULT 'medium',
  provenance TEXT NOT NULL CHECK (provenance IN ('manual', 'deterministic_planned', 'ai_planned', 'recorded')) DEFAULT 'manual',
  preconditions TEXT NOT NULL DEFAULT '',
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  assertions JSONB NOT NULL DEFAULT '[]'::jsonb,
  cleanup_steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  version INT NOT NULL DEFAULT 1,
  review_status TEXT NOT NULL CHECK (review_status IN ('draft', 'approved', 'archived')) DEFAULT 'approved',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS test_case_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  suite_id UUID NOT NULL REFERENCES test_suites(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE,
  case_version INT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'error', 'skipped')),
  duration_ms INT NOT NULL DEFAULT 0,
  step_results JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_message TEXT,
  evidence_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  executed_by UUID REFERENCES users(id),
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tc_exec_case ON test_case_executions(org_id, case_id, executed_at DESC);

-- 4. Self-Healing Proposals (Versioned, Never Weakens Assertions)
CREATE TABLE IF NOT EXISTS healing_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE,
  step_index INT NOT NULL,
  old_locator TEXT NOT NULL,
  proposed_locator TEXT NOT NULL,
  semantic_rationale TEXT NOT NULL,
  assertion_preserved BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'rejected', 'rolled_back')) DEFAULT 'proposed',
  reviewed_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ
);

-- Enable & FORCE RLS on all new Phase 2 tenant-scoped tables
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'performance_budgets', 'visual_baselines', 'requirements',
    'test_suites', 'test_cases', 'test_case_executions',
    'healing_proposals'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid) WITH CHECK (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO qa_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO qa_app;

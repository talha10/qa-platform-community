-- 001_initial_schema.sql
-- Migration role: qa_migration (owner)
-- App role: qa_app (NOSUPERUSER NOBYPASSRLS)

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Core Identity & Tenancy (not RLS-gated on org_id for login/bootstrap)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('org_owner', 'org_admin', 'qa_engineer', 'developer', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id);

-- Projects, Environments & Target Authorizations
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('website', 'web_app', 'api', 'combined')),
  description TEXT NOT NULL DEFAULT '',
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  retention_days INT NOT NULL DEFAULT 30,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_projects_org ON projects(org_id);

CREATE TABLE IF NOT EXISTS environments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('local', 'staging', 'production')),
  base_url TEXT NOT NULL,
  build_ref TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, name)
);
CREATE INDEX IF NOT EXISTS idx_environments_org_project ON environments(org_id, project_id);

CREATE TABLE IF NOT EXISTS target_authorizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  allowed_origins JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_paths JSONB NOT NULL DEFAULT '["/"]'::jsonb,
  allow_private_network BOOLEAN NOT NULL DEFAULT FALSE,
  allow_active_security BOOLEAN NOT NULL DEFAULT FALSE,
  allow_load_test BOOLEAN NOT NULL DEFAULT FALSE,
  approved_by UUID NOT NULL REFERENCES users(id),
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_target_auth_org_env ON target_authorizations(org_id, environment_id);

CREATE TABLE IF NOT EXISTS credentials_refs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  role_label TEXT NOT NULL,
  auth_mode TEXT NOT NULL CHECK (auth_mode IN ('form_login', 'header_token', 'storage_state_ref')),
  login_url TEXT,
  username_selector TEXT,
  password_selector TEXT,
  submit_selector TEXT,
  logged_in_marker_selector TEXT,
  secret_vault_ref TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cred_refs_org ON credentials_refs(org_id, project_id);

-- Runners
CREATE TABLE IF NOT EXISTS runners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('online', 'offline', 'suspended')) DEFAULT 'offline',
  capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
  os_info TEXT NOT NULL DEFAULT '',
  last_heartbeat_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_runners_org ON runners(org_id);

-- Inventories & Discovery Graph
CREATE TABLE IF NOT EXISTS inventories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  frozen_at TIMESTAMPTZ,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_inventories_org ON inventories(org_id, project_id);

CREATE TABLE IF NOT EXISTS pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  inventory_id UUID NOT NULL REFERENCES inventories(id) ON DELETE CASCADE,
  requested_url TEXT NOT NULL,
  normalized_key TEXT NOT NULL,
  final_url TEXT,
  canonical_hint TEXT,
  role_key TEXT NOT NULL DEFAULT 'anonymous',
  title TEXT,
  status_code INT,
  mime_type TEXT,
  depth INT NOT NULL DEFAULT 0,
  discovery_source TEXT NOT NULL,
  referring_url TEXT,
  disposition TEXT NOT NULL,
  reason TEXT,
  redirects JSONB NOT NULL DEFAULT '[]'::jsonb,
  visited_at TIMESTAMPTZ,
  UNIQUE (inventory_id, normalized_key)
);
CREATE INDEX IF NOT EXISTS idx_pages_org_inv ON pages(org_id, inventory_id);

CREATE TABLE IF NOT EXISTS page_edges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  inventory_id UUID NOT NULL REFERENCES inventories(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  target_url TEXT NOT NULL,
  edge_type TEXT NOT NULL DEFAULT 'link',
  anchor_text TEXT
);
CREATE INDEX IF NOT EXISTS idx_page_edges_org_inv ON page_edges(org_id, inventory_id);

-- RunPlans, Runs & Durable Leased Jobs
CREATE TABLE IF NOT EXISTS run_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  initiated_by UUID NOT NULL REFERENCES users(id),
  target_authorization_id UUID NOT NULL REFERENCES target_authorizations(id),
  profile_name TEXT NOT NULL,
  scope JSONB NOT NULL,
  modules JSONB NOT NULL,
  browser_profiles JSONB NOT NULL,
  credentials_ref_id UUID REFERENCES credentials_refs(id),
  allow_private_targets BOOLEAN NOT NULL DEFAULT FALSE,
  config_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_run_plans_org ON run_plans(org_id, project_id);

CREATE TABLE IF NOT EXISTS runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  run_plan_id UUID NOT NULL REFERENCES run_plans(id),
  inventory_id UUID REFERENCES inventories(id),
  status TEXT NOT NULL CHECK (status IN ('draft', 'queued', 'discovering', 'running', 'verifying', 'completed', 'partial', 'failed', 'cancelled')),
  is_retest BOOLEAN NOT NULL DEFAULT FALSE,
  retest_of_finding_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  coverage_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_summary TEXT,
  cancel_requested_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_runs_org_status ON runs(org_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  job_kind TEXT NOT NULL CHECK (job_kind IN ('discover', 'audit_page', 'aggregate_run', 'retest_finding')),
  engine_id TEXT,
  page_id UUID REFERENCES pages(id) ON DELETE CASCADE,
  profile_id TEXT,
  required_capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
  input_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'leased', 'executing', 'succeeded', 'failed', 'skipped', 'cancelled', 'lease_expired')) DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 2,
  lease_owner UUID REFERENCES runners(id),
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  cancel_reason TEXT,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_jobs_poll ON jobs(state, lease_expires_at, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_org_run ON jobs(org_id, run_id);

CREATE TABLE IF NOT EXISTS engine_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  engine_id TEXT NOT NULL,
  engine_version TEXT NOT NULL,
  page_url TEXT,
  profile_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('passed', 'failed_checks', 'partial', 'error', 'skipped', 'unsupported', 'cancelled')),
  metrics JSONB NOT NULL DEFAULT '[]'::jsonb,
  coverage_note TEXT,
  diagnostic_code TEXT,
  diagnostic_message TEXT,
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (job_id)
);
CREATE INDEX IF NOT EXISTS idx_engine_results_org_run ON engine_results(org_id, run_id);

-- Artifacts & Evidence
CREATE TABLE IF NOT EXISTS artifacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INT NOT NULL,
  redacted BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_artifacts_org_run ON artifacts(org_id, run_id);

-- Findings, Occurrences & Retests
CREATE TABLE IF NOT EXISTS findings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  confidence TEXT NOT NULL,
  lifecycle TEXT NOT NULL CHECK (lifecycle IN ('candidate', 'verified_open', 'unconfirmed', 'false_positive', 'acknowledged', 'ready_for_retest', 'retesting', 'fixed', 'reopened', 'inconclusive')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  remediation TEXT NOT NULL,
  tool_reference TEXT NOT NULL,
  affected_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
  reproduction_count INT NOT NULL DEFAULT 1,
  retest_recipe JSONB NOT NULL DEFAULT '{}'::jsonb,
  first_seen_run_id UUID REFERENCES runs(id),
  last_seen_run_id UUID REFERENCES runs(id),
  assignee_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, project_id, environment_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_findings_org_proj ON findings(org_id, project_id, lifecycle);

CREATE TABLE IF NOT EXISTS occurrences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  finding_id UUID NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  selector TEXT,
  profile_id TEXT,
  actual TEXT NOT NULL,
  expected TEXT NOT NULL,
  expectation_source TEXT NOT NULL,
  evidence_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  reproducible_steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  limitations TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_occurrences_org_finding ON occurrences(org_id, finding_id);
CREATE INDEX IF NOT EXISTS idx_occurrences_org_run ON occurrences(org_id, run_id);

CREATE TABLE IF NOT EXISTS finding_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  finding_id UUID NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id),
  from_state TEXT,
  to_state TEXT NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  retest_run_id UUID REFERENCES runs(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_finding_history_org_finding ON finding_history(org_id, finding_id);

CREATE TABLE IF NOT EXISTS retest_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  finding_id UUID NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK (outcome IN ('pending', 'fixed', 'reopened', 'inconclusive')) DEFAULT 'pending',
  before_occurrence_id UUID REFERENCES occurrences(id),
  after_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_retest_runs_org ON retest_runs(org_id, finding_id);

-- Audit Events
CREATE TABLE IF NOT EXISTS audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id),
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_events_org ON audit_events(org_id, created_at DESC);

-- Enable and FORCE Row-Level Security on all tenant-scoped tables
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'projects', 'environments', 'target_authorizations', 'credentials_refs',
    'runners', 'inventories', 'pages', 'page_edges', 'run_plans', 'runs',
    'jobs', 'engine_results', 'artifacts', 'findings', 'occurrences',
    'finding_history', 'retest_runs'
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

-- Grant permissions to qa_app role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO qa_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO qa_app;

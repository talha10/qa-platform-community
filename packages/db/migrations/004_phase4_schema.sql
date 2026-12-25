-- 004_phase4_schema.sql
-- Phase 4: API Testing, Load Testing (k6), Security Workspace & Read-Only DB Testing

-- 1. API Testing Workspace
CREATE TABLE IF NOT EXISTS api_specs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  spec_format TEXT NOT NULL CHECK (spec_format IN ('openapi', 'postman')),
  raw_spec JSONB NOT NULL,
  parsed_endpoints JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_collections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  spec_id UUID REFERENCES api_specs(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  auth_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  collection_id UUID NOT NULL REFERENCES api_collections(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  path_or_url TEXT NOT NULL,
  headers JSONB NOT NULL DEFAULT '{}'::jsonb,
  query_params JSONB NOT NULL DEFAULT '{}'::jsonb,
  body JSONB,
  assertions JSONB NOT NULL DEFAULT '[]'::jsonb,
  response_schema JSONB,
  allow_state_change BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  collection_id UUID NOT NULL REFERENCES api_collections(id) ON DELETE CASCADE,
  request_id UUID REFERENCES api_requests(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'error', 'blocked')),
  status_code INT,
  latency_ms INT NOT NULL DEFAULT 0,
  sanitized_request JSONB NOT NULL DEFAULT '{}'::jsonb,
  sanitized_response JSONB NOT NULL DEFAULT '{}'::jsonb,
  assertion_results JSONB NOT NULL DEFAULT '[]'::jsonb,
  evidence_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  executed_by UUID REFERENCES users(id),
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_api_exec_col ON api_executions(org_id, collection_id, executed_at DESC);

-- 2. Load Testing (k6)
CREATE TABLE IF NOT EXISTS load_test_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target_url TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'GET',
  vus INT NOT NULL CHECK (vus >= 1 AND vus <= 500) DEFAULT 5,
  duration_seconds INT NOT NULL CHECK (duration_seconds >= 1 AND duration_seconds <= 600) DEFAULT 10,
  ramp_up_seconds INT NOT NULL DEFAULT 2,
  ramp_down_seconds INT NOT NULL DEFAULT 2,
  max_rps INT CHECK (max_rps IS NULL OR max_rps >= 1),
  p95_threshold_ms INT NOT NULL DEFAULT 1000,
  error_rate_threshold NUMERIC(5,4) NOT NULL DEFAULT 0.0500,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS load_test_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  config_id UUID NOT NULL REFERENCES load_test_configs(id) ON DELETE CASCADE,
  driver TEXT NOT NULL DEFAULT 'k6',
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'blocked_unauthorized', 'unavailable')),
  metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  thresholds_passed BOOLEAN,
  diagnostic_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ
);

-- 3. Security Testing Workspace
CREATE TABLE IF NOT EXISTS security_scans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  profile TEXT NOT NULL CHECK (profile IN ('passive_baseline', 'dynamic_active', 'repo_sast_sca', 'dependency_container')),
  target_url TEXT,
  repo_path TEXT,
  status TEXT NOT NULL CHECK (status IN ('completed', 'partial', 'blocked_unauthorized', 'unavailable', 'error')),
  tools_used JSONB NOT NULL DEFAULT '[]'::jsonb,
  limitations TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS security_findings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  scan_id UUID NOT NULL REFERENCES security_scans(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  title TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
  confidence TEXT NOT NULL CHECK (confidence IN ('scanner_observation', 'confirmed', 'false_positive')) DEFAULT 'scanner_observation',
  scanner_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  cwe_id TEXT,
  cve_id TEXT,
  affected_target TEXT NOT NULL,
  evidence TEXT NOT NULL,
  remediation TEXT NOT NULL,
  lifecycle TEXT NOT NULL CHECK (lifecycle IN ('open', 'false_positive', 'fixed', 'reopened', 'inconclusive')) DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sec_findings_proj ON security_findings(org_id, project_id, lifecycle);

-- 4. Read-Only Database Testing Foundations
CREATE TABLE IF NOT EXISTS db_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  db_kind TEXT NOT NULL CHECK (db_kind IN ('postgres')) DEFAULT 'postgres',
  encrypted_dsn TEXT NOT NULL,
  read_only_enforced BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS db_validation_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL REFERENCES db_connections(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sql_query TEXT NOT NULL,
  expected_assertion JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS db_check_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  check_id UUID NOT NULL REFERENCES db_validation_checks(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'error', 'blocked')),
  row_count INT,
  sanitized_sample JSONB NOT NULL DEFAULT '[]'::jsonb,
  duration_ms INT NOT NULL DEFAULT 0,
  error_message TEXT,
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable & FORCE RLS on all Phase 4 tenant-scoped tables
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'api_specs', 'api_collections', 'api_requests', 'api_executions',
    'load_test_configs', 'load_test_runs',
    'security_scans', 'security_findings',
    'db_connections', 'db_validation_checks', 'db_check_executions'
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

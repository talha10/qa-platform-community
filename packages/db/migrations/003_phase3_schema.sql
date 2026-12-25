-- 003_phase3_schema.sql
-- Phase 3: Continuous Monitoring, Persistent Schedules, Uptime, Notifications, Case Versions

CREATE TABLE IF NOT EXISTS schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  schedule_kind TEXT NOT NULL CHECK (schedule_kind IN ('one_time', 'recurring', 'uptime_check')),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('technical_audit', 'functional_suite', 'visual_regression', 'uptime_http')),
  target_ref_id UUID,
  target_url TEXT,
  scope_mode TEXT NOT NULL DEFAULT 'EXACT_URL',
  modules JSONB NOT NULL DEFAULT '["playwright_health"]'::jsonb,
  cron_expression TEXT,
  interval_seconds INT CHECK (interval_seconds IS NULL OR interval_seconds >= 30),
  timezone TEXT NOT NULL DEFAULT 'UTC',
  state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'disabled')) DEFAULT 'active',
  overlap_policy TEXT NOT NULL CHECK (overlap_policy IN ('skip', 'queue')) DEFAULT 'skip',
  missed_policy TEXT NOT NULL CHECK (missed_policy IN ('skip', 'run_once')) DEFAULT 'run_once',
  max_retries INT NOT NULL DEFAULT 1,
  next_run_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_status TEXT,
  consecutive_failures INT NOT NULL DEFAULT 0,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(state, next_run_at);

CREATE TABLE IF NOT EXISTS uptime_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  schedule_id UUID REFERENCES schedules(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  target_url TEXT NOT NULL,
  status_code INT,
  latency_ms INT NOT NULL DEFAULT 0,
  ok BOOLEAN NOT NULL,
  error_message TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_uptime_org_time ON uptime_checks(org_id, project_id, checked_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')) DEFAULT 'medium',
  category TEXT NOT NULL,
  dedup_key TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  acknowledged_by UUID REFERENCES users(id),
  acknowledged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_org ON notifications(org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS test_case_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE,
  version INT NOT NULL,
  steps JSONB NOT NULL,
  assertions JSONB NOT NULL,
  changed_by UUID REFERENCES users(id),
  change_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (case_id, version)
);

ALTER TABLE healing_proposals
  ADD COLUMN IF NOT EXISTS failure_classification TEXT NOT NULL DEFAULT 'locator_changed',
  ADD COLUMN IF NOT EXISTS validation_status TEXT NOT NULL DEFAULT 'untested',
  ADD COLUMN IF NOT EXISTS diff_preview TEXT NOT NULL DEFAULT '';

-- Enable & FORCE RLS on all new Phase 3 tenant-scoped tables
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'schedules', 'uptime_checks', 'notifications',
    'test_case_versions'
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

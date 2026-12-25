-- 007_phase7b_schema.sql
-- Phase 7B: Tenant roles, local resource accounting and runner eligibility

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS suspended_reason TEXT;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS suspended_reason TEXT;

-- Extend membership role check to include qa_manager
ALTER TABLE memberships DROP CONSTRAINT IF EXISTS memberships_role_check;
ALTER TABLE memberships
  ADD CONSTRAINT memberships_role_check
  CHECK (role IN ('org_owner', 'org_admin', 'qa_manager', 'qa_engineer', 'developer', 'viewer'));

-- Tenant invitations
CREATE TABLE IF NOT EXISTS tenant_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('org_owner', 'org_admin', 'qa_manager', 'qa_engineer', 'developer', 'viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by UUID NOT NULL REFERENCES users(id),
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS resource_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  resource_key TEXT NOT NULL,
  amount INT NOT NULL CHECK (amount >= 0),
  status TEXT NOT NULL CHECK (status IN ('reserved', 'committed', 'released', 'expired')) DEFAULT 'reserved',
  run_id UUID REFERENCES runs(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS usage_counters (
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  period_key TEXT NOT NULL,
  resource_key TEXT NOT NULL,
  used_amount BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, period_key, resource_key)
);

-- Local runner eligibility and credential lifecycle
ALTER TABLE runners
  ADD COLUMN IF NOT EXISTS trust_tier TEXT NOT NULL DEFAULT 'standard_isolated',
  ADD COLUMN IF NOT EXISTS draining BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS maintenance_mode BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS max_concurrency INT NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS active_jobs INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credential_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

-- Dead-letter queue for exhausted jobs
CREATE TABLE IF NOT EXISTS job_dead_letters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id UUID REFERENCES runs(id) ON DELETE CASCADE,
  job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
  engine TEXT NOT NULL,
  target_url TEXT NOT NULL DEFAULT '',
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  quarantined_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable & FORCE RLS on all Phase 7B tenant-scoped tables
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_invitations', 'resource_reservations', 'usage_counters', 'job_dead_letters'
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

-- Login needs identity reads. Only bootstrap can create principals, grant membership,
-- change suspension or alter the migration ledger. Preserve password rotation and logout.
REVOKE ALL PRIVILEGES ON TABLE schema_migrations FROM qa_app;
REVOKE INSERT, UPDATE, DELETE ON TABLE users, memberships, organizations, sessions FROM qa_app;
GRANT UPDATE (password_hash) ON TABLE users TO qa_app;
GRANT INSERT (user_id, token_hash, expires_at), UPDATE (revoked_at) ON TABLE sessions TO qa_app;

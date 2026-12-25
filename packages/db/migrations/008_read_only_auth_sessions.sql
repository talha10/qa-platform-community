ALTER TABLE credentials_refs
  ADD COLUMN IF NOT EXISTS sealed_session TEXT,
  ADD COLUMN IF NOT EXISTS session_origin TEXT,
  ADD COLUMN IF NOT EXISTS approved_pages JSONB,
  ADD COLUMN IF NOT EXISTS session_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS authorization_id UUID REFERENCES target_authorizations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

ALTER TABLE test_case_executions
  ADD COLUMN IF NOT EXISTS auth_profile_id UUID REFERENCES credentials_refs(id);

-- 007_provider_usage_and_audit.sql
-- Additive, idempotent migration introducing durable secret-free provider usage accounting
-- (ai_provider_usage) and owner-scoped immutable audit trail (ai_audit_events).

CREATE TABLE IF NOT EXISTS ai_provider_usage (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  run_id text REFERENCES ai_runs(id) ON DELETE CASCADE,
  task_id text,
  agent_id text NOT NULL,
  provider text NOT NULL DEFAULT 'gemini',
  model text NOT NULL,
  credential_source text NOT NULL,
  ok boolean NOT NULL,
  error_code text,
  http_status integer,
  retry_count integer NOT NULL DEFAULT 0,
  used_fallback_model boolean NOT NULL DEFAULT false,
  duration_ms integer NOT NULL DEFAULT 0,
  input_tokens integer,
  output_tokens integer,
  total_tokens integer,
  quota_paused boolean NOT NULL DEFAULT false,
  retry_after_seconds integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_provider_usage_owner_created
  ON ai_provider_usage (owner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_provider_usage_run_created
  ON ai_provider_usage (run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_provider_usage_agent_created
  ON ai_provider_usage (agent_id, created_at);

CREATE TABLE IF NOT EXISTS ai_audit_events (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text,
  run_id text REFERENCES ai_runs(id) ON DELETE SET NULL,
  task_id text,
  agent_id text,
  actor_type text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  target text,
  outcome text NOT NULL,
  summary text NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_audit_events_owner_created
  ON ai_audit_events (owner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_audit_events_run_created
  ON ai_audit_events (run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_audit_events_action
  ON ai_audit_events (action, created_at);

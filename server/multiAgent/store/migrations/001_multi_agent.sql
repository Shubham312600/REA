-- REA Multi-Agent AI Persistence Schema (PostgreSQL)
-- Idempotent migration supporting multi-hour resumable runs, heartbeat leasing,
-- per-agent time tracking, evidence provenance, and single-use scoped approvals.
-- All sensitive fields must be redacted in application code prior to insertion.

CREATE TABLE IF NOT EXISTS ai_runs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  project_id TEXT,
  status TEXT NOT NULL,
  user_request TEXT NOT NULL,
  autonomy_level SMALLINT NOT NULL CHECK (autonomy_level BETWEEN 0 AND 3),
  agent_mode TEXT NOT NULL,
  model_name TEXT NOT NULL,
  preferences_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  budget_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  timing_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  final_summary TEXT,
  last_checkpoint_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ai_runs_owner_updated ON ai_runs (owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_runs_status ON ai_runs (status);

CREATE TABLE IF NOT EXISTS ai_tasks (
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  project_id TEXT,
  title TEXT NOT NULL,
  objective TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  depends_on_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 2,
  input_evidence_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  output_evidence_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  requires_approval BOOLEAN NOT NULL DEFAULT FALSE,
  read_only BOOLEAN NOT NULL DEFAULT TRUE,
  change_set_id TEXT,
  timing_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  lease_worker_id TEXT,
  lease_expires_at TIMESTAMPTZ,
  timeout_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (run_id, id)
);

CREATE INDEX IF NOT EXISTS idx_ai_tasks_run_status ON ai_tasks (run_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_lease_expires ON ai_tasks (lease_expires_at) WHERE lease_expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS ai_messages (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  task_id TEXT,
  from_agent TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  message_type TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  correlation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_messages_run_created ON ai_messages (run_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_ai_messages_task ON ai_messages (run_id, task_id);

CREATE TABLE IF NOT EXISTS ai_evidence (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  task_id TEXT,
  agent_id TEXT NOT NULL,
  evidence_type TEXT NOT NULL,
  source_tool TEXT,
  source_reference TEXT,
  content_hash TEXT NOT NULL,
  summary TEXT NOT NULL,
  redacted_payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  confidence TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_evidence_run_created ON ai_evidence (run_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_ai_evidence_hash ON ai_evidence (run_id, content_hash);

CREATE TABLE IF NOT EXISTS ai_approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  task_id TEXT,
  action_type TEXT NOT NULL,
  action_summary TEXT NOT NULL,
  requested_by_agent TEXT NOT NULL,
  status TEXT NOT NULL,
  approved_by_user TEXT,
  tool_name TEXT,
  arguments_digest TEXT,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ai_approvals_run_status ON ai_approvals (run_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_approvals_digest ON ai_approvals (run_id, tool_name, arguments_digest);

CREATE TABLE IF NOT EXISTS ai_agent_events (
  seq BIGSERIAL,
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  task_id TEXT,
  agent_id TEXT,
  event_type TEXT NOT NULL,
  safe_payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_events_run_seq ON ai_agent_events (run_id, seq ASC);

CREATE TABLE IF NOT EXISTS ai_checkpoints (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  checkpoint_number INTEGER NOT NULL,
  state_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, checkpoint_number)
);

CREATE INDEX IF NOT EXISTS idx_ai_checkpoints_run_num ON ai_checkpoints (run_id, checkpoint_number DESC);

-- Batch 2 (v2.0.43): Persistent approvals & durable tool request / receipt tables
-- Idempotent migration safe to apply repeatedly.

ALTER TABLE ai_approvals
  ADD COLUMN IF NOT EXISTS workspace_id TEXT;

ALTER TABLE ai_approvals
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ai_approvals_expires
  ON ai_approvals (expires_at);

CREATE TABLE IF NOT EXISTS ai_tool_requests (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  task_id TEXT,
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  execution_target TEXT NOT NULL,
  status TEXT NOT NULL,
  nonce_hash TEXT,
  arguments_digest TEXT NOT NULL,
  redacted_arguments_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  required_capability TEXT,
  target_session_id TEXT,
  idempotency_key TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ai_tool_requests_run_status
  ON ai_tool_requests (run_id, status);

CREATE INDEX IF NOT EXISTS idx_ai_tool_requests_run_task
  ON ai_tool_requests (run_id, task_id);

CREATE INDEX IF NOT EXISTS idx_ai_tool_requests_expires
  ON ai_tool_requests (expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_tool_requests_idempotency
  ON ai_tool_requests (idempotency_key);

CREATE TABLE IF NOT EXISTS ai_tool_receipts (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES ai_tool_requests(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  task_id TEXT,
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  ok BOOLEAN NOT NULL,
  summary TEXT NOT NULL,
  redacted_result_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_text TEXT,
  source_reference TEXT,
  evidence_id TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_tool_receipts_request
  ON ai_tool_receipts (request_id);

CREATE INDEX IF NOT EXISTS idx_ai_tool_receipts_run_created
  ON ai_tool_receipts (run_id, created_at);

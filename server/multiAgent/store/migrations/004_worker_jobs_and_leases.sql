-- Batch 3 (v2.0.44): Durable background worker jobs, leases & recovery
-- Idempotent migration safe to apply repeatedly.

CREATE TABLE IF NOT EXISTS ai_jobs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  workspace_id TEXT,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL,
  current_agent TEXT,
  current_step TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  checkpoint_id TEXT,
  cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
  idempotency_key TEXT,
  last_error TEXT,
  result_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ai_jobs_status_next_attempt
  ON ai_jobs (status, next_attempt_at);

CREATE INDEX IF NOT EXISTS idx_ai_jobs_run_created
  ON ai_jobs (run_id, created_at);

CREATE INDEX IF NOT EXISTS idx_ai_jobs_lease_expires
  ON ai_jobs (lease_expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_jobs_idempotency
  ON ai_jobs (idempotency_key);

-- Migration 005: Reliable Android <-> Backend Tool Execution Protocol
-- Adds durable lifecycle timestamps, workspace/session binding, progress fields,
-- and device/tool provenance fields for ai_tool_requests and ai_tool_receipts.

ALTER TABLE ai_tool_requests
  ADD COLUMN IF NOT EXISTS workspace_id text,
  ADD COLUMN IF NOT EXISTS schema_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS progress_percent integer,
  ADD COLUMN IF NOT EXISTS progress_message text,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_ai_tool_requests_session
  ON ai_tool_requests (target_session_id);

ALTER TABLE ai_tool_receipts
  ADD COLUMN IF NOT EXISTS tool_version text,
  ADD COLUMN IF NOT EXISTS device_context_json jsonb,
  ADD COLUMN IF NOT EXISTS evidence_refs_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS client_session_id text,
  ADD COLUMN IF NOT EXISTS result_idempotency_key text,
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz;

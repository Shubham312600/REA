-- 013_comms_outbox_and_awareness.sql
-- Additive, idempotent migration introducing transactional outbox events,
-- separate message delivery/processing receipts, and dependency subscriptions.
-- Does not alter any existing tables from migrations 001-012.
--
-- Rollback guidance (manual, only if Batch 8+ is reverted):
--   DROP TABLE IF EXISTS workforce_dependency_subscriptions;
--   DROP TABLE IF EXISTS workforce_message_receipts;
--   DROP TABLE IF EXISTS workforce_outbox_events;

CREATE TABLE IF NOT EXISTS workforce_outbox_events (
  event_id text PRIMARY KEY,
  seq bigserial NOT NULL,
  owner_id text NOT NULL,
  project_id text,
  run_id text REFERENCES ai_runs (id) ON DELETE SET NULL,
  task_id text,
  event_type text NOT NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  correlation_id text,
  idempotency_key text,
  delivery_status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_outbox_owner_seq
  ON workforce_outbox_events (owner_id, seq);
CREATE INDEX IF NOT EXISTS idx_outbox_status_next_attempt
  ON workforce_outbox_events (delivery_status, next_attempt_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_owner_idempotency
  ON workforce_outbox_events (owner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS workforce_message_receipts (
  receipt_id text PRIMARY KEY,
  message_id text NOT NULL,
  owner_id text NOT NULL,
  recipient_id text NOT NULL,
  delivery_status text NOT NULL DEFAULT 'pending',
  processing_status text NOT NULL DEFAULT 'pending',
  idempotency_key text,
  delivered_at timestamptz,
  processed_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_msg_receipts_owner_message
  ON workforce_message_receipts (owner_id, message_id);
CREATE INDEX IF NOT EXISTS idx_msg_receipts_recipient_status
  ON workforce_message_receipts (recipient_id, processing_status);

CREATE TABLE IF NOT EXISTS workforce_dependency_subscriptions (
  subscription_id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  subscriber_worker_id text NOT NULL,
  task_id text,
  target_path text,
  target_symbol text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dep_subs_owner_project_path
  ON workforce_dependency_subscriptions (owner_id, project_id, target_path);

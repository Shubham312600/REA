-- 016_war_room_alerts_and_read_models.sql
-- Additive, idempotent migration introducing deduplicated War Room alerts,
-- configurable alert rules, and durable worker presence heartbeats.
-- Does not alter any existing tables from migrations 001-015.
--
-- Rollback guidance (manual, only if Batch 15+ is reverted):
--   DROP TABLE IF EXISTS war_room_presence_heartbeats;
--   DROP TABLE IF EXISTS war_room_alert_rules;
--   DROP TABLE IF EXISTS war_room_alerts;

CREATE TABLE IF NOT EXISTS war_room_alerts (
  alert_id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  dedup_key text NOT NULL,
  category text NOT NULL,
  severity text NOT NULL DEFAULT 'warning',
  title text NOT NULL,
  message text NOT NULL,
  source_type text,
  source_id text,
  occurrence_count integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'open',
  acknowledged_by text,
  acknowledged_at timestamptz,
  resolved_by text,
  resolution_note text,
  resolved_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_war_room_alerts_owner_project_status
  ON war_room_alerts (owner_id, project_id, status);
CREATE INDEX IF NOT EXISTS idx_war_room_alerts_dedup
  ON war_room_alerts (owner_id, project_id, dedup_key, status);

CREATE TABLE IF NOT EXISTS war_room_alert_rules (
  rule_id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  category text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  severity text NOT NULL DEFAULT 'warning',
  threshold integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_war_room_alert_rules_owner_project
  ON war_room_alert_rules (owner_id, project_id);

CREATE TABLE IF NOT EXISTS war_room_presence_heartbeats (
  heartbeat_id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  worker_id text NOT NULL,
  node_type text NOT NULL DEFAULT 'worker',
  presence_state text NOT NULL DEFAULT 'idle',
  stale_after_ms integer NOT NULL DEFAULT 60000,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_war_room_heartbeats_owner_project_worker
  ON war_room_presence_heartbeats (owner_id, project_id, worker_id, recorded_at);

-- 018_apk_rebuild_jobs.sql
-- Durable PostgreSQL source of truth for shared APK rebuild jobs (Chat AI + Team AI + UI).
-- Replaces ephemeral tmpdir JSON files when SQL_* variables are configured.
-- Follows repository SQL_* environment variable convention exclusively.

CREATE TABLE IF NOT EXISTS apk_rebuild_jobs (
  build_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  initiated_by TEXT NOT NULL CHECK (initiated_by IN ('chat_ai', 'team_ai', 'ui')),
  mode TEXT NOT NULL CHECK (mode IN ('clean', 'incremental')),
  target_format TEXT NOT NULL CHECK (target_format IN ('single_apk', 'split_apks')),
  source_apk_sha256 TEXT NOT NULL,
  signing_profile_id TEXT,
  revision_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  has_resource_edits BOOLEAN NOT NULL DEFAULT FALSE,
  has_manifest_edits BOOLEAN NOT NULL DEFAULT FALSE,
  has_smali_edits BOOLEAN NOT NULL DEFAULT FALSE,
  overlay_artifact_id TEXT,
  edits_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  transformations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  allow_unsigned_output BOOLEAN NOT NULL DEFAULT FALSE,
  split_entries_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  smali_dir_relative_path TEXT,
  status TEXT NOT NULL CHECK (
    status IN (
      'QUEUED',
      'DISPATCHING',
      'WORKER_ACCEPTED',
      'RUNNING',
      'VERIFYING',
      'BUILD_SUCCEEDED_NOT_VERIFIED',
      'READY',
      'FAILED',
      'CANCELLING',
      'CANCELLED',
      'INTERRUPTED',
      'RECOVERY_PENDING',
      'DEAD_LETTER'
    )
  ),
  worker_job_id TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  max_retries INTEGER NOT NULL DEFAULT 2 CHECK (max_retries >= 0),
  planned_steps_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  output_artifact_json JSONB,
  error_code TEXT,
  error_message TEXT,
  correlation_id TEXT,
  dispatch_outbox_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    dispatch_outbox_status IN ('pending', 'dispatching', 'dispatched', 'failed')
  ),
  dispatch_attempts INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_attempts >= 0),
  last_dispatch_error TEXT,
  attempt_number INTEGER NOT NULL DEFAULT 1 CHECK (attempt_number >= 1),
  last_event_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_event_seq >= 0),
  seen_event_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_heartbeat_at_ms BIGINT,
  release_decision TEXT NOT NULL DEFAULT 'NO-GO' CHECK (release_decision = 'NO-GO'),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version >= 1),
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_apk_rebuild_jobs_owner_updated
  ON apk_rebuild_jobs (owner_id, updated_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_apk_rebuild_jobs_owner_project_updated
  ON apk_rebuild_jobs (owner_id, project_id, updated_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_apk_rebuild_jobs_status_heartbeat
  ON apk_rebuild_jobs (status, last_heartbeat_at_ms);

CREATE TABLE IF NOT EXISTS apk_rebuild_idempotency (
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  build_id TEXT NOT NULL REFERENCES apk_rebuild_jobs (build_id) ON DELETE CASCADE,
  created_at_ms BIGINT NOT NULL,
  PRIMARY KEY (owner_id, project_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS apk_rebuild_attempts (
  build_id TEXT NOT NULL REFERENCES apk_rebuild_jobs (build_id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  worker_job_id TEXT,
  status TEXT NOT NULL,
  started_at_ms BIGINT NOT NULL,
  finished_at_ms BIGINT,
  error_code TEXT,
  error_message TEXT,
  PRIMARY KEY (build_id, attempt_number)
);

CREATE INDEX IF NOT EXISTS idx_apk_rebuild_attempts_build_desc
  ON apk_rebuild_attempts (build_id, attempt_number DESC);

CREATE TABLE IF NOT EXISTS apk_rebuild_stage_events (
  build_id TEXT NOT NULL REFERENCES apk_rebuild_jobs (build_id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  stage TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'failed', 'skipped')),
  output_sha256_hex TEXT,
  detail TEXT NOT NULL,
  recorded_at_ms BIGINT NOT NULL,
  PRIMARY KEY (build_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_apk_rebuild_stage_events_build_seq
  ON apk_rebuild_stage_events (build_id, sequence ASC);

CREATE TABLE IF NOT EXISTS apk_rebuild_dispatch_outbox (
  outbox_id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES apk_rebuild_jobs (build_id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('submit', 'cancel', 'retry')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'dispatching', 'dispatched', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at_ms BIGINT NOT NULL,
  last_error TEXT,
  updated_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_apk_rebuild_dispatch_outbox_due
  ON apk_rebuild_dispatch_outbox (status, next_attempt_at_ms ASC);

CREATE TABLE IF NOT EXISTS apk_rebuild_artifacts (
  artifact_id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES apk_rebuild_jobs (build_id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  sha256_hex TEXT NOT NULL,
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0),
  signer_cert_sha256 TEXT,
  schemes_verified_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  zip_aligned BOOLEAN NOT NULL DEFAULT FALSE,
  aligned_16kb BOOLEAN,
  created_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_apk_rebuild_artifacts_build
  ON apk_rebuild_artifacts (build_id, owner_id);

CREATE TABLE IF NOT EXISTS apk_rebuild_audit_events (
  audit_id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES apk_rebuild_jobs (build_id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_apk_rebuild_audit_events_build
  ON apk_rebuild_audit_events (build_id, created_at_ms DESC);

-- 015_workspaces_leases_and_transactions.sql
-- Additive, idempotent migration introducing isolated worker workspaces,
-- exclusive file/symbol/module leases with monotonic fencing tokens, and
-- edit transactions referencing existing ai_code_changesets (no duplicate store).
-- Does not alter any existing tables from migrations 001-014.
--
-- Rollback guidance (manual, only if Batch 11+ is reverted):
--   DROP TABLE IF EXISTS edit_transactions;
--   DROP TABLE IF EXISTS worker_file_leases;
--   DROP TABLE IF EXISTS worker_workspaces;

CREATE TABLE IF NOT EXISTS worker_workspaces (
  workspace_id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  run_id text REFERENCES ai_runs (id) ON DELETE SET NULL,
  task_id text,
  worker_id text NOT NULL,
  isolation_mode text NOT NULL DEFAULT 'patch_overlay',
  base_revision text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  staged_files_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  preserved_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_worker_workspaces_owner_project
  ON worker_workspaces (owner_id, project_id, status);
CREATE INDEX IF NOT EXISTS idx_worker_workspaces_worker_task
  ON worker_workspaces (worker_id, task_id);

CREATE TABLE IF NOT EXISTS worker_file_leases (
  lease_id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  task_id text NOT NULL,
  worker_id text NOT NULL,
  resource_type text NOT NULL DEFAULT 'file',
  resource_path text NOT NULL,
  symbol_name text,
  base_revision text NOT NULL,
  fencing_token bigint NOT NULL,
  status text NOT NULL DEFAULT 'active',
  acquired_at timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  released_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_worker_leases_owner_project_status
  ON worker_file_leases (owner_id, project_id, status);
CREATE INDEX IF NOT EXISTS idx_worker_leases_resource
  ON worker_file_leases (owner_id, project_id, resource_path, status);
CREATE INDEX IF NOT EXISTS idx_worker_leases_expires
  ON worker_file_leases (status, expires_at);

CREATE TABLE IF NOT EXISTS edit_transactions (
  tx_id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  run_id text REFERENCES ai_runs (id) ON DELETE SET NULL,
  task_id text NOT NULL,
  worker_id text NOT NULL,
  workspace_id text REFERENCES worker_workspaces (workspace_id) ON DELETE SET NULL,
  changeset_id text REFERENCES ai_code_changesets (id) ON DELETE SET NULL,
  base_revision text NOT NULL,
  fencing_token bigint NOT NULL,
  status text NOT NULL DEFAULT 'staged',
  target_paths_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  conflict_summary text,
  rollback_snapshot_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_edit_tx_owner_project_status
  ON edit_transactions (owner_id, project_id, status);

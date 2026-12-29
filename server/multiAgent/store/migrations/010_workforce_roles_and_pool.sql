-- 010_workforce_roles_and_pool.sql
-- Additive, idempotent migration introducing versioned specialist role profiles,
-- reusable worker capacity pool, assignment history, and workforce audit events.
-- Does not alter any existing tables from migrations 001-009.
--
-- Rollback guidance (manual, only if Batch 2+ is reverted):
--   DROP TABLE IF EXISTS workforce_events;
--   DROP TABLE IF EXISTS worker_assignments;
--   DROP TABLE IF EXISTS agent_workers;
--   DROP TABLE IF EXISTS agent_role_profiles;

CREATE TABLE IF NOT EXISTS agent_role_profiles (
  role_id text PRIMARY KEY,
  version integer NOT NULL DEFAULT 1,
  department text NOT NULL,
  parent_agent_id text NOT NULL,
  display_name text NOT NULL,
  description text NOT NULL,
  read_only_by_default boolean NOT NULL DEFAULT true,
  allowed_tool_names_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  capabilities_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  deliverables_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_role_profiles_dept
  ON agent_role_profiles (department);

CREATE TABLE IF NOT EXISTS agent_workers (
  worker_id text PRIMARY KEY,
  owner_id text,
  pool_kind text NOT NULL,
  home_department text,
  current_department text,
  current_role_id text REFERENCES agent_role_profiles (role_id) ON DELETE SET NULL,
  current_run_id text REFERENCES ai_runs (id) ON DELETE SET NULL,
  current_task_id text,
  active_model_session_id text,
  presence_state text NOT NULL DEFAULT 'idle',
  context_epoch integer NOT NULL DEFAULT 0,
  last_heartbeat_at timestamptz,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_workers_owner_state
  ON agent_workers (owner_id, presence_state);
CREATE INDEX IF NOT EXISTS idx_agent_workers_pool_dept
  ON agent_workers (pool_kind, current_department);
CREATE INDEX IF NOT EXISTS idx_agent_workers_run
  ON agent_workers (current_run_id);

CREATE TABLE IF NOT EXISTS worker_assignments (
  id text PRIMARY KEY,
  worker_id text NOT NULL REFERENCES agent_workers (worker_id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  run_id text NOT NULL REFERENCES ai_runs (id) ON DELETE CASCADE,
  task_id text NOT NULL,
  department text NOT NULL,
  role_id text NOT NULL REFERENCES agent_role_profiles (role_id) ON DELETE RESTRICT,
  model_session_id text,
  status text NOT NULL DEFAULT 'assigned',
  reason text NOT NULL DEFAULT '',
  context_epoch integer NOT NULL DEFAULT 0,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_worker_assignments_worker_status
  ON worker_assignments (worker_id, status);
CREATE INDEX IF NOT EXISTS idx_worker_assignments_run_task
  ON worker_assignments (run_id, task_id);
CREATE INDEX IF NOT EXISTS idx_worker_assignments_owner_created
  ON worker_assignments (owner_id, created_at);

CREATE TABLE IF NOT EXISTS workforce_events (
  id text PRIMARY KEY,
  owner_id text,
  run_id text REFERENCES ai_runs (id) ON DELETE SET NULL,
  task_id text,
  worker_id text REFERENCES agent_workers (worker_id) ON DELETE SET NULL,
  role_id text REFERENCES agent_role_profiles (role_id) ON DELETE SET NULL,
  event_type text NOT NULL,
  summary text NOT NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workforce_events_owner_created
  ON workforce_events (owner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_workforce_events_run_created
  ON workforce_events (run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_workforce_events_worker_created
  ON workforce_events (worker_id, created_at);

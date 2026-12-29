-- 012_task_graph_and_swarms.sql
-- Additive, idempotent migration introducing hierarchical parent/child workforce tasks,
-- bounded temporary task swarms, and typed project-scoped intelligence blackboard records.
-- Does not alter any existing tables from migrations 001-011.
--
-- Rollback guidance (manual, only if Batch 6+ is reverted):
--   DROP TABLE IF EXISTS blackboard_entries;
--   DROP TABLE IF EXISTS task_swarms;
--   DROP TABLE IF EXISTS workforce_tasks;

CREATE TABLE IF NOT EXISTS workforce_tasks (
  task_id text PRIMARY KEY,
  owner_id text NOT NULL,
  run_id text NOT NULL REFERENCES ai_runs (id) ON DELETE CASCADE,
  parent_task_id text,
  root_task_id text NOT NULL,
  depth integer NOT NULL DEFAULT 0,
  swarm_id text,
  department text NOT NULL,
  role_id text NOT NULL REFERENCES agent_role_profiles (role_id) ON DELETE RESTRICT,
  title text NOT NULL,
  objective text NOT NULL,
  priority text NOT NULL DEFAULT 'normal',
  status text NOT NULL DEFAULT 'READY',
  depends_on_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  assigned_worker_id text REFERENCES agent_workers (worker_id) ON DELETE SET NULL,
  budget_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  checkpoint_summary text,
  preempt_count integer NOT NULL DEFAULT 0,
  enqueued_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workforce_tasks_owner_status
  ON workforce_tasks (owner_id, status);
CREATE INDEX IF NOT EXISTS idx_workforce_tasks_run_parent
  ON workforce_tasks (run_id, parent_task_id);
CREATE INDEX IF NOT EXISTS idx_workforce_tasks_swarm
  ON workforce_tasks (swarm_id);

CREATE TABLE IF NOT EXISTS task_swarms (
  swarm_id text PRIMARY KEY,
  owner_id text NOT NULL,
  run_id text NOT NULL REFERENCES ai_runs (id) ON DELETE CASCADE,
  parent_task_id text NOT NULL,
  coordinator_worker_id text REFERENCES agent_workers (worker_id) ON DELETE SET NULL,
  purpose text NOT NULL,
  status text NOT NULL DEFAULT 'proposed',
  max_workers integer NOT NULL DEFAULT 4,
  member_worker_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  budget_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  deadline_at timestamptz,
  dissolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_task_swarms_owner_status
  ON task_swarms (owner_id, status);
CREATE INDEX IF NOT EXISTS idx_task_swarms_run_parent
  ON task_swarms (run_id, parent_task_id);

CREATE TABLE IF NOT EXISTS blackboard_entries (
  entry_id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  run_id text REFERENCES ai_runs (id) ON DELETE SET NULL,
  swarm_id text REFERENCES task_swarms (swarm_id) ON DELETE SET NULL,
  entry_type text NOT NULL,
  key text NOT NULL,
  value_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_evidence_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  confidence text NOT NULL DEFAULT 'MEDIUM',
  status text NOT NULL DEFAULT 'proposed',
  author_worker_id text REFERENCES agent_workers (worker_id) ON DELETE SET NULL,
  base_revision text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_blackboard_entries_owner_project
  ON blackboard_entries (owner_id, project_id, status);
CREATE INDEX IF NOT EXISTS idx_blackboard_entries_type_key
  ON blackboard_entries (project_id, entry_type, key);

-- 014_layered_memory_and_missions.sql
-- Additive, idempotent migration introducing layered project memories (Spec 28.8)
-- and persistent mission records (prepared for Batch 14 Mission Mode).
-- Does not alter any existing tables from migrations 001-013.
--
-- Rollback guidance (manual, only if Batch 10+ is reverted):
--   DROP TABLE IF EXISTS workforce_missions;
--   DROP TABLE IF EXISTS workforce_layered_memories;

CREATE TABLE IF NOT EXISTS workforce_layered_memories (
  memory_id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  memory_class text NOT NULL,
  memory_key text NOT NULL,
  title text NOT NULL,
  content text NOT NULL,
  structured_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_hash text NOT NULL,
  source_evidence_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  linked_paths_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  author_id text NOT NULL,
  validator_id text,
  repo_revision text,
  contract_version text,
  confidence text NOT NULL DEFAULT 'MEDIUM',
  verification_status text NOT NULL DEFAULT 'proposed',
  sensitivity text NOT NULL DEFAULT 'internal',
  revalidation_trigger text,
  supersedes_id text,
  superseded_by_id text,
  last_validated_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_layered_mem_owner_project_status
  ON workforce_layered_memories (owner_id, project_id, verification_status);
CREATE INDEX IF NOT EXISTS idx_layered_mem_owner_project_class_key
  ON workforce_layered_memories (owner_id, project_id, memory_class, memory_key);
CREATE INDEX IF NOT EXISTS idx_layered_mem_expires_at
  ON workforce_layered_memories (expires_at)
  WHERE expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS workforce_missions (
  mission_id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  run_id text REFERENCES ai_runs (id) ON DELETE SET NULL,
  goal text NOT NULL,
  stage text NOT NULL DEFAULT 'goal_intake',
  status text NOT NULL DEFAULT 'active',
  autonomy_level integer NOT NULL DEFAULT 1,
  stage_history_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  gate_status_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  budget_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  paused_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_workforce_missions_owner_project
  ON workforce_missions (owner_id, project_id, status);

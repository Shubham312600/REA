-- Migration 006: Durable Scoped Task Memory & Multi-Agent Collaboration
-- Strictly scoped by (owner_id, project_id) so unrelated user/project context never mixes.

CREATE TABLE IF NOT EXISTS ai_task_memory (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL,
  run_id text REFERENCES ai_runs(id) ON DELETE CASCADE,
  task_id text,
  category text NOT NULL,
  title text NOT NULL,
  content_text text NOT NULL,
  evidence_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_agent text,
  status text NOT NULL DEFAULT 'active',
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_task_memory_scope_updated
  ON ai_task_memory (owner_id, project_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_ai_task_memory_scope_cat
  ON ai_task_memory (owner_id, project_id, category);

CREATE INDEX IF NOT EXISTS idx_ai_task_memory_run_cat
  ON ai_task_memory (run_id, category);

CREATE INDEX IF NOT EXISTS idx_ai_task_memory_expires
  ON ai_task_memory (expires_at);

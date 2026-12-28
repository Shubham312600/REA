-- 008_safe_git_changesets.sql
-- Additive, idempotent migration introducing durable isolated code-modification changesets
-- with unified diff, patch safety findings, validation checks, reviewer gate, approval binding,
-- pushed commit SHA tracking, and rollback metadata.

CREATE TABLE IF NOT EXISTS ai_code_changesets (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text,
  run_id text REFERENCES ai_runs(id) ON DELETE SET NULL,
  task_id text,
  repo_key text NOT NULL,
  provider text NOT NULL,
  repository text NOT NULL,
  base_branch text NOT NULL,
  task_branch text NOT NULL,
  base_commit_sha text NOT NULL,
  status text NOT NULL DEFAULT 'created',
  files_changed_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  unified_diff text NOT NULL DEFAULT '',
  safety_report_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  validation_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  reviewer_decision text NOT NULL DEFAULT 'pending',
  reviewer_notes text,
  approval_id text,
  approval_status text NOT NULL DEFAULT 'none',
  pushed_commit_sha text,
  pushed_commit_url text,
  rollback_available boolean NOT NULL DEFAULT false,
  rolled_back_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_code_changesets_owner_updated
  ON ai_code_changesets (owner_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_ai_code_changesets_run_updated
  ON ai_code_changesets (run_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_ai_code_changesets_repo_status
  ON ai_code_changesets (owner_id, repo_key, status);

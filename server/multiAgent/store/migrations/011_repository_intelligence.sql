-- 011_repository_intelligence.sql
-- Additive, idempotent migration storing incremental repository index generations
-- and redacted multi-language symbol/import/reference records.
-- Does not alter any existing tables from migrations 001-010.
--
-- Rollback guidance (manual, only if Batch 4+ is reverted):
--   DROP TABLE IF EXISTS repository_symbols;
--   DROP TABLE IF EXISTS repository_indexes;

CREATE TABLE IF NOT EXISTS repository_indexes (
  index_id text PRIMARY KEY,
  owner_id text NOT NULL,
  repo_key text NOT NULL,
  project_id text,
  base_revision text NOT NULL,
  index_revision integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'ready',
  file_hashes_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  stats_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  disclosures_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_repository_indexes_owner_repo
  ON repository_indexes (owner_id, repo_key);
CREATE INDEX IF NOT EXISTS idx_repository_indexes_project
  ON repository_indexes (owner_id, project_id);

CREATE TABLE IF NOT EXISTS repository_symbols (
  id text PRIMARY KEY,
  index_id text NOT NULL REFERENCES repository_indexes (index_id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  file_path text NOT NULL,
  content_hash text NOT NULL,
  language text NOT NULL,
  symbol_name text NOT NULL,
  symbol_kind text NOT NULL,
  line_number integer NOT NULL DEFAULT 1,
  signature text NOT NULL DEFAULT '',
  imports_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  parse_status text NOT NULL DEFAULT 'parsed',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_repository_symbols_index_file
  ON repository_symbols (index_id, file_path);
CREATE INDEX IF NOT EXISTS idx_repository_symbols_index_name
  ON repository_symbols (index_id, symbol_name);
CREATE INDEX IF NOT EXISTS idx_repository_symbols_owner_lang
  ON repository_symbols (owner_id, language);

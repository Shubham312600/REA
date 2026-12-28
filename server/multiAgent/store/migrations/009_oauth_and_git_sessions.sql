-- 009_oauth_and_git_sessions.sql
-- Additive, idempotent migration storing encrypted OAuth and Git provider tokens
-- so connected GitHub/GitLab/Bitbucket sessions survive backend restarts and deploys.
-- Tokens are always encrypted client-side on the server via AES-256-GCM before storage.

CREATE TABLE IF NOT EXISTS rea_oauth_sessions (
  session_id text PRIMARY KEY,
  encrypted_access_token text NOT NULL,
  user_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rea_oauth_sessions_expires
  ON rea_oauth_sessions (expires_at);

CREATE TABLE IF NOT EXISTS rea_git_provider_sessions (
  session_id text NOT NULL,
  provider text NOT NULL,
  encrypted_token text NOT NULL,
  user_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  connected_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_rea_git_provider_sessions_expires
  ON rea_git_provider_sessions (expires_at);

-- REA Schema Migrations Tracking Table (PostgreSQL)
-- Idempotent migration used by automated startup migration runner.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

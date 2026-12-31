-- 019_apk_rebuild_job_payloads.sql
-- Idempotent upgrade adding durable persistence for APK rebuild payload fields
-- (overlay artifact ID, edits, transformations, unsigned opt-in, split entries,
-- and custom smali directory) and allowing nullable signer_cert_sha256 for
-- explicit unsigned output artifacts.

ALTER TABLE apk_rebuild_jobs
  ADD COLUMN IF NOT EXISTS overlay_artifact_id TEXT,
  ADD COLUMN IF NOT EXISTS edits_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS transformations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS allow_unsigned_output BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS split_entries_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS smali_dir_relative_path TEXT;

ALTER TABLE apk_rebuild_artifacts
  ALTER COLUMN signer_cert_sha256 DROP NOT NULL;

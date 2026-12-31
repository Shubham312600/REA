-- 017_autonomy_level_4_compile.sql
-- Expand ai_runs.autonomy_level CHECK constraint from BETWEEN 0 AND 3 to BETWEEN 0 AND 4
-- to support Team AI Autonomy Level 4 (Compile & Build).

DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'ai_runs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%autonomy_level%'
  LOOP
    EXECUTE format('ALTER TABLE ai_runs DROP CONSTRAINT %I', rec.conname);
  END LOOP;
END $$;

ALTER TABLE ai_runs
  ADD CONSTRAINT ai_runs_autonomy_level_check CHECK (autonomy_level BETWEEN 0 AND 4);

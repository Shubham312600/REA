import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPECTED_WORKFORCE_TABLES = [
  // 010
  'agent_role_profiles',
  'agent_workers',
  'worker_assignments',
  'workforce_events',
  // 011
  'repository_indexes',
  'repository_symbols',
  // 012
  'workforce_tasks',
  'task_swarms',
  'blackboard_entries',
  // 013
  'workforce_outbox_events',
  'workforce_message_receipts',
  'workforce_dependency_subscriptions',
  // 014
  'workforce_layered_memories',
  'workforce_missions',
  // 015
  'worker_workspaces',
  'worker_file_leases',
  'edit_transactions',
  // 016
  'war_room_alerts',
  'war_room_alert_rules',
  'war_room_presence_heartbeats',
];

export const EXPECTED_REBUILD_TABLES = [
  // 018
  'apk_rebuild_jobs',
  'apk_rebuild_idempotency',
  'apk_rebuild_attempts',
  'apk_rebuild_stage_events',
  'apk_rebuild_dispatch_outbox',
  'apk_rebuild_artifacts',
  'apk_rebuild_audit_events',
];

export const EXPECTED_MIN_MIGRATIONS = 19;
export const EXPECTED_WORKFORCE_CONSTRAINTS = ['ai_runs_autonomy_level_check'];

const DEFAULT_MIGRATIONS_DIR = path.resolve(
  process.cwd(),
  'server/multiAgent/store/migrations',
);

export function listMigrationFiles(dir = DEFAULT_MIGRATIONS_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => /^\d+_[a-zA-Z0-9_-]+\.sql$/.test(file))
    .sort((a, b) => a.localeCompare(b));
}

export function computeChecksum(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Allows HTTPS origins or explicit local loopback HTTP origins only.
 * Rejects arbitrary plaintext HTTP, file:, javascript:, or credentialed URLs.
 */
export function validateVerifyBaseUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('Base URL is empty.');
  }
  const parsed = new URL(trimmed);
  if (parsed.username || parsed.password) {
    throw new Error('Base URL must not embed credentials.');
  }
  const isLoopback =
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === 'localhost' ||
    parsed.hostname === '::1';
  if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback)) {
    return parsed.origin;
  }
  throw new Error(
    `Unsafe base URL "${parsed.origin}". Use https:// or local loopback http://127.0.0.1 / localhost.`,
  );
}

export function runDryRunReport(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const migrations = listMigrationFiles(migrationsDir);
  const prefixes = migrations.map((name) => Number(name.split('_')[0]));
  const sequential =
    prefixes.length > 0 && prefixes.every((num, idx) => Number.isFinite(num) && num === idx + 1);
  return {
    ok: migrations.length >= EXPECTED_MIN_MIGRATIONS && sequential,
    mode: 'dry_run',
    migrationCount: migrations.length,
    expectedMinMigrations: EXPECTED_MIN_MIGRATIONS,
    sequentialMigrations: sequential,
    latestMigration: migrations[migrations.length - 1] ?? null,
    migrations,
    expectedWorkforceTables: [...EXPECTED_WORKFORCE_TABLES],
    expectedWorkforceConstraints: [...EXPECTED_WORKFORCE_CONSTRAINTS],
    requiredSqlEnvVars: ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME'],
    optionalHttpEnvVars: ['REA_VERIFY_BASE_URL', 'REA_VERIFY_BEARER_TOKEN', 'REA_VERIFY_PROJECT_ID'],
  };
}

function buildPgConfig(env) {
  const missing = ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME'].filter(
    (name) => !env[name]?.trim(),
  );
  if (missing.length > 0) {
    throw new Error(`Missing required SQL env var(s): ${missing.join(', ')}`);
  }
  const sslMode = String(env.SQL_SSL ?? '').trim().toLowerCase();
  const ssl =
    sslMode === 'false' || sslMode === 'disable' || sslMode === ''
      ? false
      : {
          rejectUnauthorized:
            String(env.SQL_SSL_REJECT_UNAUTHORIZED ?? '').trim().toLowerCase() !== 'false',
        };
  return {
    host: env.SQL_HOST.trim(),
    port: Number(env.SQL_PORT || 5432),
    user: env.SQL_ADMIN_USER?.trim() || env.SQL_USER.trim(),
    password: env.SQL_ADMIN_PASSWORD ?? env.SQL_PASSWORD,
    database: env.SQL_DB_NAME.trim(),
    ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  };
}

async function runPostgresVerification(env) {
  const { default: pg } = await import('pg');
  const { Pool } = pg;
  const pool = new Pool(buildPgConfig(env));
  const client = await pool.connect();
  try {
    // 1. Apply ordered migrations idempotently with checksum verification.
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    const existingRes = await client.query(
      'SELECT version, checksum FROM schema_migrations ORDER BY version ASC',
    );
    const appliedMap = new Map();
    for (const row of existingRes.rows) {
      appliedMap.set(row.version, row.checksum);
    }

    const files = listMigrationFiles(DEFAULT_MIGRATIONS_DIR);
    if (files.length < EXPECTED_MIN_MIGRATIONS) {
      throw new Error(
        `Expected at least ${EXPECTED_MIN_MIGRATIONS} migration files, found ${files.length}.`,
      );
    }

    const applied = [];
    const skipped = [];
    for (const fileName of files) {
      const version = fileName.replace(/\.sql$/i, '');
      const fullPath = path.resolve(DEFAULT_MIGRATIONS_DIR, fileName);
      if (!fullPath.startsWith(path.resolve(DEFAULT_MIGRATIONS_DIR) + path.sep)) {
        throw new Error(`Unsafe migration path rejected: ${fileName}`);
      }
      const sql = fs.readFileSync(fullPath, 'utf8');
      const checksum = computeChecksum(sql);
      const prior = appliedMap.get(version);
      if (prior !== undefined) {
        if (prior !== checksum) {
          throw new Error(`Migration checksum mismatch for ${version}.`);
        }
        skipped.push(version);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
          [version, checksum],
        );
        await client.query('COMMIT');
        applied.push(version);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    // 2. Confirm all 20 Workforce V2 tables exist.
    const tablesRes = await client.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const tableSet = new Set(tablesRes.rows.map((r) => String(r.table_name)));
    const missingTables = EXPECTED_WORKFORCE_TABLES.filter((t) => !tableSet.has(t));
    if (missingTables.length > 0) {
      throw new Error(`Missing expected Workforce tables: ${missingTables.join(', ')}`);
    }
    const missingRebuildTables = EXPECTED_REBUILD_TABLES.filter((t) => !tableSet.has(t));
    if (missingRebuildTables.length > 0) {
      throw new Error(`Missing expected APK rebuild tables (migration 018): ${missingRebuildTables.join(', ')}`);
    }

    // 2b. Confirm migration 017 expanded ai_runs.autonomy_level CHECK constraint to allow Level 4.
    const constraintRes = await client.query(
      `SELECT conname, pg_get_constraintdef(oid) AS def
       FROM pg_constraint
       WHERE conrelid = 'ai_runs'::regclass
         AND conname = 'ai_runs_autonomy_level_check'`,
    );
    const level4Def = String(constraintRes.rows[0]?.def ?? '');
    if (
      constraintRes.rows.length === 0 ||
      !/(BETWEEN\s+0\s+AND\s+4|autonomy_level\s*>=\s*0.*autonomy_level\s*<=\s*4)/i.test(level4Def)
    ) {
      throw new Error(
        `Expected ai_runs_autonomy_level_check to allow 0..4 (migration 017), got: ${level4Def || 'missing'}.`,
      );
    }

    // 3. Rolled-back smoke write/read/isolation probe (zero test residue).
    const probeOwnerA = `verify_a_${crypto.randomBytes(6).toString('hex')}`;
    const probeOwnerB = `verify_b_${crypto.randomBytes(6).toString('hex')}`;
    const probeIdx = `ridx_verify_${crypto.randomBytes(6).toString('hex')}`;
    const probeAlert = `alt_verify_${crypto.randomBytes(6).toString('hex')}`;
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO repository_indexes (index_id, owner_id, repo_key, base_revision, index_revision, status, file_hashes_json, stats_json, disclosures_json)
         VALUES ($1, $2, 'ci:probe', 'rev-1', 1, 'ready', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb)`,
        [probeIdx, probeOwnerA],
      );
      const isoCheck = await client.query(
        `SELECT index_id FROM repository_indexes WHERE index_id = $1 AND owner_id = $2`,
        [probeIdx, probeOwnerB],
      );
      if (isoCheck.rows.length !== 0) {
        throw new Error('Owner isolation check failed on repository_indexes.');
      }

      await client.query(
        `INSERT INTO war_room_alerts (alert_id, owner_id, project_id, dedup_key, category, severity, status, title, message, occurrence_count)
         VALUES ($1, $2, 'ci_probe_project', $3, 'system', 'warning', 'open', 'CI probe', 'Rolled back probe', 1)`,
        [probeAlert, probeOwnerA, `dedup_${probeAlert}`],
      );
      const alertCheck = await client.query(
        `SELECT alert_id FROM war_room_alerts WHERE alert_id = $1 AND owner_id = $2`,
        [probeAlert, probeOwnerA],
      );
      if (alertCheck.rows.length !== 1) {
        throw new Error('Smoke read failed on war_room_alerts.');
      }
      await client.query('ROLLBACK');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }

    return {
      ok: true,
      appliedCount: applied.length,
      skippedCount: skipped.length,
      latestMigration: files[files.length - 1]?.replace(/\.sql$/i, '') ?? null,
      verifiedTableCount: EXPECTED_WORKFORCE_TABLES.length,
      smokeProbe: 'passed_rolled_back',
    };
  } finally {
    client.release();
    await pool.end();
  }
}

async function runHttpVerification(
  rawBaseUrl,
  bearerToken,
  rawProjectId = process.env.REA_VERIFY_PROJECT_ID || 'ci_probe_project',
) {
  const baseUrl = validateVerifyBaseUrl(rawBaseUrl);
  const projectId = String(rawProjectId || 'ci_probe_project').trim() || 'ci_probe_project';
  const metricsPath = `/api/ai/projects/${encodeURIComponent(projectId)}/war-room/metrics`;
  const fetchJson = async (pathname, init = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(`${baseUrl}${pathname}`, {
        ...init,
        redirect: 'error',
        signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        // Non-JSON response preserved as status check only.
      }
      return { status: res.status, json };
    } finally {
      clearTimeout(timer);
    }
  };

  const health = await fetchJson('/api/ai/health');
  if (health.status !== 200 || !health.json?.ok) {
    throw new Error(`GET /api/ai/health failed with HTTP ${health.status}.`);
  }
  if (health.json?.multiAgent?.agentCount !== 5) {
    throw new Error(
      `Expected multiAgent.agentCount === 5, got ${health.json?.multiAgent?.agentCount}.`,
    );
  }
  if (health.json?.multiAgent?.unlimitedRunDuration !== true) {
    throw new Error('Expected multiAgent.unlimitedRunDuration === true.');
  }

  const unauthMetrics = await fetchJson(metricsPath);
  if (unauthMetrics.status !== 401) {
    throw new Error(`Expected unauthenticated ${metricsPath} to return 401, got ${unauthMetrics.status}.`);
  }
  const unauthAudit = await fetchJson('/api/ai/workforce/supply-chain/audit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ packageJsonContent: '{"dependencies":{}}' }),
  });
  if (unauthAudit.status !== 401) {
    throw new Error(
      `Expected unauthenticated /workforce/supply-chain/audit to return 401, got ${unauthAudit.status}.`,
    );
  }

  if (!bearerToken?.trim()) {
    return {
      ok: true,
      baseUrl,
      healthOk: true,
      authGuard401Ok: true,
      signedInChecks: 'skipped (no REA_VERIFY_BEARER_TOKEN)',
    };
  }

  const authHeaders = {
    'content-type': 'application/json',
    authorization: `Bearer ${bearerToken.trim()}`,
  };

  const metrics = await fetchJson(metricsPath, { headers: authHeaders });
  if (metrics.status !== 200) {
    throw new Error(`Signed-in GET ${metricsPath} failed with HTTP ${metrics.status}.`);
  }

  const rename = await fetchJson('/api/ai/workforce/repo/rename-preview', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      files: [{ path: 'src/demo.ts', content: 'export function alpha() { return 1; }' }],
      targetFile: 'src/demo.ts',
      symbolName: 'alpha',
      newName: 'beta',
    }),
  });
  if (rename.status !== 200 || rename.json?.ok !== true) {
    throw new Error(`Signed-in POST /workforce/repo/rename-preview failed (HTTP ${rename.status}).`);
  }

  const testGen = await fetchJson('/api/ai/workforce/tests/generate', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      sourcePath: 'src/demo.ts',
      sourceContent: 'export function sum(a: number, b: number) { return a + b; }',
      category: 'unit',
    }),
  });
  if (testGen.status !== 200 || testGen.json?.report?.candidates?.[0]?.reviewStatus !== 'requires_review') {
    throw new Error(`Signed-in POST /workforce/tests/generate failed (HTTP ${testGen.status}).`);
  }

  const audit = await fetchJson('/api/ai/workforce/supply-chain/audit', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      packageJsonContent: '{"dependencies":{"express":"^4.21.0"}}',
      lockfileNames: ['package-lock.json'],
    }),
  });
  if (audit.status !== 200 || audit.json?.report?.advisorySource !== 'offline_static') {
    throw new Error(`Signed-in POST /workforce/supply-chain/audit failed (HTTP ${audit.status}).`);
  }

  return {
    ok: true,
    baseUrl,
    healthOk: true,
    authGuard401Ok: true,
    signedInChecks: 'passed',
  };
}

function parseCliArgs(argv) {
  const args = {
    dryRun: false,
    postgres: false,
    baseUrl: process.env.REA_VERIFY_BASE_URL ?? '',
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--dry-run') args.dryRun = true;
    else if (token === '--postgres' || token === '--check-migrations') args.postgres = true;
    else if (token === '--base-url' && argv[i + 1]) {
      args.baseUrl = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.dryRun || (!args.postgres && !args.baseUrl)) {
    const report = runDryRunReport();
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exit(1);
    return;
  }

  const summary = { ok: true };
  if (args.postgres) {
    summary.postgres = await runPostgresVerification(process.env);
  }
  if (args.baseUrl) {
    summary.http = await runHttpVerification(args.baseUrl, process.env.REA_VERIFY_BEARER_TOKEN);
  }
  console.log(JSON.stringify(summary, null, 2));
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error(`verify-live-workforce failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

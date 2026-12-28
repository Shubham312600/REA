import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { isSqlConfigured } from './index.ts';

const { Pool } = pg;

export const REQUIRED_SQL_ENV_VARS = [
  'SQL_HOST',
  'SQL_USER',
  'SQL_PASSWORD',
  'SQL_DB_NAME',
] as const;

export const DEFAULT_MIGRATIONS_DIR = path.resolve(
  process.cwd(),
  'server/multiAgent/store/migrations',
);

export function getMissingSqlEnvVars(env: NodeJS.ProcessEnv = process.env): string[] {
  return REQUIRED_SQL_ENV_VARS.filter((name) => !env[name]?.trim());
}

/**
 * Determines whether durable PostgreSQL persistence is mandatory.
 * In production, durable storage is required by default unless the operator
 * explicitly opts into volatile memory via REA_ALLOW_MEMORY_STORE=true.
 */
export function isDurableStoreRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env['REA_REQUIRE_DURABLE_STORE'] === 'true') {
    return true;
  }
  if (env['REA_REQUIRE_DURABLE_STORE'] === 'false') {
    return false;
  }
  const isProd = env['NODE_ENV'] === 'production';
  const allowMemory = env['REA_ALLOW_MEMORY_STORE'] === 'true';
  return isProd && !allowMemory;
}

export function computeMigrationChecksum(sqlContent: string): string {
  return crypto.createHash('sha256').update(sqlContent, 'utf8').digest('hex');
}

export function listOrderedMigrationFiles(dir: string = DEFAULT_MIGRATIONS_DIR): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => /^\d+_[a-zA-Z0-9_-]+\.sql$/.test(file))
    .sort((a, b) => a.localeCompare(b));
}

export interface MigrationQueryClient {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
}

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
  currentVersion: string | null;
}

export async function applyMigrationsWithClient(
  client: MigrationQueryClient,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): Promise<MigrationRunResult> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const existing = await client.query(
    'SELECT version, checksum FROM schema_migrations ORDER BY version ASC',
  );
  const appliedMap = new Map<string, string>();
  for (const row of existing.rows) {
    if (typeof row['version'] === 'string' && typeof row['checksum'] === 'string') {
      appliedMap.set(row['version'], row['checksum']);
    }
  }

  const files = listOrderedMigrationFiles(migrationsDir);
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const fileName of files) {
    const version = fileName.replace(/\.sql$/i, '');
    const fullPath = path.resolve(migrationsDir, fileName);
    if (!fullPath.startsWith(path.resolve(migrationsDir) + path.sep)) {
      throw new Error(`Unsafe migration path rejected: ${fileName}`);
    }
    const sqlText = fs.readFileSync(fullPath, 'utf8');
    const checksum = computeMigrationChecksum(sqlText);

    const priorChecksum = appliedMap.get(version);
    if (priorChecksum !== undefined) {
      if (priorChecksum !== checksum) {
        throw new Error(
          `Migration checksum mismatch for "${version}". Refusing to continue against divergent schema history.`,
        );
      }
      skipped.push(version);
      continue;
    }

    await client.query('BEGIN');
    try {
      await client.query(sqlText);
      await client.query(
        'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING',
        [version, checksum],
      );
      await client.query('COMMIT');
      applied.push(version);
      appliedMap.set(version, checksum);
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure so the original migration error propagates cleanly
      }
      throw err;
    }
  }

  const versions = Array.from(appliedMap.keys()).sort((a, b) => a.localeCompare(b));
  return {
    applied,
    skipped,
    currentVersion: versions.length > 0 ? versions[versions.length - 1]! : null,
  };
}

function createTransientAdminPool(env: NodeJS.ProcessEnv = process.env): pg.Pool {
  const user = env['SQL_ADMIN_USER']?.trim() || env['SQL_USER']?.trim();
  const password = env['SQL_ADMIN_PASSWORD'] ?? env['SQL_PASSWORD'];
  return new Pool({
    host: env['SQL_HOST']?.trim(),
    user,
    password,
    database: env['SQL_DB_NAME']?.trim(),
    port: Number(env['SQL_PORT'] || 5432),
    max: 1,
    connectionTimeoutMillis: 10_000,
    ssl: env['SQL_SSL'] === 'true' ? { rejectUnauthorized: true } : false,
  });
}

export function shouldRunAutoMigrations(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env['REA_AUTO_MIGRATE'] === 'false') return false;
  if (env['REA_AUTO_MIGRATE'] === 'true') return true;
  return Boolean(env['SQL_ADMIN_USER']?.trim() && env['SQL_ADMIN_PASSWORD']?.trim());
}

export async function runDatabaseMigrations(opts?: {
  env?: NodeJS.ProcessEnv;
  migrationsDir?: string;
}): Promise<MigrationRunResult> {
  const env = opts?.env ?? process.env;
  if (!isSqlConfigured(env)) {
    const missing = getMissingSqlEnvVars(env);
    throw new Error(
      `Cannot run database migrations: missing required environment variable(s): ${missing.join(', ')}.`,
    );
  }

  const pool = createTransientAdminPool(env);
  try {
    const client = await pool.connect();
    try {
      return await applyMigrationsWithClient(
        {
          query: async (text, values) => {
            const res = await client.query(text, values);
            return { rows: res.rows as Array<Record<string, unknown>> };
          },
        },
        opts?.migrationsDir ?? DEFAULT_MIGRATIONS_DIR,
      );
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export interface DatabaseReadinessReport {
  ok: boolean;
  storageMode: 'postgres' | 'memory';
  durable: boolean;
  durableRequired: boolean;
  dbReady: boolean;
  schemaVersion: string | null;
  missingEnvVars: string[];
  message: string;
}

export async function checkDatabaseReadiness(
  env: NodeJS.ProcessEnv = process.env,
  probeFn?: () => Promise<{ version: string | null }>,
): Promise<DatabaseReadinessReport> {
  const durableRequired = isDurableStoreRequired(env);
  const missingEnvVars = getMissingSqlEnvVars(env);

  if (!isSqlConfigured(env)) {
    if (durableRequired) {
      return {
        ok: false,
        storageMode: 'memory',
        durable: false,
        durableRequired: true,
        dbReady: false,
        schemaVersion: null,
        missingEnvVars,
        message: `Durable PostgreSQL storage is required, but missing: ${missingEnvVars.join(', ')}.`,
      };
    }
    return {
      ok: true,
      storageMode: 'memory',
      durable: false,
      durableRequired: false,
      dbReady: false,
      schemaVersion: null,
      missingEnvVars,
      message: 'Explicit non-durable in-memory storage active (development/test mode).',
    };
  }

  try {
    let version: string | null = null;
    if (probeFn) {
      const res = await probeFn();
      version = res.version;
    } else {
      const pool = new Pool({
        host: env['SQL_HOST']?.trim(),
        user: env['SQL_USER']?.trim(),
        password: env['SQL_PASSWORD'],
        database: env['SQL_DB_NAME']?.trim(),
        port: Number(env['SQL_PORT'] || 5432),
        max: 1,
        connectionTimeoutMillis: 5_000,
        ssl: env['SQL_SSL'] === 'true' ? { rejectUnauthorized: true } : false,
      });
      try {
        await pool.query('SELECT 1');
        const mig = await pool.query(
          'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1',
        );
        const first = mig.rows[0] as Record<string, unknown> | undefined;
        version = typeof first?.['version'] === 'string' ? first['version'] : null;
      } finally {
        await pool.end();
      }
    }

    return {
      ok: true,
      storageMode: 'postgres',
      durable: true,
      durableRequired,
      dbReady: true,
      schemaVersion: version,
      missingEnvVars: [],
      message: version
        ? `PostgreSQL ready at schema version ${version}.`
        : 'PostgreSQL reachable; schema_migrations table has no recorded versions yet.',
    };
  } catch (err) {
    const rawCode =
      typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : '';
    const safeCode = /^[A-Z0-9_]{2,40}$/.test(rawCode) ? rawCode : null;
    return {
      ok: false,
      storageMode: 'postgres',
      durable: true,
      durableRequired,
      dbReady: false,
      schemaVersion: null,
      missingEnvVars: [],
      message: safeCode
        ? `PostgreSQL connectivity or schema verification failed (code=${safeCode}).`
        : 'PostgreSQL connectivity or schema verification failed.',
    };
  }
}

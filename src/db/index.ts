import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

const { Pool } = pg;

export type AppDatabase = NodePgDatabase<typeof schema>;

let poolInstance: pg.Pool | null = null;
let dbInstance: AppDatabase | null = null;

export function isSqlConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env['SQL_HOST']?.trim() &&
      env['SQL_USER']?.trim() &&
      env['SQL_PASSWORD']?.trim() &&
      env['SQL_DB_NAME']?.trim(),
  );
}

export function resolvePgSslConfig(
  env: NodeJS.ProcessEnv = process.env,
): false | { rejectUnauthorized: boolean } {
  const mode = env['SQL_SSL']?.trim().toLowerCase();
  if (mode === 'require') {
    return { rejectUnauthorized: false };
  }
  if (mode === 'true') {
    return env['SQL_SSL_REJECT_UNAUTHORIZED']?.trim().toLowerCase() === 'false'
      ? { rejectUnauthorized: false }
      : { rejectUnauthorized: true };
  }
  return false;
}

function createPool(): pg.Pool {
  const pool = new Pool({
    host: process.env['SQL_HOST']?.trim(),
    user: process.env['SQL_USER']?.trim(),
    password: process.env['SQL_PASSWORD'],
    database: process.env['SQL_DB_NAME']?.trim(),
    port: Number(process.env['SQL_PORT'] || 5432),
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: resolvePgSslConfig(),
  });

  pool.on('error', (err) => {
    console.error('Database pool idle client error:', err instanceof Error ? err.message : 'Unknown error');
  });

  return pool;
}

export function getDb(): AppDatabase {
  if (!dbInstance) {
    poolInstance = createPool();
    dbInstance = drizzle(poolInstance, { schema });
  }
  return dbInstance;
}

export async function closeDb(): Promise<void> {
  if (poolInstance) {
    const activePool = poolInstance;
    poolInstance = null;
    dbInstance = null;
    await activePool.end();
  }
}

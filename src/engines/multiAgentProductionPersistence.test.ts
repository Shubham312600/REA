import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  applyMigrationsWithClient,
  checkDatabaseReadiness,
  computeMigrationChecksum,
  getMissingSqlEnvVars,
  isDurableStoreRequired,
  type MigrationQueryClient,
} from '../db/migrations.ts';
import { schemaMigrations } from '../db/schema.ts';
import { createMultiAgentStore } from '../../server/multiAgent/store/index.ts';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  buildMultiAgentHealthPayload,
} from '../../server/multiAgent/index.ts';

function createFakeMigrationClient() {
  const executed: Array<{ text: string; values?: unknown[] }> = [];
  const applied = new Map<string, string>();
  const client: MigrationQueryClient = {
    query: async (text: string, values?: unknown[]) => {
      executed.push({ text, values });
      if (/SELECT\s+version,\s*checksum\s+FROM\s+schema_migrations/i.test(text)) {
        return {
          rows: Array.from(applied.entries()).map(([version, checksum]) => ({
            version,
            checksum,
          })),
        };
      }
      if (/INSERT\s+INTO\s+schema_migrations/i.test(text) && Array.isArray(values)) {
        const [version, checksum] = values;
        if (typeof version === 'string' && typeof checksum === 'string') {
          applied.set(version, checksum);
        }
      }
      return { rows: [] };
    },
  };
  return { client, executed, applied };
}

describe('Batch 1: Durable Production Persistence & Automated Migrations', () => {
  it('enforces fail-closed durable storage policy in production unless explicitly overridden', () => {
    assert.equal(isDurableStoreRequired({}), false);
    assert.equal(isDurableStoreRequired({ NODE_ENV: 'development' }), false);
    assert.equal(isDurableStoreRequired({ NODE_ENV: 'production' }), true);
    assert.equal(
      isDurableStoreRequired({ NODE_ENV: 'production', REA_ALLOW_MEMORY_STORE: 'true' }),
      false,
    );
    assert.equal(isDurableStoreRequired({ REA_REQUIRE_DURABLE_STORE: 'true' }), true);
    assert.equal(isDurableStoreRequired({ REA_REQUIRE_DURABLE_STORE: 'false' }), false);

    assert.throws(
      () => createMultiAgentStore({ NODE_ENV: 'production' }),
      /Refusing silent fallback to in-memory store/i,
    );
    assert.throws(
      () => createMultiAgentStore({ REA_REQUIRE_DURABLE_STORE: 'true' }),
      /SQL_HOST/,
    );

    const explicitMem = createMultiAgentStore({
      NODE_ENV: 'production',
      REA_ALLOW_MEMORY_STORE: 'true',
    });
    assert.equal(explicitMem.getInfo().mode, 'memory');
    assert.equal(explicitMem.getInfo().durable, false);

    assert.deepEqual(
      getMissingSqlEnvVars({ SQL_HOST: 'host', SQL_DB_NAME: 'db' }),
      ['SQL_USER', 'SQL_PASSWORD'],
    );
  });

  it('applies SQL migrations idempotently in order, tracks SHA-256 checksums, and blocks drift', async () => {
    assert.ok(schemaMigrations);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-mig-test-'));
    try {
      const sql1 = 'CREATE TABLE IF NOT EXISTS demo_a (id TEXT PRIMARY KEY);';
      const sql2 = 'CREATE TABLE IF NOT EXISTS demo_b (id TEXT PRIMARY KEY);';
      fs.writeFileSync(path.join(tmpDir, '001_demo_a.sql'), sql1, 'utf8');
      fs.writeFileSync(path.join(tmpDir, '002_demo_b.sql'), sql2, 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'README.txt'), 'ignored', 'utf8');

      const fake = createFakeMigrationClient();
      const first = await applyMigrationsWithClient(fake.client, tmpDir);
      assert.deepEqual(first.applied, ['001_demo_a', '002_demo_b']);
      assert.deepEqual(first.skipped, []);
      assert.equal(first.currentVersion, '002_demo_b');
      assert.equal(fake.applied.get('001_demo_a'), computeMigrationChecksum(sql1));
      assert.equal(fake.applied.get('002_demo_b'), computeMigrationChecksum(sql2));

      // Second run skips already applied versions without re-executing DDL
      const second = await applyMigrationsWithClient(fake.client, tmpDir);
      assert.deepEqual(second.applied, []);
      assert.deepEqual(second.skipped, ['001_demo_a', '002_demo_b']);
      assert.equal(second.currentVersion, '002_demo_b');

      // Modifying an already-applied migration must fail closed on checksum mismatch
      fs.writeFileSync(path.join(tmpDir, '001_demo_a.sql'), `${sql1}\n-- tampered`, 'utf8');
      await assert.rejects(
        () => applyMigrationsWithClient(fake.client, tmpDir),
        /checksum mismatch/i,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reports safe readiness diagnostics without exposing credentials', async () => {
    const prodMissing = await checkDatabaseReadiness({ NODE_ENV: 'production' });
    assert.equal(prodMissing.ok, false);
    assert.equal(prodMissing.durable, false);
    assert.equal(prodMissing.durableRequired, true);
    assert.equal(prodMissing.storageMode, 'memory');
    assert.deepEqual(prodMissing.missingEnvVars, ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME']);

    const devMem = await checkDatabaseReadiness({ NODE_ENV: 'development' });
    assert.equal(devMem.ok, true);
    assert.equal(devMem.storageMode, 'memory');
    assert.equal(devMem.durable, false);

    const pgOk = await checkDatabaseReadiness(
      {
        NODE_ENV: 'production',
        SQL_HOST: 'db.internal',
        SQL_USER: 'rea_user',
        SQL_PASSWORD: 'super-secret-value',
        SQL_DB_NAME: 'rea_prod',
      },
      async () => ({ version: '002_schema_migrations' }),
    );
    assert.equal(pgOk.ok, true);
    assert.equal(pgOk.dbReady, true);
    assert.equal(pgOk.storageMode, 'postgres');
    assert.equal(pgOk.durable, true);
    assert.equal(pgOk.schemaVersion, '002_schema_migrations');
    assert.equal(JSON.stringify(pgOk).includes('super-secret-value'), false);
    assert.equal(JSON.stringify(pgOk).includes('db.internal'), false);

    const pgFail = await checkDatabaseReadiness(
      {
        NODE_ENV: 'production',
        SQL_HOST: 'db.internal',
        SQL_USER: 'rea_user',
        SQL_PASSWORD: 'super-secret-value',
        SQL_DB_NAME: 'rea_prod',
      },
      async () => {
        throw new Error('connect failed password=super-secret-value at db.internal');
      },
    );
    assert.equal(pgFail.ok, false);
    assert.equal(pgFail.dbReady, false);
    assert.equal(JSON.stringify(pgFail).includes('super-secret-value'), false);
    assert.equal(JSON.stringify(pgFail).includes('db.internal'), false);

    const health = buildMultiAgentHealthPayload(
      new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() }),
      { NODE_ENV: 'production' },
    );
    assert.equal(health.storageMode, 'memory');
    assert.equal(health.durable, false);
    assert.equal(health.durableRequired, true);
    assert.deepEqual(health.missingSqlEnvVars, ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME']);
  });

  it('aligns render.yaml with package-lock.json, /api/ai/ready, and discrete SQL_* env vars without DATABASE_URL', () => {
    const renderYaml = fs.readFileSync('render.yaml', 'utf8');
    assert.match(renderYaml, /buildCommand:\s*npm ci --include=dev && npm run build/);
    assert.match(renderYaml, /healthCheckPath:\s*\/api\/ai\/ready/);
    assert.match(renderYaml, /REA_REQUIRE_DURABLE_STORE/);
    assert.match(renderYaml, /SQL_HOST/);
    assert.match(renderYaml, /SQL_DB_NAME/);
    assert.equal(renderYaml.includes('DATABASE_URL'), false);

    const migSql = fs.readFileSync(
      'server/multiAgent/store/migrations/002_schema_migrations.sql',
      'utf8',
    );
    assert.match(migSql, /CREATE TABLE IF NOT EXISTS schema_migrations/i);

    const dbIndexSrc = fs.readFileSync('src/db/index.ts', 'utf8');
    assert.equal(/SELECT\s+1/i.test(dbIndexSrc), false);
    assert.equal(dbIndexSrc.includes('DATABASE_URL'), false);
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { isSqlConfigured } from '../db/index.ts';
import {
  aiAgentEvents,
  aiApprovals,
  aiCheckpoints,
  aiEvidence,
  aiMessages,
  aiRuns,
  aiTasks,
  users,
} from '../db/schema.ts';
import { createMultiAgentStore } from '../../server/multiAgent/store/index.ts';

describe('Cloud SQL PostgreSQL Store & Schema Parity', () => {
  it('detects discrete SQL_* configuration without relying on DATABASE_URL', () => {
    assert.equal(isSqlConfigured({}), false);
    assert.equal(
      isSqlConfigured({ DATABASE_URL: 'postgres://user:pass@host/db' }),
      false,
    );
    assert.equal(
      isSqlConfigured({
        SQL_HOST: '127.0.0.1',
        SQL_USER: 'app_user',
        SQL_PASSWORD: 'secret',
      }),
      false,
    );
    assert.equal(
      isSqlConfigured({
        SQL_HOST: '127.0.0.1',
        SQL_USER: 'app_user',
        SQL_PASSWORD: 'secret',
        SQL_DB_NAME: 'app_db',
      }),
      true,
    );
  });

  it('selects PostgresMultiAgentStore when SQL_* is configured and falls back to memory otherwise', () => {
    const memStore = createMultiAgentStore({});
    assert.equal(memStore.getInfo().mode, 'memory');
    assert.equal(memStore.getInfo().durable, false);

    const pgStore = createMultiAgentStore({
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'app_user',
      SQL_PASSWORD: 'secret',
      SQL_DB_NAME: 'app_db',
    });
    assert.equal(pgStore.getInfo().mode, 'postgres');
    assert.equal(pgStore.getInfo().durable, true);
  });

  it('exports all 8 Drizzle PostgreSQL tables and avoids forbidden connection-string env vars', () => {
    assert.ok(users);
    assert.ok(aiRuns);
    assert.ok(aiTasks);
    assert.ok(aiMessages);
    assert.ok(aiEvidence);
    assert.ok(aiApprovals);
    assert.ok(aiAgentEvents);
    assert.ok(aiCheckpoints);

    const dbIndexSrc = fs.readFileSync('src/db/index.ts', 'utf8');
    const drizzleConfigSrc = fs.readFileSync('src/db/drizzle.config.ts', 'utf8');
    const postgresStoreSrc = fs.readFileSync('server/multiAgent/store/postgresStore.ts', 'utf8');

    for (const src of [dbIndexSrc, drizzleConfigSrc, postgresStoreSrc]) {
      assert.equal(src.includes('DATABASE_URL'), false, 'Must not reference DATABASE_URL');
      assert.equal(src.includes('CLOUDSQL_INSTANCE_CONNECTION_NAME'), false);
    }

    assert.match(drizzleConfigSrc, /SQL_ADMIN_USER/);
    assert.match(drizzleConfigSrc, /SQL_ADMIN_PASSWORD/);
    assert.match(drizzleConfigSrc, /dialect:\s*'postgresql'/);
    assert.match(drizzleConfigSrc, /SQL_SSL/);
    assert.match(drizzleConfigSrc, /rejectUnauthorized:\s*true/);
    assert.match(dbIndexSrc, /SQL_USER/);
    assert.match(dbIndexSrc, /SQL_PASSWORD/);
    assert.match(dbIndexSrc, /SQL_SSL/);
    assert.match(dbIndexSrc, /rejectUnauthorized:\s*true/);
    assert.equal(/SELECT\s+1/i.test(dbIndexSrc), false, 'Must not run eager startup probes');
  });

  it('keeps Firebase Auth client files free of localStorage token writes and keeps server auth checks intact', () => {
    const firebaseClientSrc = fs.readFileSync('src/lib/firebase.ts', 'utf8');
    assert.equal(/localStorage|sessionStorage/.test(firebaseClientSrc), false);
    assert.match(firebaseClientSrc, /firebase-applet-config\.json/);

    const firebaseAdminSrc = fs.readFileSync('src/lib/firebase-admin.ts', 'utf8');
    assert.match(firebaseAdminSrc, /firebase-applet-config\.json/);
    assert.equal(/readFileSync|require\(/.test(firebaseAdminSrc), false);

    const authMiddlewareSrc = fs.readFileSync('src/middleware/auth.ts', 'utf8');
    assert.match(authMiddlewareSrc, /verifyIdToken/);

    const uiSrc = fs.readFileSync('src/components/ai/MultiAgentControlRoom.tsx', 'utf8');
    assert.equal(/001_multi_agent\.sql|postgres:\/\/|SQL_HOST/.test(uiSrc), false);
  });
});

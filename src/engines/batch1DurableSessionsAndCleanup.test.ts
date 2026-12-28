import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  decryptSessionToken,
  deriveEncryptionKey,
  encryptSessionToken,
  isPersistentEncryptionKeyConfigured,
} from '../../server/sessionCrypto.ts';
import {
  setSessionPersistenceAdapterForTests,
  type PersistedGitProviderSessionRecord,
  type PersistedOAuthSessionRecord,
  type SessionPersistenceAdapter,
} from '../../server/sessionPersistence.ts';
import {
  deleteGitHubSession,
  getGitHubSession,
  hydrateOAuthSessionsFromDb,
  saveGitHubSession,
} from '../../server/oauthHelpers.ts';
import {
  deleteGitProviderToken,
  getGitProviderSession,
  hydrateGitProviderSessionsFromDb,
  saveGitProviderToken,
} from '../../server/gitService.ts';

function createFakeAdapter(): {
  adapter: SessionPersistenceAdapter;
  oauth: Map<string, PersistedOAuthSessionRecord>;
  git: Map<string, PersistedGitProviderSessionRecord>;
} {
  const oauth = new Map<string, PersistedOAuthSessionRecord>();
  const git = new Map<string, PersistedGitProviderSessionRecord>();
  const adapter: SessionPersistenceAdapter = {
    async upsertOAuthSession(rec) {
      oauth.set(rec.sessionId, rec);
    },
    async deleteOAuthSession(sid) {
      oauth.delete(sid);
    },
    async loadActiveOAuthSessions() {
      const now = Date.now();
      return {
        records: [...oauth.values()].filter((r) => r.expiresAt > now),
        skipped: 0,
      };
    },
    async upsertGitProviderSession(rec) {
      git.set(`${rec.sessionId}:${rec.provider}`, rec);
    },
    async deleteGitProviderSession(sid, provider) {
      git.delete(`${sid}:${provider}`);
    },
    async loadActiveGitProviderSessions() {
      const now = Date.now();
      return {
        records: [...git.values()].filter((r) => r.expiresAt > now),
        skipped: 0,
      };
    },
    async pruneExpiredSessions() {
      const now = Date.now();
      for (const [k, v] of oauth.entries()) {
        if (v.expiresAt <= now) oauth.delete(k);
      }
      for (const [k, v] of git.entries()) {
        if (v.expiresAt <= now) git.delete(k);
      }
    },
  };
  return { adapter, oauth, git };
}

describe('Batch 1 — Durable encrypted OAuth/Git sessions, Firebase cleanup, hygiene & ESLint', () => {
  it('encrypts and decrypts session tokens with AES-256-GCM, unique IVs, and tamper rejection', () => {
    const key = deriveEncryptionKey('unit-test-only-encryption-secret');
    const otherKey = deriveEncryptionKey('different-unit-test-secret');
    const sample = 'token_placeholder_for_roundtrip_check';

    const enc1 = encryptSessionToken(sample, key);
    const enc2 = encryptSessionToken(sample, key);

    assert.match(enc1, /^v1:[^:]+:[^:]+:[^:]+$/);
    assert.notEqual(enc1, enc2, 'Each encryption must use a fresh random IV');
    assert.equal(enc1.includes(sample), false, 'Ciphertext must never contain plaintext token');
    assert.equal(decryptSessionToken(enc1, key), sample);
    assert.throws(() => decryptSessionToken(enc1, otherKey), 'Wrong key must fail auth check');

    const tamperedParts = enc1.split(':');
    const rawCt = Buffer.from(tamperedParts[3]!, 'base64');
    rawCt[0] = rawCt[0]! ^ 0xff;
    tamperedParts[3] = rawCt.toString('base64');
    assert.throws(
      () => decryptSessionToken(tamperedParts.join(':'), key),
      'Tampered ciphertext must fail authentication tag verification',
    );
    assert.throws(() => encryptSessionToken('', key));
    assert.throws(() => decryptSessionToken('invalid-format', key));
    assert.equal(isPersistentEncryptionKeyConfigured({}), false);
    assert.equal(
      isPersistentEncryptionKeyConfigured({ REA_SESSION_ENCRYPTION_KEY: '   ' }),
      false,
    );
    assert.equal(
      isPersistentEncryptionKeyConfigured({ REA_SESSION_ENCRYPTION_KEY: 'configured-key' }),
      true,
    );
  });

  it('persists, deletes, and hydrates OAuth & Git provider sessions through the persistence adapter', async () => {
    const { adapter, oauth, git } = createFakeAdapter();
    setSessionPersistenceAdapterForTests(adapter);
    const sidOAuth = `test-oauth-${crypto.randomBytes(6).toString('hex')}`;
    const sidGit = `test-git-${crypto.randomBytes(6).toString('hex')}`;

    try {
      saveGitHubSession(sidOAuth, 'gh-test-token-value', {
        login: 'octocat',
        name: 'Octo Cat',
        avatarUrl: 'https://example.com/avatar.png',
      });
      saveGitProviderToken(sidGit, 'gitlab', 'gl-test-token-value', {
        login: 'gluser',
        name: 'GitLab User',
        avatarUrl: null,
      });

      await new Promise((r) => setTimeout(r, 20));
      assert.equal(oauth.get(sidOAuth)?.user.login, 'octocat');
      assert.equal(git.get(`${sidGit}:gitlab`)?.user.login, 'gluser');

      // Hydrate fresh records written directly into DB adapter (simulating server restart)
      const sidRestartOAuth = `test-restart-oauth-${crypto.randomBytes(6).toString('hex')}`;
      const sidRestartGit = `test-restart-git-${crypto.randomBytes(6).toString('hex')}`;
      const future = Date.now() + 60_000;
      await adapter.upsertOAuthSession({
        sessionId: sidRestartOAuth,
        accessToken: 'restored-oauth-val',
        user: { login: 'restored-gh', name: null, avatarUrl: null },
        expiresAt: future,
      });
      await adapter.upsertGitProviderSession({
        sessionId: sidRestartGit,
        provider: 'bitbucket',
        token: 'restored-bb-val',
        user: { login: 'restored-bb', name: null, avatarUrl: null },
        connectedAt: new Date().toISOString(),
        expiresAt: future,
      });

      const oauthRes = await hydrateOAuthSessionsFromDb();
      const gitRes = await hydrateGitProviderSessionsFromDb();
      assert.ok(oauthRes.loaded >= 1);
      assert.ok(gitRes.loaded >= 1);
      assert.equal(getGitHubSession(sidRestartOAuth)?.user.login, 'restored-gh');
      assert.equal(getGitProviderSession(sidRestartGit, 'bitbucket')?.user.login, 'restored-bb');

      deleteGitHubSession(sidOAuth);
      deleteGitHubSession(sidRestartOAuth);
      deleteGitProviderToken(sidGit, 'gitlab');
      deleteGitProviderToken(sidRestartGit, 'bitbucket');
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(oauth.has(sidOAuth), false);
      assert.equal(git.has(`${sidGit}:gitlab`), false);
    } finally {
      setSessionPersistenceAdapterForTests(null);
    }
  });

  it('ships idempotent migration 009 matching Drizzle schema with zero DATABASE_URL references', () => {
    const sql = fs.readFileSync(
      'server/multiAgent/store/migrations/009_oauth_and_git_sessions.sql',
      'utf8',
    );
    assert.match(sql, /CREATE TABLE IF NOT EXISTS rea_oauth_sessions/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS rea_git_provider_sessions/);
    assert.match(sql, /encrypted_access_token/);
    assert.match(sql, /encrypted_token/);
    assert.equal(/DATABASE_URL/.test(sql), false);

    const schemaSrc = fs.readFileSync('src/db/schema.ts', 'utf8');
    assert.match(schemaSrc, /export const reaOauthSessions = pgTable/);
    assert.match(schemaSrc, /export const reaGitProviderSessions = pgTable/);

    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /hydrateOAuthSessionsFromDb/);
    assert.match(serverSrc, /hydrateGitProviderSessionsFromDb/);
    assert.match(serverSrc, /pruneExpiredSessionsDb/);

    const envExample = fs.readFileSync('.env.example', 'utf8');
    assert.match(envExample, /^REA_SESSION_ENCRYPTION_KEY=/m);

    const renderYaml = fs.readFileSync('render.yaml', 'utf8');
    assert.match(renderYaml, /key:\s*REA_SESSION_ENCRYPTION_KEY/);
  });

  it('moves dev-only packages out of dependencies and keeps tsx for production start', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    for (const devPkg of [
      '@types/cookie-parser',
      '@types/express',
      '@types/pg',
      'drizzle-kit',
      'typescript-eslint',
      'eslint-plugin-react-hooks',
    ]) {
      assert.equal(pkg.dependencies[devPkg], undefined, `${devPkg} must not be in dependencies`);
      assert.ok(pkg.devDependencies[devPkg], `${devPkg} must be in devDependencies`);
    }
    assert.ok(pkg.dependencies['tsx'], 'tsx must stay in dependencies for start script');
    assert.equal(pkg.scripts['lint:eslint'], 'eslint .');
  });

  it('stops auto-firing denied Firestore test/connection reads and enables TS/React ESLint rules', () => {
    const fbSrc = fs.readFileSync('src/lib/firebase.ts', 'utf8');
    assert.equal(/doc\(db,\s*'test',\s*'connection'\)/.test(fbSrc), false);
    assert.equal(/^void testConnection\(\);/m.test(fbSrc), false);
    assert.match(fbSrc, /export async function testConnection\(\)/);
    assert.match(fbSrc, /doc\(db,\s*'users',\s*currentUser\.uid\)/);

    const eslintCfg = fs.readFileSync('eslint.config.mjs', 'utf8');
    assert.match(eslintCfg, /@firebase\/eslint-plugin-security-rules/);
    assert.match(eslintCfg, /typescript-eslint/);
    assert.match(eslintCfg, /eslint-plugin-react-hooks/);
    assert.match(eslintCfg, /react-hooks\/rules-of-hooks/);
  });
});

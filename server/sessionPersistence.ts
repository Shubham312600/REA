import { and, eq, gt, lte } from 'drizzle-orm';
import { getDb, isSqlConfigured } from '../src/db/index.ts';
import { reaGitProviderSessions, reaOauthSessions } from '../src/db/schema.ts';
import { decryptSessionToken, encryptSessionToken } from './sessionCrypto.ts';

export interface StoredSessionUser {
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface PersistedOAuthSessionRecord {
  sessionId: string;
  accessToken: string;
  user: StoredSessionUser;
  expiresAt: number;
}

export interface PersistedGitProviderSessionRecord {
  sessionId: string;
  provider: 'github' | 'gitlab' | 'bitbucket';
  token: string;
  user: StoredSessionUser;
  connectedAt: string;
  expiresAt: number;
}

export interface SessionPersistenceAdapter {
  upsertOAuthSession(record: PersistedOAuthSessionRecord): Promise<void>;
  deleteOAuthSession(sessionId: string): Promise<void>;
  loadActiveOAuthSessions(): Promise<{ records: PersistedOAuthSessionRecord[]; skipped: number }>;
  upsertGitProviderSession(record: PersistedGitProviderSessionRecord): Promise<void>;
  deleteGitProviderSession(sessionId: string, provider: string): Promise<void>;
  loadActiveGitProviderSessions(): Promise<{
    records: PersistedGitProviderSessionRecord[];
    skipped: number;
  }>;
  pruneExpiredSessions(): Promise<void>;
}

const VALID_PROVIDERS = new Set(['github', 'gitlab', 'bitbucket']);

function normalizeUser(raw: unknown): StoredSessionUser | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const login = typeof obj['login'] === 'string' ? obj['login'].trim() : '';
  if (!login) return null;
  return {
    login,
    name: typeof obj['name'] === 'string' ? obj['name'] : null,
    avatarUrl: typeof obj['avatarUrl'] === 'string' ? obj['avatarUrl'] : null,
  };
}

const postgresAdapter: SessionPersistenceAdapter = {
  async upsertOAuthSession(record) {
    if (!isSqlConfigured()) return;
    const db = getDb();
    const encryptedAccessToken = encryptSessionToken(record.accessToken);
    const now = new Date();
    const expiresAt = new Date(record.expiresAt);
    await db
      .insert(reaOauthSessions)
      .values({
        sessionId: record.sessionId,
        encryptedAccessToken,
        userJson: record.user,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: reaOauthSessions.sessionId,
        set: {
          encryptedAccessToken,
          userJson: record.user,
          expiresAt,
          updatedAt: now,
        },
      });
  },

  async deleteOAuthSession(sessionId) {
    if (!isSqlConfigured()) return;
    const db = getDb();
    await db.delete(reaOauthSessions).where(eq(reaOauthSessions.sessionId, sessionId));
  },

  async loadActiveOAuthSessions() {
    if (!isSqlConfigured()) return { records: [], skipped: 0 };
    const db = getDb();
    const rows = await db
      .select()
      .from(reaOauthSessions)
      .where(gt(reaOauthSessions.expiresAt, new Date()));

    const records: PersistedOAuthSessionRecord[] = [];
    let skipped = 0;
    for (const row of rows) {
      try {
        const user = normalizeUser(row.userJson);
        if (!user) {
          skipped += 1;
          continue;
        }
        const accessToken = decryptSessionToken(row.encryptedAccessToken);
        records.push({
          sessionId: row.sessionId,
          accessToken,
          user,
          expiresAt: row.expiresAt.getTime(),
        });
      } catch {
        skipped += 1;
      }
    }
    return { records, skipped };
  },

  async upsertGitProviderSession(record) {
    if (!isSqlConfigured()) return;
    const db = getDb();
    const encryptedToken = encryptSessionToken(record.token);
    const now = new Date();
    const connectedAt = new Date(record.connectedAt);
    const expiresAt = new Date(record.expiresAt);
    await db
      .insert(reaGitProviderSessions)
      .values({
        sessionId: record.sessionId,
        provider: record.provider,
        encryptedToken,
        userJson: record.user,
        connectedAt: Number.isNaN(connectedAt.getTime()) ? now : connectedAt,
        expiresAt,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [reaGitProviderSessions.sessionId, reaGitProviderSessions.provider],
        set: {
          encryptedToken,
          userJson: record.user,
          connectedAt: Number.isNaN(connectedAt.getTime()) ? now : connectedAt,
          expiresAt,
          updatedAt: now,
        },
      });
  },

  async deleteGitProviderSession(sessionId, provider) {
    if (!isSqlConfigured()) return;
    const db = getDb();
    await db
      .delete(reaGitProviderSessions)
      .where(
        and(
          eq(reaGitProviderSessions.sessionId, sessionId),
          eq(reaGitProviderSessions.provider, provider),
        ),
      );
  },

  async loadActiveGitProviderSessions() {
    if (!isSqlConfigured()) return { records: [], skipped: 0 };
    const db = getDb();
    const rows = await db
      .select()
      .from(reaGitProviderSessions)
      .where(gt(reaGitProviderSessions.expiresAt, new Date()));

    const records: PersistedGitProviderSessionRecord[] = [];
    let skipped = 0;
    for (const row of rows) {
      if (!VALID_PROVIDERS.has(row.provider)) {
        skipped += 1;
        continue;
      }
      try {
        const user = normalizeUser(row.userJson);
        if (!user) {
          skipped += 1;
          continue;
        }
        const token = decryptSessionToken(row.encryptedToken);
        records.push({
          sessionId: row.sessionId,
          provider: row.provider as 'github' | 'gitlab' | 'bitbucket',
          token,
          user,
          connectedAt: row.connectedAt.toISOString(),
          expiresAt: row.expiresAt.getTime(),
        });
      } catch {
        skipped += 1;
      }
    }
    return { records, skipped };
  },

  async pruneExpiredSessions() {
    if (!isSqlConfigured()) return;
    const db = getDb();
    const now = new Date();
    await Promise.all([
      db.delete(reaOauthSessions).where(lte(reaOauthSessions.expiresAt, now)),
      db.delete(reaGitProviderSessions).where(lte(reaGitProviderSessions.expiresAt, now)),
    ]);
  },
};

let activeAdapter: SessionPersistenceAdapter = postgresAdapter;

export function setSessionPersistenceAdapterForTests(
  adapter: SessionPersistenceAdapter | null,
): void {
  activeAdapter = adapter ?? postgresAdapter;
}

export async function upsertOAuthSessionDb(record: PersistedOAuthSessionRecord): Promise<void> {
  await activeAdapter.upsertOAuthSession(record);
}

export async function deleteOAuthSessionDb(sessionId: string): Promise<void> {
  await activeAdapter.deleteOAuthSession(sessionId);
}

export async function loadActiveOAuthSessionsDb(): Promise<{
  records: PersistedOAuthSessionRecord[];
  skipped: number;
}> {
  return activeAdapter.loadActiveOAuthSessions();
}

export async function upsertGitProviderSessionDb(
  record: PersistedGitProviderSessionRecord,
): Promise<void> {
  await activeAdapter.upsertGitProviderSession(record);
}

export async function deleteGitProviderSessionDb(
  sessionId: string,
  provider: string,
): Promise<void> {
  await activeAdapter.deleteGitProviderSession(sessionId, provider);
}

export async function loadActiveGitProviderSessionsDb(): Promise<{
  records: PersistedGitProviderSessionRecord[];
  skipped: number;
}> {
  return activeAdapter.loadActiveGitProviderSessions();
}

export async function pruneExpiredSessionsDb(): Promise<void> {
  await activeAdapter.pruneExpiredSessions();
}

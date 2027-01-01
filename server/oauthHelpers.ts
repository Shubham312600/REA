import crypto from 'node:crypto';
import {
  deleteOAuthSessionDb,
  loadActiveOAuthSessionsDb,
  upsertOAuthSessionDb,
} from './sessionPersistence.ts';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const HANDOFF_TTL_MS = 2 * 60 * 1000; // 2 minutes
const MAX_PENDING_STATES = 1000;
const MAX_PENDING_HANDOFFS = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 5000;

export const NATIVE_OAUTH_SCHEME = 'apkinspector';
export const NATIVE_OAUTH_DEEP_LINK_BASE = `${NATIVE_OAUTH_SCHEME}://oauth/callback`;

export interface GitHubSessionUser {
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

type PendingStateEntry =
  | {
      mode: 'web';
      nonceHash: string;
      expiresAt: number;
    }
  | {
      mode: 'android';
      codeChallenge: string;
      expiresAt: number;
    };

export type ConsumedOAuthState =
  | { mode: 'web' }
  | { mode: 'android'; codeChallenge: string };

interface PendingHandoffEntry {
  sessionId: string;
  codeChallenge: string;
  expiresAt: number;
}

interface SessionEntry {
  accessToken: string;
  user: GitHubSessionUser;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __reaOauthPendingStates?: Map<string, PendingStateEntry>;
  __reaOauthPendingHandoffs?: Map<string, PendingHandoffEntry>;
  __reaOauthSessions?: Map<string, SessionEntry>;
};

const pendingStates = (globalStore.__reaOauthPendingStates ??= new Map());
const pendingHandoffs = (globalStore.__reaOauthPendingHandoffs ??= new Map());
const sessions = (globalStore.__reaOauthSessions ??= new Map());

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';

const HEX64_RE = /^[a-f0-9]{64}$/;
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

function normalizeOriginUrl(raw: string | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getAppUrl(): string {
  return (
    normalizeOriginUrl(process.env['APP_URL']) ||
    normalizeOriginUrl(process.env['RENDER_EXTERNAL_URL']) ||
    'http://localhost:3000'
  );
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  allowedOrigins?: Set<string>,
): boolean {
  if (!originHeader) return false;
  if (originHeader === getExpectedOrigin()) return true;
  return Boolean(allowedOrigins && allowedOrigins.has(originHeader));
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function sha256Base64Url(value: string): string {
  return crypto
    .createHash('sha256')
    .update(value, 'utf8')
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function safeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function pruneAndCap<T extends { expiresAt: number }>(map: Map<string, T>, maxEntries: number): void {
  const now = Date.now();
  for (const [key, entry] of map.entries()) {
    if (entry.expiresAt <= now) map.delete(key);
  }
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
}

export function isValidPkceChallenge(value: unknown): value is string {
  return typeof value === 'string' && PKCE_CHALLENGE_RE.test(value);
}

export function isValidPkceVerifier(value: unknown): value is string {
  return typeof value === 'string' && PKCE_VERIFIER_RE.test(value);
}

export function isValidHex64Token(value: unknown): value is string {
  return typeof value === 'string' && HEX64_RE.test(value);
}

export function createOAuthState(): { state: string; nonce: string } {
  pruneAndCap(pendingStates, MAX_PENDING_STATES);
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    mode: 'web',
    nonceHash: sha256Hex(nonce),
    expiresAt: Date.now() + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function createAndroidOAuthState(codeChallenge: string): { state: string } {
  if (!isValidPkceChallenge(codeChallenge)) {
    throw new Error('Invalid PKCE code_challenge.');
  }
  pruneAndCap(pendingStates, MAX_PENDING_STATES);
  const state = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    mode: 'android',
    codeChallenge,
    expiresAt: Date.now() + STATE_TTL_MS,
  });
  return { state };
}

export function consumeOAuthStateRecord(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): ConsumedOAuthState | null {
  if (!incomingState) return null;
  const entry = pendingStates.get(incomingState);
  if (!entry) return null;
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return null;

  if (entry.mode === 'android') {
    return { mode: 'android', codeChallenge: entry.codeChallenge };
  }

  if (!cookieNonce) return null;
  return safeEqualUtf8(entry.nonceHash, sha256Hex(cookieNonce))
    ? { mode: 'web' }
    : null;
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): boolean {
  const record = consumeOAuthStateRecord(incomingState, cookieNonce);
  return record !== null && record.mode === 'web';
}

export function createNativeOAuthHandoff(sessionId: string, codeChallenge: string): string {
  pruneAndCap(pendingHandoffs, MAX_PENDING_HANDOFFS);
  const handoff = crypto.randomBytes(32).toString('hex');
  pendingHandoffs.set(handoff, {
    sessionId,
    codeChallenge,
    expiresAt: Date.now() + HANDOFF_TTL_MS,
  });
  return handoff;
}

export function consumeNativeOAuthHandoff(
  handoff: string | undefined,
  codeVerifier: string | undefined,
): string | null {
  if (!isValidHex64Token(handoff) || !isValidPkceVerifier(codeVerifier)) return null;
  const entry = pendingHandoffs.get(handoff);
  if (!entry) return null;
  pendingHandoffs.delete(handoff); // Single-use
  if (entry.expiresAt <= Date.now()) return null;

  const computedChallenge = sha256Base64Url(codeVerifier);
  return safeEqualUtf8(entry.codeChallenge, computedChallenge) ? entry.sessionId : null;
}

export function saveGitHubSession(
  sessionId: string,
  accessToken: string,
  user: GitHubSessionUser,
): void {
  pruneAndCap(sessions, MAX_SESSIONS);
  const expiresAt = Date.now() + SESSION_TTL_MS;
  sessions.set(sessionId, { accessToken, user, expiresAt });
  void upsertOAuthSessionDb({ sessionId, accessToken, user, expiresAt }).catch((err) => {
    console.warn(
      'OAuth session persist warning:',
      err instanceof Error ? err.message : 'Database write failed',
    );
  });
}

export function getGitHubSession(sessionId: string | undefined): SessionEntry | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    void deleteOAuthSessionDb(sessionId).catch(() => undefined);
    return null;
  }
  return entry;
}

export function deleteGitHubSession(sessionId: string | undefined): void {
  if (!sessionId) return;
  sessions.delete(sessionId);
  void deleteOAuthSessionDb(sessionId).catch((err) => {
    console.warn(
      'OAuth session delete warning:',
      err instanceof Error ? err.message : 'Database delete failed',
    );
  });
}

export async function hydrateOAuthSessionsFromDb(): Promise<{ loaded: number; skipped: number }> {
  const { records, skipped } = await loadActiveOAuthSessionsDb();
  const now = Date.now();
  let loaded = 0;
  for (const rec of records) {
    if (rec.expiresAt <= now) continue;
    sessions.set(rec.sessionId, {
      accessToken: rec.accessToken,
      user: rec.user,
      expiresAt: rec.expiresAt,
    });
    loaded += 1;
  }
  pruneAndCap(sessions, MAX_SESSIONS);
  return { loaded, skipped };
}

export function listActiveGitHubSessions(): Array<{
  sessionId: string;
  user: GitHubSessionUser;
  expiresAt: number;
}> {
  const now = Date.now();
  const active: Array<{ sessionId: string; user: GitHubSessionUser; expiresAt: number }> = [];
  for (const [sessionId, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) {
      sessions.delete(sessionId);
      continue;
    }
    active.push({ sessionId, user: entry.user, expiresAt: entry.expiresAt });
  }
  return active;
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'GitHub connected successfully. This window will close automatically.'
    : 'GitHub sign-in failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>GitHub OAuth Callback</title></head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}

export function renderNativeOAuthCallbackHtml(
  success: boolean,
  handoffOrError?: string,
): string {
  const validHandoff = success && isValidHex64Token(handoffOrError) ? handoffOrError : null;
  const deepLink = validHandoff
    ? `${NATIVE_OAUTH_DEEP_LINK_BASE}?handoff=${validHandoff}`
    : `${NATIVE_OAUTH_DEEP_LINK_BASE}?error=auth_failed`;
  const safeDeepLinkJson = JSON.stringify(deepLink).replace(/</g, '\\u003c');
  const safeDeepLinkAttr = escapeHtmlText(deepLink);
  const heading = validHandoff ? 'GitHub Connected' : 'GitHub Sign-In Failed';
  const description = validHandoff
    ? 'Returning you to APK Inspector Studio… If the app does not open automatically, tap the button below.'
    : escapeHtmlText(handoffOrError || 'Authentication failed. Return to APK Inspector Studio and try again.');

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${heading}</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #0f111a; color: #f1f5f9; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; box-sizing: border-box; text-align: center; }
      .card { max-width: 360px; width: 100%; background: #1a1e2e; border: 1px solid #2e344e; border-radius: 16px; padding: 24px; }
      h1 { font-size: 18px; margin: 0 0 8px; }
      p { font-size: 14px; line-height: 1.5; color: #94a3b8; margin: 0 0 20px; }
      a.btn { display: inline-block; background: #7c5cff; color: #fff; text-decoration: none; font-weight: 600; font-size: 14px; padding: 12px 20px; border-radius: 10px; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${heading}</h1>
      <p>${description}</p>
      <a class="btn" href="${safeDeepLinkAttr}">Open APK Inspector Studio</a>
    </div>
    <script>
      (function () {
        var target = ${safeDeepLinkJson};
        window.location.replace(target);
      })();
    </script>
  </body>
</html>`;
}

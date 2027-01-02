import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  REA_AGENT_TOOL_DECLARATIONS,
  REA_AI_MODEL,
  REA_AI_SYSTEM_INSTRUCTION,
  isValidThinkingLevel,
  redactPotentialSecrets,
  type ReaAiThinkingLevel,
} from './src/features/ai/reaAgentTools.ts';
import { sanitizeReplayStepsForThoughtSignatures } from './src/features/ai/reaAgentMemory.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeNativeOAuthHandoff,
  consumeOAuthStateRecord,
  createAndroidOAuthState,
  createNativeOAuthHandoff,
  createOAuthState,
  deleteGitHubSession,
  getGitHubSession,
  getRedirectUri,
  hydrateOAuthSessionsFromDb,
  isAllowedRequestOrigin,
  isValidHex64Token,
  isValidPkceChallenge,
  listActiveGitHubSessions,
  renderNativeOAuthCallbackHtml,
  renderOAuthCallbackHtml,
  saveGitHubSession,
} from './server/oauthHelpers.ts';
import {
  createGitHubRepo,
  fetchGitHubUser,
  isValidGithubBranch,
  isValidGithubOwner,
  isValidGithubRepo,
  listGitHubRepos,
  pushChunkToGitHub,
  sanitizeGithubFilePath,
  type GitHubPushFile,
} from './server/githubService.ts';
import {
  CodespacesApiError,
  getCodespace,
  isValidCodespaceName,
  isValidRepoFullName,
  listCodespaces,
  startCodespace,
  stopCodespace,
} from './server/codespacesClient.ts';
import {
  CodespaceWorkerError,
  deleteCodespaceArtifact,
  abortCodespaceUpload,
  finalizeCodespaceUpload,
  getCodespaceArtifactMeta,
  initCodespaceUpload,
  isValidTransferId,
  isValidWorkerStage,
  openCodespaceArtifactDownload,
  probeCodespaceWorkerHealth,
  runCodespaceWorkerStage,
  uploadCodespaceChunk,
} from './server/codespaceWorkerClient.ts';
import {
  MIN_TENANT_SECRET_LENGTH,
  deriveSafeTenantId,
  signTenantAssertion,
} from './server/rebuild/tenantAssertion.ts';
import {
  GIT_PROVIDERS,
  buildWorkspaceChangesetPreview,
  cloneRepository,
  createTaskBranchFromWorkspace,
  deleteGitProviderToken,
  getGitProviderSession,
  getWorkspaceFromSession,
  hydrateGitProviderSessionsFromDb,
  isValidGitBranch,
  isValidGitOwnerPath,
  isValidGitProvider,
  isValidGitRepo,
  listActiveGitProviderSessions,
  listProviderRepos,
  listWorkspacesInSession,
  makeRepoKey,
  parseGitRepoUrl,
  pullRepository,
  pushBulkChunkToProvider,
  pushWorkspaceChanges,
  redactGitError,
  removeWorkspaceFromSession,
  rollbackWorkspaceChanges,
  sanitizeGitFilePath,
  saveGitProviderToken,
  saveWorkspaceToSession,
  summarizeWorkspace,
  verifyGitProviderToken,
  type GitProvider,
  type GitProviderUser,
} from './server/gitService.ts';
import {
  DurableJobWorker,
  MultiAgentOrchestrator,
  buildMultiAgentHealthPayload,
  createMultiAgentRouter,
  createSharedApkRebuildService,
  type ResolvedCallerIdentity,
} from './server/multiAgent/index.ts';
import { createRebuildDispatcher } from './server/multiAgent/rebuildDispatcher.ts';
import { createMultiAgentServerToolExecutor } from './server/multiAgent/serverToolExecutor.ts';
import { createSharedRebuildRepository } from './server/multiAgent/rebuildRepository.ts';
import { computeRebuildObservabilitySnapshot } from './server/multiAgent/rebuildObservability.ts';
import {
  extractCombinedOutputText,
  relayGeminiInteractionStream,
} from './server/aiStreamHelpers.ts';
import { isSqlConfigured } from './src/db/index.ts';
import {
  checkDatabaseReadiness,
  isDurableStoreRequired,
  runDatabaseMigrations,
  shouldRunAutoMigrations,
} from './src/db/migrations.ts';
import { getOrCreateUser } from './src/db/users.ts';
import { verifyFirebaseBearerToken } from './src/middleware/auth.ts';
import { isPersistentEncryptionKeyConfigured } from './server/sessionCrypto.ts';
import { pruneExpiredSessionsDb } from './server/sessionPersistence.ts';

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_OAUTH_SCOPE = 'repo read:user codespace';
const MAX_PUSH_FILES_PER_CHUNK = 150;
const MAX_PUSH_FILE_BYTES = 1_500_000;
const MAX_PUSH_CHUNK_BYTES = 3_000_000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const MAX_INPUT_STEPS = 80;
const MAX_CONTEXT_CHARS = 4000;
const DEPRECATED_GEMINI_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'lyria-realtime-exp',
]);

function resolveConfiguredModelName(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (DEPRECATED_GEMINI_MODELS.has(trimmed.toLowerCase())) return null;
  return trimmed;
}

function resolveAiModels(env: NodeJS.ProcessEnv = process.env): {
  primaryModel: string;
  fallbackModel: string | null;
} {
  const primaryModel = resolveConfiguredModelName(env['REA_AI_MODEL']) ?? REA_AI_MODEL;
  const candidateFallback = resolveConfiguredModelName(env['REA_AI_FALLBACK_MODEL']);
  const fallbackModel =
    candidateFallback && candidateFallback !== primaryModel ? candidateFallback : null;
  return { primaryModel, fallbackModel };
}

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const set = new Set<string>();
  if (!raw) return set;
  for (const part of raw.split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'capacitor:') {
        set.add(parsed.origin === 'null' ? `${parsed.protocol}//${parsed.host}` : parsed.origin);
      }
    } catch {
      // Ignore malformed origin entries
    }
  }
  return set;
}

function parseRetryAfterSeconds(message: string): number {
  const retryMatch = /retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*s/i.exec(message);
  if (retryMatch) {
    const secs = Math.ceil(Number(retryMatch[1]));
    if (Number.isFinite(secs) && secs >= 1) return Math.min(secs, 120);
  }
  return 30;
}

function classifyGeminiError(
  err: unknown,
  activeModel: string = resolveAiModels().primaryModel,
): {
  status: number;
  code: string;
  message: string;
  retryAfterSeconds?: number;
} {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const safeMsg = redactPotentialSecrets(raw);
  const statusMatch = /\b(400|401|403|404|429|500|502|503|504)\b/.exec(safeMsg);
  const numericStatus =
    typeof err === 'object' && err !== null && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : statusMatch
        ? Number(statusMatch[1])
        : 500;

  if (numericStatus === 403 || /PERMISSION_DENIED/i.test(safeMsg)) {
    return {
      status: 403,
      code: 'PERMISSION_DENIED',
      message: 'Gemini API access was denied. Check GEMINI_API_KEY in your server environment (AI Studio Settings > Secrets or Render Environment Variables).',
    };
  }
  if (numericStatus === 400 && /API_KEY_INVALID|invalid api key/i.test(safeMsg)) {
    return {
      status: 400,
      code: 'API_KEY_INVALID',
      message: 'The configured GEMINI_API_KEY appears invalid. Verify it in your server environment (AI Studio Settings > Secrets or Render Environment Variables).',
    };
  }
  if (numericStatus === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(safeMsg)) {
    const retryAfterSeconds = parseRetryAfterSeconds(safeMsg);
    return {
      status: 429,
      code: 'RESOURCE_EXHAUSTED',
      retryAfterSeconds,
      message: `Gemini API rate or quota limit reached. Progress is saved — wait ~${retryAfterSeconds}s and tap Continue to resume from the exact step.`,
    };
  }
  if (numericStatus === 404 || /NOT_FOUND/i.test(safeMsg)) {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      message: `Model "${activeModel}" was not found by the Gemini API endpoint.`,
    };
  }
  if (numericStatus === 504 || /timed out|timeout/i.test(safeMsg)) {
    return {
      status: 504,
      code: 'TIMEOUT',
      message: 'The AI model request timed out before replying. Try a simpler prompt or lower reasoning level (e.g. Low or Medium).',
    };
  }
  return {
    status: numericStatus >= 400 && numericStatus < 600 ? numericStatus : 500,
    code: 'GEMINI_UPSTREAM_ERROR',
    message: safeMsg.slice(0, 420) || 'Gemini API request failed.',
  };
}

function isRetryableError(err: unknown): boolean {
  const info = classifyGeminiError(err);
  return info.status === 502 || info.status === 503 || info.status === 504;
}

function shouldTryFallbackModel(err: unknown): boolean {
  const info = classifyGeminiError(err);
  return info.status === 404 || info.status === 429 || info.status === 502 || info.status === 503;
}

const GEMINI_CALL_TIMEOUT_MS = 55_000;

async function runInteractionWithTimeout(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI['interactions']['create']>[0],
  timeoutMs: number = GEMINI_CALL_TIMEOUT_MS,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ai.interactions.create(params),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error(
            `Gemini upstream timed out after ${Math.round(timeoutMs / 1000)}s.`,
          );
          (timeoutErr as { status?: number }).status = 504;
          reject(timeoutErr);
        }, Math.max(250, timeoutMs));
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runInteractionWithRetry(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI['interactions']['create']>[0],
  fallbackModel?: string | null,
  totalBudgetMs: number = GEMINI_CALL_TIMEOUT_MS,
): Promise<{
  interaction: Awaited<ReturnType<GoogleGenAI['interactions']['create']>>;
  modelUsed: string;
  usedFallbackModel: boolean;
}> {
  const deadline = Date.now() + totalBudgetMs;
  const primaryModel =
    typeof (params as { model?: unknown }).model === 'string'
      ? (params as { model: string }).model
      : resolveAiModels().primaryModel;
  const distinctFallback =
    fallbackModel && fallbackModel !== primaryModel ? fallbackModel : null;

  let activeModel = primaryModel;
  let usedFallbackModel = false;
  let lastErr: unknown;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs < 500) {
      const timeoutErr = new Error(
        `Gemini upstream timed out after ${Math.round(totalBudgetMs / 1000)}s.`,
      );
      (timeoutErr as { status?: number }).status = 504;
      throw lastErr ?? timeoutErr;
    }
    try {
      const interaction = await runInteractionWithTimeout(
        ai,
        { ...params, model: activeModel } as Parameters<GoogleGenAI['interactions']['create']>[0],
        remainingMs,
      );
      return { interaction, modelUsed: activeModel, usedFallbackModel };
    } catch (err) {
      lastErr = err;
      const isTimeout = /timed out/i.test(err instanceof Error ? err.message : '');
      const canFallback =
        attempt === 0 && !usedFallbackModel && Boolean(distinctFallback) && shouldTryFallbackModel(err);
      const canRetrySame = attempt === 0 && !isTimeout && isRetryableError(err);
      if (canFallback && distinctFallback) {
        activeModel = distinctFallback;
        usedFallbackModel = true;
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      if (canRetrySame && deadline - Date.now() > 2_000) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  const defaultJsonParser = express.json({ limit: '4mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/git/bulk-push') return next();
    return defaultJsonParser(req, res, next);
  });
  app.use(cookieParser());

  const baseCookieOptions = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    partitioned: true,
    path: '/',
  };

  const stateCookieOptions = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    partitioned: true,
    path: '/auth/callback',
  };

  const allowedOrigins = parseAllowedOrigins(process.env['REA_ALLOWED_ORIGINS']);
  const rawRateLimit = Number(process.env.REA_AI_RATE_LIMIT_PER_MIN || 30);
  const rateLimitPerMin =
    Number.isFinite(rawRateLimit) && rawRateLimit >= 1 && rawRateLimit <= 600
      ? Math.floor(rawRateLimit)
      : 30;
  const rateBuckets = new Map<string, number[]>();

  function enforceAiRateLimit(req: express.Request, res: express.Response): boolean {
    const now = Date.now();
    const clientIp = req.ip || 'unknown';
    const windowStart = now - 60_000;
    const recent = (rateBuckets.get(clientIp) ?? []).filter((ts) => ts > windowStart);
    if (recent.length >= rateLimitPerMin) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        retryAfterSeconds: 60,
        message: 'Too many AI requests. Progress is saved — wait ~60s and tap Continue to resume.',
      });
      return false;
    }
    recent.push(now);
    rateBuckets.set(clientIp, recent);
    if (rateBuckets.size > 2000) {
      for (const [ip, timestamps] of rateBuckets.entries()) {
        if (timestamps.every((ts) => ts <= windowStart)) {
          rateBuckets.delete(ip);
        }
      }
      while (rateBuckets.size > 5000) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey === undefined) break;
        rateBuckets.delete(oldestKey);
      }
    }
    return true;
  }

  function hashSessionId(sid: string): string {
    return crypto.createHash('sha256').update(sid).digest('hex').slice(0, 24);
  }

  const sessionIdByOwner = new Map<string, string>();
  function rememberOwnerSession(ownerId: string, sid: string): void {
    if (!ownerId || !sid) return;
    if (sessionIdByOwner.size >= 2000 && !sessionIdByOwner.has(ownerId)) {
      const oldest = sessionIdByOwner.keys().next().value;
      if (oldest) sessionIdByOwner.delete(oldest);
    }
    sessionIdByOwner.set(ownerId, sid);
  }
  function forgetOwnerSessionIfMatches(ownerId: string, sid: string): void {
    if (!ownerId || !sid) return;
    if (sessionIdByOwner.get(ownerId) === sid) {
      sessionIdByOwner.delete(ownerId);
    }
  }

  function isSameOriginHeader(req: express.Request, origin: string): boolean {
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0].trim();
    try {
      const parsedOrigin = new URL(origin);
      return Boolean(
        host &&
        parsedOrigin.protocol === `${proto}:` &&
        parsedOrigin.host === String(host).split(',')[0].trim(),
      );
    } catch {
      return false;
    }
  }

  function isTrustedMutationOrigin(req: express.Request): boolean {
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || origin.length === 0) return false;
    return isAllowedRequestOrigin(origin, allowedOrigins) || isSameOriginHeader(req, origin);
  }

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0) {
      const isSameOrigin = isSameOriginHeader(req, origin);

      if (isSameOrigin || isAllowedRequestOrigin(origin, allowedOrigins)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-Requested-With, X-Chunk-Sha256, Range',
        );
        res.setHeader(
          'Access-Control-Expose-Headers',
          'X-Artifact-Sha256, Content-Range, Accept-Ranges, Content-Length, Content-Disposition',
        );
        res.setHeader('Access-Control-Max-Age', '600');
      } else {
        res.status(403).json({
          ok: false,
          code: 'ORIGIN_NOT_ALLOWED',
          message: 'Cross-origin request blocked. Add this origin to REA_ALLOWED_ORIGINS on the server.',
        });
        return;
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  let startupSchemaVersion: string | null = null;
  if (isSqlConfigured()) {
    if (shouldRunAutoMigrations()) {
      try {
        const migResult = await runDatabaseMigrations();
        startupSchemaVersion = migResult.currentVersion;
        if (migResult.applied.length > 0) {
          console.log(
            `Database migrations applied: ${migResult.applied.join(', ')} (version=${startupSchemaVersion})`,
          );
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : 'Unknown migration error';
        if (isDurableStoreRequired()) {
          throw new Error(`Startup aborted: database migration failed (${detail}).`);
        }
        console.error('Database migration warning (non-production):', detail);
      }
    } else {
      const readiness = await checkDatabaseReadiness();
      startupSchemaVersion = readiness.schemaVersion;
      if (!readiness.ok && isDurableStoreRequired()) {
        throw new Error(`Startup aborted: ${readiness.message}`);
      }
    }

    if (!isPersistentEncryptionKeyConfigured() && process.env['NODE_ENV'] === 'production') {
      console.warn(
        'Session encryption notice: REA_SESSION_ENCRYPTION_KEY is not set; using an ephemeral per-process key so OAuth/Git tokens will not persist across restarts.',
      );
    }
    try {
      await pruneExpiredSessionsDb();
      const [oauthHydrated, gitHydrated] = await Promise.all([
        hydrateOAuthSessionsFromDb(),
        hydrateGitProviderSessionsFromDb(),
      ]);
      // Rebuild durable owner -> session bindings from hydrated PostgreSQL sessions
      // so Team AI retains Git/GitHub proxy access immediately after restarts.
      const activeOAuth = listActiveGitHubSessions().sort((a, b) => a.expiresAt - b.expiresAt);
      for (const s of activeOAuth) {
        rememberOwnerSession(`gh:${s.user.login}`, s.sessionId);
        rememberOwnerSession(`sess:${hashSessionId(s.sessionId)}`, s.sessionId);
      }
      const activeGit = listActiveGitProviderSessions().sort((a, b) => a.expiresAt - b.expiresAt);
      for (const s of activeGit) {
        rememberOwnerSession(`sess:${hashSessionId(s.sessionId)}`, s.sessionId);
      }
      if (
        oauthHydrated.loaded > 0 ||
        gitHydrated.loaded > 0 ||
        oauthHydrated.skipped > 0 ||
        gitHydrated.skipped > 0
      ) {
        console.log(
          `Hydrated sessions from PostgreSQL: oauth=${oauthHydrated.loaded} (skipped=${oauthHydrated.skipped}), git=${gitHydrated.loaded} (skipped=${gitHydrated.skipped}), owners=${sessionIdByOwner.size}`,
        );
      }
    } catch (err) {
      console.warn(
        'Session hydration warning:',
        err instanceof Error ? err.message : 'Unknown hydration error',
      );
    }
  } else if (isDurableStoreRequired()) {
    // createMultiAgentStore() below will fail closed with missing SQL_* variable names
  }

  let sharedApkRebuildServiceRef: ReturnType<typeof createSharedApkRebuildService> | null = null;
  const multiAgentServerToolExecutor = createMultiAgentServerToolExecutor({
    resolveSessionIdForOwner: (ownerId) => sessionIdByOwner.get(ownerId),
    getGitHubOAuthToken: (sid) => (sid ? getGitHubSession(sid)?.accessToken ?? null : null),
    getSharedRebuildService: () => sharedApkRebuildServiceRef,
    env: process.env,
  });
  const multiAgentOrchestrator = new MultiAgentOrchestrator({
    serverToolExecutor: multiAgentServerToolExecutor,
  });
  const multiAgentWorker = new DurableJobWorker(multiAgentOrchestrator);
  void multiAgentOrchestrator.toolBroker
    .recoverPendingState()
    .then(() => multiAgentOrchestrator.hydrateWorkforceState())
    .then(() => multiAgentWorker.start())
    .catch((err) => {
      console.warn(
        'Multi-agent pending state recovery warning:',
        err instanceof Error ? err.message : 'Unknown recovery error',
      );
      void multiAgentWorker.start();
    });

  function resolveMultiAgentCaller(req: express.Request): ResolvedCallerIdentity | null {
    if (req.firebaseUser) {
      return {
        ownerId: `fb:${req.firebaseUser.uid}`,
        userId: `human:fb:${req.firebaseUser.uid}`,
        authSource: 'session_bearer',
      };
    }

    const authHeader = req.headers.authorization;
    const bearerSid =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : undefined;
    if (bearerSid && isValidHex64Token(bearerSid)) {
      const gh = getGitHubSession(bearerSid);
      if (gh) {
        const ownerId = `gh:${gh.user.login}`;
        rememberOwnerSession(ownerId, bearerSid);
        return {
          ownerId,
          userId: `human:gh:${gh.user.login}`,
          authSource: 'github_oauth',
        };
      }
      const hashed = hashSessionId(bearerSid);
      const ownerId = `sess:${hashed}`;
      rememberOwnerSession(ownerId, bearerSid);
      return {
        ownerId,
        userId: `human:sess:${hashed.slice(0, 12)}`,
        authSource: 'session_bearer',
      };
    }

    const cookieSid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (typeof cookieSid === 'string' && isValidHex64Token(cookieSid)) {
      const gh = getGitHubSession(cookieSid);
      if (gh) {
        const ownerId = `gh:${gh.user.login}`;
        rememberOwnerSession(ownerId, cookieSid);
        return {
          ownerId,
          userId: `human:gh:${gh.user.login}`,
          authSource: 'github_oauth',
        };
      }
      const hashed = hashSessionId(cookieSid);
      const ownerId = `sess:${hashed}`;
      rememberOwnerSession(ownerId, cookieSid);
      return {
        ownerId,
        userId: `human:sess:${hashed.slice(0, 12)}`,
        authSource: 'session_cookie',
      };
    }
    return null;
  }

  function issueMultiAgentSession(
    _req: express.Request,
    res: express.Response,
    opts: { isNative: boolean },
  ): { identity: ResolvedCallerIdentity; sessionToken?: string } {
    const sid = crypto.randomBytes(32).toString('hex');
    const hashed = hashSessionId(sid);
    res.cookie(SESSION_COOKIE_NAME, sid, {
      ...baseCookieOptions,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    const ownerId = `sess:${hashed}`;
    rememberOwnerSession(ownerId, sid);
    return {
      identity: {
        ownerId,
        userId: `human:sess:${hashed.slice(0, 12)}`,
        authSource: opts.isNative ? 'session_bearer' : 'session_cookie',
      },
      // Always provide the in-memory session token so embedded iframes / mobile browsers
      // that partition or drop third-party cookies can keep polling cleanly via Bearer header.
      sessionToken: sid,
    };
  }

  // Attach verified Firebase Auth user for persistent cross-session ownership
  // across Team AI, Codespaces worker proxy, and shared rebuild jobs while
  // preserving 64-hex session cookies and GitHub OAuth tokens.
  const attachFirebaseUser: express.RequestHandler = async (req, _res, next) => {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      if (token && !isValidHex64Token(token)) {
        const verified = await verifyFirebaseBearerToken(authHeader);
        if (verified) {
          req.user = verified.decoded;
          req.firebaseUser = verified;
          if (isSqlConfigured()) {
            try {
              await getOrCreateUser(verified.uid, verified.email);
            } catch (err) {
              console.error(
                'User sync skipped:',
                err instanceof Error ? err.message : 'Unknown error',
              );
            }
          }
        }
      }
    }
    next();
  };
  app.use('/api/ai', attachFirebaseUser);
  app.use('/api/github/codespaces', attachFirebaseUser);
  app.use('/api/rebuild-jobs', attachFirebaseUser);

  app.get('/api/ai/ready', async (_req, res) => {
    const report = await checkDatabaseReadiness();
    res.status(report.ok ? 200 : 503).json({
      ...report,
      ...(report.schemaVersion === null && startupSchemaVersion
        ? { schemaVersion: startupSchemaVersion }
        : {}),
    });
  });

  app.get('/api/ai/health', (req, res) => {
    const { primaryModel, fallbackModel } = resolveAiModels();
    const multiAgent = buildMultiAgentHealthPayload(multiAgentOrchestrator, process.env);
    const configured = Boolean(process.env.GEMINI_API_KEY?.trim()) || multiAgent.anyAvailable;
    const hasSession = resolveMultiAgentCaller(req) !== null;
    res.json({
      ok: true,
      configured,
      model: primaryModel,
      ...(fallbackModel ? { fallbackModel } : {}),
      toolCount: REA_AGENT_TOOL_DECLARATIONS.length,
      multiAgent: {
        ...multiAgent,
        hasSession,
        ...(startupSchemaVersion ? { schemaVersion: startupSchemaVersion } : {}),
      },
    });
  });

  app.use(
    '/api/ai',
    createMultiAgentRouter({
      orchestrator: multiAgentOrchestrator,
      worker: multiAgentWorker,
      resolveCaller: resolveMultiAgentCaller,
      issueSession: issueMultiAgentSession,
      isTrustedOrigin: isTrustedMutationOrigin,
      rateLimitPerMin,
      env: process.env,
    }),
  );

  app.post('/api/ai/step', async (req, res) => {
    if (!enforceAiRateLimit(req, res)) return;

    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        ok: false,
        code: 'AI_NOT_CONFIGURED',
        message: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in AI Studio Settings > Secrets or Render Environment Variables.',
      });
      return;
    }

    const body = (req.body ?? {}) as {
      input?: unknown;
      thinkingLevel?: unknown;
      activeProjectContext?: unknown;
    };

    const rawInput = body.input;
    const validStringInput = typeof rawInput === 'string' && rawInput.trim().length > 0;
    const validArrayInput =
      Array.isArray(rawInput) && rawInput.length > 0 && rawInput.length <= MAX_INPUT_STEPS;

    if (!validStringInput && !validArrayInput) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INPUT',
        message: 'Request must include a non-empty input string or bounded step array.',
      });
      return;
    }

    const thinkingLevel: ReaAiThinkingLevel = isValidThinkingLevel(body.thinkingLevel)
      ? body.thinkingLevel
      : 'medium';

    const contextText =
      typeof body.activeProjectContext === 'string' && body.activeProjectContext.trim().length > 0
        ? redactPotentialSecrets(body.activeProjectContext.trim()).slice(0, MAX_CONTEXT_CHARS)
        : '';

    const systemInstruction = contextText
      ? `${REA_AI_SYSTEM_INSTRUCTION}\n\nActive workstation context:\n${contextText}`
      : REA_AI_SYSTEM_INSTRUCTION;

    const sanitizedInput = Array.isArray(rawInput)
      ? sanitizeReplayStepsForThoughtSignatures(rawInput)
      : rawInput;

    const { primaryModel, fallbackModel } = resolveAiModels();
    try {
      const { interaction, modelUsed, usedFallbackModel } = await runInteractionWithRetry(
        ai,
        {
          model: primaryModel,
          input: sanitizedInput as Parameters<GoogleGenAI['interactions']['create']>[0]['input'],
          system_instruction: systemInstruction,
          tools: REA_AGENT_TOOL_DECLARATIONS as Parameters<
            GoogleGenAI['interactions']['create']
          >[0]['tools'],
          generation_config: {
            thinking_level: thinkingLevel,
          },
          store: false,
        },
        fallbackModel,
        GEMINI_CALL_TIMEOUT_MS,
      );

      const completed = interaction as {
        id?: string;
        status?: string;
        steps?: unknown[];
        output_text?: string;
      };
      const steps = Array.isArray(completed.steps)
        ? completed.steps.filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        : [];
      const outputText = extractCombinedOutputText(steps, completed.output_text);

      res.json({
        ok: true,
        id: completed.id,
        status: completed.status,
        model: modelUsed,
        ...(usedFallbackModel ? { usedFallbackModel: true } : {}),
        steps,
        output_text: outputText,
      });
    } catch (err) {
      const info = classifyGeminiError(err, primaryModel);
      if (info.status === 429 && info.retryAfterSeconds) {
        res.setHeader('Retry-After', String(info.retryAfterSeconds));
      }
      res.status(info.status).json({
        ok: false,
        code: info.code,
        retryAfterSeconds: info.retryAfterSeconds,
        message: info.message,
      });
    }
  });

  // Real Gemini SSE streaming endpoint for progressive AI step delivery.
  // Existing clients continue using POST /api/ai/step unchanged.
  app.post('/api/ai/step/stream', async (req, res) => {
    if (!enforceAiRateLimit(req, res)) return;

    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        ok: false,
        code: 'AI_NOT_CONFIGURED',
        message: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in AI Studio Settings > Secrets or Render Environment Variables.',
      });
      return;
    }

    const body = (req.body ?? {}) as {
      input?: unknown;
      thinkingLevel?: unknown;
      activeProjectContext?: unknown;
    };

    const rawInput = body.input;
    const validStringInput = typeof rawInput === 'string' && rawInput.trim().length > 0;
    const validArrayInput =
      Array.isArray(rawInput) && rawInput.length > 0 && rawInput.length <= MAX_INPUT_STEPS;

    if (!validStringInput && !validArrayInput) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INPUT',
        message: 'Request must include a non-empty input string or bounded step array.',
      });
      return;
    }

    const thinkingLevel: ReaAiThinkingLevel = isValidThinkingLevel(body.thinkingLevel)
      ? body.thinkingLevel
      : 'medium';

    const contextText =
      typeof body.activeProjectContext === 'string' && body.activeProjectContext.trim().length > 0
        ? redactPotentialSecrets(body.activeProjectContext.trim()).slice(0, MAX_CONTEXT_CHARS)
        : '';

    const systemInstruction = contextText
      ? `${REA_AI_SYSTEM_INSTRUCTION}\n\nActive workstation context:\n${contextText}`
      : REA_AI_SYSTEM_INSTRUCTION;

    const sanitizedInput = Array.isArray(rawInput)
      ? sanitizeReplayStepsForThoughtSignatures(rawInput)
      : rawInput;

    let clientClosed = false;
    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      if (clientClosed || res.writableEnded) return;
      const payload = typeof data === 'string' ? data : JSON.stringify(data);
      const lines = payload.split(/\r?\n/).map((line) => `data: ${line}`);
      res.write(`event: ${event}\n${lines.join('\n')}\n\n`);
    };

    const { primaryModel, fallbackModel } = resolveAiModels();
    const streamDeadline = Date.now() + GEMINI_CALL_TIMEOUT_MS;
    let activeStreamModel = primaryModel;
    let emittedAnyDelta = false;

    const trackedWriteEvent = (event: string, data: unknown) => {
      if (event === 'delta') emittedAnyDelta = true;
      writeEvent(event, data);
    };

    try {
      const openAndRelay = async (targetModel: string) => {
        const remainingMs = Math.max(250, streamDeadline - Date.now());
        const upstream = await ai.interactions.create(
          {
            model: targetModel,
            input: sanitizedInput as Parameters<GoogleGenAI['interactions']['create']>[0]['input'],
            system_instruction: systemInstruction,
            tools: REA_AGENT_TOOL_DECLARATIONS as Parameters<
              GoogleGenAI['interactions']['create']
            >[0]['tools'],
            generation_config: {
              thinking_level: thinkingLevel,
            },
            stream: true,
            store: false,
          },
          { signal: abortController.signal },
        );

        if (upstream && typeof (upstream as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
          return await relayGeminiInteractionStream(upstream as AsyncIterable<unknown>, {
            model: targetModel,
            emit: trackedWriteEvent,
            isClosed: () => clientClosed,
            signal: abortController.signal,
            timeoutMs: remainingMs,
          });
        }
        const completed = upstream as {
          id?: string;
          status?: string;
          steps?: unknown[];
          output_text?: string;
        };
        const steps = Array.isArray(completed.steps)
          ? completed.steps.filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
          : [];
        const outputText = extractCombinedOutputText(steps, completed.output_text);
        trackedWriteEvent('meta', { id: completed.id, status: completed.status, model: targetModel });
        if (outputText) {
          trackedWriteEvent('delta', { text: outputText });
        }
        return {
          id: completed.id,
          status: completed.status,
          model: targetModel,
          steps,
          output_text: outputText,
        };
      };

      let result;
      try {
        result = await openAndRelay(primaryModel);
      } catch (firstErr) {
        if (
          !clientClosed &&
          !emittedAnyDelta &&
          fallbackModel &&
          shouldTryFallbackModel(firstErr) &&
          streamDeadline - Date.now() > 2_000
        ) {
          activeStreamModel = fallbackModel;
          result = await openAndRelay(fallbackModel);
        } else {
          throw firstErr;
        }
      }

      if (!clientClosed) {
        writeEvent('done', {
          ok: true,
          id: result.id,
          status: result.status,
          model: result.model,
          ...(activeStreamModel !== primaryModel ? { usedFallbackModel: true } : {}),
          steps: result.steps,
          output_text: result.output_text,
        });
      }
    } catch (err) {
      if (clientClosed) return;
      const info = classifyGeminiError(err, activeStreamModel);
      writeEvent('error', {
        ok: false,
        status: info.status,
        code: info.code,
        retryAfterSeconds: info.retryAfterSeconds,
        message: info.message,
      });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  function extractSessionId(req: express.Request): string | undefined {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const candidate = authHeader.slice(7).trim();
      if (isValidHex64Token(candidate)) return candidate;
    }
    const cookieSid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    return typeof cookieSid === 'string' && cookieSid.length > 0 ? cookieSid : undefined;
  }

  // GitHub OAuth 2.0 routes (CLIENT_SECRET stays strictly server-side)
  app.get('/api/auth/url', (req, res) => {
    const clientId = process.env['GITHUB_CLIENT_ID']?.trim();
    const clientSecret = process.env['GITHUB_CLIENT_SECRET']?.trim();
    if (!clientId || !clientSecret) {
      res.status(503).json({
        ok: false,
        code: 'GITHUB_OAUTH_NOT_CONFIGURED',
        message: 'Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET on your backend server.',
      });
      return;
    }

    const platform = req.query['platform'];
    let state: string;
    if (platform === 'android') {
      const codeChallenge = req.query['code_challenge'];
      const codeChallengeMethod = req.query['code_challenge_method'];
      if (codeChallengeMethod !== 'S256' || !isValidPkceChallenge(codeChallenge)) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_PKCE_CHALLENGE',
          message: 'Android OAuth requires a valid S256 PKCE code_challenge.',
        });
        return;
      }
      state = createAndroidOAuthState(codeChallenge).state;
    } else {
      const created = createOAuthState();
      state = created.state;
      res.cookie(STATE_COOKIE_NAME, created.nonce, {
        ...stateCookieOptions,
        maxAge: 10 * 60 * 1000,
      });
    }

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri('/auth/callback'),
      response_type: 'code',
      scope: GITHUB_OAUTH_SCOPE,
      state,
    });
    res.json({ ok: true, url: `${GITHUB_AUTHORIZE_URL}?${params.toString()}` });
  });

  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, stateCookieOptions);

    const stateRecord = consumeOAuthStateRecord(state, stateNonce);
    if (error || !code || !stateRecord) {
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state.'));
      return;
    }

    const isAndroid = stateRecord.mode === 'android';

    try {
      const tokenResp = await fetch(GITHUB_TOKEN_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: process.env['GITHUB_CLIENT_ID'] || '',
          client_secret: process.env['GITHUB_CLIENT_SECRET'] || '',
          code,
          redirect_uri: getRedirectUri('/auth/callback'),
        }),
      });

      const tokenData = (await tokenResp.json()) as {
        access_token?: string;
        error?: string;
        error_description?: string;
      };
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
      }

      const user = await fetchGitHubUser(tokenData.access_token);
      const sessionId = crypto.randomBytes(32).toString('hex');
      saveGitHubSession(sessionId, tokenData.access_token, user);
      rememberOwnerSession(`gh:${user.login}`, sessionId);
      rememberOwnerSession(`sess:${hashSessionId(sessionId)}`, sessionId);

      if (isAndroid) {
        const handoff = createNativeOAuthHandoff(sessionId, stateRecord.codeChallenge);
        res.type('html').send(renderNativeOAuthCallbackHtml(true, handoff));
        return;
      }

      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...baseCookieOptions,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      const safeErr = redactPotentialSecrets(err instanceof Error ? err.message : 'Token exchange failed');
      console.error('GitHub OAuth callback error:', safeErr);
      // Avoid 502/503/504 because the reverse proxy replaces them with warmup.html.
      const html = isAndroid
        ? renderNativeOAuthCallbackHtml(false, 'GitHub token exchange failed.')
        : renderOAuthCallbackHtml(false, 'GitHub token exchange failed.');
      res.status(500).type('html').send(html);
    }
  });

  app.post('/api/auth/native/exchange', (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin, allowedOrigins)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as { handoff?: unknown; codeVerifier?: unknown };
    const handoff = typeof body.handoff === 'string' ? body.handoff : undefined;
    const codeVerifier = typeof body.codeVerifier === 'string' ? body.codeVerifier : undefined;
    const sessionId = consumeNativeOAuthHandoff(handoff, codeVerifier);
    if (!sessionId) {
      res.status(401).json({
        ok: false,
        code: 'INVALID_HANDOFF',
        message: 'Sign-in link expired or invalid. Tap Connect GitHub again.',
      });
      return;
    }
    const session = getGitHubSession(sessionId);
    if (!session) {
      res.status(401).json({
        ok: false,
        code: 'SESSION_EXPIRED',
        message: 'GitHub session expired. Tap Connect GitHub again.',
      });
      return;
    }
    res.json({ ok: true, sessionToken: sessionId, user: session.user });
  });

  app.get('/api/auth/status', (req, res) => {
    const configured = Boolean(
      process.env['GITHUB_CLIENT_ID']?.trim() && process.env['GITHUB_CLIENT_SECRET']?.trim(),
    );
    const sid = extractSessionId(req);
    const session = getGitHubSession(sid);
    res.json({
      ok: true,
      configured,
      connected: Boolean(session),
      user: session ? session.user : null,
      callbackUrl: getRedirectUri('/auth/callback'),
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin, allowedOrigins)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const sid = extractSessionId(req);
    if (sid) {
      const existingGh = getGitHubSession(sid);
      if (existingGh) {
        forgetOwnerSessionIfMatches(`gh:${existingGh.user.login}`, sid);
      }
      forgetOwnerSessionIfMatches(`sess:${hashSessionId(sid)}`, sid);
    }
    deleteGitHubSession(sid);
    res.clearCookie(SESSION_COOKIE_NAME, baseCookieOptions);
    res.json({ ok: true });
  });

  // Authenticated GitHub repository & atomic push proxy routes
  app.get('/api/github/repos', async (req, res) => {
    const sid = extractSessionId(req);
    const session = getGitHubSession(sid);
    if (!session) {
      res.status(401).json({ ok: false, code: 'NOT_CONNECTED', message: 'Connect GitHub first.' });
      return;
    }
    try {
      const repos = await listGitHubRepos(session.accessToken);
      res.json({ ok: true, repos });
    } catch (err) {
      const safeMsg = redactPotentialSecrets(err instanceof Error ? err.message : 'Failed to list repositories.');
      res.status(500).json({ ok: false, code: 'GITHUB_API_ERROR', message: safeMsg });
    }
  });

  app.post('/api/github/repos', async (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin, allowedOrigins)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const sid = extractSessionId(req);
    const session = getGitHubSession(sid);
    if (!session) {
      res.status(401).json({ ok: false, code: 'NOT_CONNECTED', message: 'Connect GitHub first.' });
      return;
    }
    const body = (req.body ?? {}) as {
      name?: unknown;
      description?: unknown;
      isPrivate?: unknown;
    };
    if (!isValidGithubRepo(body.name)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_REPO_NAME',
        message: 'Repository name may only contain letters, numbers, dots, underscores, and hyphens.',
      });
      return;
    }
    try {
      const repo = await createGitHubRepo(session.accessToken, {
        name: body.name,
        description: typeof body.description === 'string' ? body.description : undefined,
        isPrivate: body.isPrivate !== false,
      });
      res.status(201).json({ ok: true, repo });
    } catch (err) {
      const safeMsg = redactPotentialSecrets(err instanceof Error ? err.message : 'Failed to create repository.');
      res.status(400).json({ ok: false, code: 'GITHUB_CREATE_REPO_ERROR', message: safeMsg });
    }
  });

  app.post('/api/github/push', async (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin, allowedOrigins)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const sid = extractSessionId(req);
    const session = getGitHubSession(sid);
    if (!session) {
      res.status(401).json({ ok: false, code: 'NOT_CONNECTED', message: 'Connect GitHub first.' });
      return;
    }
    const body = (req.body ?? {}) as {
      owner?: unknown;
      repo?: unknown;
      branch?: unknown;
      commitMessage?: unknown;
      files?: unknown;
      baseTreeSha?: unknown;
      parentCommitSha?: unknown;
      commitNow?: unknown;
    };

    if (!isValidGithubOwner(body.owner) || !isValidGithubRepo(body.repo) || !isValidGithubBranch(body.branch)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_TARGET',
        message: 'Invalid GitHub owner, repository name, or branch name.',
      });
      return;
    }
    if (!Array.isArray(body.files) || body.files.length === 0 || body.files.length > MAX_PUSH_FILES_PER_CHUNK) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_FILES',
        message: `Each upload chunk must include 1 to ${MAX_PUSH_FILES_PER_CHUNK} files.`,
      });
      return;
    }

    const validFiles: GitHubPushFile[] = [];
    let totalBytes = 0;
    for (const entry of body.files) {
      if (typeof entry !== 'object' || entry === null) {
        res.status(400).json({ ok: false, code: 'INVALID_FILE_ENTRY', message: 'Malformed file entry.' });
        return;
      }
      const safePath = sanitizeGithubFilePath((entry as { path?: unknown }).path);
      const content = (entry as { content?: unknown }).content;
      if (!safePath || typeof content !== 'string') {
        res.status(400).json({
          ok: false,
          code: 'INVALID_FILE_ENTRY',
          message: 'Every file must have a safe relative path and text content.',
        });
        return;
      }
      const byteLen = Buffer.byteLength(content, 'utf8');
      if (byteLen > MAX_PUSH_FILE_BYTES) {
        res.status(400).json({
          ok: false,
          code: 'FILE_TOO_LARGE',
          message: `File "${safePath}" exceeds the ${(MAX_PUSH_FILE_BYTES / 1_000_000).toFixed(1)} MB limit.`,
        });
        return;
      }
      totalBytes += byteLen;
      if (totalBytes > MAX_PUSH_CHUNK_BYTES) {
        res.status(400).json({
          ok: false,
          code: 'CHUNK_TOO_LARGE',
          message: 'Upload chunk exceeds the 3 MB size limit.',
        });
        return;
      }
      validFiles.push({ path: safePath, content });
    }

    const shaRe = /^[a-f0-9]{40}$/i;
    const baseTreeSha =
      typeof body.baseTreeSha === 'string' && shaRe.test(body.baseTreeSha)
        ? body.baseTreeSha
        : undefined;
    const parentCommitSha =
      typeof body.parentCommitSha === 'string' && shaRe.test(body.parentCommitSha)
        ? body.parentCommitSha
        : undefined;
    const commitMessage =
      typeof body.commitMessage === 'string' && body.commitMessage.trim().length > 0
        ? redactPotentialSecrets(body.commitMessage.trim()).slice(0, 500)
        : 'Sync decompiled APK & edits from REA';

    try {
      const result = await pushChunkToGitHub(session.accessToken, {
        owner: body.owner,
        repo: body.repo,
        branch: body.branch,
        commitMessage,
        files: validFiles,
        baseTreeSha,
        parentCommitSha,
        commitNow: body.commitNow !== false,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const safeMsg = redactPotentialSecrets(err instanceof Error ? err.message : 'GitHub push failed.');
      res.status(500).json({ ok: false, code: 'GITHUB_PUSH_ERROR', message: safeMsg });
    }
  });

  // Multi-provider Git (GitHub, GitLab, Bitbucket) session, clone, pull, workspace & push routes
  function resolveGitProviderAuth(
    sid: string | undefined,
    provider: GitProvider,
  ): { token: string; user: GitProviderUser; source: 'git_session' | 'github_oauth' } | null {
    const direct = getGitProviderSession(sid, provider);
    if (direct) {
      return { token: direct.token, user: direct.user, source: 'git_session' };
    }
    if (provider === 'github') {
      const gh = getGitHubSession(sid);
      if (gh) {
        return { token: gh.accessToken, user: gh.user, source: 'github_oauth' };
      }
    }
    return null;
  }

  // Server-side GitHub Codespaces control proxy routes (never expose tokens to clients)
  function resolveCodespacesTokenCandidates(sid: string | undefined): Array<{ token: string; source: 'github_oauth' | 'git_session' | 'server_env' }> {
    const candidates: Array<{ token: string; source: 'github_oauth' | 'git_session' | 'server_env' }> = [];
    const ghSession = resolveGitProviderAuth(sid, 'github');
    if (ghSession) {
      candidates.push({ token: ghSession.token, source: ghSession.source });
    }
    const envToken = process.env['GITHUB_CODESPACES_TOKEN']?.trim();
    if (envToken) {
      candidates.push({ token: envToken, source: 'server_env' });
    }
    return candidates;
  }

  async function runCodespacesRequest<T>(
    sid: string | undefined,
    fn: (token: string) => Promise<T>,
  ): Promise<{ data: T; source: 'github_oauth' | 'git_session' | 'server_env' }> {
    const candidates = resolveCodespacesTokenCandidates(sid);
    if (candidates.length === 0) {
      throw new CodespacesApiError(
        'UNAUTHORIZED',
        401,
        'Connect GitHub in Settings → Git Repositories (with codespace permission) or set GITHUB_CODESPACES_TOKEN on the backend server.',
      );
    }

    let lastError: unknown;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i]!;
      try {
        const data = await fn(candidate.token);
        return { data, source: candidate.source };
      } catch (err) {
        lastError = err;
        // Fall back to server-configured GITHUB_CODESPACES_TOKEN only if the session token lacks codespace scope
        const canFallback =
          i + 1 < candidates.length &&
          err instanceof CodespacesApiError &&
          err.code === 'MISSING_CODESPACE_SCOPE' &&
          candidates[i + 1]?.source === 'server_env';
        if (!canFallback) {
          throw err;
        }
      }
    }
    throw lastError;
  }

  function handleCodespacesError(res: express.Response, err: unknown): void {
    if (err instanceof CodespacesApiError) {
      res.status(err.status).json({
        ok: false,
        code: err.code,
        message: err.message,
      });
      return;
    }
    const safeMsg = redactPotentialSecrets(err instanceof Error ? err.message : 'Codespaces request failed.');
    res.status(500).json({ ok: false, code: 'GITHUB_API_ERROR', message: safeMsg.slice(0, 320) });
  }

  function isTrustedCodespacesReadOrigin(req: express.Request): boolean {
    const origin = req.headers.origin;
    if (!origin) return true;
    return isTrustedMutationOrigin(req);
  }

  app.get('/api/github/codespaces', async (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const repoParam = typeof req.query['repo'] === 'string' ? req.query['repo'].trim() : '';
    if (repoParam && !isValidRepoFullName(repoParam)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INPUT',
        message: 'Invalid repo filter. Expected owner/repo.',
      });
      return;
    }
    try {
      const sid = extractSessionId(req);
      const { data: codespaces, source } = await runCodespacesRequest(sid, (token) =>
        listCodespaces(token, repoParam ? { repoFullName: repoParam } : undefined),
      );
      res.json({ ok: true, codespaces, authSource: source });
    } catch (err) {
      handleCodespacesError(res, err);
    }
  });

  function handleCodespaceWorkerError(res: express.Response, err: unknown): void {
    if (err instanceof CodespaceWorkerError) {
      res.status(err.status).json({
        ok: false,
        code: err.code,
        message: redactPotentialSecrets(err.message).slice(0, 320),
      });
      return;
    }
    const safeMsg = redactPotentialSecrets(err instanceof Error ? err.message : 'Worker request failed.');
    res.status(500).json({ ok: false, code: 'WORKER_ERROR', message: safeMsg.slice(0, 320) });
  }

  app.get('/api/github/codespaces/worker/status', async (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
    if (!workerUrl) {
      res.json({ ok: true, configured: false, online: false, deployed: false, tools: [] });
      return;
    }
    try {
      const health = await probeCodespaceWorkerHealth(workerUrl, { timeoutMs: 4_000 });
      res.json({
        ok: true,
        configured: true,
        online: true,
        deployed: health.deployed,
        tools: health.tools,
      });
    } catch {
      res.json({ ok: true, configured: true, online: false, deployed: false, tools: [] });
    }
  });

  app.get('/api/github/codespaces/worker/health', async (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
    if (!workerUrl) {
      res.status(503).json({
        ok: false,
        code: 'NOT_CONFIGURED',
        message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server to let the AI talk to your Codespace worker.',
      });
      return;
    }
    try {
      const health = await probeCodespaceWorkerHealth(workerUrl);
      res.json({ ok: true, health });
    } catch (err) {
      handleCodespaceWorkerError(res, err);
    }
  });

  function buildCodespaceTenantAssertion(
    req: express.Request,
    scope?: { projectId?: string; buildId?: string },
  ):
    | { ok: true; tenantAssertion?: string }
    | { ok: false; status: number; code: string; message: string } {
    const secret = process.env['REA_REBUILD_TENANT_SECRET']?.trim() ?? '';
    const requireAssertion =
      process.env['REA_REBUILD_REQUIRE_TENANT_ASSERTION'] === 'true' || secret.length > 0;
    if (!requireAssertion) {
      return { ok: true, tenantAssertion: undefined };
    }
    if (secret.length < MIN_TENANT_SECRET_LENGTH) {
      return {
        ok: false,
        status: 503,
        code: 'TENANT_AUTH_NOT_CONFIGURED',
        message: 'REA_REBUILD_TENANT_SECRET must be at least 16 characters when tenant isolation is enabled.',
      };
    }
    const caller = resolveMultiAgentCaller(req);
    if (!caller) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_REQUIRED',
        message: 'Sign in or initialize a workspace session before accessing the rebuild worker.',
      };
    }
    try {
      const tenantId = deriveSafeTenantId(caller.ownerId);
      const validProjectId =
        scope?.projectId && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(scope.projectId) && !scope.projectId.includes('..')
          ? scope.projectId
          : undefined;
      const validBuildId =
        scope?.buildId && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(scope.buildId) && !scope.buildId.includes('..')
          ? scope.buildId
          : undefined;
      return {
        ok: true,
        tenantAssertion: signTenantAssertion({
          secret,
          tenantId,
          projectId: validProjectId,
          buildId: validBuildId,
        }),
      };
    } catch {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_TENANT_SCOPE',
        message: 'Unable to bind tenant assertion scope for this request.',
      };
    }
  }

  app.post('/api/github/codespaces/worker/stage', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
    const bearerToken = process.env['REA_REBUILD_BEARER_TOKEN']?.trim() ?? '';
    if (!workerUrl || !bearerToken) {
      res.status(503).json({
        ok: false,
        code: 'NOT_CONFIGURED',
        message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server before running worker rebuild stages.',
      });
      return;
    }
    const body = (req.body ?? {}) as {
      stage?: unknown;
      projectId?: unknown;
      sourceApkSha256?: unknown;
      options?: unknown;
    };
    if (!isValidWorkerStage(body.stage)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INPUT',
        message: 'Unsupported rebuild stage. Only allowlisted Android rebuild stages are permitted.',
      });
      return;
    }
    const stageProjectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const tenantAuth = buildCodespaceTenantAssertion(req, { projectId: stageProjectId || undefined });
    if (!tenantAuth.ok) {
      res.status(tenantAuth.status).json({ ok: false, code: tenantAuth.code, message: tenantAuth.message });
      return;
    }
    try {
      const result = await runCodespaceWorkerStage(
        workerUrl,
        bearerToken,
        {
          stage: body.stage,
          projectId: stageProjectId,
          sourceApkSha256: typeof body.sourceApkSha256 === 'string' ? body.sourceApkSha256.trim() : '',
          options:
            body.options && typeof body.options === 'object' && !Array.isArray(body.options)
              ? (body.options as Record<string, unknown>)
              : {},
        },
        { tenantAssertion: tenantAuth.tenantAssertion },
      );
      res.json({
        ok: true,
        stage: result.stage,
        detail: result.detail,
        output: result.output,
      });
    } catch (err) {
      handleCodespaceWorkerError(res, err);
    }
  });

  app.post('/api/github/codespaces/worker/uploads', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
    const bearerToken = process.env['REA_REBUILD_BEARER_TOKEN']?.trim() ?? '';
    if (!workerUrl || !bearerToken) {
      res.status(503).json({
        ok: false,
        code: 'NOT_CONFIGURED',
        message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server before uploading APKs.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uploadProjectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const tenantAuth = buildCodespaceTenantAssertion(req, { projectId: uploadProjectId || undefined });
    if (!tenantAuth.ok) {
      res.status(tenantAuth.status).json({ ok: false, code: tenantAuth.code, message: tenantAuth.message });
      return;
    }
    try {
      const upload = await initCodespaceUpload(
        workerUrl,
        bearerToken,
        {
          projectId: uploadProjectId,
          fileName: typeof body.fileName === 'string' ? body.fileName.trim() : '',
          totalBytes: typeof body.totalBytes === 'number' ? body.totalBytes : Number.NaN,
          expectedSha256: typeof body.expectedSha256 === 'string' ? body.expectedSha256.trim() : '',
          chunkSizeBytes: typeof body.chunkSizeBytes === 'number' ? body.chunkSizeBytes : undefined,
          ttlMs: typeof body.ttlMs === 'number' ? body.ttlMs : undefined,
        },
        { tenantAssertion: tenantAuth.tenantAssertion },
      );
      res.status(201).json({ ok: true, upload });
    } catch (err) {
      handleCodespaceWorkerError(res, err);
    }
  });

  app.put(
    '/api/github/codespaces/worker/uploads/:uploadId/chunks/:chunkIndex',
    express.raw({ type: 'application/octet-stream', limit: '9mb' }),
    async (req, res) => {
      if (!isTrustedMutationOrigin(req)) {
        res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
        return;
      }
      const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
      const bearerToken = process.env['REA_REBUILD_BEARER_TOKEN']?.trim() ?? '';
      if (!workerUrl || !bearerToken) {
        res.status(503).json({
          ok: false,
          code: 'NOT_CONFIGURED',
          message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server before uploading chunks.',
        });
        return;
      }
      const uploadId = String(req.params.uploadId ?? '').trim();
      const chunkIndex = Number(req.params.chunkIndex);
      if (!isValidTransferId(uploadId) || !Number.isInteger(chunkIndex) || chunkIndex < 0) {
        res.status(400).json({ ok: false, code: 'INVALID_INPUT', message: 'Invalid uploadId or chunkIndex.' });
        return;
      }
      const bodyBuf = Buffer.isBuffer(req.body) ? req.body : null;
      if (!bodyBuf || bodyBuf.byteLength === 0) {
        res.status(400).json({ ok: false, code: 'INVALID_INPUT', message: 'Expected non-empty application/octet-stream chunk.' });
        return;
      }
      const chunkSha =
        typeof req.headers['x-chunk-sha256'] === 'string'
          ? req.headers['x-chunk-sha256'].trim()
          : undefined;
      const tenantAuth = buildCodespaceTenantAssertion(req);
      if (!tenantAuth.ok) {
        res.status(tenantAuth.status).json({ ok: false, code: tenantAuth.code, message: tenantAuth.message });
        return;
      }
      try {
        const upload = await uploadCodespaceChunk(
          workerUrl,
          bearerToken,
          {
            uploadId,
            chunkIndex,
            data: new Uint8Array(bodyBuf.buffer, bodyBuf.byteOffset, bodyBuf.byteLength),
            expectedChunkSha256: chunkSha,
          },
          { tenantAssertion: tenantAuth.tenantAssertion },
        );
        res.json({ ok: true, upload });
      } catch (err) {
        handleCodespaceWorkerError(res, err);
      }
    },
  );

  app.post('/api/github/codespaces/worker/uploads/:uploadId/finalize', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
    const bearerToken = process.env['REA_REBUILD_BEARER_TOKEN']?.trim() ?? '';
    if (!workerUrl || !bearerToken) {
      res.status(503).json({
        ok: false,
        code: 'NOT_CONFIGURED',
        message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server before finalizing uploads.',
      });
      return;
    }
    const uploadId = String(req.params.uploadId ?? '').trim();
    if (!isValidTransferId(uploadId)) {
      res.status(400).json({ ok: false, code: 'INVALID_INPUT', message: 'Invalid uploadId.' });
      return;
    }
    const tenantAuth = buildCodespaceTenantAssertion(req);
    if (!tenantAuth.ok) {
      res.status(tenantAuth.status).json({ ok: false, code: tenantAuth.code, message: tenantAuth.message });
      return;
    }
    try {
      const artifact = await finalizeCodespaceUpload(workerUrl, bearerToken, uploadId, {
        tenantAssertion: tenantAuth.tenantAssertion,
      });
      res.status(201).json({ ok: true, artifact });
    } catch (err) {
      handleCodespaceWorkerError(res, err);
    }
  });

  app.delete('/api/github/codespaces/worker/uploads/:uploadId', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
    const bearerToken = process.env['REA_REBUILD_BEARER_TOKEN']?.trim() ?? '';
    if (!workerUrl || !bearerToken) {
      res.status(503).json({
        ok: false,
        code: 'NOT_CONFIGURED',
        message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server before aborting uploads.',
      });
      return;
    }
    const uploadId = String(req.params.uploadId ?? '').trim();
    if (!isValidTransferId(uploadId)) {
      res.status(400).json({ ok: false, code: 'INVALID_INPUT', message: 'Invalid uploadId.' });
      return;
    }
    const tenantAuth = buildCodespaceTenantAssertion(req);
    if (!tenantAuth.ok) {
      res.status(tenantAuth.status).json({ ok: false, code: tenantAuth.code, message: tenantAuth.message });
      return;
    }
    try {
      const result = await abortCodespaceUpload(workerUrl, bearerToken, uploadId, {
        tenantAssertion: tenantAuth.tenantAssertion,
      });
      res.json({ ok: true, aborted: result.aborted, uploadId: result.uploadId });
    } catch (err) {
      handleCodespaceWorkerError(res, err);
    }
  });

  app.get('/api/github/codespaces/worker/artifacts/:artifactId/download', async (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
    const bearerToken = process.env['REA_REBUILD_BEARER_TOKEN']?.trim() ?? '';
    if (!workerUrl || !bearerToken) {
      res.status(503).json({
        ok: false,
        code: 'NOT_CONFIGURED',
        message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server before downloading artifacts.',
      });
      return;
    }
    const artifactId = String(req.params.artifactId ?? '').trim();
    if (!isValidTransferId(artifactId)) {
      res.status(400).json({ ok: false, code: 'INVALID_INPUT', message: 'Invalid artifactId.' });
      return;
    }
    const tenantAuth = buildCodespaceTenantAssertion(req);
    if (!tenantAuth.ok) {
      res.status(tenantAuth.status).json({ ok: false, code: tenantAuth.code, message: tenantAuth.message });
      return;
    }
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    try {
      const upstream = await openCodespaceArtifactDownload(workerUrl, bearerToken, artifactId, rangeHeader, {
        tenantAssertion: tenantAuth.tenantAssertion,
      });
      res.status(upstream.status);
      for (const headerName of [
        'content-type',
        'content-length',
        'accept-ranges',
        'content-range',
        'x-artifact-sha256',
        'content-disposition',
      ]) {
        const val = upstream.headers.get(headerName);
        if (val) res.setHeader(headerName, val);
      }
      if (!upstream.body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream<Uint8Array>);
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).json({ ok: false, code: 'STREAM_ERROR', message: 'Interrupted while streaming artifact.' });
        } else {
          res.destroy();
        }
      });
      nodeStream.pipe(res);
    } catch (err) {
      handleCodespaceWorkerError(res, err);
    }
  });

  app.get('/api/github/codespaces/worker/artifacts/:artifactId', async (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
    const bearerToken = process.env['REA_REBUILD_BEARER_TOKEN']?.trim() ?? '';
    if (!workerUrl || !bearerToken) {
      res.status(503).json({
        ok: false,
        code: 'NOT_CONFIGURED',
        message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server.',
      });
      return;
    }
    const artifactId = String(req.params.artifactId ?? '').trim();
    if (!isValidTransferId(artifactId)) {
      res.status(400).json({ ok: false, code: 'INVALID_INPUT', message: 'Invalid artifactId.' });
      return;
    }
    const tenantAuth = buildCodespaceTenantAssertion(req);
    if (!tenantAuth.ok) {
      res.status(tenantAuth.status).json({ ok: false, code: tenantAuth.code, message: tenantAuth.message });
      return;
    }
    try {
      const artifact = await getCodespaceArtifactMeta(workerUrl, bearerToken, artifactId, {
        tenantAssertion: tenantAuth.tenantAssertion,
      });
      res.json({ ok: true, artifact });
    } catch (err) {
      handleCodespaceWorkerError(res, err);
    }
  });

  app.delete('/api/github/codespaces/worker/artifacts/:artifactId', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
    const bearerToken = process.env['REA_REBUILD_BEARER_TOKEN']?.trim() ?? '';
    if (!workerUrl || !bearerToken) {
      res.status(503).json({
        ok: false,
        code: 'NOT_CONFIGURED',
        message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server.',
      });
      return;
    }
    const artifactId = String(req.params.artifactId ?? '').trim();
    if (!isValidTransferId(artifactId)) {
      res.status(400).json({ ok: false, code: 'INVALID_INPUT', message: 'Invalid artifactId.' });
      return;
    }
    const tenantAuth = buildCodespaceTenantAssertion(req);
    if (!tenantAuth.ok) {
      res.status(tenantAuth.status).json({ ok: false, code: tenantAuth.code, message: tenantAuth.message });
      return;
    }
    try {
      const result = await deleteCodespaceArtifact(workerUrl, bearerToken, artifactId, {
        tenantAssertion: tenantAuth.tenantAssertion,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      handleCodespaceWorkerError(res, err);
    }
  });

  app.get('/api/github/codespaces/:name', async (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const name = String(req.params['name'] ?? '').trim();
    if (!isValidCodespaceName(name)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INPUT',
        message: 'Invalid Codespace name.',
      });
      return;
    }
    try {
      const sid = extractSessionId(req);
      const { data: codespace, source } = await runCodespacesRequest(sid, (token) =>
        getCodespace(token, name),
      );
      res.json({ ok: true, codespace, authSource: source });
    } catch (err) {
      handleCodespacesError(res, err);
    }
  });

  app.post('/api/github/codespaces/:name/start', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const name = String(req.params['name'] ?? '').trim();
    if (!isValidCodespaceName(name)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INPUT',
        message: 'Invalid Codespace name.',
      });
      return;
    }
    try {
      const sid = extractSessionId(req);
      const { data: codespace, source } = await runCodespacesRequest(sid, (token) =>
        startCodespace(token, name),
      );
      res.json({
        ok: true,
        codespace,
        authSource: source,
        note: 'GitHub REST API starts the Codespace VM itself. Inside the Codespace, run `bash scripts/start-codespace-worker.sh` (or use a preconfigured startup hook) to start the Docker rebuild worker on port 4100 and connect its URL and ephemeral token in Build Studio.',
      });
    } catch (err) {
      handleCodespacesError(res, err);
    }
  });

  app.post('/api/github/codespaces/:name/stop', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const name = String(req.params['name'] ?? '').trim();
    if (!isValidCodespaceName(name)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INPUT',
        message: 'Invalid Codespace name.',
      });
      return;
    }
    try {
      const sid = extractSessionId(req);
      const { data: codespace, source } = await runCodespacesRequest(sid, (token) =>
        stopCodespace(token, name),
      );
      res.json({ ok: true, codespace, authSource: source });
    } catch (err) {
      handleCodespacesError(res, err);
    }
  });

  // ── Shared Durable APK Rebuild Service (Chat AI + Team AI + UI, Batch 3 PostgreSQL SoT) ──
  const sharedRebuildRepository = createSharedRebuildRepository(process.env);
  const sharedRebuildStatePath = sharedRebuildRepository
    ? undefined
    : process.env['REA_SHARED_REBUILD_STATE_PATH']?.trim() ||
      join(tmpdir(), 'rea-shared-rebuild-jobs.json');
  const rebuildDispatcher = createRebuildDispatcher({
    workerBaseUrl: process.env['REA_REBUILD_WORKER_URL'],
    bearerToken: process.env['REA_REBUILD_BEARER_TOKEN'],
    tenantSigningSecret: process.env['REA_REBUILD_TENANT_SECRET'],
    callbackToken: process.env['REA_REBUILD_CALLBACK_TOKEN'],
    callbackBaseUrl: process.env['APP_URL'] || process.env['RENDER_EXTERNAL_URL'],
  });
  const sharedApkRebuildService = createSharedApkRebuildService({
    repository: sharedRebuildRepository,
    stateFilePath: sharedRebuildStatePath,
    onStartWorkerJob: async (record) => {
      const res = await rebuildDispatcher.submitToWorker(record);
      return res.dispatched && res.workerJobId ? { workerJobId: res.workerJobId } : null;
    },
    onCancelWorkerJob: async (workerJobId, ownerId, projectId, buildId) => {
      await rebuildDispatcher.cancelOnWorker(workerJobId, ownerId, projectId, buildId);
    },
    onRetryWorkerJob: async (workerJobId, ownerId, projectId, buildId) => {
      await rebuildDispatcher.retryOnWorker(workerJobId, ownerId, projectId, buildId);
    },
  });
  sharedApkRebuildServiceRef = sharedApkRebuildService;
  if (sharedRebuildRepository) {
    try {
      const hydrated = await sharedApkRebuildService.hydrateFromRepository();
      if (hydrated.loaded > 0) {
        console.log(`Hydrated ${hydrated.loaded} APK rebuild job(s) from PostgreSQL.`);
      }
    } catch (err) {
      console.warn(
        'APK rebuild PostgreSQL hydration warning:',
        err instanceof Error ? err.message : 'Unknown hydration error',
      );
    }
  }
  const rebuildDispatchTimer = setInterval(() => {
    void sharedApkRebuildService.flushDispatchOutbox();
    sharedApkRebuildService.reconcileStaleHeartbeats();
  }, 30_000);
  if (typeof rebuildDispatchTimer.unref === 'function') rebuildDispatchTimer.unref();
  const SAFE_REBUILD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

  function requireSharedRebuildCaller(
    req: express.Request,
    res: express.Response,
  ): { tenantOwnerId: string } | null {
    const caller = resolveMultiAgentCaller(req);
    if (!caller) {
      res.status(401).json({
        ok: false,
        code: 'AUTH_REQUIRED',
        message: 'Sign in or initialize a workspace session before accessing rebuild jobs.',
      });
      return null;
    }
    try {
      return { tenantOwnerId: deriveSafeTenantId(caller.ownerId) };
    } catch {
      res.status(400).json({
        ok: false,
        code: 'INVALID_TENANT_SCOPE',
        message: 'Unable to derive a safe owner scope for this request.',
      });
      return null;
    }
  }

  app.post('/api/rebuild-jobs', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const auth = requireSharedRebuildCaller(req, res);
    if (!auth) return;
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body
      : {}) as Record<string, unknown>;
    const initiatedBy =
      body.initiatedBy === 'chat_ai' || body.initiatedBy === 'team_ai'
        ? body.initiatedBy
        : 'ui';
    const result = await sharedApkRebuildService.startApkRebuild(
      {
        ...(body as Record<string, unknown>),
        projectId: typeof body.projectId === 'string' ? body.projectId : '',
        sourceApkSha256: typeof body.sourceApkSha256 === 'string' ? body.sourceApkSha256 : '',
        initiatedBy,
      },
      auth.tenantOwnerId,
    );
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, message: result.message });
      return;
    }
    res.status(result.data.deduplicated ? 200 : 201).json({
      ok: true,
      build: result.data.build,
      deduplicated: result.data.deduplicated,
      durable: sharedApkRebuildService.isDurable(),
      storageBackend: sharedApkRebuildService.getStorageBackend(),
    });
  });

  app.get('/api/rebuild-jobs', (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const auth = requireSharedRebuildCaller(req, res);
    if (!auth) return;
    const projectId =
      typeof req.query['projectId'] === 'string' && req.query['projectId'].trim()
        ? req.query['projectId'].trim()
        : undefined;
    if (projectId && !SAFE_REBUILD_ID_RE.test(projectId)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROJECT_ID', message: 'Invalid projectId filter.' });
      return;
    }
    const builds = sharedApkRebuildService.listApkRebuilds(auth.tenantOwnerId, projectId);
    res.json({
      ok: true,
      builds,
      durable: sharedApkRebuildService.isDurable(),
      storageBackend: sharedApkRebuildService.getStorageBackend(),
    });
  });

  app.get('/api/rebuild-jobs-metrics', (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const auth = requireSharedRebuildCaller(req, res);
    if (!auth) return;
    const ownedBuilds = sharedApkRebuildService.listApkRebuilds(auth.tenantOwnerId);
    const snapshot = computeRebuildObservabilitySnapshot(ownedBuilds);
    res.json({
      ok: true,
      storageBackend: sharedApkRebuildService.getStorageBackend(),
      durable: sharedApkRebuildService.isDurable(),
      ...snapshot,
    });
  });

  app.get('/api/rebuild-jobs/:buildId', (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const auth = requireSharedRebuildCaller(req, res);
    if (!auth) return;
    const buildId = String(req.params.buildId ?? '').trim();
    if (!SAFE_REBUILD_ID_RE.test(buildId)) {
      res.status(400).json({ ok: false, code: 'INVALID_BUILD_ID', message: 'Invalid buildId.' });
      return;
    }
    const result = sharedApkRebuildService.getApkRebuildStatus(buildId, auth.tenantOwnerId);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, message: result.message });
      return;
    }
    res.json({ ok: true, build: result.data });
  });

  app.get('/api/rebuild-jobs/:buildId/report', (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const auth = requireSharedRebuildCaller(req, res);
    if (!auth) return;
    const buildId = String(req.params.buildId ?? '').trim();
    if (!SAFE_REBUILD_ID_RE.test(buildId)) {
      res.status(400).json({ ok: false, code: 'INVALID_BUILD_ID', message: 'Invalid buildId.' });
      return;
    }
    const result = sharedApkRebuildService.getApkRebuildReport(buildId, auth.tenantOwnerId);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, message: result.message });
      return;
    }
    res.json({ ok: true, report: result.data });
  });

  app.post('/api/rebuild-jobs/:buildId/cancel', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const auth = requireSharedRebuildCaller(req, res);
    if (!auth) return;
    const buildId = String(req.params.buildId ?? '').trim();
    if (!SAFE_REBUILD_ID_RE.test(buildId)) {
      res.status(400).json({ ok: false, code: 'INVALID_BUILD_ID', message: 'Invalid buildId.' });
      return;
    }
    const result = await sharedApkRebuildService.cancelApkRebuild(buildId, auth.tenantOwnerId);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, message: result.message });
      return;
    }
    res.json({ ok: true, build: result.data });
  });

  app.post('/api/rebuild-jobs/:buildId/retry', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const auth = requireSharedRebuildCaller(req, res);
    if (!auth) return;
    const buildId = String(req.params.buildId ?? '').trim();
    if (!SAFE_REBUILD_ID_RE.test(buildId)) {
      res.status(400).json({ ok: false, code: 'INVALID_BUILD_ID', message: 'Invalid buildId.' });
      return;
    }
    const result = await sharedApkRebuildService.retryApkRebuild(buildId, auth.tenantOwnerId);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, message: result.message });
      return;
    }
    res.json({ ok: true, build: result.data });
  });

  app.get('/api/rebuild-jobs/:buildId/download', async (req, res) => {
    if (!isTrustedCodespacesReadOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const auth = requireSharedRebuildCaller(req, res);
    if (!auth) return;
    const buildId = String(req.params.buildId ?? '').trim();
    if (!SAFE_REBUILD_ID_RE.test(buildId)) {
      res.status(400).json({ ok: false, code: 'INVALID_BUILD_ID', message: 'Invalid buildId.' });
      return;
    }
    const result = sharedApkRebuildService.getApkRebuildDownloadRef(buildId, auth.tenantOwnerId);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, message: result.message });
      return;
    }

    const wantsMetadataJson =
      req.query['format'] === 'json' ||
      (req.query['stream'] !== '1' && String(req.headers.accept ?? '').includes('application/json'));
    if (wantsMetadataJson) {
      res.json({
        ok: true,
        buildId: result.data.buildId,
        artifact: result.data.artifact,
        streamUrl: `/api/rebuild-jobs/${encodeURIComponent(buildId)}/download?stream=1`,
      });
      return;
    }

    const workerUrl = process.env['REA_REBUILD_WORKER_URL']?.trim() || '';
    const bearerToken = process.env['REA_REBUILD_BEARER_TOKEN']?.trim() || '';
    const tenantSecret = process.env['REA_REBUILD_TENANT_SECRET']?.trim() || '';
    if (!workerUrl || !bearerToken || tenantSecret.length < MIN_TENANT_SECRET_LENGTH) {
      res.status(503).json({
        ok: false,
        code: 'WORKER_DOWNLOAD_UNAVAILABLE',
        message: 'Isolated rebuild worker streaming download is not configured on this backend.',
      });
      return;
    }

    const art = result.data.artifact;
    const safeFileName = (art.fileName.split(/[\\/]/).pop() ?? 'rebuilt.apk')
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .replace(/^\.+/, '') || 'rebuilt.apk';
    const tenantAssertion = signTenantAssertion({
      secret: tenantSecret,
      tenantId: auth.tenantOwnerId,
      buildId,
    });
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;

    try {
      const upstream = await openCodespaceArtifactDownload(
        workerUrl,
        bearerToken,
        art.artifactId,
        rangeHeader,
        { tenantAssertion },
      );
      const upstreamSha = upstream.headers.get('x-artifact-sha256')?.trim().toLowerCase();
      if (upstreamSha && upstreamSha !== art.sha256Hex.toLowerCase()) {
        await upstream.body?.cancel().catch(() => undefined);
        res.status(502).json({
          ok: false,
          code: 'ARTIFACT_DIGEST_MISMATCH',
          message: 'Worker artifact digest does not match verified rebuild record.',
        });
        return;
      }

      res.status(upstream.status);
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-REA-Artifact-Sha256', art.sha256Hex);
      if (art.signerCertSha256) {
        res.setHeader('X-REA-Signer-Cert-Sha256', art.signerCertSha256);
      }
      const contentLen = upstream.headers.get('content-length');
      if (contentLen) res.setHeader('Content-Length', contentLen);
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);

      if (!upstream.body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(upstream.body as NodeWebReadableStream<Uint8Array>);
      req.on('close', () => {
        if (!res.writableEnded) nodeStream.destroy();
      });
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).json({ ok: false, code: 'STREAM_FAILED', message: 'Upstream APK stream interrupted.' });
        } else {
          res.destroy();
        }
      });
      nodeStream.pipe(res);
    } catch (err) {
      if (err instanceof CodespaceWorkerError) {
        res.status(err.status).json({ ok: false, code: err.code, message: err.message });
        return;
      }
      res.status(502).json({
        ok: false,
        code: 'WORKER_DOWNLOAD_ERROR',
        message: 'Failed to stream verified APK from rebuild worker.',
      });
    }
  });

  // Authenticated worker callback ingestion (NEVER browser session auth; constant-time Bearer token only).
  app.post('/api/rebuild-jobs/:buildId/events', (req, res) => {
    if (!rebuildDispatcher.verifyCallbackHeader(req.headers.authorization)) {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED_WORKER_CALLBACK',
        message: 'Valid worker callback bearer token is required.',
      });
      return;
    }
    const buildId = String(req.params.buildId ?? '').trim();
    if (!SAFE_REBUILD_ID_RE.test(buildId)) {
      res.status(400).json({ ok: false, code: 'INVALID_BUILD_ID', message: 'Invalid buildId.' });
      return;
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body
      : {}) as Record<string, unknown>;
    const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
    const sequence = typeof body.sequence === 'number' ? body.sequence : Number.NaN;
    const workerJobId = typeof body.workerJobId === 'string' ? body.workerJobId.trim() : '';
    const result = sharedApkRebuildService.ingestWorkerEvent(buildId, {
      eventId,
      sequence,
      workerJobId,
      attemptNumber: typeof body.attemptNumber === 'number' ? body.attemptNumber : undefined,
      status: typeof body.status === 'string' ? (body.status as Parameters<typeof sharedApkRebuildService.ingestWorkerEvent>[1]['status']) : undefined,
      stage: typeof body.stage === 'string' ? body.stage : undefined,
      checkpointStatus:
        body.checkpointStatus === 'failed' || body.checkpointStatus === 'skipped'
          ? body.checkpointStatus
          : 'ok',
      outputSha256Hex: typeof body.outputSha256Hex === 'string' ? body.outputSha256Hex : null,
      detail: typeof body.detail === 'string' ? body.detail : undefined,
      errorCode: typeof body.errorCode === 'string' ? body.errorCode : undefined,
      errorMessage: typeof body.errorMessage === 'string' ? body.errorMessage : undefined,
      heartbeat: body.heartbeat === true,
      outputArtifact:
        body.outputArtifact && typeof body.outputArtifact === 'object' && !Array.isArray(body.outputArtifact)
          ? (body.outputArtifact as Parameters<typeof sharedApkRebuildService.ingestWorkerEvent>[1]['outputArtifact'])
          : undefined,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, message: result.message });
      return;
    }
    res.json({
      ok: true,
      deduplicated: result.data.deduplicated,
      build: result.data.build,
    });
  });

  function ensureGitSessionId(req: express.Request, res: express.Response): string {
    const existing = extractSessionId(req);
    if (existing && isValidHex64Token(existing)) {
      return existing;
    }
    const sid = crypto.randomBytes(32).toString('hex');
    res.cookie(SESSION_COOKIE_NAME, sid, {
      ...baseCookieOptions,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    return sid;
  }

  function resolveRepoTargetFromBody(body: {
    repoKey?: unknown;
    repoUrl?: unknown;
    provider?: unknown;
    owner?: unknown;
    repo?: unknown;
    branch?: unknown;
  }): { provider: GitProvider; owner: string; repo: string; branch?: string } | { error: string } {
    if (typeof body.repoUrl === 'string' && body.repoUrl.trim().length > 0) {
      const parsed = parseGitRepoUrl(body.repoUrl);
      if (!parsed) {
        return {
          error:
            'Enter a valid HTTPS repository URL on github.com, gitlab.com, or bitbucket.org (no credentials or query parameters).',
        };
      }
      const overrideBranch =
        typeof body.branch === 'string' && body.branch.trim().length > 0
          ? body.branch.trim()
          : parsed.branch;
      if (overrideBranch && !isValidGitBranch(overrideBranch)) {
        return { error: 'Invalid branch name.' };
      }
      return {
        provider: parsed.provider,
        owner: parsed.owner,
        repo: parsed.repo,
        branch: overrideBranch,
      };
    }

    if (!isValidGitProvider(body.provider)) {
      return { error: 'Select a valid Git provider: github, gitlab, or bitbucket.' };
    }
    const owner = typeof body.owner === 'string' ? body.owner.trim() : '';
    const repo = typeof body.repo === 'string' ? body.repo.trim().replace(/\.git$/i, '') : '';
    if (!isValidGitOwnerPath(body.provider, owner) || !isValidGitRepo(repo)) {
      return { error: 'Invalid repository owner/namespace or name.' };
    }
    const branch =
      typeof body.branch === 'string' && body.branch.trim().length > 0
        ? body.branch.trim()
        : undefined;
    if (branch && !isValidGitBranch(branch)) {
      return { error: 'Invalid branch name.' };
    }
    return { provider: body.provider, owner, repo, branch };
  }

  app.get('/api/git/status', (req, res) => {
    const sid = extractSessionId(req);
    const providers = {} as Record<
      GitProvider,
      { connected: boolean; source: 'git_session' | 'github_oauth' | null; user: GitProviderUser | null }
    >;
    for (const provider of GIT_PROVIDERS) {
      const auth = resolveGitProviderAuth(sid, provider);
      providers[provider] = auth
        ? { connected: true, source: auth.source, user: auth.user }
        : { connected: false, source: null, user: null };
    }
    res.json({
      ok: true,
      providers,
      clonedRepos: listWorkspacesInSession(sid),
    });
  });

  app.post('/api/git/connect', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as { provider?: unknown; token?: unknown; clientMode?: unknown };
    if (!isValidGitProvider(body.provider)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROVIDER', message: 'Provider must be github, gitlab, or bitbucket.' });
      return;
    }
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (token.length < 6 || token.length > 512) {
      res.status(400).json({ ok: false, code: 'INVALID_TOKEN', message: 'Provide a valid personal access token.' });
      return;
    }
    try {
      const user = await verifyGitProviderToken(body.provider, token);
      const sid = ensureGitSessionId(req, res);
      saveGitProviderToken(sid, body.provider, token, user);
      rememberOwnerSession(`sess:${hashSessionId(sid)}`, sid);
      res.json({
        ok: true,
        provider: body.provider,
        user,
        ...(body.clientMode === 'native' ? { sessionToken: sid } : {}),
      });
    } catch (err) {
      res.status(401).json({
        ok: false,
        code: 'GIT_AUTH_FAILED',
        message: redactGitError(err, `Failed to verify ${body.provider} access token.`),
      });
    }
  });

  app.post('/api/git/disconnect', (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as { provider?: unknown };
    if (!isValidGitProvider(body.provider)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROVIDER', message: 'Provider must be github, gitlab, or bitbucket.' });
      return;
    }
    const sid = extractSessionId(req);
    deleteGitProviderToken(sid, body.provider);
    if (body.provider === 'github' && sid) {
      const existingGh = getGitHubSession(sid);
      if (existingGh) {
        forgetOwnerSessionIfMatches(`gh:${existingGh.user.login}`, sid);
      }
      deleteGitHubSession(sid);
    }
    if (sid) {
      const hasRemainingProvider = GIT_PROVIDERS.some((p) => Boolean(getGitProviderSession(sid, p)));
      if (!hasRemainingProvider && !getGitHubSession(sid)) {
        forgetOwnerSessionIfMatches(`sess:${hashSessionId(sid)}`, sid);
      }
    }
    res.json({ ok: true, provider: body.provider });
  });

  app.get('/api/git/repos', async (req, res) => {
    const providerParam = req.query['provider'];
    if (!isValidGitProvider(providerParam)) {
      res.status(400).json({ ok: false, code: 'INVALID_PROVIDER', message: 'Specify provider=github, gitlab, or bitbucket.' });
      return;
    }
    const sid = extractSessionId(req);
    const auth = resolveGitProviderAuth(sid, providerParam);
    if (!auth) {
      res.status(401).json({
        ok: false,
        code: 'NOT_CONNECTED',
        message: `Connect your ${providerParam} account first to list repositories.`,
      });
      return;
    }
    try {
      const repos = await listProviderRepos(providerParam, auth.token);
      res.json({ ok: true, provider: providerParam, repos });
    } catch (err) {
      res.status(500).json({
        ok: false,
        code: 'GIT_LIST_REPOS_ERROR',
        message: redactGitError(err, `Failed to list ${providerParam} repositories.`),
      });
    }
  });

  app.post('/api/git/clone', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as {
      repoUrl?: unknown;
      provider?: unknown;
      owner?: unknown;
      repo?: unknown;
      branch?: unknown;
      maxFiles?: unknown;
      clientMode?: unknown;
    };
    const target = resolveRepoTargetFromBody(body);
    if ('error' in target) {
      res.status(400).json({ ok: false, code: 'INVALID_REPO_TARGET', message: target.error });
      return;
    }
    const sid = ensureGitSessionId(req, res);
    const auth = resolveGitProviderAuth(sid, target.provider);
    const maxFiles =
      typeof body.maxFiles === 'number' && Number.isFinite(body.maxFiles)
        ? Math.max(1, Math.min(250, Math.floor(body.maxFiles)))
        : 150;

    try {
      const ws = await cloneRepository({
        provider: target.provider,
        owner: target.owner,
        repo: target.repo,
        branch: target.branch,
        token: auth?.token,
        maxFiles,
      });
      saveWorkspaceToSession(sid, ws);
      const files = Array.from(ws.files.values()).map((f) => ({
        path: f.path,
        byteSize: f.byteSize,
        dirty: f.dirty,
        conflict: f.conflict,
      }));
      res.json({
        ok: true,
        repo: summarizeWorkspace(ws),
        files,
        ...(body.clientMode === 'native' ? { sessionToken: sid } : {}),
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        code: 'GIT_CLONE_ERROR',
        message: redactGitError(err, 'Failed to clone repository.'),
      });
    }
  });

  app.post('/api/git/pull', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as { repoKey?: unknown };
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim() : '';
    const sid = extractSessionId(req);
    const ws = getWorkspaceFromSession(sid, repoKey);
    if (!ws) {
      res.status(404).json({
        ok: false,
        code: 'REPO_NOT_CLONED',
        message: 'Repository is not cloned in your active session. Clone it first.',
      });
      return;
    }
    const auth = resolveGitProviderAuth(sid, ws.provider);
    try {
      const result = await pullRepository(ws, auth?.token);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        ok: false,
        code: 'GIT_PULL_ERROR',
        message: redactGitError(err, 'Failed to pull updates from remote.'),
      });
    }
  });

  app.get('/api/git/files', (req, res) => {
    const repoKey = typeof req.query['repoKey'] === 'string' ? req.query['repoKey'].trim() : '';
    const pathFilter =
      typeof req.query['pathContains'] === 'string'
        ? req.query['pathContains'].trim().toLowerCase()
        : '';
    const sid = extractSessionId(req);
    const ws = getWorkspaceFromSession(sid, repoKey);
    if (!ws) {
      res.status(404).json({ ok: false, code: 'REPO_NOT_CLONED', message: 'Cloned repository not found.' });
      return;
    }
    const files = Array.from(ws.files.values())
      .filter((f) => (!pathFilter ? true : f.path.toLowerCase().includes(pathFilter)))
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((f) => ({
        path: f.path,
        byteSize: f.byteSize,
        dirty: f.dirty,
        conflict: f.conflict,
      }));
    res.json({
      ok: true,
      repo: summarizeWorkspace(ws),
      files,
      deletedPaths: Array.from(ws.deletedPaths).sort(),
    });
  });

  app.post('/api/git/file/read', (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as { repoKey?: unknown; path?: unknown };
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim() : '';
    const safePath = sanitizeGitFilePath(body.path);
    if (!safePath) {
      res.status(400).json({ ok: false, code: 'INVALID_PATH', message: 'Invalid or unsafe file path.' });
      return;
    }
    const sid = extractSessionId(req);
    const ws = getWorkspaceFromSession(sid, repoKey);
    if (!ws) {
      res.status(404).json({ ok: false, code: 'REPO_NOT_CLONED', message: 'Cloned repository not found.' });
      return;
    }
    const entry = ws.files.get(safePath);
    if (!entry) {
      res.status(404).json({ ok: false, code: 'FILE_NOT_FOUND', message: `File "${safePath}" not found in workspace.` });
      return;
    }
    res.json({
      ok: true,
      repoKey: ws.repoKey,
      path: entry.path,
      content: entry.content,
      byteSize: entry.byteSize,
      dirty: entry.dirty,
      conflict: entry.conflict,
    });
  });

  app.post('/api/git/file/write', (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as {
      repoKey?: unknown;
      path?: unknown;
      content?: unknown;
      action?: unknown;
    };
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim() : '';
    const safePath = sanitizeGitFilePath(body.path);
    if (!safePath) {
      res.status(400).json({ ok: false, code: 'INVALID_PATH', message: 'Invalid or unsafe file path.' });
      return;
    }
    const sid = extractSessionId(req);
    const ws = getWorkspaceFromSession(sid, repoKey);
    if (!ws) {
      res.status(404).json({ ok: false, code: 'REPO_NOT_CLONED', message: 'Cloned repository not found.' });
      return;
    }
    if (body.action === 'delete') {
      const existing = ws.files.get(safePath);
      if (existing && !ws.baseSnapshot?.has(safePath) && existing.remoteSha && !existing.dirty) {
        if (!ws.baseSnapshot) ws.baseSnapshot = new Map();
        ws.baseSnapshot.set(safePath, { content: existing.content, remoteSha: existing.remoteSha });
      }
      if (existing?.remoteSha) {
        ws.deletedPaths.add(safePath);
      }
      ws.files.delete(safePath);
      ws.totalBytes = Array.from(ws.files.values()).reduce((sum, f) => sum + f.byteSize, 0);
      res.json({ ok: true, deleted: true, path: safePath, repo: summarizeWorkspace(ws) });
      return;
    }
    if (typeof body.content !== 'string') {
      res.status(400).json({ ok: false, code: 'INVALID_CONTENT', message: 'File content must be text.' });
      return;
    }
    const byteSize = Buffer.byteLength(body.content, 'utf8');
    if (byteSize > 512_000) {
      res.status(400).json({ ok: false, code: 'FILE_TOO_LARGE', message: 'File exceeds the 512 KB text edit limit.' });
      return;
    }
    const existing = ws.files.get(safePath);
    if (!existing && ws.files.size >= 300) {
      res.status(400).json({ ok: false, code: 'WORKSPACE_FILE_LIMIT', message: 'Workspace file limit reached (300 files).' });
      return;
    }
    if (existing && !ws.baseSnapshot?.has(safePath) && existing.remoteSha && !existing.dirty) {
      if (!ws.baseSnapshot) ws.baseSnapshot = new Map();
      ws.baseSnapshot.set(safePath, { content: existing.content, remoteSha: existing.remoteSha });
    }
    ws.files.set(safePath, {
      path: safePath,
      content: body.content,
      byteSize,
      remoteSha: existing?.remoteSha || '',
      dirty: true,
      conflict: false,
    });
    ws.deletedPaths.delete(safePath);
    ws.totalBytes = Array.from(ws.files.values()).reduce((sum, f) => sum + f.byteSize, 0);
    res.json({
      ok: true,
      path: safePath,
      byteSize,
      dirty: true,
      repo: summarizeWorkspace(ws),
    });
  });

  app.post('/api/git/push', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as {
      repoKey?: unknown;
      commitMessage?: unknown;
      files?: unknown;
    };
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim() : '';
    const sid = extractSessionId(req);
    const ws = getWorkspaceFromSession(sid, repoKey);
    if (!ws) {
      res.status(404).json({ ok: false, code: 'REPO_NOT_CLONED', message: 'Cloned repository not found. Clone it first.' });
      return;
    }
    const auth = resolveGitProviderAuth(sid, ws.provider);
    if (!auth) {
      res.status(401).json({
        ok: false,
        code: 'NOT_CONNECTED',
        message: `Connect your ${ws.provider} account before pushing commits.`,
      });
      return;
    }

    let filesOverride: Array<{ path: string; content: string; action?: 'upsert' | 'delete' }> | undefined;
    if (Array.isArray(body.files) && body.files.length > 0) {
      filesOverride = [];
      for (const item of body.files) {
        if (typeof item !== 'object' || item === null) continue;
        const entry = item as { path?: unknown; content?: unknown; action?: unknown };
        const safePath = sanitizeGitFilePath(entry.path);
        if (!safePath) {
          res.status(400).json({ ok: false, code: 'INVALID_PATH', message: 'Unsafe file path rejected.' });
          return;
        }
        if (entry.action === 'delete') {
          filesOverride.push({ path: safePath, content: '', action: 'delete' });
        } else if (typeof entry.content === 'string') {
          filesOverride.push({ path: safePath, content: entry.content, action: 'upsert' });
        }
      }
    }

    const commitMessage =
      typeof body.commitMessage === 'string' && body.commitMessage.trim().length > 0
        ? body.commitMessage.trim()
        : 'Update files from APK Inspector Studio (REA)';

    try {
      const result = await pushWorkspaceChanges({
        workspace: ws,
        token: auth.token,
        commitMessage,
        filesOverride,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        ok: false,
        code: 'GIT_PUSH_ERROR',
        message: redactGitError(err, 'Failed to push changes to remote.'),
      });
    }
  });

  app.post('/api/git/bulk-push', express.json({ limit: '70mb' }), async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as {
      repoKey?: unknown;
      repoUrl?: unknown;
      provider?: unknown;
      owner?: unknown;
      repo?: unknown;
      branch?: unknown;
      commitMessage?: unknown;
      files?: unknown;
      baseTreeSha?: unknown;
      parentCommitSha?: unknown;
      expectedHeadSha?: unknown;
      commitNow?: unknown;
    };

    const sid = extractSessionId(req);
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim() : '';
    const existingWs = repoKey ? getWorkspaceFromSession(sid, repoKey) : null;

    let provider = existingWs?.provider;
    let owner = existingWs?.owner;
    let repo = existingWs?.repo;
    let branch = existingWs?.branch;

    if (!provider || !owner || !repo || !branch) {
      if (typeof body.repoUrl === 'string' && body.repoUrl.trim()) {
        const parsed = parseGitRepoUrl(body.repoUrl);
        if (!parsed) {
          res.status(400).json({
            ok: false,
            code: 'INVALID_REPO_TARGET',
            message: 'Provide a valid HTTPS GitHub, GitLab, or Bitbucket repository URL.',
          });
          return;
        }
        provider = parsed.provider;
        owner = parsed.owner;
        repo = parsed.repo;
        branch =
          typeof body.branch === 'string' && body.branch.trim()
            ? body.branch.trim()
            : parsed.branch || 'main';
      } else if (
        isValidGitProvider(body.provider) &&
        typeof body.owner === 'string' &&
        typeof body.repo === 'string'
      ) {
        provider = body.provider;
        owner = body.owner.trim();
        repo = body.repo.trim();
        branch =
          typeof body.branch === 'string' && body.branch.trim() ? body.branch.trim() : 'main';
      }
    }

    if (
      !provider ||
      !owner ||
      !repo ||
      !branch ||
      !isValidGitOwnerPath(provider, owner) ||
      !isValidGitRepo(repo) ||
      !isValidGitBranch(branch)
    ) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_REPO_TARGET',
        message: 'Invalid Git provider, owner, repository name, or branch name.',
      });
      return;
    }

    const auth = resolveGitProviderAuth(sid, provider);
    if (!auth) {
      res.status(401).json({
        ok: false,
        code: 'NOT_CONNECTED',
        message: `Connect your ${provider} account before pushing.`,
      });
      return;
    }

    const shaRe = /^[a-f0-9]{7,64}$/i;
    const baseTreeSha =
      typeof body.baseTreeSha === 'string' && shaRe.test(body.baseTreeSha)
        ? body.baseTreeSha
        : undefined;
    const parentCommitSha =
      typeof body.parentCommitSha === 'string' && shaRe.test(body.parentCommitSha)
        ? body.parentCommitSha
        : undefined;
    const expectedHeadSha =
      typeof body.expectedHeadSha === 'string' && shaRe.test(body.expectedHeadSha)
        ? body.expectedHeadSha
        : undefined;
    const commitNow = body.commitNow !== false;
    const commitMessage =
      typeof body.commitMessage === 'string' && body.commitMessage.trim().length > 0
        ? body.commitMessage.trim()
        : 'Export project from APK Inspector Studio (REA)';

    try {
      const result = await pushBulkChunkToProvider({
        provider,
        owner,
        repo,
        branch,
        token: auth.token,
        commitMessage,
        files: body.files as Array<{ path: string; content: string; encoding?: 'utf8' | 'base64' }>,
        baseTreeSha,
        parentCommitSha,
        expectedHeadSha,
        commitNow,
      });

      // Keep cloned workspace HEAD in sync when a bulk export commits to the same branch
      const matchedWs =
        existingWs ?? getWorkspaceFromSession(sid, makeRepoKey(provider, owner, repo, branch));
      if (matchedWs && result.commitSha) {
        matchedWs.headCommitSha = result.commitSha;
        matchedWs.lastPulledAt = new Date().toISOString();
      }

      res.json({
        ok: true,
        ...result,
        owner,
        repo,
        branch,
        repoKey: makeRepoKey(provider, owner, repo, branch),
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        code: 'GIT_BULK_PUSH_ERROR',
        message: redactGitError(err, 'Failed to push bulk export chunk to remote.'),
      });
    }
  });

  app.post('/api/git/branch', async (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as {
      repoKey?: unknown;
      taskId?: unknown;
      branchName?: unknown;
      createRemoteRef?: unknown;
    };
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim() : '';
    const sid = extractSessionId(req);
    const ws = getWorkspaceFromSession(sid, repoKey);
    if (!ws) {
      res.status(404).json({ ok: false, code: 'REPO_NOT_CLONED', message: 'Cloned repository not found.' });
      return;
    }
    const taskId =
      typeof body.taskId === 'string' && body.taskId.trim()
        ? body.taskId.trim().slice(0, 64)
        : `task-${Date.now().toString(36)}`;
    const branchName = typeof body.branchName === 'string' ? body.branchName.trim() : undefined;
    if (branchName && !isValidGitBranch(branchName)) {
      res.status(400).json({ ok: false, code: 'INVALID_BRANCH', message: 'Invalid task branch name.' });
      return;
    }
    const auth = resolveGitProviderAuth(sid, ws.provider);
    try {
      const { taskWorkspace, taskBranch, remoteCreated } = await createTaskBranchFromWorkspace({
        workspace: ws,
        taskId,
        branchName,
        token: auth?.token,
        createRemoteRef: Boolean(body.createRemoteRef),
      });
      if (sid) saveWorkspaceToSession(sid, taskWorkspace);
      res.json({
        ok: true,
        repo: summarizeWorkspace(taskWorkspace),
        baseBranch: ws.branch,
        baseCommitSha: ws.headCommitSha,
        taskBranch,
        remoteCreated,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        code: 'GIT_BRANCH_ERROR',
        message: redactGitError(err, 'Failed to create isolated task branch.'),
      });
    }
  });

  app.get('/api/git/diff', (req, res) => {
    const repoKey = typeof req.query['repoKey'] === 'string' ? req.query['repoKey'].trim() : '';
    const sid = extractSessionId(req);
    const ws = getWorkspaceFromSession(sid, repoKey);
    if (!ws) {
      res.status(404).json({ ok: false, code: 'REPO_NOT_CLONED', message: 'Cloned repository not found.' });
      return;
    }
    const preview = buildWorkspaceChangesetPreview(ws);
    res.json({
      ok: true,
      repo: summarizeWorkspace(ws),
      baseCommitSha: preview.baseCommitSha,
      baseBranch: preview.baseBranch,
      taskBranch: preview.taskBranch,
      addedPaths: preview.addedPaths,
      modifiedPaths: preview.modifiedPaths,
      deletedPaths: preview.deletedPaths,
      safetyReport: preview.safetyReport,
      unifiedDiff: preview.unifiedDiff,
      rollbackAvailable: preview.snapshots.length > 0,
    });
  });

  app.post('/api/git/rollback', (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as { repoKey?: unknown };
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim() : '';
    const sid = extractSessionId(req);
    const ws = getWorkspaceFromSession(sid, repoKey);
    if (!ws) {
      res.status(404).json({ ok: false, code: 'REPO_NOT_CLONED', message: 'Cloned repository not found.' });
      return;
    }
    const result = rollbackWorkspaceChanges(ws);
    if (!result.ok) {
      res.status(409).json({
        ok: false,
        code: 'ROLLBACK_CONFLICT',
        message: 'Rollback stopped to preserve edits made after the changeset started.',
        conflicts: result.plan.conflicts,
      });
      return;
    }
    res.json({
      ok: true,
      restoredCount: result.plan.restoreEntries.length,
      deletedAddedCount: result.plan.deletePaths.length,
      repo: result.summary,
    });
  });

  app.post('/api/git/remove', (req, res) => {
    if (!isTrustedMutationOrigin(req)) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', message: 'Forbidden origin.' });
      return;
    }
    const body = (req.body ?? {}) as { repoKey?: unknown };
    const repoKey = typeof body.repoKey === 'string' ? body.repoKey.trim() : '';
    const sid = extractSessionId(req);
    const removed = removeWorkspaceFromSession(sid, repoKey);
    res.json({ ok: true, removed });
  });

  // Catch-all for unknown /api routes so they return JSON instead of HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'API route not found.' });
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get(/.*/, (_req, res) => {
      res.sendFile(join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    const { primaryModel, fallbackModel } = resolveAiModels();
    console.log(
      `REA server listening on http://0.0.0.0:${PORT} (model=${primaryModel}${fallbackModel ? `, fallback=${fallbackModel}` : ''})`,
    );
  });

  let shuttingDown = false;
  const handleGracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}: draining durable worker and closing HTTP server...`);
    await multiAgentWorker.stop().catch((err) => {
      console.warn(
        'DurableJobWorker shutdown warning:',
        err instanceof Error ? err.message : 'Unknown error',
      );
    });
    await multiAgentOrchestrator.flushWorkforceState().catch(() => {});
    await new Promise<void>((resolveClose) => {
      httpServer.close(() => resolveClose());
    });
    process.exit(0);
  };

  process.once('SIGTERM', () => {
    void handleGracefulShutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void handleGracefulShutdown('SIGINT');
  });
}

startServer().catch((err) => {
  console.error('Failed to start REA server:', err);
  process.exit(1);
});

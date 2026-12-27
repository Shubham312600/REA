import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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
  isAllowedRequestOrigin,
  isValidHex64Token,
  isValidPkceChallenge,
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

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_OAUTH_SCOPE = 'repo read:user';
const MAX_PUSH_FILES_PER_CHUNK = 150;
const MAX_PUSH_FILE_BYTES = 1_500_000;
const MAX_PUSH_CHUNK_BYTES = 3_000_000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const MAX_INPUT_STEPS = 80;
const MAX_CONTEXT_CHARS = 4000;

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

function classifyGeminiError(err: unknown): {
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
      message: `Model "${REA_AI_MODEL}" was not found by the Gemini API endpoint.`,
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

async function runInteractionWithRetry(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI['interactions']['create']>[0],
) {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await ai.interactions.create(params);
    } catch (err) {
      lastErr = err;
      if (attempt === 0 && isRetryableError(err)) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function extractCombinedOutputText(steps: unknown[] | undefined, fallback?: string): string {
  if (typeof fallback === 'string' && fallback.length > 0) return fallback;
  if (!Array.isArray(steps)) return '';
  const chunks: string[] = [];
  for (const step of steps) {
    if (
      typeof step === 'object' &&
      step !== null &&
      (step as { type?: string }).type === 'model_output'
    ) {
      const content = (step as { content?: Array<{ type?: string; text?: string }> }).content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block && block.type === 'text' && typeof block.text === 'string') {
            chunks.push(block.text);
          }
        }
      }
    }
  }
  return chunks.join('');
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));
  app.use(cookieParser());

  const baseCookieOptions = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/',
  };

  const stateCookieOptions = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/auth/callback',
  };

  const allowedOrigins = parseAllowedOrigins(process.env['REA_ALLOWED_ORIGINS']);
  const rawRateLimit = Number(process.env.REA_AI_RATE_LIMIT_PER_MIN || 30);
  const rateLimitPerMin =
    Number.isFinite(rawRateLimit) && rawRateLimit >= 1 && rawRateLimit <= 600
      ? Math.floor(rawRateLimit)
      : 30;
  const rateBuckets = new Map<string, number[]>();

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0) {
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0].trim();
      let isSameOrigin = false;
      try {
        const parsedOrigin = new URL(origin);
        isSameOrigin = Boolean(
          host &&
          parsedOrigin.protocol === `${proto}:` &&
          parsedOrigin.host === String(host).split(',')[0].trim(),
        );
      } catch {
        isSameOrigin = false;
      }

      if (isSameOrigin || allowedOrigins.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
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

  app.get('/api/ai/health', (_req, res) => {
    const configured = Boolean(process.env.GEMINI_API_KEY?.trim());
    res.json({
      ok: true,
      configured,
      model: REA_AI_MODEL,
      toolCount: REA_AGENT_TOOL_DECLARATIONS.length,
    });
  });

  app.post('/api/ai/step', async (req, res) => {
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
      return;
    }
    recent.push(now);
    rateBuckets.set(clientIp, recent);
    if (rateBuckets.size > 2000) {
      for (const [ip, timestamps] of rateBuckets.entries()) {
        if (timestamps.every((ts) => ts <= windowStart)) {
          rateBuckets.delete(ip);
        }
      }
    }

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

    try {
      const interaction = await runInteractionWithRetry(ai, {
        model: REA_AI_MODEL,
        input: sanitizedInput as Parameters<GoogleGenAI['interactions']['create']>[0]['input'],
        system_instruction: systemInstruction,
        tools: REA_AGENT_TOOL_DECLARATIONS as Parameters<
          GoogleGenAI['interactions']['create']
        >[0]['tools'],
        generation_config: {
          thinking_level: thinkingLevel,
        },
        store: false,
      });

      const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
      const outputText = extractCombinedOutputText(steps, interaction.output_text);

      res.json({
        ok: true,
        id: interaction.id,
        status: interaction.status,
        model: REA_AI_MODEL,
        steps,
        output_text: outputText,
      });
    } catch (err) {
      const info = classifyGeminiError(err);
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`REA server listening on http://0.0.0.0:${PORT} (model=${REA_AI_MODEL})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start REA server:', err);
  process.exit(1);
});

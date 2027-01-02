/**
 * Real server-side `ServerToolExecutor` for `CentralToolBroker`.
 *
 * Executes all 17 `server_git_proxy` tools for Multi-Agent Team AI runs:
 * - Codespaces lifecycle: `codespace_list`, `codespace_status`, `codespace_start`, `codespace_stop`
 * - Host rebuild worker: `codespace_worker_health`, `codespace_run_rebuild_stage`
 * - Shared durable rebuild service: `start_apk_rebuild`, `get_apk_rebuild_status`
 * - Multi-provider Git workspaces: `git_get_status`, `git_list_repos`, `git_clone_repo`,
 *   `git_pull_repo`, `git_list_cloned_files`, `git_read_cloned_file`,
 *   `git_write_cloned_file`, `git_push_changes`, `git_export_project_to_repo`
 *
 * Security invariants:
 * - Strictly tenant-scoped to `ctx.ownerId` (never reads another owner's session or workspace).
 * - Never exposes OAuth/PAT/bearer tokens or tenant secrets in tool outputs or errors.
 * - Signs every outbound rebuild worker stage call with scoped `X-REA-Tenant-Assertion` when configured.
 * - Fails closed with actionable error codes when env vars, sessions, or workers are absent.
 */

import { redactPotentialSecrets } from '../../src/features/ai/reaAgentTools.ts';
import {
  CodespacesApiError,
  getCodespace,
  isValidCodespaceName,
  isValidRepoFullName,
  listCodespaces,
  startCodespace,
  stopCodespace,
} from '../codespacesClient.ts';
import {
  CodespaceWorkerError,
  isValidWorkerStage,
  probeCodespaceWorkerHealth,
  runCodespaceWorkerStage,
} from '../codespaceWorkerClient.ts';
import {
  GIT_PROVIDERS,
  cloneRepository,
  getGitProviderSession,
  getWorkspaceFromSession,
  isValidGitBranch,
  isValidGitOwnerPath,
  isValidGitProvider,
  isValidGitRepo,
  listProviderRepos,
  listWorkspacesInSession,
  parseGitRepoUrl,
  pullRepository,
  pushBulkChunkToProvider,
  pushWorkspaceChanges,
  redactGitError,
  sanitizeGitFilePath,
  saveWorkspaceToSession,
  summarizeWorkspace,
  type ClonedRepoWorkspace,
  type GitProvider,
} from '../gitService.ts';
import {
  MIN_TENANT_SECRET_LENGTH,
  deriveSafeTenantId,
  signTenantAssertion,
} from '../rebuild/tenantAssertion.ts';
import type { createSharedApkRebuildService } from './sharedApkRebuildService.ts';
import type { ServerToolExecutor } from './toolBroker.ts';

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const MAX_CLONED_FILE_READ_CHARS = 32_000;
const MAX_CLONED_FILE_WRITE_BYTES = 512_000;

export interface ServerToolExecutorDependencies {
  /** Maps an authenticated multi-agent `ownerId` to that owner's active browser/native session ID (if any). */
  resolveSessionIdForOwner: (ownerId: string) => string | undefined;
  /** Optional GitHub OAuth access token lookup by session ID (keeps server.ts decoupled from oauthHelpers). */
  getGitHubOAuthToken?: (sessionId: string | undefined) => string | null;
  /** Getter so `MultiAgentOrchestrator` can be initialized before `sharedApkRebuildService`. */
  getSharedRebuildService: () => ReturnType<typeof createSharedApkRebuildService> | null;
  /** Environment dictionary (defaults to `process.env`). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional injectable Codespaces operations for deterministic unit tests. */
  codespacesApi?: {
    listCodespaces: typeof listCodespaces;
    getCodespace: typeof getCodespace;
    startCodespace: typeof startCodespace;
    stopCodespace: typeof stopCodespace;
  };
  /** Optional injectable worker client operations for deterministic unit tests. */
  workerClient?: {
    probeHealth: typeof probeCodespaceWorkerHealth;
    runStage: typeof runCodespaceWorkerStage;
  };
  /** Optional injectable Git operations for deterministic unit tests. */
  gitApi?: {
    getSession: typeof getGitProviderSession;
    listWorkspaces: typeof listWorkspacesInSession;
    getWorkspace: typeof getWorkspaceFromSession;
    saveWorkspace: typeof saveWorkspaceToSession;
    listRepos: typeof listProviderRepos;
    cloneRepo: typeof cloneRepository;
    pullRepo: typeof pullRepository;
    pushChanges: typeof pushWorkspaceChanges;
    pushBulkChunk: typeof pushBulkChunkToProvider;
  };
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function safeErrorText(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : fallback;
  return redactPotentialSecrets(raw || fallback).slice(0, 320);
}

function resolveTenantScope(ownerId: string): string | null {
  try {
    return deriveSafeTenantId(ownerId);
  } catch {
    return null;
  }
}

export function createMultiAgentServerToolExecutor(
  deps: ServerToolExecutorDependencies,
): ServerToolExecutor {
  const env = deps.env ?? process.env;
  const cs = deps.codespacesApi ?? {
    listCodespaces,
    getCodespace,
    startCodespace,
    stopCodespace,
  };
  const worker = deps.workerClient ?? {
    probeHealth: probeCodespaceWorkerHealth,
    runStage: runCodespaceWorkerStage,
  };
  const git = deps.gitApi ?? {
    getSession: getGitProviderSession,
    listWorkspaces: listWorkspacesInSession,
    getWorkspace: getWorkspaceFromSession,
    saveWorkspace: saveWorkspaceToSession,
    listRepos: listProviderRepos,
    cloneRepo: cloneRepository,
    pullRepo: pullRepository,
    pushChanges: pushWorkspaceChanges,
    pushBulkChunk: pushBulkChunkToProvider,
  };

  function resolveGitAuth(ownerId: string, provider: GitProvider): { token: string; source: string; sessionId: string } | null {
    const sid = deps.resolveSessionIdForOwner(ownerId);
    if (!sid) return null;
    const direct = git.getSession(sid, provider);
    if (direct?.token) {
      return { token: direct.token, source: 'git_session', sessionId: sid };
    }
    if (provider === 'github' && deps.getGitHubOAuthToken) {
      const ghToken = deps.getGitHubOAuthToken(sid);
      if (ghToken) {
        return { token: ghToken, source: 'github_oauth', sessionId: sid };
      }
    }
    return null;
  }

  function resolveCodespacesCandidates(ownerId: string): Array<{ token: string; source: 'github_oauth' | 'git_session' | 'server_env' }> {
    const candidates: Array<{ token: string; source: 'github_oauth' | 'git_session' | 'server_env' }> = [];
    const auth = resolveGitAuth(ownerId, 'github');
    if (auth) {
      candidates.push({
        token: auth.token,
        source: auth.source === 'github_oauth' ? 'github_oauth' : 'git_session',
      });
    }
    const envToken = env['GITHUB_CODESPACES_TOKEN']?.trim();
    if (envToken) {
      candidates.push({ token: envToken, source: 'server_env' });
    }
    return candidates;
  }

  async function runCodespacesOp<T>(
    ownerId: string,
    fn: (token: string) => Promise<T>,
  ): Promise<{ data: T; source: 'github_oauth' | 'git_session' | 'server_env' }> {
    const candidates = resolveCodespacesCandidates(ownerId);
    if (candidates.length === 0) {
      throw new CodespacesApiError(
        'UNAUTHORIZED',
        401,
        'Connect GitHub with codespace permission in Settings or set GITHUB_CODESPACES_TOKEN on the backend server.',
      );
    }
    let lastError: unknown;
    for (let i = 0; i < candidates.length; i += 1) {
      const c = candidates[i]!;
      try {
        const data = await fn(c.token);
        return { data, source: c.source };
      } catch (err) {
        lastError = err;
        const canFallback =
          i + 1 < candidates.length &&
          err instanceof CodespacesApiError &&
          err.code === 'MISSING_CODESPACE_SCOPE' &&
          candidates[i + 1]?.source === 'server_env';
        if (!canFallback) throw err;
      }
    }
    throw lastError;
  }

  function buildWorkerTenantAssertion(
    ownerId: string,
    projectId?: string,
  ): { ok: true; tenantAssertion?: string } | { ok: false; code: string; message: string } {
    const secret = env['REA_REBUILD_TENANT_SECRET']?.trim() ?? '';
    const requireAssertion = env['REA_REBUILD_REQUIRE_TENANT_ASSERTION'] === 'true' || secret.length > 0;
    if (!requireAssertion) {
      return { ok: true, tenantAssertion: undefined };
    }
    if (secret.length < MIN_TENANT_SECRET_LENGTH) {
      return {
        ok: false,
        code: 'TENANT_AUTH_NOT_CONFIGURED',
        message: 'REA_REBUILD_TENANT_SECRET must be at least 16 characters when tenant isolation is enabled.',
      };
    }
    const tenantId = resolveTenantScope(ownerId);
    if (!tenantId) {
      return {
        ok: false,
        code: 'INVALID_TENANT_SCOPE',
        message: 'Unable to derive a safe tenant scope for this multi-agent caller.',
      };
    }
    const validProjectId =
      projectId && SAFE_ID_RE.test(projectId) && !projectId.includes('..') ? projectId : undefined;
    return {
      ok: true,
      tenantAssertion: signTenantAssertion({
        secret,
        tenantId,
        ...(validProjectId ? { projectId: validProjectId } : {}),
      }),
    };
  }

  function resolveWorkspace(ownerId: string, args: Record<string, unknown>): {
    workspace?: ClonedRepoWorkspace;
    sessionId?: string;
    error?: { ok: false; summary: string; error: string; result: Record<string, unknown> };
  } {
    const sid = deps.resolveSessionIdForOwner(ownerId);
    if (!sid) {
      return {
        error: {
          ok: false,
          summary: 'No active Git session is bound to this Team AI owner.',
          error: 'GIT_SESSION_UNAVAILABLE',
          result: {
            code: 'GIT_SESSION_UNAVAILABLE',
            message: 'Connect a Git provider in Settings → Git Repositories from this session before running cloned workspace tools in Team AI.',
          },
        },
      };
    }
    const repoKey = asTrimmedString(args['repoKey']);
    if (!repoKey) {
      const workspaces = git.listWorkspaces(sid);
      if (workspaces.length === 1) {
        const ws = git.getWorkspace(sid, workspaces[0]!.repoKey);
        if (ws) return { workspace: ws, sessionId: sid };
      }
      return {
        error: {
          ok: false,
          summary: 'Missing repoKey for cloned Git workspace.',
          error: 'MISSING_REPO_KEY',
          result: {
            code: 'MISSING_REPO_KEY',
            availableRepoKeys: workspaces.map((w) => w.repoKey),
          },
        },
      };
    }
    const ws = git.getWorkspace(sid, repoKey);
    if (!ws) {
      return {
        error: {
          ok: false,
          summary: `Cloned workspace "${repoKey}" not found in this owner session.`,
          error: 'WORKSPACE_NOT_FOUND',
          result: { code: 'WORKSPACE_NOT_FOUND', repoKey },
        },
      };
    }
    return { workspace: ws, sessionId: sid };
  }

  return async (toolName, args, ctx) => {
    try {
      switch (toolName) {
        // ── Codespaces VM Control ──────────────────────────────────────────────
        case 'codespace_list': {
          const repoFilter = asTrimmedString(args['repo']);
          if (repoFilter && !isValidRepoFullName(repoFilter)) {
            return {
              ok: false,
              summary: 'Invalid repo filter (expected owner/repo).',
              error: 'INVALID_INPUT',
              result: { code: 'INVALID_INPUT', message: 'Expected owner/repo format.' },
            };
          }
          const { data: codespaces, source } = await runCodespacesOp(ctx.ownerId, (token) =>
            cs.listCodespaces(token, repoFilter ? { repoFullName: repoFilter } : undefined),
          );
          return {
            ok: true,
            summary: `Found ${codespaces.length} GitHub Codespace(s)${repoFilter ? ` for ${repoFilter}` : ''}.`,
            sourceReference: `github:codespaces:${source}`,
            result: { authSource: source, repoFilter: repoFilter || null, codespaces },
          };
        }

        case 'codespace_status': {
          const name = asTrimmedString(args['codespaceName']);
          if (!isValidCodespaceName(name)) {
            return {
              ok: false,
              summary: 'Missing or invalid codespaceName.',
              error: 'INVALID_INPUT',
              result: { code: 'INVALID_INPUT', message: 'Provide a valid Codespace name from codespace_list.' },
            };
          }
          const { data: codespace, source } = await runCodespacesOp(ctx.ownerId, (token) =>
            cs.getCodespace(token, name),
          );
          return {
            ok: true,
            summary: `Codespace "${codespace.name}" is currently ${codespace.state}.`,
            sourceReference: `github:codespaces:${codespace.name}`,
            result: { authSource: source, codespace },
          };
        }

        case 'codespace_start': {
          const name = asTrimmedString(args['codespaceName']);
          if (!isValidCodespaceName(name)) {
            return {
              ok: false,
              summary: 'Missing or invalid codespaceName.',
              error: 'INVALID_INPUT',
              result: { code: 'INVALID_INPUT', message: 'Provide a valid Codespace name from codespace_list.' },
            };
          }
          const { data: codespace, source } = await runCodespacesOp(ctx.ownerId, (token) =>
            cs.startCodespace(token, name),
          );
          return {
            ok: true,
            summary: `Requested start for Codespace "${codespace.name}" (state: ${codespace.state}).`,
            sourceReference: `github:codespaces:${codespace.name}:start`,
            result: {
              authSource: source,
              codespace,
              note: 'GitHub REST API starts the Codespace VM; the Docker rebuild worker starts via devcontainer postStartCommand (scripts/start-codespace-worker.sh --auto). Poll codespace_worker_health before running build stages.',
            },
          };
        }

        case 'codespace_stop': {
          const name = asTrimmedString(args['codespaceName']);
          if (!isValidCodespaceName(name)) {
            return {
              ok: false,
              summary: 'Missing or invalid codespaceName.',
              error: 'INVALID_INPUT',
              result: { code: 'INVALID_INPUT', message: 'Provide a valid Codespace name from codespace_list.' },
            };
          }
          const { data: codespace, source } = await runCodespacesOp(ctx.ownerId, (token) =>
            cs.stopCodespace(token, name),
          );
          return {
            ok: true,
            summary: `Requested stop for Codespace "${codespace.name}" (state: ${codespace.state}).`,
            sourceReference: `github:codespaces:${codespace.name}:stop`,
            result: { authSource: source, codespace },
          };
        }

        // ── Codespace Rebuild Worker ───────────────────────────────────────────
        case 'codespace_worker_health': {
          const workerUrl = env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
          if (!workerUrl) {
            return {
              ok: false,
              summary: 'Codespace rebuild worker is not configured on this server.',
              error: 'NOT_CONFIGURED',
              result: {
                code: 'NOT_CONFIGURED',
                message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server.',
              },
            };
          }
          const health = await worker.probeHealth(workerUrl);
          if (health.deployed && health.apktoolUsesSystemAapt === false) {
            return {
              ok: false,
              error: 'OUTDATED_WORKER_CONTAINER',
              summary:
                'Codespace rebuild worker container is outdated (missing --aapt fix for noexec /tmp). Run "git pull && bash scripts/start-codespace-worker.sh" inside your Codespace to rebuild and restart it before compiling.',
              sourceReference: 'worker:/health',
              result: {
                code: 'OUTDATED_WORKER_CONTAINER',
                health,
                message:
                  'Run "git pull && bash scripts/start-codespace-worker.sh" inside your Codespace to rebuild the Docker worker image with --aapt support.',
              },
            };
          }
          return {
            ok: true,
            summary: health.deployed
              ? `Codespace rebuild worker is online with tools: ${health.tools.join(', ') || 'ready'}.`
              : 'Codespace rebuild worker responded, but Android build tools are not deployed yet.',
            sourceReference: 'worker:/health',
            result: { health },
          };
        }

        case 'codespace_run_rebuild_stage': {
          const workerUrl = env['REA_REBUILD_WORKER_URL']?.trim() ?? '';
          const bearerToken = env['REA_REBUILD_BEARER_TOKEN']?.trim() ?? '';
          if (!workerUrl || !bearerToken) {
            return {
              ok: false,
              summary: 'Codespace rebuild worker is not configured on this server.',
              error: 'NOT_CONFIGURED',
              result: {
                code: 'NOT_CONFIGURED',
                message: 'Set REA_REBUILD_WORKER_URL and REA_REBUILD_BEARER_TOKEN on the backend server.',
              },
            };
          }
          const stage = asTrimmedString(args['stage']).toUpperCase();
          if (!isValidWorkerStage(stage)) {
            return {
              ok: false,
              summary: `Unsupported rebuild stage "${stage || '(empty)'}".`,
              error: 'INVALID_INPUT',
              result: { code: 'INVALID_INPUT', message: 'Only allowlisted Android rebuild stages are permitted.' },
            };
          }
          const projectId = asTrimmedString(args['projectId']);
          const sourceApkSha256 = asTrimmedString(args['sourceApkSha256']).toLowerCase();
          if (!projectId || !SHA256_RE.test(sourceApkSha256)) {
            return {
              ok: false,
              summary: 'Missing projectId or valid 64-char SHA-256 sourceApkSha256.',
              error: 'INVALID_INPUT',
              result: {
                code: 'INVALID_INPUT',
                message: 'Provide both projectId and a 64-character lowercase hex sourceApkSha256.',
              },
            };
          }
          const tenantAuth = buildWorkerTenantAssertion(ctx.ownerId, projectId);
          if (!tenantAuth.ok) {
            return {
              ok: false,
              summary: tenantAuth.message,
              error: tenantAuth.code,
              result: { code: tenantAuth.code, message: tenantAuth.message },
            };
          }
          const options =
            args['options'] && typeof args['options'] === 'object' && !Array.isArray(args['options'])
              ? (args['options'] as Record<string, unknown>)
              : {};
          const stageRes = await worker.runStage(
            workerUrl,
            bearerToken,
            { stage, projectId, sourceApkSha256, options },
            { tenantAssertion: tenantAuth.tenantAssertion },
          );
          return {
            ok: true,
            summary: `Completed Codespace rebuild stage "${stageRes.stage}": ${stageRes.detail}`,
            sourceReference: `worker:stage:${stageRes.stage}`,
            result: {
              stage: stageRes.stage,
              detail: stageRes.detail,
              output: stageRes.output,
            },
          };
        }

        // ── Shared Durable APK Rebuild Service ─────────────────────────────────
        case 'start_apk_rebuild': {
          const service = deps.getSharedRebuildService();
          if (!service) {
            return {
              ok: false,
              summary: 'Shared APK rebuild service is not initialized on this server.',
              error: 'SERVICE_UNAVAILABLE',
              result: { code: 'SERVICE_UNAVAILABLE', message: 'Shared rebuild service unavailable.' },
            };
          }
          const tenantOwnerId = resolveTenantScope(ctx.ownerId);
          if (!tenantOwnerId) {
            return {
              ok: false,
              summary: 'Unable to derive a safe owner scope for rebuild job.',
              error: 'INVALID_TENANT_SCOPE',
              result: { code: 'INVALID_TENANT_SCOPE' },
            };
          }
          const projectId = asTrimmedString(args['projectId']);
          const sourceApkSha256 = asTrimmedString(args['sourceApkSha256']).toLowerCase();
          if (!projectId || !SHA256_RE.test(sourceApkSha256)) {
            return {
              ok: false,
              summary: 'Missing projectId or valid 64-char SHA-256 sourceApkSha256.',
              error: 'INVALID_INPUT',
              result: {
                code: 'INVALID_INPUT',
                message: 'Provide both projectId and a 64-character lowercase hex sourceApkSha256.',
              },
            };
          }
          const res = await service.startApkRebuild(
            {
              projectId,
              sourceApkSha256,
              initiatedBy: 'team_ai',
              mode: asTrimmedString(args['mode']) === 'incremental' ? 'incremental' : 'clean',
              targetFormat: asTrimmedString(args['targetFormat']) === 'split_apks' ? 'split_apks' : 'single_apk',
              hasResourceEdits: Boolean(args['hasResourceEdits']),
              hasManifestEdits: Boolean(args['hasManifestEdits']),
              hasSmaliEdits: Boolean(args['hasSmaliEdits']),
              ...(asTrimmedString(args['idempotencyKey']) ? { idempotencyKey: asTrimmedString(args['idempotencyKey']) } : {}),
              ...(asTrimmedString(args['signingProfileId']) ? { signingProfileId: asTrimmedString(args['signingProfileId']) } : {}),
              ...(asTrimmedString(args['overlayArtifactId']) ? { overlayArtifactId: asTrimmedString(args['overlayArtifactId']) } : {}),
              ...(asTrimmedString(args['overlayManifestSha256']) ? { overlayManifestSha256: asTrimmedString(args['overlayManifestSha256']) } : {}),
              ...(asTrimmedString(args['smaliDirRelativePath']) ? { smaliDirRelativePath: asTrimmedString(args['smaliDirRelativePath']) } : {}),
              ...(args['allowUnsignedOutput'] === true ? { allowUnsignedOutput: true } : {}),
              ...(Array.isArray(args['edits']) ? { edits: args['edits'] as Array<Record<string, unknown>> } : {}),
              ...(Array.isArray(args['transformations'])
                ? { transformations: args['transformations'] as Array<Record<string, unknown>> }
                : {}),
              ...(Array.isArray(args['splitEntries'])
                ? { splitEntries: args['splitEntries'] as Array<Record<string, unknown>> }
                : {}),
              ...(Array.isArray(args['revisionIds'])
                ? { revisionIds: args['revisionIds'].filter((x): x is string => typeof x === 'string') }
                : {}),
            } as Parameters<typeof service.startApkRebuild>[0],
            tenantOwnerId,
          );
          if (!res.ok) {
            return {
              ok: false,
              summary: `Could not queue shared APK rebuild (${res.code}).`,
              error: res.code,
              result: { code: res.code, message: res.message, status: res.status },
            };
          }
          return {
            ok: true,
            summary: res.data.deduplicated
              ? `Returned existing shared rebuild job "${res.data.build.buildId}" (status: ${res.data.build.status}).`
              : `Queued shared durable APK rebuild job "${res.data.build.buildId}" (status: ${res.data.build.status}).`,
            sourceReference: `rebuild:${res.data.build.buildId}`,
            result: {
              build: res.data.build,
              deduplicated: res.data.deduplicated,
              durable: service.isDurable(),
              storageBackend: service.getStorageBackend(),
            },
          };
        }

        case 'get_apk_rebuild_status': {
          const service = deps.getSharedRebuildService();
          if (!service) {
            return {
              ok: false,
              summary: 'Shared APK rebuild service is not initialized on this server.',
              error: 'SERVICE_UNAVAILABLE',
              result: { code: 'SERVICE_UNAVAILABLE' },
            };
          }
          const tenantOwnerId = resolveTenantScope(ctx.ownerId);
          if (!tenantOwnerId) {
            return {
              ok: false,
              summary: 'Unable to derive a safe owner scope for rebuild lookup.',
              error: 'INVALID_TENANT_SCOPE',
              result: { code: 'INVALID_TENANT_SCOPE' },
            };
          }
          const action = asTrimmedString(args['action']).toLowerCase() || 'status';
          const buildId = asTrimmedString(args['buildId']);
          const projectId = asTrimmedString(args['projectId']) || undefined;
          if (action === 'list') {
            const builds = service.listApkRebuilds(tenantOwnerId, projectId);
            return {
              ok: true,
              summary: `Found ${builds.length} shared rebuild job(s).`,
              sourceReference: 'rebuild:list',
              result: { builds },
            };
          }
          if (!buildId) {
            return {
              ok: false,
              summary: `Missing buildId for action "${action}".`,
              error: 'INVALID_INPUT',
              result: { code: 'INVALID_INPUT', message: 'Provide buildId or use action: "list".' },
            };
          }
          if (action === 'status') {
            const res = service.getApkRebuildStatus(buildId, tenantOwnerId);
            if (!res.ok) {
              return { ok: false, summary: `Rebuild lookup failed (${res.code}).`, error: res.code, result: { code: res.code, message: res.message } };
            }
            return {
              ok: true,
              summary: `Rebuild "${buildId}" status: ${res.data.status}.`,
              sourceReference: `rebuild:${buildId}:status`,
              result: { build: res.data },
            };
          }
          if (action === 'report') {
            const res = service.getApkRebuildReport(buildId, tenantOwnerId);
            if (!res.ok) {
              return { ok: false, summary: `Rebuild report lookup failed (${res.code}).`, error: res.code, result: { code: res.code, message: res.message } };
            }
            return {
              ok: true,
              summary: `Loaded rebuild report for "${buildId}".`,
              sourceReference: `rebuild:${buildId}:report`,
              result: { report: res.data },
            };
          }
          if (action === 'download') {
            const res = service.getApkRebuildDownloadRef(buildId, tenantOwnerId);
            if (!res.ok) {
              return { ok: false, summary: `Rebuild artifact lookup failed (${res.code}).`, error: res.code, result: { code: res.code, message: res.message } };
            }
            return {
              ok: true,
              summary: `Verified artifact metadata ready for rebuild "${buildId}".`,
              sourceReference: `rebuild:${buildId}:download`,
              result: {
                buildId: res.data.buildId,
                artifact: res.data.artifact,
                streamUrl: `/api/rebuild-jobs/${encodeURIComponent(buildId)}/download?stream=1`,
              },
            };
          }
          return {
            ok: false,
            summary: `Unsupported action "${action}".`,
            error: 'INVALID_INPUT',
            result: { code: 'INVALID_INPUT', message: 'Allowed actions: status, report, list, download.' },
          };
        }

        // ── Multi-Provider Git Workspace Tools ─────────────────────────────────
        case 'git_get_status': {
          const sid = deps.resolveSessionIdForOwner(ctx.ownerId);
          const providers = GIT_PROVIDERS.map((p) => {
            const auth = resolveGitAuth(ctx.ownerId, p);
            return {
              provider: p,
              connected: Boolean(auth),
              authSource: auth?.source ?? null,
            };
          });
          const workspaces = sid ? git.listWorkspaces(sid) : [];
          return {
            ok: true,
            summary: `${providers.filter((p) => p.connected).length} Git provider(s) connected; ${workspaces.length} cloned workspace(s).`,
            sourceReference: 'git:status',
            result: { providers, workspaces },
          };
        }

        case 'git_list_repos': {
          const rawProvider = asTrimmedString(args['provider']).toLowerCase() || 'github';
          if (!isValidGitProvider(rawProvider)) {
            return { ok: false, summary: `Unsupported Git provider "${rawProvider}".`, error: 'INVALID_INPUT', result: { code: 'INVALID_INPUT' } };
          }
          const auth = resolveGitAuth(ctx.ownerId, rawProvider);
          if (!auth) {
            return {
              ok: false,
              summary: `Git provider "${rawProvider}" is not connected for this Team AI session.`,
              error: 'GIT_NOT_CONNECTED',
              result: { code: 'GIT_NOT_CONNECTED', provider: rawProvider },
            };
          }
          const repos = await git.listRepos(rawProvider, auth.token);
          return {
            ok: true,
            summary: `Listed ${repos.length} ${rawProvider} repository/repositories.`,
            sourceReference: `git:${rawProvider}:repos`,
            result: { provider: rawProvider, repos },
          };
        }

        case 'git_clone_repo': {
          const sid = deps.resolveSessionIdForOwner(ctx.ownerId);
          if (!sid) {
            return {
              ok: false,
              summary: 'No active session available to hold the cloned Git workspace.',
              error: 'GIT_SESSION_UNAVAILABLE',
              result: { code: 'GIT_SESSION_UNAVAILABLE' },
            };
          }
          const parsedUrl = args['repoUrl'] ? parseGitRepoUrl(args['repoUrl']) : null;
          const providerRaw = parsedUrl?.provider ?? (asTrimmedString(args['provider']).toLowerCase() || 'github');
          if (!isValidGitProvider(providerRaw)) {
            return { ok: false, summary: 'Invalid Git provider or repository URL.', error: 'INVALID_INPUT', result: { code: 'INVALID_INPUT' } };
          }
          const owner = parsedUrl?.owner ?? asTrimmedString(args['owner']);
          const repo = parsedUrl?.repo ?? asTrimmedString(args['repo']);
          const branch = asTrimmedString(args['branch']) || parsedUrl?.branch || undefined;
          if (!isValidGitOwnerPath(providerRaw, owner) || !isValidGitRepo(repo) || (branch && !isValidGitBranch(branch))) {
            return { ok: false, summary: 'Invalid repository owner, name, or branch.', error: 'INVALID_INPUT', result: { code: 'INVALID_INPUT' } };
          }
          const auth = resolveGitAuth(ctx.ownerId, providerRaw);
          const ws = await git.cloneRepo({
            provider: providerRaw,
            owner,
            repo,
            branch,
            token: auth?.token,
          });
          git.saveWorkspace(sid, ws);
          const summary = summarizeWorkspace(ws);
          return {
            ok: true,
            summary: `Cloned ${summary.fullName}@${summary.branch} (${summary.fileCount} files).`,
            sourceReference: `git:${ws.repoKey}`,
            result: { workspace: summary },
          };
        }

        case 'git_pull_repo': {
          const resolved = resolveWorkspace(ctx.ownerId, args);
          if (!resolved.workspace) return resolved.error!;
          const auth = resolveGitAuth(ctx.ownerId, resolved.workspace.provider);
          const pulled = await git.pullRepo(resolved.workspace, auth?.token);
          return {
            ok: true,
            summary: pulled.upToDate
              ? `${resolved.workspace.fullName}@${resolved.workspace.branch} is already up to date.`
              : `Pulled updates for ${resolved.workspace.fullName} (+${pulled.added.length}/~${pulled.modified.length}/-${pulled.removed.length}, ${pulled.conflicts.length} conflicts).`,
            sourceReference: `git:${resolved.workspace.repoKey}:pull`,
            result: pulled,
          };
        }

        case 'git_list_cloned_files': {
          const resolved = resolveWorkspace(ctx.ownerId, args);
          if (!resolved.workspace) return resolved.error!;
          const prefix = asTrimmedString(args['prefix']).replace(/^\/+/, '');
          const limit = Math.max(1, Math.min(500, Number(args['limit']) || 200));
          const allPaths = Array.from(resolved.workspace.files.keys())
            .filter((p) => !prefix || p.startsWith(prefix))
            .sort();
          const files = allPaths.slice(0, limit).map((p) => {
            const entry = resolved.workspace!.files.get(p)!;
            return { path: entry.path, byteSize: entry.byteSize, dirty: entry.dirty, conflict: entry.conflict };
          });
          return {
            ok: true,
            summary: `Listed ${files.length} of ${allPaths.length} file(s) in ${resolved.workspace.fullName}.`,
            sourceReference: `git:${resolved.workspace.repoKey}:files`,
            result: { repoKey: resolved.workspace.repoKey, totalMatched: allPaths.length, truncated: allPaths.length > files.length, files },
          };
        }

        case 'git_read_cloned_file': {
          const resolved = resolveWorkspace(ctx.ownerId, args);
          if (!resolved.workspace) return resolved.error!;
          const filePath = sanitizeGitFilePath(args['filePath'] ?? args['path']);
          if (!filePath) {
            return { ok: false, summary: 'Invalid or unsafe filePath.', error: 'INVALID_INPUT', result: { code: 'INVALID_INPUT' } };
          }
          const entry = resolved.workspace.files.get(filePath);
          if (!entry) {
            return { ok: false, summary: `File "${filePath}" not found in workspace.`, error: 'FILE_NOT_FOUND', result: { code: 'FILE_NOT_FOUND', filePath } };
          }
          const truncated = entry.content.length > MAX_CLONED_FILE_READ_CHARS;
          return {
            ok: true,
            summary: `Read ${filePath} (${entry.byteSize} bytes)${truncated ? ' [truncated]' : ''}.`,
            sourceReference: `git:${resolved.workspace.repoKey}:${filePath}`,
            result: {
              repoKey: resolved.workspace.repoKey,
              path: entry.path,
              byteSize: entry.byteSize,
              dirty: entry.dirty,
              conflict: entry.conflict,
              truncated,
              content: truncated ? entry.content.slice(0, MAX_CLONED_FILE_READ_CHARS) : entry.content,
            },
          };
        }

        case 'git_write_cloned_file': {
          const resolved = resolveWorkspace(ctx.ownerId, args);
          if (!resolved.workspace) return resolved.error!;
          const filePath = sanitizeGitFilePath(args['filePath'] ?? args['path']);
          if (!filePath) {
            return { ok: false, summary: 'Invalid or unsafe filePath.', error: 'INVALID_INPUT', result: { code: 'INVALID_INPUT' } };
          }
          const content = typeof args['content'] === 'string' ? args['content'] : null;
          if (content === null) {
            return { ok: false, summary: 'Missing string content.', error: 'INVALID_INPUT', result: { code: 'INVALID_INPUT' } };
          }
          const byteSize = Buffer.byteLength(content, 'utf8');
          if (byteSize > MAX_CLONED_FILE_WRITE_BYTES) {
            return { ok: false, summary: `File content exceeds ${MAX_CLONED_FILE_WRITE_BYTES} bytes.`, error: 'FILE_TOO_LARGE', result: { code: 'FILE_TOO_LARGE', byteSize } };
          }
          const existing = resolved.workspace.files.get(filePath);
          resolved.workspace.files.set(filePath, {
            path: filePath,
            content,
            byteSize,
            remoteSha: existing?.remoteSha ?? '',
            dirty: true,
            conflict: false,
          });
          resolved.workspace.deletedPaths.delete(filePath);
          return {
            ok: true,
            summary: `Staged ${filePath} (${byteSize} bytes) in ${resolved.workspace.fullName}.`,
            sourceReference: `git:${resolved.workspace.repoKey}:${filePath}`,
            result: { repoKey: resolved.workspace.repoKey, path: filePath, byteSize, dirty: true },
          };
        }

        case 'git_push_changes': {
          const resolved = resolveWorkspace(ctx.ownerId, args);
          if (!resolved.workspace) return resolved.error!;
          const auth = resolveGitAuth(ctx.ownerId, resolved.workspace.provider);
          if (!auth) {
            return {
              ok: false,
              summary: `Connect ${resolved.workspace.provider} in Settings before pushing changes.`,
              error: 'GIT_NOT_CONNECTED',
              result: { code: 'GIT_NOT_CONNECTED', provider: resolved.workspace.provider },
            };
          }
          const commitMessage = asTrimmedString(args['commitMessage']) || 'Update files from REA Team AI';
          const pushed = await git.pushChanges({
            workspace: resolved.workspace,
            token: auth.token,
            commitMessage,
          });
          return {
            ok: true,
            summary: `Pushed ${pushed.pushedFiles.length} updated and ${pushed.deletedFiles.length} deleted file(s) to ${resolved.workspace.fullName}@${resolved.workspace.branch}.`,
            sourceReference: pushed.commitUrl || `git:${resolved.workspace.repoKey}:${pushed.commitSha}`,
            result: pushed,
          };
        }

        case 'git_export_project_to_repo': {
          // APK artifacts and decompiled files live in client IndexedDB, not on the server.
          // If explicit pre-validated files are passed, allow pushing them; otherwise fail honestly.
          if (!Array.isArray(args['files']) || args['files'].length === 0) {
            return {
              ok: false,
              summary: 'Bulk APK project export requires client IndexedDB artifacts.',
              error: 'CLIENT_EXPORT_REQUIRED',
              result: {
                code: 'CLIENT_EXPORT_REQUIRED',
                message: 'Decompiled APK files live on the device (IndexedDB). Trigger git_export_project_to_repo from Chat AI on the device or pass an explicit files array.',
              },
            };
          }
          const parsedUrl = args['repoUrl'] ? parseGitRepoUrl(args['repoUrl']) : null;
          if (!parsedUrl) {
            return { ok: false, summary: 'Provide a valid HTTPS repoUrl to export files.', error: 'INVALID_INPUT', result: { code: 'INVALID_INPUT' } };
          }
          const auth = resolveGitAuth(ctx.ownerId, parsedUrl.provider);
          if (!auth) {
            return {
              ok: false,
              summary: `Connect ${parsedUrl.provider} in Settings before exporting.`,
              error: 'GIT_NOT_CONNECTED',
              result: { code: 'GIT_NOT_CONNECTED', provider: parsedUrl.provider },
            };
          }
          const files = args['files']
            .filter((f): f is { path: string; content: string } => Boolean(f && typeof f === 'object' && typeof (f as Record<string, unknown>).path === 'string' && typeof (f as Record<string, unknown>).content === 'string'))
            .map((f) => ({ path: sanitizeGitFilePath(f.path), content: f.content }))
            .filter((f): f is { path: string; content: string } => Boolean(f.path))
            .map((f) => ({ path: f.path, content: f.content, encoding: 'utf8' as const }));
          if (files.length === 0) {
            return { ok: false, summary: 'No valid exportable files provided.', error: 'INVALID_INPUT', result: { code: 'INVALID_INPUT' } };
          }
          const pushed = await git.pushBulkChunk({
            provider: parsedUrl.provider,
            token: auth.token,
            owner: parsedUrl.owner,
            repo: parsedUrl.repo,
            branch: asTrimmedString(args['branch']) || parsedUrl.branch || 'main',
            commitMessage: asTrimmedString(args['commitMessage']) || 'Export REA analysis bundle',
            files,
            commitNow: true,
          });
          return {
            ok: true,
            summary: `Exported ${files.length} file(s) to ${parsedUrl.owner}/${parsedUrl.repo}.`,
            sourceReference: pushed.commitUrl ?? `git:${parsedUrl.provider}:${parsedUrl.owner}/${parsedUrl.repo}`,
            result: pushed,
          };
        }

        default:
          return {
            ok: false,
            summary: `Unsupported server tool "${toolName}".`,
            error: 'UNKNOWN_SERVER_TOOL',
            result: { code: 'UNKNOWN_SERVER_TOOL', toolName },
          };
      }
    } catch (err) {
      if (err instanceof CodespacesApiError) {
        return {
          ok: false,
          summary: `Codespaces request failed (${err.code}): ${err.message}`,
          error: err.code,
          result: { code: err.code, status: err.status, message: err.message },
        };
      }
      if (err instanceof CodespaceWorkerError) {
        return {
          ok: false,
          summary: `Rebuild worker request failed (${err.code}): ${err.message}`,
          error: err.code,
          result: { code: err.code, status: err.status, message: err.message },
        };
      }
      const message = redactGitError(err, safeErrorText(err, `Server tool "${toolName}" failed.`));
      return {
        ok: false,
        summary: `Server tool "${toolName}" failed: ${message}`,
        error: 'SERVER_TOOL_ERROR',
        result: { code: 'SERVER_TOOL_ERROR', message },
      };
    }
  };
}

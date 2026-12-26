import { sanitizeRuntimeDetail } from '../core/logger';
import type { UpdateRequest } from '../core/models';
import { validateHostRebuildEndpoint } from './hostRebuildClient';
import {
  computeCombinedRevisionHash,
  type DebugTargetTransportAdapter,
} from './liveUpdateEngine';

export interface DebugSelfTestBridgeConfig {
  /** HTTPS endpoint or HTTP loopback-only (localhost / 127.0.0.1 / [::1]). */
  endpointUrl: string;
  /** Ephemeral in-memory Bearer token (never persisted to storage or logged). */
  bearerToken?: string | null;
  timeoutMs?: number;
  supportsRollback?: boolean;
}

const DEFAULT_BRIDGE_TIMEOUT_MS = 10_000;

function redactBridgeText(raw: string, token?: string | null): string {
  let out = raw;
  const clean = token?.trim();
  if (clean) out = out.split(clean).join('[REDACTED_TOKEN]');
  return sanitizeRuntimeDetail(out).text.slice(0, 320);
}

function buildBridgeHeaders(token?: string | null, hasJson = true): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (hasJson) headers['Content-Type'] = 'application/json';
  if (token?.trim()) headers.Authorization = `Bearer ${token.trim()}`;
  return headers;
}

/**
 * Concrete HTTP loopback / HTTPS client implementing `DebugTargetTransportAdapter`
 * for an explicitly paired, user-owned `android:debuggable="true"` self-test target.
 *
 * Security invariants:
 * - Rejects non-debuggable targets unconditionally (never touches release APKs).
 * - Permits HTTP strictly on loopback hosts; requires HTTPS elsewhere.
 * - Holds bearer tokens only in memory and redacts them from every error message.
 * - Performs explicit hash read-back verification and optional rollback.
 */
export function createDebugSelfTestBridgeAdapter(
  config: DebugSelfTestBridgeConfig,
  fetchFn: typeof fetch = globalThis.fetch,
): DebugTargetTransportAdapter {
  const endpointCheck = validateHostRebuildEndpoint(config.endpointUrl);
  const timeoutMs = Math.max(500, config.timeoutMs ?? DEFAULT_BRIDGE_TIMEOUT_MS);
  const supportsRollback = config.supportsRollback ?? true;

  async function bridgeFetch(
    path: string,
    init: RequestInit,
    externalSignal?: AbortSignal,
  ): Promise<Response> {
    if (!endpointCheck.ok) {
      throw new Error(endpointCheck.message);
    }
    if (typeof fetchFn !== 'function') {
      throw new Error('Fetch API is unavailable in this environment.');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Debug bridge timeout.')), timeoutMs);
    const onAbort = () => controller.abort(externalSignal?.reason ?? new Error('Cancelled.'));
    if (externalSignal) {
      if (externalSignal.aborted) onAbort();
      else externalSignal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      return await fetchFn(`${endpointCheck.normalizedBaseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
    }
  }

  return {
    adapterId: endpointCheck.ok
      ? `debug-self-test-${endpointCheck.isLoopback ? 'loopback' : 'https'}`
      : 'debug-self-test-invalid',
    adapterVersion: '1.0.0',
    supportsRollback,

    async pushAndReload(request: UpdateRequest, options?: { signal?: AbortSignal }) {
      if (!request.isDebuggableTarget) {
        return {
          appliedArtifactIds: [],
          failedArtifactIds: request.changes.map((c) => c.artifactId),
          observedHash: null,
          errorMessage: 'Refused: debug self-test bridge only accepts android:debuggable="true" targets.',
        };
      }
      if (!endpointCheck.ok) {
        return {
          appliedArtifactIds: [],
          failedArtifactIds: request.changes.map((c) => c.artifactId),
          observedHash: null,
          errorMessage: endpointCheck.message,
        };
      }

      const expectedHash = computeCombinedRevisionHash(request.changes);
      try {
        const res = await bridgeFetch(
          '/v1/debug-reload/apply',
          {
            method: 'POST',
            headers: buildBridgeHeaders(config.bearerToken, true),
            body: JSON.stringify({
              protocolVersion: '1.0',
              projectId: request.projectId,
              requestId: request.requestId,
              expectedHash,
              changes: request.changes.map((c) => ({
                artifactId: c.artifactId,
                artifactPath: c.artifactPath,
                format: c.format,
                content: c.content,
                preUpdateSha256: c.preUpdateSha256,
                postUpdateSha256: c.postUpdateSha256,
                revisionNumber: c.workingRevisionNumber,
              })),
            }),
          },
          options?.signal,
        );

        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok || body.ok !== true) {
          return {
            appliedArtifactIds: [],
            failedArtifactIds: request.changes.map((c) => c.artifactId),
            observedHash: null,
            errorMessage: redactBridgeText(
              typeof body.message === 'string' ? body.message : `Debug bridge returned HTTP ${res.status}.`,
              config.bearerToken,
            ),
          };
        }

        const appliedArtifactIds = Array.isArray(body.appliedArtifactIds)
          ? body.appliedArtifactIds.filter((x): x is string => typeof x === 'string')
          : request.changes.map((c) => c.artifactId);
        const failedArtifactIds = Array.isArray(body.failedArtifactIds)
          ? body.failedArtifactIds.filter((x): x is string => typeof x === 'string')
          : [];
        const observedHash = typeof body.observedHash === 'string' ? body.observedHash : null;

        return {
          appliedArtifactIds,
          failedArtifactIds,
          observedHash,
          targetProcessTerminated: Boolean(body.targetProcessTerminated),
        };
      } catch (err) {
        return {
          appliedArtifactIds: [],
          failedArtifactIds: request.changes.map((c) => c.artifactId),
          observedHash: null,
          errorMessage: redactBridgeText(
            err instanceof Error ? err.message : 'Debug self-test bridge request failed.',
            config.bearerToken,
          ),
        };
      }
    },

    async readTargetHash(request: UpdateRequest): Promise<string | null> {
      if (!request.isDebuggableTarget || !endpointCheck.ok) return null;
      try {
        const res = await bridgeFetch(
          `/v1/debug-reload/hash?projectId=${encodeURIComponent(request.projectId)}`,
          {
            method: 'GET',
            headers: buildBridgeHeaders(config.bearerToken, false),
          },
        );
        if (!res.ok) return null;
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        return typeof body.observedHash === 'string' ? body.observedHash : null;
      } catch {
        return null;
      }
    },

    async rollbackChanges(request: UpdateRequest, appliedArtifactIds: string[]) {
      if (!supportsRollback) {
        return { ok: false, detail: 'Rollback is disabled on this debug bridge configuration.' };
      }
      if (!request.isDebuggableTarget || !endpointCheck.ok) {
        return { ok: false, detail: 'Rollback rejected: invalid debug target or bridge endpoint.' };
      }
      try {
        const res = await bridgeFetch('/v1/debug-reload/rollback', {
          method: 'POST',
          headers: buildBridgeHeaders(config.bearerToken, true),
          body: JSON.stringify({
            protocolVersion: '1.0',
            projectId: request.projectId,
            requestId: request.requestId,
            appliedArtifactIds,
          }),
        });
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok || body.ok !== true) {
          return {
            ok: false,
            detail: redactBridgeText(
              typeof body.message === 'string' ? body.message : `Rollback failed with HTTP ${res.status}.`,
              config.bearerToken,
            ),
          };
        }
        return {
          ok: true,
          detail: redactBridgeText(
            typeof body.detail === 'string'
              ? body.detail
              : `Rolled back ${appliedArtifactIds.length} debug overlay artifact(s).`,
            config.bearerToken,
          ),
        };
      } catch (err) {
        return {
          ok: false,
          detail: redactBridgeText(
            err instanceof Error ? err.message : 'Rollback request failed.',
            config.bearerToken,
          ),
        };
      }
    },
  };
}

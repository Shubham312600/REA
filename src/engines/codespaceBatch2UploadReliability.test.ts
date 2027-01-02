import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { APP_BUILD_INFO } from '../core/security';
import { createHostArtifactStore } from '../../server/rebuild/artifactStore';
import { classifyCodespacesFetchError } from '../features/github/codespacesClient';
import {
  sha256HexBytes,
  uploadApkBytesToCodespace,
} from '../features/github/codespacesArtifactBridge';
import {
  drainPendingClientTools,
  type MultiAgentApiClient,
} from '../features/ai/multiAgent/multiAgentClient';

describe('Codespace Batch 2 — Upload Reliability, Heartbeats & Error Clarity', () => {
  it('aborts unfinalized uploads, blocks wrong-owner abort, and frees quota slots', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rea-batch2-store-'));
    try {
      const store = createHostArtifactStore({
        workspaceRoot: root,
        maxActiveUploadsPerOwner: 1,
      });
      const fakeSha = 'a'.repeat(64);
      const init1 = store.initUpload({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        fileName: 'MovieBox.apk',
        totalBytes: 2048,
        expectedSha256: fakeSha,
        chunkSizeBytes: 1024,
      });
      assert.equal(init1.ok, true);
      if (!init1.ok) return;

      // Second upload fails with 429 while first is active
      const blocked = store.initUpload({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        fileName: 'MovieBox2.apk',
        totalBytes: 2048,
        expectedSha256: fakeSha,
        chunkSizeBytes: 1024,
      });
      assert.equal(blocked.ok, false);
      if (!blocked.ok) assert.equal(blocked.status, 429);

      // Wrong owner cannot abort
      const denied = store.abortUpload(init1.data.uploadId, 'owner_b');
      assert.equal(denied.ok, false);
      if (!denied.ok) assert.equal(denied.status, 403);

      // Correct owner aborts and frees quota slot immediately
      const aborted = store.abortUpload(init1.data.uploadId, 'owner_a');
      assert.equal(aborted.ok, true);
      assert.equal(store.getWorkspaceCounts().uploads, 0);

      const initAfter = store.initUpload({
        ownerId: 'owner_a',
        projectId: 'proj_1',
        fileName: 'MovieBox_retry.apk',
        totalBytes: 2048,
        expectedSha256: fakeSha,
        chunkSizeBytes: 1024,
      });
      assert.equal(initAfter.ok, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('classifies abort, timeout, and network/CORS fetch errors distinctly', () => {
    const aborted = classifyCodespacesFetchError(new Error('aborted'), { externalAborted: true });
    assert.equal(aborted.code, 'ABORTED');

    const timedOut = classifyCodespacesFetchError(new Error('aborted'), { timedOut: true });
    assert.equal(timedOut.code, 'REQUEST_TIMEOUT');

    const corsNet = classifyCodespacesFetchError(new TypeError('Failed to fetch'));
    assert.equal(corsNet.code, 'NETWORK_ERROR');
    assert.match(corsNet.message, /CORS|REA_ALLOWED_ORIGINS/i);
  });

  it('forwards AbortSignal to init/chunk/finalize, backs off retries, and aborts leaked sessions on failure', async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const sha = await sha256HexBytes(bytes);
    const controller = new AbortController();
    let initSignal: AbortSignal | undefined;
    let chunkAttempts = 0;
    const abortedIds: string[] = [];

    const failed = await uploadApkBytesToCodespace(
      {
        projectId: 'proj_1',
        fileName: 'MovieBox.apk',
        bytes,
        chunkSizeBytes: 1024,
        signal: controller.signal,
      },
      {
        maxChunkRetries: 2,
        retryBaseDelayMs: 5,
        initUpload: async (params) => {
          initSignal = params.signal;
          return {
            ok: true,
            authSource: 'github_oauth',
            data: {
              uploadId: 'upl_cleanup_01',
              projectId: params.projectId,
              fileName: params.fileName,
              totalBytes: params.totalBytes,
              chunkSizeBytes: 1024,
              expectedChunkCount: 1,
              expectedSha256: sha,
              receivedChunkIndices: [],
              bytesReceived: 0,
              expiresAtEpochMs: Date.now() + 60_000,
              finalized: false,
            },
          };
        },
        uploadChunk: async () => {
          chunkAttempts += 1;
          return {
            ok: false,
            code: 'NETWORK_ERROR',
            message: 'Network or CORS error reaching REA backend.',
            status: 0,
          };
        },
        abortUpload: async (uploadId) => {
          abortedIds.push(uploadId);
          return {
            ok: true,
            authSource: 'github_oauth',
            data: { aborted: true, uploadId },
          };
        },
      },
    );

    assert.equal(failed.ok, false);
    assert.equal(initSignal, controller.signal);
    assert.equal(chunkAttempts, 3);
    assert.deepEqual(abortedIds, ['upl_cleanup_01']);

    // Non-transient ABORTED stops immediately without retrying
    let abortAttempts = 0;
    const abortedUpload = await uploadApkBytesToCodespace(
      {
        projectId: 'proj_1',
        fileName: 'MovieBox.apk',
        bytes,
        chunkSizeBytes: 1024,
      },
      {
        maxChunkRetries: 2,
        retryBaseDelayMs: 5,
        initUpload: async (params) => ({
          ok: true,
          authSource: 'github_oauth',
          data: {
            uploadId: 'upl_cleanup_02',
            projectId: params.projectId,
            fileName: params.fileName,
            totalBytes: params.totalBytes,
            chunkSizeBytes: 1024,
            expectedChunkCount: 1,
            expectedSha256: sha,
            receivedChunkIndices: [],
            bytesReceived: 0,
            expiresAtEpochMs: Date.now() + 60_000,
            finalized: false,
          },
        }),
        uploadChunk: async () => {
          abortAttempts += 1;
          return { ok: false, code: 'ABORTED', message: 'Cancelled.', status: 0 };
        },
        abortUpload: async (uploadId) => {
          abortedIds.push(uploadId);
          return { ok: true, authSource: 'github_oauth', data: { aborted: true, uploadId } };
        },
      },
    );
    assert.equal(abortedUpload.ok, false);
    assert.equal(abortAttempts, 1);
    assert.ok(abortedIds.includes('upl_cleanup_02'));
  });

  it('streams throttled progress heartbeats from drainPendingClientTools to reportClientToolProgress', async () => {
    const progressEvents: Array<{ status: string; progressPercent?: number; message?: string }> = [];
    let clockMs = 10_000;
    const mockClient = {
      getClientSessionId: () => 'cli_test',
      listPendingClientTools: async () => ({
        requests: [
          {
            requestId: 'req_up_1',
            toolName: 'codespace_upload_active_apk',
            arguments: {},
            nonce: 'a'.repeat(32),
            expiresAtMs: clockMs + 60_000,
          },
        ],
      }),
      acknowledgeClientTool: async () => ({ ok: true }),
      reportClientToolProgress: async (_runId: string, _reqId: string, payload: { status: string; progressPercent?: number; message?: string }) => {
        progressEvents.push(payload);
        return { ok: true };
      },
      submitClientToolResult: async () => ({ ok: true }),
    } as unknown as MultiAgentApiClient;

    const outcome = await drainPendingClientTools({
      client: mockClient,
      runId: 'run_1',
      nowMs: () => clockMs,
      toolRunner: async (_tool, _args, _signal, onProgress) => {
        onProgress?.('Uploading chunk 1/10 (10%)…', 10);
        clockMs += 500;
        onProgress?.('Uploading chunk 2/10 (20%)…', 20); // >=5% jump fires
        clockMs += 200;
        onProgress?.('Uploading chunk 2/10 (21%)…', 21); // throttled
        clockMs += 2_000;
        onProgress?.('Uploading chunk 5/10 (50%)…', 50); // >=1.5s elapsed fires
        return { ok: true, summary: 'Uploaded ok', data: { artifactId: 'art_1', sha256Hex: 'b'.repeat(64) } };
      },
    });

    assert.equal(outcome.executed, 1);
    const runningUpdates = progressEvents.filter((e) => e.status === 'running' && e.message);
    assert.deepEqual(
      runningUpdates.map((e) => e.progressPercent),
      [20, 50],
    );
  });

  it('wires abort routes, extended transfer timeout, and NETWORK_ERROR/CORS/AUTH hints', () => {
    const serverSrc = readFileSync(resolve('server.ts'), 'utf8');
    const hostSrc = readFileSync(resolve('server/rebuild/hostServer.ts'), 'utf8');
    const workerClientSrc = readFileSync(resolve('server/codespaceWorkerClient.ts'), 'utf8');
    const orchSrc = readFileSync(resolve('server/multiAgent/orchestrator.ts'), 'utf8');
    const toolBrokerSrc = readFileSync(resolve('server/multiAgent/toolBroker.ts'), 'utf8');
    const execSrc = readFileSync(resolve('src/features/ai/reaToolExecutor.ts'), 'utf8');

    assert.match(serverSrc, /app\.delete\('\/api\/github\/codespaces\/worker\/uploads\/:uploadId'/);
    assert.match(hostSrc, /DELETE \/v1\/rebuild\/uploads\/:uploadId/);
    assert.match(workerClientSrc, /export async function abortCodespaceUpload/);
    assert.match(orchSrc, /codespace_upload_active_apk[\s\S]*codespace_download_artifact/);
    assert.match(orchSrc, /WORKER_UNREACHABLE\|NETWORK_ERROR\|REQUEST_TIMEOUT/);
    assert.match(toolBrokerSrc, /idleTimeoutMs/);
    assert.match(execSrc, /Failed to upload "\$\{fileName\}" to Codespace worker \(\$\{uploaded\.code\}\): \$\{detail\}/);
  });

  it('keeps package.json and APP_BUILD_INFO synchronized at >= 2.2.6 (283)', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string };
    assert.equal(pkg.version, APP_BUILD_INFO.versionName);
    assert.ok(APP_BUILD_INFO.versionCode >= 283);
  });
});

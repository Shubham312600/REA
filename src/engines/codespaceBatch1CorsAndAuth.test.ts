import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { APP_BUILD_INFO } from '../core/security';
import {
  buildCodespaceAuthHeaders,
  resolveCodespaceAuthHeaders,
} from '../features/github/codespacesClient';
import {
  downloadAndVerifyCodespaceArtifact,
  sha256HexBytes,
  uploadApkBytesToCodespace,
} from '../features/github/codespacesArtifactBridge';

describe('Codespace Batch 1 — CORS, Auth & Tenant Identity Alignment', () => {
  it('configures server /api CORS headers for PUT, X-Chunk-Sha256, Range, and exposed download headers without wildcard origin', () => {
    const serverSrc = readFileSync(resolve('server.ts'), 'utf8');
    assert.equal(serverSrc.includes("Access-Control-Allow-Origin', '*'"), false);
    assert.match(serverSrc, /Access-Control-Allow-Methods',\s*'GET,POST,PUT,DELETE,OPTIONS'/);
    assert.match(
      serverSrc,
      /Access-Control-Allow-Headers',\s*\n?\s*'Content-Type, Authorization, X-Requested-With, X-Chunk-Sha256, Range'/,
    );
    assert.match(
      serverSrc,
      /Access-Control-Expose-Headers',\s*\n?\s*'X-Artifact-Sha256, Content-Range, Accept-Ranges, Content-Length, Content-Disposition'/,
    );
  });

  it('mounts Firebase Bearer auth middleware across Team AI, Codespaces proxy, and shared rebuild jobs', () => {
    const serverSrc = readFileSync(resolve('server.ts'), 'utf8');
    assert.match(serverSrc, /app\.use\('\/api\/ai',\s*attachFirebaseUser\)/);
    assert.match(serverSrc, /app\.use\('\/api\/github\/codespaces',\s*attachFirebaseUser\)/);
    assert.match(serverSrc, /app\.use\('\/api\/rebuild-jobs',\s*attachFirebaseUser\)/);
  });

  it('includes X-REA-Tenant-Assertion in worker CORS headers while keeping strict origin matching', () => {
    const hostSrc = readFileSync(resolve('server/rebuild/hostServer.ts'), 'utf8');
    assert.match(hostSrc, /if \(allowedOrigin && origin && origin === allowedOrigin\)/);
    assert.match(
      hostSrc,
      /Authorization, Content-Type, X-Chunk-Sha256, Range, X-REA-Tenant-Assertion/,
    );
  });

  it('attaches explicit/dynamic Firebase or Team AI session tokens without overwriting Authorization', async () => {
    const withExplicit = buildCodespaceAuthHeaders({ 'Content-Type': 'application/json' }, 'fb-jwt-token');
    assert.equal(withExplicit['Authorization'], 'Bearer fb-jwt-token');
    assert.equal(withExplicit['Content-Type'], 'application/json');

    const preserved = buildCodespaceAuthHeaders({ authorization: 'Bearer custom-existing' }, 'fb-jwt-token');
    assert.equal(preserved['authorization'], 'Bearer custom-existing');
    assert.equal(preserved['Authorization'], undefined);

    const resolved = await resolveCodespaceAuthHeaders(
      { 'X-Test': '1' },
      async () => '  session-bearer-token  ',
    );
    assert.equal(resolved['Authorization'], 'Bearer session-bearer-token');
    assert.equal(resolved['X-Test'], '1');

    const whenProviderThrows = await resolveCodespaceAuthHeaders(undefined, async () => {
      throw new Error('token fetch failed');
    });
    assert.equal(whenProviderThrows['Authorization'], undefined);
  });

  it('forwards the exact same resolved auth token across upload init, chunk, and finalize', async () => {
    const payload = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const expectedSha = await sha256HexBytes(payload);
    const seenTokens: Array<string | null | undefined> = [];
    let providerCalls = 0;

    const res = await uploadApkBytesToCodespace(
      {
        projectId: 'proj_1',
        fileName: 'MovieBox v4.0.05.1217.02 Premium.apk',
        bytes: payload,
        chunkSizeBytes: 1024,
        getAuthToken: async () => {
          providerCalls += 1;
          return 'shared-owner-token';
        },
      },
      {
        initUpload: async (params) => {
          seenTokens.push(params.authToken);
          return {
            ok: true,
            authSource: 'session_bearer' as unknown as 'github_oauth',
            data: {
              uploadId: 'upl_test1234',
              projectId: params.projectId,
              fileName: params.fileName,
              totalBytes: params.totalBytes,
              chunkSizeBytes: 1024,
              expectedChunkCount: 1,
              expectedSha256: expectedSha,
              receivedChunkIndices: [],
              bytesReceived: 0,
              expiresAtEpochMs: Date.now() + 60_000,
              finalized: false,
            },
          };
        },
        uploadChunk: async (params) => {
          seenTokens.push(params.authToken);
          return {
            ok: true,
            authSource: 'session_bearer' as unknown as 'github_oauth',
            data: {
              uploadId: params.uploadId,
              projectId: 'proj_1',
              fileName: 'MovieBox_v4.0.05.1217.02_Premium.apk',
              totalBytes: payload.byteLength,
              chunkSizeBytes: 1024,
              expectedChunkCount: 1,
              expectedSha256: expectedSha,
              receivedChunkIndices: [0],
              bytesReceived: payload.byteLength,
              expiresAtEpochMs: Date.now() + 60_000,
              finalized: false,
            },
          };
        },
        finalizeUpload: async (_uploadId, authToken) => {
          seenTokens.push(authToken);
          return {
            ok: true,
            authSource: 'session_bearer' as unknown as 'github_oauth',
            data: {
              artifactId: 'art_test1234',
              projectId: 'proj_1',
              fileName: 'MovieBox_v4.0.05.1217.02_Premium.apk',
              relativePath: 'artifacts/owner/proj_1/art_test1234/MovieBox_v4.0.05.1217.02_Premium.apk',
              byteSize: payload.byteLength,
              sha256Hex: expectedSha,
              contentType: 'application/vnd.android.package-archive',
              createdAtEpochMs: Date.now(),
              expiresAtEpochMs: Date.now() + 60_000,
            },
          };
        },
      },
    );

    assert.equal(res.ok, true);
    assert.equal(providerCalls, 1);
    assert.deepEqual(seenTokens, [
      'shared-owner-token',
      'shared-owner-token',
      'shared-owner-token',
    ]);
  });

  it('forwards the exact same resolved auth token across artifact metadata and download fetch', async () => {
    const payload = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 8, 7]);
    const expectedSha = await sha256HexBytes(payload);
    let metaToken: string | null | undefined;
    let downloadHeader: string | undefined;

    const res = await downloadAndVerifyCodespaceArtifact(
      {
        artifactId: 'art_dl1234',
        expectedSha256: expectedSha,
        getAuthToken: async () => 'shared-dl-token',
      },
      {
        getArtifactMeta: async (_id, authToken) => {
          metaToken = authToken;
          return {
            ok: true,
            authSource: 'github_oauth',
            data: {
              artifactId: 'art_dl1234',
              projectId: 'proj_1',
              fileName: 'signed.apk',
              relativePath: 'artifacts/owner/proj_1/art_dl1234/signed.apk',
              byteSize: payload.byteLength,
              sha256Hex: expectedSha,
              contentType: 'application/vnd.android.package-archive',
              createdAtEpochMs: Date.now(),
              expiresAtEpochMs: Date.now() + 60_000,
            },
          };
        },
        getDownloadUrl: (id) => `https://example.test/api/github/codespaces/worker/artifacts/${id}/download`,
        fetchImpl: async (_input, init) => {
          const headers = (init?.headers ?? {}) as Record<string, string>;
          downloadHeader = headers['Authorization'];
          return new Response(payload, {
            status: 200,
            headers: {
              'Content-Type': 'application/vnd.android.package-archive',
              'Content-Length': String(payload.byteLength),
              'X-Artifact-Sha256': expectedSha,
            },
          });
        },
      },
    );

    assert.equal(res.ok, true);
    assert.equal(metaToken, 'shared-dl-token');
    assert.equal(downloadHeader, 'Bearer shared-dl-token');
  });

  it('keeps package.json and APP_BUILD_INFO version synchronized', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string };
    assert.equal(pkg.version, APP_BUILD_INFO.versionName);
    assert.ok(APP_BUILD_INFO.versionCode >= 282);
  });
});

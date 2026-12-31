import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  deleteCodespaceArtifact,
  finalizeCodespaceUpload,
  getCodespaceArtifactMeta,
  initCodespaceUpload,
  openCodespaceArtifactDownload,
  runCodespaceWorkerStage,
  uploadCodespaceChunk,
} from '../../server/codespaceWorkerClient.ts';
import { createHostRebuildServer } from '../../server/rebuild/hostServer.ts';
import {
  deriveSafeTenantId,
  signTenantAssertion,
  verifyTenantAssertion,
} from '../../server/rebuild/tenantAssertion.ts';

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

const TEST_BEARER = 'b3_shared_worker_bearer_token_0123456789';
const TEST_TENANT_SECRET = 'b3_tenant_hmac_secret_abcdefghijklmnopqrstuvwxyz';

describe('Audit Remediation Batch 3: tenant-bound worker security & cross-user isolation', () => {
  it('signs and verifies short-lived HMAC-SHA256 tenant assertions and rejects tampering/expiry/scope mismatch', () => {
    const nowMs = 1_700_000_000_000;
    const tenantA = deriveSafeTenantId('fb:alice@example.com');
    const tenantB = deriveSafeTenantId('fb:bob@example.com');

    assert.match(tenantA, /^t_[a-f0-9]{24}$/);
    assert.notEqual(tenantA, tenantB);
    assert.equal(tenantA.includes('alice'), false);

    const token = signTenantAssertion({
      secret: TEST_TENANT_SECRET,
      tenantId: tenantA,
      projectId: 'proj_alpha',
      buildId: 'rbj_build_1',
      ttlSeconds: 120,
      nowMs,
    });

    const ok = verifyTenantAssertion(token, TEST_TENANT_SECRET, {
      expectedProjectId: 'proj_alpha',
      expectedBuildId: 'rbj_build_1',
      nowMs: nowMs + 60_000,
    });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.claims.tenantId, tenantA);
      assert.equal(ok.claims.projectId, 'proj_alpha');
      assert.equal(ok.claims.buildId, 'rbj_build_1');
    }

    // Missing token
    const missing = verifyTenantAssertion(undefined, TEST_TENANT_SECRET, { nowMs });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.code, 'MISSING_TENANT_ASSERTION');

    // Wrong secret
    const wrongSecret = verifyTenantAssertion(token, 'another_secret_value_0123456789', { nowMs });
    assert.equal(wrongSecret.ok, false);
    if (!wrongSecret.ok) assert.equal(wrongSecret.code, 'INVALID_TENANT_ASSERTION');

    // Tampered payload
    const [ver, payload, sig] = token.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        tenantId: tenantB,
        projectId: 'proj_alpha',
        iat: Math.floor(nowMs / 1000),
        exp: Math.floor(nowMs / 1000) + 120,
        jti: '11111111-2222-3333-4444-555555555555',
      }),
    ).toString('base64url');
    const tampered = verifyTenantAssertion(`${ver}.${tamperedPayload}.${sig}`, TEST_TENANT_SECRET, { nowMs });
    assert.equal(tampered.ok, false);
    assert.notEqual(payload, tamperedPayload);

    // Expired token (past clock skew)
    const expired = verifyTenantAssertion(token, TEST_TENANT_SECRET, {
      nowMs: nowMs + 200_000,
    });
    assert.equal(expired.ok, false);
    if (!expired.ok) assert.equal(expired.code, 'TENANT_ASSERTION_EXPIRED');

    // Scope mismatch on projectId & buildId
    const badProject = verifyTenantAssertion(token, TEST_TENANT_SECRET, {
      expectedProjectId: 'proj_other',
      nowMs,
    });
    assert.equal(badProject.ok, false);
    if (!badProject.ok) {
      assert.equal(badProject.status, 403);
      assert.equal(badProject.code, 'TENANT_SCOPE_MISMATCH');
    }

    const badBuild = verifyTenantAssertion(token, TEST_TENANT_SECRET, {
      expectedBuildId: 'rbj_other',
      nowMs,
    });
    assert.equal(badBuild.ok, false);
    if (!badBuild.ok) {
      assert.equal(badBuild.status, 403);
      assert.equal(badBuild.code, 'TENANT_SCOPE_MISMATCH');
    }
  });

  it('enforces end-to-end cross-tenant isolation, anti-spoofing, and project scoping over HTTP', async () => {
    const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'rea-b3-tenant-'));
    const seenStagePayloads: Array<Record<string, unknown>> = [];

    const { server } = createHostRebuildServer({
      bearerToken: TEST_BEARER,
      tenantSigningSecret: TEST_TENANT_SECRET,
      requireTenantAssertion: true,
      workspaceRoot,
      probeToolchain: async () => ({
        deployed: true,
        availableToolNames: ['apktool', 'zipalign', 'apksigner'],
        missingRequiredTools: [],
        toolchain: {
          profileId: 'test',
          aapt2Version: '35.0.0',
          baksmaliVersion: '2.5.2',
          zipalignVersion: '35.0.0',
          apksignerVersion: '35.0.0',
          jdkVersion: '17',
          deployed: true,
        },
        diagnostics: [],
      }),
      executeStage: async ({ payload }) => {
        seenStagePayloads.push(payload);
        return {
          ok: true,
          data: {
            detail: 'Stage executed under tenant isolation.',
          },
        };
      },
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const tenantA = deriveSafeTenantId('fb:user_alice');
    const tenantB = deriveSafeTenantId('fb:user_bob');
    const assertionA = signTenantAssertion({ secret: TEST_TENANT_SECRET, tenantId: tenantA });
    const assertionAProj1 = signTenantAssertion({
      secret: TEST_TENANT_SECRET,
      tenantId: tenantA,
      projectId: 'proj_a1',
    });
    const assertionB = signTenantAssertion({ secret: TEST_TENANT_SECRET, tenantId: tenantB });

    try {
      // 1. /health truthfully advertises tenantAssertionsRequired without leaking secret
      const healthRes = await fetch(`${baseUrl}/health`);
      const healthJson = (await healthRes.json()) as Record<string, unknown>;
      assert.equal(healthRes.status, 200);
      assert.equal(healthJson.tenantAssertionsRequired, true);
      assert.equal(JSON.stringify(healthJson).includes(TEST_TENANT_SECRET), false);

      // 2. Bearer token alone WITHOUT signed tenant assertion MUST fail 401
      const noAssertionRes = await fetch(`${baseUrl}/v1/rebuild/jobs`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_BEARER}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          projectId: 'proj_a1',
          sourceApkSha256: sha256Hex('apk'),
          operations: ['REPACKAGE'],
          signingProfileId: 'debug',
        }),
      });
      assert.equal(noAssertionRes.status, 401);

      // 3. Tenant A uploads an artifact using codespaceWorkerClient forwarding X-REA-Tenant-Assertion
      const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 10, 20, 30, 40]);
      const apkSha = sha256Hex(apkBytes);
      const upload = await initCodespaceUpload(
        baseUrl,
        TEST_BEARER,
        {
          projectId: 'proj_a1',
          fileName: 'base.apk',
          totalBytes: apkBytes.byteLength,
          expectedSha256: apkSha,
        },
        { tenantAssertion: assertionAProj1 },
      );
      assert.equal(upload.ownerId, tenantA);

      await uploadCodespaceChunk(
        baseUrl,
        TEST_BEARER,
        {
          uploadId: upload.uploadId,
          chunkIndex: 0,
          data: apkBytes,
          expectedChunkSha256: apkSha,
        },
        { tenantAssertion: assertionAProj1 },
      );

      const artifactA = await finalizeCodespaceUpload(baseUrl, TEST_BEARER, upload.uploadId, {
        tenantAssertion: assertionAProj1,
      });
      assert.equal(artifactA.ownerId, tenantA);
      assert.equal(artifactA.sha256Hex, apkSha);

      // 4. Tenant A can read metadata and download own artifact
      const metaA = await getCodespaceArtifactMeta(baseUrl, TEST_BEARER, artifactA.artifactId, {
        tenantAssertion: assertionAProj1,
      });
      assert.equal(metaA.artifactId, artifactA.artifactId);
      const dlA = await openCodespaceArtifactDownload(
        baseUrl,
        TEST_BEARER,
        artifactA.artifactId,
        undefined,
        { tenantAssertion: assertionAProj1 },
      );
      assert.equal(dlA.status, 200);
      assert.deepEqual(new Uint8Array(await dlA.arrayBuffer()), apkBytes);

      // 5. Tenant B CANNOT read, download, delete, or reference Tenant A's artifact
      await assert.rejects(
        () => getCodespaceArtifactMeta(baseUrl, TEST_BEARER, artifactA.artifactId, { tenantAssertion: assertionB }),
        /another owner|denied|403/i,
      );
      await assert.rejects(
        () => openCodespaceArtifactDownload(baseUrl, TEST_BEARER, artifactA.artifactId, undefined, { tenantAssertion: assertionB }),
        /another owner|denied|403/i,
      );
      await assert.rejects(
        () => deleteCodespaceArtifact(baseUrl, TEST_BEARER, artifactA.artifactId, { tenantAssertion: assertionB }),
        /another owner|denied|403/i,
      );
      await assert.rejects(
        () =>
          runCodespaceWorkerStage(
            baseUrl,
            TEST_BEARER,
            {
              stage: 'DECODE_AND_STAGE',
              projectId: 'proj_b1',
              sourceApkSha256: apkSha,
              options: { inputArtifactId: artifactA.artifactId },
            },
            { tenantAssertion: assertionB },
          ),
        /another owner|denied|403/i,
      );

      // 6. Project-scoped assertion for proj_a1 CANNOT access proj_a2
      await assert.rejects(
        () =>
          initCodespaceUpload(
            baseUrl,
            TEST_BEARER,
            {
              projectId: 'proj_a2',
              fileName: 'base.apk',
              totalBytes: apkBytes.byteLength,
              expectedSha256: apkSha,
            },
            { tenantAssertion: assertionAProj1 },
          ),
        /not authorized for the requested projectId/i,
      );

      // 7. Tenant B CANNOT spoof body.ownerId = tenantA on /v1/rebuild/jobs or /v1/rebuild/stage
      const jobBRes = await fetch(`${baseUrl}/v1/rebuild/jobs`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_BEARER}`,
          'X-REA-Tenant-Assertion': assertionB,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ownerId: tenantA, // spoof attempt!
          projectId: 'proj_b1',
          sourceApkSha256: apkSha,
          operations: ['REPACKAGE'],
          signingProfileId: 'debug',
        }),
      });
      assert.equal(jobBRes.status, 201);
      const jobBJson = (await jobBRes.json()) as { ok: true; job: { jobId: string; ownerId: string } };
      assert.equal(jobBJson.job.ownerId, tenantB);

      // Tenant A CANNOT read or cancel Tenant B's job
      const crossGet = await fetch(`${baseUrl}/v1/rebuild/jobs/${jobBJson.job.jobId}`, {
        headers: { Authorization: `Bearer ${TEST_BEARER}`, 'X-REA-Tenant-Assertion': assertionA },
      });
      assert.equal(crossGet.status, 403);
      const crossCancel = await fetch(`${baseUrl}/v1/rebuild/jobs/${jobBJson.job.jobId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_BEARER}`, 'X-REA-Tenant-Assertion': assertionA },
      });
      assert.equal(crossCancel.status, 403);

      // Stage payload ownerId/tenantId ALWAYS reflects Tenant B despite spoof attempt
      await runCodespaceWorkerStage(
        baseUrl,
        TEST_BEARER,
        {
          stage: 'DECODE_AND_STAGE',
          projectId: 'proj_b1',
          sourceApkSha256: apkSha,
          options: { ownerId: tenantA, tenantId: tenantA },
        },
        { tenantAssertion: assertionB },
      );
      assert.equal(seenStagePayloads.length, 1);
      assert.equal(seenStagePayloads[0]!.ownerId, tenantB);
      assert.equal(seenStagePayloads[0]!.tenantId, tenantB);

      // 8. Cross-tenant outputApkRelativePath is explicitly rejected with 403
      const crossOutRes = await fetch(`${baseUrl}/v1/rebuild/stage`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TEST_BEARER}`,
          'X-REA-Tenant-Assertion': assertionB,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          stage: 'SIGN_APK',
          projectId: 'proj_b1',
          sourceApkSha256: apkSha,
          outputApkRelativePath: `artifacts/${tenantA}/proj_a1/evil.apk`,
          registerOutputArtifact: true,
        }),
      });
      assert.equal(crossOutRes.status, 403);

      // 9. Owner A CAN delete own artifact cleanly
      const delA = await deleteCodespaceArtifact(baseUrl, TEST_BEARER, artifactA.artifactId, {
        tenantAssertion: assertionA,
      });
      assert.equal(delA.deleted, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});

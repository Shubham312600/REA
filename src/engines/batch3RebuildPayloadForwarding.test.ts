import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createRebuildDispatcher } from '../../server/multiAgent/rebuildDispatcher.ts';
import { createMultiAgentServerToolExecutor } from '../../server/multiAgent/serverToolExecutor.ts';
import { createSharedApkRebuildService } from '../../server/multiAgent/sharedApkRebuildService.ts';
import { createHostArtifactStore } from '../../server/rebuild/artifactStore.ts';
import { createRebuildJobQueue } from '../../server/rebuild/jobQueue.ts';
import { createRebuildJobRunner } from '../../server/rebuild/jobRunner.ts';
import { REA_AGENT_TOOL_DECLARATIONS } from '../features/ai/reaAgentTools.ts';

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

const SOURCE_SHA = 'a'.repeat(64);
const CERT_SHA = 'b'.repeat(64);
const OUT_SHA = 'c'.repeat(64);

describe('Batch 3: Forward edits, overlayArtifactId, unsigned output, ASSEMBLE_DEX, and split metadata', () => {
  it('declares Batch 3 parameters on start_apk_rebuild AI tool', () => {
    const tool = REA_AGENT_TOOL_DECLARATIONS.find((t) => t.name === 'start_apk_rebuild');
    assert.ok(tool, 'start_apk_rebuild declaration missing');
    const props = (tool.parameters?.properties ?? {}) as Record<string, unknown>;
    for (const key of [
      'overlayArtifactId',
      'edits',
      'transformations',
      'allowUnsignedOutput',
      'splitEntries',
      'smaliDirRelativePath',
    ]) {
      assert.ok(key in props, `Expected parameter "${key}" on start_apk_rebuild`);
    }
  });

  it('derives real transformations from inline edits, isolates idempotency keys, and enforces strict safety checks', async () => {
    const svc = createSharedApkRebuildService();
    const xmlContent = '<resources><string name="app_name">Patched</string></resources>';
    const xmlSha = sha256(xmlContent);
    const smaliContent = '.class public Lx/Main;\n';
    const smaliSha = sha256(smaliContent);

    const created = await svc.startApkRebuild(
      {
        projectId: 'proj-b3',
        sourceApkSha256: SOURCE_SHA,
        initiatedBy: 'chat_ai',
        overlayArtifactId: 'art_overlay_001',
        smaliDirRelativePath: 'staging/smali',
        edits: [
          { targetPath: 'res/values/strings.xml', mode: 'write', contentUtf8: xmlContent, expectedSha256: xmlSha },
          { targetPath: 'smali/x/Main.smali', mode: 'write', contentUtf8: smaliContent, expectedSha256: smaliSha },
        ],
      },
      'tenant_b3',
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.data.build.hasResourceEdits, true);
    assert.equal(created.data.build.hasSmaliEdits, true);
    assert.equal(created.data.build.overlayArtifactId, 'art_overlay_001');
    assert.equal(created.data.build.smaliDirRelativePath, 'staging/smali');
    assert.equal(created.data.build.transformations?.length, 2);
    assert.equal(created.data.build.transformations?.[0]?.contentSha256, xmlSha);
    assert.equal(created.data.build.transformations?.[0]?.operation, 'RESOURCE_EDIT');
    assert.equal(created.data.build.transformations?.[1]?.operation, 'SMALI_DEX_EDIT');

    // Different edit payload must produce a different deterministic idempotency key.
    const other = await svc.startApkRebuild(
      {
        projectId: 'proj-b3',
        sourceApkSha256: SOURCE_SHA,
        initiatedBy: 'chat_ai',
        edits: [{ targetPath: 'res/values/strings.xml', mode: 'write', contentUtf8: '<resources/>' }],
      },
      'tenant_b3',
    );
    assert.equal(other.ok, true);
    if (other.ok) {
      assert.equal(other.data.deduplicated, false);
      assert.notEqual(other.data.build.idempotencyKey, created.data.build.idempotencyKey);
    }

    // Security rejections
    const traversal = await svc.startApkRebuild(
      {
        projectId: 'proj-b3',
        sourceApkSha256: SOURCE_SHA,
        initiatedBy: 'chat_ai',
        edits: [{ targetPath: '../escape.xml', mode: 'write', contentUtf8: 'x' }],
      },
      'tenant_b3',
    );
    assert.equal(traversal.ok, false);
    if (!traversal.ok) assert.equal(traversal.code, 'UNSAFE_EDIT_PATH');

    const keyFile = await svc.startApkRebuild(
      {
        projectId: 'proj-b3',
        sourceApkSha256: SOURCE_SHA,
        initiatedBy: 'chat_ai',
        edits: [{ targetPath: 'assets/leak.jks', mode: 'write', contentUtf8: 'x' }],
      },
      'tenant_b3',
    );
    assert.equal(keyFile.ok, false);
    if (!keyFile.ok) assert.equal(keyFile.code, 'FORBIDDEN_EDIT_EXTENSION');

    const badSig = await svc.startApkRebuild(
      {
        projectId: 'proj-b3',
        sourceApkSha256: SOURCE_SHA,
        initiatedBy: 'chat_ai',
        edits: [{ targetPath: 'META-INF/CERT.RSA', mode: 'write', contentUtf8: 'x' }],
      },
      'tenant_b3',
    );
    assert.equal(badSig.ok, false);
    if (!badSig.ok) assert.equal(badSig.code, 'FORBIDDEN_SIGNATURE_ENTRY');

    const shaMismatch = await svc.startApkRebuild(
      {
        projectId: 'proj-b3',
        sourceApkSha256: SOURCE_SHA,
        initiatedBy: 'chat_ai',
        edits: [{ targetPath: 'res/values/a.xml', mode: 'write', contentUtf8: 'abc', expectedSha256: '0'.repeat(64) }],
      },
      'tenant_b3',
    );
    assert.equal(shaMismatch.ok, false);
    if (!shaMismatch.ok) assert.equal(shaMismatch.code, 'EDIT_SHA256_MISMATCH');

    const aabSplit = await svc.startApkRebuild(
      {
        projectId: 'proj-b3',
        sourceApkSha256: SOURCE_SHA,
        initiatedBy: 'chat_ai',
        targetFormat: 'split_apks',
        splitEntries: [
          {
            fileName: 'app.aab',
            role: 'base',
            packageName: 'com.example.b3',
            versionCode: 10,
            sha256Hex: OUT_SHA,
            byteSize: 1024,
            signerCertSha256: CERT_SHA,
          },
        ],
      },
      'tenant_b3',
    );
    assert.equal(aabSplit.ok, false);
    if (!aabSplit.ok) assert.equal(aabSplit.code, 'AAB_DIRECT_INSTALL_UNSUPPORTED');
  });

  it('keeps signed READY strict while allowing explicit allowUnsignedOutput READY metadata', async () => {
    const svc = createSharedApkRebuildService();
    const signedJob = await svc.startApkRebuild(
      { projectId: 'proj-s', sourceApkSha256: SOURCE_SHA, initiatedBy: 'ui' },
      'tenant_s',
    );
    assert.equal(signedJob.ok, true);
    if (!signedJob.ok) return;
    const rejectUnsignedOnSigned = svc.recordApkRebuildProgress(signedJob.data.build.buildId, 'tenant_s', {
      status: 'READY',
      outputArtifact: {
        artifactId: 'art_1',
        fileName: 'out.apk',
        sha256Hex: OUT_SHA,
        byteSize: 100,
        signerCertSha256: null,
        schemesVerified: [],
        zipAligned: true,
        aligned16Kb: true,
        unsignedExportExplicit: true,
      },
    });
    assert.equal(rejectUnsignedOnSigned.ok, false);
    if (!rejectUnsignedOnSigned.ok) {
      assert.equal(rejectUnsignedOnSigned.code, 'MISSING_VERIFIED_ARTIFACT_EVIDENCE');
    }

    const unsignedJob = await svc.startApkRebuild(
      {
        projectId: 'proj-u',
        sourceApkSha256: SOURCE_SHA,
        initiatedBy: 'chat_ai',
        allowUnsignedOutput: true,
      },
      'tenant_u',
    );
    assert.equal(unsignedJob.ok, true);
    if (!unsignedJob.ok) return;
    assert.equal(
      svc.recordApkRebuildProgress(unsignedJob.data.build.buildId, 'tenant_u', { status: 'RUNNING' }).ok,
      true,
    );
    assert.equal(
      svc.recordApkRebuildProgress(unsignedJob.data.build.buildId, 'tenant_u', { status: 'VERIFYING' }).ok,
      true,
    );
    const okUnsigned = svc.recordApkRebuildProgress(unsignedJob.data.build.buildId, 'tenant_u', {
      status: 'READY',
      outputArtifact: {
        artifactId: 'art_u',
        fileName: 'unsigned.apk',
        sha256Hex: OUT_SHA,
        byteSize: 100,
        signerCertSha256: null,
        schemesVerified: [],
        zipAligned: true,
        aligned16Kb: true,
        unsignedExportExplicit: true,
      },
    });
    assert.equal(okUnsigned.ok, true);
  });

  it('forwards real transformations, overlayArtifactId, edits, unsigned flag, and splitEntries through rebuildDispatcher and Team AI executor', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    const dispatcher = createRebuildDispatcher({
      workerBaseUrl: 'https://worker.example.com',
      bearerToken: 'tok_test_1234567890',
      tenantSigningSecret: 'secret_signing_key_123456',
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ ok: true, job: { jobId: 'rbj_mock_01' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const svc = createSharedApkRebuildService({
      onStartWorkerJob: async (record) => {
        const res = await dispatcher.submitToWorker(record);
        return res.dispatched && res.workerJobId ? { workerJobId: res.workerJobId } : null;
      },
    });

    const executor = createMultiAgentServerToolExecutor({
      resolveSessionIdForOwner: () => undefined,
      getSharedRebuildService: () => svc,
    });

    const editText = '<manifest package="com.example.b3"/>';
    const editSha = sha256(editText);
    const toolRes = await executor(
      'start_apk_rebuild',
      {
        projectId: 'proj-disp',
        sourceApkSha256: SOURCE_SHA,
        targetFormat: 'split_apks',
        overlayArtifactId: 'art_ov_99',
        allowUnsignedOutput: true,
        smaliDirRelativePath: 'staging/smali',
        edits: [{ targetPath: 'AndroidManifest.xml', mode: 'write', contentUtf8: editText, expectedSha256: editSha }],
        splitEntries: [
          {
            fileName: 'base.apk',
            role: 'base',
            packageName: 'com.example.b3',
            versionCode: 4,
            sha256Hex: OUT_SHA,
            byteSize: 2048,
            signerCertSha256: null,
          },
        ],
      },
      { ownerId: 'user_team_1', runId: 'run_1', agentId: 'developer', taskId: 'task_1' },
    );

    assert.equal(toolRes.ok, true);
    assert.ok(capturedBody, 'Expected dispatcher to POST to worker');
    assert.equal(capturedBody!.overlayArtifactId, 'art_ov_99');
    assert.equal(capturedBody!.allowUnsignedOutput, true);
    assert.equal(capturedBody!.smaliDirRelativePath, 'staging/smali');
    assert.ok(Array.isArray(capturedBody!.edits) && capturedBody!.edits.length === 1);
    assert.ok(Array.isArray(capturedBody!.transformations) && capturedBody!.transformations.length === 1);
    assert.equal(
      (capturedBody!.transformations as Array<Record<string, unknown>>)[0]?.contentSha256,
      editSha,
    );
    assert.ok(Array.isArray(capturedBody!.splitEntries) && capturedBody!.splitEntries.length === 1);
    assert.ok(Array.isArray(capturedBody!.operations) && (capturedBody!.operations as string[]).includes('MANIFEST_EDIT'));
    assert.ok((capturedBody!.operations as string[]).includes('SPLIT_PROCESSING'));
  });

  it('executes ASSEMBLE_DEX, unsigned SIGN_APK/VERIFY_OUTPUT, and split manifest handoff in jobRunner', async () => {
    const tmpRoot = mkdtempSync(path.join(tmpdir(), 'rea-b3-runner-'));
    try {
      const store = createHostArtifactStore({ workspaceRoot: tmpRoot });
      const srcPath = path.join(tmpRoot, 'artifacts', 'owner_1', 'src', 'base.apk');
      const srcBytes = Buffer.from('PK\x03\x04fake-apk');
      const srcSha = sha256(srcBytes);
      const { mkdirSync } = await import('node:fs');
      mkdirSync(path.dirname(srcPath), { recursive: true });
      writeFileSync(srcPath, srcBytes);
      await store.registerExistingWorkspaceFile({
        ownerId: 'owner_1',
        projectId: 'proj-r',
        relativePath: 'artifacts/owner_1/src/base.apk',
      });

      const queue = createRebuildJobQueue();
      const submitRes = queue.submitJob({
        ownerId: 'owner_1',
        projectId: 'proj-r',
        sourceApkSha256: srcSha,
        operations: ['SMALI_DEX_EDIT', 'SPLIT_PROCESSING'],
        edits: [{ targetPath: 'smali/a/B.smali', mode: 'write', contentUtf8: '.class La/B;' }],
        transformations: [],
        signingProfileId: 'unsigned',
        allowUnsignedOutput: true,
        smaliDirRelativePath: 'staging/smali',
        splitEntries: [
          {
            fileName: 'base.apk',
            role: 'base',
            packageName: 'com.example.runner',
            versionCode: 2,
            sha256Hex: OUT_SHA,
            byteSize: 512,
            signerCertSha256: null,
          },
        ],
      });
      assert.equal(submitRes.ok, true);
      if (!submitRes.ok) return;

      const stages: Array<{ stage: string; payload: Record<string, unknown> }> = [];
      const runner = createRebuildJobRunner({
        queue,
        artifactStore: store,
        executeStage: async ({ stage, payload }) => {
          stages.push({ stage, payload });
          if (stage === 'VERIFY_OUTPUT') {
            return {
              ok: true,
              data: {
                detail: 'unsigned verified',
                output: {
                  sha256Hex: OUT_SHA,
                  byteSize: 512,
                  signerCertSha256: null,
                  splitDeliveryManifest: { schema: 'rea.split_delivery_manifest.v1', installableDirectly: false },
                },
              },
            };
          }
          return { ok: true, data: { detail: `${stage} ok`, output: { sha256Hex: OUT_SHA, byteSize: 512 } } };
        },
      });

      const ran = await runner.runOnce();
      assert.equal(ran, true);
      const stageNames = stages.map((s) => s.stage);
      assert.ok(stageNames.includes('ASSEMBLE_DEX'), `Expected ASSEMBLE_DEX in ${stageNames.join(',')}`);
      const signCall = stages.find((s) => s.stage === 'SIGN_APK');
      const verifyCall = stages.find((s) => s.stage === 'VERIFY_OUTPUT');
      assert.equal(signCall?.payload.allowUnsignedOutput, true);
      assert.equal(verifyCall?.payload.allowUnsignedOutput, true);
      assert.ok(Array.isArray(verifyCall?.payload.splitEntries));

      const finalJob = queue.getJob(submitRes.data.jobId, 'owner_1');
      assert.equal(finalJob.ok, true);
      if (finalJob.ok) {
        assert.equal(finalJob.data.state, 'READY');
        assert.equal(finalJob.data.output?.signatureVerifiedIndependently, false);
        assert.equal(finalJob.data.output?.unsignedExportExplicit, true);
        assert.equal(finalJob.data.output?.signerCertSha256, null);
        assert.equal(finalJob.data.output?.splitDeliveryManifest?.schema, 'rea.split_delivery_manifest.v1');
      }
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

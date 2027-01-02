import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_BUILD_INFO } from '../core/security.ts';
import { TESTING_LAB_VERSION } from './testingLabEngine.ts';
import {
  planCodespaceRebuildStages,
  resolveRebuildRoute,
} from '../features/ai/multiAgent/rebuildRoutingPolicy.ts';
import { evaluateTaskCompletionEvidence } from '../features/ai/multiAgent/completionEvidence.ts';
import { REA_AGENT_TOOL_DECLARATIONS } from '../features/ai/reaAgentTools.ts';
import { REA_TOOL_CATALOG } from '../features/ai/multiAgent/agentRegistry.ts';
import {
  normalizeAndValidateStageArgs,
  persistVerifiedApkToBuildHistory,
  uploadWorkingCopyOverlayToCodespace,
  validateDownloadedApkBytes,
} from '../features/ai/codespaceToolHelpers.ts';
import {
  createBuildPersistenceStore,
  createInMemoryBuildPersistenceBackend,
  type BuildPersistenceBackend,
} from '../features/apkBuild/buildPersistenceStore.ts';
import { sha256HexBytes } from '../features/apkBuild/buildContracts.ts';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor.ts';
import type { InspectorProject } from '../core/models.ts';
import { validateLockfileParity } from '../../scripts/verify-release-policy.mjs';
import { stageAapt2JniLibs } from '../../scripts/inject-android-plugins.mjs';

const SRC_SHA = 'a'.repeat(64);
const CERT_SHA = 'c'.repeat(64);
const DIGEST_OK = 'b'.repeat(64);

function makeProject(): InspectorProject {
  return {
    id: 'proj_b10',
    name: 'ReleaseGateDemo.apk',
    packageNameHint: 'com.example.releasegate',
    versionName: '1.0.0',
    versionCode: 1,
    importedAtEpochMs: 1_700_000_000_000,
    validationStatus: 'VALID',
    extractionStatus: 'COMPLETED',
    decompilationStatus: 'COMPLETED',
    fileMetadata: {
      displayName: 'ReleaseGateDemo.apk',
      byteSize: 12,
      sha256Hex: SRC_SHA,
      extension: '.apk',
      mimeType: 'application/vnd.android.package-archive',
    },
  } as unknown as InspectorProject;
}

describe('Batch 10 — End-to-End Section 10 Regression Matrix & Release Gate', () => {
  it('matrix: worker health alone NEVER satisfies build completion', () => {
    const res = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      executions: [
        {
          toolName: 'codespace_worker_health',
          ok: true,
          result: {
            ok: true,
            deployed: true,
            toolchainVersion: 'aapt2 2.19',
            tools: ['java', 'aapt2', 'apktool', 'baksmali', 'smali', 'zipalign', 'apksigner'],
          },
        },
      ],
      executionMode: 'codespace',
    });
    assert.equal(res.ok, false);
    assert.equal(res.executionMode, 'codespace');
  });

  it('matrix: deterministic routing & stage planning across no-edit, Smali-only, resource-only, manifest-only, and mixed edits', () => {
    const caps = { isAndroidNative: true, localDexAndSignReady: true, localAapt2Ready: false };

    // 1. No edits -> skips APPLY_EDITS, REBUILD_RESOURCES, ASSEMBLE_DEX
    const noEditPlan = planCodespaceRebuildStages({
      hasSmaliEdits: false,
      hasResourceEdits: false,
      hasManifestEdits: false,
      hasAnyEdits: false,
    });
    assert.match(
      noEditPlan.skippedStages.find((s) => s.stage === 'APPLY_EDITS')?.reason ?? '',
      /^SKIPPED_NO_EDITS/,
    );
    assert.ok(!noEditPlan.requiredStages.includes('REBUILD_RESOURCES'));
    assert.ok(!noEditPlan.requiredStages.includes('ASSEMBLE_DEX'));

    // 2. Smali-only -> local_pure_jvm when localDexAndSignReady, ASSEMBLE_DEX only on codespace
    const smaliFlags = { hasSmaliEdits: true, hasResourceEdits: false, hasManifestEdits: false, hasAnyEdits: true };
    assert.equal(resolveRebuildRoute({ ...smaliFlags, ...caps }).executionMode, 'local_pure_jvm');
    assert.equal(
      resolveRebuildRoute({ ...smaliFlags, isAndroidNative: true, localDexAndSignReady: false, localAapt2Ready: false }).executionMode,
      'codespace',
    );
    const smaliPlan = planCodespaceRebuildStages(smaliFlags);
    assert.ok(smaliPlan.requiredStages.includes('APPLY_EDITS'));
    assert.ok(smaliPlan.requiredStages.includes('ASSEMBLE_DEX'));
    assert.ok(!smaliPlan.requiredStages.includes('REBUILD_RESOURCES'));

    // 3. Resource-only -> codespace, REBUILD_RESOURCES only
    const resFlags = { hasSmaliEdits: false, hasResourceEdits: true, hasManifestEdits: false, hasAnyEdits: true };
    assert.equal(resolveRebuildRoute({ ...resFlags, ...caps }).executionMode, 'codespace');
    const resPlan = planCodespaceRebuildStages(resFlags);
    assert.ok(resPlan.requiredStages.includes('REBUILD_RESOURCES'));
    assert.ok(!resPlan.requiredStages.includes('ASSEMBLE_DEX'));

    // 4. Manifest-only -> codespace, REBUILD_RESOURCES only
    const mfFlags = { hasSmaliEdits: false, hasResourceEdits: false, hasManifestEdits: true, hasAnyEdits: true };
    assert.equal(resolveRebuildRoute({ ...mfFlags, ...caps }).executionMode, 'codespace');
    const mfPlan = planCodespaceRebuildStages(mfFlags);
    assert.ok(mfPlan.requiredStages.includes('REBUILD_RESOURCES'));
    assert.ok(!mfPlan.requiredStages.includes('ASSEMBLE_DEX'));

    // 5. Mixed Smali + resource -> codespace, BOTH stages required
    const mixedFlags = { hasSmaliEdits: true, hasResourceEdits: true, hasManifestEdits: false, hasAnyEdits: true };
    assert.equal(resolveRebuildRoute({ ...mixedFlags, ...caps }).executionMode, 'codespace');
    const mixedPlan = planCodespaceRebuildStages(mixedFlags);
    assert.ok(mixedPlan.requiredStages.includes('APPLY_EDITS'));
    assert.ok(mixedPlan.requiredStages.includes('REBUILD_RESOURCES'));
    assert.ok(mixedPlan.requiredStages.includes('ASSEMBLE_DEX'));
  });

  it('matrix: fails closed on missing overlay, invalid overlay digest, invalid APK, and storage quota failure', async () => {
    const emptyOverlay = await uploadWorkingCopyOverlayToCodespace({
      projectId: 'proj_b10',
      snapshotId: 'snap_b10',
      sourceApkSha256: SRC_SHA,
      revisions: [],
    });
    assert.equal(emptyOverlay.ok, false);
    if (!emptyOverlay.ok) assert.equal(emptyOverlay.code, 'EMPTY_OVERLAY');

    const emptyEdits = normalizeAndValidateStageArgs('APPLY_EDITS', { edits: [] });
    assert.equal(emptyEdits.ok, false);
    if (!emptyEdits.ok) assert.equal(emptyEdits.code, 'EMPTY_EDITS');

    const badDigest = normalizeAndValidateStageArgs('APPLY_EDITS', {
      overlayArtifactId: 'art_ov_1',
      overlayManifestSha256: 'not-a-sha256',
    });
    assert.equal(badDigest.ok, false);
    if (!badDigest.ok) assert.equal(badDigest.code, 'INVALID_OVERLAY_DIGEST');

    assert.equal(
      validateDownloadedApkBytes(new TextEncoder().encode('<html>502</html>'), 'text/html').ok,
      false,
    );
    assert.equal(
      validateDownloadedApkBytes(new Uint8Array([1, 2, 3, 4]), 'application/octet-stream').ok,
      false,
    );

    const quotaBackend: BuildPersistenceBackend = {
      ...createInMemoryBuildPersistenceBackend(),
      async put() {
        throw new Error('QuotaExceededError: quota full');
      },
    };
    const fakeApk = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const quotaRes = await persistVerifiedApkToBuildHistory({
      projectId: 'proj_b10',
      sourceApkSha256: SRC_SHA,
      artifactId: 'art_q1',
      fileName: 'out.apk',
      outputSha256Hex: await sha256HexBytes(fakeApk),
      byteSize: fakeApk.byteLength,
      verifiedIndependently: true,
      signerCertSha256: CERT_SHA,
      schemesApplied: ['v2'],
      persistence: createBuildPersistenceStore(quotaBackend),
    });
    assert.equal(quotaRes.persisted, false);
    assert.equal(quotaRes.quotaExceeded, true);
    assert.equal(quotaRes.readyForInstallQueue, false);
  });

  it('matrix: enforces trusted caller attribution and ignores model-supplied initiatedBy', async () => {
    const origFetch = globalThis.fetch;
    let body: Record<string, unknown> | null = null;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ ok: true, build: { buildId: 'bld_b10', status: 'QUEUED' }, deduplicated: false, durable: true }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const ctx: ReaToolExecutionContext = {
        projects: [makeProject()],
        selectedProjectId: 'proj_b10',
        logs: [],
        caller: 'team_ai',
        navigate: () => {},
        selectProject: () => {},
        recordActivity: () => {},
        appendLog: () => null,
        showSnackbar: () => {},
      };
      const res = await executeReaTool(ctx, 'start_apk_rebuild', {
        initiatedBy: 'chat_ai',
        overlayArtifactId: 'art_ov_b10',
        overlayManifestSha256: DIGEST_OK,
        hasSmaliEdits: true,
      });
      assert.equal(res.ok, true);
      assert.equal(body?.['initiatedBy'], 'team_ai');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('matrix: keeps 65/65 tool parity, lockfile/AAPT2 release gates fail-closed, and v2.2.14 (291) NO-GO provenance', () => {
    const declared = REA_AGENT_TOOL_DECLARATIONS.map((t) => t.name).sort();
    const cataloged = REA_TOOL_CATALOG.map((t) => t.name).sort();
    assert.equal(declared.length, 65);
    assert.deepEqual(cataloged, declared);
    assert.ok(declared.includes('codespace_upload_working_copy_overlay'));

    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { version: string };
    assert.equal(pkg.version, APP_BUILD_INFO.versionName);
    assert.equal(TESTING_LAB_VERSION, APP_BUILD_INFO.versionName);
    assert.ok(APP_BUILD_INFO.versionCode >= 291);

    const releaseNotes = fs.readFileSync(path.resolve('RELEASE_NOTES.md'), 'utf8');
    assert.ok(releaseNotes.startsWith(`# REA v${APP_BUILD_INFO.versionName}`));
    assert.match(releaseNotes, /NO-GO/);

    const hostSrc = fs.readFileSync(path.resolve('server/rebuild/hostServer.ts'), 'utf8');
    assert.match(hostSrc, /PROJECT_SCOPE_MISMATCH/);

    // Lockfile gate fails closed when required in a directory lacking package-lock.json
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-b10-gate-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }));
      assert.throws(() => validateLockfileParity(tmpDir, { requireLockfile: true }), /Missing package-lock\.json/);

      // AAPT2 staging gate fails closed when jniLibs bundle is absent
      const stageRes = stageAapt2JniLibs(tmpDir, path.join(tmpDir, 'missing-jniLibs'));
      assert.equal(stageRes.ok, false);
      assert.equal(stageRes.code, 'AAPT2_NOT_PACKAGED');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  LEVEL_4_COMPILE_TASK_ID,
  LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS,
  evaluateTaskCompletionEvidence,
  formatStagePlanSummary,
  inferEditFlagsFromRequestText,
  planCodespaceRebuildStages,
  resolveRebuildRoute,
  type ObservedToolExecution,
} from '../features/ai/multiAgent/index.ts';
import { AGENT_REGISTRY } from '../features/ai/multiAgent/agentRegistry.ts';
import { REA_AI_SYSTEM_INSTRUCTION } from '../features/ai/reaAgentTools.ts';
import { APP_BUILD_INFO } from '../core/security.ts';

const SHA_A = 'a'.repeat(64);
const CERT_SHA = 'c'.repeat(64);

function makeHealthyCodespaceProbe(): ObservedToolExecution {
  return {
    toolName: 'codespace_worker_health',
    ok: true,
    summary: 'healthy',
    data: {
      health: {
        ok: true,
        deployed: true,
        toolchainVersion: 'aapt2 2.19',
      },
    },
  };
}

function makeFullNativeExecutions(): ObservedToolExecution[] {
  return [
    {
      toolName: 'native_check_toolchain',
      ok: true,
      summary: 'ready',
      data: { toolchain: { dexAndSignReady: true } },
    },
    {
      toolName: 'native_stage_snapshot',
      ok: true,
      summary: 'staged',
      data: {
        snapshotId: 'snap_b6',
        stagedFiles: [{ snapshotRelativePath: 'staging/base.apk', sha256Hex: SHA_A }],
      },
    },
    {
      toolName: 'native_assemble_smali',
      ok: true,
      summary: 'assembled',
      data: { assembled: true, dexMagicValid: true, sha256Hex: SHA_A },
    },
    {
      toolName: 'native_package_apk',
      ok: true,
      summary: 'packaged',
      data: { packaged: true, resourcesArscStored: true, sha256Hex: SHA_A },
    },
    {
      toolName: 'native_zipalign_apk',
      ok: true,
      summary: 'aligned',
      data: { aligned: true, sha256Hex: SHA_A },
    },
    {
      toolName: 'native_sign_apk',
      ok: true,
      summary: 'signed',
      data: {
        signed: true,
        verifiedIndependently: true,
        sha256Hex: SHA_A,
        signerCertSha256: CERT_SHA,
        schemesApplied: ['v2', 'v3'],
      },
    },
    {
      toolName: 'native_verify_apk',
      ok: true,
      summary: 'verified',
      data: {
        verified: true,
        errorCount: 0,
        sha256Hex: SHA_A,
        signerCertSha256: CERT_SHA,
        schemesApplied: ['v2', 'v3'],
      },
    },
  ];
}

function makeCodespaceBaseExecutions(stages: string[]): ObservedToolExecution[] {
  const execs: ObservedToolExecution[] = [
    makeHealthyCodespaceProbe(),
    {
      toolName: 'codespace_upload_active_apk',
      ok: true,
      summary: 'uploaded',
      data: { artifactId: 'art_in_b6', sha256Hex: SHA_A },
    },
  ];

  for (const stage of stages) {
    if (stage === 'SIGN_APK') {
      execs.push({
        toolName: 'codespace_run_rebuild_stage',
        ok: true,
        summary: 'signed',
        args: { stage: 'SIGN_APK' },
        data: {
          stage: 'SIGN_APK',
          output: {
            artifactId: 'art_out_b6',
            sha256Hex: SHA_A,
            signerCertSha256: CERT_SHA,
            signatureVerifiedIndependently: true,
            schemesApplied: ['v2', 'v3'],
          },
        },
      });
    } else if (stage === 'VERIFY_OUTPUT') {
      execs.push({
        toolName: 'codespace_run_rebuild_stage',
        ok: true,
        summary: 'verified',
        args: { stage: 'VERIFY_OUTPUT' },
        data: {
          stage: 'VERIFY_OUTPUT',
          output: {
            sha256Hex: SHA_A,
            signerCertSha256: CERT_SHA,
            signatureVerifiedIndependently: true,
            schemesApplied: ['v2', 'v3'],
            zipAligned: true,
          },
        },
      });
    } else {
      execs.push({
        toolName: 'codespace_run_rebuild_stage',
        ok: true,
        summary: `${stage} ok`,
        args: { stage },
        data: { stage, output: {} },
      });
    }
  }

  execs.push({
    toolName: 'codespace_download_artifact',
    ok: true,
    summary: 'downloaded',
    data: { artifactId: 'art_out_b6', sha256Hex: SHA_A },
  });

  return execs;
}

describe('Batch 6 — Single Routing Policy & Conditional Stage Planning', () => {
  it('infers edit flags accurately without false positives on no-edit compile requests', () => {
    const noEdit = inferEditFlagsFromRequestText(
      'Compile, align, sign, and verify the active APK with no edits.',
    );
    assert.deepEqual(noEdit, {
      hasOverlayOrEdits: false,
      hasSmaliEdits: false,
      hasResourceEdits: false,
      hasManifestEdits: false,
    });

    const plainCompile = inferEditFlagsFromRequestText('Rebuild and sign my APK');
    assert.equal(plainCompile.hasOverlayOrEdits, false);
    assert.equal(plainCompile.hasSmaliEdits, false);
    assert.equal(plainCompile.hasResourceEdits, false);
    assert.equal(plainCompile.hasManifestEdits, false);

    const smaliOnly = inferEditFlagsFromRequestText('Patch Smali method body and rebuild APK');
    assert.equal(smaliOnly.hasSmaliEdits, true);
    assert.equal(smaliOnly.hasResourceEdits, false);
    assert.equal(smaliOnly.hasManifestEdits, false);
    assert.equal(smaliOnly.hasOverlayOrEdits, true);

    const resourceEdit = inferEditFlagsFromRequestText('Update res/values/strings.xml app_name and rebuild APK');
    assert.equal(resourceEdit.hasResourceEdits, true);
    assert.equal(resourceEdit.hasSmaliEdits, false);
    assert.equal(resourceEdit.hasOverlayOrEdits, true);

    const manifestEdit = inferEditFlagsFromRequestText('Modify AndroidManifest.xml android:exported flag and rebuild');
    assert.equal(manifestEdit.hasManifestEdits, true);
    assert.equal(manifestEdit.hasOverlayOrEdits, true);

    const mixedEdit = inferEditFlagsFromRequestText('Patch Smali login check and update strings.xml then rebuild');
    assert.equal(mixedEdit.hasSmaliEdits, true);
    assert.equal(mixedEdit.hasResourceEdits, true);
    assert.equal(mixedEdit.hasOverlayOrEdits, true);
  });

  it('routes deterministically across no-edit, Smali-only, resource, manifest, mixed, and explicit overrides', () => {
    // No edit defaults to codespace with fallback allowed
    const noEditRoute = resolveRebuildRoute({ isAndroidNative: true, localDexAndSignReady: true });
    assert.equal(noEditRoute.executionMode, 'codespace');
    assert.equal(noEditRoute.requiresAapt2, false);
    assert.equal(noEditRoute.fallbackAllowed, true);

    // Smali-only: Android ready -> local_pure_jvm; Android not ready -> codespace; Web -> codespace
    const smaliAndroidReady = resolveRebuildRoute({
      hasSmaliEdits: true,
      isAndroidNative: true,
      localDexAndSignReady: true,
    });
    assert.equal(smaliAndroidReady.executionMode, 'local_pure_jvm');

    const smaliAndroidNotReady = resolveRebuildRoute({
      hasSmaliEdits: true,
      isAndroidNative: true,
      localDexAndSignReady: false,
    });
    assert.equal(smaliAndroidNotReady.executionMode, 'codespace');

    const smaliWeb = resolveRebuildRoute({
      hasSmaliEdits: true,
      isAndroidNative: false,
      localDexAndSignReady: true,
    });
    assert.equal(smaliWeb.executionMode, 'codespace');

    // Resource / manifest edits require AAPT2 -> codespace unless localAapt2Ready
    const resNoAapt2 = resolveRebuildRoute({
      hasResourceEdits: true,
      isAndroidNative: true,
      localDexAndSignReady: true,
      localAapt2Ready: false,
    });
    assert.equal(resNoAapt2.executionMode, 'codespace');
    assert.equal(resNoAapt2.requiresAapt2, true);
    assert.equal(resNoAapt2.fallbackAllowed, false);

    const manifestWithAapt2 = resolveRebuildRoute({
      hasManifestEdits: true,
      isAndroidNative: true,
      localAapt2Ready: true,
    });
    assert.equal(manifestWithAapt2.executionMode, 'local_pure_jvm');
    assert.equal(manifestWithAapt2.requiresAapt2, true);

    // Explicit local_pure_jvm override on resource edit without AAPT2 surfaces honest blocker
    const blockedExplicit = resolveRebuildRoute({
      hasResourceEdits: true,
      explicitMode: 'local_pure_jvm',
      isAndroidNative: true,
      localAapt2Ready: false,
    });
    assert.equal(blockedExplicit.executionMode, 'local_pure_jvm');
    assert.ok(blockedExplicit.blocker?.includes('LOCAL_AAPT2_NOT_READY'));

    // Explicit codespace override respected even when Smali-only Android is ready
    const explicitCodespace = resolveRebuildRoute({
      hasSmaliEdits: true,
      explicitMode: 'codespace',
      isAndroidNative: true,
      localDexAndSignReady: true,
    });
    assert.equal(explicitCodespace.executionMode, 'codespace');
  });

  it('plans conditional Codespace rebuild stages accurately', () => {
    const noEdit = planCodespaceRebuildStages({});
    assert.deepEqual(noEdit.requiredStages, [
      'DECODE_AND_STAGE',
      'PACKAGE_APK',
      'ZIPALIGN',
      'SIGN_APK',
      'VERIFY_OUTPUT',
    ]);
    assert.deepEqual(
      noEdit.skippedStages.map((s) => s.stage),
      ['APPLY_EDITS', 'REBUILD_RESOURCES', 'ASSEMBLE_DEX'],
    );
    assert.ok(noEdit.skippedStages[0]!.reason.startsWith('SKIPPED_NO_EDITS'));
    assert.match(formatStagePlanSummary(noEdit), /SKIPPED_NO_EDITS/);

    const smaliOnly = planCodespaceRebuildStages({ hasSmaliEdits: true });
    assert.ok(smaliOnly.requiredStages.includes('APPLY_EDITS'));
    assert.ok(smaliOnly.requiredStages.includes('ASSEMBLE_DEX'));
    assert.ok(!smaliOnly.requiredStages.includes('REBUILD_RESOURCES'));

    const resOnly = planCodespaceRebuildStages({ hasResourceEdits: true });
    assert.ok(resOnly.requiredStages.includes('APPLY_EDITS'));
    assert.ok(resOnly.requiredStages.includes('REBUILD_RESOURCES'));
    assert.ok(!resOnly.requiredStages.includes('ASSEMBLE_DEX'));

    const mixed = planCodespaceRebuildStages({ hasSmaliEdits: true, hasManifestEdits: true });
    assert.equal(mixed.requiredStages.length, 8);
    assert.equal(mixed.skippedStages.length, 0);
  });

  it('enforces explicit executionMode and conditional stage evidence in completionEvidence', () => {
    // 1. Healthy codespace probe MUST NOT override explicit native_jvm executionMode
    const nativeWithHealthyProbe = evaluateTaskCompletionEvidence({
      taskId: LEVEL_4_COMPILE_TASK_ID,
      executionMode: 'native_jvm',
      requiredTools: [...LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS],
      executions: [makeHealthyCodespaceProbe(), ...makeFullNativeExecutions()],
    });
    assert.equal(nativeWithHealthyProbe.ok, true);
    assert.equal(nativeWithHealthyProbe.executionMode, 'native_jvm');

    // 2. Worker health probe alone NEVER satisfies build completion
    const healthOnly = evaluateTaskCompletionEvidence({
      taskId: LEVEL_4_COMPILE_TASK_ID,
      executions: [makeHealthyCodespaceProbe()],
    });
    assert.equal(healthOnly.ok, false);
    assert.ok(healthOnly.missingTools.includes('codespace_upload_active_apk'));

    // 3. No-edit Codespace run passes WITHOUT APPLY_EDITS, REBUILD_RESOURCES, or ASSEMBLE_DEX
    const noEditCheck = evaluateTaskCompletionEvidence({
      taskId: LEVEL_4_COMPILE_TASK_ID,
      editFlags: { hasOverlayOrEdits: false },
      executions: makeCodespaceBaseExecutions([
        'DECODE_AND_STAGE',
        'PACKAGE_APK',
        'ZIPALIGN',
        'SIGN_APK',
        'VERIFY_OUTPUT',
      ]),
    });
    assert.equal(noEditCheck.ok, true);
    assert.deepEqual(noEditCheck.skippedStages, ['APPLY_EDITS', 'REBUILD_RESOURCES', 'ASSEMBLE_DEX']);

    // 4. Resource-edit Codespace run FAILS if REBUILD_RESOURCES is omitted
    const missingResStage = evaluateTaskCompletionEvidence({
      taskId: LEVEL_4_COMPILE_TASK_ID,
      editFlags: { hasResourceEdits: true },
      executions: makeCodespaceBaseExecutions([
        'DECODE_AND_STAGE',
        'APPLY_EDITS',
        'PACKAGE_APK',
        'ZIPALIGN',
        'SIGN_APK',
        'VERIFY_OUTPUT',
      ]),
    });
    assert.equal(missingResStage.ok, false);
    assert.deepEqual(missingResStage.missingStages, ['REBUILD_RESOURCES']);

    // 5. Smali-edit Codespace run FAILS if ASSEMBLE_DEX is omitted
    const missingDexStage = evaluateTaskCompletionEvidence({
      taskId: LEVEL_4_COMPILE_TASK_ID,
      editFlags: { hasSmaliEdits: true },
      executions: makeCodespaceBaseExecutions([
        'DECODE_AND_STAGE',
        'APPLY_EDITS',
        'PACKAGE_APK',
        'ZIPALIGN',
        'SIGN_APK',
        'VERIFY_OUTPUT',
      ]),
    });
    assert.equal(missingDexStage.ok, false);
    assert.deepEqual(missingDexStage.missingStages, ['ASSEMBLE_DEX']);
  });

  it('aligns orchestrator, Lead AI, Developer AI, and Chat AI prompts to the single routing policy', () => {
    const orchestratorSrc = readFileSync(resolve('server/multiAgent/orchestrator.ts'), 'utf8');
    assert.match(orchestratorSrc, /inferEditFlagsFromRequestText/);
    assert.match(orchestratorSrc, /resolveRebuildRoute/);
    assert.match(orchestratorSrc, /planCodespaceRebuildStages/);
    assert.doesNotMatch(
      orchestratorSrc,
      /DECODE_AND_STAGE with inputArtifactId -> APPLY_EDITS -> PACKAGE_APK/,
    );

    const leadPrompt = AGENT_REGISTRY.lead.systemInstruction;
    const devPrompt = AGENT_REGISTRY.developer.systemInstruction;
    for (const [label, prompt] of [
      ['Lead AI', leadPrompt],
      ['Developer AI', devPrompt],
      ['Chat AI', REA_AI_SYSTEM_INSTRUCTION],
    ] as const) {
      assert.match(prompt, /single deterministic rebuild routing policy/i, `${label} missing policy`);
      assert.match(prompt, /SKIPPED_NO_EDITS/, `${label} missing SKIPPED_NO_EDITS`);
      assert.match(prompt, /REBUILD_RESOURCES/, `${label} missing REBUILD_RESOURCES`);
      assert.match(prompt, /ASSEMBLE_DEX/, `${label} missing ASSEMBLE_DEX`);
      assert.match(
        prompt,
        /never override the chosen execution mode/i,
        `${label} missing non-override rule`,
      );
    }
  });

  it('keeps package.json and APP_BUILD_INFO synchronized at >= 2.2.10 (287)', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string };
    assert.equal(pkg.version, APP_BUILD_INFO.versionName);
    assert.ok(APP_BUILD_INFO.versionCode >= 287);
  });
});

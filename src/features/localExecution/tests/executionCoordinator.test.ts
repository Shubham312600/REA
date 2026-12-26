import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LocalExecutionCoordinator,
  MAX_TEST_PLAN_STEPS,
  buildConsentPrompt,
  isConsentGrantValid,
  validateTestPlan,
  type ConsentGrant,
} from '../executionCoordinator';
import { createStandardAndroidProvider } from '../providers/standardAndroidProvider';
import { createShizukuProvider } from '../providers/shizukuProvider';
import type { PreflightArtifactEntry, PreflightDeviceSnapshot } from '../executionPreflight';

function makeClock(start = 1_766_000_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

function makeGrant(
  action: ConsentGrant['action'],
  targetPackage: string | null,
  nowMs: number,
  confirmedPhrase?: string,
): ConsentGrant {
  return {
    action,
    targetPackage,
    grantedAtMs: nowMs,
    expiresAtMs: nowMs + 60_000,
    confirmedPhrase,
  };
}

const VALID_ARTIFACT: PreflightArtifactEntry = {
  relativePath: 'base.apk',
  sizeBytes: 12 * 1024 * 1024,
  sha256: 'a'.repeat(64),
  packageName: 'com.example.demo',
  versionCode: 4,
  versionName: '1.2.0',
  minSdkVersion: 26,
  targetSdkVersion: 35,
  abis: ['arm64-v8a'],
  signingCertSha256: 'b'.repeat(64),
  isBaseSplit: true,
  format: 'APK',
};

const VALID_DEVICE: PreflightDeviceSnapshot = {
  androidSdk: 35,
  supportedAbis: ['arm64-v8a'],
  freeInternalStorageBytes: 2 * 1024 * 1024 * 1024,
  totalDeviceRamBytes: 8 * 1024 * 1024 * 1024,
  availableDeviceRamBytes: 3 * 1024 * 1024 * 1024,
  lowMemory: false,
  reaHeapUsedBytes: 40 * 1024 * 1024,
  reaHeapMaxBytes: 256 * 1024 * 1024,
  reaProcessMemoryBytes: 95 * 1024 * 1024,
  batteryPercent: 80,
  isCharging: true,
  thermalStatus: 'NONE',
  installerAvailable: true,
  unknownSourcesAllowed: true,
};

describe('Local Execution Batch 6: Execution Coordinator & Consent Gates', () => {
  it('validates bounded AI-safe test plans and blocks shell keys, unknown ops, and cross-package steps', () => {
    const ok = validateTestPlan({
      planId: 'plan_1',
      title: 'Inspect demo app',
      targetPackage: 'com.example.demo',
      source: 'AI_SUGGESTED',
      steps: [
        { stepId: 's1', label: 'Details', operationId: 'PACKAGE_GET_DETAILS', args: { packageName: 'com.example.demo' } },
        { stepId: 's2', label: 'Resources', operationId: 'DEVICE_RESOURCE_SNAPSHOT' },
      ],
    });
    assert.equal(ok.ok, true);

    const shellPlan = validateTestPlan({
      planId: 'p2',
      targetPackage: 'com.example.demo',
      steps: [{ stepId: 's1', label: 'Bad', operationId: 'PACKAGE_GET_DETAILS', args: { command: 'rm -rf /' } }],
    });
    assert.equal(shellPlan.ok, false);
    if (!shellPlan.ok) assert.equal(shellPlan.code, 'FORBIDDEN_PAYLOAD_KEY');

    const unknownOp = validateTestPlan({
      planId: 'p3',
      targetPackage: 'com.example.demo',
      steps: [{ stepId: 's1', label: 'Shell', operationId: 'EXECUTE_SHELL' }],
    });
    assert.equal(unknownOp.ok, false);
    if (!unknownOp.ok) assert.equal(unknownOp.code, 'UNKNOWN_OPERATION_ID');

    const crossPkg = validateTestPlan({
      planId: 'p4',
      targetPackage: 'com.example.demo',
      steps: [
        { stepId: 's1', label: 'Other', operationId: 'PACKAGE_GET_DETAILS', args: { packageName: 'com.other.app' } },
      ],
    });
    assert.equal(crossPkg.ok, false);
    if (!crossPkg.ok) assert.equal(crossPkg.code, 'ACCESSIBILITY_TARGET_MISMATCH');

    const tooMany = validateTestPlan({
      planId: 'p5',
      targetPackage: 'com.example.demo',
      steps: Array.from({ length: MAX_TEST_PLAN_STEPS + 1 }, (_, i) => ({
        stepId: `s_${i}`,
        label: 'Res',
        operationId: 'DEVICE_RESOURCE_SNAPSHOT',
      })),
    });
    assert.equal(tooMany.ok, false);
  });

  it('requires explicit consent grants with matching phrases for high-risk and root actions', () => {
    const clock = makeClock();
    const clearPrompt = buildConsentPrompt('CLEAR_TARGET_DATA', 'com.example.demo');
    assert.equal(clearPrompt.tier, 'STRONG_CONFIRM');
    assert.equal(clearPrompt.requiredPhrase, 'com.example.demo');

    assert.equal(
      isConsentGrantValid(makeGrant('CLEAR_TARGET_DATA', 'com.example.demo', clock.now(), 'wrong'), 'CLEAR_TARGET_DATA', 'com.example.demo', clock.now()),
      false,
    );
    assert.equal(
      isConsentGrantValid(makeGrant('CLEAR_TARGET_DATA', 'com.example.demo', clock.now(), 'com.example.demo'), 'CLEAR_TARGET_DATA', 'com.example.demo', clock.now()),
      true,
    );
    const rootPrompt = buildConsentPrompt('ENABLE_ROOT_MODE', null);
    assert.equal(rootPrompt.requiredPhrase, 'ENABLE ROOT');
  });

  it('runs preflight session lifecycle and requires explicit INSTALL_APK consent before handoff', () => {
    const clock = makeClock();
    const coord = new LocalExecutionCoordinator({ now: clock.now });

    const blocked = coord.startPreflightSession({
      sessionId: 'sess_blocked',
      targetApp: {
        packageName: 'com.example.demo',
        label: 'Demo',
        versionName: '1.2.0',
        versionCode: 4,
        signingCertSha256: null,
        hasLauncherActivity: true,
      },
      artifacts: [VALID_ARTIFACT],
      device: { ...VALID_DEVICE, freeInternalStorageBytes: 1024 },
    });
    assert.equal(blocked.ok, false);
    assert.equal(coord.store.getSnapshot().session?.state, 'FAILED');

    const ok = coord.startPreflightSession({
      sessionId: 'sess_ok',
      targetApp: {
        packageName: 'com.example.demo',
        label: 'Demo',
        versionName: '1.2.0',
        versionCode: 4,
        signingCertSha256: 'b'.repeat(64),
        hasLauncherActivity: true,
      },
      artifacts: [VALID_ARTIFACT],
      device: VALID_DEVICE,
      stagedApkSha256: 'a'.repeat(64),
    });
    assert.equal(ok.ok, true);

    const noConsent = coord.requestInstallHandoff(null);
    assert.equal(noConsent.ok, false);
    assert.equal(noConsent.error.code, 'CONSENT_REQUIRED');

    const handedOff = coord.requestInstallHandoff(
      makeGrant('INSTALL_APK', 'com.example.demo', clock.now()),
    );
    assert.equal(handedOff.ok, true);
    assert.equal(coord.store.getSnapshot().session?.state, 'AWAITING_INSTALL_CONFIRMATION');
  });

  it('enforces plan approval, runs bounded steps truthfully, handles cancellation, and exports local-only evidence', async () => {
    const clock = makeClock();
    const std = createStandardAndroidProvider({
      listVisibleApps: async () => [{ packageName: 'com.example.demo' }],
      getPackageDetails: async (pkg) => ({ packageName: pkg, versionName: '1.2.0' }),
      getInstallSessionStatus: async () => ({ status: 'PENDING' }),
      getResourceSnapshot: async () => ({ note: 'token=secretabc123' }),
    });
    const shizuku = createShizukuProvider(
      {
        getStatus: async () => ({
          installed: true,
          binderAlive: true,
          authorized: true,
          backendUid: 2000,
          apiVersion: 13,
          androidSdk: 35,
        }),
        checkCapability: async () => ({ supported: true }),
        invokeRegisteredOperation: async () => ({ ok: true }),
      },
      'SHIZUKU_ADB',
    );
    const coord = new LocalExecutionCoordinator({
      now: clock.now,
      standardProvider: std,
      shizukuProvider: shizuku,
      androidSdk: 35,
    });
    coord.setRequestedMode('SHIZUKU_ADB');
    coord.startPreflightSession({
      sessionId: 'sess_plan',
      targetApp: {
        packageName: 'com.example.demo',
        label: 'Demo',
        versionName: '1.2.0',
        versionCode: 4,
        signingCertSha256: null,
        hasLauncherActivity: true,
      },
      artifacts: [VALID_ARTIFACT],
      device: VALID_DEVICE,
    });

    const plan = {
      planId: 'plan_run_1',
      title: 'Demo checks',
      targetPackage: 'com.example.demo',
      source: 'AI_SUGGESTED' as const,
      steps: [
        { stepId: 's1', label: 'Details', operationId: 'PACKAGE_GET_DETAILS', args: { packageName: 'com.example.demo' } },
        { stepId: 's2', label: 'Force Stop', operationId: 'PACKAGE_FORCE_STOP_SELECTED', args: { packageName: 'com.example.demo' } },
        { stepId: 's3', label: 'Resources', operationId: 'DEVICE_RESOURCE_SNAPSHOT' },
      ],
    };

    const unapproved = await coord.runApprovedTestPlan(plan, { planApproved: false });
    assert.equal(unapproved.ok, false);
    assert.equal(unapproved.error.code, 'CONSENT_REQUIRED');

    const run = await coord.runApprovedTestPlan(plan, {
      planApproved: true,
      approvalGrant: makeGrant('APPROVE_TEST_PLAN', 'com.example.demo', clock.now()),
    });
    assert.equal(run.ok, true);
    if (run.ok) {
      assert.equal(run.report.passedCount, 2);
      assert.equal(run.report.blockedCount, 1); // Force-stop lacks explicit step consent
      assert.equal(run.report.steps[1].status, 'BLOCKED_PERMISSION');
    }

    // Cancel and verify subsequent run cancels cleanly
    coord.requestCancel();
    const cancelledRun = await coord.runApprovedTestPlan(plan, {
      planApproved: true,
      approvalGrant: makeGrant('APPROVE_TEST_PLAN', 'com.example.demo', clock.now()),
    });
    assert.equal(cancelledRun.ok, true);
    if (cancelledRun.ok) {
      assert.equal(cancelledRun.report.cancelled, true);
      assert.equal(cancelledRun.report.cancelledCount, 3);
    }

    const bundle = coord.exportSessionEvidence();
    assert.equal(bundle.localOnly, true);
    assert.equal(bundle.uploadedToCloud, false);
    assert.ok(bundle.includedItems > 0);
  });

  it('downgrades immediately to STANDARD mode on Shizuku binder death and blocks root without consent', async () => {
    const clock = makeClock();
    const shizuku = createShizukuProvider(
      {
        getStatus: async () => ({
          installed: true,
          binderAlive: true,
          authorized: true,
          backendUid: 2000,
          apiVersion: 13,
          androidSdk: 35,
        }),
        checkCapability: async () => ({ supported: true }),
        invokeRegisteredOperation: async () => {
          throw new Error('Binder dead');
        },
      },
      'SHIZUKU_ADB',
    );
    const coord = new LocalExecutionCoordinator({
      now: clock.now,
      shizukuProvider: shizuku,
      androidSdk: 35,
    });

    const deniedRoot = coord.setRequestedMode('SHIZUKU_ROOT');
    assert.equal(deniedRoot.ok, false);
    assert.equal(deniedRoot.error.code, 'ROOT_MODE_CONFIRMATION_REQUIRED');

    coord.setRequestedMode('SHIZUKU_ADB');
    const res = await coord.executeOperation(
      { operationId: 'PACKAGE_FORCE_STOP_SELECTED', args: { packageName: 'com.example.demo' } },
      { consent: makeGrant('FORCE_STOP_TARGET', 'com.example.demo', clock.now()) },
    );
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'SHIZUKU_BINDER_DEAD');
    assert.equal(coord.store.getSnapshot().activeMode, 'STANDARD');

    coord.stopSession('done');
    const src = readFileSync('src/features/localExecution/executionCoordinator.ts', 'utf8');
    assert.equal(/executeShell\s*\(|child_process|\bfetch\s*\(/.test(src), false);
  });
});

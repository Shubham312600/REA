import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { findForbiddenSecretKeys } from '../features/apkBuild/buildContracts';
import {
  createRuntimeTestPlan,
  evaluateRuntimeInstallReadiness,
  evaluateRuntimeTestEvidence,
} from '../features/apkBuild/runtimeTestPlan';
import { evaluateRebuildGuardrails } from '../features/install/rebuildGuardrails';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const CERT_1 = '1'.repeat(64);
const CERT_2 = '2'.repeat(64);

const VERIFIED_REPORT = {
  allChecksPassed: true,
  installableCandidate: true,
  signingIdentityChanged: false,
  summary: 'All 7 independent verification gates passed (installable candidate).',
};

const UNVERIFIED_REPORT = {
  allChecksPassed: false,
  installableCandidate: false,
  signingIdentityChanged: false,
  summary: 'APK is unsigned; installableCandidate=false.',
};

describe('Batch 14 — Installation & Runtime Test Harness Integration', () => {
  it('blocks unsigned/unverified builds from install readiness and test plan creation', () => {
    const readiness = evaluateRuntimeInstallReadiness({
      isNativeHost: true,
      canRequestPackageInstalls: true,
      deviceApiLevel: 35,
      packageName: 'com.example.demo',
      minSdkVersion: 26,
      candidateVersionCode: 10,
      candidateSignerCertSha256: CERT_1,
      installedVersionCode: 9,
      installedSignerCertSha256: CERT_1,
      splitCount: 1,
      allSplitsValidated: true,
      outputSha256: SHA_A,
      verificationReport: UNVERIFIED_REPORT,
    });

    assert.equal(readiness.readyToPromptInstall, false);
    assert.equal(readiness.code, 'UNVERIFIED_BUILD_BLOCKED');
    assert.equal(readiness.requiresExplicitUserConfirmation, true);
    assert.equal(readiness.autoInstallAllowed, false);
    assert.equal(readiness.autoLaunchAllowed, false);

    assert.throws(() =>
      createRuntimeTestPlan({
        planId: 'rtp_bad',
        projectId: 'proj_demo',
        buildId: 'bld_01',
        packageName: 'com.example.demo',
        expectedOutputSha256: SHA_A,
        expectedVersionCode: 10,
        expectedSignerCertSha256: CERT_1,
        splitCount: 1,
        requiresUninstallFirst: false,
        verificationReport: UNVERIFIED_REPORT,
      }),
    );
  });

  it('detects downgrade, signer mismatch, web sandbox, and SDK incompatibility truthfully', () => {
    const downgrade = evaluateRuntimeInstallReadiness({
      isNativeHost: true,
      canRequestPackageInstalls: true,
      deviceApiLevel: 35,
      packageName: 'com.example.demo',
      minSdkVersion: 26,
      candidateVersionCode: 8,
      candidateSignerCertSha256: CERT_2,
      installedVersionCode: 10,
      installedSignerCertSha256: CERT_1,
      splitCount: 1,
      allSplitsValidated: true,
      outputSha256: SHA_A,
      verificationReport: VERIFIED_REPORT,
    });

    assert.equal(downgrade.readyToPromptInstall, true);
    assert.equal(downgrade.downgradeDetected, true);
    assert.equal(downgrade.signerMismatch, true);
    assert.equal(downgrade.requiresUninstallFirst, true);
    assert.equal(downgrade.code, 'DOWNGRADE_BLOCKED_REQUIRES_UNINSTALL');

    const webBlocked = evaluateRuntimeInstallReadiness({
      isNativeHost: false,
      canRequestPackageInstalls: null,
      deviceApiLevel: null,
      packageName: 'com.example.demo',
      minSdkVersion: 26,
      candidateVersionCode: 12,
      candidateSignerCertSha256: CERT_1,
      installedVersionCode: null,
      installedSignerCertSha256: null,
      splitCount: 1,
      allSplitsValidated: true,
      outputSha256: SHA_A,
      verificationReport: VERIFIED_REPORT,
    });
    assert.equal(webBlocked.readyToPromptInstall, false);
    assert.equal(webBlocked.code, 'UNSUPPORTED_PLATFORM');

    const apiBlocked = evaluateRuntimeInstallReadiness({
      isNativeHost: true,
      canRequestPackageInstalls: true,
      deviceApiLevel: 24,
      packageName: 'com.example.demo',
      minSdkVersion: 29,
      candidateVersionCode: 12,
      candidateSignerCertSha256: CERT_1,
      installedVersionCode: null,
      installedSignerCertSha256: null,
      splitCount: 1,
      allSplitsValidated: true,
      outputSha256: SHA_A,
      verificationReport: VERIFIED_REPORT,
    });
    assert.equal(apiBlocked.readyToPromptInstall, false);
    assert.equal(apiBlocked.code, 'INCOMPATIBLE_SDK');
  });

  it('creates split-aware runtime test plans and never fabricates launch pass without OBSERVED_DEVICE evidence', () => {
    const plan = createRuntimeTestPlan({
      planId: 'rtp_split_01',
      projectId: 'proj_demo',
      buildId: 'bld_split_01',
      packageName: 'com.example.splitapp',
      expectedOutputSha256: SHA_B,
      expectedVersionCode: 42,
      expectedSignerCertSha256: CERT_1,
      splitCount: 3,
      requiresUninstallFirst: true,
      verificationReport: VERIFIED_REPORT,
      createdAtIso: '2026-12-30T00:00:00.000Z',
    });

    assert.deepEqual(findForbiddenSecretKeys(plan), []);
    assert.equal(plan.autoInstallAllowed, false);
    assert.equal(plan.autoLaunchAllowed, false);
    assert.equal(plan.requiresExplicitUserConfirmation, true);
    assert.ok(plan.checks.some((c) => c.id === 'SPLIT_COHERENCE_CHECK'));

    const unavailable = evaluateRuntimeTestEvidence(plan, {
      evidenceType: 'UNAVAILABLE',
    });
    assert.equal(unavailable.overallStatus, 'UNAVAILABLE');
    assert.equal(unavailable.passedCheckIds.length, 0);
    assert.equal(unavailable.neverFabricatedLaunchSuccess, true);

    const partial = evaluateRuntimeTestEvidence(plan, {
      evidenceType: 'OBSERVED_DEVICE',
      stagedDigestMatched: 'PASS',
      installedPackageVerified: 'PASS',
      splitCoherenceVerified: 'PASS',
      launchIntentDispatched: 'NOT_OBSERVED',
      coldStartCrashFree: 'NOT_OBSERVED',
    });
    assert.equal(partial.overallStatus, 'PENDING_OBSERVATION');
    assert.ok(partial.pendingCheckIds.includes('EXPLICIT_LAUNCH_SMOKE'));

    const passed = evaluateRuntimeTestEvidence(plan, {
      evidenceType: 'OBSERVED_DEVICE',
      stagedDigestMatched: 'PASS',
      installedPackageVerified: 'PASS',
      splitCoherenceVerified: 'PASS',
      launchIntentDispatched: 'PASS',
      coldStartCrashFree: 'PASS',
    });
    assert.equal(passed.overallStatus, 'VERIFIED_PASS');
    assert.equal(passed.failedCheckIds.length, 0);
    assert.equal(passed.pendingCheckIds.length, 0);
  });

  it('extends rebuildGuardrails with installGate while keeping legacy callers compatible', () => {
    const legacy = evaluateRebuildGuardrails({
      packageName: 'com.example.demo',
      originalApkSha256: SHA_A,
      originalApkName: 'demo.apk',
      dirtyOrEditedPaths: ['res/values/strings.xml'],
      workingRevisionNumber: 1,
      splitCount: 1,
      allSplitsValidated: true,
      minSdk: 24,
      targetSdk: 35,
      deviceApiLevel: 35,
      originalCertSha256: CERT_1,
      candidateCertSha256: null,
      hasPreviousArtifact: false,
      isNativeHost: false,
      hasExternalRebuildService: false,
    });
    assert.equal(legacy.installGate.allowedToPromptInstall, false);
    assert.equal(legacy.installGate.verificationPassed, false);
    assert.equal(legacy.installGate.userConfirmationRequired, true);

    const verifiedNative = evaluateRebuildGuardrails({
      packageName: 'com.example.demo',
      originalApkSha256: SHA_A,
      originalApkName: 'demo.apk',
      dirtyOrEditedPaths: ['res/values/strings.xml'],
      workingRevisionNumber: 2,
      splitCount: 2,
      allSplitsValidated: true,
      minSdk: 24,
      targetSdk: 35,
      deviceApiLevel: 35,
      originalCertSha256: CERT_1,
      candidateCertSha256: CERT_2,
      hasPreviousArtifact: true,
      isNativeHost: true,
      hasExternalRebuildService: true,
      verificationReport: { ...VERIFIED_REPORT, signingIdentityChanged: true },
      buildManifestId: 'bld_verified_01',
      expectedOutputSha256: SHA_B,
      installedVersionCode: 10,
      candidateVersionCode: 9,
    });
    assert.equal(verifiedNative.installGate.allowedToPromptInstall, true);
    assert.equal(verifiedNative.installGate.verificationPassed, true);
    assert.equal(verifiedNative.installGate.downgradeDetected, true);
    assert.equal(verifiedNative.installGate.requiresUninstallFirst, true);
    assert.equal(verifiedNative.installGate.buildManifestId, 'bld_verified_01');
  });

  it('ReaPackageInstallerPlugin.kt exposes prepareVerifiedBuildInstall with strict read-only safety invariants', () => {
    const kotlinPath = resolve(process.cwd(), 'native/android/plugins/ReaPackageInstallerPlugin.kt');
    const source = readFileSync(kotlinPath, 'utf8');

    assert.ok(source.includes('fun prepareVerifiedBuildInstall(call: PluginCall)'));
    assert.ok(source.includes('put("prepareVerifiedBuildInstall")'));
    assert.ok(source.includes('UNVERIFIED_BUILD_REJECTED'));
    assert.ok(source.includes('put("autoInstalled", false)'));
    assert.ok(source.includes('put("requiresUserConfirmation", true)'));
    assert.ok(source.includes('put("pluginVersion", "1.6.0")'));
    assert.ok(source.includes('SHA256_HEX_RE'));

    assert.ok(!source.includes('Runtime.getRuntime().exec'), 'Must never execute shell commands');
    assert.ok(!source.includes('ProcessBuilder'), 'Must never spawn OS subprocesses');
    assert.ok(!/pm\s+install\b/i.test(source.replace(/\/\*[\s\S]*?\*\//g, '')), 'Must never invoke pm install');
  });
});

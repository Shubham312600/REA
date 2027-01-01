import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ALLOWED_NATIVE_BRIDGE_COMMANDS,
  validateNativeBridgeMessage,
} from '../core/nativeBridge';
import { browserProvider } from '../core/providers';
import type {
  CapabilityHealth,
  NativeCapabilityHandshake,
} from '../core/providers/providerContracts';
import type { NativeProjectArtifact } from '../features/workspace/workspaceJournal';
import {
  buildInstallConfirmationDetails,
  evaluateInstallPreflight,
  evaluatePostInstallVerification,
  isRetryableFailure,
  mapNativeStatusToInstallOutcome,
  transitionInstallState,
  type InstallPreflightInput,
} from '../features/install/installLifecycle';

function makeNativeHandshake(overrides?: Partial<NativeCapabilityHandshake>): NativeCapabilityHandshake {
  return {
    protocolVersion: 1,
    activeEngine: 'NATIVE_ANDROID_HOST',
    platform: 'android',
    nativeHostAvailable: true,
    registeredPlugins: ['ReaCapabilities', 'ReaWorkspace', 'ReaPackageInstaller'],
    deviceInfo: {
      manufacturer: 'Google',
      model: 'Pixel Test',
      sdkInt: 34,
      release: '14',
      supportedAbis: ['arm64-v8a'],
      appPackage: 'com.aistudio.apkinspector.vkmqtr',
      appVersionName: '1.35.0',
      appVersionCode: 42,
      canRequestPackageInstalls: true,
      internalAvailableBytes: 2 * 1024 * 1024 * 1024,
      internalTotalBytes: 64 * 1024 * 1024 * 1024,
    },
    checkedAtEpochMs: Date.now(),
    evidenceType: 'OBSERVED_DEVICE',
    fallbackReason: null,
    ...overrides,
  };
}

function makeHealth(
  id: CapabilityHealth['id'],
  state: CapabilityHealth['state'] = 'READY',
): CapabilityHealth {
  return {
    id,
    state,
    checkedAt: new Date().toISOString(),
    checkedAtEpochMs: Date.now(),
    durationMs: 5,
    pluginVersion: '1.2.0',
    contractVersion: 1,
    safeMessage: state === 'READY' ? 'OK' : `State is ${state}`,
    supportedOperations: ['checkHealth'],
  };
}

function makeStagedArtifact(overrides?: Partial<NativeProjectArtifact>): NativeProjectArtifact {
  return {
    artifactId: 'art_1',
    projectId: 'proj_1',
    displayName: 'demo.apk',
    relativePath: 'projects/proj_1/artifacts/art_1/source.apk',
    sizeBytes: 12 * 1024 * 1024,
    sha256: 'a'.repeat(64),
    importedAt: new Date().toISOString(),
    stagingState: 'READY',
    integrity: 'VERIFIED',
    verifiedAt: new Date().toISOString(),
    sourceContainerType: 'APK',
    installable: true,
    ...overrides,
  };
}

function makeBasePreflightInput(overrides?: Partial<InstallPreflightInput>): InstallPreflightInput {
  return {
    projectId: 'proj_1',
    handshake: makeNativeHandshake(),
    installerHealth: makeHealth('ReaPackageInstaller', 'READY'),
    workspaceHealth: makeHealth('ReaWorkspace', 'READY'),
    stagedArtifact: makeStagedArtifact(),
    appLabel: 'Demo App',
    packageName: 'com.example.demo',
    versionName: '2.0.0',
    versionCode: 20,
    minSdk: 26,
    targetSdk: 34,
    signingCertSha256: 'bb'.repeat(32),
    allSplitsValidated: true,
    existingInstalledPackage: null,
    ...overrides,
  };
}

describe('Phase 3 (P0-03): Android PackageInstaller Lifecycle', () => {
  it('enforces strict state transitions and forbids jumping from COMMIT_SUBMITTED to INSTALLED_VERIFIED', () => {
    let state = transitionInstallState('IDLE', 'BEGIN_PREFLIGHT');
    state = transitionInstallState(state, 'PREFLIGHT_OK');
    state = transitionInstallState(state, 'CONFIRM_INSTALL');
    state = transitionInstallState(state, 'WRITE_STARTED');
    state = transitionInstallState(state, 'COMMIT_ACKNOWLEDGED');
    assert.equal(state, 'COMMIT_SUBMITTED');

    // Must NOT jump directly from commit() return to verified success
    assert.throws(() => transitionInstallState('COMMIT_SUBMITTED', 'VERIFY_CONFIRMED'));

    state = transitionInstallState(state, 'STATUS_PENDING_USER_ACTION');
    assert.equal(state, 'USER_ACTION_REQUIRED');
    state = transitionInstallState(state, 'STATUS_SUCCESS');
    assert.equal(state, 'VERIFYING');
    state = transitionInstallState(state, 'VERIFY_CONFIRMED');
    assert.equal(state, 'INSTALLED_VERIFIED');
  });

  it('gates preflight on host, plugin health, staged artifact, path boundary, SDK, splits, and storage', () => {
    // Valid native preflight passes
    const ok = evaluateInstallPreflight(makeBasePreflightInput());
    assert.equal(ok.canInstall, true);
    assert.equal(ok.disabledReason, null);
    assert.equal(ok.expectedSha256s['projects/proj_1/artifacts/art_1/source.apk'], 'a'.repeat(64));

    // Browser sandbox blocked
    const browserBlocked = evaluateInstallPreflight(
      makeBasePreflightInput({
        handshake: makeNativeHandshake({ activeEngine: 'BROWSER_ONLY', nativeHostAvailable: false }),
      }),
    );
    assert.equal(browserBlocked.canInstall, false);
    assert.ok(browserBlocked.issues.some((i) => i.code === 'BROWSER_SANDBOX'));

    // Permission required surfaces grant flag
    const permBlocked = evaluateInstallPreflight(
      makeBasePreflightInput({
        installerHealth: makeHealth('ReaPackageInstaller', 'PERMISSION_REQUIRED'),
      }),
    );
    assert.equal(permBlocked.canInstall, false);
    assert.equal(permBlocked.requiresPermissionGrant, true);

    // Path traversal / wrong project rejected
    const badPath = evaluateInstallPreflight(
      makeBasePreflightInput({
        stagedArtifact: makeStagedArtifact({ relativePath: 'projects/proj_2/artifacts/art_1/source.apk' }),
      }),
    );
    assert.equal(badPath.canInstall, false);
    assert.ok(badPath.issues.some((i) => i.code === 'ARTIFACT_PATH_UNSAFE'));

    // Incompatible minSdk rejected
    const badSdk = evaluateInstallPreflight(makeBasePreflightInput({ minSdk: 36 }));
    assert.equal(badSdk.canInstall, false);
    assert.ok(badSdk.issues.some((i) => i.code === 'SDK_INCOMPATIBLE'));

    // Unvalidated split set blocked
    const badSplit = evaluateInstallPreflight(
      makeBasePreflightInput({
        splitPaths: [
          'projects/proj_1/artifacts/art_1/base.apk',
          'projects/proj_1/artifacts/art_1/split_1.apk',
        ],
        allSplitsValidated: false,
      }),
    );
    assert.equal(badSplit.canInstall, false);
    assert.ok(badSplit.issues.some((i) => i.code === 'INCOMPLETE_SPLIT_SET'));

    // Update + downgrade + signer mismatch surfaced as warnings in confirmation details
    const updateInput = makeBasePreflightInput({
      versionCode: 10,
      existingInstalledPackage: {
        installed: true,
        packageName: 'com.example.demo',
        versionName: '3.0.0',
        versionCode: 30,
        signingCertSha256: 'cc'.repeat(32),
      },
    });
    const updatePreflight = evaluateInstallPreflight(updateInput);
    assert.equal(updatePreflight.canInstall, true);
    assert.equal(updatePreflight.isUpdate, true);
    assert.equal(updatePreflight.isDowngrade, true);
    assert.equal(updatePreflight.signerMismatch, true);
    const confirm = buildInstallConfirmationDetails(updateInput, updatePreflight);
    assert.ok(confirm.warnings.length >= 3);
  });

  it('maps every Android PackageInstaller status code and retryability truthfully', () => {
    assert.equal(mapNativeStatusToInstallOutcome('PENDING_USER_ACTION').nextState, 'USER_ACTION_REQUIRED');
    assert.equal(mapNativeStatusToInstallOutcome('SUCCESS').nextState, 'VERIFYING');
    assert.equal(mapNativeStatusToInstallOutcome('FAILURE_ABORTED').nextState, 'CANCELLED');
    assert.equal(mapNativeStatusToInstallOutcome('FAILURE_ABORTED').retryable, true);
    assert.equal(mapNativeStatusToInstallOutcome('FAILURE_CONFLICT').retryable, false);
    assert.equal(mapNativeStatusToInstallOutcome('FAILURE_STORAGE').retryable, true);
    assert.equal(mapNativeStatusToInstallOutcome('FAILURE_INVALID').retryable, false);
    assert.equal(mapNativeStatusToInstallOutcome('UNKNOWN').nextState, 'UNKNOWN_REQUIRES_RECHECK');

    assert.equal(
      isRetryableFailure({
        projectId: 'p',
        artifactId: 'a',
        sessionId: 1,
        packageName: 'com.example.demo',
        appLabel: 'Demo',
        expectedVersionCode: 1,
        expectedCertSha256: null,
        state: 'FAILED',
        statusCode: 'FAILURE_CONFLICT',
        reasonCode: 'FAILURE_CONFLICT',
        message: 'Conflict',
        retryable: false,
        hasPendingConfirmationIntent: false,
        startedAtMs: 0,
        updatedAtMs: 0,
        receipt: null,
      }),
      false,
    );
  });

  it('distinguishes INSTALLED_VERIFIED, INSTALLED_UNVERIFIED, and FAILED during post-install verification', () => {
    const verified = evaluatePostInstallVerification(
      { packageName: 'com.example.demo', expectedVersionCode: 20, expectedCertSha256: 'aa'.repeat(32) },
      { installed: true, packageName: 'com.example.demo', versionName: '2.0', versionCode: 20, signingCertSha256: 'aa'.repeat(32) },
    );
    assert.equal(verified.state, 'INSTALLED_VERIFIED');

    const visibilityBlocked = evaluatePostInstallVerification(
      { packageName: 'com.example.demo', expectedVersionCode: 20 },
      { installed: false, packageName: 'com.example.demo' },
      { visibilityRestricted: true },
    );
    assert.equal(visibilityBlocked.state, 'INSTALLED_UNVERIFIED');

    const certMissing = evaluatePostInstallVerification(
      { packageName: 'com.example.demo', expectedVersionCode: 20, expectedCertSha256: 'aa'.repeat(32) },
      { installed: true, packageName: 'com.example.demo', versionName: '2.0', versionCode: 20, signingCertSha256: null },
    );
    assert.equal(certMissing.state, 'INSTALLED_UNVERIFIED');

    const notFound = evaluatePostInstallVerification(
      { packageName: 'com.example.demo', expectedVersionCode: 20 },
      { installed: false, packageName: 'com.example.demo' },
      { visibilityRestricted: false },
    );
    assert.equal(notFound.state, 'FAILED');
  });

  it('fails closed in browserProvider and validates Phase 3 bridge commands', async () => {
    for (const cmd of [
      'PACKAGE_INSTALL_OPEN_SETTINGS',
      'PACKAGE_INSTALL_GET_STATUS',
      'PACKAGE_INSTALL_LAUNCH_CONFIRMATION',
      'PACKAGE_INSTALL_ABANDON_SESSION',
      'PACKAGE_INSTALL_LIST_SESSIONS',
    ]) {
      assert.ok(ALLOWED_NATIVE_BRIDGE_COMMANDS.includes(cmd as never));
      const res = validateNativeBridgeMessage(
        JSON.stringify({
          protocolVersion: 1,
          requestId: `req_${cmd}`,
          sessionToken: 'tok_p3',
          origin: 'https://localhost',
          command: cmd,
          payload: {},
        }),
        'https://localhost',
        { trustedOrigins: ['https://localhost'], expectedSessionToken: 'tok_p3' },
      );
      assert.equal(res.ok, true);
    }

    const calls = [
      browserProvider.openUnknownSourcesSettings(),
      browserProvider.getInstallSessionStatus(1),
      browserProvider.launchPendingConfirmation(1),
      browserProvider.abandonInstallSession(1),
      browserProvider.listActiveInstallSessions(),
    ];
    for (const p of calls) {
      const r = await p;
      assert.equal(r.ok, false);
      assert.equal(r.evidenceType, 'UNAVAILABLE');
    }
  });

  it('copies & registers non-exported ReaPackageInstallerReceiver idempotently and enforces security hygiene', async () => {
    const receiverSrc = readFileSync('native/android/receivers/ReaPackageInstallerReceiver.kt', 'utf8');
    const pluginSrc = readFileSync('native/android/plugins/ReaPackageInstallerPlugin.kt', 'utf8');

    const forbidden = [
      /Runtime\.getRuntime\(\)\.exec/,
      /\bProcessBuilder\b/,
      /pm\s+install/i,
      /\bDexClassLoader\b/,
      /\bSystem\.load\s*\(/,
      /MANAGE_EXTERNAL_STORAGE/,
      /QUERY_ALL_PACKAGES/,
      /BIND_ACCESSIBILITY_SERVICE/,
      /READ_LOGS/,
    ];
    for (const src of [receiverSrc, pluginSrc]) {
      const executable = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      for (const regex of forbidden) {
        assert.equal(regex.test(executable), false, `Forbidden pattern ${regex} found`);
      }
    }
    assert.match(receiverSrc, /STATUS_PENDING_USER_ACTION/);
    assert.match(receiverSrc, /STATUS_FAILURE_CONFLICT/);
    assert.match(receiverSrc, /STATUS_FAILURE_STORAGE/);
    assert.match(receiverSrc, /getSharedPreferences/);
    assert.match(pluginSrc, /INTEGRITY_MISMATCH/);
    assert.match(pluginSrc, /getInstallSessionStatus/);
    assert.match(pluginSrc, /launchPendingConfirmation/);
    assert.match(pluginSrc, /abandonInstallSession/);
    assert.match(pluginSrc, /listActiveSessions/);

    const mod = (await import('../../scripts/inject-android-plugins.mjs')) as {
      injectAndroidPlugins: (repoRoot: string) => {
        copiedFiles: string[];
        copiedReceivers: string[];
      };
    };

    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-p3-inject-'));
    try {
      const pluginsSrc = join(tempRoot, 'native', 'android', 'plugins');
      const receiversSrc = join(tempRoot, 'native', 'android', 'receivers');
      mkdirSync(pluginsSrc, { recursive: true });
      mkdirSync(receiversSrc, { recursive: true });
      for (const f of readdirSync(join(process.cwd(), 'native', 'android', 'plugins'))) {
        writeFileSync(join(pluginsSrc, f), readFileSync(join(process.cwd(), 'native', 'android', 'plugins', f), 'utf8'));
      }
      for (const f of readdirSync(join(process.cwd(), 'native', 'android', 'receivers'))) {
        writeFileSync(join(receiversSrc, f), readFileSync(join(process.cwd(), 'native', 'android', 'receivers', f), 'utf8'));
      }
      const pkgDir = join(tempRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'aistudio', 'apkinspector', 'vkmqtr');
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(
        join(tempRoot, 'android', 'build.gradle'),
        `buildscript {\n    dependencies {\n        classpath 'com.android.tools.build:gradle:9.4.1'\n    }\n}\n`,
      );
      writeFileSync(
        join(tempRoot, 'android', 'app', 'build.gradle'),
        `apply plugin: 'com.android.application'\nandroid {\n    compileSdk = 36\n}\n`,
      );
      writeFileSync(
        join(pkgDir, 'MainActivity.java'),
        `package com.aistudio.apkinspector.vkmqtr;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n`,
      );
      writeFileSync(
        join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="REA">\n    </application>\n</manifest>\n`,
      );

      const first = mod.injectAndroidPlugins(tempRoot);
      const manifest1 = readFileSync(join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
      mod.injectAndroidPlugins(tempRoot);
      const manifest2 = readFileSync(join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');

      assert.equal(first.copiedFiles.length, 10);
      assert.deepEqual(first.copiedReceivers, ['ReaPackageInstallerReceiver.kt']);
      assert.equal(manifest1, manifest2);
      assert.match(manifest1, /android:name="\.receivers\.ReaPackageInstallerReceiver"/);
      assert.match(manifest1, /android:exported="false"/);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

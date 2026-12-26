import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALLOWED_NATIVE_BRIDGE_COMMANDS } from '../core/nativeBridge';
import {
  browserProvider,
  type CapabilityHealth,
  type NativeCapabilityHandshake,
} from '../core/providers';
import {
  canLaunchVerifiedPackage,
  classifyStrategyAReadiness,
  evaluateInstallPreflight,
  type InstallPreflightInput,
} from '../features/install/installLifecycle';
import type { NativeProjectArtifact } from '../features/workspace/workspaceJournal';

function makeNativeHandshake(canRequestPackageInstalls: boolean): NativeCapabilityHandshake {
  return {
    protocolVersion: 1,
    activeEngine: 'NATIVE_ANDROID_HOST',
    platform: 'android',
    nativeHostAvailable: true,
    registeredPlugins: ['ReaCapabilities'],
    deviceInfo: {
      manufacturer: 'vivo',
      model: 'V2545',
      sdkInt: 36,
      release: '16',
      supportedAbis: ['arm64-v8a'],
      appPackage: 'com.aistudio.apkinspector.vkmqtr',
      appVersionName: '1.46.0',
      appVersionCode: 56,
      canRequestPackageInstalls,
      internalAvailableBytes: 2 * 1024 * 1024 * 1024,
      internalTotalBytes: 128 * 1024 * 1024 * 1024,
    },
    checkedAtEpochMs: Date.now(),
    evidenceType: 'OBSERVED_DEVICE',
    fallbackReason: null,
  };
}

function makeHealth(
  id: CapabilityHealth['id'],
  state: CapabilityHealth['state'],
): CapabilityHealth {
  return {
    id,
    state,
    checkedAt: new Date().toISOString(),
    checkedAtEpochMs: Date.now(),
    durationMs: 12,
    pluginVersion: '1.3.0',
    contractVersion: 1,
    supportedOperations: ['checkHealth'],
  };
}

function makeStagedArtifact(projectId = 'proj_1'): NativeProjectArtifact {
  return {
    artifactId: 'art_1',
    projectId,
    displayName: 'sample.apk',
    relativePath: `projects/${projectId}/staged/sample.apk`,
    sizeBytes: 4 * 1024 * 1024,
    sha256: 'a'.repeat(64),
    importedAt: new Date().toISOString(),
    stagingState: 'READY',
    integrity: 'VERIFIED',
    verifiedAt: new Date().toISOString(),
    sourceContainerType: 'APK',
    installable: true,
  };
}

function makePreflightInput(overrides: Partial<InstallPreflightInput> = {}): InstallPreflightInput {
  return {
    projectId: 'proj_1',
    handshake: makeNativeHandshake(true),
    installerHealth: makeHealth('ReaPackageInstaller', 'READY'),
    workspaceHealth: makeHealth('ReaWorkspace', 'READY'),
    stagedArtifact: null,
    appLabel: 'Sample App',
    packageName: 'com.community.oneroom',
    versionName: '4.0.0',
    versionCode: 400,
    minSdk: 26,
    targetSdk: 35,
    signingCertSha256: 'b'.repeat(64),
    ...overrides,
  };
}

describe('Dual Preview Batch 5: Actual Android Execution Fixes (C/D/E) & Safe Launch', () => {
  it('fixes Bug D: flags requiresPermissionGrant even when no staged APK is linked or health is stale READY', () => {
    const preflightStaleReady = evaluateInstallPreflight(
      makePreflightInput({
        handshake: makeNativeHandshake(false),
        installerHealth: makeHealth('ReaPackageInstaller', 'READY'),
        stagedArtifact: null,
      }),
    );
    assert.equal(preflightStaleReady.canInstall, false);
    assert.equal(preflightStaleReady.requiresPermissionGrant, true);
    assert.equal(
      preflightStaleReady.issues.filter((i) => i.code === 'INSTALLER_PERMISSION_REQUIRED').length,
      1,
    );

    const preflightBothDenied = evaluateInstallPreflight(
      makePreflightInput({
        handshake: makeNativeHandshake(false),
        installerHealth: makeHealth('ReaPackageInstaller', 'PERMISSION_REQUIRED'),
        stagedArtifact: null,
      }),
    );
    assert.equal(preflightBothDenied.requiresPermissionGrant, true);
    // Must not emit duplicate permission-required issues
    assert.equal(
      preflightBothDenied.issues.filter((i) => i.code === 'INSTALLER_PERMISSION_REQUIRED').length,
      1,
    );
  });

  it('fixes Bug E: classifyStrategyAReadiness never displays READY when no staged APK is linked', () => {
    // Browser sandbox
    assert.deepEqual(
      classifyStrategyAReadiness({
        isNative: false,
        installerState: 'UNSUPPORTED_PLATFORM',
        hasStagedArtifact: false,
        preflight: null,
        installSessionState: null,
        canLaunchVerified: false,
      }),
      { label: 'UNAVAILABLE', tone: 'error', action: 'UNAVAILABLE' },
    );

    // Native Android, permission granted, no staged APK -> NEEDS STAGED APK (caution)
    const needsStaged = evaluateInstallPreflight(makePreflightInput({ stagedArtifact: null }));
    assert.deepEqual(
      classifyStrategyAReadiness({
        isNative: true,
        installerState: 'READY',
        hasStagedArtifact: false,
        preflight: needsStaged,
        installSessionState: null,
        canLaunchVerified: false,
      }),
      { label: 'NEEDS STAGED APK', tone: 'caution', action: 'STAGE_APK' },
    );

    // Native Android, permission denied, no staged APK -> PERMISSION REQUIRED
    const needsPerm = evaluateInstallPreflight(
      makePreflightInput({
        handshake: makeNativeHandshake(false),
        installerHealth: makeHealth('ReaPackageInstaller', 'PERMISSION_REQUIRED'),
        stagedArtifact: null,
      }),
    );
    assert.deepEqual(
      classifyStrategyAReadiness({
        isNative: true,
        installerState: 'PERMISSION_REQUIRED',
        hasStagedArtifact: false,
        preflight: needsPerm,
        installSessionState: null,
        canLaunchVerified: false,
      }),
      { label: 'PERMISSION REQUIRED', tone: 'caution', action: 'GRANT_PERMISSION' },
    );

    // Native Android, staged APK ready, preflight passes -> READY TO INSTALL
    const readyInput = makePreflightInput({ stagedArtifact: makeStagedArtifact('proj_1') });
    const readyPreflight = evaluateInstallPreflight(readyInput);
    assert.equal(readyPreflight.canInstall, true);
    assert.deepEqual(
      classifyStrategyAReadiness({
        isNative: true,
        installerState: 'READY',
        hasStagedArtifact: true,
        preflight: readyPreflight,
        installSessionState: null,
        canLaunchVerified: false,
      }),
      { label: 'READY TO INSTALL', tone: 'ready', action: 'INSTALL' },
    );

    // Pending / Verifying session states
    assert.deepEqual(
      classifyStrategyAReadiness({
        isNative: true,
        installerState: 'READY',
        hasStagedArtifact: true,
        preflight: readyPreflight,
        installSessionState: 'USER_ACTION_REQUIRED',
        canLaunchVerified: false,
      }),
      { label: 'SESSION PENDING', tone: 'caution', action: 'PENDING' },
    );
    assert.deepEqual(
      classifyStrategyAReadiness({
        isNative: true,
        installerState: 'READY',
        hasStagedArtifact: true,
        preflight: readyPreflight,
        installSessionState: 'VERIFYING',
        canLaunchVerified: false,
      }),
      { label: 'VERIFYING', tone: 'caution', action: 'PENDING' },
    );

    // Verified installed -> VERIFIED · LAUNCH READY
    assert.deepEqual(
      classifyStrategyAReadiness({
        isNative: true,
        installerState: 'READY',
        hasStagedArtifact: true,
        preflight: readyPreflight,
        installSessionState: 'INSTALLED_VERIFIED',
        canLaunchVerified: true,
      }),
      { label: 'VERIFIED · LAUNCH READY', tone: 'ready', action: 'LAUNCH_VERIFIED' },
    );

    // Preflight blocked with staged APK (e.g., SDK incompatible)
    const blockedPreflight = evaluateInstallPreflight(
      makePreflightInput({
        stagedArtifact: makeStagedArtifact('proj_1'),
        minSdk: 99,
      }),
    );
    assert.deepEqual(
      classifyStrategyAReadiness({
        isNative: true,
        installerState: 'READY',
        hasStagedArtifact: true,
        preflight: blockedPreflight,
        installSessionState: null,
        canLaunchVerified: false,
      }),
      { label: 'PREFLIGHT BLOCKED', tone: 'error', action: 'BLOCKED' },
    );
  });

  it('enforces strict exact-match gate on canLaunchVerifiedPackage', () => {
    assert.equal(
      canLaunchVerifiedPackage({
        isNative: true,
        verifiedPackageName: 'com.community.oneroom',
        requestedPackageName: 'com.community.oneroom',
        verificationState: 'INSTALLED_VERIFIED',
      }),
      true,
    );
    assert.equal(
      canLaunchVerifiedPackage({
        isNative: false,
        verifiedPackageName: 'com.community.oneroom',
        requestedPackageName: 'com.community.oneroom',
        verificationState: 'INSTALLED_VERIFIED',
      }),
      false,
    );
    assert.equal(
      canLaunchVerifiedPackage({
        isNative: true,
        verifiedPackageName: 'com.community.oneroom',
        requestedPackageName: 'com.community.oneroom',
        verificationState: 'INSTALLED_UNVERIFIED',
      }),
      false,
    );
    assert.equal(
      canLaunchVerifiedPackage({
        isNative: true,
        verifiedPackageName: 'com.community.oneroom',
        requestedPackageName: 'com.other.app',
        verificationState: 'INSTALLED_VERIFIED',
      }),
      false,
    );
    assert.equal(
      canLaunchVerifiedPackage({
        isNative: true,
        verifiedPackageName: 'invalidpkg',
        requestedPackageName: 'invalidpkg',
        verificationState: 'INSTALLED_VERIFIED',
      }),
      false,
    );
  });

  it('browserProvider.launchInstalledPackage fails closed and nativeBridge allowlists command', async () => {
    assert.ok(ALLOWED_NATIVE_BRIDGE_COMMANDS.includes('PACKAGE_INSTALL_LAUNCH_VERIFIED'));
    const res = await browserProvider.launchInstalledPackage('com.community.oneroom');
    assert.equal(res.ok, false);
    assert.equal(res.evidenceType, 'UNAVAILABLE');
    if (!res.ok) assert.equal(res.error.code, 'BRIDGE_UNAVAILABLE');
  });

  it('verifies ReaPackageInstallerPlugin.kt safety invariants and plugin count stays strictly 6', () => {
    const pluginsDir = join(process.cwd(), 'native', 'android', 'plugins');
    const ktFiles = readdirSync(pluginsDir).filter((f) => f.endsWith('.kt'));
    assert.equal(ktFiles.length, 6);

    const src = readFileSync(join(pluginsDir, 'ReaPackageInstallerPlugin.kt'), 'utf8');
    assert.match(src, /@PluginMethod\s+fun launchInstalledPackage\(/);
    assert.match(src, /getLaunchIntentForPackage\(packageName\)/);
    assert.match(src, /PACKAGE_NOT_FOUND/);
    assert.match(src, /APP_DISABLED/);
    assert.match(src, /NO_LAUNCHER_ACTIVITY/);
    assert.match(src, /does not prove app rendered correctly/i);
    assert.match(src, /put\("launchInstalledPackage"\)/);
    assert.match(src, /put\("pluginVersion", "1\.4\.0"\)/);

    const executable = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.equal(/Runtime\.getRuntime\(\)\.exec/.test(executable), false);
    assert.equal(/pm\s+install/i.test(executable), false);
    assert.equal(/call\.getObject\("extras"\)/.test(executable), false);
    assert.equal(/call\.getString\("component/.test(executable), false);
  });

  it('verifies ActualPreviewScreen fixes Bug C (probe counts), Bug D (permission CTA & refresh), and Bug E (readiness & staging)', () => {
    const screenSrc = readFileSync(
      join(process.cwd(), 'src', 'screens', 'ActualPreviewScreen.tsx'),
      'utf8',
    );
    // Bug C: must not display misleading registeredPlugins.length; delegates to unified PreviewCapabilities
    assert.equal(screenSrc.includes('nativeHandshake.registeredPlugins.length'), false);
    assert.match(screenSrc, /derivePreviewCapabilities\(nativeHandshake, pluginHealth, emulatorSnapshot\)/);
    assert.match(screenSrc, /Verified plugins:/);
    const capSrc = readFileSync(
      join(process.cwd(), 'src', 'core', 'providers', 'previewCapabilities.ts'),
      'utf8',
    );
    assert.match(capSrc, /summarizePluginHealth\(pluginHealth \?\? null\)/);

    // Bug D: always-accessible Grant Install Permission + focus/visibility refresh
    assert.match(screenSrc, /Grant Install Permission/);
    assert.match(screenSrc, /refreshNativeHandshake/);
    assert.match(screenSrc, /addEventListener\('focus'/);
    assert.match(screenSrc, /addEventListener\('visibilitychange'/);

    // Bug E: Strategy A chip bound to classifyStrategyAReadiness + in-place SAF staging
    assert.match(screenSrc, /classifyStrategyAReadiness\(/);
    assert.match(screenSrc, /Stage APK via Android Picker/);
    assert.match(screenSrc, /Launch Verified App/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { InspectorProject } from '../core/models';
import {
  derivePreviewCapabilities,
  getVirtualizationAssessments,
  REA_NATIVE_PLUGIN_IDS,
  type NativeCapabilityHandshake,
  type PluginHealthRegistrySnapshot,
  type ReaNativePluginId,
} from '../core/providers';
import { buildCompatibilityReport } from './previewEngine';

function makeProject(overrides: Partial<InspectorProject> = {}): InspectorProject {
  return {
    id: 'proj_b2_caps',
    name: 'Test APK',
    packageNameHint: 'com.example.test',
    versionName: '1.0.0',
    versionCode: 1,
    minSdkVersion: 24,
    targetSdkVersion: 35,
    appLabel: 'Test APK',
    containerType: 'APK',
    internalSourceCopyPath: null,
    dexCount: 1,
    nativeAbis: ['arm64-v8a'],
    splitCount: 0,
    validationStatus: 'VALID',
    warningsSummary: null,
    projectState: 'READY',
    analysisStatus: 'INDEXED',
    latestExtractionStatus: 'COMPLETED',
    latestExtractionVersion: 1,
    fileMetadata: {
      displayName: 'test.apk',
      byteSize: 1024,
      mimeType: 'application/vnd.android.package-archive',
      sha256Hex: 'a'.repeat(64),
      sourceUriReference: 'memory://test.apk',
      importedAtEpochMs: 1700000000000,
      isReadOnlySource: true,
    },
    workspaceRelativePath: 'projects/proj_b2_caps',
    createdAtEpochMs: 1700000000000,
    lastOpenedAtEpochMs: 1700000000000,
    ...overrides,
  };
}

function makeNativeHandshake(overrides: Partial<NativeCapabilityHandshake> = {}): NativeCapabilityHandshake {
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
      appVersionName: '1.49.0',
      appVersionCode: 59,
      canRequestPackageInstalls: true,
      internalAvailableBytes: 10_000_000_000,
      internalTotalBytes: 64_000_000_000,
    },
    checkedAtEpochMs: Date.now(),
    evidenceType: 'OBSERVED_DEVICE',
    fallbackReason: null,
    ...overrides,
  };
}

function makePluginHealth(
  overrides: Partial<Record<ReaNativePluginId, 'READY' | 'PERMISSION_REQUIRED' | 'UNAVAILABLE'>> = {},
): PluginHealthRegistrySnapshot {
  const plugins = {} as PluginHealthRegistrySnapshot['plugins'];
  for (const id of REA_NATIVE_PLUGIN_IDS) {
    plugins[id] = {
      id,
      state: overrides[id] ?? 'READY',
      checkedAt: new Date().toISOString(),
      checkedAtEpochMs: Date.now(),
      durationMs: 4,
      pluginVersion: '1.3.0',
      contractVersion: 1,
      supportedOperations: [],
    };
  }
  return {
    platform: 'android',
    activeEngine: 'NATIVE_ANDROID_HOST',
    contractVersion: 1,
    checkedAtEpochMs: Date.now(),
    staleAfterMs: 30_000,
    plugins,
  };
}

describe('Live Preview Repair Batch 2 — Unified Capabilities & Virtualization Gate', () => {
  it('always reports browser runtime and blocks install/launch when handshake is absent or browser-only', () => {
    const capsNull = derivePreviewCapabilities(null, null);
    assert.equal(capsNull.hostRuntime, 'browser');
    assert.equal(capsNull.hostStatusBadge, 'BROWSER RUNTIME');
    assert.equal(capsNull.nativeBridgeAvailable, false);
    assert.equal(capsNull.canInstallApk, false);
    assert.equal(capsNull.canLaunchInstalledPackage, false);
    assert.ok(capsNull.limitations.length > 0);

    const capsBrowser = derivePreviewCapabilities(
      makeNativeHandshake({
        activeEngine: 'BROWSER_ONLY',
        platform: 'web',
        nativeHostAvailable: false,
        deviceInfo: null,
        evidenceType: 'UNAVAILABLE',
      }),
      null,
    );
    assert.equal(capsBrowser.hostRuntime, 'browser');
    assert.equal(capsBrowser.canInstallApk, false);
  });

  it('returns android-native with live install/launch flags when handshake and pluginHealth are READY', () => {
    const caps = derivePreviewCapabilities(makeNativeHandshake(), makePluginHealth());
    assert.equal(caps.hostRuntime, 'android-native');
    assert.equal(caps.hostStatusBadge, 'NATIVE ANDROID');
    assert.equal(caps.androidApiLevel, 36);
    assert.equal(caps.verifiedPluginsReady, 10);
    assert.equal(caps.verifiedPluginsTotal, 10);
    assert.equal(caps.canInstallApk, true);
    assert.equal(caps.canInstallSplitSet, true);
    assert.equal(caps.canLaunchInstalledPackage, true);
    assert.equal(caps.pluginVersion, '1.3.0');
  });

  it('blocks install while keeping hostRuntime android-native when unknown-sources permission is denied', () => {
    const hs = makeNativeHandshake();
    hs.deviceInfo!.canRequestPackageInstalls = false;
    const caps = derivePreviewCapabilities(hs, makePluginHealth({ ReaPackageInstaller: 'PERMISSION_REQUIRED' }));
    assert.equal(caps.hostRuntime, 'android-native');
    assert.equal(caps.packageInstallerAvailable, true);
    assert.equal(caps.canInstallApk, false);
    assert.equal(caps.canLaunchInstalledPackage, false);
    assert.ok(caps.limitations.some((l) => /permission/i.test(l)));
  });

  it('resolves contradictory Host Execution Environment label in buildCompatibilityReport', () => {
    const project = makeProject({ minSdkVersion: 23, targetSdkVersion: 35, nativeAbis: ['arm64-v8a'] });

    // Browser mode stays BLOCKING / BROWSER_RUNTIME
    const browserReport = buildCompatibilityReport(project, null, derivePreviewCapabilities(null, null));
    const browserHost = browserReport.checks.find((c) => c.id === 'chk_browser_sandbox');
    assert.equal(browserHost?.status, 'BLOCKING');
    assert.equal(browserHost?.evidenceSource, 'BROWSER_RUNTIME');

    // Native mode reports OBSERVED_DEVICE / PASS and compares live SDK & ABI
    const nativeCaps = derivePreviewCapabilities(makeNativeHandshake(), makePluginHealth());
    const nativeReport = buildCompatibilityReport(project, null, nativeCaps);
    const nativeHost = nativeReport.checks.find((c) => c.id === 'chk_browser_sandbox');
    assert.equal(nativeHost?.status, 'PASS');
    assert.equal(nativeHost?.evidenceSource, 'OBSERVED_DEVICE');
    assert.match(nativeHost?.value ?? '', /vivo V2545/);
    assert.equal(nativeReport.checks.find((c) => c.id === 'chk_sdk')?.status, 'PASS');
    assert.equal(nativeReport.checks.find((c) => c.id === 'chk_abi')?.status, 'PASS');
    assert.equal(nativeReport.recommendedStrategy, 'STRATEGY_A_OS_INSTALL');

    // Incompatible minSdk & ABI become BLOCKING on live device
    const incompatProject = makeProject({ minSdkVersion: 38, nativeAbis: ['x86'] });
    const incompatReport = buildCompatibilityReport(incompatProject, null, nativeCaps);
    assert.equal(incompatReport.checks.find((c) => c.id === 'chk_sdk')?.status, 'BLOCKING');
    assert.equal(incompatReport.checks.find((c) => c.id === 'chk_abi')?.status, 'BLOCKING');
    assert.equal(incompatReport.blockingCount, 2);
  });

  it('keeps all Strategy B virtualization options truthfully blocked with evidence and nextAction', () => {
    const browserOpts = getVirtualizationAssessments(derivePreviewCapabilities(null, null));
    assert.equal(browserOpts.length, 3);
    assert.ok(browserOpts.every((o) => o.status === 'UNSUPPORTED_ON_THIS_HOST'));
    assert.ok(browserOpts.every((o) => o.evidence.length > 10 && o.nextAction.length > 10));

    const nativeOpts = getVirtualizationAssessments(derivePreviewCapabilities(makeNativeHandshake(), makePluginHealth()));
    assert.equal(nativeOpts.find((o) => o.id === 'virtual_app')?.status, 'NOT_EMBEDDED');
    assert.equal(nativeOpts.find((o) => o.id === 'blackbox_sandvxposed')?.status, 'NOT_EMBEDDED');
    assert.equal(nativeOpts.find((o) => o.id === 'avf_pkvm_microdroid')?.status, 'OS_RESTRICTED');
  });

  it('ensures ActualPreviewScreen, PreviewLabScreen, and WorkspaceScreen share derivePreviewCapabilities', () => {
    for (const rel of [
      'src/screens/ActualPreviewScreen.tsx',
      'src/screens/PreviewLabScreen.tsx',
      'src/screens/WorkspaceScreen.tsx',
    ]) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      assert.match(src, /derivePreviewCapabilities\(/, `${rel} must use derivePreviewCapabilities`);
    }
    const ws = fs.readFileSync(path.resolve('src/screens/WorkspaceScreen.tsx'), 'utf8');
    assert.ok(!ws.includes("'Browser Guard'"), 'WorkspaceScreen must not hardcode Browser Guard');
  });
});

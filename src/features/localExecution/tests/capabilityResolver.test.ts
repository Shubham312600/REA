import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPABILITY_IDS,
  type CapabilityDescriptor,
} from '../executionContracts';
import {
  resolveCapabilityMatrix,
  resolveOperationProvider,
  summarizeCapabilityMatrix,
} from '../capabilityResolver';
import {
  computePreflightStorageEstimate,
  formatStorageBytes,
  runExecutionPreflight,
  type PreflightArtifactEntry,
  type PreflightDeviceSnapshot,
} from '../executionPreflight';
import { createStandardAndroidProvider } from '../providers/standardAndroidProvider';
import { createShizukuProvider } from '../providers/shizukuProvider';
import type { LocalExecutionProvider } from '../providers/operationRegistry';

const NOW_ISO = '2026-12-26T05:30:00.000Z';

function makeStdProvider(): LocalExecutionProvider {
  return createStandardAndroidProvider({
    listVisibleApps: async () => [],
    getPackageDetails: async () => ({}),
    getInstallSessionStatus: async () => ({}),
    getResourceSnapshot: async () => ({}),
  });
}

function makeShizukuProvider(backendUid: number, authorized = true): LocalExecutionProvider {
  return createShizukuProvider(
    {
      getStatus: async () => ({
        installed: true,
        binderAlive: true,
        authorized,
        backendUid,
        apiVersion: 13,
        androidSdk: 35,
      }),
      checkCapability: async () => ({ supported: true }),
      invokeRegisteredOperation: async () => ({ ok: true }),
    },
    backendUid === 0 ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
  );
}

function makeArtifact(overrides: Partial<PreflightArtifactEntry> = {}): PreflightArtifactEntry {
  return {
    relativePath: 'base.apk',
    sizeBytes: 20 * 1024 * 1024,
    sha256: 'a'.repeat(64),
    packageName: 'com.example.demo',
    versionCode: 10,
    versionName: '1.0.0',
    minSdkVersion: 26,
    targetSdkVersion: 35,
    abis: ['arm64-v8a'],
    signingCertSha256: 'b'.repeat(64),
    isBaseSplit: true,
    format: 'APK',
    ...overrides,
  };
}

function makeDevice(overrides: Partial<PreflightDeviceSnapshot> = {}): PreflightDeviceSnapshot {
  return {
    androidSdk: 35,
    supportedAbis: ['arm64-v8a', 'armeabi-v7a'],
    freeInternalStorageBytes: 2 * 1024 * 1024 * 1024,
    totalDeviceRamBytes: 8 * 1024 * 1024 * 1024,
    availableDeviceRamBytes: 3 * 1024 * 1024 * 1024,
    lowMemory: false,
    reaHeapUsedBytes: 48 * 1024 * 1024,
    reaHeapMaxBytes: 256 * 1024 * 1024,
    reaProcessMemoryBytes: 110 * 1024 * 1024,
    batteryPercent: 72,
    isCharging: false,
    thermalStatus: 'NONE',
    installerAvailable: true,
    unknownSourcesAllowed: true,
    ...overrides,
  };
}

describe('Local Execution Batch 5: Capability Resolver & Preflight Engine', () => {
  it('always prefers STANDARD provider over Shizuku ADB/Root for least-privilege ops', async () => {
    const res = await resolveOperationProvider('PACKAGE_GET_DETAILS', {
      requestedMode: 'SHIZUKU_ROOT',
      rootModeConfirmed: true,
      androidSdk: 35,
      standardProvider: makeStdProvider(),
      shizukuProvider: makeShizukuProvider(0),
      nowIso: NOW_ISO,
    });
    assert.equal(res.selectedMode, 'STANDARD');
    assert.equal(res.descriptor.provider, 'ANDROID_PUBLIC_API');
    assert.equal(res.descriptor.state, 'AVAILABLE');
    assert.ok(res.notes.length > 0);
  });

  it('never silently escalates STANDARD to Shizuku or ADB to unconfirmed Root UID 0', async () => {
    const stdBlocked = await resolveOperationProvider('PACKAGE_FORCE_STOP_SELECTED', {
      requestedMode: 'STANDARD',
      androidSdk: 35,
      standardProvider: makeStdProvider(),
      shizukuProvider: makeShizukuProvider(2000),
      nowIso: NOW_ISO,
    });
    assert.equal(stdBlocked.selectedProvider, null);
    assert.equal(stdBlocked.descriptor.reasonCode, 'OPERATION_NOT_SUPPORTED_FOR_MODE');

    const rootUnconfirmed = await resolveOperationProvider('PACKAGE_FORCE_STOP_SELECTED', {
      requestedMode: 'SHIZUKU_ADB',
      rootModeConfirmed: false,
      androidSdk: 35,
      standardProvider: makeStdProvider(),
      shizukuProvider: makeShizukuProvider(0),
      nowIso: NOW_ISO,
    });
    assert.equal(rootUnconfirmed.selectedProvider, null);
    assert.equal(rootUnconfirmed.descriptor.reasonCode, 'ROOT_MODE_CONFIRMATION_REQUIRED');
    assert.equal(rootUnconfirmed.descriptor.requiresUserAction, true);

    const clearDisabled = await resolveOperationProvider('PACKAGE_CLEAR_DATA_SELECTED', {
      requestedMode: 'SHIZUKU_ADB',
      highRiskEnabled: false,
      androidSdk: 35,
      shizukuProvider: makeShizukuProvider(2000),
      nowIso: NOW_ISO,
    });
    assert.equal(clearDisabled.selectedProvider, null);
    assert.equal(clearDisabled.descriptor.reasonCode, 'HIGH_RISK_OPERATION_DISABLED');
  });

  it('fails closed on malformed native capability descriptors', async () => {
    const badProvider: LocalExecutionProvider = {
      providerId: 'ANDROID_PUBLIC_API',
      mode: 'STANDARD',
      probeCapability: async () =>
        ({
          id: 'PACKAGE_DETAILS_READ',
          state: 'AVAILABLE',
          command: 'pm list packages',
        }) as unknown as CapabilityDescriptor,
      execute: async () => ({
        ok: false,
        errorCode: 'INTERNAL_ERROR',
        safeMessage: 'nope',
        evidenceType: 'UNAVAILABLE',
        provider: 'ANDROID_PUBLIC_API',
        capability: 'PACKAGE_DETAILS_READ',
        timestampMs: 0,
      }),
    };
    const res = await resolveOperationProvider('PACKAGE_GET_DETAILS', {
      requestedMode: 'STANDARD',
      standardProvider: badProvider,
      nowIso: NOW_ISO,
    });
    assert.equal(res.selectedProvider, null);
    assert.equal(res.descriptor.state, 'ERROR');
    assert.equal(res.descriptor.evidenceType, 'UNAVAILABLE');
  });

  it('resolves full 16-capability matrix honestly offline and with live Shizuku ADB/Root', async () => {
    const offline = await resolveCapabilityMatrix({
      requestedMode: 'SHIZUKU_ADB',
      nowIso: NOW_ISO,
    });
    assert.equal(offline.effectiveMode, 'STANDARD');
    assert.equal(Object.keys(offline.capabilities).length, CAPABILITY_IDS.length);
    const offlineSummary = summarizeCapabilityMatrix(offline);
    assert.equal(offlineSummary.total, 16);
    assert.equal(offlineSummary.available, 0);
    assert.equal(offline.capabilities.SCREEN_CAPTURE.evidenceType, 'UNAVAILABLE');

    const adb = await resolveCapabilityMatrix({
      requestedMode: 'SHIZUKU_ADB',
      androidSdk: 35,
      standardProvider: makeStdProvider(),
      shizukuProvider: makeShizukuProvider(2000),
      packageInstallerAvailable: true,
      unknownSourcesAllowed: false,
      accessibilityEnabled: false,
      mediaProjectionGranted: false,
      nowIso: NOW_ISO,
    });
    assert.equal(adb.effectiveMode, 'SHIZUKU_ADB');
    assert.equal(adb.capabilities.APK_INSTALL_SINGLE.reasonCode, 'UNKNOWN_SOURCES_PERMISSION_REQUIRED');
    assert.equal(adb.capabilities.ACCESSIBILITY_AUTOMATION.reasonCode, 'ACCESSIBILITY_NOT_ENABLED');
    assert.equal(adb.capabilities.SCREEN_CAPTURE.reasonCode, 'MEDIA_PROJECTION_REQUIRED');
    assert.equal(adb.capabilities.PACKAGE_FORCE_STOP.state, 'AVAILABLE');
    assert.equal(adb.capabilities.PACKAGE_CLEAR_DATA.reasonCode, 'HIGH_RISK_OPERATION_DISABLED');

    const rootConfirmed = await resolveCapabilityMatrix({
      requestedMode: 'SHIZUKU_ROOT',
      rootModeConfirmed: true,
      androidSdk: 35,
      standardProvider: makeStdProvider(),
      shizukuProvider: makeShizukuProvider(0),
      nowIso: NOW_ISO,
    });
    assert.equal(rootConfirmed.effectiveMode, 'SHIZUKU_ROOT');
  });

  it('passes clean single APK and coherent split set preflight checks', () => {
    const single = runExecutionPreflight([makeArtifact()], makeDevice(), {}, NOW_ISO);
    assert.equal(single.overallStatus, 'READY');
    assert.equal(single.canProceed, true);
    assert.equal(single.recommendedPolicy.recommendedCaptureFps, 15);
    assert.equal(single.resources.availableDeviceRamBytes, 3 * 1024 * 1024 * 1024);
    assert.equal(single.resources.reaHeapUsedBytes, 48 * 1024 * 1024);

    const splits = runExecutionPreflight(
      [
        makeArtifact({ relativePath: 'base.apk', isBaseSplit: true }),
        makeArtifact({ relativePath: 'split_config.arm64_v8a.apk', isBaseSplit: false, sizeBytes: 5 * 1024 * 1024 }),
      ],
      makeDevice(),
      {},
      NOW_ISO,
    );
    assert.equal(splits.overallStatus, 'READY');
    assert.equal(splits.splitCount, 2);
    assert.ok(formatStorageBytes(splits.storage.requiredBytes).includes('MiB'));
  });

  it('blocks mismatched splits, unsafe paths, hash mismatches, incompatible SDK/ABI, and low storage', () => {
    const mismatch = runExecutionPreflight(
      [
        makeArtifact({ relativePath: 'base.apk', signingCertSha256: 'b'.repeat(64) }),
        makeArtifact({ relativePath: 'split.apk', isBaseSplit: false, signingCertSha256: 'c'.repeat(64) }),
      ],
      makeDevice(),
      {},
      NOW_ISO,
    );
    assert.equal(mismatch.canProceed, false);
    assert.ok(mismatch.checks.some((c) => c.reasonCode === 'SPLIT_APK_MISMATCH'));

    const traversal = runExecutionPreflight(
      [makeArtifact({ relativePath: '../evil.apk' })],
      makeDevice(),
      {},
      NOW_ISO,
    );
    assert.equal(traversal.canProceed, false);

    const badHash = runExecutionPreflight(
      [makeArtifact({ sha256: 'a'.repeat(64), expectedSha256: 'f'.repeat(64) })],
      makeDevice(),
      {},
      NOW_ISO,
    );
    assert.equal(badHash.canProceed, false);
    assert.ok(badHash.checks.some((c) => c.reasonCode === 'INTEGRITY_HASH_MISMATCH'));

    const badAbiSdk = runExecutionPreflight(
      [makeArtifact({ minSdkVersion: 36, abis: ['x86_64'] })],
      makeDevice({ androidSdk: 34, supportedAbis: ['arm64-v8a'] }),
      {},
      NOW_ISO,
    );
    assert.equal(badAbiSdk.canProceed, false);
    assert.equal(badAbiSdk.checks.filter((c) => c.reasonCode === 'UNSUPPORTED_ON_DEVICE').length, 2);

    const lowStorage = runExecutionPreflight(
      [makeArtifact({ sizeBytes: 100 * 1024 * 1024 })],
      makeDevice({ freeInternalStorageBytes: 50 * 1024 * 1024 }),
      {},
      NOW_ISO,
    );
    assert.equal(lowStorage.canProceed, false);
    assert.ok(lowStorage.checks.some((c) => c.reasonCode === 'INSUFFICIENT_STORAGE'));
    assert.ok(computePreflightStorageEstimate([makeArtifact({ sizeBytes: 100 })], 0).deficitBytes > 0);
  });

  it('warns honestly on signer mismatch, memory pressure, thermal throttling, and low battery', () => {
    const report = runExecutionPreflight(
      [makeArtifact({ signingCertSha256: 'b'.repeat(64) })],
      makeDevice({
        lowMemory: true,
        availableDeviceRamBytes: 256 * 1024 * 1024,
        thermalStatus: 'SEVERE',
        batteryPercent: 10,
        isCharging: false,
        installedTarget: {
          packageName: 'com.example.demo',
          versionCode: 9,
          signingCertSha256: 'd'.repeat(64),
        },
      }),
      {},
      NOW_ISO,
    );
    assert.equal(report.overallStatus, 'READY_WITH_WARNINGS');
    assert.equal(report.canProceed, true);
    assert.equal(report.requiresUserAction, true);
    assert.equal(report.recommendedPolicy.recommendedCaptureFps, 4);
    assert.equal(report.recommendedPolicy.pauseNonEssentialWorkers, true);
    assert.ok(report.checks.some((c) => c.reasonCode === 'SIGNER_MISMATCH_WARNING'));
    assert.ok(report.checks.some((c) => c.reasonCode === 'LOW_MEMORY_PRESSURE'));
    assert.ok(report.checks.some((c) => c.reasonCode === 'THERMAL_THROTTLING'));
  });
});

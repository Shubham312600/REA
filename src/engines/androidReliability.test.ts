import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SHIZUKU_LIFECYCLE_LABELS,
  SHIZUKU_LIFECYCLE_STATES,
  buildAuthoritativeCapabilityReport,
  buildInstallConfirmationSummary,
  buildPluginDiagnosticsFromRegistry,
  classifyInstallerOutcome,
  createInitialShizukuLifecycleSnapshot,
  deriveShizukuLifecycleState,
  evaluateLifecycleSafety,
  evaluateWorkspaceImportIntegrity,
  sanitizePluginDiagnosticsReport,
  transitionShizukuLifecycle,
} from '../features/localExecution/androidReliability';
import { resolveCapabilityMatrix } from '../features/localExecution/capabilityResolver';
import { createBrowserUnavailableRegistry } from '../core/providers/pluginHealth';

describe('Batch 8 — Shizuku 6-state lifecycle', () => {
  it('exposes the 6 exact spec lifecycle labels', () => {
    assert.deepEqual([...SHIZUKU_LIFECYCLE_STATES], [
      'not_installed',
      'not_running',
      'permission_required',
      'connected',
      'disconnected',
      'unsupported',
    ]);
    assert.equal(SHIZUKU_LIFECYCLE_LABELS.not_installed, 'not installed');
    assert.equal(SHIZUKU_LIFECYCLE_LABELS.not_running, 'not running');
    assert.equal(SHIZUKU_LIFECYCLE_LABELS.permission_required, 'permission required');
    assert.equal(SHIZUKU_LIFECYCLE_LABELS.connected, 'connected');
    assert.equal(SHIZUKU_LIFECYCLE_LABELS.disconnected, 'disconnected');
    assert.equal(SHIZUKU_LIFECYCLE_LABELS.unsupported, 'unsupported');
  });

  it('handles browser/unsupported, not installed, not running, permission required, connected, and disconnected', () => {
    assert.equal(
      deriveShizukuLifecycleState({ bridgeAvailable: false, status: null }).state,
      'unsupported',
    );
    assert.equal(
      deriveShizukuLifecycleState({
        bridgeAvailable: true,
        status: { installed: false, binderAlive: false, authorized: false, backendUid: null, apiVersion: null, androidSdk: 34 },
      }).state,
      'not_installed',
    );
    const installedOnly = deriveShizukuLifecycleState({
      bridgeAvailable: true,
      status: { installed: true, binderAlive: false, authorized: false, backendUid: null, apiVersion: 13, androidSdk: 34 },
    });
    assert.equal(installedOnly.state, 'not_running');
    assert.equal(installedOnly.authorized, false);
    assert.equal(installedOnly.canInvokePrivileged, false);

    const runningNoAuth = deriveShizukuLifecycleState({
      bridgeAvailable: true,
      status: { installed: true, binderAlive: true, authorized: false, backendUid: 2000, apiVersion: 13, androidSdk: 34 },
    });
    assert.equal(runningNoAuth.state, 'permission_required');
    assert.equal(runningNoAuth.canInvokePrivileged, false);

    const connected = deriveShizukuLifecycleState({
      bridgeAvailable: true,
      status: { installed: true, binderAlive: true, authorized: true, backendUid: 2000, apiVersion: 13, androidSdk: 34 },
    });
    assert.equal(connected.state, 'connected');
    assert.equal(connected.backendIdentity, 'SHIZUKU_ADB');
    assert.equal(connected.canInvokePrivileged, true);

    const disconnected = deriveShizukuLifecycleState({
      bridgeAvailable: true,
      hadPriorConnection: true,
      status: { installed: true, binderAlive: false, authorized: false, backendUid: null, apiVersion: 13, androidSdk: 34 },
    });
    assert.equal(disconnected.state, 'disconnected');
    assert.equal(disconnected.canInvokePrivileged, false);
  });

  it('transitions cleanly across authorize, deny, death, restart, reboot, revocation, reconnect, version mismatch, timeout, and cancel', () => {
    let s = createInitialShizukuLifecycleSnapshot(true, '2026-12-28T00:00:00.000Z');
    s = transitionShizukuLifecycle(s, {
      type: 'INITIAL_CHECK_RESULT',
      bridgeAvailable: true,
      status: { installed: true, binderAlive: true, authorized: false, backendUid: 2000, apiVersion: 13, androidSdk: 35 },
    });
    assert.equal(s.state, 'permission_required');

    s = transitionShizukuLifecycle(s, { type: 'AUTHORIZATION_DENIED' });
    assert.equal(s.state, 'permission_required');
    assert.equal(s.reasonCode, 'SHIZUKU_PERMISSION_DENIED');

    s = transitionShizukuLifecycle(s, { type: 'USER_CANCELLED' });
    assert.equal(s.state, 'permission_required');
    assert.equal(s.reasonCode, 'USER_CANCELLED');

    s = transitionShizukuLifecycle(s, { type: 'AUTHORIZATION_GRANTED', backendUid: 2000, apiVersion: 13, androidSdk: 35 });
    assert.equal(s.state, 'connected');

    s = transitionShizukuLifecycle(s, { type: 'PERMISSION_REVOKED' });
    assert.equal(s.state, 'permission_required');
    assert.equal(s.canInvokePrivileged, false);

    s = transitionShizukuLifecycle(s, { type: 'RECONNECTED', authorized: true, backendUid: 0, apiVersion: 13, androidSdk: 35 });
    assert.equal(s.state, 'connected');
    assert.equal(s.backendIdentity, 'SHIZUKU_ROOT');

    s = transitionShizukuLifecycle(s, { type: 'SERVICE_DIED' });
    assert.equal(s.state, 'disconnected');
    assert.equal(s.authorized, false);

    s = transitionShizukuLifecycle(s, { type: 'SERVICE_RESTARTED', authorized: false, backendUid: 2000 });
    assert.equal(s.state, 'permission_required');

    s = transitionShizukuLifecycle(s, { type: 'DEVICE_REBOOTED' });
    assert.equal(s.state, 'not_running');
    assert.equal(s.reasonCode, 'SHIZUKU_DEVICE_REBOOTED');

    s = transitionShizukuLifecycle(s, { type: 'REQUEST_TIMEOUT' });
    assert.equal(s.state, 'disconnected');
    assert.equal(s.reasonCode, 'OPERATION_TIMED_OUT');

    s = transitionShizukuLifecycle(s, { type: 'VERSION_INCOMPATIBLE', detectedApiVersion: 9 });
    assert.equal(s.state, 'unsupported');
    assert.equal(s.reasonCode, 'SHIZUKU_VERSION_INCOMPATIBLE');
  });
});

describe('Batch 8 — Native plugin diagnostics redaction', () => {
  it('strips sensitive device identifiers while preserving required diagnostic fields', () => {
    const report = sanitizePluginDiagnosticsReport({
      androidApiLevel: 35,
      appVersion: '2.0.49 (151)',
      bridgeConnected: true,
      plugins: [
        {
          pluginId: 'ReaDiagnostics',
          registered: true,
          bridgeConnected: true,
          supportedMethods: ['checkHealth', 'getNativeDiagnosticsSnapshot'],
          permissionState: 'NOT_REQUIRED',
          lastSuccessfulInvocationIso: '2026-12-28T01:00:00.000Z',
          lastError: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abcdef failed',
          pluginVersion: '1.2.0',
          contractVersion: 1,
          metadata: {
            imei: '123456789012345',
            android_id: 'deadbeefcafebabe',
            serialNumber: 'SN-123',
            macAddress: 'AA:BB:CC:DD:EE:FF',
            ssid: 'MyHomeWifi',
            bssid: '11:22:33:44:55:66',
            safeFeatureFlag: true,
          },
        },
      ],
    });

    assert.equal(report.androidApiLevel, 35);
    assert.equal(report.appVersion, '2.0.49 (151)');
    assert.equal(report.strippedSensitiveFieldCount, 6);
    const meta = report.plugins[0].safeMetadata;
    assert.equal('imei' in meta, false);
    assert.equal('android_id' in meta, false);
    assert.equal('serialNumber' in meta, false);
    assert.equal('macAddress' in meta, false);
    assert.equal('ssid' in meta, false);
    assert.equal('bssid' in meta, false);
    assert.equal(meta.safeFeatureFlag, true);
    assert.equal(report.plugins[0].lastError?.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  });

  it('derives honest disconnected diagnostics from browser registry', () => {
    const diag = buildPluginDiagnosticsFromRegistry({
      registry: createBrowserUnavailableRegistry(1_700_000_000_000),
      androidApiLevel: null,
      appVersion: '2.0.49 (151)',
    });
    assert.equal(diag.bridgeConnected, false);
    assert.equal(diag.androidApiLevel, null);
    assert.equal(diag.plugins.length, 10);
    assert.equal(diag.plugins.every((p) => p.registered === false && p.bridgeConnected === false), true);
  });
});

describe('Batch 8 — Authoritative capability report', () => {
  it('never equates library installed with runtime authorized', async () => {
    const matrix = await resolveCapabilityMatrix({
      requestedMode: 'SHIZUKU_ADB',
      rootModeConfirmed: false,
      highRiskEnabled: false,
      androidSdk: 34,
      standardProvider: null,
      shizukuProvider: null,
      packageInstallerAvailable: null,
      unknownSourcesAllowed: null,
      accessibilityEnabled: false,
      mediaProjectionGranted: false,
      selectedTargetPackage: null,
    });
    const shizuku = deriveShizukuLifecycleState({
      bridgeAvailable: true,
      status: { installed: true, binderAlive: true, authorized: false, backendUid: 2000, apiVersion: 13, androidSdk: 34 },
    });
    const pluginDiagnostics = sanitizePluginDiagnosticsReport({
      androidApiLevel: 34,
      appVersion: '2.0.49 (151)',
      bridgeConnected: true,
      plugins: [],
    });

    const report = buildAuthoritativeCapabilityReport({
      matrix,
      shizuku,
      pluginDiagnostics,
      shizukuLibraryInstalled: true,
    });
    assert.equal(report.shizukuLibraryInstalled, true);
    assert.equal(report.shizukuRuntimeAuthorized, false);
    assert.equal(report.modeTier, 'STANDARD_ANDROID');
    const adbEntry = report.capabilities.find((c) => c.id === 'SHIZUKU_AUTH');
    assert.equal(adbEntry?.authorizationState, 'REQUIRED');
    assert.equal(adbEntry?.requiresShizuku, true);
  });
});

describe('Batch 8 — Import integrity, install confirmation, and lifecycle guardrails', () => {
  it('enforces staging cleanup, storage preflight, SAF recovery, and preserves source APK by default', () => {
    const res = evaluateWorkspaceImportIntegrity({
      fileSizeBytes: 300 * 1024 * 1024,
      freeStorageBytes: 200 * 1024 * 1024,
      archiveFormat: 'XAPK',
      splitSetCoherent: false,
      duplicateSha256Match: true,
      interruptedImport: true,
      safPermissionRevoked: true,
      stagingReady: true,
      atomicPromotionSupported: true,
      staleStagingDirs: ['rea_staging/old-1'],
    });
    assert.equal(res.canProceed, false);
    assert.equal(res.largeApkWarning, true);
    assert.equal(res.sourceApkDeleted, false);
    assert.equal(res.requiresStagingCleanup, true);
    assert.deepEqual(res.cleanupCandidates, ['rea_staging/old-1']);
    assert.equal(res.blockingReasons.length >= 3, true);
  });

  it('requires explicit confirmation, forbids silent install, and distinguishes cancel from failure', () => {
    const summary = buildInstallConfirmationSummary({
      packageName: 'com.example.demo',
      versionName: '1.2.3',
      versionCode: 42,
      signingCertSha256: 'abc123',
      installedSigningCertSha256: 'def456',
      requestedPermissions: ['android.permission.INTERNET'],
      sourceFileName: 'demo.apk',
      shizukuModeRequested: true,
      shizukuLifecycleState: 'permission_required',
      shizukuAuthorized: false,
      unknownSourcesAllowed: true,
    });
    assert.equal(summary.installerType, 'ANDROID_PACKAGE_INSTALLER');
    assert.equal(summary.silentInstallAllowed, false);
    assert.equal(summary.requiresExplicitConfirmation, true);
    assert.equal(summary.signerMismatch, true);
    assert.equal(summary.canProceed, false);

    assert.equal(classifyInstallerOutcome({ status: 'ABORTED', reasonCode: 'STATUS_FAILURE_ABORTED' }).outcome, 'CANCELLED');
    assert.equal(classifyInstallerOutcome({ status: 'ERROR', message: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE' }).outcome, 'FAILED');
    assert.equal(classifyInstallerOutcome({ status: 'INSTALLED', reasonCode: 'OK' }).outcome, 'INSTALLED');
  });

  it('guides background execution, throttling, and resumable checkpoints under pressure', () => {
    const decision = evaluateLifecycleSafety({
      largeApkAnalysis: true,
      lowMemoryPressure: true,
      lowStorage: true,
      appInBackground: true,
      activityRecreated: true,
      processDeathRestore: true,
      batterySaverActive: false,
      networkDisconnected: true,
      longRunningTaskActive: true,
    });
    assert.equal(decision.runOnBackgroundWorker, true);
    assert.equal(decision.throttleLevel, 'HIGH');
    assert.equal(decision.resumableCheckpointRecommended, true);
    assert.equal(decision.cancellableRequired, true);
    assert.equal(decision.warnings.length >= 4, true);
  });
});

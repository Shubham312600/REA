import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMULATOR_PROTOCOL_VERSION,
  buildEmulatorWsUrl,
  canTransitionEmulatorState,
  clampNormalizedCoord,
  containsForbiddenEmulatorKey,
  evaluateEmulatorApkCompatibility,
  transitionEmulatorState,
  validateEmulatorHostUrl,
  type EmulatorCapabilities,
  type EmulatorHostProfile,
  type EmulatorSessionRecord,
} from '../features/emulator/emulatorContracts';
import { createEmulatorStoreForTesting } from '../features/emulator/emulatorSessionStore';
import {
  derivePreviewCapabilities,
  getVirtualizationAssessments,
} from '../core/providers/previewCapabilities';
import { buildCompatibilityReport } from './previewEngine';
import type { ApkProject } from '../core/models';

const BASE_CAPS: EmulatorCapabilities = {
  protocolVersion: EMULATOR_PROTOCOL_VERSION,
  backend: 'redroid',
  apiLevel: 34,
  androidRelease: '14',
  supportedAbis: ['x86_64', 'arm64-v8a'],
  hasKvmAcceleration: true,
  hasGpuAcceleration: false,
  supportsSplitApks: true,
  supportsVideoStream: true,
  supportsLogcatStream: true,
  supportsScreenshots: true,
  supportsRecording: true,
  supportsRebuildHook: false,
  maxSessionMinutes: 60,
  availableRamMb: 4096,
  availableDiskMb: 12000,
  gatewayVersion: '1.0.0',
};

const BASE_HOST: EmulatorHostProfile = {
  hostId: 'host_local_1',
  label: 'Local Docker Redroid',
  baseUrl: 'http://127.0.0.1:8787',
  isTls: false,
  capabilities: BASE_CAPS,
  connectedAtEpochMs: 1_700_000_000_000,
};

const BASE_SESSION: EmulatorSessionRecord = {
  sessionId: 'sess_1',
  hostId: BASE_HOST.hostId,
  state: 'BOOTING',
  backend: 'redroid',
  projectId: 'proj_1',
  packageName: 'com.example.demo',
  activeActivity: '.MainActivity',
  activeApkSha256: null,
  previousApkSha256: null,
  previousApkLabel: null,
  orientation: 'portrait',
  widthPx: 1080,
  heightPx: 2400,
  latencyMs: 32,
  fps: 30,
  autoReinstallOnSave: false,
  startedAtEpochMs: 1_700_000_000_000,
  updatedAtEpochMs: 1_700_000_000_000,
  expiresAtEpochMs: 1_700_003_600_000,
  errorCode: null,
  errorMessage: null,
};

function makeProject(overrides: Partial<ApkProject> = {}): ApkProject {
  return {
    id: 'proj_1',
    name: 'Demo App',
    packageNameHint: 'com.example.demo',
    appLabel: 'Demo',
    versionName: '1.0.0',
    versionCode: 1,
    minSdkVersion: 26,
    targetSdkVersion: 34,
    containerType: 'APK',
    splitCount: 1,
    nativeAbis: ['arm64-v8a'],
    fileMetadata: {
      displayName: 'demo.apk',
      sizeBytes: 1024 * 1024,
      mimeType: 'application/vnd.android.package-archive',
      lastModifiedEpochMs: 1_700_000_000_000,
      sha256Hex: 'a'.repeat(64),
    },
    createdAtEpochMs: 1_700_000_000_000,
    updatedAtEpochMs: 1_700_000_000_000,
    latestExtractionVersion: 1,
    ...overrides,
  } as ApkProject;
}

describe('Batch 1 — Emulator Contracts & Unified Capability Integration', () => {
  it('validates emulator gateway URLs and blocks insecure, credentialed, or metadata hosts', () => {
    const https = validateEmulatorHostUrl('https://emulator.example.com:8443/?foo=bar#hash');
    assert.equal(https.ok, true);
    if (https.ok) {
      assert.equal(https.normalizedUrl, 'https://emulator.example.com:8443');
      assert.equal(https.isTls, true);
      assert.equal(https.isLocalOrLan, false);
    }

    const loopback = validateEmulatorHostUrl('http://127.0.0.1:8787/');
    assert.equal(loopback.ok, true);
    if (loopback.ok) {
      assert.equal(loopback.isTls, false);
      assert.equal(loopback.isLocalOrLan, true);
      assert.equal(loopback.normalizedUrl, 'http://127.0.0.1:8787');
    }

    const lanBlocked = validateEmulatorHostUrl('http://192.168.1.42:8787');
    assert.equal(lanBlocked.ok, false);
    if (!lanBlocked.ok) assert.equal(lanBlocked.code, 'INSECURE_SCHEME');

    const lanAllowed = validateEmulatorHostUrl('http://192.168.1.42:8787', { allowPrivateLanHttp: true });
    assert.equal(lanAllowed.ok, true);

    const remoteHttp = validateEmulatorHostUrl('http://emulator.example.com');
    assert.equal(remoteHttp.ok, false);
    if (!remoteHttp.ok) assert.equal(remoteHttp.code, 'INSECURE_SCHEME');

    const creds = validateEmulatorHostUrl('https://user:pass@emulator.example.com');
    assert.equal(creds.ok, false);
    if (!creds.ok) assert.equal(creds.code, 'INVALID_URL');

    const wsScheme = validateEmulatorHostUrl('ws://emulator.example.com');
    assert.equal(wsScheme.ok, false);
    if (!wsScheme.ok) assert.equal(wsScheme.code, 'INSECURE_SCHEME');

    for (const blocked of [
      'http://169.254.169.254/latest/meta-data',
      'https://metadata.google.internal',
      'http://0.0.0.0:8787',
      'http://[::]:8787',
    ]) {
      const res = validateEmulatorHostUrl(blocked, { allowPrivateLanHttp: true });
      assert.equal(res.ok, false, `Expected ${blocked} to be blocked`);
      if (!res.ok) assert.equal(res.code, 'BLOCKED_HOST');
    }
  });

  it('builds WebSocket URLs and clamps normalized viewport coordinates', () => {
    assert.equal(
      buildEmulatorWsUrl('https://emu.example.com/', 'v1/stream'),
      'wss://emu.example.com/v1/stream',
    );
    assert.equal(
      buildEmulatorWsUrl('http://127.0.0.1:8787', '/v1/logcat'),
      'ws://127.0.0.1:8787/v1/logcat',
    );
    assert.equal(clampNormalizedCoord(-0.5), 0);
    assert.equal(clampNormalizedCoord(0.42), 0.42);
    assert.equal(clampNormalizedCoord(1.8), 1);
    assert.equal(clampNormalizedCoord(Number.NaN), 0);
    assert.equal(clampNormalizedCoord(Number.POSITIVE_INFINITY), 0);
  });

  it('rejects forbidden shell, docker, and credential keys recursively', () => {
    assert.equal(containsForbiddenEmulatorKey({ action: 'install', packageName: 'com.a' }), null);
    assert.equal(containsForbiddenEmulatorKey({ cmd: 'adb shell' }), 'cmd');
    assert.equal(
      containsForbiddenEmulatorKey({ nested: [{ ok: true }, { dockerSocket: '/var/run/docker.sock' }] }),
      'dockerSocket',
    );
    assert.equal(
      containsForbiddenEmulatorKey({ signing: { keystoreBase64: 'AAAA' } }),
      'keystoreBase64',
    );
  });

  it('enforces valid emulator session lifecycle transitions', () => {
    assert.equal(canTransitionEmulatorState('DISCONNECTED', 'PAIRING'), true);
    assert.equal(canTransitionEmulatorState('DISCONNECTED', 'RUNNING'), false);
    assert.equal(transitionEmulatorState('BOOTING', 'INSTALLING'), 'INSTALLING');
    assert.equal(transitionEmulatorState('INSTALLING', 'RUNNING'), 'RUNNING');
    assert.equal(transitionEmulatorState('RUNNING', 'RECONNECTING'), 'RECONNECTING');
    assert.equal(transitionEmulatorState('RECONNECTING', 'STOPPING'), 'STOPPING');
    assert.equal(transitionEmulatorState('STOPPING', 'DISCONNECTED'), 'DISCONNECTED');
    assert.throws(
      () => transitionEmulatorState('DISCONNECTED', 'RUNNING'),
      /Invalid emulator session transition/,
    );
  });

  it('evaluates APK compatibility against connected emulator capabilities', () => {
    const ok = evaluateEmulatorApkCompatibility(
      { minSdk: 26, targetSdk: 34, nativeAbis: ['arm64-v8a'], splitCount: 1 },
      BASE_CAPS,
    );
    assert.equal(ok.compatible, true);
    assert.equal(ok.blockers.length, 0);
    assert.equal(ok.abiMatched, true);
    assert.equal(ok.sdkMatched, true);

    const incompatible = evaluateEmulatorApkCompatibility(
      { minSdk: 35, targetSdk: 35, nativeAbis: ['armeabi-v7a'], splitCount: 3 },
      { ...BASE_CAPS, supportedAbis: ['x86_64'], supportsSplitApks: false, backend: 'qemu-kvm', hasKvmAcceleration: false },
    );
    assert.equal(incompatible.compatible, false);
    assert.equal(incompatible.sdkMatched, false);
    assert.equal(incompatible.abiMatched, false);
    assert.equal(incompatible.blockers.length, 3);
    assert.equal(incompatible.warnings.length, 1);
  });

  it('keeps auth tokens strictly in memory, caches snapshots stably, and clears on disconnect', () => {
    const store = createEmulatorStoreForTesting();
    let emissions = 0;
    const unsub = store.subscribe(() => {
      emissions += 1;
    });

    const initialSnap = store.getSnapshot();
    assert.equal(initialSnap.host, null);
    assert.equal(initialSnap.hasAuthToken, false);
    assert.equal(store.getSnapshot(), initialSnap);

    store.setConnectedHost(BASE_HOST, '  ephemeral-secret-token  ');
    const connectedSnap = store.getSnapshot();
    assert.notEqual(connectedSnap, initialSnap);
    assert.equal(connectedSnap.hasAuthToken, true);
    assert.equal(store.getAuthToken(), 'ephemeral-secret-token');
    assert.equal(JSON.stringify(connectedSnap).includes('ephemeral-secret-token'), false);
    assert.equal(store.getSnapshot(), connectedSnap);
    assert.equal(Object.isFrozen(connectedSnap), true);

    store.setSession(BASE_SESSION);
    const updated = store.updateSessionState('RUNNING', { fps: 60 });
    assert.equal(updated?.state, 'RUNNING');
    assert.equal(updated?.fps, 60);
    assert.throws(() => store.updateSessionState('PAIRING'), /Invalid emulator session transition/);

    store.disconnect();
    const afterDisconnect = store.getSnapshot();
    assert.equal(afterDisconnect.host, null);
    assert.equal(afterDisconnect.session, null);
    assert.equal(afterDisconnect.hasAuthToken, false);
    assert.equal(store.getAuthToken(), null);
    assert.equal(emissions, 4);

    unsub();
  });

  it('integrates external-emulator cleanly into capabilities, assessments, and compatibility report', () => {
    const store = createEmulatorStoreForTesting();
    store.setConnectedHost(BASE_HOST, 'tok');
    store.setSession({ ...BASE_SESSION, state: 'RUNNING' });

    const emuCaps = derivePreviewCapabilities(null, null, store.getSnapshot());
    assert.equal(emuCaps.hostRuntime, 'external-emulator');
    assert.equal(emuCaps.hostStatusBadge, 'LIVE EMULATOR');
    assert.equal(emuCaps.canInstallApk, true);
    assert.equal(emuCaps.canInstallSplitSet, true);
    assert.equal(emuCaps.canCaptureScreen, true);
    assert.equal(emuCaps.emulatorBackend, 'redroid');
    assert.equal(emuCaps.emulatorSessionState, 'RUNNING');
    assert.equal(emuCaps.emulatorSupportsLogcat, true);
    assert.equal(emuCaps.emulatorSupportsRecording, true);
    assert.equal(emuCaps.emulatorSupportsRebuildHook, false);
    assert.ok(emuCaps.limitations.some((l) => l.includes('rebuild worker')));

    const browserCaps = derivePreviewCapabilities(null, null, null);
    assert.equal(browserCaps.hostRuntime, 'browser');
    assert.equal(browserCaps.canInstallApk, false);

    const assessments = getVirtualizationAssessments(emuCaps);
    assert.equal(assessments.length, 3);
    assert.ok(assessments[0].evidence.includes('external self-hosted Docker emulator'));

    const report = buildCompatibilityReport(makeProject(), null, emuCaps);
    const hostCheck = report.checks.find((c) => c.id === 'chk_browser_sandbox');
    assert.equal(hostCheck?.status, 'PASS');
    assert.equal(hostCheck?.evidenceSource, 'OBSERVED_DEVICE');
    assert.ok(hostCheck?.detail.includes('redroid'));

    const sdkCheck = report.checks.find((c) => c.id === 'chk_sdk');
    assert.equal(sdkCheck?.label, 'SDK Compatibility (Live Emulator)');
    assert.equal(sdkCheck?.evidenceSource, 'OBSERVED_DEVICE');

    const abiCheck = report.checks.find((c) => c.id === 'chk_abi');
    assert.equal(abiCheck?.label, 'Native ABI Match (Live Emulator)');
    assert.equal(abiCheck?.status, 'PASS');
  });
});

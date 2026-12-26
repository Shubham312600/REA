import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EMULATOR_PROTOCOL_VERSION,
  type EmulatorCapabilities,
  type EmulatorSessionRecord,
} from '../features/emulator/emulatorContracts';
import {
  buildEmulatorRecordingRecord,
  buildEmulatorScreenshotRecord,
  computeSha256Hex,
  createAutoReinstallController,
  createRecordingBoundsGuard,
  dataUrlToBytes,
  installAndLaunchProjectInEmulator,
  runEmulatorInstallPreflight,
} from '../features/emulator/emulatorInstallAndCapture';

const BASE_CAPS: EmulatorCapabilities = {
  protocolVersion: EMULATOR_PROTOCOL_VERSION,
  backend: 'redroid',
  apiLevel: 34,
  androidRelease: '14',
  supportedAbis: ['x86_64', 'arm64-v8a'],
  hasKvmAcceleration: false,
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

const BASE_SESSION: EmulatorSessionRecord = {
  sessionId: 'emu_test_5',
  hostId: 'host_1',
  state: 'RUNNING',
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
  latencyMs: 18,
  fps: 30,
  autoReinstallOnSave: false,
  startedAtEpochMs: 1_000,
  updatedAtEpochMs: 2_000,
  expiresAtEpochMs: 600_000,
  errorCode: null,
  errorMessage: null,
};

describe('Batch 5 — Emulator Auto-Install, Rebuild Hook & Capture', () => {
  it('blocks incompatible APK install during preflight before uploading bytes', async () => {
    const preflight = runEmulatorInstallPreflight(
      { minSdkVersion: 35, targetSdkVersion: 35, nativeAbis: ['armeabi-v7a'], splitCount: 2 },
      { ...BASE_CAPS, supportedAbis: ['x86_64'], supportsSplitApks: false },
    );
    assert.equal(preflight.compatible, false);
    assert.equal(preflight.blockers.length, 3);

    let uploadCalled = false;
    const res = await installAndLaunchProjectInEmulator(
      {
        sessionId: BASE_SESSION.sessionId,
        project: {
          id: 'proj_1',
          name: 'BlockedApp',
          packageNameHint: 'com.example.blocked',
          minSdkVersion: 35,
          targetSdkVersion: 35,
          nativeAbis: ['armeabi-v7a'],
          splitCount: 1,
        },
        capabilities: { ...BASE_CAPS, supportedAbis: ['x86_64'] },
        fileName: 'blocked.apk',
        apkBytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      },
      {
        computeSha256: async () => 'a'.repeat(64),
        uploadAndInstall: async () => {
          uploadCalled = true;
          return { ok: false, code: 'SHOULD_NOT_RUN', message: 'nope' };
        },
        launchPackage: async () => ({ ok: true, data: BASE_SESSION }),
      },
    );
    assert.equal(res.ok, false);
    assert.equal(uploadCalled, false);
    if (!res.ok) {
      assert.equal(res.phase, 'PREFLIGHT');
      assert.equal(res.code, 'COMPAT_BLOCKED');
    }
  });

  it('installs, hashes via SHA-256, launches, and retains previous rollback target on failure', async () => {
    const phases: string[] = [];
    const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    const expectedSha = await computeSha256Hex(apkBytes);

    const okRes = await installAndLaunchProjectInEmulator(
      {
        sessionId: BASE_SESSION.sessionId,
        project: {
          id: 'proj_1',
          name: 'DemoApp',
          packageNameHint: 'com.example.demo',
          minSdkVersion: 24,
          targetSdkVersion: 34,
          nativeAbis: ['arm64-v8a'],
          splitCount: 1,
        },
        capabilities: BASE_CAPS,
        fileName: 'demo.apk',
        apkBytes,
        onPhase: (p) => phases.push(p),
      },
      {
        computeSha256: computeSha256Hex,
        uploadAndInstall: async (_sid, input) => {
          assert.equal(input.expectedSha256Hex, expectedSha);
          return {
            ok: true,
            data: {
              session: { ...BASE_SESSION, activeApkSha256: expectedSha },
              sha256Hex: expectedSha,
              packageName: 'com.example.demo',
            },
          };
        },
        launchPackage: async (_sid, input) => {
          assert.equal(input.packageName, 'com.example.demo');
          return { ok: true, data: { ...BASE_SESSION, activeApkSha256: expectedSha } };
        },
      },
    );
    assert.equal(okRes.ok, true);
    assert.deepEqual(phases, ['PREFLIGHT', 'UPLOADING_INSTALLING', 'LAUNCHING', 'READY']);
    if (okRes.ok) {
      assert.equal(okRes.launched, true);
      assert.equal(okRes.rollbackTarget?.sha256Hex, expectedSha);
    }

    // Subsequent failed install must preserve previous rollbackTarget intact.
    const prevTarget = okRes.ok ? okRes.rollbackTarget : null;
    const failRes = await installAndLaunchProjectInEmulator(
      {
        sessionId: BASE_SESSION.sessionId,
        project: {
          id: 'proj_1',
          name: 'DemoApp',
          packageNameHint: 'com.example.demo',
          minSdkVersion: 24,
          targetSdkVersion: 34,
          nativeAbis: ['arm64-v8a'],
          splitCount: 1,
        },
        capabilities: BASE_CAPS,
        fileName: 'broken.apk',
        apkBytes: new Uint8Array([9, 9, 9]),
        previousTarget: prevTarget,
      },
      {
        computeSha256: computeSha256Hex,
        uploadAndInstall: async () => ({ ok: false, code: 'INSTALL_FAILED', message: 'Signature mismatch' }),
        launchPackage: async () => ({ ok: true, data: BASE_SESSION }),
      },
    );
    assert.equal(failRes.ok, false);
    if (!failRes.ok) {
      assert.equal(failRes.rollbackTarget?.sha256Hex, expectedSha);
      assert.equal(failRes.rollbackTarget?.fileName, 'demo.apk');
    }
  });

  it('refuses Auto-Reinstall on Save without rebuild hook and handles dedup + rollback when enabled', async () => {
    const noHook = createAutoReinstallController({
      supportsRebuildHook: false,
      onTrigger: async () => ({ ok: true, apkLabel: 'should-not-run.apk' }),
    });
    const deny = noHook.setEnabled(true);
    assert.equal(deny.ok, false);
    assert.equal(noHook.getSnapshot().enabled, false);
    noHook.dispose();

    const triggered: string[] = [];
    let rollbackCalls = 0;
    const withHook = createAutoReinstallController({
      supportsRebuildHook: true,
      debounceMs: 5,
      onTrigger: async (rev, reportStage) => {
        triggered.push(rev);
        reportStage('SIGNING');
        reportStage('INSTALLING');
        if (rev === 'rev_2') {
          return { ok: false, message: 'Build failed on rev_2' };
        }
        return { ok: true, apkLabel: `${rev}.apk` };
      },
      onRollback: async () => {
        rollbackCalls += 1;
        return { ok: true };
      },
    });
    assert.equal(withHook.setEnabled(true).ok, true);
    assert.equal(withHook.notifyRevisionSaved('rev_1'), true);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(withHook.getSnapshot().stage, 'READY');
    assert.equal(withHook.getSnapshot().canRollback, true);
    // Duplicate revision must be ignored.
    assert.equal(withHook.notifyRevisionSaved('rev_1'), false);

    assert.equal(withHook.notifyRevisionSaved('rev_2'), true);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(withHook.getSnapshot().stage, 'ROLLBACK_AVAILABLE');
    assert.deepEqual(triggered, ['rev_1', 'rev_2']);

    const rb = await withHook.rollback();
    assert.equal(rb.ok, true);
    assert.equal(rollbackCalls, 1);
    assert.equal(withHook.getSnapshot().stage, 'READY');
    withHook.dispose();
  });

  it('builds SHA-256 PNG screenshot and round-trips data URL bytes accurately', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 42]);
    const sha = await computeSha256Hex(png);
    const built = buildEmulatorScreenshotRecord({
      id: 'shot_1',
      projectId: 'proj_1',
      sessionId: 'emu_1',
      packageName: 'com.example.demo',
      pngBytes: png,
      sha256Hex: sha,
      width: 1080,
      height: 2400,
      capturedAtEpochMs: 1_700_000_000_000,
    });
    assert.equal(built.screenshot.mimeType, 'image/png');
    assert.equal(built.capture.sha256Hex, sha);
    assert.deepEqual(Array.from(dataUrlToBytes(built.screenshot.dataUrl)), Array.from(png));
  });

  it('enforces bounded WebM recording duration and byte-size caps', () => {
    const guard = createRecordingBoundsGuard({
      maxSeconds: 10,
      maxBytes: 1000,
      startedAtMs: 1_000,
    });
    const c1 = guard.tryAppend(600, 3_000);
    assert.equal(c1.canAppend, true);
    assert.equal(c1.shouldAutoStop, false);
    assert.equal(c1.totalBytes, 600);

    const c2 = guard.tryAppend(500, 5_000);
    assert.equal(c2.canAppend, false);
    assert.equal(c2.shouldAutoStop, true);
    assert.equal(c2.reason, 'SIZE_LIMIT');
    assert.equal(c2.totalBytes, 600);

    const tExceeded = guard.check(12_000);
    assert.equal(tExceeded.shouldAutoStop, true);
    assert.equal(tExceeded.reason, 'TIME_LIMIT');

    const rec = buildEmulatorRecordingRecord({
      id: 'rec_1',
      projectId: 'proj_1',
      sessionId: 'emu_1',
      packageName: 'com.example.demo',
      byteSize: 600,
      sha256Hex: 'b'.repeat(64),
      durationMs: 4000,
      width: 720,
      height: 1280,
      capturedAtEpochMs: 1_700_000_000_000,
    });
    assert.equal(rec.record.mimeType, 'video/webm');
    assert.match(rec.fileName, /^emulator-session-.*\.webm$/);
  });

  it('keeps UI components free of browser token storage and mounts install/capture bar', () => {
    const barSrc = readFileSync('src/components/EmulatorInstallCaptureBar.tsx', 'utf8');
    const codeOnly = barSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.equal(/localStorage|sessionStorage/.test(codeOnly), false);
    const panelSrc = readFileSync('src/components/LiveEmulatorPanel.tsx', 'utf8');
    assert.match(panelSrc, /<EmulatorInstallCaptureBar/);
  });
});

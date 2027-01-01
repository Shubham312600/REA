import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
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
  MAX_CAPTURE_DURATION_MS,
  MAX_CAPTURE_FPS,
  MAX_CAPTURE_HEIGHT,
  MAX_CAPTURE_WIDTH,
  MAX_SESSION_CAPTURE_BYTES,
  MAX_SINGLE_SCREENSHOT_BYTES,
  evaluateCaptureRetention,
  isCaptureArtifactPathSafe,
  isValidCaptureSessionId,
  validateCaptureConsentRequest,
} from '../screenCapturePolicy';

interface InjectorModule {
  validateInjectedManifestHygiene: (manifestXml: string) => { valid: boolean; errors: string[] };
  injectAndroidPlugins: (repoRoot: string) => {
    copiedFiles: string[];
    copiedReceivers: string[];
    copiedServices: string[];
    copiedXmlResources: string[];
    registeredClasses: string[];
    screenCaptureEnabled: boolean;
  };
}

const PKG_REL = join('android', 'app', 'src', 'main', 'java', 'com', 'aistudio', 'apkinspector', 'vkmqtr');

function copyRealDir(src: string, dest: string) {
  if (!existsSync(src)) return;
  mkdirSync(dest, { recursive: true });
  for (const file of readdirSync(src)) {
    writeFileSync(join(dest, file), readFileSync(join(src, file), 'utf8'));
  }
}

describe('Local Execution Batch 13: Kotlin ReaScreenCapturePlugin & MediaProjection Service', () => {
  it('enforces explicit consent, strict sessionId allowlist, and API floor', () => {
    assert.equal(isValidCaptureSessionId('sess_01-ABC'), true);
    assert.equal(isValidCaptureSessionId(''), false);
    assert.equal(isValidCaptureSessionId('../escape'), false);
    assert.equal(isValidCaptureSessionId('bad/slash'), false);
    assert.equal(isValidCaptureSessionId('a'.repeat(65)), false);
    assert.equal(isValidCaptureSessionId('-leading-dash'), false);

    const noConsent = validateCaptureConsentRequest({ sessionId: 'sess_1', userConfirmed: false });
    assert.equal(noConsent.allowed, false);
    assert.equal(noConsent.reasonCode, 'MEDIA_PROJECTION_REQUIRED');

    const badId = validateCaptureConsentRequest({ sessionId: '../evil', userConfirmed: true });
    assert.equal(badId.allowed, false);
    assert.equal(badId.reasonCode, 'INVALID_ARGUMENT');

    const oldSdk = validateCaptureConsentRequest({ sessionId: 'sess_1', userConfirmed: true, androidSdk: 19 });
    assert.equal(oldSdk.allowed, false);
    assert.equal(oldSdk.reasonCode, 'UNSUPPORTED_ON_DEVICE');

    const ok = validateCaptureConsentRequest({ sessionId: 'sess_1', userConfirmed: true, androidSdk: 34 });
    assert.equal(ok.allowed, true);
    assert.equal(ok.reasonCode, 'OK');
  });

  it('enforces hard duration, single-frame, and session byte caps', () => {
    assert.equal(
      evaluateCaptureRetention({ elapsedMs: 10_000, sessionCapturedBytes: 1_024, nextFrameBytes: 512 }).shouldStop,
      false,
    );

    const timedOut = evaluateCaptureRetention({ elapsedMs: MAX_CAPTURE_DURATION_MS, sessionCapturedBytes: 0 });
    assert.equal(timedOut.shouldStop, true);
    assert.equal(timedOut.reasonCode, 'OUTPUT_LIMIT_EXCEEDED');

    const fullSession = evaluateCaptureRetention({ elapsedMs: 1000, sessionCapturedBytes: MAX_SESSION_CAPTURE_BYTES });
    assert.equal(fullSession.shouldStop, true);
    assert.equal(fullSession.reasonCode, 'OUTPUT_LIMIT_EXCEEDED');

    const hugeFrame = evaluateCaptureRetention({
      elapsedMs: 1000,
      sessionCapturedBytes: 0,
      nextFrameBytes: MAX_SINGLE_SCREENSHOT_BYTES + 1,
    });
    assert.equal(hugeFrame.shouldStop, false);
    assert.equal(hugeFrame.reasonCode, 'OUTPUT_LIMIT_EXCEEDED');

    const overflowTotal = evaluateCaptureRetention({
      elapsedMs: 1000,
      sessionCapturedBytes: MAX_SESSION_CAPTURE_BYTES - 1024,
      nextFrameBytes: 2048,
    });
    assert.equal(overflowTotal.shouldStop, true);
    assert.equal(overflowTotal.reasonCode, 'OUTPUT_LIMIT_EXCEEDED');

    const invalidTime = evaluateCaptureRetention({ elapsedMs: -5, sessionCapturedBytes: 0 });
    assert.equal(invalidTime.shouldStop, true);
    assert.equal(invalidTime.reasonCode, 'INVALID_ARGUMENT');
  });

  it('confines capture artifacts strictly to app-private rea_captures/<sessionId>/', () => {
    assert.equal(isCaptureArtifactPathSafe('sess_42', 'rea_captures/sess_42/frame_0001.png'), true);
    assert.equal(isCaptureArtifactPathSafe('sess_42', 'rea_captures/other_session/frame_0001.png'), false);
    assert.equal(isCaptureArtifactPathSafe('sess_42', 'rea_captures/sess_42/../evil.png'), false);
    assert.equal(isCaptureArtifactPathSafe('sess_42', '/data/local/tmp/frame_0001.png'), false);
    assert.equal(isCaptureArtifactPathSafe('sess_42', 'rea_captures/sess_42\\frame_0001.png'), false);
    assert.equal(isCaptureArtifactPathSafe('sess_42', 'rea_captures/sess_42/frame_0001.png\0.jpg'), false);
    assert.equal(isCaptureArtifactPathSafe('sess_42', 'rea_captures/sess_42/not_a_frame.txt'), false);
  });

  it('maintains Android 14+ MediaProjection and security invariants across Kotlin sources', () => {
    const pluginKt = readFileSync('native/android/plugins/ReaScreenCapturePlugin.kt', 'utf8');
    const serviceKt = readFileSync('native/android/services/ReaScreenCaptureService.kt', 'utf8');

    // Android 14+ (API 34+) requires registerCallback BEFORE createVirtualDisplay
    const cbIdx = serviceKt.indexOf('projection.registerCallback(');
    const vdIdx = serviceKt.indexOf('projection.createVirtualDisplay(');
    assert.ok(cbIdx > 0 && vdIdx > cbIdx, 'registerCallback must run before createVirtualDisplay');

    // Foreground service type, notification, immutable PendingIntent, non-sticky, cleanup
    assert.match(serviceKt, /FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION/);
    assert.match(serviceKt, /START_NOT_STICKY/);
    assert.match(serviceKt, /STOP_FOREGROUND_REMOVE/);
    assert.match(serviceKt, /PendingIntent\.FLAG_IMMUTABLE/);
    assert.match(serviceKt, /override fun onStop\(\)/);
    assert.match(serviceKt, /override fun onDestroy\(\)/);
    assert.match(serviceKt, /canonicalPath\.startsWith\(/);
    assert.match(pluginKt, /override fun handleOnDestroy\(\)/);
    assert.match(pluginKt, /@PluginMethod\s+fun checkHealth\(/);
    assert.match(pluginKt, /createScreenCaptureIntent\(\)/);

    // Numeric constant parity
    assert.match(serviceKt, new RegExp(`MAX_CAPTURE_DURATION_MS = ${MAX_CAPTURE_DURATION_MS.toLocaleString('en-US').replace(/,/g, '_')}L`));
    assert.match(serviceKt, new RegExp(`MAX_SINGLE_SCREENSHOT_BYTES = 12 \\* 1024 \\* 1024`));
    assert.match(serviceKt, new RegExp(`MAX_SESSION_CAPTURE_BYTES = 50 \\* 1024 \\* 1024`));
    assert.match(serviceKt, new RegExp(`MAX_CAPTURE_FPS = ${MAX_CAPTURE_FPS}`));
    assert.match(serviceKt, new RegExp(`MAX_CAPTURE_WIDTH = ${MAX_CAPTURE_WIDTH}`));
    assert.match(serviceKt, new RegExp(`MAX_CAPTURE_HEIGHT = ${MAX_CAPTURE_HEIGHT}`));

    // Zero shell execution, forbidden permissions, or FLAG_SECURE bypass
    const combinedCode = `${pluginKt}\n${serviceKt}`
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    assert.equal(
      /Runtime\.getRuntime|ProcessBuilder|executeShell|FLAG_SECURE|QUERY_ALL_PACKAGES|READ_LOGS|MANAGE_EXTERNAL_STORAGE|BIND_ACCESSIBILITY_SERVICE/i.test(
        combinedCode,
      ),
      false,
    );
  });

  it('injects all 8 plugins and ReaScreenCaptureService idempotently with hygiene checks', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as InjectorModule;
    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-batch13-capture-'));
    try {
      const repoRoot = process.cwd();
      copyRealDir(join(repoRoot, 'native', 'android', 'plugins'), join(tempRoot, 'native', 'android', 'plugins'));
      copyRealDir(join(repoRoot, 'native', 'android', 'receivers'), join(tempRoot, 'native', 'android', 'receivers'));
      copyRealDir(join(repoRoot, 'native', 'android', 'services'), join(tempRoot, 'native', 'android', 'services'));
      copyRealDir(join(repoRoot, 'native', 'android', 'res', 'xml'), join(tempRoot, 'native', 'android', 'res', 'xml'));

      const pkgDir = join(tempRoot, PKG_REL);
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(
        join(tempRoot, 'android', 'build.gradle'),
        `buildscript {\n    dependencies {\n        classpath 'com.android.tools.build:gradle:9.0.0'\n    }\n}\n`,
      );
      writeFileSync(join(tempRoot, 'android', 'variables.gradle'), `ext {\n    compileSdkVersion = 35\n}\n`);
      writeFileSync(
        join(tempRoot, 'android', 'app', 'build.gradle'),
        `apply plugin: 'com.android.application'\nandroid {\n    compileSdk = rootProject.ext.compileSdkVersion\n    compileOptions {\n        sourceCompatibility JavaVersion.VERSION_21\n        targetCompatibility JavaVersion.VERSION_21\n    }\n}\n`,
      );
      writeFileSync(
        join(pkgDir, 'MainActivity.kt'),
        `package com.aistudio.apkinspector.vkmqtr\n\nimport com.getcapacitor.BridgeActivity\n\nclass MainActivity : BridgeActivity() {}\n`,
      );
      const manifestPath = join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
      writeFileSync(
        manifestPath,
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="REA">\n    </application>\n</manifest>\n`,
      );

      const first = mod.injectAndroidPlugins(tempRoot);
      assert.equal(first.copiedFiles.length, 10);
      assert.equal(first.screenCaptureEnabled, true);
      assert.ok(first.registeredClasses.includes('ReaScreenCapturePlugin'));
      assert.ok(first.copiedServices.includes('ReaScreenCaptureService.kt'));
      assert.equal(existsSync(join(pkgDir, 'services', 'ReaScreenCaptureService.kt')), true);
      assert.equal(existsSync(join(pkgDir, 'plugins', 'ReaScreenCapturePlugin.kt')), true);

      const manifestAfterFirst = readFileSync(manifestPath, 'utf8');
      assert.match(manifestAfterFirst, /android\.permission\.FOREGROUND_SERVICE/);
      assert.match(manifestAfterFirst, /android\.permission\.FOREGROUND_SERVICE_MEDIA_PROJECTION/);
      assert.match(manifestAfterFirst, /android:foregroundServiceType="mediaProjection"/);
      assert.match(manifestAfterFirst, /ReaScreenCaptureService[\s\S]{0,160}android:exported="false"/);
      const hygiene = mod.validateInjectedManifestHygiene(manifestAfterFirst);
      assert.equal(hygiene.valid, true, hygiene.errors.join('; '));

      const mainKt = readFileSync(join(pkgDir, 'MainActivity.kt'), 'utf8');
      assert.match(mainKt, /registerPlugin\(ReaScreenCapturePlugin::class\.java\)/);

      mod.injectAndroidPlugins(tempRoot);
      assert.equal(readFileSync(manifestPath, 'utf8'), manifestAfterFirst);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

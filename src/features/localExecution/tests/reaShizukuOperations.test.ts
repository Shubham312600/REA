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
import { REGISTERED_OPERATION_IDS, OPERATION_REGISTRY } from '../providers/operationRegistry';
import { createShizukuProvider } from '../providers/shizukuProvider';
import { createShizukuNativeBridge, type NativeReaShizukuPlugin } from '../shizukuNativeAdapter';

describe('Local Execution Batch 9: Kotlin Shizuku Safe Operation Registry & Bounded Logcat', () => {
  it('keeps Kotlin ReaShizukuOperationRegistry in strict parity with TypeScript OPERATION_REGISTRY', () => {
    const supportSrc = readFileSync('native/android/services/ReaShizukuSupport.kt', 'utf8');
    const pluginSrc = readFileSync('native/android/plugins/ReaShizukuPlugin.kt', 'utf8');

    assert.match(pluginSrc, /PLUGIN_VERSION = "1\.1\.0"/);
    assert.equal(pluginSrc.includes('ships in the next native batch'), false);

    // All 8 fixed operation IDs exist identically in Kotlin and TS
    for (const opId of REGISTERED_OPERATION_IDS) {
      assert.match(supportSrc, new RegExp(`"${opId}"`), `Missing ${opId} in ReaShizukuSupport.kt`);
      const spec = OPERATION_REGISTRY[opId];
      assert.match(supportSrc, new RegExp(`minMode = "${spec.minMode}"`));
    }

    // All 12 typed @PluginMethod endpoints are declared
    const expectedMethods = [
      'getShizukuStatus',
      'checkShizukuPermission',
      'requestShizukuPermission',
      'getShizukuBackendIdentity',
      'getOperationRegistry',
      'checkShizukuCapability',
      'invokeRegisteredOperation',
      'readBoundedLogcat',
      'cancelActiveOperations',
      'addBinderLifecycleListener',
      'removeBinderLifecycleListener',
      'checkHealth',
    ];
    for (const method of expectedMethods) {
      assert.match(pluginSrc, new RegExp(`@PluginMethod\\s+fun\\s+${method}\\s*\\(call:\\s*PluginCall\\)`));
    }

    // High-risk & root double guards + cancellation cleanup
    assert.match(pluginSrc, /ROOT_MODE_CONFIRMATION_REQUIRED/);
    assert.match(pluginSrc, /HIGH_RISK_OPERATION_DISABLED/);
    assert.match(pluginSrc, /buildStrongConfirmPhrase/);
    assert.match(pluginSrc, /ReaShizukuLogReaderHolder\.clear\(\)/);
    assert.match(pluginSrc, /operationsCancelled\.set\(true\)/);
  });

  it('enforces zero shell execution, redaction rules, and forbidden permission hygiene across Kotlin files', () => {
    const files = [
      'native/android/plugins/ReaShizukuPlugin.kt',
      'native/android/services/ReaShizukuSupport.kt',
    ];
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const codeOnly = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
      assert.equal(/executeShell\s*\(/.test(codeOnly), false, `executeShell found in ${file}`);
      assert.equal(/Runtime\.getRuntime/.test(codeOnly), false, `Runtime.getRuntime found in ${file}`);
      assert.equal(/\bProcessBuilder\b/.test(codeOnly), false, `ProcessBuilder found in ${file}`);
      assert.equal(/\bDexClassLoader\b/.test(codeOnly), false, `DexClassLoader found in ${file}`);
      assert.equal(/QUERY_ALL_PACKAGES|READ_LOGS|MANAGE_EXTERNAL_STORAGE|BIND_ACCESSIBILITY_SERVICE/.test(codeOnly), false, `Forbidden permission found in ${file}`);
    }

    const supportSrc = readFileSync('native/android/services/ReaShizukuSupport.kt', 'utf8');
    // Logcat caps & redaction categories mirror executionRedaction.ts
    assert.match(supportSrc, /MAX_LOGCAT_LINES = 200/);
    assert.match(supportSrc, /MAX_LOGCAT_BYTES = 128 \* 1024/);
    assert.match(supportSrc, /MAX_LOG_LINE_LENGTH = 2048/);
    assert.match(supportSrc, /BEARER_RE/);
    assert.match(supportSrc, /JWT_RE/);
    assert.match(supportSrc, /API_KEY_RE/);
    assert.match(supportSrc, /KV_SECRET_RE/);
    assert.match(supportSrc, /OTP_PHRASE_RE/);
    assert.match(supportSrc, /EMAIL_RE/);
    assert.match(supportSrc, /PAYMENT_CARD_RE/);
    assert.match(supportSrc, /PHONE_RE/);
    assert.match(supportSrc, /ShizukuBinderWrapper/);
    assert.match(supportSrc, /OBSERVED_TARGET_APP/);
  });

  it('bridges native ReaShizukuPlugin into createShizukuProvider and blocks unsafe requests', async () => {
    const calls: Array<{ op: string; flags: Record<string, unknown> }> = [];
    const fakePlugin: NativeReaShizukuPlugin = {
      async getShizukuStatus() {
        return {
          installed: true,
          binderAlive: true,
          authorized: true,
          backendUid: 2000,
          apiVersion: 13,
          androidSdk: 35,
        };
      },
      async checkShizukuCapability({ operationId }) {
        return { supported: operationId !== 'PACKAGE_CLEAR_DATA_SELECTED', reasonCode: 'OK' };
      },
      async invokeRegisteredOperation(options) {
        calls.push({
          op: options.operationId,
          flags: {
            confirmationSatisfied: options.confirmationSatisfied,
            rootModeConfirmed: options.rootModeConfirmed,
          },
        });
        if (options.operationId === 'LOGCAT_READ_BOUNDED') {
          return {
            ok: true,
            reasonCode: 'OK',
            data: [{ message: 'token=supersecretvalue123 email=user@example.com' }],
          };
        }
        return { ok: true, reasonCode: 'OK', data: { dispatched: true } };
      },
    };

    const bridge = createShizukuNativeBridge(fakePlugin, (op) => ({
      confirmationSatisfied: op === 'LOGCAT_READ_BOUNDED' || op === 'PACKAGE_FORCE_STOP_SELECTED',
    }));
    const provider = createShizukuProvider(bridge, 'SHIZUKU_ADB');

    // Unknown op blocked before reaching native plugin
    const unknownRes = await provider.execute({ operationId: 'EXECUTE_SHELL', args: { command: 'id' } });
    assert.equal(unknownRes.ok, false);
    assert.equal(unknownRes.errorCode, 'UNKNOWN_OPERATION_ID');
    assert.equal(calls.length, 0);

    // Clear data disabled by default
    const clearRes = await provider.execute(
      { operationId: 'PACKAGE_CLEAR_DATA_SELECTED', args: { packageName: 'com.example.target' } },
      { confirmationSatisfied: true },
    );
    assert.equal(clearRes.ok, false);
    assert.equal(clearRes.errorCode, 'HIGH_RISK_OPERATION_DISABLED');
    assert.equal(calls.length, 0);

    // Logcat succeeds with confirmation and redacts sensitive fields before returning
    const logRes = await provider.execute(
      { operationId: 'LOGCAT_READ_BOUNDED', args: { packageName: 'com.example.target', maxLines: 25, minLevel: 'I' } },
      { confirmationSatisfied: true },
    );
    assert.equal(logRes.ok, true);
    if (logRes.ok) {
      assert.equal(logRes.evidenceType, 'OBSERVED_TARGET_APP');
      const serialized = JSON.stringify(logRes.data);
      assert.equal(serialized.includes('supersecretvalue123'), false);
      assert.equal(serialized.includes('user@example.com'), false);
      assert.match(serialized, /\[REDACTED\]/);
      assert.match(serialized, /\[REDACTED_EMAIL\]/);
    }
    assert.equal(calls.length, 1);
  });

  it('injects ReaShizukuSupport.kt into services/ alongside the 8 plugins idempotently', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as {
      injectAndroidPlugins: (repoRoot: string) => {
        copiedFiles: string[];
        copiedServices: string[];
        shizukuEnabled: boolean;
      };
    };

    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-batch9-support-'));
    try {
      const copyDir = (rel: string) => {
        const src = join(process.cwd(), rel);
        if (!existsSync(src)) return;
        const dst = join(tempRoot, rel);
        mkdirSync(dst, { recursive: true });
        for (const file of readdirSync(src)) {
          writeFileSync(join(dst, file), readFileSync(join(src, file), 'utf8'));
        }
      };
      copyDir(join('native', 'android', 'plugins'));
      copyDir(join('native', 'android', 'receivers'));
      copyDir(join('native', 'android', 'services'));

      const pkgDir = join(
        tempRoot,
        'android',
        'app',
        'src',
        'main',
        'java',
        'com',
        'aistudio',
        'apkinspector',
        'vkmqtr',
      );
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
        join(pkgDir, 'MainActivity.java'),
        `package com.aistudio.apkinspector.vkmqtr;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n`,
      );
      writeFileSync(
        join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="REA">\n    </application>\n</manifest>\n`,
      );

      const res = mod.injectAndroidPlugins(tempRoot);
      assert.equal(res.copiedFiles.length, 10);
      assert.equal(res.copiedServices.includes('ReaShizukuSupport.kt'), true);
      assert.equal(res.shizukuEnabled, true);
      assert.equal(existsSync(join(pkgDir, 'services', 'ReaShizukuSupport.kt')), true);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

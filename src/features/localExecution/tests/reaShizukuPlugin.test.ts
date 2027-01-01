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

describe('Local Execution Batch 8: Kotlin ReaShizukuPlugin (Lifecycle & UID Identity)', () => {
  it('declares expected Capacitor plugin metadata, 8 typed methods, and strict UID mapping', () => {
    const src = readFileSync('native/android/plugins/ReaShizukuPlugin.kt', 'utf8');
    assert.match(src, /package com\.aistudio\.apkinspector\.vkmqtr\.plugins/);
    assert.match(src, /@CapacitorPlugin\(name = "ReaShizuku"\)/);

    const expectedMethods = [
      'getShizukuStatus',
      'checkShizukuPermission',
      'requestShizukuPermission',
      'getShizukuBackendIdentity',
      'checkShizukuCapability',
      'addBinderLifecycleListener',
      'removeBinderLifecycleListener',
      'checkHealth',
    ];
    for (const method of expectedMethods) {
      assert.match(src, new RegExp(`fun\\s+${method}\\s*\\(call:\\s*PluginCall\\)`), `Missing method ${method}`);
    }

    // Strict UID identity mapping
    assert.match(src, /SHIZUKU_ADB_UID = 2000/);
    assert.match(src, /SHIZUKU_ROOT_UID = 0/);
    assert.match(src, /SHIZUKU_ADB_UID -> "SHIZUKU_ADB"/);
    assert.match(src, /SHIZUKU_ROOT_UID -> "SHIZUKU_ROOT"/);
    assert.match(src, /else -> "UNKNOWN"/);

    // Lifecycle listener registration & cleanup
    assert.match(src, /addBinderReceivedListenerSticky/);
    assert.match(src, /addBinderDeadListener/);
    assert.match(src, /addRequestPermissionResultListener/);
    assert.match(src, /override fun handleOnResume\(\)/);
    assert.match(src, /override fun handleOnDestroy\(\)/);
    assert.match(src, /removeBinderReceivedListener/);
    assert.match(src, /removeBinderDeadListener/);
    assert.match(src, /removeRequestPermissionResultListener/);
  });

  it('contains zero shell execution, process spawning, or forbidden permission references', () => {
    const src = readFileSync('native/android/plugins/ReaShizukuPlugin.kt', 'utf8');
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    assert.equal(/executeShell\s*\(/.test(codeOnly), false);
    assert.equal(/Runtime\.getRuntime/.test(codeOnly), false);
    assert.equal(/ProcessBuilder/.test(codeOnly), false);
    assert.equal(/QUERY_ALL_PACKAGES|READ_LOGS|MANAGE_EXTERNAL_STORAGE/.test(codeOnly), false);
    assert.equal(/rootPassword|magiskPassword|keystoreBase64/.test(codeOnly), false);
    assert.match(codeOnly, /moe\.shizuku\.privileged\.api/);
  });

  it('injects the real 8-plugin directory with Shizuku Maven deps and ShizukuProvider idempotently', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as {
      injectAndroidPlugins: (repoRoot: string) => {
        copiedFiles: string[];
        registeredClasses: string[];
        shizukuEnabled: boolean;
      };
      validateInjectedManifestHygiene: (xml: string) => { valid: boolean; errors: string[] };
    };

    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-batch8-shizuku-'));
    try {
      const realPluginsDir = join(process.cwd(), 'native', 'android', 'plugins');
      const tempPluginsSrc = join(tempRoot, 'native', 'android', 'plugins');
      mkdirSync(tempPluginsSrc, { recursive: true });
      for (const file of readdirSync(realPluginsDir)) {
        writeFileSync(join(tempPluginsSrc, file), readFileSync(join(realPluginsDir, file), 'utf8'));
      }

      const realReceiversDir = join(process.cwd(), 'native', 'android', 'receivers');
      if (existsSync(realReceiversDir)) {
        const tempReceiversSrc = join(tempRoot, 'native', 'android', 'receivers');
        mkdirSync(tempReceiversSrc, { recursive: true });
        for (const file of readdirSync(realReceiversDir)) {
          writeFileSync(join(tempReceiversSrc, file), readFileSync(join(realReceiversDir, file), 'utf8'));
        }
      }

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

      const first = mod.injectAndroidPlugins(tempRoot);
      assert.equal(first.copiedFiles.length, 10);
      assert.equal(first.registeredClasses.includes('ReaShizukuPlugin'), true);
      assert.equal(first.shizukuEnabled, true);

      const manifest = readFileSync(join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
      const gradle = readFileSync(join(tempRoot, 'android', 'app', 'build.gradle'), 'utf8');
      const mainJava = readFileSync(join(pkgDir, 'MainActivity.java'), 'utf8');

      assert.match(gradle, /dev\.rikka\.shizuku:api:/);
      assert.match(gradle, /dev\.rikka\.shizuku:provider:/);
      assert.match(mainJava, /registerPlugin\(ReaShizukuPlugin\.class\);/);
      assert.match(manifest, /rikka\.shizuku\.ShizukuProvider/);
      assert.match(manifest, /moe\.shizuku\.privileged\.api/);
      assert.equal(mod.validateInjectedManifestHygiene(manifest).valid, true);

      // Idempotent second run
      mod.injectAndroidPlugins(tempRoot);
      assert.equal(readFileSync(join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8'), manifest);
      assert.equal(readFileSync(join(tempRoot, 'android', 'app', 'build.gradle'), 'utf8'), gradle);
      assert.equal(readFileSync(join(pkgDir, 'MainActivity.java'), 'utf8'), mainJava);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

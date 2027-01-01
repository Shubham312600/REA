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
  browserProvider,
  getActiveNativeProvider,
  performNativeCapabilityHandshake,
} from '../core/providers';
import {
  ALLOWED_NATIVE_BRIDGE_COMMANDS,
  validateNativeBridgeMessage,
} from '../core/nativeBridge';

describe('Batch 7: Native Android Capacitor Foundation & CI Injection', () => {
  it('browserProvider and runtime handshake fail closed with honest UNAVAILABLE evidence', async () => {
    const active = getActiveNativeProvider();
    assert.equal(active.kind, 'BROWSER_ONLY');

    const hs = await performNativeCapabilityHandshake();
    assert.equal(hs.activeEngine, 'BROWSER_ONLY');
    assert.equal(hs.nativeHostAvailable, false);
    assert.equal(hs.platform, 'web');
    assert.equal(hs.evidenceType, 'UNAVAILABLE');
    assert.equal(hs.deviceInfo, null);
    assert.deepEqual(hs.registeredPlugins, []);
    assert.ok(hs.fallbackReason && hs.fallbackReason.length > 0);

    const calls = [
      browserProvider.pickDocument(),
      browserProvider.listPersistedGrants(),
      browserProvider.releasePersistedGrant('content://demo/1'),
      browserProvider.getWorkspaceStorageStatus(),
      browserProvider.commitWorkspaceInstallSession(['base.apk']),
      browserProvider.verifyInstalledPackage('com.example.demo'),
      browserProvider.listVisibleApps(),
      browserProvider.openAppDetails('com.example.demo'),
      browserProvider.launchApp('com.example.demo'),
      browserProvider.requestUninstall('com.example.demo'),
      browserProvider.getNativeDiagnostics(),
    ];

    for (const promise of calls) {
      const res = await promise;
      assert.equal(res.ok, false);
      assert.equal(res.evidenceType, 'UNAVAILABLE');
      if (!res.ok) assert.equal(res.error.code, 'BRIDGE_UNAVAILABLE');
    }
  });

  it('validates expanded Phase 3/4 nativeBridge commands while blocking shell/injection payloads', () => {
    const opts = {
      trustedOrigins: ['https://localhost'],
      expectedSessionToken: 'sess_b7_test_token',
    };

    for (const cmd of [
      'WORKSPACE_STORAGE_STATUS',
      'PACKAGE_INSTALL_COMMIT_SESSION',
      'PACKAGE_INSTALL_VERIFY',
      'LIST_VISIBLE_APPS',
      'GET_NATIVE_DIAGNOSTICS',
    ]) {
      assert.ok(ALLOWED_NATIVE_BRIDGE_COMMANDS.includes(cmd as never));
      const msg = JSON.stringify({
        protocolVersion: 1,
        requestId: `req_${cmd}`,
        sessionToken: opts.expectedSessionToken,
        origin: 'https://localhost',
        command: cmd,
        payload: {},
      });
      const res = validateNativeBridgeMessage(msg, 'https://localhost', opts);
      assert.equal(res.ok, true, `Expected ${cmd} to be allowed`);
    }

    const shellMsg = JSON.stringify({
      protocolVersion: 1,
      requestId: 'req_bad',
      sessionToken: opts.expectedSessionToken,
      origin: 'https://localhost',
      command: 'EXEC_SHELL',
      payload: { cmd: 'pm install /sdcard/a.apk' },
    });
    const blocked = validateNativeBridgeMessage(shellMsg, 'https://localhost', opts);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.code, 'COMMAND_NOT_ALLOWED');
  });

  it('inject-android-plugins.mjs patches a synthetic Capacitor android/ tree idempotently', async () => {
    const mod = (await import('../../scripts/inject-android-plugins.mjs')) as {
      injectAndroidPlugins: (repoRoot: string) => {
        copiedFiles: string[];
        javaVersion: string;
        destPluginsDir: string;
      };
    };

    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-cap-inject-'));
    try {
      // Copy real native/android/plugins sources into tempRoot
      const realPluginsDir = join(process.cwd(), 'native', 'android', 'plugins');
      const tempPluginsSrc = join(tempRoot, 'native', 'android', 'plugins');
      mkdirSync(tempPluginsSrc, { recursive: true });
      for (const file of readdirSync(realPluginsDir)) {
        writeFileSync(join(tempPluginsSrc, file), readFileSync(join(realPluginsDir, file), 'utf8'));
      }

      // Create minimal Capacitor-like android/ structure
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
        `buildscript {\n    dependencies {\n        classpath 'com.android.tools.build:gradle:8.7.2'\n    }\n}\n`,
      );
      writeFileSync(
        join(tempRoot, 'android', 'app', 'build.gradle'),
        `apply plugin: 'com.android.application'\nandroid {\n    compileOptions {\n        sourceCompatibility JavaVersion.VERSION_21\n        targetCompatibility JavaVersion.VERSION_21\n    }\n}\n`,
      );
      writeFileSync(
        join(pkgDir, 'MainActivity.java'),
        `package com.aistudio.apkinspector.vkmqtr;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n`,
      );
      writeFileSync(
        join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="APK Inspector Studio">\n    </application>\n</manifest>\n`,
      );

      // Run twice to verify idempotency
      const first = mod.injectAndroidPlugins(tempRoot);
      const snapRoot = readFileSync(join(tempRoot, 'android', 'build.gradle'), 'utf8');
      const snapApp = readFileSync(join(tempRoot, 'android', 'app', 'build.gradle'), 'utf8');
      const snapMain = readFileSync(join(pkgDir, 'MainActivity.java'), 'utf8');
      const snapManifest = readFileSync(
        join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
        'utf8',
      );

      mod.injectAndroidPlugins(tempRoot);
      assert.equal(readFileSync(join(tempRoot, 'android', 'build.gradle'), 'utf8'), snapRoot);
      assert.equal(readFileSync(join(tempRoot, 'android', 'app', 'build.gradle'), 'utf8'), snapApp);
      assert.equal(readFileSync(join(pkgDir, 'MainActivity.java'), 'utf8'), snapMain);
      assert.equal(
        readFileSync(join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8'),
        snapManifest,
      );

      assert.equal(first.copiedFiles.length, 10);
      assert.equal(first.javaVersion, '21');
      assert.match(snapRoot, /kotlin-gradle-plugin/);
      assert.match(snapApp, /apply plugin: 'kotlin-android'/);
      assert.match(snapApp, /jvmTarget = '21'/);
      assert.match(snapMain, /registerPlugin\(ReaPackageInstallerPlugin\.class\);/);
      assert.match(snapManifest, /REQUEST_INSTALL_PACKAGES/);
      assert.match(snapManifest, /<queries>/);
      assert.equal(snapManifest.includes('QUERY_ALL_PACKAGES'), false);
      assert.equal(snapManifest.includes('MANAGE_EXTERNAL_STORAGE'), false);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('inject-android-plugins.mjs uses built-in Kotlin and explicit compileSdk on AGP 9+ (Capacitor 9.1.1)', async () => {
    const mod = (await import('../../scripts/inject-android-plugins.mjs')) as {
      injectAndroidPlugins: (repoRoot: string) => {
        copiedFiles: string[];
        javaVersion: string;
        destPluginsDir: string;
      };
    };

    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-cap9-inject-'));
    try {
      const realPluginsDir = join(process.cwd(), 'native', 'android', 'plugins');
      const tempPluginsSrc = join(tempRoot, 'native', 'android', 'plugins');
      mkdirSync(tempPluginsSrc, { recursive: true });
      for (const file of readdirSync(realPluginsDir)) {
        writeFileSync(join(tempPluginsSrc, file), readFileSync(join(realPluginsDir, file), 'utf8'));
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
        `buildscript {\n    dependencies {\n        classpath 'com.android.tools.build:gradle:9.4.1'\n    }\n}\napply from: "variables.gradle"\n`,
      );
      writeFileSync(
        join(tempRoot, 'android', 'variables.gradle'),
        `ext {\n    minSdkVersion = 26\n    compileSdkVersion = 37\n    targetSdkVersion = 37\n}\n`,
      );
      writeFileSync(
        join(tempRoot, 'android', 'app', 'capacitor.build.gradle'),
        `android {\n  compileOptions {\n      sourceCompatibility JavaVersion.VERSION_21\n      targetCompatibility JavaVersion.VERSION_21\n  }\n}\n`,
      );
      writeFileSync(
        join(tempRoot, 'android', 'app', 'build.gradle'),
        `apply plugin: 'com.android.application'\nandroid {\n    namespace = "com.aistudio.apkinspector.vkmqtr"\n    compileSdk = rootProject.ext.compileSdkVersion\n    defaultConfig {\n        applicationId "com.aistudio.apkinspector.vkmqtr"\n    }\n}\napply from: 'capacitor.build.gradle'\n`,
      );
      writeFileSync(
        join(pkgDir, 'MainActivity.java'),
        `package com.aistudio.apkinspector.vkmqtr;\n\nimport android.os.Bundle;\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {\n    @Override\n    protected void onCreate(Bundle savedInstanceState) {\n        super.onCreate(savedInstanceState);\n    }\n}\n`,
      );
      writeFileSync(
        join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="APK Inspector Studio">\n    </application>\n</manifest>\n`,
      );

      const first = mod.injectAndroidPlugins(tempRoot);
      const snapRoot = readFileSync(join(tempRoot, 'android', 'build.gradle'), 'utf8');
      const snapApp = readFileSync(join(tempRoot, 'android', 'app', 'build.gradle'), 'utf8');

      // Re-run to verify idempotency
      mod.injectAndroidPlugins(tempRoot);
      assert.equal(readFileSync(join(tempRoot, 'android', 'build.gradle'), 'utf8'), snapRoot);
      assert.equal(readFileSync(join(tempRoot, 'android', 'app', 'build.gradle'), 'utf8'), snapApp);

      assert.equal(first.copiedFiles.length, 10);
      assert.equal(first.javaVersion, '21');
      assert.equal(snapRoot.includes('kotlin-gradle-plugin'), false);
      assert.equal(snapApp.includes('kotlin-android'), false);
      assert.equal(snapApp.includes('kotlinOptions'), false);
      assert.match(snapApp, /compileSdk\s*=\s*37/);
      assert.match(snapApp, /compilerOptions\s*\{/);
      assert.match(snapApp, /JvmTarget\.JVM_21/);
      // Must not append a duplicate android { } block
      assert.equal((snapApp.match(/\bandroid\s*\{/g) ?? []).length, 1);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('inject-android-plugins.mjs handles ternary/commented compileSdk, missing variables.gradle, and breaking AGP 9 flags', async () => {
    const mod = (await import('../../scripts/inject-android-plugins.mjs')) as {
      detectAgpMajorVersion: (rootGradle?: string, wrapperProps?: string) => number;
      detectCompileSdkVersion: (vars?: string, app?: string, capLib?: string) => string | null;
      hasExplicitNumericCompileSdk: (app?: string) => boolean;
      patchAppBuildGradle: (content: string, javaVersion?: string, opts?: { agpMajor?: number; compileSdkVersion?: string | null }) => string;
      sanitizeGradlePropertiesForAgp9: (content: string) => string;
    };

    assert.equal(mod.detectAgpMajorVersion('plugins { id "com.android.application" version "9.4.1" }'), 9);
    assert.equal(mod.detectAgpMajorVersion('', 'distributionUrl=https\\://services.gradle.org/distributions/gradle-9.8.2-all.zip'), 9);

    // Commented compileSdk must not trick numeric detection
    assert.equal(mod.hasExplicitNumericCompileSdk('// compileSdk = 35\nandroid {\n  namespace = "x"\n}'), false);
    assert.equal(
      mod.detectCompileSdkVersion('', '// compileSdk = 35\nandroid {}', "compileSdk = rootProject.hasProperty('compileSdkVersion') ? rootProject.ext.compileSdkVersion : 37"),
      '37',
    );

    const ternaryAppGradle = `apply plugin: 'com.android.application'\nandroid {\n    namespace = "com.example.app"\n    compileSdk = rootProject.hasProperty('compileSdkVersion') ? rootProject.ext.compileSdkVersion : 36\n}\n`;
    const patchedTernary = mod.patchAppBuildGradle(ternaryAppGradle, '21', { agpMajor: 9, compileSdkVersion: '37' });
    assert.match(patchedTernary, /compileSdk = 37/);
    assert.equal(mod.hasExplicitNumericCompileSdk(patchedTernary), true);

    const missingSdkAppGradle = `apply plugin: 'com.android.application'\nandroid {\n    namespace = "com.example.app"\n}\n`;
    const patchedMissing = mod.patchAppBuildGradle(missingSdkAppGradle, '21', { agpMajor: 9, compileSdkVersion: '37' });
    assert.match(patchedMissing, /compileSdk = 37/);

    const dirtyProps = `org.gradle.jvmargs=-Xmx1536m\nandroid.builtInKotlin=false\nandroid.sdk.defaultTargetSdkToCompileSdkIfUnset=false\nandroid.newDsl=false\nandroid.useAndroidX=true\n`;
    const cleanProps = mod.sanitizeGradlePropertiesForAgp9(dirtyProps);
    assert.equal(cleanProps.includes('android.builtInKotlin=false'), false);
    assert.equal(cleanProps.includes('defaultTargetSdkToCompileSdkIfUnset=false'), false);
    assert.equal(cleanProps.includes('android.newDsl=false'), false);
    assert.match(cleanProps, /android\.useAndroidX=true/);

    // Ensure ReaPackageInstallerPlugin accepts leading-dot activity shorthand (.MainActivity)
    const installerKt = readFileSync(join(process.cwd(), 'native', 'android', 'plugins', 'ReaPackageInstallerPlugin.kt'), 'utf8');
    assert.match(installerKt, /Regex\("\^\\\\\.\?\[A-Za-z\]/);
  });

  it('inject-android-plugins.mjs handles ternary/commented compileSdk, missing variables.gradle, and breaking AGP 9 flags', async () => {
    const mod = (await import('../../scripts/inject-android-plugins.mjs')) as {
      detectAgpMajorVersion: (rootGradle?: string, wrapperProps?: string) => number;
      detectCompileSdkVersion: (vars?: string, app?: string, capLib?: string) => string | null;
      hasExplicitNumericCompileSdk: (app?: string) => boolean;
      patchAppBuildGradle: (content: string, javaVersion?: string, opts?: { agpMajor?: number; compileSdkVersion?: string | null }) => string;
      sanitizeGradlePropertiesForAgp9: (content: string) => string;
    };

    assert.equal(mod.detectAgpMajorVersion('plugins { id "com.android.application" version "9.4.1" }'), 9);
    assert.equal(mod.detectAgpMajorVersion('', 'distributionUrl=https\\://services.gradle.org/distributions/gradle-9.8.2-all.zip'), 9);

    // Commented compileSdk must not trick numeric detection
    assert.equal(mod.hasExplicitNumericCompileSdk('// compileSdk = 35\nandroid {\n  namespace = "x"\n}'), false);
    assert.equal(
      mod.detectCompileSdkVersion('', '// compileSdk = 35\nandroid {}', "compileSdk = rootProject.hasProperty('compileSdkVersion') ? rootProject.ext.compileSdkVersion : 37"),
      '37',
    );

    const ternaryAppGradle = `apply plugin: 'com.android.application'\nandroid {\n    namespace = "com.example.app"\n    compileSdk = rootProject.hasProperty('compileSdkVersion') ? rootProject.ext.compileSdkVersion : 36\n}\n`;
    const patchedTernary = mod.patchAppBuildGradle(ternaryAppGradle, '21', { agpMajor: 9, compileSdkVersion: '37' });
    assert.match(patchedTernary, /compileSdk = 37/);
    assert.equal(mod.hasExplicitNumericCompileSdk(patchedTernary), true);

    const missingSdkAppGradle = `apply plugin: 'com.android.application'\nandroid {\n    namespace = "com.example.app"\n}\n`;
    const patchedMissing = mod.patchAppBuildGradle(missingSdkAppGradle, '21', { agpMajor: 9, compileSdkVersion: '37' });
    assert.match(patchedMissing, /compileSdk = 37/);

    const dirtyProps = `org.gradle.jvmargs=-Xmx1536m\nandroid.builtInKotlin=false\nandroid.sdk.defaultTargetSdkToCompileSdkIfUnset=false\nandroid.newDsl=false\nandroid.useAndroidX=true\n`;
    const cleanProps = mod.sanitizeGradlePropertiesForAgp9(dirtyProps);
    assert.equal(cleanProps.includes('android.builtInKotlin=false'), false);
    assert.equal(cleanProps.includes('defaultTargetSdkToCompileSdkIfUnset=false'), false);
    assert.equal(cleanProps.includes('android.newDsl=false'), false);
    assert.match(cleanProps, /android\.useAndroidX=true/);

    // Ensure ReaPackageInstallerPlugin accepts leading-dot activity shorthand (.MainActivity)
    const installerKt = readFileSync(join(process.cwd(), 'native', 'android', 'plugins', 'ReaPackageInstallerPlugin.kt'), 'utf8');
    assert.match(installerKt, /Regex\("\^\\\\\.\?\[A-Za-z\]/);
  });

  it('enforces strict security hygiene across all Kotlin Capacitor plugin sources', () => {
    const dir = join(process.cwd(), 'native', 'android', 'plugins');
    const files = readdirSync(dir).filter((f) => f.endsWith('.kt'));
    assert.equal(files.length, 10);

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

    for (const file of files) {
      const content = readFileSync(join(dir, file), 'utf8');
      const executable = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
      for (const regex of forbidden) {
        assert.equal(regex.test(executable), false, `Forbidden pattern ${regex} found in ${file}`);
      }
      assert.match(content, /@CapacitorPlugin/);
    }
  });
});

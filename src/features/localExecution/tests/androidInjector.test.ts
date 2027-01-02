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

interface InjectorModule {
  DEFAULT_SHIZUKU_API_VERSION: string;
  resolveShizukuApiVersion: (override?: string) => string;
  patchAppShizukuDependencies: (content: string, options?: { shizukuApiVersion?: string }) => string;
  validateInjectedManifestHygiene: (manifestXml: string) => { valid: boolean; errors: string[] };
  injectAndroidPlugins: (
    repoRoot: string,
    options?: {
      enableShizuku?: boolean;
      enableAccessibility?: boolean;
      enableScreenCapture?: boolean;
      shizukuApiVersion?: string;
    },
  ) => {
    copiedFiles: string[];
    copiedReceivers: string[];
    copiedServices: string[];
    copiedXmlResources: string[];
    copiedValueResources: string[];
    registeredClasses: string[];
    shizukuEnabled: boolean;
    accessibilityEnabled: boolean;
    screenCaptureEnabled: boolean;
    javaVersion: string;
    aapt2Stage: { ok: boolean; code?: string };
  };
  stageAapt2JniLibs: (repoRoot: string, sourceJniDir: string, options?: { abis?: string[] }) => { ok: boolean; code?: string };
}

const PKG_REL = join('android', 'app', 'src', 'main', 'java', 'com', 'aistudio', 'apkinspector', 'vkmqtr');

function createSyntheticAndroidProject(tempRoot: string, options: { mainKt?: boolean; includeLocalExecution?: boolean } = {}) {
  const realPluginsDir = join(process.cwd(), 'native', 'android', 'plugins');
  const tempPluginsSrc = join(tempRoot, 'native', 'android', 'plugins');
  mkdirSync(tempPluginsSrc, { recursive: true });
  for (const file of readdirSync(realPluginsDir)) {
    if (!options.includeLocalExecution && (file === 'ReaShizukuPlugin.kt' || file === 'ReaScreenCapturePlugin.kt')) {
      continue;
    }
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

  const realValuesDir = join(process.cwd(), 'native', 'android', 'res', 'values');
  if (existsSync(realValuesDir)) {
    const tempValuesDir = join(tempRoot, 'native', 'android', 'res', 'values');
    mkdirSync(tempValuesDir, { recursive: true });
    for (const file of readdirSync(realValuesDir)) {
      writeFileSync(join(tempValuesDir, file), readFileSync(join(realValuesDir, file), 'utf8'));
    }
  }

  if (options.includeLocalExecution) {
    writeFileSync(join(tempPluginsSrc, 'ReaShizukuPlugin.kt'), 'class ReaShizukuPlugin {}');
    writeFileSync(join(tempPluginsSrc, 'ReaScreenCapturePlugin.kt'), 'class ReaScreenCapturePlugin {}');

    const svcDir = join(tempRoot, 'native', 'android', 'services');
    mkdirSync(svcDir, { recursive: true });
    writeFileSync(join(svcDir, 'ReaAccessibilityService.kt'), 'class ReaAccessibilityService {}');
    writeFileSync(join(svcDir, 'ReaScreenCaptureService.kt'), 'class ReaScreenCaptureService {}');

    const xmlDir = join(tempRoot, 'native', 'android', 'res', 'xml');
    mkdirSync(xmlDir, { recursive: true });
    writeFileSync(
      join(xmlDir, 'rea_accessibility_service_config.xml'),
      '<accessibility-service xmlns:android="http://schemas.android.com/apk/res/android" />',
    );
  }

  const pkgDir = join(tempRoot, PKG_REL);
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(
    join(tempRoot, 'android', 'build.gradle'),
    `buildscript {\n    dependencies {\n        classpath 'com.android.tools.build:gradle:9.0.0'\n    }\n}\n`,
  );
  writeFileSync(
    join(tempRoot, 'android', 'variables.gradle'),
    `ext {\n    compileSdkVersion = 35\n}\n`,
  );
  writeFileSync(
    join(tempRoot, 'android', 'app', 'build.gradle'),
    `apply plugin: 'com.android.application'\nandroid {\n    compileSdk = rootProject.ext.compileSdkVersion\n    compileOptions {\n        sourceCompatibility JavaVersion.VERSION_21\n        targetCompatibility JavaVersion.VERSION_21\n    }\n}\n`,
  );
  if (options.mainKt) {
    writeFileSync(
      join(pkgDir, 'MainActivity.kt'),
      `package com.aistudio.apkinspector.vkmqtr\n\nimport com.getcapacitor.BridgeActivity\n\nclass MainActivity : BridgeActivity() {}\n`,
    );
  } else {
    writeFileSync(
      join(pkgDir, 'MainActivity.java'),
      `package com.aistudio.apkinspector.vkmqtr;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n`,
    );
  }
  writeFileSync(
    join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
    `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="REA">\n    </application>\n</manifest>\n`,
  );
  return pkgDir;
}

describe('Local Execution Batch 7: Reproducible Android Plugin Injector Upgrade', () => {
  it('stays clean and idempotent with the existing 8 plugins (no unused Shizuku/FGS bloat)', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as InjectorModule;
    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-batch7-base-'));
    try {
      const pkgDir = createSyntheticAndroidProject(tempRoot);
      const first = mod.injectAndroidPlugins(tempRoot);
      assert.equal(first.copiedFiles.length, 8);
      assert.equal(first.registeredClasses.length, 8);
      assert.equal(first.shizukuEnabled, false);
      assert.equal(first.accessibilityEnabled, false);
      assert.equal(first.screenCaptureEnabled, false);

      const snapGradle = readFileSync(join(tempRoot, 'android', 'app', 'build.gradle'), 'utf8');
      const snapManifest = readFileSync(join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
      const snapMain = readFileSync(join(pkgDir, 'MainActivity.java'), 'utf8');
      assert.equal(snapGradle.includes('dev.rikka.shizuku'), false);
      assert.equal(snapManifest.includes('ShizukuProvider'), false);
      assert.equal(snapManifest.includes('ReaAccessibilityService'), false);

      // Re-run must be byte-for-byte identical
      mod.injectAndroidPlugins(tempRoot);
      assert.equal(readFileSync(join(tempRoot, 'android', 'app', 'build.gradle'), 'utf8'), snapGradle);
      assert.equal(readFileSync(join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8'), snapManifest);
      assert.equal(readFileSync(join(pkgDir, 'MainActivity.java'), 'utf8'), snapMain);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('removes stale AAPT2 libraries when the current build has no verified bundle', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as InjectorModule;
    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-aapt2-stale-'));
    const staleDir = join(tempRoot, 'android', 'app', 'src', 'main', 'jniLibs', 'arm64-v8a');
    try {
      createSyntheticAndroidProject(tempRoot);
      mkdirSync(staleDir, { recursive: true });
      const staleLibrary = join(staleDir, 'librea_aapt2.so');
      writeFileSync(staleLibrary, 'stale-library-from-previous-build');

      const result = mod.injectAndroidPlugins(tempRoot);

      assert.equal(result.aapt2Stage.ok, false);
      assert.equal(result.aapt2Stage.code, 'AAPT2_NOT_PACKAGED');
      assert.equal(existsSync(staleLibrary), false);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('fails closed on malformed or string-typed AAPT2 provenance manifests', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as InjectorModule;
    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-aapt2-manifest-'));
    const sourceDir = join(tempRoot, 'dist', 'aapt2-jniLibs');
    try {
      mkdirSync(sourceDir, { recursive: true });
      const manifestPath = join(sourceDir, 'build-manifest.json');

      writeFileSync(manifestPath, '{not-json');
      assert.equal(mod.stageAapt2JniLibs(tempRoot, sourceDir).code, 'AAPT2_MANIFEST_INVALID');

      writeFileSync(
        manifestPath,
        JSON.stringify({
          mode: 'aosp',
          functionalBackendLinked: 'false',
          aapt2Revision: 'pinned-revision',
          libraries: [],
        }),
      );
      assert.equal(mod.stageAapt2JniLibs(tempRoot, sourceDir).code, 'AAPT2_BACKEND_NOT_LINKED');
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('rejects unsupported ABI path input before touching existing staged files', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as InjectorModule;
    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-aapt2-abi-'));
    const stagedDir = join(tempRoot, 'android', 'app', 'src', 'main', 'jniLibs', 'arm64-v8a');
    try {
      mkdirSync(stagedDir, { recursive: true });
      const stagedLibrary = join(stagedDir, 'librea_aapt2.so');
      writeFileSync(stagedLibrary, 'keep-this-file');
      const result = mod.stageAapt2JniLibs(tempRoot, join(tempRoot, 'missing'), {
        abis: ['../../outside'],
      });
      assert.equal(result.ok, false);
      assert.equal(result.code, 'AAPT2_UNSUPPORTED_ABI');
      assert.equal(existsSync(stagedLibrary), true);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('copies optional plugins, services, XML resources, and patches Gradle + Kotlin MainActivity idempotently', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as InjectorModule;
    const tempRoot = mkdtempSync(join(tmpdir(), 'rea-batch7-full-'));
    try {
      const pkgDir = createSyntheticAndroidProject(tempRoot, { mainKt: true, includeLocalExecution: true });
      const first = mod.injectAndroidPlugins(tempRoot);
      assert.equal(first.copiedFiles.length, 10);
      assert.equal(first.registeredClasses.length, 10);
      assert.equal(first.copiedServices.length, 2);
      assert.equal(first.copiedXmlResources.length, 1);
      assert.equal(first.copiedValueResources.length, 1);
      assert.equal(first.shizukuEnabled, true);
      assert.equal(first.accessibilityEnabled, true);
      assert.equal(first.screenCaptureEnabled, true);

      assert.ok(existsSync(join(pkgDir, 'services', 'ReaAccessibilityService.kt')));
      assert.ok(existsSync(join(pkgDir, 'services', 'ReaScreenCaptureService.kt')));
      assert.ok(existsSync(join(tempRoot, 'android', 'app', 'src', 'main', 'res', 'xml', 'rea_accessibility_service_config.xml')));
      const injectedStrings = readFileSync(join(tempRoot, 'android', 'app', 'src', 'main', 'res', 'values', 'rea_strings.xml'), 'utf8');
      assert.match(injectedStrings, /name="rea_accessibility_service_description"/);

      const snapGradle = readFileSync(join(tempRoot, 'android', 'app', 'build.gradle'), 'utf8');
      const snapManifest = readFileSync(join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
      const snapMain = readFileSync(join(pkgDir, 'MainActivity.kt'), 'utf8');

      assert.match(snapGradle, /dev\.rikka\.shizuku:api:13\.1\.5/);
      assert.match(snapGradle, /dev\.rikka\.shizuku:provider:13\.1\.5/);
      assert.match(snapGradle, /androidx\.credentials:credentials:1\.3\.0/);
      assert.match(snapGradle, /com\.google\.android\.libraries\.identity\.googleid:googleid:1\.1\.1/);
      assert.match(snapMain, /registerPlugin\(ReaShizukuPlugin::class\.java\)/);
      assert.match(snapMain, /registerPlugin\(ReaScreenCapturePlugin::class\.java\)/);
      assert.match(snapMain, /registerPlugin\(ReaGoogleAuthPlugin::class\.java\)/);
      assert.match(snapManifest, /moe\.shizuku\.privileged\.api/);
      assert.match(snapManifest, /rikka\.shizuku\.ShizukuProvider/);
      assert.match(snapManifest, /BIND_ACCESSIBILITY_SERVICE/);
      assert.match(snapManifest, /foregroundServiceType="mediaProjection"/);
      assert.equal(snapManifest.includes('QUERY_ALL_PACKAGES'), false);
      assert.equal(snapManifest.includes('READ_LOGS'), false);
      assert.equal(snapManifest.includes('MANAGE_EXTERNAL_STORAGE'), false);
      assert.equal(mod.validateInjectedManifestHygiene(snapManifest).valid, true);

      // Re-run must be byte-for-byte identical
      mod.injectAndroidPlugins(tempRoot);
      assert.equal(readFileSync(join(tempRoot, 'android', 'app', 'build.gradle'), 'utf8'), snapGradle);
      assert.equal(readFileSync(join(tempRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8'), snapManifest);
      assert.equal(readFileSync(join(pkgDir, 'MainActivity.kt'), 'utf8'), snapMain);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('rejects malformed Shizuku version overrides and catches unsafe manifest permissions', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as InjectorModule;
    assert.equal(mod.resolveShizukuApiVersion('13.1.5'), '13.1.5');
    assert.throws(() => mod.resolveShizukuApiVersion('13.1.5"; exec "evil'));
    assert.throws(() => mod.patchAppShizukuDependencies('', { shizukuApiVersion: 'not-semver' }));

    const badPerm = mod.validateInjectedManifestHygiene(
      '<uses-permission android:name="android.permission.QUERY_ALL_PACKAGES" />',
    );
    assert.equal(badPerm.valid, false);
    assert.equal(badPerm.errors.length, 1);

    const badService = mod.validateInjectedManifestHygiene(
      '<service android:name=".services.ReaAccessibilityService" android:exported="true" />',
    );
    assert.equal(badService.valid, false);
    assert.ok(badService.errors.length >= 2);
  });

  it('injects apkinspector://oauth/callback deep-link filter into MainActivity idempotently', async () => {
    const mod = (await import('../../../../scripts/inject-android-plugins.mjs')) as InjectorModule & {
      patchAndroidManifest: (xml: string) => string;
      patchMainActivityJava: (src: string) => string;
    };
    const manifest = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="REA">
        <activity android:name=".MainActivity" android:exported="true" android:launchMode="singleTask">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>`;
    const patchedManifest = mod.patchAndroidManifest(manifest);
    assert.match(patchedManifest, /android:scheme="apkinspector"/);
    assert.match(patchedManifest, /android:host="oauth"/);
    assert.match(patchedManifest, /android:path="\/callback"/);
    assert.equal(mod.patchAndroidManifest(patchedManifest), patchedManifest);

    const javaSrc = `package com.aistudio.apkinspector.vkmqtr;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n`;
    const patchedJava = mod.patchMainActivityJava(javaSrc);
    assert.match(patchedJava, /public void onNewIntent\(android\.content\.Intent intent\)/);
    assert.match(patchedJava, /handleReaOAuthIntent/);
    assert.equal(mod.patchMainActivityJava(patchedJava), patchedJava);
  });
});

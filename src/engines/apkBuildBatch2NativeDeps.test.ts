import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

interface InjectorModule {
  DEFAULT_APKSIG_VERSION: string;
  DEFAULT_SMALI_VERSION: string;
  resolveApksigVersion: (override?: string) => string;
  resolveSmaliVersion: (override?: string) => string;
  patchAppApkBuildDependencies: (
    content: string,
    options?: { apksigVersion?: string; smaliVersion?: string },
  ) => string;
  injectAndroidPlugins: (
    repoRoot: string,
    options?: { enableApkBuildDeps?: boolean; apksigVersion?: string; smaliVersion?: string },
  ) => {
    apkBuildDepsEnabled: boolean;
    apksigVersion: string | null;
    smaliVersion: string | null;
    registeredClasses: string[];
  };
}

async function loadInjector(): Promise<InjectorModule> {
  const url = pathToFileURL(path.resolve('scripts/inject-android-plugins.mjs')).href;
  return (await import(url)) as unknown as InjectorModule;
}

describe('APK Build Batch 2: On-Device Compiler Dependencies & ReaApkBuilderPlugin v2.0.0', () => {
  it('injects Google Maven apksig and com.android.tools.smali dependencies idempotently with safe packaging excludes', async () => {
    const mod = await loadInjector();
    assert.equal(mod.DEFAULT_APKSIG_VERSION, '8.7.3');
    assert.equal(mod.DEFAULT_SMALI_VERSION, '3.0.10');
    assert.equal(mod.resolveApksigVersion('8.8.0'), '8.8.0');
    assert.equal(mod.resolveSmaliVersion('3.0.9'), '3.0.9');
    assert.throws(() => mod.resolveApksigVersion('8.7.3; rm -rf /'));
    assert.throws(() => mod.resolveSmaliVersion('not-semver'));

    const baseGradle = `apply plugin: 'com.android.application'\nandroid {\n    compileSdk = 35\n}\n`;
    const first = mod.patchAppApkBuildDependencies(baseGradle);
    assert.match(first, /com\.android\.tools\.build:apksig:8\.7\.3/);
    assert.match(first, /com\.android\.tools\.smali:smali:3\.0\.10/);
    assert.match(first, /com\.android\.tools\.smali:smali-baksmali:3\.0\.10/);
    assert.match(first, /com\.android\.tools\.smali:smali-dexlib2:3\.0\.10/);
    assert.match(first, /META-INF\/INDEX\.LIST/);
    assert.match(first, /META-INF\/versions\/9\/OSGI-INF\/MANIFEST\.MF/);

    const second = mod.patchAppApkBuildDependencies(first);
    assert.equal(second, first);
  });

  it('wires apksig/smali deps and registers ReaApkBuilderPlugin during full temp-repo injection', async () => {
    const mod = await loadInjector();
    const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'rea-batch2-inj-'));
    try {
      cpSync('native', path.join(tempRoot, 'native'), { recursive: true });
      const appDir = path.join(tempRoot, 'android', 'app');
      const javaDir = path.join(
        appDir,
        'src',
        'main',
        'java',
        'com',
        'aistudio',
        'apkinspector',
        'vkmqtr',
      );
      mkdirSync(javaDir, { recursive: true });

      writeFileSync(
        path.join(tempRoot, 'android', 'build.gradle'),
        `buildscript {\n    dependencies {\n    }\n}\n`,
      );
      writeFileSync(
        path.join(appDir, 'build.gradle'),
        `apply plugin: 'com.android.application'\nandroid {\n    compileSdkVersion 35\n}\n`,
      );
      writeFileSync(
        path.join(javaDir, 'MainActivity.java'),
        `package com.aistudio.apkinspector.vkmqtr;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n`,
      );
      writeFileSync(
        path.join(appDir, 'src', 'main', 'AndroidManifest.xml'),
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n<application>\n<activity android:name=".MainActivity"></activity>\n</application>\n</manifest>\n`,
      );

      const first = mod.injectAndroidPlugins(tempRoot);
      assert.equal(first.apkBuildDepsEnabled, true);
      assert.equal(first.apksigVersion, '8.7.3');
      assert.equal(first.smaliVersion, '3.0.10');
      assert.ok(first.registeredClasses.includes('ReaApkBuilderPlugin'));

      const appGradle1 = readFileSync(path.join(appDir, 'build.gradle'), 'utf8');
      assert.match(appGradle1, /com\.android\.tools\.build:apksig:8\.7\.3/);
      assert.match(appGradle1, /com\.android\.tools\.smali:smali:3\.0\.10/);

      // Second injection pass must be idempotent.
      mod.injectAndroidPlugins(tempRoot);
      const appGradle2 = readFileSync(path.join(appDir, 'build.gradle'), 'utf8');
      assert.equal(appGradle2, appGradle1);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('implements real pure-JVM smali/baksmali/apksig methods with zero shell exec and strict secret hygiene', () => {
    const src = readFileSync('native/android/plugins/ReaApkBuilderPlugin.kt', 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    // Direct compile-time verified Google Maven imports
    assert.match(codeOnly, /import com\.android\.apksig\.ApkSigner/);
    assert.match(codeOnly, /import com\.android\.apksig\.ApkVerifier/);
    assert.match(codeOnly, /import com\.android\.tools\.smali\.smali\.Smali/);
    assert.match(codeOnly, /import com\.android\.tools\.smali\.baksmali\.Baksmali/);
    assert.match(codeOnly, /import com\.android\.tools\.smali\.dexlib2\.DexFileFactory/);

    // Full method surface exposed and registered in checkHealth
    for (const op of [
      'checkToolchain',
      'zipAlignApk',
      'assembleSmali',
      'disassembleDex',
      'compileResources',
      'signApk',
      'verifyApk',
      'checkHealth',
    ]) {
      assert.match(codeOnly, new RegExp(`@PluginMethod\\s+fun ${op}\\(`));
      assert.match(codeOnly, new RegExp(`put\\("${op}"\\)`));
    }

    // Security invariants
    assert.match(codeOnly, /ANDROID_KEYSTORE/);
    assert.match(codeOnly, /USER_KEYSTORE_FILE/);
    assert.match(codeOnly, /Arrays\.fill\(storePassChars,\s*'\\u0000'\)/);
    assert.match(codeOnly, /Arrays\.fill\(keyPassChars,\s*'\\u0000'\)/);
    assert.match(codeOnly, /ApkVerifier\.Builder\(tmpOut\)\.build\(\)\.verify\(\)/);
    assert.match(codeOnly, /ReaAapt2Bridge\.runSelfTest\(context\)/);
    const bridgeCode = readFileSync('native/android/aapt2/kotlin/ReaAapt2Bridge.kt', 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    assert.match(bridgeCode, /AAPT2_NOT_PACKAGED/);
    assert.equal(/ProcessBuilder|Runtime\.getRuntime\(\)\.exec/.test(bridgeCode), false);
    assert.match(codeOnly, /put\("originalPrivateKeyRecoverable", false\)/);
    assert.match(codeOnly, /put\("rootRequired", false\)/);
    assert.equal(
      /ProcessBuilder|Runtime\.getRuntime\(\)\.exec|QUERY_ALL_PACKAGES|READ_LOGS|MANAGE_EXTERNAL_STORAGE/.test(
        codeOnly,
      ),
      false,
    );
  });

  it('reports truthful dexAndSignReady vs localCompilerReady in ReaCapabilitiesPlugin.kt', () => {
    const src = readFileSync('native/android/plugins/ReaCapabilitiesPlugin.kt', 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.match(codeOnly, /put\("dexAndSignReady", dexAndSignReady\)/);
    assert.match(codeOnly, /put\("localCompilerReady", localCompilerReady\)/);
    assert.match(codeOnly, /dexAndSignReady && aapt2Verified/);
    assert.match(codeOnly, /put\("pluginVersion", "1\.4\.0"\)/);
  });
});

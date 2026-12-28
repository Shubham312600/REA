import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkDatabaseReadiness } from '../db/migrations.ts';

interface ConfigureReleaseMod {
  buildSigningGradleBlock: (storeType: string) => string;
}

interface InjectorMod {
  MAX_STABLE_TARGET_SDK: number;
  patchVariablesGradle: (content: string, maxTargetSdk?: number) => string;
  patchAppBuildGradle: (
    content: string,
    javaVersion?: string,
    options?: { agpMajor?: number; compileSdkVersion?: string | null; targetSdkVersion?: string | null },
  ) => string;
}

describe('Android invalid-package & Render deploy SSL fixes (v2.0.52)', () => {
  it('configures release signing with V1/V2/V3 schemes and disables unguarded R8 minification', async () => {
    const mod = (await import('../../scripts/configure-android-release.mjs')) as ConfigureReleaseMod;
    const block = mod.buildSigningGradleBlock('pkcs12');
    assert.match(block, /enableV1Signing\s*=\s*true/);
    assert.match(block, /enableV2Signing\s*=\s*true/);
    assert.match(block, /enableV3Signing\s*=\s*true/);
    assert.match(block, /minifyEnabled\s+false/);
    assert.match(block, /shrinkResources\s+false/);
  });

  it('caps preview targetSdkVersion at stable API 36 while preserving compileSdk = 37 and disabling default minifyEnabled true', async () => {
    const mod = (await import('../../scripts/inject-android-plugins.mjs')) as InjectorMod;
    assert.equal(mod.MAX_STABLE_TARGET_SDK, 36);

    const vars = `ext {\n    minSdkVersion = 26\n    compileSdkVersion = 37\n    targetSdkVersion = 37\n}\n`;
    const patchedVars = mod.patchVariablesGradle(vars);
    assert.match(patchedVars, /compileSdkVersion = 37/);
    assert.match(patchedVars, /targetSdkVersion = 36/);
    assert.equal(mod.patchVariablesGradle(patchedVars), patchedVars);

    const appGradle = `apply plugin: 'com.android.application'
android {
    namespace = "com.aistudio.apkinspector.vkmqtr"
    compileSdk = rootProject.ext.compileSdkVersion
    defaultConfig {
        applicationId "com.aistudio.apkinspector.vkmqtr"
        minSdkVersion rootProject.ext.minSdkVersion
    }
    buildTypes {
        release {
            minifyEnabled true
            proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'
        }
    }
}
`;
    const patchedApp = mod.patchAppBuildGradle(appGradle, '21', {
      agpMajor: 9,
      compileSdkVersion: '37',
      targetSdkVersion: '36',
    });
    assert.match(patchedApp, /compileSdk = 37/);
    assert.match(patchedApp, /targetSdk = 36/);
    assert.match(patchedApp, /minifyEnabled false/);
    assert.equal((patchedApp.match(/\bandroid\s*\{/g) ?? []).length, 1);
    assert.equal(
      mod.patchAppBuildGradle(patchedApp, '21', {
        agpMajor: 9,
        compileSdkVersion: '37',
        targetSdkVersion: '36',
      }),
      patchedApp,
    );
  });

  it('respects SQL_SSL dynamically in src/db/index.ts and drizzle.config.ts without DATABASE_URL', () => {
    const dbIndexSrc = fs.readFileSync('src/db/index.ts', 'utf8');
    const drizzleSrc = fs.readFileSync('src/db/drizzle.config.ts', 'utf8');

    assert.equal(/ssl:\s*false/.test(dbIndexSrc), false);
    assert.equal(/ssl:\s*false/.test(drizzleSrc), false);
    assert.match(dbIndexSrc, /process\.env\['SQL_SSL'\]\s*===\s*'true'\s*\?\s*\{\s*rejectUnauthorized:\s*true\s*\}\s*:\s*false/);
    assert.match(drizzleSrc, /process\.env\.SQL_SSL\s*===\s*'true'\s*\?\s*\{\s*rejectUnauthorized:\s*true\s*\}\s*:\s*false/);
    assert.equal(dbIndexSrc.includes('DATABASE_URL'), false);
    assert.equal(/SELECT\s+1/i.test(dbIndexSrc), false);
  });

  it('surfaces only safe PostgreSQL error codes without leaking secrets in readiness checks', async () => {
    const result = await checkDatabaseReadiness(
      {
        NODE_ENV: 'production',
        SQL_HOST: 'secret-host.internal',
        SQL_USER: 'rea_user',
        SQL_PASSWORD: 'ultra-secret-password',
        SQL_DB_NAME: 'rea_prod',
      },
      async () => {
        const err = Object.assign(
          new Error('connection failed for ultra-secret-password at secret-host.internal'),
          { code: 'ECONNREFUSED' },
        );
        throw err;
      },
    );
    assert.equal(result.ok, false);
    assert.match(result.message, /code=ECONNREFUSED/);
    assert.equal(result.message.includes('ultra-secret-password'), false);
    assert.equal(result.message.includes('secret-host.internal'), false);
  });

  it('verifies zipalign, aapt2 badging, targetSdk <= 36, v2/v3 signing, and strips dist/assets/aistudio in Android CI workflows', () => {
    for (const wfPath of [
      '.github/workflows/android-apk.yml',
      '.github/workflows/android-candidate.yml',
    ]) {
      const wf = fs.readFileSync(wfPath, 'utf8');
      assert.match(wf, /rm -rf dist\/assets\/aistudio/, `${wfPath} must strip chat attachments from dist before cap sync`);
      assert.match(wf, /"\$ZIPALIGN" -c 4/, `${wfPath} must verify APK alignment with zipalign`);
      assert.match(wf, /"\$AAPT2" dump badging/, `${wfPath} must inspect APK badging with aapt2`);
      assert.match(wf, /"\$TARGET_SDK" -gt 36/, `${wfPath} must reject preview targetSdkVersion > 36`);
      assert.match(wf, /Verified using v\[23\] scheme/, `${wfPath} must verify v2/v3 APK Signature Scheme`);
    }
  });
});

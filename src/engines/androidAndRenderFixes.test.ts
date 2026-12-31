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

describe('Android invalid-package & Render deploy SSL fixes (v2.1.1)', () => {
  it('configures release signing with V1/V2/V3 schemes and disables unguarded R8 minification', async () => {
    const mod = (await import('../../scripts/configure-android-release.mjs')) as ConfigureReleaseMod;
    const block = mod.buildSigningGradleBlock('pkcs12');
    assert.match(block, /enableV1Signing\s*=\s*true/);
    assert.match(block, /enableV2Signing\s*=\s*true/);
    assert.match(block, /enableV3Signing\s*=\s*true/);
    assert.match(block, /debuggable\s+false/);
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

  it('supports strict TLS by default and internal Render self-signed TLS without DATABASE_URL', async () => {
    const { resolvePgSslConfig } = await import('../db/index.ts');
    const dbIndexSrc = fs.readFileSync('src/db/index.ts', 'utf8');
    const drizzleSrc = fs.readFileSync('src/db/drizzle.config.ts', 'utf8');
    const renderYaml = fs.readFileSync('render.yaml', 'utf8');

    assert.equal(/ssl:\s*false/.test(dbIndexSrc), false);
    assert.equal(/ssl:\s*false/.test(drizzleSrc), false);
    assert.deepEqual(resolvePgSslConfig({ SQL_SSL: 'true' }), { rejectUnauthorized: true });
    assert.deepEqual(
      resolvePgSslConfig({ SQL_SSL: 'true', SQL_SSL_REJECT_UNAUTHORIZED: 'false' }),
      { rejectUnauthorized: false },
    );
    assert.deepEqual(resolvePgSslConfig({ SQL_SSL: 'require' }), { rejectUnauthorized: false });
    assert.equal(resolvePgSslConfig({ SQL_SSL: 'false' }), false);
    assert.equal(resolvePgSslConfig({}), false);

    assert.equal(dbIndexSrc.includes('DATABASE_URL'), false);
    assert.equal(drizzleSrc.includes('DATABASE_URL'), false);
    assert.equal(renderYaml.includes('DATABASE_URL'), false);
    assert.equal(/SELECT\s+1/i.test(dbIndexSrc), false);

    assert.match(renderYaml, /databases:/);
    assert.match(renderYaml, /name:\s*apk-inspector-rea-db/);
    assert.match(renderYaml, /fromDatabase:/);
    assert.match(renderYaml, /key:\s*REA_AUTO_MIGRATE[\s\S]*value:\s*"true"/);
    assert.match(renderYaml, /key:\s*SQL_SSL_REJECT_UNAUTHORIZED[\s\S]*value:\s*"false"/);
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
      assert.match(wf, /"\$ZIPALIGN" -c -P 16 4/, `${wfPath} must check 16 KiB native alignment when zipalign supports -P`);
      assert.match(wf, /unzip -t "\$APK"/, `${wfPath} must verify ZIP CRC archive integrity`);
      assert.match(wf, /resources\.arsc.*ZIP_STORED|info\.compress_type != zipfile\.ZIP_STORED/, `${wfPath} must verify resources.arsc is stored uncompressed`);
      assert.match(wf, /"\$AAPT2" dump badging/, `${wfPath} must inspect APK badging with aapt2`);
      assert.match(wf, /\(sdkVersion\|minSdkVersion\):'/, `${wfPath} must parse both sdkVersion and minSdkVersion from aapt2 dump badging`);
      assert.match(wf, /android:minSdkVersion\\\(/, `${wfPath} must fall back to xmltree for minSdkVersion`);
      assert.match(wf, /android:testOnly/, `${wfPath} must reject android:testOnly=true`);
      assert.match(wf, /android:debuggable/, `${wfPath} must reject android:debuggable=true`);
      assert.match(wf, /"\$TARGET_SDK" -lt 26 \|\| "\$TARGET_SDK" -gt 36/, `${wfPath} must reject preview targetSdkVersion > 36`);
      assert.match(wf, /--min-sdk-version "\$MIN_SDK"/, `${wfPath} must run apksigner across declared minSdkVersion`);
      assert.match(wf, /Verified using v\[23\] scheme/, `${wfPath} must verify v2/v3 APK Signature Scheme`);
      assert.match(wf, /VITE_AI_API_BASE_URL:\s*\$\{\{\s*vars\.VITE_AI_API_BASE_URL\s*\|\|\s*'https:\/\/apk-inspector-rea-backend-sri3\.onrender\.com'/, `${wfPath} must pass VITE_AI_API_BASE_URL with Render fallback`);
      assert.match(wf, /test -s dist\/index\.html && test -s dist\/icon\.png && test -d dist\/fonts/, `${wfPath} must verify core web assets remain intact`);
      assert.match(wf, /grep -Fq "\$\{VITE_AI_API_BASE_URL\}" dist\/assets\/\*\.js/, `${wfPath} must confirm built bundle embeds backend URL`);
    }
  });

  it('defaults standalone Capacitor Android origins to the live HTTPS backend without overriding web origins', async () => {
    const client = await import('../features/ai/reaAgentClient.ts');
    assert.equal(client.DEFAULT_ANDROID_BACKEND_URL, 'https://apk-inspector-rea-backend-sri3.onrender.com');
    assert.equal(client.normalizeAiApiBaseUrl(client.DEFAULT_ANDROID_BACKEND_URL), client.DEFAULT_ANDROID_BACKEND_URL);
    assert.equal(client.isCapacitorNativeOrigin('https://localhost', false), true);
    assert.equal(client.isCapacitorNativeOrigin('capacitor://localhost', false), true);
    assert.equal(client.isCapacitorNativeOrigin('http://localhost', false), true);
    assert.equal(client.isCapacitorNativeOrigin('http://localhost', true), false);
    assert.equal(client.isCapacitorNativeOrigin('https://apk-inspector-rea-backend-sri3.onrender.com', false), false);
    assert.equal(client.isCapacitorNativeOrigin('https://ais-dev-example.run.app', false), false);

    const controlRoomSrc = fs.readFileSync('src/components/ai/MultiAgentControlRoom.tsx', 'utf8');
    assert.match(controlRoomSrc, /backendConfigVersion/);
    assert.match(controlRoomSrc, /onOpenServerConfig/);
    assert.match(controlRoomSrc, /isCapacitorAndroidOrigin/);
    assert.equal(/localStorage\.setItem|sessionStorage\.setItem/.test(controlRoomSrc), false);
  });

  it('provisions Firestore with explicit database ID, blueprint, hardened rules, and zero web storage writes in firebase.ts', () => {
    const fbConfig = JSON.parse(fs.readFileSync('firebase-applet-config.json', 'utf8')) as {
      projectId?: string;
      firestoreDatabaseId?: string;
    };
    assert.equal(fbConfig.projectId, 'pristine-haven-k9v0l');
    assert.ok(fbConfig.firestoreDatabaseId && fbConfig.firestoreDatabaseId.length > 0);

    const fbSrc = fs.readFileSync('src/lib/firebase.ts', 'utf8');
    assert.match(fbSrc, /getFirestore\(app,\s*firebaseConfig\.firestoreDatabaseId\)/);
    assert.match(fbSrc, /handleFirestoreError/);
    assert.match(fbSrc, /testConnection/);
    assert.equal(/doc\(db,\s*'test',\s*'connection'\)/.test(fbSrc), false);
    assert.equal(/localStorage|sessionStorage/.test(fbSrc), false);

    const rules = fs.readFileSync('firestore.rules', 'utf8');
    assert.match(rules, /rules_version = '2';/);
    assert.match(rules, /allow read, write: if false;/);
    assert.match(rules, /isVerifiedEmail\(\)/);
    assert.match(rules, /request\.time/);

    const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8')) as {
      entities?: Record<string, unknown>;
      firestore?: Record<string, unknown>;
    };
    assert.ok(blueprint.entities?.['UserProfile']);
    assert.ok(blueprint.entities?.['UserNote']);
    assert.ok(blueprint.firestore?.['/users/{userId}']);
    assert.ok(blueprint.firestore?.['/users/{userId}/notes/{noteId}']);
  });

  it('aborts hanging AI health and multi-agent requests cleanly with TIMEOUT errors', async () => {
    const { createFetchTimeoutSignal } = await import('../features/ai/reaAgentClient.ts');
    const { MultiAgentApiClient } = await import('../features/ai/multiAgent/multiAgentClient.ts');

    const parent = new AbortController();
    const userAbortLink = createFetchTimeoutSignal(5_000, parent.signal);
    parent.abort();
    assert.equal(userAbortLink.signal.aborted, true);
    assert.equal(userAbortLink.didTimeout(), false);
    userAbortLink.cleanup();

    const timeoutLink = createFetchTimeoutSignal(100);
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(timeoutLink.signal.aborted, true);
    assert.equal(timeoutLink.didTimeout(), true);
    timeoutLink.cleanup();

    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason ?? new Error('aborted')),
          { once: true },
        );
      });

    const client = new MultiAgentApiClient({
      baseUrl: 'https://hanging.example.test',
      fetchImpl: hangingFetch,
    });
    await assert.rejects(
      () => client.fetchHealth(undefined, 120),
      (err: unknown) => {
        const e = err as { code?: string; status?: number; message?: string };
        return e.code === 'TIMEOUT' && e.status === 504 && /did not respond/i.test(e.message ?? '');
      },
    );

    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /GEMINI_CALL_TIMEOUT_MS/);
    assert.match(serverSrc, /runInteractionWithTimeout/);
    assert.match(serverSrc, /code:\s*'TIMEOUT'/);
  });
});

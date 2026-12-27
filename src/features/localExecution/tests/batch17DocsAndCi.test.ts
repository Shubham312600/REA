import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

describe('Local Execution Batch 17: Documentation, Security Spec, Device Matrix & CI Workflow', () => {
  it('provides all required Batch 17 documentation and links the Android 12–16 matrix', () => {
    const requiredDocs = [
      'docs/ARCHITECTURE.md',
      'docs/LOCAL_ANDROID_EXECUTION_GUIDE.md',
      'docs/SHIZUKU_INTEGRATION.md',
      'docs/LOCAL_EXECUTION_SECURITY.md',
      'docs/implementation/REA_LOCAL_EXECUTION_DELIVERY_REPORT.md',
      'docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md',
    ];
    for (const path of requiredDocs) {
      assert.equal(existsSync(path), true, `Missing required doc: ${path}`);
    }

    const deviceReadme = readFileSync('docs/device-tests/README.md', 'utf8');
    assert.match(deviceReadme, /LOCAL_EXECUTION_ANDROID_12_16_MATRIX\.md/);

    const matrix = readFileSync('docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md', 'utf8');
    for (const ver of ['Android 12 (API 31)', 'Android 13 (API 33)', 'Android 14 (API 34)', 'Android 15 (API 35)', 'Android 16 (API 36)']) {
      assert.ok(matrix.includes(ver), `Matrix missing ${ver}`);
    }
    assert.match(matrix, /Batch 18 Retirement Status:\*\* `COMPLETED \(OWNER-DIRECTED\)`/);
    assert.match(matrix, /Shizuku Binder death/);
    assert.match(matrix, /Device reboot/);
  });

  it('documents truthful Shizuku, security, and local execution boundaries', () => {
    const arch = readFileSync('docs/ARCHITECTURE.md', 'utf8');
    const shizuku = readFileSync('docs/SHIZUKU_INTEGRATION.md', 'utf8');
    const security = readFileSync('docs/LOCAL_EXECUTION_SECURITY.md', 'utf8');
    const guide = readFileSync('docs/LOCAL_ANDROID_EXECUTION_GUIDE.md', 'utf8');

    assert.match(arch, /2\.0\.20/);
    assert.match(arch, /versionCode: 122/);
    assert.match(arch, /ReaShizukuPlugin\.kt/);
    assert.match(arch, /ReaScreenCapturePlugin\.kt/);

    assert.match(shizuku, /13\.1\.5/);
    assert.match(shizuku, /SHIZUKU_ADB/);
    assert.match(shizuku, /SHIZUKU_ROOT/);
    assert.match(shizuku, /Prohibited/);

    assert.match(security, /PACKAGE_CLEAR_DATA_SELECTED/);
    assert.match(security, /BLOCKED_CONSENT_PACKAGES/);
    assert.match(security, /MAX_CAPTURE_DURATION_MS = 180_000/);
    assert.match(security, /50 MB/);

    assert.match(guide, /Standard/);
    assert.match(guide, /Shizuku ADB/);
    assert.match(guide, /Shizuku Root/);
    assert.match(guide, /Browser Sandbox \(Unavailable\)/);
  });

  it('hardens android-apk.yml with injector tests, Shizuku Maven check, debug APK job, and protected release signing', () => {
    const wf = readFileSync('.github/workflows/android-apk.yml', 'utf8');

    assert.match(wf, /e\.g\., v2\.0\.20/);
    assert.match(wf, /verify-debug:/);
    assert.match(wf, /androidInjector\.test\.ts/);
    assert.match(wf, /reaShizukuPlugin\.test\.ts/);
    assert.match(wf, /dev\\\.rikka\\\.shizuku:api/);
    assert.match(wf, /dev\\\.rikka\\\.shizuku:provider/);
    assert.match(wf, /assembleDebug/);
    assert.match(wf, /REA-debug-verification-apk/);
    assert.match(wf, /needs:\s*verify-debug/);
    assert.match(wf, /environment:\s*android-signing/);
    assert.match(wf, /environment:\s*production-release/);
    assert.match(wf, /sha256sum -c app-release\.apk\.sha256/);
    assert.match(wf, /rm -f android\/app\/release-key\.jks android\/keystore\.properties/);

    // Maven Central 429 mitigation across all Android Gradle workflows
    const mirrorScript = readFileSync('scripts/gradle-maven-mirror.init.gradle', 'utf8');
    assert.match(mirrorScript, /maven-central\.storage-download\.googleapis\.com\/maven2\//);
    for (const wfPath of [
      '.github/workflows/android-apk.yml',
      '.github/workflows/android-candidate.yml',
      '.github/workflows/ci.yml',
    ]) {
      const content = readFileSync(wfPath, 'utf8');
      assert.match(content, /gradle\/actions\/setup-gradle@v4/, `${wfPath} must cache Gradle dependencies`);
      assert.match(content, /gradle-maven-mirror\.init\.gradle/, `${wfPath} must install the Google Maven Central mirror init script`);
      assert.match(content, /for attempt in 1 2 3;/, `${wfPath} must retry transient Gradle failures`);
    }

    // Verify debug job does not reference signing secrets
    const debugSection = wf.split('build-signed:')[0] ?? '';
    assert.equal(/ANDROID_KEYSTORE_BASE64/.test(debugSection), false);
    assert.equal(/ANDROID_KEYSTORE_PASSWORD/.test(debugSection), false);
  });

  it('confirms legacy remote emulator artifacts are retired in Batch 18 and migration note is present', () => {
    assert.equal(existsSync('server/emulator/gatewayServer.ts'), false);
    assert.equal(existsSync('src/components/LiveEmulatorPanel.tsx'), false);
    assert.equal(existsSync('src/components/EmulatorLogcatDrawer.tsx'), false);
    assert.equal(existsSync('src/components/EmulatorInstallCaptureBar.tsx'), false);
    assert.equal(existsSync('src/features/emulator'), false);
    assert.equal(existsSync('docs/LIVE_EMULATOR_OPERATOR_GUIDE.md'), false);
    const migrationNote = readFileSync('docs/FREE_CLOUD_EMULATOR_SETUP.md', 'utf8');
    assert.match(migrationNote, /Retired in Batch 18/);
    assert.match(migrationNote, /no longer need/i);
  });
});

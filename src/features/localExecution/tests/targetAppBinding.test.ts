import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_BINDING_STALE_MS,
  compareTargetAppBindings,
  isTargetBindingStale,
  validateBoundTargetApp,
} from '../targetAppBinding';

const CERT_A = 'a'.repeat(64);
const CERT_B = 'b'.repeat(64);

describe('Local Execution Batch 11: Target-App Binding & Plugin Lifecycle', () => {
  it('validates target-app bindings strictly and normalizes multi-signer SHA-256 lists', () => {
    const badPkg = validateBoundTargetApp({
      packageName: 'invalidpkg',
      versionCode: 1,
      signingCertSha256s: [CERT_A],
    });
    assert.equal(badPkg.ok, false);
    if (!badPkg.ok) assert.equal(badPkg.reasonCode, 'INVALID_PACKAGE_NAME');

    const badSigner = validateBoundTargetApp({
      packageName: 'com.example.app',
      versionCode: 10,
      signingCertSha256s: ['bad-hex'],
    });
    assert.equal(badSigner.ok, false);

    const good = validateBoundTargetApp({
      packageName: 'com.example.app',
      versionName: '2.1.0',
      versionCode: 21,
      signingCertSha256s: [CERT_B.toUpperCase(), CERT_A, CERT_A],
      launchable: true,
      boundAtMs: 1_000,
    });
    assert.equal(good.ok, true);
    if (good.ok) {
      assert.deepEqual(good.binding.signingCertSha256s, [CERT_A, CERT_B]);
      assert.equal(good.binding.hasMultipleSigners, true);
      assert.equal(good.binding.launchable, true);
    }
  });

  it('detects version changes, signer changes, package switches, and binding staleness', () => {
    const baseRes = validateBoundTargetApp({
      packageName: 'com.example.app',
      versionName: '1.0.0',
      versionCode: 10,
      signingCertSha256s: [CERT_A],
      boundAtMs: 1_000,
    });
    assert.equal(baseRes.ok, true);
    if (!baseRes.ok) return;
    const base = baseRes.binding;

    assert.equal(compareTargetAppBindings(base, base).reasonCode, 'OK');
    assert.equal(isTargetBindingStale(base, 1_000 + DEFAULT_BINDING_STALE_MS - 1), false);
    assert.equal(isTargetBindingStale(base, 1_000 + DEFAULT_BINDING_STALE_MS), true);
    assert.equal(isTargetBindingStale(null), true);

    const updatedSameSigner = { ...base, versionCode: 11, versionName: '1.1.0' };
    const verDrift = compareTargetAppBindings(base, updatedSameSigner);
    assert.equal(verDrift.versionChanged, true);
    assert.equal(verDrift.signerChanged, false);
    assert.equal(verDrift.requiresReapproval, false);

    const signerChanged = { ...base, signingCertSha256s: [CERT_B] };
    const sigDrift = compareTargetAppBindings(base, signerChanged);
    assert.equal(sigDrift.signerChanged, true);
    assert.equal(sigDrift.requiresReapproval, true);
    assert.equal(sigDrift.reasonCode, 'SIGNER_MISMATCH_WARNING');

    const pkgSwitch = { ...base, packageName: 'com.other.app' };
    const pkgDrift = compareTargetAppBindings(base, pkgSwitch);
    assert.equal(pkgDrift.samePackage, false);
    assert.equal(pkgDrift.requiresReapproval, true);
  });

  it('aligns ReaInstalledAppsPlugin strict package regex, target binding lifecycle, and ReaCapabilities expectedPlugins', () => {
    const appsSrc = readFileSync('native/android/plugins/ReaInstalledAppsPlugin.kt', 'utf8');
    assert.match(appsSrc, /put\("pluginVersion", "1\.2\.0"\)/);
    assert.match(appsSrc, /private val PACKAGE_NAME_RE = Regex\("\^\[A-Za-z\]\[A-Za-z0-9_\]\*\(\\\\\.\[A-Za-z\]\[A-Za-z0-9_\]\*\)\+\$"\)/);
    assert.equal(appsSrc.includes('Regex("^[A-Za-z0-9._]+$")'), false);
    for (const op of [
      'listVisibleApps',
      'getPackageDetails',
      'bindTargetApp',
      'getBoundTargetApp',
      'clearBoundTargetApp',
      'openAppDetails',
      'launchApp',
      'requestUninstall',
      'checkHealth',
    ]) {
      assert.match(appsSrc, new RegExp(`@PluginMethod\\s+fun\\s+${op}\\(`), `Missing ${op}`);
      assert.match(appsSrc, new RegExp(`put\\("${op}"\\)`), `Missing ${op} in checkHealth`);
    }
    assert.match(appsSrc, /override fun handleOnDestroy\(\)/);
    assert.match(appsSrc, /boundTargetRef\.set\(null\)/);
    assert.equal(/QUERY_ALL_PACKAGES|READ_LOGS|MANAGE_EXTERNAL_STORAGE|ProcessBuilder|Runtime\.getRuntime\(\)\.exec/.test(
      appsSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''),
    ), false);

    const capsSrc = readFileSync('native/android/plugins/ReaCapabilitiesPlugin.kt', 'utf8');
    assert.match(capsSrc, /put\("pluginVersion", "1\.2\.0"\)/);
    assert.match(capsSrc, /val verifiedSelf = JSArray\(\)\.apply\s*\{\s*put\("ReaCapabilities"\)\s*\}/);
    assert.match(capsSrc, /put\("registeredPlugins", verifiedSelf\)/);
    assert.match(capsSrc, /put\("ReaShizuku"\)/);
    assert.match(capsSrc, /optionalLocalExecutionPlugins/);
    assert.match(capsSrc, /shizukuAppInstalled/);
    assert.match(capsSrc, /moe\.shizuku\.privileged\.api/);
    assert.equal(/QUERY_ALL_PACKAGES|READ_LOGS|MANAGE_EXTERNAL_STORAGE|ProcessBuilder|Runtime\.getRuntime\(\)\.exec/.test(
      capsSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''),
    ), false);
  });
});

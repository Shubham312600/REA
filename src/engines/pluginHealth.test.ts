import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  browserProvider,
  createBrowserUnavailableRegistry,
  EXPECTED_PLUGIN_CONTRACT_VERSIONS,
  isPluginHealthStale,
  mergeSinglePluginHealth,
  performAllPluginHealthChecks,
  performSinglePluginHealthCheck,
  probeAllNativePlugins,
  probeSinglePlugin,
  REA_NATIVE_PLUGIN_IDS,
  summarizePluginHealth,
  type PluginProbeFn,
  type ReaNativePluginId,
} from '../core/providers';

function makeHealthyProbe(pluginId: ReaNativePluginId, overrides: Record<string, unknown> = {}): PluginProbeFn {
  return async () => ({
    pluginId,
    pluginVersion: '1.1.0',
    contractVersion: EXPECTED_PLUGIN_CONTRACT_VERSIONS[pluginId],
    state: 'READY',
    safeMessage: `${pluginId} healthy`,
    supportedOperations: ['checkHealth'],
    ...overrides,
  });
}

describe('Phase 1 (P0-01): Independent Native Plugin Health & Capability Truth', () => {
  it('browser mode reports UNSUPPORTED_PLATFORM for every plugin and never READY', async () => {
    const registry = await performAllPluginHealthChecks();
    assert.equal(registry.activeEngine, 'BROWSER_ONLY');
    assert.equal(registry.platform, 'web');

    for (const id of REA_NATIVE_PLUGIN_IDS) {
      const health = registry.plugins[id];
      assert.equal(health.id, id);
      assert.equal(health.state, 'UNSUPPORTED_PLATFORM');
      assert.equal(health.reasonCode, 'BROWSER_ONLY');
      assert.notEqual(health.state, 'READY');
    }

    const single = await performSinglePluginHealthCheck('ReaPackageInstaller');
    assert.equal(single.state, 'UNSUPPORTED_PLATFORM');

    const direct = await browserProvider.checkPluginHealth('ReaDocumentPicker');
    assert.equal(direct.state, 'UNSUPPORTED_PLATFORM');

    const summary = summarizePluginHealth(registry);
    assert.equal(summary.ready, 0);
    assert.equal(summary.unavailable, REA_NATIVE_PLUGIN_IDS.length);
  });

  it('isolates a missing plugin so only that plugin becomes UNAVAILABLE', async () => {
    const probes: Partial<Record<(typeof REA_NATIVE_PLUGIN_IDS)[number], PluginProbeFn>> = {};
    for (const id of REA_NATIVE_PLUGIN_IDS) {
      if (id === 'ReaPackageInstaller') continue; // Simulate missing/unregistered plugin
      probes[id] = makeHealthyProbe(id);
    }

    const snapshot = await probeAllNativePlugins(probes);
    assert.equal(snapshot.plugins.ReaPackageInstaller.state, 'UNAVAILABLE');
    assert.equal(snapshot.plugins.ReaPackageInstaller.reasonCode, 'PLUGIN_NOT_REGISTERED');

    for (const id of REA_NATIVE_PLUGIN_IDS) {
      if (id === 'ReaPackageInstaller') continue;
      assert.equal(snapshot.plugins[id].state, 'READY', `${id} should remain READY`);
    }
  });

  it('isolates timeouts and exceptions without crashing or degrading healthy plugins', async () => {
    const probes: Partial<Record<(typeof REA_NATIVE_PLUGIN_IDS)[number], PluginProbeFn>> = {
      ReaCapabilities: makeHealthyProbe('ReaCapabilities'),
      ReaDocumentPicker: () => new Promise(() => undefined), // Never resolves -> timeout
      ReaWorkspace: async () => {
        throw new Error('Unexpected native binder failure');
      },
      ReaPackageInstaller: makeHealthyProbe('ReaPackageInstaller', {
        state: 'PERMISSION_REQUIRED',
        reasonCode: 'UNKNOWN_SOURCES_PERMISSION_REQUIRED',
      }),
      ReaInstalledApps: makeHealthyProbe('ReaInstalledApps', {
        state: 'DEGRADED',
        reasonCode: 'PACKAGE_VISIBILITY_FILTERED',
      }),
      ReaDiagnostics: makeHealthyProbe('ReaDiagnostics'),
    };

    const snapshot = await probeAllNativePlugins(probes, { timeoutMs: 120 });
    assert.equal(snapshot.plugins.ReaCapabilities.state, 'READY');
    assert.equal(snapshot.plugins.ReaDocumentPicker.state, 'ERROR');
    assert.equal(snapshot.plugins.ReaDocumentPicker.reasonCode, 'TIMEOUT');
    assert.equal(snapshot.plugins.ReaWorkspace.state, 'ERROR');
    assert.equal(snapshot.plugins.ReaPackageInstaller.state, 'PERMISSION_REQUIRED');
    assert.equal(snapshot.plugins.ReaInstalledApps.state, 'DEGRADED');
    assert.equal(snapshot.plugins.ReaDiagnostics.state, 'READY');

    const summary = summarizePluginHealth(snapshot);
    assert.equal(summary.ready, 2);
    assert.equal(summary.degraded, 1);
    assert.equal(summary.permissionRequired, 1);
    assert.equal(summary.error, 2);
  });

  it('rejects contract version mismatch and mismatched pluginId responses', async () => {
    const badContract = await probeSinglePlugin(
      'ReaWorkspace',
      makeHealthyProbe('ReaWorkspace', { contractVersion: 99 }),
    );
    assert.equal(badContract.state, 'ERROR');
    assert.equal(badContract.reasonCode, 'CONTRACT_VERSION_MISMATCH');

    const badId = await probeSinglePlugin(
      'ReaDiagnostics',
      makeHealthyProbe('ReaCapabilities'),
    );
    assert.equal(badId.state, 'ERROR');
    assert.equal(badId.reasonCode, 'PLUGIN_ID_MISMATCH');
  });

  it('supports staleness checks and single-plugin retry merge without disturbing peers', async () => {
    const base = createBrowserUnavailableRegistry(1000);
    assert.equal(isPluginHealthStale(base.plugins.ReaWorkspace, 2000, 60_000), false);
    assert.equal(isPluginHealthStale(base.plugins.ReaWorkspace, 62_000, 60_000), true);

    const recovered = await probeSinglePlugin('ReaWorkspace', makeHealthyProbe('ReaWorkspace'), {
      now: () => 62_500,
    });
    const merged = mergeSinglePluginHealth(base, recovered);
    assert.equal(merged.plugins.ReaWorkspace.state, 'READY');
    assert.equal(merged.plugins.ReaPackageInstaller.state, 'UNSUPPORTED_PLATFORM');
  });

  it('verifies every Kotlin plugin implements read-only checkHealth and ReaCapabilities no longer hard-codes unprobed plugins', () => {
    const dir = join(process.cwd(), 'native', 'android', 'plugins');
    const files = readdirSync(dir).filter((f) => f.endsWith('.kt'));
    assert.equal(files.length, 10);

    for (const file of files) {
      const content = readFileSync(join(dir, file), 'utf8');
      assert.match(content, /@PluginMethod\s+fun\s+checkHealth\s*\(\s*call:\s*PluginCall\s*\)/);
    }

    const caps = readFileSync(join(dir, 'ReaCapabilitiesPlugin.kt'), 'utf8');
    assert.match(caps, /val verifiedSelf = JSArray\(\)\.apply\s*\{\s*put\("ReaCapabilities"\)\s*\}/);
    assert.match(caps, /put\("registeredPlugins", verifiedSelf\)/);

    const screenCapture = readFileSync(join(dir, 'ReaScreenCapturePlugin.kt'), 'utf8');
    assert.match(screenCapture, /put\("contractVersion",\s*1\)/);
    assert.match(screenCapture, /put\("state",\s*"READY"\)/);
    assert.match(screenCapture, /put\("supportedOperations",\s*supported\)/);
    assert.equal(REA_NATIVE_PLUGIN_IDS.length, 10);
    assert.equal(EXPECTED_PLUGIN_CONTRACT_VERSIONS.ReaApkBuilder, 4);
  });

  it('validates ReaApkBuilder contractVersion 4 without false mismatch errors', async () => {
    const okHealth = await probeSinglePlugin('ReaApkBuilder', makeHealthyProbe('ReaApkBuilder'));
    assert.equal(okHealth.state, 'READY');
    assert.equal(okHealth.contractVersion, 4);

    const mismatch = await probeSinglePlugin(
      'ReaApkBuilder',
      makeHealthyProbe('ReaApkBuilder', { contractVersion: 1 }),
    );
    assert.equal(mismatch.state, 'ERROR');
    assert.equal(mismatch.reasonCode, 'CONTRACT_VERSION_MISMATCH');
  });
});

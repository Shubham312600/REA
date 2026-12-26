import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_RESOURCE_THRESHOLDS,
  evaluateResourcePolicy,
  formatBytesCompact,
  mapAndroidThermalStatus,
  sanitizeDiagnosticsSnapshot,
} from '../resourcePolicy';

describe('Local Execution Batch 14: Diagnostics & Resource Policy Upgrade', () => {
  it('maps Android thermal status codes and sanitizes untrusted native snapshots safely', () => {
    assert.deepEqual(mapAndroidThermalStatus(0), { label: 'NONE', throttlingLikely: false });
    assert.deepEqual(mapAndroidThermalStatus(2), { label: 'MODERATE', throttlingLikely: false });
    assert.deepEqual(mapAndroidThermalStatus(3), { label: 'SEVERE', throttlingLikely: true });
    assert.deepEqual(mapAndroidThermalStatus(4), { label: 'CRITICAL', throttlingLikely: true });
    assert.deepEqual(mapAndroidThermalStatus(99), { label: 'UNKNOWN', throttlingLikely: false });

    const sanitized = sanitizeDiagnosticsSnapshot({
      sdkInt: 35,
      deviceTotalMemBytes: 8 * 1024 * 1024 * 1024,
      deviceAvailableMemBytes: -100,
      deviceLowMemory: false,
      appProcessPssBytes: 120_000_000,
      appProcessRssBytes: Number.NaN,
      freeInternalStorageBytes: 4 * 1024 * 1024 * 1024,
      stagingBytes: 1024,
      captureBytes: 2048,
      workspaceBytes: 4096,
      thermalStatusCode: 3,
      batteryPercent: 142,
      batteryCharging: false,
      batteryTemperatureCelsius: 999,
      evidenceType: 'OBSERVED_DEVICE',
    });

    assert.equal(sanitized.deviceAvailableMemBytes, null);
    assert.equal(sanitized.appProcessRssBytes, null);
    assert.equal(sanitized.thermalStatusLabel, 'SEVERE');
    assert.equal(sanitized.batteryPercent, 100);
    assert.equal(sanitized.batteryTemperatureCelsius, 150);
    assert.equal(sanitized.evidenceType, 'OBSERVED_DEVICE');
    assert.equal(formatBytesCompact(null), 'Unavailable');
    assert.equal(formatBytesCompact(512), '512 B');
    assert.equal(formatBytesCompact(2048), '2.0 KB');
    assert.equal(formatBytesCompact(5 * 1024 * 1024), '5.0 MB');
  });

  it('approves healthy snapshots and escalates storage, memory, thermal, and capture limits accurately', () => {
    const healthy = sanitizeDiagnosticsSnapshot({
      sdkInt: 35,
      deviceTotalMemBytes: 8 * 1024 * 1024 * 1024,
      deviceAvailableMemBytes: 3 * 1024 * 1024 * 1024,
      deviceLowMemory: false,
      freeInternalStorageBytes: 10 * 1024 * 1024 * 1024,
      stagingBytes: 1024,
      captureBytes: 0,
      workspaceBytes: 4096,
      thermalStatusLabel: 'NONE',
      batteryPercent: 80,
      batteryCharging: false,
      evidenceType: 'OBSERVED_DEVICE',
    });
    const okEval = evaluateResourcePolicy(healthy);
    assert.equal(okEval.level, 'OK');
    assert.equal(okEval.allowHeavyOperation, true);
    assert.equal(okEval.allowNewCapture, true);
    assert.deepEqual(okEval.reasonCodes, ['OK']);

    // Critical thermal + low battery + full capture cap
    const stressed = {
      ...healthy,
      thermalStatusLabel: 'SEVERE' as const,
      batteryPercent: 4,
      batteryCharging: false,
      captureBytes: DEFAULT_RESOURCE_THRESHOLDS.maxCaptureBytes,
    };
    const stressedEval = evaluateResourcePolicy(stressed);
    assert.equal(stressedEval.level, 'CRITICAL');
    assert.equal(stressedEval.allowHeavyOperation, false);
    assert.equal(stressedEval.allowNewCapture, false);
    assert.ok(stressedEval.reasonCodes.includes('THERMAL_THROTTLING'));
    assert.ok(stressedEval.reasonCodes.includes('OUTPUT_LIMIT_EXCEEDED'));

    // Charging at low battery must NOT block execution
    const charging = evaluateResourcePolicy({ ...healthy, batteryPercent: 3, batteryCharging: true });
    assert.equal(charging.level, 'OK');
    assert.equal(charging.allowHeavyOperation, true);

    // Critical RAM / storage must never recommend uninstalling user apps
    const constrained = evaluateResourcePolicy({
      ...healthy,
      deviceAvailableMemBytes: 100 * 1024 * 1024,
      freeInternalStorageBytes: 100 * 1024 * 1024,
    });
    assert.equal(constrained.level, 'CRITICAL');
    assert.ok(constrained.reasonCodes.includes('LOW_MEMORY_PRESSURE'));
    assert.ok(constrained.reasonCodes.includes('INSUFFICIENT_STORAGE'));
    for (const action of constrained.recommendedActions) {
      assert.equal(/uninstall/i.test(action), false, `Must never recommend uninstalling user apps: ${action}`);
    }
  });

  it('keeps capture-only cap caution without blocking general static/heavy ops', () => {
    const captureFull = sanitizeDiagnosticsSnapshot({
      sdkInt: 35,
      deviceAvailableMemBytes: 2 * 1024 * 1024 * 1024,
      freeInternalStorageBytes: 5 * 1024 * 1024 * 1024,
      captureBytes: DEFAULT_RESOURCE_THRESHOLDS.maxCaptureBytes,
      thermalStatusLabel: 'LIGHT',
      batteryPercent: 60,
      batteryCharging: false,
      evidenceType: 'OBSERVED_DEVICE',
    });
    const evalRes = evaluateResourcePolicy(captureFull);
    assert.equal(evalRes.level, 'CAUTION');
    assert.equal(evalRes.allowHeavyOperation, true);
    assert.equal(evalRes.allowNewCapture, false);
    assert.ok(evalRes.reasonCodes.includes('OUTPUT_LIMIT_EXCEEDED'));
  });

  it('upgrades ReaDiagnosticsPlugin.kt to v1.2.0 with safe telemetry and zero forbidden permissions', () => {
    const kt = readFileSync('native/android/plugins/ReaDiagnosticsPlugin.kt', 'utf8');
    assert.match(kt, /PLUGIN_VERSION = "1\.2\.0"/);
    assert.match(kt, /@PluginMethod\s+fun getNativeDiagnosticsSnapshot\(/);
    assert.match(kt, /@PluginMethod\s+fun getResourcePolicySnapshot\(/);
    assert.match(kt, /@PluginMethod\s+fun checkHealth\(/);
    assert.match(kt, /deviceTotalMemBytes/);
    assert.match(kt, /deviceAvailableMemBytes/);
    assert.match(kt, /appProcessPssBytes/);
    assert.match(kt, /appProcessRssBytes/);
    assert.match(kt, /thermalStatusLabel/);
    assert.match(kt, /batteryPercent/);
    assert.match(kt, /stagingBytes/);
    assert.match(kt, /captureBytes/);
    assert.match(kt, /workspaceBytes/);
    assert.match(kt, /MAX_DIR_WALK_ENTRIES/);

    const codeOnly = kt.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.equal(
      /Runtime\.getRuntime\(\)\.exec|ProcessBuilder|executeShell|READ_LOGS|QUERY_ALL_PACKAGES|MANAGE_EXTERNAL_STORAGE|BATTERY_STATS/i.test(
        codeOnly,
      ),
      false,
    );
  });
});

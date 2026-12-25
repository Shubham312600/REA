import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_WORKSPACE_PANE_WIDTHS,
  WORKSPACE_LAYOUT_STORAGE_KEY,
  WORKSPACE_PANE_LIMITS,
  buildSplitGridTemplate,
  buildUnsavedChangesSummary,
  clampWorkspacePaneWidths,
  loadWorkspacePaneWidths,
  resetWorkspacePaneWidths,
  saveWorkspacePaneWidths,
  type StorageLike,
} from '../features/preview/workspaceLayout';
import { evaluateRebuildGuardrails } from '../features/install/rebuildGuardrails';
import { mapRawExecutionErrorToCode } from '../features/install/actualExecutionErrors';
import { ALLOWED_NATIVE_BRIDGE_COMMANDS } from '../core/nativeBridge';
import { browserProvider } from '../core/providers/browserProvider';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}

describe('Batch 6: Resizable Split Workspace, Rebuild Guardrails & Installer Contracts', () => {
  it('clamps, persists, recovers from corrupt JSON, and resets split pane widths', () => {
    const storage = createMemoryStorage();
    assert.deepEqual(loadWorkspacePaneWidths(storage), DEFAULT_WORKSPACE_PANE_WIDTHS);

    const saved = saveWorkspacePaneWidths({ leftPx: 340, rightPx: 390 }, storage);
    assert.deepEqual(saved, { leftPx: 340, rightPx: 390 });
    assert.deepEqual(loadWorkspacePaneWidths(storage), { leftPx: 340, rightPx: 390 });

    // Clamps out-of-range widths and respects container center budget
    assert.deepEqual(clampWorkspacePaneWidths({ leftPx: 50, rightPx: 999 }), {
      leftPx: WORKSPACE_PANE_LIMITS.leftMin,
      rightPx: WORKSPACE_PANE_LIMITS.rightMax,
    });
    const narrow = clampWorkspacePaneWidths({ leftPx: 400, rightPx: 440 }, 900);
    assert.ok(narrow.leftPx + narrow.rightPx + WORKSPACE_PANE_LIMITS.minCenter <= 900);

    // Corrupt JSON recovers safely
    storage.store.set(WORKSPACE_LAYOUT_STORAGE_KEY, '{not-json');
    assert.deepEqual(loadWorkspacePaneWidths(storage), DEFAULT_WORKSPACE_PANE_WIDTHS);

    // Reset clears key and restores defaults
    assert.deepEqual(resetWorkspacePaneWidths(storage), DEFAULT_WORKSPACE_PANE_WIDTHS);
    assert.equal(storage.store.has(WORKSPACE_LAYOUT_STORAGE_KEY), false);

    assert.equal(
      buildSplitGridTemplate({ leftPx: 280, rightPx: 340 }, { leftCollapsed: false, rightCollapsed: false }),
      `280px 8px minmax(${WORKSPACE_PANE_LIMITS.minCenter}px, 1fr) 8px 340px`,
    );
    assert.equal(
      buildSplitGridTemplate({ leftPx: 280, rightPx: 340 }, { leftCollapsed: true, rightCollapsed: true }),
      `0px 0px minmax(${WORKSPACE_PANE_LIMITS.minCenter}px, 1fr) 0px 0px`,
    );
  });

  it('builds honest unsaved-change summaries without mutating dirty lists', () => {
    const clean = buildUnsavedChangesSummary([], 'res/layout/activity_main.xml');
    assert.equal(clean.totalDirtyFiles, 0);
    assert.equal(clean.chipLabel, null);

    const dirty = buildUnsavedChangesSummary(
      ['res/layout/activity_main.xml', 'res/values/strings.xml', 'res/layout/activity_main.xml'],
      'res/layout/activity_main.xml',
    );
    assert.equal(dirty.totalDirtyFiles, 2);
    assert.equal(dirty.isActiveFileDirty, true);
    assert.equal(dirty.chipLabel, '2 UNSAVED');
    assert.match(dirty.statusNote, /Original APK is unchanged/);
  });

  it('evaluates rebuild guardrails with immutable original APK, signing/compat checks, and separation notice', () => {
    const externalMissing = evaluateRebuildGuardrails({
      packageName: 'com.example.demo',
      originalApkSha256: 'a'.repeat(64),
      originalApkName: 'demo.apk',
      dirtyOrEditedPaths: ['res/layout/activity_main.xml'],
      workingRevisionNumber: 3,
      splitCount: 2,
      allSplitsValidated: false,
      minSdk: 28,
      targetSdk: 35,
      deviceApiLevel: 26,
      originalCertSha256: 'a'.repeat(64),
      candidateCertSha256: null,
      hasPreviousArtifact: true,
      previousArtifactLabel: 'demo-prev.apk',
      isNativeHost: false,
      hasExternalRebuildService: false,
    });
    assert.equal(externalMissing.originalApkImmutable, true);
    assert.equal(externalMissing.signingGuard.status, 'EXTERNAL_SIGNING_REQUIRED');
    assert.equal(externalMissing.compatibilityGuard.ok, false);
    assert.equal(externalMissing.previousArtifactRetained, true);
    assert.equal(externalMissing.canProceedWithRebuild, false);
    assert.match(externalMissing.rollbackNotice, /demo-prev\.apk/);
    assert.match(externalMissing.separationNotice, /Reconstructed Preview live edits/);

    const mismatch = evaluateRebuildGuardrails({
      packageName: 'com.example.demo',
      originalApkSha256: 'a'.repeat(64),
      originalApkName: 'demo.apk',
      dirtyOrEditedPaths: ['res/values/strings.xml'],
      workingRevisionNumber: 1,
      splitCount: 1,
      allSplitsValidated: true,
      minSdk: 24,
      targetSdk: 35,
      deviceApiLevel: 34,
      originalCertSha256: '1'.repeat(64),
      candidateCertSha256: '2'.repeat(64),
      hasPreviousArtifact: false,
      isNativeHost: true,
      hasExternalRebuildService: true,
    });
    assert.equal(mismatch.signingGuard.status, 'MISMATCH_REQUIRES_UNINSTALL');
    assert.equal(mismatch.compatibilityGuard.ok, true);
    assert.equal(mismatch.canProceedWithRebuild, true);
    assert.ok(mismatch.warnings.some((w) => /mismatch/i.test(w)));
  });

  it('aligns ReaPackageInstallerPlugin contract checks, error mappings, and browserProvider fail-closed behavior', async () => {
    assert.ok(ALLOWED_NATIVE_BRIDGE_COMMANDS.includes('PACKAGE_INSTALL_GET_CAPABILITIES'));
    assert.ok(ALLOWED_NATIVE_BRIDGE_COMMANDS.includes('PACKAGE_INSTALL_GET_LAST_DIAGNOSTICS'));

    const capRes = await browserProvider.getInstallerCapabilities();
    assert.equal(capRes.ok, false);
    assert.equal(capRes.evidenceType, 'UNAVAILABLE');

    const diagRes = await browserProvider.getLastInstallerDiagnostics();
    assert.equal(diagRes.ok, false);
    assert.equal(diagRes.evidenceType, 'UNAVAILABLE');

    assert.equal(mapRawExecutionErrorToCode('ACTIVITY_NOT_EXPORTED'), 'LAUNCH_FAILED');
    assert.equal(mapRawExecutionErrorToCode('ACTIVITY_NOT_FOUND'), 'LAUNCH_ACTIVITY_NOT_FOUND');
    assert.equal(mapRawExecutionErrorToCode('INSTALL_FAILURE'), 'INSTALL_FAILED');
    assert.equal(mapRawExecutionErrorToCode('HEALTH_CHECK_FAILED'), 'NATIVE_PLUGIN_NOT_REGISTERED');
    assert.equal(mapRawExecutionErrorToCode('CAPABILITIES_UNAVAILABLE'), 'NATIVE_PLUGIN_NOT_REGISTERED');

    const ktSrc = readFileSync('native/android/plugins/ReaPackageInstallerPlugin.kt', 'utf8');
    assert.match(ktSrc, /@PluginMethod\s+fun getCapabilities\(/);
    assert.match(ktSrc, /@PluginMethod\s+fun getLastOperationDiagnostics\(/);
    assert.match(ktSrc, /call\.getString\("activityName"\)/);
    assert.match(ktSrc, /ACTIVITY_NOT_EXPORTED/);
    assert.match(ktSrc, /ACTIVITY_NOT_FOUND/);
    assert.match(ktSrc, /put\("getCapabilities"\)/);
    assert.match(ktSrc, /put\("getLastOperationDiagnostics"\)/);
    assert.match(ktSrc, /put\("pluginVersion", "1\.4\.0"\)/);
  });

  it('wires resizable split workspace in ReconstructedPreviewScreen and rebuild guardrails in ActualPreviewScreen', () => {
    const recSrc = readFileSync('src/screens/ReconstructedPreviewScreen.tsx', 'utf8');
    assert.match(recSrc, /loadWorkspacePaneWidths/);
    assert.match(recSrc, /role="separator"/);
    assert.match(recSrc, /handleSelectSharedNode/);
    assert.match(recSrc, /buildUnsavedChangesSummary/);

    const actSrc = readFileSync('src/screens/ActualPreviewScreen.tsx', 'utf8');
    assert.match(actSrc, /evaluateRebuildGuardrails/);
    assert.match(actSrc, /Original APK is immutable:/);
    assert.match(actSrc, /getLastInstallerDiagnostics/);
  });
});

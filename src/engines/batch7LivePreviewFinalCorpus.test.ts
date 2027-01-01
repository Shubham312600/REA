import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  derivePreviewCapabilities,
  getVirtualizationAssessments,
} from '../core/providers/previewCapabilities';
import { createBrowserUnavailableHealth, REA_NATIVE_PLUGIN_IDS } from '../core/providers/pluginHealth';
import type {
  CapabilityHealth,
  CapabilityState,
  NativeCapabilityHandshake,
  PluginHealthRegistrySnapshot,
  ReaNativePluginId,
} from '../core/providers/providerContracts';
import {
  analyzeZeroNodeScreen,
  buildPreviewResourceStats,
} from '../features/preview/screenDiagnostics';
import {
  compileLayoutToIr,
  DEFAULT_DEVICE_PROFILE,
  detectPackerStubIndicators,
} from './previewEngine';
import {
  applyWorkingCopyEdit,
  buildEffectiveOverlayData,
  buildLayoutDependencyGraph,
  createStaleJobController,
  createWorkingCopyOverlay,
  recompileSubtreeIncremental,
  resolveAffectedLayouts,
  revertAllWorkingCopyEdits,
  undoWorkingCopyEdit,
  validateLiveXmlEdit,
} from '../features/preview/liveEditOverlay';
import {
  buildSplitGridTemplate,
  buildUnsavedChangesSummary,
  clampWorkspacePaneWidths,
} from '../features/preview/workspaceLayout';
import { evaluateRebuildGuardrails } from '../features/install/rebuildGuardrails';
import { mapRawExecutionErrorToCode } from '../features/install/actualExecutionErrors';
import type {
  DecompilerProjectData,
  DiscoveredPreviewScreen,
} from '../core/models';

function makeHealth(id: ReaNativePluginId, state: CapabilityState): CapabilityHealth {
  return {
    id,
    state,
    checkedAt: '2026-12-25T00:00:00.000Z',
    checkedAtEpochMs: 1_798_000_000_000,
    durationMs: 12,
    pluginVersion: id === 'ReaPackageInstaller' ? '1.4.0' : '1.0.0',
    contractVersion: 1,
    supportedOperations: ['checkHealth'],
  };
}

function makeSnapshot(overrides: Partial<Record<ReaNativePluginId, CapabilityState>>): PluginHealthRegistrySnapshot {
  const plugins = {} as Record<ReaNativePluginId, CapabilityHealth>;
  for (const id of REA_NATIVE_PLUGIN_IDS) {
    const st = overrides[id];
    plugins[id] = st ? makeHealth(id, st) : createBrowserUnavailableHealth(id);
  }
  return {
    platform: 'android',
    activeEngine: 'NATIVE_ANDROID_HOST',
    contractVersion: 1,
    checkedAtEpochMs: 1_798_000_000_000,
    staleAfterMs: 30_000,
    plugins,
  };
}

function makeNativeHandshake(opts?: {
  canRequestPackageInstalls?: boolean;
  sdkInt?: number;
  supportedAbis?: string[];
}): NativeCapabilityHandshake {
  return {
    protocolVersion: 1,
    activeEngine: 'NATIVE_ANDROID_HOST',
    platform: 'android',
    nativeHostAvailable: true,
    registeredPlugins: [...REA_NATIVE_PLUGIN_IDS],
    deviceInfo: {
      manufacturer: 'Google',
      model: 'Pixel 9',
      sdkInt: opts?.sdkInt ?? 35,
      release: '15',
      supportedAbis: opts?.supportedAbis ?? ['arm64-v8a'],
      appPackage: 'com.aistudio.apkinspector.vkmqtr',
      appVersionName: '2.1.1',
      appVersionCode: 94,
      canRequestPackageInstalls: opts?.canRequestPackageInstalls ?? true,
      internalAvailableBytes: 2_000_000_000,
      internalTotalBytes: 64_000_000_000,
    },
    checkedAtEpochMs: 1_798_000_000_000,
    evidenceType: 'OBSERVED_DEVICE',
    fallbackReason: null,
  };
}

function makeScreen(overrides?: Partial<DiscoveredPreviewScreen>): DiscoveredPreviewScreen {
  return {
    id: 'scr_final',
    title: 'MainActivity',
    subtitle: 'com.example.final.MainActivity',
    className: 'com.example.final.MainActivity',
    layoutPath: 'res/layout/activity_main.xml',
    sourceKind: 'ACTIVITY_MANIFEST',
    kind: 'ACTIVITY',
    isLauncher: true,
    confidence: 'HIGH',
    evidenceSource: 'MANIFEST',
    evidence: ['manifest'],
    warnings: [],
    ...overrides,
  } as DiscoveredPreviewScreen;
}

describe('Batch 7 Final Corpus: End-to-End Live Preview & Runtime Repair Verification', () => {
  it('covers all unified-host paths and keeps Strategy B virtualization assessments truthful', () => {
    // 1. Browser sandbox
    const browserCaps = derivePreviewCapabilities(null, null);
    assert.equal(browserCaps.hostRuntime, 'browser');
    assert.equal(browserCaps.canInstallApk, false);
    assert.equal(browserCaps.canCaptureScreen, false);
    const browserVirt = getVirtualizationAssessments(browserCaps);
    assert.ok(browserVirt.length >= 3);
    assert.ok(browserVirt.every((v) => v.status !== 'SUPPORTED' && v.evidence.length > 0 && v.nextAction.length > 0));

    // 2. Native Android ready
    const readyCaps = derivePreviewCapabilities(
      makeNativeHandshake({ canRequestPackageInstalls: true, sdkInt: 35 }),
      makeSnapshot({
        ReaCapabilities: 'READY',
        ReaDocumentPicker: 'READY',
        ReaWorkspace: 'READY',
        ReaPackageInstaller: 'READY',
        ReaInstalledApps: 'READY',
        ReaDiagnostics: 'READY',
        ReaScreenCapture: 'UNAVAILABLE',
      }),
    );
    assert.equal(readyCaps.hostRuntime, 'android-native');
    assert.equal(readyCaps.canInstallApk, true);
    assert.equal(readyCaps.androidApiLevel, 35);
    assert.equal(readyCaps.verifiedPluginsReady, 6);
    assert.equal(readyCaps.canCaptureScreen, false);

    // 2b. Native Android with optional ReaScreenCapture registered
    const captureHandshake = {
      ...makeNativeHandshake({ canRequestPackageInstalls: true, sdkInt: 36 }),
      optionalLocalExecutionPlugins: ['ReaShizuku', 'ReaScreenCapture'],
    } as NativeCapabilityHandshake & { optionalLocalExecutionPlugins: string[] };
    const captureCaps = derivePreviewCapabilities(
      captureHandshake,
      makeSnapshot({
        ReaCapabilities: 'READY',
        ReaDocumentPicker: 'READY',
        ReaWorkspace: 'READY',
        ReaPackageInstaller: 'READY',
        ReaInstalledApps: 'READY',
        ReaDiagnostics: 'READY',
        ReaScreenCapture: 'READY',
      }),
    );
    assert.equal(captureCaps.canCaptureScreen, true);

    // 2c. Static packer/stub detector catches dexloader stubs cleanly
    const packer = detectPackerStubIndicators(
      {
        classes: [
          {
            classId: 'c1',
            descriptor: 'LAbdullah/loader;',
            effectiveDisplayName: 'Abdullah.loader',
            javaLikeCode: 'System.loadLibrary("dexloader"); class loader extends android.app.Application {}',
          },
        ],
      } as unknown as Parameters<typeof detectPackerStubIndicators>[0],
      null,
    );
    assert.equal(packer.suspectedPacker, true);
    assert.ok(packer.indicators.length >= 1);

    // 3. Native Android permission denied
    const permDeniedCaps = derivePreviewCapabilities(
      makeNativeHandshake({ canRequestPackageInstalls: false }),
      makeSnapshot({
        ReaPackageInstaller: 'PERMISSION_REQUIRED',
        ReaWorkspace: 'READY',
      }),
    );
    assert.equal(permDeniedCaps.hostRuntime, 'android-native');
    assert.equal(permDeniedCaps.canInstallApk, false);
    assert.ok(permDeniedCaps.limitations.some((l) => /permission/i.test(l)));

    // 4. Native Android plugin unavailable
    const degradedCaps = derivePreviewCapabilities(
      makeNativeHandshake({ canRequestPackageInstalls: true }),
      makeSnapshot({ ReaPackageInstaller: 'UNAVAILABLE' }),
    );
    assert.equal(degradedCaps.canInstallApk, false);
    assert.ok(degradedCaps.limitations.some((l) => /UNAVAILABLE/i.test(l)));
  });

  it('classifies key zero-node failure modes distinctly with recovery actions', () => {
    const emptyDecomp = null;
    const noDecomp = analyzeZeroNodeScreen({
      screen: makeScreen(),
      rawXml: '',
      extraction: null,
      decompilerData: emptyDecomp,
      splitCount: 1,
      diagnostics: [],
    });
    assert.equal(noDecomp.reason, 'NO_DECOMPILER_DATA');
    assert.ok(noDecomp.actions.length > 0);
    assert.equal(noDecomp.stageChecks.length, 10);

    const baseData = {
      job: { projectId: 'p7', status: 'COMPLETED', warnings: [] },
      dexVersions: [],
      xmlDocuments: [],
      resources: [{ resourceIdHex: '0x7f010001', type: 'string', name: 'ok', qualifier: 'default', value: 'OK', isFilePath: false }],
      classes: [],
      nativeLibs: [],
      warnings: [],
    } as unknown as DecompilerProjectData;

    const compose = analyzeZeroNodeScreen({
      screen: makeScreen({ kind: 'COMPOSE_DESTINATION', layoutPath: undefined }),
      rawXml: '',
      extraction: null,
      decompilerData: baseData,
      splitCount: 1,
      diagnostics: [],
    });
    assert.equal(compose.reason, 'COMPOSE_RUNTIME_REQUIRED');

    const cancelled = analyzeZeroNodeScreen({
      screen: makeScreen(),
      rawXml: '',
      extraction: null,
      decompilerData: baseData,
      splitCount: 1,
      diagnostics: [{ code: 'PREVIEW_CANCELLED', severity: 'INFO', message: 'cancelled' }],
    });
    assert.equal(cancelled.reason, 'CANCELLED');

    const malformedXml = '<LinearLayout><TextView></LinearLayout>';
    const malformedCompile = compileLayoutToIr(makeScreen(), malformedXml, [], DEFAULT_DEVICE_PROFILE);
    const malformed = analyzeZeroNodeScreen({
      screen: makeScreen(),
      rawXml: malformedXml,
      extraction: null,
      decompilerData: baseData,
      splitCount: 1,
      diagnostics: malformedCompile.diagnostics,
    });
    assert.equal(malformed.reason, 'MALFORMED_XML');

    const stats = buildPreviewResourceStats({
      allNodes: [],
      resolvedCount: 0,
      unsupportedCount: 0,
      decompilerData: baseData,
      zeroNodeReason: compose.reason,
    });
    assert.equal(stats.totalDecodedResources, 1);
    assert.ok(stats.resEmptyExplanation.length > 0);
  });

  it('preserves healthy siblings under partial IR compilation with custom views, RecyclerView, and ConstraintLayout warnings', () => {
    const mixedXml = `<androidx.constraintlayout.widget.ConstraintLayout xmlns:android="http://schemas.android.com/apk/res/android" xmlns:app="http://schemas.android.com/apk/res-auto" android:layout_width="match_parent" android:layout_height="match_parent">
      <TextView android:id="@+id/header" android:layout_width="wrap_content" android:layout_height="wrap_content" android:text="Healthy Header" app:layout_constraintStart_toStartOf="parent" app:layout_constraintTop_toTopOf="parent" />
      <com.vendor.secret.OpaqueWidget android:id="@+id/opaque" android:layout_width="100dp" android:layout_height="40dp" />
      <androidx.recyclerview.widget.RecyclerView android:id="@+id/list" android:layout_width="match_parent" android:layout_height="wrap_content" />
      <Button android:id="@+id/cta" android:layout_width="wrap_content" android:layout_height="wrap_content" android:text="Continue" app:layout_constraintStart_toStartOf="parent" app:layout_constraintTop_toBottomOf="@id/header" />
    </androidx.constraintlayout.widget.ConstraintLayout>`;

    const result = compileLayoutToIr(makeScreen(), mixedXml, [], DEFAULT_DEVICE_PROFILE);
    assert.ok(result.root);
    assert.equal(result.root.children.length, 4);
    assert.ok(result.root.children.some((c) => c.resourceId?.includes('header') && !c.isUnsupported));
    assert.ok(result.root.children.some((c) => c.resourceId?.includes('cta') && !c.isUnsupported));
    assert.ok(result.root.children.some((c) => c.resourceId?.includes('opaque') && c.isUnsupported));
    assert.ok(result.diagnostics.some((d) => d.code === 'PREVIEW_CONSTRAINT_INCOMPLETE'));
  });

  it('completes the full live-edit incremental cycle without mutating original APK data', () => {
    const baseXml = `<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android" android:orientation="vertical" android:layout_width="match_parent" android:layout_height="match_parent">
      <TextView android:id="@+id/lbl" android:layout_width="wrap_content" android:layout_height="wrap_content" android:text="@string/hero" />
      <Button android:id="@+id/go" android:layout_width="wrap_content" android:layout_height="wrap_content" android:text="Go" />
    </LinearLayout>`;

    const baseData = {
      job: { projectId: 'p-cycle', status: 'COMPLETED' },
      xmlDocuments: [
        { path: 'res/layout/activity_main.xml', content: baseXml, type: 'layout' },
        { path: 'res/values/strings.xml', content: '<resources><string name="hero">Start</string></resources>', type: 'values' },
      ],
      resources: [
        { resourceIdHex: '0x7f0c0001', type: 'string', name: 'hero', qualifier: 'default', value: 'Start', isFilePath: false },
      ],
    } as unknown as DecompilerProjectData;
    const baselineSnapshot = JSON.stringify(baseData);

    const screen = makeScreen();
    const initial = recompileSubtreeIncremental({
      previousResult: null,
      screen,
      rawXml: baseXml,
      resources: baseData.resources,
      profile: DEFAULT_DEVICE_PROFILE,
    });
    assert.ok(initial.result.root);

    let overlay = createWorkingCopyOverlay(baseData.xmlDocuments);
    overlay = applyWorkingCopyEdit(overlay, 'res/layout/activity_main.xml', baseXml.replace('Go', 'Launch'));
    overlay = applyWorkingCopyEdit(
      overlay,
      'res/values/strings.xml',
      '<resources><string name="hero">Updated Hero</string></resources>',
    );

    const unsaved = buildUnsavedChangesSummary(overlay.dirtyPaths, 'res/layout/activity_main.xml');
    assert.equal(unsaved.totalDirtyFiles, 2);
    assert.equal(unsaved.chipLabel, '2 UNSAVED');

    const graph = buildLayoutDependencyGraph(baseData.xmlDocuments);
    assert.deepEqual(
      resolveAffectedLayouts(
        'res/values/strings.xml',
        graph,
        overlay.editsByPath['res/values/strings.xml'],
      ),
      ['res/layout/activity_main.xml'],
    );

    const overlayData = buildEffectiveOverlayData(baseData, [], overlay);
    assert.equal(overlayData.data?.resources[0].value, 'Updated Hero');

    const updated = recompileSubtreeIncremental({
      previousResult: initial.result,
      screen,
      rawXml: overlay.editsByPath['res/layout/activity_main.xml'],
      resources: overlayData.data?.resources ?? [],
      profile: DEFAULT_DEVICE_PROFILE,
    });
    assert.equal(updated.isIncremental, true);
    assert.ok(updated.reusedSubtreeCount > 0 || updated.updatedSubtreeCount > 0);

    // Malformed edit emits diagnostic while stale-job controller cancels superseded work
    const parseErrs = validateLiveXmlEdit('res/layout/activity_main.xml', '<Broken>');
    assert.equal(parseErrs.length, 1);
    const jobs = createStaleJobController();
    const oldJob = jobs.startNextJob();
    jobs.startNextJob();
    assert.equal(oldJob.signal.aborted, true);

    // Undo and revert-all restore exact baseline
    overlay = undoWorkingCopyEdit(overlay, 'res/layout/activity_main.xml');
    overlay = revertAllWorkingCopyEdits(overlay);
    assert.deepEqual(overlay.dirtyPaths, []);
    assert.equal(JSON.stringify(baseData), baselineSnapshot);

    // Workspace layout & rebuild guardrails stay consistent
    const clamped = clampWorkspacePaneWidths({ leftPx: 300, rightPx: 360 }, 1440);
    assert.match(buildSplitGridTemplate(clamped), /minmax\(360px, 1fr\)/);

    const guardrails = evaluateRebuildGuardrails({
      packageName: 'com.example.final',
      originalApkSha256: 'c'.repeat(64),
      originalApkName: 'final.apk',
      dirtyOrEditedPaths: ['res/layout/activity_main.xml'],
      workingRevisionNumber: 1,
      splitCount: 1,
      allSplitsValidated: true,
      minSdk: 24,
      targetSdk: 35,
      deviceApiLevel: 35,
      originalCertSha256: 'c'.repeat(64),
      candidateCertSha256: null,
      hasPreviousArtifact: true,
      isNativeHost: false,
      hasExternalRebuildService: false,
    });
    assert.equal(guardrails.originalApkImmutable, true);
    assert.equal(guardrails.canProceedWithRebuild, false);
    assert.equal(mapRawExecutionErrorToCode('ACTIVITY_NOT_EXPORTED'), 'LAUNCH_FAILED');
  });
});

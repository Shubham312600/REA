import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { SubScreenTopBar } from '../components/WorkstationUI';
import {
  AccessibilityStatusPanel,
  CapabilityMatrixPanel,
  ConsentConfirmationDialog,
  ExecutionModeSelector,
  PreflightSummaryCard,
  RedactedLogViewer,
  ScreenCaptureControlBar,
  SessionTimelinePanel,
  ShizukuStatusPanel,
  TargetAppBindingCard,
} from '../components/localExecution';
import { useAppState } from '../state/AppStateContext';
import { CAPABILITY_IDS, type CapabilityDescriptor, type ExecutionMode } from '../features/localExecution/executionContracts';
import { resolveCapabilityMatrix } from '../features/localExecution/capabilityResolver';
import {
  buildAuthoritativeCapabilityReport,
  deriveShizukuLifecycleState,
  sanitizePluginDiagnosticsReport,
  type ExecutionModeTier,
} from '../features/localExecution/androidReliability';
import { buildConsentPrompt, type ConsentPrompt } from '../features/localExecution/executionCoordinator';
import { localExecutionSessionStore } from '../features/localExecution/executionSessionStore';
import {
  evaluateResourcePolicy,
  type DeviceResourceSnapshot,
} from '../features/localExecution/resourcePolicy';
import { validateBoundTargetApp, type BoundTargetApp } from '../features/localExecution/targetAppBinding';
import { BuildStudioPanel } from '../components/apkBuild';
import { WarRoomApiClient } from '../features/ai/multiAgent/warRoomClient';
import { SegmentedControl } from '../ui/primitives';
import { getActiveNativeProvider } from '../core/providers';
import { APP_BUILD_INFO } from '../core/security';

const UNAVAILABLE_RESOURCE_SNAPSHOT: DeviceResourceSnapshot = {
  sdkInt: null,
  deviceTotalMemBytes: null,
  deviceAvailableMemBytes: null,
  deviceLowMemory: false,
  appJvmHeapUsedBytes: null,
  appJvmHeapMaxBytes: null,
  appProcessPssBytes: null,
  appProcessRssBytes: null,
  freeInternalStorageBytes: null,
  totalInternalStorageBytes: null,
  stagingBytes: 0,
  captureBytes: 0,
  workspaceBytes: 0,
  thermalStatusLabel: 'UNKNOWN',
  batteryPercent: null,
  batteryCharging: null,
  batteryTemperatureCelsius: null,
  evidenceType: 'UNAVAILABLE',
};

export function LocalExecutionScreen({ projectId }: { projectId?: string }) {
  const { goBack, selectedProject, projects, showSnackbar } = useAppState();
  const storeSnap = useSyncExternalStore(
    localExecutionSessionStore.subscribe,
    localExecutionSessionStore.getSnapshot,
    localExecutionSessionStore.getSnapshot,
  );

  const bridgeAvailable = useMemo(() => {
    try {
      return getActiveNativeProvider().kind !== 'BROWSER_ONLY';
    } catch {
      return false;
    }
  }, []);

  const linkedProject = useMemo(() => {
    if (projectId) return projects.find((p) => p.id === projectId) ?? selectedProject;
    return selectedProject;
  }, [projectId, projects, selectedProject]);

  const [requestedMode, setRequestedMode] = useState<ExecutionMode>(storeSnap.activeMode);
  const [rootModeConfirmed, setRootModeConfirmed] = useState(false);
  const [binding, setBinding] = useState<BoundTargetApp | null>(null);
  const [capabilities, setCapabilities] = useState<ReadonlyArray<CapabilityDescriptor>>([]);
  const [effectiveMode, setEffectiveMode] = useState<ExecutionMode>('STANDARD');
  const [modeTier, setModeTier] = useState<ExecutionModeTier>('STANDARD_ANDROID');
  const [pendingConsent, setPendingConsent] = useState<ConsentPrompt | null>(null);
  const [pendingSwitchPackage, setPendingSwitchPackage] = useState<string | null>(null);
  const [lastCheckedIso, setLastCheckedIso] = useState<string | null>(null);
  const [section, setSection] = useState<'execution' | 'build'>('execution');
  const sessionStartedRef = useRef(false);

  const resourceSnapshot = UNAVAILABLE_RESOURCE_SNAPSHOT;
  const resourceEvaluation = useMemo(
    () => evaluateResourcePolicy(resourceSnapshot),
    [resourceSnapshot],
  );

  const refreshMatrix = useCallback(
    async (mode: ExecutionMode, rootConfirmed: boolean, targetPkg: string | null) => {
      const checkedAt = new Date().toISOString();
      const matrix = await resolveCapabilityMatrix({
        requestedMode: mode,
        rootModeConfirmed: rootConfirmed,
        highRiskEnabled: false,
        androidSdk: null,
        standardProvider: null,
        shizukuProvider: null,
        packageInstallerAvailable: null,
        unknownSourcesAllowed: null,
        accessibilityEnabled: bridgeAvailable ? false : null,
        mediaProjectionGranted: bridgeAvailable ? false : null,
        selectedTargetPackage: targetPkg,
        nowIso: checkedAt,
      });
      const authReport = buildAuthoritativeCapabilityReport({
        matrix,
        shizuku: deriveShizukuLifecycleState({ bridgeAvailable, status: null, nowIso: checkedAt }),
        pluginDiagnostics: sanitizePluginDiagnosticsReport({
          androidApiLevel: null,
          appVersion: `${APP_BUILD_INFO.versionName} (${APP_BUILD_INFO.versionCode})`,
          bridgeConnected: bridgeAvailable,
          checkedAtIso: checkedAt,
          plugins: [],
        }),
        generatedAtIso: checkedAt,
      });
      setEffectiveMode(matrix.effectiveMode);
      setModeTier(authReport.modeTier);
      setCapabilities(CAPABILITY_IDS.map((id) => matrix.capabilities[id]));
      setLastCheckedIso(checkedAt);
    },
    [bridgeAvailable],
  );

  useEffect(() => {
    void refreshMatrix(requestedMode, rootModeConfirmed, binding?.packageName ?? null);
  }, [requestedMode, rootModeConfirmed, binding?.packageName, refreshMatrix]);

  const ensureSession = useCallback(
    (targetPkg?: string | null) => {
      if (localExecutionSessionStore.hasActiveSession() || sessionStartedRef.current) return;
      sessionStartedRef.current = true;
      localExecutionSessionStore.startSession({
        sessionId: `les_${Date.now()}`,
        projectId: linkedProject?.id ?? null,
        mode: requestedMode,
        targetApp: targetPkg
          ? {
              packageName: targetPkg,
              label: targetPkg,
              versionName: null,
              versionCode: null,
              signingCertSha256: null,
              hasLauncherActivity: false,
            }
          : null,
      });
    },
    [linkedProject?.id, requestedMode],
  );

  const handleSelectMode = (mode: ExecutionMode) => {
    setRequestedMode(mode);
    if (mode !== 'SHIZUKU_ROOT') {
      setRootModeConfirmed(false);
    }
    localExecutionSessionStore.setMode(mode);
    localExecutionSessionStore.appendLog({
      level: 'I',
      tag: 'MODE',
      message: `Requested execution mode set to ${mode}. Effective mode resolves to ${bridgeAvailable ? mode : 'STANDARD (browser sandbox)'}.`,
      evidenceType: bridgeAvailable ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
    });
  };

  const applyBinding = (pkg: string) => {
    const validated = validateBoundTargetApp({
      packageName: pkg,
      versionName: 'unknown',
      versionCode: 0,
      signingCertSha256s: [],
      launchable: false,
    });
    if (!validated.ok) {
      localExecutionSessionStore.appendLog({
        level: 'W',
        tag: 'TARGET',
        message: validated.safeMessage,
        evidenceType: 'UNAVAILABLE',
      });
      return;
    }
    setBinding(validated.binding);
    ensureSession(pkg);
    localExecutionSessionStore.appendLog({
      level: 'I',
      tag: 'TARGET',
      message: `Target package bound to ${pkg}. Signer digests remain unverified in browser mode.`,
      evidenceType: bridgeAvailable ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
    });
    showSnackbar(`Bound target package ${pkg}`);
  };

  const handleBindPackage = (pkg: string) => {
    if (binding && binding.packageName !== pkg) {
      setPendingSwitchPackage(pkg);
      setPendingConsent(buildConsentPrompt('SWITCH_TARGET_PACKAGE', pkg));
      return;
    }
    applyBinding(pkg);
  };

  const handleClearBinding = () => {
    const prev = binding?.packageName;
    setBinding(null);
    if (prev) {
      localExecutionSessionStore.appendLog({
        level: 'I',
        tag: 'TARGET',
        message: `Cleared target package binding (${prev}).`,
        evidenceType: 'OBSERVED_DEVICE',
      });
      showSnackbar('Target package binding cleared');
    }
  };

  const handleRefreshShizuku = () => {
    void refreshMatrix(requestedMode, rootModeConfirmed, binding?.packageName ?? null);
    ensureSession(binding?.packageName ?? null);
    localExecutionSessionStore.appendLog({
      level: 'I',
      tag: 'SHIZUKU',
      message: bridgeAvailable
        ? 'Rechecked native capability matrix.'
        : 'Browser-only host: Shizuku Binder status cannot be observed outside the Android APK.',
      evidenceType: bridgeAvailable ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
    });
    showSnackbar(bridgeAvailable ? 'Capability status refreshed' : 'Browser mode: native host unavailable');
  };

  const handleConfirmConsent = () => {
    if (!pendingConsent) return;
    const action = pendingConsent.action;
    setPendingConsent(null);

    if (action === 'ENABLE_ROOT_MODE') {
      setRootModeConfirmed(true);
      setRequestedMode('SHIZUKU_ROOT');
      localExecutionSessionStore.setMode('SHIZUKU_ROOT');
      ensureSession(binding?.packageName ?? null);
      localExecutionSessionStore.appendLog({
        level: 'W',
        tag: 'CONSENT',
        message: 'Strong confirmation granted for Shizuku Root mode (UID 0). No shell execution is enabled.',
        evidenceType: 'OBSERVED_DEVICE',
      });
      showSnackbar('Root mode confirmation recorded for this session');
      return;
    }

    if (action === 'SWITCH_TARGET_PACKAGE' && pendingSwitchPackage) {
      const nextPkg = pendingSwitchPackage;
      setPendingSwitchPackage(null);
      applyBinding(nextPkg);
      return;
    }

    if (action === 'START_SCREEN_CAPTURE') {
      ensureSession(binding?.packageName ?? null);
      localExecutionSessionStore.appendLog({
        level: 'I',
        tag: 'CAPTURE',
        message: bridgeAvailable
          ? 'MediaProjection consent dialog confirmed; waiting for Android OS permission.'
          : 'Consent flow previewed. Live MediaProjection capture requires the Android APK.',
        evidenceType: bridgeAvailable ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
      });
      showSnackbar(bridgeAvailable ? 'Awaiting OS MediaProjection grant' : 'Capture consent previewed');
      return;
    }

    if (action === 'ENABLE_ACCESSIBILITY') {
      ensureSession(binding?.packageName ?? null);
      localExecutionSessionStore.appendLog({
        level: 'I',
        tag: 'A11Y',
        message: 'Accessibility helper setup reviewed. Users must enable the service manually in Android Settings.',
        evidenceType: bridgeAvailable ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
      });
      showSnackbar('Accessibility setup guidance acknowledged');
    }
  };

  const handleExportLogsJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      hostEnvironment: bridgeAvailable ? 'ANDROID_NATIVE' : 'BROWSER_SANDBOX',
      requestedMode,
      effectiveMode,
      targetPackage: binding?.packageName ?? null,
      logs: storeSnap.logs,
      droppedLogs: storeSnap.bufferStats.droppedLogs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `rea-local-execution-logs-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
    showSnackbar('Redacted session logs exported');
  };

  const subtitle = linkedProject
    ? `${linkedProject.name} · ${bridgeAvailable ? 'Android Host' : 'Browser Sandbox'}`
    : bridgeAvailable
      ? 'Android Native Host · Least-Privilege Engine'
      : 'Browser Sandbox · Live device bridges unavailable';

  return (
    <div className="w-full min-h-full flex flex-col bg-canvas">
      <SubScreenTopBar
        title="Local Execution"
        subtitle={subtitle}
        onBack={goBack}
        actions={
          <span className="hidden sm:inline font-mono-code text-[11px] text-ink-secondary tabular-nums whitespace-nowrap">
            {lastCheckedIso ? `Checked ${lastCheckedIso.slice(11, 19)} UTC` : 'Checking…'}
          </span>
        }
      />

      <div className="rea-enter w-full max-w-6xl mx-auto px-4 py-5 flex flex-col gap-4 pb-20">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl<'execution' | 'build'>
            ariaLabel="Local execution and build studio section"
            value={section}
            onChange={setSection}
            options={[
              { value: 'execution', label: 'Device Execution' },
              { value: 'build', label: 'Build Studio' },
            ]}
          />
          <span className="font-mono-code text-[11px] text-ink-secondary tabular-nums whitespace-nowrap">
            {section === 'build'
              ? bridgeAvailable
                ? 'Host: android'
                : 'Host: web sandbox'
              : `Effective mode: ${effectiveMode} · Tier: ${modeTier}`}
          </span>
        </div>

        {section === 'build' ? (
          <BuildStudioPanel
            project={
              linkedProject
                ? {
                    projectId: linkedProject.id,
                    projectName: linkedProject.name,
                    packageName: linkedProject.packageNameHint ?? null,
                    sourceApkSha256: linkedProject.fileMetadata.sha256Hex ?? null,
                    apkBytes: linkedProject.fileMetadata.byteSize,
                    dexCount: linkedProject.dexCount,
                    editCount: 0,
                    isSplitSet: linkedProject.splitCount > 0,
                    targetSdkVersion: linkedProject.targetSdkVersion,
                    revisionIds: [],
                  }
                : null
            }
            bridgeAvailable={bridgeAvailable}
            platform={bridgeAvailable ? 'android' : 'web'}
            sdkInt={resourceSnapshot.sdkInt}
            onSendWarRoomEvent={async (jobRecord, rawFailureLog) => {
              const targetProjectId = linkedProject?.id ?? jobRecord.projectId;
              const client = new WarRoomApiClient();
              const res = await client.ingestBuildEvent({
                projectId: targetProjectId,
                job: jobRecord as unknown as Record<string, unknown>,
                rawFailureLog,
              });
              return res.result.summary;
            }}
            onNotify={showSnackbar}
          />
        ) : (
        <>
        <div
          role="note"
          className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low px-4 py-3 text-xs text-ink-secondary flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            {bridgeAvailable
              ? 'Running on Android native host. Privileged actions stay allowlisted and require explicit confirmation.'
              : 'Running in a browser sandbox. Shizuku, MediaProjection, Accessibility, and live device telemetry cannot execute here and are reported honestly as unavailable.'}
          </span>
          <span className="font-mono-code text-ink-primary tabular-nums break-words">
            Effective mode: {effectiveMode} · Tier: {modeTier}
          </span>
        </div>

        <ExecutionModeSelector
          activeMode={requestedMode}
          rootModeConfirmed={rootModeConfirmed}
          onSelectMode={handleSelectMode}
          onRequestRootMode={() =>
            setPendingConsent(buildConsentPrompt('ENABLE_ROOT_MODE', binding?.packageName ?? null))
          }
        />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <ShizukuStatusPanel
            status={null}
            bridgeAvailable={bridgeAvailable}
            onRefresh={handleRefreshShizuku}
          />
          <TargetAppBindingCard
            binding={binding}
            onBindPackage={handleBindPackage}
            onClearBinding={handleClearBinding}
          />
        </div>

        <PreflightSummaryCard snapshot={resourceSnapshot} evaluation={resourceEvaluation} />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <AccessibilityStatusPanel
            enabled={false}
            targetPackage={binding?.packageName ?? null}
            bridgeAvailable={bridgeAvailable}
            onRequestEnableInfo={() =>
              setPendingConsent(buildConsentPrompt('ENABLE_ACCESSIBILITY', binding?.packageName ?? null))
            }
          />
          <ScreenCaptureControlBar
            active={storeSnap.session?.screenCaptureActive ?? false}
            elapsedMs={0}
            capturedBytes={0}
            bridgeAvailable={bridgeAvailable}
            allowNewCapture={resourceEvaluation.allowNewCapture}
            onRequestConsent={() =>
              setPendingConsent(buildConsentPrompt('START_SCREEN_CAPTURE', binding?.packageName ?? null))
            }
            onStopCapture={() => {
              if (localExecutionSessionStore.hasActiveSession()) {
                localExecutionSessionStore.setScreenCaptureActive(false);
              }
            }}
          />
        </div>

        <CapabilityMatrixPanel capabilities={capabilities} />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <SessionTimelinePanel
            events={storeSnap.timeline}
            droppedCount={storeSnap.bufferStats.droppedTimeline}
          />
          <RedactedLogViewer
            logs={storeSnap.logs}
            droppedCount={storeSnap.bufferStats.droppedLogs}
            onClearLogs={() => localExecutionSessionStore.clearLogs()}
            onExportJson={handleExportLogsJson}
          />
        </div>
        </>
        )}
      </div>

      <ConsentConfirmationDialog
        prompt={pendingConsent}
        onConfirm={handleConfirmConsent}
        onCancel={() => {
          setPendingConsent(null);
          setPendingSwitchPackage(null);
        }}
      />
    </div>
  );
}

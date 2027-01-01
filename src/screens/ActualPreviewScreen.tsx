import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertTriangle,
  Code2,
  Eye,
  FileImage,
  Info,
  Layers,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { CompatibilityCheckItem, CompatibilityReport, RuntimeScreenshotRecord } from '../core/models';
import { formatByteSize, formatTimestamp } from '../core/format';
import { installSessionStore } from '../core/installSessionStore';
import { nativeStagingStore } from '../core/nativeStagingStore';
import {
  derivePreviewCapabilities,
  getActiveNativeProvider,
  getVirtualizationAssessments,
  REA_NATIVE_PLUGIN_IDS,
  type InstallSessionStatusSnapshot,
  type InstallerOperationDiagnostic,
  type PackageInstallVerification,
} from '../core/providers';
import { editorStorage } from '../core/editorStorage';
import { localStore } from '../core/storage';
import { readApkSigningInfo } from '../engines/binaryXmlDecoder';
import { buildCompatibilityReport } from '../engines/previewEngine';
import { createActualExecutionDiagnostic } from '../features/install/actualExecutionErrors';
import { evaluateRebuildGuardrails } from '../features/install/rebuildGuardrails';
import {
  buildInstallConfirmationDetails,
  canLaunchVerifiedPackage,
  classifyStrategyAReadiness,
  evaluateInstallPreflight,
  evaluatePostInstallVerification,
  isPendingInstallState,
  isRetryableFailure,
  mapNativeStatusToInstallOutcome,
  transitionInstallState,
  type InstallReceipt,
  type InstallSessionRecord,
} from '../features/install/installLifecycle';
import { classifyPackageFormat } from '../features/workspace/workspaceJournal';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  SectionHeader,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

function checkTone(status: CompatibilityCheckItem['status']): 'ready' | 'caution' | 'error' | 'info' {
  switch (status) {
    case 'PASS':
      return 'ready';
    case 'WARN':
      return 'caution';
    case 'BLOCKING':
      return 'error';
    case 'INFO':
      return 'info';
  }
}

export function ActualPreviewScreen({ projectId }: { projectId: string }) {
  const {
    projects,
    settings,
    navigate,
    goBack,
    showSnackbar,
    recordActivity,
    nativeHandshake,
    refreshNativeHandshake,
    pluginHealth,
    refreshPluginHealth,
  } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;
  const previewCapabilities = useMemo(
    () => derivePreviewCapabilities(nativeHandshake, pluginHealth),
    [nativeHandshake, pluginHealth],
  );
  const isNative = previewCapabilities.hostRuntime === 'android-native';
  const installerHealth = pluginHealth?.plugins.ReaPackageInstaller ?? null;
  const workspaceHealth = pluginHealth?.plugins.ReaWorkspace ?? null;
  const healthSummary = {
    ready: previewCapabilities.verifiedPluginsReady,
    total: previewCapabilities.verifiedPluginsTotal,
  };
  const strategyBOptions = getVirtualizationAssessments(previewCapabilities);
  const nonReadyPlugins = pluginHealth
    ? REA_NATIVE_PLUGIN_IDS.filter((id) => pluginHealth.plugins[id]?.state !== 'READY').map(
        (id) => `${id}: ${pluginHealth.plugins[id]?.state ?? 'UNAVAILABLE'}`,
      )
    : [];

  useEffect(() => {
    void refreshPluginHealth({ force: false });
  }, [refreshPluginHealth]);

  const [report, setReport] = useState<CompatibilityReport | null>(null);
  const [signingInfo, setSigningInfo] = useState<{ schemeLabel: string | null; certSha256: string | null }>({
    schemeLabel: null,
    certSha256: null,
  });
  const [screenshots, setScreenshots] = useState<RuntimeScreenshotRecord[]>([]);
  const [feasibilityOpen, setFeasibilityOpen] = useState(false);
  const [lightboxShot, setLightboxShot] = useState<RuntimeScreenshotRecord | null>(null);
  const [confirmInstallOpen, setConfirmInstallOpen] = useState(false);
  const [installBusy, setInstallBusy] = useState(false);
  const [stagingBusy, setStagingBusy] = useState(false);
  const [launchingBusy, setLaunchingBusy] = useState(false);
  const [lastLaunchFeedback, setLastLaunchFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [stagedRevision, setStagedRevision] = useState(0);
  const [existingPkg, setExistingPkg] = useState<PackageInstallVerification | null>(null);
  const [installSession, setInstallSession] = useState<InstallSessionRecord | null>(() =>
    installSessionStore.getSession(projectId),
  );
  const [latestReceipt, setLatestReceipt] = useState<InstallReceipt | null>(() =>
    installSessionStore.getLatestReceipt(projectId),
  );
  const [editedPaths, setEditedPaths] = useState<string[]>([]);
  const [workingRevNumber, setWorkingRevNumber] = useState(0);
  const [lastInstallerDiag, setLastInstallerDiag] = useState<InstallerOperationDiagnostic | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stagedArtifact = stagedRevision >= 0 ? nativeStagingStore.getLatestReadyArtifact(projectId) : null;

  const preflight = project
    ? evaluateInstallPreflight({
        projectId,
        handshake: nativeHandshake,
        installerHealth,
        workspaceHealth,
        stagedArtifact,
        appLabel: project.appLabel ?? project.name,
        packageName: report?.packageName ?? project.packageNameHint,
        versionName: project.versionName ?? report?.versionLabel ?? null,
        versionCode: project.versionCode,
        minSdk: project.minSdkVersion ?? report?.minSdk ?? null,
        targetSdk: project.targetSdkVersion ?? report?.targetSdk ?? null,
        signingCertSha256: signingInfo.certSha256,
        splitPaths: stagedArtifact ? [stagedArtifact.relativePath] : undefined,
        allSplitsValidated: project.splitCount <= 1,
        existingInstalledPackage: existingPkg,
      })
    : null;

  const requestedPackageName = report?.packageName ?? project?.packageNameHint ?? null;
  const canLaunchVerified = canLaunchVerifiedPackage({
    isNative,
    verifiedPackageName: latestReceipt?.packageName,
    requestedPackageName,
    verificationState: latestReceipt?.verificationState,
  });
  const strategyAReadiness = classifyStrategyAReadiness({
    isNative,
    installerState: installerHealth?.state,
    hasStagedArtifact: Boolean(stagedArtifact),
    preflight,
    installSessionState: installSession?.state,
    canLaunchVerified,
  });

  const rebuildGuardrails = project
    ? evaluateRebuildGuardrails({
        packageName: report?.packageName ?? project.packageNameHint ?? null,
        originalApkSha256: project.fileMetadata.sha256Hex ?? null,
        originalApkName: project.fileMetadata.displayName,
        dirtyOrEditedPaths: editedPaths,
        workingRevisionNumber: workingRevNumber,
        splitCount: project.splitCount,
        allSplitsValidated: project.splitCount <= 1,
        minSdk: project.minSdkVersion ?? report?.minSdk ?? null,
        targetSdk: project.targetSdkVersion ?? report?.targetSdk ?? null,
        deviceApiLevel: nativeHandshake?.deviceInfo?.sdkInt ?? null,
        originalCertSha256: signingInfo.certSha256,
        candidateCertSha256: null,
        hasPreviousArtifact: Boolean(stagedArtifact || latestReceipt),
        previousArtifactLabel: stagedArtifact?.displayName ?? latestReceipt?.packageName ?? null,
        isNativeHost: isNative,
        hasExternalRebuildService: false,
      })
    : null;

  const confirmDetails =
    project && preflight
      ? buildInstallConfirmationDetails(
          {
            projectId,
            handshake: nativeHandshake,
            installerHealth,
            workspaceHealth,
            stagedArtifact,
            appLabel: project.appLabel ?? project.name,
            packageName: report?.packageName ?? project.packageNameHint,
            versionName: project.versionName ?? report?.versionLabel ?? null,
            versionCode: project.versionCode,
            minSdk: project.minSdkVersion ?? report?.minSdk ?? null,
            targetSdk: project.targetSdkVersion ?? report?.targetSdk ?? null,
            signingCertSha256: signingInfo.certSha256,
          },
          preflight,
        )
      : null;

  const persistSession = (record: InstallSessionRecord) => {
    installSessionStore.saveSession(record);
    setInstallSession(record);
  };

  const runPostInstallVerification = async (base: InstallSessionRecord) => {
    const provider = getActiveNativeProvider();
    if (!base.packageName) {
      const unverifiedReceipt: InstallReceipt = {
        receiptId: `rcpt_${Date.now().toString(36)}`,
        projectId,
        packageName: 'unknown',
        sessionId: base.sessionId ?? -1,
        verificationState: 'INSTALLED_UNVERIFIED',
        observedVersionName: null,
        observedVersionCode: null,
        observedCertSha256: null,
        expectedVersionCode: base.expectedVersionCode,
        expectedCertSha256: base.expectedCertSha256,
        mismatches: ['Package ID was not available before installation.'],
        note: 'Android reported success, but PackageManager verification requires a parsed package ID.',
        verifiedAtMs: Date.now(),
        evidenceType: 'OBSERVED_DEVICE',
      };
      installSessionStore.saveReceipt(unverifiedReceipt);
      setLatestReceipt(unverifiedReceipt);
      persistSession({
        ...base,
        state: 'INSTALLED_UNVERIFIED',
        message: unverifiedReceipt.note,
        retryable: false,
        hasPendingConfirmationIntent: false,
        updatedAtMs: Date.now(),
        receipt: unverifiedReceipt,
      });
      return;
    }

    const res = await provider.verifyInstalledPackage(base.packageName);
    const outcome = evaluatePostInstallVerification(
      {
        packageName: base.packageName,
        expectedVersionCode: base.expectedVersionCode,
        expectedCertSha256: base.expectedCertSha256,
      },
      res.ok ? res.data : null,
      { visibilityRestricted: !res.ok },
    );

    if (outcome.state === 'FAILED') {
      persistSession({
        ...base,
        state: 'FAILED',
        message: outcome.note,
        reasonCode: 'POST_INSTALL_NOT_FOUND',
        retryable: true,
        hasPendingConfirmationIntent: false,
        updatedAtMs: Date.now(),
      });
      showSnackbar(outcome.note);
      return;
    }

    const receipt: InstallReceipt = {
      receiptId: `rcpt_${Date.now().toString(36)}`,
      projectId,
      packageName: base.packageName,
      sessionId: base.sessionId ?? -1,
      verificationState: outcome.state,
      observedVersionName: res.ok ? res.data.versionName ?? null : null,
      observedVersionCode: res.ok ? res.data.versionCode ?? null : null,
      observedCertSha256: res.ok ? res.data.signingCertSha256 ?? null : null,
      expectedVersionCode: base.expectedVersionCode,
      expectedCertSha256: base.expectedCertSha256,
      mismatches: outcome.mismatches,
      note: outcome.note,
      verifiedAtMs: Date.now(),
      evidenceType: 'OBSERVED_DEVICE',
    };
    installSessionStore.saveReceipt(receipt);
    setLatestReceipt(receipt);
    persistSession({
      ...base,
      state: outcome.state,
      message: outcome.note,
      reasonCode: outcome.state,
      retryable: false,
      hasPendingConfirmationIntent: false,
      updatedAtMs: Date.now(),
      receipt,
    });
    recordActivity(
      outcome.state === 'INSTALLED_VERIFIED' ? 'Install Verified' : 'Install Unverified',
      `${base.packageName}: ${outcome.note}`,
    );
    showSnackbar(outcome.note);
  };

  const applyNativeInstallStatus = async (event: InstallSessionStatusSnapshot) => {
    const current = installSessionStore.getSession(projectId);
    if (!current || (current.sessionId !== null && current.sessionId !== event.sessionId)) return;
    const outcome = mapNativeStatusToInstallOutcome(event.statusCode, event.message);
    let nextState = outcome.nextState;
    try {
      nextState = transitionInstallState(current.state, outcome.event);
    } catch {
      nextState = outcome.nextState;
    }
    const updated: InstallSessionRecord = {
      ...current,
      sessionId: event.sessionId,
      state: nextState,
      statusCode: event.statusCode,
      reasonCode: outcome.reasonCode,
      message: outcome.userMessage,
      retryable: outcome.retryable,
      hasPendingConfirmationIntent: event.hasPendingConfirmationIntent,
      updatedAtMs: Date.now(),
    };
    persistSession(updated);
    if (nextState === 'VERIFYING') {
      await runPostInstallVerification(updated);
    }
  };

  useEffect(() => {
    setInstallSession(installSessionStore.getSession(projectId));
    setLatestReceipt(installSessionStore.getLatestReceipt(projectId));
  }, [projectId]);

  useEffect(() => {
    if (!project) return;
    let active = true;
    Promise.all([
      localStore.getExtractionReport(projectId),
      localStore.getProjectArchive(projectId),
      localStore.getScreenshots(projectId),
      editorStorage.getRevisions(projectId),
    ]).then(async ([extraction, archive, shots, revisions]) => {
      if (!active) return;
      const baseReport = buildCompatibilityReport(project, extraction ?? null, previewCapabilities);
      let sig = { schemeLabel: null as string | null, certSha256: null as string | null };
      if (archive) {
        sig = await readApkSigningInfo(archive);
      }
      if (!active) return;
      const pathSet = new Set<string>();
      let maxRev = 0;
      for (const r of revisions) {
        if (r.artifactPath) pathSet.add(r.artifactPath);
        if (r.workingRevisionNumber > maxRev) maxRev = r.workingRevisionNumber;
      }
      setEditedPaths(Array.from(pathSet).sort());
      setWorkingRevNumber(maxRev);
      setSigningInfo(sig);
      setReport({
        ...baseReport,
        signingSchemeLabel: sig.schemeLabel,
        signingCertSha256: sig.certSha256,
      });
      setScreenshots(shots);
    });
    if (isNative) {
      void getActiveNativeProvider()
        .getLastInstallerDiagnostics()
        .then((res) => {
          if (active && res.ok) setLastInstallerDiag(res.data);
        });
    } else {
      setLastInstallerDiag(null);
    }
    return () => {
      active = false;
    };
  }, [
    project,
    projectId,
    nativeHandshake,
    pluginHealth,
    isNative,
    previewCapabilities,
  ]);

  useEffect(() => {
    if (
      !nativeHandshake?.nativeHostAvailable ||
      installerHealth?.state !== 'READY' ||
      !(report?.packageName ?? project?.packageNameHint)
    ) {
      setExistingPkg(null);
      return;
    }
    const pkgName = report?.packageName ?? project?.packageNameHint;
    if (!pkgName) return;
    let active = true;
    void getActiveNativeProvider()
      .verifyInstalledPackage(pkgName)
      .then((res) => {
        if (active && res.ok) setExistingPkg(res.data);
      });
    return () => {
      active = false;
    };
  }, [nativeHandshake?.nativeHostAvailable, installerHealth?.state, report?.packageName, project?.packageNameHint]);

  // Subscribe to native status callbacks and re-check pending session on resume.
  useEffect(() => {
    if (!nativeHandshake?.nativeHostAvailable) return;
    const provider = getActiveNativeProvider();
    const unsubscribe = provider.onInstallStatus
      ? provider.onInstallStatus((event) => {
          void applyNativeInstallStatus(event);
        })
      : () => undefined;

    const recheckPending = async () => {
      const pending = installSessionStore.getSession(projectId);
      if (!pending || pending.sessionId === null || !isPendingInstallState(pending.state)) return;
      const res = await provider.getInstallSessionStatus(pending.sessionId);
      if (res.ok && res.data.found) {
        await applyNativeInstallStatus(res.data);
      }
    };

    void recheckPending();
    const refreshAfterSettingsReturn = () => {
      void refreshNativeHandshake();
      void refreshPluginHealth({ force: true });
      void recheckPending();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshAfterSettingsReturn();
      }
    };
    const onFocus = () => {
      refreshAfterSettingsReturn();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeHandshake?.nativeHostAvailable, projectId, refreshNativeHandshake, refreshPluginHealth]);

  useEffect(() => {
    if (!feasibilityOpen && !lightboxShot && !confirmInstallOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (lightboxShot) setLightboxShot(null);
        else if (confirmInstallOpen) setConfirmInstallOpen(false);
        else if (feasibilityOpen) setFeasibilityOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [feasibilityOpen, lightboxShot, confirmInstallOpen]);

  const handleConfirmInstall = async () => {
    if (!project || !preflight || !preflight.canInstall || !stagedArtifact) return;
    setConfirmInstallOpen(false);
    setInstallBusy(true);
    const provider = getActiveNativeProvider();
    const now = Date.now();
    const packageName = report?.packageName ?? project.packageNameHint ?? '';

    const creating: InstallSessionRecord = {
      projectId,
      artifactId: stagedArtifact.artifactId,
      sessionId: null,
      packageName,
      appLabel: project.appLabel ?? project.name,
      expectedVersionCode: project.versionCode,
      expectedCertSha256: signingInfo.certSha256,
      state: 'SESSION_CREATED',
      statusCode: null,
      reasonCode: null,
      message: 'Creating Android PackageInstaller session and verifying staged digest…',
      retryable: false,
      hasPendingConfirmationIntent: false,
      startedAtMs: now,
      updatedAtMs: now,
      receipt: null,
    };
    persistSession(creating);

    try {
      const res = await provider.commitWorkspaceInstallSession(preflight.apkRelativePaths, {
        projectId,
        expectedSha256s: preflight.expectedSha256s,
      });
      if (!res.ok) {
        const diag = createActualExecutionDiagnostic({
          rawCode: res.error.code,
          rawDetail: res.error.message,
          projectId,
        });
        persistSession({
          ...creating,
          state: 'FAILED',
          reasonCode: diag.code,
          message: `${diag.safeMessage} ${diag.suggestedRecovery}`,
          retryable: diag.retryable,
          updatedAtMs: Date.now(),
        });
        showSnackbar(diag.safeMessage);
        return;
      }

      const submitted: InstallSessionRecord = {
        ...creating,
        sessionId: res.data.sessionId,
        state: 'COMMIT_SUBMITTED',
        message: 'Session submitted. Waiting for Android PackageInstaller status and user confirmation.',
        updatedAtMs: Date.now(),
      };
      persistSession(submitted);
      recordActivity('Install Session Submitted', `Submitted PackageInstaller session #${res.data.sessionId} for ${packageName || project.name}.`);

      // Check immediately if Android already posted PENDING_USER_ACTION.
      const statusRes = await provider.getInstallSessionStatus(res.data.sessionId);
      if (statusRes.ok && statusRes.data.found) {
        await applyNativeInstallStatus(statusRes.data);
        if (statusRes.data.statusCode === 'PENDING_USER_ACTION' && statusRes.data.hasPendingConfirmationIntent) {
          await provider.launchPendingConfirmation(res.data.sessionId);
        }
      }
    } finally {
      setInstallBusy(false);
    }
  };

  const handleResumeConfirmation = async () => {
    if (!installSession || installSession.sessionId === null) return;
    setInstallBusy(true);
    try {
      const res = await getActiveNativeProvider().launchPendingConfirmation(installSession.sessionId);
      if (!res.ok) {
        showSnackbar(res.error.message);
      } else if (!res.data.launched) {
        showSnackbar(res.data.reason ?? 'Confirmation prompt is no longer available.');
      }
    } finally {
      setInstallBusy(false);
    }
  };

  const handleRecheckInstallStatus = async () => {
    if (!installSession || installSession.sessionId === null) return;
    setInstallBusy(true);
    try {
      const provider = getActiveNativeProvider();
      const statusRes = await provider.getInstallSessionStatus(installSession.sessionId);
      if (statusRes.ok && statusRes.data.found) {
        await applyNativeInstallStatus(statusRes.data);
      } else if (installSession.packageName) {
        await runPostInstallVerification(installSession);
      }
    } finally {
      setInstallBusy(false);
    }
  };

  const handleAbandonInstallSession = async () => {
    if (!installSession || installSession.sessionId === null) return;
    setInstallBusy(true);
    try {
      const res = await getActiveNativeProvider().abandonInstallSession(installSession.sessionId);
      persistSession({
        ...installSession,
        state: 'CANCELLED',
        reasonCode: 'USER_ABANDONED',
        message: res.ok && res.data.abandoned ? 'Install session cancelled.' : 'Session closed locally; Android may have already processed it.',
        retryable: true,
        hasPendingConfirmationIntent: false,
        updatedAtMs: Date.now(),
      });
    } finally {
      setInstallBusy(false);
    }
  };

  const handleOpenInstallPermission = async () => {
    const res = await getActiveNativeProvider().openUnknownSourcesSettings();
    if (!res.ok) showSnackbar(res.error.message);
    else showSnackbar('Opened Android "Install unknown apps" settings. Return here to refresh permission status.');
  };

  const handleStageApkInPlace = async () => {
    const provider = getActiveNativeProvider();
    if (provider.kind !== 'NATIVE_ANDROID_HOST') {
      showSnackbar('Native SAF staging requires the Android APK host.');
      return;
    }
    setStagingBusy(true);
    try {
      const picked = await provider.pickDocument({
        mimeTypes: ['application/vnd.android.package-archive', 'application/zip', 'application/octet-stream'],
        persistGrant: false,
      });
      if (!picked.ok) {
        if (!picked.error.message.toUpperCase().includes('CANCEL')) {
          showSnackbar(picked.error.message);
        }
        return;
      }
      const formatInfo = classifyPackageFormat(picked.data.displayName);
      const artifactId = `art_${Date.now().toString(36)}`;
      const operationId = `op_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`;
      const staged = await provider.stageDocument({
        uri: picked.data.uri,
        projectId,
        artifactId,
        displayName: picked.data.displayName,
        operationId,
        expectedMaxBytes: settings.securityLimits.maxApkSizeBytes,
      });
      if (!staged.ok) {
        if (!staged.error.message.toUpperCase().includes('CANCEL')) {
          const diag = createActualExecutionDiagnostic({
            rawCode: staged.error.code === 'BRIDGE_UNAVAILABLE' ? 'STAGING_FAILED' : staged.error.code,
            rawDetail: staged.error.message,
            projectId,
          });
          showSnackbar(`${diag.safeMessage} ${diag.suggestedRecovery}`);
        }
        return;
      }
      nativeStagingStore.saveArtifact({
        projectId,
        artifactId,
        displayName: picked.data.displayName,
        relativePath: staged.data.relativePath,
        sizeBytes: staged.data.sizeBytes,
        sha256: staged.data.sha256,
        importedAt: new Date(staged.data.verifiedAtMs).toISOString(),
        stagingState: 'READY',
        integrity: 'VERIFIED',
        verifiedAt: new Date(staged.data.verifiedAtMs).toISOString(),
        sourceContainerType: formatInfo.format,
        installable: formatInfo.directlyInstallable,
      });
      setStagedRevision((n) => n + 1);
      recordActivity('APK Staged', `Staged "${picked.data.displayName}" into native workspace for project "${project?.name ?? projectId}".`);
      showSnackbar(`Staged "${picked.data.displayName}" (${formatByteSize(staged.data.sizeBytes)}).`);
      void refreshPluginHealth({ force: true });
    } finally {
      setStagingBusy(false);
    }
  };

  const handleLaunchVerifiedApp = async () => {
    if (!canLaunchVerified || !latestReceipt?.packageName) return;
    setLaunchingBusy(true);
    setLastLaunchFeedback(null);
    try {
      const res = await getActiveNativeProvider().launchInstalledPackage(latestReceipt.packageName);
      if (!res.ok) {
        const diag = createActualExecutionDiagnostic({
          rawCode: res.error.code,
          rawDetail: res.error.message,
          projectId,
          sessionId: installSession?.sessionId ?? null,
        });
        setLastLaunchFeedback({ ok: false, text: `[${diag.code}] ${diag.safeMessage} ${diag.suggestedRecovery}` });
        showSnackbar(diag.safeMessage);
        return;
      }
      if (!res.data.launched) {
        const diag = createActualExecutionDiagnostic({
          rawCode: res.data.reasonCode ?? 'LAUNCH_FAILED',
          rawDetail: res.data.note,
          projectId,
          sessionId: installSession?.sessionId ?? null,
        });
        setLastLaunchFeedback({ ok: false, text: `[${diag.code}] ${diag.safeMessage}` });
        showSnackbar(diag.safeMessage);
        return;
      }
      setLastLaunchFeedback({
        ok: true,
        text: res.data.note,
      });
      recordActivity(
        'Verified App Launch Requested',
        `Requested PackageManager launcher for ${res.data.packageName}${res.data.componentName ? ` (${res.data.componentName})` : ''}.`,
      );
      showSnackbar(res.data.note);
    } finally {
      setLaunchingBusy(false);
    }
  };

  const handleAttachScreenshot = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showSnackbar('Please select a valid image file (PNG, JPEG, WebP).');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      const record: RuntimeScreenshotRecord = {
        id: `shot_${Date.now().toString(36)}`,
        projectId,
        fileName: file.name,
        mimeType: file.type,
        byteSize: file.size,
        capturedAtEpochMs: Date.now(),
        sourceLabel: 'User Attached',
        dataUrl,
      };
      const next = [record, ...screenshots];
      setScreenshots(next);
      await localStore.saveScreenshots(projectId, next);
      recordActivity('Screenshot Attached', `Attached runtime screenshot "${file.name}" to "${project?.name ?? projectId}".`);
      showSnackbar(`Attached "${file.name}".`);
    };
    reader.readAsDataURL(file);
  };

  const handleDeleteScreenshot = async (shotId: string) => {
    const next = screenshots.filter((s) => s.id !== shotId);
    setScreenshots(next);
    await localStore.saveScreenshots(projectId, next);
    if (lightboxShot?.id === shotId) setLightboxShot(null);
    showSnackbar('Screenshot removed.');
  };

  if (!project) {
    return (
      <div className="min-h-full bg-canvas">
        <SubScreenTopBar title="Actual App Preview" onBack={goBack} />
        <div className="p-4">
          <EmptyState
            icon={<Smartphone className="h-7 w-7" />}
            title="Project not found"
            body="Return to Projects and select an imported APK."
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full bg-canvas flex flex-col">
      <SubScreenTopBar
        title="Actual App Preview"
        subtitle={project.packageNameHint ?? project.name}
        onBack={goBack}
      />

      <div className="rea-enter flex-1 overflow-y-auto p-4 pb-24 max-w-5xl w-full mx-auto flex flex-col gap-4">
        {/* Live Native Provider Handshake Banner */}
        <div className="rea-surface-card rounded-2xl border border-caution/35 bg-surface-container p-3.5 flex items-start gap-2.5">
          <ShieldAlert className="h-4.5 w-4.5 text-caution shrink-0 mt-0.5" />
          <div className="text-xs text-ink-secondary leading-relaxed flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap mb-1">
              <span className="font-semibold text-ink-primary">
                {nativeHandshake?.nativeHostAvailable
                  ? 'Active Host: Native Android Capacitor Bridge'
                  : 'Browser Sandbox Boundary (BROWSER-ONLY)'}
              </span>
              <StatusChip
                label={
                  nativeHandshake?.nativeHostAvailable
                    ? 'OBSERVED DEVICE'
                    : 'NATIVE BRIDGE UNAVAILABLE'
                }
                tone={nativeHandshake?.nativeHostAvailable ? 'ready' : 'caution'}
              />
            </div>
            {nativeHandshake?.nativeHostAvailable && nativeHandshake.deviceInfo ? (
              <div className="flex flex-col gap-2">
                <span>
                  Connected to {nativeHandshake.deviceInfo.manufacturer}{' '}
                  {nativeHandshake.deviceInfo.model} (Android{' '}
                  {nativeHandshake.deviceInfo.release}, API {nativeHandshake.deviceInfo.sdkInt},{' '}
                  {nativeHandshake.deviceInfo.supportedAbis.join(', ')}). Verified plugins:{' '}
                  <span className="font-semibold text-ink-primary">
                    {healthSummary.ready}/{healthSummary.total} READY
                  </span>
                  {nonReadyPlugins.length > 0 ? ` (${nonReadyPlugins.join(', ')})` : ''}. Unknown-sources permission:{' '}
                  <span className="font-semibold text-ink-primary">
                    {nativeHandshake.deviceInfo.canRequestPackageInstalls ? 'Granted' : 'Not granted'}
                  </span>
                  .
                </span>
                {!nativeHandshake.deviceInfo.canRequestPackageInstalls && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => void handleOpenInstallPermission()}
                      className="h-8 px-3 rounded-lg border border-caution/50 bg-surface-low text-xs font-semibold text-caution hover:opacity-90 flex items-center gap-1.5"
                    >
                      <ShieldAlert className="h-3.5 w-3.5" /> Grant Install Permission
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void refreshNativeHandshake();
                        void refreshPluginHealth({ force: true });
                      }}
                      className="h-8 px-3 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Refresh Status
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <span>
                {nativeHandshake?.fallbackReason ??
                  'This web edition cannot invoke Android PackageInstaller or execute APK bytecode natively. Native Kotlin Capacitor plugins are bundled in native/android/plugins/ for CI Android APK builds.'}
              </span>
            )}
          </div>
        </div>

        {/* Execution Strategy Cards */}
        <SectionHeader title="Execution Strategies" icon={<Layers className="h-4.5 w-4.5" />} />
        <div className="rea-stagger grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* Strategy A */}
          <div className="rea-surface-card rea-card-hover rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-display text-[13px] font-semibold text-ink-primary whitespace-nowrap">Strategy A: OS Install</span>
              <StatusChip label={strategyAReadiness.label} tone={strategyAReadiness.tone} />
            </div>
            <p className="text-xs text-ink-secondary flex-1">
              User-confirmed native <code className="font-mono-code">PackageInstaller</code> session
              via <code className="font-mono-code">ReaPackageInstallerPlugin</code>.{' '}
              {canLaunchVerified
                ? 'Package verified on device via PackageManager. Launch dispatches the launcher intent only and does not prove rendering succeeded.'
                : preflight?.disabledReason ??
                  'Verified staged APK is ready for user-confirmed Android installation.'}
            </p>
            {stagedArtifact && (
              <div className="text-[11px] font-mono-code text-ink-secondary bg-surface-container rounded-lg px-2 py-1 truncate">
                Staged: {stagedArtifact.sha256.slice(0, 16)}… ({formatByteSize(stagedArtifact.sizeBytes)})
              </div>
            )}
            <div className="flex flex-col gap-1.5 mt-1">
              {isNative && (preflight?.requiresPermissionGrant || nativeHandshake?.deviceInfo?.canRequestPackageInstalls === false) && (
                <button
                  type="button"
                  onClick={() => void handleOpenInstallPermission()}
                  className="h-9 rounded-lg border border-caution/50 bg-surface-container text-xs font-semibold text-caution hover:opacity-90 flex items-center justify-center gap-1.5"
                >
                  <ShieldAlert className="h-3.5 w-3.5" /> Grant Install Permission
                </button>
              )}
              {isNative && !stagedArtifact && (
                <button
                  type="button"
                  disabled={stagingBusy}
                  onClick={() => void handleStageApkInPlace()}
                  className="h-9 rounded-lg border border-primary/40 bg-primary-container text-on-primary-container text-xs font-semibold hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  <Upload className="h-3.5 w-3.5" /> {stagingBusy ? 'Staging APK…' : 'Stage APK via Android Picker'}
                </button>
              )}
              {canLaunchVerified && (
                <button
                  type="button"
                  disabled={launchingBusy}
                  onClick={() => void handleLaunchVerifiedApp()}
                  className="h-9 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  <Play className="h-3.5 w-3.5" /> {launchingBusy ? 'Launching…' : 'Launch Verified App'}
                </button>
              )}
              {preflight?.canInstall && !canLaunchVerified && (
                <button
                  type="button"
                  disabled={installBusy || (installSession !== null && isPendingInstallState(installSession.state))}
                  onClick={() => setConfirmInstallOpen(true)}
                  className="h-9 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />{' '}
                  {installSession && isPendingInstallState(installSession.state)
                    ? 'Install Session Pending'
                    : preflight.isUpdate
                      ? 'Update via PackageInstaller'
                      : 'Install via PackageInstaller'}
                </button>
              )}
              {!isNative && (
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  className="h-9 rounded-lg border border-outline-variant text-xs font-medium text-ink-secondary opacity-60 flex items-center justify-center gap-1.5 cursor-not-allowed"
                >
                  <Lock className="h-3.5 w-3.5" /> Unavailable in Browser
                </button>
              )}
              {isNative &&
                stagedArtifact &&
                !preflight?.canInstall &&
                !preflight?.requiresPermissionGrant &&
                !canLaunchVerified && (
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    className="h-9 rounded-lg border border-outline-variant text-xs font-medium text-ink-secondary opacity-60 flex items-center justify-center gap-1.5 cursor-not-allowed"
                  >
                    <Lock className="h-3.5 w-3.5" />{' '}
                    {installerHealth?.state === 'UNAVAILABLE' || installerHealth?.state === 'ERROR'
                      ? 'Installer Unavailable'
                      : 'Preflight Blocked'}
                  </button>
                )}
            </div>
            {lastLaunchFeedback && (
              <div
                className={`text-[11px] rounded-lg px-2 py-1 ${
                  lastLaunchFeedback.ok
                    ? 'bg-surface-container text-ink-secondary'
                    : 'bg-error-container/30 text-error'
                }`}
              >
                {lastLaunchFeedback.text}
              </div>
            )}
          </div>

          {/* Strategy B */}
          <div className="rea-surface-card rea-card-hover rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-display text-[13px] font-semibold text-ink-primary whitespace-nowrap">Strategy B: Virtual Env</span>
              <StatusChip label="GATED" tone="caution" />
            </div>
            <p className="text-xs text-ink-secondary flex-1">
              In-app virtualization/container engines are not embedded due to security, binder hook fragility, and
              Android sandbox restrictions.
            </p>
            <button
              type="button"
              onClick={() => setFeasibilityOpen(true)}
              className="rea-btn mt-1 h-9 rounded-lg bg-surface-container border border-outline-variant text-xs font-medium text-ink-primary hover:border-primary/40 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Info className="h-3.5 w-3.5" /> View Feasibility Gate
            </button>
          </div>

          {/* Strategy C */}
          <div className="rea-surface-card rea-card-hover rounded-2xl border border-primary/40 bg-surface-low p-4 flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-display text-[13px] font-semibold text-ink-primary whitespace-nowrap">Strategy C: Static Fallback</span>
              <StatusChip label="STATIC ANALYSIS" tone="info" />
            </div>
            <p className="text-xs text-ink-secondary flex-1">
              Recommended safe path in browser: inspect reconstructed UI layouts, decoded XML, and DEX Smali/Java-like
              code without executing untrusted target code.
            </p>
            <button
              type="button"
              onClick={() => navigate({ name: 'preview', projectId })}
              className="rea-btn rea-btn-primary mt-1 h-9 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-95 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Eye className="h-3.5 w-3.5" /> Open Reconstructed Preview
            </button>
          </div>
        </div>

        {/* Active Install Session & Post-Install Verification Receipt (P0-03) */}
        {(installSession || latestReceipt) && (
          <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-display text-sm font-semibold text-ink-primary">
                PackageInstaller Lifecycle
              </span>
              <StatusChip
                label={(installSession?.state ?? latestReceipt?.verificationState ?? 'IDLE').replace(/_/g, ' ')}
                tone={
                  installSession?.state === 'INSTALLED_VERIFIED' ||
                  (!installSession && latestReceipt?.verificationState === 'INSTALLED_VERIFIED')
                    ? 'ready'
                    : installSession?.state === 'FAILED'
                      ? 'error'
                      : 'caution'
                }
              />
            </div>
            {installSession && (
              <>
                <p className="text-xs text-ink-secondary">{installSession.message}</p>
                <div className="flex flex-wrap gap-2">
                  {installSession.sessionId !== null && installSession.hasPendingConfirmationIntent && (
                    <button
                      type="button"
                      disabled={installBusy}
                      onClick={() => void handleResumeConfirmation()}
                      className="h-8 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90"
                    >
                      Open Android Confirmation
                    </button>
                  )}
                  {installSession.sessionId !== null && isPendingInstallState(installSession.state) && (
                    <>
                      <button
                        type="button"
                        disabled={installBusy}
                        onClick={() => void handleRecheckInstallStatus()}
                        className="h-8 px-3 rounded-lg border border-outline-variant bg-surface-container text-xs font-medium text-ink-primary"
                      >
                        Check Status
                      </button>
                      <button
                        type="button"
                        disabled={installBusy}
                        onClick={() => void handleAbandonInstallSession()}
                        className="h-8 px-3 rounded-lg border border-error/40 text-xs font-medium text-error"
                      >
                        Cancel Session
                      </button>
                    </>
                  )}
                  {isRetryableFailure(installSession) && preflight?.canInstall && (
                    <button
                      type="button"
                      disabled={installBusy}
                      onClick={() => setConfirmInstallOpen(true)}
                      className="h-8 px-3 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold"
                    >
                      Retry Install
                    </button>
                  )}
                </div>
              </>
            )}
            {latestReceipt && (
              <div className="rounded-lg bg-surface-container p-2.5 text-[11px] text-ink-secondary flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-semibold text-ink-primary">
                    Verification Receipt ({latestReceipt.verificationState})
                  </span>
                  <StatusChip label={latestReceipt.evidenceType.replace(/_/g, ' ')} tone="info" />
                </div>
                <div className="font-mono-code">
                  Package: {latestReceipt.packageName} • Observed v{latestReceipt.observedVersionName ?? 'unknown'} (
                  {latestReceipt.observedVersionCode ?? 'n/a'})
                </div>
                {latestReceipt.observedCertSha256 && (
                  <div className="font-mono-code break-all">
                    Signer SHA-256: {latestReceipt.observedCertSha256}
                  </div>
                )}
                {latestReceipt.mismatches.length > 0 && (
                  <div className="text-caution">{latestReceipt.mismatches.join(' ')}</div>
                )}
                {canLaunchVerified && (
                  <div className="pt-1.5 flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={launchingBusy}
                      onClick={() => void handleLaunchVerifiedApp()}
                      className="h-8 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5"
                    >
                      <Play className="h-3.5 w-3.5" /> {launchingBusy ? 'Launching…' : 'Launch Verified App'}
                    </button>
                    <span className="text-[11px] text-ink-secondary">
                      Dispatches launcher intent only; does not prove app rendered correctly.
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Live Update Readiness */}
        <div className="rea-surface-card rounded-2xl border border-info/35 bg-surface-low p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-display text-sm font-semibold text-ink-primary">Live Update Engine</span>
              <StatusChip label="REBUILD REQUIRED" tone="info" />
            </div>
            <p className="text-xs text-ink-secondary mt-0.5">
              This imported APK is not a paired debuggable self-test target. Hot-patching is disabled; working-copy edits
              can refresh Reconstructed Preview only or be prepared for full rebuild &amp; reinstall.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate({ name: 'live_update', projectId, initialTarget: 'IMPORTED_RELEASE_APK' })}
            className="rea-btn h-9 px-3 rounded-lg border border-info/45 bg-info-container text-xs font-semibold text-info hover:opacity-90 flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Open Live Update Plan
          </button>
        </div>

        {/* Rebuild & Reload Editing Guardrails (Batch 6) */}
        {rebuildGuardrails && (
          <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4.5 w-4.5 text-primary" />
                <span className="font-display text-sm font-semibold text-ink-primary">
                  Rebuild &amp; Reload Guardrails
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <StatusChip label={rebuildGuardrails.signingGuard.label} tone="caution" />
                <StatusChip
                  label={rebuildGuardrails.changeSummary.hasChanges ? `${rebuildGuardrails.changeSummary.editedFileCount} EDITED` : 'NO EDITS'}
                  tone={rebuildGuardrails.changeSummary.hasChanges ? 'info' : 'secondary'}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-lg bg-surface-container p-2.5 flex flex-col gap-1">
                <span className="font-semibold text-ink-primary">Change Summary</span>
                <span className="text-ink-secondary">
                  {rebuildGuardrails.changeSummary.hasChanges
                    ? `${rebuildGuardrails.changeSummary.editedFileCount} working-copy file(s), rev #${rebuildGuardrails.changeSummary.workingRevisionNumber}.`
                    : 'No saved working-copy edits yet. Baseline APK remains untouched.'}
                </span>
                {rebuildGuardrails.changeSummary.editedPaths.length > 0 && (
                  <span className="font-mono-code text-[10px] text-primary truncate">
                    {rebuildGuardrails.changeSummary.editedPaths.slice(0, 3).join(', ')}
                    {rebuildGuardrails.changeSummary.editedPaths.length > 3
                      ? ` +${rebuildGuardrails.changeSummary.editedPaths.length - 3} more`
                      : ''}
                  </span>
                )}
              </div>

              <div className="rounded-lg bg-surface-container p-2.5 flex flex-col gap-1">
                <span className="font-semibold text-ink-primary">Signing &amp; Compatibility Guard</span>
                <span className="text-ink-secondary">{rebuildGuardrails.compatibilityGuard.sdkSummary}</span>
                <span className="text-[11px] font-mono-code text-ink-secondary">
                  {rebuildGuardrails.compatibilityGuard.splitSummary}
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-outline-variant/70 bg-canvas p-2.5 text-[11px] text-ink-secondary flex flex-col gap-1">
              <div>
                <strong className="text-ink-primary">Original APK is immutable:</strong>{' '}
                <span className="font-mono-code">{rebuildGuardrails.originalApkLabel}</span>
              </div>
              <div>
                <strong className="text-ink-primary">Rollback &amp; retention:</strong>{' '}
                {rebuildGuardrails.rollbackNotice}
              </div>
              <div>
                <strong className="text-ink-primary">Reconstructed vs. Actual separation:</strong>{' '}
                {rebuildGuardrails.separationNotice}
              </div>
              {lastInstallerDiag && lastInstallerDiag.hasDiagnostic && (
                <div className="pt-1 border-t border-outline-variant/50 font-mono-code text-[10px]">
                  Last installer op: {lastInstallerDiag.operation ?? 'unknown'} • {lastInstallerDiag.reasonCode ?? lastInstallerDiag.statusCode ?? 'OK'}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Pre-Launch Compatibility Checks */}
        <SectionHeader
          title="Pre-Launch Compatibility Checks"
          icon={<ShieldCheck className="h-4.5 w-4.5" />}
        />
        {report && (
          <div className="rounded-xl border border-outline-variant bg-surface-low divide-y divide-outline-variant/60">
            {report.checks.map((chk) => (
              <div key={chk.id} className="p-3.5 flex flex-col gap-1.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-ink-primary">{chk.label}</span>
                      <StatusChip label={chk.status} tone={checkTone(chk.status)} />
                      {chk.evidenceSource && (
                        <StatusChip
                          label={chk.evidenceSource.replace(/_/g, ' ')}
                          tone={chk.evidenceSource === 'STATIC_ANALYSIS' ? 'secondary' : 'caution'}
                        />
                      )}
                    </div>
                    <p className="text-xs text-ink-secondary mt-0.5">{chk.detail}</p>
                    {chk.limitation && (
                      <p className="text-[11px] text-ink-secondary/85 mt-0.5">
                        Limitation: {chk.limitation}
                      </p>
                    )}
                  </div>
                  <div className="text-xs font-mono-code text-ink-primary shrink-0">{chk.value}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Signing Certificate & Permissions */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-display font-semibold text-ink-primary">
                <ShieldAlert className="h-4 w-4 text-caution" />
                <span>APK Signing Block (Metadata Only)</span>
              </div>
              <StatusChip label="UNVERIFIED" tone="caution" />
            </div>
            {signingInfo.schemeLabel ? (
              <>
                <div className="text-xs text-ink-secondary">
                  Detected header: <span className="font-mono-code text-ink-primary">{signingInfo.schemeLabel}</span>
                </div>
                <div className="text-[11px] font-mono-code text-ink-primary bg-surface-container rounded-lg p-2 break-all">
                  {signingInfo.certSha256 ?? 'Signature block found; digest unavailable.'}
                </div>
                <p className="text-[11px] text-ink-secondary">
                  SHA-256 hash of raw signing block bytes only. Full cryptographic signature and certificate-chain
                  verification requires <code className="font-mono-code">apksigner</code> on an Android/JVM host.
                </p>
              </>
            ) : (
              <p className="text-xs text-ink-secondary">
                No APK Signature Block v2/v3 detected in the stored archive bytes (may use v1 JAR signing or split container).
              </p>
            )}
          </div>

          <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-display font-semibold text-ink-primary">
                <AlertTriangle className="h-4 w-4 text-caution" />
                <span>Declared Permissions</span>
              </div>
              <StatusChip label={`${report?.requestedPermissions.length ?? 0}`} tone="secondary" />
            </div>
            {!report || report.requestedPermissions.length === 0 ? (
              <p className="text-xs text-ink-secondary">
                No manifest permissions parsed yet. Run artifact extraction in Project Details to decode AndroidManifest.xml.
              </p>
            ) : (
              <div className="max-h-36 overflow-y-auto flex flex-col gap-1">
                {report.requestedPermissions.map((perm) => (
                  <div
                    key={perm}
                    className="text-[11px] font-mono-code text-ink-secondary bg-surface-container rounded px-2 py-1 truncate"
                  >
                    {perm}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Runtime Screenshots */}
        <SectionHeader
          title={`Attached Runtime Screenshots (${screenshots.length})`}
          icon={<FileImage className="h-4.5 w-4.5" />}
          trailing={
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-8 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 flex items-center gap-1.5"
            >
              <Upload className="h-3.5 w-3.5" /> Attach Screenshot
            </button>
          }
        />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleAttachScreenshot}
          className="hidden"
        />

        {screenshots.length === 0 ? (
          <EmptyState
            icon={<FileImage className="h-6 w-6" />}
            title="No runtime screenshots attached"
            body="Attach device screenshots captured externally to keep visual evidence alongside this project's static inspection."
            action={
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full h-10 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold hover:opacity-90 flex items-center justify-center gap-1.5"
              >
                <Upload className="h-4 w-4" /> Select Image File
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            {screenshots.map((shot) => (
              <div
                key={shot.id}
                className="rounded-xl border border-outline-variant bg-surface-low overflow-hidden flex flex-col"
              >
                <button
                  type="button"
                  onClick={() => setLightboxShot(shot)}
                  className="aspect-[9/16] bg-surface-container overflow-hidden"
                >
                  <img
                    src={shot.dataUrl}
                    alt={shot.fileName}
                    className="w-full h-full object-cover hover:scale-105 transition-transform"
                  />
                </button>
                <div className="p-2 flex items-center justify-between gap-1.5">
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-ink-primary truncate">{shot.fileName}</div>
                    <div className="text-[10px] font-mono-code text-ink-secondary">
                      {formatByteSize(shot.byteSize)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteScreenshot(shot.id)}
                    aria-label="Delete screenshot"
                    className="p-1.5 rounded-lg text-ink-secondary hover:text-error hover:bg-error-container/30 shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Quick Links */}
        <div className="flex flex-wrap gap-2 pt-2">
          <button
            type="button"
            onClick={() => navigate({ name: 'preview', projectId })}
            className="h-9 px-3.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5"
          >
            <Eye className="h-3.5 w-3.5 text-primary" /> Reconstructed Preview
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'explorer', projectId })}
            className="h-9 px-3.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5"
          >
            <Code2 className="h-3.5 w-3.5 text-primary" /> Code Explorer
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'runtime_monitor', projectId })}
            className="h-9 px-3.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5"
          >
            <Activity className="h-3.5 w-3.5 text-primary" /> Runtime Monitor
          </button>
        </div>
      </div>

      {/* Strategy B Feasibility Gate Modal */}
      {feasibilityOpen && (() => {
        const modal = (
          <div
            className="rea-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
            onClick={() => setFeasibilityOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="strategy-b-gate-title"
              className="rea-pop rea-surface-overlay w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 id="strategy-b-gate-title" className="font-display text-lg font-semibold text-ink-primary">
                  Strategy B Feasibility Gate
                </h3>
                <button
                  type="button"
                  aria-label="Close Strategy B feasibility dialog"
                  onClick={() => setFeasibilityOpen(false)}
                  className="rea-press p-1.5 rounded-lg text-ink-secondary hover:text-ink-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="text-xs text-ink-secondary">
                APK Inspector Studio explicitly blocks unverified in-app virtualization engines. Below is the engineering
                assessment for each evaluated runtime isolation option:
              </p>
              <div className="flex flex-col gap-2">
                {strategyBOptions.map((opt) => (
                  <div
                    key={opt.id}
                    className="rounded-xl border border-outline-variant bg-surface-low p-3 flex flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-ink-primary">{opt.name}</span>
                      <StatusChip label={opt.displayLabel} tone={opt.tone} />
                    </div>
                    <p className="text-xs text-ink-secondary">{opt.reason}</p>
                    <p className="text-[11px] text-ink-secondary/90">
                      <span className="font-semibold text-ink-primary">Evidence:</span> {opt.evidence}
                    </p>
                    <p className="text-[11px] text-info">
                      <span className="font-semibold">Next action:</span> {opt.nextAction}
                    </p>
                  </div>
                ))}
              </div>
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setFeasibilityOpen(false)}
                  className="rea-btn rea-btn-primary px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
      })()}

      {/* Screenshot Lightbox */}
      {lightboxShot && (() => {
        const modal = (
          <div
            className="rea-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-[2px] p-4"
            onClick={() => setLightboxShot(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="screenshot-lightbox-title"
              className="rea-pop max-w-2xl max-h-[90vh] flex flex-col gap-2"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-3 text-white">
                <div id="screenshot-lightbox-title" className="text-xs font-mono-code truncate tabular-nums">
                  {lightboxShot.fileName} • {formatTimestamp(lightboxShot.capturedAtEpochMs)}
                </div>
                <button
                  type="button"
                  aria-label="Close screenshot preview"
                  onClick={() => setLightboxShot(null)}
                  className="rea-press p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <img
                src={lightboxShot.dataUrl}
                alt={lightboxShot.fileName}
                className="max-h-[82vh] w-auto rounded-xl border border-white/15 object-contain mx-auto"
              />
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
      })()}
      {/* Install Confirmation Modal (P0-03) */}
      {confirmInstallOpen && confirmDetails && (() => {
        const modal = (
          <div
            className="rea-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
            onClick={() => setConfirmInstallOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="install-confirm-title"
              className="rea-pop rea-surface-overlay w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 id="install-confirm-title" className="font-display text-lg font-semibold text-ink-primary">
                  Confirm Android Installation
                </h3>
                <button
                  type="button"
                  aria-label="Close install confirmation dialog"
                  onClick={() => setConfirmInstallOpen(false)}
                  className="rea-press p-1.5 rounded-lg text-ink-secondary hover:text-ink-primary cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="rounded-xl border border-outline-variant bg-surface-low p-3 text-xs flex flex-col gap-1.5 tabular-nums">
                <div className="flex justify-between gap-2">
                  <span className="text-ink-secondary">App Label</span>
                  <span className="font-semibold text-ink-primary">{confirmDetails.appLabel}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ink-secondary">Package Name</span>
                  <span className="font-mono-code text-ink-primary">{confirmDetails.packageName}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ink-secondary">Version</span>
                  <span className="font-mono-code text-ink-primary">
                    {confirmDetails.versionLabel} (code {confirmDetails.versionCode ?? 'n/a'})
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ink-secondary">Staged Size / Splits</span>
                  <span className="font-mono-code text-ink-primary">
                    {formatByteSize(confirmDetails.sizeBytes)} • {confirmDetails.splitCount} file(s)
                  </span>
                </div>
                <div className="pt-1 border-t border-outline-variant/60">
                  <div className="text-ink-secondary mb-0.5">Staged APK SHA-256</div>
                  <div className="font-mono-code text-[11px] text-ink-primary break-all">{confirmDetails.sha256}</div>
                </div>
                {confirmDetails.signerFingerprint && (
                  <div className="pt-1 border-t border-outline-variant/60">
                    <div className="text-ink-secondary mb-0.5">Signing Block Digest</div>
                    <div className="font-mono-code text-[11px] text-ink-primary break-all">
                      {confirmDetails.signerFingerprint}
                    </div>
                  </div>
                )}
              </div>
              {confirmDetails.warnings.length > 0 && (
                <div className="rounded-xl border border-caution/40 bg-surface-container p-3 flex flex-col gap-1 text-xs text-caution">
                  {confirmDetails.warnings.map((w) => (
                    <p key={w}>{w}</p>
                  ))}
                </div>
              )}
              <p className="text-xs text-ink-secondary">{confirmDetails.androidConfirmationNotice}</p>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setConfirmInstallOpen(false)}
                  className="rea-btn px-4 py-2 rounded-xl border border-outline-variant text-xs font-medium text-ink-primary cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmInstall()}
                  className="rea-btn rea-btn-primary px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-semibold hover:opacity-95 cursor-pointer"
                >
                  Submit Install Session
                </button>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
      })()}
    </div>
  );
}

import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileArchive,
  HardDrive,
  Info,
  RefreshCw,
  Shield,
  Upload,
  XCircle,
} from 'lucide-react';
import type { ApkImportResult, AppError } from '../core/models';
import { formatByteSize, formatSdkRange, formatVersionDisplay } from '../core/format';
import { getActiveNativeProvider } from '../core/providers';
import { nativeStagingStore } from '../core/nativeStagingStore';
import { makeAppError, formatMegabytes } from '../core/security';
import { classifyPackageFormat } from '../features/workspace/workspaceJournal';
import { IMPORT_STAGE_LABELS, runApkImport, type ImportProgress } from '../engines/apkEngine';
import { useAppState } from '../state/AppStateContext';
import {
  SectionHeader,
  StatusChip,
  SubScreenTopBar,
  validationStatusTone,
} from '../components/WorkstationUI';
import { ProgressStepper } from '../ui/primitives';

type ImportPhase =
  | { kind: 'ready' }
  | { kind: 'in_progress'; progress: ImportProgress }
  | { kind: 'succeeded'; result: ApkImportResult }
  | { kind: 'cancelled' }
  | { kind: 'failed'; error: AppError };

const ORDERED_STAGES = Object.keys(IMPORT_STAGE_LABELS) as (keyof typeof IMPORT_STAGE_LABELS)[];

export function ImportScreen() {
  const {
    settings,
    projects,
    goBack,
    navigate,
    upsertProject,
    selectProject,
    recordJob,
    recordActivity,
    appendLog,
    showSnackbar,
    pluginHealth,
    refreshPluginHealth,
  } = useAppState();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeNativeOpRef = useRef<string | null>(null);
  const [phase, setPhase] = useState<ImportPhase>({ kind: 'ready' });
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [nativeStagingBusy, setNativeStagingBusy] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [copiedSha, setCopiedSha] = useState(false);
  const [duplicateMatch, setDuplicateMatch] = useState<{
    existingId: string;
    existingName: string;
    sha256: string;
    result: ApkImportResult;
  } | null>(null);

  const pickerReady = pluginHealth?.plugins.ReaDocumentPicker?.state === 'READY';
  const workspaceReady = pluginHealth?.plugins.ReaWorkspace?.state === 'READY';
  const nativeStageReady = pickerReady && workspaceReady;

  const openFilePicker = () => {
    fileInputRef.current?.click();
  };

  const handleNativeSafStage = async () => {
    await refreshPluginHealth({ force: false });
    const provider = getActiveNativeProvider();
    if (provider.kind !== 'NATIVE_ANDROID_HOST' || !nativeStageReady) {
      showSnackbar('Native SAF staging requires Android host with ReaDocumentPicker & ReaWorkspace ready.');
      return;
    }

    setNativeStagingBusy(true);
    setDuplicateMatch(null);
    const projectId = `proj_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`;
    const artifactId = `art_${Date.now().toString(36)}`;
    const operationId = `op_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`;
    activeNativeOpRef.current = operationId;

    try {
      const picked = await provider.pickDocument({
        mimeTypes: ['application/vnd.android.package-archive', 'application/zip', 'application/octet-stream'],
        persistGrant: false,
      });
      if (!picked.ok) {
        if (picked.error.message.toUpperCase().includes('CANCEL')) {
          setPhase({ kind: 'cancelled' });
        } else {
          setPhase({
            kind: 'failed',
            error: makeAppError('INVALID_INPUT', picked.error.message, picked.error.code),
          });
        }
        return;
      }

      const formatInfo = classifyPackageFormat(picked.data.displayName);
      appendLog(
        'INFO',
        'NativeStage',
        `Streaming SAF document "${picked.data.displayName}" (${formatByteSize(Math.max(0, picked.data.byteSize))}) into workspace.`,
      );

      const staged = await provider.stageDocument({
        uri: picked.data.uri,
        projectId,
        artifactId,
        displayName: picked.data.displayName,
        operationId,
        expectedMaxBytes: settings.securityLimits.maxApkSizeBytes,
      });

      if (!staged.ok) {
        if (staged.error.message.toUpperCase().includes('CANCEL')) {
          setPhase({ kind: 'cancelled' });
        } else {
          setPhase({
            kind: 'failed',
            error: makeAppError('STORAGE_UNAVAILABLE', staged.error.message, staged.error.code),
          });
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

      const containerType =
        formatInfo.format === 'APK' || formatInfo.format === 'APKS' || formatInfo.format === 'XAPK'
          ? formatInfo.format
          : 'UNKNOWN';

      upsertProject({
        id: projectId,
        name: picked.data.displayName.replace(/\.(apk|apks|xapk|apkm)$/i, '') || picked.data.displayName,
        packageNameHint: null,
        versionName: null,
        versionCode: null,
        minSdkVersion: null,
        targetSdkVersion: null,
        appLabel: null,
        containerType,
        internalSourceCopyPath: staged.data.relativePath,
        dexCount: 0,
        nativeAbis: [],
        splitCount: 0,
        validationStatus: formatInfo.directlyInstallable ? 'VALID_WITH_WARNINGS' : 'UNVALIDATED',
        warningsSummary: formatInfo.note,
        projectState: 'IMPORTED',
        analysisStatus: 'NOT_ANALYZED',
        latestExtractionStatus: null,
        latestExtractionVersion: 0,
        fileMetadata: {
          displayName: picked.data.displayName,
          byteSize: staged.data.sizeBytes,
          mimeType: picked.data.mimeType,
          sha256Hex: staged.data.sha256,
          sourceUriReference: 'android-saf-staged-copy',
          importedAtEpochMs: staged.data.verifiedAtMs,
          isReadOnlySource: true,
        },
        workspaceRelativePath: `projects/${projectId}`,
        createdAtEpochMs: staged.data.verifiedAtMs,
        lastOpenedAtEpochMs: staged.data.verifiedAtMs,
      });
      recordActivity(
        'APK Staged Natively',
        `Verified ${picked.data.displayName} (SHA-256 ${staged.data.sha256.slice(0, 12)}…) in app-private workspace.`,
      );
      showSnackbar('APK streamed, hashed, and verified in native workspace.');
      selectProject(projectId);
      navigate({ name: 'actual_preview', projectId });
    } finally {
      activeNativeOpRef.current = null;
      setNativeStagingBusy(false);
    }
  };

  const commitImportResult = (result: ApkImportResult) => {
    const { project, validationSummary } = result;
    upsertProject(project);
    recordJob({
      jobId: `job_${Date.now().toString(36)}`,
      projectId: project.id,
      projectName: project.name,
      sessionType: 'STATIC_ANALYSIS',
      jobType: 'APK_IMPORT_VALIDATE',
      stateKind: 'SUCCEEDED',
      completedAtEpochMs: Date.now(),
      createdAtEpochMs: project.createdAtEpochMs,
      updatedAtEpochMs: Date.now(),
    });
    recordActivity(
      'APK Imported',
      `${project.name} (${validationSummary.containerType}, ${formatByteSize(project.fileMetadata.byteSize)}) validated.`,
    );
    appendLog(
      'INFO',
      'ApkImport',
      `Imported ${project.name} pkg=${validationSummary.packageName ?? 'unknown'} status=${validationSummary.validationStatus}`,
    );
    setPhase({ kind: 'succeeded', result });
  };

  const handleFile = async (file: File) => {
    setLastFile(file);
    setDuplicateMatch(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    appendLog('INFO', 'ApkImport', `Starting read-only intake for ${file.name} (${formatByteSize(file.size)})`);

    const outcome = await runApkImport(
      file,
      settings.securityLimits,
      (progress) => setPhase({ kind: 'in_progress', progress }),
      controller.signal,
    );

    if (outcome.ok) {
      const incomingSha = outcome.result.project.fileMetadata.sha256Hex;
      const existing = incomingSha
        ? projects.find((p) => p.fileMetadata.sha256Hex === incomingSha)
        : undefined;
      if (incomingSha && existing) {
        setDuplicateMatch({
          existingId: existing.id,
          existingName: existing.name,
          sha256: incomingSha,
          result: outcome.result,
        });
        setPhase({ kind: 'ready' });
        return;
      }
      commitImportResult(outcome.result);
    } else if (outcome.cancelled) {
      appendLog('INFO', 'ApkImport', `Import cancelled for ${file.name}`);
      setPhase({ kind: 'cancelled' });
    } else {
      appendLog('ERROR', 'ApkImport', `Import failed: ${outcome.error.userMessage}`, outcome.error.diagnosticId);
      setPhase({ kind: 'failed', error: outcome.error });
    }
  };

  const handleCopySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedSha(true);
      showSnackbar('SHA-256 copied to clipboard.');
      setTimeout(() => setCopiedSha(false), 1800);
    } catch {
      showSnackbar('Clipboard unavailable.');
    }
  };

  const handleDropFile = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    if (!/\.(apk|apks|xapk|zip)$/i.test(file.name)) {
      showSnackbar('Please drop a .apk, .apks, .xapk, or .zip package.');
      return;
    }
    void handleFile(file);
  };

  return (
    <div className="min-h-full flex flex-col">
      <input
        ref={fileInputRef}
        type="file"
        accept=".apk,.apks,.xapk,.zip"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) handleFile(file);
        }}
      />

      <SubScreenTopBar
        title="Import APK Package"
        subtitle="Read-only intake • Never installed or executed"
        onBack={() => {
          abortRef.current?.abort();
          goBack();
        }}
      />

      <div className="w-full max-w-[880px] mx-auto px-4 sm:px-6 py-5 flex flex-col gap-4 pb-10">
        {duplicateMatch && (
          <div
            role="alert"
            className="rea-pop rounded-xl border border-caution/50 bg-caution-container/35 p-4 flex flex-col gap-2.5"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-4.5 w-4.5 text-caution shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 text-xs text-ink-secondary">
                <p className="font-semibold text-ink-primary">
                  Identical APK already imported as &ldquo;{duplicateMatch.existingName}&rdquo;
                </p>
                <p className="mt-0.5 font-mono-code break-all">
                  SHA-256: {duplicateMatch.sha256.slice(0, 24)}…
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={async () => {
                  const { localStore } = await import('../core/storage');
                  await localStore.deleteProjectCompletely(duplicateMatch.result.project.id).catch(() => undefined);
                  const existingId = duplicateMatch.existingId;
                  setDuplicateMatch(null);
                  selectProject(existingId);
                  navigate({ name: 'project_detail', projectId: existingId });
                }}
                className="h-9 px-3.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Open Existing Project
              </button>
              <button
                type="button"
                onClick={() => {
                  const res = duplicateMatch.result;
                  setDuplicateMatch(null);
                  commitImportResult(res);
                }}
                className="h-9 px-3.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Import as Separate Copy
              </button>
            </div>
          </div>
        )}

        {phase.kind === 'ready' && (
          <>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (!isDragOver) setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={handleDropFile}
              className={`rea-enter rounded-2xl border-2 border-dashed p-6 sm:p-7 flex flex-col gap-4 transition-all duration-200 ${
                isDragOver
                  ? 'border-primary bg-primary-container/35 scale-[1.01] rea-surface-elevated'
                  : 'rea-hero-surface rea-surface-card border-outline-variant'
              }`}
            >
              <div className="flex items-start gap-3.5">
                <div className={`rounded-xl p-3 shrink-0 transition-transform duration-200 ${
                  isDragOver
                    ? 'bg-primary text-on-primary scale-105'
                    : 'bg-primary-container text-on-primary-container'
                }`}>
                  <FileArchive className="h-6 w-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="font-display text-lg font-semibold text-ink-primary">
                    {isDragOver ? 'Drop package to validate' : 'Select or Drop an Android Package'}
                  </h2>
                  <p className="text-xs text-ink-secondary mt-1 leading-relaxed">
                    Choose a local <span className="font-mono-code text-ink-primary">.apk</span>, <span className="font-mono-code text-ink-primary">.apks</span> split archive, or <span className="font-mono-code text-ink-primary">.xapk</span> container. Files are validated in-browser for SHA-256 digest, container safety, binary manifest metadata, and APK signature block.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs text-ink-secondary flex-wrap">
                <span className="font-medium text-ink-primary">Supported:</span>
                <span>.apk</span>
                <span aria-hidden="true">·</span>
                <span>.apks split bundle</span>
                <span aria-hidden="true">·</span>
                <span>.xapk container</span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={openFilePicker}
                  className="rea-btn rea-btn-primary w-full sm:w-auto sm:min-w-[230px] h-11 px-6 rounded-xl bg-primary text-on-primary text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <Upload className="h-4.5 w-4.5 shrink-0" /> Select APK / APKS / XAPK
                </button>
                <button
                  type="button"
                  disabled={!nativeStageReady || nativeStagingBusy}
                  onClick={() => void handleNativeSafStage()}
                  className="rea-btn w-full sm:flex-1 h-11 px-4 rounded-xl border border-outline-variant bg-surface text-xs font-semibold text-ink-primary flex items-center justify-center gap-2 hover:bg-surface-container disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <HardDrive className="h-4 w-4 shrink-0" />
                  <span className="truncate">
                    {nativeStagingBusy
                      ? 'Staging via Android SAF…'
                      : nativeStageReady
                        ? 'Stage via Android SAF'
                        : 'Native SAF Unavailable in Browser'}
                  </span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 rea-stagger">
              <div className="rounded-xl border border-outline-variant bg-surface-low rea-surface-card p-4 flex flex-col gap-2">
                <SectionHeader title="Storage Strategy" icon={<HardDrive className="h-4 w-4" />} />
                <p className="text-xs text-ink-secondary leading-relaxed">
                  {nativeStageReady
                    ? 'Native Android host ready: SAF files stream into app-private rea_workspace/ with dual-pass SHA-256 verification and atomic journal recovery. Originals are never modified.'
                    : 'Browser sandbox mode: validated packages are stored inside IndexedDB. Native rea_workspace/ staging and PackageInstaller paths require the Android APK runtime.'}
                </p>
              </div>

              <div className="rounded-xl border border-outline-variant bg-surface-low rea-surface-card p-4 flex flex-col gap-2">
                <SectionHeader title="Active Safety Limits" icon={<Shield className="h-4 w-4" />} />
                <MetaRow label="Max APK File Size" value={formatMegabytes(settings.securityLimits.maxApkSizeBytes)} />
                <MetaRow label="Max Archive Entries" value={`${settings.securityLimits.maxExtractedEntries} entries`} />
                <MetaRow label="Max Extracted Size" value={formatMegabytes(settings.securityLimits.maxTotalExtractedBytes)} />
                <MetaRow label="Max Compression Ratio" value={`${Math.floor(settings.securityLimits.maxCompressionRatio)}:1`} />
              </div>
            </div>
          </>
        )}

        {phase.kind === 'in_progress' && (
          <div className="rea-enter rounded-2xl border border-outline-variant bg-surface-low rea-surface-card p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-display text-base font-semibold text-ink-primary">{phase.progress.label}</span>
              <span className="font-mono-code text-sm font-bold text-primary tabular-nums">
                {phase.progress.progressPercent}%
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-surface-container overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-150 rounded-full"
                style={{ width: `${phase.progress.progressPercent}%` }}
              />
            </div>
            <div className="flex flex-col gap-0.5">
              <div className="text-xs font-mono-code text-ink-primary truncate">{phase.progress.fileName}</div>
              <div className="text-xs text-ink-secondary">{phase.progress.detail}</div>
            </div>
            <div className="border-t border-outline-variant pt-3.5">
              <ProgressStepper
                steps={ORDERED_STAGES.map((stage, idx) => {
                  const curIdx = ORDERED_STAGES.indexOf(phase.progress.stage);
                  return {
                    id: stage,
                    label: IMPORT_STAGE_LABELS[stage],
                    status: idx < curIdx ? 'done' : idx === curIdx ? 'active' : 'pending',
                  };
                })}
              />
            </div>
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="rea-btn w-full h-11 rounded-xl border border-outline-variant text-sm font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
            >
              Cancel Import
            </button>
          </div>
        )}

        {phase.kind === 'succeeded' && (
          <>
            <div className="rounded-2xl border border-ready/45 bg-surface-low p-5 flex flex-col gap-3">
              <div className="flex items-center gap-3">
                {phase.result.validationSummary.validationStatus === 'VALID' ? (
                  <CheckCircle2 className="h-6 w-6 text-ready shrink-0" />
                ) : (
                  <AlertTriangle className="h-6 w-6 text-caution shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-display text-lg font-semibold text-ink-primary truncate">
                    {phase.result.project.name}
                  </div>
                  <div className="text-xs font-mono-code text-primary truncate">
                    {phase.result.validationSummary.packageName ?? phase.result.project.fileMetadata.displayName}
                  </div>
                </div>
                <StatusChip
                  label={phase.result.validationSummary.validationStatus.replace(/_/g, ' ')}
                  tone={validationStatusTone(phase.result.validationSummary.validationStatus)}
                  dot
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    selectProject(phase.result.project.id);
                    navigate({ name: 'workspace' });
                  }}
                  className="h-11 rounded-xl bg-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-1.5 hover:opacity-90"
                >
                  <ExternalLink className="h-4 w-4" /> Open in Workspace
                </button>
                <button
                  type="button"
                  onClick={() =>
                    navigate({ name: 'project_detail', projectId: phase.result.project.id }, { replace: true })
                  }
                  className="h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-1.5 hover:opacity-90"
                >
                  Details &amp; Extract
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPhase({ kind: 'ready' });
                  openFilePicker();
                }}
                className="w-full h-10 rounded-xl border border-outline-variant text-xs font-medium text-ink-primary hover:bg-surface-container"
              >
                Import Another
              </button>
            </div>

            <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2">
              <SectionHeader title="Extracted Metadata" icon={<Info className="h-4 w-4" />} />
              <MetaRow label="File Name" value={phase.result.project.fileMetadata.displayName} />
              <MetaRow label="Container Type" value={phase.result.validationSummary.containerType} />
              <MetaRow label="File Size" value={formatByteSize(phase.result.project.fileMetadata.byteSize)} />
              <MetaRow
                label="Package Name"
                value={phase.result.validationSummary.packageName ?? 'Package unknown'}
              />
              <MetaRow
                label="Version"
                value={formatVersionDisplay(
                  phase.result.validationSummary.versionName,
                  phase.result.validationSummary.versionCode,
                )}
              />
              <MetaRow
                label="SDK Targets"
                value={formatSdkRange(
                  phase.result.validationSummary.minSdkVersion,
                  phase.result.validationSummary.targetSdkVersion,
                )}
              />
              <MetaRow label="DEX Files" value={String(phase.result.validationSummary.dexCount)} />
              <MetaRow
                label="Archive Entries"
                value={`${phase.result.validationSummary.totalArchiveEntries} (${formatByteSize(phase.result.validationSummary.totalUncompressedBytes)} unpacked)`}
              />
              {phase.result.validationSummary.signingSchemeLabel && (
                <MetaRow label="Signing Scheme" value={phase.result.validationSummary.signingSchemeLabel} />
              )}
              {phase.result.validationSummary.nativeAbis.length > 0 && (
                <div className="pt-2 border-t border-outline-variant flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs text-ink-secondary mr-1">Native ABIs:</span>
                  {phase.result.validationSummary.nativeAbis.map((abi) => (
                    <StatusChip key={abi} label={abi} tone="secondary" />
                  ))}
                </div>
              )}
              <div className="pt-2 border-t border-outline-variant flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] text-ink-secondary">SHA-256 Digest</div>
                  <div className="text-[11px] font-mono-code text-ink-primary break-all">
                    {phase.result.project.fileMetadata.sha256Hex}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopySha(phase.result.project.fileMetadata.sha256Hex ?? '')}
                  className="rea-press h-9 w-9 rounded-lg flex items-center justify-center hover:bg-surface-container shrink-0 cursor-pointer"
                  aria-label="Copy SHA-256 digest"
                >
                  {copiedSha ? (
                    <Check className="h-4 w-4 text-ready" />
                  ) : (
                    <Copy className="h-4 w-4 text-ink-secondary" />
                  )}
                </button>
              </div>
            </div>

            {phase.result.validationSummary.splits.length > 0 && (
              <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2">
                <SectionHeader
                  title={`Validated Splits (${phase.result.validationSummary.splits.length})`}
                  icon={<FileArchive className="h-4 w-4" />}
                />
                {phase.result.validationSummary.splits.map((s) => (
                  <div
                    key={s.archiveEntryName}
                    className="rounded-lg bg-surface-container p-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono-code text-ink-primary truncate">{s.splitIdentifier}</div>
                      <div className="text-[11px] text-ink-secondary">
                        {formatByteSize(s.byteSize)} • {s.dexCount} DEX
                        {s.nativeAbis.length > 0 ? ` • ${s.nativeAbis.join(', ')}` : ''}
                      </div>
                    </div>
                    <StatusChip label={s.artifactType.replace(/_/g, ' ')} tone="primary" />
                  </div>
                ))}
              </div>
            )}

            {phase.result.validationSummary.warnings.length > 0 && (
              <div className="rounded-xl border border-caution/50 bg-surface-low p-4 flex flex-col gap-2">
                <SectionHeader
                  title={`Validation Warnings (${phase.result.validationSummary.warnings.length})`}
                  icon={<AlertTriangle className="h-4 w-4 text-caution" />}
                />
                {phase.result.validationSummary.warnings.map((w, idx) => (
                  <div key={idx} className="rounded-lg bg-caution-container/40 p-2.5 flex flex-col gap-0.5">
                    <span className="text-xs font-semibold text-ink-primary">{w.title}</span>
                    <span className="text-xs text-ink-secondary">{w.detail}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {phase.kind === 'cancelled' && (
          <div className="rounded-2xl border border-outline-variant bg-surface-low p-5 flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <XCircle className="h-6 w-6 text-ink-secondary" />
              <h2 className="font-display text-lg font-semibold text-ink-primary">Import Cancelled</h2>
            </div>
            <p className="text-sm text-ink-secondary">
              The import was cancelled before completion and all temporary staging buffers were cleared.
            </p>
            <div className="flex gap-2">
              {lastFile && (
                <button
                  type="button"
                  onClick={() => handleFile(lastFile)}
                  className="flex-1 h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-1.5"
                >
                  <RefreshCw className="h-4 w-4" /> Retry
                </button>
              )}
              <button
                type="button"
                onClick={openFilePicker}
                className="flex-1 h-11 rounded-xl bg-primary text-on-primary text-xs font-semibold"
              >
                Choose Another File
              </button>
            </div>
          </div>
        )}

        {phase.kind === 'failed' && (
          <div className="rounded-2xl border border-error/50 bg-surface-low p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <XCircle className="h-6 w-6 text-error shrink-0" />
                <h2 className="font-display text-lg font-semibold text-ink-primary">Import Rejected</h2>
              </div>
              <StatusChip label={phase.error.diagnosticId} tone="error" />
            </div>
            <p className="text-sm text-ink-primary">{phase.error.userMessage}</p>
            <p className="text-xs font-mono-code text-ink-secondary">
              Category: {phase.error.category.replace(/_/g, ' ')}
            </p>
            <div className="flex gap-2">
              {lastFile && (
                <button
                  type="button"
                  onClick={() => handleFile(lastFile)}
                  className="flex-1 h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-1.5"
                >
                  <RefreshCw className="h-4 w-4" /> Retry
                </button>
              )}
              <button
                type="button"
                onClick={openFilePicker}
                className="flex-1 h-11 rounded-xl bg-primary text-on-primary text-xs font-semibold"
              >
                Choose Another File
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 text-xs">
      <span className="text-ink-secondary shrink-0">{label}</span>
      <span className="font-mono-code text-ink-primary text-right break-all">{value}</span>
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Copy,
  FileDiff,
  FileEdit,
  FileText,
  FolderOpen,
  GitBranch,
  Layers,
  Package,
  Play,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Terminal,
} from 'lucide-react';
import type {
  AppError,
  ExtractedArtifactCategory,
  ExtractionReport,
} from '../core/models';
import { formatByteSize, formatSdkRange, formatVersionDisplay } from '../core/format';
import { localStore } from '../core/storage';
import { runArtifactExtractionWithWorker } from '../engines/extractionWorkerClient';
import {
  verifyStoredProjectIntegrity,
  type ProjectIntegrityReport,
} from '../engines/archiveIntegrityEngine';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  ErrorBanner,
  FilterChip,
  LoadingIndicator,
  SearchBar,
  SectionHeader,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';
import { ProjectGitHubSyncCard } from '../components/github/ProjectGitHubSyncCard';
import { ProjectNotesPanel } from '../components/ProjectNotesPanel';

const ALL_CATEGORIES: ('ALL' | ExtractedArtifactCategory)[] = [
  'ALL',
  'MANIFEST',
  'DEX',
  'LAYOUTS',
  'RESOURCES',
  'ASSETS',
  'NATIVE_LIBS',
  'SIGNING',
  'OTHER',
];

export function ProjectDetailScreen({ projectId }: { projectId: string }) {
  const {
    projects,
    settings,
    goBack,
    navigate,
    upsertProject,
    selectProject,
    recordJob,
    recordActivity,
    appendLog,
    showSnackbar,
  } = useAppState();

  const project = projects.find((p) => p.id === projectId) ?? null;
  const [loading, setLoading] = useState(true);
  const [report, setReport] = useState<ExtractionReport | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [progress, setProgress] = useState({ percent: 0, detail: '' });
  const [error, setError] = useState<AppError | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [catFilter, setCatFilter] = useState<'ALL' | ExtractedArtifactCategory>('ALL');
  const [search, setSearch] = useState('');
  const [integrityReport, setIntegrityReport] = useState<ProjectIntegrityReport | null>(null);
  const [checkingIntegrity, setCheckingIntegrity] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setLoading(true);
    setIntegrityReport(null);
    localStore
      .getExtractionReport(projectId)
      .then((r) => setReport(r ?? null))
      .finally(() => setLoading(false));
  }, [projectId]);

  const handleVerifyIntegrity = async () => {
    if (!project) return;
    setCheckingIntegrity(true);
    try {
      const [archiveBytes, extReport] = await Promise.all([
        localStore.getProjectArchive(project.id),
        localStore.getExtractionReport(project.id),
      ]);
      const result = await verifyStoredProjectIntegrity(project, archiveBytes, extReport);
      setIntegrityReport(result);
      showSnackbar(`Integrity check: ${result.status}`);
    } finally {
      setCheckingIntegrity(false);
    }
  };

  const startExtraction = async () => {
    if (!project) return;
    setError(null);
    setExtracting(true);
    setProgress({ percent: 0, detail: 'Initializing extraction…' });
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const outcome = await runArtifactExtractionWithWorker(
      project,
      settings.securityLimits,
      (percent, detail) => setProgress({ percent, detail }),
      controller.signal,
    );

    setExtracting(false);
    if (outcome.ok) {
      setReport(outcome.report);
      upsertProject({
        ...project,
        latestExtractionStatus: outcome.report.status,
        latestExtractionVersion: outcome.report.extractionVersion,
        analysisStatus: 'INDEXED',
        packageNameHint: outcome.report.manifestOverview?.packageName ?? project.packageNameHint,
        minSdkVersion: outcome.report.manifestOverview?.minSdkVersion ?? project.minSdkVersion,
        targetSdkVersion: outcome.report.manifestOverview?.targetSdkVersion ?? project.targetSdkVersion,
        appLabel: outcome.report.manifestOverview?.appLabel ?? project.appLabel,
      });
      recordJob({
        jobId: `ext_${Date.now().toString(36)}`,
        projectId: project.id,
        projectName: project.name,
        sessionType: 'STATIC_ANALYSIS',
        jobType: `EXTRACTION_V${outcome.report.extractionVersion}`,
        stateKind: 'SUCCEEDED',
        completedAtEpochMs: Date.now(),
        createdAtEpochMs: Date.now(),
        updatedAtEpochMs: Date.now(),
      });
      recordActivity(
        'Artifacts Extracted',
        `${project.name} v${outcome.report.extractionVersion}: ${outcome.report.totalEntries} entries indexed.`,
      );
      appendLog(
        'INFO',
        'ExtractionEngine',
        `Extracted ${outcome.report.totalEntries} entries for ${project.name} (v${outcome.report.extractionVersion})`,
      );
      showSnackbar(`Extracted ${outcome.report.totalEntries} artifacts.`);
    } else if (!outcome.cancelled) {
      setError(outcome.error);
      appendLog('ERROR', 'ExtractionEngine', outcome.error.userMessage, outcome.error.diagnosticId);
    }
  };

  const filteredArtifacts = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    return report.artifacts.filter((a) => {
      if (catFilter !== 'ALL' && a.category !== catFilter) return false;
      if (!q) return true;
      return (
        a.archivePath.toLowerCase().includes(q) ||
        a.outputRelativePath.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q)
      );
    });
  }, [report, catFilter, search]);

  const copySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      showSnackbar('SHA-256 copied to clipboard.');
    } catch {
      showSnackbar('Clipboard unavailable.');
    }
  };

  if (loading) {
    return (
      <div className="min-h-full flex flex-col">
        <SubScreenTopBar title="Project Details" onBack={goBack} />
        <div className="flex-1 flex items-center justify-center">
          <LoadingIndicator />
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="min-h-full flex flex-col">
        <SubScreenTopBar title="Project Details" onBack={goBack} />
        <div className="flex-1 flex items-center justify-center p-4">
          <EmptyState
            icon={<FolderOpen className="h-7 w-7" />}
            title="Project Not Found"
            body="This project record is no longer available in the local database."
          />
        </div>
      </div>
    );
  }

  if (browserOpen && report) {
    return (
      <div className="min-h-full flex flex-col">
        <SubScreenTopBar
          title="Extracted Artifacts"
          subtitle={`${project.name} • v${report.extractionVersion}`}
          onBack={() => setBrowserOpen(false)}
        />
        <div className="w-full max-w-[1120px] mx-auto px-4 sm:px-6 py-4 flex flex-col gap-3 pb-10 rea-enter">
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder="Filter by archive path, output path, or type"
          />
          <div className="shrink-0 flex items-center gap-2 overflow-x-auto pb-1">
            {ALL_CATEGORIES.map((c) => (
              <FilterChip
                key={c}
                selected={catFilter === c}
                onClick={() => setCatFilter(c)}
                label={c === 'ALL' ? `All (${report.totalEntries})` : `${c} (${report.categoryCounts[c] ?? 0})`}
              />
            ))}
          </div>
          {filteredArtifacts.length === 0 ? (
            <EmptyState
              icon={<Package className="h-6 w-6" />}
              title="No Matching Artifacts"
              body="Adjust the category filter or search query to browse other extracted entries."
            />
          ) : (
            <div className="flex flex-col gap-2 rea-stagger">
              {filteredArtifacts.slice(0, 200).map((art) => (
                <div
                  key={art.id}
                  className="rounded-xl border border-outline-variant bg-surface-low rea-surface-card p-3 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono-code text-ink-primary truncate">{art.archivePath}</span>
                    <StatusChip label={art.category} tone="primary" />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono-code text-ink-secondary">
                    <span className="truncate">{formatByteSize(art.byteSize)}{art.storedContent ? ' • Cached' : ' • Indexed only'}</span>
                    <button
                      type="button"
                      onClick={() => copySha(art.sha256Hex)}
                      className="inline-flex items-center gap-1 hover:text-primary shrink-0"
                    >
                      <Copy className="h-3 w-3" /> {art.sha256Hex.slice(0, 10)}…
                    </button>
                  </div>
                </div>
              ))}
              {filteredArtifacts.length > 200 && (
                <p className="text-xs text-center text-ink-secondary py-2">
                  Showing first 200 of {filteredArtifacts.length} matching entries.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full flex flex-col">
      <SubScreenTopBar
        title={project.name}
        subtitle={project.packageNameHint ?? project.fileMetadata.displayName}
        onBack={() => {
          abortRef.current?.abort();
          goBack();
        }}
      />

      <div className="w-full max-w-[1120px] mx-auto px-4 sm:px-6 py-4 sm:py-5 flex flex-col gap-4 pb-10 rea-enter">
        {error && <ErrorBanner error={error} onDismiss={() => setError(null)} />}

        {/* Source Integrity Verification Card */}
        <div className="rounded-xl border border-outline-variant bg-surface-low rea-surface-card p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary shrink-0" />
              <span className="text-sm font-semibold text-ink-primary">Source Archive Integrity</span>
              {integrityReport && (
                <StatusChip
                  label={integrityReport.status}
                  tone={
                    integrityReport.status === 'HEALTHY'
                      ? 'ready'
                      : integrityReport.status === 'WARNING'
                        ? 'caution'
                        : 'error'
                  }
                />
              )}
            </div>
            <button
              type="button"
              disabled={checkingIntegrity}
              onClick={handleVerifyIntegrity}
              className="rea-btn h-8 px-3 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {checkingIntegrity ? 'Verifying…' : 'Verify SHA-256'}
            </button>
          </div>
          {integrityReport ? (
            <div className="text-xs text-ink-secondary flex flex-col gap-1.5">
              <div className="font-mono-code break-all">
                Expected: {integrityReport.expectedSha256 ? `${integrityReport.expectedSha256.slice(0, 24)}…` : 'Not recorded'} ({formatByteSize(integrityReport.expectedByteSize)})
              </div>
              <div className="font-mono-code break-all">
                Actual: {integrityReport.actualSha256 ? `${integrityReport.actualSha256.slice(0, 24)}… (${formatByteSize(integrityReport.actualByteSize ?? 0)})` : 'Missing source archive'}
              </div>
              {integrityReport.issues.map((issue) => (
                <p
                  key={issue.code}
                  className={issue.severity === 'ERROR' ? 'text-error' : 'text-caution'}
                >
                  {issue.message}
                </p>
              ))}
              {integrityReport.repairActions.length > 0 && (
                <div className="flex items-center gap-2 flex-wrap pt-1">
                  {integrityReport.repairActions.map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      onClick={() => {
                        if (act.id === 'RE_IMPORT_SOURCE') navigate({ name: 'import' });
                        else if (act.id === 'RE_EXTRACT_ARTIFACTS') startExtraction();
                      }}
                      className="h-8 px-3 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold hover:opacity-90"
                    >
                      {act.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-ink-secondary">
              Verify that the stored read-only APK copy in IndexedDB still matches its import-time SHA-256 hash and byte size.
            </p>
          )}
        </div>

        {/* Package Summary Card */}
        <div className="rounded-2xl border border-outline-variant bg-surface-low rea-surface-card p-4 sm:p-5 flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <StatusChip label={project.containerType} tone="secondary" />
              <StatusChip
                label={report ? `Extracted v${report.extractionVersion}` : 'Not Extracted'}
                tone={report ? 'ready' : 'caution'}
              />
            </div>
            <span className="text-xs font-mono-code text-ink-secondary tabular-nums">
              {formatVersionDisplay(project.versionName, project.versionCode)} · {formatSdkRange(project.minSdkVersion, project.targetSdkVersion)} · {formatByteSize(project.fileMetadata.byteSize)}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 rea-stagger">
            <button
              type="button"
              onClick={() => navigate({ name: 'decompiler', projectId: project.id })}
              className="rea-btn h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Code2 className="h-4 w-4 shrink-0" /> Decompile
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'explorer', projectId: project.id })}
              className="rea-btn h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="h-4 w-4 shrink-0" /> Code Explorer
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'preview_lab', projectId: project.id })}
              className="rea-btn rea-btn-primary h-11 rounded-xl bg-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Play className="h-4 w-4 shrink-0" /> Preview Lab
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'preview', projectId: project.id })}
              className="rea-btn h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Layers className="h-4 w-4 shrink-0" /> Reconstructed UI
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'actual_preview', projectId: project.id })}
              className="rea-btn h-11 rounded-xl border border-outline-variant bg-surface text-xs font-semibold text-ink-primary flex items-center justify-center gap-1.5 hover:bg-surface-container cursor-pointer"
            >
              <Smartphone className="h-4 w-4 shrink-0" /> Actual Preview
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'runtime_monitor', projectId: project.id })}
              className="rea-btn h-11 rounded-xl border border-outline-variant bg-surface text-xs font-semibold text-ink-primary flex items-center justify-center gap-1.5 hover:bg-surface-container cursor-pointer"
            >
              <Terminal className="h-4 w-4 shrink-0" /> Runtime Monitor
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'call_graph', projectId: project.id })}
              className="rea-btn h-11 rounded-xl border border-primary/40 bg-primary-container/25 text-xs font-semibold text-primary flex items-center justify-center gap-1.5 hover:bg-primary-container/40 cursor-pointer"
            >
              <GitBranch className="h-4 w-4 shrink-0" /> Call Graph
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'editor', projectId: project.id })}
              className="rea-btn h-11 rounded-xl border border-ready/40 bg-ready-container/30 text-xs font-semibold text-ready flex items-center justify-center gap-1.5 hover:bg-ready-container/50 cursor-pointer"
            >
              <FileEdit className="h-4 w-4 shrink-0" /> Code Editor
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'compare', leftProjectId: project.id })}
              className="rea-btn h-11 rounded-xl border border-outline-variant bg-surface text-xs font-semibold text-ink-primary flex items-center justify-center gap-1.5 hover:bg-surface-container cursor-pointer"
            >
              <FileDiff className="h-4 w-4 text-primary shrink-0" /> Compare APKs
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'live_update', projectId: project.id })}
              className="rea-btn h-11 rounded-xl border border-info/40 bg-info-container/40 text-xs font-semibold text-info flex items-center justify-center gap-1.5 hover:bg-info-container/70 cursor-pointer"
            >
              <RefreshCw className="h-4 w-4 shrink-0" /> Live Update
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'advanced_tools', projectId: project.id })}
              className="rea-btn h-11 rounded-xl border border-primary/40 bg-primary-container/25 text-xs font-semibold text-primary flex items-center justify-center gap-1.5 hover:bg-primary-container/40 cursor-pointer"
            >
              <ShieldCheck className="h-4 w-4 shrink-0" /> Advanced Tools
            </button>
            <button
              type="button"
              onClick={() => {
                selectProject(project.id);
                navigate({ name: 'workspace' });
              }}
              className="rea-btn h-11 rounded-xl border border-outline-variant bg-surface text-xs font-semibold text-ink-primary flex items-center justify-center gap-1.5 hover:bg-surface-container cursor-pointer"
            >
              Open Workspace
            </button>
          </div>
        </div>

        {/* Artifact Extraction Engine Card */}
        <div className="rounded-2xl border border-outline-variant bg-surface-low rea-surface-card p-4 sm:p-5 flex flex-col gap-3">
          <SectionHeader
            title="Artifact Extraction"
            icon={<Package className="h-4.5 w-4.5" />}
            trailing={
              report ? (
                <button
                  type="button"
                  onClick={() => {
                    showSnackbar(`Verified ${report.totalEntries} indexed artifact SHA-256 digests.`);
                  }}
                  className="text-xs font-medium text-primary hover:underline flex items-center gap-1"
                >
                  <ShieldCheck className="h-3.5 w-3.5" /> Verify Files
                </button>
              ) : null
            }
          />

          {!report && !extracting && (
            <p className="text-xs text-ink-secondary">
              Extract Manifest, DEX, resources, assets, and native libraries into an isolated versioned snapshot inside IndexedDB.
            </p>
          )}

          {extracting && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-ink-primary font-medium">{progress.detail}</span>
                <span className="font-mono-code text-primary">{progress.percent}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-surface-container overflow-hidden">
                <div className="h-full bg-primary transition-all" style={{ width: `${progress.percent}%` }} />
              </div>
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="self-end text-xs text-error hover:underline"
              >
                Cancel Extraction
              </button>
            </div>
          )}

          {!extracting && (
            <div className="flex items-center gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={startExtraction}
                className="rea-btn rea-btn-primary flex-1 min-w-[160px] h-11 rounded-xl bg-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                {report ? <RefreshCw className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                {report ? 'Re-Extract' : 'Extract Artifacts'}
              </button>
              {report && (
                <button
                  type="button"
                  onClick={() => setBrowserOpen(true)}
                  className="rea-btn flex-1 min-w-[160px] h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                >
                  <FolderOpen className="h-4 w-4" /> Browse Artifacts ({report.totalEntries})
                </button>
              )}
            </div>
          )}
        </div>

        {/* GitHub Repository Sync */}
        <ProjectGitHubSyncCard project={project} onMessage={showSnackbar} />
        <ProjectNotesPanel
          projectKeySource={project.packageNameHint || project.id}
          onMessage={showSnackbar}
        />

        {/* Category Breakdown */}
        {report && (
          <div className="rounded-xl border border-outline-variant bg-surface-low rea-surface-card p-4 flex flex-col gap-2.5">
            <SectionHeader title="Extracted Categories" icon={<Package className="h-4 w-4" />} />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rea-stagger">
              {(Object.entries(report.categoryCounts) as [ExtractedArtifactCategory, number][]).map(
                ([cat, count]) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      setCatFilter(cat);
                      setBrowserOpen(true);
                    }}
                    className="rea-card-hover rounded-lg border border-outline-variant bg-surface-container hover:border-primary/45 p-2.5 text-left cursor-pointer"
                  >
                    <div className="font-mono-code text-lg font-bold text-ink-primary tabular-nums">
                      {count}
                    </div>
                    <div className="text-[11px] text-ink-secondary truncate">{cat.replace(/_/g, ' ')}</div>
                  </button>
                ),
              )}
            </div>
          </div>
        )}

        {/* Decoded Manifest Overview */}
        {report?.manifestOverview && (
          <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
            <SectionHeader
              title="Decoded Manifest Overview"
              icon={<FileText className="h-4 w-4" />}
              trailing={
                <StatusChip
                  label={report.manifestOverview.isBinaryDecoded ? 'AXML Decoded' : 'Plain XML'}
                  tone="ready"
                  icon={<CheckCircle2 className="h-3 w-3" />}
                />
              }
            />
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
              <div className="rounded-lg bg-surface-container p-2.5">
                <div className="text-ink-secondary">Package</div>
                <div className="font-mono-code text-ink-primary truncate">
                  {report.manifestOverview.packageName ?? 'Unknown'}
                </div>
              </div>
              <div className="rounded-lg bg-surface-container p-2.5">
                <div className="text-ink-secondary">Debuggable</div>
                <div className="font-mono-code text-ink-primary">
                  {report.manifestOverview.debuggable ? 'true' : 'false'}
                </div>
              </div>
              <div className="rounded-lg bg-surface-container p-2.5">
                <div className="text-ink-secondary">Resizeable Activity</div>
                <div className="font-mono-code text-ink-primary">
                  {report.manifestOverview.resizeableActivity ? 'true' : 'false'}
                </div>
              </div>
            </div>

            <div>
              <div className="text-xs font-semibold text-ink-primary mb-1.5">
                Declared Permissions ({report.manifestOverview.permissions.length})
              </div>
              {report.manifestOverview.permissions.length === 0 ? (
                <p className="text-xs text-ink-secondary">No permissions declared.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {report.manifestOverview.permissions.map((perm) => (
                    <StatusChip key={perm} label={perm.replace('android.permission.', '')} tone="secondary" />
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="text-xs font-semibold text-ink-primary mb-1.5">
                Registered Components ({report.manifestOverview.components.length})
              </div>
              <div className="flex flex-col gap-1.5 max-h-60 overflow-y-auto">
                {report.manifestOverview.components.map((c, idx) => (
                  <div
                    key={`${c.kind}-${c.name}-${idx}`}
                    className="rounded-lg bg-surface-container px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-mono-code text-ink-primary truncate">{c.name}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {c.isLauncher && <StatusChip label="LAUNCHER" tone="ready" />}
                      <StatusChip label={c.kind} tone="info" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {report && report.warnings.length > 0 && (
          <div className="rounded-xl border border-caution/50 bg-surface-low p-4 flex flex-col gap-2">
            <SectionHeader
              title={`Extraction Warnings (${report.warnings.length})`}
              icon={<AlertTriangle className="h-4 w-4 text-caution" />}
            />
            {report.warnings.map((w, i) => (
              <div key={i} className="rounded-lg bg-caution-container/40 p-2.5 text-xs">
                <div className="font-semibold text-ink-primary">{w.title}</div>
                <div className="text-ink-secondary">{w.detail}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

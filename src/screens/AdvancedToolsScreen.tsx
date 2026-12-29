import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Cpu,
  Database,
  Download,
  FileWarning,
  Globe,
  Lock,
  Pause,
  Play,
  RefreshCw,
  Shield,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type {
  AdvancedInspectionSnapshot,
  AdvancedPrivacySettings,
  AdvancedToolId,
  AdvancedToolState,
  DecompilerProjectData,
  DiagnosticSeverity,
  ExtractionReport,
  RootAdapterSessionState,
} from '../core/models';
import { formatByteSize, formatTimestamp } from '../core/format';
import { localStore } from '../core/storage';
import { advancedStorage, DEFAULT_ADVANCED_PRIVACY } from '../core/advancedStorage';
import {
  attemptRootSessionOptIn,
  buildAdvancedToolsRegistry,
  createDefaultRootAdapterState,
  exportRedactedAdvancedReport,
  runAdvancedInspectionSuite,
  runReadOnlySqliteInspectQuery,
  type ReadOnlySqliteQueryResult,
} from '../engines/advancedInspectionEngine';
import {
  buildCombinedSecurityAnalysis,
  exportSecurityReport,
  summarizeSecurityPosture,
} from '../engines/securityPostureEngine';
import { useAppState } from '../state/AppStateContext';
import { InvestigationToolkitCard } from '../components/analysis/InvestigationToolkitCard';
import {
  ConfirmDialog,
  EmptyState,
  FilterChip,
  LoadingIndicator,
  SectionHeader,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

export type AdvancedToolsTab =
  | 'DASHBOARD'
  | 'NATIVE_ELF'
  | 'NETWORK'
  | 'DATABASE'
  | 'MANIFEST'
  | 'SECURITY'
  | 'DIAGNOSTICS'
  | 'ROOT_ADAPTER';

const TABS: { id: AdvancedToolsTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'DASHBOARD', label: 'Capabilities', icon: ShieldCheck },
  { id: 'NATIVE_ELF', label: 'Native ELF', icon: Cpu },
  { id: 'NETWORK', label: 'Network', icon: Globe },
  { id: 'DATABASE', label: 'Database', icon: Database },
  { id: 'MANIFEST', label: 'Manifest', icon: Lock },
  { id: 'SECURITY', label: 'Security & SARIF', icon: Shield },
  { id: 'DIAGNOSTICS', label: 'Diagnostics', icon: FileWarning },
  { id: 'ROOT_ADAPTER', label: 'Root Adapter', icon: AlertTriangle },
];

function toolStateTone(state: AdvancedToolState): 'ready' | 'primary' | 'info' | 'caution' | 'error' | 'secondary' {
  switch (state) {
    case 'AVAILABLE':
      return 'ready';
    case 'REQUIRES_USER_SETUP':
    case 'REQUIRES_DEBUG_BUILD':
    case 'REQUIRES_ISOLATED_ENV':
      return 'caution';
    case 'REQUIRES_ROOT_OR_SPECIAL_CONFIG':
      return 'error';
    case 'UNSUPPORTED_ON_DEVICE':
      return 'secondary';
    case 'DISABLED_BY_USER':
      return 'info';
  }
}

function toolStateLabel(state: AdvancedToolState): string {
  switch (state) {
    case 'AVAILABLE':
      return 'Available';
    case 'REQUIRES_USER_SETUP':
      return 'User Setup Req';
    case 'REQUIRES_DEBUG_BUILD':
      return 'Debug Build Req';
    case 'REQUIRES_ISOLATED_ENV':
      return 'Isolated Env Req';
    case 'REQUIRES_ROOT_OR_SPECIAL_CONFIG':
      return 'Root / Special';
    case 'UNSUPPORTED_ON_DEVICE':
      return 'Unsupported';
    case 'DISABLED_BY_USER':
      return 'Disabled by User';
  }
}

function severityTone(sev: DiagnosticSeverity): 'info' | 'primary' | 'caution' | 'error' {
  switch (sev) {
    case 'HIGH':
      return 'error';
    case 'WARN':
      return 'caution';
    case 'NOTICE':
      return 'primary';
    default:
      return 'info';
  }
}

export function AdvancedToolsScreen({
  projectId,
  initialTab = 'DASHBOARD',
}: {
  projectId: string;
  initialTab?: AdvancedToolsTab;
}) {
  const { projects, goBack, showSnackbar, recordActivity } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [activeTab, setActiveTab] = useState<AdvancedToolsTab>(initialTab);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [extraction, setExtraction] = useState<ExtractionReport | null>(null);
  const [decompilerData, setDecompilerData] = useState<DecompilerProjectData | null>(null);
  const [snapshot, setSnapshot] = useState<AdvancedInspectionSnapshot | null>(null);
  const [privacy, setPrivacy] = useState<AdvancedPrivacySettings>(DEFAULT_ADVANCED_PRIVACY);
  const [selectedElfPath, setSelectedElfPath] = useState<string | null>(null);
  const [diagSeverityFilter, setDiagSeverityFilter] = useState<'ALL' | DiagnosticSeverity>('ALL');
  const [rootState, setRootState] = useState<RootAdapterSessionState>(() => createDefaultRootAdapterState());
  const [confirmRootOpen, setConfirmRootOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [dbQueryMap, setDbQueryMap] = useState<Record<string, string>>({});
  const [dbQueryResultMap, setDbQueryResultMap] = useState<Record<string, ReadOnlySqliteQueryResult>>({});

  useEffect(() => {
    setLoading(true);
    Promise.all([
      localStore.getExtractionReport(projectId),
      localStore.getDecompilerData(projectId),
      advancedStorage.getSnapshot(projectId),
      advancedStorage.getPrivacySettings(projectId),
    ])
      .then(([ext, dec, snap, priv]) => {
        setExtraction(ext ?? null);
        setDecompilerData(dec ?? null);
        setSnapshot(snap ?? null);
        setPrivacy(priv);
        if (snap && snap.nativeReport.elfResults.length > 0) {
          setSelectedElfPath(snap.nativeReport.elfResults[0].archivePath);
        }
      })
      .finally(() => setLoading(false));
  }, [projectId]);

  const registry = useMemo(
    () =>
      buildAdvancedToolsRegistry({
        disabledToolIds: privacy.disabledToolIds,
        runtimeNetworkProviderAvailable: false,
        runtimeDatabaseProviderAvailable: false,
        isDebuggableTarget: Boolean(extraction?.manifestOverview?.debuggable),
        isBrowserEnvironment: true,
      }),
    [privacy.disabledToolIds, extraction?.manifestOverview?.debuggable],
  );

  const runAnalysis = async () => {
    setRunning(true);
    try {
      const snap = await runAdvancedInspectionSuite({
        project,
        extraction,
        decompilerData,
        readBytes: (archivePath) => localStore.getExtractedEntry(projectId, archivePath),
        privacySettings: privacy,
        runtimeNetworkProvider: null,
        runtimeDatabaseProviderAvailable: false,
      });
      await advancedStorage.saveSnapshot(snap);
      setSnapshot(snap);
      if (snap.nativeReport.elfResults.length > 0) {
        setSelectedElfPath(snap.nativeReport.elfResults[0].archivePath);
      }
      recordActivity(
        'Advanced Inspection Run',
        `${project?.name ?? projectId}: ${snap.nativeReport.libraries.length} native libs, ${snap.manifestReport.permissions.length} perms, ${snap.diagnostics.length} diagnostics.`,
      );
      showSnackbar('Advanced static inspection complete.');
    } finally {
      setRunning(false);
    }
  };

  const toggleToolEnabled = async (toolId: AdvancedToolId) => {
    const exists = privacy.disabledToolIds.includes(toolId);
    const nextDisabled = exists
      ? privacy.disabledToolIds.filter((id) => id !== toolId)
      : [...privacy.disabledToolIds, toolId];
    const nextPrivacy: AdvancedPrivacySettings = {
      ...privacy,
      disabledToolIds: nextDisabled,
    };
    setPrivacy(nextPrivacy);
    await advancedStorage.savePrivacySettings(projectId, nextPrivacy);
    showSnackbar(exists ? 'Tool enabled for this project.' : 'Tool disabled by user.');
  };

  const toggleRuntimePause = async () => {
    const nextPrivacy: AdvancedPrivacySettings = {
      ...privacy,
      runtimeCollectionPaused: !privacy.runtimeCollectionPaused,
    };
    setPrivacy(nextPrivacy);
    await advancedStorage.savePrivacySettings(projectId, nextPrivacy);
    showSnackbar(
      nextPrivacy.runtimeCollectionPaused
        ? 'Optional runtime collection paused.'
        : 'Runtime collection ready (no authorized provider connected in browser).',
    );
  };

  const exportReport = () => {
    if (!snapshot) return;
    const json = exportRedactedAdvancedReport(snapshot);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(project?.packageNameHint ?? projectId).replace(/[^a-z0-9._-]/gi, '_')}-advanced-report-redacted.json`;
    a.click();
    URL.revokeObjectURL(url);
    showSnackbar('Redacted JSON report exported.');
  };

  const clearProjectData = async () => {
    await advancedStorage.deleteProjectAdvancedData(projectId);
    setSnapshot(null);
    setSelectedElfPath(null);
    setPrivacy({ ...DEFAULT_ADVANCED_PRIVACY, disabledToolIds: [...DEFAULT_ADVANCED_PRIVACY.disabledToolIds] });
    setConfirmDeleteOpen(false);
    recordActivity('Advanced Inspection Cleared', `Deleted advanced inspection data for ${project?.name ?? projectId}.`);
    showSnackbar('Project-local advanced inspection data cleared.');
  };

  const selectedElf =
    snapshot?.nativeReport.elfResults.find((e) => e.archivePath === selectedElfPath) ??
    snapshot?.nativeReport.elfResults[0] ??
    null;

  const filteredDiagnostics = useMemo(() => {
    if (!snapshot) return [];
    if (diagSeverityFilter === 'ALL') return snapshot.diagnostics;
    return snapshot.diagnostics.filter((d) => d.severity === diagSeverityFilter);
  }, [snapshot, diagSeverityFilter]);

  const combinedSecurity = useMemo(
    () =>
      buildCombinedSecurityAnalysis({
        manifest: extraction?.manifestOverview ?? null,
        decompilerData,
        snapshot,
      }),
    [extraction?.manifestOverview, decompilerData, snapshot],
  );

  const securitySummary = useMemo(
    () => summarizeSecurityPosture(combinedSecurity.findings, combinedSecurity.missingEvidence),
    [combinedSecurity],
  );

  const exportSecurityFormat = (format: 'json' | 'markdown' | 'sarif') => {
    const content = exportSecurityReport(combinedSecurity, format);
    const ext = format === 'sarif' ? 'sarif.json' : format === 'markdown' ? 'md' : 'json';
    const mime = format === 'markdown' ? 'text/markdown' : 'application/json';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(project?.packageNameHint ?? projectId).replace(/[^a-z0-9._-]/gi, '_')}-security.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    showSnackbar(`Exported redacted ${format.toUpperCase()} security report.`);
  };

  if (loading) {
    return (
      <div className="min-h-full flex flex-col">
        <SubScreenTopBar title="Advanced Inspection Tools" onBack={goBack} />
        <div className="flex-1 flex items-center justify-center">
          <LoadingIndicator caption="Loading capabilities and privacy settings…" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full flex flex-col">
      <SubScreenTopBar
        title="Advanced Tools"
        subtitle={project ? `${project.name} • Static-first & Privacy-scoped` : projectId}
        onBack={goBack}
        actions={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={runAnalysis}
              disabled={running || !extraction}
              className="rea-btn rea-btn-primary h-9 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45 hover:opacity-90 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />
              <span>{snapshot ? 'Re-Run' : 'Run Analysis'}</span>
            </button>
            <button
              type="button"
              onClick={exportReport}
              disabled={!snapshot}
              aria-label="Export redacted JSON report"
              className="rea-press h-9 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1 disabled:opacity-40 hover:bg-surface-container cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Export</span>
            </button>
            <button
              type="button"
              onClick={() => setConfirmDeleteOpen(true)}
              aria-label="Delete project advanced inspection data"
              className="rea-press h-9 px-2.5 rounded-lg border border-error/40 bg-surface-low text-xs text-error flex items-center gap-1 hover:bg-error-container/30 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Clear</span>
            </button>
          </div>
        }
      />

      <div className="rea-enter w-full max-w-[1160px] mx-auto px-4 py-3 flex flex-col gap-3 pb-10">
        {/* Privacy & Data Governance Bar */}
        <div className="rea-surface-card rounded-xl border border-info/40 bg-info-container/45 px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-ink-primary min-w-0 flex-1">
            <Shield className="h-4 w-4 text-info shrink-0" />
            <span className="leading-snug">
              <strong>Static-safe &amp; project-scoped:</strong> No APK native libraries are executed, sensitive tokens are redacted by default, and original APK files are never modified.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleRuntimePause}
              className="rea-press h-8 px-2.5 rounded-lg border border-outline-variant bg-surface text-[11px] font-medium text-ink-primary flex items-center gap-1.5 hover:bg-surface-container cursor-pointer"
            >
              {privacy.runtimeCollectionPaused ? (
                <>
                  <Play className="h-3 w-3 text-ready" /> Runtime Paused
                </>
              ) : (
                <>
                  <Pause className="h-3 w-3 text-caution" /> Runtime Armed
                </>
              )}
            </button>
            {snapshot && (
              <span className="text-[11px] font-mono-code tabular-nums text-ink-secondary">
                {formatTimestamp(snapshot.generatedAtEpochMs)}
              </span>
            )}
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto pb-1">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`rea-press h-9 px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 border flex items-center gap-1.5 transition-colors cursor-pointer ${
                  active
                    ? 'bg-primary-container border-primary/40 text-on-primary-container'
                    : 'bg-surface-low border-outline-variant text-ink-secondary hover:text-ink-primary hover:bg-surface-container'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {!extraction && activeTab !== 'DASHBOARD' && activeTab !== 'ROOT_ADAPTER' && (
          <EmptyState
            icon={<ShieldCheck className="h-7 w-7" />}
            title="Extraction Required First"
            body="Extract this APK on the Project Detail screen before running advanced static inspection tools."
          />
        )}

        {/* 1. DASHBOARD / CAPABILITIES */}
        {activeTab === 'DASHBOARD' && (
          <div key="DASHBOARD" className="rea-enter flex flex-col gap-3">
            {snapshot && (
              <div className="rea-stagger grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low p-3">
                  <div className="text-[11px] text-ink-secondary">Native Libraries</div>
                  <div className="font-mono-code tabular-nums text-lg font-bold text-ink-primary">{snapshot.nativeReport.libraries.length}</div>
                  <div className="text-[10px] text-ink-secondary">{snapshot.nativeReport.abisDetected.join(', ') || 'None'}</div>
                </div>
                <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low p-3">
                  <div className="text-[11px] text-ink-secondary">Static Net Indicators</div>
                  <div className="font-mono-code tabular-nums text-lg font-bold text-ink-primary">{snapshot.networkReport.staticIndicators.length}</div>
                  <div className="text-[10px] text-ink-secondary tabular-nums">{snapshot.networkReport.runtimeObservations.length} runtime observed</div>
                </div>
                <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low p-3">
                  <div className="text-[11px] text-ink-secondary">Packaged DB Files</div>
                  <div className="font-mono-code tabular-nums text-lg font-bold text-ink-primary">{snapshot.databaseReport.databaseFiles.length}</div>
                  <div className="text-[10px] text-ink-secondary tabular-nums">{snapshot.databaseReport.redactedFieldCount} sensitive cols flagged</div>
                </div>
                <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low p-3">
                  <div className="text-[11px] text-ink-secondary">Diagnostics</div>
                  <div className="font-mono-code tabular-nums text-lg font-bold text-ink-primary">{snapshot.diagnostics.length}</div>
                  <div className="text-[10px] text-ink-secondary tabular-nums">{snapshot.manifestReport.exportedComponentCount} exported comps</div>
                </div>
              </div>
            )}

            <SectionHeader title="Capability Registry & Privacy Boundaries" icon={<ShieldCheck className="h-4.5 w-4.5" />} />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {registry.map((cap) => {
                const isDisabled = privacy.disabledToolIds.includes(cap.id);
                return (
                  <div
                    key={cap.id}
                    className="rea-surface-card rea-card-hover rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-ink-primary">{cap.title}</div>
                        <p className="text-xs text-ink-secondary mt-0.5">{cap.summary}</p>
                      </div>
                      <StatusChip label={toolStateLabel(cap.state)} tone={toolStateTone(cap.state)} />
                    </div>
                    <div className="rounded-lg bg-surface-container p-2 text-[11px] flex flex-col gap-1 text-ink-secondary">
                      <div><strong className="text-ink-primary">Reads:</strong> {cap.readsDescription}</div>
                      <div><strong className="text-ink-primary">Evidence:</strong> {cap.evidenceSource}</div>
                      <div><strong className="text-ink-primary">Requirements:</strong> {cap.requirements}</div>
                      <div><strong className="text-ink-primary">Privacy:</strong> {cap.privacyImpact}</div>
                      <div><strong className="text-ink-primary">Compatibility:</strong> {cap.deviceCompatibility}</div>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-[10px] text-ink-secondary truncate">{cap.limitations[0]}</span>
                      {cap.isOptional && (
                        <button
                          type="button"
                          onClick={() => toggleToolEnabled(cap.id)}
                          className="rea-press h-7 px-2.5 rounded-md border border-outline-variant text-[11px] font-medium text-ink-primary hover:bg-surface-container shrink-0 cursor-pointer"
                        >
                          {isDisabled ? 'Enable' : 'Disable'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <InvestigationToolkitCard
              project={project}
              extraction={extraction}
              decompilerData={decompilerData}
            />
          </div>
        )}

        {/* 2. NATIVE ELF INSPECTOR */}
        {activeTab === 'NATIVE_ELF' && extraction && (
          !snapshot ? (
            <EmptyState
              icon={<Cpu className="h-7 w-7" />}
              title="Run Analysis to Inspect Native Libraries"
              body="Click Run Analysis above to statically parse cached .so files without loading or executing them."
            />
          ) : snapshot.nativeReport.libraries.length === 0 ? (
            <EmptyState
              icon={<Cpu className="h-7 w-7" />}
              title="No Native (.so) Libraries Found"
              body="This APK does not contain any lib/<abi>/*.so files inside the extracted artifact registry."
            />
          ) : (
            <div key="NATIVE_ELF" className="rea-enter flex flex-col gap-3">
              <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low px-3.5 py-2.5 text-xs text-ink-secondary flex items-center justify-between gap-2 flex-wrap">
                <span>
                  <strong className="text-ink-primary">Executed any library:</strong> No (static binary parser only) • ABIs: {snapshot.nativeReport.abisDetected.join(', ') || 'None'}
                </span>
                <span className="font-mono-code tabular-nums text-[11px]">
                  Limits: {formatByteSize(snapshot.nativeReport.parserLimits.maxFileBytes)}/file • {snapshot.nativeReport.parserLimits.maxSymbols} syms
                </span>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-3">
                <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low p-2.5 flex flex-col gap-1.5 max-h-[560px] overflow-y-auto">
                  <div className="text-xs font-semibold text-ink-primary px-1 tabular-nums">Libraries ({snapshot.nativeReport.libraries.length})</div>
                  {snapshot.nativeReport.elfResults.map((res) => (
                    <button
                      key={res.archivePath}
                      type="button"
                      onClick={() => setSelectedElfPath(res.archivePath)}
                      className={`rea-press text-left rounded-lg p-2 flex flex-col gap-0.5 transition-colors cursor-pointer ${
                        selectedElf?.archivePath === res.archivePath
                          ? 'bg-primary-container text-on-primary-container'
                          : 'hover:bg-surface-container text-ink-primary'
                      }`}
                    >
                      <span className="text-xs font-mono-code truncate">{res.archivePath.split('/').pop()}</span>
                      <div className="flex items-center justify-between gap-1 text-[10px] opacity-80 tabular-nums">
                        <span>{res.abi} • {formatByteSize(res.byteSize)}</span>
                        <span>{res.parseStatus}</span>
                      </div>
                    </button>
                  ))}
                </div>

                {selectedElf && (
                  <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="font-mono-code text-sm font-semibold text-ink-primary break-all">{selectedElf.archivePath}</div>
                      <StatusChip
                        label={selectedElf.parseStatus}
                        tone={selectedElf.parseStatus === 'PARSED' ? 'ready' : selectedElf.parseStatus === 'PARSED_WITH_LIMITS' ? 'caution' : 'error'}
                      />
                    </div>

                    {selectedElf.errorMessage && (
                      <div className="rounded-lg border border-error/40 bg-error-container/40 p-2.5 text-xs text-on-error-container">
                        {selectedElf.errorMessage}
                      </div>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div className="rounded-lg bg-surface-container p-2"><div className="text-ink-secondary">Architecture</div><div className="font-mono-code text-ink-primary">{selectedElf.machine}</div></div>
                      <div className="rounded-lg bg-surface-container p-2"><div className="text-ink-secondary">Class / Endian</div><div className="font-mono-code text-ink-primary">{selectedElf.elfClass} / {selectedElf.endianness}</div></div>
                      <div className="rounded-lg bg-surface-container p-2"><div className="text-ink-secondary">Object Type</div><div className="font-mono-code text-ink-primary truncate">{selectedElf.objectType}</div></div>
                      <div className="rounded-lg bg-surface-container p-2"><div className="text-ink-secondary">SHA-256</div><div className="font-mono-code text-ink-primary truncate">{selectedElf.sha256Hex?.slice(0, 12) ?? 'N/A'}…</div></div>
                      <div className="rounded-lg bg-surface-container p-2"><div className="text-ink-secondary">SONAME</div><div className="font-mono-code text-ink-primary truncate">{selectedElf.soname ?? 'None'}</div></div>
                      <div className="rounded-lg bg-surface-container p-2"><div className="text-ink-secondary">Build-ID</div><div className="font-mono-code text-ink-primary truncate">{selectedElf.buildIdHex ? selectedElf.buildIdHex.slice(0, 16) : 'Not present'}</div></div>
                      <div className="rounded-lg bg-surface-container p-2"><div className="text-ink-secondary">Relocations</div><div className="font-mono-code text-ink-primary">{selectedElf.relocationCount ?? 0} ({selectedElf.relocationSections?.length ?? 0} sec)</div></div>
                      <div className="rounded-lg bg-surface-container p-2"><div className="text-ink-secondary">Hardening</div><div className="font-mono-code text-ink-primary">{selectedElf.elfClass === 'UNKNOWN' ? 'Unavailable' : `${selectedElf.hasRelro ? 'RELRO' : 'No RELRO'} • ${selectedElf.hasExecutableStack ? 'Exec Stack' : 'NX'}`}</div></div>
                    </div>

                    {(selectedElf.rpath || selectedElf.runpath || (selectedElf.gnuProperties && selectedElf.gnuProperties.length > 0)) && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {selectedElf.rpath && <StatusChip label={`DT_RPATH: ${selectedElf.rpath}`} tone="caution" />}
                        {selectedElf.runpath && <StatusChip label={`DT_RUNPATH: ${selectedElf.runpath}`} tone="caution" />}
                        {(selectedElf.gnuProperties ?? []).map((gp) => (
                          <StatusChip key={gp} label={`GNU: ${gp}`} tone="info" />
                        ))}
                      </div>
                    )}

                    {selectedElf.abiCompatibilityNote && (
                      <div className="rounded-lg bg-info-container/40 border border-info/30 px-2.5 py-2 text-[11px] text-ink-primary">
                        <strong>ABI Compatibility:</strong> {selectedElf.abiCompatibilityNote}
                      </div>
                    )}

                    {selectedElf.riskIndicators && selectedElf.riskIndicators.length > 0 && (
                      <div>
                        <div className="text-xs font-semibold text-ink-primary mb-1">Binary Hardening &amp; Risk Indicators ({selectedElf.riskIndicators.length})</div>
                        <div className="flex flex-col gap-1.5">
                          {selectedElf.riskIndicators.map((ind) => (
                            <div key={ind.id} className="rounded-lg bg-surface-container p-2 text-[11px] flex flex-col gap-0.5">
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <span className="font-semibold text-ink-primary">{ind.title}</span>
                                <StatusChip label={ind.severity} tone={ind.severity === 'HIGH' ? 'error' : ind.severity === 'WARN' ? 'caution' : 'info'} />
                              </div>
                              <div className="text-ink-secondary">{ind.detail}</div>
                              <div className="text-[10px] text-ink-secondary">{ind.limitation}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {selectedElf.neededLibraries.length > 0 && (
                      <div>
                        <div className="text-xs font-semibold text-ink-primary mb-1">DT_NEEDED Dependencies ({selectedElf.neededLibraries.length})</div>
                        <div className="flex flex-wrap gap-1.5">
                          {selectedElf.neededLibraries.map((dep) => (
                            <StatusChip key={dep} label={dep} tone="secondary" />
                          ))}
                        </div>
                      </div>
                    )}

                    {selectedElf.sections.length > 0 && (
                      <div>
                        <div className="text-xs font-semibold text-ink-primary mb-1">Sections ({selectedElf.sectionCount})</div>
                        <div className="shrink-0 overflow-x-auto rounded-lg border border-outline-variant">
                          <table className="w-full text-[11px] font-mono-code text-left">
                            <thead className="bg-surface-container text-ink-secondary">
                              <tr><th className="px-2 py-1.5">Name</th><th className="px-2 py-1.5">Type</th><th className="px-2 py-1.5">Flags</th><th className="px-2 py-1.5">Offset</th><th className="px-2 py-1.5">Size</th></tr>
                            </thead>
                            <tbody>
                              {selectedElf.sections.slice(0, 30).map((s, i) => (
                                <tr key={`${s.name}-${i}`} className="border-t border-outline-variant/50">
                                  <td className="px-2 py-1 text-ink-primary">{s.name}</td>
                                  <td className="px-2 py-1 text-ink-secondary">{s.type}</td>
                                  <td className="px-2 py-1 text-ink-secondary">{s.flags.join('') || '-'}</td>
                                  <td className="px-2 py-1 text-ink-secondary">{s.offset}</td>
                                  <td className="px-2 py-1 text-ink-secondary">{s.size}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <div className="text-xs font-semibold text-ink-primary mb-1">Exported Symbols ({selectedElf.exportedSymbols.length})</div>
                        <div className="max-h-40 overflow-y-auto rounded-lg bg-surface-container p-2 text-[11px] font-mono-code flex flex-col gap-1">
                          {selectedElf.exportedSymbols.length === 0 ? (
                            <span className="text-ink-secondary">None visible in .dynsym/.symtab.</span>
                          ) : (
                            selectedElf.exportedSymbols.slice(0, 50).map((s, i) => (
                              <span key={i} className="truncate text-ink-primary">{s.symbolType} {s.name}</span>
                            ))
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-ink-primary mb-1">Imported Symbols ({selectedElf.importedSymbols.length})</div>
                        <div className="max-h-40 overflow-y-auto rounded-lg bg-surface-container p-2 text-[11px] font-mono-code flex flex-col gap-1">
                          {selectedElf.importedSymbols.length === 0 ? (
                            <span className="text-ink-secondary">None visible.</span>
                          ) : (
                            selectedElf.importedSymbols.slice(0, 50).map((s, i) => (
                              <span key={i} className="truncate text-ink-secondary">{s.name}</span>
                            ))
                          )}
                        </div>
                      </div>
                    </div>

                    {selectedElf.printableStrings.length > 0 && (
                      <div>
                        <div className="text-xs font-semibold text-ink-primary mb-1">Printable Strings (redacted, {selectedElf.printableStrings.length})</div>
                        <pre className="max-h-36 overflow-y-auto rounded-lg bg-canvas border border-outline-variant p-2 text-[11px] font-mono-code text-ink-secondary whitespace-pre-wrap">
                          {selectedElf.printableStrings.slice(0, 40).join('\n')}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        )}

        {/* 3. NETWORK BEHAVIOR INSPECTOR */}
        {activeTab === 'NETWORK' && extraction && (
          !snapshot ? (
            <EmptyState
              icon={<Globe className="h-7 w-7" />}
              title="Run Analysis to Inspect Network Indicators"
              body="Analyzes declared network permissions, cleartext config, network_security_config.xml, and static URL references without intercepting traffic."
            />
          ) : (
            <div key="NETWORK" className="rea-enter flex flex-col gap-3">
              <div className="rounded-xl border border-caution/40 bg-caution-container/40 px-3.5 py-2.5 text-xs text-caution">
                <strong>Evidence Boundary:</strong> {snapshot.networkReport.falsePositiveNotice}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink-primary">Static Network Indicators ({snapshot.networkReport.staticIndicators.length})</span>
                    <StatusChip label="STATIC ONLY" tone="info" />
                  </div>
                  <div className="text-xs text-ink-secondary">
                    Cleartext flag: <span className="font-mono-code text-ink-primary">{snapshot.networkReport.usesCleartextTraffic === null ? 'Not declared' : String(snapshot.networkReport.usesCleartextTraffic)}</span>
                  </div>
                  {snapshot.networkReport.networkSecurityConfig && (
                    <div className="rounded-lg bg-surface-container p-2.5 text-[11px] flex flex-col gap-1">
                      <div className="font-semibold text-ink-primary">{snapshot.networkReport.networkSecurityConfig.configPath}</div>
                      <div>Base cleartext: {String(snapshot.networkReport.networkSecurityConfig.baseCleartextPermitted ?? 'default')} • Pin-set: {snapshot.networkReport.networkSecurityConfig.hasPinSet ? `Yes (${snapshot.networkReport.networkSecurityConfig.pinDigestsCount} digests)` : 'No'}</div>
                      {snapshot.networkReport.networkSecurityConfig.hasPinSet && (
                        <div>
                          Algorithms: {snapshot.networkReport.networkSecurityConfig.pinAlgorithms?.join(', ') || 'SHA-256'}
                          {snapshot.networkReport.networkSecurityConfig.pinExpiration ? ` • Expires: ${snapshot.networkReport.networkSecurityConfig.pinExpiration}` : ' • No expiration set'}
                        </div>
                      )}
                      <div>
                        Trusts user CAs: {String(snapshot.networkReport.networkSecurityConfig.trustsUserCertificates)}
                        {snapshot.networkReport.networkSecurityConfig.debugOverridesPresent
                          ? ` • debug-overrides present (user CAs: ${String(snapshot.networkReport.networkSecurityConfig.debugOverridesTrustsUserCerts)})`
                          : ''}
                      </div>
                    </div>
                  )}
                  <div className="max-h-72 overflow-y-auto flex flex-col gap-1.5">
                    {snapshot.networkReport.staticIndicators.length === 0 ? (
                      <p className="text-xs text-ink-secondary">No static network indicators found.</p>
                    ) : (
                      snapshot.networkReport.staticIndicators.map((ind) => (
                        <div key={ind.id} className="rounded-lg bg-surface-container p-2 text-xs flex flex-col gap-0.5">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-mono-code text-[11px] text-ink-primary break-all">{ind.value}</span>
                            <div className="flex items-center gap-1 shrink-0">
                              {ind.scheme && <StatusChip label={ind.scheme.toUpperCase()} tone={ind.scheme === 'http' || ind.scheme === 'ws' ? 'caution' : 'info'} />}
                              {ind.isSampleOrTestHost && <StatusChip label="Sample/Test" tone="secondary" />}
                              <StatusChip label={ind.confidence} tone={ind.confidence === 'HIGH' ? 'ready' : ind.confidence === 'MEDIUM' ? 'caution' : 'secondary'} />
                            </div>
                          </div>
                          <div className="text-[10px] text-ink-secondary">
                            {ind.evidence.location} • {ind.note}
                            {ind.redactionsApplied > 0 ? ` • ${ind.redactionsApplied} secret(s) redacted` : ''}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink-primary flex items-center gap-1.5"><Activity className="h-4 w-4 text-primary" /> Runtime Metadata</span>
                    <StatusChip label={snapshot.networkReport.runtimeProviderAvailable ? 'CONNECTED' : 'UNAVAILABLE'} tone={snapshot.networkReport.runtimeProviderAvailable ? 'ready' : 'secondary'} />
                  </div>
                  <p className="text-xs text-ink-secondary">{snapshot.networkReport.runtimeProviderStatus}</p>
                  <div className="rounded-lg bg-surface-container p-2.5 text-[11px] text-ink-secondary flex flex-col gap-1">
                    {snapshot.networkReport.tlsPinningLimitations.map((lim, i) => (
                      <div key={i}>• {lim}</div>
                    ))}
                    {snapshot.networkReport.privacyGuarantees.map((g, i) => (
                      <div key={i}>• {g}</div>
                    ))}
                  </div>
                  {snapshot.networkReport.runtimeObservations.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-outline-variant p-3 text-xs text-ink-secondary text-center">
                      No verified runtime network observations recorded.
                    </div>
                  ) : (
                    snapshot.networkReport.runtimeObservations.map((obs) => (
                      <div key={obs.id} className="rounded-lg bg-surface-container p-2 text-xs">
                        <div className="font-mono-code text-ink-primary">{obs.domain}:{obs.port ?? '?'} ({obs.protocol})</div>
                        <div className="text-[10px] text-ink-secondary">{obs.providerId} • TLS: {obs.tlsVersion ?? 'Unknown'}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )
        )}

        {/* 4. DATABASE & LOCAL STORAGE */}
        {activeTab === 'DATABASE' && extraction && (
          !snapshot ? (
            <EmptyState
              icon={<Database className="h-7 w-7" />}
              title="Run Analysis to Inspect Packaged Databases"
              body="Parses static SQLite headers and schemas where readable and flags sensitive columns without dumping row payloads."
            />
          ) : (
            <div className="flex flex-col gap-3">
              <div className="rounded-xl border border-outline-variant bg-surface-low p-3.5 text-xs text-ink-secondary flex items-center justify-between gap-2 flex-wrap">
                <span>{snapshot.databaseReport.runtimeProviderStatus}</span>
                <StatusChip label="REDACTION ACTIVE" tone="ready" />
              </div>

              {snapshot.databaseReport.databaseFiles.length === 0 ? (
                <div className="rounded-xl border border-outline-variant bg-surface-low p-4 text-xs text-ink-secondary">
                  No packaged `.db`, `.sqlite`, or `.sqlite3` files found inside this archive.
                </div>
              ) : (
                snapshot.databaseReport.databaseFiles.map((db) => {
                  const queryText = dbQueryMap[db.archivePath] ?? 'SELECT * FROM sqlite_master';
                  const queryResult = dbQueryResultMap[db.archivePath];
                  return (
                    <div key={db.archivePath} className="rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-mono-code text-xs font-semibold text-ink-primary">{db.archivePath}</span>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <StatusChip label="STATIC PACKAGED FILE" tone="info" />
                          {db.integrity && (
                            <StatusChip
                              label={`Integrity: ${db.integrity.status}`}
                              tone={db.integrity.status === 'OK' ? 'ready' : db.integrity.status === 'WARNING' ? 'caution' : 'error'}
                            />
                          )}
                          <StatusChip label={db.parseStatus} tone={db.parseStatus === 'PARSED' ? 'ready' : db.parseStatus === 'HEADER_ONLY' ? 'caution' : 'error'} />
                        </div>
                      </div>
                      <div className="text-[11px] font-mono-code text-ink-secondary">
                        Size: {formatByteSize(db.byteSize)} • Page: {db.pageSize ?? 'N/A'} • Encoding: {db.textEncoding ?? 'N/A'} • Schema v{db.schemaVersion ?? '?'} • Mode: {db.journalMode ?? 'UNKNOWN'}
                      </div>
                      <div className="text-[11px] text-ink-secondary flex flex-wrap gap-3">
                        <span>WAL companion: <strong className="text-ink-primary">{db.walCompanionPresent ? 'Present' : 'No'}</strong></span>
                        <span>SHM companion: <strong className="text-ink-primary">{db.shmCompanionPresent ? 'Present' : 'No'}</strong></span>
                        <span>Rollback journal: <strong className="text-ink-primary">{db.rollbackJournalPresent ? 'Present' : 'No'}</strong></span>
                        <span>Views: <strong className="text-ink-primary">{db.views?.length ?? 0}</strong></span>
                        <span>Indexes: <strong className="text-ink-primary">{db.indexes?.length ?? 0}</strong></span>
                        <span>Triggers: <strong className="text-ink-primary">{db.triggers?.length ?? 0}</strong></span>
                      </div>
                      {db.integrity && db.integrity.notes.length > 0 && (
                        <div className="rounded-lg bg-surface-container p-2 text-[11px] text-ink-secondary flex flex-col gap-0.5">
                          {db.integrity.notes.map((note, idx) => (
                            <div key={idx}>• {note}</div>
                          ))}
                        </div>
                      )}
                      {db.warnings.map((w, i) => (
                        <div key={i} className="text-[11px] text-caution">• {w}</div>
                      ))}
                      {db.tables.map((tbl) => (
                        <div key={tbl.tableName} className="rounded-lg bg-surface-container p-2.5 flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-mono-code font-semibold text-ink-primary">TABLE {tbl.tableName}</span>
                            {tbl.sampleRowsRedactedCount > 0 && (
                              <StatusChip label={`${tbl.sampleRowsRedactedCount} sensitive col(s)`} tone="caution" />
                            )}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {tbl.columns.map((col) => (
                              <span
                                key={col.name}
                                className={`text-[10px] font-mono-code px-1.5 py-0.5 rounded border ${
                                  col.isSensitiveName
                                    ? 'border-caution/50 bg-caution-container/40 text-caution'
                                    : 'border-outline-variant bg-surface text-ink-secondary'
                                }`}
                              >
                                {col.name}: {col.type}{col.isSensitiveName ? ' [REDACTED]' : ''}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}

                      {([...(db.views ?? []), ...(db.indexes ?? []), ...(db.triggers ?? [])]).length > 0 && (
                        <div className="rounded-lg bg-surface-container p-2.5 flex flex-col gap-1">
                          <div className="text-[11px] font-semibold text-ink-primary">Views, Indexes &amp; Triggers</div>
                          {[...(db.views ?? []), ...(db.indexes ?? []), ...(db.triggers ?? [])].map((obj, idx) => (
                            <div key={`${obj.objectType}-${obj.name}-${idx}`} className="text-[10px] font-mono-code text-ink-secondary break-all">
                              <strong className="text-ink-primary uppercase">{obj.objectType}</strong> {obj.name} ({obj.tableName})
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Bounded Read-Only Schema & Row Query */}
                      <div className="rounded-lg border border-outline-variant bg-canvas p-2.5 flex flex-col gap-2">
                        <label
                          htmlFor={`ro-sql-${db.archivePath.replace(/[^a-z0-9]/gi, '_')}`}
                          className="text-[11px] font-semibold text-ink-primary"
                        >
                          Read-Only SQLite Query (mutating SQL blocked; sensitive columns auto-redacted)
                        </label>
                        <div className="flex items-center gap-2 flex-col sm:flex-row">
                          <input
                            id={`ro-sql-${db.archivePath.replace(/[^a-z0-9]/gi, '_')}`}
                            type="text"
                            value={queryText}
                            onChange={(e) =>
                              setDbQueryMap((prev) => ({ ...prev, [db.archivePath]: e.target.value }))
                            }
                            placeholder="SELECT * FROM sqlite_master"
                            className="w-full h-8 px-2.5 rounded-md border border-outline-variant bg-surface text-[11px] font-mono-code text-ink-primary"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              const rawBytes = await localStore.getExtractedEntry(projectId, db.archivePath);
                              const res = runReadOnlySqliteInspectQuery(db, queryText, 50, rawBytes ?? undefined);
                              setDbQueryResultMap((prev) => ({ ...prev, [db.archivePath]: res }));
                            }}
                            className="rea-btn rea-btn-primary h-8 px-3 rounded-md bg-primary text-on-primary text-[11px] font-semibold shrink-0 hover:opacity-90 cursor-pointer"
                          >
                            Run Read-Only
                          </button>
                        </div>
                        {queryResult && (
                          <div className="text-[11px] flex flex-col gap-1">
                            {!queryResult.allowed ? (
                              <div className="text-error">{queryResult.error}</div>
                            ) : (
                              <>
                                <div className="text-[10px] text-ink-secondary">{queryResult.note}</div>
                                <div className="shrink-0 overflow-x-auto rounded border border-outline-variant">
                                  <table className="w-full text-[10px] font-mono-code text-left">
                                    <thead className="bg-surface-container text-ink-secondary">
                                      <tr>
                                        {queryResult.columns.map((c) => (
                                          <th key={c} className="px-2 py-1">{c}</th>
                                        ))}
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {queryResult.rows.length === 0 ? (
                                        <tr>
                                          <td colSpan={queryResult.columns.length} className="px-2 py-1.5 text-ink-secondary">
                                            0 metadata rows returned.
                                          </td>
                                        </tr>
                                      ) : (
                                        queryResult.rows.map((r, rIdx) => (
                                          <tr key={rIdx} className="border-t border-outline-variant/50">
                                            {r.map((cell, cIdx) => (
                                              <td key={cIdx} className="px-2 py-1 text-ink-primary break-all">{cell}</td>
                                            ))}
                                          </tr>
                                        ))
                                      )}
                                    </tbody>
                                  </table>
                                </div>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              <div className="rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2">
                <div className="text-xs font-semibold text-ink-primary">
                  Storage Permissions &amp; Code API References ({snapshot.databaseReport.codeAndPermissionReferences.length})
                </div>
                {snapshot.databaseReport.codeAndPermissionReferences.length === 0 ? (
                  <p className="text-xs text-ink-secondary">No storage permissions or SQLite/Room/DataStore references detected.</p>
                ) : (
                  <div className="flex flex-col gap-1.5 max-h-64 overflow-y-auto">
                    {snapshot.databaseReport.codeAndPermissionReferences.map((r, i) => (
                      <div key={i} className="rounded-lg bg-surface-container px-2.5 py-1.5 text-xs flex items-center justify-between gap-2">
                        <span className="text-ink-primary truncate">{r.label}</span>
                        <span className="text-[10px] font-mono-code text-ink-secondary shrink-0">{r.evidence.location}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )
        )}

        {/* 5. MANIFEST & PERMISSIONS */}
        {activeTab === 'MANIFEST' && extraction && (
          !snapshot ? (
            <EmptyState
              icon={<Lock className="h-7 w-7" />}
              title="Run Analysis to Inspect Manifest & Permissions"
              body="Generates neutral, evidence-backed summaries of permissions, SDK constraints, and exported components."
            />
          ) : (
            <div className="flex flex-col gap-3">
              <div className="rounded-xl border border-info/40 bg-info-container/45 px-3.5 py-2 text-xs text-ink-primary">
                {snapshot.manifestReport.runtimeGrantDisclaimer}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="rounded-lg border border-outline-variant bg-surface-low p-2.5">
                  <div className="text-ink-secondary">SDK Range</div>
                  <div className="font-mono-code text-ink-primary font-semibold">
                    {snapshot.manifestReport.minSdkVersion ?? '?'} → {snapshot.manifestReport.targetSdkVersion ?? '?'}
                  </div>
                </div>
                <div className="rounded-lg border border-outline-variant bg-surface-low p-2.5">
                  <div className="text-ink-secondary">Debuggable</div>
                  <div className="font-mono-code text-ink-primary font-semibold">{String(snapshot.manifestReport.debuggable ?? 'unknown')}</div>
                </div>
                <div className="rounded-lg border border-outline-variant bg-surface-low p-2.5">
                  <div className="text-ink-secondary">Allow Backup</div>
                  <div className="font-mono-code text-ink-primary font-semibold">{String(snapshot.manifestReport.allowBackup ?? 'not set')}</div>
                </div>
                <div className="rounded-lg border border-outline-variant bg-surface-low p-2.5">
                  <div className="text-ink-secondary">Cleartext Traffic</div>
                  <div className="font-mono-code text-ink-primary font-semibold">{String(snapshot.manifestReport.usesCleartextTraffic ?? 'not set')}</div>
                </div>
              </div>

              <div className="rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2">
                <div className="text-xs font-semibold text-ink-primary">
                  Requested Permissions ({snapshot.manifestReport.permissions.length}) • {snapshot.manifestReport.sensitivePermissionCount} sensitive
                </div>
                {snapshot.manifestReport.permissions.length === 0 ? (
                  <p className="text-xs text-ink-secondary">No permissions declared in manifest.</p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {snapshot.manifestReport.permissions.map((p) => (
                      <div key={p.name} className="rounded-lg bg-surface-container p-2.5 flex flex-col gap-1">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-mono-code text-xs font-semibold text-ink-primary">{p.shortName}</span>
                          <div className="flex items-center gap-1.5">
                            <StatusChip label={p.group} tone="secondary" />
                            <StatusChip label={p.protectionLevel} tone={p.isSensitive ? 'caution' : 'info'} />
                          </div>
                        </div>
                        <p className="text-[11px] text-ink-secondary">{p.neutralExplanation}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2">
                <div className="text-xs font-semibold text-ink-primary">
                  Components ({snapshot.manifestReport.components.length}) • {snapshot.manifestReport.exportedComponentCount} exported
                </div>
                <div className="flex flex-col gap-1.5 max-h-72 overflow-y-auto">
                  {snapshot.manifestReport.components.map((c, idx) => (
                    <div key={`${c.kind}-${c.name}-${idx}`} className="rounded-lg bg-surface-container p-2.5 flex flex-col gap-1">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-mono-code text-xs text-ink-primary break-all">{c.name}</span>
                        <div className="flex items-center gap-1.5">
                          <StatusChip label={c.kind} tone="info" />
                          <StatusChip label={c.exported ? 'EXPORTED' : 'INTERNAL'} tone={c.exported ? 'caution' : 'ready'} />
                        </div>
                      </div>
                      <div className="text-[10px] text-ink-secondary">{c.effectiveExportedReason}</div>
                      {(c.requiredPermission || c.providerAuthorities) && (
                        <div className="text-[10px] font-mono-code text-ink-secondary">
                          {c.requiredPermission ? `permission: ${c.requiredPermission} ` : ''}
                          {c.providerAuthorities ? `authorities: ${c.providerAuthorities}` : ''}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )
        )}

        {/* 5b. SECURITY POSTURE & SARIF 2.1.0 EXPORT */}
        {activeTab === 'SECURITY' && extraction && (
          <div key="SECURITY" className="rea-enter flex flex-col gap-3">
            <div className="rea-surface-card rounded-xl border border-info/40 bg-info-container/40 px-3.5 py-2.5 text-xs text-ink-primary flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <span className="leading-snug">
                <strong>Static Posture Only:</strong> {combinedSecurity.caveat}
              </span>
              <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                <button
                  type="button"
                  onClick={() => exportSecurityFormat('sarif')}
                  className="rea-btn rea-btn-primary h-8 px-2.5 rounded-lg bg-primary text-on-primary text-[11px] font-semibold flex items-center gap-1 hover:opacity-90 cursor-pointer"
                >
                  <Download className="h-3 w-3" />
                  SARIF 2.1.0
                </button>
                <button
                  type="button"
                  onClick={() => exportSecurityFormat('json')}
                  className="rea-press h-8 px-2.5 rounded-lg border border-outline-variant bg-surface text-[11px] font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
                >
                  JSON
                </button>
                <button
                  type="button"
                  onClick={() => exportSecurityFormat('markdown')}
                  className="rea-press h-8 px-2.5 rounded-lg border border-outline-variant bg-surface text-[11px] font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
                >
                  Markdown
                </button>
              </div>
            </div>

            <div className="rea-stagger grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
              <div className="rea-surface-card rounded-lg border border-outline-variant bg-surface-low p-2.5">
                <div className="text-ink-secondary">Active Findings</div>
                <div className="font-mono-code tabular-nums text-base font-bold text-ink-primary">{securitySummary.totalActive}</div>
              </div>
              <div className="rea-surface-card rounded-lg border border-outline-variant bg-surface-low p-2.5">
                <div className="text-ink-secondary">High</div>
                <div className="font-mono-code tabular-nums text-base font-bold text-error">{securitySummary.bySeverity.HIGH}</div>
              </div>
              <div className="rea-surface-card rounded-lg border border-outline-variant bg-surface-low p-2.5">
                <div className="text-ink-secondary">Medium</div>
                <div className="font-mono-code tabular-nums text-base font-bold text-caution">{securitySummary.bySeverity.MEDIUM}</div>
              </div>
              <div className="rea-surface-card rounded-lg border border-outline-variant bg-surface-low p-2.5">
                <div className="text-ink-secondary">Low / Info</div>
                <div className="font-mono-code tabular-nums text-base font-bold text-ink-primary">{securitySummary.bySeverity.LOW + securitySummary.bySeverity.INFO}</div>
              </div>
              <div className="rea-surface-card rounded-lg border border-outline-variant bg-surface-low p-2.5">
                <div className="text-ink-secondary">Evidence Gaps</div>
                <div className="font-mono-code tabular-nums text-base font-bold text-ink-primary">{securitySummary.missingEvidenceCount}</div>
              </div>
            </div>

            {combinedSecurity.missingEvidence.length > 0 && (
              <div className="rounded-xl border border-caution/40 bg-caution-container/35 p-3 text-xs text-ink-primary flex flex-col gap-1">
                <div className="font-semibold">Missing Evidence (absent evidence never implies safety)</div>
                {combinedSecurity.missingEvidence.map((gap, i) => (
                  <div key={i} className="text-[11px] text-ink-secondary">• {gap}</div>
                ))}
              </div>
            )}

            {combinedSecurity.findings.length === 0 ? (
              <div className="rounded-xl border border-outline-variant bg-surface-low p-4 text-xs text-ink-secondary text-center">
                No static security indicators matched the currently available artifacts.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {combinedSecurity.findings.map((f) => (
                  <div key={f.findingId} className="rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-1.5">
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-ink-primary">{f.ruleId} v{f.ruleVersion} — {f.title}</div>
                        <div className="text-[10px] font-mono-code text-ink-secondary">{f.affectedComponent}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                        <StatusChip label="STATIC" tone="info" />
                        <StatusChip label={f.confidence === 'CONFIRMED_FACT' ? 'CONFIRMED' : 'HEURISTIC'} tone="secondary" />
                        <StatusChip
                          label={f.severity}
                          tone={f.severity === 'HIGH' ? 'error' : f.severity === 'MEDIUM' ? 'caution' : 'info'}
                        />
                      </div>
                    </div>
                    <p className="text-xs text-ink-secondary">{f.explanation}</p>
                    {f.evidence.map((e, i) => (
                      <div key={i} className="rounded bg-surface-container px-2.5 py-1.5 text-[10px] font-mono-code text-ink-secondary break-all">
                        {e.artifactPath}{e.lineOrOffset ? ` (${e.lineOrOffset})` : ''}: {e.snippet}
                      </div>
                    ))}
                    <div className="text-[11px] text-ink-secondary">
                      <strong className="text-ink-primary">Remediation:</strong> {f.remediation}
                    </div>
                    <div className="text-[10px] text-ink-secondary">
                      <strong className="text-ink-primary">Caveat:</strong> {f.falsePositiveNote}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 6. RESOURCE & COMPONENT DIAGNOSTICS */}
        {activeTab === 'DIAGNOSTICS' && extraction && (
          !snapshot ? (
            <EmptyState
              icon={<FileWarning className="h-7 w-7" />}
              title="Run Analysis to View Diagnostics"
              body="Checks duplicate/unresolved resources, missing density hints, exported components, custom views, large assets, and ABI gaps."
            />
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-1.5 flex-wrap">
                {(['ALL', 'HIGH', 'WARN', 'NOTICE', 'INFO'] as const).map((sev) => (
                  <FilterChip
                    key={sev}
                    selected={diagSeverityFilter === sev}
                    onClick={() => setDiagSeverityFilter(sev)}
                    label={sev}
                  />
                ))}
              </div>
              {filteredDiagnostics.length === 0 ? (
                <div className="rounded-xl border border-outline-variant bg-surface-low p-4 text-xs text-ink-secondary text-center">
                  No diagnostics match the selected filter.
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {filteredDiagnostics.map((d) => (
                    <div key={d.id} className="rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-1.5">
                      <div className="flex items-start justify-between gap-2 flex-wrap">
                        <div className="text-xs font-semibold text-ink-primary">{d.title}</div>
                        <div className="flex items-center gap-1.5">
                          <StatusChip label={d.severity} tone={severityTone(d.severity)} />
                          <StatusChip label={`CONF: ${d.confidence}`} tone="secondary" />
                        </div>
                      </div>
                      <p className="text-xs text-ink-secondary">{d.explanation}</p>
                      <div className="rounded-lg bg-surface-container p-2 text-[11px] text-ink-secondary flex flex-col gap-0.5">
                        <div><strong className="text-ink-primary">Evidence:</strong> <span className="font-mono-code">{d.evidence.location}</span></div>
                        <div><strong className="text-ink-primary">Rationale:</strong> {d.severityRationale}</div>
                        <div><strong className="text-ink-primary">Limitation:</strong> {d.limitation}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        )}

        {/* 7. OPTIONAL ROOT ADAPTER (fail closed, disabled by default) */}
        {activeTab === 'ROOT_ADAPTER' && (
          <div key="ROOT_ADAPTER" className="rea-surface-card rea-enter rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
                <AlertTriangle className="h-4.5 w-4.5 text-caution" />
                Optional Root-Dependent Adapter (Isolated)
              </div>
              <StatusChip label="DISABLED / FAIL-CLOSED" tone="secondary" />
            </div>
            <p className="text-xs text-ink-secondary">
              Root access is <strong>never required or encouraged</strong> for standard APK inspection. This optional adapter remains separate from core tools, never requests root automatically, never alters system security settings, and never reads unrelated applications.
            </p>
            <div className="rounded-lg bg-surface-container p-3 text-xs text-ink-secondary flex flex-col gap-1">
              <div><strong className="text-ink-primary">Environment supported:</strong> No (unprivileged browser sandbox)</div>
              <div><strong className="text-ink-primary">Session enabled:</strong> {String(rootState.enabledForSession)}</div>
              <div><strong className="text-ink-primary">Status:</strong> {rootState.failClosedReason}</div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmRootOpen(true)}
                className="rea-press h-10 px-4 rounded-xl border border-outline-variant text-xs font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
              >
                Request Session Check (Fails Closed)
              </button>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmRootOpen}
        title="Optional Root Adapter — Risk Disclosure"
        body="Privileged root inspection carries security risks and is NOT recommended or required for APK analysis. This app will never change system protections or inspect unrelated apps. Continuing checks whether a verified isolated privileged bridge exists and fails closed when unavailable."
        confirmLabel="Acknowledge & Check"
        isDestructive={false}
        onConfirm={() => {
          setConfirmRootOpen(false);
          const next = attemptRootSessionOptIn(rootState, true);
          setRootState(next);
          showSnackbar('Failed closed: no supported root adapter available.');
        }}
        onCancel={() => {
          setConfirmRootOpen(false);
          setRootState(attemptRootSessionOptIn(rootState, false));
        }}
      />

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Clear Project Advanced Inspection Data?"
        body="Deletes only this project's saved advanced inspection reports and privacy toggles inside apk_inspector_advanced_db. Original APK files, extracted artifacts, and other projects are untouched."
        confirmLabel="Clear Data"
        isDestructive
        onConfirm={clearProjectData}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
    </div>
  );
}

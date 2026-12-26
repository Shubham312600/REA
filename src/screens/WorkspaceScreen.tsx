import React, { useEffect, useState, useSyncExternalStore } from 'react';
import {
  Code2,
  FileEdit,
  FolderOpen,
  GitBranch,
  Layers,
  Minus,
  Plus,
  Shield,
  Smartphone,
  Terminal,
} from 'lucide-react';
import type { DecompilerProjectData, RuntimeSessionSummary } from '../core/models';
import { formatByteSize, formatVersionDisplay } from '../core/format';
import { localStore } from '../core/storage';
import { derivePreviewCapabilities } from '../core/providers';
import { emulatorSessionStore } from '../features/emulator/emulatorSessionStore';
import { useAppState } from '../state/AppStateContext';
import {
  FeatureUnavailableNotice,
  FilterChip,
  StatusChip,
  WorkspacePanel,
  validationStatusTone,
} from '../components/WorkstationUI';

type WorkspaceTab = 'ACTUAL_PREVIEW' | 'RECONSTRUCTED_PREVIEW' | 'CODE' | 'EXECUTION';
type PreviewMode = 'ACTUAL' | 'RECONSTRUCTED';

export function WorkspaceScreen() {
  const { selectedProject, settings, navigate, nativeHandshake, pluginHealth } = useAppState();
  const emulatorSnapshot = useSyncExternalStore(
    (cb) => emulatorSessionStore.subscribe(cb),
    () => emulatorSessionStore.getSnapshot(),
    () => emulatorSessionStore.getSnapshot(),
  );
  const previewCapabilities = derivePreviewCapabilities(nativeHandshake, pluginHealth, emulatorSnapshot);
  const isNativeAndroid = previewCapabilities.hostRuntime === 'android-native';
  const isExternalEmulator = previewCapabilities.hostRuntime === 'external-emulator';
  const [isWide, setIsWide] = useState(() => window.innerWidth >= 768 || window.innerWidth > window.innerHeight);
  const [portraitMode, setPortraitMode] = useState<'COMPACT_TABS' | 'SPLIT_PANELS'>(() =>
    settings.defaultWorkspaceLayout === 'SPLIT_PANELS' ? 'SPLIT_PANELS' : 'COMPACT_TABS',
  );
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('RECONSTRUCTED_PREVIEW');
  const [previewMode, setPreviewMode] = useState<PreviewMode>('RECONSTRUCTED');
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [executionExpanded, setExecutionExpanded] = useState(true);
  const [decompilerData, setDecompilerData] = useState<DecompilerProjectData | null>(null);
  const [runtimeSessions, setRuntimeSessions] = useState<RuntimeSessionSummary[]>([]);

  useEffect(() => {
    const onResize = () => {
      setIsWide(window.innerWidth >= 768 || window.innerWidth > window.innerHeight);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!selectedProject) {
      setDecompilerData(null);
      setRuntimeSessions([]);
      return;
    }
    localStore.getDecompilerData(selectedProject.id).then((d) => setDecompilerData(d ?? null));
    setRuntimeSessions(localStore.getRuntimeSessions(selectedProject.id));
  }, [selectedProject]);

  const adjustSplit = (delta: number) => {
    setSplitRatio((prev) => Math.max(0.3, Math.min(0.7, Number((prev + delta).toFixed(2)))));
  };

  const hasExtraction = (selectedProject?.latestExtractionVersion ?? 0) > 0;
  const layoutCount = decompilerData?.xmlDocuments.filter((d) => d.type === 'layout').length ?? 0;
  const latestRuntime = runtimeSessions[0] ?? null;

  const previewPanel = (
    <WorkspacePanel
      title="Preview Panel"
      icon={previewMode === 'ACTUAL' ? <Smartphone className="h-4 w-4" /> : <Layers className="h-4 w-4" />}
      statusLabel={
        previewMode === 'ACTUAL'
          ? !selectedProject
            ? 'No Project'
            : isExternalEmulator
            ? 'Live Emulator'
            : isNativeAndroid
            ? previewCapabilities.canInstallApk
              ? 'Native Ready'
              : 'Setup Needed'
            : 'Browser Only'
          : hasExtraction
          ? 'Static Ready'
          : 'Needs Extract'
      }
      statusTone={
        previewMode === 'ACTUAL'
          ? isExternalEmulator || (isNativeAndroid && previewCapabilities.canInstallApk)
            ? 'info'
            : 'caution'
          : hasExtraction
          ? 'info'
          : 'caution'
      }
    >
      <div className="flex items-center gap-2">
        <FilterChip
          selected={previewMode === 'ACTUAL'}
          onClick={() => setPreviewMode('ACTUAL')}
          label="Actual Preview"
          className="flex-1"
        />
        <FilterChip
          selected={previewMode === 'RECONSTRUCTED'}
          onClick={() => setPreviewMode('RECONSTRUCTED')}
          label="Reconstructed"
          className="flex-1"
        />
      </div>

      {previewMode === 'ACTUAL' && selectedProject ? (
        <div className="flex flex-col gap-2">
          <div className="rounded-lg border border-caution/45 bg-caution-container p-2.5 flex flex-col gap-1">
            <span className="text-[11px] font-mono-code font-medium text-caution">
              {isExternalEmulator
                ? 'Live Docker Emulator Mode • Executes target APK in an isolated self-hosted emulator container.'
                : 'Actual OS Runtime Mode • Runs as separate Android app, never embedded inside inspector UI.'}
            </span>
            <p className="text-xs text-ink-primary">
              {isExternalEmulator
                ? `Connected to ${previewCapabilities.hostLabel}. Session state: ${previewCapabilities.emulatorSessionState ?? 'DISCONNECTED'}.`
                : isNativeAndroid
                ? `Connected to ${previewCapabilities.hostLabel} (${previewCapabilities.verifiedPluginsReady}/${previewCapabilities.verifiedPluginsTotal} plugins READY). ${previewCapabilities.canInstallApk ? 'User-confirmed PackageInstaller flow is available.' : previewCapabilities.limitations[0] ?? 'Complete installer setup before installing.'}`
                : 'Pre-launch SDK, ABI, split completeness, and signing certificate checks are available. Native PackageInstaller launch is unavailable in web browsers.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate({ name: 'actual_preview', projectId: selectedProject.id })}
            className="w-full h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-90"
          >
            <Smartphone className="h-4 w-4" /> Open Actual App Preview
          </button>
        </div>
      ) : previewMode === 'ACTUAL' ? (
        <FeatureUnavailableNotice
          title="Actual Preview"
          description="Select an indexed APK project from Projects to inspect pre-launch compatibility checks."
          icon={<Smartphone className="h-4 w-4" />}
        />
      ) : hasExtraction && selectedProject ? (
        <div className="flex flex-col gap-2">
          <div className="rounded-lg border border-info/40 bg-info-container p-2.5 flex flex-col gap-1">
            <span className="text-[11px] font-mono-code font-medium text-info">
              Reconstructed Static Estimate • Not Live App Runtime
            </span>
            <p className="text-xs text-ink-primary">
              Static non-executing UI estimate ready • {layoutCount} layout(s) decoded for 411×891dp (xxhdpi, default).
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate({ name: 'preview', projectId: selectedProject.id })}
            className="w-full h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-90"
          >
            <Layers className="h-4 w-4" /> Open Reconstructed Preview
          </button>
        </div>
      ) : (
        <FeatureUnavailableNotice
          title="Reconstructed Preview"
          description="Extract this APK on the Project Detail screen before opening the static Reconstructed Preview."
          icon={<Layers className="h-4 w-4" />}
        />
      )}
    </WorkspacePanel>
  );

  const codePanel = (
    <WorkspacePanel
      title="Code Panel"
      icon={<Code2 className="h-4 w-4" />}
      statusLabel={
        decompilerData
          ? decompilerData.job.status.replace(/_/g, ' ')
          : selectedProject
          ? 'Ready'
          : 'No Project'
      }
      statusTone={decompilerData ? 'ready' : 'caution'}
    >
      {!selectedProject ? (
        <FeatureUnavailableNotice
          title="Code Panel"
          description="Run extraction and decompilation for a project to inspect reconstructed Java-like source, Smali, and decoded resources here."
          icon={<Code2 className="h-4 w-4" />}
        />
      ) : (
        <div className="flex flex-col gap-2.5">
          {decompilerData ? (
            <>
              <div className="text-xs font-mono-code text-ink-primary">
                Reconstructed / Decompiled (Not Original Source) • {decompilerData.job.totalDexCount} DEX •{' '}
                {decompilerData.job.decompiledClassCount}/{decompilerData.job.totalClassCount} classes •{' '}
                {decompilerData.job.totalMethodCount} methods • {decompilerData.job.decodedResourceCount} resources
              </div>
              {decompilerData.classes.slice(0, 4).map((cls) => (
                <button
                  key={cls.classId}
                  type="button"
                  onClick={() =>
                    navigate({
                      name: 'explorer',
                      projectId: selectedProject.id,
                      documentId: `class:${cls.classId}`,
                    })
                  }
                  className="text-left rounded-lg bg-surface-container hover:bg-surface-high px-2.5 py-1.5 text-[11px] font-mono-code text-ink-secondary truncate transition-colors"
                >
                  {cls.effectiveDisplayName} [{cls.dexFileName}]
                </button>
              ))}
            </>
          ) : (
            <p className="text-xs text-ink-secondary">
              Run extraction and decompilation for this project to inspect reconstructed Java-like source, Smali, and decoded resources here.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => navigate({ name: 'decompiler', projectId: selectedProject.id })}
              className="h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-1.5 hover:opacity-90"
            >
              <Code2 className="h-4 w-4" /> Open Decompiler
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'explorer', projectId: selectedProject.id })}
              className="h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-1.5 hover:opacity-90"
            >
              <FolderOpen className="h-4 w-4" /> Code Explorer
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => navigate({ name: 'call_graph', projectId: selectedProject.id, initialLayer: 'STATIC' })}
              className="h-10 rounded-xl border border-primary/40 bg-surface text-xs font-semibold text-primary flex items-center justify-center gap-1.5 hover:bg-primary-container/20"
            >
              <GitBranch className="h-4 w-4" /> Call Graph
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'editor', projectId: selectedProject.id })}
              className="h-10 rounded-xl border border-ready/40 bg-surface text-xs font-semibold text-ready flex items-center justify-center gap-1.5 hover:bg-ready-container/30"
            >
              <FileEdit className="h-4 w-4" /> Code Editor
            </button>
          </div>
        </div>
      )}
    </WorkspacePanel>
  );

  const executionPanel = (
    <WorkspacePanel
      title="Execution Panel"
      icon={<Terminal className="h-4 w-4" />}
      statusLabel={
        selectedProject
          ? latestRuntime
            ? latestRuntime.state
            : 'Capability-Gated'
          : 'No Project'
      }
      statusTone={selectedProject ? 'info' : 'caution'}
      collapsible
      isExpanded={executionExpanded}
      onToggleExpand={() => setExecutionExpanded((v) => !v)}
    >
      {!selectedProject ? (
        <div className="flex flex-col gap-2">
          <FeatureUnavailableNotice
            title="Execution Panel"
            description="Runtime tracing requires a selected project. Local Execution can still be configured and checked directly."
            icon={<Terminal className="h-4 w-4" />}
          />
          <button
            type="button"
            onClick={() => navigate({ name: 'local_execution' })}
            className="w-full h-11 rounded-xl border border-primary/40 bg-surface text-xs font-semibold text-primary flex items-center justify-center gap-2 hover:bg-primary-container/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Smartphone className="h-4 w-4" /> Open Local Execution
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="rounded-lg border border-info/40 bg-info-container p-2.5 flex flex-col gap-1">
            <span className="text-[11px] font-mono-code font-medium text-info">
              Capability-Gated Telemetry • Never fabricates events or hooks release APKs without authorization.
            </span>
            <p className="text-xs text-ink-primary">
              Latest state: {latestRuntime?.state ?? 'Idle'} ({latestRuntime?.totalObservedEvents ?? 0} observed,{' '}
              {latestRuntime?.totalDroppedEvents ?? 0} dropped).
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate({ name: 'runtime_monitor', projectId: selectedProject.id })}
            className="w-full h-11 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-90"
          >
            <Terminal className="h-4 w-4" /> Open Runtime Monitor
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'local_execution', projectId: selectedProject.id })}
            className="w-full h-10 rounded-xl border border-primary/40 bg-surface text-xs font-semibold text-primary flex items-center justify-center gap-2 hover:bg-primary-container/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Smartphone className="h-4 w-4" /> Open Local Execution
          </button>
        </div>
      )}
    </WorkspacePanel>
  );

  const splitPercent = Math.round(splitRatio * 100);

  return (
    <div className="w-full h-full flex flex-col px-3.5 py-2.5 gap-2.5 overflow-hidden">
      {/* Top Bar */}
      <div className="rounded-xl border border-outline-variant bg-surface-container px-3 py-2 flex items-center gap-2 flex-wrap shrink-0">
        <Smartphone className="h-4.5 w-4.5 text-primary shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-ink-primary truncate">
            {selectedProject?.name ?? 'Workspace'}
          </div>
          {selectedProject && !isWide && (
            <div className="text-[11px] font-mono-code text-ink-secondary truncate">
              {selectedProject.packageNameHint ?? selectedProject.fileMetadata.displayName}
            </div>
          )}
        </div>
        <StatusChip
          label="No APK Process Running"
          tone="ready"
          icon={<Shield className="h-3 w-3" />}
        />
        {(isWide || portraitMode === 'SPLIT_PANELS') && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => adjustSplit(-0.1)}
              disabled={splitRatio <= 0.31}
              aria-label="Decrease primary panel width"
              className="h-8 w-8 rounded-lg flex items-center justify-center hover:bg-surface-high disabled:opacity-40"
            >
              <Minus className="h-4 w-4" />
            </button>
            <span className="text-[11px] font-mono-code text-ink-secondary w-12 text-center">
              {splitPercent}/{100 - splitPercent}
            </span>
            <button
              type="button"
              onClick={() => adjustSplit(0.1)}
              disabled={splitRatio >= 0.69}
              aria-label="Increase primary panel width"
              className="h-8 w-8 rounded-lg flex items-center justify-center hover:bg-surface-high disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        )}
        {selectedProject && (
          <>
            <button
              type="button"
              onClick={() => navigate({ name: 'advanced_tools', projectId: selectedProject.id })}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-primary hover:bg-surface-high whitespace-nowrap"
            >
              Advanced Tools
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'project_detail', projectId: selectedProject.id })}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-primary hover:bg-surface-high whitespace-nowrap"
            >
              Extract &amp; Artifacts
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'projects' })}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-ink-secondary hover:bg-surface-high whitespace-nowrap"
            >
              Switch Project
            </button>
          </>
        )}
      </div>

      {!selectedProject && (
        <div className="rounded-xl border border-outline-variant bg-surface-low px-3.5 py-2.5 flex items-center gap-3 shrink-0">
          <FolderOpen className="h-5 w-5 text-primary shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-ink-primary">No Project Selected</div>
            <div className="text-xs text-ink-secondary">
              Select an indexed APK project from Projects to prepare the inspection shell. No code, preview, or runtime traces are fabricated.
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate({ name: 'projects' })}
            className="px-3 py-2 rounded-lg text-xs font-semibold text-primary hover:bg-surface-container shrink-0"
          >
            Choose Project
          </button>
        </div>
      )}

      {selectedProject && !isWide && (
        <div className="rounded-xl border border-outline-variant bg-surface-low px-3 py-2 flex items-center justify-between gap-2 shrink-0">
          <div className="text-[11px] font-mono-code text-ink-primary truncate">
            {selectedProject.containerType} • {formatVersionDisplay(selectedProject.versionName, selectedProject.versionCode)} •{' '}
            {formatByteSize(selectedProject.fileMetadata.byteSize)}
          </div>
          <StatusChip
            label={selectedProject.validationStatus.replace(/_/g, ' ')}
            tone={validationStatusTone(selectedProject.validationStatus)}
            dot
          />
        </div>
      )}

      {/* Adaptive Body */}
      {isWide ? (
        <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
          <div className="flex-1 min-h-0 flex gap-2 overflow-hidden">
            <div style={{ flex: splitRatio }} className="min-w-0 overflow-y-auto pr-1">
              {previewPanel}
            </div>
            <div className="w-1.5 rounded-full bg-outline-variant/60 self-stretch my-2 shrink-0" />
            <div style={{ flex: 1 - splitRatio }} className="min-w-0 overflow-y-auto pl-1">
              {codePanel}
            </div>
          </div>
          <div className="shrink-0">{executionPanel}</div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2.5 pb-4">
          <div className="flex items-center gap-2">
            <FilterChip
              selected={portraitMode === 'COMPACT_TABS'}
              onClick={() => setPortraitMode('COMPACT_TABS')}
              label="Compact Tabs"
            />
            <FilterChip
              selected={portraitMode === 'SPLIT_PANELS'}
              onClick={() => setPortraitMode('SPLIT_PANELS')}
              label="Split Panels"
            />
          </div>

          {portraitMode === 'COMPACT_TABS' ? (
            <>
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {(
                  [
                    ['ACTUAL_PREVIEW', 'Actual Preview'],
                    ['RECONSTRUCTED_PREVIEW', 'Reconstructed'],
                    ['CODE', 'Code'],
                    ['EXECUTION', 'Execution'],
                  ] as const
                ).map(([tab, label]) => (
                  <FilterChip
                    key={tab}
                    selected={activeTab === tab}
                    onClick={() => {
                      setActiveTab(tab);
                      if (tab === 'ACTUAL_PREVIEW') setPreviewMode('ACTUAL');
                      if (tab === 'RECONSTRUCTED_PREVIEW') setPreviewMode('RECONSTRUCTED');
                    }}
                    label={label}
                  />
                ))}
              </div>
              {activeTab === 'ACTUAL_PREVIEW' || activeTab === 'RECONSTRUCTED_PREVIEW'
                ? previewPanel
                : activeTab === 'CODE'
                ? codePanel
                : executionPanel}
            </>
          ) : (
            <>
              {previewPanel}
              {codePanel}
              {executionPanel}
            </>
          )}
        </div>
      )}
    </div>
  );
}

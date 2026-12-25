import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Code2,
  Download,
  Eye,
  Info,
  Layers,
  RefreshCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  DecompilerProjectData,
  DevicePreviewProfile,
  ExtractionReport,
  PreviewIrNode,
  WorkingCopyRevision,
} from '../core/models';
import { localStore } from '../core/storage';
import { editorStorage } from '../core/editorStorage';
import { applyWorkingCopyToDecompilerData } from '../engines/liveUpdateEngine';
import {
  DEFAULT_DEVICE_PROFILE,
  FORM_FACTOR_PRESETS,
  compileLayoutToIr,
  discoverPreviewScreens,
} from '../engines/previewEngine';
import {
  exportWatermarkedPreviewPng,
  renderPreviewIrToSvg,
} from '../engines/previewExport';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  FilterChip,
  LoadingIndicator,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

export function ReconstructedPreviewScreen({
  projectId,
  initialDocumentId,
}: {
  projectId: string;
  initialDocumentId?: string;
}) {
  const { projects, goBack, navigate, showSnackbar } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [loading, setLoading] = useState(true);
  const [extraction, setExtraction] = useState<ExtractionReport | null>(null);
  const [originalDecompilerData, setOriginalDecompilerData] = useState<DecompilerProjectData | null>(null);
  const [workingRevisions, setWorkingRevisions] = useState<WorkingCopyRevision[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);
  const [profile, setProfile] = useState<DevicePreviewProfile>(DEFAULT_DEVICE_PROFILE);
  const [selectedScreenId, setSelectedScreenId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [showBounds, setShowBounds] = useState(true);
  const [zoom, setZoom] = useState(0.85);
  const [showXml, setShowXml] = useState(false);
  const [showModeInfo, setShowModeInfo] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!showModeInfo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowModeInfo(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showModeInfo]);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      localStore.getExtractionReport(projectId),
      localStore.getDecompilerData(projectId),
      editorStorage.getRevisions(projectId),
    ])
      .then(([ext, dec, allRevs]) => {
        setExtraction(ext ?? null);
        setOriginalDecompilerData(dec ?? null);
        const latestMap = new Map<string, WorkingCopyRevision>();
        for (const r of allRevs) {
          const prev = latestMap.get(r.artifactId);
          if (!prev || r.workingRevisionNumber >= prev.workingRevisionNumber) {
            latestMap.set(r.artifactId, r);
          }
        }
        setWorkingRevisions(Array.from(latestMap.values()));
      })
      .finally(() => setLoading(false));
  }, [projectId, refreshTick]);

  const syncedOverlay = useMemo(
    () => applyWorkingCopyToDecompilerData(originalDecompilerData, workingRevisions),
    [originalDecompilerData, workingRevisions],
  );
  const decompilerData = syncedOverlay.data;

  const screens = useMemo(
    () => discoverPreviewScreens(extraction, decompilerData),
    [extraction, decompilerData],
  );

  useEffect(() => {
    if (screens.length === 0) return;
    if (initialDocumentId) {
      const hit = screens.find((s) => s.layoutPath === initialDocumentId);
      if (hit) {
        setSelectedScreenId(hit.id);
        return;
      }
    }
    if (!selectedScreenId || !screens.some((s) => s.id === selectedScreenId)) {
      setSelectedScreenId(screens[0].id);
    }
  }, [screens, initialDocumentId, selectedScreenId]);

  const activeScreen = screens.find((s) => s.id === selectedScreenId) ?? screens[0] ?? null;

  const compiled = useMemo(() => {
    if (!activeScreen || !decompilerData) return null;
    const xmlDoc = decompilerData.xmlDocuments.find((d) => d.path === activeScreen.layoutPath);
    if (!xmlDoc) return null;
    return compileLayoutToIr(activeScreen, xmlDoc.content, decompilerData.resources, profile);
    // Include previewCacheKey so stale caches are strictly invalidated when working revisions change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeScreen, decompilerData, profile, syncedOverlay.previewCacheKey]);

  const findNode = (node: PreviewIrNode | null, id: string | null): PreviewIrNode | null => {
    if (!node || !id) return null;
    if (node.id === id) return node;
    for (const c of node.children) {
      const hit = findNode(c, id);
      if (hit) return hit;
    }
    return null;
  };

  const selectedNode = findNode(compiled?.root ?? null, selectedNodeId);

  const handleExportSnapshot = async () => {
    if (!activeScreen || !compiled) return;
    setExporting(true);
    try {
      const svg = renderPreviewIrToSvg(activeScreen, compiled, profile, {
        projectName: project?.name,
        workingRevision: syncedOverlay.isFromWorkingCopy ? syncedOverlay.appliedWorkingRevision : null,
        showBounds,
      });
      const fmt = await exportWatermarkedPreviewPng(svg, activeScreen.title);
      showSnackbar(`Exported watermarked reconstructed preview (${fmt}).`);
    } finally {
      setExporting(false);
    }
  };

  const renderIrNode = (node: PreviewIrNode) => {
    const isSelected = node.id === selectedNodeId;
    const isRow = node.resolvedProps.orientation === 'horizontal';
    const simpleTag = node.tag.includes('.') ? node.tag.slice(node.tag.lastIndexOf('.') + 1) : node.tag;

    if (node.isUnsupported) {
      return (
        <div
          key={node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`p-2 rounded border border-dashed text-[11px] font-mono-code cursor-pointer ${
            isSelected ? 'border-primary bg-primary-container/40' : 'border-caution bg-caution-container/25'
          }`}
        >
          <span className="text-caution font-semibold">[UNSUPPORTED] {simpleTag}</span>
        </div>
      );
    }

    const commonStyle = `${showBounds ? 'border border-outline-variant/70' : ''} ${
      isSelected ? 'ring-2 ring-primary' : ''
    } cursor-pointer transition-all`;

    if (simpleTag.includes('Button')) {
      return (
        <div
          key={node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-semibold text-center ${commonStyle}`}
        >
          {node.resolvedProps.text ?? simpleTag}
        </div>
      );
    }

    if (simpleTag.includes('TextView')) {
      return (
        <div
          key={node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`px-1 py-0.5 text-xs text-ink-primary ${commonStyle}`}
        >
          {node.resolvedProps.text ?? node.resolvedProps.hint ?? 'TextView'}
        </div>
      );
    }

    if (simpleTag.includes('EditText')) {
      return (
        <div
          key={node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`px-2 py-1.5 rounded border border-outline bg-surface text-xs text-ink-secondary ${commonStyle}`}
        >
          {node.resolvedProps.hint ?? node.resolvedProps.text ?? 'Input field'}
        </div>
      );
    }

    if (simpleTag.includes('Image')) {
      return (
        <div
          key={node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`h-14 rounded-lg bg-surface-container flex items-center justify-center text-[10px] font-mono-code text-ink-secondary ${commonStyle}`}
        >
          {node.resolvedProps.src ? `Image: ${node.resolvedProps.src}` : 'ImageView'}
        </div>
      );
    }

    return (
      <div
        key={node.id}
        onClick={(e) => {
          e.stopPropagation();
          setSelectedNodeId(node.id);
        }}
        className={`p-2 rounded-lg flex ${isRow ? 'flex-row items-center' : 'flex-col'} gap-1.5 ${commonStyle}`}
      >
        {node.children.length === 0 ? (
          <span className="text-[10px] font-mono-code text-ink-secondary">{node.displayLabel}</span>
        ) : (
          node.children.map(renderIrNode)
        )}
      </div>
    );
  };

  if (loading) {
    return (
      <div className="min-h-full flex flex-col">
        <SubScreenTopBar title="Reconstructed Preview" onBack={goBack} />
        <div className="flex-1 flex items-center justify-center"><LoadingIndicator caption="Discovering screens and layouts…" /></div>
      </div>
    );
  }

  return (
    <div className="min-h-full flex flex-col">
      <SubScreenTopBar
        title="Reconstructed Preview"
        subtitle={project?.name}
        onBack={goBack}
        actions={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setRefreshTick((t) => t + 1)}
              className="h-9 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1.5 hover:bg-surface-container"
              title="Refresh reconstructed preview from working copy"
            >
              <RefreshCw className="h-3.5 w-3.5 text-ready" />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'live_update', projectId, initialTarget: 'RECONSTRUCTED_PREVIEW' })}
              className="h-9 px-2.5 rounded-lg border border-primary/40 bg-primary-container/40 text-xs font-medium text-on-primary-container flex items-center gap-1.5 hover:opacity-90"
            >
              <span className="hidden sm:inline">Live Update</span>
              <span className="sm:hidden">Sync</span>
            </button>
            {activeScreen && compiled && (
              <button
                type="button"
                disabled={exporting}
                onClick={handleExportSnapshot}
                aria-label="Export watermarked screenshot"
                title="Export watermarked reconstructed preview screenshot"
                className="h-9 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1.5 hover:bg-surface-container disabled:opacity-60"
              >
                <Download className="h-3.5 w-3.5 text-primary" />
                <span className="hidden sm:inline">{exporting ? 'Exporting…' : 'Export'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowModeInfo(true)}
              className="h-9 px-3 rounded-lg bg-surface-container text-xs text-ink-primary flex items-center gap-1.5"
            >
              <Info className="h-4 w-4 text-primary" />
              <span className="hidden md:inline">Compare Modes</span>
            </button>
          </div>
        }
      />

      <div className="w-full max-w-[1280px] mx-auto px-4 py-3 flex flex-col gap-3 pb-10">
        {/* Truthfulness Banner */}
        <div className="rounded-xl border border-info/45 bg-info-container px-3.5 py-2 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap text-xs font-mono-code text-info">
            <Layers className="h-4 w-4 shrink-0" />
            <span>Static reconstruction — not the original app running.</span>
            {syncedOverlay.isFromWorkingCopy && (
              <StatusChip
                label={`Working Copy Rev #${syncedOverlay.appliedWorkingRevision}`}
                tone="caution"
              />
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {(['COMPACT', 'MEDIUM', 'EXPANDED'] as const).map((ff) => (
              <FilterChip
                key={ff}
                selected={profile.formFactor === ff}
                onClick={() =>
                  setProfile((prev) => ({
                    ...prev,
                    formFactor: ff,
                    effectiveWidthDp: FORM_FACTOR_PRESETS[ff].w,
                    effectiveHeightDp: FORM_FACTOR_PRESETS[ff].h,
                  }))
                }
                label={ff}
              />
            ))}
          </div>
        </div>

        {/* Unresolved resource diagnostics from working-copy edits */}
        {syncedOverlay.unresolvedResourceRefs.length > 0 && (
          <div className="rounded-xl border border-caution/40 bg-caution-container/60 px-3.5 py-2 flex items-start gap-2 text-xs text-caution">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <strong>Unresolved working-copy references:</strong>{' '}
              <span className="font-mono-code">{syncedOverlay.unresolvedResourceRefs.slice(0, 6).join(', ')}</span>
            </div>
          </div>
        )}

        {!extraction ? (
          <EmptyState
            icon={<Layers className="h-7 w-7" />}
            title="Extraction Required First"
            body="Extract this APK on the Project Detail screen before opening the static Reconstructed Preview."
          />
        ) : screens.length === 0 ? (
          <EmptyState
            icon={<Box className="h-7 w-7" />}
            title="No Resolvable Layout XMLs Found"
            body="Run the Decompiler Engine first to decode res/layout/*.xml, or note that this APK may use Jetpack Compose without binary XML layouts."
            action={
              <button
                type="button"
                onClick={() => navigate({ name: 'decompiler', projectId })}
                className="w-full h-11 rounded-xl bg-primary text-on-primary text-xs font-semibold"
              >
                Open Decompiler
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr_300px] gap-3">
            {/* Screen List */}
            <div className="rounded-xl border border-outline-variant bg-surface-low p-2.5 flex flex-col gap-1.5 max-h-[640px] overflow-y-auto">
              <div className="text-xs font-semibold text-ink-primary px-1 pb-1">
                Discovered Screens ({screens.length})
              </div>
              {screens.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setSelectedScreenId(s.id);
                    setSelectedNodeId(null);
                  }}
                  className={`text-left rounded-lg p-2 flex flex-col gap-0.5 transition-colors ${
                    activeScreen?.id === s.id
                      ? 'bg-primary-container text-on-primary-container'
                      : 'hover:bg-surface-container text-ink-primary'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold truncate">{s.title}</span>
                    {s.isLauncher && <StatusChip label="MAIN" tone="ready" />}
                  </div>
                  <span className="text-[10px] font-mono-code opacity-75 truncate">{s.subtitle}</span>
                  <span className="text-[10px] opacity-70">{s.evidenceSource.replace(/_/g, ' ')}</span>
                </button>
              ))}
            </div>

            {/* Canvas */}
            <div className="rounded-xl border border-outline-variant bg-surface-low flex flex-col overflow-hidden min-h-[520px]">
              <div className="px-3 py-2 border-b border-outline-variant flex items-center justify-between gap-2 flex-wrap">
                <div className="text-xs font-mono-code text-ink-secondary">
                  {profile.effectiveWidthDp}×{profile.effectiveHeightDp}dp ({profile.densityBucket})
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Zoom out"
                    onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(2))))}
                    className="h-8 w-8 rounded-lg flex items-center justify-center hover:bg-surface-container"
                  >
                    <ZoomOut className="h-4 w-4" />
                  </button>
                  <span className="text-xs font-mono-code w-10 text-center">{Math.round(zoom * 100)}%</span>
                  <button
                    type="button"
                    aria-label="Zoom in"
                    onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(2))))}
                    className="h-8 w-8 rounded-lg flex items-center justify-center hover:bg-surface-container"
                  >
                    <ZoomIn className="h-4 w-4" />
                  </button>
                  <FilterChip selected={showBounds} onClick={() => setShowBounds((v) => !v)} label="Bounds" />
                  <FilterChip selected={showXml} onClick={() => setShowXml((v) => !v)} label="Raw XML" />
                </div>
              </div>

              {showXml ? (
                <pre className="flex-1 overflow-auto p-3 font-mono-code text-[11px] leading-5 bg-canvas text-ink-primary whitespace-pre">
                  {compiled?.rawXml ?? ''}
                </pre>
              ) : (
                <div className="flex-1 overflow-auto p-4 flex justify-center items-start bg-canvas">
                  <div
                    className="rounded-2xl border-2 border-outline bg-surface p-3 shadow-lg transition-transform origin-top"
                    style={{
                      width: `${Math.min(profile.effectiveWidthDp, 460)}px`,
                      transform: `scale(${zoom})`,
                    }}
                  >
                    <div className="text-[10px] font-mono-code text-ink-secondary pb-2 border-b border-outline-variant mb-2 flex justify-between">
                      <span>{activeScreen?.title}</span>
                      <span>{compiled?.nodeCount ?? 0} nodes</span>
                    </div>
                    {compiled?.root ? (
                      renderIrNode(compiled.root)
                    ) : (
                      <div className="p-4 text-xs text-ink-secondary text-center">
                        Unable to compile layout IR. Toggle Raw XML to inspect.
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Inspector Panel */}
            <div className="rounded-xl border border-outline-variant bg-surface-low p-3 flex flex-col gap-3 max-h-[640px] overflow-y-auto">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                <Eye className="h-4 w-4 text-primary" /> Element Inspector
              </div>
              {selectedNode ? (
                <>
                  <div className="rounded-lg bg-surface-container p-2.5">
                    <div className="text-xs font-mono-code font-semibold text-ink-primary">{selectedNode.tag}</div>
                    {selectedNode.resolvedProps.layoutId && (
                      <div className="text-[11px] font-mono-code text-primary">@{selectedNode.resolvedProps.layoutId}</div>
                    )}
                  </div>
                  {selectedNode.inferredNavigationTarget && (
                    <div className="rounded-lg border border-info/40 bg-info-container p-2 text-[11px] text-info">
                      Inferred Interaction: {selectedNode.inferredNavigationTarget}
                    </div>
                  )}
                  <div className="flex flex-col gap-1">
                    {Object.entries(selectedNode.attributes).map(([k, v]) => (
                      <div key={k} className="text-[11px] font-mono-code flex justify-between gap-2 border-b border-outline-variant/40 py-1">
                        <span className="text-ink-secondary truncate">{k}</span>
                        <span className="text-ink-primary truncate text-right">{v}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-xs text-ink-secondary">Click any widget inside the blueprint canvas to inspect attributes and provenance.</p>
              )}

              {activeScreen && (
                <button
                  type="button"
                  onClick={() => navigate({ name: 'explorer', projectId, documentId: `xml:${activeScreen.layoutPath}` })}
                  className="h-10 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-1.5"
                >
                  <Code2 className="h-3.5 w-3.5" /> Open XML in Explorer
                </button>
              )}

              {compiled && compiled.diagnostics.length > 0 && (
                <div className="flex flex-col gap-1.5 pt-2 border-t border-outline-variant">
                  <div className="flex items-center gap-1 text-xs font-semibold text-caution">
                    <AlertTriangle className="h-3.5 w-3.5" /> Diagnostics ({compiled.diagnostics.length})
                  </div>
                  {compiled.diagnostics.slice(0, 10).map((d, i) => (
                    <div key={i} className="text-[11px] rounded bg-surface-container p-2 text-ink-secondary">
                      <span className="font-mono-code text-ink-primary font-semibold">{d.code}: </span>
                      {d.message}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {showModeInfo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setShowModeInfo(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="compare-modes-title"
            className="w-full max-w-lg rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-3 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="compare-modes-title" className="font-display text-lg font-semibold text-ink-primary">
              Reconstructed vs. Actual App Preview
            </h3>
            <p className="text-xs text-ink-secondary">
              <strong className="text-ink-primary">Reconstructed Preview:</strong> Builds a static, non-executing visual estimate from decoded res/layout XMLs and resources.arsc. Target APK bytecode is never loaded or run.
            </p>
            <p className="text-xs text-ink-secondary">
              <strong className="text-ink-primary">Actual App Preview:</strong> Launches target APKs as separate Android OS apps on Android devices via consent-first PackageInstaller. Unavailable inside web browsers.
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowModeInfo(false)}
                className="px-4 py-2 rounded-lg text-sm font-semibold text-primary hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-primary"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertTriangle,
  Box,
  Code2,
  Download,
  Eye,
  Info,
  Layers,
  Moon,
  PanelLeft,
  PanelRight,
  Redo2,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  CompiledLayoutResult,
  DecompilerProjectData,
  DensityBucket,
  DevicePreviewProfile,
  ExtractionReport,
  LayoutDiagnostic,
  LayoutDiagnosticRecoveryAction,
  PreviewIrNode,
  PreviewScreenKind,
  WorkingCopyRevision,
} from '../core/models';
import { localStore } from '../core/storage';
import { editorStorage } from '../core/editorStorage';
import {
  DEFAULT_DEVICE_PROFILE,
  FORM_FACTOR_PRESETS,
  compileLayoutToIrCached,
  discoverPreviewScreens,
} from '../engines/previewEngine';
import {
  exportWatermarkedPreviewPng,
  renderPreviewIrToSvg,
} from '../engines/previewExport';
import { describePreviewModeBoundary } from '../features/preview/previewContracts';
import {
  analyzeZeroNodeScreen,
  buildPreviewResourceStats,
  type ZeroNodeActionLink,
} from '../features/preview/screenDiagnostics';
import {
  resolveWidgetCapability,
  type WidgetRendererCapability,
  type WidgetRendererKey,
} from '../features/preview/rendererRegistry';
import {
  applyWorkingCopyEdit,
  buildEffectiveOverlayData,
  buildLayoutDependencyGraph,
  canRedoPath,
  canUndoPath,
  createStaleJobController,
  createWorkingCopyOverlay,
  extractLayoutDependencies,
  getEffectiveContent,
  recompileSubtreeIncremental,
  redoWorkingCopyEdit,
  resolveAffectedLayouts,
  revertAllWorkingCopyEdits,
  revertWorkingCopyFile,
  undoWorkingCopyEdit,
  validateLiveXmlEdit,
  type StaleJobController,
  type WorkingCopyOverlayState,
} from '../features/preview/liveEditOverlay';
import {
  WORKSPACE_PANE_LIMITS,
  buildSplitGridTemplate,
  buildUnsavedChangesSummary,
  clampWorkspacePaneWidths,
  loadWorkspacePaneWidths,
  resetWorkspacePaneWidths,
  saveWorkspacePaneWidths,
  type WorkspacePaneWidths,
} from '../features/preview/workspaceLayout';
import {
  createInitialSimulationState,
  resetPreviewSimulationState,
  simulateSeekAction,
  simulateSpinnerSelectAction,
  simulateTabSelectAction,
  simulateTapAction,
  simulateTextInputAction,
  simulateToggleAction,
  type PreviewSimulationState,
} from '../features/preview/previewSimulator';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  FilterChip,
  LoadingIndicator,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

type CanvasTab = 'PREVIEW' | 'RAW_XML' | 'RESOURCES' | 'UNSUPPORTED';
type InspectorTab = 'NODE' | 'EVENTS' | 'DIAGNOSTICS';
type ScreenCategoryFilter = 'ALL' | 'ACTIVITY' | 'FRAGMENT' | 'COMPOSE_DESTINATION' | 'LAYOUT_ONLY';

const DENSITY_OPTIONS: DensityBucket[] = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];
const API_LEVEL_OPTIONS: Array<26 | 31 | 35> = [26, 31, 35];

function collectNodes(root: PreviewIrNode | null): PreviewIrNode[] {
  if (!root) return [];
  const out: PreviewIrNode[] = [];
  const walk = (n: PreviewIrNode) => {
    out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
}

function findNodeById(root: PreviewIrNode | null, id: string | null): PreviewIrNode | null {
  if (!root || !id) return null;
  if (root.id === id) return root;
  for (const c of root.children) {
    const hit = findNodeById(c, id);
    if (hit) return hit;
  }
  return null;
}

function safeColor(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) return trimmed;
  if (trimmed === 'transparent') return 'transparent';
  return undefined;
}

export function ReconstructedPreviewScreen({
  projectId,
  initialDocumentId,
}: {
  projectId: string;
  initialDocumentId?: string;
}) {
  const { projects, goBack, navigate, showSnackbar } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;
  const modeBoundary = describePreviewModeBoundary('RECONSTRUCTED');

  const [loading, setLoading] = useState(true);
  const [extraction, setExtraction] = useState<ExtractionReport | null>(null);
  const [originalDecompilerData, setOriginalDecompilerData] = useState<DecompilerProjectData | null>(null);
  const [workingRevisions, setWorkingRevisions] = useState<WorkingCopyRevision[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  const [profile, setProfile] = useState<DevicePreviewProfile>(DEFAULT_DEVICE_PROFILE);
  const [selectedScreenId, setSelectedScreenId] = useState<string | null>(null);
  const [screenFilter, setScreenFilter] = useState<ScreenCategoryFilter>('ALL');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [canvasTab, setCanvasTab] = useState<CanvasTab>('PREVIEW');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('NODE');

  const [showBounds, setShowBounds] = useState(true);
  const [showProfileBar, setShowProfileBar] = useState(false);
  const [mobileScreensOpen, setMobileScreensOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [zoom, setZoom] = useState(0.85);
  const [showModeInfo, setShowModeInfo] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [simState, setSimState] = useState<PreviewSimulationState>(createInitialSimulationState);
  const [lastTapPulseId, setLastTapPulseId] = useState<string | null>(null);
  const [overlayState, setOverlayState] = useState<WorkingCopyOverlayState>(() =>
    createWorkingCopyOverlay([]),
  );
  const [liveCompiled, setLiveCompiled] = useState<CompiledLayoutResult | null>(null);
  const [lastValidCompiled, setLastValidCompiled] = useState<CompiledLayoutResult | null>(null);
  const [liveEditDiagnostics, setLiveEditDiagnostics] = useState<LayoutDiagnostic[]>([]);
  const [incrementalStats, setIncrementalStats] = useState<{
    reused: number;
    updated: number;
    isIncremental: boolean;
  }>({ reused: 0, updated: 0, isIncremental: false });
  const [isRecompiling, setIsRecompiling] = useState(false);
  const [paneWidths, setPaneWidths] = useState<WorkspacePaneWidths>(() => loadWorkspacePaneWidths());
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [isDesktopSplit, setIsDesktopSplit] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true;
    } catch {
      return true;
    }
  });
  const [draggingDivider, setDraggingDivider] = useState<'left' | 'right' | null>(null);

  const staleJobRef = useRef<StaleJobController | null>(null);
  if (!staleJobRef.current) staleJobRef.current = createStaleJobController();
  const canvasScrollRef = useRef<HTMLDivElement | null>(null);
  const savedScrollTopRef = useRef<number>(0);
  const prevCompiledRef = useRef<CompiledLayoutResult | null>(null);
  const overlayProjectRef = useRef<string | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; startWidths: WorkspacePaneWidths } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktopSplit(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  useEffect(() => {
    if (!draggingDivider) return;
    const onMove = (e: PointerEvent) => {
      if (!dragStartRef.current) return;
      const dx = e.clientX - dragStartRef.current.x;
      const containerWidth = splitContainerRef.current?.clientWidth;
      const next =
        draggingDivider === 'left'
          ? { ...dragStartRef.current.startWidths, leftPx: dragStartRef.current.startWidths.leftPx + dx }
          : { ...dragStartRef.current.startWidths, rightPx: dragStartRef.current.startWidths.rightPx - dx };
      setPaneWidths(clampWorkspacePaneWidths(next, containerWidth));
    };
    const onUp = () => {
      setDraggingDivider(null);
      dragStartRef.current = null;
      setPaneWidths((latest) => saveWorkspacePaneWidths(latest));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingDivider]);

  useEffect(() => {
    if (!showModeInfo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowModeInfo(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showModeInfo]);

  useEffect(() => {
    return () => {
      staleJobRef.current?.cancelActive();
    };
  }, []);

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
        if (overlayProjectRef.current !== projectId) {
          overlayProjectRef.current = projectId;
          setOverlayState(createWorkingCopyOverlay(dec?.xmlDocuments ?? []));
          prevCompiledRef.current = null;
          setLiveCompiled(null);
          setLastValidCompiled(null);
          setLiveEditDiagnostics([]);
        }
      })
      .finally(() => setLoading(false));
  }, [projectId, refreshTick]);

  const syncedOverlay = useMemo(
    () => buildEffectiveOverlayData(originalDecompilerData, workingRevisions, overlayState),
    [originalDecompilerData, workingRevisions, overlayState],
  );
  const decompilerData = syncedOverlay.data;

  const dependencyGraph = useMemo(
    () => buildLayoutDependencyGraph(decompilerData?.xmlDocuments ?? []),
    [decompilerData],
  );

  const drawableXmlByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of decompilerData?.xmlDocuments ?? []) {
      if (d.path.startsWith('res/drawable') || d.path.startsWith('res/mipmap')) {
        map.set(d.path, d.content);
      }
    }
    return map;
  }, [decompilerData]);

  const screens = useMemo(
    () => discoverPreviewScreens(extraction, decompilerData),
    [extraction, decompilerData],
  );

  const filteredScreens = useMemo(() => {
    if (screenFilter === 'ALL') return screens;
    return screens.filter((s) => {
      const k: PreviewScreenKind = s.kind ?? (s.sourceKind === 'LAYOUT_XML_ONLY' ? 'LAYOUT_ONLY' : 'ACTIVITY');
      return k === screenFilter;
    });
  }, [screens, screenFilter]);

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
  const activeLayoutPath = activeScreen?.layoutPath ?? '';
  const baseActiveXml = useMemo(() => {
    if (!activeLayoutPath) return '';
    return decompilerData?.xmlDocuments.find((d) => d.path === activeLayoutPath)?.content ?? '';
  }, [activeLayoutPath, decompilerData]);

  const activeEffectiveXml = activeLayoutPath
    ? getEffectiveContent(overlayState, activeLayoutPath, baseActiveXml)
    : '';
  const isActiveLayoutDirty = Boolean(
    activeLayoutPath && overlayState.dirtyPaths.includes(activeLayoutPath),
  );
  const activeDeps = useMemo(
    () => extractLayoutDependencies(activeEffectiveXml, activeLayoutPath),
    [activeEffectiveXml, activeLayoutPath],
  );
  const affectedLayoutsByLastEdit = useMemo(() => {
    if (!overlayState.lastEditedPath) return [];
    return resolveAffectedLayouts(
      overlayState.lastEditedPath,
      dependencyGraph,
      overlayState.editsByPath[overlayState.lastEditedPath],
    );
  }, [overlayState.lastEditedPath, overlayState.editsByPath, dependencyGraph]);

  const baselineCompiled = useMemo(() => {
    if (!activeScreen) return null;
    const compileOpts = {
      drawableXmlByPath,
      extraction,
      decompilerData,
      splitCount: project?.splitCount ?? 1,
    };
    return compileLayoutToIrCached({
      projectId,
      apkSha256: project?.fileMetadata.sha256Hex ?? 'unknown',
      screen: activeScreen,
      rawXml: isActiveLayoutDirty ? activeEffectiveXml : baseActiveXml,
      resources: decompilerData?.resources ?? [],
      profile,
      options: compileOpts,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, project?.fileMetadata.sha256Hex, project?.splitCount, activeScreen, extraction, decompilerData, profile, drawableXmlByPath, syncedOverlay.previewCacheKey, isActiveLayoutDirty, activeEffectiveXml, baseActiveXml]);

  // Debounced incremental live-edit compiler with stale-job cancellation & scroll/selection preservation
  useEffect(() => {
    if (!activeScreen || !activeLayoutPath || !isActiveLayoutDirty) {
      setLiveEditDiagnostics([]);
      setLiveCompiled(null);
      setIsRecompiling(false);
      if (baselineCompiled?.root) {
        prevCompiledRef.current = baselineCompiled;
        setLastValidCompiled(baselineCompiled);
      }
      return;
    }

    const editErrors = validateLiveXmlEdit(activeLayoutPath, activeEffectiveXml);
    if (editErrors.length > 0) {
      staleJobRef.current?.cancelActive();
      setLiveEditDiagnostics(editErrors);
      setIsRecompiling(false);
      return;
    }

    setLiveEditDiagnostics([]);
    setIsRecompiling(true);
    const token = staleJobRef.current!.startNextJob();

    const timer = window.setTimeout(() => {
      if (!token.isCurrent()) return;
      const inc = recompileSubtreeIncremental({
        previousResult: prevCompiledRef.current,
        screen: activeScreen,
        rawXml: activeEffectiveXml,
        resources: decompilerData?.resources ?? [],
        profile,
        options: {
          drawableXmlByPath,
          extraction,
          decompilerData,
          splitCount: project?.splitCount ?? 1,
          signal: token.signal,
        },
      });
      if (inc.cancelled || !token.isCurrent()) return;
      setLiveCompiled(inc.result);
      if (inc.result.root) {
        prevCompiledRef.current = inc.result;
        setLastValidCompiled(inc.result);
      }
      setIncrementalStats({
        reused: inc.reusedSubtreeCount,
        updated: inc.updatedSubtreeCount,
        isIncremental: inc.isIncremental,
      });
      setIsRecompiling(false);
      window.requestAnimationFrame(() => {
        if (canvasScrollRef.current) {
          canvasScrollRef.current.scrollTop = savedScrollTopRef.current;
        }
      });
    }, 220);

    return () => {
      window.clearTimeout(timer);
      if (token.isCurrent()) {
        staleJobRef.current?.cancelActive();
      }
    };
  }, [
    activeScreen,
    activeLayoutPath,
    activeEffectiveXml,
    isActiveLayoutDirty,
    decompilerData,
    drawableXmlByPath,
    extraction,
    profile,
    project?.splitCount,
    baselineCompiled,
  ]);

  const compiled = isActiveLayoutDirty
    ? liveEditDiagnostics.length > 0
      ? lastValidCompiled ?? baselineCompiled
      : liveCompiled ?? lastValidCompiled ?? baselineCompiled
    : baselineCompiled;

  const allNodes = useMemo(() => collectNodes(compiled?.root ?? null), [compiled]);
  const unsupportedNodes = useMemo(() => allNodes.filter((n) => n.isUnsupported), [allNodes]);
  const resolvedResourcesUsed = useMemo(() => {
    const rows: Array<{ nodeId: string; node: string; prop: string; raw: string; value: string; source: string }> = [];
    for (const n of allNodes) {
      for (const [prop, source] of Object.entries(n.evidence)) {
        if (prop === 'tag') continue;
        const val = n.resolvedProps[prop as keyof typeof n.resolvedProps];
        if (typeof val === 'string') {
          rows.push({
            nodeId: n.id,
            node: n.displayLabel,
            prop,
            raw: n.attributes[`android:${prop}`] ?? n.attributes[`app:${prop}`] ?? val,
            value: val,
            source,
          });
        }
      }
    }
    return rows;
  }, [allNodes]);

  const unsavedSummary = useMemo(
    () => buildUnsavedChangesSummary(overlayState.dirtyPaths, activeLayoutPath),
    [overlayState.dirtyPaths, activeLayoutPath],
  );

  const handleSelectSharedNode = (nodeId: string, openInspector = true) => {
    setSelectedNodeId(nodeId);
    if (openInspector) {
      setInspectorTab('NODE');
      if (isDesktopSplit) setRightCollapsed(false);
      else {
        setMobileInspectorOpen(true);
        setMobileScreensOpen(false);
      }
    }
  };

  const handleDividerKeyDown = (side: 'left' | 'right', e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 32 : 16;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home') return;
    e.preventDefault();
    if (e.key === 'Home') {
      setPaneWidths(resetWorkspacePaneWidths());
      return;
    }
    const delta = e.key === 'ArrowRight' ? step : -step;
    setPaneWidths((prev) => {
      const containerWidth = splitContainerRef.current?.clientWidth;
      const next =
        side === 'left'
          ? { ...prev, leftPx: prev.leftPx + delta }
          : { ...prev, rightPx: prev.rightPx - delta };
      return saveWorkspacePaneWidths(clampWorkspacePaneWidths(next, containerWidth));
    });
  };

  const zeroNodeAnalysis = useMemo(() => {
    if (!activeScreen || compiled?.root) return null;
    return analyzeZeroNodeScreen({
      screen: activeScreen,
      rawXml: compiled?.rawXml ?? '',
      extraction,
      decompilerData,
      splitCount: project?.splitCount ?? 1,
      diagnostics: compiled?.diagnostics ?? [],
    });
  }, [activeScreen, compiled, extraction, decompilerData, project?.splitCount]);

  const resourceStats = useMemo(
    () =>
      buildPreviewResourceStats({
        allNodes,
        resolvedCount: resolvedResourcesUsed.length,
        unsupportedCount: unsupportedNodes.length,
        decompilerData,
        zeroNodeReason: zeroNodeAnalysis?.reason ?? null,
      }),
    [allNodes, resolvedResourcesUsed.length, unsupportedNodes.length, decompilerData, zeroNodeAnalysis?.reason],
  );

  const handleZeroNodeAction = (action: ZeroNodeActionLink) => {
    switch (action.target) {
      case 'RAW_XML':
        setCanvasTab('RAW_XML');
        return;
      case 'RESOURCES_TAB':
        setCanvasTab('RESOURCES');
        return;
      case 'DIAGNOSTICS_TAB':
        setInspectorTab('DIAGNOSTICS');
        setMobileInspectorOpen(true);
        return;
      case 'EXPLORER_CLASS':
      case 'EXPLORER_XML':
        navigate({ name: 'explorer', projectId, documentId: action.targetId });
        return;
      case 'DECOMPILER':
        navigate({ name: 'decompiler', projectId });
        return;
      case 'ACTUAL_PREVIEW':
        navigate({ name: 'actual_preview', projectId });
        return;
    }
  };

  const selectedNode = findNodeById(compiled?.root ?? null, selectedNodeId);

  const handleSelectScreen = (id: string) => {
    setSelectedScreenId(id);
    setSelectedNodeId(null);
    setMobileScreensOpen(false);
  };

  const handleResetSimulation = () => {
    if (!activeScreen) return;
    setSimState(resetPreviewSimulationState(activeScreen.id));
    showSnackbar('Preview simulation state reset to decoded defaults.');
  };

  const handleTapNode = (node: PreviewIrNode) => {
    setSelectedNodeId(node.id);
    setLastTapPulseId(node.id);
    setTimeout(() => setLastTapPulseId((cur) => (cur === node.id ? null : cur)), 250);
    if (!activeScreen) return;
    const result = simulateTapAction({
      state: simState,
      screenId: activeScreen.id,
      node,
    });
    setSimState(result.state);
    if (result.navigateToTargetId) {
      const targetScreen = screens.find(
        (s) => s.id.includes(result.navigateToTargetId!) || s.title.toLowerCase() === result.navigateToTargetId!.toLowerCase(),
      );
      if (targetScreen) {
        setSelectedScreenId(targetScreen.id);
        setSelectedNodeId(null);
        showSnackbar(`Simulated navigation → ${targetScreen.title}`);
        return;
      }
    }
    if (node.interactionDescriptor?.kind === 'BUTTON') {
      showSnackbar(result.message);
    }
  };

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

  const renderDrawablePreviewBadge = (node: PreviewIrNode) => {
    const dp = node.resolvedProps.drawablePreview;
    if (!dp) return null;
    if (dp.kind === 'VECTOR' && dp.vectorPaths && dp.vectorPaths.length > 0) {
      return (
        <svg
          viewBox={`0 0 ${dp.viewportWidth ?? 24} ${dp.viewportHeight ?? 24}`}
          className="h-5 w-5 shrink-0"
          aria-hidden="true"
        >
          {dp.vectorPaths.map((p, i) => (
            <path
              key={i}
              d={p.d}
              fill={safeColor(p.fillColor) ?? 'currentColor'}
              stroke={safeColor(p.strokeColor)}
              strokeWidth={p.strokeWidth}
            />
          ))}
        </svg>
      );
    }
    return null;
  };

  const handleRecoveryAction = (action: LayoutDiagnosticRecoveryAction) => {
    switch (action.target) {
      case 'RAW_XML':
        setCanvasTab('RAW_XML');
        return;
      case 'RESOURCES_TAB':
        setCanvasTab('RESOURCES');
        return;
      case 'EXPLORER_XML':
      case 'EXPLORER_CLASS':
        navigate({ name: 'explorer', projectId, documentId: action.targetId });
        return;
      case 'ACTUAL_PREVIEW':
        navigate({ name: 'actual_preview', projectId });
        return;
    }
  };

  interface NodeRenderContext {
    node: PreviewIrNode;
    capability: WidgetRendererCapability;
    simpleTag: string;
    inlineBox: React.CSSProperties;
    ringStyle: string;
    isSelected: boolean;
    isDisabled: boolean;
    renderChildren: () => React.ReactNode;
  }

  const renderChildSafely = (child: PreviewIrNode): React.ReactNode => {
    try {
      return renderIrNode(child);
    } catch {
      return (
        <div
          key={child.id}
          className="w-full p-2 rounded-lg border border-dashed border-caution bg-caution-container/25 text-[10px] font-mono-code text-caution"
        >
          [ISOLATED RENDER ERROR] {child.displayLabel} — siblings remain visible
        </div>
      );
    }
  };

  const renderContainerBox = (
    ctx: NodeRenderContext,
    options: {
      badge?: string;
      extraClass?: string;
      horizontal?: boolean;
      emptyText?: string;
      metaText?: string;
    },
  ) => (
    <div
      key={ctx.node.id}
      style={ctx.inlineBox}
      onClick={(e) => {
        e.stopPropagation();
        setSelectedNodeId(ctx.node.id);
      }}
      className={`p-2 rounded-lg flex flex-col gap-1.5 cursor-pointer ${options.extraClass ?? ''} ${ctx.ringStyle}`}
    >
      {(options.badge || options.metaText) && (
        <div className="flex items-center justify-between gap-2 text-[9px] font-mono-code text-ink-secondary">
          {options.badge && <span className="uppercase tracking-wide font-semibold">{options.badge}</span>}
          {options.metaText && <span className="truncate">{options.metaText}</span>}
        </div>
      )}
      {ctx.node.children.length === 0 ? (
        <span className="text-[10px] font-mono-code text-ink-secondary">
          {options.emptyText ?? ctx.node.displayLabel}
        </span>
      ) : (
        <div className={`flex ${options.horizontal ? 'flex-row items-center' : 'flex-col'} gap-1.5`}>
          {ctx.renderChildren()}
        </div>
      )}
    </div>
  );

  const RENDERER_HANDLERS: Record<WidgetRendererKey, (ctx: NodeRenderContext) => React.ReactNode> = {
    compose_placeholder: (ctx) => (
      <button
        key={ctx.node.id}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setSelectedNodeId(ctx.node.id);
        }}
        className={`w-full text-left p-2.5 rounded-lg border border-dashed text-[11px] font-mono-code ${
          ctx.isSelected ? 'border-primary bg-primary-container/40' : 'border-caution bg-caution-container/25'
        }`}
      >
        <div className="text-caution font-semibold">[COMPOSE · RUNTIME REQUIRED]</div>
        <div className="text-[10px] text-ink-secondary mt-0.5">
          {ctx.node.unsupportedReason ?? ctx.capability.approximationLimits[0]}
        </div>
      </button>
    ),
    unsupported_placeholder: (ctx) => (
      <button
        key={ctx.node.id}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setSelectedNodeId(ctx.node.id);
        }}
        className={`w-full text-left p-2.5 rounded-lg border border-dashed text-[11px] font-mono-code ${
          ctx.isSelected ? 'border-primary bg-primary-container/40' : 'border-caution bg-caution-container/25'
        }`}
      >
        <div className="text-caution font-semibold">[INERT PLACEHOLDER] {ctx.simpleTag}</div>
        <div className="text-[10px] text-ink-secondary mt-0.5">
          {ctx.node.unsupportedReason ?? ctx.capability.fallbackStrategy}
        </div>
      </button>
    ),
    custom_view_placeholder: (ctx) => (
      <button
        key={ctx.node.id}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setSelectedNodeId(ctx.node.id);
        }}
        className={`w-full text-left p-2.5 rounded-lg border border-dashed text-[11px] font-mono-code ${
          ctx.isSelected ? 'border-primary bg-primary-container/40' : 'border-info/60 bg-info-container/20'
        }`}
      >
        <div className="text-info font-semibold">[CUSTOM VIEW] {ctx.simpleTag}</div>
        <div className="text-[10px] text-ink-secondary mt-0.5 truncate">{ctx.node.tag}</div>
        <div className="text-[10px] text-ink-secondary mt-0.5">
          {ctx.node.unsupportedReason ?? ctx.capability.fallbackStrategy}
        </div>
      </button>
    ),
    button: (ctx) => (
      <button
        key={ctx.node.id}
        type="button"
        style={ctx.inlineBox}
        onClick={(e) => {
          e.stopPropagation();
          handleTapNode(ctx.node);
        }}
        className={`px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-semibold text-center flex items-center justify-center gap-1.5 cursor-pointer ${ctx.ringStyle}`}
      >
        {renderDrawablePreviewBadge(ctx.node)}
        <span>{ctx.node.resolvedProps.text ?? ctx.simpleTag}</span>
      </button>
    ),
    input: (ctx) => {
      const val = simState.textByNode[ctx.node.id] ?? ctx.node.resolvedProps.text ?? '';
      return (
        <input
          key={ctx.node.id}
          type="text"
          value={val}
          disabled={ctx.isDisabled}
          placeholder={ctx.node.resolvedProps.hint ?? ''}
          aria-label={ctx.node.displayLabel}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(ctx.node.id);
          }}
          onChange={(e) => {
            if (!activeScreen) return;
            setSimState(simulateTextInputAction({
              state: simState,
              screenId: activeScreen.id,
              node: ctx.node,
              value: e.target.value,
            }));
          }}
          style={ctx.inlineBox}
          className={`w-full px-2.5 py-1.5 rounded border border-outline bg-surface text-xs text-ink-primary ${ctx.ringStyle}`}
        />
      );
    },
    toggle: (ctx) => {
      const checked = simState.checkedByNode[ctx.node.id] ?? Boolean(ctx.node.resolvedProps.checked);
      return (
        <label
          key={ctx.node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(ctx.node.id);
          }}
          className={`flex items-center gap-2 px-2 py-1 rounded text-xs text-ink-primary cursor-pointer ${ctx.ringStyle}`}
        >
          <input
            type={ctx.simpleTag.includes('Radio') ? 'radio' : 'checkbox'}
            checked={checked}
            disabled={ctx.isDisabled}
            onChange={(e) => {
              if (!activeScreen) return;
              setSimState(simulateToggleAction({
                state: simState,
                screenId: activeScreen.id,
                node: ctx.node,
                nextChecked: e.target.checked,
              }));
            }}
            className="accent-primary"
          />
          <span>{ctx.node.resolvedProps.text ?? ctx.simpleTag}</span>
        </label>
      );
    },
    slider: (ctx) => {
      const max = ctx.node.resolvedProps.maxProgress ?? 100;
      const val = simState.seekByNode[ctx.node.id] ?? ctx.node.resolvedProps.progress ?? 0;
      return (
        <div
          key={ctx.node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(ctx.node.id);
          }}
          className={`px-2 py-1.5 rounded flex items-center gap-2 ${ctx.ringStyle}`}
        >
          <input
            type="range"
            min={0}
            max={max}
            value={val}
            disabled={ctx.isDisabled}
            aria-label={ctx.node.displayLabel}
            onChange={(e) => {
              if (!activeScreen) return;
              setSimState(simulateSeekAction({
                state: simState,
                screenId: activeScreen.id,
                node: ctx.node,
                value: Number(e.target.value),
              }));
            }}
            className="flex-1 accent-primary"
          />
          <span className="text-[10px] font-mono-code text-ink-secondary w-7 text-right">{val}</span>
        </div>
      );
    },
    spinner: (ctx) => {
      const options = ctx.node.resolvedProps.entries ?? [];
      if (options.length === 0) {
        return (
          <div
            key={ctx.node.id}
            onClick={(e) => {
              e.stopPropagation();
              setSelectedNodeId(ctx.node.id);
            }}
            className={`w-full px-2 py-1.5 rounded border border-dashed border-outline-variant bg-surface-low text-[11px] text-ink-secondary ${ctx.ringStyle}`}
          >
            Spinner entries not declared statically in layout XML.
          </div>
        );
      }
      const selectedIdx = simState.selectedIndexByNode[ctx.node.id] ?? 0;
      return (
        <select
          key={ctx.node.id}
          value={selectedIdx}
          disabled={ctx.isDisabled}
          aria-label={ctx.node.displayLabel}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(ctx.node.id);
          }}
          onChange={(e) => {
            if (!activeScreen) return;
            const idx = Number(e.target.value);
            setSimState(simulateSpinnerSelectAction({
              state: simState,
              screenId: activeScreen.id,
              node: ctx.node,
              index: idx,
              optionLabel: options[idx] ?? '',
            }));
          }}
          className={`w-full px-2 py-1.5 rounded border border-outline bg-surface text-xs text-ink-primary ${ctx.ringStyle}`}
        >
          {options.map((opt, idx) => (
            <option key={idx} value={idx}>{opt}</option>
          ))}
        </select>
      );
    },
    progress: (ctx) => {
      const max = Math.max(1, ctx.node.resolvedProps.maxProgress ?? 100);
      const val = Math.min(max, Math.max(0, ctx.node.resolvedProps.progress ?? 0));
      return (
        <div
          key={ctx.node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(ctx.node.id);
          }}
          className={`p-1.5 rounded ${ctx.ringStyle}`}
        >
          <div className="h-2 w-full rounded-full bg-surface-container overflow-hidden">
            <div className="h-full bg-primary" style={{ width: `${Math.round((val / max) * 100)}%` }} />
          </div>
        </div>
      );
    },
    tabs: (ctx) => {
      const activeIdx = simState.activeTabByNode[ctx.node.id] ?? 0;
      const tabs = ctx.node.resolvedProps.entries ?? [];
      if (tabs.length === 0) {
        return (
          <div
            key={ctx.node.id}
            onClick={(e) => {
              e.stopPropagation();
              setSelectedNodeId(ctx.node.id);
            }}
            className={`w-full px-2.5 py-1.5 rounded border border-dashed border-outline-variant bg-surface-low text-[11px] text-ink-secondary ${ctx.ringStyle}`}
          >
            Tab labels are populated dynamically at runtime and are not declared in static layout XML.
          </div>
        );
      }
      return (
        <div
          key={ctx.node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(ctx.node.id);
          }}
          className={`flex border-b border-outline-variant ${ctx.ringStyle}`}
        >
          {tabs.map((label, idx) => (
            <button
              key={idx}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (!activeScreen) return;
                setSimState(simulateTabSelectAction({
                  state: simState,
                  screenId: activeScreen.id,
                  node: ctx.node,
                  tabIndex: idx,
                }));
              }}
              className={`flex-1 py-1.5 text-[11px] font-semibold ${
                activeIdx === idx ? 'text-primary border-b-2 border-primary' : 'text-ink-secondary'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      );
    },
    text: (ctx) => (
      <div
        key={ctx.node.id}
        style={{
          ...ctx.inlineBox,
          fontWeight: ctx.node.resolvedProps.textStyle?.includes('bold') ? 700 : undefined,
        }}
        onClick={(e) => {
          e.stopPropagation();
          setSelectedNodeId(ctx.node.id);
        }}
        className={`px-1 py-0.5 text-xs text-ink-primary cursor-pointer ${ctx.ringStyle}`}
      >
        {ctx.node.resolvedProps.text ?? ctx.node.resolvedProps.hint ?? ctx.simpleTag}
      </div>
    ),
    image: (ctx) => (
      <div
        key={ctx.node.id}
        style={ctx.inlineBox}
        onClick={(e) => {
          e.stopPropagation();
          setSelectedNodeId(ctx.node.id);
        }}
        className={`h-14 rounded-lg bg-surface-container flex items-center justify-center gap-2 text-[10px] font-mono-code text-ink-secondary cursor-pointer ${ctx.ringStyle}`}
      >
        {renderDrawablePreviewBadge(ctx.node)}
        <span className="truncate px-2">{ctx.node.resolvedProps.src ? `Image: ${ctx.node.resolvedProps.src}` : 'ImageView'}</span>
      </div>
    ),
    divider: (ctx) => (
      <div
        key={ctx.node.id}
        style={ctx.inlineBox}
        onClick={(e) => {
          e.stopPropagation();
          setSelectedNodeId(ctx.node.id);
        }}
        className={`h-px w-full bg-outline-variant my-1 cursor-pointer ${ctx.isSelected ? 'ring-2 ring-primary' : ''}`}
      />
    ),
    linear: (ctx) =>
      renderContainerBox(ctx, {
        horizontal: ctx.node.resolvedProps.orientation === 'horizontal',
      }),
    frame: (ctx) =>
      renderContainerBox(ctx, {
        badge: showBounds ? 'FrameLayout (stacked)' : undefined,
        extraClass: showBounds ? 'border border-dashed border-outline-variant/80' : undefined,
      }),
    relative: (ctx) =>
      renderContainerBox(ctx, {
        badge: 'RelativeLayout · flow approx.',
        extraClass: 'border border-outline-variant/60 bg-surface-container/20',
      }),
    scroll: (ctx) =>
      renderContainerBox(ctx, {
        badge: showBounds ? ctx.simpleTag : undefined,
        extraClass: 'max-h-56 overflow-y-auto',
      }),
    hscroll: (ctx) =>
      renderContainerBox(ctx, {
        badge: 'HorizontalScrollView',
        horizontal: true,
        extraClass: 'overflow-x-auto',
      }),
    constraint: (ctx) => {
      const hasIncompleteConstraint = ctx.node.children.some((c) =>
        c.diagnosticIds?.includes('PREVIEW_CONSTRAINT_INCOMPLETE'),
      );
      return renderContainerBox(ctx, {
        badge: hasIncompleteConstraint ? 'ConstraintLayout · constraint warn' : 'ConstraintLayout · approx.',
        metaText: `${ctx.node.children.length} child${ctx.node.children.length === 1 ? '' : 'ren'}`,
        extraClass: hasIncompleteConstraint
          ? 'border border-caution/60 bg-caution-container/10'
          : 'border border-outline-variant/70 bg-surface-container/20',
      });
    },
    material_container: (ctx) =>
      renderContainerBox(ctx, {
        badge: `${ctx.simpleTag} · Material approx.`,
        extraClass: 'border border-outline-variant bg-surface-low shadow-sm',
      }),
    list_placeholder: (ctx) => {
      const listItem = ctx.node.attributes['tools:listitem'];
      const layoutMgr = ctx.node.attributes['app:layoutManager'];
      const countHint = ctx.node.attributes['tools:itemCount'];
      return (
        <div
          key={ctx.node.id}
          style={ctx.inlineBox}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(ctx.node.id);
          }}
          className={`p-2.5 rounded-lg border border-dashed border-info/50 bg-info-container/15 flex flex-col gap-1.5 cursor-pointer max-h-56 overflow-y-auto ${ctx.ringStyle}`}
        >
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono-code">
            <span className="font-semibold text-info">[LIST PLACEHOLDER] {ctx.node.displayLabel}</span>
            <span className="text-ink-secondary">{countHint ? `itemCount=${countHint}` : 'adapter runtime'}</span>
          </div>
          {(listItem || layoutMgr) && (
            <div className="text-[9px] font-mono-code text-ink-secondary truncate">
              {layoutMgr ? `mgr: ${layoutMgr.split('.').pop()} ` : ''}
              {listItem ? `• item: ${listItem}` : ''}
            </div>
          )}
          {ctx.node.children.length === 0 ? (
            <div className="grid grid-cols-1 gap-1 pt-0.5">
              {[1, 2].map((idx) => (
                <div key={idx} className="h-6 rounded border border-outline-variant/60 bg-surface-low/80 px-2 flex items-center text-[9px] font-mono-code text-ink-secondary">
                  Row {idx} — adapter data loads on Android runtime
                </div>
              ))}
            </div>
          ) : (
            ctx.renderChildren()
          )}
        </div>
      );
    },
  };

  const renderIrNode = (node: PreviewIrNode): React.ReactNode => {
    const isSelected = node.id === selectedNodeId;
    const isPulsing = node.id === lastTapPulseId;
    const simpleTag = node.tag.includes('.') ? node.tag.slice(node.tag.lastIndexOf('.') + 1) : node.tag;
    const capability = resolveWidgetCapability(node.tag);
    const bgHex = safeColor(node.resolvedProps.background) ?? safeColor(node.resolvedProps.drawablePreview?.solidColor);
    const textHex = safeColor(node.resolvedProps.textColor);
    const cornerRadius = node.resolvedProps.cornerRadiusDp ?? node.resolvedProps.drawablePreview?.cornerRadiusDp;
    const isDisabled = node.resolvedProps.enabled === false;
    if (node.resolvedProps.visibility === 'gone') return null;

    const ringStyle = `${showBounds ? 'border border-outline-variant/60' : ''} ${
      isSelected ? 'ring-2 ring-primary' : ''
    } ${isPulsing ? 'scale-[0.98] opacity-85' : ''} ${
      isDisabled ? 'opacity-50' : ''
    } ${node.resolvedProps.visibility === 'invisible' ? 'invisible' : ''} transition-all`;

    const inlineBox: React.CSSProperties = {
      backgroundColor: bgHex,
      color: textHex,
      borderRadius: cornerRadius !== undefined ? `${Math.min(cornerRadius, 32)}px` : undefined,
      flexGrow: node.resolvedProps.weight && node.resolvedProps.weight > 0 ? node.resolvedProps.weight : undefined,
    };

    const handler = RENDERER_HANDLERS[capability.rendererKey] ?? RENDERER_HANDLERS.linear;
    return handler({
      node,
      capability,
      simpleTag,
      inlineBox,
      ringStyle,
      isSelected,
      isDisabled,
      renderChildren: () => node.children.map(renderChildSafely),
    });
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
          <div className="flex items-center gap-1 sm:gap-1.5">
            <button
              type="button"
              onClick={() => navigate({ name: 'actual_preview', projectId })}
              className="rea-btn h-9 px-2 sm:px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1.5 hover:bg-surface-container cursor-pointer"
              title="Open Actual Android Execution"
              aria-label="Open Actual Android Execution"
            >
              <Smartphone className="h-3.5 w-3.5 text-info" />
              <span className="hidden md:inline">Run on Android</span>
            </button>
            <button
              type="button"
              onClick={() => setRefreshTick((t) => t + 1)}
              className="rea-press h-9 px-2 sm:px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1.5 hover:bg-surface-container cursor-pointer"
              aria-label="Refresh reconstructed preview"
            >
              <RefreshCw className="h-3.5 w-3.5 text-ready" />
            </button>
            {activeScreen && compiled && (
              <button
                type="button"
                disabled={exporting}
                onClick={handleExportSnapshot}
                aria-label="Export watermarked screenshot"
                className="rea-btn h-9 px-2 sm:px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1.5 hover:bg-surface-container disabled:opacity-60 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-primary" />
                <span className="hidden sm:inline">{exporting ? 'Exporting…' : 'Export'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowModeInfo(true)}
              aria-label="Compare preview modes"
              className="rea-press h-9 px-2 sm:px-2.5 rounded-lg bg-surface-container text-xs text-ink-primary flex items-center gap-1.5 cursor-pointer"
            >
              <Info className="h-4 w-4 text-primary" />
            </button>
          </div>
        }
      />

      <div className="rea-enter w-full max-w-[1360px] mx-auto px-4 py-3 flex flex-col gap-3 pb-10">
        {/* Persistent Mode Boundary Bar */}
        <div className="rea-surface-card rounded-2xl border border-info/45 bg-info-container px-3.5 py-2 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap text-xs font-mono-code text-info">
            <Layers className="h-4 w-4 shrink-0" />
            <span className="font-bold">{modeBoundary.badge}</span>
            <span className="text-[11px] opacity-85 hidden sm:inline">— target APK code is never executed.</span>
            {syncedOverlay.isFromWorkingCopy && (
              <StatusChip label={`Working Copy Rev #${syncedOverlay.appliedWorkingRevision}`} tone="caution" />
            )}
            {unsavedSummary.chipLabel && (
              <StatusChip label={unsavedSummary.chipLabel} tone="caution" />
            )}
            {compiled?.cacheHit && (
              <StatusChip label="CACHE HIT" tone="info" />
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {isDesktopSplit && screens.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setLeftCollapsed((v) => !v)}
                  title={leftCollapsed ? 'Show Screens pane' : 'Collapse Screens pane'}
                  aria-label={leftCollapsed ? 'Show Screens pane' : 'Collapse Screens pane'}
                  className="h-7 px-2 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-semibold text-ink-primary flex items-center gap-1 hover:bg-surface-container"
                >
                  <PanelLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setRightCollapsed((v) => !v)}
                  title={rightCollapsed ? 'Show Inspector pane' : 'Collapse Inspector pane'}
                  aria-label={rightCollapsed ? 'Show Inspector pane' : 'Collapse Inspector pane'}
                  className="h-7 px-2 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-semibold text-ink-primary flex items-center gap-1 hover:bg-surface-container"
                >
                  <PanelRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLeftCollapsed(false);
                    setRightCollapsed(false);
                    setPaneWidths(resetWorkspacePaneWidths());
                  }}
                  className="h-7 px-2 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-semibold text-ink-primary hover:bg-surface-container"
                >
                  Reset Panes
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setShowProfileBar((v) => !v)}
              className="h-7 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-semibold text-ink-primary flex items-center gap-1"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" /> Profile
            </button>
            <button
              type="button"
              onClick={handleResetSimulation}
              className="h-7 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-[11px] font-semibold text-ink-primary flex items-center gap-1"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset State
            </button>
          </div>
        </div>
        {unsavedSummary.totalDirtyFiles > 0 && (
          <div className="rounded-lg border border-caution/40 bg-caution-container/20 px-3 py-1.5 text-[11px] text-caution flex items-center justify-between gap-2 flex-wrap">
            <span>{unsavedSummary.statusNote}</span>
            <button
              type="button"
              onClick={() => setCanvasTab('RAW_XML')}
              className="font-semibold underline shrink-0"
            >
              Review Raw XML
            </button>
          </div>
        )}

        {/* Collapsible Device Profile Controls */}
        {showProfileBar && (
          <div className="rounded-xl border border-outline-variant bg-surface-low p-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-semibold text-ink-secondary">Form Factor</span>
              <select
                value={profile.formFactor}
                onChange={(e) => {
                  const ff = e.target.value as DevicePreviewProfile['formFactor'];
                  const p = FORM_FACTOR_PRESETS[ff];
                  setProfile((prev) => ({
                    ...prev,
                    formFactor: ff,
                    effectiveWidthDp: prev.orientation === 'LANDSCAPE' ? p.h : p.w,
                    effectiveHeightDp: prev.orientation === 'LANDSCAPE' ? p.w : p.h,
                  }));
                }}
                className="h-8 rounded-lg border border-outline-variant bg-surface px-2 text-xs text-ink-primary"
              >
                <option value="COMPACT">Phone (411×891)</option>
                <option value="MEDIUM">Foldable (700×840)</option>
                <option value="EXPANDED">Tablet (1024×768)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-semibold text-ink-secondary">Orientation</span>
              <select
                value={profile.orientation}
                onChange={(e) => {
                  const next = e.target.value as DevicePreviewProfile['orientation'];
                  setProfile((prev) => {
                    if (prev.orientation === next) return prev;
                    return {
                      ...prev,
                      orientation: next,
                      effectiveWidthDp: prev.effectiveHeightDp,
                      effectiveHeightDp: prev.effectiveWidthDp,
                    };
                  });
                }}
                className="h-8 rounded-lg border border-outline-variant bg-surface px-2 text-xs text-ink-primary"
              >
                <option value="PORTRAIT">Portrait</option>
                <option value="LANDSCAPE">Landscape</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-semibold text-ink-secondary">Density</span>
              <select
                value={profile.densityBucket}
                onChange={(e) => setProfile((prev) => ({ ...prev, densityBucket: e.target.value as DensityBucket }))}
                className="h-8 rounded-lg border border-outline-variant bg-surface px-2 text-xs text-ink-primary"
              >
                {DENSITY_OPTIONS.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-semibold text-ink-secondary">API Level</span>
              <select
                value={profile.apiLevel}
                onChange={(e) => setProfile((prev) => ({ ...prev, apiLevel: Number(e.target.value) as 26 | 31 | 35 }))}
                className="h-8 rounded-lg border border-outline-variant bg-surface px-2 text-xs text-ink-primary"
              >
                {API_LEVEL_OPTIONS.map((a) => <option key={a} value={a}>API {a}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-semibold text-ink-secondary">Locale</span>
              <input
                type="text"
                value={profile.localeTag}
                onChange={(e) => setProfile((prev) => ({ ...prev, localeTag: e.target.value || 'default' }))}
                placeholder="default, en-US, fr"
                className="h-8 rounded-lg border border-outline-variant bg-surface px-2 text-xs font-mono-code text-ink-primary"
              />
            </label>
            <div className="flex flex-col gap-1">
              <span className="text-[10px] font-semibold text-ink-secondary">Theme</span>
              <button
                type="button"
                onClick={() => setProfile((prev) => ({ ...prev, nightMode: !prev.nightMode }))}
                className="h-8 rounded-lg border border-outline-variant bg-surface px-2 text-xs text-ink-primary flex items-center justify-center gap-1.5"
              >
                {profile.nightMode ? <Moon className="h-3.5 w-3.5 text-primary" /> : <Sun className="h-3.5 w-3.5 text-caution" />}
                {profile.nightMode ? 'Night' : 'Light'}
              </button>
            </div>
          </div>
        )}

        {/* Mobile Drawer Toggles (< lg) */}
        <div className="flex lg:hidden items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setMobileScreensOpen((v) => !v);
              setMobileInspectorOpen(false);
            }}
            className="flex-1 h-9 rounded-lg border border-outline-variant bg-surface-low text-xs font-semibold text-ink-primary"
          >
            {mobileScreensOpen ? 'Hide Screens' : `Screens (${screens.length})`}
          </button>
          <button
            type="button"
            onClick={() => {
              setMobileInspectorOpen((v) => !v);
              setMobileScreensOpen(false);
            }}
            className="flex-1 h-9 rounded-lg border border-outline-variant bg-surface-low text-xs font-semibold text-ink-primary"
          >
            {mobileInspectorOpen ? 'Hide Inspector' : `Inspector (${simState.events.length} ev)`}
          </button>
        </div>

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
          <div
            ref={splitContainerRef}
            className="grid grid-cols-1 gap-3 lg:gap-0 items-stretch"
            style={
              isDesktopSplit
                ? {
                    gridTemplateColumns: buildSplitGridTemplate(paneWidths, {
                      leftCollapsed,
                      rightCollapsed,
                    }),
                  }
                : undefined
            }
          >
            {/* Screen Navigator */}
            <div
              className={`${
                isDesktopSplit
                  ? leftCollapsed
                    ? 'hidden'
                    : 'flex'
                  : mobileScreensOpen
                    ? 'flex'
                    : 'hidden'
              } rounded-xl border border-outline-variant bg-surface-low p-2.5 flex-col gap-2 max-h-[680px] min-w-0 overflow-hidden`}
            >
              <div className="flex flex-wrap gap-1">
                {(['ALL', 'ACTIVITY', 'FRAGMENT', 'COMPOSE_DESTINATION', 'LAYOUT_ONLY'] as const).map((cat) => (
                  <FilterChip
                    key={cat}
                    selected={screenFilter === cat}
                    onClick={() => setScreenFilter(cat)}
                    label={cat === 'ALL' ? 'All' : cat === 'COMPOSE_DESTINATION' ? 'Compose' : cat === 'LAYOUT_ONLY' ? 'Layouts' : cat === 'ACTIVITY' ? 'Act.' : 'Frag.'}
                  />
                ))}
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1 pr-1">
                {filteredScreens.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => handleSelectScreen(s.id)}
                    className={`w-full shrink-0 text-left rounded-lg p-2 flex flex-col gap-0.5 transition-colors ${
                      activeScreen?.id === s.id
                        ? 'bg-primary-container text-on-primary-container'
                        : 'hover:bg-surface-container text-ink-primary'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold truncate">{s.title}</span>
                      {s.isLauncher && <StatusChip label="MAIN" tone="ready" />}
                      {s.kind === 'COMPOSE_DESTINATION' && <StatusChip label="COMPOSE" tone="caution" />}
                      {s.layoutPath && overlayState.dirtyPaths.includes(s.layoutPath) && (
                        <StatusChip label="*" tone="caution" />
                      )}
                    </div>
                    <span className="text-[10px] font-mono-code opacity-75 truncate">{s.subtitle}</span>
                    <span className="text-[10px] opacity-70 truncate">
                      {s.confidenceLevel ?? s.confidence} • {s.evidenceSource.replace(/_/g, ' ')}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Left Resizable Divider (Desktop) */}
            {isDesktopSplit && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize screens pane"
                aria-valuemin={WORKSPACE_PANE_LIMITS.leftMin}
                aria-valuemax={WORKSPACE_PANE_LIMITS.leftMax}
                aria-valuenow={paneWidths.leftPx}
                tabIndex={leftCollapsed ? -1 : 0}
                onKeyDown={(e) => handleDividerKeyDown('left', e)}
                onDoubleClick={() => setPaneWidths(resetWorkspacePaneWidths())}
                onPointerDown={(e) => {
                  if (leftCollapsed) return;
                  e.preventDefault();
                  dragStartRef.current = { x: e.clientX, startWidths: paneWidths };
                  setDraggingDivider('left');
                }}
                className={`${leftCollapsed ? 'hidden' : 'flex'} items-center justify-center cursor-col-resize select-none group focus-visible:outline-none`}
              >
                <div className={`w-1 h-16 rounded-full transition-colors ${draggingDivider === 'left' ? 'bg-primary' : 'bg-outline-variant group-hover:bg-primary/60 group-focus-visible:bg-primary'}`} />
              </div>
            )}

            {/* Canvas & Source Tabs */}
            <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low flex flex-col overflow-hidden min-h-[520px] min-w-0">
              <div className="px-3 py-2 border-b border-outline-variant flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 flex-wrap">
                  <FilterChip selected={canvasTab === 'PREVIEW'} onClick={() => setCanvasTab('PREVIEW')} label="Preview" />
                  <FilterChip
                    selected={canvasTab === 'RAW_XML'}
                    onClick={() => setCanvasTab('RAW_XML')}
                    label={overlayState.dirtyPaths.length > 0 ? `Raw XML (${overlayState.dirtyPaths.length}*)` : 'Raw XML'}
                  />
                  <FilterChip selected={canvasTab === 'RESOURCES'} onClick={() => setCanvasTab('RESOURCES')} label={`Res (${resolvedResourcesUsed.length})`} />
                  <FilterChip selected={canvasTab === 'UNSUPPORTED'} onClick={() => setCanvasTab('UNSUPPORTED')} label={`Unsup. (${unsupportedNodes.length})`} />
                </div>
                {canvasTab === 'PREVIEW' && (
                  <div className="flex items-center gap-1">
                    {incrementalStats.isIncremental && isActiveLayoutDirty && (
                      <span className="hidden xl:inline text-[10px] font-mono-code text-ready mr-1 tabular-nums">
                        {incrementalStats.reused} reused / {incrementalStats.updated} updated
                      </span>
                    )}
                    <button
                      type="button"
                      aria-label="Zoom out"
                      onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(2))))}
                      className="rea-press h-7 w-7 rounded-lg flex items-center justify-center hover:bg-surface-container cursor-pointer"
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <span className="text-[11px] font-mono-code w-9 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
                    <button
                      type="button"
                      aria-label="Zoom in"
                      onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(2))))}
                      className="rea-press h-7 w-7 rounded-lg flex items-center justify-center hover:bg-surface-container cursor-pointer"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                    <FilterChip selected={showBounds} onClick={() => setShowBounds((v) => !v)} label="Bounds" />
                  </div>
                )}
              </div>

              {canvasTab === 'RAW_XML' ? (
                activeLayoutPath ? (
                  <div className="flex-1 flex flex-col min-h-0 bg-canvas">
                    <div className="px-3 py-2 border-b border-outline-variant bg-surface-container/40 flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[10px] font-mono-code text-ink-primary truncate">{activeLayoutPath}</span>
                        <StatusChip
                          label={isActiveLayoutDirty ? 'WORKING COPY · MODIFIED' : 'WORKING COPY'}
                          tone={isActiveLayoutDirty ? 'caution' : 'info'}
                        />
                        {isRecompiling && (
                          <span className="text-[10px] font-mono-code text-primary">Compiling…</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 flex-wrap">
                        <button
                          type="button"
                          disabled={!canUndoPath(overlayState, activeLayoutPath)}
                          onClick={() => setOverlayState((prev) => undoWorkingCopyEdit(prev, activeLayoutPath))}
                          className="h-7 px-2 rounded-md border border-outline-variant bg-surface-low text-[10px] font-semibold text-ink-primary disabled:opacity-40 flex items-center gap-1"
                          aria-label="Undo XML edit"
                        >
                          <Undo2 className="h-3 w-3" /> Undo
                        </button>
                        <button
                          type="button"
                          disabled={!canRedoPath(overlayState, activeLayoutPath)}
                          onClick={() => setOverlayState((prev) => redoWorkingCopyEdit(prev, activeLayoutPath))}
                          className="h-7 px-2 rounded-md border border-outline-variant bg-surface-low text-[10px] font-semibold text-ink-primary disabled:opacity-40 flex items-center gap-1"
                          aria-label="Redo XML edit"
                        >
                          <Redo2 className="h-3 w-3" /> Redo
                        </button>
                        <button
                          type="button"
                          disabled={!isActiveLayoutDirty}
                          onClick={() => {
                            setOverlayState((prev) => revertWorkingCopyFile(prev, activeLayoutPath));
                            setLiveEditDiagnostics([]);
                            showSnackbar('Reverted file to original decoded APK snapshot.');
                          }}
                          className="h-7 px-2 rounded-md border border-outline-variant bg-surface-low text-[10px] font-semibold text-ink-primary disabled:opacity-40"
                        >
                          Revert
                        </button>
                        {overlayState.dirtyPaths.length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              setOverlayState((prev) => revertAllWorkingCopyEdits(prev));
                              setLiveEditDiagnostics([]);
                              showSnackbar('Reverted all working-copy edits.');
                            }}
                            className="h-7 px-2 rounded-md border border-caution/40 bg-caution-container/20 text-[10px] font-semibold text-caution"
                          >
                            Revert All ({overlayState.dirtyPaths.length})
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="px-3 py-1.5 border-b border-outline-variant/60 bg-surface-low text-[10px] text-ink-secondary flex items-center justify-between gap-2 flex-wrap">
                      <span>Original APK snapshot is never mutated — edits apply to an isolated in-memory working-copy overlay.</span>
                      {incrementalStats.isIncremental && isActiveLayoutDirty && (
                        <span className="font-mono-code text-ready">
                          Incremental IR: {incrementalStats.reused} reused / {incrementalStats.updated} updated
                        </span>
                      )}
                    </div>

                    {liveEditDiagnostics.length > 0 && (
                      <div className="px-3 py-2 border-b border-caution/40 bg-caution-container/25 text-[11px] text-caution flex flex-col gap-0.5">
                        {liveEditDiagnostics.map((d, i) => (
                          <div key={i} className="font-mono-code">
                            <strong>{d.code}:</strong> {d.message}
                          </div>
                        ))}
                      </div>
                    )}

                    <textarea
                      value={activeEffectiveXml}
                      onChange={(e) => {
                        const next = e.target.value;
                        setOverlayState((prev) =>
                          applyWorkingCopyEdit(prev, activeLayoutPath, next, baseActiveXml),
                        );
                      }}
                      spellCheck={false}
                      aria-label={`Live XML editor for ${activeLayoutPath}`}
                      className="flex-1 min-h-[280px] w-full resize-none p-3 font-mono-code text-[11px] leading-5 bg-canvas text-ink-primary focus:outline-none focus:ring-1 focus:ring-inset focus:ring-primary"
                    />

                    {(activeDeps.includes.length > 0 ||
                      activeDeps.styles.length > 0 ||
                      activeDeps.strings.length > 0 ||
                      activeDeps.colors.length > 0 ||
                      activeDeps.dimens.length > 0 ||
                      activeDeps.drawables.length > 0) && (
                      <div className="px-3 py-2 border-t border-outline-variant bg-surface-low flex flex-wrap items-center gap-1.5 text-[10px] font-mono-code text-ink-secondary">
                        <span className="font-sans font-semibold uppercase tracking-wide">Deps:</span>
                        {activeDeps.includes.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-surface-container text-primary">
                            includes ({activeDeps.includes.length})
                          </span>
                        )}
                        {activeDeps.styles.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-surface-container text-ink-primary">
                            styles ({activeDeps.styles.length})
                          </span>
                        )}
                        {activeDeps.strings.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-surface-container text-ink-primary">
                            strings ({activeDeps.strings.length})
                          </span>
                        )}
                        {activeDeps.colors.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-surface-container text-ink-primary">
                            colors ({activeDeps.colors.length})
                          </span>
                        )}
                        {activeDeps.dimens.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-surface-container text-ink-primary">
                            dimens ({activeDeps.dimens.length})
                          </span>
                        )}
                        {activeDeps.drawables.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-surface-container text-ink-primary">
                            drawables ({activeDeps.drawables.length})
                          </span>
                        )}
                        {affectedLayoutsByLastEdit.length > 1 && (
                          <span className="text-info">
                            • {affectedLayoutsByLastEdit.length} layouts affected
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex-1 overflow-auto p-4 bg-canvas flex flex-col items-center justify-center text-center gap-2">
                    <Code2 className="h-6 w-6 text-ink-secondary opacity-70" />
                    <div className="text-xs font-semibold text-ink-primary">
                      {zeroNodeAnalysis?.headline ?? 'No Decoded XML Payload'}
                    </div>
                    <p className="text-[11px] text-ink-secondary max-w-md">
                      {zeroNodeAnalysis?.explanation ?? 'No decoded XML payload is attached to this screen.'}
                    </p>
                    <div className="flex flex-wrap justify-center gap-2 mt-1">
                      <button
                        type="button"
                        onClick={() => navigate({ name: 'decompiler', projectId })}
                        className="h-9 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold"
                      >
                        Open Decompiler
                      </button>
                      {zeroNodeAnalysis?.trace.matchedClassId && (
                        <button
                          type="button"
                          onClick={() => navigate({ name: 'explorer', projectId, documentId: `class:${zeroNodeAnalysis.trace.matchedClassId}` })}
                          className="h-9 px-3 rounded-lg border border-outline-variant bg-surface-low text-ink-primary text-xs font-semibold"
                        >
                          Open Class / Smali
                        </button>
                      )}
                    </div>
                  </div>
                )
              ) : canvasTab === 'RESOURCES' ? (
                <div className="flex-1 overflow-auto p-3 flex flex-col gap-1.5 bg-canvas">
                  {resolvedResourcesUsed.length === 0 ? (
                    <div className="rounded-xl border border-outline-variant bg-surface-low p-4 text-xs flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-ink-primary">Resolved Resources: 0</strong>
                        <StatusChip
                          label={`${resourceStats.totalDecodedResources} in ARSC`}
                          tone={resourceStats.totalDecodedResources > 0 ? 'info' : 'caution'}
                        />
                      </div>
                      <p className="text-[11px] text-ink-secondary">{resourceStats.resEmptyExplanation}</p>
                      <button
                        type="button"
                        onClick={() => navigate({ name: 'decompiler', projectId })}
                        className="h-9 px-3 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold self-start"
                      >
                        Inspect Decompiler / Resources
                      </button>
                    </div>
                  ) : (
                    resolvedResourcesUsed.slice(0, 120).map((r, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => handleSelectSharedNode(r.nodeId)}
                        className={`w-full text-left rounded-lg border px-2.5 py-2 text-[11px] font-mono-code flex items-center justify-between gap-2 transition-colors ${
                          selectedNodeId === r.nodeId
                            ? 'border-primary bg-primary-container/25'
                            : 'border-outline-variant bg-surface-low hover:bg-surface-container'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-primary truncate">{r.node}.{r.prop}</div>
                          <div className="text-[10px] text-ink-secondary truncate">{r.source}</div>
                        </div>
                        <span className="text-ink-primary truncate max-w-[45%]">{r.value}</span>
                      </button>
                    ))
                  )}
                </div>
              ) : canvasTab === 'UNSUPPORTED' ? (
                <div className="flex-1 overflow-auto p-3 flex flex-col gap-2 bg-canvas">
                  {activeScreen?.kind === 'COMPOSE_DESTINATION' && (
                    <div className="rounded-xl border border-caution/40 bg-caution-container/25 p-3 text-xs text-ink-primary flex flex-col gap-2">
                      <strong className="text-caution">Runtime rendering unavailable in reconstructed mode.</strong>
                      <p className="text-[11px] text-ink-secondary">Jetpack Compose UI is generated dynamically at runtime. Use Run on Android to inspect genuine output.</p>
                      <button
                        type="button"
                        onClick={() => navigate({ name: 'actual_preview', projectId })}
                        className="h-9 px-3 rounded-lg bg-primary text-on-primary text-xs font-semibold self-start"
                      >
                        Run on Android
                      </button>
                    </div>
                  )}
                  {unsupportedNodes.length === 0 ? (
                    <div className="rounded-xl border border-outline-variant bg-surface-low p-4 text-xs flex flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-ink-primary">Unsupported Widgets: 0</strong>
                        <StatusChip
                          label={`${resourceStats.compiledNodeCount} nodes`}
                          tone={resourceStats.compiledNodeCount > 0 ? 'ready' : 'caution'}
                        />
                      </div>
                      <p className="text-[11px] text-ink-secondary">{resourceStats.unsupEmptyExplanation}</p>
                    </div>
                  ) : (
                    unsupportedNodes.map((u) => {
                      const cap = resolveWidgetCapability(u.tag);
                      return (
                        <div
                          key={u.id}
                          onClick={() => handleSelectSharedNode(u.id)}
                          className={`rounded-lg border p-2.5 text-xs flex flex-col gap-1 cursor-pointer transition-colors ${
                            selectedNodeId === u.id
                              ? 'border-primary bg-primary-container/20'
                              : 'border-caution/35 bg-surface-low hover:bg-surface-container/60'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono-code font-semibold text-caution truncate">{u.displayLabel}</span>
                            <span className="text-[9px] font-mono-code text-ink-secondary shrink-0">{cap.supportTier}</span>
                          </div>
                          <div className="text-[11px] text-ink-secondary">{u.unsupportedReason ?? cap.fallbackStrategy}</div>
                          <div className="text-[10px] font-mono-code text-ink-secondary">
                            Fallback: {cap.fallbackStrategy}
                            {u.sourceLine ? ` • L${u.sourceLine}` : ''}
                          </div>
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectSharedNode(u.id);
                                handleRecoveryAction({ label: 'Raw XML', target: 'RAW_XML' });
                              }}
                              className="text-[10px] font-semibold text-primary hover:underline"
                            >
                              Raw XML
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRecoveryAction({ label: 'Run on Android', target: 'ACTUAL_PREVIEW' });
                              }}
                              className="text-[10px] font-semibold text-info hover:underline"
                            >
                              Run on Android
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              ) : (
                <div
                  ref={canvasScrollRef}
                  onScroll={(e) => {
                    savedScrollTopRef.current = e.currentTarget.scrollTop;
                  }}
                  className="flex-1 overflow-auto p-4 flex justify-center items-start bg-canvas"
                >
                  {activeScreen?.kind === 'COMPOSE_DESTINATION' ? (
                    <div className="max-w-sm rounded-2xl border border-caution/40 bg-surface-low p-5 flex flex-col gap-3 text-center">
                      <AlertTriangle className="h-8 w-8 text-caution mx-auto" />
                      <h3 className="font-display text-sm font-bold text-ink-primary">Compose Candidate Detected</h3>
                      <p className="text-xs text-ink-secondary">
                        Runtime rendering unavailable in reconstructed mode. Evidence: {activeScreen.discoveryMethod ?? 'Static Compose metadata'}.
                      </p>
                      <button
                        type="button"
                        onClick={() => navigate({ name: 'actual_preview', projectId })}
                        className="h-10 px-4 rounded-xl bg-primary text-on-primary text-xs font-semibold"
                      >
                        Open Actual Android Execution
                      </button>
                    </div>
                  ) : (
                    <div
                      className={`rounded-2xl border-2 border-outline p-3 shadow-lg transition-transform origin-top ${
                        profile.nightMode ? 'bg-slate-900 text-slate-100' : 'bg-surface text-ink-primary'
                      }`}
                      style={{
                        width: `${Math.min(profile.effectiveWidthDp, 460)}px`,
                        transform: `scale(${zoom})`,
                      }}
                    >
                      <div className="text-[10px] font-mono-code opacity-75 pb-2 border-b border-outline-variant mb-2 flex justify-between gap-2">
                        <span className="truncate">{activeScreen?.title}</span>
                        <span className="shrink-0">{profile.effectiveWidthDp}×{profile.effectiveHeightDp}dp • {compiled?.nodeCount ?? 0} nodes</span>
                      </div>
                      {compiled?.root ? (
                        renderIrNode(compiled.root)
                      ) : zeroNodeAnalysis ? (
                        <div className="p-2 flex flex-col gap-2.5 text-left">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-ink-primary leading-snug">{zeroNodeAnalysis.headline}</div>
                              <div className="text-[10px] font-mono-code text-ink-secondary mt-0.5 truncate">
                                {zeroNodeAnalysis.trace.activityName ?? activeScreen?.subtitle}
                              </div>
                            </div>
                            <StatusChip label={zeroNodeAnalysis.badge} tone={zeroNodeAnalysis.tone} />
                          </div>

                          <p className="text-[11px] text-ink-secondary leading-relaxed">{zeroNodeAnalysis.explanation}</p>

                          <div className="rounded-lg border border-outline-variant bg-surface-container/60 p-2 flex flex-col gap-1.5">
                            <div className="text-[10px] font-semibold uppercase tracking-wide text-ink-secondary">
                              Extraction &amp; Decode Pipeline
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                              {zeroNodeAnalysis.stageChecks.map((st) => (
                                <div key={st.id} className="rounded-md bg-surface-low border border-outline-variant/60 px-2 py-1 flex flex-col gap-0.5 min-w-0">
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="text-[10px] font-semibold text-ink-primary truncate">{st.label}</span>
                                    <span
                                      className={`text-[9px] font-mono-code font-bold shrink-0 ${
                                        st.status === 'OK'
                                          ? 'text-ready'
                                          : st.status === 'WARN'
                                            ? 'text-caution'
                                            : 'text-ink-secondary'
                                      }`}
                                    >
                                      {st.status} ({st.count})
                                    </span>
                                  </div>
                                  <span className="text-[9px] text-ink-secondary leading-tight truncate">{st.detail}</span>
                                </div>
                              ))}
                            </div>
                          </div>

                          {zeroNodeAnalysis.trace.activityName && (
                            <div className="rounded-lg border border-outline-variant bg-surface-container/40 p-2 text-[10px] font-mono-code text-ink-secondary flex flex-col gap-0.5">
                              <div className="font-sans text-[10px] font-semibold uppercase tracking-wide text-ink-secondary mb-0.5">
                                Activity UI-Source Trace
                              </div>
                              <div>
                                Class:{' '}
                                <span className="text-ink-primary">
                                  {zeroNodeAnalysis.trace.matchedClassName ?? 'Not matched (obfuscated or missing DEX)'}
                                </span>
                              </div>
                              <div>
                                setContentView:{' '}
                                <span className="text-ink-primary">{zeroNodeAnalysis.trace.hasSetContentViewCall ? 'Detected' : 'Not detected'}</span>
                              </div>
                              <div>
                                LayoutInflater.inflate:{' '}
                                <span className="text-ink-primary">{zeroNodeAnalysis.trace.hasLayoutInflaterCall ? 'Detected' : 'Not detected'}</span>
                              </div>
                              {zeroNodeAnalysis.trace.hasComposeHint && (
                                <div>
                                  Compose hint: <span className="text-caution">setContent / ComposeView / @Composable</span>
                                </div>
                              )}
                              {zeroNodeAnalysis.trace.hasFragmentOrNavHint && (
                                <div>
                                  Fragment / Nav setup: <span className="text-info">Detected</span>
                                </div>
                              )}
                              {zeroNodeAnalysis.trace.forwardingTargets.length > 0 && (
                                <div className="truncate">
                                  Forwarding targets: <span className="text-primary">{zeroNodeAnalysis.trace.forwardingTargets.join(', ')}</span>
                                </div>
                              )}
                              {zeroNodeAnalysis.trace.hexLayoutRefs.length > 0 && (
                                <div className="truncate">
                                  Hex refs: <span className="text-primary">{zeroNodeAnalysis.trace.hexLayoutRefs.join(', ')}</span>
                                </div>
                              )}
                              {zeroNodeAnalysis.trace.hasThemeOrWindowBgHint && (
                                <div>
                                  Splash/Theme hint: <span className="text-info">windowBackground / SplashScreen</span>
                                </div>
                              )}
                              {zeroNodeAnalysis.trace.candidateXmlPaths.length > 0 && (
                                <div className="truncate">
                                  Candidate XML: <span className="text-primary">{zeroNodeAnalysis.trace.candidateXmlPaths[0]}</span>
                                </div>
                              )}
                            </div>
                          )}

                          <ul className="text-[11px] text-ink-secondary list-disc pl-4 space-y-0.5">
                            {zeroNodeAnalysis.recoverySteps.map((step, i) => (
                              <li key={i}>{step}</li>
                            ))}
                          </ul>

                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {zeroNodeAnalysis.actions.map((act, i) => (
                              <button
                                key={act.id}
                                type="button"
                                onClick={() => handleZeroNodeAction(act)}
                                className={`h-8 px-2.5 rounded-lg text-[11px] font-semibold ${
                                  i === 0
                                    ? 'bg-primary text-on-primary'
                                    : 'border border-outline-variant bg-surface-container text-ink-primary'
                                }`}
                              >
                                {act.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="p-4 text-xs text-ink-secondary text-center">
                          No layout nodes available. Open Diagnostics for stage details.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Right Resizable Divider (Desktop) */}
            {isDesktopSplit && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize inspector pane"
                aria-valuemin={WORKSPACE_PANE_LIMITS.rightMin}
                aria-valuemax={WORKSPACE_PANE_LIMITS.rightMax}
                aria-valuenow={paneWidths.rightPx}
                tabIndex={rightCollapsed ? -1 : 0}
                onKeyDown={(e) => handleDividerKeyDown('right', e)}
                onDoubleClick={() => setPaneWidths(resetWorkspacePaneWidths())}
                onPointerDown={(e) => {
                  if (rightCollapsed) return;
                  e.preventDefault();
                  dragStartRef.current = { x: e.clientX, startWidths: paneWidths };
                  setDraggingDivider('right');
                }}
                className={`${rightCollapsed ? 'hidden' : 'flex'} items-center justify-center cursor-col-resize select-none group focus-visible:outline-none`}
              >
                <div className={`w-1 h-16 rounded-full transition-colors ${draggingDivider === 'right' ? 'bg-primary' : 'bg-outline-variant group-hover:bg-primary/60 group-focus-visible:bg-primary'}`} />
              </div>
            )}

            {/* Inspector / Simulated Event Log / Diagnostics */}
            <div
              className={`${
                isDesktopSplit
                  ? rightCollapsed
                    ? 'hidden'
                    : 'flex'
                  : mobileInspectorOpen
                    ? 'flex'
                    : 'hidden'
              } rounded-xl border border-outline-variant bg-surface-low p-3 flex-col gap-3 max-h-[680px] overflow-y-auto min-w-0`}
            >
              <div className="flex items-center gap-1 flex-wrap">
                <FilterChip selected={inspectorTab === 'NODE'} onClick={() => setInspectorTab('NODE')} label="Inspector" />
                <FilterChip selected={inspectorTab === 'EVENTS'} onClick={() => setInspectorTab('EVENTS')} label={`Events (${simState.events.length})`} />
                <FilterChip selected={inspectorTab === 'DIAGNOSTICS'} onClick={() => setInspectorTab('DIAGNOSTICS')} label={`Diag (${compiled?.diagnostics.length ?? 0})`} />
              </div>

              {inspectorTab === 'NODE' ? (
                <>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                    <Eye className="h-4 w-4 text-primary" /> View Inspector
                  </div>
                  {selectedNode ? (
                    <>
                      <div className="rounded-lg bg-surface-container p-2.5">
                        <div className="text-xs font-mono-code font-semibold text-ink-primary">{selectedNode.tag}</div>
                        {selectedNode.resolvedProps.layoutId && (
                          <div className="text-[11px] font-mono-code text-primary">@{selectedNode.resolvedProps.layoutId}</div>
                        )}
                        <div className="text-[10px] font-mono-code text-ink-secondary mt-1">
                          Action: {selectedNode.interactionDescriptor?.kind ?? 'NONE'}
                        </div>
                        <div className="mt-1.5 pt-1.5 border-t border-outline-variant/50 text-[10px] font-mono-code text-ink-secondary flex flex-col gap-0.5">
                          <div className="truncate">
                            Node ID: <span className="text-ink-primary">{selectedNode.id}</span>
                          </div>
                          {activeScreen?.layoutPath && (
                            <div className="truncate">
                              Source XML:{' '}
                              <span className="text-primary">
                                {activeScreen.layoutPath}
                                {selectedNode.sourceLine ? `:L${selectedNode.sourceLine}` : ''}
                              </span>
                            </div>
                          )}
                          <div>
                            Evidence map: <span className="text-ink-primary">{Object.keys(selectedNode.evidence).length} prop{Object.keys(selectedNode.evidence).length === 1 ? '' : 's'}</span>
                          </div>
                          <div>
                            Renderer:{' '}
                            <span className="text-ink-primary">
                              {selectedNode.rendererId ?? resolveWidgetCapability(selectedNode.tag).id}
                            </span>{' '}
                            ({selectedNode.supportTier ?? resolveWidgetCapability(selectedNode.tag).supportTier})
                          </div>
                          {(selectedNode.approximationLimits ?? resolveWidgetCapability(selectedNode.tag).approximationLimits).length > 0 && (
                            <div className="text-[9px] text-ink-secondary pt-0.5 leading-snug">
                              Limit: {(selectedNode.approximationLimits ?? resolveWidgetCapability(selectedNode.tag).approximationLimits)[0]}
                            </div>
                          )}
                        </div>
                      </div>
                      {selectedNode.inferredNavigationTarget && (
                        <div className="rounded-lg border border-info/40 bg-info-container p-2 text-[11px] text-info">
                          {selectedNode.inferredNavigationTarget}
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
                    <p className="text-xs text-ink-secondary">
                      Click any widget inside the canvas to inspect attributes, resolved values, and provenance.
                    </p>
                  )}

                  {activeScreen?.layoutPath && (
                    <button
                      type="button"
                      onClick={() => navigate({ name: 'explorer', projectId, documentId: `xml:${activeScreen.layoutPath}` })}
                      className="h-10 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold flex items-center justify-center gap-1.5"
                    >
                      <Code2 className="h-3.5 w-3.5" /> Open XML in Explorer
                    </button>
                  )}
                </>
              ) : inspectorTab === 'EVENTS' ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                      <Activity className="h-4 w-4 text-primary" /> Simulated Events
                    </div>
                    <button
                      type="button"
                      onClick={handleResetSimulation}
                      className="text-[11px] font-semibold text-primary hover:underline"
                    >
                      Reset
                    </button>
                  </div>
                  <p className="text-[10px] text-ink-secondary">
                    Every event below is local-only (<span className="font-mono-code">isSimulated: true</span>) and never invokes target APK code.
                  </p>
                  {simState.events.length === 0 ? (
                    <p className="text-xs text-ink-secondary py-4 text-center">Interact with buttons, inputs, toggles, or sliders in the canvas.</p>
                  ) : (
                    simState.events.map((ev) => (
                      <div key={ev.id} className="rounded-lg border border-outline-variant bg-surface-container p-2 text-[11px] flex flex-col gap-0.5">
                        <div className="flex items-center justify-between gap-1 font-mono-code">
                          <span className="text-primary font-semibold">{ev.action}</span>
                          <span className="text-[10px] text-ink-secondary">SIMULATED</span>
                        </div>
                        <div className="text-ink-primary leading-snug">{ev.result}</div>
                        <div className="text-[10px] font-mono-code text-ink-secondary">
                          {ev.evidenceOrigin} • {ev.timestampIso.slice(11, 19)}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {compiled && compiled.diagnostics.length > 0 ? (
                    compiled.diagnostics.slice(0, 30).map((d, i) => (
                      <div
                        key={i}
                        onClick={() => {
                          if (d.nodeId) handleSelectSharedNode(d.nodeId, false);
                        }}
                        className={`text-[11px] rounded-lg p-2.5 text-ink-secondary flex flex-col gap-1 border transition-colors ${
                          d.nodeId ? 'cursor-pointer' : ''
                        } ${
                          d.nodeId && selectedNodeId === d.nodeId
                            ? 'border-primary bg-primary-container/20'
                            : 'border-transparent bg-surface-container'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono-code text-ink-primary font-semibold truncate">{d.code}</span>
                          {d.stage && (
                            <span className="text-[9px] font-mono-code px-1.5 py-0.5 rounded bg-surface-low border border-outline-variant/60 text-ink-secondary shrink-0">
                              {d.stage}
                            </span>
                          )}
                        </div>
                        <div>{d.message}</div>
                        {(d.sourceLocation?.layoutPath || d.sourceLocation?.line || d.nodeId) && (
                          <div className="text-[9px] font-mono-code text-ink-secondary truncate">
                            {d.sourceLocation?.layoutPath ?? 'layout'}
                            {d.sourceLocation?.line ? `:L${d.sourceLocation.line}` : ''}
                            {d.nodeId ? ` • ${d.nodeId}` : ''}
                          </div>
                        )}
                        {d.recovery && <div className="text-[10px] text-info">{d.recovery}</div>}
                        {d.recoveryAction && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (d.nodeId) setSelectedNodeId(d.nodeId);
                              handleRecoveryAction(d.recoveryAction!);
                            }}
                            className="self-start text-[10px] font-semibold text-primary hover:underline"
                          >
                            {d.recoveryAction.label} →
                          </button>
                        )}
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-ink-secondary py-4 text-center">No diagnostics reported for this screen.</p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {showModeInfo && (() => {
        const modal = (
          <div
            className="rea-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
            onClick={() => setShowModeInfo(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="compare-modes-title"
              className="rea-pop rea-surface-overlay w-full max-w-lg rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-3"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 id="compare-modes-title" className="font-display text-lg font-semibold text-ink-primary">
                Reconstructed vs. Actual Android Execution
              </h3>
              <p className="text-xs text-ink-secondary">
                <strong className="text-ink-primary">Reconstructed Preview:</strong> Builds a static, non-executing visual estimate from decoded XML and resources.arsc. Interactions are local-only (<span className="font-mono-code">isSimulated: true</span>).
              </p>
              <p className="text-xs text-ink-secondary">
                <strong className="text-ink-primary">Run on Android:</strong> Installs and launches the real APK through Android <span className="font-mono-code">PackageInstaller</span> on a native Android device after preflight and explicit confirmation.
              </p>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowModeInfo(false)}
                  className="rea-btn px-4 py-2 rounded-xl text-sm font-semibold text-primary hover:bg-surface-container cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  Close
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

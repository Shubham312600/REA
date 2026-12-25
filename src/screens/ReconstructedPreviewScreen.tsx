import React, { useEffect, useMemo, useState } from 'react';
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
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  Sun,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  DecompilerProjectData,
  DensityBucket,
  DevicePreviewProfile,
  ExtractionReport,
  PreviewIrNode,
  PreviewScreenKind,
  WorkingCopyRevision,
} from '../core/models';
import { localStore } from '../core/storage';
import { editorStorage } from '../core/editorStorage';
import { applyWorkingCopyToDecompilerData } from '../engines/liveUpdateEngine';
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

  const compiled = useMemo(() => {
    if (!activeScreen) return null;
    const xmlDoc = decompilerData?.xmlDocuments.find((d) => d.path === activeScreen.layoutPath);
    const compileOpts = {
      drawableXmlByPath,
      extraction,
      decompilerData,
      splitCount: project?.splitCount ?? 1,
    };
    if (!xmlDoc) {
      return compileLayoutToIrCached({
        projectId,
        apkSha256: project?.fileMetadata.sha256Hex ?? 'unknown',
        screen: activeScreen,
        rawXml: '',
        resources: decompilerData?.resources ?? [],
        profile,
        options: compileOpts,
      });
    }
    return compileLayoutToIrCached({
      projectId,
      apkSha256: project?.fileMetadata.sha256Hex ?? 'unknown',
      screen: activeScreen,
      rawXml: xmlDoc.content,
      resources: decompilerData?.resources ?? [],
      profile,
      options: compileOpts,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, project?.fileMetadata.sha256Hex, project?.splitCount, activeScreen, extraction, decompilerData, profile, drawableXmlByPath, syncedOverlay.previewCacheKey]);

  const allNodes = useMemo(() => collectNodes(compiled?.root ?? null), [compiled]);
  const unsupportedNodes = useMemo(() => allNodes.filter((n) => n.isUnsupported), [allNodes]);
  const resolvedResourcesUsed = useMemo(() => {
    const rows: Array<{ node: string; prop: string; raw: string; value: string; source: string }> = [];
    for (const n of allNodes) {
      for (const [prop, source] of Object.entries(n.evidence)) {
        if (prop === 'tag') continue;
        const val = n.resolvedProps[prop as keyof typeof n.resolvedProps];
        if (typeof val === 'string') {
          rows.push({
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

  const renderIrNode = (node: PreviewIrNode): React.ReactNode => {
    const isSelected = node.id === selectedNodeId;
    const isPulsing = node.id === lastTapPulseId;
    const isRow = node.resolvedProps.orientation === 'horizontal';
    const simpleTag = node.tag.includes('.') ? node.tag.slice(node.tag.lastIndexOf('.') + 1) : node.tag;
    const bgHex = safeColor(node.resolvedProps.background) ?? safeColor(node.resolvedProps.drawablePreview?.solidColor);
    const textHex = safeColor(node.resolvedProps.textColor);
    const cornerRadius = node.resolvedProps.cornerRadiusDp ?? node.resolvedProps.drawablePreview?.cornerRadiusDp;
    const isDisabled = node.resolvedProps.enabled === false;
    const isGone = node.resolvedProps.visibility === 'gone';
    if (isGone) return null;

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

    if (node.isUnsupported) {
      const isCompose = simpleTag === 'ComposeView';
      return (
        <button
          key={node.id}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`w-full text-left p-2.5 rounded-lg border border-dashed text-[11px] font-mono-code ${
            isSelected ? 'border-primary bg-primary-container/40' : 'border-caution bg-caution-container/25'
          }`}
        >
          <div className="text-caution font-semibold">
            {isCompose ? '[COMPOSE · RUNTIME REQUIRED]' : `[INERT PLACEHOLDER] ${simpleTag}`}
          </div>
          <div className="text-[10px] text-ink-secondary mt-0.5">
            {node.unsupportedReason ?? 'Runtime rendering unavailable in reconstructed mode.'}
          </div>
        </button>
      );
    }

    if (simpleTag.includes('Button') || simpleTag === 'Chip' || simpleTag === 'FloatingActionButton') {
      return (
        <button
          key={node.id}
          type="button"
          style={inlineBox}
          onClick={(e) => {
            e.stopPropagation();
            handleTapNode(node);
          }}
          className={`px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-semibold text-center flex items-center justify-center gap-1.5 cursor-pointer ${ringStyle}`}
        >
          {renderDrawablePreviewBadge(node)}
          <span>{node.resolvedProps.text ?? simpleTag}</span>
        </button>
      );
    }

    if (simpleTag.includes('EditText')) {
      const val = simState.textByNode[node.id] ?? node.resolvedProps.text ?? '';
      return (
        <input
          key={node.id}
          type="text"
          value={val}
          disabled={isDisabled}
          placeholder={node.resolvedProps.hint ?? 'Simulated input'}
          aria-label={node.displayLabel}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          onChange={(e) => {
            if (!activeScreen) return;
            setSimState(simulateTextInputAction({
              state: simState,
              screenId: activeScreen.id,
              node,
              value: e.target.value,
            }));
          }}
          style={inlineBox}
          className={`w-full px-2.5 py-1.5 rounded border border-outline bg-surface text-xs text-ink-primary ${ringStyle}`}
        />
      );
    }

    if (simpleTag === 'CheckBox' || simpleTag === 'RadioButton' || simpleTag.includes('Switch')) {
      const checked = simState.checkedByNode[node.id] ?? Boolean(node.resolvedProps.checked);
      return (
        <label
          key={node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`flex items-center gap-2 px-2 py-1 rounded text-xs text-ink-primary cursor-pointer ${ringStyle}`}
        >
          <input
            type={simpleTag === 'RadioButton' ? 'radio' : 'checkbox'}
            checked={checked}
            disabled={isDisabled}
            onChange={(e) => {
              if (!activeScreen) return;
              setSimState(simulateToggleAction({
                state: simState,
                screenId: activeScreen.id,
                node,
                nextChecked: e.target.checked,
              }));
            }}
            className="accent-primary"
          />
          <span>{node.resolvedProps.text ?? simpleTag}</span>
        </label>
      );
    }

    if (simpleTag === 'SeekBar' || simpleTag === 'Slider') {
      const max = node.resolvedProps.maxProgress ?? 100;
      const val = simState.seekByNode[node.id] ?? node.resolvedProps.progress ?? 40;
      return (
        <div
          key={node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`px-2 py-1.5 rounded flex items-center gap-2 ${ringStyle}`}
        >
          <input
            type="range"
            min={0}
            max={max}
            value={val}
            disabled={isDisabled}
            aria-label={node.displayLabel}
            onChange={(e) => {
              if (!activeScreen) return;
              setSimState(simulateSeekAction({
                state: simState,
                screenId: activeScreen.id,
                node,
                value: Number(e.target.value),
              }));
            }}
            className="flex-1 accent-primary"
          />
          <span className="text-[10px] font-mono-code text-ink-secondary w-7 text-right">{val}</span>
        </div>
      );
    }

    if (simpleTag === 'Spinner') {
      const options = node.resolvedProps.entries && node.resolvedProps.entries.length > 0
        ? node.resolvedProps.entries
        : ['Option 1 (static placeholder)', 'Option 2 (static placeholder)'];
      const selectedIdx = simState.selectedIndexByNode[node.id] ?? 0;
      return (
        <select
          key={node.id}
          value={selectedIdx}
          disabled={isDisabled}
          aria-label={node.displayLabel}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          onChange={(e) => {
            if (!activeScreen) return;
            const idx = Number(e.target.value);
            setSimState(simulateSpinnerSelectAction({
              state: simState,
              screenId: activeScreen.id,
              node,
              index: idx,
              optionLabel: options[idx] ?? '',
            }));
          }}
          className={`w-full px-2 py-1.5 rounded border border-outline bg-surface text-xs text-ink-primary ${ringStyle}`}
        >
          {options.map((opt, idx) => (
            <option key={idx} value={idx}>{opt}</option>
          ))}
        </select>
      );
    }

    if (simpleTag === 'ProgressBar' || simpleTag.includes('ProgressIndicator')) {
      const max = Math.max(1, node.resolvedProps.maxProgress ?? 100);
      const val = Math.min(max, Math.max(0, node.resolvedProps.progress ?? 50));
      return (
        <div
          key={node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`p-1.5 rounded ${ringStyle}`}
        >
          <div className="h-2 w-full rounded-full bg-surface-container overflow-hidden">
            <div className="h-full bg-primary" style={{ width: `${Math.round((val / max) * 100)}%` }} />
          </div>
        </div>
      );
    }

    if (simpleTag === 'TabLayout') {
      const activeIdx = simState.activeTabByNode[node.id] ?? 0;
      const tabs = node.resolvedProps.entries?.length ? node.resolvedProps.entries : ['Tab 1', 'Tab 2', 'Tab 3'];
      return (
        <div
          key={node.id}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`flex border-b border-outline-variant ${ringStyle}`}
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
                  node,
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
    }

    if (simpleTag.includes('TextView')) {
      return (
        <div
          key={node.id}
          style={{
            ...inlineBox,
            fontWeight: node.resolvedProps.textStyle?.includes('bold') ? 700 : undefined,
          }}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`px-1 py-0.5 text-xs text-ink-primary cursor-pointer ${ringStyle}`}
        >
          {node.resolvedProps.text ?? node.resolvedProps.hint ?? 'TextView'}
        </div>
      );
    }

    if (simpleTag.includes('Image')) {
      return (
        <div
          key={node.id}
          style={inlineBox}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`h-14 rounded-lg bg-surface-container flex items-center justify-center gap-2 text-[10px] font-mono-code text-ink-secondary cursor-pointer ${ringStyle}`}
        >
          {renderDrawablePreviewBadge(node)}
          <span className="truncate px-2">{node.resolvedProps.src ? `Image: ${node.resolvedProps.src}` : 'ImageView'}</span>
        </div>
      );
    }

    if (simpleTag === 'Divider' || simpleTag === 'View') {
      return (
        <div
          key={node.id}
          style={inlineBox}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedNodeId(node.id);
          }}
          className={`h-px w-full bg-outline-variant my-1 cursor-pointer ${isSelected ? 'ring-2 ring-primary' : ''}`}
        />
      );
    }

    const isScroll = simpleTag.includes('ScrollView') || simpleTag === 'RecyclerView' || simpleTag === 'ListView';
    return (
      <div
        key={node.id}
        style={inlineBox}
        onClick={(e) => {
          e.stopPropagation();
          setSelectedNodeId(node.id);
        }}
        className={`p-2 rounded-lg flex ${isRow ? 'flex-row items-center' : 'flex-col'} gap-1.5 cursor-pointer ${
          isScroll ? 'max-h-56 overflow-y-auto' : ''
        } ${ringStyle}`}
      >
        {node.children.length === 0 ? (
          <span className="text-[10px] font-mono-code text-ink-secondary">
            {simpleTag === 'RecyclerView'
              ? `${node.displayLabel} (no static items decoded)`
              : node.displayLabel}
          </span>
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
          <div className="flex items-center gap-1 sm:gap-1.5">
            <button
              type="button"
              onClick={() => navigate({ name: 'actual_preview', projectId })}
              className="h-9 px-2 sm:px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1.5 hover:bg-surface-container"
              title="Open Actual Android Execution"
              aria-label="Open Actual Android Execution"
            >
              <Smartphone className="h-3.5 w-3.5 text-info" />
              <span className="hidden md:inline">Run on Android</span>
            </button>
            <button
              type="button"
              onClick={() => setRefreshTick((t) => t + 1)}
              className="h-9 px-2 sm:px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1.5 hover:bg-surface-container"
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
                className="h-9 px-2 sm:px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1.5 hover:bg-surface-container disabled:opacity-60"
              >
                <Download className="h-3.5 w-3.5 text-primary" />
                <span className="hidden sm:inline">{exporting ? 'Exporting…' : 'Export'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowModeInfo(true)}
              aria-label="Compare preview modes"
              className="h-9 px-2 sm:px-2.5 rounded-lg bg-surface-container text-xs text-ink-primary flex items-center gap-1.5"
            >
              <Info className="h-4 w-4 text-primary" />
            </button>
          </div>
        }
      />

      <div className="w-full max-w-[1360px] mx-auto px-4 py-3 flex flex-col gap-3 pb-10">
        {/* Persistent Mode Boundary Bar */}
        <div className="rounded-xl border border-info/45 bg-info-container px-3.5 py-2 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap text-xs font-mono-code text-info">
            <Layers className="h-4 w-4 shrink-0" />
            <span className="font-bold">{modeBoundary.badge}</span>
            <span className="text-[11px] opacity-85 hidden sm:inline">— target APK code is never executed.</span>
            {syncedOverlay.isFromWorkingCopy && (
              <StatusChip label={`Working Copy Rev #${syncedOverlay.appliedWorkingRevision}`} tone="caution" />
            )}
            {compiled?.cacheHit && (
              <StatusChip label="CACHE HIT" tone="info" />
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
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
          <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr_320px] gap-3">
            {/* Screen Navigator */}
            <div className={`${mobileScreensOpen ? 'flex' : 'hidden'} lg:flex rounded-xl border border-outline-variant bg-surface-low p-2.5 flex-col gap-2 max-h-[680px]`}>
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
                    </div>
                    <span className="text-[10px] font-mono-code opacity-75 truncate">{s.subtitle}</span>
                    <span className="text-[10px] opacity-70 truncate">
                      {s.confidenceLevel ?? s.confidence} • {s.evidenceSource.replace(/_/g, ' ')}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Canvas & Source Tabs */}
            <div className="rounded-xl border border-outline-variant bg-surface-low flex flex-col overflow-hidden min-h-[520px]">
              <div className="px-3 py-2 border-b border-outline-variant flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 flex-wrap">
                  <FilterChip selected={canvasTab === 'PREVIEW'} onClick={() => setCanvasTab('PREVIEW')} label="Preview" />
                  <FilterChip selected={canvasTab === 'RAW_XML'} onClick={() => setCanvasTab('RAW_XML')} label="Raw XML" />
                  <FilterChip selected={canvasTab === 'RESOURCES'} onClick={() => setCanvasTab('RESOURCES')} label={`Res (${resolvedResourcesUsed.length})`} />
                  <FilterChip selected={canvasTab === 'UNSUPPORTED'} onClick={() => setCanvasTab('UNSUPPORTED')} label={`Unsup. (${unsupportedNodes.length})`} />
                </div>
                {canvasTab === 'PREVIEW' && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Zoom out"
                      onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(2))))}
                      className="h-7 w-7 rounded-lg flex items-center justify-center hover:bg-surface-container"
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <span className="text-[11px] font-mono-code w-9 text-center">{Math.round(zoom * 100)}%</span>
                    <button
                      type="button"
                      aria-label="Zoom in"
                      onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(2))))}
                      className="h-7 w-7 rounded-lg flex items-center justify-center hover:bg-surface-container"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                    <FilterChip selected={showBounds} onClick={() => setShowBounds((v) => !v)} label="Bounds" />
                  </div>
                )}
              </div>

              {canvasTab === 'RAW_XML' ? (
                compiled?.rawXml && compiled.rawXml.trim() ? (
                  <pre className="flex-1 overflow-auto p-3 font-mono-code text-[11px] leading-5 bg-canvas text-ink-primary whitespace-pre">
                    {compiled.rawXml}
                  </pre>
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
                      <div key={i} className="rounded-lg border border-outline-variant bg-surface-low px-2.5 py-2 text-[11px] font-mono-code flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-primary truncate">{r.node}.{r.prop}</div>
                          <div className="text-[10px] text-ink-secondary truncate">{r.source}</div>
                        </div>
                        <span className="text-ink-primary truncate max-w-[45%]">{r.value}</span>
                      </div>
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
                    unsupportedNodes.map((u) => (
                      <div key={u.id} className="rounded-lg border border-caution/35 bg-surface-low p-2.5 text-xs">
                        <div className="font-mono-code font-semibold text-caution">{u.displayLabel}</div>
                        <div className="text-[11px] text-ink-secondary mt-0.5">{u.unsupportedReason}</div>
                      </div>
                    ))
                  )}
                </div>
              ) : (
                <div className="flex-1 overflow-auto p-4 flex justify-center items-start bg-canvas">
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
                                setContentView / inflate:{' '}
                                <span className="text-ink-primary">{zeroNodeAnalysis.trace.hasSetContentViewCall ? 'Detected' : 'Not detected'}</span>
                              </div>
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

            {/* Inspector / Simulated Event Log / Diagnostics */}
            <div className={`${mobileInspectorOpen ? 'flex' : 'hidden'} lg:flex rounded-xl border border-outline-variant bg-surface-low p-3 flex-col gap-3 max-h-[680px] overflow-y-auto`}>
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
                    compiled.diagnostics.slice(0, 20).map((d, i) => (
                      <div key={i} className="text-[11px] rounded-lg bg-surface-container p-2.5 text-ink-secondary flex flex-col gap-1">
                        <div>
                          <span className="font-mono-code text-ink-primary font-semibold">{d.code}: </span>
                          {d.message}
                        </div>
                        {d.recovery && <div className="text-[10px] text-info">{d.recovery}</div>}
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
                className="px-4 py-2 rounded-lg text-sm font-semibold text-primary hover:bg-surface-container"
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

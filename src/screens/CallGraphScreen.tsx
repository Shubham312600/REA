import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertTriangle,
  Clock,
  Code2,
  Download,
  Filter,
  GitBranch,
  ImageDown,
  Layers,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  CallGraphEdge,
  CallGraphFilterState,
  CallGraphLayoutResult,
  CallGraphModel,
  CallGraphNode,
  DecompilerProjectData,
  GraphEvidenceType,
  RuntimeEvent,
} from '../core/models';
import { downloadTextFile, formatTimeMs } from '../core/format';
import { localStore } from '../core/storage';
import {
  buildGraphExportEnvelope,
  buildMergedComparisonGraph,
  buildRuntimeCallGraph,
  buildStaticCallGraph,
  buildTimelineExportEnvelope,
  computeDeterministicLayout,
  extractBoundedNeighborhood,
  filterTimelineEvents,
  renderGraphSvgSnapshot,
} from '../engines/callGraphEngine';
import { useAppState } from '../state/AppStateContext';
import { CallGraphCanvas, evidenceStyle } from '../components/CallGraphCanvas';
import { RuntimeTimelineView } from '../components/RuntimeTimelineView';
import {
  EmptyState,
  FilterChip,
  LoadingIndicator,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

type ActiveLayerTab = 'STATIC' | 'RUNTIME' | 'TIMELINE' | 'COMPARE';

const DEFAULT_FILTERS: CallGraphFilterState = {
  search: '',
  packageFilter: '',
  dexFilter: '',
  evidenceFilter: 'ALL',
  categoryFilter: 'ALL',
  threadFilter: '',
  sessionFilter: '',
  symbolFilter: '',
  timeRangeStartMs: null,
  timeRangeEndMs: null,
};

const LEGEND_ITEMS: { evidence: GraphEvidenceType; label: string; styleClass: string }[] = [
  { evidence: 'STATICALLY_INFERRED', label: 'Static (possible)', styleClass: 'border-dashed border-primary text-primary' },
  { evidence: 'RUNTIME_OBSERVED', label: 'Runtime (observed)', styleClass: 'border-solid border-ready text-ready' },
  { evidence: 'EXTERNAL', label: 'External', styleClass: 'border-dotted border-info text-info' },
  { evidence: 'UNRESOLVED', label: 'Unresolved', styleClass: 'border-dotted border-caution text-caution' },
  { evidence: 'SAMPLED_INCOMPLETE', label: 'Sampled / Incomplete', styleClass: 'border-dashed border-caution text-caution' },
  { evidence: 'AGGREGATED', label: 'Aggregated', styleClass: 'border-solid border-tertiary text-info' },
];

export function CallGraphScreen({
  projectId,
  initialLayer = 'STATIC',
  initialSymbolId,
}: {
  projectId: string;
  initialLayer?: ActiveLayerTab;
  initialSymbolId?: string;
}) {
  const { projects, goBack, navigate, showSnackbar } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [loading, setLoading] = useState(true);
  const [decompilerData, setDecompilerData] = useState<DecompilerProjectData | null>(null);
  const [runtimeEvents, setRuntimeEvents] = useState<RuntimeEvent[]>([]);
  const [activeTab, setActiveTab] = useState<ActiveLayerTab>(initialLayer);
  const [filters, setFilters] = useState<CallGraphFilterState>(DEFAULT_FILTERS);
  const [includeExternal, setIncludeExternal] = useState(true);
  const [neighborhoodHops, setNeighborhoodHops] = useState(1);
  const [maxVisibleNodes, setMaxVisibleNodes] = useState(50);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(initialSymbolId ?? null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialSymbolId ?? null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [layoutResult, setLayoutResult] = useState<CallGraphLayoutResult>({
    positions: {},
    width: 800,
    height: 500,
    usedFallback: false,
  });
  const [layoutCounter, setLayoutCounter] = useState(0);

  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      localStore.getDecompilerData(projectId),
      localStore.getRuntimeEvents(projectId),
    ])
      .then(([dec, rt]) => {
        setDecompilerData(dec ?? null);
        setRuntimeEvents(rt ?? []);
      })
      .finally(() => setLoading(false));
  }, [projectId]);

  const staticGraph = useMemo<CallGraphModel | null>(() => {
    if (!project || !decompilerData) return null;
    return buildStaticCallGraph(project, decompilerData, {
      includeExternalNodes: includeExternal,
      maxNodes: 2000,
    });
  }, [project, decompilerData, includeExternal]);

  const runtimeResult = useMemo(() => {
    if (!project) return null;
    return buildRuntimeCallGraph(
      project,
      runtimeEvents,
      filters.sessionFilter || null,
    );
  }, [project, runtimeEvents, filters.sessionFilter]);

  const activeGraph = useMemo<CallGraphModel | null>(() => {
    if (activeTab === 'STATIC') return staticGraph;
    if (activeTab === 'RUNTIME') return runtimeResult?.ok ? runtimeResult.graph : null;
    if (activeTab === 'COMPARE') {
      if (staticGraph && runtimeResult?.ok) {
        return buildMergedComparisonGraph(staticGraph, runtimeResult.graph);
      }
      return staticGraph ?? (runtimeResult?.ok ? runtimeResult.graph : null);
    }
    return null;
  }, [activeTab, staticGraph, runtimeResult]);

  // Available facets for filtering
  const dexOptions = useMemo(
    () =>
      staticGraph
        ? Array.from(new Set(staticGraph.nodes.map((n) => n.dexOrigin).filter(Boolean) as string[])).sort()
        : [],
    [staticGraph],
  );
  const packageOptions = useMemo(
    () =>
      activeGraph
        ? Array.from(new Set(activeGraph.nodes.map((n) => n.packageName))).sort().slice(0, 60)
        : [],
    [activeGraph],
  );

  const filteredGraph = useMemo<{
    nodes: CallGraphNode[];
    edges: CallGraphEdge[];
    hiddenNodeCount: number;
  }>(() => {
    if (!activeGraph) return { nodes: [], edges: [], hiddenNodeCount: 0 };
    const q = filters.search.trim().toLowerCase();

    const filteredNodes = activeGraph.nodes.filter((n) => {
      if (filters.dexFilter && n.dexOrigin !== filters.dexFilter) return false;
      if (filters.packageFilter && n.packageName !== filters.packageFilter) return false;
      if (filters.evidenceFilter !== 'ALL' && n.evidence !== filters.evidenceFilter) return false;
      if (q && !n.displayName.toLowerCase().includes(q) && !n.descriptor.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    const allowedIds = new Set(filteredNodes.map((n) => n.id));
    const filteredEdges = activeGraph.edges.filter(
      (e) => allowedIds.has(e.sourceId) && allowedIds.has(e.targetId),
    );

    const seeds = new Set<string>();
    if (focusNodeId && allowedIds.has(focusNodeId)) seeds.add(focusNodeId);

    return extractBoundedNeighborhood(
      { ...activeGraph, nodes: filteredNodes, edges: filteredEdges },
      seeds,
      neighborhoodHops,
      maxVisibleNodes,
    );
  }, [activeGraph, filters, focusNodeId, neighborhoodHops, maxVisibleNodes]);

  // Run layout off main thread using Web Worker (with deterministic fallback)
  useEffect(() => {
    if (activeTab === 'TIMELINE' || filteredGraph.nodes.length === 0) {
      setLayoutResult({ positions: {}, width: 800, height: 500, usedFallback: false });
      return;
    }

    const requestId = ++reqIdRef.current;
    try {
      if (!workerRef.current && typeof Worker !== 'undefined') {
        workerRef.current = new Worker(
          new URL('../engines/callGraphLayoutWorker.ts', import.meta.url),
          { type: 'module' },
        );
      }
      if (workerRef.current) {
        const w = workerRef.current;
        w.onmessage = (
          event: MessageEvent<{ requestId?: number; layout?: CallGraphLayoutResult; error?: string }>,
        ) => {
          if (event.data?.requestId !== reqIdRef.current) return;
          if (event.data.layout) {
            setLayoutResult(event.data.layout);
          } else {
            setLayoutResult(computeDeterministicLayout(filteredGraph.nodes, filteredGraph.edges));
          }
        };
        w.onerror = () => {
          w.terminate();
          if (workerRef.current === w) workerRef.current = null;
          setLayoutResult(computeDeterministicLayout(filteredGraph.nodes, filteredGraph.edges));
        };
        w.postMessage({ requestId, nodes: filteredGraph.nodes, edges: filteredGraph.edges });
        return;
      }
    } catch {
      // Fallback below
    }
    setLayoutResult(computeDeterministicLayout(filteredGraph.nodes, filteredGraph.edges));
  }, [activeTab, filteredGraph.nodes, filteredGraph.edges, layoutCounter]);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  const filteredTimelineEvents = useMemo(
    () => (runtimeResult?.ok ? filterTimelineEvents(runtimeResult.orderedEvents, filters) : []),
    [runtimeResult, filters],
  );

  const selectedNode = useMemo(
    () => activeGraph?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [activeGraph, selectedNodeId],
  );

  const selectedEdge = useMemo(
    () => activeGraph?.edges.find((e) => e.id === selectedEdgeId) ?? null,
    [activeGraph, selectedEdgeId],
  );

  const updateFilters = (patch: Partial<CallGraphFilterState>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  };

  const handleExportGraphJson = () => {
    if (!activeGraph) return;
    const envelope = buildGraphExportEnvelope(
      { ...activeGraph, nodes: filteredGraph.nodes, edges: filteredGraph.edges },
      filters,
    );
    const slug = (project?.packageNameHint ?? projectId).replace(/[^a-zA-Z0-9._-]/g, '_');
    downloadTextFile(
      `call_graph_${activeGraph.provenance.layer.toLowerCase()}_${slug}.json`,
      JSON.stringify(envelope, null, 2),
      'application/json;charset=utf-8',
    );
    showSnackbar('Exported call graph JSON with provenance metadata.');
  };

  const handleExportSvg = () => {
    if (!activeGraph || filteredGraph.nodes.length === 0) return;
    const svg = renderGraphSvgSnapshot(activeGraph, filteredGraph.nodes, filteredGraph.edges, layoutResult);
    const slug = (project?.packageNameHint ?? projectId).replace(/[^a-zA-Z0-9._-]/g, '_');
    downloadTextFile(
      `call_graph_${activeGraph.provenance.layer.toLowerCase()}_${slug}.svg`,
      svg,
      'image/svg+xml;charset=utf-8',
    );
    showSnackbar('Exported call graph SVG snapshot.');
  };

  const handleExportTimeline = () => {
    if (!project) return;
    const limits = runtimeResult?.ok ? runtimeResult.graph.provenance.limitations : ['No runtime events collected.'];
    const envelope = buildTimelineExportEnvelope(project, filteredTimelineEvents, filters, limits);
    const slug = (project.packageNameHint ?? projectId).replace(/[^a-zA-Z0-9._-]/g, '_');
    downloadTextFile(
      `runtime_timeline_${slug}.json`,
      JSON.stringify(envelope, null, 2),
      'application/json;charset=utf-8',
    );
    showSnackbar(`Exported ${filteredTimelineEvents.length} timeline events with provenance.`);
  };

  if (loading) {
    return (
      <div className="min-h-full bg-canvas flex flex-col">
        <SubScreenTopBar title="Call Graph & Timeline" onBack={goBack} />
        <div className="flex-1 flex items-center justify-center">
          <LoadingIndicator caption="Loading DEX call graph and runtime traces…" />
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="min-h-full bg-canvas flex flex-col">
        <SubScreenTopBar title="Call Graph & Timeline" onBack={goBack} />
        <div className="p-4">
          <EmptyState
            icon={<GitBranch className="h-7 w-7" />}
            title="Project not found"
            body="Return to Projects and select an imported APK."
          />
        </div>
      </div>
    );
  }

  const renderDetailsContent = () => {
    if (selectedNode) {
      return (
        <div className="flex flex-col gap-2.5 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-mono-code font-semibold text-ink-primary break-all">
                {selectedNode.displayName}
              </div>
              <div className="text-[10px] font-mono-code text-ink-secondary break-all mt-0.5">
                {selectedNode.descriptor}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedNodeId(null)}
              aria-label="Clear node selection"
              className="p-1 rounded-lg text-ink-secondary hover:text-ink-primary shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <StatusChip
              label={evidenceStyle(selectedNode.evidence).badgeText}
              tone={
                selectedNode.evidence === 'RUNTIME_OBSERVED'
                  ? 'ready'
                  : selectedNode.evidence === 'EXTERNAL'
                    ? 'info'
                    : selectedNode.evidence === 'UNRESOLVED' || selectedNode.evidence === 'SAMPLED_INCOMPLETE'
                      ? 'caution'
                      : 'primary'
              }
            />
            {selectedNode.dexOrigin && <StatusChip label={selectedNode.dexOrigin} tone="secondary" />}
            {selectedNode.isNative && <StatusChip label="JNI Native" tone="caution" />}
            {selectedNode.isReflectionOrDynamic && <StatusChip label="Reflection/Dynamic" tone="caution" />}
          </div>

          <dl className="grid grid-cols-2 gap-2 rounded-lg bg-surface-container p-2.5 font-mono-code text-[11px]">
            <div>
              <dt className="text-ink-secondary text-[10px]">IN / OUT DEGREE</dt>
              <dd className="text-ink-primary">
                {selectedNode.inDegree} in / {selectedNode.outDegree} out
              </dd>
            </div>
            <div>
              <dt className="text-ink-secondary text-[10px]">PACKAGE</dt>
              <dd className="text-ink-primary truncate">{selectedNode.packageName}</dd>
            </div>
            {selectedNode.observedCallCount !== undefined && (
              <div>
                <dt className="text-ink-secondary text-[10px]">OBSERVED CALLS</dt>
                <dd className="text-ready">{selectedNode.observedCallCount}</dd>
              </div>
            )}
            {selectedNode.totalDurationMicros ? (
              <div>
                <dt className="text-ink-secondary text-[10px]">TOTAL DURATION</dt>
                <dd className="text-ink-primary">{selectedNode.totalDurationMicros} µs</dd>
              </div>
            ) : null}
          </dl>

          {selectedNode.warnings.length > 0 && (
            <div className="rounded-lg border border-caution/40 bg-caution-container/30 p-2 text-[11px] text-caution flex flex-col gap-1">
              {selectedNode.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-1.5 pt-1">
            {selectedNode.classId && (
              <button
                type="button"
                onClick={() =>
                  navigate({
                    name: 'explorer',
                    projectId,
                    documentId: `class:${selectedNode.classId}`,
                    methodId: selectedNode.methodId,
                  })
                }
                className="rea-btn rea-btn-primary w-full h-9 rounded-lg bg-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Code2 className="h-3.5 w-3.5" /> Open in Code Explorer
              </button>
            )}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setFocusNodeId(selectedNode.id);
                  setNeighborhoodHops((h) => Math.min(3, h + 1));
                }}
                className="rea-press h-8 rounded-lg border border-outline-variant bg-surface text-[11px] font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
              >
                Expand Neighborhood
              </button>
              <button
                type="button"
                onClick={() => {
                  const shortName = selectedNode.shortLabel.split('(')[0];
                  updateFilters({ symbolFilter: shortName });
                  setActiveTab('TIMELINE');
                }}
                className="rea-press h-8 rounded-lg border border-outline-variant bg-surface text-[11px] font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
              >
                Filter Timeline
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (selectedEdge) {
      return (
        <div className="flex flex-col gap-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-display text-sm font-semibold text-ink-primary">Edge Details</span>
            <button
              type="button"
              onClick={() => setSelectedEdgeId(null)}
              aria-label="Clear edge selection"
              className="p-1 rounded-lg text-ink-secondary hover:text-ink-primary"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <StatusChip label={evidenceStyle(selectedEdge.evidence).badgeText} tone={selectedEdge.evidence === 'RUNTIME_OBSERVED' ? 'ready' : 'primary'} />
            <StatusChip label={selectedEdge.invokeKind} tone="secondary" />
            <StatusChip label={`Confidence: ${selectedEdge.confidence}`} tone={selectedEdge.confidence === 'EXACT' || selectedEdge.confidence === 'OBSERVED' ? 'ready' : 'caution'} />
          </div>
          <dl className="flex flex-col gap-2 font-mono-code text-[11px] bg-surface-container rounded-lg p-2.5">
            <div>
              <dt className="text-ink-secondary text-[10px]">CALL SITE ID</dt>
              <dd className="text-ink-primary break-all">{selectedEdge.callSiteId}</dd>
            </div>
            <div>
              <dt className="text-ink-secondary text-[10px]">RESOLUTION</dt>
              <dd className="text-ink-primary">{selectedEdge.targetResolution}</dd>
            </div>
            <div>
              <dt className="text-ink-secondary text-[10px]">CALL COUNT</dt>
              <dd className="text-ink-primary">
                {selectedEdge.callCount}
                {selectedEdge.pcOffset !== undefined && selectedEdge.pcOffset !== null
                  ? ` • @${selectedEdge.pcOffset.toString(16).padStart(4, '0')}`
                  : ''}
              </dd>
            </div>
          </dl>
        </div>
      );
    }

    return (
      <div className="text-xs text-ink-secondary py-3 flex flex-col gap-2">
        <p>Select any node or edge to inspect evidence provenance, confidence, and jump to Code Explorer or Timeline.</p>
        {activeGraph && (
          <div className="rounded-lg bg-surface-container p-2.5 font-mono-code text-[10.5px] flex flex-col gap-1">
            <div>Layer: {activeGraph.provenance.layer}</div>
            <div>Artifact: v{activeGraph.provenance.extractionVersion ?? '—'}</div>
            {activeGraph.provenance.sessionId && <div>Session: {activeGraph.provenance.sessionId}</div>}
            <div>
              Showing {filteredGraph.nodes.length}/{activeGraph.totalRawNodeCount} nodes,{' '}
              {filteredGraph.edges.length} edges
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-full bg-canvas flex flex-col">
      <SubScreenTopBar
        title="Call Graph & Timeline"
        subtitle={project.packageNameHint ?? project.name}
        onBack={goBack}
        actions={
          activeTab !== 'TIMELINE' && activeGraph ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleExportSvg}
                aria-label="Export graph SVG snapshot"
                className="rea-press h-9 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1 cursor-pointer"
              >
                <ImageDown className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">SVG</span>
              </button>
              <button
                type="button"
                onClick={handleExportGraphJson}
                aria-label="Export graph JSON with provenance"
                className="rea-btn h-9 px-2.5 rounded-lg bg-primary-container text-on-primary-container border border-primary/20 text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">JSON</span>
              </button>
            </div>
          ) : null
        }
      />

      <div className="rea-enter flex-1 p-3.5 md:p-4 max-w-[1440px] w-full mx-auto flex flex-col gap-3">
        {/* Layer Switcher + Always-Visible Evidence Legend */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5" role="tablist" aria-label="Call graph evidence layer">
            <FilterChip
              selected={activeTab === 'STATIC'}
              onClick={() => setActiveTab('STATIC')}
              label={`Static Graph (${staticGraph?.totalRawNodeCount ?? 0})`}
            />
            <FilterChip
              selected={activeTab === 'RUNTIME'}
              onClick={() => setActiveTab('RUNTIME')}
              label={`Runtime (${runtimeResult?.ok ? runtimeResult.orderedEvents.length : 0})`}
            />
            <FilterChip
              selected={activeTab === 'TIMELINE'}
              onClick={() => setActiveTab('TIMELINE')}
              label="Timeline"
            />
            <FilterChip
              selected={activeTab === 'COMPARE'}
              onClick={() => setActiveTab('COMPARE')}
              label="Compare Layers"
            />
          </div>

          {/* Evidence Legend */}
          <div
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5 lg:flex-wrap lg:overflow-visible"
            aria-label="Evidence legend"
          >
            {LEGEND_ITEMS.map((item) => (
              <span
                key={item.evidence}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-mono-code whitespace-nowrap shrink-0 ${item.styleClass}`}
              >
                {item.label}
              </span>
            ))}
          </div>
        </div>

        {/* Incomplete / Correlation Honesty Banner */}
        {activeTab !== 'TIMELINE' && activeGraph && activeGraph.provenance.limitations.length > 0 && (
          <div className="rounded-xl border border-caution/35 bg-surface-container px-3.5 py-2.5 flex items-start gap-2 text-xs text-ink-secondary">
            <ShieldAlert className="h-4 w-4 text-caution shrink-0 mt-0.5" />
            <div className="flex flex-col gap-0.5">
              {activeGraph.provenance.limitations.slice(0, 3).map((lim, i) => (
                <div key={i}>{lim}</div>
              ))}
            </div>
          </div>
        )}

        {/* TIMELINE TAB */}
        {activeTab === 'TIMELINE' && (
          <RuntimeTimelineView
            events={filteredTimelineEvents}
            threads={runtimeResult?.ok ? runtimeResult.threads : []}
            sessions={runtimeResult?.ok ? runtimeResult.sessionIds : []}
            filters={filters}
            onUpdateFilters={updateFilters}
            onExportTimeline={handleExportTimeline}
          />
        )}

        {/* GRAPH TABS */}
        {activeTab !== 'TIMELINE' && (
          <>
            {activeTab === 'STATIC' && !staticGraph ? (
              <EmptyState
                icon={<GitBranch className="h-7 w-7" />}
                title="Decompilation required"
                body="Run extraction and decompilation for this project to generate the static DEX call graph."
                action={
                  <button
                    type="button"
                    onClick={() => navigate({ name: 'decompiler', projectId })}
                    className="rea-btn rea-btn-primary w-full h-11 rounded-xl bg-primary text-on-primary text-xs font-semibold cursor-pointer"
                  >
                    Open Decompiler
                  </button>
                }
              />
            ) : activeTab === 'RUNTIME' && (!runtimeResult || !runtimeResult.ok) ? (
              <EmptyState
                icon={<Activity className="h-7 w-7" />}
                title={runtimeResult?.code === 'MISMATCHED_PROJECT' || runtimeResult?.code === 'MISMATCHED_SESSION' ? 'Trace Provenance Mismatch' : 'No runtime events recorded'}
                body={
                  runtimeResult?.ok === false
                    ? runtimeResult.message
                    : 'Import a real logcat/JSONL trace or attach a verified companion session in Runtime Monitor to inspect observed runtime activity.'
                }
                action={
                  <button
                    type="button"
                    onClick={() => navigate({ name: 'runtime_monitor', projectId })}
                    className="rea-btn rea-btn-primary w-full h-11 rounded-xl bg-primary text-on-primary text-xs font-semibold cursor-pointer"
                  >
                    Open Runtime Monitor
                  </button>
                }
              />
            ) : (
              <>
                {/* Graph Filter Toolbar (collapsible on mobile for full-screen graph space) */}
                <div className="md:hidden flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setMobileFiltersOpen((v) => !v)}
                    className="rea-press h-9 px-3 rounded-lg border border-outline-variant bg-surface-low text-xs font-medium text-ink-primary flex items-center gap-1.5 cursor-pointer"
                  >
                    <Filter className="h-3.5 w-3.5 text-primary" />
                    {mobileFiltersOpen ? 'Hide Filters' : 'Filters & Search'}
                  </button>
                  <span className="text-[11px] font-mono-code text-ink-secondary tabular-nums">
                    {filteredGraph.nodes.length} nodes • {filteredGraph.edges.length} edges
                  </span>
                </div>
                <div
                  className={`${
                    mobileFiltersOpen ? 'flex rea-enter' : 'hidden'
                  } md:flex rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-2.5 flex-wrap items-center gap-2`}
                >
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={filters.search}
                      onChange={(e) => updateFilters({ search: e.target.value })}
                      placeholder="Search & focus symbol or descriptor…"
                      className="w-full h-9 rounded-lg border border-outline-variant bg-surface pl-8 pr-3 text-xs text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary"
                    />
                  </div>

                  {dexOptions.length > 0 && (
                    <select
                      aria-label="Filter by DEX file"
                      value={filters.dexFilter}
                      onChange={(e) => updateFilters({ dexFilter: e.target.value })}
                      className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs font-mono-code text-ink-primary"
                    >
                      <option value="">All DEX ({dexOptions.length})</option>
                      {dexOptions.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  )}

                  {packageOptions.length > 0 && (
                    <select
                      aria-label="Filter by package"
                      value={filters.packageFilter}
                      onChange={(e) => updateFilters({ packageFilter: e.target.value })}
                      className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs font-mono-code text-ink-primary max-w-[190px]"
                    >
                      <option value="">All packages</option>
                      {packageOptions.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  )}

                  <select
                    aria-label="Filter by evidence type"
                    value={filters.evidenceFilter}
                    onChange={(e) =>
                      updateFilters({ evidenceFilter: e.target.value as 'ALL' | GraphEvidenceType })
                    }
                    className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs font-mono-code text-ink-primary"
                  >
                    <option value="ALL">All evidence</option>
                    <option value="STATICALLY_INFERRED">Static only</option>
                    <option value="RUNTIME_OBSERVED">Runtime observed</option>
                    <option value="EXTERNAL">External only</option>
                    <option value="UNRESOLVED">Unresolved only</option>
                    <option value="SAMPLED_INCOMPLETE">Sampled/incomplete</option>
                  </select>

                  {activeTab !== 'RUNTIME' && (
                    <button
                      type="button"
                      onClick={() => setIncludeExternal((v) => !v)}
                      className={`rea-press h-9 px-2.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                        includeExternal
                          ? 'border-info/50 bg-info-container text-info'
                          : 'border-outline-variant bg-surface text-ink-secondary hover:text-ink-primary'
                      }`}
                    >
                      {includeExternal ? 'External: On' : 'External: Off'}
                    </button>
                  )}

                  {focusNodeId && (
                    <button
                      type="button"
                      onClick={() => {
                        setFocusNodeId(null);
                        setNeighborhoodHops(1);
                      }}
                      className="rea-press h-9 px-2.5 rounded-lg bg-primary-container text-on-primary-container text-xs font-medium flex items-center gap-1 cursor-pointer"
                    >
                      Reset Focus <X className="h-3 w-3" />
                    </button>
                  )}

                  {filteredGraph.hiddenNodeCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setMaxVisibleNodes((n) => Math.min(200, n + 40))}
                      className="rea-press h-9 px-2.5 rounded-lg border border-caution/45 bg-caution-container/30 text-[11px] font-mono-code text-caution cursor-pointer tabular-nums"
                    >
                      +{filteredGraph.hiddenNodeCount} hidden (load more)
                    </button>
                  )}
                </div>

                {/* Uncorrelated Runtime Sequence View (no invented edges!) */}
                {activeTab === 'RUNTIME' && runtimeResult?.ok && runtimeResult.mode === 'UNCORRELATED_SEQUENCE' ? (
                  <div className="rea-enter grid grid-cols-1 lg:grid-cols-3 gap-3 items-start">
                    <div className="rea-surface-card lg:col-span-2 rounded-2xl border border-outline-variant bg-surface-low overflow-hidden">
                      <div className="px-3.5 py-2.5 border-b border-outline-variant/60 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
                          <Layers className="h-4 w-4 text-ready" />
                          <span>Method Activity &amp; Sequence View (No Call Edges Invented)</span>
                        </div>
                        <StatusChip label="UNCORRELATED" tone="caution" />
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="border-b border-outline-variant/60 text-[10px] font-mono-code text-ink-secondary">
                              <th className="py-2 px-3">Component.Method</th>
                              <th className="py-2 px-3">Thread</th>
                              <th className="py-2 px-3">Count</th>
                              <th className="py-2 px-3">Total µs</th>
                              <th className="py-2 px-3">Last Seen</th>
                              <th className="py-2 px-3">Evidence</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-outline-variant/50">
                            {runtimeResult.activityRows.map((row) => (
                              <tr key={row.id} className="hover:bg-surface-container/60">
                                <td className="py-2 px-3 font-mono-code text-ink-primary">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      updateFilters({ symbolFilter: row.methodOrAction });
                                      setActiveTab('TIMELINE');
                                    }}
                                    className="text-left hover:text-primary hover:underline"
                                  >
                                    {row.symbolKey}()
                                  </button>
                                </td>
                                <td className="py-2 px-3 font-mono-code text-ink-secondary">{row.threadName}</td>
                                <td className="py-2 px-3 font-mono-code text-ink-primary">{row.eventCount}</td>
                                <td className="py-2 px-3 font-mono-code text-ink-secondary">{row.totalDurationMicros}</td>
                                <td className="py-2 px-3 font-mono-code text-ink-secondary">{formatTimeMs(row.lastWallClockMs)}</td>
                                <td className="py-2 px-3">
                                  <StatusChip
                                    label={row.evidence === 'SAMPLED_INCOMPLETE' ? 'SAMPLED' : 'OBSERVED'}
                                    tone={row.evidence === 'SAMPLED_INCOMPLETE' ? 'caution' : 'ready'}
                                  />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2 text-xs text-ink-secondary">
                      <div className="font-display text-sm font-semibold text-ink-primary flex items-center gap-1.5">
                        <AlertTriangle className="h-4 w-4 text-caution" /> Why no call graph?
                      </div>
                      <p>
                        The recorded runtime provider emitted chronological events without reliable{' '}
                        <code className="font-mono-code text-ink-primary">parentEventId</code> correlation. To stay
                        strictly truthful, APK Inspector Studio displays observed method activity instead of guessing
                        caller-callee edges.
                      </p>
                      <button
                        type="button"
                        onClick={() => setActiveTab('TIMELINE')}
                        className="rea-btn mt-1 h-9 rounded-lg bg-primary-container text-on-primary-container border border-primary/20 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Clock className="h-3.5 w-3.5" /> Open Chronological Timeline
                      </button>
                    </div>
                  </div>
                ) : (
                  /* Interactive Graph Canvas + Responsive Inspector (Side panel on lg+, bottom sheet on phone) */
                  <div className="grid grid-cols-1 lg:grid-cols-4 gap-3 items-start">
                    <div className="lg:col-span-3 h-[56vh] md:h-[62vh] min-h-[380px]">
                      <CallGraphCanvas
                        nodes={filteredGraph.nodes}
                        edges={filteredGraph.edges}
                        layout={layoutResult}
                        selectedNodeId={selectedNodeId}
                        selectedEdgeId={selectedEdgeId}
                        onSelectNode={setSelectedNodeId}
                        onSelectEdge={setSelectedEdgeId}
                        onResetLayout={() => {
                          setFocusNodeId(null);
                          setLayoutCounter((c) => c + 1);
                        }}
                      />
                    </div>

                    {/* Desktop Side Inspector */}
                    <aside className="rea-surface-card hidden lg:flex flex-col rounded-2xl border border-outline-variant bg-surface-low p-3.5 sticky top-20">
                      <div className="font-display text-sm font-semibold text-ink-primary border-b border-outline-variant/60 pb-2 mb-2.5">
                        Symbol &amp; Edge Inspector
                      </div>
                      {renderDetailsContent()}
                    </aside>
                  </div>
                )}

                {/* Mobile Compact Details Sheet (portaled so ancestor transforms cannot trap fixed positioning) */}
                {(selectedNode || selectedEdge) &&
                  (() => {
                    const sheet = (
                      <div className="rea-sheet-enter rea-surface-overlay lg:hidden fixed bottom-0 left-0 right-0 z-50 rounded-t-3xl border-t border-outline-variant bg-surface p-4 max-h-[55vh] overflow-y-auto overscroll-contain">
                        {renderDetailsContent()}
                      </div>
                    );
                    return typeof document !== 'undefined' ? createPortal(sheet, document.body) : sheet;
                  })()}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

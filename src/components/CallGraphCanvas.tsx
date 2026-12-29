import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, Minus, Plus, RotateCcw } from 'lucide-react';
import type {
  CallGraphEdge,
  CallGraphLayoutResult,
  CallGraphNode,
  GraphEvidenceType,
} from '../core/models';

const NODE_W = 216;
const NODE_H = 58;

export function evidenceStyle(evidence: GraphEvidenceType): {
  stroke: string;
  dash?: string;
  badgeText: string;
  shortTag: string;
} {
  switch (evidence) {
    case 'RUNTIME_OBSERVED':
      return { stroke: '#34D399', badgeText: 'Runtime Observed', shortTag: 'OBSERVED' };
    case 'STATICALLY_INFERRED':
      return { stroke: '#9D7BFF', dash: '6 4', badgeText: 'Statically Inferred', shortTag: 'STATIC' };
    case 'EXTERNAL':
      return { stroke: '#60A5FA', dash: '2 4', badgeText: 'External Library', shortTag: 'EXTERNAL' };
    case 'UNRESOLVED':
      return { stroke: '#FBBF24', dash: '3 3', badgeText: 'Unresolved Target', shortTag: 'UNRESOLVED' };
    case 'SAMPLED_INCOMPLETE':
      return { stroke: '#F59E0B', dash: '8 3 2 3', badgeText: 'Sampled / Incomplete', shortTag: 'SAMPLED' };
    case 'AGGREGATED':
      return { stroke: '#67E8F9', badgeText: 'Aggregated', shortTag: 'GROUP' };
  }
}

export function CallGraphCanvas({
  nodes,
  edges,
  layout,
  selectedNodeId,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
  onResetLayout,
}: {
  nodes: CallGraphNode[];
  edges: CallGraphEdge[];
  layout: CallGraphLayoutResult;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onSelectEdge: (edgeId: string | null) => void;
  onResetLayout: () => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [transform, setTransform] = useState({ x: 24, y: 24, scale: 1 });
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number } | null>(null);

  const fitToScreen = useCallback(() => {
    const el = containerRef.current;
    if (!el || nodes.length === 0) {
      setTransform({ x: 16, y: 16, scale: 1 });
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      const p = layout.positions[n.id];
      if (!p) continue;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x + NODE_W > maxX) maxX = p.x + NODE_W;
      if (p.y + NODE_H > maxY) maxY = p.y + NODE_H;
    }
    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
      maxX = layout.width;
      maxY = layout.height;
    }
    const cw = Math.max(200, el.clientWidth);
    const ch = Math.max(200, el.clientHeight);
    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    const pad = cw < 500 ? 20 : 40;
    const scale = Math.max(0.28, Math.min(1.25, Math.min((cw - pad * 2) / bw, (ch - pad * 2 - 44) / bh)));
    const centerX = minX + bw / 2;
    const centerY = minY + bh / 2;
    setTransform({
      x: Math.round(cw / 2 - centerX * scale),
      y: Math.round((ch - 20) / 2 - centerY * scale),
      scale: Number(scale.toFixed(3)),
    });
  }, [layout.positions, layout.width, layout.height, nodes]);

  useEffect(() => {
    fitToScreen();
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => fitToScreen());
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitToScreen]);

  // Focus selected node gently when selection changes via search
  const zoomBy = (factor: number) => {
    setTransform((prev) => ({
      ...prev,
      scale: Number(Math.max(0.25, Math.min(2.5, prev.scale * factor)).toFixed(3)),
    }));
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('[data-graph-interactive="true"]')) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: transform.x,
      origY: transform.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current?.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    setTransform((prev) => ({
      ...prev,
      x: dragRef.current!.origX + dx,
      y: dragRef.current!.origY + dy,
    }));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const delta = e.deltaY < 0 ? 1.12 : 0.89;
    setTransform((prev) => {
      const nextScale = Math.max(0.25, Math.min(2.5, prev.scale * delta));
      const ratio = nextScale / prev.scale;
      return {
        scale: Number(nextScale.toFixed(3)),
        x: mx - (mx - prev.x) * ratio,
        y: my - (my - prev.y) * ratio,
      };
    });
  };

  const incidentNodeIds = new Set<string>();
  if (selectedNodeId) {
    incidentNodeIds.add(selectedNodeId);
    for (const e of edges) {
      if (e.sourceId === selectedNodeId) incidentNodeIds.add(e.targetId);
      if (e.targetId === selectedNodeId) incidentNodeIds.add(e.sourceId);
    }
  }

  return (
    <div
      ref={containerRef}
      data-testid="call-graph-canvas"
      className="rea-surface-card relative w-full h-full min-h-[380px] rounded-2xl border border-outline-variant bg-canvas overflow-hidden select-none"
    >
      <svg
        className="w-full h-full touch-none cursor-grab active:cursor-grabbing block"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onClick={(e) => {
          if (!(e.target as Element).closest('[data-graph-interactive="true"]')) {
            onSelectNode(null);
            onSelectEdge(null);
          }
        }}
      >
        <defs>
          <pattern id="cg-grid" width="28" height="28" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="currentColor" className="text-outline-variant/45" />
          </pattern>
          <marker id="arrow-static" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#9D7BFF" />
          </marker>
          <marker id="arrow-runtime" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#34D399" />
          </marker>
          <marker id="arrow-external" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#60A5FA" />
          </marker>
          <marker id="arrow-unresolved" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#FBBF24" />
          </marker>
        </defs>
        <rect width="100%" height="100%" fill="url(#cg-grid)" />

        <g transform={`translate(${transform.x}, ${transform.y}) scale(${transform.scale})`}>
          {/* Edges */}
          {edges.map((e) => {
            const p1 = layout.positions[e.sourceId];
            const p2 = layout.positions[e.targetId];
            if (!p1 || !p2) return null;
            const st = evidenceStyle(e.evidence);
            const isSelf = e.sourceId === e.targetId;
            const x1 = p1.x + NODE_W / 2;
            const y1 = p1.y + NODE_H;
            const x2 = p2.x + NODE_W / 2;
            const y2 = p2.y;
            const path = isSelf
              ? `M ${p1.x + NODE_W} ${p1.y + NODE_H / 2 - 8} C ${p1.x + NODE_W + 46} ${p1.y - 12}, ${p1.x + NODE_W + 46} ${p1.y + NODE_H + 12}, ${p1.x + NODE_W} ${p1.y + NODE_H / 2 + 8}`
              : `M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2}, ${x2} ${(y1 + y2) / 2}, ${x2} ${y2}`;

            const isSelected = selectedEdgeId === e.id;
            const isIncident =
              selectedNodeId !== null && (e.sourceId === selectedNodeId || e.targetId === selectedNodeId);
            const dimmed =
              (selectedNodeId !== null && !isIncident) || (selectedEdgeId !== null && !isSelected);
            const markerId =
              e.evidence === 'RUNTIME_OBSERVED'
                ? 'url(#arrow-runtime)'
                : e.evidence === 'EXTERNAL'
                  ? 'url(#arrow-external)'
                  : e.evidence === 'UNRESOLVED' || e.evidence === 'SAMPLED_INCOMPLETE'
                    ? 'url(#arrow-unresolved)'
                    : 'url(#arrow-static)';

            return (
              <g
                key={e.id}
                data-graph-interactive="true"
                className="cursor-pointer"
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSelectNode(null);
                  onSelectEdge(e.id);
                }}
              >
                <path d={path} fill="none" stroke="transparent" strokeWidth={12} />
                <path
                  d={path}
                  fill="none"
                  stroke={st.stroke}
                  strokeWidth={isSelected || isIncident ? 2.6 : 1.6}
                  strokeDasharray={st.dash}
                  opacity={dimmed ? 0.18 : 0.9}
                  className="transition-opacity duration-150"
                  markerEnd={markerId}
                />
              </g>
            );
          })}

          {/* Nodes */}
          {nodes.map((n) => {
            const p = layout.positions[n.id];
            if (!p) return null;
            const st = evidenceStyle(n.evidence);
            const isSelected = selectedNodeId === n.id;
            const dimmed = selectedNodeId !== null && !incidentNodeIds.has(n.id);

            return (
              <g
                key={n.id}
                data-graph-interactive="true"
                transform={`translate(${p.x}, ${p.y})`}
                className="cursor-pointer transition-opacity duration-150"
                opacity={dimmed ? 0.3 : 1}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSelectEdge(null);
                  onSelectNode(n.id);
                }}
              >
                <rect
                  width={NODE_W}
                  height={NODE_H}
                  rx={10}
                  fill={isSelected ? 'var(--color-primary-container)' : 'var(--color-surface-low)'}
                  stroke={isSelected ? 'var(--color-primary)' : st.stroke}
                  strokeWidth={isSelected ? 2.4 : 1.4}
                  strokeDasharray={n.evidence === 'STATICALLY_INFERRED' ? '5 3' : n.evidence === 'UNRESOLVED' ? '3 3' : undefined}
                />
                <circle cx={14} cy={19} r={4} fill={n.evidence === 'RUNTIME_OBSERVED' ? st.stroke : 'none'} stroke={st.stroke} strokeWidth={1.6} />
                <text
                  x={24}
                  y={23}
                  fill="var(--color-ink-primary)"
                  className="font-mono-code text-[11px] font-semibold"
                >
                  {n.shortLabel.length > 24 ? `${n.shortLabel.slice(0, 23)}…` : n.shortLabel}
                </text>
                <text
                  x={12}
                  y={43}
                  fill={st.stroke}
                  className="font-mono-code text-[9.5px] font-medium"
                >
                  {st.shortTag}
                  {n.dexOrigin ? ` • ${n.dexOrigin}` : ''}
                  {n.observedCallCount ? ` • ×${n.observedCallCount}` : ''}
                </text>
                {n.isNative && (
                  <text x={NODE_W - 10} y={43} textAnchor="end" fill="#FBBF24" className="font-mono-code text-[9px] font-semibold">
                    JNI
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      {/* Canvas Floating Controls */}
      <div className="rea-surface-overlay absolute bottom-3 right-3 flex items-center gap-1 rounded-xl border border-outline-variant bg-surface/95 backdrop-blur p-1">
        <button
          type="button"
          onClick={() => zoomBy(0.85)}
          aria-label="Zoom out graph"
          className="rea-press h-8 w-8 rounded-lg flex items-center justify-center text-ink-primary hover:bg-surface-container cursor-pointer"
        >
          <Minus className="h-4 w-4" />
        </button>
        <span className="text-[11px] font-mono-code text-ink-secondary px-1.5 min-w-[44px] text-center tabular-nums">
          {Math.round(transform.scale * 100)}%
        </span>
        <button
          type="button"
          onClick={() => zoomBy(1.18)}
          aria-label="Zoom in graph"
          className="rea-press h-8 w-8 rounded-lg flex items-center justify-center text-ink-primary hover:bg-surface-container cursor-pointer"
        >
          <Plus className="h-4 w-4" />
        </button>
        <div className="w-px h-5 bg-outline-variant mx-0.5" />
        <button
          type="button"
          onClick={fitToScreen}
          aria-label="Fit graph to screen"
          className="rea-press h-8 w-8 rounded-lg flex items-center justify-center text-ink-primary hover:bg-surface-container cursor-pointer"
        >
          <Maximize2 className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => {
            onResetLayout();
            fitToScreen();
          }}
          aria-label="Reset graph layout"
          className="rea-press h-8 w-8 rounded-lg flex items-center justify-center text-ink-primary hover:bg-surface-container cursor-pointer"
        >
          <RotateCcw className="h-4 w-4" />
        </button>
      </div>

      {/* Layout notice */}
      {layout.usedFallback && (
        <div className="rea-enter rea-surface-card absolute top-2.5 left-2.5 rounded-lg border border-caution/40 bg-surface/90 backdrop-blur px-2.5 py-1 text-[10px] font-mono-code text-caution">
          Deterministic cycle-safe fallback layout active
        </div>
      )}
    </div>
  );
}

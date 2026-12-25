import type {
  CompiledLayoutResult,
  DecodedResourceEntry,
  DecompilerProjectData,
  DevicePreviewProfile,
  DiscoveredPreviewScreen,
  LayoutDiagnostic,
  PreviewIrNode,
  WorkingCopyRevision,
} from '../../core/models';
import { parseXmlDocumentSafe } from './xmlLiteParser';
import { buildLayoutDiagnostic } from './rendererRegistry';
import { compileLayoutToIr, type CompileLayoutOptions } from '../../engines/previewEngine';
import { applyWorkingCopyToDecompilerData } from '../../engines/liveUpdateEngine';

export const MAX_UNDO_HISTORY_STEPS = 50;

export interface WorkingCopyHistoryStack {
  past: string[];
  future: string[];
}

export interface WorkingCopyOverlayState {
  originalByPath: Record<string, string>;
  editsByPath: Record<string, string>;
  historyByPath: Record<string, WorkingCopyHistoryStack>;
  dirtyPaths: string[];
  lastEditedPath: string | null;
}

export interface LayoutDependencySummary {
  layoutPath: string;
  includes: string[];
  styles: string[];
  strings: string[];
  colors: string[];
  dimens: string[];
  drawables: string[];
}

export interface LayoutDependencyGraph {
  byLayoutPath: Record<string, LayoutDependencySummary>;
  reverseByRef: Record<string, string[]>;
}

export interface IncrementalRecompileResult {
  result: CompiledLayoutResult;
  reusedSubtreeCount: number;
  updatedSubtreeCount: number;
  isIncremental: boolean;
  cancelled: boolean;
}

export interface StaleJobToken {
  jobId: number;
  signal: AbortSignal;
  isCurrent: () => boolean;
}

export interface StaleJobController {
  startNextJob: () => StaleJobToken;
  cancelActive: () => void;
  getActiveJobId: () => number;
}

export function createStaleJobController(): StaleJobController {
  let seq = 0;
  let activeController: AbortController | null = null;

  return {
    startNextJob() {
      if (activeController && !activeController.signal.aborted) {
        activeController.abort();
      }
      seq += 1;
      const jobId = seq;
      const controller = new AbortController();
      activeController = controller;
      return {
        jobId,
        signal: controller.signal,
        isCurrent: () => jobId === seq && !controller.signal.aborted,
      };
    },
    cancelActive() {
      if (activeController && !activeController.signal.aborted) {
        activeController.abort();
      }
      seq += 1;
      activeController = null;
    },
    getActiveJobId() {
      return seq;
    },
  };
}

function computeDirtyPaths(
  originalByPath: Record<string, string>,
  editsByPath: Record<string, string>,
): string[] {
  return Object.keys(editsByPath)
    .filter((p) => editsByPath[p] !== originalByPath[p])
    .sort();
}

export function createWorkingCopyOverlay(
  initialDocs: Array<{ path: string; content: string }>,
): WorkingCopyOverlayState {
  const originalByPath: Record<string, string> = {};
  for (const doc of initialDocs) {
    originalByPath[doc.path] = doc.content;
  }
  return {
    originalByPath,
    editsByPath: {},
    historyByPath: {},
    dirtyPaths: [],
    lastEditedPath: null,
  };
}

export function getEffectiveContent(
  overlay: WorkingCopyOverlayState,
  path: string,
  fallback = '',
): string {
  if (Object.prototype.hasOwnProperty.call(overlay.editsByPath, path)) {
    return overlay.editsByPath[path];
  }
  if (Object.prototype.hasOwnProperty.call(overlay.originalByPath, path)) {
    return overlay.originalByPath[path];
  }
  return fallback;
}

export function applyWorkingCopyEdit(
  overlay: WorkingCopyOverlayState,
  path: string,
  nextContent: string,
  baselineFallback = '',
): WorkingCopyOverlayState {
  const original = Object.prototype.hasOwnProperty.call(overlay.originalByPath, path)
    ? overlay.originalByPath[path]
    : baselineFallback;
  const current = getEffectiveContent(overlay, path, original);
  if (current === nextContent) return overlay;

  const originalByPath = Object.prototype.hasOwnProperty.call(overlay.originalByPath, path)
    ? overlay.originalByPath
    : { ...overlay.originalByPath, [path]: original };

  const prevStack = overlay.historyByPath[path] ?? { past: [], future: [] };
  const nextPast = [...prevStack.past, current].slice(-MAX_UNDO_HISTORY_STEPS);

  const editsByPath = { ...overlay.editsByPath };
  if (nextContent === original) {
    delete editsByPath[path];
  } else {
    editsByPath[path] = nextContent;
  }

  return {
    originalByPath,
    editsByPath,
    historyByPath: {
      ...overlay.historyByPath,
      [path]: { past: nextPast, future: [] },
    },
    dirtyPaths: computeDirtyPaths(originalByPath, editsByPath),
    lastEditedPath: path,
  };
}

export function canUndoPath(overlay: WorkingCopyOverlayState, path: string): boolean {
  return (overlay.historyByPath[path]?.past.length ?? 0) > 0;
}

export function canRedoPath(overlay: WorkingCopyOverlayState, path: string): boolean {
  return (overlay.historyByPath[path]?.future.length ?? 0) > 0;
}

export function undoWorkingCopyEdit(
  overlay: WorkingCopyOverlayState,
  path: string,
): WorkingCopyOverlayState {
  const stack = overlay.historyByPath[path];
  if (!stack || stack.past.length === 0) return overlay;

  const current = getEffectiveContent(overlay, path);
  const previous = stack.past[stack.past.length - 1];
  const nextPast = stack.past.slice(0, -1);
  const nextFuture = [current, ...stack.future].slice(0, MAX_UNDO_HISTORY_STEPS);

  const editsByPath = { ...overlay.editsByPath };
  if (previous === overlay.originalByPath[path]) {
    delete editsByPath[path];
  } else {
    editsByPath[path] = previous;
  }

  return {
    ...overlay,
    editsByPath,
    historyByPath: {
      ...overlay.historyByPath,
      [path]: { past: nextPast, future: nextFuture },
    },
    dirtyPaths: computeDirtyPaths(overlay.originalByPath, editsByPath),
    lastEditedPath: path,
  };
}

export function redoWorkingCopyEdit(
  overlay: WorkingCopyOverlayState,
  path: string,
): WorkingCopyOverlayState {
  const stack = overlay.historyByPath[path];
  if (!stack || stack.future.length === 0) return overlay;

  const current = getEffectiveContent(overlay, path);
  const nextVal = stack.future[0];
  const nextFuture = stack.future.slice(1);
  const nextPast = [...stack.past, current].slice(-MAX_UNDO_HISTORY_STEPS);

  const editsByPath = { ...overlay.editsByPath };
  if (nextVal === overlay.originalByPath[path]) {
    delete editsByPath[path];
  } else {
    editsByPath[path] = nextVal;
  }

  return {
    ...overlay,
    editsByPath,
    historyByPath: {
      ...overlay.historyByPath,
      [path]: { past: nextPast, future: nextFuture },
    },
    dirtyPaths: computeDirtyPaths(overlay.originalByPath, editsByPath),
    lastEditedPath: path,
  };
}

export function revertWorkingCopyFile(
  overlay: WorkingCopyOverlayState,
  path: string,
): WorkingCopyOverlayState {
  if (!Object.prototype.hasOwnProperty.call(overlay.editsByPath, path)) return overlay;
  const current = overlay.editsByPath[path];
  const editsByPath = { ...overlay.editsByPath };
  delete editsByPath[path];

  const prevStack = overlay.historyByPath[path] ?? { past: [], future: [] };
  const nextPast = [...prevStack.past, current].slice(-MAX_UNDO_HISTORY_STEPS);

  return {
    ...overlay,
    editsByPath,
    historyByPath: {
      ...overlay.historyByPath,
      [path]: { past: nextPast, future: [] },
    },
    dirtyPaths: computeDirtyPaths(overlay.originalByPath, editsByPath),
    lastEditedPath: path,
  };
}

export function revertAllWorkingCopyEdits(
  overlay: WorkingCopyOverlayState,
): WorkingCopyOverlayState {
  if (overlay.dirtyPaths.length === 0) return overlay;
  const historyByPath = { ...overlay.historyByPath };
  for (const path of overlay.dirtyPaths) {
    const prev = historyByPath[path] ?? { past: [], future: [] };
    historyByPath[path] = {
      past: [...prev.past, overlay.editsByPath[path]].slice(-MAX_UNDO_HISTORY_STEPS),
      future: [],
    };
  }
  return {
    ...overlay,
    editsByPath: {},
    historyByPath,
    dirtyPaths: [],
    lastEditedPath: overlay.lastEditedPath,
  };
}

function parseSimpleValuesOverrides(xml: string): Array<{ type: 'string' | 'color' | 'dimen'; name: string; value: string }> {
  const out: Array<{ type: 'string' | 'color' | 'dimen'; name: string; value: string }> = [];
  const re = /<(string|color|dimen)\s+[^>]*name\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push({
      type: m[1].toLowerCase() as 'string' | 'color' | 'dimen',
      name: m[2].trim(),
      value: m[3].trim(),
    });
  }
  return out;
}

export function buildEffectiveOverlayData(
  originalData: DecompilerProjectData | null,
  workingRevisions: WorkingCopyRevision[],
  overlay: WorkingCopyOverlayState,
): {
  data: DecompilerProjectData | null;
  previewCacheKey: string;
  appliedWorkingRevision: number;
  appliedPaths: string[];
  dirtyPaths: string[];
  isFromWorkingCopy: boolean;
} {
  const base = applyWorkingCopyToDecompilerData(originalData, workingRevisions);
  if (!base.data || overlay.dirtyPaths.length === 0) {
    return {
      data: base.data,
      previewCacheKey: base.previewCacheKey,
      appliedWorkingRevision: base.appliedWorkingRevision,
      appliedPaths: base.appliedPaths,
      dirtyPaths: [],
      isFromWorkingCopy: base.isFromWorkingCopy,
    };
  }

  // Clone arrays so neither originalData nor base.data is ever mutated
  const xmlDocuments = base.data.xmlDocuments.map((d) => ({ ...d }));
  const resources: DecodedResourceEntry[] = base.data.resources.map((r) => ({ ...r }));
  const appliedSet = new Set(base.appliedPaths);

  for (const path of overlay.dirtyPaths) {
    const content = overlay.editsByPath[path];
    if (content === undefined) continue;
    const idx = xmlDocuments.findIndex((d) => d.path === path);
    const lower = path.toLowerCase();
    const xmlType = lower.includes('layout/')
      ? 'layout'
      : lower.endsWith('androidmanifest.xml')
        ? 'manifest'
        : lower.startsWith('res/drawable')
          ? 'drawable'
          : 'values';
    if (idx >= 0) {
      xmlDocuments[idx] = { ...xmlDocuments[idx], content };
    } else {
      xmlDocuments.push({ path, content, type: xmlType });
    }
    appliedSet.add(path);

    if (lower.startsWith('res/values/')) {
      for (const ov of parseSimpleValuesOverrides(content)) {
        const resIdx = resources.findIndex((r) => r.type === ov.type && r.name === ov.name);
        if (resIdx >= 0) {
          resources[resIdx] = { ...resources[resIdx], value: ov.value };
        } else {
          resources.push({
            resourceIdHex: `0x7f000000`,
            type: ov.type,
            name: ov.name,
            qualifier: 'default',
            value: ov.value,
            isFilePath: false,
          });
        }
      }
    }
  }

  const overlaySig = overlay.dirtyPaths
    .map((p) => `${p}:${overlay.editsByPath[p].length}:${overlay.editsByPath[p].slice(0, 12)}:${overlay.editsByPath[p].slice(-12)}`)
    .join('|');

  return {
    data: {
      ...base.data,
      xmlDocuments,
      resources,
    },
    previewCacheKey: `${base.previewCacheKey}::live:${overlaySig}`,
    appliedWorkingRevision: base.appliedWorkingRevision,
    appliedPaths: Array.from(appliedSet),
    dirtyPaths: overlay.dirtyPaths,
    isFromWorkingCopy: true,
  };
}

function collectMatches(content: string, re: RegExp): string[] {
  const set = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m[1]) set.add(m[1]);
  }
  return Array.from(set).sort();
}

export function extractLayoutDependencies(xml: string, layoutPath: string): LayoutDependencySummary {
  if (!xml || !xml.trim()) {
    return {
      layoutPath,
      includes: [],
      styles: [],
      strings: [],
      colors: [],
      dimens: [],
      drawables: [],
    };
  }
  return {
    layoutPath,
    includes: collectMatches(xml, /@layout\/([A-Za-z0-9_.-]+)/g),
    styles: collectMatches(xml, /@style\/([A-Za-z0-9_.-]+)/g),
    strings: collectMatches(xml, /@string\/([A-Za-z0-9_.-]+)/g),
    colors: collectMatches(xml, /@color\/([A-Za-z0-9_.-]+)/g),
    dimens: collectMatches(xml, /@dimen\/([A-Za-z0-9_.-]+)/g),
    drawables: collectMatches(xml, /@(?:drawable|mipmap)\/([A-Za-z0-9_.-]+)/g),
  };
}

export function buildLayoutDependencyGraph(
  xmlDocs: Array<{ path: string; content: string }>,
): LayoutDependencyGraph {
  const byLayoutPath: Record<string, LayoutDependencySummary> = {};
  const reverseSets: Record<string, Set<string>> = {};

  const addRef = (key: string, layoutPath: string) => {
    if (!reverseSets[key]) reverseSets[key] = new Set<string>();
    reverseSets[key].add(layoutPath);
  };

  for (const doc of xmlDocs) {
    if (!doc.path.startsWith('res/layout')) continue;
    const summary = extractLayoutDependencies(doc.content, doc.path);
    byLayoutPath[doc.path] = summary;
    for (const n of summary.includes) addRef(`layout:${n}`, doc.path);
    for (const n of summary.styles) addRef(`style:${n}`, doc.path);
    for (const n of summary.strings) addRef(`string:${n}`, doc.path);
    for (const n of summary.colors) addRef(`color:${n}`, doc.path);
    for (const n of summary.dimens) addRef(`dimen:${n}`, doc.path);
    for (const n of summary.drawables) addRef(`drawable:${n}`, doc.path);
  }

  const reverseByRef: Record<string, string[]> = {};
  for (const [k, set] of Object.entries(reverseSets)) {
    reverseByRef[k] = Array.from(set).sort();
  }
  return { byLayoutPath, reverseByRef };
}

export function resolveAffectedLayouts(
  changedPath: string,
  graph: LayoutDependencyGraph,
  changedContent?: string,
): string[] {
  const affected = new Set<string>();
  const lower = changedPath.toLowerCase();

  if (lower.startsWith('res/layout')) {
    affected.add(changedPath);
    const stem = (changedPath.split('/').pop() ?? '').replace(/\.xml$/i, '');
    if (stem) {
      for (const parent of graph.reverseByRef[`layout:${stem}`] ?? []) {
        affected.add(parent);
      }
    }
  } else if (lower.startsWith('res/drawable') || lower.startsWith('res/mipmap')) {
    const stem = (changedPath.split('/').pop() ?? '').replace(/\.(xml|png|webp|jpg|jpeg)$/i, '');
    if (stem) {
      for (const parent of graph.reverseByRef[`drawable:${stem}`] ?? []) {
        affected.add(parent);
      }
    }
  } else if (lower.startsWith('res/values')) {
    if (changedContent) {
      for (const entry of parseSimpleValuesOverrides(changedContent)) {
        for (const parent of graph.reverseByRef[`${entry.type}:${entry.name}`] ?? []) {
          affected.add(parent);
        }
      }
      const styleRe = /<style\s+[^>]*name\s*=\s*["']([^"']+)["']/gi;
      let sm: RegExpExecArray | null;
      while ((sm = styleRe.exec(changedContent)) !== null) {
        for (const parent of graph.reverseByRef[`style:${sm[1].trim()}`] ?? []) {
          affected.add(parent);
        }
      }
    } else {
      // Conservative fallback: any layout with string/color/dimen/style deps
      for (const summary of Object.values(graph.byLayoutPath)) {
        if (
          summary.strings.length > 0 ||
          summary.colors.length > 0 ||
          summary.dimens.length > 0 ||
          summary.styles.length > 0
        ) {
          affected.add(summary.layoutPath);
        }
      }
    }
  }

  return Array.from(affected).sort();
}

export function validateLiveXmlEdit(path: string, content: string): LayoutDiagnostic[] {
  if (!content || !content.trim()) {
    return [
      buildLayoutDiagnostic({
        severity: 'ERROR',
        code: 'PREVIEW_EMPTY_XML',
        stage: 'PARSE',
        message: 'Working-copy XML is empty. Last valid preview is retained until markup is restored.',
        recovery: 'Undo or restore the root layout element.',
        sourceLocation: { layoutPath: path, line: 1 },
        recoveryAction: { label: 'Open Source XML', target: 'EXPLORER_XML', targetId: `xml:${path}` },
      }),
    ];
  }

  const parsed = parseXmlDocumentSafe(content);
  if (!parsed.ok) {
    return [
      buildLayoutDiagnostic({
        severity: 'ERROR',
        code: 'PREVIEW_MALFORMED_XML',
        stage: 'PARSE',
        message: parsed.reason,
        recovery: 'Fix the XML syntax error; the previous valid preview remains intact.',
        sourceLocation: { layoutPath: path },
        recoveryAction: { label: 'Open Source XML', target: 'EXPLORER_XML', targetId: `xml:${path}` },
      }),
    ];
  }

  return [];
}

function shallowRecordEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (const k of ak) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function reconcileSubtree(
  prevNode: PreviewIrNode | null,
  nextNode: PreviewIrNode,
  stats: { reused: number; updated: number },
): PreviewIrNode {
  if (
    !prevNode ||
    prevNode.tag !== nextNode.tag ||
    prevNode.resourceId !== nextNode.resourceId ||
    !shallowRecordEqual(prevNode.attributes, nextNode.attributes) ||
    prevNode.children.length !== nextNode.children.length
  ) {
    stats.updated += 1;
    // Still attempt to reuse matching child subtrees by resourceId when possible
    if (prevNode && prevNode.children.length > 0 && nextNode.children.length > 0) {
      const prevById = new Map<string, PreviewIrNode>();
      for (const pc of prevNode.children) {
        if (pc.resourceId) prevById.set(pc.resourceId, pc);
      }
      const nextChildren = nextNode.children.map((nc, idx) => {
        const matchedPrev = (nc.resourceId ? prevById.get(nc.resourceId) : undefined) ?? prevNode.children[idx] ?? null;
        return reconcileSubtree(matchedPrev, nc, stats);
      });
      return { ...nextNode, children: nextChildren };
    }
    return nextNode;
  }

  let anyChildChanged = false;
  const reconciledChildren = nextNode.children.map((nc, idx) => {
    const pc = prevNode.children[idx];
    const res = reconcileSubtree(pc, nc, stats);
    if (res !== pc) anyChildChanged = true;
    return res;
  });

  if (!anyChildChanged && shallowRecordEqual(prevNode.evidence, nextNode.evidence)) {
    stats.reused += 1;
    return prevNode;
  }

  stats.updated += 1;
  return { ...nextNode, children: reconciledChildren };
}

export function recompileSubtreeIncremental(params: {
  previousResult: CompiledLayoutResult | null;
  screen: DiscoveredPreviewScreen;
  rawXml: string;
  resources: DecodedResourceEntry[];
  profile: DevicePreviewProfile;
  options?: CompileLayoutOptions;
}): IncrementalRecompileResult {
  const { previousResult, screen, rawXml, resources, profile, options } = params;
  const compiled = compileLayoutToIr(screen, rawXml, resources, profile, options);

  if (compiled.zeroNodeReason === 'CANCELLED') {
    return {
      result: compiled,
      reusedSubtreeCount: 0,
      updatedSubtreeCount: 0,
      isIncremental: false,
      cancelled: true,
    };
  }

  if (!previousResult?.root || !compiled.root) {
    return {
      result: compiled,
      reusedSubtreeCount: 0,
      updatedSubtreeCount: compiled.nodeCount,
      isIncremental: false,
      cancelled: false,
    };
  }

  const stats = { reused: 0, updated: 0 };
  const mergedRoot = reconcileSubtree(previousResult.root, compiled.root, stats);
  return {
    result: {
      ...compiled,
      root: mergedRoot,
    },
    reusedSubtreeCount: stats.reused,
    updatedSubtreeCount: stats.updated,
    isIncremental: stats.reused > 0,
    cancelled: false,
  };
}

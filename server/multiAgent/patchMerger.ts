export interface MergeConflictHunk {
  baseStart: number;
  baseEnd: number;
  baseLines: string[];
  oursLines: string[];
  theirsLines: string[];
}

export interface ThreeWayMergeResult {
  ok: boolean;
  hasConflict: boolean;
  mergedText: string;
  conflicts: MergeConflictHunk[];
  strategy: 'identical' | 'fast_forward_theirs' | 'fast_forward_ours' | 'auto_merged' | 'conflict';
}

interface TextHunk {
  start: number; // inclusive in base
  end: number;   // exclusive in base
  replacement: string[];
}

/**
 * Computes a deterministic changed hunk list comparing `base` lines against `target` lines
 * using trimmed common prefix/suffix matching with LCS fallback for interior splits.
 */
function diffToHunks(base: readonly string[], target: readonly string[]): TextHunk[] {
  let prefix = 0;
  while (prefix < base.length && prefix < target.length && base[prefix] === target[prefix]) {
    prefix += 1;
  }
  let baseEnd = base.length;
  let targetEnd = target.length;
  while (
    baseEnd > prefix &&
    targetEnd > prefix &&
    base[baseEnd - 1] === target[targetEnd - 1]
  ) {
    baseEnd -= 1;
    targetEnd -= 1;
  }
  if (prefix === baseEnd && prefix === targetEnd) return [];

  // Attempt to split interior unchanged anchors cleanly so non-overlapping multi-hunk edits merge
  const hunks: TextHunk[] = [];
  let bi = prefix;
  let ti = prefix;
  const maxAnchorScan = 64;

  while (bi < baseEnd || ti < targetEnd) {
    if (bi < baseEnd && ti < targetEnd && base[bi] === target[ti]) {
      bi += 1;
      ti += 1;
      continue;
    }

    const startB = bi;
    const startT = ti;
    let foundAnchor = false;
    let matchB = baseEnd;
    let matchT = targetEnd;

    for (let db = 0; db <= Math.min(maxAnchorScan, baseEnd - bi) && !foundAnchor; db += 1) {
      const candidateB = bi + db;
      if (candidateB >= baseEnd) break;
      const line = base[candidateB]!;
      if (!line.trim()) continue;
      for (let dt = 0; dt <= Math.min(maxAnchorScan, targetEnd - ti); dt += 1) {
        const candidateT = ti + dt;
        if (candidateT >= targetEnd) break;
        if (db === 0 && dt === 0) continue;
        if (target[candidateT] === line) {
          matchB = candidateB;
          matchT = candidateT;
          foundAnchor = true;
          break;
        }
      }
    }

    hunks.push({
      start: startB,
      end: matchB,
      replacement: target.slice(startT, matchT),
    });
    bi = matchB;
    ti = matchT;
  }

  return hunks;
}

function splitLines(text: string): string[] {
  if (text === '') return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Deterministic line-level three-way merge.
 * Cleanly merges non-overlapping edits from `ours` (integration head) and `theirs`
 * (worker patch relative to `base`). Never silently overwrites conflicting hunks.
 */
export function threeWayMergeText(input: {
  base: string;
  ours: string;
  theirs: string;
}): ThreeWayMergeResult {
  const baseNorm = input.base.replace(/\r\n/g, '\n');
  const oursNorm = input.ours.replace(/\r\n/g, '\n');
  const theirsNorm = input.theirs.replace(/\r\n/g, '\n');

  if (oursNorm === theirsNorm) {
    return {
      ok: true,
      hasConflict: false,
      mergedText: oursNorm,
      conflicts: [],
      strategy: 'identical',
    };
  }
  if (oursNorm === baseNorm) {
    return {
      ok: true,
      hasConflict: false,
      mergedText: theirsNorm,
      conflicts: [],
      strategy: 'fast_forward_theirs',
    };
  }
  if (theirsNorm === baseNorm) {
    return {
      ok: true,
      hasConflict: false,
      mergedText: oursNorm,
      conflicts: [],
      strategy: 'fast_forward_ours',
    };
  }

  const baseLines = splitLines(baseNorm);
  const oursHunks = diffToHunks(baseLines, splitLines(oursNorm));
  const theirsHunks = diffToHunks(baseLines, splitLines(theirsNorm));

  const out: string[] = [];
  const conflicts: MergeConflictHunk[] = [];
  let cursor = 0;
  let oi = 0;
  let ti = 0;

  while (oi < oursHunks.length || ti < theirsHunks.length) {
    const oh = oursHunks[oi];
    const th = theirsHunks[ti];

    if (oh && !th) {
      out.push(...baseLines.slice(cursor, oh.start), ...oh.replacement);
      cursor = oh.end;
      oi += 1;
      continue;
    }
    if (th && !oh) {
      out.push(...baseLines.slice(cursor, th.start), ...th.replacement);
      cursor = th.end;
      ti += 1;
      continue;
    }

    const o = oh!;
    const t = th!;
    const oStrictlyBefore = o.end < t.start || (o.end === t.start && o.start < t.start);
    const tStrictlyBefore = t.end < o.start || (t.end === o.start && t.start < o.start);

    if (oStrictlyBefore) {
      out.push(...baseLines.slice(cursor, o.start), ...o.replacement);
      cursor = o.end;
      oi += 1;
      continue;
    }
    if (tStrictlyBefore) {
      out.push(...baseLines.slice(cursor, t.start), ...t.replacement);
      cursor = t.end;
      ti += 1;
      continue;
    }

    // Overlapping range: check if both made the exact same edit
    const rangeStart = Math.min(o.start, t.start);
    const rangeEnd = Math.max(o.end, t.end);
    const oLines = [
      ...baseLines.slice(rangeStart, o.start),
      ...o.replacement,
      ...baseLines.slice(o.end, rangeEnd),
    ];
    const tLines = [
      ...baseLines.slice(rangeStart, t.start),
      ...t.replacement,
      ...baseLines.slice(t.end, rangeEnd),
    ];

    out.push(...baseLines.slice(cursor, rangeStart));

    if (arraysEqual(oLines, tLines)) {
      out.push(...oLines);
    } else {
      const bLines = baseLines.slice(rangeStart, rangeEnd);
      conflicts.push({
        baseStart: rangeStart + 1,
        baseEnd: rangeEnd,
        baseLines: bLines,
        oursLines: oLines,
        theirsLines: tLines,
      });
      out.push(
        '<<<<<<< ours',
        ...oLines,
        '||||||| base',
        ...bLines,
        '=======',
        ...tLines,
        '>>>>>>> theirs',
      );
    }

    cursor = rangeEnd;
    oi += 1;
    ti += 1;
  }

  out.push(...baseLines.slice(cursor));

  const hasConflict = conflicts.length > 0;
  return {
    ok: !hasConflict,
    hasConflict,
    mergedText: out.join('\n'),
    conflicts,
    strategy: hasConflict ? 'conflict' : 'auto_merged',
  };
}

export function buildSimpleUnifiedDiff(
  filePath: string,
  before: string,
  after: string,
  maxLines = 120,
): string {
  const bLines = splitLines(before);
  const aLines = splitLines(after);
  if (arraysEqual(bLines, aLines)) return '';

  const header = [`--- a/${filePath}`, `+++ b/${filePath}`, `@@ -1,${bLines.length} +1,${aLines.length} @@`];
  const body: string[] = [];
  const limit = Math.max(bLines.length, aLines.length);
  for (let i = 0; i < limit && body.length < maxLines; i += 1) {
    const bl = bLines[i];
    const al = aLines[i];
    if (bl === al) {
      if (bl !== undefined) body.push(` ${bl}`);
    } else {
      if (bl !== undefined) body.push(`-${bl}`);
      if (al !== undefined) body.push(`+${al}`);
    }
  }
  return [...header, ...body].join('\n');
}

export interface PatchStackNode {
  txId: string;
  parentTxId: string | null;
}

/**
 * Validates that a dependent patch stack has valid parent links and zero cycles.
 */
export function validatePatchStack(
  nodes: readonly PatchStackNode[],
): { ok: true; orderedTxIds: string[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const byId = new Map<string, PatchStackNode>();
  for (const n of nodes) {
    if (byId.has(n.txId)) {
      errors.push(`Duplicate transaction ID "${n.txId}" in patch stack.`);
    } else {
      byId.set(n.txId, n);
    }
  }
  for (const n of nodes) {
    if (n.parentTxId && !byId.has(n.parentTxId)) {
      errors.push(`Transaction "${n.txId}" references unknown parentTxId "${n.parentTxId}".`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const state = new Map<string, 0 | 1 | 2>();
  const ordered: string[] = [];

  const visit = (id: string): boolean => {
    const st = state.get(id) ?? 0;
    if (st === 2) return true;
    if (st === 1) {
      errors.push(`Cycle detected in patch stack involving "${id}".`);
      return false;
    }
    state.set(id, 1);
    const parent = byId.get(id)?.parentTxId;
    if (parent && !visit(parent)) return false;
    state.set(id, 2);
    ordered.push(id);
    return true;
  };

  for (const n of nodes) {
    if (!visit(n.txId)) break;
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, orderedTxIds: ordered };
}

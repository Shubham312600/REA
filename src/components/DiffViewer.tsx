import { useMemo, useState } from 'react';
import { Columns2, Rows3 } from 'lucide-react';
import { buildLineDiff } from '../engines/editorEngine';
import type { DiffLine } from '../core/models';

interface DiffViewerProps {
  leftLabel: string;
  rightLabel: string;
  leftContent: string;
  rightContent: string;
}

interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

function buildSplitRows(diff: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < diff.length) {
    const cur = diff[i];
    if (cur.kind === 'same') {
      rows.push({ left: cur, right: cur });
      i++;
    } else if (cur.kind === 'removed') {
      const removed: DiffLine[] = [];
      const added: DiffLine[] = [];
      while (i < diff.length && diff[i].kind === 'removed') {
        removed.push(diff[i]);
        i++;
      }
      while (i < diff.length && diff[i].kind === 'added') {
        added.push(diff[i]);
        i++;
      }
      const maxLen = Math.max(removed.length, added.length);
      for (let k = 0; k < maxLen; k++) {
        rows.push({ left: removed[k] ?? null, right: added[k] ?? null });
      }
    } else {
      rows.push({ left: null, right: cur });
      i++;
    }
  }
  return rows;
}

export function DiffViewer({ leftLabel, rightLabel, leftContent, rightContent }: DiffViewerProps) {
  const [viewMode, setViewMode] = useState<'UNIFIED' | 'SPLIT'>('UNIFIED');
  const [contextOnly, setContextOnly] = useState(false);

  const diff = useMemo(() => buildLineDiff(leftContent, rightContent), [leftContent, rightContent]);
  const addedCount = useMemo(() => diff.filter((d) => d.kind === 'added').length, [diff]);
  const removedCount = useMemo(() => diff.filter((d) => d.kind === 'removed').length, [diff]);

  const filteredUnified = useMemo(() => {
    if (!contextOnly) return diff;
    const keep = new Set<number>();
    diff.forEach((line, idx) => {
      if (line.kind !== 'same') {
        for (let k = Math.max(0, idx - 2); k <= Math.min(diff.length - 1, idx + 2); k++) {
          keep.add(k);
        }
      }
    });
    return diff.filter((_, idx) => keep.has(idx));
  }, [diff, contextOnly]);

  const splitRows = useMemo(() => buildSplitRows(filteredUnified), [filteredUnified]);
  const isIdentical = addedCount === 0 && removedCount === 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant bg-surface-low px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="rounded bg-surface-container px-2 py-0.5 font-mono-code text-ink-secondary">
            {leftLabel}
          </span>
          <span className="text-ink-secondary">→</span>
          <span className="rounded bg-surface-container px-2 py-0.5 font-mono-code text-ink-primary">
            {rightLabel}
          </span>
          <span className="ml-1 font-mono-code font-semibold text-ready">+{addedCount}</span>
          <span className="font-mono-code font-semibold text-error">-{removedCount}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setContextOnly((v) => !v)}
            className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
              contextOnly
                ? 'border-primary/50 bg-primary-container text-on-primary-container'
                : 'border-outline-variant bg-surface text-ink-secondary hover:text-ink-primary'
            }`}
          >
            {contextOnly ? 'Changes only' : 'Full file'}
          </button>
          <div className="inline-flex overflow-hidden rounded-md border border-outline-variant">
            <button
              type="button"
              onClick={() => setViewMode('UNIFIED')}
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium ${
                viewMode === 'UNIFIED'
                  ? 'bg-primary-container text-on-primary-container'
                  : 'bg-surface text-ink-secondary hover:text-ink-primary'
              }`}
              title="Unified diff"
            >
              <Rows3 className="h-3.5 w-3.5" />
              Unified
            </button>
            <button
              type="button"
              onClick={() => setViewMode('SPLIT')}
              className={`inline-flex items-center gap-1 border-l border-outline-variant px-2 py-1 text-[11px] font-medium ${
                viewMode === 'SPLIT'
                  ? 'bg-primary-container text-on-primary-container'
                  : 'bg-surface text-ink-secondary hover:text-ink-primary'
              }`}
              title="Side-by-side diff"
            >
              <Columns2 className="h-3.5 w-3.5" />
              Split
            </button>
          </div>
        </div>
      </div>

      {isIdentical ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-ink-secondary">
          No differences between <span className="mx-1 font-mono-code text-ink-primary">{leftLabel}</span> and{' '}
          <span className="mx-1 font-mono-code text-ink-primary">{rightLabel}</span>.
        </div>
      ) : viewMode === 'UNIFIED' ? (
        <div className="min-h-0 flex-1 overflow-auto font-mono-code text-[12px] leading-[1.55]">
          <table className="w-full min-w-[520px] border-collapse">
            <tbody>
              {filteredUnified.map((line, idx) => (
                <tr
                  key={`${line.kind}-${line.originalLine ?? 'n'}-${line.modifiedLine ?? 'n'}-${idx}`}
                  className={
                    line.kind === 'added'
                      ? 'bg-ready-container/45 text-ink-primary'
                      : line.kind === 'removed'
                        ? 'bg-error-container/45 text-ink-primary'
                        : 'text-ink-secondary'
                  }
                >
                  <td className="w-10 select-none border-r border-outline-variant/60 px-2 text-right text-[10px] text-ink-secondary/70">
                    {line.originalLine ?? ''}
                  </td>
                  <td className="w-10 select-none border-r border-outline-variant/60 px-2 text-right text-[10px] text-ink-secondary/70">
                    {line.modifiedLine ?? ''}
                  </td>
                  <td
                    className={`w-5 select-none text-center font-semibold ${
                      line.kind === 'added'
                        ? 'text-ready'
                        : line.kind === 'removed'
                          ? 'text-error'
                          : 'text-ink-secondary/40'
                    }`}
                  >
                    {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}
                  </td>
                  <td className="whitespace-pre px-2 py-0.5">{line.text || ' '}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto font-mono-code text-[12px] leading-[1.55]">
          <table className="w-full min-w-[780px] table-fixed border-collapse">
            <thead className="sticky top-0 z-10 bg-surface-container text-[10px] uppercase tracking-wider text-ink-secondary">
              <tr>
                <th className="w-10 border-b border-r border-outline-variant px-2 py-1 text-right">#</th>
                <th className="border-b border-r border-outline-variant px-2 py-1 text-left">{leftLabel}</th>
                <th className="w-10 border-b border-r border-outline-variant px-2 py-1 text-right">#</th>
                <th className="border-b border-outline-variant px-2 py-1 text-left">{rightLabel}</th>
              </tr>
            </thead>
            <tbody>
              {splitRows.map((row, idx) => (
                <tr key={idx}>
                  <td
                    className={`select-none border-r border-outline-variant/60 px-2 text-right text-[10px] text-ink-secondary/70 ${
                      row.left?.kind === 'removed' ? 'bg-error-container/60' : 'bg-surface-low'
                    }`}
                  >
                    {row.left?.originalLine ?? ''}
                  </td>
                  <td
                    className={`whitespace-pre-wrap break-all border-r border-outline-variant px-2 py-0.5 ${
                      row.left?.kind === 'removed'
                        ? 'bg-error-container/35 text-ink-primary'
                        : row.left
                          ? 'text-ink-secondary'
                          : 'bg-surface-low/50'
                    }`}
                  >
                    {row.left ? row.left.text || ' ' : ''}
                  </td>
                  <td
                    className={`select-none border-r border-outline-variant/60 px-2 text-right text-[10px] text-ink-secondary/70 ${
                      row.right?.kind === 'added' ? 'bg-ready-container/60' : 'bg-surface-low'
                    }`}
                  >
                    {row.right?.modifiedLine ?? ''}
                  </td>
                  <td
                    className={`whitespace-pre-wrap break-all px-2 py-0.5 ${
                      row.right?.kind === 'added'
                        ? 'bg-ready-container/35 text-ink-primary'
                        : row.right
                          ? 'text-ink-secondary'
                          : 'bg-surface-low/50'
                    }`}
                  >
                    {row.right ? row.right.text || ' ' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

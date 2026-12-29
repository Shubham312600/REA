import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Compass,
  FolderKanban,
  Search,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type { CommandCategory, CommandItem } from './commandPaletteItems';
import { filterCommandItems } from './commandPaletteItems';

const CATEGORY_ORDER: CommandCategory[] = ['Navigation', 'Tools', 'Projects', 'Actions'];

function categoryIcon(category: CommandCategory) {
  switch (category) {
    case 'Navigation':
      return Compass;
    case 'Tools':
      return Wrench;
    case 'Projects':
      return FolderKanban;
    case 'Actions':
      return Sparkles;
  }
}

export function CommandPalette({
  open,
  items,
  onClose,
  onSelect,
}: {
  open: boolean;
  items: CommandItem[];
  onClose: () => void;
  onSelect: (item: CommandItem) => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  const filtered = useMemo(() => filterCommandItems(items, query), [items, query]);

  const grouped = useMemo(() => {
    const map = new Map<CommandCategory, CommandItem[]>();
    for (const item of filtered) {
      const existing = map.get(item.category);
      if (existing) existing.push(item);
      else map.set(item.category, [item]);
    }
    return CATEGORY_ORDER.filter((cat) => map.has(cat)).map((cat) => ({
      category: cat,
      entries: map.get(cat)!,
    }));
  }, [filtered]);

  const flatOrdered = useMemo(
    () => grouped.flatMap((group) => group.entries),
    [grouped],
  );

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex((prev) => {
      if (flatOrdered.length === 0) return 0;
      return Math.min(prev, flatOrdered.length - 1);
    });
  }, [flatOrdered.length, open]);

  useEffect(() => {
    if (!open) return;
    activeItemRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (flatOrdered.length > 0) {
          setActiveIndex((prev) => (prev + 1) % flatOrdered.length);
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (flatOrdered.length > 0) {
          setActiveIndex((prev) => (prev - 1 + flatOrdered.length) % flatOrdered.length);
        }
        return;
      }
      if (event.key === 'Enter' && flatOrdered[activeIndex]) {
        event.preventDefault();
        onSelect(flatOrdered[activeIndex]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, flatOrdered, onClose, onSelect, open]);

  if (!open) return null;

  let runningIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-[10vh] sm:pt-[14vh] bg-black/55 backdrop-blur-xs rea-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-outline-variant bg-surface-low rea-surface-overlay rea-pop overflow-hidden flex flex-col max-h-[72vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-outline-variant px-4 py-3">
          <Search className="h-4.5 w-4.5 text-ink-secondary shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to a screen, project, tool, or action…"
            aria-label="Search commands"
            className="flex-1 min-w-0 bg-transparent text-sm text-ink-primary placeholder:text-ink-secondary/70 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setActiveIndex(0);
                inputRef.current?.focus();
              }}
              aria-label="Clear command search"
              className="rounded-lg p-1 text-ink-secondary hover:bg-surface-container hover:text-ink-primary rea-press"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="rounded-lg border border-outline-variant px-1.5 py-0.5 font-mono-code text-[10px] text-ink-secondary hover:bg-surface-container hover:text-ink-primary rea-press shrink-0"
          >
            esc
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-2">
          {flatOrdered.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <p className="text-sm font-medium text-ink-primary">No matching commands</p>
              <p className="mt-1 text-xs text-ink-secondary">
                Try searching for a screen, project name, &ldquo;theme&rdquo;, or &ldquo;team&rdquo;.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {grouped.map(({ category, entries }) => {
                const CategoryIcon = categoryIcon(category);
                return (
                  <div key={category} className="space-y-0.5">
                    <div className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-ink-secondary">
                      <CategoryIcon className="h-3.5 w-3.5 shrink-0" />
                      <span>{category}</span>
                    </div>
                    {entries.map((item) => {
                      runningIndex += 1;
                      const currentIdx = runningIndex;
                      const isActive = currentIdx === activeIndex;
                      return (
                        <button
                          key={item.id}
                          ref={isActive ? activeItemRef : null}
                          type="button"
                          onMouseEnter={() => setActiveIndex(currentIdx)}
                          onClick={() => onSelect(item)}
                          className={`w-full flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition-colors rea-press ${
                            isActive
                              ? 'bg-primary-container text-on-primary-container'
                              : 'text-ink-primary hover:bg-surface-container'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium">{item.label}</div>
                            <div
                              className={`truncate text-xs mt-0.5 ${
                                isActive ? 'text-on-primary-container/80' : 'text-ink-secondary'
                              }`}
                            >
                              {item.subtitle}
                            </div>
                          </div>
                          <ArrowRight
                            className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
                              isActive ? 'opacity-100 translate-x-0.5' : 'opacity-0'
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="hidden sm:flex items-center justify-between border-t border-outline-variant bg-surface px-4 py-2 text-[11px] text-ink-secondary">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-outline-variant bg-surface-container px-1 py-0.5 font-mono-code text-[10px]">
                ↑↓
              </kbd>
              Navigate
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-outline-variant bg-surface-container px-1 py-0.5 font-mono-code text-[10px]">
                ↵
              </kbd>
              Open
            </span>
          </div>
          <span>{flatOrdered.length} available</span>
        </div>
      </div>
    </div>
  );
}

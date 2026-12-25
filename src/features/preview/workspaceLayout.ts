export interface WorkspacePaneWidths {
  leftPx: number;
  rightPx: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const WORKSPACE_LAYOUT_STORAGE_KEY = 'rea.preview.splitPaneWidths.v1';

export const DEFAULT_WORKSPACE_PANE_WIDTHS: WorkspacePaneWidths = {
  leftPx: 260,
  rightPx: 320,
};

export const WORKSPACE_PANE_LIMITS = {
  leftMin: 200,
  leftMax: 420,
  rightMin: 240,
  rightMax: 460,
  minCenter: 360,
  dividerPx: 8,
} as const;

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function clampWorkspacePaneWidths(
  candidate: Partial<WorkspacePaneWidths>,
  containerWidth?: number,
): WorkspacePaneWidths {
  let leftPx = clampNumber(
    candidate.leftPx ?? DEFAULT_WORKSPACE_PANE_WIDTHS.leftPx,
    WORKSPACE_PANE_LIMITS.leftMin,
    WORKSPACE_PANE_LIMITS.leftMax,
  );
  let rightPx = clampNumber(
    candidate.rightPx ?? DEFAULT_WORKSPACE_PANE_WIDTHS.rightPx,
    WORKSPACE_PANE_LIMITS.rightMin,
    WORKSPACE_PANE_LIMITS.rightMax,
  );

  if (typeof containerWidth === 'number' && Number.isFinite(containerWidth) && containerWidth > 0) {
    const budget = containerWidth - WORKSPACE_PANE_LIMITS.minCenter - WORKSPACE_PANE_LIMITS.dividerPx * 2;
    if (budget > 0 && leftPx + rightPx > budget) {
      const overflow = leftPx + rightPx - budget;
      const rightHeadroom = Math.max(0, rightPx - WORKSPACE_PANE_LIMITS.rightMin);
      const shrinkRight = Math.min(rightHeadroom, Math.ceil(overflow / 2));
      rightPx -= shrinkRight;
      const remainingOverflow = overflow - shrinkRight;
      const leftHeadroom = Math.max(0, leftPx - WORKSPACE_PANE_LIMITS.leftMin);
      const shrinkLeft = Math.min(leftHeadroom, remainingOverflow);
      leftPx -= shrinkLeft;
    }
  }

  return { leftPx, rightPx };
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted sandboxes.
  }
  return null;
}

export function loadWorkspacePaneWidths(storage: StorageLike | null = getDefaultStorage()): WorkspacePaneWidths {
  if (!storage) return { ...DEFAULT_WORKSPACE_PANE_WIDTHS };
  try {
    const raw = storage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WORKSPACE_PANE_WIDTHS };
    const parsed = JSON.parse(raw) as Partial<WorkspacePaneWidths>;
    return clampWorkspacePaneWidths(parsed);
  } catch {
    return { ...DEFAULT_WORKSPACE_PANE_WIDTHS };
  }
}

export function saveWorkspacePaneWidths(
  widths: WorkspacePaneWidths,
  storage: StorageLike | null = getDefaultStorage(),
): WorkspacePaneWidths {
  const clamped = clampWorkspacePaneWidths(widths);
  if (!storage) return clamped;
  try {
    storage.setItem(WORKSPACE_LAYOUT_STORAGE_KEY, JSON.stringify(clamped));
  } catch {
    // Ignore quota or sandbox write errors.
  }
  return clamped;
}

export function resetWorkspacePaneWidths(
  storage: StorageLike | null = getDefaultStorage(),
): WorkspacePaneWidths {
  if (storage?.removeItem) {
    try {
      storage.removeItem(WORKSPACE_LAYOUT_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
  return { ...DEFAULT_WORKSPACE_PANE_WIDTHS };
}

export function buildSplitGridTemplate(
  widths: WorkspacePaneWidths,
  options?: { leftCollapsed?: boolean; rightCollapsed?: boolean },
): string {
  const clamped = clampWorkspacePaneWidths(widths);
  const left = options?.leftCollapsed ? '0px 0px' : `${clamped.leftPx}px 8px`;
  const right = options?.rightCollapsed ? '0px 0px' : `8px ${clamped.rightPx}px`;
  return `${left} minmax(${WORKSPACE_PANE_LIMITS.minCenter}px, 1fr) ${right}`;
}

export interface UnsavedChangesSummary {
  totalDirtyFiles: number;
  isActiveFileDirty: boolean;
  chipLabel: string | null;
  statusNote: string;
}

export function buildUnsavedChangesSummary(
  dirtyPaths: readonly string[],
  activeLayoutPath: string,
): UnsavedChangesSummary {
  const unique = Array.from(new Set(dirtyPaths.filter(Boolean)));
  const totalDirtyFiles = unique.length;
  const isActiveFileDirty = Boolean(activeLayoutPath && unique.includes(activeLayoutPath));
  if (totalDirtyFiles === 0) {
    return {
      totalDirtyFiles: 0,
      isActiveFileDirty: false,
      chipLabel: null,
      statusNote: 'Working copy matches the decoded APK snapshot.',
    };
  }
  return {
    totalDirtyFiles,
    isActiveFileDirty,
    chipLabel: `${totalDirtyFiles} UNSAVED`,
    statusNote: `${totalDirtyFiles} unsaved working-copy edit${totalDirtyFiles === 1 ? '' : 's'} preserved across tab and pane switches. Original APK is unchanged.`,
  };
}

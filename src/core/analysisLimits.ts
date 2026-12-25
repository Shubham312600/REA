import type { SecurityLimitPreset, SecurityLimits } from './models';
import { createSecurityLimitsFromPreset } from './security';

/**
 * Central, preset-driven resource & parser bounds for Master Plan Phase 5 (P0-07).
 * Extends SecurityLimits with explicit budgets for parser nesting, DEX count,
 * string tables, execution time, worker concurrency, logs, and report exports.
 * Every limit exceeded produces a structured, user-readable error instead of
 * silently truncating or crashing the UI thread.
 */
export interface AnalysisLimits extends SecurityLimits {
  preset: SecurityLimitPreset;
  maxNestingDepth: number;
  maxDexFiles: number;
  maxStringTableEntries: number;
  maxParserTimeMs: number;
  maxWorkerConcurrency: number;
  maxLogLines: number;
  maxLogLineLength: number;
  maxReportBytes: number;
  rejectBidiControls: boolean;
}

export type LimitFailureCode =
  | 'LIMIT_EXCEEDED'
  | 'UNSAFE_UNICODE_PATH'
  | 'INTEGER_OVERFLOW_OR_OOB'
  | 'OPERATION_CANCELLED'
  | 'PARSER_TIMEOUT';

export type LimitCheckResult =
  | { ok: true }
  | {
      ok: false;
      code: LimitFailureCode;
      limitName: string;
      observed: number | string;
      limit: number | string;
      userMessage: string;
    };

export function createAnalysisLimits(preset: SecurityLimitPreset = 'STANDARD'): AnalysisLimits {
  const base = createSecurityLimitsFromPreset(preset);
  switch (preset) {
    case 'CONSERVATIVE':
      return {
        ...base,
        preset,
        maxNestingDepth: 64,
        maxDexFiles: 16,
        maxStringTableEntries: 50_000,
        maxParserTimeMs: 2_500,
        maxWorkerConcurrency: 1,
        maxLogLines: 10_000,
        maxLogLineLength: 4_096,
        maxReportBytes: 5 * 1024 * 1024,
        rejectBidiControls: true,
      };
    case 'WORKSTATION':
      return {
        ...base,
        preset,
        maxNestingDepth: 192,
        maxDexFiles: 64,
        maxStringTableEntries: 500_000,
        maxParserTimeMs: 15_000,
        maxWorkerConcurrency: 4,
        maxLogLines: 200_000,
        maxLogLineLength: 16_384,
        maxReportBytes: 50 * 1024 * 1024,
        rejectBidiControls: true,
      };
    case 'STANDARD':
    default:
      return {
        ...base,
        preset: 'STANDARD',
        maxNestingDepth: 128,
        maxDexFiles: 32,
        maxStringTableEntries: 200_000,
        maxParserTimeMs: 5_000,
        maxWorkerConcurrency: 2,
        maxLogLines: 50_000,
        maxLogLineLength: 8_192,
        maxReportBytes: 20 * 1024 * 1024,
        rejectBidiControls: true,
      };
  }
}

// Unicode Bidirectional override/isolate control characters (Trojan Source path spoofing)
const BIDI_CONTROL_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

export function checkUnicodePathSafety(rawPath: string, limits?: Pick<AnalysisLimits, 'maxEntryPathLength' | 'rejectBidiControls'>): LimitCheckResult {
  const maxLen = limits?.maxEntryPathLength ?? 512;
  if (rawPath.length > maxLen) {
    return {
      ok: false,
      code: 'LIMIT_EXCEEDED',
      limitName: 'maxEntryPathLength',
      observed: rawPath.length,
      limit: maxLen,
      userMessage: `Path length (${rawPath.length}) exceeds safety limit (${maxLen}).`,
    };
  }
  if (CONTROL_CHAR_RE.test(rawPath)) {
    return {
      ok: false,
      code: 'UNSAFE_UNICODE_PATH',
      limitName: 'controlChars',
      observed: 'control-char',
      limit: 'none',
      userMessage: 'Path contains forbidden control or NUL characters.',
    };
  }
  if ((limits?.rejectBidiControls ?? true) && BIDI_CONTROL_RE.test(rawPath)) {
    return {
      ok: false,
      code: 'UNSAFE_UNICODE_PATH',
      limitName: 'bidiControls',
      observed: 'bidi-override',
      limit: 'none',
      userMessage: 'Path contains forbidden Unicode bidirectional override characters.',
    };
  }
  return { ok: true };
}

/**
 * Prevents integer overflow, negative offsets, and out-of-bounds buffer slices
 * when parsing untrusted binary headers (ZIP, DEX, ELF, ARSC, AXML).
 */
export function validateSafeIntegerRange(
  offset: number,
  length: number,
  totalLength: number,
  label = 'slice',
): LimitCheckResult {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    !Number.isSafeInteger(totalLength) ||
    offset < 0 ||
    length < 0 ||
    totalLength < 0
  ) {
    return {
      ok: false,
      code: 'INTEGER_OVERFLOW_OR_OOB',
      limitName: `${label}.range`,
      observed: `${offset}+${length}`,
      limit: totalLength,
      userMessage: `Invalid binary offset or length detected in ${label}.`,
    };
  }
  if (offset > totalLength || length > totalLength - offset) {
    return {
      ok: false,
      code: 'INTEGER_OVERFLOW_OR_OOB',
      limitName: `${label}.bounds`,
      observed: offset + length,
      limit: totalLength,
      userMessage: `Binary ${label} extends beyond buffer bounds (${totalLength} bytes).`,
    };
  }
  return { ok: true };
}

export function validateBoundedNesting(depth: number, limits: Pick<AnalysisLimits, 'maxNestingDepth'>): LimitCheckResult {
  if (depth > limits.maxNestingDepth) {
    return {
      ok: false,
      code: 'LIMIT_EXCEEDED',
      limitName: 'maxNestingDepth',
      observed: depth,
      limit: limits.maxNestingDepth,
      userMessage: `Parser nesting depth (${depth}) exceeds the ${limits.maxNestingDepth}-level safety limit.`,
    };
  }
  return { ok: true };
}

export function validateDexCount(count: number, limits: Pick<AnalysisLimits, 'maxDexFiles'>): LimitCheckResult {
  if (count > limits.maxDexFiles) {
    return {
      ok: false,
      code: 'LIMIT_EXCEEDED',
      limitName: 'maxDexFiles',
      observed: count,
      limit: limits.maxDexFiles,
      userMessage: `Archive declares ${count} DEX files, exceeding the ${limits.maxDexFiles}-file safety limit.`,
    };
  }
  return { ok: true };
}

export function validateStringTableCount(
  count: number,
  limits: Pick<AnalysisLimits, 'maxStringTableEntries'>,
): LimitCheckResult {
  if (count > limits.maxStringTableEntries) {
    return {
      ok: false,
      code: 'LIMIT_EXCEEDED',
      limitName: 'maxStringTableEntries',
      observed: count,
      limit: limits.maxStringTableEntries,
      userMessage: `String table declares ${count.toLocaleString()} entries, exceeding the ${limits.maxStringTableEntries.toLocaleString()}-entry limit.`,
    };
  }
  return { ok: true };
}

export function validateReportByteSize(
  bytes: number,
  limits: Pick<AnalysisLimits, 'maxReportBytes'>,
): LimitCheckResult {
  if (bytes > limits.maxReportBytes) {
    return {
      ok: false,
      code: 'LIMIT_EXCEEDED',
      limitName: 'maxReportBytes',
      observed: bytes,
      limit: limits.maxReportBytes,
      userMessage: `Exported report size (${Math.ceil(bytes / (1024 * 1024))} MiB) exceeds the ${Math.floor(limits.maxReportBytes / (1024 * 1024))} MiB cap.`,
    };
  }
  return { ok: true };
}

export interface DeadlineGuard {
  check: () => LimitCheckResult;
  elapsedMs: () => number;
}

export function createDeadlineGuard(
  maxParserTimeMs: number,
  signal?: AbortSignal,
  clock: () => number = () => Date.now(),
): DeadlineGuard {
  const start = clock();
  return {
    elapsedMs: () => Math.max(0, clock() - start),
    check(): LimitCheckResult {
      if (signal?.aborted) {
        return {
          ok: false,
          code: 'OPERATION_CANCELLED',
          limitName: 'abortSignal',
          observed: 'aborted',
          limit: 'active',
          userMessage: 'Analysis operation was cancelled by the user.',
        };
      }
      const elapsed = Math.max(0, clock() - start);
      if (elapsed > maxParserTimeMs) {
        return {
          ok: false,
          code: 'PARSER_TIMEOUT',
          limitName: 'maxParserTimeMs',
          observed: elapsed,
          limit: maxParserTimeMs,
          userMessage: `Parser exceeded its ${maxParserTimeMs} ms time budget and stopped safely.`,
        };
      }
      return { ok: true };
    },
  };
}

export interface BoundedLogSliceResult {
  lines: string[];
  truncatedLineCount: number;
  droppedExcessLines: number;
  cancelled: boolean;
  limitReached: boolean;
}

/**
 * Splits untrusted log text safely with bounded line count and per-line length
 * so huge or single-line minified hostile files cannot freeze or OOM the UI.
 */
export function sliceBoundedLogLines(
  rawText: string,
  limits: Pick<AnalysisLimits, 'maxLogLines' | 'maxLogLineLength'>,
  signal?: AbortSignal,
): BoundedLogSliceResult {
  const lines: string[] = [];
  let truncatedLineCount = 0;
  let droppedExcessLines = 0;
  let cursor = 0;
  const total = rawText.length;

  while (cursor <= total) {
    if ((lines.length & 255) === 0 && signal?.aborted) {
      return {
        lines,
        truncatedLineCount,
        droppedExcessLines,
        cancelled: true,
        limitReached: false,
      };
    }

    const nextNl = rawText.indexOf('\n', cursor);
    const end = nextNl === -1 ? total : nextNl;
    if (lines.length >= limits.maxLogLines) {
      // Count remaining non-empty boundaries without allocating unbounded strings.
      let remaining = 1;
      let scan = nextNl === -1 ? total : nextNl + 1;
      while (scan < total) {
        const nl = rawText.indexOf('\n', scan);
        remaining++;
        if (nl === -1) break;
        scan = nl + 1;
      }
      droppedExcessLines += remaining;
      return {
        lines,
        truncatedLineCount,
        droppedExcessLines,
        cancelled: false,
        limitReached: true,
      };
    }

    const lineLen = end - cursor;
    let slice: string;
    if (lineLen > limits.maxLogLineLength) {
      slice = rawText.slice(cursor, cursor + limits.maxLogLineLength);
      truncatedLineCount++;
    } else {
      slice = rawText.slice(cursor, end);
    }
    if (slice.endsWith('\r')) {
      slice = slice.slice(0, -1);
    }
    lines.push(slice);

    if (nextNl === -1) break;
    cursor = nextNl + 1;
  }

  return {
    lines,
    truncatedLineCount,
    droppedExcessLines,
    cancelled: false,
    limitReached: false,
  };
}

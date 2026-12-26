import type { RuntimeSessionSummary } from '../../core/models';
import {
  MAX_EMULATOR_LOG_BUFFER_SIZE,
  type EmulatorBackendEngine,
  type EmulatorLogLevel,
  type EmulatorLogcatEntry,
} from './emulatorContracts';

export const EMULATOR_LOG_LEVELS: ReadonlyArray<EmulatorLogLevel> = ['V', 'D', 'I', 'W', 'E', 'F'];

const LOG_LEVEL_RANK: Readonly<Record<EmulatorLogLevel, number>> = {
  V: 0,
  D: 1,
  I: 2,
  W: 3,
  E: 4,
  F: 5,
};

/**
 * Defense-in-depth client-side secret redaction for incoming logcat lines.
 * Preserves Java/Kotlin stack frames while masking bearer tokens, JWTs,
 * cookies, authorization headers, and key=value secret assignments.
 */
export function redactEmulatorLogMessage(raw: string): { text: string; redacted: boolean } {
  const input = String(raw ?? '');
  const sanitized = input
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED_JWT]')
    .replace(
      /(password|passwd|secret|token|apikey|api_key|authorization|cookie)\s*[:=]\s*("[^"]*"|'[^']*'|\S+)/gi,
      '$1=[REDACTED]',
    )
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
  return { text: sanitized, redacted: sanitized !== input };
}

export interface LogcatBufferStats {
  size: number;
  maxSize: number;
  latestSeq: number;
  droppedCount: number;
  redactionCount: number;
  crashLineCount: number;
}

/**
 * Bounded sequence-deduplicated ring buffer for live emulator logcat entries.
 * Prevents unbounded memory growth during long debugging sessions.
 */
export function createLogcatRingBuffer(maxSize = MAX_EMULATOR_LOG_BUFFER_SIZE) {
  const cap = Math.max(10, Math.floor(maxSize));
  const entries: EmulatorLogcatEntry[] = [];
  const seenSeqs = new Set<number>();
  let latestSeq = 0;
  let droppedCount = 0;
  let redactionCount = 0;
  let crashLineCount = 0;

  function pushOne(raw: EmulatorLogcatEntry): boolean {
    if (!Number.isFinite(raw.seq) || seenSeqs.has(raw.seq)) return false;
    const red = redactEmulatorLogMessage(raw.message);
    const entry: EmulatorLogcatEntry = {
      ...raw,
      message: red.text,
      redacted: raw.redacted || red.redacted,
    };
    seenSeqs.add(entry.seq);
    if (entry.seq > latestSeq) latestSeq = entry.seq;
    if (entry.redacted) redactionCount += 1;
    if (entry.isCrashLine || entry.level === 'F') crashLineCount += 1;

    entries.push(entry);
    if (entries.length > cap) {
      const removed = entries.shift();
      if (removed) {
        seenSeqs.delete(removed.seq);
        droppedCount += 1;
      }
    }
    return true;
  }

  return {
    push(entry: EmulatorLogcatEntry): boolean {
      return pushOne(entry);
    },
    pushBatch(batch: ReadonlyArray<EmulatorLogcatEntry>): number {
      let added = 0;
      const sorted = [...batch].sort((a, b) => a.seq - b.seq);
      for (const item of sorted) {
        if (pushOne(item)) added += 1;
      }
      return added;
    },
    getEntries(): EmulatorLogcatEntry[] {
      return [...entries];
    },
    getLatestSeq(): number {
      return latestSeq;
    },
    getStats(): LogcatBufferStats {
      return {
        size: entries.length,
        maxSize: cap,
        latestSeq,
        droppedCount,
        redactionCount,
        crashLineCount,
      };
    },
    clear(): void {
      entries.length = 0;
      seenSeqs.clear();
      droppedCount = 0;
      redactionCount = 0;
      crashLineCount = 0;
    },
  };
}

export interface LogcatFilterOptions {
  minLevel?: EmulatorLogLevel;
  packageName?: string | null;
  pid?: number | null;
  search?: string;
  crashesOnly?: boolean;
}

export function filterLogcatEntries(
  entries: ReadonlyArray<EmulatorLogcatEntry>,
  filter: LogcatFilterOptions = {},
): EmulatorLogcatEntry[] {
  const minRank = filter.minLevel ? LOG_LEVEL_RANK[filter.minLevel] : 0;
  const pkg = filter.packageName?.trim() || null;
  const pid = typeof filter.pid === 'number' && Number.isFinite(filter.pid) ? filter.pid : null;
  const needle = (filter.search ?? '').trim().toLowerCase();

  return entries.filter((entry) => {
    if (LOG_LEVEL_RANK[entry.level] < minRank) return false;
    if (filter.crashesOnly && !entry.isCrashLine && entry.level !== 'F') return false;
    if (pkg && entry.packageName && entry.packageName !== pkg) return false;
    if (pkg && !entry.packageName) return false;
    if (pid !== null && entry.pid !== pid) return false;
    if (needle) {
      const hay = `${entry.tag} ${entry.message} ${entry.packageName ?? ''}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export type EmulatorCrashKind = 'FATAL_EXCEPTION' | 'ANR' | 'NATIVE_CRASH';

export interface EmulatorCrashGroup {
  groupId: string;
  kind: EmulatorCrashKind;
  title: string;
  exceptionType: string;
  packageName: string | null;
  pid: number;
  count: number;
  firstSeq: number;
  lastSeq: number;
  firstSeenMs: number;
  lastSeenMs: number;
  frames: string[];
  rawLines: string[];
}

const FATAL_START_RE = /FATAL EXCEPTION:\s*(.+)/i;
const ANR_START_RE = /ANR in\s+([A-Za-z0-9_.$]+)/i;
const NATIVE_START_RE = /(SIGSEGV|SIGABRT|Fatal signal\s+\d+|backtrace:)/i;
const EXCEPTION_TYPE_RE = /^([a-zA-Z0-9_.$]+(?:Exception|Error))(?::\s*(.*))?$/;
const STACK_FRAME_RE = /^\s*(?:at\s+|#\d{2}\s+pc\s+)/;

function makeGroupKey(kind: EmulatorCrashKind, exceptionType: string, topFrame: string): string {
  return `${kind}::${exceptionType}::${topFrame}`.slice(0, 180);
}

/**
 * Parses live Android logcat entries into deduplicated crash/ANR/native-signal groups
 * with stack frames preserved for fast triage.
 */
export function groupEmulatorCrashes(
  entries: ReadonlyArray<EmulatorLogcatEntry>,
): EmulatorCrashGroup[] {
  const groups = new Map<string, EmulatorCrashGroup>();

  let i = 0;
  while (i < entries.length) {
    const entry = entries[i];
    const msg = entry.message;

    let kind: EmulatorCrashKind | null = null;
    let title = '';
    let exceptionType = 'UnknownException';
    let pkg = entry.packageName;

    const fatalMatch = FATAL_START_RE.exec(msg);
    const anrMatch = ANR_START_RE.exec(msg);
    const nativeMatch = NATIVE_START_RE.exec(msg);

    if (fatalMatch) {
      kind = 'FATAL_EXCEPTION';
      title = `FATAL EXCEPTION (${fatalMatch[1].trim()})`;
      exceptionType = 'FatalException';
    } else if (anrMatch) {
      kind = 'ANR';
      pkg = anrMatch[1].trim();
      title = `ANR in ${pkg}`;
      exceptionType = 'ApplicationNotResponding';
    } else if (nativeMatch) {
      kind = 'NATIVE_CRASH';
      exceptionType = nativeMatch[1].trim();
      title = `Native Crash (${exceptionType})`;
    }

    if (!kind) {
      i += 1;
      continue;
    }

    const rawLines = [msg];
    const frames: string[] = [];
    const firstSeq = entry.seq;
    let lastSeq = entry.seq;
    let lastSeenMs = entry.timestampMs;

    // Collect contiguous continuation lines belonging to the same PID / crash block.
    let j = i + 1;
    while (j < entries.length && rawLines.length < 30) {
      const next = entries[j];
      const sameProc = next.pid === entry.pid || next.tag === entry.tag;
      const isContinuation =
        sameProc &&
        (STACK_FRAME_RE.test(next.message) ||
          next.message.startsWith('Caused by:') ||
          next.message.startsWith('Process:') ||
          EXCEPTION_TYPE_RE.test(next.message.trim()) ||
          next.level === 'E' ||
          next.level === 'F');
      if (!isContinuation) break;
      if (FATAL_START_RE.test(next.message) || ANR_START_RE.test(next.message)) break;

      rawLines.push(next.message);
      lastSeq = next.seq;
      lastSeenMs = next.timestampMs;

      const trimmed = next.message.trim();
      const exMatch = EXCEPTION_TYPE_RE.exec(trimmed);
      if (exMatch && exceptionType === 'FatalException') {
        exceptionType = exMatch[1];
        title = exMatch[2] ? `${exMatch[1]}: ${exMatch[2].slice(0, 90)}` : exMatch[1];
      }
      if (STACK_FRAME_RE.test(next.message)) {
        frames.push(trimmed);
      }
      j += 1;
    }

    const topFrame = frames[0] ?? '';
    const key = makeGroupKey(kind, exceptionType, topFrame);
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      existing.lastSeq = lastSeq;
      existing.lastSeenMs = lastSeenMs;
    } else {
      groups.set(key, {
        groupId: `crash_${groups.size + 1}_${firstSeq}`,
        kind,
        title,
        exceptionType,
        packageName: pkg,
        pid: entry.pid,
        count: 1,
        firstSeq,
        lastSeq,
        firstSeenMs: entry.timestampMs,
        lastSeenMs,
        frames,
        rawLines,
      });
    }

    i = j;
  }

  return Array.from(groups.values()).sort((a, b) => b.lastSeenMs - a.lastSeenMs);
}

/** Builds a compatible REA RuntimeSessionSummary for attaching live emulator logcat evidence. */
export function buildRuntimeSessionSummaryFromEmulator(input: {
  projectId: string;
  sessionId: string;
  backend: EmulatorBackendEngine;
  stats: LogcatBufferStats;
  startedAtEpochMs: number;
  endedAtEpochMs?: number | null;
}): RuntimeSessionSummary {
  return {
    sessionId: `emu_log_${input.sessionId}`,
    projectId: input.projectId,
    providerId: `docker-emulator-${input.backend}`,
    providerName: input.backend === 'redroid' ? 'Redroid Docker Emulator' : 'QEMU/KVM Docker Emulator',
    state: input.endedAtEpochMs ? 'STOPPED' : 'ACTIVE',
    startedAtEpochMs: input.startedAtEpochMs,
    endedAtEpochMs: input.endedAtEpochMs ?? null,
    totalObservedEvents: input.stats.size,
    totalDroppedEvents: input.stats.droppedCount,
    redactionCount: input.stats.redactionCount,
  };
}

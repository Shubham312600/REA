import type {
  RuntimeDiagnosticFlag,
  RuntimeEvent,
  RuntimeEventCategory,
} from '../core/models';
import { sanitizeRuntimeDetail } from '../core/logger';

export interface BoundedBufferSnapshot {
  events: RuntimeEvent[];
  droppedCount: number;
  duplicateCount: number;
  redactedCount: number;
  outOfOrderCount: number;
  maxCapacity: number;
}

/**
 * Bounded, privacy-redacting, drop-accounting buffer for authorized runtime events.
 * Deduplicates duplicate event IDs and tracks timestamp disorder without silently
 * discarding overflow evidence.
 */
export function createBoundedEventBuffer(maxCapacity = 500) {
  const cap = Math.max(1, Math.min(maxCapacity, 5000));
  const events: RuntimeEvent[] = [];
  const seenIds = new Set<string>();
  let droppedCount = 0;
  let pendingDropped = 0;
  let duplicateCount = 0;
  let redactedCount = 0;
  let outOfOrderCount = 0;
  let lastMonotonic = -1;
  let lastWallClock = -1;

  return {
    push(event: RuntimeEvent): { accepted: boolean; reason?: 'DUPLICATE_ID' | 'DROPPED_OVERFLOW' } {
      if (seenIds.has(event.eventId)) {
        duplicateCount++;
        return { accepted: false, reason: 'DUPLICATE_ID' };
      }
      seenIds.add(event.eventId);

      const flags = new Set<RuntimeDiagnosticFlag>(event.diagnosticFlags);
      const clean = sanitizeRuntimeDetail(event.sanitizedDetail);
      if (clean.redacted) {
        flags.add('PRIVACY_REDACTED');
        redactedCount++;
      }

      if (lastMonotonic >= 0) {
        if (event.monotonicNanos < lastMonotonic) {
          flags.add('OUT_OF_ORDER_TIMESTAMP');
          outOfOrderCount++;
        } else if (event.wallClockEpochMs === lastWallClock) {
          flags.add('DUPLICATE_TIMESTAMP');
        }
      }
      if (event.monotonicNanos > lastMonotonic) {
        lastMonotonic = event.monotonicNanos;
      }
      lastWallClock = event.wallClockEpochMs;

      if (pendingDropped > 0) {
        flags.add('DROPPED_OVERFLOW_SUMMARY');
      }

      const normalized: RuntimeEvent = {
        ...event,
        sanitizedDetail: clean.text,
        droppedSincePrevious: event.droppedSincePrevious + pendingDropped,
        diagnosticFlags: Array.from(flags),
      };
      pendingDropped = 0;

      if (events.length >= cap) {
        // Evict oldest retained record so newest authorized evidence stays visible
        events.shift();
        droppedCount++;
        pendingDropped++;
        events.push(normalized);
        return { accepted: true, reason: 'DROPPED_OVERFLOW' };
      }

      events.push(normalized);
      return { accepted: true };
    },

    snapshot(): BoundedBufferSnapshot {
      return {
        events: [...events],
        droppedCount,
        duplicateCount,
        redactedCount,
        outOfOrderCount,
        maxCapacity: cap,
      };
    },

    clear(): void {
      events.length = 0;
      seenIds.clear();
      droppedCount = 0;
      pendingDropped = 0;
      duplicateCount = 0;
      redactedCount = 0;
      outOfOrderCount = 0;
      lastMonotonic = -1;
      lastWallClock = -1;
    },
  };
}

export interface ImportedRuntimeLogResult {
  events: RuntimeEvent[];
  parsedCount: number;
  malformedCount: number;
  droppedCount: number;
  redactedCount: number;
  cancelled: boolean;
  warnings: string[];
}

const VALID_CATEGORIES = new Set<RuntimeEventCategory>([
  'SESSION_LIFECYCLE',
  'UI_CALLBACK',
  'METHOD_TRACE',
  'EXCEPTION',
  'NETWORK_METADATA',
  'FILE_DATABASE_METADATA',
  'CUSTOM_PROBE',
]);

// Matches Android logcat threadtime format: MM-DD HH:MM:SS.mmm PID TID LEVEL TAG: message
const LOGCAT_THREADTIME_RE =
  /^(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEFA])\s+([^:]+):\s*(.*)$/;

function classifyLogcatMessage(level: string, tag: string, msg: string): {
  category: RuntimeEventCategory;
  exceptionType: string | null;
} {
  const excMatch = /\b([A-Za-z0-9_$.]*(?:Exception|Error))\b/.exec(msg);
  if (level === 'E' || level === 'F' || level === 'A' || excMatch) {
    return { category: 'EXCEPTION', exceptionType: excMatch ? excMatch[1] : null };
  }
  if (/https?:\/\/|okhttp|retrofit|socket|http\s+\d{3}/i.test(tag + ' ' + msg)) {
    return { category: 'NETWORK_METADATA', exceptionType: null };
  }
  if (/sqlite|room|database|sharedpreferences/i.test(tag + ' ' + msg)) {
    return { category: 'FILE_DATABASE_METADATA', exceptionType: null };
  }
  if (/onCreate|onStart|onResume|onPause|onStop|onClick|Activity|Fragment/i.test(tag + ' ' + msg)) {
    return { category: 'UI_CALLBACK', exceptionType: null };
  }
  return { category: 'CUSTOM_PROBE', exceptionType: null };
}

/**
 * Parses user-attached logcat (threadtime) or structured JSONL telemetry into bounded,
 * privacy-redacted RuntimeEvent records. Never invents events or parses sensitive bodies
 * unredacted. Supports AbortSignal cancellation.
 */
export function parseImportedRuntimeLog(
  rawText: string,
  options: {
    projectId: string;
    sessionId: string;
    packageName?: string;
    maxEvents?: number;
    signal?: AbortSignal;
    referenceYear?: number;
  },
): ImportedRuntimeLogResult {
  const maxEvents = options.maxEvents ?? 500;
  const year = options.referenceYear ?? new Date().getUTCFullYear();
  const buffer = createBoundedEventBuffer(maxEvents);
  const warnings: string[] = [];
  let parsedCount = 0;
  let malformedCount = 0;

  if (options.signal?.aborted) {
    return {
      events: [],
      parsedCount: 0,
      malformedCount: 0,
      droppedCount: 0,
      redactedCount: 0,
      cancelled: true,
      warnings: ['Import cancelled before reading log lines.'],
    };
  }

  const lines = rawText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if ((i & 63) === 0 && options.signal?.aborted) {
      const snap = buffer.snapshot();
      return {
        events: snap.events,
        parsedCount,
        malformedCount,
        droppedCount: snap.droppedCount,
        redactedCount: snap.redactedCount,
        cancelled: true,
        warnings: [...warnings, `Cancelled at line ${i + 1} of ${lines.length}.`],
      };
    }

    const line = lines[i].trim();
    if (!line || line.startsWith('--------- beginning of')) continue;

    // 1) Try structured JSONL probe line
    if (line.startsWith('{')) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const catRaw = typeof obj.category === 'string' ? obj.category : 'CUSTOM_PROBE';
        const category = VALID_CATEGORIES.has(catRaw as RuntimeEventCategory)
          ? (catRaw as RuntimeEventCategory)
          : 'CUSTOM_PROBE';
        const detail = typeof obj.detail === 'string'
          ? obj.detail
          : typeof obj.message === 'string'
          ? obj.message
          : typeof obj.sanitizedDetail === 'string'
          ? obj.sanitizedDetail
          : JSON.stringify(obj);
        const wallClock = typeof obj.timestampEpochMs === 'number' && Number.isFinite(obj.timestampEpochMs)
          ? obj.timestampEpochMs
          : Date.now() + i;
        const mono = typeof obj.monotonicNanos === 'number' && Number.isFinite(obj.monotonicNanos)
          ? obj.monotonicNanos
          : wallClock * 1_000_000;
        const eventId = typeof obj.eventId === 'string' && obj.eventId.trim()
          ? obj.eventId.trim()
          : `${options.sessionId}_jsonl_${i}`;

        const ev: RuntimeEvent = {
          schemaVersion: 1,
          eventId,
          sessionId: options.sessionId,
          projectId: options.projectId,
          sequenceNumber: parsedCount + 1,
          monotonicNanos: mono,
          wallClockEpochMs: wallClock,
          packageName: typeof obj.packageName === 'string' ? obj.packageName : (options.packageName ?? 'unknown.package'),
          threadName: typeof obj.threadName === 'string' ? obj.threadName : 'unknown',
          category,
          classOrComponent: typeof obj.classOrComponent === 'string' ? obj.classOrComponent : 'ImportedProbe',
          methodOrAction: typeof obj.methodOrAction === 'string' ? obj.methodOrAction : 'event',
          durationMicros: typeof obj.durationMicros === 'number' ? obj.durationMicros : null,
          exceptionType: typeof obj.exceptionType === 'string' ? obj.exceptionType : null,
          sanitizedDetail: detail,
          providerId: 'user_imported_jsonl',
          providerVersion: '1.0',
          provenance: 'OBSERVED',
          droppedSincePrevious: 0,
          diagnosticFlags: [],
          parentEventId: typeof obj.parentEventId === 'string' ? obj.parentEventId : null,
        };
        buffer.push(ev);
        parsedCount++;
        continue;
      } catch {
        malformedCount++;
        continue;
      }
    }

    // 2) Try Android logcat threadtime line
    const m = LOGCAT_THREADTIME_RE.exec(line);
    if (m) {
      const [, mo, da, hh, mm, ss, ms, pid, tid, level, tag, msg] = m;
      const wallClock = Date.UTC(year, Number(mo) - 1, Number(da), Number(hh), Number(mm), Number(ss), Number(ms));
      const { category, exceptionType } = classifyLogcatMessage(level, tag.trim(), msg);
      const ev: RuntimeEvent = {
        schemaVersion: 1,
        eventId: `${options.sessionId}_logcat_${i}`,
        sessionId: options.sessionId,
        projectId: options.projectId,
        sequenceNumber: parsedCount + 1,
        monotonicNanos: wallClock * 1_000_000,
        wallClockEpochMs: wallClock,
        packageName: options.packageName ?? `pid:${pid}`,
        threadName: `tid:${tid}`,
        category,
        classOrComponent: tag.trim().slice(0, 128),
        methodOrAction: `logcat_${level}`,
        durationMicros: null,
        exceptionType,
        sanitizedDetail: msg,
        providerId: 'user_imported_logcat',
        providerVersion: '1.0',
        provenance: 'OBSERVED',
        droppedSincePrevious: 0,
        diagnosticFlags: [],
        processName: `pid:${pid}`,
      };
      buffer.push(ev);
      parsedCount++;
      continue;
    }

    malformedCount++;
  }

  const snap = buffer.snapshot();
  if (malformedCount > 0) {
    warnings.push(`${malformedCount} unrecognized or malformed line(s) skipped safely.`);
  }
  if (snap.droppedCount > 0) {
    warnings.push(`${snap.droppedCount} older event(s) evicted to enforce ${maxEvents}-event buffer cap.`);
  }
  if (snap.outOfOrderCount > 0) {
    warnings.push(`${snap.outOfOrderCount} event(s) had out-of-order timestamps.`);
  }

  return {
    events: snap.events,
    parsedCount,
    malformedCount,
    droppedCount: snap.droppedCount,
    redactedCount: snap.redactedCount,
    cancelled: false,
    warnings,
  };
}

export interface ExceptionGroup {
  signature: string;
  exceptionType: string;
  component: string;
  count: number;
  sessionIds: string[];
  firstSeenMs: number;
  lastSeenMs: number;
  sampleDetail: string;
}

/**
 * Groups EXCEPTION runtime events by exception type and component without fabricating stack frames.
 */
export function groupExceptionsBySignature(events: RuntimeEvent[]): ExceptionGroup[] {
  const groups = new Map<string, ExceptionGroup>();
  for (const ev of events) {
    if (ev.category !== 'EXCEPTION') continue;
    const excType = ev.exceptionType || 'UnspecifiedException';
    const sig = `${excType}::${ev.classOrComponent}`;
    const existing = groups.get(sig);
    if (!existing) {
      groups.set(sig, {
        signature: sig,
        exceptionType: excType,
        component: ev.classOrComponent,
        count: 1,
        sessionIds: [ev.sessionId],
        firstSeenMs: ev.wallClockEpochMs,
        lastSeenMs: ev.wallClockEpochMs,
        sampleDetail: sanitizeRuntimeDetail(ev.sanitizedDetail).text,
      });
    } else {
      existing.count++;
      if (!existing.sessionIds.includes(ev.sessionId)) {
        existing.sessionIds.push(ev.sessionId);
      }
      if (ev.wallClockEpochMs < existing.firstSeenMs) existing.firstSeenMs = ev.wallClockEpochMs;
      if (ev.wallClockEpochMs > existing.lastSeenMs) existing.lastSeenMs = ev.wallClockEpochMs;
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.count - a.count);
}

export interface SessionComparisonReport {
  sessionATotal: number;
  sessionBTotal: number;
  categoryDeltas: Record<RuntimeEventCategory, number>;
  newExceptionSignaturesInB: string[];
  droppedEventsInA: number;
  droppedEventsInB: number;
  coverageCaveat: string;
}

/**
 * Compares two recorded runtime sessions purely from observed events.
 */
export function compareRuntimeSessions(
  sessionA: RuntimeEvent[],
  sessionB: RuntimeEvent[],
): SessionComparisonReport {
  const categories: RuntimeEventCategory[] = [
    'SESSION_LIFECYCLE',
    'UI_CALLBACK',
    'METHOD_TRACE',
    'EXCEPTION',
    'NETWORK_METADATA',
    'FILE_DATABASE_METADATA',
    'CUSTOM_PROBE',
  ];
  const categoryDeltas = Object.fromEntries(categories.map((c) => [c, 0])) as Record<RuntimeEventCategory, number>;
  for (const ev of sessionA) categoryDeltas[ev.category] -= 1;
  for (const ev of sessionB) categoryDeltas[ev.category] += 1;

  const excA = new Set(groupExceptionsBySignature(sessionA).map((g) => g.signature));
  const newExceptionSignaturesInB = groupExceptionsBySignature(sessionB)
    .map((g) => g.signature)
    .filter((sig) => !excA.has(sig));

  const droppedEventsInA = sessionA.reduce((sum, e) => sum + e.droppedSincePrevious, 0);
  const droppedEventsInB = sessionB.reduce((sum, e) => sum + e.droppedSincePrevious, 0);

  return {
    sessionATotal: sessionA.length,
    sessionBTotal: sessionB.length,
    categoryDeltas,
    newExceptionSignaturesInB,
    droppedEventsInA,
    droppedEventsInB,
    coverageCaveat:
      'Observed only within the recorded sessions above; absence of an event does not prove a code path cannot execute.',
  };
}

import { sanitizeRuntimeDetail } from '../../core/logger';
import type { RuntimeEvent } from '../../core/models';

export const COMPANION_PROTOCOL_VERSION = 1;
export const DEFAULT_PAIRING_TTL_MS = 120_000; // 2 minutes
export const MAX_PAIRING_ATTEMPTS = 5;

export type CompanionFailureCode =
  | 'COMPANION_ABSENT'
  | 'PAIRING_EXPIRED'
  | 'PAIRING_REPLAYED'
  | 'AUTH_FAILED'
  | 'PROTOCOL_MISMATCH'
  | 'TARGET_MISMATCH'
  | 'QUOTA_REACHED'
  | 'SESSION_STOPPED'
  | 'LOCKED_OUT';

export type CompanionSessionState =
  | 'DISCONNECTED'
  | 'PAIRING'
  | 'PAIRED'
  | 'ACTIVE'
  | 'STOPPED'
  | 'ERROR';

export type CompanionResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: CompanionFailureCode; message: string };

export interface PairingChallenge {
  challengeId: string;
  pairingCode: string;
  nonce: string;
  protocolVersion: number;
  targetPackageName: string;
  targetVersionCode: number | null;
  createdAtEpochMs: number;
  expiresAtEpochMs: number;
  maxAttempts: number;
  attemptsUsed: number;
  consumed: boolean;
}

export interface PairingResponseInput {
  pairingCode: string;
  nonce: string;
  protocolVersion: number;
  targetPackageName: string;
  targetVersionCode: number | null;
  companionId: string;
  allowedCategories: string[];
}

export interface PairedCompanionSession {
  sessionId: string;
  companionId: string;
  protocolVersion: number;
  targetPackageName: string;
  targetVersionCode: number | null;
  allowedCategories: string[];
  state: CompanionSessionState;
  pairedAtEpochMs: number;
  startedAtEpochMs: number | null;
  stoppedAtEpochMs: number | null;
  lastSequenceNumber: number;
  acceptedCount: number;
  duplicateCount: number;
  rejectedCount: number;
  redactedCount: number;
  maxEvents: number;
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function randomSixDigitCode(): string {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return String(buf[0] % 1_000_000).padStart(6, '0');
}

function constantTimeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function createPairingChallenge(options: {
  targetPackageName: string;
  targetVersionCode?: number | null;
  ttlMs?: number;
  clock?: () => number;
}): PairingChallenge {
  const now = (options.clock ?? (() => Date.now()))();
  const ttlMs = Math.max(10_000, Math.min(options.ttlMs ?? DEFAULT_PAIRING_TTL_MS, 5 * 60_000));
  return {
    challengeId: `pair_${randomHex(6)}`,
    pairingCode: randomSixDigitCode(),
    nonce: randomHex(16),
    protocolVersion: COMPANION_PROTOCOL_VERSION,
    targetPackageName: options.targetPackageName.trim(),
    targetVersionCode: options.targetVersionCode ?? null,
    createdAtEpochMs: now,
    expiresAtEpochMs: now + ttlMs,
    maxAttempts: MAX_PAIRING_ATTEMPTS,
    attemptsUsed: 0,
    consumed: false,
  };
}

/**
 * Verifies a one-time Companion pairing response. Enforces protocol version,
 * expiry, anti-replay nonce consumption, failed-attempt lockout, and exact
 * target package binding. Mutates challenge attempt/consumed counters cleanly.
 */
export function verifyPairingResponse(
  challenge: PairingChallenge,
  response: PairingResponseInput,
  options: { maxEvents?: number; clock?: () => number } = {},
): CompanionResult<PairedCompanionSession> {
  const now = (options.clock ?? (() => Date.now()))();

  if (challenge.consumed) {
    return {
      ok: false,
      code: 'PAIRING_REPLAYED',
      message: 'Pairing challenge was already used and cannot be replayed.',
    };
  }
  if (challenge.attemptsUsed >= challenge.maxAttempts) {
    return {
      ok: false,
      code: 'LOCKED_OUT',
      message: 'Maximum pairing attempts exceeded; generate a fresh pairing code.',
    };
  }
  if (now >= challenge.expiresAtEpochMs) {
    return {
      ok: false,
      code: 'PAIRING_EXPIRED',
      message: 'Pairing code expired; generate a new code to connect.',
    };
  }
  if (response.protocolVersion !== challenge.protocolVersion) {
    challenge.attemptsUsed++;
    return {
      ok: false,
      code: 'PROTOCOL_MISMATCH',
      message: `Companion protocol v${response.protocolVersion} does not match expected v${challenge.protocolVersion}.`,
    };
  }

  challenge.attemptsUsed++;

  const codeOk = constantTimeStringEqual(
    String(response.pairingCode ?? '').trim(),
    challenge.pairingCode,
  );
  const nonceOk = constantTimeStringEqual(
    String(response.nonce ?? '').trim(),
    challenge.nonce,
  );
  if (!codeOk || !nonceOk) {
    return {
      ok: false,
      code: 'AUTH_FAILED',
      message: 'Pairing code or one-time challenge nonce verification failed.',
    };
  }

  if (response.targetPackageName.trim() !== challenge.targetPackageName) {
    return {
      ok: false,
      code: 'TARGET_MISMATCH',
      message: `Companion target package "${response.targetPackageName}" does not match bound target "${challenge.targetPackageName}".`,
    };
  }
  if (
    challenge.targetVersionCode !== null &&
    response.targetVersionCode !== null &&
    response.targetVersionCode !== challenge.targetVersionCode
  ) {
    return {
      ok: false,
      code: 'TARGET_MISMATCH',
      message: `Companion target versionCode (${response.targetVersionCode}) does not match bound version (${challenge.targetVersionCode}).`,
    };
  }

  challenge.consumed = true;

  return {
    ok: true,
    data: {
      sessionId: `cmp_${randomHex(8)}`,
      companionId: response.companionId.trim().slice(0, 80) || 'companion-device',
      protocolVersion: challenge.protocolVersion,
      targetPackageName: challenge.targetPackageName,
      targetVersionCode: challenge.targetVersionCode,
      allowedCategories: Array.from(new Set(response.allowedCategories)),
      state: 'PAIRED',
      pairedAtEpochMs: now,
      startedAtEpochMs: null,
      stoppedAtEpochMs: null,
      lastSequenceNumber: 0,
      acceptedCount: 0,
      duplicateCount: 0,
      rejectedCount: 0,
      redactedCount: 0,
      maxEvents: Math.max(1, Math.min(options.maxEvents ?? 1000, 10_000)),
    },
  };
}

/**
 * Stateful Companion session guard enforcing explicit start/stop, target-package
 * scoping, replay/duplicate suppression across reconnects, sequence tracking,
 * payload redaction, and hard event quotas.
 */
export function createCompanionSessionGuard(
  session: PairedCompanionSession,
  clock: () => number = () => Date.now(),
) {
  const seenEventIds = new Set<string>();
  const events: RuntimeEvent[] = [];

  return {
    getSession: (): PairedCompanionSession => ({
      ...session,
      allowedCategories: [...session.allowedCategories],
    }),
    getEvents: (): RuntimeEvent[] => [...events],

    start(): CompanionResult<PairedCompanionSession> {
      if (session.state !== 'PAIRED') {
        return {
          ok: false,
          code: 'SESSION_STOPPED',
          message: `Cannot start Companion session from state ${session.state}.`,
        };
      }
      session.state = 'ACTIVE';
      session.startedAtEpochMs = clock();
      return { ok: true, data: this.getSession() };
    },

    stop(): CompanionResult<PairedCompanionSession> {
      if (session.state === 'STOPPED') {
        return { ok: true, data: this.getSession() };
      }
      session.state = 'STOPPED';
      session.stoppedAtEpochMs = clock();
      return { ok: true, data: this.getSession() };
    },

    ingestEvent(
      event: RuntimeEvent,
    ): CompanionResult<{ deduplicated: boolean; event?: RuntimeEvent }> {
      if (session.state !== 'ACTIVE') {
        session.rejectedCount++;
        return {
          ok: false,
          code: 'SESSION_STOPPED',
          message: 'Companion session is not active; event writes are blocked.',
        };
      }
      if (event.sessionId !== session.sessionId) {
        session.rejectedCount++;
        return {
          ok: false,
          code: 'AUTH_FAILED',
          message: 'Event sessionId does not match the paired Companion session.',
        };
      }
      if (event.packageName !== session.targetPackageName) {
        session.rejectedCount++;
        return {
          ok: false,
          code: 'TARGET_MISMATCH',
          message: `Rejected event for unauthorized package "${event.packageName}".`,
        };
      }
      if (seenEventIds.has(event.eventId)) {
        session.duplicateCount++;
        return { ok: true, data: { deduplicated: true } };
      }
      if (events.length >= session.maxEvents) {
        session.rejectedCount++;
        return {
          ok: false,
          code: 'QUOTA_REACHED',
          message: `Companion session quota (${session.maxEvents} events) reached.`,
        };
      }

      const clean = sanitizeRuntimeDetail(event.sanitizedDetail);
      if (clean.redacted) {
        session.redactedCount++;
      }

      const normalized: RuntimeEvent = {
        ...event,
        sanitizedDetail: clean.text,
        evidenceOrigin: 'DEVICE_COMPANION',
        confidence: 'HIGH',
        diagnosticFlags: clean.redacted
          ? Array.from(new Set([...event.diagnosticFlags, 'PRIVACY_REDACTED']))
          : event.diagnosticFlags,
      };

      seenEventIds.add(normalized.eventId);
      if (normalized.sequenceNumber > session.lastSequenceNumber) {
        session.lastSequenceNumber = normalized.sequenceNumber;
      }
      session.acceptedCount++;
      events.push(normalized);
      return { ok: true, data: { deduplicated: false, event: normalized } };
    },
  };
}

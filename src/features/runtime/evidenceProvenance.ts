import type { EvidenceOrigin, RuntimeEvent } from '../../core/models';

export interface EvidenceOriginMetadata {
  label: string;
  shortLabel: string;
  tone: 'ready' | 'info' | 'secondary' | 'caution' | 'error';
  description: string;
  isLiveTargetEvidence: boolean;
  isDemoOrFixture: boolean;
}

export const EVIDENCE_ORIGIN_META: Record<EvidenceOrigin, EvidenceOriginMetadata> = {
  DEVICE_COMPANION: {
    label: 'Device Companion (Observed)',
    shortLabel: 'DEVICE COMPANION',
    tone: 'ready',
    description: 'Observed from an explicitly paired and authenticated Android companion session.',
    isLiveTargetEvidence: true,
    isDemoOrFixture: false,
  },
  IMPORTED_LOG: {
    label: 'Imported Log File',
    shortLabel: 'IMPORTED LOG',
    tone: 'info',
    description: 'Parsed from a user-supplied log file with SHA-256 hash and line references; not live capture.',
    isLiveTargetEvidence: false,
    isDemoOrFixture: false,
  },
  STATIC_ANALYSIS: {
    label: 'Static Analysis (Inferred)',
    shortLabel: 'STATIC ANALYSIS',
    tone: 'secondary',
    description: 'Inferred from APK bytes only; never proof of runtime execution.',
    isLiveTargetEvidence: false,
    isDemoOrFixture: false,
  },
  REA_SELF_TEST: {
    label: 'REA Self-Test (Local)',
    shortLabel: 'REA SELF-TEST',
    tone: 'caution',
    description: 'REA tested its own browser sandbox, not your imported target APK.',
    isLiveTargetEvidence: false,
    isDemoOrFixture: true,
  },
  SYNTHETIC_FIXTURE: {
    label: 'Synthetic Fixture (Demo)',
    shortLabel: 'SYNTHETIC FIXTURE',
    tone: 'caution',
    description: 'Deterministic demo or unit-test fixture data; never observed target evidence.',
    isLiveTargetEvidence: false,
    isDemoOrFixture: true,
  },
};

export const NO_LIVE_PROVIDER_MESSAGE = 'No live runtime provider connected';

/**
 * Classifies any RuntimeEvent (including legacy records without evidenceOrigin)
 * into a strict, non-deceptive EvidenceOrigin. Self-test or unknown providers
 * can never masquerade as DEVICE_COMPANION evidence.
 */
export function resolveEventOrigin(event: Pick<RuntimeEvent, 'evidenceOrigin' | 'providerId'>): EvidenceOrigin {
  if (event.evidenceOrigin) {
    return event.evidenceOrigin;
  }
  const pid = (event.providerId ?? '').toLowerCase();
  if (pid === 'sandbox-self-test-demo' || pid.includes('self-test') || pid.includes('self_test')) {
    return 'REA_SELF_TEST';
  }
  if (pid.startsWith('user_imported_')) {
    return 'IMPORTED_LOG';
  }
  if (pid.startsWith('companion_') || pid.startsWith('authorized_companion_')) {
    return 'DEVICE_COMPANION';
  }
  return 'SYNTHETIC_FIXTURE';
}

export interface CompanionProviderStatus {
  providerId: string | null;
  sessionId: string | null;
  lastHeartbeatEpochMs: number | null;
  nowEpochMs?: number;
  maxStaleMs?: number;
}

/**
 * Returns true ONLY when an authorized companion provider has an active session
 * and a fresh heartbeat. Never returns true for browser self-test demos.
 */
export function isLiveProviderConnected(status: CompanionProviderStatus | null | undefined): boolean {
  if (!status || !status.providerId || !status.sessionId || !status.lastHeartbeatEpochMs) {
    return false;
  }
  const pid = status.providerId.toLowerCase();
  if (pid.includes('self-test') || pid.includes('demo') || pid.includes('fixture')) {
    return false;
  }
  const now = status.nowEpochMs ?? Date.now();
  const maxStale = status.maxStaleMs ?? 15_000;
  return status.lastHeartbeatEpochMs <= now + 5_000 && now - status.lastHeartbeatEpochMs <= maxStale;
}

export interface EvidenceCountsByOrigin {
  DEVICE_COMPANION: number;
  IMPORTED_LOG: number;
  STATIC_ANALYSIS: number;
  REA_SELF_TEST: number;
  SYNTHETIC_FIXTURE: number;
}

export function countEventsByOrigin(events: readonly Pick<RuntimeEvent, 'evidenceOrigin' | 'providerId'>[]): EvidenceCountsByOrigin {
  const counts: EvidenceCountsByOrigin = {
    DEVICE_COMPANION: 0,
    IMPORTED_LOG: 0,
    STATIC_ANALYSIS: 0,
    REA_SELF_TEST: 0,
    SYNTHETIC_FIXTURE: 0,
  };
  for (const ev of events) {
    counts[resolveEventOrigin(ev)] += 1;
  }
  return counts;
}

/**
 * Evidence provenance classification, anti-spoofing guards, and local-only
 * redacted evidence export builders for the Local Android Execution Engine.
 *
 * Aligns strictly with existing EvidenceOrigin (src/core/models.ts) and
 * ActualExecutionEvidenceOrigin (src/features/install/actualExecutionErrors.ts)
 * without altering either existing union.
 */

import type { EvidenceOrigin } from '../../core/models';
import type { ActualExecutionEvidenceOrigin } from '../install/actualExecutionErrors';
import {
  EXECUTION_EVIDENCE_TYPES,
  type ExecutionEvidenceType,
  type ExecutionProviderId,
} from './executionContracts';
import { redactLocalExecutionText } from './executionRedaction';

export interface LocalEvidenceMeta {
  type: ExecutionEvidenceType;
  label: string;
  shortLabel: string;
  description: string;
  isObservedLive: boolean;
  isStaticOrInferred: boolean;
  isFixture: boolean;
  legacyEvidenceOrigin: EvidenceOrigin;
  actualExecutionOrigin: ActualExecutionEvidenceOrigin;
}

export const LOCAL_EVIDENCE_META: Readonly<Record<ExecutionEvidenceType, LocalEvidenceMeta>> = {
  OBSERVED_DEVICE: {
    type: 'OBSERVED_DEVICE',
    label: 'Observed on Device',
    shortLabel: 'DEVICE',
    description: 'Directly observed from Android OS APIs, PackageInstaller, Diagnostics, or MediaProjection on this phone.',
    isObservedLive: true,
    isStaticOrInferred: false,
    isFixture: false,
    legacyEvidenceOrigin: 'DEVICE_COMPANION',
    actualExecutionOrigin: 'OBSERVED_DEVICE',
  },
  OBSERVED_TARGET_APP: {
    type: 'OBSERVED_TARGET_APP',
    label: 'Observed Target App',
    shortLabel: 'TARGET APP',
    description: 'Directly observed from the selected running target package via permitted Accessibility or log APIs.',
    isObservedLive: true,
    isStaticOrInferred: false,
    isFixture: false,
    legacyEvidenceOrigin: 'DEVICE_COMPANION',
    actualExecutionOrigin: 'OBSERVED_DEVICE',
  },
  USER_IMPORTED: {
    type: 'USER_IMPORTED',
    label: 'User Imported',
    shortLabel: 'IMPORTED',
    description: 'Supplied by the user (APK file, log export, or external artifact); not captured live by REA.',
    isObservedLive: false,
    isStaticOrInferred: false,
    isFixture: false,
    legacyEvidenceOrigin: 'IMPORTED_LOG',
    actualExecutionOrigin: 'UNAVAILABLE',
  },
  STATIC_ANALYSIS: {
    type: 'STATIC_ANALYSIS',
    label: 'Static Analysis',
    shortLabel: 'STATIC',
    description: 'Derived from APK bytes, manifest, resources, or reconstructed XML preview; never proof of runtime execution.',
    isObservedLive: false,
    isStaticOrInferred: true,
    isFixture: false,
    legacyEvidenceOrigin: 'STATIC_ANALYSIS',
    actualExecutionOrigin: 'STATIC_ANALYSIS',
  },
  TEST_FIXTURE: {
    type: 'TEST_FIXTURE',
    label: 'Test Fixture',
    shortLabel: 'FIXTURE',
    description: 'Deterministic unit-test or Testing Lab fixture; never observed device evidence.',
    isObservedLive: false,
    isStaticOrInferred: false,
    isFixture: true,
    legacyEvidenceOrigin: 'SYNTHETIC_FIXTURE',
    actualExecutionOrigin: 'UNAVAILABLE',
  },
  INFERRED: {
    type: 'INFERRED',
    label: 'Inferred',
    shortLabel: 'INFERRED',
    description: 'Estimated or derived heuristic; not directly observed on the device.',
    isObservedLive: false,
    isStaticOrInferred: true,
    isFixture: false,
    legacyEvidenceOrigin: 'STATIC_ANALYSIS',
    actualExecutionOrigin: 'STATIC_ANALYSIS',
  },
  UNAVAILABLE: {
    type: 'UNAVAILABLE',
    label: 'Unavailable',
    shortLabel: 'UNAVAILABLE',
    description: 'Evidence could not be collected due to missing permission, platform limit, or inactive service.',
    isObservedLive: false,
    isStaticOrInferred: false,
    isFixture: false,
    legacyEvidenceOrigin: 'STATIC_ANALYSIS',
    actualExecutionOrigin: 'UNAVAILABLE',
  },
};

export function mapToLegacyEvidenceOrigin(type: ExecutionEvidenceType): EvidenceOrigin {
  return LOCAL_EVIDENCE_META[type].legacyEvidenceOrigin;
}

export function mapToActualExecutionOrigin(
  type: ExecutionEvidenceType,
): ActualExecutionEvidenceOrigin {
  return LOCAL_EVIDENCE_META[type].actualExecutionOrigin;
}

/** Returns true strictly for live device or live target-app evidence. */
export function isLiveObservedEvidence(type: ExecutionEvidenceType): boolean {
  return LOCAL_EVIDENCE_META[type].isObservedLive;
}

/**
 * Anti-spoofing guard: refuses to promote static analysis, fixtures, inferred values,
 * user imports, or unavailable records into OBSERVED_DEVICE or OBSERVED_TARGET_APP.
 */
export function resolveTruthfulEvidenceType(
  sourceType: ExecutionEvidenceType,
  claimedType: ExecutionEvidenceType = sourceType,
): ExecutionEvidenceType {
  if (!isLiveObservedEvidence(sourceType) && isLiveObservedEvidence(claimedType)) {
    return sourceType;
  }
  return claimedType;
}

export interface LocalEvidenceItem {
  id: string;
  sessionId: string | null;
  targetPackage: string | null;
  provider: ExecutionProviderId | null;
  evidenceType: ExecutionEvidenceType;
  kind: 'install' | 'launch' | 'screenshot' | 'accessibility' | 'log' | 'diagnostic' | 'preflight' | 'test_step';
  summary: string;
  detail: string;
  sha256Hex: string | null;
  byteSize: number | null;
  redacted: boolean;
  redactionCount: number;
  createdAtMs: number;
}

const SHA256_RE = /^[0-9a-f]{64}$/i;

export function createLocalEvidenceItem(input: {
  id: string;
  sessionId?: string | null;
  targetPackage?: string | null;
  provider?: ExecutionProviderId | null;
  sourceType: ExecutionEvidenceType;
  claimedType?: ExecutionEvidenceType;
  kind: LocalEvidenceItem['kind'];
  summary: string;
  detail?: string;
  sha256Hex?: string | null;
  byteSize?: number | null;
  createdAtMs?: number;
}): LocalEvidenceItem {
  const safeSummary = redactLocalExecutionText(input.summary, { maxLength: 240 });
  const safeDetail = redactLocalExecutionText(input.detail ?? '', { maxLength: 1024 });
  const cleanHash =
    input.sha256Hex && SHA256_RE.test(input.sha256Hex.trim())
      ? input.sha256Hex.trim().toLowerCase()
      : null;

  return {
    id: input.id.trim() || `ev_${input.createdAtMs ?? Date.now()}`,
    sessionId: input.sessionId?.trim() || null,
    targetPackage: input.targetPackage?.trim() || null,
    provider: input.provider ?? null,
    evidenceType: resolveTruthfulEvidenceType(input.sourceType, input.claimedType),
    kind: input.kind,
    summary: safeSummary.text,
    detail: safeDetail.text,
    sha256Hex: cleanHash,
    byteSize:
      typeof input.byteSize === 'number' && Number.isFinite(input.byteSize) && input.byteSize >= 0
        ? Math.floor(input.byteSize)
        : null,
    redacted: safeSummary.redacted || safeDetail.redacted,
    redactionCount: safeSummary.redactionCount + safeDetail.redactionCount,
    createdAtMs: input.createdAtMs ?? Date.now(),
  };
}

export type EvidenceCountsByType = Record<ExecutionEvidenceType, number>;

export function countEvidenceByType(
  items: ReadonlyArray<Pick<LocalEvidenceItem, 'evidenceType'>>,
): EvidenceCountsByType {
  const counts: EvidenceCountsByType = {
    OBSERVED_DEVICE: 0,
    OBSERVED_TARGET_APP: 0,
    USER_IMPORTED: 0,
    STATIC_ANALYSIS: 0,
    TEST_FIXTURE: 0,
    INFERRED: 0,
    UNAVAILABLE: 0,
  };
  for (const item of items) {
    if ((EXECUTION_EVIDENCE_TYPES as ReadonlyArray<string>).includes(item.evidenceType)) {
      counts[item.evidenceType] += 1;
    }
  }
  return counts;
}

export const MAX_EXPORT_EVIDENCE_ITEMS = 500;

export interface LocalEvidenceExportBundle {
  schemaVersion: 1;
  exportedAtIso: string;
  localOnly: true;
  uploadedToCloud: false;
  truncated: boolean;
  totalSourceItems: number;
  includedItems: number;
  totalRedactions: number;
  countsByType: EvidenceCountsByType;
  items: LocalEvidenceItem[];
}

/**
 * Builds an inspectable, local-only, redacted evidence export bundle capped
 * strictly in item count so exports cannot exhaust memory or upload silently.
 */
export function buildBoundedEvidenceExport(
  items: ReadonlyArray<LocalEvidenceItem>,
  options: { maxItems?: number; exportedAtMs?: number } = {},
): LocalEvidenceExportBundle {
  const cap = Math.max(1, Math.min(MAX_EXPORT_EVIDENCE_ITEMS, Math.floor(options.maxItems ?? MAX_EXPORT_EVIDENCE_ITEMS)));
  const sliced = items.slice(0, cap).map((item) => {
    const safeSummary = redactLocalExecutionText(item.summary, { maxLength: 240 });
    const safeDetail = redactLocalExecutionText(item.detail, { maxLength: 1024 });
    return {
      ...item,
      summary: safeSummary.text,
      detail: safeDetail.text,
      redacted: item.redacted || safeSummary.redacted || safeDetail.redacted,
      redactionCount: item.redactionCount + safeSummary.redactionCount + safeDetail.redactionCount,
    };
  });
  const totalRedactions = sliced.reduce((acc, item) => acc + item.redactionCount, 0);
  return {
    schemaVersion: 1,
    exportedAtIso: new Date(options.exportedAtMs ?? Date.now()).toISOString(),
    localOnly: true,
    uploadedToCloud: false,
    truncated: items.length > sliced.length,
    totalSourceItems: items.length,
    includedItems: sliced.length,
    totalRedactions,
    countsByType: countEvidenceByType(sliced),
    items: sliced,
  };
}

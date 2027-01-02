/**
 * Reference contract for the isolated host rebuild service (Master Plan Phase 8 / P1-02).
 * Defines explicit allowlisted operations, strict job state transitions, pinned toolchain
 * metadata, and secret-free job records. No signing keys or shell commands are permitted.
 */

export const REBUILD_OPERATIONS = [
  'READ_ONLY_ANALYSIS',
  'RESOURCE_EDIT',
  'MANIFEST_EDIT',
  'SMALI_DEX_EDIT',
  'REPACKAGE',
  'RESIGN',
  'SPLIT_PROCESSING',
] as const;

export type RebuildOperation = (typeof REBUILD_OPERATIONS)[number];

export const REBUILD_JOB_STATES = [
  'QUEUED',
  'VALIDATING',
  'PREPARING',
  'BUILDING',
  'ALIGNING',
  'SIGNING',
  'VERIFYING',
  'READY',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'DEAD_LETTER',
] as const;

export type RebuildJobState = (typeof REBUILD_JOB_STATES)[number];

export const TERMINAL_JOB_STATES = new Set<RebuildJobState>([
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'DEAD_LETTER',
]);

export const ALLOWED_JOB_TRANSITIONS: Record<RebuildJobState, ReadonlyArray<RebuildJobState>> = {
  QUEUED: ['VALIDATING', 'CANCELLED', 'FAILED', 'DEAD_LETTER'],
  VALIDATING: ['PREPARING', 'QUEUED', 'CANCELLED', 'FAILED', 'DEAD_LETTER'],
  PREPARING: ['BUILDING', 'QUEUED', 'CANCELLED', 'FAILED', 'DEAD_LETTER'],
  BUILDING: ['ALIGNING', 'QUEUED', 'CANCELLED', 'FAILED', 'DEAD_LETTER'],
  ALIGNING: ['SIGNING', 'QUEUED', 'CANCELLED', 'FAILED', 'DEAD_LETTER'],
  SIGNING: ['VERIFYING', 'QUEUED', 'CANCELLED', 'FAILED', 'DEAD_LETTER'],
  VERIFYING: ['READY', 'QUEUED', 'CANCELLED', 'FAILED', 'DEAD_LETTER'],
  READY: ['EXPIRED'],
  FAILED: ['QUEUED'],
  CANCELLED: [],
  EXPIRED: [],
  DEAD_LETTER: ['QUEUED'],
};

export interface PinnedToolchainInfo {
  profileId: string;
  aapt2Version: string | null;
  baksmaliVersion: string | null;
  zipalignVersion: string | null;
  apksignerVersion: string | null;
  jdkVersion: string | null;
  deployed: boolean;
}

export interface TransformationEntry {
  operation: RebuildOperation;
  targetPath: string;
  contentSha256: string;
  byteLength: number;
}

export interface RebuildJobSubmission {
  ownerId: string;
  projectId: string;
  sourceApkSha256: string;
  operations: RebuildOperation[];
  transformations: TransformationEntry[];
  signingProfileId: string;
  maxRetries?: number;
  ttlMs?: number;
  externalBuildId?: string;
  correlationId?: string;
  callbackUrl?: string;
  overlayArtifactId?: string;
  overlayManifestSha256?: string;
  edits?: Array<Record<string, unknown>>;
  allowUnsignedOutput?: boolean;
  splitEntries?: Array<Record<string, unknown>>;
  smaliDirRelativePath?: string;
}

export interface RebuildJobCheckpoint {
  stage: RebuildJobState;
  outputSha256Hex: string | null;
  attempt: number;
  completedAtEpochMs: number;
  detail: string;
}

export interface RebuildJobOutputInfo {
  sha256Hex: string;
  byteSize: number;
  signerCertSha256: string | null;
  signatureVerifiedIndependently: boolean;
  zipAligned: boolean;
  unsignedExportExplicit?: boolean;
  splitDeliveryManifest?: Record<string, unknown>;
}

export interface RebuildJobRecord {
  jobId: string;
  ownerId: string;
  projectId: string;
  sourceApkSha256: string;
  operations: RebuildOperation[];
  transformations: TransformationEntry[];
  signingProfileId: string;
  toolchain: PinnedToolchainInfo;
  state: RebuildJobState;
  progressPercent: number;
  createdAtEpochMs: number;
  updatedAtEpochMs: number;
  expiresAtEpochMs: number;
  redactedLogs: string[];
  errorCode: string | null;
  errorMessage: string | null;
  output: RebuildJobOutputInfo | null;
  workerCleanedUp: boolean;
  /** Optional durable execution metadata (leases, heartbeats, retries, checkpoints, dead-letter). */
  workerLeaseId?: string | null;
  leaseExpiresAtEpochMs?: number | null;
  heartbeatAtEpochMs?: number | null;
  retryCount?: number;
  maxRetries?: number;
  checkpoints?: RebuildJobCheckpoint[];
  deadLetterReason?: string | null;
  externalBuildId?: string | null;
  correlationId?: string | null;
  callbackUrl?: string | null;
  overlayArtifactId?: string | null;
  overlayManifestSha256?: string | null;
  edits?: Array<Record<string, unknown>>;
  allowUnsignedOutput?: boolean;
  splitEntries?: Array<Record<string, unknown>>;
  smaliDirRelativePath?: string | null;
}

export type RebuildServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; status: number; message: string };

export const FORBIDDEN_SUBMIT_KEYS = new Set([
  'password',
  'storePassword',
  'keyPassword',
  'privateKey',
  'privateKeyPem',
  'keystore',
  'keystoreBytes',
  'keystoreBase64',
  'secret',
  'shell',
  'command',
  'cmd',
  'exec',
  'args',
]);

export function canTransitionJobState(from: RebuildJobState, to: RebuildJobState): boolean {
  return ALLOWED_JOB_TRANSITIONS[from].includes(to);
}

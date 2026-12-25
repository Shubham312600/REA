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
] as const;

export type RebuildJobState = (typeof REBUILD_JOB_STATES)[number];

export const TERMINAL_JOB_STATES = new Set<RebuildJobState>(['FAILED', 'CANCELLED', 'EXPIRED']);

export const ALLOWED_JOB_TRANSITIONS: Record<RebuildJobState, ReadonlyArray<RebuildJobState>> = {
  QUEUED: ['VALIDATING', 'CANCELLED', 'FAILED'],
  VALIDATING: ['PREPARING', 'CANCELLED', 'FAILED'],
  PREPARING: ['BUILDING', 'CANCELLED', 'FAILED'],
  BUILDING: ['ALIGNING', 'CANCELLED', 'FAILED'],
  ALIGNING: ['SIGNING', 'CANCELLED', 'FAILED'],
  SIGNING: ['VERIFYING', 'CANCELLED', 'FAILED'],
  VERIFYING: ['READY', 'CANCELLED', 'FAILED'],
  READY: ['EXPIRED'],
  FAILED: [],
  CANCELLED: [],
  EXPIRED: [],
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
  ttlMs?: number;
}

export interface RebuildJobOutputInfo {
  sha256Hex: string;
  byteSize: number;
  signerCertSha256: string;
  signatureVerifiedIndependently: true;
  zipAligned: true;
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

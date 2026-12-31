/**
 * Canonical Build Input Manifest (`rea.build_input_manifest.v1`) and
 * deterministic binary ZIP overlay bundle packer.
 *
 * Replaces oversized inline JSON `APPLY_EDITS` payloads (>2 MiB envelope)
 * with chunked binary overlay uploads backed by SHA-256 verification and
 * explicit preservation tracking for unknown/opaque binary APK entries.
 */

import { zipSync, type Zippable } from 'fflate';
import type { WorkingCopyRevision } from '../../core/models';
import {
  findForbiddenSecretKeys,
  isValidSha256Hex,
  sha256HexBytes,
  sha256HexText,
} from './buildContracts';
import type { ApkInventorySuccess, EntryReconciliationReport } from './apkInventory';
import { reconcileArchiveEntries } from './apkInventory';

export const BUILD_INPUT_MANIFEST_FORMAT = 'rea.build_input_manifest.v1' as const;
export const BUILD_INPUT_MANIFEST_SCHEMA_VERSION = 1 as const;
export const OVERLAY_BUNDLE_MANIFEST_ENTRY = 'manifest.json' as const;
export const OVERLAY_BUNDLE_ENTRIES_PREFIX = 'entries/' as const;

export const MAX_OVERLAY_ENTRIES = 1024;
export const MAX_OVERLAY_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB
export const MAX_OVERLAY_TOTAL_BYTES = 100 * 1024 * 1024; // 100 MiB

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const FORBIDDEN_OVERLAY_EXT_RE = /\.(?:jks|keystore|p12|pfx|pem|key|der|crt)$/i;
const STALE_SIGNATURE_ENTRY_RE = /^META-INF\/[^/]+\.(?:SF|RSA|DSA|EC|MF)$/i;

export type BuildOverlayOpKind = 'write' | 'delete' | 'preserve';

export type BuildOverlayProvenance =
  | 'USER_EDIT'
  | 'SYSTEM_RESTORE'
  | 'TRANSACTION_EDIT'
  | 'SOURCE_PRESERVED'
  | 'SOURCE_UNKNOWN_BINARY';

export interface BuildInputOverlayOp {
  readonly op: BuildOverlayOpKind;
  readonly targetPath: string;
  readonly bundleEntryPath: string | null;
  readonly revisionId: string | null;
  readonly workingRevisionNumber: number | null;
  readonly oldSha256: string | null;
  readonly newSha256: string | null;
  readonly byteSize: number;
  readonly provenance: BuildOverlayProvenance;
  readonly category?: string;
}

export interface CanonicalBuildInputManifest {
  readonly schemaVersion: typeof BUILD_INPUT_MANIFEST_SCHEMA_VERSION;
  readonly format: typeof BUILD_INPUT_MANIFEST_FORMAT;
  readonly projectId: string;
  readonly snapshotId: string;
  readonly sourceApkSha256: string;
  readonly createdAtIso: string;
  readonly overlays: readonly BuildInputOverlayOp[];
  readonly preservedUnknownPaths: readonly string[];
  readonly totalOverlayBytes: number;
  readonly manifestDigestSha256: string;
}

export interface BuildInputManifestInput {
  projectId: string;
  snapshotId: string;
  sourceApkSha256: string;
  createdAtIso?: string;
  overlays: readonly BuildInputOverlayOp[];
  preservedUnknownPaths?: readonly string[];
}

export interface PackedOverlayBundle {
  bytes: Uint8Array;
  sha256Hex: string;
  byteSize: number;
  entryCount: number;
  manifest: CanonicalBuildInputManifest;
}

export type ManifestValidationResult =
  | { ok: true; manifest: CanonicalBuildInputManifest }
  | { ok: false; code: string; message: string };

export function isSafeOverlayRelativePath(rawPath: string): boolean {
  if (typeof rawPath !== 'string' || !rawPath || rawPath.length > 512) return false;
  if (rawPath.startsWith('/') || rawPath.startsWith('\\') || rawPath.includes('\\')) return false;
  if (rawPath.includes('\0') || /^[A-Za-z]:/.test(rawPath)) return false;
  if (/[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(rawPath)) return false;
  const segments = rawPath.split('/');
  return segments.every((s) => s.length > 0 && s !== '.' && s !== '..');
}

function isForbiddenTargetPath(targetPath: string): string | null {
  if (STALE_SIGNATURE_ENTRY_RE.test(targetPath)) {
    return `Refusing stale signature metadata entry in overlay manifest: ${targetPath}`;
  }
  if (FORBIDDEN_OVERLAY_EXT_RE.test(targetPath)) {
    return `Refusing key/certificate file extension in overlay manifest: ${targetPath}`;
  }
  return null;
}

function canonicalizeOverlayOp(op: BuildInputOverlayOp): BuildInputOverlayOp {
  const normalized: BuildInputOverlayOp = {
    op: op.op,
    targetPath: op.targetPath,
    bundleEntryPath: op.op === 'write' ? (op.bundleEntryPath ?? `${OVERLAY_BUNDLE_ENTRIES_PREFIX}${op.targetPath}`) : null,
    revisionId: op.revisionId ?? null,
    workingRevisionNumber: op.workingRevisionNumber ?? null,
    oldSha256: op.oldSha256 ? op.oldSha256.trim().toLowerCase() : null,
    newSha256: op.newSha256 ? op.newSha256.trim().toLowerCase() : null,
    byteSize: op.op === 'write' ? Math.max(0, Math.floor(op.byteSize)) : Math.max(0, Math.floor(op.byteSize ?? 0)),
    provenance: op.provenance,
    ...(op.category ? { category: op.category } : {}),
  };
  return normalized;
}

function buildCanonicalDigestBody(
  body: Omit<CanonicalBuildInputManifest, 'manifestDigestSha256'>,
): string {
  return JSON.stringify({
    schemaVersion: body.schemaVersion,
    format: body.format,
    projectId: body.projectId,
    snapshotId: body.snapshotId,
    sourceApkSha256: body.sourceApkSha256,
    createdAtIso: body.createdAtIso,
    overlays: body.overlays.map((o) => ({
      op: o.op,
      targetPath: o.targetPath,
      bundleEntryPath: o.bundleEntryPath,
      revisionId: o.revisionId,
      workingRevisionNumber: o.workingRevisionNumber,
      oldSha256: o.oldSha256,
      newSha256: o.newSha256,
      byteSize: o.byteSize,
      provenance: o.provenance,
      ...(o.category ? { category: o.category } : {}),
    })),
    preservedUnknownPaths: body.preservedUnknownPaths,
    totalOverlayBytes: body.totalOverlayBytes,
  });
}

function mapRevisionProvenance(changeType: WorkingCopyRevision['changeType']): BuildOverlayProvenance {
  if (changeType === 'RESTORE') return 'SYSTEM_RESTORE';
  if (changeType === 'TRANSACTION_EDIT') return 'TRANSACTION_EDIT';
  return 'USER_EDIT';
}

export async function createCanonicalBuildInputManifest(
  input: BuildInputManifestInput,
): Promise<ManifestValidationResult> {
  if (!SAFE_ID_RE.test(input.projectId) || !SAFE_ID_RE.test(input.snapshotId)) {
    return {
      ok: false,
      code: 'INVALID_IDENTIFIER',
      message: 'projectId and snapshotId must be valid workspace identifiers.',
    };
  }
  const sourceSha = input.sourceApkSha256.trim().toLowerCase();
  if (!isValidSha256Hex(sourceSha)) {
    return {
      ok: false,
      code: 'INVALID_SOURCE_HASH',
      message: 'sourceApkSha256 must be a valid 64-character hex SHA-256 digest.',
    };
  }
  if (input.overlays.length > MAX_OVERLAY_ENTRIES) {
    return {
      ok: false,
      code: 'TOO_MANY_OVERLAY_ENTRIES',
      message: `Overlay manifest exceeds ${MAX_OVERLAY_ENTRIES} entries.`,
    };
  }

  const forbiddenSecrets = findForbiddenSecretKeys(input);
  if (forbiddenSecrets.length > 0) {
    return {
      ok: false,
      code: 'FORBIDDEN_SECRET_KEY',
      message: `Manifest rejected forbidden secret key(s): ${forbiddenSecrets.join(', ')}`,
    };
  }

  const seenPaths = new Set<string>();
  const normalizedOverlays: BuildInputOverlayOp[] = [];
  let totalOverlayBytes = 0;

  for (const rawOp of input.overlays) {
    const op = canonicalizeOverlayOp(rawOp);
    if (op.op !== 'write' && op.op !== 'delete' && op.op !== 'preserve') {
      return { ok: false, code: 'INVALID_OVERLAY_OP', message: `Unsupported overlay op for ${op.targetPath}.` };
    }
    if (!isSafeOverlayRelativePath(op.targetPath)) {
      return {
        ok: false,
        code: 'UNSAFE_OVERLAY_PATH',
        message: `Unsafe overlay targetPath rejected: ${String(op.targetPath).slice(0, 80)}`,
      };
    }
    if (seenPaths.has(op.targetPath)) {
      return {
        ok: false,
        code: 'DUPLICATE_OVERLAY_PATH',
        message: `Duplicate overlay targetPath in manifest: ${op.targetPath}`,
      };
    }
    seenPaths.add(op.targetPath);

    if (op.op === 'write' || op.op === 'delete') {
      const forbiddenPathMsg = isForbiddenTargetPath(op.targetPath);
      if (forbiddenPathMsg) {
        return { ok: false, code: 'FORBIDDEN_OVERLAY_PATH', message: forbiddenPathMsg };
      }
    }

    if (op.op === 'write') {
      if (!op.bundleEntryPath || !isSafeOverlayRelativePath(op.bundleEntryPath)) {
        return {
          ok: false,
          code: 'UNSAFE_BUNDLE_ENTRY_PATH',
          message: `Invalid bundleEntryPath for ${op.targetPath}.`,
        };
      }
      if (!isValidSha256Hex(op.newSha256)) {
        return {
          ok: false,
          code: 'INVALID_OVERLAY_HASH',
          message: `Write overlay ${op.targetPath} requires a valid 64-character hex newSha256.`,
        };
      }
      if (op.byteSize > MAX_OVERLAY_SINGLE_FILE_BYTES) {
        return {
          ok: false,
          code: 'OVERLAY_FILE_TOO_LARGE',
          message: `Write overlay ${op.targetPath} exceeds single-file cap (${MAX_OVERLAY_SINGLE_FILE_BYTES} bytes).`,
        };
      }
      totalOverlayBytes += op.byteSize;
      if (totalOverlayBytes > MAX_OVERLAY_TOTAL_BYTES) {
        return {
          ok: false,
          code: 'OVERLAY_TOTAL_TOO_LARGE',
          message: `Total overlay payload exceeds cap (${MAX_OVERLAY_TOTAL_BYTES} bytes).`,
        };
      }
    }
    if (op.oldSha256 !== null && !isValidSha256Hex(op.oldSha256)) {
      return {
        ok: false,
        code: 'INVALID_OLD_HASH',
        message: `Overlay ${op.targetPath} has invalid oldSha256.`,
      };
    }
    normalizedOverlays.push(op);
  }

  normalizedOverlays.sort((a, b) => a.targetPath.localeCompare(b.targetPath));

  const preservedUnknownSet = new Set<string>();
  for (const p of input.preservedUnknownPaths ?? []) {
    if (!isSafeOverlayRelativePath(p)) {
      return {
        ok: false,
        code: 'UNSAFE_UNKNOWN_PATH',
        message: `Unsafe preservedUnknownPaths entry: ${String(p).slice(0, 80)}`,
      };
    }
    preservedUnknownSet.add(p);
  }
  for (const o of normalizedOverlays) {
    if (o.provenance === 'SOURCE_UNKNOWN_BINARY' && o.op === 'preserve') {
      preservedUnknownSet.add(o.targetPath);
    }
  }
  const preservedUnknownPaths = [...preservedUnknownSet].sort();

  const body: Omit<CanonicalBuildInputManifest, 'manifestDigestSha256'> = {
    schemaVersion: BUILD_INPUT_MANIFEST_SCHEMA_VERSION,
    format: BUILD_INPUT_MANIFEST_FORMAT,
    projectId: input.projectId,
    snapshotId: input.snapshotId,
    sourceApkSha256: sourceSha,
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
    overlays: normalizedOverlays,
    preservedUnknownPaths,
    totalOverlayBytes,
  };

  const manifestDigestSha256 = await sha256HexText(buildCanonicalDigestBody(body));
  return {
    ok: true,
    manifest: {
      ...body,
      manifestDigestSha256,
    },
  };
}

export async function verifyCanonicalBuildInputManifest(
  raw: unknown,
  expected?: {
    projectId?: string;
    sourceApkSha256?: string;
    manifestDigestSha256?: string;
  },
): Promise<ManifestValidationResult> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Build input manifest must be a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (
    obj.schemaVersion !== BUILD_INPUT_MANIFEST_SCHEMA_VERSION ||
    obj.format !== BUILD_INPUT_MANIFEST_FORMAT
  ) {
    return {
      ok: false,
      code: 'UNSUPPORTED_MANIFEST_SCHEMA',
      message: `Unsupported manifest format or schemaVersion (expected ${BUILD_INPUT_MANIFEST_FORMAT}).`,
    };
  }
  if (!Array.isArray(obj.overlays)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Manifest overlays must be an array.' };
  }
  if (
    typeof obj.projectId !== 'string' ||
    typeof obj.snapshotId !== 'string' ||
    typeof obj.sourceApkSha256 !== 'string' ||
    typeof obj.createdAtIso !== 'string' ||
    typeof obj.manifestDigestSha256 !== 'string'
  ) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Manifest is missing required string metadata fields.' };
  }
  if (expected?.projectId && obj.projectId !== expected.projectId) {
    return { ok: false, code: 'MANIFEST_PROJECT_MISMATCH', message: 'Manifest projectId does not match request.' };
  }
  if (
    expected?.sourceApkSha256 &&
    obj.sourceApkSha256.trim().toLowerCase() !== expected.sourceApkSha256.trim().toLowerCase()
  ) {
    return {
      ok: false,
      code: 'MANIFEST_SOURCE_HASH_MISMATCH',
      message: 'Manifest sourceApkSha256 does not match request.',
    };
  }

  const rebuilt = await createCanonicalBuildInputManifest({
    projectId: obj.projectId,
    snapshotId: obj.snapshotId,
    sourceApkSha256: obj.sourceApkSha256,
    createdAtIso: obj.createdAtIso,
    overlays: obj.overlays as BuildInputOverlayOp[],
    preservedUnknownPaths: Array.isArray(obj.preservedUnknownPaths)
      ? (obj.preservedUnknownPaths as string[])
      : [],
  });
  if (!rebuilt.ok) return rebuilt;

  const claimedDigest = obj.manifestDigestSha256.trim().toLowerCase();
  if (rebuilt.manifest.manifestDigestSha256 !== claimedDigest) {
    return {
      ok: false,
      code: 'MANIFEST_DIGEST_MISMATCH',
      message: 'Build input manifest SHA-256 digest does not match its contents.',
    };
  }
  if (
    expected?.manifestDigestSha256 &&
    claimedDigest !== expected.manifestDigestSha256.trim().toLowerCase()
  ) {
    return {
      ok: false,
      code: 'MANIFEST_EXPECTED_DIGEST_MISMATCH',
      message: 'Build input manifest digest did not match expected overlayManifestSha256.',
    };
  }

  return rebuilt;
}

/**
 * Deduplicates revisions to the latest revision per `artifactPath`, encodes UTF-8 bytes,
 * verifies every revision SHA-256, and packs a canonical binary ZIP overlay bundle.
 */
export async function buildOverlayBundleFromRevisions(input: {
  projectId: string;
  snapshotId: string;
  sourceApkSha256: string;
  revisions: readonly WorkingCopyRevision[];
  deletedPaths?: readonly string[];
  preservedUnknownPaths?: readonly string[];
  createdAtIso?: string;
}): Promise<{ ok: true; bundle: PackedOverlayBundle } | { ok: false; code: string; message: string }> {
  const latestByPath = new Map<string, WorkingCopyRevision>();
  for (const rev of input.revisions) {
    if (rev.projectId !== input.projectId) {
      return {
        ok: false,
        code: 'PROJECT_MISMATCH',
        message: `Revision ${rev.revisionId} belongs to project ${rev.projectId}, not ${input.projectId}.`,
      };
    }
    const prev = latestByPath.get(rev.artifactPath);
    if (
      !prev ||
      rev.workingRevisionNumber > prev.workingRevisionNumber ||
      (rev.workingRevisionNumber === prev.workingRevisionNumber &&
        rev.timestampEpochMs >= prev.timestampEpochMs)
    ) {
      latestByPath.set(rev.artifactPath, rev);
    }
  }

  const encoder = new TextEncoder();
  const overlays: BuildInputOverlayOp[] = [];
  const fileBytesByTarget = new Map<string, Uint8Array>();

  const sortedRevs = [...latestByPath.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [, rev] of sortedRevs) {
    const bytes = encoder.encode(rev.content ?? '');
    const actualSha = await sha256HexBytes(bytes);
    const declaredSha = rev.contentSha256.trim().toLowerCase();
    if (isValidSha256Hex(declaredSha) && actualSha !== declaredSha) {
      return {
        ok: false,
        code: 'REVISION_SHA256_MISMATCH',
        message: `Revision ${rev.revisionId} (${rev.artifactPath}) content SHA-256 mismatch before packing.`,
      };
    }
    overlays.push({
      op: 'write',
      targetPath: rev.artifactPath,
      bundleEntryPath: `${OVERLAY_BUNDLE_ENTRIES_PREFIX}${rev.artifactPath}`,
      revisionId: rev.revisionId,
      workingRevisionNumber: rev.workingRevisionNumber,
      oldSha256: isValidSha256Hex(rev.originalSha256) ? rev.originalSha256.toLowerCase() : null,
      newSha256: actualSha,
      byteSize: bytes.byteLength,
      provenance: mapRevisionProvenance(rev.changeType),
    });
    fileBytesByTarget.set(rev.artifactPath, bytes);
  }

  for (const delPath of input.deletedPaths ?? []) {
    if (latestByPath.has(delPath)) continue;
    overlays.push({
      op: 'delete',
      targetPath: delPath,
      bundleEntryPath: null,
      revisionId: null,
      workingRevisionNumber: null,
      oldSha256: null,
      newSha256: null,
      byteSize: 0,
      provenance: 'USER_EDIT',
    });
  }

  for (const unknownPath of input.preservedUnknownPaths ?? []) {
    if (latestByPath.has(unknownPath)) continue;
    if ((input.deletedPaths ?? []).includes(unknownPath)) continue;
    overlays.push({
      op: 'preserve',
      targetPath: unknownPath,
      bundleEntryPath: null,
      revisionId: null,
      workingRevisionNumber: null,
      oldSha256: null,
      newSha256: null,
      byteSize: 0,
      provenance: 'SOURCE_UNKNOWN_BINARY',
      category: 'OTHER',
    });
  }

  const manifestRes = await createCanonicalBuildInputManifest({
    projectId: input.projectId,
    snapshotId: input.snapshotId,
    sourceApkSha256: input.sourceApkSha256,
    createdAtIso: input.createdAtIso,
    overlays,
    preservedUnknownPaths: input.preservedUnknownPaths,
  });
  if (!manifestRes.ok) return manifestRes;

  return packOverlayBundleZip(manifestRes.manifest, fileBytesByTarget);
}

/**
 * Packs an already-validated canonical manifest and binary overlay payloads into a
 * deterministic ZIP archive suitable for chunked binary upload.
 */
export async function packOverlayBundleZip(
  manifest: CanonicalBuildInputManifest,
  fileBytesByTarget: ReadonlyMap<string, Uint8Array>,
): Promise<{ ok: true; bundle: PackedOverlayBundle } | { ok: false; code: string; message: string }> {
  const verified = await verifyCanonicalBuildInputManifest(manifest);
  if (!verified.ok) return verified;

  const zipFiles: Zippable = {};
  const manifestBytes = new TextEncoder().encode(JSON.stringify(verified.manifest));
  zipFiles[OVERLAY_BUNDLE_MANIFEST_ENTRY] = [manifestBytes, { level: 6 }];

  let entryCount = 1;
  for (const op of verified.manifest.overlays) {
    if (op.op !== 'write') continue;
    const payload = fileBytesByTarget.get(op.targetPath);
    if (!payload) {
      return {
        ok: false,
        code: 'MISSING_OVERLAY_BYTES',
        message: `Missing binary payload for write overlay: ${op.targetPath}`,
      };
    }
    if (payload.byteLength !== op.byteSize) {
      return {
        ok: false,
        code: 'OVERLAY_SIZE_MISMATCH',
        message: `Overlay payload size mismatch for ${op.targetPath} (expected ${op.byteSize}, got ${payload.byteLength}).`,
      };
    }
    const sha = await sha256HexBytes(payload);
    if (sha !== op.newSha256) {
      return {
        ok: false,
        code: 'OVERLAY_HASH_MISMATCH',
        message: `Overlay payload SHA-256 mismatch for ${op.targetPath}.`,
      };
    }
    zipFiles[op.bundleEntryPath!] = [payload, { level: 6 }];
    entryCount += 1;
  }

  const bytes = zipSync(zipFiles, { level: 6 });
  const sha256Hex = await sha256HexBytes(bytes);

  return {
    ok: true,
    bundle: {
      bytes,
      sha256Hex,
      byteSize: bytes.byteLength,
      entryCount,
      manifest: verified.manifest,
    },
  };
}

/**
 * Extracts unknown/opaque binary entry paths from an APK inventory so they are
 * explicitly tracked as `preserve` entries and reconciled after rebuild.
 */
export function collectUnknownBinaryEntryPaths(inventory: ApkInventorySuccess): string[] {
  return inventory.entries
    .filter((e) => e.category === 'OTHER' || e.category === 'META_INF_OTHER')
    .map((e) => e.normalizedPath)
    .sort();
}

export interface OverlayInventoryReconciliationReport extends EntryReconciliationReport {
  preservedUnknownExpected: number;
  droppedUnknownPaths: string[];
  modifiedUnknownPaths: string[];
  allUnknownEntriesPreserved: boolean;
}

/**
 * Reconciles baseline and candidate APK inventories against a canonical input manifest,
 * proving unknown binary entries were preserved verbatim (zero silent drops).
 */
export function reconcileOverlayWithInventory(
  baseline: ApkInventorySuccess,
  candidate: ApkInventorySuccess,
  manifest: CanonicalBuildInputManifest,
  options?: { expectUnsignedCandidate?: boolean },
): OverlayInventoryReconciliationReport {
  const baseReport = reconcileArchiveEntries(baseline, candidate, options);
  const unknownSet = new Set<string>([
    ...manifest.preservedUnknownPaths,
    ...collectUnknownBinaryEntryPaths(baseline),
  ]);
  const explicitlyChanged = new Set(
    manifest.overlays.filter((o) => o.op === 'write' || o.op === 'delete').map((o) => o.targetPath),
  );

  const droppedUnknownPaths: string[] = [];
  const modifiedUnknownPaths: string[] = [];
  const baseByPath = new Map(baseline.entries.map((e) => [e.normalizedPath, e]));
  const candByPath = new Map(candidate.entries.map((e) => [e.normalizedPath, e]));

  for (const unknownPath of [...unknownSet].sort()) {
    if (explicitlyChanged.has(unknownPath)) continue;
    const baseEntry = baseByPath.get(unknownPath);
    if (!baseEntry) continue;
    const candEntry = candByPath.get(unknownPath);
    if (!candEntry) {
      droppedUnknownPaths.push(unknownPath);
    } else if (
      candEntry.crc32 !== baseEntry.crc32 ||
      candEntry.uncompressedSize !== baseEntry.uncompressedSize
    ) {
      modifiedUnknownPaths.push(unknownPath);
    }
  }

  return {
    ...baseReport,
    preservedUnknownExpected: unknownSet.size,
    droppedUnknownPaths,
    modifiedUnknownPaths,
    allUnknownEntriesPreserved:
      droppedUnknownPaths.length === 0 && modifiedUnknownPaths.length === 0,
  };
}

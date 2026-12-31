/**
 * Atomic worker-side overlay bundle materializer for `server/rebuild/stageExecutor.ts`.
 *
 * Security invariants:
 * - Pre-parses ZIP central directory + local headers BEFORE decompression to block
 *   zip-bombs, encrypted entries, symlinks, duplicate entries, and path traversal.
 * - Verifies canonical `rea.build_input_manifest.v1` digest, projectId, sourceApkSha256,
 *   and every extracted file's exact byte size + SHA-256 BEFORE touching `stagingDir`.
 * - Rejects stale signature entries (`META-INF/*.{SF,RSA,DSA,EC,MF}`), key/keystore
 *   extensions, and forbidden secret keys anywhere in the manifest.
 * - Materializes into a sibling temp directory with `fsyncSync`, re-verifies on disk,
 *   and applies with automatic rollback on any write/delete failure.
 */

import { randomUUID } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { resolveSafeContainedPath, sha256HexBuffer, sha256HexFile } from './artifactStore';
import type { RebuildServiceResult } from './contracts';

export const OVERLAY_MANIFEST_FORMAT = 'rea.build_input_manifest.v1';
export const OVERLAY_MANIFEST_SCHEMA_VERSION = 1;
export const OVERLAY_MANIFEST_ENTRY = 'manifest.json';

const EOCD_SIG = 0x06054b50;
const CD_HEADER_SIG = 0x02014b50;
const LOCAL_HEADER_SIG = 0x04034b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;

const MAX_BUNDLE_ARCHIVE_BYTES = 128 * 1024 * 1024; // 128 MiB
const MAX_BUNDLE_ENTRIES = 1024;
const MAX_SINGLE_ENTRY_BYTES = 25 * 1024 * 1024; // 25 MiB
const MAX_TOTAL_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MiB
const MAX_COMPRESSION_RATIO = 100;
const MIN_RATIO_CHECK_BYTES = 64 * 1024;

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const FORBIDDEN_EXT_RE = /\.(?:jks|keystore|p12|pfx|pem|key|der|crt)$/i;
const STALE_SIGNATURE_ENTRY_RE = /^META-INF\/[^/]+\.(?:SF|RSA|DSA|EC|MF)$/i;
const FORBIDDEN_SECRET_KEY_RE =
  /^(storepassword|keypassword|privatekey|privatekeypem|privatekeybytes|keystorebytes|keystorebase64|password|passwd|secret|clientsecret|apikey|accesstoken|refreshtoken|authtoken|shellcommand|rawcommand|execcommand|kspass|keypass|mnemonic|passphrase)$/i;

interface ParsedOverlayOp {
  op: 'write' | 'delete' | 'preserve';
  targetPath: string;
  bundleEntryPath: string | null;
  revisionId: string | null;
  workingRevisionNumber: number | null;
  oldSha256: string | null;
  newSha256: string | null;
  byteSize: number;
  provenance: string;
  category?: string;
}

interface ParsedOverlayManifest {
  schemaVersion: number;
  format: string;
  projectId: string;
  snapshotId: string;
  sourceApkSha256: string;
  createdAtIso: string;
  overlays: ParsedOverlayOp[];
  preservedUnknownPaths: string[];
  totalOverlayBytes: number;
  manifestDigestSha256: string;
}

export interface OverlayMaterializationSummary {
  appliedCount: number;
  deletedCount: number;
  preservedUnknownCount: number;
  appliedPaths: string[];
  deletedPaths: string[];
  preservedUnknownPaths: string[];
  totalBytesWritten: number;
  manifestDigestSha256: string;
  snapshotId: string;
  provenanceManifestPath: string;
}

function isSafeRelativeOverlayPath(rawPath: unknown): rawPath is string {
  if (typeof rawPath !== 'string' || !rawPath || rawPath.length > 512) return false;
  if (rawPath.startsWith('/') || rawPath.startsWith('\\') || rawPath.includes('\\')) return false;
  if (rawPath.includes('\0') || /^[A-Za-z]:/.test(rawPath)) return false;
  if (/[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(rawPath)) return false;
  const segments = rawPath.split('/');
  return segments.every((s) => s.length > 0 && s !== '.' && s !== '..');
}

function findForbiddenSecretKey(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenSecretKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const norm = k.replace(/[_-]/g, '').toLowerCase();
    if (FORBIDDEN_SECRET_KEY_RE.test(norm)) return k;
    const hit = findForbiddenSecretKey(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function validateZipBundleBeforeUnzip(
  buf: Buffer,
): RebuildServiceResult<{ entryCount: number; totalUncompressedBytes: number }> {
  if (buf.byteLength < 22) {
    return { ok: false, code: 'INVALID_OVERLAY_ZIP', status: 400, message: 'Overlay ZIP bundle is truncated.' };
  }
  if (buf.byteLength > MAX_BUNDLE_ARCHIVE_BYTES) {
    return {
      ok: false,
      code: 'OVERLAY_BUNDLE_TOO_LARGE',
      status: 413,
      message: `Overlay ZIP bundle exceeds ${MAX_BUNDLE_ARCHIVE_BYTES} bytes.`,
    };
  }

  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.byteLength - 65557);
  for (let i = buf.byteLength - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    return { ok: false, code: 'INVALID_OVERLAY_ZIP', status: 400, message: 'Overlay ZIP missing EOCD record.' };
  }
  if (eocdOffset >= 20 && buf.readUInt32LE(eocdOffset - 20) === ZIP64_EOCD_LOCATOR_SIG) {
    return { ok: false, code: 'ZIP64_UNSUPPORTED', status: 400, message: 'ZIP64 overlay bundles are not supported.' };
  }

  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (entryCount > MAX_BUNDLE_ENTRIES) {
    return {
      ok: false,
      code: 'TOO_MANY_OVERLAY_ENTRIES',
      status: 400,
      message: `Overlay ZIP contains too many entries (${entryCount} > ${MAX_BUNDLE_ENTRIES}).`,
    };
  }
  if (cdOffset + cdSize > eocdOffset) {
    return { ok: false, code: 'CORRUPT_OVERLAY_ZIP', status: 400, message: 'Overlay ZIP central directory bounds invalid.' };
  }

  let cursor = cdOffset;
  let totalUncompressedBytes = 0;
  const seen = new Set<string>();

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > cdOffset + cdSize || buf.readUInt32LE(cursor) !== CD_HEADER_SIG) {
      return { ok: false, code: 'CORRUPT_OVERLAY_ZIP', status: 400, message: 'Overlay ZIP central directory header corrupt.' };
    }
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const extAttrs = buf.readUInt32LE(cursor + 38);
    const localOffset = buf.readUInt32LE(cursor + 42);

    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      return { ok: false, code: 'CORRUPT_OVERLAY_ZIP', status: 400, message: 'Overlay ZIP entry metadata truncated.' };
    }
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if ((flags & 0x01) !== 0) {
      return { ok: false, code: 'ENCRYPTED_OVERLAY_ENTRY', status: 400, message: 'Encrypted entries forbidden in overlay bundle.' };
    }
    if (method !== 0 && method !== 8) {
      return { ok: false, code: 'UNSUPPORTED_COMPRESSION', status: 400, message: `Unsupported ZIP method ${method} in overlay bundle.` };
    }
    const unixType = (extAttrs >>> 16) & 0xf000;
    if (unixType === 0xa000) {
      return { ok: false, code: 'SYMLINK_FORBIDDEN', status: 400, message: 'Symlink entries are forbidden in overlay bundle.' };
    }
    if (!isSafeRelativeOverlayPath(name)) {
      return { ok: false, code: 'UNSAFE_OVERLAY_PATH', status: 400, message: `Unsafe path inside overlay ZIP: ${String(name).slice(0, 64)}` };
    }
    if (seen.has(name)) {
      return { ok: false, code: 'DUPLICATE_OVERLAY_ENTRY', status: 400, message: `Duplicate entry inside overlay ZIP: ${name}` };
    }
    seen.add(name);

    if (uncompressedSize > MAX_SINGLE_ENTRY_BYTES) {
      return {
        ok: false,
        code: 'OVERLAY_FILE_TOO_LARGE',
        status: 400,
        message: `Overlay entry ${name} exceeds single-file cap (${MAX_SINGLE_ENTRY_BYTES} bytes).`,
      };
    }
    if (
      uncompressedSize >= MIN_RATIO_CHECK_BYTES &&
      compressedSize > 0 &&
      uncompressedSize / compressedSize > MAX_COMPRESSION_RATIO
    ) {
      return {
        ok: false,
        code: 'OVERLAY_ZIP_BOMB_DETECTED',
        status: 400,
        message: `Overlay entry ${name} exceeds safe compression ratio.`,
      };
    }
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      return {
        ok: false,
        code: 'OVERLAY_TOTAL_TOO_LARGE',
        status: 400,
        message: `Overlay bundle uncompressed total exceeds ${MAX_TOTAL_UNCOMPRESSED_BYTES} bytes.`,
      };
    }
    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== LOCAL_HEADER_SIG) {
      return { ok: false, code: 'CORRUPT_OVERLAY_ZIP', status: 400, message: `Overlay local header mismatch for ${name}.` };
    }
  }

  return { ok: true, data: { entryCount, totalUncompressedBytes } };
}

function computeCanonicalManifestDigest(manifest: Omit<ParsedOverlayManifest, 'manifestDigestSha256'>): string {
  const canonical = JSON.stringify({
    schemaVersion: manifest.schemaVersion,
    format: manifest.format,
    projectId: manifest.projectId,
    snapshotId: manifest.snapshotId,
    sourceApkSha256: manifest.sourceApkSha256,
    createdAtIso: manifest.createdAtIso,
    overlays: manifest.overlays.map((o) => ({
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
    preservedUnknownPaths: manifest.preservedUnknownPaths,
    totalOverlayBytes: manifest.totalOverlayBytes,
  });
  return sha256HexBuffer(Buffer.from(canonical, 'utf8'));
}

function validateParsedManifest(
  raw: unknown,
  expected: { projectId: string; sourceApkSha256: string; expectedDigest?: string | null },
): RebuildServiceResult<ParsedOverlayManifest> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'INVALID_MANIFEST', status: 400, message: 'Overlay manifest must be a JSON object.' };
  }
  const secretHit = findForbiddenSecretKey(raw);
  if (secretHit) {
    return {
      ok: false,
      code: 'FORBIDDEN_FIELD',
      status: 400,
      message: `Overlay manifest contains forbidden secret key "${secretHit}".`,
    };
  }
  const obj = raw as Record<string, unknown>;
  if (
    obj.schemaVersion !== OVERLAY_MANIFEST_SCHEMA_VERSION ||
    obj.format !== OVERLAY_MANIFEST_FORMAT
  ) {
    return {
      ok: false,
      code: 'UNSUPPORTED_MANIFEST_SCHEMA',
      status: 400,
      message: `Overlay manifest must use format ${OVERLAY_MANIFEST_FORMAT} (v1).`,
    };
  }
  const projectId = typeof obj.projectId === 'string' ? obj.projectId.trim() : '';
  const snapshotId = typeof obj.snapshotId === 'string' ? obj.snapshotId.trim() : '';
  const sourceApkSha256 = typeof obj.sourceApkSha256 === 'string' ? obj.sourceApkSha256.trim().toLowerCase() : '';
  const createdAtIso = typeof obj.createdAtIso === 'string' ? obj.createdAtIso : '';
  const claimedDigest = typeof obj.manifestDigestSha256 === 'string' ? obj.manifestDigestSha256.trim().toLowerCase() : '';

  if (!SAFE_ID_RE.test(projectId) || !SAFE_ID_RE.test(snapshotId)) {
    return { ok: false, code: 'INVALID_IDENTIFIER', status: 400, message: 'Invalid projectId or snapshotId in manifest.' };
  }
  if (projectId !== expected.projectId) {
    return { ok: false, code: 'MANIFEST_PROJECT_MISMATCH', status: 403, message: 'Overlay manifest projectId does not match request.' };
  }
  if (!SHA256_RE.test(sourceApkSha256) || sourceApkSha256 !== expected.sourceApkSha256.trim().toLowerCase()) {
    return { ok: false, code: 'MANIFEST_SOURCE_HASH_MISMATCH', status: 400, message: 'Overlay manifest sourceApkSha256 does not match request.' };
  }
  if (!SHA256_RE.test(claimedDigest)) {
    return { ok: false, code: 'INVALID_MANIFEST_DIGEST', status: 400, message: 'Manifest manifestDigestSha256 is missing or malformed.' };
  }
  if (!Array.isArray(obj.overlays) || obj.overlays.length > MAX_BUNDLE_ENTRIES) {
    return { ok: false, code: 'INVALID_MANIFEST_OVERLAYS', status: 400, message: 'Manifest overlays must be a bounded array.' };
  }

  const seenTargets = new Set<string>();
  const overlays: ParsedOverlayOp[] = [];
  let totalOverlayBytes = 0;

  for (let i = 0; i < obj.overlays.length; i += 1) {
    const item = obj.overlays[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, code: 'INVALID_OVERLAY_OP', status: 400, message: `Manifest overlay #${i} must be an object.` };
    }
    const e = item as Record<string, unknown>;
    const op = e.op === 'write' || e.op === 'delete' || e.op === 'preserve' ? e.op : null;
    if (!op) {
      return { ok: false, code: 'INVALID_OVERLAY_OP', status: 400, message: `Invalid op on overlay #${i}.` };
    }
    if (!isSafeRelativeOverlayPath(e.targetPath)) {
      return { ok: false, code: 'UNSAFE_OVERLAY_PATH', status: 400, message: `Unsafe targetPath on overlay #${i}.` };
    }
    if (seenTargets.has(e.targetPath)) {
      return { ok: false, code: 'DUPLICATE_OVERLAY_PATH', status: 400, message: `Duplicate targetPath: ${e.targetPath}` };
    }
    seenTargets.add(e.targetPath);

    if (op === 'write' || op === 'delete') {
      if (STALE_SIGNATURE_ENTRY_RE.test(e.targetPath)) {
        return { ok: false, code: 'FORBIDDEN_SIGNATURE_ENTRY', status: 400, message: `Refusing stale signature entry: ${e.targetPath}` };
      }
      if (FORBIDDEN_EXT_RE.test(e.targetPath)) {
        return { ok: false, code: 'FORBIDDEN_EDIT_EXTENSION', status: 400, message: `Refusing key/cert entry: ${e.targetPath}` };
      }
    }

    const byteSize = typeof e.byteSize === 'number' && Number.isSafeInteger(e.byteSize) && e.byteSize >= 0 ? e.byteSize : -1;
    if (byteSize < 0) {
      return { ok: false, code: 'INVALID_OVERLAY_SIZE', status: 400, message: `Invalid byteSize for ${e.targetPath}.` };
    }

    const bundleEntryPath = op === 'write' ? (typeof e.bundleEntryPath === 'string' ? e.bundleEntryPath : '') : null;
    const newSha256 = typeof e.newSha256 === 'string' ? e.newSha256.trim().toLowerCase() : null;
    const oldSha256 = typeof e.oldSha256 === 'string' ? e.oldSha256.trim().toLowerCase() : null;

    if (op === 'write') {
      if (!bundleEntryPath || !isSafeRelativeOverlayPath(bundleEntryPath)) {
        return { ok: false, code: 'UNSAFE_BUNDLE_ENTRY_PATH', status: 400, message: `Invalid bundleEntryPath for ${e.targetPath}.` };
      }
      if (!newSha256 || !SHA256_RE.test(newSha256)) {
        return { ok: false, code: 'INVALID_OVERLAY_HASH', status: 400, message: `Write overlay ${e.targetPath} requires valid newSha256.` };
      }
      if (byteSize > MAX_SINGLE_ENTRY_BYTES) {
        return { ok: false, code: 'OVERLAY_FILE_TOO_LARGE', status: 400, message: `Overlay ${e.targetPath} exceeds single-file cap.` };
      }
      totalOverlayBytes += byteSize;
      if (totalOverlayBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        return { ok: false, code: 'OVERLAY_TOTAL_TOO_LARGE', status: 400, message: 'Total overlay size exceeds cap.' };
      }
    }
    if (oldSha256 !== null && !SHA256_RE.test(oldSha256)) {
      return { ok: false, code: 'INVALID_OLD_HASH', status: 400, message: `Invalid oldSha256 for ${e.targetPath}.` };
    }

    overlays.push({
      op,
      targetPath: e.targetPath,
      bundleEntryPath,
      revisionId: typeof e.revisionId === 'string' ? e.revisionId : null,
      workingRevisionNumber: typeof e.workingRevisionNumber === 'number' ? e.workingRevisionNumber : null,
      oldSha256,
      newSha256,
      byteSize,
      provenance: typeof e.provenance === 'string' ? e.provenance : 'USER_EDIT',
      ...(typeof e.category === 'string' ? { category: e.category } : {}),
    });
  }

  overlays.sort((a, b) => a.targetPath.localeCompare(b.targetPath));

  const unknownRaw = Array.isArray(obj.preservedUnknownPaths) ? obj.preservedUnknownPaths : [];
  const unknownSet = new Set<string>();
  for (const u of unknownRaw) {
    if (!isSafeRelativeOverlayPath(u)) {
      return { ok: false, code: 'UNSAFE_UNKNOWN_PATH', status: 400, message: 'Unsafe preservedUnknownPaths entry.' };
    }
    unknownSet.add(u);
  }
  const preservedUnknownPaths = [...unknownSet].sort();

  const body: Omit<ParsedOverlayManifest, 'manifestDigestSha256'> = {
    schemaVersion: OVERLAY_MANIFEST_SCHEMA_VERSION,
    format: OVERLAY_MANIFEST_FORMAT,
    projectId,
    snapshotId,
    sourceApkSha256,
    createdAtIso,
    overlays,
    preservedUnknownPaths,
    totalOverlayBytes,
  };
  const recomputed = computeCanonicalManifestDigest(body);
  if (recomputed !== claimedDigest) {
    return {
      ok: false,
      code: 'MANIFEST_DIGEST_MISMATCH',
      status: 400,
      message: 'Overlay manifest SHA-256 digest does not match its contents.',
    };
  }
  if (expected.expectedDigest && claimedDigest !== expected.expectedDigest.trim().toLowerCase()) {
    return {
      ok: false,
      code: 'MANIFEST_EXPECTED_DIGEST_MISMATCH',
      status: 400,
      message: 'Overlay manifest digest did not match expected overlayManifestSha256.',
    };
  }

  return {
    ok: true,
    data: {
      ...body,
      manifestDigestSha256: claimedDigest,
    },
  };
}

function writeFileFsync(targetPath: string, data: Buffer): void {
  mkdirSync(path.dirname(targetPath), { recursive: true });
  const fd = openSync(targetPath, 'w', 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function safeCleanupDir(baseParent: string, targetDir: string): void {
  const resolvedBase = path.resolve(baseParent);
  const resolvedTarget = path.resolve(targetDir);
  if (resolvedTarget !== resolvedBase && resolvedTarget.startsWith(resolvedBase + path.sep) && existsSync(resolvedTarget)) {
    rmSync(resolvedTarget, { recursive: true, force: true });
  }
}

/**
 * Atomically verifies and materializes a chunked binary overlay bundle (`.zip` or `.json`)
 * into `stagingDir`. On any validation or I/O error, leaves `stagingDir` untouched (rollback).
 */
export async function materializeOverlayBundleAtomic(input: {
  bundlePath: string;
  stagingDir: string;
  projectId: string;
  sourceApkSha256: string;
  expectedManifestDigestSha256?: string | null;
}): Promise<RebuildServiceResult<OverlayMaterializationSummary>> {
  if (!existsSync(input.bundlePath)) {
    return { ok: false, code: 'OVERLAY_BUNDLE_MISSING', status: 404, message: 'Uploaded overlay bundle file not found.' };
  }
  const st = statSync(input.bundlePath);
  if (!st.isFile() || st.size <= 0 || st.size > MAX_BUNDLE_ARCHIVE_BYTES) {
    return { ok: false, code: 'INVALID_OVERLAY_BUNDLE', status: 400, message: 'Overlay bundle must be a non-empty file within size limits.' };
  }

  const bundleBytes = readFileSync(input.bundlePath);
  const ext = path.extname(input.bundlePath).toLowerCase();

  let rawManifest: unknown;
  const payloadByEntryPath = new Map<string, Buffer>();

  if (ext === '.zip') {
    const zipCheck = validateZipBundleBeforeUnzip(bundleBytes);
    if (!zipCheck.ok) return zipCheck;

    let unzipped: Record<string, Uint8Array>;
    try {
      unzipped = unzipSync(new Uint8Array(bundleBytes));
    } catch {
      return { ok: false, code: 'OVERLAY_UNZIP_FAILED', status: 400, message: 'Failed to decompress overlay ZIP bundle.' };
    }

    const manifestU8 = unzipped[OVERLAY_MANIFEST_ENTRY];
    if (!manifestU8) {
      return { ok: false, code: 'OVERLAY_MANIFEST_MISSING', status: 400, message: 'Overlay ZIP bundle is missing manifest.json.' };
    }
    try {
      rawManifest = JSON.parse(Buffer.from(manifestU8).toString('utf8'));
    } catch {
      return { ok: false, code: 'INVALID_MANIFEST_JSON', status: 400, message: 'Overlay manifest.json is not valid JSON.' };
    }

    for (const [entryPath, u8] of Object.entries(unzipped)) {
      if (entryPath === OVERLAY_MANIFEST_ENTRY) continue;
      payloadByEntryPath.set(entryPath, Buffer.from(u8));
    }
  } else if (ext === '.json') {
    let envelope: unknown;
    try {
      envelope = JSON.parse(bundleBytes.toString('utf8'));
    } catch {
      return { ok: false, code: 'INVALID_OVERLAY_JSON', status: 400, message: 'Overlay JSON bundle is not valid JSON.' };
    }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      return { ok: false, code: 'INVALID_OVERLAY_JSON', status: 400, message: 'Overlay JSON bundle must be an object.' };
    }
    const envObj = envelope as Record<string, unknown>;
    rawManifest = envObj.manifest;
    const filesObj = envObj.files;
    if (filesObj && typeof filesObj === 'object' && !Array.isArray(filesObj)) {
      for (const [k, v] of Object.entries(filesObj as Record<string, unknown>)) {
        if (!isSafeRelativeOverlayPath(k)) {
          return { ok: false, code: 'UNSAFE_BUNDLE_ENTRY_PATH', status: 400, message: `Unsafe file key in JSON overlay bundle: ${String(k).slice(0, 64)}` };
        }
        if (typeof v === 'string') {
          payloadByEntryPath.set(k, Buffer.from(v, 'base64'));
        }
      }
    }
  } else {
    return {
      ok: false,
      code: 'UNSUPPORTED_OVERLAY_FORMAT',
      status: 400,
      message: 'Overlay bundle must be a .zip or .json artifact.',
    };
  }

  const manifestRes = validateParsedManifest(rawManifest, {
    projectId: input.projectId,
    sourceApkSha256: input.sourceApkSha256,
    expectedDigest: input.expectedManifestDigestSha256,
  });
  if (!manifestRes.ok) return manifestRes;
  const manifest = manifestRes.data;

  // Verify every write payload's exact size and SHA-256 BEFORE creating or mutating stagingDir.
  const verifiedWrites: Array<{ op: ParsedOverlayOp; data: Buffer; destPath: string }> = [];
  const verifiedDeletes: Array<{ op: ParsedOverlayOp; destPath: string }> = [];

  for (const op of manifest.overlays) {
    if (op.op === 'preserve') continue;

    const destPath = resolveSafeContainedPath(input.stagingDir, op.targetPath);
    if (!destPath) {
      return {
        ok: false,
        code: 'UNSAFE_EDIT_PATH',
        status: 400,
        message: `Overlay targetPath escapes staging workspace: ${op.targetPath.slice(0, 64)}`,
      };
    }

    if (op.op === 'delete') {
      verifiedDeletes.push({ op, destPath });
      continue;
    }

    const entryData = op.bundleEntryPath ? payloadByEntryPath.get(op.bundleEntryPath) : undefined;
    if (!entryData) {
      return {
        ok: false,
        code: 'MISSING_OVERLAY_PAYLOAD',
        status: 400,
        message: `Overlay bundle is missing entry payload for ${op.targetPath}.`,
      };
    }
    if (entryData.byteLength !== op.byteSize) {
      return {
        ok: false,
        code: 'OVERLAY_SIZE_MISMATCH',
        status: 400,
        message: `Overlay payload size mismatch for ${op.targetPath} (expected ${op.byteSize}, got ${entryData.byteLength}).`,
      };
    }
    const actualSha = sha256HexBuffer(entryData);
    if (actualSha !== op.newSha256) {
      return {
        ok: false,
        code: 'OVERLAY_SHA256_MISMATCH',
        status: 400,
        message: `Overlay payload SHA-256 mismatch for ${op.targetPath}.`,
      };
    }
    verifiedWrites.push({ op, data: entryData, destPath });
  }

  // Stage all writes into an isolated sibling temp directory and verify on-disk SHA-256.
  const stagingResolved = path.resolve(input.stagingDir);
  const stagingParent = path.dirname(stagingResolved);
  const runToken = randomUUID().replace(/-/g, '').slice(0, 12);
  const tempStageDir = path.join(stagingParent, `.rea_overlay_tmp_${runToken}`);
  const rollbackDir = path.join(stagingParent, `.rea_overlay_bak_${runToken}`);

  mkdirSync(stagingResolved, { recursive: true });
  mkdirSync(tempStageDir, { recursive: true });
  mkdirSync(rollbackDir, { recursive: true });

  const appliedPaths: string[] = [];
  const deletedPaths: string[] = [];
  const rollbackActions: Array<() => void> = [];
  let totalBytesWritten = 0;

  try {
    const stagedFiles: Array<{ tmpFile: string; destPath: string; targetPath: string; expectedSha: string; byteSize: number }> = [];
    for (const item of verifiedWrites) {
      const tmpFile = resolveSafeContainedPath(tempStageDir, item.op.targetPath);
      if (!tmpFile) {
        throw new Error(`Temp staging path escape for ${item.op.targetPath}`);
      }
      writeFileFsync(tmpFile, item.data);
      const diskCheck = await sha256HexFile(tmpFile);
      if (diskCheck.sha256Hex !== item.op.newSha256) {
        throw new Error(`Temp staged file failed on-disk SHA-256 verify: ${item.op.targetPath}`);
      }
      stagedFiles.push({
        tmpFile,
        destPath: item.destPath,
        targetPath: item.op.targetPath,
        expectedSha: item.op.newSha256!,
        byteSize: diskCheck.byteSize,
      });
    }

    // Commit writes atomically into stagingDir, backing up overwritten originals for rollback.
    for (let i = 0; i < stagedFiles.length; i += 1) {
      const sf = stagedFiles[i]!;
      const hadOriginal = existsSync(sf.destPath);
      if (hadOriginal) {
        const bakFile = path.join(rollbackDir, `bak_${i}`);
        copyFileSync(sf.destPath, bakFile);
        rollbackActions.push(() => {
          mkdirSync(path.dirname(sf.destPath), { recursive: true });
          renameSync(bakFile, sf.destPath);
        });
      } else {
        rollbackActions.push(() => {
          if (existsSync(sf.destPath)) rmSync(sf.destPath, { force: true });
        });
      }
      mkdirSync(path.dirname(sf.destPath), { recursive: true });
      renameSync(sf.tmpFile, sf.destPath);
      appliedPaths.push(sf.targetPath);
      totalBytesWritten += sf.byteSize;
    }

    // Commit deletes, backing up removed originals for rollback.
    for (let j = 0; j < verifiedDeletes.length; j += 1) {
      const del = verifiedDeletes[j]!;
      if (!existsSync(del.destPath)) continue;
      const bakFile = path.join(rollbackDir, `del_${j}`);
      copyFileSync(del.destPath, bakFile);
      rollbackActions.push(() => {
        mkdirSync(path.dirname(del.destPath), { recursive: true });
        renameSync(bakFile, del.destPath);
      });
      rmSync(del.destPath, { force: true });
      deletedPaths.push(del.op.targetPath);
    }

    // Record provenance manifest outside stagingDir so apktool never packs it into the output APK.
    const provenanceManifestPath = path.join(stagingParent, `${path.basename(stagingResolved)}.rea_input_manifest.json`);
    writeFileFsync(provenanceManifestPath, Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));

    return {
      ok: true,
      data: {
        appliedCount: appliedPaths.length,
        deletedCount: deletedPaths.length,
        preservedUnknownCount: manifest.preservedUnknownPaths.length,
        appliedPaths,
        deletedPaths,
        preservedUnknownPaths: manifest.preservedUnknownPaths,
        totalBytesWritten,
        manifestDigestSha256: manifest.manifestDigestSha256,
        snapshotId: manifest.snapshotId,
        provenanceManifestPath,
      },
    };
  } catch (err) {
    // Roll back every file mutation so stagingDir never holds partial/corrupted state.
    for (let k = rollbackActions.length - 1; k >= 0; k -= 1) {
      try {
        rollbackActions[k]!();
      } catch {
        // best-effort rollback
      }
    }
    return {
      ok: false,
      code: 'OVERLAY_MATERIALIZE_FAILED',
      status: 500,
      message: err instanceof Error ? err.message.slice(0, 300) : 'Atomic overlay materialization failed.',
    };
  } finally {
    safeCleanupDir(stagingParent, tempStageDir);
    safeCleanupDir(stagingParent, rollbackDir);
  }
}

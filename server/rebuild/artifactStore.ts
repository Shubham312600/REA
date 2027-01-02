/**
 * Confined artifact & chunked binary upload store for `server/rebuild/hostServer.ts`.
 *
 * Security invariants:
 * - Strict identifier validation and `path.resolve` + trailing `path.sep` containment.
 * - Resolves nearest existing ancestor via `realpathSync` to block symlink traversal escapes.
 * - Verifies per-chunk (optional) and final whole-file SHA-256 + byte length before exposing artifacts.
 * - Enforces per-owner isolation, size limits, active upload caps, and TTL expiry with safe cleanup.
 * - Never deletes files outside the configured `workspaceRoot`.
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
  type ReadStream,
} from 'node:fs';
import path from 'node:path';
import type { RebuildServiceResult } from './contracts';

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.apk',
  '.apks',
  '.xapk',
  '.zip',
  '.dex',
  '.smali',
  '.xml',
  '.arsc',
  '.json',
]);

export const DEFAULT_MAX_ARTIFACT_BYTES = 250 * 1024 * 1024; // 250 MiB
export const DEFAULT_MAX_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB
export const DEFAULT_MAX_ACTIVE_UPLOADS_PER_OWNER = 5;
export const DEFAULT_ARTIFACT_TTL_MS = 60 * 60 * 1000; // 1 hour

export interface ArtifactStoreOptions {
  workspaceRoot: string;
  maxArtifactBytes?: number;
  maxChunkBytes?: number;
  maxActiveUploadsPerOwner?: number;
  defaultTtlMs?: number;
  clock?: () => number;
}

export interface ChunkedUploadSession {
  uploadId: string;
  ownerId: string;
  projectId: string;
  fileName: string;
  totalBytes: number;
  chunkSizeBytes: number;
  expectedChunkCount: number;
  expectedSha256: string;
  receivedChunkIndices: number[];
  bytesReceived: number;
  createdAtEpochMs: number;
  expiresAtEpochMs: number;
  finalized: boolean;
}

export interface StoredArtifactRecord {
  artifactId: string;
  ownerId: string;
  projectId: string;
  fileName: string;
  relativePath: string;
  byteSize: number;
  sha256Hex: string;
  contentType: string;
  createdAtEpochMs: number;
  expiresAtEpochMs: number;
}

interface InternalUploadSession extends ChunkedUploadSession {
  sessionDir: string;
  ttlMs: number;
  receivedSizes: Map<number, number>;
}

interface InternalArtifactRecord extends StoredArtifactRecord {
  absolutePath: string;
}

function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_RE.test(value) && !value.includes('..');
}

function isSafeFileName(value: unknown): value is string {
  if (typeof value !== 'string' || !SAFE_FILENAME_RE.test(value) || value.includes('..')) {
    return false;
  }
  const ext = path.extname(value).toLowerCase();
  return ALLOWED_UPLOAD_EXTENSIONS.has(ext);
}

function contentTypeForFile(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.apk') return 'application/vnd.android.package-archive';
  if (ext === '.zip' || ext === '.apks' || ext === '.xapk') return 'application/zip';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.xml') return 'application/xml; charset=utf-8';
  return 'application/octet-stream';
}

/**
 * Resolves a path strictly inside `baseDir`, using `realpathSync` on the nearest
 * existing ancestor so symlinked subdirectories cannot escape confinement.
 */
export function resolveSafeContainedPath(baseDir: string, relativePath: string): string | null {
  if (!relativePath || relativePath.length > 512) return null;
  if (relativePath.startsWith('/') || relativePath.startsWith('\\') || relativePath.includes('\\')) {
    return null;
  }
  if (relativePath.includes('\0') || /^[A-Za-z]:/.test(relativePath)) return null;
  if (/[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(relativePath)) return null;

  const segments = relativePath.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;

  const resolvedBase = existsSync(baseDir) ? realpathSync(baseDir) : path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, ...segments);
  if (!candidate.startsWith(resolvedBase + path.sep)) return null;

  // Walk up to the nearest existing ancestor and verify its realpath stays within resolvedBase.
  let probe = candidate;
  while (!existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (existsSync(probe)) {
    const realProbe = realpathSync(probe);
    if (realProbe !== resolvedBase && !realProbe.startsWith(resolvedBase + path.sep)) {
      return null;
    }
  }

  return candidate;
}

export function sha256HexBuffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export async function sha256HexFile(filePath: string): Promise<{ sha256Hex: string; byteSize: number }> {
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    let byteSize = 0;
    const stream = createReadStream(filePath);
    stream.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      byteSize += buf.byteLength;
      hash.update(buf);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve({ sha256Hex: hash.digest('hex'), byteSize });
    });
  });
}

function safeRmDirInside(baseRoot: string, targetDir: string): void {
  const realBase = existsSync(baseRoot) ? realpathSync(baseRoot) : path.resolve(baseRoot);
  const resolved = path.resolve(targetDir);
  if (resolved !== realBase && resolved.startsWith(realBase + path.sep) && existsSync(resolved)) {
    rmSync(resolved, { recursive: true, force: true });
  }
}

export function createHostArtifactStore(options: ArtifactStoreOptions) {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const maxArtifactBytes = options.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
  const maxChunkBytes = options.maxChunkBytes ?? DEFAULT_MAX_CHUNK_BYTES;
  const maxActiveUploadsPerOwner = options.maxActiveUploadsPerOwner ?? DEFAULT_MAX_ACTIVE_UPLOADS_PER_OWNER;
  const defaultTtlMs = options.defaultTtlMs ?? DEFAULT_ARTIFACT_TTL_MS;
  const clock = options.clock ?? (() => Date.now());

  const uploadsRoot = path.join(workspaceRoot, 'uploads');
  const artifactsRoot = path.join(workspaceRoot, 'artifacts');
  mkdirSync(uploadsRoot, { recursive: true });
  mkdirSync(artifactsRoot, { recursive: true });

  const uploads = new Map<string, InternalUploadSession>();
  const artifacts = new Map<string, InternalArtifactRecord>();

  function toPublicUpload(s: InternalUploadSession): ChunkedUploadSession {
    return {
      uploadId: s.uploadId,
      ownerId: s.ownerId,
      projectId: s.projectId,
      fileName: s.fileName,
      totalBytes: s.totalBytes,
      chunkSizeBytes: s.chunkSizeBytes,
      expectedChunkCount: s.expectedChunkCount,
      expectedSha256: s.expectedSha256,
      receivedChunkIndices: Array.from(s.receivedSizes.keys()).sort((a, b) => a - b),
      bytesReceived: s.bytesReceived,
      createdAtEpochMs: s.createdAtEpochMs,
      expiresAtEpochMs: s.expiresAtEpochMs,
      finalized: s.finalized,
    };
  }

  function toPublicArtifact(a: InternalArtifactRecord): StoredArtifactRecord {
    return {
      artifactId: a.artifactId,
      ownerId: a.ownerId,
      projectId: a.projectId,
      fileName: a.fileName,
      relativePath: a.relativePath,
      byteSize: a.byteSize,
      sha256Hex: a.sha256Hex,
      contentType: a.contentType,
      createdAtEpochMs: a.createdAtEpochMs,
      expiresAtEpochMs: a.expiresAtEpochMs,
    };
  }

  function cleanupExpired(): { expiredUploads: number; expiredArtifacts: number } {
    const now = clock();
    let expiredUploads = 0;
    let expiredArtifacts = 0;

    for (const [id, session] of uploads.entries()) {
      if (now >= session.expiresAtEpochMs) {
        safeRmDirInside(workspaceRoot, session.sessionDir);
        uploads.delete(id);
        expiredUploads++;
      }
    }

    for (const [id, record] of artifacts.entries()) {
      if (now >= record.expiresAtEpochMs) {
        safeRmDirInside(workspaceRoot, path.dirname(record.absolutePath));
        artifacts.delete(id);
        expiredArtifacts++;
      }
    }

    return { expiredUploads, expiredArtifacts };
  }

  function initUpload(input: {
    ownerId: string;
    projectId: unknown;
    fileName: unknown;
    totalBytes: unknown;
    expectedSha256: unknown;
    chunkSizeBytes?: unknown;
    ttlMs?: unknown;
  }): RebuildServiceResult<ChunkedUploadSession> {
    cleanupExpired();

    if (!isSafeId(input.ownerId)) {
      return { ok: false, code: 'INVALID_OWNER', status: 400, message: 'Invalid owner identifier.' };
    }
    if (!isSafeId(input.projectId)) {
      return { ok: false, code: 'INVALID_PROJECT_ID', status: 400, message: 'Invalid project identifier.' };
    }
    if (!isSafeFileName(input.fileName)) {
      return {
        ok: false,
        code: 'INVALID_FILE_NAME',
        status: 400,
        message: 'fileName must be a safe basename with an allowed archive/build extension.',
      };
    }

    const totalBytes = typeof input.totalBytes === 'number' ? input.totalBytes : -1;
    if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0 || totalBytes > maxArtifactBytes) {
      return {
        ok: false,
        code: 'INVALID_UPLOAD_SIZE',
        status: 400,
        message: `totalBytes must be between 1 and ${maxArtifactBytes}.`,
      };
    }

    const expectedSha256 =
      typeof input.expectedSha256 === 'string' ? input.expectedSha256.trim().toLowerCase() : '';
    if (!SHA256_RE.test(expectedSha256)) {
      return {
        ok: false,
        code: 'INVALID_EXPECTED_HASH',
        status: 400,
        message: 'expectedSha256 must be a 64-character hex SHA-256 digest.',
      };
    }

    const rawChunkSize =
      typeof input.chunkSizeBytes === 'number' && Number.isSafeInteger(input.chunkSizeBytes)
        ? input.chunkSizeBytes
        : maxChunkBytes;
    const chunkSizeBytes = Math.max(1024, Math.min(rawChunkSize, maxChunkBytes));
    const expectedChunkCount = Math.ceil(totalBytes / chunkSizeBytes);
    if (expectedChunkCount > 2048) {
      return {
        ok: false,
        code: 'TOO_MANY_CHUNKS',
        status: 400,
        message: 'Upload requires too many chunks; increase chunkSizeBytes.',
      };
    }

    let activeForOwner = 0;
    for (const s of uploads.values()) {
      if (s.ownerId === input.ownerId && !s.finalized) activeForOwner++;
    }
    if (activeForOwner >= maxActiveUploadsPerOwner) {
      return {
        ok: false,
        code: 'UPLOAD_LIMIT_EXCEEDED',
        status: 429,
        message: `Owner already has ${activeForOwner} active upload session(s).`,
      };
    }

    const uploadId = `upl_${randomUUID().replace(/-/g, '')}`;
    const sessionDir = resolveSafeContainedPath(uploadsRoot, `${input.ownerId}/${uploadId}`);
    if (!sessionDir) {
      return { ok: false, code: 'CONTAINMENT_ERROR', status: 500, message: 'Failed to allocate upload workspace.' };
    }
    mkdirSync(sessionDir, { recursive: true });

    const now = clock();
    const ttlMs =
      typeof input.ttlMs === 'number' && Number.isSafeInteger(input.ttlMs) && input.ttlMs > 0
        ? Math.min(input.ttlMs, 24 * 60 * 60 * 1000)
        : defaultTtlMs;

    const session: InternalUploadSession = {
      uploadId,
      ownerId: input.ownerId,
      projectId: input.projectId,
      fileName: input.fileName,
      totalBytes,
      chunkSizeBytes,
      expectedChunkCount,
      expectedSha256,
      receivedChunkIndices: [],
      bytesReceived: 0,
      createdAtEpochMs: now,
      expiresAtEpochMs: now + ttlMs,
      finalized: false,
      sessionDir,
      ttlMs,
      receivedSizes: new Map(),
    };
    uploads.set(uploadId, session);
    return { ok: true, data: toPublicUpload(session) };
  }

  function writeUploadChunk(input: {
    ownerId: string;
    uploadId: string;
    chunkIndex: number;
    data: Buffer;
    expectedChunkSha256?: string | null;
  }): RebuildServiceResult<ChunkedUploadSession> {
    cleanupExpired();
    const session = uploads.get(input.uploadId);
    if (!session) {
      return { ok: false, code: 'UPLOAD_NOT_FOUND', status: 404, message: 'Upload session not found or expired.' };
    }
    if (session.ownerId !== input.ownerId) {
      return { ok: false, code: 'FORBIDDEN', status: 403, message: 'Access to another owner’s upload is denied.' };
    }
    if (session.finalized) {
      return { ok: false, code: 'UPLOAD_ALREADY_FINALIZED', status: 409, message: 'Upload session is already finalized.' };
    }
    if (
      !Number.isSafeInteger(input.chunkIndex) ||
      input.chunkIndex < 0 ||
      input.chunkIndex >= session.expectedChunkCount
    ) {
      return { ok: false, code: 'INVALID_CHUNK_INDEX', status: 400, message: 'Chunk index out of bounds.' };
    }
    if (input.data.byteLength <= 0 || input.data.byteLength > session.chunkSizeBytes) {
      return {
        ok: false,
        code: 'INVALID_CHUNK_SIZE',
        status: 400,
        message: `Chunk byte length must be between 1 and ${session.chunkSizeBytes}.`,
      };
    }

    const isLast = input.chunkIndex === session.expectedChunkCount - 1;
    const expectedSize = isLast
      ? session.totalBytes - session.chunkSizeBytes * (session.expectedChunkCount - 1)
      : session.chunkSizeBytes;
    if (input.data.byteLength !== expectedSize) {
      return {
        ok: false,
        code: 'CHUNK_SIZE_MISMATCH',
        status: 400,
        message: `Chunk ${input.chunkIndex} must be exactly ${expectedSize} bytes.`,
      };
    }

    if (input.expectedChunkSha256 && input.expectedChunkSha256.trim()) {
      const want = input.expectedChunkSha256.trim().toLowerCase();
      if (!SHA256_RE.test(want)) {
        return { ok: false, code: 'INVALID_CHUNK_HASH', status: 400, message: 'Invalid X-Chunk-Sha256 header.' };
      }
      const got = sha256HexBuffer(input.data);
      if (got !== want) {
        return {
          ok: false,
          code: 'CHUNK_SHA256_MISMATCH',
          status: 400,
          message: `Chunk ${input.chunkIndex} SHA-256 digest did not match X-Chunk-Sha256.`,
        };
      }
    }

    const chunkPath = resolveSafeContainedPath(session.sessionDir, `chunk_${String(input.chunkIndex).padStart(6, '0')}.part`);
    if (!chunkPath) {
      return { ok: false, code: 'CONTAINMENT_ERROR', status: 500, message: 'Failed to resolve chunk path.' };
    }

    const tmpPath = `${chunkPath}.tmp`;
    const fd = openSync(tmpPath, 'w', 0o600);
    try {
      writeSync(fd, input.data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, chunkPath);

    const prevSize = session.receivedSizes.get(input.chunkIndex) ?? 0;
    session.receivedSizes.set(input.chunkIndex, input.data.byteLength);
    session.bytesReceived += input.data.byteLength - prevSize;

    return { ok: true, data: toPublicUpload(session) };
  }

  async function finalizeUpload(input: {
    ownerId: string;
    uploadId: string;
  }): Promise<RebuildServiceResult<StoredArtifactRecord>> {
    cleanupExpired();
    const session = uploads.get(input.uploadId);
    if (!session) {
      return { ok: false, code: 'UPLOAD_NOT_FOUND', status: 404, message: 'Upload session not found or expired.' };
    }
    if (session.ownerId !== input.ownerId) {
      return { ok: false, code: 'FORBIDDEN', status: 403, message: 'Access to another owner’s upload is denied.' };
    }
    if (session.finalized) {
      return { ok: false, code: 'UPLOAD_ALREADY_FINALIZED', status: 409, message: 'Upload session already finalized.' };
    }
    if (session.receivedSizes.size !== session.expectedChunkCount) {
      return {
        ok: false,
        code: 'MISSING_CHUNKS',
        status: 409,
        message: `Received ${session.receivedSizes.size}/${session.expectedChunkCount} chunks.`,
      };
    }

    const artifactId = `art_${randomUUID().replace(/-/g, '')}`;
    const relPath = `artifacts/${session.ownerId}/${session.projectId}/${artifactId}/${session.fileName}`;
    const destPath = resolveSafeContainedPath(workspaceRoot, relPath);
    if (!destPath) {
      return { ok: false, code: 'CONTAINMENT_ERROR', status: 500, message: 'Failed to allocate artifact path.' };
    }
    mkdirSync(path.dirname(destPath), { recursive: true });

    const tmpDest = `${destPath}.assembling`;
    const hash = createHash('sha256');
    let assembledBytes = 0;

    const fd = openSync(tmpDest, 'w', 0o600);
    try {
      for (let i = 0; i < session.expectedChunkCount; i++) {
        const chunkPath = resolveSafeContainedPath(
          session.sessionDir,
          `chunk_${String(i).padStart(6, '0')}.part`,
        );
        if (!chunkPath || !existsSync(chunkPath)) {
          closeSync(fd);
          safeRmDirInside(workspaceRoot, path.dirname(destPath));
          return { ok: false, code: 'MISSING_CHUNKS', status: 409, message: `Chunk ${i} missing on disk.` };
        }
        const chunkBuf = readFileSync(chunkPath);
        hash.update(chunkBuf);
        writeSync(fd, chunkBuf);
        assembledBytes += chunkBuf.byteLength;
      }
      fsyncSync(fd);
    } finally {
      try {
        closeSync(fd);
      } catch {
        // already closed in error branch
      }
    }

    const actualSha256 = hash.digest('hex');
    if (assembledBytes !== session.totalBytes || actualSha256 !== session.expectedSha256) {
      safeRmDirInside(workspaceRoot, path.dirname(destPath));
      safeRmDirInside(workspaceRoot, session.sessionDir);
      uploads.delete(session.uploadId);
      return {
        ok: false,
        code: assembledBytes !== session.totalBytes ? 'UPLOAD_SIZE_MISMATCH' : 'UPLOAD_SHA256_MISMATCH',
        status: 400,
        message: 'Assembled upload failed byte-size or SHA-256 verification and was discarded.',
      };
    }

    renameSync(tmpDest, destPath);
    safeRmDirInside(workspaceRoot, session.sessionDir);
    session.finalized = true;
    uploads.delete(session.uploadId);

    const now = clock();
    const record: InternalArtifactRecord = {
      artifactId,
      ownerId: session.ownerId,
      projectId: session.projectId,
      fileName: session.fileName,
      relativePath: relPath,
      byteSize: assembledBytes,
      sha256Hex: actualSha256,
      contentType: contentTypeForFile(session.fileName),
      createdAtEpochMs: now,
      expiresAtEpochMs: now + session.ttlMs,
      absolutePath: destPath,
    };
    artifacts.set(artifactId, record);
    return { ok: true, data: toPublicArtifact(record) };
  }

  function abortUpload(
    uploadId: string,
    requesterOwnerId: string,
  ): RebuildServiceResult<{ aborted: true; uploadId: string }> {
    cleanupExpired();
    const session = uploads.get(uploadId);
    if (!session) {
      return { ok: false, code: 'UPLOAD_NOT_FOUND', status: 404, message: 'Upload session not found or already cleaned up.' };
    }
    if (session.ownerId !== requesterOwnerId) {
      return { ok: false, code: 'FORBIDDEN', status: 403, message: 'Cannot abort another owner’s upload.' };
    }
    if (session.finalized) {
      return { ok: false, code: 'UPLOAD_ALREADY_FINALIZED', status: 409, message: 'Upload session is already finalized.' };
    }
    safeRmDirInside(workspaceRoot, session.sessionDir);
    uploads.delete(uploadId);
    return { ok: true, data: { aborted: true, uploadId } };
  }

  async function registerExistingWorkspaceFile(input: {
    ownerId: string;
    projectId: string;
    relativePath: string;
    ttlMs?: number;
  }): Promise<RebuildServiceResult<StoredArtifactRecord>> {
    cleanupExpired();
    if (!isSafeId(input.ownerId) || !isSafeId(input.projectId)) {
      return { ok: false, code: 'INVALID_IDENTIFIER', status: 400, message: 'Invalid owner or project identifier.' };
    }
    const normalizedNamespace = input.relativePath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    if (
      (normalizedNamespace.startsWith('artifacts/') &&
        !normalizedNamespace.startsWith(`artifacts/${input.ownerId}/`)) ||
      (normalizedNamespace.startsWith('projects/') &&
        !normalizedNamespace.startsWith(`projects/${input.ownerId}/`))
    ) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        status: 403,
        message: 'Cannot register artifact inside another tenant namespace.',
      };
    }
    const resolved = resolveSafeContainedPath(workspaceRoot, input.relativePath);
    if (!resolved || !existsSync(resolved)) {
      return { ok: false, code: 'ARTIFACT_FILE_MISSING', status: 404, message: 'Workspace output file not found.' };
    }
    const st = statSync(resolved);
    if (!st.isFile() || st.size <= 0 || st.size > maxArtifactBytes) {
      return { ok: false, code: 'INVALID_ARTIFACT_FILE', status: 400, message: 'Artifact must be a non-empty file within size limits.' };
    }

    const { sha256Hex, byteSize } = await sha256HexFile(resolved);
    const artifactId = `art_${randomUUID().replace(/-/g, '')}`;
    const fileName = path.basename(resolved);
    const now = clock();
    const record: InternalArtifactRecord = {
      artifactId,
      ownerId: input.ownerId,
      projectId: input.projectId,
      fileName,
      relativePath: input.relativePath,
      byteSize,
      sha256Hex,
      contentType: contentTypeForFile(fileName),
      createdAtEpochMs: now,
      expiresAtEpochMs: now + (input.ttlMs ?? defaultTtlMs),
      absolutePath: resolved,
    };
    artifacts.set(artifactId, record);
    return { ok: true, data: toPublicArtifact(record) };
  }

  function getArtifact(artifactId: string, requesterOwnerId: string): RebuildServiceResult<StoredArtifactRecord> {
    cleanupExpired();
    const rec = artifacts.get(artifactId);
    if (!rec) {
      return { ok: false, code: 'ARTIFACT_NOT_FOUND', status: 404, message: 'Artifact not found or expired.' };
    }
    if (rec.ownerId !== requesterOwnerId) {
      return { ok: false, code: 'FORBIDDEN', status: 403, message: 'Access to another owner’s artifact is denied.' };
    }
    if (clock() >= rec.expiresAtEpochMs) {
      safeRmDirInside(workspaceRoot, path.dirname(rec.absolutePath));
      artifacts.delete(artifactId);
      return { ok: false, code: 'ARTIFACT_EXPIRED', status: 410, message: 'Artifact has expired and was removed.' };
    }
    if (!existsSync(rec.absolutePath)) {
      artifacts.delete(artifactId);
      return { ok: false, code: 'ARTIFACT_NOT_FOUND', status: 404, message: 'Artifact file no longer exists on disk.' };
    }
    return { ok: true, data: toPublicArtifact(rec) };
  }

  function openArtifactStream(
    artifactId: string,
    requesterOwnerId: string,
    range?: { start: number; end: number },
  ): RebuildServiceResult<{ record: StoredArtifactRecord; stream: ReadStream; start: number; end: number }> {
    const meta = getArtifact(artifactId, requesterOwnerId);
    if (!meta.ok) return meta;
    const internal = artifacts.get(artifactId)!;
    const start = range ? Math.max(0, range.start) : 0;
    const end = range ? Math.min(internal.byteSize - 1, range.end) : internal.byteSize - 1;
    if (start > end || start >= internal.byteSize) {
      return { ok: false, code: 'RANGE_NOT_SATISFIABLE', status: 416, message: 'Requested byte range is outside artifact bounds.' };
    }
    const stream = createReadStream(internal.absolutePath, { start, end });
    return { ok: true, data: { record: meta.data, stream, start, end } };
  }

  function deleteArtifact(artifactId: string, requesterOwnerId: string): RebuildServiceResult<{ deleted: true; artifactId: string }> {
    cleanupExpired();
    const rec = artifacts.get(artifactId);
    if (!rec) {
      return { ok: false, code: 'ARTIFACT_NOT_FOUND', status: 404, message: 'Artifact not found or already deleted.' };
    }
    if (rec.ownerId !== requesterOwnerId) {
      return { ok: false, code: 'FORBIDDEN', status: 403, message: 'Cannot delete another owner’s artifact.' };
    }
    // Only remove the dedicated artifact directory when it lives under artifactsRoot.
    const parent = path.dirname(rec.absolutePath);
    if (parent.startsWith(artifactsRoot + path.sep)) {
      safeRmDirInside(artifactsRoot, parent);
    }
    artifacts.delete(artifactId);
    return { ok: true, data: { deleted: true, artifactId } };
  }

  function getWorkspaceCounts(): { uploads: number; artifacts: number; diskUploadDirs: number } {
    let diskUploadDirs = 0;
    try {
      if (existsSync(uploadsRoot)) diskUploadDirs = readdirSync(uploadsRoot).length;
    } catch {
      diskUploadDirs = 0;
    }
    return { uploads: uploads.size, artifacts: artifacts.size, diskUploadDirs };
  }

  function findArtifactBySha256(
    ownerId: string,
    projectId: string,
    sha256Hex: string,
  ): { artifactId: string; relativePath: string; fileName: string; byteSize: number; sha256Hex: string } | null {
    cleanupExpired();
    const targetSha = sha256Hex.trim().toLowerCase();
    if (!targetSha || targetSha.length !== 64) return null;
    for (const rec of artifacts.values()) {
      if (rec.ownerId !== ownerId || rec.projectId !== projectId) continue;
      if (rec.sha256Hex.toLowerCase() !== targetSha) continue;
      if (!existsSync(rec.absolutePath)) continue;
      return {
        artifactId: rec.artifactId,
        relativePath: rec.relativePath,
        fileName: rec.fileName,
        byteSize: rec.byteSize,
        sha256Hex: rec.sha256Hex,
      };
    }
    return null;
  }

  return {
    workspaceRoot,
    initUpload,
    writeUploadChunk,
    finalizeUpload,
    abortUpload,
    registerExistingWorkspaceFile,
    getArtifact,
    findArtifactBySha256,
    openArtifactStream,
    deleteArtifact,
    cleanupExpired,
    getWorkspaceCounts,
  };
}

export type HostArtifactStore = ReturnType<typeof createHostArtifactStore>;

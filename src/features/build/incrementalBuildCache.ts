/**
 * Incremental build cache for deterministic stage reuse across APK rebuilds.
 */

import { sha256HexString } from '../../core/security';
import {
  REBUILD_PIPELINE_STAGES,
  findForbiddenSecretKeys,
  type RebuildStage,
} from './buildContracts';

export const INCREMENTAL_CACHE_SCHEMA_VERSION = 1 as const;
export const DEFAULT_MAX_CACHE_BYTES = 64 * 1024 * 1024;
export const DEFAULT_MAX_CACHE_ENTRIES = 256;

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export type CacheLookupStatus =
  | 'HIT'
  | 'MISS_NOT_FOUND'
  | 'MISS_KEY_CHANGED'
  | 'MISS_TOOLCHAIN_CHANGED'
  | 'MISS_ARTIFACT_CORRUPT'
  | 'BYPASSED_CLEAN_MODE'
  | 'BYPASSED_SIGNING_CUSTODY';

export interface CacheArtifactRef {
  relativePath: string;
  sha256Hex: string;
  byteSize: number;
}

export interface StageCacheKeyInput {
  stage: RebuildStage;
  sourceApkSha256: string;
  inputEntryHashes: Readonly<Record<string, string>>;
  toolchainId: string;
  toolchainVersion: string;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  signingCertSha256?: string | null;
}

export interface IncrementalCacheEntry {
  stage: RebuildStage;
  cacheKey: string;
  sourceApkSha256: string;
  toolchainId: string;
  toolchainVersion: string;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  signingCertSha256: string | null;
  inputPaths: string[];
  artifactDigestSha256: string;
  artifacts: CacheArtifactRef[];
  byteSize: number;
  storedAtIso: string;
  lastAccessedAtMs: number;
}

export interface IncrementalCacheLookupOptions {
  mode?: 'clean' | 'incremental';
  actualArtifactDigestSha256?: string | null;
  signingCustodyChanged?: boolean;
}

export interface IncrementalCacheLookupResult {
  stage: RebuildStage;
  status: CacheLookupStatus;
  reusable: boolean;
  reason: string;
  entry: IncrementalCacheEntry | null;
}

export interface SerializedIncrementalBuildCache {
  schemaVersion: typeof INCREMENTAL_CACHE_SCHEMA_VERSION;
  exportedAtIso: string;
  entries: IncrementalCacheEntry[];
}

export interface IncrementalBuildCacheOptions {
  maxBytes?: number;
  maxEntries?: number;
  nowMs?: () => number;
  nowIso?: () => string;
}

export interface StageReusePlanInputItem {
  cacheKey: string;
  toolchainId: string;
  toolchainVersion: string;
  actualArtifactDigestSha256?: string | null;
  signingCustodyChanged?: boolean;
}

export interface StageReusePlanItem {
  stage: RebuildStage;
  action: 'reuse' | 'run';
  lookupStatus: CacheLookupStatus;
  reason: string;
  cachedArtifactDigestSha256: string | null;
  invalidatedByStage: RebuildStage | null;
}

export interface StageReusePlan {
  mode: 'clean' | 'incremental';
  items: StageReusePlanItem[];
  reusableStages: RebuildStage[];
  stagesToRun: RebuildStage[];
  hitCount: number;
  missCount: number;
}

export function normalizeCacheEntryPath(rawPath: string): string {
  return rawPath.replaceAll('\\', '/').replace(/^\.\/+/, '').replace(/^\/+/, '').trim();
}

function isValidSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

function cloneArtifactRef(ref: CacheArtifactRef): CacheArtifactRef {
  return {
    relativePath: ref.relativePath,
    sha256Hex: ref.sha256Hex.toLowerCase(),
    byteSize: ref.byteSize,
  };
}

function cloneEntry(entry: IncrementalCacheEntry): IncrementalCacheEntry {
  return {
    stage: entry.stage,
    cacheKey: entry.cacheKey.toLowerCase(),
    sourceApkSha256: entry.sourceApkSha256.toLowerCase(),
    toolchainId: entry.toolchainId,
    toolchainVersion: entry.toolchainVersion,
    targetApiLevel: entry.targetApiLevel,
    alignNative16Kb: entry.alignNative16Kb,
    signingCertSha256: entry.signingCertSha256 ? entry.signingCertSha256.toLowerCase() : null,
    inputPaths: [...entry.inputPaths],
    artifactDigestSha256: entry.artifactDigestSha256.toLowerCase(),
    artifacts: entry.artifacts.map(cloneArtifactRef),
    byteSize: entry.byteSize,
    storedAtIso: entry.storedAtIso,
    lastAccessedAtMs: entry.lastAccessedAtMs,
  };
}

function isStageName(value: unknown): value is RebuildStage {
  return typeof value === 'string' && (REBUILD_PIPELINE_STAGES as readonly string[]).includes(value);
}

function stageUsesSigningCertInKey(stage: RebuildStage): boolean {
  return stage === 'SIGN_APK' || stage === 'VERIFY_OUTPUT' || stage === 'COMPARE_AND_REPORT';
}

export async function computeStageCacheKey(input: StageCacheKeyInput): Promise<string> {
  const forbidden = findForbiddenSecretKeys(input);
  if (forbidden.length > 0) {
    throw new Error(`Forbidden secret or shell key(s) in cache key input: ${forbidden.join(', ')}`);
  }
  if (!isStageName(input.stage)) {
    throw new Error(`Unknown rebuild stage for cache key: ${String(input.stage)}`);
  }
  if (!isValidSha256(input.sourceApkSha256)) {
    throw new Error('sourceApkSha256 must be a valid 64-character hex SHA-256 digest.');
  }
  if (!input.toolchainId.trim() || !input.toolchainVersion.trim()) {
    throw new Error('toolchainId and toolchainVersion are required to compute a cache key.');
  }
  if (!Number.isInteger(input.targetApiLevel) || input.targetApiLevel < 1) {
    throw new Error('targetApiLevel must be a positive integer.');
  }
  if (
    input.signingCertSha256 !== undefined &&
    input.signingCertSha256 !== null &&
    !isValidSha256(input.signingCertSha256)
  ) {
    throw new Error('signingCertSha256 must be null or a valid 64-character hex SHA-256 digest.');
  }

  const normalizedInputs: Array<[string, string]> = [];
  for (const [rawPath, digest] of Object.entries(input.inputEntryHashes)) {
    const cleanPath = normalizeCacheEntryPath(rawPath);
    if (!cleanPath) throw new Error('Cache key input entry path must not be empty.');
    if (!isValidSha256(digest)) {
      throw new Error(`Input entry "${cleanPath}" has invalid SHA-256 digest.`);
    }
    normalizedInputs.push([cleanPath, digest.toLowerCase()]);
  }
  normalizedInputs.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalPayload = {
    schemaVersion: INCREMENTAL_CACHE_SCHEMA_VERSION,
    stage: input.stage,
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    inputEntries: normalizedInputs,
    toolchainId: input.toolchainId.trim(),
    toolchainVersion: input.toolchainVersion.trim(),
    targetApiLevel: input.targetApiLevel,
    alignNative16Kb: Boolean(input.alignNative16Kb),
    signingCertSha256: stageUsesSigningCertInKey(input.stage)
      ? (input.signingCertSha256 ? input.signingCertSha256.toLowerCase() : null)
      : null,
  };

  return sha256HexString(JSON.stringify(canonicalPayload));
}

function validateEntryIntegrity(entry: IncrementalCacheEntry): string | null {
  const forbidden = findForbiddenSecretKeys(entry);
  if (forbidden.length > 0) {
    return `Forbidden key(s) found in cached entry: ${forbidden.join(', ')}`;
  }
  if (!isStageName(entry.stage)) return `Invalid cached stage name: ${String(entry.stage)}`;
  if (!isValidSha256(entry.cacheKey)) return 'Cached entry cacheKey is not a valid SHA-256 digest.';
  if (!isValidSha256(entry.sourceApkSha256)) return 'Cached entry sourceApkSha256 is not a valid SHA-256 digest.';
  if (!isValidSha256(entry.artifactDigestSha256)) return 'Cached entry artifactDigestSha256 is not a valid SHA-256 digest.';
  if (entry.signingCertSha256 !== null && !isValidSha256(entry.signingCertSha256)) {
    return 'Cached entry signingCertSha256 is not a valid SHA-256 digest.';
  }
  if (!Number.isFinite(entry.byteSize) || entry.byteSize < 0) return 'Cached entry byteSize is invalid.';
  if (!Number.isFinite(entry.lastAccessedAtMs)) return 'Cached entry lastAccessedAtMs is invalid.';
  if (!Array.isArray(entry.inputPaths) || entry.inputPaths.some((p) => typeof p !== 'string')) {
    return 'Cached entry inputPaths must be an array of strings.';
  }
  if (!Array.isArray(entry.artifacts)) return 'Cached entry artifacts must be an array.';
  for (const artifact of entry.artifacts) {
    if (!artifact.relativePath || typeof artifact.relativePath !== 'string') {
      return 'Cached artifact reference is missing relativePath.';
    }
    if (!isValidSha256(artifact.sha256Hex)) {
      return `Cached artifact "${artifact.relativePath}" has invalid SHA-256 digest.`;
    }
    if (!Number.isFinite(artifact.byteSize) || artifact.byteSize < 0) {
      return `Cached artifact "${artifact.relativePath}" has invalid byteSize.`;
    }
  }
  return null;
}

export class IncrementalBuildCacheStore {
  private readonly entries = new Map<RebuildStage, IncrementalCacheEntry>();
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly nowMs: () => number;
  private readonly nowIso: () => string;

  constructor(options: IncrementalBuildCacheOptions = {}) {
    this.maxBytes = Math.max(0, options.maxBytes ?? DEFAULT_MAX_CACHE_BYTES);
    this.maxEntries = Math.max(0, options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.nowIso = options.nowIso ?? (() => new Date().toISOString());
  }

  get(
    stage: RebuildStage,
    expectedCacheKey: string,
    expectedToolchainId: string,
    expectedToolchainVersion: string,
    options: IncrementalCacheLookupOptions = {},
  ): IncrementalCacheLookupResult {
    const mode = options.mode ?? 'incremental';
    if (mode === 'clean') {
      return {
        stage,
        status: 'BYPASSED_CLEAN_MODE',
        reusable: false,
        reason: 'Clean build mode bypasses all cached stage outputs.',
        entry: null,
      };
    }
    if (stage === 'SIGN_APK' && options.signingCustodyChanged) {
      return {
        stage,
        status: 'BYPASSED_SIGNING_CUSTODY',
        reusable: false,
        reason: 'Signing key custody changed; SIGN_APK must execute fresh.',
        entry: null,
      };
    }
    const entry = this.entries.get(stage);
    if (!entry) {
      return {
        stage,
        status: 'MISS_NOT_FOUND',
        reusable: false,
        reason: `No cached entry exists for stage ${stage}.`,
        entry: null,
      };
    }
    const integrityError = validateEntryIntegrity(entry);
    if (integrityError) {
      this.entries.delete(stage);
      return {
        stage,
        status: 'MISS_ARTIFACT_CORRUPT',
        reusable: false,
        reason: `Cached entry rejected and evicted: ${integrityError}`,
        entry: null,
      };
    }
    if (
      entry.toolchainId !== expectedToolchainId.trim() ||
      entry.toolchainVersion !== expectedToolchainVersion.trim()
    ) {
      return {
        stage,
        status: 'MISS_TOOLCHAIN_CHANGED',
        reusable: false,
        reason: `Toolchain changed from ${entry.toolchainId}@${entry.toolchainVersion} to ${expectedToolchainId}@${expectedToolchainVersion}.`,
        entry: null,
      };
    }
    if (!isValidSha256(expectedCacheKey) || entry.cacheKey !== expectedCacheKey.toLowerCase()) {
      return {
        stage,
        status: 'MISS_KEY_CHANGED',
        reusable: false,
        reason: `Input digest or build settings changed for stage ${stage}.`,
        entry: null,
      };
    }
    if (options.actualArtifactDigestSha256 !== undefined && options.actualArtifactDigestSha256 !== null) {
      if (
        !isValidSha256(options.actualArtifactDigestSha256) ||
        options.actualArtifactDigestSha256.toLowerCase() !== entry.artifactDigestSha256
      ) {
        this.entries.delete(stage);
        return {
          stage,
          status: 'MISS_ARTIFACT_CORRUPT',
          reusable: false,
          reason: `Cached artifact digest mismatch for stage ${stage}; entry evicted.`,
          entry: null,
        };
      }
    }
    entry.lastAccessedAtMs = this.nowMs();
    return {
      stage,
      status: 'HIT',
      reusable: true,
      reason: `Cache hit verified for stage ${stage}.`,
      entry: cloneEntry(entry),
    };
  }

  set(
    input: Omit<IncrementalCacheEntry, 'storedAtIso' | 'lastAccessedAtMs' | 'byteSize'> & {
      byteSize?: number;
      storedAtIso?: string;
      lastAccessedAtMs?: number;
    },
  ): IncrementalCacheEntry {
    const forbidden = findForbiddenSecretKeys(input);
    if (forbidden.length > 0) {
      throw new Error(`Forbidden secret or shell key(s) in cache entry: ${forbidden.join(', ')}`);
    }
    const computedBytes =
      input.byteSize !== undefined
        ? input.byteSize
        : input.artifacts.reduce((sum, artifact) => sum + artifact.byteSize, 0);
    const normalizedPaths = Array.from(
      new Set(input.inputPaths.map(normalizeCacheEntryPath).filter((p) => p.length > 0)),
    ).sort();
    const candidate: IncrementalCacheEntry = {
      stage: input.stage,
      cacheKey: input.cacheKey.toLowerCase(),
      sourceApkSha256: input.sourceApkSha256.toLowerCase(),
      toolchainId: input.toolchainId.trim(),
      toolchainVersion: input.toolchainVersion.trim(),
      targetApiLevel: input.targetApiLevel,
      alignNative16Kb: Boolean(input.alignNative16Kb),
      signingCertSha256: input.signingCertSha256 ? input.signingCertSha256.toLowerCase() : null,
      inputPaths: normalizedPaths,
      artifactDigestSha256: input.artifactDigestSha256.toLowerCase(),
      artifacts: input.artifacts.map((ref) => ({
        relativePath: normalizeCacheEntryPath(ref.relativePath),
        sha256Hex: ref.sha256Hex.toLowerCase(),
        byteSize: ref.byteSize,
      })),
      byteSize: computedBytes,
      storedAtIso: input.storedAtIso ?? this.nowIso(),
      lastAccessedAtMs: input.lastAccessedAtMs ?? this.nowMs(),
    };
    const integrityError = validateEntryIntegrity(candidate);
    if (integrityError) throw new Error(`Invalid incremental cache entry: ${integrityError}`);
    if (this.maxEntries === 0 || (this.maxBytes > 0 && candidate.byteSize > this.maxBytes)) {
      this.entries.delete(candidate.stage);
      return cloneEntry(candidate);
    }
    this.entries.set(candidate.stage, candidate);
    this.pruneToMaxBytes(this.maxBytes);
    return cloneEntry(candidate);
  }

  invalidateStage(stage: RebuildStage, includeDownstream = false): RebuildStage[] {
    const removed: RebuildStage[] = [];
    const targetIdx = REBUILD_PIPELINE_STAGES.indexOf(stage);
    if (targetIdx === -1) return removed;
    const endIdx = includeDownstream ? REBUILD_PIPELINE_STAGES.length : targetIdx + 1;
    for (let i = targetIdx; i < endIdx; i += 1) {
      const s = REBUILD_PIPELINE_STAGES[i];
      if (this.entries.delete(s)) removed.push(s);
    }
    return removed;
  }

  invalidatePaths(paths: readonly string[]): RebuildStage[] {
    const normalized = new Set(paths.map(normalizeCacheEntryPath).filter((p) => p.length > 0));
    if (normalized.size === 0) return [];
    const invalidated: RebuildStage[] = [];
    for (const [stage, entry] of this.entries.entries()) {
      if (entry.inputPaths.some((p) => normalized.has(p))) {
        this.entries.delete(stage);
        invalidated.push(stage);
      }
    }
    return invalidated;
  }

  pruneToMaxBytes(maxBytes: number = this.maxBytes): RebuildStage[] {
    const evicted: RebuildStage[] = [];
    const overLimit = () => this.totalBytes() > maxBytes || this.entries.size > this.maxEntries;
    if (!overLimit()) return evicted;
    const byLru = Array.from(this.entries.values()).sort(
      (a, b) => a.lastAccessedAtMs - b.lastAccessedAtMs || a.storedAtIso.localeCompare(b.storedAtIso),
    );
    for (const entry of byLru) {
      if (!overLimit()) break;
      if (this.entries.delete(entry.stage)) evicted.push(entry.stage);
    }
    return evicted;
  }

  clear(): void {
    this.entries.clear();
  }

  size(): number {
    return this.entries.size;
  }

  totalBytes(): number {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.byteSize;
    return total;
  }

  listEntries(): IncrementalCacheEntry[] {
    return REBUILD_PIPELINE_STAGES
      .map((stage) => this.entries.get(stage))
      .filter((entry): entry is IncrementalCacheEntry => Boolean(entry))
      .map(cloneEntry);
  }

  exportState(): SerializedIncrementalBuildCache {
    return {
      schemaVersion: INCREMENTAL_CACHE_SCHEMA_VERSION,
      exportedAtIso: this.nowIso(),
      entries: this.listEntries(),
    };
  }

  importState(
    raw: unknown,
  ): { ok: true; importedCount: number; skippedCount: number } | { ok: false; error: string } {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: 'Cache payload must be a JSON object.' };
    }
    const payload = raw as Record<string, unknown>;
    if (payload.schemaVersion !== INCREMENTAL_CACHE_SCHEMA_VERSION) {
      return {
        ok: false,
        error: `Unsupported incremental cache schemaVersion: ${String(payload.schemaVersion)}`,
      };
    }
    if (!Array.isArray(payload.entries)) {
      return { ok: false, error: 'Cache payload entries must be an array.' };
    }
    const forbidden = findForbiddenSecretKeys(payload);
    if (forbidden.length > 0) {
      return {
        ok: false,
        error: `Rejected cache payload containing forbidden key(s): ${forbidden.join(', ')}`,
      };
    }
    let importedCount = 0;
    let skippedCount = 0;
    const staged: IncrementalCacheEntry[] = [];
    for (const item of payload.entries) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        skippedCount += 1;
        continue;
      }
      const entry = item as IncrementalCacheEntry;
      if (validateEntryIntegrity(entry) !== null) {
        skippedCount += 1;
        continue;
      }
      staged.push(cloneEntry(entry));
    }
    this.entries.clear();
    for (const entry of staged) {
      this.entries.set(entry.stage, entry);
      importedCount += 1;
    }
    this.pruneToMaxBytes(this.maxBytes);
    return { ok: true, importedCount, skippedCount };
  }
}

export function planIncrementalStageReuse(input: {
  stages?: ReadonlyArray<RebuildStage>;
  cache: IncrementalBuildCacheStore;
  mode: 'clean' | 'incremental';
  stageInputs: Partial<Record<RebuildStage, StageReusePlanInputItem>>;
  forcedRerunStages?: ReadonlyArray<RebuildStage>;
}): StageReusePlan {
  const orderedStages = input.stages ?? REBUILD_PIPELINE_STAGES;
  const forcedSet = new Set<RebuildStage>(input.forcedRerunStages ?? []);
  const items: StageReusePlanItem[] = [];
  const reusableStages: RebuildStage[] = [];
  const stagesToRun: RebuildStage[] = [];
  let invalidatedByStage: RebuildStage | null = null;

  for (const stage of orderedStages) {
    if (input.mode === 'clean') {
      items.push({
        stage,
        action: 'run',
        lookupStatus: 'BYPASSED_CLEAN_MODE',
        reason: 'Clean build mode requires executing every stage.',
        cachedArtifactDigestSha256: null,
        invalidatedByStage: null,
      });
      stagesToRun.push(stage);
      continue;
    }
    if (invalidatedByStage !== null) {
      items.push({
        stage,
        action: 'run',
        lookupStatus: 'MISS_KEY_CHANGED',
        reason: `Invalidated because upstream stage ${invalidatedByStage} must rerun.`,
        cachedArtifactDigestSha256: null,
        invalidatedByStage,
      });
      stagesToRun.push(stage);
      continue;
    }
    if (forcedSet.has(stage)) {
      invalidatedByStage = stage;
      items.push({
        stage,
        action: 'run',
        lookupStatus: 'MISS_KEY_CHANGED',
        reason: `Stage ${stage} was explicitly marked for rerun by impact closure.`,
        cachedArtifactDigestSha256: null,
        invalidatedByStage: null,
      });
      stagesToRun.push(stage);
      continue;
    }
    const stageInput = input.stageInputs[stage];
    if (!stageInput) {
      invalidatedByStage = stage;
      items.push({
        stage,
        action: 'run',
        lookupStatus: 'MISS_NOT_FOUND',
        reason: `No cache lookup key supplied for stage ${stage}.`,
        cachedArtifactDigestSha256: null,
        invalidatedByStage: null,
      });
      stagesToRun.push(stage);
      continue;
    }
    const lookup = input.cache.get(
      stage,
      stageInput.cacheKey,
      stageInput.toolchainId,
      stageInput.toolchainVersion,
      {
        mode: input.mode,
        actualArtifactDigestSha256: stageInput.actualArtifactDigestSha256,
        signingCustodyChanged: stageInput.signingCustodyChanged,
      },
    );
    if (lookup.reusable && lookup.entry) {
      items.push({
        stage,
        action: 'reuse',
        lookupStatus: lookup.status,
        reason: lookup.reason,
        cachedArtifactDigestSha256: lookup.entry.artifactDigestSha256,
        invalidatedByStage: null,
      });
      reusableStages.push(stage);
    } else {
      invalidatedByStage = stage;
      items.push({
        stage,
        action: 'run',
        lookupStatus: lookup.status,
        reason: lookup.reason,
        cachedArtifactDigestSha256: null,
        invalidatedByStage: null,
      });
      stagesToRun.push(stage);
    }
  }

  return {
    mode: input.mode,
    items,
    reusableStages,
    stagesToRun,
    hitCount: reusableStages.length,
    missCount: stagesToRun.length,
  };
}

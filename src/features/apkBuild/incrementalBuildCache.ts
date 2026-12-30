/**
 * Deterministic, secret-free incremental build stage cache with LRU eviction
 * and downstream stage invalidation propagation.
 */

import {
  REBUILD_PIPELINE_STAGES,
  findForbiddenSecretKeys,
  sha256HexText,
  type BuildJobMode,
  type RebuildStage,
} from './buildContracts';

export const INCREMENTAL_CACHE_SCHEMA_VERSION = 1;

export interface CacheArtifactRecord {
  relativePath: string;
  sha256Hex: string;
  byteSize: number;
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
  artifacts: CacheArtifactRecord[];
  totalBytes: number;
  lastAccessMs: number;
  createdAtIso: string;
}

export interface ComputeStageCacheKeyInput {
  stage: RebuildStage;
  sourceApkSha256: string;
  inputEntryHashes: Record<string, string>;
  toolchainId: string;
  toolchainVersion: string;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  signingCertSha256?: string | null;
}

export async function computeStageCacheKey(input: ComputeStageCacheKeyInput): Promise<string> {
  const forbidden = findForbiddenSecretKeys(input);
  if (forbidden.length > 0) {
    throw new Error(`Cache key input contains forbidden secret key(s): ${forbidden.join(', ')}`);
  }

  const sortedHashes = Object.entries(input.inputEntryHashes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => [k, v.toLowerCase()]);

  const payload = JSON.stringify({
    schema: INCREMENTAL_CACHE_SCHEMA_VERSION,
    stage: input.stage,
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    inputEntryHashes: sortedHashes,
    toolchainId: input.toolchainId,
    toolchainVersion: input.toolchainVersion,
    targetApiLevel: input.targetApiLevel,
    alignNative16Kb: input.alignNative16Kb,
    // Signing cert only affects SIGN_APK and later verification/report stages.
    signingCertSha256:
      input.stage === 'SIGN_APK' ||
      input.stage === 'VERIFY_OUTPUT' ||
      input.stage === 'COMPARE_AND_REPORT'
        ? (input.signingCertSha256?.toLowerCase() ?? null)
        : null,
  });

  return sha256HexText(payload);
}

export type CacheLookupStatus =
  | 'HIT'
  | 'MISS_NOT_FOUND'
  | 'MISS_KEY_CHANGED'
  | 'MISS_TOOLCHAIN_CHANGED'
  | 'MISS_ARTIFACT_CORRUPT'
  | 'BYPASSED_CLEAN_MODE'
  | 'BYPASSED_SIGNING_CUSTODY';

export interface CacheLookupResult {
  status: CacheLookupStatus;
  reusable: boolean;
  entry: IncrementalCacheEntry | null;
}

export class IncrementalBuildCacheStore {
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly nowMs: () => number;
  private readonly nowIso: () => string;
  private readonly byStage = new Map<RebuildStage, IncrementalCacheEntry>();

  constructor(options?: {
    maxBytes?: number;
    maxEntries?: number;
    nowMs?: () => number;
    nowIso?: () => string;
  }) {
    this.maxBytes = Math.max(0, options?.maxBytes ?? 64 * 1024 * 1024);
    this.maxEntries = Math.max(1, options?.maxEntries ?? 64);
    this.nowMs = options?.nowMs ?? (() => Date.now());
    this.nowIso = options?.nowIso ?? (() => new Date().toISOString());
  }

  size(): number {
    return this.byStage.size;
  }

  listEntries(): IncrementalCacheEntry[] {
    return [...this.byStage.values()].sort((a, b) => b.lastAccessMs - a.lastAccessMs);
  }

  set(
    input: Omit<IncrementalCacheEntry, 'totalBytes' | 'lastAccessMs' | 'createdAtIso'> & {
      createdAtIso?: string;
    },
  ): IncrementalCacheEntry {
    const forbidden = findForbiddenSecretKeys(input);
    if (forbidden.length > 0) {
      throw new Error(`Refusing to cache entry with forbidden secret key(s): ${forbidden.join(', ')}`);
    }

    const totalBytes = input.artifacts.reduce((sum, a) => sum + Math.max(0, a.byteSize), 0);
    const entry: IncrementalCacheEntry = {
      ...input,
      inputPaths: [...input.inputPaths],
      artifacts: input.artifacts.map((a) => ({ ...a })),
      totalBytes,
      lastAccessMs: this.nowMs(),
      createdAtIso: input.createdAtIso ?? this.nowIso(),
    };
    this.byStage.set(entry.stage, entry);
    this.prune();
    return entry;
  }

  get(
    stage: RebuildStage,
    cacheKey: string,
    toolchainId: string,
    toolchainVersion: string,
    options?: {
      mode?: BuildJobMode;
      actualArtifactDigestSha256?: string | null;
      signingCustodyChanged?: boolean;
    },
  ): CacheLookupResult {
    if (options?.mode === 'clean') {
      return { status: 'BYPASSED_CLEAN_MODE', reusable: false, entry: null };
    }
    if (stage === 'SIGN_APK' && options?.signingCustodyChanged) {
      return { status: 'BYPASSED_SIGNING_CUSTODY', reusable: false, entry: null };
    }
    const entry = this.byStage.get(stage);
    if (!entry) {
      return { status: 'MISS_NOT_FOUND', reusable: false, entry: null };
    }
    if (entry.toolchainId !== toolchainId || entry.toolchainVersion !== toolchainVersion) {
      return { status: 'MISS_TOOLCHAIN_CHANGED', reusable: false, entry: null };
    }
    if (entry.cacheKey !== cacheKey) {
      return { status: 'MISS_KEY_CHANGED', reusable: false, entry: null };
    }
    if (
      options?.actualArtifactDigestSha256 &&
      options.actualArtifactDigestSha256.toLowerCase() !== entry.artifactDigestSha256.toLowerCase()
    ) {
      this.byStage.delete(stage);
      return { status: 'MISS_ARTIFACT_CORRUPT', reusable: false, entry: null };
    }
    entry.lastAccessMs = this.nowMs();
    return { status: 'HIT', reusable: true, entry };
  }

  exportState(): { schemaVersion: number; entries: IncrementalCacheEntry[] } {
    return {
      schemaVersion: INCREMENTAL_CACHE_SCHEMA_VERSION,
      entries: this.listEntries().map((e) => ({
        ...e,
        inputPaths: [...e.inputPaths],
        artifacts: e.artifacts.map((a) => ({ ...a })),
      })),
    };
  }

  importState(raw: unknown): { ok: true; importedCount: number } | { ok: false; error: string } {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: 'Cache state payload must be an object.' };
    }
    const obj = raw as { schemaVersion?: unknown; entries?: unknown };
    if (obj.schemaVersion !== INCREMENTAL_CACHE_SCHEMA_VERSION || !Array.isArray(obj.entries)) {
      return { ok: false, error: 'Unsupported incremental cache schema version.' };
    }
    if (findForbiddenSecretKeys(raw).length > 0) {
      return { ok: false, error: 'Cache state contains forbidden secret keys.' };
    }
    let importedCount = 0;
    for (const item of obj.entries) {
      const entry = item as IncrementalCacheEntry;
      if (!entry?.stage || !entry?.cacheKey) continue;
      this.byStage.set(entry.stage, { ...entry });
      importedCount += 1;
    }
    this.prune();
    return { ok: true, importedCount };
  }

  private prune(): void {
    const entries = [...this.byStage.values()].sort((a, b) => a.lastAccessMs - b.lastAccessMs);
    let totalBytes = entries.reduce((sum, e) => sum + e.totalBytes, 0);
    let count = entries.length;
    for (const entry of entries) {
      if (count <= this.maxEntries && totalBytes <= this.maxBytes) break;
      this.byStage.delete(entry.stage);
      totalBytes -= entry.totalBytes;
      count -= 1;
    }
  }
}

export interface StageReusePlanItem {
  stage: RebuildStage;
  status: CacheLookupStatus | 'INVALIDATED_DOWNSTREAM';
  reusable: boolean;
  invalidatedByStage: RebuildStage | null;
}

export function planIncrementalStageReuse(input: {
  cache: IncrementalBuildCacheStore;
  mode: BuildJobMode;
  stageInputs: Record<
    string,
    {
      cacheKey: string;
      toolchainId: string;
      toolchainVersion: string;
      actualArtifactDigestSha256?: string | null;
      signingCustodyChanged?: boolean;
    }
  >;
}): {
  reusableStages: RebuildStage[];
  stagesToRun: RebuildStage[];
  items: StageReusePlanItem[];
} {
  const reusableStages: RebuildStage[] = [];
  const stagesToRun: RebuildStage[] = [];
  const items: StageReusePlanItem[] = [];
  let invalidatedByStage: RebuildStage | null = null;

  for (const stage of REBUILD_PIPELINE_STAGES) {
    if (invalidatedByStage) {
      stagesToRun.push(stage);
      items.push({
        stage,
        status: 'INVALIDATED_DOWNSTREAM',
        reusable: false,
        invalidatedByStage,
      });
      continue;
    }

    const stageInput = input.stageInputs[stage];
    if (!stageInput) {
      invalidatedByStage = stage;
      stagesToRun.push(stage);
      items.push({
        stage,
        status: 'MISS_NOT_FOUND',
        reusable: false,
        invalidatedByStage: null,
      });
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
    if (lookup.reusable) {
      reusableStages.push(stage);
      items.push({ stage, status: lookup.status, reusable: true, invalidatedByStage: null });
    } else {
      invalidatedByStage = stage;
      stagesToRun.push(stage);
      items.push({ stage, status: lookup.status, reusable: false, invalidatedByStage: null });
    }
  }

  return { reusableStages, stagesToRun, items };
}

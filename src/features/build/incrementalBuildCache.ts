import {
  REBUILD_PIPELINE_STAGES,
  findForbiddenSecretKeys,
  type BuildJobMode,
  type RebuildStage,
} from './buildContracts';

export const INCREMENTAL_CACHE_SCHEMA_VERSION = 1;

export interface StageCacheArtifactRef {
  relativePath: string;
  sha256Hex: string;
  byteSize: number;
}

export interface StageCacheEntry {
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
  artifacts: StageCacheArtifactRef[];
  totalBytes: number;
  createdAtIso: string;
  lastAccessMs: number;
}

export interface StageCacheLookupResult {
  status:
    | 'HIT'
    | 'MISS_EMPTY'
    | 'MISS_KEY_CHANGED'
    | 'MISS_TOOLCHAIN_CHANGED'
    | 'MISS_ARTIFACT_CORRUPT'
    | 'BYPASSED_CLEAN_MODE'
    | 'BYPASSED_SIGNING_CUSTODY';
  reusable: boolean;
  entry: StageCacheEntry | null;
}

export interface IncrementalReusePlanItem {
  stage: RebuildStage;
  decision: 'REUSE' | 'RUN';
  reason: string;
  invalidatedByStage: RebuildStage | null;
}

export interface IncrementalReusePlan {
  reusableStages: RebuildStage[];
  stagesToRun: RebuildStage[];
  items: IncrementalReusePlanItem[];
}

export async function computeStageCacheKey(input: {
  stage: RebuildStage;
  sourceApkSha256: string;
  inputEntryHashes: Record<string, string>;
  toolchainId: string;
  toolchainVersion: string;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  signingCertSha256?: string | null;
}): Promise<string> {
  const forbidden = findForbiddenSecretKeys(input);
  if (forbidden.length > 0) {
    throw new Error(`Refusing to compute cache key with forbidden secret key(s): ${forbidden.join(', ')}`);
  }

  const sortedHashes = Object.keys(input.inputEntryHashes)
    .sort()
    .map((k) => [k, input.inputEntryHashes[k].toLowerCase()]);

  const canonical = JSON.stringify({
    schema: INCREMENTAL_CACHE_SCHEMA_VERSION,
    stage: input.stage,
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    inputEntryHashes: sortedHashes,
    toolchainId: input.toolchainId,
    toolchainVersion: input.toolchainVersion,
    targetApiLevel: input.targetApiLevel,
    alignNative16Kb: input.alignNative16Kb,
    // Signing cert only affects SIGN_APK and downstream verification/report outputs.
    signingCertSha256:
      input.stage === 'SIGN_APK' || input.stage === 'VERIFY_OUTPUT' || input.stage === 'COMPARE_AND_REPORT'
        ? (input.signingCertSha256?.toLowerCase() ?? null)
        : null,
  });

  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export class IncrementalBuildCacheStore {
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly nowMs: () => number;
  private readonly nowIso: () => string;
  private readonly entries = new Map<RebuildStage, StageCacheEntry>();

  constructor(options?: {
    maxBytes?: number;
    maxEntries?: number;
    nowMs?: () => number;
    nowIso?: () => string;
  }) {
    this.maxBytes = options?.maxBytes ?? 256 * 1024 * 1024;
    this.maxEntries = options?.maxEntries ?? 64;
    this.nowMs = options?.nowMs ?? (() => Date.now());
    this.nowIso = options?.nowIso ?? (() => new Date().toISOString());
  }

  size(): number {
    return this.entries.size;
  }

  listEntries(): StageCacheEntry[] {
    return [...this.entries.values()].sort((a, b) => b.lastAccessMs - a.lastAccessMs);
  }

  set(input: Omit<StageCacheEntry, 'totalBytes' | 'createdAtIso' | 'lastAccessMs'>): StageCacheEntry {
    const forbidden = findForbiddenSecretKeys(input);
    if (forbidden.length > 0) {
      throw new Error(`Refusing to cache entry with forbidden secret key(s): ${forbidden.join(', ')}`);
    }

    const totalBytes = input.artifacts.reduce((sum, a) => sum + Math.max(0, a.byteSize), 0);
    const entry: StageCacheEntry = {
      ...input,
      inputPaths: [...input.inputPaths],
      artifacts: input.artifacts.map((a) => ({ ...a })),
      totalBytes,
      createdAtIso: this.nowIso(),
      lastAccessMs: this.nowMs(),
    };

    this.entries.set(input.stage, entry);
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
  ): StageCacheLookupResult {
    if (options?.mode === 'clean') {
      return { status: 'BYPASSED_CLEAN_MODE', reusable: false, entry: null };
    }
    if (stage === 'SIGN_APK' && options?.signingCustodyChanged) {
      return { status: 'BYPASSED_SIGNING_CUSTODY', reusable: false, entry: null };
    }

    const entry = this.entries.get(stage);
    if (!entry) {
      return { status: 'MISS_EMPTY', reusable: false, entry: null };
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
      this.entries.delete(stage);
      return { status: 'MISS_ARTIFACT_CORRUPT', reusable: false, entry: null };
    }

    entry.lastAccessMs = this.nowMs();
    return { status: 'HIT', reusable: true, entry };
  }

  private prune(): void {
    const totalUsed = () =>
      [...this.entries.values()].reduce((sum, e) => sum + e.totalBytes, 0);

    while (this.entries.size > this.maxEntries || totalUsed() > this.maxBytes) {
      let oldestStage: RebuildStage | null = null;
      let oldestAccess = Number.POSITIVE_INFINITY;
      for (const [stage, entry] of this.entries.entries()) {
        if (entry.lastAccessMs < oldestAccess) {
          oldestAccess = entry.lastAccessMs;
          oldestStage = stage;
        }
      }
      if (!oldestStage) break;
      this.entries.delete(oldestStage);
    }
  }

  exportState(): { schemaVersion: number; entries: StageCacheEntry[] } {
    return {
      schemaVersion: INCREMENTAL_CACHE_SCHEMA_VERSION,
      entries: this.listEntries(),
    };
  }

  importState(raw: unknown): { ok: true; importedCount: number } | { ok: false; error: string } {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: 'Cache export payload must be an object.' };
    }
    const candidate = raw as { schemaVersion?: number; entries?: unknown };
    if (candidate.schemaVersion !== INCREMENTAL_CACHE_SCHEMA_VERSION || !Array.isArray(candidate.entries)) {
      return { ok: false, error: 'Unsupported incremental cache schema version.' };
    }
    if (findForbiddenSecretKeys(candidate).length > 0) {
      return { ok: false, error: 'Cache export contains forbidden secret keys.' };
    }

    let importedCount = 0;
    for (const item of candidate.entries) {
      if (!item || typeof item !== 'object') continue;
      const e = item as StageCacheEntry;
      this.entries.set(e.stage, { ...e });
      importedCount += 1;
    }
    this.prune();
    return { ok: true, importedCount };
  }
}

export function planIncrementalStageReuse(input: {
  cache: IncrementalBuildCacheStore;
  mode: BuildJobMode;
  stageInputs: Partial<
    Record<
      RebuildStage,
      {
        cacheKey: string;
        toolchainId: string;
        toolchainVersion: string;
        actualArtifactDigestSha256?: string | null;
        signingCustodyChanged?: boolean;
      }
    >
  >;
}): IncrementalReusePlan {
  const reusableStages: RebuildStage[] = [];
  const stagesToRun: RebuildStage[] = [];
  const items: IncrementalReusePlanItem[] = [];
  let invalidatedByStage: RebuildStage | null = null;

  for (const stage of REBUILD_PIPELINE_STAGES) {
    if (input.mode === 'clean') {
      stagesToRun.push(stage);
      items.push({ stage, decision: 'RUN', reason: 'Clean build mode requested.', invalidatedByStage: null });
      continue;
    }

    if (invalidatedByStage) {
      stagesToRun.push(stage);
      items.push({
        stage,
        decision: 'RUN',
        reason: `Invalidated by upstream stage ${invalidatedByStage}.`,
        invalidatedByStage,
      });
      continue;
    }

    const spec = input.stageInputs[stage];
    if (!spec) {
      invalidatedByStage = stage;
      stagesToRun.push(stage);
      items.push({ stage, decision: 'RUN', reason: 'Missing stage cache input descriptor.', invalidatedByStage: null });
      continue;
    }

    const lookup = input.cache.get(
      stage,
      spec.cacheKey,
      spec.toolchainId,
      spec.toolchainVersion,
      {
        mode: input.mode,
        actualArtifactDigestSha256: spec.actualArtifactDigestSha256,
        signingCustodyChanged: spec.signingCustodyChanged,
      },
    );

    if (lookup.reusable) {
      reusableStages.push(stage);
      items.push({ stage, decision: 'REUSE', reason: 'Verified cache hit.', invalidatedByStage: null });
    } else {
      invalidatedByStage = stage;
      stagesToRun.push(stage);
      items.push({ stage, decision: 'RUN', reason: `Cache miss (${lookup.status}).`, invalidatedByStage: null });
    }
  }

  return { reusableStages, stagesToRun, items };
}

import {
  buildRepoDependencyGraph,
  fuseRepoGraphWithProjectIntelligence,
  type RepoDependencyGraph,
} from './graphFusion.ts';
import { analyzeChangeImpact, type ChangeImpactReport } from './impactAnalyzer.ts';
import { retrieveBoundedRepoContext, type BoundedRepoContextResult } from './contextRetriever.ts';
import { detectArchitectureDrift, type ArchitectureDriftReport } from './driftDetector.ts';
import type { ProjectIntelligenceGraph } from '../../../src/features/analysis/projectIntelligenceGraph.ts';
import type { CallGraphModel } from '../../../src/engines/callGraphEngine.ts';
import {
  scanRepositoryIncremental,
  type RepoFileInput,
  type RepositoryIndexRecord,
  type StoredRepoSymbol,
} from './scanner.ts';
import type { SupportedRepoLanguage } from './parser.ts';
import type { MultiAgentStore } from '../store/types.ts';

export interface RepoSearchQuery {
  ownerId: string;
  repoKey: string;
  query: string;
  language?: SupportedRepoLanguage;
  limit?: number;
}

export interface RepoIndexSnapshot {
  index: RepositoryIndexRecord;
  symbolCount: number;
}

/**
 * Owner-isolated in-process repository index store (with deterministic search,
 * symbol listing, dependency graph fusion, impact analysis, bounded context
 * retrieval, and architecture drift detection). Reuses the shared scanner
 * pipeline and avoids duplicating existing APK Project Intelligence Graph storage.
 */
export class RepositoryIndexService {
  private readonly indexes = new Map<string, RepositoryIndexRecord>();
  private readonly symbolsByIndex = new Map<string, StoredRepoSymbol[]>();
  private readonly pendingWrites = new Set<Promise<unknown>>();

  constructor(private readonly store?: MultiAgentStore) {}

  private trackWrite(promise: Promise<unknown> | undefined): void {
    if (!promise) return;
    const wrapped = promise
      .catch((err) => {
        console.warn(
          'RepositoryIndexService persistence error:',
          err instanceof Error ? err.message : String(err),
        );
      })
      .finally(() => {
        this.pendingWrites.delete(wrapped);
      });
    this.pendingWrites.add(wrapped);
  }

  async flushPendingWrites(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.all(Array.from(this.pendingWrites));
  }

  async hydrateFromStore(ownerId?: string): Promise<number> {
    if (!this.store) return 0;
    const indexes = await this.store.listRepositoryIndexes(ownerId);
    let loaded = 0;
    for (const idx of indexes) {
      const mapKey = this.key(idx.ownerId, idx.repoKey);
      const current = this.indexes.get(mapKey);
      if (current && current.indexRevision > idx.indexRevision) continue;
      this.indexes.set(mapKey, idx);
      const symbols = await this.store.listRepositorySymbols({
        indexId: idx.indexId,
        ownerId: idx.ownerId,
      });
      this.symbolsByIndex.set(
        idx.indexId,
        symbols.map((s) => ({
          ...s,
          language: s.language as SupportedRepoLanguage,
          symbolKind: s.symbolKind as StoredRepoSymbol['symbolKind'],
          parseStatus: s.parseStatus as StoredRepoSymbol['parseStatus'],
          imports: [...s.imports],
        })),
      );
      loaded += 1;
    }
    return loaded;
  }

  private key(ownerId: string, repoKey: string): string {
    return `${ownerId}::${repoKey}`;
  }

  indexFiles(input: {
    ownerId: string;
    repoKey: string;
    projectId: string | null;
    baseRevision: string;
    files: readonly RepoFileInput[];
    maxFileBytes?: number;
    nowIso?: string;
  }): {
    index: RepositoryIndexRecord;
    changedPaths: string[];
    removedPaths: string[];
  } {
    const mapKey = this.key(input.ownerId, input.repoKey);
    const previousIndex = this.indexes.get(mapKey) ?? null;
    const previousSymbols = previousIndex ? this.symbolsByIndex.get(previousIndex.indexId) ?? [] : [];

    const result = scanRepositoryIncremental({
      ownerId: input.ownerId,
      repoKey: input.repoKey,
      projectId: input.projectId,
      baseRevision: input.baseRevision,
      files: input.files,
      previousIndex,
      previousSymbols,
      maxFileBytes: input.maxFileBytes,
      nowIso: input.nowIso,
    });

    this.indexes.set(mapKey, result.index);
    this.symbolsByIndex.set(result.index.indexId, result.symbols);
    if (this.store) {
      const storeRef = this.store;
      this.trackWrite(
        storeRef
          .upsertRepositoryIndex(result.index)
          .then(() =>
            storeRef.replaceRepositorySymbols(
              result.index.indexId,
              result.index.ownerId,
              result.symbols,
            ),
          ),
      );
    }
    return {
      index: result.index,
      changedPaths: result.changedPaths,
      removedPaths: result.removedPaths,
    };
  }

  getIndex(ownerId: string, repoKey: string): RepositoryIndexRecord | null {
    return this.indexes.get(this.key(ownerId, repoKey)) ?? null;
  }

  listSymbols(query: {
    ownerId: string;
    repoKey: string;
    filePath?: string;
    language?: SupportedRepoLanguage;
    limit?: number;
  }): StoredRepoSymbol[] {
    const index = this.getIndex(query.ownerId, query.repoKey);
    if (!index) return [];
    const symbols = this.symbolsByIndex.get(index.indexId) ?? [];
    const limit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)));
    return symbols
      .filter((s) => {
        if (query.filePath && s.filePath !== query.filePath) return false;
        if (query.language && s.language !== query.language) return false;
        return true;
      })
      .slice(0, limit);
  }

  searchSymbols(query: RepoSearchQuery): StoredRepoSymbol[] {
    const index = this.getIndex(query.ownerId, query.repoKey);
    if (!index) return [];
    const needle = query.query.trim().toLowerCase();
    if (!needle) return [];
    const symbols = this.symbolsByIndex.get(index.indexId) ?? [];
    const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
    return symbols
      .filter((s) => {
        if (query.language && s.language !== query.language) return false;
        return (
          s.symbolName.toLowerCase().includes(needle) ||
          s.filePath.toLowerCase().includes(needle) ||
          s.signature.toLowerCase().includes(needle) ||
          s.imports.some((imp) => imp.toLowerCase().includes(needle))
        );
      })
      .slice(0, limit);
  }

  markStale(ownerId: string, repoKey: string, currentRevision: string): boolean {
    const mapKey = this.key(ownerId, repoKey);
    const index = this.indexes.get(mapKey);
    if (!index) return false;
    if (index.baseRevision === currentRevision) return false;
    const updated: RepositoryIndexRecord = {
      ...index,
      status: 'stale',
      disclosures: [
        ...index.disclosures.slice(0, 99),
        `Index base revision "${index.baseRevision}" differs from current revision "${currentRevision}".`,
      ],
      updatedAt: new Date().toISOString(),
    };
    this.indexes.set(mapKey, updated);
    if (this.store) {
      this.trackWrite(this.store.upsertRepositoryIndex(updated));
    }
    return true;
  }

  getAllSymbolsForIndex(ownerId: string, repoKey: string): StoredRepoSymbol[] {
    const index = this.getIndex(ownerId, repoKey);
    if (!index) return [];
    return [...(this.symbolsByIndex.get(index.indexId) ?? [])];
  }

  buildDependencyGraph(ownerId: string, repoKey: string): RepoDependencyGraph {
    const index = this.getIndex(ownerId, repoKey);
    const symbols = index ? this.symbolsByIndex.get(index.indexId) ?? [] : [];
    return buildRepoDependencyGraph({
      repoKey,
      indexRevision: index?.indexRevision ?? null,
      symbols,
      indexedFilePaths: index ? Object.keys(index.fileHashes) : [],
    });
  }

  fuseWithProjectGraph(input: {
    ownerId: string;
    repoKey: string;
    projectId: string;
    packageName: string;
    existingProjectGraph?: ProjectIntelligenceGraph | null;
    callGraph?: CallGraphModel | null;
  }) {
    const repoGraph = this.buildDependencyGraph(input.ownerId, input.repoKey);
    return fuseRepoGraphWithProjectIntelligence({
      projectId: input.projectId,
      packageName: input.packageName,
      repoGraph,
      existingProjectGraph: input.existingProjectGraph,
      callGraph: input.callGraph,
    });
  }

  analyzeImpact(input: {
    ownerId: string;
    repoKey: string;
    changedPaths: readonly string[];
    projectGraph?: ProjectIntelligenceGraph | null;
    callGraph?: CallGraphModel | null;
    maxHops?: number;
  }): ChangeImpactReport {
    const index = this.getIndex(input.ownerId, input.repoKey);
    const symbols = index ? this.symbolsByIndex.get(index.indexId) ?? [] : [];
    const repoGraph = this.buildDependencyGraph(input.ownerId, input.repoKey);
    return analyzeChangeImpact({
      repoKey: input.repoKey,
      changedPaths: input.changedPaths,
      symbols,
      index,
      repoGraph,
      projectGraph: input.projectGraph,
      callGraph: input.callGraph,
      maxHops: input.maxHops,
    });
  }

  retrieveContext(input: {
    ownerId: string;
    repoKey: string;
    query: string;
    focusPaths?: readonly string[];
    preferredLanguages?: readonly SupportedRepoLanguage[];
    maxChars?: number;
    maxItems?: number;
  }): BoundedRepoContextResult {
    const index = this.getIndex(input.ownerId, input.repoKey);
    const symbols = index ? this.symbolsByIndex.get(index.indexId) ?? [] : [];
    const repoGraph = this.buildDependencyGraph(input.ownerId, input.repoKey);
    return retrieveBoundedRepoContext({
      repoKey: input.repoKey,
      query: input.query,
      symbols,
      index,
      repoGraph,
      focusPaths: input.focusPaths,
      preferredLanguages: input.preferredLanguages,
      maxChars: input.maxChars,
      maxItems: input.maxItems,
    });
  }

  detectDrift(input: {
    ownerId: string;
    repoKey: string;
    maxCouplingThreshold?: number;
  }): ArchitectureDriftReport {
    const index = this.getIndex(input.ownerId, input.repoKey);
    const symbols = index ? this.symbolsByIndex.get(index.indexId) ?? [] : [];
    const repoGraph = this.buildDependencyGraph(input.ownerId, input.repoKey);
    return detectArchitectureDrift({
      repoKey: input.repoKey,
      symbols,
      index,
      repoGraph,
      maxCouplingThreshold: input.maxCouplingThreshold,
    });
  }
}

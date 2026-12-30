/**
 * Dedicated secret-free IndexedDB persistence store for APK build history,
 * incremental cache state, immutable reproducible build manifests, stage
 * checkpoints, and immutable build snapshot metadata.
 *
 * Strictly separate from localStorage/sessionStorage and auth credentials.
 * Falls back cleanly to an in-memory backend when IndexedDB is unavailable
 * (e.g., Node.js unit test runners or hardened private browser contexts).
 */

import {
  findForbiddenSecretKeys,
  type BuildJobRecord,
} from './buildContracts';
import type { BuildStageCheckpoint } from './buildRecoveryScheduler';
import type { ImmutableBuildSnapshot } from './buildSnapshotManager';
import {
  IncrementalBuildCacheStore,
  type IncrementalCacheEntry,
} from './incrementalBuildCache';
import {
  BuildManifestStore,
  type ReproducibleBuildManifest,
} from './buildManifestStore';

export const BUILD_PERSISTENCE_DB_NAME = 'apk_inspector_build_db';
export const BUILD_PERSISTENCE_DB_VERSION = 1;

export const BUILD_STORE_NAMES = [
  'job_history',
  'cache_state',
  'manifest_store',
  'checkpoints',
  'snapshots',
] as const;

export type BuildStoreName = (typeof BUILD_STORE_NAMES)[number];

export interface BuildPersistenceBackend {
  readonly kind: 'indexeddb' | 'memory';
  put<T>(store: BuildStoreName, key: string, value: T): Promise<void>;
  get<T>(store: BuildStoreName, key: string): Promise<T | null>;
  getAll<T>(store: BuildStoreName): Promise<T[]>;
  delete(store: BuildStoreName, key: string): Promise<void>;
  clear(store: BuildStoreName): Promise<void>;
}

interface CacheStateBlob {
  projectId: string;
  schemaVersion: number;
  exportedAtIso: string;
  entries: IncrementalCacheEntry[];
}

interface ManifestStateBlob {
  projectId: string;
  schemaVersion: number;
  exportedAtIso: string;
  manifests: ReproducibleBuildManifest[];
}

function assertSecretFree(label: string, value: unknown): void {
  const forbidden = findForbiddenSecretKeys(value);
  if (forbidden.length > 0) {
    throw new Error(
      `Refused to persist ${label}: forbidden secret key(s) detected (${forbidden.join(', ')}).`,
    );
  }
}

function cloneJsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * In-memory backend used for Node tests and graceful fallback when IndexedDB
 * cannot be opened. Deep-clones values so callers cannot mutate stored state.
 */
export function createInMemoryBuildPersistenceBackend(): BuildPersistenceBackend {
  const tables = new Map<BuildStoreName, Map<string, unknown>>();
  for (const name of BUILD_STORE_NAMES) {
    tables.set(name, new Map());
  }

  return {
    kind: 'memory',
    async put<T>(store: BuildStoreName, key: string, value: T): Promise<void> {
      assertSecretFree(`${store}[${key}]`, value);
      tables.get(store)!.set(key, cloneJsonSafe(value));
    },
    async get<T>(store: BuildStoreName, key: string): Promise<T | null> {
      const entry = tables.get(store)!.get(key);
      return entry === undefined ? null : cloneJsonSafe(entry as T);
    },
    async getAll<T>(store: BuildStoreName): Promise<T[]> {
      return [...tables.get(store)!.values()].map((entry) => cloneJsonSafe(entry as T));
    },
    async delete(store: BuildStoreName, key: string): Promise<void> {
      tables.get(store)!.delete(key);
    },
    async clear(store: BuildStoreName): Promise<void> {
      tables.get(store)!.clear();
    },
  };
}

/**
 * IndexedDB backend backed by `apk_inspector_build_db`. Opens lazily on first
 * operation and keeps a single shared connection Promise.
 */
export function createIndexedDbBuildPersistenceBackend(
  dbName: string = BUILD_PERSISTENCE_DB_NAME,
  version: number = BUILD_PERSISTENCE_DB_VERSION,
): BuildPersistenceBackend {
  let dbPromise: Promise<IDBDatabase> | null = null;

  const openDb = (): Promise<IDBDatabase> => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof globalThis.indexedDB === 'undefined') {
        reject(new Error('IndexedDB is unavailable in this runtime.'));
        return;
      }
      const req = globalThis.indexedDB.open(dbName, version);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of BUILD_STORE_NAMES) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name);
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open build IndexedDB.'));
    });
    return dbPromise;
  };

  const runTx = async <T>(
    store: BuildStoreName,
    mode: IDBTransactionMode,
    fn: (os: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> => {
    const db = await openDb();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const os = tx.objectStore(store);
      const req = fn(os);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error(`IndexedDB ${mode} failed on ${store}.`));
    });
  };

  return {
    kind: 'indexeddb',
    async put<T>(store: BuildStoreName, key: string, value: T): Promise<void> {
      assertSecretFree(`${store}[${key}]`, value);
      await runTx(store, 'readwrite', (os) => os.put(cloneJsonSafe(value), key));
    },
    async get<T>(store: BuildStoreName, key: string): Promise<T | null> {
      const res = await runTx<unknown>(store, 'readonly', (os) => os.get(key));
      return res === undefined ? null : (res as T);
    },
    async getAll<T>(store: BuildStoreName): Promise<T[]> {
      const res = await runTx<unknown[]>(store, 'readonly', (os) => os.getAll());
      return Array.isArray(res) ? (res as T[]) : [];
    },
    async delete(store: BuildStoreName, key: string): Promise<void> {
      await runTx(store, 'readwrite', (os) => os.delete(key));
    },
    async clear(store: BuildStoreName): Promise<void> {
      await runTx(store, 'readwrite', (os) => os.clear());
    },
  };
}

export function createDefaultBuildPersistenceBackend(): BuildPersistenceBackend {
  if (typeof globalThis.indexedDB !== 'undefined') {
    return createIndexedDbBuildPersistenceBackend();
  }
  return createInMemoryBuildPersistenceBackend();
}

export interface BuildPersistenceStore {
  readonly backendKind: 'indexeddb' | 'memory';
  saveJob(job: BuildJobRecord): Promise<void>;
  getJob(jobId: string): Promise<BuildJobRecord | null>;
  listJobs(projectId: string, limit?: number): Promise<BuildJobRecord[]>;
  saveCache(projectId: string, cache: IncrementalBuildCacheStore): Promise<void>;
  hydrateCache(
    projectId: string,
    cache: IncrementalBuildCacheStore,
  ): Promise<{ ok: true; importedCount: number } | { ok: false; error: string }>;
  saveManifestStore(projectId: string, store: BuildManifestStore): Promise<void>;
  hydrateManifestStore(
    projectId: string,
    store: BuildManifestStore,
  ): Promise<
    { ok: true; importedCount: number; rejectedCount: number } | { ok: false; error: string }
  >;
  saveCheckpoint(checkpoint: BuildStageCheckpoint): Promise<void>;
  listCheckpoints(jobId: string): Promise<BuildStageCheckpoint[]>;
  saveSnapshot(snapshot: ImmutableBuildSnapshot): Promise<void>;
  getSnapshot(snapshotId: string): Promise<ImmutableBuildSnapshot | null>;
  listSnapshots(projectId: string): Promise<ImmutableBuildSnapshot[]>;
  clearProject(projectId: string): Promise<{
    deletedJobs: number;
    deletedCheckpoints: number;
    deletedSnapshots: number;
    deletedCache: boolean;
    deletedManifests: boolean;
  }>;
}

export function createBuildPersistenceStore(
  backend: BuildPersistenceBackend = createDefaultBuildPersistenceBackend(),
): BuildPersistenceStore {
  const checkpointKey = (cp: BuildStageCheckpoint) => `${cp.jobId}::${cp.stage}`;

  return {
    backendKind: backend.kind,

    async saveJob(job: BuildJobRecord): Promise<void> {
      assertSecretFree('build job', job);
      if (!job.jobId || !job.projectId) {
        throw new Error('Cannot persist build job without jobId and projectId.');
      }
      await backend.put('job_history', job.jobId, job);
    },

    async getJob(jobId: string): Promise<BuildJobRecord | null> {
      return backend.get<BuildJobRecord>('job_history', jobId);
    },

    async listJobs(projectId: string, limit = 50): Promise<BuildJobRecord[]> {
      const all = await backend.getAll<BuildJobRecord>('job_history');
      return all
        .filter((j) => j.projectId === projectId)
        .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso))
        .slice(0, Math.max(1, limit));
    },

    async saveCache(projectId: string, cache: IncrementalBuildCacheStore): Promise<void> {
      if (!projectId.trim()) {
        throw new Error('Cannot persist incremental cache without projectId.');
      }
      const exported = cache.exportState();
      const blob: CacheStateBlob = {
        projectId,
        schemaVersion: exported.schemaVersion,
        exportedAtIso: new Date().toISOString(),
        entries: exported.entries,
      };
      assertSecretFree('incremental build cache', blob);
      await backend.put('cache_state', projectId, blob);
    },

    async hydrateCache(
      projectId: string,
      cache: IncrementalBuildCacheStore,
    ): Promise<{ ok: true; importedCount: number } | { ok: false; error: string }> {
      const blob = await backend.get<CacheStateBlob>('cache_state', projectId);
      if (!blob) {
        return { ok: true, importedCount: 0 };
      }
      return cache.importState({
        schemaVersion: blob.schemaVersion,
        exportedAtIso: blob.exportedAtIso,
        entries: blob.entries,
      });
    },

    async saveManifestStore(projectId: string, store: BuildManifestStore): Promise<void> {
      if (!projectId.trim()) {
        throw new Error('Cannot persist build manifests without projectId.');
      }
      const exported = store.exportState();
      const blob: ManifestStateBlob = {
        projectId,
        schemaVersion: exported.schemaVersion,
        exportedAtIso: exported.exportedAtIso,
        manifests: exported.manifests.filter((m) => m.projectId === projectId),
      };
      assertSecretFree('build manifest store', blob);
      await backend.put('manifest_store', projectId, blob);
    },

    async hydrateManifestStore(
      projectId: string,
      store: BuildManifestStore,
    ): Promise<
      { ok: true; importedCount: number; rejectedCount: number } | { ok: false; error: string }
    > {
      const blob = await backend.get<ManifestStateBlob>('manifest_store', projectId);
      if (!blob) {
        return { ok: true, importedCount: 0, rejectedCount: 0 };
      }
      return store.importState({
        schemaVersion: blob.schemaVersion,
        exportedAtIso: blob.exportedAtIso,
        manifests: blob.manifests,
      });
    },

    async saveCheckpoint(checkpoint: BuildStageCheckpoint): Promise<void> {
      assertSecretFree('build stage checkpoint', checkpoint);
      if (!checkpoint.jobId || !checkpoint.projectId || !checkpoint.stage) {
        throw new Error('Cannot persist checkpoint without jobId, projectId, and stage.');
      }
      await backend.put('checkpoints', checkpointKey(checkpoint), checkpoint);
    },

    async listCheckpoints(jobId: string): Promise<BuildStageCheckpoint[]> {
      const all = await backend.getAll<BuildStageCheckpoint>('checkpoints');
      return all
        .filter((cp) => cp.jobId === jobId)
        .sort((a, b) => a.createdAtIso.localeCompare(b.createdAtIso));
    },

    async saveSnapshot(snapshot: ImmutableBuildSnapshot): Promise<void> {
      assertSecretFree('build snapshot metadata', snapshot);
      if (!snapshot.snapshotId || !snapshot.projectId) {
        throw new Error('Cannot persist snapshot without snapshotId and projectId.');
      }
      await backend.put('snapshots', snapshot.snapshotId, snapshot);
    },

    async getSnapshot(snapshotId: string): Promise<ImmutableBuildSnapshot | null> {
      return backend.get<ImmutableBuildSnapshot>('snapshots', snapshotId);
    },

    async listSnapshots(projectId: string): Promise<ImmutableBuildSnapshot[]> {
      const all = await backend.getAll<ImmutableBuildSnapshot>('snapshots');
      return all
        .filter((s) => s.projectId === projectId)
        .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
    },

    async clearProject(projectId: string) {
      const jobs = await backend.getAll<BuildJobRecord>('job_history');
      let deletedJobs = 0;
      for (const job of jobs) {
        if (job.projectId === projectId) {
          await backend.delete('job_history', job.jobId);
          deletedJobs += 1;
        }
      }

      const checkpoints = await backend.getAll<BuildStageCheckpoint>('checkpoints');
      let deletedCheckpoints = 0;
      for (const cp of checkpoints) {
        if (cp.projectId === projectId) {
          await backend.delete('checkpoints', checkpointKey(cp));
          deletedCheckpoints += 1;
        }
      }

      const snapshots = await backend.getAll<ImmutableBuildSnapshot>('snapshots');
      let deletedSnapshots = 0;
      for (const snap of snapshots) {
        if (snap.projectId === projectId) {
          await backend.delete('snapshots', snap.snapshotId);
          deletedSnapshots += 1;
        }
      }

      const existingCache = await backend.get<CacheStateBlob>('cache_state', projectId);
      if (existingCache) {
        await backend.delete('cache_state', projectId);
      }
      const existingManifests = await backend.get<ManifestStateBlob>('manifest_store', projectId);
      if (existingManifests) {
        await backend.delete('manifest_store', projectId);
      }

      return {
        deletedJobs,
        deletedCheckpoints,
        deletedSnapshots,
        deletedCache: existingCache !== null,
        deletedManifests: existingManifests !== null,
      };
    },
  };
}

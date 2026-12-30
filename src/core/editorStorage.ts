import type {
  EditorToPreviewChangeEvent,
  EditorTransactionError,
  EditorTransactionInput,
  EditorTransactionResult,
  WorkingCopyDraft,
  WorkingCopyRevision,
} from './models';
import {
  type EditorRevisionStore,
  prepareAtomicTransaction,
} from '../engines/editorEngine';
import type { BuildJobMode, BuildTargetFormat } from '../features/apkBuild/buildContracts';
import {
  createImmutableBuildSnapshot,
  type ImmutableBuildSnapshot,
  type SnapshotResult,
} from '../features/apkBuild/buildSnapshotManager';

/**
 * Isolated IndexedDB database for Part 12 working-copy revisions, drafts, and change events.
 * Strictly separate from `apk_inspector_studio_db` so original APK blobs and extracted originals
 * are never opened for write during code editing.
 */
const EDITOR_DB_NAME = 'apk_inspector_editor_db';
const EDITOR_DB_VERSION = 1;

const EDITOR_STORES = {
  revisions: 'working_revisions',     // key: `${projectId}::${revisionId}`
  drafts: 'working_drafts',           // key: `${projectId}::${artifactId}`
  events: 'change_events',            // key: `${projectId}::${eventId}`
  originalHashes: 'original_hashes',  // key: `${projectId}::${artifactId}`
} as const;

let editorDbPromise: Promise<IDBDatabase> | null = null;

function openEditorDb(): Promise<IDBDatabase> {
  if (editorDbPromise) return editorDbPromise;
  editorDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(EDITOR_DB_NAME, EDITOR_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const storeName of Object.values(EDITOR_STORES)) {
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName);
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return editorDbPromise;
}

async function getAllByPrefix<T>(storeName: string, prefix: string): Promise<T[]> {
  const db = await openEditorDb();
  return new Promise((resolve, reject) => {
    const out: T[] = [];
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
        out.push(cursor.value as T);
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
  });
}

async function getByKey<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openEditorDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function putByKey<T>(storeName: string, key: string, value: T): Promise<void> {
  const db = await openEditorDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteByKey(storeName: string, key: string): Promise<void> {
  const db = await openEditorDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export const editorStorage: EditorRevisionStore = {
  async getRevisions(projectId: string, artifactId?: string): Promise<WorkingCopyRevision[]> {
    const all = await getAllByPrefix<WorkingCopyRevision>(EDITOR_STORES.revisions, `${projectId}::`);
    const filtered = artifactId ? all.filter((r) => r.artifactId === artifactId) : all;
    return filtered.sort((a, b) => {
      if (a.workingRevisionNumber !== b.workingRevisionNumber) {
        return a.workingRevisionNumber - b.workingRevisionNumber;
      }
      return a.timestampEpochMs - b.timestampEpochMs;
    });
  },

  async getLatestRevision(projectId: string, artifactId: string): Promise<WorkingCopyRevision | undefined> {
    const list = await this.getRevisions(projectId, artifactId);
    return list[list.length - 1];
  },

  async getLatestWorkingRevisionNumber(projectId: string): Promise<number> {
    const list = await this.getRevisions(projectId);
    return list.reduce((max, r) => Math.max(max, r.workingRevisionNumber), 0);
  },

  async commitTransaction(
    projectId: string,
    inputs: EditorTransactionInput[],
    options?: {
      maxBytes?: number;
      knownResourceIds?: Set<string>;
      nowEpochMs?: number;
    },
  ): Promise<EditorTransactionResult | EditorTransactionError> {
    const existing = await this.getRevisions(projectId);
    const nextRev = existing.reduce((max, r) => Math.max(max, r.workingRevisionNumber), 0) + 1;

    const prepared = await prepareAtomicTransaction(
      projectId,
      inputs,
      nextRev,
      (artifactId) => {
        for (let i = existing.length - 1; i >= 0; i--) {
          if (existing[i].artifactId === artifactId) return existing[i];
        }
        return undefined;
      },
      options,
    );
    if (!prepared.ok) return prepared;

    // Single atomic readwrite transaction across all working-copy stores
    try {
      const db = await openEditorDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(
          [
            EDITOR_STORES.revisions,
            EDITOR_STORES.drafts,
            EDITOR_STORES.events,
            EDITOR_STORES.originalHashes,
          ],
          'readwrite',
        );

        const revStore = tx.objectStore(EDITOR_STORES.revisions);
        const draftStore = tx.objectStore(EDITOR_STORES.drafts);
        const evtStore = tx.objectStore(EDITOR_STORES.events);
        const hashStore = tx.objectStore(EDITOR_STORES.originalHashes);

        for (const rev of prepared.revisions) {
          const hashKey = `${projectId}::${rev.artifactId}`;
          const existingHashReq = hashStore.get(hashKey);
          existingHashReq.onsuccess = () => {
            const recorded = existingHashReq.result as string | undefined;
            if (recorded && recorded !== rev.originalSha256) {
              tx.abort();
              reject(new Error('Original artifact hash mismatch detected.'));
              return;
            }
            if (!recorded) {
              hashStore.put(rev.originalSha256, hashKey);
            }
          };

          revStore.put(rev, `${projectId}::${rev.revisionId}`);
          draftStore.delete(`${projectId}::${rev.artifactId}`);
        }

        for (const evt of prepared.changeEvents) {
          evtStore.put(evt, `${projectId}::${evt.eventId}`);
        }

        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
      });
    } catch (err) {
      return {
        ok: false,
        code: 'PERSISTENCE_ERROR',
        message: err instanceof Error ? err.message : 'Atomic save failed; previous revisions remain intact.',
        artifactPath: inputs[0]?.artifactPath ?? '',
      };
    }

    return prepared;
  },

  async restoreRevision(
    projectId: string,
    artifactId: string,
    targetRevisionId: string,
    originalContent: string,
    originalSha256: string,
    note?: string,
  ): Promise<EditorTransactionResult | EditorTransactionError> {
    const target = await getByKey<WorkingCopyRevision>(
      EDITOR_STORES.revisions,
      `${projectId}::${targetRevisionId}`,
    );
    if (!target || target.artifactId !== artifactId) {
      return {
        ok: false,
        code: 'PERSISTENCE_ERROR',
        message: 'Target revision was not found in working-copy history.',
        artifactPath: '',
      };
    }
    return this.commitTransaction(projectId, [{
      artifactId,
      artifactPath: target.artifactPath,
      format: target.format,
      originalContent,
      originalSha256,
      newContent: target.content,
      changeType: 'RESTORE',
      note: note ?? `Restored from Rev #${target.workingRevisionNumber}`,
      restoredFromRevisionId: target.revisionId,
    }]);
  },

  async saveDraft(draft: WorkingCopyDraft): Promise<void> {
    await putByKey(EDITOR_STORES.drafts, `${draft.projectId}::${draft.artifactId}`, draft);
  },

  async getDraft(projectId: string, artifactId: string): Promise<WorkingCopyDraft | undefined> {
    return getByKey<WorkingCopyDraft>(EDITOR_STORES.drafts, `${projectId}::${artifactId}`);
  },

  async getProjectDrafts(projectId: string): Promise<WorkingCopyDraft[]> {
    return getAllByPrefix<WorkingCopyDraft>(EDITOR_STORES.drafts, `${projectId}::`);
  },

  async deleteDraft(projectId: string, artifactId: string): Promise<void> {
    await deleteByKey(EDITOR_STORES.drafts, `${projectId}::${artifactId}`);
  },

  async getChangeEvents(projectId: string): Promise<EditorToPreviewChangeEvent[]> {
    const list = await getAllByPrefix<EditorToPreviewChangeEvent>(EDITOR_STORES.events, `${projectId}::`);
    return list.sort((a, b) => a.emittedAtEpochMs - b.emittedAtEpochMs);
  },

  async getRecordedOriginalHash(projectId: string, artifactId: string): Promise<string | undefined> {
    return getByKey<string>(EDITOR_STORES.originalHashes, `${projectId}::${artifactId}`);
  },
};

export async function deleteProjectEditorData(projectId: string): Promise<void> {
  const db = await openEditorDb();
  const prefix = `${projectId}::`;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(Object.values(EDITOR_STORES), 'readwrite');
    for (const storeName of Object.values(EDITOR_STORES)) {
      const store = tx.objectStore(storeName);
      const req = store.openKeyCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
          store.delete(cursor.key);
        }
        cursor.continue();
      };
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllEditorData(): Promise<void> {
  const db = await openEditorDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(Object.values(EDITOR_STORES), 'readwrite');
    for (const storeName of Object.values(EDITOR_STORES)) {
      tx.objectStore(storeName).clear();
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export interface EditorRevisionSnapshotSummary {
  projectId: string;
  revisionCount: number;
  latestWorkingRevisionNumber: number;
  modifiedPaths: string[];
  totalByteSize: number;
}

/**
 * Summarizes committed working-copy revisions for a project without opening original APK stores.
 */
export async function getEditorRevisionSnapshotSummary(
  projectId: string,
): Promise<EditorRevisionSnapshotSummary> {
  const revisions = await editorStorage.getRevisions(projectId);
  const latestByPath = new Map<string, WorkingCopyRevision>();
  for (const rev of revisions) {
    const prev = latestByPath.get(rev.artifactPath);
    if (!prev || rev.workingRevisionNumber >= prev.workingRevisionNumber) {
      latestByPath.set(rev.artifactPath, rev);
    }
  }
  const latest = [...latestByPath.values()];
  return {
    projectId,
    revisionCount: revisions.length,
    latestWorkingRevisionNumber: revisions.reduce(
      (max, r) => Math.max(max, r.workingRevisionNumber),
      0,
    ),
    modifiedPaths: latest.map((r) => r.artifactPath).sort(),
    totalByteSize: latest.reduce((sum, r) => sum + Math.max(0, r.byteSize), 0),
  };
}

/**
 * Freezes committed editor revisions into a hash-verified ImmutableBuildSnapshot.
 * Reuses `createImmutableBuildSnapshot` directly so original APKs remain strictly read-only.
 */
export async function freezeBuildSnapshotFromEditor(input: {
  snapshotId: string;
  projectId: string;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  sourceApkSha256: string;
  sourceRelativePath: string;
  nowIso?: string;
}): Promise<SnapshotResult<ImmutableBuildSnapshot>> {
  const revisions = await editorStorage.getRevisions(input.projectId);
  return createImmutableBuildSnapshot({
    snapshotId: input.snapshotId,
    projectId: input.projectId,
    mode: input.mode,
    targetFormat: input.targetFormat,
    sourceApkSha256: input.sourceApkSha256,
    sourceRelativePath: input.sourceRelativePath,
    revisions,
    nowIso: input.nowIso,
  });
}

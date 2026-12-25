import type {
  ReconstructedPreviewSyncState,
  UpdateTransactionRecord,
} from './models';
import type { LiveUpdateTransactionStore } from '../engines/liveUpdateEngine';

/**
 * Isolated IndexedDB database for Part 13 live update transactions and preview sync state.
 * Strictly separate from `apk_inspector_studio_db` so original APK blobs and extracted originals
 * are never opened for write during live update planning, sync, or recovery.
 */
const LIVE_UPDATE_DB_NAME = 'apk_inspector_live_update_db';
const LIVE_UPDATE_DB_VERSION = 1;

const STORES = {
  transactions: 'update_transactions',  // key: `${projectId}::${transactionId}`
  previewSync: 'preview_sync_state',    // key: projectId
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(LIVE_UPDATE_DB_NAME, LIVE_UPDATE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of Object.values(STORES)) {
        if (!db.objectStoreNames.contains(s)) {
          db.createObjectStore(s);
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export const liveUpdateStorage: LiveUpdateTransactionStore = {
  async saveTransaction(record: UpdateTransactionRecord): Promise<void> {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORES.transactions, 'readwrite');
      tx.objectStore(STORES.transactions).put(record, `${record.projectId}::${record.transactionId}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getTransactions(projectId: string): Promise<UpdateTransactionRecord[]> {
    const db = await openDb();
    const prefix = `${projectId}::`;
    return new Promise((resolve, reject) => {
      const out: UpdateTransactionRecord[] = [];
      const tx = db.transaction(STORES.transactions, 'readonly');
      const req = tx.objectStore(STORES.transactions).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
          out.push(cursor.value as UpdateTransactionRecord);
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(out.sort((a, b) => b.startedAtEpochMs - a.startedAtEpochMs));
      tx.onerror = () => reject(tx.error);
    });
  },

  async getTransaction(projectId: string, transactionId: string): Promise<UpdateTransactionRecord | undefined> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORES.transactions, 'readonly');
      const req = tx.objectStore(STORES.transactions).get(`${projectId}::${transactionId}`);
      req.onsuccess = () => resolve(req.result as UpdateTransactionRecord | undefined);
      req.onerror = () => reject(req.error);
    });
  },

  async savePreviewSyncState(state: ReconstructedPreviewSyncState): Promise<void> {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORES.previewSync, 'readwrite');
      tx.objectStore(STORES.previewSync).put(state, state.projectId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getPreviewSyncState(projectId: string): Promise<ReconstructedPreviewSyncState | undefined> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORES.previewSync, 'readonly');
      const req = tx.objectStore(STORES.previewSync).get(projectId);
      req.onsuccess = () => resolve(req.result as ReconstructedPreviewSyncState | undefined);
      req.onerror = () => reject(req.error);
    });
  },
};

export async function deleteProjectLiveUpdateData(projectId: string): Promise<void> {
  const db = await openDb();
  const prefix = `${projectId}::`;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(Object.values(STORES), 'readwrite');
    const txStore = tx.objectStore(STORES.transactions);
    const req = txStore.openKeyCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
        txStore.delete(cursor.key);
      }
      cursor.continue();
    };
    tx.objectStore(STORES.previewSync).delete(projectId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllLiveUpdateData(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(Object.values(STORES), 'readwrite');
    for (const storeName of Object.values(STORES)) {
      tx.objectStore(storeName).clear();
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

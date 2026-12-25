import type {
  AdvancedInspectionSnapshot,
  AdvancedPrivacySettings,
} from './models';

const DB_NAME = 'apk_inspector_advanced_db';
const DB_VERSION = 1;

const STORES = {
  snapshots: 'advanced_snapshots', // keyed by projectId
  privacy: 'advanced_privacy_settings', // keyed by projectId
} as const;

export const DEFAULT_ADVANCED_PRIVACY: AdvancedPrivacySettings = {
  runtimeCollectionPaused: true,
  redactSensitiveValues: true,
  disabledToolIds: ['optional_root_adapter'],
  retentionNote:
    'Stored locally per project inside isolated IndexedDB (apk_inspector_advanced_db). Never transmitted off-device or mixed with original APK blobs.',
};

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const storeName of Object.values(STORES)) {
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName);
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function idbPut<T>(storeName: string, key: string, value: T): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export interface AdvancedInspectionStore {
  saveSnapshot(snapshot: AdvancedInspectionSnapshot): Promise<void>;
  getSnapshot(projectId: string): Promise<AdvancedInspectionSnapshot | undefined>;
  savePrivacySettings(projectId: string, settings: AdvancedPrivacySettings): Promise<void>;
  getPrivacySettings(projectId: string): Promise<AdvancedPrivacySettings>;
  deleteProjectAdvancedData(projectId: string): Promise<void>;
}

/**
 * Isolated IndexedDB storage strictly for Part 15 Advanced Inspection Tools.
 * Never opens or mutates apk_inspector_studio_db originals.
 */
export const advancedStorage: AdvancedInspectionStore = {
  async saveSnapshot(snapshot: AdvancedInspectionSnapshot): Promise<void> {
    await idbPut(STORES.snapshots, snapshot.projectId, snapshot);
  },
  async getSnapshot(projectId: string): Promise<AdvancedInspectionSnapshot | undefined> {
    return idbGet<AdvancedInspectionSnapshot>(STORES.snapshots, projectId);
  },
  async savePrivacySettings(projectId: string, settings: AdvancedPrivacySettings): Promise<void> {
    await idbPut(STORES.privacy, projectId, settings);
  },
  async getPrivacySettings(projectId: string): Promise<AdvancedPrivacySettings> {
    const stored = await idbGet<AdvancedPrivacySettings>(STORES.privacy, projectId);
    return stored ?? { ...DEFAULT_ADVANCED_PRIVACY, disabledToolIds: [...DEFAULT_ADVANCED_PRIVACY.disabledToolIds] };
  },
  async deleteProjectAdvancedData(projectId: string): Promise<void> {
    await Promise.all([
      idbDelete(STORES.snapshots, projectId),
      idbDelete(STORES.privacy, projectId),
    ]);
  },
};

export async function clearAllAdvancedData(): Promise<void> {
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

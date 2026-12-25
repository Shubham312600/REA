import type {
  ActivityEventRecord,
  AnalysisJobRecord,
  AppSettings,
  CrashReport,
  DecompilerProjectData,
  ExplorerProjectState,
  ExtractionReport,
  InspectorProject,
  LogEntry,
  MappingFileRecord,
  RuntimeEvent,
  RuntimeScreenshotRecord,
  RuntimeSessionSummary,
  WorkspaceStorageSummary,
} from './models';
import { createSecurityLimitsFromPreset } from './security';

const DB_NAME = 'apk_inspector_studio_db';
const DB_VERSION = 1;

const STORES = {
  blobs: 'project_blobs', // source APK archive bytes keyed by projectId
  extractions: 'extractions', // ExtractionReport keyed by projectId
  extractedEntries: 'extracted_entries', // raw Uint8Array or text content keyed by `${projectId}::${path}`
  decompiler: 'decompiler_data', // DecompilerProjectData keyed by projectId
  screenshots: 'actual_screenshots', // RuntimeScreenshotRecord[] keyed by projectId
  runtimeEvents: 'runtime_events', // RuntimeEvent[] keyed by projectId
} as const;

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

async function idbDeleteByPrefix(storeName: string, prefix: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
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
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbClearAll(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(Object.values(STORES), 'readwrite');
    for (const storeName of Object.values(STORES)) {
      tx.objectStore(storeName).clear();
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// LocalStorage Keys
const LS_KEYS = {
  settings: 'apkinspector.settings.v1',
  projects: 'apkinspector.projects.v1',
  jobs: 'apkinspector.jobs.v1',
  activity: 'apkinspector.activity.v1',
  logs: 'apkinspector.logs.v1',
  crash: 'apkinspector.crash.v1',
  selectedProjectId: 'apkinspector.selected_project.v1',
  explorerStates: 'apkinspector.explorer_states.v1',
  mappings: 'apkinspector.mappings.v1',
  runtimeSessions: 'apkinspector.runtime_sessions.v1',
} as const;

export const DEFAULT_SETTINGS: AppSettings = {
  themeMode: 'DARK',
  defaultWorkspaceLayout: 'AUTO_ADAPTIVE',
  loggingEnabled: true,
  minimumLogLevel: 'INFO',
  securityLimitPreset: 'STANDARD',
  securityLimits: createSecurityLimitsFromPreset('STANDARD'),
};

function lsRead<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function lsWrite<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // quota or privacy mode fallback
  }
}

export const localStore = {
  getSettings(): AppSettings {
    const stored = lsRead<Partial<AppSettings>>(LS_KEYS.settings, {});
    const preset = stored.securityLimitPreset ?? 'STANDARD';
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      securityLimitPreset: preset,
      securityLimits: createSecurityLimitsFromPreset(preset),
    };
  },
  saveSettings(settings: AppSettings): void {
    lsWrite(LS_KEYS.settings, settings);
  },

  getProjects(): InspectorProject[] {
    return lsRead<InspectorProject[]>(LS_KEYS.projects, []);
  },
  saveProjects(projects: InspectorProject[]): void {
    lsWrite(LS_KEYS.projects, projects);
  },

  getJobs(): AnalysisJobRecord[] {
    return lsRead<AnalysisJobRecord[]>(LS_KEYS.jobs, []);
  },
  saveJobs(jobs: AnalysisJobRecord[]): void {
    lsWrite(LS_KEYS.jobs, jobs);
  },

  getActivity(): ActivityEventRecord[] {
    return lsRead<ActivityEventRecord[]>(LS_KEYS.activity, []);
  },
  saveActivity(events: ActivityEventRecord[]): void {
    lsWrite(LS_KEYS.activity, events.slice(0, 100));
  },

  getLogs(): LogEntry[] {
    return lsRead<LogEntry[]>(LS_KEYS.logs, []);
  },
  saveLogs(logs: LogEntry[]): void {
    lsWrite(LS_KEYS.logs, logs.slice(0, 500));
  },

  getCrashReport(): CrashReport | null {
    return lsRead<CrashReport | null>(LS_KEYS.crash, null);
  },
  saveCrashReport(report: CrashReport | null): void {
    if (!report) localStorage.removeItem(LS_KEYS.crash);
    else lsWrite(LS_KEYS.crash, report);
  },

  getSelectedProjectId(): string | null {
    return lsRead<string | null>(LS_KEYS.selectedProjectId, null);
  },
  saveSelectedProjectId(projectId: string | null): void {
    if (!projectId) localStorage.removeItem(LS_KEYS.selectedProjectId);
    else lsWrite(LS_KEYS.selectedProjectId, projectId);
  },

  getExplorerState(projectId: string): ExplorerProjectState {
    const all = lsRead<Record<string, ExplorerProjectState>>(LS_KEYS.explorerStates, {});
    return (
      all[projectId] ?? {
        lastDocumentId: null,
        preferredFormat: 'JAVA_LIKE_RECONSTRUCTED',
        fontSizePx: 13,
        wordWrap: false,
        showGutter: true,
        showDetailsPane: true,
        bookmarks: [],
        recents: [],
        recentSearches: [],
      }
    );
  },
  saveExplorerState(projectId: string, state: ExplorerProjectState): void {
    const all = lsRead<Record<string, ExplorerProjectState>>(LS_KEYS.explorerStates, {});
    all[projectId] = state;
    lsWrite(LS_KEYS.explorerStates, all);
  },

  getMappings(projectId: string): MappingFileRecord[] {
    const all = lsRead<Record<string, MappingFileRecord[]>>(LS_KEYS.mappings, {});
    return all[projectId] ?? [];
  },
  saveMappings(projectId: string, records: MappingFileRecord[]): void {
    const all = lsRead<Record<string, MappingFileRecord[]>>(LS_KEYS.mappings, {});
    all[projectId] = records;
    lsWrite(LS_KEYS.mappings, all);
  },

  getRuntimeSessions(projectId: string): RuntimeSessionSummary[] {
    const all = lsRead<Record<string, RuntimeSessionSummary[]>>(LS_KEYS.runtimeSessions, {});
    return all[projectId] ?? [];
  },
  saveRuntimeSessions(projectId: string, sessions: RuntimeSessionSummary[]): void {
    const all = lsRead<Record<string, RuntimeSessionSummary[]>>(LS_KEYS.runtimeSessions, {});
    all[projectId] = sessions;
    lsWrite(LS_KEYS.runtimeSessions, all);
  },

  async saveProjectArchive(projectId: string, data: Uint8Array): Promise<void> {
    await idbPut(STORES.blobs, projectId, data);
  },
  async getProjectArchive(projectId: string): Promise<Uint8Array | undefined> {
    return idbGet<Uint8Array>(STORES.blobs, projectId);
  },

  async saveExtractionReport(projectId: string, report: ExtractionReport): Promise<void> {
    await idbPut(STORES.extractions, projectId, report);
  },
  async getExtractionReport(projectId: string): Promise<ExtractionReport | undefined> {
    return idbGet<ExtractionReport>(STORES.extractions, projectId);
  },

  async saveExtractedEntry(projectId: string, path: string, content: Uint8Array): Promise<void> {
    await idbPut(STORES.extractedEntries, `${projectId}::${path}`, content);
  },
  async getExtractedEntry(projectId: string, path: string): Promise<Uint8Array | undefined> {
    return idbGet<Uint8Array>(STORES.extractedEntries, `${projectId}::${path}`);
  },

  async saveDecompilerData(projectId: string, data: DecompilerProjectData): Promise<void> {
    await idbPut(STORES.decompiler, projectId, data);
  },
  async getDecompilerData(projectId: string): Promise<DecompilerProjectData | undefined> {
    return idbGet<DecompilerProjectData>(STORES.decompiler, projectId);
  },

  async saveScreenshots(projectId: string, screenshots: RuntimeScreenshotRecord[]): Promise<void> {
    await idbPut(STORES.screenshots, projectId, screenshots);
  },
  async getScreenshots(projectId: string): Promise<RuntimeScreenshotRecord[]> {
    return (await idbGet<RuntimeScreenshotRecord[]>(STORES.screenshots, projectId)) ?? [];
  },

  async saveRuntimeEvents(projectId: string, events: RuntimeEvent[]): Promise<void> {
    await idbPut(STORES.runtimeEvents, projectId, events.slice(-1500));
  },
  async getRuntimeEvents(projectId: string): Promise<RuntimeEvent[]> {
    return (await idbGet<RuntimeEvent[]>(STORES.runtimeEvents, projectId)) ?? [];
  },

  async deleteProjectWorkingData(projectId: string): Promise<void> {
    await Promise.all([
      idbDelete(STORES.extractions, projectId),
      idbDeleteByPrefix(STORES.extractedEntries, `${projectId}::`),
      idbDelete(STORES.decompiler, projectId),
      idbDelete(STORES.screenshots, projectId),
      idbDelete(STORES.runtimeEvents, projectId),
    ]);
  },

  async deleteProjectCompletely(projectId: string): Promise<void> {
    await Promise.all([
      idbDelete(STORES.blobs, projectId),
      this.deleteProjectWorkingData(projectId),
    ]);
    const expAll = lsRead<Record<string, ExplorerProjectState>>(LS_KEYS.explorerStates, {});
    delete expAll[projectId];
    lsWrite(LS_KEYS.explorerStates, expAll);

    const mapAll = lsRead<Record<string, MappingFileRecord[]>>(LS_KEYS.mappings, {});
    delete mapAll[projectId];
    lsWrite(LS_KEYS.mappings, mapAll);

    const rtAll = lsRead<Record<string, RuntimeSessionSummary[]>>(LS_KEYS.runtimeSessions, {});
    delete rtAll[projectId];
    lsWrite(LS_KEYS.runtimeSessions, rtAll);
  },

  async clearAllLocalData(): Promise<void> {
    for (const key of Object.values(LS_KEYS)) {
      localStorage.removeItem(key);
    }
    await idbClearAll();
  },

  async estimateStorageSummary(): Promise<WorkspaceStorageSummary> {
    const projects = this.getProjects();
    const logs = this.getLogs();
    const usedWorkspaceBytes = projects.reduce((acc, p) => acc + p.fileMetadata.byteSize, 0);
    const usedDiagnosticsBytes = new TextEncoder().encode(JSON.stringify(logs)).byteLength;

    let availableBytes = 512 * 1024 * 1024;
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      try {
        const est = await navigator.storage.estimate();
        if (typeof est.quota === 'number' && typeof est.usage === 'number') {
          availableBytes = Math.max(0, est.quota - est.usage);
        }
      } catch {
        // leave conservative fallback
      }
    }

    return {
      workspacePathLabel: 'IndexedDB / App-Private Sandbox',
      availableBytes,
      usedWorkspaceBytes,
      usedDiagnosticsBytes,
      isWritable: true,
    };
  },
};

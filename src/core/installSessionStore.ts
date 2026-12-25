import type {
  InstallReceipt,
  InstallSessionRecord,
} from '../features/install/installLifecycle';

const SESSIONS_KEY = 'apkinspector.install_sessions.v1';
const RECEIPTS_KEY = 'apkinspector.install_receipts.v1';

function readMap<T>(key: string): Record<string, T> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, T>;
  } catch {
    return {};
  }
}

function writeMap<T>(key: string, data: Record<string, T>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Quota or private browsing restriction
  }
}

export const installSessionStore = {
  saveSession(record: InstallSessionRecord): void {
    const all = readMap<InstallSessionRecord>(SESSIONS_KEY);
    all[record.projectId] = record;
    writeMap(SESSIONS_KEY, all);
  },

  getSession(projectId: string): InstallSessionRecord | null {
    return readMap<InstallSessionRecord>(SESSIONS_KEY)[projectId] ?? null;
  },

  removeSession(projectId: string): void {
    const all = readMap<InstallSessionRecord>(SESSIONS_KEY);
    if (projectId in all) {
      delete all[projectId];
      writeMap(SESSIONS_KEY, all);
    }
  },

  saveReceipt(receipt: InstallReceipt): void {
    const all = readMap<InstallReceipt[]>(RECEIPTS_KEY);
    const list = all[receipt.projectId] ?? [];
    all[receipt.projectId] = [
      receipt,
      ...list.filter((item) => item.receiptId !== receipt.receiptId),
    ].slice(0, 10);
    writeMap(RECEIPTS_KEY, all);
  },

  getReceipts(projectId: string): InstallReceipt[] {
    return readMap<InstallReceipt[]>(RECEIPTS_KEY)[projectId] ?? [];
  },

  getLatestReceipt(projectId: string): InstallReceipt | null {
    return this.getReceipts(projectId)[0] ?? null;
  },

  removeProjectData(projectId: string): void {
    this.removeSession(projectId);
    const receipts = readMap<InstallReceipt[]>(RECEIPTS_KEY);
    if (projectId in receipts) {
      delete receipts[projectId];
      writeMap(RECEIPTS_KEY, receipts);
    }
  },
};

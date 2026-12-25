import type { NativeProjectArtifact } from '../features/workspace/workspaceJournal';

const STORAGE_KEY = 'apkinspector.native_artifacts.v1';

function readAll(): Record<string, NativeProjectArtifact[]> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, NativeProjectArtifact[]>;
  } catch {
    return {};
  }
}

function writeAll(data: Record<string, NativeProjectArtifact[]>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Quota or private browsing restriction
  }
}

export const nativeStagingStore = {
  saveArtifact(artifact: NativeProjectArtifact): void {
    const all = readAll();
    const list = all[artifact.projectId] ?? [];
    all[artifact.projectId] = [
      ...list.filter((item) => item.artifactId !== artifact.artifactId),
      artifact,
    ];
    writeAll(all);
  },

  getArtifactsForProject(projectId: string): NativeProjectArtifact[] {
    return readAll()[projectId] ?? [];
  },

  getLatestReadyArtifact(projectId: string): NativeProjectArtifact | null {
    const items = this.getArtifactsForProject(projectId)
      .filter((a) => a.stagingState === 'READY' && a.integrity === 'VERIFIED');
    if (items.length === 0) return null;
    return items[items.length - 1];
  },

  removeProjectArtifacts(projectId: string): void {
    const all = readAll();
    if (projectId in all) {
      delete all[projectId];
      writeAll(all);
    }
  },

  clearAll(): void {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(STORAGE_KEY);
  },
};

import type { CompiledLayoutResult, DevicePreviewProfile } from '../../core/models';
import { computePreviewCacheKey, PREVIEW_IR_SCHEMA_VERSION } from './previewContracts';

const MAX_CACHE_ENTRIES = 24;

/**
 * Fast, deterministic FNV-1a hex digest (64-bit split across two 32-bit lanes)
 * for synchronous content-hash cache invalidation in browser and Node.
 */
export function fastContentHash(input: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export class PreviewIrCache {
  private readonly store = new Map<string, CompiledLayoutResult>();
  private readonly maxEntries: number;

  constructor(maxEntries = MAX_CACHE_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  buildKey(params: {
    projectId: string;
    apkSha256: string;
    layoutXml: string;
    resourceSignature: string;
    profile: DevicePreviewProfile;
    schemaVersion?: string;
  }): string {
    return computePreviewCacheKey({
      projectId: params.projectId,
      apkSha256: params.apkSha256,
      layoutHash: fastContentHash(params.layoutXml),
      resourceHash: fastContentHash(params.resourceSignature),
      profile: params.profile,
      schemaVersion: params.schemaVersion ?? PREVIEW_IR_SCHEMA_VERSION,
    });
  }

  get(key: string): CompiledLayoutResult | undefined {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, hit);
    return { ...hit, cacheHit: true };
  }

  set(key: string, value: CompiledLayoutResult): void {
    if (this.store.has(key)) this.store.delete(key);
    this.store.set(key, value);
    while (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }
  }

  invalidateProject(projectId: string): number {
    let removed = 0;
    const needle = `|${projectId}|`;
    for (const key of Array.from(this.store.keys())) {
      if (key.includes(needle)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

export const defaultPreviewIrCache = new PreviewIrCache();

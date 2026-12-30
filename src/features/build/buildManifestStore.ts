import {
  findForbiddenSecretKeys,
  type BuildExecutionTarget,
  type BuildJobMode,
  type BuildTargetFormat,
  type ToolchainToolId,
} from './buildContracts';

export const BUILD_MANIFEST_SCHEMA_VERSION = 1;

export interface BuildManifestToolchainVersion {
  toolId: ToolchainToolId | string;
  version: string;
  executionTarget: BuildExecutionTarget;
}

export interface BuildManifestSigningRef {
  profileId: string;
  label: string;
  kind: 'DEBUG_TEST' | 'RELEASE';
  certificateSha256: string | null;
  subjectLabel?: string;
}

export interface BuildManifestArtifact {
  relativePath: string;
  kind: string;
  sha256Hex: string;
  byteSize: number;
  verified: boolean;
}

export interface ReproducibleBuildManifest {
  schemaVersion: number;
  buildId: string;
  projectId: string;
  snapshotId: string;
  sourceApkSha256: string;
  revisionIds: ReadonlyArray<string>;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  toolchainVersions: ReadonlyArray<BuildManifestToolchainVersion>;
  signingProfileRef: Readonly<BuildManifestSigningRef> | null;
  outputApkSha256: string | null;
  outputByteSize: number;
  outputArtifacts: ReadonlyArray<BuildManifestArtifact>;
  createdAtIso: string;
  manifestDigestSha256: string;
}

export interface BuildManifestDiff {
  reproducibleMatch: boolean;
  outputHashChanged: boolean;
  alignmentModeChanged: boolean;
  signingCertChanged: boolean;
  addedRevisionIds: string[];
  removedRevisionIds: string[];
  toolchainChanges: {
    added: BuildManifestToolchainVersion[];
    removed: BuildManifestToolchainVersion[];
    versionChanged: Array<{ toolId: string; fromVersion: string; toVersion: string }>;
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) {
      deepFreeze(v);
    }
  }
  return value;
}

async function computeManifestDigest(payload: Omit<ReproducibleBuildManifest, 'manifestDigestSha256'>): Promise<string> {
  const canonical = JSON.stringify({
    schemaVersion: payload.schemaVersion,
    buildId: payload.buildId,
    projectId: payload.projectId,
    snapshotId: payload.snapshotId,
    sourceApkSha256: payload.sourceApkSha256,
    revisionIds: payload.revisionIds,
    mode: payload.mode,
    targetFormat: payload.targetFormat,
    targetApiLevel: payload.targetApiLevel,
    alignNative16Kb: payload.alignNative16Kb,
    toolchainVersions: payload.toolchainVersions,
    signingProfileRef: payload.signingProfileRef,
    outputApkSha256: payload.outputApkSha256,
    outputByteSize: payload.outputByteSize,
    outputArtifacts: payload.outputArtifacts,
    createdAtIso: payload.createdAtIso,
  });
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function createReproducibleBuildManifest(input: {
  buildId: string;
  projectId: string;
  snapshotId: string;
  sourceApkSha256: string;
  revisionIds: string[];
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  toolchainVersions: BuildManifestToolchainVersion[];
  signingProfileRef: BuildManifestSigningRef | null;
  outputApkSha256: string | null;
  outputByteSize: number;
  outputArtifacts: BuildManifestArtifact[];
  createdAtIso?: string;
}): Promise<ReproducibleBuildManifest> {
  const forbidden = findForbiddenSecretKeys(input);
  if (forbidden.length > 0) {
    throw new Error(`Refusing to create build manifest with forbidden secret key(s): ${forbidden.join(', ')}`);
  }

  const revisionIds = [...new Set(input.revisionIds)].sort();
  const toolchainVersions = [...input.toolchainVersions]
    .map((t) => ({ toolId: t.toolId, version: t.version, executionTarget: t.executionTarget }))
    .sort((a, b) => (a.toolId < b.toolId ? -1 : a.toolId > b.toolId ? 1 : 0));
  const outputArtifacts = [...input.outputArtifacts]
    .map((a) => ({ ...a }))
    .sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));

  const base: Omit<ReproducibleBuildManifest, 'manifestDigestSha256'> = {
    schemaVersion: BUILD_MANIFEST_SCHEMA_VERSION,
    buildId: input.buildId,
    projectId: input.projectId,
    snapshotId: input.snapshotId,
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    revisionIds,
    mode: input.mode,
    targetFormat: input.targetFormat,
    targetApiLevel: input.targetApiLevel,
    alignNative16Kb: input.alignNative16Kb,
    toolchainVersions,
    signingProfileRef: input.signingProfileRef
      ? {
          ...input.signingProfileRef,
          certificateSha256: input.signingProfileRef.certificateSha256?.toLowerCase() ?? null,
        }
      : null,
    outputApkSha256: input.outputApkSha256?.toLowerCase() ?? null,
    outputByteSize: Math.max(0, input.outputByteSize),
    outputArtifacts,
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  };

  const manifestDigestSha256 = await computeManifestDigest(base);
  return deepFreeze({ ...base, manifestDigestSha256 });
}

export async function verifyBuildManifestIntegrity(
  manifest: ReproducibleBuildManifest,
): Promise<{ ok: boolean; errors: string[] }> {
  const errors: string[] = [];
  const forbidden = findForbiddenSecretKeys(manifest);
  if (forbidden.length > 0) {
    errors.push(`Forbidden secret key(s) detected: ${forbidden.join(', ')}`);
  }
  const { manifestDigestSha256, ...rest } = manifest;
  const expected = await computeManifestDigest(rest);
  if (expected !== manifestDigestSha256) {
    errors.push('Manifest digest mismatch: record appears tampered.');
  }
  return { ok: errors.length === 0, errors };
}

export function compareBuildManifests(
  baseline: ReproducibleBuildManifest,
  candidate: ReproducibleBuildManifest,
): BuildManifestDiff {
  const baseRevs = new Set(baseline.revisionIds);
  const candRevs = new Set(candidate.revisionIds);
  const addedRevisionIds = [...candRevs].filter((r) => !baseRevs.has(r)).sort();
  const removedRevisionIds = [...baseRevs].filter((r) => !candRevs.has(r)).sort();

  const baseTools = new Map(baseline.toolchainVersions.map((t) => [t.toolId, t]));
  const candTools = new Map(candidate.toolchainVersions.map((t) => [t.toolId, t]));
  const added: BuildManifestToolchainVersion[] = [];
  const removed: BuildManifestToolchainVersion[] = [];
  const versionChanged: Array<{ toolId: string; fromVersion: string; toVersion: string }> = [];

  for (const [id, tool] of candTools.entries()) {
    const prev = baseTools.get(id);
    if (!prev) added.push(tool);
    else if (prev.version !== tool.version) {
      versionChanged.push({ toolId: id, fromVersion: prev.version, toVersion: tool.version });
    }
  }
  for (const [id, tool] of baseTools.entries()) {
    if (!candTools.has(id)) removed.push(tool);
  }

  const outputHashChanged = baseline.outputApkSha256 !== candidate.outputApkSha256;
  const alignmentModeChanged = baseline.alignNative16Kb !== candidate.alignNative16Kb;
  const signingCertChanged =
    (baseline.signingProfileRef?.certificateSha256 ?? null) !==
    (candidate.signingProfileRef?.certificateSha256 ?? null);

  return {
    reproducibleMatch:
      !outputHashChanged &&
      !alignmentModeChanged &&
      !signingCertChanged &&
      addedRevisionIds.length === 0 &&
      removedRevisionIds.length === 0 &&
      added.length === 0 &&
      removed.length === 0 &&
      versionChanged.length === 0,
    outputHashChanged,
    alignmentModeChanged,
    signingCertChanged,
    addedRevisionIds,
    removedRevisionIds,
    toolchainChanges: { added, removed, versionChanged },
  };
}

export class BuildManifestStore {
  private readonly manifests = new Map<string, ReproducibleBuildManifest>();
  private readonly nowIso: () => string;

  constructor(options?: { nowIso?: () => string }) {
    this.nowIso = options?.nowIso ?? (() => new Date().toISOString());
  }

  size(): number {
    return this.manifests.size;
  }

  async save(manifest: ReproducibleBuildManifest): Promise<void> {
    const check = await verifyBuildManifestIntegrity(manifest);
    if (!check.ok) {
      throw new Error(`Invalid build manifest: ${check.errors.join('; ')}`);
    }
    const existing = this.manifests.get(manifest.buildId);
    if (existing) {
      if (existing.manifestDigestSha256 === manifest.manifestDigestSha256) return;
      throw new Error(`Conflicting immutable build manifest already exists for buildId "${manifest.buildId}".`);
    }
    this.manifests.set(manifest.buildId, deepFreeze(JSON.parse(JSON.stringify(manifest))));
  }

  listByProject(projectId: string): ReproducibleBuildManifest[] {
    return [...this.manifests.values()]
      .filter((m) => m.projectId === projectId)
      .sort((a, b) => (a.createdAtIso < b.createdAtIso ? 1 : a.createdAtIso > b.createdAtIso ? -1 : 0));
  }

  traceByOutputSha256(sha256: string): ReproducibleBuildManifest[] {
    const target = sha256.toLowerCase();
    return [...this.manifests.values()].filter((m) => m.outputApkSha256 === target);
  }

  exportState(): { schemaVersion: number; exportedAtIso: string; manifests: ReproducibleBuildManifest[] } {
    return {
      schemaVersion: BUILD_MANIFEST_SCHEMA_VERSION,
      exportedAtIso: this.nowIso(),
      manifests: [...this.manifests.values()],
    };
  }

  async importState(
    raw: unknown,
  ): Promise<{ ok: true; importedCount: number; rejectedCount: number } | { ok: false; error: string }> {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: 'Build manifest export must be an object.' };
    }
    const parsed = raw as { schemaVersion?: number; manifests?: unknown };
    if (parsed.schemaVersion !== BUILD_MANIFEST_SCHEMA_VERSION || !Array.isArray(parsed.manifests)) {
      return { ok: false, error: 'Unsupported build manifest export schema version.' };
    }

    let importedCount = 0;
    let rejectedCount = 0;
    for (const item of parsed.manifests) {
      try {
        await this.save(item as ReproducibleBuildManifest);
        importedCount += 1;
      } catch {
        rejectedCount += 1;
      }
    }

    return { ok: true, importedCount, rejectedCount };
  }
}

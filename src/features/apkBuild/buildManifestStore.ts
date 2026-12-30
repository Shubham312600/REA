/**
 * Immutable, deeply frozen, tamper-evident reproducible build manifest store.
 * Rejects secret keys and conflicting overwrites for an existing buildId.
 */

import {
  findForbiddenSecretKeys,
  sha256HexText,
  type BuildArtifactRef,
  type BuildJobMode,
  type BuildTargetFormat,
  type ExecutionTarget,
  type ToolchainToolId,
} from './buildContracts';

export const BUILD_MANIFEST_SCHEMA_VERSION = 1;

export interface BuildManifestToolchainVersion {
  toolId: ToolchainToolId | string;
  version: string;
  executionTarget: ExecutionTarget;
}

export interface BuildManifestSigningProfileRef {
  profileId: string;
  label: string;
  kind: 'DEBUG_TEST' | 'RELEASE';
  certificateSha256: string | null;
  subjectLabel?: string;
}

export interface ReproducibleBuildManifest {
  readonly schemaVersion: number;
  readonly buildId: string;
  readonly projectId: string;
  readonly snapshotId: string;
  readonly sourceApkSha256: string;
  readonly revisionIds: readonly string[];
  readonly mode: BuildJobMode;
  readonly targetFormat: BuildTargetFormat;
  readonly targetApiLevel: number;
  readonly alignNative16Kb: boolean;
  readonly toolchainVersions: readonly BuildManifestToolchainVersion[];
  readonly signingProfileRef: BuildManifestSigningProfileRef | null;
  readonly outputApkSha256: string | null;
  readonly outputByteSize: number;
  readonly outputArtifacts: readonly BuildArtifactRef[];
  readonly createdAtIso: string;
  readonly manifestDigestSha256: string;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

async function computeManifestDigest(
  body: Omit<ReproducibleBuildManifest, 'manifestDigestSha256'>,
): Promise<string> {
  return sha256HexText(JSON.stringify(body));
}

export async function createReproducibleBuildManifest(input: {
  buildId: string;
  projectId: string;
  snapshotId: string;
  sourceApkSha256: string;
  revisionIds: readonly string[];
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  toolchainVersions: readonly BuildManifestToolchainVersion[];
  signingProfileRef: BuildManifestSigningProfileRef | null;
  outputApkSha256: string | null;
  outputByteSize: number;
  outputArtifacts: readonly BuildArtifactRef[];
  createdAtIso?: string;
}): Promise<ReproducibleBuildManifest> {
  const forbidden = findForbiddenSecretKeys(input);
  if (forbidden.length > 0) {
    throw new Error(`Build manifest rejected forbidden secret key(s): ${forbidden.join(', ')}`);
  }

  const revisionIds = [...new Set(input.revisionIds)].sort();
  const toolchainVersions = [...input.toolchainVersions]
    .map((t) => ({ toolId: t.toolId, version: t.version, executionTarget: t.executionTarget }))
    .sort((a, b) => a.toolId.localeCompare(b.toolId));
  const outputArtifacts = [...input.outputArtifacts]
    .map((a) => ({
      relativePath: a.relativePath,
      kind: a.kind,
      sha256Hex: a.sha256Hex.toLowerCase(),
      byteSize: Math.max(0, a.byteSize),
      verified: Boolean(a.verified),
    }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  const body: Omit<ReproducibleBuildManifest, 'manifestDigestSha256'> = {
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
          profileId: input.signingProfileRef.profileId,
          label: input.signingProfileRef.label,
          kind: input.signingProfileRef.kind,
          certificateSha256: input.signingProfileRef.certificateSha256?.toLowerCase() ?? null,
          ...(input.signingProfileRef.subjectLabel
            ? { subjectLabel: input.signingProfileRef.subjectLabel }
            : {}),
        }
      : null,
    outputApkSha256: input.outputApkSha256?.toLowerCase() ?? null,
    outputByteSize: Math.max(0, input.outputByteSize),
    outputArtifacts,
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  };

  const manifestDigestSha256 = await computeManifestDigest(body);
  return deepFreeze({ ...body, manifestDigestSha256 });
}

export async function verifyBuildManifestIntegrity(
  manifest: ReproducibleBuildManifest,
): Promise<{ ok: boolean; errors: string[] }> {
  const errors: string[] = [];
  const forbidden = findForbiddenSecretKeys(manifest);
  if (forbidden.length > 0) {
    errors.push(`Forbidden secret key(s) present: ${forbidden.join(', ')}`);
  }
  const { manifestDigestSha256, ...body } = manifest;
  const expected = await computeManifestDigest(body);
  if (expected !== manifestDigestSha256) {
    errors.push(
      `Manifest digest mismatch (expected ${expected.slice(0, 12)}, found ${String(manifestDigestSha256).slice(0, 12)}).`,
    );
  }
  return { ok: errors.length === 0, errors };
}

export function compareBuildManifests(
  baseline: ReproducibleBuildManifest,
  candidate: ReproducibleBuildManifest,
): {
  reproducibleMatch: boolean;
  outputHashChanged: boolean;
  alignmentModeChanged: boolean;
  signingCertChanged: boolean;
  addedRevisionIds: string[];
  removedRevisionIds: string[];
  toolchainChanges: {
    added: string[];
    removed: string[];
    versionChanged: Array<{ toolId: string; fromVersion: string; toVersion: string }>;
  };
} {
  const baseRevs = new Set(baseline.revisionIds);
  const candRevs = new Set(candidate.revisionIds);
  const baseTools = new Map(baseline.toolchainVersions.map((t) => [t.toolId, t.version]));
  const candTools = new Map(candidate.toolchainVersions.map((t) => [t.toolId, t.version]));

  const added: string[] = [];
  const removed: string[] = [];
  const versionChanged: Array<{ toolId: string; fromVersion: string; toVersion: string }> = [];

  for (const [toolId, ver] of candTools.entries()) {
    const prev = baseTools.get(toolId);
    if (!prev) added.push(toolId);
    else if (prev !== ver) versionChanged.push({ toolId, fromVersion: prev, toVersion: ver });
  }
  for (const toolId of baseTools.keys()) {
    if (!candTools.has(toolId)) removed.push(toolId);
  }

  const outputHashChanged = baseline.outputApkSha256 !== candidate.outputApkSha256;
  const alignmentModeChanged = baseline.alignNative16Kb !== candidate.alignNative16Kb;
  const signingCertChanged =
    (baseline.signingProfileRef?.certificateSha256 ?? null) !==
    (candidate.signingProfileRef?.certificateSha256 ?? null);

  return {
    reproducibleMatch: !outputHashChanged && !alignmentModeChanged && !signingCertChanged,
    outputHashChanged,
    alignmentModeChanged,
    signingCertChanged,
    addedRevisionIds: [...candRevs].filter((r) => !baseRevs.has(r)).sort(),
    removedRevisionIds: [...baseRevs].filter((r) => !candRevs.has(r)).sort(),
    toolchainChanges: {
      added: added.sort(),
      removed: removed.sort(),
      versionChanged: versionChanged.sort((a, b) => a.toolId.localeCompare(b.toolId)),
    },
  };
}

export class BuildManifestStore {
  private readonly nowIso: () => string;
  private readonly manifests = new Map<string, ReproducibleBuildManifest>();

  constructor(options?: { nowIso?: () => string }) {
    this.nowIso = options?.nowIso ?? (() => new Date().toISOString());
  }

  size(): number {
    return this.manifests.size;
  }

  async save(manifest: ReproducibleBuildManifest): Promise<ReproducibleBuildManifest> {
    const integrity = await verifyBuildManifestIntegrity(manifest);
    if (!integrity.ok) {
      throw new Error(`Invalid build manifest: ${integrity.errors.join(' ')}`);
    }
    const existing = this.manifests.get(manifest.buildId);
    if (existing) {
      if (existing.manifestDigestSha256 === manifest.manifestDigestSha256) {
        return existing;
      }
      throw new Error(`Immutable build manifest conflict for buildId "${manifest.buildId}".`);
    }
    const frozen = deepFreeze(JSON.parse(JSON.stringify(manifest)) as ReproducibleBuildManifest);
    this.manifests.set(frozen.buildId, frozen);
    return frozen;
  }

  listByProject(projectId: string): ReproducibleBuildManifest[] {
    return [...this.manifests.values()]
      .filter((m) => m.projectId === projectId)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  traceByOutputSha256(sha256Hex: string): ReproducibleBuildManifest[] {
    const target = sha256Hex.trim().toLowerCase();
    return [...this.manifests.values()].filter((m) => m.outputApkSha256 === target);
  }

  exportState(): {
    schemaVersion: number;
    exportedAtIso: string;
    manifests: ReproducibleBuildManifest[];
  } {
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
      return { ok: false, error: 'Manifest store payload must be an object.' };
    }
    const obj = raw as { schemaVersion?: unknown; manifests?: unknown };
    if (obj.schemaVersion !== BUILD_MANIFEST_SCHEMA_VERSION || !Array.isArray(obj.manifests)) {
      return { ok: false, error: 'Unsupported build manifest store schema version.' };
    }
    let importedCount = 0;
    let rejectedCount = 0;
    for (const item of obj.manifests) {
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

/**
 * Immutable reproducible build manifest store.
 */

import { sha256HexString } from '../../core/security';
import {
  findForbiddenSecretKeys,
  type BuildArtifactRecord,
  type BuildJobMode,
  type BuildTargetFormat,
  type SigningProfileSummary,
} from './buildContracts';
import type { IndependentApkVerificationReport } from './independentApkVerifier';

export const BUILD_MANIFEST_SCHEMA_VERSION = 1 as const;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export interface BuildToolchainVersionRecord {
  toolId: string;
  version: string;
  executionTarget: 'IN_PROCESS_JS' | 'NATIVE_ANDROID_JVM' | 'NATIVE_ANDROID_NDK' | 'OPTIONAL_HOST_WORKER';
}

export interface BuildManifestArtifactRef {
  relativePath: string;
  kind: BuildArtifactRecord['kind'];
  sha256Hex: string;
  byteSize: number;
  verified: boolean;
}

export interface BuildManifestVerificationSnapshot {
  allChecksPassed: boolean;
  installableCandidate: boolean;
  signingIdentityChanged: boolean;
  summary: string;
  checkResults: Array<{
    id: string;
    passed: boolean;
    severity: 'INFO' | 'WARNING' | 'ERROR';
    message: string;
  }>;
}

export interface ReproducibleBuildManifest {
  readonly schemaVersion: typeof BUILD_MANIFEST_SCHEMA_VERSION;
  readonly buildId: string;
  readonly projectId: string;
  readonly snapshotId: string;
  readonly sourceApkSha256: string;
  readonly revisionIds: ReadonlyArray<string>;
  readonly mode: BuildJobMode;
  readonly targetFormat: BuildTargetFormat;
  readonly targetApiLevel: number;
  readonly alignNative16Kb: boolean;
  readonly toolchainVersions: ReadonlyArray<BuildToolchainVersionRecord>;
  readonly signingProfileRef: SigningProfileSummary | null;
  readonly outputApkSha256: string | null;
  readonly outputByteSize: number;
  readonly outputArtifacts: ReadonlyArray<BuildManifestArtifactRef>;
  readonly verificationReport: BuildManifestVerificationSnapshot | null;
  readonly reproducibilityHashSha256: string;
  readonly createdAtIso: string;
}

export interface CreateBuildManifestInput {
  buildId: string;
  projectId: string;
  snapshotId: string;
  sourceApkSha256: string;
  revisionIds: ReadonlyArray<string>;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  toolchainVersions: ReadonlyArray<BuildToolchainVersionRecord>;
  signingProfileRef: SigningProfileSummary | null;
  outputApkSha256: string | null;
  outputByteSize: number;
  outputArtifacts: ReadonlyArray<BuildManifestArtifactRef>;
  verificationReport?: IndependentApkVerificationReport | BuildManifestVerificationSnapshot | null;
  createdAtIso?: string;
}

export interface BuildManifestIntegrityResult {
  ok: boolean;
  errors: string[];
  expectedReproducibilityHashSha256: string | null;
}

export interface BuildManifestDiffReport {
  baselineBuildId: string;
  candidateBuildId: string;
  reproducibleMatch: boolean;
  sourceApkChanged: boolean;
  snapshotChanged: boolean;
  outputHashChanged: boolean;
  byteDelta: number;
  targetApiChanged: boolean;
  alignmentModeChanged: boolean;
  signingCertChanged: boolean;
  addedRevisionIds: string[];
  removedRevisionIds: string[];
  toolchainChanges: {
    added: BuildToolchainVersionRecord[];
    removed: BuildToolchainVersionRecord[];
    versionChanged: Array<{
      toolId: string;
      fromVersion: string;
      toVersion: string;
    }>;
  };
}

export interface SerializedBuildManifestStore {
  schemaVersion: typeof BUILD_MANIFEST_SCHEMA_VERSION;
  exportedAtIso: string;
  manifests: ReproducibleBuildManifest[];
}

function isValidSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
  } else {
    for (const prop of Object.values(value as Record<string, unknown>)) deepFreeze(prop);
  }
  return value;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeToolchainVersions(
  versions: ReadonlyArray<BuildToolchainVersionRecord>,
): BuildToolchainVersionRecord[] {
  return versions
    .map((v) => ({
      toolId: v.toolId.trim(),
      version: v.version.trim(),
      executionTarget: v.executionTarget,
    }))
    .sort((a, b) => a.toolId.localeCompare(b.toolId) || a.version.localeCompare(b.version));
}

function normalizeArtifacts(
  artifacts: ReadonlyArray<BuildManifestArtifactRef>,
): BuildManifestArtifactRef[] {
  return artifacts
    .map((a) => ({
      relativePath: a.relativePath.replaceAll('\\', '/').replace(/^\/+/, '').trim(),
      kind: a.kind,
      sha256Hex: a.sha256Hex.toLowerCase(),
      byteSize: a.byteSize,
      verified: Boolean(a.verified),
    }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function normalizeVerificationSnapshot(
  report: CreateBuildManifestInput['verificationReport'],
): BuildManifestVerificationSnapshot | null {
  if (!report) return null;
  if ('checks' in report) {
    return {
      allChecksPassed: report.allChecksPassed,
      installableCandidate: report.installableCandidate,
      signingIdentityChanged: report.signingIdentityChanged,
      summary: report.summary,
      checkResults: report.checks.map((c) => ({
        id: c.id,
        passed: c.passed,
        severity: c.severity,
        message: c.detail,
      })),
    };
  }
  return cloneJson(report);
}

function extractCertFingerprint(ref: SigningProfileSummary | null): string | null {
  if (!ref) return null;
  const record = ref as unknown as Record<string, unknown>;
  const candidate = record.certificateSha256 ?? record.certSha256 ?? null;
  return typeof candidate === 'string' && candidate.trim().length > 0
    ? candidate.trim().toLowerCase()
    : ref.profileId;
}

async function computeReproducibilityHash(params: {
  projectId: string;
  snapshotId: string;
  sourceApkSha256: string;
  revisionIds: ReadonlyArray<string>;
  mode: BuildJobMode;
  targetFormat: BuildTargetFormat;
  targetApiLevel: number;
  alignNative16Kb: boolean;
  toolchainVersions: ReadonlyArray<BuildToolchainVersionRecord>;
  signingProfileRef: SigningProfileSummary | null;
  outputApkSha256: string | null;
  outputArtifacts: ReadonlyArray<BuildManifestArtifactRef>;
}): Promise<string> {
  const canonicalPayload = {
    schemaVersion: BUILD_MANIFEST_SCHEMA_VERSION,
    projectId: params.projectId,
    snapshotId: params.snapshotId,
    sourceApkSha256: params.sourceApkSha256.toLowerCase(),
    revisionIds: [...params.revisionIds],
    mode: params.mode,
    targetFormat: params.targetFormat,
    targetApiLevel: params.targetApiLevel,
    alignNative16Kb: params.alignNative16Kb,
    toolchainVersions: params.toolchainVersions,
    signingRef: params.signingProfileRef
      ? {
          profileId: params.signingProfileRef.profileId,
          kind: params.signingProfileRef.kind,
          certRef: extractCertFingerprint(params.signingProfileRef),
        }
      : null,
    outputApkSha256: params.outputApkSha256 ? params.outputApkSha256.toLowerCase() : null,
    outputArtifacts: params.outputArtifacts.map((a) => ({
      relativePath: a.relativePath,
      kind: a.kind,
      sha256Hex: a.sha256Hex.toLowerCase(),
      byteSize: a.byteSize,
      verified: a.verified,
    })),
  };
  return sha256HexString(JSON.stringify(canonicalPayload));
}

export async function createReproducibleBuildManifest(
  input: CreateBuildManifestInput,
): Promise<ReproducibleBuildManifest> {
  const forbidden = findForbiddenSecretKeys(input);
  if (forbidden.length > 0) {
    throw new Error(`Forbidden secret or shell key(s) in build manifest: ${forbidden.join(', ')}`);
  }
  if (!input.buildId.trim() || !input.projectId.trim() || !input.snapshotId.trim()) {
    throw new Error('buildId, projectId, and snapshotId are required for a build manifest.');
  }
  if (!isValidSha256(input.sourceApkSha256)) {
    throw new Error('sourceApkSha256 must be a valid 64-character hex SHA-256 digest.');
  }
  if (input.outputApkSha256 !== null && !isValidSha256(input.outputApkSha256)) {
    throw new Error('outputApkSha256 must be null or a valid 64-character hex SHA-256 digest.');
  }
  if (!Number.isInteger(input.targetApiLevel) || input.targetApiLevel < 1) {
    throw new Error('targetApiLevel must be a positive integer.');
  }
  if (!Number.isFinite(input.outputByteSize) || input.outputByteSize < 0) {
    throw new Error('outputByteSize must be a non-negative finite number.');
  }

  const revisionIds = Array.from(
    new Set(input.revisionIds.map((r) => r.trim()).filter((r) => r.length > 0)),
  ).sort();
  const toolchainVersions = normalizeToolchainVersions(input.toolchainVersions);
  const outputArtifacts = normalizeArtifacts(input.outputArtifacts);
  for (const artifact of outputArtifacts) {
    if (!artifact.relativePath) throw new Error('Manifest artifact relativePath must not be empty.');
    if (!isValidSha256(artifact.sha256Hex)) {
      throw new Error(`Manifest artifact "${artifact.relativePath}" has invalid SHA-256 digest.`);
    }
    if (!Number.isFinite(artifact.byteSize) || artifact.byteSize < 0) {
      throw new Error(`Manifest artifact "${artifact.relativePath}" has invalid byteSize.`);
    }
  }

  const signingProfileRef = input.signingProfileRef ? cloneJson(input.signingProfileRef) : null;
  const verificationReport = normalizeVerificationSnapshot(input.verificationReport);
  const reproducibilityHashSha256 = await computeReproducibilityHash({
    projectId: input.projectId.trim(),
    snapshotId: input.snapshotId.trim(),
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    revisionIds,
    mode: input.mode,
    targetFormat: input.targetFormat,
    targetApiLevel: input.targetApiLevel,
    alignNative16Kb: Boolean(input.alignNative16Kb),
    toolchainVersions,
    signingProfileRef,
    outputApkSha256: input.outputApkSha256 ? input.outputApkSha256.toLowerCase() : null,
    outputArtifacts,
  });

  const manifest: ReproducibleBuildManifest = {
    schemaVersion: BUILD_MANIFEST_SCHEMA_VERSION,
    buildId: input.buildId.trim(),
    projectId: input.projectId.trim(),
    snapshotId: input.snapshotId.trim(),
    sourceApkSha256: input.sourceApkSha256.toLowerCase(),
    revisionIds,
    mode: input.mode,
    targetFormat: input.targetFormat,
    targetApiLevel: input.targetApiLevel,
    alignNative16Kb: Boolean(input.alignNative16Kb),
    toolchainVersions,
    signingProfileRef,
    outputApkSha256: input.outputApkSha256 ? input.outputApkSha256.toLowerCase() : null,
    outputByteSize: input.outputByteSize,
    outputArtifacts,
    verificationReport,
    reproducibilityHashSha256,
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  };

  return deepFreeze(manifest);
}

export async function verifyBuildManifestIntegrity(
  manifest: ReproducibleBuildManifest,
): Promise<BuildManifestIntegrityResult> {
  const errors: string[] = [];
  if (manifest.schemaVersion !== BUILD_MANIFEST_SCHEMA_VERSION) {
    errors.push(`Unsupported schemaVersion: ${String(manifest.schemaVersion)}`);
  }
  const forbidden = findForbiddenSecretKeys(manifest);
  if (forbidden.length > 0) {
    errors.push(`Forbidden secret or shell key(s) detected: ${forbidden.join(', ')}`);
  }
  if (!isValidSha256(manifest.sourceApkSha256)) {
    errors.push('sourceApkSha256 is not a valid SHA-256 digest.');
  }
  if (manifest.outputApkSha256 !== null && !isValidSha256(manifest.outputApkSha256)) {
    errors.push('outputApkSha256 is not a valid SHA-256 digest.');
  }
  if (!isValidSha256(manifest.reproducibilityHashSha256)) {
    errors.push('reproducibilityHashSha256 is not a valid SHA-256 digest.');
  }

  let expectedHash: string | null = null;
  if (errors.length === 0) {
    expectedHash = await computeReproducibilityHash({
      projectId: manifest.projectId,
      snapshotId: manifest.snapshotId,
      sourceApkSha256: manifest.sourceApkSha256,
      revisionIds: [...manifest.revisionIds].sort(),
      mode: manifest.mode,
      targetFormat: manifest.targetFormat,
      targetApiLevel: manifest.targetApiLevel,
      alignNative16Kb: manifest.alignNative16Kb,
      toolchainVersions: normalizeToolchainVersions(manifest.toolchainVersions),
      signingProfileRef: manifest.signingProfileRef,
      outputApkSha256: manifest.outputApkSha256,
      outputArtifacts: normalizeArtifacts(manifest.outputArtifacts),
    });
    if (expectedHash !== manifest.reproducibilityHashSha256.toLowerCase()) {
      errors.push('Manifest reproducibilityHashSha256 mismatch (record may have been tampered with).');
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    expectedReproducibilityHashSha256: expectedHash,
  };
}

export function compareBuildManifests(
  baseline: ReproducibleBuildManifest,
  candidate: ReproducibleBuildManifest,
): BuildManifestDiffReport {
  const baseRevs = new Set(baseline.revisionIds);
  const candRevs = new Set(candidate.revisionIds);
  const addedRevisionIds = [...candRevs].filter((r) => !baseRevs.has(r)).sort();
  const removedRevisionIds = [...baseRevs].filter((r) => !candRevs.has(r)).sort();

  const baseTools = new Map(baseline.toolchainVersions.map((t) => [t.toolId, t]));
  const candTools = new Map(candidate.toolchainVersions.map((t) => [t.toolId, t]));
  const addedTools: BuildToolchainVersionRecord[] = [];
  const removedTools: BuildToolchainVersionRecord[] = [];
  const versionChanged: Array<{ toolId: string; fromVersion: string; toVersion: string }> = [];

  for (const [toolId, cand] of candTools.entries()) {
    const base = baseTools.get(toolId);
    if (!base) addedTools.push(cand);
    else if (base.version !== cand.version) {
      versionChanged.push({ toolId, fromVersion: base.version, toVersion: cand.version });
    }
  }
  for (const [toolId, base] of baseTools.entries()) {
    if (!candTools.has(toolId)) removedTools.push(base);
  }

  const baseCert = extractCertFingerprint(baseline.signingProfileRef);
  const candCert = extractCertFingerprint(candidate.signingProfileRef);
  const outputHashChanged = baseline.outputApkSha256 !== candidate.outputApkSha256;
  const reproducibleMatch =
    baseline.reproducibilityHashSha256 === candidate.reproducibilityHashSha256 &&
    !outputHashChanged;

  return {
    baselineBuildId: baseline.buildId,
    candidateBuildId: candidate.buildId,
    reproducibleMatch,
    sourceApkChanged: baseline.sourceApkSha256 !== candidate.sourceApkSha256,
    snapshotChanged: baseline.snapshotId !== candidate.snapshotId,
    outputHashChanged,
    byteDelta: candidate.outputByteSize - baseline.outputByteSize,
    targetApiChanged: baseline.targetApiLevel !== candidate.targetApiLevel,
    alignmentModeChanged: baseline.alignNative16Kb !== candidate.alignNative16Kb,
    signingCertChanged: baseCert !== candCert,
    addedRevisionIds,
    removedRevisionIds,
    toolchainChanges: {
      added: addedTools.sort((a, b) => a.toolId.localeCompare(b.toolId)),
      removed: removedTools.sort((a, b) => a.toolId.localeCompare(b.toolId)),
      versionChanged: versionChanged.sort((a, b) => a.toolId.localeCompare(b.toolId)),
    },
  };
}

export class BuildManifestStore {
  private readonly byBuildId = new Map<string, ReproducibleBuildManifest>();
  private readonly nowIso: () => string;

  constructor(options?: { nowIso?: () => string }) {
    this.nowIso = options?.nowIso ?? (() => new Date().toISOString());
  }

  async save(manifest: ReproducibleBuildManifest): Promise<ReproducibleBuildManifest> {
    const integrity = await verifyBuildManifestIntegrity(manifest);
    if (!integrity.ok) {
      throw new Error(`Refusing to persist invalid build manifest: ${integrity.errors.join('; ')}`);
    }
    const existing = this.byBuildId.get(manifest.buildId);
    if (existing) {
      if (existing.reproducibilityHashSha256 !== manifest.reproducibilityHashSha256) {
        throw new Error(
          `Build manifest "${manifest.buildId}" is immutable and already exists with a different hash.`,
        );
      }
      return existing;
    }
    const frozen = deepFreeze(cloneJson(manifest));
    this.byBuildId.set(frozen.buildId, frozen);
    return frozen;
  }

  getByBuildId(buildId: string): ReproducibleBuildManifest | null {
    return this.byBuildId.get(buildId) ?? null;
  }

  listByProject(projectId: string): ReproducibleBuildManifest[] {
    return Array.from(this.byBuildId.values())
      .filter((m) => m.projectId === projectId)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso) || b.buildId.localeCompare(a.buildId));
  }

  listAll(): ReproducibleBuildManifest[] {
    return Array.from(this.byBuildId.values()).sort(
      (a, b) => b.createdAtIso.localeCompare(a.createdAtIso) || b.buildId.localeCompare(a.buildId),
    );
  }

  traceByOutputSha256(outputApkSha256: string): ReproducibleBuildManifest[] {
    const target = outputApkSha256.trim().toLowerCase();
    return this.listAll().filter((m) => m.outputApkSha256?.toLowerCase() === target);
  }

  size(): number {
    return this.byBuildId.size;
  }

  exportState(): SerializedBuildManifestStore {
    return {
      schemaVersion: BUILD_MANIFEST_SCHEMA_VERSION,
      exportedAtIso: this.nowIso(),
      manifests: this.listAll().map((m) => cloneJson(m)),
    };
  }

  async importState(
    raw: unknown,
  ): Promise<{ ok: true; importedCount: number; rejectedCount: number } | { ok: false; error: string }> {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: 'Build manifest store payload must be a JSON object.' };
    }
    const payload = raw as Record<string, unknown>;
    if (payload.schemaVersion !== BUILD_MANIFEST_SCHEMA_VERSION) {
      return {
        ok: false,
        error: `Unsupported build manifest store schemaVersion: ${String(payload.schemaVersion)}`,
      };
    }
    if (!Array.isArray(payload.manifests)) {
      return { ok: false, error: 'Build manifest store payload manifests must be an array.' };
    }
    const forbidden = findForbiddenSecretKeys(payload);
    if (forbidden.length > 0) {
      return {
        ok: false,
        error: `Rejected manifest store payload containing forbidden key(s): ${forbidden.join(', ')}`,
      };
    }

    let importedCount = 0;
    let rejectedCount = 0;
    const valid: ReproducibleBuildManifest[] = [];
    for (const item of payload.manifests) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        rejectedCount += 1;
        continue;
      }
      const manifest = item as ReproducibleBuildManifest;
      const check = await verifyBuildManifestIntegrity(manifest);
      if (!check.ok) {
        rejectedCount += 1;
        continue;
      }
      valid.push(deepFreeze(cloneJson(manifest)));
    }

    this.byBuildId.clear();
    for (const manifest of valid) {
      this.byBuildId.set(manifest.buildId, manifest);
      importedCount += 1;
    }
    return { ok: true, importedCount, rejectedCount };
  }
}

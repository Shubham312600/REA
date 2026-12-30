import type {
  ExtractedArtifactCategory,
  ExtractedArtifactEntry,
  ExtractionReport,
  InspectorProject,
  ManifestComponentRecord,
} from '../core/models';
import type { ApkAlignmentVerificationReport } from '../features/apkBuild/zipAligner';

export interface DuplicateGroup {
  kind: 'EXACT_SHA256_DUPLICATE' | 'SAME_PACKAGE_DIFFERENT_HASH';
  key: string;
  label: string;
  projectIds: string[];
  projectNames: string[];
}

export interface ApkCompareInput {
  project: InspectorProject;
  extraction: ExtractionReport | null;
  signingSchemeLabel?: string | null;
  signingDigestSha256?: string | null;
}

export type ApkCompareIdentity =
  | 'EXACT_BYTE_DUPLICATE'
  | 'SAME_PACKAGE_VERSION_BUMP'
  | 'SAME_PACKAGE_MODIFIED'
  | 'DIFFERENT_PACKAGES';

export interface FileEntryDiff {
  path: string;
  category: ExtractedArtifactCategory;
  status: 'ADDED' | 'REMOVED' | 'MODIFIED';
  leftBytes: number | null;
  rightBytes: number | null;
  byteDelta: number;
  leftSha256: string | null;
  rightSha256: string | null;
}

export interface CategoryByteDiff {
  category: ExtractedArtifactCategory;
  leftCount: number;
  rightCount: number;
  countDelta: number;
  leftBytes: number;
  rightBytes: number;
  byteDelta: number;
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
}

export interface ComponentDiffEntry {
  key: string;
  kind: ManifestComponentRecord['kind'];
  name: string;
  status: 'ADDED' | 'REMOVED' | 'EXPORTED_CHANGED';
  leftExported: boolean | null;
  rightExported: boolean | null;
}

export interface ApkComparisonReport {
  generatedAtIso: string;
  identity: ApkCompareIdentity;
  left: {
    projectId: string;
    name: string;
    fileName: string;
    packageName: string | null;
    versionName: string | null;
    versionCode: number | null;
    minSdkVersion: number | null;
    targetSdkVersion: number | null;
    containerType: InspectorProject['containerType'];
    sha256Hex: string | null;
    byteSize: number;
    dexCount: number;
    splitCount: number;
    nativeAbis: string[];
    extracted: boolean;
  };
  right: {
    projectId: string;
    name: string;
    fileName: string;
    packageName: string | null;
    versionName: string | null;
    versionCode: number | null;
    minSdkVersion: number | null;
    targetSdkVersion: number | null;
    containerType: InspectorProject['containerType'];
    sha256Hex: string | null;
    byteSize: number;
    dexCount: number;
    splitCount: number;
    nativeAbis: string[];
    extracted: boolean;
  };
  byteLevel: {
    sha256Match: boolean | null;
    byteDelta: number;
    containerTypeMatch: boolean;
    changedFileCount: number;
    addedFileCount: number;
    removedFileCount: number;
    modifiedFileCount: number;
    unchangedFileCount: number;
  };
  semantic: {
    packageNameMatch: boolean | null;
    versionNameChanged: boolean;
    versionCodeDelta: number | null;
    minSdkDelta: number | null;
    targetSdkDelta: number | null;
    dexCountDelta: number;
    splitCountDelta: number;
    debuggableLeft: boolean | null;
    debuggableRight: boolean | null;
    allowBackupLeft: boolean | null;
    allowBackupRight: boolean | null;
    cleartextLeft: boolean | null;
    cleartextRight: boolean | null;
  };
  signing: {
    leftScheme: string | null;
    rightScheme: string | null;
    leftDigest: string | null;
    rightDigest: string | null;
    digestMatch: boolean | null;
    verificationStatus: 'UNVERIFIED';
    note: string;
  };
  splitsAndAbis: {
    addedAbis: string[];
    removedAbis: string[];
    commonAbis: string[];
    splitCountDelta: number;
  };
  permissions: {
    added: string[];
    removed: string[];
    unchangedCount: number;
  };
  components: {
    changes: ComponentDiffEntry[];
    addedCount: number;
    removedCount: number;
    exportedChangedCount: number;
    unchangedCount: number;
  };
  categories: CategoryByteDiff[];
  fileDiffs: FileEntryDiff[];
  fileDiffsTruncated: boolean;
  caveats: string[];
}

const ALL_CATEGORIES: ExtractedArtifactCategory[] = [
  'MANIFEST',
  'DEX',
  'RESOURCES',
  'LAYOUTS',
  'ASSETS',
  'NATIVE_LIBS',
  'SIGNING',
  'OTHER',
];

const DEFAULT_CAVEATS = [
  'Same package name does NOT mean two APKs are identical or from the same publisher.',
  'Different SHA-256 hashes do NOT indicate malware or tampering — updates, rebuilds, or re-signing normally change hashes.',
  'Exact byte-level differences are reported separately from semantic manifest/code/resource differences.',
  'Signing block digest comparisons are metadata-only (UNVERIFIED) and do not perform cryptographic certificate chain validation.',
];

/**
 * Finds exact SHA-256 duplicate groups and same-package-different-hash groups
 * across locally stored projects without conflating the two.
 */
export function findDuplicateGroups(projects: InspectorProject[]): DuplicateGroup[] {
  const groups: DuplicateGroup[] = [];
  const byHash = new Map<string, InspectorProject[]>();
  const byPackage = new Map<string, InspectorProject[]>();

  for (const p of projects) {
    const sha = p.fileMetadata.sha256Hex?.trim().toLowerCase();
    if (sha) {
      const list = byHash.get(sha) ?? [];
      list.push(p);
      byHash.set(sha, list);
    }
    const pkg = p.packageNameHint?.trim();
    if (pkg) {
      const list = byPackage.get(pkg) ?? [];
      list.push(p);
      byPackage.set(pkg, list);
    }
  }

  for (const [sha, list] of byHash.entries()) {
    if (list.length >= 2) {
      groups.push({
        kind: 'EXACT_SHA256_DUPLICATE',
        key: `sha:${sha}`,
        label: `Exact duplicate (${sha.slice(0, 12)}…)`,
        projectIds: list.map((p) => p.id),
        projectNames: list.map((p) => p.name),
      });
    }
  }

  for (const [pkg, list] of byPackage.entries()) {
    if (list.length < 2) continue;
    const distinctHashes = new Set(
      list.map((p) => p.fileMetadata.sha256Hex?.trim().toLowerCase() ?? `null:${p.id}`),
    );
    if (distinctHashes.size >= 2) {
      groups.push({
        kind: 'SAME_PACKAGE_DIFFERENT_HASH',
        key: `pkg:${pkg}`,
        label: `Same package, different bytes (${pkg})`,
        projectIds: list.map((p) => p.id),
        projectNames: list.map((p) => p.name),
      });
    }
  }

  return groups;
}

function summarizeSide(input: ApkCompareInput) {
  const m = input.extraction?.manifestOverview ?? null;
  return {
    projectId: input.project.id,
    name: input.project.name,
    fileName: input.project.fileMetadata.displayName,
    packageName: m?.packageName ?? input.project.packageNameHint ?? null,
    versionName: m?.versionName ?? input.project.versionName ?? null,
    versionCode: m?.versionCode ?? input.project.versionCode ?? null,
    minSdkVersion: m?.minSdkVersion ?? input.project.minSdkVersion ?? null,
    targetSdkVersion: m?.targetSdkVersion ?? input.project.targetSdkVersion ?? null,
    containerType: input.project.containerType,
    sha256Hex: input.project.fileMetadata.sha256Hex ?? null,
    byteSize: input.project.fileMetadata.byteSize,
    dexCount: input.project.dexCount,
    splitCount: input.project.splitCount,
    nativeAbis: [...input.project.nativeAbis].sort(),
    extracted: input.extraction !== null,
  };
}

/**
 * Compares two imported APK/APKS/XAPK projects across byte identity, manifest metadata,
 * signing digest metadata, splits/ABIs, permissions, components, and extracted entries.
 */
export function compareApkPackages(
  leftInput: ApkCompareInput,
  rightInput: ApkCompareInput,
  options?: { maxFileDiffs?: number },
): ApkComparisonReport {
  const maxFileDiffs = options?.maxFileDiffs ?? 400;
  const left = summarizeSide(leftInput);
  const right = summarizeSide(rightInput);

  const sha256Match =
    left.sha256Hex && right.sha256Hex
      ? left.sha256Hex.toLowerCase() === right.sha256Hex.toLowerCase()
      : null;

  const packageNameMatch =
    left.packageName && right.packageName ? left.packageName === right.packageName : null;

  let identity: ApkCompareIdentity;
  if (sha256Match === true) {
    identity = 'EXACT_BYTE_DUPLICATE';
  } else if (packageNameMatch === true) {
    if (
      left.versionCode !== null &&
      right.versionCode !== null &&
      left.versionCode !== right.versionCode
    ) {
      identity = 'SAME_PACKAGE_VERSION_BUMP';
    } else if (left.versionName !== right.versionName) {
      identity = 'SAME_PACKAGE_VERSION_BUMP';
    } else {
      identity = 'SAME_PACKAGE_MODIFIED';
    }
  } else {
    identity = 'DIFFERENT_PACKAGES';
  }

  // ABI diff
  const leftAbiSet = new Set(left.nativeAbis);
  const rightAbiSet = new Set(right.nativeAbis);
  const addedAbis = right.nativeAbis.filter((a) => !leftAbiSet.has(a));
  const removedAbis = left.nativeAbis.filter((a) => !rightAbiSet.has(a));
  const commonAbis = right.nativeAbis.filter((a) => leftAbiSet.has(a));

  // Permissions diff
  const leftPerms = new Set(leftInput.extraction?.manifestOverview?.permissions ?? []);
  const rightPerms = new Set(rightInput.extraction?.manifestOverview?.permissions ?? []);
  const permsAdded = Array.from(rightPerms).filter((p) => !leftPerms.has(p)).sort();
  const permsRemoved = Array.from(leftPerms).filter((p) => !rightPerms.has(p)).sort();
  const permsUnchanged = Array.from(rightPerms).filter((p) => leftPerms.has(p)).length;

  // Components diff
  const leftComps = new Map<string, ManifestComponentRecord>();
  const rightComps = new Map<string, ManifestComponentRecord>();
  for (const c of leftInput.extraction?.manifestOverview?.components ?? []) {
    leftComps.set(`${c.kind}:${c.name}`, c);
  }
  for (const c of rightInput.extraction?.manifestOverview?.components ?? []) {
    rightComps.set(`${c.kind}:${c.name}`, c);
  }
  const compChanges: ComponentDiffEntry[] = [];
  let compAdded = 0;
  let compRemoved = 0;
  let compExportedChanged = 0;
  let compUnchanged = 0;

  const allCompKeys = Array.from(new Set([...leftComps.keys(), ...rightComps.keys()])).sort();
  for (const key of allCompKeys) {
    const l = leftComps.get(key);
    const r = rightComps.get(key);
    if (!l && r) {
      compAdded++;
      compChanges.push({
        key,
        kind: r.kind,
        name: r.name,
        status: 'ADDED',
        leftExported: null,
        rightExported: r.exported,
      });
    } else if (l && !r) {
      compRemoved++;
      compChanges.push({
        key,
        kind: l.kind,
        name: l.name,
        status: 'REMOVED',
        leftExported: l.exported,
        rightExported: null,
      });
    } else if (l && r) {
      if (l.exported !== r.exported) {
        compExportedChanged++;
        compChanges.push({
          key,
          kind: r.kind,
          name: r.name,
          status: 'EXPORTED_CHANGED',
          leftExported: l.exported,
          rightExported: r.exported,
        });
      } else {
        compUnchanged++;
      }
    }
  }

  // Entry-level byte diffs across extracted artifacts
  const leftEntries = new Map<string, ExtractedArtifactEntry>();
  const rightEntries = new Map<string, ExtractedArtifactEntry>();
  for (const e of leftInput.extraction?.artifacts ?? []) {
    leftEntries.set(e.archivePath, e);
  }
  for (const e of rightInput.extraction?.artifacts ?? []) {
    rightEntries.set(e.archivePath, e);
  }

  const catMap = new Map<ExtractedArtifactCategory, CategoryByteDiff>();
  for (const cat of ALL_CATEGORIES) {
    catMap.set(cat, {
      category: cat,
      leftCount: 0,
      rightCount: 0,
      countDelta: 0,
      leftBytes: 0,
      rightBytes: 0,
      byteDelta: 0,
      addedCount: 0,
      removedCount: 0,
      modifiedCount: 0,
    });
  }

  const allDiffs: FileEntryDiff[] = [];
  let addedFileCount = 0;
  let removedFileCount = 0;
  let modifiedFileCount = 0;
  let unchangedFileCount = 0;

  const allPaths = Array.from(new Set([...leftEntries.keys(), ...rightEntries.keys()])).sort();
  for (const path of allPaths) {
    const l = leftEntries.get(path);
    const r = rightEntries.get(path);
    if (l) {
      const bucket = catMap.get(l.category)!;
      bucket.leftCount++;
      bucket.leftBytes += l.byteSize;
    }
    if (r) {
      const bucket = catMap.get(r.category)!;
      bucket.rightCount++;
      bucket.rightBytes += r.byteSize;
    }

    if (!l && r) {
      addedFileCount++;
      catMap.get(r.category)!.addedCount++;
      allDiffs.push({
        path,
        category: r.category,
        status: 'ADDED',
        leftBytes: null,
        rightBytes: r.byteSize,
        byteDelta: r.byteSize,
        leftSha256: null,
        rightSha256: r.sha256Hex,
      });
    } else if (l && !r) {
      removedFileCount++;
      catMap.get(l.category)!.removedCount++;
      allDiffs.push({
        path,
        category: l.category,
        status: 'REMOVED',
        leftBytes: l.byteSize,
        rightBytes: null,
        byteDelta: -l.byteSize,
        leftSha256: l.sha256Hex,
        rightSha256: null,
      });
    } else if (l && r) {
      const leftHash = (l.sha256Hex ?? '').toLowerCase();
      const rightHash = (r.sha256Hex ?? '').toLowerCase();
      if (leftHash !== rightHash || l.byteSize !== r.byteSize) {
        modifiedFileCount++;
        catMap.get(r.category)!.modifiedCount++;
        allDiffs.push({
          path,
          category: r.category,
          status: 'MODIFIED',
          leftBytes: l.byteSize,
          rightBytes: r.byteSize,
          byteDelta: r.byteSize - l.byteSize,
          leftSha256: l.sha256Hex ?? null,
          rightSha256: r.sha256Hex ?? null,
        });
      } else {
        unchangedFileCount++;
      }
    }
  }

  const categories = ALL_CATEGORIES.map((cat) => {
    const b = catMap.get(cat)!;
    return {
      ...b,
      countDelta: b.rightCount - b.leftCount,
      byteDelta: b.rightBytes - b.leftBytes,
    };
  });

  // Signing metadata comparison (always unverified)
  const leftDigest = leftInput.signingDigestSha256 ?? null;
  const rightDigest = rightInput.signingDigestSha256 ?? null;
  const digestMatch =
    leftDigest && rightDigest ? leftDigest.toLowerCase() === rightDigest.toLowerCase() : null;

  let signingNote: string;
  if (leftDigest && rightDigest) {
    signingNote = digestMatch
      ? 'APK Signature Block raw digests match (metadata-only; certificate chain not cryptographically verified).'
      : 'APK Signature Block raw digests differ (re-signed or different signature block; metadata-only UNVERIFIED).';
  } else {
    signingNote =
      'Signing block digest unavailable for one or both archives (metadata-only UNVERIFIED).';
  }

  const caveats = [...DEFAULT_CAVEATS];
  if (!left.extracted || !right.extracted) {
    caveats.push(
      'One or both projects have not been extracted yet — entry-level, permission, and component diffs require running Artifact Extraction on both projects.',
    );
  }

  const lm = leftInput.extraction?.manifestOverview ?? null;
  const rm = rightInput.extraction?.manifestOverview ?? null;

  return {
    generatedAtIso: new Date().toISOString(),
    identity,
    left,
    right,
    byteLevel: {
      sha256Match,
      byteDelta: right.byteSize - left.byteSize,
      containerTypeMatch: left.containerType === right.containerType,
      changedFileCount: allDiffs.length,
      addedFileCount,
      removedFileCount,
      modifiedFileCount,
      unchangedFileCount,
    },
    semantic: {
      packageNameMatch,
      versionNameChanged: left.versionName !== right.versionName,
      versionCodeDelta:
        left.versionCode !== null && right.versionCode !== null
          ? right.versionCode - left.versionCode
          : null,
      minSdkDelta:
        left.minSdkVersion !== null && right.minSdkVersion !== null
          ? right.minSdkVersion - left.minSdkVersion
          : null,
      targetSdkDelta:
        left.targetSdkVersion !== null && right.targetSdkVersion !== null
          ? right.targetSdkVersion - left.targetSdkVersion
          : null,
      dexCountDelta: right.dexCount - left.dexCount,
      splitCountDelta: right.splitCount - left.splitCount,
      debuggableLeft: lm ? lm.debuggable : null,
      debuggableRight: rm ? rm.debuggable : null,
      allowBackupLeft: lm?.allowBackup ?? null,
      allowBackupRight: rm?.allowBackup ?? null,
      cleartextLeft: lm?.usesCleartextTraffic ?? null,
      cleartextRight: rm?.usesCleartextTraffic ?? null,
    },
    signing: {
      leftScheme: leftInput.signingSchemeLabel ?? null,
      rightScheme: rightInput.signingSchemeLabel ?? null,
      leftDigest,
      rightDigest,
      digestMatch,
      verificationStatus: 'UNVERIFIED',
      note: signingNote,
    },
    splitsAndAbis: {
      addedAbis,
      removedAbis,
      commonAbis,
      splitCountDelta: right.splitCount - left.splitCount,
    },
    permissions: {
      added: permsAdded,
      removed: permsRemoved,
      unchangedCount: permsUnchanged,
    },
    components: {
      changes: compChanges,
      addedCount: compAdded,
      removedCount: compRemoved,
      exportedChangedCount: compExportedChanged,
      unchangedCount: compUnchanged,
    },
    categories,
    fileDiffs: allDiffs.slice(0, maxFileDiffs),
    fileDiffsTruncated: allDiffs.length > maxFileDiffs,
    caveats,
  };
}

export function exportComparisonReportJson(report: ApkComparisonReport): string {
  return JSON.stringify(report, null, 2);
}

export function exportComparisonReportMarkdown(report: ApkComparisonReport): string {
  const lines: string[] = [
    '# APK Comparison Report',
    '',
    `- **Generated:** ${report.generatedAtIso}`,
    `- **Classification:** \`${report.identity}\``,
    `- **Baseline (A):** ${report.left.name} (\`${report.left.fileName}\`)`,
    `- **Candidate (B):** ${report.right.name} (\`${report.right.fileName}\`)`,
    '',
    '## Byte-Level Summary',
    `- **SHA-256 match:** ${report.byteLevel.sha256Match === null ? 'Unknown' : report.byteLevel.sha256Match ? 'Yes (exact duplicate)' : 'No'}`,
    `- **Byte size (A / B / Δ):** ${report.left.byteSize} / ${report.right.byteSize} / ${report.byteLevel.byteDelta >= 0 ? '+' : ''}${report.byteLevel.byteDelta} bytes`,
    `- **Archive entries changed:** ${report.byteLevel.changedFileCount} (+${report.byteLevel.addedFileCount} added, -${report.byteLevel.removedFileCount} removed, ~${report.byteLevel.modifiedFileCount} modified, ${report.byteLevel.unchangedFileCount} unchanged)`,
    '',
    '## Semantic Summary',
    `- **Package name (A / B):** \`${report.left.packageName ?? 'unknown'}\` / \`${report.right.packageName ?? 'unknown'}\``,
    `- **Version (A / B):** ${report.left.versionName ?? '?'} (${report.left.versionCode ?? '?'}) → ${report.right.versionName ?? '?'} (${report.right.versionCode ?? '?'})`,
    `- **Target SDK (A / B):** ${report.left.targetSdkVersion ?? '?'} → ${report.right.targetSdkVersion ?? '?'}`,
    `- **DEX count (A / B):** ${report.left.dexCount} → ${report.right.dexCount}`,
    `- **Split count (A / B):** ${report.left.splitCount} → ${report.right.splitCount}`,
    `- **Signing metadata status:** ${report.signing.verificationStatus} — ${report.signing.note}`,
    '',
    '## Permissions Delta',
    `- **Added (${report.permissions.added.length}):** ${report.permissions.added.length ? report.permissions.added.map((p) => `\`${p}\``).join(', ') : 'None'}`,
    `- **Removed (${report.permissions.removed.length}):** ${report.permissions.removed.length ? report.permissions.removed.map((p) => `\`${p}\``).join(', ') : 'None'}`,
    '',
    '## Category Breakdown',
    '| Category | A Count | B Count | Byte Δ | +Added | -Removed | ~Modified |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...report.categories.map(
      (c) =>
        `| ${c.category} | ${c.leftCount} | ${c.rightCount} | ${c.byteDelta >= 0 ? '+' : ''}${c.byteDelta} | ${c.addedCount} | ${c.removedCount} | ${c.modifiedCount} |`,
    ),
    '',
    '## Important Caveats',
    ...report.caveats.map((c) => `- ${c}`),
  ];

  if (report.fileDiffs.length > 0) {
    lines.push('', `## Changed Files (${report.fileDiffs.length}${report.fileDiffsTruncated ? ', truncated' : ''})`);
    for (const f of report.fileDiffs.slice(0, 100)) {
      lines.push(`- \`[${f.status}]\` \`${f.path}\` (${f.category}, Δ ${f.byteDelta >= 0 ? '+' : ''}${f.byteDelta} B)`);
    }
  }

  return lines.join('\n');
}

export interface SplitArtifactSummary {
  fileName: string;
  sha256Hex: string;
  byteSize: number;
  packageName?: string | null;
}

export interface DifferentialBuildCompareInput {
  baseline: ApkCompareInput;
  candidate: ApkCompareInput;
  baselineAlignment?: ApkAlignmentVerificationReport | null;
  candidateAlignment?: ApkAlignmentVerificationReport | null;
  baselineSignerCertSha256?: string | null;
  candidateSignerCertSha256?: string | null;
  baselineSplits?: ReadonlyArray<SplitArtifactSummary>;
  candidateSplits?: ReadonlyArray<SplitArtifactSummary>;
  buildManifestId?: string | null;
  outputApkSha256?: string | null;
  maxFileDiffs?: number;
}

export interface BuildComparisonAlignmentSummary {
  leftOk: boolean | null;
  rightOk: boolean | null;
  leftMisalignedCount: number;
  rightMisalignedCount: number;
  regressedPaths: string[];
  resolvedPaths: string[];
  alignNative16Kb: boolean | null;
}

export interface SplitSetDiffSummary {
  addedSplits: string[];
  removedSplits: string[];
  modifiedSplits: Array<{
    fileName: string;
    leftSha256: string;
    rightSha256: string;
    byteDelta: number;
  }>;
  unchangedSplits: string[];
  packageConsistent: boolean;
}

export interface DifferentialBuildComparisonReport {
  baseComparison: ApkComparisonReport;
  buildManifestId: string | null;
  outputApkSha256: string | null;
  signerCertChanged: boolean | null;
  alignment: BuildComparisonAlignmentSummary;
  dexChanges: { added: string[]; removed: string[]; modified: string[] };
  nativeLibChanges: { added: string[]; removed: string[]; modified: string[] };
  manifestOrResourceChanged: boolean;
  splitSetDiff: SplitSetDiffSummary;
  sizeDeltaSummary: {
    totalByteDelta: number;
    dexByteDelta: number;
    nativeLibByteDelta: number;
    resourcesByteDelta: number;
    assetsByteDelta: number;
  };
  rebuiltRiskFlags: string[];
  safeToInstallPromptRequired: boolean;
}

function diffSplitSets(
  baselineSplits: ReadonlyArray<SplitArtifactSummary>,
  candidateSplits: ReadonlyArray<SplitArtifactSummary>,
  expectedPackageName: string | null,
): SplitSetDiffSummary {
  const left = new Map(baselineSplits.map((s) => [s.fileName, s]));
  const right = new Map(candidateSplits.map((s) => [s.fileName, s]));
  const addedSplits: string[] = [];
  const removedSplits: string[] = [];
  const modifiedSplits: SplitSetDiffSummary['modifiedSplits'] = [];
  const unchangedSplits: string[] = [];

  for (const [fileName, r] of right.entries()) {
    const l = left.get(fileName);
    if (!l) {
      addedSplits.push(fileName);
    } else if (l.sha256Hex.toLowerCase() !== r.sha256Hex.toLowerCase() || l.byteSize !== r.byteSize) {
      modifiedSplits.push({
        fileName,
        leftSha256: l.sha256Hex.toLowerCase(),
        rightSha256: r.sha256Hex.toLowerCase(),
        byteDelta: r.byteSize - l.byteSize,
      });
    } else {
      unchangedSplits.push(fileName);
    }
  }
  for (const fileName of left.keys()) {
    if (!right.has(fileName)) {
      removedSplits.push(fileName);
    }
  }

  const candidatePackages = new Set(
    candidateSplits
      .map((s) => s.packageName?.trim())
      .filter((p): p is string => Boolean(p && p.length > 0)),
  );
  if (expectedPackageName && expectedPackageName.trim().length > 0) {
    candidatePackages.add(expectedPackageName.trim());
  }

  return {
    addedSplits: addedSplits.sort(),
    removedSplits: removedSplits.sort(),
    modifiedSplits: modifiedSplits.sort((a, b) => a.fileName.localeCompare(b.fileName)),
    unchangedSplits: unchangedSplits.sort(),
    packageConsistent: candidatePackages.size <= 1,
  };
}

function getCategoryByteDelta(report: ApkComparisonReport, category: ExtractedArtifactCategory): number {
  return report.categories.find((c) => c.category === category)?.byteDelta ?? 0;
}

/**
 * Compares an original baseline APK against a candidate rebuilt APK (and optional
 * split set), layering alignment regression checks, certificate fingerprint delta,
 * category byte deltas, and install-safety risk flags atop `compareApkPackages`.
 */
export function compareOriginalVsRebuiltApk(
  input: DifferentialBuildCompareInput,
): DifferentialBuildComparisonReport {
  const baseComparison = compareApkPackages(input.baseline, input.candidate, {
    maxFileDiffs: input.maxFileDiffs,
  });

  const leftCert = input.baselineSignerCertSha256?.trim().toLowerCase() ?? null;
  const rightCert = input.candidateSignerCertSha256?.trim().toLowerCase() ?? null;
  const signerCertChanged =
    leftCert && rightCert ? leftCert !== rightCert : null;

  const leftMisaligned = new Set(
    (input.baselineAlignment?.misalignedEntries ?? []).map((e) => e.path),
  );
  const rightMisaligned = new Set(
    (input.candidateAlignment?.misalignedEntries ?? []).map((e) => e.path),
  );
  const regressedPaths = [...rightMisaligned].filter((p) => !leftMisaligned.has(p)).sort();
  const resolvedPaths = [...leftMisaligned].filter((p) => !rightMisaligned.has(p)).sort();

  const alignment: BuildComparisonAlignmentSummary = {
    leftOk: input.baselineAlignment ? input.baselineAlignment.ok : null,
    rightOk: input.candidateAlignment ? input.candidateAlignment.ok : null,
    leftMisalignedCount: leftMisaligned.size,
    rightMisalignedCount: rightMisaligned.size,
    regressedPaths,
    resolvedPaths,
    alignNative16Kb:
      input.candidateAlignment?.alignNative16Kb ??
      input.baselineAlignment?.alignNative16Kb ??
      null,
  };

  const dexChanges = { added: [] as string[], removed: [] as string[], modified: [] as string[] };
  const nativeLibChanges = { added: [] as string[], removed: [] as string[], modified: [] as string[] };
  let manifestOrResourceChanged = false;

  for (const diff of baseComparison.fileDiffs) {
    if (diff.category === 'DEX') {
      if (diff.status === 'ADDED') dexChanges.added.push(diff.path);
      else if (diff.status === 'REMOVED') dexChanges.removed.push(diff.path);
      else dexChanges.modified.push(diff.path);
    } else if (diff.category === 'NATIVE_LIBS') {
      if (diff.status === 'ADDED') nativeLibChanges.added.push(diff.path);
      else if (diff.status === 'REMOVED') nativeLibChanges.removed.push(diff.path);
      else nativeLibChanges.modified.push(diff.path);
    } else if (
      diff.category === 'MANIFEST' ||
      diff.category === 'RESOURCES' ||
      diff.category === 'LAYOUTS'
    ) {
      manifestOrResourceChanged = true;
    }
  }

  const splitSetDiff = diffSplitSets(
    input.baselineSplits ?? [],
    input.candidateSplits ?? [],
    baseComparison.right.packageName,
  );

  const sizeDeltaSummary = {
    totalByteDelta: baseComparison.byteLevel.byteDelta,
    dexByteDelta: getCategoryByteDelta(baseComparison, 'DEX'),
    nativeLibByteDelta: getCategoryByteDelta(baseComparison, 'NATIVE_LIBS'),
    resourcesByteDelta:
      getCategoryByteDelta(baseComparison, 'RESOURCES') +
      getCategoryByteDelta(baseComparison, 'LAYOUTS'),
    assetsByteDelta: getCategoryByteDelta(baseComparison, 'ASSETS'),
  };

  const rebuiltRiskFlags: string[] = [];
  if (signerCertChanged === true) {
    rebuiltRiskFlags.push('SIGNER_CERT_CHANGED');
  }
  if (alignment.rightOk === false || regressedPaths.length > 0) {
    rebuiltRiskFlags.push('ALIGNMENT_REGRESSED');
  }
  if (baseComparison.permissions.added.length > 0) {
    rebuiltRiskFlags.push('PERMISSIONS_ADDED');
  }
  if (
    baseComparison.semantic.debuggableLeft !== true &&
    baseComparison.semantic.debuggableRight === true
  ) {
    rebuiltRiskFlags.push('DEBUGGABLE_ENABLED');
  }
  if (
    nativeLibChanges.added.length > 0 ||
    nativeLibChanges.removed.length > 0 ||
    nativeLibChanges.modified.length > 0
  ) {
    rebuiltRiskFlags.push('NATIVE_LIB_CHANGED');
  }
  if (!splitSetDiff.packageConsistent) {
    rebuiltRiskFlags.push('SPLIT_PACKAGE_MISMATCH');
  }
  if (
    baseComparison.components.changes.some(
      (c) => (c.status === 'ADDED' || c.status === 'EXPORTED_CHANGED') && c.rightExported === true,
    )
  ) {
    rebuiltRiskFlags.push('EXPORTED_COMPONENT_ADDED');
  }

  const safeToInstallPromptRequired =
    rebuiltRiskFlags.includes('SIGNER_CERT_CHANGED') ||
    rebuiltRiskFlags.includes('ALIGNMENT_REGRESSED') ||
    rebuiltRiskFlags.includes('SPLIT_PACKAGE_MISMATCH') ||
    rebuiltRiskFlags.includes('PERMISSIONS_ADDED') ||
    rebuiltRiskFlags.includes('DEBUGGABLE_ENABLED');

  return {
    baseComparison,
    buildManifestId: input.buildManifestId ?? null,
    outputApkSha256: input.outputApkSha256 ?? baseComparison.right.sha256Hex ?? null,
    signerCertChanged,
    alignment,
    dexChanges,
    nativeLibChanges,
    manifestOrResourceChanged,
    splitSetDiff,
    sizeDeltaSummary,
    rebuiltRiskFlags,
    safeToInstallPromptRequired,
  };
}

export function exportDifferentialBuildReportMarkdown(
  report: DifferentialBuildComparisonReport,
): string {
  const lines = [
    exportComparisonReportMarkdown(report.baseComparison),
    '',
    '## Rebuilt APK Differential Summary',
    `- **Build manifest ID:** ${report.buildManifestId ?? 'N/A'}`,
    `- **Output APK SHA-256:** \`${report.outputApkSha256 ?? 'unknown'}\``,
    `- **Signer cert changed:** ${report.signerCertChanged === null ? 'Unknown' : report.signerCertChanged ? 'Yes (requires reinstall confirmation)' : 'No'}`,
    `- **Alignment status (A → B):** ${report.alignment.leftOk === null ? '?' : report.alignment.leftOk ? 'OK' : 'FAIL'} → ${report.alignment.rightOk === null ? '?' : report.alignment.rightOk ? 'OK' : 'FAIL'} (${report.alignment.regressedPaths.length} regressed, ${report.alignment.resolvedPaths.length} resolved)`,
    `- **DEX changes:** +${report.dexChanges.added.length} / -${report.dexChanges.removed.length} / ~${report.dexChanges.modified.length}`,
    `- **Native lib changes:** +${report.nativeLibChanges.added.length} / -${report.nativeLibChanges.removed.length} / ~${report.nativeLibChanges.modified.length}`,
    `- **Split set consistent:** ${report.splitSetDiff.packageConsistent ? 'Yes' : 'NO (package mismatch)'}`,
    `- **Risk flags:** ${report.rebuiltRiskFlags.length > 0 ? report.rebuiltRiskFlags.map((f) => `\`${f}\``).join(', ') : 'None'}`,
  ];
  return lines.join('\n');
}


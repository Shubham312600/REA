import { unzipSync } from 'fflate';
import type {
  ApkContainerType,
  ApkImportResult,
  ApkValidationSummary,
  AppError,
  ExtractedArtifactCategory,
  ExtractedArtifactEntry,
  ExtractionReport,
  ExtractionWarning,
  ImportWarning,
  InspectorProject,
  ProjectArtifactType,
  SecurityLimits,
  SplitArtifactSummary,
} from '../core/models';
import {
  createSecurityLimitsFromPreset,
  makeAppError,
  sha256Hex,
  validateApkSize,
  validateCompressionRatio,
  validateSafeArchivePath,
  validateSingleEntrySize,
} from '../core/security';
import { parseStructuredManifest, readApkSigningInfo } from './binaryXmlDecoder';
import {
  computeCrc32,
  inspectZipStructure,
  validateSplitConsistency,
  type SplitConsistencyInput,
} from './archiveIntegrityEngine';
import { localStore } from '../core/storage';
import { extractApkInventory } from '../features/apkBuild/apkInventory';

export type ImportStage =
  | 'PREPARING'
  | 'HASHING'
  | 'SCANNING_ARCHIVE'
  | 'PARSING_MANIFEST'
  | 'STORING_WORKSPACE'
  | 'COMPLETE';

export interface ImportProgress {
  stage: ImportStage;
  label: string;
  detail: string;
  progressPercent: number;
  fileName: string;
  bytesProcessed: number;
  totalBytes: number;
}

export const IMPORT_STAGE_LABELS: Record<ImportStage, string> = {
  PREPARING: 'Preparing read-only intake',
  HASHING: 'Computing SHA-256 digest',
  SCANNING_ARCHIVE: 'Validating ZIP structure & safety limits',
  PARSING_MANIFEST: 'Decoding AndroidManifest & signing block',
  STORING_WORKSPACE: 'Saving isolated private copy',
  COMPLETE: 'Import complete',
};

function detectContainerType(fileName: string): ApkContainerType {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.apks')) return 'APKS';
  if (lower.endsWith('.xapk')) return 'XAPK';
  if (lower.endsWith('.apk')) return 'APK';
  return 'UNKNOWN';
}

export function classifyArchiveEntry(path: string): ExtractedArtifactCategory {
  const lower = path.toLowerCase();
  if (lower === 'androidmanifest.xml') return 'MANIFEST';
  if (lower.endsWith('.dex')) return 'DEX';
  if (lower === 'resources.arsc' || (lower.startsWith('res/') && !lower.startsWith('res/layout'))) return 'RESOURCES';
  if (lower.startsWith('res/layout') && lower.endsWith('.xml')) return 'LAYOUTS';
  if (lower.startsWith('assets/')) return 'ASSETS';
  if (lower.startsWith('lib/') && lower.endsWith('.so')) return 'NATIVE_LIBS';
  if (lower.startsWith('meta-inf/')) return 'SIGNING';
  return 'OTHER';
}

function extractionPriorityTier(path: string): number {
  const lower = path.toLowerCase();
  if (lower === 'androidmanifest.xml') return 0;
  if (lower === 'resources.arsc') return 1;
  if (lower.endsWith('.dex')) return 2;
  if (lower.startsWith('res/layout') && lower.endsWith('.xml')) return 3;
  if (lower.startsWith('res/') && lower.endsWith('.xml')) return 4;
  if (lower.startsWith('assets/') && isProbablyTextEntry(lower)) return 5;
  return 6;
}

/**
 * Orders archive entry paths deterministically so critical metadata entries
 * (AndroidManifest.xml, resources.arsc, DEX, layout XML, other res XML,
 * and text assets) are always processed before generic binary assets/drawables,
 * preserving relative archive order within each priority tier.
 */
export function prioritizeExtractionPaths(paths: string[]): string[] {
  return paths
    .map((path, index) => ({ path, index, tier: extractionPriorityTier(path) }))
    .sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : a.index - b.index))
    .map((item) => item.path);
}

export function isProbablyTextEntry(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower.endsWith('.xml') ||
    lower.endsWith('.json') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.properties') ||
    lower.endsWith('.mf') ||
    lower.endsWith('.sf') ||
    lower.endsWith('.js') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.html') ||
    lower.endsWith('.htm') ||
    lower.endsWith('.css') ||
    lower.endsWith('.md') ||
    lower.endsWith('.csv') ||
    lower.endsWith('.tsv') ||
    lower.endsWith('.svg') ||
    lower.endsWith('.yaml') ||
    lower.endsWith('.yml') ||
    lower.endsWith('.conf') ||
    lower.endsWith('.pro') ||
    lower.endsWith('.cfg') ||
    lower.endsWith('.ini') ||
    lower.endsWith('.version')
  );
}

function extractNativeAbisFromPaths(paths: string[]): string[] {
  const abis = new Set<string>();
  for (const p of paths) {
    const match = /^lib\/([^/]+)\/[^/]+\.so$/i.exec(p);
    if (match && match[1]) {
      abis.add(match[1]);
    }
  }
  return Array.from(abis).sort();
}

/**
 * Verifies ZIP container signature magic bytes (PK\x03\x04, PK\x05\x06, or PK\x07\x08)
 * so extension/MIME mismatches are caught before unpacking.
 */
export function hasZipMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  const sig = (bytes[2] << 8) | bytes[3];
  return sig === 0x0304 || sig === 0x0506 || sig === 0x0708;
}

export interface ArchiveAuditResult {
  ok: true;
  totalUncompressedBytes: number;
  warnings: ImportWarning[];
}

/**
 * Validates archive entries for count, path traversal, absolute/NUL paths,
 * duplicate normalized paths, case-collision warnings, per-entry size,
 * total extracted size, and expansion ratio.
 */
export function auditArchiveEntries(
  entries: Record<string, Uint8Array>,
  compressedByteLength: number,
  limits: SecurityLimits,
  contextLabel = 'archive',
): ArchiveAuditResult | { ok: false; error: AppError } {
  const rawPaths = Object.keys(entries);
  if (rawPaths.length === 0) {
    return {
      ok: false,
      error: makeAppError('CORRUPT_ARCHIVE', `The ${contextLabel} contains zero entries.`),
    };
  }
  if (rawPaths.length > limits.maxExtractedEntries) {
    return {
      ok: false,
      error: makeAppError(
        'RESOURCE_LIMIT_EXCEEDED',
        `The ${contextLabel} exceeds the configured maximum of ${limits.maxExtractedEntries} entries.`,
        `context=${contextLabel}, entryCount=${rawPaths.length}`,
      ),
    };
  }

  let totalUncompressedBytes = 0;
  const seenNormalized = new Set<string>();
  const seenLower = new Map<string, string>();
  const warnings: ImportWarning[] = [];

  for (const p of rawPaths) {
    const pathCheck = validateSafeArchivePath(p, limits);
    if (!pathCheck.ok) return { ok: false, error: pathCheck.error };

    const norm = pathCheck.normalizedPath;
    if (seenNormalized.has(norm)) {
      return {
        ok: false,
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          `Duplicate normalized entry path detected in ${contextLabel}: ${norm}`,
          `context=${contextLabel}, duplicate=${norm}`,
        ),
      };
    }
    seenNormalized.add(norm);

    const lower = norm.toLowerCase();
    const prevCase = seenLower.get(lower);
    if (prevCase && prevCase !== norm) {
      warnings.push({
        code: 'CASE_COLLISION_PATH',
        title: 'Case-colliding archive entry path',
        detail: `${contextLabel} contains both "${prevCase}" and "${norm}", which collide on case-insensitive filesystems.`,
      });
    } else {
      seenLower.set(lower, norm);
    }

    const data = entries[p];
    const entryErr = validateSingleEntrySize(data.byteLength, limits);
    if (entryErr) return { ok: false, error: entryErr };
    totalUncompressedBytes += data.byteLength;
  }

  if (totalUncompressedBytes > limits.maxTotalExtractedBytes) {
    return {
      ok: false,
      error: makeAppError(
        'RESOURCE_LIMIT_EXCEEDED',
        `Extracted ${contextLabel} size exceeds configured safety cap.`,
        `context=${contextLabel}, total=${totalUncompressedBytes}`,
      ),
    };
  }

  const ratioErr = validateCompressionRatio(compressedByteLength, totalUncompressedBytes, limits);
  if (ratioErr) return { ok: false, error: ratioErr };

  return { ok: true, totalUncompressedBytes, warnings };
}

export async function runApkImport(
  file: File,
  limits: SecurityLimits,
  onProgress: (progress: ImportProgress) => void,
  signal?: AbortSignal,
): Promise<{ ok: true; result: ApkImportResult } | { ok: false; error: AppError; cancelled?: boolean }> {
  const checkAbort = () => {
    if (signal?.aborted) {
      throw new DOMException('Import cancelled', 'AbortError');
    }
  };

  try {
    onProgress({
      stage: 'PREPARING',
      label: IMPORT_STAGE_LABELS.PREPARING,
      detail: 'Validating file size and read-only source reference.',
      progressPercent: 10,
      fileName: file.name,
      bytesProcessed: 0,
      totalBytes: file.size,
    });

    const sizeErr = validateApkSize(file.size, limits);
    if (sizeErr) return { ok: false, error: sizeErr };

    const containerType = detectContainerType(file.name);
    if (containerType === 'UNKNOWN') {
      return {
        ok: false,
        error: makeAppError(
          'UNSUPPORTED_FORMAT',
          'Unsupported package extension. Select a .apk, .apks, or .xapk file.',
          `fileName=${file.name}`,
        ),
      };
    }

    const buffer = await file.arrayBuffer();
    checkAbort();
    const bytes = new Uint8Array(buffer);

    if (!hasZipMagicBytes(bytes)) {
      return {
        ok: false,
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          'File extension suggests a package archive, but ZIP magic bytes (PK) are missing.',
          `fileName=${file.name}, mimeType=${file.type || 'unknown'}`,
        ),
      };
    }

    onProgress({
      stage: 'HASHING',
      label: IMPORT_STAGE_LABELS.HASHING,
      detail: 'Streaming SHA-256 verification via Web Crypto API.',
      progressPercent: 30,
      fileName: file.name,
      bytesProcessed: Math.floor(bytes.byteLength * 0.5),
      totalBytes: bytes.byteLength,
    });

    const fileSha256 = await sha256Hex(bytes);
    checkAbort();

    onProgress({
      stage: 'SCANNING_ARCHIVE',
      label: IMPORT_STAGE_LABELS.SCANNING_ARCHIVE,
      detail: 'Inspecting archive entries for path traversal, duplicates, and zip-bomb ratios.',
      progressPercent: 52,
      fileName: file.name,
      bytesProcessed: bytes.byteLength,
      totalBytes: bytes.byteLength,
    });

    const structurePreflight = inspectZipStructure(bytes, limits, 'archive');
    if (!structurePreflight.ok) {
      return { ok: false, error: structurePreflight.error };
    }

    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(bytes);
    } catch (e) {
      return {
        ok: false,
        error: makeAppError(
          'CORRUPT_ARCHIVE',
          'The selected file is not a valid ZIP-based Android package.',
          e instanceof Error ? e.message : String(e),
        ),
      };
    }

    checkAbort();

    // Verify IEEE 802.3 CRC-32 against central-directory metadata for every entry
    const metaByName = new Map(structurePreflight.entries.map((m) => [m.fileName, m]));
    for (const [entryName, entryData] of Object.entries(entries)) {
      const meta = metaByName.get(entryName);
      if (meta && meta.crc32 !== 0) {
        const actualCrc = computeCrc32(entryData);
        if (actualCrc !== meta.crc32) {
          return {
            ok: false,
            error: makeAppError(
              'CORRUPT_ARCHIVE',
              `CRC-32 integrity mismatch for archive entry "${meta.normalizedPath}".`,
              `entry=${meta.normalizedPath}, expected=${meta.crc32.toString(16)}, actual=${actualCrc.toString(16)}`,
            ),
          };
        }
      }
    }

    const outerAudit = auditArchiveEntries(entries, bytes.byteLength, limits, 'archive');
    if (!outerAudit.ok) return { ok: false, error: outerAudit.error };

    const rawPaths = Object.keys(entries);
    const totalUncompressedBytes = outerAudit.totalUncompressedBytes;
    const warnings: ImportWarning[] = [...structurePreflight.warnings, ...outerAudit.warnings];

    onProgress({
      stage: 'PARSING_MANIFEST',
      label: IMPORT_STAGE_LABELS.PARSING_MANIFEST,
      detail: 'Extracting binary AndroidManifest.xml and APK signing certificate digest.',
      progressPercent: 74,
      fileName: file.name,
      bytesProcessed: bytes.byteLength,
      totalBytes: bytes.byteLength,
    });

    const splits: SplitArtifactSummary[] = [];
    let manifestBytes: Uint8Array | null = null;
    let signingBytes: Uint8Array = bytes;
    let dexCount = 0;
    let nativeAbis: string[] = [];

    if (containerType === 'APK') {
      manifestBytes = entries['AndroidManifest.xml'] ?? null;
      dexCount = rawPaths.filter((p) => /^classes\d*\.dex$/i.test(p)).length;
      nativeAbis = extractNativeAbisFromPaths(rawPaths);
    } else {
      // Split bundle (.apks / .xapk) — enforce full entry safety audit inside each nested APK (max depth 1)
      const nestedApks = rawPaths.filter((p) => p.toLowerCase().endsWith('.apk'));
      if (nestedApks.length === 0) {
        return {
          ok: false,
          error: makeAppError(
            'CORRUPT_ARCHIVE',
            `The ${containerType} container does not include any nested .apk files.`,
          ),
        };
      }
      const abiSet = new Set<string>();
      const splitConsistencyInputs: SplitConsistencyInput[] = [];

      // Validate XAPK manifest.json paths as untrusted metadata (never extract/write directly)
      if (containerType === 'XAPK' && entries['manifest.json']) {
        try {
          const parsedXapk = JSON.parse(new TextDecoder('utf-8').decode(entries['manifest.json'])) as {
            split_apks?: { file?: unknown }[];
            expansions?: { file?: unknown; install_path?: unknown }[];
          };
          const refs: unknown[] = [
            ...(parsedXapk.split_apks?.map((s) => s?.file) ?? []),
            ...(parsedXapk.expansions?.map((e) => e?.file) ?? []),
            ...(parsedXapk.expansions?.map((e) => e?.install_path) ?? []),
          ];
          for (const ref of refs) {
            if (typeof ref === 'string') {
              const check = validateSafeArchivePath(ref, limits);
              if (!check.ok) {
                warnings.push({
                  code: 'UNSAFE_XAPK_MANIFEST_PATH',
                  title: 'Unsafe path in XAPK manifest.json ignored',
                  detail: `Untrusted manifest path rejected by safety validator (${check.error.userMessage}).`,
                });
              }
            }
          }
        } catch {
          warnings.push({
            code: 'XAPK_MANIFEST_PARSE_ERROR',
            title: 'Unreadable XAPK manifest.json',
            detail: 'XAPK metadata JSON could not be parsed; continuing with safe archive entries only.',
          });
        }
      }

      for (const apkPath of nestedApks) {
        const apkBytes = entries[apkPath];
        if (!hasZipMagicBytes(apkBytes)) {
          warnings.push({
            code: 'SPLIT_READ_ERROR',
            title: `Invalid split header: ${apkPath}`,
            detail: 'Nested .apk entry lacks ZIP magic bytes (PK).',
          });
          continue;
        }
        const splitPreflight = inspectZipStructure(apkBytes, limits, `split:${apkPath}`);
        if (!splitPreflight.ok) {
          warnings.push({
            code: 'SPLIT_SAFETY_REJECTED',
            title: `Unsafe split rejected: ${apkPath}`,
            detail: splitPreflight.error.userMessage,
          });
          continue;
        }
        warnings.push(...splitPreflight.warnings);

        const splitSha = await sha256Hex(apkBytes);
        const splitSigInfo = await readApkSigningInfo(apkBytes);
        let splitDex = 0;
        let splitAbis: string[] = [];
        let splitPkg: string | null = null;
        let splitVersionCode: number | null = null;
        let markedAsBase = apkPath.toLowerCase().includes('base');

        try {
          const innerEntries = unzipSync(apkBytes);
          const innerAudit = auditArchiveEntries(innerEntries, apkBytes.byteLength, limits, `split:${apkPath}`);
          if (!innerAudit.ok) {
            warnings.push({
              code: 'SPLIT_SAFETY_REJECTED',
              title: `Unsafe split rejected: ${apkPath}`,
              detail: innerAudit.error.userMessage,
            });
            continue;
          }
          warnings.push(...innerAudit.warnings);

          const innerPaths = Object.keys(innerEntries);
          if (innerPaths.some((ip) => ip.toLowerCase().endsWith('.apk'))) {
            warnings.push({
              code: 'NESTED_ARCHIVE_DEPTH_EXCEEDED',
              title: `Deeply nested APK skipped in ${apkPath}`,
              detail: 'Nested APK recursion beyond depth 1 is not permitted.',
            });
          }

          splitDex = innerPaths.filter((p) => /^classes\d*\.dex$/i.test(p)).length;
          splitAbis = extractNativeAbisFromPaths(innerPaths);
          splitAbis.forEach((a) => abiSet.add(a));

          const splitManifest = innerEntries['AndroidManifest.xml'];
          if (splitManifest) {
            const parsedSplit = parseStructuredManifest(splitManifest);
            splitPkg = parsedSplit.packageName;
            splitVersionCode = parsedSplit.versionCode;
          }

          if ((markedAsBase || manifestBytes === null) && splitManifest) {
            if (manifestBytes === null) {
              manifestBytes = splitManifest;
              signingBytes = apkBytes;
            } else if (markedAsBase) {
              manifestBytes = splitManifest;
              signingBytes = apkBytes;
            }
          }
        } catch {
          warnings.push({
            code: 'SPLIT_READ_ERROR',
            title: `Could not inspect split ${apkPath}`,
            detail: 'Split archive could not be unpacked cleanly.',
          });
        }

        const lowerSplit = apkPath.toLowerCase();
        const artifactType: ProjectArtifactType = markedAsBase
          ? 'BASE_APK'
          : lowerSplit.includes('config')
          ? 'CONFIG_SPLIT_APK'
          : 'FEATURE_SPLIT_APK';
        const splitIdentifier = apkPath.split('/').pop() || apkPath;

        splitConsistencyInputs.push({
          archiveEntryName: apkPath,
          splitIdentifier,
          isBase: markedAsBase,
          packageName: splitPkg,
          versionCode: splitVersionCode,
          signingBlockSha256: splitSigInfo.certSha256,
        });

        splits.push({
          splitIdentifier,
          artifactType,
          byteSize: apkBytes.byteLength,
          dexCount: splitDex,
          nativeAbis: splitAbis,
          sha256Hex: splitSha,
          archiveEntryName: apkPath,
        });
        dexCount += splitDex;
      }

      warnings.push(...validateSplitConsistency(splitConsistencyInputs));
      nativeAbis = Array.from(abiSet).sort();
    }

    let packageName: string | null = null;
    let versionName: string | null = null;
    let versionCode: number | null = null;
    let minSdkVersion: number | null = null;
    let targetSdkVersion: number | null = null;
    let appLabel: string | null = null;
    let debuggable = false;
    let resizeableActivity = true;
    let hasLauncherActivity = false;
    let requestedPermissions: string[] = [];

    if (manifestBytes) {
      const overview = parseStructuredManifest(manifestBytes);
      packageName = overview.packageName;
      versionName = overview.versionName;
      versionCode = overview.versionCode;
      minSdkVersion = overview.minSdkVersion;
      targetSdkVersion = overview.targetSdkVersion;
      appLabel = overview.appLabel;
      debuggable = overview.debuggable;
      resizeableActivity = overview.resizeableActivity;
      hasLauncherActivity = overview.components.some((c) => c.isLauncher);
      requestedPermissions = overview.permissions;
      overview.warnings.forEach((w) =>
        warnings.push({ code: 'MANIFEST_WARNING', title: 'Manifest Decode Warning', detail: w }),
      );
    } else {
      warnings.push({
        code: 'MISSING_MANIFEST',
        title: 'Missing AndroidManifest.xml',
        detail: 'No readable AndroidManifest.xml was found at archive root.',
      });
    }

    const signingInfo = await readApkSigningInfo(signingBytes);
    if (!signingInfo.schemeLabel) {
      warnings.push({
        code: 'NO_V2_V3_SIG_BLOCK',
        title: 'No APK Signature Scheme v2/v3 Block Found',
        detail: 'Package may use v1 JAR signing only or be unsigned.',
      });
    }

    if (dexCount === 0) {
      warnings.push({
        code: 'NO_DEX_FILES',
        title: 'No DEX Bytecode Found',
        detail: 'No classes*.dex entries were detected in this package.',
      });
    }

    const validationStatus =
      warnings.length === 0 ? 'VALID' : manifestBytes ? 'VALID_WITH_WARNINGS' : 'INVALID';

    onProgress({
      stage: 'STORING_WORKSPACE',
      label: IMPORT_STAGE_LABELS.STORING_WORKSPACE,
      detail: 'Persisting isolated package copy in app-private IndexedDB sandbox.',
      progressPercent: 90,
      fileName: file.name,
      bytesProcessed: bytes.byteLength,
      totalBytes: bytes.byteLength,
    });

    const now = Date.now();
    const projectId = `proj_${now.toString(36)}_${fileSha256.slice(0, 8)}`;
    const baseName = file.name.replace(/\.(apk|apks|xapk)$/i, '');

    const project: InspectorProject = {
      id: projectId,
      name: appLabel || baseName || file.name,
      packageNameHint: packageName,
      versionName,
      versionCode,
      minSdkVersion,
      targetSdkVersion,
      appLabel,
      containerType,
      internalSourceCopyPath: `workspaces/${projectId}/source/${file.name}`,
      dexCount,
      nativeAbis,
      splitCount: splits.length,
      validationStatus,
      warningsSummary: warnings.length > 0 ? `${warnings.length} validation warning(s)` : null,
      projectState: 'READY',
      analysisStatus: 'NOT_ANALYZED',
      latestExtractionStatus: null,
      latestExtractionVersion: 0,
      fileMetadata: {
        displayName: file.name,
        byteSize: bytes.byteLength,
        mimeType: file.type || 'application/vnd.android.package-archive',
        sha256Hex: fileSha256,
        sourceUriReference: `file://readonly/${file.name}`,
        importedAtEpochMs: now,
        isReadOnlySource: true,
      },
      workspaceRelativePath: `workspaces/${projectId}`,
      createdAtEpochMs: now,
      lastOpenedAtEpochMs: now,
    };

    try {
      await localStore.saveProjectArchive(projectId, bytes);
      const savedCopy = await localStore.getProjectArchive(projectId);
      if (!savedCopy || savedCopy.byteLength !== bytes.byteLength) {
        await localStore.deleteProjectCompletely(projectId);
        return {
          ok: false,
          error: makeAppError(
            'STORAGE_UNAVAILABLE',
            'Stored archive verification failed after write; staging data was rolled back.',
            `expectedBytes=${bytes.byteLength}, actualBytes=${savedCopy?.byteLength ?? 0}`,
          ),
        };
      }
    } catch (storageErr) {
      await localStore.deleteProjectCompletely(projectId).catch(() => undefined);
      return {
        ok: false,
        error: makeAppError(
          'STORAGE_UNAVAILABLE',
          'Could not persist the APK copy in browser storage (quota exceeded or IndexedDB unavailable).',
          storageErr instanceof Error ? storageErr.message : String(storageErr),
        ),
      };
    }

    const validationSummary: ApkValidationSummary = {
      containerType,
      validationStatus,
      packageName,
      versionName,
      versionCode,
      minSdkVersion,
      targetSdkVersion,
      appLabel,
      dexCount,
      nativeAbis,
      totalArchiveEntries: rawPaths.length,
      totalUncompressedBytes,
      splits,
      warnings,
      signingSchemeLabel: signingInfo.schemeLabel,
      signingCertSha256: signingInfo.certSha256,
      debuggable,
      resizeableActivity,
      hasLauncherActivity,
      requestedPermissions,
    };

    onProgress({
      stage: 'COMPLETE',
      label: IMPORT_STAGE_LABELS.COMPLETE,
      detail: 'Package validated and stored locally.',
      progressPercent: 100,
      fileName: file.name,
      bytesProcessed: bytes.byteLength,
      totalBytes: bytes.byteLength,
    });

    return {
      ok: true,
      result: {
        project,
        validationSummary,
        storageOutcome: 'COPIED_WITH_SOURCE_REFERENCE',
      },
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        ok: false,
        cancelled: true,
        error: makeAppError('CANCELLED', 'Import cancelled before completion.'),
      };
    }
    return {
      ok: false,
      error: makeAppError(
        'INTERNAL',
        'Unexpected error while importing package.',
        err instanceof Error ? err.message : String(err),
      ),
    };
  }
}

export interface ExtractionParserHooks {
  extractArchive?: (
    containerType: ApkContainerType,
    archiveBytes: Uint8Array,
    signal?: AbortSignal,
  ) => Promise<
    | {
        ok: true;
        entries: Record<string, Uint8Array>;
        manifestOverview: ExtractionReport['manifestOverview'];
        usedWorker?: boolean;
      }
    | { ok: false; error: string }
  >;
}

export async function runArtifactExtraction(
  project: InspectorProject,
  limits: SecurityLimits,
  onProgress: (percent: number, detail: string) => void,
  signal?: AbortSignal,
  hooks?: ExtractionParserHooks,
): Promise<{ ok: true; report: ExtractionReport } | { ok: false; error: AppError; cancelled?: boolean }> {
  try {
    onProgress(5, 'Reading isolated package copy from IndexedDB…');
    const archiveBytes = await localStore.getProjectArchive(project.id);
    if (!archiveBytes) {
      return {
        ok: false,
        error: makeAppError(
          'STORAGE_UNAVAILABLE',
          'Working copy of this APK is missing or cleared. Re-import the package to extract.',
        ),
      };
    }

    let rawEntries: Record<string, Uint8Array>;
    let workerManifestOverview: ExtractionReport['manifestOverview'] | undefined;
    let baseApkBytesForInventory: Uint8Array | null = null;
    if (hooks?.extractArchive) {
      onProgress(8, 'Decompressing archive in background worker…');
      const extracted = await hooks.extractArchive(project.containerType, archiveBytes, signal);
      if (signal?.aborted) {
        return {
          ok: false,
          cancelled: true,
          error: makeAppError('CANCELLED', 'Extraction cancelled by user.'),
        };
      }
      if (!extracted.ok) {
        return {
          ok: false,
          error: makeAppError('CORRUPT_ARCHIVE', extracted.error),
        };
      }
      rawEntries = extracted.entries;
      workerManifestOverview = extracted.manifestOverview;
      if (project.containerType === 'APK') {
        baseApkBytesForInventory = archiveBytes;
      }
    } else if (project.containerType === 'APK') {
      baseApkBytesForInventory = archiveBytes;
      rawEntries = unzipSync(archiveBytes);
    } else {
      const outer = unzipSync(archiveBytes);
      const baseApkKey =
        Object.keys(outer).find((k) => k.toLowerCase().endsWith('base.apk')) ||
        Object.keys(outer).find((k) => k.toLowerCase().endsWith('.apk'));
      if (!baseApkKey) {
        return {
          ok: false,
          error: makeAppError('CORRUPT_ARCHIVE', 'No base APK found inside split container.'),
        };
      }
      baseApkBytesForInventory = outer[baseApkKey];
      rawEntries = unzipSync(baseApkBytesForInventory);
    }

    const paths = Object.keys(rawEntries).sort();
    const nextVersion = project.latestExtractionVersion + 1;
    const categoryCounts: Record<ExtractedArtifactCategory, number> = {
      MANIFEST: 0,
      DEX: 0,
      RESOURCES: 0,
      LAYOUTS: 0,
      ASSETS: 0,
      NATIVE_LIBS: 0,
      SIGNING: 0,
      OTHER: 0,
    };
    const artifacts: ExtractedArtifactEntry[] = [];
    const warnings: ExtractionWarning[] = [];
    let totalBytes = 0;

    // Limit stored full binary entries in IndexedDB to keep browser fast while indexing all metadata
    const maxBinaryStoreSize = 8 * 1024 * 1024;
    const maxCriticalArscSize = 24 * 1024 * 1024;
    let storedCount = 0;

    // Prioritize critical analysis entries (Manifest, resources.arsc, DEX, layouts) before generic assets/drawables
    const orderedPaths = prioritizeExtractionPaths(paths);

    for (let i = 0; i < orderedPaths.length; i++) {
      if (signal?.aborted) {
        return {
          ok: false,
          cancelled: true,
          error: makeAppError('CANCELLED', 'Extraction cancelled by user.'),
        };
      }
      const p = orderedPaths[i];
      const safe = validateSafeArchivePath(p, limits);
      if (!safe.ok) {
        warnings.push({
          code: 'UNSAFE_PATH_SKIPPED',
          title: 'Unsafe path skipped',
          detail: safe.error.userMessage,
          entryPath: p,
        });
        continue;
      }
      const data = rawEntries[p];
      const cat = classifyArchiveEntry(safe.normalizedPath);
      categoryCounts[cat] += 1;
      totalBytes += data.byteLength;

      const isCriticalMetadata =
        cat === 'MANIFEST' ||
        safe.normalizedPath === 'resources.arsc' ||
        cat === 'DEX';

      const shouldStorePayload =
        isCriticalMetadata ||
        cat === 'LAYOUTS' ||
        (cat === 'RESOURCES' && (safe.normalizedPath.endsWith('.xml') || data.byteLength <= 256 * 1024)) ||
        (cat === 'ASSETS' && data.byteLength <= 256 * 1024) ||
        (cat === 'NATIVE_LIBS' && data.byteLength <= 2 * 1024 * 1024);

      const entrySizeLimit =
        safe.normalizedPath === 'resources.arsc' ? maxCriticalArscSize : maxBinaryStoreSize;

      let storedContent = false;
      if (
        shouldStorePayload &&
        data.byteLength <= entrySizeLimit &&
        (isCriticalMetadata || storedCount < 600)
      ) {
        await localStore.saveExtractedEntry(project.id, safe.normalizedPath, data);
        storedContent = true;
        if (!isCriticalMetadata) storedCount++;
      } else if (safe.normalizedPath === 'resources.arsc' && data.byteLength > entrySizeLimit) {
        warnings.push({
          code: 'RESOURCE_TABLE_TOO_LARGE',
          title: 'resources.arsc exceeded browser storage limit',
          detail: `resources.arsc (${data.byteLength} bytes) exceeds the ${maxCriticalArscSize} byte browser cache limit, so resource decoding may be empty.`,
          entryPath: p,
        });
      }

      const hash = data.byteLength <= 16 * 1024 * 1024 ? await sha256Hex(data) : 'skipped_large_entry';

      artifacts.push({
        id: `art_${nextVersion}_${i}`,
        projectId: project.id,
        extractionVersion: nextVersion,
        archivePath: p,
        outputRelativePath: `extracted/v${nextVersion}/${safe.normalizedPath}`,
        category: cat,
        byteSize: data.byteLength,
        compressedSize: data.byteLength,
        sha256Hex: hash,
        isText: isProbablyTextEntry(safe.normalizedPath),
        storedContent,
      });

      if (i % 25 === 0 || i === paths.length - 1) {
        onProgress(
          10 + Math.round(((i + 1) / paths.length) * 80),
          `Extracting ${i + 1} / ${paths.length} entries…`,
        );
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    const manifestData = rawEntries['AndroidManifest.xml'];
    const manifestOverview =
      workerManifestOverview !== undefined
        ? workerManifestOverview
        : manifestData
          ? parseStructuredManifest(manifestData)
          : null;
    if (!manifestOverview) {
      warnings.push({
        code: 'MANIFEST_MISSING',
        title: 'AndroidManifest.xml missing',
        detail: 'No root AndroidManifest.xml was found to decode.',
      });
    } else {
      manifestOverview.warnings.forEach((w) =>
        warnings.push({ code: 'MANIFEST_DECODE', title: 'Manifest warning', detail: w }),
      );
    }

    let inventoryDigestSha256: string | undefined;
    let inventorySummary: ExtractionReport['inventorySummary'];
    if (baseApkBytesForInventory) {
      const inv = await extractApkInventory(baseApkBytesForInventory, {
        targetApi: project.targetSdkVersion ?? 35,
      });
      if (inv.ok) {
        inventoryDigestSha256 = inv.inventoryDigestSha256;
        inventorySummary = {
          entryCount: inv.entries.length,
          dexCount: inv.dexPaths.length,
          nativeAbis: [...inv.nativeAbis],
          storedCount: inv.entries.filter((e) => e.isStored).length,
          signatureMetaCount: inv.signatureMetaPaths.length,
        };
      }
    }

    const report: ExtractionReport = {
      projectId: project.id,
      extractionVersion: nextVersion,
      status: warnings.length > 0 ? 'COMPLETED_WITH_WARNINGS' : 'COMPLETED',
      completedAtEpochMs: Date.now(),
      totalEntries: artifacts.length,
      totalUncompressedBytes: totalBytes,
      categoryCounts,
      warnings,
      manifestOverview,
      artifacts,
      ...(inventoryDigestSha256 ? { inventoryDigestSha256 } : {}),
      ...(inventorySummary ? { inventorySummary } : {}),
    };

    await localStore.saveExtractionReport(project.id, report);
    onProgress(100, 'Extraction snapshot persisted.');
    return { ok: true, report };
  } catch (err) {
    return {
      ok: false,
      error: makeAppError(
        'INTERNAL',
        'Failed to extract APK artifacts.',
        err instanceof Error ? err.message : String(err),
      ),
    };
  }
}

export const DEFAULT_ON_DEMAND_ENTRY_MAX_BYTES = 2 * 1024 * 1024;
const ON_DEMAND_CACHE_ENTRY_MAX_BYTES = 512 * 1024;

export interface ArchiveEntryReadResult {
  entries: Map<string, Uint8Array>;
  oversizedPaths: Set<string>;
  rejectedPaths: Set<string>;
  archiveMissing?: boolean;
}

/**
 * Normalizes an artifact lookup path by stripping optional `extracted/vN/` or
 * leading `./` prefixes and validating strictly against traversal.
 */
export function normalizeArchiveLookupPath(
  rawPath: string,
  limits?: SecurityLimits,
): { ok: true; normalizedPath: string } | { ok: false; reason: string } {
  let cleaned = rawPath.trim();
  const extractedPrefixMatch = /^extracted\/v\d+\/(.+)$/i.exec(cleaned);
  if (extractedPrefixMatch && extractedPrefixMatch[1]) {
    cleaned = extractedPrefixMatch[1];
  }
  while (cleaned.startsWith('./')) {
    cleaned = cleaned.slice(2);
  }
  if (/%2e%2e|%2f|%5c/i.test(cleaned)) {
    return { ok: false, reason: 'Percent-encoded path traversal or separator is not allowed.' };
  }
  const effectiveLimits: SecurityLimits = limits ?? createSecurityLimitsFromPreset('STANDARD');
  const check = validateSafeArchivePath(cleaned, effectiveLimits);
  if (!check.ok) {
    return { ok: false, reason: check.error.userMessage };
  }
  return { ok: true, normalizedPath: check.normalizedPath };
}

/**
 * Pure helper that extracts only the requested entries from an APK or split
 * APKS/XAPK container without decompressing unrelated entries. Enforces safe
 * path validation and per-entry uncompressed size caps before returning bytes.
 */
export function extractArchiveEntriesByPaths(
  archiveBytes: Uint8Array,
  containerType: ApkContainerType,
  targetPaths: Iterable<string>,
  maxEntryBytes: number = DEFAULT_ON_DEMAND_ENTRY_MAX_BYTES,
): ArchiveEntryReadResult {
  const entries = new Map<string, Uint8Array>();
  const oversizedPaths = new Set<string>();
  const rejectedPaths = new Set<string>();
  const wanted = new Set<string>();

  for (const raw of targetPaths) {
    const norm = normalizeArchiveLookupPath(raw);
    if (!norm.ok) {
      rejectedPaths.add(raw);
      continue;
    }
    wanted.add(norm.normalizedPath);
  }

  if (wanted.size === 0) {
    return { entries, oversizedPaths, rejectedPaths };
  }

  let apkBytes: Uint8Array | null = archiveBytes;
  if (containerType === 'APKS' || containerType === 'XAPK') {
    let selectedKey: string | null = null;
    const outer = unzipSync(archiveBytes, {
      filter(file) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('base.apk')) {
          selectedKey = file.name;
          return true;
        }
        if (!selectedKey && lower.endsWith('.apk')) {
          selectedKey = file.name;
          return true;
        }
        return false;
      },
    });
    const baseKey =
      Object.keys(outer).find((k) => k.toLowerCase().endsWith('base.apk')) ||
      Object.keys(outer).find((k) => k.toLowerCase().endsWith('.apk'));
    apkBytes = baseKey ? outer[baseKey] : null;
  }

  if (!apkBytes) {
    return { entries, oversizedPaths, rejectedPaths, archiveMissing: true };
  }

  const matched = unzipSync(apkBytes, {
    filter(file) {
      const norm = normalizeArchiveLookupPath(file.name);
      if (!norm.ok || !wanted.has(norm.normalizedPath)) {
        return false;
      }
      if (typeof file.originalSize === 'number' && file.originalSize > maxEntryBytes) {
        oversizedPaths.add(norm.normalizedPath);
        return false;
      }
      return true;
    },
  });

  for (const [entryName, data] of Object.entries(matched)) {
    const norm = normalizeArchiveLookupPath(entryName);
    if (!norm.ok || !wanted.has(norm.normalizedPath)) continue;
    if (data.byteLength > maxEntryBytes) {
      oversizedPaths.add(norm.normalizedPath);
      continue;
    }
    entries.set(norm.normalizedPath, data);
  }

  return { entries, oversizedPaths, rejectedPaths };
}

/**
 * Reads one or more APK entries from the IndexedDB extracted cache first and
 * falls back cleanly to a single filtered read from the immutable stored APK
 * archive when entries were skipped by the initial browser cache cap.
 */
export async function readProjectArchiveEntries(
  project: Pick<InspectorProject, 'id' | 'containerType'>,
  targetPaths: Iterable<string>,
  options?: { maxEntryBytes?: number; cacheFetched?: boolean },
): Promise<ArchiveEntryReadResult> {
  const maxEntryBytes = options?.maxEntryBytes ?? DEFAULT_ON_DEMAND_ENTRY_MAX_BYTES;
  const cacheFetched = options?.cacheFetched ?? true;
  const entries = new Map<string, Uint8Array>();
  const oversizedPaths = new Set<string>();
  const rejectedPaths = new Set<string>();
  const missingFromCache: string[] = [];

  for (const raw of targetPaths) {
    const norm = normalizeArchiveLookupPath(raw);
    if (!norm.ok) {
      rejectedPaths.add(raw);
      continue;
    }
    const key = norm.normalizedPath;
    if (entries.has(key) || oversizedPaths.has(key) || missingFromCache.includes(key)) {
      continue;
    }
    const cached = await localStore.getExtractedEntry(project.id, key);
    if (cached) {
      if (cached.byteLength > maxEntryBytes) {
        oversizedPaths.add(key);
      } else {
        entries.set(key, cached);
      }
    } else {
      missingFromCache.push(key);
    }
  }

  if (missingFromCache.length === 0) {
    return { entries, oversizedPaths, rejectedPaths };
  }

  const archiveBytes = await localStore.getProjectArchive(project.id);
  if (!archiveBytes) {
    return { entries, oversizedPaths, rejectedPaths, archiveMissing: true };
  }

  const fetched = extractArchiveEntriesByPaths(
    archiveBytes,
    project.containerType,
    missingFromCache,
    maxEntryBytes,
  );

  for (const p of fetched.rejectedPaths) rejectedPaths.add(p);
  for (const p of fetched.oversizedPaths) oversizedPaths.add(p);
  for (const [p, data] of fetched.entries.entries()) {
    entries.set(p, data);
    if (cacheFetched && data.byteLength <= ON_DEMAND_CACHE_ENTRY_MAX_BYTES) {
      localStore.saveExtractedEntry(project.id, p, data).catch(() => {
        // Opportunistic cache write; ignore browser storage quota errors
      });
    }
  }

  return {
    entries,
    oversizedPaths,
    rejectedPaths,
    archiveMissing: fetched.archiveMissing,
  };
}

export async function readProjectArchiveEntry(
  project: Pick<InspectorProject, 'id' | 'containerType'>,
  rawPath: string,
  options?: { maxEntryBytes?: number; cacheFetched?: boolean },
): Promise<{
  bytes: Uint8Array | null;
  normalizedPath: string | null;
  oversized: boolean;
  rejected: boolean;
  archiveMissing: boolean;
}> {
  const norm = normalizeArchiveLookupPath(rawPath);
  if (!norm.ok) {
    return { bytes: null, normalizedPath: null, oversized: false, rejected: true, archiveMissing: false };
  }
  const result = await readProjectArchiveEntries(project, [norm.normalizedPath], options);
  const bytes = result.entries.get(norm.normalizedPath) ?? null;
  return {
    bytes,
    normalizedPath: norm.normalizedPath,
    oversized: result.oversizedPaths.has(norm.normalizedPath),
    rejected: result.rejectedPaths.has(norm.normalizedPath),
    archiveMissing: Boolean(result.archiveMissing),
  };
}

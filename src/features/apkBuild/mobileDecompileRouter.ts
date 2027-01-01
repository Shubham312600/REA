/**
 * Mobile-First Decompilation Router (Batch 4).
 *
 * Detects honestly when the browser JS DEX disassembler hits opcode, truncation,
 * or 80-instruction / 600-unit viewport caps, and automatically routes the affected
 * DEX file or class descriptor(s) to on-device Google `baksmali` via
 * `ReaApkBuilderPlugin` when running on the Android mobile app.
 *
 * Invariants:
 * - Never fabricates Smali source text; returns real native output directory paths,
 *   file counts, and evidence types reported by `ReaApkBuilderPlugin`.
 * - Rejects traversal or non-`.dex` filenames before calling the native bridge.
 * - Fails cleanly with `NATIVE_BRIDGE_UNAVAILABLE` on web browsers or
 *   `BAKSMALI_UNAVAILABLE` if the on-device toolchain lacks `baksmali`.
 */

import type { DecompiledClassRecord } from '../../core/models';
import type { NativeApkBuildBridge } from './nativeApkBuildBridge';

export const JS_DECOMPILER_MAX_INSNS_PER_METHOD = 80;
export const JS_DECOMPILER_MAX_CODE_UNITS = 600;
export const DEFAULT_MAX_HYDRATED_SMALI_FILES = 200;
export const MAX_HYDRATED_SMALI_FILES_LIMIT = 500;
export const DEFAULT_MAX_SMALI_FILE_BYTES = 8 * 1024 * 1024;
const SNAPSHOT_LIST_PAGE_SIZE = 500;
const SAFE_DEX_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}\.dex$/i;
const SAFE_SNAPSHOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SAFE_PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SAFE_DESCRIPTOR_RE = /^L[A-Za-z0-9_/$]+;$/;

export interface JsDecompileCompletenessAssessment {
  shouldEscalateToBaksmali: boolean;
  reasons: string[];
  unsupportedOpcodeDetected: boolean;
  truncatedBytecodeDetected: boolean;
  largeMethodCount: number;
  recommendedDexFileName: string;
  recommendedClassDescriptor: string;
}

export interface MobileBaksmaliEscalationResult {
  escalated: boolean;
  provider: 'native_baksmali' | 'js_disassembler';
  reason: string;
  outputDirRelativePath?: string;
  snapshotId?: string;
  smaliFileCount?: number;
  apiLevel?: number;
  evidenceType?: string;
  classesRequested?: string[];
  /** Real Smali source text read back from on-device baksmali output files, keyed by class descriptor. */
  smaliByDescriptor?: Record<string, string>;
  /** Count of classes hydrated in this pass. */
  hydratedCount?: number;
  /** Total real `.smali` files discovered via paginated snapshot listing (when available). */
  totalDiscoveredSmaliFiles?: number;
  /** True when more `.smali` files existed than `maxHydratedFiles` allowed to hydrate. */
  truncatedHydration?: boolean;
  note: string;
}

/**
 * Evaluates whether a JS-disassembled class hit opcode, truncation, or instruction-count limits.
 */
export function assessJsDecompileCompleteness(
  cls: Pick<
    DecompiledClassRecord,
    'dexFileName' | 'descriptor' | 'smaliCode' | 'javaLikeCode' | 'warnings' | 'methods'
  >,
): JsDecompileCompletenessAssessment {
  const reasons: string[] = [];
  const warnings = Array.isArray(cls.warnings) ? cls.warnings : [];
  const smali = typeof cls.smaliCode === 'string' ? cls.smaliCode : '';
  const javaLike = typeof cls.javaLikeCode === 'string' ? cls.javaLikeCode : '';

  const unsupportedOpcodeDetected =
    warnings.some((w) => /UNSUPPORTED_OPCODE/i.test(w)) ||
    /unsupported opcode/i.test(smali) ||
    /UNSUPPORTED OPCODE/i.test(javaLike);
  if (unsupportedOpcodeDetected) {
    reasons.push('UNSUPPORTED_OPCODE');
  }

  const truncatedBytecodeDetected =
    warnings.some((w) => /truncated/i.test(w)) ||
    /additional code unit\(s\) truncated/i.test(smali) ||
    /TRUNCATED BYTECODE/i.test(javaLike);
  if (truncatedBytecodeDetected) {
    reasons.push('TRUNCATED_BYTECODE');
  }

  const methods = Array.isArray(cls.methods) ? cls.methods : [];
  const largeMethodCount = methods.filter(
    (m) =>
      typeof m.instructionCount === 'number' &&
      (m.instructionCount > JS_DECOMPILER_MAX_INSNS_PER_METHOD ||
        m.instructionCount > JS_DECOMPILER_MAX_CODE_UNITS),
  ).length;
  if (largeMethodCount > 0) {
    reasons.push(`LARGE_METHOD_EXCEEDS_${JS_DECOMPILER_MAX_INSNS_PER_METHOD}_INSNS`);
  }

  return {
    shouldEscalateToBaksmali: reasons.length > 0,
    reasons,
    unsupportedOpcodeDetected,
    truncatedBytecodeDetected,
    largeMethodCount,
    recommendedDexFileName: cls.dexFileName,
    recommendedClassDescriptor: cls.descriptor,
  };
}

/**
 * Selects classes from a parsed DEX file that require full on-device `baksmali` disassembly.
 */
export function findClassesNeedingNativeBaksmali(
  classes: ReadonlyArray<
    Pick<
      DecompiledClassRecord,
      'dexFileName' | 'descriptor' | 'smaliCode' | 'javaLikeCode' | 'warnings' | 'methods'
    >
  >,
): {
  affectedDescriptors: string[];
  reasons: string[];
} {
  const affectedDescriptors: string[] = [];
  const reasonSet = new Set<string>();
  for (const cls of classes) {
    const assessment = assessJsDecompileCompleteness(cls);
    if (assessment.shouldEscalateToBaksmali) {
      affectedDescriptors.push(cls.descriptor);
      for (const r of assessment.reasons) reasonSet.add(r);
    }
  }
  return {
    affectedDescriptors,
    reasons: Array.from(reasonSet),
  };
}

function isSafeDexPath(raw: string): boolean {
  if (!SAFE_DEX_PATH_RE.test(raw)) return false;
  if (raw.startsWith('/') || raw.includes('\\')) return false;
  return raw.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

function isSafeRelativeSmaliPath(raw: string): boolean {
  if (!raw || raw.startsWith('/') || raw.includes('\\') || raw.includes('\0')) return false;
  if (!raw.toLowerCase().endsWith('.smali')) return false;
  return raw.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

function stripStagingPrefix(raw: string): string {
  const normalized = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  return normalized.startsWith('staging/') ? normalized.slice('staging/'.length) : normalized;
}

function ensureStagingPrefix(raw: string): string {
  const stripped = stripStagingPrefix(raw).replace(/\/+$/, '');
  return stripped ? `staging/${stripped}` : 'staging';
}

function mapSmaliPathToDescriptor(smaliRelPath: string, outputDir: string): string | null {
  const normalizedSmali = stripStagingPrefix(smaliRelPath);
  const normalizedPrefix = `${stripStagingPrefix(outputDir).replace(/\/+$/, '')}/`;
  if (!normalizedSmali.startsWith(normalizedPrefix)) return null;
  const innerWithExt = normalizedSmali.slice(normalizedPrefix.length);
  if (!innerWithExt.endsWith('.smali')) return null;
  const inner = innerWithExt.slice(0, -'.smali'.length);
  if (!inner || inner.includes('..') || inner.startsWith('/') || inner.includes('\\')) return null;
  const descriptor = `L${inner};`;
  return SAFE_DESCRIPTOR_RE.test(descriptor) ? descriptor : null;
}

async function readSmaliTextFromNative(params: {
  nativeBridge: NativeApkBuildBridge;
  projectId: string;
  snapshotId: string;
  relativePath: string;
  maxFileBytes: number;
}): Promise<string | null> {
  const { nativeBridge, projectId, snapshotId, relativePath, maxFileBytes } = params;
  // ReaWorkspace.readBuildSnapshotChunk(scope='staging') expects a path relative to staging/,
  // while ReaApkBuilder.readBuildTextFile resolves relative to the build snapshot root.
  const scopeRelativePath = stripStagingPrefix(relativePath);
  const snapshotRelativePath = ensureStagingPrefix(relativePath);
  if (typeof nativeBridge.readSnapshotFileChunked === 'function') {
    const chunkedRes = await nativeBridge.readSnapshotFileChunked({
      projectId,
      snapshotId,
      scope: 'staging',
      relativePath: scopeRelativePath,
      maxTotalBytes: maxFileBytes,
    });
    if (chunkedRes.ok) {
      const decoded = new TextDecoder('utf-8', { fatal: false }).decode(chunkedRes.data.bytes);
      return decoded.trim().length > 0 ? decoded : null;
    }
    if (chunkedRes.code !== 'NATIVE_METHOD_UNAVAILABLE') {
      return null;
    }
  }
  if (typeof nativeBridge.readBuildTextFile === 'function') {
    const readRes = await nativeBridge.readBuildTextFile({
      projectId,
      snapshotId,
      relativePath: snapshotRelativePath,
    });
    if (readRes.ok && readRes.data.read && readRes.data.content.trim().length > 0) {
      return readRes.data.content;
    }
  }
  return null;
}

async function discoverBaksmaliFiles(params: {
  nativeBridge: NativeApkBuildBridge;
  projectId: string;
  snapshotId: string;
  outputDir: string;
}): Promise<{ ok: true; entries: Array<{ descriptor: string; relativePath: string }> } | { ok: false }> {
  const { nativeBridge, projectId, snapshotId, outputDir } = params;
  if (typeof nativeBridge.listBuildSnapshotFiles !== 'function') {
    return { ok: false };
  }
  const scopeOutputDir = stripStagingPrefix(outputDir).replace(/\/+$/, '');
  const normalizedPrefix = `${scopeOutputDir}/`;
  const entries: Array<{ descriptor: string; relativePath: string }> = [];
  const seen = new Set<string>();
  let offset = 0;
  let pageCount = 0;
  const maxPages = 16;

  while (pageCount < maxPages) {
    const listRes = await nativeBridge.listBuildSnapshotFiles({
      projectId,
      snapshotId,
      scope: 'staging',
      prefix: normalizedPrefix,
      limit: SNAPSHOT_LIST_PAGE_SIZE,
      offset,
    });
    if (!listRes.ok) {
      return pageCount > 0 ? { ok: true, entries } : { ok: false };
    }
    for (const file of listRes.data.files) {
      if (!isSafeRelativeSmaliPath(file.relativePath)) continue;
      const descriptor = mapSmaliPathToDescriptor(file.relativePath, scopeOutputDir);
      if (!descriptor || seen.has(descriptor)) continue;
      seen.add(descriptor);
      entries.push({ descriptor, relativePath: ensureStagingPrefix(file.relativePath) });
    }
    if (!listRes.data.hasMore || listRes.data.files.length === 0) {
      break;
    }
    offset += listRes.data.files.length;
    pageCount += 1;
  }

  return { ok: true, entries };
}

/**
 * Attempts to route DEX/class disassembly to on-device Google `baksmali` via `ReaApkBuilderPlugin`.
 */
export async function tryRouteDecompileToNativeBaksmali(params: {
  projectId: string;
  dexFileName: string;
  dexBytes?: Uint8Array | null;
  classDescriptors?: string[];
  snapshotId?: string;
  apiLevel?: number;
  maxHydratedFiles?: number;
  maxFileBytes?: number;
  nativeBridge: NativeApkBuildBridge;
}): Promise<MobileBaksmaliEscalationResult> {
  const projectId = params.projectId.trim();
  const dexFileName = params.dexFileName.trim();
  const snapshotId = (params.snapshotId?.trim() || 'baksmali_auto').slice(0, 80);
  const apiLevel =
    typeof params.apiLevel === 'number' && Number.isSafeInteger(params.apiLevel) && params.apiLevel >= 21 && params.apiLevel <= 36
      ? params.apiLevel
      : 35;
  const maxHydratedFiles =
    typeof params.maxHydratedFiles === 'number' && Number.isFinite(params.maxHydratedFiles)
      ? Math.min(MAX_HYDRATED_SMALI_FILES_LIMIT, Math.max(1, Math.floor(params.maxHydratedFiles)))
      : DEFAULT_MAX_HYDRATED_SMALI_FILES;
  const maxFileBytes =
    typeof params.maxFileBytes === 'number' && Number.isFinite(params.maxFileBytes)
      ? Math.max(1024, Math.floor(params.maxFileBytes))
      : DEFAULT_MAX_SMALI_FILE_BYTES;

  if (!SAFE_PROJECT_ID_RE.test(projectId)) {
    return {
      escalated: false,
      provider: 'js_disassembler',
      reason: 'INVALID_PROJECT_ID',
      note: 'Project ID is invalid for native baksmali snapshot confinement.',
    };
  }
  if (!isSafeDexPath(dexFileName)) {
    return {
      escalated: false,
      provider: 'js_disassembler',
      reason: 'INVALID_DEX_PATH',
      note: `Unsafe or non-DEX input path rejected: ${dexFileName.slice(0, 64)}.`,
    };
  }
  if (!SAFE_SNAPSHOT_ID_RE.test(snapshotId)) {
    return {
      escalated: false,
      provider: 'js_disassembler',
      reason: 'INVALID_SNAPSHOT_ID',
      note: 'Invalid native snapshot ID.',
    };
  }

  if (!params.nativeBridge.isAvailable) {
    return {
      escalated: false,
      provider: 'js_disassembler',
      reason: 'NATIVE_BRIDGE_UNAVAILABLE',
      note: 'JS disassembler hit opcode or length limits. Full Google baksmali disassembly runs automatically on the Android mobile app (or via the Codespace host worker).',
    };
  }

  const tc = await params.nativeBridge.checkToolchain();
  if (!tc.ok || !tc.data.baksmaliReady) {
    return {
      escalated: false,
      provider: 'js_disassembler',
      reason: 'BAKSMALI_UNAVAILABLE',
      note: tc.ok
        ? 'On-device baksmali is not reported available by ReaApkBuilderPlugin on this build.'
        : `On-device toolchain check failed (${tc.code}): ${tc.message}`,
    };
  }

  // ReaWorkspace.writeBuildSnapshotChunk always writes under builds/<snapshotId>/staging/<rel>,
  // while ReaApkBuilder.disassembleDex resolves relative to builds/<snapshotId>/.
  const workspaceDexRelPath = stripStagingPrefix(dexFileName);
  const snapshotDexRelPath = ensureStagingPrefix(workspaceDexRelPath);

  if (params.dexBytes && params.dexBytes.byteLength > 0) {
    const staged = await params.nativeBridge.writeSnapshotFileChunked({
      projectId,
      snapshotId,
      relativePath: workspaceDexRelPath,
      bytes: params.dexBytes,
    });
    if (!staged.ok) {
      return {
        escalated: false,
        provider: 'js_disassembler',
        reason: 'DEX_STAGE_FAILED',
        note: `Failed to stage ${workspaceDexRelPath} into app-private snapshot (${staged.code}): ${staged.message}`,
      };
    }
  }

  const safeStem = workspaceDexRelPath
    .replace(/\.dex$/i, '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(0, 48);
  const outputDirRelativePath = ensureStagingPrefix(`smali_baksmali/${safeStem}`);
  const cleanClasses = Array.isArray(params.classDescriptors)
    ? Array.from(
        new Set(
          params.classDescriptors
            .map((c) => c.trim())
            .filter((c) => SAFE_DESCRIPTOR_RE.test(c)),
        ),
      ).slice(0, MAX_HYDRATED_SMALI_FILES_LIMIT)
    : undefined;

  const dis = await params.nativeBridge.disassembleDex({
    projectId,
    snapshotId,
    inputDexRelativePath: snapshotDexRelPath,
    outputDirRelativePath,
    apiLevel,
    ...(cleanClasses && cleanClasses.length > 0 ? { classes: cleanClasses } : {}),
  });

  if (!dis.ok || !dis.data.disassembled) {
    return {
      escalated: false,
      provider: 'js_disassembler',
      reason: dis.ok ? 'BAKSMALI_FAILED' : dis.code,
      note: dis.ok
        ? `On-device baksmali did not produce output for ${workspaceDexRelPath}.`
        : `On-device baksmali failed (${dis.code}): ${dis.message}`,
    };
  }

  const resolvedOutputDir = ensureStagingPrefix(dis.data.outputDirRelativePath);
  const smaliByDescriptor: Record<string, string> = {};
  const canReadSmali =
    typeof params.nativeBridge.readSnapshotFileChunked === 'function' ||
    typeof params.nativeBridge.readBuildTextFile === 'function';

  let totalDiscoveredSmaliFiles: number | undefined;
  let truncatedHydration = false;

  if (canReadSmali) {
    const discovered = await discoverBaksmaliFiles({
      nativeBridge: params.nativeBridge,
      projectId,
      snapshotId,
      outputDir: resolvedOutputDir,
    });

    const candidateMap = new Map<string, string>();
    if (cleanClasses && cleanClasses.length > 0) {
      for (const descriptor of cleanClasses) {
        const inner = descriptor.slice(1, -1);
        if (!inner || inner.includes('..') || inner.startsWith('/') || inner.includes('\\')) continue;
        candidateMap.set(descriptor, `${resolvedOutputDir}/${inner}.smali`);
      }
    }
    if (discovered.ok) {
      totalDiscoveredSmaliFiles = discovered.entries.length;
      for (const entry of discovered.entries) {
        if (!candidateMap.has(entry.descriptor)) {
          candidateMap.set(entry.descriptor, entry.relativePath);
        }
      }
    }

    const candidates = Array.from(candidateMap.entries());
    if (candidates.length > maxHydratedFiles) {
      truncatedHydration = true;
    }

    for (const [descriptor, smaliRelPath] of candidates.slice(0, maxHydratedFiles)) {
      const content = await readSmaliTextFromNative({
        nativeBridge: params.nativeBridge,
        projectId,
        snapshotId,
        relativePath: smaliRelPath,
        maxFileBytes,
      });
      if (content) {
        smaliByDescriptor[descriptor] = content;
      }
    }
  }
  const hydratedCount = Object.keys(smaliByDescriptor).length;

  const hydrationNote =
    hydratedCount > 0
      ? truncatedHydration
        ? `, ${hydratedCount} of ${totalDiscoveredSmaliFiles ?? cleanClasses?.length ?? hydratedCount} hydrated (capped at ${maxHydratedFiles})`
        : `, ${hydratedCount} hydrated back into viewer`
      : '';

  return {
    escalated: true,
    provider: 'native_baksmali',
    reason: 'AUTO_ESCALATED_JS_LIMIT',
    snapshotId,
    outputDirRelativePath: resolvedOutputDir,
    smaliFileCount: dis.data.smaliFileCount,
    apiLevel: dis.data.apiLevel,
    evidenceType: dis.data.evidenceType,
    ...(cleanClasses && cleanClasses.length > 0 ? { classesRequested: cleanClasses } : {}),
    ...(hydratedCount > 0 ? { smaliByDescriptor } : {}),
    hydratedCount,
    ...(totalDiscoveredSmaliFiles !== undefined ? { totalDiscoveredSmaliFiles } : {}),
    ...(truncatedHydration ? { truncatedHydration: true } : {}),
    note: `Auto-routed ${cleanClasses?.length ? `${cleanClasses.length} class(es)` : workspaceDexRelPath} to on-device Google baksmali (${dis.data.smaliFileCount} Smali file(s) written to ${resolvedOutputDir}${hydrationNote}).`,
  };
}

export interface HydrateMoreBaksmaliResult {
  ok: boolean;
  smaliByDescriptor: Record<string, string>;
  loadedCount: number;
  totalDiscovered: number;
  nextOffset: number;
  hasMore: boolean;
  code?: string;
  error?: string;
}

/**
 * Loads the next page of real on-device `baksmali` `.smali` files from an already
 * disassembled snapshot workspace using paginated listing and chunked reads.
 */
export async function hydrateMoreBaksmaliClasses(params: {
  projectId: string;
  snapshotId: string;
  outputDirRelativePath: string;
  offset: number;
  pageSize?: number;
  maxFileBytes?: number;
  nativeBridge: NativeApkBuildBridge;
}): Promise<HydrateMoreBaksmaliResult> {
  const projectId = params.projectId.trim();
  const snapshotId = params.snapshotId.trim();
  const outputDir = params.outputDirRelativePath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const offset = Math.max(0, Math.floor(params.offset));
  const pageSize =
    typeof params.pageSize === 'number' && Number.isFinite(params.pageSize)
      ? Math.min(MAX_HYDRATED_SMALI_FILES_LIMIT, Math.max(1, Math.floor(params.pageSize)))
      : DEFAULT_MAX_HYDRATED_SMALI_FILES;
  const maxFileBytes =
    typeof params.maxFileBytes === 'number' && Number.isFinite(params.maxFileBytes)
      ? Math.max(1024, Math.floor(params.maxFileBytes))
      : DEFAULT_MAX_SMALI_FILE_BYTES;

  if (!SAFE_PROJECT_ID_RE.test(projectId) || !SAFE_SNAPSHOT_ID_RE.test(snapshotId)) {
    return {
      ok: false,
      smaliByDescriptor: {},
      loadedCount: 0,
      totalDiscovered: 0,
      nextOffset: offset,
      hasMore: false,
      code: 'INVALID_ID',
      error: 'Invalid projectId or snapshotId for baksmali pagination.',
    };
  }
  if (
    !outputDir ||
    outputDir.startsWith('/') ||
    outputDir.includes('\0') ||
    outputDir.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
  ) {
    return {
      ok: false,
      smaliByDescriptor: {},
      loadedCount: 0,
      totalDiscovered: 0,
      nextOffset: offset,
      hasMore: false,
      code: 'UNSAFE_PATH',
      error: 'Invalid outputDirRelativePath for baksmali pagination.',
    };
  }
  if (!params.nativeBridge.isAvailable) {
    return {
      ok: false,
      smaliByDescriptor: {},
      loadedCount: 0,
      totalDiscovered: 0,
      nextOffset: offset,
      hasMore: false,
      code: 'NATIVE_BRIDGE_UNAVAILABLE',
      error: 'On-device Android workspace bridge is unavailable in this browser runtime.',
    };
  }

  const discovered = await discoverBaksmaliFiles({
    nativeBridge: params.nativeBridge,
    projectId,
    snapshotId,
    outputDir,
  });
  if (!discovered.ok) {
    return {
      ok: false,
      smaliByDescriptor: {},
      loadedCount: 0,
      totalDiscovered: 0,
      nextOffset: offset,
      hasMore: false,
      code: 'LIST_FAILED',
      error: 'Could not list additional baksmali files from the on-device snapshot.',
    };
  }

  const totalDiscovered = discovered.entries.length;
  const slice = discovered.entries.slice(offset, offset + pageSize);
  const smaliByDescriptor: Record<string, string> = {};
  for (const entry of slice) {
    const content = await readSmaliTextFromNative({
      nativeBridge: params.nativeBridge,
      projectId,
      snapshotId,
      relativePath: entry.relativePath,
      maxFileBytes,
    });
    if (content) {
      smaliByDescriptor[entry.descriptor] = content;
    }
  }
  const loadedCount = Object.keys(smaliByDescriptor).length;
  const nextOffset = Math.min(totalDiscovered, offset + slice.length);
  return {
    ok: true,
    smaliByDescriptor,
    loadedCount,
    totalDiscovered,
    nextOffset,
    hasMore: nextOffset < totalDiscovered,
  };
}

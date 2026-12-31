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
const SAFE_DEX_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}\.dex$/i;
const SAFE_SNAPSHOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SAFE_PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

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
  smaliFileCount?: number;
  apiLevel?: number;
  evidenceType?: string;
  classesRequested?: string[];
  /** Real Smali source text read back from on-device baksmali output files, keyed by class descriptor. */
  smaliByDescriptor?: Record<string, string>;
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
  nativeBridge: NativeApkBuildBridge;
}): Promise<MobileBaksmaliEscalationResult> {
  const projectId = params.projectId.trim();
  const dexFileName = params.dexFileName.trim();
  const snapshotId = (params.snapshotId?.trim() || 'baksmali_auto').slice(0, 80);
  const apiLevel =
    typeof params.apiLevel === 'number' && Number.isSafeInteger(params.apiLevel) && params.apiLevel >= 21 && params.apiLevel <= 36
      ? params.apiLevel
      : 35;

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

  if (params.dexBytes && params.dexBytes.byteLength > 0) {
    const staged = await params.nativeBridge.writeSnapshotFileChunked({
      projectId,
      snapshotId,
      relativePath: dexFileName,
      bytes: params.dexBytes,
    });
    if (!staged.ok) {
      return {
        escalated: false,
        provider: 'js_disassembler',
        reason: 'DEX_STAGE_FAILED',
        note: `Failed to stage ${dexFileName} into app-private snapshot (${staged.code}): ${staged.message}`,
      };
    }
  }

  const safeStem = dexFileName
    .replace(/\.dex$/i, '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(0, 48);
  const outputDirRelativePath = `smali_baksmali/${safeStem}`;
  const cleanClasses = Array.isArray(params.classDescriptors)
    ? Array.from(
        new Set(
          params.classDescriptors
            .map((c) => c.trim())
            .filter((c) => /^L[A-Za-z0-9_/$]+;$/.test(c)),
        ),
      ).slice(0, 64)
    : undefined;

  const dis = await params.nativeBridge.disassembleDex({
    projectId,
    snapshotId,
    inputDexRelativePath: dexFileName,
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
        ? `On-device baksmali did not produce output for ${dexFileName}.`
        : `On-device baksmali failed (${dis.code}): ${dis.message}`,
    };
  }

  const smaliByDescriptor: Record<string, string> = {};
  if (
    cleanClasses &&
    cleanClasses.length > 0 &&
    typeof params.nativeBridge.readBuildTextFile === 'function'
  ) {
    for (const descriptor of cleanClasses.slice(0, 24)) {
      const inner = descriptor.slice(1, -1);
      if (!inner || inner.includes('..') || inner.startsWith('/') || inner.includes('\\')) continue;
      const smaliRelPath = `${dis.data.outputDirRelativePath}/${inner}.smali`;
      const readRes = await params.nativeBridge.readBuildTextFile({
        projectId,
        snapshotId,
        relativePath: smaliRelPath,
      });
      if (readRes.ok && readRes.data.read && readRes.data.content.trim().length > 0) {
        smaliByDescriptor[descriptor] = readRes.data.content;
      }
    }
  }
  const hydratedCount = Object.keys(smaliByDescriptor).length;

  return {
    escalated: true,
    provider: 'native_baksmali',
    reason: 'AUTO_ESCALATED_JS_LIMIT',
    outputDirRelativePath: dis.data.outputDirRelativePath,
    smaliFileCount: dis.data.smaliFileCount,
    apiLevel: dis.data.apiLevel,
    evidenceType: dis.data.evidenceType,
    ...(cleanClasses && cleanClasses.length > 0 ? { classesRequested: cleanClasses } : {}),
    ...(hydratedCount > 0 ? { smaliByDescriptor } : {}),
    note: `Auto-routed ${cleanClasses?.length ? `${cleanClasses.length} class(es)` : dexFileName} to on-device Google baksmali (${dis.data.smaliFileCount} Smali file(s) written to ${dis.data.outputDirRelativePath}${hydratedCount > 0 ? `, ${hydratedCount} hydrated back into viewer` : ''}).`,
  };
}

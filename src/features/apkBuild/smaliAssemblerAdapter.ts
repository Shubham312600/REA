/**
 * Fail-closed Smali assembler adapter contract.
 * Pre-validates Smali sources and independently verifies every emitted DEX binary via verifyDexSet.
 */

import type { ExecutionTarget } from './buildContracts';
import { verifyDexSet, type DexSetVerificationReport } from './dexVerifier';

export interface SmaliSourceFile {
  relativePath: string;
  content: string;
}

export interface SmaliCompilerBackend {
  backendId: string;
  executionTarget: ExecutionTarget;
  isAvailable: () => boolean;
  assemble: (input: {
    projectId: string;
    snapshotId: string;
    sources: readonly SmaliSourceFile[];
  }) => Promise<
    | {
        ok: true;
        dexFiles: readonly { entryName: string; bytes: Uint8Array }[];
        compilerVersion?: string;
      }
    | { ok: false; code: string; message: string }
  >;
}

export function prevalidateSmaliSources(
  sources: readonly SmaliSourceFile[],
): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (sources.length === 0) {
    errors.push('At least one Smali source file is required.');
    return { ok: false, errors };
  }
  for (const file of sources) {
    if (!file.relativePath.toLowerCase().endsWith('.smali')) {
      errors.push(`Non-Smali input rejected: ${file.relativePath}`);
      continue;
    }
    const methodStarts = (file.content.match(/^\s*\.method\b/gm) ?? []).length;
    const methodEnds = (file.content.match(/^\s*\.end method\b/gm) ?? []).length;
    if (methodStarts !== methodEnds) {
      errors.push(`Unbalanced .method/.end method blocks in ${file.relativePath}.`);
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

export async function runSmaliAssembly(input: {
  projectId: string;
  snapshotId: string;
  sources: readonly SmaliSourceFile[];
  backend?: SmaliCompilerBackend | null;
}): Promise<
  | {
      ok: true;
      dexFiles: readonly { entryName: string; bytes: Uint8Array }[];
      verification: DexSetVerificationReport;
      compilerVersion: string | null;
    }
  | {
      ok: false;
      code:
        | 'SMALI_PREVALIDATION_FAILED'
        | 'SMALI_ASSEMBLER_UNAVAILABLE'
        | 'SMALI_ASSEMBLY_FAILED'
        | 'DEX_VERIFICATION_FAILED';
      message: string;
      verification?: DexSetVerificationReport;
    }
> {
  const pre = prevalidateSmaliSources(input.sources);
  if (!pre.ok) {
    return {
      ok: false,
      code: 'SMALI_PREVALIDATION_FAILED',
      message: pre.errors.join(' '),
    };
  }
  if (!input.backend || !input.backend.isAvailable()) {
    return {
      ok: false,
      code: 'SMALI_ASSEMBLER_UNAVAILABLE',
      message: 'No Smali compiler backend is available in this runtime.',
    };
  }
  const assembled = await input.backend.assemble({
    projectId: input.projectId,
    snapshotId: input.snapshotId,
    sources: input.sources,
  });
  if (!assembled.ok) {
    return {
      ok: false,
      code: 'SMALI_ASSEMBLY_FAILED',
      message: assembled.message,
    };
  }
  const verification = await verifyDexSet(assembled.dexFiles);
  if (!verification.ok) {
    return {
      ok: false,
      code: 'DEX_VERIFICATION_FAILED',
      message: 'Assembled DEX output failed independent binary verification.',
      verification,
    };
  }
  return {
    ok: true,
    dexFiles: assembled.dexFiles,
    verification,
    compilerVersion: assembled.compilerVersion ?? null,
  };
}

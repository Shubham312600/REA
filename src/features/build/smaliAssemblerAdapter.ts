/**
 * Smali assembler adapter that pre-validates source files, fails closed when
 * no real compiler backend is attached, and independently verifies emitted DEX binaries.
 */

import { validateArtifactContent } from '../../engines/editorEngine';
import { verifyDexSet, type DexSetVerificationReport } from './dexVerifier';

export interface SmaliSourceUnit {
  relativePath: string;
  content: string;
}

export interface SmaliPrevalidationDiagnostic {
  relativePath: string;
  line: number | null;
  message: string;
}

export interface SmaliCompilerBackend {
  readonly backendId: string;
  readonly executionTarget: 'NATIVE_ANDROID_JVM' | 'OPTIONAL_HOST_WORKER';
  isAvailable(): boolean;
  assemble(request: {
    projectId: string;
    snapshotId: string;
    sources: ReadonlyArray<SmaliSourceUnit>;
  }): Promise<
    | { ok: true; dexFiles: Array<{ entryName: string; bytes: Uint8Array }>; compilerVersion?: string }
    | { ok: false; code: string; message: string }
  >;
}

export type SmaliAssemblyResult =
  | {
      ok: true;
      backendId: string;
      compilerVersion: string | null;
      dexFiles: Array<{ entryName: string; bytes: Uint8Array }>;
      verification: DexSetVerificationReport;
    }
  | {
      ok: false;
      code:
        | 'SMALI_PREVALIDATION_FAILED'
        | 'SMALI_ASSEMBLER_UNAVAILABLE'
        | 'SMALI_BACKEND_FAILED'
        | 'DEX_VERIFICATION_FAILED';
      message: string;
      diagnostics?: SmaliPrevalidationDiagnostic[];
      verification?: DexSetVerificationReport;
    };

export function prevalidateSmaliSources(
  sources: ReadonlyArray<SmaliSourceUnit>,
): { ok: true } | { ok: false; diagnostics: SmaliPrevalidationDiagnostic[] } {
  const diagnostics: SmaliPrevalidationDiagnostic[] = [];

  for (const unit of sources) {
    if (!unit.relativePath.toLowerCase().endsWith('.smali')) {
      diagnostics.push({
        relativePath: unit.relativePath,
        line: null,
        message: 'Only .smali source files are accepted for Smali assembly.',
      });
      continue;
    }
    const result = validateArtifactContent(unit.relativePath, 'SMALI', unit.content);
    for (const issue of result.diagnostics) {
      if (issue.severity === 'ERROR') {
        diagnostics.push({
          relativePath: unit.relativePath,
          line: issue.line,
          message: issue.message,
        });
      }
    }
    const methodStarts = (unit.content.match(/^\s*\.method\b/gm) ?? []).length;
    const methodEnds = (unit.content.match(/^\s*\.end method\b/gm) ?? []).length;
    if (methodStarts !== methodEnds) {
      diagnostics.push({
        relativePath: unit.relativePath,
        line: null,
        message: `Unbalanced .method (${methodStarts}) / .end method (${methodEnds}) directives.`,
      });
    }
  }

  return diagnostics.length === 0 ? { ok: true } : { ok: false, diagnostics };
}

export async function runSmaliAssembly(request: {
  projectId: string;
  snapshotId: string;
  sources: ReadonlyArray<SmaliSourceUnit>;
  backend?: SmaliCompilerBackend | null;
}): Promise<SmaliAssemblyResult> {
  const pre = prevalidateSmaliSources(request.sources);
  if (!pre.ok) {
    return {
      ok: false,
      code: 'SMALI_PREVALIDATION_FAILED',
      message: `Smali pre-validation failed with ${pre.diagnostics.length} error(s).`,
      diagnostics: pre.diagnostics,
    };
  }

  if (!request.backend || !request.backend.isAvailable()) {
    return {
      ok: false,
      code: 'SMALI_ASSEMBLER_UNAVAILABLE',
      message: 'No Smali assembler backend is available in this environment.',
    };
  }

  const emitted = await request.backend.assemble({
    projectId: request.projectId,
    snapshotId: request.snapshotId,
    sources: request.sources,
  });
  if (!emitted.ok) {
    return {
      ok: false,
      code: 'SMALI_BACKEND_FAILED',
      message: emitted.message,
    };
  }

  const verification = await verifyDexSet(emitted.dexFiles);
  if (!verification.ok) {
    return {
      ok: false,
      code: 'DEX_VERIFICATION_FAILED',
      message: 'Emitted DEX binary failed independent checksum/bounds verification.',
      verification,
    };
  }

  return {
    ok: true,
    backendId: request.backend.backendId,
    compilerVersion: emitted.compilerVersion ?? null,
    dexFiles: emitted.dexFiles,
    verification,
  };
}

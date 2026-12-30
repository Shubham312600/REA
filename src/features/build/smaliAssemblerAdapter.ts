import type { BuildExecutionTarget } from './buildContracts';
import { verifyDexSet, type DexSetVerificationResult } from './dexVerifier';

export interface SmaliSourceInput {
  relativePath: string;
  content: string;
}

export interface SmaliPrevalidationResult {
  ok: boolean;
  errors: string[];
  classDescriptors: string[];
}

export interface SmaliCompilerBackend {
  backendId: string;
  executionTarget: BuildExecutionTarget;
  isAvailable: () => boolean;
  assemble: (input: {
    projectId: string;
    snapshotId: string;
    sources: SmaliSourceInput[];
  }) => Promise<
    | { ok: true; dexFiles: Array<{ entryName: string; bytes: Uint8Array }>; compilerVersion?: string }
    | { ok: false; code: string; message: string }
  >;
}

export type SmaliAssemblyResult =
  | {
      ok: true;
      backendId: string;
      executionTarget: BuildExecutionTarget;
      compilerVersion: string | null;
      dexFiles: Array<{ entryName: string; bytes: Uint8Array }>;
      verification: DexSetVerificationResult;
    }
  | {
      ok: false;
      code:
        | 'SMALI_PREVALIDATION_FAILED'
        | 'SMALI_ASSEMBLER_UNAVAILABLE'
        | 'SMALI_ASSEMBLY_FAILED'
        | 'DEX_VERIFICATION_FAILED';
      message: string;
      errors: string[];
      verification?: DexSetVerificationResult;
    };

const CLASS_RE = /^\s*\.class\s+.*?(L[^;\s]+;)/m;
const METHOD_OPEN_RE = /^\s*\.method\b/gm;
const METHOD_CLOSE_RE = /^\s*\.end\s+method\b/gm;

export function prevalidateSmaliSources(sources: SmaliSourceInput[]): SmaliPrevalidationResult {
  const errors: string[] = [];
  const classDescriptors: string[] = [];
  const seenClasses = new Set<string>();

  if (sources.length === 0) {
    return { ok: false, errors: ['At least one .smali source file is required.'], classDescriptors: [] };
  }

  for (const src of sources) {
    if (!src.relativePath.endsWith('.smali')) {
      errors.push(`Non-Smali file rejected: "${src.relativePath}".`);
      continue;
    }
    if (src.relativePath.includes('..') || src.relativePath.startsWith('/') || src.relativePath.includes('\\')) {
      errors.push(`Unsafe Smali source path rejected: "${src.relativePath}".`);
      continue;
    }
    const classMatch = CLASS_RE.exec(src.content);
    if (!classMatch) {
      errors.push(`${src.relativePath}: missing required .class directive.`);
    } else {
      const desc = classMatch[1];
      if (seenClasses.has(desc)) {
        errors.push(`${src.relativePath}: duplicate class descriptor "${desc}".`);
      } else {
        seenClasses.add(desc);
        classDescriptors.push(desc);
      }
    }

    const openCount = (src.content.match(METHOD_OPEN_RE) ?? []).length;
    const closeCount = (src.content.match(METHOD_CLOSE_RE) ?? []).length;
    if (openCount !== closeCount) {
      errors.push(
        `${src.relativePath}: unbalanced .method (${openCount}) / .end method (${closeCount}) directives.`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    classDescriptors,
  };
}

export async function runSmaliAssembly(input: {
  projectId: string;
  snapshotId: string;
  sources: SmaliSourceInput[];
  backend?: SmaliCompilerBackend | null;
}): Promise<SmaliAssemblyResult> {
  const pre = prevalidateSmaliSources(input.sources);
  if (!pre.ok) {
    return {
      ok: false,
      code: 'SMALI_PREVALIDATION_FAILED',
      message: 'Smali pre-validation failed before assembly.',
      errors: pre.errors,
    };
  }

  const backend = input.backend ?? null;
  if (!backend || !backend.isAvailable()) {
    return {
      ok: false,
      code: 'SMALI_ASSEMBLER_UNAVAILABLE',
      message: 'No verified Smali assembler backend is configured on this runtime.',
      errors: ['Attach a verified native or host-worker Smali assembler backend.'],
    };
  }

  const assembled = await backend.assemble({
    projectId: input.projectId,
    snapshotId: input.snapshotId,
    sources: input.sources,
  });

  if (!assembled.ok) {
    return {
      ok: false,
      code: 'SMALI_ASSEMBLY_FAILED',
      message: assembled.message,
      errors: [`${assembled.code}: ${assembled.message}`],
    };
  }

  const verification = await verifyDexSet(assembled.dexFiles);
  if (!verification.ok) {
    const errors = [
      ...verification.setIssues.map((i) => `${i.code}: ${i.message}`),
      ...verification.results.flatMap((r) => r.issues.map((i) => `${i.code}: ${i.message}`)),
    ];
    return {
      ok: false,
      code: 'DEX_VERIFICATION_FAILED',
      message: 'Assembled DEX output failed independent binary verification.',
      errors,
      verification,
    };
  }

  return {
    ok: true,
    backendId: backend.backendId,
    executionTarget: backend.executionTarget,
    compilerVersion: assembled.compilerVersion ?? null,
    dexFiles: assembled.dexFiles,
    verification,
  };
}

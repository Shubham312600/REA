/**
 * Resource linker adapter with XML pre-validation, fail-closed missing-backend
 * handling, and independent validation of emitted AXML and resources.arsc binaries.
 */

import { validateArtifactContent } from '../../engines/editorEngine';
import {
  validateCompiledArscTable,
  validateCompiledBinaryXml,
  type ArscValidationReport,
  type BinaryXmlValidationReport,
} from './binaryXmlValidator';

export interface ResourceXmlSourceUnit {
  relativePath: string;
  content: string;
}

export interface ResourceLinkerDiagnostic {
  relativePath: string;
  line: number | null;
  message: string;
}

export interface ResourceLinkerBackend {
  readonly backendId: string;
  readonly executionTarget: 'NATIVE_ANDROID_NDK' | 'OPTIONAL_HOST_WORKER';
  isAvailable(): boolean;
  compileAndLink(request: {
    projectId: string;
    snapshotId: string;
    xmlSources: ReadonlyArray<ResourceXmlSourceUnit>;
  }): Promise<
    | {
        ok: true;
        compilerVersion?: string;
        artifacts: {
          manifestXmlBytes: Uint8Array;
          resourcesArscBytes: Uint8Array;
          compiledXmlEntries?: Array<{ entryName: string; bytes: Uint8Array }>;
        };
      }
    | { ok: false; code: string; message: string }
  >;
}

export type ResourceLinkerResult =
  | {
      ok: true;
      backendId: string;
      compilerVersion: string | null;
      manifestReport: BinaryXmlValidationReport;
      arscReport: ArscValidationReport;
      xmlReports: BinaryXmlValidationReport[];
      artifacts: {
        manifestXmlBytes: Uint8Array;
        resourcesArscBytes: Uint8Array;
        compiledXmlEntries: Array<{ entryName: string; bytes: Uint8Array }>;
      };
    }
  | {
      ok: false;
      code:
        | 'RESOURCE_PREVALIDATION_FAILED'
        | 'RESOURCE_LINKER_UNAVAILABLE'
        | 'RESOURCE_LINKER_BACKEND_FAILED'
        | 'BINARY_RESOURCE_VERIFICATION_FAILED';
      message: string;
      diagnostics?: ResourceLinkerDiagnostic[];
      manifestReport?: BinaryXmlValidationReport;
      arscReport?: ArscValidationReport;
      xmlReports?: BinaryXmlValidationReport[];
    };

export function prevalidateResourceXmlSources(
  sources: ReadonlyArray<ResourceXmlSourceUnit>,
): { ok: true } | { ok: false; diagnostics: ResourceLinkerDiagnostic[] } {
  const diagnostics: ResourceLinkerDiagnostic[] = [];
  for (const unit of sources) {
    if (!unit.relativePath.toLowerCase().endsWith('.xml')) {
      diagnostics.push({
        relativePath: unit.relativePath,
        line: null,
        message: 'Only .xml files are valid resource linker inputs.',
      });
      continue;
    }
    const result = validateArtifactContent(unit.relativePath, 'DECODED_XML', unit.content);
    for (const issue of result.diagnostics) {
      if (issue.severity === 'ERROR') {
        diagnostics.push({
          relativePath: unit.relativePath,
          line: issue.line,
          message: issue.message,
        });
      }
    }
  }
  return diagnostics.length === 0 ? { ok: true } : { ok: false, diagnostics };
}

export async function runResourceCompileAndLink(request: {
  projectId: string;
  snapshotId: string;
  xmlSources: ReadonlyArray<ResourceXmlSourceUnit>;
  backend?: ResourceLinkerBackend | null;
}): Promise<ResourceLinkerResult> {
  const pre = prevalidateResourceXmlSources(request.xmlSources);
  if (!pre.ok) {
    return {
      ok: false,
      code: 'RESOURCE_PREVALIDATION_FAILED',
      message: `Resource XML pre-validation failed (${pre.diagnostics.length} error(s)).`,
      diagnostics: pre.diagnostics,
    };
  }

  if (!request.backend || !request.backend.isAvailable()) {
    return {
      ok: false,
      code: 'RESOURCE_LINKER_UNAVAILABLE',
      message: 'No resource compiler/linker backend (e.g. aapt2) is available in this environment.',
    };
  }

  const emitted = await request.backend.compileAndLink({
    projectId: request.projectId,
    snapshotId: request.snapshotId,
    xmlSources: request.xmlSources,
  });
  if (!emitted.ok) {
    return {
      ok: false,
      code: 'RESOURCE_LINKER_BACKEND_FAILED',
      message: emitted.message,
    };
  }

  const manifestReport = validateCompiledBinaryXml(
    emitted.artifacts.manifestXmlBytes,
    'AndroidManifest.xml',
  );
  const arscReport = validateCompiledArscTable(
    emitted.artifacts.resourcesArscBytes,
    'resources.arsc',
  );
  const compiledXmlEntries = emitted.artifacts.compiledXmlEntries ?? [];
  const xmlReports = compiledXmlEntries.map((entry) =>
    validateCompiledBinaryXml(entry.bytes, entry.entryName),
  );

  if (!manifestReport.ok || !arscReport.ok || xmlReports.some((r) => !r.ok)) {
    return {
      ok: false,
      code: 'BINARY_RESOURCE_VERIFICATION_FAILED',
      message: 'Compiled AXML or resources.arsc output failed independent binary verification.',
      manifestReport,
      arscReport,
      xmlReports,
    };
  }

  return {
    ok: true,
    backendId: request.backend.backendId,
    compilerVersion: emitted.compilerVersion ?? null,
    manifestReport,
    arscReport,
    xmlReports,
    artifacts: {
      manifestXmlBytes: emitted.artifacts.manifestXmlBytes,
      resourcesArscBytes: emitted.artifacts.resourcesArscBytes,
      compiledXmlEntries,
    },
  };
}

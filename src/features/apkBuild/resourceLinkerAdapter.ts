/**
 * Fail-closed resource compile & link adapter contract.
 * Independently validates emitted AndroidManifest.xml, resources.arsc, and compiled XML entries.
 */

import type { ExecutionTarget } from './buildContracts';
import {
  validateCompiledArscTable,
  validateCompiledBinaryXml,
  type ArscValidationReport,
  type BinaryXmlValidationReport,
} from './binaryXmlValidator';

export interface ResourceXmlSource {
  relativePath: string;
  content: string;
}

export interface ResourceLinkerBackend {
  backendId: string;
  executionTarget: ExecutionTarget;
  isAvailable: () => boolean;
  compileAndLink: (input: {
    projectId: string;
    snapshotId: string;
    xmlSources: readonly ResourceXmlSource[];
  }) => Promise<
    | {
        ok: true;
        artifacts: {
          manifestXmlBytes: Uint8Array;
          resourcesArscBytes: Uint8Array;
          compiledXmlEntries?: readonly { entryName: string; bytes: Uint8Array }[];
        };
      }
    | { ok: false; code: string; message: string }
  >;
}

function hasBalancedXmlTags(xml: string): boolean {
  const stack: string[] = [];
  const withoutComments = xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '');
  const tagRegex = /<\/?([A-Za-z_][A-Za-z0-9_.:-]*)(\s[^<>]*?)?(\/?)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(withoutComments)) !== null) {
    const raw = match[0]!;
    const tag = match[1]!;
    const selfClosing = match[3] === '/';
    if (raw.startsWith('</')) {
      const top = stack.pop();
      if (top !== tag) return false;
    } else if (!selfClosing) {
      stack.push(tag);
    }
  }
  return stack.length === 0;
}

export function prevalidateResourceXmlSources(
  xmlSources: readonly ResourceXmlSource[],
): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (xmlSources.length === 0) {
    errors.push('At least one XML resource file is required.');
    return { ok: false, errors };
  }
  for (const src of xmlSources) {
    if (!src.relativePath.toLowerCase().endsWith('.xml')) {
      errors.push(`Non-XML resource input rejected: ${src.relativePath}`);
      continue;
    }
    if (!hasBalancedXmlTags(src.content)) {
      errors.push(`Malformed or unbalanced XML tags in ${src.relativePath}.`);
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

export async function runResourceCompileAndLink(input: {
  projectId: string;
  snapshotId: string;
  xmlSources: readonly ResourceXmlSource[];
  backend?: ResourceLinkerBackend | null;
}): Promise<
  | {
      ok: true;
      manifestReport: BinaryXmlValidationReport;
      arscReport: ArscValidationReport;
      xmlReports: BinaryXmlValidationReport[];
      artifacts: {
        manifestXmlBytes: Uint8Array;
        resourcesArscBytes: Uint8Array;
        compiledXmlEntries: readonly { entryName: string; bytes: Uint8Array }[];
      };
    }
  | {
      ok: false;
      code:
        | 'RESOURCE_PREVALIDATION_FAILED'
        | 'RESOURCE_LINKER_UNAVAILABLE'
        | 'RESOURCE_LINK_FAILED'
        | 'BINARY_RESOURCE_VERIFICATION_FAILED';
      message: string;
      manifestReport?: BinaryXmlValidationReport;
      arscReport?: ArscValidationReport;
      xmlReports?: BinaryXmlValidationReport[];
    }
> {
  const pre = prevalidateResourceXmlSources(input.xmlSources);
  if (!pre.ok) {
    return {
      ok: false,
      code: 'RESOURCE_PREVALIDATION_FAILED',
      message: pre.errors.join(' '),
    };
  }
  if (!input.backend || !input.backend.isAvailable()) {
    return {
      ok: false,
      code: 'RESOURCE_LINKER_UNAVAILABLE',
      message: 'No AAPT2/resource linker backend is available in this runtime.',
    };
  }

  const linked = await input.backend.compileAndLink({
    projectId: input.projectId,
    snapshotId: input.snapshotId,
    xmlSources: input.xmlSources,
  });
  if (!linked.ok) {
    return {
      ok: false,
      code: 'RESOURCE_LINK_FAILED',
      message: linked.message,
    };
  }

  const manifestReport = validateCompiledBinaryXml(
    linked.artifacts.manifestXmlBytes,
    'AndroidManifest.xml',
  );
  const arscReport = validateCompiledArscTable(
    linked.artifacts.resourcesArscBytes,
    'resources.arsc',
  );
  const compiledXmlEntries = linked.artifacts.compiledXmlEntries ?? [];
  const xmlReports = compiledXmlEntries.map((entry) =>
    validateCompiledBinaryXml(entry.bytes, entry.entryName),
  );

  if (!manifestReport.ok || !arscReport.ok || xmlReports.some((r) => !r.ok)) {
    return {
      ok: false,
      code: 'BINARY_RESOURCE_VERIFICATION_FAILED',
      message: 'Compiled binary resources failed independent structural verification.',
      manifestReport,
      arscReport,
      xmlReports,
    };
  }

  return {
    ok: true,
    manifestReport,
    arscReport,
    xmlReports,
    artifacts: {
      manifestXmlBytes: linked.artifacts.manifestXmlBytes,
      resourcesArscBytes: linked.artifacts.resourcesArscBytes,
      compiledXmlEntries,
    },
  };
}

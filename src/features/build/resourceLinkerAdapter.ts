import type { BuildExecutionTarget } from './buildContracts';
import {
  validateCompiledArscTable,
  validateCompiledBinaryXml,
  type ArscValidationResult,
  type BinaryXmlValidationResult,
} from './binaryXmlValidator';

export interface ResourceXmlSourceInput {
  relativePath: string;
  content: string;
}

export interface ResourcePrevalidationResult {
  ok: boolean;
  errors: string[];
}

export interface ResourceLinkerBackend {
  backendId: string;
  executionTarget: BuildExecutionTarget;
  isAvailable: () => boolean;
  compileAndLink: (input: {
    projectId: string;
    snapshotId: string;
    xmlSources: ResourceXmlSourceInput[];
  }) => Promise<
    | {
        ok: true;
        artifacts: {
          manifestXmlBytes: Uint8Array;
          resourcesArscBytes: Uint8Array;
          compiledXmlEntries?: Array<{ entryName: string; bytes: Uint8Array }>;
        };
      }
    | { ok: false; code: string; message: string }
  >;
}

export type ResourceLinkResult =
  | {
      ok: true;
      backendId: string;
      executionTarget: BuildExecutionTarget;
      manifestXmlBytes: Uint8Array;
      resourcesArscBytes: Uint8Array;
      compiledXmlEntries: Array<{ entryName: string; bytes: Uint8Array }>;
      manifestReport: BinaryXmlValidationResult;
      arscReport: ArscValidationResult;
      xmlReports: BinaryXmlValidationResult[];
    }
  | {
      ok: false;
      code:
        | 'RESOURCE_PREVALIDATION_FAILED'
        | 'RESOURCE_LINKER_UNAVAILABLE'
        | 'RESOURCE_LINK_FAILED'
        | 'BINARY_RESOURCE_VERIFICATION_FAILED';
      message: string;
      errors: string[];
    };

function hasBalancedXmlTags(xml: string): string | null {
  const cleaned = xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const stack: string[] = [];
  const tagRe = /<\/?([A-Za-z_][A-Za-z0-9_.:-]*)(?:\s[^<>]*?)?(\/?)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(cleaned)) !== null) {
    const raw = match[0];
    const name = match[1];
    const selfClosing = match[2] === '/';
    if (selfClosing) continue;
    if (raw.startsWith('</')) {
      const top = stack.pop();
      if (top !== name) {
        return `Mismatched closing tag </${name}> (expected </${top ?? 'none'}>).`;
      }
    } else {
      stack.push(name);
    }
  }
  if (stack.length > 0) {
    return `Unclosed XML tag(s): ${stack.join(', ')}.`;
  }
  return null;
}

export function prevalidateResourceXmlSources(
  xmlSources: ResourceXmlSourceInput[],
): ResourcePrevalidationResult {
  const errors: string[] = [];
  if (xmlSources.length === 0) {
    return { ok: false, errors: ['At least one XML resource source is required.'] };
  }

  for (const src of xmlSources) {
    if (!src.relativePath.endsWith('.xml')) {
      errors.push(`Non-XML resource source rejected: "${src.relativePath}".`);
      continue;
    }
    if (src.relativePath.includes('..') || src.relativePath.startsWith('/') || src.relativePath.includes('\\')) {
      errors.push(`Unsafe resource path rejected: "${src.relativePath}".`);
      continue;
    }
    const xmlError = hasBalancedXmlTags(src.content);
    if (xmlError) {
      errors.push(`${src.relativePath}: ${xmlError}`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export async function runResourceCompileAndLink(input: {
  projectId: string;
  snapshotId: string;
  xmlSources: ResourceXmlSourceInput[];
  backend?: ResourceLinkerBackend | null;
}): Promise<ResourceLinkResult> {
  const pre = prevalidateResourceXmlSources(input.xmlSources);
  if (!pre.ok) {
    return {
      ok: false,
      code: 'RESOURCE_PREVALIDATION_FAILED',
      message: 'Resource XML pre-validation failed.',
      errors: pre.errors,
    };
  }

  const backend = input.backend ?? null;
  if (!backend || !backend.isAvailable()) {
    return {
      ok: false,
      code: 'RESOURCE_LINKER_UNAVAILABLE',
      message: 'No verified resource compiler/linker backend (e.g. aapt2) is configured on this runtime.',
      errors: ['Attach a verified native or host-worker aapt2 backend.'],
    };
  }

  const linked = await backend.compileAndLink({
    projectId: input.projectId,
    snapshotId: input.snapshotId,
    xmlSources: input.xmlSources,
  });

  if (!linked.ok) {
    return {
      ok: false,
      code: 'RESOURCE_LINK_FAILED',
      message: linked.message,
      errors: [`${linked.code}: ${linked.message}`],
    };
  }

  const compiledXmlEntries = linked.artifacts.compiledXmlEntries ?? [];
  const manifestReport = validateCompiledBinaryXml(
    linked.artifacts.manifestXmlBytes,
    'AndroidManifest.xml',
  );
  const arscReport = validateCompiledArscTable(
    linked.artifacts.resourcesArscBytes,
    'resources.arsc',
  );
  const xmlReports = compiledXmlEntries.map((entry) =>
    validateCompiledBinaryXml(entry.bytes, entry.entryName),
  );

  const errors = [
    ...manifestReport.issues.map((i) => `${i.entryName}: ${i.code} - ${i.message}`),
    ...arscReport.issues.map((i) => `${i.entryName}: ${i.code} - ${i.message}`),
    ...xmlReports.flatMap((r) => r.issues.map((i) => `${i.entryName}: ${i.code} - ${i.message}`)),
  ];

  if (!manifestReport.ok || !arscReport.ok || xmlReports.some((r) => !r.ok)) {
    return {
      ok: false,
      code: 'BINARY_RESOURCE_VERIFICATION_FAILED',
      message: 'Compiled binary XML / ARSC output failed independent verification.',
      errors,
    };
  }

  return {
    ok: true,
    backendId: backend.backendId,
    executionTarget: backend.executionTarget,
    manifestXmlBytes: linked.artifacts.manifestXmlBytes,
    resourcesArscBytes: linked.artifacts.resourcesArscBytes,
    compiledXmlEntries,
    manifestReport,
    arscReport,
    xmlReports,
  };
}

import type {
  ArtifactEditCapability,
  ChangeImpactReport,
  DecompilerProjectData,
  DiffLine,
  EditableArtifactFormat,
  EditorDiagnostic,
  EditorToPreviewChangeEvent,
  EditorTransactionError,
  EditorTransactionInput,
  EditorTransactionResult,
  EditorValidationResult,
  EditorValidationStatus,
  ImpactDependencyItem,
  DecodedManifestOverview,
  RevisionChangeType,
  WorkingCopyDraft,
  WorkingCopyRevision,
} from '../core/models';
import { createSecurityLimitsFromPreset, validateSafeArchivePath } from '../core/security';

export const DEFAULT_MAX_EDIT_BYTES = 2 * 1024 * 1024; // 2 MB cap per editable file
export const MAX_DIFF_LINES_FOR_LCS = 1200;

export const EDITOR_VALIDATORS = {
  XML: { id: 'builtin-xml-validator', version: '1.0.0' },
  JSON: { id: 'builtin-json-validator', version: '1.0.0' },
  TEXT: { id: 'builtin-text-validator', version: '1.0.0' },
  SMALI: { id: 'builtin-smali-validator', version: '1.0.0' },
} as const;

export const EDIT_CAPABILITY_MATRIX: Record<EditableArtifactFormat, ArtifactEditCapability> = {
  DECODED_XML: {
    format: 'DECODED_XML',
    supportLevel: 'EDITABLE',
    canSave: true,
    label: 'Decoded XML',
    reason: 'Well-formed XML editing supported with working-copy revisioning and Android resource reference checks. Binary AXML re-encoding is handled in Part 14.',
    validatorId: EDITOR_VALIDATORS.XML.id,
    validatorVersion: EDITOR_VALIDATORS.XML.version,
    writeBackPath: 'Working copy XML revision (Part 14 rebuild encodes to binary AXML)',
  },
  TEXT_RESOURCE: {
    format: 'TEXT_RESOURCE',
    supportLevel: 'EDITABLE',
    canSave: true,
    label: 'Text Resource / Asset',
    reason: 'UTF-8 text resource editing supported (JSON, TXT, properties, config, HTML, CSS, JS, Markdown) with encoding and size validation.',
    validatorId: EDITOR_VALIDATORS.TEXT.id,
    validatorVersion: EDITOR_VALIDATORS.TEXT.version,
    writeBackPath: 'Working copy UTF-8 text revision',
  },
  SMALI: {
    format: 'SMALI',
    supportLevel: 'EDITABLE',
    canSave: true,
    label: 'Smali Source',
    reason: 'Controlled Smali text editing with structural syntax validation (.class, .method, registers, descriptors, opcodes). Binary DEX reassembly requires Part 14.',
    validatorId: EDITOR_VALIDATORS.SMALI.id,
    validatorVersion: EDITOR_VALIDATORS.SMALI.version,
    writeBackPath: 'Working copy Smali revision (Part 14 rebuild assembles into DEX)',
  },
  JAVA_LIKE_RECONSTRUCTED: {
    format: 'JAVA_LIKE_RECONSTRUCTED',
    supportLevel: 'READ_ONLY',
    canSave: false,
    label: 'Reconstructed Java-like (Read-Only)',
    reason: 'Reconstructed decompiled output is lossy and non-compilable source. Editing and saving it as Java is disabled to prevent false modification confidence. Switch to Smali to edit bytecode instructions.',
    validatorId: null,
    validatorVersion: null,
    writeBackPath: null,
  },
  BINARY_RESOURCE_TABLE: {
    format: 'BINARY_RESOURCE_TABLE',
    supportLevel: 'READ_ONLY',
    canSave: false,
    label: 'Binary Resource Table (Read-Only)',
    reason: 'Compiled resources.arsc is a binary container without safe direct text write-back. Edit decoded XML resource documents instead.',
    validatorId: null,
    validatorVersion: null,
    writeBackPath: null,
  },
  COMPILED_DEX: {
    format: 'COMPILED_DEX',
    supportLevel: 'READ_ONLY',
    canSave: false,
    label: 'Compiled DEX Bytecode (Read-Only)',
    reason: 'Raw .dex bytecode binaries cannot be edited directly as text. Inspect or edit reconstructed Smali representations instead.',
    validatorId: null,
    validatorVersion: null,
    writeBackPath: null,
  },
  NATIVE_LIBRARY: {
    format: 'NATIVE_LIBRARY',
    supportLevel: 'READ_ONLY',
    canSave: false,
    label: 'Native Shared Library (Read-Only)',
    reason: 'ELF native libraries (.so) are compiled machine code and strictly read-only. Extracted native binaries are never executed or patched here.',
    validatorId: null,
    validatorVersion: null,
    writeBackPath: null,
  },
  SIGNING_META: {
    format: 'SIGNING_META',
    supportLevel: 'READ_ONLY',
    canSave: false,
    label: 'Signing Metadata (Read-Only)',
    reason: 'META-INF signatures, certificates, and digests reflect the immutable original APK signature. Re-signing is deferred to Part 14.',
    validatorId: null,
    validatorVersion: null,
    writeBackPath: null,
  },
  BINARY_OR_UNKNOWN: {
    format: 'BINARY_OR_UNKNOWN',
    supportLevel: 'READ_ONLY',
    canSave: false,
    label: 'Binary / Unsupported Format (Read-Only)',
    reason: 'No safe write-back serializer or validator is defined for this file type. Opening in read-only mode to avoid corrupting package data.',
    validatorId: null,
    validatorVersion: null,
    writeBackPath: null,
  },
};

const TEXT_EXTENSIONS = new Set([
  'txt', 'json', 'properties', 'cfg', 'conf', 'ini', 'yaml', 'yml', 'csv', 'tsv',
  'md', 'html', 'htm', 'css', 'js', 'mjs', 'svg', 'pro', 'gitignore', 'version',
]);

export function detectArtifactFormat(
  path: string,
  explicitFormat?: EditableArtifactFormat,
): EditableArtifactFormat {
  if (explicitFormat) return explicitFormat;
  const lower = path.toLowerCase();

  if (lower.startsWith('meta-inf/') && (
    lower.endsWith('.rsa') ||
    lower.endsWith('.dsa') ||
    lower.endsWith('.ec') ||
    lower.endsWith('.sf') ||
    lower.endsWith('manifest.mf')
  )) {
    return 'SIGNING_META';
  }
  if (lower.endsWith('.arsc')) return 'BINARY_RESOURCE_TABLE';
  if (lower.endsWith('.dex')) return 'COMPILED_DEX';
  if (lower.endsWith('.so') || lower.endsWith('.a') || lower.endsWith('.dll')) return 'NATIVE_LIBRARY';
  if (lower.endsWith('.smali')) return 'SMALI';
  if (lower.endsWith('.java')) return 'JAVA_LIKE_RECONSTRUCTED';
  if (lower.endsWith('.xml')) return 'DECODED_XML';

  const lastDot = lower.lastIndexOf('.');
  if (lastDot >= 0) {
    const ext = lower.slice(lastDot + 1);
    if (TEXT_EXTENSIONS.has(ext)) return 'TEXT_RESOURCE';
  }
  if (lower.startsWith('assets/') && !/\.(png|jpg|jpeg|webp|gif|bmp|mp3|wav|ogg|mp4|webm|ttf|otf|woff2?|zip|gz|bin|db|sqlite|so)$/i.test(lower)) {
    return 'TEXT_RESOURCE';
  }
  return 'BINARY_OR_UNKNOWN';
}

export function getArtifactEditCapability(
  path: string,
  explicitFormat?: EditableArtifactFormat,
): ArtifactEditCapability {
  const format = detectArtifactFormat(path, explicitFormat);
  const base = EDIT_CAPABILITY_MATRIX[format];
  if (format === 'TEXT_RESOURCE' && path.toLowerCase().endsWith('.json')) {
    return {
      ...base,
      label: 'JSON Resource / Asset',
      validatorId: EDITOR_VALIDATORS.JSON.id,
      validatorVersion: EDITOR_VALIDATORS.JSON.version,
    };
  }
  return base;
}

export function assertSafeEditorPath(
  untrustedPath: string,
  maxEntryPathLength = 512,
): { ok: true; normalizedPath: string } | { ok: false; message: string; code: string } {
  if (!untrustedPath || untrustedPath.includes('\0')) {
    return {
      ok: false,
      code: 'PATH_CONTROL_CHAR',
      message: 'Path is empty or contains a forbidden null byte.',
    };
  }
  const limits = {
    ...createSecurityLimitsFromPreset('STANDARD'),
    maxEntryPathLength,
  };
  const result = validateSafeArchivePath(untrustedPath, limits);
  if (!result.ok) {
    return {
      ok: false,
      code: 'PATH_REJECTED',
      message: result.error.userMessage,
    };
  }
  // Extra guard against encoded traversal or symlink-style markers
  if (/%2e%2e/i.test(result.normalizedPath) || /%2f/i.test(result.normalizedPath) || /%5c/i.test(result.normalizedPath)) {
    return {
      ok: false,
      code: 'PATH_ENCODED_TRAVERSAL',
      message: 'Percent-encoded path traversal sequences are not permitted.',
    };
  }
  return { ok: true, normalizedPath: result.normalizedPath };
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export async function computeSha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    const hashBuffer = await subtle.digest('SHA-256', bytes);
    const view = new Uint8Array(hashBuffer);
    let hex = '';
    for (let i = 0; i < view.length; i++) {
      hex += view[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  throw new Error('Web Crypto SHA-256 is unavailable in this runtime.');
}

function detectLineEnding(text: string): EditorValidationResult['lineEnding'] {
  const hasCrlf = text.includes('\r\n');
  const stripped = text.replace(/\r\n/g, '');
  const hasLf = stripped.includes('\n');
  if (hasCrlf && hasLf) return 'MIXED';
  if (hasCrlf) return 'CRLF';
  if (hasLf) return 'LF';
  return 'NONE';
}

function makeDiag(
  idx: number,
  severity: EditorDiagnostic['severity'],
  code: string,
  message: string,
  line: number | null,
  column: number | null,
  explanation: string,
  repairHint?: string,
): EditorDiagnostic {
  return {
    id: `${code}-${idx}-${line ?? 0}-${column ?? 0}`,
    severity,
    code,
    message,
    line,
    column,
    explanation,
    repairHint,
  };
}

function offsetToLineCol(text: string, offset: number): { line: number; column: number } {
  const safeOffset = Math.max(0, Math.min(text.length, offset));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < safeOffset; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lastNl = i;
    }
  }
  return { line, column: safeOffset - lastNl };
}

function validateEncodingAndSize(
  text: string,
  maxBytes: number,
  diagnostics: EditorDiagnostic[],
): { byteSize: number; encoding: 'UTF-8' | 'UTF-8_WITH_ISSUES'; lineEnding: EditorValidationResult['lineEnding'] } {
  const byteSize = utf8ByteLength(text);
  let encoding: 'UTF-8' | 'UTF-8_WITH_ISSUES' = 'UTF-8';
  const lineEnding = detectLineEnding(text);

  if (byteSize > maxBytes) {
    diagnostics.push(makeDiag(
      diagnostics.length + 1,
      'ERROR',
      'SIZE_LIMIT_EXCEEDED',
      `File size (${byteSize.toLocaleString()} bytes) exceeds editor limit (${maxBytes.toLocaleString()} bytes).`,
      null,
      null,
      'Oversized files are blocked to protect browser responsiveness and atomic storage limits.',
      'Reduce the edit size or keep large assets as read-only.',
    ));
  }

  const nullIdx = text.indexOf('\0');
  if (nullIdx >= 0) {
    encoding = 'UTF-8_WITH_ISSUES';
    const pos = offsetToLineCol(text, nullIdx);
    diagnostics.push(makeDiag(
      diagnostics.length + 1,
      'ERROR',
      'ENCODING_NULL_BYTE',
      'Null byte (U+0000) detected in text content.',
      pos.line,
      pos.column,
      'Null bytes indicate binary data or corrupted text encoding and cannot be safely written back to XML, text, or Smali files.',
      'Remove the null character or verify this file is genuinely UTF-8 text.',
    ));
  }

  const repIdx = text.indexOf('\uFFFD');
  if (repIdx >= 0) {
    encoding = 'UTF-8_WITH_ISSUES';
    const pos = offsetToLineCol(text, repIdx);
    diagnostics.push(makeDiag(
      diagnostics.length + 1,
      'WARN',
      'ENCODING_REPLACEMENT_CHAR',
      'Unicode replacement character (U+FFFD) found.',
      pos.line,
      pos.column,
      'This character often appears when non-UTF-8 bytes were decoded lossily.',
      'Verify original character encoding before applying changes in Part 14.',
    ));
  }

  if (lineEnding === 'MIXED') {
    diagnostics.push(makeDiag(
      diagnostics.length + 1,
      'INFO',
      'MIXED_LINE_ENDINGS',
      'Document mixes LF and CRLF line endings.',
      null,
      null,
      'Mixed line endings are preserved verbatim (no silent normalization on save) but may cause noisy diffs.',
    ));
  }

  return { byteSize, encoding, lineEnding };
}

/**
 * Pure TypeScript XML well-formedness validator (works identically in Node tests and browser).
 */
function validateXmlPure(
  xml: string,
  path: string,
  knownResourceIds: Set<string> | undefined,
  diagnostics: EditorDiagnostic[],
): void {
  const trimmed = xml.trim();
  if (trimmed.length === 0) {
    diagnostics.push(makeDiag(
      diagnostics.length + 1,
      'ERROR',
      'XML_EMPTY',
      'XML document is empty.',
      1,
      1,
      'Every Android XML file must contain exactly one root element.',
      'Restore a valid root element such as <resources> or <manifest>.',
    ));
    return;
  }

  const stack: { tag: string; line: number; col: number }[] = [];
  let rootCount = 0;
  let i = 0;
  const n = xml.length;

  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) {
        const pos = offsetToLineCol(xml, lt);
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'XML_UNCLOSED_COMMENT',
          'Unclosed XML comment.',
          pos.line,
          pos.column,
          'A comment opened with <!-- must terminate with -->.',
          'Add --> to close the comment.',
        ));
        return;
      }
      i = end + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) {
        const pos = offsetToLineCol(xml, lt);
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'XML_UNCLOSED_PI',
          'Unclosed XML processing instruction.',
          pos.line,
          pos.column,
          'Processing instructions like <?xml ... ?> must end with ?>.',
          'Add ?> at the end of the declaration.',
        ));
        return;
      }
      i = end + 2;
      continue;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) {
        const pos = offsetToLineCol(xml, lt);
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'XML_UNCLOSED_CDATA',
          'Unclosed CDATA section.',
          pos.line,
          pos.column,
          'CDATA sections opened with <![CDATA[ must close with ]]>.',
        ));
        return;
      }
      i = end + 3;
      continue;
    }

    if (xml.startsWith('<!DOCTYPE', lt)) {
      const end = xml.indexOf('>', lt + 9);
      if (end === -1) {
        const pos = offsetToLineCol(xml, lt);
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'XML_UNCLOSED_DOCTYPE',
          'Unclosed DOCTYPE declaration.',
          pos.line,
          pos.column,
          'DOCTYPE declarations must terminate with >.',
        ));
        return;
      }
      i = end + 1;
      continue;
    }

    // Scan tag until '>' respecting quotes
    let j = lt + 1;
    let quote: string | null = null;
    while (j < n) {
      const ch = xml[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      } else if (ch === '<') {
        const pos = offsetToLineCol(xml, j);
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'XML_UNEXPECTED_LT',
          'Unexpected "<" inside tag before previous tag was closed.',
          pos.line,
          pos.column,
          'XML tags cannot contain unescaped "<" characters inside attributes or tag headers.',
          'Close the previous tag with ">" or escape "<" as &lt;.',
        ));
        return;
      }
      j++;
    }

    if (quote) {
      const pos = offsetToLineCol(xml, lt);
      diagnostics.push(makeDiag(
        diagnostics.length + 1,
        'ERROR',
        'XML_UNCLOSED_QUOTE',
        'Unclosed attribute quote inside XML tag.',
        pos.line,
        pos.column,
        'All XML attribute values must be enclosed in matching single or double quotes.',
        'Add the missing closing quote.',
      ));
      return;
    }

    if (j >= n) {
      const pos = offsetToLineCol(xml, lt);
      diagnostics.push(makeDiag(
        diagnostics.length + 1,
        'ERROR',
        'XML_UNCLOSED_TAG',
        'Tag is missing closing ">".',
        pos.line,
        pos.column,
        'Reached end of document while parsing an XML tag.',
        'Add ">" to close the tag.',
      ));
      return;
    }

    const rawTag = xml.slice(lt + 1, j).trim();
    const pos = offsetToLineCol(xml, lt);

    if (rawTag.length === 0) {
      diagnostics.push(makeDiag(
        diagnostics.length + 1,
        'ERROR',
        'XML_EMPTY_TAG',
        'Empty XML tag "<>".',
        pos.line,
        pos.column,
        'Tag names must start with a letter, underscore, or colon.',
      ));
      return;
    }

    // Closing tag
    if (rawTag.startsWith('/')) {
      const closeName = rawTag.slice(1).trim();
      if (!/^[A-Za-z_][\w.:-]*$/.test(closeName)) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'XML_BAD_CLOSE_TAG',
          `Invalid closing tag name "</${closeName}>".`,
          pos.line,
          pos.column,
          'Closing tag names must match a valid XML identifier.',
        ));
        return;
      }
      if (stack.length === 0) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'XML_EXTRA_CLOSE_TAG',
          `Unexpected closing tag "</${closeName}>" with no matching open tag.`,
          pos.line,
          pos.column,
          'Every closing tag must match an open element on the stack.',
          `Remove "</${closeName}>" or add an opening "<${closeName}>" tag.`,
        ));
        return;
      }
      const top = stack.pop()!;
      if (top.tag !== closeName) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'XML_MISMATCHED_TAG',
          `Mismatched closing tag "</${closeName}>"; expected "</${top.tag}>" (opened at line ${top.line}).`,
          pos.line,
          pos.column,
          `XML elements must be strictly nested. <${top.tag}> at line ${top.line}:${top.col} was not closed before </${closeName}>.`,
          `Change "</${closeName}>" to "</${top.tag}>" or close <${top.tag}> first.`,
        ));
        return;
      }
      i = j + 1;
      continue;
    }

    // Opening or self-closing tag
    const selfClosing = rawTag.endsWith('/');
    const header = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const tagMatch = /^([A-Za-z_][\w.:-]*)([\s\S]*)$/.exec(header);
    if (!tagMatch) {
      diagnostics.push(makeDiag(
        diagnostics.length + 1,
        'ERROR',
        'XML_BAD_TAG_NAME',
        `Invalid XML tag header "<${header.slice(0, 32)}>".`,
        pos.line,
        pos.column,
        'Element names must start with a letter or underscore.',
      ));
      return;
    }

    const tagName = tagMatch[1];
    const attrBlob = tagMatch[2];
    if (stack.length === 0) rootCount++;
    if (rootCount > 1) {
      diagnostics.push(makeDiag(
        diagnostics.length + 1,
        'ERROR',
        'XML_MULTIPLE_ROOTS',
        `Multiple root elements detected ("<${tagName}>").`,
        pos.line,
        pos.column,
        'Well-formed XML documents may only have one top-level root element.',
        'Wrap sibling elements inside a single root container.',
      ));
      return;
    }

    // Validate attributes and check duplicates & @type/name references
    const seenAttrs = new Set<string>();
    const attrRegex = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let attrOffset = 0;
    let m: RegExpExecArray | null;
    while ((m = attrRegex.exec(attrBlob)) !== null) {
      const gap = attrBlob.slice(attrOffset, m.index).trim();
      if (gap.length > 0) {
        const gPos = offsetToLineCol(xml, lt + 1 + tagName.length + attrOffset);
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'XML_MALFORMED_ATTR',
          `Malformed attribute syntax near "${gap.slice(0, 24)}".`,
          gPos.line,
          gPos.column,
          'Every XML attribute must use the form name="value" with whitespace separating attributes.',
          'Check for missing "=" signs, stray tokens, or unquoted attribute values.',
        ));
        return;
      }
      attrOffset = m.index + m[0].length;
      const attrName = m[1];
      const attrValue = m[2] ?? m[3] ?? '';
      const aPos = offsetToLineCol(xml, lt + 1 + tagName.length + m.index);

      if (seenAttrs.has(attrName)) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'XML_DUPLICATE_ATTR',
          `Duplicate attribute "${attrName}" on <${tagName}>.`,
          aPos.line,
          aPos.column,
          'XML elements cannot define the same attribute name more than once.',
          `Remove or merge the duplicate "${attrName}" attribute.`,
        ));
      } else {
        seenAttrs.add(attrName);
      }

      // Android manifest sanity checks
      if (path.toLowerCase().endsWith('androidmanifest.xml') && attrName === 'package' && attrValue.trim() === '') {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'MANIFEST_EMPTY_PACKAGE',
          'Manifest package attribute cannot be empty.',
          aPos.line,
          aPos.column,
          'AndroidManifest.xml requires a non-empty Java-style package name.',
        ));
      }

      // Check local @type/name references if resource index is available
      const refMatch = /^@(string|color|drawable|layout|dimen|style|id|integer|bool|array|mipmap|xml)\/([A-Za-z0-9_.]+)$/.exec(attrValue.trim());
      if (refMatch && knownResourceIds && knownResourceIds.size > 0) {
        const refKey = `${refMatch[1]}/${refMatch[2]}`;
        if (refMatch[1] !== 'id' && !knownResourceIds.has(refKey)) {
          diagnostics.push(makeDiag(
            diagnostics.length + 1,
            'WARN',
            'XML_UNRESOLVED_RESOURCE_REF',
            `Resource reference "@${refKey}" was not found in the decoded resource table.`,
            aPos.line,
            aPos.column,
            'The reference may point to a resource created dynamically, filtered by qualifier, or renamed/deleted.',
            'Confirm this resource exists before rebuilding in Part 14.',
          ));
        }
      }
    }
    const trailing = attrBlob.slice(attrOffset).trim();
    if (trailing.length > 0) {
      const tPos = offsetToLineCol(xml, lt + 1 + tagName.length + attrOffset);
      diagnostics.push(makeDiag(
        diagnostics.length + 1,
        'ERROR',
        'XML_MALFORMED_ATTR',
        `Malformed attribute syntax near "${trailing.slice(0, 24)}".`,
        tPos.line,
        tPos.column,
        'Unrecognized token inside XML opening tag.',
        'Ensure attributes follow name="value" syntax.',
      ));
      return;
    }

    if (!selfClosing) {
      stack.push({ tag: tagName, line: pos.line, col: pos.column });
    }
    i = j + 1;
  }

  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    diagnostics.push(makeDiag(
      diagnostics.length + 1,
      'ERROR',
      'XML_UNCLOSED_ELEMENT',
      `Unclosed element "<${unclosed.tag}>" opened at line ${unclosed.line}.`,
      unclosed.line,
      unclosed.col,
      'All opened XML elements must be closed before the end of the document.',
      `Add "</${unclosed.tag}>" to close this element.`,
    ));
  } else if (rootCount === 0) {
    diagnostics.push(makeDiag(
      diagnostics.length + 1,
      'ERROR',
      'XML_NO_ROOT',
      'No root element found in XML document.',
      1,
      1,
      'Comments and declarations alone are not a valid Android XML file.',
    ));
  }
}

function validateJsonPure(text: string, diagnostics: EditorDiagnostic[]): void {
  try {
    JSON.parse(text);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid JSON syntax.';
    let line: number | null = 1;
    let column: number | null = 1;
    const posMatch = /position\s+(\d+)/i.exec(message);
    if (posMatch) {
      const pos = offsetToLineCol(text, Number(posMatch[1]));
      line = pos.line;
      column = pos.column;
    } else {
      const lcMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
      if (lcMatch) {
        line = Number(lcMatch[1]);
        column = Number(lcMatch[2]);
      }
    }
    diagnostics.push(makeDiag(
      diagnostics.length + 1,
      'ERROR',
      'JSON_SYNTAX_ERROR',
      message,
      line,
      column,
      'JSON documents must strictly follow RFC 8259 syntax (double-quoted keys, no trailing commas).',
      'Fix the syntax issue around the reported line and column.',
    ));
  }
}

const VALID_TYPE_DESCRIPTOR = /^(?:V|Z|B|S|C|I|J|F|D|\[+(?:Z|B|S|C|I|J|F|D|L[A-Za-z0-9_/$]+;)|L[A-Za-z0-9_/$]+;)$/;

const JAVA_PRIMITIVE_TO_DESCRIPTOR: Record<string, string> = {
  void: 'V',
  boolean: 'Z',
  byte: 'B',
  short: 'S',
  char: 'C',
  int: 'I',
  long: 'J',
  float: 'F',
  double: 'D',
};

function convertTypeTokenToDalvikDescriptor(rawType: string): string | null {
  const trimmed = rawType.trim();
  if (!trimmed) return null;
  if (VALID_TYPE_DESCRIPTOR.test(trimmed)) return trimmed;

  let arrayDepth = 0;
  let base = trimmed;
  while (base.endsWith('[]')) {
    arrayDepth += 1;
    base = base.slice(0, -2).trim();
  }
  if (!base) return null;
  if (VALID_TYPE_DESCRIPTOR.test(base)) {
    return `${'['.repeat(arrayDepth)}${base}`;
  }
  const primitive = JAVA_PRIMITIVE_TO_DESCRIPTOR[base];
  if (primitive) {
    if (primitive === 'V' && arrayDepth > 0) return null;
    return `${'['.repeat(arrayDepth)}${primitive}`;
  }
  if (/^[A-Za-z_][A-Za-z0-9_$]*(?:\.[A-Za-z_][A-Za-z0-9_$]*)*$/.test(base)) {
    return `${'['.repeat(arrayDepth)}L${base.replace(/\./g, '/')};`;
  }
  return null;
}

/**
 * Upgrades legacy disassembly output generated by older builds (e.g.
 * `.method public <init>():void` or `.field public static final TAG:java.lang.String`)
 * to valid Dalvik descriptors so cached APKs open with zero false-positive errors.
 * Leaves already-valid Dalvik lines and genuinely malformed lines untouched.
 */
export function normalizeLegacySmaliDescriptors(text: string): string {
  if (!text || (!text.includes('):') && !text.includes('.field '))) return text;
  const lines = text.split(/\r?\n/);
  let changed = false;
  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('.method ')) {
      const m = /^(\s*\.method\s+.+\s+[A-Za-z0-9_<>$]+)\(([^)]*)\):(\S+)\s*$/.exec(line);
      if (m) {
        const retDesc = convertTypeTokenToDalvikDescriptor(m[3]);
        if (retDesc) {
          const rawParams = m[2].trim();
          const paramParts = rawParams
            ? rawParams.split(',').map((p) => p.trim()).filter(Boolean)
            : [];
          const convertedParams: string[] = [];
          let allParamsValid = true;
          for (const part of paramParts) {
            const pDesc = convertTypeTokenToDalvikDescriptor(part);
            if (!pDesc) {
              allParamsValid = false;
              break;
            }
            convertedParams.push(pDesc);
          }
          if (allParamsValid) {
            changed = true;
            return `${m[1]}(${convertedParams.join('')})${retDesc}`;
          }
        }
      }
      return line;
    }

    if (trimmed.startsWith('.field ')) {
      const f = /^(\s*\.field\s+.+\s+[A-Za-z0-9_<>$]+):([^\s=]+)(\s*=.*)?$/.exec(line);
      if (f && !VALID_TYPE_DESCRIPTOR.test(f[2])) {
        const fDesc = convertTypeTokenToDalvikDescriptor(f[2]);
        if (fDesc) {
          changed = true;
          return `${f[1]}:${fDesc}${f[3] ?? ''}`;
        }
      }
    }

    return line;
  });

  return changed ? out.join('\n') : text;
}

function validateSmaliPure(text: string, diagnostics: EditorDiagnostic[]): void {
  const lines = text.split(/\r?\n/);
  let hasClassDirective = false;
  let openMethod: { name: string; line: number; hasRegisters: boolean } | null = null;
  let methodCount = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const raw = lines[idx];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Balanced double quotes (ignoring escaped quotes and ignoring comments)
    let inQuote = false;
    let escaped = false;
    for (let c = 0; c < raw.length; c++) {
      const ch = raw[c];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inQuote) {
        escaped = true;
        continue;
      }
      if (ch === '#' && !inQuote) break;
      if (ch === '"') inQuote = !inQuote;
    }
    if (inQuote) {
      diagnostics.push(makeDiag(
        diagnostics.length + 1,
        'ERROR',
        'SMALI_UNCLOSED_STRING',
        'Unclosed string literal.',
        lineNum,
        Math.max(1, raw.indexOf('"') + 1),
        'String constants in Smali must begin and end with matching double quotes on the same line.',
        'Add the missing closing quote.',
      ));
    }

    if (trimmed.startsWith('.class ')) {
      hasClassDirective = true;
      const tokens = trimmed.split(/\s+/);
      const classDesc = tokens[tokens.length - 1];
      if (!/^L[A-Za-z0-9_/$]+;$/.test(classDesc)) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'SMALI_BAD_CLASS_DESCRIPTOR',
          `Invalid class descriptor "${classDesc}" in .class directive.`,
          lineNum,
          raw.indexOf(classDesc) + 1,
          'Dalvik class descriptors must start with "L", use "/" separators, and end with ";".',
          'Example: .class public Lcom/example/MainActivity;',
        ));
      }
      continue;
    }

    if (trimmed.startsWith('.super ')) {
      const desc = trimmed.slice(7).trim();
      if (!/^L[A-Za-z0-9_/$]+;$/.test(desc)) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'SMALI_BAD_SUPER_DESCRIPTOR',
          `Invalid superclass descriptor "${desc}".`,
          lineNum,
          raw.indexOf(desc) + 1,
          'Superclass descriptor must follow Dalvik format (e.g., Ljava/lang/Object;).',
        ));
      }
      continue;
    }

    if (trimmed.startsWith('.method ')) {
      if (openMethod) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'SMALI_NESTED_METHOD',
          `Nested .method directive before closing "${openMethod.name}" (opened at line ${openMethod.line}).`,
          lineNum,
          1,
          'Smali methods cannot be nested inside another .method block.',
          'Add .end method before starting a new method.',
        ));
      }
      methodCount++;
      const sigMatch = /\s([A-Za-z0-9_<>$]+)\(([^)]*)\)(\S+)$/.exec(trimmed);
      if (!sigMatch) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'SMALI_BAD_METHOD_SIGNATURE',
          'Malformed .method signature.',
          lineNum,
          1,
          'Expected format: .method <flags> name(params)ReturnType',
          'Example: .method public onCreate(Landroid/os/Bundle;)V',
        ));
      } else if (!VALID_TYPE_DESCRIPTOR.test(sigMatch[3])) {
        const rawRet = sigMatch[3];
        const legacyDesc = rawRet.startsWith(':')
          ? convertTypeTokenToDalvikDescriptor(rawRet.slice(1))
          : null;
        if (legacyDesc) {
          diagnostics.push(makeDiag(
            diagnostics.length + 1,
            'WARN',
            'SMALI_LEGACY_RETURN_TYPE',
            `Legacy return type "${rawRet}" detected.`,
            lineNum,
            trimmed.lastIndexOf(rawRet) + 1,
            'Older disassembly builds used ":void" style signatures instead of Dalvik descriptors.',
            `Replace "${rawRet}" with "${legacyDesc}".`,
          ));
        } else {
          diagnostics.push(makeDiag(
            diagnostics.length + 1,
            'ERROR',
            'SMALI_BAD_RETURN_TYPE',
            `Invalid return type descriptor "${rawRet}".`,
            lineNum,
            trimmed.lastIndexOf(rawRet) + 1,
            'Return type must be a valid Dalvik descriptor (V, Z, I, Ljava/lang/String;, etc.).',
          ));
        }
      }
      openMethod = { name: sigMatch?.[1] ?? 'method', line: lineNum, hasRegisters: false };
      continue;
    }

    if (trimmed === '.end method') {
      if (!openMethod) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'SMALI_UNMATCHED_END_METHOD',
          'Found .end method without a matching .method directive.',
          lineNum,
          1,
          'Every .end method must close a preceding .method block.',
        ));
      }
      openMethod = null;
      continue;
    }

    if (trimmed.startsWith('.registers ') || trimmed.startsWith('.locals ')) {
      const valueStr = trimmed.split(/\s+/)[1];
      const count = Number(valueStr);
      if (!/^\d+$/.test(valueStr ?? '') || count < 0 || count > 65535) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'SMALI_BAD_REGISTER_COUNT',
          `Invalid register count "${valueStr ?? ''}".`,
          lineNum,
          1,
          'Dalvik .registers / .locals counts must be non-negative integers between 0 and 65535.',
        ));
      } else if (openMethod) {
        openMethod.hasRegisters = true;
      }
      continue;
    }

    if (/^invoke-(?:virtual|direct|static|interface|super)(?:\/range)?\s/.test(trimmed)) {
      if (!openMethod) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'ERROR',
          'SMALI_OPCODE_OUTSIDE_METHOD',
          'Invoke instruction appears outside a .method block.',
          lineNum,
          1,
          'Executable opcodes are only valid inside .method ... .end method blocks.',
        ));
      } else if (!/\{[^}]*\},\s*L[A-Za-z0-9_/$]+;->[A-Za-z0-9_<>$]+\([^)]*\)\S+/.test(trimmed)) {
        diagnostics.push(makeDiag(
          diagnostics.length + 1,
          'WARN',
          'SMALI_INVOKE_FORMAT',
          'Invoke instruction does not match standard Dalvik syntax.',
          lineNum,
          1,
          'Expected format: invoke-* {v0, ...}, Lpkg/Class;->method(Args)Ret',
          'Verify braces, arrow "->", and method descriptor.',
        ));
      }
    }
  }

  if (openMethod) {
    diagnostics.push(makeDiag(
      diagnostics.length + 1,
      'ERROR',
      'SMALI_UNCLOSED_METHOD',
      `Method "${openMethod.name}" opened at line ${openMethod.line} is missing .end method.`,
      openMethod.line,
      1,
      'Unclosed methods cannot be reassembled into DEX bytecode.',
      'Add .end method at the end of the method body.',
    ));
  }

  if (!hasClassDirective) {
    diagnostics.push(makeDiag(
      diagnostics.length + 1,
      'ERROR',
      'SMALI_MISSING_CLASS',
      'Missing .class directive.',
      1,
      1,
      'Every Smali file must declare its target class descriptor with .class.',
      'Add .class public Lcom/example/MyClass; at the top of the file.',
    ));
  }

  diagnostics.push(makeDiag(
    diagnostics.length + 1,
    'INFO',
    'SMALI_DEX_REASSEMBLY_DEFERRED',
    `Checked ${methodCount} method block(s). Saving stores a Smali working-copy revision only.`,
    null,
    null,
    'Full bytecode verification, register allocation checks, and DEX reassembly require Part 14 build toolchain integration.',
  ));
}

export function validateArtifactContent(
  path: string,
  format: EditableArtifactFormat,
  content: string,
  options?: {
    maxBytes?: number;
    knownResourceIds?: Set<string>;
    nowEpochMs?: number;
  },
): EditorValidationResult {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_EDIT_BYTES;
  const diagnostics: EditorDiagnostic[] = [];
  const cap = getArtifactEditCapability(path, format);

  if (!cap.canSave) {
    diagnostics.push(makeDiag(
      1,
      'ERROR',
      'READ_ONLY_FORMAT',
      `${cap.label} cannot be validated for editing or saved.`,
      null,
      null,
      cap.reason,
    ));
    return {
      status: 'INVALID',
      validatorId: 'read-only-guard',
      validatorVersion: '1.0.0',
      diagnostics,
      encoding: 'UTF-8',
      lineEnding: detectLineEnding(content),
      byteSize: utf8ByteLength(content),
      validatedAtEpochMs: options?.nowEpochMs ?? Date.now(),
    };
  }

  const { byteSize, encoding, lineEnding } = validateEncodingAndSize(content, maxBytes, diagnostics);

  let validatorId: string = EDITOR_VALIDATORS.TEXT.id;
  let validatorVersion: string = EDITOR_VALIDATORS.TEXT.version;

  if (format === 'DECODED_XML') {
    validatorId = EDITOR_VALIDATORS.XML.id;
    validatorVersion = EDITOR_VALIDATORS.XML.version;
    validateXmlPure(content, path, options?.knownResourceIds, diagnostics);
  } else if (format === 'SMALI') {
    validatorId = EDITOR_VALIDATORS.SMALI.id;
    validatorVersion = EDITOR_VALIDATORS.SMALI.version;
    validateSmaliPure(content, diagnostics);
  } else if (format === 'TEXT_RESOURCE' && path.toLowerCase().endsWith('.json')) {
    validatorId = EDITOR_VALIDATORS.JSON.id;
    validatorVersion = EDITOR_VALIDATORS.JSON.version;
    validateJsonPure(content, diagnostics);
  }

  const hasError = diagnostics.some((d) => d.severity === 'ERROR');
  const hasWarn = diagnostics.some((d) => d.severity === 'WARN');
  const status: EditorValidationStatus = hasError
    ? 'INVALID'
    : hasWarn
      ? 'VALID_WITH_WARNINGS'
      : 'VALID';

  return {
    status,
    validatorId,
    validatorVersion,
    diagnostics,
    encoding,
    lineEnding,
    byteSize,
    validatedAtEpochMs: options?.nowEpochMs ?? Date.now(),
  };
}

/**
 * Explicit user-invoked XML formatter preview. Never called automatically on save.
 */
export function formatXmlExplicitPreview(xml: string): { ok: true; formatted: string } | { ok: false; reason: string } {
  const validation = validateArtifactContent('preview.xml', 'DECODED_XML', xml);
  if (validation.status === 'INVALID') {
    const firstErr = validation.diagnostics.find((d) => d.severity === 'ERROR');
    return {
      ok: false,
      reason: firstErr ? `${firstErr.message} (line ${firstErr.line ?? '?'})` : 'XML must be well-formed before formatting.',
    };
  }

  const tokens = xml.replace(/>\s+</g, '><').match(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]+>|[^<]+/g) ?? [];
  const out: string[] = [];
  let indent = 0;

  for (const raw of tokens) {
    const token = raw.trim();
    if (!token) continue;

    if (token.startsWith('</')) {
      indent = Math.max(0, indent - 1);
      out.push(`${'  '.repeat(indent)}${token}`);
    } else if (token.startsWith('<') && !token.startsWith('<?') && !token.startsWith('<!') && !token.endsWith('/>')) {
      out.push(`${'  '.repeat(indent)}${token}`);
      indent++;
    } else {
      out.push(`${'  '.repeat(indent)}${token}`);
    }
  }

  return { ok: true, formatted: out.join('\n') };
}

/**
 * Deterministic line-based diff using LCS (bounded for very large files).
 */
export function buildLineDiff(originalText: string, modifiedText: string): DiffLine[] {
  if (originalText === modifiedText) {
    const lines = originalText.split(/\r?\n/);
    return lines.map((text, idx) => ({
      kind: 'same',
      originalLine: idx + 1,
      modifiedLine: idx + 1,
      text,
    }));
  }

  const a = originalText.split(/\r?\n/);
  const b = modifiedText.split(/\r?\n/);

  // Prefix / suffix trimming keeps common single-edit diffs fast even on large files
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;

  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const prefix: DiffLine[] = [];
  for (let i = 0; i < start; i++) {
    prefix.push({ kind: 'same', originalLine: i + 1, modifiedLine: i + 1, text: a[i] });
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const middle: DiffLine[] = [];

  if (midA.length * midB.length > MAX_DIFF_LINES_FOR_LCS * 400) {
    // Bounded fallback when changed block is huge
    for (let i = 0; i < midA.length; i++) {
      middle.push({ kind: 'removed', originalLine: start + i + 1, modifiedLine: null, text: midA[i] });
    }
    for (let j = 0; j < midB.length; j++) {
      middle.push({ kind: 'added', originalLine: null, modifiedLine: start + j + 1, text: midB[j] });
    }
  } else {
    const m = midA.length;
    const n = midB.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        middle.push({ kind: 'same', originalLine: start + i + 1, modifiedLine: start + j + 1, text: midA[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        middle.push({ kind: 'removed', originalLine: start + i + 1, modifiedLine: null, text: midA[i] });
        i++;
      } else {
        middle.push({ kind: 'added', originalLine: null, modifiedLine: start + j + 1, text: midB[j] });
        j++;
      }
    }
    while (i < m) {
      middle.push({ kind: 'removed', originalLine: start + i + 1, modifiedLine: null, text: midA[i] });
      i++;
    }
    while (j < n) {
      middle.push({ kind: 'added', originalLine: null, modifiedLine: start + j + 1, text: midB[j] });
      j++;
    }
  }

  const suffix: DiffLine[] = [];
  for (let k = endA + 1, l = endB + 1; k < a.length && l < b.length; k++, l++) {
    suffix.push({ kind: 'same', originalLine: k + 1, modifiedLine: l + 1, text: a[k] });
  }

  return [...prefix, ...middle, ...suffix];
}

export interface FindReplacePreview {
  ok: true;
  matchCount: number;
  matches: { line: number; column: number; before: string; after: string }[];
  replacedText: string;
}

export interface FindReplaceError {
  ok: false;
  message: string;
}

export function previewFindReplace(
  text: string,
  query: string,
  replacement: string,
  options?: { caseSensitive?: boolean; useRegex?: boolean; maxPreviewMatches?: number },
): FindReplacePreview | FindReplaceError {
  if (!query) {
    return { ok: true, matchCount: 0, matches: [], replacedText: text };
  }
  const flags = options?.caseSensitive ? 'g' : 'gi';
  let regex: RegExp;
  try {
    const pattern = options?.useRegex
      ? query
      : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    regex = new RegExp(pattern, flags);
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Invalid regular expression.',
    };
  }

  const maxPreview = options?.maxPreviewMatches ?? 50;
  const lines = text.split(/\r?\n/);
  const matches: FindReplacePreview['matches'] = [];
  let matchCount = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineText = lines[idx];
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(lineText)) !== null) {
      matchCount++;
      if (matches.length < maxPreview) {
        matches.push({
          line: idx + 1,
          column: m.index + 1,
          before: lineText,
          after: lineText.slice(0, m.index) + m[0].replace(new RegExp(regex.source, options?.caseSensitive ? '' : 'i'), replacement) + lineText.slice(m.index + m[0].length),
        });
      }
      if (m[0].length === 0) regex.lastIndex++;
    }
  }

  regex.lastIndex = 0;
  const replacedText = text.replace(regex, replacement);
  return { ok: true, matchCount, matches, replacedText };
}

export function extractResourceReferences(content: string): string[] {
  const refs = new Set<string>();
  const rx = /@(string|color|drawable|layout|dimen|style|integer|bool|array|mipmap|xml)\/([A-Za-z0-9_.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(content)) !== null) {
    refs.add(`${m[1]}/${m[2]}`);
  }
  return Array.from(refs).sort();
}

export function extractSymbolReferences(content: string): string[] {
  const symbols = new Set<string>();
  const rx = /L([A-Za-z0-9_/$]+);/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(content)) !== null) {
    symbols.add(`L${m[1]};`);
  }
  return Array.from(symbols).sort().slice(0, 40);
}

/**
 * Evidence-based impact analysis clearly distinguishing CERTAIN vs POSSIBLE_IMPACT dependencies.
 */
export function analyzeChangeImpact(
  path: string,
  format: EditableArtifactFormat,
  content: string,
  decompilerData?: DecompilerProjectData,
  manifestOverview?: DecodedManifestOverview | null,
): ChangeImpactReport {
  const items: ImpactDependencyItem[] = [];
  const lower = path.toLowerCase();
  let idCounter = 1;
  const push = (
    kind: ImpactDependencyItem['kind'],
    label: string,
    certainty: ImpactDependencyItem['certainty'],
    detail: string,
  ) => {
    items.push({ id: `imp-${idCounter++}`, kind, label, certainty, detail });
  };

  if (lower.endsWith('androidmanifest.xml')) {
    push(
      'MANIFEST',
      'Application manifest & component registration',
      'CERTAIN',
      'Changes to permissions, activities, services, receivers, or package attributes directly affect Android installation and component resolution.',
    );
    if (manifestOverview?.packageName) {
      push(
        'BUILD_IMPLICATION',
        `Manifest package: ${manifestOverview.packageName}`,
        'CERTAIN',
        'Changing package name, versionCode, or exported flags requires full rebuild and re-signing in Part 14.',
      );
    }
  }

  if (lower.startsWith('res/layout/') && lower.endsWith('.xml')) {
    const layoutName = lower.slice('res/layout/'.length, -4);
    push(
      'LAYOUT',
      `Layout XML: @layout/${layoutName}`,
      'CERTAIN',
      'Reconstructed UI previews referencing this layout may change after rebuild or preview refresh (Part 13).',
    );
    if (decompilerData) {
      const referencingClasses = decompilerData.classes.filter((cls) =>
        cls.stringConstants.includes(layoutName) || cls.smaliCode.includes(layoutName),
      );
      for (const cls of referencingClasses.slice(0, 5)) {
        push(
          'CLASS_SYMBOL',
          cls.effectiveDisplayName,
          'POSSIBLE_IMPACT',
          `Class references "${layoutName}" statically; dynamic inflation or view-ID lookups cannot be guaranteed safe without rebuilding.`,
        );
      }
    }
  }

  const resRefs = extractResourceReferences(content);
  for (const ref of resRefs.slice(0, 12)) {
    const [type, name] = ref.split('/');
    const matched = decompilerData?.resources.some((r) => r.type === type && r.name === name);
    push(
      'RESOURCE',
      `@${ref}`,
      matched ? 'CERTAIN' : 'POSSIBLE_IMPACT',
      matched
        ? 'Matched directly in the decoded resource table.'
        : 'Referenced in this file, not matched in the current decoded table (could be qualified, framework-provided, or missing).',
    );
  }

  if (format === 'SMALI') {
    const classMatch = /\.class\s+[^\n]*?(L[A-Za-z0-9_/$]+;)/.exec(content);
    if (classMatch) {
      const desc = classMatch[1];
      push(
        'CLASS_SYMBOL',
        `Class definition: ${desc}`,
        'CERTAIN',
        'Directly modifies the working-copy Smali representation of this class.',
      );
      if (decompilerData) {
        const callers = decompilerData.classes.filter((cls) =>
          cls.descriptor !== desc &&
          cls.methods.some((m) => m.callSites?.some((cs) => cs.targetClassDescriptor === desc)),
        );
        for (const caller of callers.slice(0, 8)) {
          push(
            'CLASS_SYMBOL',
            `Caller: ${caller.effectiveDisplayName}`,
            'CERTAIN',
            `Statically invokes member(s) on ${desc} based on decoded DEX call sites.`,
          );
        }
      }
    }
    push(
      'CLASS_SYMBOL',
      'Reflection & dynamic lookup caveat',
      'POSSIBLE_IMPACT',
      'Reflective calls (Class.forName, Method.invoke), JNI bindings, and native libraries cannot be exhaustively traced statically.',
    );
  }

  if (format === 'DECODED_XML' || format === 'SMALI') {
    push(
      'BUILD_IMPLICATION',
      'Full rebuild & re-signing required',
      'CERTAIN',
      'Saved revisions only modify the working copy. Re-encoding AXML / assembling DEX / signing the APK happens in Part 14.',
    );
  } else {
    push(
      'BUILD_IMPLICATION',
      'Asset repackaging required',
      'CERTAIN',
      'Text resource changes are stored in the working copy and only appear in a built APK after Part 14 repackaging and signing.',
    );
  }

  return {
    artifactPath: path,
    format,
    items,
    hasUncertainDependencies: items.some((i) => i.certainty === 'POSSIBLE_IMPACT'),
    requiresFullRebuild: true,
    disclaimer: 'Impact analysis combines static evidence from decoded artifacts. It does not guarantee rebuild success or capture dynamic runtime reflection.',
  };
}

export function createChangeEventContract(params: {
  eventId: string;
  projectId: string;
  workingRevision: number;
  artifactId: string;
  artifactPath: string;
  revisionId: string;
  contentHash: string;
  changeType: RevisionChangeType;
  content: string;
  validationStatus: EditorValidationStatus;
  emittedAtEpochMs?: number;
}): EditorToPreviewChangeEvent {
  return {
    eventId: params.eventId,
    schemaVersion: '1.0',
    projectId: params.projectId,
    workingRevision: params.workingRevision,
    artifactId: params.artifactId,
    artifactPath: params.artifactPath,
    revisionId: params.revisionId,
    contentHash: params.contentHash,
    changeType: params.changeType,
    affectedResourceIds: extractResourceReferences(params.content),
    affectedSymbolIds: extractSymbolReferences(params.content),
    validationResult: params.validationStatus,
    requiresRebuild: true,
    appliedToRunningProcess: false,
    emittedAtEpochMs: params.emittedAtEpochMs ?? Date.now(),
  };
}

// Pure Immutable Undo / Redo History
export interface UndoRedoState {
  past: string[];
  present: string;
  future: string[];
  maxEntries: number;
}

export function createUndoRedoState(initial: string, maxEntries = 100): UndoRedoState {
  return { past: [], present: initial, future: [], maxEntries };
}

export function pushUndoState(state: UndoRedoState, next: string): UndoRedoState {
  if (next === state.present) return state;
  const past = [...state.past, state.present].slice(-state.maxEntries);
  return { ...state, past, present: next, future: [] };
}

export function undoState(state: UndoRedoState): UndoRedoState {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  const past = state.past.slice(0, -1);
  return { ...state, past, present: previous, future: [state.present, ...state.future] };
}

export function redoState(state: UndoRedoState): UndoRedoState {
  if (state.future.length === 0) return state;
  const next = state.future[0];
  const future = state.future.slice(1);
  return { ...state, past: [...state.past, state.present], present: next, future };
}

/**
 * Storage contract for isolated working-copy revisions, drafts, and change events.
 * Implemented by both IndexedDB (browser) and in-memory adapter (unit tests).
 */
export interface EditorRevisionStore {
  getRevisions(projectId: string, artifactId?: string): Promise<WorkingCopyRevision[]>;
  getLatestRevision(projectId: string, artifactId: string): Promise<WorkingCopyRevision | undefined>;
  getLatestWorkingRevisionNumber(projectId: string): Promise<number>;
  commitTransaction(
    projectId: string,
    inputs: EditorTransactionInput[],
    options?: {
      maxBytes?: number;
      knownResourceIds?: Set<string>;
      nowEpochMs?: number;
    },
  ): Promise<EditorTransactionResult | EditorTransactionError>;
  restoreRevision(
    projectId: string,
    artifactId: string,
    targetRevisionId: string,
    originalContent: string,
    originalSha256: string,
    note?: string,
  ): Promise<EditorTransactionResult | EditorTransactionError>;
  saveDraft(draft: WorkingCopyDraft): Promise<void>;
  getDraft(projectId: string, artifactId: string): Promise<WorkingCopyDraft | undefined>;
  getProjectDrafts(projectId: string): Promise<WorkingCopyDraft[]>;
  deleteDraft(projectId: string, artifactId: string): Promise<void>;
  getChangeEvents(projectId: string): Promise<EditorToPreviewChangeEvent[]>;
  getRecordedOriginalHash(projectId: string, artifactId: string): Promise<string | undefined>;
}

export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`;
}

/**
 * Pure helper validating and staging an atomic multi-file transaction before persisting.
 */
export async function prepareAtomicTransaction(
  projectId: string,
  inputs: EditorTransactionInput[],
  nextWorkingRevision: number,
  parentRevisionLookup: (artifactId: string) => WorkingCopyRevision | undefined,
  options?: {
    maxBytes?: number;
    knownResourceIds?: Set<string>;
    nowEpochMs?: number;
  },
): Promise<EditorTransactionResult | EditorTransactionError> {
  if (inputs.length === 0) {
    return {
      ok: false,
      code: 'VALIDATION_FAILED',
      message: 'Transaction contains no files to save.',
      artifactPath: '',
    };
  }

  const now = options?.nowEpochMs ?? Date.now();
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_EDIT_BYTES;
  const revisions: WorkingCopyRevision[] = [];
  const changeEvents: EditorToPreviewChangeEvent[] = [];

  for (const input of inputs) {
    const pathCheck = assertSafeEditorPath(input.artifactPath);
    if (!pathCheck.ok) {
      return {
        ok: false,
        code: 'PATH_REJECTED',
        message: pathCheck.message,
        artifactPath: input.artifactPath,
      };
    }

    const cap = getArtifactEditCapability(pathCheck.normalizedPath, input.format);
    if (!cap.canSave) {
      return {
        ok: false,
        code: 'READ_ONLY_FORMAT',
        message: `${cap.label} cannot be saved: ${cap.reason}`,
        artifactPath: pathCheck.normalizedPath,
      };
    }

    const bytes = utf8ByteLength(input.newContent);
    if (bytes > maxBytes) {
      return {
        ok: false,
        code: 'SIZE_LIMIT_EXCEEDED',
        message: `File "${pathCheck.normalizedPath}" (${bytes.toLocaleString()} bytes) exceeds max edit limit (${maxBytes.toLocaleString()} bytes).`,
        artifactPath: pathCheck.normalizedPath,
      };
    }

    const validation = validateArtifactContent(pathCheck.normalizedPath, input.format, input.newContent, {
      maxBytes,
      knownResourceIds: options?.knownResourceIds,
      nowEpochMs: now,
    });

    if (validation.status === 'INVALID') {
      return {
        ok: false,
        code: 'VALIDATION_FAILED',
        message: `Validation failed for "${pathCheck.normalizedPath}" (${validation.diagnostics.filter((d) => d.severity === 'ERROR').length} error(s)). No files were saved.`,
        artifactPath: pathCheck.normalizedPath,
        diagnostics: validation.diagnostics,
      };
    }

    const parent = parentRevisionLookup(input.artifactId);
    if (input.expectedParentRevisionId !== undefined) {
      const actualParentId = parent?.revisionId ?? null;
      if (actualParentId !== input.expectedParentRevisionId) {
        return {
          ok: false,
          code: 'STALE_REVISION',
          message: `Conflict detected for "${pathCheck.normalizedPath}": working copy changed elsewhere (expected base ${input.expectedParentRevisionId ?? 'original'}, found ${actualParentId ?? 'original'}). Reload before saving.`,
          artifactPath: pathCheck.normalizedPath,
        };
      }
    }
    const contentHash = await computeSha256Hex(input.newContent);
    const revisionId = makeId('rev');

    const revision: WorkingCopyRevision = {
      revisionId,
      projectId,
      artifactId: input.artifactId,
      artifactPath: pathCheck.normalizedPath,
      format: input.format,
      workingRevisionNumber: nextWorkingRevision,
      parentRevisionId: parent?.revisionId ?? null,
      restoredFromRevisionId: input.restoredFromRevisionId ?? null,
      changeType: input.changeType,
      timestampEpochMs: now,
      originalSha256: input.originalSha256,
      contentSha256: contentHash,
      byteSize: bytes,
      content: input.newContent,
      validationStatus: validation.status,
      diagnosticsCount: validation.diagnostics.filter((d) => d.severity !== 'INFO').length,
      note: input.note ?? (input.changeType === 'RESTORE' ? 'Restored previous revision' : 'Saved working-copy revision'),
    };
    revisions.push(revision);

    changeEvents.push(createChangeEventContract({
      eventId: makeId('evt'),
      projectId,
      workingRevision: nextWorkingRevision,
      artifactId: input.artifactId,
      artifactPath: pathCheck.normalizedPath,
      revisionId,
      contentHash,
      changeType: input.changeType,
      content: input.newContent,
      validationStatus: validation.status,
      emittedAtEpochMs: now,
    }));
  }

  return {
    ok: true,
    workingRevision: nextWorkingRevision,
    revisions,
    changeEvents,
  };
}

/**
 * Pure in-memory revision store for unit testing rollback, crash recovery, and original-hash integrity.
 */
export function createInMemoryEditorStore(opts?: {
  failOnPersist?: () => boolean;
}): EditorRevisionStore {
  const revisionsByProject = new Map<string, WorkingCopyRevision[]>();
  const draftsByProject = new Map<string, Map<string, WorkingCopyDraft>>();
  const eventsByProject = new Map<string, EditorToPreviewChangeEvent[]>();
  const originalHashes = new Map<string, string>();

  const store: EditorRevisionStore = {
    async getRevisions(projectId, artifactId) {
      const list = revisionsByProject.get(projectId) ?? [];
      return artifactId
        ? list.filter((r) => r.artifactId === artifactId)
        : [...list];
    },
    async getLatestRevision(projectId, artifactId) {
      const list = (revisionsByProject.get(projectId) ?? []).filter((r) => r.artifactId === artifactId);
      return list[list.length - 1];
    },
    async getLatestWorkingRevisionNumber(projectId) {
      const list = revisionsByProject.get(projectId) ?? [];
      return list.reduce((max, r) => Math.max(max, r.workingRevisionNumber), 0);
    },
    async commitTransaction(projectId, inputs, options) {
      const existing = revisionsByProject.get(projectId) ?? [];
      const nextRev = existing.reduce((max, r) => Math.max(max, r.workingRevisionNumber), 0) + 1;
      const prepared = await prepareAtomicTransaction(
        projectId,
        inputs,
        nextRev,
        (artifactId) => {
          for (let i = existing.length - 1; i >= 0; i--) {
            if (existing[i].artifactId === artifactId) return existing[i];
          }
          return undefined;
        },
        options,
      );
      if (!prepared.ok) return prepared;

      // Verify immutable original-hash guard before commit
      for (const rev of prepared.revisions) {
        const key = `${projectId}::${rev.artifactId}`;
        const recorded = originalHashes.get(key);
        if (recorded && recorded !== rev.originalSha256) {
          return {
            ok: false,
            code: 'PERSISTENCE_ERROR',
            message: 'Original artifact hash mismatch detected. Refusing to commit against mutated baseline.',
            artifactPath: rev.artifactPath,
          };
        }
      }

      // Simulated crash / write failure leaves previous committed state untouched
      if (opts?.failOnPersist?.()) {
        return {
          ok: false,
          code: 'PERSISTENCE_ERROR',
          message: 'Simulated storage crash during atomic commit. Previous revisions remain intact; draft preserved for recovery.',
          artifactPath: inputs[0]?.artifactPath ?? '',
        };
      }

      // Atomic commit snapshot
      const nextRevisions = [...existing, ...prepared.revisions];
      const nextEvents = [...(eventsByProject.get(projectId) ?? []), ...prepared.changeEvents];
      revisionsByProject.set(projectId, nextRevisions);
      eventsByProject.set(projectId, nextEvents);

      const drafts = draftsByProject.get(projectId);
      for (const rev of prepared.revisions) {
        const key = `${projectId}::${rev.artifactId}`;
        if (!originalHashes.has(key)) originalHashes.set(key, rev.originalSha256);
        drafts?.delete(rev.artifactId);
      }

      return prepared;
    },
    async restoreRevision(projectId, artifactId, targetRevisionId, originalContent, originalSha256, note) {
      const target = (revisionsByProject.get(projectId) ?? []).find(
        (r) => r.artifactId === artifactId && r.revisionId === targetRevisionId,
      );
      if (!target) {
        return {
          ok: false,
          code: 'PERSISTENCE_ERROR',
          message: 'Target revision could not be found in history.',
          artifactPath: '',
        };
      }
      return store.commitTransaction(projectId, [{
        artifactId,
        artifactPath: target.artifactPath,
        format: target.format,
        originalContent,
        originalSha256,
        newContent: target.content,
        changeType: 'RESTORE',
        note: note ?? `Restored from Rev #${target.workingRevisionNumber}`,
        restoredFromRevisionId: target.revisionId,
      }]);
    },
    async saveDraft(draft) {
      let map = draftsByProject.get(draft.projectId);
      if (!map) {
        map = new Map();
        draftsByProject.set(draft.projectId, map);
      }
      map.set(draft.artifactId, { ...draft });
    },
    async getDraft(projectId, artifactId) {
      return draftsByProject.get(projectId)?.get(artifactId);
    },
    async getProjectDrafts(projectId) {
      return Array.from(draftsByProject.get(projectId)?.values() ?? []);
    },
    async deleteDraft(projectId, artifactId) {
      draftsByProject.get(projectId)?.delete(artifactId);
    },
    async getChangeEvents(projectId) {
      return [...(eventsByProject.get(projectId) ?? [])];
    },
    async getRecordedOriginalHash(projectId, artifactId) {
      return originalHashes.get(`${projectId}::${artifactId}`);
    },
  };

  return store;
}

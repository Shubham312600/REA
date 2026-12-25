export interface SafeXmlElement {
  tagName: string;
  attributes: Record<string, string>;
  sourceLine?: number;
  children: SafeXmlElement[];
}

export interface SafeXmlParseResult {
  ok: true;
  root: SafeXmlElement;
  nodeCount: number;
}

export interface SafeXmlParseError {
  ok: false;
  reason: string;
}

export const MAX_XML_DEPTH = 48;
export const MAX_XML_NODES = 2500;
export const MAX_XML_INPUT_BYTES = 512 * 1024;

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&amp;/g, '&');
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

/**
 * Deterministic, bounds-checked, zero-execution XML tree parser shared across
 * browser and Node unit tests. Rejects DTD/entity declarations (<!DOCTYPE, <!ENTITY)
 * and caps recursion depth and total node count.
 */
export function parseXmlDocumentSafe(rawXml: string): SafeXmlParseResult | SafeXmlParseError {
  if (!rawXml || !rawXml.trim()) {
    return { ok: false, reason: 'Empty XML document.' };
  }
  if (rawXml.length > MAX_XML_INPUT_BYTES) {
    return { ok: false, reason: `XML document exceeds ${MAX_XML_INPUT_BYTES} byte safety cap.` };
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(rawXml)) {
    return { ok: false, reason: 'XML contains disallowed DTD or ENTITY declaration.' };
  }

  // Strip XML declarations, comments, and CDATA sections safely while preserving newlines for sourceLine accuracy
  const preserveNewlines = (segment: string) => segment.replace(/[^\n]/g, ' ');
  const stripped = rawXml
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[\s\S]*?\?>/gi, preserveNewlines)
    .replace(/<!--[\s\S]*?-->/g, preserveNewlines)
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, preserveNewlines);

  const countLine = (offset: number): number => {
    let line = 1;
    for (let i = 0; i < offset; i += 1) {
      if (stripped.charCodeAt(i) === 10) line += 1;
    }
    return line;
  };

  const tagRe = /<\s*(\/?)\s*([A-Za-z_][\w.:-]*)([^>]*?)(\/?)\s*>/g;
  const stack: SafeXmlElement[] = [];
  let root: SafeXmlElement | null = null;
  let nodeCount = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(stripped)) !== null) {
    const isClosing = match[1] === '/';
    const tagName = match[2];
    const attrRaw = match[3] ?? '';
    const isSelfClosing = match[4] === '/';

    if (isClosing) {
      if (stack.length === 0) {
        return { ok: false, reason: `Unexpected closing tag </${tagName}>.` };
      }
      const top = stack.pop()!;
      if (top.tagName !== tagName) {
        return { ok: false, reason: `Mismatched closing tag </${tagName}> (expected </${top.tagName}>).` };
      }
      continue;
    }

    nodeCount += 1;
    if (nodeCount > MAX_XML_NODES) {
      return { ok: false, reason: `XML exceeded maximum node limit (${MAX_XML_NODES}).` };
    }
    if (stack.length + 1 > MAX_XML_DEPTH) {
      return { ok: false, reason: `XML exceeded maximum nesting depth (${MAX_XML_DEPTH}).` };
    }

    const node: SafeXmlElement = {
      tagName,
      attributes: parseAttributes(attrRaw),
      sourceLine: countLine(match.index),
      children: [],
    };

    if (stack.length === 0) {
      if (root !== null) {
        return { ok: false, reason: 'XML contains multiple root elements.' };
      }
      root = node;
    } else {
      stack[stack.length - 1].children.push(node);
    }

    if (!isSelfClosing) {
      stack.push(node);
    }
  }

  if (stack.length > 0) {
    return { ok: false, reason: `Unclosed XML tag <${stack[stack.length - 1].tagName}>.` };
  }
  if (!root) {
    return { ok: false, reason: 'No valid XML root element found.' };
  }

  return { ok: true, root, nodeCount };
}

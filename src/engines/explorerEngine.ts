import type {
  DecompiledClassRecord,
  DecompilerProjectData,
  SearchIndexEntry,
  SearchMatchMode,
  SearchScope,
} from '../core/models';

export interface PackageTreeNode {
  id: string;
  name: string;
  isPackage: boolean;
  fullPackage: string;
  children: PackageTreeNode[];
  classRecord?: DecompiledClassRecord;
}

export function buildPackageTree(
  classes: DecompiledClassRecord[],
  dexFilter: string | null,
): PackageTreeNode[] {
  const filtered = dexFilter ? classes.filter((c) => c.dexFileName === dexFilter) : classes;
  const rootMap = new Map<string, PackageTreeNode>();

  const getOrCreatePkg = (pkgPath: string): PackageTreeNode => {
    const existing = rootMap.get(pkgPath);
    if (existing) return existing;
    const parts = pkgPath.split('.');
    const name = parts[parts.length - 1];
    const node: PackageTreeNode = {
      id: `pkg:${pkgPath}`,
      name,
      isPackage: true,
      fullPackage: pkgPath,
      children: [],
    };
    rootMap.set(pkgPath, node);
    if (parts.length > 1) {
      const parent = getOrCreatePkg(parts.slice(0, -1).join('.'));
      parent.children.push(node);
    }
    return node;
  };

  const roots: PackageTreeNode[] = [];
  const topSeen = new Set<string>();

  for (const cls of filtered) {
    const isInvalid = !cls.descriptor.startsWith('L') || !cls.descriptor.endsWith(';');
    const pkgKey = isInvalid
      ? '(invalid descriptor)'
      : cls.packageName || '(default package)';
    const pkgNode = getOrCreatePkg(pkgKey);
    const topKey = pkgKey.split('.')[0];
    if (!topSeen.has(topKey)) {
      topSeen.add(topKey);
      const topNode = rootMap.get(topKey);
      if (topNode) roots.push(topNode);
    }
    pkgNode.children.push({
      id: `cls:${cls.classId}`,
      name: cls.simpleName,
      isPackage: false,
      fullPackage: pkgKey,
      children: [],
      classRecord: cls,
    });
  }

  const sortNode = (node: PackageTreeNode) => {
    node.children.sort((a, b) => {
      if (a.isPackage !== b.isPackage) return a.isPackage ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    node.children.forEach(sortNode);
  };

  roots.sort((a, b) => a.name.localeCompare(b.name));
  roots.forEach(sortNode);
  return roots;
}

export function buildSearchIndex(data: DecompilerProjectData): SearchIndexEntry[] {
  const entries: SearchIndexEntry[] = [];
  let idx = 0;
  const push = (e: Omit<SearchIndexEntry, 'id'>) => {
    if (entries.length >= 25_000) return;
    entries.push({ ...e, id: `srch_${idx++}` });
  };

  for (const cls of data.classes) {
    push({
      scope: 'CLASS_PACKAGE',
      title: cls.effectiveDisplayName,
      snippet: `${cls.descriptor} [${cls.dexFileName}]`,
      documentId: `class:${cls.classId}`,
      documentFormat: 'JAVA_LIKE_RECONSTRUCTED',
      dexFileName: cls.dexFileName,
      packageName: cls.packageName,
      lineNumber: cls.hasLineNumbers ? 1 : null,
      locationResolvable: cls.hasLineNumbers,
    });

    for (const m of cls.methods) {
      push({
        scope: 'METHOD_DESCRIPTOR',
        title: `${cls.simpleName}.${m.displayName}(${m.parameters.join(', ')})`,
        snippet: m.descriptor,
        documentId: `class:${cls.classId}`,
        documentFormat: 'JAVA_LIKE_RECONSTRUCTED',
        dexFileName: cls.dexFileName,
        packageName: cls.packageName,
        symbolId: m.stableId,
        lineNumber: m.javaLine,
        locationResolvable: m.javaLine !== null,
      });
    }

    for (const f of cls.fields) {
      push({
        scope: 'FIELD_NAME',
        title: `${cls.simpleName}.${f.displayName}: ${f.type}`,
        snippet: f.accessFlags.join(' '),
        documentId: `class:${cls.classId}`,
        documentFormat: 'JAVA_LIKE_RECONSTRUCTED',
        dexFileName: cls.dexFileName,
        packageName: cls.packageName,
        lineNumber: null,
        locationResolvable: false,
      });
    }

    for (const sc of cls.stringConstants) {
      push({
        scope: 'STRING_CONSTANT',
        title: `"${sc.slice(0, 80)}"`,
        snippet: cls.effectiveDisplayName,
        documentId: `class:${cls.classId}`,
        documentFormat: 'SMALI',
        dexFileName: cls.dexFileName,
        packageName: cls.packageName,
        lineNumber: null,
        locationResolvable: false,
      });
    }

    const javaLines = cls.javaLikeCode.split('\n').slice(0, 120);
    for (let li = 0; li < javaLines.length; li++) {
      const line = javaLines[li].trim();
      if (line.length >= 4 && !line.startsWith('*')) {
        push({
          scope: 'DECOMPILED_TEXT',
          title: cls.simpleName,
          snippet: line.slice(0, 140),
          documentId: `class:${cls.classId}`,
          documentFormat: 'JAVA_LIKE_RECONSTRUCTED',
          dexFileName: cls.dexFileName,
          packageName: cls.packageName,
          lineNumber: li + 1,
          locationResolvable: true,
        });
      }
    }

    const smaliLines = cls.smaliCode.split('\n').slice(0, 120);
    for (let li = 0; li < smaliLines.length; li++) {
      const line = smaliLines[li].trim();
      if (line.length >= 4) {
        push({
          scope: 'SMALI_TEXT',
          title: cls.simpleName,
          snippet: line.slice(0, 140),
          documentId: `class:${cls.classId}`,
          documentFormat: 'SMALI',
          dexFileName: cls.dexFileName,
          packageName: cls.packageName,
          lineNumber: li + 1,
          locationResolvable: true,
        });
      }
    }
  }

  for (const res of data.resources) {
    push({
      scope: 'RESOURCE_NAME_VALUE',
      title: `@${res.type}/${res.name} (${res.resourceIdHex})`,
      snippet: `${res.qualifier}: ${res.value}`,
      documentId: 'resources:arsc',
      documentFormat: 'RESOURCE_TABLE',
      lineNumber: null,
      locationResolvable: false,
    });
  }

  const manifestDoc = data.xmlDocuments.find((d) => d.path === 'AndroidManifest.xml');
  if (manifestDoc) {
    const lines = manifestDoc.content.split('\n');
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li].trim();
      if (/<(activity|service|receiver|provider|uses-permission)/.test(line)) {
        push({
          scope: 'MANIFEST_COMPONENT',
          title: 'AndroidManifest.xml',
          snippet: line.slice(0, 140),
          documentId: 'xml:AndroidManifest.xml',
          documentFormat: 'DECODED_XML',
          lineNumber: li + 1,
          locationResolvable: true,
        });
      }
    }
  }

  return entries;
}

export function validateSafeRegex(pattern: string): string | null {
  if (pattern.length > 128) return 'Regex exceeds maximum safe length (128 chars).';
  // Reject classic nested quantifier catastrophic backtracking patterns
  if (/\([^)]*[+*][^)]*\)[+*]/.test(pattern)) {
    return 'Unsafe nested quantifier detected in regex pattern.';
  }
  try {
    new RegExp(pattern);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : 'Invalid regular expression.';
  }
}

export function executeIndexedSearch(
  index: SearchIndexEntry[],
  query: string,
  scopes: Set<SearchScope>,
  matchMode: SearchMatchMode,
  caseSensitive: boolean,
  dexFilter: string | null,
  limit = 120,
): { results: SearchIndexEntry[]; error: string | null; totalMatched: number } {
  if (!query.trim()) return { results: [], error: null, totalMatched: 0 };

  let regex: RegExp | null = null;
  if (matchMode === 'REGEX') {
    const err = validateSafeRegex(query);
    if (err) return { results: [], error: err, totalMatched: 0 };
    regex = new RegExp(query, caseSensitive ? '' : 'i');
  }

  const normQuery = caseSensitive ? query : query.toLowerCase();
  const matched: SearchIndexEntry[] = [];
  let totalMatched = 0;

  for (const item of index) {
    if (scopes.size > 0 && !scopes.has(item.scope)) continue;
    if (dexFilter && item.dexFileName && item.dexFileName !== dexFilter) continue;

    const hayTitle = caseSensitive ? item.title : item.title.toLowerCase();
    const haySnippet = caseSensitive ? item.snippet : item.snippet.toLowerCase();
    let hit = false;

    if (matchMode === 'REGEX' && regex) {
      hit = regex.test(item.title) || regex.test(item.snippet);
    } else if (matchMode === 'EXACT') {
      hit = hayTitle === normQuery || haySnippet === normQuery;
    } else if (matchMode === 'PREFIX') {
      hit = hayTitle.startsWith(normQuery) || haySnippet.startsWith(normQuery);
    } else {
      hit = hayTitle.includes(normQuery) || haySnippet.includes(normQuery);
    }

    if (hit) {
      totalMatched++;
      if (matched.length < limit) matched.push(item);
    }
  }

  return { results: matched, error: null, totalMatched };
}

export type TokenKind = 'plain' | 'keyword' | 'type' | 'string' | 'number' | 'comment' | 'annotation' | 'opcode' | 'register';

export interface SyntaxToken {
  text: string;
  kind: TokenKind;
}

const JAVA_KEYWORDS = new Set([
  'package', 'import', 'public', 'private', 'protected', 'static', 'final', 'abstract',
  'class', 'interface', 'extends', 'implements', 'return', 'new', 'throw', 'if', 'else',
  'for', 'while', 'void', 'int', 'long', 'boolean', 'byte', 'short', 'char', 'float', 'double',
  'synchronized', 'super', 'this', 'null', 'true', 'false',
]);

export function tokenizeCodeLine(line: string, mode: 'java' | 'smali' | 'xml'): SyntaxToken[] {
  if (!line) return [{ text: '', kind: 'plain' }];
  const trimmed = line.trimStart();

  if (mode === 'java' && (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*'))) {
    return [{ text: line, kind: 'comment' }];
  }
  if (mode === 'smali' && trimmed.startsWith('#')) {
    return [{ text: line, kind: 'comment' }];
  }

  if (mode === 'xml') {
    const out: SyntaxToken[] = [];
    const regex = /(<!--.*?-->|<\/?[A-Za-z0-9_.:-]+|\/?>|[A-Za-z0-9_.:-]+=|"[^"]*")/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(line)) !== null) {
      if (m.index > last) out.push({ text: line.slice(last, m.index), kind: 'plain' });
      const tok = m[0];
      if (tok.startsWith('<!--')) out.push({ text: tok, kind: 'comment' });
      else if (tok.startsWith('"')) out.push({ text: tok, kind: 'string' });
      else if (tok.startsWith('<') || tok === '>' || tok === '/>') out.push({ text: tok, kind: 'keyword' });
      else if (tok.endsWith('=')) out.push({ text: tok, kind: 'type' });
      else out.push({ text: tok, kind: 'plain' });
      last = m.index + tok.length;
    }
    if (last < line.length) out.push({ text: line.slice(last), kind: 'plain' });
    return out;
  }

  const out: SyntaxToken[] = [];
  const regex = /("(?:\\.|[^"\\])*"|@[0-9a-fA-F]{4}:|\.[a-z]+|\bv\d+\b|\bp\d+\b|0x[0-9a-fA-F]+|\b\d+\b|\b[A-Za-z_][A-Za-z0-9_-]*\b|L[A-Za-z0-9_/$]+;)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(line)) !== null) {
    if (m.index > last) out.push({ text: line.slice(last, m.index), kind: 'plain' });
    const tok = m[0];
    if (tok.startsWith('"')) out.push({ text: tok, kind: 'string' });
    else if (mode === 'smali' && tok.startsWith('@')) out.push({ text: tok, kind: 'annotation' });
    else if (mode === 'smali' && tok.startsWith('.')) out.push({ text: tok, kind: 'keyword' });
    else if (mode === 'smali' && /^v\d+$/.test(tok)) out.push({ text: tok, kind: 'register' });
    else if (tok.startsWith('L') && tok.endsWith(';')) out.push({ text: tok, kind: 'type' });
    else if (tok.startsWith('0x') || /^\d+$/.test(tok)) out.push({ text: tok, kind: 'number' });
    else if (mode === 'smali' && /^(invoke-|const|return|move|goto|throw|new-instance|sget|sput|iget|iput|nop)/.test(tok)) {
      out.push({ text: tok, kind: 'opcode' });
    } else if (JAVA_KEYWORDS.has(tok)) out.push({ text: tok, kind: 'keyword' });
    else if (/^[A-Z][A-Za-z0-9_]*$/.test(tok)) out.push({ text: tok, kind: 'type' });
    else out.push({ text: tok, kind: 'plain' });
    last = m.index + tok.length;
  }
  if (last < line.length) out.push({ text: line.slice(last), kind: 'plain' });
  return out;
}

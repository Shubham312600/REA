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

  // Pass 1: compact, high-value metadata across ALL classes, resources, and manifest
  // so bulky text lines from early classes cannot evict late strings/resources/manifest.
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

  // Pass 2: bulky reconstructed Java-like and Smali line entries within remaining budget.
  for (const cls of data.classes) {
    if (entries.length >= 25_000) break;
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

  return entries;
}

export interface SearchIndexConsistencyIssue {
  code: 'DUPLICATE_ID' | 'STALE_DOCUMENT' | 'MISSING_CLASS' | 'MISSING_RESOURCE' | 'MISSING_MANIFEST';
  detail: string;
}

export interface SearchIndexConsistencyReport {
  healthy: boolean;
  entryCount: number;
  duplicateIdCount: number;
  staleEntryCount: number;
  staleDocumentIds: string[];
  missingClassCount: number;
  missingResourceCount: number;
  missingManifestEntry: boolean;
  issues: SearchIndexConsistencyIssue[];
  checkedAtEpochMs: number;
}

/**
 * Verifies that a project's search index matches its current DecompilerProjectData
 * without stale document references, duplicate IDs, or unindexed classes/resources.
 */
export function checkSearchIndexConsistency(
  index: SearchIndexEntry[],
  data: DecompilerProjectData,
): SearchIndexConsistencyReport {
  const seenIds = new Set<string>();
  const duplicateIds: string[] = [];
  const validClassDocs = new Set(data.classes.map((c) => `class:${c.classId}`));
  const validXmlDocs = new Set(data.xmlDocuments.map((x) => `xml:${x.path}`));
  const hasResources = data.resources.length > 0;
  const manifestDoc = data.xmlDocuments.find((d) => d.path === 'AndroidManifest.xml');
  const manifestHasComponentLines = manifestDoc
    ? /<(activity|service|receiver|provider|uses-permission)/.test(manifestDoc.content)
    : false;

  const staleDocumentSet = new Set<string>();
  let staleEntryCount = 0;
  const indexedClassDocs = new Set<string>();
  let indexedResourceCount = 0;
  let hasManifestEntry = false;

  for (const entry of index) {
    if (seenIds.has(entry.id)) {
      duplicateIds.push(entry.id);
    } else {
      seenIds.add(entry.id);
    }

    const docId = entry.documentId;
    if (docId.startsWith('class:')) {
      if (!validClassDocs.has(docId)) {
        staleEntryCount++;
        staleDocumentSet.add(docId);
      } else {
        indexedClassDocs.add(docId);
      }
    } else if (docId.startsWith('xml:')) {
      if (!validXmlDocs.has(docId)) {
        staleEntryCount++;
        staleDocumentSet.add(docId);
      } else if (docId === 'xml:AndroidManifest.xml') {
        hasManifestEntry = true;
      }
    } else if (docId === 'resources:arsc') {
      if (!hasResources) {
        staleEntryCount++;
        staleDocumentSet.add(docId);
      } else {
        indexedResourceCount++;
      }
    }
  }

  let missingClassCount = 0;
  if (index.length < 25_000) {
    for (const clsDoc of validClassDocs) {
      if (!indexedClassDocs.has(clsDoc)) missingClassCount++;
    }
  }
  const missingResourceCount =
    hasResources && indexedResourceCount === 0 && index.length < 25_000 ? data.resources.length : 0;
  const missingManifestEntry = manifestHasComponentLines && !hasManifestEntry && index.length < 25_000;

  const issues: SearchIndexConsistencyIssue[] = [];
  if (duplicateIds.length > 0) {
    issues.push({
      code: 'DUPLICATE_ID',
      detail: `${duplicateIds.length} duplicate search index entry ID(s) detected.`,
    });
  }
  if (staleEntryCount > 0) {
    issues.push({
      code: 'STALE_DOCUMENT',
      detail: `${staleEntryCount} entr${staleEntryCount === 1 ? 'y references' : 'ies reference'} ${staleDocumentSet.size} removed/stale document(s).`,
    });
  }
  if (missingClassCount > 0) {
    issues.push({
      code: 'MISSING_CLASS',
      detail: `${missingClassCount} class document(s) missing from search index.`,
    });
  }
  if (missingResourceCount > 0) {
    issues.push({
      code: 'MISSING_RESOURCE',
      detail: `${missingResourceCount} ARSC resource entr${missingResourceCount === 1 ? 'y is' : 'ies are'} missing from search index.`,
    });
  }
  if (missingManifestEntry) {
    issues.push({
      code: 'MISSING_MANIFEST',
      detail: 'AndroidManifest.xml component entries are missing from search index.',
    });
  }

  return {
    healthy: issues.length === 0,
    entryCount: index.length,
    duplicateIdCount: duplicateIds.length,
    staleEntryCount,
    staleDocumentIds: Array.from(staleDocumentSet).slice(0, 20),
    missingClassCount,
    missingResourceCount,
    missingManifestEntry,
    issues,
    checkedAtEpochMs: Date.now(),
  };
}

export function rebuildSearchIndex(data: DecompilerProjectData): {
  index: SearchIndexEntry[];
  report: SearchIndexConsistencyReport;
} {
  const index = buildSearchIndex(data);
  const report = checkSearchIndexConsistency(index, data);
  return { index, report };
}

export function validateSafeRegex(pattern: string): string | null {
  if (pattern.length > 128) return 'Regex exceeds maximum safe length (128 chars).';
  // Reject classic nested quantifier catastrophic backtracking patterns (including brace repeats)
  if (/\([^)]*[+*][^)]*\)(?:[+*]|\{\d)/.test(pattern)) {
    return 'Unsafe nested quantifier detected in regex pattern.';
  }
  // Reject excessively large bounded repetition quantifiers (e.g. a{1000}, a{1,9999})
  const braceQuantifiers = pattern.matchAll(/\{(\d+)(?:,(\d*))?\}/g);
  for (const m of braceQuantifiers) {
    const min = Number(m[1]);
    const max = m[2] ? Number(m[2]) : min;
    if (min > 100 || max > 100) {
      return 'Regex repetition bound exceeds safe limit (100).';
    }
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
  options?: { maxDurationMs?: number; signal?: AbortSignal },
): {
  results: SearchIndexEntry[];
  error: string | null;
  totalMatched: number;
  truncated: boolean;
  cancelled: boolean;
  durationMs: number;
} {
  const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const elapsed = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startMs;

  if (!query.trim()) {
    return { results: [], error: null, totalMatched: 0, truncated: false, cancelled: false, durationMs: elapsed() };
  }
  if (options?.signal?.aborted) {
    return { results: [], error: null, totalMatched: 0, truncated: false, cancelled: true, durationMs: elapsed() };
  }

  let regex: RegExp | null = null;
  if (matchMode === 'REGEX') {
    const err = validateSafeRegex(query);
    if (err) {
      return { results: [], error: err, totalMatched: 0, truncated: false, cancelled: false, durationMs: elapsed() };
    }
    regex = new RegExp(query, caseSensitive ? '' : 'i');
  }

  const maxDurationMs = options?.maxDurationMs ?? 250;
  const normQuery = caseSensitive ? query : query.toLowerCase();
  const matched: SearchIndexEntry[] = [];
  let totalMatched = 0;

  for (let i = 0; i < index.length; i++) {
    if ((i & 63) === 0) {
      if (options?.signal?.aborted) {
        return {
          results: matched,
          error: null,
          totalMatched,
          truncated: totalMatched > matched.length,
          cancelled: true,
          durationMs: elapsed(),
        };
      }
      if (elapsed() > maxDurationMs) {
        return {
          results: matched,
          error: `Search paused after ${Math.round(maxDurationMs)}ms safety budget; narrow query or scope.`,
          totalMatched,
          truncated: true,
          cancelled: false,
          durationMs: elapsed(),
        };
      }
    }

    const item = index[i];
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

  return {
    results: matched,
    error: null,
    totalMatched,
    truncated: totalMatched > matched.length,
    cancelled: false,
    durationMs: elapsed(),
  };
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

export type CrossArtifactNodeKind =
  | 'MANIFEST_COMPONENT'
  | 'DEX_CLASS'
  | 'DEX_METHOD'
  | 'DEX_STRING'
  | 'RESOURCE'
  | 'NATIVE_LIB'
  | 'ASSET';

export type CrossArtifactConfidence = 'DECLARED' | 'STATIC_REFERENCE' | 'HEURISTIC_LINK';

export interface CrossArtifactLink {
  id: string;
  sourceKind: CrossArtifactNodeKind;
  sourceId: string;
  targetKind: CrossArtifactNodeKind;
  targetId: string;
  relation:
    | 'IMPLEMENTS_COMPONENT'
    | 'DECLARES_METHOD'
    | 'REFERENCES_STRING'
    | 'REFERENCES_RESOURCE'
    | 'BUNDLES_ASSET'
    | 'BUNDLES_NATIVE_LIB';
  confidence: CrossArtifactConfidence;
  provenance: string;
}

/**
 * Builds a project-scoped static cross-artifact index linking manifest components,
 * DEX classes/methods/strings, resources, native libraries, and assets.
 * Every link carries explicit provenance and confidence. Static relationships do
 * NOT prove runtime execution.
 */
export function buildCrossArtifactIndex(params: {
  manifestPackage?: string | null;
  components?: { name: string; kind: string }[];
  decompilerData?: DecompilerProjectData | null;
  nativeLibPaths?: string[];
  assetPaths?: string[];
}): CrossArtifactLink[] {
  const links: CrossArtifactLink[] = [];
  const pkg = params.manifestPackage ?? '';
  const data = params.decompilerData;
  const classByFqn = new Map<string, string>();
  const resourceNames = new Map<string, string>();

  if (data) {
    for (const res of data.resources) {
      resourceNames.set(res.name, res.resourceIdHex);
      resourceNames.set(`@${res.type}/${res.name}`, res.resourceIdHex);
    }

    for (const cls of data.classes) {
      const fqn = cls.descriptor.startsWith('L') && cls.descriptor.endsWith(';')
        ? cls.descriptor.slice(1, -1).replace(/\//g, '.')
        : cls.effectiveDisplayName;
      classByFqn.set(fqn, cls.descriptor);
      for (const m of cls.methods) {
        links.push({
          id: `xl_m_${cls.descriptor}_${m.stableId}`,
          sourceKind: 'DEX_CLASS',
          sourceId: cls.descriptor,
          targetKind: 'DEX_METHOD',
          targetId: m.stableId,
          relation: 'DECLARES_METHOD',
          confidence: 'DECLARED',
          provenance: `${cls.dexFileName}:class_data`,
        });
      }
      for (const str of cls.stringConstants) {
        links.push({
          id: `xl_s_${cls.descriptor}_${str.slice(0, 24)}`,
          sourceKind: 'DEX_CLASS',
          sourceId: cls.descriptor,
          targetKind: 'DEX_STRING',
          targetId: str,
          relation: 'REFERENCES_STRING',
          confidence: 'STATIC_REFERENCE',
          provenance: `${cls.dexFileName}:const-string`,
        });
        const resId = resourceNames.get(str);
        if (resId) {
          links.push({
            id: `xl_r_${cls.descriptor}_${resId}`,
            sourceKind: 'DEX_CLASS',
            sourceId: cls.descriptor,
            targetKind: 'RESOURCE',
            targetId: resId,
            relation: 'REFERENCES_RESOURCE',
            confidence: 'HEURISTIC_LINK',
            provenance: `${cls.dexFileName}:string-resource-match`,
          });
        }
      }
    }
  }

  for (const comp of params.components ?? []) {
    const resolvedFqn = comp.name.startsWith('.')
      ? `${pkg}${comp.name}`
      : comp.name.includes('.')
      ? comp.name
      : pkg
      ? `${pkg}.${comp.name}`
      : comp.name;
    const targetDesc = classByFqn.get(resolvedFqn);
    if (targetDesc) {
      links.push({
        id: `xl_c_${comp.kind}_${resolvedFqn}`,
        sourceKind: 'MANIFEST_COMPONENT',
        sourceId: `${comp.kind}:${comp.name}`,
        targetKind: 'DEX_CLASS',
        targetId: targetDesc,
        relation: 'IMPLEMENTS_COMPONENT',
        confidence: 'DECLARED',
        provenance: 'AndroidManifest.xml:component-name',
      });
    }
  }

  for (const libPath of params.nativeLibPaths ?? []) {
    links.push({
      id: `xl_n_${libPath}`,
      sourceKind: 'MANIFEST_COMPONENT',
      sourceId: pkg || 'package',
      targetKind: 'NATIVE_LIB',
      targetId: libPath,
      relation: 'BUNDLES_NATIVE_LIB',
      confidence: 'DECLARED',
      provenance: 'archive:lib/',
    });
  }

  for (const assetPath of params.assetPaths ?? []) {
    links.push({
      id: `xl_a_${assetPath}`,
      sourceKind: 'MANIFEST_COMPONENT',
      sourceId: pkg || 'package',
      targetKind: 'ASSET',
      targetId: assetPath,
      relation: 'BUNDLES_ASSET',
      confidence: 'DECLARED',
      provenance: 'archive:assets/',
    });
  }

  return links;
}

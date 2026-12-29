import { redactForPersistence } from '../store/redact.ts';
import { buildRepoDependencyGraph, classifyRepoFileLayer, type RepoDependencyGraph } from './graphFusion.ts';
import type { SupportedRepoLanguage } from './parser.ts';
import type { RepositoryIndexRecord, StoredRepoSymbol } from './scanner.ts';

export interface BoundedContextItem {
  filePath: string;
  symbolName: string;
  symbolKind: string;
  language: SupportedRepoLanguage;
  lineNumber: number;
  signature: string;
  score: number;
  reason: string;
}

export interface BoundedRepoContextResult {
  repoKey: string;
  query: string;
  indexRevision: number | null;
  indexStatus: RepositoryIndexRecord['status'] | 'missing';
  isStale: boolean;
  items: BoundedContextItem[];
  omittedCount: number;
  truncated: boolean;
  charCount: number;
  maxChars: number;
  contextBlock: string;
  disclosures: string[];
}

function tokenizeQuery(query: string): string[] {
  const parts = query
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  return Array.from(new Set(parts)).slice(0, 24);
}

/**
 * Retrieves bounded, secret-redacted, relevance-ranked repository context for an agent turn.
 * Boosts exact symbol matches, focus paths, and 1-hop import neighbors from the dependency graph.
 */
export function retrieveBoundedRepoContext(input: {
  repoKey: string;
  query: string;
  symbols: readonly StoredRepoSymbol[];
  index?: RepositoryIndexRecord | null;
  repoGraph?: RepoDependencyGraph;
  focusPaths?: readonly string[];
  preferredLanguages?: readonly SupportedRepoLanguage[];
  maxChars?: number;
  maxItems?: number;
}): BoundedRepoContextResult {
  const maxChars = Math.max(256, Math.min(32000, Math.floor(input.maxChars ?? 4000)));
  const maxItems = Math.max(1, Math.min(120, Math.floor(input.maxItems ?? 30)));
  const indexStatus = input.index?.status ?? 'missing';
  const indexRevision = input.index?.indexRevision ?? null;
  const isStale = indexStatus === 'stale';
  const disclosures: string[] = [];

  if (indexStatus === 'missing') {
    disclosures.push('No repository index is available yet; returning empty bounded context.');
  } else if (isStale) {
    disclosures.push('Repository index is marked stale; retrieved symbols may lag current source files.');
  } else if (indexStatus === 'partial') {
    disclosures.push('Repository index is partial; some files were skipped or partially parsed.');
  }

  if (input.symbols.length === 0) {
    return {
      repoKey: input.repoKey,
      query: input.query,
      indexRevision,
      indexStatus,
      isStale,
      items: [],
      omittedCount: 0,
      truncated: false,
      charCount: 0,
      maxChars,
      contextBlock: '',
      disclosures,
    };
  }

  const tokens = tokenizeQuery(input.query);
  const focusSet = new Set(
    (input.focusPaths ?? []).map((p) => p.trim().replaceAll('\\', '/').replace(/^\/+/, '').toLowerCase()),
  );
  const langSet =
    input.preferredLanguages && input.preferredLanguages.length > 0
      ? new Set(input.preferredLanguages)
      : null;

  const graph =
    input.repoGraph ??
    buildRepoDependencyGraph({
      repoKey: input.repoKey,
      indexRevision,
      symbols: input.symbols,
    });

  const neighborFiles = new Set<string>();
  if (focusSet.size > 0) {
    for (const edge of graph.edges) {
      if (focusSet.has(edge.fromFile.toLowerCase())) neighborFiles.add(edge.toFile.toLowerCase());
      if (focusSet.has(edge.toFile.toLowerCase())) neighborFiles.add(edge.fromFile.toLowerCase());
    }
  }

  const scored: BoundedContextItem[] = [];
  for (const sym of input.symbols) {
    const fileLower = sym.filePath.toLowerCase();
    const symLower = sym.symbolName.toLowerCase();
    const sigLower = sym.signature.toLowerCase();
    const impLower = sym.imports.join(' ').toLowerCase();

    let score = 0;
    const reasons: string[] = [];

    if (focusSet.has(fileLower)) {
      score += 12;
      reasons.push('focus_path');
    } else if (neighborFiles.has(fileLower)) {
      score += 5;
      reasons.push('neighbor_1hop');
    }

    if (langSet && langSet.has(sym.language)) {
      score += 2;
      reasons.push('preferred_lang');
    }

    let matchedTokens = 0;
    for (const tok of tokens) {
      if (symLower === tok) {
        score += 10;
        matchedTokens += 1;
        reasons.push('exact_symbol');
      } else if (symLower.includes(tok)) {
        score += 5;
        matchedTokens += 1;
      } else if (fileLower.includes(tok)) {
        score += 3;
        matchedTokens += 1;
      } else if (sigLower.includes(tok) || impLower.includes(tok)) {
        score += 2;
        matchedTokens += 1;
      }
    }

    if (matchedTokens > 0) {
      reasons.push(`tokens:${matchedTokens}`);
    }

    // Prefer source contracts over generic headings/json keys when tied
    const layer = classifyRepoFileLayer(sym.filePath);
    if (score > 0 && layer !== 'docs') {
      score += 0.5;
    }

    if (score <= 0) continue;

    scored.push({
      filePath: sym.filePath,
      symbolName: sym.symbolName,
      symbolKind: sym.symbolKind,
      language: sym.language,
      lineNumber: sym.lineNumber,
      signature: String(redactForPersistence(sym.signature)).slice(0, 200),
      score,
      reason: Array.from(new Set(reasons)).slice(0, 4).join(','),
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.filePath.localeCompare(b.filePath) ||
      a.lineNumber - b.lineNumber,
  );

  const headerLines = [
    `[Repository Index: ${input.repoKey} | rev=${indexRevision ?? 'none'} | status=${indexStatus}]`,
  ];
  let usedChars = headerLines[0]!.length;
  const accepted: BoundedContextItem[] = [];
  const formattedLines: string[] = [...headerLines];
  let omittedCount = 0;

  for (const item of scored) {
    if (accepted.length >= maxItems) {
      omittedCount += 1;
      continue;
    }
    const line = `- ${item.filePath}:${item.lineNumber} (${item.symbolKind} ${item.symbolName}) :: ${item.signature}`;
    const safeLine = String(redactForPersistence(line));
    const projectedLen = usedChars + 1 + safeLine.length;
    if (projectedLen > maxChars) {
      omittedCount += 1;
      continue;
    }
    accepted.push(item);
    formattedLines.push(safeLine);
    usedChars = projectedLen;
  }

  const truncated = omittedCount > 0;
  if (truncated) {
    const note = `... (${omittedCount} lower-ranked symbol(s) omitted for context budget)`;
    if (usedChars + 1 + note.length <= maxChars) {
      formattedLines.push(note);
    }
  }

  const contextBlock = accepted.length > 0 ? formattedLines.join('\n') : '';

  return {
    repoKey: input.repoKey,
    query: input.query,
    indexRevision,
    indexStatus,
    isStale,
    items: accepted,
    omittedCount,
    truncated,
    charCount: contextBlock.length,
    maxChars,
    contextBlock,
    disclosures,
  };
}

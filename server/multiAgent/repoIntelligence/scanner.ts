import crypto from 'node:crypto';
import {
  parseRepositoryFile,
  type RepoParseStatus,
  type RepoSymbolKind,
  type SupportedRepoLanguage,
} from './parser.ts';

export interface RepoFileInput {
  path: string;
  content: string;
  byteSize?: number;
}

export interface StoredRepoSymbol {
  id: string;
  indexId: string;
  ownerId: string;
  filePath: string;
  contentHash: string;
  language: SupportedRepoLanguage;
  symbolName: string;
  symbolKind: RepoSymbolKind;
  lineNumber: number;
  signature: string;
  imports: string[];
  parseStatus: RepoParseStatus;
  createdAt: string;
}

export interface RepoIndexStats {
  totalInputFiles: number;
  indexedFiles: number;
  unchangedFiles: number;
  reparsedFiles: number;
  removedFiles: number;
  skippedIgnored: number;
  skippedOversized: number;
  skippedBinary: number;
  unsupportedFiles: number;
  partialFiles: number;
  totalSymbols: number;
  durationMs: number;
}

export interface RepositoryIndexRecord {
  indexId: string;
  ownerId: string;
  repoKey: string;
  projectId: string | null;
  baseRevision: string;
  indexRevision: number;
  status: 'ready' | 'stale' | 'partial';
  fileHashes: Record<string, string>;
  stats: RepoIndexStats;
  disclosures: string[];
  createdAt: string;
  updatedAt: string;
}

export const DEFAULT_MAX_FILE_BYTES = 256 * 1024;
const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.gradle',
  '.idea',
  '.next',
  'coverage',
  '.playwright-cli',
]);
const IGNORED_EXTENSIONS = ['.jks', '.keystore', '.p12', '.pfx', '.pem', '.key', '.apk', '.apks', '.xapk', '.dex', '.so', '.png', '.jpg', '.jpeg', '.webp', '.zip', '.tar', '.gz'];

export function normalizeSafeRepoPath(rawPath: string): string | null {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  const normalized = rawPath.trim().replaceAll('\\', '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0')) return null;
  const segments = normalized.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) return null;
  return segments.join('/');
}

export function shouldIgnoreRepoPath(normalizedPath: string): boolean {
  const lower = normalizedPath.toLowerCase();
  const segments = lower.split('/');
  if (segments.some((s) => IGNORED_PATH_SEGMENTS.has(s))) return true;
  if (segments.some((s) => s === '.env' || (s.startsWith('.env.') && !s.endsWith('.example')))) {
    return true;
  }
  return IGNORED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function hashFileContent(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 24);
}

export interface IncrementalScanInput {
  ownerId: string;
  repoKey: string;
  projectId: string | null;
  baseRevision: string;
  files: readonly RepoFileInput[];
  previousIndex?: RepositoryIndexRecord | null;
  previousSymbols?: readonly StoredRepoSymbol[];
  maxFileBytes?: number;
  nowIso?: string;
}

export interface IncrementalScanResult {
  index: RepositoryIndexRecord;
  symbols: StoredRepoSymbol[];
  changedPaths: string[];
  removedPaths: string[];
}

/**
 * Pure content-hash incremental repository scanner.
 * Re-parses ONLY files whose content hash changed (or are newly added),
 * drops deleted files, redacts secrets, and reports incomplete/skipped files truthfully.
 */
export function scanRepositoryIncremental(input: IncrementalScanInput): IncrementalScanResult {
  const startedMs = Date.now();
  const nowIso = input.nowIso ?? new Date().toISOString();
  const maxBytes = Math.max(1024, input.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);

  const prevHashes = input.previousIndex?.fileHashes ?? {};
  const prevSymbolsByFile = new Map<string, StoredRepoSymbol[]>();
  for (const sym of input.previousSymbols ?? []) {
    const list = prevSymbolsByFile.get(sym.filePath) ?? [];
    list.push(sym);
    prevSymbolsByFile.set(sym.filePath, list);
  }

  const indexId =
    input.previousIndex?.indexId ??
    `ridx_${crypto.createHash('sha1').update(`${input.ownerId}:${input.repoKey}`).digest('hex').slice(0, 16)}`;
  const nextRevision = (input.previousIndex?.indexRevision ?? 0) + 1;

  const nextHashes: Record<string, string> = {};
  const nextSymbols: StoredRepoSymbol[] = [];
  const disclosures: string[] = [];
  const changedPaths: string[] = [];

  let unchangedFiles = 0;
  let reparsedFiles = 0;
  let skippedIgnored = 0;
  let skippedOversized = 0;
  let skippedBinary = 0;
  let unsupportedFiles = 0;
  let partialFiles = 0;
  let symCounter = 0;

  for (const file of input.files) {
    const normalized = normalizeSafeRepoPath(file.path);
    if (!normalized || shouldIgnoreRepoPath(normalized)) {
      skippedIgnored += 1;
      continue;
    }

    const byteSize = file.byteSize ?? Buffer.byteLength(file.content, 'utf8');
    if (byteSize > maxBytes) {
      skippedOversized += 1;
      if (disclosures.length < 100) {
        disclosures.push(`Skipped oversized file "${normalized}" (${byteSize} bytes > ${maxBytes}).`);
      }
      continue;
    }

    const hash = hashFileContent(file.content);
    nextHashes[normalized] = hash;

    if (prevHashes[normalized] === hash && prevSymbolsByFile.has(normalized)) {
      unchangedFiles += 1;
      const reused = prevSymbolsByFile.get(normalized)!;
      for (const s of reused) nextSymbols.push(s);
      continue;
    }

    changedPaths.push(normalized);
    reparsedFiles += 1;
    const parsed = parseRepositoryFile(normalized, file.content);
    if (parsed.disclosure && disclosures.length < 100) {
      disclosures.push(parsed.disclosure);
    }
    if (parsed.parseStatus === 'skipped_binary') skippedBinary += 1;
    if (parsed.parseStatus === 'unsupported') unsupportedFiles += 1;
    if (parsed.parseStatus === 'partial') partialFiles += 1;

    if (parsed.symbols.length === 0 && parsed.imports.length > 0) {
      symCounter += 1;
      nextSymbols.push({
        id: `rsym_${nextRevision}_${symCounter}`,
        indexId,
        ownerId: input.ownerId,
        filePath: normalized,
        contentHash: hash,
        language: parsed.language,
        symbolName: normalized.split('/').pop() ?? normalized,
        symbolKind: 'const',
        lineNumber: 1,
        signature: normalized,
        imports: parsed.imports,
        parseStatus: parsed.parseStatus,
        createdAt: nowIso,
      });
    } else {
      for (let i = 0; i < parsed.symbols.length; i++) {
        const s = parsed.symbols[i]!;
        symCounter += 1;
        nextSymbols.push({
          id: `rsym_${nextRevision}_${symCounter}`,
          indexId,
          ownerId: input.ownerId,
          filePath: normalized,
          contentHash: hash,
          language: parsed.language,
          symbolName: s.symbolName,
          symbolKind: s.symbolKind,
          lineNumber: s.lineNumber,
          signature: s.signature,
          imports: i === 0 ? parsed.imports : [],
          parseStatus: parsed.parseStatus,
          createdAt: nowIso,
        });
      }
    }
  }

  const removedPaths = Object.keys(prevHashes).filter((oldPath) => !(oldPath in nextHashes));
  const durationMs = Math.max(0, Date.now() - startedMs);
  const stats: RepoIndexStats = {
    totalInputFiles: input.files.length,
    indexedFiles: Object.keys(nextHashes).length,
    unchangedFiles,
    reparsedFiles,
    removedFiles: removedPaths.length,
    skippedIgnored,
    skippedOversized,
    skippedBinary,
    unsupportedFiles,
    partialFiles,
    totalSymbols: nextSymbols.length,
    durationMs,
  };

  const status: RepositoryIndexRecord['status'] =
    partialFiles > 0 || skippedOversized > 0 ? 'partial' : 'ready';

  return {
    index: {
      indexId,
      ownerId: input.ownerId,
      repoKey: input.repoKey,
      projectId: input.projectId,
      baseRevision: input.baseRevision,
      indexRevision: nextRevision,
      status,
      fileHashes: nextHashes,
      stats,
      disclosures,
      createdAt: input.previousIndex?.createdAt ?? nowIso,
      updatedAt: nowIso,
    },
    symbols: nextSymbols,
    changedPaths,
    removedPaths,
  };
}

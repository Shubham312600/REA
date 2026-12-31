import ts from 'typescript';
import { redactForPersistence } from '../store/redact.ts';
import type {
  ParsedFileResult,
  ParsedSymbolRecord,
  RepoParseStatus,
  RepoSymbolKind,
  SupportedRepoLanguage,
} from './parser.ts';
import { normalizeSafeRepoPath } from './scanner.ts';

export interface ParsedFileAstResult extends ParsedFileResult {
  parserEngine: 'typescript_ast';
  syntaxErrorCount: number;
  dynamicImports: string[];
  isGenerated: boolean;
}

export interface SemanticRenameEdit {
  filePath: string;
  start: number;
  length: number;
  end: number;
  line: number;
  column: number;
  oldText: string;
  newText: string;
  isWriteAccess: boolean;
  isDefinition: boolean;
  previewLine: string;
}

export interface SemanticRenameFileResult {
  filePath: string;
  editCount: number;
  edits: SemanticRenameEdit[];
  updatedContent: string;
}

export interface SemanticRenamePreviewResult {
  ok: boolean;
  code:
    | 'OK'
    | 'INVALID_IDENTIFIER'
    | 'INVALID_PATH'
    | 'GENERATED_FILE_BLOCKED'
    | 'FILE_NOT_FOUND'
    | 'SYMBOL_NOT_FOUND'
    | 'AMBIGUOUS_SYMBOL'
    | 'RENAME_DENIED';
  reason: string;
  targetFile: string;
  oldName: string;
  newName: string;
  totalEdits: number;
  files: SemanticRenameFileResult[];
  skippedGeneratedFiles: string[];
  diagnostics: string[];
  validationStatus: 'clean' | 'warnings' | 'blocked';
  parserEngine: 'typescript_ast';
}

export interface SemanticRenameRequest {
  files: ReadonlyArray<{ path: string; content: string }>;
  targetFile: string;
  symbolName: string;
  newName: string;
  /** Optional 1-indexed line number to disambiguate overloaded or shadowed names. */
  line?: number;
  /** Optional 1-indexed column number. */
  column?: number;
  allowGenerated?: boolean;
}

const VALID_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const JS_RESERVED_WORDS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete',
  'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if',
  'import', 'in', 'instanceof', 'let', 'new', 'null', 'return', 'super', 'switch', 'this',
  'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'await', 'async',
  'implements', 'interface', 'package', 'private', 'protected', 'public', 'static',
]);

const GENERATED_HEADER_RE =
  /(@generated\b|do not edit|auto-?generated\s+(?:file|code|by)|this file was generated)/i;

function getScriptKind(filePath: string): ts.ScriptKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function getLineNumber(sourceFile: ts.SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function safeSignature(raw: string): string {
  const firstLine = raw.split(/\r?\n/, 1)[0] ?? raw;
  return String(redactForPersistence(firstLine.trim())).slice(0, 220);
}

function pushUnique(
  out: ParsedSymbolRecord[],
  seen: Set<string>,
  symbol: ParsedSymbolRecord,
  maxSymbols = 250,
): void {
  if (out.length >= maxSymbols) return;
  const key = `${symbol.symbolKind}:${symbol.symbolName}:${symbol.lineNumber}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({
    ...symbol,
    symbolName: symbol.symbolName.slice(0, 140),
    signature: safeSignature(symbol.signature),
  });
}

/**
 * Detects generated, declaration, minified, or vendor-owned files that should
 * not be mutated by automated semantic edits without explicit policy approval.
 */
export function isGeneratedOrVendorFile(filePath: string, content: string): boolean {
  const normalized = filePath.replaceAll('\\', '/').toLowerCase();
  if (
    normalized.includes('/node_modules/') ||
    normalized.startsWith('node_modules/') ||
    normalized.includes('/dist/') ||
    normalized.startsWith('dist/') ||
    normalized.includes('/build/') ||
    normalized.startsWith('build/') ||
    normalized.includes('/vendor/') ||
    normalized.startsWith('vendor/') ||
    normalized.endsWith('.min.js') ||
    normalized.endsWith('.d.ts')
  ) {
    return true;
  }
  const header = content.slice(0, 800);
  return GENERATED_HEADER_RE.test(header);
}

/**
 * Parses TypeScript/JavaScript source via the TypeScript Compiler API AST,
 * ignoring comments and string literals for imports and declarations while
 * surfacing syntax diagnostics truthfully as `partial`.
 */
export function parseTypeScriptWithAst(
  filePath: string,
  content: string,
  language: SupportedRepoLanguage = 'typescript',
): ParsedFileAstResult {
  const scriptKind = getScriptKind(filePath);
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );

  const symbols: ParsedSymbolRecord[] = [];
  const seen = new Set<string>();
  const imports = new Set<string>();
  const dynamicImports = new Set<string>();
  const isGenerated = isGeneratedOrVendorFile(filePath, content);

  const nodeSnippet = (node: ts.Node): string =>
    content.slice(node.getStart(sourceFile), Math.min(node.end, node.getStart(sourceFile) + 260));

  const visit = (node: ts.Node, insideClass: boolean): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.add(node.moduleSpecifier.text.slice(0, 200));
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.add(node.moduleSpecifier.text.slice(0, 200));
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      imports.add(node.moduleReference.expression.text.slice(0, 200));
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0]!;
      if (ts.isStringLiteralLike(firstArg)) {
        const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
        const isRequire =
          ts.isIdentifier(node.expression) && node.expression.text === 'require';
        if (isDynamicImport || isRequire) {
          const spec = firstArg.text.slice(0, 200);
          imports.add(spec);
          dynamicImports.add(spec);
        }
      }
    }

    if (ts.isFunctionDeclaration(node) && node.name && node.parent === sourceFile) {
      pushUnique(symbols, seen, {
        symbolName: node.name.text,
        symbolKind: 'function',
        lineNumber: getLineNumber(sourceFile, node.name.getStart(sourceFile)),
        signature: nodeSnippet(node),
      });
    } else if (ts.isClassDeclaration(node) && node.name) {
      pushUnique(symbols, seen, {
        symbolName: node.name.text,
        symbolKind: 'class',
        lineNumber: getLineNumber(sourceFile, node.name.getStart(sourceFile)),
        signature: nodeSnippet(node),
      });
      for (const member of node.members) {
        if (
          ts.isMethodDeclaration(member) &&
          member.name &&
          ts.isIdentifier(member.name)
        ) {
          pushUnique(symbols, seen, {
            symbolName: member.name.text,
            symbolKind: 'method',
            lineNumber: getLineNumber(sourceFile, member.name.getStart(sourceFile)),
            signature: nodeSnippet(member),
          });
        }
      }
    } else if (ts.isInterfaceDeclaration(node)) {
      pushUnique(symbols, seen, {
        symbolName: node.name.text,
        symbolKind: 'interface',
        lineNumber: getLineNumber(sourceFile, node.name.getStart(sourceFile)),
        signature: nodeSnippet(node),
      });
    } else if (ts.isTypeAliasDeclaration(node)) {
      pushUnique(symbols, seen, {
        symbolName: node.name.text,
        symbolKind: 'type',
        lineNumber: getLineNumber(sourceFile, node.name.getStart(sourceFile)),
        signature: nodeSnippet(node),
      });
    } else if (ts.isEnumDeclaration(node)) {
      pushUnique(symbols, seen, {
        symbolName: node.name.text,
        symbolKind: 'enum',
        lineNumber: getLineNumber(sourceFile, node.name.getStart(sourceFile)),
        signature: nodeSnippet(node),
      });
    } else if (ts.isVariableStatement(node) && !insideClass && node.parent === sourceFile) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          const isFuncInit =
            decl.initializer &&
            (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer));
          const kind: RepoSymbolKind = isFuncInit ? 'function' : 'const';
          pushUnique(symbols, seen, {
            symbolName: decl.name.text,
            symbolKind: kind,
            lineNumber: getLineNumber(sourceFile, decl.name.getStart(sourceFile)),
            signature: nodeSnippet(node),
          });
        }
      }
    }

    const nextInsideClass = insideClass || ts.isClassDeclaration(node);
    ts.forEachChild(node, (child) => visit(child, nextInsideClass));
  };

  visit(sourceFile, false);

  const parseDiagnostics =
    (sourceFile as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  const syntaxErrorCount = parseDiagnostics.length;
  let disclosure: string | undefined;
  let parseStatus: RepoParseStatus = 'parsed';

  if (syntaxErrorCount > 0) {
    const first = parseDiagnostics[0]!;
    const msg = ts.flattenDiagnosticMessageText(first.messageText, ' ');
    const line =
      typeof first.start === 'number' ? getLineNumber(sourceFile, first.start) : 1;
    parseStatus = 'partial';
    disclosure = `TypeScript AST reported ${syntaxErrorCount} syntax diagnostic(s) (first at line ${line}: ${msg.slice(0, 140)}).`;
  } else if (isGenerated) {
    disclosure = `File "${filePath}" appears generated or vendored; semantic edits are blocked by default.`;
  }

  return {
    language,
    parseStatus,
    symbols,
    imports: Array.from(imports).slice(0, 200),
    dynamicImports: Array.from(dynamicImports).slice(0, 100),
    disclosure,
    parserEngine: 'typescript_ast',
    syntaxErrorCount,
    isGenerated,
  };
}

function failPreview(
  code: SemanticRenamePreviewResult['code'],
  reason: string,
  targetFile: string,
  oldName: string,
  newName: string,
): SemanticRenamePreviewResult {
  return {
    ok: false,
    code,
    reason,
    targetFile,
    oldName,
    newName,
    totalEdits: 0,
    files: [],
    skippedGeneratedFiles: [],
    diagnostics: [],
    validationStatus: 'blocked',
    parserEngine: 'typescript_ast',
  };
}

function buildPreviewLine(content: string, start: number, newText: string, length: number): string {
  const lineStart = content.lastIndexOf('\n', start - 1) + 1;
  const lineEndRaw = content.indexOf('\n', start + length);
  const lineEnd = lineEndRaw === -1 ? content.length : lineEndRaw;
  const raw =
    content.slice(lineStart, start) + newText + content.slice(start + length, lineEnd);
  return String(redactForPersistence(raw.trim())).slice(0, 240);
}

function findMatchingDeclarationPositions(
  sourceFile: ts.SourceFile,
  symbolName: string,
  filterLine?: number,
): number[] {
  const matches: number[] = [];
  const recordIfMatch = (nameNode: ts.Node | undefined): void => {
    if (!nameNode || !ts.isIdentifier(nameNode) || nameNode.text !== symbolName) return;
    const pos = nameNode.getStart(sourceFile);
    if (filterLine !== undefined && getLineNumber(sourceFile, pos) !== filterLine) return;
    matches.push(pos);
  };

  const walk = (node: ts.Node): void => {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertySignature(node) ||
      ts.isParameter(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isImportSpecifier(node)
    ) {
      recordIfMatch(node.name);
    } else if (ts.isImportClause(node) && node.name) {
      recordIfMatch(node.name);
    }
    ts.forEachChild(node, walk);
  };
  walk(sourceFile);
  return matches;
}

/**
 * Preview-only semantic rename using an in-memory TypeScript LanguageService.
 * Distinguishes real AST symbol references from comments/strings/shadowed locals,
 * refuses ambiguous targets, invalid identifiers, and generated/vendor files, and
 * returns updated file buffers for isolated patch-overlay staging (never mutates disk).
 */
export function previewSemanticRename(input: SemanticRenameRequest): SemanticRenamePreviewResult {
  const oldName = input.symbolName.trim();
  const newName = input.newName.trim();
  const targetFile = normalizeSafeRepoPath(input.targetFile);

  if (!targetFile) {
    return failPreview('INVALID_PATH', 'targetFile must be a valid relative path without traversal.', input.targetFile, oldName, newName);
  }
  if (!VALID_IDENTIFIER_RE.test(oldName) || !VALID_IDENTIFIER_RE.test(newName)) {
    return failPreview('INVALID_IDENTIFIER', 'Both symbolName and newName must be valid JavaScript/TypeScript identifiers.', targetFile, oldName, newName);
  }
  if (JS_RESERVED_WORDS.has(newName)) {
    return failPreview('INVALID_IDENTIFIER', `"${newName}" is a reserved keyword and cannot be used as a rename target.`, targetFile, oldName, newName);
  }
  if (oldName === newName) {
    return failPreview('INVALID_IDENTIFIER', 'newName must differ from symbolName.', targetFile, oldName, newName);
  }

  const virtualFiles = new Map<string, string>();
  for (const file of input.files) {
    const safePath = normalizeSafeRepoPath(file.path);
    if (!safePath) {
      return failPreview('INVALID_PATH', `Rejected unsafe file path "${file.path}".`, targetFile, oldName, newName);
    }
    virtualFiles.set(safePath, file.content);
  }

  const targetContent = virtualFiles.get(targetFile);
  if (targetContent === undefined) {
    return failPreview('FILE_NOT_FOUND', `Target file "${targetFile}" was not provided in virtual workspace.`, targetFile, oldName, newName);
  }
  if (!input.allowGenerated && isGeneratedOrVendorFile(targetFile, targetContent)) {
    return failPreview(
      'GENERATED_FILE_BLOCKED',
      `Target file "${targetFile}" is generated or vendored; pass allowGenerated only with explicit policy approval.`,
      targetFile,
      oldName,
      newName,
    );
  }

  const fileNames = Array.from(virtualFiles.keys());
  const virtualRoot = '/__rea_virtual__/';
  const toAbs = (rel: string): string => `${virtualRoot}${rel}`;
  const toRel = (abs: string): string =>
    abs.startsWith(virtualRoot) ? abs.slice(virtualRoot.length) : abs;

  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
    checkJs: false,
    jsx: ts.JsxEmit.ReactJSX,
    strict: false,
    skipLibCheck: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    noLib: true,
  };

  const resolveVirtualPath = (fileName: string): string | undefined => {
    const rel = toRel(fileName).replace(/^\/+/, '');
    if (virtualFiles.has(rel)) return rel;
    for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs']) {
      if (virtualFiles.has(`${rel}${ext}`)) return `${rel}${ext}`;
    }
    return undefined;
  };

  const serviceHost: ts.LanguageServiceHost = {
    getScriptFileNames: () => fileNames.map(toAbs),
    getScriptVersion: () => '1',
    getScriptSnapshot: (fileName) => {
      const key = resolveVirtualPath(fileName);
      if (!key) return undefined;
      return ts.ScriptSnapshot.fromString(virtualFiles.get(key)!);
    },
    getCurrentDirectory: () => virtualRoot,
    getCompilationSettings: () => compilerOptions,
    getDefaultLibFileName: () => '',
    fileExists: (fileName) => resolveVirtualPath(fileName) !== undefined,
    readFile: (fileName) => {
      const key = resolveVirtualPath(fileName);
      return key ? virtualFiles.get(key) : undefined;
    },
    resolveModuleNameLiterals: (moduleLiterals, containingFile) => {
      const containingDir = containingFile.slice(0, containingFile.lastIndexOf('/'));
      return moduleLiterals.map((literal) => {
        const spec = literal.text;
        if (!spec.startsWith('.')) {
          return { resolvedModule: undefined };
        }
        const combined = `${containingDir}/${spec}`
          .split('/')
          .reduce<string[]>((parts, seg) => {
            if (!seg || seg === '.') return parts;
            if (seg === '..') parts.pop();
            else parts.push(seg);
            return parts;
          }, [])
          .join('/');
        const baseCandidates = [combined];
        if (combined.endsWith('.js')) {
          baseCandidates.push(combined.slice(0, -3) + '.ts', combined.slice(0, -3) + '.tsx');
        }
        for (const base of baseCandidates) {
          for (const ext of ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx']) {
            const rel = toRel(`/${base}${ext}`).replace(/^\/+/, '');
            if (virtualFiles.has(rel)) {
              const extension = rel.endsWith('.tsx')
                ? ts.Extension.Tsx
                : rel.endsWith('.jsx')
                  ? ts.Extension.Jsx
                  : rel.endsWith('.js') || rel.endsWith('.mjs')
                    ? ts.Extension.Js
                    : ts.Extension.Ts;
              return {
                resolvedModule: {
                  resolvedFileName: toAbs(rel),
                  isExternalLibraryImport: false,
                  extension,
                },
              };
            }
          }
        }
        return { resolvedModule: undefined };
      });
    },
  };

  const languageService = ts.createLanguageService(serviceHost, ts.createDocumentRegistry());
  const absTarget = toAbs(targetFile);
  const targetSourceFile = languageService.getProgram()?.getSourceFile(absTarget);
  if (!targetSourceFile) {
    languageService.dispose();
    return failPreview('FILE_NOT_FOUND', `LanguageService failed to load "${targetFile}".`, targetFile, oldName, newName);
  }

  let targetPos: number | undefined;
  if (input.line !== undefined && input.column !== undefined) {
    const lineIdx = Math.max(0, input.line - 1);
    const colIdx = Math.max(0, input.column - 1);
    const candidate = targetSourceFile.getPositionOfLineAndCharacter(lineIdx, colIdx);
    targetPos = candidate;
  } else {
    const matches = findMatchingDeclarationPositions(targetSourceFile, oldName, input.line);
    if (matches.length === 0) {
      languageService.dispose();
      return failPreview(
        'SYMBOL_NOT_FOUND',
        `No declaration named "${oldName}" found in "${targetFile}"${input.line ? ` on line ${input.line}` : ''}.`,
        targetFile,
        oldName,
        newName,
      );
    }
    if (matches.length > 1) {
      const lines = matches.map((m) => getLineNumber(targetSourceFile, m));
      languageService.dispose();
      return failPreview(
        'AMBIGUOUS_SYMBOL',
        `Found ${matches.length} declarations named "${oldName}" in "${targetFile}" (lines ${lines.join(', ')}); specify line/column to disambiguate.`,
        targetFile,
        oldName,
        newName,
      );
    }
    targetPos = matches[0]!;
  }

  const renameInfo = languageService.getRenameInfo(absTarget, targetPos, {
    allowRenameOfImportPath: false,
  });
  if (!renameInfo.canRename) {
    languageService.dispose();
    return failPreview(
      'RENAME_DENIED',
      renameInfo.localizedErrorMessage || `Symbol "${oldName}" cannot be safely renamed.`,
      targetFile,
      oldName,
      newName,
    );
  }

  const locations = languageService.findRenameLocations(absTarget, targetPos, false, false, true);
  if (!locations || locations.length === 0) {
    languageService.dispose();
    return failPreview('SYMBOL_NOT_FOUND', `No renameable references found for "${oldName}".`, targetFile, oldName, newName);
  }

  // Group locations per file and check for generated/vendor files
  const byFile = new Map<string, ts.RenameLocation[]>();
  const skippedGeneratedFiles: string[] = [];
  for (const loc of locations) {
    const rel = toRel(loc.fileName);
    const content = virtualFiles.get(rel);
    if (content === undefined) continue;
    if (!input.allowGenerated && isGeneratedOrVendorFile(rel, content)) {
      if (!skippedGeneratedFiles.includes(rel)) skippedGeneratedFiles.push(rel);
      continue;
    }
    const list = byFile.get(rel) ?? [];
    list.push(loc);
    byFile.set(rel, list);
  }

  const fileResults: SemanticRenameFileResult[] = [];
  let totalEdits = 0;
  const diagnostics: string[] = [];

  for (const [rel, locs] of byFile.entries()) {
    const content = virtualFiles.get(rel)!;
    const sf = languageService.getProgram()?.getSourceFile(toAbs(rel));
    // Deduplicate identical spans and sort descending to apply safely without offset shift
    const uniqueMap = new Map<string, ts.RenameLocation>();
    for (const loc of locs) {
      uniqueMap.set(`${loc.textSpan.start}:${loc.textSpan.length}`, loc);
    }
    const orderedAsc = Array.from(uniqueMap.values()).sort(
      (a, b) => a.textSpan.start - b.textSpan.start,
    );
    const edits: SemanticRenameEdit[] = orderedAsc.map((loc) => {
      const start = loc.textSpan.start;
      const length = loc.textSpan.length;
      const end = start + length;
      const lc = sf
        ? sf.getLineAndCharacterOfPosition(start)
        : { line: 0, character: 0 };
      const isDefinition =
        rel === targetFile && start <= targetPos! && end >= targetPos!;
      return {
        filePath: rel,
        start,
        length,
        end,
        line: lc.line + 1,
        column: lc.character + 1,
        oldText: content.slice(start, end),
        newText: newName,
        isWriteAccess: Boolean((loc as { isWriteAccess?: boolean }).isWriteAccess),
        isDefinition,
        previewLine: buildPreviewLine(content, start, newName, length),
      };
    });

    let updated = content;
    for (let i = orderedAsc.length - 1; i >= 0; i--) {
      const loc = orderedAsc[i]!;
      updated =
        updated.slice(0, loc.textSpan.start) +
        newName +
        updated.slice(loc.textSpan.start + loc.textSpan.length);
    }

    totalEdits += edits.length;
    fileResults.push({
      filePath: rel,
      editCount: edits.length,
      edits,
      updatedContent: updated,
    });

    // Collect syntactic diagnostics on the transformed file
    const postAst = ts.createSourceFile(
      rel,
      updated,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(rel),
    );
    const postDiags =
      (postAst as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
    for (const d of postDiags.slice(0, 5)) {
      const msg = ts.flattenDiagnosticMessageText(d.messageText, ' ');
      diagnostics.push(`${rel}: ${msg.slice(0, 160)}`);
    }
  }

  languageService.dispose();

  if (skippedGeneratedFiles.length > 0) {
    diagnostics.push(
      `Skipped ${skippedGeneratedFiles.length} generated/vendor file(s): ${skippedGeneratedFiles.join(', ')}.`,
    );
  }

  return {
    ok: true,
    code: 'OK',
    reason: `Prepared ${totalEdits} semantic rename edit(s) across ${fileResults.length} file(s) in preview mode (disk untouched).`,
    targetFile,
    oldName,
    newName,
    totalEdits,
    files: fileResults,
    skippedGeneratedFiles,
    diagnostics,
    validationStatus: diagnostics.length > 0 ? 'warnings' : 'clean',
    parserEngine: 'typescript_ast',
  };
}

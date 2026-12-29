import { redactForPersistence } from '../store/redact.ts';

export type SupportedRepoLanguage =
  | 'typescript'
  | 'javascript'
  | 'kotlin'
  | 'java'
  | 'xml'
  | 'sql'
  | 'json'
  | 'gradle'
  | 'markdown'
  | 'unknown';

export type RepoParseStatus =
  | 'parsed'
  | 'partial'
  | 'unsupported'
  | 'skipped_binary'
  | 'skipped_oversized';

export type RepoSymbolKind =
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'function'
  | 'method'
  | 'const'
  | 'table'
  | 'xml_component'
  | 'json_key'
  | 'gradle_dep'
  | 'heading';

export interface ParsedSymbolRecord {
  symbolName: string;
  symbolKind: RepoSymbolKind;
  lineNumber: number;
  signature: string;
}

export interface ParsedFileResult {
  language: SupportedRepoLanguage;
  parseStatus: RepoParseStatus;
  symbols: ParsedSymbolRecord[];
  imports: string[];
  disclosure?: string;
}

export function detectRepoLanguage(filePath: string): SupportedRepoLanguage {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return 'typescript';
  }
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'javascript';
  }
  if (lower.endsWith('.kt') || lower.endsWith('.kts')) {
    return lower.endsWith('.gradle.kts') ? 'gradle' : 'kotlin';
  }
  if (lower.endsWith('.java')) return 'java';
  if (lower.endsWith('.gradle')) return 'gradle';
  if (lower.endsWith('.xml')) return 'xml';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  return 'unknown';
}

export function looksBinaryContent(content: string): boolean {
  if (!content) return false;
  const sampleLen = Math.min(content.length, 4096);
  let controlCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    const code = content.charCodeAt(i);
    if (code === 0) return true;
    if (code < 0x09 || (code > 0x0d && code < 0x20)) controlCount += 1;
  }
  return sampleLen > 0 && controlCount / sampleLen > 0.08;
}

function safeSignature(raw: string): string {
  return String(redactForPersistence(raw.trim())).slice(0, 220);
}

function pushUniqueSymbol(
  out: ParsedSymbolRecord[],
  seen: Set<string>,
  symbol: ParsedSymbolRecord,
  maxSymbols = 250,
) {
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

function lineOfIndex(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Deterministic, regex/lexical multi-language symbol & import extractor.
 * Reports `partial` / `unsupported` / `skipped_binary` truthfully instead of
 * claiming full compiler AST coverage. Secrets are redacted before returning.
 */
export function parseRepositoryFile(filePath: string, content: string): ParsedFileResult {
  const language = detectRepoLanguage(filePath);
  if (looksBinaryContent(content)) {
    return {
      language,
      parseStatus: 'skipped_binary',
      symbols: [],
      imports: [],
      disclosure: `Binary content skipped for "${filePath}".`,
    };
  }
  if (language === 'unknown') {
    return {
      language,
      parseStatus: 'unsupported',
      symbols: [],
      imports: [],
      disclosure: `Unsupported language extension for "${filePath}".`,
    };
  }

  const symbols: ParsedSymbolRecord[] = [];
  const seen = new Set<string>();
  const imports = new Set<string>();
  let disclosure: string | undefined;

  if (language === 'typescript' || language === 'javascript') {
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const lineNo = i + 1;
      const imp = line.match(/^\s*import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/);
      if (imp?.[1]) imports.add(imp[1].slice(0, 200));

      const decl = line.match(
        /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(function|class|interface|type|enum|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
      );
      if (decl?.[1] && decl?.[2]) {
        const rawKind = decl[1];
        const kind: RepoSymbolKind =
          rawKind === 'function'
            ? 'function'
            : rawKind === 'class'
              ? 'class'
              : rawKind === 'interface'
                ? 'interface'
                : rawKind === 'type'
                  ? 'type'
                  : rawKind === 'enum'
                    ? 'enum'
                    : 'const';
        pushUniqueSymbol(symbols, seen, {
          symbolName: decl[2],
          symbolKind: kind,
          lineNumber: lineNo,
          signature: line,
        });
      }
    }
    if (content.includes('/*') && !content.includes('*/')) {
      disclosure = 'Unclosed block comment detected; lexical scan may be partial.';
    }
  } else if (language === 'kotlin' || language === 'java') {
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const lineNo = i + 1;
      const imp = line.match(/^\s*import\s+([A-Za-z0-9_.*]+)/);
      if (imp?.[1]) imports.add(imp[1].slice(0, 200));

      const typeMatch = line.match(
        /^\s*(?:public|private|internal|protected|open|abstract|data|sealed|final|\s)*(class|interface|object|enum\s+class|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (typeMatch?.[1] && typeMatch?.[2]) {
        const kind: RepoSymbolKind = typeMatch[1].includes('interface')
          ? 'interface'
          : typeMatch[1].includes('enum')
            ? 'enum'
            : 'class';
        pushUniqueSymbol(symbols, seen, {
          symbolName: typeMatch[2],
          symbolKind: kind,
          lineNumber: lineNo,
          signature: line,
        });
      }
      const fnMatch = line.match(/^\s*(?:override\s+|suspend\s+|private\s+|public\s+|internal\s+|protected\s+)*fun\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnMatch?.[1]) {
        pushUniqueSymbol(symbols, seen, {
          symbolName: fnMatch[1],
          symbolKind: 'method',
          lineNumber: lineNo,
          signature: line,
        });
      }
    }
  } else if (language === 'sql') {
    const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."]+)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (m[1]) {
        pushUniqueSymbol(symbols, seen, {
          symbolName: m[1].replaceAll('"', ''),
          symbolKind: 'table',
          lineNumber: lineOfIndex(content, m.index),
          signature: m[0],
        });
      }
    }
  } else if (language === 'xml') {
    const re = /<(manifest|application|activity|service|receiver|provider|uses-permission|resources|string|style|layout|androidx\.[\w.]+)[^>]*?(?:android:name|name)="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (m[2]) {
        pushUniqueSymbol(symbols, seen, {
          symbolName: m[2],
          symbolKind: 'xml_component',
          lineNumber: lineOfIndex(content, m.index),
          signature: `<${m[1]} name="${m[2]}">`,
        });
      }
    }
  } else if (language === 'json') {
    try {
      const parsed = JSON.parse(content) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        for (const key of Object.keys(obj).slice(0, 80)) {
          pushUniqueSymbol(symbols, seen, {
            symbolName: key,
            symbolKind: 'json_key',
            lineNumber: 1,
            signature: key,
          });
        }
        for (const depField of ['dependencies', 'devDependencies']) {
          const deps = obj[depField];
          if (deps && typeof deps === 'object' && !Array.isArray(deps)) {
            for (const depName of Object.keys(deps as Record<string, unknown>).slice(0, 120)) {
              imports.add(depName);
            }
          }
        }
      }
    } catch {
      disclosure = `Invalid JSON syntax in "${filePath}"; indexed partially.`;
      return {
        language,
        parseStatus: 'partial',
        symbols: [],
        imports: [],
        disclosure,
      };
    }
  } else if (language === 'gradle') {
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const dep = line.match(/\b(?:implementation|api|testImplementation|androidTestImplementation|ksp|kapt)\s*\(?\s*['"]([^'"]+)['"]/);
      if (dep?.[1]) {
        imports.add(dep[1].slice(0, 200));
        pushUniqueSymbol(symbols, seen, {
          symbolName: dep[1],
          symbolKind: 'gradle_dep',
          lineNumber: i + 1,
          signature: line,
        });
      }
    }
  } else if (language === 'markdown') {
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const heading = lines[i]!.match(/^(#{1,3})\s+(.+?)\s*$/);
      if (heading?.[2]) {
        pushUniqueSymbol(symbols, seen, {
          symbolName: heading[2],
          symbolKind: 'heading',
          lineNumber: i + 1,
          signature: lines[i]!,
        });
      }
    }
  }

  return {
    language,
    parseStatus: disclosure ? 'partial' : 'parsed',
    symbols,
    imports: Array.from(imports).slice(0, 200),
    disclosure,
  };
}

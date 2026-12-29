import { spawn } from 'node:child_process';
import { redactForPersistence } from '../store/redact.ts';
import {
  detectRepoLanguage,
  parseRepositoryFile,
  type ParsedFileResult,
  type ParsedSymbolRecord,
  type RepoSymbolKind,
} from './parser.ts';

export type ExternalToolId = 'python3' | 'kotlinc' | 'clangd';

export interface ExternalExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export type SafeExternalExecRunner = (
  cmd: ExternalToolId,
  args: readonly string[],
  options: {
    stdin?: string;
    timeoutMs: number;
    maxBufferBytes: number;
  },
) => Promise<ExternalExecResult>;

export interface ExternalToolAvailability {
  tool: ExternalToolId;
  available: boolean;
  version: string | null;
  reason: string | null;
}

export interface ExternalToolchainReport {
  python3: ExternalToolAvailability;
  kotlinc: ExternalToolAvailability;
  clangd: ExternalToolAvailability;
}

export interface ExternalParseResult extends ParsedFileResult {
  parserEngine:
    | 'python3_ast'
    | 'typescript_ast'
    | 'kotlin_java_lexical_v2'
    | 'python_lexical_v2'
    | 'c_cpp_lexical_v2'
    | 'lexical';
  externalToolUsed: ExternalToolId | null;
  fallbackUsed: boolean;
  fallbackReason: string | null;
}

export interface ExternalParseOptions {
  /** Opt-in flag (defaults to env `REA_FF_EXTERNAL_PARSERS === 'true'`). */
  enableExternalTools?: boolean;
  /** Optional custom runner for testing or sandboxed execution. */
  execRunner?: SafeExternalExecRunner;
  timeoutMs?: number;
  maxBufferBytes?: number;
}

const ALLOWED_TOOLS = new Set<ExternalToolId>(['python3', 'kotlinc', 'clangd']);
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_BUFFER_BYTES = 512 * 1024;
const MAX_SOURCE_BYTES = 512 * 1024;

/**
 * Fixed read-only Python script executed via `python3 -c` with source supplied on stdin.
 * It ONLY invokes `ast.parse()` — user source code is NEVER executed or imported.
 */
const PYTHON_AST_EXTRACT_SCRIPT = `
import ast, json, sys
src = sys.stdin.read()
try:
    tree = ast.parse(src)
except SyntaxError as exc:
    print(json.dumps({
        "ok": False,
        "error": f"SyntaxError line {exc.lineno}: {exc.msg}"
    }))
    sys.exit(0)

symbols = []
imports = []
seen_imports = set()

def add_import(name):
    if name and name not in seen_imports and len(imports) < 200:
        seen_imports.add(name)
        imports.append(name[:200])

def visit(node, in_class=False):
    if len(symbols) >= 250:
        return
    if isinstance(node, ast.Import):
        for alias in node.names:
            add_import(alias.name)
    elif isinstance(node, ast.ImportFrom):
        prefix = "." * (node.level or 0)
        mod = prefix + (node.module or "")
        add_import(mod or ".")
    elif isinstance(node, ast.ClassDef):
        symbols.append({
            "symbolName": node.name[:140],
            "symbolKind": "class",
            "lineNumber": node.lineno,
            "signature": f"class {node.name}"
        })
        for child in node.body:
            visit(child, in_class=True)
        return
    elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        kind = "method" if in_class else "function"
        prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
        symbols.append({
            "symbolName": node.name[:140],
            "symbolKind": kind,
            "lineNumber": node.lineno,
            "signature": f"{prefix} {node.name}(...)"
        })
    elif not in_class and isinstance(node, ast.Assign):
        for target in node.targets:
            if isinstance(target, ast.Name) and len(target.id) >= 3 and target.id.isupper():
                symbols.append({
                    "symbolName": target.id[:140],
                    "symbolKind": "const",
                    "lineNumber": node.lineno,
                    "signature": target.id
                })
    for child in ast.iter_child_nodes(node):
        visit(child, in_class=in_class)

visit(tree)
print(json.dumps({"ok": True, "symbols": symbols, "imports": imports}))
`.trim();

function defaultExternalExecRunner(
  cmd: ExternalToolId,
  args: readonly string[],
  options: { stdin?: string; timeoutMs: number; maxBufferBytes: number },
): Promise<ExternalExecResult> {
  if (!ALLOWED_TOOLS.has(cmd)) {
    return Promise.resolve({
      exitCode: 127,
      stdout: '',
      stderr: `Executable "${cmd}" is not in the external parser allowlist.`,
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;

    const finish = (result: ExternalExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const child = spawn(cmd, args.slice(), {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
      finish({
        exitCode: 124,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: `Timed out after ${options.timeoutMs}ms.`,
        timedOut: true,
      });
    }, options.timeoutMs);

    child.on('error', (err) => {
      finish({
        exitCode: 127,
        stdout: '',
        stderr: err.message || `${cmd} unavailable`,
      });
    });

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= options.maxBufferBytes) {
        stdoutChunks.push(chunk);
      } else {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process already exited.
        }
        finish({
          exitCode: 137,
          stdout: '',
          stderr: `stdout exceeded ${options.maxBufferBytes} byte limit.`,
        });
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= options.maxBufferBytes) {
        stderrChunks.push(chunk);
      }
    });

    child.on('close', (code) => {
      finish({
        exitCode: typeof code === 'number' ? code : 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
      });
    });

    if (options.stdin !== undefined) {
      child.stdin.on('error', () => {
        // Ignore EPIPE if process exited early.
      });
      child.stdin.end(options.stdin, 'utf8');
    } else {
      child.stdin.end();
    }
  });
}

function isExternalParsersEnabledByEnv(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return String(env.REA_FF_EXTERNAL_PARSERS ?? '').trim().toLowerCase() === 'true';
}

function safeSymbolKind(raw: unknown): RepoSymbolKind {
  if (raw === 'class' || raw === 'function' || raw === 'method' || raw === 'const') {
    return raw;
  }
  return 'const';
}

function firstNonEmptyLine(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed.slice(0, 160);
  }
  return null;
}

async function probeSingleTool(
  tool: ExternalToolId,
  args: readonly string[],
  runner: SafeExternalExecRunner,
  timeoutMs: number,
  maxBufferBytes: number,
): Promise<ExternalToolAvailability> {
  const result = await runner(tool, args, { timeoutMs, maxBufferBytes });
  if (result.exitCode === 0) {
    const version = firstNonEmptyLine(result.stdout) ?? firstNonEmptyLine(result.stderr);
    return { tool, available: true, version, reason: null };
  }
  return {
    tool,
    available: false,
    version: null,
    reason: result.timedOut
      ? `${tool} probe timed out after ${timeoutMs}ms.`
      : firstNonEmptyLine(result.stderr) ?? `${tool} exited with code ${result.exitCode}.`,
  };
}

/**
 * Probes optional external language tooling (`python3`, `kotlinc`, `clangd`) using
 * `shell: false`, strict executable allowlisting, and short timeouts.
 */
export async function probeExternalToolchains(
  execRunner: SafeExternalExecRunner = defaultExternalExecRunner,
  timeoutMs = 3_000,
): Promise<ExternalToolchainReport> {
  const boundedTimeout = Math.max(500, Math.min(timeoutMs, 15_000));
  const maxBuf = 64 * 1024;
  const [python3, kotlinc, clangd] = await Promise.all([
    probeSingleTool('python3', ['--version'], execRunner, boundedTimeout, maxBuf),
    probeSingleTool('kotlinc', ['-version'], execRunner, boundedTimeout, maxBuf),
    probeSingleTool('clangd', ['--version'], execRunner, boundedTimeout, maxBuf),
  ]);
  return { python3, kotlinc, clangd };
}

/**
 * Parses a repository file with optional external compiler/AST hooks when explicitly enabled,
 * falling back cleanly and truthfully to the in-process comment/string-safe parser whenever
 * the flag is off, the tool is missing, or the subprocess fails/times out.
 */
export async function parseWithOptionalExternalTool(
  filePath: string,
  content: string,
  options: ExternalParseOptions = {},
): Promise<ExternalParseResult> {
  const language = detectRepoLanguage(filePath);
  const enabled = options.enableExternalTools ?? isExternalParsersEnabledByEnv();
  const runner = options.execRunner ?? defaultExternalExecRunner;
  const timeoutMs = Math.max(500, Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 20_000));
  const maxBufferBytes = Math.max(16 * 1024, Math.min(options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES, 2 * 1024 * 1024));

  const fallback = (reason: string | null): ExternalParseResult => {
    const base = parseRepositoryFile(filePath, content);
    const engine: ExternalParseResult['parserEngine'] =
      language === 'typescript' || language === 'javascript'
        ? 'typescript_ast'
        : language === 'kotlin' || language === 'java'
          ? 'kotlin_java_lexical_v2'
          : language === 'python'
            ? 'python_lexical_v2'
            : language === 'c' || language === 'cpp'
              ? 'c_cpp_lexical_v2'
              : 'lexical';
    return {
      ...base,
      disclosure: reason
        ? [base.disclosure, reason].filter(Boolean).join(' ')
        : base.disclosure,
      parserEngine: engine,
      externalToolUsed: null,
      fallbackUsed: Boolean(reason),
      fallbackReason: reason,
    };
  };

  if (!enabled) {
    return fallback(null);
  }

  if (language === 'python') {
    if (Buffer.byteLength(content, 'utf8') > MAX_SOURCE_BYTES) {
      return fallback(`python3 AST skipped (file exceeds ${MAX_SOURCE_BYTES} bytes); used in-process Python lexical v2 parser.`);
    }
    const res = await runner('python3', ['-I', '-c', PYTHON_AST_EXTRACT_SCRIPT], {
      stdin: content,
      timeoutMs,
      maxBufferBytes,
    });
    if (res.exitCode !== 0) {
      const reason = res.timedOut
        ? `python3 AST timed out after ${timeoutMs}ms; fell back to in-process Python lexical v2 parser.`
        : `python3 AST unavailable (exit ${res.exitCode}); fell back to in-process Python lexical v2 parser.`;
      return fallback(reason);
    }
    try {
      const parsed = JSON.parse(res.stdout) as {
        ok?: boolean;
        error?: string;
        symbols?: Array<{
          symbolName?: string;
          symbolKind?: string;
          lineNumber?: number;
          signature?: string;
        }>;
        imports?: string[];
      };
      if (parsed.ok === false) {
        const base = parseRepositoryFile(filePath, content);
        const safeErr = String(redactForPersistence(parsed.error ?? 'Syntax error')).slice(0, 200);
        return {
          language: 'python',
          parseStatus: 'partial',
          symbols: base.symbols,
          imports: base.imports,
          disclosure: `python3 AST reported ${safeErr}; returned lexical v2 symbols as partial.`,
          parserEngine: 'python3_ast',
          externalToolUsed: 'python3',
          fallbackUsed: false,
          fallbackReason: null,
        };
      }
      if (!parsed.ok || !Array.isArray(parsed.symbols) || !Array.isArray(parsed.imports)) {
        return fallback('python3 AST returned unexpected payload; fell back to in-process Python lexical v2 parser.');
      }
      const rawLines = content.split(/\r?\n/);
      const symbols: ParsedSymbolRecord[] = parsed.symbols.slice(0, 250).map((s) => {
        const lineNumber = typeof s.lineNumber === 'number' && s.lineNumber >= 1 ? Math.floor(s.lineNumber) : 1;
        const sourceLine = rawLines[lineNumber - 1] ?? String(s.signature ?? s.symbolName ?? '');
        return {
          symbolName: String(s.symbolName ?? '').slice(0, 140),
          symbolKind: safeSymbolKind(s.symbolKind),
          lineNumber,
          signature: String(redactForPersistence(sourceLine.trim())).slice(0, 220),
        };
      });
      const imports = parsed.imports
        .filter((x): x is string => typeof x === 'string' && x.length > 0)
        .slice(0, 200)
        .map((x) => x.slice(0, 200));

      return {
        language: 'python',
        parseStatus: 'parsed',
        symbols,
        imports,
        parserEngine: 'python3_ast',
        externalToolUsed: 'python3',
        fallbackUsed: false,
        fallbackReason: null,
      };
    } catch {
      return fallback('python3 AST output was not valid JSON; fell back to in-process Python lexical v2 parser.');
    }
  }

  if (language === 'kotlin' || language === 'java') {
    const probe = await probeSingleTool('kotlinc', ['-version'], runner, Math.min(timeoutMs, 3_000), 64 * 1024);
    if (!probe.available) {
      return fallback(
        `kotlinc unavailable (${probe.reason ?? 'not installed'}); used in-process Kotlin/Java lexical v2 parser.`,
      );
    }
    return fallback(
      `kotlinc detected (${probe.version ?? 'available'}), but project Gradle classpath compilation is not invoked during indexing; used in-process Kotlin/Java lexical v2 parser.`,
    );
  }

  if (language === 'c' || language === 'cpp') {
    const probe = await probeSingleTool('clangd', ['--version'], runner, Math.min(timeoutMs, 3_000), 64 * 1024);
    if (!probe.available) {
      return fallback(
        `clangd unavailable (${probe.reason ?? 'not installed'}); used in-process C/C++ lexical v2 parser.`,
      );
    }
    return fallback(
      `clangd detected (${probe.version ?? 'available'}), but compile_commands.json is not attached during indexing; used in-process C/C++ lexical v2 parser.`,
    );
  }

  return fallback(null);
}

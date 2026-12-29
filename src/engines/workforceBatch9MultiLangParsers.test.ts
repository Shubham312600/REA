import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectRepoLanguage,
  parseCFamilyFile,
  parseKotlinOrJavaFile,
  parsePythonFile,
  parseRepositoryFile,
  parseWithOptionalExternalTool,
  probeExternalToolchains,
  scanRepositoryIncremental,
  type SafeExternalExecRunner,
} from '../../server/multiAgent/repoIntelligence/index.ts';

describe('Workforce Batch 9 — Comment/String-Safe Multi-Language Parsers', () => {
  it('parses Kotlin ignoring comments, nested block comments, and raw strings', () => {
    assert.equal(detectRepoLanguage('native/Main.kt'), 'kotlin');
    assert.equal(detectRepoLanguage('src/Bridge.java'), 'java');
    assert.equal(detectRepoLanguage('scripts/analyze.py'), 'python');
    assert.equal(detectRepoLanguage('native/decoder.c'), 'c');
    assert.equal(detectRepoLanguage('native/decoder.h'), 'c');
    assert.equal(detectRepoLanguage('native/engine.cpp'), 'cpp');
    assert.equal(detectRepoLanguage('native/engine.hpp'), 'cpp');

    const ktSample = [
      '// import fake.comment.Pkg',
      '/* outer comment /* nested comment',
      'class FakeNestedComment',
      'fun fakeNestedFun() {}',
      '*/ still commented class FakeOuter {} */',
      'import com.getcapacitor.Plugin as CapPlugin',
      'import dev.rikka.shizuku.Shizuku',
      'const val API_KEY = "AIzaSyFakeSecret12345678901234567890"',
      'typealias PackageName = String',
      'fun interface HealthCheck { fun ok(): Boolean }',
      'enum class Mode { SAFE, FAST }',
      'val rawDoc = """',
      '  import fake.string.Pkg',
      '  class FakeStringClass {',
      '    fun fakeStringMethod() {}',
      '  }',
      '"""',
      'fun String.sanitize(): String = this.trim()',
      'data class ProbeResult(val ok: Boolean)',
      'class ReaPlugin : CapPlugin() {',
      '  companion object Factory {',
      '    fun create(): ReaPlugin = ReaPlugin()',
      '  }',
      '  suspend fun checkHealth(): ProbeResult {',
      '    return ProbeResult(true)',
      '  }',
      '}',
    ].join('\n');

    const parsed = parseKotlinOrJavaFile('ReaPlugin.kt', ktSample, 'kotlin');
    assert.equal(parsed.parseStatus, 'parsed');
    assert.equal(parsed.parserEngine, 'kotlin_java_lexical_v2');
    assert.deepEqual(parsed.imports.sort(), [
      'com.getcapacitor.Plugin',
      'dev.rikka.shizuku.Shizuku',
    ]);

    const names = parsed.symbols.map((s) => `${s.symbolKind}:${s.symbolName}`);
    assert.ok(names.includes('const:API_KEY'));
    assert.ok(names.includes('type:PackageName'));
    assert.ok(names.includes('interface:HealthCheck'));
    assert.ok(names.includes('enum:Mode'));
    assert.ok(names.includes('function:sanitize'));
    assert.ok(names.includes('class:ProbeResult'));
    assert.ok(names.includes('class:ReaPlugin'));
    assert.ok(names.includes('method:create'));
    assert.ok(names.includes('method:checkHealth'));

    // Fake declarations in comments/nested comments/raw strings MUST be absent.
    assert.equal(parsed.symbols.some((s) => s.symbolName.startsWith('Fake')), false);
    assert.equal(parsed.symbols.some((s) => s.symbolName.startsWith('fake')), false);

    // Secret must be redacted from signature.
    const apiSym = parsed.symbols.find((s) => s.symbolName === 'API_KEY');
    assert.ok(apiSym);
    assert.equal(apiSym.signature.includes('AIzaSyFakeSecret12345678901234567890'), false);
  });

  it('parses Java classes/records/enums/methods while ignoring comments and control flow', () => {
    const javaSample = [
      '/* class FakeCommentClass {} */',
      'import java.util.List;',
      'import static java.util.Collections.emptyList;',
      'public record BuildMeta(String version) {}',
      'public enum Status { READY, ERROR }',
      'public @interface Guarded {}',
      'public interface Runner { void run(); }',
      'public class TaskService {',
      '  // private void fakeMethod() {}',
      '  public List<String> listTasks(String ownerId) {',
      '    if (ownerId == null) { return emptyList(); }',
      '    for (int i = 0; i < 1; i++) { }',
      '    String sample = "class FakeInString { public void nope() {} }";',
      '    return emptyList();',
      '  }',
      '}',
    ].join('\n');

    const parsed = parseRepositoryFile('TaskService.java', javaSample);
    assert.equal(parsed.language, 'java');
    assert.equal(parsed.parseStatus, 'parsed');
    assert.deepEqual(parsed.imports.sort(), [
      'java.util.Collections.emptyList',
      'java.util.List',
    ]);
    const names = parsed.symbols.map((s) => `${s.symbolKind}:${s.symbolName}`);
    assert.ok(names.includes('class:BuildMeta'));
    assert.ok(names.includes('enum:Status'));
    assert.ok(names.includes('interface:Guarded'));
    assert.ok(names.includes('interface:Runner'));
    assert.ok(names.includes('class:TaskService'));
    assert.ok(names.includes('method:listTasks'));
    assert.equal(parsed.symbols.some((s) => /fake|nope|^if$|^for$/i.test(s.symbolName)), false);

    const broken = parseKotlinOrJavaFile('Broken.java', 'public class Broken { void ok() {', 'java');
    assert.equal(broken.parseStatus, 'partial');
    assert.ok(broken.syntaxWarningCount >= 1);
    assert.ok(broken.disclosure?.includes('Unbalanced braces'));
  });

  it('parses Python ignoring comments and docstrings, classifying methods vs functions', () => {
    const pySample = [
      '"""',
      'Module docstring with fake code:',
      'import fake_module',
      'class FakeDocClass:',
      '    def fake_doc_method(self): pass',
      '"""',
      '# def fake_comment_fn(): pass',
      'import os, json',
      'from .utils import sanitize_path',
      'API_TOKEN = "AIzaSyFakeSecret12345678901234567890"',
      'def top_helper(value: str) -> str:',
      '    """',
      '    def nested_fake(): pass',
      '    """',
      '    return value.strip()',
      'class DexScanner:',
      '    def __init__(self, path: str):',
      '        self.path = path',
      '    async def scan_header(self) -> dict:',
      '        return {"ok": True}',
      'async def run_pipeline() -> None:',
      '    pass',
    ].join('\n');

    const parsed = parsePythonFile('scanner.py', pySample);
    assert.equal(parsed.language, 'python');
    assert.equal(parsed.parseStatus, 'parsed');
    assert.equal(parsed.parserEngine, 'python_lexical_v2');
    assert.deepEqual(parsed.imports.sort(), ['.utils', 'json', 'os']);

    const names = parsed.symbols.map((s) => `${s.symbolKind}:${s.symbolName}`);
    assert.ok(names.includes('const:API_TOKEN'));
    assert.ok(names.includes('function:top_helper'));
    assert.ok(names.includes('class:DexScanner'));
    assert.ok(names.includes('method:__init__'));
    assert.ok(names.includes('method:scan_header'));
    assert.ok(names.includes('function:run_pipeline'));
    assert.equal(parsed.symbols.some((s) => /fake/i.test(s.symbolName)), false);

    const tokenSym = parsed.symbols.find((s) => s.symbolName === 'API_TOKEN');
    assert.ok(tokenSym);
    assert.equal(tokenSym.signature.includes('AIzaSyFakeSecret12345678901234567890'), false);

    const unclosed = parsePythonFile('broken.py', 'def ok():\n    x = """unterminated');
    assert.equal(unclosed.parseStatus, 'partial');
    assert.ok(unclosed.disclosure?.includes('triple-quoted'));
  });

  it('parses C and C++ ignoring comments and raw strings while capturing includes and types', () => {
    const cppSample = [
      '/* #include "fake_comment.h" */',
      '#include <vector>',
      '#include "elf_reader.h"',
      'typedef unsigned int u32;',
      'using ByteList = std::vector<u32>;',
      'struct HeaderInfo {',
      '  u32 magic;',
      '};',
      'enum class Arch { ARM64, X86_64 };',
      'const char* snippet = R"raw(',
      '  #include "fake_raw.h"',
      '  class FakeRawClass {};',
      ')raw";',
      'class ElfParser {',
      '  public: bool parse(const ByteList& data) {',
      '    if (data.empty()) { return false; }',
      '    return true;',
      '  }',
      '};',
      'int ElfParser::validate() {',
      '  return 0;',
      '}',
      'static int compute_checksum(u32 seed) {',
      '  return static_cast<int>(seed);',
      '}',
    ].join('\n');

    const parsed = parseCFamilyFile('elf_parser.cpp', cppSample, 'cpp');
    assert.equal(parsed.language, 'cpp');
    assert.equal(parsed.parseStatus, 'parsed');
    assert.equal(parsed.parserEngine, 'c_cpp_lexical_v2');
    assert.deepEqual(parsed.imports.sort(), ['elf_reader.h', 'vector']);

    const names = parsed.symbols.map((s) => `${s.symbolKind}:${s.symbolName}`);
    assert.ok(names.includes('type:u32'));
    assert.ok(names.includes('type:ByteList'));
    assert.ok(names.includes('type:HeaderInfo'));
    assert.ok(names.includes('enum:Arch'));
    assert.ok(names.includes('class:ElfParser'));
    assert.ok(names.includes('method:ElfParser::validate'));
    assert.ok(names.includes('function:compute_checksum'));
    assert.equal(parsed.symbols.some((s) => /fake|^if$/i.test(s.symbolName)), false);

    const broken = parseCFamilyFile('broken.c', '#include <stdio.h>\nint main() {\n  return 0;', 'c');
    assert.equal(broken.parseStatus, 'partial');
    assert.ok(broken.disclosure?.includes('Unbalanced braces'));
  });
});

describe('Workforce Batch 9 — Optional External Toolchain Adapter & Incremental Scan', () => {
  it('probes toolchains and skips subprocess execution when disabled by default', async () => {
    let calls = 0;
    const mockRunner: SafeExternalExecRunner = async (cmd) => {
      calls += 1;
      if (cmd === 'python3') {
        return { exitCode: 0, stdout: 'Python 3.12.0\n', stderr: '' };
      }
      return { exitCode: 127, stdout: '', stderr: `${cmd}: not found` };
    };

    const report = await probeExternalToolchains(mockRunner);
    assert.equal(report.python3.available, true);
    assert.equal(report.python3.version, 'Python 3.12.0');
    assert.equal(report.kotlinc.available, false);
    assert.equal(report.clangd.available, false);

    const beforeCalls = calls;
    const disabledRes = await parseWithOptionalExternalTool('app.py', 'def hello(): pass', {
      enableExternalTools: false,
      execRunner: mockRunner,
    });
    assert.equal(calls, beforeCalls);
    assert.equal(disabledRes.parserEngine, 'python_lexical_v2');
    assert.equal(disabledRes.externalToolUsed, null);
    assert.equal(disabledRes.fallbackUsed, false);
  });

  it('uses real python3 ast.parse safely (without executing user code) and handles syntax errors', async () => {
    const pyCode = [
      'import os',
      'raise SystemExit(99)  # MUST NEVER EXECUTE during ast.parse',
      'class SafeModel:',
      '    def run(self):',
      '        return os.name',
      'def helper():',
      '    return 1',
    ].join('\n');

    const res = await parseWithOptionalExternalTool('safe_model.py', pyCode, {
      enableExternalTools: true,
    });
    if (res.externalToolUsed === 'python3') {
      assert.equal(res.parserEngine, 'python3_ast');
      assert.equal(res.parseStatus, 'parsed');
      assert.equal(res.fallbackUsed, false);
      assert.ok(res.imports.includes('os'));
      assert.ok(res.symbols.some((s) => s.symbolName === 'SafeModel' && s.symbolKind === 'class'));
      assert.ok(res.symbols.some((s) => s.symbolName === 'run' && s.symbolKind === 'method'));
      assert.ok(res.symbols.some((s) => s.symbolName === 'helper' && s.symbolKind === 'function'));

      const badPy = await parseWithOptionalExternalTool('bad.py', 'def broken(:\n  pass', {
        enableExternalTools: true,
      });
      assert.equal(badPy.parseStatus, 'partial');
      assert.equal(badPy.parserEngine, 'python3_ast');
      assert.ok(badPy.disclosure?.includes('SyntaxError'));
    } else {
      // Honest fallback if python3 is unavailable in another environment.
      assert.equal(res.fallbackUsed, true);
      assert.equal(res.parserEngine, 'python_lexical_v2');
    }
  });

  it('falls back truthfully on tool failure, timeout, bad JSON, and missing kotlinc/clangd', async () => {
    const failingRunner: SafeExternalExecRunner = async (cmd) => {
      if (cmd === 'python3') {
        return { exitCode: 124, stdout: '', stderr: 'timed out', timedOut: true };
      }
      if (cmd === 'kotlinc') {
        return { exitCode: 0, stdout: '', stderr: 'info: kotlinc-jvm 2.0.0' };
      }
      return { exitCode: 127, stdout: '', stderr: 'clangd: command not found' };
    };

    const pyFallback = await parseWithOptionalExternalTool('a.py', 'def alpha(): pass', {
      enableExternalTools: true,
      execRunner: failingRunner,
    });
    assert.equal(pyFallback.fallbackUsed, true);
    assert.equal(pyFallback.parserEngine, 'python_lexical_v2');
    assert.ok(pyFallback.fallbackReason?.includes('timed out'));

    const ktFallback = await parseWithOptionalExternalTool('A.kt', 'class Alpha {}', {
      enableExternalTools: true,
      execRunner: failingRunner,
    });
    assert.equal(ktFallback.fallbackUsed, true);
    assert.equal(ktFallback.parserEngine, 'kotlin_java_lexical_v2');
    assert.ok(ktFallback.fallbackReason?.includes('Gradle classpath'));

    const cppFallback = await parseWithOptionalExternalTool('a.cpp', 'class Beta {};', {
      enableExternalTools: true,
      execRunner: failingRunner,
    });
    assert.equal(cppFallback.fallbackUsed, true);
    assert.equal(cppFallback.parserEngine, 'c_cpp_lexical_v2');
    assert.ok(cppFallback.fallbackReason?.includes('clangd unavailable'));

    const badJsonRunner: SafeExternalExecRunner = async () => ({
      exitCode: 0,
      stdout: 'not-json{{{',
      stderr: '',
    });
    const badJsonFallback = await parseWithOptionalExternalTool('b.py', 'def beta(): pass', {
      enableExternalTools: true,
      execRunner: badJsonRunner,
    });
    assert.equal(badJsonFallback.fallbackUsed, true);
    assert.ok(badJsonFallback.fallbackReason?.includes('not valid JSON'));
  });

  it('indexes mixed TS, Kotlin, Java, Python, C, and C++ files cleanly in scanRepositoryIncremental', () => {
    const scan = scanRepositoryIncremental({
      ownerId: 'owner_batch9',
      repoKey: 'local:polyglot',
      projectId: 'proj_polyglot',
      baseRevision: 'rev-1',
      files: [
        { path: 'src/app.ts', content: 'export function boot() { return 1; }' },
        { path: 'android/Main.kt', content: '/* class Fake {} */\nclass Main { fun start() {} }' },
        { path: 'android/Helper.java', content: 'public class Helper { public void run() {} }' },
        { path: 'tools/check.py', content: '"""class Fake: pass"""\ndef verify():\n    pass' },
        { path: 'native/core.c', content: '#include <stdint.h>\nint init_core(void) { return 0; }' },
        { path: 'native/vm.cpp', content: 'class VirtualMachine {};' },
      ],
    });
    assert.equal(scan.index.stats.indexedFiles, 6);
    assert.equal(scan.index.stats.partialFiles, 0);
    assert.equal(scan.index.stats.unsupportedFiles, 0);
    assert.equal(scan.symbols.some((s) => s.symbolName === 'Fake'), false);
    assert.ok(scan.symbols.some((s) => s.language === 'python' && s.symbolName === 'verify'));
    assert.ok(scan.symbols.some((s) => s.language === 'c' && s.symbolName === 'init_core'));
    assert.ok(scan.symbols.some((s) => s.language === 'cpp' && s.symbolName === 'VirtualMachine'));
  });
});

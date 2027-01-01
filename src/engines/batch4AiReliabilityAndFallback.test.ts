import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_AI_STEP_TIMEOUT_MS } from '../features/ai/reaAgentClient.ts';
import { compactStepsForRateLimit } from '../features/ai/reaAgentMemory.ts';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor.ts';
import type { NativeApkBuildBridge } from '../features/apkBuild/nativeApkBuildBridge.ts';

function makeMinimalToolContext(nativeBuildBridge: NativeApkBuildBridge): ReaToolExecutionContext {
  return {
    projects: [],
    activeProject: null,
    selectProject: () => undefined,
    openRoute: () => undefined,
    recordActivity: () => undefined,
    nativeBuildBridge,
  } as unknown as ReaToolExecutionContext;
}

describe('Batch 4: AI model config, timeout alignment, compaction hardening, and AAPT2 fallback guidance', () => {
  it('aligns client step timeout safely above the bounded server Gemini deadline', () => {
    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    const match = /const\s+GEMINI_CALL_TIMEOUT_MS\s*=\s*([0-9_]+);/.exec(serverSrc);
    assert.ok(match, 'GEMINI_CALL_TIMEOUT_MS must be defined in server.ts');
    const serverTimeoutMs = Number(match[1].replace(/_/g, ''));
    assert.equal(serverTimeoutMs, 55_000);
    assert.ok(
      DEFAULT_AI_STEP_TIMEOUT_MS >= serverTimeoutMs + 8_000,
      `Client timeout (${DEFAULT_AI_STEP_TIMEOUT_MS}ms) must leave cushion above server deadline (${serverTimeoutMs}ms)`,
    );
  });

  it('honors REA_AI_MODEL and REA_AI_FALLBACK_MODEL with deprecated-model rejection and bounded retry budget', () => {
    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /resolveAiModels/);
    assert.match(serverSrc, /DEPRECATED_GEMINI_MODELS/);
    assert.match(serverSrc, /gemini-1\.5-flash/);
    assert.match(serverSrc, /gemini-1\.5-pro/);
    assert.match(serverSrc, /env\['REA_AI_MODEL'\]/);
    assert.match(serverSrc, /env\['REA_AI_FALLBACK_MODEL'\]/);
    assert.match(serverSrc, /const deadline = Date\.now\(\) \+ totalBudgetMs;/);
    assert.match(serverSrc, /usedFallbackModel/);
    assert.match(serverSrc, /fallbackModel/);
  });

  it('compacts oversized history safely while preserving anchor goal, thought signatures, and redacting secrets', () => {
    const circular: Record<string, unknown> = { ok: true, count: BigInt(42) };
    circular['self'] = circular;

    const steps: unknown[] = [
      { type: 'user_input', content: [{ type: 'text', text: 'Analyze com.example.app manifest' }] },
    ];
    for (let i = 0; i < 10; i += 1) {
      steps.push(
        { type: 'thought', signature: `sig_${i}`, summary: [{ type: 'text', text: `Thought ${i} `.repeat(30) }] },
        { type: 'function_call', id: `call_${i}`, name: 'search_code', arguments: { q: `term_${i}` } },
        { type: 'function_result', call_id: `call_${i}`, name: 'search_code', result: circular },
      );
    }
    const compacted = compactStepsForRateLimit(steps, 4_000, 10) as Array<Record<string, unknown>>;
    assert.ok(compacted.length > 0);
    assert.ok(compacted.length <= 10, `Expected <= 10 compacted steps, got ${compacted.length}`);
    assert.equal(compacted[0]?.['type'], 'user_input');

    // Oversized single model_output block should be trimmed and redacted in Pass 3
    const hugeSingle = [
      {
        type: 'user_input',
        content: [{ type: 'text', text: 'Summary request' }],
      },
      {
        type: 'model_output',
        content: [
          {
            type: 'text',
            text: `AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ123456 ${'X'.repeat(5_000)}`,
          },
        ],
      },
    ];
    const trimmed = compactStepsForRateLimit(hugeSingle, 2_000, 10) as Array<{
      type?: string;
      content?: Array<{ text?: string }>;
    }>;
    const outputText = trimmed.find((s) => s.type === 'model_output')?.content?.[0]?.text ?? '';
    assert.ok(outputText.length > 0 && outputText.length < 1_400);
    assert.equal(outputText.includes('AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ123456'), false);
  });

  it('returns structured honest fallbackGuidance when librea_aapt2.so is unavailable', async () => {
    const mockBridge = {
      checkToolchain: async () => ({
        ok: true,
        data: {
          available: true,
          dexAndSignReady: true,
          baksmaliReady: true,
          smaliReady: true,
          zipAlignReady: true,
          apksigReady: true,
          aapt2Ready: false,
          aapt2: {
            available: false,
            state: 'AAPT2_NOT_PACKAGED',
            message: 'librea_aapt2.so is not packaged for arm64-v8a.',
          },
        },
      }),
      getBuildToolchainProbe: async () => ({ ok: false, code: 'UNAVAILABLE', message: 'Not Android' }),
      compileResources: async () => ({
        ok: false,
        code: 'AAPT2_NOT_PACKAGED',
        message: 'librea_aapt2.so is missing.',
      }),
      linkResources: async () => ({
        ok: false,
        code: 'AAPT2_NOT_PACKAGED',
        message: 'librea_aapt2.so is missing.',
      }),
    } as unknown as NativeApkBuildBridge;

    const ctx = makeMinimalToolContext(mockBridge);

    const check = await executeReaTool(ctx, 'native_check_toolchain', { includeDeviceProbe: false });
    assert.equal(check.ok, true);
    const checkGuidance = (check.data as { fallbackGuidance?: { pureJvmAlternative?: string | null; remoteWorkerFlow?: string[] } }).fallbackGuidance;
    assert.ok(checkGuidance?.pureJvmAlternative?.includes('native_assemble_smali'));
    assert.ok(checkGuidance?.remoteWorkerFlow?.includes('codespace_worker_health'));

    const compile = await executeReaTool(ctx, 'native_compile_resources', {
      projectId: 'p1',
      snapshotId: 's1',
      inputFiles: ['staging/res/values/strings.xml'],
    });
    assert.equal(compile.ok, false);
    assert.equal((compile.data as { code?: string }).code, 'AAPT2_NOT_PACKAGED');
    assert.ok((compile.data as { fallbackGuidance?: { remoteWorkerFlow?: string[] } }).fallbackGuidance?.remoteWorkerFlow?.includes('codespace_run_rebuild_stage'));

    const link = await executeReaTool(ctx, 'native_link_resources', {
      projectId: 'p1',
      snapshotId: 's1',
      compiledResourceFiles: [],
    });
    assert.equal(link.ok, false);
    assert.equal((link.data as { code?: string }).code, 'AAPT2_NOT_PACKAGED');
    assert.ok((link.data as { fallbackGuidance?: { pureJvmAlternative?: string } }).fallbackGuidance?.pureJvmAlternative?.includes('native_package_apk'));
  });
});

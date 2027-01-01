import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVEL_4_COMPILE_REQUIRED_TOOLS,
  LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS,
  evaluateTaskCompletionEvidence,
  type ObservedToolExecution,
} from '../features/ai/multiAgent/completionEvidence.ts';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
} from '../../server/multiAgent/index.ts';

function makeNativeSuccessExecutions(outSha = 'a'.repeat(64)): ObservedToolExecution[] {
  const inputSha = '1'.repeat(64);
  const dexSha = '2'.repeat(64);
  const pkgSha = '3'.repeat(64);
  const alignSha = '4'.repeat(64);
  const certSha = 'b'.repeat(64);

  return [
    {
      toolName: 'native_check_toolchain',
      ok: true,
      summary: 'Ready',
      data: { toolchain: { dexAndSignReady: true, smaliReady: true, zipAlignReady: true, apksigReady: true } },
    },
    {
      toolName: 'native_stage_snapshot',
      ok: true,
      summary: 'Staged',
      data: { snapshotId: 'snap_1', stagedFiles: [{ relativePath: 'base.apk', sha256Hex: inputSha, totalBytes: 100 }] },
    },
    {
      toolName: 'native_assemble_smali',
      ok: true,
      summary: 'Assembled',
      data: { assembled: true, dexMagicValid: true, sha256Hex: dexSha },
    },
    {
      toolName: 'native_package_apk',
      ok: true,
      summary: 'Packaged',
      data: { packaged: true, resourcesArscStored: true, sha256Hex: pkgSha },
    },
    {
      toolName: 'native_zipalign_apk',
      ok: true,
      summary: 'Aligned',
      data: { aligned: true, sha256Hex: alignSha },
    },
    {
      toolName: 'native_sign_apk',
      ok: true,
      summary: 'Signed',
      data: {
        signed: true,
        verifiedIndependently: true,
        sha256Hex: outSha,
        signerCertSha256: certSha,
        schemesApplied: ['v2', 'v3'],
      },
    },
    {
      toolName: 'native_verify_apk',
      ok: true,
      summary: 'Verified',
      data: {
        verified: true,
        errorCount: 0,
        sha256Hex: outSha,
        signerCertSha256: certSha,
        schemesApplied: ['v2', 'v3'],
      },
    },
  ];
}

describe('Level 4 compile pipeline — on-device pure-JVM routing & fallback evidence', () => {
  it('routes explicit on-device pure-JVM requests to native tools in task_dev_compile', async () => {
    const store = new InMemoryMultiAgentStore();
    const orch = new MultiAgentOrchestrator({
      store,
      serverToolExecutor: async () => ({ ok: false, summary: 'unused' }),
      agentInvoker: async () => ({
        ok: true,
        model: 'mock-model',
        credentialSource: 'owner_byok',
        text: 'Completed',
        steps: [],
        durationMs: 5,
        allowedToolsCount: 0,
      }),
    });

    const created = await orch.createRun({
      ownerId: 'owner_native',
      request: {
        input: 'Run an on-device pure-JVM rebuild with native_check_toolchain and native_assemble_smali',
        projectId: 'proj_sample',
        autonomyLevel: 4,
        agentMode: 'multi',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const executed = await orch.executeRun({ ownerId: 'owner_native', runId: created.run.id });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;

    const compileTask = executed.snapshot.tasks.find((t) => t.taskId === 'task_dev_compile');
    assert.ok(compileTask);
    assert.deepEqual(compileTask.requiredTools, [...LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS]);
    assert.match(compileTask.objective, /native_check_toolchain/);
    assert.match(compileTask.objective, /approval required/i);
    assert.equal(compileTask.status, 'FAILED');
    assert.match(compileTask.lastError ?? '', /native_check_toolchain/);
  });

  it('adds actionable WORKER_UNREACHABLE guidance while keeping Codespace default when native is not requested', async () => {
    const store = new InMemoryMultiAgentStore();
    const orch = new MultiAgentOrchestrator({
      store,
      serverToolExecutor: async (toolName) => {
        if (toolName === 'codespace_worker_health') {
          return {
            ok: false,
            summary: 'Rebuild worker request failed (WORKER_UNREACHABLE): fetch failed',
            error: 'Rebuild worker request failed (WORKER_UNREACHABLE): fetch failed',
          };
        }
        return { ok: false, summary: 'unused' };
      },
      agentInvoker: async ({ inputText, inputSteps }) => {
        if (/DECODE_AND_STAGE/.test(inputText) && !inputSteps) {
          return {
            ok: true,
            model: 'mock-model',
            credentialSource: 'owner_byok',
            text: '',
            steps: [{ type: 'function_call', id: 'c1', name: 'codespace_worker_health', arguments: {} }],
            durationMs: 5,
            allowedToolsCount: 1,
          };
        }
        return {
          ok: true,
          model: 'mock-model',
          credentialSource: 'owner_byok',
          text: 'Blocked because worker was unreachable.',
          steps: [],
          durationMs: 5,
          allowedToolsCount: 1,
        };
      },
    });

    const created = await orch.createRun({
      ownerId: 'owner_cs',
      request: {
        input: 'Compile, sign, and verify sample APK',
        projectId: 'proj_sample',
        autonomyLevel: 4,
        agentMode: 'multi',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const executed = await orch.executeRun({ ownerId: 'owner_cs', runId: created.run.id });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;

    const compileTask = executed.snapshot.tasks.find((t) => t.taskId === 'task_dev_compile');
    assert.ok(compileTask);
    assert.deepEqual(compileTask.requiredTools, [...LEVEL_4_COMPILE_REQUIRED_TOOLS]);
    assert.equal(compileTask.status, 'FAILED');
    assert.match(compileTask.lastError ?? '', /WORKER_UNREACHABLE/);
    assert.match(compileTask.lastError ?? '', /REA_REBUILD_WORKER_URL/);
    assert.match(compileTask.lastError ?? '', /on-device pure-JVM pipeline/i);
  });

  it('accepts verified native pure-JVM execution after WORKER_UNREACHABLE and rejects incomplete or mismatched evidence', () => {
    const fallbackPass = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      requiredTools: [...LEVEL_4_COMPILE_REQUIRED_TOOLS],
      executions: [
        {
          toolName: 'codespace_worker_health',
          ok: false,
          summary: 'WORKER_UNREACHABLE',
          error: 'Rebuild worker request failed (WORKER_UNREACHABLE): fetch failed',
        },
        ...makeNativeSuccessExecutions(),
      ],
    });
    assert.equal(fallbackPass.ok, true);
    assert.equal(fallbackPass.executionMode, 'native_jvm');

    // Reject toolchain not ready
    const notReady = makeNativeSuccessExecutions();
    (notReady[0]!.data as { toolchain: { dexAndSignReady: boolean } }).toolchain.dexAndSignReady = false;
    assert.equal(
      evaluateTaskCompletionEvidence({
        taskId: 'task_dev_compile',
        requiredTools: [...LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS],
        executions: notReady,
      }).ok,
      false,
    );

    // Reject missing native_verify_apk
    const missingVerify = makeNativeSuccessExecutions().filter((e) => e.toolName !== 'native_verify_apk');
    const missingVerifyRes = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      requiredTools: [...LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS],
      executions: missingVerify,
    });
    assert.equal(missingVerifyRes.ok, false);
    assert.deepEqual(missingVerifyRes.missingTools, ['native_verify_apk']);

    // Reject SHA-256 mismatch between sign and verify
    const mismatch = makeNativeSuccessExecutions();
    (mismatch[6]!.data as Record<string, unknown>)['sha256Hex'] = 'f'.repeat(64);
    const mismatchRes = evaluateTaskCompletionEvidence({
      taskId: 'task_dev_compile',
      requiredTools: [...LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS],
      executions: mismatch,
    });
    assert.equal(mismatchRes.ok, false);
    assert.ok(mismatchRes.missingArtifacts.includes('verify_sha256_mismatch'));

    // Reject non-zero ApkVerifier errorCount
    const verifyErrors = makeNativeSuccessExecutions();
    (verifyErrors[6]!.data as Record<string, unknown>)['errorCount'] = 2;
    assert.equal(
      evaluateTaskCompletionEvidence({
        taskId: 'task_dev_compile',
        requiredTools: [...LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS],
        executions: verifyErrors,
      }).ok,
      false,
    );
  });
});

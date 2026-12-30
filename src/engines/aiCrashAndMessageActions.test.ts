import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  LONG_PRESS_DELAY_MS,
  LONG_PRESS_MOVE_THRESHOLD_PX,
  applyMessageEdit,
  canCopyChatMessage,
  canEditChatMessage,
  getMessageClipboardText,
  hasLongPressMoved,
  safeJsonStringify,
} from '../features/ai/messageActions';
import { redactPotentialSecrets } from '../features/ai/reaAgentTools';
import {
  DEFAULT_MAX_RESPONSE_PART_CHARS,
  buildCheckpointSummary,
  compactStepsForRateLimit,
  normalizeRestoredAiMessages,
} from '../features/ai/reaAgentMemory';
import { decideAutoContinue } from '../features/ai/reaAutoContinue';
import { compactSessionForStorage } from '../features/ai/aiChatHistoryStore';
import { extractThoughtTexts, runReaAgentTurn, type AiChatMessage } from '../features/ai/reaAgentClient';

describe('AI mid-reply crash fixes & long-press message actions', () => {
  it('safeJsonStringify handles undefined, circular references, BigInt, and truncation without throwing', () => {
    assert.equal(safeJsonStringify(undefined), 'undefined');
    assert.equal(safeJsonStringify({ n: BigInt(42) }), '{"n":"42"}');

    const circ: Record<string, unknown> = { ok: true };
    circ.self = circ;
    assert.match(safeJsonStringify(circ), /\[Circular\]/);

    const huge = safeJsonStringify({ text: 'a'.repeat(500) }, undefined, 80);
    assert.ok(huge.includes('[truncated'));
    assert.ok(huge.length < 160);
  });

  it('redactPotentialSecrets safely handles non-string values', () => {
    assert.equal(redactPotentialSecrets(undefined as unknown as string), '');
    assert.equal(redactPotentialSecrets(null as unknown as string), '');
    assert.equal(redactPotentialSecrets(123 as unknown as string), '123');
    assert.equal(redactPotentialSecrets('token=supersecret123'), 'token=[REDACTED]');
  });

  it('compactStepsForRateLimit handles undefined/circular results and codespace multi-tool turns cleanly', () => {
    const circ: Record<string, unknown> = { name: 'crispy-memory' };
    circ.loop = circ;
    const steps = [
      { type: 'user_input', content: [{ type: 'text', text: 'Is app completely build and ready to use' }] },
      { type: 'thought', signature: 'sig-abc', summary: [{ type: 'text', text: 'Checking codespace & worker' }] },
      { type: 'function_call', id: 'c1', name: 'codespace_list', arguments: {} },
      { type: 'function_call', id: 'c2', name: 'codespace_worker_health', arguments: {} },
      {
        type: 'function_result',
        call_id: 'c1',
        name: 'codespace_list',
        result: JSON.stringify({ ok: true, summary: 'Found 1 GitHub Codespace(s).', data: { count: 1 } }),
      },
      {
        type: 'function_result',
        call_id: 'c2',
        name: 'codespace_worker_health',
        result: JSON.stringify({
          ok: false,
          summary: 'Could not reach Codespace rebuild worker (NOT_CONFIGURED).',
          data: { code: 'NOT_CONFIGURED', status: 503 },
        }),
      },
      { type: 'function_result', call_id: 'c3', name: 'weird_undef', result: undefined },
      { type: 'function_result', call_id: 'c4', name: 'weird_circ', result: circ },
    ];
    const compacted = compactStepsForRateLimit(steps) as Array<{ type?: string; name?: string }>;
    assert.ok(compacted.length >= 2);
    assert.equal(compacted[0]?.type, 'user_input');
  });

  it('compactSessionForStorage survives circular priorSteps and non-string message text', () => {
    const circStep: Record<string, unknown> = { type: 'user_input' };
    circStep.self = circStep;
    const compacted = compactSessionForStorage({
      id: 'chat_test_1',
      title: 'Test',
      projectId: null,
      projectName: null,
      thinkingLevel: 'high',
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          text: undefined as unknown as string,
          toolCalls: [
            {
              id: 't1',
              name: 'codespace_worker_health',
              arguments: null as unknown as Record<string, unknown>,
              status: 'error',
              summary: 'NOT_CONFIGURED',
            },
          ],
          timestampEpochMs: 1_700_000_000_000,
        },
      ],
      priorSteps: [circStep],
      createdAtEpochMs: 1_700_000_000_000,
      updatedAtEpochMs: 1_700_000_000_000,
    });
    assert.equal(compacted.messages[0]?.text, '');
    assert.deepEqual(compacted.messages[0]?.toolCalls?.[0]?.arguments, {});
    assert.ok(Array.isArray(compacted.priorSteps));
  });

  it('extractThoughtTexts and runReaAgentTurn survive null steps and throwing onProgress callbacks', async () => {
    assert.deepEqual(extractThoughtTexts([null as never, { type: 'thought', summary: [{ type: 'text', text: 'ok' }] }]), ['ok']);

    const originalFetch = globalThis.fetch;
    let callNum = 0;
    globalThis.fetch = (async () => {
      callNum += 1;
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            ok: true,
            steps: [
              null,
              { type: 'thought', signature: 'sig-1', summary: [{ type: 'text', text: 'plan' }] },
              { type: 'function_call', id: 'fc_1', name: 'list_projects', arguments: {} },
            ],
            output_text: '',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          steps: [null, { type: 'model_output', content: [{ type: 'text', text: 'All clear.' }] }],
          output_text: 'All clear.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const controller = new AbortController();
      const res = await runReaAgentTurn({
        userText: 'Status check',
        priorSteps: [],
        thinkingLevel: 'high',
        activeProjectContext: '',
        requireEditApproval: true,
        signal: controller.signal,
        toolContext: {
          projects: [],
          selectedProjectId: null,
          logs: [],
          navigate: () => undefined,
          selectProject: () => undefined,
          recordActivity: () => undefined,
          appendLog: () => null,
          showSnackbar: () => undefined,
        },
        onProgress: () => {
          throw new Error('simulated transient UI error');
        },
        onRequestApproval: () => undefined,
      });
      assert.equal(res.finalText, 'All clear.');
      assert.equal(res.toolCalls.length, 1);
      assert.equal(res.toolCalls[0]?.status, 'done');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('detects long-press movement thresholds and clipboard/edit eligibility accurately', () => {
    assert.ok(LONG_PRESS_DELAY_MS >= 400 && LONG_PRESS_DELAY_MS <= 700);
    assert.equal(hasLongPressMoved(100, 100, 104, 103), false);
    assert.equal(hasLongPressMoved(100, 100, 100 + LONG_PRESS_MOVE_THRESHOLD_PX + 2, 100), true);

    assert.equal(getMessageClipboardText({ text: 'Hello', errorBanner: 'Err' }), 'Hello');
    assert.equal(getMessageClipboardText({ text: '', errorBanner: 'Network error' }), 'Network error');
    assert.equal(canCopyChatMessage({ text: '   ' }), false);
    assert.equal(canCopyChatMessage({ text: 'Copy me' }), true);

    assert.equal(canEditChatMessage({ role: 'user' }, false), true);
    assert.equal(canEditChatMessage({ role: 'assistant' }, false), true);
    assert.equal(canEditChatMessage({ role: 'error' }, false), false);
    assert.equal(canEditChatMessage({ role: 'user' }, true), false);
  });

  it('applyMessageEdit supports in-place edits and user Save & Resend with safe priorSteps slicing', () => {
    const messages: AiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'First question', timestampEpochMs: 1 },
      { id: 'a1', role: 'assistant', text: 'First reply', timestampEpochMs: 2 },
      { id: 'u2', role: 'user', text: 'Secnd qestion', timestampEpochMs: 3 },
      { id: 'a2', role: 'assistant', text: 'Second reply', timestampEpochMs: 4 },
    ];
    const priorSteps = [
      { type: 'user_input', content: [{ type: 'text', text: 'First question' }] },
      { type: 'model_output', content: [{ type: 'text', text: 'First reply' }] },
      { type: 'user_input', content: [{ type: 'text', text: 'Secnd qestion' }] },
      { type: 'model_output', content: [{ type: 'text', text: 'Second reply' }] },
    ];

    // In-place assistant edit preserves thread and priorSteps
    const editedAssistant = applyMessageEdit({
      messages,
      priorSteps,
      messageId: 'a1',
      newText: '  Updated reply  ',
      resend: false,
    });
    assert.equal(editedAssistant.ok, true);
    assert.equal(editedAssistant.shouldResend, false);
    assert.equal(editedAssistant.messages.length, 4);
    assert.equal(editedAssistant.messages[1]?.text, 'Updated reply');
    assert.equal(editedAssistant.priorSteps.length, 4);

    // Save & Resend on second user message drops reply after it and slices priorSteps before turn 2
    const resent = applyMessageEdit({
      messages,
      priorSteps,
      messageId: 'u2',
      newText: 'Second question fixed',
      resend: true,
    });
    assert.equal(resent.ok, true);
    assert.equal(resent.shouldResend, true);
    assert.equal(resent.messages.length, 3);
    assert.equal(resent.messages[2]?.text, 'Second question fixed');
    assert.equal(resent.priorSteps.length, 2);

    // Blank edit is rejected
    const blank = applyMessageEdit({
      messages,
      priorSteps,
      messageId: 'u2',
      newText: '   ',
      resend: true,
    });
    assert.equal(blank.ok, false);
  });

  it('guards AiScreen against mid-reply session reloads and wires MessageActionSheet & MessageEditDialog', () => {
    const src = fs.readFileSync('src/screens/AiScreen.tsx', 'utf8');
    assert.match(src, /loadedInitialSessionIdRef/);
    assert.match(src, /AiMessageErrorBoundary/);
    assert.match(src, /safeJsonStringify/);
    assert.match(src, /MessageActionSheet/);
    assert.match(src, /MessageEditDialog/);
    assert.match(src, /createMessagePressHandlers/);
    assert.match(src, /onContextMenu:/);
    assert.match(src, /onPointerDown:/);
    assert.doesNotMatch(src, /\[initialSessionId,\s*projects,\s*selectProject\]/);
  });

  it('normalizeRestoredAiMessages recovers crashed mid-reply and running tool calls with Continue', () => {
    const restored = normalizeRestoredAiMessages([
      {
        id: 'u1',
        role: 'user',
        text: 'Is app completely build and ready to use',
        timestampEpochMs: 1_000,
      },
      {
        id: 'a1',
        role: 'assistant',
        text: '',
        toolCalls: [
          { id: 't1', name: 'codespace_list', arguments: {}, status: 'done', summary: 'Found 1 Codespace' },
          { id: 't2', name: 'codespace_worker_health', arguments: {}, status: 'error', summary: 'NOT_CONFIGURED' },
        ],
        timestampEpochMs: 2_000,
      },
      {
        id: 'a2',
        role: 'assistant',
        text: 'Checking...',
        toolCalls: [{ id: 't3', name: 'list_projects', arguments: {}, status: 'running' }],
        timestampEpochMs: 3_000,
      },
      {
        id: 'a3',
        role: 'assistant',
        text: 'Part 1',
        remainingResponseChunks: ['Part 2'],
        timestampEpochMs: 4_000,
      },
    ]);

    assert.equal(restored[1]?.canContinue, true);
    assert.equal(restored[1]?.pauseReason, 'INTERRUPTED');

    assert.equal(restored[2]?.canContinue, true);
    assert.equal(restored[2]?.pauseReason, 'INTERRUPTED');
    assert.equal(restored[2]?.toolCalls?.[0]?.status, 'error');

    assert.equal(restored[3]?.canContinue, true);
    assert.equal(restored[3]?.pauseReason, 'RESPONSE_LIMIT');
  });

  it('decideAutoContinue handles RESPONSE_LIMIT independently and keeps INTERRUPTED manual', () => {
    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        autoContinueResponses: false,
        pauseReason: 'RESPONSE_LIMIT',
        autoBatchesUsed: 0,
        maxBatches: 5,
      }),
      { shouldAutoContinue: false, delaySeconds: 0, reason: 'DISABLED' },
    );

    assert.deepEqual(
      decideAutoContinue({
        enabled: false,
        autoContinueResponses: true,
        pauseReason: 'RESPONSE_LIMIT',
        autoBatchesUsed: 0,
        maxBatches: 5,
        intervalSeconds: 2,
      }),
      { shouldAutoContinue: true, delaySeconds: 2, reason: 'ENABLED', remainingMs: null },
    );

    assert.deepEqual(
      decideAutoContinue({
        enabled: true,
        autoContinueResponses: true,
        pauseReason: 'INTERRUPTED',
        autoBatchesUsed: 0,
        maxBatches: 5,
      }),
      { shouldAutoContinue: false, delaySeconds: 0, reason: 'HARD_ERROR' },
    );
  });

  it('runReaAgentTurn splits oversized responses, handles incomplete status, emits partialSteps, and allows retry on round-0 error', async () => {
    const originalFetch = globalThis.fetch;
    const baseToolContext = {
      projects: [],
      selectedProjectId: null,
      logs: [],
      navigate: () => undefined,
      selectProject: () => undefined,
      recordActivity: () => undefined,
      appendLog: () => null,
      showSnackbar: () => undefined,
    };

    try {
      // 1) Long response split into Continue parts
      const longReply = `${'Paragraph line. '.repeat(260)}\n\n${'Second section. '.repeat(260)}`;
      assert.ok(longReply.length > DEFAULT_MAX_RESPONSE_PART_CHARS);
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ ok: true, status: 'completed', steps: [], output_text: longReply }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      const splitRes = await runReaAgentTurn({
        userText: 'Explain everything',
        priorSteps: [],
        thinkingLevel: 'medium',
        activeProjectContext: '',
        requireEditApproval: true,
        signal: new AbortController().signal,
        toolContext: baseToolContext,
        onProgress: () => undefined,
        onRequestApproval: () => undefined,
      });
      assert.equal(splitRes.canContinue, true);
      assert.equal(splitRes.pauseReason, 'RESPONSE_LIMIT');
      assert.ok((splitRes.remainingResponseChunks?.length ?? 0) >= 1);

      // 2) Upstream incomplete status
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ ok: true, status: 'incomplete', steps: [], output_text: 'Half reply' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      const incRes = await runReaAgentTurn({
        userText: 'Write full report',
        priorSteps: [],
        thinkingLevel: 'medium',
        activeProjectContext: '',
        requireEditApproval: true,
        signal: new AbortController().signal,
        toolContext: baseToolContext,
        onProgress: () => undefined,
        onRequestApproval: () => undefined,
      });
      assert.equal(incRes.canContinue, true);
      assert.equal(incRes.pauseReason, 'RESPONSE_LIMIT');
      assert.equal(incRes.finalText, 'Half reply');

      // 3) Round-0 error exposes Retry/Continue
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ ok: false, code: 'UPSTREAM_502', message: 'Temporary error' }),
          { status: 502, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      const errRes = await runReaAgentTurn({
        userText: 'Ping',
        priorSteps: [],
        thinkingLevel: 'medium',
        activeProjectContext: '',
        requireEditApproval: true,
        signal: new AbortController().signal,
        toolContext: baseToolContext,
        onProgress: () => undefined,
        onRequestApproval: () => undefined,
      });
      assert.equal(errRes.canContinue, true);
      assert.equal(errRes.pauseReason, 'ERROR');

      // 4) Emits roundComplete + partialSteps after each completed tool round
      let sawRoundComplete = false;
      let callIdx = 0;
      globalThis.fetch = (async () => {
        callIdx += 1;
        if (callIdx === 1) {
          return new Response(
            JSON.stringify({
              ok: true,
              steps: [
                { type: 'thought', signature: 'sig-r', summary: [{ type: 'text', text: 'check' }] },
                { type: 'function_call', id: 'c1', name: 'list_projects', arguments: {} },
              ],
              output_text: '',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ ok: true, status: 'completed', steps: [], output_text: 'Done.' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      await runReaAgentTurn({
        userText: 'List',
        priorSteps: [],
        thinkingLevel: 'medium',
        activeProjectContext: '',
        requireEditApproval: true,
        signal: new AbortController().signal,
        toolContext: baseToolContext,
        onProgress: (u) => {
          if (u.roundComplete && Array.isArray(u.partialSteps) && u.partialSteps.length > 0) {
            sawRoundComplete = true;
          }
        },
        onRequestApproval: () => undefined,
      });
      assert.equal(sawRoundComplete, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('documents RESPONSE_LIMIT/INTERRUPTED summaries and wires Auto-Continue Long Responses in SettingsScreen', () => {
    const respSummary = buildCheckpointSummary({
      toolCalls: [],
      reason: 'RESPONSE_LIMIT',
      remainingResponseChunks: 2,
    });
    assert.match(respSummary, /2 more parts ready/);

    const intSummary = buildCheckpointSummary({
      toolCalls: [],
      reason: 'INTERRUPTED',
    });
    assert.match(intSummary, /interrupted/i);

    const settingsSrc = fs.readFileSync('src/screens/SettingsScreen.tsx', 'utf8');
    assert.match(settingsSrc, /Auto-Continue Long Responses/);
    assert.match(settingsSrc, /aiAutoContinueResponses/);

    const aiSrc = fs.readFileSync('src/screens/AiScreen.tsx', 'utf8');
    assert.match(aiSrc, /normalizeRestoredAiMessages/);
    assert.match(aiSrc, /remainingResponseChunks/);
    assert.match(aiSrc, /aiAutoContinueResponses/);
  });
});

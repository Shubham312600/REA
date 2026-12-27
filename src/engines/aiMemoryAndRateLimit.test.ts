import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCheckpointSummary,
  buildCrossChatMemoryContext,
  compactStepsForRateLimit,
  sanitizeReplayStepsForThoughtSignatures,
  splitLongTextIntoChunks,
} from '../features/ai/reaAgentMemory';
import { AiApiError, runReaAgentTurn } from '../features/ai/reaAgentClient';
import {
  compactSessionForStorage,
  type AiChatSession,
} from '../features/ai/aiChatHistoryStore';

describe('AI cross-chat memory, step compaction & rate-limit pause (v2.0.3)', () => {
  it('splits long prompts cleanly on paragraph boundaries without dropping words', () => {
    const short = 'Find the telegram popup redirect in MovieBox.';
    assert.deepEqual(splitLongTextIntoChunks(short, 100), [short]);

    const p1 = 'Paragraph one '.repeat(12).trim();
    const p2 = 'Paragraph two '.repeat(12).trim();
    const p3 = 'Paragraph three '.repeat(12).trim();
    const combined = `${p1}\n\n${p2}\n\n${p3}`;
    const chunks = splitLongTextIntoChunks(combined, 200);
    assert.ok(chunks.length >= 3);
    assert.ok(chunks.every((c) => c.length <= 200));
    assert.ok(chunks.join(' ').includes('Paragraph one'));
    assert.ok(chunks.join(' ').includes('Paragraph three'));
  });

  it('compacts oversized older tool results and keeps call/result pairs bounded', () => {
    const hugePayload = JSON.stringify({
      ok: true,
      summary: 'Read huge asset',
      data: { content: 'x'.repeat(20_000) },
    });

    const steps = [
      { type: 'user_input', content: [{ type: 'text', text: 'Inspect MovieBox' }] },
      { type: 'thought', summary: [{ type: 'text', text: 'Old unsigned thought to drop' }] },
      { type: 'thought', signature: 'sig_turn_1', summary: [{ type: 'text', text: 'Verbose summary 1' }] },
      { type: 'function_call', id: 'c1', name: 'read_text_artifact', arguments: { path: 'assets/a.json' } },
      { type: 'function_result', call_id: 'c1', name: 'read_text_artifact', result: hugePayload },
      { type: 'thought', signature: 'sig_turn_2', summary: [{ type: 'text', text: 'Verbose summary 2' }] },
      { type: 'function_call', id: 'c2', name: 'read_text_artifact', arguments: { path: 'assets/b.json' } },
      { type: 'function_result', call_id: 'c2', name: 'read_text_artifact', result: hugePayload },
      { type: 'thought', signature: 'sig_turn_3', summary: [{ type: 'text', text: 'Verbose summary 3' }] },
      { type: 'function_call', id: 'c3', name: 'read_text_artifact', arguments: { path: 'assets/c.json' } },
      { type: 'function_result', call_id: 'c3', name: 'read_text_artifact', result: hugePayload },
      { type: 'thought', signature: 'sig_turn_4', summary: [{ type: 'text', text: 'Verbose summary 4' }] },
      { type: 'function_call', id: 'c4', name: 'read_text_artifact', arguments: { path: 'assets/d.json' } },
      { type: 'function_result', call_id: 'c4', name: 'read_text_artifact', result: hugePayload },
      { type: 'thought', signature: 'sig_turn_5', summary: [{ type: 'text', text: 'Latest summary 5' }] },
      { type: 'function_call', id: 'c5', name: 'read_text_artifact', arguments: { path: 'assets/e.json' } },
      { type: 'function_result', call_id: 'c5', name: 'read_text_artifact', result: hugePayload },
    ];

    const compacted = compactStepsForRateLimit(steps, 12_000, 18);
    const totalLen = JSON.stringify(compacted).length;
    assert.ok(totalLen <= 12_000, `expected compacted size <= 12000, got ${totalLen}`);
    assert.ok(compacted.length > 0);
    // Unsigned old thought is dropped; signed older thoughts keep their signature verbatim while stripping verbose summary
    assert.ok(
      !compacted.some(
        (s) =>
          (s as { type?: string; summary?: Array<{ text?: string }> }).type === 'thought' &&
          (s as { summary?: Array<{ text?: string }> }).summary?.[0]?.text === 'Old unsigned thought to drop',
      ),
    );
    const sig1 = compacted.find(
      (s) => (s as { signature?: string }).signature === 'sig_turn_1',
    ) as { summary?: unknown } | undefined;
    if (sig1) {
      assert.equal(sig1.summary, undefined);
    }
    // Every retained function_call must remain paired with a signed thought in the same turn
    const retainedCalls = compacted.filter((s) => (s as { type?: string }).type === 'function_call');
    const retainedSigs = compacted.filter(
      (s) => (s as { type?: string; signature?: string }).type === 'thought' && Boolean((s as { signature?: string }).signature),
    );
    assert.ok(retainedCalls.length > 0);
    assert.ok(retainedSigs.length >= retainedCalls.length);
    // First retained step after dropping units should never be an orphaned function_result
    assert.notEqual((compacted[0] as { type?: string }).type, 'function_result');
  });

  it('repairs orphaned function_call steps missing thought_signature and preserves signatures in storage', () => {
    const legacyBroken = [
      { type: 'user_input', content: [{ type: 'text', text: 'Find update popup' }] },
      { type: 'function_call', id: 'call_8', name: 'search_code', arguments: { query: 'telegram' } },
      {
        type: 'function_result',
        call_id: 'call_8',
        name: 'search_code',
        result: JSON.stringify({ ok: true, summary: 'Found 3 matches in MainActivity' }),
      },
      { type: 'user_input', content: [{ type: 'text', text: 'Continue inspecting' }] },
    ];

    const repaired = sanitizeReplayStepsForThoughtSignatures(legacyBroken);
    assert.ok(!repaired.some((s) => (s as { type?: string }).type === 'function_call'));
    assert.ok(!repaired.some((s) => (s as { type?: string }).type === 'function_result'));
    const recapText = JSON.stringify(repaired);
    assert.ok(recapText.includes('search_code'));
    assert.ok(recapText.includes('Found 3 matches in MainActivity'));

    // Long cryptographic signature containing AIza substring must never be redacted or truncated in storage
    const longSig = `Ev0BC${'A'.repeat(6500)}AIzaSyFakeSubstringInsideSignature1234567890`;
    const session: AiChatSession = {
      id: 'sig_session',
      title: 'Signature Test',
      projectId: 'p1',
      projectName: 'MovieBox',
      thinkingLevel: 'high',
      messages: [{ id: 'u1', role: 'user', text: 'Hi', timestampEpochMs: 1 }],
      priorSteps: [
        { type: 'thought', signature: longSig, summary: [{ type: 'text', text: 'thinking' }] },
        { type: 'function_call', id: 'c1', name: 'search_code', arguments: { query: 'update' } },
        { type: 'function_result', call_id: 'c1', name: 'search_code', result: '{"ok":true}' },
      ],
      createdAtEpochMs: 1,
      updatedAtEpochMs: 1,
    };

    const saved = compactSessionForStorage(session);
    const savedThought = saved.priorSteps.find(
      (s) => (s as { type?: string }).type === 'thought',
    ) as { signature?: string } | undefined;
    assert.ok(savedThought);
    assert.equal(savedThought.signature, longSig);
  });

  it('builds a clear checkpoint summary preserving completed tools, edits, and remaining chunks', () => {
    const summary = buildCheckpointSummary({
      reason: 'RATE_LIMITED',
      retryAfterSeconds: 25,
      partialText: 'Found popup trigger in `MainActivity`.',
      remainingChunks: 2,
      toolCalls: [
        { id: 't1', name: 'search_code', arguments: { query: 'telegram' }, status: 'done', summary: 'Found 3 matches' },
        { id: 't2', name: 'patch_working_copy_file', arguments: { artifactPath: 'AndroidManifest.xml' }, status: 'done', summary: 'Saved rev #2' },
        { id: 't3', name: 'read_text_artifact', arguments: { path: 'assets/missing.json' }, status: 'error', summary: 'Missing' },
      ],
    });
    assert.match(summary, /Found popup trigger/);
    assert.match(summary, /~25s/);
    assert.match(summary, /Completed \*\*2\*\* tool calls/);
    assert.match(summary, /Saved \*\*1\*\* working-copy edit/);
    assert.match(summary, /\*\*2\*\* remaining prompt parts/);
    assert.match(summary, /Continue/);
  });

  it('builds bounded secret-redacted cross-chat memory prioritizing the active APK project', () => {
    const sessions: AiChatSession[] = [
      {
        id: 'active_chat',
        title: 'Current Chat',
        projectId: 'proj_mb',
        projectName: 'MovieBox',
        thinkingLevel: 'medium',
        messages: [{ id: 'u1', role: 'user', text: 'Current question', timestampEpochMs: 300 }],
        priorSteps: [],
        createdAtEpochMs: 300,
        updatedAtEpochMs: 300,
      },
      {
        id: 'old_other',
        title: 'Other App Audit',
        projectId: 'proj_other',
        projectName: 'OtherApp',
        thinkingLevel: 'low',
        messages: [
          { id: 'u2', role: 'user', text: 'Check permissions', timestampEpochMs: 250 },
          { id: 'a2', role: 'assistant', text: 'Audited permissions.', timestampEpochMs: 251 },
        ],
        priorSteps: [],
        createdAtEpochMs: 250,
        updatedAtEpochMs: 251,
      },
      {
        id: 'prev_mb',
        title: 'Telegram Popup Trace',
        projectId: 'proj_mb',
        projectName: 'MovieBox',
        thinkingLevel: 'high',
        messages: [
          { id: 'u3', role: 'user', text: 'Find telegram redirect popup key AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456', timestampEpochMs: 100 },
          {
            id: 'a3',
            role: 'assistant',
            text: 'Patched update flag in assets/builddatas.json.',
            canContinue: true,
            toolCalls: [
              { id: 't1', name: 'search_code', arguments: { query: 't.me' }, status: 'done', summary: 'Found 2' },
              { id: 't2', name: 'patch_working_copy_file', arguments: { artifactPath: 'assets/builddatas.json' }, status: 'done', summary: 'Saved rev #1' },
            ],
            timestampEpochMs: 105,
          },
        ],
        priorSteps: [],
        createdAtEpochMs: 100,
        updatedAtEpochMs: 105,
      },
    ];

    const mem = buildCrossChatMemoryContext({
      sessions,
      activeSessionId: 'active_chat',
      activeProjectId: 'proj_mb',
      activeProjectName: 'MovieBox',
      maxChars: 1200,
    });

    assert.equal(mem.sessionCount, 2);
    assert.equal(mem.editCount, 1);
    assert.ok(!mem.contextText.includes('Current question'));
    assert.ok(mem.contextText.includes('assets/builddatas.json'));
    assert.ok(!mem.contextText.includes('AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456'));
    // Same-project chat should appear before other-project chat
    assert.ok(
      mem.contextText.indexOf('Telegram Popup Trace') <
        mem.contextText.indexOf('Other App Audit'),
    );
    assert.ok(mem.contextText.length <= 1200);
  });

  it('classifies HTTP 429 and RESOURCE_EXHAUSTED as rate-limit AiApiError', () => {
    const err429 = new AiApiError('Rate limit reached', {
      status: 429,
      code: 'RESOURCE_EXHAUSTED',
      retryAfterSeconds: 42,
    });
    assert.equal(err429.isRateLimit, true);
    assert.equal(err429.retryAfterSeconds, 42);

    const err500 = new AiApiError('Internal server error', { status: 500, code: 'GEMINI_UPSTREAM_ERROR' });
    assert.equal(err500.isRateLimit, false);
  });

  it('enforces valid Gemini turn ordering (starts with user_input; function_call follows user_input or function_result; no dangling calls)', () => {
    const startsWithCall = [
      { type: 'thought', signature: 'sig1', summary: [{ type: 'text', text: 'check' }] },
      { type: 'function_call', id: 'c1', name: 'search_code', arguments: { query: 'dialog' } },
      { type: 'function_result', call_id: 'c1', name: 'search_code', result: '{"ok":true,"summary":"Found 2"}' },
      { type: 'model_output', content: [{ type: 'text', text: 'Intermediate note' }] },
      { type: 'thought', signature: 'sig2', summary: [{ type: 'text', text: 'next' }] },
      { type: 'function_call', id: 'c2', name: 'list_classes', arguments: {} },
      { type: 'function_result', call_id: 'c2', name: 'list_classes', result: '{"ok":true,"summary":"Listed 60"}' },
      { type: 'thought', signature: 'sig3' },
      { type: 'function_call', id: 'c3', name: 'read_manifest', arguments: {} },
      // Missing function_result for c3 (dangling interrupted call)
    ];

    const repaired = sanitizeReplayStepsForThoughtSignatures(startsWithCall) as Array<{ type?: string; id?: string; call_id?: string }>;
    assert.equal(repaired[0]?.type, 'user_input');

    // Every function_call turn must follow user_input or function_result
    for (let i = 0; i < repaired.length; i += 1) {
      if (repaired[i]?.type === 'function_call') {
        let j = i - 1;
        while (j >= 0 && (repaired[j]?.type === 'thought' || repaired[j]?.type === 'function_call')) {
          j -= 1;
        }
        assert.ok(j >= 0, 'function_call turn must not start the conversation');
        assert.ok(
          repaired[j]?.type === 'user_input' || repaired[j]?.type === 'function_result',
          `expected user_input or function_result before function_call turn, got ${repaired[j]?.type}`,
        );
      }
    }

    // Dangling c3 must not be emitted as an unanswered function_call
    assert.ok(!repaired.some((s) => s.type === 'function_call' && s.id === 'c3'));
    assert.ok(JSON.stringify(repaired).includes('read_manifest'));

    // Even when compactStepsForRateLimit drops old turns from the front, index 0 stays user_input
    const manySignedTurns: unknown[] = [
      { type: 'user_input', content: [{ type: 'text', text: 'Find update popup in MovieBox' }] },
    ];
    for (let k = 0; k < 10; k += 1) {
      manySignedTurns.push(
        { type: 'thought', signature: `sig_${k}`, summary: [{ type: 'text', text: 'x'.repeat(200) }] },
        { type: 'function_call', id: `call_${k}`, name: 'search_code', arguments: { query: `q${k}` } },
        {
          type: 'function_result',
          call_id: `call_${k}`,
          name: 'search_code',
          result: JSON.stringify({ ok: true, summary: `ok ${k}`, data: 'z'.repeat(1200) }),
        },
      );
    }
    const compacted = compactStepsForRateLimit(manySignedTurns, 6000, 12) as Array<{ type?: string }>;
    assert.equal(compacted[0]?.type, 'user_input');
  });

  it('preserves completed tool calls, thoughts, and steps when a later round hits HTTP 400/500', async () => {
    const origFetch = globalThis.fetch;
    let callNum = 0;
    globalThis.fetch = (async () => {
      callNum += 1;
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            ok: true,
            id: 'int_1',
            status: 'completed',
            steps: [
              { type: 'thought', signature: 'sig_ok', summary: [{ type: 'text', text: 'Listing logs' }] },
              { type: 'function_call', id: 'tc_1', name: 'list_projects', arguments: {} },
            ],
            output_text: '',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: false,
          code: 'GEMINI_UPSTREAM_ERROR',
          message: '400 simulated upstream validation warning',
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const result = await runReaAgentTurn({
        userText: 'Check recent logs',
        priorSteps: [],
        thinkingLevel: 'medium',
        activeProjectContext: '',
        requireEditApproval: false,
        signal: new AbortController().signal,
        toolContext: {
          projects: [],
          selectedProjectId: null,
          logs: [],
          jobs: [],
          activity: [],
          securityLimits: {} as never,
          navigate: () => {},
          selectProject: () => {},
          upsertProject: () => {},
          recordJob: () => {},
          recordActivity: () => {},
          appendLog: () => {},
          showSnackbar: () => {},
        },
        onProgress: () => {},
        onRequestApproval: () => {},
      });

      assert.equal(result.toolCalls.length, 1);
      assert.equal(result.toolCalls[0].name, 'list_projects');
      assert.equal(result.toolCalls[0].status, 'done');
      assert.equal(result.thoughts.length, 1);
      assert.equal(result.canContinue, true);
      assert.equal(result.pauseReason, 'ERROR');
      assert.match(result.errorBanner ?? '', /400 simulated upstream validation warning/);
      assert.equal((result.nextSteps[0] as { type?: string })?.type, 'user_input');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

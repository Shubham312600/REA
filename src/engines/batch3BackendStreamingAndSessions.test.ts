import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  extractCombinedOutputText,
  relayGeminiInteractionStream,
} from '../../server/aiStreamHelpers.ts';
import {
  deleteGitHubSession,
  listActiveGitHubSessions,
  saveGitHubSession,
} from '../../server/oauthHelpers.ts';
import {
  deleteGitProviderToken,
  listActiveGitProviderSessions,
  saveGitProviderToken,
} from '../../server/gitService.ts';

async function* makeAsyncStream<T>(items: T[]): AsyncGenerator<T> {
  for (const item of items) {
    yield item;
  }
}

describe('Batch 3: real Gemini SSE streaming, CORS/rate-limit hygiene, and session hydration', () => {
  it('relays real Gemini interaction stream events and reconstructs replayable steps', async () => {
    const emitted: Array<{ event: string; data: unknown }> = [];
    const events = [
      {
        event_type: 'interaction.created',
        interaction: { id: 'inter_123', status: 'in_progress', model: 'gemini-3.5-flash-lite' },
      },
      {
        event_type: 'step.start',
        index: 0,
        step: { type: 'thought', summary: [] },
      },
      {
        event_type: 'step.delta',
        index: 0,
        delta: { type: 'thought_summary', content: { type: 'text', text: 'Checking manifest.' } },
      },
      {
        event_type: 'step.delta',
        index: 0,
        delta: { type: 'thought_signature', signature: 'sig_abc' },
      },
      {
        event_type: 'step.stop',
        index: 0,
      },
      {
        event_type: 'step.start',
        index: 1,
        step: { type: 'function_call', id: 'call_1', name: 'get_apk_info' },
      },
      {
        event_type: 'step.delta',
        index: 1,
        delta: { type: 'arguments_delta', arguments: '{"include' },
      },
      {
        event_type: 'step.delta',
        index: 1,
        delta: { type: 'arguments_delta', arguments: 'Perms":true}' },
      },
      {
        event_type: 'step.stop',
        index: 1,
      },
      {
        event_type: 'step.start',
        index: 2,
        step: { type: 'model_output', content: [] },
      },
      {
        event_type: 'step.delta',
        index: 2,
        delta: { type: 'text', text: 'Hello ' },
      },
      {
        event_type: 'step.delta',
        index: 2,
        delta: { type: 'text', text: 'world!' },
      },
      {
        event_type: 'step.stop',
        index: 2,
      },
      {
        event_type: 'interaction.completed',
        interaction: { id: 'inter_123', status: 'completed', model: 'gemini-3.5-flash-lite' },
      },
    ];

    const result = await relayGeminiInteractionStream(makeAsyncStream(events), {
      model: 'gemini-3.5-flash-lite',
      emit: (event, data) => emitted.push({ event, data }),
      isClosed: () => false,
    });

    assert.equal(result.id, 'inter_123');
    assert.equal(result.status, 'completed');
    assert.equal(result.output_text, 'Hello world!');
    assert.equal(result.steps.length, 3);
    assert.equal(result.steps[0]?.['signature'], 'sig_abc');
    assert.deepEqual(result.steps[1]?.['arguments'], { includePerms: true });
    assert.equal(extractCombinedOutputText(result.steps), 'Hello world!');

    const metaEvents = emitted.filter((e) => e.event === 'meta');
    const deltaEvents = emitted.filter((e) => e.event === 'delta');
    const stepEvents = emitted.filter((e) => e.event === 'step');
    assert.equal(metaEvents.length, 1);
    assert.deepEqual(
      deltaEvents.map((d) => (d.data as { text: string }).text),
      ['Hello ', 'world!'],
    );
    assert.equal(stepEvents.length, 3);
  });

  it('aborts and closes upstream iterator cleanly on client disconnect', async () => {
    let iteratorClosed = false;
    const ac = new AbortController();
    const emitted: string[] = [];

    const stream: AsyncIterable<unknown> = {
      [Symbol.asyncIterator]() {
        let count = 0;
        return {
          async next() {
            count += 1;
            if (count === 1) {
              return {
                done: false,
                value: {
                  event_type: 'step.delta',
                  index: 0,
                  delta: { type: 'text', text: 'first' },
                },
              };
            }
            ac.abort();
            return new Promise(() => {
              // Simulate slow upstream chunk waiting after abort
            });
          },
          async return() {
            iteratorClosed = true;
            return { done: true, value: undefined };
          },
        };
      },
    };

    const result = await relayGeminiInteractionStream(stream, {
      model: 'gemini-3.5-flash-lite',
      emit: (event) => emitted.push(event),
      isClosed: () => ac.signal.aborted,
      signal: ac.signal,
      timeoutMs: 250,
    }).catch((err: unknown) => {
      assert.match(err instanceof Error ? err.message : '', /timed out/i);
      return null;
    });

    assert.equal(iteratorClosed, true);
    assert.ok(emitted.includes('delta'));
    if (result) {
      assert.equal(result.output_text, 'first');
    }
  });

  it('propagates upstream stream error events and enforces timeout', async () => {
    await assert.rejects(
      () =>
        relayGeminiInteractionStream(
          makeAsyncStream([
            {
              event_type: 'error',
              error: { message: 'Quota exceeded', code: 429 },
            },
          ]),
          {
            model: 'gemini-3.5-flash-lite',
            emit: () => undefined,
            isClosed: () => false,
          },
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Quota exceeded/);
        assert.equal((err as { status?: number }).status, 429);
        return true;
      },
    );

    const hangingStream: AsyncIterable<unknown> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise(() => undefined),
        };
      },
    };
    await assert.rejects(
      () =>
        relayGeminiInteractionStream(hangingStream, {
          model: 'gemini-3.5-flash-lite',
          emit: () => undefined,
          isClosed: () => false,
          timeoutMs: 30,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal((err as { status?: number }).status, 504);
        return true;
      },
    );
  });

  it('lists active OAuth and Git provider sessions for owner-session hydration', () => {
    const ghSid = 'a'.repeat(64);
    const gitSid = 'b'.repeat(64);
    try {
      saveGitHubSession(ghSid, 'gh-token-demo', {
        login: 'batch3user',
        name: 'Batch Three',
        avatarUrl: null,
      });
      saveGitProviderToken(gitSid, 'gitlab', 'gl-token-demo', {
        login: 'batch3gl',
        name: 'Batch Three GL',
        avatarUrl: null,
      });

      const oauthActive = listActiveGitHubSessions();
      assert.ok(oauthActive.some((s) => s.sessionId === ghSid && s.user.login === 'batch3user'));

      const gitActive = listActiveGitProviderSessions();
      assert.ok(
        gitActive.some((s) => s.sessionId === gitSid && s.providers.includes('gitlab')),
      );
    } finally {
      deleteGitHubSession(ghSid);
      deleteGitProviderToken(gitSid, 'gitlab');
    }
  });

  it('enforces unified CORS, shared rate limiting, real streaming, and owner hydration in server.ts', () => {
    const serverSrc = fs.readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /if \(isSameOrigin \|\| isAllowedRequestOrigin\(origin, allowedOrigins\)\)/);
    assert.equal(serverSrc.includes('if (isSameOrigin || allowedOrigins.has(origin))'), false);
    assert.equal(serverSrc.includes("Access-Control-Allow-Origin', '*'"), false);

    const rateLimitCalls = serverSrc.match(/if \(!enforceAiRateLimit\(req, res\)\) return;/g) ?? [];
    assert.equal(rateLimitCalls.length, 2);
    assert.match(serverSrc, /rateBuckets\.size > 2000/);
    assert.match(serverSrc, /rateBuckets\.size > 5000/);

    assert.match(serverSrc, /stream:\s*true/);
    assert.match(serverSrc, /relayGeminiInteractionStream\(/);
    assert.match(serverSrc, /res\.on\('close'/);
    assert.equal(serverSrc.includes('outputText.match(/(\\S+\\s*|\\s+)/g)'), false);

    assert.match(serverSrc, /listActiveGitHubSessions\(\)/);
    assert.match(serverSrc, /listActiveGitProviderSessions\(\)/);
    assert.match(serverSrc, /forgetOwnerSessionIfMatches\(/);
  });
});

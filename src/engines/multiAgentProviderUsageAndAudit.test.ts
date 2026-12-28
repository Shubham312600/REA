import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  getMultiAgentCredentialSummary,
  invokeAgentTurn,
} from '../../server/multiAgent/geminiAdapter.ts';
import {
  ProviderHealthTracker,
  SHARED_QUOTA_DISCLOSURE,
  computeProviderBackoffMs,
} from '../../server/multiAgent/providerHealth.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';

describe('Batch 6: Provider Health, Usage Accounting & Audit Trail', () => {
  it('discloses shared billing quota accurately and never exposes key values', () => {
    const fakeKey = 'AIzaSyTestSecretKeyNeverLeak1234567890';
    const summary = getMultiAgentCredentialSummary({
      GEMINI_API_KEY: fakeKey,
      REA_AI_MODEL: 'gemini-3.5-flash-lite',
      REA_AI_FALLBACK_MODEL: 'gemini-2.5-flash',
    });
    assert.equal(summary.anyAvailable, true);
    assert.equal(summary.usingSharedFallback, true);
    assert.equal(summary.fallbackModel, 'gemini-2.5-flash');
    assert.match(summary.quotaDisclosure, /do not guarantee separate/i);
    assert.doesNotMatch(JSON.stringify(summary), /AIzaSyTestSecretKeyNeverLeak/);
  });

  it('isolates per-agent quota cooldowns and tracks retries, latency, tokens, and backoff', () => {
    const tracker = new ProviderHealthTracker();
    const creds = getMultiAgentCredentialSummary({
      GEMINI_API_KEY: 'test-only-placeholder',
    });
    const t0 = Date.parse('2026-12-28T00:00:00.000Z');

    tracker.recordOutcome({
      agentId: 'developer',
      ok: false,
      model: 'gemini-3.5-flash-lite',
      durationMs: 250,
      errorCode: 'RATE_LIMITED',
      quotaPaused: true,
      retryAfterSeconds: 45,
      nowMs: t0,
    });
    tracker.recordOutcome({
      agentId: 'reviewer',
      ok: true,
      model: 'gemini-3.5-flash-lite',
      durationMs: 120,
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      retryCount: 1,
      usedFallbackModel: true,
      nowMs: t0,
    });

    assert.equal(tracker.isAgentQuotaPaused('developer', t0 + 1000), true);
    assert.equal(tracker.isAgentQuotaPaused('reviewer', t0 + 1000), false);
    assert.equal(tracker.isAgentQuotaPaused('developer', t0 + 50_000), false);

    const snaps = tracker.getSnapshots(creds, 'gemini-2.5-flash', t0 + 1000);
    const dev = snaps.find((s) => s.agentId === 'developer')!;
    const rev = snaps.find((s) => s.agentId === 'reviewer')!;
    assert.equal(dev.state, 'quota_paused');
    assert.equal(dev.quotaPauses, 1);
    assert.match(dev.quotaNote ?? '', /isolated/i);
    assert.equal(rev.state, 'healthy');
    assert.equal(rev.totalTokens, 150);
    assert.equal(rev.retries, 1);
    assert.equal(rev.fallbackCalls, 1);
    assert.match(SHARED_QUOTA_DISCLOSURE, /billing/i);

    assert.equal(computeProviderBackoffMs(0, 500, 10_000), 500);
    assert.equal(computeProviderBackoffMs(2, 500, 10_000), 2000);
    assert.equal(computeProviderBackoffMs(20, 500, 10_000), 10_000);
  });

  it('extracts token usage, retries transient errors, and falls back only to explicitly configured model', async () => {
    const modelsCalled: string[] = [];
    const res = await invokeAgentTurn({
      agentId: 'research',
      inputText: 'Check SDK compatibility',
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-2.5-flash',
      env: { GEMINI_API_KEY: 'test-only-placeholder' },
      clientFactory: () => ({
        interactions: {
          create: async (params: { model?: string }) => {
            modelsCalled.push(params.model ?? '');
            if (modelsCalled.length <= 2) {
              const err = new Error('503 temporary outage');
              (err as { status?: number }).status = 503;
              throw err;
            }
            return {
              output_text: 'Compatible with API 35.',
              steps: [],
              usage: { input_tokens: 40, output_tokens: 20, total_tokens: 60 },
            } as never;
          },
        } as never,
      }),
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.deepEqual(modelsCalled, [
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash-lite',
      'gemini-2.5-flash',
    ]);
    assert.equal(res.model, 'gemini-2.5-flash');
    assert.equal(res.usedFallbackModel, true);
    assert.equal(res.retryCount, 2);
    assert.deepEqual(res.usage, { inputTokens: 40, outputTokens: 20, totalTokens: 60 });
  });

  it('aggregates provider usage and isolates redacted audit trail strictly per owner', async () => {
    const store = new InMemoryMultiAgentStore();
    await store.recordProviderUsage({
      id: 'u1',
      ownerId: 'owner_a',
      runId: 'run_1',
      taskId: 't1',
      agentId: 'developer',
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      credentialSource: 'role_key',
      ok: true,
      errorCode: null,
      httpStatus: 200,
      retryCount: 1,
      usedFallbackModel: false,
      durationMs: 200,
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      quotaPaused: false,
      retryAfterSeconds: null,
      createdAt: '2026-12-28T00:00:01.000Z',
    });
    await store.recordProviderUsage({
      id: 'u2',
      ownerId: 'owner_b',
      runId: 'run_2',
      taskId: 't2',
      agentId: 'developer',
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      credentialSource: 'shared_fallback',
      ok: false,
      errorCode: 'RATE_LIMITED',
      httpStatus: 429,
      retryCount: 0,
      usedFallbackModel: false,
      durationMs: 90,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      quotaPaused: true,
      retryAfterSeconds: 60,
      createdAt: '2026-12-28T00:00:02.000Z',
    });

    const sumA = await store.summarizeProviderUsage({ ownerId: 'owner_a' });
    assert.equal(sumA.totalRequests, 1);
    assert.equal(sumA.totalSucceeded, 1);
    assert.equal(sumA.totalTokens, 150);
    assert.equal(sumA.totalQuotaPauses, 0);

    await store.appendAuditEvent({
      id: 'a1',
      ownerId: 'owner_a',
      projectId: 'proj_1',
      runId: 'run_1',
      taskId: 't1',
      agentId: 'developer',
      actorType: 'user',
      actorId: 'owner_a',
      action: 'approval_granted',
      target: 'patch_working_copy_file',
      outcome: 'ok',
      summary: 'Approved patch with token AIzaSyFakeAuditSecret1234567890123456',
      metadata: {},
      createdAt: '2026-12-28T00:00:03.000Z',
    });
    await store.appendAuditEvent({
      id: 'a2',
      ownerId: 'owner_b',
      projectId: 'proj_2',
      runId: 'run_2',
      taskId: null,
      agentId: null,
      actorType: 'user',
      actorId: 'owner_b',
      action: 'run_cancelled',
      target: 'run_2',
      outcome: 'cancelled',
      summary: 'Owner B cancelled run.',
      metadata: {},
      createdAt: '2026-12-28T00:00:04.000Z',
    });

    const auditA = await store.listAuditEvents({ ownerId: 'owner_a' });
    assert.deepEqual(
      auditA.map((e) => e.id),
      ['a1'],
    );
    assert.doesNotMatch(auditA[0]!.summary, /AIzaSyFakeAuditSecret/);
  });

  it('keeps migration 007_provider_usage_and_audit.sql additive and free of DATABASE_URL', () => {
    const migPath = path.join(
      process.cwd(),
      'server/multiAgent/store/migrations/007_provider_usage_and_audit.sql',
    );
    const sql = fs.readFileSync(migPath, 'utf8');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS\s+ai_provider_usage/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS\s+ai_audit_events/i);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS/i);
    assert.doesNotMatch(sql, /DROP TABLE/i);
    assert.doesNotMatch(sql, /DATABASE_URL/);
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  CORE_AGENT_IDS,
  DEFAULT_RUN_BUDGET,
  computeLiveAgentCards,
} from '../features/ai/multiAgent/index.ts';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
  buildMultiAgentHealthPayload,
} from '../../server/multiAgent/index.ts';

describe('Multi-Agent Final Verification Gate (Batch 14)', () => {
  it('enforces exactly 5 core agents with no standalone Security Agent everywhere', () => {
    assert.deepEqual(CORE_AGENT_IDS, ['lead', 'developer', 'reviewer', 'research', 'testing']);
    assert.equal((CORE_AGENT_IDS as readonly string[]).includes('security'), false);

    const cards = computeLiveAgentCards([]);
    assert.equal(cards.length, 5);
    assert.equal(
      cards.some((c) => /security/i.test(c.agentId) || /security agent/i.test(c.displayName)),
      false,
    );

    const health = buildMultiAgentHealthPayload(
      new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() }),
      {},
    );
    assert.equal(health.agentCount, 5);
    assert.deepEqual(health.agentIds, ['lead', 'developer', 'reviewer', 'research', 'testing']);
    assert.equal(health.unlimitedRunDuration, true);
    assert.equal(health.maxRunDurationMs, null);
  });

  it('defaults to unlimited multi-hour run duration (maxRunDurationMs: null)', () => {
    assert.equal(DEFAULT_RUN_BUDGET.maxRunDurationMs, null);
    assert.ok(DEFAULT_RUN_BUDGET.perCallTimeoutMs > 0 && DEFAULT_RUN_BUDGET.perCallTimeoutMs <= 300_000);
  });

  it('declares all 5 optional role key placeholders empty in .env.example', () => {
    const envExample = fs.readFileSync('.env.example', 'utf8');
    const roleVars = [
      'GEMINI_LEAD_API_KEY',
      'GEMINI_DEVELOPER_API_KEY',
      'GEMINI_REVIEWER_API_KEY',
      'GEMINI_RESEARCH_API_KEY',
      'GEMINI_TESTING_API_KEY',
    ];
    for (const key of roleVars) {
      assert.match(envExample, new RegExp(`^${key}=\\s*$`, 'm'), `${key} must be an empty placeholder`);
    }
  });

  it('keeps PostgreSQL migration schema idempotent with cascading deletes and timing columns', () => {
    const sql = fs.readFileSync('server/multiAgent/store/migrations/001_multi_agent.sql', 'utf8');
    for (const table of [
      'ai_runs',
      'ai_tasks',
      'ai_messages',
      'ai_evidence',
      'ai_approvals',
      'ai_agent_events',
      'ai_checkpoints',
    ]) {
      assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`, 'i'));
    }
    assert.match(sql, /ON DELETE CASCADE/i);
    assert.match(sql, /timing_json/i);
    assert.match(sql, /lease_worker_id/i);
    assert.match(sql, /lease_expires_at/i);
    assert.match(sql, /arguments_digest/i);
  });

  it('keeps client multi-agent code free of localStorage token persistence and keeps checklist NO-GO', () => {
    const clientCode = fs.readFileSync('src/features/ai/multiAgent/multiAgentClient.ts', 'utf8');
    assert.equal(/localStorage\.setItem|sessionStorage\.setItem/.test(clientCode), false);
    assert.equal(/process\.env/.test(clientCode), false);

    const uiCode = fs.readFileSync('src/components/ai/MultiAgentControlRoom.tsx', 'utf8');
    assert.equal(/localStorage\.setItem|sessionStorage\.setItem/.test(uiCode), false);
    assert.equal(/dangerouslySetInnerHTML|window\.alert|window\.open/.test(uiCode), false);

    const archDoc = fs.readFileSync('docs/ARCHITECTURE.md', 'utf8');
    assert.match(archDoc, /001_multi_agent\.sql/);
    assert.match(archDoc, /maxRunDurationMs: null/);

    const deployDoc = fs.readFileSync('docs/RENDER_BACKEND_DEPLOY.md', 'utf8');
    assert.match(deployDoc, /GEMINI_LEAD_API_KEY/);
    assert.match(deployDoc, /001_multi_agent\.sql/);

    const checklist = fs.readFileSync('docs/RELEASE_CHECKLIST.md', 'utf8');
    assert.match(checklist, /Current Release Decision:\s*\*\*`NO-GO`\*\*/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { selectAgentsForRequest } from '../features/ai/multiAgent/index.ts';
import {
  classifyAgentProviderError,
  getMultiAgentCredentialSummary,
  invokeAgentTurn,
} from '../../server/multiAgent/index.ts';

describe('Multi-Agent Batch 8: Per-Agent Gemini Adapter & Smart Selection', () => {
  it('resolves role keys vs legacy fallback without leaking any secret value', () => {
    const env = {
      GEMINI_API_KEY: 'AIzaSyLegacySharedKey1234567890',
      GEMINI_DEVELOPER_API_KEY: 'AIzaSyDeveloperKey1234567890',
      GEMINI_REVIEWER_API_KEY: 'AIzaSyReviewerKey1234567890',
    };

    const summary = getMultiAgentCredentialSummary(env, true);
    assert.equal(summary.anyAvailable, true);
    assert.equal(summary.allDedicatedKeys, false);
    assert.equal(summary.usingSharedFallback, true);
    assert.equal(summary.agents.developer.source, 'role_key');
    assert.equal(summary.agents.reviewer.source, 'role_key');
    assert.equal(summary.agents.lead.source, 'shared_fallback');
    assert.ok(summary.agents.lead.sharedQuotaDisclosure);

    // Ensure zero secret material in serialized summary
    const serialized = JSON.stringify(summary);
    assert.ok(!serialized.includes('AIzaSyLegacySharedKey1234567890'));
    assert.ok(!serialized.includes('AIzaSyDeveloperKey1234567890'));

    // With fallback disabled, agents without dedicated keys are marked missing
    const strict = getMultiAgentCredentialSummary(env, false);
    assert.equal(strict.agents.lead.available, false);
    assert.equal(strict.agents.lead.source, 'missing');
    assert.equal(strict.agents.developer.available, true);
  });

  it('classifies quota 429, transient 503, and timeout errors cleanly', () => {
    const quota = classifyAgentProviderError(new Error('429 RESOURCE_EXHAUSTED retry in 45s'));
    assert.equal(quota.code, 'RATE_LIMITED');
    assert.equal(quota.pauseForQuota, true);
    assert.equal(quota.retryAfterSeconds, 45);

    const transient = classifyAgentProviderError(new Error('503 Service Unavailable'));
    assert.equal(transient.code, 'TRANSIENT_UPSTREAM');
    assert.equal(transient.retryable, true);

    const timeoutErr = new Error('Call timed out after 5000ms');
    timeoutErr.name = 'AbortError';
    const timeout = classifyAgentProviderError(timeoutErr);
    assert.equal(timeout.code, 'TIMEOUT');
    assert.equal(timeout.retryable, true);
  });

  it('invokes Gemini with store: false, filters tools to agent allowlist, and retries once on 503', async () => {
    let calls = 0;
    let capturedParams: Record<string, unknown> | null = null;

    const result = await invokeAgentTurn({
      agentId: 'reviewer',
      inputText: 'Review proposed patch',
      requestedToolNames: ['read_manifest', 'write_working_copy_file', 'git_push_changes'],
      env: { GEMINI_API_KEY: 'test_key_placeholder' },
      clientFactory: () =>
        ({
          interactions: {
            create: async (params: Record<string, unknown>) => {
              calls += 1;
              capturedParams = params;
              if (calls === 1) throw new Error('503 temporary error');
              return { output_text: 'APPROVE after checking manifest.' };
            },
          },
        }) as unknown as never,
    });

    assert.equal(result.ok, true);
    assert.equal(calls, 2);
    assert.equal(capturedParams?.['store'], false);
    if (result.ok) {
      assert.deepEqual(result.allowedToolsSent, ['read_manifest']);
      assert.match(result.text, /APPROVE/);
    }
  });

  it('selects single vs multi-agent teams smartly and never includes a security agent', () => {
    const simple = selectAgentsForRequest({
      userRequest: 'What is the package name?',
      agentMode: 'auto',
      hasActiveProject: true,
    });
    assert.equal(simple.mode, 'single');
    assert.deepEqual(simple.selectedAgents, ['lead']);

    const complexFix = selectAgentsForRequest({
      userRequest: 'Fix the exported activity bug, check Android 14 compatibility, review the patch, and run tests',
      agentMode: 'auto',
      hasActiveProject: true,
    });
    assert.equal(complexFix.mode, 'multi');
    assert.ok(complexFix.selectedAgents.includes('lead'));
    assert.ok(complexFix.selectedAgents.includes('developer'));
    assert.ok(complexFix.selectedAgents.includes('reviewer'));
    assert.ok(complexFix.selectedAgents.includes('research'));
    assert.ok(complexFix.selectedAgents.includes('testing'));
    assert.ok(!complexFix.selectedAgents.includes('security' as never));

    const forcedSingle = selectAgentsForRequest({
      userRequest: 'Fix everything and run full audit',
      agentMode: 'single',
      hasActiveProject: true,
    });
    assert.equal(forcedSingle.mode, 'single');
    assert.deepEqual(forcedSingle.selectedAgents, ['lead']);
  });
});

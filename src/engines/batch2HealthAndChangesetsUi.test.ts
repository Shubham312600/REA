import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { MultiAgentApiClient } from '../features/ai/multiAgent/multiAgentClient.ts';
import {
  GIT_WORKFLOW_LABELS,
  canTransitionGitWorkflow,
} from '../features/git/safeGitWorkflow.ts';

describe('Batch 2 — Provider Health & Safe Git Changesets UI', () => {
  it('supports list, create, get, and transition changeset REST calls in MultiAgentApiClient', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const fakeChangeset = {
      id: 'cs_test_1',
      ownerId: 'owner_1',
      projectId: null,
      runId: null,
      taskId: null,
      repoKey: 'github:org/repo@main',
      provider: 'github' as const,
      repository: 'org/repo',
      baseBranch: 'main',
      taskBranch: 'rea/task-fix',
      baseCommitSha: 'abc1234',
      status: 'editing' as const,
      filesChanged: [],
      unifiedDiff: '--- a/a.ts\n+++ b/a.ts',
      safetyReport: { safeToApply: true },
      validationSummary: { overall: 'not_run' as const, ranAt: null, checks: [] },
      reviewerDecision: 'pending' as const,
      reviewerNotes: null,
      approvalId: null,
      approvalStatus: 'none' as const,
      pushedCommitSha: null,
      pushedCommitUrl: null,
      rollbackAvailable: true,
      rolledBackAt: null,
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    };

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      if (url.includes('/transition')) {
        return new Response(
          JSON.stringify({ ok: true, changeset: { ...fakeChangeset, status: 'validation' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/ai/changesets/cs_test_1')) {
        return new Response(JSON.stringify({ ok: true, changeset: fakeChangeset }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if ((init?.method ?? 'GET') === 'POST') {
        return new Response(JSON.stringify({ ok: true, changeset: fakeChangeset }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, changesets: [fakeChangeset] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const client = new MultiAgentApiClient({
      baseUrl: 'https://example.invalid',
      fetchImpl: mockFetch,
    });

    const listed = await client.listChangesets({
      runId: 'run_1',
      repoKey: 'github:org/repo@main',
      limit: 10,
    });
    assert.equal(listed.changesets.length, 1);

    const created = await client.createChangeset({
      repoKey: 'github:org/repo@main',
      provider: 'github',
      repository: 'org/repo',
      taskBranch: 'rea/task-fix',
      unifiedDiff: '--- a/a.ts\n+++ b/a.ts',
    });
    assert.equal(created.changeset.id, 'cs_test_1');

    const loaded = await client.getChangeset('cs_test_1');
    assert.equal(loaded.changeset.taskBranch, 'rea/task-fix');

    const transitioned = await client.transitionChangeset('cs_test_1', {
      toStatus: 'validation',
      reviewerNotes: 'Ready for checks',
    });
    assert.equal(transitioned.changeset.status, 'validation');

    assert.equal(calls.length, 4);
    assert.match(calls[0]!.url, /\/api\/ai\/changesets\?runId=run_1&repoKey=github%3Aorg%2Frepo%40main&limit=10$/);
    assert.equal(calls[1]!.method, 'POST');
    assert.match(calls[2]!.url, /\/api\/ai\/changesets\/cs_test_1$/);
    assert.match(calls[3]!.url, /\/api\/ai\/changesets\/cs_test_1\/transition$/);
    assert.deepEqual(JSON.parse(calls[3]!.body!), {
      toStatus: 'validation',
      reviewerNotes: 'Ready for checks',
    });
  });

  it('wires ProviderHealthPanel cleanly into MultiAgentControlRoom without loops or unsafe sinks', () => {
    const panelSrc = fs.readFileSync('src/components/ai/ProviderHealthPanel.tsx', 'utf8');
    assert.match(panelSrc, /getProviderHealth/);
    assert.match(panelSrc, /quotaDisclosure/);
    assert.match(panelSrc, /tabular-nums/);
    assert.match(panelSrc, /hasLoadedRef/);
    assert.equal(/animate-pulse/.test(panelSrc), false, 'No decorative pulsing dots');
    assert.equal(/dangerouslySetInnerHTML|innerHTML/.test(panelSrc), false);
    assert.equal(/localStorage|sessionStorage/.test(panelSrc), false);

    const roomSrc = fs.readFileSync('src/components/ai/MultiAgentControlRoom.tsx', 'utf8');
    assert.match(roomSrc, /import \{ ProviderHealthPanel \} from '\.\/ProviderHealthPanel'/);
    assert.match(roomSrc, /<ProviderHealthPanel/);
    assert.match(roomSrc, /title="Live Provider Health"/);
  });

  it('wires SafeGitChangesetsPanel and Save as Changeset into GitRepositoryManagerCard safely', () => {
    const csSrc = fs.readFileSync('src/components/git/SafeGitChangesetsPanel.tsx', 'utf8');
    assert.match(csSrc, /listChangesets/);
    assert.match(csSrc, /transitionChangeset/);
    assert.match(csSrc, /canTransitionGitWorkflow/);
    assert.match(csSrc, /GIT_WORKFLOW_LABELS/);
    assert.match(csSrc, /parsed\.protocol === 'https:'/);
    assert.equal(/dangerouslySetInnerHTML|innerHTML/.test(csSrc), false);
    assert.equal(/localStorage|sessionStorage/.test(csSrc), false);

    assert.equal(canTransitionGitWorkflow('editing', 'validation'), true);
    assert.equal(canTransitionGitWorkflow('created', 'pushed'), false);
    assert.equal(/fixed/i.test(GIT_WORKFLOW_LABELS.created), false);

    const gitCardSrc = fs.readFileSync('src/components/git/GitRepositoryManagerCard.tsx', 'utf8');
    assert.match(gitCardSrc, /import \{ SafeGitChangesetsPanel \} from '\.\/SafeGitChangesetsPanel'/);
    assert.match(gitCardSrc, /Save as Changeset/);
    assert.match(gitCardSrc, /createChangeset/);
    assert.match(gitCardSrc, /<SafeGitChangesetsPanel/);
  });
});

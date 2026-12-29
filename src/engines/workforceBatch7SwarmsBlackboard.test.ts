import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { WorkerPoolManager } from '../../server/multiAgent/workerPoolManager.ts';
import { DynamicTaskAllocator } from '../../server/multiAgent/dynamicAllocator.ts';
import {
  SwarmManager,
  evaluateSwarmEligibility,
} from '../../server/multiAgent/swarmManager.ts';
import { BlackboardService } from '../../server/multiAgent/blackboardService.ts';

function makeHarness() {
  const store = new InMemoryMultiAgentStore();
  const pool = new WorkerPoolManager(store);
  const allocator = new DynamicTaskAllocator(pool);
  const swarms = new SwarmManager(pool, allocator);
  const blackboard = new BlackboardService();
  return { store, pool, allocator, swarms, blackboard };
}

describe('Workforce Batch 7: Temporary Task Swarms & Shared Intelligence Blackboard', () => {
  it('blocks ineligible swarms for single-file, sequential, single-discipline, or unplanned work', () => {
    const singleFile = evaluateSwarmEligibility({
      workPackageCount: 3,
      roleIds: ['backend', 'unit_integration_testing'],
      isSingleFileOrSimpleQuestion: true,
      hasIntegrationAndReviewPlan: true,
      maxWorkers: 3,
      ttlMs: 10 * 60_000,
    });
    assert.equal(singleFile.eligible, false);
    assert.ok(singleFile.reasons.some((r) => r.includes('one-file')));

    const sequential = evaluateSwarmEligibility({
      workPackageCount: 2,
      roleIds: ['backend', 'code_architecture_review'],
      isMostlySequential: true,
      hasIntegrationAndReviewPlan: true,
      maxWorkers: 2,
      ttlMs: 10 * 60_000,
    });
    assert.equal(sequential.eligible, false);

    const singleRole = evaluateSwarmEligibility({
      workPackageCount: 2,
      roleIds: ['backend', 'backend'],
      hasIntegrationAndReviewPlan: true,
      maxWorkers: 2,
      ttlMs: 10 * 60_000,
    });
    assert.equal(singleRole.eligible, false);
    assert.ok(singleRole.reasons.some((r) => r.includes('2 distinct specialist roles')));

    const noPlan = evaluateSwarmEligibility({
      workPackageCount: 3,
      roleIds: ['android', 'repository_explorer', 'code_architecture_review'],
      hasIntegrationAndReviewPlan: false,
      maxWorkers: 3,
      ttlMs: 10 * 60_000,
    });
    assert.equal(noPlan.eligible, false);
  });

  it('activates a bounded swarm, acquires workers from the pool, and dissolves cleanly with private context reset', async () => {
    const { pool, swarms } = makeHarness();
    const nowMs = Date.parse('2026-12-29T12:00:00.000Z');

    const proposed = swarms.proposeSwarm({
      ownerId: 'owner_a',
      runId: 'run_swm',
      parentTaskId: 'parent_apk_bug',
      purpose: 'Investigate multidex crash across Kotlin, DEX parser, and tests',
      roleIds: ['android', 'repository_explorer', 'code_architecture_review', 'unit_integration_testing'],
      workPackageCount: 4,
      hasIntegrationAndReviewPlan: true,
      maxWorkers: 4,
      ttlMs: 30 * 60_000,
      nowMs,
    });
    assert.equal(proposed.ok, true);
    if (!proposed.ok) return;

    const activated = await swarms.activateSwarm({
      ownerId: 'owner_a',
      swarmId: proposed.swarm.swarmId,
      nowMs,
    });
    assert.equal(activated.ok, true);
    if (!activated.ok) return;
    assert.equal(activated.swarm.status, 'active');
    assert.equal(activated.acquiredWorkerIds.length, 4);

    // Confirm cross-owner isolation
    const crossOwner = swarms.getSwarm('owner_b', proposed.swarm.swarmId);
    assert.equal(crossOwner, null);

    // Dissolve returns all 4 workers to idle and preserves auditable member history
    const firstWorker = activated.acquiredWorkerIds[0]!;
    pool.setWorkerPrivateContext(firstWorker, {
      contextEpoch: 1,
      runId: 'run_swm',
      taskId: 'sub',
      ephemeralNotes: ['temp swarm note'],
      temporaryKeys: { k: 'strip' },
    });

    const dissolved = await swarms.dissolveSwarm({
      ownerId: 'owner_a',
      swarmId: proposed.swarm.swarmId,
      summary: 'Root cause identified and verified.',
      nowIso: new Date(nowMs + 10_000).toISOString(),
    });
    assert.equal(dissolved.ok, true);
    if (!dissolved.ok) return;
    assert.equal(dissolved.swarm.status, 'dissolved');
    assert.equal(dissolved.swarm.memberWorkerIds.length, 0);
    assert.equal(dissolved.swarm.memberHistory.length, 4);
    assert.ok(dissolved.swarm.memberHistory.every((m) => m.releasedAt !== null));
    assert.equal(dissolved.releasedWorkerIds.length, 4);
    assert.equal(pool.getWorkerPrivateContext(firstWorker, 1), null);
  });

  it('auto-expires swarms whose deadline TTL passed and releases their workers', async () => {
    const { swarms } = makeHarness();
    const nowMs = Date.parse('2026-12-29T12:00:00.000Z');
    const proposed = swarms.proposeSwarm({
      ownerId: 'owner_a',
      runId: 'run_exp',
      parentTaskId: 'p_exp',
      purpose: 'Short-lived spike',
      roleIds: ['backend', 'code_architecture_review'],
      workPackageCount: 2,
      hasIntegrationAndReviewPlan: true,
      ttlMs: 120_000,
      nowMs,
    });
    assert.equal(proposed.ok, true);
    if (!proposed.ok) return;

    await swarms.activateSwarm({ ownerId: 'owner_a', swarmId: proposed.swarm.swarmId, nowMs });
    const expired = await swarms.reclaimExpiredSwarms('owner_a', nowMs + 125_000);
    assert.equal(expired.length, 1);
    assert.equal(expired[0]?.status, 'expired');
    assert.equal(expired[0]?.memberWorkerIds.length, 0);
  });

  it('manages typed blackboard entries with conflict detection, evidence-gated validation, and revision staleness', () => {
    const { blackboard } = makeHarness();
    const first = blackboard.postEntry({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      entryType: 'contract',
      key: 'api.version',
      value: { version: 'v1', apiKey: 'should-redact' },
      baseRevision: 'rev_1',
    });
    assert.equal(first.entry.status, 'proposed');
    assert.equal(first.conflictedEntryIds.length, 0);
    assert.notEqual(first.entry.value['apiKey'], 'should-redact');

    // Conflicting value on same (projectId, entryType, key) marks both disputed
    const conflict = blackboard.postEntry({
      ownerId: 'owner_a',
      projectId: 'proj_1',
      entryType: 'contract',
      key: 'api.version',
      value: { version: 'v2' },
      baseRevision: 'rev_1',
    });
    assert.equal(conflict.entry.status, 'disputed');
    assert.deepEqual(conflict.conflictedEntryIds, [first.entry.entryId]);

    // Validation requires evidence ID
    const missingEv = blackboard.validateEntry({
      ownerId: 'owner_a',
      entryId: conflict.entry.entryId,
    });
    assert.equal(missingEv.ok, false);
    if (!missingEv.ok) assert.equal(missingEv.code, 'EVIDENCE_REQUIRED');

    // Validating with evidence supersedes conflicting entry cleanly
    const resolved = blackboard.validateEntry({
      ownerId: 'owner_a',
      entryId: conflict.entry.entryId,
      evidenceIds: ['ev_123'],
    });
    assert.equal(resolved.ok, true);
    if (resolved.ok) {
      assert.equal(resolved.entry.status, 'validated');
      assert.deepEqual(resolved.supersededEntryIds, [first.entry.entryId]);
    }

    // Revision change marks validated entry stale
    const staleCount = blackboard.markRevisionStale('owner_a', 'proj_1', 'rev_2');
    assert.equal(staleCount, 1);

    const summary = blackboard.getBoundedSummary({ ownerId: 'owner_a', projectId: 'proj_1' });
    assert.ok(summary.includes('STALE'));

    // Cross-owner isolation
    assert.equal(blackboard.listEntries({ ownerId: 'owner_b', projectId: 'proj_1' }).length, 0);
  });
});

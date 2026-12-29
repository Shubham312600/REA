import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MISSION_STAGES,
  MISSION_STAGE_TRANSITIONS,
  MissionController,
  RELEASE_CHECK_DOMAINS,
} from '../../server/multiAgent/index.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';
import { createMultiAgentRouter } from '../../server/multiAgent/router.ts';

describe('Batch 14 — Project Mission Mode 10-Stage Lifecycle', () => {
  it('defines the canonical 10-stage lifecycle order and rejects illegal stage jumps', async () => {
    assert.deepEqual(MISSION_STAGES, [
      'intake',
      'discovery',
      'audit',
      'planning',
      'approval',
      'execution',
      'coordination',
      'verification',
      'replanning',
      'delivery',
    ]);
    assert.deepEqual(MISSION_STAGE_TRANSITIONS.delivery, []);

    const ctrl = new MissionController();
    const created = await ctrl.createMission({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      goal: 'Ship workforce mission mode token=AIzaSyDummyKeyForMissionRedaction12',
      successCriteria: ['All lifecycle gates enforced'],
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.mission.stage, 'intake');
    assert.equal(created.mission.goal.includes('AIzaSyDummyKeyForMissionRedaction12'), false);

    // Jumping directly from intake -> execution must fail
    const badJump = await ctrl.advanceStage({
      ownerId: 'owner-1',
      missionId: created.mission.missionId,
      targetStage: 'execution',
      actorId: 'lead',
    });
    assert.equal(badJump.ok, false);
    if (!badJump.ok) {
      assert.equal(badJump.code, 'INVALID_STAGE_TRANSITION');
    }
  });

  it('enforces explicit human approval gate before execution and verification evidence before delivery', async () => {
    const ctrl = new MissionController();
    const created = await ctrl.createMission({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      goal: 'Refactor worker allocation',
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const id = created.mission.missionId;

    for (const stage of ['discovery', 'audit', 'planning', 'approval'] as const) {
      const step = await ctrl.advanceStage({
        ownerId: 'owner-1',
        missionId: id,
        targetStage: stage,
        actorId: 'lead',
      });
      assert.equal(step.ok, true);
    }

    // Attempt approval -> execution without human approval
    const blocked = await ctrl.advanceStage({
      ownerId: 'owner-1',
      missionId: id,
      targetStage: 'execution',
      actorId: 'lead',
    });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.code, 'APPROVAL_REQUIRED');
    }

    // Approve explicitly, then advance through execution -> coordination -> verification
    const approved = await ctrl.approveMission({
      ownerId: 'owner-1',
      missionId: id,
      approverId: 'user-alice',
    });
    assert.equal(approved.ok, true);

    for (const stage of ['execution', 'coordination', 'verification'] as const) {
      const step = await ctrl.advanceStage({
        ownerId: 'owner-1',
        missionId: id,
        targetStage: stage,
        actorId: 'lead',
      });
      assert.equal(step.ok, true);
    }

    // Attempt verification -> delivery without evidence IDs
    const noEvidence = await ctrl.advanceStage({
      ownerId: 'owner-1',
      missionId: id,
      targetStage: 'delivery',
      actorId: 'reviewer',
    });
    assert.equal(noEvidence.ok, false);
    if (!noEvidence.ok) {
      assert.equal(noEvidence.code, 'VERIFICATION_EVIDENCE_REQUIRED');
    }

    // Provide verification evidence ID -> enters delivery
    const delivered = await ctrl.advanceStage({
      ownerId: 'owner-1',
      missionId: id,
      targetStage: 'delivery',
      actorId: 'reviewer',
      verificationEvidenceIds: ['ev_test_run_1'],
    });
    assert.equal(delivered.ok, true);
    if (delivered.ok) {
      assert.equal(delivered.mission.stage, 'delivery');
      assert.equal(delivered.mission.gateStatus.verificationPassed, true);
    }
  });

  it('supports safe checkpoint pause/resume and replanning that preserves milestones and forces reapproval on scope increase', async () => {
    const ctrl = new MissionController();
    const created = await ctrl.createMission({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      goal: 'Upgrade storage adapter',
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const id = created.mission.missionId;

    for (const stage of ['discovery', 'audit', 'planning', 'approval'] as const) {
      await ctrl.advanceStage({ ownerId: 'owner-1', missionId: id, targetStage: stage, actorId: 'lead' });
    }
    await ctrl.approveMission({ ownerId: 'owner-1', missionId: id, approverId: 'alice' });
    await ctrl.advanceStage({ ownerId: 'owner-1', missionId: id, targetStage: 'execution', actorId: 'lead' });

    // Pause with checkpoint
    const paused = await ctrl.pauseMission({
      ownerId: 'owner-1',
      missionId: id,
      reason: 'Awaiting staging window',
      checkpointId: 'chk_42',
    });
    assert.equal(paused.ok, true);
    if (paused.ok) {
      assert.equal(paused.mission.status, 'paused');
      assert.equal(paused.mission.lastCheckpointId, 'chk_42');
    }

    // Cannot advance while paused
    const blockedAdvance = await ctrl.advanceStage({
      ownerId: 'owner-1',
      missionId: id,
      targetStage: 'verification',
      actorId: 'lead',
    });
    assert.equal(blockedAdvance.ok, false);
    if (!blockedAdvance.ok) assert.equal(blockedAdvance.code, 'MISSION_NOT_ACTIVE');

    // Resume from checkpoint
    const resumed = await ctrl.resumeMission({ ownerId: 'owner-1', missionId: id });
    assert.equal(resumed.ok, true);
    if (resumed.ok) {
      assert.equal(resumed.mission.status, 'active');
      assert.equal(resumed.mission.lastCheckpointId, 'chk_42');
    }

    // Replan with scope/budget increase -> preserves milestones, bumps planVersion, requires reapproval
    const replanned = await ctrl.replanMission({
      ownerId: 'owner-1',
      missionId: id,
      actorId: 'lead',
      reason: 'Added migration backfill milestone',
      preserveMilestones: ['schema_audit_done'],
      scopeOrBudgetIncreased: true,
    });
    assert.equal(replanned.ok, true);
    if (replanned.ok) {
      assert.equal(replanned.mission.stage, 'replanning');
      assert.equal(replanned.mission.planVersion, 2);
      assert.deepEqual(replanned.mission.completedMilestones, ['schema_audit_done']);
      assert.equal(replanned.mission.gateStatus.requiresReapproval, true);
      assert.equal(replanned.mission.status, 'awaiting_approval');
    }

    // Attempting replanning -> execution must be blocked until reapproved
    const blockedReexec = await ctrl.advanceStage({
      ownerId: 'owner-1',
      missionId: id,
      targetStage: 'execution',
      actorId: 'lead',
    });
    assert.equal(blockedReexec.ok, false);
    if (!blockedReexec.ok) assert.equal(blockedReexec.code, 'APPROVAL_REQUIRED');

    // Reapprove -> execution allowed
    await ctrl.approveMission({ ownerId: 'owner-1', missionId: id, approverId: 'alice' });
    const reexec = await ctrl.advanceStage({
      ownerId: 'owner-1',
      missionId: id,
      targetStage: 'execution',
      actorId: 'lead',
    });
    assert.equal(reexec.ok, true);
  });

  it('produces honest completion reports defaulting to NO-GO when release checks are missing and GO when all pass', async () => {
    const ctrl = new MissionController();
    const m1 = await ctrl.createMission({ ownerId: 'owner-1', projectId: 'p1', goal: 'Release A' });
    assert.equal(m1.ok, true);
    if (!m1.ok) return;

    // Cannot complete before delivery stage
    const tooEarly = await ctrl.completeMission({ ownerId: 'owner-1', missionId: m1.mission.missionId });
    assert.equal(tooEarly.ok, false);
    if (!tooEarly.ok) assert.equal(tooEarly.code, 'NOT_IN_DELIVERY_STAGE');

    for (const stage of ['discovery', 'audit', 'planning', 'approval'] as const) {
      await ctrl.advanceStage({ ownerId: 'owner-1', missionId: m1.mission.missionId, targetStage: stage, actorId: 'lead' });
    }
    await ctrl.approveMission({ ownerId: 'owner-1', missionId: m1.mission.missionId, approverId: 'alice' });
    for (const stage of ['execution', 'verification'] as const) {
      await ctrl.advanceStage({ ownerId: 'owner-1', missionId: m1.mission.missionId, targetStage: stage, actorId: 'lead' });
    }
    await ctrl.advanceStage({
      ownerId: 'owner-1',
      missionId: m1.mission.missionId,
      targetStage: 'delivery',
      actorId: 'reviewer',
      verificationEvidenceIds: ['ev_1'],
    });

    // Missing releaseChecks -> NO-GO
    const doneNoGo = await ctrl.completeMission({
      ownerId: 'owner-1',
      missionId: m1.mission.missionId,
      completedMilestones: ['core_done'],
      limitations: ['Android device matrix pending'],
    });
    assert.equal(doneNoGo.ok, true);
    if (doneNoGo.ok) {
      assert.equal(doneNoGo.report.releaseDecision, 'NO-GO');
      assert.equal(doneNoGo.mission.status, 'completed');
    }

    // Second mission with full passing checks -> GO
    const m2 = await ctrl.createMission({ ownerId: 'owner-1', projectId: 'p1', goal: 'Release B' });
    assert.equal(m2.ok, true);
    if (!m2.ok) return;
    for (const stage of ['discovery', 'audit', 'planning', 'approval'] as const) {
      await ctrl.advanceStage({ ownerId: 'owner-1', missionId: m2.mission.missionId, targetStage: stage, actorId: 'lead' });
    }
    await ctrl.approveMission({ ownerId: 'owner-1', missionId: m2.mission.missionId, approverId: 'alice' });
    for (const stage of ['execution', 'verification'] as const) {
      await ctrl.advanceStage({ ownerId: 'owner-1', missionId: m2.mission.missionId, targetStage: stage, actorId: 'lead' });
    }
    await ctrl.advanceStage({
      ownerId: 'owner-1',
      missionId: m2.mission.missionId,
      targetStage: 'delivery',
      actorId: 'reviewer',
      verificationEvidenceIds: ['ev_all'],
    });
    const doneGo = await ctrl.completeMission({
      ownerId: 'owner-1',
      missionId: m2.mission.missionId,
      releaseChecks: RELEASE_CHECK_DOMAINS.map((domain) => ({
        domain,
        state: 'passed',
        summary: 'Verified with evidence',
      })),
    });
    assert.equal(doneGo.ok, true);
    if (doneGo.ok) {
      assert.equal(doneGo.report.releaseDecision, 'GO');
    }
  });

  it('enforces owner isolation and registers all Batch 14 mission routes on MultiAgentRouter', async () => {
    const orchestrator = new MultiAgentOrchestrator({ store: new InMemoryMultiAgentStore() });
    const created = await orchestrator.missions.createMission({
      ownerId: 'owner-1',
      projectId: 'proj-1',
      goal: 'Private mission',
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    assert.equal(orchestrator.missions.getMission('owner-2', created.mission.missionId), null);
    assert.deepEqual(orchestrator.missions.listMissions('owner-2'), []);
    const crossApprove = await orchestrator.missions.approveMission({
      ownerId: 'owner-2',
      missionId: created.mission.missionId,
      approverId: 'intruder',
    });
    assert.equal(crossApprove.ok, false);
    if (!crossApprove.ok) assert.equal(crossApprove.code, 'OWNER_MISMATCH');

    const router = createMultiAgentRouter({
      orchestrator,
      resolveCaller: () => ({ ownerId: 'owner-1', userId: 'u1', authSource: 'session_bearer' }),
      isTrustedOrigin: () => true,
    });
    const routes = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route!.methods)[0]?.toUpperCase()} ${layer.route!.path}`);

    assert.ok(routes.includes('GET /workforce/missions'));
    assert.ok(routes.includes('GET /workforce/missions/:missionId'));
    assert.ok(routes.includes('POST /workforce/missions'));
    assert.ok(routes.includes('POST /workforce/missions/:missionId/approve'));
    assert.ok(routes.includes('POST /workforce/missions/:missionId/advance'));
    assert.ok(routes.includes('POST /workforce/missions/:missionId/pause'));
    assert.ok(routes.includes('POST /workforce/missions/:missionId/resume'));
    assert.ok(routes.includes('POST /workforce/missions/:missionId/replan'));
    assert.ok(routes.includes('POST /workforce/missions/:missionId/complete'));
    assert.ok(routes.includes('POST /workforce/missions/:missionId/cancel'));
  });
});

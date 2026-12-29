import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';

test('Batch 2: migrations 014-016 persist and hydrate across simulated orchestrator restarts', async () => {
  const sharedStore = new InMemoryMultiAgentStore();
  const orch1 = new MultiAgentOrchestrator({ store: sharedStore });

  // 1. Layered Project Memory (proposed -> disputed -> confirmed -> stale -> archived + delete)
  const mem1 = orch1.layeredMemory.proposeMemory({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    memoryClass: 'technical',
    key: 'auth_flow',
    title: 'Auth Flow V1',
    content: 'Uses bearer tokens on /api/v1.',
    sourceEvidenceIds: ['ev_1'],
    linkedPaths: ['server/auth.ts'],
    authorId: 'worker_1',
    repoRevision: 'rev_a',
  });
  assert.equal(mem1.ok, true);
  if (!mem1.ok) return;

  const memConflict = orch1.layeredMemory.proposeMemory({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    memoryClass: 'technical',
    key: 'auth_flow',
    title: 'Auth Flow V2',
    content: 'Uses session tokens on /api/v2.',
    sourceEvidenceIds: ['ev_2'],
    linkedPaths: ['server/auth.ts'],
    authorId: 'worker_2',
    repoRevision: 'rev_b',
  });
  assert.equal(memConflict.ok, true);
  if (!memConflict.ok) return;
  assert.equal(memConflict.result.conflictDetected, true);

  const confirmed = orch1.layeredMemory.confirmMemory({
    ownerId: 'owner_a',
    memoryId: memConflict.result.memory.memoryId,
    validatorId: 'reviewer_1',
    evidenceIds: ['ev_verified'],
  });
  assert.equal(confirmed.ok, true);

  // Project-scoped delete test in another project
  const tempMem = orch1.layeredMemory.proposeMemory({
    ownerId: 'owner_a',
    projectId: 'proj_temp',
    memoryClass: 'task',
    key: 'scratch',
    title: 'Scratchpad',
    content: 'Should be deleted permanently.',
    authorId: 'worker_1',
  });
  assert.equal(tempMem.ok, true);
  assert.equal(orch1.layeredMemory.deleteProjectMemories('owner_a', 'proj_temp'), 1);

  // Cross-owner memory record (must remain strictly isolated)
  const ownerBMem = orch1.layeredMemory.proposeMemory({
    ownerId: 'owner_b',
    projectId: 'proj_1',
    memoryClass: 'project',
    key: 'secret_rule',
    title: 'Owner B Rule',
    content: 'Private to owner B.',
    authorId: 'worker_b',
  });
  assert.equal(ownerBMem.ok, true);

  // 2. Mission Mode (stage history, approval gate, replan planVersion, completionReport)
  const createdMission = await orch1.missions.createMission({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    goal: 'Ship durable workforce persistence.',
    successCriteria: ['All 014-016 tables persisted'],
    nonGoals: ['UI redesign'],
    targetRevision: 'rev_10',
    stopConditions: ['Missing DB credentials'],
  });
  assert.equal(createdMission.ok, true);
  if (!createdMission.ok) return;
  const missionId = createdMission.mission.missionId;

  const approvedMission = await orch1.missions.approveMission({
    ownerId: 'owner_a',
    missionId,
    approverId: 'human_lead',
  });
  assert.equal(approvedMission.ok, true);

  const replanned = await orch1.missions.replanMission({
    ownerId: 'owner_a',
    missionId,
    actorId: 'lead',
    reason: 'Added monotonic fencing recovery.',
    preserveMilestones: ['batch_1_done'],
    scopeOrBudgetIncreased: false,
  });
  assert.equal(replanned.ok, true);
  if (!replanned.ok) return;
  assert.equal(replanned.mission.planVersion, 2);

  // 3. Workspaces (active overlay + preserved workspace)
  const ws1 = orch1.workspaces.createWorkspace({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    taskId: 'task_tx_1',
    workerId: 'worker_1',
    baseRevision: 'rev_0',
  });
  assert.equal(ws1.ok, true);
  if (!ws1.ok) return;
  const staged = orch1.workspaces.stageFileOverlay({
    ownerId: 'owner_a',
    workspaceId: ws1.workspace.workspaceId,
    filePath: 'src/app.ts',
    content: 'export const version = 2;\n',
  });
  assert.equal(staged.ok, true);

  const wsPreserved = orch1.workspaces.createWorkspace({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    taskId: 'task_paused',
    workerId: 'worker_2',
    baseRevision: 'rev_0',
  });
  assert.equal(wsPreserved.ok, true);
  if (!wsPreserved.ok) return;
  orch1.workspaces.preserveUnsubmittedPatch({
    ownerId: 'owner_a',
    workspaceId: wsPreserved.workspace.workspaceId,
    note: 'Handed off before restart',
  });

  // 4. Leases (acquire -> expire -> re-acquire -> release -> verify monotonic fencingToken survives restart)
  const t0 = 1_700_000_000_000;
  const lease1 = orch1.leases.acquireLease({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    taskId: 'task_tx_1',
    workerId: 'worker_1',
    resourcePath: 'src/app.ts',
    baseRevision: 'rev_0',
    ttlMs: 10_000,
    nowMs: t0,
  });
  assert.equal(lease1.ok, true);
  if (!lease1.ok) return;
  assert.equal(lease1.lease.fencingToken, 1);

  // Seed & commit edit transaction using lease 1
  orch1.editTransactions.seedIntegrationFile(
    'owner_a',
    'proj_1',
    'src/app.ts',
    'export const version = 1;\n',
  );
  const tx1 = await orch1.editTransactions.submitTransaction({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    taskId: 'task_tx_1',
    workerId: 'worker_1',
    workspaceId: ws1.workspace.workspaceId,
    fencingToken: lease1.lease.fencingToken,
    baseFiles: { 'src/app.ts': 'export const version = 1;\n' },
    nowMs: t0 + 1_000,
  });
  assert.equal(tx1.ok, true);
  if (!tx1.ok) return;

  const commit1 = await orch1.editTransactions.commitTransaction({
    ownerId: 'owner_a',
    txId: tx1.transaction.txId,
    nowMs: t0 + 2_000,
  });
  assert.equal(commit1.ok, true);
  if (!commit1.ok) return;
  assert.equal(commit1.transaction.committedRevision, 'rev_1');

  // Acquire lease 2 and expire it to prove max fencing token includes expired leases
  const lease2 = orch1.leases.acquireLease({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    taskId: 'task_tx_2',
    workerId: 'worker_2',
    resourcePath: 'src/app.ts',
    baseRevision: 'rev_1',
    ttlMs: 5_000,
    nowMs: t0 + 3_000,
  });
  assert.equal(lease2.ok, true);
  if (!lease2.ok) return;
  assert.equal(lease2.lease.fencingToken, 2);
  orch1.leases.reconcileExpiredLeases('owner_a', t0 + 20_000);

  // 5. Alerts & Alert Rules (dedup count + acknowledge != resolve)
  orch1.alerts.configureRule({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    category: 'lease_expiry',
    enabled: true,
    severity: 'error',
    threshold: 1,
  });
  const alrt1 = orch1.alerts.recordAlert({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    dedupKey: 'lease:src/app.ts',
    category: 'lease_expiry',
    severity: 'warning',
    title: 'Lease expired',
    message: 'Worker 2 lease timed out.',
  });
  assert.ok(alrt1);
  const alrt2 = orch1.alerts.recordAlert({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    dedupKey: 'lease:src/app.ts',
    category: 'lease_expiry',
    severity: 'warning',
    title: 'Lease expired again',
    message: 'Repeated expiry.',
  });
  assert.ok(alrt2);
  assert.equal(alrt2!.deduplicated, true);
  assert.equal(alrt2!.alert.occurrenceCount, 2);
  assert.equal(alrt2!.alert.severity, 'error'); // promoted by rule

  const acked = orch1.alerts.acknowledgeAlert({
    ownerId: 'owner_a',
    alertId: alrt1!.alert.alertId,
    actorId: 'human_lead',
  });
  assert.equal(acked.ok, true);
  if (!acked.ok) return;
  assert.equal(acked.alert.status, 'acknowledged');

  // 6. Presence heartbeats round-trip
  await sharedStore.recordPresenceHeartbeat({
    heartbeatId: 'hb_1',
    ownerId: 'owner_a',
    projectId: 'proj_1',
    workerId: 'worker_1',
    nodeType: 'worker',
    presenceState: 'busy',
    staleAfterMs: 60_000,
    recordedAt: new Date(t0 + 25_000).toISOString(),
    metadata: { taskId: 'task_tx_1' },
  });

  // Flush all pending write-through persistence operations
  await orch1.flushWorkforceState();

  // Simulate full process restart into brand-new orchestrator instance backed by sharedStore
  const orch2 = new MultiAgentOrchestrator({ store: sharedStore });
  const hydrated = await orch2.hydrateWorkforceState();
  assert.equal(hydrated.layeredMemories, 3); // mem1 archived + memConflict confirmed + ownerBMem
  assert.equal(hydrated.missions, 1);
  assert.equal(hydrated.workspaces, 2);
  assert.equal(hydrated.leases, 2);
  assert.equal(hydrated.editTransactions, 1);
  assert.equal(hydrated.alerts, 1);
  assert.equal(hydrated.alertRules, 1);

  // Verify layered memory states & deletion & owner isolation
  const retrievedA = orch2.layeredMemory.retrieveBounded({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    includeArchived: true,
  });
  assert.equal(retrievedA.items.length, 2);
  assert.ok(retrievedA.items.some((m) => m.verificationStatus === 'confirmed'));
  assert.ok(retrievedA.items.some((m) => m.verificationStatus === 'archived'));
  assert.equal(
    orch2.layeredMemory.retrieveBounded({ ownerId: 'owner_a', projectId: 'proj_temp' }).items.length,
    0,
  );
  assert.equal(
    orch2.layeredMemory.getMemory('owner_a', ownerBMem.result.memory.memoryId),
    null,
  );

  // Verify mission state survived
  const mAfter = orch2.missions.getMission('owner_a', missionId);
  assert.ok(mAfter);
  assert.equal(mAfter!.planVersion, 2);
  assert.equal(mAfter!.gateStatus.approvedByHuman, true);
  assert.deepEqual(mAfter!.completedMilestones, ['batch_1_done']);
  assert.deepEqual(mAfter!.successCriteria, ['All 014-016 tables persisted']);
  assert.equal(orch2.missions.getMission('owner_b', missionId), null);

  // Verify workspaces survived
  const wsAfter = orch2.workspaces.getWorkspace('owner_a', wsPreserved.workspace.workspaceId);
  assert.ok(wsAfter);
  assert.equal(wsAfter!.status, 'preserved');
  assert.equal(wsAfter!.preservedNote, 'Handed off before restart');
  assert.equal(orch2.workspaces.getWorkspace('owner_b', ws1.workspace.workspaceId), null);

  // Verify fencingToken continues monotonically AFTER restart (must be 3, NOT 1!)
  const lease3 = orch2.leases.acquireLease({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    taskId: 'task_tx_3',
    workerId: 'worker_3',
    resourcePath: 'src/app.ts',
    baseRevision: 'rev_1',
    ttlMs: 30_000,
    nowMs: t0 + 30_000,
  });
  assert.equal(lease3.ok, true);
  if (!lease3.ok) return;
  assert.equal(lease3.lease.fencingToken, 3);

  // Verify integration HEAD and committedRevision monotonicity survived restart
  assert.equal(
    orch2.editTransactions.getIntegrationFile('owner_a', 'proj_1', 'src/app.ts'),
    'export const version = 2;\n',
  );
  const ws3 = orch2.workspaces.createWorkspace({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    taskId: 'task_tx_3',
    workerId: 'worker_3',
    baseRevision: 'rev_1',
  });
  assert.equal(ws3.ok, true);
  if (!ws3.ok) return;
  orch2.workspaces.stageFileOverlay({
    ownerId: 'owner_a',
    workspaceId: ws3.workspace.workspaceId,
    filePath: 'src/app.ts',
    content: 'export const version = 3;\n',
  });
  const tx2 = await orch2.editTransactions.submitTransaction({
    ownerId: 'owner_a',
    projectId: 'proj_1',
    taskId: 'task_tx_3',
    workerId: 'worker_3',
    workspaceId: ws3.workspace.workspaceId,
    parentTxId: tx1.transaction.txId,
    fencingToken: lease3.lease.fencingToken,
    baseFiles: { 'src/app.ts': 'export const version = 2;\n' },
    nowMs: t0 + 31_000,
  });
  assert.equal(tx2.ok, true);
  if (!tx2.ok) return;
  const commit2 = await orch2.editTransactions.commitTransaction({
    ownerId: 'owner_a',
    txId: tx2.transaction.txId,
    nowMs: t0 + 32_000,
  });
  assert.equal(commit2.ok, true);
  if (!commit2.ok) return;
  assert.equal(commit2.transaction.committedRevision, 'rev_2');

  // Verify alerts & rules survived with acknowledge != resolve
  const alertsAfter = orch2.alerts.listAlerts({ ownerId: 'owner_a', projectId: 'proj_1' });
  assert.equal(alertsAfter.length, 1);
  assert.equal(alertsAfter[0]!.status, 'acknowledged');
  assert.equal(alertsAfter[0]!.occurrenceCount, 2);
  assert.equal(alertsAfter[0]!.severity, 'error');
  const rulesAfter = orch2.alerts.listRules('owner_a', 'proj_1');
  assert.equal(rulesAfter.length, 1);
  assert.equal(rulesAfter[0]!.severity, 'error');

  // Verify presence heartbeats survived and respect owner isolation
  const hbsA = await sharedStore.listPresenceHeartbeats({ ownerId: 'owner_a', projectId: 'proj_1' });
  assert.equal(hbsA.length, 1);
  assert.equal(hbsA[0]!.workerId, 'worker_1');
  const hbsB = await sharedStore.listPresenceHeartbeats({ ownerId: 'owner_b', projectId: 'proj_1' });
  assert.equal(hbsB.length, 0);
});

test('Batch 2: postgresStore wires all 014-016 tables and router enforces child feature flags', () => {
  const pgStoreSrc = readFileSync('server/multiAgent/store/postgresStore.ts', 'utf8');
  for (const tableExport of [
    'workforceLayeredMemories',
    'workforceMissions',
    'workerWorkspaces',
    'workerFileLeases',
    'editTransactions',
    'warRoomAlerts',
    'warRoomAlertRules',
    'warRoomPresenceHeartbeats',
  ]) {
    assert.ok(
      pgStoreSrc.includes(tableExport),
      `Expected postgresStore.ts to reference Drizzle table ${tableExport}`,
    );
  }

  const routerSrc = readFileSync('server/multiAgent/router.ts', 'utf8');
  const isolatedMatches = routerSrc.match(/flags\.effective\.isolated_workspaces_enabled/g) ?? [];
  const missionMatches = routerSrc.match(/flags\.effective\.mission_mode_enabled/g) ?? [];
  assert.equal(isolatedMatches.length, 10);
  assert.equal(missionMatches.length, 8);
});

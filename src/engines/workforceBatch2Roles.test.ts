import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  AGENT_REGISTRY,
  CORE_AGENT_IDS,
  SPECIALIST_DEPARTMENTS,
  SPECIALIST_ROLE_REGISTRY,
  evaluateSpecialistToolPolicy,
  getSpecialistRoleProfile,
  groupSpecialistRolesByDepartment,
  isToolAllowedForSpecialistRole,
  listSpecialistRoleProfiles,
  validateSpecialistRegistryInvariants,
} from '../features/ai/multiAgent/index.ts';
import { InMemoryMultiAgentStore } from '../../server/multiAgent/store/memoryStore.ts';
import { listOrderedMigrationFiles } from '../db/migrations.ts';

describe('Workforce Batch 2 — Specialist Role Registry & Policy Inheritance', () => {
  it('validates all 12 specialist profiles strictly inherit parent core-agent permissions', () => {
    const check = validateSpecialistRegistryInvariants();
    assert.equal(check.ok, true, check.errors.join('; '));
    assert.equal(listSpecialistRoleProfiles().length, 12);
    assert.equal(CORE_AGENT_IDS.length, 5);

    const grouped = groupSpecialistRolesByDepartment();
    assert.equal(grouped.developer.length, 5);
    assert.equal(grouped.research.length, 3);
    assert.equal(grouped.reviewer.length, 2);
    assert.equal(grouped.testing.length, 2);

    for (const dept of SPECIALIST_DEPARTMENTS) {
      for (const role of grouped[dept]) {
        const parent = AGENT_REGISTRY[role.parentAgentId];
        for (const tool of role.allowedToolNames) {
          assert.equal(
            parent.allowedToolNames.includes(tool),
            true,
            `Role ${role.roleId} tool ${tool} must be inside ${parent.id} allowlist`,
          );
        }
      }
    }
  });

  it('keeps security_regression_review under reviewer and strictly read-only', () => {
    const secRole = getSpecialistRoleProfile('security_regression_review');
    assert.ok(secRole);
    assert.equal(secRole.parentAgentId, 'reviewer');
    assert.equal(secRole.department, 'reviewer');
    assert.equal(secRole.readOnlyByDefault, true);
    assert.equal(isToolAllowedForSpecialistRole('security_regression_review', 'analyze_security_posture'), true);
    assert.equal(isToolAllowedForSpecialistRole('security_regression_review', 'write_working_copy_file'), false);
    assert.equal(isToolAllowedForSpecialistRole('security_regression_review', 'git_push_changes'), false);

    const denied = evaluateSpecialistToolPolicy({
      roleId: 'security_regression_review',
      toolName: 'write_working_copy_file',
      arguments: { artifactPath: 'res/values/strings.xml' },
      autonomyLevel: 3,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(denied.verdict, 'DENY');
    if (denied.verdict === 'DENY') assert.equal(denied.code, 'ROLE_FORBIDDEN');
  });

  it('enforces least-privilege narrowing and autonomy gates on writable roles', () => {
    // Backend cannot invoke APK decompilation or git push even though developer can
    assert.equal(isToolAllowedForSpecialistRole('backend', 'run_decompilation'), false);
    assert.equal(isToolAllowedForSpecialistRole('backend', 'git_push_changes'), false);

    // Frontend can patch working copy at autonomy level 2, blocked at level 1
    const level1 = evaluateSpecialistToolPolicy({
      roleId: 'frontend',
      toolName: 'patch_working_copy_file',
      arguments: { artifactPath: 'res/layout/main.xml' },
      autonomyLevel: 1,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(level1.verdict, 'DENY');

    const level2 = evaluateSpecialistToolPolicy({
      roleId: 'frontend',
      toolName: 'patch_working_copy_file',
      arguments: { artifactPath: 'res/layout/main.xml' },
      autonomyLevel: 2,
      taskReadOnly: false,
      runProjectId: 'proj_1',
    });
    assert.equal(level2.verdict, 'ALLOW');

    // Unknown role rejected
    const unknown = evaluateSpecialistToolPolicy({
      roleId: 'security',
      toolName: 'analyze_security_posture',
      arguments: {},
      autonomyLevel: 3,
      taskReadOnly: true,
      runProjectId: 'proj_1',
    });
    assert.equal(unknown.verdict, 'DENY');
    if (unknown.verdict === 'DENY') assert.equal(unknown.code, 'UNKNOWN_AGENT');
  });
});

describe('Workforce Batch 2 — Migration 010 & Store Parity', () => {
  it('registers ordered idempotent migration 010 with rollback guidance', () => {
    const files = listOrderedMigrationFiles();
    assert.ok(files.includes('010_workforce_roles_and_pool.sql'));
    const sqlPath = path.resolve(process.cwd(), 'server/multiAgent/store/migrations/010_workforce_roles_and_pool.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS agent_role_profiles/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS agent_workers/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS worker_assignments/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS workforce_events/);
    assert.match(sql, /Rollback guidance/);
  });

  it('persists role profiles, workers, assignments, and redacted events in InMemoryMultiAgentStore', async () => {
    const store = new InMemoryMultiAgentStore();
    await store.upsertRoleProfile(SPECIALIST_ROLE_REGISTRY.frontend);
    await store.upsertRoleProfile(SPECIALIST_ROLE_REGISTRY.security_regression_review);
    assert.equal((await store.listRoleProfiles()).length, 2);
    assert.equal((await store.listRoleProfiles('reviewer')).length, 1);

    const now = new Date().toISOString();
    await store.upsertWorker({
      workerId: 'wrk_float_1',
      ownerId: 'owner_a',
      poolKind: 'floating',
      homeDepartment: null,
      currentDepartment: 'developer',
      currentRoleId: 'frontend',
      currentRunId: null,
      currentTaskId: null,
      activeModelSessionId: null,
      presenceState: 'idle',
      contextEpoch: 1,
      lastHeartbeatAt: now,
      metadata: { apiKey: 'secret-should-redact', label: 'slot-1' },
      createdAt: now,
      updatedAt: now,
    });

    const loaded = await store.getWorker('wrk_float_1');
    assert.ok(loaded);
    assert.equal(loaded.metadata.apiKey, '[REDACTED]');
    assert.equal(loaded.metadata.label, 'slot-1');
    assert.equal(loaded.activeModelSessionId, null);
    assert.equal((await store.listWorkers({ ownerId: 'owner_b' })).length, 0);

    await store.upsertWorkerAssignment({
      id: 'asg_1',
      workerId: 'wrk_float_1',
      ownerId: 'owner_a',
      runId: 'run_1',
      taskId: 'task_1',
      department: 'developer',
      roleId: 'frontend',
      modelSessionId: null,
      status: 'assigned',
      reason: 'Initial frontend assignment',
      contextEpoch: 1,
      assignedAt: now,
      releasedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    assert.equal((await store.listWorkerAssignments({ ownerId: 'owner_a', runId: 'run_1' })).length, 1);
    assert.equal((await store.listWorkerAssignments({ ownerId: 'owner_b', runId: 'run_1' })).length, 0);

    await store.appendWorkforceEvent({
      id: 'wevt_1',
      ownerId: 'owner_a',
      runId: 'run_1',
      taskId: 'task_1',
      workerId: 'wrk_float_1',
      roleId: 'frontend',
      eventType: 'WORKER_ASSIGNED',
      summary: 'Assigned wrk_float_1 as frontend',
      payload: { secret: 'hide-me', fencingToken: 3 },
      createdAt: now,
    });
    const events = await store.listWorkforceEvents({ ownerId: 'owner_a', workerId: 'wrk_float_1' });
    assert.equal(events.length, 1);
    assert.equal(events[0]!.payload.secret, '[REDACTED]');
    assert.equal(events[0]!.payload.fencingToken, 3);
  });
});

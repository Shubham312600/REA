import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  CORE_AGENT_IDS,
  DEFAULT_WORKFORCE_FEATURE_FLAGS,
  DEFAULT_WORKFORCE_SIZING,
  SPECIALIST_ROLE_IDS,
  SPECIALIST_ROLE_PARENT_MAP,
  WORKFORCE_CONTRACT_SCHEMA_VERSION,
  assertCoreAgentSetUnchanged,
  assertValidRoleParent,
  assertWorkforceSizingWithinCeiling,
  compareEventCursors,
  decodeEventCursor,
  encodeEventCursor,
  getParentDepartmentForRole,
  getWorkforceContractSnapshot,
  readWorkforceFeatureFlagsFromEnv,
  resolveEffectiveWorkforceFlags,
  validateCorrelationEnvelope,
} from '../features/ai/multiAgent/index.ts';
import { redactForPersistence } from '../../server/multiAgent/store/redact.ts';
import { buildMultiAgentHealthPayload } from '../../server/multiAgent/router.ts';
import { MultiAgentOrchestrator } from '../../server/multiAgent/orchestrator.ts';

describe('Workforce Batch 1 — Core Identity & Role Hierarchy Invariants', () => {
  it('keeps the exact 5 permanent core agents and rejects a 6th security core AI', () => {
    assert.deepEqual([...CORE_AGENT_IDS], ['lead', 'developer', 'reviewer', 'research', 'testing']);
    assert.equal(assertCoreAgentSetUnchanged(CORE_AGENT_IDS).ok, true);
    const withSecurity = assertCoreAgentSetUnchanged([...CORE_AGENT_IDS, 'security']);
    assert.equal(withSecurity.ok, false);
    assert.ok(withSecurity.errors.some((e) => e.includes('security')));
  });

  it('defines the exact 12 specialist roles mapped to the 4 departments', () => {
    assert.equal(SPECIALIST_ROLE_IDS.length, 12);
    assert.equal(getParentDepartmentForRole('frontend'), 'developer');
    assert.equal(getParentDepartmentForRole('backend'), 'developer');
    assert.equal(getParentDepartmentForRole('android'), 'developer');
    assert.equal(getParentDepartmentForRole('database'), 'developer');
    assert.equal(getParentDepartmentForRole('integration'), 'developer');
    assert.equal(getParentDepartmentForRole('repository_explorer'), 'research');
    assert.equal(getParentDepartmentForRole('architecture_research'), 'research');
    assert.equal(getParentDepartmentForRole('documentation_research'), 'research');
    assert.equal(getParentDepartmentForRole('code_architecture_review'), 'reviewer');
    assert.equal(getParentDepartmentForRole('security_regression_review'), 'reviewer');
    assert.equal(getParentDepartmentForRole('unit_integration_testing'), 'testing');
    assert.equal(getParentDepartmentForRole('ui_android_build_testing'), 'testing');

    assert.equal(assertValidRoleParent('security_regression_review', 'reviewer').ok, true);
    assert.equal(assertValidRoleParent('security_regression_review', 'developer').ok, false);
    assert.equal(assertValidRoleParent('unknown_role', 'developer').ok, false);
    assert.equal(Object.keys(SPECIALIST_ROLE_PARENT_MAP).length, 12);
  });

  it('enforces Workforce sizing defaults and hard ceiling of 20 workers', () => {
    assert.equal(DEFAULT_WORKFORCE_SIZING.permanentCoreAgents, 5);
    assert.equal(DEFAULT_WORKFORCE_SIZING.specialistRoleProfiles, 12);
    assert.equal(DEFAULT_WORKFORCE_SIZING.floatingWorkerCapacity, 4);
    assert.equal(DEFAULT_WORKFORCE_SIZING.initialReusableWorkerPool, 6);
    assert.equal(DEFAULT_WORKFORCE_SIZING.normalConcurrentTargetMin, 6);
    assert.equal(DEFAULT_WORKFORCE_SIZING.normalConcurrentTargetMax, 12);
    assert.equal(DEFAULT_WORKFORCE_SIZING.maxConcurrentWorkers, 20);
    assert.equal(DEFAULT_WORKFORCE_SIZING.maxWorkersPerDepartment, 8);

    assert.equal(assertWorkforceSizingWithinCeiling({}).ok, true);
    assert.equal(assertWorkforceSizingWithinCeiling({ maxConcurrentWorkers: 21 }).ok, false);
    assert.equal(assertWorkforceSizingWithinCeiling({ maxWorkersPerDepartment: 25 }).ok, false);
    assert.equal(assertWorkforceSizingWithinCeiling({ permanentCoreAgents: 6 as 5 }).ok, false);
  });
});

describe('Workforce Batch 1 — Feature Flags & Dependency Gating', () => {
  it('defaults all Workforce V2 feature flags to true (unblocked) and supports explicit opt-out', () => {
    const resolved = readWorkforceFeatureFlagsFromEnv({});
    assert.deepEqual(resolved.raw, DEFAULT_WORKFORCE_FEATURE_FLAGS);
    assert.deepEqual(resolved.effective, DEFAULT_WORKFORCE_FEATURE_FLAGS);
    for (const value of Object.values(resolved.effective)) {
      assert.equal(value, true);
    }

    const optedOut = readWorkforceFeatureFlagsFromEnv({
      REA_FF_WORKFORCE_V2: 'false',
    });
    for (const value of Object.values(optedOut.effective)) {
      assert.equal(value, false);
    }
  });

  it('discloses disabled reasons when a child flag is enabled without its parent', () => {
    const resolved = resolveEffectiveWorkforceFlags({
      workforce_v2_enabled: false,
      repo_intel_enabled: true,
      task_swarms_enabled: false,
      mission_mode_enabled: true,
    });
    assert.equal(resolved.raw.repo_intel_enabled, true);
    assert.equal(resolved.effective.repo_intel_enabled, false);
    assert.match(resolved.disabledReasons.repo_intel_enabled ?? '', /workforce_v2_enabled/);

    assert.equal(resolved.raw.mission_mode_enabled, true);
    assert.equal(resolved.effective.mission_mode_enabled, false);
    assert.match(resolved.disabledReasons.mission_mode_enabled ?? '', /workforce_v2_enabled/);

    const withParent = readWorkforceFeatureFlagsFromEnv({
      REA_FF_WORKFORCE_V2: 'true',
      REA_FF_TASK_SWARMS: '1',
      REA_FF_MISSION_MODE: 'yes',
      REA_FF_WAR_ROOM_LIVE: 'false',
    });
    assert.equal(withParent.effective.workforce_v2_enabled, true);
    assert.equal(withParent.effective.task_swarms_enabled, true);
    assert.equal(withParent.effective.mission_mode_enabled, true);
    assert.equal(withParent.effective.war_room_live_enabled, false);
  });
});

describe('Workforce Batch 1 — Correlation Envelope & Event Cursor Helpers', () => {
  it('validates correlation envelopes and rejects mismatched schema versions', () => {
    const valid = validateCorrelationEnvelope({
      schemaVersion: WORKFORCE_CONTRACT_SCHEMA_VERSION,
      projectId: 'proj_1',
      runId: 'run_1',
      taskId: 'task_1',
      conversationId: 'conv_1',
      correlationId: 'corr_1',
      causationId: 'evt_0',
      sourceRecordType: 'ai_messages',
      sourceRecordId: 'msg_1',
      actorKind: 'core_agent',
      actorId: 'lead',
      sensitivity: 'internal_operational',
    });
    assert.equal(valid.ok, true);

    const invalid = validateCorrelationEnvelope({
      schemaVersion: 99,
      sourceRecordType: 'bad/type!',
      sourceRecordId: '',
      actorKind: 'ghost',
      actorId: '',
      sensitivity: 'unknown',
    });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.ok(invalid.errors.length >= 4);
    }
  });

  it('round-trips and orders monotonic event cursors', () => {
    const c1 = encodeEventCursor({ seq: 42, eventId: 'evt_alpha' });
    const c2 = encodeEventCursor({ seq: 43, eventId: 'evt_beta' });
    assert.equal(c1, '42:evt_alpha');
    assert.deepEqual(decodeEventCursor(c1), { seq: 42, eventId: 'evt_alpha' });
    assert.equal(compareEventCursors(decodeEventCursor(c1)!, decodeEventCursor(c2)!), -1);
    assert.equal(decodeEventCursor('bad-cursor'), null);
    assert.equal(decodeEventCursor('-1:evt_a'), null);
    assert.equal(decodeEventCursor('10:bad/id'), null);
  });
});

describe('Workforce Batch 1 — Secret Redaction & Compatibility Metadata', () => {
  it('redacts sensitive credentials while preserving numeric telemetry and fencing tokens', () => {
    const redacted = redactForPersistence({
      signingKey: 'super-secret-signing-key',
      keystorePath: '/tmp/release.jks',
      refreshToken: 'rt_123456',
      bearerHeader: 'Bearer abcdef1234567890',
      clientSecret: 'cs_secret',
      inputTokens: 1200,
      outputTokens: 450,
      totalTokens: 1650,
      fencingToken: 7,
      fencing_token: 8,
      note: 'clean message',
    });

    assert.equal(redacted.signingKey, '[REDACTED]');
    assert.equal(redacted.keystorePath, '[REDACTED]');
    assert.equal(redacted.refreshToken, '[REDACTED]');
    assert.equal(redacted.bearerHeader, '[REDACTED]');
    assert.equal(redacted.clientSecret, '[REDACTED]');
    assert.equal(redacted.inputTokens, 1200);
    assert.equal(redacted.outputTokens, 450);
    assert.equal(redacted.totalTokens, 1650);
    assert.equal(redacted.fencingToken, 7);
    assert.equal(redacted.fencing_token, 8);
    assert.equal(redacted.note, 'clean message');
  });

  it('adds secret-free contract metadata to health payload without breaking legacy fields', () => {
    const orchestrator = new MultiAgentOrchestrator();
    const payload = buildMultiAgentHealthPayload(orchestrator, {});
    assert.equal(payload.enabled, true);
    assert.equal(payload.agentCount, 5);
    assert.deepEqual(payload.agentIds, ['lead', 'developer', 'reviewer', 'research', 'testing']);
    assert.equal(payload.workforceContract.schemaVersion, 1);
    assert.equal(payload.workforceContract.specialistRoleCount, 12);
    assert.equal(payload.featureFlags.effective.workforce_v2_enabled, true);
    assert.equal(getWorkforceContractSnapshot().specialistRoles.length, 12);
  });

  it('ships the repository compatibility map document', () => {
    const docPath = path.resolve(process.cwd(), 'docs/WORKFORCE_COMPATIBILITY_MAP.md');
    const content = fs.readFileSync(docPath, 'utf8');
    assert.match(content, /One Workforce, Zero Parallel Systems/);
    assert.match(content, /010_workforce_roles_and_pool\.sql/);
    assert.match(content, /NO-GO/);
  });
});

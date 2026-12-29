import { CORE_AGENT_IDS, type AgentId } from './types.ts';

export const WORKFORCE_CONTRACT_SCHEMA_VERSION = 1 as const;

export const SPECIALIST_DEPARTMENTS = [
  'developer',
  'research',
  'reviewer',
  'testing',
] as const;

export type SpecialistDepartmentId = (typeof SPECIALIST_DEPARTMENTS)[number];

/**
 * The twelve specialist role profiles defined in Spec Section 4.
 * These are reusable capability profiles managed by the existing core agents —
 * never additional permanent core AI identities.
 */
export const SPECIALIST_ROLE_IDS = [
  // Developer (5)
  'frontend',
  'backend',
  'android',
  'database',
  'integration',
  // Research (3)
  'repository_explorer',
  'architecture_research',
  'documentation_research',
  // Reviewer (2) — security_regression_review stays under Reviewer AI, never a 6th core AI
  'code_architecture_review',
  'security_regression_review',
  // Testing (2)
  'unit_integration_testing',
  'ui_android_build_testing',
] as const;

export type SpecialistRoleId = (typeof SPECIALIST_ROLE_IDS)[number];

export const SPECIALIST_ROLE_PARENT_MAP: Readonly<Record<SpecialistRoleId, SpecialistDepartmentId>> = {
  frontend: 'developer',
  backend: 'developer',
  android: 'developer',
  database: 'developer',
  integration: 'developer',
  repository_explorer: 'research',
  architecture_research: 'research',
  documentation_research: 'research',
  code_architecture_review: 'reviewer',
  security_regression_review: 'reviewer',
  unit_integration_testing: 'testing',
  ui_android_build_testing: 'testing',
};

/**
 * Spec Section 5.1 initial workforce sizing defaults & hard safety ceilings.
 */
export interface WorkforceSizingConfig {
  permanentCoreAgents: 5;
  specialistRoleProfiles: 12;
  floatingWorkerCapacity: number;
  initialReusableWorkerPool: number;
  normalConcurrentTargetMin: number;
  normalConcurrentTargetMax: number;
  maxConcurrentWorkers: number;
  maxWorkersPerDepartment: number;
}

export const DEFAULT_WORKFORCE_SIZING: Readonly<WorkforceSizingConfig> = {
  permanentCoreAgents: 5,
  specialistRoleProfiles: 12,
  floatingWorkerCapacity: 4,
  initialReusableWorkerPool: 6,
  normalConcurrentTargetMin: 6,
  normalConcurrentTargetMax: 12,
  maxConcurrentWorkers: 20,
  maxWorkersPerDepartment: 8,
};

/**
 * Spec Section 5.2 — Distinguish logical identities from live model sessions.
 */
export const LOGICAL_IDENTITY_KINDS = [
  'core_agent',
  'role_profile',
  'worker_capacity',
  'worker_assignment',
  'model_session',
  'task_execution',
] as const;

export type LogicalIdentityKind = (typeof LOGICAL_IDENTITY_KINDS)[number];

export const ACTOR_KINDS = [
  'user',
  'core_agent',
  'worker',
  'system',
  'scheduler',
] as const;

export type WorkforceActorKind = (typeof ACTOR_KINDS)[number];

export const EVENT_SENSITIVITY_LEVELS = [
  'public_project',
  'internal_operational',
  'restricted_artifact',
] as const;

export type EventSensitivityLevel = (typeof EVENT_SENSITIVITY_LEVELS)[number];

/**
 * Shared identity and traceability envelope (Spec Sections 28.9.3 and 29.3).
 */
export interface WorkforceCorrelationEnvelope {
  schemaVersion: number;
  projectId: string | null;
  runId: string | null;
  taskId: string | null;
  conversationId: string | null;
  correlationId: string | null;
  causationId: string | null;
  sourceRecordType: string;
  sourceRecordId: string;
  actorKind: WorkforceActorKind;
  actorId: string;
  sensitivity: EventSensitivityLevel;
}

export interface EventCursor {
  seq: number;
  eventId: string;
}

const SAFE_TOKEN_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

export function isSpecialistRoleId(value: unknown): value is SpecialistRoleId {
  return typeof value === 'string' && (SPECIALIST_ROLE_IDS as readonly string[]).includes(value);
}

export function getParentDepartmentForRole(roleId: SpecialistRoleId): SpecialistDepartmentId {
  return SPECIALIST_ROLE_PARENT_MAP[roleId];
}

export function assertCoreAgentSetUnchanged(candidateIds: readonly string[]): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (candidateIds.length !== CORE_AGENT_IDS.length) {
    errors.push(`Expected exactly ${CORE_AGENT_IDS.length} core agents, received ${candidateIds.length}.`);
  }
  const expected = new Set<string>(CORE_AGENT_IDS);
  const seen = new Set<string>();
  for (const id of candidateIds) {
    if (!expected.has(id)) {
      errors.push(`Unexpected core agent ID "${id}".`);
    }
    if (seen.has(id)) {
      errors.push(`Duplicate core agent ID "${id}".`);
    }
    seen.add(id);
  }
  if (seen.has('security')) {
    errors.push('Standalone "security" core agent is forbidden; use reviewer/security_regression_review.');
  }
  return { ok: errors.length === 0, errors };
}

export function assertValidRoleParent(roleId: string, parentAgentId: string): {
  ok: boolean;
  error?: string;
} {
  if (!isSpecialistRoleId(roleId)) {
    return { ok: false, error: `Unknown specialist role "${roleId}".` };
  }
  const expectedParent = SPECIALIST_ROLE_PARENT_MAP[roleId];
  if (parentAgentId !== expectedParent) {
    return {
      ok: false,
      error: `Specialist role "${roleId}" must belong to "${expectedParent}", not "${parentAgentId}".`,
    };
  }
  return { ok: true };
}

export function assertWorkforceSizingWithinCeiling(
  sizing: Partial<WorkforceSizingConfig>,
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const merged: WorkforceSizingConfig = {
    ...DEFAULT_WORKFORCE_SIZING,
    ...sizing,
  };
  if (merged.permanentCoreAgents !== 5) {
    errors.push('permanentCoreAgents must remain 5.');
  }
  if (merged.specialistRoleProfiles !== 12) {
    errors.push('specialistRoleProfiles must remain 12.');
  }
  if (!Number.isInteger(merged.floatingWorkerCapacity) || merged.floatingWorkerCapacity < 0 || merged.floatingWorkerCapacity > merged.maxConcurrentWorkers) {
    errors.push('floatingWorkerCapacity must be an integer between 0 and maxConcurrentWorkers.');
  }
  if (!Number.isInteger(merged.initialReusableWorkerPool) || merged.initialReusableWorkerPool < 1 || merged.initialReusableWorkerPool > merged.maxConcurrentWorkers) {
    errors.push('initialReusableWorkerPool must be an integer between 1 and maxConcurrentWorkers.');
  }
  if (!Number.isInteger(merged.maxConcurrentWorkers) || merged.maxConcurrentWorkers < 1 || merged.maxConcurrentWorkers > 20) {
    errors.push('maxConcurrentWorkers must be an integer between 1 and 20 (hard safety ceiling).');
  }
  if (!Number.isInteger(merged.maxWorkersPerDepartment) || merged.maxWorkersPerDepartment < 1 || merged.maxWorkersPerDepartment > merged.maxConcurrentWorkers) {
    errors.push('maxWorkersPerDepartment must be an integer between 1 and maxConcurrentWorkers.');
  }
  if (merged.normalConcurrentTargetMin < 1 || merged.normalConcurrentTargetMin > merged.normalConcurrentTargetMax) {
    errors.push('normalConcurrentTargetMin must be >= 1 and <= normalConcurrentTargetMax.');
  }
  if (merged.normalConcurrentTargetMax > merged.maxConcurrentWorkers) {
    errors.push('normalConcurrentTargetMax cannot exceed maxConcurrentWorkers.');
  }
  return { ok: errors.length === 0, errors };
}

export function validateCorrelationEnvelope(raw: unknown):
  | { ok: true; value: WorkforceCorrelationEnvelope }
  | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ['Correlation envelope must be an object.'] };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== WORKFORCE_CONTRACT_SCHEMA_VERSION) {
    errors.push(`schemaVersion must equal ${WORKFORCE_CONTRACT_SCHEMA_VERSION}.`);
  }
  const checkOptionalId = (field: string): string | null => {
    const val = obj[field];
    if (val === null || val === undefined) return null;
    if (typeof val !== 'string' || !SAFE_TOKEN_RE.test(val)) {
      errors.push(`${field} must be null or a safe identifier.`);
      return null;
    }
    return val;
  };
  const projectId = checkOptionalId('projectId');
  const runId = checkOptionalId('runId');
  const taskId = checkOptionalId('taskId');
  const conversationId = checkOptionalId('conversationId');
  const correlationId = checkOptionalId('correlationId');
  const causationId = checkOptionalId('causationId');

  const sourceRecordType = typeof obj.sourceRecordType === 'string' && SAFE_TOKEN_RE.test(obj.sourceRecordType)
    ? obj.sourceRecordType
    : '';
  if (!sourceRecordType) errors.push('sourceRecordType must be a safe non-empty identifier.');

  const sourceRecordId = typeof obj.sourceRecordId === 'string' && SAFE_TOKEN_RE.test(obj.sourceRecordId)
    ? obj.sourceRecordId
    : '';
  if (!sourceRecordId) errors.push('sourceRecordId must be a safe non-empty identifier.');

  const actorKind = obj.actorKind;
  if (typeof actorKind !== 'string' || !(ACTOR_KINDS as readonly string[]).includes(actorKind)) {
    errors.push(`actorKind must be one of: ${ACTOR_KINDS.join(', ')}.`);
  }

  const actorId = typeof obj.actorId === 'string' && SAFE_TOKEN_RE.test(obj.actorId)
    ? obj.actorId
    : '';
  if (!actorId) errors.push('actorId must be a safe non-empty identifier.');

  const sensitivity = obj.sensitivity;
  if (typeof sensitivity !== 'string' || !(EVENT_SENSITIVITY_LEVELS as readonly string[]).includes(sensitivity)) {
    errors.push(`sensitivity must be one of: ${EVENT_SENSITIVITY_LEVELS.join(', ')}.`);
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      schemaVersion: WORKFORCE_CONTRACT_SCHEMA_VERSION,
      projectId,
      runId,
      taskId,
      conversationId,
      correlationId,
      causationId,
      sourceRecordType,
      sourceRecordId,
      actorKind: actorKind as WorkforceActorKind,
      actorId,
      sensitivity: sensitivity as EventSensitivityLevel,
    },
  };
}

export function encodeEventCursor(cursor: EventCursor): string {
  if (!Number.isSafeInteger(cursor.seq) || cursor.seq < 0) {
    throw new Error('Event cursor seq must be a non-negative safe integer.');
  }
  if (!SAFE_TOKEN_RE.test(cursor.eventId)) {
    throw new Error('Event cursor eventId must be a safe identifier.');
  }
  return `${cursor.seq}:${cursor.eventId}`;
}

export function decodeEventCursor(raw: string): EventCursor | null {
  if (typeof raw !== 'string') return null;
  const sep = raw.indexOf(':');
  if (sep <= 0 || sep >= raw.length - 1) return null;
  const seqStr = raw.slice(0, sep);
  const eventId = raw.slice(sep + 1);
  if (!/^\d+$/.test(seqStr)) return null;
  const seq = Number(seqStr);
  if (!Number.isSafeInteger(seq) || seq < 0) return null;
  if (!SAFE_TOKEN_RE.test(eventId)) return null;
  return { seq, eventId };
}

export function compareEventCursors(a: EventCursor, b: EventCursor): number {
  if (a.seq !== b.seq) return a.seq < b.seq ? -1 : 1;
  return a.eventId.localeCompare(b.eventId);
}

export function getWorkforceContractSnapshot(): {
  schemaVersion: number;
  coreAgentIds: readonly AgentId[];
  departments: readonly SpecialistDepartmentId[];
  specialistRoles: readonly SpecialistRoleId[];
  specialistParentMap: Readonly<Record<SpecialistRoleId, SpecialistDepartmentId>>;
  sizingDefaults: Readonly<WorkforceSizingConfig>;
  logicalIdentityKinds: readonly LogicalIdentityKind[];
} {
  return {
    schemaVersion: WORKFORCE_CONTRACT_SCHEMA_VERSION,
    coreAgentIds: [...CORE_AGENT_IDS],
    departments: [...SPECIALIST_DEPARTMENTS],
    specialistRoles: [...SPECIALIST_ROLE_IDS],
    specialistParentMap: { ...SPECIALIST_ROLE_PARENT_MAP },
    sizingDefaults: { ...DEFAULT_WORKFORCE_SIZING },
    logicalIdentityKinds: [...LOGICAL_IDENTITY_KINDS],
  };
}

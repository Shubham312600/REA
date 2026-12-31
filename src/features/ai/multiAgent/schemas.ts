import {
  CORE_AGENT_IDS,
  FINDING_SEVERITIES,
  MESSAGE_TYPES,
  REVIEW_DECISIONS,
  TASK_PRIORITIES,
  TEST_EXECUTION_STATUSES,
  TEST_OVERALL_STATUSES,
  type AgentId,
  type AgentMessage,
  type AgentMode,
  type AutonomyLevel,
  type CreateRunRequest,
  type LeadPlan,
  type LeadPlanTask,
  type MessageType,
  type ResearchCompatibilityEntry,
  type ResearchReference,
  type ResearchResult,
  type ReviewFinding,
  type ReviewResult,
  type RunBudgetConfig,
  type TaskPriority,
  type TestCaseResult,
  type TestResult,
} from './types.ts';

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

export const MAX_MESSAGE_PAYLOAD_BYTES = 32 * 1024;
export const MAX_EVIDENCE_SUMMARY_BYTES = 8 * 1024;
export const MAX_USER_INPUT_CHARS = 32_000;
export const DEFAULT_SIGNING_PROFILE_ID = 'debug';
const SIGNING_PROFILE_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidSigningProfileId(value: unknown): value is string {
  return typeof value === 'string' && SIGNING_PROFILE_ID_REGEX.test(value.trim());
}

const utf8Encoder = new TextEncoder();

export function estimateUtf8Bytes(value: unknown): number {
  try {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    return utf8Encoder.encode(serialized).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown, maxLen = 4096): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isIsoTimestamp(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.trim().length === 0) return false;
  return Number.isFinite(Date.parse(raw));
}

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && (CORE_AGENT_IDS as readonly string[]).includes(value);
}

export function isAutonomyLevel(value: unknown): value is AutonomyLevel {
  return value === 0 || value === 1 || value === 2 || value === 3 || value === 4;
}

export function isAgentMode(value: unknown): value is AgentMode {
  return value === 'auto' || value === 'single' || value === 'multi';
}

export function isTaskPriority(value: unknown): value is TaskPriority {
  return typeof value === 'string' && (TASK_PRIORITIES as readonly string[]).includes(value);
}

export function isMessageType(value: unknown): value is MessageType {
  return typeof value === 'string' && (MESSAGE_TYPES as readonly string[]).includes(value);
}

export function validateLeadPlan(
  raw: unknown,
  opts?: { maxTasks?: number; expectedRunId?: string },
): ValidationResult<LeadPlan> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['Plan must be a JSON object.'] };
  }
  const runId = raw.runId;
  if (!isNonEmptyString(runId, 128)) {
    errors.push('runId must be a non-empty string.');
  } else if (opts?.expectedRunId && runId !== opts.expectedRunId) {
    errors.push(`runId mismatch: expected ${opts.expectedRunId}.`);
  }

  if (!isNonEmptyString(raw.goal, 2000)) {
    errors.push('goal must be a non-empty string (<= 2000 chars).');
  }

  const projectId = raw.projectId ?? null;
  if (projectId !== null && !isNonEmptyString(projectId, 200)) {
    errors.push('projectId must be null or a non-empty string.');
  }

  if (!Array.isArray(raw.tasks) || raw.tasks.length === 0) {
    errors.push('tasks must be a non-empty array.');
    return { ok: false, errors };
  }

  const maxTasks = opts?.maxTasks ?? 20;
  if (raw.tasks.length > maxTasks) {
    errors.push(`tasks count (${raw.tasks.length}) exceeds limit (${maxTasks}).`);
  }

  const seenIds = new Set<string>();
  const tasks: LeadPlanTask[] = [];

  for (let i = 0; i < raw.tasks.length; i++) {
    const t = raw.tasks[i];
    const prefix = `tasks[${i}]`;
    if (!isPlainObject(t)) {
      errors.push(`${prefix} must be an object.`);
      continue;
    }
    if (!isNonEmptyString(t.taskId, 128)) {
      errors.push(`${prefix}.taskId must be a non-empty string.`);
      continue;
    }
    if (seenIds.has(t.taskId)) {
      errors.push(`${prefix}.taskId "${t.taskId}" is duplicated.`);
    }
    seenIds.add(t.taskId);

    if (!isAgentId(t.agent)) {
      errors.push(`${prefix}.agent must be one of: ${CORE_AGENT_IDS.join(', ')}.`);
    }
    if (!isNonEmptyString(t.objective, 2000)) {
      errors.push(`${prefix}.objective must be a non-empty string.`);
    }
    const title = isNonEmptyString(t.title, 200)
      ? t.title.trim()
      : typeof t.objective === 'string'
        ? t.objective.trim().slice(0, 80)
        : '';
    if (!title) {
      errors.push(`${prefix}.title must be non-empty.`);
    }

    const priority = t.priority ?? 'normal';
    if (!isTaskPriority(priority)) {
      errors.push(`${prefix}.priority must be one of: ${TASK_PRIORITIES.join(', ')}.`);
    }

    if (!Array.isArray(t.dependsOn) || t.dependsOn.some((d) => typeof d !== 'string' || !d.trim())) {
      errors.push(`${prefix}.dependsOn must be an array of non-empty taskId strings.`);
    }
    if (typeof t.readOnly !== 'boolean') {
      errors.push(`${prefix}.readOnly must be a boolean.`);
    }
    if (t.requiresApproval !== undefined && typeof t.requiresApproval !== 'boolean') {
      errors.push(`${prefix}.requiresApproval must be a boolean when provided.`);
    }

    if (
      isAgentId(t.agent) &&
      isNonEmptyString(t.objective, 2000) &&
      isTaskPriority(priority) &&
      Array.isArray(t.dependsOn) &&
      typeof t.readOnly === 'boolean'
    ) {
      const cleanStringArray = (val: unknown): string[] | undefined =>
        Array.isArray(val)
          ? val
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              .map((x) => x.trim().slice(0, 300))
              .slice(0, 30)
          : undefined;
      const riskLevel =
        t.riskLevel === 'low' || t.riskLevel === 'medium' || t.riskLevel === 'high'
          ? t.riskLevel
          : undefined;

      tasks.push({
        taskId: t.taskId.trim(),
        agent: t.agent,
        title,
        objective: t.objective.trim(),
        dependsOn: Array.from(new Set(t.dependsOn.map((d) => String(d).trim()))),
        priority,
        readOnly: t.readOnly,
        requiresApproval: typeof t.requiresApproval === 'boolean' ? t.requiresApproval : undefined,
        ...(cleanStringArray(t.inputs) ? { inputs: cleanStringArray(t.inputs) } : {}),
        ...(cleanStringArray(t.expectedOutputs)
          ? { expectedOutputs: cleanStringArray(t.expectedOutputs) }
          : {}),
        ...(cleanStringArray(t.requiredTools)
          ? { requiredTools: cleanStringArray(t.requiredTools) }
          : {}),
        ...(riskLevel ? { riskLevel } : {}),
        ...(cleanStringArray(t.acceptanceCriteria)
          ? { acceptanceCriteria: cleanStringArray(t.acceptanceCriteria) }
          : {}),
      });
    }
  }

  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (dep === task.taskId) {
        errors.push(`Task "${task.taskId}" cannot depend on itself.`);
      } else if (!seenIds.has(dep)) {
        errors.push(`Task "${task.taskId}" depends on unknown task "${dep}".`);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  const version =
    typeof raw.version === 'number' && Number.isInteger(raw.version) && raw.version >= 1
      ? raw.version
      : undefined;
  const parentVersion =
    raw.parentVersion === null
      ? null
      : typeof raw.parentVersion === 'number' &&
          Number.isInteger(raw.parentVersion) &&
          raw.parentVersion >= 1
        ? raw.parentVersion
        : undefined;
  const revisionReason =
    raw.revisionReason === null
      ? null
      : typeof raw.revisionReason === 'string' && raw.revisionReason.trim().length > 0
        ? raw.revisionReason.trim().slice(0, 500)
        : undefined;

  return {
    ok: true,
    value: {
      runId: String(runId).trim(),
      goal: String(raw.goal).trim(),
      projectId: projectId === null ? null : String(projectId).trim(),
      ...(version !== undefined ? { version } : {}),
      ...(parentVersion !== undefined ? { parentVersion } : {}),
      ...(revisionReason !== undefined ? { revisionReason } : {}),
      tasks,
    },
  };
}

export function validateReviewResult(raw: unknown): ValidationResult<ReviewResult> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['ReviewResult must be a JSON object.'] };
  }
  if (typeof raw.decision !== 'string' || !(REVIEW_DECISIONS as readonly string[]).includes(raw.decision)) {
    errors.push(`decision must be one of: ${REVIEW_DECISIONS.join(', ')}.`);
  }
  if (!isNonEmptyString(raw.summary, 4000)) {
    errors.push('summary must be a non-empty string.');
  }

  const findings: ReviewFinding[] = [];
  if (!Array.isArray(raw.findings)) {
    errors.push('findings must be an array.');
  } else {
    raw.findings.forEach((f, idx) => {
      if (!isPlainObject(f)) {
        errors.push(`findings[${idx}] must be an object.`);
        return;
      }
      if (typeof f.severity !== 'string' || !(FINDING_SEVERITIES as readonly string[]).includes(f.severity)) {
        errors.push(`findings[${idx}].severity is invalid.`);
      }
      if (!isNonEmptyString(f.path, 512)) {
        errors.push(`findings[${idx}].path must be a non-empty string.`);
      }
      if (!isNonEmptyString(f.evidence, 2000)) {
        errors.push(`findings[${idx}].evidence must be a non-empty string.`);
      }
      if (!isNonEmptyString(f.requiredAction, 1000)) {
        errors.push(`findings[${idx}].requiredAction must be a non-empty string.`);
      }
      if (errors.length === 0) {
        findings.push({
          severity: f.severity as ReviewFinding['severity'],
          path: String(f.path).trim(),
          evidence: String(f.evidence).trim(),
          requiredAction: String(f.requiredAction).trim(),
        });
      }
    });
  }

  const checksPerformed = Array.isArray(raw.checksPerformed)
    ? raw.checksPerformed.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
    : null;
  if (!checksPerformed) errors.push('checksPerformed must be an array of strings.');

  const checksNotPerformed = Array.isArray(raw.checksNotPerformed)
    ? raw.checksNotPerformed.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
    : null;
  if (!checksNotPerformed) errors.push('checksNotPerformed must be an array of strings.');

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      decision: raw.decision as ReviewResult['decision'],
      summary: String(raw.summary).trim(),
      findings,
      checksPerformed: checksPerformed!,
      checksNotPerformed: checksNotPerformed!,
    },
  };
}

export function validateResearchResult(raw: unknown): ValidationResult<ResearchResult> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['ResearchResult must be a JSON object.'] };
  }
  if (!isNonEmptyString(raw.question, 2000)) errors.push('question must be a non-empty string.');
  if (!isNonEmptyString(raw.summary, 4000)) errors.push('summary must be a non-empty string.');
  if (!isNonEmptyString(raw.recommendation, 2000)) errors.push('recommendation must be a non-empty string.');

  const references: ResearchReference[] = [];
  if (!Array.isArray(raw.references)) {
    errors.push('references must be an array.');
  } else {
    raw.references.forEach((r, idx) => {
      if (!isPlainObject(r)) {
        errors.push(`references[${idx}] must be an object.`);
        return;
      }
      if (!isNonEmptyString(r.title, 300)) errors.push(`references[${idx}].title is required.`);
      if (!isSafeHttpUrl(r.url)) errors.push(`references[${idx}].url must be a valid http/https URL.`);
      if (r.sourceType !== 'official' && r.sourceType !== 'community' && r.sourceType !== 'inference') {
        errors.push(`references[${idx}].sourceType must be official, community, or inference.`);
      }
      if (!isIsoTimestamp(r.accessedAt)) errors.push(`references[${idx}].accessedAt must be an ISO-8601 timestamp.`);
      if (errors.length === 0) {
        references.push({
          title: String(r.title).trim(),
          url: String(r.url).trim(),
          sourceType: r.sourceType as ResearchReference['sourceType'],
          accessedAt: String(r.accessedAt).trim(),
        });
      }
    });
  }

  const compatibility: ResearchCompatibilityEntry[] = [];
  if (!Array.isArray(raw.compatibility)) {
    errors.push('compatibility must be an array.');
  } else {
    raw.compatibility.forEach((c, idx) => {
      if (!isPlainObject(c)) {
        errors.push(`compatibility[${idx}] must be an object.`);
        return;
      }
      if (!isNonEmptyString(c.versionRange, 120)) errors.push(`compatibility[${idx}].versionRange is required.`);
      if (c.result !== 'supported' && c.result !== 'limited' && c.result !== 'unknown') {
        errors.push(`compatibility[${idx}].result must be supported, limited, or unknown.`);
      }
      if (!isNonEmptyString(c.notes, 1000)) errors.push(`compatibility[${idx}].notes is required.`);
      if (errors.length === 0) {
        compatibility.push({
          versionRange: String(c.versionRange).trim(),
          result: c.result as ResearchCompatibilityEntry['result'],
          notes: String(c.notes).trim(),
        });
      }
    });
  }

  const uncertainties = Array.isArray(raw.uncertainties)
    ? raw.uncertainties.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
    : null;
  if (!uncertainties) errors.push('uncertainties must be an array of strings.');

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      question: String(raw.question).trim(),
      summary: String(raw.summary).trim(),
      recommendation: String(raw.recommendation).trim(),
      references,
      compatibility,
      uncertainties: uncertainties!,
    },
  };
}

export function validateTestResult(raw: unknown): ValidationResult<TestResult> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['TestResult must be a JSON object.'] };
  }
  if (typeof raw.status !== 'string' || !(TEST_OVERALL_STATUSES as readonly string[]).includes(raw.status)) {
    errors.push(`status must be one of: ${TEST_OVERALL_STATUSES.join(', ')}.`);
  }

  const tests: TestCaseResult[] = [];
  if (!Array.isArray(raw.tests)) {
    errors.push('tests must be an array.');
  } else {
    raw.tests.forEach((t, idx) => {
      if (!isPlainObject(t)) {
        errors.push(`tests[${idx}] must be an object.`);
        return;
      }
      if (!isNonEmptyString(t.name, 240)) errors.push(`tests[${idx}].name is required.`);
      if (typeof t.status !== 'string' || !(TEST_EXECUTION_STATUSES as readonly string[]).includes(t.status)) {
        errors.push(`tests[${idx}].status is invalid.`);
      }
      // Enforce truthfulness: a test cannot be labeled PASSED without concrete evidence
      if (t.status === 'PASSED' && !isNonEmptyString(t.evidence, 4000)) {
        errors.push(`tests[${idx}] cannot be marked PASSED without concrete evidence.`);
      }
      if (errors.length === 0) {
        tests.push({
          name: String(t.name).trim(),
          status: t.status as TestCaseResult['status'],
          evidence: typeof t.evidence === 'string' && t.evidence.trim() ? t.evidence.trim() : undefined,
          reason: typeof t.reason === 'string' && t.reason.trim() ? t.reason.trim() : undefined,
        });
      }
    });
  }

  const regressions = Array.isArray(raw.regressions)
    ? raw.regressions.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    : null;
  if (!regressions) errors.push('regressions must be an array of strings.');

  const remainingRisks = Array.isArray(raw.remainingRisks)
    ? raw.remainingRisks.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    : null;
  if (!remainingRisks) errors.push('remainingRisks must be an array of strings.');

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      status: raw.status as TestResult['status'],
      tests,
      regressions: regressions!,
      remainingRisks: remainingRisks!,
    },
  };
}

export function validateAgentMessage(
  raw: unknown,
  opts?: { expectedRunId?: string; maxPayloadBytes?: number },
): ValidationResult<AgentMessage> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['AgentMessage must be a JSON object.'] };
  }
  if (!isNonEmptyString(raw.messageId, 128)) errors.push('messageId is required.');
  if (!isNonEmptyString(raw.runId, 128)) {
    errors.push('runId is required.');
  } else if (opts?.expectedRunId && raw.runId !== opts.expectedRunId) {
    errors.push(`Cross-run message rejected: expected ${opts.expectedRunId}.`);
  }
  if (raw.taskId !== null && raw.taskId !== undefined && !isNonEmptyString(raw.taskId, 128)) {
    errors.push('taskId must be null or a non-empty string.');
  }
  if (!isAgentId(raw.fromAgent)) errors.push('fromAgent must be a registered core agent.');
  if (!isAgentId(raw.toAgent)) errors.push('toAgent must be a registered core agent.');
  if (!isMessageType(raw.messageType)) errors.push('messageType is not supported.');
  if (!isIsoTimestamp(raw.createdAt)) errors.push('createdAt must be an ISO-8601 timestamp.');
  if (!isPlainObject(raw.payload)) {
    errors.push('payload must be a JSON object.');
  } else {
    const limit = opts?.maxPayloadBytes ?? MAX_MESSAGE_PAYLOAD_BYTES;
    const size = estimateUtf8Bytes(raw.payload);
    if (size > limit) {
      errors.push(`payload size (${size} bytes) exceeds limit (${limit} bytes).`);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      messageId: String(raw.messageId).trim(),
      runId: String(raw.runId).trim(),
      taskId: raw.taskId ? String(raw.taskId).trim() : null,
      fromAgent: raw.fromAgent as AgentId,
      toAgent: raw.toAgent as AgentId,
      messageType: raw.messageType as MessageType,
      createdAt: String(raw.createdAt).trim(),
      correlationId:
        typeof raw.correlationId === 'string' && raw.correlationId.trim()
          ? raw.correlationId.trim()
          : undefined,
      payload: raw.payload as Record<string, unknown>,
    },
  };
}

export function validateCreateRunRequest(raw: unknown): ValidationResult<CreateRunRequest> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['Request body must be a JSON object.'] };
  }
  if (!isNonEmptyString(raw.input, MAX_USER_INPUT_CHARS)) {
    errors.push(`input must be a non-empty string (<= ${MAX_USER_INPUT_CHARS} chars).`);
  }
  const projectId = raw.projectId ?? null;
  if (projectId !== null && !isNonEmptyString(projectId, 200)) {
    errors.push('projectId must be null or a non-empty string.');
  }
  const autonomyLevel = raw.autonomyLevel ?? 1;
  if (!isAutonomyLevel(autonomyLevel)) {
    errors.push('autonomyLevel must be 0, 1, 2, 3, or 4.');
  }
  const agentMode = raw.agentMode ?? 'auto';
  if (!isAgentMode(agentMode)) {
    errors.push('agentMode must be auto, single, or multi.');
  }

  let preferences: CreateRunRequest['preferences'] | undefined;
  if (raw.preferences !== undefined) {
    if (!isPlainObject(raw.preferences)) {
      errors.push('preferences must be an object.');
    } else {
      preferences = {};
      if (typeof raw.preferences.includeResearch === 'boolean') {
        preferences.includeResearch = raw.preferences.includeResearch;
      }
      if (typeof raw.preferences.includeIndependentReview === 'boolean') {
        preferences.includeIndependentReview = raw.preferences.includeIndependentReview;
      }
      if (typeof raw.preferences.runAvailableTests === 'boolean') {
        preferences.runAvailableTests = raw.preferences.runAvailableTests;
      }
      if (raw.preferences.signingProfileId !== undefined) {
        if (!isValidSigningProfileId(raw.preferences.signingProfileId)) {
          errors.push(
            'preferences.signingProfileId must be 1-64 characters using letters, numbers, dot, underscore, or hyphen.',
          );
        } else {
          preferences.signingProfileId = raw.preferences.signingProfileId.trim();
        }
      }
    }
  }

  let budgetOverrides: Partial<RunBudgetConfig> | undefined;
  if (raw.budgetOverrides !== undefined) {
    const validated = validateRunBudgetOverrides(raw.budgetOverrides);
    if (!validated.ok) errors.push(...validated.errors);
    else budgetOverrides = validated.value;
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      input: String(raw.input).trim(),
      projectId: projectId === null ? null : String(projectId).trim(),
      autonomyLevel: autonomyLevel as AutonomyLevel,
      agentMode: agentMode as AgentMode,
      preferences,
      budgetOverrides,
    },
  };
}

export function validateRunBudgetOverrides(
  raw: unknown,
): ValidationResult<Partial<RunBudgetConfig>> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['budgetOverrides must be an object.'] };
  }
  const out: Partial<RunBudgetConfig> = {};

  const checkInt = (key: keyof RunBudgetConfig, min: number, max: number) => {
    const v = raw[key];
    if (v === undefined) return;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      errors.push(`${String(key)} must be an integer between ${min} and ${max}.`);
    } else {
      (out as Record<string, unknown>)[key] = v;
    }
  };

  checkInt('maxConcurrentAgents', 1, 5);
  checkInt('maxTasksPerRun', 1, 100);
  checkInt('maxTaskAttempts', 1, 5);
  checkInt('maxAgentTurnsPerTask', 1, 50);
  checkInt('maxToolCallsPerTask', 1, 200);
  checkInt('maxToolCallsPerRun', 1, 1000);
  checkInt('maxMessagesPerRun', 1, 500);
  checkInt('maxRevisionCycles', 0, 10);
  checkInt('maxReviewCycles', 0, 10);
  checkInt('perCallTimeoutMs', 5_000, 300_000);
  checkInt('heartbeatLeaseMs', 15_000, 600_000);
  checkInt('maxMessagePayloadBytes', 1024, 128 * 1024);
  checkInt('maxEvidenceSummaryBytes', 512, 32 * 1024);

  if (raw.maxRunDurationMs !== undefined) {
    if (raw.maxRunDurationMs === null) {
      out.maxRunDurationMs = null;
    } else if (
      typeof raw.maxRunDurationMs === 'number' &&
      Number.isInteger(raw.maxRunDurationMs) &&
      raw.maxRunDurationMs >= 60_000
    ) {
      out.maxRunDurationMs = raw.maxRunDurationMs;
    } else {
      errors.push('maxRunDurationMs must be null (unlimited) or an integer >= 60000 ms.');
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: out };
}

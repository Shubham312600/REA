import type { LiveEventStream } from './liveEventStream.ts';
import {
  evaluateReleaseReadiness,
  type ReleaseReadinessCheck,
} from './releaseReadinessEvaluator.ts';
import { redactForPersistence } from './store/redact.ts';
import type { MultiAgentStore, PersistedWorkforceMissionRecord } from './store/types.ts';
import {
  MISSION_STAGE_TRANSITIONS,
  type MissionBudget,
  type MissionCompletionReport,
  type MissionRecord,
  type MissionStage,
  type MissionStatus,
} from './missionTypes.ts';

const MAX_MISSIONS_PER_OWNER = 100;

function cloneMission(m: MissionRecord): MissionRecord {
  return {
    ...m,
    successCriteria: [...m.successCriteria],
    nonGoals: [...m.nonGoals],
    stopConditions: [...m.stopConditions],
    completedMilestones: [...m.completedMilestones],
    budget: { ...m.budget },
    gateStatus: {
      ...m.gateStatus,
      verificationEvidenceIds: [...m.gateStatus.verificationEvidenceIds],
    },
    stageHistory: m.stageHistory.map((e) => ({ ...e })),
    completionReport: m.completionReport
      ? {
          ...m.completionReport,
          successCriteria: [...m.completionReport.successCriteria],
          completedMilestones: [...m.completionReport.completedMilestones],
          incompleteMilestones: [...m.completionReport.incompleteMilestones],
          verificationEvidenceIds: [...m.completionReport.verificationEvidenceIds],
          limitations: [...m.completionReport.limitations],
          unresolvedRisks: [...m.completionReport.unresolvedRisks],
        }
      : null,
  };
}

/**
 * Project Mission Mode Controller managing the 10-stage lifecycle (Spec 28.11).
 * Enforces mandatory approval and verification evidence gates, safe checkpoint
 * pausing, replanning that preserves verified work, and honest release reporting.
 */
export class MissionController {
  private seq = 0;
  private readonly missions = new Map<string, MissionRecord>();
  private readonly pendingWrites = new Set<Promise<unknown>>();

  constructor(
    private readonly liveStream?: LiveEventStream,
    private readonly store?: MultiAgentStore,
  ) {}

  private trackWrite(promise: Promise<unknown>): void {
    this.pendingWrites.add(promise);
    void promise.finally(() => {
      this.pendingWrites.delete(promise);
    });
  }

  private persistMission(mission: MissionRecord): void {
    if (!this.store) return;
    const payload: PersistedWorkforceMissionRecord = {
      missionId: mission.missionId,
      ownerId: mission.ownerId,
      projectId: mission.projectId,
      runId: mission.runId,
      goal: mission.goal,
      stage: mission.stage,
      status: mission.status,
      autonomyLevel: mission.autonomyLevel,
      stageHistory: mission.stageHistory.map((h) => ({ ...h })),
      gateStatus: {
        ...mission.gateStatus,
        verificationEvidenceIds: [...mission.gateStatus.verificationEvidenceIds],
      },
      budget: { ...mission.budget },
      successCriteria: [...mission.successCriteria],
      nonGoals: [...mission.nonGoals],
      targetRevision: mission.targetRevision,
      stopConditions: [...mission.stopConditions],
      planVersion: mission.planVersion,
      completedMilestones: [...mission.completedMilestones],
      lastCheckpointId: mission.lastCheckpointId,
      completionReport: mission.completionReport
        ? ({
            ...mission.completionReport,
            successCriteria: [...mission.completionReport.successCriteria],
            completedMilestones: [...mission.completionReport.completedMilestones],
            incompleteMilestones: [...mission.completionReport.incompleteMilestones],
            verificationEvidenceIds: [...mission.completionReport.verificationEvidenceIds],
            limitations: [...mission.completionReport.limitations],
            unresolvedRisks: [...mission.completionReport.unresolvedRisks],
          } as unknown as Record<string, unknown>)
        : null,
      pausedReason: mission.pausedReason,
      createdAt: mission.createdAt,
      updatedAt: mission.updatedAt,
      completedAt: mission.completedAt,
    };
    this.trackWrite(this.store.upsertWorkforceMission(payload));
  }

  async flushPendingWrites(): Promise<void> {
    while (this.pendingWrites.size > 0) {
      await Promise.allSettled(Array.from(this.pendingWrites));
    }
  }

  async hydrateFromStore(ownerId?: string): Promise<number> {
    if (!this.store) return 0;
    const rows = await this.store.listWorkforceMissions(ownerId ? { ownerId } : undefined);
    for (const row of rows) {
      const gate = row.gateStatus ?? {};
      const budget = row.budget ?? {};
      const record: MissionRecord = {
        missionId: row.missionId,
        ownerId: row.ownerId,
        projectId: row.projectId,
        runId: row.runId ?? null,
        goal: row.goal,
        successCriteria: [...row.successCriteria],
        nonGoals: [...row.nonGoals],
        targetRevision: row.targetRevision ?? null,
        stopConditions: [...row.stopConditions],
        stage: row.stage as MissionStage,
        status: row.status as MissionStatus,
        autonomyLevel: row.autonomyLevel,
        planVersion: row.planVersion,
        completedMilestones: [...row.completedMilestones],
        budget: {
          maxSteps: typeof budget.maxSteps === 'number' ? budget.maxSteps : 40,
          maxToolCalls: typeof budget.maxToolCalls === 'number' ? budget.maxToolCalls : 60,
          maxTokens: typeof budget.maxTokens === 'number' ? budget.maxTokens : 200_000,
          maxDurationMs:
            budget.maxDurationMs === null || typeof budget.maxDurationMs === 'number'
              ? (budget.maxDurationMs as number | null)
              : null,
        },
        gateStatus: {
          approvedByHuman: Boolean(gate.approvedByHuman),
          approvedBy: typeof gate.approvedBy === 'string' ? gate.approvedBy : null,
          approvedAt: typeof gate.approvedAt === 'string' ? gate.approvedAt : null,
          verificationPassed: Boolean(gate.verificationPassed),
          verificationEvidenceIds: Array.isArray(gate.verificationEvidenceIds)
            ? gate.verificationEvidenceIds.map((v) => String(v))
            : [],
          requiresReapproval: Boolean(gate.requiresReapproval),
        },
        stageHistory: row.stageHistory.map((h) => ({
          from: (h.from ?? null) as MissionStage | null,
          to: h.to as MissionStage,
          actorId: String(h.actorId ?? ''),
          reason: String(h.reason ?? ''),
          timestamp: String(h.timestamp ?? row.createdAt),
        })),
        pausedReason: row.pausedReason ?? null,
        lastCheckpointId: row.lastCheckpointId ?? null,
        completionReport: row.completionReport
          ? (row.completionReport as unknown as MissionCompletionReport)
          : null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        completedAt: row.completedAt ?? null,
      };
      this.missions.set(record.missionId, record);
    }
    return rows.length;
  }

  private nextId(prefix = 'msn'): string {
    this.seq += 1;
    return `${prefix}_${Date.now()}_${this.seq}`;
  }

  private async emit(mission: MissionRecord, eventType: string, payload: Record<string, unknown>, nowIso: string) {
    if (!this.liveStream) return;
    await this.liveStream.publishAndBroadcast({
      ownerId: mission.ownerId,
      projectId: mission.projectId,
      runId: mission.runId,
      eventType,
      payload: {
        missionId: mission.missionId,
        stage: mission.stage,
        status: mission.status,
        planVersion: mission.planVersion,
        ...payload,
      },
      nowIso,
    });
  }

  async createMission(input: {
    ownerId: string;
    projectId: string;
    runId?: string | null;
    goal: string;
    successCriteria?: string[];
    nonGoals?: string[];
    targetRevision?: string | null;
    stopConditions?: string[];
    autonomyLevel?: number;
    budget?: Partial<MissionBudget>;
    nowIso?: string;
  }): Promise<{ ok: true; mission: MissionRecord } | { ok: false; code: string; reason: string }> {
    const ownerId = input.ownerId.trim();
    const projectId = input.projectId.trim();
    const goal = String(redactForPersistence(input.goal.trim())).slice(0, 1200);
    if (!ownerId || !projectId || !goal) {
      return { ok: false, code: 'INVALID_MISSION_INPUT', reason: 'ownerId, projectId, and goal are required.' };
    }

    let count = 0;
    for (const m of this.missions.values()) {
      if (m.ownerId === ownerId && m.status !== 'cancelled') count += 1;
    }
    if (count >= MAX_MISSIONS_PER_OWNER) {
      return {
        ok: false,
        code: 'MISSION_LIMIT_EXCEEDED',
        reason: `Maximum missions (${MAX_MISSIONS_PER_OWNER}) reached for owner.`,
      };
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    const record: MissionRecord = {
      missionId: this.nextId(),
      ownerId,
      projectId,
      runId: input.runId?.trim() || null,
      goal,
      successCriteria: (input.successCriteria ?? [])
        .map((c) => String(redactForPersistence(c.trim())).slice(0, 300))
        .filter(Boolean)
        .slice(0, 20),
      nonGoals: (input.nonGoals ?? [])
        .map((c) => String(redactForPersistence(c.trim())).slice(0, 300))
        .filter(Boolean)
        .slice(0, 20),
      targetRevision: input.targetRevision?.trim().slice(0, 80) || null,
      stopConditions: (input.stopConditions ?? [])
        .map((c) => String(redactForPersistence(c.trim())).slice(0, 300))
        .filter(Boolean)
        .slice(0, 20),
      stage: 'intake',
      status: 'active',
      autonomyLevel: Math.max(1, Math.min(4, Math.floor(input.autonomyLevel ?? 1))),
      planVersion: 1,
      completedMilestones: [],
      budget: {
        maxConcurrentWorkers: Math.max(1, Math.min(20, input.budget?.maxConcurrentWorkers ?? 4)),
        maxTasks: Math.max(1, Math.min(200, input.budget?.maxTasks ?? 30)),
        maxDurationMs: input.budget?.maxDurationMs ?? null,
      },
      gateStatus: {
        approvedByHuman: false,
        approvedBy: null,
        approvedAt: null,
        verificationPassed: false,
        verificationEvidenceIds: [],
        requiresReapproval: false,
      },
      stageHistory: [
        {
          from: null,
          to: 'intake',
          actorId: ownerId,
          reason: 'Mission created.',
          timestamp: nowIso,
        },
      ],
      pausedReason: null,
      lastCheckpointId: null,
      completionReport: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    };

    this.missions.set(record.missionId, record);
    this.persistMission(record);
    await this.emit(record, 'MISSION_CREATED', { goal: record.goal.slice(0, 200) }, nowIso);
    return { ok: true, mission: cloneMission(record) };
  }

  getMission(ownerId: string, missionId: string): MissionRecord | null {
    const m = this.missions.get(missionId);
    if (!m || m.ownerId !== ownerId) return null;
    return cloneMission(m);
  }

  listMissions(ownerId: string, projectId?: string): MissionRecord[] {
    const out: MissionRecord[] = [];
    for (const m of this.missions.values()) {
      if (m.ownerId !== ownerId) continue;
      if (projectId && m.projectId !== projectId) continue;
      out.push(cloneMission(m));
    }
    return out;
  }

  async approveMission(input: {
    ownerId: string;
    missionId: string;
    approverId: string;
    nowIso?: string;
  }): Promise<{ ok: true; mission: MissionRecord } | { ok: false; code: string; reason: string }> {
    const m = this.missions.get(input.missionId);
    if (!m) return { ok: false, code: 'NOT_FOUND', reason: `Mission "${input.missionId}" not found.` };
    if (m.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Mission belongs to another owner.' };
    }
    if (m.status === 'completed' || m.status === 'cancelled') {
      return { ok: false, code: 'MISSION_TERMINAL', reason: `Mission is already ${m.status}.` };
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    m.gateStatus.approvedByHuman = true;
    m.gateStatus.approvedBy = input.approverId.trim().slice(0, 100) || input.ownerId;
    m.gateStatus.approvedAt = nowIso;
    m.gateStatus.requiresReapproval = false;
    if (m.status === 'awaiting_approval') m.status = 'active';
    m.updatedAt = nowIso;
    this.persistMission(m);
    await this.emit(m, 'MISSION_APPROVED', { approvedBy: m.gateStatus.approvedBy }, nowIso);
    return { ok: true, mission: cloneMission(m) };
  }

  async advanceStage(input: {
    ownerId: string;
    missionId: string;
    targetStage: MissionStage;
    actorId: string;
    reason?: string;
    verificationEvidenceIds?: string[];
    nowIso?: string;
  }): Promise<{ ok: true; mission: MissionRecord } | { ok: false; code: string; reason: string }> {
    const m = this.missions.get(input.missionId);
    if (!m) return { ok: false, code: 'NOT_FOUND', reason: `Mission "${input.missionId}" not found.` };
    if (m.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Mission belongs to another owner.' };
    }
    if (m.status !== 'active' && m.status !== 'awaiting_approval') {
      return {
        ok: false,
        code: 'MISSION_NOT_ACTIVE',
        reason: `Mission is "${m.status}" and cannot advance stages.`,
      };
    }

    const allowed = MISSION_STAGE_TRANSITIONS[m.stage];
    if (!allowed.includes(input.targetStage)) {
      return {
        ok: false,
        code: 'INVALID_STAGE_TRANSITION',
        reason: `Cannot transition mission from "${m.stage}" to "${input.targetStage}". Allowed: ${allowed.join(', ') || 'none'}.`,
      };
    }

    // Gate 1: Leaving 'approval' or entering 'execution' requires explicit human approval
    if (
      (m.stage === 'approval' && input.targetStage === 'execution') ||
      (input.targetStage === 'execution' && m.gateStatus.requiresReapproval)
    ) {
      if (!m.gateStatus.approvedByHuman || m.gateStatus.requiresReapproval) {
        m.status = 'awaiting_approval';
        this.persistMission(m);
        return {
          ok: false,
          code: 'APPROVAL_REQUIRED',
          reason: 'Explicit human approval is required before executing this mission stage.',
        };
      }
    }

    // Gate 2: Entering 'delivery' requires recorded verification evidence
    if (input.targetStage === 'delivery') {
      const mergedEvidence = Array.from(
        new Set([...m.gateStatus.verificationEvidenceIds, ...(input.verificationEvidenceIds ?? [])]),
      ).filter(Boolean);
      if (mergedEvidence.length === 0) {
        return {
          ok: false,
          code: 'VERIFICATION_EVIDENCE_REQUIRED',
          reason: 'Entering delivery requires at least one verification evidence ID.',
        };
      }
      m.gateStatus.verificationEvidenceIds = mergedEvidence;
      m.gateStatus.verificationPassed = true;
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    const from = m.stage;
    m.stage = input.targetStage;
    m.status = input.targetStage === 'approval' ? 'awaiting_approval' : 'active';
    m.updatedAt = nowIso;
    m.stageHistory.push({
      from,
      to: input.targetStage,
      actorId: input.actorId.trim().slice(0, 100),
      reason: String(redactForPersistence(input.reason?.trim() || `Advanced to ${input.targetStage}.`)).slice(0, 300),
      timestamp: nowIso,
    });

    this.persistMission(m);
    await this.emit(m, 'MISSION_STAGE_ADVANCED', { from, to: input.targetStage }, nowIso);
    return { ok: true, mission: cloneMission(m) };
  }

  async pauseMission(input: {
    ownerId: string;
    missionId: string;
    reason?: string;
    checkpointId?: string | null;
    nowIso?: string;
  }): Promise<{ ok: true; mission: MissionRecord } | { ok: false; code: string; reason: string }> {
    const m = this.missions.get(input.missionId);
    if (!m) return { ok: false, code: 'NOT_FOUND', reason: `Mission "${input.missionId}" not found.` };
    if (m.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Mission belongs to another owner.' };
    }
    if (m.status === 'completed' || m.status === 'cancelled') {
      return { ok: false, code: 'MISSION_TERMINAL', reason: `Mission is already ${m.status}.` };
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    m.status = 'paused';
    m.pausedReason = String(redactForPersistence(input.reason?.trim() || 'Paused at safe checkpoint.')).slice(0, 300);
    if (input.checkpointId?.trim()) m.lastCheckpointId = input.checkpointId.trim();
    m.updatedAt = nowIso;
    this.persistMission(m);
    await this.emit(m, 'MISSION_PAUSED', { reason: m.pausedReason, checkpointId: m.lastCheckpointId }, nowIso);
    return { ok: true, mission: cloneMission(m) };
  }

  async resumeMission(input: {
    ownerId: string;
    missionId: string;
    nowIso?: string;
  }): Promise<{ ok: true; mission: MissionRecord } | { ok: false; code: string; reason: string }> {
    const m = this.missions.get(input.missionId);
    if (!m) return { ok: false, code: 'NOT_FOUND', reason: `Mission "${input.missionId}" not found.` };
    if (m.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Mission belongs to another owner.' };
    }
    if (m.status !== 'paused') {
      return { ok: false, code: 'MISSION_NOT_PAUSED', reason: `Mission is "${m.status}", not paused.` };
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    m.status = m.stage === 'approval' || m.gateStatus.requiresReapproval ? 'awaiting_approval' : 'active';
    m.pausedReason = null;
    m.updatedAt = nowIso;
    this.persistMission(m);
    await this.emit(m, 'MISSION_RESUMED', { checkpointId: m.lastCheckpointId }, nowIso);
    return { ok: true, mission: cloneMission(m) };
  }

  async replanMission(input: {
    ownerId: string;
    missionId: string;
    actorId: string;
    reason: string;
    preserveMilestones?: string[];
    scopeOrBudgetIncreased?: boolean;
    nowIso?: string;
  }): Promise<{ ok: true; mission: MissionRecord } | { ok: false; code: string; reason: string }> {
    const m = this.missions.get(input.missionId);
    if (!m) return { ok: false, code: 'NOT_FOUND', reason: `Mission "${input.missionId}" not found.` };
    if (m.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Mission belongs to another owner.' };
    }
    if (m.status === 'completed' || m.status === 'cancelled') {
      return { ok: false, code: 'MISSION_TERMINAL', reason: `Mission is already ${m.status}.` };
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    const from = m.stage;
    m.planVersion += 1;
    m.stage = 'replanning';
    m.completedMilestones = Array.from(
      new Set([...m.completedMilestones, ...(input.preserveMilestones ?? [])]),
    );
    if (input.scopeOrBudgetIncreased) {
      m.gateStatus.requiresReapproval = true;
      m.gateStatus.approvedByHuman = false;
      m.status = 'awaiting_approval';
    } else {
      m.status = 'active';
    }
    m.updatedAt = nowIso;
    m.stageHistory.push({
      from,
      to: 'replanning',
      actorId: input.actorId.trim().slice(0, 100),
      reason: `Plan v${m.planVersion}: ${String(redactForPersistence(input.reason.trim())).slice(0, 260)}`,
      timestamp: nowIso,
    });
    this.persistMission(m);
    await this.emit(
      m,
      'MISSION_REPLANNED',
      { planVersion: m.planVersion, requiresReapproval: m.gateStatus.requiresReapproval },
      nowIso,
    );
    return { ok: true, mission: cloneMission(m) };
  }

  async completeMission(input: {
    ownerId: string;
    missionId: string;
    completedMilestones?: string[];
    incompleteMilestones?: string[];
    limitations?: string[];
    unresolvedRisks?: string[];
    releaseChecks?: ReleaseReadinessCheck[];
    nowIso?: string;
  }): Promise<
    | { ok: true; mission: MissionRecord; report: MissionCompletionReport }
    | { ok: false; code: string; reason: string }
  > {
    const m = this.missions.get(input.missionId);
    if (!m) return { ok: false, code: 'NOT_FOUND', reason: `Mission "${input.missionId}" not found.` };
    if (m.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Mission belongs to another owner.' };
    }
    if (m.stage !== 'delivery') {
      return {
        ok: false,
        code: 'NOT_IN_DELIVERY_STAGE',
        reason: `Mission must reach "delivery" with verified evidence before completing (currently "${m.stage}").`,
      };
    }

    const nowIso = input.nowIso ?? new Date().toISOString();
    const readiness = evaluateReleaseReadiness({
      checks: input.releaseChecks ?? [],
      unresolvedBlockers: input.unresolvedRisks,
      nowIso,
    });

    const report: MissionCompletionReport = {
      missionId: m.missionId,
      objective: m.goal,
      successCriteria: [...m.successCriteria],
      completedMilestones: Array.from(
        new Set([...m.completedMilestones, ...(input.completedMilestones ?? [])]),
      ),
      incompleteMilestones: [...(input.incompleteMilestones ?? [])],
      targetRevision: m.targetRevision,
      verificationEvidenceIds: [...m.gateStatus.verificationEvidenceIds],
      limitations: [...(input.limitations ?? [])],
      unresolvedRisks: [...(input.unresolvedRisks ?? [])],
      rollbackCheckpointId: m.lastCheckpointId,
      releaseDecision: readiness.decision,
      generatedAt: nowIso,
    };

    m.completedMilestones = [...report.completedMilestones];
    m.completionReport = report;
    m.status = 'completed';
    m.completedAt = nowIso;
    m.updatedAt = nowIso;

    this.persistMission(m);
    await this.emit(m, 'MISSION_COMPLETED', { releaseDecision: report.releaseDecision }, nowIso);
    return { ok: true, mission: cloneMission(m), report };
  }

  async cancelMission(input: {
    ownerId: string;
    missionId: string;
    reason?: string;
    nowIso?: string;
  }): Promise<{ ok: true; mission: MissionRecord } | { ok: false; code: string; reason: string }> {
    const m = this.missions.get(input.missionId);
    if (!m) return { ok: false, code: 'NOT_FOUND', reason: `Mission "${input.missionId}" not found.` };
    if (m.ownerId !== input.ownerId) {
      return { ok: false, code: 'OWNER_MISMATCH', reason: 'Mission belongs to another owner.' };
    }
    const nowIso = input.nowIso ?? new Date().toISOString();
    m.status = 'cancelled';
    m.pausedReason = String(redactForPersistence(input.reason?.trim() || 'Cancelled by user.')).slice(0, 300);
    m.completedAt = nowIso;
    m.updatedAt = nowIso;
    this.persistMission(m);
    await this.emit(m, 'MISSION_CANCELLED', { reason: m.pausedReason }, nowIso);
    return { ok: true, mission: cloneMission(m) };
  }
}

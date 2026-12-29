import type { ReleaseReadinessDecision } from './releaseReadinessEvaluator.ts';

export const MISSION_STAGES = [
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
] as const;

export type MissionStage = (typeof MISSION_STAGES)[number];

export type MissionStatus =
  | 'active'
  | 'paused'
  | 'awaiting_approval'
  | 'completed'
  | 'cancelled';

/**
 * Deterministic 10-stage transition graph enforcing Spec Section 28.11.3.
 * Approval cannot be skipped; replanning preserves verified work and may
 * route back to approval when scope/budget/risk increases.
 */
export const MISSION_STAGE_TRANSITIONS: Readonly<Record<MissionStage, readonly MissionStage[]>> = {
  intake: ['discovery'],
  discovery: ['audit'],
  audit: ['planning'],
  planning: ['approval'],
  approval: ['execution', 'planning'],
  execution: ['coordination', 'verification', 'replanning'],
  coordination: ['execution', 'verification', 'replanning'],
  verification: ['delivery', 'replanning', 'execution'],
  replanning: ['approval', 'execution', 'planning'],
  delivery: [],
};

export interface MissionBudget {
  maxConcurrentWorkers: number;
  maxTasks: number;
  maxDurationMs: number | null;
}

export interface MissionStageEntry {
  from: MissionStage | null;
  to: MissionStage;
  actorId: string;
  reason: string;
  timestamp: string;
}

export interface MissionGateStatus {
  approvedByHuman: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  verificationPassed: boolean;
  verificationEvidenceIds: string[];
  requiresReapproval: boolean;
}

export interface MissionCompletionReport {
  missionId: string;
  objective: string;
  successCriteria: string[];
  completedMilestones: string[];
  incompleteMilestones: string[];
  targetRevision: string | null;
  verificationEvidenceIds: string[];
  limitations: string[];
  unresolvedRisks: string[];
  rollbackCheckpointId: string | null;
  releaseDecision: ReleaseReadinessDecision;
  generatedAt: string;
}

export interface MissionRecord {
  missionId: string;
  ownerId: string;
  projectId: string;
  runId: string | null;
  goal: string;
  successCriteria: string[];
  nonGoals: string[];
  targetRevision: string | null;
  stopConditions: string[];
  stage: MissionStage;
  status: MissionStatus;
  autonomyLevel: number;
  planVersion: number;
  completedMilestones: string[];
  budget: MissionBudget;
  gateStatus: MissionGateStatus;
  stageHistory: MissionStageEntry[];
  pausedReason: string | null;
  lastCheckpointId: string | null;
  completionReport: MissionCompletionReport | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

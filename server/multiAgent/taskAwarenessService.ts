import type {
  SpecialistDepartmentId,
  SpecialistRoleId,
  WorkforceTaskNode,
} from '../../src/features/ai/multiAgent/index.ts';
import type { DynamicTaskAllocator } from './dynamicAllocator.ts';
import type { LiveEventStream } from './liveEventStream.ts';
import { redactForPersistence } from './store/redact.ts';
import type { MultiAgentStore } from './store/types.ts';

export type TaskOverlapClassification =
  | 'exact_duplicate'
  | 'overlapping_work'
  | 'related_independent'
  | 'false_positive';

export type TaskOverlapAction =
  | 'coalesce_or_attach'
  | 'single_owner_or_split'
  | 'coordinate_parallel'
  | 'allow_independent';

export type CoalescingDecisionType = 'coalesced' | 'attached' | 'split' | 'reassigned' | 'rejected' | 'kept_independent';

export type ChangeImpactCategory =
  | 'api_contract'
  | 'android_bridge_or_permission'
  | 'database_schema'
  | 'shared_interface'
  | 'reviewed_patch'
  | 'code_or_fixture'
  | 'repo_evidence'
  | 'other';

export type ChangeImpactRequiredAction = 'acknowledge' | 'rebase' | 'recheck' | 'retest' | 'none';

export interface TaskAwarenessMetadata {
  ownerId: string;
  taskId: string;
  acceptanceCriteria: string[];
  targetPaths: string[];
  targetSymbols: string[];
  targetContracts: string[];
  issueRef: string | null;
  failureFingerprint: string | null;
  baseRevision: string | null;
  updatedAt: string;
}

export interface TaskOverlapSignals {
  titleSimilarity: number;
  objectiveSimilarity: number;
  acceptanceSimilarity: number;
  sameParentTask: boolean;
  sameIssueRef: boolean;
  sameFailureFingerprint: boolean;
  sharedPaths: string[];
  sharedSymbols: string[];
  sharedContracts: string[];
}

export interface TaskOverlapCandidateInput {
  taskId?: string;
  parentTaskId?: string | null;
  title: string;
  objective: string;
  acceptanceCriteria?: string[];
  targetPaths?: string[];
  targetSymbols?: string[];
  targetContracts?: string[];
  issueRef?: string | null;
  failureFingerprint?: string | null;
}

export interface TaskOverlapMatch {
  existingTaskId: string;
  existingTaskTitle: string;
  existingTaskStatus: WorkforceTaskNode['status'];
  existingAssignedWorkerId: string | null;
  classification: TaskOverlapClassification;
  score: number;
  recommendedAction: TaskOverlapAction;
  silentMergeAllowed: boolean;
  signals: TaskOverlapSignals;
  reason: string;
}

export interface CoalescingDecisionRecord {
  decisionId: string;
  ownerId: string;
  runId: string | null;
  decision: CoalescingDecisionType;
  sourceTaskId: string | null;
  targetTaskId: string;
  affectedTaskIds: string[];
  classification: TaskOverlapClassification;
  reason: string;
  actorId: string;
  createdAt: string;
}

export interface DependencySubscriptionRecord {
  subscriptionId: string;
  ownerId: string;
  projectId: string;
  subscriberWorkerId: string;
  roleId: SpecialistRoleId | null;
  taskId: string | null;
  targetPath: string | null;
  targetSymbol: string | null;
  targetContract: string | null;
  createdAt: string;
}

export interface ChangeImpactAlertRecord {
  alertId: string;
  ownerId: string;
  projectId: string;
  runId: string | null;
  category: ChangeImpactCategory;
  changedPaths: string[];
  changedSymbols: string[];
  changedContracts: string[];
  oldRevision: string | null;
  newRevision: string | null;
  impactSummary: string;
  diffRef: string | null;
  requiredAction: ChangeImpactRequiredAction;
  notifiedWorkerIds: string[];
  notifiedTaskIds: string[];
  notifiedRoles: SpecialistRoleId[];
  acknowledgedBy: string[];
  createdAt: string;
}

export interface WorkerContextFreshness {
  ownerId: string;
  projectId: string;
  workerId: string;
  stale: boolean;
  staleReasons: Array<{
    alertId: string;
    changedTarget: string;
    oldRevision: string | null;
    newRevision: string | null;
    requiredAction: ChangeImpactRequiredAction;
    markedAt: string;
  }>;
  lastRefreshedAt: string | null;
  lastKnownRevision: string | null;
}

export interface BlockingQuestionRecord {
  questionId: string;
  ownerId: string;
  projectId: string | null;
  runId: string | null;
  taskId: string | null;
  fromWorkerId: string;
  toIdentity: string;
  department: SpecialistDepartmentId | null;
  question: string;
  blocking: boolean;
  timeoutMs: number;
  escalationLevel: 'recipient' | 'department_core' | 'lead';
  escalationTarget: string;
  status: 'open' | 'answered' | 'escalated';
  answerSummary: string | null;
  createdAt: string;
  escalatedAt: string | null;
  answeredAt: string | null;
}

export interface PreflightAwarenessSnapshot {
  queriedAt: string;
  ownerId: string;
  projectId: string;
  workerId: string | null;
  authoritativeSource: 'task_registry';
  currentRevision: string | null;
  relatedTasks: Array<{
    taskId: string;
    parentTaskId: string | null;
    status: WorkforceTaskNode['status'];
    roleId: SpecialistRoleId;
    assignedWorkerId: string | null;
    title: string;
    sharedPaths: string[];
    sharedSymbols: string[];
    sharedContracts: string[];
    acceptanceCriteria: string[];
    updatedAt: string;
  }>;
  activeClaims: Array<{ taskId: string; workerId: string; roleId: SpecialistRoleId }>;
  matchingSubscriptions: DependencySubscriptionRecord[];
  recentAlerts: ChangeImpactAlertRecord[];
  workerContextFreshness: WorkerContextFreshness | null;
  openBlockingQuestions: BlockingQuestionRecord[];
}

const MAX_SUBSCRIPTIONS_PER_OWNER = 500;
const MAX_ALERTS_PER_OWNER = 500;
const MAX_DECISIONS_PER_OWNER = 500;
const MAX_QUESTIONS_PER_OWNER = 200;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'where',
  'have', 'has', 'are', 'was', 'were', 'will', 'would', 'should', 'could', 'must',
  'add', 'update', 'fix', 'use', 'make', 'all', 'any', 'not', 'only',
]);

export function normalizeScopePath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');
  if (!cleaned) return '';
  const parts = cleaned.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  if (parts.some((segment) => segment === '..')) {
    return '';
  }
  return parts.join('/').toLowerCase();
}

export function normalizeSymbolOrContract(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 180);
}

function tokenizeNormalized(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok));
  return new Set(tokens);
}

export function computeTokenJaccard(a: string, b: string): number {
  const sa = tokenizeNormalized(a);
  const sb = tokenizeNormalized(b);
  if (sa.size === 0 && sb.size === 0) return 0;
  let intersection = 0;
  for (const tok of sa) {
    if (sb.has(tok)) intersection += 1;
  }
  const union = sa.size + sb.size - intersection;
  return union === 0 ? 0 : Math.round((intersection / union) * 1000) / 1000;
}

function computeArrayJaccard(a: readonly string[], b: readonly string[]): number {
  const normA = a.map((x) => x.trim()).filter(Boolean).join(' ');
  const normB = b.map((x) => x.trim()).filter(Boolean).join(' ');
  if (!normA || !normB) return 0;
  return computeTokenJaccard(normA, normB);
}

function intersectStrings(a: readonly string[], b: readonly string[]): string[] {
  if (a.length === 0 || b.length === 0) return [];
  const setB = new Set(b);
  return Array.from(new Set(a.filter((item) => setB.has(item))));
}

/**
 * Pure multi-signal duplicate / overlap classifier implementing Spec Section 10.4.
 * Never relies on a single similarity score and forbids silent merging when
 * acceptance criteria diverge.
 */
export function classifyTaskOverlap(
  candidate: TaskOverlapCandidateInput,
  existing: WorkforceTaskNode,
  existingMeta?: Partial<TaskAwarenessMetadata> | null,
): TaskOverlapMatch {
  const candPaths = (candidate.targetPaths ?? []).map(normalizeScopePath).filter(Boolean);
  const existPaths = (existingMeta?.targetPaths ?? []).map(normalizeScopePath).filter(Boolean);
  const candSymbols = (candidate.targetSymbols ?? []).map(normalizeSymbolOrContract).filter(Boolean);
  const existSymbols = (existingMeta?.targetSymbols ?? []).map(normalizeSymbolOrContract).filter(Boolean);
  const candContracts = (candidate.targetContracts ?? []).map(normalizeSymbolOrContract).filter(Boolean);
  const existContracts = (existingMeta?.targetContracts ?? []).map(normalizeSymbolOrContract).filter(Boolean);

  const sharedPaths = intersectStrings(candPaths, existPaths);
  const sharedSymbols = intersectStrings(candSymbols, existSymbols);
  const sharedContracts = intersectStrings(candContracts, existContracts);

  const titleSimilarity = computeTokenJaccard(candidate.title, existing.title);
  const objectiveSimilarity = computeTokenJaccard(candidate.objective, existing.objective);
  const candCriteria = candidate.acceptanceCriteria ?? [];
  const existCriteria = existingMeta?.acceptanceCriteria ?? [];
  const acceptanceSimilarity =
    candCriteria.length > 0 && existCriteria.length > 0
      ? computeArrayJaccard(candCriteria, existCriteria)
      : 0;

  const sameParentTask =
    Boolean(candidate.parentTaskId && existing.parentTaskId) &&
    candidate.parentTaskId === existing.parentTaskId;
  const candIssue = candidate.issueRef?.trim().toLowerCase() || '';
  const existIssue = existingMeta?.issueRef?.trim().toLowerCase() || '';
  const sameIssueRef = Boolean(candIssue && existIssue && candIssue === existIssue);
  const candFp = candidate.failureFingerprint?.trim().toLowerCase() || '';
  const existFp = existingMeta?.failureFingerprint?.trim().toLowerCase() || '';
  const sameFailureFingerprint = Boolean(candFp && existFp && candFp === existFp);

  const hasSharedScope =
    sharedPaths.length > 0 || sharedSymbols.length > 0 || sharedContracts.length > 0;
  const bothHaveCriteria = candCriteria.length > 0 && existCriteria.length > 0;
  const criteriaClearlyDiffer = bothHaveCriteria && acceptanceSimilarity < 0.55;
  const criteriaMateriallyIdentical = bothHaveCriteria && acceptanceSimilarity >= 0.72;

  let score = 0;
  score += titleSimilarity * 0.25;
  score += objectiveSimilarity * 0.2;
  score += acceptanceSimilarity * 0.2;
  if (sameParentTask) score += 0.1;
  if (sameIssueRef) score += 0.22;
  if (sameFailureFingerprint) score += 0.28;
  if (sharedPaths.length > 0) score += 0.18;
  if (sharedSymbols.length > 0) score += 0.16;
  if (sharedContracts.length > 0) score += 0.2;
  score = Math.min(1, Math.round(score * 1000) / 1000);

  const signals: TaskOverlapSignals = {
    titleSimilarity,
    objectiveSimilarity,
    acceptanceSimilarity,
    sameParentTask,
    sameIssueRef,
    sameFailureFingerprint,
    sharedPaths,
    sharedSymbols,
    sharedContracts,
  };

  let classification: TaskOverlapClassification = 'false_positive';
  let recommendedAction: TaskOverlapAction = 'allow_independent';
  let silentMergeAllowed = false;
  let reason = 'Superficial wording overlap only; scope and acceptance criteria are distinct.';

  const strongExactOutcome =
    (sameFailureFingerprint && (hasSharedScope || titleSimilarity >= 0.35 || sameIssueRef)) ||
    (sameIssueRef && titleSimilarity >= 0.5 && !criteriaClearlyDiffer) ||
    (titleSimilarity >= 0.75 && objectiveSimilarity >= 0.55 && !criteriaClearlyDiffer) ||
    (titleSimilarity >= 0.65 && criteriaMateriallyIdentical && (hasSharedScope || sameParentTask));

  if (strongExactOutcome && !criteriaClearlyDiffer) {
    classification = 'exact_duplicate';
    recommendedAction = 'coalesce_or_attach';
    silentMergeAllowed = false; // Always record an explicit coalescing decision
    reason = sameFailureFingerprint
      ? 'Matches the same failure fingerprint and scope; attach to the existing task instead of duplicating work.'
      : sameIssueRef
        ? 'Matches the same issue reference with aligned outcome; coalesce or attach as collaborator.'
        : 'Normalized title, objective, and acceptance criteria indicate the same intended outcome.';
  } else if (
    hasSharedScope &&
    (sharedContracts.length > 0 ||
      sharedPaths.length > 0 ||
      sharedSymbols.length > 0 ||
      criteriaClearlyDiffer)
  ) {
    classification = 'overlapping_work';
    recommendedAction = 'single_owner_or_split';
    silentMergeAllowed = false;
    reason = criteriaClearlyDiffer
      ? 'Shares files, symbols, or contracts but has different acceptance criteria; assign a single owner or split cleanly without silent merge.'
      : 'Shares files, symbols, or contracts with an existing task; assign a single owner or add an explicit integration dependency.';
  } else if (sameParentTask || sameIssueRef || titleSimilarity >= 0.45 || objectiveSimilarity >= 0.4) {
    classification = 'related_independent';
    recommendedAction = 'coordinate_parallel';
    silentMergeAllowed = false;
    reason = 'Related context or parent task with distinct scope; safe to run in parallel with coordination.';
  }

  return {
    existingTaskId: existing.taskId,
    existingTaskTitle: existing.title,
    existingTaskStatus: existing.status,
    existingAssignedWorkerId: existing.assignedWorkerId,
    classification,
    score,
    recommendedAction,
    silentMergeAllowed,
    signals,
    reason,
  };
}

/**
 * Maps a change-impact category to the impacted specialist roles per Spec Section 10.5.
 */
export function resolveCategoryAffectedRoles(category: ChangeImpactCategory): SpecialistRoleId[] {
  switch (category) {
    case 'api_contract':
      return ['frontend', 'backend'];
    case 'android_bridge_or_permission':
      return ['android', 'backend'];
    case 'database_schema':
      return ['database', 'backend'];
    case 'shared_interface':
      return ['integration'];
    case 'reviewed_patch':
      return ['code_architecture_review', 'security_regression_review'];
    case 'code_or_fixture':
      return ['unit_integration_testing', 'ui_android_build_testing'];
    case 'repo_evidence':
      return ['repository_explorer', 'architecture_research', 'documentation_research'];
    default:
      return [];
  }
}

/**
 * Shared Task Awareness, Duplicate Coalescing & Change-Impact Notification Service
 * implementing Spec Sections 10.3, 10.4, 10.5, and 10.6.
 * Reuses DynamicTaskAllocator as the authoritative task registry and LiveEventStream
 * for durable outbox-backed broadcasting.
 */
export class TaskAwarenessService {
  private seq = 0;
  private readonly metadataByTask = new Map<string, TaskAwarenessMetadata>(); // `${ownerId}::${taskId}`
  private readonly decisionsByOwner = new Map<string, CoalescingDecisionRecord[]>();
  private readonly subscriptionsByOwner = new Map<string, DependencySubscriptionRecord[]>();
  private readonly alertsByOwner = new Map<string, ChangeImpactAlertRecord[]>();
  private readonly freshnessByKey = new Map<string, WorkerContextFreshness>(); // `${ownerId}::${projectId}::${workerId}`
  private readonly projectRevisions = new Map<string, string>(); // `${ownerId}::${projectId}`
  private readonly questionsByOwner = new Map<string, BlockingQuestionRecord[]>();
  private readonly pendingWrites = new Set<Promise<unknown>>();

  constructor(
    private readonly allocator: DynamicTaskAllocator,
    private readonly liveStream?: LiveEventStream,
    private readonly store?: MultiAgentStore,
  ) {}

  private trackWrite(promise: Promise<unknown> | undefined): void {
    if (!promise) return;
    const wrapped = promise
      .catch((err) => {
        console.warn(
          'TaskAwarenessService persistence error:',
          err instanceof Error ? err.message : String(err),
        );
      })
      .finally(() => {
        this.pendingWrites.delete(wrapped);
      });
    this.pendingWrites.add(wrapped);
  }

  async flushPendingWrites(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.all(Array.from(this.pendingWrites));
  }

  async hydrateFromStore(ownerId?: string): Promise<number> {
    if (!this.store) return 0;
    const subs = await this.store.listDependencySubscriptions(ownerId ? { ownerId } : undefined);
    this.subscriptionsByOwner.clear();
    for (const s of subs) {
      const list = this.subscriptionsByOwner.get(s.ownerId) ?? [];
      list.push({ ...s });
      this.subscriptionsByOwner.set(s.ownerId, list);
    }
    return subs.length;
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${Date.now()}_${this.seq}`;
  }

  setTaskMetadata(
    input: Omit<TaskAwarenessMetadata, 'updatedAt'> & { updatedAt?: string },
  ): TaskAwarenessMetadata {
    const nowIso = input.updatedAt ?? new Date().toISOString();
    const record: TaskAwarenessMetadata = {
      ownerId: input.ownerId,
      taskId: input.taskId.trim(),
      acceptanceCriteria: input.acceptanceCriteria
        .map((c) => String(redactForPersistence(c.trim())).slice(0, 300))
        .filter(Boolean)
        .slice(0, 20),
      targetPaths: Array.from(new Set(input.targetPaths.map(normalizeScopePath).filter(Boolean))).slice(0, 50),
      targetSymbols: Array.from(
        new Set(input.targetSymbols.map(normalizeSymbolOrContract).filter(Boolean)),
      ).slice(0, 50),
      targetContracts: Array.from(
        new Set(input.targetContracts.map(normalizeSymbolOrContract).filter(Boolean)),
      ).slice(0, 30),
      issueRef: input.issueRef?.trim().slice(0, 120) || null,
      failureFingerprint: input.failureFingerprint?.trim().slice(0, 200) || null,
      baseRevision: input.baseRevision?.trim().slice(0, 80) || null,
      updatedAt: nowIso,
    };
    this.metadataByTask.set(`${record.ownerId}::${record.taskId}`, record);
    return {
      ...record,
      acceptanceCriteria: [...record.acceptanceCriteria],
      targetPaths: [...record.targetPaths],
      targetSymbols: [...record.targetSymbols],
      targetContracts: [...record.targetContracts],
    };
  }

  getTaskMetadata(ownerId: string, taskId: string): TaskAwarenessMetadata | null {
    const rec = this.metadataByTask.get(`${ownerId}::${taskId}`);
    if (!rec) return null;
    return {
      ...rec,
      acceptanceCriteria: [...rec.acceptanceCriteria],
      targetPaths: [...rec.targetPaths],
      targetSymbols: [...rec.targetSymbols],
      targetContracts: [...rec.targetContracts],
    };
  }

  getPreflightSnapshot(input: {
    ownerId: string;
    projectId: string;
    runId?: string;
    workerId?: string | null;
    targetPaths?: string[];
    targetSymbols?: string[];
    targetContracts?: string[];
    nowIso?: string;
  }): PreflightAwarenessSnapshot {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const normPaths = (input.targetPaths ?? []).map(normalizeScopePath).filter(Boolean);
    const normSymbols = (input.targetSymbols ?? []).map(normalizeSymbolOrContract).filter(Boolean);
    const normContracts = (input.targetContracts ?? []).map(normalizeSymbolOrContract).filter(Boolean);
    const hasFilter = normPaths.length > 0 || normSymbols.length > 0 || normContracts.length > 0;

    const allTasks = this.allocator.listTasks({
      ownerId: input.ownerId,
      runId: input.runId,
    });

    const relatedTasks: PreflightAwarenessSnapshot['relatedTasks'] = [];
    const activeClaims: PreflightAwarenessSnapshot['activeClaims'] = [];

    for (const task of allTasks) {
      if (task.assignedWorkerId && (task.status === 'ASSIGNED' || task.status === 'RUNNING')) {
        activeClaims.push({
          taskId: task.taskId,
          workerId: task.assignedWorkerId,
          roleId: task.roleId,
        });
      }

      const meta = this.metadataByTask.get(`${input.ownerId}::${task.taskId}`);
      const sharedPaths = hasFilter ? intersectStrings(normPaths, meta?.targetPaths ?? []) : meta?.targetPaths ?? [];
      const sharedSymbols = hasFilter
        ? intersectStrings(normSymbols, meta?.targetSymbols ?? [])
        : meta?.targetSymbols ?? [];
      const sharedContracts = hasFilter
        ? intersectStrings(normContracts, meta?.targetContracts ?? [])
        : meta?.targetContracts ?? [];

      if (
        !hasFilter ||
        sharedPaths.length > 0 ||
        sharedSymbols.length > 0 ||
        sharedContracts.length > 0 ||
        task.status === 'RUNNING' ||
        task.status === 'ASSIGNED' ||
        task.status === 'BLOCKED'
      ) {
        relatedTasks.push({
          taskId: task.taskId,
          parentTaskId: task.parentTaskId,
          status: task.status,
          roleId: task.roleId,
          assignedWorkerId: task.assignedWorkerId,
          title: task.title,
          sharedPaths,
          sharedSymbols,
          sharedContracts,
          acceptanceCriteria: meta ? [...meta.acceptanceCriteria] : [],
          updatedAt: task.updatedAt,
        });
      }
    }

    const subs = (this.subscriptionsByOwner.get(input.ownerId) ?? []).filter(
      (s) => s.projectId === input.projectId,
    );
    const matchingSubscriptions = hasFilter
      ? subs.filter(
          (s) =>
            (s.targetPath && normPaths.includes(s.targetPath)) ||
            (s.targetSymbol && normSymbols.includes(s.targetSymbol)) ||
            (s.targetContract && normContracts.includes(s.targetContract)),
        )
      : subs;

    const recentAlerts = (this.alertsByOwner.get(input.ownerId) ?? [])
      .filter((a) => a.projectId === input.projectId)
      .slice(-20);

    const freshness = input.workerId
      ? this.getWorkerFreshness(input.ownerId, input.projectId, input.workerId)
      : null;

    const openBlockingQuestions = (this.questionsByOwner.get(input.ownerId) ?? []).filter(
      (q) =>
        q.status !== 'answered' &&
        (q.projectId === null || q.projectId === input.projectId) &&
        (!input.runId || q.runId === null || q.runId === input.runId),
    );

    return {
      queriedAt: nowIso,
      ownerId: input.ownerId,
      projectId: input.projectId,
      workerId: input.workerId ?? null,
      authoritativeSource: 'task_registry',
      currentRevision: this.projectRevisions.get(`${input.ownerId}::${input.projectId}`) ?? null,
      relatedTasks,
      activeClaims,
      matchingSubscriptions: matchingSubscriptions.map((s) => ({ ...s })),
      recentAlerts: recentAlerts.map((a) => ({
        ...a,
        changedPaths: [...a.changedPaths],
        changedSymbols: [...a.changedSymbols],
        changedContracts: [...a.changedContracts],
        notifiedWorkerIds: [...a.notifiedWorkerIds],
        notifiedTaskIds: [...a.notifiedTaskIds],
        notifiedRoles: [...a.notifiedRoles],
        acknowledgedBy: [...a.acknowledgedBy],
      })),
      workerContextFreshness: freshness,
      openBlockingQuestions: openBlockingQuestions.map((q) => ({ ...q })),
    };
  }

  detectDuplicates(input: {
    ownerId: string;
    runId?: string;
    candidate: TaskOverlapCandidateInput;
    includeTerminal?: boolean;
  }): { matches: TaskOverlapMatch[]; hasExactDuplicate: boolean; hasOverlappingWork: boolean } {
    const existingTasks = this.allocator.listTasks({
      ownerId: input.ownerId,
      runId: input.runId,
    });

    const matches: TaskOverlapMatch[] = [];
    for (const existing of existingTasks) {
      if (input.candidate.taskId && existing.taskId === input.candidate.taskId) continue;
      if (
        !input.includeTerminal &&
        (existing.status === 'CANCELLED' || existing.status === 'FAILED')
      ) {
        continue;
      }
      const meta = this.metadataByTask.get(`${input.ownerId}::${existing.taskId}`) ?? null;
      const match = classifyTaskOverlap(input.candidate, existing, meta);
      if (match.classification !== 'false_positive' || match.score >= 0.15) {
        matches.push(match);
      }
    }

    const rank: Record<TaskOverlapClassification, number> = {
      exact_duplicate: 3,
      overlapping_work: 2,
      related_independent: 1,
      false_positive: 0,
    };
    matches.sort((a, b) => rank[b.classification] - rank[a.classification] || b.score - a.score);

    return {
      matches,
      hasExactDuplicate: matches.some((m) => m.classification === 'exact_duplicate'),
      hasOverlappingWork: matches.some((m) => m.classification === 'overlapping_work'),
    };
  }

  async recordCoalescingDecision(input: {
    ownerId: string;
    runId?: string | null;
    projectId?: string | null;
    decision: CoalescingDecisionType;
    sourceTaskId?: string | null;
    targetTaskId: string;
    affectedTaskIds?: string[];
    classification: TaskOverlapClassification;
    reason: string;
    actorId: string;
    nowIso?: string;
  }): Promise<CoalescingDecisionRecord> {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const record: CoalescingDecisionRecord = {
      decisionId: this.nextId('coal'),
      ownerId: input.ownerId,
      runId: input.runId ?? null,
      decision: input.decision,
      sourceTaskId: input.sourceTaskId ?? null,
      targetTaskId: input.targetTaskId,
      affectedTaskIds: Array.from(
        new Set([
          input.targetTaskId,
          ...(input.sourceTaskId ? [input.sourceTaskId] : []),
          ...(input.affectedTaskIds ?? []),
        ]),
      ),
      classification: input.classification,
      reason: String(redactForPersistence(input.reason.trim())).slice(0, 500),
      actorId: input.actorId.trim().slice(0, 100),
      createdAt: nowIso,
    };

    const list = this.decisionsByOwner.get(input.ownerId) ?? [];
    list.push(record);
    if (list.length > MAX_DECISIONS_PER_OWNER) list.shift();
    this.decisionsByOwner.set(input.ownerId, list);

    if (this.liveStream) {
      await this.liveStream.publishAndBroadcast({
        ownerId: input.ownerId,
        projectId: input.projectId ?? null,
        runId: record.runId,
        taskId: record.targetTaskId,
        eventType: 'TASK_COALESCING_DECISION',
        payload: {
          decisionId: record.decisionId,
          decision: record.decision,
          classification: record.classification,
          affectedTaskIds: record.affectedTaskIds,
          reason: record.reason,
        },
        idempotencyKey: `coalesce:${record.decisionId}`,
        nowIso,
      });
    }

    return { ...record, affectedTaskIds: [...record.affectedTaskIds] };
  }

  listCoalescingDecisions(ownerId: string, runId?: string, limit = 50): CoalescingDecisionRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    return (this.decisionsByOwner.get(ownerId) ?? [])
      .filter((d) => !runId || d.runId === runId)
      .slice(-safeLimit)
      .map((d) => ({ ...d, affectedTaskIds: [...d.affectedTaskIds] }));
  }

  subscribeDependency(input: {
    ownerId: string;
    projectId: string;
    subscriberWorkerId: string;
    roleId?: SpecialistRoleId | null;
    taskId?: string | null;
    targetPath?: string | null;
    targetSymbol?: string | null;
    targetContract?: string | null;
    nowIso?: string;
  }):
    | { ok: true; subscription: DependencySubscriptionRecord; deduplicated: boolean }
    | { ok: false; code: string; reason: string } {
    const targetPath = input.targetPath ? normalizeScopePath(input.targetPath) : null;
    const targetSymbol = input.targetSymbol ? normalizeSymbolOrContract(input.targetSymbol) : null;
    const targetContract = input.targetContract ? normalizeSymbolOrContract(input.targetContract) : null;

    if (!targetPath && !targetSymbol && !targetContract) {
      return {
        ok: false,
        code: 'EMPTY_SUBSCRIPTION_TARGET',
        reason: 'At least one targetPath, targetSymbol, or targetContract is required.',
      };
    }

    const list = this.subscriptionsByOwner.get(input.ownerId) ?? [];
    const existing = list.find(
      (s) =>
        s.projectId === input.projectId &&
        s.subscriberWorkerId === input.subscriberWorkerId &&
        s.taskId === (input.taskId ?? null) &&
        s.targetPath === (targetPath || null) &&
        s.targetSymbol === (targetSymbol || null) &&
        s.targetContract === (targetContract || null),
    );
    if (existing) {
      return { ok: true, subscription: { ...existing }, deduplicated: true };
    }

    if (list.length >= MAX_SUBSCRIPTIONS_PER_OWNER) {
      return {
        ok: false,
        code: 'SUBSCRIPTION_LIMIT_EXCEEDED',
        reason: `Maximum dependency subscriptions (${MAX_SUBSCRIPTIONS_PER_OWNER}) reached for owner.`,
      };
    }

    const subscription: DependencySubscriptionRecord = {
      subscriptionId: this.nextId('dsub'),
      ownerId: input.ownerId,
      projectId: input.projectId,
      subscriberWorkerId: input.subscriberWorkerId.trim(),
      roleId: input.roleId ?? null,
      taskId: input.taskId?.trim() || null,
      targetPath: targetPath || null,
      targetSymbol: targetSymbol || null,
      targetContract: targetContract || null,
      createdAt: input.nowIso ?? new Date().toISOString(),
    };
    list.push(subscription);
    this.subscriptionsByOwner.set(input.ownerId, list);
    if (this.store) {
      this.trackWrite(this.store.upsertDependencySubscription({ ...subscription }));
    }
    return { ok: true, subscription: { ...subscription }, deduplicated: false };
  }

  unsubscribeDependency(ownerId: string, subscriptionId: string): boolean {
    const list = this.subscriptionsByOwner.get(ownerId);
    if (!list) return false;
    const idx = list.findIndex((s) => s.subscriptionId === subscriptionId);
    if (idx === -1) return false;
    list.splice(idx, 1);
    if (this.store) {
      this.trackWrite(this.store.deleteDependencySubscription(ownerId, subscriptionId));
    }
    return true;
  }

  listSubscriptions(input: {
    ownerId: string;
    projectId?: string;
    subscriberWorkerId?: string;
  }): DependencySubscriptionRecord[] {
    return (this.subscriptionsByOwner.get(input.ownerId) ?? [])
      .filter(
        (s) =>
          (!input.projectId || s.projectId === input.projectId) &&
          (!input.subscriberWorkerId || s.subscriberWorkerId === input.subscriberWorkerId),
      )
      .map((s) => ({ ...s }));
  }

  async publishChangeImpact(input: {
    ownerId: string;
    projectId: string;
    runId?: string | null;
    category: ChangeImpactCategory;
    changedPaths?: string[];
    changedSymbols?: string[];
    changedContracts?: string[];
    oldRevision?: string | null;
    newRevision?: string | null;
    impactSummary: string;
    diffRef?: string | null;
    requiredAction?: ChangeImpactRequiredAction;
    idempotencyKey?: string | null;
    nowIso?: string;
  }): Promise<ChangeImpactAlertRecord> {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const changedPaths = Array.from(
      new Set((input.changedPaths ?? []).map(normalizeScopePath).filter(Boolean)),
    ).slice(0, 50);
    const changedSymbols = Array.from(
      new Set((input.changedSymbols ?? []).map(normalizeSymbolOrContract).filter(Boolean)),
    ).slice(0, 50);
    const changedContracts = Array.from(
      new Set((input.changedContracts ?? []).map(normalizeSymbolOrContract).filter(Boolean)),
    ).slice(0, 30);

    if (input.newRevision?.trim()) {
      this.projectRevisions.set(`${input.ownerId}::${input.projectId}`, input.newRevision.trim());
    }

    const subs = (this.subscriptionsByOwner.get(input.ownerId) ?? []).filter(
      (s) => s.projectId === input.projectId,
    );
    const roleHints = resolveCategoryAffectedRoles(input.category);

    const notifiedWorkerIds = new Set<string>();
    const notifiedTaskIds = new Set<string>();
    const notifiedRoles = new Set<SpecialistRoleId>(roleHints);

    const matchedSubs = subs.filter((s) => {
      const pathMatch = Boolean(s.targetPath && changedPaths.includes(s.targetPath));
      const symbolMatch = Boolean(s.targetSymbol && changedSymbols.includes(s.targetSymbol));
      const contractMatch = Boolean(s.targetContract && changedContracts.includes(s.targetContract));
      return pathMatch || symbolMatch || contractMatch;
    });

    const alertId = this.nextId('imp');
    const requiredAction: ChangeImpactRequiredAction = input.requiredAction ?? 'recheck';
    const primaryTarget =
      changedContracts[0] ?? changedSymbols[0] ?? changedPaths[0] ?? input.category;

    for (const sub of matchedSubs) {
      notifiedWorkerIds.add(sub.subscriberWorkerId);
      if (sub.taskId) notifiedTaskIds.add(sub.taskId);
      if (sub.roleId) notifiedRoles.add(sub.roleId);

      // Mark subscriber worker context stale when a subscribed dependency changes (Spec 10.5)
      if (requiredAction !== 'none') {
        this.markWorkerContextStale({
          ownerId: input.ownerId,
          projectId: input.projectId,
          workerId: sub.subscriberWorkerId,
          alertId,
          changedTarget: sub.targetContract ?? sub.targetSymbol ?? sub.targetPath ?? primaryTarget,
          oldRevision: input.oldRevision ?? null,
          newRevision: input.newRevision ?? null,
          requiredAction,
          nowIso,
        });
      }
    }

    const alert: ChangeImpactAlertRecord = {
      alertId,
      ownerId: input.ownerId,
      projectId: input.projectId,
      runId: input.runId ?? null,
      category: input.category,
      changedPaths,
      changedSymbols,
      changedContracts,
      oldRevision: input.oldRevision?.trim() || null,
      newRevision: input.newRevision?.trim() || null,
      impactSummary: String(redactForPersistence(input.impactSummary.trim())).slice(0, 600),
      diffRef: input.diffRef ? String(redactForPersistence(input.diffRef.trim())).slice(0, 200) : null,
      requiredAction,
      notifiedWorkerIds: Array.from(notifiedWorkerIds),
      notifiedTaskIds: Array.from(notifiedTaskIds),
      notifiedRoles: Array.from(notifiedRoles),
      acknowledgedBy: [],
      createdAt: nowIso,
    };

    const list = this.alertsByOwner.get(input.ownerId) ?? [];
    list.push(alert);
    if (list.length > MAX_ALERTS_PER_OWNER) list.shift();
    this.alertsByOwner.set(input.ownerId, list);

    if (this.liveStream) {
      await this.liveStream.publishAndBroadcast({
        ownerId: input.ownerId,
        projectId: alert.projectId,
        runId: alert.runId,
        eventType: 'CHANGE_IMPACT_ALERT',
        payload: {
          alertId: alert.alertId,
          category: alert.category,
          changedPaths: alert.changedPaths,
          changedSymbols: alert.changedSymbols,
          changedContracts: alert.changedContracts,
          oldRevision: alert.oldRevision,
          newRevision: alert.newRevision,
          impactSummary: alert.impactSummary,
          requiredAction: alert.requiredAction,
          notifiedWorkerIds: alert.notifiedWorkerIds,
          notifiedRoles: alert.notifiedRoles,
        },
        idempotencyKey: input.idempotencyKey?.trim() || `impact:${alert.alertId}`,
        nowIso,
      });
    }

    return {
      ...alert,
      changedPaths: [...alert.changedPaths],
      changedSymbols: [...alert.changedSymbols],
      changedContracts: [...alert.changedContracts],
      notifiedWorkerIds: [...alert.notifiedWorkerIds],
      notifiedTaskIds: [...alert.notifiedTaskIds],
      notifiedRoles: [...alert.notifiedRoles],
      acknowledgedBy: [...alert.acknowledgedBy],
    };
  }

  private markWorkerContextStale(input: {
    ownerId: string;
    projectId: string;
    workerId: string;
    alertId: string;
    changedTarget: string;
    oldRevision: string | null;
    newRevision: string | null;
    requiredAction: ChangeImpactRequiredAction;
    nowIso: string;
  }): void {
    const key = `${input.ownerId}::${input.projectId}::${input.workerId}`;
    const existing = this.freshnessByKey.get(key) ?? {
      ownerId: input.ownerId,
      projectId: input.projectId,
      workerId: input.workerId,
      stale: false,
      staleReasons: [],
      lastRefreshedAt: null,
      lastKnownRevision: null,
    };
    existing.stale = true;
    existing.staleReasons.push({
      alertId: input.alertId,
      changedTarget: input.changedTarget,
      oldRevision: input.oldRevision,
      newRevision: input.newRevision,
      requiredAction: input.requiredAction,
      markedAt: input.nowIso,
    });
    if (existing.staleReasons.length > 50) existing.staleReasons.shift();
    this.freshnessByKey.set(key, existing);
  }

  getWorkerFreshness(ownerId: string, projectId: string, workerId: string): WorkerContextFreshness {
    const key = `${ownerId}::${projectId}::${workerId}`;
    const rec = this.freshnessByKey.get(key);
    if (!rec) {
      return {
        ownerId,
        projectId,
        workerId,
        stale: false,
        staleReasons: [],
        lastRefreshedAt: null,
        lastKnownRevision: this.projectRevisions.get(`${ownerId}::${projectId}`) ?? null,
      };
    }
    return {
      ...rec,
      staleReasons: rec.staleReasons.map((r) => ({ ...r })),
    };
  }

  refreshWorkerContext(input: {
    ownerId: string;
    projectId: string;
    workerId: string;
    revision?: string | null;
    alertIds?: string[];
    nowIso?: string;
  }): WorkerContextFreshness {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const key = `${input.ownerId}::${input.projectId}::${input.workerId}`;
    const rec = this.freshnessByKey.get(key) ?? {
      ownerId: input.ownerId,
      projectId: input.projectId,
      workerId: input.workerId,
      stale: false,
      staleReasons: [],
      lastRefreshedAt: null,
      lastKnownRevision: null,
    };

    const ackSet = input.alertIds && input.alertIds.length > 0 ? new Set(input.alertIds) : null;
    if (ackSet) {
      rec.staleReasons = rec.staleReasons.filter((r) => !ackSet.has(r.alertId));
      rec.stale = rec.staleReasons.length > 0;
    } else {
      rec.staleReasons = [];
      rec.stale = false;
    }

    rec.lastRefreshedAt = nowIso;
    rec.lastKnownRevision =
      input.revision?.trim() ||
      this.projectRevisions.get(`${input.ownerId}::${input.projectId}`) ||
      rec.lastKnownRevision;
    this.freshnessByKey.set(key, rec);

    // Record acknowledgements on corresponding alerts
    const alerts = this.alertsByOwner.get(input.ownerId) ?? [];
    for (const alert of alerts) {
      if (alert.projectId !== input.projectId) continue;
      if (ackSet && !ackSet.has(alert.alertId)) continue;
      if (!alert.notifiedWorkerIds.includes(input.workerId)) continue;
      if (!alert.acknowledgedBy.includes(input.workerId)) {
        alert.acknowledgedBy.push(input.workerId);
      }
    }

    return {
      ...rec,
      staleReasons: rec.staleReasons.map((r) => ({ ...r })),
    };
  }

  listChangeImpactAlerts(input: {
    ownerId: string;
    projectId?: string;
    workerId?: string;
    limit?: number;
  }): ChangeImpactAlertRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 50)));
    return (this.alertsByOwner.get(input.ownerId) ?? [])
      .filter(
        (a) =>
          (!input.projectId || a.projectId === input.projectId) &&
          (!input.workerId || a.notifiedWorkerIds.includes(input.workerId)),
      )
      .slice(-safeLimit)
      .map((a) => ({
        ...a,
        changedPaths: [...a.changedPaths],
        changedSymbols: [...a.changedSymbols],
        changedContracts: [...a.changedContracts],
        notifiedWorkerIds: [...a.notifiedWorkerIds],
        notifiedTaskIds: [...a.notifiedTaskIds],
        notifiedRoles: [...a.notifiedRoles],
        acknowledgedBy: [...a.acknowledgedBy],
      }));
  }

  registerBlockingQuestion(input: {
    ownerId: string;
    projectId?: string | null;
    runId?: string | null;
    taskId?: string | null;
    fromWorkerId: string;
    toIdentity: string;
    department?: SpecialistDepartmentId | null;
    question: string;
    blocking?: boolean;
    timeoutMs?: number;
    nowIso?: string;
  }): BlockingQuestionRecord {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const record: BlockingQuestionRecord = {
      questionId: this.nextId('blkq'),
      ownerId: input.ownerId,
      projectId: input.projectId ?? null,
      runId: input.runId ?? null,
      taskId: input.taskId ?? null,
      fromWorkerId: input.fromWorkerId.trim(),
      toIdentity: input.toIdentity.trim(),
      department: input.department ?? null,
      question: String(redactForPersistence(input.question.trim())).slice(0, 600),
      blocking: input.blocking !== false,
      timeoutMs: Math.max(1_000, Math.min(3_600_000, Math.floor(input.timeoutMs ?? 60_000))),
      escalationLevel: 'recipient',
      escalationTarget: input.toIdentity.trim(),
      status: 'open',
      answerSummary: null,
      createdAt: nowIso,
      escalatedAt: null,
      answeredAt: null,
    };

    const list = this.questionsByOwner.get(input.ownerId) ?? [];
    list.push(record);
    if (list.length > MAX_QUESTIONS_PER_OWNER) list.shift();
    this.questionsByOwner.set(input.ownerId, list);
    return { ...record };
  }

  answerBlockingQuestion(input: {
    ownerId: string;
    questionId: string;
    answerSummary: string;
    nowIso?: string;
  }): BlockingQuestionRecord | null {
    const list = this.questionsByOwner.get(input.ownerId) ?? [];
    const q = list.find((item) => item.questionId === input.questionId);
    if (!q) return null;
    q.status = 'answered';
    q.answerSummary = String(redactForPersistence(input.answerSummary.trim())).slice(0, 600);
    q.answeredAt = input.nowIso ?? new Date().toISOString();
    return { ...q };
  }

  escalateOverdueQuestions(ownerId: string, nowMs = Date.now()): BlockingQuestionRecord[] {
    const list = this.questionsByOwner.get(ownerId) ?? [];
    const escalated: BlockingQuestionRecord[] = [];
    const nowIso = new Date(nowMs).toISOString();

    for (const q of list) {
      if (!q.blocking || q.status === 'answered') continue;
      const baseMs = Date.parse(q.escalatedAt ?? q.createdAt);
      if (nowMs - baseMs < q.timeoutMs) continue;

      if (q.escalationLevel === 'recipient') {
        q.escalationLevel = q.department ? 'department_core' : 'lead';
        q.escalationTarget = q.department ? `${q.department}:core` : 'lead';
        q.status = 'escalated';
        q.escalatedAt = nowIso;
        escalated.push({ ...q });
      } else if (q.escalationLevel === 'department_core') {
        q.escalationLevel = 'lead';
        q.escalationTarget = 'lead';
        q.status = 'escalated';
        q.escalatedAt = nowIso;
        escalated.push({ ...q });
      }
    }
    return escalated;
  }

  listBlockingQuestions(ownerId: string, runId?: string): BlockingQuestionRecord[] {
    return (this.questionsByOwner.get(ownerId) ?? [])
      .filter((q) => !runId || q.runId === runId)
      .map((q) => ({ ...q }));
  }
}

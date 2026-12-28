import { redactPotentialSecrets, type ReaAiThinkingLevel } from './reaAgentTools.ts';
import type { AiChatMessage } from './reaAgentClient.ts';
import type { AiChatSession } from './aiChatHistoryStore.ts';
import type {
  TeamRunAgentHistoryEntry,
  TeamRunEvidenceHistoryEntry,
  TeamRunHistoryEntry,
  TeamRunTaskHistoryEntry,
} from './multiAgent/teamHistoryStore.ts';
import type { AgentId, AgentMode, EvidenceRecord, RunRecord, TaskRecord } from './multiAgent/types.ts';
import type { AgentReportVerdict, LeadRunReport } from './multiAgent/leadReport.ts';

export const MAX_CLOUD_CHAT_SESSIONS = 40;
export const MAX_CLOUD_TEAM_RUNS = 30;
export const MAX_CLOUD_MESSAGES_PER_SESSION = 60;
export const MAX_CLOUD_MESSAGE_TEXT_CHARS = 3500;
export const MAX_CLOUD_REPORT_MARKDOWN_CHARS = 12_000;
export const MAX_CLOUD_FINAL_SUMMARY_CHARS = 2_400;
export const MAX_CLOUD_AGENTS_PER_RUN = 10;
export const MAX_CLOUD_TASKS_PER_AGENT = 16;
export const MAX_CLOUD_EVIDENCE_PER_AGENT = 12;

const DOC_ID_PATTERN = /^[a-zA-Z0-9_\-]+$/;

const VALID_THINKING_LEVELS = new Set<ReaAiThinkingLevel>(['low', 'medium', 'high']);
const VALID_AGENT_MODES = new Set<AgentMode>(['auto', 'single', 'multi']);
const VALID_RUN_STATUSES = new Set<RunRecord['status']>([
  'CREATED',
  'PLANNING',
  'PLAN_VALIDATION',
  'EXECUTING',
  'WAITING_FOR_AGENTS',
  'REVIEW',
  'TESTING',
  'WAITING_FOR_APPROVAL',
  'PAUSED',
  'NEEDS_CLARIFICATION',
  'FINALIZING',
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
]);
const VALID_VERDICTS = new Set<LeadRunReport['overallVerdict']>([
  'all_succeeded',
  'partial',
  'failed',
  'cancelled',
  'in_progress',
]);

export interface CloudChatMessageMap {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  attachedLabel: string;
  toolCount: number;
  timestampEpochMs: number;
}

export interface CloudChatSessionPayload {
  ownerId: string;
  sessionId: string;
  title: string;
  projectId: string;
  projectName: string;
  thinkingLevel: ReaAiThinkingLevel;
  messageCount: number;
  messages: CloudChatMessageMap[];
  clientCreatedAtMs: number;
  clientUpdatedAtMs: number;
}

export interface CloudTeamRunPayload {
  ownerId: string;
  runId: string;
  userRequest: string;
  projectId: string;
  projectName: string;
  agentMode: AgentMode;
  status: RunRecord['status'];
  overallVerdict: LeadRunReport['overallVerdict'];
  overallLabel: string;
  assignedAgentsCount: number;
  succeededAgentsCount: number;
  failedAgentsCount: number;
  totalTasks: number;
  completedTasks: number;
  failedTasks: number;
  totalEvidenceCount: number;
  formattedTotalActive: string;
  formattedTotalElapsed: string;
  finalSummary: string;
  agents: Array<{
    agentId: AgentId;
    displayName: string;
    verdict: AgentReportVerdict;
    verdictLabel: string;
    taskCount: number;
    completedCount: number;
    failedCount: number;
    formattedDuration: string;
    tasks: Array<{
      taskId: string;
      title: string;
      objective: string;
      status: TaskRecord['status'];
      formattedDuration: string;
      attemptCount: number;
      outputSummary: string;
      lastError: string;
      evidenceCount: number;
    }>;
    highlights: string[];
    evidenceItems: Array<{
      id: string;
      evidenceType: EvidenceRecord['evidenceType'];
      sourceTool: string;
      summary: string;
      confidence: string;
    }>;
    errors: string[];
  }>;
  reportMarkdown: string;
  hasFullReport: boolean;
  clientCreatedAt: string;
  clientUpdatedAt: string;
  clientCompletedAt: string;
  clientUpdatedAtMs: number;
}

export function isValidFirestoreDocId(id: string | null | undefined): id is string {
  if (typeof id !== 'string') return false;
  return id.length >= 1 && id.length <= 128 && DOC_ID_PATTERN.test(id);
}

function clampInt(value: unknown, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : min;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function redactAndClip(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  const cleaned = redactPotentialSecrets(value).trim();
  if (cleaned.length <= maxChars) return cleaned;
  if (maxChars <= 1) return cleaned.slice(0, maxChars);
  return `${cleaned.slice(0, maxChars - 1).trim()}…`;
}

function parseTeamRunTimestampMs(entry: Pick<TeamRunHistoryEntry, 'updatedAt' | 'createdAt' | 'cachedAtEpochMs'>): number {
  const parsed = Date.parse(entry.updatedAt || entry.createdAt);
  if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  return clampInt(entry.cachedAtEpochMs, 0, Number.MAX_SAFE_INTEGER);
}

export function sanitizeChatSessionForCloud(
  session: AiChatSession,
  ownerId: string,
): CloudChatSessionPayload | null {
  if (!isValidFirestoreDocId(ownerId) || !isValidFirestoreDocId(session.id)) {
    return null;
  }

  const thinkingLevel: ReaAiThinkingLevel = VALID_THINKING_LEVELS.has(session.thinkingLevel)
    ? session.thinkingLevel
    : 'medium';

  const rawMessages = Array.isArray(session.messages) ? session.messages : [];
  const messages: CloudChatMessageMap[] = rawMessages
    .slice(-MAX_CLOUD_MESSAGES_PER_SESSION)
    .map((m, idx) => {
      const role: CloudChatMessageMap['role'] =
        m.role === 'user' || m.role === 'assistant' || m.role === 'error' ? m.role : 'assistant';
      return {
        id: isValidFirestoreDocId(m.id) ? m.id : `msg_${idx}`,
        role,
        text: redactAndClip(m.text, MAX_CLOUD_MESSAGE_TEXT_CHARS),
        attachedLabel: redactAndClip(m.attachedLabel, 120),
        toolCount: clampInt(Array.isArray(m.toolCalls) ? m.toolCalls.length : 0, 0, 200),
        timestampEpochMs: clampInt(m.timestampEpochMs, 0, Number.MAX_SAFE_INTEGER),
      };
    });

  const safeTitle = redactAndClip(session.title, 120) || 'AI Chat';
  const createdMs = clampInt(session.createdAtEpochMs || Date.now(), 0, Number.MAX_SAFE_INTEGER);
  const updatedMs = clampInt(
    Math.max(createdMs, session.updatedAtEpochMs || createdMs),
    0,
    Number.MAX_SAFE_INTEGER,
  );

  return {
    ownerId,
    sessionId: session.id,
    title: safeTitle,
    projectId: redactAndClip(session.projectId, 128),
    projectName: redactAndClip(session.projectName, 160),
    thinkingLevel,
    messageCount: messages.length,
    messages,
    clientCreatedAtMs: createdMs,
    clientUpdatedAtMs: updatedMs,
  };
}

export function deserializeCloudChatSession(data: Record<string, unknown>): AiChatSession | null {
  const sessionId = typeof data.sessionId === 'string' ? data.sessionId : '';
  if (!isValidFirestoreDocId(sessionId)) return null;

  const title = redactAndClip(data.title, 120) || 'AI Chat';
  const projectIdRaw = typeof data.projectId === 'string' ? data.projectId.trim() : '';
  const projectNameRaw = typeof data.projectName === 'string' ? data.projectName.trim() : '';
  const thinkingRaw = data.thinkingLevel as ReaAiThinkingLevel;
  const thinkingLevel: ReaAiThinkingLevel = VALID_THINKING_LEVELS.has(thinkingRaw)
    ? thinkingRaw
    : 'medium';

  const rawMessages = Array.isArray(data.messages) ? data.messages : [];
  const messages: AiChatMessage[] = rawMessages
    .slice(-MAX_CLOUD_MESSAGES_PER_SESSION)
    .map((item, idx) => {
      const m = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const role: AiChatMessage['role'] =
        m.role === 'user' || m.role === 'assistant' || m.role === 'error' ? m.role : 'assistant';
      const msg: AiChatMessage = {
        id: typeof m.id === 'string' && m.id.length > 0 ? m.id : `cloud_msg_${idx}`,
        role,
        text: typeof m.text === 'string' ? m.text : '',
        timestampEpochMs: clampInt(m.timestampEpochMs, 0, Number.MAX_SAFE_INTEGER),
      };
      if (typeof m.attachedLabel === 'string' && m.attachedLabel.trim().length > 0) {
        msg.attachedLabel = m.attachedLabel.trim();
      }
      return msg;
    });

  const createdMs = clampInt(data.clientCreatedAtMs, 0, Number.MAX_SAFE_INTEGER);
  const updatedMs = clampInt(data.clientUpdatedAtMs || createdMs, 0, Number.MAX_SAFE_INTEGER);

  return {
    id: sessionId,
    title,
    projectId: projectIdRaw || null,
    projectName: projectNameRaw || null,
    thinkingLevel,
    messages,
    priorSteps: [],
    createdAtEpochMs: createdMs,
    updatedAtEpochMs: updatedMs,
  };
}

export function sanitizeTeamRunForCloud(
  entry: TeamRunHistoryEntry,
  ownerId: string,
): CloudTeamRunPayload | null {
  if (!isValidFirestoreDocId(ownerId) || !isValidFirestoreDocId(entry.runId)) {
    return null;
  }

  const agentMode: AgentMode = VALID_AGENT_MODES.has(entry.agentMode) ? entry.agentMode : 'multi';
  const status: RunRecord['status'] = VALID_RUN_STATUSES.has(entry.status)
    ? entry.status
    : 'COMPLETED';
  const overallVerdict: LeadRunReport['overallVerdict'] = VALID_VERDICTS.has(entry.overallVerdict)
    ? entry.overallVerdict
    : 'in_progress';

  const agents = (Array.isArray(entry.agents) ? entry.agents : [])
    .slice(0, MAX_CLOUD_AGENTS_PER_RUN)
    .map((agent) => ({
      agentId: agent.agentId,
      displayName: redactAndClip(agent.displayName, 60) || agent.agentId,
      verdict: agent.verdict,
      verdictLabel: redactAndClip(agent.verdictLabel, 60),
      taskCount: clampInt(agent.taskCount, 0, 200),
      completedCount: clampInt(agent.completedCount, 0, 200),
      failedCount: clampInt(agent.failedCount, 0, 200),
      formattedDuration: redactAndClip(agent.formattedDuration, 32),
      tasks: (Array.isArray(agent.tasks) ? agent.tasks : [])
        .slice(0, MAX_CLOUD_TASKS_PER_AGENT)
        .map((t) => ({
          taskId: redactAndClip(t.taskId, 128),
          title: redactAndClip(t.title, 180),
          objective: redactAndClip(t.objective, 320),
          status: t.status,
          formattedDuration: redactAndClip(t.formattedDuration, 32),
          attemptCount: clampInt(t.attemptCount, 0, 100),
          outputSummary: redactAndClip(t.outputSummary, 480),
          lastError: redactAndClip(t.lastError, 320),
          evidenceCount: clampInt(t.evidenceCount, 0, 500),
        })),
      highlights: (Array.isArray(agent.highlights) ? agent.highlights : [])
        .slice(0, 6)
        .map((h) => redactAndClip(h, 300))
        .filter(Boolean),
      evidenceItems: (Array.isArray(agent.evidenceItems) ? agent.evidenceItems : [])
        .slice(0, MAX_CLOUD_EVIDENCE_PER_AGENT)
        .map((ev) => ({
          id: redactAndClip(ev.id, 128),
          evidenceType: ev.evidenceType,
          sourceTool: redactAndClip(ev.sourceTool, 80),
          summary: redactAndClip(ev.summary, 280),
          confidence: redactAndClip(ev.confidence, 40),
        })),
      errors: (Array.isArray(agent.errors) ? agent.errors : [])
        .slice(0, 6)
        .map((err) => redactAndClip(err, 280))
        .filter(Boolean),
    }));

  const clientCreatedAt = redactAndClip(entry.createdAt, 64);
  const clientUpdatedAt = redactAndClip(entry.updatedAt || entry.createdAt, 64);
  const clientCompletedAt = redactAndClip(entry.completedAt, 64);

  return {
    ownerId,
    runId: entry.runId,
    userRequest: redactAndClip(entry.userRequest, 420) || 'Team AI Run',
    projectId: redactAndClip(entry.projectId, 128),
    projectName: redactAndClip(entry.projectName, 120),
    agentMode,
    status,
    overallVerdict,
    overallLabel: redactAndClip(entry.overallLabel, 60) || status,
    assignedAgentsCount: clampInt(entry.assignedAgentsCount, 0, 10),
    succeededAgentsCount: clampInt(entry.succeededAgentsCount, 0, 10),
    failedAgentsCount: clampInt(entry.failedAgentsCount, 0, 10),
    totalTasks: clampInt(entry.totalTasks, 0, 200),
    completedTasks: clampInt(entry.completedTasks, 0, 200),
    failedTasks: clampInt(entry.failedTasks, 0, 200),
    totalEvidenceCount: clampInt(entry.totalEvidenceCount, 0, 1000),
    formattedTotalActive: redactAndClip(entry.formattedTotalActive, 32),
    formattedTotalElapsed: redactAndClip(entry.formattedTotalElapsed, 32),
    finalSummary: redactAndClip(entry.finalSummary, MAX_CLOUD_FINAL_SUMMARY_CHARS),
    agents,
    reportMarkdown: redactAndClip(entry.reportMarkdown, MAX_CLOUD_REPORT_MARKDOWN_CHARS),
    hasFullReport: Boolean(entry.hasFullReport),
    clientCreatedAt,
    clientUpdatedAt,
    clientCompletedAt,
    clientUpdatedAtMs: parseTeamRunTimestampMs(entry),
  };
}

export function deserializeCloudTeamRun(data: Record<string, unknown>): TeamRunHistoryEntry | null {
  const runId = typeof data.runId === 'string' ? data.runId : '';
  if (!isValidFirestoreDocId(runId)) return null;

  const userRequest = redactAndClip(data.userRequest, 420) || 'Team AI Run';
  const agentModeRaw = data.agentMode as AgentMode;
  const agentMode: AgentMode = VALID_AGENT_MODES.has(agentModeRaw) ? agentModeRaw : 'multi';
  const statusRaw = data.status as RunRecord['status'];
  const status: RunRecord['status'] = VALID_RUN_STATUSES.has(statusRaw) ? statusRaw : 'COMPLETED';
  const verdictRaw = data.overallVerdict as LeadRunReport['overallVerdict'];
  const overallVerdict: LeadRunReport['overallVerdict'] = VALID_VERDICTS.has(verdictRaw)
    ? verdictRaw
    : 'in_progress';

  const rawAgents = Array.isArray(data.agents) ? data.agents : [];
  const agents: TeamRunAgentHistoryEntry[] = rawAgents
    .slice(0, MAX_CLOUD_AGENTS_PER_RUN)
    .map((item) => {
      const a = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const rawTasks = Array.isArray(a.tasks) ? a.tasks : [];
      const tasks: TeamRunTaskHistoryEntry[] = rawTasks
        .slice(0, MAX_CLOUD_TASKS_PER_AGENT)
        .map((tItem) => {
          const t = (tItem && typeof tItem === 'object' ? tItem : {}) as Record<string, unknown>;
          return {
            taskId: typeof t.taskId === 'string' ? t.taskId : '',
            title: typeof t.title === 'string' ? t.title : '',
            objective: typeof t.objective === 'string' ? t.objective : '',
            status: (typeof t.status === 'string' ? t.status : 'COMPLETED') as TaskRecord['status'],
            formattedDuration: typeof t.formattedDuration === 'string' ? t.formattedDuration : '0s',
            attemptCount: clampInt(t.attemptCount, 0, 100),
            outputSummary:
              typeof t.outputSummary === 'string' && t.outputSummary.length > 0
                ? t.outputSummary
                : null,
            lastError:
              typeof t.lastError === 'string' && t.lastError.length > 0 ? t.lastError : null,
            evidenceCount: clampInt(t.evidenceCount, 0, 500),
          };
        });
      const rawEv = Array.isArray(a.evidenceItems) ? a.evidenceItems : [];
      const evidenceItems: TeamRunEvidenceHistoryEntry[] = rawEv
        .slice(0, MAX_CLOUD_EVIDENCE_PER_AGENT)
        .map((eItem) => {
          const ev = (eItem && typeof eItem === 'object' ? eItem : {}) as Record<string, unknown>;
          return {
            id: typeof ev.id === 'string' ? ev.id : '',
            evidenceType: (typeof ev.evidenceType === 'string'
              ? ev.evidenceType
              : 'note') as EvidenceRecord['evidenceType'],
            sourceTool:
              typeof ev.sourceTool === 'string' && ev.sourceTool.length > 0 ? ev.sourceTool : null,
            summary: typeof ev.summary === 'string' ? ev.summary : '',
            confidence:
              typeof ev.confidence === 'string' && ev.confidence.length > 0 ? ev.confidence : null,
          };
        });
      return {
        agentId: (typeof a.agentId === 'string' ? a.agentId : 'lead') as AgentId,
        displayName: typeof a.displayName === 'string' ? a.displayName : 'Agent',
        verdict: (typeof a.verdict === 'string' ? a.verdict : 'succeeded') as AgentReportVerdict,
        verdictLabel: typeof a.verdictLabel === 'string' ? a.verdictLabel : 'Completed',
        taskCount: clampInt(a.taskCount, 0, 200),
        completedCount: clampInt(a.completedCount, 0, 200),
        failedCount: clampInt(a.failedCount, 0, 200),
        formattedDuration: typeof a.formattedDuration === 'string' ? a.formattedDuration : '0s',
        tasks,
        highlights: Array.isArray(a.highlights)
          ? a.highlights.filter((x): x is string => typeof x === 'string')
          : [],
        evidenceItems,
        errors: Array.isArray(a.errors)
          ? a.errors.filter((x): x is string => typeof x === 'string')
          : [],
      };
    });

  const projectIdRaw = typeof data.projectId === 'string' ? data.projectId.trim() : '';
  const projectNameRaw = typeof data.projectName === 'string' ? data.projectName.trim() : '';
  const finalSummaryRaw = typeof data.finalSummary === 'string' ? data.finalSummary.trim() : '';
  const completedAtRaw =
    typeof data.clientCompletedAt === 'string' ? data.clientCompletedAt.trim() : '';
  const updatedAtMs = clampInt(data.clientUpdatedAtMs, 0, Number.MAX_SAFE_INTEGER);
  const createdAtIso =
    typeof data.clientCreatedAt === 'string' && data.clientCreatedAt.trim().length > 0
      ? data.clientCreatedAt.trim()
      : new Date(updatedAtMs || Date.now()).toISOString();
  const updatedAtIso =
    typeof data.clientUpdatedAt === 'string' && data.clientUpdatedAt.trim().length > 0
      ? data.clientUpdatedAt.trim()
      : createdAtIso;

  return {
    runId,
    userRequest,
    projectId: projectIdRaw || null,
    projectName: projectNameRaw || null,
    agentMode,
    status,
    overallVerdict,
    overallLabel: typeof data.overallLabel === 'string' ? data.overallLabel : status,
    assignedAgentsCount: clampInt(data.assignedAgentsCount, 0, 10),
    succeededAgentsCount: clampInt(data.succeededAgentsCount, 0, 10),
    failedAgentsCount: clampInt(data.failedAgentsCount, 0, 10),
    totalTasks: clampInt(data.totalTasks, 0, 200),
    completedTasks: clampInt(data.completedTasks, 0, 200),
    failedTasks: clampInt(data.failedTasks, 0, 200),
    totalEvidenceCount: clampInt(data.totalEvidenceCount, 0, 1000),
    formattedTotalActive:
      typeof data.formattedTotalActive === 'string' ? data.formattedTotalActive : '0s',
    formattedTotalElapsed:
      typeof data.formattedTotalElapsed === 'string' ? data.formattedTotalElapsed : '0s',
    finalSummary: finalSummaryRaw || null,
    agents,
    reportMarkdown: typeof data.reportMarkdown === 'string' ? data.reportMarkdown : '',
    hasFullReport: Boolean(data.hasFullReport),
    createdAt: createdAtIso,
    updatedAt: updatedAtIso,
    completedAt: completedAtRaw || null,
    cachedAtEpochMs: updatedAtMs || Date.now(),
  };
}

export function mergeChatSessions(
  local: AiChatSession[],
  remote: AiChatSession[],
  maxSessions = MAX_CLOUD_CHAT_SESSIONS,
): {
  merged: AiChatSession[];
  toUpload: AiChatSession[];
  downloadedCount: number;
} {
  const localById = new Map(local.map((s) => [s.id, s]));
  const remoteById = new Map(remote.map((s) => [s.id, s]));
  const allIds = new Set([...localById.keys(), ...remoteById.keys()]);

  const merged: AiChatSession[] = [];
  const toUpload: AiChatSession[] = [];
  let downloadedCount = 0;

  for (const id of allIds) {
    const l = localById.get(id);
    const r = remoteById.get(id);
    if (l && !r) {
      merged.push(l);
      toUpload.push(l);
    } else if (!l && r) {
      merged.push(r);
      downloadedCount += 1;
    } else if (l && r) {
      const lTime = l.updatedAtEpochMs || 0;
      const rTime = r.updatedAtEpochMs || 0;
      if (lTime > rTime) {
        merged.push(l);
        toUpload.push(l);
      } else if (rTime > lTime) {
        merged.push(r);
        downloadedCount += 1;
      } else {
        // Prefer local on tie to keep local priorSteps intact
        merged.push(l);
      }
    }
  }

  merged.sort((a, b) => (b.updatedAtEpochMs || 0) - (a.updatedAtEpochMs || 0));
  const capped = merged.slice(0, maxSessions);
  const keptIds = new Set(capped.map((s) => s.id));
  return {
    merged: capped,
    toUpload: toUpload.filter((s) => keptIds.has(s.id)),
    downloadedCount,
  };
}

export function mergeTeamRuns(
  local: TeamRunHistoryEntry[],
  remote: TeamRunHistoryEntry[],
  maxRuns = MAX_CLOUD_TEAM_RUNS,
): {
  merged: TeamRunHistoryEntry[];
  toUpload: TeamRunHistoryEntry[];
  downloadedCount: number;
} {
  const localById = new Map(local.map((e) => [e.runId, e]));
  const remoteById = new Map(remote.map((e) => [e.runId, e]));
  const allIds = new Set([...localById.keys(), ...remoteById.keys()]);

  const merged: TeamRunHistoryEntry[] = [];
  const toUpload: TeamRunHistoryEntry[] = [];
  let downloadedCount = 0;

  for (const id of allIds) {
    const l = localById.get(id);
    const r = remoteById.get(id);
    if (l && !r) {
      merged.push(l);
      toUpload.push(l);
    } else if (!l && r) {
      merged.push(r);
      downloadedCount += 1;
    } else if (l && r) {
      const lTime = parseTeamRunTimestampMs(l);
      const rTime = parseTeamRunTimestampMs(r);
      if (lTime > rTime) {
        merged.push(l);
        toUpload.push(l);
      } else if (rTime > lTime) {
        // Preserve rich report if remote is only a stub with same runId
        if (l.hasFullReport && !r.hasFullReport) {
          merged.push({
            ...l,
            status: r.status,
            finalSummary: r.finalSummary ?? l.finalSummary,
            updatedAt: r.updatedAt,
            completedAt: r.completedAt ?? l.completedAt,
          });
          toUpload.push(l);
        } else {
          merged.push(r);
          downloadedCount += 1;
        }
      } else if (l.hasFullReport && !r.hasFullReport) {
        merged.push(l);
        toUpload.push(l);
      } else if (!l.hasFullReport && r.hasFullReport) {
        merged.push(r);
        downloadedCount += 1;
      } else {
        merged.push(l);
      }
    }
  }

  merged.sort((a, b) => parseTeamRunTimestampMs(b) - parseTeamRunTimestampMs(a));
  const capped = merged.slice(0, maxRuns);
  const keptIds = new Set(capped.map((e) => e.runId));
  return {
    merged: capped,
    toUpload: toUpload.filter((e) => keptIds.has(e.runId)),
    downloadedCount,
  };
}

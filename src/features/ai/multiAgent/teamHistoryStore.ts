import { redactPotentialSecrets } from '../reaAgentTools.ts';
import {
  buildLeadRunReport,
  formatLeadRunReportMarkdown,
  type AgentReportVerdict,
  type LeadRunReport,
} from './leadReport.ts';
import type { MultiAgentRunSnapshot } from './multiAgentClient.ts';
import type { AgentId, AgentMode, EvidenceRecord, RunRecord, TaskRecord } from './types.ts';

export const TEAM_RUN_HISTORY_STORAGE_KEY = 'apkinspector.team_runs_history.v1';
export const MAX_SAVED_TEAM_RUNS = 30;
const MAX_REPORT_MARKDOWN_CHARS = 12_000;
const MAX_SYNTHESIS_CHARS = 2_400;
const MAX_TASKS_PER_AGENT = 16;
const MAX_EVIDENCE_PER_AGENT = 12;

export interface TeamRunTaskHistoryEntry {
  taskId: string;
  title: string;
  objective: string;
  status: TaskRecord['status'];
  formattedDuration: string;
  attemptCount: number;
  outputSummary: string | null;
  lastError: string | null;
  evidenceCount: number;
}

export interface TeamRunEvidenceHistoryEntry {
  id: string;
  evidenceType: EvidenceRecord['evidenceType'];
  sourceTool: string | null;
  summary: string;
  confidence: string | null;
}

export interface TeamRunAgentHistoryEntry {
  agentId: AgentId;
  displayName: string;
  verdict: AgentReportVerdict;
  verdictLabel: string;
  taskCount: number;
  completedCount: number;
  failedCount: number;
  formattedDuration: string;
  tasks: TeamRunTaskHistoryEntry[];
  highlights: string[];
  evidenceItems: TeamRunEvidenceHistoryEntry[];
  errors: string[];
}

export interface TeamRunHistoryEntry {
  runId: string;
  userRequest: string;
  projectId: string | null;
  projectName: string | null;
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
  finalSummary: string | null;
  agents: TeamRunAgentHistoryEntry[];
  reportMarkdown: string;
  hasFullReport: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  cachedAtEpochMs: number;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getStorage(override?: StorageLike): StorageLike | null {
  if (override) return override;
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    return null;
  }
  return null;
}

function safeClip(text: string | null | undefined, maxChars: number): string {
  if (!text) return '';
  const cleaned = redactPotentialSecrets(String(text)).trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trim()}…`;
}

function safeClipOrNull(text: string | null | undefined, maxChars: number): string | null {
  const clipped = safeClip(text, maxChars);
  return clipped.length > 0 ? clipped : null;
}

function deriveOverallFromRunStatus(status: RunRecord['status']): {
  verdict: LeadRunReport['overallVerdict'];
  label: string;
} {
  switch (status) {
    case 'COMPLETED':
      return { verdict: 'all_succeeded', label: 'Completed' };
    case 'PARTIAL':
      return { verdict: 'partial', label: 'Completed with issues' };
    case 'FAILED':
      return { verdict: 'failed', label: 'Run failed' };
    case 'CANCELLED':
      return { verdict: 'cancelled', label: 'Run cancelled' };
    default:
      return { verdict: 'in_progress', label: 'In progress' };
  }
}

export function buildTeamRunHistoryEntry(
  snapshot: MultiAgentRunSnapshot,
  projectName?: string | null,
  nowMs = Date.now(),
): TeamRunHistoryEntry {
  const report = buildLeadRunReport(snapshot, nowMs);
  const fullMarkdown = redactPotentialSecrets(formatLeadRunReportMarkdown(snapshot, report));
  const assignedAgents = report.agents.filter((a) => a.taskCount > 0);

  return {
    runId: snapshot.run.id,
    userRequest: safeClip(snapshot.run.userRequest, 420) || 'Team AI Run',
    projectId: snapshot.run.projectId ?? null,
    projectName: safeClipOrNull(projectName, 120),
    agentMode: snapshot.run.agentMode ?? 'multi',
    status: snapshot.run.status,
    overallVerdict: report.overallVerdict,
    overallLabel: report.overallLabel,
    assignedAgentsCount: report.assignedAgentsCount,
    succeededAgentsCount: report.succeededAgentsCount,
    failedAgentsCount: report.failedAgentsCount,
    totalTasks: report.totalTasks,
    completedTasks: report.completedTasks,
    failedTasks: report.failedTasks,
    totalEvidenceCount: report.totalEvidenceCount,
    formattedTotalActive: report.formattedTotalActive,
    formattedTotalElapsed: report.formattedTotalElapsed,
    finalSummary: safeClipOrNull(snapshot.run.finalSummary, MAX_SYNTHESIS_CHARS),
    agents: assignedAgents.map((agent) => ({
      agentId: agent.agentId,
      displayName: agent.displayName,
      verdict: agent.verdict,
      verdictLabel: agent.verdictLabel,
      taskCount: agent.taskCount,
      completedCount: agent.completedCount,
      failedCount: agent.failedCount,
      formattedDuration: agent.formattedDuration,
      tasks: agent.tasks.slice(0, MAX_TASKS_PER_AGENT).map((task) => ({
        taskId: task.taskId,
        title: safeClip(task.title, 180),
        objective: safeClip(task.objective, 320),
        status: task.status,
        formattedDuration: task.formattedDuration,
        attemptCount: task.attemptCount,
        outputSummary: safeClipOrNull(task.outputSummary, 480),
        lastError: safeClipOrNull(task.lastError, 320),
        evidenceCount: task.evidenceCount,
      })),
      highlights: agent.highlights.slice(0, 6).map((h) => safeClip(h, 300)).filter(Boolean),
      evidenceItems: agent.evidenceItems.slice(0, MAX_EVIDENCE_PER_AGENT).map((ev) => ({
        id: ev.id,
        evidenceType: ev.evidenceType,
        sourceTool: ev.sourceTool ?? null,
        summary: safeClip(ev.summary, 280),
        confidence: ev.confidence ?? null,
      })),
      errors: agent.errors.slice(0, 6).map((err) => safeClip(err, 280)).filter(Boolean),
    })),
    reportMarkdown:
      fullMarkdown.length > MAX_REPORT_MARKDOWN_CHARS
        ? `${fullMarkdown.slice(0, MAX_REPORT_MARKDOWN_CHARS)}\n… [report truncated for local storage]`
        : fullMarkdown,
    hasFullReport: true,
    createdAt: snapshot.run.createdAt,
    updatedAt: snapshot.run.updatedAt,
    completedAt: snapshot.run.completedAt ?? null,
    cachedAtEpochMs: nowMs,
  };
}

export function buildTeamRunHistoryStubFromRecord(
  run: RunRecord,
  projectName?: string | null,
  nowMs = Date.now(),
): TeamRunHistoryEntry {
  const overall = deriveOverallFromRunStatus(run.status);
  return {
    runId: run.id,
    userRequest: safeClip(run.userRequest, 420) || 'Team AI Run',
    projectId: run.projectId ?? null,
    projectName: safeClipOrNull(projectName, 120),
    agentMode: run.agentMode ?? 'multi',
    status: run.status,
    overallVerdict: overall.verdict,
    overallLabel: overall.label,
    assignedAgentsCount: 0,
    succeededAgentsCount: 0,
    failedAgentsCount: 0,
    totalTasks: 0,
    completedTasks: 0,
    failedTasks: 0,
    totalEvidenceCount: 0,
    formattedTotalActive: '0s',
    formattedTotalElapsed: '0s',
    finalSummary: safeClipOrNull(run.finalSummary, MAX_SYNTHESIS_CHARS),
    agents: [],
    reportMarkdown: run.finalSummary
      ? `## Team Run Summary\n\n**Goal:** ${safeClip(run.userRequest, 420)}\n\n${safeClip(run.finalSummary, MAX_SYNTHESIS_CHARS)}`
      : '',
    hasFullReport: false,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    completedAt: run.completedAt ?? null,
    cachedAtEpochMs: nowMs,
  };
}

function isValidEntry(value: unknown): value is TeamRunHistoryEntry {
  if (!value || typeof value !== 'object') return false;
  const e = value as Partial<TeamRunHistoryEntry>;
  return typeof e.runId === 'string' && e.runId.length > 0 && typeof e.userRequest === 'string';
}

function sortByRecency(entries: TeamRunHistoryEntry[]): TeamRunHistoryEntry[] {
  return [...entries].sort((a, b) => {
    const tA = Date.parse(a.updatedAt || a.createdAt) || a.cachedAtEpochMs || 0;
    const tB = Date.parse(b.updatedAt || b.createdAt) || b.cachedAtEpochMs || 0;
    return tB - tA;
  });
}

export function loadTeamRunHistory(storageOverride?: StorageLike): TeamRunHistoryEntry[] {
  const storage = getStorage(storageOverride);
  if (!storage) return [];
  try {
    const raw = storage.getItem(TEAM_RUN_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return sortByRecency(parsed.filter(isValidEntry)).slice(0, MAX_SAVED_TEAM_RUNS);
  } catch {
    return [];
  }
}

export function saveTeamRunHistory(
  entries: TeamRunHistoryEntry[],
  storageOverride?: StorageLike,
): boolean {
  const storage = getStorage(storageOverride);
  if (!storage) return false;
  const sorted = sortByRecency(entries).slice(0, MAX_SAVED_TEAM_RUNS);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const payload =
        attempt === 0
          ? sorted
          : attempt === 1
            ? sorted.map((e, idx) => (idx < 8 ? e : { ...e, reportMarkdown: '' }))
            : sorted.slice(0, 12).map((e) => ({ ...e, reportMarkdown: '' }));
      storage.setItem(TEAM_RUN_HISTORY_STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch {
      // Retry with tighter payload if storage quota is tight
    }
  }
  return false;
}

export function upsertTeamRunHistory(
  snapshot: MultiAgentRunSnapshot,
  projectName?: string | null,
  nowMs = Date.now(),
  storageOverride?: StorageLike,
): TeamRunHistoryEntry[] {
  const existing = loadTeamRunHistory(storageOverride);
  const prev = existing.find((e) => e.runId === snapshot.run.id);
  const entry = buildTeamRunHistoryEntry(
    snapshot,
    projectName ?? prev?.projectName ?? null,
    nowMs,
  );
  const next = sortByRecency([entry, ...existing.filter((e) => e.runId !== entry.runId)]).slice(
    0,
    MAX_SAVED_TEAM_RUNS,
  );
  saveTeamRunHistory(next, storageOverride);
  return next;
}

export function upsertTeamRunHistoryStubs(
  runs: RunRecord[],
  projectNameById?: Record<string, string>,
  storageOverride?: StorageLike,
): TeamRunHistoryEntry[] {
  const existing = loadTeamRunHistory(storageOverride);
  const byId = new Map<string, TeamRunHistoryEntry>();
  for (const item of existing) {
    byId.set(item.runId, item);
  }
  for (const run of runs) {
    const projectName = run.projectId && projectNameById ? projectNameById[run.projectId] ?? null : null;
    const prev = byId.get(run.id);
    if (prev && prev.hasFullReport) {
      // Keep full per-agent task/evidence report intact while refreshing status/summary metadata
      byId.set(run.id, {
        ...prev,
        status: run.status,
        userRequest: safeClip(run.userRequest, 420) || prev.userRequest,
        projectName: prev.projectName ?? safeClipOrNull(projectName, 120),
        finalSummary: safeClipOrNull(run.finalSummary, MAX_SYNTHESIS_CHARS) ?? prev.finalSummary,
        updatedAt: run.updatedAt || prev.updatedAt,
        completedAt: run.completedAt ?? prev.completedAt,
      });
    } else {
      byId.set(run.id, buildTeamRunHistoryStubFromRecord(run, projectName));
    }
  }
  const next = sortByRecency(Array.from(byId.values())).slice(0, MAX_SAVED_TEAM_RUNS);
  saveTeamRunHistory(next, storageOverride);
  return next;
}

export function getTeamRunHistoryEntry(
  runId: string,
  storageOverride?: StorageLike,
): TeamRunHistoryEntry | null {
  return loadTeamRunHistory(storageOverride).find((e) => e.runId === runId) ?? null;
}

export function deleteTeamRunHistory(
  runId: string,
  storageOverride?: StorageLike,
): TeamRunHistoryEntry[] {
  const next = loadTeamRunHistory(storageOverride).filter((e) => e.runId !== runId);
  saveTeamRunHistory(next, storageOverride);
  return next;
}

export function clearTeamRunHistory(storageOverride?: StorageLike): void {
  const storage = getStorage(storageOverride);
  if (!storage) return;
  try {
    storage.removeItem(TEAM_RUN_HISTORY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function buildTeamHistoryMemoryContext(params: {
  entries: TeamRunHistoryEntry[];
  activeProjectId?: string | null;
  maxChars?: number;
}): {
  runCount: number;
  taskCount: number;
  contextText: string;
} {
  const { entries, activeProjectId = null, maxChars = 2200 } = params;
  if (!entries || entries.length === 0) {
    return { runCount: 0, taskCount: 0, contextText: '' };
  }

  // Prioritize runs matching the active project first, then most recent overall
  const ordered = [...entries].sort((a, b) => {
    const aMatch = activeProjectId && a.projectId === activeProjectId ? 1 : 0;
    const bMatch = activeProjectId && b.projectId === activeProjectId ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    const tA = Date.parse(a.updatedAt || a.createdAt) || a.cachedAtEpochMs || 0;
    const tB = Date.parse(b.updatedAt || b.createdAt) || b.cachedAtEpochMs || 0;
    return tB - tA;
  });

  const totalTasksAcrossRuns = entries.reduce((sum, e) => sum + e.totalTasks, 0);
  const lines: string[] = [
    'Recent Team AI Runs (separate Team history — call `list_team_runs` or `get_team_run_report` for full task outputs, evidence, and reports):',
  ];

  let includedRuns = 0;
  for (const run of ordered.slice(0, 5)) {
    const projectLabel = run.projectName ? ` [${run.projectName}]` : '';
    const agentSummary =
      run.agents.length > 0
        ? run.agents
            .map(
              (a) =>
                `${a.displayName}: ${a.verdictLabel} (${a.completedCount}/${a.taskCount} tasks, ${a.formattedDuration})`,
            )
            .join('; ')
        : run.hasFullReport
          ? 'No agent tasks recorded'
          : 'Summary cached (open run or call get_team_run_report for full task details)';
    const entryLines = [
      `- Run ${run.runId}${projectLabel} — ${run.status} (${run.overallLabel}, ${run.formattedTotalActive} active, ${run.completedTasks}/${run.totalTasks} tasks, ${run.totalEvidenceCount} evidence)`,
      `  Goal: "${safeClip(run.userRequest, 180)}"`,
      `  Agents: ${agentSummary}`,
    ];
    if (run.agents.length > 0) {
      const taskTitles = run.agents
        .flatMap((a) => a.tasks.map((t) => `[${a.displayName}] ${t.title} (${t.status})`))
        .slice(0, 8);
      if (taskTitles.length > 0) {
        entryLines.push(`  Tasks: ${taskTitles.join(' | ')}`);
      }
    }
    if (run.finalSummary) {
      entryLines.push(`  Summary: ${safeClip(run.finalSummary, 240)}`);
    }

    const candidate = `${lines.join('\n')}\n${entryLines.join('\n')}`;
    if (candidate.length > maxChars && includedRuns > 0) {
      lines.push(`- …and ${ordered.length - includedRuns} more run(s). Call list_team_runs for all.`);
      break;
    }
    lines.push(...entryLines);
    includedRuns += 1;
  }

  return {
    runCount: entries.length,
    taskCount: totalTasksAcrossRuns,
    contextText: lines.join('\n').slice(0, maxChars),
  };
}

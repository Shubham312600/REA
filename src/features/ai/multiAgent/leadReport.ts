import { getAgentDefinition } from './agentRegistry.ts';
import { formatDuration } from './timeTracker.ts';
import { isTerminalRunStatus } from './stateMachine.ts';
import { redactPotentialSecrets } from '../reaAgentTools.ts';
import type { MultiAgentRunSnapshot } from './multiAgentClient.ts';
import {
  CORE_AGENT_IDS,
  type AgentId,
  type AgentMessage,
  type EvidenceRecord,
  type TaskRecord,
} from './types.ts';

export type AgentReportVerdict =
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'running'
  | 'pending'
  | 'not_assigned';

export interface AgentTaskReport {
  taskId: string;
  title: string;
  objective: string;
  status: TaskRecord['status'];
  activeDurationMs: number;
  formattedDuration: string;
  attemptCount: number;
  lastError: string | null;
  outputSummary: string | null;
  evidenceCount: number;
}

export interface AgentReportEntry {
  agentId: AgentId;
  displayName: string;
  verdict: AgentReportVerdict;
  verdictLabel: string;
  taskCount: number;
  completedCount: number;
  failedCount: number;
  cancelledCount: number;
  totalActiveMs: number;
  formattedDuration: string;
  tasks: AgentTaskReport[];
  highlights: string[];
  evidenceItems: Array<{
    id: string;
    evidenceType: EvidenceRecord['evidenceType'];
    sourceTool: string | null;
    summary: string;
    confidence: string | null;
  }>;
  errors: string[];
}

export interface LeadRunReport {
  runId: string;
  userRequest: string;
  runStatus: MultiAgentRunSnapshot['run']['status'];
  isTerminal: boolean;
  overallVerdict: 'all_succeeded' | 'partial' | 'failed' | 'cancelled' | 'in_progress';
  overallLabel: string;
  assignedAgentsCount: number;
  succeededAgentsCount: number;
  failedAgentsCount: number;
  partialAgentsCount: number;
  totalTasks: number;
  completedTasks: number;
  failedTasks: number;
  totalActiveMs: number;
  totalElapsedMs: number;
  formattedTotalActive: string;
  formattedTotalElapsed: string;
  totalEvidenceCount: number;
  agents: AgentReportEntry[];
}

function extractMessageText(msg: AgentMessage): string | null {
  const payload = msg.payload ?? {};
  const candidateKeys = ['summary', 'message', 'reason', 'error', 'result', 'conclusion'];
  for (const key of candidateKeys) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return redactPotentialSecrets(val.trim());
    }
  }
  return null;
}

function computeAgentVerdict(tasks: TaskRecord[]): {
  verdict: AgentReportVerdict;
  label: string;
} {
  if (tasks.length === 0) {
    return { verdict: 'not_assigned', label: 'Not assigned' };
  }
  const completed = tasks.filter((t) => t.status === 'COMPLETED').length;
  const failed = tasks.filter((t) => t.status === 'FAILED').length;
  const cancelled = tasks.filter((t) => t.status === 'CANCELLED').length;
  const running = tasks.filter((t) => t.status === 'RUNNING').length;
  const waiting = tasks.filter(
    (t) =>
      t.status === 'READY' ||
      t.status === 'QUEUED' ||
      t.status === 'ASSIGNED' ||
      t.status === 'WAITING_FOR_APPROVAL' ||
      t.status === 'WAITING_FOR_AGENT' ||
      t.status === 'REVIEW_REQUIRED' ||
      t.status === 'TEST_REQUIRED' ||
      t.status === 'BLOCKED',
  ).length;

  if (running > 0) return { verdict: 'running', label: 'In progress' };
  if (completed === tasks.length) return { verdict: 'succeeded', label: 'Completed successfully' };
  if (failed > 0 && completed === 0 && waiting === 0) {
    return { verdict: 'failed', label: 'Failed' };
  }
  if (cancelled === tasks.length) return { verdict: 'cancelled', label: 'Cancelled' };
  if (waiting > 0 && completed === 0 && failed === 0) {
    return { verdict: 'pending', label: 'Queued / waiting' };
  }
  if (failed > 0 || cancelled > 0 || waiting > 0) {
    return { verdict: 'partial', label: 'Partially completed' };
  }
  return { verdict: 'pending', label: 'Pending' };
}

function computeOverallVerdict(
  snapshot: MultiAgentRunSnapshot,
  agents: AgentReportEntry[],
): { verdict: LeadRunReport['overallVerdict']; label: string } {
  const isTerminal = isTerminalRunStatus(snapshot.run.status);
  if (!isTerminal) {
    return { verdict: 'in_progress', label: 'In progress' };
  }
  if (snapshot.run.status === 'CANCELLED') {
    return { verdict: 'cancelled', label: 'Run cancelled' };
  }
  const assigned = agents.filter((a) => a.taskCount > 0);
  if (snapshot.run.status === 'FAILED') {
    return { verdict: 'failed', label: 'Run failed' };
  }
  if (
    assigned.length > 0 &&
    assigned.every((a) => a.verdict === 'failed')
  ) {
    return { verdict: 'failed', label: 'All assigned agents failed' };
  }
  if (
    snapshot.run.status === 'PARTIAL' ||
    assigned.some((a) => a.verdict === 'failed' || a.verdict === 'partial' || a.verdict === 'cancelled')
  ) {
    return { verdict: 'partial', label: 'Completed with issues' };
  }
  return { verdict: 'all_succeeded', label: 'All agents completed successfully' };
}

export function buildLeadRunReport(
  snapshot: MultiAgentRunSnapshot,
  nowMs: number = Date.now(),
): LeadRunReport {
  const tasks = snapshot.tasks ?? [];
  const messages = snapshot.messages ?? [];
  const evidence = snapshot.evidence ?? [];

  const agents: AgentReportEntry[] = CORE_AGENT_IDS.map((agentId) => {
    const def = getAgentDefinition(agentId);
    const agentTasks = tasks.filter((t) => t.assignedAgent === agentId);
    const agentEvidence = evidence.filter((e) => e.agentId === agentId);
    const agentMessages = messages.filter((m) => m.fromAgent === agentId);

    const { verdict, label } = computeAgentVerdict(agentTasks);

    const taskReports: AgentTaskReport[] = agentTasks.map((task) => {
      const taskEv = agentEvidence.filter(
        (e) => e.taskId === task.taskId || task.outputEvidenceIds.includes(e.id),
      );
      const taskMsgs = agentMessages
        .filter((m) => m.payload?.['taskId'] === task.taskId)
        .map(extractMessageText)
        .filter((s): s is string => Boolean(s));

      const rawOutput =
        taskMsgs[taskMsgs.length - 1] ??
        (taskEv.length > 0 ? redactPotentialSecrets(taskEv[taskEv.length - 1]!.summary) : null);

      const startedMs = task.timing.startedAt ? Date.parse(task.timing.startedAt) : NaN;
      const liveDelta =
        task.status === 'RUNNING' && Number.isFinite(startedMs)
          ? Math.max(0, nowMs - startedMs - task.timing.pausedDurationMs)
          : 0;
      const activeMs = Math.max(task.timing.activeDurationMs, liveDelta);

      return {
        taskId: task.taskId,
        title: task.title,
        objective: task.objective,
        status: task.status,
        activeDurationMs: activeMs,
        formattedDuration: formatDuration(activeMs),
        attemptCount: task.attemptCount,
        lastError: task.lastError ? redactPotentialSecrets(task.lastError) : null,
        outputSummary: rawOutput ? rawOutput.slice(0, 600) : null,
        evidenceCount: taskEv.length,
      };
    });

    const totalActiveMs = taskReports.reduce((sum, t) => sum + t.activeDurationMs, 0);
    const completedCount = agentTasks.filter((t) => t.status === 'COMPLETED').length;
    const failedCount = agentTasks.filter((t) => t.status === 'FAILED').length;
    const cancelledCount = agentTasks.filter((t) => t.status === 'CANCELLED').length;

    const highlightsSet = new Set<string>();
    for (const msg of agentMessages.slice(-4)) {
      const text = extractMessageText(msg);
      if (text) highlightsSet.add(text.slice(0, 260));
    }
    if (highlightsSet.size === 0) {
      for (const ev of agentEvidence.slice(-3)) {
        highlightsSet.add(redactPotentialSecrets(ev.summary).slice(0, 260));
      }
    }

    const errors = taskReports
      .map((t) => t.lastError)
      .filter((err): err is string => Boolean(err));

    return {
      agentId,
      displayName: def.displayName,
      verdict,
      verdictLabel: label,
      taskCount: agentTasks.length,
      completedCount,
      failedCount,
      cancelledCount,
      totalActiveMs,
      formattedDuration: formatDuration(totalActiveMs),
      tasks: taskReports,
      highlights: Array.from(highlightsSet).slice(0, 4),
      evidenceItems: agentEvidence.slice(-8).map((ev) => ({
        id: ev.id,
        evidenceType: ev.evidenceType,
        sourceTool: ev.sourceTool,
        summary: redactPotentialSecrets(ev.summary).slice(0, 260),
        confidence: ev.confidence ?? null,
      })),
      errors,
    };
  });

  const assignedAgents = agents.filter((a) => a.taskCount > 0);
  const { verdict: overallVerdict, label: overallLabel } = computeOverallVerdict(snapshot, agents);

  const totalActiveMs = agents.reduce((sum, a) => sum + a.totalActiveMs, 0);
  const createdMs = Date.parse(snapshot.run.createdAt);
  const endedMs = snapshot.run.completedAt
    ? Date.parse(snapshot.run.completedAt)
    : snapshot.run.timing?.completedAt
      ? Date.parse(snapshot.run.timing.completedAt)
      : nowMs;
  const elapsedFallback =
    Number.isFinite(createdMs) && Number.isFinite(endedMs) ? Math.max(0, endedMs - createdMs) : 0;
  const totalElapsedMs = Math.max(snapshot.run.timing?.totalElapsedMs ?? 0, elapsedFallback);

  return {
    runId: snapshot.run.id,
    userRequest: redactPotentialSecrets(snapshot.run.userRequest || 'Multi-agent team run'),
    runStatus: snapshot.run.status,
    isTerminal: isTerminalRunStatus(snapshot.run.status),
    overallVerdict,
    overallLabel,
    assignedAgentsCount: assignedAgents.length,
    succeededAgentsCount: assignedAgents.filter((a) => a.verdict === 'succeeded').length,
    failedAgentsCount: assignedAgents.filter((a) => a.verdict === 'failed').length,
    partialAgentsCount: assignedAgents.filter((a) => a.verdict === 'partial').length,
    totalTasks: tasks.length,
    completedTasks: tasks.filter((t) => t.status === 'COMPLETED').length,
    failedTasks: tasks.filter((t) => t.status === 'FAILED').length,
    totalActiveMs,
    totalElapsedMs,
    formattedTotalActive: formatDuration(totalActiveMs),
    formattedTotalElapsed: formatDuration(totalElapsedMs),
    totalEvidenceCount: evidence.length,
    agents,
  };
}

export function formatLeadRunReportMarkdown(
  snapshot: MultiAgentRunSnapshot,
  report: LeadRunReport,
): string {
  const lines: string[] = [
    `## Lead AI Team Report — ${report.overallLabel}`,
    `**Goal:** ${report.userRequest}`,
    `**Run status:** \`${report.runStatus}\` · **Wall time:** ${report.formattedTotalElapsed} · **Active agent work:** ${report.formattedTotalActive} · **Tasks:** ${report.completedTasks}/${report.totalTasks} completed`,
    '',
    '### Per-Agent Breakdown',
  ];

  for (const agent of report.agents) {
    const marker =
      agent.verdict === 'succeeded'
        ? '[OK]'
        : agent.verdict === 'failed'
          ? '[FAILED]'
          : agent.verdict === 'partial'
            ? '[PARTIAL]'
            : agent.verdict === 'cancelled'
              ? '[CANCELLED]'
              : agent.verdict === 'running'
                ? '[RUNNING]'
                : '[--]';
    if (agent.taskCount === 0) {
      lines.push(`- ${marker} **${agent.displayName}:** Not assigned to this run`);
      continue;
    }
    lines.push(
      `- ${marker} **${agent.displayName}** — ${agent.verdictLabel} (${agent.completedCount}/${agent.taskCount} tasks, ${agent.formattedDuration}, ${agent.evidenceItems.length} evidence)`,
    );
    for (const task of agent.tasks) {
      lines.push(`  - Task: *${task.title}* (\`${task.status}\`, ${task.formattedDuration})`);
      if (task.lastError) {
        lines.push(`    - Error: ${task.lastError}`);
      } else if (task.outputSummary) {
        lines.push(`    - Summary: ${task.outputSummary.slice(0, 220)}`);
      }
    }
  }

  if (snapshot.run.finalSummary) {
    lines.push('', '### Coordinator Synthesis', snapshot.run.finalSummary);
  }

  return lines.join('\n');
}

export const LEAD_FOLLOW_UP_CONTEXT_MAX_CHARS = 3800;

export function buildLeadFollowUpContext(
  snapshot: MultiAgentRunSnapshot,
  report: LeadRunReport,
): string {
  const parts: string[] = [
    'You are Lead AI (the main coordinator who distributed work across the 5-agent REA team).',
    'Answer the user accurately using the recorded team run report below. Do NOT claim any agent performed work not listed here. If asked to inspect or verify the APK further, use available REA tools.',
    `Run ID: ${report.runId} | Status: ${report.runStatus} (${report.overallLabel}) | Wall time: ${report.formattedTotalElapsed} | Active: ${report.formattedTotalActive} | Tasks: ${report.completedTasks}/${report.totalTasks}`,
    `Original Goal: ${report.userRequest.slice(0, 320)}`,
    'Per-Agent Status:',
  ];

  for (const agent of report.agents) {
    if (agent.taskCount === 0) {
      parts.push(`- ${agent.displayName}: Not assigned`);
      continue;
    }
    const taskBriefs = agent.tasks.slice(0, 3).map((t) => {
      const detail = t.lastError
        ? `ERR=${t.lastError.slice(0, 140)}`
        : t.outputSummary
          ? `OUT=${t.outputSummary.slice(0, 180)}`
          : '';
      return `"${t.title.slice(0, 80)}" [${t.status}, ${t.formattedDuration}]${detail ? ` ${detail}` : ''}`;
    });
    parts.push(
      `- ${agent.displayName}: ${agent.verdictLabel} (${agent.completedCount}/${agent.taskCount}, ${agent.formattedDuration}, ev=${agent.evidenceItems.length}) :: ${taskBriefs.join(' | ')}`,
    );
  }

  const recentEvidence = (snapshot.evidence ?? []).slice(-6);
  if (recentEvidence.length > 0) {
    parts.push('Key Evidence:');
    for (const ev of recentEvidence) {
      parts.push(
        `- [${ev.agentId}/${ev.evidenceType}] ${redactPotentialSecrets(ev.summary).slice(0, 160)}`,
      );
    }
  }

  if (snapshot.run.finalSummary) {
    parts.push(
      `Run Final Summary:\n${redactPotentialSecrets(snapshot.run.finalSummary).slice(0, 700)}`,
    );
  }

  return redactPotentialSecrets(parts.join('\n')).slice(0, LEAD_FOLLOW_UP_CONTEXT_MAX_CHARS);
}

export function buildLeadStarterPrompts(report: LeadRunReport): string[] {
  const prompts: string[] = [
    'Give me a detailed report on each AI and whether its work succeeded.',
  ];
  if (report.failedTasks > 0 || report.partialAgentsCount > 0) {
    prompts.push('Which AI had errors or incomplete work, and how do we fix it?');
  }
  const dev = report.agents.find((a) => a.agentId === 'developer' && a.taskCount > 0);
  if (dev) {
    prompts.push('Explain Developer AI findings in simple terms.');
  }
  const reviewer = report.agents.find((a) => a.agentId === 'reviewer' && a.taskCount > 0);
  if (reviewer) {
    prompts.push('What did Reviewer AI verify or flag?');
  }
  prompts.push('Based on all agents, what should I check or do next?');
  return prompts.slice(0, 4);
}

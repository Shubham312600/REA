import { redactPotentialSecrets } from '../reaAgentTools.ts';
import type { StatusTone } from './controlRoomView.ts';
import type { PendingClientToolRequestClient } from './multiAgentClient.ts';
import { formatDuration } from './timeTracker.ts';
import type {
  AgentEventRecord,
  AgentId,
  AgentMessage,
  ApprovalRecord,
  EvidenceRecord,
  TaskRecord,
} from './types.ts';

export type AgentActivityFilter = 'all' | 'code_tools' | 'thinking' | 'messages';

export type AgentActivityKind =
  | 'live_tool'
  | 'turn_start'
  | 'thought'
  | 'tool_call'
  | 'tool_result'
  | 'code_output'
  | 'evidence'
  | 'message'
  | 'approval'
  | 'lifecycle'
  | 'error';

export interface AgentActivityEntry {
  id: string;
  kind: AgentActivityKind;
  agentId: AgentId;
  taskId: string | null;
  timestamp: string;
  title: string;
  subtitle: string | null;
  code: string | null;
  codeLabel: string | null;
  tone: StatusTone;
  isLive?: boolean;
  isMarkdown?: boolean;
}

const MAX_DISPLAY_CODE_CHARS = 8000;

function formatSafeCode(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const raw =
    typeof value === 'string'
      ? value
      : (() => {
          try {
            return JSON.stringify(value, null, 2);
          } catch {
            return String(value);
          }
        })();
  const trimmed = redactPotentialSecrets(raw).trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_DISPLAY_CODE_CHARS
    ? `${trimmed.slice(0, MAX_DISPLAY_CODE_CHARS)}\n… [truncated ${trimmed.length - MAX_DISPLAY_CODE_CHARS} chars]`
    : trimmed;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function buildAgentActivityEntries(params: {
  agentId: AgentId;
  tasks: readonly TaskRecord[];
  events: readonly AgentEventRecord[];
  messages: readonly AgentMessage[];
  evidence: readonly EvidenceRecord[];
  approvals?: readonly ApprovalRecord[];
  pendingClientTools?: readonly PendingClientToolRequestClient[];
}): AgentActivityEntry[] {
  const {
    agentId,
    tasks,
    events,
    messages,
    evidence,
    approvals = [],
    pendingClientTools = [],
  } = params;

  const taskIds = new Set(tasks.filter((t) => t.assignedAgent === agentId).map((t) => t.taskId));
  const entries: AgentActivityEntry[] = [];
  let hasCodeOutputEventForTask = new Set<string>();

  for (const evt of events) {
    const belongs = evt.agentId === agentId || (evt.taskId !== null && taskIds.has(evt.taskId));
    if (!belongs) continue;
    if (evt.eventType === 'AGENT_CODE_OUTPUT' && evt.taskId) {
      hasCodeOutputEventForTask.add(evt.taskId);
    }
  }

  // 1. Live executing local tool calls (shown prominently while running)
  for (const toolReq of pendingClientTools) {
    if (toolReq.agentId !== agentId) continue;
    entries.push({
      id: `live:${toolReq.requestId}`,
      kind: 'live_tool',
      agentId,
      taskId: toolReq.taskId,
      timestamp: toolReq.createdAt,
      title: `Executing tool: ${toolReq.toolName}`,
      subtitle: 'Live on-device tool call',
      code: formatSafeCode(toolReq.arguments),
      codeLabel: 'arguments.json',
      tone: 'active',
      isLive: true,
    });
  }

  // 2. Recorded run events (turn prompts, reasoning thoughts, tool calls/results, code output, lifecycle)
  for (const evt of events) {
    const belongs = evt.agentId === agentId || (evt.taskId !== null && taskIds.has(evt.taskId));
    if (!belongs) continue;
    const payload = evt.safePayload ?? {};

    switch (evt.eventType) {
      case 'AGENT_TURN_STARTED': {
        const title = asString(payload['title']) ?? 'Agent turn started';
        const model = asString(payload['model']);
        const attempt = typeof payload['attempt'] === 'number' ? `attempt ${payload['attempt']}` : null;
        entries.push({
          id: `evt:${evt.id}`,
          kind: 'turn_start',
          agentId,
          taskId: evt.taskId,
          timestamp: evt.createdAt,
          title: `Started: ${title}`,
          subtitle: [model, attempt].filter(Boolean).join(' · ') || null,
          code: formatSafeCode(payload['promptPreview'] ?? payload['objective']),
          codeLabel: 'context prompt',
          tone: 'active',
        });
        break;
      }
      case 'AGENT_THOUGHT': {
        entries.push({
          id: `evt:${evt.id}`,
          kind: 'thought',
          agentId,
          taskId: evt.taskId,
          timestamp: evt.createdAt,
          title: 'Reasoning thought',
          subtitle: null,
          code: formatSafeCode(payload['text']),
          codeLabel: 'thought',
          tone: 'neutral',
        });
        break;
      }
      case 'AGENT_TOOL_CALL': {
        const toolName = asString(payload['toolName']) ?? 'tool';
        entries.push({
          id: `evt:${evt.id}`,
          kind: 'tool_call',
          agentId,
          taskId: evt.taskId,
          timestamp: evt.createdAt,
          title: `Tool call: ${toolName}`,
          subtitle: null,
          code: formatSafeCode(payload['argumentsPreview']),
          codeLabel: `${toolName}() args`,
          tone: 'active',
        });
        break;
      }
      case 'AGENT_TOOL_RESULT': {
        const toolName = asString(payload['toolName']) ?? 'tool';
        entries.push({
          id: `evt:${evt.id}`,
          kind: 'tool_result',
          agentId,
          taskId: evt.taskId,
          timestamp: evt.createdAt,
          title: `Tool result: ${toolName}`,
          subtitle: null,
          code: formatSafeCode(payload['resultPreview']),
          codeLabel: `${toolName}() output`,
          tone: 'ready',
        });
        break;
      }
      case 'AGENT_CODE_OUTPUT': {
        const durationMs = typeof payload['durationMs'] === 'number' ? formatDuration(payload['durationMs']) : null;
        const model = asString(payload['model']);
        const cred = payload['credentialSource'] === 'role_key' ? 'dedicated key' : payload['credentialSource'] === 'shared_fallback' ? 'shared fallback' : null;
        entries.push({
          id: `evt:${evt.id}`,
          kind: 'code_output',
          agentId,
          taskId: evt.taskId,
          timestamp: evt.createdAt,
          title: `Output: ${asString(payload['title']) ?? 'Response'}`,
          subtitle: [model, durationMs, cred].filter(Boolean).join(' · ') || null,
          code: formatSafeCode(payload['output']),
          codeLabel: 'output',
          tone: 'ready',
          isMarkdown: true,
        });
        break;
      }
      case 'AGENT_QUOTA_PAUSE': {
        const retry = typeof payload['retryAfterSeconds'] === 'number' ? `retry in ~${payload['retryAfterSeconds']}s` : null;
        entries.push({
          id: `evt:${evt.id}`,
          kind: 'error',
          agentId,
          taskId: evt.taskId,
          timestamp: evt.createdAt,
          title: 'Paused for quota / rate limit',
          subtitle: retry,
          code: formatSafeCode(payload['message']),
          codeLabel: 'status',
          tone: 'caution',
        });
        break;
      }
      case 'TASK_FAILED': {
        const durationMs = typeof payload['durationMs'] === 'number' ? formatDuration(payload['durationMs']) : null;
        const code = asString(payload['code']);
        entries.push({
          id: `evt:${evt.id}`,
          kind: 'error',
          agentId,
          taskId: evt.taskId,
          timestamp: evt.createdAt,
          title: 'Task failed',
          subtitle: [code, durationMs].filter(Boolean).join(' · ') || null,
          code: formatSafeCode(payload['error']),
          codeLabel: 'error',
          tone: 'error',
        });
        break;
      }
      case 'TASK_COMPLETED': {
        const activeMs =
          typeof payload['activeDurationMs'] === 'number'
            ? `active ${formatDuration(payload['activeDurationMs'])}`
            : null;
        entries.push({
          id: `evt:${evt.id}`,
          kind: 'lifecycle',
          agentId,
          taskId: evt.taskId,
          timestamp: evt.createdAt,
          title: `Completed: ${asString(payload['title']) ?? 'Task'}`,
          subtitle: activeMs,
          code: null,
          codeLabel: null,
          tone: 'ready',
        });
        break;
      }
      default: {
        // Avoid duplicating TASK_STARTED when AGENT_TURN_STARTED is emitted
        if (evt.eventType === 'TASK_STARTED') break;
        if (evt.agentId === agentId) {
          entries.push({
            id: `evt:${evt.id}`,
            kind: 'lifecycle',
            agentId,
            taskId: evt.taskId,
            timestamp: evt.createdAt,
            title: evt.eventType.replace(/_/g, ' '),
            subtitle: null,
            code: Object.keys(payload).length > 0 ? formatSafeCode(payload) : null,
            codeLabel: 'details',
            tone: 'neutral',
          });
        }
        break;
      }
    }
  }

  // 3. Evidence fallback (also supports older runs created before AGENT_CODE_OUTPUT existed)
  for (const ev of evidence) {
    if (ev.agentId !== agentId) continue;
    const rawPayload = ev.redactedPayload as Record<string, unknown> | null;
    const payloadText = rawPayload && typeof rawPayload['text'] === 'string' ? rawPayload['text'] : null;
    const alreadyHasOutput = ev.taskId !== null && hasCodeOutputEventForTask.has(ev.taskId);
    const bodyCode =
      !alreadyHasOutput && payloadText
        ? formatSafeCode(payloadText)
        : formatSafeCode(ev.redactedPayload);
    if (alreadyHasOutput && ev.sourceTool === null) {
      // Evidence already surfaced cleanly via AGENT_CODE_OUTPUT; keep a compact hash entry
      entries.push({
        id: `ev:${ev.id}`,
        kind: 'evidence',
        agentId,
        taskId: ev.taskId,
        timestamp: ev.createdAt,
        title: `Evidence recorded (${ev.evidenceType})`,
        subtitle: `sha256: ${ev.contentHash.slice(0, 16)}…${ev.confidence ? ` · ${ev.confidence}` : ''}`,
        code: null,
        codeLabel: null,
        tone: 'ready',
      });
    } else {
      entries.push({
        id: `ev:${ev.id}`,
        kind: alreadyHasOutput ? 'evidence' : 'code_output',
        agentId,
        taskId: ev.taskId,
        timestamp: ev.createdAt,
        title: ev.sourceTool ? `Tool evidence: ${ev.sourceTool}` : `Output (${ev.evidenceType})`,
        subtitle: `sha256: ${ev.contentHash.slice(0, 16)}…${ev.confidence ? ` · ${ev.confidence}` : ''}`,
        code: bodyCode ?? formatSafeCode(ev.summary),
        codeLabel: ev.sourceTool ? `${ev.sourceTool} result` : 'output',
        tone: 'ready',
        isMarkdown: !ev.sourceTool,
      });
    }
  }

  // 4. Inter-agent messages sent or received by this AI
  for (const msg of messages) {
    if (msg.fromAgent !== agentId && msg.toAgent !== agentId) continue;
    const direction = msg.fromAgent === agentId ? `→ ${msg.toAgent}` : `← ${msg.fromAgent}`;
    const summaryText =
      typeof msg.payload?.['summary'] === 'string'
        ? msg.payload['summary']
        : null;
    entries.push({
      id: `msg:${msg.messageId}`,
      kind: 'message',
      agentId,
      taskId: msg.taskId,
      timestamp: msg.createdAt,
      title: `Message ${direction} · ${msg.messageType}`,
      subtitle: null,
      code: formatSafeCode(summaryText ?? msg.payload),
      codeLabel: 'message',
      tone: 'neutral',
    });
  }

  // 5. Approval requests initiated by this AI
  for (const appr of approvals) {
    if (appr.requestedByAgent !== agentId) continue;
    entries.push({
      id: `appr:${appr.id}`,
      kind: 'approval',
      agentId,
      taskId: appr.taskId,
      timestamp: appr.createdAt,
      title: `Approval ${appr.status.toLowerCase()}: ${appr.toolName ?? appr.actionType}`,
      subtitle: appr.actionSummary,
      code: appr.argumentsDigest ? `digest: ${appr.argumentsDigest}` : null,
      codeLabel: 'approval digest',
      tone: appr.status === 'PENDING' ? 'caution' : appr.status === 'APPROVED' ? 'ready' : 'error',
    });
  }

  return entries.sort((a, b) => {
    // Live executing tools always pin to the end (bottom of live log)
    if (Boolean(a.isLive) !== Boolean(b.isLive)) return a.isLive ? 1 : -1;
    const ta = Date.parse(a.timestamp);
    const tb = Date.parse(b.timestamp);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
}

export function filterAgentActivityEntries(
  entries: readonly AgentActivityEntry[],
  filter: AgentActivityFilter,
): AgentActivityEntry[] {
  if (filter === 'all') return [...entries];
  if (filter === 'code_tools') {
    return entries.filter(
      (e) =>
        e.kind === 'live_tool' ||
        e.kind === 'tool_call' ||
        e.kind === 'tool_result' ||
        e.kind === 'code_output' ||
        e.kind === 'turn_start' ||
        e.kind === 'error',
    );
  }
  if (filter === 'thinking') {
    return entries.filter((e) => e.kind === 'thought' || e.kind === 'turn_start');
  }
  return entries.filter((e) => e.kind === 'message' || e.kind === 'evidence' || e.kind === 'approval');
}

export function getAgentLivePreviewLine(params: {
  agentId: AgentId;
  tasks: readonly TaskRecord[];
  events: readonly AgentEventRecord[];
  pendingClientTools?: readonly PendingClientToolRequestClient[];
}): string {
  const { agentId, tasks, events, pendingClientTools = [] } = params;
  const liveTool = pendingClientTools.find((t) => t.agentId === agentId);
  if (liveTool) return `Running ${liveTool.toolName}()…`;

  const runningTask = tasks.find((t) => t.assignedAgent === agentId && t.status === 'RUNNING');
  if (runningTask) return `Active: ${runningTask.title}`;

  for (let i = events.length - 1; i >= 0; i -= 1) {
    const evt = events[i]!;
    if (evt.agentId !== agentId) continue;
    if (evt.eventType === 'AGENT_TOOL_CALL') {
      const name = asString(evt.safePayload?.['toolName']) ?? 'tool';
      return `Last tool: ${name}()`;
    }
    if (evt.eventType === 'AGENT_CODE_OUTPUT') {
      return `Output ready · tap to inspect`;
    }
    if (evt.eventType === 'TASK_FAILED') {
      return `Failed · tap to inspect error`;
    }
  }
  return 'Tap to view live code & activity';
}

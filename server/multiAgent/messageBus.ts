import {
  DEFAULT_RUN_BUDGET,
  validateAgentMessage,
  type AgentId,
  type AgentMessage,
  type MessageType,
} from '../../src/features/ai/multiAgent/index.ts';
import { redactForPersistence, type MultiAgentStore } from './store/index.ts';

export interface PublishMessageInput {
  runId: string;
  taskId: string | null;
  fromAgent: AgentId | string;
  toAgent: AgentId | string;
  messageType: MessageType | string;
  payload: Record<string, unknown>;
  correlationId?: string;
  maxMessagesPerRun?: number;
  maxPayloadBytes?: number;
  nowIso?: string;
}

export type PublishMessageResult =
  | { ok: true; message: AgentMessage }
  | { ok: false; errors: string[] };

export class AgentMessageBus {
  private seq = 0;

  constructor(private readonly store: MultiAgentStore) {}

  async publish(input: PublishMessageInput): Promise<PublishMessageResult> {
    const run = await this.store.getRun(input.runId);
    if (!run) {
      return { ok: false, errors: [`Run "${input.runId}" not found.`] };
    }

    if (input.taskId !== null) {
      const task = await this.store.getTask(input.runId, input.taskId);
      if (!task) {
        return {
          ok: false,
          errors: [`Task "${input.taskId}" does not belong to run "${input.runId}".`],
        };
      }
    }

    const maxMessages = input.maxMessagesPerRun ?? run.budget.maxMessagesPerRun ?? DEFAULT_RUN_BUDGET.maxMessagesPerRun;
    const existing = await this.store.listMessages(input.runId, maxMessages + 1);
    if (existing.length >= maxMessages) {
      return {
        ok: false,
        errors: [`Run "${input.runId}" reached message limit (${maxMessages}).`],
      };
    }

    this.seq += 1;
    const nowIso = input.nowIso ?? new Date().toISOString();
    const candidate = {
      messageId: `msg_${Date.now()}_${this.seq}`,
      runId: input.runId,
      taskId: input.taskId,
      fromAgent: input.fromAgent,
      toAgent: input.toAgent,
      messageType: input.messageType,
      createdAt: nowIso,
      correlationId: input.correlationId,
      payload: redactForPersistence(input.payload),
    };

    const validated = validateAgentMessage(candidate, {
      expectedRunId: input.runId,
      maxPayloadBytes: input.maxPayloadBytes ?? run.budget.maxMessagePayloadBytes,
    });
    if (!validated.ok) {
      return { ok: false, errors: validated.errors };
    }

    const stored = await this.store.appendMessage(validated.value);
    await this.store.appendEvent({
      id: `evt_msg_${Date.now()}_${this.seq}`,
      runId: stored.runId,
      taskId: stored.taskId,
      agentId: stored.fromAgent,
      eventType: 'MESSAGE_SENT',
      safePayload: {
        messageId: stored.messageId,
        fromAgent: stored.fromAgent,
        toAgent: stored.toAgent,
        messageType: stored.messageType,
      },
      createdAt: nowIso,
    });

    return { ok: true, message: stored };
  }

  async getInbox(
    runId: string,
    recipient: AgentId,
    opts?: { taskId?: string | null; limit?: number },
  ): Promise<AgentMessage[]> {
    const all = await this.store.listMessages(runId, 500);
    const filtered = all.filter((m) => {
      if (m.toAgent !== recipient) return false;
      if (opts?.taskId !== undefined && m.taskId !== opts.taskId) return false;
      return true;
    });
    const limit = Math.max(1, Math.min(200, opts?.limit ?? 50));
    return filtered.slice(-limit);
  }

  async getThread(runId: string, correlationId: string): Promise<AgentMessage[]> {
    const all = await this.store.listMessages(runId, 500);
    return all.filter((m) => m.correlationId === correlationId);
  }

  async listByRun(runId: string, limit = 200): Promise<AgentMessage[]> {
    return this.store.listMessages(runId, limit);
  }
}

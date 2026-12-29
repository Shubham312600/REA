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

  private readonly anyToAnyMessages: Array<{
    messageId: string;
    schemaVersion: number;
    ownerId: string;
    projectId: string | null;
    runId: string | null;
    taskId: string | null;
    fromIdentity: string;
    toIdentity: string;
    messageType: string;
    correlationId: string | null;
    idempotencyKey: string | null;
    payload: Record<string, unknown>;
    createdAt: string;
  }> = [];
  private readonly anyToAnyIdempotency = new Map<string, string>();

  /**
   * Permission-scoped universal any-to-any messaging across core agents,
   * specialist role profiles, floating workers, and swarm coordinators
   * (Spec 10.1 & 28.5.2). Does NOT grant extra tool or approval permissions.
   */
  publishAnyToAny(input: {
    ownerId: string;
    projectId?: string | null;
    runId?: string | null;
    taskId?: string | null;
    fromIdentity: string;
    toIdentity: string;
    messageType: string;
    payload: Record<string, unknown>;
    correlationId?: string | null;
    idempotencyKey?: string | null;
    allowCrossOwner?: false;
    senderAllowed?: boolean;
    nowIso?: string;
  }):
    | {
        ok: true;
        deduplicated: boolean;
        message: {
          messageId: string;
          schemaVersion: number;
          ownerId: string;
          projectId: string | null;
          runId: string | null;
          taskId: string | null;
          fromIdentity: string;
          toIdentity: string;
          messageType: string;
          correlationId: string | null;
          idempotencyKey: string | null;
          payload: Record<string, unknown>;
          createdAt: string;
        };
      }
    | { ok: false; code: 'PERMISSION_DENIED' | 'INVALID_MESSAGE'; reason: string } {
    if (input.senderAllowed === false) {
      return {
        ok: false,
        code: 'PERMISSION_DENIED',
        reason: `Sender "${input.fromIdentity}" is not permitted to send "${input.messageType}" to "${input.toIdentity}".`,
      };
    }
    const fromId = input.fromIdentity.trim();
    const toId = input.toIdentity.trim();
    if (!fromId || !toId || !input.messageType.trim()) {
      return {
        ok: false,
        code: 'INVALID_MESSAGE',
        reason: 'fromIdentity, toIdentity, and messageType are required.',
      };
    }

    const safeKey = input.idempotencyKey?.trim() || null;
    if (safeKey) {
      const existingId = this.anyToAnyIdempotency.get(`${input.ownerId}::${safeKey}`);
      if (existingId) {
        const existing = this.anyToAnyMessages.find((m) => m.messageId === existingId);
        if (existing) {
          return { ok: true, deduplicated: true, message: { ...existing, payload: { ...existing.payload } } };
        }
      }
    }

    this.seq += 1;
    const message = {
      messageId: `amsg_${Date.now()}_${this.seq}`,
      schemaVersion: 1,
      ownerId: input.ownerId,
      projectId: input.projectId ?? null,
      runId: input.runId ?? null,
      taskId: input.taskId ?? null,
      fromIdentity: fromId.slice(0, 140),
      toIdentity: toId.slice(0, 140),
      messageType: input.messageType.trim().slice(0, 80),
      correlationId: input.correlationId ?? null,
      idempotencyKey: safeKey,
      payload: redactForPersistence(input.payload) as Record<string, unknown>,
      createdAt: input.nowIso ?? new Date().toISOString(),
    };

    this.anyToAnyMessages.push(message);
    if (safeKey) {
      this.anyToAnyIdempotency.set(`${input.ownerId}::${safeKey}`, message.messageId);
    }
    return { ok: true, deduplicated: false, message: { ...message, payload: { ...message.payload } } };
  }

  getAnyToAnyInbox(ownerId: string, recipientIdentity: string, limit = 50) {
    return this.anyToAnyMessages
      .filter((m) => m.ownerId === ownerId && m.toIdentity === recipientIdentity)
      .slice(-Math.max(1, Math.min(200, limit)))
      .map((m) => ({ ...m, payload: { ...m.payload } }));
  }

  listAnyToAnyMessages(input: {
    ownerId: string;
    projectId?: string;
    runId?: string;
    correlationId?: string;
    limit?: number;
  }) {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(input.limit ?? 100)));
    return this.anyToAnyMessages
      .filter((m) => {
        if (m.ownerId !== input.ownerId) return false;
        if (input.projectId && m.projectId !== input.projectId) return false;
        if (input.runId && m.runId !== input.runId) return false;
        if (input.correlationId && m.correlationId !== input.correlationId) return false;
        return true;
      })
      .slice(-safeLimit)
      .map((m) => ({ ...m, payload: { ...m.payload } }));
  }

  listConversations(input: { ownerId: string; projectId: string; limit?: number }) {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 50)));
    const byConv = new Map<
      string,
      {
        conversationId: string;
        projectId: string;
        participants: Set<string>;
        messageCount: number;
        lastMessageAt: string;
        lastSender: string;
        lastMessageType: string;
      }
    >();

    for (const m of this.anyToAnyMessages) {
      if (m.ownerId !== input.ownerId || m.projectId !== input.projectId) continue;
      const convId = m.correlationId || `${m.fromIdentity}::${m.toIdentity}`;
      let entry = byConv.get(convId);
      if (!entry) {
        entry = {
          conversationId: convId,
          projectId: input.projectId,
          participants: new Set<string>(),
          messageCount: 0,
          lastMessageAt: m.createdAt,
          lastSender: m.fromIdentity,
          lastMessageType: m.messageType,
        };
        byConv.set(convId, entry);
      }
      entry.participants.add(m.fromIdentity);
      entry.participants.add(m.toIdentity);
      entry.messageCount += 1;
      if (m.createdAt >= entry.lastMessageAt) {
        entry.lastMessageAt = m.createdAt;
        entry.lastSender = m.fromIdentity;
        entry.lastMessageType = m.messageType;
      }
    }

    return Array.from(byConv.values())
      .map((c) => ({
        conversationId: c.conversationId,
        projectId: c.projectId,
        participants: Array.from(c.participants).sort(),
        messageCount: c.messageCount,
        lastMessageAt: c.lastMessageAt,
        lastSender: c.lastSender,
        lastMessageType: c.lastMessageType,
      }))
      .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
      .slice(0, safeLimit);
  }

  getConversationMessages(ownerId: string, conversationId: string, limit = 100) {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    return this.anyToAnyMessages
      .filter((m) => {
        if (m.ownerId !== ownerId) return false;
        const convId = m.correlationId || `${m.fromIdentity}::${m.toIdentity}`;
        return convId === conversationId;
      })
      .slice(-safeLimit)
      .map((m) => ({ ...m, payload: { ...m.payload } }));
  }
}

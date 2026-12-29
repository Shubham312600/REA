import {
  WORKFORCE_CONTRACT_SCHEMA_VERSION,
  compareEventCursors,
  decodeEventCursor,
  encodeEventCursor,
} from '../../src/features/ai/multiAgent/index.ts';
import { redactForPersistence } from './store/redact.ts';
import type { MultiAgentStore } from './store/types.ts';

export type OutboxDeliveryStatus = 'pending' | 'published' | 'retrying' | 'dead_letter';

export interface OutboxEventRecord {
  eventId: string;
  seq: number;
  cursor: string;
  schemaVersion: number;
  ownerId: string;
  projectId: string | null;
  runId: string | null;
  taskId: string | null;
  eventType: string;
  payload: Record<string, unknown>;
  correlationId: string | null;
  idempotencyKey: string | null;
  deliveryStatus: OutboxDeliveryStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  createdAt: string;
  publishedAt: string | null;
}

export interface MessageReceiptRecord {
  receiptId: string;
  messageId: string;
  ownerId: string;
  recipientId: string;
  deliveryStatus: 'pending' | 'delivered' | 'failed';
  processingStatus: 'pending' | 'processed' | 'failed';
  idempotencyKey: string | null;
  deliveredAt: string | null;
  processedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

/**
 * Transactional-style at-least-once Outbox Publisher with monotonic EventCursor
 * sequencing, idempotency-key deduplication, bounded exponential retry, dead-letter
 * isolation, and separate delivery vs processing acknowledgements (Spec 10.2 & 28.5.2).
 */
export class OutboxPublisher {
  private seq = 0;
  private readonly events: OutboxEventRecord[] = [];
  private readonly idempotencyIndex = new Map<string, string>(); // `${ownerId}::${key}` -> eventId
  private readonly receipts = new Map<string, MessageReceiptRecord>(); // `${ownerId}::${messageId}::${recipientId}`
  private readonly pendingWrites = new Set<Promise<unknown>>();
  private readonly maxRetainedEvents: number;
  private readonly store?: MultiAgentStore;

  constructor(options?: { maxRetainedEvents?: number; store?: MultiAgentStore }) {
    this.maxRetainedEvents = Math.max(100, options?.maxRetainedEvents ?? 10_000);
    this.store = options?.store;
  }

  private trackWrite(promise: Promise<unknown> | undefined): void {
    if (!promise) return;
    const wrapped = promise
      .catch((err) => {
        console.warn(
          'OutboxPublisher persistence error:',
          err instanceof Error ? err.message : String(err),
        );
      })
      .finally(() => {
        this.pendingWrites.delete(wrapped);
      });
    this.pendingWrites.add(wrapped);
  }

  private persistEvent(event: OutboxEventRecord): void {
    if (!this.store) return;
    this.trackWrite(this.store.upsertWorkforceOutboxEvent(this.cloneEvent(event)));
  }

  private persistReceipt(receipt: MessageReceiptRecord): void {
    if (!this.store) return;
    this.trackWrite(this.store.upsertWorkforceMessageReceipt(this.cloneReceipt(receipt)));
  }

  async flushPendingWrites(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.all(Array.from(this.pendingWrites));
  }

  async hydrateFromStore(ownerId?: string): Promise<{ events: number; receipts: number }> {
    if (!this.store) return { events: 0, receipts: 0 };
    const [events, receipts] = await Promise.all([
      this.store.listWorkforceOutboxEvents({
        ownerId,
        limit: this.maxRetainedEvents,
      }),
      this.store.listWorkforceMessageReceipts(ownerId ? { ownerId } : undefined),
    ]);
    this.events.length = 0;
    this.idempotencyIndex.clear();
    let maxSeq = this.seq;
    for (const e of events) {
      const cloned = this.cloneEvent(e);
      this.events.push(cloned);
      if (cloned.seq > maxSeq) maxSeq = cloned.seq;
      if (cloned.idempotencyKey) {
        this.idempotencyIndex.set(`${cloned.ownerId}::${cloned.idempotencyKey}`, cloned.eventId);
      }
    }
    this.seq = maxSeq;
    for (const r of receipts) {
      this.receipts.set(`${r.ownerId}::${r.messageId}::${r.recipientId}`, this.cloneReceipt(r));
    }
    return { events: events.length, receipts: receipts.length };
  }

  private cloneEvent(e: OutboxEventRecord): OutboxEventRecord {
    return { ...e, payload: { ...e.payload } };
  }

  private cloneReceipt(r: MessageReceiptRecord): MessageReceiptRecord {
    return { ...r };
  }

  enqueue(input: {
    ownerId: string;
    projectId?: string | null;
    runId?: string | null;
    taskId?: string | null;
    eventType: string;
    payload: Record<string, unknown>;
    correlationId?: string | null;
    idempotencyKey?: string | null;
    maxAttempts?: number;
    nowIso?: string;
  }): { event: OutboxEventRecord; deduplicated: boolean } {
    const safeKey = input.idempotencyKey?.trim() || null;
    if (safeKey) {
      const idxKey = `${input.ownerId}::${safeKey}`;
      const existingId = this.idempotencyIndex.get(idxKey);
      if (existingId) {
        const existing = this.events.find((e) => e.eventId === existingId);
        if (existing) {
          return { event: this.cloneEvent(existing), deduplicated: true };
        }
      }
    }

    this.seq += 1;
    const nowIso = input.nowIso ?? new Date().toISOString();
    const eventId = `oevt_${this.seq}`;
    const cursor = encodeEventCursor({ seq: this.seq, eventId });
    const record: OutboxEventRecord = {
      eventId,
      seq: this.seq,
      cursor,
      schemaVersion: WORKFORCE_CONTRACT_SCHEMA_VERSION,
      ownerId: input.ownerId,
      projectId: input.projectId ?? null,
      runId: input.runId ?? null,
      taskId: input.taskId ?? null,
      eventType: input.eventType.trim().slice(0, 80),
      payload: redactForPersistence(input.payload) as Record<string, unknown>,
      correlationId: input.correlationId ?? null,
      idempotencyKey: safeKey,
      deliveryStatus: 'pending',
      attempts: 0,
      maxAttempts: Math.max(1, Math.min(10, Math.floor(input.maxAttempts ?? 5))),
      nextAttemptAt: nowIso,
      lastError: null,
      createdAt: nowIso,
      publishedAt: null,
    };

    this.events.push(record);
    if (safeKey) {
      this.idempotencyIndex.set(`${input.ownerId}::${safeKey}`, eventId);
    }

    if (this.events.length > this.maxRetainedEvents) {
      const evicted = this.events.shift();
      if (evicted?.idempotencyKey) {
        this.idempotencyIndex.delete(`${evicted.ownerId}::${evicted.idempotencyKey}`);
      }
    }

    this.persistEvent(record);
    return { event: this.cloneEvent(record), deduplicated: false };
  }

  async publishPending(input: {
    ownerId?: string;
    batchSize?: number;
    nowMs?: number;
    handler: (event: OutboxEventRecord) => Promise<void> | void;
  }): Promise<{ published: number; retrying: number; deadLettered: number }> {
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const batchSize = Math.max(1, Math.min(500, Math.floor(input.batchSize ?? 50)));

    let published = 0;
    let retrying = 0;
    let deadLettered = 0;
    let processed = 0;

    for (const event of this.events) {
      if (processed >= batchSize) break;
      if (input.ownerId && event.ownerId !== input.ownerId) continue;
      if (event.deliveryStatus !== 'pending' && event.deliveryStatus !== 'retrying') continue;
      if (Date.parse(event.nextAttemptAt) > nowMs) continue;

      processed += 1;
      event.attempts += 1;
      try {
        await input.handler(this.cloneEvent(event));
        event.deliveryStatus = 'published';
        event.publishedAt = nowIso;
        event.lastError = null;
        published += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        event.lastError = String(redactForPersistence(msg)).slice(0, 400);
        if (event.attempts >= event.maxAttempts) {
          event.deliveryStatus = 'dead_letter';
          deadLettered += 1;
        } else {
          event.deliveryStatus = 'retrying';
          const backoffMs = Math.min(60_000, 500 * 2 ** (event.attempts - 1));
          event.nextAttemptAt = new Date(nowMs + backoffMs).toISOString();
          retrying += 1;
        }
      }
      this.persistEvent(event);
    }

    return { published, retrying, deadLettered };
  }

  listAfterCursor(input: {
    ownerId: string;
    projectId?: string;
    runId?: string;
    afterCursor?: string | null;
    limit?: number;
  }): { events: OutboxEventRecord[]; nextCursor: string | null; hasMore: boolean } {
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 50)));
    const parsedCursor = input.afterCursor ? decodeEventCursor(input.afterCursor) : null;

    const matching = this.events.filter((e) => {
      if (e.ownerId !== input.ownerId) return false;
      if (input.projectId && e.projectId !== input.projectId) return false;
      if (input.runId && e.runId !== input.runId) return false;
      if (parsedCursor) {
        return compareEventCursors({ seq: e.seq, eventId: e.eventId }, parsedCursor) > 0;
      }
      return true;
    });

    const page = matching.slice(0, limit).map((e) => this.cloneEvent(e));
    const hasMore = matching.length > limit;
    const nextCursor = page.length > 0 ? page[page.length - 1]!.cursor : input.afterCursor ?? null;

    return { events: page, nextCursor, hasMore };
  }

  listDeadLetters(ownerId: string, limit = 50): OutboxEventRecord[] {
    return this.events
      .filter((e) => e.ownerId === ownerId && e.deliveryStatus === 'dead_letter')
      .slice(-Math.max(1, Math.min(200, limit)))
      .map((e) => this.cloneEvent(e));
  }

  replayDeadLetter(ownerId: string, eventId: string, nowIso = new Date().toISOString()): OutboxEventRecord | null {
    const event = this.events.find((e) => e.eventId === eventId && e.ownerId === ownerId);
    if (!event || event.deliveryStatus !== 'dead_letter') return null;
    event.deliveryStatus = 'pending';
    event.attempts = 0;
    event.nextAttemptAt = nowIso;
    event.lastError = null;
    this.persistEvent(event);
    return this.cloneEvent(event);
  }

  recordDeliveryReceipt(input: {
    ownerId: string;
    messageId: string;
    recipientId: string;
    status: 'delivered' | 'failed';
    idempotencyKey?: string | null;
    error?: string | null;
    nowIso?: string;
  }): MessageReceiptRecord {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const key = `${input.ownerId}::${input.messageId}::${input.recipientId}`;
    const existing = this.receipts.get(key);
    if (existing) {
      existing.deliveryStatus = input.status;
      if (input.status === 'delivered' && !existing.deliveredAt) existing.deliveredAt = nowIso;
      if (input.error) existing.lastError = String(redactForPersistence(input.error)).slice(0, 300);
      existing.updatedAt = nowIso;
      this.persistReceipt(existing);
      return this.cloneReceipt(existing);
    }

    const record: MessageReceiptRecord = {
      receiptId: `rcpt_${Date.now()}_${this.receipts.size + 1}`,
      messageId: input.messageId,
      ownerId: input.ownerId,
      recipientId: input.recipientId,
      deliveryStatus: input.status,
      processingStatus: 'pending',
      idempotencyKey: input.idempotencyKey ?? null,
      deliveredAt: input.status === 'delivered' ? nowIso : null,
      processedAt: null,
      lastError: input.error ? String(redactForPersistence(input.error)).slice(0, 300) : null,
      updatedAt: nowIso,
    };
    this.receipts.set(key, record);
    this.persistReceipt(record);
    return this.cloneReceipt(record);
  }

  recordProcessingReceipt(input: {
    ownerId: string;
    messageId: string;
    recipientId: string;
    status: 'processed' | 'failed';
    error?: string | null;
    nowIso?: string;
  }): MessageReceiptRecord {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const key = `${input.ownerId}::${input.messageId}::${input.recipientId}`;
    let existing = this.receipts.get(key);
    if (!existing) {
      existing = this.recordDeliveryReceipt({
        ownerId: input.ownerId,
        messageId: input.messageId,
        recipientId: input.recipientId,
        status: 'delivered',
        nowIso,
      });
    }
    const stored = this.receipts.get(key)!;
    stored.processingStatus = input.status;
    if (input.status === 'processed' && !stored.processedAt) stored.processedAt = nowIso;
    if (input.error) stored.lastError = String(redactForPersistence(input.error)).slice(0, 300);
    stored.updatedAt = nowIso;
    this.persistReceipt(stored);
    return this.cloneReceipt(stored);
  }

  getReceipt(ownerId: string, messageId: string, recipientId: string): MessageReceiptRecord | null {
    const rec = this.receipts.get(`${ownerId}::${messageId}::${recipientId}`);
    return rec ? this.cloneReceipt(rec) : null;
  }
}

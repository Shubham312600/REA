import type { OutboxEventRecord, OutboxPublisher } from './outboxPublisher.ts';

export interface LiveEventSubscriber {
  id: string;
  ownerId: string;
  projectId?: string;
  runId?: string;
  onEvent: (event: OutboxEventRecord) => void;
}

/**
 * Owner-isolated, cursor-resumable Live Event Stream hub backed by OutboxPublisher.
 * Disconnecting a subscriber never interrupts backend execution (Spec 29.10 & 29.13 #21).
 */
export class LiveEventStream {
  private readonly subscribers = new Map<string, LiveEventSubscriber>();
  private readonly maxPerOwner: number;
  private seq = 0;

  constructor(
    private readonly outbox: OutboxPublisher,
    options?: { maxSubscribersPerOwner?: number },
  ) {
    this.maxPerOwner = Math.max(1, options?.maxSubscribersPerOwner ?? 16);
  }

  subscribe(input: {
    ownerId: string;
    projectId?: string;
    runId?: string;
    onEvent: (event: OutboxEventRecord) => void;
  }): { ok: true; subscriptionId: string; unsubscribe: () => void } | { ok: false; code: string; reason: string } {
    let ownerCount = 0;
    for (const sub of this.subscribers.values()) {
      if (sub.ownerId === input.ownerId) ownerCount += 1;
    }
    if (ownerCount >= this.maxPerOwner) {
      return {
        ok: false,
        code: 'TOO_MANY_SUBSCRIBERS',
        reason: `Exceeded max concurrent live streams (${this.maxPerOwner}) for owner.`,
      };
    }

    this.seq += 1;
    const subscriptionId = `sub_${Date.now()}_${this.seq}`;
    this.subscribers.set(subscriptionId, {
      id: subscriptionId,
      ownerId: input.ownerId,
      projectId: input.projectId,
      runId: input.runId,
      onEvent: input.onEvent,
    });

    const unsubscribe = () => {
      this.subscribers.delete(subscriptionId);
    };
    return { ok: true, subscriptionId, unsubscribe };
  }

  broadcast(event: OutboxEventRecord): number {
    let delivered = 0;
    for (const sub of this.subscribers.values()) {
      if (sub.ownerId !== event.ownerId) continue;
      if (sub.projectId && event.projectId !== sub.projectId) continue;
      if (sub.runId && event.runId !== sub.runId) continue;
      try {
        sub.onEvent(event);
        delivered += 1;
      } catch {
        // Isolate broken client transport callbacks from backend execution
        this.subscribers.delete(sub.id);
      }
    }
    return delivered;
  }

  async publishAndBroadcast(input: Parameters<OutboxPublisher['enqueue']>[0]): Promise<{
    event: OutboxEventRecord;
    deduplicated: boolean;
    liveDelivered: number;
  }> {
    const { event, deduplicated } = this.outbox.enqueue(input);
    let liveDelivered = 0;
    if (!deduplicated) {
      await this.outbox.publishPending({
        ownerId: input.ownerId,
        batchSize: 50,
        handler: (ev) => {
          liveDelivered += this.broadcast(ev);
        },
      });
    }
    return { event, deduplicated, liveDelivered };
  }

  getActiveSubscriberCount(ownerId?: string): number {
    if (!ownerId) return this.subscribers.size;
    let count = 0;
    for (const sub of this.subscribers.values()) {
      if (sub.ownerId === ownerId) count += 1;
    }
    return count;
  }
}

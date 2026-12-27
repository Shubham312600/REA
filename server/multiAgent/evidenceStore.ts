import {
  DEFAULT_RUN_BUDGET,
  isRegisteredAgentId,
  type AgentId,
  type EvidenceRecord,
  type EvidenceType,
  type FindingConfidence,
} from '../../src/features/ai/multiAgent/index.ts';
import { redactForPersistence, type MultiAgentStore } from './store/index.ts';

const encoder = new TextEncoder();

export async function computeEvidenceContentHash(payload: unknown): Promise<string> {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload ?? null);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(serialized));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = encoder.encode(text);
  if (bytes.byteLength <= maxBytes) return text;
  const suffix = '… [truncated]';
  const budget = Math.max(16, maxBytes - encoder.encode(suffix).byteLength);
  let out = text;
  while (encoder.encode(out).byteLength > budget && out.length > 0) {
    out = out.slice(0, Math.floor(out.length * 0.85));
  }
  return `${out}${suffix}`;
}

export interface RecordEvidenceInput {
  runId: string;
  taskId: string | null;
  agentId: AgentId | string;
  evidenceType: EvidenceType;
  sourceTool: string | null;
  sourceReference: string | null;
  summary: string;
  payload: unknown;
  confidence?: FindingConfidence;
  maxSummaryBytes?: number;
  nowIso?: string;
}

export type RecordEvidenceResult =
  | { ok: true; evidence: EvidenceRecord }
  | { ok: false; error: string };

export class EvidenceStore {
  private seq = 0;

  constructor(private readonly store: MultiAgentStore) {}

  async record(input: RecordEvidenceInput): Promise<RecordEvidenceResult> {
    if (!isRegisteredAgentId(input.agentId)) {
      return { ok: false, error: `Unregistered agent "${String(input.agentId)}".` };
    }
    const run = await this.store.getRun(input.runId);
    if (!run) {
      return { ok: false, error: `Run "${input.runId}" not found.` };
    }
    if (input.taskId !== null) {
      const task = await this.store.getTask(input.runId, input.taskId);
      if (!task) {
        return {
          ok: false,
          error: `Task "${input.taskId}" does not belong to run "${input.runId}".`,
        };
      }
    }

    const redactedPayload = redactForPersistence(input.payload);
    const maxSummaryBytes =
      input.maxSummaryBytes ??
      run.budget.maxEvidenceSummaryBytes ??
      DEFAULT_RUN_BUDGET.maxEvidenceSummaryBytes;
    const redactedSummary = truncateUtf8(
      redactForPersistence(input.summary.trim() || '(no summary)'),
      maxSummaryBytes,
    );
    const contentHash = await computeEvidenceContentHash(redactedPayload);

    this.seq += 1;
    const nowIso = input.nowIso ?? new Date().toISOString();
    const record: EvidenceRecord = {
      id: `ev_${Date.now()}_${this.seq}`,
      runId: input.runId,
      taskId: input.taskId,
      agentId: input.agentId,
      evidenceType: input.evidenceType,
      sourceTool: input.sourceTool,
      sourceReference: input.sourceReference,
      contentHash,
      summary: redactedSummary,
      redactedPayload,
      confidence: input.confidence,
      createdAt: nowIso,
    };

    const stored = await this.store.appendEvidence(record);

    if (input.taskId !== null) {
      const task = await this.store.getTask(input.runId, input.taskId);
      if (task && !task.outputEvidenceIds.includes(stored.id)) {
        await this.store.updateTask(input.runId, input.taskId, {
          outputEvidenceIds: [...task.outputEvidenceIds, stored.id],
          updatedAt: nowIso,
        });
      }
    }

    await this.store.appendEvent({
      id: `evt_ev_${Date.now()}_${this.seq}`,
      runId: stored.runId,
      taskId: stored.taskId,
      agentId: stored.agentId,
      eventType: 'EVIDENCE_RECORDED',
      safePayload: {
        evidenceId: stored.id,
        evidenceType: stored.evidenceType,
        sourceTool: stored.sourceTool,
        sourceReference: stored.sourceReference,
        contentHash: stored.contentHash.slice(0, 16),
      },
      createdAt: nowIso,
    });

    return { ok: true, evidence: stored };
  }

  async getByIds(runId: string, ids: readonly string[]): Promise<EvidenceRecord[]> {
    if (ids.length === 0) return [];
    const wanted = new Set(ids);
    const all = await this.store.listEvidence(runId, 500);
    return all.filter((e) => wanted.has(e.id));
  }

  async findByHash(runId: string, contentHash: string): Promise<EvidenceRecord | null> {
    const all = await this.store.listEvidence(runId, 500);
    return all.find((e) => e.contentHash === contentHash) ?? null;
  }

  async listByRun(runId: string, limit = 200): Promise<EvidenceRecord[]> {
    return this.store.listEvidence(runId, limit);
  }
}

import {
  getAgentDefinition,
  type AgentId,
  type AgentMessage,
  type EvidenceRecord,
  type RunRecord,
  type SpecialistDepartmentId,
  type SpecialistRoleId,
  type TaskMemoryRecord,
  type TaskRecord,
} from '../../src/features/ai/multiAgent/index.ts';
import { redactForPersistence } from './store/index.ts';

export interface BuildContextInput {
  agentId: AgentId;
  run: RunRecord;
  task: TaskRecord;
  evidenceRecords: readonly EvidenceRecord[];
  inboxMessages: readonly AgentMessage[];
  memoryRecords?: readonly TaskMemoryRecord[];
  priorSummary?: string;
  budgetCharsOverride?: number;
  workerIsolation?: {
    workerId: string;
    department: SpecialistDepartmentId;
    roleId: SpecialistRoleId;
    contextEpoch: number;
  };
  repoContext?: {
    block: string;
    indexRevision: number | null;
    status: string;
    omittedCount?: number;
  };
}

export interface BuiltAgentContext {
  contextText: string;
  includedEvidenceIds: string[];
  includedMessageIds: string[];
  includedMemoryIds: string[];
  truncatedCount: number;
  charCount: number;
  hasDirectArtifactEvidence: boolean;
}

function formatEvidenceLine(ev: EvidenceRecord): string {
  const parts = [
    ev.id,
    ev.evidenceType,
    ev.sourceTool ?? 'manual',
    ev.sourceReference ?? 'n/a',
    ev.confidence ?? 'UNRATED',
  ];
  return `- [${parts.join(' | ')}] ${ev.summary}`;
}

function formatMessageLine(msg: AgentMessage): string {
  const summary =
    typeof msg.payload.summary === 'string'
      ? msg.payload.summary
      : JSON.stringify(msg.payload);
  return `- [${msg.messageId} | ${msg.fromAgent} -> ${msg.toAgent} | ${msg.messageType}] ${summary.slice(0, 600)}`;
}

function formatMemoryLine(mem: TaskMemoryRecord): string {
  const refs = mem.evidenceIds.length > 0 ? ` | refs:${mem.evidenceIds.slice(0, 4).join(',')}` : '';
  return `- [${mem.category} | ${mem.title}${refs}] ${mem.content.slice(0, 450)}`;
}

/**
 * Builds a bounded, secret-redacted prompt context tailored to each agent's role.
 * Enforces Reviewer independence by ordering raw artifact/revision/tool evidence
 * ahead of any peer prose summaries and exposing hasDirectArtifactEvidence.
 */
export function buildAgentTurnContext(input: BuildContextInput): BuiltAgentContext {
  const agent = getAgentDefinition(input.agentId);
  const maxChars = Math.max(
    1024,
    input.budgetCharsOverride ?? agent.contextBudgetChars,
  );

  const headerLines = [
    `# Run Context (${input.run.id})`,
    `Agent: ${agent.displayName} (${agent.id})`,
    `Project: ${input.run.projectId ?? 'none'}`,
    `Autonomy Level: ${input.run.autonomyLevel}`,
    `Task: ${input.task.taskId} — ${input.task.title}`,
    `Task Read-Only: ${input.task.readOnly ? 'yes' : 'no'}`,
    `Objective: ${redactForPersistence(input.task.objective)}`,
    `User Goal: ${redactForPersistence(input.run.userRequest).slice(0, 1200)}`,
  ];

  if (input.workerIsolation) {
    headerLines.push(
      `Worker Slot: ${input.workerIsolation.workerId} (${input.workerIsolation.department}/${input.workerIsolation.roleId}, contextEpoch=${input.workerIsolation.contextEpoch})`,
    );
  }

  if (input.priorSummary?.trim()) {
    headerLines.push('', '## Checkpoint Summary', redactForPersistence(input.priorSummary.trim()).slice(0, 2000));
  }

  const sections: string[] = [headerLines.join('\n')];
  let usedChars = sections[0]!.length;
  let truncatedCount = 0;

  // Order direct artifact/tool/diff evidence first (critical for Reviewer independence)
  const sortedEvidence = [...input.evidenceRecords].sort((a, b) => {
    const score = (e: EvidenceRecord) =>
      e.evidenceType === 'REVISION_DIFF'
        ? 0
        : e.evidenceType === 'ARTIFACT_READ'
          ? 1
          : e.evidenceType === 'TOOL_OUTPUT' || e.evidenceType === 'TEST_RESULT'
            ? 2
            : 3;
    return score(a) - score(b);
  });

  const hasDirectArtifactEvidence = sortedEvidence.some(
    (e) =>
      e.evidenceType === 'ARTIFACT_READ' ||
      e.evidenceType === 'REVISION_DIFF' ||
      e.evidenceType === 'TOOL_OUTPUT',
  );

  if (input.agentId === 'reviewer' && !hasDirectArtifactEvidence) {
    const notice =
      '\n## Independence Notice\nNo direct artifact read or revision diff evidence is attached yet. Inspect target artifacts independently before approving.';
    if (usedChars + notice.length <= maxChars) {
      sections.push(notice);
      usedChars += notice.length;
    }
  }

  const includedEvidenceIds: string[] = [];
  if (sortedEvidence.length > 0) {
    const evHeader = '\n## Evidence';
    if (usedChars + evHeader.length < maxChars) {
      const lines = [evHeader];
      usedChars += evHeader.length;
      for (const ev of sortedEvidence) {
        const line = `\n${redactForPersistence(formatEvidenceLine(ev))}`;
        if (usedChars + line.length > maxChars) {
          truncatedCount += 1;
          continue;
        }
        lines.push(line);
        usedChars += line.length;
        includedEvidenceIds.push(ev.id);
      }
      sections.push(lines.join(''));
    } else {
      truncatedCount += sortedEvidence.length;
    }
  }

  const includedMessageIds: string[] = [];
  if (input.inboxMessages.length > 0) {
    const msgHeader = '\n## Agent Messages';
    if (usedChars + msgHeader.length < maxChars) {
      const lines = [msgHeader];
      usedChars += msgHeader.length;
      // Prefer most recent messages first, then reverse back into chronological order
      const recentFirst = [...input.inboxMessages].reverse();
      const accepted: { id: string; line: string }[] = [];
      for (const msg of recentFirst) {
        const line = `\n${redactForPersistence(formatMessageLine(msg))}`;
        if (usedChars + line.length > maxChars) {
          truncatedCount += 1;
          continue;
        }
        usedChars += line.length;
        accepted.push({ id: msg.messageId, line });
      }
      accepted.reverse();
      for (const item of accepted) {
        lines.push(item.line);
        includedMessageIds.push(item.id);
      }
      sections.push(lines.join(''));
    } else {
      truncatedCount += input.inboxMessages.length;
    }
  }

  // Defensively filter scoped memory strictly to matching ownerId + projectId + active + non-expired
  const expectedProjectId = input.run.projectId ?? '';
  const nowMs = Date.now();
  const scopedMemory = (input.memoryRecords ?? []).filter((m) => {
    if (!expectedProjectId) return false;
    if (m.ownerId !== input.run.ownerId) return false;
    if (m.projectId !== expectedProjectId) return false;
    if (m.status !== 'active') return false;
    if (m.expiresAt) {
      const exp = Date.parse(m.expiresAt);
      if (Number.isFinite(exp) && exp <= nowMs) return false;
    }
    return true;
  });

  const includedMemoryIds: string[] = [];
  if (scopedMemory.length > 0) {
    const priorityRank = (cat: TaskMemoryRecord['category']) => {
      if (cat === 'constraint' || cat === 'project_fact') return 0;
      if (cat === 'failed_approach' || cat === 'plan_revision') return 1;
      if (cat === 'challenge' || cat === 'resolution') return 2;
      if (cat === 'open_question' || cat === 'assumption') return 3;
      return 4;
    };
    const sortedMemory = [...scopedMemory].sort((a, b) => priorityRank(a.category) - priorityRank(b.category));
    const memHeader = '\n## Scoped Project Memory';
    if (usedChars + memHeader.length < maxChars) {
      const lines = [memHeader];
      usedChars += memHeader.length;
      for (const mem of sortedMemory) {
        const line = `\n${redactForPersistence(formatMemoryLine(mem))}`;
        if (usedChars + line.length > maxChars) {
          truncatedCount += 1;
          continue;
        }
        lines.push(line);
        usedChars += line.length;
        includedMemoryIds.push(mem.id);
      }
      if (includedMemoryIds.length > 0) {
        sections.push(lines.join(''));
      }
    } else {
      truncatedCount += sortedMemory.length;
    }
  }

  const repoBlock = input.repoContext?.block?.trim() ?? '';
  if (repoBlock && usedChars < maxChars) {
    const repoHeader = '\n## Repository Context';
    const remaining = maxChars - usedChars - repoHeader.length - 1;
    if (remaining >= 120) {
      const redactedRepo = String(redactForPersistence(repoBlock));
      const trimmedRepo =
        redactedRepo.length > remaining ? redactedRepo.slice(0, remaining) : redactedRepo;
      if (redactedRepo.length > remaining) truncatedCount += 1;
      const section = `${repoHeader}\n${trimmedRepo}`;
      sections.push(section);
      usedChars += section.length;
    } else {
      truncatedCount += 1;
    }
  }

  if (truncatedCount > 0) {
    const note = `\n\n_Note: ${truncatedCount} older or lower-priority item(s) omitted to stay within context budget._`;
    if (usedChars + note.length <= maxChars + 120) {
      sections.push(note);
    }
  }

  const contextText = sections.join('\n');
  return {
    contextText,
    includedEvidenceIds,
    includedMessageIds,
    includedMemoryIds,
    truncatedCount,
    charCount: contextText.length,
    hasDirectArtifactEvidence,
  };
}

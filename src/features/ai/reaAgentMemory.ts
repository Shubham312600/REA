import { isEditToolName, redactPotentialSecrets } from './reaAgentTools';
import type { AiChatMessage, AiToolCallTrace } from './reaAgentClient';
import type { AiChatSession } from './aiChatHistoryStore';

export const DEFAULT_MAX_STEP_PAYLOAD_BYTES = 48_000;
export const DEFAULT_MAX_COMPACT_STEPS = 36;
export const DEFAULT_CROSS_CHAT_MEMORY_MAX_CHARS = 1_900;
export const DEFAULT_LONG_PROMPT_SPLIT_CHARS = 4_500;
export const DEFAULT_MAX_RESPONSE_PART_CHARS = 3_600;

interface GenericStep {
  type?: string;
  id?: string;
  call_id?: string;
  name?: string;
  result?: unknown;
  content?: unknown;
  summary?: unknown;
  [key: string]: unknown;
}

/**
 * Splits oversized user messages cleanly on paragraph/line/word boundaries so
 * large prompts can be sent in rate-limit-friendly chunks.
 */
export function splitLongTextIntoChunks(
  text: string,
  maxChars: number = DEFAULT_LONG_PROMPT_SPLIT_CHARS,
): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const chunks: string[] = [];
  let cursor = 0;

  while (cursor < cleaned.length) {
    if (cleaned.length - cursor <= maxChars) {
      chunks.push(cleaned.slice(cursor).trim());
      break;
    }

    const windowEnd = cursor + maxChars;
    let splitAt = cleaned.lastIndexOf('\n\n', windowEnd);
    if (splitAt <= cursor + Math.floor(maxChars * 0.45)) {
      splitAt = cleaned.lastIndexOf('\n', windowEnd);
    }
    if (splitAt <= cursor + Math.floor(maxChars * 0.45)) {
      splitAt = cleaned.lastIndexOf(' ', windowEnd);
    }
    if (splitAt <= cursor) {
      splitAt = windowEnd;
    }

    const part = cleaned.slice(cursor, splitAt).trim();
    if (part) chunks.push(part);
    cursor = splitAt;
    while (cursor < cleaned.length && /\s/.test(cleaned[cursor])) {
      cursor += 1;
    }
  }

  return chunks;
}

function summarizeToolResultString(rawResult: unknown, maxChars: number): string {
  const asStr =
    typeof rawResult === 'string'
      ? rawResult
      : (() => {
          try {
            return JSON.stringify(rawResult) ?? '';
          } catch {
            return String(rawResult ?? '');
          }
        })();

  const safe = redactPotentialSecrets(asStr);
  if (safe.length <= maxChars) return safe;

  try {
    const parsed = JSON.parse(safe) as { ok?: boolean; summary?: string; data?: unknown };
    if (parsed && typeof parsed === 'object') {
      const summary = typeof parsed.summary === 'string' ? parsed.summary : '';
      const compactPayload = JSON.stringify({
        ok: parsed.ok ?? true,
        summary,
        truncatedForRateLimit: true,
        preview: safe.slice(0, Math.max(160, maxChars - summary.length - 120)),
      });
      return compactPayload;
    }
  } catch {
    // Non-JSON tool result; fall through to simple head truncation
  }

  return `${safe.slice(0, maxChars)}… [trimmed to stay within rate limit]`;
}

function stepHasThoughtSignature(step: GenericStep | null | undefined): boolean {
  if (!step || typeof step !== 'object') return false;
  const sig = step.signature ?? step.thought_signature ?? step.thoughtSignature;
  return typeof sig === 'string' && sig.trim().length > 0;
}

/**
 * Groups steps into replay-safe atomic units so trimming from the front never
 * separates a `thought` signature from its following `function_call`(s) or
 * orphans a `function_result`.
 */
export function groupStepsIntoAtomicUnits(steps: unknown[]): unknown[][] {
  const units: unknown[][] = [];
  let i = 0;

  while (i < steps.length) {
    const step = steps[i] as GenericStep | null;
    if (step && typeof step === 'object' && step.type === 'thought') {
      const unit: unknown[] = [step];
      i += 1;
      // Attach any immediately following thoughts in the same model turn
      while (i < steps.length) {
        const next = steps[i] as GenericStep | null;
        if (next && typeof next === 'object' && next.type === 'thought') {
          unit.push(next);
          i += 1;
        } else {
          break;
        }
      }
      // If followed by function_call(s), keep the entire tool turn atomic
      let hasCall = false;
      while (i < steps.length) {
        const next = steps[i] as GenericStep | null;
        if (next && typeof next === 'object' && next.type === 'function_call') {
          hasCall = true;
          unit.push(next);
          i += 1;
        } else if (hasCall && next && typeof next === 'object' && next.type === 'function_result') {
          unit.push(next);
          i += 1;
        } else {
          break;
        }
      }
      units.push(unit);
      continue;
    }

    if (step && typeof step === 'object' && step.type === 'function_call') {
      const unit: unknown[] = [step];
      i += 1;
      while (i < steps.length) {
        const next = steps[i] as GenericStep | null;
        if (
          next &&
          typeof next === 'object' &&
          (next.type === 'function_result' || next.type === 'function_call')
        ) {
          unit.push(next);
          i += 1;
        } else {
          break;
        }
      }
      units.push(unit);
      continue;
    }

    units.push([step]);
    i += 1;
  }

  return units;
}

function formatCompactResultRecap(result: unknown): string {
  const raw =
    typeof result === 'string'
      ? result
      : (() => {
          try {
            return JSON.stringify(result) ?? '';
          } catch {
            return String(result ?? '');
          }
        })();
  const safe = redactPotentialSecrets(raw).replace(/\s+/g, ' ').trim();
  if (!safe) return 'completed';
  try {
    const parsed = JSON.parse(raw) as { summary?: string; ok?: boolean; preview?: string };
    if (parsed && typeof parsed === 'object') {
      const summary = typeof parsed.summary === 'string' ? redactPotentialSecrets(parsed.summary).trim() : '';
      const preview = typeof parsed.preview === 'string' ? redactPotentialSecrets(parsed.preview).trim() : '';
      const combined = [summary, preview].filter(Boolean).join(' — ');
      if (combined) return combined.slice(0, 260);
    }
  } catch {
    // Non-JSON string result
  }
  return safe.slice(0, 260);
}

/**
 * Ensures every replayed `function_call` step either carries its own
 * `thought_signature` or is preceded by a `thought` step with a `signature`
 * in the same model turn. Any legacy/corrupted orphaned `function_call` +
 * `function_result` steps (e.g., saved by older builds) are converted into a
 * compact plain-text recap `user_input` so Gemini never rejects the turn with
 * HTTP 400 "missing thought_signature" while still retaining prior findings.
 */
export function sanitizeReplayStepsForThoughtSignatures(steps: unknown[]): unknown[] {
  if (!Array.isArray(steps) || steps.length === 0) return [];

  const units = groupStepsIntoAtomicUnits(steps);
  const out: unknown[] = [];
  const pendingRecaps: string[] = [];

  const flushRecaps = () => {
    if (pendingRecaps.length === 0) return;
    out.push({
      type: 'user_input',
      content: [
        {
          type: 'text',
          text: `Prior completed tool call context (signatures omitted in older session):\n${pendingRecaps.join('\n')}`,
        },
      ],
    });
    pendingRecaps.length = 0;
  };

  for (const unit of units) {
    const typed = unit.filter(
      (s): s is GenericStep => Boolean(s && typeof s === 'object'),
    );
    const hasCall = typed.some((s) => s.type === 'function_call');
    const hasResult = typed.some((s) => s.type === 'function_result');

    if (!hasCall && !hasResult) {
      flushRecaps();
      out.push(...unit);
      continue;
    }

    const turnHasThoughtSig = typed.some(
      (s) => s.type === 'thought' && stepHasThoughtSignature(s),
    );
    const allCallsSigned = typed
      .filter((s) => s.type === 'function_call')
      .every((s) => turnHasThoughtSig || stepHasThoughtSignature(s));

    if (hasCall && allCallsSigned) {
      flushRecaps();
      out.push(...unit);
      continue;
    }

    // Legacy orphaned function_call / function_result without thought_signature:
    // keep the tool name + compact result as plain-text context instead of 400ing.
    const resultsByCallId = new Map<string, GenericStep>();
    for (const s of typed) {
      if (s.type === 'function_result' && typeof s.call_id === 'string') {
        resultsByCallId.set(s.call_id, s);
      }
    }

    let recordedAny = false;
    for (const s of typed) {
      if (s.type === 'function_call') {
        const callId = typeof s.id === 'string' ? s.id : '';
        const matched = callId ? resultsByCallId.get(callId) : undefined;
        const name = typeof s.name === 'string' ? s.name : 'tool';
        const recap = matched ? formatCompactResultRecap(matched.result) : 'called';
        pendingRecaps.push(`- ${name}: ${recap}`);
        recordedAny = true;
      }
    }

    if (!recordedAny) {
      for (const s of typed) {
        if (s.type === 'function_result') {
          const name = typeof s.name === 'string' ? s.name : 'tool';
          pendingRecaps.push(`- ${name}: ${formatCompactResultRecap(s.result)}`);
        }
      }
    }
  }

  flushRecaps();

  // Pass 2 (turn-order enforcement): Gemini requires:
  //  - the conversation to start with a `user_input` turn (never `thought`/`function_call`/`model_output`)
  //  - every `function_call` turn to come immediately after `user_input` or `function_result`
  //  - every `function_call` inside a turn to have a matching `function_result`
  const ordered: unknown[] = [];
  const finalUnits = groupStepsIntoAtomicUnits(out);

  for (const unit of finalUnits) {
    const typed = unit.filter(
      (s): s is GenericStep => Boolean(s && typeof s === 'object'),
    );
    const hasCall = typed.some((s) => s.type === 'function_call');
    const hasResult = typed.some((s) => s.type === 'function_result');

    if (hasCall) {
      // Ensure every call has a matching result; otherwise downgrade turn to text recap
      const resultCallIds = new Set(
        typed
          .filter((s) => s.type === 'function_result' && typeof s.call_id === 'string')
          .map((s) => s.call_id as string),
      );
      const allMatched = typed
        .filter((s) => s.type === 'function_call')
        .every((s) => typeof s.id === 'string' && resultCallIds.has(s.id));

      if (!allMatched) {
        const recapLines = typed
          .filter((s) => s.type === 'function_call')
          .map((s) => {
            const name = typeof s.name === 'string' ? s.name : 'tool';
            const matched = typed.find(
              (r) => r.type === 'function_result' && r.call_id === s.id,
            );
            return `- ${name}: ${matched ? formatCompactResultRecap(matched.result) : 'interrupted before result'}`;
          });
        ordered.push({
          type: 'user_input',
          content: [
            {
              type: 'text',
              text: `Prior tool activity:\n${recapLines.join('\n')}`,
            },
          ],
        });
        continue;
      }

      const prev = ordered[ordered.length - 1] as GenericStep | undefined;
      if (!prev || (prev.type !== 'user_input' && prev.type !== 'function_result')) {
        // Drop standalone unsigned thought right before a function_call turn, or bridge with user_input
        if (prev && prev.type === 'thought' && !stepHasThoughtSignature(prev)) {
          ordered.pop();
        }
        const afterPop = ordered[ordered.length - 1] as GenericStep | undefined;
        if (!afterPop || (afterPop.type !== 'user_input' && afterPop.type !== 'function_result')) {
          ordered.push({
            type: 'user_input',
            content: [{ type: 'text', text: 'Continue with the active investigation.' }],
          });
        }
      }
      ordered.push(...unit);
      continue;
    }

    if (hasResult) {
      // Stray function_result without a function_call — convert to recap text
      const recapLines = typed
        .filter((s) => s.type === 'function_result')
        .map((s) => `- ${typeof s.name === 'string' ? s.name : 'tool'}: ${formatCompactResultRecap(s.result)}`);
      if (recapLines.length > 0) {
        ordered.push({
          type: 'user_input',
          content: [{ type: 'text', text: `Prior tool output:\n${recapLines.join('\n')}` }],
        });
      }
      continue;
    }

    // Drop standalone unsigned `thought` at the very start of replay
    if (ordered.length === 0 && typed.every((s) => s.type === 'thought' || s.type === 'model_output')) {
      continue;
    }
    ordered.push(...unit);
  }

  // Merge consecutive text-only user_input steps to keep payloads compact and turn order crisp
  const merged: unknown[] = [];
  for (const item of ordered) {
    const prev = merged[merged.length - 1] as GenericStep | undefined;
    const cur = item as GenericStep | undefined;
    if (
      prev &&
      cur &&
      prev.type === 'user_input' &&
      cur.type === 'user_input' &&
      Array.isArray(prev.content) &&
      Array.isArray(cur.content) &&
      prev.content.every((b) => (b as { type?: string } | null)?.type === 'text') &&
      cur.content.every((b) => (b as { type?: string } | null)?.type === 'text')
    ) {
      const prevText = prev.content
        .map((b) => String((b as { text?: string }).text ?? ''))
        .join('\n');
      const curText = cur.content
        .map((b) => String((b as { text?: string }).text ?? ''))
        .join('\n');
      merged[merged.length - 1] = {
        type: 'user_input',
        content: [{ type: 'text', text: `${prevText}\n\n${curText}`.trim() }],
      };
      continue;
    }
    merged.push(item);
  }

  if (merged.length > 0 && (merged[0] as GenericStep | null)?.type !== 'user_input') {
    merged.unshift({
      type: 'user_input',
      content: [{ type: 'text', text: 'Continue the active investigation using the history below.' }],
    });
  }

  return merged;
}

function estimateJsonSize(value: unknown): number {
  try {
    const seen = new WeakSet<object>();
    const serialized = JSON.stringify(value, (_key, val: unknown) => {
      if (typeof val === 'bigint') return val.toString();
      if (val && typeof val === 'object') {
        if (seen.has(val)) return '[Circular]';
        seen.add(val);
      }
      return val;
    });
    return serialized ? serialized.length : 0;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function truncateStepTextBlocks(step: GenericStep, maxCharsPerBlock: number): GenericStep {
  if (!Array.isArray(step.content)) return step;
  const content = step.content.map((block) => {
    if (
      block &&
      typeof block === 'object' &&
      (block as { type?: string }).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      const safe = redactPotentialSecrets((block as { text: string }).text);
      if (safe.length <= maxCharsPerBlock) {
        return { ...(block as Record<string, unknown>), text: safe };
      }
      return {
        ...(block as Record<string, unknown>),
        text: `${safe.slice(0, maxCharsPerBlock)}… [trimmed to stay within rate limit]`,
      };
    }
    return block;
  });
  return { ...step, content };
}

/**
 * Compacts interaction steps before sending to `/api/ai/step` so multi-round
 * agent conversations stay comfortably under Gemini RPM/TPM limits while
 * keeping thought signatures, user turn anchors, and tool call/result pairs strictly valid.
 */
export function compactStepsForRateLimit(
  steps: unknown[],
  maxBytes: number = DEFAULT_MAX_STEP_PAYLOAD_BYTES,
  maxSteps: number = DEFAULT_MAX_COMPACT_STEPS,
): unknown[] {
  if (!Array.isArray(steps) || steps.length === 0) return [];

  // Remember the earliest user_input so Pass 2 trimming never strips the user's goal
  const firstUserStep = steps.find(
    (s) => Boolean(s && typeof s === 'object' && (s as GenericStep).type === 'user_input'),
  ) as GenericStep | undefined;
  let anchorUserStep: GenericStep | null = null;
  if (firstUserStep && Array.isArray(firstUserStep.content)) {
    const rawText = firstUserStep.content
      .filter((c) => Boolean(c && typeof c === 'object' && (c as { type?: string }).type === 'text'))
      .map((c) => String((c as { text?: string }).text ?? ''))
      .join('\n')
      .trim();
    if (rawText) {
      anchorUserStep = {
        type: 'user_input',
        content: [{ type: 'text', text: redactPotentialSecrets(rawText).slice(0, 600) }],
      };
    }
  }

  // Pass 1: redact & shrink older function_result payloads (keep the newest 4 results rich).
  // For `thought` steps, NEVER drop a step that carries a cryptographic `signature` —
  // only strip its verbose human-readable `summary` on older turns to save tokens.
  const resultIndices: number[] = [];
  steps.forEach((s, idx) => {
    if (s && typeof s === 'object' && (s as GenericStep).type === 'function_result') {
      resultIndices.push(idx);
    }
  });
  const keepRichThreshold =
    resultIndices.length > 4 ? resultIndices[resultIndices.length - 4] : 0;

  const compacted = steps.map((item, idx) => {
    if (!item || typeof item !== 'object') return item;
    const step = item as GenericStep;
    if (step.type === 'function_result') {
      const isRecent = idx >= keepRichThreshold;
      return {
        ...step,
        result: summarizeToolResultString(step.result, isRecent ? 4500 : 420),
      };
    }
    if (step.type === 'thought' && idx < steps.length - 6) {
      if (stepHasThoughtSignature(step)) {
        const { summary: _omitSummary, ...signatureOnly } = step;
        return signatureOnly;
      }
      return null;
    }
    return step;
  }).filter((item): item is unknown => item !== null);

  // Pass 2: if still over size/count budget, drop oldest atomic turns from the front
  // (keeping thought signatures attached to their function_call/function_result block).
  // Reserve budget for `anchorUserStep` so re-attaching it never exceeds `maxSteps`/`maxBytes`.
  const anchorStepReserve = anchorUserStep ? 1 : 0;
  const anchorByteReserve = anchorUserStep ? estimateJsonSize(anchorUserStep) + 2 : 0;
  const effectiveMaxSteps = Math.max(2, maxSteps - anchorStepReserve);
  const effectiveMaxBytes = Math.max(1024, maxBytes - anchorByteReserve);

  let units = groupStepsIntoAtomicUnits(compacted);
  let flat = units.flat();
  let droppedFront = false;

  while (
    (flat.length > effectiveMaxSteps || estimateJsonSize(flat) > effectiveMaxBytes) &&
    units.length > 1
  ) {
    units = units.slice(1);
    flat = units.flat();
    droppedFront = true;
  }

  if (droppedFront && anchorUserStep && (flat[0] as GenericStep | undefined)?.type !== 'user_input') {
    flat = [anchorUserStep, ...flat];
  }

  // Pass 3: if a single remaining unit is still over budget, aggressively shrink its
  // function_result payloads and oversized text blocks without touching thought signatures
  // or function_call arguments.
  if (estimateJsonSize(flat) > maxBytes) {
    flat = flat.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const step = item as GenericStep;
      if (step.type === 'function_result') {
        return {
          ...step,
          result: summarizeToolResultString(step.result, 280),
        };
      }
      if (step.type === 'model_output' || step.type === 'user_input') {
        return truncateStepTextBlocks(step, 1200);
      }
      return step;
    });
  }

  // Final replay guard: repair any orphaned/dangling function_call and enforce strict
  // Gemini turn order (starts with user_input; function_call follows user_input/function_result).
  return sanitizeReplayStepsForThoughtSignatures(flat);
}

export function normalizeRestoredAiMessages(messages: AiChatMessage[]): AiChatMessage[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  return messages.map((msg) => {
    if (!msg || typeof msg !== 'object' || msg.role !== 'assistant') return msg;
    const rawToolCalls = Array.isArray(msg.toolCalls) ? msg.toolCalls : [];
    let hadRunningTool = false;
    const toolCalls = rawToolCalls.map((tc) => {
      if (tc && tc.status === 'running') {
        hadRunningTool = true;
        return {
          ...tc,
          status: 'error' as const,
          summary: tc.summary || 'Interrupted before completion.',
        };
      }
      return tc;
    });
    const text = typeof msg.text === 'string' ? msg.text : String(msg.text ?? '');
    const orphanedMidReply = !msg.canContinue && !text.trim() && toolCalls.length > 0;
    const hasPendingResponseParts =
      Array.isArray(msg.remainingResponseChunks) && msg.remainingResponseChunks.length > 0;
    if (hadRunningTool || orphanedMidReply || hasPendingResponseParts) {
      return {
        ...msg,
        text,
        toolCalls: rawToolCalls.length > 0 ? toolCalls : undefined,
        canContinue: true,
        pauseReason: hasPendingResponseParts ? 'RESPONSE_LIMIT' : (msg.pauseReason ?? 'INTERRUPTED'),
        pausedAtEpochMs: msg.pausedAtEpochMs ?? msg.timestampEpochMs,
      };
    }
    return msg;
  });
}

/**
 * Extracts a concise, human-readable checkpoint summary when an agent turn
 * pauses mid-task (e.g. Gemini API 429 rate limit, response part limit, interruption, or round cap).
 */
export function buildCheckpointSummary(params: {
  toolCalls: AiToolCallTrace[];
  partialText?: string;
  reason: 'RATE_LIMITED' | 'ROUND_LIMIT' | 'RESPONSE_LIMIT' | 'INTERRUPTED';
  retryAfterSeconds?: number;
  remainingChunks?: number;
  remainingResponseChunks?: number;
}): string {
  const completedTools = params.toolCalls.filter((t) => t.status === 'done');
  const editedTools = completedTools.filter((t) => isEditToolName(t.name));
  const lines: string[] = [];

  if (params.partialText && params.partialText.trim()) {
    lines.push(params.partialText.trim());
    lines.push('');
    lines.push('---');
  }

  if (params.reason === 'RATE_LIMITED') {
    const waitHint =
      typeof params.retryAfterSeconds === 'number' && params.retryAfterSeconds > 0
        ? ` (~${params.retryAfterSeconds}s suggested wait)`
        : '';
    lines.push(
      `**Paused due to Gemini API rate limit${waitHint}.** Progress has been saved so nothing fetched or edited is lost.`,
    );
  } else if (params.reason === 'RESPONSE_LIMIT') {
    const leftCount =
      params.remainingResponseChunks && params.remainingResponseChunks > 0
        ? ` (${params.remainingResponseChunks} more part${params.remainingResponseChunks === 1 ? '' : 's'} ready)`
        : '';
    lines.push(
      `**Paused response partway through${leftCount}** to keep the app smooth and prevent mobile crashes.`,
    );
  } else if (params.reason === 'INTERRUPTED') {
    lines.push(
      '**Response was interrupted — progress saved.** Completed tool calls and edits above are kept.',
    );
  } else {
    lines.push(
      '**Paused after reaching the step batch limit** to keep your session responsive and avoid hitting the rate limit.',
    );
  }

  if (completedTools.length > 0) {
    const recentList = completedTools
      .slice(-6)
      .map((t) => `\`${t.name}\`${t.summary ? ` — ${t.summary}` : ''}`);
    lines.push('');
    lines.push(
      `Completed **${completedTools.length}** tool call${completedTools.length === 1 ? '' : 's'} so far:`,
    );
    for (const item of recentList) {
      lines.push(`- ${item}`);
    }
    if (completedTools.length > recentList.length) {
      lines.push(`- …and ${completedTools.length - recentList.length} earlier completed call(s).`);
    }
  }

  if (editedTools.length > 0) {
    lines.push('');
    lines.push(
      `Saved **${editedTools.length}** working-copy edit${editedTools.length === 1 ? '' : 's'} safely before pausing.`,
    );
  }

  if (params.remainingChunks && params.remainingChunks > 0) {
    lines.push('');
    lines.push(
      `**${params.remainingChunks}** remaining prompt part${params.remainingChunks === 1 ? '' : 's'} queued.`,
    );
  }

  lines.push('');
  lines.push('Tap **Continue** to pick up right where it left off, or **Stop** to keep these partial results.');

  return lines.join('\n');
}

export interface CrossChatMemorySummary {
  contextText: string;
  sessionCount: number;
  editCount: number;
}

function summarizeSingleSessionForMemory(session: AiChatSession): {
  block: string;
  editCount: number;
} {
  const userMsgs = session.messages.filter((m: AiChatMessage) => m.role === 'user');
  const lastUser = userMsgs[userMsgs.length - 1];
  const assistantMsgs = session.messages.filter(
    (m: AiChatMessage) => m.role === 'assistant' && m.text.trim().length > 0,
  );
  const lastAssistant = assistantMsgs[assistantMsgs.length - 1];

  const allTools = session.messages.flatMap((m) => m.toolCalls ?? []);
  const edits = allTools.filter((t) => t.status === 'done' && isEditToolName(t.name));
  const reads = allTools.filter((t) => t.status === 'done' && !isEditToolName(t.name));

  const editedPaths = Array.from(
    new Set(
      edits
        .map((t) => {
          const p = t.arguments?.artifactPath;
          return typeof p === 'string' && p.trim() ? p.trim() : t.summary || t.name;
        })
        .filter(Boolean),
    ),
  ).slice(0, 5);

  const inspectedItems = Array.from(
    new Set(
      reads
        .map((t) => {
          const p = t.arguments?.path ?? t.arguments?.identifier ?? t.arguments?.query;
          if (typeof p === 'string' && p.trim()) return `${t.name}(${p.trim().slice(0, 36)})`;
          return t.name;
        })
        .filter(Boolean),
    ),
  ).slice(0, 5);

  const parts: string[] = [];
  const projLabel = session.projectName ? ` [${session.projectName}]` : '';
  parts.push(`- Chat "${redactPotentialSecrets(session.title).slice(0, 48)}"${projLabel}:`);
  if (lastUser) {
    parts.push(`  Last task: ${redactPotentialSecrets(lastUser.text).replace(/\s+/g, ' ').slice(0, 140)}`);
  }
  if (editedPaths.length > 0) {
    parts.push(`  Working-copy edits: ${editedPaths.join(', ')}`);
  }
  if (inspectedItems.length > 0) {
    parts.push(`  Inspected: ${inspectedItems.join(', ')}`);
  }
  if (lastAssistant) {
    const snippet = redactPotentialSecrets(lastAssistant.text)
      .replace(/```[\s\S]*?```/g, '[code]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180);
    if (snippet) parts.push(`  Outcome: ${snippet}`);
  }
  if (lastAssistant?.canContinue) {
    parts.push('  Status: paused mid-task (user may resume it).');
  }

  return {
    block: parts.join('\n'),
    editCount: edits.length,
  };
}

/**
 * Builds a bounded, secret-redacted cross-chat memory block summarizing previous
 * chats, last tasks, inspected artifacts, and working-copy edits so a new chat
 * remembers prior work across sessions (especially on the active APK project).
 */
export function buildCrossChatMemoryContext(params: {
  sessions: AiChatSession[];
  activeSessionId?: string | null;
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  maxChars?: number;
}): CrossChatMemorySummary {
  const maxChars = params.maxChars ?? DEFAULT_CROSS_CHAT_MEMORY_MAX_CHARS;
  const candidates = params.sessions.filter(
    (s) => s.id !== params.activeSessionId && s.messages.length > 0,
  );

  if (candidates.length === 0) {
    return { contextText: '', sessionCount: 0, editCount: 0 };
  }

  // Prioritize chats linked to the currently active APK project, then most recent others
  const sameProject = params.activeProjectId
    ? candidates.filter((s) => s.projectId === params.activeProjectId)
    : [];
  const otherProjects = params.activeProjectId
    ? candidates.filter((s) => s.projectId !== params.activeProjectId)
    : candidates;

  const ordered = [
    ...sameProject.sort((a, b) => b.updatedAtEpochMs - a.updatedAtEpochMs),
    ...otherProjects.sort((a, b) => b.updatedAtEpochMs - a.updatedAtEpochMs),
  ].slice(0, 8);

  const header =
    'Cross-chat memory (recent tasks & edits from previous chats on this device):';
  const lines: string[] = [header];
  let totalChars = header.length;
  let sessionCount = 0;
  let editCount = 0;

  for (const session of ordered) {
    const summary = summarizeSingleSessionForMemory(session);
    const nextLen = totalChars + 1 + summary.block.length;
    if (sessionCount > 0 && nextLen > maxChars) break;
    const clipped =
      sessionCount === 0 && nextLen > maxChars
        ? summary.block.slice(0, Math.max(200, maxChars - header.length - 4))
        : summary.block;
    lines.push(clipped);
    totalChars += 1 + clipped.length;
    sessionCount += 1;
    editCount += summary.editCount;
  }

  return {
    contextText: lines.join('\n'),
    sessionCount,
    editCount,
  };
}

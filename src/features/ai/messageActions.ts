import type { AiChatMessage } from './reaAgentClient';

export const LONG_PRESS_DELAY_MS = 480;
export const LONG_PRESS_MOVE_THRESHOLD_PX = 10;

export function hasLongPressMoved(
  startX: number,
  startY: number,
  curX: number,
  curY: number,
  thresholdPx: number = LONG_PRESS_MOVE_THRESHOLD_PX,
): boolean {
  const dx = curX - startX;
  const dy = curY - startY;
  return dx * dx + dy * dy > thresholdPx * thresholdPx;
}

export function getMessageClipboardText(msg: Pick<AiChatMessage, 'text' | 'errorBanner'>): string {
  if (typeof msg.text === 'string' && msg.text.length > 0) return msg.text;
  if (typeof msg.errorBanner === 'string' && msg.errorBanner.length > 0) return msg.errorBanner;
  return '';
}

export function canCopyChatMessage(msg: Pick<AiChatMessage, 'text' | 'errorBanner'>): boolean {
  return getMessageClipboardText(msg).trim().length > 0;
}

export function canEditChatMessage(
  msg: Pick<AiChatMessage, 'role'>,
  isRunning = false,
): boolean {
  if (isRunning) return false;
  return msg.role === 'user' || msg.role === 'assistant';
}

export function isInteractiveTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { closest?: (selector: string) => unknown };
  if (typeof el.closest !== 'function') return false;
  return Boolean(
    el.closest('button, a, input, textarea, select, summary, [role="button"], [data-no-longpress="true"]'),
  );
}

/**
 * Safely finds the `priorSteps` slice right before the N-th `user_input` turn
 * (counting top-level user messages in the chat) so "Save & Resend" drops
 * stale turns without leaving orphaned `function_call`/`thought` steps.
 */
function slicePriorStepsBeforeUserTurn(
  priorSteps: unknown[],
  userTurnIndex: number,
): unknown[] {
  if (!Array.isArray(priorSteps) || priorSteps.length === 0 || userTurnIndex <= 0) {
    return [];
  }
  let seenUserTurns = 0;
  for (let i = 0; i < priorSteps.length; i += 1) {
    const step = priorSteps[i];
    if (step && typeof step === 'object' && (step as { type?: unknown }).type === 'user_input') {
      if (seenUserTurns === userTurnIndex) {
        return priorSteps.slice(0, i);
      }
      seenUserTurns += 1;
    }
  }
  return [];
}

export function applyMessageEdit(params: {
  messages: AiChatMessage[];
  priorSteps: unknown[];
  messageId: string;
  newText: string;
  resend?: boolean;
}): {
  ok: boolean;
  messages: AiChatMessage[];
  priorSteps: unknown[];
  editedMessage: AiChatMessage | null;
  shouldResend: boolean;
} {
  const trimmed = params.newText.trim();
  const idx = params.messages.findIndex((m) => m.id === params.messageId);
  if (idx < 0 || !trimmed) {
    return {
      ok: false,
      messages: params.messages,
      priorSteps: params.priorSteps,
      editedMessage: null,
      shouldResend: false,
    };
  }

  const target = params.messages[idx]!;
  if (target.role !== 'user' && target.role !== 'assistant') {
    return {
      ok: false,
      messages: params.messages,
      priorSteps: params.priorSteps,
      editedMessage: null,
      shouldResend: false,
    };
  }

  const shouldResend = Boolean(params.resend && target.role === 'user');
  const updatedTarget: AiChatMessage = {
    ...target,
    text: trimmed,
    ...(shouldResend
      ? {
          canContinue: false,
          errorBanner: undefined,
          pauseReason: undefined,
          retryAfterSeconds: undefined,
          pausedAtEpochMs: undefined,
          remainingChunks: undefined,
        }
      : {}),
  };

  if (shouldResend) {
    const userTurnIndex = params.messages
      .slice(0, idx)
      .filter((m) => m.role === 'user').length;
    const truncated = [...params.messages.slice(0, idx), updatedTarget];
    const nextPriorSteps = slicePriorStepsBeforeUserTurn(params.priorSteps, userTurnIndex);
    return {
      ok: true,
      messages: truncated,
      priorSteps: nextPriorSteps,
      editedMessage: updatedTarget,
      shouldResend: true,
    };
  }

  const nextMessages = params.messages.map((m, i) => (i === idx ? updatedTarget : m));
  return {
    ok: true,
    messages: nextMessages,
    priorSteps: params.priorSteps,
    editedMessage: updatedTarget,
    shouldResend: false,
  };
}

/**
 * Safely serializes arbitrary values without throwing on `undefined`,
 * circular object references, or `BigInt`. Optionally caps output length
 * to prevent memory spikes on mobile WebViews.
 */
export function safeJsonStringify(
  value: unknown,
  space?: number,
  maxChars?: number,
): string {
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') {
    const out = value;
    return maxChars && out.length > maxChars
      ? `${out.slice(0, maxChars)}\n… [truncated ${out.length - maxChars} chars]`
      : out;
  }
  let text: string;
  try {
    const seen = new WeakSet<object>();
    const serialized = JSON.stringify(
      value,
      (_key, val: unknown) => {
        if (typeof val === 'bigint') return val.toString();
        if (val && typeof val === 'object') {
          if (seen.has(val as object)) return '[Circular]';
          seen.add(val as object);
        }
        return val;
      },
      space,
    );
    text = serialized === undefined ? String(value) : serialized;
  } catch {
    try {
      text = String(value);
    } catch {
      text = '[Unserializable value]';
    }
  }
  if (maxChars && text.length > maxChars) {
    return `${text.slice(0, maxChars)}\n… [truncated ${text.length - maxChars} chars]`;
  }
  return text;
}

export async function copyTextSafely(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below for restricted Android WebViews
  }
  try {
    if (typeof document !== 'undefined') {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok;
    }
  } catch {
    return false;
  }
  return false;
}

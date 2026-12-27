export const DEFAULT_AI_AUTO_CONTINUE_MAX_BATCHES = 5;
export const AI_AUTO_CONTINUE_MAX_BATCH_OPTIONS = [3, 5, 10, 20] as const;

export type AiAutoContinueSkipReason =
  | 'ENABLED'
  | 'DISABLED'
  | 'ABORTED'
  | 'HARD_ERROR'
  | 'CAP_REACHED'
  | 'UNSUPPORTED_REASON';

export interface AiAutoContinueDecision {
  shouldAutoContinue: boolean;
  delaySeconds: number;
  reason: AiAutoContinueSkipReason;
}

/**
 * Clamps the user-configured max auto-continue batch cap to a safe range.
 */
export function clampAutoContinueMaxBatches(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_AI_AUTO_CONTINUE_MAX_BATCHES;
  return Math.max(1, Math.min(25, Math.round(num)));
}

/**
 * Decides whether the AI screen should automatically resume a paused checkpoint
 * and how long to wait first. Always stops on user abort, hard errors, or when
 * the configured per-turn auto-continue budget is exhausted.
 */
export function decideAutoContinue(input: {
  enabled: boolean;
  pauseReason?: 'RATE_LIMITED' | 'ROUND_LIMIT' | 'ERROR';
  aborted?: boolean;
  errorBanner?: string;
  retryAfterSeconds?: number;
  autoBatchesUsed: number;
  maxBatches: number;
}): AiAutoContinueDecision {
  if (!input.enabled) {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'DISABLED' };
  }
  if (input.aborted) {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'ABORTED' };
  }
  if (input.pauseReason === 'ERROR') {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'HARD_ERROR' };
  }
  if (input.errorBanner && input.pauseReason !== 'RATE_LIMITED') {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'HARD_ERROR' };
  }

  const safeCap = clampAutoContinueMaxBatches(input.maxBatches);
  if (input.autoBatchesUsed >= safeCap) {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'CAP_REACHED' };
  }

  if (input.pauseReason === 'ROUND_LIMIT') {
    return { shouldAutoContinue: true, delaySeconds: 1, reason: 'ENABLED' };
  }

  if (input.pauseReason === 'RATE_LIMITED') {
    const rawWait =
      typeof input.retryAfterSeconds === 'number' && Number.isFinite(input.retryAfterSeconds)
        ? Math.ceil(input.retryAfterSeconds)
        : 30;
    const boundedWait = Math.max(5, Math.min(120, rawWait));
    return { shouldAutoContinue: true, delaySeconds: boundedWait, reason: 'ENABLED' };
  }

  return { shouldAutoContinue: false, delaySeconds: 0, reason: 'UNSUPPORTED_REASON' };
}

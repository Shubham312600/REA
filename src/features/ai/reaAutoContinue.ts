export const MIN_AI_AUTO_CONTINUE_BATCHES = 1;
export const MAX_AI_AUTO_CONTINUE_BATCHES = 100;
export const DEFAULT_AI_AUTO_CONTINUE_MAX_BATCHES = 5;
export const AI_AUTO_CONTINUE_MAX_BATCH_OPTIONS = [3, 5, 10, 20] as const;

export const MIN_AI_AUTO_CONTINUE_MINUTES = 0;
export const MAX_AI_AUTO_CONTINUE_MINUTES = 240;
export const DEFAULT_AI_AUTO_CONTINUE_MAX_MINUTES = 0;
export const AI_AUTO_CONTINUE_MAX_MINUTES_OPTIONS = [0, 5, 15, 30, 60] as const;

export const MIN_AI_AUTO_CONTINUE_INTERVAL_SECONDS = 1;
export const MAX_AI_AUTO_CONTINUE_INTERVAL_SECONDS = 120;
export const DEFAULT_AI_AUTO_CONTINUE_INTERVAL_SECONDS = 1;
export const AI_AUTO_CONTINUE_INTERVAL_OPTIONS = [1, 3, 5, 10, 30] as const;

export type AiAutoContinueSkipReason =
  | 'ENABLED'
  | 'DISABLED'
  | 'ABORTED'
  | 'HARD_ERROR'
  | 'CAP_REACHED'
  | 'TIME_LIMIT_REACHED'
  | 'UNSUPPORTED_REASON';

export interface AiAutoContinueDecision {
  shouldAutoContinue: boolean;
  delaySeconds: number;
  reason: AiAutoContinueSkipReason;
  remainingMs?: number | null;
}

/**
 * Clamps the user-configured max auto-continue batch cap to a safe range.
 */
export function clampAutoContinueMaxBatches(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_AI_AUTO_CONTINUE_MAX_BATCHES;
  return Math.max(
    MIN_AI_AUTO_CONTINUE_BATCHES,
    Math.min(MAX_AI_AUTO_CONTINUE_BATCHES, Math.round(num)),
  );
}

/**
 * Clamps the user-configured max auto-continue time limit (in minutes).
 * `0` means no time limit (governed only by the batch cap).
 */
export function clampAutoContinueMaxMinutes(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_AI_AUTO_CONTINUE_MAX_MINUTES;
  return Math.max(
    MIN_AI_AUTO_CONTINUE_MINUTES,
    Math.min(MAX_AI_AUTO_CONTINUE_MINUTES, Math.round(num)),
  );
}

/**
 * Clamps the user-configured interval (in seconds) between automatic batches.
 */
export function clampAutoContinueIntervalSeconds(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_AI_AUTO_CONTINUE_INTERVAL_SECONDS;
  return Math.max(
    MIN_AI_AUTO_CONTINUE_INTERVAL_SECONDS,
    Math.min(MAX_AI_AUTO_CONTINUE_INTERVAL_SECONDS, Math.round(num)),
  );
}

/**
 * Formats a remaining auto-continue time budget cleanly for compact badges.
 */
export function formatAutoContinueTimeLeft(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  if (totalSec >= 3600) {
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  }
  if (totalSec >= 60) {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${totalSec}s`;
}

/**
 * Decides whether the AI screen should automatically resume a paused checkpoint
 * and how long to wait first. Always stops on user abort, hard errors, or when
 * the configured per-turn auto-continue batch or time budget is exhausted.
 */
export function decideAutoContinue(input: {
  enabled: boolean;
  autoContinueResponses?: boolean;
  pauseReason?: 'RATE_LIMITED' | 'ROUND_LIMIT' | 'RESPONSE_LIMIT' | 'INTERRUPTED' | 'ERROR';
  aborted?: boolean;
  errorBanner?: string;
  retryAfterSeconds?: number;
  autoBatchesUsed: number;
  maxBatches: number;
  maxMinutes?: number;
  intervalSeconds?: number;
  autoStartedAtEpochMs?: number | null;
  nowEpochMs?: number;
}): AiAutoContinueDecision {
  const isResponseLimit = input.pauseReason === 'RESPONSE_LIMIT';
  if (isResponseLimit ? !input.autoContinueResponses : !input.enabled) {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'DISABLED' };
  }
  if (input.aborted) {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'ABORTED' };
  }
  if (input.pauseReason === 'ERROR' || input.pauseReason === 'INTERRUPTED') {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'HARD_ERROR' };
  }
  if (input.errorBanner && input.pauseReason !== 'RATE_LIMITED') {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'HARD_ERROR' };
  }

  const safeCap = clampAutoContinueMaxBatches(input.maxBatches);
  if (input.autoBatchesUsed >= safeCap) {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'CAP_REACHED' };
  }

  const safeInterval = clampAutoContinueIntervalSeconds(
    input.intervalSeconds ?? DEFAULT_AI_AUTO_CONTINUE_INTERVAL_SECONDS,
  );
  let delaySeconds = 0;
  if (input.pauseReason === 'ROUND_LIMIT' || input.pauseReason === 'RESPONSE_LIMIT') {
    delaySeconds = safeInterval;
  } else if (input.pauseReason === 'RATE_LIMITED') {
    const rawWait =
      typeof input.retryAfterSeconds === 'number' && Number.isFinite(input.retryAfterSeconds)
        ? Math.ceil(input.retryAfterSeconds)
        : 30;
    delaySeconds = Math.max(5, Math.min(120, Math.max(rawWait, safeInterval)));
  } else {
    return { shouldAutoContinue: false, delaySeconds: 0, reason: 'UNSUPPORTED_REASON' };
  }

  const safeMinutes = clampAutoContinueMaxMinutes(input.maxMinutes ?? 0);
  if (safeMinutes > 0) {
    const maxDurationMs = safeMinutes * 60_000;
    const now = typeof input.nowEpochMs === 'number' && Number.isFinite(input.nowEpochMs)
      ? input.nowEpochMs
      : Date.now();
    const startedAt =
      typeof input.autoStartedAtEpochMs === 'number' && Number.isFinite(input.autoStartedAtEpochMs)
        ? input.autoStartedAtEpochMs
        : now;
    const elapsedMs = Math.max(0, now - startedAt);
    const remainingMs = Math.max(0, maxDurationMs - elapsedMs);
    if (remainingMs <= 0 || delaySeconds * 1000 > remainingMs) {
      return {
        shouldAutoContinue: false,
        delaySeconds: 0,
        reason: 'TIME_LIMIT_REACHED',
        remainingMs,
      };
    }
    return { shouldAutoContinue: true, delaySeconds, reason: 'ENABLED', remainingMs };
  }

  return { shouldAutoContinue: true, delaySeconds, reason: 'ENABLED', remainingMs: null };
}

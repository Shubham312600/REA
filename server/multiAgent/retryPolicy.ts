import { redactForPersistence } from './store/redact.ts';

export interface JobErrorClassification {
  retryable: boolean;
  reason: string;
  retryAfterMs?: number;
  sanitizedMessage: string;
}

const PERMANENT_PATTERN =
  /\b(400|401|403|404)\b|API_KEY_INVALID|invalid api key|PERMISSION_DENIED|UNAUTHORIZED|FORBIDDEN|INVALID_RUN_REQUEST|VALIDATION_ERROR|UNSUPPORTED_FORMAT|UNKNOWN_AGENT|RUN_NOT_FOUND/i;

const RETRYABLE_PATTERN =
  /\b(429|500|502|503|504)\b|RESOURCE_EXHAUSTED|quota|rate limit|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|timeout|temporar|overloaded|unavailable/i;

/**
 * Classifies worker execution errors so transient upstream/network outages retry
 * with backoff while permanent config, auth, or validation failures dead-letter cleanly.
 */
export function classifyJobError(error: unknown): JobErrorClassification {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Unknown worker execution error';
  const sanitized = String(redactForPersistence(raw)).slice(0, 420);

  if (PERMANENT_PATTERN.test(sanitized) && !/\b429\b|RESOURCE_EXHAUSTED/i.test(sanitized)) {
    return {
      retryable: false,
      reason: 'permanent_error',
      sanitizedMessage: sanitized,
    };
  }

  const retryAfterMatch = /retry[-_ ]?after[^0-9]{0,8}(\d{1,4})/i.exec(sanitized);
  const retryAfterMs = retryAfterMatch
    ? Math.max(1_000, Math.min(300_000, Number(retryAfterMatch[1]) * 1_000))
    : undefined;

  if (RETRYABLE_PATTERN.test(sanitized)) {
    return {
      retryable: true,
      reason: 'transient_or_quota_error',
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      sanitizedMessage: sanitized,
    };
  }

  return {
    retryable: false,
    reason: 'unclassified_non_retryable',
    sanitizedMessage: sanitized,
  };
}

/**
 * Computes exponential backoff with bounded jitter to avoid thundering herds
 * when multiple workers recover from a quota window or transient outage.
 */
export function computeRetryBackoffMs(opts: {
  attemptCount: number;
  baseMs?: number;
  maxMs?: number;
  retryAfterMs?: number;
  randomFn?: () => number;
}): number {
  const baseMs = Math.max(250, opts.baseMs ?? 2_000);
  const maxMs = Math.max(baseMs, opts.maxMs ?? 120_000);
  const attempt = Math.max(1, Math.floor(opts.attemptCount));
  const expMs = Math.min(maxMs, baseMs * Math.pow(2, Math.min(10, attempt - 1)));
  const rand = Math.max(0, Math.min(1, (opts.randomFn ?? Math.random)()));
  // Full/equal jitter: 50%..100% of exponential delay
  const jittered = Math.round(expMs * (0.5 + rand * 0.5));
  if (typeof opts.retryAfterMs === 'number' && Number.isFinite(opts.retryAfterMs)) {
    return Math.min(maxMs, Math.max(jittered, Math.round(opts.retryAfterMs)));
  }
  return Math.min(maxMs, Math.max(250, jittered));
}

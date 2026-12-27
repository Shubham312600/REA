import { redactPotentialSecrets } from '../../../src/features/ai/reaAgentTools.ts';

const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|token|secret|password|authorization|cookie|private[_-]?key|^pat$)/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deep-clones and redacts sensitive fields/strings before persistence
 * so stored runs, messages, evidence, checkpoints, and events never hold secrets.
 */
export function redactForPersistence<T>(value: T): T {
  const walk = (input: unknown, depth: number): unknown => {
    if (depth > 16) return '[MAX_DEPTH]';
    if (typeof input === 'string') return redactPotentialSecrets(input);
    if (input === null || typeof input !== 'object') return input;
    if (Array.isArray(input)) {
      return input.map((item) => walk(item, depth + 1));
    }
    if (isPlainObject(input)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) {
        if (v === undefined || typeof v === 'function') continue;
        out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : walk(v, depth + 1);
      }
      return out;
    }
    return input;
  };
  return walk(value, 0) as T;
}

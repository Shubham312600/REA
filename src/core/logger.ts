import type { LogLevel } from './models';

export interface RedactionResult {
  sanitizedText: string;
  redactionCount: number;
}

const LOG_REDACTION_RULES: { pattern: RegExp; replacement: string }[] = [
  {
    pattern: /(bearer|authorization)\s*[:=]\s*[A-Za-z0-9._\-+/=]{8,}/gi,
    replacement: '$1=<REDACTED_TOKEN>',
  },
  {
    pattern: /(bearer)\s+[A-Za-z0-9._\-+/=]{8,}/gi,
    replacement: '$1 <REDACTED_TOKEN>',
  },
  {
    pattern: /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|keystore|private[_-]?key|cookie|set-cookie|x-api-key)\s*[:=]\s*[^\s,;]+/gi,
    replacement: '$1=<REDACTED>',
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '<REDACTED_JWT>',
  },
  {
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '<REDACTED_EMAIL>',
  },
  {
    pattern: /content:\/\/[^\s,;]+/g,
    replacement: 'content://<REDACTED_URI>',
  },
  {
    pattern: /\/(?:storage\/emulated\/\d+|sdcard|Users|home)\/[^\s,;]+/g,
    replacement: '<REDACTED_PATH>',
  },
  {
    pattern: /\b[0-9a-fA-F]{32,}\b/g,
    replacement: '<REDACTED_HEX>',
  },
];

export function redactLogText(input: string): RedactionResult {
  if (!input) return { sanitizedText: input, redactionCount: 0 };
  let current = input;
  let totalRedactions = 0;

  for (const rule of LOG_REDACTION_RULES) {
    const matches = current.match(rule.pattern);
    if (matches && matches.length > 0) {
      totalRedactions += matches.length;
      current = current.replace(rule.pattern, rule.replacement);
    }
  }
  return { sanitizedText: current, redactionCount: totalRedactions };
}

export function sanitizeRuntimeDetail(input: string, maxLength = 512): { text: string; redacted: boolean; count: number } {
  if (!input) return { text: '', redacted: false, count: 0 };
  let cleaned = input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  let count = 0;

  // Strip URL query strings
  const queryMatches = cleaned.match(/\?[^\s"'<>]+/g);
  if (queryMatches) {
    count += queryMatches.length;
    cleaned = cleaned.replace(/\?[^\s"'<>]+/g, '?[REDACTED_QUERY]');
  }

  const res = redactLogText(cleaned);
  count += res.redactionCount;
  let finalStr = res.sanitizedText;
  if (finalStr.length > maxLength) {
    finalStr = `${finalStr.slice(0, maxLength)}…[truncated]`;
  }
  return { text: finalStr, redacted: count > 0, count };
}

export const LOG_LEVEL_RANK: Record<LogLevel, number> = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
};

export function shouldLogLevel(level: LogLevel, minLevel: LogLevel): boolean {
  return LOG_LEVEL_RANK[level] >= LOG_LEVEL_RANK[minLevel];
}

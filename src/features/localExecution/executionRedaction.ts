/**
 * Privacy-by-default text, audit-object, and accessibility-node redaction
 * for the REA Local Android Execution Engine.
 *
 * Security invariants:
 * - Redacts passwords, OTPs, bearer/JWT/API tokens, cookies, emails, phone numbers,
 *   and payment-card-like digit sequences before storage or export.
 * - Preserves normal Android diagnostics (package names, PIDs, SDK levels, stack frames).
 * - Never sends unredacted target-app text or accessibility trees off-device.
 */

export type RedactionCategory =
  | 'CONTROL_CHARS'
  | 'BEARER_TOKEN'
  | 'JWT'
  | 'API_KEY'
  | 'KEY_VALUE_SECRET'
  | 'OTP_CODE'
  | 'EMAIL'
  | 'PHONE'
  | 'PAYMENT_CARD';

export interface RedactionOptions {
  maxLength?: number;
  redactPersonalData?: boolean;
}

export interface RedactionResult {
  text: string;
  redacted: boolean;
  redactionCount: number;
  categories: ReadonlyArray<RedactionCategory>;
}

const DEFAULT_MAX_TEXT_LENGTH = 2048;

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B-\u001F\u007F]/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const API_KEY_RE = /\b(?:AIza[0-9A-Za-z\-_]{20,}|AKIA[0-9A-Z]{16}|sk_(?:live|test)_[0-9A-Za-z]{12,}|ghp_[0-9A-Za-z]{20,})\b/g;
const KV_SECRET_RE = /\b(password|passwd|pwd|secret|token|access_token|refresh_token|apikey|api_key|authorization|cookie|set-cookie|pin|passcode|otp|cvv|cvc|ssn|pairingcode|pairing_code)\s*([:=])\s*("[^"]*"|'[^']*'|\S+)/gi;
const OTP_PHRASE_RE = /\b((?:otp|one[- ]time(?: password| passcode| code)?|verification code|auth(?:entication)? code|2fa code|security code)\s*(?:is|:|=|-)?\s*)(\d{4,8})\b/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PAYMENT_CARD_RE = /\b(?:\d[ -]?){13,19}\b/g;
// Matches realistic phone numbers with country code or separators; avoids PIDs, versions, and bare short integers.
const PHONE_RE = /(?<!\w)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?\d{3,4}[\s.-]?\d{4}|\d{3}[\s.-]\d{3}[\s.-]\d{4}|\+\d{1,3}[\s.-]\d{6,12})(?!\w)/g;

const SENSITIVE_KEY_RE = /(?:password|passwd|pwd|secret|token|apikey|api_key|authorization|cookie|otp|pin|passcode|cvv|cvc|ssn|pairing|keystore|privatekey|private_key)/i;
const SENSITIVE_FIELD_HINT_RE = /\b(?:password|passwd|passcode|pin|otp|one[- ]time|verification code|card number|credit card|debit card|cvv|cvc|security code|ssn|routing number|account number|iban)\b/i;

function applyRule(
  input: string,
  regex: RegExp,
  replacement: string | ((...args: string[]) => string),
  category: RedactionCategory,
  hitCategories: Set<RedactionCategory>,
): { text: string; count: number } {
  let count = 0;
  const fresh = new RegExp(regex.source, regex.flags);
  const text =
    typeof replacement === 'string'
      ? input.replace(fresh, () => {
          count += 1;
          return replacement;
        })
      : input.replace(fresh, (...args) => {
          count += 1;
          return replacement(...(args as unknown as string[]));
        });
  if (count > 0) hitCategories.add(category);
  return { text, count };
}

/**
 * Redacts secrets, tokens, OTPs, emails, phone numbers, and payment-card-like
 * digit sequences from text before logging, display, or export.
 */
export function redactLocalExecutionText(
  raw: string,
  options: RedactionOptions = {},
): RedactionResult {
  const original = String(raw ?? '');
  const maxLength = Math.max(16, Math.floor(options.maxLength ?? DEFAULT_MAX_TEXT_LENGTH));
  const redactPersonalData = options.redactPersonalData ?? true;
  const categories = new Set<RedactionCategory>();
  let totalCount = 0;
  let current = original;

  const steps: Array<{
    re: RegExp;
    rep: string | ((...args: string[]) => string);
    cat: RedactionCategory;
  }> = [
    { re: CONTROL_CHARS_RE, rep: '', cat: 'CONTROL_CHARS' },
    { re: BEARER_RE, rep: 'Bearer [REDACTED]', cat: 'BEARER_TOKEN' },
    { re: JWT_RE, rep: '[REDACTED_JWT]', cat: 'JWT' },
    { re: API_KEY_RE, rep: '[REDACTED_KEY]', cat: 'API_KEY' },
    {
      re: KV_SECRET_RE,
      rep: (_match, key, sep) => `${key}${sep}[REDACTED]`,
      cat: 'KEY_VALUE_SECRET',
    },
  ];

  if (redactPersonalData) {
    steps.push(
      {
        re: OTP_PHRASE_RE,
        rep: (_match, prefix) => `${prefix}[REDACTED_OTP]`,
        cat: 'OTP_CODE',
      },
      { re: EMAIL_RE, rep: '[REDACTED_EMAIL]', cat: 'EMAIL' },
      { re: PAYMENT_CARD_RE, rep: '[REDACTED_CARD]', cat: 'PAYMENT_CARD' },
      { re: PHONE_RE, rep: '[REDACTED_PHONE]', cat: 'PHONE' },
    );
  }

  for (const step of steps) {
    const out = applyRule(current, step.re, step.rep, step.cat, categories);
    current = out.text;
    totalCount += out.count;
  }

  if (current.length > maxLength) {
    current = `${current.slice(0, maxLength - 1)}…`;
  }

  return {
    text: current,
    redacted: totalCount > 0 || current !== original,
    redactionCount: totalCount,
    categories: Array.from(categories),
  };
}

/** Recursively redacts an audit object before writing history, logs, or exports. */
export function redactObjectForAudit(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return redactLocalExecutionText(value).text;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => redactObjectForAudit(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactObjectForAudit(v, depth + 1);
      }
    }
    return out;
  }
  return '[UNSUPPORTED_VALUE]';
}

export interface AccessibilityNodeInput {
  text?: string | null;
  contentDescription?: string | null;
  hint?: string | null;
  isPassword?: boolean;
  inputType?: string | null;
}

export interface RedactedAccessibilityNode {
  text: string | null;
  contentDescription: string | null;
  sensitiveFieldBlocked: boolean;
  redacted: boolean;
}

/** Masks password, OTP, PIN, and payment fields completely before accessibility summaries leave Kotlin/TS. */
export function redactAccessibilityNodeText(
  node: AccessibilityNodeInput,
): RedactedAccessibilityNode {
  const hintBlob = `${node.hint ?? ''} ${node.contentDescription ?? ''} ${node.inputType ?? ''}`;
  const sensitiveFieldBlocked =
    Boolean(node.isPassword) || SENSITIVE_FIELD_HINT_RE.test(hintBlob);

  if (sensitiveFieldBlocked) {
    return {
      text: node.text ? '[REDACTED_SENSITIVE_FIELD]' : null,
      contentDescription: node.contentDescription
        ? redactLocalExecutionText(node.contentDescription, { maxLength: 200 }).text
        : null,
      sensitiveFieldBlocked: true,
      redacted: Boolean(node.text),
    };
  }

  const textRes = node.text ? redactLocalExecutionText(node.text, { maxLength: 320 }) : null;
  const descRes = node.contentDescription
    ? redactLocalExecutionText(node.contentDescription, { maxLength: 200 })
    : null;

  return {
    text: textRes ? textRes.text : null,
    contentDescription: descRes ? descRes.text : null,
    sensitiveFieldBlocked: false,
    redacted: Boolean(textRes?.redacted || descRes?.redacted),
  };
}

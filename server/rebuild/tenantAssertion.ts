/**
 * Cryptographic HMAC-SHA256 tenant assertion signer and verifier for isolating
 * multi-user workloads on a shared rebuild worker.
 *
 * Security invariants:
 * - Tokens are short-lived (default 300s, max 900s) and signed with a server-side secret.
 * - Signatures are compared in constant time via `crypto.timingSafeEqual`.
 * - Raw user emails, session tokens, or characters outside `SAFE_ID_RE` are never embedded;
 *   callers derive a deterministic opaque `t_<24-hex>` identifier via `deriveSafeTenantId()`.
 * - Assertions may optionally bind `projectId` and/or `buildId`; mismatched scopes fail closed.
 */

import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export const TENANT_ASSERTION_HEADER = 'x-rea-tenant-assertion';
export const MIN_TENANT_SECRET_LENGTH = 16;
export const DEFAULT_TENANT_ASSERTION_TTL_SECONDS = 300;
export const MAX_TENANT_ASSERTION_TTL_SECONDS = 900;
export const DEFAULT_CLOCK_SKEW_SECONDS = 30;

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const TOKEN_VERSION = 'v1';

export interface TenantAssertionClaims {
  v: 1;
  tenantId: string;
  projectId?: string;
  buildId?: string;
  iat: number;
  exp: number;
  jti: string;
}

export type TenantAssertionVerifyResult =
  | { ok: true; claims: TenantAssertionClaims }
  | {
      ok: false;
      status: 401 | 403 | 503;
      code:
        | 'TENANT_AUTH_NOT_CONFIGURED'
        | 'MISSING_TENANT_ASSERTION'
        | 'INVALID_TENANT_ASSERTION'
        | 'TENANT_ASSERTION_EXPIRED'
        | 'TENANT_SCOPE_MISMATCH';
      message: string;
    };

function isSafeTenantIdentifier(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_RE.test(value) && !value.includes('..');
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): Buffer | null {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    return Buffer.from(input, 'base64url');
  } catch {
    return null;
  }
}

function computeHmacSignature(secret: string, signingInput: string): Buffer {
  return createHmac('sha256', secret).update(signingInput, 'utf8').digest();
}

/**
 * Derives a deterministic, opaque, filesystem-safe tenant identifier (`t_<24-hex>`)
 * from a server-verified caller identity (such as `fb:<uid>`, `gh:<id>`, or `sess:<hash>`).
 * Never exposes raw emails, session tokens, or path-unsafe characters to the worker.
 */
export function deriveSafeTenantId(rawIdentity: string): string {
  const trimmed = rawIdentity.trim();
  if (!trimmed) {
    throw new Error('Cannot derive tenant ID from an empty identity.');
  }
  const digest = createHash('sha256').update(`rea-tenant:${trimmed}`, 'utf8').digest('hex');
  return `t_${digest.slice(0, 24)}`;
}

/**
 * Signs a short-lived HMAC-SHA256 tenant assertion bound to `tenantId` and optional
 * `projectId` / `buildId` scopes.
 */
export function signTenantAssertion(params: {
  secret: string;
  tenantId: string;
  projectId?: string;
  buildId?: string;
  ttlSeconds?: number;
  nowMs?: number;
}): string {
  const secret = params.secret.trim();
  if (secret.length < MIN_TENANT_SECRET_LENGTH) {
    throw new Error(`Tenant assertion signing secret must be at least ${MIN_TENANT_SECRET_LENGTH} characters.`);
  }
  if (!isSafeTenantIdentifier(params.tenantId)) {
    throw new Error('Invalid tenantId for signed tenant assertion.');
  }
  if (params.projectId !== undefined && !isSafeTenantIdentifier(params.projectId)) {
    throw new Error('Invalid projectId scope for signed tenant assertion.');
  }
  if (params.buildId !== undefined && !isSafeTenantIdentifier(params.buildId)) {
    throw new Error('Invalid buildId scope for signed tenant assertion.');
  }

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttlSec = Math.max(
    1,
    Math.min(
      MAX_TENANT_ASSERTION_TTL_SECONDS,
      Math.floor(params.ttlSeconds ?? DEFAULT_TENANT_ASSERTION_TTL_SECONDS),
    ),
  );

  const claims: TenantAssertionClaims = {
    v: 1,
    tenantId: params.tenantId,
    ...(params.projectId !== undefined ? { projectId: params.projectId } : {}),
    ...(params.buildId !== undefined ? { buildId: params.buildId } : {}),
    iat: nowSec,
    exp: nowSec + ttlSec,
    jti: randomUUID(),
  };

  const payloadB64 = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${TOKEN_VERSION}.${payloadB64}`;
  const sigB64 = base64UrlEncode(computeHmacSignature(secret, signingInput));
  return `${signingInput}.${sigB64}`;
}

/**
 * Verifies a signed `X-REA-Tenant-Assertion` token in constant time and optionally
 * validates `projectId` / `buildId` scope bindings. Fails closed on any mismatch.
 */
export function verifyTenantAssertion(
  rawHeaderValue: string | string[] | undefined,
  secretInput: string | undefined,
  options?: {
    expectedProjectId?: string;
    expectedBuildId?: string;
    nowMs?: number;
    maxTtlSeconds?: number;
    clockSkewSeconds?: number;
  },
): TenantAssertionVerifyResult {
  const secret = secretInput?.trim() ?? '';
  if (secret.length < MIN_TENANT_SECRET_LENGTH) {
    return {
      ok: false,
      status: 503,
      code: 'TENANT_AUTH_NOT_CONFIGURED',
      message: 'Worker tenant assertion secret is not properly configured.',
    };
  }

  const rawToken = Array.isArray(rawHeaderValue) ? rawHeaderValue[0] : rawHeaderValue;
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'MISSING_TENANT_ASSERTION',
      message: 'Signed X-REA-Tenant-Assertion header is required for tenant-isolated worker access.',
    };
  }

  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Malformed tenant assertion token.',
    };
  }

  const payloadB64 = parts[1]!;
  const sigB64 = parts[2]!;
  const providedSig = base64UrlDecode(sigB64);
  if (!providedSig) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Malformed tenant assertion signature.',
    };
  }

  const expectedSig = computeHmacSignature(secret, `${TOKEN_VERSION}.${payloadB64}`);
  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Tenant assertion signature verification failed.',
    };
  }

  const payloadBytes = base64UrlDecode(payloadB64);
  if (!payloadBytes) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Malformed tenant assertion payload.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadBytes.toString('utf8'));
  } catch {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Tenant assertion payload is not valid JSON.',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Tenant assertion payload must be an object.',
    };
  }

  const c = parsed as Record<string, unknown>;
  if (c.v !== 1 || !isSafeTenantIdentifier(c.tenantId)) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Tenant assertion contains invalid version or tenantId.',
    };
  }
  if (c.projectId !== undefined && !isSafeTenantIdentifier(c.projectId)) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Tenant assertion contains an invalid projectId claim.',
    };
  }
  if (c.buildId !== undefined && !isSafeTenantIdentifier(c.buildId)) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Tenant assertion contains an invalid buildId claim.',
    };
  }
  if (typeof c.jti !== 'string' || c.jti.length < 8 || c.jti.length > 128) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Tenant assertion is missing a valid nonce (jti).',
    };
  }
  if (
    typeof c.iat !== 'number' ||
    !Number.isFinite(c.iat) ||
    typeof c.exp !== 'number' ||
    !Number.isFinite(c.exp) ||
    c.exp <= c.iat
  ) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Tenant assertion has invalid timestamp bounds.',
    };
  }

  const maxTtl = options?.maxTtlSeconds ?? MAX_TENANT_ASSERTION_TTL_SECONDS;
  const skew = options?.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;
  const nowSec = Math.floor((options?.nowMs ?? Date.now()) / 1000);

  if (c.exp - c.iat > maxTtl) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Tenant assertion lifetime exceeds maximum allowed TTL.',
    };
  }
  if (c.iat > nowSec + skew) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_TENANT_ASSERTION',
      message: 'Tenant assertion issued-at time is in the future.',
    };
  }
  if (nowSec > c.exp + skew) {
    return {
      ok: false,
      status: 401,
      code: 'TENANT_ASSERTION_EXPIRED',
      message: 'Tenant assertion has expired.',
    };
  }

  const claims: TenantAssertionClaims = {
    v: 1,
    tenantId: c.tenantId,
    ...(c.projectId !== undefined ? { projectId: c.projectId } : {}),
    ...(c.buildId !== undefined ? { buildId: c.buildId } : {}),
    iat: c.iat,
    exp: c.exp,
    jti: c.jti,
  };

  if (
    options?.expectedProjectId &&
    claims.projectId !== undefined &&
    claims.projectId !== options.expectedProjectId
  ) {
    return {
      ok: false,
      status: 403,
      code: 'TENANT_SCOPE_MISMATCH',
      message: 'Tenant assertion is not authorized for the requested projectId.',
    };
  }

  if (
    options?.expectedBuildId &&
    claims.buildId !== undefined &&
    claims.buildId !== options.expectedBuildId
  ) {
    return {
      ok: false,
      status: 403,
      code: 'TENANT_SCOPE_MISMATCH',
      message: 'Tenant assertion is not authorized for the requested buildId.',
    };
  }

  return { ok: true, claims };
}

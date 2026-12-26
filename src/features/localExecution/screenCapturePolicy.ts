/**
 * Pure TypeScript screen-capture consent, bounds, and artifact-path policy aligned with
 * native/android/plugins/ReaScreenCapturePlugin.kt and
 * native/android/services/ReaScreenCaptureService.kt.
 *
 * Security invariants:
 * - Single-session explicit OS consent required; tokens are never cached or persisted.
 * - Enforces hard bounds on duration (3 min), single screenshot (12 MB), session total (50 MB),
 *   frame rate (10 fps), and resolution (1280x2560).
 * - Confines capture artifacts strictly under app-private rea_captures/<sessionId>/.
 */

import type { LocalExecutionReasonCode } from './executionErrorModel';

export const MAX_CAPTURE_DURATION_MS = 180_000;
export const MAX_SINGLE_SCREENSHOT_BYTES = 12 * 1024 * 1024;
export const MAX_SESSION_CAPTURE_BYTES = 50 * 1024 * 1024;
export const MAX_CAPTURE_FPS = 10;
export const MAX_CAPTURE_WIDTH = 1280;
export const MAX_CAPTURE_HEIGHT = 2560;

export const CAPTURE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isValidCaptureSessionId(sessionId: string | null | undefined): boolean {
  if (!sessionId) return false;
  return CAPTURE_SESSION_ID_RE.test(sessionId.trim());
}

export interface CapturePolicyDecision {
  allowed: boolean;
  reasonCode: LocalExecutionReasonCode;
  safeMessage: string;
}

export function validateCaptureConsentRequest(input: {
  sessionId: string | null | undefined;
  userConfirmed: boolean;
  androidSdk?: number;
}): CapturePolicyDecision {
  if (!input.userConfirmed) {
    return {
      allowed: false,
      reasonCode: 'MEDIA_PROJECTION_REQUIRED',
      safeMessage: 'Explicit user confirmation is required before requesting screen capture.',
    };
  }
  if (!isValidCaptureSessionId(input.sessionId)) {
    return {
      allowed: false,
      reasonCode: 'INVALID_ARGUMENT',
      safeMessage: 'Capture sessionId must start with alphanumeric and contain at most 64 [A-Za-z0-9_-] characters.',
    };
  }
  if (typeof input.androidSdk === 'number' && input.androidSdk < 21) {
    return {
      allowed: false,
      reasonCode: 'UNSUPPORTED_ON_DEVICE',
      safeMessage: 'MediaProjection requires Android 5.0 (API 21) or newer.',
    };
  }
  return {
    allowed: true,
    reasonCode: 'OK',
    safeMessage: 'Ready to launch single-session OS MediaProjection consent dialog.',
  };
}

export function evaluateCaptureRetention(input: {
  elapsedMs: number;
  sessionCapturedBytes: number;
  nextFrameBytes?: number;
}): { shouldStop: boolean; reasonCode: LocalExecutionReasonCode; safeMessage: string } {
  if (!Number.isFinite(input.elapsedMs) || input.elapsedMs < 0) {
    return {
      shouldStop: true,
      reasonCode: 'INVALID_ARGUMENT',
      safeMessage: 'Invalid capture elapsed time.',
    };
  }
  if (input.elapsedMs >= MAX_CAPTURE_DURATION_MS) {
    return {
      shouldStop: true,
      reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
      safeMessage: 'Screen capture reached the 3-minute safety limit.',
    };
  }
  if (input.sessionCapturedBytes >= MAX_SESSION_CAPTURE_BYTES) {
    return {
      shouldStop: true,
      reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
      safeMessage: 'Screen capture reached the 50 MB session limit.',
    };
  }
  if (typeof input.nextFrameBytes === 'number') {
    if (!Number.isFinite(input.nextFrameBytes) || input.nextFrameBytes <= 0) {
      return {
        shouldStop: false,
        reasonCode: 'INVALID_ARGUMENT',
        safeMessage: 'Screenshot frame byte size must be positive.',
      };
    }
    if (input.nextFrameBytes > MAX_SINGLE_SCREENSHOT_BYTES) {
      return {
        shouldStop: false,
        reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
        safeMessage: 'Screenshot exceeds the 12 MB single-frame safety cap.',
      };
    }
    if (input.sessionCapturedBytes + input.nextFrameBytes > MAX_SESSION_CAPTURE_BYTES) {
      return {
        shouldStop: true,
        reasonCode: 'OUTPUT_LIMIT_EXCEEDED',
        safeMessage: 'Saving this screenshot would exceed the 50 MB session capture limit.',
      };
    }
  }
  return {
    shouldStop: false,
    reasonCode: 'OK',
    safeMessage: 'Screen capture session is within configured safety limits.',
  };
}

export function isCaptureArtifactPathSafe(
  sessionId: string | null | undefined,
  relativePath: string | null | undefined,
): boolean {
  if (!isValidCaptureSessionId(sessionId) || !relativePath) return false;
  const cleanSession = sessionId!.trim();
  const cleanPath = relativePath.trim();
  if (cleanPath.includes('\\') || cleanPath.includes('\0') || cleanPath.startsWith('/')) {
    return false;
  }
  const prefix = `rea_captures/${cleanSession}/`;
  if (!cleanPath.startsWith(prefix)) return false;
  const tail = cleanPath.slice(prefix.length);
  if (!tail || tail.includes('/') || tail === '.' || tail === '..') return false;
  return /^frame_\d{4}\.png$/.test(tail);
}

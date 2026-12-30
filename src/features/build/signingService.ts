/**
 * Zero-secret APK signing service facade.
 * Enforces strict secret-key hygiene, discloses that original private keys are
 * never recoverable, fails closed when no real signer backend is attached, and
 * validates signed output archive integrity.
 */

import { createSecurityLimitsFromPreset, sha256Hex } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';
import { findForbiddenSecretKeys, type SigningProfileSummary } from './buildContracts';

export interface ApkSignerBackend {
  readonly backendId: string;
  readonly executionTarget: 'NATIVE_ANDROID_JVM' | 'OPTIONAL_HOST_WORKER';
  isAvailable(): boolean;
  sign(request: {
    projectId: string;
    snapshotId: string;
    profile: SigningProfileSummary;
    alignedApkBytes: Uint8Array;
  }): Promise<
    | {
        ok: true;
        signedApkBytes: Uint8Array;
        signerCertSha256: string;
        schemesApplied: ReadonlyArray<'v1' | 'v2' | 'v3'>;
      }
    | { ok: false; code: string; message: string }
  >;
}

export type SignAlignedApkResult =
  | {
      ok: true;
      backendId: string;
      signedApkBytes: Uint8Array;
      signedApkSha256: string;
      signerCertSha256: string;
      schemesApplied: ReadonlyArray<'v1' | 'v2' | 'v3'>;
      signingIdentityChanged: boolean;
      originalPrivateKeyRecoverable: false;
      warnings: string[];
    }
  | {
      ok: false;
      code:
        | 'SECRET_KEY_HYGIENE_VIOLATION'
        | 'SIGNING_ENGINE_UNAVAILABLE'
        | 'SIGNER_BACKEND_FAILED'
        | 'SIGNED_ARCHIVE_INVALID';
      message: string;
      originalPrivateKeyRecoverable: false;
      forbiddenKeyPaths?: string[];
    };

export function validateSigningProfileHygiene(profile: SigningProfileSummary): {
  ok: boolean;
  forbiddenKeyPaths: string[];
} {
  const forbiddenKeyPaths = findForbiddenSecretKeys(profile);
  return {
    ok: forbiddenKeyPaths.length === 0,
    forbiddenKeyPaths,
  };
}

export async function signAlignedApk(request: {
  projectId: string;
  snapshotId: string;
  profile: SigningProfileSummary;
  alignedApkBytes: Uint8Array;
  baselineSignerCertSha256?: string | null;
  backend?: ApkSignerBackend | null;
}): Promise<SignAlignedApkResult> {
  const hygiene = validateSigningProfileHygiene(request.profile);
  if (!hygiene.ok) {
    return {
      ok: false,
      code: 'SECRET_KEY_HYGIENE_VIOLATION',
      message: `Signing profile contains forbidden secret key(s): ${hygiene.forbiddenKeyPaths.join(', ')}`,
      originalPrivateKeyRecoverable: false,
      forbiddenKeyPaths: hygiene.forbiddenKeyPaths,
    };
  }

  if (!request.backend || !request.backend.isAvailable()) {
    return {
      ok: false,
      code: 'SIGNING_ENGINE_UNAVAILABLE',
      message:
        'No real APK signing engine (e.g. apksig / apksigner) is available. Original private keys are never recoverable from an imported APK.',
      originalPrivateKeyRecoverable: false,
    };
  }

  const signed = await request.backend.sign({
    projectId: request.projectId,
    snapshotId: request.snapshotId,
    profile: request.profile,
    alignedApkBytes: request.alignedApkBytes,
  });
  if (!signed.ok) {
    return {
      ok: false,
      code: 'SIGNER_BACKEND_FAILED',
      message: signed.message,
      originalPrivateKeyRecoverable: false,
    };
  }

  const limits = createSecurityLimitsFromPreset('STANDARD');
  const zipCheck = inspectZipStructure(signed.signedApkBytes, limits, 'signed_apk_check');
  if (!zipCheck.ok) {
    return {
      ok: false,
      code: 'SIGNED_ARCHIVE_INVALID',
      message: `Signed APK output failed ZIP integrity check: ${zipCheck.error.userMessage}`,
      originalPrivateKeyRecoverable: false,
    };
  }

  const signingIdentityChanged = Boolean(
    request.baselineSignerCertSha256 &&
      request.baselineSignerCertSha256.toLowerCase() !== signed.signerCertSha256.toLowerCase(),
  );
  const warnings: string[] = [];
  if (signingIdentityChanged) {
    warnings.push(
      'Signer certificate SHA-256 changed compared to baseline APK; Android will require uninstalling the original app before installing this build.',
    );
  }

  const signedApkSha256 = await sha256Hex(signed.signedApkBytes);
  return {
    ok: true,
    backendId: request.backend.backendId,
    signedApkBytes: signed.signedApkBytes,
    signedApkSha256,
    signerCertSha256: signed.signerCertSha256.toLowerCase(),
    schemesApplied: [...signed.schemesApplied],
    signingIdentityChanged,
    originalPrivateKeyRecoverable: false,
    warnings,
  };
}

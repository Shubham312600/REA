/**
 * Zero-secret APK signing service contract.
 * Rejects any object containing forbidden secret keys and always discloses that
 * the original author's private signing key can never be recovered from an APK.
 */

import { createSecurityLimitsFromPreset } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';
import {
  findForbiddenSecretKeys,
  sha256HexBytes,
  type ExecutionTarget,
  type SigningProfileSummary,
} from './buildContracts';

export interface ApkSignerBackend {
  backendId: string;
  executionTarget: ExecutionTarget;
  isAvailable: () => boolean;
  sign: (input: {
    projectId: string;
    snapshotId: string;
    profile: SigningProfileSummary;
    alignedApkBytes: Uint8Array;
  }) => Promise<
    | {
        ok: true;
        signedApkBytes: Uint8Array;
        signerCertSha256: string;
        schemesApplied: readonly string[];
      }
    | { ok: false; code: string; message: string }
  >;
}

export async function signAlignedApk(input: {
  projectId: string;
  snapshotId: string;
  profile: SigningProfileSummary;
  alignedApkBytes: Uint8Array;
  baselineSignerCertSha256?: string | null;
  backend?: ApkSignerBackend | null;
}): Promise<
  | {
      ok: true;
      signedApkBytes: Uint8Array;
      sha256Hex: string;
      signerCertSha256: string;
      schemesApplied: string[];
      signingIdentityChanged: boolean;
      originalPrivateKeyRecoverable: false;
      warnings: string[];
    }
  | {
      ok: false;
      code:
        | 'SECRET_KEY_HYGIENE_VIOLATION'
        | 'SIGNING_ENGINE_UNAVAILABLE'
        | 'SIGNING_FAILED'
        | 'SIGNED_ARCHIVE_INVALID';
      message: string;
      originalPrivateKeyRecoverable: false;
    }
> {
  const forbidden = findForbiddenSecretKeys(input.profile);
  if (forbidden.length > 0) {
    return {
      ok: false,
      code: 'SECRET_KEY_HYGIENE_VIOLATION',
      message: `Signing profile rejected forbidden secret key(s): ${forbidden.join(', ')}.`,
      originalPrivateKeyRecoverable: false,
    };
  }

  if (!input.backend || !input.backend.isAvailable()) {
    return {
      ok: false,
      code: 'SIGNING_ENGINE_UNAVAILABLE',
      message: 'No apksigner/signing backend is available in this runtime.',
      originalPrivateKeyRecoverable: false,
    };
  }

  const signed = await input.backend.sign({
    projectId: input.projectId,
    snapshotId: input.snapshotId,
    profile: input.profile,
    alignedApkBytes: input.alignedApkBytes,
  });
  if (!signed.ok) {
    return {
      ok: false,
      code: 'SIGNING_FAILED',
      message: signed.message,
      originalPrivateKeyRecoverable: false,
    };
  }

  const limits = createSecurityLimitsFromPreset('WORKSTATION');
  const check = inspectZipStructure(signed.signedApkBytes, limits, 'signed-apk');
  if (!check.ok) {
    return {
      ok: false,
      code: 'SIGNED_ARCHIVE_INVALID',
      message: `Signed APK output failed ZIP integrity check: ${check.error.userMessage}`,
      originalPrivateKeyRecoverable: false,
    };
  }

  const baseline = input.baselineSignerCertSha256?.trim().toLowerCase() ?? null;
  const current = signed.signerCertSha256.trim().toLowerCase();
  const signingIdentityChanged = Boolean(baseline && current && baseline !== current);
  const warnings: string[] = [];
  if (signingIdentityChanged) {
    warnings.push(
      'Signer certificate SHA-256 changed relative to the baseline APK; in-place update will fail unless the original app is uninstalled first.',
    );
  }

  const sha256Hex = await sha256HexBytes(signed.signedApkBytes);

  return {
    ok: true,
    signedApkBytes: signed.signedApkBytes,
    sha256Hex,
    signerCertSha256: current,
    schemesApplied: [...signed.schemesApplied],
    signingIdentityChanged,
    originalPrivateKeyRecoverable: false,
    warnings,
  };
}

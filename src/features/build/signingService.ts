import { createSecurityLimitsFromPreset } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';
import {
  findForbiddenSecretKeys,
  type BuildExecutionTarget,
  type SigningProfileSummary,
} from './buildContracts';

export interface ApkSignerBackend {
  backendId: string;
  executionTarget: BuildExecutionTarget;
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
        schemesApplied: string[];
      }
    | { ok: false; code: string; message: string }
  >;
}

export type SignApkResult =
  | {
      ok: true;
      backendId: string;
      executionTarget: BuildExecutionTarget;
      signedApkBytes: Uint8Array;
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
    };

export async function signAlignedApk(input: {
  projectId: string;
  snapshotId: string;
  profile: SigningProfileSummary;
  alignedApkBytes: Uint8Array;
  baselineSignerCertSha256?: string | null;
  backend?: ApkSignerBackend | null;
}): Promise<SignApkResult> {
  const forbidden = findForbiddenSecretKeys(input.profile);
  if (forbidden.length > 0) {
    return {
      ok: false,
      code: 'SECRET_KEY_HYGIENE_VIOLATION',
      message: `Signing profile contains forbidden secret field(s): ${forbidden.join(', ')}.`,
      originalPrivateKeyRecoverable: false,
    };
  }

  const backend = input.backend ?? null;
  if (!backend || !backend.isAvailable()) {
    return {
      ok: false,
      code: 'SIGNING_ENGINE_UNAVAILABLE',
      message:
        'No verified APK signing backend (apksig/apksigner) is available on this runtime.',
      originalPrivateKeyRecoverable: false,
    };
  }

  const signed = await backend.sign({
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

  const zipCheck = inspectZipStructure(signed.signedApkBytes, createSecurityLimitsFromPreset('STANDARD'), 'signed-apk');
  if (!zipCheck.ok) {
    return {
      ok: false,
      code: 'SIGNED_ARCHIVE_INVALID',
      message: 'Signed APK output failed independent ZIP structure validation.',
      originalPrivateKeyRecoverable: false,
    };
  }

  const baseCert = input.baselineSignerCertSha256?.trim().toLowerCase() ?? null;
  const newCert = signed.signerCertSha256.trim().toLowerCase();
  const signingIdentityChanged = Boolean(baseCert && newCert && baseCert !== newCert);
  const warnings: string[] = [];
  if (signingIdentityChanged) {
    warnings.push(
      'Signing certificate SHA-256 changed compared to the original APK. Android cannot update in place across different signers; uninstall the existing app first.',
    );
  }

  return {
    ok: true,
    backendId: backend.backendId,
    executionTarget: backend.executionTarget,
    signedApkBytes: signed.signedApkBytes,
    signerCertSha256: newCert,
    schemesApplied: signed.schemesApplied,
    signingIdentityChanged,
    originalPrivateKeyRecoverable: false,
    warnings,
  };
}

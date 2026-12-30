/**
 * Independent 7-gate built APK verifier.
 * Refuses to mark `installableCandidate = true` unless every structural, alignment,
 * manifest, resource, DEX, reconciliation, and cryptographic signature gate passes.
 */

import { inflateSync } from 'fflate';
import { createSecurityLimitsFromPreset } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';
import {
  extractApkInventory,
  reconcileArchiveEntries,
  type ApkInventorySuccess,
} from './apkInventory';
import {
  validateCompiledArscTable,
  validateCompiledBinaryXml,
} from './binaryXmlValidator';
import { verifyDexSet } from './dexVerifier';
import { verifyApkAlignment } from './zipAligner';

export type VerificationGateId =
  | 'ZIP_STRUCTURE'
  | 'INVENTORY_RECONCILIATION'
  | 'ALIGNMENT'
  | 'MANIFEST_AXML'
  | 'RESOURCES_ARSC'
  | 'DEX_INTEGRITY'
  | 'APK_SIGNATURE';

export interface VerificationGateCheck {
  id: VerificationGateId;
  label: string;
  passed: boolean;
  detail: string;
}

export interface ExternalSignatureVerificationEvidence {
  verified: boolean;
  signerCertSha256: string | null;
  schemesVerified: readonly string[];
  detail: string;
}

export interface IndependentApkVerificationReport {
  allChecksPassed: boolean;
  installableCandidate: boolean;
  signingIdentityChanged: boolean;
  checks: VerificationGateCheck[];
  summary: string;
  verifiedAtIso: string;
}

function readZipEntryBytes(
  apkBytes: Uint8Array,
  localHeaderOffset: number,
  compressionMethod: number,
  compressedSize: number,
): Uint8Array {
  const view = new DataView(apkBytes.buffer, apkBytes.byteOffset, apkBytes.byteLength);
  const nameLen = view.getUint16(localHeaderOffset + 26, true);
  const extraLen = view.getUint16(localHeaderOffset + 28, true);
  const start = localHeaderOffset + 30 + nameLen + extraLen;
  const slice = apkBytes.subarray(start, start + compressedSize);
  return compressionMethod === 0 ? new Uint8Array(slice) : inflateSync(slice);
}

export async function verifyBuiltApkIndependently(
  apkBytes: Uint8Array,
  options?: {
    baselineInventory?: ApkInventorySuccess | null;
    baselineSignerCertSha256?: string | null;
    alignNative16Kb?: boolean;
    signatureVerification?: ExternalSignatureVerificationEvidence | null;
    nowIso?: string;
  },
): Promise<IndependentApkVerificationReport> {
  const alignNative16Kb = options?.alignNative16Kb ?? true;
  const verifiedAtIso = options?.nowIso ?? new Date().toISOString();
  const limits = createSecurityLimitsFromPreset('WORKSTATION');
  const checks: VerificationGateCheck[] = [];

  const zip = inspectZipStructure(apkBytes, limits, 'independent-verifier');
  checks.push({
    id: 'ZIP_STRUCTURE',
    label: 'ZIP Structure & Integrity',
    passed: zip.ok,
    detail: zip.ok
      ? `${zip.entryCount} entries validated cleanly.`
      : zip.error.userMessage,
  });

  if (!zip.ok) {
    return {
      allChecksPassed: false,
      installableCandidate: false,
      signingIdentityChanged: false,
      checks,
      summary: 'ZIP structure verification failed; remaining gates skipped.',
      verifiedAtIso,
    };
  }

  const candInv = await extractApkInventory(apkBytes, { targetApi: alignNative16Kb ? 35 : 34 });
  if (options?.baselineInventory && candInv.ok) {
    const rec = reconcileArchiveEntries(options.baselineInventory, candInv, {
      expectUnsignedCandidate: !options.signatureVerification?.verified,
    });
    checks.push({
      id: 'INVENTORY_RECONCILIATION',
      label: 'Baseline Inventory Reconciliation',
      passed: rec.reconciled,
      detail: rec.reconciled
        ? 'No unexpected dropped entries or alignment regressions.'
        : `Dropped=${rec.unexpectedDroppedPaths.length}, unstrippedSigs=${rec.unstrippedSignaturePaths.length}, alignmentRegressed=${rec.alignmentRegressedPaths.length}.`,
    });
  } else {
    checks.push({
      id: 'INVENTORY_RECONCILIATION',
      label: 'Baseline Inventory Reconciliation',
      passed: candInv.ok,
      detail: candInv.ok
        ? `Indexed ${candInv.entryCount} entries without baseline diff.`
        : candInv.message,
    });
  }

  const alignment = verifyApkAlignment(apkBytes, { alignNative16Kb });
  checks.push({
    id: 'ALIGNMENT',
    label: alignNative16Kb ? '4-Byte / 16 KiB Zip Alignment' : '4-Byte / 4 KiB Zip Alignment',
    passed: alignment.ok,
    detail: alignment.ok
      ? `All ${alignment.checkedStoredEntries} stored entries aligned.`
      : `${alignment.misalignedEntries.length} stored entry/entries misaligned.`,
  });

  const manifestMeta = zip.entries.find((e) => e.normalizedPath === 'AndroidManifest.xml');
  if (!manifestMeta) {
    checks.push({
      id: 'MANIFEST_AXML',
      label: 'AndroidManifest.xml Binary XML',
      passed: false,
      detail: 'AndroidManifest.xml entry is missing.',
    });
  } else {
    const mBytes = readZipEntryBytes(
      apkBytes,
      manifestMeta.localHeaderOffset,
      manifestMeta.compressionMethod,
      manifestMeta.compressedSize,
    );
    const mReport = validateCompiledBinaryXml(mBytes, 'AndroidManifest.xml');
    checks.push({
      id: 'MANIFEST_AXML',
      label: 'AndroidManifest.xml Binary XML',
      passed: mReport.ok,
      detail: mReport.ok
        ? `${mReport.elementCount} element(s), depth ${mReport.maxDepth}.`
        : mReport.issues.map((i) => i.code).join(', '),
    });
  }

  const arscMeta = zip.entries.find((e) => e.normalizedPath === 'resources.arsc');
  if (!arscMeta) {
    checks.push({
      id: 'RESOURCES_ARSC',
      label: 'resources.arsc Table',
      passed: false,
      detail: 'resources.arsc entry is missing.',
    });
  } else {
    const aBytes = readZipEntryBytes(
      apkBytes,
      arscMeta.localHeaderOffset,
      arscMeta.compressionMethod,
      arscMeta.compressedSize,
    );
    const aReport = validateCompiledArscTable(aBytes, 'resources.arsc');
    checks.push({
      id: 'RESOURCES_ARSC',
      label: 'resources.arsc Table',
      passed: aReport.ok,
      detail: aReport.ok
        ? `${aReport.packages.length} package(s), ${aReport.globalStringCount} string(s).`
        : aReport.issues.map((i) => i.code).join(', '),
    });
  }

  const dexMetas = zip.entries.filter((e) => /^classes\d*\.dex$/.test(e.normalizedPath));
  const dexFiles = dexMetas.map((meta) => ({
    entryName: meta.normalizedPath,
    bytes: readZipEntryBytes(
      apkBytes,
      meta.localHeaderOffset,
      meta.compressionMethod,
      meta.compressedSize,
    ),
  }));
  const dexReport = await verifyDexSet(dexFiles);
  checks.push({
    id: 'DEX_INTEGRITY',
    label: 'DEX Checksums & Multi-DEX Set',
    passed: dexReport.ok,
    detail: dexReport.ok
      ? `${dexReport.totalDexFiles} DEX file(s), ${dexReport.totalClasses} class(es) verified.`
      : [
          ...dexReport.setIssues.map((i) => i.code),
          ...dexReport.fileReports.flatMap((r) => r.issues.map((i) => i.code)),
        ].join(', '),
  });

  const sigEvidence = options?.signatureVerification ?? null;
  const sigPassed = Boolean(sigEvidence?.verified && sigEvidence.signerCertSha256);
  const baselineCert = options?.baselineSignerCertSha256?.trim().toLowerCase() ?? null;
  const candCert = sigEvidence?.signerCertSha256?.trim().toLowerCase() ?? null;
  const signingIdentityChanged = Boolean(baselineCert && candCert && baselineCert !== candCert);

  checks.push({
    id: 'APK_SIGNATURE',
    label: 'APK Signature Verification',
    passed: sigPassed,
    detail: sigPassed
      ? `Verified schemes: ${sigEvidence!.schemesVerified.join(', ') || 'verified'}. ${sigEvidence!.detail}`
      : 'APK signature has not been verified by an external signing verifier; cannot mark installableCandidate=true.',
  });

  const allChecksPassed = checks.every((c) => c.passed);
  const failedCount = checks.filter((c) => !c.passed).length;

  return {
    allChecksPassed,
    installableCandidate: allChecksPassed && sigPassed,
    signingIdentityChanged,
    checks,
    summary: allChecksPassed
      ? 'All 7 independent verification gates passed (installable candidate).'
      : `${failedCount} of ${checks.length} verification gate(s) failed or pending.`,
    verifiedAtIso,
  };
}

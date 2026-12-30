/**
 * Independent 7-gate post-build APK verifier.
 * Unsigned APKs are strictly rejected from `installableCandidate`.
 */

import type { SecurityLimits } from '../../core/models';
import { createSecurityLimitsFromPreset, sha256Hex } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';
import type { RebuildVerificationCheck } from '../../engines/rebuildPipelineEngine';
import {
  extractApkInventory,
  reconcileArchiveEntries,
  type ApkInventoryReport,
  type ArchiveReconciliationReport,
} from './apkInventory';
import { extractRawApkEntries } from './apkPackager';
import {
  validateCompiledArscTable,
  validateCompiledBinaryXml,
  type ArscValidationReport,
  type BinaryXmlValidationReport,
} from './binaryXmlValidator';
import { verifyDexSet, type DexSetVerificationReport } from './dexVerifier';
import { verifyApkAlignment, type ApkAlignmentVerificationReport } from './zipAligner';

export interface ExternalSignatureVerificationInput {
  verified: boolean;
  signerCertSha256: string | null;
  schemesVerified: ReadonlyArray<'v1' | 'v2' | 'v3'>;
  detail: string;
}

export interface IndependentApkVerificationReport {
  allChecksPassed: boolean;
  installableCandidate: boolean;
  outputSha256: string;
  byteSize: number;
  signingIdentityChanged: boolean;
  checks: RebuildVerificationCheck[];
  inventory: ApkInventoryReport | null;
  reconciliation: ArchiveReconciliationReport | null;
  alignmentReport: ApkAlignmentVerificationReport | null;
  manifestReport: BinaryXmlValidationReport | null;
  arscReport: ArscValidationReport | null;
  dexReport: DexSetVerificationReport | null;
  summary: string;
}

export async function verifyBuiltApkIndependently(
  apkBytes: Uint8Array,
  options?: {
    baselineInventory?: ApkInventoryReport | null;
    baselineSignerCertSha256?: string | null;
    allowedRemovedPaths?: ReadonlySet<string>;
    alignNative16Kb?: boolean;
    signatureVerification?: ExternalSignatureVerificationInput | null;
    limits?: SecurityLimits;
  },
): Promise<IndependentApkVerificationReport> {
  const limits = options?.limits ?? createSecurityLimitsFromPreset('STANDARD');
  const alignNative16Kb = options?.alignNative16Kb ?? true;
  const outputSha256 = await sha256Hex(apkBytes);
  const checks: RebuildVerificationCheck[] = [];

  // Gate 1: ZIP Structure
  const zipCheck = inspectZipStructure(apkBytes, limits, 'independent_verify');
  if (!zipCheck.ok) {
    checks.push({
      id: 'ZIP_STRUCTURE',
      label: 'ZIP Archive Structure',
      passed: false,
      severity: 'ERROR',
      detail: zipCheck.error.userMessage,
    });
    return {
      allChecksPassed: false,
      installableCandidate: false,
      outputSha256,
      byteSize: apkBytes.byteLength,
      signingIdentityChanged: false,
      checks,
      inventory: null,
      reconciliation: null,
      alignmentReport: null,
      manifestReport: null,
      arscReport: null,
      dexReport: null,
      summary: `ZIP structure verification failed: ${zipCheck.error.userMessage}`,
    };
  }
  checks.push({
    id: 'ZIP_STRUCTURE',
    label: 'ZIP Archive Structure',
    passed: true,
    severity: 'INFO',
    detail: `ZIP central directory and ${zipCheck.entries.length} entries passed structural checks.`,
  });

  // Gate 2: Inventory & Reconciliation
  const invRes = await extractApkInventory(apkBytes, {
    targetApi: alignNative16Kb ? 35 : 34,
    limits,
  });
  const inventory = invRes.ok ? invRes : null;
  let reconciliation: ArchiveReconciliationReport | null = null;
  if (!inventory) {
    checks.push({
      id: 'INVENTORY_RECONCILIATION',
      label: 'Inventory Reconciliation',
      passed: false,
      severity: 'ERROR',
      detail: 'Failed to extract candidate APK inventory.',
    });
  } else if (options?.baselineInventory) {
    reconciliation = reconcileArchiveEntries(options.baselineInventory, inventory, {
      expectUnsignedCandidate: !options.signatureVerification?.verified,
      allowedRemovedPaths: options.allowedRemovedPaths,
    });
    checks.push({
      id: 'INVENTORY_RECONCILIATION',
      label: 'Inventory Reconciliation',
      passed: reconciliation.reconciled,
      severity: reconciliation.reconciled ? 'INFO' : 'ERROR',
      detail: reconciliation.summary,
    });
  } else {
    checks.push({
      id: 'INVENTORY_RECONCILIATION',
      label: 'Inventory Reconciliation',
      passed: true,
      severity: 'INFO',
      detail: `Inventory extracted (${inventory.entryCount} entries); no baseline provided for diff reconciliation.`,
    });
  }

  // Gate 3: Alignment
  const alignmentReport = verifyApkAlignment(apkBytes, { alignNative16Kb, limits });
  checks.push({
    id: 'ALIGNMENT',
    label: alignNative16Kb ? '4-Byte / 16 KiB Zip Alignment' : '4-Byte / 4 KiB Zip Alignment',
    passed: alignmentReport.ok,
    severity: alignmentReport.ok ? 'INFO' : 'ERROR',
    detail: alignmentReport.ok
      ? `All ${alignmentReport.checkedStoredEntries} uncompressed entries aligned.`
      : `${alignmentReport.misalignedEntries.length} uncompressed entry/entries misaligned.`,
  });

  const rawEntries = extractRawApkEntries(apkBytes, limits);
  const byPath = new Map<string, Uint8Array>();
  if (rawEntries.ok) {
    for (const entry of rawEntries.entries) {
      byPath.set(entry.path, entry.data);
    }
  }

  // Gate 4: Manifest AXML
  const manifestBytes = byPath.get('AndroidManifest.xml');
  const manifestReport = manifestBytes
    ? validateCompiledBinaryXml(manifestBytes, 'AndroidManifest.xml')
    : null;
  checks.push({
    id: 'MANIFEST_AXML',
    label: 'Binary AndroidManifest.xml',
    passed: Boolean(manifestReport?.ok),
    severity: manifestReport?.ok ? 'INFO' : 'ERROR',
    detail: !manifestReport
      ? 'AndroidManifest.xml is missing from archive.'
      : manifestReport.ok
        ? `Manifest AXML valid (${manifestReport.elementCount} element(s), depth ${manifestReport.maxDepth}).`
        : manifestReport.issues.map((i) => i.message).join('; '),
  });

  // Gate 5: resources.arsc
  const arscBytes = byPath.get('resources.arsc');
  const arscReport = arscBytes ? validateCompiledArscTable(arscBytes, 'resources.arsc') : null;
  checks.push({
    id: 'RESOURCES_ARSC',
    label: 'Compiled resources.arsc',
    passed: arscBytes ? Boolean(arscReport?.ok) : true,
    severity: arscBytes ? (arscReport?.ok ? 'INFO' : 'ERROR') : 'WARNING',
    detail: !arscBytes
      ? 'No resources.arsc present in archive.'
      : arscReport?.ok
        ? `resources.arsc valid (${arscReport.packages.length} package(s), ${arscReport.globalStringCount} global string(s)).`
        : (arscReport?.issues.map((i) => i.message).join('; ') ?? 'Invalid resources.arsc.'),
  });

  // Gate 6: DEX Integrity
  const dexFiles: Array<{ entryName: string; bytes: Uint8Array }> = [];
  for (const [path, data] of byPath.entries()) {
    if (/^classes\d*\.dex$/.test(path)) {
      dexFiles.push({ entryName: path, bytes: data });
    }
  }
  const dexReport = await verifyDexSet(dexFiles);
  checks.push({
    id: 'DEX_INTEGRITY',
    label: 'DEX Binary Integrity',
    passed: dexFiles.length > 0 && dexReport.ok,
    severity: dexFiles.length > 0 && dexReport.ok ? 'INFO' : 'ERROR',
    detail:
      dexFiles.length === 0
        ? 'No classes*.dex entries found in archive.'
        : dexReport.ok
          ? `${dexReport.totalDexFiles} DEX file(s) passed Adler-32, SHA-1, bounds, and continuity checks.`
          : [
              ...dexReport.setIssues.map((i) => i.message),
              ...dexReport.results.flatMap((r) => r.issues.map((i) => i.message)),
            ].join('; '),
  });

  // Gate 7: Signature Verification
  const sig = options?.signatureVerification ?? null;
  const sigVerified = Boolean(sig?.verified);
  const signingIdentityChanged = Boolean(
    sigVerified &&
      options?.baselineSignerCertSha256 &&
      sig?.signerCertSha256 &&
      options.baselineSignerCertSha256.toLowerCase() !== sig.signerCertSha256.toLowerCase(),
  );
  checks.push({
    id: 'APK_SIGNATURE',
    label: 'APK Cryptographic Signature',
    passed: sigVerified,
    severity: sigVerified ? (signingIdentityChanged ? 'WARNING' : 'INFO') : 'ERROR',
    detail: sigVerified
      ? `Verified via external signature report (${sig?.schemesVerified.join(', ') || 'verified'}): ${sig?.detail ?? ''}`
      : 'APK is unsigned or signature has not been cryptographically verified; cannot be marked installable.',
  });

  const allChecksPassed = checks.every((c) => c.passed);
  const installableCandidate = allChecksPassed && sigVerified;

  return {
    allChecksPassed,
    installableCandidate,
    outputSha256,
    byteSize: apkBytes.byteLength,
    signingIdentityChanged,
    checks,
    inventory,
    reconciliation,
    alignmentReport,
    manifestReport,
    arscReport,
    dexReport,
    summary: installableCandidate
      ? 'All 7 independent verification gates passed (installable candidate).'
      : `Verification incomplete (${checks.filter((c) => !c.passed).length} gate(s) failed; installableCandidate=false).`,
  };
}

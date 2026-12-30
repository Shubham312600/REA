import { createSecurityLimitsFromPreset } from '../../core/security';
import { inspectZipStructure } from '../../engines/archiveIntegrityEngine';
import {
  extractApkInventory,
  reconcileArchiveEntries,
  type ApkInventory,
} from './apkInventory';
import { extractRawApkEntries } from './apkPackager';
import { validateCompiledArscTable, validateCompiledBinaryXml } from './binaryXmlValidator';
import { verifyDexSet } from './dexVerifier';
import { verifyApkAlignment } from './zipAligner';

export type VerificationCheckId =
  | 'ZIP_STRUCTURE'
  | 'INVENTORY_RECONCILIATION'
  | 'ALIGNMENT'
  | 'MANIFEST_AXML'
  | 'RESOURCES_ARSC'
  | 'DEX_INTEGRITY'
  | 'APK_SIGNATURE';

export interface VerificationGateCheck {
  id: VerificationCheckId;
  label: string;
  passed: boolean;
  detail: string;
}

export interface SignatureVerificationEvidence {
  verified: boolean;
  signerCertSha256: string | null;
  schemesVerified: string[];
  detail: string;
}

export interface IndependentApkVerificationReport {
  allChecksPassed: boolean;
  installableCandidate: boolean;
  signingIdentityChanged: boolean;
  checks: VerificationGateCheck[];
  summary: string;
}

export async function verifyBuiltApkIndependently(
  apkBytes: Uint8Array,
  options?: {
    baselineInventory?: ApkInventory | null;
    baselineSignerCertSha256?: string | null;
    alignNative16Kb?: boolean;
    signatureVerification?: SignatureVerificationEvidence | null;
  },
): Promise<IndependentApkVerificationReport> {
  const alignNative16Kb = options?.alignNative16Kb ?? true;
  const checks: VerificationGateCheck[] = [];

  // 1. ZIP structure
  const zip = inspectZipStructure(apkBytes, createSecurityLimitsFromPreset('STANDARD'), 'independent-verifier');
  checks.push({
    id: 'ZIP_STRUCTURE',
    label: 'ZIP Archive Structure',
    passed: zip.ok,
    detail: zip.ok
      ? `${zip.entries.length} entries validated.`
      : zip.error.userMessage ?? 'Invalid ZIP archive structure.',
  });

  // 2. Inventory reconciliation
  const candInv = zip.ok ? await extractApkInventory(apkBytes) : null;
  if (!zip.ok || !candInv || !candInv.ok) {
    checks.push({
      id: 'INVENTORY_RECONCILIATION',
      label: 'Inventory Reconciliation',
      passed: false,
      detail: 'Skipped due to invalid ZIP archive.',
    });
  } else if (options?.baselineInventory) {
    const rec = reconcileArchiveEntries(options.baselineInventory, candInv, {
      expectUnsignedCandidate: !options.signatureVerification?.verified,
    });
    const issues: string[] = [];
    if (rec.unexpectedDroppedPaths.length > 0) {
      issues.push(`dropped: ${rec.unexpectedDroppedPaths.join(', ')}`);
    }
    if (rec.alignmentRegressedPaths.length > 0) {
      issues.push(`compression regressed: ${rec.alignmentRegressedPaths.join(', ')}`);
    }
    if (rec.unstrippedSignaturePaths.length > 0) {
      issues.push(`stale signatures: ${rec.unstrippedSignaturePaths.join(', ')}`);
    }
    checks.push({
      id: 'INVENTORY_RECONCILIATION',
      label: 'Inventory Reconciliation',
      passed: rec.reconciled,
      detail: rec.reconciled
        ? `Reconciled cleanly (${rec.modifiedPaths.length} modified, ${rec.addedPaths.length} added).`
        : `Reconciliation failed (${issues.join('; ')}).`,
    });
  } else {
    checks.push({
      id: 'INVENTORY_RECONCILIATION',
      label: 'Inventory Reconciliation',
      passed: true,
      detail: 'No baseline inventory provided; candidate entries parsed cleanly.',
    });
  }

  // 3. Alignment (4-byte & 4 KiB / 16 KiB)
  const alignment = verifyApkAlignment(apkBytes, { alignNative16Kb });
  checks.push({
    id: 'ALIGNMENT',
    label: alignNative16Kb ? '4-Byte & 16 KiB Alignment' : '4-Byte & 4 KiB Alignment',
    passed: alignment.ok,
    detail: alignment.ok
      ? `${alignment.alignedEntries}/${alignment.checkedStoredEntries} stored entries aligned.`
      : `${alignment.misalignedEntries.length} misaligned entry(s): ${alignment.misalignedEntries.map((m) => m.path).join(', ')}.`,
  });

  // Extract raw entries for binary checks
  const extracted = zip.ok ? extractRawApkEntries(apkBytes) : null;
  const entryMap = new Map<string, Uint8Array>();
  if (extracted?.ok) {
    for (const e of extracted.entries) {
      entryMap.set(e.path, e.data);
    }
  }

  // 4. Manifest AXML
  const manifestBytes = entryMap.get('AndroidManifest.xml');
  if (!manifestBytes) {
    checks.push({
      id: 'MANIFEST_AXML',
      label: 'AndroidManifest.xml (AXML)',
      passed: false,
      detail: 'AndroidManifest.xml is missing from the archive.',
    });
  } else {
    const manifestReport = validateCompiledBinaryXml(manifestBytes, 'AndroidManifest.xml');
    checks.push({
      id: 'MANIFEST_AXML',
      label: 'AndroidManifest.xml (AXML)',
      passed: manifestReport.ok,
      detail: manifestReport.ok
        ? `Valid AXML (${manifestReport.elementCount} element(s), ${manifestReport.stringCount} strings).`
        : manifestReport.issues.map((i) => i.code).join(', '),
    });
  }

  // 5. resources.arsc
  const arscBytes = entryMap.get('resources.arsc');
  if (!arscBytes) {
    checks.push({
      id: 'RESOURCES_ARSC',
      label: 'Resource Table (resources.arsc)',
      passed: false,
      detail: 'resources.arsc is missing from the archive.',
    });
  } else {
    const arscReport = validateCompiledArscTable(arscBytes, 'resources.arsc');
    checks.push({
      id: 'RESOURCES_ARSC',
      label: 'Resource Table (resources.arsc)',
      passed: arscReport.ok,
      detail: arscReport.ok
        ? `Valid ARSC (${arscReport.packages.length} package(s)).`
        : arscReport.issues.map((i) => i.code).join(', '),
    });
  }

  // 6. DEX Integrity
  const dexEntries = [...entryMap.entries()]
    .filter(([name]) => /^classes\d*\.dex$/.test(name))
    .map(([entryName, bytes]) => ({ entryName, bytes }));
  if (dexEntries.length === 0) {
    checks.push({
      id: 'DEX_INTEGRITY',
      label: 'DEX Binary Integrity',
      passed: false,
      detail: 'No classes*.dex entries found.',
    });
  } else {
    const dexReport = await verifyDexSet(dexEntries);
    const issueCodes = [
      ...dexReport.setIssues.map((i) => `${i.entryName}:${i.code}`),
      ...dexReport.results.flatMap((r) => r.issues.map((i) => `${i.entryName}:${i.code}`)),
    ];
    checks.push({
      id: 'DEX_INTEGRITY',
      label: 'DEX Binary Integrity',
      passed: dexReport.ok,
      detail: dexReport.ok
        ? `${dexReport.totalDexFiles} DEX file(s), ${dexReport.totalClasses} class(es) verified.`
        : `DEX verification failed (${issueCodes.join(', ')}).`,
    });
  }

  // 7. Signature verification (never fabricated)
  const sig = options?.signatureVerification ?? null;
  const sigPassed = Boolean(sig && sig.verified && sig.signerCertSha256);
  checks.push({
    id: 'APK_SIGNATURE',
    label: 'Cryptographic APK Signature',
    passed: sigPassed,
    detail: sigPassed
      ? `Verified (${sig!.schemesVerified.join(', ') || 'external'}): ${sig!.detail}`
      : sig?.detail ?? 'APK is unsigned or cryptographic signature verification was not provided.',
  });

  const baseCert = options?.baselineSignerCertSha256?.trim().toLowerCase() ?? null;
  const newCert = sig?.signerCertSha256?.trim().toLowerCase() ?? null;
  const signingIdentityChanged = Boolean(baseCert && newCert && baseCert !== newCert);

  const allChecksPassed = checks.every((c) => c.passed);
  const failedLabels = checks.filter((c) => !c.passed).map((c) => c.label);

  return {
    allChecksPassed,
    installableCandidate: allChecksPassed,
    signingIdentityChanged,
    checks,
    summary: allChecksPassed
      ? `All ${checks.length} independent verification gates passed (installable candidate).`
      : `${failedLabels.length}/${checks.length} gate(s) failed: ${failedLabels.join(', ')}.`,
  };
}

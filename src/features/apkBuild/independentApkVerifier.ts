/**
 * Independent 7-gate built APK verifier (extended in Batch 8 with optional
 * output SHA-256 verification, static native ELF header checks, DEX version
 * continuity summary, and stale/orphaned META-INF signature detection).
 *
 * Refuses to mark `installableCandidate = true` unless every structural, alignment,
 * manifest, resource, DEX, reconciliation, signature, and enabled strict gate passes.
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
import { sha256HexBytes } from './buildContracts';
import { verifyDexSet } from './dexVerifier';
import { verifyApkAlignment } from './zipAligner';

export type VerificationGateId =
  | 'ZIP_STRUCTURE'
  | 'INVENTORY_RECONCILIATION'
  | 'ALIGNMENT'
  | 'MANIFEST_AXML'
  | 'RESOURCES_ARSC'
  | 'DEX_INTEGRITY'
  | 'APK_SIGNATURE'
  | 'OUTPUT_DIGEST_MATCH'
  | 'NATIVE_ELF_INTEGRITY'
  | 'SIGNATURE_HYGIENE';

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

export interface NativeElfSummaryEntry {
  normalizedPath: string;
  abi: string;
  isValidElfMagic: boolean;
  elfClass: 'ELF32' | 'ELF64' | 'UNKNOWN';
  machineLabel: string;
  abiMatchesMachine: boolean;
}

export interface NativeLibrariesVerificationSummary {
  totalLibraries: number;
  validElfCount: number;
  invalidElfPaths: string[];
  abiMismatchPaths: string[];
  entries: NativeElfSummaryEntry[];
}

export interface DexContinuitySummary {
  totalDexFiles: number;
  dexVersions: string[];
  missingIndices: number[];
  isContiguous: boolean;
}

export interface SignatureHygieneSummary {
  metaInfSignatureFiles: string[];
  hasManifestMf: boolean;
  hasCertBlock: boolean;
  hasSfFile: boolean;
  orphanedSignatureFiles: boolean;
  staleUnsignedSignaturesPresent: boolean;
}

export interface IndependentApkVerificationReport {
  allChecksPassed: boolean;
  installableCandidate: boolean;
  signingIdentityChanged: boolean;
  checks: VerificationGateCheck[];
  summary: string;
  verifiedAtIso: string;
  outputSha256Hex?: string;
  nativeLibrariesSummary?: NativeLibrariesVerificationSummary;
  dexContinuitySummary?: DexContinuitySummary;
  signatureHygiene?: SignatureHygieneSummary;
  evidenceMap?: Record<VerificationGateId, { status: 'PASS' | 'FAIL'; detail: string }>;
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

function inspectNativeElfHeader(normalizedPath: string, bytes: Uint8Array): NativeElfSummaryEntry {
  const match = /^lib\/([^/]+)\/[^/]+\.so$/.exec(normalizedPath);
  const abi = match?.[1] ?? 'unknown';
  const isValidElfMagic =
    bytes.byteLength >= 20 &&
    bytes[0] === 0x7f &&
    bytes[1] === 0x45 &&
    bytes[2] === 0x4c &&
    bytes[3] === 0x46;

  if (!isValidElfMagic) {
    return {
      normalizedPath,
      abi,
      isValidElfMagic: false,
      elfClass: 'UNKNOWN',
      machineLabel: 'INVALID_MAGIC',
      abiMatchesMachine: false,
    };
  }

  const eiClass = bytes[4];
  const elfClass: 'ELF32' | 'ELF64' | 'UNKNOWN' =
    eiClass === 1 ? 'ELF32' : eiClass === 2 ? 'ELF64' : 'UNKNOWN';
  const littleEndian = bytes[5] === 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eMachine = view.getUint16(18, littleEndian);

  let machineLabel = `EM_${eMachine}`;
  let abiMatchesMachine = true;
  if (eMachine === 183) {
    machineLabel = 'EM_AARCH64';
    abiMatchesMachine = abi === 'arm64-v8a';
  } else if (eMachine === 40) {
    machineLabel = 'EM_ARM';
    abiMatchesMachine = abi === 'armeabi-v7a' || abi === 'armeabi';
  } else if (eMachine === 62) {
    machineLabel = 'EM_X86_64';
    abiMatchesMachine = abi === 'x86_64';
  } else if (eMachine === 3) {
    machineLabel = 'EM_386';
    abiMatchesMachine = abi === 'x86';
  }

  return {
    normalizedPath,
    abi,
    isValidElfMagic: true,
    elfClass,
    machineLabel,
    abiMatchesMachine,
  };
}

function summarizeDexContinuity(dexFiles: Array<{ entryName: string; bytes: Uint8Array }>): DexContinuitySummary {
  const indices: number[] = [];
  const versionSet = new Set<string>();
  for (const dex of dexFiles) {
    const match = /^classes(\d*)\.dex$/.exec(dex.entryName);
    const idx = match?.[1] ? Number.parseInt(match[1], 10) : 1;
    indices.push(idx);
    if (dex.bytes.byteLength >= 7 && dex.bytes[0] === 0x64 && dex.bytes[1] === 0x65 && dex.bytes[2] === 0x78) {
      const ver = String.fromCharCode(dex.bytes[4], dex.bytes[5], dex.bytes[6]);
      if (/^\d{3}$/.test(ver)) versionSet.add(ver);
    }
  }
  const uniqueSorted = Array.from(new Set(indices)).sort((a, b) => a - b);
  const missingIndices: number[] = [];
  if (uniqueSorted.length > 0) {
    const maxIdx = uniqueSorted[uniqueSorted.length - 1]!;
    for (let i = 1; i <= maxIdx; i += 1) {
      if (!uniqueSorted.includes(i)) missingIndices.push(i);
    }
  }
  return {
    totalDexFiles: dexFiles.length,
    dexVersions: Array.from(versionSet).sort(),
    missingIndices,
    isContiguous: missingIndices.length === 0,
  };
}

function inspectSignatureHygiene(
  normalizedPaths: readonly string[],
  expectUnsignedCandidate: boolean,
): SignatureHygieneSummary {
  const metaInfSignatureFiles = normalizedPaths.filter((p) => {
    const upper = p.toUpperCase();
    if (!upper.startsWith('META-INF/')) return false;
    const rel = upper.slice('META-INF/'.length);
    if (rel.includes('/')) return false;
    return rel === 'MANIFEST.MF' || /\.(SF|RSA|DSA|EC)$/.test(rel) || rel.startsWith('SIG-');
  });
  const upperSet = new Set(metaInfSignatureFiles.map((p) => p.toUpperCase()));
  const hasManifestMf = upperSet.has('META-INF/MANIFEST.MF');
  const hasSfFile = metaInfSignatureFiles.some((p) => /\.SF$/i.test(p));
  const hasCertBlock = metaInfSignatureFiles.some((p) => /\.(RSA|DSA|EC)$/i.test(p));
  const orphanedSignatureFiles =
    (hasSfFile || hasCertBlock) && (!hasManifestMf || !hasSfFile || !hasCertBlock);
  const staleUnsignedSignaturesPresent =
    expectUnsignedCandidate && metaInfSignatureFiles.length > 0;

  return {
    metaInfSignatureFiles,
    hasManifestMf,
    hasCertBlock,
    hasSfFile,
    orphanedSignatureFiles,
    staleUnsignedSignaturesPresent,
  };
}

function buildEvidenceMap(
  checks: readonly VerificationGateCheck[],
): Record<VerificationGateId, { status: 'PASS' | 'FAIL'; detail: string }> {
  const map = {} as Record<VerificationGateId, { status: 'PASS' | 'FAIL'; detail: string }>;
  for (const check of checks) {
    map[check.id] = { status: check.passed ? 'PASS' : 'FAIL', detail: check.detail };
  }
  return map;
}

export async function verifyBuiltApkIndependently(
  apkBytes: Uint8Array,
  options?: {
    baselineInventory?: ApkInventorySuccess | null;
    baselineSignerCertSha256?: string | null;
    alignNative16Kb?: boolean;
    signatureVerification?: ExternalSignatureVerificationEvidence | null;
    /** Optional expected SHA-256 of the downloaded/emitted APK bytes. Adds OUTPUT_DIGEST_MATCH gate. */
    expectedOutputSha256?: string | null;
    /** Optional strict check failing installableCandidate if any lib/<abi>/*.so lacks valid ELF magic or ABI match. */
    failOnCorruptNativeElf?: boolean;
    /** Optional strict check failing installableCandidate if META-INF signature entries are orphaned or stale. */
    enforceSignatureHygiene?: boolean;
    nowIso?: string;
  },
): Promise<IndependentApkVerificationReport> {
  const alignNative16Kb = options?.alignNative16Kb ?? true;
  const verifiedAtIso = options?.nowIso ?? new Date().toISOString();
  const limits = createSecurityLimitsFromPreset('WORKSTATION');
  const checks: VerificationGateCheck[] = [];
  const outputSha256Hex = await sha256HexBytes(apkBytes);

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
      outputSha256Hex,
      evidenceMap: buildEvidenceMap(checks),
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
  const dexContinuitySummary = summarizeDexContinuity(dexFiles);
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

  // Always compute informational native ELF and signature hygiene summaries.
  const nativeMetas = zip.entries.filter((e) => /^lib\/[^/]+\/[^/]+\.so$/.test(e.normalizedPath));
  const nativeEntries = nativeMetas.map((meta) => {
    const bytes = readZipEntryBytes(
      apkBytes,
      meta.localHeaderOffset,
      meta.compressionMethod,
      meta.compressedSize,
    );
    return inspectNativeElfHeader(meta.normalizedPath, bytes);
  });
  const nativeLibrariesSummary: NativeLibrariesVerificationSummary = {
    totalLibraries: nativeEntries.length,
    validElfCount: nativeEntries.filter((e) => e.isValidElfMagic).length,
    invalidElfPaths: nativeEntries.filter((e) => !e.isValidElfMagic).map((e) => e.normalizedPath),
    abiMismatchPaths: nativeEntries
      .filter((e) => e.isValidElfMagic && !e.abiMatchesMachine)
      .map((e) => e.normalizedPath),
    entries: nativeEntries,
  };

  const signatureHygiene = inspectSignatureHygiene(
    zip.entries.map((e) => e.normalizedPath),
    !sigPassed,
  );

  // Optional strict gates (only appended when requested so default 7-gate contracts remain identical).
  if (options?.expectedOutputSha256) {
    const expected = options.expectedOutputSha256.trim().toLowerCase();
    const matched = /^[a-f0-9]{64}$/.test(expected) && outputSha256Hex === expected;
    checks.push({
      id: 'OUTPUT_DIGEST_MATCH',
      label: 'Downloaded APK SHA-256 Digest Match',
      passed: matched,
      detail: matched
        ? `Verified output bytes match expected SHA-256 (${outputSha256Hex.slice(0, 12)}…).`
        : `Output SHA-256 mismatch (got ${outputSha256Hex.slice(0, 12)}…, expected ${expected.slice(0, 12)}…).`,
    });
  }

  if (options?.failOnCorruptNativeElf) {
    const nativeOk =
      nativeLibrariesSummary.invalidElfPaths.length === 0 &&
      nativeLibrariesSummary.abiMismatchPaths.length === 0;
    checks.push({
      id: 'NATIVE_ELF_INTEGRITY',
      label: 'Native Library ELF Magic & ABI Match',
      passed: nativeOk,
      detail: nativeOk
        ? `${nativeLibrariesSummary.validElfCount}/${nativeLibrariesSummary.totalLibraries} native library header(s) matched ABI.`
        : `Invalid ELF=${nativeLibrariesSummary.invalidElfPaths.length}, ABI mismatch=${nativeLibrariesSummary.abiMismatchPaths.length}.`,
    });
  }

  if (options?.enforceSignatureHygiene) {
    const hygieneOk =
      !signatureHygiene.orphanedSignatureFiles &&
      !signatureHygiene.staleUnsignedSignaturesPresent;
    checks.push({
      id: 'SIGNATURE_HYGIENE',
      label: 'META-INF Signature Hygiene',
      passed: hygieneOk,
      detail: hygieneOk
        ? 'No orphaned or stale META-INF signature entries detected.'
        : `orphaned=${signatureHygiene.orphanedSignatureFiles}, staleUnsigned=${signatureHygiene.staleUnsignedSignaturesPresent}.`,
    });
  }

  const allChecksPassed = checks.every((c) => c.passed);
  const failedCount = checks.filter((c) => !c.passed).length;

  return {
    allChecksPassed,
    installableCandidate: allChecksPassed && sigPassed,
    signingIdentityChanged,
    checks,
    summary: allChecksPassed
      ? checks.length === 7
        ? 'All 7 independent verification gates passed (installable candidate).'
        : `All ${checks.length} independent verification gates passed (installable candidate).`
      : `${failedCount} of ${checks.length} verification gate(s) failed or pending.`,
    verifiedAtIso,
    outputSha256Hex,
    nativeLibrariesSummary,
    dexContinuitySummary,
    signatureHygiene,
    evidenceMap: buildEvidenceMap(checks),
  };
}

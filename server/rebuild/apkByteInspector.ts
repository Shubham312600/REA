/**
 * Byte-level APK ZIP inspection helper (Batch 4).
 *
 * Inspects actual final APK archive bytes using `fflate` so `VERIFY_OUTPUT`
 * verifies real DEX hashes, AndroidManifest.xml presence/hash, resources.arsc
 * presence/hash, native ABIs, and optional expected modified entry digests
 * instead of trusting upstream stage claims alone.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';

export interface ApkDexEntryDigest {
  name: string;
  byteSize: number;
  sha256Hex: string;
}

export interface ApkByteInspectionReport {
  validZip: boolean;
  entryCount: number;
  totalUncompressedBytes: number;
  hasAndroidManifest: boolean;
  androidManifestSha256: string | null;
  hasResourcesArsc: boolean;
  resourcesArscSha256: string | null;
  dexFiles: ApkDexEntryDigest[];
  nativeAbis: string[];
  signatureFilesPresent: string[];
  entryNamesSample: string[];
  sha256Hex: string;
  byteSize: number;
  error?: string;
}

const MAX_INSPECT_APK_BYTES = 250 * 1024 * 1024;
const MAX_INSPECT_ENTRIES = 50_000;

function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function inspectApkBytes(apkBytes: Uint8Array): ApkByteInspectionReport {
  const apkSha256 = sha256Bytes(apkBytes);
  if (apkBytes.byteLength < 22) {
    return {
      validZip: false,
      entryCount: 0,
      totalUncompressedBytes: 0,
      hasAndroidManifest: false,
      androidManifestSha256: null,
      hasResourcesArsc: false,
      resourcesArscSha256: null,
      dexFiles: [],
      nativeAbis: [],
      signatureFilesPresent: [],
      entryNamesSample: [],
      sha256Hex: apkSha256,
      byteSize: apkBytes.byteLength,
      error: 'APK buffer too small to be a valid ZIP archive.',
    };
  }
  if (
    apkBytes[0] !== 0x50 ||
    apkBytes[1] !== 0x4b ||
    apkBytes[2] !== 0x03 ||
    apkBytes[3] !== 0x04
  ) {
    return {
      validZip: false,
      entryCount: 0,
      totalUncompressedBytes: 0,
      hasAndroidManifest: false,
      androidManifestSha256: null,
      hasResourcesArsc: false,
      resourcesArscSha256: null,
      dexFiles: [],
      nativeAbis: [],
      signatureFilesPresent: [],
      entryNamesSample: [],
      sha256Hex: apkSha256,
      byteSize: apkBytes.byteLength,
      error: 'APK does not begin with a valid ZIP local file header (PK\\x03\\x04).',
    };
  }

  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(apkBytes);
  } catch (err) {
    return {
      validZip: false,
      entryCount: 0,
      totalUncompressedBytes: 0,
      hasAndroidManifest: false,
      androidManifestSha256: null,
      hasResourcesArsc: false,
      resourcesArscSha256: null,
      dexFiles: [],
      nativeAbis: [],
      signatureFilesPresent: [],
      entryNamesSample: [],
      sha256Hex: apkSha256,
      byteSize: apkBytes.byteLength,
      error: err instanceof Error ? err.message : 'ZIP decompression failed.',
    };
  }

  const names = Object.keys(entries).sort((a, b) => a.localeCompare(b));
  if (names.length > MAX_INSPECT_ENTRIES) {
    return {
      validZip: false,
      entryCount: names.length,
      totalUncompressedBytes: 0,
      hasAndroidManifest: false,
      androidManifestSha256: null,
      hasResourcesArsc: false,
      resourcesArscSha256: null,
      dexFiles: [],
      nativeAbis: [],
      signatureFilesPresent: [],
      entryNamesSample: names.slice(0, 20),
      sha256Hex: apkSha256,
      byteSize: apkBytes.byteLength,
      error: `APK entry count (${names.length}) exceeds safety ceiling (${MAX_INSPECT_ENTRIES}).`,
    };
  }

  let totalUncompressedBytes = 0;
  let androidManifestSha256: string | null = null;
  let resourcesArscSha256: string | null = null;
  const dexFiles: ApkDexEntryDigest[] = [];
  const abiSet = new Set<string>();
  const signatureFilesPresent: string[] = [];

  for (const name of names) {
    const data = entries[name]!;
    totalUncompressedBytes += data.byteLength;
    if (name === 'AndroidManifest.xml') {
      androidManifestSha256 = sha256Bytes(data);
    } else if (name === 'resources.arsc') {
      resourcesArscSha256 = sha256Bytes(data);
    } else if (/^classes\d*\.dex$/.test(name)) {
      dexFiles.push({
        name,
        byteSize: data.byteLength,
        sha256Hex: sha256Bytes(data),
      });
    } else if (name.startsWith('lib/') && name.endsWith('.so')) {
      const parts = name.split('/');
      if (parts.length >= 3 && parts[1]) {
        abiSet.add(parts[1]);
      }
    } else if (/^META-INF\/.+\.(SF|RSA|DSA|EC)$/i.test(name)) {
      signatureFilesPresent.push(name);
    }
  }

  return {
    validZip: true,
    entryCount: names.length,
    totalUncompressedBytes,
    hasAndroidManifest: androidManifestSha256 !== null,
    androidManifestSha256,
    hasResourcesArsc: resourcesArscSha256 !== null,
    resourcesArscSha256,
    dexFiles,
    nativeAbis: Array.from(abiSet).sort((a, b) => a.localeCompare(b)),
    signatureFilesPresent,
    entryNamesSample: names.slice(0, 30),
    sha256Hex: apkSha256,
    byteSize: apkBytes.byteLength,
  };
}

export function inspectApkFile(filePath: string): ApkByteInspectionReport {
  const buf = readFileSync(filePath);
  if (buf.byteLength > MAX_INSPECT_APK_BYTES) {
    return {
      validZip: false,
      entryCount: 0,
      totalUncompressedBytes: 0,
      hasAndroidManifest: false,
      androidManifestSha256: null,
      hasResourcesArsc: false,
      resourcesArscSha256: null,
      dexFiles: [],
      nativeAbis: [],
      signatureFilesPresent: [],
      entryNamesSample: [],
      sha256Hex: sha256Bytes(buf),
      byteSize: buf.byteLength,
      error: `APK file size (${buf.byteLength}) exceeds byte inspection cap (${MAX_INSPECT_APK_BYTES}).`,
    };
  }
  return inspectApkBytes(buf);
}

export interface ExpectedApkEvidenceCheck {
  expectedDexSha256ByName?: Record<string, string>;
  expectedAndroidManifestSha256?: string;
  expectedResourcesArscSha256?: string;
  requireAndroidManifest?: boolean;
  requireDex?: boolean;
}

export function verifyApkMatchesExpectedEvidence(
  report: ApkByteInspectionReport,
  expected: ExpectedApkEvidenceCheck,
): { ok: true } | { ok: false; code: string; message: string } {
  if (!report.validZip) {
    return {
      ok: false,
      code: 'CORRUPT_APK_ARCHIVE',
      message: report.error ?? 'Output APK failed ZIP integrity inspection.',
    };
  }
  if (expected.requireAndroidManifest !== false && !report.hasAndroidManifest) {
    return {
      ok: false,
      code: 'MISSING_ANDROID_MANIFEST',
      message: 'Final APK archive is missing AndroidManifest.xml.',
    };
  }
  if (expected.requireDex !== false && report.dexFiles.length === 0) {
    return {
      ok: false,
      code: 'MISSING_DEX_BYTECODE',
      message: 'Final APK archive contains zero classes*.dex files.',
    };
  }
  if (
    expected.expectedAndroidManifestSha256 &&
    report.androidManifestSha256?.toLowerCase() !== expected.expectedAndroidManifestSha256.toLowerCase()
  ) {
    return {
      ok: false,
      code: 'MANIFEST_DIGEST_MISMATCH',
      message: 'Final AndroidManifest.xml SHA-256 does not match expected output digest.',
    };
  }
  if (
    expected.expectedResourcesArscSha256 &&
    report.resourcesArscSha256?.toLowerCase() !== expected.expectedResourcesArscSha256.toLowerCase()
  ) {
    return {
      ok: false,
      code: 'RESOURCES_DIGEST_MISMATCH',
      message: 'Final resources.arsc SHA-256 does not match expected output digest.',
    };
  }
  if (expected.expectedDexSha256ByName) {
    const actualByName = new Map(report.dexFiles.map((d) => [d.name, d.sha256Hex.toLowerCase()]));
    for (const [dexName, expectedSha] of Object.entries(expected.expectedDexSha256ByName)) {
      const actualSha = actualByName.get(dexName);
      if (!actualSha || actualSha !== expectedSha.toLowerCase()) {
        return {
          ok: false,
          code: 'DEX_DIGEST_MISMATCH',
          message: `Final APK entry ${dexName} SHA-256 mismatch (expected modified bytecode not verified).`,
        };
      }
    }
  }
  return { ok: true };
}

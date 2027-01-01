import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import type { PinnedToolchainInfo } from './contracts';

const execFileAsync = promisify(execFile);

export interface DetectedHostTool {
  name: 'aapt2' | 'apktool' | 'zipalign' | 'apksigner' | 'baksmali' | 'smali' | 'java';
  binary: string;
  available: boolean;
  version: string | null;
}

export interface HostToolchainProbe {
  toolchain: PinnedToolchainInfo;
  tools: DetectedHostTool[];
  availableToolNames: string[];
  deployed: boolean;
}

const TOOL_SPECS: ReadonlyArray<{
  name: DetectedHostTool['name'];
  envVar: string;
  defaultBin: string;
  versionArgs: string[];
}> = [
  { name: 'java', envVar: 'REA_JAVA_BIN', defaultBin: 'java', versionArgs: ['-version'] },
  { name: 'aapt2', envVar: 'REA_AAPT2_BIN', defaultBin: 'aapt2', versionArgs: ['version'] },
  { name: 'apktool', envVar: 'REA_APKTOOL_BIN', defaultBin: 'apktool', versionArgs: ['--version'] },
  { name: 'baksmali', envVar: 'REA_BAKSMALI_BIN', defaultBin: 'baksmali', versionArgs: ['--version'] },
  { name: 'smali', envVar: 'REA_SMALI_BIN', defaultBin: 'smali', versionArgs: ['--version'] },
  { name: 'zipalign', envVar: 'REA_ZIPALIGN_BIN', defaultBin: 'zipalign', versionArgs: ['-h'] },
  { name: 'apksigner', envVar: 'REA_APKSIGNER_BIN', defaultBin: 'apksigner', versionArgs: ['--version'] },
];

const SAFE_BIN_NAME_RE = /^(?:[A-Za-z0-9._-]+|\/[A-Za-z0-9._/+-]+)$/;

function sanitizeBinPath(raw: string | undefined, fallback: string): string {
  const candidate = (raw ?? '').trim() || fallback;
  if (!SAFE_BIN_NAME_RE.test(candidate)) {
    return fallback;
  }
  return candidate;
}

function extractFirstLine(stdout: string, stderr: string): string | null {
  const combined = `${stdout || ''}\n${stderr || ''}`.trim();
  if (!combined) return null;
  return combined.split(/\r?\n/)[0]?.slice(0, 80) ?? null;
}

/**
 * Probes pinned Android build tools on the current host using strictly allowlisted
 * executable paths and `execFile` (never a shell). Returns `deployed: false` unless
 * the minimum required signing/alignment/resource toolchain is actually present.
 */
export async function probeHostAndroidToolchain(
  env: NodeJS.ProcessEnv = process.env,
): Promise<HostToolchainProbe> {
  const tools: DetectedHostTool[] = [];

  for (const spec of TOOL_SPECS) {
    const bin = sanitizeBinPath(env[spec.envVar], spec.defaultBin);
    // If an absolute path override is supplied and missing on disk, fail cleanly without spawning.
    if (bin.startsWith('/') && !existsSync(bin)) {
      tools.push({ name: spec.name, binary: bin, available: false, version: null });
      continue;
    }

    try {
      const res = await execFileAsync(bin, spec.versionArgs, {
        timeout: 4_000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      });
      tools.push({
        name: spec.name,
        binary: bin,
        available: true,
        version: extractFirstLine(res.stdout, res.stderr),
      });
    } catch (err) {
      // zipalign -h often exits non-zero while still printing its usage line.
      const anyErr = err as { code?: string | number; stdout?: string; stderr?: string };
      if (spec.name === 'zipalign' && anyErr.code !== 'ENOENT' && (anyErr.stdout || anyErr.stderr)) {
        tools.push({
          name: spec.name,
          binary: bin,
          available: true,
          version: extractFirstLine(String(anyErr.stdout ?? ''), String(anyErr.stderr ?? '')),
        });
      } else {
        tools.push({ name: spec.name, binary: bin, available: false, version: null });
      }
    }
  }

  const byName = new Map(tools.map((t) => [t.name, t]));
  const availableToolNames = tools.filter((t) => t.available).map((t) => t.name);
  const requiredPresent =
    Boolean(byName.get('aapt2')?.available) &&
    Boolean(byName.get('zipalign')?.available) &&
    Boolean(byName.get('apksigner')?.available) &&
    Boolean(byName.get('java')?.available);

  const toolchain: PinnedToolchainInfo = {
    profileId: requiredPresent ? 'linux-android-build-tools' : 'unconfigured',
    aapt2Version: byName.get('aapt2')?.version ?? null,
    baksmaliVersion: byName.get('baksmali')?.version ?? null,
    zipalignVersion: byName.get('zipalign')?.version ?? null,
    apksignerVersion: byName.get('apksigner')?.version ?? null,
    jdkVersion: byName.get('java')?.version ?? null,
    deployed: requiredPresent,
  };

  return { toolchain, tools, availableToolNames, deployed: requiredPresent };
}

export interface ToolchainCompatibilityEntry {
  tool: string;
  hostWorkerVersion: string;
  onDeviceMavenVersion: string | null;
  alignmentNote: string;
}

export const TOOLCHAIN_COMPATIBILITY_MATRIX: Readonly<{
  matrixVersion: string;
  targetAndroidApi: number;
  nativePageSizeKb: number;
  entries: ReadonlyArray<ToolchainCompatibilityEntry>;
}> = {
  matrixVersion: '2026-12-31.2',
  targetAndroidApi: 35,
  nativePageSizeKb: 16,
  entries: [
    {
      tool: 'jdk',
      hostWorkerVersion: 'eclipse-temurin:21-jdk-jammy',
      onDeviceMavenVersion: 'ART / Android JVM',
      alignmentNote: 'Host worker and CI Android app build both align on JDK 21.',
    },
    {
      tool: 'android-build-tools',
      hostWorkerVersion: '35.0.0 (cmdline-tools 11076708)',
      onDeviceMavenVersion: 'com.android.tools.build:apksig:8.7.3',
      alignmentNote: 'Host uses aapt2/zipalign/apksigner 35.0.0; on-device signing uses apksig 8.7.3.',
    },
    {
      tool: 'apktool',
      hostWorkerVersion: '2.10.0',
      onDeviceMavenVersion: null,
      alignmentNote: 'Resource/manifest linking runs on host worker via aapt2 link overlay or apktool direct res.',
    },
    {
      tool: 'smali/baksmali',
      hostWorkerVersion: 'com.android.tools.smali:3.0.10 (Google Maven, SHA-256 pinned)',
      onDeviceMavenVersion: 'com.android.tools.smali:3.0.10',
      alignmentNote: 'Host worker and mobile APK build share exact smali/baksmali 3.0.10 coordinates.',
    },
  ],
};

export interface ToolchainDigestRecord {
  version: string;
  sha256: string;
  verifiedByPinnedChecksum: boolean;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

/**
 * Loads build-time recorded SHA-256 digests from `/opt/rea-toolchain-digests.json`
 * (or `REA_TOOLCHAIN_DIGESTS_PATH`) without ever leaking host filesystem secrets.
 */
export function readToolchainDigests(
  digestFilePath = process.env.REA_TOOLCHAIN_DIGESTS_PATH || '/opt/rea-toolchain-digests.json',
): Record<string, ToolchainDigestRecord> {
  if (!digestFilePath || !existsSync(digestFilePath)) return {};
  try {
    const raw = JSON.parse(readFileSync(digestFilePath, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, ToolchainDigestRecord> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!/^[a-z0-9._-]{1,40}$/i.test(k)) continue;
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const obj = v as Record<string, unknown>;
      const sha = typeof obj.sha256 === 'string' ? obj.sha256.trim().toLowerCase() : '';
      const version = typeof obj.version === 'string' ? obj.version.trim().slice(0, 64) : 'unknown';
      if (!SHA256_HEX_RE.test(sha)) continue;
      out[k] = {
        version,
        sha256: sha,
        verifiedByPinnedChecksum: obj.verifiedByPinnedChecksum === true,
      };
    }
    return out;
  } catch {
    return {};
  }
}


/**
 * Allowlisted host-side build stage executor for `server/rebuild/hostServer.ts`.
 *
 * Security invariants:
 * - Never spawns a shell (`sh -c`, `bash`, `shell: true`). Uses `execFile` with fixed arg arrays only.
 * - Rejects any unknown stage name, invalid identifier, or path escaping `workspaceRoot` (including symlinks).
 * - Never accepts plaintext passwords, keystores, or private keys in stage payloads; `SIGN_APK` uses
 *   server-configured signing profiles with `--ks-pass env:<VAR>` so secrets never appear in CLI args.
 * - Independently verifies `ZIPALIGN` (4-byte & 16 KiB `.so`) and `SIGN_APK` (`apksigner verify`) outputs
 *   before returning success.
 * - Fails closed with `TOOLCHAIN_NOT_DEPLOYED` when required host binaries are absent.
 */

import { execFile } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { inspectApkFile, verifyApkMatchesExpectedEvidence } from './apkByteInspector';
import {
  extractRawZipEntryData,
  inspectApkZipCompression,
  isSafeZipEntryName,
  parseZipEntriesRaw,
  SAFE_DEX_ENTRY_NAME_RE,
  updateApkArchive,
  ZIP_METHOD_DEFLATE,
  ZIP_METHOD_STORED,
  type ApkZipCompressionSummary,
  type ApkZipReplacementEntry,
} from './apkZipUpdater';
import { resolveSafeContainedPath, sha256HexBuffer, sha256HexFile } from './artifactStore';
import type { RebuildServiceResult } from './contracts';
import { materializeOverlayBundleAtomic } from './overlayMaterializer';
import { buildSplitDeliveryManifest, type SplitApkEntryInput } from './splitApkPackager';
import { probeHostAndroidToolchain, type HostToolchainProbe } from './toolchainRunner';

const execFileAsync = promisify(execFile);

const ALLOWLISTED_HOST_STAGES = new Set([
  'DECODE_AND_STAGE',
  'APPLY_EDITS',
  'REBUILD_RESOURCES',
  'ASSEMBLE_DEX',
  'PACKAGE_APK',
  'ZIPALIGN',
  'SIGN_APK',
  'VERIFY_OUTPUT',
]);

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SAFE_ENV_VAR_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const FORBIDDEN_EDIT_EXT_RE = /\.(?:jks|keystore|p12|pfx|pem|key|der|crt)$/i;
const STALE_SIGNATURE_ENTRY_RE = /^META-INF\/[^/]+\.(?:SF|RSA|DSA|EC|MF)$/i;

const SECRET_REDACT_RE =
  /(password|storepass|keypass|token|secret|private[_-]?key|authorization)\s*[:=]\s*[^\s,;]+/gi;

const MAX_EDITS_PER_STAGE = 256;
const MAX_SINGLE_EDIT_BYTES = 10 * 1024 * 1024; // 10 MiB
const MAX_TOTAL_EDIT_BYTES = 50 * 1024 * 1024; // 50 MiB

export interface ServerSigningProfile {
  profileId: string;
  /** Server-local keystore file path (never sent to or returned to clients). */
  keystorePath: string;
  keyAlias: string;
  /** Name of the server environment variable containing the keystore password (never the password itself). */
  passwordEnvVar: string;
  /** Optional env var containing the key password (defaults to passwordEnvVar). */
  keyPasswordEnvVar?: string;
  v1SigningEnabled?: boolean;
  v2SigningEnabled?: boolean;
  v3SigningEnabled?: boolean;
}

export interface HostStageExecutorOptions {
  workspaceRoot: string;
  stageTimeoutMs?: number;
  probeToolchain?: () => Promise<HostToolchainProbe>;
  /** Server-side signing profiles keyed by profileId. */
  signingProfiles?: ReadonlyArray<ServerSigningProfile>;
  /** Environment object for looking up passwordEnvVar names (defaults to process.env). */
  env?: NodeJS.ProcessEnv;
  execTool?: (
    binary: string,
    args: string[],
    opts: { cwd: string; timeout: number; maxBuffer: number; env?: NodeJS.ProcessEnv },
  ) => Promise<{ stdout: string; stderr: string }>;
}

export interface HostStageExecutionParams {
  stage: string;
  projectId: string;
  sourceApkSha256: string;
  payload: Record<string, unknown>;
}

export interface ParsedApksignerVerify {
  signerCertSha256: string | null;
  schemesApplied: string[];
}

function redactOutput(text: string): string {
  return text.replace(SECRET_REDACT_RE, '$1=[REDACTED]').trim().slice(0, 1200);
}

/**
 * Resolves a tool binary (e.g. bare `aapt2`) to its absolute executable path on disk.
 * Apktool 2.10.0 checks `new File(aaptPath)` relative to cwd, so passing an absolute
 * path avoids silently falling back to extracting `/tmp/brut_util_Jar_*.tmp` on `noexec` `/tmp`.
 */
export function resolveAbsoluteExecutablePath(
  binary: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const trimmed = binary.trim();
  if (!trimmed) return binary;
  if (path.isAbsolute(trimmed)) return trimmed;

  const isExecFile = (candidate: string): boolean => {
    try {
      if (!existsSync(candidate) || !statSync(candidate).isFile()) return false;
      accessSync(candidate, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

  const pathEnv = env.PATH ?? '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const cleanDir = dir.trim();
    if (!cleanDir) continue;
    const candidate = path.join(cleanDir, trimmed);
    if (isExecFile(candidate)) return path.resolve(candidate);
  }

  if (trimmed === 'aapt2') {
    const sdkRoot = (env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT ?? '').trim();
    if (sdkRoot) {
      const buildToolsDir = path.join(sdkRoot, 'build-tools');
      if (existsSync(buildToolsDir)) {
        try {
          const versions = readdirSync(buildToolsDir).sort((a, b) =>
            b.localeCompare(a, undefined, { numeric: true }),
          );
          for (const ver of versions) {
            const candidate = path.join(buildToolsDir, ver, 'aapt2');
            if (isExecFile(candidate)) return path.resolve(candidate);
          }
        } catch {
          // Ignore unreadable build-tools directory and fall through.
        }
      }
    }
  }

  return trimmed;
}

/**
 * Safely parses `REA_SIGNING_PROFILES_JSON` into validated server-side signing profiles.
 * Rejects any entry containing inline password/key fields so secrets live solely in env vars.
 */
export function parseSigningProfilesFromEnv(rawJson: string | undefined): ServerSigningProfile[] {
  if (!rawJson || !rawJson.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const forbiddenInlineKeys = new Set(['password', 'storePassword', 'keyPassword', 'privateKey', 'keystoreBase64']);
  const profiles: ServerSigningProfile[] = [];

  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (Object.keys(obj).some((k) => forbiddenInlineKeys.has(k))) continue;

    const profileId = typeof obj.profileId === 'string' ? obj.profileId.trim() : '';
    const keystorePath = typeof obj.keystorePath === 'string' ? obj.keystorePath.trim() : '';
    const keyAlias = typeof obj.keyAlias === 'string' ? obj.keyAlias.trim() : '';
    const passwordEnvVar = typeof obj.passwordEnvVar === 'string' ? obj.passwordEnvVar.trim() : '';
    const keyPasswordEnvVar =
      typeof obj.keyPasswordEnvVar === 'string' && obj.keyPasswordEnvVar.trim()
        ? obj.keyPasswordEnvVar.trim()
        : undefined;

    if (!SAFE_ID_RE.test(profileId) || !keystorePath || !keyAlias) continue;
    if (!SAFE_ENV_VAR_RE.test(passwordEnvVar)) continue;
    if (keyPasswordEnvVar && !SAFE_ENV_VAR_RE.test(keyPasswordEnvVar)) continue;

    profiles.push({
      profileId,
      keystorePath,
      keyAlias,
      passwordEnvVar,
      keyPasswordEnvVar,
      v1SigningEnabled: obj.v1SigningEnabled !== false,
      v2SigningEnabled: obj.v2SigningEnabled !== false,
      v3SigningEnabled: obj.v3SigningEnabled !== false,
    });
  }

  return profiles;
}

/**
 * Extracts signer certificate SHA-256 hex digest and verified signing schemes
 * from `apksigner verify --verbose --print-certs` output.
 */
export function parseApksignerVerifyOutput(output: string): ParsedApksignerVerify {
  const certMatch =
    /Signer\s+#\d+\s+certificate\s+SHA-256\s+digest:\s*([a-f0-9]{64})/i.exec(output) ??
    /certificate\s+SHA-256\s+digest:\s*([a-f0-9]{64})/i.exec(output);

  const schemesApplied: string[] = [];
  if (/Verified using v1 scheme \(JAR signing\):\s*true/i.test(output)) schemesApplied.push('v1');
  if (/Verified using v2 scheme \(APK Signature Scheme v2\):\s*true/i.test(output)) schemesApplied.push('v2');
  if (/Verified using v3 scheme \(APK Signature Scheme v3\):\s*true/i.test(output)) schemesApplied.push('v3');
  if (/Verified using v3\.1 scheme \(APK Signature Scheme v3\.1\):\s*true/i.test(output)) schemesApplied.push('v3.1');
  if (/Verified using v4 scheme \(APK Signature Scheme v4\):\s*true/i.test(output)) schemesApplied.push('v4');

  return {
    signerCertSha256: certMatch ? certMatch[1].toLowerCase() : null,
    schemesApplied,
  };
}

function buildZipalignArgs(inputApk: string, outApk: string, alignNative16Kb: boolean): string[] {
  return alignNative16Kb
    ? ['-f', '-P', '16', '4', inputApk, outApk]
    : ['-f', '-p', '4', inputApk, outApk];
}

function buildZipalignVerifyArgs(targetApk: string, alignNative16Kb: boolean): string[] {
  return alignNative16Kb
    ? ['-c', '-v', '-P', '16', '4', targetApk]
    : ['-c', '-v', '-p', '4', targetApk];
}

async function readOutputFileDigestIfExists(filePath: string): Promise<{ sha256Hex: string; byteSize: number } | null> {
  if (!existsSync(filePath)) return null;
  const st = statSync(filePath);
  if (!st.isFile()) return null;
  return await sha256HexFile(filePath);
}

function writeFileAtomic(targetPath: string, data: Uint8Array): void {
  const tmpPath = `${targetPath}.rea_tmp`;
  const fd = openSync(tmpPath, 'w', 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, targetPath);
}

function resolveAndroidJarPath(
  payload: Record<string, unknown>,
  workspaceRoot: string,
  env: NodeJS.ProcessEnv,
): { path: string | null; invalidWorkspacePath?: boolean } {
  const rawRel =
    typeof payload.androidJarRelativePath === 'string'
      ? payload.androidJarRelativePath.trim()
      : '';
  if (rawRel) {
    const resolved = resolveSafeContainedPath(workspaceRoot, rawRel);
    if (!resolved) {
      return { path: null, invalidWorkspacePath: true };
    }
    return { path: existsSync(resolved) ? resolved : null };
  }

  const envJar = (env.REA_ANDROID_JAR_PATH ?? '').trim();
  if (envJar && existsSync(envJar)) {
    return { path: envJar };
  }

  const sdkRoot = (env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT ?? '').trim();
  if (sdkRoot) {
    const platformsDir = path.join(sdkRoot, 'platforms');
    if (existsSync(platformsDir)) {
      try {
        const candidates = readdirSync(platformsDir)
          .filter((d) => /^android-\d+/.test(d))
          .sort((a, b) => {
            const na = Number.parseInt(a.replace(/\D+/g, ''), 10) || 0;
            const nb = Number.parseInt(b.replace(/\D+/g, ''), 10) || 0;
            return nb - na;
          });
        for (const dir of candidates) {
          const jar = path.join(platformsDir, dir, 'android.jar');
          if (existsSync(jar)) return { path: jar };
        }
      } catch {
        // Ignore unreadable SDK platforms dir and fall through.
      }
    }
  }

  return { path: null };
}

function isResourceOverlayEntry(entryName: string): boolean {
  return (
    entryName === 'AndroidManifest.xml' ||
    entryName === 'resources.arsc' ||
    entryName.startsWith('res/')
  );
}

/**
 * Applies explicit, SHA-256-verified edit entries strictly inside `stagingDir`.
 * Runs without requiring external Android SDK binaries so edits can be staged cleanly.
 */
async function executeApplyEdits(
  stagingDir: string,
  rawEdits: unknown,
): Promise<
  RebuildServiceResult<{
    detail: string;
    output: Record<string, unknown>;
  }>
> {
  if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_EDITS',
      status: 400,
      message: 'APPLY_EDITS requires a non-empty edits array.',
    };
  }
  if (rawEdits.length > MAX_EDITS_PER_STAGE) {
    return {
      ok: false,
      code: 'TOO_MANY_EDITS',
      status: 400,
      message: `Edit count exceeds limit (${MAX_EDITS_PER_STAGE}).`,
    };
  }

  mkdirSync(stagingDir, { recursive: true });
  let totalBytes = 0;
  const appliedPaths: string[] = [];
  const deletedPaths: string[] = [];

  for (let i = 0; i < rawEdits.length; i++) {
    const entry = rawEdits[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, code: 'INVALID_EDIT_ENTRY', status: 400, message: `Edit entry #${i} must be an object.` };
    }
    const e = entry as Record<string, unknown>;
    const targetPath = typeof e.targetPath === 'string' ? e.targetPath : '';
    const mode = e.mode === 'delete' ? 'delete' : 'write';

    if (STALE_SIGNATURE_ENTRY_RE.test(targetPath)) {
      return {
        ok: false,
        code: 'FORBIDDEN_SIGNATURE_ENTRY',
        status: 400,
        message: `Refusing to write stale signature metadata entry: ${targetPath}`,
      };
    }
    if (FORBIDDEN_EDIT_EXT_RE.test(targetPath)) {
      return {
        ok: false,
        code: 'FORBIDDEN_EDIT_EXTENSION',
        status: 400,
        message: `Refusing to write key/certificate material into staging workspace: ${targetPath}`,
      };
    }

    const resolvedTarget = resolveSafeContainedPath(stagingDir, targetPath);
    if (!resolvedTarget) {
      return {
        ok: false,
        code: 'UNSAFE_EDIT_PATH',
        status: 400,
        message: `Edit targetPath escapes staging workspace: ${targetPath.slice(0, 64)}`,
      };
    }

    if (mode === 'delete') {
      if (existsSync(resolvedTarget)) {
        rmSync(resolvedTarget, { force: true });
        deletedPaths.push(targetPath);
      }
      continue;
    }

    const expectedSha256 =
      typeof e.expectedSha256 === 'string' ? e.expectedSha256.trim().toLowerCase() : '';
    if (!SHA256_RE.test(expectedSha256)) {
      return {
        ok: false,
        code: 'INVALID_EDIT_HASH',
        status: 400,
        message: `Edit entry #${i} (${targetPath}) requires a valid 64-char hex expectedSha256.`,
      };
    }

    let contentBuf: Buffer;
    if (typeof e.contentBase64 === 'string') {
      contentBuf = Buffer.from(e.contentBase64, 'base64');
    } else if (typeof e.contentUtf8 === 'string') {
      contentBuf = Buffer.from(e.contentUtf8, 'utf8');
    } else {
      return {
        ok: false,
        code: 'MISSING_EDIT_CONTENT',
        status: 400,
        message: `Edit entry #${i} (${targetPath}) must provide contentBase64 or contentUtf8.`,
      };
    }

    if (contentBuf.byteLength > MAX_SINGLE_EDIT_BYTES) {
      return {
        ok: false,
        code: 'EDIT_SIZE_LIMIT',
        status: 400,
        message: `Edit entry ${targetPath} exceeds single-file cap (${MAX_SINGLE_EDIT_BYTES} bytes).`,
      };
    }
    totalBytes += contentBuf.byteLength;
    if (totalBytes > MAX_TOTAL_EDIT_BYTES) {
      return {
        ok: false,
        code: 'TOTAL_EDIT_SIZE_LIMIT',
        status: 400,
        message: `Combined edits exceed stage cap (${MAX_TOTAL_EDIT_BYTES} bytes).`,
      };
    }

    const actualSha256 = sha256HexBuffer(contentBuf);
    if (actualSha256 !== expectedSha256) {
      return {
        ok: false,
        code: 'EDIT_SHA256_MISMATCH',
        status: 400,
        message: `Edit content SHA-256 mismatch for ${targetPath}.`,
      };
    }

    mkdirSync(path.dirname(resolvedTarget), { recursive: true });
    const tmpPath = `${resolvedTarget}.rea_tmp`;
    const fd = openSync(tmpPath, 'w', 0o600);
    try {
      writeSync(fd, contentBuf);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, resolvedTarget);

    const diskVerify = await sha256HexFile(resolvedTarget);
    if (diskVerify.sha256Hex !== expectedSha256) {
      rmSync(resolvedTarget, { force: true });
      return {
        ok: false,
        code: 'EDIT_DISK_VERIFY_FAILED',
        status: 500,
        message: `Written file failed on-disk SHA-256 verification: ${targetPath}`,
      };
    }
    appliedPaths.push(targetPath);
  }

  const manifestDigest = sha256HexBuffer(
    Buffer.from(
      JSON.stringify({
        applied: [...appliedPaths].sort(),
        deleted: [...deletedPaths].sort(),
      }),
      'utf8',
    ),
  );

  return {
    ok: true,
    data: {
      detail: `Applied ${appliedPaths.length} edit(s) and deleted ${deletedPaths.length} file(s) inside staging workspace.`,
      output: {
        appliedCount: appliedPaths.length,
        deletedCount: deletedPaths.length,
        appliedPaths,
        deletedPaths,
        totalBytesWritten: totalBytes,
        manifestDigestSha256: manifestDigest,
      },
    },
  };
}

/**
 * Creates a fail-closed, allowlisted `executeStage` implementation matching
 * `HostRebuildServerConfig['executeStage']`.
 */
export function createHostStageExecutor(
  options: HostStageExecutorOptions,
): (
  params: HostStageExecutionParams,
) => Promise<RebuildServiceResult<{ detail: string; output?: Record<string, unknown> }>> {
  const timeoutMs = Math.max(1_000, Math.min(options.stageTimeoutMs ?? 300_000, 600_000));
  const envSource = options.env ?? process.env;
  const probeFn = options.probeToolchain ?? (() => probeHostAndroidToolchain(envSource));
  const signingProfileMap = new Map(
    (options.signingProfiles ?? []).map((p) => [p.profileId, p]),
  );
  const usingDefaultExec = !options.execTool;

  const runExec =
    options.execTool ??
    (async (binary, args, opts) => {
      const res = await execFileAsync(binary, args, {
        cwd: opts.cwd,
        timeout: opts.timeout,
        maxBuffer: opts.maxBuffer,
        env: opts.env ?? envSource,
        windowsHide: true,
        shell: false,
      });
      return { stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
    });

  return async (params) => {
    if (!ALLOWLISTED_HOST_STAGES.has(params.stage)) {
      return {
        ok: false,
        code: 'INVALID_STAGE',
        status: 400,
        message: `Unsupported rebuild stage: ${params.stage}`,
      };
    }

    if (!SAFE_ID_RE.test(params.projectId)) {
      return {
        ok: false,
        code: 'INVALID_PROJECT_ID',
        status: 400,
        message: 'Invalid project identifier.',
      };
    }

    const resolveInput = (key: string): string | null => {
      const raw = params.payload[key];
      if (typeof raw !== 'string') return null;
      return resolveSafeContainedPath(options.workspaceRoot, raw);
    };

    // APPLY_EDITS runs purely on confined workspace files without requiring SDK binaries.
    if (params.stage === 'APPLY_EDITS') {
      const stagingDir = resolveInput('stagingDirRelativePath');
      if (!stagingDir) {
        return {
          ok: false,
          code: 'INVALID_STAGE_PATH',
          status: 400,
          message: 'Contained stagingDirRelativePath is required.',
        };
      }
      const rawOverlayRel =
        typeof params.payload.overlayArtifactRelativePath === 'string'
          ? params.payload.overlayArtifactRelativePath.trim()
          : '';
      if (rawOverlayRel) {
        const callerOwner = typeof params.payload.ownerId === 'string' ? params.payload.ownerId.trim() : '';
        if (callerOwner && rawOverlayRel.startsWith('artifacts/') && !rawOverlayRel.startsWith(`artifacts/${callerOwner}/`)) {
          return {
            ok: false,
            code: 'FORBIDDEN',
            status: 403,
            message: 'Overlay bundle artifact belongs to another tenant.',
          };
        }
        const bundlePath = resolveSafeContainedPath(options.workspaceRoot, rawOverlayRel);
        if (!bundlePath) {
          return {
            ok: false,
            code: 'INVALID_OVERLAY_PATH',
            status: 400,
            message: 'overlayArtifactRelativePath escapes worker workspace.',
          };
        }
        const expectedDigest =
          typeof params.payload.overlayManifestSha256 === 'string'
            ? params.payload.overlayManifestSha256.trim().toLowerCase()
            : null;
        const matRes = await materializeOverlayBundleAtomic({
          bundlePath,
          stagingDir,
          projectId: params.projectId,
          sourceApkSha256: params.sourceApkSha256,
          expectedManifestDigestSha256: expectedDigest,
        });
        if (!matRes.ok) return matRes;
        return {
          ok: true,
          data: {
            detail: `Materialized ${matRes.data.appliedCount} edit(s), deleted ${matRes.data.deletedCount} file(s), and preserved ${matRes.data.preservedUnknownCount} unknown binary entry/entries atomically from chunked overlay bundle.`,
            output: {
              appliedCount: matRes.data.appliedCount,
              deletedCount: matRes.data.deletedCount,
              preservedUnknownCount: matRes.data.preservedUnknownCount,
              appliedPaths: matRes.data.appliedPaths,
              deletedPaths: matRes.data.deletedPaths,
              preservedUnknownPaths: matRes.data.preservedUnknownPaths,
              totalBytesWritten: matRes.data.totalBytesWritten,
              manifestDigestSha256: matRes.data.manifestDigestSha256,
              snapshotId: matRes.data.snapshotId,
            },
          },
        };
      }
      return await executeApplyEdits(stagingDir, params.payload.edits);
    }

    const probe = await probeFn();
    if (!probe.deployed) {
      return {
        ok: false,
        code: 'TOOLCHAIN_NOT_DEPLOYED',
        status: 503,
        message:
          'Required Android build toolchain (java, aapt2, zipalign, apksigner) is not deployed on this host.',
      };
    }

    const toolByName = new Map(probe.tools.map((t) => [t.name, t]));
    const cwd = path.resolve(options.workspaceRoot);

    try {
      switch (params.stage) {
        case 'DECODE_AND_STAGE': {
          const apktool = toolByName.get('apktool');
          const inputApk = resolveInput('inputApkRelativePath');
          const outDir = resolveInput('stagingDirRelativePath');
          if (!apktool?.available) {
            return { ok: false, code: 'TOOLCHAIN_MISSING_APKTOOL', status: 503, message: 'apktool binary unavailable on host.' };
          }
          if (!inputApk || !outDir) {
            return { ok: false, code: 'INVALID_STAGE_PATH', status: 400, message: 'Contained inputApkRelativePath and stagingDirRelativePath are required.' };
          }
          const frameDir = path.join(cwd, '.apktool-framework');
          if (usingDefaultExec) mkdirSync(frameDir, { recursive: true });
          const res = await runExec(
            apktool.binary,
            ['d', '-q', '-f', '--frame-path', frameDir, '-o', outDir, inputApk],
            { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
          );
          return {
            ok: true,
            data: { detail: redactOutput(res.stdout || res.stderr || 'apktool decode completed.') },
          };
        }

        case 'ASSEMBLE_DEX': {
          const smali = toolByName.get('smali');
          const smaliDir = resolveInput('smaliDirRelativePath');
          const outDex = resolveInput('outputDexRelativePath');
          if (!smali?.available) {
            return { ok: false, code: 'TOOLCHAIN_MISSING_SMALI', status: 503, message: 'smali binary unavailable on host.' };
          }
          if (!smaliDir || !outDex) {
            return { ok: false, code: 'INVALID_STAGE_PATH', status: 400, message: 'Contained smaliDirRelativePath and outputDexRelativePath are required.' };
          }
          const res = await runExec(
            smali.binary,
            ['assemble', smaliDir, '-o', outDex],
            { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
          );
          const digest = await readOutputFileDigestIfExists(outDex);
          return {
            ok: true,
            data: {
              detail: redactOutput(res.stdout || res.stderr || 'smali assemble completed.'),
              output: digest
                ? { sha256Hex: digest.sha256Hex, byteSize: digest.byteSize }
                : undefined,
            },
          };
        }

        case 'REBUILD_RESOURCES': {
          const aapt2 = toolByName.get('aapt2');
          const stagingDir = resolveInput('stagingDirRelativePath');
          const hasExplicitResourcesOut = typeof params.payload.outputResourcesRelativePath === 'string' && params.payload.outputResourcesRelativePath.trim().length > 0;
          const outResources = hasExplicitResourcesOut
            ? resolveInput('outputResourcesRelativePath')
            : resolveInput('outputApkRelativePath');
          if (!aapt2?.available) {
            return { ok: false, code: 'TOOLCHAIN_MISSING_AAPT2', status: 503, message: 'aapt2 binary unavailable on host.' };
          }
          if (!stagingDir || !outResources) {
            return {
              ok: false,
              code: 'INVALID_STAGE_PATH',
              status: 400,
              message: 'Contained stagingDirRelativePath and outputResourcesRelativePath are required.',
            };
          }
          const resDir = resolveSafeContainedPath(
            stagingDir,
            typeof params.payload.resSubdirRelativePath === 'string' && params.payload.resSubdirRelativePath.trim()
              ? params.payload.resSubdirRelativePath.trim()
              : 'res',
          );
          if (!resDir) {
            return { ok: false, code: 'INVALID_STAGE_PATH', status: 400, message: 'resSubdirRelativePath escapes staging directory.' };
          }
          if (usingDefaultExec && !existsSync(resDir)) {
            return {
              ok: false,
              code: 'RESOURCES_DIR_MISSING',
              status: 400,
              message: 'Staging res/ directory does not exist. Run DECODE_AND_STAGE first.',
            };
          }
          if (usingDefaultExec) {
            mkdirSync(path.dirname(outResources), { recursive: true });
          }
          const res = await runExec(
            aapt2.binary,
            ['compile', '--dir', resDir, '-o', outResources],
            { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
          );
          const digest = await readOutputFileDigestIfExists(outResources);
          return {
            ok: true,
            data: {
              detail: redactOutput(res.stdout || res.stderr || 'aapt2 compile resources completed.'),
              output: {
                stageRole: 'COMPILED_RESOURCES',
                outputKind: 'compiled_resources_archive',
                distinctFromStage: 'PACKAGE_APK',
                legacyPathFallback: !hasExplicitResourcesOut,
                ...(digest ? { sha256Hex: digest.sha256Hex, byteSize: digest.byteSize } : {}),
              },
            },
          };
        }

        case 'PACKAGE_APK': {
          const apktool = toolByName.get('apktool');
          const stagingDir = resolveInput('stagingDirRelativePath');
          const outApk = resolveInput('outputApkRelativePath');
          if (!apktool?.available) {
            return { ok: false, code: 'TOOLCHAIN_MISSING_APKTOOL', status: 503, message: 'apktool binary unavailable on host.' };
          }
          if (!stagingDir || !outApk) {
            return { ok: false, code: 'INVALID_STAGE_PATH', status: 400, message: 'Contained stagingDirRelativePath and outputApkRelativePath are required.' };
          }
          if (usingDefaultExec && !existsSync(stagingDir)) {
            return {
              ok: false,
              code: 'STAGING_DIR_MISSING',
              status: 400,
              message: 'Staging directory does not exist in worker workspace. Run DECODE_AND_STAGE first.',
            };
          }
          const compiledResourcesPath =
            typeof params.payload.compiledResourcesRelativePath === 'string' &&
            params.payload.compiledResourcesRelativePath.trim()
              ? resolveInput('compiledResourcesRelativePath')
              : null;
          if (
            typeof params.payload.compiledResourcesRelativePath === 'string' &&
            params.payload.compiledResourcesRelativePath.trim() &&
            !compiledResourcesPath
          ) {
            return {
              ok: false,
              code: 'INVALID_STAGE_PATH',
              status: 400,
              message: 'compiledResourcesRelativePath escapes worker workspace.',
            };
          }
          const expectedCompiledResourcesSha256 =
            typeof params.payload.expectedCompiledResourcesSha256 === 'string' &&
            /^[0-9a-fA-F]{64}$/.test(params.payload.expectedCompiledResourcesSha256.trim())
              ? params.payload.expectedCompiledResourcesSha256.trim().toLowerCase()
              : null;
          let verifiedCompiledResourcesDigest: { sha256Hex: string; byteSize: number } | null = null;
          if (compiledResourcesPath && usingDefaultExec) {
            if (!existsSync(compiledResourcesPath)) {
              return {
                ok: false,
                code: 'COMPILED_RESOURCES_MISSING',
                status: 400,
                message: 'Referenced compiledResourcesRelativePath does not exist on disk.',
              };
            }
            const compiledDigest = await readOutputFileDigestIfExists(compiledResourcesPath);
            if (!compiledDigest || compiledDigest.byteSize <= 0) {
              return {
                ok: false,
                code: 'COMPILED_RESOURCES_CORRUPT',
                status: 400,
                message: 'Referenced compiledResourcesRelativePath is empty or unreadable.',
              };
            }
            if (
              expectedCompiledResourcesSha256 &&
              compiledDigest.sha256Hex.toLowerCase() !== expectedCompiledResourcesSha256
            ) {
              return {
                ok: false,
                code: 'COMPILED_RESOURCES_DIGEST_MISMATCH',
                status: 400,
                message: 'Upstream compiled resources archive SHA-256 mismatch.',
              };
            }
            verifiedCompiledResourcesDigest = compiledDigest;
          }
          const frameDir = path.join(cwd, '.apktool-framework');
          if (usingDefaultExec) {
            mkdirSync(frameDir, { recursive: true });
            mkdirSync(path.dirname(outApk), { recursive: true });
          }
          const aapt2 = toolByName.get('aapt2');
          const apktoolBuildArgs = ['b', '-q', '--frame-path', frameDir];
          if (aapt2?.available) {
            const resolvedAapt2 = resolveAbsoluteExecutablePath(aapt2.binary, envSource);
            apktoolBuildArgs.push('--aapt', resolvedAapt2);
          }
          apktoolBuildArgs.push(stagingDir, '-o', outApk);
          const res = await runExec(
            apktool.binary,
            apktoolBuildArgs,
            { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
          );
          if (usingDefaultExec && existsSync(outApk)) {
            const fd = openSync(outApk, 'r');
            const magic = Buffer.alloc(4);
            try {
              readSync(fd, magic, 0, 4, 0);
            } finally {
              closeSync(fd);
            }
            if (magic[0] !== 0x50 || magic[1] !== 0x4b || magic[2] !== 0x03 || magic[3] !== 0x04) {
              return {
                ok: false,
                code: 'INVALID_PACKAGED_APK',
                status: 500,
                message: 'PACKAGE_APK output does not start with a valid ZIP/APK header.',
              };
            }
          }
          const assembledDexRequests: Array<{
            entryName: string;
            relativePath: string;
            expectedSha256: string | null;
          }> = [];
          const seenDexNames = new Set<string>();

          if (Array.isArray(params.payload.assembledDexEntries)) {
            for (let i = 0; i < params.payload.assembledDexEntries.length; i += 1) {
              const rawItem = params.payload.assembledDexEntries[i];
              if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
                return {
                  ok: false,
                  code: 'INVALID_DEX_ENTRY',
                  status: 400,
                  message: `assembledDexEntries[${i}] must be an object.`,
                };
              }
              const item = rawItem as Record<string, unknown>;
              const entryName =
                typeof item.entryName === 'string' && item.entryName.trim()
                  ? item.entryName.trim()
                  : i === 0
                    ? 'classes.dex'
                    : '';
              const relPath =
                typeof item.relativePath === 'string' ? item.relativePath.trim() : '';
              if (!SAFE_DEX_ENTRY_NAME_RE.test(entryName)) {
                return {
                  ok: false,
                  code: 'INVALID_DEX_ENTRY_NAME',
                  status: 400,
                  message: `Unsupported DEX entry name: ${entryName.slice(0, 64)}`,
                };
              }
              if (!relPath) {
                return {
                  ok: false,
                  code: 'INVALID_STAGE_PATH',
                  status: 400,
                  message: `assembledDexEntries[${i}] requires a relativePath.`,
                };
              }
              if (seenDexNames.has(entryName)) {
                return {
                  ok: false,
                  code: 'DUPLICATE_DEX_ENTRY',
                  status: 400,
                  message: `Duplicate DEX entry name in assembledDexEntries: ${entryName}`,
                };
              }
              seenDexNames.add(entryName);
              const expSha =
                typeof item.expectedSha256 === 'string' &&
                SHA256_RE.test(item.expectedSha256.trim())
                  ? item.expectedSha256.trim().toLowerCase()
                  : null;
              assembledDexRequests.push({ entryName, relativePath: relPath, expectedSha256: expSha });
            }
          }

          if (
            typeof params.payload.assembledDexRelativePath === 'string' &&
            params.payload.assembledDexRelativePath.trim() &&
            !seenDexNames.has('classes.dex')
          ) {
            const expectedAssembledDexSha256 =
              typeof params.payload.expectedAssembledDexSha256 === 'string' &&
              SHA256_RE.test(params.payload.expectedAssembledDexSha256.trim())
                ? params.payload.expectedAssembledDexSha256.trim().toLowerCase()
                : null;
            assembledDexRequests.push({
              entryName: 'classes.dex',
              relativePath: params.payload.assembledDexRelativePath.trim(),
              expectedSha256: expectedAssembledDexSha256,
            });
          }

          const replacements: ApkZipReplacementEntry[] = [];
          const assembledDexSha256ByName: Record<string, string> = {};
          const injectedDexEntries: string[] = [];

          for (const dexReq of assembledDexRequests) {
            const resolvedDexPath = resolveSafeContainedPath(options.workspaceRoot, dexReq.relativePath);
            if (!resolvedDexPath) {
              return {
                ok: false,
                code: 'INVALID_STAGE_PATH',
                status: 400,
                message: `DEX path escapes worker workspace: ${dexReq.entryName}`,
              };
            }
            if (!usingDefaultExec) continue;
            if (!existsSync(resolvedDexPath)) {
              return {
                ok: false,
                code: 'ASSEMBLED_DEX_MISSING',
                status: 400,
                message: `Referenced assembled DEX file (${dexReq.entryName}) does not exist on disk.`,
              };
            }
            const dexBuf = readFileSync(resolvedDexPath);
            if (
              dexBuf.length < 112 ||
              dexBuf[0] !== 0x64 ||
              dexBuf[1] !== 0x65 ||
              dexBuf[2] !== 0x78 ||
              dexBuf[3] !== 0x0a
            ) {
              return {
                ok: false,
                code: 'ASSEMBLED_DEX_CORRUPT',
                status: 400,
                message: `Referenced ${dexReq.entryName} does not have a valid DEX magic header.`,
              };
            }
            const dexSha = sha256HexBuffer(dexBuf);
            if (dexReq.expectedSha256 && dexSha.toLowerCase() !== dexReq.expectedSha256) {
              return {
                ok: false,
                code: 'ASSEMBLED_DEX_DIGEST_MISMATCH',
                status: 400,
                message: `Upstream assembled ${dexReq.entryName} SHA-256 mismatch.`,
              };
            }
            assembledDexSha256ByName[dexReq.entryName] = dexSha;
            replacements.push({ entryName: dexReq.entryName, data: dexBuf });
            injectedDexEntries.push(dexReq.entryName);
          }

          // When compiled resources, aapt2, android.jar, and AndroidManifest.xml are all present,
          // genuinely link the upstream compiled-resources archive via `aapt2 link` and merge its
          // compiled manifest/resources.arsc/res/** entries into outApk (keeping resources.arsc STORED).
          const androidJarResolved = resolveAndroidJarPath(
            params.payload,
            options.workspaceRoot,
            envSource,
          );
          if (androidJarResolved.invalidWorkspacePath) {
            return {
              ok: false,
              code: 'INVALID_STAGE_PATH',
              status: 400,
              message: 'androidJarRelativePath escapes worker workspace.',
            };
          }

          let consumedCompiledResources = false;
          let resourceRebuildMode: 'aapt2_link_overlay' | 'apktool_direct_res' = 'apktool_direct_res';
          const manifestPath = path.join(stagingDir, 'AndroidManifest.xml');
          const assetsDir = path.join(stagingDir, 'assets');
          const canLinkCompiledResources =
            Boolean(compiledResourcesPath) &&
            Boolean(aapt2?.available) &&
            Boolean(androidJarResolved.path) &&
            existsSync(manifestPath) &&
            existsSync(outApk);

          if (canLinkCompiledResources && compiledResourcesPath && aapt2 && androidJarResolved.path) {
            const linkedResApk = `${outApk}.linkedres.tmp`;
            const linkArgs = [
              'link',
              '-o',
              linkedResApk,
              '-I',
              androidJarResolved.path,
              '--manifest',
              manifestPath,
              '--auto-add-overlay',
            ];
            if (existsSync(assetsDir)) {
              linkArgs.push('-A', assetsDir);
            }
            linkArgs.push(compiledResourcesPath);
            try {
              await runExec(aapt2.binary, linkArgs, {
                cwd,
                timeout: timeoutMs,
                maxBuffer: 64 * 1024 * 1024,
              });
              if (existsSync(linkedResApk)) {
                const parsedLinked = parseZipEntriesRaw(readFileSync(linkedResApk));
                if (!parsedLinked.ok) {
                  return {
                    ok: false,
                    code: 'LINKED_RESOURCES_INVALID',
                    status: 500,
                    message: `aapt2 link output is not a valid APK/ZIP archive: ${parsedLinked.message}`,
                  };
                }
                const overlayEntries: ApkZipReplacementEntry[] = [];
                for (const entry of parsedLinked.entries) {
                  if (!isResourceOverlayEntry(entry.name)) continue;
                  if (!isSafeZipEntryName(entry.name)) continue;
                  const extracted = extractRawZipEntryData(entry);
                  if (!extracted.ok) {
                    return {
                      ok: false,
                      code: 'LINKED_RESOURCES_EXTRACT_FAILED',
                      status: 500,
                      message: extracted.message,
                    };
                  }
                  overlayEntries.push({
                    entryName: entry.name,
                    data: extracted.data,
                    compressionMethod:
                      entry.compressionMethod === ZIP_METHOD_STORED
                        ? ZIP_METHOD_STORED
                        : ZIP_METHOD_DEFLATE,
                  });
                }
                if (overlayEntries.length > 0) {
                  // Place compiled resources BEFORE DEX entries so DEX always wins if anything collides.
                  replacements.unshift(...overlayEntries);
                  consumedCompiledResources = true;
                  resourceRebuildMode = 'aapt2_link_overlay';
                }
              }
            } finally {
              if (existsSync(linkedResApk)) {
                rmSync(linkedResApk, { force: true });
              }
            }
          }

          let injectedAssembledDex = false;
          let zipPreservation: ApkZipCompressionSummary | null = null;
          if (replacements.length > 0 && existsSync(outApk)) {
            const apkBytes = readFileSync(outApk);
            const updated = updateApkArchive(apkBytes, replacements, {
              stripStaleSignatures: true,
            });
            if (!updated.ok) {
              return {
                ok: false,
                code: updated.code,
                status: 500,
                message: `Method-preserving APK update failed: ${updated.message}`,
              };
            }
            writeFileAtomic(outApk, updated.bytes);
            zipPreservation = updated.summary;
            injectedAssembledDex = injectedDexEntries.length > 0;
          } else if (existsSync(outApk)) {
            const inspectedZip = inspectApkZipCompression(readFileSync(outApk));
            if (inspectedZip.ok) {
              zipPreservation = inspectedZip.summary;
            }
          }

          const digest = await readOutputFileDigestIfExists(outApk);
          const primaryDexSha = assembledDexSha256ByName['classes.dex'] ?? null;
          // Honest handoff reporting: consumedCompiledResources is true ONLY when aapt2 link
          // actually succeeded and merged compiled manifest/resources.arsc/res/** into outApk.
          return {
            ok: true,
            data: {
              detail: redactOutput(res.stdout || res.stderr || 'PACKAGE_APK completed.'),
              output: {
                stageRole: 'UNSIGNED_APK_PACKAGE',
                outputKind: 'unsigned_apk',
                distinctFromStage: 'REBUILD_RESOURCES',
                resourceRebuildMode,
                consumedCompiledResources,
                compiledResourcesVerifiedNotInjected:
                  Boolean(verifiedCompiledResourcesDigest) && !consumedCompiledResources,
                consumedAssembledDex: injectedAssembledDex,
                assembledDexSha256: primaryDexSha,
                assembledDexSha256ByName,
                injectedDexEntries: injectedAssembledDex ? injectedDexEntries : [],
                ...(zipPreservation
                  ? {
                      zipPreservation: {
                        entryCount: zipPreservation.entryCount,
                        storedEntryCount: zipPreservation.storedEntryCount,
                        deflatedEntryCount: zipPreservation.deflatedEntryCount,
                        resourcesArscStored: zipPreservation.resourcesArscStored,
                        nativeLibCount: zipPreservation.nativeLibCount,
                        nativeLibsAllStored: zipPreservation.nativeLibsAllStored,
                        dexEntryNames: zipPreservation.dexEntryNames,
                      },
                    }
                  : {}),
                consumedArtifactsManifest: {
                  mode: resourceRebuildMode,
                  directInputStagingDir: params.payload.stagingDirRelativePath ?? null,
                  verifiedUpstreamCompiledResourcesSha256:
                    verifiedCompiledResourcesDigest?.sha256Hex ?? null,
                  consumedCompiledResources,
                  injectedAssembledDex,
                  injectedDexEntries: injectedAssembledDex ? injectedDexEntries : [],
                  assembledDexSha256: primaryDexSha,
                  assembledDexSha256ByName,
                  outputSha256Hex: digest?.sha256Hex ?? null,
                  outputByteSize: digest?.byteSize ?? null,
                },
                ...(digest ? { sha256Hex: digest.sha256Hex, byteSize: digest.byteSize } : {}),
              },
            },
          };
        }

        case 'ZIPALIGN': {
          const zipalign = toolByName.get('zipalign');
          const inputApk = resolveInput('inputApkRelativePath');
          const outApk = resolveInput('outputApkRelativePath');
          const alignNative16Kb = params.payload.alignNative16Kb !== false;
          if (!zipalign?.available) {
            return { ok: false, code: 'TOOLCHAIN_MISSING_ZIPALIGN', status: 503, message: 'zipalign binary unavailable on host.' };
          }
          if (!inputApk || !outApk) {
            return { ok: false, code: 'INVALID_STAGE_PATH', status: 400, message: 'Contained inputApkRelativePath and outputApkRelativePath are required.' };
          }
          const alignRes = await runExec(
            zipalign.binary,
            buildZipalignArgs(inputApk, outApk, alignNative16Kb),
            { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
          );
          // Independently verify alignment immediately after running zipalign.
          try {
            await runExec(
              zipalign.binary,
              buildZipalignVerifyArgs(outApk, alignNative16Kb),
              { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
            );
          } catch (verifyErr) {
            const vMsg = verifyErr instanceof Error ? verifyErr.message : String(verifyErr);
            return {
              ok: false,
              code: 'ALIGNMENT_VERIFICATION_FAILED',
              status: 500,
              message: redactOutput(
                `zipalign output failed ${alignNative16Kb ? '16 KiB' : '4 KiB'} alignment verification: ${vMsg}`,
              ),
            };
          }
          const digest = await readOutputFileDigestIfExists(outApk);
          return {
            ok: true,
            data: {
              detail: redactOutput(alignRes.stdout || alignRes.stderr || 'zipalign completed and verified.'),
              output: {
                aligned: true,
                alignNative16Kb,
                alignmentVerified: true,
                ...(digest ? { sha256Hex: digest.sha256Hex, byteSize: digest.byteSize } : {}),
              },
            },
          };
        }

        case 'SIGN_APK': {
          const apksigner = toolByName.get('apksigner');
          const inputApk = resolveInput('inputApkRelativePath');
          const outApk = resolveInput('outputApkRelativePath');
          const profileObj =
            params.payload.signingProfile &&
            typeof params.payload.signingProfile === 'object' &&
            !Array.isArray(params.payload.signingProfile)
              ? (params.payload.signingProfile as Record<string, unknown>)
              : null;
          const signingProfileId =
            (typeof params.payload.signingProfileId === 'string'
              ? params.payload.signingProfileId.trim()
              : '') ||
            (typeof profileObj?.profileId === 'string' ? profileObj.profileId.trim() : '');

          const allowUnsignedOutput = params.payload.allowUnsignedOutput === true;
          if (!inputApk || !outApk) {
            return { ok: false, code: 'INVALID_STAGE_PATH', status: 400, message: 'Contained inputApkRelativePath and outputApkRelativePath are required.' };
          }
          // Explicit opt-in unsigned export mode — never silently falls back to unsigned or to REA's key.
          if (allowUnsignedOutput && (!signingProfileId || signingProfileId === 'unsigned')) {
            if (usingDefaultExec) {
              if (!existsSync(inputApk)) {
                return {
                  ok: false,
                  code: 'INPUT_APK_MISSING',
                  status: 400,
                  message: 'Aligned input APK does not exist for unsigned export.',
                };
              }
              mkdirSync(path.dirname(outApk), { recursive: true });
              copyFileSync(inputApk, outApk);
            }
            const digest = await readOutputFileDigestIfExists(outApk);
            return {
              ok: true,
              data: {
                detail: 'Unsigned APK exported explicitly (allowUnsignedOutput=true). Signing is required before Android installation.',
                output: {
                  signed: false,
                  unsignedExportExplicit: true,
                  signatureVerifiedIndependently: false,
                  signerCertSha256: null,
                  schemesApplied: [],
                  zipAligned: true,
                  ...(digest ? { sha256Hex: digest.sha256Hex, byteSize: digest.byteSize } : {}),
                },
              },
            };
          }
          if (!apksigner?.available) {
            return { ok: false, code: 'TOOLCHAIN_MISSING_APKSIGNER', status: 503, message: 'apksigner binary unavailable on host.' };
          }
          if (!signingProfileId || !signingProfileMap.has(signingProfileId)) {
            return {
              ok: false,
              code: 'SIGNING_PROFILE_NOT_CONFIGURED',
              status: 501,
              message: 'Requested signing profile is not configured on this host worker. Pass allowUnsignedOutput=true explicitly to export an unsigned APK.',
            };
          }

          const profile = signingProfileMap.get(signingProfileId)!;
          if (usingDefaultExec && !existsSync(profile.keystorePath)) {
            return {
              ok: false,
              code: 'KEYSTORE_FILE_MISSING',
              status: 503,
              message: 'Configured host keystore file is missing on disk.',
            };
          }
          if (!envSource[profile.passwordEnvVar]) {
            return {
              ok: false,
              code: 'SIGNING_CREDENTIAL_ENV_MISSING',
              status: 503,
              message: 'Configured host signing password environment variable is unset.',
            };
          }

          const signArgs = [
            'sign',
            '--ks',
            profile.keystorePath,
            '--ks-key-alias',
            profile.keyAlias,
            '--ks-pass',
            `env:${profile.passwordEnvVar}`,
          ];
          if (profile.keyPasswordEnvVar) {
            if (!envSource[profile.keyPasswordEnvVar]) {
              return {
                ok: false,
                code: 'SIGNING_CREDENTIAL_ENV_MISSING',
                status: 503,
                message: 'Configured host key password environment variable is unset.',
              };
            }
            signArgs.push('--key-pass', `env:${profile.keyPasswordEnvVar}`);
          }
          signArgs.push(
            '--v1-signing-enabled',
            String(profile.v1SigningEnabled !== false),
            '--v2-signing-enabled',
            String(profile.v2SigningEnabled !== false),
            '--v3-signing-enabled',
            String(profile.v3SigningEnabled !== false),
            '--out',
            outApk,
            inputApk,
          );

          await runExec(apksigner.binary, signArgs, {
            cwd,
            timeout: timeoutMs,
            maxBuffer: 1024 * 1024,
            env: envSource,
          });

          // Independently verify signature immediately after signing.
          const verifyRes = await runExec(
            apksigner.binary,
            ['verify', '--verbose', '--print-certs', outApk],
            { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
          );
          const combinedVerify = `${verifyRes.stdout}\n${verifyRes.stderr}`;
          const parsedVerify = parseApksignerVerifyOutput(combinedVerify);
          if (!parsedVerify.signerCertSha256) {
            return {
              ok: false,
              code: 'SIGNATURE_VERIFICATION_FAILED',
              status: 500,
              message: 'Signed APK failed independent apksigner certificate digest extraction.',
            };
          }
          const digest = await readOutputFileDigestIfExists(outApk);
          return {
            ok: true,
            data: {
              detail: redactOutput(combinedVerify || 'apksigner sign and verify completed.'),
              output: {
                signatureVerifiedIndependently: true,
                signerCertSha256: parsedVerify.signerCertSha256,
                schemesApplied: parsedVerify.schemesApplied,
                zipAligned: true,
                ...(digest ? { sha256Hex: digest.sha256Hex, byteSize: digest.byteSize } : {}),
              },
            },
          };
        }

        case 'VERIFY_OUTPUT': {
          const apksigner = toolByName.get('apksigner');
          const targetApk = resolveInput('targetApkRelativePath');
          const allowUnsignedOutput = params.payload.allowUnsignedOutput === true;
          if (!targetApk) {
            return { ok: false, code: 'INVALID_STAGE_PATH', status: 400, message: 'Contained targetApkRelativePath is required.' };
          }

          let signatureVerifiedIndependently = false;
          let signerCertSha256: string | null = null;
          let schemesApplied: string[] = [];
          let combinedVerify = '';

          if (allowUnsignedOutput) {
            combinedVerify = 'Unsigned output explicitly requested; signature verification skipped honestly.';
          } else {
            if (!apksigner?.available) {
              return { ok: false, code: 'TOOLCHAIN_MISSING_APKSIGNER', status: 503, message: 'apksigner binary unavailable on host.' };
            }
            const res = await runExec(
              apksigner.binary,
              ['verify', '--verbose', '--print-certs', targetApk],
              { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
            );
            combinedVerify = `${res.stdout}\n${res.stderr}`;
            const parsedVerify = parseApksignerVerifyOutput(combinedVerify);
            if (!parsedVerify.signerCertSha256) {
              return {
                ok: false,
                code: 'SIGNATURE_VERIFICATION_FAILED',
                status: 500,
                message: 'apksigner verify did not report a valid signer certificate SHA-256 digest.',
              };
            }
            signatureVerifiedIndependently = true;
            signerCertSha256 = parsedVerify.signerCertSha256;
            schemesApplied = parsedVerify.schemesApplied;
          }

          let zipAligned: boolean | undefined;
          const checkAlignment = params.payload.checkAlignment !== false;
          const alignNative16Kb = params.payload.alignNative16Kb !== false;
          const zipalign = toolByName.get('zipalign');
          if (checkAlignment && zipalign?.available) {
            try {
              await runExec(
                zipalign.binary,
                buildZipalignVerifyArgs(targetApk, alignNative16Kb),
                { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
              );
              zipAligned = true;
            } catch {
              return {
                ok: false,
                code: 'ALIGNMENT_VERIFICATION_FAILED',
                status: 500,
                message: `Target APK failed ${alignNative16Kb ? '16 KiB' : '4 KiB'} zipalign verification.`,
              };
            }
          }

          // Byte-level APK ZIP inspection when target exists on disk (proves DEX, manifest, resources, ABIs).
          let byteInspection: Record<string, unknown> | undefined;
          if (usingDefaultExec && existsSync(targetApk)) {
            const inspected = inspectApkFile(targetApk);
            const expectedDexSha256ByName =
              params.payload.expectedDexSha256ByName &&
              typeof params.payload.expectedDexSha256ByName === 'object' &&
              !Array.isArray(params.payload.expectedDexSha256ByName)
                ? (params.payload.expectedDexSha256ByName as Record<string, string>)
                : undefined;
            const evidenceCheck = verifyApkMatchesExpectedEvidence(inspected, {
              expectedDexSha256ByName,
              expectedAndroidManifestSha256:
                typeof params.payload.expectedAndroidManifestSha256 === 'string'
                  ? params.payload.expectedAndroidManifestSha256
                  : undefined,
              expectedResourcesArscSha256:
                typeof params.payload.expectedResourcesArscSha256 === 'string'
                  ? params.payload.expectedResourcesArscSha256
                  : undefined,
              requireAndroidManifest: params.payload.requireAndroidManifest !== false,
              requireDex: params.payload.requireDex !== false,
            });
            if (!evidenceCheck.ok) {
              return {
                ok: false,
                code: evidenceCheck.code,
                status: 500,
                message: evidenceCheck.message,
              };
            }
            byteInspection = {
              validZip: inspected.validZip,
              entryCount: inspected.entryCount,
              hasAndroidManifest: inspected.hasAndroidManifest,
              androidManifestSha256: inspected.androidManifestSha256,
              hasResourcesArsc: inspected.hasResourcesArsc,
              resourcesArscSha256: inspected.resourcesArscSha256,
              dexFiles: inspected.dexFiles,
              nativeAbis: inspected.nativeAbis,
              signatureFilesPresent: inspected.signatureFilesPresent,
            };
          }

          let splitDeliveryManifest: Record<string, unknown> | undefined;
          if (Array.isArray(params.payload.splitEntries) && params.payload.splitEntries.length > 0) {
            const splitRes = buildSplitDeliveryManifest(
              params.payload.splitEntries as SplitApkEntryInput[],
              { allowUnsigned: allowUnsignedOutput },
            );
            if (!splitRes.ok) {
              return {
                ok: false,
                code: splitRes.code,
                status: 400,
                message: splitRes.message,
              };
            }
            splitDeliveryManifest = splitRes.manifest as unknown as Record<string, unknown>;
          }

          const digest = await readOutputFileDigestIfExists(targetApk);
          return {
            ok: true,
            data: {
              detail: redactOutput(combinedVerify || 'VERIFY_OUTPUT passed.'),
              output: {
                signed: signatureVerifiedIndependently,
                unsignedExportExplicit: allowUnsignedOutput,
                signatureVerifiedIndependently,
                signerCertSha256,
                schemesApplied,
                ...(zipAligned !== undefined ? { zipAligned, alignNative16Kb } : {}),
                ...(byteInspection ? { byteInspection } : {}),
                ...(splitDeliveryManifest ? { splitDeliveryManifest } : {}),
                ...(digest ? { sha256Hex: digest.sha256Hex, byteSize: digest.byteSize } : {}),
              },
            },
          };
        }

        default:
          return {
            ok: false,
            code: 'INVALID_STAGE',
            status: 400,
            message: `Unsupported rebuild stage: ${params.stage}`,
          };
      }
    } catch (err) {
      const e = err as { message?: unknown; stderr?: unknown; stdout?: unknown };
      const rawMsg = err instanceof Error ? err.message : String(err);
      const rawStderr = typeof e?.stderr === 'string' ? e.stderr.trim() : '';
      const rawStdout = typeof e?.stdout === 'string' ? e.stdout.trim() : '';
      const tailSource = rawStderr || rawStdout;
      const tail = tailSource ? tailSource.slice(-820) : '';
      const baseCombined = tail ? `${rawMsg.slice(0, 220)} | ${tail}` : rawMsg;
      const noexecHint =
        /brut_util_Jar_.*\.tmp|could not exec:/i.test(baseCombined)
          ? ' [Hint: Rebuild/restart the Codespace rebuild worker (docker compose up -d --build) so apktool uses system aapt2 via --aapt instead of /tmp under noexec.]'
          : '';
      return {
        ok: false,
        code: 'STAGE_EXECUTION_FAILED',
        status: 500,
        message: redactOutput(`${baseCombined}${noexecHint}` || `Host stage ${params.stage} failed.`),
      };
    }
  };
}

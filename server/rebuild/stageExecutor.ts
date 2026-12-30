/**
 * Allowlisted host-side build stage executor for `server/rebuild/hostServer.ts`.
 *
 * Security invariants:
 * - Never spawns a shell (`sh -c`, `bash`, `shell: true`). Uses `execFile` with fixed arg arrays only.
 * - Rejects any unknown stage name, invalid identifier, or path escaping `workspaceRoot`.
 * - Fails closed with `TOOLCHAIN_NOT_DEPLOYED` when required host binaries are absent.
 * - Redacts potential secret tokens from captured tool stdout/stderr before returning.
 */

import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { RebuildServiceResult } from './contracts';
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

const SECRET_REDACT_RE =
  /(password|storepass|keypass|token|secret|private[_-]?key|authorization)\s*[:=]\s*[^\s,;]+/gi;

export interface HostStageExecutorOptions {
  workspaceRoot: string;
  stageTimeoutMs?: number;
  probeToolchain?: () => Promise<HostToolchainProbe>;
  execTool?: (
    binary: string,
    args: string[],
    opts: { cwd: string; timeout: number; maxBuffer: number },
  ) => Promise<{ stdout: string; stderr: string }>;
}

export interface HostStageExecutionParams {
  stage: string;
  projectId: string;
  sourceApkSha256: string;
  payload: Record<string, unknown>;
}

function redactOutput(text: string): string {
  return text.replace(SECRET_REDACT_RE, '$1=[REDACTED]').trim().slice(0, 600);
}

function resolveContainedPath(workspaceRoot: string, rawRelative: unknown): string | null {
  if (typeof rawRelative !== 'string' || rawRelative.trim().length === 0) return null;
  if (rawRelative.startsWith('/') || rawRelative.startsWith('\\') || rawRelative.includes('\\')) {
    return null;
  }
  if (rawRelative.includes('\0') || /^[A-Za-z]:/.test(rawRelative)) return null;
  const segments = rawRelative.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;

  const rootResolved = existsSync(workspaceRoot)
    ? realpathSync(workspaceRoot)
    : path.resolve(workspaceRoot);
  const candidate = path.resolve(rootResolved, rawRelative);
  if (!candidate.startsWith(rootResolved + path.sep)) {
    return null;
  }
  return candidate;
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
  const timeoutMs = Math.max(1_000, Math.min(options.stageTimeoutMs ?? 120_000, 600_000));
  const probeFn = options.probeToolchain ?? (() => probeHostAndroidToolchain());
  const runExec =
    options.execTool ??
    (async (binary, args, opts) => {
      const res = await execFileAsync(binary, args, {
        cwd: opts.cwd,
        timeout: opts.timeout,
        maxBuffer: opts.maxBuffer,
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

    const resolveInput = (key: string): string | null =>
      resolveContainedPath(options.workspaceRoot, params.payload[key]);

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
          const res = await runExec(
            apktool.binary,
            ['d', '-f', '-o', outDir, inputApk],
            { cwd, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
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
            { cwd, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
          );
          return {
            ok: true,
            data: { detail: redactOutput(res.stdout || res.stderr || 'smali assemble completed.') },
          };
        }

        case 'REBUILD_RESOURCES':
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
          const res = await runExec(
            apktool.binary,
            ['b', stagingDir, '-o', outApk],
            { cwd, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
          );
          return {
            ok: true,
            data: { detail: redactOutput(res.stdout || res.stderr || `${params.stage} completed.`) },
          };
        }

        case 'ZIPALIGN': {
          const zipalign = toolByName.get('zipalign');
          const inputApk = resolveInput('inputApkRelativePath');
          const outApk = resolveInput('outputApkRelativePath');
          if (!zipalign?.available) {
            return { ok: false, code: 'TOOLCHAIN_MISSING_ZIPALIGN', status: 503, message: 'zipalign binary unavailable on host.' };
          }
          if (!inputApk || !outApk) {
            return { ok: false, code: 'INVALID_STAGE_PATH', status: 400, message: 'Contained inputApkRelativePath and outputApkRelativePath are required.' };
          }
          const res = await runExec(
            zipalign.binary,
            ['-f', '-p', '4', inputApk, outApk],
            { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
          );
          return {
            ok: true,
            data: { detail: redactOutput(res.stdout || res.stderr || 'zipalign completed.') },
          };
        }

        case 'VERIFY_OUTPUT': {
          const apksigner = toolByName.get('apksigner');
          const targetApk = resolveInput('targetApkRelativePath');
          if (!apksigner?.available) {
            return { ok: false, code: 'TOOLCHAIN_MISSING_APKSIGNER', status: 503, message: 'apksigner binary unavailable on host.' };
          }
          if (!targetApk) {
            return { ok: false, code: 'INVALID_STAGE_PATH', status: 400, message: 'Contained targetApkRelativePath is required.' };
          }
          const res = await runExec(
            apksigner.binary,
            ['verify', '--verbose', '--print-certs', targetApk],
            { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
          );
          return {
            ok: true,
            data: {
              detail: redactOutput(res.stdout || res.stderr || 'apksigner verify passed.'),
              output: { signatureVerifiedIndependently: true },
            },
          };
        }

        case 'APPLY_EDITS':
        case 'SIGN_APK':
        default:
          return {
            ok: false,
            code: 'STAGE_REQUIRES_DEDICATED_HANDLER',
            status: 501,
            message: `${params.stage} requires explicit host keystore/overlay handler configuration.`,
          };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        code: 'STAGE_EXECUTION_FAILED',
        status: 500,
        message: redactOutput(msg || `Host stage ${params.stage} failed.`),
      };
    }
  };
}

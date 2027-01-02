import {
  planCodespaceRebuildStages,
  type RebuildEditFlags,
} from './rebuildRoutingPolicy.ts';

export const LEVEL_4_COMPILE_TASK_ID = 'task_dev_compile' as const;

export const LEVEL_4_COMPILE_REQUIRED_TOOLS = [
  'codespace_worker_health',
  'codespace_upload_active_apk',
  'codespace_run_rebuild_stage',
  'codespace_download_artifact',
] as const;

export const LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS = [
  'native_check_toolchain',
  'native_stage_snapshot',
  'native_assemble_smali',
  'native_package_apk',
  'native_zipalign_apk',
  'native_sign_apk',
  'native_verify_apk',
] as const;

export const LEVEL_4_COMPILE_REQUIRED_STAGES = [
  'DECODE_AND_STAGE',
  'PACKAGE_APK',
  'ZIPALIGN',
  'SIGN_APK',
  'VERIFY_OUTPUT',
] as const;

export interface ObservedToolExecution {
  toolName: string;
  ok: boolean;
  summary: string;
  args?: Record<string, unknown>;
  data?: unknown;
  error?: string;
}

export interface TaskCompletionEvidenceResult {
  ok: boolean;
  executionMode?: 'codespace' | 'native_jvm';
  requiredTools: string[];
  missingTools: string[];
  failedTools: string[];
  missingStages: string[];
  failedStages: string[];
  skippedStages?: string[];
  missingArtifacts: string[];
  reasons: string[];
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const NATIVE_COMPILE_TOOL_SET = new Set<string>(LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS);
const CODESPACE_COMPILE_TOOL_SET = new Set<string>(LEVEL_4_COMPILE_REQUIRED_TOOLS);
const CODESPACE_PIPELINE_ONLY_SET = new Set<string>([
  'codespace_upload_active_apk',
  'codespace_run_rebuild_stage',
  'codespace_download_artifact',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value.trim());
}

function extractStageName(exec: ObservedToolExecution): string | null {
  if (isRecord(exec.data)) {
    const fromData = asNonEmptyString(exec.data['stage']);
    if (fromData) return fromData.toUpperCase();
  }
  if (isRecord(exec.args)) {
    const fromArgs = asNonEmptyString(exec.args['stage']);
    if (fromArgs) return fromArgs.toUpperCase();
  }
  return null;
}

function extractStageOutput(exec: ObservedToolExecution): Record<string, unknown> | null {
  if (!isRecord(exec.data)) return null;
  const output = exec.data['output'];
  return isRecord(output) ? output : null;
}

function hasVerifiedSchemes(output: Record<string, unknown>): boolean {
  const schemes = output['schemesApplied'];
  if (Array.isArray(schemes)) {
    return schemes.some((s) => typeof s === 'string' && s.trim().length > 0);
  }
  return false;
}

function declaresNativeCompileOnly(requiredTools?: readonly string[]): boolean {
  if (!Array.isArray(requiredTools) || requiredTools.length === 0) return false;
  let hasNative = false;
  let hasCodespace = false;
  for (const raw of requiredTools) {
    const tool = asNonEmptyString(raw);
    if (!tool) continue;
    if (NATIVE_COMPILE_TOOL_SET.has(tool)) hasNative = true;
    if (CODESPACE_COMPILE_TOOL_SET.has(tool)) hasCodespace = true;
  }
  return hasNative && !hasCodespace;
}

function resolveCompileExecutionMode(
  requiredTools: readonly string[] | undefined,
  executions: readonly ObservedToolExecution[],
  recordedExecutionMode?: 'codespace' | 'native_jvm',
): 'codespace' | 'native_jvm' {
  // An explicitly recorded execution mode (or native-only requiredTools declaration)
  // must NEVER be overridden by a healthy codespace_worker_health probe.
  if (recordedExecutionMode) return recordedExecutionMode;
  if (declaresNativeCompileOnly(requiredTools)) return 'native_jvm';
  const hasNativeExecution = executions.some((e) => NATIVE_COMPILE_TOOL_SET.has(e.toolName));
  const hasCodespacePipelineExecution = executions.some((e) =>
    CODESPACE_PIPELINE_ONLY_SET.has(e.toolName),
  );
  const hasHealthyDeployedCodespace = executions.some(
    (e) =>
      e.toolName === 'codespace_worker_health' &&
      e.ok &&
      isRecord(e.data) &&
      isRecord(e.data['health']) &&
      e.data['health']['deployed'] === true,
  );
  if (hasNativeExecution && !hasCodespacePipelineExecution && !hasHealthyDeployedCodespace) {
    return 'native_jvm';
  }
  return 'codespace';
}

export function getEffectiveRequiredTools(
  taskId: string,
  requiredTools?: readonly string[],
): string[] {
  const out = new Set<string>();
  if (Array.isArray(requiredTools)) {
    for (const tool of requiredTools) {
      const clean = asNonEmptyString(tool);
      if (clean) out.add(clean);
    }
  }
  if (taskId === LEVEL_4_COMPILE_TASK_ID) {
    const defaults = declaresNativeCompileOnly(requiredTools)
      ? LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS
      : LEVEL_4_COMPILE_REQUIRED_TOOLS;
    for (const tool of defaults) {
      out.add(tool);
    }
  }
  return Array.from(out);
}

/**
 * Pure gate verifying that a task's declared `requiredTools` actually executed
 * via the tool broker and succeeded, and that `task_dev_compile` produced
 * verifiable end-to-end APK build, signing, alignment, and verification evidence
 * via either the remote Codespaces worker or the on-device pure-JVM toolchain.
 * Free-form agent text and passive/pre-executed steps are intentionally excluded.
 */
export function evaluateTaskCompletionEvidence(input: {
  taskId: string;
  requiredTools?: readonly string[];
  executions: readonly ObservedToolExecution[];
  executionMode?: 'codespace' | 'native_jvm';
  requiredStages?: readonly string[];
  skippedStages?: readonly string[];
  editFlags?: RebuildEditFlags;
}): TaskCompletionEvidenceResult {
  const isCompileTask = input.taskId === LEVEL_4_COMPILE_TASK_ID;
  const executionMode = isCompileTask
    ? resolveCompileExecutionMode(input.requiredTools, input.executions, input.executionMode)
    : undefined;
  const requiredTools =
    isCompileTask && executionMode === 'native_jvm'
      ? Array.from(
          new Set([
            ...(Array.isArray(input.requiredTools)
              ? input.requiredTools
                  .map((t) => asNonEmptyString(t))
                  .filter((t): t is string => t !== null && !CODESPACE_COMPILE_TOOL_SET.has(t))
              : []),
            ...LEVEL_4_NATIVE_COMPILE_REQUIRED_TOOLS,
          ]),
        )
      : getEffectiveRequiredTools(input.taskId, input.requiredTools);

  if (requiredTools.length === 0) {
    return {
      ok: true,
      requiredTools: [],
      missingTools: [],
      failedTools: [],
      missingStages: [],
      failedStages: [],
      missingArtifacts: [],
      reasons: [],
    };
  }

  const missingTools: string[] = [];
  const failedTools: string[] = [];
  const missingStages: string[] = [];
  const failedStages: string[] = [];
  const missingArtifacts: string[] = [];
  const reasons: string[] = [];

  for (const toolName of requiredTools) {
    const calls = input.executions.filter((e) => e.toolName === toolName);
    if (calls.length === 0) {
      missingTools.push(toolName);
      reasons.push(`Required tool "${toolName}" was never executed.`);
      continue;
    }
    if (!calls.some((c) => c.ok)) {
      failedTools.push(toolName);
      const last = calls[calls.length - 1]!;
      const errText = asNonEmptyString(last.error);
      const summaryText = asNonEmptyString(last.summary);
      const detail =
        errText && summaryText && errText === 'CLIENT_TOOL_TIMEOUT' && summaryText !== errText
          ? `${errText} — ${summaryText}`
          : errText ?? summaryText;
      reasons.push(
        `Required tool "${toolName}" did not succeed${detail ? `: ${detail}` : '.'}`,
      );
    }
  }

  if (isCompileTask && executionMode === 'native_jvm') {
    const okCalls = (name: string) => input.executions.filter((e) => e.toolName === name && e.ok);

    // 1. On-device toolchain probe must report dexAndSignReady === true
    const toolchainOk = okCalls('native_check_toolchain');
    if (toolchainOk.length > 0) {
      const ready = toolchainOk.some(
        (e) =>
          isRecord(e.data) &&
          isRecord(e.data['toolchain']) &&
          e.data['toolchain']['dexAndSignReady'] === true,
      );
      if (!ready) {
        missingArtifacts.push('native_toolchain_ready');
        reasons.push(
          'native_check_toolchain did not confirm on-device pure-JVM build tools are ready (toolchain.dexAndSignReady !== true).',
        );
      }
    }

    // 2. Snapshot staging must record snapshotId and at least one staged file with SHA-256
    const stageOk = okCalls('native_stage_snapshot');
    if (stageOk.length > 0) {
      const validStage = stageOk.some((e) => {
        if (!isRecord(e.data)) return false;
        if (!asNonEmptyString(e.data['snapshotId'])) return false;
        const files = e.data['stagedFiles'];
        return (
          Array.isArray(files) &&
          files.some((f) => isRecord(f) && isSha256Hex(f['sha256Hex']))
        );
      });
      if (!validStage) {
        missingArtifacts.push('native_staged_snapshot');
        reasons.push(
          'native_stage_snapshot did not return a snapshotId and staged file SHA-256 checksum.',
        );
      }
    }

    // 3. Smali assembly must confirm assembled === true, dexMagicValid === true, and 64-char sha256Hex
    const asmOk = okCalls('native_assemble_smali');
    if (asmOk.length > 0) {
      const validAsm = asmOk.some(
        (e) =>
          isRecord(e.data) &&
          e.data['assembled'] === true &&
          e.data['dexMagicValid'] === true &&
          isSha256Hex(e.data['sha256Hex']),
      );
      if (!validAsm) {
        missingArtifacts.push('native_assembled_dex');
        reasons.push(
          'native_assemble_smali did not return verified DEX assembly evidence (assembled: true, dexMagicValid: true, sha256Hex).',
        );
      }
    }

    // 4. Packaging must confirm packaged === true, uncompressed resources.arsc, and sha256Hex
    const pkgOk = okCalls('native_package_apk');
    if (pkgOk.length > 0) {
      const validPkg = pkgOk.some(
        (e) =>
          isRecord(e.data) &&
          e.data['packaged'] === true &&
          e.data['resourcesArscStored'] !== false &&
          isSha256Hex(e.data['sha256Hex']),
      );
      if (!validPkg) {
        missingArtifacts.push('native_packaged_apk');
        reasons.push(
          'native_package_apk did not return valid APK packaging evidence (packaged: true, resourcesArscStored !== false, sha256Hex).',
        );
      }
    }

    // 5. Zipalign must confirm aligned === true and sha256Hex
    const alignOk = okCalls('native_zipalign_apk');
    if (alignOk.length > 0) {
      const validAlign = alignOk.some(
        (e) =>
          isRecord(e.data) &&
          e.data['aligned'] === true &&
          isSha256Hex(e.data['sha256Hex']),
      );
      if (!validAlign) {
        missingArtifacts.push('native_zipaligned_apk');
        reasons.push(
          'native_zipalign_apk did not return valid alignment evidence (aligned: true, sha256Hex).',
        );
      }
    }

    // 6. Signing must confirm signed, verifiedIndependently, sha256Hex, signerCertSha256, and schemesApplied
    const signOk = okCalls('native_sign_apk');
    let nativeSignSha256: string | null = null;
    if (signOk.length > 0) {
      const validSign = signOk.find(
        (e) =>
          isRecord(e.data) &&
          e.data['signed'] === true &&
          e.data['verifiedIndependently'] === true &&
          isSha256Hex(e.data['sha256Hex']) &&
          isSha256Hex(e.data['signerCertSha256']) &&
          hasVerifiedSchemes(e.data),
      );
      if (!validSign) {
        missingArtifacts.push('signed_apk_evidence');
        reasons.push(
          'native_sign_apk did not return complete verification evidence (signed: true, verifiedIndependently: true, sha256Hex, signerCertSha256, schemesApplied).',
        );
      } else {
        nativeSignSha256 = ((validSign.data as Record<string, unknown>)['sha256Hex'] as string)
          .trim()
          .toLowerCase();
      }
    }

    // 7. Independent ApkVerifier check must confirm verified === true, errorCount === 0, matching sha256Hex
    const verifyOk = okCalls('native_verify_apk');
    let nativeVerifySha256: string | null = null;
    if (verifyOk.length > 0) {
      const validVerify = verifyOk.find(
        (e) =>
          isRecord(e.data) &&
          e.data['verified'] === true &&
          e.data['errorCount'] === 0 &&
          isSha256Hex(e.data['sha256Hex']) &&
          isSha256Hex(e.data['signerCertSha256']) &&
          hasVerifiedSchemes(e.data),
      );
      if (!validVerify) {
        missingArtifacts.push('verify_output_evidence');
        reasons.push(
          'native_verify_apk did not confirm valid APK verification (verified: true, errorCount: 0, sha256Hex, signerCertSha256, schemesApplied).',
        );
      } else {
        nativeVerifySha256 = ((validVerify.data as Record<string, unknown>)['sha256Hex'] as string)
          .trim()
          .toLowerCase();
      }
    }

    if (nativeSignSha256 && nativeVerifySha256 && nativeSignSha256 !== nativeVerifySha256) {
      missingArtifacts.push('verify_sha256_mismatch');
      reasons.push(
        `native_verify_apk sha256Hex (${nativeVerifySha256}) does not match native_sign_apk sha256Hex (${nativeSignSha256}).`,
      );
    }

    return {
      ok:
        missingTools.length === 0 &&
        failedTools.length === 0 &&
        missingStages.length === 0 &&
        failedStages.length === 0 &&
        missingArtifacts.length === 0,
      executionMode,
      requiredTools,
      missingTools,
      failedTools,
      missingStages,
      failedStages,
      missingArtifacts,
      reasons,
    };
  }

  if (isCompileTask) {
    // 1. Worker health must explicitly report deployed: true
    const healthOkCalls = input.executions.filter(
      (e) => e.toolName === 'codespace_worker_health' && e.ok,
    );
    if (healthOkCalls.length > 0) {
      const hasDeployedWorker = healthOkCalls.some((e) => {
        if (!isRecord(e.data)) return false;
        const health = e.data['health'];
        return isRecord(health) && health['deployed'] === true;
      });
      if (!hasDeployedWorker) {
        missingArtifacts.push('codespace_worker_deployed');
        reasons.push(
          'codespace_worker_health did not confirm Android build tools are deployed (health.deployed !== true).',
        );
      }
    }

    // 2. Upload must return artifactId and 64-char SHA-256
    const uploadOkCalls = input.executions.filter(
      (e) => e.toolName === 'codespace_upload_active_apk' && e.ok,
    );
    if (uploadOkCalls.length > 0) {
      const hasValidUpload = uploadOkCalls.some(
        (e) =>
          isRecord(e.data) &&
          asNonEmptyString(e.data['artifactId']) !== null &&
          isSha256Hex(e.data['sha256Hex']),
      );
      if (!hasValidUpload) {
        missingArtifacts.push('uploaded_apk_artifact');
        reasons.push(
          'codespace_upload_active_apk did not return a valid artifactId and 64-char sha256Hex.',
        );
      }
    }

    // 3. Required Codespace rebuild stages must all execute and succeed
    const stageCalls = input.executions.filter(
      (e) => e.toolName === 'codespace_run_rebuild_stage',
    );
    const stageOkByName = new Map<string, ObservedToolExecution[]>();
    const stageAnyByName = new Map<string, ObservedToolExecution[]>();
    for (const call of stageCalls) {
      const stage = extractStageName(call);
      if (!stage) continue;
      const allList = stageAnyByName.get(stage) ?? [];
      allList.push(call);
      stageAnyByName.set(stage, allList);
      if (call.ok) {
        const okList = stageOkByName.get(stage) ?? [];
        okList.push(call);
        stageOkByName.set(stage, okList);
      }
    }

    const stagePlan = input.editFlags ? planCodespaceRebuildStages(input.editFlags) : null;
    const requiredStageList = Array.isArray(input.requiredStages) && input.requiredStages.length > 0
      ? Array.from(
          new Set(
            input.requiredStages
              .map((s) => asNonEmptyString(s)?.toUpperCase() ?? null)
              .filter((s): s is string => s !== null),
          ),
        )
      : stagePlan
        ? stagePlan.requiredStages
        : [...LEVEL_4_COMPILE_REQUIRED_STAGES];
    const skippedStageList = Array.isArray(input.skippedStages)
      ? Array.from(
          new Set(
            input.skippedStages
              .map((s) => asNonEmptyString(s)?.toUpperCase() ?? null)
              .filter((s): s is string => s !== null),
          ),
        )
      : stagePlan
        ? stagePlan.skippedStages.map((s) => s.stage)
        : [];

    for (const stage of requiredStageList) {
      const attempted = stageAnyByName.get(stage) ?? [];
      const succeeded = stageOkByName.get(stage) ?? [];
      if (attempted.length === 0) {
        missingStages.push(stage);
        reasons.push(`Required rebuild stage "${stage}" was never executed.`);
      } else if (succeeded.length === 0) {
        failedStages.push(stage);
        const last = attempted[attempted.length - 1]!;
        const detail = asNonEmptyString(last.error) ?? asNonEmptyString(last.summary);
        reasons.push(
          `Required rebuild stage "${stage}" failed${detail ? `: ${detail}` : '.'}`,
        );
      }
    }

    // If APPLY_EDITS was optional (not already checked above) and attempted, fail if every attempt failed
    if (!requiredStageList.includes('APPLY_EDITS')) {
      const applyAttempted = stageAnyByName.get('APPLY_EDITS') ?? [];
      const applySucceeded = stageOkByName.get('APPLY_EDITS') ?? [];
      if (applyAttempted.length > 0 && applySucceeded.length === 0) {
        failedStages.push('APPLY_EDITS');
        reasons.push('Optional rebuild stage "APPLY_EDITS" was attempted but never succeeded.');
      }
    }
    var resolvedSkippedStages: string[] | undefined =
      skippedStageList.length > 0 ? skippedStageList : undefined;

    // 4. SIGN_APK output must confirm independent verification, registered artifactId, SHA-256, signer cert SHA-256, and schemes
    const signOkCalls = stageOkByName.get('SIGN_APK') ?? [];
    let verifiedSignArtifactId: string | null = null;
    let verifiedSignSha256: string | null = null;
    if (signOkCalls.length > 0) {
      const validSign = signOkCalls.find((call) => {
        const out = extractStageOutput(call);
        if (!out) return false;
        return (
          out['signatureVerifiedIndependently'] === true &&
          isSha256Hex(out['signerCertSha256']) &&
          asNonEmptyString(out['artifactId']) !== null &&
          isSha256Hex(out['sha256Hex']) &&
          hasVerifiedSchemes(out)
        );
      });
      if (!validSign) {
        missingArtifacts.push('signed_apk_evidence');
        reasons.push(
          'SIGN_APK did not return complete verification evidence (artifactId from registerOutputArtifact: true, sha256Hex, signerCertSha256, signatureVerifiedIndependently: true, and schemesApplied).',
        );
      } else {
        const out = extractStageOutput(validSign)!;
        verifiedSignArtifactId = asNonEmptyString(out['artifactId']);
        verifiedSignSha256 = (out['sha256Hex'] as string).trim().toLowerCase();
      }
    }

    // 5. VERIFY_OUTPUT must confirm independent signature verification, digest, schemes, and non-failed alignment
    const verifyOkCalls = stageOkByName.get('VERIFY_OUTPUT') ?? [];
    let verifiedOutputSha256: string | null = null;
    if (verifyOkCalls.length > 0) {
      const validVerify = verifyOkCalls.find((call) => {
        const out = extractStageOutput(call);
        if (!out) return false;
        if (out['zipAligned'] === false) return false;
        return (
          out['signatureVerifiedIndependently'] === true &&
          isSha256Hex(out['signerCertSha256']) &&
          isSha256Hex(out['sha256Hex']) &&
          hasVerifiedSchemes(out)
        );
      });
      if (!validVerify) {
        missingArtifacts.push('verify_output_evidence');
        reasons.push(
          'VERIFY_OUTPUT did not return valid apksigner/alignment verification evidence (signatureVerifiedIndependently: true, signerCertSha256, sha256Hex, schemesApplied, zipAligned !== false).',
        );
      } else {
        const out = extractStageOutput(validVerify)!;
        verifiedOutputSha256 = (out['sha256Hex'] as string).trim().toLowerCase();
      }
    }

    if (
      verifiedSignSha256 &&
      verifiedOutputSha256 &&
      verifiedSignSha256 !== verifiedOutputSha256
    ) {
      missingArtifacts.push('verify_sha256_mismatch');
      reasons.push(
        `VERIFY_OUTPUT sha256Hex (${verifiedOutputSha256}) does not match SIGN_APK sha256Hex (${verifiedSignSha256}).`,
      );
    }

    // 6. Download must return artifactId + 64-char sha256Hex matching SIGN_APK when present
    const downloadOkCalls = input.executions.filter(
      (e) => e.toolName === 'codespace_download_artifact' && e.ok,
    );
    if (downloadOkCalls.length > 0) {
      const validDownloads = downloadOkCalls.filter(
        (e) =>
          isRecord(e.data) &&
          asNonEmptyString(e.data['artifactId']) !== null &&
          isSha256Hex(e.data['sha256Hex']),
      );
      if (validDownloads.length === 0) {
        missingArtifacts.push('downloaded_apk_artifact');
        reasons.push(
          'codespace_download_artifact did not return a valid artifactId and 64-char sha256Hex.',
        );
      } else if (verifiedSignArtifactId || verifiedSignSha256) {
        const matched = validDownloads.some((e) => {
          const data = e.data as Record<string, unknown>;
          const dlId = asNonEmptyString(data['artifactId']);
          const dlSha = (data['sha256Hex'] as string).trim().toLowerCase();
          if (verifiedSignArtifactId && dlId !== verifiedSignArtifactId) return false;
          if (verifiedSignSha256 && dlSha !== verifiedSignSha256) return false;
          return true;
        });
        if (!matched) {
          missingArtifacts.push('downloaded_artifact_mismatch');
          reasons.push(
            'codespace_download_artifact did not download the exact signed artifactId and sha256Hex produced by SIGN_APK.',
          );
        }
      }
    }
  }

  const skippedStagesOut =
    isCompileTask && executionMode === 'codespace' && typeof resolvedSkippedStages !== 'undefined'
      ? resolvedSkippedStages
      : undefined;

  return {
    ok:
      missingTools.length === 0 &&
      failedTools.length === 0 &&
      missingStages.length === 0 &&
      failedStages.length === 0 &&
      missingArtifacts.length === 0,
    ...(executionMode ? { executionMode } : {}),
    requiredTools,
    missingTools,
    failedTools,
    missingStages,
    failedStages,
    ...(skippedStagesOut ? { skippedStages: skippedStagesOut } : {}),
    missingArtifacts,
    reasons,
  };
}

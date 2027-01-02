import {
  REA_EDITABLE_FORMATS,
  isEditToolName,
  redactPotentialSecrets,
} from '../reaAgentTools.ts';
import type { EditableArtifactFormat } from '../../../core/models.ts';
import {
  getToolCatalogEntry,
  isRegisteredAgentId,
  isToolAllowedForAgent,
} from './agentRegistry.ts';
import type { AgentId, AutonomyLevel, ToolCatalogEntry } from './types.ts';
import {
  getSpecialistRoleProfile,
  isToolAllowedForSpecialistRole,
} from './specialistRegistry.ts';

export type PolicyDenyCode =
  | 'UNKNOWN_AGENT'
  | 'UNKNOWN_TOOL'
  | 'ROLE_FORBIDDEN'
  | 'AUTONOMY_TOO_LOW'
  | 'TASK_READ_ONLY'
  | 'INVALID_PATH'
  | 'UNSUPPORTED_FORMAT'
  | 'PROJECT_SCOPE_MISMATCH';

export interface ToolPolicyInput {
  agentId: AgentId | string;
  toolName: string;
  arguments: Record<string, unknown>;
  autonomyLevel: AutonomyLevel;
  taskReadOnly: boolean;
  runProjectId: string | null;
  approved?: boolean;
  requireEditApproval?: boolean;
}

export type ToolPolicyDecision =
  | {
      verdict: 'ALLOW';
      tool: ToolCatalogEntry;
      reasons: string[];
    }
  | {
      verdict: 'REQUIRE_APPROVAL';
      tool: ToolCatalogEntry;
      actionType: string;
      actionSummary: string;
      reasons: string[];
    }
  | {
      verdict: 'DENY';
      code: PolicyDenyCode;
      reason: string;
    };

const READ_ONLY_ORIGINAL_EXTENSIONS = ['.dex', '.so', '.apk', '.apks', '.xapk', '.arsc', '.rsa', '.sf', '.mf'];
const LEVEL_2_BLOCKED_TOOLS = new Set<string>([
  'restore_working_copy_revision',
  'git_write_cloned_file',
  'git_push_changes',
  'git_export_project_to_repo',
  'codespace_run_rebuild_stage',
  'codespace_upload_active_apk',
  'codespace_upload_working_copy_overlay',
  'codespace_download_artifact',
  'start_apk_rebuild',
  'native_generate_keystore_key',
  'native_sign_apk',
]);
const LEVEL_4_AUTO_COMPILE_TOOLS = new Set<string>([
  'codespace_start',
  'codespace_stop',
  'codespace_run_rebuild_stage',
  'codespace_upload_active_apk',
  'codespace_upload_working_copy_overlay',
  'codespace_download_artifact',
  'start_apk_rebuild',
  'native_generate_keystore_key',
  'native_sign_apk',
]);
const CROSS_PROJECT_ALLOWED_TOOLS = new Set<string>([
  'list_projects',
  'compare_apk_projects',
]);

export function validateWorkingCopyPath(
  rawPath: unknown,
): { ok: true; path: string } | { ok: false; reason: string } {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    return { ok: false, reason: 'artifactPath must be a non-empty string.' };
  }
  const normalized = rawPath.trim().replaceAll('\\', '/');
  if (normalized.includes('\0')) {
    return { ok: false, reason: 'artifactPath contains invalid null byte.' };
  }
  if (normalized.startsWith('/')) {
    return { ok: false, reason: 'artifactPath must be relative to the working copy.' };
  }
  const segments = normalized.split('/');
  if (segments.some((s) => s === '..' || s === '.')) {
    return { ok: false, reason: 'artifactPath cannot contain path traversal segments.' };
  }
  const lower = normalized.toLowerCase();
  if (lower.startsWith('.git/') || lower === '.git' || segments.some((s) => s.toLowerCase() === '.git')) {
    return { ok: false, reason: 'Writes inside .git/ are forbidden.' };
  }
  if (lower.startsWith('meta-inf/') || lower === 'meta-inf') {
    return { ok: false, reason: 'META-INF/ signing artifacts are strictly read-only.' };
  }
  if (READ_ONLY_ORIGINAL_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return { ok: false, reason: `Binary/original artifact path "${normalized}" is strictly read-only.` };
  }
  return { ok: true, path: normalized };
}

function summarizeAction(tool: ToolCatalogEntry, args: Record<string, unknown>): string {
  const pathHint =
    typeof args.artifactPath === 'string'
      ? ` on ${args.artifactPath}`
      : typeof args.filePath === 'string'
        ? ` on ${args.filePath}`
        : typeof args.repoUrl === 'string'
          ? ` to ${args.repoUrl}`
          : typeof args.repoKey === 'string'
            ? ` on ${args.repoKey}`
            : '';
  return redactPotentialSecrets(`${tool.name}${pathHint}: ${tool.summary}`).slice(0, 280);
}

/**
 * Deterministic server-authoritative policy evaluator for all 40 REA tools.
 * No AI agent can bypass these rules or grant itself approval.
 */
export function evaluateToolPolicy(input: ToolPolicyInput): ToolPolicyDecision {
  if (!isRegisteredAgentId(input.agentId)) {
    return {
      verdict: 'DENY',
      code: 'UNKNOWN_AGENT',
      reason: `Agent "${String(input.agentId)}" is not one of the 5 registered core agents.`,
    };
  }

  const tool = getToolCatalogEntry(input.toolName);
  if (!tool) {
    return {
      verdict: 'DENY',
      code: 'UNKNOWN_TOOL',
      reason: `Tool "${input.toolName}" is not registered in the REA tool catalog.`,
    };
  }

  if (!isToolAllowedForAgent(input.agentId, input.toolName)) {
    return {
      verdict: 'DENY',
      code: 'ROLE_FORBIDDEN',
      reason: `Agent "${input.agentId}" is not authorized to invoke "${input.toolName}".`,
    };
  }

  if (input.autonomyLevel === 0) {
    return {
      verdict: 'DENY',
      code: 'AUTONOMY_TOO_LOW',
      reason: 'Autonomy level 0 (Explain only) forbids invoking workstation tools.',
    };
  }

  if (input.autonomyLevel === 1 && !tool.readOnly) {
    return {
      verdict: 'DENY',
      code: 'AUTONOMY_TOO_LOW',
      reason: `Autonomy level 1 (Read and analyze) forbids mutating tool "${tool.name}".`,
    };
  }

  if (input.autonomyLevel === 2 && LEVEL_2_BLOCKED_TOOLS.has(tool.name)) {
    return {
      verdict: 'DENY',
      code: 'AUTONOMY_TOO_LOW',
      reason: `Autonomy level 2 (Prepare proposed changes) forbids "${tool.name}". Upgrade to level 3 with explicit approval.`,
    };
  }

  if (input.taskReadOnly && !tool.readOnly) {
    return {
      verdict: 'DENY',
      code: 'TASK_READ_ONLY',
      reason: `This task is marked read-only and cannot invoke "${tool.name}".`,
    };
  }

  // Project scope enforcement (prevents accidental cross-project reads/writes)
  if (
    input.runProjectId !== null &&
    !CROSS_PROJECT_ALLOWED_TOOLS.has(tool.name) &&
    typeof input.arguments.projectId === 'string' &&
    input.arguments.projectId.trim().length > 0 &&
    input.arguments.projectId.trim() !== input.runProjectId
  ) {
    return {
      verdict: 'DENY',
      code: 'PROJECT_SCOPE_MISMATCH',
      reason: `Tool "${tool.name}" targets project "${input.arguments.projectId}" outside run scope "${input.runProjectId}".`,
    };
  }

  // Deterministic working-copy artifact path & format checks
  if (tool.name === 'write_working_copy_file' || tool.name === 'patch_working_copy_file') {
    const rawPath = input.arguments.artifactPath ?? input.arguments.path;
    if (rawPath !== undefined) {
      const pathCheck = validateWorkingCopyPath(rawPath);
      if (!pathCheck.ok) {
        return {
          verdict: 'DENY',
          code: 'INVALID_PATH',
          reason: pathCheck.reason,
        };
      }
    }

    const rawFormat = input.arguments.artifactFormat ?? input.arguments.format;
    if (rawFormat !== undefined) {
      if (
        typeof rawFormat !== 'string' ||
        !REA_EDITABLE_FORMATS.has(rawFormat as EditableArtifactFormat)
      ) {
        return {
          verdict: 'DENY',
          code: 'UNSUPPORTED_FORMAT',
          reason: `Format "${String(rawFormat)}" is not editable. Allowed: ${Array.from(REA_EDITABLE_FORMATS).join(', ')}.`,
        };
      }
    }
  }

  // Explicit single-use approval requirement (Autonomy Level 4 pre-authorizes allowlisted build stages)
  const autoCompileAllowed =
    input.autonomyLevel === 4 && LEVEL_4_AUTO_COMPILE_TOOLS.has(tool.name);
  const needsApproval =
    (!autoCompileAllowed && tool.alwaysRequiresApproval) ||
    Boolean(input.requireEditApproval && isEditToolName(tool.name));

  if (needsApproval && !input.approved) {
    return {
      verdict: 'REQUIRE_APPROVAL',
      tool,
      actionType: tool.category.toUpperCase(),
      actionSummary: summarizeAction(tool, input.arguments),
      reasons: [
        tool.alwaysRequiresApproval
          ? `"${tool.name}" always requires explicit user approval.`
          : `"${tool.name}" requires user edit approval under current run settings.`,
      ],
    };
  }

  return {
    verdict: 'ALLOW',
    tool,
    reasons: [
      `Authorized for agent "${input.agentId}" at autonomy level ${input.autonomyLevel}.`,
    ],
  };
}

export interface SpecialistToolPolicyInput extends Omit<ToolPolicyInput, 'agentId'> {
  roleId: string;
}

/**
 * Deterministic server-authoritative policy check for a specialist role profile.
 * A specialist role can ONLY narrow — never expand — its parent core agent's permissions.
 */
export function evaluateSpecialistToolPolicy(
  input: SpecialistToolPolicyInput,
): ToolPolicyDecision {
  const profile = getSpecialistRoleProfile(input.roleId);
  if (!profile) {
    return {
      verdict: 'DENY',
      code: 'UNKNOWN_AGENT',
      reason: `Specialist role "${String(input.roleId)}" is not registered.`,
    };
  }
  if (!isToolAllowedForSpecialistRole(profile.roleId, input.toolName)) {
    return {
      verdict: 'DENY',
      code: 'ROLE_FORBIDDEN',
      reason: `Specialist role "${profile.roleId}" (${profile.parentAgentId}) is not authorized to invoke "${input.toolName}".`,
    };
  }
  return evaluateToolPolicy({
    ...input,
    agentId: profile.parentAgentId,
    taskReadOnly: input.taskReadOnly || profile.readOnlyByDefault,
  });
}


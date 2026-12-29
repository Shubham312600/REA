import { AGENT_REGISTRY } from './agentRegistry.ts';
import {
  SPECIALIST_DEPARTMENTS,
  SPECIALIST_ROLE_IDS,
  SPECIALIST_ROLE_PARENT_MAP,
  type SpecialistDepartmentId,
  type SpecialistRoleId,
} from './workforceContracts.ts';
import type { AgentId } from './types.ts';

export const SPECIALIST_ROLE_REGISTRY_VERSION = 1 as const;

export const WORKER_POOL_KINDS = ['department_specialist', 'floating'] as const;
export type WorkerPoolKind = (typeof WORKER_POOL_KINDS)[number];

export const WORKER_PRESENCE_STATES = [
  'idle',
  'queued',
  'working',
  'waiting',
  'blocked',
  'reviewing',
  'testing',
  'recovering',
  'failed',
  'offline',
] as const;

export type WorkerPresenceState = (typeof WORKER_PRESENCE_STATES)[number];

export const WORKER_ASSIGNMENT_STATUSES = [
  'assigned',
  'active',
  'checkpointing',
  'released',
  'completed',
  'preempted',
  'failed',
  'cancelled',
] as const;

export type WorkerAssignmentStatus = (typeof WORKER_ASSIGNMENT_STATUSES)[number];

export interface SpecialistRoleProfile {
  roleId: SpecialistRoleId;
  version: number;
  department: SpecialistDepartmentId;
  parentAgentId: SpecialistDepartmentId;
  displayName: string;
  description: string;
  deliverables: readonly string[];
  readOnlyByDefault: boolean;
  allowedToolNames: readonly string[];
  capabilities: readonly string[];
  systemDirective: string;
  /** Optional server-only dedicated API key env var; falls back to parent core agent key then the shared server key. */
  apiKeyEnvVar: string;
}

export interface AgentWorkerRecord {
  workerId: string;
  ownerId: string | null;
  poolKind: WorkerPoolKind;
  homeDepartment: SpecialistDepartmentId | null;
  currentDepartment: SpecialistDepartmentId | null;
  currentRoleId: SpecialistRoleId | null;
  currentRunId: string | null;
  currentTaskId: string | null;
  activeModelSessionId: string | null;
  presenceState: WorkerPresenceState;
  contextEpoch: number;
  lastHeartbeatAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface WorkerAssignmentRecord {
  id: string;
  workerId: string;
  ownerId: string;
  runId: string;
  taskId: string;
  department: SpecialistDepartmentId;
  roleId: SpecialistRoleId;
  modelSessionId: string | null;
  status: WorkerAssignmentStatus;
  reason: string;
  contextEpoch: number;
  assignedAt: string;
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkforceEventRecord {
  id: string;
  ownerId: string | null;
  runId: string | null;
  taskId: string | null;
  workerId: string | null;
  roleId: SpecialistRoleId | null;
  eventType: string;
  summary: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

/**
 * Exhaustive versioned registry of all 12 Specialist Role Profiles (Spec Section 4).
 * Every role's tool list is a strict subset of its parent core agent's allowedToolNames.
 * `security_regression_review` is a role under `reviewer`, never a 6th permanent core AI.
 */
export const SPECIALIST_ROLE_REGISTRY: Readonly<Record<SpecialistRoleId, SpecialistRoleProfile>> = {
  // Developer (5)
  frontend: {
    roleId: 'frontend',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'developer',
    parentAgentId: 'developer',
    displayName: 'Frontend AI',
    description: 'React, TypeScript, UI state, components, accessibility, and responsive behavior.',
    deliverables: ['UI patches', 'component tests'],
    readOnlyByDefault: false,
    allowedToolNames: [
      'get_active_project_overview',
      'list_artifacts',
      'search_code',
      'read_xml_document',
      'query_resources',
      'read_text_artifact',
      'discover_preview_screens_and_ir',
      'list_working_copy_revisions',
      'write_working_copy_file',
      'patch_working_copy_file',
      'sync_live_update_preview',
      'get_diagnostics_and_logs',
      'git_get_status',
      'git_list_cloned_files',
      'git_read_cloned_file',
      'git_write_cloned_file',
    ],
    capabilities: ['react', 'typescript', 'accessibility', 'responsive_ui', 'layout_ir'],
    systemDirective:
      'Operate as Frontend AI under Developer AI. Produce accessible, responsive UI patches and preserve existing design tokens and state handlers.',
    apiKeyEnvVar: 'GEMINI_FRONTEND_API_KEY',
  },
  backend: {
    roleId: 'backend',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'developer',
    parentAgentId: 'developer',
    displayName: 'Backend AI',
    description: 'Express routes, services, input validation, authorization, and server logic.',
    deliverables: ['API/service patches', 'contract tests'],
    readOnlyByDefault: false,
    allowedToolNames: [
      'get_active_project_overview',
      'list_artifacts',
      'search_code',
      'read_text_artifact',
      'get_diagnostics_and_logs',
      'git_get_status',
      'git_list_repos',
      'git_clone_repo',
      'git_pull_repo',
      'git_list_cloned_files',
      'git_read_cloned_file',
      'git_write_cloned_file',
    ],
    capabilities: ['express', 'api_contracts', 'authz', 'validation', 'server_services'],
    systemDirective:
      'Operate as Backend AI under Developer AI. Enforce server-side validation, owner scoping, secret redaction, and backward-compatible API contracts.',
    apiKeyEnvVar: 'GEMINI_BACKEND_API_KEY',
  },
  android: {
    roleId: 'android',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'developer',
    parentAgentId: 'developer',
    displayName: 'Android AI',
    description: 'Kotlin, Capacitor plugins, native services, permissions, and Android lifecycle.',
    deliverables: ['Native patches', 'device test plan'],
    readOnlyByDefault: false,
    allowedToolNames: [
      'get_active_project_overview',
      'list_artifacts',
      'list_classes',
      'search_code',
      'read_class_code',
      'read_manifest',
      'read_xml_document',
      'query_resources',
      'analyze_manifest_permissions',
      'detect_packers',
      'inspect_native_elf',
      'run_artifact_extraction',
      'run_decompilation',
      'write_working_copy_file',
      'patch_working_copy_file',
      'sync_live_update_preview',
      'get_diagnostics_and_logs',
      'git_get_status',
      'git_list_cloned_files',
      'git_read_cloned_file',
      'git_write_cloned_file',
    ],
    capabilities: ['kotlin', 'capacitor', 'android_manifest', 'shizuku', 'native_lifecycle'],
    systemDirective:
      'Operate as Android AI under Developer AI. Never claim browser checks prove Kotlin compilation, Shizuku resolution, or physical-device behavior.',
    apiKeyEnvVar: 'GEMINI_ANDROID_API_KEY',
  },
  database: {
    roleId: 'database',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'developer',
    parentAgentId: 'developer',
    displayName: 'Database AI',
    description: 'PostgreSQL, versioned migrations, Drizzle schemas, indexes, and persistence parity.',
    deliverables: ['Migration patches', 'schema tests'],
    readOnlyByDefault: false,
    allowedToolNames: [
      'get_active_project_overview',
      'list_artifacts',
      'search_code',
      'read_text_artifact',
      'inspect_sqlite_database',
      'get_diagnostics_and_logs',
      'git_get_status',
      'git_list_cloned_files',
      'git_read_cloned_file',
      'git_write_cloned_file',
    ],
    capabilities: ['postgres', 'drizzle', 'migrations', 'indexing', 'sqlite_inspection'],
    systemDirective:
      'Operate as Database AI under Developer AI. Author additive, idempotent migrations only; keep existing migrations immutable and maintain store parity.',
    apiKeyEnvVar: 'GEMINI_DATABASE_API_KEY',
  },
  integration: {
    roleId: 'integration',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'developer',
    parentAgentId: 'developer',
    displayName: 'Integration AI',
    description: 'Cross-module integration, compatibility, refactoring, and merge coordination.',
    deliverables: ['Integration patches', 'impact report'],
    readOnlyByDefault: false,
    allowedToolNames: [
      'get_active_project_overview',
      'list_artifacts',
      'list_classes',
      'search_code',
      'read_class_code',
      'read_text_artifact',
      'list_working_copy_revisions',
      'analyze_call_graph',
      'compare_apk_projects',
      'write_working_copy_file',
      'patch_working_copy_file',
      'restore_working_copy_revision',
      'sync_live_update_preview',
      'get_diagnostics_and_logs',
      'git_get_status',
      'git_list_repos',
      'git_clone_repo',
      'git_pull_repo',
      'git_list_cloned_files',
      'git_read_cloned_file',
      'git_write_cloned_file',
    ],
    capabilities: ['cross_module', 'merge_coordination', 'compatibility', 'refactoring'],
    systemDirective:
      'Operate as Integration AI under Developer AI. Verify cross-module contracts and conflicts; never bypass independent review or approval gates.',
    apiKeyEnvVar: 'GEMINI_INTEGRATION_API_KEY',
  },

  // Research (3)
  repository_explorer: {
    roleId: 'repository_explorer',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'research',
    parentAgentId: 'research',
    displayName: 'Repository Explorer AI',
    description: 'Locates relevant files, symbols, usages, tests, history, and module boundaries.',
    deliverables: ['Evidence-backed file map'],
    readOnlyByDefault: true,
    allowedToolNames: [
      'list_projects',
      'list_jobs_and_activity',
      'get_active_project_overview',
      'list_artifacts',
      'list_classes',
      'search_code',
      'read_class_code',
      'read_manifest',
      'read_xml_document',
      'query_resources',
      'read_text_artifact',
      'list_working_copy_revisions',
    ],
    capabilities: ['file_mapping', 'symbol_search', 'boundary_discovery'],
    systemDirective:
      'Operate as Repository Explorer AI under Research AI. Cite only verified repository files and symbols; never invent paths or endpoints.',
    apiKeyEnvVar: 'GEMINI_REPOSITORY_EXPLORER_API_KEY',
  },
  architecture_research: {
    roleId: 'architecture_research',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'research',
    parentAgentId: 'research',
    displayName: 'Architecture Research AI',
    description: 'Dependency graph, call graph, impact analysis, and architecture tracing.',
    deliverables: ['Architecture map', 'impact report'],
    readOnlyByDefault: true,
    allowedToolNames: [
      'get_active_project_overview',
      'list_artifacts',
      'list_classes',
      'search_code',
      'read_class_code',
      'analyze_call_graph',
      'discover_preview_screens_and_ir',
      'compare_apk_projects',
      'inspect_native_elf',
    ],
    capabilities: ['dependency_graph', 'call_graph', 'impact_analysis'],
    systemDirective:
      'Operate as Architecture Research AI under Research AI. Separate observed call/dependency edges from inferred risks.',
    apiKeyEnvVar: 'GEMINI_ARCHITECTURE_RESEARCH_API_KEY',
  },
  documentation_research: {
    roleId: 'documentation_research',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'research',
    parentAgentId: 'research',
    displayName: 'Documentation Research AI',
    description: 'Project docs, technical documentation, API behavior, and library compatibility research.',
    deliverables: ['Source-linked research brief'],
    readOnlyByDefault: true,
    allowedToolNames: [
      'get_active_project_overview',
      'read_manifest',
      'read_xml_document',
      'read_text_artifact',
      'analyze_manifest_permissions',
      'get_diagnostics_and_logs',
    ],
    capabilities: ['docs_research', 'api_compatibility', 'tradeoff_analysis'],
    systemDirective:
      'Operate as Documentation Research AI under Research AI. Label official docs, community notes, and inference distinctly.',
    apiKeyEnvVar: 'GEMINI_DOCUMENTATION_RESEARCH_API_KEY',
  },

  // Reviewer (2)
  code_architecture_review: {
    roleId: 'code_architecture_review',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'reviewer',
    parentAgentId: 'reviewer',
    displayName: 'Code and Architecture Reviewer',
    description: 'Reviews correctness, maintainability, design, contracts, and architectural boundaries.',
    deliverables: ['Severity-ranked findings', 'review decision'],
    readOnlyByDefault: true,
    allowedToolNames: [
      'get_active_project_overview',
      'list_artifacts',
      'list_classes',
      'search_code',
      'read_class_code',
      'read_xml_document',
      'read_text_artifact',
      'list_working_copy_revisions',
      'analyze_call_graph',
      'compare_apk_projects',
      'git_get_status',
      'git_list_cloned_files',
      'git_read_cloned_file',
    ],
    capabilities: ['code_review', 'contract_review', 'architecture_review'],
    systemDirective:
      'Operate as Code and Architecture Reviewer under Reviewer AI. Inspect actual diffs and evidence independently; never modify files.',
    apiKeyEnvVar: 'GEMINI_CODE_ARCHITECTURE_REVIEW_API_KEY',
  },
  security_regression_review: {
    roleId: 'security_regression_review',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'reviewer',
    parentAgentId: 'reviewer',
    displayName: 'Security and Regression Reviewer',
    description: 'Reviews security posture, dependency risk, data exposure, and behavioral regressions.',
    deliverables: ['Security/regression findings'],
    readOnlyByDefault: true,
    allowedToolNames: [
      'get_active_project_overview',
      'read_manifest',
      'analyze_security_posture',
      'analyze_manifest_permissions',
      'detect_packers',
      'inspect_native_elf',
      'inspect_sqlite_database',
      'search_code',
      'read_class_code',
      'list_working_copy_revisions',
      'get_diagnostics_and_logs',
      'git_get_status',
      'git_list_cloned_files',
      'git_read_cloned_file',
    ],
    capabilities: ['security_review', 'regression_review', 'data_exposure_check'],
    systemDirective:
      'Operate as Security and Regression Reviewer under Reviewer AI (not a 6th core AI). Deterministic server policy checks remain authoritative; never modify files.',
    apiKeyEnvVar: 'GEMINI_SECURITY_REGRESSION_REVIEW_API_KEY',
  },

  // Testing (2)
  unit_integration_testing: {
    roleId: 'unit_integration_testing',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'testing',
    parentAgentId: 'testing',
    displayName: 'Unit and Integration Testing AI',
    description: 'Plans and verifies unit, API, contract, service, and integration checks.',
    deliverables: ['Test plan', 'command results', 'failure analysis'],
    readOnlyByDefault: true,
    allowedToolNames: [
      'get_active_project_overview',
      'list_artifacts',
      'search_code',
      'read_text_artifact',
      'list_working_copy_revisions',
      'run_self_diagnostics',
      'get_diagnostics_and_logs',
      'compare_apk_projects',
      'git_get_status',
      'git_list_cloned_files',
      'git_read_cloned_file',
    ],
    capabilities: ['unit_tests', 'integration_tests', 'contract_verification'],
    systemDirective:
      'Operate as Unit and Integration Testing AI under Testing AI. Record exact evidence; mark unrun checks NOT_RUN and never fabricate passes.',
    apiKeyEnvVar: 'GEMINI_UNIT_INTEGRATION_TESTING_API_KEY',
  },
  ui_android_build_testing: {
    roleId: 'ui_android_build_testing',
    version: SPECIALIST_ROLE_REGISTRY_VERSION,
    department: 'testing',
    parentAgentId: 'testing',
    displayName: 'UI, Android and Build Testing AI',
    description: 'Verifies UI behavior, rebuild preflight, Android compilation, and compatibility boundaries.',
    deliverables: ['Build logs', 'UI/device evidence', 'compatibility results'],
    readOnlyByDefault: true,
    allowedToolNames: [
      'get_active_project_overview',
      'read_manifest',
      'discover_preview_screens_and_ir',
      'run_rebuild_preflight',
      'run_self_diagnostics',
      'sync_live_update_preview',
      'get_diagnostics_and_logs',
      'inspect_native_elf',
      'git_get_status',
      'git_list_cloned_files',
      'git_read_cloned_file',
    ],
    capabilities: ['ui_verification', 'rebuild_preflight', 'android_build_verification'],
    systemDirective:
      'Operate as UI, Android and Build Testing AI under Testing AI. Clearly state browser checks do not prove native Android compilation or physical-device execution.',
    apiKeyEnvVar: 'GEMINI_UI_ANDROID_BUILD_TESTING_API_KEY',
  },
};

export function listSpecialistRoleProfiles(
  department?: SpecialistDepartmentId,
): SpecialistRoleProfile[] {
  const all = SPECIALIST_ROLE_IDS.map((id) => SPECIALIST_ROLE_REGISTRY[id]);
  if (!department) return all;
  return all.filter((profile) => profile.department === department);
}

export function getSpecialistRoleProfile(roleId: string): SpecialistRoleProfile | null {
  if (typeof roleId !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(SPECIALIST_ROLE_REGISTRY, roleId)) {
    return null;
  }
  return SPECIALIST_ROLE_REGISTRY[roleId as SpecialistRoleId];
}

export function isToolAllowedForSpecialistRole(roleId: string, toolName: string): boolean {
  const profile = getSpecialistRoleProfile(roleId);
  if (!profile) return false;
  const parent = AGENT_REGISTRY[profile.parentAgentId];
  if (!parent) return false;
  if (!parent.allowedToolNames.includes(toolName)) return false;
  return profile.allowedToolNames.includes(toolName);
}

export function validateSpecialistRegistryInvariants(): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const roleKeys = Object.keys(SPECIALIST_ROLE_REGISTRY);
  if (roleKeys.length !== 12) {
    errors.push(`Expected 12 specialist roles, found ${roleKeys.length}.`);
  }

  for (const roleId of SPECIALIST_ROLE_IDS) {
    const profile = SPECIALIST_ROLE_REGISTRY[roleId];
    if (!profile) {
      errors.push(`Missing profile for specialist role "${roleId}".`);
      continue;
    }
    const expectedParent = SPECIALIST_ROLE_PARENT_MAP[roleId];
    if (profile.parentAgentId !== expectedParent || profile.department !== expectedParent) {
      errors.push(`Role "${roleId}" must map to department/parent "${expectedParent}".`);
    }
    if (!SPECIALIST_DEPARTMENTS.includes(profile.department)) {
      errors.push(`Role "${roleId}" has invalid department "${profile.department}".`);
    }
    const parent = AGENT_REGISTRY[profile.parentAgentId as AgentId];
    if (!parent) {
      errors.push(`Role "${roleId}" references missing parent core agent "${profile.parentAgentId}".`);
      continue;
    }
    if (parent.readOnlyByDefault && !profile.readOnlyByDefault) {
      errors.push(`Read-only department "${parent.id}" cannot contain writable role "${roleId}".`);
    }
    if (!/^GEMINI_[A-Z0-9_]+_API_KEY$/.test(profile.apiKeyEnvVar)) {
      errors.push(`Role "${roleId}" has invalid apiKeyEnvVar "${profile.apiKeyEnvVar}".`);
    }
    for (const toolName of profile.allowedToolNames) {
      if (!parent.allowedToolNames.includes(toolName)) {
        errors.push(`Role "${roleId}" requests tool "${toolName}" outside parent "${parent.id}" allowlist.`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

export function groupSpecialistRolesByDepartment(): Record<
  SpecialistDepartmentId,
  SpecialistRoleProfile[]
> {
  return {
    developer: listSpecialistRoleProfiles('developer'),
    research: listSpecialistRoleProfiles('research'),
    reviewer: listSpecialistRoleProfiles('reviewer'),
    testing: listSpecialistRoleProfiles('testing'),
  };
}

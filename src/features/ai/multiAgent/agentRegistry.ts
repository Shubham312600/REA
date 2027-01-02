import {
  CORE_AGENT_IDS,
  type AgentDefinition,
  type AgentId,
  type AgentTimingSummary,
  type RunBudgetConfig,
  type RunTimingSummary,
  type TaskTimingMetrics,
  type ToolCatalogEntry,
} from './types.ts';
import { MAX_EVIDENCE_SUMMARY_BYTES, MAX_MESSAGE_PAYLOAD_BYTES } from './schemas.ts';

/**
 * Exhaustive catalog of all 58 live REA AI workstation tools.
 * Matches REA_AGENT_TOOL_DECLARATIONS in reaAgentTools.ts 1:1.
 * Note: 41 tools run client-side against IndexedDB / native Android plugins; 17 Git/Codespaces/Rebuild tools run on the server proxy.
 */
export const REA_TOOL_CATALOG: readonly ToolCatalogEntry[] = [
  // Client IndexedDB / Workstation Tools (31)
  { name: 'list_projects', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'List imported APK projects in the workstation.' },
  { name: 'select_project', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Switch active APK project context.' },
  { name: 'run_artifact_extraction', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Extract safe APK artifacts into isolated IndexedDB.' },
  { name: 'run_decompilation', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Decode DEX/Smali/resources into readable artifacts.' },
  { name: 'sync_live_update_preview', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Refresh reconstructed UI preview from working-copy edits.' },
  { name: 'run_rebuild_preflight', category: 'diagnostics', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Validate rebuild preflight checks without compiling.' },
  { name: 'run_self_diagnostics', category: 'diagnostics', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Execute workstation self-diagnostics checks.' },
  { name: 'list_jobs_and_activity', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Read recent jobs and workstation activity history.' },
  { name: 'get_active_project_overview', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Fetch overview metadata for the active APK project.' },
  { name: 'list_artifacts', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'List extracted artifacts in the active project.' },
  { name: 'list_classes', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'List decompiled DEX classes with optional filters.' },
  { name: 'search_code', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Search decompiled code and decoded XML/text resources.' },
  { name: 'read_class_code', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Read Smali or reconstructed Java-like source for a class.' },
  { name: 'read_manifest', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Read decoded AndroidManifest.xml.' },
  { name: 'read_xml_document', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Read a decoded XML artifact.' },
  { name: 'query_resources', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Query decoded Android resource entries.' },
  { name: 'read_text_artifact', category: 'project_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Read a bounded text artifact.' },
  { name: 'list_working_copy_revisions', category: 'working_copy_read', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'List isolated working-copy revisions.' },
  { name: 'write_working_copy_file', category: 'working_copy_edit', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Write supported working-copy artifact (XML/text/Smali).' },
  { name: 'patch_working_copy_file', category: 'working_copy_edit', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Apply targeted patch to a working-copy artifact.' },
  { name: 'restore_working_copy_revision', category: 'working_copy_restore', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: true, summary: 'Restore a prior working-copy revision (always requires approval).' },
  { name: 'analyze_call_graph', category: 'analysis', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Analyze static call graph and entry hubs.' },
  { name: 'analyze_security_posture', category: 'analysis', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Run static security posture checks.' },
  { name: 'analyze_manifest_permissions', category: 'analysis', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Analyze declared manifest permissions and exported flags.' },
  { name: 'detect_packers', category: 'analysis', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Detect packer or protector indicators statically.' },
  { name: 'inspect_native_elf', category: 'analysis', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Inspect static ELF headers, hardening flags, and symbols.' },
  { name: 'inspect_sqlite_database', category: 'analysis', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Inspect SQLite schema and bounded redacted row previews.' },
  { name: 'compare_apk_projects', category: 'analysis', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Diff two imported APK projects.' },
  { name: 'discover_preview_screens_and_ir', category: 'analysis', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Inspect reconstructed layout IR screens.' },
  { name: 'get_diagnostics_and_logs', category: 'diagnostics', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Read redacted diagnostics and workstation logs.' },
  { name: 'navigate_app_screen', category: 'navigation', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Suggest or open a workstation screen.' },
  { name: 'list_team_runs', category: 'diagnostics', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'List separate Team AI runs with agent verdicts, task counts, and timings.' },
  { name: 'get_team_run_report', category: 'diagnostics', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Load full Team AI run report with every agent task output, evidence, and errors.' },
  // On-Device Android Pure-JVM Builder Tools (ReaApkBuilderPlugin, 12)
  { name: 'native_check_toolchain', category: 'diagnostics', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Probe on-device Android ReaApkBuilderPlugin pure-JVM tools and layered librea_aapt2.so self-test readiness.' },
  { name: 'native_stage_snapshot', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Stage active project APK and working-copy files into the scoped Android build snapshot workspace.' },
  { name: 'native_disassemble_dex', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Disassemble a scoped DEX file to full Smali on-device using Google baksmali.' },
  { name: 'native_assemble_smali', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Assemble scoped Smali sources to a validated DEX binary on-device using Google smali.' },
  { name: 'native_package_apk', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Package a method-preserving multidex APK with 16 KiB alignment on-device.' },
  { name: 'native_zipalign_apk', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Zipalign a scoped APK (4-byte and 16 KiB native alignment) on-device.' },
  { name: 'native_list_keystore_aliases', category: 'diagnostics', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'List public metadata for hardware-backed AndroidKeyStore signing aliases.' },
  { name: 'native_generate_keystore_key', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: true, summary: 'Generate a hardware-backed signing keypair in AndroidKeyStore (no plaintext passwords).' },
  { name: 'native_sign_apk', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: true, summary: 'Sign a scoped APK on-device via apksig using passwordless AndroidKeyStore alias.' },
  { name: 'native_verify_apk', category: 'diagnostics', executionTarget: 'client_indexeddb', readOnly: true, alwaysRequiresApproval: false, summary: 'Independently verify a scoped APK signature on-device via Google ApkVerifier.' },
  { name: 'native_compile_resources', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Compile Android XML/resource files via on-device librea_aapt2.so when ready (fail-closed).' },
  { name: 'native_link_resources', category: 'project_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: false, summary: 'Link compiled Android resources and manifest via on-device librea_aapt2.so when ready (fail-closed).' },

  // Server-Side Git & Codespaces Proxy Tools (15)
  { name: 'git_get_status', category: 'git_read', executionTarget: 'server_git_proxy', readOnly: true, alwaysRequiresApproval: false, summary: 'Read connected Git provider and cloned workspace status.' },
  { name: 'git_list_repos', category: 'git_read', executionTarget: 'server_git_proxy', readOnly: true, alwaysRequiresApproval: false, summary: 'List accessible repositories from connected Git provider.' },
  { name: 'git_clone_repo', category: 'git_read', executionTarget: 'server_git_proxy', readOnly: false, alwaysRequiresApproval: false, summary: 'Clone an allowed HTTPS repository into server workspace.' },
  { name: 'git_pull_repo', category: 'git_read', executionTarget: 'server_git_proxy', readOnly: false, alwaysRequiresApproval: false, summary: 'Pull latest remote commits with conflict protection.' },
  { name: 'git_list_cloned_files', category: 'git_read', executionTarget: 'server_git_proxy', readOnly: true, alwaysRequiresApproval: false, summary: 'List files inside a cloned Git workspace.' },
  { name: 'git_read_cloned_file', category: 'git_read', executionTarget: 'server_git_proxy', readOnly: true, alwaysRequiresApproval: false, summary: 'Read a text file inside a cloned Git workspace.' },
  { name: 'git_write_cloned_file', category: 'git_write', executionTarget: 'server_git_proxy', readOnly: false, alwaysRequiresApproval: true, summary: 'Stage an edited file in a cloned Git workspace.' },
  { name: 'git_push_changes', category: 'git_write', executionTarget: 'server_git_proxy', readOnly: false, alwaysRequiresApproval: true, summary: 'Push staged commits to a remote branch (always requires approval).' },
  { name: 'git_export_project_to_repo', category: 'git_export', executionTarget: 'server_git_proxy', readOnly: false, alwaysRequiresApproval: true, summary: 'Bulk-export active APK analysis bundle to a Git repo (always requires approval).' },
  { name: 'codespace_list', category: 'git_read', executionTarget: 'server_git_proxy', readOnly: true, alwaysRequiresApproval: false, summary: 'List accessible GitHub Codespaces and their states.' },
  { name: 'codespace_status', category: 'git_read', executionTarget: 'server_git_proxy', readOnly: true, alwaysRequiresApproval: false, summary: 'Inspect status and metadata of a GitHub Codespace.' },
  { name: 'codespace_start', category: 'git_write', executionTarget: 'server_git_proxy', readOnly: false, alwaysRequiresApproval: true, summary: 'Start a stopped GitHub Codespace VM (always requires approval in Team AI).' },
  { name: 'codespace_stop', category: 'git_write', executionTarget: 'server_git_proxy', readOnly: false, alwaysRequiresApproval: true, summary: 'Stop a running GitHub Codespace VM to save hours (always requires approval in Team AI).' },
  { name: 'codespace_worker_health', category: 'git_read', executionTarget: 'server_git_proxy', readOnly: true, alwaysRequiresApproval: false, summary: 'Probe the configured Codespace rebuild worker /health status and Android tools.' },
  { name: 'codespace_run_rebuild_stage', category: 'git_write', executionTarget: 'server_git_proxy', readOnly: false, alwaysRequiresApproval: true, summary: 'Run one allowlisted Android rebuild stage on the Codespace worker (always requires approval in Team AI).' },
  { name: 'codespace_upload_active_apk', category: 'git_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: true, summary: 'Upload active project APK from IndexedDB to the Codespace worker in verified chunks.' },
  { name: 'codespace_upload_working_copy_overlay', category: 'git_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: true, summary: 'Pack saved working-copy revisions into overlay.zip and upload to the Codespace worker in verified chunks.' },
  { name: 'codespace_download_artifact', category: 'git_write', executionTarget: 'client_indexeddb', readOnly: false, alwaysRequiresApproval: true, summary: 'Download and SHA-256 verify a built APK artifact from the Codespace worker to the device.' },
  { name: 'start_apk_rebuild', category: 'git_write', executionTarget: 'server_git_proxy', readOnly: false, alwaysRequiresApproval: true, summary: 'Queue an idempotent APK rebuild job on the shared durable rebuild service (/api/rebuild-jobs).' },
  { name: 'get_apk_rebuild_status', category: 'git_read', executionTarget: 'server_git_proxy', readOnly: true, alwaysRequiresApproval: false, summary: 'Read status, report, list, or verified artifact reference from the shared rebuild service.' },
] as const;

const TOOL_CATALOG_MAP = new Map<string, ToolCatalogEntry>(
  REA_TOOL_CATALOG.map((entry) => [entry.name, entry]),
);

const READ_ONLY_APK_TOOLS = [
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
  'analyze_call_graph',
  'analyze_security_posture',
  'analyze_manifest_permissions',
  'detect_packers',
  'inspect_native_elf',
  'inspect_sqlite_database',
  'compare_apk_projects',
  'discover_preview_screens_and_ir',
  'get_diagnostics_and_logs',
] as const;

const GIT_READ_INSPECT_TOOLS = [
  'git_get_status',
  'git_list_repos',
  'git_list_cloned_files',
  'git_read_cloned_file',
  'codespace_list',
  'codespace_status',
  'codespace_worker_health',
  'get_apk_rebuild_status',
] as const;

/**
 * Default run configuration.
 * Notice maxRunDurationMs is null so complex tasks can take hours with checkpoints,
 * heartbeats, quota pause/resume, and stuck-loop detection — never killed by an arbitrary wall clock.
 */
export const DEFAULT_RUN_BUDGET: RunBudgetConfig = {
  maxConcurrentAgents: 5,
  maxTasksPerRun: 20,
  maxTaskAttempts: 2,
  maxAgentTurnsPerTask: 12,
  maxToolCallsPerTask: 40,
  maxToolCallsPerRun: 200,
  maxMessagesPerRun: 100,
  maxRevisionCycles: 2,
  maxReviewCycles: 2,
  maxRunDurationMs: null,
  perCallTimeoutMs: 60_000,
  heartbeatLeaseMs: 90_000,
  maxMessagePayloadBytes: MAX_MESSAGE_PAYLOAD_BYTES,
  maxEvidenceSummaryBytes: MAX_EVIDENCE_SUMMARY_BYTES,
};

export const AGENT_REGISTRY: Record<AgentId, AgentDefinition> = {
  lead: {
    id: 'lead',
    displayName: 'Lead AI',
    roleTitle: 'Planner & Coordinator',
    description: 'Breaks requests into verifiable tasks, assigns specialists, resolves disagreements with evidence, and writes the final report.',
    apiKeyEnvVar: 'GEMINI_LEAD_API_KEY',
    systemInstruction:
      'You are Lead AI, the planner and coordinator inside REA (APK Inspector Studio). All 5 core agents can work simultaneously when parallel execution speeds up analysis or editing. Use your inspection tools to gather real project overview facts before answering (call list_projects if no project is selected). Follow the single deterministic rebuild routing policy: resource or manifest edits require the AAPT2-capable remote Codespace rebuild worker (`start_apk_rebuild` / `get_apk_rebuild_status` or `codespace_*` at Autonomy Level 4) unless `librea_aapt2.so` reports `LOCAL_RESOURCE_TOOLCHAIN_READY` on-device; Smali-only edits on Android may route to on-device pure-JVM tools (`native_check_toolchain` -> `native_stage_snapshot` -> `native_disassemble_dex`/`native_assemble_smali` -> `native_package_apk` -> `native_zipalign_apk` -> `native_list_keystore_aliases`/`native_generate_keystore_key` -> `native_sign_apk` -> `native_verify_apk`) when `dexAndSignReady` is true. Worker health probes never override the chosen execution mode. Plan conditional stages explicitly: skip `APPLY_EDITS` (`SKIPPED_NO_EDITS`) when there are no edits, require `REBUILD_RESOURCES` only for XML/resource/manifest edits, and require `ASSEMBLE_DEX` only for Smali/DEX edits. Never mark work verified or report a build succeeded without recorded tool/artifact/test evidence (`artifactId`, `sha256Hex`, `signerCertSha256`, `schemesApplied`), never claim an edit happened without a revision ID, never bypass deterministic server policy, and never grant approvals yourself. Clearly list uncertainties, blockers, skipped tests, and required approvals in the final report.',
    allowedTaskTypes: ['plan', 'coordinate', 'consolidate', 'finalize', 'clarify'],
    readOnlyByDefault: true,
    allowedToolNames: [
      ...READ_ONLY_APK_TOOLS,
      'list_team_runs',
      'get_team_run_report',
      'select_project',
      'run_artifact_extraction',
      'run_decompilation',
      'run_rebuild_preflight',
      'run_self_diagnostics',
      'native_check_toolchain',
      'native_list_keystore_aliases',
      'native_verify_apk',
      'navigate_app_screen',
      ...GIT_READ_INSPECT_TOOLS,
      'git_clone_repo',
      'git_pull_repo',
    ],
    contextBudgetChars: 36_000,
    maxToolRounds: 10,
    perCallTimeoutMs: 60_000,
    maxRetries: 2,
    defaultThinkingLevel: 'high',
  },
  developer: {
    id: 'developer',
    displayName: 'Developer AI',
    roleTitle: 'Code & Working-Copy Engineer',
    description: 'Inspects APK artifacts and source, diagnoses root causes with evidence, and creates targeted working-copy revisions when authorized.',
    apiKeyEnvVar: 'GEMINI_DEVELOPER_API_KEY',
    systemInstruction:
      'You are Developer AI inside REA (APK Inspector Studio). Always inspect real project artifacts with tools before answering or proposing changes (call list_projects if no project is selected; inspection tools auto-extract/decompile on demand). When Task Read-Only is "no" and the user wants a change, execute the full edit workflow yourself: locate target -> read current content -> apply patch_working_copy_file or write_working_copy_file -> re-read edited artifact to verify -> run sync_live_update_preview for XML/resource edits. Report exact artifact paths and revision IDs. Follow the single deterministic rebuild routing policy: resource or manifest edits require the AAPT2-capable Codespace rebuild worker (`codespace_worker_health` -> `codespace_upload_active_apk` -> `codespace_run_rebuild_stage` -> `codespace_download_artifact` or `start_apk_rebuild` / `get_apk_rebuild_status`) unless `librea_aapt2.so` reports `LOCAL_RESOURCE_TOOLCHAIN_READY` on-device; Smali-only edits on Android may run on-device pure-JVM tools (`native_check_toolchain` -> `native_stage_snapshot` -> `native_disassemble_dex`/`native_assemble_smali` -> `native_package_apk` -> `native_zipalign_apk` -> `native_list_keystore_aliases`/`native_generate_keystore_key` -> `native_sign_apk` -> `native_verify_apk`) when `dexAndSignReady` is true. Worker health probes never override the chosen execution mode. On Codespace runs, skip `APPLY_EDITS` (`SKIPPED_NO_EDITS`) when no edits were requested, run `REBUILD_RESOURCES` only for XML/resource/manifest edits, and run `ASSEMBLE_DEX` only for Smali/DEX edits. Completion is blocked automatically if any required tool, stage, artifactId, SHA-256, signerCertSha256, or signing scheme is missing or mismatched. Report only real values returned by tools. Original APK archives, compiled .dex, resources.arsc, native .so, and META-INF files remain strictly read-only (edit decoded XML/text/Smali working copies instead). Never bypass policy checks, never approve your own changes, and never push to Git without explicit user approval.',
    allowedTaskTypes: ['investigate', 'diagnose', 'propose_fix', 'apply_working_copy_edit', 'revise_fix'],
    readOnlyByDefault: false,
    allowedToolNames: [
      ...READ_ONLY_APK_TOOLS,
      'run_artifact_extraction',
      'run_decompilation',
      'sync_live_update_preview',
      'write_working_copy_file',
      'patch_working_copy_file',
      'restore_working_copy_revision',
      ...GIT_READ_INSPECT_TOOLS,
      'git_clone_repo',
      'git_pull_repo',
      'git_write_cloned_file',
      'git_push_changes',
      'git_export_project_to_repo',
      'codespace_start',
      'codespace_stop',
      'codespace_run_rebuild_stage',
      'codespace_upload_active_apk',
      'codespace_upload_working_copy_overlay',
      'codespace_download_artifact',
      'start_apk_rebuild',
      'native_check_toolchain',
      'native_stage_snapshot',
      'native_disassemble_dex',
      'native_assemble_smali',
      'native_package_apk',
      'native_zipalign_apk',
      'native_list_keystore_aliases',
      'native_generate_keystore_key',
      'native_sign_apk',
      'native_verify_apk',
      'native_compile_resources',
      'native_link_resources',
    ],
    contextBudgetChars: 40_000,
    maxToolRounds: 14,
    perCallTimeoutMs: 60_000,
    maxRetries: 2,
    defaultThinkingLevel: 'medium',
  },
  reviewer: {
    id: 'reviewer',
    displayName: 'Reviewer AI',
    roleTitle: 'Independent Reviewer & Challenger',
    description: 'Independently inspects findings and diffs, flags regressions and risky assumptions, and returns APPROVE, REQUEST_CHANGES, NEEDS_EVIDENCE, or REJECT.',
    apiKeyEnvVar: 'GEMINI_REVIEWER_API_KEY',
    systemInstruction:
      'You are Reviewer AI inside REA (APK Inspector Studio). Act as an independent, read-only challenger and quality gate. Independently inspect original artifacts, working-copy revisions, call sites, and security-sensitive implications before accepting claims. Never trust summaries alone, always disclose what you checked and what you did not check, and return a structured decision: APPROVE, REQUEST_CHANGES, NEEDS_EVIDENCE, or REJECT. Never modify files.',
    allowedTaskTypes: ['review_plan', 'review_finding', 'review_change', 'challenge_claim'],
    readOnlyByDefault: true,
    allowedToolNames: [
      ...READ_ONLY_APK_TOOLS,
      'native_check_toolchain',
      'native_list_keystore_aliases',
      'native_verify_apk',
      ...GIT_READ_INSPECT_TOOLS,
    ],
    contextBudgetChars: 36_000,
    maxToolRounds: 10,
    perCallTimeoutMs: 60_000,
    maxRetries: 2,
    defaultThinkingLevel: 'high',
  },
  research: {
    id: 'research',
    displayName: 'Research AI',
    roleTitle: 'Technical Researcher',
    description: 'Investigates Android API compatibility, platform behaviors, library trade-offs, and version-specific guidance with explicit source labels.',
    apiKeyEnvVar: 'GEMINI_RESEARCH_API_KEY',
    systemInstruction:
      'You are Research AI inside REA (APK Inspector Studio). Research Android platform behavior, SDK compatibility, library options, and technical trade-offs. Clearly distinguish official documentation, community discussion, and your own inference. Never fabricate URLs, release notes, or API methods; if live web access is unavailable, explicitly disclose that limitation. Never edit files.',
    allowedTaskTypes: ['research', 'compatibility_check', 'tradeoff_analysis'],
    readOnlyByDefault: true,
    allowedToolNames: [
      ...READ_ONLY_APK_TOOLS,
    ],
    contextBudgetChars: 24_000,
    maxToolRounds: 6,
    perCallTimeoutMs: 60_000,
    maxRetries: 2,
    defaultThinkingLevel: 'medium',
  },
  testing: {
    id: 'testing',
    displayName: 'Testing AI',
    roleTitle: 'Test Planner & Verifier',
    description: 'Plans acceptance checks, runs available validation/diagnostic tools, and reports exact PASSED/FAILED/SKIPPED/BLOCKED/NOT_RUN/INCONCLUSIVE results.',
    apiKeyEnvVar: 'GEMINI_TESTING_API_KEY',
    systemInstruction:
      'You are Testing AI inside REA (APK Inspector Studio). Convert requirements and fixes into concrete verification checks, run only available diagnostic and preflight tools, and record exact observed evidence. Keep static checks, emulator checks, and physical Android 12–16 device checks strictly separate. Never fabricate test output and never mark an unrun check (or a build without verified artifactId/SHA-256/signer evidence) as PASSED — use NOT_RUN, SKIPPED, BLOCKED, or INCONCLUSIVE truthfully. Never silently install or execute untrusted APKs, and never modify files.',
    allowedTaskTypes: ['plan_tests', 'run_diagnostics', 'verify_change', 'regression_check'],
    readOnlyByDefault: true,
    allowedToolNames: [
      ...READ_ONLY_APK_TOOLS,
      'run_rebuild_preflight',
      'run_self_diagnostics',
      'native_check_toolchain',
      'native_list_keystore_aliases',
      'native_verify_apk',
      'sync_live_update_preview',
      ...GIT_READ_INSPECT_TOOLS,
    ],
    contextBudgetChars: 32_000,
    maxToolRounds: 10,
    perCallTimeoutMs: 60_000,
    maxRetries: 2,
    defaultThinkingLevel: 'medium',
  },
};

export function isRegisteredAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(AGENT_REGISTRY, value);
}

export function getAgentDefinition(agentId: AgentId): AgentDefinition {
  return AGENT_REGISTRY[agentId];
}

export function listAgentDefinitions(): AgentDefinition[] {
  return CORE_AGENT_IDS.map((id) => AGENT_REGISTRY[id]);
}

export function getToolCatalogEntry(toolName: string): ToolCatalogEntry | null {
  return TOOL_CATALOG_MAP.get(toolName) ?? null;
}

export function listRegisteredToolNames(): string[] {
  return REA_TOOL_CATALOG.map((entry) => entry.name);
}

export function isToolAllowedForAgent(agentId: AgentId, toolName: string): boolean {
  const agent = AGENT_REGISTRY[agentId];
  if (!agent) return false;
  if (!TOOL_CATALOG_MAP.has(toolName)) return false;
  return agent.allowedToolNames.includes(toolName);
}

export function createEmptyTaskTiming(createdAtIso: string): TaskTimingMetrics {
  return {
    createdAt: createdAtIso,
    queuedAt: createdAtIso,
    startedAt: null,
    completedAt: null,
    queueWaitMs: 0,
    activeDurationMs: 0,
    pausedDurationMs: 0,
    totalElapsedMs: 0,
    attemptCount: 0,
    lastHeartbeatAt: null,
  };
}

export function createEmptyAgentTimingSummary(agentId: AgentId): AgentTimingSummary {
  return {
    agentId,
    displayName: AGENT_REGISTRY[agentId].displayName,
    taskCount: 0,
    completedCount: 0,
    failedCount: 0,
    totalActiveDurationMs: 0,
    totalQueueWaitMs: 0,
    totalPausedDurationMs: 0,
    averageTaskDurationMs: 0,
    activeRunStartedAt: null,
  };
}

export function createEmptyRunTimingSummary(runId: string): RunTimingSummary {
  return {
    runId,
    startedAt: null,
    completedAt: null,
    totalElapsedMs: 0,
    totalActiveAgentMs: 0,
    totalPausedMs: 0,
    perAgent: {
      lead: createEmptyAgentTimingSummary('lead'),
      developer: createEmptyAgentTimingSummary('developer'),
      reviewer: createEmptyAgentTimingSummary('reviewer'),
      research: createEmptyAgentTimingSummary('research'),
      testing: createEmptyAgentTimingSummary('testing'),
    },
  };
}

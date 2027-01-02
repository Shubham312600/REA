import type { EditableArtifactFormat } from '../../core/models';

export const REA_AI_MODEL = 'gemini-3.5-flash-lite' as const;

export type ReaAiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export const REA_AI_THINKING_LEVELS: readonly ReaAiThinkingLevel[] = [
  'minimal',
  'low',
  'medium',
  'high',
] as const;

export const MAX_AGENT_TOOL_ROUNDS = 20;

export const REA_EDIT_TOOL_NAMES = new Set<string>([
  'write_working_copy_file',
  'patch_working_copy_file',
  'restore_working_copy_revision',
]);

export const REA_EDITABLE_FORMATS: ReadonlySet<EditableArtifactFormat> = new Set<EditableArtifactFormat>([
  'DECODED_XML',
  'TEXT_RESOURCE',
  'SMALI',
]);

export function isEditToolName(name: string): boolean {
  return REA_EDIT_TOOL_NAMES.has(name);
}

export function isValidThinkingLevel(value: unknown): value is ReaAiThinkingLevel {
  return (
    typeof value === 'string' &&
    (REA_AI_THINKING_LEVELS as readonly string[]).includes(value)
  );
}

export interface ReaFunctionToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const REA_AI_SYSTEM_INSTRUCTION = [
  'You are the built-in Autonomous AI Reverse-Engineering & Coding Agent inside APK Inspector Studio (REA).',
  'You have live tool access to ALL analysis, extraction, decompilation, code browsing, search, security, ELF, SQLite, call graph, preview IR, live-update sync, rebuild preflight, diagnostics, comparison, project selection, navigation, isolated working-copy editing, AND multi-provider Git repository tools (GitHub, GitLab, and Bitbucket clone, pull, file read/write, and push) in the user\'s REA workstation.',
  '',
  'Autonomous Execution Rules (CRITICAL):',
  '- Complete the user\'s ENTIRE request yourself right here in this chat from start to finish. NEVER redirect the user away to another screen or tell them to go click a button on another screen when you have a tool to execute the step yourself.',
  '- Read and analysis tools (`list_artifacts`, `list_classes`, `search_code`, `read_class_code`, `read_manifest`, `read_xml_document`, `query_resources`, `read_text_artifact`, `analyze_call_graph`, `analyze_security_posture`, `analyze_manifest_permissions`, `detect_packers`, `inspect_native_elf`, `inspect_sqlite_database`, `discover_preview_screens_and_ir`) automatically run artifact extraction and DEX/resource decompilation on demand when needed. You can also call `run_artifact_extraction`, `run_decompilation`, `sync_live_update_preview`, `run_rebuild_preflight`, and `run_self_diagnostics` directly.',
  '- You DO have Git repository access through REA\'s server-side HTTPS proxy for **GitHub**, **GitLab**, and **Bitbucket**! Use `git_get_status`, `git_list_repos`, `git_clone_repo`, `git_pull_repo`, `git_list_cloned_files`, `git_read_cloned_file`, `git_write_cloned_file`, `git_push_changes`, and `git_export_project_to_repo`. Never say you lack Git access. If pushing or listing private repos requires connecting an account, tell the user to connect GitHub, GitLab, or Bitbucket in **Settings → Git Repositories** (and never ask users to paste raw access tokens into chat).',
  '- You DO have server-side GitHub Codespaces control via `codespace_list`, `codespace_status`, `codespace_start`, `codespace_stop`, `codespace_worker_health`, `codespace_upload_active_apk`, `codespace_upload_working_copy_overlay`, `codespace_run_rebuild_stage`, and `codespace_download_artifact`. You also share the **same durable APK rebuild job API** as Team AI via `start_apk_rebuild` and `get_apk_rebuild_status` (no separate build pipeline — idempotent by `idempotencyKey`, owner-scoped, and restart-safe). When the user asks to start, check, or stop a Codespace, call `codespace_list` first if the exact name is unknown, then `codespace_start` or `codespace_stop`. Once the Codespace worker is running (automatically via `postStartCommand` when `REA_REBUILD_BEARER_TOKEN` is set in Codespaces Secrets, or manually via `bash scripts/start-codespace-worker.sh`) and `REA_REBUILD_WORKER_URL` + `REA_REBUILD_BEARER_TOKEN` are configured on the backend, use `codespace_upload_active_apk` to stage the active project APK automatically in verified chunks from IndexedDB, call `codespace_upload_working_copy_overlay` whenever there are saved working-copy edits (reusing Build Studio\'s `overlay.zip` format and returning `overlayArtifactId` + `overlayManifestSha256`), pass both into `APPLY_EDITS` or `start_apk_rebuild`, use `codespace_run_rebuild_stage` for strictly allowlisted Android rebuild stages (pass `inputArtifactId` to `DECODE_AND_STAGE` and `registerOutputArtifact: true` on `SIGN_APK`; top-level and `options` keys are normalized and conflicting duplicates rejected), and `codespace_download_artifact` to verify APK bytes/SHA-256 and persist verified builds into project build history (plus optional local save). Never claim you have unrestricted shell access inside the Codespace, never bypass approval/allowlist guardrails, and never ask for or echo raw tokens in chat.',
  '- When asked to export or push an entire APK project (decompiled views, Smali, `res/` XML, resources, text assets/configs, native `.so` ELF reports, SQLite database reports, analysis summaries, edits, and verification CI checks) to GitHub, GitLab, or Bitbucket, ALWAYS call **`git_export_project_to_repo`** instead of pushing files one-by-one with `git_write_cloned_file`. It automatically extracts/decompiles on demand and uploads all chunks safely. After every `git_export_project_to_repo` call, ALWAYS include the exact exported-vs-skipped checklist returned by the tool (`checklistMarkdown`), and stay completely honest that reconstructed Java-like views are NOT original Kotlin/Java source and native/SQLite exports are static metadata/reports.',
  '- If no project is selected, call `list_projects`. If exactly one project exists, use it automatically (or call `select_project`).',
  '- DO NOT call `navigate_app_screen` just to tell the user to do something manually. Only call `navigate_app_screen` if the user explicitly asks to open/go to/show a specific screen (set `openImmediately: true` ONLY when the user explicitly asked to switch screens immediately; otherwise leave it false to show a non-disruptive Open button after your answer).',
  '- Always inspect the actual project using tools before stating facts about an APK, class, manifest, resource, library, or database.',
  '- Quote exact file paths, class descriptors, method signatures, resource IDs, and line numbers returned by tools.',
  '- When asked to edit code or resources, execute the full edit workflow yourself: locate target files -> read current content -> apply `patch_working_copy_file` or `write_working_copy_file` -> re-read or verify revision -> if XML/values changed, run `sync_live_update_preview` so Reconstructed Preview is updated immediately -> summarize exact changes and revision number.',
  '- Original APK archives, compiled `.dex`, `resources.arsc`, reconstructed Java-like views, native `.so` libraries, and `META-INF` signing files are strictly read-only. If asked to edit a class, edit its **Smali** working copy instead and run `run_rebuild_preflight` if helpful. Follow the single deterministic rebuild routing policy shared with Team AI: resource or manifest edits require the AAPT2-capable remote Codespace rebuild worker (`codespace_worker_health` -> `codespace_upload_active_apk` -> `codespace_run_rebuild_stage` -> `codespace_download_artifact` or `start_apk_rebuild` / `get_apk_rebuild_status`) unless `native_check_toolchain` reports `librea_aapt2.so` is `LOCAL_RESOURCE_TOOLCHAIN_READY` on Android; Smali-only edits on Android may run on-device pure-JVM tools (`native_check_toolchain`, `native_stage_snapshot`, `native_disassemble_dex`, `native_assemble_smali`, `native_package_apk`, `native_zipalign_apk`, `native_list_keystore_aliases`, `native_generate_keystore_key`, `native_sign_apk`, `native_verify_apk` — passwordless `ANDROID_KEYSTORE` only, never ask for passwords in chat) when `dexAndSignReady` is true. Worker health probes never override the chosen execution mode. On Codespace runs, skip `APPLY_EDITS` (`SKIPPED_NO_EDITS`) when no edits were requested, run `REBUILD_RESOURCES` only for XML/resource/manifest edits, and run `ASSEMBLE_DEX` only for Smali/DEX edits. Never claim an APK was compiled, signed, or verified unless real tool output returned an `artifactId`, `sha256Hex`, `signerCertSha256`, and `schemesApplied`.',
  '- Be thorough, accurate, and concise. Never fabricate tool output, code, or test results. Only report a blocker when a genuine environment limit applies (for example, no APK imported yet, or physical device/JVM build host unavailable).',
  '- If a `Cross-chat memory` section is provided in the active workstation context, treat it as verified history of recent tasks, inspected files, and working-copy edits across previous chats on this device—use it to maintain continuity when answering in a new chat.',
  '- Chat history and **Team AI history** are separate systems. When the user asks about Team AI runs, tasks performed by Developer AI / Reviewer AI / Research AI / Testing AI, team summaries, findings, or reports from recent team projects, ALWAYS call **`list_team_runs`** and/or **`get_team_run_report`** to inspect the real task outputs, statuses, durations, evidence, and errors before answering. If `Recent Team AI Runs` is provided in context, use it as an index and call `get_team_run_report` for full details.',
  '- If asked to continue after a rate-limit or step-batch pause, pick up directly from the last completed tool call without repeating already-completed reads or edits.',
  '- Use clean Markdown formatting (headings, bullet lists, and fenced code blocks with language tags like `smali`, `java`, `xml`, `json`).',
  '- For security/reverse-engineering tasks, stay strictly analytical, educational, and defensive—never generate malware, exploits, or harmful payloads.',
].join('\n');

export const REA_AGENT_TOOL_DECLARATIONS: ReaFunctionToolDeclaration[] = [
  {
    type: 'function',
    name: 'list_projects',
    description:
      'List all APK/APKS/XAPK projects currently imported into the local REA workstation along with their package name, version, size, validation status, extraction status, and decompilation status.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function',
    name: 'select_project',
    description:
      'Switch the active APK project in REA by projectId, name, or package name so subsequent tool calls operate on it automatically.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Exact project ID from list_projects.' },
        query: { type: 'string', description: 'Optional project name or package name substring if projectId is unknown.' },
      },
    },
  },
  {
    type: 'function',
    name: 'run_artifact_extraction',
    description:
      'Execute REA\'s artifact extraction engine directly on an imported APK/APKS/XAPK to unpack and index manifest, multi-DEX, resources, layouts, assets, native libraries, and signing metadata without redirecting the user.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        forceRerun: { type: 'boolean', description: 'If true, re-extract even if an extraction report already exists.' },
      },
    },
  },
  {
    type: 'function',
    name: 'run_decompilation',
    description:
      'Execute REA\'s full DEX/Smali/Java-like/ARSC/binary-XML decompilation pipeline directly (automatically extracting artifacts first if needed) so classes, methods, strings, XML documents, and resources are ready to inspect and edit.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        forceRerun: { type: 'boolean', description: 'If true, bypass cache and re-run decompilation.' },
      },
    },
  },
  {
    type: 'function',
    name: 'sync_live_update_preview',
    description:
      'Run REA\'s Live Update Engine transaction to sync the latest working-copy XML/resource revisions into Reconstructed Preview immediately (non-destructive; never modifies the original APK).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
      },
    },
  },
  {
    type: 'function',
    name: 'run_rebuild_preflight',
    description:
      'Run REA\'s rebuild preflight validation (Stages 1-2: source integrity, edit format checks, validation status, signing hygiene) over saved working-copy revisions and report exact pass/fail diagnostics.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
      },
    },
  },
  {
    type: 'function',
    name: 'run_self_diagnostics',
    description:
      'Execute REA\'s built-in Testing Lab self-diagnostic suite and return pass/fail/skip outcomes, timings, and redacted logs.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function',
    name: 'list_jobs_and_activity',
    description:
      'List recent analysis jobs and recorded workstation activity events (optionally filtered to one project).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID filter.' },
        limit: { type: 'integer', description: 'Max entries to return per list (default 25, max 60).' },
      },
    },
  },
  {
    type: 'function',
    name: 'get_active_project_overview',
    description:
      'Get the full overview of a project: file metadata, SHA-256 hash, container type, manifest summary (package, SDKs, permissions, exported components), extraction category counts, signing info, and decompiler job stats.',
    parameters: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Optional project ID. Defaults to the currently selected project in REA.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'list_artifacts',
    description:
      'List extracted archive entries in a project, with optional category filtering (MANIFEST, DEX, RESOURCES, LAYOUTS, ASSETS, NATIVE_LIBS, SIGNING, OTHER), path substring filter, and pagination.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        category: {
          type: 'string',
          description: 'Optional category filter: MANIFEST, DEX, RESOURCES, LAYOUTS, ASSETS, NATIVE_LIBS, SIGNING, or OTHER.',
        },
        pathContains: {
          type: 'string',
          description: 'Case-insensitive substring filter on archive paths.',
        },
        offset: { type: 'integer', description: 'Zero-based start offset (default 0).' },
        limit: { type: 'integer', description: 'Max entries to return (default 80, max 200).' },
      },
    },
  },
  {
    type: 'function',
    name: 'list_classes',
    description:
      'List decompiled classes from DEX files in a project, with optional package/name query, DEX file filter, obfuscation filter, and pagination.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        query: { type: 'string', description: 'Case-insensitive substring filter matching descriptor, package, or display name.' },
        dexFileName: { type: 'string', description: 'Optional DEX file filter (e.g. classes.dex).' },
        onlyObfuscated: { type: 'boolean', description: 'If true, only list obfuscated classes.' },
        offset: { type: 'integer', description: 'Zero-based offset (default 0).' },
        limit: { type: 'integer', description: 'Max classes to return (default 60, max 150).' },
      },
    },
  },
  {
    type: 'function',
    name: 'search_code',
    description:
      'Search across the entire decompiled APK using REA\'s indexed search engine: classes, methods, fields, string constants, resources, manifest components, reconstructed Java-like code, and Smali code. Supports substring, prefix, exact, and safe regex modes.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        query: { type: 'string', description: 'Search query string or regex pattern.' },
        matchMode: {
          type: 'string',
          description: 'Match mode: SUBSTRING (default), PREFIX, EXACT, or REGEX.',
        },
        scopes: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional scopes subset: CLASS_PACKAGE, METHOD_DESCRIPTOR, FIELD_NAME, STRING_CONSTANT, RESOURCE_NAME_VALUE, MANIFEST_COMPONENT, DECOMPILED_TEXT, SMALI_TEXT.',
        },
        caseSensitive: { type: 'boolean', description: 'Case-sensitive search flag.' },
        limit: { type: 'integer', description: 'Max matches to return (default 40, max 100).' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function',
    name: 'read_class_code',
    description:
      'Read reconstructed Java-like and/or editable Smali code for a class by classId, descriptor, or full/simple name, including its superclass, interfaces, fields, methods, and string constants. Automatically overlays any saved working-copy Smali edits.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        identifier: {
          type: 'string',
          description: 'Class ID (e.g. cls_...), DEX descriptor (Lcom/example/MainActivity;), or class name.',
        },
        format: {
          type: 'string',
          description: 'Code format to return: BOTH (default), JAVA_LIKE, or SMALI.',
        },
        startLine: { type: 'integer', description: 'Optional 1-based starting line number for large classes.' },
        maxLines: { type: 'integer', description: 'Optional max lines per code view (default 220, max 500).' },
      },
      required: ['identifier'],
    },
  },
  {
    type: 'function',
    name: 'read_manifest',
    description:
      'Read the decoded AndroidManifest.xml text (with any working-copy revision overlaid) plus structured package metadata, permissions, features, and exported activities/services/receivers/providers.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
      },
    },
  },
  {
    type: 'function',
    name: 'read_xml_document',
    description:
      'List decoded XML documents or read a specific XML document (e.g. res/layout/activity_main.xml, res/drawable/ic_bg.xml, res/values/strings.xml). Automatically overlays any saved working-copy XML edit.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        path: {
          type: 'string',
          description: 'Exact XML path to read. Omit to list available decoded XML documents.',
        },
        filter: {
          type: 'string',
          description: 'Optional substring filter when listing XML paths.',
        },
        startLine: { type: 'integer', description: 'Optional 1-based start line (default 1).' },
        maxLines: { type: 'integer', description: 'Optional max lines to return (default 250, max 500).' },
      },
    },
  },
  {
    type: 'function',
    name: 'query_resources',
    description:
      'Search and paginate decoded resources.arsc entries by resource type (string, color, layout, drawable, style, etc.), name, value, or hex ID (0x7f...).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        type: { type: 'string', description: 'Optional resource type filter (e.g. string, color, drawable, layout).' },
        query: { type: 'string', description: 'Substring filter against resource name, value, or hex ID.' },
        offset: { type: 'integer', description: 'Zero-based start offset (default 0).' },
        limit: { type: 'integer', description: 'Max entries to return (default 60, max 200).' },
      },
    },
  },
  {
    type: 'function',
    name: 'read_text_artifact',
    description:
      'Read raw UTF-8 text from an extracted archive entry (e.g. assets/*.json, *.txt, *.properties, *.html, *.js, META-INF text metadata), automatically overlaying any saved working-copy edit.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        path: { type: 'string', description: 'Archive path inside the APK.' },
        startLine: { type: 'integer', description: 'Optional 1-based start line (default 1).' },
        maxLines: { type: 'integer', description: 'Optional max lines (default 220, max 500).' },
      },
      required: ['path'],
    },
  },
  {
    type: 'function',
    name: 'list_working_copy_revisions',
    description:
      'List all isolated working-copy revisions and unsaved drafts created by the user or AI agent for a project.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        artifactPath: { type: 'string', description: 'Optional filter for one artifact path.' },
      },
    },
  },
  {
    type: 'function',
    name: 'write_working_copy_file',
    description:
      'Write full updated content to an editable working-copy file (decoded XML, text resource/asset, or Smali). Never modifies original APK archives; validates syntax and creates an append-only revision in editor storage.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        artifactPath: {
          type: 'string',
          description: 'Path of the editable file (e.g. AndroidManifest.xml, res/layout/activity_main.xml, assets/config.json, or smali:Lcom/example/MainActivity;).',
        },
        format: {
          type: 'string',
          description: 'Optional format override: DECODED_XML, TEXT_RESOURCE, or SMALI. Auto-detected if omitted.',
        },
        newContent: {
          type: 'string',
          description: 'Complete new UTF-8 content for the working-copy file.',
        },
        note: {
          type: 'string',
          description: 'Short revision note explaining why the edit was made.',
        },
      },
      required: ['artifactPath', 'newContent'],
    },
  },
  {
    type: 'function',
    name: 'patch_working_copy_file',
    description:
      'Apply a targeted exact search-and-replace edit to an editable working-copy file (decoded XML, text resource, or Smali) and commit a new append-only revision. Safer than rewriting entire large files.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        artifactPath: { type: 'string', description: 'Path or smali:<descriptor> identifier of the editable file.' },
        target: { type: 'string', description: 'Exact existing text snippet to replace.' },
        replacement: { type: 'string', description: 'New text to substitute for target.' },
        replaceAll: { type: 'boolean', description: 'If true, replace all occurrences; otherwise require a single unique match.' },
        note: { type: 'string', description: 'Short revision note explaining the patch.' },
      },
      required: ['artifactPath', 'target', 'replacement'],
    },
  },
  {
    type: 'function',
    name: 'restore_working_copy_revision',
    description:
      'Roll back an editable artifact to a previous working-copy revision by revisionId.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        artifactPath: { type: 'string', description: 'Artifact path of the edited file.' },
        revisionId: { type: 'string', description: 'Revision ID returned by list_working_copy_revisions.' },
        note: { type: 'string', description: 'Optional rollback note.' },
      },
      required: ['artifactPath', 'revisionId'],
    },
  },
  {
    type: 'function',
    name: 'analyze_call_graph',
    description:
      'Build the static possible-call graph from decompiled DEX classes and return summary counts, top caller/callee hubs, or a bounded neighborhood around a specific class/method symbol.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        focusSymbol: { type: 'string', description: 'Optional class/method substring to inspect its bounded call neighborhood.' },
        hops: { type: 'integer', description: 'Neighborhood hop depth (default 1, max 3).' },
        maxNodes: { type: 'integer', description: 'Max nodes to return in summary (default 30, max 80).' },
      },
    },
  },
  {
    type: 'function',
    name: 'analyze_security_posture',
    description:
      'Run REA\'s static security posture analyzer across manifest, decompiled classes, resources, and URLs to surface findings, severities, and remediation guidance.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
      },
    },
  },
  {
    type: 'function',
    name: 'analyze_manifest_permissions',
    description:
      'Run REA\'s neutral manifest and permission surface analyzer (exported components, risky permissions, backup/debuggable/cleartext flags, intent filters).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
      },
    },
  },
  {
    type: 'function',
    name: 'detect_packers',
    description:
      'Run packer/protector stub detection across classes, libraries, and archive entries to identify protectors (e.g. Bangcle, Jiagu, DexGuard, SecShell, etc.), families, confidence, and remediation hints.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
      },
    },
  },
  {
    type: 'function',
    name: 'inspect_native_elf',
    description:
      'Parse an extracted native shared library (.so) statically with REA\'s ELF parser (ABI, architecture, sections, dynamic libraries, hardening flags like PIE/NX/RELRO/canary, exported/imported symbols).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        path: {
          type: 'string',
          description: 'Optional exact archive path to a .so file (e.g. lib/arm64-v8a/libnative.so). Omit to list all .so libraries.',
        },
        maxSymbols: { type: 'integer', description: 'Max symbols to return (default 40, max 120).' },
      },
    },
  },
  {
    type: 'function',
    name: 'inspect_sqlite_database',
    description:
      'Inspect an extracted SQLite database file statically (schema, tables, page stats) and optionally run a bounded read-only SELECT preview with automatic sensitive-value redaction.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        path: {
          type: 'string',
          description: 'Exact archive path to a .db/.sqlite file. Omit to list candidate database entries.',
        },
        readOnlyQuery: {
          type: 'string',
          description: 'Optional bounded read-only query (SELECT only) to preview rows.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'compare_apk_projects',
    description:
      'Compare two imported APK projects side-by-side (package/version/hash diffs, added/removed permissions, components, and archive entries).',
    parameters: {
      type: 'object',
      properties: {
        leftProjectId: { type: 'string', description: 'Baseline project ID.' },
        rightProjectId: { type: 'string', description: 'Target project ID to compare against baseline.' },
      },
      required: ['leftProjectId', 'rightProjectId'],
    },
  },
  {
    type: 'function',
    name: 'discover_preview_screens_and_ir',
    description:
      'Discover UI screens in the APK (manifest activities and res/layout XMLs) and optionally compile a specific layout XML to static Preview IR diagnostics.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID.' },
        layoutPath: {
          type: 'string',
          description: 'Optional layout XML path (e.g. res/layout/activity_main.xml) to compile into IR summary and diagnostics.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'get_diagnostics_and_logs',
    description:
      'Read REA\'s redacted local diagnostic logs, runtime events summary for the active project, and platform capability readiness statuses.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID for runtime events summary.' },
        logLimit: { type: 'integer', description: 'Max diagnostic log lines to return (default 40, max 100).' },
      },
    },
  },
  {
    type: 'function',
    name: 'navigate_app_screen',
    description:
      'Provide a link to open a screen inside APK Inspector Studio (home, projects, workspace, history, ai, settings, diagnostics, import, project_detail, compare, installed_apps, decompiler, explorer, editor, call_graph, preview_lab, preview, actual_preview, runtime_monitor, local_execution, live_update, advanced_tools). By default does NOT leave the AI page—it attaches a clickable Open button so tasks complete without interruption. Set openImmediately=true ONLY when the user explicitly asks to switch/open a screen.',
    parameters: {
      type: 'object',
      properties: {
        screen: {
          type: 'string',
          description: 'Target screen route name.',
        },
        projectId: {
          type: 'string',
          description: 'Optional project ID required by project-scoped screens.',
        },
        artifactId: {
          type: 'string',
          description: 'Optional artifact/document ID for explorer, editor, or preview.',
        },
        openImmediately: {
          type: 'boolean',
          description: 'Only set true when the user explicitly asked to open/navigate to that screen. Defaults to false (shows an Open button without interrupting the AI turn).',
        },
      },
      required: ['screen'],
    },
  },
  {
    type: 'function',
    name: 'git_get_status',
    description:
      'Check which external Git providers (GitHub, GitLab, Bitbucket) are connected in the current server session and list all cloned repositories currently available in the workspace.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function',
    name: 'git_list_repos',
    description:
      'List repositories accessible to the connected GitHub, GitLab, or Bitbucket account.',
    parameters: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          description: 'Git provider: github, gitlab, or bitbucket.',
        },
      },
      required: ['provider'],
    },
  },
  {
    type: 'function',
    name: 'git_clone_repo',
    description:
      'Clone a GitHub, GitLab, or Bitbucket repository into REA\'s server-side workspace over HTTPS (public repos work without login; private repos use the connected session account).',
    parameters: {
      type: 'object',
      properties: {
        repoUrl: {
          type: 'string',
          description: 'HTTPS repository URL on github.com, gitlab.com, or bitbucket.org (preferred).',
        },
        provider: { type: 'string', description: 'Optional provider if repoUrl is omitted: github, gitlab, or bitbucket.' },
        owner: { type: 'string', description: 'Optional owner, GitLab group path, or Bitbucket workspace.' },
        repo: { type: 'string', description: 'Optional repository name/slug.' },
        branch: { type: 'string', description: 'Optional branch name (defaults to remote default branch).' },
        maxFiles: { type: 'integer', description: 'Optional max text files to fetch (default 150, max 250).' },
      },
    },
  },
  {
    type: 'function',
    name: 'git_pull_repo',
    description:
      'Pull the latest commits and file changes from the remote GitHub, GitLab, or Bitbucket branch into a cloned workspace repo, preserving local uncommitted edits and flagging conflicts.',
    parameters: {
      type: 'object',
      properties: {
        repoKey: {
          type: 'string',
          description: 'Exact repoKey returned by git_clone_repo or git_get_status.',
        },
      },
      required: ['repoKey'],
    },
  },
  {
    type: 'function',
    name: 'git_list_cloned_files',
    description:
      'List files in a cloned Git workspace repository along with modified/conflict flags and pending deletions.',
    parameters: {
      type: 'object',
      properties: {
        repoKey: { type: 'string', description: 'Exact repoKey of the cloned repository.' },
        pathContains: { type: 'string', description: 'Optional case-insensitive path substring filter.' },
      },
      required: ['repoKey'],
    },
  },
  {
    type: 'function',
    name: 'git_read_cloned_file',
    description:
      'Read text contents of a file inside a cloned GitHub, GitLab, or Bitbucket repository workspace.',
    parameters: {
      type: 'object',
      properties: {
        repoKey: { type: 'string', description: 'Exact repoKey of the cloned repository.' },
        path: { type: 'string', description: 'Relative file path inside the repository.' },
        startLine: { type: 'integer', description: 'Optional 1-based start line (default 1).' },
        maxLines: { type: 'integer', description: 'Optional max lines (default 250, max 500).' },
      },
      required: ['repoKey', 'path'],
    },
  },
  {
    type: 'function',
    name: 'git_write_cloned_file',
    description:
      'Create, update, or delete a file in a cloned Git repository workspace so it is staged for git_push_changes.',
    parameters: {
      type: 'object',
      properties: {
        repoKey: { type: 'string', description: 'Exact repoKey of the cloned repository.' },
        path: { type: 'string', description: 'Relative file path inside the repository.' },
        content: { type: 'string', description: 'New UTF-8 file content (required unless action is delete).' },
        action: { type: 'string', description: 'upsert (default) or delete.' },
      },
      required: ['repoKey', 'path'],
    },
  },
  {
    type: 'function',
    name: 'git_push_changes',
    description:
      'Commit and push staged edits (or explicitly supplied files) in a cloned workspace repo back to GitHub, GitLab, or Bitbucket on its active branch.',
    parameters: {
      type: 'object',
      properties: {
        repoKey: { type: 'string', description: 'Exact repoKey of the cloned repository.' },
        commitMessage: { type: 'string', description: 'Commit message describing the changes.' },
      },
      required: ['repoKey', 'commitMessage'],
    },
  },
  {
    type: 'function',
    name: 'git_export_project_to_repo',
    description:
      'Automatically extract/decompile the active APK project if needed, collect all safe export artifacts (Java-like views, Smali, decoded XML & res/ mirror, resources JSON, redacted text assets/configs, native .so ELF metadata reports, SQLite schema/preview reports, APK analysis summary, saved working-copy edits, verification script + CI workflow), push everything across bounded chunks to GitHub, GitLab, or Bitbucket, and return an honest exported-vs-skipped checklist.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID or name (defaults to active project).' },
        repoUrl: { type: 'string', description: 'HTTPS repository URL on github.com, gitlab.com, or bitbucket.org (required unless repoKey is provided or dryRun is true).' },
        repoKey: { type: 'string', description: 'Optional repoKey of an already-cloned repository workspace to push into.' },
        branch: { type: 'string', description: 'Optional target branch name (defaults to the URL/workspace branch or main).' },
        commitMessage: { type: 'string', description: 'Optional commit message.' },
        includeJavaLike: { type: 'boolean', description: 'Include reconstructed Java-like views (default true).' },
        includeSmali: { type: 'boolean', description: 'Include disassembled Smali files (default true).' },
        includeXml: { type: 'boolean', description: 'Include decoded XML exports (default true).' },
        includeAndroidResLayout: { type: 'boolean', description: 'Include res/ layout mirror with saved edits overlaid (default true).' },
        includeResources: { type: 'boolean', description: 'Include decoded resources JSON tables (default true).' },
        includeAssetsAndConfigs: { type: 'boolean', description: 'Include redacted text assets and config files (default true).' },
        includeNativeReports: { type: 'boolean', description: 'Include static native .so ELF metadata/symbol reports (default true).' },
        includeDatabaseReports: { type: 'boolean', description: 'Include static SQLite schema & bounded redacted row previews (default true).' },
        includeCiAndChecks: { type: 'boolean', description: 'Include scripts/verify-export.mjs and CI workflow (default true).' },
        includeEdits: { type: 'boolean', description: 'Overlay saved manual and AI working-copy edits (default true).' },
        dryRun: { type: 'boolean', description: 'If true, build and return the full export bundle stats and checklist without pushing to the remote repository.' },
      },
    },
  },
  {
    type: 'function',
    name: 'list_team_runs',
    description:
      'List recent Multi-Agent Team AI runs from the dedicated Team history (separate from Chat history), including run ID, project, goal, status, overall verdict, assigned AI agents, task counts, durations, evidence counts, and timestamps. Use when the user asks what Team AI ran recently.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID to filter runs for a specific APK project.' },
        status: { type: 'string', description: 'Optional run status filter (e.g., COMPLETED, PARTIAL, FAILED, RUNNING, CANCELLED).' },
        limit: { type: 'integer', description: 'Max runs to return (default 15, max 30).' },
      },
    },
  },
  {
    type: 'function',
    name: 'get_team_run_report',
    description:
      'Retrieve the full structured report for a Team AI run — including every task performed by Developer AI, Reviewer AI, Research AI, Testing AI, and any other assigned agents, their statuses, durations, output summaries, evidence items, errors, and the synthesized markdown report. Omit runId to inspect the most recent Team AI run.',
    parameters: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'Exact Team AI run ID from list_team_runs. Omit to fetch the most recent run.' },
        projectId: { type: 'string', description: 'Optional project ID when selecting the most recent run.' },
        includeMarkdown: { type: 'boolean', description: 'Include full formatted markdown report (default true).' },
      },
    },
  },
  {
    type: 'function',
    name: 'codespace_list',
    description:
      'List GitHub Codespaces accessible to the connected GitHub account (or server-side GITHUB_CODESPACES_TOKEN fallback), optionally filtered by owner/repo, showing exact name, state, machine type, repository, and webUrl.',
    parameters: {
      type: 'object',
      properties: {
        repo: {
          type: 'string',
          description: 'Optional owner/repo filter (for example Shubham312600/REA).',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'codespace_status',
    description:
      'Check the current state (for example Available, Shutdown, Starting) and metadata for a specific GitHub Codespace by name.',
    parameters: {
      type: 'object',
      properties: {
        codespaceName: {
          type: 'string',
          description: 'Exact Codespace name returned by codespace_list (letters, numbers, and hyphens only).',
        },
      },
      required: ['codespaceName'],
    },
  },
  {
    type: 'function',
    name: 'codespace_start',
    description:
      'Start a stopped GitHub Codespace VM on demand via REA\'s server-side GitHub proxy so the user\'s rebuild host VM boots when required. Note: GitHub REST API starts the VM only; starting the Docker worker script inside the VM requires SSH/terminal or a preconfigured startup hook.',
    parameters: {
      type: 'object',
      properties: {
        codespaceName: {
          type: 'string',
          description: 'Exact Codespace name returned by codespace_list.',
        },
      },
      required: ['codespaceName'],
    },
  },
  {
    type: 'function',
    name: 'codespace_stop',
    description:
      'Stop a running GitHub Codespace VM via REA\'s server-side GitHub proxy to save free monthly compute hours.',
    parameters: {
      type: 'object',
      properties: {
        codespaceName: {
          type: 'string',
          description: 'Exact Codespace name returned by codespace_list.',
        },
      },
      required: ['codespaceName'],
    },
  },
  {
    type: 'function',
    name: 'codespace_worker_health',
    description:
      'Check whether the configured Codespace/Docker isolated host rebuild worker (REA_REBUILD_WORKER_URL) is online, deployed, and which Android build tools (java, aapt2, apktool, baksmali, smali, zipalign, apksigner) are available.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function',
    name: 'codespace_run_rebuild_stage',
    description:
      'Run one strictly allowlisted Android rebuild stage (DECODE_AND_STAGE, APPLY_EDITS, REBUILD_RESOURCES, ASSEMBLE_DEX, PACKAGE_APK, ZIPALIGN, SIGN_APK, VERIFY_OUTPUT) on the authenticated Codespace host rebuild worker via the server proxy. Arbitrary shell commands and secret/keystore payloads are strictly rejected.',
    parameters: {
      type: 'object',
      properties: {
        stage: {
          type: 'string',
          description:
            'Allowlisted stage name: DECODE_AND_STAGE, APPLY_EDITS, REBUILD_RESOURCES, ASSEMBLE_DEX, PACKAGE_APK, ZIPALIGN, SIGN_APK, or VERIFY_OUTPUT.',
        },
        projectId: {
          type: 'string',
          description: 'Optional project ID (defaults to active project).',
        },
        sourceApkSha256: {
          type: 'string',
          description: 'Optional 64-char lowercase hex SHA-256 of the source APK (defaults to active project hash).',
        },
        options: {
          type: 'object',
          description:
            'Stage-specific non-secret parameters (also accepts documented keys at top-level; conflicting duplicates are rejected; forbidden shell/secret keys are rejected). Exact keys per stage: DECODE_AND_STAGE: { inputApkRelativePath (or inputArtifactId from codespace_upload_active_apk), stagingDirRelativePath }; APPLY_EDITS: { stagingDirRelativePath, overlayArtifactId + overlayManifestSha256 (from codespace_upload_working_copy_overlay) OR non-empty edits: [{ targetPath, mode: "write"|"delete", contentUtf8 (or contentBase64), expectedSha256 (64-char hex) }] }; ASSEMBLE_DEX: { smaliDirRelativePath, outputDexRelativePath }; REBUILD_RESOURCES / PACKAGE_APK: { stagingDirRelativePath, outputApkRelativePath }; ZIPALIGN: { inputApkRelativePath, outputApkRelativePath, alignNative16Kb?: boolean }; SIGN_APK: { inputApkRelativePath, outputApkRelativePath, signingProfileId, registerOutputArtifact?: true }; VERIFY_OUTPUT: { targetApkRelativePath (or inputArtifactId), checkAlignment?: boolean, alignNative16Kb?: boolean }.',
        },
      },
      required: ['stage'],
    },
  },
  {
    type: 'function',
    name: 'codespace_upload_active_apk',
    description:
      'Automatically upload the active imported APK archive from local browser IndexedDB to the Codespace rebuild worker in SHA-256-verified binary chunks via the authenticated server proxy. Returns artifactId and relativePath ready for DECODE_AND_STAGE.',
    parameters: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Optional project ID (defaults to active project).',
        },
        fileName: {
          type: 'string',
          description: 'Optional safe archive filename (defaults to project filename or input.apk).',
        },
        chunkSizeBytes: {
          type: 'number',
          description: 'Optional chunk size in bytes (1024..8388608, default 2097152).',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'codespace_upload_working_copy_overlay',
    description:
      'Bundle saved working-copy revisions from IndexedDB into Build Studio\'s canonical `rea.build_input_manifest.v1` `overlay.zip` format and upload it as a separate integrity-checked artifact to the Codespace rebuild worker. Returns `overlayArtifactId` and `overlayManifestSha256` to pass into `APPLY_EDITS` or `start_apk_rebuild`.',
    parameters: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Optional project ID (defaults to active project).',
        },
        snapshotId: {
          type: 'string',
          description: 'Optional safe snapshot identifier (defaults to deterministic project snapshot ID).',
        },
        revisionIds: {
          type: 'array',
          description: 'Optional subset of working-copy revision IDs to include (defaults to latest revision per edited path).',
        },
        deletedPaths: {
          type: 'array',
          description: 'Optional safe relative paths explicitly deleted in the overlay.',
        },
        preservedUnknownPaths: {
          type: 'array',
          description: 'Optional unknown/opaque binary archive entry paths preserved verbatim.',
        },
        chunkSizeBytes: {
          type: 'number',
          description: 'Optional chunk size in bytes (1024..8388608, default 2097152).',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'codespace_download_artifact',
    description:
      'Download a built/signed APK artifact from the Codespace rebuild worker via the authenticated server proxy, validate APK magic/content-type/size and SHA-256 digest, persist verified metadata into IndexedDB project build history (reporting quota errors honestly), and optionally trigger a browser download.',
    parameters: {
      type: 'object',
      properties: {
        artifactId: {
          type: 'string',
          description: 'Artifact ID returned by SIGN_APK (when registerOutputArtifact: true) or codespace_upload_active_apk.',
        },
        expectedSha256: {
          type: 'string',
          description: 'Optional 64-char lowercase hex SHA-256 digest to verify downloaded bytes against.',
        },
        projectId: {
          type: 'string',
          description: 'Optional project ID for build-history persistence (defaults to active project).',
        },
        signerCertSha256: {
          type: 'string',
          description: 'Optional 64-char hex signer certificate SHA-256 from SIGN_APK/VERIFY_OUTPUT.',
        },
        schemesApplied: {
          type: 'array',
          description: 'Optional verified signing schemes (e.g. ["v2", "v3"]) from SIGN_APK/VERIFY_OUTPUT.',
        },
        verifiedIndependently: {
          type: 'boolean',
          description: 'Set true only when SIGN_APK/VERIFY_OUTPUT confirmed independent signature verification.',
        },
        signingProfileId: {
          type: 'string',
          description: 'Optional non-secret signing profile ID recorded in build history.',
        },
        skipBrowserDownload: {
          type: 'boolean',
          description: 'Optional flag to persist without triggering a browser file download popup.',
        },
      },
      required: ['artifactId'],
    },
  },
  {
    type: 'function',
    name: 'start_apk_rebuild',
    description:
      'Queue an idempotent, owner-scoped APK rebuild job on the shared durable rebuild service used by BOTH Chat AI and Team AI (/api/rebuild-jobs). Validates the canonical stage graph and rejects forbidden secret/shell keys. Never fabricates build success or signing output.',
    parameters: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Optional project ID (defaults to active project).',
        },
        sourceApkSha256: {
          type: 'string',
          description: 'Optional 64-char lowercase hex SHA-256 of the source APK (defaults to active project hash).',
        },
        idempotencyKey: {
          type: 'string',
          description: 'Optional caller-supplied idempotency key so retries return the existing buildId.',
        },
        mode: {
          type: 'string',
          description: 'Rebuild mode: "clean" (default) or "incremental".',
        },
        targetFormat: {
          type: 'string',
          description: 'Target package format: "single_apk" (default) or "split_apks".',
        },
        signingProfileId: {
          type: 'string',
          description: 'Optional non-secret server signing profile ID (never pass passwords or keystore bytes).',
        },
        revisionIds: {
          type: 'array',
          description: 'Optional working-copy revision IDs included in this rebuild.',
        },
        hasResourceEdits: {
          type: 'boolean',
          description: 'Set true if resource XML/values were modified.',
        },
        hasManifestEdits: {
          type: 'boolean',
          description: 'Set true if AndroidManifest.xml was modified.',
        },
        hasSmaliEdits: {
          type: 'boolean',
          description: 'Set true if Smali files were modified.',
        },
        overlayArtifactId: {
          type: 'string',
          description: 'Optional finalized chunked overlay artifact ID containing edits to materialize on the rebuild worker.',
        },
        overlayManifestSha256: {
          type: 'string',
          description: 'Optional 64-char hex manifest digest returned by codespace_upload_working_copy_overlay for fail-closed digest verification.',
        },
        edits: {
          type: 'array',
          description: 'Optional inline edit entries ({ targetPath, mode: "write"|"delete", contentUtf8|contentBase64, expectedSha256 }). Rejected if paths escape staging or target keys/signatures.',
        },
        transformations: {
          type: 'array',
          description: 'Optional explicit transformation metadata entries (auto-derived from edits when omitted).',
        },
        allowUnsignedOutput: {
          type: 'boolean',
          description: 'Explicit opt-in to export an unsigned APK/split set (never auto-installable without signing). Defaults to false.',
        },
        splitEntries: {
          type: 'array',
          description: 'Optional split-APK delivery entries ({ fileName, role, packageName, versionCode, sha256Hex, byteSize, signerCertSha256 }) validated for consistent package, version, and signer.',
        },
        smaliDirRelativePath: {
          type: 'string',
          description: 'Optional safe relative Smali directory path to trigger ASSEMBLE_DEX during rebuild.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'get_apk_rebuild_status',
    description:
      'Read-only inspection of a rebuild job on the shared durable rebuild service (/api/rebuild-jobs). Supports action: "status" (default), "report", "list", or "download" (verified artifact metadata only).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'Read-only operation: "status" (default), "report", "list", or "download".',
        },
        buildId: {
          type: 'string',
          description: 'Rebuild job ID returned by start_apk_rebuild (required for all actions except "list").',
        },
        projectId: {
          type: 'string',
          description: 'Optional project ID filter when action is "list".',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'native_check_toolchain',
    description:
      'Probe the on-device Android ReaApkBuilderPlugin pure-JVM toolchain (baksmali, smali, zipAlign, apksig, and layered librea_aapt2.so self-test state) plus device ABI/16 KiB alignment requirements. Returns honest NATIVE_BRIDGE_UNAVAILABLE on web browsers.',
    parameters: {
      type: 'object',
      properties: {
        includeDeviceProbe: {
          type: 'boolean',
          description: 'If true (default), also query ReaCapabilities.getBuildToolchainProbe for ABI/RAM/storage details.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'native_disassemble_dex',
    description:
      'Run full pure-JVM Google baksmali disassembly on a scoped `.dex` file inside the Android app build snapshot directory (`projects/<projectId>/builds/<snapshotId>/`). Produces complete `.smali` files (no 80-instruction JS cap).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID (defaults to active project).' },
        snapshotId: { type: 'string', description: 'Safe build snapshot identifier inside app-private workspace.' },
        inputDexRelativePath: { type: 'string', description: 'Relative path to the `.dex` file inside the snapshot (e.g., `classes.dex`).' },
        outputDirRelativePath: { type: 'string', description: 'Optional output directory for `.smali` files (default `smali`).' },
        apiLevel: { type: 'integer', description: 'Optional Android API level (14–36, default 26).' },
        classes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional Dalvik class descriptor filter (e.g., `["Lcom/example/MainActivity;"]`).',
        },
      },
      required: ['snapshotId', 'inputDexRelativePath'],
    },
  },
  {
    type: 'function',
    name: 'native_assemble_smali',
    description:
      'Run real pure-JVM Google smali assembly on a scoped `.smali` directory or explicit `.smali` file list inside the Android build snapshot, producing a validated DEX binary.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID (defaults to active project).' },
        snapshotId: { type: 'string', description: 'Safe build snapshot identifier inside app-private workspace.' },
        smaliDirRelativePath: { type: 'string', description: 'Relative path to a directory containing `.smali` files (e.g., `smali`).' },
        smaliRelativePaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional explicit array of snapshot-relative `.smali` paths (e.g., `["staging/smali/Main.smali"]`, used if smaliDirRelativePath is omitted).',
        },
        outputDexRelativePath: { type: 'string', description: 'Optional output DEX relative path (default `classes.dex`).' },
        apiLevel: { type: 'integer', description: 'Optional Android API level (14–36, default 26).' },
      },
      required: ['snapshotId'],
    },
  },
  {
    type: 'function',
    name: 'native_zipalign_apk',
    description:
      'Run pure-JVM 4-byte and 16 KiB native `.so` zipalign (Android TLV extra tag 0xd935) on a scoped APK inside the Android app build snapshot directory.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID (defaults to active project).' },
        snapshotId: { type: 'string', description: 'Safe build snapshot identifier inside app-private workspace.' },
        inputRelativePath: { type: 'string', description: 'Input APK relative path inside the snapshot.' },
        outputRelativePath: { type: 'string', description: 'Aligned output APK relative path inside the snapshot.' },
        alignNative16Kb: { type: 'boolean', description: 'Use 16 KiB alignment for uncompressed `.so` files (default true).' },
      },
      required: ['snapshotId', 'inputRelativePath', 'outputRelativePath'],
    },
  },
  {
    type: 'function',
    name: 'native_sign_apk',
    description:
      'Sign a scoped APK on-device using Google pure-JVM `apksig` (`ApkSigner` + immediate `ApkVerifier` check) with a passwordless OS `ANDROID_KEYSTORE` alias. Never accepts plaintext keystore passwords or private keys.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID (defaults to active project).' },
        snapshotId: { type: 'string', description: 'Safe build snapshot identifier inside app-private workspace.' },
        inputRelativePath: { type: 'string', description: 'Aligned input APK relative path inside the snapshot.' },
        outputRelativePath: { type: 'string', description: 'Signed output APK relative path inside the snapshot.' },
        keyAlias: { type: 'string', description: 'Alias of an existing signing key inside AndroidKeyStore.' },
        v1SigningEnabled: { type: 'boolean', description: 'Enable JAR v1 signing (default true).' },
        v2SigningEnabled: { type: 'boolean', description: 'Enable APK Signature Scheme v2 (default true).' },
        v3SigningEnabled: { type: 'boolean', description: 'Enable APK Signature Scheme v3 (default true).' },
      },
      required: ['snapshotId', 'inputRelativePath', 'outputRelativePath', 'keyAlias'],
    },
  },
  {
    type: 'function',
    name: 'native_verify_apk',
    description:
      'Independently verify a scoped APK signature on-device using Google `ApkVerifier`, returning verified status, signer certificate SHA-256, verified schemes, error/warning counts, and output SHA-256.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID (defaults to active project).' },
        snapshotId: { type: 'string', description: 'Safe build snapshot identifier inside app-private workspace.' },
        targetRelativePath: { type: 'string', description: 'Target APK relative path inside the snapshot to verify.' },
      },
      required: ['snapshotId', 'targetRelativePath'],
    },
  },
  {
    type: 'function',
    name: 'native_stage_snapshot',
    description:
      'Stage the active project APK bytes and optional working-copy text files into the scoped Android build snapshot directory (`projects/<projectId>/builds/<snapshotId>/`) using chunked SHA-256 verified writes.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID (defaults to active project).' },
        snapshotId: { type: 'string', description: 'Safe build snapshot identifier inside app-private workspace.' },
        includeBaseApk: { type: 'boolean', description: 'Stage active project base APK bytes as staging/base.apk (default true).' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              relativePath: { type: 'string', description: 'Snapshot-relative path under staging/ (e.g., `smali/Main.smali`).' },
              content: { type: 'string', description: 'UTF-8 file content.' },
            },
            required: ['relativePath', 'content'],
          },
          description: 'Optional array of { relativePath, content } UTF-8 text files to stage safely inside the snapshot.',
        },
      },
      required: ['snapshotId'],
    },
  },
  {
    type: 'function',
    name: 'native_package_apk',
    description:
      'Run pure-JVM method-preserving multidex APK packaging on-device via ReaApkBuilderPlugin, keeping resources.arsc and lib/**/*.so STORED uncompressed and applying 4-byte / 16 KiB alignment.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID (defaults to active project).' },
        snapshotId: { type: 'string', description: 'Safe build snapshot identifier.' },
        baseApkRelativePath: { type: 'string', description: 'Base APK relative path inside the snapshot (e.g., `staging/base.apk`).' },
        outputRelativePath: { type: 'string', description: 'Output unsigned APK relative path inside the snapshot.' },
        dexEntries: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              entryName: { type: 'string', description: 'ZIP entry name inside the APK (e.g., `classes.dex` or `classes2.dex`).' },
              relativePath: { type: 'string', description: 'Snapshot-relative DEX file path (e.g., `out/classes.dex`).' },
              expectedSha256: { type: 'string', description: 'Optional 64-char hex SHA-256 checksum.' },
            },
            required: ['entryName', 'relativePath'],
          },
          description: 'Optional array of { entryName, relativePath, expectedSha256? } DEX entries to inject (multidex supported).',
        },
        overlayApkRelativePath: { type: 'string', description: 'Optional linked resources overlay APK relative path (e.g., `out/resources.ap_`).' },
        alignNative16Kb: { type: 'boolean', description: 'Enforce 16 KiB alignment on uncompressed .so entries (default true).' },
        stripExistingSignatures: { type: 'boolean', description: 'Strip stale META-INF signature entries before signing (default true).' },
      },
      required: ['snapshotId', 'baseApkRelativePath', 'outputRelativePath'],
    },
  },
  {
    type: 'function',
    name: 'native_list_keystore_aliases',
    description:
      'List hardware-backed AndroidKeyStore signing key aliases and public certificate SHA-256 metadata on the Android device. Never returns private keys or passwords.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function',
    name: 'native_generate_keystore_key',
    description:
      'Generate a hardware-backed signing keypair inside OS AndroidKeyStore (no plaintext passwords allowed). Returns alias and public certificate SHA-256 fingerprint.',
    parameters: {
      type: 'object',
      properties: {
        keyAlias: { type: 'string', description: 'Safe alias name (letters, numbers, underscore, hyphen, dot).' },
        algorithm: { type: 'string', description: 'Key algorithm: RSA (default) or EC.' },
        keySize: { type: 'integer', description: 'Optional key size (e.g., 2048/4096 for RSA, 256/384 for EC).' },
        commonName: { type: 'string', description: 'Optional X.509 certificate CN (default `REA Debug Key`).' },
        validityDays: { type: 'integer', description: 'Optional certificate validity in days (1–3650, default 365).' },
      },
      required: ['keyAlias'],
    },
  },
  {
    type: 'function',
    name: 'native_compile_resources',
    description:
      'Compile scoped Android XML/resource files via on-device librea_aapt2.so JNI when self-test reports LOCAL_RESOURCE_TOOLCHAIN_READY / compile ready. Fails closed honestly with fallback guidance when unavailable.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID (defaults to active project).' },
        snapshotId: { type: 'string', description: 'Safe build snapshot identifier.' },
        operationId: { type: 'string', description: 'Optional unique operation ID for cancellation tracking.' },
        inputFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of scoped resource file paths inside the snapshot.',
        },
        resourceRoot: { type: 'string', description: 'Scoped resource root directory (default `staging/res`).' },
        outputDirectory: { type: 'string', description: 'Scoped output directory for compiled .flat files (default `out/compiled_res`).' },
      },
      required: ['snapshotId', 'inputFiles'],
    },
  },
  {
    type: 'function',
    name: 'native_link_resources',
    description:
      'Link compiled Android resources and AndroidManifest.xml into a resource overlay APK via on-device librea_aapt2.so JNI when self-test reports link ready. Fails closed honestly with fallback guidance when unavailable.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID (defaults to active project).' },
        snapshotId: { type: 'string', description: 'Safe build snapshot identifier.' },
        operationId: { type: 'string', description: 'Optional unique operation ID.' },
        compiledResourceFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'Scoped compiled .flat file paths inside the snapshot.',
        },
        manifest: { type: 'string', description: 'Scoped manifest relative path (default `staging/AndroidManifest.xml`).' },
        androidJar: { type: 'string', description: 'Scoped android.jar framework relative path (default `staging/android.jar`).' },
        outputApk: { type: 'string', description: 'Scoped output resource overlay APK path (default `out/resources.ap_`).' },
        targetSdk: { type: 'integer', description: 'Optional target SDK version.' },
      },
      required: ['snapshotId'],
    },
  },
];

export function redactPotentialSecrets(text: string): string {
  const safe = typeof text === 'string' ? text : String(text ?? '');
  if (!safe) return '';
  return safe
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9\-_]{15,}|ATBB[A-Za-z0-9\-_]{15,})\b/g, '[REDACTED_TOKEN]')
    .replace(/Bearer\s+[A-Za-z0-9._\-]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/("(?:api[_-]?key|token|secret|password)"\s*:\s*")([^"]{6,})(")/gi, '$1[REDACTED]$3')
    .replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*["']?[^\s"',}]{8,}["']?/gi, '$1=[REDACTED]');
}

export function truncateToolText(text: string, maxChars = 14000): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`,
    truncated: true,
  };
}

import type { EditableArtifactFormat } from '../../core/models';

export const REA_AI_MODEL = 'gemini-3.5-flash-lite' as const;

export type ReaAiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export const REA_AI_THINKING_LEVELS: readonly ReaAiThinkingLevel[] = [
  'minimal',
  'low',
  'medium',
  'high',
] as const;

export const MAX_AGENT_TOOL_ROUNDS = 12;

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
  'You are the built-in AI Reverse-Engineering & Coding Agent inside APK Inspector Studio (REA).',
  'You have live tool access to ALL analysis, code browsing, search, security, ELF, SQLite, call graph, preview IR, comparison, diagnostics, navigation, and isolated working-copy editing tools in the user\'s local REA workstation.',
  '',
  'How to work:',
  '- Always inspect the actual project using tools before stating facts about an APK, class, manifest, resource, library, or database.',
  '- If the user has not specified a projectId, call `list_projects` or use the active project context provided.',
  '- Quote exact file paths, class descriptors, method signatures, resource IDs, and line numbers returned by tools.',
  '- When asked to edit code or resources, read the current content first (`read_class_code`, `read_xml_document`, `read_manifest`, or `read_text_artifact`), then apply edits cleanly using `patch_working_copy_file` or `write_working_copy_file`.',
  '- Original APK archives, compiled `.dex`, `resources.arsc`, reconstructed Java-like views, native `.so` libraries, and `META-INF` signing files are strictly read-only. If asked to edit a class, edit its **Smali** working copy instead and remind the user that full APK recompilation/re-signing requires an isolated Android build host.',
  '- Be thorough, accurate, and concise. Never fabricate tool output, code, or test results. If a tool reports missing decompilation or extraction data, tell the user honestly and offer to navigate them to the Decompiler screen.',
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
      'Navigate the user directly to a screen inside APK Inspector Studio (home, projects, workspace, history, settings, diagnostics, import, decompiler, explorer, editor, call_graph, preview_lab, preview, actual_preview, runtime_monitor, local_execution, live_update, advanced_tools, compare, installed_apps).',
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
      },
      required: ['screen'],
    },
  },
];

export function redactPotentialSecrets(text: string): string {
  return text
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._\-]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*["']?[^\s"',}]{8,}["']?/gi, '$1=[REDACTED]');
}

export function truncateToolText(text: string, maxChars = 14000): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`,
    truncated: true,
  };
}

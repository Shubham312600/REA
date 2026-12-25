import type { CapabilityItem, PermissionAuditRecord } from './models';
import { SECURITY_POLICY } from './security';

export function inspectCapabilities(): CapabilityItem[] {
  const hasCrypto = typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined';
  const hasIdb = typeof indexedDB !== 'undefined';

  return [
    {
      id: 'cap_saf',
      title: 'Browser File Picker (Read-Only Intake)',
      summary:
        'System file picker available for read-only APK intake and log export without broad storage permissions.',
      category: 'STORAGE_AND_PERMISSIONS',
      status: 'READY',
    },
    {
      id: 'cap_private_storage',
      title: 'App-Private Workspace Sandbox',
      summary: hasIdb
        ? 'Isolated IndexedDB & browser origin storage ready for working copies and path validation.'
        : 'IndexedDB storage is unavailable in this environment.',
      category: 'STORAGE_AND_PERMISSIONS',
      status: hasIdb ? 'READY' : 'UNAVAILABLE',
    },
    {
      id: 'cap_apk_import',
      title: 'APK / APKS / XAPK Intake & Validation',
      summary: hasCrypto
        ? 'Client-side import, Web Crypto SHA-256 verification, zip-bomb/traversal defense, split validation, and binary AndroidManifest metadata extraction are active.'
        : 'Web Crypto SHA-256 unavailable in this browser context.',
      category: 'STATIC_ANALYSIS',
      status: hasCrypto ? 'READY' : 'UNAVAILABLE',
    },
    {
      id: 'cap_extraction_engine',
      title: 'Incremental Artifact Extraction Engine',
      summary:
        'Safe versioned extraction of Manifest (raw + structured decode), multi-DEX, resources, assets, native libraries, and artifact registry indexing are active.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
    },
    {
      id: 'cap_decompiler_engine',
      title: 'DEX Decompilation, Smali & Resource Decoder',
      summary:
        'Pure-TypeScript DEX parser, Smali disassembler, reconstructed Java-like viewer, ARSC/binary XML decoder, and opt-in R8 mapping support are active.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
    },
    {
      id: 'cap_code_explorer',
      title: 'Code Explorer & Indexed Search',
      summary:
        'Hierarchical package tree, Smali/Java-like/XML/Manifest viewer, cross-navigation links, bookmarks, recents, and project-scoped indexed search are active.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
    },
    {
      id: 'cap_call_graph_timeline',
      title: 'Interactive Call Graph & Timeline',
      summary:
        'Separate static possible-call graph (DEX descriptors, multidex, overload & external/unresolved tracking) and runtime observed graph/sequence timeline with provenance exports.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
    },
    {
      id: 'cap_code_editor',
      title: 'Code Editor & Safe Modification System',
      summary:
        'Isolated working-copy editor for decoded XML, text resources, and Smali with validation diagnostics, diffing, append-only revision history, crash-recoverable drafts, and atomic multi-file commits. Java-like, DEX, ARSC, native, and signing artifacts remain strictly read-only; APK rebuild/signing is deferred to Part 14.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
    },
    {
      id: 'cap_live_update_engine',
      title: 'Live Update Engine (Capability-First)',
      summary:
        'Connects saved working-copy revisions to Reconstructed Preview with cache invalidation, verification hashes, and rollback/recovery logging. Arbitrary release APK hot patching is disabled and routed honestly to Part 14 rebuild/reinstall.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
    },
    {
      id: 'cap_advanced_inspection',
      title: 'Advanced Inspection Tools (Privacy-First)',
      summary:
        'Modular static ELF binary parser, network static/runtime split analyzer, SQLite schema reader with redaction, neutral manifest/permission analyzer, diagnostics, and fail-closed optional root adapter.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
    },
    {
      id: 'cap_rebuild_sign_pipeline',
      title: 'APK Rebuild, Signing & Install Pipeline (Part 14)',
      summary:
        '10-stage preflight contract and secret-hygiene validation are active. Actual APK compilation, alignment, signing, and PackageInstaller deployment require an isolated JVM/Android host and remain unavailable in this browser-only build.',
      category: 'RUNTIME_ISOLATION',
      status: 'UNAVAILABLE',
    },
    {
      id: 'cap_static_engine',
      title: 'Reconstructed UI Preview Engine',
      summary:
        'Static layout IR compiler, qualifier-aware resource resolver, bounded asset decoders, device profiles, and evidence inspection are active without target APK execution.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
    },
    {
      id: 'cap_actual_preview',
      title: 'Actual App Preview Engine',
      summary:
        'Pre-launch signing/ABI/SDK compatibility checks and user-attached screenshots are active. Native PackageInstaller launch is unavailable inside a web browser sandbox.',
      category: 'RUNTIME_ISOLATION',
      status: 'UNAVAILABLE',
    },
    {
      id: 'cap_runtime_instrumentation',
      title: 'Runtime Instrumentation & Evidence Engine',
      summary:
        'Bounded, privacy-redacting parser for user-attached logcat/JSONL test sessions, exception grouping, and session comparison are active. Live external app hooking, privileged debugging, and device-wide traffic capture are blocked in the browser sandbox.',
      category: 'RUNTIME_ISOLATION',
      status: 'READY',
    },
    {
      id: 'cap_runtime_isolation',
      title: 'Untrusted Code Execution Guard',
      summary:
        'Imported APKs are never auto-installed, silently replaced on signature mismatch, or dynamically executed inside the inspector session.',
      category: 'RUNTIME_ISOLATION',
      status: 'ISOLATED',
    },
    {
      id: 'cap_optional_root',
      title: 'Optional Root / Privileged Mode',
      summary:
        'Standard unprivileged browser sandbox. Root is never required for core analysis.',
      category: 'RUNTIME_ISOLATION',
      status: 'NOT_REQUIRED',
    },
  ];
}

export function inspectPermissionAudit(): PermissionAuditRecord[] {
  return [
    {
      permissionName: 'READ_EXTERNAL_STORAGE / MANAGE_EXTERNAL_STORAGE',
      isRequested: false,
      rationale:
        'Not requested. User files and screenshots use read-only browser File Picker.',
    },
    {
      permissionName: 'QUERY_ALL_PACKAGES',
      isRequested: false,
      rationale:
        'Not requested. Package visibility is unavailable and unused in the web sandbox.',
    },
    {
      permissionName: 'REQUEST_INSTALL_PACKAGES',
      isRequested: false,
      rationale: `Browser builds cannot invoke Android PackageInstaller. Auto-install remains prohibited (${!SECURITY_POLICY.AUTO_INSTALL_ALLOWED}).`,
    },
    {
      permissionName: 'FOREGROUND_SERVICE_MEDIA_PROJECTION',
      isRequested: false,
      rationale:
        'Not requested in browser mode. Runtime screenshots can be attached manually via file picker.',
    },
    {
      permissionName: 'PACKAGE_USAGE_STATS / READ_LOGS',
      isRequested: false,
      rationale:
        'Not requested. Cross-app usage/system log scraping is avoided; deeper probes require an authorized debug/self-test target.',
    },
    {
      permissionName: 'BIND_ACCESSIBILITY_SERVICE',
      isRequested: false,
      rationale:
        'Prohibited. Accessibility APIs are never used to bypass sandboxing.',
    },
  ];
}

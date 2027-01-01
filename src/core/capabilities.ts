import type { CapabilityItem, PermissionAuditRecord } from './models';
import { SECURITY_POLICY } from './security';

export interface CapabilityRuntimeOptions {
  /** True when running inside the installed Capacitor Android APK host (not a web browser). */
  isNativeAndroid?: boolean;
  /** True when a live isolated Codespace/Docker rebuild worker reported deployed: true. */
  hostWorkerReady?: boolean;
  /** Optional list of verified tool names reported by the connected rebuild worker. */
  hostWorkerTools?: readonly string[];
}

export function inspectCapabilities(options?: CapabilityRuntimeOptions): CapabilityItem[] {
  const hasCrypto = typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined';
  const hasIdb = typeof indexedDB !== 'undefined';
  const isNativeAndroid = Boolean(options?.isNativeAndroid);
  const hostWorkerReady = Boolean(options?.hostWorkerReady);
  const workerToolsLabel =
    options?.hostWorkerTools && options.hostWorkerTools.length > 0
      ? ` (${options.hostWorkerTools.join(', ')})`
      : '';

  return [
    {
      id: 'cap_saf',
      title: 'Browser File Picker (Read-Only Intake)',
      summary:
        'System file picker available for read-only APK intake and log export without broad storage permissions.',
      category: 'STORAGE_AND_PERMISSIONS',
      status: 'READY',
      readinessStatus: 'IMPLEMENTED_LIMITED',
      platform: 'Browser (no persistent SAF folder grants)',
      limitations: 'Session-scoped file selection only; no persistent OS directory handle grant.',
      evidence: 'HomeScreen/ImportScreen browser smoke checks',
    },
    {
      id: 'cap_private_storage',
      title: 'App-Private Workspace Sandbox',
      summary: hasIdb
        ? 'Isolated IndexedDB & browser origin storage ready for working copies and path validation.'
        : 'IndexedDB storage is unavailable in this environment.',
      category: 'STORAGE_AND_PERMISSIONS',
      status: hasIdb ? 'READY' : 'UNAVAILABLE',
      readinessStatus: hasIdb ? 'IMPLEMENTED_LIMITED' : 'BLOCKED_BY_PLATFORM',
      platform: 'Browser origin storage (local-only, no cloud sync)',
      limitations: 'Subject to browser quota, private browsing limits, and user-initiated eviction.',
      evidence: 'src/core/storage.ts + reliabilityEngine.test.ts',
    },
    {
      id: 'cap_apk_import',
      title: 'APK / APKS / XAPK Intake & Validation',
      summary: hasCrypto
        ? 'Client-side import, Web Crypto SHA-256 verification, zip-bomb/traversal defense, split validation, and binary AndroidManifest metadata extraction are active.'
        : 'Web Crypto SHA-256 unavailable in this browser context.',
      category: 'STATIC_ANALYSIS',
      status: hasCrypto ? 'READY' : 'UNAVAILABLE',
      readinessStatus: hasCrypto ? 'READY_TESTED' : 'BLOCKED_BY_PLATFORM',
      platform: 'Browser (Web Crypto + fflate)',
      limitations: 'In-memory decompression; large APKs (>100 MB) are not yet benchmarked in-browser.',
      evidence: 'coreBaseline.test.ts + coreAnalysisPart2.test.ts',
    },
    {
      id: 'cap_extraction_engine',
      title: 'Incremental Artifact Extraction Engine',
      summary:
        'Safe versioned extraction of Manifest (raw + structured decode), multi-DEX, resources, assets, native libraries, and artifact registry indexing are active.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
      readinessStatus: 'READY_TESTED',
      platform: 'Browser (Web Worker with schema validation & fallback)',
      limitations: 'Decompression and manifest decoding run in a background worker; large APKs (>100 MB) remain bounded by in-memory browser limits.',
      evidence: 'coreAnalysisPart2.test.ts + batch4WorkerAndDocs.test.ts',
    },
    {
      id: 'cap_decompiler_engine',
      title: 'DEX Decompilation, Smali & Resource Decoder',
      summary:
        'Pure-TypeScript DEX parser, Smali disassembler, reconstructed Java-like viewer, ARSC/binary XML decoder, and opt-in R8 mapping support are active.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
      readinessStatus: 'IMPLEMENTED_LIMITED',
      platform: 'Browser (pure TypeScript)',
      limitations: 'Outputs Smali disassembly and reconstructed Java-like approximation; never original source.',
      evidence: 'coreBaseline.test.ts + coreAnalysisPart2.test.ts',
    },
    {
      id: 'cap_code_explorer',
      title: 'Code Explorer & Indexed Search',
      summary:
        'Hierarchical package tree, Smali/Java-like/XML/Manifest viewer, cross-navigation links, bookmarks, recents, and project-scoped indexed search are active.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
      readinessStatus: 'READY_TESTED',
      platform: 'Browser',
      limitations: 'Regex search is bounded and indexed search defaults to a 250 ms timeout.',
      evidence: 'explorerEditorPart3.test.ts',
    },
    {
      id: 'cap_call_graph_timeline',
      title: 'Interactive Call Graph & Timeline',
      summary:
        'Separate static possible-call graph (DEX descriptors, multidex, overload & external/unresolved tracking) and runtime observed graph/sequence timeline with provenance exports.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
      readinessStatus: 'READY_TESTED',
      platform: 'Browser (Web Worker layout with schema validation & fallback)',
      limitations: 'Static edges represent possible calls only; dynamic reflection/JNI cannot be proven statically.',
      evidence: 'callGraphEngine.test.ts',
    },
    {
      id: 'cap_code_editor',
      title: 'Code Editor & Safe Modification System',
      summary:
        'Isolated working-copy editor for decoded XML, text resources, and Smali with validation diagnostics, diffing, append-only revision history, crash-recoverable drafts, and atomic multi-file commits. Java-like, DEX, ARSC, native, and signing artifacts remain strictly read-only; APK rebuild/signing is unavailable in browser mode.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
      readinessStatus: 'READY_TESTED',
      platform: 'Browser (isolated IndexedDB working copy)',
      limitations: 'Text formats only; binary DEX/ARSC/native/signing files are strictly read-only.',
      evidence: 'editorEngine.test.ts + explorerEditorPart3.test.ts',
    },
    {
      id: 'cap_live_update_engine',
      title: 'Live Update Engine (Capability-First)',
      summary:
        'Connects saved working-copy revisions to Reconstructed Preview with cache invalidation, verification hashes, and rollback/recovery logging. Arbitrary release APK hot patching is disabled and routed honestly to rebuild/reinstall.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
      readinessStatus: 'IMPLEMENTED_LIMITED',
      platform: 'Browser (Reconstructed Preview overlay only)',
      limitations: 'No live hot-patching of installed or release APKs.',
      evidence: 'liveUpdateEngine.test.ts',
    },
    {
      id: 'cap_advanced_inspection',
      title: 'Advanced Inspection Tools (Privacy-First)',
      summary:
        'Modular static ELF binary parser, network static/runtime split analyzer, SQLite schema reader with redaction, neutral manifest/permission analyzer, diagnostics, and fail-closed optional root adapter.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
      readinessStatus: 'READY_TESTED',
      platform: 'Browser (static inspection only)',
      limitations: 'No live packet capture or runtime SQLite decryption.',
      evidence: 'advancedInspectionEngine.test.ts + securityPostureEngine.test.ts',
    },
    {
      id: 'cap_rebuild_sign_pipeline',
      title: 'APK Rebuild, Signing & Install Pipeline',
      summary: hostWorkerReady
        ? `Connected Codespace/Docker host rebuild worker is online${workerToolsLabel}. Run allowlisted APK decode, edit, resource rebuild, DEX assemble, zipalign, sign, and verify stages via Build Studio or AI.`
        : isNativeAndroid
          ? '10-stage preflight contract is active on this Android APK. Connect your Codespace/Docker Host Rebuild Worker in Build Studio (or configure REA_REBUILD_WORKER_URL on the backend) to run full APK compilation, alignment, and signing.'
          : '10-stage preflight contract and secret-hygiene validation are active. Actual APK compilation, alignment, signing, and PackageInstaller deployment require an isolated JVM/Android host (connect Codespaces/Docker in Build Studio) and remain unavailable in this browser-only build.',
      category: 'RUNTIME_ISOLATION',
      status: hostWorkerReady ? 'READY' : 'UNAVAILABLE',
      readinessStatus: hostWorkerReady ? 'IMPLEMENTED_LIMITED' : 'BLOCKED_BY_PLATFORM',
      platform: hostWorkerReady
        ? 'Isolated Host Rebuild Worker (Codespaces / Docker)'
        : isNativeAndroid
          ? 'Android APK (connect Host Rebuild Worker for full rebuilds)'
          : 'Requires isolated JVM / Android build toolchain',
      limitations: hostWorkerReady
        ? 'Uses allowlisted rebuild stages only; signing keys stay strictly server-side.'
        : 'Cannot run aapt2, apktool, zipalign, or apksigner locally without a connected host worker.',
      evidence: hostWorkerReady
        ? 'Live /api/github/codespaces/worker/status probe'
        : 'rebuildPipelineEngine.test.ts (fail-closed verified)',
    },
    {
      id: 'cap_static_engine',
      title: 'Reconstructed UI Preview Engine',
      summary:
        'Static layout IR compiler, qualifier-aware resource resolver, bounded asset decoders, device profiles, and evidence inspection are active without target APK execution.',
      category: 'STATIC_ANALYSIS',
      status: 'READY',
      readinessStatus: 'IMPLEMENTED_LIMITED',
      platform: 'Browser (static approximation)',
      limitations: 'Approximation only; custom View rendering and APK code execution are never performed.',
      evidence: 'previewEngine + integrationPart16.test.ts',
    },
    {
      id: 'cap_actual_preview',
      title: 'Actual App Preview Engine',
      summary: isNativeAndroid
        ? 'Native Capacitor Android host is active with PackageInstaller, Shizuku, and compatibility-check plugin bridges. Open Local Execution to probe live plugin readiness and permissions on this device.'
        : 'Pre-launch signing/ABI/SDK compatibility checks and user-attached screenshots are active. Ten reproducible Kotlin Capacitor plugins (including PackageInstaller sessions, Shizuku, Google Auth, and on-device zipalign builder) live in native/android/plugins/ for CI Android APK builds; native install remains unavailable inside a web browser sandbox.',
      category: 'RUNTIME_ISOLATION',
      status: isNativeAndroid ? 'READY' : 'UNAVAILABLE',
      readinessStatus: isNativeAndroid ? 'IMPLEMENTED_LIMITED' : 'BLOCKED_BY_PLATFORM',
      platform: isNativeAndroid
        ? 'Android APK (Capacitor native host)'
        : 'Browser: unavailable • Android APK: Kotlin plugin source staged for CI/device verification',
      limitations: isNativeAndroid
        ? 'Actual install/launch still requires per-device user confirmation, install permission, and plugin probe verification.'
        : 'Cannot install or launch APKs from the browser; physical Android device testing pending.',
      evidence: isNativeAndroid
        ? 'Capacitor Android origin detected (probe plugins in Local Execution)'
        : 'native/android/plugins/ + batch7NativeFoundation.test.ts',
    },
    {
      id: 'cap_runtime_instrumentation',
      title: 'Runtime Instrumentation & Evidence Engine',
      summary:
        'Bounded, privacy-redacting parser for user-attached logcat/JSONL test sessions, exception grouping, and session comparison are active. Live external app hooking, privileged debugging, and device-wide traffic capture are blocked in the browser sandbox.',
      category: 'RUNTIME_ISOLATION',
      status: 'READY',
      readinessStatus: 'IMPLEMENTED_LIMITED',
      platform: 'Browser (user-imported logs only)',
      limitations: 'No live Frida/ptrace hooking, device log streaming, or TLS interception.',
      evidence: 'runtimeEvidenceEngine.test.ts',
    },
    {
      id: 'cap_runtime_isolation',
      title: 'Untrusted Code Execution Guard',
      summary:
        'Imported APKs are never auto-installed, silently replaced on signature mismatch, or dynamically executed inside the inspector session.',
      category: 'RUNTIME_ISOLATION',
      status: 'ISOLATED',
      readinessStatus: 'DISABLED_SECURITY',
      platform: 'Browser sandbox policy',
      limitations: 'Dynamic code loading and extracted native execution remain permanently disabled.',
      evidence: 'integrationPart16.test.ts + security.ts policy',
    },
    {
      id: 'cap_optional_root',
      title: 'Optional Root / Privileged Mode',
      summary:
        'Standard unprivileged browser sandbox. Root is never required for core analysis.',
      category: 'RUNTIME_ISOLATION',
      status: 'NOT_REQUIRED',
      readinessStatus: 'DISABLED_SECURITY',
      platform: 'Browser (unprivileged)',
      limitations: 'No root escalation or privileged adapter execution exists in browser mode.',
      evidence: 'advancedInspectionEngine.test.ts (fail-closed adapter)',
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

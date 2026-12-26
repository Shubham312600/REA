# Architecture — REA / APK Inspector Studio

> **Truthfulness Notice:** This document reflects the live repository architecture (`1.78.0`, `versionCode: 90`). Batches 0–6 and Batch 8 polish run statically in-browser; Local Android Execution Batches 0–16 (`docs/implementation/REA_LOCAL_EXECUTION_BATCH0_BASELINE.md`, `src/features/localExecution/executionContracts.ts`, `executionErrorModel.ts`, `executionRedaction.ts`, `executionEvidence.ts`, `executionSessionStore.ts`, `providers/operationRegistry.ts`, `providers/standardAndroidProvider.ts`, `providers/shizukuProvider.ts`, `capabilityResolver.ts`, `executionPreflight.ts`, `executionCoordinator.ts`, `shizukuNativeAdapter.ts`, `splitArchiveHardening.ts`, `targetAppBinding.ts`, `accessibilityPolicy.ts`, `screenCapturePolicy.ts`, `resourcePolicy.ts`, `src/screens/LocalExecutionScreen.tsx`, `src/components/localExecution/*` including `AdvancedAndroidAccessSection.tsx` inside Settings, upgraded idempotent `scripts/inject-android-plugins.mjs`, source-staged `native/android/plugins/ReaShizukuPlugin.kt` v1.1.0, `native/android/plugins/ReaScreenCapturePlugin.kt` v1.0.0, `native/android/services/ReaShizukuSupport.kt`, `native/android/services/ReaAccessibilityService.kt`, `native/android/services/ReaScreenCaptureService.kt`, `native/android/res/xml/rea_accessibility_service_config.xml`, hardened `native/android/plugins/ReaPackageInstallerPlugin.kt` v1.5.0, `ReaInstalledAppsPlugin.kt` v1.2.0, `ReaCapabilitiesPlugin.kt` v1.2.0, and `ReaDiagnosticsPlugin.kt` v1.2.0) are in place; Batch 7 stages reproducible Kotlin Capacitor plugins under `native/android/plugins/` and non-exported receivers under `native/android/receivers/` with CI injection (`scripts/inject-android-plugins.mjs`, AGP 9 built-in Kotlin compatible), TypeScript provider handshake (`src/core/providers/*`), single authoritative `PreviewCapabilities` (`src/core/providers/previewCapabilities.ts`), independent per-plugin `checkHealth()` probes (`src/core/providers/pluginHealth.ts`), streaming SAF workspace staging/journal recovery (`src/features/workspace/workspaceJournal.ts`), PackageInstaller lifecycle state machine (`src/features/install/installLifecycle.ts`), rebuild/reload guardrails (`src/features/install/rebuildGuardrails.ts`), spec §10 redacted execution diagnostics (`src/features/install/actualExecutionErrors.ts`), strict `EvidenceOrigin` runtime provenance (`src/features/runtime/evidenceProvenance.ts`), Dual Preview Lab, v2.0.0 engine/contracts/resource-resolver/drawable/XML/cache/simulator/staged-diagnostics/renderer-registry/live-edit-overlay/workspace-layout modules (`src/features/preview/*`, `src/engines/previewEngine.ts`, `src/screens/PreviewLabScreen.tsx`), Live Emulator Batches 1–8 (`src/features/emulator/*`, `src/components/LiveEmulatorPanel.tsx`, `src/components/EmulatorLogcatDrawer.tsx`, `src/components/EmulatorInstallCaptureBar.tsx`, `server/emulator/` hardened Docker Compose Redroid/QEMU-KVM stack + optional Caddy TLS profile + zero-dependency HTTP/WS gateway with real `execFile`-safe ADB adapter `server/emulator/adbAdapter.ts` including `pm list packages -3` diff auto-detection, `android-tools` + `tsx@4` Dockerfile with writable `/tmp` `HOME`/`ANDROID_USER_HOME` under `read_only: true`, low-bandwidth PNG frame pump, live logcat tailing, SHA-256 constant-time auth, wildcard CORS rejection, interactive viewport/input controls, sequenced redacted logcat & grouped crash/ANR viewer, APK compatibility preflight, install/launch with rollback retention, opt-in auto-reinstall hook, SHA-256 PNG screenshots, bounded `.webm` recording, operator guide `docs/LIVE_EMULATOR_OPERATOR_GUIDE.md`, free cloud ARM64 guide `docs/FREE_CLOUD_EMULATOR_SETUP.md`, and final delivery report `docs/implementation/REA_LIVE_EMULATOR_DELIVERY_REPORT.md` — retained until Local Execution physical-device acceptance passes), central preset-driven parser/resource guards (`src/core/analysisLimits.ts`), separated CI / Signed Candidate / immutable tag-only Public Release workflows (`scripts/verify-release-policy.mjs`), Installed Apps Manager (`src/screens/InstalledAppsScreen.tsx`), unified `AnalysisFinding` + redacted CSV/HTML exports (`src/features/analysis/analysisFindings.ts`), the reference isolated rebuild contract/queue (`server/rebuild/`), the Authorized Companion pairing/anti-replay protocol (`src/features/companion/companionProtocol.ts`), Phase 10 physical-device acceptance templates (`docs/device-tests/`), and final delivery reports (`docs/implementation/REA_INTEGRATION_AND_RELIABILITY_DELIVERY_REPORT.md`, `docs/implementation/REA_DUAL_PREVIEW_DELIVERY_REPORT.md`, `docs/implementation/REA_LIVE_PREVIEW_REPAIR_DELIVERY_REPORT.md`, `docs/implementation/REA_LIVE_EMULATOR_DELIVERY_REPORT.md`). Physical Android 12–16 device testing, live Companion device pairing, Kotlin CI compilation, Shizuku Maven resolution in CI, and optional external host rebuild worker deployment remain pending.

## 1. Current Architecture Summary

REA / APK Inspector Studio is a **browser-first static APK inspection application** built with **React 19 + Vite 6 + TypeScript + Tailwind CSS v4**, optionally packaged into an Android WebView shell by **Capacitor 9.1.1**.

```text
User Device / Browser (or CI-generated Capacitor Android WebView)
│
├── Error Boundary & Boot Shell (src/main.tsx, src/components/GlobalErrorBoundary.tsx)
│   └── Captures uncaught React render errors with redacted stack traces
│
├── UI Layer (src/App.tsx, src/screens/*, src/components/*)
│   ├── 5 eager top-level tabs: Home, Projects, Workspace, History, Settings
│   ├── 13 lazy-loaded secondary routes (React.lazy + Suspense code splitting)
│   └── 18 total client routes + accessible WorkstationUI primitives (skip link, focus-visible, keyboard tabs)
│
├── State & Context (src/state/AppStateContext.tsx)
│   └── Theme (Light / Dark / System), settings, route history, crash capture, logs, storage stats
│
├── Pure TypeScript Analysis Engines (src/engines/*)
│   ├── Static Intake & Integrity: apkEngine.ts, archiveIntegrityEngine.ts, binaryXmlDecoder.ts
│   ├── Comparison & Deduplication: apkCompareEngine.ts
│   ├── Decompiler & Explorer: decompilerEngine.ts, explorerEngine.ts
│   ├── Graph & Preview: callGraphEngine.ts, previewEngine.ts, previewExport.ts
│   ├── Security & Inspection: securityPostureEngine.ts (incl. SARIF 2.1.0), advancedInspectionEngine.ts, elfInspectorEngine.ts
│   ├── Working Copy & Guards: editorEngine.ts, liveUpdateEngine.ts, rebuildPipelineEngine.ts, hostRebuildClient.ts
│   └── Evidence, Reliability & Testing: runtimeEvidenceEngine.ts, reliabilityEngine.ts, testingLabEngine.ts
│
├── Web Worker Offloading
│   └── src/engines/callGraphLayoutWorker.ts (bounded schema-validated layout)
│
├── Core Contracts & Security Guards (src/core/*)
│   ├── capabilities.ts, security.ts, logger.ts, errorModel.ts, models.ts
│   ├── nativeBridge.ts (strict allowlisted contract; expanded for Phase 3/4)
│   ├── providers/ (providerContracts.ts, browserProvider.ts, capacitorAndroidProvider.ts, index.ts)
│   └── Local Persistence (4 IndexedDB stores + localStorage)
│       ├── storage.ts (apk_inspector_studio_db — includes derived cache clearing & detailed quota stats)
│       ├── editorStorage.ts (apk_inspector_editor_db)
│       ├── liveUpdateStorage.ts (apk_inspector_live_update_db)
│       └── advancedStorage.ts (apk_inspector_advanced_db)
│
└── Reproducible Android Native Plugins & CI Wrapper
    ├── native/android/plugins/ (6 Kotlin Capacitor plugins — source of truth in git)
    ├── scripts/inject-android-plugins.mjs (idempotent injection after cap sync)
    ├── capacitor.config.ts (appId: com.aistudio.apkinspector.vkmqtr)
    ├── scripts/configure-android-release.mjs
    └── .github/workflows/android-apk.yml (generates android/, injects plugins, compiles APK)
```

## 2. Execution Boundary: What Runs Where

| Layer | Current Runtime | Status |
|---|---|---|
| APK/APKS/XAPK intake, ZIP structure/integrity audit, SHA-256 | Browser (TypeScript + `fflate` + Web Crypto) | Active (in-memory) |
| Side-by-side APK comparison & SHA-256 duplicate detection | Browser (pure TypeScript) | Active (static only) |
| Binary XML, DEX/Smali, ARSC, ELF hardening, Network, SQLite (read-only) | Browser (pure TypeScript) | Active (static only) |
| SARIF 2.1.0 security report export & redacted JSON/Markdown | Browser (pure TypeScript) | Active (static only) |
| Call graph layout | Browser Web Worker (`callGraphLayoutWorker.ts`) | Active (bounded, with fallback) |
| Working-copy text/XML/Smali editor | Browser (IndexedDB isolated copy) | Active (original APK immutable) |
| Reconstructed UI preview & standalone HTML/ZIP export | Browser (static XML/resource approximation) | Active (not real app execution) |
| Testing Lab (14 deterministic `TEST_FIXTURE` checks) & Crash Diagnostics | Browser (in-memory + IndexedDB) | Active (`TEST_FIXTURE` only) |
| Runtime evidence log parser | Browser (user-imported logs / optional sandbox self-test) | Limited (no live external hooking) |
| APK rebuild, alignment, cryptographic signing | Optional external host service (`hostRebuildClient.ts` + `docs/HOST_REBUILD_SERVICE_SPEC.md`) | **Unavailable in browser** |
| Native `PackageInstaller` / OS install & launch | Kotlin plugin staged (`native/android/plugins/ReaPackageInstallerPlugin.kt`) | **CI compile & device test pending** |
| Persistent SAF directory grants & native workspace | Kotlin plugins staged (`ReaDocumentPickerPlugin.kt`, `ReaWorkspacePlugin.kt`) | **CI compile & device test pending** |
| Device-wide Logcat / external app instrumentation | Blocked by Android sandbox / unprivileged runtime | **Blocked by platform** |

## 3. Native Android Plugins (Batch 7 — Source Staged, CI Build & Device Test Pending)

Six Kotlin Capacitor plugin sources live under `native/android/plugins/` and are injected automatically into the generated `android/` tree by `scripts/inject-android-plugins.mjs` during CI:

- `ReaCapabilitiesPlugin` — real device/API/ABI/storage/install-permission handshake
- `ReaDocumentPickerPlugin` — native SAF picker and persisted URI grants
- `ReaWorkspacePlugin` — canonical safe-path app-private workspace, `StatFs` free-space preflight, chunked SHA-256, SAF export
- `ReaPackageInstallerPlugin` — session-based APK/split installation with user confirmation and `PackageManager` verification
- `ReaInstalledAppsPlugin` — `<queries>`-scoped installed app metadata, app details, launch, and system uninstall request (no `QUERY_ALL_PACKAGES`)
- `ReaDiagnosticsPlugin` — redacted device memory/storage and REA JVM process health snapshot (no `READ_LOGS`)

## 4. Security Invariants

- Imported APKs are treated as untrusted bytes and never executed inside REA.
- Original imported archives remain strictly read-only.
- No arbitrary shell execution, dynamic DEX loading, `.so` execution, or accessibility-service workarounds exist.
- All logs, typed errors, crash reports, and runtime event details pass through redaction (`src/core/logger.ts`, `src/core/errorModel.ts`) before persistence or export.
- `nativeBridge.ts` enforces origin pinning, session tokens, payload caps, and a fixed command allowlist, failing closed in `BROWSER_ONLY` mode.
- Release readiness checks verify zero unsafe DOM/code sinks (`eval`, `new Function`, `dangerouslySetInnerHTML`, `document.write`) across production source files.

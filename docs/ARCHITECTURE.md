# Architecture — REA / APK Inspector Studio

> **Truthfulness Notice:** This document reflects the live repository architecture (`1.30.0`, `versionCode: 36`). The browser-first React/TypeScript/Capacitor workstation delivers Batches 0–6 statically in-browser; native Android plugins (Batches 7–8) remain planned and unimplemented.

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
│   ├── Working Copy & Guards: editorEngine.ts, liveUpdateEngine.ts, rebuildPipelineEngine.ts
│   └── Evidence, Reliability & Testing: runtimeEvidenceEngine.ts, reliabilityEngine.ts, testingLabEngine.ts
│
├── Web Worker Offloading
│   └── src/engines/callGraphLayoutWorker.ts (bounded schema-validated layout)
│
├── Core Contracts & Security Guards (src/core/*)
│   ├── capabilities.ts, security.ts, logger.ts, errorModel.ts, models.ts
│   ├── nativeBridge.ts (strict allowlisted contract; BROWSER_ONLY today)
│   └── Local Persistence (4 IndexedDB stores + localStorage)
│       ├── storage.ts (apk_inspector_studio_db — includes derived cache clearing & detailed quota stats)
│       ├── editorStorage.ts (apk_inspector_editor_db)
│       ├── liveUpdateStorage.ts (apk_inspector_live_update_db)
│       └── advancedStorage.ts (apk_inspector_advanced_db)
│
└── CI-Generated Android Wrapper (not committed in repo)
    ├── capacitor.config.ts (appId: com.aistudio.apkinspector.vkmqtr)
    ├── scripts/configure-android-release.mjs
    └── .github/workflows/android-apk.yml (generates android/ at build time)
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
| APK rebuild, alignment, cryptographic signing | Requires isolated JVM/Android toolchain | **Unavailable in browser** |
| Native `PackageInstaller` / OS install & launch | Requires custom native Android Capacitor plugin | **Planned / Not implemented** |
| Persistent SAF directory grants & native workspace | Requires custom native Android Capacitor plugin | **Planned / Not implemented** |
| Device-wide Logcat / external app instrumentation | Blocked by Android sandbox / unprivileged runtime | **Blocked by platform** |

## 3. Planned Native Components (Batches 7–8, Not Yet Implemented)

No committed `android/` directory or custom Kotlin plugins exist in the repository yet:

- `ReaCapabilitiesPlugin` — real device/API/ABI handshake
- `ReaDocumentPickerPlugin` — native SAF picker and persisted URI grants
- `ReaWorkspacePlugin` — app-private streaming workspace and free-space checks
- `ReaPackageInstallerPlugin` — session-based APK/split installation with PackageManager verification
- `ReaInstalledAppsPlugin` — package-visibility-aware installed app metadata
- `ReaDiagnosticsPlugin` — native crash and diagnostic bundle export

## 4. Security Invariants

- Imported APKs are treated as untrusted bytes and never executed inside REA.
- Original imported archives remain strictly read-only.
- No arbitrary shell execution, dynamic DEX loading, `.so` execution, or accessibility-service workarounds exist.
- All logs, typed errors, crash reports, and runtime event details pass through redaction (`src/core/logger.ts`, `src/core/errorModel.ts`) before persistence or export.
- `nativeBridge.ts` enforces origin pinning, session tokens, payload caps, and a fixed command allowlist, failing closed in `BROWSER_ONLY` mode.
- Release readiness checks verify zero unsafe DOM/code sinks (`eval`, `new Function`, `dangerouslySetInnerHTML`, `document.write`) across production source files.

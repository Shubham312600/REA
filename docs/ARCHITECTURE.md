# Architecture — REA / APK Inspector Studio

> **Truthfulness Notice:** This document reflects the actual live repository architecture (`1.24.0`). The previous Kotlin / Jetpack Compose / Room / DataStore description did not match the live React/TypeScript/Capacitor codebase and has been replaced.

## 1. Current Architecture Summary

REA / APK Inspector Studio is a **browser-first static APK inspection application** built with **React 19 + Vite 6 + TypeScript + Tailwind CSS v4**, optionally packaged into an Android WebView shell by **Capacitor 9.1.1**.

```text
User Device / Browser (or CI-generated Capacitor Android WebView)
│
├── UI Layer (src/App.tsx, src/screens/*, src/components/*)
│   └── 17 client routes + accessible WorkstationUI primitives
│
├── State & Context (src/state/AppStateContext.tsx)
│   └── Theme (Light / Dark / System), settings, route history, logs
│
├── Pure TypeScript Analysis Engines (src/engines/*)
│   ├── Static Intake & Validation: apkEngine.ts, binaryXmlDecoder.ts
│   ├── Decompiler & Explorer: decompilerEngine.ts, explorerEngine.ts
│   ├── Graph & Preview: callGraphEngine.ts, previewEngine.ts
│   ├── Security & Inspection: securityPostureEngine.ts, advancedInspectionEngine.ts, elfInspectorEngine.ts
│   ├── Working Copy & Guards: editorEngine.ts, liveUpdateEngine.ts, rebuildPipelineEngine.ts
│   └── Evidence & Reliability: runtimeEvidenceEngine.ts, reliabilityEngine.ts
│
├── Web Worker Offloading
│   └── src/engines/callGraphLayoutWorker.ts (bounded schema-validated layout)
│
├── Core Contracts & Security Guards (src/core/*)
│   ├── capabilities.ts, security.ts, logger.ts, models.ts
│   ├── nativeBridge.ts (strict allowlisted contract; BROWSER_ONLY today)
│   └── Local Persistence (4 IndexedDB stores + localStorage)
│       ├── storage.ts (apk_inspector_studio_db)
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
| APK/APKS/XAPK intake, ZIP safety checks, SHA-256 | Browser (TypeScript + `fflate` + Web Crypto) | Active (in-memory) |
| Binary XML, DEX/Smali, ARSC, ELF static inspection | Browser (pure TypeScript) | Active (static only) |
| Call graph layout | Browser Web Worker (`callGraphLayoutWorker.ts`) | Active (bounded, with fallback) |
| Working-copy text/XML/Smali editor | Browser (IndexedDB isolated copy) | Active (original APK immutable) |
| Reconstructed UI preview | Browser (static XML/resource approximation) | Active (not real app execution) |
| Runtime evidence log parser | Browser (user-imported logs / optional sandbox self-test) | Limited (no live external hooking) |
| APK rebuild, alignment, cryptographic signing | Requires isolated JVM/Android toolchain | **Unavailable in browser** |
| Native `PackageInstaller` / OS install & launch | Requires custom native Android Capacitor plugin | **Planned / Not implemented** |
| Persistent SAF directory grants & native workspace | Requires custom native Android Capacitor plugin | **Planned / Not implemented** |
| Device-wide Logcat / external app instrumentation | Blocked by Android sandbox / unprivileged runtime | **Blocked by platform** |

## 3. Planned Native Components (Not Yet Implemented)

No committed `android/` directory or custom Kotlin plugins exist in the repository yet. Future native phases are tracked in `docs/implementation/MASTER_PLAN_ALIGNMENT_REPORT.md`:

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
- All logs and runtime event details pass through redaction (`src/core/logger.ts`) before persistence or export.
- `nativeBridge.ts` enforces origin pinning, session tokens, payload caps, and a fixed command allowlist, failing closed in `BROWSER_ONLY` mode.

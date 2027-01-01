# Architecture — REA / APK Inspector Studio

> **Truthfulness Notice:** This document reflects the live repository architecture (**`2.1.47`**, **`versionCode: 274`**). Browser-side static analysis, Decompiler, Explorer, Call Graph, Code Editor, Reconstructed Preview, Testing Lab, Build Studio, and Local Execution TypeScript domain/UI/tests run and pass in-container. **All 10 Kotlin Capacitor plugins, 3 native services, Shizuku Maven dependency resolution (`13.1.5`), and physical Android 12–16 device acceptance tests remain pending CI compilation and real-hardware execution.** Legacy remote emulator hosting (`server/emulator/`, Redroid/QEMU/Docker) was **retired in Batch 18**.

## 1. Current Architecture Summary

REA / APK Inspector Studio is an **offline-first static APK inspection workstation** built with **React 19 + Vite 6 + TypeScript + Tailwind CSS v4**, optionally packaged as an Android app via **Capacitor 9.1.1**. The primary execution target on Android is the **physical phone on which REA is installed** (Standard, Shizuku ADB, or Shizuku Root modes).

```text
REA React / Capacitor WebView (appId: com.aistudio.apkinspector.vkmqtr)
│
├── Error Boundary & Boot Shell (src/main.tsx, src/components/GlobalErrorBoundary.tsx)
│   └── Captures uncaught React render errors with redacted stack traces
│
├── UI Layer (src/App.tsx, src/screens/*, src/components/*)
│   ├── 5 eager top-level tabs: Home, Projects, Workspace, History, Settings
│   │   └── Settings includes Advanced Android Access (src/components/localExecution/AdvancedAndroidAccessSection.tsx)
│   ├── Secondary lazy-loaded routes incl. LocalExecutionScreen, ActualPreviewScreen, ReconstructedPreviewScreen, PreviewLabScreen
│   └── Accessible WorkstationUI primitives (skip link, focus-visible, keyboard tabs, dual theme)
│
├── Pure TypeScript Static Analysis Engines (src/engines/*)
│   ├── Intake, Integrity & Decoding: apkEngine.ts, archiveIntegrityEngine.ts, binaryXmlDecoder.ts, decompilerEngine.ts
│   ├── Exploration & Graphs: explorerEngine.ts, callGraphEngine.ts, callGraphLayoutWorker.ts
│   ├── Preview & Workspace: previewEngine.ts, previewExport.ts, liveUpdateEngine.ts, editorEngine.ts
│   ├── Security & Comparison: apkCompareEngine.ts, securityPostureEngine.ts (SARIF 2.1.0), advancedInspectionEngine.ts, elfInspectorEngine.ts
│   └── Evidence & Testing: runtimeEvidenceEngine.ts, reliabilityEngine.ts, testingLabEngine.ts, hostRebuildClient.ts
│
├── Local Android Execution Domain (src/features/localExecution/)
│   ├── executionContracts.ts, executionErrorModel.ts, executionRedaction.ts, executionEvidence.ts
│   ├── executionSessionStore.ts, capabilityResolver.ts, executionPreflight.ts, executionCoordinator.ts
│   ├── shizukuNativeAdapter.ts, splitArchiveHardening.ts, targetAppBinding.ts
│   ├── accessibilityPolicy.ts, screenCapturePolicy.ts, resourcePolicy.ts
│   └── providers/ (operationRegistry.ts, standardAndroidProvider.ts, shizukuProvider.ts)
│
├── Core Contracts & Persistence (src/core/*)
│   ├── capabilities.ts, security.ts, logger.ts, errorModel.ts, models.ts, analysisLimits.ts
│   ├── nativeBridge.ts (allowlisted bridge) & providers/ (previewCapabilities.ts, pluginHealth.ts, browser/capacitor providers)
│   └── 4 IndexedDB stores + localStorage (original APK archives immutable)
│
├── Reproducible Native Android Sources (injected via scripts/inject-android-plugins.mjs)
│   ├── native/android/plugins/ (10 Kotlin plugins)
│   │   ├── ReaCapabilitiesPlugin.kt, ReaDocumentPickerPlugin.kt, ReaWorkspacePlugin.kt
│   │   ├── ReaPackageInstallerPlugin.kt, ReaInstalledAppsPlugin.kt, ReaDiagnosticsPlugin.kt
│   │   ├── ReaApkBuilderPlugin.kt, ReaGoogleAuthPlugin.kt
│   │   └── ReaShizukuPlugin.kt, ReaScreenCapturePlugin.kt
│   ├── native/android/services/ (ReaShizukuSupport.kt, ReaAccessibilityService.kt, ReaScreenCaptureService.kt)
│   ├── native/android/receivers/ReaPackageInstallerReceiver.kt (non-exported)
│   ├── native/android/res/xml/rea_accessibility_service_config.xml
│   └── .github/workflows/android-apk.yml (frozen package-lock.json / npm ci, injector tests, Shizuku dep resolution, debug APK, protected signed release APK)
│
└── Legacy Remote Emulator Stack (RETIRED IN BATCH 18)
    └── Removed server/emulator/, src/features/emulator/, LiveEmulatorPanel/Logcat/InstallCaptureBar, docs/LIVE_EMULATOR_OPERATOR_GUIDE.md
        (See migration note in docs/FREE_CLOUD_EMULATOR_SETUP.md.)
```

## 2. Execution Boundary: What Runs Where

| Layer | Runtime | Status |
|---|---|---|
| APK/APKS/XAPK intake, ZIP audit, SHA-256, comparison | Browser / WebView (TypeScript + `fflate` + Web Crypto) | Active (offline, static) |
| Binary XML, DEX/Smali, ARSC, ELF, Network, SQLite, SARIF 2.1.0 | Browser / WebView (pure TypeScript) | Active (static only) |
| Artifact extraction, DEX decompilation & call graph layout | Web Workers (`extractionWorker.ts`, `decompilerWorker.ts`, `callGraphLayoutWorker.ts`) | Active (bounded, with safe fallback) |
| Working-copy XML/Smali editor & live preview overlay | Browser / WebView (IndexedDB isolated copy) | Active (source APK immutable) |
| Reconstructed UI preview & Preview Lab | Browser / WebView (static XML/resource IR renderer) | Active (`STATIC_ANALYSIS`, simulated) |
| Local Execution TS domain, safe registry, redaction & UI | Browser / WebView (fail-closed outside native Android) | Active & unit-tested |
| APK rebuild, alignment, signing | Optional external host (`docs/HOST_REBUILD_SERVICE_SPEC.md`) | Unavailable in browser |
| Native `PackageInstaller`, SAF, installed apps, diagnostics, zipalign builder, Google Auth | 10 Kotlin plugins (`native/android/plugins/`) | **CI compile & device test pending** |
| Shizuku ADB/Root (`dev.rikka.shizuku` `13.1.5`) | `ReaShizukuPlugin.kt` + `ReaShizukuSupport.kt` | **CI compile, Maven resolve & device test pending** |
| User-enabled Accessibility UI automation | `ReaAccessibilityService.kt` + XML config | **CI compile & device test pending** |
| `MediaProjection` local screen capture | `ReaScreenCapturePlugin.kt` + `ReaScreenCaptureService.kt` | **CI compile & device test pending** |
| Remote Redroid/QEMU Docker emulator | Removed in Batch 18 (`docs/FREE_CLOUD_EMULATOR_SETUP.md` migration note) | **Retired** |

## 3. Native Android Plugins & Services (10 Plugins + 3 Services + 1 Receiver)

All native files are reproducibly injected after `npx cap add android && npx cap sync android` by `scripts/inject-android-plugins.mjs` (idempotent; unit-tested via temp-dir runs):

- **Core 6 plugins:** `ReaCapabilitiesPlugin`, `ReaDocumentPickerPlugin`, `ReaWorkspacePlugin`, `ReaPackageInstallerPlugin`, `ReaInstalledAppsPlugin`, `ReaDiagnosticsPlugin`
- **Local Execution 2 plugins:** `ReaShizukuPlugin`, `ReaScreenCapturePlugin`
- **Services & support:** `ReaShizukuSupport.kt`, `ReaAccessibilityService.kt` (+ `res/xml/rea_accessibility_service_config.xml`), `ReaScreenCaptureService.kt`
- **Receiver:** `ReaPackageInstallerReceiver.kt` (non-exported)

## 4. Security Invariants
- Imported APKs are untrusted bytes—never dynamically loaded or executed inside REA's WebView or process.
- Zero arbitrary shell execution (`executeShell`, `Runtime.getRuntime().exec`, `ProcessBuilder`, `pm install`) anywhere in `src/` or `native/`.
- Fixed allowlisted operation registry (`operationRegistry.ts`) enforces minimum mode, typed arguments, confirmation tier, timeout, byte caps, and redacted audit records.
- Accessibility blocks all protected consent/installer/Settings/Shizuku packages (`BLOCKED_CONSENT_PACKAGES`) and masks password/OTP/PIN/payment fields.
- `MediaProjection` requires fresh per-session OS consent, runs as a foreground service with persistent notification, enforces `3 min` / `12 MB` frame / `50 MB` session / `10 fps` caps, and never uploads frames by default.
- Zero `QUERY_ALL_PACKAGES`, `READ_LOGS`, or `MANAGE_EXTERNAL_STORAGE` in native Kotlin code; zero `eval`, `new Function`, `dangerouslySetInnerHTML`, or `document.write` in `src/`.

## 5. Multi-Agent AI Orchestration (5 Core Agents)
REA includes a server-orchestrated 5-agent team (**Lead AI**, **Developer AI**, **Reviewer AI**, **Research AI**, **Testing AI** — strictly no standalone Security Agent):

- **Shared Domain (`src/features/ai/multiAgent/`):** Zod-free strict schemas, 5-agent registry aligned 1:1 with all **40 live tools** (31 `client_indexeddb` + 9 `server_git_proxy`), tool policy engine, digest-bound single-use human approvals, state machines, 3-color DAG cycle validator, bounded scheduler with heartbeat leases, smart `auto`/`single`/`multi` selector, real per-agent & per-task **Time Tracker** (`timeTracker.ts`), typed REST client + auto-resuming poller (`multiAgentClient.ts`), and Control Room view models (`controlRoomView.ts`).
- **Server Runtime (`server/multiAgent/`):** Owner-isolated store contract (`memoryStore.ts` honest `durable: false` default + idempotent PostgreSQL migration `store/migrations/001_multi_agent.sql`), redacted message bus, SHA-256 evidence store, Reviewer-independent context builder, hybrid central tool broker with one-time nonces for IndexedDB calls, per-agent Gemini adapter (`geminiAdapter.ts`), multi-hour checkpointed resumable runner (`resumableRunner.ts`, **`maxRunDurationMs: null`** — no arbitrary wall-clock run cap), deterministic orchestrator (`orchestrator.ts`) with capped review/testing loops and truthful `COMPLETED` vs `PARTIAL` final gate, and owner-scoped REST router (`router.ts`) mounted alongside preserved `POST /api/ai/step`.
- **UI Control Room (`src/components/ai/MultiAgentControlRoom.tsx`):** Integrated inside `AiScreen.tsx` via a `Chat` / `Team` tab toggle with live-ticking per-agent active/paused/elapsed durations, mode (`Auto`/`Single`/`Multi`) and Autonomy (`0–3`) selectors, single-use Approve/Reject banners, task/message/evidence/summary tabs, and Resume/Cancel/Delete/Retry controls.

## 6. Related Documentation
- `docs/LOCAL_ANDROID_EXECUTION_GUIDE.md` — Standard, Shizuku ADB, and Shizuku Root user workflow
- `docs/SHIZUKU_INTEGRATION.md` — Maven pinning, lifecycle, UID mapping, and capability matrix
- `docs/LOCAL_EXECUTION_SECURITY.md` — Consent gates, safe operation registry, Accessibility & MediaProjection bounds
- `docs/RENDER_BACKEND_DEPLOY.md` — Render hosting, optional per-agent keys, and PostgreSQL durability notes
- `docs/implementation/REA_LOCAL_EXECUTION_DELIVERY_REPORT.md` — Batch 0–18 delivery status and honest verification evidence
- `docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md` — Physical-device Android 12–16 & 12-scenario matrix
- `docs/ANDROID_APK_BUILD_AND_SIGNING.md` — CI injection, signing, and release verification

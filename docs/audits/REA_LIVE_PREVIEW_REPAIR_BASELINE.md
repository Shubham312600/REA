# APK Inspector Studio / REA — Live Preview & Runtime Repair Baseline Audit (Phase 0)

**Reviewed Live Version:** `1.48.0` (`versionCode: 58`)  
**Application ID:** `com.aistudio.apkinspector.vkmqtr`  
**Audit Mode:** Read-only Phase 0 source audit (no application code modified in Batch 1).  
**Git Metadata:** `BLOCKED` (no `.git` directory is present in this container).  
**New Real-Device Evidence Reviewed:**
- `Screenshot_20261225_211651_2da5ef59.jpg` — `Reconstructed Preview` on `MovieBox v4.0.04.1127.03` showing `SplashActivity` (`com.transsion.subroom.activity.SplashActivity`, `HIGH • MANIFEST`), `411×891dp • 0 nodes`, `"Unable to compile layout IR. Switch to Raw XML to inspect."`, `Res (0)`, `Unsup. (0)`.
- `Screenshot_20261225_211849_ffbac5a0.jpg` — `Actual App Preview → Pre-Launch Compatibility Checks` showing `Host Execution Environment` as `BLOCKING` / `BROWSER RUNTIME` / `Web Browser Sandbox`.
- `Screenshot_20261225_211706_1a53a17b.jpg` — `Strategy B Feasibility Gate` dialog over `Actual App Preview` banner reading `Active Host: Native Android Capacitor Bridge`.

---

## 1. Source-Verified Root Causes

### Finding A — `SplashActivity` `0 nodes` & Misleading Error Message (`Screenshot_20261225_211651`)
- **Confirmed symptom:** `com.transsion.subroom.activity.SplashActivity` displays `(no ...` in its subtitle alongside `411×891dp • 0 nodes` and `"Unable to compile layout IR. Switch to Raw XML to inspect."` with `Res (0)` and `Unsup. (0)`.
- **Exact source causes:**
  1. `src/engines/previewEngine.ts:584–605` (`compileLayoutToIr`): When `!rawXml || !rawXml.trim()`, it returns `root: null`, `nodeCount: 0`, and collapses non-Compose empty XML into `'PREVIEW_NO_LAYOUTS'` with `compilationStatus: 'PARTIAL'` (never distinguishing no XML layout attached, unresolved resource ID, missing split APK, splash theme/`windowBackground`, programmatic View UI, or cancellation).
  2. `src/screens/ReconstructedPreviewScreen.tsx:1034–1040`: Renders a single generic fallback `"Unable to compile layout IR. Switch to Raw XML to inspect."` for **every** null `compiled?.root` (except `COMPOSE_DESTINATION` at line 1005).
  3. `src/screens/ReconstructedPreviewScreen.tsx:930–931`: `Res (${resolvedResourcesUsed.length})` and `Unsup. (${unsupportedNodes.length})` show `0` without explaining whether no layout was attached, extraction missed `resources.arsc`, or decoding failed.
  4. `src/screens/ReconstructedPreviewScreen.tsx:1050–1053`: Diagnostics live behind an inspector tab (`Diag (N)`) instead of appearing directly on the zero-node canvas with source-navigation buttons (Raw XML / Theme & Resources / DEX/Smali).
- **Planned repair:** **Batches 3–4** (staged extraction diagnostics, `SplashActivity` UI-source tracing, distinct zero-node states, direct code/resource links, and capability-based renderer registry with partial IR preservation).

### Finding B — Contradictory Host Detection (`Screenshot_20261225_211849` vs `211706`)
- **Confirmed symptom:** On the same Android device session, the top banner reads `Active Host: Native Android Capacitor Bridge`, while **Pre-Launch Compatibility Checks** immediately below reports `Host Execution Environment — BLOCKING — BROWSER RUNTIME — Web Browser Sandbox` and static SDK/ABI checks state `"no physical device API level connected"`.
- **Exact source causes (4 fragmented host-label paths found):**
  1. `src/engines/previewEngine.ts:896–953` (`buildCompatibilityReport`): **Hardcodes** `chk_browser_sandbox` to `value: 'Web Browser Sandbox'`, `status: 'BLOCKING'`, `evidenceSource: 'BROWSER_RUNTIME'`, and hardcodes static SDK/ABI text without accepting live native device handshake/capabilities.
  2. `src/screens/ActualPreviewScreen.tsx:108–110, 745–758`: Independently computes `isNative` from `nativeHandshake?.nativeHostAvailable && nativeHandshake.activeEngine === 'NATIVE_ANDROID_HOST'`.
  3. `src/screens/WorkspaceScreen.tsx:72–76, 104–106`: Hardcodes `statusLabel: 'Browser Guard'` and `"Native PackageInstaller launch is unavailable in web browsers."` without consulting `nativeHandshake`.
  4. `src/screens/PreviewLabScreen.tsx:55`: Independently computes `Boolean(nativeHandshake?.nativeHostAvailable)`.
- **Test invariant note:** `src/engines/phase0Truth.test.ts:39` asserts `sandboxCheck?.evidenceSource === 'BROWSER_RUNTIME'` when called without native capabilities — Batch 2 will keep browser-only fallback as the safe default when no verified native capability is passed, while returning live native `OBSERVED_DEVICE` results when a verified native `PreviewCapabilities` object is provided.
- **Planned repair:** **Batch 2** (single authoritative `PreviewCapabilities` service used across every screen and `buildCompatibilityReport`).

### Finding C — Strategy B Virtualization Feasibility Gate (`Screenshot_20261225_211706`)
- **Exact source location:** `src/screens/ActualPreviewScreen.tsx:70–92` (`STRATEGY_B_OPTIONS`).
- **Assessment:** `VirtualApp` (`Not Embedded`), `BlackBox / SandVXposed` (`Not Embedded`), and `AVF / pKVM Microdroid` (`OS-Restricted`) are **truthfully blocked**. None of these frameworks are installed or bundled in `package.json` or `native/`.
- **Planned repair:** **Batch 2** (standardize typed statuses `NOT_EMBEDDED`, `OS_RESTRICTED`, `UNSUPPORTED_ON_THIS_HOST`, etc. with explicit `evidence`, `reason`, and `nextAction` fields; keep all unverified virtualization engines blocked).

---

## 2. Existing Architecture & Dependency Inventory (Reuse, Do Not Duplicate)

### Package & Toolchain Versions (`package.json`, `bun.lock`)
| Package | Version | Role |
|---|---|---|
| `react` / `react-dom` | `^19.1.0` | UI runtime |
| `typescript` | `^5.8.3` | Type checking (`tsc --noEmit`) |
| `vite` / `@vitejs/plugin-react` | `^6.3.5` / `^4.5.0` | Build & dev server |
| `tailwindcss` / `@tailwindcss/vite` | `^4.1.7` | Styling |
| `@capacitor/core`, `@capacitor/android`, `@capacitor/cli` | `9.1.1` | Android shell & bridge |
| `fflate` | `^0.8.2` | In-browser ZIP parsing |
| `lucide-react` | `^0.511.0` | Icons |

*Note:* Gradle wrapper, AGP, JDK, Android SDK, `dexlib2`, `smali/baksmali`, and desktop `JADX` are **not** installed in this browser-only container and are intentionally **not** added blindly.

### Native Capacitor Kotlin Plugins (`native/android/plugins/` — strictly 6 `.kt` files)
- `ReaCapabilitiesPlugin.kt`: `getCapabilitySnapshot`, `checkHealth`
- `ReaDiagnosticsPlugin.kt`: `getNativeDiagnosticsSnapshot`, `checkHealth`
- `ReaDocumentPickerPlugin.kt`: `pickDocument`, `listPersistedGrants`, `releasePersistedGrant`, `checkHealth`
- `ReaInstalledAppsPlugin.kt`: `listVisibleApps`, `openAppDetails`, `launchApp`, `requestUninstall`, `checkHealth`
- `ReaPackageInstallerPlugin.kt` (`v1.3.0`): `checkInstallPermission`, `openUnknownSourcesSettings`, `commitWorkspaceInstallSession`, `getInstallSessionStatus`, `launchPendingConfirmation`, `abandonInstallSession`, `listActiveSessions`, `verifyInstalledPackage`, `launchInstalledPackage`, `checkHealth`
- `ReaWorkspacePlugin.kt`: `getStorageStatus`, `cancelStage`, `stageDocument`, `recoverWorkspaceJournal`, `listQuarantineEntries`, `deleteProjectScoped`, `sha256WorkspaceFile`, `exportWorkspaceFile`, `checkHealth`
- Receiver: `native/android/receivers/ReaPackageInstallerReceiver.kt` (non-exported)

### Existing Modules to Reuse (Parts C–F)
- **Live Editing & Working Copy:** `src/core/editorStorage.ts`, `src/engines/editorEngine.ts` (already has undo/redo, validation, SHA-256, change impact, and `EditorToPreviewChangeEvent`), `src/screens/CodeEditorScreen.tsx` (1,796 lines), `src/components/DiffViewer.tsx`.
- **Workspace:** `src/screens/WorkspaceScreen.tsx` (already has `splitRatio`, `adjustSplit`, `isWide`, `portraitMode`, `COMPACT_TABS` / `SPLIT_PANELS` — ready to upgrade with persisted draggable dividers and 3-pane desktop / stacked mobile layout).
- **Preview Engine & Lab:** `src/engines/previewEngine.ts`, `src/features/preview/*` (`previewContracts.ts`, `resourceResolver.ts`, `drawablePreview.ts`, `xmlLiteParser.ts`, `previewCache.ts`, `previewSimulator.ts`), `src/screens/PreviewLabScreen.tsx`, `src/screens/ReconstructedPreviewScreen.tsx`.
- **Actual Execution & Errors:** `src/features/install/installLifecycle.ts`, `src/features/install/actualExecutionErrors.ts`, `src/core/providers/*`, `src/core/nativeBridge.ts`.

---

## 3. Confirmed 7-Batch Execution Plan (`v1.49.0` → `v1.54.0`)

| Batch | Target Version | Scope |
|---|---|---|
| **Batch 1** *(this doc)* | `1.48.0` / `58` (read-only) | Phase 0 Baseline Root-Cause Audit (`docs/audits/REA_LIVE_PREVIEW_REPAIR_BASELINE.md`) |
| **Batch 2** | `1.49.0` / `59` | Single authoritative `PreviewCapabilities` service, remove hardcoded `BROWSER RUNTIME` / `Browser Guard` labels across `previewEngine.ts`, `ActualPreviewScreen.tsx`, `WorkspaceScreen.tsx`, `PreviewLabScreen.tsx`, compare SDK/ABI against real device info when native, standardize Strategy B virtualization statuses |
| **Batch 3** | `1.50.0` / `60` | Staged extraction/decoder diagnostics, `SplashActivity` UI-source tracing, distinct non-generic zero-node UI states with source navigation (`Raw XML`, `Resources`, `DEX/Smali`), real computed `Res (N)` / `Unsup. (N)` details |
| **Batch 4** | `1.51.0` / `61` | Capability-based renderer registry (declarative tags/attributes/approximations/fallbacks/source links) + partial IR preservation so unsupported siblings never blank the canvas |
| **Batch 5** | `1.52.0` / `62` | Reconstructed Preview live editing wired to existing `editorStorage`/`editorEngine` working copy with dependency tracking, debounced incremental subtree recompile, inline diagnostics, undo/redo/revert, preserved zoom/bounds/selection/scroll |
| **Batch 6** | `1.53.0` / `63` | Persisted split/resizable 3-pane workspace (mobile stacked/collapsible, zero edit loss) + Actual App Preview rebuild/reload guardrails + aligned `ReaPackageInstallerPlugin` contract checks (`getLastOperationDiagnostics`, optional validated exported activity) |
| **Batch 7** | `1.54.0` / `64` | Final corpus/unit tests, headless Chromium audit (`1440×900` & `390×844`), full test/lint/policy/build checks, and `docs/implementation/REA_LIVE_PREVIEW_REPAIR_DELIVERY_REPORT.md` |

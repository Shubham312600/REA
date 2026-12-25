# REA Dual Preview & Android Execution Delivery Report (`v1.48.0`, `versionCode: 58`)

> **Honesty & Release Decision Notice:** Public production promotion remains **`NO-GO`**. All in-container code, contracts, UI screens, unit/integration tests, release-policy scans, and headless Chromium responsive/accessibility audits for **Dual Preview Batches 1–7 (Phases 0–8)** plus the **5 real-device screenshot bug fixes (A–E)** are complete and passing (`v1.42.3` → `v1.48.0`). However, **git commit/tag creation**, **remote GitHub Actions Kotlin compilation**, **Android emulator tests**, and **physical Android device acceptance testing** (including `PackageInstaller` commit, unknown-sources grant/resume, `ReaPackageInstallerReceiver`, and `launchInstalledPackage` on real hardware) remain **`BLOCKED`** or **`NOT_TESTED`** inside this browser-only container.

---

## 1. Repository, Branch & Commit Metadata
- **Repository:** `Shubham312600/REA` (APK Inspector Studio)
- **Branch / before-after commit SHA:** `BLOCKED` (no `.git` directory is present in this container; owner must commit and tag `v1.48.0` from their local workstation).

## 2. Version, Android `versionCode` & Application ID
- **Baseline before Dual Preview series:** `1.42.3` / `versionCode: 52`
- **Final after Batch 7:** `1.48.0` / `versionCode: 58`
- **Application ID:** `com.aistudio.apkinspector.vkmqtr` (unchanged)
- **Authoritative lockfile:** `bun.lock` (frozen across all 3 GitHub Actions workflows)

## 3. Summary of Batches Completed (Phases 0–8 + Real-Device Bugs A–E)
| Batch | Version / Code | Scope | Key Files Created / Updated |
|---|---|---|---|
| **Batch 1** | `v1.42.3` / `52` | Phase 0 read-only baseline audit & root-cause analysis of real-device Bugs A–E (`vivo V2545`, Android 16 / API 36 & `MovieBox v4.0.04.1127.03 Premium`) | Created `docs/audits/REA_DUAL_PREVIEW_BASELINE_AUDIT.md` |
| **Batch 2** | `v1.43.0` / `53` | Real-device **Bug A** (`DecompilerScreen` class-list row compression & pagination) & **Bug B** (`apkEngine` critical metadata extraction cap priority + `decompilerEngine` `FLAG_OFFSET16`/`FLAG_SPARSE` ARSC decoding) + Phase 1 typed preview contracts | `src/features/preview/previewContracts.ts`, `src/screens/DecompilerScreen.tsx`, `src/engines/apkEngine.ts`, `src/engines/decompilerEngine.ts`, `src/engines/batch2PreviewContractsAndFixes.test.ts` |
| **Batch 3** | `v1.44.0` / `54` | Phase 2 Reconstructed Preview Engine v2 (multi-source discovery, qualifier/alias/theme/cycle-safe resource resolver, safe vector/shape/layer-list/adaptive-icon previews, XML-lite parser, content-hash cache invalidation, simulator foundation) | `src/features/preview/resourceResolver.ts`, `drawablePreview.ts`, `xmlLiteParser.ts`, `previewCache.ts`, `previewSimulator.ts`, `src/engines/previewEngine.ts`, `src/engines/batch3ReconstructedPreviewEngine.test.ts` |
| **Batch 4** | `v1.45.0` / `55` | Phase 3 + §4 Unified **Preview Lab** hub & safe local-only interactive simulation (`isSimulated: true`, Reset Preview State, persistent `RECONSTRUCTED · SIMULATED` boundary bar, inert Compose/WebView/MapView placeholders) | `src/screens/PreviewLabScreen.tsx`, `src/screens/ReconstructedPreviewScreen.tsx`, `src/screens/ProjectDetailScreen.tsx`, `src/App.tsx`, `src/engines/batch4PreviewLabAndSimulation.test.ts` |
| **Batch 5** | `v1.46.0` / `56` | Phases 4–6 Actual Android Execution real-device **Bug C** (independent `pluginHealth` `X/6 READY` display), **Bug D** (always-accessible **Grant Install Permission** + `focus`/`visibilitychange` refresh), **Bug E** (truthful `classifyStrategyAReadiness` chip + in-place SAF APK picker), and narrow verification-gated `launchInstalledPackage(packageName)` (`ReaPackageInstallerPlugin.kt` `v1.3.0`) | `native/android/plugins/ReaPackageInstallerPlugin.kt`, `src/core/nativeBridge.ts`, `src/core/providers/*`, `src/features/install/installLifecycle.ts`, `src/state/AppStateContext.tsx`, `src/screens/ActualPreviewScreen.tsx`, `src/engines/batch5ActualExecutionAndFixes.test.ts` |
| **Batch 6** | `v1.47.0` / `57` | Phase 7 spec §10 22-code Actual Execution error catalog + `redactExecutionDetail`, Runtime Monitor evidence boundary (`totalObservedEvents: 0` on self-test start + Preview Lab isolation copy), headless Chromium audit (`1440×900` & `390×844`) & responsive/a11y fixes | `src/features/install/actualExecutionErrors.ts`, `src/screens/ActualPreviewScreen.tsx`, `src/screens/RuntimeMonitorScreen.tsx`, `src/screens/ReconstructedPreviewScreen.tsx`, `src/engines/batch6EvidenceAndAudit.test.ts` |
| **Batch 7** | `v1.48.0` / `58` | Phase 8 final verification, 12-fixture matrix, device checklist linkage, version parity sync, and this delivery report | Created `docs/implementation/REA_DUAL_PREVIEW_DELIVERY_REPORT.md`; updated `docs/device-tests/README.md`, `RELEASE_NOTES.md`, `docs/RELEASE_CHECKLIST.md`, version parity files |

## 4. Reconstructed Preview Capabilities (Browser & Android WebView)
- **Unified Preview Lab (`src/screens/PreviewLabScreen.tsx`):** Single entry point comparing **Reconstructed Preview** (`STATIC ANALYSIS`) and **Run on Android** (`NATIVE EXECUTION`), gated by real manifest/layout/ARSC/code readiness checks.
- **Resource & Layout Pipeline (`src/features/preview/*`):** Deterministic discovery of `Activity`, `Fragment`, `NavGraph`, binding, and `COMPOSE_DESTINATION` candidates; qualifier ranking with cycle detection and theme/style inheritance; safe static vector/shape/layer-list/adaptive-icon previews; `FLAG_OFFSET16`/`FLAG_SPARSE` `resources.arsc` support; content-hash cache invalidation.
- **Safe Interactive Simulation:** Local-only tap/input/toggle/seekbar state transitions tagged `isSimulated: true` with explicit **Reset State** and persistent `RECONSTRUCTED · SIMULATED` badge. Never executes imported DEX/JS/HTML/SVG/XML, never accesses the native bridge, and never records into Runtime Monitor.
- **Honest Non-Support:** Compose destinations, WebViews, MapViews, and custom views render explicit inert placeholders labeled runtime-required rather than fake screens.

## 5. Actual Android Execution Capabilities
- **Browser Sandbox Guard:** Clearly reports `NATIVE_EXECUTION_UNAVAILABLE` and disables native install/launch controls.
- **Verified Plugin Health (Bug C):** Displays independent `checkHealth()` probe readiness (`X/6 READY`) rather than the `ReaCapabilities` handshake array length.
- **Install Permission UX (Bug D):** Surfaces **Grant Install Permission** whenever `canRequestPackageInstalls === false` or `installerHealth === 'PERMISSION_REQUIRED'`, even without a staged APK, plus **Refresh Status** and automatic window `focus`/`visibilitychange` refresh.
- **Truthful Strategy A Readiness & Staging (Bug E):** Binds Strategy A `StatusChip` to `classifyStrategyAReadiness(...)` and exposes in-place **Stage APK via Android Picker**.
- **Safe Verified Launch:** `ReaPackageInstallerPlugin.kt` (`v1.3.0`) implements `launchInstalledPackage(packageName)` enforcing strict package-name regex validation, rejecting arbitrary components/extras, checking enabled state and `pm.getLaunchIntentForPackage`, and gating the UI button strictly on `INSTALLED_VERIFIED` exact package match via `canLaunchVerifiedPackage(...)`.
- **Redacted Error Catalog (Spec §10):** All 22 `ActualExecutionErrorCode` values map to safe primary copy, recovery guidance, `EvidenceOrigin`, and `redactExecutionDetail(...)` (strips stack frames, Bearer tokens, secret query params, and POSIX/Windows absolute paths; capped at 200 chars).

## 6. Native Bridge & Permission Changes
- **Bridge allowlist (`src/core/nativeBridge.ts`):** Added `'PACKAGE_INSTALL_LAUNCH_VERIFIED'`. No shell, arbitrary FS, arbitrary intent, or reflection commands exposed.
- **Kotlin plugin count:** Strictly **`6`** `.kt` files under `native/android/plugins/` plus non-exported `native/android/receivers/ReaPackageInstallerReceiver.kt`.
- **Dangerous permissions:** Zero `QUERY_ALL_PACKAGES`, `MANAGE_EXTERNAL_STORAGE`, `READ_LOGS`, `BIND_ACCESSIBILITY_SERVICE`, root, or `pm install` shell workarounds.

## 7. Exact Automated Verification Commands & Results
- **Unit & integration tests:** `npx --yes tsx --test src/engines/*.test.ts` — **`194/194` passing across `43` suites** (`0` failed, `0` skipped, `0` cancelled).
- **Release policy & signing-material scan:** `node scripts/verify-release-policy.mjs --scan-secrets --tag v1.48.0` — **PASS** (`270+` repository files inspected, `versionCode=58`, zero forbidden signing files).
- **Typecheck & Lint (`lint_applet`):** `tsc --noEmit` — **PASS** (`0` errors).
- **Production Build (`compile_applet`):** `tsc --noEmit && vite build` — **PASS**.
- **Headless Chromium Audit (performed in Batch 6 on `1440×900` & `390×844`):**
  - Screens inspected: `Home`, `Workspace`, `ProjectDetail`, `PreviewLab`, `ReconstructedPreview`, `ActualAppPreview`, `RuntimeMonitor`.
  - Results: `0` console errors, `0` page errors, `overflowX: false` across all tested viewports, `0` unlabeled controls, `skipLink: true`.
  - Defects found & fixed in Batch 6: truncated `REBUILD REQUIRED` badge (`ActualPreviewScreen`), cramped `NO PROVIDER` chip (`RuntimeMonitorScreen` mobile), mobile header spacing & explicit `aria-label` (`ReconstructedPreviewScreen`).
  - Minor non-blocking note observed in Batch 6: `Workspace` and `ProjectDetail` have no top-level `<h1>` element (empty `h1` string in DOM check); safe to address in a future polish pass if desired.

## 8. Android Build, Emulator & Physical-Device Results
- **Remote CI / Signed APK build (`.github/workflows/android-apk.yml`):** `BLOCKED` in container (no JDK/Gradle/Android SDK; runs on GitHub Actions upon owner push/tag).
- **Emulator test results:** `NOT_TESTED` (no Android emulator in container).
- **Physical-device test results:** `NOT_TESTED` on `v1.48.0` (earlier user screenshots from `vivo V2545`, Android 16 / API 36 / `arm64-v8a` & `MovieBox v4.0.04.1127.03 Premium` were used strictly to reproduce and diagnose Bugs A–E; re-verification on hardware is required after installing the `v1.48.0` CI APK).

## 9. Screenshots / Logs Evidence
- Browser audit captures generated during Batch 6 live under ignored `.playwright-cli/` (`b6-previewlab-1440.png`, `b6-fix-actual-1440.png`, `b6-fix-runtime-390.png`, `b6-fix-recon-390.png`). No fabricated screenshots or synthetic device logs are committed.

## 10. Known Limitations & Untested Cases
- Physical-device verification of `ReaPackageInstallerPlugin` `v1.3.0`, `ReaPackageInstallerReceiver`, SAF streaming staging, process-death session recovery, and `launchInstalledPackage` has not run on Android hardware.
- `DecompilerScreen` class-list rendering & `FLAG_OFFSET16`/`FLAG_SPARSE` ARSC decoding are verified by unit tests, **not yet re-tested against the full `MovieBox v4.0.04.1127.03 Premium` APK on device**.
- `Workspace` and `ProjectDetail` currently lack an `<h1>` heading (low-severity a11y polish item).
- Remote GitHub Actions Kotlin compilation and `npm audit` dependency CVE scan remain pending outside this container.

## 11. Security Review Findings (Verified Live)
- **Web sinks (`src/`):** Zero occurrences of `dangerouslySetInnerHTML`, `eval(`, `new Function`, `document.write`, `window.alert`, or `window.open` in application source (matches exist only inside security test assertions).
- **Native forbidden patterns (`native/`):** Zero executable calls to `Runtime.getRuntime().exec`, `ProcessBuilder`, `pm install`, `DexClassLoader`, `System.load(`, `MANAGE_EXTERNAL_STORAGE`, `QUERY_ALL_PACKAGES`, `BIND_ACCESSIBILITY_SERVICE`, or `READ_LOGS` (matches exist only inside docstrings/README comments stating they are prohibited).
- **Error redaction:** Spec §10 `redactExecutionDetail` verified against stack frames, Bearer tokens, secret query params, and POSIX/Windows absolute paths.
- **No secrets/signing material:** Verified clean by `verify-release-policy.mjs --scan-secrets`.

## 12. Out-of-Scope Confirmation (Spec §16)
None of the following were implemented: embedded Android emulator/virtual device, APK bytecode execution in WebView, installation restriction bypasses, root-only installation, accessibility automation, hidden/background installs, unapproved screen capture, remote rebuild backend, or companion-agent telemetry daemon.

## 13. Acceptance Checklist (Spec §13)
### Reconstructed Preview
| Criterion | Status | Notes |
|---|---|---|
| Accurate discovery of XML/Fragment/NavGraph candidates | `PASS` *(unit)* / `NOT_TESTED` *(real APK corpus)* | Tested in `batch3ReconstructedPreviewEngine.test.ts` |
| Qualifier/alias/theme/cycle-safe resource resolution | `PASS` *(unit)* | Cycle detection & `FLAG_OFFSET16`/`FLAG_SPARSE` tested |
| Compose/dynamic screens not falsely claimed reconstructed | `PASS` | Renders `[COMPOSE · RUNTIME REQUIRED]` inert placeholder |
| Device profile/orientation/locale/night mode controls | `PASS` *(UI)* | Verified in Preview Lab / Reconstructed Preview |
| Local simulated controls & Reset restore initial state | `PASS` *(unit/UI)* | `isSimulated: true` event log isolated from Runtime Monitor |
| Imported content cannot execute scripts or access bridge | `PASS` | Static IR renderer; zero forbidden sinks |
| Large/malformed input does not crash/hang REA | `PASS` *(unit)* | Bounded parser & class-list pagination (`shrink-0`) |

### Actual Android Execution
| Criterion | Status | Notes |
|---|---|---|
| Browser mode reports native execution unavailable | `PASS` | Verified live in Chromium `1440×900` & `390×844` |
| Native plugin health independently probed (`X/6 READY`) | `PASS` *(code/unit)* / `NOT_TESTED` *(device)* | Bug C fixed in Batch 5 |
| SAF staging streams & verifies hashes | `PASS` *(contract/Kotlin staged)* / `BLOCKED` *(device)* | No Android SDK/device in container |
| Split APK set validation & preflight blocking | `PASS` *(unit)* | Covered in `installLifecycle.ts` & tests |
| Explicit user action & Android confirmation prompt | `PASS` *(contract)* / `NOT_TESTED` *(device)* | Requires physical Android testing |
| Non-exported receiver present in clean generated builds | `PASS` *(injection script test)* / `BLOCKED` *(CI Gradle)* | `scripts/inject-android-plugins.mjs` idempotency tested |
| Session survival / PackageManager verification before `INSTALLED` | `PASS` *(state machine)* / `NOT_TESTED` *(device)* | Process-death test requires hardware |
| Narrow validated `launchInstalledPackage` gated on verification | `PASS` *(code/unit)* / `NOT_TESTED` *(device)* | Added in `ReaPackageInstallerPlugin.kt` `v1.3.0` |
| Zero shell/root/accessibility/arbitrary-intent workarounds | `PASS` | Verified via live grep scan |
| Emulator & physical-device test evidence exists | `NOT_TESTED` | Pending CI APK & hardware test execution |

### Evidence & Release
| Criterion | Status | Notes |
|---|---|---|
| Static, simulated, imported & device-observed evidence distinct | `PASS` | Verified in `RuntimeMonitorScreen` & `ActualPreviewScreen` |
| Runtime Monitor never labels synthetic events observed | `PASS` | `totalObservedEvents: 0` on self-test start |
| Existing & new tests pass (`194/194`, `43` suites) | `PASS` | Executed in Batch 7 |
| Clean Android generation/plugin injection repeatable | `PASS` *(temp-dir test)* / `BLOCKED` *(remote Gradle)* | Verified in `batch7NativeFoundation.test.ts` |
| Native capability not `READY` without device evidence | `PASS` | Strategy A truthful chip verified |
| Version parity synchronized (`1.48.0` / `58`) | `PASS` | User standing rule applied across every batch |
| No signing secrets committed or printed | `PASS` | `verify-release-policy.mjs --scan-secrets` passed |
| Delivery report separates tested and untested behavior | `PASS` | This document |

## 14. Required 12-Fixture Verification Matrix (Spec §14)
> **Rule:** Use only small, benign, authorized test APKs (never bundle proprietary third-party APKs). Fill SHA-256, source/license, and observed result when executing on real hardware or CI.

| # | Fixture APK | Target Mode(s) | Expected Outcome | Source / License | SHA-256 | Container Status | Device Status |
|---|---|---|---|---|---|---|---|
| 1 | Single-Activity XML app | Both | Discovers launcher Activity; installs & launches cleanly | TBD (owner-supplied benign sample) | `<64-hex>` | `PASS` *(synthetic unit)* | `NOT_TESTED` |
| 2 | Multi-Activity app (explicit layout refs) | Both | Discovers multiple Activities; evidenced links navigate locally | TBD | `<64-hex>` | `PASS` *(synthetic unit)* | `NOT_TESTED` |
| 3 | Fragment + Navigation Component app | Reconstructed | Discovers Fragment/NavGraph destinations honestly | TBD | `<64-hex>` | `PASS` *(synthetic unit)* | `NOT_TESTED` |
| 4 | RecyclerView app (static sample rows) | Reconstructed | Safe static row preview without executing adapter code | TBD | `<64-hex>` | `NOT_TESTED` | `NOT_TESTED` |
| 5 | Material widget app | Reconstructed | Safe buttons, inputs, checkboxes, switches, seekbars with Reset | TBD | `<64-hex>` | `PASS` *(synthetic unit)* | `NOT_TESTED` |
| 6 | Vector drawable / theme-heavy app | Reconstructed | Renders safe vector/shape/layer-list/adaptive icon & theme inheritance | TBD | `<64-hex>` | `PASS` *(synthetic unit)* | `NOT_TESTED` |
| 7 | Matching split APK set | Actual Android | Preflight passes; `PackageInstaller` multi-APK session succeeds | TBD | `<64-hex>` | `PASS` *(contract test)* | `NOT_TESTED` |
| 8 | Deliberately mismatched split set | Actual Android | Preflight blocks with `APK_SPLIT_SET_INVALID` | TBD | `<64-hex>` | `PASS` *(contract test)* | `NOT_TESTED` |
| 9 | Jetpack Compose app | Reconstructed | Displays `[COMPOSE · RUNTIME REQUIRED]` placeholder (no fake screen) | TBD | `<64-hex>` | `PASS` *(synthetic unit)* | `NOT_TESTED` |
| 10 | Custom View / WebView app | Reconstructed | Displays safe inert placeholder with no script execution | TBD | `<64-hex>` | `PASS` *(synthetic unit)* | `NOT_TESTED` |
| 11 | App without launcher Activity | Actual Android | Install verifies; launch returns `LAUNCH_ACTIVITY_NOT_FOUND` | TBD | `<64-hex>` | `PASS` *(error map test)* | `NOT_TESTED` |
| 12 | Corrupt APK | Both | Safely rejected (`APK_INVALID_PACKAGE`) without crashing REA | TBD | `<64-hex>` | `PASS` *(bounds/error test)* | `NOT_TESTED` |

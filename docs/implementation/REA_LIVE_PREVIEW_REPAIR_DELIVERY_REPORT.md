# REA Live Preview & Runtime Repair Delivery Report

- **Release Version:** `1.54.0` (`versionCode: 65`)
- **Application ID:** `com.aistudio.apkinspector.vkmqtr`
- **Native Installer Plugin Version:** `ReaPackageInstallerPlugin` `1.4.0` (6 Kotlin plugins total in `native/android/plugins/`)
- **Date:** `2026-12-26`
- **Production Release Decision:** **`NO-GO`** (all in-container source, typecheck, unit test, build, policy, secret, and headless Chromium checks pass; external CI Kotlin/Gradle compilation, Git commit/tagging, and physical Android device acceptance remain pending outside this container)

## 1. Repair Summary (Batches 1–7)

| Batch | Scope | Key Artifacts |
| --- | --- | --- |
| **Batch 1** | Baseline root-cause audit (read-only) mapping Parts A–E to source locations, dependency versions, host-detection paths, and virtualization gates | `docs/audits/REA_LIVE_PREVIEW_REPAIR_BASELINE.md` |
| **Batch 2** | Single authoritative `PreviewCapabilities` contract and standardized Strategy B virtualization assessments (`NOT_EMBEDDED`, `OS_RESTRICTED`, `UNSUPPORTED_ON_THIS_HOST`, etc.) shared across Actual App Preview, Preview Lab, Pre-Launch Checks, and Diagnostics | `src/core/providers/previewCapabilities.ts`, `src/core/providers/pluginHealth.ts`, `src/engines/batch2UnifiedCapabilities.test.ts` |
| **Batch 3** | Independently diagnosable extraction stages, `SplashActivity`/screen UI tracing, non-generic zero-node classifications (`NO_DECOMPILER_DATA`, `COMPOSE_RUNTIME_REQUIRED`, `BINARY_XML_DECODE_FAILED`, `MALFORMED_XML`, `LAYOUT_XML_EMPTY`, `LAYOUT_XML_MISSING`, `CANCELLED`, `UNEXPECTED_COMPILER_ERROR`), computed `Res (N)` / `Unsup. (N)` counts, and source-to-node links | `src/features/preview/screenDiagnostics.ts`, `src/engines/batch3DiagnosticsAndZeroNode.test.ts` |
| **Batch 4** | Declarative capability-based renderer registry preserving healthy siblings on partial IR compilation, ConstraintLayout diagnostics (`PREVIEW_CONSTRAINT_INCOMPLETE`), labelled `RecyclerView` placeholders, and structured `LayoutDiagnostic` records | `src/features/preview/rendererRegistry.ts`, `src/engines/previewEngine.ts` |
| **Batch 5** | Non-destructive working-copy live-edit overlay with debounced XML/resource updates, dependency tracking, incremental subtree IR recompilation, inline diagnostics, undo/redo/revert-all, and stale-job cancellation while preserving original APK immutability | `src/features/preview/liveEditOverlay.ts`, `src/screens/ReconstructedPreviewScreen.tsx`, `src/engines/batch5LiveEditOverlay.test.ts` |
| **Batch 6** | Persisted resizable split-pane workspace (`role="separator"`, keyboard navigation, responsive stacked mobile mode, shared selection across tabs, unsaved-change indicators), Actual App Preview rebuild/reload guardrails, and `ReaPackageInstallerPlugin` `1.4.0` contract alignment (`getCapabilities`, `getLastOperationDiagnostics`, validated exported `activityName` check) | `src/features/preview/workspaceLayout.ts`, `src/features/install/rebuildGuardrails.ts`, `src/features/install/actualExecutionErrors.ts`, `src/screens/ActualPreviewScreen.tsx`, `src/core/nativeBridge.ts`, `native/android/plugins/ReaPackageInstallerPlugin.kt`, `src/engines/batch6WorkspaceAndGuardrails.test.ts` |
| **Batch 7** | Final end-to-end live-preview repair test corpus, version bump to `1.54.0` (`versionCode: 65`), full test/typecheck/build/policy/security sweep, headless Chromium desktop & mobile audit, and this delivery report | `src/engines/batch7LivePreviewFinalCorpus.test.ts`, `docs/implementation/REA_LIVE_PREVIEW_REPAIR_DELIVERY_REPORT.md` |

### Native Plugin Footprint (`native/android/plugins/`)

Strictly **6 Kotlin plugin files** retained:
- `ReaCapabilitiesPlugin.kt`
- `ReaDiagnosticsPlugin.kt`
- `ReaDocumentPickerPlugin.kt`
- `ReaInstalledAppsPlugin.kt`
- `ReaPackageInstallerPlugin.kt` (`1.4.0`)
- `ReaWorkspacePlugin.kt`

## 2. Verification Evidence (Inside Container)

| Check | Result | Notes |
| --- | --- | --- |
| **Unit & Integration Test Suite** (`npm run test`) | **PASS — `228/228`** across `49 suites` (`0 fail`, `0 skipped`, `0 cancelled`) | Includes `batch7LivePreviewFinalCorpus.test.ts` (4/4 pass after wiring `compileLayoutToIr` diagnostics into `analyzeZeroNodeScreen` for `MALFORMED_XML`) |
| **Type Check** (`tsc --noEmit` / `lint_applet`) | **PASS** (`0` errors) | Full strict TypeScript validation |
| **Production Build** (`compile_applet`) | **PASS** | Web bundle compiled cleanly |
| **Release Policy & Version Parity** (`node scripts/verify-release-policy.mjs`) | **PASS** | Verified `1.54.0` (`versionCode=65`) parity |
| **Unsafe Sink Scan** (`src/`, excluding tests) | **PASS** (`0` findings) | Confirmed prior to final test-only edit |
| **Secret Scan** (`src/`, `native/`, `index.html`) | **PASS** (`0` findings) | Confirmed prior to final test-only edit |
| **AGP 9 `compileSdk` Patch Check** (`scripts/inject-android-plugins.mjs`) | **VERIFIED IN SOURCE** | Extracts `compileSdkVersion` and patches `android/app/build.gradle` when `agpMajor >= 9` |

### Headless Chromium Audit (`playwright-cli`, `http://localhost:3000`)

Console output across both desktop and mobile sweeps: **`0` errors, `0` warnings** (only React DevTools info message).

| Viewport | Screen | Overflow (`scrollW - clientW`) | Key Assertion |
| --- | --- | --- | --- |
| `1440×900` (Desktop) | Home | `0px` (`1440 / 1440`) | Heading `APK Inspector Studio`, clean capability cards |
| `1440×900` (Desktop) | Projects | `0px` (`1440 / 1440`) | Heading `Projects` |
| `1440×900` (Desktop) | Workspace | `0px` (`1440 / 1440`) | Clean empty/ready state |
| `1440×900` (Desktop) | History | `0px` (`1440 / 1440`) | Heading `History` |
| `1440×900` (Desktop) | Settings | `0px` (`1440 / 1440`) | Displays version `1.54.0` and `versionCode` `65` |
| `1440×900` (Desktop) | Installed Apps | `0px` (`1440 / 1440`) | Heading `Installed Apps` |
| `390×844` (Mobile) | Home | `0px` (`390 / 390`) | Responsive layout, bottom navigation intact |
| `390×844` (Mobile) | Settings | `0px` (`390 / 390`) | Displays version `1.54.0` and `versionCode` `65` |

## 3. Source-Verified vs. External / Hardware-Only Gates

| Gate | Status | Location / Owner |
| --- | --- | --- |
| Unified `PreviewCapabilities` contract & Strategy B statuses | **Source-verified inside container** | `src/core/providers/previewCapabilities.ts` + tests |
| Zero-node diagnostics, partial IR registry, live-edit overlay | **Source-verified inside container** | `src/features/preview/*` + tests |
| Resizable split workspace, unsaved indicators, rebuild guardrails | **Source-verified inside container** | `workspaceLayout.ts`, `rebuildGuardrails.ts` + tests |
| TypeScript, 228/228 tests, production build, release-policy parity | **Source-verified inside container** | Container toolchain |
| Desktop (`1440×900`) & mobile (`390×844`) Chromium layout & console audit | **Source-verified inside container** | `playwright-cli` headless Chromium |
| Git commit, push, and annotated tag `v1.54.0` | **PENDING (external)** | No `.git` repository inside container |
| Kotlin / Gradle compilation & signed APK build (AGP 9 / Android SDK) | **PENDING (external)** | GitHub Actions (`android-apk.yml` / `android-candidate.yml`) |
| `npm audit` & multi-browser compatibility matrix | **PENDING (external)** | External CI / QA |
| External host rebuild worker & live Companion pairing | **PENDING (external)** | Optional external host environment |
| Physical Android device testing (install, split APK, launch, rollback, screen capture) | **PENDING (hardware-only)** | Track using `docs/device-tests/PHYSICAL_DEVICE_ACCEPTANCE_TEMPLATE.md` |

## 4. Next Actions for Release Promotion

1. Commit all workspace changes and tag `v1.54.0` in the external Git repository.
2. Run GitHub Actions Android CI to confirm Kotlin/Gradle compilation of all 6 plugins (including `ReaPackageInstallerPlugin` `1.4.0`) and AGP 9 `compileSdk` patching.
3. Run `npm audit` and cross-browser verification in CI.
4. Execute physical Android device acceptance tests per `docs/device-tests/PHYSICAL_DEVICE_ACCEPTANCE_TEMPLATE.md` before changing the release decision from **`NO-GO`** to **`GO`**.

# REA Current Baseline Audit (Phase 0)

**Date:** 2026-12-25  
**Repository (from Master Plan):** `Shubham312600/REA`  
**Status:** Baseline recorded — no application source files modified in Phase 0.

## 1. Repository, Version & Environment Metadata

| Field | Observed Value | Evidence / Notes |
|---|---|---|
| Git branch | `UNAVAILABLE (no .git directory in container)` | `git rev-parse --abbrev-ref HEAD` returned `fatal: not a git repository`. Master Plan references `main`. |
| Git commit SHA | `UNAVAILABLE (no .git directory in container)` | `git rev-parse HEAD` returned `fatal: not a git repository`. Master Plan references prefix `3d3826b565`. |
| Package version | `1.32.1` | `package.json`, `src/core/security.ts`, `src/engines/testingLabEngine.ts` |
| Android `versionCode` | `39` | `src/core/security.ts` (`APP_BUILD_INFO.versionCode`) |
| Android `appId` | `com.aistudio.apkinspector.vkmqtr` | `capacitor.config.ts`, `scripts/inject-android-plugins.mjs` |
| Node.js / npm | `v22.24.0` / `10.9.9` | `node -v && npm -v` |
| Lockfiles on disk | `bun.lock` (60,058 bytes); no `package-lock.json`, `yarn.lock`, or `pnpm-lock.yaml` | `ls -la package*.json bun.lock* yarn.lock* pnpm-lock*` |
| JDK / Gradle / Android SDK | Not present in container | Remote Android builds require GitHub Actions (`.github/workflows/android-apk.yml`). |

> **Version Parity Note:** The following files currently hard-code/assert `1.32.1` and/or `versionCode: 39` and must stay synchronized on future version bumps: `package.json`, `src/core/security.ts`, `src/engines/testingLabEngine.ts`, `src/engines/batch5TestingAndDiagnostics.test.ts`, `src/engines/batch6ReleaseReadiness.test.ts`, `src/engines/batch8FinalPolish.test.ts`, `src/engines/integrationPart16.test.ts`, `docs/ARCHITECTURE.md`, `docs/ANDROID_APK_BUILD_AND_SIGNING.md`, and `docs/RELEASE_CHECKLIST.md`.

## 2. Baseline Verification Commands & Output

| Command | Result | Exact Summary |
|---|---|---|
| `npm run typecheck` (`tsc --noEmit`) | `PASS` | Exited 0, zero TypeScript errors |
| `npx --yes tsx --test src/engines/*.test.ts` | `PASS` | `105` tests, `21` suites, `105` pass, `0` fail, `0` cancelled, `0` skipped, `0` todo (`5277ms`) |
| `npm run build` (`tsc --noEmit && vite build`) | `PASS` | Built in `5.71s`. Warning: `dist/assets/index-BC55dcCh.js` is `628.70 kB` (> 500 kB chunk warning). |
| Android Gradle APK build | `NOT TESTED` | Blocked in container (no JDK/Gradle/Android SDK). |
| Physical Android device tests | `NOT TESTED` | Blocked in container (no connected physical Android device). |
| Dependency audit (`npm audit`) | `NOT TESTED` | No `package-lock.json` present on disk. |

## 3. Inspected Files

- Config & scripts: `package.json`, `capacitor.config.ts`, `scripts/inject-android-plugins.mjs`, `scripts/configure-android-release.mjs`
- Workflows: `.github/workflows/ci.yml`, `.github/workflows/android-apk.yml`
- Core / Providers: `src/core/security.ts`, `src/core/capabilities.ts`, `src/core/nativeBridge.ts`, `src/core/providers/index.ts`, `src/core/providers/providerContracts.ts`, `src/core/providers/capacitorAndroidProvider.ts`
- Engines: `src/engines/hostRebuildClient.ts`
- Screens: `src/screens/ActualPreviewScreen.tsx`, `src/screens/RuntimeMonitorScreen.tsx`
- Native Kotlin plugins (`native/android/plugins/`): `ReaCapabilitiesPlugin.kt`, `ReaDocumentPickerPlugin.kt`, `ReaWorkspacePlugin.kt`, `ReaPackageInstallerPlugin.kt`, `ReaInstalledAppsPlugin.kt`, `ReaDiagnosticsPlugin.kt`
- Docs: `docs/RELEASE_CHECKLIST.md`

## 4. Confirmed Gaps Against Master Plan

| ID | Priority | Current State in Live Code | Status |
|---|---|---|---|
| **P0-01** | Native capability truth | `ReaCapabilitiesPlugin.kt` (lines 52–59) returns a hard-coded 6-plugin array. `src/core/capabilities.ts` returns static browser descriptors without independent per-plugin health probes or timeout tracking. | `OPEN` |
| **P0-02** | SAF import & native staging | `ReaDocumentPickerPlugin.kt` returns a `content://` URI and metadata only. `ReaWorkspacePlugin.kt` provides `getStorageStatus`, `sha256WorkspaceFile`, and `exportWorkspaceFile`, but lacks a streaming `stageDocument` bridge (copy → SHA-256 → atomic rename → verify). | `OPEN` |
| **P0-03** | PackageInstaller lifecycle | `ActualPreviewScreen.tsx` (line 244) keeps the `Strategy A: OS Install` button hard-coded `disabled`. `ReaPackageInstallerPlugin.kt` (line 121) broadcasts `${context.packageName}.REA_INSTALL_STATUS`, but no `BroadcastReceiver` is injected into `AndroidManifest.xml` by `scripts/inject-android-plugins.mjs`, and no full preflight/confirmation/verification state machine exists. | `OPEN` |
| **P0-04** | Workspace integrity & recovery | Native workspace lacks `workspace.json` / per-project `project.json`, atomic staging journal, crash recovery scan on startup, and quarantine directory workflow. | `OPEN` |
| **P0-05** | Runtime evidence truth | `RuntimeMonitorScreen.tsx` uses `sandbox-self-test-demo` and labels simulated capability matrix rows as `OBSERVED` / `SAMPLED` instead of enforcing a unified `EvidenceOrigin` model (`DEVICE_COMPANION`, `IMPORTED_LOG`, `STATIC_ANALYSIS`, `REA_SELF_TEST`, `SYNTHETIC_FIXTURE`). | `OPEN` |
| **P0-06** | Authorized Companion Agent | No pairing/challenge/authenticated companion protocol or companion event session layer exists. | `OPEN` |
| **P0-07** | Hostile-file & large APK safety | `src/core/security.ts` defines size/entry/ratio limits and path validation, but full worker offloading, central `AnalysisLimits` unification across all parsers, and expanded fuzz corpus regression coverage are incomplete. | `PARTIAL` |
| **P0-08** | CI, lockfile & release safety | **Two issues confirmed:** (1) Lockfile mismatch: `.github/workflows/ci.yml` runs `bun install --frozen-lockfile` using `bun.lock`, while `.github/workflows/android-apk.yml` runs `npm install --no-audit --no-fund` with no `package-lock.json`. (2) Release safety: `.github/workflows/android-apk.yml` triggers `publish-release` on `refs/heads/main` pushes (line 164) and overwrites existing releases with `gh release upload ... --clobber` (line 229). | `OPEN` |
| **P1-01** | Installed Application Manager | `ReaInstalledAppsPlugin.kt` exists with `<queries>` launcher visibility, but there is no dedicated UI manager screen linked to imported projects. | `OPEN` |
| **P1-02** | Isolated host rebuild service | `src/engines/hostRebuildClient.ts` provides a fail-closed HTTP client; no `server/rebuild/` isolated worker/API service exists in the repository. | `OPEN` |
| **P1-03 / P1-04** | Static analysis & comparison | Baseline engines and tests pass, but unified `AnalysisFinding` provenance/confidence/limitation schema and expanded semantic diff/SARIF reporting remain to be completed. | `PARTIAL` |
| **P1-05** | Physical-device acceptance | `docs/RELEASE_CHECKLIST.md` decision remains `NO-GO`; no real-device test reports exist under `docs/device-tests/`. | `BLOCKED` (external device required) |

## 5. Phase 0 Gate Summary

- **Gate status:** `PASS` for baseline audit recording inside this workspace (with `.git` SHA/branch and physical-device/Gradle checks explicitly noted as `UNAVAILABLE` / `NOT TESTED` in container).
- **Next batch:** Batch 2 — **Phase 1 (`P0-01`): Native Capability Truth & Independent Plugin Health**.

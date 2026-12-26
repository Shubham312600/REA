# REA Local Android Execution — Batch 0 Baseline & Audit Report

**Status:** Frozen baseline completed (read-only audit; zero source deletions, zero code changes, zero app ID / signing / version changes).  
**Date:** 2026-12-26  
**Spec Reference:** `/public/assets/aistudio/REA_LOCAL_ANDROID_EXECUTION_IMPLEMENTATION_SPEC__1__9931de98.md`

---

## 1. Frozen Baseline

| Field | Value |
|---|---|
| App Package ID | `com.aistudio.apkinspector.vkmqtr` |
| Plugin Package | `com.aistudio.apkinspector.vkmqtr.plugins` |
| `package.json` Version | `1.62.0` |
| Android `versionCode` | `74` |
| Kotlin Version (AGP 8 path) | `2.1.20` (AGP 9+ uses built-in Kotlin) |
| Spec Audited Commit | `28fdc9a1a533a44e475cc5501adf5322d2360638` |
| Workspace `.git` Present | No (`NO_GIT_DIR` in this container) |
| JDK / Android SDK / Physical Device | Not present in this container (Kotlin compilation & device tests require GitHub Actions CI + Android 12–16 device) |

---

## 2. Baseline Verification Results

| Check | Command | Result |
|---|---|---|
| TypeScript Typecheck | `npm run typecheck` | PASS (0 errors) |
| Unit Tests | `npm test` (`npx --yes tsx --test src/engines/*.test.ts`) | PASS — **274/274** across **57 suites** (7.76s) |
| Production Web Build | `npx vite build` | PASS (1,722 modules, built in 7.04s) |
| Release Policy & Secret Scan | `node scripts/verify-release-policy.mjs --scan-secrets` | PASS — **258 files** inspected, version parity `1.62.0 (versionCode=74)` |
| Native Injector Idempotency | `injectAndroidPlugins(tmp)` executed twice in temp dir | PASS — identical `build.gradle`, `app/build.gradle`, `AndroidManifest.xml`, and `MainActivity.java` across run 1 and run 2 |

> **CI / Test Glob Finding:** `package.json` currently runs `"test": "npx --yes tsx --test src/engines/*.test.ts"`. `.github/workflows/android-apk.yml` executes `npm run typecheck && npm run test && npm run build`. Starting in **Batch 1**, update `"test"` to also include `src/features/localExecution/tests/*.test.ts` so local execution unit tests run automatically in both local dev and CI.

---

## 3. Existing Native Plugin Audit (`native/android/`)

All 6 plugins + 1 receiver are preserved and verified present and injected by `scripts/inject-android-plugins.mjs`:

| File | Plugin Version | Current Role | Gaps / Planned Extension |
|---|---|---|---|
| `plugins/ReaCapabilitiesPlugin.kt` | `1.1.0` | SDK, release, ABI, `canRequestPackageInstalls`, internal storage, `evidenceType: OBSERVED_DEVICE`. Lists 6 `expectedPlugins`. | **Batch 11:** extend `expectedPlugins` + execution/Shizuku capability summary without breaking existing method contracts. |
| `plugins/ReaDocumentPickerPlugin.kt` | `1.1.0` | SAF `ACTION_OPEN_DOCUMENT` picker, persisted URI grants list/release. | Keep as-is. |
| `plugins/ReaWorkspacePlugin.kt` | `1.2.0` | App-private `rea_workspace`, canonical prefix checks, atomic staging, dual-pass SHA-256, journal recovery, quarantine, scoped project deletion, SAF export. | **Batch 14:** add scoped temp execution-artifact cleanup helper (never touch user originals). |
| `plugins/ReaPackageInstallerPlugin.kt` | `1.4.0` | Session-based `PackageInstaller` with `USER_ACTION_REQUIRED` (API 31+), SHA-256 pre-commit check, `verifyInstalledPackage` with signing cert SHA-256, `launchInstalledPackage` (strict pkg regex, disabled/exported checks). | **Batch 10 gaps:** see Section 4 below. |
| `plugins/ReaInstalledAppsPlugin.kt` | `1.1.0` | `<queries>` launcher-only visibility, `listVisibleApps`, `openAppDetails`, `launchApp`, `requestUninstall`. | **Batch 11:** harmonize package-name regex to strict pattern, add disabled/missing-launcher `reasonCode` parity with `ReaPackageInstallerPlugin`, add explicit target-package binding verification. |
| `plugins/ReaDiagnosticsPlugin.kt` | `1.1.0` | `deviceAvailableMemBytes`, `deviceLowMemory`, `appJvmHeapUsedBytes`, `appJvmHeapMaxBytes`, `freeInternalStorageBytes`. | **Batch 14:** add `deviceTotalMemBytes` (`memInfo.totalMem`), REA process memory (`Debug.MemoryInfo`), optional permitted target-app memory, thermal status (API 29+), battery state, APK staging bytes, capture buffer bytes. |
| `receivers/ReaPackageInstallerReceiver.kt` | — | Non-exported receiver persisting install status in SharedPreferences and caching pending confirmation intent. | Keep; verify integration in **Batch 10**. |

### Injector Audit (`scripts/inject-android-plugins.mjs`)
- Verified **idempotent** across repeated runs in an isolated temp directory.
- Currently copies `native/android/plugins/*.kt` and `native/android/receivers/*.kt`, detects AGP 8 vs. AGP 9+, patches Gradle/MainActivity/Manifest (`REQUEST_INSTALL_PACKAGES`, `<queries>` launcher intent, non-exported `ReaPackageInstallerReceiver`).
- **Batch 7 upgrades needed:** copy `native/android/services/`, `native/android/accessibility/`, and `native/android/res/xml/`; add verified official `dev.rikka.shizuku:api` & `dev.rikka.shizuku:provider` dependencies; add `ShizukuProvider` (`${applicationId}.shizuku`), AccessibilityService, and target-SDK MediaProjection foreground-service declarations exactly once; add unit + idempotency tests.

---

## 4. `ReaPackageInstallerPlugin.kt` Split APK & Validation Audit

1. **Multi-APK session already present:** `commitWorkspaceInstallSession` accepts `apkRelativePaths[]` and writes `base.apk`, `split_1.apk`, ... inside one `PackageInstaller.Session` with `USER_ACTION_REQUIRED`.
2. **No native `.apks` / `.xapk` extraction:** only already-extracted `.apk` files inside `rea_workspace` are accepted. Extraction + safe ZIP validation (reject path traversal, duplicate entries, non-APK payloads) must be handled explicitly before staging.
3. **No cross-split identity check before install:** does not yet verify that all split APKs share identical `packageName`, `versionCode`, and signing certificate before opening/committing the OS session.
4. **No duplicate-path or max-split-count guard** in `apkRelativePaths`.
5. **Inconsistent package-name regex:** `launchInstalledPackage` uses strict `^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$`, whereas `verifyInstalledPackage` and `ReaInstalledAppsPlugin` use looser `^[A-Za-z0-9._]+$`.
6. **Single-signer check:** `extractFirstCertSha256` checks only the first signer certificate rather than summarizing multi-signer sets.
7. **Hardcoded capability flag:** `getCapabilities()` returns `canCaptureScreen: false` (update once `ReaScreenCapturePlugin` lands in **Batch 13**).

---

## 5. Reusable Platform-Neutral Assets from `src/features/emulator/`

**Zero files deleted.** The following modules contain pure, platform-neutral logic suitable for reuse/porting into `src/features/localExecution/` before any Batch 18 retirement:

| Existing Module | Reusable Platform-Neutral Pieces |
|---|---|
| `emulatorContracts.ts` | Normalized coordinate clamping (`clampNormalizedCoord`), input event shapes (`TOUCH`/`SCROLL`/`TEXT`/`KEY`/`BUTTON`), forbidden payload key check pattern, APK SDK/ABI/split compatibility evaluation (`evaluateEmulatorApkCompatibility`). |
| `emulatorSessionStore.ts` | `useSyncExternalStore`-safe frozen-snapshot store pattern, strict state-transition validation (`canTransition*` / `transition*`), testing store factory. |
| `emulatorLogcatEngine.ts` | Secret/token/JWT redaction (`redactEmulatorLogMessage` — expand with OTP/email/phone in Batch 2), bounded sequence-deduplicated ring buffer, log filtering, crash/ANR grouping. |
| `emulatorStreamUtils.ts` | Aspect-fitted viewport rect (`computeAspectFittedRect`), pointer-to-normalized coordinate mapping (`mapClientPointToNormalized`), keycode mapping, exponential backoff with jitter (`computeReconnectDelayMs`), throttled touch guard, bounded FIFO input queue. |
| `emulatorInstallAndCapture.ts` | Web Crypto SHA-256 hex helper (`computeSha256Hex`), base64/PNG data URL helpers, bounded recording guard (`createRecordingBoundsGuard`), screenshot/recording metadata record builders. |

> **Do NOT reuse inside the phone app:** `emulatorGatewayClient.ts`, `emulatorStreamTransport.ts`, `emulatorLogcatTransport.ts`, URL/pairing-token remote-host logic, or anything under `server/emulator/`.

---

## 6. Existing Evidence Provenance Alignment

- `src/core/models.ts` defines `EvidenceOrigin`: `DEVICE_COMPANION | IMPORTED_LOG | STATIC_ANALYSIS | REA_SELF_TEST | SYNTHETIC_FIXTURE` (rendered via `src/features/runtime/evidenceProvenance.ts`).
- `src/features/install/actualExecutionErrors.ts` defines `ActualExecutionEvidenceOrigin`: `OBSERVED_DEVICE | STATIC_ANALYSIS | UNAVAILABLE`.
- **Batch 2 plan:** keep both existing unions unbroken and introduce a typed local-execution provenance enum covering all 7 spec labels (`OBSERVED_DEVICE`, `OBSERVED_TARGET_APP`, `USER_IMPORTED`, `STATIC_ANALYSIS`, `TEST_FIXTURE`, `INFERRED`, `UNAVAILABLE`) with deterministic one-way mappers to existing `EvidenceOrigin` and `ActualExecutionEvidenceOrigin`.

---

## 7. CI Workflow Baseline (`.github/workflows/`)

Found: `android-apk.yml`, `android-candidate.yml`, `ci.yml`.
`android-apk.yml` currently runs:
1. `node scripts/verify-release-policy.mjs --scan-secrets --tag "$TAG" --github-output`
2. `bun install --frozen-lockfile`
3. `npm run typecheck && npm run test && npm run build`
4. `npx cap add android && npx cap sync android && node scripts/inject-android-plugins.mjs`
5. Signed release APK build, `apksigner` cert fingerprint verification, checksum + `release-manifest.json`, immutable GitHub Release publish.

No changes were made to CI workflows in Batch 0.

---

## 8. Batch 0 Exit Criteria

- [x] Current version (`1.62.0` / `versionCode: 74`) and app ID (`com.aistudio.apkinspector.vkmqtr`) preserved unchanged.
- [x] Existing typecheck, 274/274 tests, Vite build, and 258-file secret scan verified passing.
- [x] Existing native plugin injector verified idempotent across repeated runs.
- [x] All 6 existing Kotlin plugins + receiver audited (split APK, regex, diagnostics, and injector gaps documented).
- [x] Reusable platform-neutral assets from `src/features/emulator/` inventoried with zero deletions.
- [x] Ready to begin **Batch 1 — Execution Contracts & Error Model**.

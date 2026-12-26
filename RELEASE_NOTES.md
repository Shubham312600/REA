# REA v1.80.0 — Remote Emulator Retirement (Batch 18)

Retires the legacy remote Docker/Redroid/QEMU emulator stack (`server/emulator/`, `src/features/emulator/`, emulator UI panels, operator guide, and emulator-only tests) and replaces `docs/FREE_CLOUD_EMULATOR_SETUP.md` with a migration note pointing to Local Android Execution.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.80.0`
- **Version code:** `92`
- **Release tag:** `v1.80.0`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.80.0 (Local Execution Batch 18)
- **Legacy Remote Emulator Retired (Owner-Directed):** Removed `server/emulator/`, `src/features/emulator/`, `LiveEmulatorPanel.tsx`, `EmulatorLogcatDrawer.tsx`, `EmulatorInstallCaptureBar.tsx`, `docs/LIVE_EMULATOR_OPERATOR_GUIDE.md`, and emulator-only tests (`batch1EmulatorContracts.test.ts` through `batch8DockerStartupFix.test.ts`).
- **Capability & UI Cleanup:** Removed `external-emulator` host runtime coupling from `previewCapabilities.ts`, `previewEngine.ts`, `ActualPreviewScreen.tsx`, `PreviewLabScreen.tsx`, and `WorkspaceScreen.tsx`. REA now cleanly targets Local Android Execution on-device or honest Browser Sandbox mode.
- **Migration Documentation:** Replaced `docs/FREE_CLOUD_EMULATOR_SETUP.md` with a migration note pointing to `docs/LOCAL_ANDROID_EXECUTION_GUIDE.md`, `docs/SHIZUKU_INTEGRATION.md`, `docs/LOCAL_EXECUTION_SECURITY.md`, and `docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md`.
- **Previously Included (`v1.79.0`–`v1.33.0`):** Documentation, security spec, Android 12–16 matrix & CI hardening (`v1.79.0`); Settings "Advanced Android Access" (`v1.78.0`); Local Execution UI screen & 10 components (`v1.77.0`); diagnostics & resource policy upgrade (`v1.76.0`); Kotlin `ReaScreenCapturePlugin` & MediaProjection service (`v1.75.0`); Kotlin `ReaAccessibilityService` & XML config (`v1.74.0`); target-app binding & plugin lifecycle alignment (`v1.73.0`); `ReaPackageInstallerPlugin` & split APK hardening (`v1.72.0`); Kotlin Shizuku safe operation registry & bounded logcat (`v1.71.0`); Kotlin `ReaShizukuPlugin` lifecycle & UID identity (`v1.70.0`); plugin injector upgrade (`v1.69.0`); execution coordinator & consent gates (`v1.68.0`); capability resolver & preflight engine (`v1.67.0`); safe operation registry & provider contracts (`v1.66.0`); redaction & evidence provenance (`v1.65.0`); Local Execution session store & state machine (`v1.64.0`); contracts & error model (`v1.63.0`).

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Batch 18 retirement was completed on explicit owner direction prior to hardware acceptance; physical Android 12–16 testing in `docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md` remains required before public release promotion.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

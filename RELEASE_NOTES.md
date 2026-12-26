# REA v1.81.0 — Kotlin Compile Fix (`:app:compileDebugKotlin`)

Fixes Kotlin nullability mismatches and nullable `JSObject.put` / `Notification.Action.Builder` interop issues under Capacitor 9.1.1 / Gradle 9.8.2 / Kotlin 2.x.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.81.0`
- **Version code:** `93`
- **Release tag:** `v1.81.0`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.81.0 (CI Kotlin Compile Fix)
- **Capacitor 9 `@Nullable JSObject.getString()` Fix:** Added explicit non-null Elvis fallbacks on all 13 `status.getString(...)` / `payload.getString(...)` calls in `ReaShizukuPlugin.kt` (fixing strict Kotlin `String?` vs `String` argument type mismatches).
- **Null-Safety & Overload Hardening:** Made `ai.applicationInfo?.flags` null-safe in `ReaShizukuPlugin.kt`, disambiguated `Notification.Action.Builder(null as Icon?, ...)` in `ReaScreenCaptureService.kt`, and used `JSObject.NULL` for nullable `put(...)` values in `ReaPackageInstallerPlugin.kt` and `ReaInstalledAppsPlugin.kt`.
- **Previously Included (`v1.80.0`–`v1.33.0`):** Remote emulator retirement (`v1.80.0`); documentation, security spec, Android 12–16 matrix & CI hardening (`v1.79.0`); Settings "Advanced Android Access" (`v1.78.0`); Local Execution UI screen & 10 components (`v1.77.0`); diagnostics & resource policy upgrade (`v1.76.0`); Kotlin `ReaScreenCapturePlugin` & MediaProjection service (`v1.75.0`); Kotlin `ReaAccessibilityService` & XML config (`v1.74.0`); target-app binding & plugin lifecycle alignment (`v1.73.0`); `ReaPackageInstallerPlugin` & split APK hardening (`v1.72.0`); Kotlin Shizuku safe operation registry & bounded logcat (`v1.71.0`); Kotlin `ReaShizukuPlugin` lifecycle & UID identity (`v1.70.0`); plugin injector upgrade (`v1.69.0`); execution coordinator & consent gates (`v1.68.0`); capability resolver & preflight engine (`v1.67.0`); safe operation registry & provider contracts (`v1.66.0`); redaction & evidence provenance (`v1.65.0`); Local Execution session store & state machine (`v1.64.0`); contracts & error model (`v1.63.0`).

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Batch 18 retirement was completed on explicit owner direction prior to hardware acceptance; physical Android 12–16 testing in `docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md` remains required before public release promotion.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

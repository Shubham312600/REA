# REA v1.54.1 — Android AGP 9 `compileSdk` & Plugin Validation Build Fix

Hardens Capacitor 9 / AGP 9 Android project injection (`scripts/inject-android-plugins.mjs`) so `android/app/build.gradle` always declares an explicit numeric `compileSdk` without relying on fragile `ext` lookups or breaking legacy flags, and fixes shorthand activity validation in `ReaPackageInstallerPlugin.kt`.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.54.1`
- **Version code:** `66`
- **Release tag:** `v1.54.1`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.54.1 (Android Build Fix)
- **AGP 9 / Gradle 9.8.2 `compileSdk` Hardening (`scripts/inject-android-plugins.mjs`):** Expands AGP detection (`classpath`, `plugins {}`, and Gradle 9 wrapper), strips Groovy comments before checking numeric `compileSdk`, resolves `compileSdk` from `variables.gradle`, ternary expressions, or `@capacitor/android/capacitor/build.gradle` fallback, sanitizes breaking AGP 9 `gradle.properties` flags (`android.builtInKotlin=false`, `android.sdk.defaultTargetSdkToCompileSdkIfUnset=false`, `android.newDsl=false`), and fails fast if `android/app/build.gradle` lacks an explicit numeric `compileSdk`.
- **Shorthand Activity Validation Fix (`ReaPackageInstallerPlugin.kt`):** Allows optional leading-dot activity names (e.g., `.MainActivity`) in `launchInstalledPackage` validation to match the existing prefix-resolution logic.
- **Previously Included (`v1.54.0`–`v1.33.0`):** Full Live Preview Repair Batches 1–7 (`src/engines/batch7LivePreviewFinalCorpus.test.ts`, `docs/implementation/REA_LIVE_PREVIEW_REPAIR_DELIVERY_REPORT.md`); split/resizable workspace & rebuild guardrails (`v1.53.0`); working-copy live editing overlay & incremental subtree IR (`v1.52.0`); declarative renderer registry & ConstraintLayout diagnostics (`v1.51.0`); 10-stage extraction diagnostics & distinct zero-node states (`v1.50.1`); unified `PreviewCapabilities` (`v1.49.0`).

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

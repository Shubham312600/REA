# REA v1.32.1 — Android AGP 9 Build Fix & Final Release

Fixes the Android CI debug APK build failure on Capacitor 9.1.1 (AGP 9.4.1 / Gradle 9.8.2) by updating `scripts/inject-android-plugins.mjs` for built-in Kotlin support and explicit `compileSdk` resolution.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.32.1`
- **Version code:** `39`
- **Release tag:** `v1.32.1`
- **APK:** Signed release build (`app-release.apk`, produced by CI when signing secrets are configured)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's Fixed in v1.32.1
- **AGP 9.4.1 / Capacitor 9.1.1 Compatibility (`scripts/inject-android-plugins.mjs`):** Uses AGP 9's built-in Kotlin instead of injecting legacy `kotlin-gradle-plugin` / `kotlin-android` / removed `android.kotlinOptions`, uses the top-level `kotlin { compilerOptions { jvmTarget.set(...) } }` DSL, and explicitly writes `compileSdk` from `android/variables.gradle` into `android/app/build.gradle`.
- **Previously Included (Batch 8, `1.32.0`):** Isolated host rebuild client contract and spec (`src/engines/hostRebuildClient.ts`, `docs/HOST_REBUILD_SERVICE_SPEC.md`), Privacy & Data Handling and Help & Troubleshooting in Settings, updated release checklist, and final delivery report.

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

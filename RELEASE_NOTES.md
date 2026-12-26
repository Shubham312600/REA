# REA v1.62.0 — Docker Startup Fix & Package Auto-Detection (Live Emulator Batch 8)

Fixes gateway container startup under `read_only: true` and Node 22 TypeScript module resolution, and adds post-install package name auto-detection for custom APK uploads.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.62.0`
- **Version code:** `74`
- **Release tag:** `v1.62.0`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.62.0 (Live Emulator Batch 8)
- **Gateway Dockerfile Startup Fix (`server/emulator/Dockerfile`):** Installs `tsx@4` globally alongside `android-tools` so extensionless relative TypeScript imports resolve cleanly on startup (`CMD ["tsx", "server/emulator/gatewayServer.ts"]`), while staying non-root (`USER node`).
- **Writable `adb` Home Under `read_only: true` (`Dockerfile`, `docker-compose.yml`):** Sets `HOME=/tmp` and `ANDROID_USER_HOME=/tmp/.android` so `adb` stores its local key/socket cleanly inside the writable `/tmp` tmpfs.
- **Package Auto-Detection (`server/emulator/adbAdapter.ts`):** Adds `detectInstalledPackageDiff` using `pm list packages -3` before and after `adb install` so custom APK uploads without a project hint launch automatically.
- **Previously Included (`v1.61.0`–`v1.33.0`):** Real ADB adapter & Oracle Free ARM64 Caddy TLS guide (`v1.61.0`); hardening, audit & delivery report (`v1.60.0`); Auto-Install, Rebuild Hook & Capture (`v1.59.0`); Live Logcat & Crash Grouping (`v1.58.0`); Live Device Viewport & Input Controls (`v1.57.0`); Docker Compose & Gateway (`v1.56.0`); Live Emulator Contracts (`v1.55.0`); AGP 9 hardening (`v1.54.1`); Live Preview Repair Batches 1–7 (`v1.54.0`).

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

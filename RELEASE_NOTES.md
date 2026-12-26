# REA v1.61.0 — Real ADB Adapter & Free Cloud ARM64 Setup (Live Emulator Batch 7)

Adds a real `execFile`-safe ADB backend adapter with live PNG frame streaming and threadtime logcat tailing, installs `android-tools` inside the gateway Dockerfile, adds an optional Caddy automatic HTTPS/WSS Compose profile, and ships a step-by-step free-tier Oracle Cloud Always Free ARM64 setup guide for solo zero-PC live emulator hosting.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.61.0`
- **Version code:** `73`
- **Release tag:** `v1.61.0`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.61.0 (Live Emulator Batch 7)
- **Real ADB Backend Adapter (`server/emulator/adbAdapter.ts`):** Uses `execFile` and `spawn` with strict allowlisted argument arrays (zero shell invocation), validates `host:port` targets, sanitizes `input text`, installs APKs via self-cleaning temp files, launches packages, forwards taps/scrolls/buttons/rotation, tails `logcat -v threadtime`, captures PNG screenshots, and streams low-bandwidth `VIDEO_FRAME` payloads (default 350ms ≈ 3 FPS for free cloud CPU & mobile data).
- **Gateway & Docker Wiring (`server/emulator/gatewayServer.ts`, `Dockerfile`, `docker-compose.yml`):** Auto-attaches the ADB adapter when `EMULATOR_ADB_ENABLE=true`, pushes live frames over the WS `stream` channel, installs `android-tools` while staying non-root, and adds an optional `tls` Caddy profile (`Caddyfile.example`).
- **Free Cloud Setup Guide (`docs/FREE_CLOUD_EMULATOR_SETUP.md`):** Step-by-step guide for hosting Redroid natively on Oracle Cloud Always Free ARM64 with DuckDNS + Caddy HTTPS/WSS so solo users need zero PC/laptop running.
- **Previously Included (`v1.60.0`–`v1.33.0`):** Hardening, audit & delivery report (`v1.60.0`); Auto-Install, Rebuild Hook & Capture (`v1.59.0`); Live Logcat & Crash Grouping (`v1.58.0`); Live Device Viewport & Input Controls (`v1.57.0`); Docker Compose & Gateway (`v1.56.0`); Live Emulator Contracts (`v1.55.0`); AGP 9 hardening (`v1.54.1`); Live Preview Repair Batches 1–7 (`v1.54.0`).

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

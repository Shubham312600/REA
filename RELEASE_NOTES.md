# REA v1.60.0 — Live Emulator Hardening, Operator Guide & Delivery Report (Live Emulator Batch 6)

Completes all 6 batches of the Embedded Live Android Emulator Stream roadmap with gateway cryptographic/CORS hardening, Docker resource/log rotation caps, a self-hosted TLS/reverse-proxy operator guide, a comprehensive security audit suite, and the final truthful delivery report.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.60.0`
- **Version code:** `72`
- **Release tag:** `v1.60.0`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.60.0 (Live Emulator Batch 6)
- **Gateway & Docker Hardening (`server/emulator/`):** Fixed-length SHA-256 `timingSafeEqual` Bearer token verification (eliminating length timing leaks), strict wildcard CORS rejection at both helper and server startup, `pids_limit` caps, and rotating JSON log limits (`max-size`/`max-file`) across all Compose profiles.
- **Operator Guide & Delivery Report:** Added `docs/LIVE_EMULATOR_OPERATOR_GUIDE.md` (Redroid/QEMU setup, Caddy/nginx HTTPS+WSS configs, air-gapped networking, token rotation, troubleshooting) and `docs/implementation/REA_LIVE_EMULATOR_DELIVERY_REPORT.md` (clearly separating workspace-verified deliverables from pending external host checks).
- **Security Audit Suite (`src/engines/batch6EmulatorHardening.test.ts`):** Verifies constant-time auth, wildcard CORS blocking, idle/lifetime session auto-expiry, cross-owner isolation, Compose hardening, and zero browser token storage across all 9 emulator modules.
- **Previously Included (`v1.59.0`–`v1.33.0`):** Auto-Install, Rebuild Hook & Screen/Video Capture (`v1.59.0`); Live Logcat, Crash Detection & Exception Grouping (`v1.58.0`); Live Device Viewport & Remote Input Controls (`v1.57.0`); Docker Compose stack & HTTP/WS gateway (`v1.56.0`); Live Emulator Batch 1 contracts (`v1.55.0`); AGP 9 / Gradle 9.8.2 hardening (`v1.54.1`); Live Preview Repair Batches 1–7 (`v1.54.0`).

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

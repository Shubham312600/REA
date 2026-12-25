# REA v1.32.0 — Final Polish, Host Rebuild Contract & Delivery Report (Batch 8)

Completes the final planned batch (`Batches 0–8`) by adding the optional isolated host rebuild client contract and specification, user-facing Privacy & Data Handling and Help & Troubleshooting sections in Settings, an updated production release checklist, and the final honest Master Plan delivery report.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.32.0`
- **Version code:** `38`
- **Release tag:** `v1.32.0`
- **APK:** Signed release build (`app-release.apk`, produced by CI when signing secrets are configured)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in Batch 8 (Final Batch)
- **Isolated Host Rebuild Client Contract (`src/engines/hostRebuildClient.ts` & `docs/HOST_REBUILD_SERVICE_SPEC.md`):** Fail-closed HTTP client adapter implementing `RebuildToolchainAdapter` for an optional user-hosted build service (HTTPS or loopback-only HTTP, no embedded credentials, strict payload caps, explicit timeouts, signing-profile secret hygiene, ephemeral token redaction, and zero silent fallback).
- **Settings Privacy & Help (`src/screens/SettingsScreen.tsx`):** Added concise **Privacy & Data Handling** summary (local-only storage, zero background telemetry, automatic redaction, immutable originals) and collapsible **Help & Troubleshooting** guidance.
- **Updated Release Checklist & Final Delivery Report:** Updated `docs/RELEASE_CHECKLIST.md` to `1.32.0` (`versionCode: 38`) and added `docs/implementation/BATCH_8_FINAL_DELIVERY_REPORT.md` documenting exact verified status vs remaining owner-side hardware/CI tasks.

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

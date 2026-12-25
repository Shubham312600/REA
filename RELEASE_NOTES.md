# REA v1.42.3 — `apksigner` Certificate Digest Extraction Fix

Fixes the `Verify signed APK, certificate fingerprint, and generate checksum + manifest` step failure in `.github/workflows/android-apk.yml` and `.github/workflows/android-candidate.yml` where newer Android `apksigner` outputs `V2 Signer: certificate SHA-256 digest:` instead of `Signer #1 certificate SHA-256 digest:`.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.42.3`
- **Version code:** `52`
- **Release tag:** `v1.42.3`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.42.3 (`apksigner` Compatibility Fix)
- **Certificate SHA-256 parsing (`android-apk.yml`, `android-candidate.yml`):** Matches both legacy `Signer #1` and modern `V1/V2/V3 Signer:` `apksigner` lines without matching `public key SHA-256 digest:`, and fails with a clear diagnostic message if extraction fails.
- **Previously Included (v1.42.2–v1.33.0):** Owner-confirmed `main`-push immutable auto-release (`v1.42.2`); workflow `tags-ignore` syntax fix (`v1.42.1`); Phase 10 device acceptance docs, final delivery report & mobile quick-action fix (`v1.42.0`); Phases 1–9 capability probes, SAF staging, PackageInstaller lifecycle, runtime evidence provenance, hostile-file safety, separated workflows, Installed Apps Manager, isolated rebuild reference, Authorized Companion protocol, SQLite `LOAD_EXTENSION` guard & Test Lab isolation.

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

# REA v1.42.2 — Automatic Release Publishing on `main` (Owner-Confirmed)

Re-enables automatic signed APK publishing to GitHub Releases on pushes to `main` (explicitly confirmed by the repository owner), while preserving strict version parity, signing-certificate checks, checksum verification, secret cleanup, and immutable non-overwriting releases.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.42.2`
- **Version code:** `51`
- **Release tag:** `v1.42.2`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.42.2 (Release Workflow Update)
- **Auto-publish on `main` (`.github/workflows/android-apk.yml`):** Restores `branches: [main]` alongside stable `tags: ['v[0-9]*.[0-9]*.[0-9]*', '!v*-*']`, derives `v<package.json version>` on `main` pushes, and skips duplicate release publishes cleanly without overwriting existing tags (no `--clobber`).
- **Previously Included (v1.42.1–v1.33.0):** Workflow `tags-ignore` syntax fix (`v1.42.1`); Phase 10 device acceptance docs, final delivery report & mobile quick-action fix (`v1.42.0`); Phases 1–9 capability probes, SAF staging, PackageInstaller lifecycle, runtime evidence provenance, hostile-file safety, separated workflows, Installed Apps Manager, isolated rebuild reference, Authorized Companion protocol, SQLite `LOAD_EXTENSION` guard & Test Lab isolation.

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

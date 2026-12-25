# REA v1.42.1 — Android Release Workflow Trigger Fix

Fixes the GitHub Actions workflow validation failure in `.github/workflows/android-apk.yml` caused by combining mutually exclusive `tags` and `tags-ignore` filters under `on.push`.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.42.1`
- **Version code:** `50`
- **Release tag:** `v1.42.1`
- **APK:** Signed release build (`app-release.apk`, produced by CI on protected version tags when signing secrets are configured)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.42.1 (CI/Release Workflow Fix)
- **Fixed `.github/workflows/android-apk.yml`:** Replaced mutually exclusive `tags` + `tags-ignore` with a valid negation filter (`!v*-*`) inside `tags:`, added a `!contains(github.ref_name, '-')` defense-in-depth guard on `build-signed`, and added `chmod +x ./gradlew` in both signed workflows.
- **Regression Test (`src/engines/releaseSafety.test.ts`):** Added explicit assertions preventing `tags`/`tags-ignore` and `branches`/`branches-ignore` combinations in any workflow file.
- **Previously Included (v1.42.0–v1.33.0):** Phase 10 device acceptance docs, final delivery report & mobile quick-action fix; Phase 9 Authorized Companion protocol, SQLite `LOAD_EXTENSION` guard & Test Lab isolation; Phase 8 isolated rebuild service reference & client hash verification; Phase 7 Installed Apps Manager & unified findings/reports; Phase 6 separated CI/candidate/release workflows; Phase 5 hostile-file safety; Phase 4 runtime evidence provenance; Phase 3 PackageInstaller lifecycle; Phase 2 SAF staging & journal recovery; Phase 1 plugin health probes.

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

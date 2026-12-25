# REA v1.49.0 — Unified Host Capability Service & Standardized Virtualization Gate

Fixes the contradictory `Active Host: Native Android Capacitor Bridge` vs `BROWSER RUNTIME` / `Browser Guard` labels across Actual App Preview, Pre-Launch Compatibility Checks, Preview Lab, and Workspace by routing every screen through one authoritative `derivePreviewCapabilities()` contract.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.49.0`
- **Version code:** `59`
- **Release tag:** `v1.49.0`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.49.0 (Live Preview Repair Batch 2)
- **Single Authoritative Capability Contract (`src/core/providers/previewCapabilities.ts`):** Added `derivePreviewCapabilities(handshake, pluginHealth)` deriving `hostRuntime`, `hostLabel`, `hostStatusBadge`, install/split/launch flags, live Android API/ABI metadata, verified plugin counts, and limitations from one live source of truth.
- **Fixed Contradictory Compatibility Checks (`src/engines/previewEngine.ts`):** `buildCompatibilityReport()` now accepts live `PreviewCapabilities`, returning `OBSERVED_DEVICE` host/SDK/ABI checks on real Android devices (catching real SDK/ABI mismatches as `BLOCKING`) while staying `BLOCKING` / `BROWSER_RUNTIME` in browsers.
- **Unified Screens:** Wired `ActualPreviewScreen.tsx`, `PreviewLabScreen.tsx`, and `WorkspaceScreen.tsx` onto `derivePreviewCapabilities()` and removed the hardcoded `'Browser Guard'` label.
- **Standardized Strategy B Virtualization Gate:** Replaced ad-hoc labels with typed statuses (`UNSUPPORTED_ON_THIS_HOST`, `NOT_EMBEDDED`, `OS_RESTRICTED`) carrying explicit `evidence`, `reason`, and `nextAction` metadata while keeping all unverified container engines blocked.
- **Previously Included (v1.48.0–v1.33.0):** Dual Preview Batch 7 delivery report & 12-fixture matrix (`v1.48.0`); Batch 6 error catalog & Chromium audit fixes (`v1.47.0`); Batch 5 Actual Execution fixes C/D/E & safe launch (`v1.46.0`); Unified Preview Lab (`v1.45.0`); Reconstructed Preview Engine v2 (`v1.44.0`); Decompiler class-list fix & `aapt2` ARSC decoding (`v1.43.0`).

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

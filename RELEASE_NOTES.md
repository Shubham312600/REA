# REA v1.78.0 — Settings "Advanced Android Access" Section (Local Execution Batch 16)

Adds the **Advanced Android Access** section (`src/components/localExecution/AdvancedAndroidAccessSection.tsx`) to **Settings** with least-privilege execution-mode selection, explicit Root confirmation gating, honest browser-sandbox status, capability boundaries, and direct navigation to the Local Execution screen.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.78.0`
- **Version code:** `90`
- **Release tag:** `v1.78.0`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's New in v1.78.0 (Local Execution Batch 16)
- **Settings "Advanced Android Access" (`src/components/localExecution/AdvancedAndroidAccessSection.tsx`):** Single-elevation dual-theme Settings section displaying host environment (`Browser Sandbox (Unavailable)` vs. `Android Native Host`), preferred execution mode selector (`Standard`, `Shizuku ADB`, `Shizuku Root` gated behind `ConsentConfirmationDialog` phrase match), capability boundary summary (Shizuku zero-shell, Accessibility `BLOCKED_CONSENT_PACKAGES` count, MediaProjection duration/byte caps, disabled-by-default destructive actions), **Reset to Standard**, and **Open Local Execution**.
- **Responsive Dual-Theme Chromium Audit:** Verified Settings and Advanced Android Access across `1440×900` desktop and `390×844` mobile in both Light and Dark themes with zero console errors or horizontal overflow.
- **Previously Included (`v1.77.0`–`v1.33.0`):** Local Execution UI screen & 10 components (`v1.77.0`); diagnostics & resource policy upgrade (`v1.76.0`); Kotlin `ReaScreenCapturePlugin` & MediaProjection service (`v1.75.0`); Kotlin `ReaAccessibilityService` & XML config (`v1.74.0`); target-app binding & plugin lifecycle alignment (`v1.73.0`); `ReaPackageInstallerPlugin` & split APK hardening (`v1.72.0`); Kotlin Shizuku safe operation registry & bounded logcat (`v1.71.0`); Kotlin `ReaShizukuPlugin` lifecycle & UID identity (`v1.70.0`); plugin injector upgrade (`v1.69.0`); execution coordinator & consent gates (`v1.68.0`); capability resolver & preflight engine (`v1.67.0`); safe operation registry & provider contracts (`v1.66.0`); redaction & evidence provenance (`v1.65.0`); Local Execution session store & state machine (`v1.64.0`); contracts & error model (`v1.63.0`); Docker startup fix & package auto-detection (`v1.62.0`); real ADB adapter & Oracle Free ARM64 Caddy TLS guide (`v1.61.0`); hardening, audit & delivery report (`v1.60.0`); Auto-Install, Rebuild Hook & Capture (`v1.59.0`); Live Logcat & Crash Grouping (`v1.58.0`); Live Device Viewport & Input Controls (`v1.57.0`); Docker Compose & Gateway (`v1.56.0`); Live Emulator Contracts (`v1.55.0`).

## Previously Included (Batches 0–7)
- Offline-first static inspection (`.apk`/`.apks`/`.xapk`), ZIP integrity audit, binary XML/ARSC/DEX/Smali decoding, Code Explorer, Call Graph, Code Editor, Live Update planning, APK Compare & duplicate detection, ELF/Network/SQLite/SARIF 2.1.0 security tooling, Testing Lab (14 `TEST_FIXTURE` checks), crash diagnostics, code-split lazy loading, keyboard accessibility, and 6 staged native Kotlin Capacitor plugins with idempotent CI injection and TypeScript startup handshake.

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/plugins/` are source-staged and unit-tested for injection/hygiene, **not yet compiled or tested on a physical Android device** inside this browser-only container. CI compilation runs in `.github/workflows/android-apk.yml`.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

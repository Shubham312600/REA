# REA v1.30.0 — Browser-Verified Static Workstation Release

Consolidated release covering Batches 0–6 of the REA (APK Inspector Studio) Master Implementation & Reliability Plan.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.30.0`
- **Version code:** `36`
- **Release tag:** `v1.30.0`
- **APK:** Signed release build (`app-release.apk`, produced by CI when signing secrets are configured)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or run the web workstation locally.

## What's Included (Batches 0–6)
- **Batch 0 — Truthfulness & Accessibility:** Replaced stale Kotlin documentation references with live architecture docs, standardized Light/Dark/System theme with pre-paint anti-flash loading, and added clear platform capability badges.
- **Batch 1 — Data Integrity & Import Hardening:** Strict ZIP structure inspection (`archiveIntegrityEngine.ts`), truncated/corrupt archive detection, zip-bomb/traversal/duplicate-entry defenses, and safer storage error handling.
- **Batch 2 — Static Analysis Hardening & Preview Export:** Improved binary XML/ARSC decoding, pure-TypeScript DEX/Smali disassembly, and reconstructed UI preview export (`previewExport.ts`).
- **Batch 3 — APK Comparison & Duplicate Detection:** Side-by-side comparison screen (`ApkCompareScreen.tsx`, `apkCompareEngine.ts`) with SHA-256 duplicate detection and diff summaries across permissions, components, DEX classes, and native libraries.
- **Batch 4 — Advanced Inspection Upgrades:** ELF Build-ID/GNU properties/RPATH/RUNPATH/relocations & hardening risks, 2 MB native library caching fix, network pin-expiry/WebSocket/basic-auth/debug-overrides inspection, SQLite header/WAL/SHM/schema/read-only query runner, and SARIF 2.1.0 security export.
- **Batch 5 — Automated Testing Lab & Crash Diagnostics:** Global React error boundary, typed error catalog with secret redaction, Diagnostic Bundle v1.1 export, Storage & Cache breakdown with derived-cache clearing, and a 14-check in-memory `TEST_FIXTURE` Testing Lab.
- **Batch 6 — Performance, Accessibility & Release Readiness:** Code-split lazy loading for 13 secondary routes, keyboard skip-to-main-content link, crisp global `:focus-visible` outlines, roving `tabindex` with arrow/Home/End keyboard navigation for Diagnostics tabs, updated architecture/release docs, and automated release-readiness verification checks.

## Notes & Known Limitations
- Browser and WebView editions store project data locally only (IndexedDB / `localStorage`, no cloud sync). Export important reports and backups regularly.
- Automated Testing Lab checks execute against deterministic `TEST_FIXTURE` data only; they verify REA engine logic and are not proof that an imported APK passed.
- Native `PackageInstaller` launching, persistent SAF directory grants, live external app hooking, root access, and in-app APK rebuild/signing remain unavailable in the WebView build (tracked as optional future native Batches 7–8 requiring Android SDK/physical device testing).

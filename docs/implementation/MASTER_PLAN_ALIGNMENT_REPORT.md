# Master Plan Alignment & Truth Report (`1.24.0` / `versionCode: 30`)

## 1. Branch & Commit Status
- Requested branch: `codex/general-ui-accessibility`
- Requested commit: `94aa52e`
- **Workspace reality:** No `.git` repository exists in this container, so commit `94aa52e` could not be inspected, checked out, or merged directly. General UI/accessibility improvements (ARIA landmarks, `aria-current`, `aria-pressed`, `aria-expanded`, Escape-key and backdrop dismissal on modals, `aria-label` on icon buttons, `role="status"` live region, focus-visible rings) were implemented directly alongside Phase 0 of the Master Plan.

## 2. Changes Applied in `1.24.0`
- `package.json` & `.github/workflows/ci.yml`: Bumped version to `1.24.0`, added standard `"test": "npx --yes tsx --test src/engines/*.test.ts"`, updated `"check"` to run `typecheck && test && build`, updated CI to call `npm run test`.
- `src/core/security.ts`, `src/engines/integrationPart16.test.ts`, `RELEASE_NOTES.md`, `docs/ANDROID_APK_BUILD_AND_SIGNING.md`: Synced version `1.24.0` / `versionCode: 30`.
- `docs/ARCHITECTURE.md`: Rewritten to match actual React 19 + Vite 6 + TypeScript + Capacitor 9.1.1 architecture (replaced outdated Kotlin/Compose/Room/DataStore doc).
- `src/core/models.ts` & `src/engines/previewEngine.ts`: Added `evidenceSource` and `limitation` to `CompatibilityCheckItem`; stopped reporting static manifest/ABI/launcher/multi-window checks as `PASS` without device verification.
- `src/screens/ActualPreviewScreen.tsx`: Replaced ambiguous `READY` badge on Strategy C with `STATIC ANALYSIS`; relabeled signing card as `APK Signing Block (Metadata Only)` + `UNVERIFIED`; added `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `aria-label`, Escape/backdrop dismissal, and focus-visible rings to Strategy B Feasibility Gate and Screenshot Lightbox modals.
- `src/screens/RuntimeMonitorScreen.tsx`: Renamed `SampleInstrumentedTarget`/`SampleCacheHelper` to `SandboxSelfTestTarget`/`SandboxSelfTestHelper`; defaulted runtime view to `PROVIDER NOT CONNECTED` / `UNAVAILABLE` with `0` observed target-APK events; gated simulated probes behind an explicit `Enable Sandbox Demo Mode` toggle with persistent warning banner; separated Observed, Sampled, and Self-Test (Local) counters; defaulted sandbox probe provenance to `SAMPLED`.
- `src/screens/ReconstructedPreviewScreen.tsx`: Clarified banner to `"Static reconstruction — not the original app running."`
- `src/components/WorkstationUI.tsx` & `src/App.tsx`: Added Escape/backdrop close on `ConfirmDialog`, accessible button semantics on `ErrorBanner`, `aria-expanded` on panel toggles, `aria-pressed` on `FilterChip`, `aria-label` on nav landmarks, `aria-current="page"` on active nav buttons, `role="status"`/`aria-live="polite"` on snackbar, and focus-visible outlines.
- `src/engines/phase0Truth.test.ts`: Added unit tests enforcing evidence source, limitation fields, and absence of unverified `PASS` statuses in compatibility checks.

## 3. Feature Status Matrix (Honest Classification)

| Feature | Status | Evidence Source | Notes / Remaining Work |
|---|---|---|---|
| APK / APKS / XAPK intake & validation | `IMPLEMENTED_LIMITED` | `STATIC_ANALYSIS` + unit tests | In-memory decompression; streaming worker import for huge APKs remains pending. |
| Binary XML, Manifest, ARSC & ELF | `IMPLEMENTED_LIMITED` | `STATIC_ANALYSIS` + unit tests | Differential testing vs external `aapt2`/`dexdump` corpus pending. |
| DEX parser & Smali/pseudocode | `IMPLEMENTED_LIMITED` | `STATIC_ANALYSIS` + unit tests | Reconstructed approximation only; never original source. |
| Code Explorer & Call Graph | `IMPLEMENTED_LIMITED` | `STATIC_ANALYSIS` + Worker tests | Static edges only; runtime correlation requires external provider. |
| Reconstructed UI Preview | `IMPLEMENTED_LIMITED` | `RECONSTRUCTED` | Banner states static reconstruction; watermarked export pending. |
| Actual App Preview (OS Install) | `BLOCKED_BY_PLATFORM` | `UNAVAILABLE` | Requires native Kotlin `ReaPackageInstallerPlugin` + physical Android device. |
| Virtual Android Environment (Strategy B) | `BLOCKED_BY_PLATFORM` | `UNAVAILABLE` | Assessed in feasibility modal; no fake emulator embedded. |
| Runtime Monitor | `IMPLEMENTED_LIMITED` | `UNAVAILABLE` (default) / `SAMPLED` (demo) | Live external APK hooking unavailable; authorized debug target plugin pending. |
| Code Editor (Working Copy) | `IMPLEMENTED_LIMITED` | `STATIC_ANALYSIS` + unit tests | Text/XML/Smali only; original APK immutable; binary formats read-only. |
| APK Rebuild & Signing Pipeline | `BLOCKED_BY_PLATFORM` | `UNAVAILABLE` | Fail-closed preflight only; requires isolated JVM/Android build host. |
| Native Android Bridge (Capacitor plugins) | `PARTIAL` | Contract tests only | Strict TS allowlist in `nativeBridge.ts`; Kotlin plugins not yet created. |
| Architecture Documentation | `IMPLEMENTED_AND_VERIFIED` | Live repo audit | Updated to match React/Vite/TS/Capacitor. |
| General UI & Modal Accessibility | `IMPLEMENTED_LIMITED` | Code + Chromium check | Needs screen-reader testing (TalkBack/VoiceOver) on real devices. |

## 4. Remaining Master Plan Phases
1. **Phase 1 (P0):** Streaming/worker ZIP import, central-directory/local-header cross-checks, full workspace integrity checker & recovery routine, fuzz tests.
2. **Phase 2 (P0):** Binary XML/ARSC/DEX differential tests, jumbo/payload edge-case coverage, screenshot export watermark on Reconstructed Preview.
3. **Phase 3 (P0):** Maintainable native Android Capacitor plugins (`ReaCapabilitiesPlugin`, `ReaDocumentPickerPlugin`, `ReaWorkspacePlugin`, `ReaDiagnosticsPlugin`).
4. **Phase 4 (P1):** `PackageInstaller` session API for APK/split install + PackageManager post-install verification on physical Android devices.
5. **Phase 5 (P1):** Authorized debuggable companion target protocol for real `OBSERVED_TARGET` runtime events.
6. **Phase 6 (P1):** Isolated external/host rebuild, `zipalign`, and `apksigner` cryptographic verification workflow.
7. **Phase 7–8 (P2):** APK compare/diff UI, SQLite/network/ELF deep inspection upgrades, regression lab, accessibility audit on real Android devices, and benchmarks (`50–250 MB` APKs).

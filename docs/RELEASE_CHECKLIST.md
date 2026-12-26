# Production Release Checklist — APK Inspector Studio / REA (`1.78.0`, `versionCode: 90`)

**Decision Rule:** Public production promotion decision remains **`NO-GO`** until every unchecked external/device gate below has verified evidence.

## Gate A — Repository Integrity
- [ ] Release branch created from intended `main` commit *(BLOCKED in container: no `.git` repository present; commit/tag from owner workstation)*
- [ ] Working tree and commit SHA recorded *(BLOCKED in container: no `.git` repository present)*
- [x] Version parity verified across `package.json`, `src/core/security.ts`, `src/engines/testingLabEngine.ts`, docs, and tests (`1.78.0` / `versionCode: 90`)
- [x] Authoritative frozen lockfile enforced (`bun.lock` across `ci.yml`, `android-candidate.yml`, and `android-apk.yml`)
- [x] No secrets, private keys, or test credentials in source (`src/`, `native/android/plugins/`, and `index.html` scanned)

## Gate B — Engineering Quality
- [x] `npm run typecheck` passes (`tsc --noEmit`, 0 errors)
- [x] `npm run lint` passes (`tsc --noEmit`, 0 errors)
- [x] Unit & integration tests pass (`npm run test` — **347/347** across **73 suites**)
- [x] Browser smoke tests pass in headless Chromium (`1440×900` & `390×844`, 0 console errors/warnings)
- [x] Production build passes (`npm run build` / `vite build`, code-split lazy routes, `sourcemap: false`)
- [x] Idempotent Android plugin injection script (`scripts/inject-android-plugins.mjs`) verified via temp-dir test
- [ ] Remote GitHub Actions CI run compiling Kotlin Capacitor plugins (`.github/workflows/android-apk.yml`) *(no JDK/Gradle/Android SDK in container)*
- [ ] Remote CI run for web lint/test/build workflow (`.github/workflows/ci.yml`)

## Gate C — Security & Data Integrity
- [x] Malformed archive, traversal, duplicate-path, and expansion-ratio tests pass
- [x] Parser bounds checks pass (XML, DEX payloads, ELF, regex, search timeout)
- [x] Zero `dangerouslySetInnerHTML`, `eval`, `new Function`, `document.write`, `window.alert`, `window.open` across `src/`
- [x] Native bridge allowlist blocks shell execution, arbitrary FS paths, and untrusted origins (`src/core/nativeBridge.ts`)
- [x] Isolated host rebuild client enforces HTTPS/loopback-only URLs, secret-free signing profiles, payload caps, timeouts, and token redaction (`src/engines/hostRebuildClient.ts`)
- [x] Kotlin plugin hygiene verified (no `QUERY_ALL_PACKAGES`, `READ_LOGS`, or `MANAGE_EXTERNAL_STORAGE` in executable code)
- [x] Worker message validation and error recovery wired (`callGraphLayoutWorker.ts`)
- [x] Project cascade deletion wired across all 4 IndexedDB databases
- [x] Secret redaction verified in logs, runtime imports, checkpoints, diagnostic bundles, and security reports
- [ ] Automated dependency vulnerability scan (`npm audit` on owner machine / CI)

## Gate D — Product Behavior & Accessibility
- [x] Capability registry carries controlled `readinessStatus`, `platform`, `limitations`, and `evidence` on every entry
- [x] Out-of-scope browser-impossible capabilities (`cap_rebuild_sign_pipeline`, `cap_actual_preview`) truthfully marked `UNAVAILABLE` / `BLOCKED_BY_PLATFORM`
- [x] Zero fake runtime targets (`SampleInstrumentedTarget` / `SampleCacheHelper` absent); demo self-test defaults to `false`
- [x] Settings includes **Privacy & Data Handling** summary and collapsible **Help & Troubleshooting** section
- [x] Accessibility basics verified: skip-to-main link, global `:focus-visible`, `prefers-reduced-motion`, roving `tabIndex` keyboard tabs in Diagnostics
- [x] Light, Dark, and System theme selector works with pre-paint anti-flash script

## Gate E — External Device & Deployment Verification
- [ ] Production web build deployed to staging URL & smoke-tested
- [ ] Verified on at least two browser engines (Firefox/Safari/Edge alongside Chromium)
- [ ] Signed Android APK built via GitHub Actions and installed on a physical Android device
- [ ] Physical device verification of SAF picker, workspace storage, `PackageInstaller` session prompt, installed-app query visibility, and back/rotation/safe-area behavior
- [ ] Real `> 50 MB` APK fixture profiling on physical device
- [ ] Optional external host rebuild service deployed & end-to-end tested (only if user enables APK rebuild/signing)

## Rollback Plan
1. Keep the prior static build artifact (`1.31.0`) and signed Android release APK archived prior to promotion.
2. On regression, revert hosting deployment to the prior static artifact; Android users cannot downgrade `versionCode` in place so publish a forward fix with an incremented `versionCode`.
3. IndexedDB schemas remain backward-compatible so existing browser-local project data remains readable without destructive migration.

## Current Release Decision: **`NO-GO`** (Browser Workstation Complete & Verified; External CI / Device Gates Pending)
All in-container deliverables through **Local Android Execution Batches 0–16 (Baseline, Contracts & Error Model, Redaction & Evidence Provenance, Session Store & State Machine, Safe Operation Registry & Provider Contracts, Capability Resolver & Preflight Engine, Execution Coordinator & Consent Gates, Reproducible Native Plugin Injector Upgrade, Kotlin `ReaShizukuPlugin` Lifecycle & UID Identity, Kotlin Shizuku Safe Operation Registry & Bounded Logcat, `ReaPackageInstallerPlugin` & Split APK Hardening, Target-App Binding & `ReaInstalledAppsPlugin` / `ReaCapabilitiesPlugin` Lifecycle, Kotlin `ReaAccessibilityService` & XML Config, Kotlin `ReaScreenCapturePlugin` & MediaProjection Foreground Service, Diagnostics & Resource Policy Upgrade, Local Execution UI Screen & 10 Components, Settings "Advanced Android Access" Section)** pass for **`1.78.0` (`versionCode: 90`)**. Public production promotion remains **`NO-GO`** until remaining external gates (git commit/tag, remote CI Kotlin compilation & Shizuku Maven resolution, dependency audit, multi-browser matrix, optional host rebuild worker deployment, live Companion agent, and physical Android 12–16 device testing of Standard, Shizuku ADB/Root, Accessibility, and MediaProjection modes) are completed.

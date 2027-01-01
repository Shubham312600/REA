# Production Release Checklist — APK Inspector Studio / REA (`2.1.47`, `versionCode: 274`)

**Decision Rule:** Public production promotion decision remains **`NO-GO`** until every unchecked external/device gate below has verified evidence.

## Gate A — Repository Integrity
- [ ] Release branch created from intended `main` commit *(BLOCKED in container: no `.git` repository present; commit/tag from owner workstation)*
- [ ] Working tree and commit SHA recorded *(BLOCKED in container: no `.git` repository present)*
- [x] Version parity verified across `package.json`, `src/core/security.ts`, `src/engines/testingLabEngine.ts`, docs, and tests (`2.1.47` / `versionCode: 274`)
- [x] Authoritative frozen lockfile enforced (`package-lock.json` via `npm ci` across `ci.yml`, `android-candidate.yml`, `android-apk.yml`, `render.yaml`, and `server/rebuild/Dockerfile`)
- [x] No secrets, private keys, or test credentials in source (`src/`, `native/android/plugins/`, and `index.html` scanned)

## Gate B — Engineering Quality
- [x] `npm run typecheck` passes (`tsc --noEmit`, 0 errors)
- [x] `npm run lint` passes (`tsc --noEmit`, 0 errors)
- [x] Unit & integration tests pass (`npm run test` — **806/806 passed across 199 suites**)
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
- [x] Worker message validation and error recovery wired (`callGraphLayoutWorker.ts`, `decompilerWorker.ts`, `extractionWorker.ts`)
- [x] Project cascade deletion wired across all 4 IndexedDB databases
- [x] Secret redaction verified in logs, runtime imports, checkpoints, diagnostic bundles, and security reports
- [x] Production runtime dependency audit (`npm audit --omit=dev` passed with 0 vulnerabilities against `package-lock.json`; dev-only advisories in `@capacitor/cli` `tar` and `drizzle-kit`/`esbuild` tracked separately)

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
All in-container deliverables through **Local Android Execution Batches 0–18 (including Batch 18 owner-directed Remote Emulator Retirement)**, **REA Spec Batches 1–10**, **Autonomous APK Build Pipeline Batches 1–15**, and **Mobile-First Hardening Batches 1–4 (npm `package-lock.json` standardization, `REA_FF_*` parity, method-preserving multidex host & on-device APK packagers, `aapt2 link` overlay, JDK 21 + `smali 3.0.10` pinned SHA-256 Dockerfile, dual `AndroidKeyStore`/PKCS12-JKS keystore management, chunked snapshot readback/listing, native `runBuildPlan()` bridge wiring, and paginated/chunked >2 MiB Smali hydration)** pass for **`2.1.47` (`versionCode: 274`)**. Public production promotion remains **`NO-GO`** until remaining hardening batches (Batches 5–9) and external gates (git commit/tag `v2.1.47`, remote CI Kotlin compilation & Shizuku `13.1.5` Maven resolution, AOSP AAPT2 NDK build, multi-browser matrix, optional host rebuild worker deployment, Firebase Android SHA-1/SHA-256 registration, and physical Android 12–16 device testing) are completed.

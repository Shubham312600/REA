# APK Inspector Studio (REA) — Mobile-First Real-Integration Implementation Plan

Transform APK Inspector Studio into a fully real, mobile-first Android APK inspection, decompilation, editing, rebuilding, signing, and multi-agent AI workstation across **9 strictly gated batches (`v2.1.39` → `v2.1.47`, `versionCode 266` → `274`)**. No batch may start until the previous batch passes every automated check, uses zero fake or dummy data, and atomically bumps both app version name and version code with full parity.

### User Review & Critical Decisions

> [!IMPORTANT]
> All four architectural choices below are confirmed and govern every batch in this plan. Additionally, a **hard batch gate** applies throughout: if any requirement inside a batch is incomplete or fails verification, execution pauses on that batch rather than skipping ahead.

- **Confirmed Decision 1 (On-Device Signing Keys):** Support **both** hardware-backed AndroidKeyStore keypair generation (with alias listing) and user-imported PKCS12/JKS keystore files. Signing passwords stay strictly in memory for a single signing call and are never saved or logged.
- **Confirmed Decision 2 (Resource Compilation / AAPT2):** Ship a real NDK/CMake CI recipe to build ABI-matched `librea_aapt2.so` (`arm64-v8a`, `armeabi-v7a`, `x86_64`) with a staged `android.jar` framework fixture, paired with strict fail-closed runtime self-tests and authenticated remote host worker fallback whenever prebuilt AOSP libraries are not present.
- **Confirmed Decision 3 (Real-Only UI & Engines):** Remove demo toggles, static placeholder widgets, sample fallback code, and fake credential literals from runtime UI. Every unbacked or unavailable native feature must display an honest empty or unavailable state.
- **Confirmed Decision 4 (Single Package Manager):** Standardize on **npm** with a single committed `package-lock.json` across the AI Studio workspace, GitHub Actions CI, Render deployment, host rebuild Docker worker, and release checks.

> [!WARNING]
> **External Gates (Honestly Tracked, Never Faked):** Compiling `librea_aapt2.so` requires external AOSP prebuilt static libraries in CI; live mobile Google Sign-In requires registering Android SHA-1/SHA-256 fingerprints and OAuth client configuration in Firebase Console; and final ship approval requires physical Android 12–16 device acceptance tests. These items will be reported as blocked/pending externally rather than simulated as passing.

---

### 1. Overview & Core Concept

- **What It Does:** Delivers end-to-end real APK analysis, full Dalvik/Smali disassembly and reassembly, compliant APK packaging/alignment/signing, AI-assisted inspection and multi-agent rebuild orchestration, and cloud sync — prioritizing the native **Capacitor Android mobile app** first.
- **Target Audience / Persona:** Android engineers, security researchers, and reverse-engineering practitioners working primarily on mobile devices (with optional remote host worker acceleration for heavy resource/Apktool rebuilds).
- **Key Value:** Eliminates every silent mismatch, fake/demo fallback, broken packaging rule, and incomplete AI tool link so every displayed status, build artifact, signature verification, and decompiled file reflects genuine tool output.

---

### 2. User Experience & Visual Design

- **Key User Flows:**
  1. **Import & Inspect:** User imports an APK → real archive extraction, binary XML/resource decoding, ELF/SQLite inspection, and automatic escalation to on-device `baksmali` when JavaScript disassembler caps are reached.
  2. **Edit & Rebuild (Mobile First):** User edits Smali or XML → stages files into an isolated app-private workspace → executes on-device assemble, method-preserving package, 4-byte/16 KiB align, sign (AndroidKeyStore or imported PKCS12/JKS), and independent verify — or clearly routes resource-link stages to an authenticated remote host worker when AAPT2 is not packaged.
  3. **AI & Multi-Agent Team:** User triggers single-agent or team runs → agents invoke real native mobile tools (staging, decompile, assemble, package, keystore inspection, align, sign, verify) or transparently hand off host-only stages.
  4. **Account & Cloud Sync:** Inside Android WebView, Google Sign-In opens native OS account selection and exchanges verified credentials with Firebase Auth to unlock owner-scoped Firestore sync, while staying usable offline when signed out.
- **Visual Identity & Theme:**
  - *Aesthetic Direction:* Preserve the existing utilitarian, high-contrast dark reverse-engineering studio aesthetic (no redesign or restyling).
  - *Color Palette & Mood:* Keep existing studio dark surfaces, crisp borders, and semantic status accents via existing Tailwind theme tokens (`--background`, `--foreground`, `--primary`, `--accent`, `--destructive`).
  - *Typography & Hierarchy:* Retain monospace code/data hierarchy for Smali, XML, hashes, and tool diagnostics paired with compact sans-serif workspace controls.
  - *Component Styling & Layout:* Preserve existing mobile-first responsive tab/panel composition without clutter or marketing banners.
- **Interactive Feedback & Motion:**
  - Real progress stages with exact failure codes and recovery guidance (never spinning indefinitely or reporting synthetic success).
  - Clean empty states when no APK is loaded, no device bridge is attached, or no keystore alias exists yet.
  - Explicit visual distinction between verified on-device results, remote host worker results, and externally blocked gates.

---

### 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Strict Version Bump Per Batch (`v2.1.39` → `v2.1.47`)**
  - *Chosen Approach:* Every finished batch increments `versionName` by one patch (`2.1.x`) and `versionCode` by `+1` (`266` → `274`) atomically across app metadata, runtime build info, testing lab version, release notes, release checklist, CI tag examples, and parity tests.
  - *Why:* Guarantees clean traceability, catches drift immediately via the release-policy verifier, and aligns Android upgrade monotonicity (`versionCode`).
  - *Alternatives Considered:* Single version bump at the end — rejected because partial progress would be untraceable and could mask stale parity tests.
- **Decision 2 — Dual Keystore Custody on Mobile**
  - *Chosen Approach:* Hardware-backed AndroidKeyStore key generation/listing plus in-memory PKCS12/JKS import.
  - *Why:* Lets users sign immediately without external files while also supporting existing release/debug certificates securely.
  - *Alternatives Considered:* AndroidKeyStore only (breaks existing signing identity continuity) or file import only (poor mobile zero-state UX).
- **Decision 3 — Method-Preserving APK Packaging**
  - *Chosen Approach:* Preserve `STORED` (uncompressed) entries for `resources.arsc` and native `.so` libraries on both mobile and host packagers, and support full multidex (`classes.dex`, `classes2.dex`, ...).
  - *Why:* Android 11+ refuses to install APKs with compressed `resources.arsc`, and real apps almost always exceed one DEX file.
  - *Alternatives Considered:* Re-zipping all entries uniformly with deflate (current bug) — rejected because outputs fail Android installation.
- **Decision 4 — Real-Only Runtime States**
  - *Chosen Approach:* Remove sandbox demo mode toggles, fake tab/option stubs, sample editor code, and dummy credential strings from production UI.
  - *Why:* Eliminates misleading outputs and satisfies strict zero-fake-data requirements.
  - *Alternatives Considered:* Keeping demo toggles behind warning badges — rejected per user preference.
- **Decision 5 — Uniform npm Lockfile**
  - *Chosen Approach:* Generate and enforce `package-lock.json` everywhere (local, CI, Render, Docker).
  - *Why:* Keeps AI Studio, GitHub Actions, and Docker installs identical and unlocks working `npm audit` vulnerability scanning.
  - *Alternatives Considered:* Maintaining dual `bun.lock` + `package-lock.json` — rejected due to dependency drift risk.

---

### 4. Technical Architecture & Data Strategy *(Technical Reference)*

```
┌────────────────────────────────────────────────────────────────────────────┐
│                        Mobile-First APK Inspector (REA)                    │
├────────────────────────────────────────────────────────────────────────────┤
│  UI Screens (Real-Only States)                                             │
│  ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌───────────────────┐  │
│  │ Build Studio │ │ Code/Decomp  │ │ AI & Team    │ │ Diagnostics /     │  │
│  │ & Keystores  │ │ Viewer       │ │ Control Room │ │ Runtime / Preview │  │
│  └──────┬───────┘ └──────┬───────┘ └──────┬───────┘ └─────────┬─────────┘  │
└─────────┼────────────────┼────────────────┼───────────────────┼────────────┘
          │                │                │                   │
          ▼                ▼                ▼                   ▼
┌────────────────────────────────────┐   ┌───────────────────────────────────┐
│  Client Orchestration Layer        │   │  Backend Proxy (Express + Node 22)│
│  • Build Execution Coordinator     │   │  • Server-Side Gemini Tool Proxy  │
│  • Mobile Decompile Router         │   │  • Multi-Agent Store (PG / Dev)   │
│  • Native AI Tool Executor         │   │  • Shared Rebuild Coordinator     │
│  • Native Auth & Firestore Sync    │   │  • Fail-Closed Durable Store Gate │
└─────────────────┬──────────────────┘   └─────────────────┬─────────────────┘
                  │                                        │
                  ▼                                        ▼
┌────────────────────────────────────┐   ┌───────────────────────────────────┐
│  On-Device Android Native Layer    │   │  Optional Host Rebuild Worker     │
│  • baksmali / smali 3.0.10         │   │  • JDK 21 + smali 3.0.10 (Pinned) │
│  • Method-Preserving ZIP Packager  │   │  • Apktool + AAPT2 + Build Tools  │
│  • 4B / 16 KiB ZipAlign (Pure JVM) │   │  • Multidex & STORED Preservation │
│  • AndroidKeyStore + PKCS12/JKS    │   │  • Verified Resource-Link Handoff │
│  • apksig Sign & Verify            │   │  • Rootless Container & Auth Gate │
│  • Native Google Sign-In Bridge    │   └───────────────────────────────────┘
│  • AAPT2 JNI (NDK CI, Fail-Closed) │
└────────────────────────────────────┘
```

- **Data Model & State:**
  - *Local On-Device Workspace:* App-private snapshot storage keyed by `(projectId, snapshotId)` holding extracted DEX/Smali, compiled resources, unsigned/aligned/signed APKs, and SHA-256 manifests.
  - *Keystore Metadata:* Non-secret key aliases, certificate SHA-256 fingerprints, and custody mode (`ANDROID_KEYSTORE` vs. `USER_KEYSTORE_FILE`); passwords exist strictly in transient call memory.
  - *Cloud Persistence (Firestore):* Owner-scoped user profiles, notes, chat sessions, and team runs validated against strict schema rules; remains cleanly disabled while signed out.
  - *Server State (PostgreSQL in Production):* Durable multi-agent runs, build job records, and audit ledger; development uses in-memory storage while production enforces fail-closed durability.
- **Interactive Component & State Mapping:**
  - *Build Studio:* Probes native toolchain + AAPT2 self-test → lists/generates/imports signing keys → executes on-device stages with live progress and SHA-256 checkpoints → shows explicit remote-fallback trigger only when resource linking is unavailable locally.
  - *Decompiler & Code Editor:* Displays empty prompt until a real APK is loaded → streams real Smali files beyond previous 24-file / 2 MiB caps → validates edits before allowing staging.
  - *AI & Team Control Room:* Invokes real native staging/packaging/keystore/signing tools on mobile, shows exact tool outcomes, and transparently routes host-only stages to the authenticated remote worker.
  - *Runtime Monitor & Reconstructed Preview:* Displays honest disconnected/unsupported states unless real device bridge events or real parsed APK layout attributes exist.
- **Security Safeguards:**
  - API keys, Gemini credentials, and signing secrets stay strictly server-side or inside transient on-device memory (never exposed to web clients, logs, or persisted files).
  - All snapshot reads, writes, packaging paths, and archive extractions enforce strict workspace path confinement and SHA-256 verification before install preparation.
  - Protected backend routes require verified identity/bearer authorization, production keeps fail-closed durable store checks, and Firestore rules remain owner-scoped and ESLint-verified.

---

### 5. Batch-by-Batch Execution Roadmap & Hard Gates

Every batch ends with **version bump + parity sync + automated verification**. No batch may be marked complete if any check fails or any dummy fallback remains in its scope.

| Batch | Version Target | Scope Summary | Mandatory Pass Gate (All Required) |
| :--- | :--- | :--- | :--- |
| **Batch 1** | `v2.1.39` (`266`) | **Lockfile Standardization & Baseline Green.** Generate committed `package-lock.json`; migrate CI workflows, Render config, Docker worker, and release/workforce verifier checks from `bun.lock` to npm; populate accurate `REA_FF_*` feature-flag defaults in environment template; run read-only `npm audit` and address actionable runtime vulnerabilities. | Typecheck (client + server), full test suite (**0 failures**), ESLint, web build, version-parity verifier, and `npm audit` check all clean. |
| **Batch 2** | `v2.1.40` (`267`) | **Host Rebuild Packaging & Toolchain Parity.** Fix host APK packager to preserve `STORED` uncompressed `resources.arsc` and `.so` entries and support multidex (`classes2.dex`+); actually consume verified `REBUILD_RESOURCES` outputs during packaging; upgrade host worker to JDK 21 + `smali`/`baksmali` `3.0.10` with pinned SHA-256 checksums and fail-closed verification. | Round-trip multidex & uncompressed-entry tests pass; resource-handoff test proves compiled output is consumed; Dockerfile digest verification passes; version bumped & green. |
| **Batch 3** | `v2.1.41` (`268`) | **Native On-Device Packaging & Dual Keystore Management.** Add real method-preserving `packageApk` (multidex, `STORED` `resources.arsc`/`.so`, 16 KiB alignment) to the Android builder plugin; implement **both** hardware-backed AndroidKeyStore keypair generation/alias listing and user-imported PKCS12/JKS keystore staging (in-memory passwords only); expose chunked staging & safe workspace readback. | Native plugin contract tests, Kotlin bridge schema validation, password-redaction checks, and APK packaging invariant tests pass; version bumped & green. |
| **Batch 4** | `v2.1.42` (`269`) | **On-Device Build Routing & Unlimited Decompile Hydration.** Wire client build coordinator to execute `disassembleDex`, `assembleSmali`, `packageApk`, `zipAlignApk`, `signApk`, `verifyApk` (and AAPT2 when ready) directly on-device instead of returning unavailable; replace fixed 24-file / 2 MiB Smali readback caps with paginated/chunked hydration so full native `baksmali` output displays cleanly. | End-to-end build-bridge tests prove real native calls & SHA-256 continuity for every stage; paginated hydration tests verify >24 classes and >2 MiB files; version bumped & green. |
| **Batch 5** | `v2.1.43` (`270`) | **AAPT2 NDK CI Recipe & Honest Fail-Closed Fallback.** Add reproducible CI/NDK build recipe for ABI-matched `librea_aapt2.so` (`arm64-v8a`, `armeabi-v7a`, `x86_64`) + `android.jar` framework fixture hook when AOSP prebuilts are supplied; fix misleading toolchain status text so it reports exact live probe state; wire clean fail-closed fallback to authenticated remote host worker when AAPT2 is not packaged. | All AAPT2 readiness/error states tested; CI workflow syntax & dry-run valid; accurate status messaging verified; version bumped & green. *(Binary inclusion tracked as external AOSP gate.)* |
| **Batch 6** | `v2.1.44` (`271`) | **Complete AI Tool Recall & Multi-Agent Mobile Routing.** Add missing native AI tools and executor handlers (`native_stage_snapshot`, `native_package_apk`, `native_list_keystore_aliases`, `native_generate_keystore_key`, `native_compile_resources`, `native_link_resources`) with strict input validation and secret redaction; enable multi-agent Team AI to run supported stages on-device when on Android and fall back transparently to remote host worker only for host-required stages. | Every declared native tool has a real executor handler and unit test; zero stubbed/unwired tools; path traversal and secret-leak tests pass; version bumped & green. |
| **Batch 7** | `v2.1.45` (`272`) | **Native Android Google Sign-In & Mobile Firestore Sync.** Replace web-only popup auth rejection inside Capacitor Android WebView with a real native Android Google Sign-In bridge exchanging verified ID tokens into Firebase Auth; verify owner-scoped Firestore reads/writes for profiles, notes, chat sessions, and team runs with full error handling and offline-first fallback. | Auth platform-branch tests pass; Firestore security rules ESLint reports 0 errors; clear sign-in error/cancel states verified; version bumped & green. *(Live device login depends on Firebase Console SHA-1/SHA-256 registration.)* |
| **Batch 8** | `v2.1.46` (`273`) | **Real-Only Cleanup — Zero Demo Toggles or Fake Data.** Remove sandbox self-test demo toggle and synthetic feeds from Runtime Monitor; remove placeholder options/tabs from Reconstructed Preview (render only real parsed APK data or explicit unsupported notices); remove sample fallback code from Code Editor; remove hardcoded fake JWT/API-key strings from Diagnostics UI (keep redaction tests strictly in unit tests); clean disabled/placeholder labels (`liveUpdateEngine`, optional root adapter); stop serving internal markdown/screenshots from web public assets during build. | Automated scan confirms zero demo toggles, fake credentials, or placeholder tabs/options in runtime UI; every empty screen renders honest guidance; full tests & build pass; version bumped & green. |
| **Batch 9** | `v2.1.47` (`274`) | **Zero-Warning Hardening, Hygiene & Release Readiness Gate.** Resolve all 9 React hook dependency warnings, all unused vars/imports, and stale lint directives (target: **0 errors, 0 warnings**); load server environment cleanly; verify fail-closed production durability; align release readiness report and docs to exact `v2.1.47` (`274`) status with honest external gate sign-offs (CI APK build, AOSP AAPT2 prebuilts, physical Android 12–16 test matrix). | Clean client/server typecheck, **0 ESLint errors & 0 warnings**, **100% passing test suite**, clean production build, live health/readiness endpoints `200`, and release-policy verifier pass. |

---

### 6. Version Bump Checklist (Executed at the End of Every Batch)

1. Increment `version` in app package manifest (`2.1.38` → `2.1.39` → ... → `2.1.47`).
2. Increment `versionName` and `versionCode` (`265` → `266` → ... → `274`) in app security/build constants and testing lab version constant.
3. Add a concise changelog entry under the new version heading in release notes and update release checklist / CI example tag.
4. Update strict version-parity assertions in release-readiness tests so parity checks verify the new version.
5. Run typecheck (client + server), ESLint, full test suite, production build, and release-policy verifier before closing the batch.

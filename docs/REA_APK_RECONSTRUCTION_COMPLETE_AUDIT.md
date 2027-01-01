# REA APK Reconstruction — Complete Repository Audit

> **Version Baseline:** `v2.1.49` (`versionCode: 276`) — *Updated through Post-Audit Batch 6 (`apkBuild/` path sync & final in-repo release gate).*  
> **Overall Autonomous Compiler Status:** **`PARTIALLY IMPLEMENTED — END-TO-END REBUILD NOT YET ACCEPTANCE-VERIFIED`**  
> **Public Release Decision:** **`NO-GO`** *(pending full host/bridge integration Batches 2–8, deployed Codespaces/Docker host worker health + target-APK acceptance run, external security/dependency audits, and physical Android 12–16 device tests including `libaapt2.so` W^X verification).*

---

## 1. Repository Architecture Snapshot

REA (`Shubham312600/REA`, Android app ID `com.aistudio.apkinspector.vkmqtr`) currently runs as:
- **Web / Capacitor Client (`src/`):** React + TypeScript + Vite SPA handling APK inspection, decompilation/preview, isolated working-copy editing (`IndexedDB`), multi-agent chat/War Room UI, rebuild preflight/guardrails, and Capacitor native plugin bridges.
- **Backend Server (`server.ts`, `server/multiAgent/`):** Express server with Gemini API proxy, durable PostgreSQL multi-agent Workforce V2 store (migrations `001`–`017`, including `017_autonomy_level_4_compile.sql`), 17 dedicated API keys (5 core + 12 specialist helpers), and SSE War Room streaming.
- **Optional Host Rebuild Service (`server/rebuild/`):** Standalone Node HTTP reference service (`hostServer.ts`) with fail-closed auth, allowlisted job queue (`jobQueue.ts`), toolchain detector (`toolchainRunner.ts`), and rootless Linux Dockerfile (`Dockerfile`).
- **Staged Android Native Layer (`native/android/`):** 10 Kotlin Capacitor plugins and 4 native services injected during Android CI build via `scripts/inject-android-plugins.mjs`.

---

## 2. Live Container Toolchain Probe (Evidence)

Executed inside the build container on `2026-12-30`:

```text
java: MISSING
javac: MISSING
aapt2: MISSING
apktool: MISSING
baksmali: MISSING
smali: MISSING
d8: MISSING
zipalign: MISSING
apksigner: MISSING
```

**Conclusion:** No JVM or Android SDK build binaries exist inside this web build container. All real compilation execution must be verified on a real **physical Android device** (local-first target) and/or an **external Linux/Docker worker** (`server/rebuild/Dockerfile`).

---

## 3. Feature & Subsystem Status Matrix

Uses the exact audit vocabulary from Section 2.6 of the Master Spec.

| Subsystem / Path | Audit Status | Key Findings & Call-Chain Evidence |
| --- | --- | --- |
| `src/engines/apkEngine.ts` | **Implemented and verified** *(browser static tests)* | Handles APK import, ZIP parsing, safety bounds, and read-only inspection. |
| `src/engines/extractionWorker.ts` / `extractionWorkerClient.ts` | **Implemented, not verified on large physical APKs** | Offloads extraction work; needs streaming/resume alignment with native `ReaWorkspacePlugin.kt`. |
| `src/engines/apkCompareEngine.ts` | **Implemented and verified** *(browser unit tests)* | Compares parsed APK artifacts; needs differential output for rebuilt split sets and certificate/alignment diffs. |
| `src/core/editorStorage.ts` | **Implemented and verified** *(isolated IDB)* | Separate `apk_inspector_editor_db` (`working_revisions`, `working_drafts`, `change_events`, `original_hashes`) keeps original APK blobs read-only. |
| `src/engines/rebuildPipelineEngine.ts` | **Partially implemented** *(Stages 1–2 & 9–10 contract; Stages 3–8 adapter required)* | Real `evaluateRebuildPreflight`, `validateSigningProfileHygiene`, and `verifyRebuildOutput`. Default `createBrowserUnavailableRebuildAdapter()` returns `UNAVAILABLE` for Stages 3–10. |
| `src/engines/hostRebuildClient.ts` | **Partially implemented** *(transport only; no deployed worker)* | Real HTTPS / loopback-only HTTP client, strict Bearer auth, `FORBIDDEN_SECRET_KEYS` rejection, and `RebuildArtifactMetadata` validation. |
| `server/rebuild/contracts.ts` & `jobQueue.ts` | **Implemented and verified** *(unit tests)* | Allowlisted ops, owner isolation derived from token, constant-time Bearer check, TTL expiry, quota caps, forbidden field rejection. |
| `server/rebuild/toolchainRunner.ts` | **Implemented, not verified against real SDK** | Safe `execFile` probe (no shell) for `java`, `aapt2`, `apktool`, `baksmali`, `smali`, `zipalign`, `apksigner`. |
| `server/rebuild/hostServer.ts`, `artifactStore.ts`, `stageExecutor.ts` | **Implemented and verified** *(unit & loopback HTTP tests; SDK deploy pending)* | Full chunked uploads, SHA-256 verification, symlink-safe containment, TTL expiry, Range downloads, `APPLY_EDITS`, 16 KiB `ZIPALIGN`, `SIGN_APK` (`env:<VAR>` + `apksigner verify`), and `VERIFY_OUTPUT`. Returns `503 TOOLCHAIN_NOT_DEPLOYED` when SDK tools are absent. |
| `server/rebuild/Dockerfile` | **Implemented, not verified** | Pins OpenJDK 17, Android Build Tools `35.0.0`, Apktool `2.10.0`, Smali `2.5.2`, rootless user `rea`; never built/tested in this container. |
| `src/features/install/rebuildGuardrails.ts` | **Implemented and verified** *(unit tests)* | Enforces `SIGNER_MATCH` / `MISMATCH_REQUIRES_UNINSTALL` / `EXTERNAL_SIGNING_REQUIRED`, `deviceApiLevel >= minSdk`, and split consistency. |
| `src/features/apkBuild/buildPersistenceStore.ts`, `nativeApkBuildBridge.ts`, `buildExecutionBridge.ts` | **Implemented and verified** *(unit & loopback tests)* | Dedicated secret-free IndexedDB store (`apk_inspector_build_db`), typed Capacitor native wrappers (`<= 512 KiB` chunks), and unified execution bridge with cross-reload cache reuse. |
| `src/components/apkBuild/BuildStudioPanel.tsx`, `EphemeralSigningPromptModal.tsx`, `HostWorkerSessionModal.tsx` | **Implemented and verified** *(static/unit tests; device UI pending)* | Persistent build history, live capability probes, real `BuildExecutionBridge` execution, manifest export, gated `Prepare Verified Install`, and portaled ephemeral credential prompts. |
| `native/android/plugins/ReaWorkspacePlugin.kt` | **Implemented, not verified** *(incl. `writeBuildSnapshotChunk`, pending CI/device)* | Staged Kotlin workspace plugin with chunked snapshot staging (`<= 512 KiB`, offset + SHA-256 checks); requires Android 12–16 device test evidence. |
| `native/android/plugins/ReaPackageInstallerPlugin.kt` | **Implemented, not verified** *(incl. `prepareVerifiedBuildInstall`, pending CI/device)* | Staged Capacitor PackageInstaller + split APK staging/multi-signer checks; requires physical device test evidence. |
| `native/android/plugins/ReaCapabilitiesPlugin.kt` | **Implemented, not verified** *(`v1.3.0`, pending CI/device)* | Reports truthful `dexAndSignReady` and computed `localCompilerReady` alongside ABI/RAM/storage telemetry. |
| On-Device APK Compiler (`ReaApkBuilderPlugin.kt` `v2.0.0`) | **Pure-JVM source complete, pending CI/device** *(`compileResources` fail-closed pending `libaapt2.so`)* | Direct Google Maven `apksig:8.7.3` & `com.android.tools.smali:3.0.10` wired via `scripts/inject-android-plugins.mjs`; implements `assembleSmali`, `disassembleDex`, `zipAlignApk` (4-byte & 16 KiB), `signApk`, and `verifyApk`. `compileResources` stays honestly `TOOLCHAIN_DEPENDENCY_MISSING` until `libaapt2.so` is bundled. |
| `server/multiAgent/buildRepairLoop.ts` & `warRoomBuildBridge.ts` | **Implemented and verified** *(unit tests)* | Bounded autonomous repair loop (max 5 attempts, stall detection, signing/keystore/`META-INF`/traversal blocks, secret redaction, verified regression memory recording) preserving the 5 core agents. |
| `src/features/workspace/workspaceJournal.ts` | **Implemented and verified** *(import/cache/export ops)* | Atomic journal (`STARTED`→`MANIFEST_COMMITTED`), quarantine, corruption diagnostics. Needs `BUILD_STAGE_*` operations and snapshot hash verification. |
| `src/features/analysis/projectIntelligenceGraph.ts` | **Partially implemented** | Supports 11 node kinds and `EXTRACTED` / `INFERRED` provenance. Missing `field`, `asset`, `native_lib`, `resource_id`, `build_artifact` nodes, `DYNAMIC` / `AI_HYPOTHESIZED` provenance, and incremental stale-node invalidation. |
| `server/multiAgent/repoIntelligence/impactAnalyzer.ts` | **Partially implemented** | TS/codebase impact analysis exists; needs APK-specific graph traversal (`DEX` → `class` → `resource` → `manifest` → build stage). |
| `server/multiAgent/buildFailureInvestigator.ts` | **Partially implemented** | Real error redaction, root-cause line finder, regression memory (`verified: false` until rerun). Regexes need Smali, `aapt2`, `d8`, `zipalign`, and `apksigner` patterns. |
| `server/multiAgent/resumableRunner.ts` | **Implemented and verified** | Durable checkpoints, unlimited run duration, quota pause/resume. Reuse for build-job recovery coordination. |
| Multi-Agent Workforce V2 & War Room | **Implemented; migration `017` added & CI parity enforced** | 5 core + 12 specialist helpers, durable Postgres migrations `001`–`017` (verified via `scripts/verify-live-workforce.mjs` incl. `ai_runs_autonomy_level_check` `0..4`), leases, fencing tokens, transactions, message bus, blackboard, SSE War Room. Reuse directly — **do not duplicate**. |

---

## 4. Toolchain Feasibility & Android Compatibility Reality

Desktop Linux binaries (standard x86_64 `aapt2`, `zipalign`, `apksigner`, `apktool`) **cannot** run directly on Android (ART + Bionic libc, primarily `arm64-v8a` / `armeabi-v7a`).

| Build Capability | On-Device Android Feasibility | Recommended Primary Implementation | Optional Fallback |
| --- | --- | --- | --- |
| **ZIP / APK Intake & Structural Verification** | **High** (pure JVM/TS) | `java.util.zip` + custom ZIP central-dir validator in Kotlin/TS | — |
| **Binary XML / Manifest Decoding & Patching** | **High** (pure JVM) | Embedded Android-compatible pure-Java AXML library / parser-writer (`[PROPOSED]` verified dep before adoption) | `server/rebuild` `aapt2`/`apktool` |
| **Smali Validation & DEX Assembly (`baksmali` / `smali`)** | **High** (pure JVM, DEX/ART compatible via Maven/JAR desugaring) | Embedded `org.smali:smali` + `org.smali:baksmali` (or verified dexlib2/smali fork for Android API 26+) | `server/rebuild` `smali` |
| **Resource Compilation / Linking (`aapt2`)** | **Medium–Hard** (native C++ NDK build required per ABI) | Prebuilt `arm64-v8a`/`armeabi-v7a` `aapt2` NDK binary packaged via `jniLibs` *or* pure-JVM ARSC patcher for safe resource/string/value edits (narrow profile first) | `server/rebuild` `aapt2` (full complex resources) |
| **ZIP Alignment (`zipalign`)** | **High** (pure JVM/TS or tiny NDK C port) | Pure-Kotlin/TS deterministic 4-byte (and 16 KiB page-aligned `.so` for Android 15+) ZIP aligner | `server/rebuild` `zipalign` |
| **APK Signing & Verification (v1/v2/v3)** | **High** (pure JVM — Android `apksig`!) | Google's official `com.android.tools.build:apksig` (`ApkSigner` + `ApkVerifier`) running directly inside Android JVM + Android Keystore custody | `server/rebuild` `apksigner` |
| **Original Key Recovery** | **Impossible** (cryptographic hard limit) | Never claim recovery; always show `MISMATCH_REQUIRES_UNINSTALL` warning before install | User provides own keystore |

### Pinned Toolchain Compatibility Matrix (Exact Source Constants)

| Surface | Component | Pinned Version | Verification Status |
| --- | --- | --- | --- |
| Host Worker (`server/rebuild/Dockerfile`) | Base JDK | `eclipse-temurin:21-jdk-jammy` | Aligned with CI JDK 21; Docker build smoke runs in CI |
| Host Worker (`server/rebuild/Dockerfile`) | Node / `tsx` | Node `22.x` / `tsx@4.23.16` | Source-pinned; live worker health pending |
| Host Worker (`server/rebuild/Dockerfile`) | Android Build Tools | `35.0.0` (cmdline-tools rev `11076708`) | Source-pinned; SHA-256 pinned in Dockerfile |
| Host Worker (`server/rebuild/Dockerfile`) | Apktool | `2.10.0` | Source-pinned; SHA-256 pinned in Dockerfile |
| Host Worker (`server/rebuild/Dockerfile`) | Smali / baksmali | `3.0.10` (`com.android.tools.smali`) | Aligned with mobile `3.0.10`; all 13 JAR SHA-256 digests pinned (`REQUIRE_SMALI_CHECKSUMS=true`) |
| On-Device Android (`scripts/inject-android-plugins.mjs`) | `com.android.tools.build:apksig` | `8.7.3` | Compiled in app CI; physical-device signing acceptance pending |
| On-Device Android (`scripts/inject-android-plugins.mjs`) | `com.android.tools.smali:{smali,smali-baksmali,smali-dexlib2}` | `3.0.10` | Compiled in app CI; physical-device DEX assembly acceptance pending |
| On-Device Android (`ReaApkBuilderPlugin.kt`) | `compileResources()` (`libaapt2.so`) | **Not bundled** | **`BLOCKED`** (`TOOLCHAIN_DEPENDENCY_MISSING` / `NATIVE_AAPT2_EXECUTION_GATED`); route resource rebuilds to host worker |

---

## 5. Key Risks & Duplicate-System Avoidance

1. **Duplicate pipeline risk:** `rebuildPipelineEngine.ts` (10 stages) and `server/rebuild/hostServer.ts` (8 stage names) use slightly different stage IDs. Standardize through one canonical mapping table in Batch 1/2 instead of inventing a third enum.
2. **Duplicate workforce risk:** Never create a separate build-agent runner or fake War Room event feed. Emit real persisted build-stage events into the existing Workforce V2 event/outbox pipeline.
3. **Fake-success risk:** Every stage executor MUST validate outputs independently (e.g., valid DEX header + checksum, valid ZIP central directory + alignment, cryptographic `ApkVerifier` pass) before returning `SUCCEEDED`.
4. **Signing-secret exposure:** Keystore passwords and private keys stay strictly inside Android Keystore / ephemeral native signing prompt — NEVER in JS `localStorage`, PostgreSQL, logs, Git, or AI context.
5. **Android 15+ 16 KiB page alignment:** Stored uncompressed `.so` native libraries must be aligned to `16384` bytes (not only `4096`) when targeting modern Android devices.
6. **Memory / Thermal limits on mobile:** Multi-DEX assembly of huge APKs (100+ MB) can OOM on low-RAM devices. Enforce heap estimation, incremental per-DEX assembly (only reassemble modified `classesN.dex`), and honest fail-closed fallback notices.
7. **Unverified external deps:** Do not add Gradle Maven coordinates (`apksig`, `smali`, `dexlib2`, NDK `aapt2`) without verifying version availability in GitHub Actions Android CI.

---

## 6. Recommended Integration Strategy (Summary)

1. **Phase A (Batches 1–2 + narrow Batch 3–4–6–7 proof):** Build the canonical **Unified Build Contracts & Capability Registry**, extend `workspaceJournal.ts` + `ReaWorkspacePlugin.kt` for immutable snapshot materialization, implement pure-JVM/TS **ZIP packer + 4-byte / 16 KiB aligner + verification + signing contract (`apksig`)**, and wire **real `executeStage` handlers in `server/rebuild/`** so *both* the on-device adapter and optional host worker share one verified execution model.
2. **Phase B (Batches 3–8 complete):** Full APK decode/reconstruct, multi-DEX `smali`/`baksmali`, ARSC/resource compilation & manifest linking, split APK consistency, independent verifier, and real compiler-log failure investigator.
3. **Phase C (Batches 11–13):** Extend `projectIntelligenceGraph.ts` into the APK Digital Twin, wire impact prediction & input-hash build caching, and upgrade `apkCompareEngine.ts` + reproducible build records.
4. **Phase D (Batches 9, 10, 14, 15):** Build Studio UI backed solely by real stage events, PackageInstaller/runtime test harness, durable build-job recovery journal, and War Room event integration.

*(See `REA_AUTONOMOUS_APK_RECONSTRUCTION_MASTER_SPEC.md` and `REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md` for full batch breakdowns and exit gates.)*

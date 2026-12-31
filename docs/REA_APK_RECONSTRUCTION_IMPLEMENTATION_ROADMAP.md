# REA Autonomous APK Reconstruction — Implementation Roadmap

> **Version Strategy:** Completed single final version bump from `2.0.104` (`versionCode: 206`) to **`2.1.18` (`versionCode: 245`)** after Batch 15 completion and regression verification.  
> **Execution Rule:** Build strictly in dependency order. Every batch must pass TypeScript typecheck, unit tests, and honest evidence recording before moving on. Proposed new file paths are tagged `[PROPOSED]`.

---

## Phase A — Audit, Core Foundation & Real Build Engine

### Batch 1 — Local Build Foundation, Unified Contracts & Capability Registry
- **Objective:** Unify client/host build contracts and create a truthful device/host toolchain capability registry.
- **Extend:** `src/engines/rebuildPipelineEngine.ts`, `server/rebuild/contracts.ts`, `native/android/plugins/ReaCapabilitiesPlugin.kt`.
- **New `[PROPOSED]`:** `src/features/apkBuild/buildContracts.ts`, `src/features/apkBuild/toolchainCapabilities.ts`, `src/engines/apkBuildBatch1Foundation.test.ts`.
- **Tasks:** Canonical 10↔8 stage mapping; `BuildJobRecord`, `BuildStageRecord`, `BuildArtifactRecord`; device ABI/API/RAM/storage capability model & build-resource estimator; honest `UNAVAILABLE` / `BLOCKED` status for unverified native tools.
- **Acceptance:** Unit tests verify stage mapping, capability probing, resource estimation, and zero false-ready claims.

### Batch 2 — Unified Workspace & Immutable Build Snapshot Materialization
- **Objective:** Guarantee editor revisions freeze into hash-verified immutable build snapshots separated from original APKs.
- **Extend:** `src/features/workspace/workspaceJournal.ts`, `src/core/editorStorage.ts`, `native/android/plugins/ReaWorkspacePlugin.kt`.
- **New `[PROPOSED]`:** `src/features/apkBuild/buildSnapshotManager.ts`, `src/engines/apkBuildBatch2Snapshots.test.ts`.
- **Tasks:** Freeze revision set into SHA-256 manifest; materialize unique staging path; reject concurrent mutation leaks; add `BUILD_STAGE_*` journal operations; chunked transfer & resume contract for native plugin.
- **Acceptance:** Saved revisions materialize byte-for-byte with verified SHA-256; edits made after freeze cannot alter the snapshot.

### Batch 3 — APK Decode & Structural Reconstruction Inventory
- **Objective:** Produce a complete inventory reconciling every extracted/decoded entry with its source APK entry.
- **Extend:** `src/engines/apkEngine.ts`, `src/engines/extractionWorker.ts`.
- **New `[PROPOSED]`:** `src/features/apkBuild/apkInventory.ts`, `src/engines/apkBuildBatch3Inventory.test.ts`.
- **Tasks:** Categorize entries (`manifest`, `arsc`, `res`, `assets`, `dex`, `native_so`, `meta_inf`, `opaque`), flag unsupported constructs explicitly, track original compression method & alignment, enforce zip-slip/bomb caps.
- **Acceptance:** Unmodified test APK fixture inventory reconciles 100% against ZIP entries with zero silent drops.

---

## Phase B — Compilation, Packaging, Signing & Verification

### Batch 4 — Smali Validation & DEX Assembly Engine
- **Objective:** Validate Smali edits deeply, plan multi-DEX boundaries, assemble via real adapter, and independently validate DEX binaries.
- **Extend:** `server/rebuild/toolchainRunner.ts`, `server/rebuild/hostServer.ts`.
- **New `[PROPOSED]`:** `src/features/apkBuild/dexVerifier.ts`, `src/features/apkBuild/smaliAssemblerAdapter.ts`, `server/rebuild/stageExecutor.ts`, `src/engines/apkBuildBatch4Dex.test.ts`.
- **Tasks:** Deep Smali validation (directives, registers, duplicate classes, method-ref bounds); real binary DEX verifier (magic, version, file size, Adler-32 checksum, SHA-1 signature, header offsets); host worker `ASSEMBLE_DEX` executor using `execFile` (no shell).
- **Acceptance:** Corrupted/invalid DEX bytes fail verification; controlled valid Smali/DEX fixture passes structural & checksum verification.

### Batch 5 — Resource Compiler & Manifest Linker
- **Objective:** Support safe XML/manifest/resource reconstruction with ID preservation and real `aapt2` host/native adapter.
- **Extend:** `server/rebuild/stageExecutor.ts`.
- **New `[PROPOSED]`:** `src/features/apkBuild/resourceLinkerAdapter.ts`, `src/features/apkBuild/binaryXmlValidator.ts`, `src/engines/apkBuildBatch5Resources.test.ts`.
- **Tasks:** Validate XML well-formedness, manifest package/minSdk/targetSdk/component declarations, resource ID preservation & reference checks; host `REBUILD_RESOURCES` executor invoking `aapt2` safely.
- **Acceptance:** Broken XML/missing refs fail closed; valid resource/manifest edits pass structural validation.

### Batch 6 — Real APK Packager & Split APK Builder
- **Objective:** Implement a real, deterministic in-process ZIP/APK packager usable in both browser/Android JS and Node host (zero external binary needed!).
- **Extend:** `server/rebuild/stageExecutor.ts`.
- **New `[PROPOSED]`:** `src/features/apkBuild/apkPackager.ts`, `src/engines/apkBuildBatch6Packager.test.ts`.
- **Tasks:** Real ZIP builder preserving stored uncompressed `resources.arsc` & `.so`, deflating safe entries, stripping stale `META-INF/*.{SF,RSA,DSA,EC,MF}`, rejecting traversal & duplicate entries, and checking base+split package/version/ABI consistency.
- **Acceptance:** Real packaged APK archive round-trips through `apkEngine.ts` parser with intact DEX/manifest/resources/native libs and zero stale signatures.

### Batch 7 — Real ZIP Alignment (4-byte & 16 KiB), Signing & Key Custody
- **Objective:** Implement real ZIP alignment & alignment verification directly in pure TS (works locally everywhere!) plus signing identity custody and `apksig`/`apksigner` integration.
- **Extend:** `src/engines/rebuildPipelineEngine.ts`, `src/features/install/rebuildGuardrails.ts`, `server/rebuild/stageExecutor.ts`.
- **New `[PROPOSED]`:** `src/features/apkBuild/zipAligner.ts`, `src/features/apkBuild/signingService.ts`, `native/android/plugins/ReaApkBuilderPlugin.kt` *(Android Kotlin plugin wrapping `apksig` + `smali` + `zipalign` + capability probe)*, `src/engines/apkBuildBatch7AlignSign.test.ts`.
- **Tasks:** Real deterministic ZIP extra-field aligner (4-byte general + 16 KiB uncompressed `.so` for Android 15+); independent alignment verifier; `apksig` Kotlin/host signing adapter; strict secret-free custody refs; explicit update-compatibility mismatch warnings.
- **Acceptance:** Re-packed APK passes byte-exact 4-byte & 16 KiB alignment verification; secret hygiene rejects passwords/private keys; staged Kotlin plugin passes static hygiene checks.

### Batch 8 — Independent Verification Engine & Failure Repair Loop
- **Objective:** Block invalid builds unconditionally and teach the failure investigator real Android compiler errors.
- **Extend:** `src/engines/rebuildPipelineEngine.ts`, `server/multiAgent/buildFailureInvestigator.ts`.
- **New `[PROPOSED]`:** `src/features/apkBuild/independentApkVerifier.ts`, `src/engines/apkBuildBatch8VerifyRepair.test.ts`.
- **Tasks:** Unified verifier covering archive integrity, manifest, resource table, DEX checksum/structure, ABI compatibility, 4-byte/16 KiB alignment, signature validity, package match, and split coherence; extend failure investigator with Smali, `aapt2`, `d8`, `zipalign`, and `apksigner` error classes + minimal patch proposal contract.
- **Acceptance:** Every single mandatory failure flips build status to `FAILED` (never `SUCCEEDED`); real compiler error logs classify cleanly with root-cause line and `verified: false`.

---

## Phase C — Intelligence, Caching, Diff & Recovery

### Batch 9 — APK Digital Twin
- **Objective:** Upgrade `projectIntelligenceGraph.ts` into an APK-specific dependency graph with full provenance.
- **Extend:** `src/features/analysis/projectIntelligenceGraph.ts`.
- **New `[PROPOSED]`:** `src/features/apkBuild/apkDigitalTwin.ts`, `src/engines/apkBuildBatch9DigitalTwin.test.ts`.
- **Tasks:** Add `field`, `resource_id`, `asset`, `native_lib`, `build_artifact` nodes; add `DYNAMIC` and `AI_HYPOTHESIZED` provenance labels; support incremental stale-node invalidation and snapshot history.
- **Acceptance:** Editing a class/resource traces directly to affected components/stages without overwriting confirmed edges with inferred ones.

### Batch 10 — Impact Prediction & Incremental Build Cache
- **Objective:** Map edits to minimal build-stage invalidation and safe content-addressed artifact caching.
- **Extend:** `server/multiAgent/repoIntelligence/impactAnalyzer.ts`.
- **New `[PROPOSED]`:** `src/features/apkBuild/incrementalBuildCache.ts`, `src/engines/apkBuildBatch10ImpactCache.test.ts`.
- **Tasks:** Compute affected dependency closure & risk level (`LOW/MEDIUM/HIGH/CRITICAL`); key stage cache by full input + toolchain + config SHA-256; invalidate strictly on any dependency/tool/config mismatch; fall back to clean build when uncertain.
- **Acceptance:** Unchanged rebuild reuses verified cache entries; changing a single input/toolchain version invalidates dependent stages cleanly.

### Batch 11 — Differential Analysis & Reproducible Build Records
- **Objective:** Produce detailed original-vs-rebuilt diffs and immutable reproducible build manifests.
- **Extend:** `src/engines/apkCompareEngine.ts`.
- **New `[PROPOSED]`:** `src/features/apkBuild/buildManifestStore.ts`, `src/engines/apkBuildBatch11DiffRepro.test.ts`.
- **Tasks:** Diff DEX, manifest, resources, permissions, ABIs, native libs, certs, alignment, and sizes; persist immutable build records (buildId, snapshotId, revisionIds, toolchain versions, signing ref, output SHA-256, verification report).
- **Acceptance:** Any build record traces cleanly back to exact revision + tool identity and detects injected changes accurately.

### Batch 12 — Durable Build Journal, Crash Recovery & Resource Scheduler
- **Objective:** Ensure interrupted builds recover safely without losing data or overloading mobile devices.
- **Extend:** `src/features/workspace/workspaceJournal.ts`.
- **New `[PROPOSED]`:** `src/features/apkBuild/buildRecoveryScheduler.ts`, `src/engines/apkBuildBatch12Recovery.test.ts`.
- **Tasks:** Stage checkpoints with input/output hashes; resume strictly when snapshot/tool/config match; quarantine corrupted intermediates; RAM/storage/thermal-aware build scheduler (never deletes user files).
- **Acceptance:** Simulated process kill resumes cleanly on matching hashes and rejects stale/corrupted checkpoints.

---

## Phase D — UI, Installation, War Room & Final Gate

### Batch 13 — Build Studio UI
- **Objective:** Expose real build stages, toolchain capabilities, artifacts, logs, signing setup, and history inside the app.
- **Extend:** `src/screens/` (wire into existing Workspace/Project Build view without duplicating nav clutter).
- **New `[PROPOSED]`:** `src/components/apkBuild/BuildStudioPanel.tsx`, `src/engines/apkBuildBatch13BuildStudio.test.ts`.
- **Tasks:** Overview, capabilities matrix, real stage timeline (zero fake percentages), artifact browser, redacted logs, signing config, verification/diff/compatibility reports, build/clean/incremental/cancel/retry/export actions.
- **Acceptance:** Passes TypeScript, component contract tests, and headless Chromium visual checks (`1440×900` & `390×844`, 0 console errors).

### Batch 14 — Installation & Runtime Test Harness Integration
- **Objective:** Connect verified build outputs to `ReaPackageInstallerPlugin.kt` and collect real install/runtime evidence.
- **Extend:** `src/features/install/rebuildGuardrails.ts`, `native/android/plugins/ReaPackageInstallerPlugin.kt`.
- **New `[PROPOSED]`:** `src/features/apkBuild/runtimeTestPlan.ts`, `src/engines/apkBuildBatch14InstallRuntime.test.ts`.
- **Tasks:** Pre-install compatibility & signer-mismatch confirmation; single/split PackageInstaller submission flow (root/Shizuku strictly optional); targeted post-install test & crash-log capture plan; honest `NOT_TESTED` status until device executes.
- **Acceptance:** Unit tests verify mismatch blocking and honest result reporting; never infers install success from submission.

### Batch 15 — AI Build War Room Integration & Final Single Version Bump
- **Objective:** Stream real persisted build events into Workforce V2 War Room, run full regression gate, update docs, and execute the **single version bump**.
- **Extend:** `server/multiAgent/router.ts`, `src/components/ai/WarRoom*`, `RELEASE_NOTES.md`, `docs/RELEASE_CHECKLIST.md`, and all 25 version-parity files.
- **New `[PROPOSED]`:** `src/features/apkBuild/warRoomBuildBridge.ts`, `src/engines/apkBuildBatch15WarRoomGate.test.ts`.
- **Tasks:** Bridge build stages, failure investigations, repair proposals, and verification gates into Workforce V2 event bus/blackboard (zero duplicate workforce); run full `npm test`, `compile_applet`, `lint_applet`, `verify-release-policy.mjs --scan-secrets`; bump version **once** cleanly for owner's single push.
- **Acceptance:** Build events flow into existing War Room contracts; full test suite passes with zero errors; release status stays truthfully **`NO-GO`** until external CI Android/Kotlin compilation and physical Android 12–16 device PoC succeed.

---

## Post-Audit Execution Batches (1–6, `v2.0.111`–`v2.1.1`)

- **Batch 1 (`v2.0.111`, `versionCode: 213`) — Host Rebuild Worker Completion:** Implemented `server/rebuild/artifactStore.ts` (chunked uploads, symlink-safe containment, SHA-256 verification, TTL expiry, owner isolation), `APPLY_EDITS`/`ZIPALIGN` (16 KiB)/`SIGN_APK` (`env:<VAR>` custody + `apksigner verify`) in `server/rebuild/stageExecutor.ts`, and HTTP upload/Range-download/delete routes in `server/rebuild/hostServer.ts`.
- **Batch 2 (`v2.0.112`, `versionCode: 214`) — On-Device Android Compiler Dependencies:** Added verified Google Maven `com.android.tools.build:apksig:8.7.3` and `com.android.tools.smali:{smali,smali-baksmali,smali-dexlib2}:3.0.10` injection in `scripts/inject-android-plugins.mjs`; upgraded `ReaApkBuilderPlugin.kt` (`v2.0.0`) with real pure-JVM `assembleSmali`, `disassembleDex`, `signApk`, and `verifyApk` while keeping `compileResources` fail-closed pending bundled `libaapt2.so`; updated `ReaCapabilitiesPlugin.kt` (`v1.3.0`).
- **Batch 3 (`v2.0.113`, `versionCode: 215`) — Persistent Build Storage & Bridge Layer:** Added secret-free IndexedDB store `src/features/apkBuild/buildPersistenceStore.ts`, typed Capacitor wrappers `src/features/apkBuild/nativeApkBuildBridge.ts`, and unified `src/features/apkBuild/buildExecutionBridge.ts` with chunked host transfers and cross-reload incremental cache reuse.
- **Batch 4 (`v2.0.114`, `versionCode: 216`) — Build Studio UI Execution & Signing Prompt Wiring:** Wired `src/components/apkBuild/BuildStudioPanel.tsx` to persistent history, live capability probes, real `BuildExecutionBridge` execution with `AbortController`, persisted manifest export, and gated `Prepare Verified Install`; isolated ephemeral credentials in portaled `EphemeralSigningPromptModal.tsx` and `HostWorkerSessionModal.tsx`.
- **Batch 5 (`v2.0.115`, `versionCode: 217`) — Autonomous War Room Build-Failure Repair Loop:** Added bounded, secret-redacted `server/multiAgent/buildRepairLoop.ts` (re-exported via `warRoomBuildBridge.ts`) with deterministic signing/keystore/`META-INF`/traversal safety blocks, stall detection, hard 5-attempt cap, `AbortSignal` support, and verified regression memory recording.
- **Batch 6 (`v2.0.116`, `versionCode: 218`) — Docs Sync & Final In-Repo Release Gate:** Replaced legacy `build/` feature and component roadmap paths with `src/features/apkBuild/` and `src/components/apkBuild/`, aligned audit status matrix and device-matrix `versionCode`, and verified release-policy parity. **External Batches 7–9 (remote CI Kotlin compile, Docker host worker deploy, physical Android 12–16 tests) remain pending; posture stays `NO-GO`.**

---

## Autonomous Rebuild Remediation Plan (8 Batches — `2026-12-31` Repository Audit)

- **Remediation Batch 1 (`v2.1.16`, `versionCode: 243`) — CI Migration Parity, Capability Truth & Instruction Alignment:** Synced `.github/workflows/ci.yml` (`001-017` + Level 4 constraint), upgraded `scripts/verify-live-workforce.mjs` (`EXPECTED_MIN_MIGRATIONS = 17`, sequential migration check, `ai_runs_autonomy_level_check` `0..4` check), reconciled `REA_AI_SYSTEM_INSTRUCTION` & `AGENT_REGISTRY` prompts (truthful host-worker routing, blocked on-device `compileResources`, mandatory artifact evidence), and documented exact `Dockerfile` vs `inject-android-plugins.mjs` pinned toolchain versions.
- **Remediation Batch 2 (`v2.1.17`, `versionCode: 244`) — Truthful Verification & `BuildExecutionBridge` Host Pipeline:** Removed the synthetic stage-name SHA-256 fallback digest in `src/features/apkBuild/buildExecutionBridge.ts`; added truthful `executionSucceeded`, `artifactProduced`, and `outputVerified` flags to `BuildStageRecord` (and tightened `validateBuildJobRecord`); extracted `dispatchHostRebuildStage()` in `src/engines/hostRebuildClient.ts` to forward canonical host stage names, `inputArtifactId`, `registerOutputArtifact`, and real `revisions` (never hardcoded `[]`); preserved real host `schemesApplied`/`schemesVerified` instead of hardcoding `['v2']`; required source APK bytes upload before dispatching host stages; downloaded and ran `verifyBuiltApkIndependently()` on real host APK bytes before marking a host build succeeded; forwarded optional `sourceApkBytes`/`revisions` from `BuildStudioPanel.tsx`; verified with `src/engines/auditBatch2BridgeAndVerification.test.ts` (6/6 passed).
- **Remediation Batch 3 (`v2.1.18`, `versionCode: 245`) — Tenant-Bound Worker Security & Cross-User Isolation:** Added `server/rebuild/tenantAssertion.ts` (opaque `t_<24-hex>` IDs and short-lived constant-time HMAC-SHA256 `X-REA-Tenant-Assertion` tokens with optional `projectId`/`buildId` scope binding); enforced signed tenant assertions, scope checks, anti-spoofing identity overrides, and explicit `403` rejection of cross-tenant `outputApkRelativePath` in `server/rebuild/hostServer.ts`; wired `server/codespaceWorkerClient.ts` and all 7 authenticated worker proxy routes in `server.ts` to sign and forward assertions from `resolveMultiAgentCaller`; added `.env.example` placeholders (`REA_REBUILD_TENANT_SECRET`, `REA_REBUILD_REQUIRE_TENANT_ASSERTION`); verified with `src/engines/auditBatch3TenantIsolation.test.ts`.
- **Remediation Batch 4 (`NOT STARTED`):** Chunked overlay & immutable snapshot transfer (beyond 2 MiB JSON envelope).
- **Remediation Batch 5 (`NOT STARTED`):** Durable async worker job queue, memory/disk quotas, and Dockerfile SHA-256 checksum verification + Docker CI.
- **Remediation Batch 6 (`NOT STARTED`):** Canonical compiler stage graph & split APK/APKS/XAPK handling.
- **Remediation Batch 7 (`NOT STARTED`):** Shared `start_apk_rebuild` durable service for Chat AI & Team AI.
- **Remediation Batch 8 (`NOT STARTED`):** Expanded independent verifier, decompilation completeness ledger & runtime evidence model.
- **External Gates (`BLOCKED` / `NOT TESTED` in container):** Live Codespace worker deployment & `/health` (`P0-07`), GitHub Actions sync/CI runs, and physical Android 12–16 device tests (`P1-10`, `libaapt2.so` W^X).

# REA Complete Repository Audit — Autonomous APK Decompilation, Editing, Rebuilding & Delivery

**Repository:** `Shubham312600/REA`  
**Branch audited:** `main`  
**Audited commit:** `412e050de57cb648a20f2265ee5942076327aba3`  
**App version:** `2.1.15`  
**Android application ID:** `com.aistudio.apkinspector.vkmqtr`  
**Audit date:** 2026-12-31  
**Scope:** Repository tree and the APK intake/decompiler/editor/build pipeline, AI tool catalog and agent permissions, Codespaces proxy, isolated host rebuild worker, native Android compiler plugin, CI/release workflows, and current release evidence.

> **Important scope note:** This is a repository-level architecture and source-path audit, including a recursive tree review and detailed inspection of the critical execution paths. It is not a claim that every line of every file was manually reviewed or that the target-app rebuild pipeline was run on a physical Android device. CI evidence is distinguished from real target-APK rebuild evidence.

---

## 1. Executive verdict

REA already contains a substantial amount of the required foundation. It is not starting from zero.

The repository currently has:
- APK import, archive validation, artifact extraction, DEX/Smali decompilation, decoded resources and XML, Java-like reconstructed views, working-copy edits, previews, call graphs, and diagnostics.
- Five core Team AI agents and a specialist workforce, with a shared tool broker, task coordination, message bus, durable Workforce V2 storage, review and testing roles.
- AI tool declarations for APK analysis, working-copy editing, Git, Codespaces, rebuild stages, APK upload, and APK artifact download.
- An APK Build Studio, immutable build snapshot manager, build persistence, incremental cache, recovery scheduler, toolchain capability registry, independent APK verifier, native build bridge, and host rebuild client.
- A Kotlin `ReaApkBuilderPlugin`, a standalone `server/rebuild/` worker, a Dockerfile, Codespaces startup configuration, and GitHub Actions APK release workflows.

**However, the current repository does not yet prove a reliable, fully autonomous, one-command path from an imported target APK to a modified, independently verified, downloadable and installable rebuilt APK across all supported APK types.**

The main gaps are not simply “add more AI agents”. The important work is to connect the existing systems into one real, durable, tenant-safe build pipeline and close the remaining compiler, artifact-transfer, verification, and runtime-validation gaps.

### Overall capability assessment

| Capability | Current assessment | Why |
|---|---|---|
| Import and inspect APK | Implemented; broad static coverage | APK/ZIP intake, validation, inventory, extraction and analysis engines exist. |
| DEX/Smali decompilation | Implemented with format limitations | Built-in parser/disassembler supports documented DEX versions and best-effort handling. |
| Original Java/Kotlin source recovery | Not possible in general | Java-like reconstruction is pseudocode/readable output, not original source. |
| Edit supported decoded artifacts | Implemented | Working-copy revisions and edit tools exist. |
| On-device DEX assembly | Source implemented; external/device evidence still required | Kotlin plugin wires Smali/apksig; actual physical-device acceptance remains separate. |
| On-device resource compilation | Blocked | `compileResources()` currently fails closed; even detecting `libaapt2.so` does not enable execution. |
| Host resource/DEX rebuild | Implemented in source; deployment and end-to-end evidence not established | Host worker has allowlisted stage executors, but live worker health and full pipeline operation are not proven by the app CI run. |
| AI stage execution | Partially integrated | Developer AI has individual Codespaces stage tools; no single shared end-to-end build orchestration tool is exposed to both chat and Team AI. |
| Build Studio host pipeline | Integration gap | The bridge defines upload/download helpers, but the inspected `runBuildPlan()` host path does not invoke the upload helper and passes an empty revisions array to the host adapter. |
| Full output verification | Implemented in pieces; pipeline wiring needs correction | Independent verifier exists, but host-produced bytes are not consistently returned to it by `runBuildPlan()`. |
| Final APK download | Tool exists | Codespaces artifact download checks SHA-256, but needs a single orchestrated build job and final artifact handoff. |
| Public REA app APK | Verified release exists | Current `v2.1.15` release has an APK asset. This proves REA itself was built, not that REA rebuilt an arbitrary target APK. |

**Recommended status:** `PARTIALLY IMPLEMENTED — END-TO-END REBUILD NOT YET ACCEPTANCE-VERIFIED`.

---

## 2. Repository and CI evidence

### 2.1 Current repository baseline

The audited `main` commit is `412e050de57cb648a20f2265ee5942076327aba3`. The root package declares version `2.1.15`; `capacitor.config.ts` declares the Android app ID `com.aistudio.apkinspector.vkmqtr`.

Key repository areas include:

- `src/engines/` — APK parsing, extraction, decompilation, comparison, preview, reliability and tests.
- `src/features/apkBuild/` — build contracts, inventory, snapshots, packaging, verification, cache, recovery, controller and bridge.
- `src/features/ai/` — chat tools, multi-agent roles, tool policy and AI client integration.
- `server/multiAgent/` — Team AI orchestration, durable tool broker, worker pool, messages, memory, task graph, build repair and War Room.
- `server/rebuild/` — isolated host worker, stage executor, artifact store and queue.
- `native/android/` — Kotlin Capacitor plugins and Android services.
- `.github/workflows/` — CI, signed candidate and public release workflows.
- `.devcontainer/` — Codespaces worker environment.

### 2.2 Latest GitHub Actions evidence

At audit time, the latest workflow runs for the audited commit were:

- Public Android Release run `52941738736` — **success**.
- CI run `52941738695` — **success**.

The release workflow completed:
- TypeScript typecheck and full test suite.
- Native plugin injector and Shizuku contract checks.
- Web production build.
- Capacitor Android generation and native plugin injection.
- Shizuku dependency resolution.
- Debug APK build and verification.
- Signed release APK build, signing/certificate checks, checksum and release manifest.
- Immutable GitHub Release publication.

The CI workflow completed:
- Web typecheck, lint, tests and production build.
- PostgreSQL Workforce migration verification.
- Android debug APK build and signature verification.

The `v2.1.15` GitHub Release is a stable, non-prerelease release and contains `app-release.apk`, its `.sha256` file and `release-manifest.json`.

**What this proves:** REA's own Android app can be built and signed in GitHub Actions at the audited commit.

**What it does not prove:** The Codespaces host rebuild worker is deployed and reachable, an imported third-party APK can be fully decoded and rebuilt, all changed files are transferred correctly, the output passes every independent gate, or the rebuilt target APK runs on physical Android devices.

### 2.3 Workflow gaps

1. The current CI and public release workflows build REA's Capacitor application. They do not run a complete target-APK reconstruction acceptance fixture through the Codespaces worker.
2. No workflow in the inspected set builds and exercises `server/rebuild/Dockerfile`, starts the container, uploads a representative APK, runs every rebuild stage, downloads the result, and compares it with an expected manifest.
3. The CI PostgreSQL job applies migrations `001`–`016`, while the current repository tree contains migration `017_autonomy_level_4_compile.sql`. The CI verifier and migration coverage need to be brought into exact parity with the current tree.
4. The release workflow verifies REA's APK. It must not be treated as evidence that the target-APK compiler is complete.
5. Physical-device acceptance for Android 12–16 remains a separate gate. The current successful GitHub Actions run is not a substitute for device tests.

---

## 3. Existing decompilation and APK-analysis capabilities

### 3.1 Existing engines

The repository contains the following relevant engines:

- `src/engines/apkEngine.ts`
- `src/engines/extractionWorker.ts`
- `src/engines/extractionWorkerClient.ts`
- `src/engines/decompilerEngine.ts`
- `src/engines/decompilerWorker.ts`
- `src/engines/decompilerWorkerClient.ts`
- `src/engines/binaryXmlDecoder.ts`
- `src/engines/archiveIntegrityEngine.ts`
- `src/engines/apkCompareEngine.ts`
- `src/engines/callGraphEngine.ts`
- `src/engines/explorerEngine.ts`
- `src/features/apkBuild/apkInventory.ts`
- `src/features/apkBuild/apkDigitalTwin.ts`

This is a meaningful foundation for static reverse engineering. The AI tools can trigger extraction/decompilation on demand and query classes, methods, manifests, XML, resources, text assets, call graphs and security findings.

### 3.2 Decompiler limits that must remain explicit

The current decompiler report documents support for standard DEX versions `035`–`040`, multidex inputs, Smali output, Java-like reconstructed text, resource table decoding and binary XML decoding.

Known limitations include:
- DEX `041+`, Compact DEX and hidden/experimental extensions are not fully supported.
- Reserved, unknown or truncated opcodes can produce warnings or partial results.
- Obfuscated symbols remain obfuscated unless the user supplies a matching R8/ProGuard mapping file.
- Java-like output is reconstructed pseudocode. It is not the original Java or Kotlin source and must not be fed back into a compiler as though it were source.
- Resource configuration, qualifier, plural and less common `Res_value` cases can be incomplete or preserved as raw values.
- Static decompilation does not automatically recover runtime-generated code, encrypted payloads, server-side logic, dynamically loaded modules or behavior that only appears after execution.
- Native `.so` files can be inspected and preserved, but their original C/C++ source cannot generally be recovered and recompiled from the binary.

### 3.3 Required decompilation improvements

**P1 — Add a completeness ledger per APK.**

For every archive entry, record:
- Original path, size, compression method, CRC and SHA-256.
- Entry category and decoder/provider used.
- Whether it was decoded, preserved byte-for-byte, partially decoded, unsupported or rejected.
- Warnings and exact reason.
- Whether the entry is editable, rebuildable or preserve-only.

Do not show “100% decompiled” just because extraction finished. Show separate counts for archive extraction, DEX decoding, resource decoding, manifest decoding, native inspection and unsupported/opaque entries.

**P1 — Add an explicit APK compatibility profile.**

Identify:
- DEX version and multidex count.
- APK vs split APK/APKS/XAPK input.
- ABI set and native libraries.
- Resource table and binary XML variants.
- Dynamic-feature and asset-pack indicators.
- Obfuscation and packer indicators.
- Encryption or custom-loader indicators where detectable.
- Signing schemes and certificate identity.

**P1 — Improve unsupported-format handling.**

Use a provider adapter registry with exact tool versions and evidence. A missing parser must produce a visible unsupported result, not empty output that looks like a successful decompilation.

**P2 — Improve large-APK performance.**

Move CPU-heavy DEX/resource parsing to workers/native execution where practical. Add bounded streaming extraction, resumable work, backpressure, memory estimates, cancellation and partial-result persistence. Test realistic 50–250 MB APKs and large multidex applications on lower-memory Android devices.

---

## 4. Existing edit and workspace system

Relevant files include:

- `src/core/editorStorage.ts`
- `src/engines/editorEngine.ts`
- `src/features/workspace/workspaceJournal.ts`
- `src/features/apkBuild/buildSnapshotManager.ts`
- `src/features/apkBuild/buildPersistenceStore.ts`
- `src/features/apkBuild/buildManifestStore.ts`
- `src/features/apkBuild/buildDiffHandoffStore.ts`

The original APK is designed to remain immutable, while edits are stored as working-copy revisions and frozen into build snapshots.

### Required improvements

1. **Create one canonical build input manifest.** It must list the original APK hash, every overlay path, operation, revision ID, content hash, expected old hash, file size, source artifact and dependency impact.
2. **Transfer all overlays, not only the original APK.** The current AI tool `codespace_upload_active_apk` uploads the active APK archive. The AI can send `APPLY_EDITS` content through the stage tool, but the worker's JSON metadata envelope defaults to 2 MiB. This is not a reliable transport for large decoded projects or many changed files.
3. **Add chunked upload for working-copy files and build snapshots.** Use the existing chunked artifact store. Upload each changed file as a binary artifact or a bounded file bundle; validate path, hash, revision, project and snapshot ownership before applying it.
4. **Preserve file-level provenance.** Each staged file must map to a working-copy revision and its source artifact.
5. **Add atomic snapshot freeze.** After freeze, later edits must not mutate the build input. Reject stale revisions and mismatched source hashes.
6. **Do not silently drop unsupported files.** Preserve unknown binary entries unchanged and include them in the final reconciliation report.

---

## 5. Build engine and host-worker audit

### 5.1 Existing build components

The current repository includes:

- `src/engines/rebuildPipelineEngine.ts`
- `src/engines/hostRebuildClient.ts`
- `src/features/apkBuild/buildContracts.ts`
- `src/features/apkBuild/toolchainCapabilities.ts`
- `src/features/apkBuild/buildExecutionBridge.ts`
- `src/features/apkBuild/buildStudioController.ts`
- `src/features/apkBuild/independentApkVerifier.ts`
- `src/features/apkBuild/dexVerifier.ts`
- `src/features/apkBuild/apkPackager.ts`
- `src/features/apkBuild/buildRecoveryScheduler.ts`
- `server/rebuild/hostServer.ts`
- `server/rebuild/stageExecutor.ts`
- `server/rebuild/artifactStore.ts`
- `server/rebuild/jobQueue.ts`
- `server/rebuild/toolchainRunner.ts`

### 5.2 Confirmed blocker: on-device resource compilation is not implemented

`native/android/plugins/ReaApkBuilderPlugin.kt` currently rejects `compileResources()` with `TOOLCHAIN_DEPENDENCY_MISSING` when `libaapt2.so` is absent.

Even if `libaapt2.so` is detected, the current method rejects with `NATIVE_AAPT2_EXECUTION_GATED` because execution is disabled pending Android 12–16 W^X-policy verification.

Therefore:
- The native plugin's Smali/DEX assembly, alignment and signing support does not by itself equal a complete local compiler.
- A full on-device rebuild cannot be advertised as ready for resource/manifest edits.
- The isolated host worker remains the practical route for full resource rebuilds until a real Android-compatible AAPT2 implementation is built and tested.

**Required action:** Either complete and verify ABI-specific Android AAPT2 execution, or keep resource compilation explicitly routed to the isolated host worker. Do not mark the local full compiler `READY` before real device evidence exists.

### 5.3 Host stage executor exists, but stage semantics need consolidation

`server/rebuild/stageExecutor.ts` has real allowlisted handlers for:
- `DECODE_AND_STAGE` — Apktool decode.
- `APPLY_EDITS` — bounded, hash-checked working-copy writes/deletes.
- `ASSEMBLE_DEX` — Smali assembly.
- `REBUILD_RESOURCES` and `PACKAGE_APK` — currently both invoke the Apktool build operation.
- `ZIPALIGN` — runs zipalign and verifies the result.
- `SIGN_APK` — signs using a server-configured signing profile and verifies with apksigner.
- `VERIFY_OUTPUT` — verifies the signature and optionally alignment.

**Gap:** `REBUILD_RESOURCES` and `PACKAGE_APK` are currently aliases that perform the same Apktool build operation. The canonical client pipeline and host stages must be mapped to one explicit execution graph. Each stage must have a unique input/output contract and a clear reason for being separate.

**Required design:**
- `DECODE_AND_STAGE`
- `TRANSFER_AND_VALIDATE_OVERLAYS`
- `APPLY_EDITS`
- `ASSEMBLE_CHANGED_DEX`
- `COMPILE_AND_LINK_RESOURCES`
- `PACKAGE_BASE_AND_SPLITS`
- `ALIGN`
- `SIGN`
- `INDEPENDENT_VERIFY`
- `RECONCILE_AND_PUBLISH`

Some stages can be skipped only when the immutable input manifest proves they are unnecessary. A skipped stage must have a recorded reason and dependency proof.

### 5.4 Critical BuildExecutionBridge integration gaps

In `src/features/apkBuild/buildExecutionBridge.ts`, the bridge defines:
- `uploadArtifactToHost()`
- `downloadAndVerifyHostArtifact()`
- `stageSnapshotToNative()`
- `runBuildPlan()`

However, the inspected `runBuildPlan()` host-worker path:
- Calls the host adapter with `revisions: []`.
- Does not call the bridge's `uploadArtifactToHost()` helper before dispatching host stages.
- Does not provide a complete host-side snapshot/overlay materialization contract in the inspected host-stage call.
- Receives host metadata, but does not consistently obtain the final APK bytes and pass them into the local `verifyBuiltApkIndependently()` call.

This means the existence of the helper methods is not enough to prove that Build Studio's host-worker route can carry the complete real project through every stage.

**Required action:** Make `runBuildPlan()` own the entire host transaction:
1. Freeze snapshot.
2. Upload source APK and all overlays in verified chunks.
3. Ask worker to materialize a worker-side immutable snapshot.
4. Run canonical stages with explicit artifact IDs and relative paths.
5. Download final APK.
6. Verify the downloaded bytes and worker metadata.
7. Run the independent client-side verifier.
8. Persist final artifact, report, hashes and manifest.
9. Only then mark the job successful and expose Download/Install.

Do not require the user or AI to manually assemble a sequence of low-level stage calls.

### 5.5 Critical false-success risk in stage records

The inspected `runBuildPlan()` currently derives a fallback digest by hashing the stage name when a successful stage returns no output digest, and then marks the stage `verificationPassed = true`.

That fallback is not an artifact digest. It can make a stage look verified even when no output artifact hash was returned.

**Required action:**
- Remove synthetic stage-name digests.
- Separate `executionSucceeded` from `outputVerified`.
- Require a real artifact digest and byte size for artifact-producing stages.
- Require stage-specific verification evidence for every stage.
- Do not mark a build artifact `verified: true` unless its actual bytes were verified.
- A successful tool exit with missing output is a failed stage, not a successful build stage.

### 5.6 Independent verifier improvements

`src/features/apkBuild/independentApkVerifier.ts` currently checks:
- ZIP structure.
- Inventory reconciliation (when baseline inventory is supplied).
- 4-byte / 16 KiB alignment.
- Binary AndroidManifest XML structure.
- `resources.arsc` structure.
- DEX integrity and multidex set.
- External APK signature evidence.

The verifier is a good foundation. It must be wired to the actual downloaded output bytes for host builds, and expanded to check:
- Package name, versionCode/versionName and min/target SDK against the intended build manifest.
- Required launchable activity and component declarations.
- ABI and native-library presence/consistency.
- Split-set package/version/signer consistency.
- Resource ID and manifest reference consistency.
- Duplicate archive entries, compression policy and stale signature entries.
- Expected signing certificate and signing schemes.
- Final artifact size/hash, provenance and source-to-output reconciliation.
- Runtime install/launch evidence as a separate gate.

A signature verification result alone does not prove that the APK launches or that all changed features work.

---

## 6. Codespaces and host worker integration

### 6.1 Existing Codespaces support

The repository has:
- `.devcontainer/devcontainer.json`
- `scripts/start-codespace-worker.sh`
- `server/codespacesClient.ts`
- `server/codespaceWorkerClient.ts`
- Server routes under `/api/github/codespaces/worker/*`
- AI tools for Codespaces listing/status/start/stop, worker health, one-stage execution, active APK upload and artifact download.

The Codespaces startup script can start the rootless Docker worker. The devcontainer `postStartCommand` invokes the script in `--auto` mode. Auto-start skips if `REA_REBUILD_BEARER_TOKEN` is not present in Codespaces Secrets.

### 6.2 Deployment is not proven by the current app release workflow

The current GitHub Actions run does not deploy the Codespaces worker or prove that the backend can reach it.

For the live path to work, all of the following must be true:
1. A Codespace exists and is running.
2. Docker is available and the rebuild worker container starts.
3. The worker `/health` reports the required tools as deployed.
4. The Codespace port is reachable over HTTPS from the backend.
5. `REA_REBUILD_WORKER_URL` and `REA_REBUILD_BEARER_TOKEN` are configured on the backend.
6. The configured origin, forwarded port and TLS path match.
7. The signing profile is configured securely if a signed output is required.

The `codespace_start` tool starts the VM. It does not, by itself, prove the Docker worker process is running. The startup hook or an explicit worker-start action is still needed.

**Required action:** Add a backend-to-worker deployment handshake, worker registration, heartbeat, version/capability report and explicit `READY / DEGRADED / OFFLINE / MISCONFIGURED` state. A Codespace being “Available” must not be confused with the compiler being ready.

### 6.3 Critical multi-user ownership concern

`server/rebuild/hostServer.ts` derives one `ownerId` from the configured worker bearer token unless `tokenOwnerId` is set. The Render/backend proxy uses one server-side worker token for requests.

That means worker-side artifact ownership is not automatically tied to the authenticated REA end-user. With one shared worker token, different REA users can map to the same worker owner scope unless an additional tenant-bound identity mechanism is added.

**Required action — P0 security:**
- Keep the worker bearer token server-side.
- Have the authenticated REA backend mint a short-lived, signed, audience-bound tenant assertion for each operation.
- Bind every upload, job, workspace, artifact, download and delete to `userId + projectId + buildId`.
- Validate the assertion at the worker; never trust a client-supplied `ownerId`.
- Use nonces/idempotency keys, expiry, audience and request binding.
- Add cross-user isolation tests proving user A cannot list, read, download, overwrite or delete user B's files or artifacts.
- Prefer per-user/per-project worker scopes or a backend-signed scoped capability over one global artifact owner.

### 6.4 Host worker reliability and supply-chain gaps

The current worker queue is an in-memory `Map`, and the `/v1/rebuild/jobs` endpoints create/read/cancel queue records but are not the same as a durable asynchronous build executor. The stage endpoint executes a requested stage synchronously.

Additional gaps:
- No demonstrated durable stage scheduler with restart-safe checkpoints.
- No worker lease/heartbeat and re-assignment for long-running compiler stages.
- No end-to-end cancellation of a running subprocess proven across the entire stage path.
- Worker stage timeout can be much longer than the Developer AI per-call timeout (the role config uses 60 seconds while the worker stage client allows several minutes). A long stage can outlive the agent tool call.
- The worker's default JSON metadata body limit is 2 MiB, so large overlays should use chunked artifacts rather than inline edit payloads.
- The Docker Compose file sets CPU and PID limits but no explicit memory limit or per-job disk quota.
- Tool downloads in the Dockerfile are version-pinned but the downloaded JARs/tool archives are not all verified against committed SHA-256 checksums before use.
- The host Docker toolchain uses Apktool `2.10.0` and Smali `2.5.2`, while the native plugin dependency path refers to newer Smali/apksig coordinates. The exact versions and supported DEX range need a single tested compatibility matrix.
- Build worker health should report exact tool binary versions and digests, not only a broad toolchain label.

**Required action:** Implement a durable asynchronous job runner with stage-level leases, heartbeats, cancellation, retry classification, dead-letter state, checkpoint hashes, per-job resource quotas, worker restart recovery and an event stream. Store durable job metadata in the existing Workforce/Postgres persistence where appropriate; keep large APK bytes in bounded artifact storage.

---

## 7. AI Chat and Team AI integration

### 7.1 Existing tools and permissions

`src/features/ai/reaAgentTools.ts` declares Codespaces tools:
- `codespace_list`
- `codespace_status`
- `codespace_start`
- `codespace_stop`
- `codespace_worker_health`
- `codespace_run_rebuild_stage`
- `codespace_upload_active_apk`
- `codespace_download_artifact`

The tool catalog in `src/features/ai/multiAgent/agentRegistry.ts` includes the same tools.

The Developer AI role is allowed to:
- Inspect and decompile the active APK.
- Edit working-copy files.
- Check worker health.
- Upload the active APK.
- Run individual rebuild stages.
- Download the resulting artifact.

Lead AI is a planner/coordinator and has read-only/coordination permissions; Developer AI is the build executor. Reviewer AI is intentionally read-only. This is a sound separation of duties, provided the orchestrator assigns build work to Developer and independent verification to Reviewer/Testing.

### 7.2 Main AI orchestration gap

The current AI tool interface exposes **individual build stages**, not one shared, durable, end-to-end build job operation. The Developer system prompt describes a manual sequence of health → upload → decode → apply edits → assemble/package → align → sign → verify → download.

That is fragile for long-running tasks, large projects, worker restarts, timeouts and stage retries.

The top-level chat AI system instruction also contains a legacy reminder that full APK recompilation requires an external host, while later lines describe Codespaces stage tools. This instruction needs to be reconciled so the chat AI does not understate or overstate the actual configured capability.

### 7.3 Required shared build API

Create one authoritative service/API that both Chat AI and Team AI call:

- `start_apk_rebuild`
- `get_apk_rebuild_status`
- `get_apk_rebuild_report`
- `cancel_apk_rebuild`
- `download_verified_apk`
- `retry_failed_build_stage` (only when retry is safe and input hashes still match)

These should be wrappers over the existing BuildExecutionBridge, host worker and durable Workforce infrastructure—not a second independent build engine.

The single build operation should accept:
- Project ID and source APK SHA-256.
- Frozen snapshot ID and revision IDs.
- Build mode (`clean` or `incremental`).
- Target format (`single APK` or `split set`).
- Target API and ABI constraints.
- Signing profile reference (never the secret).
- Requested changes and acceptance criteria.
- User approval state for sensitive signing/install/export actions.

### 7.4 Team AI task model

Use the existing five core agents:

1. **Lead AI:** Creates the build plan, dependency graph, risk list and task assignments.
2. **Developer AI:** Executes decompilation, working-copy edits, build orchestration and repair proposals.
3. **Research AI:** Investigates toolchain/format compatibility and platform-specific build failures.
4. **Reviewer AI:** Independently reviews diffs, signing identity, manifest/resource changes, permissions and build evidence. It must not approve its own work.
5. **Testing AI:** Runs static artifact checks, install/launch tests where devices are available, and feature-specific acceptance tests.

Specialists should be dynamically assigned under these core roles. Do not add a separate parallel build orchestrator or a sixth permanent core agent.

### 7.5 Chat AI parity

Chat AI should call the same shared build service as Team AI. It should not have a separate build pipeline.

The chat experience should:
- Ask for approval only where required (signing with a selected key, install, release/push, or other consequential action).
- Show progress from real persisted stage events.
- Continue polling/resuming after a network interruption.
- Explain exact blockers and unsupported file categories.
- Offer the verified APK download only after all mandatory gates pass.
- Return the APK SHA-256, byte size, package/version metadata, signer certificate digest and verification report.

---

## 8. Signing, identity and installability

The repository correctly documents that the original app's private signing key cannot be recovered from the APK.

Required behavior:
- Preserve original APK and its signature as immutable evidence.
- Remove stale signature entries when rebuilding.
- Sign with a user-supplied keystore or a clearly labelled REA debug/test key.
- Never send private key bytes/passwords to the model, IndexedDB, logs, analytics, Git or general-purpose API payloads.
- Keep signing secrets in Android Keystore, ephemeral native prompts, OS keychain or isolated worker secret mounts.
- Record certificate SHA-256 and signing schemes.
- Warn when the new certificate differs from the original: Android will not permit a normal in-place update of the installed original app.
- Do not silently use a debug key for a public/release output.
- Require explicit user confirmation before install. Do not auto-install.

**Additional required gate:** verify APK signing identity and install/update compatibility before displaying “Installable”. A cryptographically valid APK may still be incompatible with the user's currently installed application because of a different signer or package/version constraints.

---

## 9. Build output, download and device validation

### 9.1 Final artifact contract

A successful build must produce:
- APK or complete split APK set.
- SHA-256 checksum for every artifact.
- Immutable build manifest.
- Source APK hash and revision IDs.
- Exact toolchain identities and versions.
- Stage-by-stage logs with secrets redacted.
- Independent verification report.
- Signer certificate digest and signing schemes.
- Package/version/minSdk/targetSdk/ABI metadata.
- A source-to-output reconciliation report.
- Clear warnings for unsupported or preserved-only entries.

### 9.2 Download flow

1. Worker registers the final artifact under the correct tenant/project/build.
2. Backend verifies ownership and job state.
3. Client downloads using streaming/chunked transfer.
4. Client recomputes SHA-256 and byte size.
5. Client compares them with the worker metadata and build manifest.
6. Client writes the APK atomically to a user-selected destination.
7. Client exposes the Download action only after successful verification.
8. Failed or interrupted downloads resume safely or restart from a verified checkpoint.

### 9.3 Runtime validation

Static verification is necessary but not sufficient. Add optional runtime validation profiles:
- Install on an authorized emulator/device.
- Confirm package identity, version and signer.
- Launch the app and detect immediate crash/ANR.
- Capture logcat and redacted crash details.
- Run smoke tests for launch, navigation, permissions and the changed feature.
- Compare expected behavior with observed behavior.
- Preserve the test device/API/ABI and test-run evidence.

Physical-device testing must be recorded separately from CI and emulator testing.

---

## 10. Security, privacy and abuse resistance

P0 requirements:
- Tenant-bound worker identity and artifact ownership.
- User/project/build-bound signed assertions.
- No client-controlled owner IDs.
- Strict path canonicalization and symlink protection on every operation.
- Archive traversal, decompression bomb, oversized file and duplicate entry protections.
- Secret rejection and redaction at AI, backend, worker and logs.
- No arbitrary shell or command execution from AI tool arguments.
- Allowlisted stage operations only.
- Isolated per-job workspace and cleanup.
- Per-user concurrency, storage and CPU/RAM quotas.
- No cross-project artifact lookup by guessed ID.
- Signing profile permissions and user confirmation.
- Audit every tool call, approval, file edit, build stage, artifact download and install action.

Supply-chain hardening:
- Verify SHA-256 of downloaded tool binaries/JARs.
- Pin container base image by digest where practical.
- Produce SBOM and dependency audit output.
- Scan container and application dependencies.
- Keep build network egress disabled after toolchain provisioning unless a specific stage requires an approved source.
- Record exact tool versions and checksums in build provenance.

---

## 11. Priority gap register

### P0 — Must fix before claiming autonomous full APK rebuild

| ID | Gap | Evidence / location | Required result |
|---|---|---|---|
| P0-01 | No single end-to-end build orchestration API shared by Chat AI and Team AI | AI tool catalog exposes individual Codespaces stages; Developer prompt manually sequences them | One durable `start_apk_rebuild` service used by both AI surfaces |
| P0-02 | BuildExecutionBridge host path does not fully stage source and revisions | `buildExecutionBridge.ts`: host adapter receives `revisions: []`; upload helper is defined but not invoked in inspected `runBuildPlan()` | Upload immutable source and all overlays, then materialize a verified worker snapshot |
| P0-03 | Synthetic digest can be recorded as a successful verified stage | `buildExecutionBridge.ts`: fallback digest hashes the stage name and stage is marked `verificationPassed = true` | Remove fallback; require actual output hash and stage-specific verification |
| P0-04 | Host output is not consistently independently verified from downloaded bytes | `runBuildPlan()` only calls local verifier when `emittedApkBytes` exists; host path returns metadata | Download final APK and run local independent verifier before success |
| P0-05 | Native resource compiler is blocked | `ReaApkBuilderPlugin.kt::compileResources()` rejects even when library is detected | Complete and test Android AAPT2, or route all resource builds to verified host worker |
| P0-06 | Worker artifact ownership is based on a global bearer-token-derived owner | `hostServer.ts::deriveOwnerId()` | Add signed per-user/project/build tenant assertion and cross-user isolation |
| P0-07 | Worker deployment is not proven by CI | Codespaces startup and worker files exist; current CI/release runs do not deploy or execute worker | Worker health handshake and full integration test on the actual deployed worker |
| P0-08 | Stage execution can be falsely represented as verified | `verificationPassed` is set for any successful stage, even without output digest | Separate execution, artifact creation and verification states |
| P0-09 | AI call timeout can be shorter than long build stage | Developer role per-call timeout 60s; worker stage calls allow multi-minute timeout | Async job start/status/cancel with durable event polling and no tool-call blocking |

### P1 — Required for dependable real-world coverage

| ID | Gap | Required result |
|---|---|---|
| P1-01 | Large edit payloads exceed the 2 MiB worker JSON envelope | Chunked file/snapshot overlay upload with hash and path manifest |
| P1-02 | `REBUILD_RESOURCES` and `PACKAGE_APK` are the same Apktool build operation | Canonical stage graph with unique inputs/outputs and proven skip conditions |
| P1-03 | Worker job queue is in-memory and not a durable executor | Persistent queue, worker leases, checkpoints, restart recovery and retry policy |
| P1-04 | Host worker lacks demonstrated per-job memory/disk limits | CPU, RAM, disk, process, time and concurrency quotas |
| P1-05 | Toolchain version/checksum drift | One compatibility matrix for Apktool, AAPT2, Smali/baksmali, apksig, zipalign and JDK |
| P1-06 | Worker Docker downloads are not all checksum-verified | Verify all tool archives/JARs against pinned SHA-256 before installation |
| P1-07 | Split APK/APKS/XAPK rebuild output is not fully proven end-to-end | Build, verify, sign and deliver complete consistent split sets |
| P1-08 | Decompilation completeness is not clearly quantified | Per-entry completeness ledger and explicit unsupported/preserved-only states |
| P1-09 | APK-specific graph/impact integration needs completion | Map DEX/class/method/resource/manifest/native library dependencies to build stages |
| P1-10 | Runtime validation is separate and not demonstrated | Authorized device/emulator install, launch, crash and feature smoke-test evidence |
| P1-11 | AI tool descriptions and system instructions have legacy contradictions | One authoritative capability-aware instruction for chat and all Team agents |
| P1-12 | CI migration list is stale relative to migration 017 in the tree | CI dry-run and apply all current migrations with idempotency checks |
| P1-13 | Current documentation contains stale version/status facts | Regenerate docs from the current source/version and CI evidence |

### P2 — Quality and scale improvements

- Improve DEX 041+/Compact DEX support where technically feasible.
- Improve resource qualifiers, plural and uncommon ARSC value coverage.
- Add large-APK streaming and memory profiling on low-RAM devices.
- Add native library ABI and dynamic feature compatibility analysis.
- Add deterministic/reproducible rebuild checks and binary diff reporting.
- Add fuzzing and property tests for malformed ZIP, DEX, AXML, ARSC and Smali.
- Add multi-browser and Android-version acceptance matrices.
- Add build cost estimates, user quotas, worker lifecycle automation and cleanup observability.

---

## 12. Proposed target architecture

```text
                 USER REQUEST
                      |
            +---------+---------+
            |                   |
         CHAT AI             TEAM AI
            |                   |
            |             Lead AI plans
            |                   |
            +---------+---------+
                      |
             SHARED BUILD SERVICE
                      |
          Durable Build Job / Task Graph
                      |
      +---------------+----------------+
      |               |                |
   Research        Developer        Testing
   compatibility   executes         acceptance
      |               |                |
      +---------------+----------------+
                      |
              Immutable Snapshot
                      |
          Tenant-bound Artifact Gateway
                      |
          Codespaces / Host Worker Pool
                      |
       Decode -> Apply -> DEX/Resources
                      |
           Package -> Align -> Sign
                      |
             Independent Verification
                      |
           Reviewer AI + Test Evidence
                      |
             Final Artifact Registry
                      |
          SHA-256 verified download
                      |
                User's device
```

### Architectural rules

1. Chat AI and Team AI must use the same Build Service and data contracts.
2. Only Developer AI executes edits/builds; Reviewer remains independent and read-only.
3. Lead AI plans and coordinates; Testing AI verifies; Research AI resolves compatibility questions.
4. No AI is allowed to bypass deterministic server policy.
5. Every build is a durable job with immutable inputs and recorded outputs.
6. Every stage is independently verified; no simulated success.
7. Worker execution is tenant-bound, isolated and resource-limited.
8. Original APK bytes are immutable.
9. Download is enabled only after independent verification.
10. Unsupported APK components are preserved unchanged or explicitly block the requested change.

---

## 13. Implementation roadmap

### Phase 0 — Evidence and capability truth
- Confirm the worker deployment and `/health` result.
- Record exact toolchain versions and checksums.
- Correct current documentation and migration-count drift.
- Add a real target-APK fixture corpus with small, multidex, resource-heavy, split, native-library and obfuscated cases.

**Exit gate:** Every capability has an evidence-backed `READY`, `LIMITED`, `BLOCKED` or `UNAVAILABLE` status.

### Phase 1 — One shared autonomous build service
- Implement `start_apk_rebuild`, status, report, cancel, retry and download operations.
- Connect both Chat AI and Team AI to the same API.
- Use existing BuildExecutionBridge and Workforce V2; do not create parallel orchestration.
- Make long-running builds asynchronous and resumable.

**Exit gate:** Chat AI and Team AI can start the same build job and observe the same durable state.

### Phase 2 — Snapshot and transfer correctness
- Upload original APK and all overlay files in verified chunks.
- Materialize immutable worker snapshots.
- Bind source hashes, revision IDs and file hashes.
- Add tenant/project/build-scoped artifact ownership.

**Exit gate:** A worker can reconstruct the exact frozen project with no missing or modified inputs; cross-user access tests pass.

### Phase 3 — Canonical real compiler stages
- Consolidate host/native stage mapping.
- Correct Smali assembly and insertion into the intended DEX paths.
- Separate resource compile/link from final packaging.
- Support multidex and complete split-set handling.
- Add output validation after each stage.

**Exit gate:** Real supported fixtures rebuild with zero untracked dropped entries and no false stage successes.

### Phase 4 — Signing and independent verification
- Complete secure signing profile selection and user confirmation.
- Verify v1/v2/v3/v3.1 as applicable.
- Verify alignment, package metadata, resources, DEX, ABIs, splits and source reconciliation.
- Download final bytes and verify them again on the client.

**Exit gate:** Only independently verified artifacts can be marked installable or downloadable as completed builds.

### Phase 5 — Runtime testing and release-quality delivery
- Add authorized emulator/device installation and launch smoke tests.
- Record crash/ANR/logcat evidence.
- Test Android 12–16 and relevant ABI combinations.
- Add Docker worker integration CI, security tests, SBOM and tool checksum checks.

**Exit gate:** A build report distinguishes static verification, emulator verification and physical-device verification.

### Phase 6 — Performance and broad APK coverage
- Add streaming extraction, incremental compilation, bounded memory and cache.
- Expand DEX/resource/manifest format support.
- Add fuzzing and regression fixture corpus.

**Exit gate:** Publish a support matrix with exact tested formats and size limits.

---

## 14. Acceptance test matrix

| Test | Required outcome |
|---|---|
| Import a supported single-DEX APK | All entries inventoried; no silent omissions |
| Import a multidex APK | Every `classesN.dex` accounted for and validated |
| Import a split APK set | Base/config splits linked and consistency checked |
| Decode an APK with obfuscated names | Obfuscation clearly labelled; mapping file optional |
| Edit one Smali method | Only intended Smali revision changes; DEX is reassembled |
| Edit a resource string | Resource compile/link succeeds on supported worker |
| Edit manifest permission/component | Binary manifest rebuilt and reference checks pass |
| Preserve unknown binary entries | Byte-identical preservation or explicit blocker |
| Upload a large overlay | Chunked transfer resumes and hashes match |
| Worker stops mid-build | Build resumes from verified checkpoint or fails safely |
| User A requests User B artifact | Denied at worker and backend |
| Worker stage returns no artifact | Stage cannot be marked artifact-verified |
| Worker returns altered bytes | Client SHA-256 verification rejects download |
| APK signed with different cert | Warning and update/install guardrail shown |
| Split APK signer mismatch | Build rejected |
| APK passes static checks but crashes on launch | Static and runtime verdicts remain separate |
| Chat AI starts a build | Same shared durable Build Service used by Team AI |
| Team AI starts a build | Lead coordinates; Developer executes; Reviewer/Testing independently verify |
| Build exceeds one AI tool-call timeout | Job continues asynchronously and can be polled/resumed |
| Worker image dependency is modified | Checksum/SBOM policy detects the change |
| CI migration list differs from source tree | CI fails until migration verification is synchronized |

---

## 15. Concrete source areas to modify

The following are existing paths to extend. They are not claims that new files already exist.

### AI and orchestration
- `src/features/ai/reaAgentTools.ts`
- `src/features/ai/multiAgent/agentRegistry.ts`
- `src/features/ai/multiAgent/toolPolicy.ts`
- `server/multiAgent/orchestrator.ts`
- `server/multiAgent/toolBroker.ts`
- `server/multiAgent/durableWorker.ts`
- `server/multiAgent/missionController.ts`
- `server/multiAgent/warRoomBuildBridge.ts`
- `server/multiAgent/buildRepairLoop.ts`

### Build pipeline and transfer
- `src/features/apkBuild/buildExecutionBridge.ts`
- `src/features/apkBuild/buildContracts.ts`
- `src/features/apkBuild/buildSnapshotManager.ts`
- `src/features/apkBuild/buildPersistenceStore.ts`
- `src/features/apkBuild/buildRecoveryScheduler.ts`
- `src/features/apkBuild/independentApkVerifier.ts`
- `src/features/apkBuild/buildStudioController.ts`
- `src/engines/rebuildPipelineEngine.ts`
- `src/engines/hostRebuildClient.ts`

### Host worker and security
- `server/rebuild/hostServer.ts`
- `server/rebuild/contracts.ts`
- `server/rebuild/jobQueue.ts`
- `server/rebuild/artifactStore.ts`
- `server/rebuild/stageExecutor.ts`
- `server/rebuild/toolchainRunner.ts`
- `server/codespaceWorkerClient.ts`
- `scripts/start-codespace-worker.sh`
- `server/rebuild/Dockerfile`
- `server/rebuild/docker-compose.yml`

### Native Android compiler
- `native/android/plugins/ReaApkBuilderPlugin.kt`
- `native/android/plugins/ReaWorkspacePlugin.kt`
- `native/android/plugins/ReaPackageInstallerPlugin.kt`
- `native/android/plugins/ReaCapabilitiesPlugin.kt`
- `scripts/inject-android-plugins.mjs`

### CI and documentation
- `.github/workflows/ci.yml`
- `.github/workflows/android-apk.yml`
- `.github/workflows/android-candidate.yml`
- `scripts/verify-release-policy.mjs`
- `scripts/verify-live-workforce.mjs`
- `docs/REA_APK_RECONSTRUCTION_COMPLETE_AUDIT.md`
- `docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md`
- `docs/REA_AUTONOMOUS_APK_RECONSTRUCTION_MASTER_SPEC.md`
- `docs/ANDROID_APK_BUILD_AND_SIGNING.md`
- `docs/DECOMPILER_ENGINE_REPORT.md`
- `docs/RELEASE_CHECKLIST.md`

---

## 16. Rules for the implementation agents

Before editing source:
1. Re-fetch the current branch and commit; do not assume this audit remains current after new commits.
2. Read the existing implementation and tests for every path being changed.
3. Reuse existing services, tables, queues, contracts and UI; do not duplicate the build engine or workforce.
4. Add an evidence map from each requirement to exact source path, API, test and runtime evidence.
5. Preserve current five core agent IDs, user workflows, app ID and versioning rules.
6. Use additive/backward-compatible migrations.
7. Keep original APKs read-only and all build work in isolated snapshots.
8. Never store signing secrets in AI context, IndexedDB, PostgreSQL, Git or logs.
9. Do not claim a capability is ready because a capability card or unit test says so.
10. Run typecheck, full tests, build, Docker worker integration tests and actual device acceptance where applicable.
11. Do not create a public release until all mandatory gates pass.
12. Do not change repository source during the audit/specification phase unless the user separately authorizes implementation.

---

## 17. Final conclusion

REA already has much of the necessary infrastructure: decompilation, editing, multi-agent collaboration, build contracts, native build operations, host worker stages, artifact transfer helpers, signing, verification and release automation.

The most important remaining work is to **make these components operate as one trustworthy end-to-end system**:

- one shared build orchestrator for Chat AI and Team AI;
- complete snapshot and overlay transfer;
- a real and reachable Codespaces worker;
- durable asynchronous jobs and restart-safe stages;
- a complete resource/manifest compiler route;
- correct output hashes and independent verification;
- strict per-user artifact isolation;
- verified APK download and runtime test evidence.

Once these P0 and P1 gaps are closed and the acceptance matrix passes, REA can truthfully claim autonomous rebuilding for the explicitly supported APK profiles. It should never claim that every Android app can be perfectly decompiled into its original source or rebuilt without limitations.

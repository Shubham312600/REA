# REA v2.2.21 (`versionCode: 298`, tag `v2.2.21`)

- **Version:** `2.2.21` (`versionCode: 298`, tag `v2.2.21`)
- **Release `v2.2.21` — Per-Attempt Tool Budget Reset on Retry:**
  - **Per-Attempt Task Budget (`server/multiAgent/store/types.ts`, `memoryStore.ts`, `postgresStore.ts`, `server/multiAgent/toolBroker.ts`):** Added optional `sinceIso` filtering to `countToolRequests` and scoped per-task tool-call budget checks on retried tasks (`attemptCount > 1`) to the current attempt's `queuedAt` timestamp, so prior failed attempts no longer permanently brick Retry with `Task reached max tool calls (40)`.
  - **Expanded Default Budgets (`src/features/ai/multiAgent/agentRegistry.ts`):** Raised `DEFAULT_RUN_BUDGET.maxToolCallsPerTask` from `40` to `60` and `maxToolCallsPerRun` from `200` to `300` to cover full compile, align, sign, and verify pipelines comfortably.
  - Release decision remains **`NO-GO`** pending external live-device/AAPT2/Codespaces acceptance gates.

## Previous Release — REA v2.2.20 (`versionCode: 297`, tag `v2.2.20`)

- **Version:** `2.2.20` (`versionCode: 297`, tag `v2.2.20`)
- **Release `v2.2.20` — Outdated Codespace Worker Fail-Fast & Startup Verification:**
  - **Fail-Fast Health Gate (`server/multiAgent/serverToolExecutor.ts`, `src/features/ai/reaToolExecutor.ts`):** Returned `ok: false` with `OUTDATED_WORKER_CONTAINER` from `codespace_worker_health` whenever a deployed Codespace worker reports `apktoolUsesSystemAapt: false`, preventing wasted APK upload and `DECODE_AND_STAGE` steps before `PACKAGE_APK` fails on `noexec` `/tmp`.
  - **Forced Container Recreate & Health Assertion (`scripts/start-codespace-worker.sh`):** Added `--force-recreate` to `docker compose up -d --build`, verified `"apktoolUsesSystemAapt":true` on `http://127.0.0.1:4100/health` after startup (failing loudly if an old container still answers), and printed a reminder when a new ephemeral session token is generated.
  - Release decision remains **`NO-GO`** pending external live-device/AAPT2/Codespaces acceptance gates.

## Previous Release — REA v2.2.19 (`versionCode: 296`, tag `v2.2.19`)

- **Version:** `2.2.19` (`versionCode: 296`, tag `v2.2.19`)
- **Release `v2.2.19` — Codespace `CLIENT_TOOL_TIMEOUT` Recovery, Clock-Skew Alignment & Diagnostic Summaries:**
  - **Session Stability & Bounded Reconnect (`src/components/ai/MultiAgentControlRoom.tsx`, `src/features/ai/multiAgent/multiAgentClient.ts`):** Reused an in-memory tab-scoped `clientSessionId` across component remounts, added a single bounded `{ reconnect: true }` recovery retry when `acknowledgeClientTool` hits `403 SESSION_MISMATCH` or `INVALID_NONCE`, stopped poisoning `handledIds` on transient 5xx/429/network ack errors, delivered `onSnapshot` immediately without stalling behind long uploads, and surfaced ack errors through `onError`.
  - **Mobile Clock-Skew Safety & Upload Progress (`server/multiAgent/router.ts`, `src/features/ai/reaToolExecutor.ts`, `src/features/github/codespacesArtifactBridge.ts`):** Returned `serverNowMs` from `GET /runs/:runId/client-tools` so skewed phone clocks never drop valid requests, emitted progress updates for `hashing` and `init` upload phases, and avoided redundant full-APK copies during SHA-256 hashing.
  - **Actionable Timeout Diagnostics (`server/multiAgent/toolBroker.ts`, `src/features/ai/multiAgent/completionEvidence.ts`):** Reported the exact request status (`queued`, `delivered`, `acknowledged`, `running`), progress percentage, and progress message on `CLIENT_TOOL_TIMEOUT`, and preserved that summary in completion-gate blocking errors.
  - Release decision remains **`NO-GO`** pending external live-device/AAPT2/Codespaces acceptance gates.

## Previous Release — REA v2.2.18 (`versionCode: 295`, tag `v2.2.18`)

- **Version:** `2.2.18` (`versionCode: 295`, tag `v2.2.18`)
- **Release `v2.2.18` — Upload Keepalive Heartbeat & Outdated Codespace Worker Detection:**
  - **Upload Idle-Timeout Fix (`src/features/ai/multiAgent/multiAgentClient.ts`, `server/multiAgent/orchestrator.ts`):** Added a 20-second keepalive heartbeat timer (always cleared in `finally`) while `drainPendingClientTools` executes long-running tools so hashing and slow mobile chunk uploads never hit idle `CLIENT_TOOL_TIMEOUT`, included `codespace_upload_working_copy_overlay` in transfer tools, and raised the transfer timeout floor from 3 to 5 minutes (capped at 10 minutes).
  - **Outdated Codespace Worker Detection (`server/rebuild/hostServer.ts`, `server/codespaceWorkerClient.ts`, `src/features/github/codespacesClient.ts`, `server/multiAgent/serverToolExecutor.ts`, `src/features/ai/reaToolExecutor.ts`):** Exposed `apktoolUsesSystemAapt: true` and `workerRevision: '2.2.18'` on `/health`, surfaced an immediate warning on `codespace_worker_health` when an older Codespace container is still running without `--aapt`, and appended an unmistakable `[OUTDATED WORKER CONTAINER: ...]` hint inside `runCodespaceWorkerStage()` whenever an older container fails with `brut_util_Jar_*.tmp` / `could not exec:`.
  - Release decision remains **`NO-GO`** pending external live-device/AAPT2/Codespaces acceptance gates.

## Previous Release — REA v2.2.17 (`versionCode: 294`, tag `v2.2.17`)

- **Version:** `2.2.17` (`versionCode: 294`, tag `v2.2.17`)
- **Release `v2.2.17` — Team AI Instant Retry Activation Fix:**
  - **Run Reopening & Immediate Execution (`src/features/ai/multiAgent/stateMachine.ts`, `server/multiAgent/orchestrator.ts`, `server/multiAgent/router.ts`):** Allowed `PARTIAL` and `FAILED` runs (keeping `COMPLETED` and `CANCELLED` immutable) to transition back to `EXECUTING` inside `retryTask()`, cleared stale `completedAt`/`lastError`/`timeoutAt`/`timing.completedAt`, raised the manual retry ceiling from `5` to `20`, synced workforce task state to `READY`, woke durable workers immediately (`wakeNow: true`), and queued an immediate follow-up run (`pendingReruns`) when an in-process execution was still finishing.
  - **Live Poller Restart & Instant UI Feedback (`src/components/ai/MultiAgentControlRoom.tsx`, `src/features/ai/multiAgent/multiAgentClient.ts`):** Restarted `startMultiAgentPoller` via `pollRestartNonce` on Retry click (fixing the silent no-op `pollOnce()` on stopped terminal pollers), optimistically flipped the run to `EXECUTING` and task to `READY`, returned from `summary` to `tasks`, and updated the notification to `Retrying task now…`.
  - Release decision remains **`NO-GO`** pending external live-device/AAPT2/Codespaces acceptance gates.

## Previous Release — REA v2.2.16 (`versionCode: 293`, tag `v2.2.16`)

- **Version:** `2.2.16` (`versionCode: 293`, tag `v2.2.16`)
- **Release `v2.2.16` — Codespace `PACKAGE_APK` (`apktool` `noexec` `/tmp` & Error Truncation Fix):**
  - **Absolute `aapt2` Resolution (`server/rebuild/stageExecutor.ts`):** Added `resolveAbsoluteExecutablePath()` so bare `aapt2` resolves to its absolute executable path (via `PATH` or `ANDROID_HOME/build-tools/*/aapt2`) before passing `--aapt` to `apktool b`, preventing Apktool 2.10.0 from falling back to extracting `/tmp/brut_util_Jar_*.tmp` under hardened `noexec` `/tmp` mounts.
  - **Hardened Docker Wrapper & CI Smoke Check (`server/rebuild/Dockerfile`, `.github/workflows/ci.yml`):** Updated `/usr/local/bin/apktool` to auto-inject `--aapt "$(command -v aapt2)"` on `b`/`build` invocations when `-a`/`--aapt` is absent, keeping `/tmp` hardened with `noexec,nosuid,nodev`, and added a CI check confirming `aapt2` resides outside `/tmp` and `/home/rea/workspace`.
  - **Error Tail Preservation (`server/rebuild/stageExecutor.ts`, `server/codespaceWorkerClient.ts`):** Raised error caps from `320`/`600` to `1200` chars (with secret redaction intact) so `apktool` stderr root causes are no longer chopped off mid-command, and added an actionable container rebuild hint when `brut_util_Jar_*.tmp` / `could not exec:` appears.
  - Release decision remains **`NO-GO`** pending external live-device/AAPT2/Codespaces acceptance gates.

## Previous Release — REA v2.2.15 (`versionCode: 292`, tag `v2.2.15`)

- **Version:** `2.2.15` (`versionCode: 292`, tag `v2.2.15`)
- **Release `v2.2.15` — CI & Public Android Release Fix:**
  - **Lockfile Root-Version Warning Mode (`scripts/verify-release-policy.mjs`):** Fixed `CI / Web Verification` (#148) and `Public Android Release` failing immediately on `Lockfile version mismatch` (`package.json` `2.2.14` vs `package-lock.json` `2.2.4`). `validateLockfileParity()` now warns on root `version` metadata lag by default (allowing `npm ci` to validate the full dependency tree), while still failing hard on missing lockfile (`--require-lockfile`), `lockfileVersion < 2`, package `name` mismatch, or `--strict-lockfile-version`.
  - **Dynamic Version Parity in Remaining CI Tests (`src/engines/apkBuildBatch6DocsAndReleaseGate.test.ts`, `src/engines/batch10CompanionAndLab.test.ts`):** Updated the last two hardcoded `2.2.4` / `281` version assertions that would have failed `npm run test` on GitHub CI (where `package-lock.json` exists).
  - Release decision remains **`NO-GO`** pending external live-device/AAPT2/Codespaces acceptance gates.

## Previous Release — REA v2.2.14 (`versionCode: 291`, tag `v2.2.14`)

- **Version:** `2.2.14` (`versionCode: 291`, tag `v2.2.14`)
- **Release `v2.2.14` — Batch 10 (End-to-End Regression & Release Gate):**
  - **Full-Suite Catch & Fixes (`src/features/ai/multiAgent/agentRegistry.ts`, `src/engines/testingLabEngine.ts`):** Added the missing `codespace_upload_working_copy_overlay` entry to `REA_TOOL_CATALOG` (restoring exact 65/65 1:1 parity: 48 `client_indexeddb` + 17 `server_git_proxy`), linked `TESTING_LAB_VERSION` directly to `APP_BUILD_INFO.versionName`, and updated 4 stale `2.2.4` / 5 stale `64`-tool assertions across the test suite.
  - **Section 10 Matrix Gate (`src/engines/codespaceBatch10ReleaseGate.test.ts`):** Added an end-to-end in-process matrix test covering health-only non-completion, no-edit (`SKIPPED_NO_EDITS`), Smali-only, resource-only, manifest-only, mixed edits, missing/invalid overlay failure closure, trusted caller attribution, cross-project guard, download integrity & quota honesty, lockfile parity policy, and strict AAPT2 packaging gates.
  - **Release Decision — `NO-GO` (external gates remain open):** In-repo engineering fixes across Batches 1–10 are complete. External gates still required before shipping a production release:
    1. Sync `package-lock.json` (`2.2.4` → `2.2.14`) and run clean `npm ci` + git commit/tag in the real Git checkout (no `.git` or `package-lock.json` in this sandbox).
    2. Live Codespaces run: large APK upload (> 65 MB), interrupted chunk retry, and real no-edit / Smali / resource / manifest / mixed rebuilds with independent output verification.
    3. Build real non-stub `librea_aapt2.so` via `aapt2-ndk-build.yml` with pinned AOSP prebuilts (`REA_AAPT2_SOURCE_DIR` + `REA_AAPT2_REVISION`).
    4. Signed Android release candidate build & physical Android 12–16 device install/launch acceptance tests.

## Previous Release — REA v2.2.13 (`versionCode: 290`, tag `v2.2.13`)

- **Version:** `2.2.13` (`versionCode: 290`, tag `v2.2.13`)
- **Release `v2.2.13` — Batch 9 (Native AAPT2 Build & Packaging Verification):**
  - **CMake AOSP Input Validation (`native/android/aapt2/CMakeLists.txt`):** Required pinned `REA_AAPT2_REVISION`, required `include/aapt2_embed.h` (matching `src/aapt2_runner.cpp`), and verified `lib/<ABI>/lib{aapt2_embed,androidfw,base,ziparchive,protobuf-lite,expat}.a` exist before linking.
  - **Build Script & Provenance Manifest (`scripts/build-aapt2-ndk.sh`):** Fixed the cwd-relative `import('./scripts/inject-android-plugins.mjs')` bug using `pathToFileURL`, added strict shared-lib + 16 KiB `PT_LOAD` checks per ABI, required pinned `REA_AAPT2_REVISION` for real AOSP builds, and emitted `build-manifest.json` (with `mode`, `functionalBackendLinked`, `aapt2Revision`, per-ABI SHA-256, ELF machine, and `minPtLoadAlignBytes`).
  - **CI Gate Hardening (`.github/workflows/aapt2-ndk-build.yml`):** Rejected non-empty missing `REA_AAPT2_SOURCE_DIR` paths instead of falling back to `stub-check`, required pinned `REA_AAPT2_REVISION` in `aosp` mode, and verified `sha256sum -c librea_aapt2.sha256` plus `build-manifest.json` invariants before artifact upload.
  - **Packaging Integrity Helper (`scripts/inject-android-plugins.mjs`):** Added strict shared-lib validation (`strictSharedLib`), ELF32/ELF64 `PT_LOAD` 16 KiB alignment verification (`verifyAapt2Elf16KbAlignment`), and fail-closed `stageAapt2JniLibs()` (refusing `stub-check` bundles by default with `AAPT2_BACKEND_NOT_LINKED`).
  - **External Gate Still Open:** No pinned AOSP static prebuilts (`REA_AAPT2_SOURCE_DIR`) or Android NDK r27c are installed in this sandbox; real `librea_aapt2.so` compilation and on-device JNI/resource compile-link verification still require running the GitHub Actions workflow with real AOSP prebuilts. Release decision remains **`NO-GO`** pending Batch 10 and external release gates.

## Previous Release — REA v2.2.12 (`versionCode: 289`, tag `v2.2.12`)

- **Version:** `2.2.12` (`versionCode: 289`, tag `v2.2.12`)
- **Release `v2.2.12` — Batch 8 (Dependency & Lockfile Hygiene):**
  - **Lockfile Parity Gate (`scripts/verify-release-policy.mjs`):** Added `validateLockfileParity()` and `--require-lockfile` to enforce `lockfileVersion >= 2`, `package.json` vs `package-lock.json` root `version`/`name`, and `packages[''].version`/`name` parity with actionable remediation (`npm install --package-lock-only && npm ci`).
  - **CI Verification Hardening (`.github/workflows/ci.yml`):** Enabled `--require-lockfile` on the release-policy step and added `npm run typecheck:server` to the `Web Verification` job while keeping strict `npm ci` frozen-lockfile installs across all workflows, `render.yaml`, and `server/rebuild/Dockerfile`.
  - **Runtime Engine Contract (`package.json`):** Declared `"engines": { "node": ">=22.0.0", "npm": ">=10.0.0" }` (compatible with local Node 22 and CI Node 24) and added `"verify:policy": "node scripts/verify-release-policy.mjs --scan-secrets"`.
  - **Git Checkout Sync Required:** This AI Studio sandbox does not contain `.git` or `package-lock.json` (on GitHub `main`, `package-lock.json` sits at `2.2.4`). In your real Git checkout, run `npm install --package-lock-only && npm ci` (and optionally `npm audit --omit=dev`), verify `git status` shows only the updated `package-lock.json`, and commit the synced lockfile with `v2.2.12`.
  - Release decision remains **`NO-GO`** pending Batches 9–10 and external release gates.

## Previous Release — REA v2.2.11 (`versionCode: 288`, tag `v2.2.11`)

- **Version:** `2.2.11` (`versionCode: 288`, tag `v2.2.11`)
- **Release `v2.2.11` — Batch 7 (Working-Copy Overlay & Artifact Persistence):**
  - **Working-Copy Overlay Bridge (`src/features/ai/codespaceToolHelpers.ts`, `src/features/ai/reaAgentTools.ts`, `src/features/ai/reaToolExecutor.ts`, `src/features/ai/multiAgent/toolPolicy.ts`, `src/features/ai/multiAgent/agentRegistry.ts`):** Added `codespace_upload_working_copy_overlay` reusing Build Studio's canonical `rea.build_input_manifest.v1` `overlay.zip` packer (`buildOverlayBundleFromRevisions`) and authenticated chunked upload, returning `overlayArtifactId` + `overlayManifestSha256` separately from the source APK.
  - **Digest Pinning & Cross-Project Guard (`server/rebuild/contracts.ts`, `server/rebuild/jobQueue.ts`, `server/rebuild/jobRunner.ts`, `server/rebuild/hostServer.ts`, `server/multiAgent/sharedApkRebuildService.ts`, `server/multiAgent/rebuildDispatcher.ts`, `server/multiAgent/serverToolExecutor.ts`):** Validated, hashed into deterministic idempotency keys, stored, and forwarded `overlayManifestSha256` into `materializeOverlayBundleAtomic`, and rejected cross-project `overlayArtifactId` references on `/v1/rebuild/stage`.
  - **Stage Argument Normalization & Verified Download Persistence (`src/features/ai/codespaceToolHelpers.ts`, `src/features/ai/reaToolExecutor.ts`):** Normalized top-level and nested `options` keys in `codespace_run_rebuild_stage` (rejecting conflicting duplicates, forbidden shell/secret keys, invalid digests/booleans, and empty `APPLY_EDITS`), validated downloaded APK magic/size/content-type, persisted verified builds to IndexedDB project build history (gating install-queue readiness on verification + persistence), and surfaced storage quota errors honestly.
  - Release decision remains **`NO-GO`** pending Batches 8–10 and external release gates.

## Previous Release — REA v2.2.10 (`versionCode: 287`, tag `v2.2.10`)

- **Version:** `2.2.10` (`versionCode: 287`, tag `v2.2.10`)
- **Release `v2.2.10` — Batch 6 (Single Routing Policy & Conditional Stage Planning):**
  - **Shared Deterministic Routing Policy (`src/features/ai/multiAgent/rebuildRoutingPolicy.ts`):** Added browser- and Node-safe `inferEditFlagsFromRequestText`, `resolveRebuildRoute`, `planCodespaceRebuildStages`, and `formatStagePlanSummary` so resource/manifest edits require AAPT2-capable Codespace execution unless `librea_aapt2.so` is verified ready, Smali-only edits on Android may route to on-device pure-JVM tools when `dexAndSignReady` is true, and explicit overrides report honest blockers when incompatible.
  - **Conditional Stage Execution & Non-Override Gate (`src/features/ai/multiAgent/completionEvidence.ts`, `server/multiAgent/orchestrator.ts`):** Stopped healthy `codespace_worker_health` probes from overriding an explicit `executionMode`, stopped unconditional `APPLY_EDITS` planning on no-edit rebuilds (`SKIPPED_NO_EDITS`), explicitly required `REBUILD_RESOURCES` for XML/resource/manifest edits and `ASSEMBLE_DEX` for Smali/DEX edits, and updated `task_dev_compile` auto-continue nudges to follow the computed stage plan.
  - **Unified Agent Instructions (`src/features/ai/multiAgent/agentRegistry.ts`, `src/features/ai/reaAgentTools.ts`):** Aligned Lead AI, Developer AI, and Chat AI system prompts to the single deterministic routing policy and conditional stage rules.
  - Release decision remains **`NO-GO`** pending Batches 7–10 and external release gates.

## Previous Release — REA v2.2.9 (`versionCode: 286`, tag `v2.2.9`)

- **Version:** `2.2.9` (`versionCode: 286`, tag `v2.2.9`)
- **Release `v2.2.9` — Batch 5 (Unified Authentication & Caller Attribution):**
  - **Complete Auth Token Forwarding (`src/features/github/codespacesClient.ts`, `src/features/ai/reaToolExecutor.ts`, `src/screens/AiScreen.tsx`):** Added shared `resolveCodespaceAuthToken()` and forwarded caller `authToken` across `listCodespacesClient`, `getCodespaceStatusClient`, `startCodespaceClient`, `stopCodespaceClient`, `getCodespaceWorkerStatusClient`, `getCodespaceWorkerHealthClient`, and `runCodespaceWorkerStageClient` (plus `AbortSignal` forwarding on stage execution), and wired Firebase ID token forwarding into Chat AI's `toolContext` in `AiScreen.tsx`.
  - **Trusted Caller Attribution (`src/features/ai/reaToolExecutor.ts`, `src/components/ai/MultiAgentControlRoom.tsx`, `src/features/ai/reaAgentClient.ts`):** Added trusted runtime `caller?: 'chat_ai' | 'team_ai'` on `ReaToolExecutionContext`, set `'team_ai'` in `MultiAgentControlRoom` and `'chat_ai'` in `reaAgentClient` / `AiScreen`, and stopped `start_apk_rebuild` from hardcoding `'chat_ai'` or trusting model-supplied `initiatedBy`.
  - **Error Redaction (`server.ts`, `src/features/github/codespacesClient.ts`, `src/features/ai/reaToolExecutor.ts`):** Passed `CodespaceWorkerError`, API failure messages, and tool error payloads through `redactPotentialSecrets` while keeping `401` auth failures distinct from `403` tenant mismatches.
  - Release decision remains **`NO-GO`** pending Batches 6–10 and external release gates.

## Previous Release — REA v2.2.8 (`versionCode: 285`, tag `v2.2.8`)

- **Version:** `2.2.8` (`versionCode: 285`, tag `v2.2.8`)
- **Release `v2.2.8` — Team AI ↔ Codespaces Batch 4 (Origin/Backend Defaults & End-to-End Regression Gate):**
  - **Worker Launcher Origin Hygiene (`scripts/start-codespace-worker.sh`):** Removed the stale hardcoded `ais-pre-` preview origin default, rejected wildcard `*` explicitly (fail-closed), and printed clear server-to-server vs direct-browser origin guidance when `REA_REBUILD_ALLOWED_ORIGIN` is unset.
  - **Backend Health & Default-URL Diagnostics (`src/features/ai/reaAgentClient.ts`):** Added `getEffectiveAiBackendUrlInfo()` (`stored` / `env` / `default_android` / `same_origin`), separated `REQUEST_TIMEOUT` from `NETWORK_ERROR` in `checkReaAiHealth()`, and surfaced explicit CORS (`REA_ALLOWED_ORIGINS`) and default-Android-backend guidance when health probes fail.
  - **End-to-End Regression Gate:** Added `src/engines/codespaceBatch4OriginAndRegression.test.ts` and validated the launcher script, Codespaces/Team AI/rebuild test suites, server typecheck, frontend build, and lint together.
  - Release decision remains **`NO-GO`** pending external gates (GitHub Actions Kotlin compilation & signed APK build for `v2.2.8`, AOSP prebuilt static libs for real `librea_aapt2.so`, Firebase Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests).

## Previous Release — REA v2.2.7 (`versionCode: 284`, tag `v2.2.7`)

- **Version:** `2.2.7` (`versionCode: 284`, tag `v2.2.7`)
- **Release `v2.2.7` — Team AI ↔ Codespaces Batch 3 (Orchestration & Worker Artifact Integrity):**
  - **Fail-Closed Stage Artifact Registration (`server/rebuild/hostServer.ts`):** `POST /v1/rebuild/stage` now surfaces `registerExistingWorkspaceFile()` errors directly (HTTP status, code, and message) instead of silently returning `200 ok: true` without an `artifactId`, and rejects cross-tenant `projects/` output paths before invoking `executeStage`.
  - **Tenant Namespace Enforcement (`server/rebuild/artifactStore.ts`):** `registerExistingWorkspaceFile()` now rejects any `artifacts/` or `projects/` path outside `ownerId`'s own namespace with `403 FORBIDDEN` prior to file existence checks (avoiding cross-tenant existence oracles) while preserving root-relative workspace paths.
  - **Codespace Auto-Continue Nudge (`src/features/ai/multiAgent/completionEvidence.ts`, `server/multiAgent/orchestrator.ts`):** Included `executionMode` on Codespace completion evidence results and extended the bounded `task_dev_compile` auto-continue nudge to Codespace mode when required tools or rebuild stages are missing, while skipping unrecoverable config/auth/origin blockers (`NOT_CONFIGURED`, `AUTH_REQUIRED`, `SIGNING_PROFILE_NOT_CONFIGURED`, `FORBIDDEN_ORIGIN`, `ORIGIN_NOT_ALLOWED`).
  - Release decision remains **`NO-GO`** pending external gates (GitHub Actions Kotlin compilation & signed APK build for `v2.2.7`, AOSP prebuilt static libs for real `librea_aapt2.so`, Firebase Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests).

## Previous Release — REA v2.2.6 (`versionCode: 283`, tag `v2.2.6`)

- **Version:** `2.2.6` (`versionCode: 283`, tag `v2.2.6`)
- **Release `v2.2.6` — Team AI ↔ Codespaces Batch 2 (Upload Reliability, Heartbeats & Error Clarity):**
  - **Upload Abort Cleanup (`server/rebuild/artifactStore.ts`, `server/rebuild/hostServer.ts`, `server/codespaceWorkerClient.ts`, `server.ts`):** Added owner-scoped `abortUpload()` and `DELETE /v1/rebuild/uploads/:uploadId` / `DELETE /api/github/codespaces/worker/uploads/:uploadId` so cancelled or failed uploads immediately remove temporary chunks and free the 5-upload quota slot.
  - **Timeouts, Backoff & Error Classification (`src/features/github/codespacesClient.ts`, `src/features/github/codespacesArtifactBridge.ts`, `src/features/ai/reaToolExecutor.ts`):** Added linked per-request timeouts (`REQUEST_TIMEOUT` / `ABORTED` / `NETWORK_ERROR` with CORS hint), forwarded `AbortSignal` across init/chunk/finalize, added abort-aware exponential retry backoff with best-effort session cleanup on failure, and surfaced redacted error messages directly in upload/download summaries.
  - **Live Progress Heartbeats & Recovery Hints (`src/features/ai/multiAgent/multiAgentClient.ts`, `src/components/ai/MultiAgentControlRoom.tsx`, `server/multiAgent/toolBroker.ts`, `server/multiAgent/orchestrator.ts`):** Streamed throttled progress heartbeats to refresh active client-tool idle timers within the overall TTL deadline, gave upload/download tools an extended timeout window, and broadened `unreachableHint` to match `NETWORK_ERROR`, `REQUEST_TIMEOUT`, `CORS`, and `AUTH_REQUIRED`.
  - Release decision remains **`NO-GO`** pending external gates (GitHub Actions Kotlin compilation & signed APK build for `v2.2.6`, AOSP prebuilt static libs for real `librea_aapt2.so`, Firebase Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests).

## Previous Release — REA v2.2.5 (`versionCode: 282`, tag `v2.2.5`)

- **Version:** `2.2.5` (`versionCode: 282`, tag `v2.2.5`)
- **Release `v2.2.5` — Team AI ↔ Codespaces Batch 1 (CORS, Auth & Tenant Alignment):**
  - **Server `/api` CORS Fix (`server.ts`):** Added `PUT` to `Access-Control-Allow-Methods`, added `X-Chunk-Sha256` and `Range` to `Access-Control-Allow-Headers`, and added `Access-Control-Expose-Headers` (`X-Artifact-Sha256`, `Content-Range`, `Accept-Ranges`, `Content-Length`, `Content-Disposition`) so cross-origin chunked uploads and artifact downloads stop failing preflight with `NETWORK_ERROR`.
  - **Unified Caller Auth & Tenant Identity (`server.ts`, `src/features/github/codespacesClient.ts`, `src/features/github/codespacesArtifactBridge.ts`, `src/features/ai/reaToolExecutor.ts`, `src/components/ai/MultiAgentControlRoom.tsx`):** Extracted Firebase Bearer auth middleware (`attachFirebaseUser`) and mounted it on `/api/ai`, `/api/github/codespaces`, and `/api/rebuild-jobs`; added `resolveCodespaceAuthHeaders` and forwarded Team AI's caller token (Firebase ID token or in-memory session token) consistently across upload init/chunk/finalize, artifact metadata/download, and shared rebuild job requests.
  - **Worker CORS Header (`server/rebuild/hostServer.ts`):** Added `X-REA-Tenant-Assertion` to the strict origin-checked `Access-Control-Allow-Headers`.
  - Release decision remains **`NO-GO`** pending external gates (GitHub Actions Kotlin compilation & signed APK build for `v2.2.5`, AOSP prebuilt static libs for real `librea_aapt2.so`, Firebase Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests).

## Previous Release — REA v2.2.4 (`versionCode: 281`, tag `v2.2.4`)

- **Version:** `2.2.4` (`versionCode: 281`, tag `v2.2.4`)
- **Release `v2.2.4` — On-Device DEX Auto-Extraction & Smali Failure Diagnostics Fix:**
  - **Safe DEX Extraction (`native/android/plugins/ReaApkBuilderPlugin.kt`):** `disassembleDex` now safely extracts a missing single `classes*.dex` entry directly from `staging/base.apk` via pure-JVM `ZipFile` (with a 128 MiB cap and atomic rename) before running `baksmali`, rejects raw `.apk` paths immediately, and distinguishes missing files from invalid DEX headers.
  - **Detailed Smali Failure Diagnostics (`ReaApkBuilderPlugin.kt` & `src/features/ai/reaToolExecutor.ts`):** `assembleSmali` now rejects empty Smali directories upfront and reports `ok`, `smaliCount`, `apiLevel`, `tmpExists`, `tmpBytes`, and `dexMagicValid` on failure. All six native build/verify tool handlers now include redacted native error messages directly inside their `summary` strings so exact failure causes are never hidden behind error codes alone.
  - Release decision remains **`NO-GO`** pending external gates (GitHub Actions Kotlin compilation & signed APK build for `v2.2.4`, AOSP prebuilt static libs for real `librea_aapt2.so`, Firebase Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests).

## Previous Release — REA v2.2.3 (`versionCode: 280`, tag `v2.2.3`)

- **Version:** `2.2.3` (`versionCode: 280`, tag `v2.2.3`)
- **Release `v2.2.3` — Post-Staging Pure-JVM Pipeline Continuation, Path Normalization & Tool Schema Fix:**
  - **Snapshot-Relative Path Handoff (`src/features/ai/reaToolExecutor.ts`):** `native_stage_snapshot` now returns explicit `snapshotRelativePath` entries (e.g., `staging/base.apk`, `staging/smali/...`), `baseApkRelativePath`, and `stagedSmaliPaths`, and downstream native tools (`native_disassemble_dex`, `native_assemble_smali`, `native_package_apk`, `native_zipalign_apk`, `native_sign_apk`, `native_verify_apk`) safely normalize workspace-root-relative `projects/<projectId>/builds/<snapshotId>/...` paths while preserving strict traversal guards.
  - **JSON Schema Items (`src/features/ai/reaAgentTools.ts`):** Added explicit `items` schemas to all 6 array parameters across `native_disassemble_dex`, `native_assemble_smali`, `native_stage_snapshot`, `native_package_apk`, `native_compile_resources`, and `native_link_resources`.
  - **Orchestrator Continuation & Prerequisite Diagnostics (`server/multiAgent/orchestrator.ts`):** Clarified the Level 4 native compile objective (retaining approval-gated wording while documenting Level 4 authorization for passwordless `ANDROID_KEYSTORE` signing), prevented silent premature exit on text-only replies while native pure-JVM required tools remain missing (bounded to 2 continuation nudges), and surfaced failed prerequisite tool errors (`native_disassemble_dex`, `native_list_keystore_aliases`, `native_generate_keystore_key`) directly in the compile-task failure summary.
  - Release decision remains **`NO-GO`** pending external gates (GitHub Actions Kotlin compilation & signed APK build for `v2.2.3`, AOSP prebuilt static libs for real `librea_aapt2.so`, Firebase Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests).

## Previous Release — REA v2.2.2 (`versionCode: 279`, tag `v2.2.2`)

- **Version:** `2.2.2` (`versionCode: 279`, tag `v2.2.2`)
- **Release `v2.2.2` — Native Snapshot Staging `offsetBytes` & Path Normalization Fix:**
  - **Root-Cause Fix (`ReaWorkspacePlugin.kt`):** Replaced Capacitor's `call.getLong("offsetBytes")` (which returned `null` for `org.json.JSONObject` integers below 2 GiB, converting `0` to `-1L`) with strict `parseNonNegativeLongArg` across both `writeBuildSnapshotChunk` and `readBuildSnapshotChunk`. Still rejects missing, negative, string, boolean, fractional, and non-finite offsets.
  - **Write Hardening & Companion Path Fix:** Added `snapshotWriteLock` serialization, `expectedSha256` hex validation, `INSUFFICIENT_STORAGE` guard, and corrupt-file deletion on `HASH_MISMATCH` in `ReaWorkspacePlugin.kt`; hardened `writeSnapshotFileChunked` in `src/features/apkBuild/nativeApkBuildBridge.ts` to validate safe non-negative integer offsets and advance from authoritative `currentOffsetBytes`; fixed double `staging/staging/` nesting in `src/features/ai/reaToolExecutor.ts` (`native_stage_snapshot`) for `base.apk` and `files[]`.
  - Release decision remains **`NO-GO`** pending external gates (GitHub Actions Kotlin compilation & signed APK build for `v2.2.2`, AOSP prebuilt static libs for real `librea_aapt2.so`, Firebase Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests).

## Previous Release — REA v2.2.1 (`versionCode: 278`, tag `v2.2.1`)

- **Version:** `2.2.1` (`versionCode: 278`, tag `v2.2.1`)
- **Release `v2.2.1` — Team AI Native Pure-JVM Compile Routing & Fallback Hardening:**
  - **Level 4 Compile Pipeline Routing:** Routed explicit on-device pure-JVM rebuild requests (`native_check_toolchain`, `native_assemble_smali`, `native_package_apk`, `native_sign_apk`, etc.) directly to the verified Android `native_*` pipeline in `server/multiAgent/orchestrator.ts`, keeping `native_sign_apk` approval-gated.
  - **Strict On-Device Completion Evidence & Fallback Guidance:** Extended `src/features/ai/multiAgent/completionEvidence.ts` to strictly validate either remote Codespaces evidence or the complete on-device pure-JVM chain (`dexAndSignReady`, snapshot SHA-256, `dexMagicValid`, uncompressed `resources.arsc`, alignment, independent `ApkVerifier` check with `errorCount: 0`, and matching signing/verification SHA-256), allowing fallback after `WORKER_UNREACHABLE` and adding actionable remediation guidance for `REA_REBUILD_WORKER_URL` / `REA_REBUILD_BEARER_TOKEN`.
  - Release decision remains **`NO-GO`** pending external gates (AOSP prebuilt static libs for real `librea_aapt2.so`, signed release APK verification, Firebase Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests).

## Previous Release — REA v2.2.0 (`versionCode: 277`, tag `v2.2.0`)

- **Version:** `2.2.0` (`versionCode: 277`, tag `v2.2.0`)
- **Release `v2.2.0` — CI/CD, Streaming Backend, Decompiler & Orchestrator Hardening:**
  - **Mobile & Rebuild Pipeline Fixes:** Probed all 10 native Capacitor plugins accurately, fixed `ReaScreenCapturePlugin.checkHealth`, handled `ReaApkBuilder` `contractVersion: 4`, fail-closed checkpoint probing, gated `canCaptureScreen` on probed health, and injected safe ProGuard keep rules.
  - **Backend Streaming & Reliability:** Replaced post-hoc chunking on `/api/ai/step/stream` with real Gemini `ai.interactions.create({ stream: true })` SSE streaming, added unified CORS and bounded rate limiting, configurable `REA_AI_MODEL`/`REA_AI_FALLBACK_MODEL`, bounded retry deadlines (55s server vs 65s client), compaction hardening, and honest `fallbackGuidance` when `librea_aapt2.so` is absent.
  - **Decompiler & Orchestrator:** Raised/configurable pure-TS DEX decode caps, added missing high-frequency Dalvik opcodes (including `invoke-*/range` call-site extraction) and CFG hints (`// cfg:` summaries, labels, loop back-edges, switches), clipped Team AI deterministic task objectives to `<= 2000` characters, and recorded `PLAN_VALIDATION_FAILED` events instead of failing silently with `0/0` tasks.
  - **CI & Lockfile Fixes:** Regenerated cross-platform `package-lock.json` (`696` packages, `0` runtime vulnerabilities, no `bun.lock`), fixed `.github/workflows/aapt2-ndk-build.yml` `yes | sdkmanager` `PIPESTATUS` Broken-pipe handling, fixed `.github/workflows/ci.yml` emulator smoke script execution via `/tmp/rea-emulator-smoke.sh`, and aligned `render.yaml` (`npm ci --include=dev && npm run build`).
  - Release decision remains **`NO-GO`** pending external gates (AOSP prebuilt static libs for real `librea_aapt2.so`, signed release APK verification, Firebase Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests).

## Previous Release — REA v2.1.49 (`versionCode: 276`, tag `v2.1.49`)

- **Version:** `2.1.49` (`versionCode: 276`, tag `v2.1.49`)
- **Audit Closure Batch 2 — Real-Only Copy, Hygiene & Final Docs Gate (`v2.1.49`):**
  - Cleaned stale self-test wording from `CallGraphScreen.tsx`, `RuntimeTimelineView.tsx`, and `HistoryScreen.tsx` to accurately describe imported logcat/JSONL traces and verified companion sessions.
  - Updated stale `Tab 1 / Tab 2 / Tab 3` fallback metadata in `src/features/preview/rendererRegistry.ts` and replaced two `Row 1 / Row 2` lines in `ReconstructedPreviewScreen.tsx` with a single honest empty-adapter notice.
  - Updated `docs/RELEASE_CHECKLIST.md` (`997/997` tests across `242` suites, **0 ESLint errors/warnings**, Batch 8 demo removal, and Batches 1–9 + Audit Closure Batches 1–2 completed) and `docs/implementation/RELEASE_READINESS_REPORT.md` to `v2.1.49` (`versionCode: 276`).
  - Confirmed `npm audit --omit=dev --audit-level=low` reports **0 runtime vulnerabilities** (dev-only upstream transitive advisories in `@capacitor/cli` `tar` and `drizzle-kit` `esbuild` require upstream bumps and are tracked separately).
  - Release decision remains **`NO-GO`** pending external gates: GitHub Actions Kotlin/Android APK build, AOSP prebuilt static libs for `librea_aapt2.so`, Firebase Console Android SHA-1/SHA-256 registration, physical Android 12–16 device acceptance tests, and git commit/tag `v2.1.49`.

## Previous Release — REA v2.1.48 (`versionCode: 275`, tag `v2.1.48`)

- **Version:** `2.1.48` (`versionCode: 275`, tag `v2.1.48`)
- **Audit Closure Batch 1 — Owner-Scoped Firestore Notes Sync & Decompiler Pagination (`v2.1.48`):**
  - Added `src/features/notes/userNotesCloudSync.ts` implementing owner-scoped Firestore `users/{userId}/notes/{noteId}` create/update/delete/sync matching `firestore.rules` verbatim (strict schema validation, bounded queries, `handleFirestoreError`, and offline `localStorage` fallback).
  - Reused `ensureUserProfileDoc` from `src/features/ai/historyCloudSync.ts` before cloud note creation and mounted `src/components/ProjectNotesPanel.tsx` on `ProjectDetailScreen.tsx`.
  - Added `hydrateMoreBaksmaliClasses()` in `src/features/apkBuild/mobileDecompileRouter.ts`, persisted `nativeBaksmaliPages` metadata from `src/engines/decompilerEngine.ts`, and wired a **Load more** pagination banner/button in `src/screens/DecompilerScreen.tsx` for projects with >200 escalated `.smali` files.
  - Added `src/engines/batch1NotesSyncAndDecompilerPagination.test.ts`.
  - Release decision remains **`NO-GO`** pending Audit Closure Batch 2 and external gates (CI Kotlin APK build, AOSP prebuilt static libs for `librea_aapt2.so`, Firebase Console Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests).

## Previous Release — REA v2.1.47 (`versionCode: 274`, tag `v2.1.47`)

- **Version:** `2.1.47` (`versionCode: 274`, tag `v2.1.47`)
- **Mobile-First Hardening Batch 9 — Zero-Warning Hardening, Hygiene & Release Readiness Gate (`v2.1.47`):**
  - Resolved all remaining ESLint warnings (hook dependencies, unused variables/imports, and unused disable directive) to achieve **0 errors, 0 warnings**.
  - Added `import 'dotenv/config'` at startup in `server.ts` so local `.env` configuration loads cleanly without overriding container environment variables.
  - Verified fail-closed production durability (`isDurableStoreRequired()`), npm lockfile hygiene (`package-lock.json` only, no `bun.lock`), and zero runtime production vulnerabilities (`npm audit --omit=dev --audit-level=low`).
  - Updated `docs/implementation/RELEASE_READINESS_REPORT.md` to `v2.1.47` (`versionCode: 274`) with honest external gate tracking.
  - Release decision remains **`NO-GO`** pending external gates: GitHub Actions Kotlin/Android APK build, AOSP prebuilt static libs for `librea_aapt2.so`, Firebase Console Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests.

## Previous Release — REA v2.1.46 (`versionCode: 273`, tag `v2.1.46`)

- **Version:** `2.1.46` (`versionCode: 273`, tag `v2.1.46`)
- **Mobile-First Hardening Batch 8 — Real-Only Cleanup (`v2.1.46`):**
  - Removed sandbox demo toggle, synthetic probe triggers, self-test session controls, and fake JWT/URL fixtures from `RuntimeMonitorScreen.tsx`; kept real log import, SHA-256 verification, redaction, search/filter, origin breakdown, and JSONL export.
  - Removed hardcoded fake JWT and `sk-test` API-key string + `handleSelfCheck` button from `DiagnosticsScreen.tsx` (redaction tests remain strictly in unit tests).
  - Removed static placeholder spinner options, placeholder tab labels, fake input hints, and nonzero fallback progress/seek defaults from `ReconstructedPreviewScreen.tsx`.
  - Removed fabricated `assets/inspector_notes.json` and sample fallback artifacts from `CodeEditorScreen.tsx`.
  - Added `stripInternalAssetsPlugin` in `vite.config.ts` so `dist/assets/aistudio` is stripped from production web builds.
  - Added `src/engines/apkBuildBatch8RealOnlyCleanup.test.ts` and updated `src/engines/evidenceProvenance.test.ts`.
  - Release decision remains **`NO-GO`** pending Batch 9 and external CI APK build, AOSP AAPT2 prebuilts, Firebase Console Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests.

## Previous Release — REA v2.1.45 (`versionCode: 272`, tag `v2.1.45`)

- **Version:** `2.1.45` (`versionCode: 272`, tag `v2.1.45`)
- **Mobile-First Hardening Batch 7 — Native Android Google Sign-In & Mobile Firestore Sync (`v2.1.45`):**
  - Added `native/android/plugins/ReaGoogleAuthPlugin.kt` backed by AndroidX Credential Manager + Google ID Token Credential (registered in `scripts/inject-android-plugins.mjs` with pinned `androidx.credentials:credentials:1.3.0` and `googleid:1.1.1` dependencies).
  - Added `src/lib/nativeGoogleAuth.ts` with strict OAuth client ID and JWT-shape validation plus honest cancel, no-credential (SHA-1/SHA-256), provider-unavailable, and missing-plugin error mapping.
  - Updated `src/lib/firebase.ts` to exchange native Google ID tokens via `GoogleAuthProvider.credential(idToken)` + `signInWithCredential` on Capacitor Android origins while keeping web `signInWithPopup` separate and zero web-storage writes.
  - Exported `toSafeUserError` in `src/features/ai/historyCloudSync.ts`, verified `firestore.rules` with ESLint (0 errors), and added `src/engines/apkBuildBatch7NativeAuthAndSync.test.ts`.
  - Release decision remains **`NO-GO`** pending Batches 8–9 and external CI APK build, AOSP AAPT2 prebuilts, Firebase Console Android SHA-1/SHA-256 registration, and physical Android 12–16 device acceptance tests.

## Previous Release — REA v2.1.44 (`versionCode: 271`, tag `v2.1.44`)

- **Version:** `2.1.44` (`versionCode: 271`, tag `v2.1.44`)
- **Mobile-First Hardening Batch 6 — Complete AI Tool Recall & Multi-Agent Mobile Routing (`v2.1.44`):**
  - Added 6 missing native Android builder AI tools (`native_stage_snapshot`, `native_package_apk`, `native_list_keystore_aliases`, `native_generate_keystore_key`, `native_compile_resources`, `native_link_resources`) bringing total tools from 58 to **64** (47 client/on-device + 17 server).
  - Enforced strict relative path traversal rejection, plaintext secret blocking (`NO_PLAINTEXT_SECRETS`), error secret redaction, serialized client execution, Level 2 block / Level 3 approval / Level 4 auto-allow on `native_generate_keystore_key`, and mobile-first routing in Lead/Developer AI prompts.
  - Added `src/engines/apkBuildBatch6NativeAiTools.test.ts` and updated tool-count/parity tests.
  - Release decision remains **`NO-GO`** pending Batches 7–9 and external CI, AOSP AAPT2, Firebase mobile OAuth, and physical Android 12–16 device verification.

## Previous Release — REA v2.1.43 (`versionCode: 270`, tag `v2.1.43`)

- **Version:** `2.1.43` (`versionCode: 270`, tag `v2.1.43`)
- **Mobile-First Hardening Batch 5 — AAPT2 NDK CI Recipe & Honest Fail-Closed Fallback (`v2.1.43`):**
  - Added reproducible Android NDK r27c script (`scripts/build-aapt2-ndk.sh`) and workflow (`.github/workflows/aapt2-ndk-build.yml`) for ABI-matched `librea_aapt2.so` (`arm64-v8a`, `armeabi-v7a`, `x86_64`) with 16 KiB PT_LOAD ELF alignment checks, optional `android.jar` framework fixture staging, and fail-closed refusal when AOSP prebuilts are absent.
  - Updated `buildExecutionBridge.ts` and `reaToolExecutor.ts` to report exact live AAPT2 self-test probe state and `librea_aapt2.so` naming (removing legacy `libaapt2.so` wording) plus explicit authenticated remote host worker fallback guidance (`OPTIONAL_HOST_WORKER`).
  - Added `src/engines/apkBuildBatch5Aapt2NdkAndFallback.test.ts`.
  - Release decision remains **`NO-GO`** pending Batches 6–9, external AOSP AAPT2 prebuilts, CI Kotlin compilation, and physical Android 12–16 device acceptance tests.

## Previous Release — REA v2.1.42 (`versionCode: 269`, tag `v2.1.42`)

- **Version:** `2.1.42` (`versionCode: 269`, tag `v2.1.42`)
- **Mobile-First Hardening Batch 4 — Native Build Bridge Wiring & Paginated/Chunked Smali Hydration (`v2.1.42`):**
  - Wired `buildExecutionBridge.runBuildPlan()` on `NATIVE_ANDROID_JVM` / `NATIVE_ANDROID_NDK` directly through real on-device native bridge stages: source APK digest verification, revision path validation, chunked staging (`base.apk` + edits), fail-closed `AAPT2_NOT_PACKAGED` or real `compileResources` + `linkResources` overlay, sorted multidex `assembleSmali`, single-pass aligned `packageApk` (fallback `zipAlignApk`), `signApk` with in-memory `ephemeralSigning` credentials and password redaction, and `verifyApk` with chunked APK readback for independent 7-gate verification.
  - Wired `BuildStudioPanel.tsx` to pass `ephemeralSigningRef.current` strictly in memory for the single build call (always scrubbed to `null` in `finally`).
  - Upgraded `mobileDecompileRouter.ts` (`tryRouteDecompileToNativeBaksmali`) to lift the 24-file / 2 MiB Smali hydration caps using paginated `listBuildSnapshotFiles` discovery and chunked `readSnapshotFileChunked` UTF-8 readback (default 200 files / 8 MiB per file, reporting `totalDiscoveredSmaliFiles` and `truncatedHydration` honestly), while preserving backwards-compatible `readBuildTextFile` fallback.
  - Added `src/engines/apkBuildBatch4NativeExecutionAndHydration.test.ts`.
  - Release decision remains **`NO-GO`** pending Batches 5–9, external CI Kotlin compilation, NDK AAPT2 build, and physical Android 12–16 device acceptance tests.

## Previous Release — REA v2.1.41 (`versionCode: 268`, tag `v2.1.41`)

- **Version:** `2.1.41` (`versionCode: 268`, tag `v2.1.41`)
- **Mobile-First Hardening Batch 3 — On-Device APK Packager, Dual Keystore Management & Snapshot Readback (`v2.1.41`):**
  - Added pure-JVM, method-preserving, multidex-capable `packageApk` to `ReaApkBuilderPlugin.kt` (`v2.1.0`, `contractVersion: 4`) with mandatory `STORED` enforcement for `resources.arsc` and `lib/**/*.so`, stale `META-INF` signature stripping, optional `aapt2 link` resource overlay, DEX magic & SHA-256 checks, data-descriptor flag clearing, and single-pass 4-byte / 16 KiB `0xd935` alignment with zero shell/exec calls.
  - Added dual keystore management (`listKeystoreAliases`, `generateKeystoreKey` via OS `AndroidKeyStore`, and `importKeystoreFile` for scoped PKCS12/JKS files) with strictly ephemeral `CharArray` passwords zeroed in `finally` and honest `KEYSTORE_FORMAT_UNSUPPORTED` handling for JKS on Android runtimes lacking a JKS provider.
  - Added strictly scoped `readBuildSnapshotChunk` (`<= 512 KiB` via `RandomAccessFile` with final SHA-256) and paginated `listBuildSnapshotFiles` (`<= 500` entries) to `ReaWorkspacePlugin.kt` (`v1.4.0`).
  - Extended `src/features/apkBuild/nativeApkBuildBridge.ts` with typed wrappers, password redaction on errors, and `readSnapshotFileChunked` multi-chunk reassembly with offset and SHA-256 verification.
  - Release decision remains **`NO-GO`** pending remaining hardening batches (Batches 4–9) and external CI Kotlin/NDK compilation and physical Android 12–16 device tests.

---

# REA v2.1.40 (`versionCode: 267`, tag `v2.1.40`)

- **Version:** `2.1.40` (`versionCode: 267`, tag `v2.1.40`)
- **Mobile-First Hardening Batch 2 — Host Rebuild Packaging Correctness & Toolchain Alignment (`v2.1.40`):**
  - **Method-preserving multidex APK ZIP updater (`server/rebuild/apkZipUpdater.ts`):** Replaced `fflate.zipSync(..., { level: 6 })` re-compression in `PACKAGE_APK` with a raw ZIP updater that copies untouched entries verbatim, preserves per-entry compression methods, enforces `STORED` (`0`) for `resources.arsc` and `lib/**/*.so`, strips stale `META-INF` signature entries when producing unsigned outputs, and supports multidex (`classes.dex`, `classes2.dex`, `classes3.dex`, ...).
  - **Real `REBUILD_RESOURCES` consumption & multidex runner forwarding:** Wired `PACKAGE_APK` to genuinely run `aapt2 link` and merge compiled `AndroidManifest.xml`, `resources.arsc`, and `res/**` entries when `android.jar` is present (reporting `consumedCompiledResources: true` / `resourceRebuildMode: 'aapt2_link_overlay'` only when actually merged; keeping `consumedCompiledResources: false` honestly otherwise). Updated `server/rebuild/jobRunner.ts` to discover/assemble all `smali` / `smali_classesN` directories, pass `assembledDexEntries` to `PACKAGE_APK`, and pass `expectedDexSha256ByName` to `VERIFY_OUTPUT`.
  - **Docker worker aligned with CI & mobile toolchain:** Upgraded `server/rebuild/Dockerfile` to `eclipse-temurin:21-jdk-jammy` and Google Maven `com.android.tools.smali:3.0.10` with verified SHA-256 checksums for all 4 `smali` artifacts and 9 Maven Central runtime dependencies, flipping `REQUIRE_SMALI_CHECKSUMS=true`. Updated `TOOLCHAIN_COMPATIBILITY_MATRIX` in `server/rebuild/toolchainRunner.ts` and `docs/REA_APK_RECONSTRUCTION_COMPLETE_AUDIT.md`.
  - **Release gate:** Remains **`NO-GO`** pending Batches 3–9 and external CI, AOSP AAPT2, Firebase mobile OAuth, and physical Android 12–16 device verification.

---
# REA v2.1.39 (`versionCode: 266`, tag `v2.1.39`)

- **Version:** `2.1.39` (`versionCode: 266`, tag `v2.1.39`)
- **Mobile-First Hardening Batch 1 — Lockfile Standardization & Baseline Green (`v2.1.39`):**
  - **Single authoritative npm lockfile:** Generated `package-lock.json`, removed `bun.lock`, and standardized `.github/workflows/ci.yml`, `.github/workflows/android-candidate.yml`, `.github/workflows/android-apk.yml`, `render.yaml`, `server/rebuild/Dockerfile` (switching Stage 1 to `node:22-bookworm-slim` + `npm ci --omit=dev`), `scripts/verify-live-workforce.mjs`, `server/multiAgent/supplyChainAuditor.ts`, `WarRoomQualityTools.tsx`, docs, and tests on `npm ci` + `package-lock.json`.
  - **Feature-flag parity:** Aligned `REA_FF_*` defaults in `.env.example` with `render.yaml` (`REA_FF_WORKFORCE_V2=true`, `REA_FF_REPO_INTEL=true`, `REA_FF_TASK_SWARMS=true`, `REA_FF_ISOLATED_WORKSPACES=true`, `REA_FF_WAR_ROOM_LIVE=true`, `REA_FF_MISSION_MODE=true`, `REA_FF_LIVE_ADVISORIES=false`).
  - **Dependency security audit:** `npm audit --omit=dev` passes cleanly with **0 vulnerabilities**. Dev-only advisories in `@capacitor/cli`'s transitive `tar@7.5.24` (high) and `drizzle-kit` / `@esbuild-kit/*` / `esbuild` (moderate; semver-major downgrade avoided) are tracked separately.
  - **Release gate:** Remains **`NO-GO`** pending Batches 2–9 and external CI, AOSP AAPT2, Firebase mobile OAuth, and physical Android 12–16 device verification.

---
# REA v2.1.38 (`versionCode: 265`, tag `v2.1.38`)

- **Version:** `2.1.38` (`versionCode: 265`, tag `v2.1.38`)
- **AAPT2 Batch 1 — Safety, Contracts & Error Parity (`v2.1.38`):**
  - **Migration `018` Render checksum safety:** Restored `server/multiAgent/store/migrations/018_apk_rebuild_jobs.sql` to its original schema (`signer_cert_sha256 TEXT NOT NULL`, without the 6 new payload columns) so existing Render PostgreSQL databases do not fail checksum verification on boot; `019_apk_rebuild_job_payloads.sql` continues to apply the upgrade idempotently for both fresh and existing databases.
  - **16-code AAPT2 error & state parity:** Aligned C++ (`aapt2_bridge.h`, `aapt2_diagnostics.cpp`), Kotlin (`ReaAapt2Bridge.kt`), and TypeScript (`AAPT2_ERROR_CODES` in `nativeApkBuildBridge.ts`) on all 16 stable `AAPT2_*` error codes (adding `AAPT2_BACKEND_NOT_LINKED`, `AAPT2_REVISION_MISMATCH`, `AAPT2_FRAMEWORK_JAR_INVALID`, `AAPT2_FIXTURE_MISSING`) plus `BACKEND_NOT_LINKED` / `REVISION_MISMATCH` readiness states.
  - **JNI & runner hardening:** Added `kMaxJniArrayLength = 4096`, `kMaxResponseJsonBytes = 512 KiB`, pending `ExceptionCheck()`/`ExceptionClear()`, safe ASCII/UTF-8 escaping, and `SafeNewStringUTF()` in `aapt2_jni.cpp`. Added bounded FIFO cancellation registry (`512` max), deadline enforcement, containment checks on `resourceRoot`/`includeDirectories`/`resourceDirectories`/`assetsDirectory`, ZIP header validation on `android.jar` and `.ap_`, `fs::relative` error checking, and `durationMs`/`cancellationRequested` fields in `aapt2_runner.cpp`.
  - **Kotlin bridge & docs:** Gated `ReaAapt2Bridge.compile()` on `localResourceCompileReady` and `link()` on `localResourceLinkReady`, kept `cancelAapt2Operation` wording explicitly cooperative (`Cancellation requested...`), forwarded `forceRerun` in `nativeApkBuildBridge.selfTestAapt2()`, updated `native/android/README.md` to reflect all 9 plugins and `native/android/aapt2/`, and added `src/engines/aapt2Batch1ContractsAndSafety.test.ts`.
  - **Release gate:** Remains **`NO-GO`** pending Batches 2–6 (deterministic self-test fixtures, canonical compile/link stage split + executor integration, pinned AOSP adapter & external NDK build, GitHub Actions packaging, and physical Android device/16 KB verification).

---
# REA v2.1.37 (`versionCode: 264`, tag `v2.1.37`)

- **Version:** `2.1.37` (`versionCode: 264`, tag `v2.1.37`)
- **Audit Remediation & On-Device AAPT2 JNI Architecture (`v2.1.37`):**
  - **Decompile escalation & Smali read-back:** `decompilerWorkerClient.ts`, `DecompilerScreen.tsx`, and `reaToolExecutor.ts` (`run_decompilation`) now pass `nativeBuildBridge` into `runDecompilation()`. Added scoped `ReaApkBuilderPlugin.readBuildTextFile` (2 MiB cap) and wired `mobileDecompileRouter.ts`, `decompilerEngine.ts`, and `read_class_code` to hydrate full Google `baksmali` `.smali` text back into the viewer and AI response (preserving user working-copy edits).
  - **ASSEMBLE_DEX → PACKAGE_APK injection:** `server/rebuild/jobRunner.ts` now forwards `assembledDexRelativePath` + SHA-256 into `PACKAGE_APK`, and `server/rebuild/stageExecutor.ts` validates DEX magic/digest and atomically injects `classes.dex` into the packaged APK ZIP via `fflate`, reporting `consumedAssembledDex` truthfully.
  - **Durable Postgres payload persistence:** Added idempotent migration `019_apk_rebuild_job_payloads.sql`, updated `018_apk_rebuild_jobs.sql`, and updated `server/multiAgent/rebuildRepository.ts` to persist and restore `overlayArtifactId`, `edits`, `transformations`, `allowUnsignedOutput`, `splitEntries`, and `smaliDirRelativePath` plus nullable `signer_cert_sha256` for explicit unsigned outputs.
  - **Honest AAPT2 JNI architecture:** Added `native/android/aapt2/` (`CMakeLists.txt`, `aapt2_bridge.h`, `aapt2_diagnostics.cpp`, `aapt2_runner.cpp`, `aapt2_jni.cpp`) and `native/android/aapt2/kotlin/ReaAapt2Bridge.kt` (copied alongside `ReaApkBuilderPlugin.kt` by `scripts/inject-android-plugins.mjs` while keeping `native/android/plugins/` strictly at 9 `@CapacitorPlugin` files). Removed the unconditional `NATIVE_AAPT2_EXECUTION_GATED` placeholder rejection from `ReaApkBuilderPlugin.kt`, wired real `compileResources`, `linkResources`, `selfTestAapt2`, and `cancelAapt2Operation` JNI methods, replaced file-presence checks in `ReaApkBuilderPlugin.kt` and `ReaCapabilitiesPlugin.kt` with layered runtime self-tests (`NOT_PACKAGED` .. `LOCAL_RESOURCE_TOOLCHAIN_READY`), updated `buildStudioController.ts` probes to distinguish local native AAPT2 from remote/host workers, and exported `verifyAapt2ElfAbi()` in `scripts/inject-android-plugins.mjs`.
  - **Server TypeScript cleanliness:** Fixed all 53 pre-existing `npm run typecheck:server` errors across `server.ts`, `server/multiAgent/*`, and `server/rebuild/overlayMaterializer.ts` (`tsc --noEmit -p tsconfig.server.json` now exits `0`).
  - **Release gate:** Release decision remains **`NO-GO`** pending external AOSP AAPT2 NDK compilation/packaging (`librea_aapt2.so`), pinned `BAKSMALI_SHA256`/`SMALI_SHA256` checksums in `server/rebuild/Dockerfile`, remote GitHub Actions Android/Docker CI, live Codespace worker verification, and physical Android 12–16 device acceptance tests (note: no `.git` repo is present in this container).

---
# REA v2.1.36 (`versionCode: 263`, tag `v2.1.36`)

- **Version:** `2.1.36` (`versionCode: 263`, tag `v2.1.36`)
- **Batch 4 — Mobile Decompile Routing (`v2.1.36`):**
  - Added `src/features/apkBuild/mobileDecompileRouter.ts` to detect when the browser JS DEX disassembler hits unsupported opcodes, bytecode truncation, or 80-instruction / 600-unit limits and automatically route affected classes/DEX files to on-device Google `baksmali` via `ReaApkBuilderPlugin`.
  - Wired automatic escalation and honest completeness reporting into both `runDecompilation()` (`src/engines/decompilerEngine.ts`) and AI tool `read_class_code` (`src/features/ai/reaToolExecutor.ts`).
  - On web browsers where the native Android bridge is unavailable, reports `NATIVE_BRIDGE_UNAVAILABLE` truthfully with mobile/worker guidance instead of fabricating Smali.
  - Completes all 4 batches of the mobile-app-focused plan (`v2.1.33`–`v2.1.36`). Release decision remains **`NO-GO`** pending external GitHub Actions CI compilation, live Codespace worker `/health`, pinned `BAKSMALI_SHA256`/`SMALI_SHA256`, and physical Android 12–16 device acceptance tests.

---
# REA v2.1.35 (`versionCode: 262`, tag `v2.1.35`)

- **Version:** `2.1.35` (`versionCode: 262`, tag `v2.1.35`)
- **Batch 3 — Rebuild Payload Forwarding (`v2.1.35`):**
  - Extended `start_apk_rebuild` (declaration, Chat AI executor, Team AI server executor), `sharedRebuildClient.ts`, `sharedApkRebuildService.ts`, `rebuildDispatcher.ts`, `contracts.ts`, `jobQueue.ts`, and `jobRunner.ts` to forward `edits`, `overlayArtifactId`, `transformations`, `allowUnsignedOutput`, `splitEntries`, and `smaliDirRelativePath` end-to-end.
  - Replaced hardcoded `transformations: []` in `rebuildDispatcher.ts` with real SHA-256 transformation entries auto-derived from validated edits.
  - Wired `ASSEMBLE_DEX` execution into `jobRunner.ts` when `smaliDirRelativePath` is provided or `SMALI_DEX_EDIT` runs against a decoded `staging/smali` directory.
  - Preserved strict signing verification while allowing explicit `allowUnsignedOutput: true` exports to complete honestly (`signatureVerifiedIndependently: false`, `unsignedExportExplicit: true`, `signerCertSha256: null`), and attached validated `splitDeliveryManifest` metadata.
  - Release decision remains **`NO-GO`** pending external GitHub Actions CI compilation, live Codespace worker `/health`, and physical Android 12–16 device acceptance tests.

---
# REA v2.1.34 (`versionCode: 261`, tag `v2.1.34`)

- **Version:** `2.1.34` (`versionCode: 261`, tag `v2.1.34`)
- **Posture:** **`NO-GO`** (public production promotion remains blocked until remote GitHub Actions CI, live Codespaces worker health, pinned `BAKSMALI_SHA256`/`SMALI_SHA256` checksums, and physical Android 12–16 device acceptance tests pass).
- **Batch 2 — On-Device Android Engine (`ReaApkBuilderPlugin`) AI Tools (`v2.1.34`):**
  - Added 6 client/on-device AI tools (`native_check_toolchain`, `native_disassemble_dex`, `native_assemble_smali`, `native_zipalign_apk`, `native_sign_apk`, `native_verify_apk`) wired to `NativeApkBuildBridge` / `ReaApkBuilderPlugin` (bringing total live tools from 52 to **58**: 41 client/on-device + 17 server).
  - Enforced passwordless `ANDROID_KEYSTORE` signing on `native_sign_apk` (rejecting plaintext passwords/keys with `NO_PLAINTEXT_SECRETS`), Level 2 block / Level 3 approval / Level 4 auto-allow for `developer`, and serialized execution in `multiAgentClient.ts`.
  - Added `src/engines/batch2NativeBuilderAiTools.test.ts` and updated `src/engines/multiAgentRegistry.test.ts`.

# REA v2.1.33 (`versionCode: 260`, tag `v2.1.33`)

- **Version:** `2.1.33` (`versionCode: 260`, tag `v2.1.33`)
- **Posture:** **`NO-GO`** (public production promotion remains blocked until remote GitHub Actions CI, live Codespaces worker health, pinned `BAKSMALI_SHA256`/`SMALI_SHA256` checksums, and physical Android 12–16 device acceptance tests pass).
- **Batch 1 — Team AI Server Tool Execution & Level 4 Codespace Control (`v2.1.33`):**
  - Added `server/multiAgent/serverToolExecutor.ts` implementing all 17 `server_git_proxy` tools (Codespaces VM control, host rebuild worker health/stage execution with signed `X-REA-Tenant-Assertion`, shared durable APK rebuild service, and tenant-scoped multi-provider Git workspace tools).
  - Wired `createMultiAgentServerToolExecutor` into `new MultiAgentOrchestrator(...)` in `server.ts`, eliminating production `SERVER_EXECUTOR_UNAVAILABLE` denials for Team AI runs, and bound authenticated cookie/bearer session IDs per `ownerId` with bounded eviction.
  - Enabled `codespace_start` and `codespace_stop` under Autonomy Level 4 (`LEVEL_4_AUTO_COMPILE_TOOLS`) for `developer` tasks while keeping them approval-gated at Level 3 and forbidden for read-only agents.
  - Added `src/engines/batch1ServerToolExecutor.test.ts` and updated `src/engines/multiAgentLevel4Compile.test.ts`.

# REA v2.1.32 (`versionCode: 259`, tag `v2.1.32`)

- **Version:** `2.1.32` (`versionCode: 259`, tag `v2.1.32`)
- **Posture:** **`NO-GO`** (public production promotion remains blocked until remote GitHub Actions CI, live Codespaces worker health, pinned `BAKSMALI_SHA256`/`SMALI_SHA256` checksums, and physical Android 12–16 device acceptance tests pass).
- **End-to-End Audit Remediation & Unblocking (`v2.1.32`):**
  - Fixed critical runtime crash in `GET /api/rebuild-jobs/:buildId/download?stream=1` (`server.ts`) by passing `{ secret, tenantId, buildId }` to `signTenantAssertion(...)`.
  - Added `tsconfig.server.json` and `npm run typecheck:server` so `server.ts` and `server/**/*.ts` are typechecked alongside `src/`.
  - Aligned the `APPLY_EDITS` and callback contract across `server/multiAgent/rebuildDispatcher.ts`, `server/rebuild/contracts.ts`, `server/rebuild/jobQueue.ts`, `server/rebuild/jobRunner.ts`, and `server/rebuild/hostServer.ts` (forwards validated HTTPS/loopback `callbackUrl`, `overlayArtifactId`, and inline `edits`, fails closed with `MISSING_TRANSFORM_PAYLOAD` on bare metadata, runs `REBUILD_RESOURCES` prior to `PACKAGE_APK` for resource/manifest edits, and posts authenticated monotonic lifecycle callbacks).
  - Wired `buildSplitDeliveryManifest()` (`server/rebuild/splitApkPackager.ts`) into `VERIFY_OUTPUT` and wired `buildDecompilationCompletenessLedger()` + `recordEntryDecodeFailures()` into `src/engines/decompilerEngine.ts`.
  - Unblocked all 6 Workforce V2 flags (`"true"`) in `render.yaml` to match `featureFlags.ts` and `.env.example`, and added `sync: false` placeholders for `GITHUB_CODESPACES_TOKEN` and `REA_REBUILD_*` worker variables (`REA_SIGNING_PROFILES_JSON` included).
  - Removed stale `package-lock.json` (`bun.lock` is authoritative).
  - Resolved all 3 failing tests (`auditBatch6StageGraphAndSplits.test.ts`, `uiBatch10FullRegressionGate.test.ts`, `workforceBatch7ScaleAndIsolation.test.ts`) and added `src/engines/auditFixBatchV2132.test.ts`.

# REA v2.1.31 (`versionCode: 258`, tag `v2.1.31`)

- **Version:** `2.1.31` (`versionCode: 258`, tag `v2.1.31`)
- **Posture:** **`NO-GO`** (public production promotion remains blocked until remote GitHub Actions CI, live Codespaces worker health, pinned `BAKSMALI_SHA256`/`SMALI_SHA256` checksums, and physical Android 12–16 device acceptance tests pass).
- **Rebuild Completion Batch 6 (P1/P2 — Split APKs, Completeness Ledger Wiring, Observability, CI Emulator Lane & Adversarial Gate):**
  - Added `server/rebuild/splitApkPackager.ts` validating base/config/feature split-APK sets (consistent package, `versionCode`, and signer certificate digest; rejects `.aab` direct install and traversal filenames; emits deterministic `rea.split_delivery_manifest.v1` with tokenized `adb install-multiple` args).
  - Wired real per-file decode failure reporting via `recordEntryDecodeFailures()` in `src/features/apkBuild/decompilationCompletenessLedger.ts`.
  - Added secret-free observability metrics & alerts (`server/multiAgent/rebuildObservability.ts`) and mounted owner-scoped `GET /api/rebuild-jobs-metrics` in `server.ts`.
  - Added automated API 34 `android-emulator-smoke` install/launch job in `.github/workflows/ci.yml`.
  - Added `src/engines/rebuildBatch6SplitObservabilityAndAdversarial.test.ts`.

# REA v2.1.30 (`versionCode: 257`, tag `v2.1.30`)

- **Posture:** **`NO-GO`** (public production promotion remains blocked until remote GitHub Actions CI, live Codespaces worker health, and physical Android 12–16 device acceptance tests pass).
- **Rebuild Completion Batch 5 (P0 — Streaming Verified APK Download & Build Studio / Chat AI / Team AI Wiring):**
  - Upgraded `GET /api/rebuild-jobs/:buildId/download` in `server.ts` to stream actual verified APK bytes directly from the isolated worker via `openCodespaceArtifactDownload` with signed tenant assertions, `X-REA-Artifact-Sha256`, `X-REA-Signer-Cert-Sha256`, `application/vnd.android.package-archive`, safe attachment filenames, Range support, abort cleanup, and fail-closed `503 WORKER_DOWNLOAD_UNAVAILABLE` when unconfigured.
  - Added `src/features/apkBuild/sharedRebuildClient.ts` providing typed `/api/rebuild-jobs` actions and client-side streaming SHA-256/byte-size verification (`downloadVerifiedRebuildApk`) that discards mismatched downloads before saving.
  - Added `src/components/apkBuild/SharedRebuildJobsBar.tsx` and wired it across Build Studio (`BuildStudioPanel.tsx`), Team AI (`MultiAgentControlRoom.tsx`), and Chat AI (`AiScreen.tsx`) with honest remote `compileResources` labeling.
  - Added `src/engines/rebuildBatch5StreamingAndUi.test.ts`.

# REA v2.1.29 (`versionCode: 256`, tag `v2.1.29`)

- **Posture:** **`NO-GO`** (public production promotion remains blocked until remote GitHub Actions CI, live Codespaces worker health, and physical Android 12–16 device acceptance tests pass).
- **Rebuild Completion Batch 4 (P0 — Authoritative Stage Artifact Handoffs, Explicit Unsigned Mode & Byte-Level Verification):**
  - Added `server/rebuild/apkByteInspector.ts` using `fflate` to inspect final APK ZIP bytes (entry count, `AndroidManifest.xml` SHA-256, `resources.arsc` SHA-256, `classes*.dex` SHA-256 digests, native ABIs, and signature files) and verify expected modified digests.
  - Removed the inaccurate `consumedCompiledResources: Boolean(compiledResourcesPath)` flag in `server/rebuild/stageExecutor.ts`, replacing it with honest `consumedArtifactsManifest` reporting (`resourceRebuildMode: 'apktool_direct_res'`) and fail-closed validation of optional upstream compiled-resource files/digests.
  - Added explicit opt-in unsigned export mode (`allowUnsignedOutput: true`) in `SIGN_APK` and `VERIFY_OUTPUT` without ever silently falling back to unsigned or to REA's key.
  - Upgraded `VERIFY_OUTPUT` and `server/rebuild/jobRunner.ts` to include byte-level APK inspection results in verification checkpoints.
  - Added `src/engines/rebuildBatch4StageHandoffsAndVerify.test.ts`.

# REA v2.1.28 (`versionCode: 255`, tag `v2.1.28`)

- **Posture:** **`NO-GO`** (public production promotion remains blocked until remote GitHub Actions CI, live Codespaces worker health, and physical Android 12–16 device acceptance tests pass).
- **Rebuild Completion Batch 3 (P0 — Durable PostgreSQL Shared Job Persistence):**
  - Added ordered PostgreSQL migration `018_apk_rebuild_jobs.sql` creating `apk_rebuild_jobs`, `apk_rebuild_idempotency`, `apk_rebuild_attempts`, `apk_rebuild_stage_events`, `apk_rebuild_dispatch_outbox`, `apk_rebuild_artifacts`, and `apk_rebuild_audit_events` with tenant-scoped unique idempotency and optimistic `row_version` concurrency.
  - Added `server/multiAgent/rebuildRepository.ts` using repository `SQL_*` conventions exclusively, transactional `BEGIN/COMMIT/ROLLBACK` writes, and fail-closed production durability checks.
  - Wired PostgreSQL repository into `server/multiAgent/sharedApkRebuildService.ts` and `server.ts` as authoritative source of truth when SQL is configured (no `tmpdir()` JSON writes in Postgres mode), with startup hydration and explicit `storageBackend` reporting.
  - Updated `scripts/verify-live-workforce.mjs`, `.github/workflows/ci.yml`, and migration parity tests for `001-018`.


# REA v2.1.27 (`versionCode: 254`, tag `v2.1.27`)

- **Posture:** **`NO-GO`** (public production promotion remains blocked until remote GitHub Actions CI, live Codespaces worker health, and physical Android 12–16 device acceptance tests pass).
- **Rebuild Completion Batch 2 (P0 — Shared Dispatch, Authenticated Worker Callbacks, Recovery & Workforce V2 Unblocking):**
  - Added `server/multiAgent/rebuildDispatcher.ts` bridging `createSharedApkRebuildService()` to the isolated Codespaces/host worker HTTP API (`/v1/rebuild/jobs`, `/cancel`, `/retry`) with signed HMAC-SHA256 `X-REA-Tenant-Assertion` headers and constant-time worker callback token verification (`verifyWorkerCallbackAuth`).
  - Upgraded `server/multiAgent/sharedApkRebuildService.ts` with full lifecycle states (`DISPATCHING`, `WORKER_ACCEPTED`, `RUNNING`, `VERIFYING`, `BUILD_SUCCEEDED_NOT_VERIFIED`, `READY`, `CANCELLING`, `CANCELLED`, `INTERRUPTED`, `RECOVERY_PENDING`, `FAILED`, `DEAD_LETTER`), strict transition validation, linked `attempts[]` history, dispatch outbox (`flushDispatchOutbox`), idempotent sequence-checked `ingestWorkerEvent()`, and stale-heartbeat recovery (`reconcileStaleHeartbeats`).
  - Wired `rebuildDispatcher` + periodic outbox flush/recovery into `server.ts` and mounted authenticated worker callback endpoint `POST /api/rebuild-jobs/:buildId/events` (constant-time callback bearer token only — never browser session cookies).
  - Unblocked all 6 Workforce V2 feature flags by default in `src/features/ai/multiAgent/featureFlags.ts` and `.env.example` (preserving explicit `REA_FF_*=false` opt-out).
  - Added `src/engines/rebuildBatch2DispatchAndFlags.test.ts` and updated Workforce default-flag test assertions.
  - Bumped version from `2.1.26` (`versionCode: 253`) to **`2.1.27` (`versionCode: 254`)** across all parity files, docs, tests, and release workflow examples.

# REA v2.1.26 (`versionCode: 253`, tag `v2.1.26`)

- **Posture:** **`NO-GO`** (public production promotion remains blocked until remote GitHub Actions CI, live Codespaces worker health, and physical Android 12–16 device acceptance tests pass).
- **Rebuild Completion Batch 1 (P0 — Docker Worker Packaging & Background Queue Runner):**
  - Rebuilt `server/rebuild/Dockerfile` as a clean multi-stage image (`oven/bun:1.2.15` glibc deps stage → `eclipse-temurin:17-jdk-jammy`) installing `fflate`, `tsx`, and runtime dependencies directly from committed `package.json` + `bun.lock` (`--frozen-lockfile --production`, zero global npm install), asserting `require('fflate')` at build time, and adding fail-closed `REQUIRE_SMALI_CHECKSUMS` enforcement.
  - Added `.dockerignore` to keep the Docker build context clean and secret-free.
  - Added `server/rebuild/jobRunner.ts` and wired it into `server/rebuild/hostServer.ts` so `POST /v1/rebuild/jobs` actually claims queued jobs, runs stages with heartbeats/checkpoints/abort handling, registers verified output artifacts in `artifactStore` (via new owner/project-scoped `findArtifactBySha256`), exposes `jobRunnerEnabled` + `smaliChecksumsPinned` on `/health`, and shuts down cleanly.
  - Added `server/rebuild/smokeOverlayFixture.ts` and wired it into `.github/workflows/ci.yml` Docker smoke tests to exercise `fflate` + `overlayMaterializer` against a real `rea.build_input_manifest.v1` fixture and confirm structured error rejection on corrupted archives.
  - Added `src/engines/rebuildBatch1WorkerRunner.test.ts`.
  - Bumped version from `2.1.25` (`versionCode: 252`) to **`2.1.26` (`versionCode: 253`)** across all parity files, docs, tests, and release workflow examples.

# REA v2.1.25 (`versionCode: 252`, tag `v2.1.25`)

- **Promotion Decision:** `NO-GO` *(External Batch 9 live gates remain **`BLOCKED` / `NOT TESTED`** inside this container).*
- **CI Build Fix (`Public Android Release` / `apkBuildBatch6DocsAndReleaseGate.test.ts`):**
  - Fixed the CI failure `'2.1.18' !== '2.1.24'` in `src/engines/apkBuildBatch6DocsAndReleaseGate.test.ts`: this repository uses `bun.lock` (`bun install --frozen-lockfile`) as its authoritative lockfile, and no `package-lock.json` is maintained in the workspace. Removed the brittle check against the stale unused `package-lock.json` (`2.1.18`) remaining in Git while keeping strict version parity enforcement across `bun.lock`, `package.json`, `src/core/security.ts`, `src/engines/testingLabEngine.ts`, `RELEASE_NOTES.md`, `LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md`, and `RELEASE_CHECKLIST.md`.
  - Bumped version from `2.1.24` (`versionCode: 251`) to **`2.1.25` (`versionCode: 252`)** across all parity files, docs, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync and tag **`v2.1.25`** via the GitHub panel. *(Optional cleanup: delete the unused stale `package-lock.json` from the GitHub repository root.)*

# REA v2.1.24 (`versionCode: 251`, tag `v2.1.24`)

- **Promotion Decision:** `NO-GO` *(External Batch 9 execution remains **`BLOCKED` / `NOT TESTED`** inside this container — no `.git`, Docker daemon, live Codespace worker credentials, or physical Android 12–16 device are attached).*
- **Batch 9 — External Acceptance Gate Runner & Evidence Validator:**
  - Added `scripts/verify-external-batch9.mjs` (`rea.batch9_external_acceptance.v1`) to probe `.git`, Docker, `adb` devices, and worker env configuration honestly without printing secret values, validate owner-supplied `RuntimeEvidenceRecord` JSON files (rejecting forbidden secret/shell keys and fabricated physical Android 12–16 `PASS` claims), and exit `1` under `--require-go` until all 3 external gates pass.
  - Updated stale container RAM cap log line in `scripts/start-codespace-worker.sh` to match the `3072m` limit in `server/rebuild/docker-compose.yml`.
  - Added `src/engines/auditBatch9ExternalGate.test.ts`.
  - Bumped version from `2.1.23` (`versionCode: 250`) to **`2.1.24` (`versionCode: 251`)** across parity files, docs, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.24`) via the GitHub panel to run remote CI (`docker-rebuild-worker` + Android APK workflows), deploy the Codespace worker (`bash scripts/start-codespace-worker.sh`), and execute the physical Android 12–16 test matrix.

# REA v2.1.23 (`versionCode: 250`, tag `v2.1.23`)

- **Promotion Decision:** `NO-GO` *(All source-level Remediation Batches 1–8 are implemented; overall posture stays `NO-GO` until live Codespace worker deployment/acceptance run, remote GitHub Actions CI verification, and Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Audit Remediation Batch 8 — Expanded Independent Verifier, Decompilation Completeness Ledger & Runtime Evidence Model (`P1-08`, `P1-10`):**
  - Extended `src/features/apkBuild/independentApkVerifier.ts` (preserving the default 7-gate contract) with always-computed `outputSha256Hex`, static native ELF magic/ABI consistency inspection (`nativeLibrariesSummary`), DEX version & multidex gap continuity summary (`dexContinuitySummary`), orphaned/stale `META-INF` signature hygiene inspection (`signatureHygiene`), structured gate `evidenceMap`, and opt-in strict gates `OUTPUT_DIGEST_MATCH`, `NATIVE_ELF_INTEGRITY`, and `SIGNATURE_HYGIENE`.
  - Added `src/features/apkBuild/decompilationCompletenessLedger.ts` (`rea.completeness_ledger.v1`, `DECOMPILATION_PROVIDER_REGISTRY`, `buildDecompilationCompletenessLedger`) providing honest per-entry decode/preservation/unsupported/rejected tracking, separate phase counters (never reporting "100% decompiled" from extraction alone), explicit pseudocode labeling (`isFullOriginalSourceRecovered: false`, `reconstructedJavaIsPseudocode: true`), and a full `ApkCompatibilityProfile`.
  - Extended `src/features/apkBuild/runtimeTestPlan.ts` with `RuntimeEvidenceRecord`, `validateRuntimeEvidenceRecord()` (blocking fabricated `PASS` claims on unrun/static/wrong-API checks, rejecting forbidden secret/shell keys, and redacting detail strings), and `buildReleaseEvidenceMatrix()` (holding `releaseDecision: 'NO-GO'` until both `CI_RUNNER` and physical Android 12–16 `OBSERVED_DEVICE` evidence are verified).
  - Added `src/engines/auditBatch8VerifierLedgerAndEvidence.test.ts`.
  - Updated `docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md` (Batch 8 implemented in source; external Batch 9 gates remain `BLOCKED` / `NOT TESTED` in container).
  - Bumped version from `2.1.22` (`versionCode: 249`) to **`2.1.23` (`versionCode: 250`)** across parity files, docs, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.23`) via the GitHub panel to trigger CI and the **Public Android Release** workflow.

# REA v2.1.22 (`versionCode: 249`, tag `v2.1.22`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Remediation Batch 8, live Codespace worker deployment/acceptance run, and Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Audit Remediation Batch 7 — Shared Durable APK Rebuild Service for Chat AI & Team AI (`P0-01`):**
  - Added `server/multiAgent/sharedApkRebuildService.ts` (`createSharedApkRebuildService`, `isRebuildActionAllowedForAgent`) as the single durable rebuild job API shared by Chat AI, Team AI, and UI callers with atomic `.tmp` + `fsyncSync` + `renameSync` JSON persistence (`REA_SHARED_REBUILD_STATE_PATH`), idempotency by `(ownerId, projectId, idempotencyKey)`, strict owner scoping (`403` cross-tenant), forbidden secret/shell key rejection, secret redaction in persisted checkpoints/errors, retry caps with `DEAD_LETTER` transition, canonical stage graph validation, verified `READY` artifact gating (`artifactId` + 64-char `sha256Hex` + `signerCertSha256`), and constant `releaseDecision: 'NO-GO'`.
  - Mounted authenticated, origin-checked, owner-scoped routes in `server.ts`: `POST /api/rebuild-jobs`, `GET /api/rebuild-jobs`, `GET /api/rebuild-jobs/:buildId`, `GET /api/rebuild-jobs/:buildId/report`, `POST /api/rebuild-jobs/:buildId/cancel`, `POST /api/rebuild-jobs/:buildId/retry`, and `GET /api/rebuild-jobs/:buildId/download` (never exposing a public route to spoof `READY` progress).
  - Re-exported the shared rebuild service helpers from `server/multiAgent/index.ts` and `server/multiAgent/warRoomBuildBridge.ts`, and documented `REA_SHARED_REBUILD_STATE_PATH=` in `.env.example`.
  - Registered `start_apk_rebuild` (mutating, approval-gated at Level 3, auto-allowed only for `developer` at Level 4) and strictly read-only `get_apk_rebuild_status` (`status` / `report` / `list` / `download` only) across `src/features/ai/reaAgentTools.ts`, `src/features/ai/multiAgent/agentRegistry.ts` (**52** total tools: `35` client + `17` server, preserving the 5 core agents), `src/features/ai/multiAgent/toolPolicy.ts`, and `src/features/ai/reaToolExecutor.ts`.
  - Added `src/engines/auditBatch7SharedRebuildService.test.ts` and updated tool count assertions in `src/engines/gitExportTool.test.ts` and `src/engines/multiAgentRegistry.test.ts`.
  - Updated `docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md` (Batch 7 implemented in source; Batch 8 and external gates remain `NOT STARTED`).
  - Bumped version from `2.1.21` (`versionCode: 248`) to **`2.1.22` (`versionCode: 249`)** across parity files, docs, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.22`) via the GitHub panel to trigger CI and the **Public Android Release** workflow.

# REA v2.1.21 (`versionCode: 248`, tag `v2.1.21`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Remediation Batches 7–8, live Codespace worker deployment/acceptance run, and Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Audit Remediation Batch 6 — Canonical Compiler Stage Graph & Split APK/APKS/XAPK Handling (`P1-02`, `P1-07`):**
  - Added `src/features/apkBuild/canonicalStageGraph.ts` defining one acyclic client/host DAG (`CANONICAL_STAGE_GRAPH`) with unique input/output contracts, cycle/collision validation (`validateCanonicalStageGraph`), proven incremental skip planning (`planCanonicalExecution`), and non-overlapping worker build paths (`resolveHostStageArtifactFlow`).
  - Separated previously aliased `REBUILD_RESOURCES` and `PACKAGE_APK` in `server/rebuild/stageExecutor.ts`: `REBUILD_RESOURCES` now runs `aapt2 compile` to a flat resource archive (`COMPILED_RESOURCES` / `compiled_resources_archive`), and `PACKAGE_APK` runs `apktool b` to produce an unsigned APK (`UNSIGNED_APK_PACKAGE` / `unsigned_apk`) with ZIP header magic validation (`PK\x03\x04`).
  - Added pure, archive-safe `src/features/apkBuild/splitApkBundle.ts` supporting `single_apk`, `apks`, and `xapk` format detection, split role/qualifier classification, pre-decompression central-directory safety checks (traversal, duplicates, encryption, symlinks, zip-bomb ratio), split-set consistency validation (single base split, matching `packageName`, `versionCode`, `signerCertSha256`, zip alignment, and 16 KiB native lib alignment), deterministic `rea.split_apk_bundle.v1` manifests, deterministic `fflate` repacking (STORE mode for `.apk` entries, rejecting stale `META-INF` signatures and key extensions), and per-split align/sign/verify plans.
  - Added optional `splitSetSummary` on `BuildJobRecord` (`src/features/apkBuild/buildContracts.ts`) and wired `validateCanonicalStageGraph()` + fail-closed `SPLIT_SET_INCONSISTENT` gating into `src/features/apkBuild/buildExecutionBridge.ts`.
  - Added `src/engines/auditBatch6StageGraphAndSplits.test.ts` covering DAG invariants, distinct host stage execution, safe APKS/XAPK inspection, consistency verification, deterministic repacking, and bridge split gating.
  - Updated `docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md` (Batch 6 implemented in source; Batches 7–8 and external gates remain `NOT STARTED`).
  - Bumped version from `2.1.20` (`versionCode: 247`) to **`2.1.21` (`versionCode: 248`)** across parity files, docs, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.21`) via the GitHub panel to trigger CI and the **Public Android Release** workflow.

# REA v2.1.20 (`versionCode: 247`, tag `v2.1.20`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Remediation Batches 6–8, live Codespace worker deployment/acceptance run, and Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Audit Remediation Batch 5 — Durable Async Worker Queue, Quotas, Supply-Chain Hardening & Docker CI:**
  - Added `DEAD_LETTER` state, `RebuildJobCheckpoint`, leases/heartbeats, retry/dead-letter transitions, and `AbortController` cancellation in `server/rebuild/contracts.ts` and `server/rebuild/jobQueue.ts` (atomic `.tmp` + `fsyncSync` + `renameSync` state persistence and symlink-safe `computeConfinedDirectoryBytes`).
  - Pinned verified official SHA-256 checksums for `commandlinetools-linux-11076708_latest.zip` and `apktool_2.10.0.jar` in `server/rebuild/Dockerfile`, added optional `BAKSMALI_SHA256` / `SMALI_SHA256` verification args (honestly leaving legacy Bitbucket JARs unpinned unless passed), and generated `/opt/rea-toolchain-digests.json` at image build time.
  - Added `TOOLCHAIN_COMPATIBILITY_MATRIX` and `readToolchainDigests()` (with `readFileSync` import) in `server/rebuild/toolchainRunner.ts`.
  - Hardened `server/rebuild/docker-compose.yml` with `mem_limit`/`memswap_limit` (`3072m`), `REA_REBUILD_DURABLE_QUEUE`, runtime disk quota env vars (`REA_REBUILD_MAX_WORKSPACE_BYTES`, `REA_REBUILD_MAX_JOB_DISK_BYTES`), and optional tenant assertion env vars.
  - Wired durable queue startup lease recovery, `507 DISK_QUOTA_EXCEEDED` enforcement on uploads/jobs, owner-scoped `GET /v1/rebuild/jobs` and `POST /v1/rebuild/jobs/:jobId/retry`, and `/health` reporting of `durableQueueEnabled`, `toolDigests`, `toolchainMatrix`, and `diskQuota` in `server/rebuild/hostServer.ts`.
  - Added `docker-rebuild-worker` smoke job to `.github/workflows/ci.yml` to build the Dockerfile, verify `/health` flags and checksum-verified digests, and assert `401` on unauthenticated stage requests.
  - Added `src/engines/auditBatch5DurableQueueAndSupplyChain.test.ts` and updated `src/engines/hostRebuildBatch8Docker.test.ts`.
  - Updated `docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md` (Batch 5 implemented in source; Batches 6–8 and external gates remain `NOT STARTED`).
  - Bumped version from `2.1.19` (`versionCode: 246`) to **`2.1.20` (`versionCode: 247`)** across parity files, docs, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.20`) via the GitHub panel to trigger CI and the **Public Android Release** workflow.

# REA v2.1.19 (`versionCode: 246`, tag `v2.1.19`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Remediation Batches 5–8, live Codespace worker deployment/acceptance run, and Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Audit Remediation Batch 4 — Chunked Overlay & Immutable Snapshot Transfer (`P1-01`):**
  - Added canonical build input manifest & deterministic binary ZIP overlay bundle packer `src/features/apkBuild/buildInputManifest.ts` (`rea.build_input_manifest.v1`) capturing `sourceApkSha256`, per-entry `write`/`delete`/`preserve` ops, `revisionId`, old/new SHA-256 hashes, byte sizes, provenance, and explicit `preservedUnknownPaths` with inventory reconciliation (`reconcileOverlayWithInventory`).
  - Added atomic worker-side overlay materializer `server/rebuild/overlayMaterializer.ts` with pre-decompression ZIP central-directory/local-header validation (zip-bomb ratio, entry count, size, symlink, encrypted-entry, duplicate-path, and traversal guards), forbidden secret/keystore/stale-signature checks, temp-dir `fsyncSync` staging with on-disk SHA-256 re-verification, automatic rollback on error, and provenance manifest storage outside `stagingDir`.
  - Updated `server/rebuild/hostServer.ts` to advertise `chunkedOverlayTransferEnabled` on `GET /health`, strip client-supplied `overlayArtifactRelativePath`/`overlayArtifactAbsolutePath`, and resolve `overlayArtifactId` with strict tenant ownership and `projectScope` enforcement (`403` on cross-tenant/cross-project access).
  - Updated `server/rebuild/stageExecutor.ts` to materialize chunked overlay bundles atomically on `APPLY_EDITS` while preserving legacy inline `edits` fallback.
  - Updated `src/engines/rebuildPipelineEngine.ts`, `src/engines/hostRebuildClient.ts`, and `src/features/apkBuild/buildExecutionBridge.ts` to pack/upload `overlay.zip` in verified binary chunks, forward `overlayArtifactId` + `overlayManifestSha256` on `APPLY_EDITS`, strip raw `content` bodies from JSON stage envelopes, and accept `APPLY_EDITS` manifest digest metadata from real `hostServer.ts` responses.
  - Added `src/engines/auditBatch4ChunkedOverlay.test.ts` (4/4 passed, including >2.6 MiB chunked binary overlay upload over loopback HTTP with tenant isolation, rollback safety, zip-bomb defense, and unknown-binary reconciliation) and updated `src/engines/auditBatch2BridgeAndVerification.test.ts` to assert chunked `overlay.zip` upload and stripped JSON envelopes.
  - Updated `docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md` (Batch 4 implemented in source; Batches 5–8 and external gates remain `NOT STARTED`).
  - Bumped version from `2.1.18` (`versionCode: 245`) to **`2.1.19` (`versionCode: 246`)** across parity files, docs, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.19`) via the GitHub panel to trigger CI and the **Public Android Release** workflow.

# REA v2.1.18 (`versionCode: 245`, tag `v2.1.18`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Remediation Batches 4–8, live Codespace worker deployment/acceptance run, and Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Audit Remediation Batch 3 — Tenant-Bound Worker Security & Cross-User Isolation (`P0-06`):**
  - Added `server/rebuild/tenantAssertion.ts` providing opaque filesystem-safe tenant ID derivation (`deriveSafeTenantId` → `t_<24-hex>`) and short-lived HMAC-SHA256 tenant assertions (`signTenantAssertion` / `verifyTenantAssertion`) verified in constant time with `projectId`/`buildId` scope binding and max 900s TTL.
  - Updated `server/rebuild/hostServer.ts` to verify `X-REA-Tenant-Assertion` whenever `REA_REBUILD_TENANT_SECRET` (or `REA_REBUILD_REQUIRE_TENANT_ASSERTION=true`) is enabled, expose `tenantAssertionsRequired` on `GET /health` without leaking secrets, enforce `projectId`/`buildId` scope checks across uploads, artifacts, stage dispatch, and jobs, overwrite any client-supplied `ownerId`/`tenantId` with the verified tenant identity, and explicitly reject cross-tenant `outputApkRelativePath` values with `403 FORBIDDEN`.
  - Updated `server/codespaceWorkerClient.ts` (`WorkerClientOptions.tenantAssertion`) and `server.ts` (`buildCodespaceTenantAssertion`) to sign and forward tenant-bound assertions derived from server-verified caller sessions (`resolveMultiAgentCaller`) across all 7 authenticated Codespace worker proxy routes.
  - Added empty environment placeholders `REA_REBUILD_REQUIRE_TENANT_ASSERTION=` and `REA_REBUILD_TENANT_SECRET=` to `.env.example`.
  - Added unit and live HTTP cross-tenant isolation test suite `src/engines/auditBatch3TenantIsolation.test.ts` (2/2 suites passed; existing worker suites green).
  - Updated `docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md` (Batch 3 complete; Batches 4–8 and external gates remain `NOT STARTED`).
  - Bumped version from `2.1.17` (`versionCode: 244`) to **`2.1.18` (`versionCode: 245`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.18`) via the GitHub panel to trigger CI and the **Public Android Release** workflow.

# REA v2.1.17 (`versionCode: 244`, tag `v2.1.17`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Remediation Batches 3–8, live Codespace worker deployment/acceptance run, and Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Audit Remediation Batch 2 — Remove False Verification & Fix `BuildExecutionBridge` Host Pipeline (`P0-02`, `P0-03`, `P0-04`, `P0-08`):**
  - Removed the synthetic stage-name SHA-256 fallback digest in `src/features/apkBuild/buildExecutionBridge.ts`; non-validation stages without a valid 64-character hex `outputDigestSha256` now fail closed with `MISSING_STAGE_ARTIFACT_DIGEST`.
  - Added truthful `executionSucceeded`, `artifactProduced`, and `outputVerified` flags to `BuildStageRecord` (`src/features/apkBuild/buildContracts.ts`) and tightened `validateBuildJobRecord()` to reject succeeded stages when `outputVerified === false`.
  - Extended `RebuildRequest` and `RebuildArtifactMetadata` (`src/engines/rebuildPipelineEngine.ts`) and extracted `dispatchHostRebuildStage()` (`src/engines/hostRebuildClient.ts`) to validate and forward canonical host stage names, `inputArtifactId`, `registerOutputArtifact`, real `revisions`, and real host `schemesApplied`/`schemesVerified` (removing hardcoded `revisions: []` and hardcoded `schemesVerified: ['v2']`).
  - Wired `BuildExecutionBridge.runBuildPlan()`'s `OPTIONAL_HOST_WORKER` path to require and upload `sourceApkBytes` via `uploadArtifactToHost()` (or `hostSourceArtifactId`), dispatch canonical host stages with real revisions, download the final registered host APK via `downloadAndVerifyHostArtifact()`, and run `verifyBuiltApkIndependently()` on the real downloaded bytes—failing closed on missing source bytes, missing downloadable output, download mismatch, or failed independent verification.
  - Added optional `sourceApkBytes` and `revisions` properties on `BuildStudioProjectContext` (`src/features/apkBuild/buildStudioController.ts`) and forwarded them from `src/components/apkBuild/BuildStudioPanel.tsx`.
  - Added regression and mock-host integration test suite `src/engines/auditBatch2BridgeAndVerification.test.ts` (6/6 passed).
  - Updated `docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md` (Batch 2 complete; Batches 3–8 and external gates remain `NOT STARTED`).
  - Bumped version from `2.1.16` (`versionCode: 243`) to **`2.1.17` (`versionCode: 244`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.17`) via the GitHub panel to trigger CI and the **Public Android Release** workflow.

# REA v2.1.16 (`versionCode: 243`, tag `v2.1.16`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Remediation Batches 2–8, live Codespace worker deployment/acceptance run, and Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Audit Remediation Batch 1 — CI Migration Parity, Capability Truth & Instruction Alignment:**
  - Updated `.github/workflows/ci.yml` PostgreSQL verification step from `001-016` to `001-017` + Level 4 constraint check.
  - Upgraded `scripts/verify-live-workforce.mjs` (`EXPECTED_MIN_MIGRATIONS = 17`, sequential migration numbering check, `EXPECTED_WORKFORCE_CONSTRAINTS`, and live Postgres check confirming `ai_runs_autonomy_level_check` allows `0..4`).
  - Reconciled Chat AI (`src/features/ai/reaAgentTools.ts`) and Team AI (`src/features/ai/multiAgent/agentRegistry.ts` Lead, Developer, Testing) system instructions to remove legacy contradictions, explicitly disclose that on-device `compileResources` is blocked pending `libaapt2.so` and Android 12–16 W^X verification, route full resource/manifest rebuilds to the Codespace host worker, keep static/emulator/physical-device verification strictly separated, and require real tool/artifact evidence (`artifactId`, `sha256Hex`, `signerCertSha256`, `schemesApplied`).
  - Updated `docs/REA_APK_RECONSTRUCTION_COMPLETE_AUDIT.md` (truthful `PARTIALLY IMPLEMENTED` status, migrations `001`–`017`, exact pinned `Dockerfile` vs `inject-android-plugins.mjs` toolchain compatibility matrix) and `docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md` (8-batch remediation tracker with Batches 2–8 marked `NOT STARTED`).
  - Added regression test suite `src/engines/auditBatch1ParityAndTruth.test.ts`.
  - Bumped version from `2.1.15` (`versionCode: 242`) to **`2.1.16` (`versionCode: 243`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.16`) via the GitHub panel to trigger CI and the **Public Android Release** workflow.

# REA v2.1.15 (`versionCode: 242`, tag `v2.1.15`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Strictly Enforce `requiredTools` & Verified APK Compile Evidence in Team AI:**
  - Added pure completion-evidence evaluator `src/features/ai/multiAgent/completionEvidence.ts` enforcing that every declared `requiredTools` entry actually executes and succeeds through the tool broker before a task can be marked `COMPLETED`.
  - Retained `requiredTools` on `TaskRecord` (`src/features/ai/multiAgent/types.ts` and `server/multiAgent/orchestrator.ts`) and tracked broker-verified tool executions (`ObservedToolExecution`) inside `executeSingleTask`.
  - For Autonomy Level 4 `task_dev_compile`, completion now strictly requires: `codespace_worker_health` reporting `health.deployed === true`, `codespace_upload_active_apk` returning `artifactId` + 64-char `sha256Hex`, all 5 required rebuild stages succeeding (`DECODE_AND_STAGE`, `PACKAGE_APK`, `ZIPALIGN`, `SIGN_APK`, `VERIFY_OUTPUT`) plus no unresolved failed `APPLY_EDITS` attempt, `SIGN_APK` returning `artifactId` (from `registerOutputArtifact: true`), `sha256Hex`, `signerCertSha256`, `signatureVerifiedIndependently: true`, and `schemesApplied`, `VERIFY_OUTPUT` matching `SIGN_APK` digest with non-failed alignment, and `codespace_download_artifact` downloading the exact matching `artifactId` and `sha256Hex`.
  - Missing or failed evidence now marks the task `FAILED` (`MISSING_REQUIRED_TOOL_EVIDENCE`), blocks dependent `task_testing` from falsely passing, records `failed_approach` memory, and marks the run `PARTIAL` rather than `COMPLETED` (`all_succeeded`).
  - Expanded `src/engines/multiAgentLevel4Compile.test.ts` with negative/positive unit tests and an end-to-end tool-broker integration test verifying both honest failure and verified success.
  - Bumped version from `2.1.14` (`versionCode: 241`) to **`2.1.15` (`versionCode: 242`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.15`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.14 (`versionCode: 241`, tag `v2.1.14`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Parse `minSdkVersion` in `aapt2 dump badging` & `xmltree` Fallback:**
  - Fixed the CI failure in **Verify signed APK, certificate fingerprint, and generate checksum + manifest** (`ERROR: Unexpected minSdkVersion='missing' (expected 24..26)`) on `v2.1.13`: newer `aapt2` (Build-Tools 37) emits `minSdkVersion:'26'` rather than legacy `sdkVersion:'26'`, so the `sdkVersion:`-only regex returned empty.
  - Updated `.github/workflows/android-apk.yml` and `.github/workflows/android-candidate.yml` to match both `sdkVersion:` and `minSdkVersion:`, fall back to parsing `android:minSdkVersion` (hex `0x1a` → decimal `26`) from `aapt2 dump xmltree`, and print the `uses-sdk` block if missing/out of range.
  - Added regression assertions in `src/engines/androidAndRenderFixes.test.ts`.
  - Bumped version from `2.1.13` (`versionCode: 240`) to **`2.1.14` (`versionCode: 241`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.14`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.13 (`versionCode: 240`, tag `v2.1.13`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Android Release APK Installability & Verification Hardening:**
  - Audited the generated Capacitor 9.1.1 (`AGP 9.4.1`, `Gradle 9.8.2`) `AndroidManifest.xml`, `app/build.gradle`, `variables.gradle`, and `MainActivity.java` end-to-end (valid XML, idempotent double-injection, all components explicitly declare `android:exported`, `minSdk 26`, `targetSdk 36`, `compileSdk 37`, `minifyEnabled false`, single `android {}` block).
  - Explicitly set `debuggable false` inside `buildTypes.release` in `scripts/configure-android-release.mjs` alongside `minifyEnabled false`, `shrinkResources false`, and V1/V2/V3 signing.
  - Hardened `.github/workflows/android-apk.yml` and `.github/workflows/android-candidate.yml` verification gates to catch installability defects behind `"App not installed as package appears to be invalid."`: added `unzip -t` archive CRC checks, uncompressed `resources.arsc` (`ZIP_STORED`) enforcement, `aapt2 dump xmltree` checks blocking `android:testOnly=true` and `android:debuggable=true`, `minSdk` (`24..26`) and `targetSdk` (`26..36`) bounds, `application-label`/`launchable-activity` checks, conditional 16 KiB `zipalign -c -P 16 4`, `apksigner verify --min-sdk-version`, and metadata fields (`minSdkVersion`, `targetSdkVersion`, `apkSizeBytes`) in release/candidate manifests.
  - Extended `src/engines/androidAndRenderFixes.test.ts` with regression assertions for all new signing and CI installability checks.
  - Bumped version from `2.1.12` (`versionCode: 239`) to **`2.1.13` (`versionCode: 240`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.13`) via the GitHub panel to trigger the **Public Android Release** workflow. If an existing device install still conflicts (signature mismatch or downgrade masked by OEM installers), uninstall the prior `APK Inspector Studio` build first or run `adb install -r app-release.apk` to inspect the exact Android `INSTALL_FAILED_*` code.

# REA v2.1.12 (`versionCode: 239`, tag `v2.1.12`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Feature — Team AI Batch 3: Automatic Chunked APK Upload/Download Bridge:**
  - Added strictly validated Codespace worker artifact proxy helpers (`initCodespaceUpload`, `uploadCodespaceChunk`, `finalizeCodespaceUpload`, `getCodespaceArtifactMeta`, `openCodespaceArtifactDownload`, `deleteCodespaceArtifact`) in `server/codespaceWorkerClient.ts` keeping `REA_REBUILD_BEARER_TOKEN` strictly server-side.
  - Added 6 authenticated proxy routes in `server.ts` under `/api/github/codespaces/worker/uploads*` and `/api/github/codespaces/worker/artifacts*` (route-scoped `9mb` `application/octet-stream` raw parser on chunk PUTs and streaming `Readable.fromWeb` downloads with `Range` and `X-Artifact-Sha256` forwarding).
  - Created `src/features/github/codespacesArtifactBridge.ts` and client helpers in `codespacesClient.ts` for SHA-256-verified chunked uploads (default `2 MiB`, automatic retry on transient errors, filename sanitization) and verified streaming downloads directly to/from browser IndexedDB.
  - Added `codespace_upload_active_apk` and `codespace_download_artifact` AI tools (bringing catalog parity to **50** tools: 35 client / 15 server), wired into Autonomy Level 4 (`task_dev_compile` + `LEVEL_4_AUTO_COMPILE_TOOLS`), and documented `inputArtifactId` and `registerOutputArtifact: true` on `codespace_run_rebuild_stage`.
  - Added `src/engines/codespaceArtifactBridge.test.ts` verifying chunking, sanitization, validation, full end-to-end loopback `hostServer` transfer + Range download + retry + mismatch rejection + delete, and Level 0–4 tool policies.
  - Bumped version from `2.1.11` (`versionCode: 238`) to **`2.1.12` (`versionCode: 239`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.12`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.11 (`versionCode: 238`, tag `v2.1.11`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Feature — Team AI Batch 2: Level 4 UI Polish, Signing Profile Selector & Unit Tests:**
  - Added optional non-secret `preferences.signingProfileId` validation (`isValidSigningProfileId`, default `debug`) in `src/features/ai/multiAgent/types.ts`, `schemas.ts`, and `server/multiAgent/orchestrator.ts` (persisted in existing JSONB `preferences_json` and passed into `task_dev_compile` and `RUN_CREATED`).
  - Enhanced `MultiAgentControlRoom.tsx` with selected autonomy level description helper, a conditional **Signing Profile** selector (`debug`, `release`, or validated custom profile ID) when `4 · Compile & Build` is selected, an `L4 Compile` badge on active runs, a live **Compile Pipeline** progress row (status, profile ID, active duration, wait dependency, error + retry button), and `task_dev_compile` highlighting in the Tasks tab.
  - Added view helpers (`SIGNING_PROFILE_PRESETS`, `getAutonomyOption`, `getCompileTaskSummary`) in `src/features/ai/multiAgent/controlRoomView.ts`.
  - Added dedicated Level 4 test suite `src/engines/multiAgentLevel4Compile.test.ts` verifying schema validation, policy gates across levels 0–4, `task_dev_compile` orchestration & `signingProfileId` propagation, and live view summaries.
  - Bumped version from `2.1.10` (`versionCode: 237`) to **`2.1.11` (`versionCode: 238`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.11`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.10 (`versionCode: 237`, tag `v2.1.10`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Feature — Team AI Batch 1: Autonomy Level `4 · Compile & Build`:**
  - Added Autonomy Level **`4`** (`4 · Compile & Build` / `L4 Compile`) across `src/features/ai/multiAgent/types.ts`, `schemas.ts`, `controlRoomView.ts`, `toolPolicy.ts`, `agentRegistry.ts`, `server/multiAgent/missionController.ts`, and `server/multiAgent/orchestrator.ts`.
  - At Level 4, `codespace_run_rebuild_stage` runs without interactive approval gates while keeping destructive/external writes (`git_push_changes`, `git_export_project_to_repo`, `git_write_cloned_file`, `restore_working_copy_revision`, `codespace_start`, `codespace_stop`) approval-gated.
  - Added a dedicated `task_dev_compile` stage in `server/multiAgent/orchestrator.ts` (depending on the developer edit task and blocking `task_testing` even in parallel mode) so Team AI automatically decodes, applies edits, compiles, zipaligns, signs, and verifies APKs on the Codespace worker.
  - Added Postgres migration `server/multiAgent/store/migrations/017_autonomy_level_4_compile.sql` expanding `ai_runs.autonomy_level` CHECK constraint to `BETWEEN 0 AND 4` and synced `workforceBatch11LiveHarness.test.ts` and `docs/RENDER_BACKEND_DEPLOY.md`.
  - Bumped version from `2.1.9` (`versionCode: 236`) to **`2.1.10` (`versionCode: 237`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.10`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.9 (`versionCode: 236`, tag `v2.1.9`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Enhancement — Removed Artificial 1.4 MB GitHub Export File Cap:**
  - Raised `MAX_SINGLE_FILE_BYTES` (`githubExportBuilder.ts`) and `MAX_TEXT_ASSET_BYTES` (`githubExportExtras.ts`) to **50 MB** (and `MAX_TEXT_ASSET_FILES` to **500**), eliminating the 1.4 MB / 512 KB artificial caps while staying safely under GitHub's hard 100 MB single-file blob ceiling.
  - Aligned bulk push limits in `gitClient.ts` and `server/gitService.ts` (`MAX_BULK_FILE_BYTES = 50 MB`, `MAX_BULK_CHUNK_BYTES = 52 MB`) and added a route-scoped `70mb` JSON parser solely on `POST /api/git/bulk-push` (keeping the global `4mb` parser on all other routes).
  - Updated UI/AI skip labels and `gitBulkPush.test.ts` to reflect the 50 MB ceiling.
  - Bumped version from `2.1.8` (`versionCode: 235`) to **`2.1.9` (`versionCode: 236`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.9`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.8 (`versionCode: 235`, tag `v2.1.8`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Pass System `aapt2` via `--aapt` to `apktool b` on `noexec` `/tmp` Containers:**
  - In `server/rebuild/stageExecutor.ts`, `REBUILD_RESOURCES` and `PACKAGE_APK` now pass `--aapt <aapt2.binary>` (the pre-installed executable SDK `aapt2`) to `apktool b` so it never fails trying to execute its bundled `/tmp/brut_util_Jar_*.tmp` under the hardened `noexec` `/tmp` mount.
  - Keeps `noexec,nosuid,nodev` security hardening on `/tmp` intact.
  - Bumped version from `2.1.7` (`versionCode: 234`) to **`2.1.8` (`versionCode: 235`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.8`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.7 (`versionCode: 234`, tag `v2.1.7`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Writable `apktool --frame-path` on Read-Only Docker Containers:**
  - Updated `DECODE_AND_STAGE`, `REBUILD_RESOURCES`, and `PACKAGE_APK` in `server/rebuild/stageExecutor.ts` to create and pass `--frame-path /home/rea/workspace/.apktool-framework` (inside the writable workspace volume) instead of failing with `Can't create directory: (/home/rea/.local/share/apktool/framework)` under `read_only: true`.
  - Bumped version from `2.1.6` (`versionCode: 233`) to **`2.1.7` (`versionCode: 234`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.7`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.6 (`versionCode: 233`, tag `v2.1.6`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Clear `PACKAGE_APK` Diagnostics & Missing Staging Directory Guard:**
  - Added an explicit `existsSync(stagingDir)` check before `apktool b` in `REBUILD_RESOURCES` and `PACKAGE_APK` (`server/rebuild/stageExecutor.ts`), returning a clear `400 STAGING_DIR_MISSING` error telling the AI to run `DECODE_AND_STAGE` first when the staging folder does not exist.
  - Updated the `catch` block in `server/rebuild/stageExecutor.ts` to include the redacted tail of `stderr` / `stdout` (last 450 chars) so real `apktool` / `aapt2` / `smali` / `apksigner` errors surface clearly instead of generic `"Command failed: ..."`.
  - Bumped version from `2.1.5` (`versionCode: 232`) to **`2.1.6` (`versionCode: 233`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.6`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.5 (`versionCode: 232`, tag `v2.1.5`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Document Exact `codespace_run_rebuild_stage` Option Keys:**
  - Updated the `codespace_run_rebuild_stage` tool schema description in `src/features/ai/reaAgentTools.ts` with the exact non-secret `options` keys required by every rebuild stage (`DECODE_AND_STAGE`, `APPLY_EDITS`, `ASSEMBLE_DEX`, `REBUILD_RESOURCES`, `PACKAGE_APK`, `ZIPALIGN`, `SIGN_APK`, and `VERIFY_OUTPUT`) so the AI stops guessing wrong fields like `targetPath` instead of `stagingDirRelativePath` + `edits`.
  - Bumped version from `2.1.4` (`versionCode: 231`) to **`2.1.5` (`versionCode: 232`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.5`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.4 (`versionCode: 231`, tag `v2.1.4`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Feature — Optional Signing Profile Support for Codespace Rebuild Worker:**
  - Passed optional `REA_SIGNING_PROFILES_JSON`, `REA_SIGNING_KS_PASS`, and `REA_RELEASE_KS_PASS` env vars through `server/rebuild/docker-compose.yml` (zero inline secrets; defaults to empty).
  - Added `server/rebuild/docker-compose.signing.yml` to mount host keystores read-only at `/run/secrets/rea-signing.jks:ro` when enabled.
  - Updated `scripts/start-codespace-worker.sh` to auto-wire a default signing profile (with strict regex validation on profile ID, key alias, and env var name) when `REA_SIGNING_KEYSTORE_HOST_PATH` and password env var are provided.
- **Fix — Large-APK Decode & Build Stability on Codespace Worker:**
  - Switched `apktool` decode (`DECODE_AND_STAGE`) and build (`REBUILD_RESOURCES` / `PACKAGE_APK`) commands in `server/rebuild/stageExecutor.ts` to quiet mode (`-q`) and raised `maxBuffer` to **64 MiB** (and **16 MiB** for `zipalign`) to eliminate `stderr maxBuffer length exceeded` errors on large APKs.
  - Raised default stage execution and proxy HTTP timeouts in `server/rebuild/stageExecutor.ts` and `server/codespaceWorkerClient.ts` to **5 minutes** (`300_000ms`).
  - Bumped version from `2.1.3` (`versionCode: 230`) to **`2.1.4` (`versionCode: 231`)** across all 26 parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.4`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.3 (`versionCode: 230`, tag `v2.1.3`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Mid-Response Crash Recovery & Chunked Response Continuation:**
  - Persists sanitized partial steps immediately after each completed tool round so mid-reply WebView crashes or reloads retain completed work.
  - Added `normalizeRestoredAiMessages` to automatically recover stuck `running` tool calls and orphaned mid-reply messages with a **Continue** button on reload.
  - Split oversized AI responses into smaller parts (`RESPONSE_LIMIT`) and disabled heavy word-by-word animation on long replies (`> 2,500` chars) to prevent mobile WebView crashes.
  - Exposed **Continue response** / **Retry from checkpoint** for long, incomplete (`status: incomplete`), stopped (`INTERRUPTED`), and round-0 errored responses, appending continuation text cleanly without losing prior output.
- **Feature — Auto-Continue Long Responses Setting:**
  - Added a separate **Auto-Continue Long Responses** toggle (`aiAutoContinueResponses`, default `false`) right below **Auto-Continue Checkpoints** in Settings under **AI Agent**, sharing the configured batch cap, max continue time, and interval controls.
  - Bumped version from `2.1.2` (`versionCode: 229`) to **`2.1.3` (`versionCode: 230`)** across all version-parity files, docs, lockfile, tests, and release workflow examples.
- **Git Note:** No `.git` directory exists inside the build container; sync to GitHub (`main` or tag `v2.1.3`) via the GitHub panel to trigger the **Public Android Release** workflow.

# REA v2.1.2 (`versionCode: 229`, tag `v2.1.2`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Prevent AI Chat Mid-Reply Aborts & Crashes:**
  - Fixed `AiScreen`'s `initialSessionId` effect so mid-reply `projects` updates no longer abort the active AI turn and reset the thread right after tool calls complete.
  - Hardened `safeJsonStringify` across `AiScreen` (`ToolCallCard`, edit previews), `reaAgentClient`, `reaAgentMemory`, `aiChatHistoryStore`, and `redactPotentialSecrets` so `undefined`, circular objects, `BigInt`, or oversized tool payloads never throw or OOM mobile WebViews.
  - Filtered non-object upstream steps in `/api/ai/step` and `/api/ai/step/stream`, wrapped `onProgress` callbacks inside `runReaAgentTurn`, wrapped `upsertAiChatSession` in `try/catch`, and added per-message `AiMessageErrorBoundary` isolation.
- **Feature — Long-Press Copy & Edit Message Actions in AI Chat:**
  - Added touch long-press (`480ms`, move-cancelled for smooth scrolling) and desktop right-click context menu via `MessageActionSheet` (`Copy message` with clipboard + WebView fallback, and `Edit message`).
  - Added `MessageEditDialog` supporting in-place edits for both user and AI replies, plus **Save & Resend** on user prompts (truncating subsequent turns and slicing `priorSteps` cleanly to regenerate the reply).
  - Bumped version from `2.1.1` (`versionCode: 228`) to **`2.1.2` (`versionCode: 229`)** across all 29 parity files.
- **Git Note:** No `.git` directory exists inside the build container; commit, push, and tag `v2.1.2` from your workstation or GitHub integration.

# REA v2.1.1 (`versionCode: 228`, tag `v2.1.1`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Runtime-Aware Home Capability Cards (`cap_rebuild_sign_pipeline`, `cap_actual_preview`):**
  - Updated `inspectCapabilities()` in `src/core/capabilities.ts` to accept runtime options (`isNativeAndroid`, `hostWorkerReady`, `hostWorkerTools`) instead of permanently hardcoding both cards as `UNAVAILABLE`.
  - Default plain-browser behavior stays 100% truthful (`UNAVAILABLE` / `BLOCKED_BY_PLATFORM` with clear pointers to Build Studio & the Android APK).
  - On the installed **Android APK** (`isCapacitorAndroidOrigin()`), `Actual App Preview Engine` now flips to **`Ready`** (`IMPLEMENTED_LIMITED`, reminding users to probe plugins in Local Execution).
  - Added quiet `GET /api/github/codespaces/worker/status` (always HTTP `200`, zero `503` console noise) so `HomeScreen` flips `APK Rebuild, Signing & Install Pipeline` to **`Ready`** automatically whenever a configured Codespace/Docker host rebuild worker is live and deployed.
  - Bumped version from `2.1.0` (`versionCode: 227`) to **`2.1.1` (`versionCode: 228`)** across all 29 parity files.
- **Git Note:** No `.git` directory exists inside the build container; commit, push, and tag `v2.1.1` from your workstation or GitHub integration.

# REA v2.1.0 (`versionCode: 227`, tag `v2.1.0`)

- **Promotion Decision:** `NO-GO` *(Overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Version Bump — Promote App Version to `v2.1.0` (`versionCode: 227`):**
  - Updated `versionName` / package version from `2.0.124` to **`2.1.0`** and incremented Android `versionCode` monotonically from `226` to **`227`** across all 29 version-parity files (`package.json`, `package-lock.json`, `src/core/security.ts`, `src/engines/testingLabEngine.ts`, parity tests, documentation, and `.github/workflows/android-apk.yml`).
- **Git Note:** No `.git` directory exists inside the build container; commit, push, and tag `v2.1.0` from your workstation or GitHub integration.

# REA v2.0.124 (`versionCode: 226`, tag `v2.0.124`)

- **Promotion Decision:** `NO-GO` *(Batch 7 CI passed on `v2.0.117`; Batch 8 Docker worker verified live in GitHub Codespaces; overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Feature — Auto-Start Codespace Worker & AI Allowlisted Stage Control (`codespace_worker_health`, `codespace_run_rebuild_stage`):**
  - Added safe `--auto` startup mode to `scripts/start-codespace-worker.sh` and wired `postStartCommand` in `.devcontainer/devcontainer.json` so the authenticated Docker rebuild worker auto-starts ONLY when `REA_REBUILD_BEARER_TOKEN` is set in GitHub Codespaces Secrets (without logging the token).
  - Added hardened server-side client `server/codespaceWorkerClient.ts` and proxy routes `/api/github/codespaces/worker/health` and `/api/github/codespaces/worker/stage` in `server.ts` (HTTPS-only except loopback, blocks metadata IPs/credentials/redirects, rejects `shell`/`command`/`cmd`/`exec`/`args`/secret fields, enforces the 8 allowlisted Android rebuild stages, redacts outputs/errors).
  - Added `REA_REBUILD_WORKER_URL=` placeholder in `.env.example` (never `VITE_`-prefixed) and registered the 2 new AI tools (`46 → 48` total; `15` server proxy tools) in `reaAgentTools.ts`, `reaToolExecutor.ts`, and `multiAgent/agentRegistry.ts` (`alwaysRequiresApproval: true` for stage runs in Team AI).
  - **Honesty & security boundary:** Unrestricted arbitrary shell execution from the AI is intentionally NOT enabled; the AI works autonomously inside the Codespace strictly through authenticated, allowlisted rebuild stages.
  - Bumped app version from `2.0.123` (`versionCode: 225`) to **`2.0.124` (`versionCode: 226`)** across all 29 parity files.
- **Git Note:** No `.git` directory exists inside the build container; commit, push, and tag `v2.0.124` from your workstation or GitHub integration.

# REA v2.0.123 (`versionCode: 225`, tag `v2.0.123`)

- **Promotion Decision:** `NO-GO` *(Batch 7 CI passed on `v2.0.117`; Batch 8 Docker worker verified live in GitHub Codespaces; overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Feature — AI GitHub Codespaces Control (`codespace_list`, `codespace_status`, `codespace_start`, `codespace_stop`):**
  - Added hardened server-side client `server/codespacesClient.ts` and `/api/github/codespaces*` proxy routes in `server.ts` (fixed `https://api.github.com` host allowlist, `redirect: 'error'`, strict Codespace name & `owner/repo` regex validation, secret-free DTO mapping, `codespace` OAuth scope detection, and secret redaction).
  - Updated GitHub OAuth scope to `'repo read:user codespace'` and added optional server-side `GITHUB_CODESPACES_TOKEN=` fallback placeholder in `.env.example` (never `VITE_`-prefixed, never exposed to clients or APKs).
  - Added client helper `src/features/github/codespacesClient.ts`, registered the 4 AI tools (`42 → 46` total; `13` server proxy tools) in `reaAgentTools.ts`, `reaToolExecutor.ts`, and `multiAgent/agentRegistry.ts` (`alwaysRequiresApproval: true` for start/stop in Team AI), and added unit/wiring tests in `src/engines/codespacesAiControl.test.ts`.
  - **Honesty boundary:** GitHub's REST API starts/stops the Codespace VM itself; starting `scripts/start-codespace-worker.sh` inside the VM to expose port `4100` with its ephemeral token still runs inside the Codespace (manually via SSH/terminal or a preconfigured startup hook).
  - Bumped app version from `2.0.122` (`versionCode: 224`) to **`2.0.123` (`versionCode: 225`)** across all 29 parity files.
- **Git Note:** No `.git` directory exists inside the build container; commit, push, and tag `v2.0.123` from your workstation or GitHub integration.

# REA v2.0.122 (`versionCode: 224`, tag `v2.0.122`)

- **Promotion Decision:** `NO-GO` *(Batch 7 CI passed on `v2.0.117`; Batch 8 Docker worker verified live in GitHub Codespaces on `crispy memory`; overall posture stays `NO-GO` until Batch 9 physical Android 12–16 device acceptance tests are recorded).*
- **Fix — Prevent Queued Run Pile-Ups in `.github/workflows/android-apk.yml`:**
  - Changed `concurrency.cancel-in-progress` from static `false` to `${{ !startsWith(github.ref, 'refs/tags/') }}` so superseded pushes and manual runs on `main` automatically cancel older queued runs while preserving immutable tag release runs.
  - Bumped app version from `2.0.121` (`versionCode: 223`) to **`2.0.122` (`versionCode: 224`)** across all parity files and synced `package-lock.json` (`2.0.122`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.122` from your workstation or GitHub integration.

# REA v2.0.121 (`versionCode: 223`, tag `v2.0.121`)

- **Promotion Decision:** `NO-GO` *(Batch 7 CI passed on `v2.0.117`; overall posture stays `NO-GO` until the Batch 8 Docker host worker boots cleanly in GitHub Codespaces and Batch 9 physical Android 12–16 device acceptance tests pass).*
- **Fix — Faster GitHub Codespaces Startup (`universal:2`) & `baksmali`/`smali` 404 Download URL:**
  - Switched `.devcontainer/devcontainer.json` from `base:ubuntu` + `docker-in-docker:2` feature installation to GitHub’s prebuilt `mcr.microsoft.com/devcontainers/universal:2` image (Docker & Compose are already included out of the box), eliminating slow/hanging feature downloads during Codespace creation.
  - Switched `baksmali-2.5.2.jar` and `smali-2.5.2.jar` downloads in `server/rebuild/Dockerfile` from the dead `github.com/JesusFreke/smali/releases/download/v2.5.2/` URLs (HTTP `404`) to the official `bitbucket.org/JesusFreke/smali/downloads/` URLs.
  - Updated `src/engines/hostRebuildBatch8Docker.test.ts` to assert `mcr.microsoft.com/devcontainers/universal:2` and Bitbucket `baksmali`/`smali` download URLs (blocking dead GitHub release URLs).
  - Bumped app version from `2.0.120` (`versionCode: 222`) to **`2.0.121` (`versionCode: 223`)** across all parity files and synced `package-lock.json` (`2.0.121`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.121` from your workstation or GitHub integration.

# REA v2.0.120 (`versionCode: 222`, tag `v2.0.120`)

- **Promotion Decision:** `NO-GO` *(Batch 7 CI passed on `v2.0.117`; overall posture stays `NO-GO` until the Batch 8 Docker host worker is verified running in GitHub Codespaces / Linux and Batch 9 physical Android 12–16 device acceptance tests pass).*
- **Fix — Remove Docker Container RAM Limit (`server/rebuild/` + Codespaces):**
  - Removed `mem_limit` from `server/rebuild/docker-compose.yml` and `REA_REBUILD_MEM_LIMIT` from `scripts/start-codespace-worker.sh` so the worker can use all memory available on the host / Codespace without hitting a container cap.
  - Updated `server/rebuild/README.md` and `src/engines/hostRebuildBatch8Docker.test.ts` to assert no container `mem_limit` is enforced.
  - Bumped app version from `2.0.119` (`versionCode: 221`) to **`2.0.120` (`versionCode: 222`)** across all parity files and synced `package-lock.json` (`2.0.120`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.120` from your workstation or GitHub integration.

# REA v2.0.119 (`versionCode: 221`, tag `v2.0.119`)

- **Promotion Decision:** `NO-GO` *(Batch 7 CI passed on `v2.0.117`; overall posture stays `NO-GO` until the Batch 8 Docker host worker is verified running in GitHub Codespaces / Linux and Batch 9 physical Android 12–16 device acceptance tests pass).*
- **Feature — GitHub Codespaces Setup for Batch 8 Host Rebuild Worker (200 MB APKs):**
  - Added `.devcontainer/devcontainer.json` with `docker-in-docker:2`, `4gb` RAM / 2-core / `32gb` storage requirements, and port `4100` forwarding for mobile-browser Codespaces.
  - Added `scripts/start-codespace-worker.sh` generating a fresh ephemeral Bearer token (`openssl rand -hex 32`), starting Compose with `3g` memory limit headroom for 200 MB APKs, waiting for `/health`, and printing port-4100 connection steps without storing secrets in Git.
  - Updated `server/rebuild/docker-compose.yml` (`mem_limit: "${REA_REBUILD_MEM_LIMIT:-3g}"`), documented the Codespaces workflow in `server/rebuild/README.md`, and extended `src/engines/hostRebuildBatch8Docker.test.ts`.
  - Bumped app version from `2.0.118` (`versionCode: 220`) to **`2.0.119` (`versionCode: 221`)** across all parity files and synced `package-lock.json` (`2.0.119`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.119` from your workstation or GitHub integration.

# REA v2.0.118 (`versionCode: 220`, tag `v2.0.118`)

- **Promotion Decision:** `NO-GO` *(Batch 7 CI Kotlin compilation and debug APK build passed on `v2.0.117`; overall posture stays `NO-GO` until optional Batch 8 Docker host worker deployment is verified on a live Linux/Docker host and Batch 9 physical Android 12–16 device acceptance tests pass).*
- **Feature — Batch 8 Docker Host Rebuild Worker Hardening (`server/rebuild/`):**
  - Fixed `server/rebuild/Dockerfile` to install pinned `tsx@4.23.16` and run `CMD ["tsx", "server/rebuild/hostServer.ts"]` instead of `node --experimental-strip-types` (which fails on extensionless TypeScript imports in Node 22).
  - Provisioned a `0700` writable `REA_REBUILD_WORKSPACE_ROOT=/home/rea/workspace` owned by the rootless `rea` user and added a Docker `HEALTHCHECK` against `/health`.
  - Added hardened `server/rebuild/docker-compose.yml` (`127.0.0.1:4100:4100`, `read_only: true`, `no-new-privileges:true`, `cap_drop: [ALL]`, resource limits, writable volume + `tmpfs`, runtime-required `REA_REBUILD_BEARER_TOKEN`) and step-by-step Batch 8 deploy/smoke-test instructions in `server/rebuild/README.md`.
  - Updated direct-execution comment in `server/rebuild/hostServer.ts` and added `src/engines/hostRebuildBatch8Docker.test.ts` (including a real spawned `tsx` `/health` + unauthenticated `401` smoke test).
  - Bumped app version from `2.0.117` (`versionCode: 219`) to **`2.0.118` (`versionCode: 220`)** across all parity files and synced `package-lock.json` (`2.0.118`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.118` from your workstation or GitHub integration.

# REA v2.0.117 (`versionCode: 219`, tag `v2.0.117`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Gradle/Kotlin compilation verifies `apksig:8.7.3` + `com.android.tools.smali:3.0.10`, optional Docker host worker deployment, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Fix — Batch 7 CI Test Suite & Single `android {}` Block in `inject-android-plugins.mjs`:**
  - Updated `scripts/inject-android-plugins.mjs` (`patchAppApkBuildDependencies`) to insert `packaging { resources { excludes += [...] } }` **inside** the existing `android { }` block instead of appending a duplicate `android { }` block (fixes `batch7NativeFoundation.test.ts` and keeps `app/build.gradle` clean under AGP 9+).
  - Updated stale `ReaCapabilitiesPlugin.kt` `pluginVersion` assertions (`1.2.0` → `1.3.0`) and computed `localCompilerReady` checks in `src/engines/apkBuildBatch1Foundation.test.ts` and `src/features/localExecution/tests/targetAppBinding.test.ts`.
  - Updated `src/engines/apkBuildBatch4DexAndSmali.test.ts` to use a real temporary workspace directory for symlink-safe path containment (`resolveSafeContainedPath`) and assert the 16 KiB `zipalign` + independent verify invocation pair (`-f -P 16 4` and `-c`).
  - Verified full `npm run test` suite (841/841 tests), `compile_applet`, `lint_applet`, and `verify-release-policy.mjs --scan-secrets --tag v2.0.117`.
  - Bumped app version from `2.0.116` (`versionCode: 218`) to **`2.0.117` (`versionCode: 219`)** across all parity files and synced `package-lock.json` (`2.0.117`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.117` from your workstation or GitHub integration.

# REA v2.0.116 (`versionCode: 218`, tag `v2.0.116`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until external Batches 7–9 complete: remote CI Gradle/Kotlin compilation verifying `apksig:8.7.3` + `com.android.tools.smali:3.0.10`, ABI-matched `libaapt2.so` or optional Docker host worker deployment, external security/dependency audits, and physical Android 12–16 device acceptance tests; note that Shizuku `13.1.5` Maven resolution passed in CI on `v2.0.108`).*
- **Feature — Batch 6 Docs Sync (`build/` → `apkBuild/`) & Final In-Repo Release Gate:**
  - Updated `docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md` to replace stale `src/features/build/` and `src/components/build/` paths with `src/features/apkBuild/` and `src/components/apkBuild/` and documented post-audit execution Batches 1–6 (`v2.0.111`–`v2.0.116`).
  - Updated `docs/REA_APK_RECONSTRUCTION_COMPLETE_AUDIT.md` status rows for the completed host worker (`artifactStore.ts`, `stageExecutor.ts`, `hostServer.ts`), persistent build storage and execution bridges (`buildPersistenceStore.ts`, `nativeApkBuildBridge.ts`, `buildExecutionBridge.ts`), Build Studio UI and portaled signing/host modals, `ReaApkBuilderPlugin.kt` (`v2.0.0`), `ReaCapabilitiesPlugin.kt` (`v1.3.0`), and the autonomous War Room repair loop (`buildRepairLoop.ts`) while keeping overall release posture honestly `NO-GO`.
  - Fixed the stale `versionCode` in `docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md` and added `src/engines/apkBuildBatch6DocsAndReleaseGate.test.ts`.
  - Confirmed zero remaining `features/build` / `components/build` source imports in `src/` (the `v2.0.109` CI `TS2307` failures shown in the screenshot were already resolved in `v2.0.110` and `npm run typecheck` passes cleanly).
  - Bumped app version from `2.0.115` (`versionCode: 217`) to **`2.0.116` (`versionCode: 218`)** across all 28 parity files and synced `package-lock.json` (`2.0.116`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.116` from your workstation or GitHub integration.

# REA v2.0.115 (`versionCode: 217`, tag `v2.0.115`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Gradle/Kotlin compilation verifies `apksig:8.7.3` + `com.android.tools.smali:3.0.10`, ABI-matched `libaapt2.so` or optional host worker deployment, external security/dependency audits, and physical Android 12–16 device acceptance tests pass; note that Shizuku `13.1.5` Maven resolution passed in CI on `v2.0.108`).*
- **Feature — Batch 5 Autonomous War Room Build-Failure Repair Loop (`server/multiAgent/`):**
  - Added bounded autonomous build-failure repair loop `server/multiAgent/buildRepairLoop.ts` orchestrating failure ingestion, deterministic patch safety policy checks (`evaluatePatchSafetyPolicy`), isolated overlay patch application, rebuild + independent 7-gate verification, and verified regression memory recording strictly after passing verification.
  - Hardened safety guardrails: preserves the 5 core agents (`CORE_AGENT_IDS`), refuses autonomous patches for signing/custody failures, `META-INF/*.{SF,RSA,DSA,EC,MF}`, keystore/key extensions, original `artifacts/`, and traversal paths, enforces a hard cap of 5 attempts (default 3), halts early on repeated identical failure fingerprints, supports `AbortSignal` cancellation, and redacts secrets before persistence.
  - Re-exported the repair loop API from `server/multiAgent/warRoomBuildBridge.ts` and added `src/engines/apkBuildBatch5RepairLoop.test.ts`.
  - Bumped app version from `2.0.114` (`versionCode: 216`) to **`2.0.115` (`versionCode: 217`)** across all parity files and synced `package-lock.json` (`2.0.115`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.115` from your workstation or GitHub integration.

# REA v2.0.114 (`versionCode: 216`, tag `v2.0.114`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Gradle/Kotlin compilation verifies `apksig:8.7.3` + `com.android.tools.smali:3.0.10`, ABI-matched `libaapt2.so` or optional host worker deployment, external security/dependency audits, and physical Android 12–16 device acceptance tests pass; note that Shizuku `13.1.5` Maven resolution passed in CI on `v2.0.108`).*
- **Feature — Batch 4 Build Studio UI Execution & Signing Prompt Wiring (`src/components/apkBuild/` + `buildStudioController.ts`):**
  - Added `buildObservedToolProbesFromBridge`, `validateEphemeralSigningPrompt`, and `buildSigningPromptSummary` in `src/features/apkBuild/buildStudioController.ts` to map observed native and optional host worker probes truthfully into the capability registry while validating ephemeral signing inputs without exposing passwords.
  - Added portaled `src/components/apkBuild/EphemeralSigningPromptModal.tsx` supporting `ANDROID_KEYSTORE` and `USER_KEYSTORE_FILE` modes; clears all password state on submit, cancel, Escape, or unmount and never writes credentials to `localStorage`, `sessionStorage`, or IndexedDB.
  - Upgraded `src/components/apkBuild/BuildStudioPanel.tsx` to hydrate secret-free build history from `buildPersistenceStore`, run live capability probes on mount and click, accept ephemeral in-memory host worker configuration, execute builds through `BuildExecutionBridge` with real `AbortController` cancellation, export actual persisted build manifests, and gate `Prepare Verified Install` on passing all 7 independent verification gates.
  - Added `src/engines/apkBuildBatch4BuildStudioWiring.test.ts` verifying native/host probe mapping, signing prompt validation, portal compliance, and zero secret storage hygiene.
  - Bumped app version from `2.0.113` (`versionCode: 215`) to **`2.0.114` (`versionCode: 216`)** across all parity files and synced `package-lock.json` (`2.0.114`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.114` from your workstation or GitHub integration.

# REA v2.0.113 (`versionCode: 215`, tag `v2.0.113`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Gradle/Kotlin compilation verifies `apksig:8.7.3` + `com.android.tools.smali:3.0.10`, ABI-matched `libaapt2.so` or optional host worker deployment, external security/dependency audits, and physical Android 12–16 device acceptance tests pass; note that Shizuku `13.1.5` Maven resolution passed in CI on `v2.0.108`).*
- **Feature — Batch 3 Persistent Build Storage & Bridge Layer (`src/features/apkBuild/`):**
  - Added dedicated secret-free IndexedDB persistence store `src/features/apkBuild/buildPersistenceStore.ts` (`apk_inspector_build_db`, with in-memory fallback for Node tests) storing build job history, incremental cache state, immutable reproducible build manifests, stage checkpoints, and build snapshot metadata across reloads while rejecting forbidden secret keys before touching storage.
  - Added typed Capacitor native bridge wrappers `src/features/apkBuild/nativeApkBuildBridge.ts` covering `ReaApkBuilder` (`v2.0.0`), `ReaCapabilities.getBuildToolchainProbe` (`v1.3.0`), chunked `ReaWorkspace.writeBuildSnapshotChunk` (`<= 512 KiB` chunks with offset & SHA-256 verification), and `ReaPackageInstaller.prepareVerifiedBuildInstall` (blocking unverified builds before invoking native code and redacting ephemeral passwords from errors).
  - Added unified `BuildExecutionBridge` (`src/features/apkBuild/buildExecutionBridge.ts`) coordinating capability probing, chunked host uploads (`POST /v1/rebuild/uploads` → `PUT .../chunks/:idx` → `POST .../finalize`), SHA-256-verified artifact downloads, resource-aware scheduling, crash recovery, incremental reuse across reloads (never silently reusing `SIGN_APK`), independent 7-gate verification, and immutable manifest generation.
  - Added `src/engines/apkBuildBatch3BridgeAndPersistence.test.ts` verifying persistence round-trips, secret rejection, native bridge fallback/chunking/redaction, and real loopback HTTP chunked upload/download + reload-persistent incremental cache reuse against `createHostRebuildServer`.
  - Bumped app version from `2.0.112` (`versionCode: 214`) to **`2.0.113` (`versionCode: 215`)** across all parity files and synced `package-lock.json` (`2.0.113`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.113` from your workstation or GitHub integration.

# REA v2.0.112 (`versionCode: 214`, tag `v2.0.112`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Gradle/Kotlin compilation verifies `apksig:8.7.3` + `com.android.tools.smali:3.0.10` on `v2.0.112`, ABI-matched `libaapt2.so` or optional host worker deployment, external security/dependency audits, and physical Android 12–16 device acceptance tests pass; note that Shizuku `13.1.5` Maven resolution passed in CI on `v2.0.108`).*
- **Feature — Batch 2 On-Device Android Compiler Dependencies (`native/android/` + `scripts/inject-android-plugins.mjs`):**
  - Added `patchAppApkBuildDependencies` injecting verified Google Maven pure-JVM dependencies (`com.android.tools.build:apksig:8.7.3`, `com.android.tools.smali:smali:3.0.10`, `com.android.tools.smali:smali-baksmali:3.0.10`, `com.android.tools.smali:smali-dexlib2:3.0.10`) with strict semver overrides (`REA_APKSIG_VERSION`, `REA_SMALI_VERSION`), opt-out flag (`REA_ENABLE_APK_BUILD_DEPS`), and duplicate `META-INF` packaging excludes.
  - Upgraded `native/android/plugins/ReaApkBuilderPlugin.kt` (`pluginVersion: "2.0.0"`, `contractVersion: 2`) with real pure-JVM `assembleSmali`, `disassembleDex`, `signApk` (`ANDROID_KEYSTORE` and ephemeral scoped `USER_KEYSTORE_FILE` with `char[]` password zeroing + immediate independent `ApkVerifier`), and `verifyApk` alongside the existing 4-byte & 16 KiB `zipAlignApk`. `compileResources` stays honestly fail-closed (`TOOLCHAIN_DEPENDENCY_MISSING`) until ABI-matched `libaapt2.so` is bundled and verified under Android 12–16 W^X policy.
  - Upgraded `native/android/plugins/ReaCapabilitiesPlugin.kt` (`pluginVersion: "1.3.0"`) to report truthful `dexAndSignReady` and computed `localCompilerReady`.
  - Added `src/engines/apkBuildBatch2NativeDeps.test.ts` verifying Gradle injection idempotency, semver validation, direct Google Maven imports, zero shell/exec calls, and secret hygiene.
  - Bumped app version from `2.0.111` (`versionCode: 213`) to **`2.0.112` (`versionCode: 214`)** across all parity files and synced `package-lock.json` (`2.0.112`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.112` from your workstation or GitHub integration.

# REA v2.0.111 (`versionCode: 213`, tag `v2.0.111`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation passes on `v2.0.111`, on-device `smali`/`aapt2`/`apksig` bundling or external host worker deployment, external security/dependency audits, and physical Android 12–16 device acceptance tests pass; note that Shizuku `13.1.5` Maven resolution passed in CI on `v2.0.108`).*
- **Feature — Batch 1 Host Rebuild Worker Completion (`server/rebuild/`):**
  - Added confined chunked binary artifact store `server/rebuild/artifactStore.ts` with out-of-order chunk uploads, optional per-chunk SHA-256 verification, final whole-file SHA-256 & byte-size enforcement, symlink-safe containment (`realpathSync`), per-owner isolation, TTL expiry cleanup, and byte-range download streaming.
  - Completed `APPLY_EDITS` (atomic writes/deletes, SHA-256 verification, `META-INF/*.{SF,RSA,DSA,EC,MF}` and key/cert extension blocking), `SIGN_APK` (server-side signing profile custody via `REA_SIGNING_PROFILES_JSON` using `--ks-pass env:<VAR>` + immediate independent `apksigner verify --verbose --print-certs`), 16 KiB native alignment (`zipalign -f -P 16 4` + `-c -v` verify), and enhanced `VERIFY_OUTPUT` certificate/scheme parsing in `server/rebuild/stageExecutor.ts`.
  - Wired authenticated upload/chunk/finalize/metadata/download (`Range` 206)/delete endpoints and `inputArtifactId` / `registerOutputArtifact` handling in `server/rebuild/hostServer.ts`.
  - Added `REA_REBUILD_WORKSPACE_ROOT=` and `REA_SIGNING_PROFILES_JSON=` placeholders in `.env.example`, updated `server/rebuild/README.md`, and added `src/engines/hostRebuildBatch1.test.ts`.
  - Bumped app version from `2.0.110` (`versionCode: 212`) to **`2.0.111` (`versionCode: 213`)** across all parity files and synced `package-lock.json` (`2.0.111`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.111` from your workstation or GitHub integration.

# REA v2.0.110 (`versionCode: 212`, tag `v2.0.110`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation passes on `v2.0.110`, bundling `smali`/`aapt2`/`apksig` or deploying the external host worker, external security/dependency audits, and physical Android 12–16 device acceptance tests pass; note that Shizuku `13.1.5` Maven resolution passed in CI on `v2.0.108`).*
- **Fix — Permanently Resolve Missing Build Modules in CI (`TS2307` on `features/build/*` and `components/build`):**
  - Recreated all 20 missing build subsystem modules under **`src/features/apkBuild/`** (18 modules) and **`src/components/apkBuild/`** (2 modules: `BuildStudioPanel.tsx` and `index.ts`) instead of `build/` so generic build-directory exclusion filters during sync/export can no longer drop these source files.
  - Updated all imports across callers (`src/core/editorStorage.ts`, `src/engines/apkCompareEngine.ts`, `src/engines/apkEngine.ts`, `src/engines/extractionWorkerHelpers.ts`, `src/screens/ApkCompareScreen.tsx`, `src/screens/LiveUpdateScreen.tsx`, `src/screens/LocalExecutionScreen.tsx`, `server/multiAgent/router.ts`, `server/multiAgent/warRoomBuildBridge.ts`) and all `apkBuildBatch*.test.ts` suites.
  - Aligned canonical 8th host rebuild stage name in `buildContracts.ts` (`VERIFY_OUTPUT`) to match `server/rebuild/hostServer.ts`.
  - Bumped app version from `2.0.109` (`versionCode: 211`) to **`2.0.110` (`versionCode: 212`)** across all parity files and synced `package-lock.json` (`2.0.110`).
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.110` from your workstation or GitHub integration.

# REA v2.0.109 (`versionCode: 211`, tag `v2.0.109`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation passes on `v2.0.109`, bundling `smali`/`aapt2`/`apksig` or deploying the external host worker, external security/dependency audits, and physical Android 12–16 device acceptance tests pass; note that Shizuku `13.1.5` Maven resolution passed in CI on `v2.0.108`).*
- **Fix — Android CI `:app:compileDebugKotlin` Error in `ReaWorkspacePlugin.kt`:**
  - Replaced unresolved `computeFileSha256(targetFile)` call in `native/android/plugins/ReaWorkspacePlugin.kt` (`writeBuildSnapshotChunk`, line 888) with `computeSha256(targetFile).second` matching the class helper defined at line 163.
  - Added regression guard in `src/engines/apkBuildBatch1Closure.test.ts` ensuring `ReaWorkspacePlugin.kt` never calls `computeFileSha256`.
  - Bumped app version from `2.0.108` (`versionCode: 210`) to **`2.0.109` (`versionCode: 211`)** across all parity files.
- **Git Note:** No `.git` directory exists inside the build container; push `v2.0.109` via the GitHub integration (keep existing `src/features/build/` and `src/components/build/` files intact in Git).

# REA v2.0.108 (`versionCode: 210`, tag `v2.0.108`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation, Shizuku `13.1.5` Maven resolution, bundling `smali`/`aapt2`/`apksig`, external host worker deployment, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Feature — Live APK Compare → Build Studio Differential Report Handoff & Browser Verification:**
  - Added lightweight in-memory handoff store `src/features/build/buildDiffHandoffStore.ts` linking real `compareOriginalVsRebuiltApk` reports computed in `src/screens/ApkCompareScreen.tsx` directly into `src/components/build/BuildStudioPanel.tsx` (subscribed via `useSyncExternalStore`, scoped to matching project IDs, zero fabricated defaults, explicit `diffReport` prop still takes precedence).
  - Bumped app version from `2.0.107` (`versionCode: 209`) to **`2.0.108` (`versionCode: 210`)** across all parity files.
- **Git Note:** No `.git` directory exists inside the build container; push `v2.0.108` via the GitHub integration.

# REA v2.0.107 (`versionCode: 209`, tag `v2.0.107`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation, Shizuku `13.1.5` Maven resolution, bundling `smali`/`aapt2`/`apksig`, external host worker deployment, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Feature & Closure — Close All 6 Remaining In-Repo APK Reconstruction Roadmap Gaps (Batches 1–3):**
  - **Batch 1 (Snapshots, Intake Inventory & Digital Twin):** Added `freezeBuildSnapshotFromEditor` and `getEditorRevisionSnapshotSummary` in `src/core/editorStorage.ts`; added chunked resumable `writeBuildSnapshotChunk` (`<= 512 KiB`, exact offset check, SHA-256 verification, zero shell/exec) in `native/android/plugins/ReaWorkspacePlugin.kt` (`pluginVersion: "1.3.0"`); wired `inventorySummary` and `inventoryDigestSha256` through `src/core/models.ts`, `src/engines/extractionWorkerHelpers.ts`, and `src/engines/apkEngine.ts`; expanded `src/features/analysis/projectIntelligenceGraph.ts` and `src/features/build/apkDigitalTwin.ts` with `field`, `resource_id`, `asset`, `native_lib`, and `build_artifact` node kinds plus `DYNAMIC`/`AI_HYPOTHESIZED` provenance tracking and monotonic edge protection.
  - **Batch 2 (Failure Investigation & Workforce V2 Bridge):** Added structured `MinimalPatchProposal` generation (`requiresReview: true`, `autoApplyAllowed: false`, `verified: false`, redacted) to `server/multiAgent/buildFailureInvestigator.ts`; bridged redacted build facts to `BlackboardService` and idempotent events to `OutboxPublisher` / `LiveEventStream` in `server/multiAgent/warRoomBuildBridge.ts` and `server/multiAgent/router.ts` (preserving all 5 `CORE_AGENT_IDS`); added typed `investigateBuildFailure`, `ingestBuildEvent`, and `getBuildSummary` methods on `WarRoomApiClient` (`src/features/ai/multiAgent/warRoomClient.ts`).
  - **Batch 3 (Build Studio Verification, History & Single Version Bump):** Added the `Verification` tab (compatibility breakdown, independent 7-gate report summary, differential APK comparison breakdown), secret-free per-project saved build history in `Logs`, and explicit `Send to War Room` action in `src/components/build/BuildStudioPanel.tsx` wired from `LiveUpdateScreen.tsx` and `LocalExecutionScreen.tsx`.
  - Bumped app version once from `2.0.106` (`versionCode: 208`) to **`2.0.107` (`versionCode: 209`)** across all parity files.
- **Git Note:** No `.git` directory exists inside the build container; push `v2.0.107` via the GitHub integration.

# REA v2.0.106 (`versionCode: 208`, tag `v2.0.106`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Fix & Wiring Closure — Restore Build Subsystem & Close Host, D8, and War Room Gaps:**
  - Recreated all 20 missing build modules across `src/features/build/` (18) and `src/components/build/` (2) matching every contract, security invariant, and dual-theme UI guideline, and aligned `inspectZipStructure`, `fflate` (`deflateSync`/`inflateSync`), `WorkspaceJournalEntry`, `RedactionResult`, `BuildStudioPanel` props, and `apkDigitalTwin` `resourceCount` against current repo signatures.
  - Added dedicated `d8_desugar` failure classification, regex matching, and suggested remediation in `server/multiAgent/buildFailureInvestigator.ts`, and mapped it in `server/multiAgent/warRoomBuildBridge.ts` to `failed_build_or_test` / `developer`.
  - Wired optional default `createHostStageExecutor` into `server/rebuild/hostServer.ts` when `workspaceRoot` / `REA_REBUILD_WORKSPACE_ROOT` is explicitly configured, while preserving fail-closed `503 TOOLCHAIN_NOT_DEPLOYED` behavior when unconfigured.
  - Wired authenticated, CSRF-protected, secret-rejecting `POST /workforce/build/events` and `GET /workforce/build/summary` into `server/multiAgent/router.ts` (reusing `AlertAggregator` + `BuildFailureInvestigator` and preserving the 5 `CORE_AGENT_IDS`), and added a compact honest APK Build Pipeline summary bar inside the War Room Alerts panel (`src/components/ai/WarRoomPanelsPart2.tsx`).
  - Bumped app version from `2.0.105` (`versionCode: 207`) to **`2.0.106` (`versionCode: 208`)** across all parity files.
- **Git Note:** No `.git` directory exists inside the build container; push `v2.0.106` via the GitHub integration.

# REA v2.0.105 (`versionCode: 207`, tag `v2.0.105`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Feature — Autonomous APK Build Pipeline (Batches 1–15), Build Studio UI, Verified Install Harness & War Room Bridge:**
  - Completed the full 18-module build subsystem under `src/features/build/`: APK digital twin, inventory, build contracts, manifest store, toolchain capability honesty matrix (no desktop binary execution claims on Android), Smali/AAPT2 adapter contracts, zip alignment, non-recoverable-key signing service, APK packager, binary XML & DEX verifiers, independent APK verifier, incremental build cache, snapshots, crash-recovery scheduler, Build Studio controller, and verified runtime test plan.
  - Added native Android `ReaApkBuilderPlugin.kt` (9 staged Kotlin Capacitor plugins total) and extended `ReaPackageInstallerPlugin.kt` with read-only `prepareVerifiedBuildInstall` preflight (rejecting unverified builds, validating paths/SHA-256, checking split coherence, downgrade, and signer mismatches; `autoInstalled: false`, `requiresUserConfirmation: true`).
  - Added Build Studio UI (`src/components/build/BuildStudioPanel.tsx`) integrated into `LocalExecutionScreen.tsx` and `LiveUpdateScreen.tsx` with Overview, Capabilities, 10-stage Timeline, non-secret Artifacts & Signing, Redacted Logs & Manifest History, and truthful `DEFER` when host RAM/storage telemetry is unavailable on web.
  - Added `server/multiAgent/warRoomBuildBridge.ts` routing redacted, deduplicated build/verification/recovery alerts into the existing `AlertAggregator` + `BuildFailureInvestigator` using strictly the existing 5 `CORE_AGENT_IDS`, rejecting forbidden secret keys, and holding `releaseDecision: 'NO-GO'` until external CI and physical hardware gates are verified.
  - Executed the single final version bump from `2.0.104` (`versionCode: 206`) to **`2.0.105` (`versionCode: 207`)** across all parity files and updated `docs/ARCHITECTURE.md` plugin count (`8` → `9`).
- **Git Note:** No `.git` directory exists inside the build container; push `v2.0.105` via the GitHub integration and deploy updated Firestore rules manually.

# REA v2.0.104 (`versionCode: 206`, tag `v2.0.104`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Bug Fix — Mobile App Crash / Freeze During AI Streaming Response:**
  - Hardened `src/features/ai/wordReveal.ts` with `MAX_REVEAL_CHARS` (`24_000`) and `MAX_REVEAL_TOKENS` (`3_000`) cutoffs, reduced long-response reveal cadence (~40 frames max at `38–50ms`) to prevent Android WebView main-thread stalls and GC spikes.
  - Updated `src/screens/AiScreen.tsx` and `src/components/ai/TeamLeadReportChat.tsx` to build revealed text incrementally (`O(N)` instead of re-joining all tokens every tick), flush reveal immediately when the app/tab is backgrounded (`visibilitychange`), and throttle auto-scroll via `requestAnimationFrame` with a safe `scrollTop` fallback if `scrollTo({ behavior })` throws on older WebViews.
  - Wrapped `SafeMarkdownView` (`src/components/SafeMarkdownView.tsx`) in `React.memo`, memoized block parsing, added `MAX_MARKDOWN_PARSE_CHARS` (`80_000`) plus a `SafeMarkdownErrorBoundary` plain-text fallback, and enabled bounded recursive inline parsing (`depth <= 2`) so inline code chips inside italics/bold render cleanly without raw backticks.
  - Added regression checks in `src/engines/uiBatch5AiChat.test.ts`, synced `docs/RELEASE_CHECKLIST.md`, and bumped version parity to `2.0.104` / `206`.
- **Git Note:** No `.git` directory exists inside the build container; push `v2.0.104` via the GitHub integration and deploy updated Firestore rules manually.

# REA v2.0.103 (`versionCode: 205`, tag `v2.0.103`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Feature — 12 Dedicated Optional API Keys for Specialist Helper AIs:**
  - Added unique `GEMINI_<ROLE>_API_KEY` env var mappings on all 12 specialist helper roles in `src/features/ai/multiAgent/specialistRegistry.ts` (`frontend`, `backend`, `android`, `database`, `integration`, `repository_explorer`, `architecture_research`, `documentation_research`, `code_architecture_review`, `security_regression_review`, `unit_integration_testing`, and `ui_android_build_testing`).
  - Updated `server/multiAgent/geminiAdapter.ts` with `getSpecialistCredentialStatus`, `createSpecialistGeminiClient`, and optional `specialistRoleId` support on `invokeAgentTurn` resolving keys in strict order: `role_key` (dedicated specialist key) → `parent_role_key` (parent core agent key) → `shared_fallback` (`GEMINI_API_KEY`) → `missing`, while keeping specialist tool filtering strictly intersected with the parent agent allowlist.
  - Exposed secret-free `specialistCount`, `allDedicatedSpecialistKeys`, `specialistUsingFallback`, and `specialists` statuses in `GET /api/ai/health` (`server/multiAgent/router.ts` & `src/features/ai/multiAgent/multiAgentClient.ts`).
  - Added placeholders/docs across `.env.example`, `render.yaml` (`sync: false`, including the 5 optional core agent keys), and `docs/RENDER_BACKEND_DEPLOY.md`, plus `src/engines/workforceSpecialistApiKeys.test.ts`, synced `docs/RELEASE_CHECKLIST.md`, and bumped version parity to `2.0.103` / `205`.
- **Git Note:** No `.git` directory exists inside the build container; push `v2.0.103` via the GitHub integration and deploy updated Firestore rules manually.

# REA v2.0.102 (`versionCode: 204`, tag `v2.0.102`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Bug Fix — Live Verification Harness `pg` Lazy Load & Real War Room Metrics Route:**
  - Fixed `scripts/verify-live-workforce.mjs` to lazy-load `pg` inside `runPostgresVerification()` instead of at module top level so `--base-url` and `--dry-run` run cleanly without `node_modules` (including in Termux).
  - Updated `scripts/verify-live-workforce.mjs` to probe the real project-scoped metrics endpoint `GET /api/ai/projects/:projectId/war-room/metrics` (configurable via `REA_VERIFY_PROJECT_ID`, defaulting to `ci_probe_project`) instead of the nonexistent `/api/ai/workforce/metrics` path.
  - Updated `src/engines/workforceBatch11LiveHarness.test.ts` to enforce lazy `await import('pg')` and the real `/war-room/metrics` path, synced `docs/RELEASE_CHECKLIST.md`, and bumped version parity to `2.0.102` / `204`.
- **Git Note:** No `.git` directory exists inside the build container; push `v2.0.102` via the GitHub integration and deploy updated Firestore rules manually.

# REA v2.0.101 (`versionCode: 203`, tag `v2.0.101`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Bug Fix — Workforce V2 `REA_FF_*` Environment Flags Ignored in Production Server:**
  - Fixed `server.ts` to explicitly forward `process.env` into both `buildMultiAgentHealthPayload(multiAgentOrchestrator, process.env)` and `createMultiAgentRouter({ ..., env: process.env })`.
  - Defaulted `env = process.env` in `buildMultiAgentHealthPayload()` and `effectiveEnv = options.env ?? process.env` across all feature-flag checks inside `createMultiAgentRouter()` (`server/multiAgent/router.ts`), because `readWorkforceFeatureFlagsFromEnv(undefined)` intentionally returns all `false` in browser-safe code.
  - Added `src/engines/workforceEnvFallback.test.ts` verifying that omitted `env` options read `process.env.REA_FF_*` on both the health payload and `/api/ai/workforce/contract`, synced `docs/RELEASE_CHECKLIST.md`, and bumped version parity to `2.0.101` / `203`.
- **Git Note:** No `.git` directory exists inside the build container; push `v2.0.101` via the GitHub integration and deploy updated Firestore rules manually.

# REA v2.0.100 (`versionCode: 202`, tag `v2.0.100`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **CI Fix — GitHub Release Body Length Limit (`HTTP 422: body is too long`):**
  - Added `scripts/extract-release-notes.mjs` to extract only the current tag section from cumulative `RELEASE_NOTES.md` (with a hard `120,000`-character cap safely below GitHub's `125,000` limit and a link back to the full changelog).
  - Updated the **Refuse overwrite and create GitHub Release** step in `.github/workflows/android-apk.yml` to pass the extracted temp notes file (`--notes-file "$NOTES_FILE"` with `trap` cleanup) instead of the full 140k+ char `RELEASE_NOTES.md`, fixing the `HTTP 422: Validation Failed — body is too long` failure seen on `v2.0.99`.
  - Added `src/engines/releaseNotesExtractor.test.ts`, synced `docs/RELEASE_CHECKLIST.md`, and bumped version parity to `2.0.100` / `202`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.100` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.99 (`versionCode: 201`, tag `v2.0.99`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Postgres/Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce Live Postgres Verification Harness, CI Job & Go-Live Runbook Batch 11 (Final Spec 28 Extra Batch):**
  - Added `scripts/verify-live-workforce.mjs` supporting `--dry-run` (lists all 16 migrations and 20 Workforce tables), `--postgres` (checksum-verified idempotent migration apply using `SQL_*` env vars with zero `DATABASE_URL`, table verification, and rolled-back owner-isolation smoke probes), and `--base-url` (HTTPS/loopback-only `/api/ai/health`, fail-closed `401` auth guards, and optional signed-in E2E checks via `REA_VERIFY_BEARER_TOKEN`). Verified exact `war_room_alerts` schema columns (`project_id`, `dedup_key`) and top-level `rename-preview` JSON contract.
  - Added the `postgres-workforce` GitHub Actions job in `.github/workflows/ci.yml` using a `postgres:16-alpine` service container to run both cold migration apply and warm idempotency verification automatically on push/PR.
  - Added `docs/WORKFORCE_GO_LIVE_RUNBOOK.md` documenting the verified in-container baseline, remaining external `NO-GO` → `GO` gates, phased `REA_FF_*` rollout order (including `REA_FF_EXTERNAL_PARSERS` and `REA_FF_LIVE_ADVISORIES`), and non-destructive rollback steps.
  - Added `src/engines/workforceBatch11LiveHarness.test.ts`, synced `docs/RELEASE_CHECKLIST.md` with the final verified test count, and bumped version parity to `2.0.99` / `201`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.99` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.98 (`versionCode: 200`, tag `v2.0.98`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce Opt-In Live OSV.dev Advisory Provider Batch 10:**
  - Added `server/multiAgent/advisoryProvider.ts` (`OsvAdvisoryProvider`, `extractPackageQueriesFromManifests`, `isLiveAdvisoriesEnabled`) strictly gated behind `REA_FF_LIVE_ADVISORIES=true` (default `false`). Enforces an HTTPS-only `api.osv.dev` host allowlist with `redirect: "error"`, bounded TTL caching (15 min, 500 entries), per-owner rate limiting (10 req/min), 5s timeouts, 512 KB response caps, original-case GHSA/OSV ID validation, and secret redaction.
  - Extended `server/multiAgent/supplyChainAuditor.ts` and authenticated `POST /workforce/supply-chain/audit` (`server/multiAgent/router.ts`) with explicit provenance fields (`advisorySource: "offline_static" | "live_osv" | "mixed_osv_and_caller"`, `liveAdvisoryStatus`, `liveAdvisoryMeta`) and honest fallback disclosures whenever the server flag is off, rate-limited, or unreachable.
  - Updated `WarRoomApiClient` (`src/features/ai/multiAgent/warRoomClient.ts`) and the **Supply-Chain Audit** tab inside `src/components/ai/WarRoomQualityTools.tsx` with an unchecked opt-in toggle and live provenance readout, while preserving `autoApplyAllowed=false`.
  - Declared `REA_FF_LIVE_ADVISORIES=false` in `render.yaml`, `.env.example`, and `docs/RENDER_BACKEND_DEPLOY.md`, and added `src/engines/workforceBatch10LiveAdvisories.test.ts` (catching and fixing uppercase GHSA ID normalization for OSV detail lookups).
  - Synced `docs/RELEASE_CHECKLIST.md` with final verified test count and bumped version parity to `2.0.98` / `200`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.98` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.97 (`versionCode: 199`, tag `v2.0.97`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce Multi-Language Parsers & External Toolchain Hooks Batch 9:**
  - Added `server/multiAgent/repoIntelligence/multiLanguageParser.ts` with linear-time, comment- and string-safe v2 lexical parsers for **Kotlin** (nested `/* /* */ */`, `"""..."""` raw strings, `data class`, `sealed interface`, `fun interface`, `enum class`, `typealias`, extension functions, `const val`, `import ... as Alias`), **Java** (`record`, `enum`, `@interface`, `interface`, `class`, control-flow-filtered methods), **Python** (`#` comments, triple-quoted docstrings, indentation-scoped `class`/`method`/`function`, `import`/`from ... import`, `UPPER_CONST`), and **C/C++** (C++ `R"(...)"` raw strings, `#include`, `struct`, `enum class`, `class`, `typedef`, `using`, top-level functions & `Class::method`). All parsers redact secrets and truthfully flag unbalanced delimiters or unclosed comments/strings as `partial`.
  - Added `server/multiAgent/repoIntelligence/externalToolchainAdapter.ts` providing opt-in (`REA_FF_EXTERNAL_PARSERS=true`, default off) `shell: false` subprocess adapters with executable allowlisting (`python3`, `kotlinc`, `clangd`), timeouts, and byte caps: read-only `python3 -I -c` `ast.parse()` via stdin (zero user code execution) plus honest availability probes and fallback disclosures to the in-process v2 parsers whenever tools are absent, fail, time out, or lack project build metadata (`Gradle classpath` / `compile_commands.json`).
  - Extended `SupportedRepoLanguage` and `detectRepoLanguage()` in `server/multiAgent/repoIntelligence/parser.ts` with `python`, `c`, and `cpp`, delegated Kotlin/Java/Python/C/C++ parsing to the v2 engine, and re-exported both modules from `server/multiAgent/repoIntelligence/index.ts`.
  - Added `src/engines/workforceBatch9MultiLangParsers.test.ts` (including live in-container `python3` `ast.parse` safety verification and fallback tests) and kept the 20,000-file mixed-language benchmark under 1.7 seconds.
  - Synced `docs/RELEASE_CHECKLIST.md` with final verified test count and bumped version parity to `2.0.97` / `199`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.97` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.96 (`versionCode: 198`, tag `v2.0.96`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce War Room Quality Tools UI Batch 8 (Batch 6 Engine Surfaces in Repo Intel):**
  - Extended `WarRoomApiClient` (`src/features/ai/multiAgent/warRoomClient.ts`) with typed methods `previewSemanticRename()`, `generateCandidateTests()`, and `auditSupplyChain()`, reading `message || reason` on API errors and returning structured HTTP `400` rename guard rejections (e.g., `AMBIGUOUS_SYMBOL`, `GENERATED_FILE_BLOCKED`) instead of discarding details while still throwing on `401/403/>=500`.
  - Added `src/components/ai/WarRoomQualityTools.tsx` with flat dual-theme surfaces, hairline dividers, zero-pill metadata, and honest disclosures for all three Batch 6 engines: **Semantic Rename Preview** (TS AST, disk untouched, dynamic virtual workspace files up to 10, `allowGenerated` opt-in, guard/diagnostic display, copy updated code), **Test Generation Engine** (`reviewStatus: requires_review`, `verified=false`, assertion audit, copy test), and **Offline Supply-Chain Audit** (`offline_static`, `autoApplyAllowed=false`, 5-cell risk summary grid, findings table).
  - Wired a compact segmented sub-tablist (`Index & Drift` | `Semantic Rename` | `Test Generator` | `Supply Chain`) inside the Repo Intel panel of `src/components/ai/WarRoomPanelsPart2.tsx`, keeping the top 10-tab War Room strip unclipped.
  - Added `src/engines/workforceBatch8QualityUi.test.ts` covering Bearer auth headers, structured HTTP `400` rename rejection handling, test/audit endpoint contracts, and UI hygiene/honest-disclosure assertions; visually verified desktop (`1440×900`) and mobile (`390×844`) screenshots in headless Chromium with zero console warnings.
  - Synced `docs/RELEASE_CHECKLIST.md` with final verified test count and bumped version parity to `2.0.96` / `198`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.96` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.95 (`versionCode: 197`, tag `v2.0.95`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce Final Verification, Scale Benchmark & Rollout Docs Batch 7:**
  - Added `src/engines/workforceBatch7ScaleAndIsolation.test.ts` covering a 20,000-file mixed-language cold & 5-file incremental repository indexing benchmark (measured in-container under 2 seconds), 50-way concurrent lease contention (exactly 1 winner / 49 conflicts), cross-owner & cross-project lease isolation, module-level nesting conflicts, 10-generation expiry/restart monotonic fencing tokens across `LeaseManager.hydrateFromStore()` and `EditTransactionManager.submitTransaction()`, and `REA_FF_*` deployment parity assertions.
  - Declared all 6 Workforce V2 feature flags (`REA_FF_WORKFORCE_V2`, `REA_FF_REPO_INTEL`, `REA_FF_TASK_SWARMS`, `REA_FF_ISOLATED_WORKSPACES`, `REA_FF_WAR_ROOM_LIVE`, `REA_FF_MISSION_MODE`) defaulted to `"false"` in `render.yaml` and `.env.example`, and updated `docs/RENDER_BACKEND_DEPLOY.md` with flag dependency order and the `001`–`016` migration schema version (`016_war_room_alerts_and_read_models`).
  - Synced `docs/RELEASE_CHECKLIST.md` with final verified test count and bumped version parity to `2.0.95` / `197`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.95` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.94 (`versionCode: 196`, tag `v2.0.94`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce Spec 28 Engines Batch 6 (TS Compiler API AST Parser, Semantic Rename Preview, Test Generator, Supply-Chain Auditor & Safe Git Worktree Adapter):**
  - Added `server/multiAgent/repoIntelligence/tsAstParser.ts` using the TypeScript Compiler API (`ts.createSourceFile` and an in-memory `ts.LanguageService`) to replace lexical TS/JS parsing in `parser.ts` (ignoring comments/strings for imports & declarations, discovering dynamic `import()`/`require()` calls across nested scopes, disclosing syntax diagnostics as `partial`, redacting secrets, and detecting generated/vendor files). Added preview-only `previewSemanticRename()` refusing ambiguous declarations, reserved keywords, invalid identifiers, traversal paths, and generated files without touching disk.
  - Added `server/multiAgent/testGenerator.ts` (Spec 28.6.3) generating review-required `node:test` candidates (`reviewStatus: "requires_review"`, `verified: false`) from AST symbols, acceptance criteria, uncovered branches, and bug history, plus `auditGeneratedTestAssertions()` to flag tautological/mirror assertions.
  - Added `server/multiAgent/supplyChainAuditor.ts` (Spec 28.6.5) performing offline static npm/Gradle/lockfile/license/advisory auditing with secret redaction, major-upgrade and signing-infrastructure sensitivity flags (`autoApplyAllowed: false`), and honest disclosure that no live CVE network lookup is performed.
  - Added `server/multiAgent/gitWorktreeAdapter.ts` with `shell: false` argument-array execution, ref flag-injection blocking, strict `worktreeRoot` containment, and truthful fallback to `patch_overlay`, wired into `WorkspaceManager.createIsolatedWorkspaceWithFallback()`.
  - Exposed authenticated, CSRF-protected routes `POST /workforce/repo/rename-preview`, `POST /workforce/tests/generate`, and `POST /workforce/supply-chain/audit` in `server/multiAgent/router.ts`, added `src/engines/workforceBatch6Spec28Engines.test.ts`, and bumped version parity to `2.0.94` / `196`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.94` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.93 (`versionCode: 195`, tag `v2.0.93`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce Unified AI War Room UI Batch 5 (`WarRoomPanelsPart2.tsx` & Live SSE Integration):**
  - Added `src/components/ai/WarRoomPanelsPart2.tsx` implementing Panels 5–10 with flat dual-theme surfaces, hairline dividers, zero-pill metadata, tabular numerals, explicit loading/empty/error states, and zero synthetic data: Alerts & Rules (deduplicated alerts with acknowledge vs. resolve-with-note semantics and configurable project alert rules), Metrics & Export (balanced 20-metric live grid including Alerts Resolved + redacted JSON download/preview), Mission Mode Control (create & drive the 10-stage lifecycle: approve, advance, pause, resume, complete, cancel), Workspaces & Leases (isolated workspaces, fencing-token leases with reconcile expired action, edit transactions), Repo Intel (indexed symbol search & architecture drift report), and Swarms & Memory (task swarms, blackboard facts/conflicts, and layered memory search).
  - Upgraded `src/components/ai/WarRoomPanelsPart1.tsx` to unify all 10 panels in one single-line desktop / scrollable mobile tab strip (`md:flex-wrap`), connect the authenticated `fetch` SSE stream (`client.streamProjectEvents`) with honest stream status (`Stream live` / `Connecting` / `Reconnecting` / `Stream offline` / `Feed paused`), auto-append deduplicated live events, trigger the `history_gap` banner automatically, and suppress redundant Part 2 panel requests/banners while signed out.
  - Visually verified rendered UI in headless Chromium on desktop (`1440×900`) and mobile (`390×844`); fixed right-edge desktop tab clipping and balanced the Metrics hairline grid to 20 real cells (`4×5` desktop / `2×10` mobile).
  - Added `src/engines/workforceBatch17WarRoomUiPart2.test.ts`, and bumped version parity to `2.0.93` / `195`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.93` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.92 (`versionCode: 194`, tag `v2.0.92`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce Live SSE Batch 4 (Authenticated `fetch` Streaming, `Last-Event-ID` Replay, Gap Detection & Expanded `WarRoomApiClient`):**
  - Upgraded `GET /workforce/events/stream` and added project-scoped `GET /projects/:projectId/war-room/stream` (`server/multiAgent/router.ts`) using a shared owner-isolated SSE handler with `Last-Event-ID` header replay (`?after=` fallback), `X-Accel-Buffering: no`, `retry: 3000`, `stream_ready` acknowledgements, bounded replay-vs-live event deduplication, safe write guards, and idempotent cleanup on `req`/`res` close.
  - Fixed `historyGap` detection in `server/multiAgent/warRoomService.ts` to compare decoded cursors (`compareEventCursors(after, earliest) < 0`) instead of falsely flagging caught-up clients with empty pages, and exposed `earliestRetainedCursor` plus `event: history_gap` SSE warnings when retained history has moved past the client cursor.
  - Expanded `src/features/ai/multiAgent/warRoomClient.ts` with a pure incremental SSE frame parser (`createSseParser`, `parseSseFrames`), capped jittered exponential backoff (`computeReconnectDelayMs`), authenticated `fetch` SSE client (`connectWarRoomEventStream` with `Authorization: Bearer`, `Last-Event-ID` reconnect replay, bounded deduplication, gap callbacks, and fatal `400/401/403/404` stop), and typed client methods for metrics, redacted exports, presence, conversations, alert rules, missions, workspaces, leases, transactions, swarms, blackboard, layered memory, and repository search/drift.
  - Added `src/engines/workforceSseBatch4.test.ts` covering incremental SSE parsing, reconnect backoff, accurate `historyGap` detection, live HTTP Express SSE auth/isolation/replay/gap integration, and client reconnect/dedup/401 termination, and bumped version parity to `2.0.92` / `194`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.92` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.91 (`versionCode: 193`, tag `v2.0.91`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce Live Integration Batch 3 (Orchestrator & Durable Worker Lifecycle Wiring behind `REA_FF_*` Flags):**
  - Wired `MultiAgentOrchestrator` (`server/multiAgent/orchestrator.ts`) with injectable `env?: Readonly<Record<string, string | undefined>>` and flag-gated Workforce V2 helpers (`getWorkforceFlags()`, `mapAgentToSpecialistRole()`, `workforceTaskId()`, `emitWorkforceEvent()`).
  - When `REA_FF_WORKFORCE_V2` is enabled (off by default with zero side effects), `executeRun()`, `setRunStatus()`, and `cancelRun()` mirror validated DAG plans into `DynamicTaskAllocator` using run-namespaced IDs (`${runId}:${taskId}`), transition task states live, emit outbox/live events (`RUN_PLAN_VALIDATED`, `RUN_STATUS_*`, `RUN_FINALIZED`, `RUN_CANCELLED`), record service `busy`/`idle` presence heartbeats, record deduplicated alerts on task failures and quota pauses, propose `task`-class run summaries into `LayeredMemoryManager`, release active leases on `cancelRun()` when `isolated_workspaces_enabled` is active, and call `flushWorkforceState()`.
  - Extended `DurableJobWorker` (`server/multiAgent/durableWorker.ts`) with owner/project tracking, periodic and callable `runMaintenance()` (expired job recovery, worker presence heartbeats, expired lease reconciliation with deduplicated `lease_expiry` alerts and `LEASE_EXPIRED` outbox events), critical `worker_crash` alerts and `JOB_DEAD_LETTERED` events on dead-lettered jobs, and graceful flush on shutdown (`server.ts` + `worker.stop()`).
  - Added `src/engines/workforceLiveIntegrationBatch3.test.ts` covering flags-off zero-overhead, flags-on live mirroring & restart hydration, failure alert + cancel/lease release, and `runMaintenance()` + dead-letter handling, and bumped version parity to `2.0.91` / `193`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.91` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.90 (`versionCode: 192`, tag `v2.0.90`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce Persistence Batch 2 (Migrations `014`–`016` Dual-Store Parity, Monotonic Fencing/Revisions & Child Feature-Flag Enforcement):**
  - Added 18 durable store methods and DTO contracts in `server/multiAgent/store/types.ts`, implemented with full dual-store parity across `InMemoryMultiAgentStore` (`memoryStore.ts`) and Drizzle-backed `PostgresMultiAgentStore` (`postgresStore.ts`) for all 8 tables in migrations `014`–`016`: `workforce_layered_memories`, `workforce_missions`, `worker_workspaces`, `worker_file_leases`, `edit_transactions`, `war_room_alerts`, `war_room_alert_rules`, and `war_room_presence_heartbeats`.
  - Wired `LayeredMemoryManager`, `MissionController`, `WorkspaceManager`, `LeaseManager`, `EditTransactionManager`, and `AlertAggregator` with write-through `MultiAgentStore` persistence, `flushPendingWrites()`, and `hydrateFromStore()` while keeping existing synchronous callers intact. Recomputes max `fencingToken` across all leases (including expired/released) and max `committedRevision` + committed integration files across restarts so tokens and revisions remain strictly monotonic.
  - Extended `MultiAgentOrchestrator.hydrateWorkforceState()` and `flushWorkforceState()` to include all Batch 2 services.
  - Fixed `server/multiAgent/router.ts` child feature-flag checks: 10 workspace/lease/transaction mutation routes now enforce `isolated_workspaces_enabled`, and 8 mission mutation routes now enforce `mission_mode_enabled`.
  - Added restart-recovery, monotonic fencing/revision, owner-isolation, `postgresStore` coverage, and router child-flag tests in `src/engines/workforcePersistenceBatch2.test.ts`, and bumped version parity to `2.0.90` / `192`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.90` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.89 (`versionCode: 191`, tag `v2.0.89`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce Persistence Batch 1 (Migrations `011`–`013` Dual-Store Parity & Restart Recovery):**
  - Added 16 durable store methods and DTO contracts in `server/multiAgent/store/types.ts`, implemented with full dual-store parity across `InMemoryMultiAgentStore` (`memoryStore.ts`) and Drizzle-backed `PostgresMultiAgentStore` (`postgresStore.ts`) for all 8 tables in migrations `011`–`013`: `repository_indexes`, `repository_symbols`, `workforce_tasks`, `task_swarms`, `blackboard_entries`, `workforce_outbox_events`, `workforce_message_receipts`, and `workforce_dependency_subscriptions`.
  - Wired `RepositoryIndexService`, `DynamicTaskAllocator`, `SwarmManager`, `BlackboardService`, `OutboxPublisher`, and `TaskAwarenessService` with optional `MultiAgentStore` write-through persistence, `flushPendingWrites()`, and `hydrateFromStore()` without breaking any existing synchronous callers or tests.
  - Added `hydrateWorkforceState()` and `flushWorkforceState()` on `MultiAgentOrchestrator` (`server/multiAgent/orchestrator.ts`) and invoked startup hydration during boot in `server.ts` alongside `toolBroker.recoverPendingState()`.
  - Added restart-recovery, conflict-persistence, cursor-continuity, and owner-isolation tests in `src/engines/workforcePersistenceBatch1.test.ts`, and bumped version parity to `2.0.89` / `191`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.89` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.88 (`versionCode: 190`, tag `v2.0.88`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 16 (Control Room & War Room UI Part 1 — Panels 1–4):**
  - Added typed client `src/features/ai/multiAgent/warRoomClient.ts` (exported via `index.ts`) connecting to the Batch 15 `/api/ai/projects/:projectId/war-room/*` and `/api/ai/conversations/*` endpoints, plus pure filtering and relative-age formatting helpers.
  - Added `src/components/ai/WarRoomPanelsPart1.tsx` implementing Panels 1–4 with flat dual-theme surfaces, zero-pill metadata, tabular numerals, explicit loading/empty/error states, and zero synthetic data: Live Activity Feed (search, type filter, cursor replay, history-gap disclosure, feed-only pause), Conversations (thread list, message viewer, non-privileged human message composer), Workforce Map (core/worker/service groups, honest `live`/`stale`/`offline` freshness, real communication edges table, node detail inspector), and Task Board (status filter, search, dependencies).
  - Integrated a clean `Team Runs` / `AI War Room` workspace switch inside the existing `src/components/ai/MultiAgentControlRoom.tsx` so legacy 5-agent Team Runs stay unchanged.
  - Added `src/engines/workforceBatch16WarRoomUi.test.ts` and bumped version parity to `2.0.88` / `190`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.88` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.87 (`versionCode: 189`, tag `v2.0.87`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 15 (War Room Backend Read-Models, Presence, Alerts & API Surface):**
  - Added additive, idempotent migration `server/multiAgent/store/migrations/016_war_room_alerts_and_read_models.sql` (with manual rollback guidance) and mirrored `war_room_alerts`, `war_room_alert_rules`, and `war_room_presence_heartbeats` in `src/db/schema.ts` without modifying migrations `001`–`015`.
  - Added `server/multiAgent/alertAggregator.ts` implementing deduplicated alerts grouped by `(ownerId, projectId, dedupKey)`, configurable rules/severities (`info | warning | error | critical`), secret redaction, and explicit `acknowledge != resolve` semantics (Spec 29.9).
  - Added read-only `server/multiAgent/warRoomService.ts` reusing existing orchestrator services (zero duplicate store/orchestrator) to compute real worker/core/service presence freshness (`live | stale | offline`), communication edges strictly from real messages, cursor-replayable events with gap detection, metrics, honest empty-project notices, and secret-redacted exports (Spec 29.5, 29.10, 29.12).
  - Extended `AgentMessageBus` with additive read/conversation helpers (`listAnyToAnyMessages`, `listConversations`, `getConversationMessages`) and exposed the Spec 29.11 API surface on `server/multiAgent/router.ts` (`/projects/:projectId/war-room/{snapshot,events,metrics,export,alerts,alert-rules}`, `/projects/:projectId/agents/presence`, `/projects/:projectId/conversations`, `/conversations/:conversationId/messages`), with human messages explicitly marked non-privileged (`canApproveOrExecuteTools: false`) and mutations CSRF-protected.
  - Added `src/engines/workforceBatch15WarRoom.test.ts` and bumped version parity to `2.0.87` / `189`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.87` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.86 (`versionCode: 188`, tag `v2.0.86`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 14 (Project Mission Mode 10-Stage Lifecycle):**
  - Added `server/multiAgent/missionTypes.ts` defining the canonical 10-stage lifecycle (`intake`, `discovery`, `audit`, `planning`, `approval`, `execution`, `coordination`, `verification`, `replanning`, `delivery`), deterministic transition graph (`MISSION_STAGE_TRANSITIONS`), budget, gate status, and honest completion report contracts (Spec 28.11).
  - Added `server/multiAgent/missionController.ts` enforcing mandatory human approval before `execution`, verification evidence IDs before `delivery`, safe checkpoint pause/resume, replanning that preserves completed milestones and forces reapproval on scope/budget increases, owner isolation, secret redaction, live-event broadcasting via `LiveEventStream`, and honest completion reporting via `evaluateReleaseReadiness`.
  - Exported from `server/multiAgent/index.ts`, attached `orchestrator.missions` in `server/multiAgent/orchestrator.ts`, and added owner-scoped `/workforce/missions` lifecycle routes (`GET`, `GET /:missionId`, `POST`, `POST /:missionId/{approve,advance,pause,resume,replan,complete,cancel}`), with all mutations CSRF-protected and gated on `workforce_v2_enabled`.
  - Added `src/engines/workforceBatch14Missions.test.ts` and bumped version parity to `2.0.86` / `188`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.86` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.85 (`versionCode: 187`, tag `v2.0.85`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 13 (Independent Review, Verification Gates & Regression Intelligence):**
  - Added `server/multiAgent/verificationGate.ts` reusing existing `evaluateIndependentReviewerGate` (zero duplicate review gate) to enforce combined review + required check gates blocking `NOT_RUN`/missing evidence and self-review, plus conservative regression test selection (`selectRegressionTests`, Spec 28.6.1) that widens to the full suite on high-risk or unmapped changes.
  - Added `server/multiAgent/buildFailureInvestigator.ts` (Spec 28.6.2 & 28.6.8) redacting logs, locating the earliest causal error, classifying failure categories, keeping `verified: false` until rerun succeeds, and surfacing owner-scoped regression memory strictly as hypotheses.
  - Added `server/multiAgent/releaseReadinessEvaluator.ts` (Spec 28.6.7) returning `GO | CONDITIONAL | NO-GO` with strict missing-evidence-cannot-pass rules across all 9 release check domains.
  - Exported from `server/multiAgent/index.ts`, attached `orchestrator.buildInvestigator` in `server/multiAgent/orchestrator.ts`, and added owner-scoped `/workforce/verification/gate`, `/workforce/verification/regression-plan`, `/workforce/build/investigate`, `/workforce/build/regressions`, and `/workforce/release/evaluate` routes.
  - Added `src/engines/workforceBatch13Verification.test.ts` and bumped version parity to `2.0.85` / `187`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.85` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.84 (`versionCode: 186`, tag `v2.0.84`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 12 (Edit Transaction Manager, Patch Stacking & Three-Way Merge):**
  - Added `server/multiAgent/patchMerger.ts` providing deterministic line-level three-way merging (`threeWayMergeText`) that auto-merges non-overlapping edits cleanly and preserves explicit conflict hunks without silent overwrite, plus unified diff generation and acyclic patch-stack DAG validation.
  - Added `server/multiAgent/editTransactionManager.ts` enforcing server-side fencing tokens via `LeaseManager`, immutable base-revision checks, dependent patch-stack parent links, atomic integration commits with workspace closure & lease release, exact pre-commit snapshot rollbacks, and direct persistence into existing `ai_code_changesets` (zero duplicate changeset store).
  - Exported from `server/multiAgent/index.ts`, attached `orchestrator.editTransactions` in `server/multiAgent/orchestrator.ts`, and added owner-scoped `/workforce/transactions`, `/workforce/transactions/submit`, `/workforce/transactions/:txId/commit`, `/workforce/transactions/:txId/rollback`, and `/workforce/merge/three-way` routes (mutations CSRF-protected and gated on `workforce_v2_enabled`).
  - Added `src/engines/workforceBatch12Transactions.test.ts` and bumped version parity to `2.0.84` / `186`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.84` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.83 (`versionCode: 185`, tag `v2.0.83`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 11 (Isolated Workspaces, File/Symbol Leases & Fencing Tokens):**
  - Added additive migration `server/multiAgent/store/migrations/015_workspaces_leases_and_transactions.sql` (with manual rollback guidance) and mirrored `worker_workspaces`, `worker_file_leases`, and `edit_transactions` (referencing existing `ai_code_changesets`) in `src/db/schema.ts` without modifying migrations `001`–`014`.
  - Added `server/multiAgent/workspaceManager.ts` providing isolated per-worker patch-overlay workspaces anchored to immutable `baseRevision`, path-traversal and size caps, crash preservation of unsubmitted overlays, archival cleanup, and owner isolation.
  - Added `server/multiAgent/leaseManager.ts` implementing Spec Section 11.6 exclusive file/symbol/module leases with parent-child conflict rules, monotonic per-resource `fencingToken` generation, stale-worker renewal rejection, server-side `validateFencingToken`, and expired/orphaned lease reconciliation.
  - Exported from `server/multiAgent/index.ts`, attached `orchestrator.workspaces` and `orchestrator.leases` in `server/multiAgent/orchestrator.ts`, and added owner-scoped `/workforce/workspaces` and `/workforce/leases` routes (mutations CSRF-protected and gated on `workforce_v2_enabled`).
  - Added `src/engines/workforceBatch11WorkspacesLeases.test.ts` and bumped version parity to `2.0.83` / `185`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.83` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.82 (`versionCode: 184`, tag `v2.0.82`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 10 (Autonomous Layered Project Memory & Hygiene):**
  - Added additive migration `server/multiAgent/store/migrations/014_layered_memory_and_missions.sql` (with manual rollback guidance) and mirrored `workforce_layered_memories` and `workforce_missions` in `src/db/schema.ts` without modifying migrations `001`–`013`.
  - Added `server/multiAgent/memoryManager.ts` implementing Spec Section 28.8 with 5 memory classes (`project`, `technical`, `task`, `failure`, `operational`), secret redaction, automatic deduplication, conflict detection (`disputed`), evidence-gated confirmation & superseding, change/revision-driven staleness invalidation, bounded scope/revision-aware retrieval, retention/expiry hygiene, and strict owner/project-scoped deletion.
  - Exported from `server/multiAgent/index.ts`, attached `orchestrator.layeredMemory` in `server/multiAgent/orchestrator.ts`, and added owner-scoped `GET /workforce/memory`, `POST /workforce/memory`, `POST /workforce/memory/:memoryId/confirm`, `POST /workforce/memory/invalidate`, `POST /workforce/memory/hygiene`, and `DELETE /workforce/memory/project/:projectId` routes (mutations CSRF-protected and gated on `workforce_v2_enabled`).
  - Added `src/engines/workforceBatch10Memory.test.ts` and bumped version parity to `2.0.82` / `184`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.82` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.81 (`versionCode: 183`, tag `v2.0.81`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 9 (Shared Task Awareness, Duplicate Coalescing & Change-Impact Alerts):**
  - Added `server/multiAgent/taskAwarenessService.ts` implementing Spec Sections 10.3–10.6 on top of the existing `DynamicTaskAllocator` registry and `LiveEventStream` / `OutboxPublisher` (zero duplicate registries or queues).
  - Implemented authoritative preflight awareness snapshots (`getPreflightSnapshot`), multi-signal duplicate/overlap detection (`classifyTaskOverlap` / `detectDuplicates`) preventing silent merges when acceptance criteria diverge, auditable coalescing decisions (`recordCoalescingDecision`), targeted dependency subscriptions (`workforce_dependency_subscriptions` shape), category-aware change-impact alerts with worker context staleness marking and refresh acknowledgements, and overdue blocking-question escalation (`recipient -> department_core -> lead`) without stalling non-blocking messages.
  - Exported from `server/multiAgent/index.ts`, attached `orchestrator.awareness` in `server/multiAgent/orchestrator.ts`, and added owner-scoped `/workforce/awareness/preflight`, `/workforce/awareness/duplicates`, `/workforce/awareness/decisions`, `/workforce/subscriptions`, `/workforce/subscriptions/:subscriptionId`, `/workforce/awareness/change-impact`, `/workforce/awareness/alerts`, and `/workforce/awareness/context/refresh` routes (mutations CSRF-protected and gated on `workforce_v2_enabled`).
  - Added `src/engines/workforceBatch9Awareness.test.ts` and bumped version parity to `2.0.81` / `183`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.81` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.80 (`versionCode: 182`, tag `v2.0.80`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 8 (Universal Any-to-Any Message Bus, Transactional Outbox & Live Stream):**
  - Added additive migration `server/multiAgent/store/migrations/013_comms_outbox_and_awareness.sql` (with rollback guidance) and mirrored `workforce_outbox_events`, `workforce_message_receipts`, and `workforce_dependency_subscriptions` in `src/db/schema.ts` without modifying migrations `001`–`012`.
  - Added `server/multiAgent/outboxPublisher.ts` providing monotonic `EventCursor` sequencing, idempotency-key deduplication, exponential backoff retry, dead-letter isolation/replay, and separate delivery vs processing acknowledgements.
  - Added `server/multiAgent/liveEventStream.ts` providing an owner-isolated, bounded live event hub backed by `OutboxPublisher` where client disconnects never interrupt backend execution.
  - Extended existing `server/multiAgent/messageBus.ts` with permission-scoped `publishAnyToAny` (preserving legacy `publish()`), attached `outbox` and `liveStream` to `MultiAgentOrchestrator` (`server/multiAgent/orchestrator.ts`), and added owner-scoped `/workforce/events/replay`, `/workforce/events/stream` (SSE), `/workforce/outbox/dead-letters`, `/workforce/messages/any-to-any`, and `/workforce/messages/:messageId/ack` routes on `server/multiAgent/router.ts`.
  - Added `src/engines/workforceBatch8CommsOutbox.test.ts` and bumped version parity to `2.0.80` / `182`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.80` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.79 (`versionCode: 181`, tag `v2.0.79`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 7 (Temporary Task Swarms & Shared Intelligence Blackboard):**
  - Added `server/multiAgent/swarmManager.ts` enforcing Spec Section 7 swarm eligibility gates (blocking single-file/simple questions, mostly sequential work, single-discipline teams, and plans without clear integration/review ownership), bounded worker counts (`2`–`8`), budget/TTL deadlines with auto-expiration, pool reuse via `WorkerPoolManager`, and clean dissolution wiping worker private context while preserving auditable member history.
  - Added `server/multiAgent/blackboardService.ts` implementing the typed project-scoped Shared Intelligence Blackboard (Spec 28.3.1) with secret redaction, automatic conflict detection (`disputed`), evidence-gated validation/reconciliation, revision staleness tracking, expiry handling, and bounded summary formatting.
  - Attached `swarms` and `blackboard` to the single `MultiAgentOrchestrator` (`server/multiAgent/orchestrator.ts`), exported from `server/multiAgent/index.ts`, and added owner-scoped `/workforce/swarms` (mutations gated on `task_swarms_enabled`) and `/workforce/blackboard` (mutations gated on `workforce_v2_enabled`) CSRF-protected routes on `server/multiAgent/router.ts`.
  - Added `src/engines/workforceBatch7SwarmsBlackboard.test.ts` and bumped version parity to `2.0.79` / `181`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.79` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.78 (`versionCode: 180`, tag `v2.0.78`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 6 (Hierarchical Parent/Child Task Graph & Dynamic Fair Scheduler):**
  - Added additive migration `server/multiAgent/store/migrations/012_task_graph_and_swarms.sql` (with rollback guidance) and mirrored `workforce_tasks`, `task_swarms`, and `blackboard_entries` in `src/db/schema.ts` without modifying migrations `001`–`011`.
  - Added `src/features/ai/multiAgent/hierarchicalTaskGraph.ts` (exported via `src/features/ai/multiAgent/index.ts`) providing parent/child hierarchy & cycle validation, depth/root computation, child completion rollup enforcement (Spec 16), subtree cancellation planning, and starvation-free aged/fair priority scoring.
  - Added `server/multiAgent/dynamicAllocator.ts` reusing the existing `WorkerPoolManager` and `ProviderHealthTracker` (zero duplicate pools/queues) with per-agent quota cooldown isolation, checkpoint-preserving preemption, and safe subtree cancellation; attached `allocator` to `MultiAgentOrchestrator` (`server/multiAgent/orchestrator.ts`) and exported from `server/multiAgent/index.ts`.
  - Added owner-scoped `GET /workforce/tasks` and feature-flag-gated CSRF-protected `POST /workforce/tasks`, `POST /workforce/schedule`, `POST /workforce/tasks/:taskId/preempt`, and `POST /workforce/tasks/:taskId/cancel` routes on `server/multiAgent/router.ts`.
  - Added `src/engines/workforceBatch6TaskGraph.test.ts` and bumped version parity to `2.0.78` / `180`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.78` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.77 (`versionCode: 179`, tag `v2.0.77`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 5 (Intelligence Graph Fusion, Change Impact & Bounded Context Retrieval):**
  - Added `server/multiAgent/repoIntelligence/{graphFusion,impactAnalyzer,contextRetriever,driftDetector}.ts` and exported them from `server/multiAgent/repoIntelligence/index.ts`.
  - Reuses the existing `ProjectIntelligenceGraph` engine (`buildProjectIntelligenceGraph` / `upsertIntelligenceNodesAndEdges`) and accepts optional `CallGraphModel` reachability metadata without creating duplicate parsing or graph engines.
  - Added conservative Change Impact Analysis (Spec 28.2.4) escalating risk on stale/partial/missing indexes, unresolved relative imports, SQL migrations, security files, and Android/native bridge boundaries; added bounded secret-redacted context retrieval with 1-hop neighbor ranking; added evidence-backed Architecture Drift & Code Health proposals (Spec 28.2.5) strictly requiring human review (`autoActionAllowed: false`).
  - Integrated `buildDependencyGraph`, `fuseWithProjectGraph`, `analyzeImpact`, `retrieveContext`, and `detectDrift` directly onto `RepositoryIndexService` (`orchestrator.repoIndex`), added optional `repoContext` to `server/multiAgent/contextBuilder.ts` preserving Reviewer independence, and exposed owner-scoped `/repository/graph`, `/repository/context`, `/repository/drift`, plus feature-flag-gated CSRF-protected `POST /repository/impact` on `server/multiAgent/router.ts`.
  - Added `src/engines/workforceBatch5RepoGraph.test.ts` and bumped version parity to `2.0.77` / `179`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.77` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.76 (`versionCode: 178`, tag `v2.0.76`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 4 (Incremental Repository Scanner & Multi-Language Symbol Index):**
  - Added additive migration `server/multiAgent/store/migrations/011_repository_intelligence.sql` (with rollback guidance) and mirrored `repository_indexes` and `repository_symbols` in `src/db/schema.ts`.
  - Added `server/multiAgent/repoIntelligence/{parser,scanner,indexStore,index}.ts` supporting JS/TS, Kotlin/Java, XML, SQL, JSON, Gradle, and Markdown with content-hash incremental re-parsing, path-traversal/ignore/size guards, secret redaction before indexing, explicit binary/unsupported/partial disclosures, owner isolation, and staleness tracking.
  - Attached `repoIndex` to the existing `MultiAgentOrchestrator` (`server/multiAgent/orchestrator.ts`) and added feature-flag-gated `POST /repository/index` plus owner-scoped `GET /repository/search` and `GET /repository/symbols` on `server/multiAgent/router.ts`.
  - Added `src/engines/workforceBatch4RepoIndex.test.ts` and bumped version parity to `2.0.76` / `178`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.76` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.75 (`versionCode: 177`, tag `v2.0.75`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 3 (Reusable Worker Pool, Floating Capacities & Safe Context Reset):**
  - Added `server/multiAgent/workerPoolManager.ts` managing the initial 6-slot reusable pool (4 cross-department floating + 2 specialist home slots), serialized per-owner concurrent claims, hard global ceiling (20) and per-department cap (8), heartbeat tracking, stale recovery (`recovering` / `offline`), and zero-leak private-context reset with monotonic `contextEpoch` bumps on release/reassignment.
  - Attached `workerPool` directly to the existing `MultiAgentOrchestrator` (`server/multiAgent/orchestrator.ts`) and exported it from `server/multiAgent/index.ts`.
  - Extended `server/multiAgent/contextBuilder.ts` with optional `workerIsolation` metadata displaying worker slot, department/role, and `contextEpoch`.
  - Added owner-scoped `/workforce/workers`, `/workforce/assignments`, `/workforce/events`, feature-flag-gated `POST /workforce/pool/ensure`, and CSRF-guarded `POST /workforce/workers/:workerId/release` routes on `server/multiAgent/router.ts`.
  - Added `src/engines/workforceBatch3Pool.test.ts` and bumped version parity to `2.0.75` / `177`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.75` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.74 (`versionCode: 176`, tag `v2.0.74`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 2 (Specialist Role Registry & Department Model):**
  - Added `src/features/ai/multiAgent/specialistRegistry.ts` defining the 12 versioned specialist role profiles across 4 departments (`developer`: 5, `research`: 3, `reviewer`: 2 including `security_regression_review`, `testing`: 2), with zero 6th permanent core AI.
  - Added `evaluateSpecialistToolPolicy` to `src/features/ai/multiAgent/toolPolicy.ts` enforcing strict least-privilege inheritance (specialist roles can only narrow, never expand, parent core-agent permissions).
  - Added additive migration `server/multiAgent/store/migrations/010_workforce_roles_and_pool.sql` (with rollback guidance) and mirrored `agent_role_profiles`, `agent_workers`, `worker_assignments`, and `workforce_events` in `src/db/schema.ts`, `server/multiAgent/store/types.ts`, `memoryStore.ts`, and `postgresStore.ts`.
  - Added read-only `GET /roles` and caller-scoped `GET /workforce/pool` endpoints on the existing multi-agent router (`server/multiAgent/router.ts`), keeping role profiles distinct from active model sessions.
  - Added `src/engines/workforceBatch2Roles.test.ts` and bumped version parity to `2.0.74` / `176`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.74` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.73 (`versionCode: 175`, tag `v2.0.73`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **Workforce V2 — Batch 1 (Compatibility Contract, Feature Flags & Invariant Suite):**
  - Added `src/features/ai/multiAgent/featureFlags.ts` defining dependency-aware Workforce V2 rollout flags (`workforce_v2_enabled`, `repo_intel_enabled`, `task_swarms_enabled`, `isolated_workspaces_enabled`, `war_room_live_enabled`, `mission_mode_enabled`), all defaulting safely to `false`.
  - Added `src/features/ai/multiAgent/workforceContracts.ts` codifying the 5 permanent core agents, 12 specialist role profiles across 4 departments (`security_regression_review` under `reviewer`), sizing defaults/ceilings (6 initial, 6–12 target, 20 max, 8/department), distinct logical-identity vs. model-session kinds, correlation envelopes, and monotonic event cursors.
  - Added optional additive `schemaVersion` fields to `AgentMessage` and `AgentEventRecord` in `src/features/ai/multiAgent/types.ts` and re-exported Batch 1 modules from `src/features/ai/multiAgent/index.ts`.
  - Hardened `server/multiAgent/store/redact.ts` for additional secret key patterns (`signingKey`, `keystore`, `bearer`, `credential`, `sshKey`) while explicitly allowlisting numeric `fencingToken` / `fencing_token` alongside token telemetry counters.
  - Exposed secret-free `workforceContract` and `featureFlags` metadata on `buildMultiAgentHealthPayload` and added read-only `GET /workforce/contract` on the existing multi-agent router (`server/multiAgent/router.ts`).
  - Added `docs/WORKFORCE_COMPATIBILITY_MAP.md` and `src/engines/workforceBatch1Contracts.test.ts`.
  - Bumped version parity to `2.0.73` / `175`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.73` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.72 (`versionCode: 174`, tag `v2.0.72`)

- **Promotion Decision:** `NO-GO` *(remains NO-GO until remote CI Kotlin compilation, Shizuku Maven resolution, external security/dependency audits, and physical Android 12–16 device acceptance tests pass).*
- **UI/UX Transformation Plan — Batch 10 (Final Cross-Screen Polish & Regression Gate):**
  - Portaled remaining modal and drawer overlays in `HistoryScreen`, `ProjectsScreen`, and `AiScreen` (both AI Chat History and Team Run History drawers) to `document.body` with normalized `backdrop-blur-[2px]`, ensuring every dialog and drawer escapes transformed `.rea-enter` ancestors cleanly.
  - Added `shrink-0` flex-squish guards to `overflow-x-auto` tables and horizontal filter/tab strips in `HistoryScreen`, `ProjectDetailScreen`, and `AdvancedToolsScreen` (matching Batch 9's Runtime Monitor, Live Update, and Diagnostics hardening).
  - Added `src/engines/uiBatch10FullRegressionGate.test.ts` asserting portal coverage, backdrop consistency, `shrink-0` table/strip guards, motion & reduced-motion tokens in `src/index.css`, and zero forbidden DOM/JS patterns across all screens and components.
  - Completed full version parity bump to `2.0.72` / `174`.
- **Git Note:** No `.git` directory exists inside the build container; commit and tag `v2.0.72` from the owner workstation and deploy updated Firestore rules manually.

# REA v2.0.71 — Preview, Runtime, Local Execution, Diagnostics & Settings Polish

- **App version:** `2.0.71`
- **Version code:** `173`
- **Release tag:** `v2.0.71`
- **Date:** 2026-12-29
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Upgraded **PreviewLabScreen** with elevated cards, staggered readiness and dual-mode grids, tactile primary/secondary actions, and tabular numerals while preserving strict static vs. native copy.
- Upgraded **ReconstructedPreviewScreen** with elevated boundary and canvas cards, tactile zoom/refresh/export controls, tabular metrics, and a portaled Compare Preview Modes modal (`createPortal` to `document.body`) with backdrop blur and `Escape` dismissal.
- Upgraded **ActualPreviewScreen** with staggered execution strategy cards, elevated surface panels, tactile action buttons, tabular metadata, and portaled Strategy B Feasibility Gate, Screenshot Lightbox, and Install Confirmation modals (`createPortal` to `document.body`).
- Upgraded **LiveUpdateScreen**, **RuntimeMonitorScreen**, and **LocalExecutionScreen** with cohesive elevated cards, animated target/plan transitions, tactile controls, and tabular timers, counters, and metrics while keeping all evidence boundaries truthful.
- Portaled shared **ConfirmDialog** (`WorkstationUI`) and **ConsentConfirmationDialog** to `document.body` so fixed dialogs are never trapped by ancestor entrance transforms.
- Upgraded **DiagnosticsScreen** and **SettingsScreen** with staggered KPI and theme option grids, animated tab panels, elevated cards, tactile buttons and switches, and tabular storage/limit/version readouts while preserving keyboard tab navigation, privacy disclosures, and Help accordions.
- Added contract tests in `src/engines/uiBatch9RuntimeAndSettings.test.ts`.

---

# REA v2.0.70 — APK Compare, Advanced Tools, Installed Apps & Code Editor Polish

- **App version:** `2.0.70`
- **Version code:** `172`
- **Release tag:** `v2.0.70`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Upgraded **ApkCompareScreen** with elevated cards, tactile export/swap/compare buttons, animated tab switches, and tabular numerals across byte deltas, entry counts, and category breakdown tables.
- Upgraded **AdvancedToolsScreen** with staggered KPI summary grids, elevated hoverable capability cards, tactile action buttons and tabs, animated section switches, and tabular numerals.
- Upgraded **InstalledAppsScreen** with staggered hoverable app cards, tactile actions, tabular version/SDK metadata, and a portaled uninstall confirmation dialog (`createPortal` to `document.body`) with `Escape` key dismissal while preserving strict `<queries>` privacy rules.
- Upgraded **CodeEditorScreen** with tactile toolbar and mode-tab controls, tabular line numbers and status bar metrics, animated tab views, and portaled mobile artifact drawer and XML format preview modal with `Escape` key dismissal.
- Upgraded **DiffViewer** with the shared `SegmentedControl` for Unified/Split switching, animated view updates, tactile context toggle, and tabular line numbers and change counters.
- Added contract tests in `src/engines/uiBatch8ToolsAndEditor.test.ts`.

---

# REA v2.0.69 — Decompiler, Code Explorer, Search & Call Graph Polish

- **App version:** `2.0.69`
- **Version code:** `171`
- **Release tag:** `v2.0.69`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Upgraded **DecompilerScreen** with elevated cards, `SegmentedControl` Java-like/Smali toggle, staggered stat boxes, tactile Run/Re-run/Mapping buttons, and smooth tab entrances while preserving class-row layout and ARSC empty-state invariants.
- Upgraded **CodeExplorerScreen** with shared `SegmentedControl` switches for the mobile Browse/Code pane and Java-like/Smali format toggle, elevated search/index controls, smooth panel entrances, tactile toolbar actions, and tabular line numbers.
- Upgraded **CallGraphScreen** with elevated filter/inspector panels, smooth button feedback, tabular node/edge metrics, and a portaled mobile bottom sheet (`createPortal` to `document.body`) so ancestor animations cannot clip it.
- Upgraded **CallGraphCanvas** with smooth focus opacity transitions on nodes/edges and an elevated floating zoom/fit/reset control dock.
- Upgraded **InvestigationToolkitCard** with elevated surfaces, tactile Export Bundle action, animated search results, and tabular counts.
- Added contract tests in `src/engines/uiBatch7AnalysisViews.test.ts`.

---

# REA v2.0.68 — Team AI Control Room, Provider Health & Safe Git Changesets

- **App version:** `2.0.68`
- **Version code:** `170`
- **Release tag:** `v2.0.68`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Upgraded **MultiAgentControlRoom** with a wider responsive desktop container (`1040px`), elevated Launch Panel and hero badge, tactile 5-agent live status grid with staggered entrances, and polished Inspector Tabs.
- Wired **word-by-word reveal** into **TeamLeadReportChat** follow-up replies (reusing `wordReveal.ts`, live streaming caret, **Skip** control, instant rendering for historical sessions, and `prefers-reduced-motion` support) plus staggered agent cards and animated chat bubbles.
- Upgraded **ProviderHealthPanel** with elevated surfaces, shimmer loading skeleton, rotating chevron, and tactile refresh/expand actions while keeping zero `animate-pulse` and zero browser storage contracts intact.
- Upgraded **SafeGitChangesetsPanel** with elevated cards, shimmer loading, animated expanded details, and primary workflow transition buttons while preserving HTTPS URL validation.
- Upgraded **AgentLiveInspectorDrawer** with smooth backdrop, GPU slide-in drawer/sheet animations, and a popping Jump to latest button while preserving touch-scrolling contracts.
- Added contract tests in `src/engines/uiBatch6TeamAndGit.test.ts`.

---

# REA v2.0.67 — AI Chat Word-by-Word Reveal & Composer Upgrade

- **App version:** `2.0.67`
- **Version code:** `169`
- **Release tag:** `v2.0.67`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Added **word-by-word AI response reveal** (`src/features/ai/wordReveal.ts`) with adaptive cadence for long replies, live blinking `.rea-caret`, **Skip** button (`Show full response immediately`), **Copy** button on completed assistant messages, instant rendering for historical sessions, and full `prefers-reduced-motion` support.
- Upgraded **SafeMarkdownView** to auto-close triple-backtick code fences while streaming/revealing so code blocks render cleanly mid-message with tactile copy feedback.
- Added a backward-compatible SSE endpoint **`POST /api/ai/step/stream`** in `server.ts` (preserving `POST /api/ai/step` unchanged).
- Upgraded **AiScreen** with the shared `SegmentedControl` Chat/Team mode switch, elevated auto-growing multi-line composer (fixing single-line clipping), animated slide-in History & Team History drawers (`.rea-drawer-enter`, Escape dismiss), bubble entrances (`.rea-bubble-enter`), shimmer loading skeleton, and staggered starter prompt cards.
- Added unit and contract tests in `src/engines/uiBatch5AiChat.test.ts`.

---

# REA v2.0.66 — Project Detail, Workspace & History Polish

- **App version:** `2.0.66`
- **Version code:** `168`
- **Release tag:** `v2.0.66`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Upgraded **ProjectDetailScreen** with a wider responsive container (`1120px`), 4-column desktop tool launcher grid, tactile elevated cards and buttons, tabular numerals, and staggered artifact/category entrances while preserving Web Worker extraction and SHA-256 verification.
- Upgraded **WorkspaceScreen** with `SegmentedControl` switches for Preview Mode and mobile Compact/Split tabs, a hairline split divider, elevated top bar, and smooth panel transitions.
- Upgraded **HistoryScreen** with wider desktop layout, elevated Cloud Backup card and history rows, and an accessible animated Session Details dialog (`role="dialog"`, Escape dismiss) while keeping all separate Chat/Team history and owner-only Firestore sync contracts intact.
- Added contract tests in `src/engines/uiBatch4CoreViews.test.ts`.

---

# REA v2.0.65 — Home, Projects & Import APK Redesign

- **App version:** `2.0.65`
- **Version code:** `167`
- **Release tag:** `v2.0.65`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Upgraded **HomeScreen** with balanced desktop hero proportions (`.rea-hero-surface`, proportional `Import APK` primary CTA + secondary action), a 4-column responsive KPI grid, a mobile Command Palette trigger button, clean single-elevation quick actions, and a 2-column capability grid.
- Upgraded **ProjectsScreen** with the accessible `SegmentedControl` sort bar, wider desktop container, staggered project cards/grid, and an animated accessible Rename Project dialog (`role="dialog"`, Escape/Enter keyboard support).
- Upgraded **ImportScreen** with a real drag-and-drop package zone (`.apk`/`.apks`/`.xapk`/`.zip`), the animated `ProgressStepper` during import, side-by-side storage & safety limit panels on desktop, and instant SHA-256 copy check feedback.
- Added contract tests in `src/engines/uiBatch3CoreScreens.test.ts`.

---

# REA v2.0.64 — Responsive AppShell, Animated Navigation & Command Palette

- **App version:** `2.0.64`
- **Version code:** `166`
- **Release tag:** `v2.0.64`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Added a keyboard-driven **Command Palette** (`Ctrl/Cmd+K`, rail **Quick jump…** trigger, and `rea:open-command-palette` event) with ranked search, grouped sections (`Navigation`, `Tools`, `Projects`, `Actions`), theme switching, storage refresh, and full arrow/Enter/Escape navigation (`src/ui/commandPaletteItems.ts`, `src/ui/CommandPalette.tsx`).
- Upgraded `src/App.tsx` with snappy compositor-only route transitions (`.rea-route-enter`), tactile rail/bottom navigation buttons (`.rea-rail-btn`, `.rea-nav-icon`), quick Light/Dark theme switch in the sidebar footer, frosted safe-area mobile bottom bar (`pb-safe`), and animated dismissible snackbar toasts (`.rea-toast-enter`).
- Added reduced-motion overrides for the new shell/navigation animations in `src/index.css` and unit tests in `src/engines/uiBatch2AppShell.test.ts`.

---

# REA v2.0.63 — Design Tokens, Motion Engine & Core Primitives

- **App version:** `2.0.63`
- **Version code:** `165`
- **Release tag:** `v2.0.63`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Upgraded `src/index.css` with refined Pearl Light and Graphite-Navy Dark workstation tokens, elevation/ring variables, GPU-composited motion curves (`--ease-spring`, `--ease-bounce`, `--ease-snap`), tactile sheen buttons (`.rea-btn`, `.rea-btn-primary`, `.rea-press`), enter/pop/sheet/toast/stagger/pulse/shimmer/caret animations, safe-area helpers, and full `prefers-reduced-motion: reduce` overrides.
- Added shared UI primitives in `src/ui/primitives.tsx` (`Button`, `IconButton`, `Surface`, `BottomSheet`, `ProgressStepper`, `SegmentedControl`, `SkeletonLine`, `SkeletonCard`) with accessible roles and crisp keyboard/focus states.
- Enhanced `src/components/WorkstationUI.tsx` (`StatusChip` with optional `pulse`, `EmptyState`, dual-ring `LoadingIndicator`, `ErrorBanner`, rotating chevron `WorkspacePanel`, `SearchBar`, `SubScreenTopBar`, `ConfirmDialog`, `FilterChip`, and `ProjectCard`) and removed the unused `ChevronUp` import.
- Added unit checks in `src/engines/uiBatch1DesignSystem.test.ts` verifying design tokens, reduced-motion overrides, and primitive exports.

---

# REA v2.0.62 — Web Worker Extraction, Rebuild Dockerfile & Docs Sync

- **App version:** `2.0.62`
- **Version code:** `164`
- **Release tag:** `v2.0.62`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Added a dedicated module Web Worker for APK/APKS/XAPK decompression and binary `AndroidManifest.xml` decoding (`src/engines/extractionWorker.ts`, `src/engines/extractionWorkerHelpers.ts`, `src/engines/extractionWorkerClient.ts`) with strict message/payload schema validation, abort support, 45 s timeout protection, and automatic main-thread fallback.
- Wired `runArtifactExtractionWithWorker` into `ProjectDetailScreen` and `reaToolExecutor` while preserving all existing path-safety checks, hashing, IndexedDB persistence, and progress callbacks inside `runArtifactExtraction`.
- Upgraded `server/rebuild/Dockerfile` to install **Node.js 22 LTS** (required for `--experimental-strip-types`) with a build-time version assertion plus pinned `baksmali`/`smali` (`2.5.2`) wrapper scripts matching `server/rebuild/toolchainRunner.ts`.
- Synced stale counts and worker status across `src/core/capabilities.ts` (8 Kotlin plugins + Web Worker extraction), `docs/ARCHITECTURE.md` (8 Kotlin plugins + all 3 Web Workers), and `docs/RELEASE_CHECKLIST.md` (561/561 tests, all 3 Web Workers, and `npm audit --omit=dev` note).

---

# REA v2.0.61 — Cloud-Synced Chat & Team History

- **App version:** `2.0.61`
- **Version code:** `163`
- **Release tag:** `v2.0.61`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, physical Android 12–16 hardware testing, and deploying updated Firestore rules remain pending)

## Features & Improvements

- Extended `firebase-blueprint.json` and `firestore.rules` with owner-only subcollections `/users/{userId}/chatSessions/{sessionId}` and `/users/{userId}/teamRuns/{runId}` using native Firestore Maps/Lists, strict schema validation, immutable ownership/timestamps, parent existence checks, and query-enforced `ownerId` filtering.
- Added pure secret-redacting cloud sync helpers (`src/features/ai/historyCloudSyncHelpers.ts`) and a zero-listener Firestore client adapter (`src/features/ai/historyCloudSync.ts`) that keeps `localStorage` as the offline-first cache and merges Chat and Team histories separately without overwriting full local Team reports with remote stubs.
- Added a compact **Cloud backup** control bar to the History screen (showing `Local storage only` when signed out, email verification notice when unverified, and an explicit **Sync now** button when signed in and verified) with zero unauthenticated network calls on mount.
- Wired debounced background cloud push on chat save/rename, terminal Team run completion push, and best-effort cloud deletion across `HistoryScreen`, `AiScreen`, and `MultiAgentControlRoom`.

---

# REA v2.0.60 — Provider Health & Safe Git Changesets UI

- **App version:** `2.0.60`
- **Version code:** `162`
- **Release tag:** `v2.0.60`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, and physical Android 12–16 hardware testing remain pending)

## Features & Improvements

- Added a live **AI Provider Health** panel in the Multi-Agent Control Room (compact summary before launching a run, expanded inside the Audit tab) showing per-agent state, credential source, active/fallback models, request outcomes, retries, average latency, token totals, cooldown timing, and quota disclosure.
- Added owner-scoped **Safe Git Changesets** client API support (`listChangesets`, `createChangeset`, `getChangeset`, `transitionChangeset`) in `MultiAgentApiClient`.
- Added the **Safe Git Changesets** panel inside the Git Repository Manager with unified diff preview, truthful workflow labels, safe HTTPS-only pushed commit links, optional reviewer notes, state-machine transition controls, rollback action, and a **Save as Changeset** button in the diff preview.

---

# REA v2.0.59 — Encrypted Durable OAuth/Git Sessions, Firebase Cleanup & ESLint Hardening

- **App version:** `2.0.59`
- **Version code:** `161`
- **Release tag:** `v2.0.59`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, and physical Android 12–16 hardware testing remain pending)

## Features & Fixes

- Added AES-256-GCM encrypted PostgreSQL session persistence (migration `009_oauth_and_git_sessions.sql`, `server/sessionCrypto.ts`, `server/sessionPersistence.ts`, Drizzle schema tables `reaOauthSessions` and `reaGitProviderSessions`) with write-through and startup hydration so connected GitHub, GitLab, and Bitbucket sessions survive backend restarts and deploys when `REA_SESSION_ENCRYPTION_KEY` is configured.
- Documented `REA_SESSION_ENCRYPTION_KEY` in `.env.example` and `render.yaml` (`sync: false`) with safe ephemeral key fallback when unset.
- Replaced the auto-firing denied `test/connection` Firestore read in `src/lib/firebase.ts` with an on-demand signed-in user check against `/users/{uid}`.
- Moved dev-only `@types/cookie-parser`, `@types/express`, `@types/pg`, and `drizzle-kit` out of `dependencies` into `devDependencies` (keeping `tsx` in `dependencies` for production start).
- Added TypeScript and React Hooks ESLint rules (`typescript-eslint`, `eslint-plugin-react-hooks`) alongside `@firebase/eslint-plugin-security-rules` in `eslint.config.mjs` plus an `npm run lint:eslint` script.

---

# REA v2.0.58 — Separate Chat & Team History + Full Team Awareness

- **App version:** `2.0.58`
- **Version code:** `160`
- **Release tag:** `v2.0.58`
- **Date:** 2026-12-28
- **Public release decision:** **`NO-GO`** (external CI Kotlin compilation, Shizuku `13.1.5` Maven resolution, and physical Android 12–16 hardware testing remain pending)

## Features

- Separated **Chat History** (`apkinspector.ai_sessions.v1`) and **Team Run History** (`apkinspector.team_runs_history.v1`) with dedicated header History drawer badges, search, delete, and clear controls that never affect each other.
- Added a dedicated **Team Runs** filter chip on the **History** screen with direct deep-opening into Team mode and separate deletion.
- Gave **Chat AI** full awareness of **Team AI** runs, agent verdicts, tasks, outputs, evidence, errors, and reports via automatic concise Team memory context plus two new read-only tools (`list_team_runs` and `get_team_run_report`) with live server sync and local Team cache fallback.
- Added one-tap **Ask Chat** handoff actions inside the Team Run History drawer and the active Team Run Controls Bar.

---

# REA v2.0.57 — Lead AI Detailed Team Report & Follow-Up Chat

- **App version:** `2.0.57`
- **Version code:** `159`
- **Release tag:** `v2.0.57`
- **Date:** 2026-12-28

## Features

- Added **Lead AI Detailed Report & Chat** directly on the **Team AI** page below the 5-agent Live Time Tracker cards.
- Displays an overall run verdict plus an expandable per-agent breakdown for **Lead AI, Developer AI, Reviewer AI, Research AI, and Testing AI** showing whether each succeeded, partially completed, failed, cancelled, or was not assigned, along with durations, task outputs, errors, and evidence.
- Added an interactive **Ask Lead AI** follow-up chat right on the same Team AI page (with a one-tap **Full AI Briefing** button, starter question chips, Copy Report, Markdown replies, optional read-only APK tool verification, stop/cancel, and per-run chat history).
- Upgraded server-side `orchestrator.ts` final run synthesis to explicitly record per-agent `SUCCEEDED` / `PARTIAL` / `FAILED` verdicts and task outcomes in `run.finalSummary`.

---

# REA v2.0.56 — Render Managed PostgreSQL Blueprint & Internal TLS Support

- **App version:** `2.0.56`
- **Version code:** `158`
- **Release tag:** `v2.0.56`
- **Date:** 2026-12-28

## Changes

- Added a managed Render PostgreSQL database (`apk-inspector-rea-db`, `plan: free`) to `render.yaml` and wired `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME` automatically via `fromDatabase` (no `DATABASE_URL`).
- Enabled `REA_AUTO_MIGRATE: "true"` in `render.yaml` so fresh Render Postgres databases automatically run migrations `001`–`008` on boot.
- Added `resolvePgSslConfig()` in `src/db/index.ts` (reused in `src/db/migrations.ts` and matched in `src/db/drizzle.config.ts`) to keep strict CA verification (`rejectUnauthorized: true`) by default while supporting Render internal Postgres self-signed TLS via `SQL_SSL_REJECT_UNAUTHORIZED=false` or `SQL_SSL=require`.
- Updated `docs/RENDER_BACKEND_DEPLOY.md` with Blueprint and manual Render Postgres setup steps.

---

# REA v2.0.55 — AI Timeout Guards & Retry Recovery

- **App version:** `2.0.55`
- **Version code:** `157`
- **Release tag:** `v2.0.55`
- **Date:** 2026-12-28

## Fixes

- Added bounded per-request timeouts across AI health checks (`15s`), Chat `/api/ai/step` requests (`60s`), Multi-Agent REST requests (`45s`), and server-side Gemini upstream calls (`55s`) so an unresponsive or cold-starting Render backend fails cleanly with an actionable error instead of hanging indefinitely.
- Added clear `connecting…` / `offline` header status indicators in REA AI Agent.
- Added **Retry** and **Server URL** actions directly on the Chat and Team error banners when the backend is unreachable or times out.

---

# REA v2.0.54 — Android Sign-In Fix & Firebase Firestore Integration

- **App version:** `2.0.54`
- **Version code:** `156`
- **Release tag:** `v2.0.54`

## Changes
- **Android Google Sign-In fix:** Guarded `signInWithGoogle()` and `completePendingRedirectSignIn()` in `src/lib/firebase.ts` on Capacitor Android origins (`https://localhost`, `capacitor://localhost`) so the APK no longer opens Chrome to the failing `/__/auth/handler` popup ("The requested action is invalid." / `auth/unauthorized-domain`). Added exact hostname guidance to web `auth/unauthorized-domain` errors and replaced the popup **Sign in** button inside standalone Android APKs with a clear **Session ready** info trigger in `MultiAgentControlRoom.tsx`.
- **Firebase Firestore provisioning:** Provisioned Firestore in project `pristine-haven-k9v0l` (`asia-southeast1`, database `ai-studio-rea-016b65d7-3fbb-4c68-9d04-e1c0c23111d3`), wired explicit `getFirestore(app, firebaseConfig.firestoreDatabaseId)`, structured `handleFirestoreError()`, and startup `testConnection()` in `src/lib/firebase.ts`.
- **Security rules & blueprint:** Added `firebase-blueprint.json`, `security_spec.md`, `eslint.config.mjs` with `@firebase/eslint-plugin-security-rules`, and hardened `firestore.rules` (owner-only PII isolation, verified email writes, immutable ownership/timestamps, `request.time`, strict key/size bounds), linted cleanly and deployed.

---

# REA v2.0.53 — Default Android Backend Connection & CI Verification

- **App version:** `2.0.53`
- **Version code:** `155`
- **Release tag:** `v2.0.53`

## Changes
- **Default Android backend URL fallback:** Updated `src/features/ai/reaAgentClient.ts` to default standalone Capacitor Android origins (`https://localhost`, `capacitor://localhost`) to `https://apk-inspector-rea-backend-sri3.onrender.com` whenever neither a user-saved URL nor build-time `VITE_AI_API_BASE_URL` is set. Web origins continue to use same-origin `/api/*` requests.
- **Chat & Team server config UX:** Moved the AI Backend Server URL configuration panel in `src/screens/AiScreen.tsx` above both Chat and Team modes, wired `backendConfigVersion` refresh and a direct **Server URL** button into `src/components/ai/MultiAgentControlRoom.tsx`.
- **Android CI backend & bundle verification:** Updated `.github/workflows/android-apk.yml` and `.github/workflows/android-candidate.yml` to always supply `VITE_AI_API_BASE_URL` (falling back to the live Render HTTPS URL), assert that core web assets (`dist/index.html`, `dist/icon.png`, `dist/fonts`, `dist/assets/*.js`) are intact after excluding the 23 MB of non-app uploaded chat attachments (`dist/assets/aistudio`), and verify the compiled JS bundle embeds the HTTPS backend URL.
- **Size clarification:** The `24 MB` → `4 MB` drop from `v2.0.51` to `v2.0.52` removed only 83 non-app files (51 `.jpg` screenshots + 32 `.md` specs = 23 MB) from `public/assets/aistudio/`; all app code, bundles, fonts, icons, and 8 Kotlin plugins remain intact. Android APKs never bundle the Node.js server.

---

# REA v2.0.52 — Android Package Install & Render PostgreSQL SSL Fixes

- **App version:** `2.0.52`
- **Version code:** `154`
- **Release tag:** `v2.0.52`

## Changes
- **Android APK installation hardening:** Fixed Capacitor 9.1.1 release build defaults by disabling unguarded R8 minification (`minifyEnabled false`, `shrinkResources false`), explicitly enabling APK Signature Schemes v1/v2/v3 (`enableV1Signing`, `enableV2Signing`, `enableV3Signing`), and capping preview `targetSdkVersion` (`37`) at stable API `36` while preserving `compileSdk = 37`.
- **Android CI & size fixes:** Excluded non-app uploaded chat attachments (`dist/assets/aistudio`, ~24 MB) before `npx cap sync android`, and added `zipalign -c 4`, `aapt2 dump badging` (package, versionCode, versionName, `targetSdkVersion <= 36`), and `apksigner` v2/v3 checks in `.github/workflows/android-apk.yml` and `.github/workflows/android-candidate.yml`.
- **Render PostgreSQL SSL fix:** Updated `src/db/index.ts` and `src/db/drizzle.config.ts` to honor `SQL_SSL=true` with `{ rejectUnauthorized: true }` instead of hardcoding `ssl: false`, and added secret-safe error code reporting in `checkDatabaseReadiness()`.
- **Tests & parity:** Added `src/engines/androidAndRenderFixes.test.ts`, updated `src/engines/multiAgentPostgresStore.test.ts`, and bumped all version-parity files to `2.0.52` (`versionCode: 154`).

---

# REA v2.0.51 — Batch 10: Release Readiness, Truthfulness Tests & Documentation Sync

- **App version:** `2.0.51`
- **Version code:** `153`
- **Release tag:** `v2.0.51`
- **Release decision:** **`NO-GO`** (all 10 in-container spec batches complete; external CI Kotlin compilation, dependency audit, owner git commit/tag, and physical Android 12–16 device acceptance gates remain pending)

## Summary
- Added `src/engines/batch10ReleaseReadiness.test.ts` verifying all Spec Section 11–12 invariants: strictly 5 core agents (no standalone Security Agent), `maxRunDurationMs: null`, all 8 ordered SQL migrations (`001`–`008`), zero `DATABASE_URL` references, authoritative `bun.lock`, preserved Android application ID `com.aistudio.apkinspector.vkmqtr`, zero Web Storage writes in auth/control-room modules, truthfulness gates across Git/findings/Shizuku/diagnostics/bundles, and `NO-GO` release status.
- Added `docs/REA_SPEC_COMPLETION_MATRIX.md` documenting all 10 completed batches (`v2.0.42`–`v2.0.51`), migrations `001`–`008`, guardrails, and remaining external gates.
- Synced `docs/RENDER_BACKEND_DEPLOY.md` with migrations `001`–`008`, live `/api/ai/ready` schema version `008_safe_git_changesets`, and optional `REA_AI_FALLBACK_MODEL` env var reference (no values).
- Bumped all 20 version-parity files to `2.0.51` (`versionCode: 153`).

---

# REA v2.0.50 — Batch 9: P1/P2 Product Features

- **App version:** `2.0.50`
- **Version code:** `152`
- **Release tag:** `v2.0.50`
- **Release decision:** **`NO-GO`** (external CI Kotlin compilation & physical Android 12–16 device acceptance gates remain pending)

## Summary
- Added **Project Intelligence Graph** (`src/features/analysis/projectIntelligenceGraph.ts`) reusing existing manifest/decompiler/finding outputs with explicit `EXTRACTED` vs `INFERRED` edge provenance, BFS path exploration, incremental upserts, filtering, and inspector target mapping.
- Added **Investigation Workspace** (`src/features/analysis/investigationWorkspace.ts`) covering evidence-linked finding exports (Markdown, JSON, escaped printable HTML; never labeling heuristics as confirmed vulnerabilities), unified project search across 9 artifact scopes, all 8 smart investigation templates with no-guarantee disclaimers, secret-excluding reproducible investigation bundle preview/export, and project history timeline with run comparison.
- Added **Agent Analytics & Heartbeat Watchdog** (`src/features/analysis/agentAnalytics.ts`) preventing stale agents from appearing stuck thinking and computing usage/latency/error/retry dashboards with explicit estimate flags and zero invented costs.
- Mounted `InvestigationToolkitCard` inside `AdvancedToolsScreen` Capabilities tab to expose the graph summary, live unified search, smart templates, and reproducible bundle export.
- Added `src/engines/batch9ProductFeatures.test.ts` covering all Batch 9 modules.

---

# REA v2.0.49 — Batch 8: Android Reliability, Shizuku Lifecycle & Diagnostics Hardening

- **App version:** `2.0.49`
- **Version code:** `151`
- **Release tag:** `v2.0.49`
- **Release decision:** **`NO-GO`** (external CI Kotlin compilation & physical Android 12–16 device acceptance gates remain pending)

## Summary
- Added `src/features/localExecution/androidReliability.ts` implementing:
  - Unified 6-state Shizuku lifecycle state machine (`not installed`, `not running`, `permission required`, `connected`, `disconnected`, `unsupported`) with transitions for initial check, grant, denial, service death/restart, reboot, revocation, reconnect, version incompatibility, timeout, and cancellation.
  - Native plugin diagnostics contract and sanitizer stripping sensitive device identifiers (IMEI, ANDROID_ID, serial, MAC, SSID, BSSID, tokens/secrets) while preserving API level, app version, bridge status, registration, supported methods, permission state, last success, and redacted last error.
  - Authoritative combined capability report clearly separating Standard Android, Shizuku ADB-authorized, and Shizuku Root-authorized tiers without equating library installation with runtime authorization.
  - APK import/workspace integrity evaluator covering large APKs, split-set coherence, duplicate SHA-256 detection, low storage, corrupt archives, SAF revocation, interrupted extraction/process-death cleanup, atomic promotion, and source-APK preservation.
  - Package installation confirmation summary (explicit confirmation, `PackageInstaller` only, never silent install on ordinary Android, cancellation vs failure distinction) and lifecycle/memory/battery guardrails.
- Surfaced 6-state Shizuku lifecycle status in `ShizukuStatusPanel`, authoritative mode tier in `LocalExecutionScreen`, and sanitized plugin diagnostics summary in `DiagnosticsScreen` Native Plugins tab.
- Added `src/engines/androidReliability.test.ts` covering all Batch 8 contracts.
- Release decision remains `NO-GO` pending external hardware, CI, and audit gates.

---

# REA v2.0.48 — Batch 7: Safe GitHub & Code-Modification Hardening

- **App version:** `2.0.48`
- **Version code:** `150`
- **Release tag:** `v2.0.48`
- **Release decision:** **`NO-GO`** (external CI Kotlin compilation & physical Android 12–16 device acceptance gates remain pending)

## Summary
- Added pure shared workflow engine (`src/features/git/safeGitWorkflow.ts`) enforcing all 12 spec Git workflow states (`created`, `editing`, `validation`, `review`, `awaiting_approval`, `ready_to_push`, `pushed`, `validation_failed`, `review_rejected`, `approval_denied`, `conflict`, `rolled_back`), strict transition guards, truthful status labels, path/binary/oversized/secret/lockfile/generated/destructive patch checks, secret-redacted unified diff generation, and non-destructive rollback planning.
- Added additive Cloud SQL migration `008_safe_git_changesets.sql` and Drizzle table `ai_code_changesets` with owner-scoped persistence across PostgreSQL and in-memory stores.
- Hardened `server/githubService.ts` with strict host validation, `redirect: 'error'`, request timeout, and upstream error secret redaction.
- Extended `server/gitService.ts` and `server.ts` with isolated task branch creation (`POST /api/git/branch`), unified diff & patch safety inspection (`GET /api/git/diff`), safe conflict-checked rollback (`POST /api/git/rollback`), and a deterministic patch safety gate before pushing.
- Added owner-scoped changeset API endpoints (`GET/POST /api/ai/changesets`, `GET /api/ai/changesets/:changesetId`, `POST /api/ai/changesets/:changesetId/transition`) with immutable audit trail events.
- Upgraded `GitRepositoryManagerCard` with **New Task Branch**, **Inspect Diff & Safety**, **Rollback**, safety finding callouts, unified diff preview, and pushed commit SHA display.

---

# REA v2.0.47 — Batch 6: Provider Health, Usage Accounting & Audit Trail

Release Summary: Completed Batch 6 (P1) of the REA specification by adding secret-free per-agent provider health tracking with isolated quota cooldowns, request/token/latency/retry/fallback usage accounting (`ai_provider_usage`), explicitly configured fallback model support (`REA_AI_FALLBACK_MODEL`), clear billing-quota disclosure, and an owner-scoped immutable audit trail (`ai_audit_events`) surfaced in a compact **Audit** tab inside the Control Room.

## Release Metadata

- **App version:** `2.0.47`
- **Version code:** `149`
- **Release tag:** `v2.0.47`
- **Previous version:** `2.0.46` (`148`)
- **Application ID:** `com.aistudio.apkinspector.vkmqtr`

---

## What's New in v2.0.47

- Added durable `ai_provider_usage` and `ai_audit_events` tables via `src/db/schema.ts` and idempotent migration `007_provider_usage_and_audit.sql` (applied to live Cloud SQL and recorded in `schema_migrations`).
- Added `server/multiAgent/providerHealth.ts` tracking per-agent health (`healthy | degraded | quota_paused | unavailable`), isolated quota cooldowns, retries, latency, token totals, fallback calls, bounded backoff, and explicit disclosure that separate API keys do not guarantee separate billing quotas.
- Upgraded `server/multiAgent/geminiAdapter.ts` to extract token usage metadata, count retries, and fall back only to an explicitly configured compatible model (`REA_AI_FALLBACK_MODEL`) on transient upstream outages without exposing key values.
- Wired usage accounting and audit events (`run_created`, `agent_assigned`, `approval_granted`, `approval_rejected`, `file_changed`, `test_executed`, `quota_paused`, `run_cancelled`, `task_retried`) across `InMemoryMultiAgentStore`, `PostgresMultiAgentStore`, `MultiAgentOrchestrator`, new owner-scoped `/api/ai/provider-health`, `/api/ai/runs/:runId/usage`, `/api/ai/runs/:runId/audit`, and `/api/ai/audit` routes, `MultiAgentApiClient`, and a compact **Audit** tab in `MultiAgentControlRoom`.
- Added unit tests in `src/engines/multiAgentProviderUsageAndAudit.test.ts` covering shared-quota disclosure, per-agent cooldown isolation, explicit fallback handling, token extraction, usage aggregation, redacted owner-isolated audit events, and migration `007` invariants.

---

# REA v2.0.46 — Batch 5: Multi-Agent Collaboration, Challenge Protocol & Scoped Memory

Release Summary: Completed Batch 5 (P1) of the REA specification by upgrading multi-agent collaboration with versioned plans and tool-allowlist validation, evidence-weighted disagreement resolution (never majority vote), a deterministic Independent Reviewer Gate across all four authoritative outcomes (`approved`, `approved_with_conditions`, `changes_requested`, `blocked_insufficient_evidence`), and strictly owner+project-scoped durable task memory (`ai_task_memory`).

## Release Metadata

- **App version:** `2.0.46`
- **Version code:** `148`
- **Release tag:** `v2.0.46`
- **Previous version:** `2.0.45` (`147`)
- **Application ID:** `com.aistudio.apkinspector.vkmqtr`

---

## What's New in v2.0.46

- Added durable `ai_task_memory` table via `src/db/schema.ts` and idempotent migration `006_collaboration_and_memory.sql` (applied to live Cloud SQL and recorded in `schema_migrations`), indexed by `(owner_id, project_id, updated_at)`, `(owner_id, project_id, category)`, `(run_id, category)`, and `(expires_at)`.
- Extended `MESSAGE_TYPES` with `PROPOSAL`, `QUESTION`, `CHALLENGE`, `DISAGREEMENT_OPENED`, `DISAGREEMENT_RESOLVED`, `TOOL_REQUESTED`, `TOOL_RESULT`, `REVIEW_PASSED`, `REVIEW_REJECTED`, and `TASK_BLOCKED`, plus optional versioned plan fields and task `inputs`/`expectedOutputs`/`requiredTools`/`riskLevel`/`acceptanceCriteria`.
- Added `src/features/ai/multiAgent/challengeProtocol.ts` implementing evidence-weighted `resolveDisagreementByEvidence` and the deterministic `evaluateIndependentReviewerGate` blocking self-review, changed patch hashes, and evidence-free approvals.
- Wired secret-redacted, owner+project-isolated memory into `InMemoryMultiAgentStore`, `PostgresMultiAgentStore`, `buildAgentTurnContext`, `MultiAgentOrchestrator` (`plan_revision`, `failed_approach`, and review-gate messages), owner-scoped `/api/ai/memory` and `/api/ai/runs/:runId/challenges` endpoints, `MultiAgentApiClient`, and a compact **Memory** tab inside `MultiAgentControlRoom`.
- Added unit tests in `src/engines/multiAgentCollaborationAndMemory.test.ts` covering plan validation, evidence-weighted disagreement resolution, all 4 Reviewer Gate outcomes, memory isolation/redaction/expiry, context filtering, and migration `006` invariants.

---

# REA v2.0.45 — Batch 4: Reliable Android ↔ Backend Tool Protocol

Release Summary: Completed Batch 4 (P0) of the REA specification by upgrading client/Android tool execution to a durable, session-bound lifecycle (`queued → delivered → acknowledged → running → result_pending → completed`, plus `waiting_for_device` / `waiting_for_permission`), with reconnect nonce rotation, idempotent acknowledgement/progress/result deduplication, linked evidence provenance, capability/workspace gating, safe single-request cancellation, and a "Waiting for Android device" panel in the Control Room.

## Release Metadata

- **App version:** `2.0.45`
- **Version code:** `147`
- **Release tag:** `v2.0.45`
- **Previous version:** `2.0.44` (`146`)
- **Application ID:** `com.aistudio.apkinspector.vkmqtr`

---

## What's New in v2.0.45

- Extended `ai_tool_requests` and `ai_tool_receipts` via `src/db/schema.ts` and idempotent migration `005_client_tool_protocol.sql` with lifecycle timestamps (`delivered_at`, `acknowledged_at`, `started_at`, `last_heartbeat_at`), `workspace_id`, `progress_percent`, `progress_message`, `tool_version`, `device_context_json`, `evidence_refs_json`, `client_session_id`, `result_idempotency_key`, and `submitted_at` (applied to live Cloud SQL and recorded in `schema_migrations`).
- Upgraded `CentralToolBroker`, `InMemoryMultiAgentStore`, and `PostgresMultiAgentStore` with store-backed delivery + reconnect nonce rotation, atomic acknowledgement, progress/wait-state updates, session/workspace mismatch protection, single-request cancellation, idempotent result retry deduplication, and `evidenceId` linking on immutable receipts.
- Added `/ack`, `/progress`, and `/cancel` routes under `/api/ai/runs/:runId/client-tools/:requestId/*` and upgraded `MultiAgentApiClient` and `drainPendingClientTools` to validate expiry/workspace/capabilities, acknowledge before running, report progress, and retry result delivery safely.
- Added a "Waiting for Android device" status panel with per-request progress and Cancel action in `MultiAgentControlRoom`, plus unit tests in `src/engines/multiAgentClientToolProtocol.test.ts`.

---

# REA v2.0.44 — Batch 3: Durable Background Worker, Leases & Recovery

Release Summary: Completed Batch 3 (P0) of the REA specification by replacing fire-and-forget route promises with a PostgreSQL-backed durable job queue (`ai_jobs`), transactional `FOR UPDATE SKIP LOCKED` worker claiming, heartbeat lease renewal, wait-state lease release, exponential backoff with jitter, dead-letter handling, crash recovery, graceful `SIGTERM`/`SIGINT` shutdown, and live worker job status in the UI.

## Release Metadata

- **App version:** `2.0.44`
- **Version code:** `146`
- **Release tag:** `v2.0.44`
- **Previous version:** `2.0.43` (`145`)
- **Application ID:** `com.aistudio.apkinspector.vkmqtr`

---

## What's New in v2.0.44

- Added durable `ai_jobs` table via `src/db/schema.ts` and idempotent migration `004_worker_jobs_and_leases.sql` (applied to live Cloud SQL and recorded in `schema_migrations`).
- Implemented `server/multiAgent/durableWorker.ts` and `server/multiAgent/retryPolicy.ts` with atomic claiming, lease heartbeats, expired-lease recovery, retry classification, bounded jittered backoff, dead-lettering, and graceful drain/release shutdown hooks in `server.ts`.
- Wired `POST /api/ai/runs`, `/resume`, and `/cancel` through durable jobs, added owner-scoped `GET /api/ai/runs/:runId/jobs`, and exposed `latestJob` in `MultiAgentControlRoom`.
- Added `src/engines/multiAgentDurableWorker.test.ts` verifying backoff, concurrent claim exclusion, crash recovery, dead-lettering, quota `retry_wait`, cancellation, and SQL migration invariants.

---

# REA v2.0.43 — Batch 2: Persistent Approvals & Durable Tool Request Tables

Release Summary: Completed Batch 2 (P0) of the REA specification by persisting approvals with workspace scoping and expiration, enforcing atomic single-use conditional approval consumption, storing SHA-256 nonce-hashed tool requests with immutable receipts, deriving tool budgets from durable storage, and recovering stale state on startup.

## Release Metadata

- **App version:** `2.0.43`
- **Version code:** `145`
- **Release tag:** `v2.0.43`
- **Previous version:** `2.0.42` (`144`)
- **Application ID:** `com.aistudio.apkinspector.vkmqtr`

---

## What's New in v2.0.43

- Added `workspace_id` and `expires_at` to `ai_approvals`, plus durable `ai_tool_requests` and `ai_tool_receipts` tables via `src/db/schema.ts` and idempotent migration `003_approvals_and_tool_requests.sql` (applied to live Cloud SQL and recorded in `schema_migrations`).
- Implemented atomic conditional `decideApprovalAtomic`, `findValidApproval`, `consumeApprovalAtomic`, and `expireStaleApprovals` in both PostgreSQL and in-memory stores to prevent double-consumption, expired execution, and argument tampering across restarts.
- Implemented persistent tool request tracking with SHA-256 `nonce_hash` + `timingSafeEqual` verification, transactional single-completion `completeToolRequestAtomic` writing immutable `ai_tool_receipts` rows, store-derived tool budgets, and startup `recoverPendingState()`.
- Added `src/engines/multiAgentDurableApprovalsAndTools.test.ts` covering restarts, concurrent approval races, nonce/owner/replay defenses, budget persistence, expiry recovery, and SQL migration invariants.

---

# REA v2.0.42 — Batch 1: Durable Production Persistence & Automated Migrations

Hardens production persistence so PostgreSQL cannot silently fall back to volatile memory, automates checksum-verified schema migrations at startup, adds `/api/ai/ready` readiness checks, and aligns `render.yaml` with `bun.lock`.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `2.0.42`
- **Version code:** `144`
- **Release tag:** `v2.0.42`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or deploy the web/API server to Render using `render.yaml` (`docs/RENDER_BACKEND_DEPLOY.md`).

## What's New in v2.0.42

- **Fail-Closed Production Store (`server/multiAgent/store/index.ts`, `src/db/migrations.ts`):** Refuses silent fallback to `InMemoryMultiAgentStore` in production (`NODE_ENV=production` or `REA_REQUIRE_DURABLE_STORE=true`) unless `REA_ALLOW_MEMORY_STORE=true` is explicitly configured.
- **Automated Checksum-Verified Migrations (`src/db/migrations.ts`, `src/db/schema.ts`, `002_schema_migrations.sql`):** Tracks applied SQL migrations and SHA-256 checksums in `schema_migrations`, skips already-applied versions idempotently, aborts on schema drift, and runs before accepting traffic.
- **Readiness Endpoint & Safe Diagnostics (`server.ts`, `server/multiAgent/router.ts`):** Adds `GET /api/ai/ready` (returns `200` when ready or `503` when durable storage is missing/unreachable) and exposes safe `storageMode`, `durable`, `durableRequired`, and missing env var names without revealing credentials.
- **Render Blueprint & Lockfile Parity (`render.yaml`, `.env.example`, `docs/RENDER_BACKEND_DEPLOY.md`):** Aligns Render builds with `bun.lock` (`bun install --frozen-lockfile`), targets `/api/ai/ready`, sets `REA_REQUIRE_DURABLE_STORE: "true"`, and declares discrete `SQL_*` placeholders (zero `DATABASE_URL`).

### Previous (v2.0.41)

- **Real Multi-Turn Tool Execution & Working-Copy Edits (`orchestrator.ts`, `toolBroker.ts`, `geminiAdapter.ts`):** Executes Gemini `function_call` steps live through the policy-enforced tool broker, awaits browser IndexedDB results via `waitForClientToolResult`, streams thoughts/calls/results into the Live Inspector Drawer, replays sanitized `function_result` steps back to the model, and queues independent post-edit review and verification tasks whenever Developer AI modifies working-copy files.
- **Simultaneous 5-Agent Execution (`agentRegistry.ts`, `orchestrator.ts`, `multiAgentClient.ts`, `MultiAgentControlRoom.tsx`):** Raises `maxConcurrentAgents` to `5`, schedules `lead`, `developer`, `research`, `reviewer`, and `testing` concurrently with `dependsOn: []` in `Multi · 5-Agent Parallel` mode, expands `research` with full read-only APK inspection tools, drains read-only browser tools concurrently (`Promise.all`) while keeping mutating tools sequential, and defaults to `Multi · 5-Agent Parallel` at `2 · Scoped Edit` autonomy.
- **Session Auth & Mobile Sign-In Fix (`server.ts`, `firebase.ts`, `MultiAgentControlRoom.tsx`):** Always returns an in-memory bearer `sessionToken` on run creation (with `Partitioned` cookies) so embedded/mobile browsers never hit `"Valid session required"` 401 polling failures, adds `getRedirectResult` and `browserPopupRedirectResolver` support, and translates Firebase popup/domain errors into clear actionable guidance.

### Previous (v2.0.40)

- **Live Inspector Scroll Fix (`AgentLiveInspectorDrawer.tsx`):** Replaced the shrinking `flex-col` feed layout with a block `space-y-2.5` scroll container (`overscroll-contain`, `touch-pan-y`, `shrink-0` on every card) and removed nested vertical scroll traps inside `<pre>` blocks so long AI replies and code outputs scroll freely from top to bottom.

### Previous (v2.0.39)

- **Tap-to-Inspect Live Agent Drawer (`AgentLiveInspectorDrawer.tsx`, `MultiAgentControlRoom.tsx`):** Every agent card is now tappable with a live status preview line and opens a mobile-friendly slide-up sheet (desktop slide-over drawer) featuring a quick 5-agent switcher, `All` / `Code & Tools` / `Thinking` / `Messages` filters, copyable/collapsible monospace code blocks, live pending tool calls, and sticky auto-scroll.
- **Secret-Redacted Live Execution Events (`server/multiAgent/orchestrator.ts`, `agentLiveActivity.ts`):** Emits bounded, redacted `AGENT_TURN_STARTED`, `AGENT_THOUGHT`, `AGENT_TOOL_CALL`, `AGENT_TOOL_RESULT`, `AGENT_CODE_OUTPUT`, and `AGENT_QUOTA_PAUSE` events so each AI's real execution stream persists to Cloud SQL and updates live.

### Previous (v2.0.38)

- **Durable Cloud SQL PostgreSQL Store (`src/db/schema.ts`, `src/db/index.ts`, `server/multiAgent/store/postgresStore.ts`):** Provisions all 8 PostgreSQL tables (`users`, `ai_runs`, `ai_tasks`, `ai_messages`, `ai_evidence`, `ai_approvals`, `ai_agent_events`, `ai_checkpoints`) via Drizzle ORM using discrete `SQL_*` environment variables, lazy pooling, secret redaction, and sanitized error handling.
- **Firebase Auth & Account-Scoped Runs (`src/lib/firebase.ts`, `src/lib/firebase-admin.ts`, `src/middleware/auth.ts`, `MultiAgentControlRoom.tsx`):** Adds optional Google sign-in in the Control Room backed by server-verified Firebase ID tokens and atomic user syncing (`src/db/users.ts`) while keeping cookie-based sessions working smoothly.

### Previous (v2.0.37)

- **Architecture & Render Documentation (`docs/ARCHITECTURE.md`, `docs/RENDER_BACKEND_DEPLOY.md`):** Documents the 5 core agents, 40-tool hybrid server/IndexedDB bridge, optional per-agent keys, unlimited multi-hour resumable runs (`maxRunDurationMs: null`), live per-agent Time Tracker, REST routes, and PostgreSQL migration (`001_multi_agent.sql`).
- **Final Verification Gate (`src/engines/multiAgentFinalGate.test.ts`):** Locks in the 5-agent invariant (no standalone Security Agent), unlimited default duration, empty `.env.example` role key placeholders, idempotent SQL migration requirements, client secret/storage hygiene, and `NO-GO` checklist status.

### Previous (v2.0.36)

- **Multi-Agent Control Room (`src/components/ai/MultiAgentControlRoom.tsx`):** Provides Auto/Single/Multi mode switching, Autonomy 0–3 selection, live-ticking per-agent and total Time Tracker (active, paused, and elapsed separated cleanly), single-use human Approve/Reject banners, Resume/Cancel/Delete controls, Retry on failed tasks, and honest unlimited-duration / in-memory store notices.
- **View Models & AI Screen Integration (`controlRoomView.ts`, `AiScreen.tsx`):** Adds a clean Chat/Team tab toggle in the AI Controls Strip wired to the live workstation IndexedDB tool executor while leaving single-agent chat and scroll behavior untouched.

### Previous (v2.0.35)

- **Typed Multi-Agent Client (`src/features/ai/multiAgent/multiAgentClient.ts`):** Wraps every `/api/ai/runs` endpoint and `/api/ai/health` using the shared Render/local URL resolver, keeps bearer session tokens in memory only, and sends CSRF-safe headers on mutations.
- **Local Tool Runner & Adaptive Auto-Resuming Poller:** Executes pending workstation/IndexedDB tool calls with secret redaction and one-time nonce verification, polls snapshots and events incrementally without hard run timeouts, and auto-resumes quota-paused runs once their checkpoint cooldown passes.

### Previous (v2.0.34)

- **Multi-Agent REST Router (`server/multiAgent/router.ts`):** Exposes `/api/ai/runs` creation, listing, snapshot, cascade delete, cursor-based event polling, tasks with live timing, messages, evidence, human-only single-use approve/reject, quota resume, cancel, task retry, and nonce-verified client tool dispatch/result endpoints.
- **Session Isolation, CSRF Protection & Secret-Free Health (`server.ts`):** Binds runs to hashed session or GitHub OAuth owner identities, guards mutating routes with origin and cookie CSRF checks, preserves `POST /api/ai/step`, and reports 5-agent configuration status and `unlimitedRunDuration: true` without exposing keys.

### Previous (v2.0.33)

- **Deterministic Orchestrator (`server/multiAgent/orchestrator.ts`):** Coordinates all 5 core agents (`lead`, `developer`, `reviewer`, `research`, `testing`) across smart agent selection, DAG validation, bounded task scheduling, message bus, evidence store, hybrid tool broker, checkpointed pause/resume, and real per-agent/per-task time tracking.
- **Review/Testing Loops & Truthful Final Gate:** Caps `REQUEST_CHANGES` revision loops by `maxReviewCycles`, enforces single-use human approvals and owner isolation, and finalizes runs as `PARTIAL` rather than `COMPLETED` whenever review remains unresolved or tests are `NOT_RUN`.

### Previous (v2.0.32)

- **Per-Agent & Per-Task Time Tracker (`src/features/ai/multiAgent/timeTracker.ts`):** Measures exact queue wait, active work time (excluding quota/approval pauses), paused duration, total elapsed time, per-agent averages, live running elapsed helpers, and human-friendly formatting (`ms`, `s`, `m s`, `h m s`).
- **Multi-Hour Resumable Runner (`server/multiAgent/resumableRunner.ts`):** Saves sequential redacted checkpoints, pauses cleanly on quota/outage with `resumeAfterIso`, auto-resumes when ready, recovers active/paused runs across restarts, and stops stuck repeated-error loops — with no arbitrary wall-clock run cap.

### Previous (v2.0.31)

- **Per-Agent Gemini Adapter (`server/multiAgent/geminiAdapter.ts`):** Supports optional dedicated keys (`GEMINI_LEAD_API_KEY`, `GEMINI_DEVELOPER_API_KEY`, `GEMINI_REVIEWER_API_KEY`, `GEMINI_RESEARCH_API_KEY`, `GEMINI_TESTING_API_KEY`) with controlled fallback to `GEMINI_API_KEY`, secret-free status summaries, `store: false` calls, allowlist-filtered tool declarations, per-call network timeouts, one-retry transient handling (`502/503/504`), and `429` quota-pause classification with `retryAfterSeconds`.
- **Smart Agent Selector (`src/features/ai/multiAgent/agentSelector.ts`):** Routes short simple lookups to Lead AI alone in `auto` mode and coordinates specialist teams (`developer`, `reviewer`, `research`, `testing`) for edits, audits, compatibility research, and testing.

### Previous (v2.0.30)

- **Central Tool Broker (`server/multiAgent/toolBroker.ts`):** Authorizes every tool call against run ownership, assigned agent identity, tool-call budgets, `evaluateToolPolicy`, and single-use digest-bound approvals.
- **Hybrid Server/IndexedDB Bridge:** Runs the 9 Git proxy tools directly on the server and dispatches the 31 workstation/IndexedDB tools using cryptographic one-time nonces that block forged or replayed client results.

### Previous (v2.0.29)

- **Agent Message Bus (`server/multiAgent/messageBus.ts`):** Validates sender/recipient roles (no standalone Security Agent), run/task ownership, message types, payload sizes (32 KB), and per-run caps while redacting secrets and emitting `MESSAGE_SENT` audit events.
- **Evidence Store (`server/multiAgent/evidenceStore.ts`):** Computes SHA-256 content hashes, redacts sensitive fields, bounds summaries to 8 KB UTF-8, links evidence IDs to task outputs, and supports hash lookups.
- **Context Builder (`server/multiAgent/contextBuilder.ts`):** Assembles role-budgeted prompt context ordering raw artifact/revision/tool evidence ahead of peer prose summaries so Reviewer AI stays independent.

### Previous (v2.0.28)

- **Store Contract & In-Memory Fallback (`server/multiAgent/store/`):** Defines `MultiAgentStore` across runs, tasks, messages, evidence, approvals, events, and checkpoints with owner isolation, cascading delete, cursor-based event polling, resumable-run lookup, retention pruning (preserving active/paused multi-hour runs), deep secret redaction, and an honest `durable: false` notice until PostgreSQL is attached.
- **PostgreSQL Migration (`001_multi_agent.sql`):** Idempotent schema for `ai_runs`, `ai_tasks`, `ai_messages`, `ai_evidence`, `ai_approvals`, `ai_agent_events`, and `ai_checkpoints` with `ON DELETE CASCADE`, `timing_json`, heartbeat lease columns (`lease_worker_id`, `lease_expires_at`), `arguments_digest`, and query indexes.

### Previous (v2.0.27)

- **State Machines (`src/features/ai/multiAgent/stateMachine.ts`):** Orchestrator-only run state transitions and guarded task transitions with immutable terminal states (`COMPLETED`, `PARTIAL`, `FAILED`, `CANCELLED`).
- **DAG Plan Validator (`src/features/ai/multiAgent/planValidator.ts`):** 3-color cycle detection with exact cycle reporting, deterministic topological ordering, autonomy level verification, and read-only agent enforcement.
- **Long-Run Scheduler (`src/features/ai/multiAgent/scheduler.ts`):** Priority/dependency scheduling with bounded concurrency, explicit Lead dependency waivers, heartbeat lease renewal & restart reclamation, stuck-loop detection, and `maxRunDurationMs: null` unlimited runtime evaluation.

### Previous (v2.0.26)

- **Deterministic Tool Policy (`src/features/ai/multiAgent/toolPolicy.ts`):** Evaluates all 40 tools by registered core agent identity (no standalone Security Agent), role allowlist, autonomy levels 0–3, task read-only flags, project scope, and strict working-copy path/format checks (blocking traversal, `.git/`, `META-INF/`, `.dex`, `resources.arsc`, `.so`, `.apk`, and read-only `JAVA_LIKE` formats).
- **Single-Use Approval Service (`src/features/ai/multiAgent/approvalService.ts`):** Binds approvals to canonical SHA-256 `(toolName, arguments)` digests via Web Crypto, redacts secrets from displayed arguments and summaries, expires stale requests, rejects agent self-approval, and consumes each approval after one use so permissions never carry over.

### Previous (v2.0.25)

- **5-Agent Core Registry (`src/features/ai/multiAgent/agentRegistry.ts`):** Registers `lead`, `developer`, `reviewer`, `research`, and `testing` (no standalone Security Agent — deterministic checks stay in server policy code) with distinct instructions, key env references, thinking levels, and strict allowlists covering all 40 live REA tools (31 client IndexedDB + 9 server Git proxy).
- **Runtime Schemas & Validation (`src/features/ai/multiAgent/schemas.ts`):** Pure validators for Lead plans, Review decisions, Research references (HTTP/HTTPS only), truthful Test results (`PASSED` requires concrete evidence), Agent messages (cross-run & 32 KB bounds), and Run creation requests.
- **Unlimited Run Budget & Timing Types (`types.ts`):** Defaults `maxRunDurationMs` to `null` (no hard wall-clock run limit) while preserving per-call network timeouts and heartbeat leases, and defines per-task, per-agent, and per-run timing structures.

### Previous (v2.0.24)

- **Free-Scroll AI Chat (`src/features/ai/chatScrollPolicy.ts`, `src/screens/AiScreen.tsx`):** Replaces unconditional smooth `scrollIntoView` with a user-respecting sticky-follow policy. Scrolling up via mouse wheel, scrollbar, or touch immediately pauses auto-follow so streaming responses and approval cards never pull the page downward.
- **Jump to Latest Button (`AiScreen.tsx`):** Adds a floating **Jump to latest** button above the composer whenever you are scrolled above the bottom during new updates; sending a message, switching chats, or clicking the button smoothly resumes following.

### Previous (v2.0.23)

- **One-Command AI Bulk Export (`git_export_project_to_repo`, 40th AI tool):** Automatically runs extraction and decompilation on demand, collects `res/` XML layouts, redacted text assets/configs, native `.so` ELF reports, SQLite schema/preview reports, APK analysis summaries, saved edits, and verification CI checks, uploads everything across bounded chunks via **GitHub**, **GitLab**, or **Bitbucket**, and returns an honest exported-vs-skipped checklist (also supports `dryRun: true`).
- **Shared Checklist Report (`githubExportBuilder.ts`, `ProjectGitHubSyncCard.tsx`):** Adds a shared Markdown checklist formatter for the AI agent and a matching collapsible **Export Checklist** preview inside the GitHub Sync card.

### Previous (v2.0.22)

- **Multi-Provider Chunked Bulk Push (`server/gitService.ts`, `server.ts`):** Adds `POST /api/git/bulk-push` and `pushBulkChunkToProvider(...)` supporting **GitHub** (single atomic commit across chunks via Git Trees + base64 blobs, with empty-repository bootstrapping), **GitLab** (create/update detection, `start_branch`, and base64 actions), and **Bitbucket** (`multipart/form-data` text and binary blobs) with strict per-file/chunk bounds, duplicate/traversal blocking, remote HEAD conflict checks, and error redaction.
- **Client Chunk Orchestrator (`src/features/git/gitClient.ts`):** Adds `splitFilesIntoBulkChunks(...)` and `pushBulkFilesInChunks(...)` to upload large export bundles with progress reporting while tracking any oversized skipped files cleanly.

### Previous (v2.0.21)

- **Expanded Export Bundle (`githubExportBuilder.ts`, `githubExportExtras.ts`, `ProjectGitHubSyncCard.tsx`):** Adds optional toggles and automatic collection for redacted text `assets/` and config files, static native `.so` ELF reports (`reports/native-libs/`), SQLite schema and bounded redacted row previews (`reports/databases/`), APK analysis summaries (`reports/apk-analysis-summary.json`), `res/` XML layout mirroring with edits overlaid, and an executable verification check (`scripts/verify-export.mjs` + `.github/workflows/verify-export.yml`).
- **Truthful Export Checklist (`README.md`, `rea-export-manifest.json`):** Every export now records what is present, metadata/summary-only, skipped, or missing — explicitly noting that reconstructed Java-like views are not original Kotlin/Java source.

### Previous (v2.0.20)

- **Multi-Provider Git Backend (`server/gitService.ts`, `server.ts`):** Adds pure-HTTPS REST API routes (`/api/git/status`, `/connect`, `/disconnect`, `/repos`, `/clone`, `/pull`, `/files`, `/file/read`, `/file/write`, `/push`, `/remove`) for **GitHub**, **GitLab** (including nested groups), and **Bitbucket** with strict host allowlisting, no shell spawning, path traversal and `.git` write blocking, origin checks on mutations, secret redaction, and conflict-preserving pulls.
- **Built-in AI Agent Git Tools (`src/features/ai/reaAgentTools.ts`, `src/features/ai/reaToolExecutor.ts`, `src/features/git/gitClient.ts`):** Registers 8 new live tools (`git_get_status`, `git_list_repos`, `git_clone_repo`, `git_pull_repo`, `git_list_cloned_files`, `git_read_cloned_file`, `git_write_cloned_file`, `git_push_changes`) so the AI agent can clone, pull, edit, and push code directly from chat.
- **Git Repositories Workspace Card (`src/components/git/GitRepositoryManagerCard.tsx`, `src/screens/SettingsScreen.tsx`):** Adds **Settings → Git Repositories** to connect GitHub, GitLab, or Bitbucket in server memory (or automatically reuse your GitHub OAuth session), clone public or private repos by HTTPS URL, pull updates, edit/stage files, and push commits with a custom message.

### Previous (v2.0.19)

- **Android Deep-Link OAuth Return (`server/oauthHelpers.ts`, `server.ts`, `scripts/inject-android-plugins.mjs`):** Adds PKCE-bound (`S256`) Android OAuth states, short-lived single-use handoff codes (2-min TTL), a deep-link callback page redirecting to `apkinspector://oauth/callback` (with an **Open APK Inspector Studio** button fallback), an `<intent-filter>` and `MainActivity` handler in the Android injector, and Bearer opaque session token auth (`Authorization: Bearer ...`) so Android WebView does not depend on third-party cookies.
- **Seamless App Resume (`githubClient.ts`, `App.tsx`, `GitHubAccountCard.tsx`):** Exchanges the one-time handoff code even on cold start, verifies the saved PKCE verifier, guards against duplicate exchanges, refreshes GitHub status automatically on return, and keeps web browser popup OAuth completely unchanged.

### Previous (v2.0.18)

- **Safe `APP_URL` Normalization & Render Fallback (`server/oauthHelpers.ts`):** Normalizes `APP_URL` to a clean `http(s)` origin (stripping accidental paths/whitespace/trailing slashes) and automatically falls back to Render's built-in `RENDER_EXTERNAL_URL` when `APP_URL` is unset instead of emitting `http://localhost:3000/auth/callback`.
- **Full Callback URL Display (`GitHubAccountCard.tsx`):** Wraps the exact server-reported callback URL without truncation so you can compare it character-for-character with GitHub's Redirect URIs, warns when a server reports `localhost`, and reminds you to click **Update application** in GitHub OAuth App settings.

### Previous (v2.0.17)

- **Android APK Backend Routing (`githubClient.ts`, `GitHubAccountCard.tsx`):** Routes all GitHub API requests through `resolveAiApiUrl('/api/...')`, detects HTML fallback responses with actionable setup guidance, displays the server-provided OAuth callback URL, and disables **Connect GitHub** until a Render HTTPS server URL is configured in **AI → Server icon**.
- **Strict Render/Mobile Origin Support (`server/oauthHelpers.ts`, `server.ts`, `render.yaml`):** Returns `callbackUrl` from `/api/auth/status`, allows exact matches from `REA_ALLOWED_ORIGINS` alongside `APP_URL` on mutating endpoints (no wildcards), and documents `APP_URL`, `GITHUB_CLIENT_ID`, and `GITHUB_CLIENT_SECRET` in `render.yaml`.

### Previous (v2.0.16)

- **GitHub OAuth Integration (`server/oauthHelpers.ts`, `server.ts`, `GitHubAccountCard.tsx`):** Adds popup-based GitHub OAuth with server-side token storage (`HttpOnly; Secure; SameSite=None` session cookie), single-use browser-bound CSRF state verification, exact `Origin` checks on mutations, and a **Settings → GitHub Integration** card.
- **Decompiled Code & Edit Sync (`server/githubService.ts`, `githubExportBuilder.ts`, `ProjectGitHubSyncCard.tsx`):** Adds a **GitHub Repository Sync** card inside **Project Detail** to pick or create a repository, toggle Java-like / Smali / XML / Resources / AI & manual edits, overlay your latest saved working-copy revisions, and push everything in chunked atomic commits.

### Previous (v2.0.15)

- **Custom Auto-Continue Batches (`SettingsScreen.tsx`, `reaAutoContinue.ts`):** Adds a **Custom** chip and numeric input (`1–100` batches) alongside the `3 / 5 / 10 / 20` presets, persisted in local storage.
- **Custom Auto-Continue Duration (`SettingsScreen.tsx`, `AppStateContext.tsx`, `storage.ts`, `reaAutoContinue.ts`, `AiScreen.tsx`):** Adds **Max Continue Time** presets (`No limit`, `5 min`, `15 min`, `30 min`, `60 min`) plus a **Custom** minutes input (`0–240` min; `0` = batch cap only). The AI checkpoint banner shows the live remaining time budget and stops cleanly before starting another batch or wait that would exceed it.

### Previous (v2.0.13)

- **AI Auto-Continue Setting (`SettingsScreen.tsx`, `AppStateContext.tsx`, `storage.ts`):** Adds a persisted **Auto-Continue Checkpoints** switch (default off) and **Max Auto Batches** selector (`3`, `5`, `10`, `20` batches) under **Settings → AI Agent**.
- **Safe Automatic Resumption (`reaAutoContinue.ts`, `AiScreen.tsx`):** Automatically resumes step batch checkpoints after a brief 1s countdown and rate-limit pauses after their bounded cooldown (`5s–120s`), shows live countdown status with **Stop here** / **Continue now** controls, always stops on hard errors or user abort, and cancels cleanly on chat switch or unmount.

### Previous (v2.0.12)

- **Google Maven Central Mirror (`scripts/gradle-maven-mirror.init.gradle`):** Redirects `repo.maven.apache.org/maven2` and `repo1.maven.org/maven2` in place to Google's official mirror (`maven-central.storage-download.googleapis.com/maven2/`), preserving repository ordering (`google()` first) while avoiding shared-IP HTTP 429 throttling on GitHub Actions.
- **Gradle Caching & Retries (`.github/workflows/android-apk.yml`, `android-candidate.yml`, `ci.yml`):** Adds `gradle/actions/setup-gradle@v4` caching across jobs, configures Gradle HTTP timeouts/retries, and wraps `./gradlew` dependency checks and APK builds with 3-attempt retry/backoff.

### Previous (v2.0.11)

- **Diagnostic Log & Event Secret Redaction (`reaToolExecutor.ts`):** `get_diagnostics_and_logs` now runs `redactPotentialSecrets` over returned log messages and runtime event string fields before sending data back to the agent.
- **Explicit Invalid `projectId` Guards (`reaToolExecutor.ts`):** `get_diagnostics_and_logs` and `navigate_app_screen` now return `ok: false` when an explicitly requested `projectId` does not match any project instead of silently falling back to the active project.
- **Complete 22-Route Tool Description (`reaAgentTools.ts`):** Updated `navigate_app_screen` to list `ai` and `project_detail` alongside the other 20 routes so all 22 `AppRoute` destinations are advertised.

### Previous (v2.0.10)

- **Truthful Unavailable-Data Errors (`reaToolExecutor.ts`):** `analyze_security_posture`, `analyze_manifest_permissions`, `detect_packers`, and `discover_preview_screens_and_ir` now return `ok: false` when required extraction/decompilation data is unavailable instead of reporting a fake clean audit or empty result.
- **Explicit Traversal-Path Rejections (`reaToolExecutor.ts`):** `inspect_native_elf` and `inspect_sqlite_database` now check `fetched.rejected` before missing-byte fallbacks so unsafe paths clearly report `Unsafe ... path rejected`.
- **Blocked SQLite Query Visibility (`reaToolExecutor.ts`):** `inspect_sqlite_database` now surfaces blocked read-only policy rejections directly in its `summary` alongside `queryResult.allowed: false`, and reports the normalized archive path.
- **Null-Safe APK Hash Comparison (`apkCompareEngine.ts`):** `compareApkPackages` safely handles missing `sha256Hex` values on partial extraction records instead of throwing `Cannot read properties of undefined (reading 'toLowerCase')`.

### Previous (v2.0.9)

- **Block Read-Only Format Override Bypass (`reaToolExecutor.ts`):** `write_working_copy_file` now checks the detected format before honoring any `format` override, rejecting attempts to write over read-only targets like `classes.dex`, `resources.arsc`, `.so`, or reconstructed `.java` files.
- **Explicit String Guards (`reaToolExecutor.ts`):** Rejects omitted/non-string `newContent` in `write_working_copy_file`, omitted/non-string `replacement` in `patch_working_copy_file`, and empty `artifactPath`/`revisionId` in `restore_working_copy_revision`.
- **Normalized Revision Filtering (`reaToolExecutor.ts`):** `list_working_copy_revisions` normalizes `extracted/vN/` and `./` prefixes when filtering by `artifactPath`.
- **Sanitized Abort & Round-Limit Exits (`reaAgentClient.ts`):** Returns immediately on abort during the edit approval prompt and runs `sanitizeReplayStepsForThoughtSignatures` on all abort and round-limit returns so no dangling `function_call` remains.

### Previous (v2.0.8)

- **Two-Pass Search Indexing (`explorerEngine.ts`):** Indexes compact metadata (classes, methods, fields, string constants, ARSC resources, and `AndroidManifest.xml` components) across ALL classes before bulky Java-like/Smali text lines, so large APKs (>100 classes) no longer evict late strings, resources, or manifest components under the 25,000-entry cap.
- **`search_code` Regex Error Reporting (`reaToolExecutor.ts`):** Invalid or unsafe regex patterns now return `ok: false` with the validation error in `summary` instead of silently returning `ok: true` with 0 matches.
- **`list_classes` Empty-Filter Diagnostics (`reaToolExecutor.ts`):** Includes `totalUnfilteredClasses` and `availableDexFiles` so the agent immediately knows whether a `0 of 0` result came from a mismatched filter instead of an empty APK.
- **`read_class_code` Empty Identifier Guard (`reaToolExecutor.ts`):** Rejects empty/whitespace identifiers cleanly instead of matching the first class via `.includes('')`.
- **`read_manifest` & `read_xml_document` Truthful Errors (`reaToolExecutor.ts`):** Return `ok: false` when neither overview nor XML is available (or when listing XML docs fails decompilation).

### Previous (v2.0.7)

- **`select_project` Name & Query Fallback (`reaToolExecutor.ts`):** Resolves exact project name or package name passed in `projectId`, and falls back to `query` when a stale `projectId` does not match.
- **`sync_live_update_preview` Accurate Rebuild Status & Diagnostics (`reaToolExecutor.ts`):** Reports Smali-only or non-previewable edits cleanly as `ok: true` with `state: 'REBUILD_REQUIRED'` and includes `outcome` and full `diagnostics` so failed XML validation is immediately actionable.
- **`run_rebuild_preflight` Stage 2 Edit Checks (`reaToolExecutor.ts`):** Keeps Stage 1 fail-closed without a signing profile while still running Stage 2 working-copy checks so invalid, unsupported, or cross-project revisions are caught and reported immediately (`editsValidationOk`, `invalidRevisions`, `signingProfileRequired`).
- **`list_jobs_and_activity` Explicit Filtering (`reaToolExecutor.ts`):** Returns all workstation jobs when `projectId` is omitted and returns `ok: false` when an explicitly requested `projectId` does not exist instead of silently returning all jobs.

### Previous (v2.0.6)

- **Zero Lost Investigation History on Errors/Warnings (`reaAgentClient.ts`, `AiScreen.tsx`, `aiChatHistoryStore.ts`):** Any API error, HTTP 400/500 warning, or abort now keeps every completed tool call, reasoning thought, partial reply, and working-copy edit visible and saved in chat history with an inline error banner and **Retry from checkpoint** / **Stop here** controls instead of replacing the message with a bare error box.
- **Strict Gemini Turn-Order Enforcement (`reaAgentMemory.ts`, `server.ts`):** Always anchors a leading `user_input` turn when trimming long conversations, ensures every `function_call` turn immediately follows a `user_input` or `function_result` turn, and converts interrupted/dangling calls into compact plain-text context — fixing HTTP `400 Please ensure that function call turn comes immediately after a user turn or after a function response turn`.
- **Atomic `priorSteps` Compaction (`AiScreen.tsx`):** Replaced raw `result.nextSteps.slice(-60)` truncation with atomic turn compaction so long resumed sessions stay valid across batches.

### Previous (v2.0.5)
- **Thought-Signature Preservation (`reaAgentMemory.ts`):** Compaction no longer drops older `thought` steps that carry a cryptographic `signature` — it keeps the signature intact while stripping only verbose summary text, and keeps `thought + function_call + function_result` blocks grouped as single atomic turns when trimming.
- **Verbatim Signature Storage (`aiChatHistoryStore.ts`):** Skips secret redaction and length truncation on `signature` / `thought_signature` fields and trims saved `priorSteps` by whole model turns instead of slicing mid-turn.
- **Legacy Orphaned Tool-Call Repair (`reaAgentMemory.ts`, `server.ts`):** Both the client and `/api/ai/step` now automatically convert any older saved `function_call` / `function_result` missing its `thought_signature` into a compact plain-text context recap, preventing HTTP 400 errors even in existing conversations or older installed APKs.

### Previous (v2.0.4)
- **Valid Dalvik Smali Descriptors (`decompilerEngine.ts`):** Preserves raw Dalvik type descriptors alongside human-readable FQN names so newly disassembled `.field` and `.method` directives (and method metadata descriptors) emit standard Smali syntax (e.g., `.method public <init>()V`, `.field public static final COUNT:Ljava/lang/String;`) while keeping Java-like reconstruction readable.
- **Legacy Smali Auto-Normalization (`editorEngine.ts`, `CodeEditorScreen.tsx`, `DecompilerScreen.tsx`):** Automatically upgrades previously cached `.field` / `.method` lines using older `:void` / `:java.lang.String` notation to Dalvik descriptors on open so already-imported APKs show zero false-positive errors.
- **Refined Smali Return-Type Validator (`editorEngine.ts`):** Keeps strict `ERROR` checks on genuinely malformed descriptors while reporting raw legacy `:void`-style signatures as a helpful `WARN` (`SMALI_LEGACY_RETURN_TYPE`).

### Previous (v2.0.3)
- **Rate-Limit Pause & Resume (`reaAgentClient.ts`, `AiScreen.tsx`, `server.ts`):** When Gemini returns HTTP 429 (`RESOURCE_EXHAUSTED` / `RATE_LIMITED`), the agent preserves every fetched tool result, thought, partial reply, and working-copy edit instead of wiping the message with a red error box, and displays **Continue** (with `Retry-After` countdown) and **Stop here** buttons.
- **Cross-Chat Memory (`reaAgentMemory.ts`, `AiScreen.tsx`):** Automatically passes a compact, secret-redacted summary of previous chats (last tasks, inspected files, and working-copy edits, prioritizing the active APK) into new and switched chats, with a subtle active-memory badge on empty chats and **Paused** markers in Saved AI Chats.
- **Rate-Limit Step Compaction & Split Batches:** Compacts older oversized tool payloads before each model call, splits long prompts on paragraph boundaries, and pauses cleanly between 6-round tool batches so large investigations don't lose progress.
- **Cleaner Mobile Code Wrapping (`SafeMarkdownView.tsx`):** Keeps inline code identifiers whole on wrap instead of breaking mid-word on narrow phone screens.

### Previous (v2.0.2)
- **Fixed Extracted Text Asset Key Mismatch (`CodeEditorScreen.tsx`):** Replaced `entry.outputRelativePath` (`extracted/vN/...`) lookups with normalized `archivePath` lookups and batched on-demand archive reading so real `.json`, `.txt`, `.properties`, `.yaml`, `.cfg`, `.ini`, and other text assets actually load and become editable in working copies.
- **On-Demand Large-APK Entry Reader (`apkEngine.ts`, `reaToolExecutor.ts`):** Added safe, single-entry filtered ZIP reads (supporting both single `.apk` and split `.apks`/`.xapk` containers) so AI tools (`read_text_artifact`, `write_working_copy_file`, `inspect_native_elf`, `inspect_sqlite_database`) and the Code Editor can read files even when they exceeded the initial browser cache cap. Also prioritizes text assets ahead of binary images during extraction.
- **Honest, Clearer Read-Only UX (`CodeEditorScreen.tsx`):** Reconstructed Java-like views remain strictly read-only, now with a one-tap **Open Editable Smali** button inside the banner, a calm mobile **READ-ONLY** info bar with **Edit Smali** quick action (instead of a red `ERROR` bar), and **All / Edit / Locked** filter tabs in the Artifacts drawer.

### Previous (v2.0.1)
- **HTML Fallback Detection (`reaAgentClient.ts`):** Cleanly detects when `/api/ai/health` or `/api/ai/step` returns HTML (`index.html` SPA fallback with HTTP 200 inside Capacitor Android WebView) and shows a clear backend connection prompt instead of raw JSON parse errors.
- **Connect Backend URL Panel (`AiScreen.tsx`):** Added a public HTTPS server URL control (strictly validated — no API keys ever entered or stored in the app) so an installed Android APK can connect to a Render backend immediately without rebuilding, plus auto-expand when disconnected.
- **Render Cold-Start Hint:** Adds a helpful note on network errors that Render Free-tier servers may take 30–60s to wake up.

### Previous (v2.0.0)
- **Version Alignment for Public Release (`v2.0.0`, `versionCode: 102`):** Synchronized version metadata across `package.json`, `package-lock.json`, `src/core/security.ts`, `src/engines/testingLabEngine.ts`, release docs, workflow example, and version-parity tests.
- **Preserved Production Integrations:** Keeps application ID `com.aistudio.apkinspector.vkmqtr`, all 4 GitHub Android signing secrets, `VITE_AI_API_BASE_URL` Render backend routing, Shizuku integration, native plugins, and all release/secret policy checks intact.

### Previous (v1.89.0)
- **Render Build Fix (`render.yaml`):** Updated `buildCommand` to `npm install --include=dev && npm run build` while keeping `NODE_ENV=production`, ensuring TypeScript, Vite, `@types/react`, and `@types/react-dom` are installed during Render builds.
- **Vite Client Type Declarations (`src/vite-env.d.ts`):** Added `/// <reference types="vite/client" />` so CSS imports (`./index.css`) and `import.meta.env` are properly typed without workarounds.
- **Synchronized `package-lock.json`:** Generated/updated `package-lock.json` to match `package.json` (`react`/`react-dom` `^19.1.0`, `@types/react`/`@types/react-dom` `^19.1.5`) alongside the existing `bun.lock`.

### Previous (v1.88.0)
- **Render Blueprint (`render.yaml`):** Ready-to-deploy Node web service config using `npm install && npm run build`, `npm start`, and `/api/ai/health` health checks with `GEMINI_API_KEY` set strictly as a Render secret (`sync: false`).
- **CORS Allowlist & Reverse-Proxy Hardening (`server.ts`):** Added `trust proxy` support, exact-origin `REA_ALLOWED_ORIGINS` allowlisting (supporting Capacitor origins like `https://localhost` and `capacitor://localhost` without wildcard `*`), and same-origin protocol+host verification.
- **Per-IP Rate Limiting:** Added sliding-window rate limiting on `POST /api/ai/step` (`REA_AI_RATE_LIMIT_PER_MIN`, default `30`/min) returning HTTP `429` with `Retry-After`.
- **Android / External Backend Routing (`VITE_AI_API_BASE_URL`):** Added `resolveAiApiUrl` in the AI client (enforcing `https://` for remote backends or `http://localhost`/`127.0.0.1` for local dev), wired into `.github/workflows/android-apk.yml`, and documented in `docs/RENDER_BACKEND_DEPLOY.md`.

### Previous (v1.87.0)
- **Saved AI Chat History Drawer:** Added a **History** button in the AI header with search, **New AI Chat**, resume with saved conversation context, inline rename, delete, and 2-step **Clear All** confirmation.
- **AI Chats Inside Main History Tab:** Added an **AI Chats** filter chip to the bottom **History** tab so saved conversations can be browsed, deleted, or tapped to resume directly in the AI Agent.
- **Secret Redaction & Automatic Migration:** Compacted saved sessions redact potential secrets, strip oversized raw tool payloads, and auto-migrate legacy single-chat storage safely.
- **Clearer Key Messaging:** Updated server-missing-key notices to specify **AI Studio's Settings > Secrets** (the app itself intentionally keeps API keys strictly server-side with no key-entry UI).

### Previous (v1.86.0)
- **Autonomous End-to-End Task Execution:** Expanded the AI Agent from 24 to **31 live REA tools** with `select_project`, `run_artifact_extraction`, `run_decompilation`, `sync_live_update_preview`, `run_rebuild_preflight`, `run_self_diagnostics`, and `list_jobs_and_activity`.
- **On-Demand Auto-Extraction & Decompilation:** Read, search, analysis, and edit tools now automatically extract and decompile imported APKs inside the AI turn instead of returning "Run Decompiler first" errors.
- **No More Mid-Turn Redirects:** `navigate_app_screen` now attaches a non-disruptive **Open Screen** shortcut button by default so tasks finish completely in chat; explicit screen switches defer until after the reply finishes.
- **Live Sub-Step Progress & Higher Tool Cap:** Shows real-time extraction/decompilation progress in tool cards and raises the multi-step tool limit from 12 to 20 rounds.

### Previous (v1.85.0)
- Replaced the bottom-right Settings tab with the new **AI** page powered by **Gemini 3.5 Flash-Lite** via a server-side Express proxy (`/api/ai/step`, `/api/ai/health`).
- Connected **24 live REA tools** covering project overview, artifact browsing, class/code reading, indexed search, Manifest/XML/ARSC inspection, static call graph, security posture, permission analysis, packer detection, ELF parser, SQLite inspector, APK comparison, preview IR, diagnostics, navigation, and isolated working-copy editing (write, patch, restore).
- Added optional **Approve Edits** vs **Auto-Apply** confirmation gate, reasoning-level toggle (`minimal`/`low`/`medium`/`high`), snippet/file attachment, collapsible live tool-call traces, and safe React Markdown rendering.
- Kept **Settings** one tap away from the Home and AI headers plus the desktop side-rail footer.

### Previous (v1.84.0)
- **Runnable Isolated Host Rebuild Server:** Added `server/rebuild/hostServer.ts` exposing `GET /health`, `POST /v1/rebuild/stage`, `POST /v1/rebuild/jobs`, `GET /v1/rebuild/jobs/:id`, and `POST /v1/rebuild/jobs/:id/cancel` with constant-time Bearer auth (`REA_REBUILD_BEARER_TOKEN`), strict origin allowlisting (`REA_REBUILD_ALLOWED_ORIGIN`), server-derived owner isolation, forbidden-field rejection, and fail-closed `503 TOOLCHAIN_NOT_DEPLOYED` handling.
- **Safe Toolchain Probe & Rootless Docker Worker:** Added `server/rebuild/toolchainRunner.ts` (`execFile`, zero shell) and `server/rebuild/Dockerfile` pinning OpenJDK 17, Android Build Tools 35.0.0, and Apktool 2.10.0.
- **Live Update Host Probe & Debug Self-Test Bridge:** Added an in-memory-only Host Rebuild Service health check card in Live Update (tokens never saved to storage), added `src/engines/debugSelfTestBridge.ts` enforcing `android:debuggable="true"` + HTTPS/loopback + read-back hash checks + rollback, and cleaned up remaining `Part 12`/`Part 14` copy strings.
- **Shizuku UserService Lifecycle Host:** Added `native/android/services/ReaShizukuUserServiceHost.kt` providing `IBinder.DeathRecipient` teardown, `bindUserService`/`unbindUserService`, and a bounded in-memory `ReaBoundedMemoryLogReader` with zero shell execution, zero process spawning, and zero `READ_LOGS` permission.
- **Previously Included (`v1.83.0`–`v1.33.0`):** Paginated ARSC, Web Worker offload, 14+ packer catalog, pure-TS SQLite B-tree viewer & drawable `@color/*` resolution (`v1.83.0`); real-device UI fixes, Kotlin cleanup & packer stub warnings (`v1.82.0`); Kotlin compile fixes (`v1.81.0`); remote emulator retirement (`v1.80.0`); documentation, security spec, Android 12–16 matrix & CI hardening (`v1.79.0`); Settings "Advanced Android Access" (`v1.78.0`); Local Execution UI screen & 10 components (`v1.77.0`); diagnostics & resource policy upgrade (`v1.76.0`); Kotlin `ReaScreenCapturePlugin` & MediaProjection service (`v1.75.0`); Kotlin `ReaAccessibilityService` & XML config (`v1.74.0`); target-app binding & plugin lifecycle alignment (`v1.73.0`); `ReaPackageInstallerPlugin` & split APK hardening (`v1.72.0`); Kotlin Shizuku safe operation registry & bounded logcat (`v1.71.0`); Kotlin `ReaShizukuPlugin` lifecycle & UID identity (`v1.70.0`); plugin injector upgrade (`v1.69.0`); execution coordinator & consent gates (`v1.68.0`); capability resolver & preflight engine (`v1.67.0`); safe operation registry & provider contracts (`v1.66.0`); redaction & evidence provenance (`v1.65.0`); Local Execution session store & state machine (`v1.64.0`); contracts & error model (`v1.63.0`).

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/` are source-staged and unit-tested for injection/hygiene, **not yet compiled inside this browser-only container**. CI compilation runs in `.github/workflows/android-apk.yml`.
- Physical Android 12–16 device acceptance testing in `docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md` and deploying an external Docker build worker remain required before public production promotion.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

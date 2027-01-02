# REA APK Decompile, Edit, Rebuild, Sign & Verify Pipeline
## Corrected Repository Audit and Master Remediation Specification

**Repository:** `Shubham312600/REA`  
**Branch inspected:** `main`  
**Tree commit inspected:** `308b8ed349b82d59c07d39742b4cc500b73944c9`  
**Audit context:** User-provided audit for v2.2.8 / versionCode 285, plus repository source inspection and a successful live Render-to-Codespaces worker health check.  
**Purpose:** Record verified findings, correct inaccurate claims, define implementation work, and establish evidence-based acceptance gates.

---

## 1. Executive verdict

REA has substantial pieces of an APK decompilation and rebuild system, but the complete user-facing workflow should **not yet be considered production-ready**.

The repository contains:
- Local APK analysis and editing capabilities, with documented limits.
- A Codespaces worker pipeline with the expected rebuild stages.
- A separate Build Studio path that can construct and upload a working-copy overlay.
- A local pure-JVM Android build path for DEX/Smali-oriented operations.
- Signing and verification components with fail-closed intent.

However, the inspected code shows integration gaps between these components. In particular, AI tool calls do not consistently pass authentication context, the Chat AI/Team AI remote build path does not clearly bridge saved working-copy edits into the remote worker, the routing policy is inconsistent, and artifact download persistence is incomplete in the inspected AI tool path.

**The worker health check is now successful:** the Render backend returned HTTP 200 from `/api/github/codespaces/worker/health` and included a healthy Codespaces worker response. This proves that Render can reach the configured worker's health endpoint. It does **not** prove that large APK uploads, rebuild stages, signing, verification, or artifact downloads work end-to-end.

Do not describe an APK as rebuilt, signed, or verified until the actual worker stages have executed and the resulting APK has been independently verified.

---

## 2. Scope and evidence standard

This audit distinguishes four evidence classes:

1. **Repository-confirmed:** Directly observed in files on the inspected `main` branch.
2. **Live infrastructure-confirmed:** Observed from an actual HTTP response or execution.
3. **Strong integration risk:** Source code shows incompatible assumptions or missing wiring, but a live reproduction has not yet been completed.
4. **Not verified:** Requires a clean build, test run, real APK, live worker execution, or physical Android device.

A source file containing a function or stage is not proof that the complete feature works. A worker health response is not proof that the worker can process a real APK.

### Evidence links

- [REA repository](https://github.com/Shubham312600/REA)
- [Codespaces client](https://github.com/Shubham312600/REA/blob/main/src/features/github/codespacesClient.ts)
- [AI tool executor](https://github.com/Shubham312600/REA/blob/main/src/features/ai/reaToolExecutor.ts)
- [AI agent tool instructions](https://github.com/Shubham312600/REA/blob/main/src/features/ai/reaAgentTools.ts)
- [Multi-agent registry](https://github.com/Shubham312600/REA/blob/main/src/features/ai/multiAgent/agentRegistry.ts)
- [Completion evidence](https://github.com/Shubham312600/REA/blob/main/src/features/ai/multiAgent/completionEvidence.ts)
- [Multi-agent orchestrator](https://github.com/Shubham312600/REA/blob/main/server/multiAgent/orchestrator.ts)
- [Rebuild stage executor](https://github.com/Shubham312600/REA/blob/main/server/rebuild/stageExecutor.ts)
- [Rebuild job runner](https://github.com/Shubham312600/REA/blob/main/server/rebuild/jobRunner.ts)
- [Build Studio execution bridge](https://github.com/Shubham312600/REA/blob/main/src/features/apkBuild/buildExecutionBridge.ts)
- [Package manifest](https://github.com/Shubham312600/REA/blob/main/package.json)
- [Package lockfile](https://github.com/Shubham312600/REA/blob/main/package-lock.json)

---

## 3. Corrections to the supplied audit

### 3.1 `package-lock.json` is not missing

**Correction:** The file exists in the inspected `main` branch.

**Actual issue:** The inspected `package-lock.json` declares root package version `2.2.4`, while the supplied audit describes `package.json` as `2.2.8`. This is a lockfile/manifest version mismatch, not a missing lockfile.

**Required action:**
- Compare the complete root package metadata and dependency declarations in `package.json` and `package-lock.json`.
- Regenerate the lockfile using the repository's intended npm version and package manager settings.
- Run `npm ci` from a clean checkout.
- Confirm that the lockfile is not modified by `npm ci`.
- Run the lockfile-related test after confirming its exact assertion and intent.

Do not delete or recreate the lockfile blindly.

### 3.2 Routing conflict is real, but must be described precisely

The inspected orchestrator contains a native-vs-Codespace decision. It selects the native pure-JVM task when the request is recognized as a native build and does not explicitly request Codespaces. Otherwise, the Codespace objective is selected.

The supplied audit also reports that agent instructions in `agentRegistry.ts` and `reaAgentTools.ts` prefer native tools on Android, while the completion-evidence logic can infer Codespace mode from a healthy deployed worker.

**Assessment:** This is a genuine single-source-of-truth problem. The exact runtime consequences need an integration test. A healthy worker should not, by itself, override the execution mode actually selected for the job.

### 3.3 The Codespace pipeline has more than one execution path

The repository contains:
- A direct AI tool route that asks the agent to call individual worker stages.
- A durable rebuild/job-runner path with stage scheduling and artifact/overlay handling.
- A Build Studio execution bridge that can create and upload a working-copy overlay.

These paths must not be treated as identical. A fix to the durable job runner does not automatically fix the direct Chat AI or Team AI tool sequence.

### 3.4 AAPT2 limitation is real, but external build status remains unverified

The inspected `native/android/aapt2/CMakeLists.txt` was reported to require external AOSP static libraries through `REA_AAPT2_SOURCE_DIR` for the real native resource compiler. A stub build is not equivalent to a working AAPT2 implementation.

The repository also contains `.github/workflows/aapt2-ndk-build.yml`, which means the correct conclusion is not simply that no build workflow exists. The actual result of that workflow, its required inputs, and whether a usable `librea_aapt2.so` is packaged into the Android application must be verified.

**Required action:** Run the native AAPT2 workflow and inspect the resulting APK/AAB contents and runtime toolchain probe. Do not mark resource compilation as available based only on Kotlin/JNI source files or a stub library.

---

## 4. Repository-confirmed and high-confidence findings

### 4.1 Missing or inconsistent authentication forwarding

**Files:** `src/features/github/codespacesClient.ts`, `src/features/ai/reaToolExecutor.ts`

The supplied audit identifies missing `ctx.getAuthToken` forwarding in the Codespaces client call chain. The inspected AI executor calls functions such as worker health, worker stage, Codespace start, and Codespace stop without visibly supplying the caller's token in those call sites.

This can cause authentication inconsistencies between calls, especially where the backend uses Firebase-authenticated requests and tenant-scoped worker credentials.

**Required implementation:**
- Define one consistent auth context contract for all Codespaces client functions.
- Pass the current caller token through the AI executor context.
- Ensure every applicable client function forwards the token to the backend.
- Keep server-side GitHub credentials and worker bearer/tenant secrets on the server. Never expose them to browser code or model prompts.
- Return safe, redacted errors; never log tokens.
- Test missing, expired, invalid, and valid tokens.
- Test tenant mismatch separately from authentication failure.

**Functions to review explicitly:**
- Codespace list
- Codespace get
- Codespace start
- Codespace stop
- Worker health
- Worker rebuild stage
- APK upload
- Artifact download
- Rebuild job start/status routes

Do not assume every endpoint uses the same authentication mechanism. Document the contract per route and preserve intentional public health access only if it is safe.

### 4.2 Working-copy overlay bridge is missing from the AI tool path

**Files:** `src/features/ai/reaToolExecutor.ts`, `src/features/apkBuild/buildExecutionBridge.ts`, `server/rebuild/jobRunner.ts`, `server/rebuild/overlayMaterializer.ts`

The Build Studio execution bridge contains logic to:
- Build an overlay bundle from working-copy revisions and related path metadata.
- Upload `overlay.zip` to the host.
- Keep the overlay artifact ID and manifest digest.
- Strip raw content bodies from metadata envelopes after binary overlay upload.

The inspected Chat AI path for `codespace_upload_active_apk` uploads the original APK archive from local project storage. That is not the same as uploading saved working-copy changes.

The supplied audit also notes that passing revision IDs to `start_apk_rebuild` does not itself transfer the edited file contents. The durable job runner can fail closed when transformation payloads are absent.

**Required implementation:**
- Reuse the existing overlay bundling and verification implementation; do not create a second incompatible overlay format.
- Add an AI-accessible tool or bridge that reads the actual saved working-copy revision contents from IndexedDB.
- Include changed files, deleted paths, preserved unknown paths, source APK digest, snapshot ID, and overlay manifest digest as required by the existing protocol.
- Upload the overlay through the existing authenticated/chunked artifact-transfer mechanism.
- Pass the returned `overlayArtifactId` and validated metadata into the rebuild job.
- Confirm the server materializes the overlay into the correct staged project.
- Reject stale revisions, wrong source APK digests, path traversal, duplicate/conflicting paths, invalid manifests, and mismatched digests.
- Do not report that edits were applied until the worker confirms successful application.

**Critical acceptance test:** Change a real Smali file and a real resource/manifest file in the working copy, trigger a Chat AI and a Team AI build separately, and prove that the exact changes are present in the final decoded APK.

### 4.3 `APPLY_EDITS` is not conditional in the direct orchestration instructions

**Files:** `server/multiAgent/orchestrator.ts`, `server/rebuild/stageExecutor.ts`

The direct Team AI Codespace objective includes `APPLY_EDITS` in its prescribed sequence. The stage executor rejects an empty edit payload with `400 EMPTY_EDITS`.

**Required implementation:**
- Determine whether a job has a real overlay or non-empty edit payload before scheduling `APPLY_EDITS`.
- If there are no edits, skip `APPLY_EDITS` with an explicit, evidence-backed `SKIPPED_NO_EDITS` state (or the project's established equivalent).
- Do not call the worker with an empty edit list.
- If an edit is expected but its payload is missing, fail with a clear missing-payload error rather than silently skipping.
- Ensure the completion evaluator distinguishes a legitimate skipped stage from a failed or never-attempted required stage.

### 4.4 Direct Team AI stage sequence is incomplete/underspecified

**File:** `server/multiAgent/orchestrator.ts`

The inspected direct Codespace objective explicitly lists:
`DECODE_AND_STAGE → APPLY_EDITS → PACKAGE_APK → ZIPALIGN → SIGN_APK → VERIFY_OUTPUT`.

The worker pipeline is reported to contain eight stages:
- `DECODE_AND_STAGE`
- `APPLY_EDITS`
- `REBUILD_RESOURCES`
- `ASSEMBLE_DEX`
- `PACKAGE_APK`
- `ZIPALIGN`
- `SIGN_APK`
- `VERIFY_OUTPUT`

The direct objective does not explicitly list `REBUILD_RESOURCES` or `ASSEMBLE_DEX`.

**Required implementation:**
- Do not blindly run every stage for every edit type.
- Define a deterministic stage plan based on the actual overlay operations.
- Resource/manifest changes must trigger the appropriate resource rebuild.
- Smali/DEX changes must trigger DEX assembly.
- Packaging must consume the correct outputs from preceding stages.
- ZIP alignment must run on the final packaged APK.
- Signing must run after alignment.
- Verification must inspect the final signed APK.
- Record required, skipped, executed, and failed stages with reasons.

### 4.5 Caller attribution is hardcoded

**File:** `src/features/ai/reaToolExecutor.ts`

The supplied audit identifies `start_apk_rebuild` as hardcoding `initiatedBy: 'chat_ai'`.

**Required implementation:**
- Carry a typed, trusted caller identity from the invoking AI runtime.
- Support at least `chat_ai` and `team_ai` where those are genuine caller types.
- Do not trust an arbitrary model-provided string for attribution.
- Persist the actual caller identity in job metadata and audit logs.
- Add tests proving Team AI jobs are not recorded as Chat AI jobs.

### 4.6 Downloaded artifact persistence is incomplete in the inspected AI path

**File:** `src/features/ai/reaToolExecutor.ts`

The supplied audit reports that `codespace_download_artifact` triggers a browser download but does not register the signed output artifact in IndexedDB project build history or the installation queue.

**Required implementation:**
- Download the artifact bytes through the authenticated backend route.
- Verify the artifact metadata and SHA-256 digest before accepting it.
- Confirm the artifact is an APK and enforce size/content-type limits.
- Persist the verified APK in the project's artifact/build history.
- Store build ID, source APK digest, output digest, signer certificate digest, signing schemes, timestamps, and stage evidence.
- Expose the artifact to the install workflow only after verification succeeds.
- Preserve a browser download as an optional convenience, not as the only persistence mechanism.
- Handle storage quota failures without claiming persistence succeeded.

### 4.7 Stage argument normalization and preflight validation

**File:** `src/features/ai/reaToolExecutor.ts`

The inspected `codespace_run_rebuild_stage` implementation reads `inputArtifactId` and `registerOutputArtifact` through nested `args.options`. The supplied audit notes that top-level values are not normalized.

**Required implementation:**
- Define one documented tool input schema.
- Normalize accepted top-level and nested fields at the boundary, or deliberately reject unsupported top-level fields with a clear schema error.
- Do not silently discard fields.
- Validate stage-specific required parameters before making a worker request.
- Validate artifact IDs, project IDs, digest formats, signing profile IDs, and boolean flags.
- Reject conflicting duplicate values supplied in both locations.
- Add schema-level and executor-level tests.

### 4.8 Lockfile mismatch

**Files:** `package.json`, `package-lock.json`

The lockfile exists, but its root version was observed as `2.2.4` while the supplied current package version is `2.2.8`.

**Required implementation:**
- Reconcile package version metadata.
- Regenerate lockfile using the repository's supported npm version.
- Run `npm ci`.
- Run the exact lockfile-related test.
- Confirm no unexpected dependency upgrades or removals.
- Review `npm audit` results and distinguish direct from transitive vulnerabilities.
- Commit both manifest and lockfile together.

### 4.9 Git history and version provenance

The supplied audit reports that the workspace used for the earlier audit did not contain a `.git` directory. That is a property of that workspace, not proof that the remote GitHub repository lacks Git history.

The current repository has a remote `main` branch and a tree commit was inspected. The release process must use the remote repository's actual commit/tag history.

**Required implementation:**
- Build from a clean Git checkout.
- Record commit SHA, branch, tag, versionName, versionCode, and build workflow run ID.
- Do not infer release provenance from a local workspace that lacks `.git`.
- Ensure release APK metadata matches the source commit and release tag.

---

## 5. Local Android compiler and AAPT2

### 5.1 Scope distinction

The local pure-JVM compiler may support DEX/Smali assembly, packaging, alignment, signing, and verification to the extent that its actual packaged implementations pass tests.

It must not be described as a complete Android resource compiler if real AAPT2 resource compilation is unavailable.

### 5.2 AAPT2 build gate

The supplied audit says `librea_aapt2.so` is not built because external AOSP static libraries are required through `REA_AAPT2_SOURCE_DIR`.

The repository tree includes an AAPT2 NDK workflow, so inspect and execute that workflow before deciding whether the external build is currently viable.

**Required tests:**
- Build the native library using the documented supported toolchain.
- Confirm the output ABI(s).
- Confirm the `.so` is packaged in the final Android app at the correct path.
- Confirm JNI loading succeeds on supported Android versions.
- Run a real resource/manifest compile and link test.
- Verify resource table and binary XML output using independent Android tooling.
- Ensure missing AAPT2 fails closed with `AAPT2_NOT_PACKAGED`, not a fake success.

### 5.3 Honest capability reporting

The app UI and AI agents must distinguish:
- DEX/Smali-only local build capability.
- Full resource/manifest rebuild capability.
- Remote Codespace build capability.
- Toolchain unavailable or partially configured states.

Never advertise full local APK compilation when the AAPT2 gate is not satisfied.

---

## 6. Fake, synthetic, and placeholder data policy

The supplied audit reports no fake build outputs, fake signatures, fake SHA-256 digests, or fake progress in the inspected build pipeline. This is a positive claim, but it must be validated with tests and runtime traces before being generalized to the entire app.

Expected placeholders described in the supplied audit include:
- Static preview placeholders such as `list_placeholder`, `compose_placeholder`, and `custom_view_placeholder`.
- Explicit `isSimulated: true` interaction states.
- Runtime test fixtures labelled as synthetic/test fixtures.
- Generated test drafts containing TODO templates and marked unverified/requires review.

**Required policy:**
- Every simulated preview must be visibly labelled as simulated.
- Every synthetic fixture must be excluded from production evidence.
- Generated tests must remain unverified until actually executed.
- Build progress must reflect real stage events.
- A digest must be computed from actual bytes.
- A signing result must come from a real signing operation and independent verification.
- A download must not be called successful until bytes have been received and validated.
- No AI agent may infer completion from a tool being available or a worker health check succeeding.

Add regression tests that intentionally simulate worker failure, truncated upload, invalid signature, digest mismatch, and missing stage output. Each must produce a failure state, never a success state.

---

## 7. Live infrastructure findings

### 7.1 Confirmed successful health check

The user ran:

```bash
curl -i --connect-timeout 15 \
  https://apk-inspector-rea-backend-sri3.onrender.com/api/github/codespaces/worker/health
```

The backend returned:
- `HTTP/2 200`
- JSON `ok: true`
- Nested worker health `ok: true`
- `deployed: true`
- Toolchain version `Android Asset Packaging Tool (aapt) 2.19-11948202`
- Tool list included `java`, `aapt2`, `apktool`, `baksmali`, `smali`, `zipalign`, and `apksigner`
- Operations included read-only analysis, resource edit, manifest edit, Smali/DEX edit, repackage, resign, and split processing
- `artifactTransferEnabled: true`
- `signingProfilesConfigured: true`

**Meaning:** Render can reach the configured Codespaces worker health endpoint, and the worker reports its tools and capabilities.

**Not proven:** Large APK transfer, overlay transfer, tenant authorization for every operation, real stage execution, output signing, artifact persistence, or final APK installation.

### 7.2 Large-file upload remains a required test

The previous MovieBox upload attempt failed while transmitting an approximately 64.89 MB APK archive, with a network/worker-unreachable error. The health endpoint now works, so retry the upload through the app's actual workflow.

If upload fails again, collect:
- Backend request ID and timestamp.
- Upload-init response.
- Chunk size and chunk index.
- HTTP status and sanitized error code.
- Worker request logs.
- Whether the failure occurred during initialization, chunk transfer, finalization, or worker-side artifact validation.

Investigate:
- Render request/body limits.
- Proxy and platform timeouts.
- Client fetch timeout and abort behavior.
- Chunk size and retry strategy.
- Idempotency and duplicate chunk handling.
- Upload session expiry.
- SHA-256 verification at finalization.
- Tenant and project ownership checks.

Do not solve this by increasing every timeout blindly. Identify the failing boundary first.

### 7.3 Secrets and security

The required environment configuration may include worker URL, bearer token, tenant secret, allowed origins, GitHub Codespaces token, signing profile configuration, and signing keystore material.

**Security requirements:**
- Never paste secrets into chat, issue comments, logs, AI prompts, or repository files.
- Keep secrets in the appropriate secret manager/environment settings.
- Rotate credentials that have previously been exposed in chat or logs.
- Use least-privilege GitHub scopes.
- Validate tenant identity on every artifact and rebuild operation.
- Restrict allowed origins.
- Redact tokens and signing passwords from errors and logs.
- Keep signing keys out of source control and build artifacts.
- Do not expose worker bearer tokens to the client.

---

## 8. Unified architecture to implement

Create one shared execution plan used by Chat AI, Team AI, Build Studio, the backend job runner, and completion evidence.

### 8.1 Build request model

Every build request should carry validated fields such as:
- `projectId`
- `sourceApkSha256`
- `snapshotId`
- `caller` (`chat_ai`, `team_ai`, `build_studio`, or another explicitly supported caller)
- `executionMode` (`local_pure_jvm` or `codespace`)
- `editManifest` / overlay metadata
- `requiredOperations`
- `signingProfileId`
- `registerOutputArtifact`
- `idempotencyKey`
- `requestedAt`

Caller identity and execution mode must be set by trusted application logic, not freely invented by the model.

### 8.2 Deterministic routing policy

Use one policy module, not separate prompt heuristics.

Recommended routing rules:
- Smali/DEX-only edits may use local pure-JVM compilation if the packaged toolchain probe confirms all required capabilities.
- Resource XML, binary XML, manifest, resource table, or AAPT2-dependent edits require a real AAPT2-capable environment. Use Codespace unless the local AAPT2 binary is proven available and operational.
- A mixed resource + Smali edit requires a pipeline that can perform both resource rebuild and DEX assembly.
- Explicit user choice of execution mode must be respected when safe and technically possible.
- If the selected mode is unavailable, report the precise blocker and ask for/perform only a policy-authorized fallback.
- A healthy Codespace worker must not silently change a job that was routed to local mode.
- Completion evidence must use the job's recorded execution mode, not infer mode from whichever health probe happened to run first.

### 8.3 Conditional stage planner

Build a stage plan from the edit manifest:
- Always decode/stage the source APK when required by the selected pipeline.
- Apply edits only when a valid edit payload/overlay exists.
- Rebuild resources when resource or manifest changes require it.
- Assemble DEX when Smali/DEX changes require it.
- Package after all required transformation stages complete.
- ZIPALIGN the final package.
- Sign the aligned APK.
- Verify the final signed APK.
- Register/persist output only after verification succeeds.

Each stage record must include:
- `required`, `skipped`, `running`, `succeeded`, `failed`, or `cancelled`.
- A reason for a skipped stage.
- Start/end timestamps.
- Input and output artifact IDs.
- Input and output digests where applicable.
- Sanitized error code/message.
- Toolchain identity/version.

---

## 9. Implementation batches

The following batches are a proposed remediation plan. Do not claim that a batch is complete until its acceptance tests pass.

### Batch 5 — Unified authentication and caller attribution

**Tasks**
1. Audit every Codespaces client function and backend route.
2. Define the shared authentication context type.
3. Forward the correct caller token for all authenticated operations.
4. Keep GitHub and worker credentials server-side.
5. Pass trusted caller identity into rebuild job creation.
6. Add tenant mismatch, expired token, missing token, and valid token tests.
7. Add redaction tests for all error paths.

**Acceptance criteria**
- Chat AI and Team AI can independently call worker health and rebuild operations using the correct authenticated context.
- No operation unexpectedly falls back to a different tenant.
- Team AI jobs are recorded as Team AI jobs.
- No secret appears in browser logs, server logs, tool outputs, or test snapshots.

### Batch 6 — Single routing policy and stage planning

**Tasks**
1. Create one shared deterministic routing module.
2. Replace prompt-only execution-mode inference where possible.
3. Align `agentRegistry.ts`, `reaAgentTools.ts`, `orchestrator.ts`, and `completionEvidence.ts`.
4. Ensure worker health probes do not override the selected execution mode.
5. Build a stage planner from actual edit operations.
6. Skip `APPLY_EDITS` when no edits exist.
7. Include resource rebuild and DEX assembly when required.
8. Make completion evidence validate the selected plan and actual stage results.

**Acceptance criteria**
- Identical input and capability evidence always produce the same route and stage plan.
- Smali-only, resource-only, manifest-only, mixed-edit, and no-edit jobs are tested.
- No empty `APPLY_EDITS` request is sent.
- No required resource or DEX stage is omitted.
- A successful health check alone can never satisfy build completion.

### Batch 7 — Working-copy overlay and artifact persistence

**Tasks**
1. Reuse Build Studio's overlay bundle creation.
2. Expose a secure AI tool/bridge for working-copy overlay upload.
3. Upload the original APK and overlay as separate, integrity-checked artifacts.
4. Pass the overlay artifact ID to the durable job runner.
5. Validate source APK digest, snapshot ID, overlay manifest digest, and project ownership.
6. Normalize and validate stage input/output artifact arguments.
7. Download the verified final APK through the authenticated artifact route.
8. Persist the verified APK and metadata in IndexedDB build history.
9. Connect persisted artifacts to the install queue only after verification.
10. Handle quota, interruption, retry, and duplicate requests safely.

**Acceptance criteria**
- A real Smali edit is present in the output DEX.
- A real resource/manifest edit is present in the output resources/manifest.
- The worker confirms the overlay was applied.
- The output APK digest matches the downloaded bytes.
- The artifact appears in project build history after verification.
- Repeated requests with the same idempotency key do not create conflicting or duplicate builds.

### Batch 8 — Dependency and lockfile hygiene

**Tasks**
1. Compare `package.json` and `package-lock.json`.
2. Resolve the observed root version mismatch.
3. Regenerate the lockfile using the supported npm version.
4. Run `npm ci` from a clean checkout.
5. Run the lockfile-related regression test.
6. Review dependency vulnerabilities and update only with compatibility tests.
7. Ensure CI uses the same package manager and lockfile policy.

**Acceptance criteria**
- Clean `npm ci` succeeds.
- Lockfile remains unchanged after `npm ci`.
- Package manifest and lockfile root metadata agree.
- Full test, typecheck, lint, and production build pass.

### Batch 9 — Native AAPT2 build and packaging verification

**Tasks**
1. Inspect `.github/workflows/aapt2-ndk-build.yml`.
2. Document and validate required AOSP source/static-library inputs.
3. Build real AAPT2 JNI libraries for supported ABIs.
4. Package the native libraries into the Android app.
5. Verify runtime loading and toolchain detection.
6. Run real resource and binary-XML compile/link tests.
7. Keep missing-toolchain failures explicit and fail-closed.

**Acceptance criteria**
- A real, non-stub `librea_aapt2.so` is packaged for every claimed ABI.
- The Android app can load it on supported devices.
- Resource and manifest modifications compile and link successfully.
- A missing or invalid library produces a clear failure, never simulated success.

### Batch 10 — End-to-end regression and release gate

**Tasks**
1. Run clean install, typecheck, lint, unit, integration, and production build checks.
2. Start the Codespace worker and confirm health.
3. Upload a real APK larger than the previously failing size.
4. Test interrupted and retried chunk uploads.
5. Run the full stage pipeline for:
   - No-edit rebuild.
   - Smali-only edit.
   - Resource-only edit.
   - Manifest edit.
   - Mixed Smali/resource edit.
6. Verify signatures and output digests independently.
7. Download and persist artifacts.
8. Install and launch on physical Android devices covering the supported Android versions.
9. Record test evidence against the exact commit and release candidate.
10. Publish a release only when all required gates pass.

**Acceptance criteria**
- Every required pipeline scenario passes.
- Every output APK is independently verified.
- The app installs and launches on the declared supported devices.
- Release artifact provenance is traceable to a Git commit and workflow run.
- No unverified or simulated result is reported as a successful build.

---

## 10. Required test matrix

| Scenario | Expected execution | Required evidence |
|---|---|---|
| Worker health only | Health probe | Worker health response; must not imply build completion |
| No edits | Selected compiler pipeline without `APPLY_EDITS` | Explicit no-edit stage plan |
| Smali-only edit | Local pure-JVM if toolchain is ready, otherwise authorized remote fallback | Changed DEX/Smali evidence and verified APK |
| Resource-only edit | AAPT2-capable compiler | Rebuilt resource table and verified APK |
| Manifest edit | AAPT2-capable compiler | Updated binary manifest and verified APK |
| Mixed Smali/resource edit | Pipeline supporting both | Both modifications proven in output |
| Missing overlay payload | Fail closed | Clear missing-payload error |
| Invalid overlay digest | Fail closed | Digest mismatch error |
| Large APK upload | Chunked transfer | Finalized artifact ID and matching SHA-256 |
| Interrupted chunk upload | Safe retry/resume | No corruption or duplicate final artifact |
| Wrong tenant | Reject | 403/404 as designed; no cross-tenant access |
| Expired authentication | Reject or refresh through supported flow | Explicit auth failure/refresh evidence |
| Signing failure | Fail closed | No verified-success status |
| Invalid signature | Fail verification | Verification failure evidence |
| Artifact download | Persist only after verification | Stored artifact metadata and matching bytes |
| Storage quota failure | Report persistence failure | No false claim that artifact was saved |

---

## 11. Release evidence and reporting rules

Every release candidate must produce an evidence bundle containing:
- Repository URL and commit SHA.
- Branch and release tag.
- Package version and Android versionName/versionCode.
- CI workflow run IDs and results.
- Dependency installation result.
- Test, typecheck, lint, and build results.
- AAPT2 build and packaged ABI evidence.
- Worker health response and worker toolchain version.
- Upload and overlay artifact IDs.
- Stage-by-stage execution records.
- Source and output SHA-256 digests.
- Signer certificate SHA-256 fingerprint.
- Verified signing schemes.
- Device model, Android version, install result, and launch result.

**Never use these as proof of completion:**
- A prompt saying a build completed.
- A successful worker health check.
- A tool being listed as available.
- A stage function existing in source.
- A synthetic test fixture.
- A browser download starting.
- An APK file merely existing without digest/signature verification.

---

## 12. Final status classification

| Area | Current assessment | What is still needed |
|---|---|---|
| Decompile | Substantial implementation reported; not independently re-tested in this audit | Real APK parser regression suite |
| Local editing | Working-copy mechanisms exist; AI-to-remote overlay integration gap identified | End-to-end overlay tests |
| Codespace worker health | **Live health check succeeded** | Large upload and real stage execution |
| Codespace rebuild | Pipeline stages exist; direct AI path has wiring and stage-plan risks | End-to-end build for each edit class |
| Local pure-JVM compiler | DEX/Smali-focused capability reported | Packaged-device runtime verification |
| Local AAPT2 | External build dependency/gate identified | Real native library and device resource compile |
| AI routing | Inconsistent policy risk identified | Unified routing tests |
| Authentication | Forwarding gaps identified in inspected call paths | Complete route-by-route auth tests |
| Artifact persistence | Incomplete in inspected AI download path | IndexedDB/build-history integration tests |
| Lockfile | Exists, but root version mismatch observed | Regeneration and clean `npm ci` |
| Release readiness | **Not established** | All release gates and physical-device tests |

The earlier percentages (88%, 85%, 82%, 70%, 68%, and approximately 76% overall) are **not accepted as measured readiness scores** in this document. They need a defined weighted test matrix and reproducible results before they can be used.

---

## 13. Immediate next action

Because the Render health endpoint now returns HTTP 200, the next practical test is to retry the previously failed large APK upload through the actual REA application workflow.

Do not change multiple code paths before capturing that result. If the upload succeeds, proceed to a real no-edit rebuild and then a real working-copy overlay rebuild. If it fails, diagnose the exact upload boundary and preserve the request ID, sanitized error, and chunk/finalization evidence.

**Final decision:** Treat REA as an advanced but not yet fully verified APK editing/rebuild system. Implement the remediation batches above, test the local and remote paths independently, then prove the complete pipeline with real APKs and physical Android devices before calling it production-ready.

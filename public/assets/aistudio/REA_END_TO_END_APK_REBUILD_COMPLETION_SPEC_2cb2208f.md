# REA --- End-to-End APK Rebuild Completion & Integration Specification

**Target repository:** `Shubham312600/REA`\
**Audit baseline:** `main` at
`fb4f058f7df8cbe8d8ede60430e642074df40294`\
**Version at audit:** `2.1.25`\
**Document purpose:** Implementation-ready plan to close the remaining
integration, reliability, verification, and delivery gaps in REA's APK
rebuild workflow.

> Before implementation, fetch the latest `main` commit and reconcile
> this document with newer changes. The baseline below is the state
> examined in the audit, not a claim about the repository's current
> state.

## 1. Executive verdict

REA contains substantial foundations: canonical build-input manifests,
overlay materialization, tenant assertions, a canonical stage graph, a
decompilation completeness ledger, split-APK structures, expanded
verification, shared Chat AI/Team AI rebuild tools, and a host rebuild
worker.

It is **not yet proven as a complete end-to-end production workflow**.
The remaining work is primarily integration and reliability---not adding
more agents or unrelated features.

The priority order is:

1.  Connect shared AI rebuild jobs to real worker execution.
2.  Fix the Docker worker runtime dependency failure (`fflate`).
3.  Replace temporary-file job persistence with durable shared storage.
4.  Make stage outputs actual downstream inputs.
5.  Complete verified APK artifact registration and byte delivery.
6.  Prove signing, split APK handling, recovery, tenant isolation and
    Android runtime behavior.

A source file, API endpoint, tool definition, or successful release of
REA itself is not proof that arbitrary imported APKs can be rebuilt.

## 2. Non-negotiable rules

-   Preserve the five permanent core agents and their IDs: `lead`,
    `developer`, `reviewer`, `research`, and `testing`.
-   Do not add a sixth permanent core agent to solve these problems. Use
    existing agents and dynamically assigned specialists.
-   Chat AI and Team AI must use the same authoritative build service,
    state, worker execution and artifact registry.
-   Never report a job as running until a worker confirms it started.
-   Never report a build as complete until required packaging and
    independent verification have passed.
-   Never claim a stage artifact was consumed based only on metadata or
    a supplied path.
-   Keep signing secrets out of prompts, logs, browser storage and
    ordinary API responses.
-   Enforce tenant ownership on every job, report, log, retry, cancel
    and artifact operation.
-   Keep the original APK untouched; use isolated working copies and
    immutable input snapshots.
-   Do not fabricate tool results or silently fall back when a required
    toolchain is unavailable.
-   Clearly distinguish source implementation, CI evidence, deployed
    runtime evidence, emulator tests and physical-device tests.

## 3. P0 --- Wire shared rebuild jobs to real worker execution

### 3.1 Problem identified

The shared rebuild service supports an `onStartWorkerJob` callback, but
the audited server initialization did not pass a demonstrated production
dispatch adapter. The audit also did not find a reliable production path
that records worker progress through `recordApkRebuildProgress()`.

Consequently, an AI tool may create a `QUEUED` job record without
actually starting a Codespaces/host worker.

### 3.2 Required architecture

``` text
Chat AI / Team AI
       |
       v
Shared APK Rebuild API
       |
       v
Tenant and permission validation
       |
       v
Persist job + immutable input manifest
       |
       v
Durable dispatch/outbox record
       |
       v
Worker dispatcher
       |
       v
Codespaces / host rebuild worker
       |
       +---- authenticated stage events ---> Job state store
       |
       +---- output artifacts -------------> Artifact registry
       |
       v
Independent verifier
       |
       v
Completed / Failed / Needs Attention
       |
       v
Authorized APK download
```

### 3.3 Implementation requirements

1.  Inspect the latest `createSharedApkRebuildService()` implementation
    and preserve its public contract where possible.
2.  Provide a production `onStartWorkerJob` adapter during server
    bootstrap.
3.  The adapter must load the persisted job and immutable input
    manifest, revalidate tenant access, resolve the worker profile,
    submit the job, and persist the worker execution ID.
4.  Add a durable outbox record in the same database transaction as job
    creation.
5.  Add a dispatcher that retries pending outbox records safely.
6.  Use idempotency keys so a repeated dispatch cannot launch duplicate
    builds.
7.  Add authenticated worker event ingestion for accepted, started,
    stage-started, stage-progress, stage-completed, stage-failed,
    heartbeat, completed and cancelled events.
8.  Validate each event against the job, attempt, worker execution,
    tenant and allowed state transition.
9.  Reject duplicate and out-of-order events using event IDs or sequence
    numbers.
10. Persist progress centrally; frontend polling must not be the source
    of truth.
11. Implement real worker cancellation, not merely a database status
    change.
12. Retry by creating a new linked attempt. Preserve prior attempt
    evidence.
13. Reconcile stale heartbeats before declaring a job failed.
14. Ensure Chat AI and Team AI use the exact same execution path.

### 3.4 State model

``` text
CREATED -> QUEUED -> DISPATCHING -> WORKER_ACCEPTED -> RUNNING
RUNNING -> VERIFYING -> COMPLETED
RUNNING -> FAILED
RUNNING -> CANCELLING -> CANCELLED
RUNNING -> INTERRUPTED -> RECOVERY_PENDING
RECOVERY_PENDING -> QUEUED (new attempt) or FAILED
```

`COMPLETED` means the worker finished, required artifacts were
registered, and independent verification passed. A packaged but
unverified APK must have a different status.

### 3.5 Acceptance tests

-   Chat AI start dispatches exactly one worker job.
-   Team AI start dispatches exactly one worker job.
-   Both surfaces return the same job ID and state.
-   Duplicate requests do not duplicate worker execution.
-   Authenticated stage events update persisted progress.
-   API restart does not strand a dispatched job.
-   Cancellation reaches the worker.
-   Retry creates a new attempt with retained history.
-   Cross-tenant job access is denied.

## 4. P0 --- Fix Docker worker dependencies

### 4.1 Observed failure

The audited Docker Host Rebuild Worker Smoke Test failed at container
startup:

``` text
Error: Cannot find module 'fflate'
Require stack:
- /app/server/rebuild/overlayMaterializer.ts
- /app/server/rebuild/stageExecutor.ts
- /app/server/rebuild/hostServer.ts
```

The root package manifest included `fflate`, but the worker Docker image
did not install or bundle the runtime dependency needed by the copied
worker code.

### 4.2 Required fix

Inspect `server/rebuild/Dockerfile`, the worker entry point, the package
manager and lockfile, and every runtime import reachable from
`hostServer.ts`.

Use one reproducible packaging strategy:

-   Build from a clean context.
-   Install from the committed lockfile.
-   Include every required runtime dependency in the final image, or
    bundle them explicitly.
-   Do not rely on developer-machine `node_modules`.
-   Pin base image and toolchain versions.
-   Keep build-only dependencies out of the final runtime image where
    practical.
-   Do not use unpinned global installs as a workaround.

### 4.3 Docker smoke test

CI must:

1.  Build the image from a clean checkout.
2.  Start the production worker entry point.
3.  Call readiness/health.
4.  Exercise overlay materialization using a real fixture.
5.  Confirm required runtime modules load.
6.  Confirm invalid input produces a structured error.
7.  Confirm no dependency resolves from a developer-only path.

**Acceptance:** the Docker image builds and starts in CI without
`MODULE_NOT_FOUND`, and the overlay materialization and host-worker
smoke tests pass.

## 5. P0 --- Durable shared job persistence

### 5.1 Problem identified

The audited server used a state path under the OS temporary directory:

``` ts
join(tmpdir(), 'rea-shared-rebuild-jobs.json')
```

Temporary container storage is not a durable multi-replica job database.
It can disappear on replacement/restart and is not necessarily shared by
backend replicas.

### 5.2 Required storage

Extend the existing PostgreSQL/Workforce persistence where suitable.
Avoid a duplicate persistence subsystem if equivalent tables already
exist.

Persist at least:

-   Job, tenant and owner identity.
-   Immutable input manifest and hash.
-   Status and timestamps.
-   Attempt number and execution history.
-   Worker ID and execution ID.
-   Stage state, sequence and checkpoints.
-   Idempotency key.
-   Cancellation request.
-   Verification report reference.
-   Artifact references, hashes, sizes and media types.
-   Sanitized error codes and audit events.

Suggested logical entities (adapt to existing schema rather than
duplicating it):

  Entity                          Responsibility
  ------------------------------- ---------------------------------
  `apk_rebuild_jobs`              Authoritative job and ownership
  `apk_rebuild_attempts`          Each worker execution/retry
  `apk_rebuild_stage_events`      Ordered stage progress
  `apk_rebuild_dispatch_outbox`   Reliable dispatch/retry
  `apk_rebuild_artifacts`         Output metadata and ownership
  `apk_rebuild_idempotency`       Deduplicate start requests
  `apk_rebuild_audit_events`      Sensitive operation history

### 5.3 Persistence and recovery rules

-   Insert the job and outbox event transactionally.
-   Enforce tenant-scoped idempotency with database constraints.
-   Use transactions, row locking or optimistic concurrency for state
    transitions.
-   Store large APKs in durable object/artifact storage, not database
    rows.
-   Store durable object references and metadata in PostgreSQL.
-   Make event ingestion idempotent.
-   Add indexes for tenant/job lookup, scheduler queries and artifact
    lookup.
-   Define retention rules without deleting referenced artifacts.
-   Support multiple API replicas consistently.

On startup and periodically, reconcile jobs in dispatching/running
states, inspect worker status, recover safe dispatches, restore
checkpoints, and mark unrecoverable attempts as interrupted with an
explicit reason.

### 5.4 Acceptance tests

-   Jobs survive API restart and container replacement.
-   Two API replicas return consistent state.
-   Concurrent duplicate requests create one logical job.
-   Crash after DB commit but before dispatch is recovered.
-   Crash after worker submission but before API response does not start
    a duplicate worker.

## 6. P0 --- Correct build-stage artifact handoffs

### 6.1 Problem identified

The audit found that stage outputs were not proven to be consumed by
later stages:

-   `REBUILD_RESOURCES` runs
    `aapt2 compile --dir res -o outputResources`.
-   `PACKAGE_APK` invokes Apktool against the staging directory.
-   The separately compiled resource output was not demonstrably passed
    to final packaging.
-   `ASSEMBLE_DEX` emits DEX output separately, while packaging rebuilds
    from the staging directory rather than explicitly consuming that
    DEX.
-   A field such as `consumedCompiledResources` can be inferred from the
    presence of a supplied path instead of actual consumption.

### 6.2 Required stage contract

Each stage must declare exact input and output artifact types,
tool/version, operation identity, input hashes, output hashes, exit
status and validation result. Every output must be required, optional or
diagnostic-only.

A path in metadata is not proof of consumption.

### 6.3 Implementation

1.  Inspect `canonicalStageGraph.ts`, `stageExecutor.ts`,
    `buildInputManifest.ts` and the actual Apktool/AAPT2/DEX pipeline.
2.  Choose one authoritative packaging strategy.
3.  Remove redundant stages if their outputs are not used, or wire their
    outputs into final packaging.
4.  If Apktool is authoritative for DEX/resources, document that and do
    not claim separate AAPT2/DEX artifacts are part of the final APK
    unless they are.
5.  If AAPT2 output is required, use a supported packaging path that
    consumes it.
6.  If DEX is assembled separately, inject the exact DEX files into
    final packaging and verify their presence.
7.  Use immutable stage output directories and artifact references
    rather than ambiguous host paths.
8.  Validate required inputs and hashes before each stage.
9.  Validate output existence, size and hash after each stage.
10. Isolate retries and make them deterministic.
11. Generate a final packaging manifest listing exactly which stage
    outputs were included.

### 6.4 Final APK checks

Inspect actual final APK bytes and validate:

-   Package/application ID and version metadata.
-   DEX file list and hashes.
-   Resource table and expected resource entries.
-   Manifest changes.
-   Native library entries and ABI directories.
-   Assets and intended file changes.
-   Signing certificate identity.
-   ZIP integrity.
-   Expected changes and unexpected/missing files.

Do not demand byte-identical output for every original file; rebuilding
can legitimately alter binary layout. Validate semantic expectations and
the intended change set.

### 6.5 Acceptance tests

-   Changed Smali method is present in final DEX.
-   Changed resource is present in final APK.
-   Changed manifest attribute is present in final APK.
-   Missing or corrupted stage output fails the build.
-   Final report identifies actual stage outputs consumed.
-   No stage claims success when its required output was not used.

## 7. P0 --- Artifact registration and actual APK download

### 7.1 Problem identified

The audited shared download action returned artifact reference/metadata;
a complete byte-delivery flow from the shared AI job was not
demonstrated. Existing Codespaces artifact download functionality was
separate.

### 7.2 Required flow

``` text
Worker produces APK
  -> uploads artifact
  -> artifact registry stores object reference
  -> server checks size, media type and SHA-256
  -> independent verifier inspects actual bytes
  -> verification report is persisted
  -> job becomes COMPLETED only when required checks pass
  -> authorized download is issued
  -> client streams APK bytes
  -> client verifies size and SHA-256
  -> client atomically saves APK
```

### 7.3 Artifact record

Store artifact ID, job/attempt ID, tenant/owner, role, storage
reference, file name, media type, byte size, SHA-256, timestamp,
verification status, signing status/fingerprint and expiry/retention
status.

Never trust an arbitrary client-supplied filesystem path.

### 7.4 Authorization and download

Before every download: - Authenticate the requester. - Check tenant
membership and job/artifact permissions. - Confirm artifact belongs to
the job and attempt. - Check expiry/revocation and required verification
status. - Issue a short-lived scoped URL or stream through an
authenticated endpoint. - Never expose permanent object-store
credentials or public storage URLs.

Client behavior: - Download to a temporary file. - Stream data; do not
load large APKs entirely into memory. - Enforce size/storage limits. -
Compute SHA-256 while downloading. - Compare byte count and hash to the
server record. - Atomically rename only after validation. - Delete
partial output if validation fails. - Show file name, size, checksum and
verification summary. - Provide a real Android save/share/open action.

### 7.5 Acceptance tests

-   Completed shared job exposes the actual APK.
-   Downloaded bytes match server hash and size.
-   Cross-tenant download is denied.
-   Unverified artifact is not presented as verified.
-   Expired/revoked artifact is denied.
-   Interrupted download does not leave a misleading final file.
-   Chat AI and Team AI show the same artifact/report.

## 8. P1 --- Signing profiles and compatibility

Support explicitly selected unsigned and signed output modes. Never
silently sign with REA's own release key or a shared developer key.

Security requirements: - Store keystores in an approved encrypted secret
store. - Keep passwords/key bytes out of prompts, logs, browser storage
and normal DB/API responses. - Use per-user/per-tenant profiles with
explicit access control. - Resolve secrets only inside the trusted
signing worker. - Support rotation and revocation. - Remove temporary
key material after use.

Verification: - Verify APK signature with Android signing tools. -
Record certificate SHA-256 fingerprint. - Confirm signer matches
selected profile. - Confirm supported signature schemes. - Explain that
updating an installed app requires compatible package identity and
signing certificate.

Acceptance: - Unsigned output is clearly labelled. - Signed output uses
only the selected profile. - Wrong password/invalid keystore fails
without secret leakage. - Signature mismatch is detected. - No signing
secret appears in logs or AI tool output.

## 9. P1 --- Split APK and App Bundle correctness

Distinguish single APK, base/configuration/feature split APK sets, and
`.aab` files. An `.aab` is not an APK and is not directly installable.

Required workflow: 1. Detect and validate input format. 2. Identify base
and related splits. 3. Record package/version, split names, ABI,
density, locale and feature relationships where available. 4. Reject
incomplete or inconsistent sets. 5. Preserve split relationships through
supported processing. 6. Rebuild using a documented compatible pipeline.
7. Verify all outputs and shared package/version identity. 8. Deliver
the complete set with a manifest and installation instructions. 9. Fail
honestly if the set cannot be rebuilt.

Acceptance: - Valid split sets are detected. - Missing or mismatched
splits are rejected. - Output set contains expected components. -
Installation test uses the complete set. - UI clearly labels and
delivers all outputs.

## 10. P1 --- Toolchain integrity and reproducibility

The audit found Smali/baksmali checksum arguments empty by default. Pin
exact versions and verify SHA-256 before execution.

-   Fail closed if required checksums are absent or wrong.
-   Pin worker base image and dependencies.
-   Avoid mutable `latest` downloads.
-   Record tool versions, image digest, commands, input hashes and
    output hashes.
-   Isolate workspaces and use deterministic ordering/timestamps where
    supported.
-   Where byte-identical reproducibility is not possible, compare
    semantic contents and explain why.

Acceptance: - Missing/wrong checksum fails before tool execution. -
Build report lists toolchain versions. - Repeat builds are reproducible
or explainably equivalent.

## 11. P1 --- Resource compilation and native bridge

The audited `ReaApkBuilderPlugin.kt::compileResources()` path remained
gated. The host AAPT2 route existed, but its end-to-end integration
needed proof.

-   Distinguish local-device compilation from remote host compilation.
-   If local compilation is unavailable, route to host worker and label
    it remote.
-   Validate AAPT2 compatibility.
-   Capture structured diagnostics.
-   Do not silently switch compilers.
-   Keep UI capability status synchronized with actual runtime
    capability.

Acceptance: - Resource changes compile through the supported route. -
Compiled resource is included in final APK. - Malformed resource
produces a useful diagnostic. - UI never claims unavailable local
compilation.

## 12. P1 --- Independent verification and evidence levels

Verification must inspect final artifact bytes, not trust worker claims.

  -----------------------------------------------------------------------
  Evidence level          Proves                  Does not prove
  ----------------------- ----------------------- -----------------------
  Input validation        Archive/manifest is     App can rebuild
                          structurally acceptable 

  Stage verification      Required stage outputs  Final APK contains them
                          exist and match hashes  

  APK structural          APK archive and         App launches
  verification            expected contents are   
                          valid                   

  Signature verification  Signature is valid and  Existing install can be
                          signer identified       updated

  Install verification    APK installs in a       Every feature works
                          defined environment     

  Runtime smoke test      Selected flows execute  All behavior is correct

  Feature regression test Tested changes behave   Untested behavior is
                          as expected             correct
  -----------------------------------------------------------------------

Required checks include ZIP integrity, manifest/package identity,
DEX/resources, intended modifications, signing status,
expected-vs-actual output manifest and a machine-readable/human-readable
report.

Use honest statuses such as: - `BUILD_SUCCEEDED_NOT_VERIFIED` -
`VERIFICATION_PASSED` - `VERIFICATION_FAILED` - `INSTALL_TEST_PASSED` -
`RUNTIME_SMOKE_TEST_PASSED` - `FEATURE_TESTS_PASSED`

Do not collapse these into one generic success state.

## 13. P1 --- Emulator and physical-device validation

Add an automated Android validation lane using a supported emulator or
device farm.

1.  Install the rebuilt APK or complete split set.
2.  Capture package manager result.
3.  Launch the main activity.
4.  Capture startup logs and fatal exceptions.
5.  Run defined smoke tests.
6.  Capture useful screenshots/test artifacts.
7.  Reset/uninstall between isolated runs.
8.  Attach evidence to the rebuild job.

Report Android API level, ABI, emulator image and test scope. A single
emulator does not prove universal compatibility. Mark hardware, Google
services, credentials, permissions and other untestable dependencies.

Acceptance: - Known-good fixture installs and launches. - Deliberately
broken fixture is detected. - Report identifies environment and tested
flows. - Runtime failure does not erase a successfully produced APK; it
changes the evidence/status.

## 14. P0 --- Tenant isolation and security

Tenant assertion support must be enforced on every route and artifact
operation.

-   Derive tenant identity from authenticated server-side identity.
-   Check membership/permissions for status, report, logs, retry, cancel
    and download.
-   Authenticate worker callbacks and bind them to the correct
    execution.
-   Use short-lived scoped worker credentials and rotation.
-   Rate-limit expensive jobs.
-   Enforce file size, archive-entry, decompressed-size and
    processing-time limits.
-   Prevent path traversal and unsafe symlink extraction.
-   Process untrusted APKs in isolated least-privilege workers.
-   Restrict worker network access where practical.
-   Sanitize logs and diagnostics.
-   Audit sensitive operations.

Adversarial tests must prove: - Tenant A cannot read, cancel, retry or
download Tenant B's job/artifacts. - Forged or stale worker events are
rejected. - Archive traversal and resource-exhaustion attacks are
blocked. - Signing secrets never appear in logs or tool responses.

## 15. P2 --- Decompilation completeness and limitations

Connect the completeness ledger to actual per-file results. Report
decoded, partial, unsupported and uninspected components; native
libraries; detectable encrypted/protected/dynamic loading indicators;
and files needing manual review.

Clearly explain: - Decompiled Java-like output is reconstructed
pseudocode, not original source. - Native `.so` files generally cannot
be restored to original C/C++ source. - Obfuscation can obscure names
and control flow. - Encrypted or dynamically downloaded code may not be
present in the APK. - Backend behavior and secrets are not recoverable
merely by decompiling the client. - Successful decoding does not prove
all behavior was recovered.

Acceptance: ledger reflects actual results, failed files have safe
reasons, agents receive the ledger before proposing changes, and UI uses
accurate completeness labels.

## 16. Shared AI and workforce integration

All AI tools must call the same authoritative service and must not
invent state.

For each tool: - Validate arguments with strict schemas. - Resolve
tenant context server-side. - Return stable job IDs and persisted
status. - Return structured safe error codes. - Return report/artifact
references only after those objects exist. - Distinguish queued,
dispatched, running, verifying, completed and failed.

Keep existing agent responsibilities: - `lead`: coordinates plan and
final status. - `developer`: implements authorized changes. -
`reviewer`: independently reviews changes and risks. - `research`:
investigates APK structure, compatibility and documentation. -
`testing`: runs tests and validates outputs.

Use dynamic specialists under the existing workforce. Do not create
duplicate permanent agents.

For collaboration: - Use task ownership and file leases. - Require
change manifests. - Detect overlapping file changes. - Review concurrent
patches before merge. - Use isolated worktrees and immutable
snapshots. - Record which agent changed each file and why.

AI responses must be truthful. For example, a queued job should be
described as queued---not running---and a packaged but unverified APK
should be described as awaiting verification.

## 17. Observability and operations

Every event should carry correlation ID, job ID, attempt ID, internal
tenant identifier, worker execution ID, stage ID, timestamp and event
sequence.

Never log keystore bytes/passwords, authorization headers, long-lived
tokens or sensitive environment variables.

Operational metrics: - Jobs by state. - Dispatch backlog and age. -
Worker availability. - Stage failure rate and duration. - Verification
failure rate. - Artifact storage/download failures. - Retry and recovery
counts.

Alerts: - Jobs stuck in dispatch. - Missing worker heartbeats. - Rising
failure rate. - Artifact upload/verification failures. - Database/outbox
backlog. - Worker image startup failure.

## 18. Required automated test matrix

  -----------------------------------------------------------------------
  Area                    Required test           Priority
  ----------------------- ----------------------- -----------------------
  Worker Docker           Clean image build and   P0
                          startup                 

  Runtime dependencies    All worker imports      P0
                          resolve, including      
                          `fflate`                

  Shared dispatch         AI start dispatches     P0
                          real worker             

  Idempotency             Duplicate request does  P0
                          not duplicate execution 

  Worker events           Stage events persist    P0
                          and update status       

  Durable persistence     Jobs survive API        P0
                          restart                 

  Multi-replica           Replicas share          P0
                          authoritative state     

  Outbox recovery         Dispatch resumes after  P0
                          crash                   

  Stage handoff           DEX reaches final APK   P0

  Stage handoff           Resource output reaches P0
                          final APK               

  Artifact registration   APK bytes and hash      P0
                          recorded                

  Download                Authorized client       P0
                          receives exact bytes    

  Tenant isolation        Cross-tenant access     P0
                          denied                  

  Signing                 Valid/invalid profiles  P1
                          tested                  

  Split APK               Complete/incomplete     P1
                          sets tested             

  Toolchain               Checksums enforced      P1

  Verification            Final APK independently P1
                          inspected               

  Emulator                Install/launch smoke    P1
                          test                    

  Decompilation           Ledger matches actual   P2
                          results                 

  Recovery                Interrupted attempt     P0
                          reconciled              
  -----------------------------------------------------------------------

Run critical tests in CI from a clean checkout.

## 19. Implementation sequence and exit gates

### Phase 0 --- Reconcile baseline

1.  Fetch latest `main`.
2.  Inspect current code before editing.
3.  Mark each gap as fixed, partial or open.
4.  Record current CI baseline.
5.  Add regression tests before critical changes.

**Exit gate:** a current gap-to-file matrix exists; no stale assumptions
remain.

### Phase 1 --- Worker and dispatch

1.  Fix Docker dependency packaging.
2.  Add clean-image smoke test.
3.  Wire server dispatch adapter.
4.  Add outbox and idempotent dispatch.
5.  Persist worker progress and terminal events.
6.  Implement cancellation, retry and recovery.
7.  Confirm Chat AI and Team AI share the path.

**Exit gate:** an AI-started job reaches the real worker and reports
persisted progress.

### Phase 2 --- Durable state

1.  Extend PostgreSQL migrations.
2.  Remove temporary-file source of truth.
3.  Add attempts, idempotency and stage events.
4.  Add restart and multi-replica tests.

**Exit gate:** no lost state or duplicate execution across
restart/replicas.

### Phase 3 --- Packaging correctness

1.  Define stage input/output contracts.
2.  Select authoritative resource/DEX route.
3.  Wire actual artifact handoffs.
4.  Remove misleading consumption flags.
5.  Verify final APK contents.

**Exit gate:** required stage outputs are demonstrably reflected in
final APK.

### Phase 4 --- Artifact delivery

1.  Register output artifacts and hashes.
2.  Persist verification reports.
3.  Add authenticated downloads.
4.  Add streaming and client hash verification.
5.  Add Android save/share flow.
6.  Test interrupted and unauthorized downloads.

**Exit gate:** user downloads the exact verified APK from the shared AI
job.

### Phase 5 --- Signing, splits and runtime

1.  Harden signing profile execution.
2.  Verify signatures and update compatibility.
3.  Complete supported split-set flow.
4.  Add emulator/device tests.
5.  Display evidence levels accurately.

**Exit gate:** supported output types have repeatable evidence and clear
limitations.

### Phase 6 --- Production hardening

1.  Enforce toolchain checksums/provenance.
2.  Complete adversarial tenant tests.
3.  Add monitoring, alerts and retention.
4.  Run full regression suite.
5.  Execute release-candidate scenario.

**Exit gate:** all P0/P1 acceptance criteria pass and no critical
security issue remains.

## 20. End-to-end release acceptance scenario

Use a real, legally obtained test APK in a controlled test tenant.

1.  Import APK; validate archive and record SHA-256.
2.  Decompile and generate completeness ledger.
3.  Ask Chat AI or Team AI for a small controlled change.
4.  Lead agent plans and assigns work.
5.  Developer applies change in isolated working copy.
6.  Reviewer checks patch.
7.  Testing agent runs pre-build tests.
8.  User authorizes rebuild.
9.  Shared service creates durable job and outbox record.
10. Dispatcher submits exactly one worker execution.
11. Worker reports authenticated progress.
12. Stages consume and emit validated artifacts.
13. Final packaging includes intended changes.
14. Artifact is registered with checksum.
15. Independent verifier inspects actual APK bytes.
16. If requested, signature is verified against selected profile.
17. Emulator/device smoke test runs where supported.
18. Job stores evidence and truthful final status.
19. User downloads from Chat AI or Team AI.
20. Client verifies size/hash before saving.

Also test invalid input, worker startup failure, missing stage output,
verification failure, cancellation, retry, API restart, cross-tenant
access and interrupted download.

## 21. Definition of done

The workflow may be called **end-to-end implemented and verified** only
when:

-   [ ] Latest main branch has been audited and this plan reconciled.
-   [ ] Worker Docker image builds and starts in clean CI.
-   [ ] All runtime dependencies resolve inside the image.
-   [ ] Shared AI requests dispatch real worker executions.
-   [ ] Chat AI and Team AI use the same job service/state.
-   [ ] Worker progress and terminal events are authenticated and
    persisted.
-   [ ] State survives restarts and multiple API replicas.
-   [ ] Dispatch, retry, cancellation and recovery are tested and
    idempotent.
-   [ ] Stage outputs are genuinely consumed downstream.
-   [ ] Final APK matches intended build manifest.
-   [ ] Artifact registry stores real APK metadata and SHA-256.
-   [ ] Authorized download returns exact registered bytes.
-   [ ] Client verifies hash and size before saving.
-   [ ] Tenant isolation passes adversarial tests.
-   [ ] Signing is secure and independently verified.
-   [ ] Supported split APK flows are tested.
-   [ ] Toolchain versions/checksums are pinned and verified.
-   [ ] Decompilation limitations are accurately reported.
-   [ ] Emulator/device evidence exists for the supported matrix.
-   [ ] CI runs the critical test suite.
-   [ ] No critical/high-severity unresolved issue remains.
-   [ ] Release notes distinguish code, CI, deployment and device
    evidence.

A successful build of REA itself, a green frontend build, or the
existence of build-related source files does not satisfy this
definition.

## 22. Final implementation instruction

Treat this as an **integration and reliability completion project**. Do
not expand the feature list until the P0 vertical slice works:

**Fix worker image → wire shared dispatch → persist real progress →
correct stage handoffs → register and verify final APK → deliver actual
APK bytes.**

After each phase, provide: 1. Code review. 2. Automated test results. 3.
CI evidence. 4. Files changed and behavior added. 5. Remaining
limitations.

Never report "fully implemented" based only on source presence. State
precisely what is implemented, what passed CI, what ran in deployment,
and what was verified on an emulator or physical Android device.

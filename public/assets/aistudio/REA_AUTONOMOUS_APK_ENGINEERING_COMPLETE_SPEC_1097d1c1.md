# REA Autonomous APK Engineering Platform

## Complete Architecture, Mechanisms, and Implementation Plan

**Repository:** `Shubham312600/REA`\
**Product:** REA --- Android APK Reverse Engineering, Modification,
Reconstruction, Compilation, Signing, and Testing Studio\
**Document purpose:** Define the target architecture, explain how each
subsystem works, identify the existing foundations to preserve, and
provide a staged implementation plan.

> **Implementation principle:** REA must become a real APK engineering
> platform, not a collection of UI screens or simulated build stages.
> Every capability must be backed by an executable implementation,
> observable evidence, and tests. Existing repository systems must be
> audited and reused before new systems are created.

------------------------------------------------------------------------

# 1. Executive Summary

REA's long-term objective is to let a user import a supported Android
APK, inspect its structure, modify code or resources, reconstruct it,
compile it, align it, sign it, verify it, install it, and test it---all
through REA.

The central engineering challenge is the **actual APK reconstruction and
compilation toolchain**. APK extraction, editing, build pipeline
contracts, workspace storage, signing interfaces, installation plugins,
and multi-agent orchestration are useful foundations, but they do not by
themselves prove that REA can produce a valid installable APK.

The project should therefore be organized around one reliable build
engine and one artifact/revision model. Intelligence, AI agents, the UI,
recovery, and testing should all operate through that shared foundation.

## 1.1 Target user workflow

1.  Import an APK or supported split APK set.
2.  Validate the input and preserve the original as read-only.
3.  Extract and decode supported application structures.
4.  Build an application dependency and component graph.
5.  Inspect and modify Smali, resources, XML, manifest entries, and
    assets.
6.  Save immutable revisions.
7.  Preview the impact and risk of changes.
8.  Create a reproducible build snapshot.
9.  Reconstruct resources and manifest.
10. Assemble DEX files.
11. Package the APK or compatible split set.
12. Align and sign the output.
13. Independently verify the result.
14. Compare it with the original.
15. Check device compatibility.
16. Install the output with user authorization.
17. Run available runtime tests.
18. Produce an evidence-backed report and preserve build history.

## 1.2 Non-negotiable outcomes

-   The original APK is never modified.
-   The compiler executes real tools or libraries; no simulated success.
-   Every build uses a fixed source revision and recorded toolchain
    identity.
-   Every stage has inputs, outputs, logs, status, and verification
    evidence.
-   Failed stages cannot be reported as successful.
-   Signing keys and passwords are protected and never sent to AI
    agents.
-   Local-first compilation is the primary goal, subject to demonstrated
    Android device compatibility.
-   Remote execution is optional, not mandatory.
-   Existing repository infrastructure is reused rather than duplicated.

------------------------------------------------------------------------

# 2. Repository Audit and Existing Foundations

The following paths were identified in the earlier repository review and
must be rechecked against the current branch before implementation.
Their presence is not proof that every behavior is complete or tested.

## 2.1 APK analysis and editing

  -----------------------------------------------------------------------------------------
  Existing path or subsystem                Purpose                 Required audit
  ----------------------------------------- ----------------------- -----------------------
  `src/engines/apkEngine.ts`                APK handling and        Trace real import,
                                            analysis                validation, and
                                                                    extraction paths

  `src/engines/extractionWorker.ts`         Extraction work         Verify supported
                                                                    formats, limits, and
                                                                    error handling

  `src/engines/extractionWorkerClient.ts`   Extraction worker       Confirm lifecycle,
                                            integration             cancellation, and
                                                                    transfer behavior

  `src/engines/apkCompareEngine.ts`         APK comparison          Verify comparisons use
                                                                    actual parsed artifacts

  `src/core/editorStorage.ts`               Editor revisions and    Verify persistence,
                                            storage                 revision identity, and
                                                                    recovery

  Existing Smali editor                     Code modification       Verify syntax
                                                                    validation and complete
                                                                    revision
                                                                    materialization
  -----------------------------------------------------------------------------------------

## 2.2 Rebuild infrastructure

  ----------------------------------------------------------------------------------------------
  Existing path                                 Purpose                 Required audit
  --------------------------------------------- ----------------------- ------------------------
  `src/engines/rebuildPipelineEngine.ts`        Build-stage             Identify real executors
                                                orchestration           versus
                                                                        contracts/placeholders

  `src/engines/hostRebuildClient.ts`            Host build              Verify transport,
                                                communication           retries, streaming, and
                                                                        authentication

  `server/rebuild/hostServer.ts`                Host-side rebuild       Trace actual stage
                                                service                 execution and default
                                                                        behavior

  `server/rebuild/toolchainRunner.ts`           Tool detection          Verify version checks
                                                                        and actual invocation

  `server/rebuild/README.md`                    Build service           Compare documentation
                                                documentation           with executable behavior

  `server/rebuild/Dockerfile`                   Build environment       Verify installed tools,
                                                                        versions, and worker
                                                                        entrypoint

  `src/features/install/rebuildGuardrails.ts`   Build/install           Verify enforcement, not
                                                guardrails              just UI warnings
  ----------------------------------------------------------------------------------------------

A previously identified concern is that the pipeline can define resource
compilation, Smali assembly, packaging, alignment, signing, and
verification without having a working executor for those stages. The
audit must follow each stage from UI request through the actual tool
invocation and output artifact.

## 2.3 Native Android infrastructure

  -------------------------------------------------------------------------------------------------------
  Existing path                                           Purpose                 Required audit
  ------------------------------------------------------- ----------------------- -----------------------
  `native/android/plugins/ReaWorkspacePlugin.kt`          Native workspace and    Verify atomicity,
                                                          artifact operations     permissions, and
                                                                                  large-file behavior

  `native/android/plugins/ReaPackageInstallerPlugin.kt`   APK and split           Verify PackageInstaller
                                                          installation            flow, result reporting,
                                                                                  and device tests
  -------------------------------------------------------------------------------------------------------

## 2.4 Intelligence and recovery

  --------------------------------------------------------------------------------------------------------
  Existing path                                            Purpose                 Required audit
  -------------------------------------------------------- ----------------------- -----------------------
  `src/features/analysis/projectIntelligenceGraph.ts`      Project graph           Verify graph coverage,
                                                                                   provenance,
                                                                                   persistence, and update
                                                                                   behavior

  `src/features/workspace/workspaceJournal.ts`             Workspace recovery      Verify durable journal
                                                                                   semantics and crash
                                                                                   recovery

  `server/multiAgent/repoIntelligence/impactAnalyzer.ts`   Change-impact analysis  Determine whether it
                                                                                   understands
                                                                                   APK-specific
                                                                                   dependencies

  `server/multiAgent/buildFailureInvestigator.ts`          Build failure diagnosis Determine whether it
                                                                                   can consume real
                                                                                   compiler output and
                                                                                   propose patches

  `server/multiAgent/resumableRunner.ts`                   Multi-agent run         Verify checkpoints and
                                                           recovery                stale-state handling
  --------------------------------------------------------------------------------------------------------

## 2.5 Multi-agent foundations

The existing workforce reportedly includes dynamic allocation, swarm
management, leases, fencing tokens, transactional edits, message bus,
blackboard, War Room, persistent events, checkpoints, and verification
gates.

Preserve these systems. Extend them to support APK build jobs rather
than creating a second workforce or parallel messaging system.

## 2.6 Audit status vocabulary

Every feature must receive one of these statuses:

-   **Implemented and verified:** Executed successfully with relevant
    evidence.
-   **Implemented, not verified:** Source implementation exists but
    execution evidence is missing.
-   **Partially implemented:** Some paths work, but required behavior is
    incomplete.
-   **Contract only:** Interfaces, types, or stage definitions exist
    without a complete executor.
-   **Mock or simulation:** Output is simulated or hard-coded.
-   **Not implemented:** No meaningful implementation exists.
-   **Blocked by dependency:** A specific missing tool, platform
    capability, permission, or dependency prevents execution.

The audit must record source paths, call chains, tests, commands
executed, and evidence. A class name or test file alone is not proof of
completion.

------------------------------------------------------------------------

# 3. Target Architecture

## 3.1 High-level components

REA should contain the following cooperating subsystems:

1.  **APK Intake and Validation**
2.  **Decoder and Project Materializer**
3.  **Workspace and Artifact Registry**
4.  **Editor and Revision Manager**
5.  **APK Digital Twin / Dependency Graph**
6.  **Build Planner**
7.  **Build Orchestrator**
8.  **Toolchain Adapter Layer**
9.  **Resource and Manifest Compiler**
10. **DEX / Smali Assembler**
11. **APK Packager**
12. **Alignment and Signing Service**
13. **Independent Verification Engine**
14. **Compatibility and Runtime Test Engine**
15. **Recovery and Build Journal**
16. **AI Workforce and War Room**
17. **Build Studio UI**
18. **Audit, Metrics, and Reporting**

## 3.2 Architecture flow

``` text
User imports APK
      |
      v
APK Intake and Validation
      |
      v
Read-only Original Artifact
      |
      v
Decoder / Extractor
      |
      v
Workspace + Artifact Registry
      |
      +------> APK Digital Twin / Dependency Graph
      |
      v
Editor + Immutable Revisions
      |
      v
Impact Analysis + Build Planner
      |
      v
Immutable Build Snapshot
      |
      v
Build Orchestrator
      |
      +--> Resource Compiler / Manifest Linker
      |
      +--> Smali / DEX Assembler
      |
      +--> Native Library and Asset Preservation
      |
      v
APK Packager
      |
      v
ZIP Alignment
      |
      v
APK Signing
      |
      v
Independent Verification
      |
      +--> Failure Investigator / Repair Proposal
      |
      v
Compatibility Checks
      |
      v
Install and Runtime Tests (with user authorization)
      |
      v
Build Report + Immutable Build Record
```

## 3.3 Single source of truth

Use one authoritative model for:

-   Project identity.
-   Source revision.
-   Build snapshot.
-   Artifact identity.
-   Build job.
-   Stage execution.
-   Verification report.
-   Signing identity reference.
-   Runtime test result.

Do not create separate disconnected versions of these records for the
editor, compiler, AI agents, and UI.

------------------------------------------------------------------------

# 4. Core Mechanisms

## 4.1 APK intake and validation

### Mechanism

1.  Receive a user-selected APK or supported archive.
2.  Copy it into app-controlled storage without altering the source.
3.  Enforce file size and storage limits.
4.  Validate archive structure and entry paths.
5.  Detect package metadata, DEX files, resources, ABIs, and split
    metadata where possible.
6.  Calculate SHA-256.
7.  Register the original as read-only.
8.  Create a project record and extraction job.

### Security requirements

-   Reject path traversal entries.
-   Defend against decompression bombs.
-   Limit entry count, expanded size, and compression ratio.
-   Avoid extracting to arbitrary paths.
-   Quarantine malformed inputs.
-   Never execute imported content as part of analysis.

### Acceptance criteria

A valid input is registered with a stable hash and the original remains
unchanged. Malformed or unsafe inputs are rejected with actionable
diagnostics.

## 4.2 Decoder and project materializer

### Mechanism

Decode supported APK structures into a workspace representation:

-   `AndroidManifest.xml`
-   `resources.arsc`
-   Resource directories
-   Assets
-   DEX files
-   Native `.so` libraries
-   Relevant metadata

The decoder must record the relationship between every extracted
artifact and its source archive entry.

The project materializer creates a canonical workspace while preserving
original bytes where a component is not being changed.

### Important distinction

Extraction is not the same as full decompilation. REA must clearly
report which constructs are decoded, which are preserved as opaque
binary artifacts, and which are unsupported.

### Acceptance criteria

A supported APK can be decoded and the project inventory reconciles with
the input archive. Unsupported constructs are reported rather than
silently discarded.

## 4.3 Workspace and immutable revisions

### Mechanism

The editor writes changes into a working revision. A build never reads a
mutable editor buffer directly.

When a build is requested:

1.  Resolve the requested revision.
2.  Freeze a snapshot.
3.  Hash all relevant files.
4.  Materialize files into a unique build workspace.
5.  Verify the materialized hashes.
6.  Record the snapshot ID and revision ID.
7.  Prevent later editor changes from altering the running build.

### Original and working-copy separation

-   Original APK: read-only.
-   Extracted baseline: immutable or versioned.
-   Working tree: editable.
-   Revision snapshots: immutable.
-   Build staging: unique per build.
-   Verified outputs: immutable artifacts.

### Acceptance criteria

A user can continue editing while a build runs without changing the
inputs of that build.

## 4.4 APK Digital Twin

The digital twin is a structured representation of the APK and its
dependencies.

### Node types

-   APK and package.
-   DEX file.
-   Class.
-   Method.
-   Field.
-   Activity.
-   Service.
-   Broadcast receiver.
-   Content provider.
-   Manifest declaration.
-   Resource.
-   Resource ID.
-   Asset.
-   Native library.
-   Permission.
-   Build artifact.

### Edge types

-   DEX contains class.
-   Class declares method.
-   Method calls method.
-   Method references field.
-   Component loads resource.
-   Manifest declares component.
-   Component requests permission.
-   Resource references resource.
-   Native library depends on library.
-   Artifact produced by build stage.

### Provenance

Every relationship must have a provenance label:

-   Directly extracted.
-   Statically inferred.
-   Dynamically observed.
-   AI hypothesized.

The UI must not represent inferred or AI-hypothesized edges as confirmed
facts.

### Update mechanism

When a file changes:

1.  Identify affected graph nodes.
2.  Mark dependent analysis stale.
3.  Re-index the changed artifact.
4.  Recompute affected relationships.
5.  Preserve graph revision history.
6.  Trigger impact analysis.

Reuse the existing project intelligence graph where possible.

## 4.5 Impact analysis

Before a change is committed or built, calculate its dependency impact.

### Mechanism

1.  Identify changed file and symbols.
2.  Resolve graph nodes.
3.  Traverse direct and transitive dependencies.
4.  Identify affected components and resources.
5.  Determine likely build-stage impact.
6.  Recommend relevant tests.
7.  Assign a risk level with an explanation.

### Risk model

-   **Low:** Isolated change with limited known dependencies.
-   **Medium:** Change affects a small set of dependent components.
-   **High:** Change affects shared code, resources, or important
    application components.
-   **Critical:** Change affects package identity, signing, core
    manifest behavior, security-sensitive components, or broad
    dependency paths.

Risk is a decision-support signal, not a guarantee.

## 4.6 Build orchestrator

The orchestrator controls the lifecycle of every build.

### Responsibilities

-   Create build job.
-   Resolve immutable snapshot.
-   Validate prerequisites.
-   Build dependency plan.
-   Schedule stages.
-   Track stage state.
-   Capture logs.
-   Store artifacts.
-   Enforce timeouts and cancellation.
-   Retry safe operations.
-   Verify stage outputs.
-   Trigger failure investigation.
-   Generate final report.

### Stage states

-   Queued.
-   Preparing.
-   Running.
-   Succeeded.
-   Failed.
-   Cancelled.
-   Skipped with reason.
-   Recovering.

A stage must not be marked successful merely because a process started
or returned a non-error UI response. It must validate its output.

## 4.7 Toolchain adapter layer

Do not scatter shell commands or tool-specific logic throughout UI
components.

Define adapters for:

-   APK decoding.
-   Binary XML parsing/rebuilding.
-   Resource compilation/linking.
-   Smali assembly.
-   DEX inspection.
-   APK packaging.
-   ZIP alignment.
-   APK signing.
-   Signature verification.
-   Runtime installation/testing.

Each adapter should expose:

-   Capability probe.
-   Tool identity and version.
-   Input validation.
-   Execution.
-   Cancellation where supported.
-   Structured result.
-   Logs.
-   Output artifact references.
-   Verification function.

### Android execution constraint

Desktop Linux tools cannot be assumed to run on Android. Android uses
ART and Bionic, and executable compatibility varies by tool and
packaging.

Evaluate: - Android-compatible Java runtimes where appropriate. - Native
libraries built for supported ABIs. - NDK/JNI implementations. -
Android-compatible ports. - In-process libraries. - Optional remote
worker fallback.

Record actual device test results. Do not advertise a capability as
local until it has been demonstrated on supported Android versions and
architectures.

------------------------------------------------------------------------

# 5. Complete APK Compilation Plan

## Batch 1 --- Local Build Foundation and Feasibility

### Objective

Establish which build operations can genuinely execute on the supported
Android devices.

### Mechanism

-   Detect Android version and ABI.
-   Check memory and storage.
-   Probe installed or bundled tools.
-   Verify executable compatibility.
-   Record tool versions.
-   Estimate build resource requirements.
-   Create a capability registry.

### Deliverables

-   Toolchain capability model.
-   Device capability report.
-   Tool compatibility matrix.
-   Local build feasibility test.
-   Documented unsupported cases.

### Acceptance

At least one real tool operation executes successfully on a physical
supported device. No capability is advertised based only on a package
being present.

## Batch 2 --- Unified Workspace and Artifact Materialization

### Objective

Connect editor revisions to the native build workspace reliably.

### Mechanism

-   Immutable snapshots.
-   Artifact registry.
-   SHA-256 validation.
-   Atomic file writes.
-   Large-file streaming.
-   Chunked transfer and resume.
-   Unique build directories.
-   Storage quotas.
-   Safe cleanup.

### Acceptance

A saved revision is materialized byte-for-byte into a build workspace
and can be verified by hash.

## Batch 3 --- APK Decode and Reconstruction

### Objective

Decode and preserve supported APK structures.

### Mechanism

-   Parse ZIP/APK structure.
-   Decode manifest and binary XML.
-   Inspect resource tables.
-   Extract resources and assets.
-   Extract all DEX files.
-   Inventory native libraries and ABIs.
-   Preserve unmodified opaque components where valid.
-   Track resource and manifest relationships.

### Acceptance

A supported unmodified APK can be decoded and reconstructed without
losing required components. Compare output structure and behavior, not
only archive byte equality.

## Batch 4 --- Smali and DEX Assembly

### Objective

Turn supported Smali edits into valid DEX artifacts.

### Mechanism

-   Validate syntax.
-   Validate register use and instruction forms.
-   Resolve references.
-   Detect duplicate classes.
-   Handle multiple DEX files.
-   Enforce DEX limits.
-   Assemble with a real compatible assembler.
-   Independently inspect output.

### Acceptance

A controlled Smali change generates structurally valid DEX and passes
independent validation.

## Batch 5 --- Resource Compiler and Manifest Linker

### Objective

Compile changed resources and produce a valid manifest/resource table.

### Mechanism

-   Parse XML.
-   Compile resource files.
-   Link resource table.
-   Preserve and validate IDs.
-   Resolve references.
-   Rebuild binary manifest.
-   Validate styles, themes, locales, density resources, and drawable
    references.

### Acceptance

A supported resource change is reflected in the rebuilt APK and all
relevant references resolve.

## Batch 6 --- APK Packaging and Split Support

### Objective

Create correct APK archives or compatible split sets.

### Mechanism

-   Assemble final directory tree.
-   Include required DEX files.
-   Include linked resources and manifest.
-   Preserve assets and native libraries.
-   Exclude stale signature metadata.
-   Package base and split outputs according to split relationships.
-   Validate package and split consistency.

### Acceptance

Output passes structural checks and is recognized as a valid APK or
compatible split set.

## Batch 7 --- Alignment, Signing, and Key Management

### Objective

Produce installable signed output.

### Mechanism

-   Align archive entries using a compatible `zipalign` implementation.
-   Verify alignment.
-   Select signing identity.
-   Sign with supported APK signature schemes.
-   Verify signature cryptographically.
-   Record certificate fingerprints and scheme details.
-   Protect keystore and passwords.

### Signing limitations

The original developer's private key cannot be recovered from an APK. A
newly signed APK generally cannot update an installed app signed by a
different key. REA must explain this before installation.

### Acceptance

Signature and alignment verification succeed independently. Secrets do
not appear in logs, AI context, source control, or ordinary database
fields.

## Batch 8 --- Verification and Automatic Repair

### Objective

Prevent invalid builds from being reported as successful.

### Verification

-   Archive integrity.
-   Manifest validity.
-   Resource table integrity.
-   DEX structural validity.
-   Reference consistency.
-   Native ABI compatibility.
-   Package identity.
-   Alignment.
-   Signature validity.
-   Split consistency.
-   Output checksum.

### Repair mechanism

1.  Capture complete failure output.
2.  Classify the error.
3.  Identify likely cause and affected files.
4.  Generate a minimal patch proposal.
5.  Check impact and risk.
6.  Validate the patch.
7.  Request approval for risky changes.
8.  Apply in an isolated revision.
9.  Retry the affected stage.
10. Compare results.
11. Commit or roll back.

The AI must never silently change unrelated files.

### Acceptance

Mandatory verification failure blocks successful build status.

## Batch 9 --- Build Studio UI

### Objective

Expose real build operations and evidence.

### Screens/areas

-   Build overview.
-   Project structure.
-   Build configuration.
-   Toolchain capabilities.
-   Stage timeline.
-   Artifact browser.
-   Logs and diagnostics.
-   Signing setup.
-   Verification report.
-   Compatibility report.
-   Build history.

### Actions

-   Build.
-   Clean build.
-   Incremental build.
-   Cancel.
-   Retry stage.
-   Inspect logs.
-   Compare builds.
-   Verify.
-   Install.
-   Export.
-   Restore revision.

Progress must be derived from real stage events. Do not invent progress
percentages.

## Batch 10 --- Installation and Runtime Testing

### Objective

Test the rebuilt output on a compatible device.

### Mechanism

-   Run compatibility checks.
-   Confirm signing/update constraints.
-   Use Android-supported installation APIs.
-   Support split installation.
-   Capture install result.
-   Launch app where permitted.
-   Collect crash and log information.
-   Run targeted tests for modified behavior.

Root access must not be mandatory for ordinary APK build and
installation workflows. Shizuku can be an optional capability, not a
required dependency.

### Acceptance

Record actual install and runtime evidence. Never infer success from a
submitted install request.

## Batch 11 --- APK Digital Twin

### Objective

Extend the existing project graph into a persistent APK-specific
dependency model.

### Mechanism

-   Index APK components.
-   Link methods, classes, DEX, resources, manifest, and native
    libraries.
-   Record edge provenance.
-   Update graph after edits.
-   Preserve graph snapshots.
-   Mark stale analysis.

### Acceptance

A supported modification can be traced to its relevant graph nodes and
dependent components.

## Batch 12 --- Impact Prediction and Incremental Builds

### Objective

Reduce unnecessary work without compromising correctness.

### Mechanism

-   Map changes to graph nodes.
-   Compute affected dependency closure.
-   Map dependencies to build stages.
-   Cache outputs by complete input identity.
-   Invalidate cache on source, toolchain, configuration, or dependency
    changes.
-   Fall back to clean build if safe reuse cannot be proven.

A preview cache is not an APK build cache.

### Acceptance

A repeated unchanged build can reuse verified artifacts, while a
dependency change correctly invalidates affected artifacts.

## Batch 13 --- Differential Analysis and Reproducibility

### Objective

Explain what changed and make builds traceable.

### Mechanism

Compare: - Original and rebuilt APK. - Two APK versions. - Two build
outputs. - Split sets.

Report changes to: - Smali/DEX. - Manifest. - Resources and IDs. -
Assets. - Permissions. - Native libraries. - Package metadata. -
Certificates. - File sizes.

Each build record must retain: - Build ID. - Project and revision IDs. -
Snapshot ID. - Toolchain versions. - Configuration. - Signing identity
reference. - Logs. - Verification results. - Output hash. - Timestamps
and status.

### Acceptance

A user can identify exactly which source revision and tools produced an
output and can rebuild a previous revision.

## Batch 14 --- Recovery, Performance, and Compatibility

### Recovery mechanism

Extend the workspace journal into a durable build-job journal.

-   Stage checkpoints.
-   Atomic stage outputs.
-   Input/output hashes.
-   Interrupted job detection.
-   Safe resumption.
-   Stale checkpoint rejection.
-   Quarantine corrupted artifacts.
-   Rollback.
-   Cleanup.

Resume only if source snapshot, stage inputs, toolchain identity, and
configuration still match.

### Performance mechanism

Monitor: - RAM. - CPU. - Storage. - Thermal state. - Battery. -
Temporary output size. - Build duration.

Schedule expensive work responsibly. Never delete user files to free
space.

### Compatibility mechanism

Check: - Android SDK requirements. - Device OS. - ABI. - Native
libraries. - Permissions. - Manifest requirements. - Split
compatibility. - Signing compatibility. - Unsupported constructs.

### Acceptance

Interrupted jobs recover safely, and compatibility reports distinguish
confirmed issues from warnings and unknowns.

## Batch 15 --- AI Build War Room Integration

### Objective

Use the existing multi-agent system to coordinate build engineering.

### Roles

-   **Lead:** plans, coordinates, tracks dependencies and evidence.
-   **Developer:** implements changes and integrations.
-   **Research:** investigates formats, toolchains and compatibility.
-   **Reviewer:** reviews architecture, patches, risk and security.
-   **Testing:** executes tests and verifies outputs.

Use dynamic allocation. Assign multiple specialists when a task requires
them and release workers when tasks finish.

### Communication mechanism

Use existing message bus, blackboard, task registry, leases, fencing
tokens, transactions, persistent events, and verification gates.

Support: - Task announcements. - Findings. - Dependency updates. -
Questions. - Review requests. - Test results. - Conflict alerts. -
Completion evidence.

### Corruption prevention

-   Duplicate task detection.
-   File-level leases.
-   Isolated workspaces.
-   Revision checks.
-   Fencing tokens.
-   Patch validation.
-   Transactional changes.
-   Independent review.
-   Rollback.

Communication does not replace write coordination.

### War Room UI

Show real persisted events for: - Active build. - Build stages. - Agent
assignments. - Worker status. - Conversations. - Task dependencies. -
Tool executions. - File changes. - Errors. - Repair proposals. -
Reviews. - Verification. - Recovery.

### Acceptance

Build events appear in the existing War Room without creating a separate
workforce or fake activity feed.

------------------------------------------------------------------------

# 6. Build Data and Execution Contracts

## 6.1 Build job

Extend existing models where possible. A build job should represent:

-   `buildId`
-   `projectId`
-   `sourceRevisionId`
-   `snapshotId`
-   `buildMode`
-   `targetFormat`
-   `toolchainProfileId`
-   `currentStage`
-   `status`
-   `createdAt`
-   `updatedAt`
-   `startedAt`
-   `completedAt`
-   `errorCode`
-   `errorDetails`
-   `outputArtifactIds`
-   `verificationReportId`

## 6.2 Artifact record

Track:

-   Artifact ID.
-   Project ID.
-   Build ID.
-   Artifact type.
-   Storage reference.
-   Size.
-   SHA-256.
-   Source revision.
-   Producing stage.
-   Verification state.
-   Retention state.

## 6.3 Stage record

Track:

-   Stage ID.
-   Build ID.
-   Stage name.
-   Input artifact references.
-   Output artifact references.
-   Tool identity and version.
-   Start/end time.
-   Status.
-   Logs.
-   Exit status.
-   Error classification.
-   Input hashes.
-   Output hashes.
-   Retry count.

## 6.4 Stage execution contract

Every stage must:

1.  Validate inputs.
2.  Confirm required tool capability.
3.  Verify source hashes.
4.  Execute in an isolated staging directory.
5.  Capture structured logs and exit status.
6.  Validate outputs.
7.  Hash outputs.
8.  Register artifacts.
9.  Persist stage result.
10. Clean temporary files safely.

A stage must be idempotent where possible and must not overwrite an
artifact from another snapshot.

------------------------------------------------------------------------

# 7. Security and Reliability

## 7.1 APK input security

-   Validate archive paths.
-   Prevent zip-slip/path traversal.
-   Limit expanded size and entry count.
-   Defend against decompression bombs.
-   Avoid arbitrary execution of imported content.
-   Isolate parser and compiler work.
-   Quarantine malformed artifacts.

## 7.2 Signing security

-   Never hard-code private keys.
-   Never log passwords.
-   Never send secrets to AI agents.
-   Use protected key storage.
-   Minimize key exposure during signing.
-   Record signing identity references, not secret material.
-   Require explicit user confirmation for sensitive signing operations.

## 7.3 AI safety and file integrity

-   Agents work in isolated workspaces.
-   Shared files are protected by leases or transactions.
-   Stale workers cannot commit after lease expiry.
-   Every patch is tied to a source revision.
-   High-risk changes require approval.
-   Reviewer and verification gates remain independent.
-   Rollback is available for failed transactions.

## 7.4 Reliability

-   Persistent job journal.
-   Atomic artifact publication.
-   Hash verification.
-   Retry only safe operations.
-   Explicit cancellation.
-   Timeouts.
-   Storage limits.
-   Recovery after process death.
-   No silent data loss.

------------------------------------------------------------------------

# 8. Testing and Quality Gates

## 8.1 APK intake tests

-   Valid APK.
-   Corrupt APK.
-   Large APK.
-   Multi-DEX APK.
-   Split APK set.
-   Malformed archive.
-   Path traversal archive.
-   Decompression bomb test fixture.
-   Unsupported format.

## 8.2 Editing tests

-   Smali modification.
-   XML modification.
-   Resource modification.
-   Manifest modification.
-   Revision recovery.
-   Original immutability.
-   Snapshot consistency.

## 8.3 Build tests

-   Missing tool.
-   Wrong tool version.
-   Successful stage.
-   Failed stage.
-   Timeout.
-   Cancellation.
-   Interrupted build.
-   Duplicate build.
-   Corrupt intermediate artifact.
-   Stale input hash.
-   Retry and recovery.

## 8.4 Signing tests

-   Valid keystore.
-   Invalid keystore.
-   Wrong password.
-   Missing alias.
-   Certificate mismatch.
-   Signature verification.
-   Update compatibility warning.

## 8.5 Multi-agent tests

-   Duplicate task detection.
-   Concurrent file leases.
-   Stale fencing token.
-   Conflicting patches.
-   Failed review.
-   Failed verification.
-   Worker interruption and recovery.

## 8.6 Runtime tests

-   Installation success and failure.
-   Split installation.
-   Application launch.
-   Crash capture.
-   Modified behavior.
-   Permission behavior.
-   Device compatibility.

## 8.7 Physical-device proof

A successful CI test is not enough to claim on-device support. At least
one supported physical Android device must execute the local toolchain
proof of concept. Record device model, Android version, ABI, tool
versions, test APK identity, and results.

------------------------------------------------------------------------

# 9. Mandatory End-to-End Proof of Concept

Before claiming the compiler is complete, demonstrate this exact
workflow with a legally obtained test APK or a purpose-built sample:

1.  Import a real test APK.
2.  Preserve the original.
3.  Extract and decode supported structures.
4.  Modify one supported Smali method or resource.
5.  Save a revision.
6.  Materialize the revision into native workspace.
7.  Create an immutable build snapshot.
8.  Reconstruct the application.
9.  Assemble DEX if required.
10. Compile and link resources if required.
11. Package the APK.
12. Align the APK.
13. Sign the APK.
14. Verify the signature.
15. Verify APK structure.
16. Compare original and rebuilt APK.
17. Check compatibility.
18. Install on a compatible test device with authorization.
19. Launch the application.
20. Confirm the modification works.
21. Generate a complete evidence-backed report.

A resource-only proof does not establish Smali, multi-DEX, or split-APK
support. Report exactly which profiles were tested.

------------------------------------------------------------------------

# 10. Implementation Phases and Dependencies

## Phase A --- Audit and real build proof

1.  Re-audit current repository and branch.
2.  Trace all rebuild stages to actual executors.
3.  Evaluate Android-compatible toolchain options.
4.  Select a narrow supported APK profile.
5.  Implement local execution for that profile.
6.  Materialize an editor revision.
7.  Reconstruct, sign, and verify.
8.  Install and test on a physical device.

**Exit gate:** One real, documented end-to-end build succeeds.

## Phase B --- Complete compilation coverage

1.  Multi-DEX support.
2.  Resource compilation and linking.
3.  Manifest reconstruction.
4.  Native library preservation.
5.  Split APK reconstruction.
6.  Signing improvements.
7.  Independent verification.
8.  Error recovery.

**Exit gate:** Each claimed APK profile has automated tests and
documented device/toolchain compatibility.

## Phase C --- Intelligence integration

1.  APK digital twin.
2.  Impact prediction.
3.  Build dependency cache.
4.  Differential analysis.
5.  Failure investigation.
6.  Repair proposals.
7.  Reproducible build records.

**Exit gate:** Changes trigger correct analysis and safe build
invalidation.

## Phase D --- Automation and production readiness

1.  Runtime testing.
2.  Compatibility laboratory.
3.  Build journal and recovery.
4.  Resource-aware scheduling.
5.  Build Studio.
6.  War Room integration.
7.  Security review.
8.  End-to-end regression suite.

**Exit gate:** The platform is reliable, observable, and honest about
supported capabilities.

------------------------------------------------------------------------

# 11. Required Documentation Deliverables

Create and maintain these documents:

## `REA_APK_RECONSTRUCTION_COMPLETE_AUDIT.md`

Must contain: - Repository architecture. - Existing implementations. -
Feature status matrix. - Source paths and call chains. - Verified tests
and evidence. - Partial and disconnected systems. - Missing
functionality. - Toolchain feasibility. - Android compatibility. -
Security risks. - Duplicate-system risks. - Recommended integration
strategy.

## `REA_AUTONOMOUS_APK_RECONSTRUCTION_MASTER_SPEC.md`

Must contain: - Target architecture. - All 15 batches. - Mechanisms. -
Data models. - Interfaces. - Build-stage contracts. - Native
integration. - Toolchain design. - Artifact and revision management. -
Signing. - Verification. - AI workforce. - UI. - Recovery. - Testing. -
Acceptance criteria.

## `REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md`

For every batch: - Objective. - Existing files to extend. - New modules
required. - Dependencies. - Implementation tasks. - Tests. - Acceptance
criteria. - Risks. - Completion evidence.

Keep these documents synchronized with actual implementation. Mark
proposed paths as proposals until confirmed by the repository.

------------------------------------------------------------------------

# 12. Coding Agent Execution Rules

1.  Audit before coding.
2.  Do not duplicate existing systems.
3.  Do not remove working functionality without an approved migration.
4.  Do not replace real implementations with mocks.
5.  Do not introduce unverified dependencies.
6.  Do not assume desktop tools run on Android.
7.  Do not claim private signing key recovery.
8.  Do not make remote builds mandatory.
9.  Do not expose signing secrets to AI or logs.
10. Do not mark stages successful without output evidence.
11. Do not silently modify unrelated files.
12. Do not modify the original APK.
13. Do not bypass verification gates.
14. Do not claim physical-device testing without performing it.
15. Preserve application identity and release configuration unless a
    documented change is required.
16. Keep database migrations safe and backward-compatible.
17. Use real logs and persistent events.
18. Test each batch before proceeding.
19. Report blockers explicitly.
20. Separate implemented, tested, and verified capabilities in all
    reports.

The coding agent must not begin by generating all 15 batches. It must
first complete the repository audit, toolchain feasibility study, and
architecture/roadmap documents. Implementation should then proceed in
dependency order with explicit acceptance gates.

------------------------------------------------------------------------

# 13. Definition of Done

REA reaches the target when a user can, through the application:

-   Import a supported APK.
-   Inspect its structure and dependencies.
-   Modify supported code and resources.
-   Save and restore revisions.
-   Understand modification impact.
-   Build from an immutable snapshot.
-   Execute real local compilation stages.
-   Reconstruct and package the application.
-   Align and sign the result.
-   Independently verify the output.
-   Compare it against the original.
-   Check device compatibility.
-   Install and test it.
-   Inspect build logs and evidence.
-   Recover interrupted jobs.
-   Rebuild earlier revisions.
-   Observe AI agents coordinating actual work.

The platform must report unsupported cases accurately and provide a safe
fallback where possible.

**The decisive success criterion is a genuinely functioning, locally
executable APK reconstruction and compilation workflow on supported
Android devices.** The AI workforce, dependency graph, dashboards,
repair engine, and automation exist to make that core capability safer
and more capable---not to disguise the absence of a working compiler.

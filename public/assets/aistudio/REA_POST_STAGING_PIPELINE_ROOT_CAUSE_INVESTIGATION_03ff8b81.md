# REA — Post-Staging APK Pipeline Failure: Root-Cause Investigation & Solution Plan

**Repository:** `Shubham312600/REA`  
**Observed device build in earlier report:** `v2.1.49` / `versionCode 276`  
**Repository version observed during this investigation:** `v2.2.2` / `versionCode 279`  
**Mode:** READ-ONLY INVESTIGATION — diagnose and report; do not modify source code, commit, build, deploy, or retry.  
**Priority:** Critical — APK rebuild cannot reach packaging, signing, and verification.

---

## 1. Objective and strict scope

Investigate why the compile task now reports that downstream native tools were never executed after the earlier `native_stage_snapshot` offset failure.

**Do not implement a fix in this investigation.** Do not edit files, change workflow configuration, create commits, publish releases, or repeatedly retry the task. Produce a source-backed diagnosis and a precise repair plan for separate approval.

Determine whether the failure is in:
1. AI agent tool availability or tool-schema registration;
2. task planning/dependency orchestration;
3. argument generation or state handoff between native stages;
4. native bridge capability/availability;
5. execution-evidence recording or completion validation; or
6. a downstream native operation that ran but was not recorded correctly.

Do not assume the defective layer before tracing it.

## 2. Latest physical-device evidence

The latest screenshot shows the compile task as **Failed** and reports:

```text
Required tool "native_assemble_smali" was never executed.
Required tool "native_package_apk" was never executed.
Required tool "native_zipalign_apk" was never executed.
Required tool "native_sign_apk" was never executed.
Required tool "native_verify_apk" was never executed.
```

Unlike the earlier screenshot, this summary does not list `native_stage_snapshot` as a missing required tool or show the previous `offsetBytes must be >= 0` error.

### Supported conclusions
- The completion validator did not find verified execution evidence for the five downstream tools.
- The compilation task is still incomplete.
- The previous offset error is no longer shown in this task summary.

### Not yet proven
- That `native_stage_snapshot` succeeded. Inspect its detailed result.
- That a downstream tool was called and failed.
- That the native Kotlin implementations are defective.
- That an APK was assembled, packaged, aligned, signed, or verified.

Do not call staging successful until its actual tool result confirms success.

## 3. Repository findings and code clues

The current default-branch repository was inspected at commit:

`f33e0282c2a0da50d20239e16786df1eedae0c3e`

Commit title:

`chore(release): bump version to v2.2.2 (versionCode 279)`

The v2.2.2 release notes describe a previous staging repair:
- Replacing `PluginCall.getLong("offsetBytes")` with strict numeric parsing because Android `org.json.JSONObject` may parse small JSON integers as `Integer`, while Capacitor's `getLong` expected `Long`.
- Hardening chunk writes and acknowledged offsets.
- Fixing duplicate `staging/staging/` path nesting in `native_stage_snapshot`.

This repository change does not prove that the user's installed APK contains it. Confirm installed version, version code, and build commit before attributing device behaviour to v2.2.2.

### 3.1 Native tool executor handlers exist

The current `src/features/ai/reaToolExecutor.ts` contains switch handlers for:
- `native_assemble_smali`
- `native_zipalign_apk`
- `native_sign_apk`
- `native_verify_apk`
- `native_stage_snapshot`
- `native_package_apk`

Therefore, these tool names are not simply absent from this executor source file.

However, the existence of a switch handler does **not** prove that:
- the tools are included in the AI agent's advertised tool schema;
- the active Developer AI is permitted to call them;
- the model actually requested them;
- the dispatcher routed calls to `executeReaTool`;
- the native bridge is available in the installed build; or
- execution evidence was persisted and associated with the compile task.

Those boundaries must be investigated.

### 3.2 Executor input contracts observed

The executor handlers require structured arguments.

**`native_assemble_smali`** reads:
- `projectId`
- `snapshotId`
- `smaliDirRelativePath` or non-empty `smaliRelativePaths`
- optional `outputDexRelativePath` (defaults to `classes.dex`)
- optional `apiLevel`

It rejects the call if project/snapshot identity or Smali input paths are missing.

**`native_package_apk`** reads:
- `projectId`
- `snapshotId`
- `baseApkRelativePath`
- `outputRelativePath`
- optional `dexEntries`
- optional `overlayApkRelativePath`
- optional alignment/signature-stripping flags

**`native_zipalign_apk`** reads:
- `projectId`
- `snapshotId`
- `inputRelativePath`
- `outputRelativePath`

**`native_sign_apk`** reads:
- `projectId`
- `snapshotId`
- `inputRelativePath`
- `outputRelativePath`
- `keyAlias`

It rejects plaintext passwords and private-key arguments.

**`native_verify_apk`** reads:
- `projectId`
- `snapshotId`
- `targetRelativePath`

Successful execution requires valid arguments and correct paths/snapshot identity to be handed from stage to stage.

## 4. Primary investigation question

**Why did the AI workforce stop after staging (or after attempting staging), instead of dispatching the five downstream native tools?**

Do not confuse the validator's message "was never executed" with an error returned by the native Android implementation. Until the tool-call timeline proves otherwise, this is an execution-evidence/dispatch symptom.

## 5. Required evidence collection

Inspect the failed run's complete **Code & Tools** timeline and capture these records in chronological order:

1. `native_stage_snapshot` call arguments.
2. `native_stage_snapshot` result.
3. Any `native_assemble_smali` call, or proof no call was emitted.
4. Any `native_package_apk` call, or proof no call was emitted.
5. Any `native_zipalign_apk` call, or proof no call was emitted.
6. Any `native_sign_apk` call, or proof no call was emitted.
7. Any `native_verify_apk` call, or proof no call was emitted.
8. `start_apk_rebuild` call and result, if present.
9. Final compile-task validator input and output.
10. Developer AI and Lead AI task outputs, including plan and dependency decisions.

For every tool record capture:
- tool name and timestamp;
- full redacted arguments;
- result or error;
- project ID and snapshot ID;
- input and output relative paths;
- whether the result was persisted as verified execution evidence;
- task/run association.

Never include access tokens, passwords, private APK bytes, signing material, device serial numbers, or personal information.

### Critical distinction

- If a downstream tool call does not exist in the timeline, investigate dispatch, planning, or tool availability.
- If a call exists and returns an error, investigate its actual input, native bridge response, and implementation.
- If a call exists and returns success but the validator says "never executed", investigate evidence persistence, evidence type, task/run association, and validator matching.

These are different fault classes and require different repairs.

## 6. Source files and boundaries to audit

### A. Tool definitions and model-visible schemas

Find where native tools are declared and where their JSON schemas are built.

Search for:
- all five downstream tool names;
- tool descriptions and required parameters;
- per-agent tool allowlists;
- role/capability filters;
- model request construction;
- tool schema pruning/truncation;
- tool routing and dispatch.

Questions:
1. Are all five downstream tools included in the actual Developer AI tool list for this run?
2. Are their schemas valid and complete?
3. Are the tools accidentally assigned only to another agent or department?
4. Does the model receive the native tool definitions, or only textual instructions?
5. Does the dispatcher recognize the exact tool names?
6. Are calls rejected or dropped before `executeReaTool`?

### B. AI workforce planning and dependency orchestration

Inspect:
- Lead AI task decomposition;
- Developer AI task execution;
- task dependencies and `waitsOn`;
- worker queue and retry logic;
- task state transitions;
- tool-call loop and maximum tool-call limits;
- timeout and cancellation;
- completion criteria.

Questions:
1. Is the compile task waiting on `task_dev_inspect` or another task that never produces the expected output?
2. Does the plan schedule inspection/editing but fail to schedule compilation stages?
3. Are dependencies incorrectly marked complete?
4. Does a failed or partial staging result terminate the tool loop without a clear failure being propagated?
5. Does the runner stop after one tool call or a model response with no further tool calls?
6. Does it require explicit stage tasks but never create or assign them?
7. Does retry restart the parent task without restoring snapshot/build state?

### C. `executeReaTool` dispatch

Inspect:

`src/features/ai/reaToolExecutor.ts`

Trace:
- how tool names reach `executeReaTool`;
- switch cases and argument normalization;
- result wrapping;
- progress and activity recording;
- exception handling;
- preservation of `ok`, `code`, `error`, and output data;
- whether `{ ok: false }` terminates the tool loop.

Confirm the handlers are reachable through the actual production dispatcher, not just direct unit tests.

### D. Native bridge and Android plugin boundary

Inspect:

`src/features/apkBuild/nativeApkBuildBridge.ts`

and relevant Kotlin plugins under:

`native/android/plugins/`

Check:
- bridge availability detection;
- plugin registration and method names;
- runtime platform checks;
- argument/response mapping;
- path conventions;
- snapshot state visibility across calls;
- stage output paths passed to the next stage;
- truthful `NATIVE_BRIDGE_UNAVAILABLE` handling.

Do not blame Kotlin code if no call reached the bridge.

### E. Execution evidence and completion validator

Find the source that generates:

`missing required verified execution evidence`

Trace:
- required tool list construction;
- evidence event creation and persistence;
- evidence type/trust level;
- run/task/project/snapshot identifiers;
- validator matching logic;
- ordering/dependency requirements;
- handling of failed results;
- handling of never-called tools;
- evidence loss after agent handoff or worker retry.

Questions:
1. Does the validator check raw tool-call records, successful results, or a separate evidence store?
2. Does the executor emit the evidence format the validator expects?
3. Are evidence records associated with the correct task/run/project/snapshot?
4. Is a successful result stored as unverified?
5. Does the validator require all tools even when the selected profile legitimately skips one?
6. Is its required-tool list hard-coded independently of the actual stage plan?

## 7. Hypotheses to test — not conclusions

Rank these only after collecting evidence.

### Hypothesis 1 — Tool schema or agent allowlist omission
Handlers exist, but Developer AI may not have received one or more downstream tools in its model-visible schema.

**Proof:** inspect the exact tool definitions sent to the model and the Developer AI allowlist for the failed run.

### Hypothesis 2 — Planner stopped after inspection/staging
The task plan may have assigned `task_dev_inspect`, but no dependent compile-stage execution was scheduled or continued.

**Proof:** inspect Lead/Developer plans, task graph, dependency records, and actual tool-call timeline.

### Hypothesis 3 — Invalid or missing stage arguments
The planner may not have carried forward project ID, snapshot ID, Smali paths, base APK path, output paths, or signing alias.

**Proof:** compare the contracts in Section 3.2 with exact generated arguments.

### Hypothesis 4 — Staging result was not handed to the next stage
Even if staging succeeded, the task may not have passed project ID, snapshot ID, staged paths, and hashes into the next call.

**Proof:** inspect staging result data, task-output handoff, and next model request.

### Hypothesis 5 — Execution-evidence mismatch
A tool may have run, but the validator may not recognize it because evidence was not persisted or identifiers differ.

**Proof:** compare raw call/result records with persisted evidence and validator queries.

### Hypothesis 6 — Native bridge unavailable or capability missing
Calls may have been attempted but rejected before reaching Kotlin.

**Proof:** inspect actual tool results, bridge availability, plugin registration, and Android logs.

### Hypothesis 7 — Pipeline contract/profile mismatch
The debug profile may require stages or signing configuration that the planner does not supply, or its required-tool list may not match the selected route.

**Proof:** inspect debug profile configuration, stage DAG, required-evidence policy, and signing alias availability. Do not infer this from the word `debug`.

## 8. Solution design to recommend after root cause is proven

Do not implement these changes during this read-only investigation. Recommend only changes supported by evidence.

### 8.1 Explicit build-stage state machine

Represent each stage with:
- `NOT_STARTED`
- `RUNNING`
- `SUCCEEDED`
- `FAILED`
- `SKIPPED_WITH_REASON`

Persist stage input/output paths, snapshot identity, hashes, timestamps, tool result, and evidence reference.

An AI agent's verbal claim must never mark a stage successful.

### 8.2 Explicit dependency graph

For a Smali/DEX-only rebuild, the expected route is generally:

```text
Validate project and snapshot
          |
          v
Stage base APK and modified Smali inputs
          |
          v
Assemble Smali to DEX
          |
          v
Package DEX into APK
          |
          v
Zipalign APK
          |
          v
Sign APK
          |
          v
Verify APK signature and integrity
          |
          v
Publish/export verified artifact
```

If resource or manifest changes require AAPT2, select the resource compile/link route and fail closed if the real AOSP AAPT2 backend is unavailable.

### 8.3 Typed stage handoff

Each successful stage should return a structured artifact record containing:
- `projectId`;
- `snapshotId`;
- `relativePath`;
- `byteSize`;
- `sha256Hex`;
- `artifactType`;
- `producerTool`;
- `executionEvidenceId`.

The next stage must consume the prior stage's verified output, not guess a path.

### 8.4 Evidence integrity

The validator should match:
- exact tool name;
- successful result;
- correct run/task/project/snapshot;
- expected input and output;
- verified artifact hash where applicable.

A missing call must remain missing. A failed call must remain failed. Never synthesize evidence.

### 8.5 Clear stop conditions

If a stage is unavailable or inputs are missing:
- stop dependent stages;
- identify the exact blocked stage;
- return the missing argument/capability;
- preserve logs and prior verified artifacts;
- do not claim later stages were attempted.

## 9. Read-only investigation procedure

1. Confirm installed app version, version code, and build commit.
2. Open the exact failed run and collect the full Code & Tools timeline.
3. Confirm the actual `native_stage_snapshot` result.
4. Determine whether `native_assemble_smali` was absent, attempted, or successful.
5. Trace tool schemas, agent allowlists, dispatch, executor, bridge, and evidence validator.
6. Reconstruct the task dependency graph for the failed run.
7. Compare planned stages with actual tool calls.
8. Identify the first missing transition.
9. Prove the cause with source references and run evidence.
10. Produce a repair plan with affected files, tests, risks, and acceptance criteria.
11. Stop. Do not edit, commit, build, deploy, or retry.

If logs do not expose a required boundary, explicitly list the missing evidence and the UI location/diagnostic needed to retrieve it. Do not fill gaps with guesses.

## 10. Final report format

### A. Executive diagnosis
One paragraph stating the first confirmed failure boundary.

### B. Evidence timeline
Chronological table of tool calls and results.

### C. Root cause
State the exact cause only if proven. Otherwise label it `UNCONFIRMED` and list competing hypotheses.

### D. Source references
Exact repository files, functions, and line ranges inspected.

### E. Previous staging change
Explain whether the previous change resolved the earlier error, separating source-level implementation from installed-build verification.

### F. Repair proposal
Smallest complete fix and required architecture changes. Do not apply them.

### G. Regression and acceptance tests
Tests needed to prove the repair, including the real physical-device execution path.

### H. Risks and remaining unknowns
Include native bridge, signing, AAPT2, Android-version, and evidence-persistence limitations where relevant.

### I. Explicit status
Use one:
- `ROOT CAUSE PROVEN — REPAIR PLAN READY`
- `ROOT CAUSE NOT YET PROVEN — ADDITIONAL EVIDENCE REQUIRED`

Do not report `FIXED`, `PASSED`, or `GO`; this task is investigation-only.

## 11. Non-negotiable constraints

- **READ ONLY:** no source edits, commits, release version bumps, deployment, or new APK.
- Do not repeatedly press Retry.
- Do not bypass required tools or execution-evidence checks.
- Do not fake successful tool calls or artifact records.
- Do not weaken path, offset, SHA-256, APK signature, or stage validation.
- Do not expose signing keys, passwords, access tokens, device serial numbers, or private APK contents.
- Do not claim AOSP AAPT2 is operational: the earlier NDK workflow validated a stub JNI backend, not a linked real AOSP compiler.
- Keep conclusions proportional to inspected evidence.

**Expected deliverable:** a read-only, source-backed diagnosis and separate actionable repair plan. No implementation changes in this task.

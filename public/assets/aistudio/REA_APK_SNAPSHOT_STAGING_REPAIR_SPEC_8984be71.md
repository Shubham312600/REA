# REA — Critical APK Snapshot Staging Failure: Root-Cause Audit and Autonomous Repair

**Repository:** `Shubham312600/REA`  
**Observed installed build:** `v2.1.49` / `versionCode 276`  
**Priority:** Critical — blocks the APK rebuild pipeline  
**Scope:** Diagnose, repair, test, review, and document the complete base-APK snapshot staging path and downstream compilation pipeline.

---

## 1. Objective

Fix the Android native APK snapshot staging failure that prevents the actual APK compilation pipeline from executing.

The physical-device failure occurs at:

```text
native_stage_snapshot
```

The native operation returns:

```json
{
  "code": "INVALID_INPUT",
  "error": "offsetBytes must be >= 0."
}
```

The task is not complete when the error message disappears. It is complete only when a legitimate base APK can be staged, the real downstream operations execute in order, and the resulting APK passes integrity and signature verification.

Do not claim that compilation works based only on a successful staging operation.

## 2. Confirmed physical-device evidence

Two attempts to call `native_stage_snapshot` returned the same error.

### First call

```json
{
  "includeBaseApk": true,
  "snapshotId": "snapshot_moviebox_1"
}
```

### Second call

```json
{
  "includeBaseApk": true,
  "projectId": "proj_my7bl3u7_5802108f",
  "snapshotId": "snapshot_moviebox_1"
}
```

### Returned result

```json
{
  "code": "INVALID_INPUT",
  "error": "offsetBytes must be >= 0."
}
```

The compile task consequently reported:

- `native_stage_snapshot` did not succeed.
- `native_assemble_smali` was never executed.
- `native_package_apk` was never executed.
- `native_zipalign_apk` was never executed.
- `native_sign_apk` was never executed.
- `native_verify_apk` was never executed.

This means the later stages have not yet been proven faulty or successful in this execution. They were blocked by the staging failure.

## 3. Important source-code clues

### 3.1 Native workspace validator

Inspect:

`native/android/plugins/ReaWorkspacePlugin.kt`

The `writeBuildSnapshotChunk` method contains the following logic:

```kotlin
val offsetBytes = call.getLong("offsetBytes") ?: -1L

if (offsetBytes < 0L) {
    call.reject("offsetBytes must be >= 0.", "INVALID_INPUT")
    return
}
```

The native method deliberately rejects a missing offset by converting it to `-1`.

Do not remove this validation. It protects the chunk-writing contract.

### 3.2 TypeScript chunk-writing bridge

Inspect:

`src/features/apkBuild/nativeApkBuildBridge.ts`

The `writeSnapshotFileChunked` method initializes its offset:

```typescript
let offset = 0;
```

It sends the offset to the native workspace plugin:

```typescript
offsetBytes: offset
```

The method also checks the acknowledged offset returned by the native plugin and compares the final SHA-256.

This is an important clue: the visible chunk-writing helper appears to initialize the first offset correctly. The actual failing call may use a different path, may transform or omit arguments, or may fail before this helper is reached.

**Do not assume the TypeScript helper is the defective component. Trace the exact runtime caller.**

## 4. Mandatory full-repository root-cause audit

Search the complete repository for:

- `native_stage_snapshot`
- `stageSnapshot`
- `writeBuildSnapshotChunk`
- `writeSnapshotFileChunked`
- `offsetBytes`
- `includeBaseApk`
- `snapshotId`
- Base APK import and staging functions
- Native tool registration and tool schemas
- AI workforce tool adapters and argument transformation
- Snapshot hydration and project storage
- Android SAF / `content://` URI handling
- Any alternate or legacy staging implementation

Trace the complete runtime data flow:

```text
Android APK picker / imported project APK
                  |
                  v
          Project storage
                  |
                  v
         Snapshot creation
                  |
                  v
         Snapshot metadata
                  |
                  v
       Base APK byte retrieval
                  |
                  v
        native_stage_snapshot
                  |
                  v
      TypeScript/native bridge
                  |
                  v
     Capacitor Android plugin
                  |
                  v
 writeBuildSnapshotChunk / native writer
                  |
                  v
       Staged APK verification
                  |
                  v
       Downstream build pipeline
```

For every boundary, record:

1. The source function and file.
2. The exact arguments passed.
3. Whether `offsetBytes` is present.
4. The type and value of the offset.
5. Any argument renaming, serialization, defaulting, or schema conversion.
6. Whether the operation uses a different path from `writeSnapshotFileChunked`.
7. The exact point at which the offset becomes absent, invalid, or negative.

Prove the root cause from source code and reproducible tests. Do not infer it from the error string alone.

## 5. Required implementation

Repair the actual staging caller and any incorrect interface or argument contract.

### 5.1 Offset contract

- The first chunk must use `offsetBytes = 0`.
- Every subsequent chunk must use the actual acknowledged `currentOffsetBytes` returned by the native writer.
- Never derive a resumed offset from an assumed chunk count when the native writer provides the authoritative current offset.
- Missing, non-numeric, unsafe, or negative offsets must be rejected clearly before writing.
- Ensure JavaScript number values are safely representable and correctly converted to the native integer type.
- Confirm the Capacitor bridge preserves the field name and numeric value.

### 5.2 Snapshot and base APK handling

- Confirm `projectId` and `snapshotId` are valid and consistently propagated.
- Confirm the base APK is actually available to the staging operation.
- Handle Android Storage Access Framework `content://` URIs correctly.
- Do not assume every imported APK has a normal filesystem path.
- Use persisted URI permissions where required and supported by the app's import design.
- Copy or stream bytes safely into the app-controlled workspace.
- Do not rely on a URI after its permission has been revoked.
- Validate file size and reject empty or truncated input.
- Preserve safe path confinement under the intended project/snapshot workspace.

### 5.3 Chunk transfer and recovery

- Preserve sequential chunk writes.
- Reject unexpected offsets and overlapping writes.
- Define safe behaviour for retries and duplicate chunks.
- Resume only from an authoritative acknowledged offset.
- Ensure interrupted transfers cannot be marked complete.
- Ensure cancellation stops work and removes or quarantines incomplete output.
- Avoid leaving stale temporary files that can be mistaken for a valid staged APK.
- Preserve existing locking and concurrency protections.

### 5.4 Integrity

- Compute or obtain the expected SHA-256 from the original APK bytes.
- Verify the final staged file against the expected SHA-256.
- Verify final file size.
- Reject hash mismatches.
- Quarantine or clean up invalid output according to the existing workspace security model.
- Never disable integrity checks to make the task pass.

### 5.5 Error reporting

Return actionable errors that distinguish, where applicable:

- Missing project or snapshot.
- Missing base APK.
- Invalid offset.
- Offset mismatch.
- Invalid or expired content URI permission.
- Read failure.
- Write failure.
- Insufficient storage.
- Cancellation.
- Truncated input.
- SHA-256 mismatch.
- Unsafe path.
- Native plugin unavailable.

Do not collapse every failure into a generic `INVALID_INPUT` if a more accurate code is available.

## 6. Regression tests

Add or update tests at the TypeScript bridge, Android/native plugin, and integration levels where feasible.

| Scenario | Expected result |
|---|---|
| First chunk at offset `0` | Accepted |
| Second sequential chunk | Accepted |
| Missing offset | Clear rejection before writing |
| Negative offset | Rejected |
| Non-numeric offset | Rejected safely |
| Incorrect resumed offset | Rejected with expected current offset |
| Offset beyond current file length | Rejected |
| Interrupted transfer | Recoverable or safely cleaned |
| Cancelled transfer | No completed APK is produced |
| Corrupt base APK | Rejected or quarantined |
| SHA-256 mismatch | Rejected |
| Empty APK input | Rejected |
| Small APK under 10 MB | Successfully staged |
| Large APK over 50 MB | Successfully staged |
| SAF `content://` input | Correctly read when permission is valid |
| Revoked SAF permission | Clean, actionable failure |
| Duplicate or repeated chunk | No silent corruption |
| Concurrent writes | Serialized or safely rejected |
| Insufficient storage | Clean failure without false completion |

Tests must exercise the same call path used by the AI workforce's `native_stage_snapshot` tool. A unit test of a helper that is not used by the failing runtime path is insufficient.

## 7. Verify the complete compilation pipeline

After staging is repaired, execute the real pipeline in this order:

1. `native_stage_snapshot`
2. `native_assemble_smali`
3. `native_package_apk`
4. `native_zipalign_apk`
5. `native_sign_apk`
6. `native_verify_apk`

For each stage, verify:

- It was actually invoked.
- Its input exists and is the output of the preceding successful stage.
- Its output exists and is non-empty.
- It returns a truthful success or failure result.
- It records verifiable execution evidence.
- A failure blocks dependent stages.
- A retry does not reuse stale or corrupted outputs.

Test debug signing and user signing where configured. Verify APK integrity and signer identity. Test installation compatibility on supported Android versions.

**Do not mark any stage as successful merely because a task wrapper or AI agent reports completion.** Use actual native tool results and inspect generated artifacts.

## 8. AAPT2 limitation — preserve honest behaviour

The earlier NDK workflow only verified the stub JNI backend for the supported ABIs. It did not link the real AOSP AAPT2 static compiler backend.

Therefore:

- Do not claim real on-device AAPT2 resource compilation or linking works.
- Do not fake AAPT2 readiness.
- Preserve honest `AAPT2_NOT_PACKAGED` / `fallbackGuidance` behaviour until the real AOSP backend and required prebuilts are integrated and verified.
- Do not silently skip resource compilation while reporting a fully successful resource rebuild.
- Clearly distinguish a successful Smali/APK rebuild from a successful AAPT2 resource compile/link operation.

## 9. AI workforce coordination

Use the available agents collaboratively, with clear ownership and shared findings.

### Lead AI
- Coordinate the repair.
- Define file ownership and task dependencies.
- Prevent conflicting edits.
- Ensure the final acceptance criteria are met.

### Developer AI
- Trace the runtime staging path.
- Identify the exact root cause.
- Implement the smallest complete repair.
- Add useful error handling.

### Reviewer AI
- Independently inspect the proposed patch.
- Check for weakened validation, unsafe path handling, data loss, concurrency bugs, and false-success states.
- Review the tests and acceptance evidence.

### Research AI
- Investigate relevant Android SAF, Capacitor bridge, URI permission, and native file-transfer edge cases.
- Provide source-backed recommendations.

### Testing AI
- Add regression tests.
- Run the test suite and Android checks.
- Verify that the actual tool path is exercised.
- Report failures without masking them.

Agents must share findings and avoid duplicate or conflicting modifications. Use isolated workspaces or explicit file ownership where supported. Do not overwrite another agent's changes without review.

## 10. Build and CI requirements

Run all relevant project checks, including:

- TypeScript typecheck.
- Unit tests.
- Native Android tests.
- Web production build.
- Android debug build.
- Relevant APK build and verification tests.
- Existing GitHub Actions workflows.

Fix regressions caused by the repair.

If a new installable release is required:

- Update app version and `versionCode` consistently.
- Respect Android's version-code upgrade rules.
- Do not overwrite an existing immutable GitHub release.
- Keep signing credentials and keystore contents out of source control, logs, artifacts, and AI prompts.
- Do not publish a public production release until the mandatory release gates genuinely pass.

## 11. Documentation

Update the relevant project documentation to include:

- Confirmed root cause.
- Exact affected files and functions.
- Explanation of the broken data handoff.
- Description of the implementation.
- Regression tests added.
- Commands and workflows executed.
- Actual test and build results.
- Remaining limitations.
- Any manual physical-device checks still required.

Do not mark unexecuted tests as passed. Keep evidence redacted: remove device serial numbers, email addresses, Wi-Fi names, access tokens, notifications, and private APK contents before committing evidence.

## 12. Final completion report

Return a concise but technically complete report containing:

1. Exact root cause, supported by code references and reproduction.
2. Exact files changed.
3. Before-and-after behaviour.
4. Tests added.
5. Tests actually executed and their results.
6. Android build result.
7. Git commit SHA.
8. GitHub Actions workflow run URL.
9. APK artifact URL, if a new APK was successfully built.
10. Remaining limitations and manual checks.

If the root cause cannot be proven, state what evidence is missing. Do not invent a diagnosis or claim the issue is fixed.

## 13. Final acceptance criteria

The task is complete only when all applicable conditions below are satisfied:

- [ ] The exact runtime cause of the missing/negative offset is identified.
- [ ] The actual `native_stage_snapshot` execution path is repaired.
- [ ] First and resumed chunk offsets are correct and acknowledged.
- [ ] SAF input is handled correctly for supported import flows.
- [ ] Cancellation and interrupted writes cannot produce a false completed snapshot.
- [ ] Final staged APK size and SHA-256 are verified.
- [ ] Regression tests cover the reported failure and relevant edge cases.
- [ ] Real downstream compilation operations execute in order.
- [ ] Final APK integrity and signature verification succeed.
- [ ] Relevant CI and Android builds pass.
- [ ] Documentation and evidence reflect only verified results.

**Do not stop after identifying the issue. Diagnose, implement, test, independently review, and report the repair.**

---

# Separate execution clue for Developer AI

Send this as a follow-up message after submitting the main task:

> Focus first on tracing why `native_stage_snapshot` reaches the native `writeBuildSnapshotChunk` validator without a valid `offsetBytes`, even though `writeSnapshotFileChunked` initializes its offset to zero. Inspect the actual tool registration, argument schema, argument transformation, snapshot hydration, base APK byte retrieval, and native bridge invocation. Determine whether the failing tool uses a different staging path from the chunk-writing helper. Find the exact missing or corrupted data handoff before editing. Do not weaken validation, blindly replace `-1` with `0`, disable SHA-256 verification, or fake successful execution. Fix the actual caller and add a regression test that exercises the same runtime path.

## Recommended execution settings

- Autonomy: High, with review required before destructive operations or public release.
- Enable: Lead AI, Developer AI, Reviewer AI, Research AI, Testing AI.
- Require: shared findings, non-overlapping file ownership, and independent review.
- Do not repeatedly retry the failing compile task until the staging defect is repaired.
- Do not publish a new production release until the complete release gates pass.

# APK Inspector Studio --- Part 13: Live Update Engine

## 1. Mission

Connect saved working-copy changes from Part 12 to the preview
experience. The engine must decide, per change and per execution
strategy, whether a genuine live update is supported. If not, it must
clearly require a rebuild/reinstall/reload workflow.

**Never claim that saving a file updates a running target app unless the
target actually reflects that change and the result is verified.**
Arbitrary release APKs cannot generally be hot-patched safely on
ordinary Android devices.

## 2. Capability-first update strategy

Create a capability interface, for example: - `LiveUpdateProvider` -
`LiveUpdateCapabilities` - `UpdateRequest` - `UpdatePlan` -
`UpdateResult` - `UpdateDiagnostic` - `UpdateVerification`

Each provider must declare: - supported target types and build modes; -
supported artifact/change types; - required debug/test configuration; -
supported Android versions and environments; - whether an update is
in-place, resource reload, process restart, or rebuild-based; - rollback
support; - verification method and limitations.

Do not enable a live-update action based only on file extension. It must
be based on a real, tested provider capability for the active target and
artifact.

## 3. Update decision engine

For every saved revision: 1. Identify changed artifacts and hashes. 2.
Validate the changes using Part 12 validators. 3. Determine affected
resources/symbols where known. 4. Query the active provider's
capabilities. 5. Produce a transparent update plan. 6. Ask for
confirmation if the operation may affect a running target. 7. Apply only
the supported update operation. 8. Verify the resulting target state. 9.
Report success, partial success, failure, or rebuild required.

Possible outcomes: - `LIVE_UPDATE_SUPPORTED` - `RELOAD_REQUIRED` -
`PROCESS_RESTART_REQUIRED` - `REBUILD_REQUIRED` - `REINSTALL_REQUIRED` -
`UNSUPPORTED` - `FAILED` - `PARTIALLY_APPLIED`

Do not silently downgrade from a failed live update to an
uninstall/reinstall.

## 4. Supported update classes

Implement only update paths that are genuinely available through the
selected toolchain/provider. Examples may include: - reloadable
resources in a user-owned debug build; - a supported development
runtime's resource refresh; - reload of the inspector's own
reconstructed preview from updated working-copy artifacts.

The reconstructed preview may refresh from the working copy, but it must
remain labelled **Reconstructed Preview**. This is not proof that the
target APK changed.

For arbitrary imported APKs, default to `REBUILD_REQUIRED` unless a
tested provider explicitly supports a narrower operation.

## 5. Transaction and rollback

-   Stage changes before applying them.
-   Record pre-update and post-update artifact hashes.
-   Keep the previous working revision available.
-   If the provider supports rollback, use its documented mechanism.
-   If rollback is unavailable, say so before applying a risky update.
-   Do not delete the original APK or original extracted artifacts.
-   Do not leave a partially applied update marked successful.
-   On process death, recover the operation state and verify the actual
    target before showing a final status.

## 6. Preview synchronization

When a change is saved: - refresh the reconstructed preview from the new
working revision when the affected artifact is supported; - show a
visible "reconstructed from working copy" indicator; - preserve selected
element and code navigation where stable IDs still resolve; - invalidate
stale preview caches; - display diagnostics for unresolved resources or
failed reconstruction.

For actual preview: - show whether the active target is a debug build or
imported installed package; - run only a provider-approved update; -
verify the target state using real evidence; - otherwise show a clear
rebuild/reinstall requirement.

## 7. User experience

Present an update summary: - changed files/artifacts; - validation
results; - selected update strategy; - expected interruption/restart; -
rollback availability; - compatibility warnings.

Use clear action labels such as "Refresh reconstructed preview," "Apply
supported debug update," and "Prepare rebuild." Avoid ambiguous "Apply
live" wording when the operation is not truly live.

## 8. Testing

Test: - reconstructed-preview refresh; - supported debug update
provider; - unsupported release APK; - invalid edit; - partial provider
failure; - target process termination; - update cancellation; - rollback
success and rollback unavailable; - stale cache invalidation; - app
restart during update; - verification mismatch.

## 9. Deliverables

1.  Capability-based live-update provider architecture.
2.  Update decision planner.
3.  Reconstructed-preview refresh integration.
4.  Supported debug update adapter only where a real provider exists.
5.  Transaction, status recovery, and rollback handling.
6.  Update summary and truthful status UI.
7.  Automated tests and a compatibility matrix.

## 10. Acceptance criteria

-   The system never implies arbitrary APK hot patching is supported.
-   Every update operation is capability-checked before execution.
-   Reconstructed preview refresh is not confused with target runtime
    update.
-   Unsupported changes are routed to rebuild/reinstall requirements.
-   Partial failures and verification mismatches are visible.
-   Original APK and extracted originals remain unchanged.
-   Rollback behavior is tested and its limits disclosed.

## 11. Out of scope

Do not implement the complete APK assembly/signing/install pipeline
here. That belongs to Part 14.

## 12. Completion report

Report each update provider, supported change types, tested device/build
requirements, verification method, rollback guarantees, unsupported
cases, and test results. Do not proceed to Part 14 until the user
approves this part and all build/test checks pass.

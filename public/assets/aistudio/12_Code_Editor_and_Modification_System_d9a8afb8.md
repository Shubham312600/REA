# APK Inspector Studio --- Part 12: Code Editor and Modification System

## 1. Mission

Build a safe editing workspace for user-authorized APK project
artifacts. The editor must clearly distinguish original source (if
supplied), generated/decompiled representations, and editable project
copies. All modifications must be reversible and must never alter the
imported original APK.

This part creates and validates edits. It does not yet promise that
every edit can be applied to a running process or rebuilt successfully;
live update and rebuilding are handled in Parts 13--14.

## 2. Editing support matrix

Support editing only for formats and artifact types with a defined,
tested write-back path: - text XML and decoded Android resource XML; -
text resources such as strings or configuration files; - Smali source
where the selected assembler supports the relevant syntax; - other text
assets only when safe and explicitly editable.

Java-like decompiled output is generally a read-only representation
unless a real Java source reconstruction/compilation pipeline is
implemented and validated. Do not let users edit a decompiled Java view
and imply that those changes automatically modify DEX.

Binary resources, compiled DEX, native libraries, encrypted assets, and
unsupported formats should be read-only or handled by a dedicated,
validated editor/patcher. Never display an enabled Save button for an
artifact with no write-back implementation.

## 3. Immutable original and working-copy model

Maintain three clearly separated layers: 1. **Original APK and extracted
originals** --- immutable. 2. **Working project copy** --- editable
artifacts and metadata. 3. **Generated build outputs** --- created later
by the build pipeline.

At import time, record stable artifact identities and cryptographic
hashes. Editing must create a new working revision rather than overwrite
the original. Provide a visible "Original" versus "Working Copy"
indicator.

Do not modify files outside the app-private project workspace. Prevent
path traversal, symlink escape, and unsafe archive paths.

## 4. Editor experience

Implement: - syntax-aware editor for supported text formats; - syntax
highlighting and line numbers where applicable; - find/replace with
preview; - undo/redo; - dirty-state indicator; - save and discard; -
diff view against original extracted text; - validation diagnostics; -
read-only explanation for unsupported formats; - navigation to
referenced resources and symbols where reliable.

On phones, provide a focused editor with collapsible project tree and
diagnostics panel. Preserve cursor, selection, scroll position, and
unsaved changes during safe layout changes.

## 5. Validation before save

Each editable artifact type must have a validator: - XML well-formedness
and supported Android resource constraints; - resource reference
validation where available; - Smali syntax/assembly validation using a
compatible toolchain; - text encoding and line-ending checks; - path and
size validation; - cross-reference checks where feasible.

Validation must return structured diagnostics with severity, location,
and explanation. Do not silently rewrite user content to make it pass.
Offer explicit formatting or repair actions with a preview.

Saving a syntactically valid file does not guarantee that the APK can be
rebuilt or that the target app will behave correctly. State this
clearly.

## 6. Revision history and rollback

-   Create revisions for saved changes.
-   Record artifact ID, revision ID, timestamp, content hash, and
    validation status.
-   Provide diff between revisions.
-   Allow restore of a prior revision without deleting history.
-   Support discard of unsaved edits.
-   Make multi-file changes transactional where practical; do not leave
    a partially applied edit set.

## 7. Change impact analysis

Before saving or preparing a build, show known dependencies: -
referenced resources; - manifest references; - affected layouts or
values; - related classes/symbols; - known build implications.

Impact analysis must be evidence-based. Label uncertain relationships as
possible impacts. Do not claim complete dependency discovery where
reflection or dynamic resource lookup may exist.

## 8. Editor-to-preview synchronization contract

Prepare stable change events for Part 13: - project ID and working
revision; - artifact ID and revision; - content hash; - change type; -
affected resource/symbol IDs when known; - validation result.

The editor must not directly mutate a running target process. It must
not pretend the preview changed after a file save. Part 13 decides
whether a real supported live update exists or whether a rebuild is
required.

## 9. Security and robustness

-   Treat imported content as untrusted.
-   Enforce file size, encoding, and parsing limits.
-   Avoid executing scripts, build hooks, or target code during editing.
-   Never run shell commands constructed from user-controlled file
    content.
-   Keep toolchain invocation behind a controlled adapter with validated
    arguments.
-   Do not allow editing of the original APK binary in place.
-   Ensure autosave, if implemented, writes only to the working copy and
    is recoverable.
-   Protect against crashes during save with atomic file replacement
    where supported.

## 10. Testing

Test: - supported XML and Smali edits; - unsupported Java-like edit
attempt; - malformed content diagnostics; - undo/redo; - multi-file
transaction rollback; - revision history and restore; - dirty-state and
discard; - encoding and large-file limits; - path traversal attempts; -
app process death during save; - original APK hash unchanged after every
operation.

## 11. Deliverables

1.  Immutable-original/working-copy revision model.
2.  Format capability registry.
3.  Editors for supported XML, text resources, and Smali.
4.  Read-only handling for unsupported formats.
5.  Validation and diagnostics framework.
6.  Diff, undo/redo, save/discard, and revision history.
7.  Change impact analysis.
8.  Stable change-event contract for Part 13.
9.  Security, persistence, and regression tests.

## 12. Acceptance criteria

-   Original APK and extracted originals remain byte-for-byte unchanged.
-   Every editable format has a real, tested write-back path.
-   Unsupported formats are visibly read-only.
-   Decompiled Java-like output is not falsely presented as rebuildable
    source.
-   Invalid edits produce actionable diagnostics.
-   Undo/redo and revision restore work correctly.
-   A saved edit does not claim to update a running app.
-   Tests verify rollback, atomic save, and original-hash integrity.

## 13. Out of scope

Do not implement hot patching, live runtime updates, final APK assembly,
signing, or installation. Those belong to Parts 13--14.

## 14. Completion report

Report editable formats, read-only formats and reasons,
validators/toolchain versions, revision design, original-hash test
results, security tests, and known limitations. Do not proceed to Part
13 until user approval and all build/test checks pass.

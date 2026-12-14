# Part 04 --- APK Extraction Engine

## Project

**APK Inspector Studio**

## Prerequisites

-   Part 01 architecture is complete.
-   Part 02 UI is complete.
-   Part 03 import, validation, metadata, and project persistence pass
    all acceptance tests.

Read the existing importer and storage implementation. Extend it; do not
create a competing import pipeline.

## Objective

Build a safe, incremental extraction engine that reads validated APK
projects and extracts the artifacts needed by later decompilation,
resource inspection, preview reconstruction, and native-library
analysis.

This phase extracts and indexes files. It does not decompile DEX,
execute APK code, install the target, or modify the original APK.

## Extraction scope

### A. Manifest

-   Preserve original binary manifest artifact.
-   Decode manifest into a structured representation where supported.
-   Extract package, components, permissions, intent filters, SDK
    declarations, application attributes, and metadata.
-   Preserve unknown attributes and raw data when possible.
-   Record parser warnings and decoding limitations.

### B. DEX files

-   Identify all DEX entries.
-   Extract each DEX file separately.
-   Preserve original DEX bytes.
-   Record file name, size, SHA-256, and stable artifact ID.
-   Support `classes.dex`, `classes2.dex`, and further numbered DEX
    files.
-   Do not assume a fixed maximum DEX count.
-   Do not attempt code decompilation in this phase.

### C. Resources

Extract and preserve: - `resources.arsc`. - `res/` tree. - Drawable
assets. - Mipmap assets. - XML resources. - Raw resources. - Values
resources. - Fonts and other packaged resources.

Preserve original relative paths and file bytes. Do not silently flatten
directories or overwrite duplicate names.

### D. Assets

-   Extract `assets/` while preserving paths.
-   Record file metadata.
-   Apply archive path validation.
-   Do not execute scripts, HTML, binaries, or other extracted content.

### E. Native libraries

-   Identify `lib/<abi>/*.so`.
-   Preserve original library bytes.
-   Record ABI, filename, size, SHA-256, and relative path.
-   Detect unknown ABI folders without rejecting the entire APK.
-   Do not load or execute extracted native libraries.

### F. Other packaged entries

-   Preserve relevant package entries that later tools may need.
-   Classify entries as known, unknown, or unsupported.
-   Avoid extracting unnecessary duplicate metadata.
-   Maintain a manifest of every extracted artifact.

## Extraction architecture

Implement an incremental pipeline:

``` text
Validated Project
      |
      v
Extraction Planner
      |
      v
Safe Archive Reader
      |
      v
Entry Classifier
      |
      +---- Manifest
      |
      +---- DEX files
      |
      +---- Resources
      |
      +---- Assets
      |
      +---- Native libraries
      |
      +---- Other entries
      |
      v
Artifact Registry
      |
      v
Extraction Report
```

## Artifact registry

Every extracted artifact must have: - Stable artifact ID. - Project
ID. - Artifact category. - Original archive entry path. - Safe relative
output path. - Size. - SHA-256. - Extraction status. - Parser/decoder
status where applicable. - Warning list. - Creation timestamp.

Use relative paths within an app-private project directory. Never trust
an archive entry path as a filesystem destination without validation.

## Safety requirements

-   Revalidate archive entries even if Part 03 already validated the
    container.
-   Reject absolute paths, traversal sequences, drive prefixes, and
    unsafe separators.
-   Verify normalized output path remains beneath the project extraction
    root.
-   Enforce per-entry and total decompressed-size limits.
-   Enforce entry-count and compression-ratio limits.
-   Stream extraction.
-   Check available storage before and during extraction.
-   Support cancellation and cleanup.
-   Write to temporary files and atomically finalize where possible.
-   Do not overwrite an existing artifact without an explicit versioned
    replacement policy.
-   Preserve the original APK.
-   Never execute extracted content.

## Performance requirements

-   Use bounded concurrency.
-   Avoid loading entire DEX files, resources, or native libraries into
    memory unnecessarily.
-   Report progress by phase and byte/entry counts where practical.
-   Allow extraction cancellation.
-   Resume only when the extraction state can be verified safely;
    otherwise restart cleanly.
-   Keep UI responsive.
-   Do not perform extraction on the main thread.

## Extraction status model

Use explicit states: - QUEUED - PREPARING - EXTRACTING - VERIFYING -
COMPLETED - COMPLETED_WITH_WARNINGS - CANCELLED - FAILED

Show truthful progress. Do not invent percentages when total work cannot
be measured.

## UI requirements

Project detail screen should display: - Extraction status. - Extracted
DEX count. - Resource count/size. - Asset count/size. - Native library
count and ABIs. - Manifest decoding status. - Warnings. - Retry
extraction action. - Open available artifacts action.

Each category should open a browsable file/artifact list. Actual code
browsing and decompilation belong to Part 05.

## Database and storage

Extend existing project/artifact models using migrations. - Do not drop
user data. - Use transaction-safe updates. - Store extraction reports. -
Store artifact metadata in Room. - Store artifact bytes in app-private
project directories. - Provide a cleanup policy for incomplete temporary
artifacts. - Verify that database references point to existing files.

## Testing requirements

Test: - Single-DEX APK. - Multi-DEX APK. - APK with large resource
tree. - APK with assets. - APK with native libraries for multiple
ABIs. - Unknown archive entries. - Duplicate names. - Path traversal
attempts. - Absolute path attempts. - Excessive decompressed size. -
Cancellation mid-extraction. - Low-storage failure. - Interrupted
extraction. - Re-extraction and artifact versioning. - Hash
verification. - Database/file consistency after failure.

Use fixtures only. Never execute test APKs.

## Non-goals

Do not implement: - JADX integration. - Java-like decompilation. - Smali
disassembly or editing. - Reconstructed UI rendering. - Actual target
execution. - Runtime instrumentation. - APK rebuilding or signing. -
Native library execution.

## Acceptance criteria

-   All supported artifact categories are extracted correctly.
-   Multi-DEX APKs are fully enumerated.
-   Original artifact bytes and hashes are preserved.
-   Archive paths cannot escape the project directory.
-   Resource limits are enforced.
-   Cancellation and failure leave no unsafe partial state.
-   Extraction results persist after app restart.
-   Existing project/import functionality remains intact.
-   UI displays actual extraction results.
-   All tests pass.

## Required final report

Report: - Extraction categories implemented. - Artifact registry
schema. - Storage layout. - Security and resource limits. - Performance
measurements on test fixtures. - Test results. - Known extraction
limitations. - Exact next steps for Part 05.

Do not begin Part 05 until Part 04 acceptance criteria pass.

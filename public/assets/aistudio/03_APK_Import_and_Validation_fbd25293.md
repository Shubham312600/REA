# Part 03 --- APK Import and Validation

## Project

**APK Inspector Studio**

## Prerequisites

-   Part 01 foundation passes its acceptance tests.
-   Part 02 dashboard and navigation are complete.
-   Read existing storage, database, security, and UI implementations
    before changing anything.

## Objective

Implement a secure, reliable APK import workflow using Android's Storage
Access Framework. Create persistent local project records and validate
APK containers without installing or executing them.

## Supported input formats

Initial support: - `.apk` - `.apks` (split APK archive) - `.xapk`
(container format, subject to format validation)

Do not claim support for a format unless the importer can validate and
process its actual structure. Unknown or malformed containers must
produce a clear unsupported/invalid result.

## Import workflow

1.  User taps Import APK.
2.  Open Android document picker.
3.  User selects a file.
4.  Obtain a persistable URI permission when the provider supports it
    and when long-term access is needed.
5.  Read metadata and calculate SHA-256.
6.  Validate file/container structure.
7.  Apply configured resource limits.
8.  Create a project record.
9.  Copy or retain the source through a documented storage strategy.
10. Show an import summary.
11. Allow the user to open the project in the analysis workspace.

Do not automatically install or launch the APK.

## Validation requirements

### A. File validation

-   Verify the selected URI can be read.
-   Handle revoked permissions and missing source files.
-   Detect empty files.
-   Detect incorrect extensions and mismatched file signatures.
-   Handle read errors and provider timeouts.
-   Avoid loading entire large files into memory.

### B. APK structure validation

Check for: - Valid ZIP container structure. - `AndroidManifest.xml`
presence. - At least one valid DEX file where expected. -
`resources.arsc` when present/expected. - Native library directories
when present. - Duplicate or suspicious archive paths. - Corrupt ZIP
entries. - Unsupported compression methods.

Do not reject unusual but potentially valid APKs solely because optional
files are missing. Use warnings where appropriate.

### C. Split APK validation

For `.apks` and supported XAPK formats: - Identify base APK. - Identify
configuration splits. - Identify feature splits where represented. -
Validate each contained APK separately. - Record relationships between
splits. - Detect missing or conflicting package/version information. -
Do not treat the archive as a single ordinary APK. - Do not attempt
installation in this phase.

### D. Metadata extraction

Extract available metadata: - File name. - File size. - SHA-256. -
Package name. - Version name and version code. - Minimum SDK and target
SDK. - Manifest application label when recoverable. - DEX file count. -
Native ABIs. - Split information. - Import timestamp.

Metadata extraction should use a reliable parser appropriate to binary
Android manifests. Do not assume Android's installed-package APIs can
inspect an uninstalled APK in every supported Android version; use a
suitable APK parsing library or a carefully tested parser.

### E. Resource limits and safety

-   Stream files instead of reading large archives entirely into memory.
-   Enforce configurable maximum input size.
-   Enforce maximum archive entry count.
-   Enforce maximum decompressed size.
-   Enforce compression-ratio limits.
-   Prevent ZIP path traversal.
-   Reject absolute paths and unsafe path components.
-   Write only beneath an app-private project directory.
-   Verify canonical output paths before writing.
-   Handle decompression bombs and malformed metadata.
-   Use background processing for expensive validation.
-   Allow cancellation.
-   Clean up incomplete temporary files.

Keep the original imported source unchanged. Analysis and future editing
must use a separate working copy.

## Data model

Create or extend persistent models for:

### Project

-   Stable project ID.
-   Display name.
-   Source URI/reference.
-   Internal source-copy path, if copied.
-   SHA-256.
-   Container type.
-   Package name, nullable until extracted.
-   Version name/code, nullable.
-   Import date.
-   File size.
-   Validation status.
-   Warning/error summary.
-   Project state.

### ProjectArtifact

-   Artifact ID.
-   Parent project ID.
-   Artifact type: base APK, split APK, extracted metadata, or other
    supported type.
-   Relative private path.
-   SHA-256.
-   Size.
-   Split identifier, when available.

Do not store arbitrary unvalidated paths from archive metadata as
trusted file paths.

## UI requirements

Create a complete import flow: - File picker launch. - Import
progress. - Cancel action. - Validation result. - Metadata summary. -
Warning list. - Retry option. - Open project action. - Clear error
messages.

Project cards should use extracted metadata rather than hardcoded
values.

## Error handling

Handle: - Invalid APK. - Unsupported archive. - Missing base APK. -
Corrupt ZIP. - Permission revoked. - Insufficient storage. - File too
large. - Resource limit exceeded. - Cancellation. - Database failure. -
Extraction failure.

The user should know whether the source file was retained, copied, or
rejected.

## Non-goals

Do not implement: - APK installation. - APK execution. - DEX
decompilation. - Smali editing. - Runtime instrumentation. - Rebuilding
or signing. - Network traffic interception. - Database extraction from
another app.

## Testing requirements

Create fixtures for: - Small valid APK. - Multi-DEX APK. - APK with
native libraries. - Split APK archive. - Valid supported XAPK fixture. -
Corrupt ZIP. - Empty file. - Wrong extension. - ZIP path traversal
attempt. - Excessive entry count. - Excessive decompressed size. -
Missing manifest. - Revoked URI permission. - Low-storage failure where
testable.

Tests must not execute the fixture APKs.

## Acceptance criteria

-   User can import a valid APK using the system picker.
-   Import survives app restart according to the chosen storage
    strategy.
-   Metadata is extracted correctly for supported fixtures.
-   SHA-256 is reproducible.
-   Split relationships are represented correctly.
-   Malformed archives fail safely.
-   Resource limits prevent uncontrolled memory/disk use.
-   Original input is never modified.
-   No APK is installed or executed.
-   Project list reflects real imported projects.
-   Tests pass.

## Required final report

Report: - Supported formats and exact limitations. - Parser/library
choices and licenses. - Validation rules and resource limits. - Metadata
fields successfully extracted. - Storage strategy. - Test fixtures and
results. - Known unsupported cases. - Exact next steps for Part 04.

Do not begin Part 04 until Part 03 acceptance criteria pass.

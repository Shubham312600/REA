# APK Inspector Studio --- Part 05: Decompiler Engine

## 1. Mission

Implement a reliable, modular decompilation pipeline that converts APK
bytecode and packaged resources into inspectable representations. The
engine must be honest about what can and cannot be reconstructed. It
must never claim that decompiled output is the original source code.

This part follows Parts 01--04. Reuse the project architecture,
validated APK workspace, extraction results, storage rules, and
job/status infrastructure already established. Do not replace working
modules with parallel implementations.

## 2. Core requirements

### 2.1 DEX analysis and decompilation

-   Discover every `classes*.dex` file in the validated APK extraction.
-   Support multidex APKs and preserve the original DEX filename and
    class origin.
-   Parse DEX structures safely: strings, types, prototypes, fields,
    methods, class definitions, annotations, and instruction streams.
-   Produce a navigable Java-like decompiled view where the selected
    decompiler supports the bytecode.
-   Provide Smali as a lower-level, more faithful representation of DEX
    instructions.
-   Preserve class, method, field, and source-location relationships
    where available.
-   Handle obfuscated names without pretending to recover their original
    names.
-   Clearly label generated Java-like output as **decompiled /
    reconstructed**, not original source.

### 2.2 Decompiler provider architecture

Create a provider interface so engines can be replaced or upgraded
without rewriting the UI: - `DecompilerProvider` - `DecompileRequest` -
`DecompileResult` - `DecompilerCapabilities` - `DecompilerDiagnostic` -
`DecompilerVersionInfo`

A provider must declare supported input versions, output formats, known
limitations, and whether it supports cancellation. Keep tool-specific
code behind adapters. Do not scatter direct library calls across screens
or ViewModels.

### 2.3 Resource and XML decoding

-   Decode Android binary XML into readable XML where possible.
-   Decode resource tables and map resource IDs to names and values.
-   Preserve original binary files in the immutable extraction area.
-   Provide readable previews for strings, dimensions, colors, styles,
    themes, arrays, and other supported resource types.
-   Preserve unknown or unsupported resource entries and show their IDs
    rather than dropping them.
-   Keep `res/` resources separate from `assets/`; do not misclassify
    arbitrary assets as Android resources.

### 2.4 Metadata and source mapping

-   Maintain stable identifiers linking decompiled classes/methods to
    DEX file, descriptor, access flags, and instruction offsets.
-   Where line-number metadata exists, expose it as bytecode/source
    mapping.
-   If line information is absent, show the limitation explicitly.
-   Retain mapping files if supplied by the user, such as R8/ProGuard
    mappings, and apply them only when the user explicitly selects the
    correct mapping.
-   Never invent source line numbers or symbol names.

## 3. User experience

Create a decompilation status surface with: - queued, running,
completed, partially completed, cancelled, and failed states; - per-DEX
progress and overall progress; - warnings and recoverable errors; -
elapsed time and cancellation where supported; - a clear distinction
between "decompilation completed" and "all classes successfully
decompiled."

The code viewer must support: - syntax highlighting; - class and method
navigation; - copy and select text; - search within the current class; -
jump to Smali for the same method; - display of original descriptor and
DEX origin; - warning banners for incomplete or approximate output.

## 4. Reliability and safety

-   Run parsing/decompilation on background dispatchers or managed
    workers, never on the main UI thread.
-   Enforce configurable limits for file size, class count, method
    count, recursion depth, memory, and execution time.
-   Check cancellation regularly during long-running stages.
-   Treat malformed DEX, XML, and resource tables as untrusted input.
-   Catch errors at module boundaries and return structured diagnostics;
    do not silently skip failures.
-   Avoid extracting or executing APK code as part of decompilation.
-   Do not load target APK native libraries into the inspector process.
-   Prevent path traversal and unsafe output paths.
-   Keep generated output in the app-private working workspace.

## 5. Data model expectations

Use typed models rather than passing raw maps between layers. At minimum
represent: - APK module / DEX artifact; - class descriptor and display
name; - field and method metadata; - decompiled source document; - Smali
document; - resource entry; - diagnostic and warning; - decompilation
job and stage status.

Persist job metadata and generated-output references so the user can
close and reopen a project without rerunning successful stages
unnecessarily. Cache keys must include input artifact identity,
provider/version, configuration, and relevant mapping-file identity.

## 6. Deliverables

1.  DEX inventory and parsing integration.
2.  Provider-based decompiler adapter.
3.  Java-like decompiled document generation.
4.  Smali generation or integration with a suitable existing tool.
5.  Binary XML/resource decoding integration.
6.  Stable metadata and mapping records.
7.  Progress, cancellation, diagnostics, and retry behavior.
8.  Tests using valid, multidex, obfuscated, malformed, and partially
    unsupported fixtures.
9.  A short technical report documenting selected libraries, licenses,
    versions, limitations, and device compatibility.

## 7. Acceptance criteria

-   A normal supported APK can be decompiled without blocking the UI.
-   Multidex contents are discoverable and are not silently omitted.
-   The user can navigate from a class to its methods and inspect
    corresponding Smali.
-   Unsupported classes/resources produce visible diagnostics and do not
    crash the project.
-   The original extracted artifacts remain unchanged.
-   Cancellation and retry do not corrupt previously completed outputs.
-   Generated Java-like source is clearly identified as reconstructed
    output.
-   Tests prove that malformed input is handled safely.
-   No fake class, method, line number, or successful decompilation
    result is generated.

## 8. Out of scope

Do not implement the full code explorer/search experience here; that is
Part 06. Do not implement reconstructed UI preview, runtime execution,
editing, rebuilding, or deployment in this part.

## 9. Completion report

Before declaring Part 05 complete, report: - modules/files created or
changed; - decompiler and parser versions/licenses; - formats and DEX
versions tested; - supported and unsupported cases; - test commands and
actual results; - known limitations; - any remaining blockers.

Do not begin Part 06 until the app builds, tests pass, and the user has
reviewed the result.

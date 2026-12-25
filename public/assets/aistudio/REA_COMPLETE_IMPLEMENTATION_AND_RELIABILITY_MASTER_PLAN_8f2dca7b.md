# REA --- Complete Feature Implementation, Reliability, Integrity & Production Upgrade Specification

**Repository:** `Shubham312600/REA`\
**Application:** REA / APK Inspector Studio\
**Document purpose:** A single, implementation-ready master
specification for Google AI Studio or an engineering agent to audit,
complete, test, and harden the repository.\
**Baseline reviewed:** GitHub `main` branch, 25 December 2026\
**Current package version observed:** `1.23.1`\
**Current architecture observed:** React 19 + TypeScript + Vite +
Capacitor 9.1.1, with a browser-first analysis application packaged into
an Android WebView.

------------------------------------------------------------------------

## 0. Non-negotiable instructions for the implementation agent

This document is a work specification, not permission to pretend that
unavailable functionality exists.

1.  **Inspect before editing.** Read the current repository, every
    source directory, all tests, package scripts, workflow files,
    Android generation scripts, and documentation. Build a
    feature-to-code map before changing anything.
2.  **Preserve working functionality.** Do not replace a functioning
    parser, decompiler, editor, storage engine, security check, or
    screen merely because a new implementation is easier to generate.
3.  **No fake completion.** A button, card, status badge, progress bar,
    toast, sample chart, generated event, or hard-coded success message
    is not proof that a capability works.
4.  **No fake evidence.** Never label synthetic events, simulated
    measurements, static predictions, or sample APK metadata as observed
    runtime evidence.
5.  **No silent fallbacks.** If a native provider, parser, signing tool,
    emulator, device, or permission is unavailable, report the exact
    limitation and keep the operation disabled or explicitly
    static-only.
6.  **No fake data in production.** Remove demonstration data from
    normal user flows. Keep fixtures only in isolated test files and
    label them as fixtures.
7.  **Do not weaken security to make a demo pass.** Keep the original
    APK read-only, do not execute imported DEX or native libraries, do
    not bypass Android sandboxing, and do not introduce arbitrary shell
    execution.
8.  **Do not invent APIs or Android capabilities.** Verify each Android
    API, permission, SDK requirement, library, and toolchain against
    current official documentation and the actual build environment.
9.  **Do not claim a feature is complete from TypeScript compilation
    alone.** Require unit tests, integration tests, Android device tests
    where relevant, and evidence from a real operation.
10. **Do not make a large unreviewable rewrite.** Implement in small
    phases, keep the app buildable after each phase, and provide a
    file-by-file change report.
11. **Never overwrite release signing credentials.** Do not print, log,
    upload, commit, or request private keystore bytes or passwords. Keep
    the established release key stable for future updates.
12. **Do not change application ID or signing identity** unless the
    owner explicitly approves it. Changing either can break upgrade
    compatibility.
13. **Do not mark a phase complete** until all acceptance criteria in
    that phase pass.
14. **Do not claim this document itself proves current bugs.** The
    source observations below are based on repository inspection; the
    agent must reproduce and verify each issue in the current checkout.

### Required final delivery report

For every feature, return:

-   Status: `IMPLEMENTED_AND_VERIFIED`, `IMPLEMENTED_LIMITED`,
    `PARTIAL`, `NOT_IMPLEMENTED`, `BLOCKED_BY_PLATFORM`, or `FAILED`.
-   Source files inspected and changed.
-   Exact implementation details.
-   Tests added and tests actually executed.
-   Device/API level and hardware used for device tests.
-   Evidence source: actual device, actual imported APK, deterministic
    fixture, or synthetic demonstration.
-   Known limitations.
-   Build result and artifact identity.
-   Remaining work.

Never use the words "fully working", "production ready", "real-time",
"native", "secure", "verified", or "passed" unless the evidence supports
that exact claim.

------------------------------------------------------------------------

# 1. Repository baseline and architecture facts

## 1.1 Observed project structure

The reviewed repository contains the following major areas:

``` text
REA/
├── .env.example
├── .github/
│   └── workflows/
│       ├── android-apk.yml
│       └── ci.yml
├── capacitor.config.ts
├── docs/
│   ├── ANDROID_APK_BUILD_AND_SIGNING.md
│   ├── APK_EXTRACTION_ENGINE.md
│   ├── APK_IMPORT_AND_VALIDATION.md
│   ├── ARCHITECTURE.md
│   ├── DECOMPILER_ENGINE_REPORT.md
│   ├── DEVELOPMENT.md
│   ├── RELEASE_CHECKLIST.md
│   ├── SECURITY.md
│   ├── SECURITY_MODEL.md
│   ├── UI_AND_DASHBOARD.md
│   └── implementation/
├── package.json
├── scripts/
│   └── configure-android-release.mjs
├── src/
│   ├── App.tsx
│   ├── components/
│   ├── core/
│   ├── engines/
│   ├── screens/
│   └── state/
├── tsconfig.json
└── vite.config.ts
```

The Android project is generated during the workflow; there was no
committed `android/` directory in the reviewed repository tree. Do not
assume that native Java/Kotlin implementation exists merely because a
generated APK exists.

### Core implementation files observed

**Core** - `src/core/capabilities.ts` - `src/core/nativeBridge.ts` -
`src/core/models.ts` - `src/core/security.ts` - `src/core/storage.ts` -
`src/core/advancedStorage.ts` - `src/core/editorStorage.ts` -
`src/core/liveUpdateStorage.ts` - `src/core/logger.ts`

**Engines** - `src/engines/apkEngine.ts` -
`src/engines/binaryXmlDecoder.ts` - `src/engines/decompilerEngine.ts` -
`src/engines/explorerEngine.ts` - `src/engines/editorEngine.ts` -
`src/engines/callGraphEngine.ts` - `src/engines/previewEngine.ts` -
`src/engines/runtimeEvidenceEngine.ts` -
`src/engines/securityPostureEngine.ts` -
`src/engines/advancedInspectionEngine.ts` -
`src/engines/elfInspectorEngine.ts` -
`src/engines/rebuildPipelineEngine.ts` -
`src/engines/liveUpdateEngine.ts` - `src/engines/reliabilityEngine.ts`

**Screens** - `src/screens/ActualPreviewScreen.tsx` -
`src/screens/AdvancedToolsScreen.tsx` -
`src/screens/CodeEditorScreen.tsx` -
`src/screens/CodeExplorerScreen.tsx` -
`src/screens/DecompilerScreen.tsx` - `src/screens/ImportScreen.tsx` -
`src/screens/RuntimeMonitorScreen.tsx` -
`src/screens/LiveUpdateScreen.tsx` -
`src/screens/ReconstructedPreviewScreen.tsx` -
`src/screens/DiagnosticsScreen.tsx` - plus home, projects, workspace,
settings, history, and project detail screens.

**Dependencies observed in `package.json`** - React `^19.1.0` - React
DOM `^19.1.0` - Capacitor Android/Core/CLI `9.1.1` - `fflate` `^0.8.2` -
`lucide-react` `^0.511.0` - TypeScript `^5.8.3` - Vite `^6.3.5` -
Tailwind CSS Vite integration `^4.1.7`

The observed package scripts include `dev`, `build`, `preview`, `lint`,
`typecheck`, `check`, `android:init`, `android:sync`, and
`android:open`. The current `package.json` did not expose a standard
`test` script. The agent must inspect CI and test tooling and create a
reliable, documented test command rather than assuming test files
execute automatically.

## 1.2 Important architecture correction

The current repository is a **React/Vite web application packaged by
Capacitor**. It is not currently a complete native Kotlin APK
reverse-engineering workstation.

That means:

-   TypeScript engines can inspect uploaded APK bytes and reconstruct
    views.
-   A browser/WebView can provide a user-selected file picker and
    browser storage.
-   A browser cannot install an arbitrary APK into Android, read another
    app's private data, attach to arbitrary app processes, capture
    device-wide Logcat, create a real Android virtual device, or execute
    a target APK as a native app.
-   Capacitor does not automatically provide these capabilities. They
    require explicit native Android implementation and carefully scoped
    Android APIs.
-   A successful Capacitor APK build proves that the wrapper compiled.
    It does not prove that the tools inside REA can install, execute,
    rebuild, sign, or dynamically debug another APK.

## 1.3 Documentation inconsistency that must be corrected

The current `docs/ARCHITECTURE.md` describes a Jetpack Compose/Kotlin
application with Room, DataStore, ViewModels, and a native `:app`
module. The reviewed live repository is React/TypeScript/Vite/Capacitor
and does not contain the described committed Android source tree.

This is a documentation integrity issue. Do not copy the Kotlin
architecture into the app without a deliberate migration decision.

Required correction: 1. Rewrite the architecture document to describe
the actual React/TypeScript/Capacitor architecture. 2. Document the
generated Android wrapper separately from the web application. 3.
Identify which features run in TypeScript, which run in a Web Worker,
which run in Android native code, and which require a separate host or
emulator. 4. Add a source-of-truth architecture diagram. 5. Mark planned
native components as planned, not existing. 6. Keep historical design
proposals in a clearly labelled archive rather than presenting them as
current implementation.

------------------------------------------------------------------------

# 2. Feature status model and evidence rules

Use one shared capability model. Do not calculate a green status merely
because a screen or TypeScript function exists.

## 2.1 Required statuses

  -----------------------------------------------------------------------
  Status                              Meaning
  ----------------------------------- -----------------------------------
  `IMPLEMENTED_AND_VERIFIED`          Actual feature operation works and
                                      all relevant tests/evidence pass.

  `IMPLEMENTED_LIMITED`               Real implementation exists but has
                                      documented platform, format, size,
                                      or workflow limitations.

  `PARTIAL`                           Some steps work, but the full
                                      user-visible operation does not.

  `NOT_IMPLEMENTED`                   No functional implementation
                                      exists.

  `BLOCKED_BY_PLATFORM`               Correctly unavailable in the
                                      current runtime/platform.

  `FAILED`                            An attempted operation failed. Show
                                      the failure and diagnostics.
  -----------------------------------------------------------------------

A separate evidence type is mandatory:

-   `OBSERVED_DEVICE`: measured or captured from a real connected
    Android device.
-   `OBSERVED_TARGET`: collected from the actual authorized target
    application/process.
-   `STATIC_ANALYSIS`: derived from APK bytes without executing the
    target.
-   `RECONSTRUCTED`: a visual approximation generated from static
    resources.
-   `SYNTHETIC_FIXTURE`: generated solely for tests.
-   `SIMULATED`: a simulation, never actual device/target evidence.
-   `UNAVAILABLE`: no evidence source is connected.

## 2.2 Status must be derived from capability providers

Implement a single capability registry with: - capability ID and display
name; - supported platforms; - provider ID and provider version; -
provider availability; - required permissions; - current permission
grants; - tested API-level range; - supported input types; - evidence
type; - last successful self-test; - last failure; - limitations; -
status and status reason.

Do not duplicate status logic in individual screens.

## 2.3 No false green checks

A check must be green only when the underlying check actually ran and
passed. Examples:

-   "Native ABI coverage: PASS" is not justified by merely finding
    `lib/arm64-v8a` in an archive. That only proves an ABI directory
    exists. A real compatibility claim needs target ABI, device ABI,
    library architecture parsing, and loadability caveats.
-   "Launcher activity: PASS" must be based on a correctly parsed
    exported/enabled launcher component and, for a runtime launch claim,
    a real launch result.
-   "Multi-window: PASS" must not be inferred from a manifest resizeable
    flag alone. Static manifest support and actual device multi-window
    behavior are different checks.
-   "SDK compatibility: PASS" must show `minSdk`, `targetSdk`, `maxSdk`
    if present, device API, and the precise rule evaluated.
-   "Signature valid" must come from cryptographic verification of the
    signing scheme and certificate chain/block, not merely finding a
    signature-related ZIP entry or signing block.
-   "Installed" must be confirmed by PackageManager after the install
    session commits.
-   "Running" must be confirmed from an authorized runtime provider, not
    a timer in the UI.

Every result should include: - what was checked; - how it was checked; -
input/target identity; - evidence source; - timestamp; - result; -
limitation; - expandable technical detail.

------------------------------------------------------------------------

# 3. Feature inventory: what exists and what must be completed

This section intentionally distinguishes existing static-analysis
foundations from missing native execution.

## 3.1 APK import and validation

**Existing foundation observed:** `src/engines/apkEngine.ts`,
`src/core/security.ts`, `src/screens/ImportScreen.tsx`, and
import/validation tests. The engine includes ZIP magic-byte checks, path
auditing, duplicate normalized path checks, case-collision warnings,
entry/total size controls, and APK/APKS/XAPK-specific handling.

### Complete the following

1.  Stream input into bounded storage instead of reading every large
    archive fully into memory.
2.  Add progress and cancellation at every stage.
3.  Validate the ZIP central directory before decompression.
4.  Validate local file headers against central-directory metadata.
5.  Detect truncated archives, overlapping entries, invalid CRC,
    unsupported compression, malformed extra fields, encrypted entries,
    and inconsistent sizes.
6.  Detect duplicate paths, Unicode normalization collisions, case
    collisions, absolute paths, drive paths, `..`, NUL bytes, and
    symlink-like entries.
7.  Add a configurable archive-entry count, nesting-depth, per-file
    size, total decompressed size, compression ratio, and
    processing-time budget.
8.  Avoid decompression bombs and CPU exhaustion.
9.  Validate every nested APK in APKS/XAPK containers independently.
10. Verify that split APKs agree on package name, version code, signing
    certificate where possible, and split metadata.
11. Detect missing base split, duplicate base split, duplicate split
    IDs, invalid configuration splits, and mismatched versions.
12. Treat XAPK `manifest.json` paths as untrusted metadata. Never write
    to a path supplied by that manifest without canonical path
    validation.
13. Keep OBB files as inert artifacts; do not unpack or execute them by
    default.
14. Add content-based type detection. File extension and MIME type are
    hints, not proof.
15. Calculate SHA-256 for the exact original file bytes and every
    extracted artifact where appropriate.
16. Store import provenance: original filename, byte size, hash,
    selected URI/source, timestamp, parser version, and import warnings.
17. Re-import identical content by hash without creating confusing
    duplicate projects; offer open existing, import copy, or compare.
18. Do not mark import as successful until all required validation and
    persistence transactions commit.
19. On cancellation or failure, clean staging data and avoid partial
    project records.
20. Add a recovery routine for interrupted imports.

### User experience

Show a staged import timeline: - Selecting file - Reading source -
Hashing - ZIP validation - Manifest parsing - Split validation -
Artifact extraction - Metadata indexing - Workspace commit - Complete

If a stage fails, show the failed stage, exact reason, diagnostic ID,
and safe retry action.

### Acceptance tests

-   Valid small APK.
-   APK with multiple DEX files.
-   APKS with base and configuration splits.
-   XAPK with valid nested APKs and OBB.
-   Wrong extension with valid/invalid ZIP magic.
-   Truncated archive.
-   Corrupt central directory.
-   CRC mismatch.
-   Duplicate entry.
-   Unicode path collision.
-   Path traversal.
-   Huge decompression ratio.
-   Too many entries.
-   Single oversized entry.
-   Nested archive abuse.
-   Cancellation mid-read.
-   Low storage.
-   Browser quota exhaustion.
-   Interrupted persistence.
-   Same hash imported twice.

## 3.2 Manifest, resources, and binary XML

**Existing foundation observed:** `src/engines/binaryXmlDecoder.ts`,
`src/engines/apkEngine.ts`, and preview/security engines.

### Complete

-   Support Android binary XML chunk validation and bounds checking.
-   Validate string pool offsets, string lengths, UTF-8/UTF-16
    encodings, resource map indices, namespaces, attributes, typed
    values, and chunk sizes.
-   Preserve raw binary manifest alongside decoded output.
-   Distinguish decoded value from inferred/normalized value.
-   Show parser warnings and unknown chunks instead of silently dropping
    them.
-   Support `resources.arsc` package/type/configuration parsing beyond
    simple string lookup.
-   Handle locale, density, SDK version, and resource qualifiers.
-   Resolve references only when the referenced resource exists and
    resolution is unambiguous.
-   Show unresolved references explicitly.
-   Support resource variants and duplicate names.
-   Keep resource previews inert. Do not execute HTML, JavaScript, SVG
    scripts, or native content from the APK.
-   Add parser fuzzing and malformed-input tests.

### Required UI

Manifest: - Package name - Version name/code - SDK levels - Application
label/icon - Activities, services, receivers, providers - Exported
status - Permissions - Intent filters - `uses-feature` -
`uses-library` - Backup/data-extraction flags - Network security config
reference - Cleartext traffic setting - Debuggable/testOnly flags -
Split metadata

Resources: - Searchable tree - Type/qualifier filter - Raw/decoded
toggle - Preview - Reference navigation - Export selected item - Parse
warning display

## 3.3 DEX parser and decompiler

**Existing foundation observed:** `src/engines/decompilerEngine.ts`,
code explorer, and tests. The current project describes reconstructed
Java-like output and Smali disassembly, not original source recovery.

### Complete

-   Verify DEX header, magic, checksum, SHA-1 signature, file size,
    endian tag, map list, section offsets, and all table bounds.
-   Support multidex consistently.
-   Validate string/type/proto/field/method/class tables.
-   Validate encoded arrays, annotations, debug info, class data, code
    items, try/catch blocks, and instruction boundaries.
-   Handle jumbo string instructions, payload instructions,
    switch/fill-array payloads, invoke-polymorphic/custom where
    supported, and version-specific opcodes.
-   Keep unknown opcodes visible as unsupported, never reinterpret them
    as valid instructions.
-   Correctly decode branch offsets and exception handler ranges.
-   Correctly resolve method overloads and descriptors.
-   Handle obfuscated identifiers and optional mapping files.
-   Clearly label reconstructed Java-like pseudocode as an
    approximation.
-   Never claim that reconstructed source is the original source code.
-   Add method-level diagnostics for incomplete or unsupported
    decompilation.
-   Add cancellation and worker offloading for large multidex files.
-   Add output size and time limits.
-   Add parser differential tests against trusted independent tooling on
    a controlled corpus.

### UI

-   DEX file selector.
-   Package/class tree.
-   Method and field list.
-   Smali tab.
-   Reconstructed pseudocode tab.
-   Raw instruction tab.
-   Cross-reference tab.
-   Callers/callees.
-   Search.
-   Jump to offset.
-   Copy/export.
-   Mapping-file status.
-   Unsupported instruction and confidence warnings.

## 3.4 Code Explorer and search

**Existing foundation observed:** `src/engines/explorerEngine.ts`,
`src/screens/CodeExplorerScreen.tsx`, and indexed-search tests.

### Complete

-   Index all supported artifact categories, not only visible files.
-   Provide exact search and fuzzy search separately.
-   Support case-sensitive and case-insensitive modes.
-   Support package/class/method/resource/manifest filters.
-   Add bounded regex search with catastrophic-regex protection or a
    safe regex engine.
-   Add search cancellation and progress.
-   Search large projects through an index rather than repeatedly
    scanning full text.
-   Preserve source location, file path, DEX number, class, method, and
    bytecode offset.
-   Add cross-reference navigation and back/forward history.
-   Add bookmarks and recent locations persistence.
-   Ensure search results never refer to stale artifact revisions.
-   Rebuild indexes after a successful edit or import.
-   Add an index consistency checker and repair/rebuild action.

## 3.5 Call graph and dependency analysis

**Existing foundation observed:** `src/engines/callGraphEngine.ts`,
worker layout code, canvas, and tests.

### Complete

-   Separate static possible-call edges from runtime observed edges.
-   Show edge provenance and confidence.
-   Distinguish direct, virtual, interface, reflection-unresolved,
    JNI/native, and external calls.
-   Mark unresolved targets instead of silently omitting them.
-   Support multidex and overloads.
-   Add package/class/method filters and graph depth limits.
-   Prevent graph rendering from freezing the UI.
-   Add worker cancellation and fallback.
-   Add graph export (JSON, CSV, SVG/PNG where safe).
-   Add package dependency view.
-   Never label static call graph edges as observed execution.

## 3.6 Reconstructed Preview

**Existing foundation observed:** `src/engines/previewEngine.ts` and
`src/screens/ReconstructedPreviewScreen.tsx`.

### Complete

-   Show a clear banner: "Static reconstruction --- not the original app
    running."
-   Render only safe supported resource structures.
-   Use explicit placeholders for unsupported widgets, custom views,
    dynamic content, WebView, maps, camera, media, and runtime-loaded
    UI.
-   Show source layout/resource path and resolution trace.
-   Support density, screen size, orientation, and locale presets.
-   Add accessibility tree approximation only where supported by static
    data.
-   Add screenshot export with a visible "Reconstructed preview"
    watermark.
-   Keep actual-device screenshots in a separate evidence area.
-   Never infer runtime appearance from a manifest flag alone.

## 3.7 Actual App Preview / Execution Strategies

**Screenshot-specific issue:** `src/screens/ActualPreviewScreen.tsx`
currently exposes OS install as unavailable in a browser, virtual
execution as gated/unavailable, and a static fallback as ready. These
labels should remain honest until the corresponding providers are
implemented.

### Strategy A --- Native OS install

Implement a native Capacitor Android plugin using Android's supported
package installation workflow.

Required Android responsibilities: - Accept only a validated app-private
APK or split set generated/selected by the user. - Validate the package
candidate and signature metadata before offering installation. - Use
`PackageInstaller` sessions; do not shell out to `pm install`. - Handle
split sessions where applicable. - Stream APK bytes to the package
installer safely. - Track session creation, write, commit, pending user
action, success, and failure. - Handle Android version-specific
confirmation and unknown-source settings. - Respect Android user consent
and system confirmation UI. - Query PackageManager after installation to
verify package/version/signing identity. - Distinguish "install request
submitted" from "installation confirmed". - Handle insufficient storage,
downgrade rejection, signature mismatch, incompatible SDK, malformed
APK, blocked policy, and user cancellation. - Never silently downgrade
or uninstall an existing application. - Never install imported content
automatically. - Never request broad storage access when SAF or
app-private files are sufficient.

Required UI: - Install candidate details. - Package/version. - Signing
certificate fingerprint. - Split set summary. - Permissions summary. -
Compatibility warnings. - User confirmation. - OS permission/settings
guidance. - Progress and final PackageManager result. - Open app only
after confirmed installation and explicit user action.

Acceptance: - Install a known test APK on physical Android device. -
Cancel OS confirmation. - Deny unknown-source permission. - Test invalid
signature. - Test incompatible signature upgrade. - Test split
package. - Test low storage. - Verify installed package/version through
PackageManager.

### Strategy B --- Virtual Android environment

Do not implement a fake emulator inside a WebView.

Possible supported paths: 1. Connect to an externally running Android
Emulator through an explicit host/ADB integration. 2. Integrate a
supported hosted device-testing provider with user-configured
credentials and transparent network/data handling. 3. Use a genuine
Android virtualization product only if it is supported on the target
device, licensed, and technically feasible.

A standard Android application cannot simply create a full independent
Android emulator on ordinary consumer devices. Android Virtualization
Framework/pKVM availability is device- and OS-dependent; it is not a
generic app permission.

Required features when a genuine provider is connected: - Device
profiles and API levels. - Device create/start/stop/reset. -
Snapshot/restore where provider supports it. - Install APK. -
Launch/stop target. - Screen capture. - Log collection. - Network
policy. - Resource monitoring. - Test session metadata. - Provider
health and quota. - Explicit provider unavailable state.

Never render "virtual environment ready" without a live provider health
check and a successful device allocation.

### Strategy C --- Static fallback

Keep this available and useful: - Reconstructed UI preview. - Manifest
and resource exploration. - Static compatibility analysis. - Signing
metadata inspection. - DEX/Smali inspection. - Security posture
analysis.

Label all results static or reconstructed. Do not imply that the target
APK was installed or executed.

## 3.8 Runtime Monitor --- highest priority for evidence integrity

**Important source observation:** `src/screens/RuntimeMonitorScreen.tsx`
includes sample instrumented target names such as
`SampleInstrumentedTarget` and `SampleCacheHelper`, and synthetic
metadata event descriptions. It also uses a `SAMPLED` provenance type.
Those are not proof of an actual APK runtime session.

### Required immediate correction

-   Audit every event source in `RuntimeMonitorScreen.tsx` and
    `runtimeEvidenceEngine.ts`.
-   Move synthetic data into dedicated test fixtures only.
-   Do not seed a production project/session with synthetic events.
-   If a demo mode remains, place it behind a visible "Demo data" switch
    and persistent warning.
-   Set runtime evidence source to `UNAVAILABLE` when no provider is
    attached.
-   A timer advancing is not runtime monitoring.
-   A synthetic event must never count toward observed event totals.
-   A sampled event must never be counted as fully observed.
-   UI must display separate totals for observed, sampled, simulated,
    and unavailable evidence.

### Native runtime provider

For an app installed on the same device, ordinary Android app sandbox
rules prevent REA from freely attaching to arbitrary other applications.
Use only supported and authorized mechanisms.

Supported implementation choices: - Instrument a user-owned debuggable
test target with an explicit companion SDK/provider. - Connect to an
authorized ADB/debug host for a user-owned test device/build. - Use a
legitimate external device-testing provider. - Collect REA's own process
health independently from the target app's runtime.

Do not use Accessibility Service as a workaround, hidden APIs, root
exploits, process injection, or private data scraping.

### Runtime features

-   Session start/stop.
-   Target identity and build fingerprint.
-   Device model/API/ABI.
-   Timestamped logs with source provenance.
-   Crash/exception reports.
-   ANR reports where available from the authorized provider.
-   Process start/stop.
-   CPU/memory samples with sampling interval and source.
-   Network metadata only when provider permissions and user consent
    permit.
-   Activity/component lifecycle events where instrumentation exposes
    them.
-   Screenshot capture with explicit user consent.
-   Timeline and event filters.
-   Export redacted report.
-   Session completeness and missing-data indicators.

### Data model

Each event must contain: - `eventId` - `sessionId` - `targetPackage` -
`targetVersion` - `deviceId` or pseudonymous local identifier -
`timestamp` - `category` - `sourceProvider` - `sourceProviderVersion` -
`provenance` - `confidence` - `payloadSchemaVersion` - sanitized
details - original evidence hash/reference where appropriate - redaction
summary

### Acceptance

-   With no provider connected, show `UNAVAILABLE`, zero observed
    events, and no fake live graph.
-   Connect an instrumented self-test app and capture a real event.
-   Disconnect provider mid-session and show a gap.
-   Confirm event timestamps and ordering.
-   Verify synthetic fixtures cannot be loaded into production sessions.
-   Verify exports preserve provenance and redaction.

## 3.9 Security Center and permission analyzer

**Existing foundation observed:**
`src/engines/securityPostureEngine.ts`,
`src/engines/advancedInspectionEngine.ts`, and
`AdvancedToolsScreen.tsx`.

### Complete static security checks

-   Permission inventory with Android permission protection levels.
-   Dangerous/special permission classification by Android version.
-   Exported components and intent-filter exposure.
-   Provider authorities and URI grant settings.
-   `debuggable`, `testOnly`, backup/data extraction rules.
-   Cleartext traffic and network security configuration.
-   Deep links and custom schemes.
-   PendingIntent mutability indicators where statically visible.
-   WebView usage indicators and JavaScript bridge references.
-   Dynamic code loading indicators.
-   Native library presence and ABI.
-   Hard-coded endpoint/string indicators with false-positive
    explanation.
-   Certificate/signing scheme metadata and cryptographic verification
    where supported.
-   Obfuscation and mapping status.
-   Known insecure configuration patterns.
-   Tracker/SDK inventory only where a reliable package/signature
    database is available.

### Important limits

-   A static warning is not proof of exploitability.
-   A permission declaration is not proof that the permission is granted
    at runtime.
-   A URL string is not proof that a request was sent.
-   A detected SDK string is not proof of active tracking.
-   Do not claim CVE/vulnerability status without a maintained,
    versioned advisory source and exact component/version match.
-   Do not upload private APKs to third-party scanning services by
    default.

### Reports

Each finding must show: - severity; - confidence; - rule ID and rule
version; - evidence location; - exact evidence excerpt with secret
redaction; - why it matters; - false-positive caveat; - recommended
remediation; - static/runtime classification.

Add SARIF or JSON export where feasible.

## 3.10 Network Inspector

The current code has a static/runtime split analyzer and an optional
runtime provider contract. A browser cannot observe arbitrary network
traffic from another Android app.

### Implement static network analysis

-   Extract cleartext and HTTPS endpoints from DEX/resources/assets.
-   Redact tokens, query secrets, credentials, and personal data.
-   Parse network security configuration.
-   Identify cleartext policy and certificate pinning configuration
    references.
-   Detect common networking libraries only with evidence.
-   Link each finding to its exact artifact and offset.
-   Avoid treating sample/test URLs as production endpoints without
    context.

### Implement runtime capture only through an authorized provider

-   Instrumented test app or authorized debug environment.
-   Capture metadata only by default.
-   Require explicit consent for any payload capture.
-   Never collect passwords, cookies, bearer tokens, or personal message
    bodies.
-   Never install interception certificates or bypass TLS pinning.
-   Explain encrypted traffic limitations.
-   Allow session pause/stop and immediate deletion.

## 3.11 Database Inspector

Static SQLite inspection can read a database file supplied by the user.
It cannot browse another app's private `/data/data/...` directory on a
normal unprivileged device.

Implement: - SQLite header and page validation. -
Schema/table/index/trigger/view inspection. - WAL/SHM awareness. -
Read-only query mode. - Query timeout and row/byte caps. - Sensitive
column detection and redaction. - Export only after explicit user
action. - Database integrity check where supported. - Clear distinction
between imported database file and live authorized debug database.

Never fabricate database rows or claim a private database was accessed
when it was not.

## 3.12 ELF / native library inspector

**Existing foundation observed:** `src/engines/elfInspectorEngine.ts`.

Complete: - ELF32/ELF64 validation. - Endianness and machine
architecture. - Program/section header bounds. - Dynamic symbols and
relocations. - Dependencies (`DT_NEEDED`). - Build ID. - GNU properties
where supported. - SONAME/RPATH/RUNPATH indicators. - Imported/exported
symbols. - ABI comparison with device ABI. - Native library risk
indicators. - Safe handling of malformed files and huge symbol tables.

Never load or execute `.so` files from an imported APK. Keep ELF
analysis static.

## 3.13 Code Editor and working-copy safety

**Existing foundation observed:** `src/engines/editorEngine.ts`,
`src/core/editorStorage.ts`, and `CodeEditorScreen.tsx`.

Complete: - Keep imported original APK immutable. - Use an isolated
working copy with project ID and source hash. - Maintain append-only
revision history. - Add atomic multi-file save/commit. - Add crash
recovery. - Validate XML and text formats. - Preserve file encoding and
line endings. - Detect binary formats and refuse unsafe text editing. -
Add diff view and revert. - Detect stale editor state when another
revision was saved. - Add explicit save/discard prompts. - Add undo/redo
with bounded history. - Validate cross-file references after edits. -
Prevent path traversal and symlink escapes. - Verify saved content
hash. - Make editor state survive app restart without silently restoring
corrupt content.

Do not allow a text editor to claim that a binary DEX, APK signing
block, ELF, or ARSC file has been safely modified.

## 3.14 APK rebuild pipeline

**Existing foundation observed:** `src/engines/rebuildPipelineEngine.ts`
defines a toolchain adapter contract and a browser adapter that
explicitly returns unavailable. The existence of a pipeline planner or
verifier is not equivalent to an actual APK build.

### Required native/host build service

Use an isolated, version-pinned Android build toolchain. It may be: - a
local native Android build component where technically feasible; - an
isolated companion build service; - a user-controlled desktop/host
toolchain.

Do not run arbitrary commands or untrusted scripts from APK contents.

Required stages: 1. Verify original source hash. 2. Verify all edited
artifacts and revision hashes. 3. Validate package metadata. 4. Validate
XML/resources. 5. Rebuild resource table and compiled resources. 6.
Reassemble Smali/DEX using a pinned, compatible toolchain. 7. Preserve
required assets and native libraries. 8. Rebuild archive with correct
alignment and structure. 9. Validate output archive. 10. Verify
package/version metadata. 11. Sign with a user-selected signing
identity. 12. Verify cryptographic signature. 13. Verify certificate
fingerprint and scheme. 14. Verify APK alignment. 15. Produce an output
manifest and reproducible build metadata. 16. Offer installation only
through the separate PackageInstaller workflow.

### Rebuild limitations to explain

-   Rebuilding may break apps that use anti-tamper, integrity checks,
    split delivery, dynamic features, encrypted assets, or native
    assumptions.
-   Changing a signing certificate generally prevents updating an
    existing installation signed by a different key.
-   Some APKs require original signing identity or coordinated split
    signing.
-   Rebuilt APK is a modified derivative, not an original vendor
    release.
-   No tool can guarantee every arbitrary APK can be rebuilt.

### Required UI

-   Rebuild plan.
-   Supported/unsupported changes.
-   Toolchain version.
-   Warnings.
-   Build log.
-   Progress.
-   Cancellation.
-   Output file and SHA-256.
-   Signature verification.
-   Alignment verification.
-   Build provenance.
-   Failure diagnostics.

## 3.15 APK signing and key custody

Implement a secure signing profile manager: - User chooses or imports a
keystore using Android's secure file picker. - Passwords entered only in
a protected native prompt or secure in-memory flow. - Never persist
plaintext password. - Never log passwords, Base64 keystore bytes,
private key bytes, or signing command lines containing secrets. - Use
Android Keystore or OS-protected storage only where the key type and
workflow support it. - Do not claim hardware-backed key custody for a
JKS file merely stored in app-private storage. - Allow certificate
fingerprint inspection without exposing private key. - Show signing
scheme support (v1/v2/v3/v4 as applicable to the actual toolchain). -
Verify output signature independently. - Detect certificate mismatch
with installed target package. - Warn about key loss and backup. - Keep
release signing key separate from test/debug keys.

**Release compatibility:** Preserve the established application ID and
release key for updates. Never create a new release key automatically.
Do not modify GitHub secrets or signing setup unless explicitly
instructed.

## 3.16 Live Update Engine

The current design correctly distinguishes reconstructed preview refresh
from arbitrary release APK hot-patching. Preserve that boundary.

Complete: - Preview-only refresh must say it updates REA's reconstructed
preview, not the target APK. - Debug resource reload must require a real
authorized debuggable target/provider. - Imported/release APK edits must
route to rebuild, re-sign, and reinstall. - Verify target hash after any
supported debug update. - Record applied and failed artifact IDs. - Roll
back only when the connected adapter confirms rollback support. - Never
claim arbitrary installed APK hot patching. - Do not bypass Android
signature checks or application sandboxing.

## 3.17 App Manager / installed-app information

Implement only supported Android APIs and visible user consent: - Query
visible installed package information within Android package visibility
policy. - Explain that package visibility is filtered by Android. - Open
system app details/settings. - Launch an app only when an exported
launch intent exists and user selects it. - Request uninstall through
supported system flow. - Do not silently uninstall or disable other
apps. - Do not read private data or databases. - Show app label,
package, version, target SDK, install/update time where accessible,
installer source where accessible, and signing certificate where API
permits. - Separate system apps and user apps based on PackageManager
flags. - Clearly report missing visibility or permission limits.

## 3.18 Backup and export

-   Export original APK only when user selects it.
-   Export edited artifacts, reports, logs, and screenshots separately.
-   Generate a manifest with hashes.
-   Use SAF `ACTION_CREATE_DOCUMENT` or supported share flow.
-   Do not claim app-data backup unless Android supports it and the
    target user explicitly authorized it.
-   Never silently upload files to cloud.
-   Support interrupted export recovery.
-   Verify exported hash against source bytes.

## 3.19 Duplicate detection and APK comparison

Implement: - SHA-256 exact duplicate detection. - Package + version +
signing certificate comparison. - APK-to-APK diff by manifest, DEX,
resources, assets, native libraries, permissions, and split set. -
Explain exact byte differences separately from semantic differences. -
Do not treat same package name as same APK. - Do not treat different
hashes as malicious. - Compare source and rebuilt output. - Export diff
report.

## 3.20 Automated testing lab

Implement a real test runner around: - Import validation. - Parser
correctness. - Resource decoding. - Decompiler consistency. - Editor
validation. - Rebuild validation. - Signature verification. -
Installation workflow. - Launch workflow. - Runtime evidence
collection. - Regression testing across versions.

Every test result includes: - test ID; - test version; - input fixture
hash; - environment; - start/end; - outcome; - logs; - failure
stack/diagnostic; - evidence type.

A test that uses a synthetic APK fixture must say so. Never show fixture
test results as a successful test of the user's imported APK.

------------------------------------------------------------------------

# 4. Corrupted files, malformed APKs, and data integrity

This is a mandatory reliability subsystem, not an optional feature.

## 4.1 Corruption categories

Detect and classify:

### Input/container corruption

-   Wrong file type or extension.
-   Invalid ZIP magic.
-   Truncated file.
-   Invalid EOCD.
-   Corrupt central directory.
-   Local-header mismatch.
-   Invalid CRC.
-   Unsupported compression method.
-   Encrypted entry.
-   Duplicate/overlapping archive entry.
-   Malformed extra field.
-   Inconsistent compressed/uncompressed sizes.
-   ZIP64 parsing error.
-   Invalid Unicode path.
-   Path traversal.
-   Nested archive resource exhaustion.

### APK structural corruption

-   Missing/invalid `AndroidManifest.xml`.
-   Invalid binary XML chunk.
-   Missing required DEX data.
-   Invalid DEX header/checksum/offset.
-   Invalid resource table.
-   Invalid split metadata.
-   Missing base split.
-   Duplicate split.
-   Package/version mismatch across splits.
-   Signing block malformed or inconsistent.
-   Native library path/ELF malformed.

### Workspace corruption

-   Missing metadata record.
-   Missing artifact bytes.
-   Hash mismatch.
-   Orphaned artifact.
-   Duplicate artifact ID.
-   Stale search index.
-   Invalid revision pointer.
-   Incomplete editor transaction.
-   Incomplete import transaction.
-   Storage quota failure.
-   Browser storage eviction.
-   Interrupted app process.
-   Serialization/schema version mismatch.

### Output corruption

-   Rebuilt archive cannot be reopened.
-   Missing expected entries.
-   Hash mismatch.
-   Invalid package metadata.
-   Invalid signature.
-   Certificate mismatch.
-   APK alignment failure.
-   Missing split.
-   Invalid output manifest.

## 4.2 Integrity metadata

Every project must have a manifest record containing: - project ID; -
original filename; - original SHA-256; - byte size; - detected container
type; - import time; - parser versions; - artifact IDs and hashes; -
source archive paths; - split relationships; - current revision; - index
version; - schema version; - integrity status; - last integrity check; -
warnings.

Every saved artifact must have: - stable artifact ID; - normalized safe
path; - category; - byte length; - SHA-256; - source entry path; -
revision number; - parser/decoder version; - creation timestamp.

## 4.3 Integrity checker

Build a background integrity service: 1. Enumerate project metadata. 2.
Verify each referenced artifact exists. 3. Recompute hashes in bounded
chunks. 4. Detect orphaned files. 5. Validate revision chain. 6.
Validate index references. 7. Validate project manifest consistency. 8.
Record report. 9. Offer safe repair actions.

Repair actions: - Rebuild derived index from verified source
artifacts. - Re-extract from the original immutable APK if it still
exists and passes validation. - Restore previous valid editor
revision. - Remove orphaned derived cache files. - Mark project as
damaged if source bytes are missing or hash-mismatched.

Never "repair" a source APK by modifying its bytes. Never fabricate
missing artifact content.

## 4.4 Atomic persistence

Use a transaction-like staging model: - Write to temporary staging
key/path. - Verify byte count and hash. - Write metadata. - Commit final
pointer only after all data succeeds. - On failure, clean staging. - On
startup, inspect incomplete transactions and recover or remove them
safely.

IndexedDB operations must be versioned and migration-tested. Browser
storage can be evicted; show a warning and support explicit
export/backup.

## 4.5 Recovery UX

When corruption is detected: - Show a blocking or warning state
depending on severity. - Identify exactly which project/artifact is
affected. - Display expected vs actual hash only where safe. - Explain
whether the original source is intact. - Offer re-import, re-extract,
restore previous revision, rebuild index, export unaffected data, or
delete project. - Do not silently continue with incomplete data. - Do
not display old cached results as if current.

------------------------------------------------------------------------

# 5. Fake data, mock services, and misleading UI audit

## 5.1 Immediate audit targets

The reviewed `RuntimeMonitorScreen.tsx` contains synthetic sample
target/event naming and synthetic metadata event descriptions.
`runtimeEvidenceEngine.ts` contains sampled provenance logic. These
areas require an explicit production-vs-fixture separation.

Search the entire repository for: - `mock` - `demo` - `sample` -
`synthetic` - `fixture` - `fake` - `placeholder` - `TODO` - `FIXME` -
`Math.random` - hard-coded timestamps - hard-coded counts - static
success arrays - sample package names - simulated progress - hard-coded
PASS/READY values - fallback success results - catch blocks returning
successful empty data

For every match, classify: 1. Production data. 2. Test fixture. 3.
Demo-only data. 4. Static explanatory content. 5. Real operation result.
6. Unsafe or misleading fallback.

Do not mechanically delete every occurrence. `sample` may be legitimate
in test code or a sampling algorithm. Determine context.

## 5.2 Required data-source contract

All UI data must come from one of: - actual imported APK parser
result; - actual persisted project record; - actual device/provider
result; - actual test fixture in a test-only environment; - clearly
labelled static explanation.

Add a `dataSource` field to every major view model: -
`REAL_IMPORTED_APK` - `REAL_DEVICE` - `AUTHORIZED_RUNTIME_PROVIDER` -
`TEST_FIXTURE` - `STATIC_INFORMATION` - `UNAVAILABLE`

A production screen must not accept `TEST_FIXTURE` unless the user
deliberately entered a labelled demo mode.

## 5.3 Remove misleading behavior

-   No progress bar that advances only because a timer runs.
-   No fake log stream.
-   No fake CPU/memory values.
-   No fake install result.
-   No fake virtual device.
-   No fake signature verification.
-   No fake crash report.
-   No fake network request list.
-   No fake database rows.
-   No fabricated compatibility pass.
-   No "connected" badge unless provider health check succeeded.
-   No "ready" badge based only on a button being visible.
-   No empty catch block.
-   No `catch { return success }`.
-   No hard-coded successful response for a missing native bridge.

If a UI needs sample content for visual design, place it behind a demo
mode with a permanent banner and never mix it with real project records.

## 5.4 Test-only fixture rules

-   Put fixtures under an explicit test directory.
-   Name them `fixture-*` or `sample-*`.
-   Do not import fixtures from production screen modules.
-   Add build-time checks preventing fixture imports in production entry
    points.
-   Use deterministic fixtures, not random generated values.
-   Label fixture outputs in test reports.
-   Do not upload real user APKs as test fixtures without permission.

------------------------------------------------------------------------

# 6. Android native bridge and Capacitor integration

## 6.1 Current bridge state

`src/core/nativeBridge.ts` defines a strict command allowlist and a
browser-only execution status. It includes commands such as capability
snapshot, SAF picker, persisted grants, workspace export, authorized app
launch, and screenshot import. The current browser fallback reports
`BROWSER_ONLY` and native host unavailable.

This is a useful security contract, but a typed interface and validator
do not implement the Android plugin.

## 6.2 Required implementation

Create a real Capacitor plugin in generated/maintained Android source
and a typed TypeScript adapter.

Suggested boundaries:

``` text
src/
  core/
    nativeBridge.ts
    nativeCapabilities.ts
    providers/
      browserProvider.ts
      capacitorAndroidProvider.ts

android/
  app/src/main/java/<stable-package>/
    plugins/
      ReaCapabilitiesPlugin.kt
      ReaDocumentPickerPlugin.kt
      ReaPackageInstallerPlugin.kt
      ReaAppInfoPlugin.kt
      ReaScreenshotImportPlugin.kt
      ReaRuntimeProviderPlugin.kt   # only if a valid provider is implemented
```

If the Android project is generated in CI, update the generation
mechanism so native source is reproducible and survives clean
generation. Do not edit only a temporary generated directory.

### Plugin security requirements

-   Fixed command allowlist.
-   Origin and caller validation where applicable.
-   Request IDs and timeout.
-   Typed schemas.
-   Payload size limits.
-   URI permission validation.
-   No arbitrary shell command.
-   No arbitrary file path supplied by JavaScript.
-   No reflection-based arbitrary method dispatch.
-   No dynamic class loading.
-   Redacted logs.
-   Explicit permission request flows.
-   Cancellation support.
-   Lifecycle-safe callbacks.
-   Threading off the main UI thread.
-   Versioned protocol.
-   Unit tests for malformed and unauthorized messages.

### Capability handshake

On app start: 1. Detect whether running in browser or Capacitor Android.
2. Query native plugin registration. 3. Query Android SDK and device
build information. 4. Query feature support. 5. Query granted
permissions. 6. Run non-invasive provider self-tests. 7. Populate
central capability registry. 8. Render feature status from actual
response.

If plugin handshake fails, remain in browser-only mode and explain why.
Do not crash or claim native capability.

------------------------------------------------------------------------

# 7. Storage, performance, and scalability

## 7.1 Storage

Current web storage is useful for browser-origin working copies, but it
is not equivalent to a durable native workspace with user-selected SAF
grants.

Implement: - Native app-private workspace for large files. - SAF URI
persistence where supported. - Clear distinction between temporary and
persisted URI grants. - Storage quota monitoring. - Free-space
preflight. - Atomic file writes. - Chunked hashing. - Chunked
reads/writes. - Workspace cleanup policy. - User-controlled export and
deletion. - Database/schema migrations. - Backup/export manifest.

Do not silently delete user data to free space.

## 7.2 Large APK handling

-   Avoid `unzipSync` on very large APKs on the UI thread.
-   Move heavy parsing/decompression into Web Workers or native
    background workers.
-   Use streaming ZIP parsing where feasible.
-   Apply memory budget per job.
-   Limit concurrent imports.
-   Support cancellation.
-   Persist resumable job state only when safe.
-   Show progress based on actual bytes/entries processed.
-   Measure peak memory and elapsed time.
-   Add benchmarks for 50 MB, 100 MB, 250 MB, and larger representative
    inputs.
-   Do not promise support for sizes not benchmarked on target devices.

## 7.3 Background work

For native long-running work, use appropriate Android background
execution APIs. Do not keep a WebView timer alive and call it background
processing. Respect Android lifecycle, battery restrictions, and
user-visible foreground-service requirements where applicable.

## 7.4 Caching

-   Cache derived parser output by source hash + parser version.
-   Invalidate when parser version or source hash changes.
-   Never cache a success result for a different APK.
-   Keep cache separate from authoritative artifact bytes.
-   Add cache size limit and clear-cache action.
-   Record cache hit/miss for diagnostics.

------------------------------------------------------------------------

# 8. Crash handling, diagnostics, and observability

Implement a reliable diagnostics subsystem for REA itself and authorized
target sessions separately.

## 8.1 REA app diagnostics

-   Global React error boundary.
-   Async operation error handling.
-   Capacitor/native plugin exception mapping.
-   Crash-safe persistence.
-   Last operation and project ID.
-   Diagnostic ID.
-   Redacted stack trace.
-   Device/API/app version.
-   Storage status.
-   Exportable diagnostic bundle.

## 8.2 Error model

Use typed errors such as: - invalid input; - unsupported format; -
corrupt archive; - parser failure; - permission denied; - storage
unavailable; - quota exceeded; - resource limit exceeded; - bridge
unavailable; - provider unavailable; - operation cancelled; - signing
failure; - install failure; - integrity mismatch; - internal failure.

Each error must include: - stable code; - safe user message; - technical
detail; - retryability; - remediation; - diagnostic ID; - source stage.

Do not expose raw secrets, private file paths, tokens, keystore content,
or personal data in logs.

## 8.3 Logging

-   Structured logs.
-   Bounded retention.
-   Configurable verbosity.
-   Redaction before memory/storage/export.
-   No secrets.
-   No full imported file bytes.
-   No raw personal payloads.
-   No log spam per byte or per DEX instruction.
-   Separate REA logs from target app logs.
-   Export includes app version and schema version.

------------------------------------------------------------------------

# 9. Security and privacy hardening

Maintain the security invariants already documented in
`docs/SECURITY.md` unless a reviewed, justified change is approved.

## 9.1 Imported APK isolation

-   Never install/execute automatically.
-   Never load APK DEX into REA's process.
-   Never execute `.so` or scripts from imported content.
-   Never evaluate imported JavaScript/HTML.
-   Treat manifest, XML, strings, file names, and metadata as untrusted.
-   Escape content in UI.
-   Prevent XSS through imported strings.
-   Prevent path traversal and archive bombs.
-   Enforce parser time/memory limits.
-   Keep original APK immutable.

## 9.2 WebView and bridge

-   Pin trusted origins for remote web content if any is ever enabled.
-   Prefer bundled local app content.
-   Disable unnecessary navigation to untrusted domains.
-   Do not expose unrestricted JavaScript interfaces.
-   Do not expose generic filesystem APIs.
-   Do not accept arbitrary commands from page content.
-   Apply Content Security Policy appropriate to Vite/Capacitor.
-   Validate deep links and intent payloads.
-   Prevent exported activity abuse.
-   Review Android network security configuration.

## 9.3 Permissions

Use least privilege. Request a permission only at the moment a feature
needs it and explain why. Prefer SAF over broad storage permissions. Do
not request accessibility, overlay, device admin, VPN, usage access,
root, or package installation permissions unless a clearly defined
feature legitimately requires the specific API and the user explicitly
opts in.

## 9.4 Network and privacy

-   Offline static analysis by default.
-   No background APK uploads.
-   No telemetry unless explicitly disclosed and opt-in.
-   Do not send APKs to AI models or remote services without explicit
    user confirmation.
-   If an AI feature is added, show exactly what data will be sent and
    offer local-only alternative where possible.
-   Redact sensitive strings before report export.
-   Provide delete project and delete all workspace data controls.

------------------------------------------------------------------------

# 10. UI/UX requirements for every feature

The interface must communicate actual capability, not just display a
polished dashboard.

## 10.1 Every feature page must contain

1.  Purpose and short explanation.
2.  Current capability status.
3.  Evidence source.
4.  Input/target identity.
5.  Primary action.
6.  Permission/provider requirements.
7.  Progress state.
8.  Empty state.
9.  Error state.
10. Success state with verifiable result.
11. Limitations.
12. Export/share action where appropriate.
13. Help/troubleshooting.

## 10.2 Status labels

Use explicit labels: - `AVAILABLE ON THIS DEVICE` - `BROWSER-ONLY` -
`STATIC ANALYSIS` - `RECONSTRUCTED PREVIEW` - `PROVIDER NOT CONNECTED` -
`PERMISSION REQUIRED` - `NOT IMPLEMENTED` - `TEST FIXTURE` -
`OBSERVED DEVICE DATA`

Avoid ambiguous "Ready", "Safe", "Pass", "Live", "Imported", and
"Connected" labels without a reason/details panel.

## 10.3 Actual Preview screen

Redesign the screen as an honest execution control center:

-   APK identity card.
-   Static analysis summary.
-   Device connection card.
-   Installation readiness checklist.
-   Install button only if native install provider is truly available.
-   Virtual device card only if a real provider exists.
-   Reconstructed preview card always available when static parser
    succeeds.
-   Runtime evidence card only if an authorized runtime provider exists.
-   Compatibility checks with expandable evidence.
-   Certificate verification details.
-   Permission inventory.
-   Attached screenshots with provenance and timestamp.
-   Clear separation of imported screenshot vs actual captured
    screenshot.

No fake live device illustration, fake progress, or unverified PASS
badges.

## 10.4 Runtime Monitor screen

-   Provider connection status.
-   Target identity.
-   Start/stop session.
-   Observed/sampled/synthetic/unavailable counts.
-   Event timeline.
-   Crash list.
-   Performance charts only from real samples.
-   Sampling interval.
-   Missing-data gaps.
-   Export redacted report.
-   Demo mode isolated and visibly marked.

## 10.5 Navigation

Use clear navigation groups: - Dashboard - Projects - APK Inspector -
Code Explorer - Code Editor - Reconstructed Preview - Device & Install -
Runtime Monitor - Security Center - APK Builder - Compare - Testing
Lab - Diagnostics - Settings

Do not expose a menu entry as available if the screen cannot perform its
advertised action. Disabled items should explain the dependency.

------------------------------------------------------------------------

# 11. Dependency and toolchain plan

Do not add dependencies simply to make the dependency list look
advanced.

## 11.1 Dependency audit

For every dependency: - purpose; - direct/transitive; - current
version; - license; - maintenance status; - security advisories; -
bundle size; - native permissions; - Android SDK compatibility; -
alternatives; - whether actually imported by production code.

Run: - package manager audit; - lockfile consistency; - duplicate
dependency report; - unused dependency analysis; - license inventory; -
dependency update checks.

Do not blindly upgrade major versions. Upgrade in isolated commits with
tests.

## 11.2 Likely implementation categories

Verify compatibility before selecting concrete libraries:

-   ZIP parsing: current `fflate` may remain for bounded browser use;
    consider a streaming parser/native scanner for large inputs.
-   DEX/Smali: retain project-owned parser if tests validate it; compare
    against trusted tools for differential testing.
-   SQLite: use a maintained read-only parser/library only after
    validating WASM/native support, license, and memory behavior.
-   Android package install: Android `PackageInstaller` API through
    native Kotlin.
-   SAF: Android Storage Access Framework through native plugin.
-   Background work: Android WorkManager only for tasks that
    legitimately need durable scheduled execution.
-   Runtime/device tests: Android instrumentation tests and/or a real
    external device provider.
-   APK build/sign: pinned, isolated Android build tools; do not bundle
    untrusted shell execution into the app.

------------------------------------------------------------------------

# 12. Test strategy and quality gates

## 12.1 Test layers

### Unit tests

-   ZIP path safety.
-   Archive limits.
-   DEX parsing.
-   Binary XML parsing.
-   Resource decoding.
-   ELF parsing.
-   Call graph.
-   Security rules.
-   Editor validation.
-   Hashing.
-   Integrity checks.
-   Capability status logic.
-   Bridge validation.
-   Redaction.

### Property/fuzz tests

-   Random malformed ZIP structures.
-   Truncated DEX.
-   Invalid offsets and lengths.
-   Malformed binary XML.
-   Corrupt resources.arsc.
-   Huge string pools.
-   Invalid ELF headers.
-   Unicode path edge cases.
-   Deeply nested JSON.
-   Prototype-pollution payloads.

### Integration tests

-   Import -\> extract -\> index -\> search.
-   Import -\> decode manifest -\> security report.
-   Edit -\> validate -\> save -\> reopen.
-   Edit -\> diff -\> revert.
-   Integrity scan -\> repair index.
-   Export -\> re-import -\> compare hashes.
-   Native bridge -\> permission denial -\> retry.
-   Rebuild -\> verify output.
-   Install -\> PackageManager verification.

### Device tests

At minimum test: - Android 10/11 where supported by declared min SDK. -
Android 12/13. - Android 14/15/16 where available. - Low-memory
device. - Large-screen/tablet or landscape. - Different ABIs when native
components are introduced. - File picker providers and revoked URI
grants. - App process killed during import. - Device reboot during
queued work. - Insufficient storage. - User denies permission. - User
cancels system installer.

Only claim API-level support that was actually tested.

## 12.2 CI quality gates

The CI workflow should include: 1. Clean dependency install from
lockfile. 2. TypeScript typecheck. 3. Lint. 4. Unit tests. 5.
Fuzz/property smoke suite. 6. Production web build. 7. Capacitor
sync/generation. 8. Android debug build. 9. APK structure verification.
10. Native unit/instrumentation tests where configured. 11. Release
build only when signing secrets are configured. 12. Release APK
signature verification. 13. Artifact upload. 14. Temporary signing
material cleanup. 15. Dependency/security report.

Add a `test` script and a single `check` command that runs all required
non-device checks. Keep device-only tests separately labelled.

## 12.3 Build verification

For each APK: - Check ZIP integrity. - Check package ID. - Check version
name/code. - Check min/target SDK. - Check expected ABI. - Check
certificate fingerprint. - Verify signature cryptographically. - Verify
output size. - Confirm artifact is release, not debug. - Install on test
device. - Launch and perform smoke test. - Record workflow run and
commit SHA.

A successful GitHub Actions build is not equivalent to a successful
real-device functional test.

------------------------------------------------------------------------

# 13. Prioritized implementation roadmap

Implement in the following order. Do not attempt all phases in one
enormous unreviewed commit.

## Phase 0 --- Repository audit and truth cleanup (P0)

-   [ ] Read every source file and all tests.
-   [ ] Generate a feature-to-file map.
-   [ ] Find all fake/demo/synthetic data.
-   [ ] Find TODO/FIXME and unhandled errors.
-   [ ] Find hard-coded statuses and static counts.
-   [ ] Verify each screen action reaches a real engine/provider.
-   [ ] Fix architecture documentation mismatch.
-   [ ] Add capability/evidence model.
-   [ ] Remove false green statuses.
-   [ ] Add a repeatable test command.
-   [ ] Produce baseline test/build report.

**Exit condition:** All features classified, fake data separated,
documentation truthful, clean build/test baseline available.

## Phase 1 --- Data integrity and import hardening (P0)

-   [ ] Streaming/worker import.
-   [ ] Archive corruption detection.
-   [ ] ZIP bomb/path traversal hardening.
-   [ ] Hash manifest.
-   [ ] Atomic workspace writes.
-   [ ] Interrupted import recovery.
-   [ ] Workspace integrity checker.
-   [ ] Storage quota and free-space handling.
-   [ ] Fuzz tests.

**Exit condition:** Malformed files fail safely; no partial records;
hashes verified; recovery tested.

## Phase 2 --- Static analysis correctness (P0)

-   [ ] Binary XML parser hardening.
-   [ ] Resource table coverage.
-   [ ] DEX validation.
-   [ ] Multidex correctness.
-   [ ] Decompiler unsupported-opcode reporting.
-   [ ] Search index consistency.
-   [ ] Call graph provenance.
-   [ ] Security finding evidence.
-   [ ] ELF parser tests.
-   [ ] Static preview watermark and limitation labels.

**Exit condition:** Static analysis results are reproducible, traceable
to input bytes, and never presented as runtime observations.

## Phase 3 --- Native Android foundation (P0)

-   [ ] Native Capacitor plugin structure.
-   [ ] Capability handshake.
-   [ ] Native SAF file picker.
-   [ ] Persisted URI grant management.
-   [ ] App-private workspace.
-   [ ] Native file hashing/streaming.
-   [ ] Native diagnostics.
-   [ ] Device/API/ABI capability report.
-   [ ] Native bridge security tests.

**Exit condition:** Android-native provider works on physical device;
browser fallback remains truthful.

## Phase 4 --- Install and app management (P1)

-   [ ] PackageInstaller session API.
-   [ ] APK install.
-   [ ] Split install.
-   [ ] Pending user action handling.
-   [ ] Install result verification.
-   [ ] Launch installed app.
-   [ ] Installed app metadata.
-   [ ] Uninstall request through system flow.
-   [ ] Failure handling and tests.

**Exit condition:** Real APK installed and verified on device; no fake
install path.

## Phase 5 --- Runtime evidence (P1)

-   [ ] Remove synthetic runtime data from production.
-   [ ] Authorized debug/test target protocol.
-   [ ] Provider handshake.
-   [ ] Event provenance.
-   [ ] Logs/crashes.
-   [ ] CPU/memory samples where supported.
-   [ ] Screenshot evidence.
-   [ ] Timeline and gaps.
-   [ ] Redacted export.

**Exit condition:** A real instrumented test target produces verifiable
events; no provider means no observed runtime data.

## Phase 6 --- Rebuild/signing (P1)

-   [ ] Select isolated toolchain.
-   [ ] Rebuild resources.
-   [ ] Reassemble supported DEX edits.
-   [ ] Validate output.
-   [ ] Align APK.
-   [ ] Secure signing profile.
-   [ ] Verify signing schemes/certificate.
-   [ ] Rebuild report.
-   [ ] Reinstall workflow.

**Exit condition:** A controlled test APK is modified, rebuilt, signed,
independently verified, and installed. Unsupported APKs fail with
explanation.

## Phase 7 --- Advanced tooling (P2)

-   [ ] Advanced resource viewer.
-   [ ] Database inspector for user-supplied/authorized files.
-   [ ] Network static analyzer.
-   [ ] Authorized runtime network metadata.
-   [ ] Native library deep analysis.
-   [ ] APK compare.
-   [ ] Duplicate detection.
-   [ ] Automated regression test lab.
-   [ ] Report exports.

## Phase 8 --- Production polish (P2)

-   [ ] Accessibility and screen-reader review.
-   [ ] Tablet/landscape layout.
-   [ ] Offline and low-storage behavior.
-   [ ] Performance benchmarks.
-   [ ] Localization readiness.
-   [ ] Privacy policy and data-handling explanation.
-   [ ] User help and troubleshooting.
-   [ ] Release checklist.
-   [ ] Real-device acceptance run.

------------------------------------------------------------------------

# 14. Detailed implementation sequence for Google AI Studio

The agent must use this execution loop:

### Step A --- Inspect

-   Read `package.json`, lockfile, TypeScript config, Vite config,
    Capacitor config, CI, Android workflow, scripts, and all source
    files.
-   Enumerate all tests and determine how they run.
-   Inspect every screen's event handlers and every engine's public API.
-   Search for fake data and static status values.
-   Identify dead code and duplicate implementations.
-   Build dependency graph.

### Step B --- Report before editing

Create an internal audit table: - Feature - UI location - Engine -
Provider - Persistence - Tests - Real device evidence - Current status -
Exact gap - Risk

Do not ask the owner to repeat facts already present in repository
files.

### Step C --- Plan smallest safe patch

For each gap: - identify exact source files; - define types/contracts; -
define migration; - define test; - define failure behavior; - define UI
state; - define acceptance test.

### Step D --- Implement

-   Preserve existing working APIs where possible.
-   Add typed errors.
-   Add cancellation.
-   Add resource limits.
-   Add logs with redaction.
-   Keep original source immutable.
-   Keep provider interfaces independent from UI.
-   Use dependency injection/provider selection.
-   Do not put parser logic in React components.

### Step E --- Verify

-   Run all unit tests.
-   Run typecheck and lint.
-   Run production build.
-   Run Android debug build.
-   Run release build if configured.
-   Inspect APK metadata and signature.
-   Run device tests for native features.
-   Save test evidence.

### Step F --- Report

List every changed file and why. Report test commands and actual
outcomes. List any unavailable hardware/provider. Do not claim
unexecuted tests passed.

### Step G --- Commit safely

-   Keep changes grouped by phase.
-   Never commit keystore or passwords.
-   Never commit real user APKs, extracted private data, or runtime
    logs.
-   Update documentation in the same change as behavior.
-   Preserve app ID, versioning discipline, and signing identity.
-   Do not publish a release automatically unless explicitly requested.

------------------------------------------------------------------------

# 15. Required file/module additions (proposed, not assumed to exist)

The following are proposed boundaries. Adapt them to the repository's
existing conventions after inspection.

``` text
src/
  core/
    capabilityRegistry.ts
    evidenceProvenance.ts
    integrityModels.ts
    providerContracts.ts
    errors.ts
  services/
    projectIntegrityService.ts
    workspaceRecoveryService.ts
    fakeDataGuard.ts
  providers/
    browser/
      browserFileProvider.ts
    android/
      capacitorAndroidProvider.ts
    runtime/
      unavailableRuntimeProvider.ts
      authorizedDebugProvider.ts
  engines/
    archiveIntegrityEngine.ts
    apkComparisonEngine.ts
    testOrchestrationEngine.ts
  screens/
    DeviceManagerScreen.tsx
    SecurityCenterScreen.tsx
    ApkBuilderScreen.tsx
    ApkCompareScreen.tsx
    TestingLabScreen.tsx
```

Native Android source should be maintained in a reproducible location
and included by the Android generation/build workflow. Do not create
native source only in a temporary generated folder.

Proposed Android plugin classes: - `ReaCapabilitiesPlugin` -
`ReaDocumentPickerPlugin` - `ReaWorkspacePlugin` -
`ReaPackageInstallerPlugin` - `ReaInstalledAppsPlugin` -
`ReaScreenshotPlugin` - `ReaDiagnosticsPlugin`

Only create `ReaRuntimeProviderPlugin` after a legitimate authorized
runtime collection mechanism is selected and implemented.

------------------------------------------------------------------------

# 16. Definition of done

REA can be called a reliable APK inspection workstation only when all of
the following are true:

-   [ ] Imported APKs are treated as untrusted and original bytes remain
    immutable.
-   [ ] Corrupt and malicious archives fail safely within defined
    resource limits.
-   [ ] Every stored artifact is hash-verifiable.
-   [ ] Interrupted imports/edits recover safely.
-   [ ] Static analysis is traceable to exact input artifacts.
-   [ ] Decompiler output is accurately described as reconstructed
    output.
-   [ ] Static graph and runtime graph are separate.
-   [ ] Reconstructed preview is not confused with a running APK.
-   [ ] Native install uses PackageInstaller and verifies final package
    state.
-   [ ] Runtime monitor shows only evidence from a real authorized
    provider.
-   [ ] Synthetic data cannot leak into production sessions.
-   [ ] Rebuild is performed by a real toolchain, not a simulated
    planner.
-   [ ] Signing is cryptographically verified and key custody is safe.
-   [ ] Unsupported APKs fail clearly rather than producing fake
    success.
-   [ ] Security findings include evidence and confidence.
-   [ ] Diagnostics are redacted and exportable.
-   [ ] CI runs repeatable tests and builds.
-   [ ] A physical-device acceptance test is completed.
-   [ ] Documentation matches the actual implementation.
-   [ ] Every visible feature has a real function or an honest
    unavailable state.

------------------------------------------------------------------------

# 17. Explicit limitations and decisions that must not be hidden

1.  **A browser cannot install or execute arbitrary APKs.** Native
    Android integration is required.
2.  **A normal Android app cannot freely inspect another app's private
    files or process.** Use authorized instrumentation/debug builds or
    an external provider.
3.  **A full emulator is not a simple WebView feature.** Use a genuine
    supported emulator/provider.
4.  **Static analysis cannot prove runtime behavior.**
5.  **Reconstructed UI is not the actual target application UI.**
6.  **Java-like decompilation is not original source recovery.**
7.  **A rebuild pipeline planner is not an APK compiler.**
8.  **Finding a signing block is not cryptographic signature
    verification.**
9.  **A successful Android wrapper build does not prove all REA tools
    work.**
10. **No universal APK re-builder can guarantee every vendor APK can be
    modified and re-signed.**
11. **Package visibility and installation behavior vary by Android
    version and device policy.**
12. **Root is not required for ordinary APK static analysis and must not
    be used to bypass platform security.**

------------------------------------------------------------------------

# 18. Official documentation to verify during implementation

Use current official documentation before coding platform-specific
behavior:

-   Android package installation:
    https://developer.android.com/reference/android/content/pm/PackageInstaller
-   Android package visibility:
    https://developer.android.com/training/package-visibility
-   Storage Access Framework:
    https://developer.android.com/guide/topics/providers/document-provider
-   Android app-specific storage:
    https://developer.android.com/training/data-storage/app-specific
-   Android background work:
    https://developer.android.com/develop/background-work/background-tasks/persistent
-   Android app signing:
    https://developer.android.com/studio/publish/app-signing
-   Android APK analyzer:
    https://developer.android.com/studio/debug/apk-analyzer
-   Android application sandbox:
    https://source.android.com/docs/security/app-sandbox
-   Capacitor Android: https://capacitorjs.com/docs/android
-   Capacitor plugin development: https://capacitorjs.com/docs/plugins
-   Android Virtualization Framework:
    https://source.android.com/docs/core/virtualization

Do not copy an API example blindly. Check the API's minimum version,
runtime permissions, package visibility, target SDK behavior, device
support, and current Capacitor compatibility.

------------------------------------------------------------------------

# 19. Final instruction to the engineering agent

Treat this specification as the master backlog for REA, but **the
repository is the source of truth**. First establish what each existing
engine actually does, what tests cover, and what the current build
contains. Then implement the roadmap phase by phase.

The most urgent work is:

1.  Eliminate synthetic runtime evidence from production.
2.  Correct false or overconfident capability labels.
3.  Fix the architecture documentation mismatch.
4.  Harden APK import and workspace integrity.
5.  Implement the real native Android bridge and SAF workspace.
6.  Implement PackageInstaller-based installation.
7.  Add a legitimate authorized runtime provider.
8.  Implement a real isolated rebuild/signing toolchain.
9.  Add regression, corruption, and physical-device acceptance tests.

Do not spend the first phase redesigning the dashboard while these
underlying correctness gaps remain. A beautiful screen that reports
fabricated success is worse than an honest screen that explains a
missing capability.

**The target is a dependable, evidence-based APK analysis and
modification workstation---not a collection of buttons that imitate
one.**

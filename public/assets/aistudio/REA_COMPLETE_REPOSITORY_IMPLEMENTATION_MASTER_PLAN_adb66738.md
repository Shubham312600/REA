# REA --- Complete Repository Implementation & Reliability Master Plan

**Repository:** `Shubham312600/REA`\
**Reviewed baseline:** `main` · package `1.32.1` · Android
`versionCode 39` · commit prefix `3d3826b565`\
**Audience:** Google AI Studio coding agent and maintainers\
**Status:** Proposed work. Nothing in this document is claimed to have
been implemented by creating this plan.

> Re-audit the live repository before editing. This plan reflects the
> reviewed baseline and must be reconciled with newer commits. Preserve
> working functionality, inspect every relevant file, and prove each
> change with tests. Do not treat the presence of a screen, class,
> plugin or interface as proof of a working feature.

# 0. Non-negotiable implementation rules

1.  Inspect the current branch, commit, package scripts, lockfiles, app
    version, native wrapper, plugins, workflows and tests before
    changing code.
2.  Make focused changes. Do not rewrite working modules just to match
    this document's suggested structure.
3.  No fake functionality: never claim an install, runtime event, device
    capability, rebuild, signature verification or success unless a real
    operation returned verifiable evidence.
4.  Keep demo/self-test/synthetic data isolated and visibly labelled.
    Never merge it into real target evidence.
5.  Never silently fall back from native functionality to browser
    behavior while still displaying a native success state.
6.  Respect Android application sandbox boundaries. Runtime
    instrumentation is for user-controlled/debuggable apps or explicit
    authorized companion integrations only.
7.  Treat every imported APK, archive, binary, log and database as
    hostile input. Never execute imported APK content on the build host.
8.  Never commit keystores, signing keys, passwords, tokens or
    production secrets. Never print secrets in logs.
9.  Hash original, staged, rebuilt and downloaded artifacts. Verify each
    before marking it ready.
10. Use one authoritative package lockfile and frozen dependency
    installation in CI.
11. Test success, failure, cancellation, timeout, process death, storage
    exhaustion and recovery paths.
12. CI success is not proof of physical-device behavior. Label emulator,
    mocked and real-device evidence separately.
13. Never publish or overwrite a public GitHub release on an ordinary
    `main` push. Release publication must be tag-based or explicitly
    approved.
14. Do not mark a phase complete while acceptance criteria remain
    blocked or untested.
15. Keep original APKs immutable. All edits and rebuilds produce new
    artifacts.
16. Report `PASS`, `FAIL`, `BLOCKED` or `NOT TESTED`; never fabricate
    test counts or delivery evidence.

# 1. Priority roadmap

  ------------------------------------------------------------------------------
  Priority                Workstream                     Required outcome
  ----------------------- ------------------------------ -----------------------
  **P0-01**               Native capability truth        Every native plugin
                                                         independently checked;
                                                         no false READY state

  **P0-02**               SAF import and native staging  Selected APK copied
                                                         into native workspace,
                                                         hashed and verified

  **P0-03**               Package installation lifecycle Real PackageInstaller
                                                         flow, Android
                                                         confirmation and
                                                         post-install
                                                         verification

  **P0-04**               Workspace integrity/recovery   Atomic writes, journal,
                                                         corruption detection
                                                         and safe recovery

  **P0-05**               Runtime evidence truth         Demo, imported, static
                                                         and observed evidence
                                                         separated

  **P0-06**               Hostile-file and large-file    Streaming, limits,
                          safety                         cancellation, parser
                                                         isolation and fuzz
                                                         tests

  **P0-07**               Release workflow safety        Normal pushes cannot
                                                         publish or overwrite
                                                         releases

  **P1-01**               Installed Application Manager  Real inventory and
                                                         supported system
                                                         actions

  **P1-02**               Host rebuild service           Isolated build jobs,
                                                         signing and independent
                                                         output verification

  **P1-03**               Static analysis quality        Evidence, confidence,
                                                         coverage and
                                                         unsupported-feature
                                                         reporting

  **P1-04**               APK comparison/security        Semantic comparison and
                          workspace                      actionable
                                                         evidence-backed
                                                         findings

  **P1-05**               Physical-device acceptance     Repeatable real-device
                                                         test report

  **P2-01**               Authorized Companion Test      Opt-in runtime evidence
                          Agent                          from
                                                         controlled/debuggable
                                                         targets

  **P2-02**               Database/resource workbench    Safe read-only SQLite
                                                         and resource inspection

  **P2-03**               Automated Test Lab             Regression fixtures,
                                                         parser tests and
                                                         evidence reports

  **P2-04**               UX/accessibility/performance   Reliable, accessible,
                                                         responsive application
  ------------------------------------------------------------------------------

**Do not begin P2 work while P0 import, workspace, installation and
evidence correctness are incomplete.**

# 2. Reviewed repository baseline

The reviewed repository had a React/TypeScript/Vite application,
Capacitor Android wrapper, Android build workflow, native plugin source
and injection script. Existing foundations included:

-   Native capability snapshot.
-   SAF document picker.
-   Native workspace operations.
-   PackageInstaller integration.
-   Installed-app inventory foundation.
-   Native diagnostics.
-   TypeScript provider/contracts.
-   APK/APKS/XAPK intake and archive validation.
-   Manifest and binary XML inspection.
-   DEX/Smali inspection and reconstructed Java-like output.
-   ELF/native library inspection.
-   Security posture and call graph.
-   Code Explorer/editor foundations.
-   APK comparison, hashing and archive-integrity modules.
-   Runtime evidence import/parsing and local sandbox self-test.
-   Host rebuild client and rebuild service specification.
-   CI tests and Android APK workflow.

These are foundations, not proof of complete workflows.

## 2.1 Confirmed gaps in the reviewed baseline

1.  `ActualPreviewScreen.tsx` contained an OS Install action with a
    hard-coded disabled state.
2.  The UI/provider/native layers were not connected into one complete
    import → native stage → install → verify flow.
3.  SAF returns a `content://` URI, while the installer expects a path
    in REA's native workspace. A reliable streaming staging bridge was
    missing.
4.  PackageInstaller session submission existed, but a complete
    completion receiver and user-facing state lifecycle were not
    established in the reviewed source.
5.  The capabilities plugin returned a fixed plugin-name list. That does
    not prove each plugin is registered or callable.
6.  Runtime Monitor contained local self-test and imported-log behavior,
    not live tracing of arbitrary imported APKs.
7.  The rebuild client/specification existed, but an actual deployed
    isolated build service/toolchain was not established by the
    repository evidence.
8.  Android release automation needed to be opt-in/tag-only rather than
    publishing on ordinary `main` pushes.
9.  Release checklist evidence still identified physical-device
    acceptance and dependency/security checks as outstanding or not a
    production go-ahead.
10. A previous Android build failure involved Kotlin/AGP injection and
    compile SDK configuration; a later workflow passed. Re-test this
    path after build-system changes.

**Re-check every item against latest `main` before implementation.**
Create `docs/audits/REA_CURRENT_BASELINE_AUDIT.md` with actual branch,
SHA, version, inspected files, commands, test output and evidence links.

# 3. P0-01 --- Native capability truth and plugin health

## Problem

A generic Capacitor handshake can succeed while one plugin is absent,
misregistered, incompatible or throwing. A static list of plugin names
must never make all native features appear ready.

## Required behavior

On cold start, app resume and before opening a native feature:

1.  Detect native Android vs browser.
2.  Read host/app/plugin contract versions.
3.  Check each plugin independently.
4.  Call a harmless read-only health method with timeout.
5.  Store status, checked time, duration, version and safe error.
6.  Refresh stale results when a feature is opened.
7.  Mark only the affected plugin unavailable if its check fails.

Suggested state model:

``` ts
type CapabilityState =
  | "READY" | "DEGRADED" | "UNAVAILABLE"
  | "PERMISSION_REQUIRED" | "UNSUPPORTED_PLATFORM"
  | "CHECKING" | "ERROR";

interface CapabilityHealth {
  id: string;
  state: CapabilityState;
  checkedAt: string | null;
  durationMs: number | null;
  pluginVersion: string | null;
  reasonCode?: string;
  safeMessage?: string;
  supportedOperations: string[];
}
```

Adapt existing types rather than creating duplicate registries.

  -----------------------------------------------------------------------
  Plugin                  Safe health check       Must not do
  ----------------------- ----------------------- -----------------------
  `ReaCapabilities`       Host metadata and       Claim other plugins
                          registry schema         work

  `ReaDocumentPicker`     Verify method           Open picker
                          registration            automatically

  `ReaWorkspace`          Read workspace status   Create/delete user
                                                  files

  `ReaPackageInstaller`   Report installer        Start installation
                          availability            

  `ReaInstalledApps`      Report query            Claim complete
                          support/visibility      inventory
                          limits                  

  `ReaDiagnostics`        Return safe             Collect secrets/private
                          build/device metadata   data
  -----------------------------------------------------------------------

**Triggers:** startup checks; resume refreshes stale checks; feature
open checks its own provider; Retry reruns only the failed check.
Browser mode must show native operations as unavailable.

**Files to inspect:** `src/core/nativeBridge.ts`,
`src/core/capabilities.ts`,
`src/core/providers/capacitorAndroidProvider.ts`,
`src/core/providers/providerContracts.ts`,
`native/android/plugins/ReaCapabilitiesPlugin.kt`,
`scripts/inject-android-plugins.mjs`, `capacitor.config.ts`, diagnostics
UI/tests.

**Acceptance:** remove one plugin from a test build; only that plugin
becomes unavailable. Force timeout/exception; app remains usable.
Browser mode never shows native-ready. Verify all plugins are registered
in generated Android project.

# 4. P0-02 --- SAF import, native staging and project identity

## Problem

A browser `File`, blob or SAF content URI is not automatically a native
workspace path. The installer needs a verified file that it can access
within REA's own workspace.

## User flow and trigger

**Trigger:** user taps `Import APK`.

1.  Check document-picker and workspace capabilities.
2.  Open Android SAF picker.
3.  User chooses a file.
4.  Return URI and metadata; cancellation returns `CANCELLED`.
5.  Stream from `ContentResolver` to a unique temp file in native
    workspace.
6.  Compute SHA-256 during copy.
7.  Enforce size/time/storage limits and support cancellation.
8.  Flush and atomically rename temp file.
9.  Independently verify final size/hash.
10. Validate APK/archive structure.
11. Create project/artifact record and return stable project ID and
    relative path.
12. Show project as READY only after verification.

Suggested record:

``` ts
interface NativeProjectArtifact {
  projectId: string;
  artifactId: string;
  displayName: string;
  relativePath: string;
  sizeBytes: number;
  sha256: string;
  importedAt: string;
  stagingState: "COPYING" | "VERIFYING" | "READY" | "FAILED";
  integrity: "VERIFIED" | "MISMATCH" | "NOT_CHECKED";
}
```

## Native staging requirements

-   Stream; never load a huge APK entirely into memory.
-   Use unique temp file and project-scoped directory.
-   Reject path traversal and unsafe filenames.
-   Check available storage before/during copy.
-   Enforce size/time limits.
-   Support cancellation.
-   Flush and atomically rename.
-   Verify final hash and size.
-   Return only a relative path constrained to REA workspace.
-   Never accept arbitrary absolute path from JavaScript.
-   Delete incomplete temp data or quarantine it on failure.
-   Do not persist a content URI as if it were a permanent path.

Suggested single operation (adapt existing contract):

``` ts
stageDocument({
  uri,
  projectId,
  artifactId,
  expectedMaxBytes
}): Promise<{
  relativePath: string;
  sizeBytes: number;
  sha256: string;
}>
```

**Triggers/failures:** picker cancel → no project; storage low → safe
stop; hash mismatch → quarantine; duplicate hash → offer
open-existing/import-copy; process death → journal recovery; malformed
archive → diagnostic, not READY.

**Supported formats:** define single APK, APKS, XAPK, APKM and split
sets separately. Never call an archive installable until validated.

**Files:** `src/screens/ImportScreen.tsx`, provider contracts/provider,
`ReaDocumentPickerPlugin.kt`, `ReaWorkspacePlugin.kt`, import/workspace
engines, plugin injection and tests.

**Acceptance:** small and large physical-device import; independent hash
comparison; cancellation; storage exhaustion; process kill/restart;
duplicate import; malformed file; prove original source is unchanged and
installer uses staged native path.

# 5. P0-03 --- Complete Android PackageInstaller workflow

## Problem

The reviewed `ActualPreviewScreen.tsx` had a disabled OS Install action.
The native installer/provider foundation did not yet make a complete
user workflow.

## Flow

### Preflight

Before enabling Install:

-   Native Android host and installer plugin healthy.
-   Artifact READY and hash verified.
-   Path belongs to current project workspace.
-   Parse package ID, version, SDK, split identity and signer details.
-   Check device compatibility and existing package.
-   Explain downgrade, signer mismatch, update and storage issues.
-   Do not claim complete split support unless all splits are validated.

### Confirmation

Show app label, package name, version, size, SHA-256, signer
fingerprint, update/replacement warning and Android confirmation
expectation.

### Session

Create PackageInstaller session; stream bytes into session; write all
validated splits with correct names; flush/close; commit.
`SUBMITTED_PENDING_USER` means submission only, not success.

### Completion

Implement a secure status receiver/callback. Handle pending user action,
success, cancellation, aborted, blocked, conflict, incompatible,
invalid, storage failure and unknown status. Deliver Android
confirmation intent safely to foreground activity. Preserve pending
state if app backgrounds.

### Verification

After Android reports success, query PackageManager and verify package
exists, expected version and signer identity where available. Save a
receipt. If package visibility prevents verification, report
`INSTALLED_UNVERIFIED`, not verified success.

Suggested state machine:

``` text
IDLE -> PREFLIGHT -> USER_CONFIRMATION -> SESSION_CREATED
 -> WRITING -> COMMIT_SUBMITTED
 -> USER_ACTION_REQUIRED -> INSTALLING -> VERIFYING
 -> INSTALLED_VERIFIED

Any state may end in CANCELLED, FAILED, TIMED_OUT
or UNKNOWN_REQUIRES_RECHECK.
```

## UI wiring

In `ActualPreviewScreen.tsx`:

-   Remove hard-coded disabled state only after action is connected.
-   Derive enabled state from plugin health, staged artifact integrity
    and preflight.
-   Show exact disabled reason.
-   Show preflight, progress, Android handoff and final verification.
-   Resume pending state when app foregrounds.
-   Retry only retryable failures.
-   Browser mode displays unavailable-in-browser, not fake install.

**Files:** Actual Preview, provider contracts/provider,
`ReaPackageInstallerPlugin.kt`, installed-app plugin, Android
manifest/receiver, state store/tests.

**Acceptance:** real install, user cancel, invalid APK, storage error,
conflict, signer mismatch, incompatible SDK, process death during
pending action, post-install PackageManager verification. Never report
success merely because `commit()` returned.

# 6. P0-04 --- Workspace integrity, corruption and recovery

## Goals

Original source artifacts are immutable. Every derived artifact is
traceable to its source and can be rebuilt if its cache is corrupted.

Example layout (adapt existing):

``` text
rea_workspace/
  workspace.json
  projects/<project-id>/
    project.json
    artifacts/
    analysis/
    rebuild/
    reports/
    journal/
  temp/
  quarantine/
  exports/
```

Manifest fields: schema version, project/artifact IDs, relative path,
size, SHA-256, timestamps, source relationship, parser/tool versions,
last verification and state.

## Atomic write procedure

1.  Write to temp file on same filesystem.
2.  Flush.
3.  Verify expected size/hash.
4.  Atomically rename.
5.  Update journal/manifest atomically.
6.  Remove temp only after final state is durable.

## Journal/recovery

Record operation ID/type, source artifact, temp/final paths, expected
hash and last completed stage. At startup inspect unfinished operations.
Complete only when all preconditions are proven. Otherwise quarantine
temp data and mark recoverable/failed. Never convert missing data into
an empty project.

## Corruption classes

Truncated archive; ZIP central directory mismatch; CRC failure; hash
mismatch; missing split; duplicate ZIP entry; invalid manifest/resource
table; DEX checksum/offset inconsistency; partial write; stale index;
missing artifact; invalid workspace schema.

Each error needs stable reason code, safe message, affected artifact and
recovery action.

## UI

Show integrity per artifact, last verified time, failure reason,
rebuild-derived-index action, re-import source action, diagnostic export
and quarantine listing. Never promise recovery of damaged source bytes.

**Acceptance:** kill app during import/cache/export/download; force hash
mismatch; delete index and regenerate; corrupt metadata; prove source
immutability; test path traversal and project-scoped cleanup.

# 7. P0-05 --- Runtime Monitor evidence truth

## Current limitation

The reviewed Runtime Monitor was a local self-test and imported-log
area, not a live debugger for arbitrary APKs. Preserve self-tests but
label them accurately.

Evidence origins:

``` ts
type EvidenceOrigin =
  | "DEVICE_COMPANION"
  | "IMPORTED_LOG"
  | "STATIC_ANALYSIS"
  | "REA_SELF_TEST"
  | "SYNTHETIC_FIXTURE";
```

Every event must have ID, origin, event type, timestamp, target identity
if known, session ID, payload, confidence and source integrity metadata.

**UI rules:** - Companion evidence: show device/session and observed
source. - Imported log: show filename/hash/parser version. - Static
analysis: say inferred from APK bytes, never runtime. - REA self-test:
say REA tested itself, not target app. - Synthetic fixture: visible only
in demo/test mode and labelled. - No provider: show
`No live runtime provider connected`. - Never show
LIVE/CONNECTED/CAPTURING without real provider heartbeat/session.

## Imported log trigger

User selects log → copy into project → hash → detect format/encoding →
parse in worker with limits → report parsed/ignored/malformed counts →
retain source line references → export diagnostics. Do not silently
discard malformed lines.

**Files:** `src/screens/RuntimeMonitorScreen.tsx`, runtime evidence
engine/parser, provider contracts, tests.

**Acceptance:** opening screen creates no target events; imported logs
retain provenance; self-test cannot be confused with target; malformed
count shown; source hash verified.

# 8. P0-06 --- Authorized REA Companion Test Agent

## Purpose

Collect runtime evidence only from apps the user owns or is authorized
to test, through explicit debug instrumentation or documented
interfaces. Do not bypass Android sandbox protections.

## Pairing trigger

User taps `Connect Companion` → companion displays short-lived QR/code →
user confirms pairing in REA → one-time challenge verified →
authenticated local channel established → target package/version and
event categories shown → user explicitly starts session.

## Event types (only if actually implemented)

App lifecycle; explicit test markers; crash/exception; app-owned
structured logs; permitted performance samples; network metadata emitted
by test app; test framework results; user-defined instrumentation.

Do not claim system-wide private storage, arbitrary method tracing or
unrelated-app access.

## Security

Short-lived pairing; challenge/response; authenticated transport; replay
protection and sequence numbers; target/session binding; minimize/redact
payloads; visible start/stop; no unauthenticated listener;
project-scoped storage; export/delete controls.

## Failure states

Companion absent; expired code; auth failure; protocol mismatch; target
not instrumented; permission denied; connection lost; stream stopped;
quota reached; incomplete session.

**Acceptance:** reject expired/replayed pairing, events carry session
ID, stop prevents further writes, reconnect does not duplicate, scope
remains target-specific.

# 9. P0-07 --- Hostile file and large APK safety

Treat APK/archive/DEX/ELF/XML/ARSC/image/database/log as hostile.

Threats: ZIP bombs, excessive entries, huge decompressed data, path
traversal, duplicate paths, malformed headers, parser recursion, integer
overflow, invalid offsets, memory/CPU exhaustion, Unicode path tricks
and worker crashes.

Create central `AnalysisLimits` for input size, entry count,
cumulative/per-entry uncompressed bytes, compression ratio, path length,
nesting, DEX count, string tables, parser time, worker concurrency, log
line count/length and report size. Choose actual values by device
benchmarks; do not blindly copy arbitrary limits. Show limit reached
clearly.

## Required architecture

-   Stream native copy and archive extraction.
-   Use Web Workers for CPU-heavy parsers where possible.
-   Bound worker count and operation time.
-   Cancellation tokens.
-   Release object URLs and buffers.
-   Persist checkpoints for long jobs where useful.
-   Keep UI responsive.
-   Never execute imported code.

## ZIP rules

Normalize paths; reject absolute paths, `..`, NUL and unsafe separators;
reject duplicate normalized names unless format safely defines them; do
not follow links outside root; verify size and CRC; enforce cumulative
limits; extract to temp; promote only after complete validation; clean
only operation-owned temp directory.

## Parser validation

Check magic/header/version, declared size, offset/length bounds,
alignment, count limits, integer overflow, cross-reference bounds,
truncation and unknown chunks. Return structured diagnostics, not app
crashes.

## Fuzz corpus

ZIP metadata/path, binary XML, DEX tables/offsets, ELF headers/sections,
ARSC chunks, workspace manifests and runtime logs. Convert sanitized
failures into regression fixtures.

**Acceptance:** malformed corpus never crashes app or corrupts project;
cancellation works; limits enforced; worker crash is recoverable.

# 10. P0-08 --- CI, signing and public release safety

Separate three workflows.

## CI

PR/push: frozen dependency install, typecheck, lint, unit/integration
tests, web build, Android debug build, structural APK verification and
short-lived artifacts. No public release creation; PR does not need
production signing secrets.

## Signed candidate

Manual or protected candidate tag: validate version/versionCode; load
signing secrets; build release; verify certificate
fingerprint/package/version; hash APK; generate dependency/SBOM report
if supported; upload candidate artifact. No public release unless
separately approved.

## Public release

Protected version tag or explicit approval only. Confirm tag matches app
version policy and APK comes from same commit; verify signature/hash
again; attach APK/checksum/notes; refuse overwriting existing release by
default; set prerelease deliberately.

Security: minimal token permissions; pin actions; redact secrets; delete
temporary signing files; protected environment for signing; no keystore
in artifacts/repository; debug/release keys separate.

**Acceptance:** push main creates no release; invalid tag fails;
existing release not overwritten; asset hash matches checksum; signer
fingerprint matches expected certificate.

# 11. P1-01 --- Installed Application Manager

Build a screen around existing native installed-app foundation:

-   List visible packages; search label/package.
-   Show version/version code and available install/update metadata.
-   Show system/user classification only when supported.
-   Launch app if launch intent exists.
-   Open Android App Info.
-   Request uninstall through Android confirmation.
-   Export inventory with privacy warning.
-   Link package to imported project by exact package/version.

Android package visibility is filtered. Use narrow legitimate
`<queries>`; do not casually request `QUERY_ALL_PACKAGES` or claim full
inventory.

Never silently uninstall, clear data or force-stop. Never show root-only
operations as available on normal device.

**Acceptance:** test package visibility, launch, App Info, uninstall
approval/cancel, package disappearing between list and action.

# 12. P1-02 --- Secure host rebuild service

The rebuild client/spec is not a deployed build toolchain. Implement a
secure isolated service before claiming rebuild capability.

Architecture:

``` text
REA client
 -> authenticated API
 -> job queue
 -> disposable isolated worker
 -> input validation
 -> allowlisted transformation
 -> resource/DEX build tools
 -> package + zipalign
 -> signing
 -> independent verification
 -> artifact storage
 -> client download + hash verification
```

Supported operations must be explicit: read-only analysis, resource
edit, manifest edit, supported Smali/DEX edit, repackage, re-sign and
split processing. Unsupported constructs fail preflight.

Job states: `QUEUED`, `VALIDATING`, `PREPARING`, `BUILDING`, `ALIGNING`,
`SIGNING`, `VERIFYING`, `READY`, `FAILED`, `CANCELLED`, `EXPIRED`.

Every job has owner/project, source hash, transformation manifest,
pinned toolchain, timestamps, state/progress, redacted logs, output
hash, signer details and expiry.

Security: auth and per-job ownership; rate limits/quotas; ephemeral
isolated workers; no arbitrary client shell; no imported APK execution;
egress restrictions; encrypted transport/storage; short retention;
audit; signing key in dedicated secret manager/service, never client or
worker image.

Pipeline: upload → hash verify → validate → preflight → pinned toolchain
→ safe extract → allowlisted transformation → build → align → sign →
independent signature verify → reopen/validate output → hash → store →
download → client verifies hash → atomic finalize.

**Acceptance:** supported fixture rebuild; harmless edit; independent
APK/signature validation; tampered output rejected; cancellation cleans
worker; cross-user access denied; expired artifact inaccessible.

# 13. P1-03 --- Static analysis accuracy and coverage

Every result explains what was inspected, parser/tool version,
confidence and limitations.

Use/adapt a common finding model:

``` ts
interface AnalysisFinding {
  id: string;
  category: string;
  title: string;
  severity: "INFO" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  confidence: "LOW" | "MEDIUM" | "HIGH";
  status: "CONFIRMED" | "POTENTIAL" | "NOT_ENOUGH_DATA";
  evidence: Array<{
    artifactId: string;
    path?: string;
    offset?: number;
    line?: number;
    symbol?: string;
  }>;
  explanation: string;
  limitation?: string;
  remediation?: string;
}
```

### Manifest/binary XML

Validate namespace/resource refs, exported components by target SDK,
intent filters, permission declarations vs uses, provider authorities,
network security config, cleartext declarations, SDK/features, unknown
attributes and malformed binary XML.

### DEX/Smali

Support multiple DEX files; validate header/checksum/tables/code
offsets; parse exception handlers, annotations/debug metadata where
supported; report unsupported opcodes and incomplete methods; indicate
reflection/dynamic loading limitations. Reconstructed Java-like output
is approximation, not original source.

### ARSC/resources

Resource package/type/key maps, qualifiers, locale/density/night mode,
references, unknown chunks, binary XML links and decode diagnostics.

### ELF

Class/endianness/machine, program/section bounds, dynamic dependencies,
symbols/relocations where supported, ABI mapping, JNI caveats. Never
imply native code executed.

### Call graph

Separate resolved static edges from inferred/unresolved reflection,
dynamic dispatch and JNI edges. Include provenance/confidence.

**Acceptance:** differential tests against trusted tools on lawful
fixtures; malformed corpus; parser coverage matrix; evidence links for
findings; unsupported features shown.

# 14. P1-04 --- APK comparison and security workspace

Compare package identity/version, manifest components,
permissions/features, signer certificate, DEX/classes/methods,
resources, assets, native libraries/ABIs, archive entries/hashes,
network security settings and static findings.

Show Added/Removed/Changed/Unchanged/Unknown. Compare bytes and parsed
semantics, not filenames only.

Security finding fields: rule ID/version, severity/confidence, evidence
path/offset, explanation, preconditions, impact, remediation,
false-positive notes, suppression reason/reviewer, timestamps and
status. Do not call an APK malware solely because a heuristic matched.

Reports: JSON/SARIF and supported HTML/PDF/CSV. Include source hash, REA
version, parser versions, time and coverage limitations. Redact secrets
and private content.

# 15. P1-05 --- Physical-device acceptance

Test actual Android devices across supported API range, at least one
low-memory/low-storage device and relevant ABI variants. Do not claim a
version/ABI until tested.

Minimum scenarios:

1.  Fresh install and app upgrade.
2.  Small/large APK import.
3.  Import cancel and storage exhaustion.
4.  Hash mismatch.
5.  Plugin missing and browser mode.
6.  Package install success/cancel/failure.
7.  Signer conflict/downgrade/incompatible SDK.
8.  Split package validation.
9.  App background/process death during pending install.
10. Export report/APK.
11. Delete project and recover interruption.
12. Corrupt archive.
13. Rebuild service offline/network interruption.
14. Companion disconnect/reconnect.
15. TalkBack and large text.

Store test reports under `docs/device-tests/` with device model,
Android/API, REA version/commit, APK hash, date, steps, expected/actual,
PASS/FAIL/BLOCKED and redacted evidence. Do not commit private
notifications or personal logs.

Release is NO-GO if any P0 fails, signer/hash mismatch exists, known
data loss exists, fake live state exists, normal push can publish
release, critical dependency issue is unresolved without documented
exception, or physical-device acceptance is missing for claimed native
functionality.

# 16. P2-01 --- Database/resource workbench

SQLite: identify DB files; parse metadata; list
tables/indexes/views/triggers; show schema; paginated browsing;
read-only SQL by default; bound query time/results; no extension
loading; safe export; never modify source DB. If editing is later added,
use copy + transaction + rollback.

Resources: browse by type/qualifier; raw and decoded representation;
reference links; preview images without executing content; show
unsupported decode status; safe export.

# 17. P2-02 --- Automated Test Lab

Modes: parser regression, archive integrity, manifest, DEX, resource,
ELF, rebuild validation, signature verification, native plugin contracts
and device checklist.

Fixture labels: `SYNTHETIC`, `OPEN_TEST_FIXTURE`,
`USER_PROVIDED_AUTHORIZED`, `INTERNAL_REGRESSION`. Do not commit
proprietary APKs without permission.

Every test run records fixture ID/hash, REA commit/version, tool
versions, test case, expected/actual, duration, logs, PASS/FAIL/SKIPPED
and skip reason. Demo runs never mix with user project history.

# 18. Cross-application UI/UX contracts

Every button/menu/toggle must define trigger, preconditions, permission,
input, operation, progress, success, failures, cancellation, recovery
and history effect.

Standard states: `READY`, `CHECKING`, `WAITING_FOR_USER`, `RUNNING`,
`CANCELLING`, `CANCELLED`, `SUCCEEDED`, `FAILED`, `PARTIAL`,
`UNAVAILABLE`, `RECOVERY_REQUIRED`.

Errors explain operation, safe reason, source-data safety, partial
output, next action and diagnostic ID. Never expose stack traces,
private paths, tokens or signing details.

Accessibility: TalkBack labels, logical focus, keyboard support,
adequate touch targets, text scaling, contrast, status not color-only,
accessible progress and restored dialog focus.

# 19. Dependencies, toolchain and supply chain

Inventory direct/transitive dependencies, versions, licenses, source,
security, usage and upgrade plan. Identify actual package manager; keep
one authoritative lockfile; frozen CI install. Upgrade in small tested
batches. Pin compatible Node/Java/Gradle/AGP/Kotlin/compile
SDK/Capacitor versions. Record toolchain and lock hash with builds.

Run dependency audit; separate production/dev findings; triage
exploitability; document accepted risk with owner/expiry; do not
globally suppress advisories. Generate SBOM if supported.

Build metadata must include Node/package manager, Java, Gradle, Android
SDK/build tools, AGP/Kotlin, Capacitor, lock hash, commit, command and
APK SHA-256.

# 20. Privacy and secrets

Default to local analysis. Upload artifacts only after explicit user
action for a host rebuild/integration. Explain file, destination,
purpose and retention. Provide cancel/delete where supported. Never send
APK contents to analytics. Redact auth headers/tokens/log secrets. Avoid
device identifiers unless necessary and disclosed. Enforce server-side
ownership for every job/artifact endpoint.

# 21. Exact user-visible triggers and behavior

  ----------------------------------------------------------------------------------
  Trigger           Required operation        Success condition Failure behavior
  ----------------- ------------------------- ----------------- --------------------
  Import APK        SAF → native stream stage Verified artifact No READY project;
                    → hash → validate →       and project       cleanup/quarantine
                    project                                     

  Open project      Validate                  Project opens     Recovery screen, not
                    manifest/artifact/cache   with integrity    empty project
                                              status            

  Install APK       Preflight → confirmation  Verified          Accurate
                    → PackageInstaller →      package/version   failure/cancel; no
                    receiver → PackageManager                   false success

  Open Runtime      Load persisted evidence   Evidence grouped  No provider shown
  Monitor           and provider state        by origin         explicitly; no
                                                                generated target
                                                                events

  Connect Companion Pair/authenticate/start   Authenticated     Disconnect/error
                    explicit session          session and real  state, no synthetic
                                              heartbeat         continuation

  Rebuild APK       Preflight → authenticated Output            Failed job, no
                    job → build → verify →    hash/signature    partial READY
                    download → reverify       receipt           artifact

  Export            Generate temp → validate  Export receipt    Source project
                    → hash → Android                            unchanged
                    save/share                                  

  Delete project    Confirm → cancel/finish   Project removed   Preserve data and
                    jobs → project-scoped     safely            recovery state
                    deletion                                    
  ----------------------------------------------------------------------------------

## 21.1 Open project

Check schema, project references, original hash and derived cache
versions. Regenerate only derived caches. If source missing/corrupt,
show recovery action and never fabricate an empty project.

## 21.2 Delete project

Require confirmation with project name/artifact count. Cancel or safely
finish active jobs. Validate canonical path is inside workspace. Delete
only project-owned files. Never recursively delete a path supplied
directly by UI.

# 22. Suggested architecture (not a mandate to reorganize)

``` text
src/
  core/native/                 capability registry, errors, operation state
  core/providers/              provider contracts and Capacitor provider
  features/import/              import controller and staging contracts
  features/workspace/           integrity, journal and recovery
  features/install/             preflight, state machine and receipt
  features/runtime/             provenance, log parser and companion protocol
  features/rebuild/             job model, client and output verification
  features/installed-apps/      inventory and action controller
  features/reports/             report export
  engines/                      archive, manifest, dex, resources, elf, security
  screens/                      existing screens and new feature screens
native/android/
  plugins/                      existing native plugins
  receivers/                     PackageInstaller completion receiver
  workspace/                     atomic stager and workspace manager
server/rebuild/
  api/ jobs/ workers/ toolchains/ verification/ storage/
tests/
  fixtures/ unit/ integration/ native/ device/ fuzz/
```

Use existing modules where equivalent. Do not create parallel
implementations.

# 23. Implementation phases and gates

## Phase 0 --- Re-audit baseline

Fetch latest main, record branch/SHA/version, inspect source/workflows,
run current tests/build, identify package manager/lockfile, release
behavior and known failures. No edits until baseline is recorded.

**Gate:** baseline audit committed.

## Phase 1 --- Capability truth

Individual health checks, registry, plugin registration verification,
browser/native distinction, diagnostics UI and missing/timeout tests.

**Gate:** every native feature has truthful availability.

## Phase 2 --- Native staging/workspace

SAF streaming copy, atomic staging, hashes, project manifest,
journal/recovery, quotas and Import UI.

**Gate:** import/cancel/crash/recovery pass on physical device.

## Phase 3 --- Installer

Preflight, confirmation, PackageInstaller session, completion receiver,
pending user action, receipt and PackageManager verification.

**Gate:** real install/cancel/failure pass on physical device.

## Phase 4 --- Runtime evidence

Provenance model, remove fake target events, label self-test, imported
log integrity, provider state and UI correction.

**Gate:** no synthetic event appears as observed target evidence.

## Phase 5 --- Hostile file safety

Streaming/workers, central limits, ZIP defenses, parser bounds,
cancellation, fuzz corpus and recovery.

**Gate:** malformed/boundary corpus passes without crash/data loss.

## Phase 6 --- Release safety

CI/candidate/release separation, tag-only/manual approval, signing
verification, checksum, dependency audit and immutable release behavior.

**Gate:** main push cannot publish; candidate/release checks pass.

## Phase 7 --- Installed apps and analysis quality

Installed-app screen, package visibility, supported actions, parser
coverage, APK comparison and security workspace.

**Gate:** UI actions invoke tested real operations.

## Phase 8 --- Rebuild service

Secure API, ownership, isolated workers, pinned toolchain, supported
transformations, build/sign/verify/download/cleanup.

**Gate:** fixture and harmless edit independently verified.

## Phase 9 --- Companion and advanced tools

Pairing, authenticated event transport, provenance, timeline,
database/resource workbench and Test Lab.

**Gate:** security review and authorized-target test matrix pass.

## Phase 10 --- Device acceptance/release

Device matrix, end-to-end workflows, accessibility, performance,
dependency/security review, known limitations and signed APK hash.

**Gate:** all P0 criteria pass; no unresolved critical
data-loss/security defect.

# 24. Minimum test matrix

  ------------------------------------------------------------------------------
  Area                               Unit         Integration    Physical device
  ------------------- ------------------- ------------------- ------------------
  Capability registry                 Yes             Missing                Yes
                                               plugin/timeout 

  SAF picker                     Contract   URI → staged file                Yes

  Native staging           Hash/atomicity     Cancel/recovery                Yes

  Workspace             Path/hash/journal      Crash recovery                Yes

  Package install           State machine     Receiver/status                Yes

  Split install                Validation      Session writes                Yes

  Runtime provenance                  Yes     Import/provider                Yes

  Companion                 Protocol/auth   Disconnect/replay                Yes

  Archive safety            Fuzz/property     Large/malformed                Yes

  DEX/ELF/resources       Parser fixtures        Differential           Optional
                                                     fixtures 

  Rebuild                    Client/state       Real isolated     Install output
                                                       worker 

  Release                 Workflow policy       Candidate/tag  Verify downloaded
                                                                             APK

  Installed apps               Controller          Visibility                Yes
  ------------------------------------------------------------------------------

A test that only checks a button exists is insufficient. Mocks must be
named and isolated. Test reports include skipped tests and reasons.

# 25. Definition of done for every feature

-   [ ] UI trigger has documented behavior.
-   [ ] Preconditions and permissions enforced.
-   [ ] Native/browser support accurately detected.
-   [ ] UI invokes real provider/engine.
-   [ ] Progress and cancellation work.
-   [ ] Success requires verifiable output.
-   [ ] Failures and recovery explained.
-   [ ] Partial output cleaned or recoverable.
-   [ ] Integrity/security/privacy verified.
-   [ ] Unit and integration tests pass.
-   [ ] Device tests pass for native behavior.
-   [ ] Accessibility checked.
-   [ ] Documentation updated.
-   [ ] Demo data isolated.
-   [ ] No unrelated regression.

# 26. Final acceptance checklist

## P0 --- Required for trustworthy native workflows

-   [ ] Each native plugin independently checked.
-   [ ] SAF import works on physical Android.
-   [ ] APK streamed into native workspace.
-   [ ] Staged hash matches source.
-   [ ] Workspace atomic/recoverable.
-   [ ] Corrupt artifacts detected/quarantined.
-   [ ] Actual Preview install action connected.
-   [ ] PackageInstaller completion received.
-   [ ] Installed package independently verified.
-   [ ] Browser cannot pretend native actions work.
-   [ ] Runtime Monitor invents no target events.
-   [ ] Evidence provenance visible.
-   [ ] Large archive processing bounded/cancellable.
-   [ ] Ordinary main push cannot publish release.

## P1 --- Core workstation completeness

-   [ ] Installed Application Manager works.
-   [ ] APK comparison evidence-backed.
-   [ ] Static-analysis coverage shown.
-   [ ] Host rebuild service secured and deployed.
-   [ ] Rebuilt APK independently verified.
-   [ ] Dependency/supply-chain checks run.
-   [ ] Physical-device acceptance report exists.

## P2 --- Advanced capabilities

-   [ ] Authorized Companion Test Agent.
-   [ ] Authenticated runtime timeline.
-   [ ] Database workbench.
-   [ ] Resource workbench.
-   [ ] Automated Test Lab.
-   [ ] Advanced report/regression workflow.
-   [ ] Accessibility/performance acceptance.

# 27. Required coding-agent delivery report

Create
`docs/implementation/REA_INTEGRATION_AND_RELIABILITY_DELIVERY_REPORT.md`
after implementation. Include:

1.  Actual starting branch, commit, package version and versionCode.
2.  Files inspected.
3.  Files created/modified/deleted.
4.  Feature-by-feature status.
5.  Exact UI trigger and provider/engine invoked.
6.  Native plugin registration evidence.
7.  Dependency changes and lockfile.
8.  Exact test commands, counts, failures and skipped tests.
9.  Android build output and APK hash.
10. Physical-device models/API levels and results.
11. Redacted screenshots/log evidence.
12. Security review and limitations.
13. Features intentionally not implemented.
14. Remaining demo/synthetic data and isolation.
15. Release workflow behavior.
16. PASS/FAIL/BLOCKED/NOT TESTED matrix.

Never report "all complete" while a P0 criterion is blocked or untested.

# 28. Final engineering direction

The next version must be judged by trustworthy completed workflows, not
the number of screens or buttons.

The central APK workflow is:

**Select APK → stage native bytes → verify hash → inspect safely → edit
a working copy → rebuild in isolated toolchain → align → sign → verify
signature → download → verify hash → install through Android → verify
installed package.**

The runtime workflow is separate:

**Pair authorized companion → authenticate → start explicit session →
collect permitted events → preserve provenance → stop → verify/export
evidence.**

Static analysis describes what APK bytes contain. Runtime evidence
describes what an authorized test environment observed. Rebuild
verification describes what the build system produced. Installation
verification describes what Android installed. Do not blur these
boundaries.

**Implementation order:** capability truth → native staging/workspace
integrity → install lifecycle → runtime evidence correctness →
hostile-file safety → release safety. Then expand advanced tools.

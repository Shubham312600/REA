# APK Inspector Studio --- Complete Live Preview & Runtime Repair Plan

**Document type:** Engineering audit and implementation specification\
**Status:** Preliminary screenshot-based audit. Source-level root causes
must be confirmed against the repository and a real test APK.\
**Approved architecture:** Both preview modes; both live-update and
rebuild/reload editing; split/resizable workspace.

## 0. Audit boundary

The supplied screenshots show the APK Inspector Studio interface and its
reported states. They do not include the inspected APK, source
repository, Gradle files, runtime logs, or device diagnostics.

This document separates: - **Confirmed symptoms:** directly visible in
the screenshots. - **Likely causes:** hypotheses to prove by source
inspection and reproduction. - **Required fixes:** implementation work
and acceptance tests.

Do not claim that the APK or source code has been completely inspected
yet. Do not mark a feature fixed just because a warning disappears from
the UI.

## 1. Executive summary

  -----------------------------------------------------------------------
  Area                    Confirmed screenshot    Required outcome
                          symptom                 
  ----------------------- ----------------------- -----------------------
  Reconstructed Preview   `SplashActivity`        Decode and resolve
                          reports `0 nodes`;      supported layouts into
                          Layout IR compilation   typed IR; explain
                          fails                   unsupported or non-XML
                                                  UI precisely

  Actual App Preview      Browser runtime cannot  Use a real native
                          call Android            Android bridge and
                          `PackageInstaller` or   Android install/launch
                          execute Dalvik/ART APKs workflow; browser must
                                                  report unsupported

  Runtime isolation       VirtualApp and          Keep unverified
                          BlackBox/SandVXposed    virtualization blocked;
                          are `Not Embedded`;     do not treat these as
                          AVF/pKVM is             ordinary missing
                          `OS-Restricted`         plugins

  Host detection          One screen says "Active Use one live capability
                          Host: Native Android    handshake shared by
                          Capacitor Bridge";      every screen
                          another says            
                          `BROWSER RUNTIME`       
  -----------------------------------------------------------------------

The product must provide two different preview modes:

1.  **Reconstructed Preview:** best-effort static reconstruction of the
    APK UI without executing target code.
2.  **Actual App Preview:** the real APK running under Android's
    application/runtime security model, launched through a native device
    workflow or a separately validated external runtime.

These modes must never be presented as equivalent.

# PART A --- SCREENSHOT FINDINGS

## 2. Finding A: Reconstructed Preview produces zero nodes

### Visible evidence

The first screenshot shows: - A reconstructed preview for
`com.transsion.subroom.activity.SplashActivity` (display text is
truncated). - Activity classification `HIGH • MANIFEST`. - Preview, Raw
XML, Res (0), and Unsup. (0) tabs. - A preview canvas labelled
`411×891dp • 0 nodes`. - Message: "Unable to compile layout IR. Switch
to Raw XML to inspect."

### What this proves

The selected activity did not produce a renderable node tree. It does
**not** prove that the activity has no UI.

Possible causes to investigate: - The activity has no XML layout and
builds views programmatically. - It uses Jetpack Compose or another
custom rendering system. - The activity displays a theme/window
background or Android splash screen rather than a content layout. -
`setContentView()` or `LayoutInflater.inflate()` calls were not
traced. - The layout resource ID was not resolved. - Binary XML or
`resources.arsc` decoding failed. - Styles, themes, includes, merge
tags, custom views, or resource qualifiers are unsupported. - The actual
launch screen belongs to another activity or is loaded dynamically. -
Required APK splits or feature resources were not loaded.

### Required fix

Replace the all-or-nothing compilation path with staged extraction,
resolution, typed IR compilation, partial rendering, and structured
diagnostics. A failed stage must not be represented as a genuinely empty
layout.

## 3. Finding B: Actual App Preview is blocked by browser runtime

### Visible evidence

The second and third screenshots show: - "Actual App Preview." - A
"Strategy B Feasibility Gate." - VirtualApp and BlackBox / SandVXposed
marked `Not Embedded`. - AVF / pKVM Microdroid marked `OS-Restricted`. -
`Host Execution Environment — BLOCKING`. - Environment identified as
`BROWSER RUNTIME`. - Explanation that browsers cannot invoke Android
`PackageInstaller` or execute Dalvik/ART APKs. - A stated requirement
for a native Android Capacitor plugin with `PackageInstaller`. - SDK and
ABI checks described as static analysis only. - A different screen
saying "Active Host: Native Android Capacitor Bridge."

### What this proves

Host detection is inconsistent or the two screens are reading different
sources of truth. Investigate whether: 1. The app is running in a
browser preview while a static label claims the native bridge is active.
2. Capacitor is present but the custom native plugin is not registered
or callable. 3. The compatibility screen uses a different host-detection
function. 4. The native plugin is mocked or capability flags are
hardcoded. 5. A browser build is being used to test a device-only
feature.

### Required fix

Create one authoritative capability service. It must query the real
native bridge, validate its response, and provide the same result to
every preview and compatibility screen. Browser mode must always report
APK installation/execution unavailable.

## 4. Finding C: Virtualization options are not available

The dialog reports VirtualApp and BlackBox / SandVXposed as
`Not Embedded`, and AVF/pKVM as `OS-Restricted`.

These are not simple missing JavaScript dependencies: - VirtualApp and
BlackBox-style systems rely on deep Android process, package-manager,
binder, or runtime behaviour. Compatibility, licensing, maintenance, and
Android-version support need independent verification. - AVF/pKVM
depends on platform, hardware, firmware, OS support, and privileged
interfaces unavailable to ordinary apps on many devices. - A browser
cannot host Android PackageManager, ART, or the Android app sandbox.

**Decision:** Do not bundle or enable these frameworks merely to turn
the feasibility gate green. The supported baseline is native Android
install-and-launch with user consent, plus static/reconstructed
inspection. Any separate isolation runtime requires its own security and
device-compatibility review.

# PART B --- TARGET ARCHITECTURE

## 5. Module boundaries

``` text
APK Inspector UI
├── Workspace Controller
│   ├── Split/resizable panes
│   ├── Selected APK/activity
│   ├── Preview mode
│   └── Editor/dirty-state coordination
├── APK Intake & Package Model
│   ├── SAF/document picker
│   ├── APK/split APK/APKS/XAPK validation
│   ├── ZIP/container inspection
│   └── Immutable original + working copy
├── Static Analysis Pipeline
│   ├── Manifest decoder
│   ├── Resource table decoder
│   ├── Binary XML decoder
│   ├── DEX/Smali analysis
│   ├── Layout/resource resolver
│   └── Activity/component graph
├── Reconstructed Preview Pipeline
│   ├── Layout source discovery
│   ├── Resource qualifier resolver
│   ├── Layout IR compiler
│   ├── Unsupported-node registry
│   ├── Preview renderer
│   └── Live-update event stream
├── Code Explorer & Editors
│   ├── Raw XML editor
│   ├── Smali/DEX viewer
│   ├── Resource editor
│   └── Working-copy change tracker
├── Build/Rebuild Pipeline
│   ├── Resource/manifest patching
│   ├── Smali/DEX patching
│   ├── Repackaging/alignment
│   ├── Signing
│   └── Validation/rollback
└── Actual Preview Adapter
    ├── Browser capability adapter (no APK execution)
    ├── Native Capacitor Android plugin
    │   ├── Package inspection
    │   ├── Install-session management
    │   ├── Install status callback
    │   ├── Launch/stop
    │   ├── Installed-package verification
    │   └── Optional consent-based capture
    └── Optional external-emulator adapter
```

### Non-negotiable separation

-   Reconstructed renderer never executes target APK code.
-   Browser adapter never claims it can install or run APKs.
-   Native bridge exposes no arbitrary shell execution.
-   Original APK remains immutable; all edits use a working copy.
-   Actual preview uses Android's real package/runtime security
    boundaries unless a separately reviewed runtime is built.
-   Never bypass signature checks, Android consent prompts,
    package-install restrictions, or platform security.

## 6. Preview mode definitions

### 6.1 Reconstructed Preview

Statically reconstruct, where supported: - Android binary XML layouts. -
Standard View/ViewGroup structures. - Common layout containers and
attributes. - Resource references, strings, dimensions, colors, and
drawable metadata. - Themes and styles to supported extent. - Include
and merge tags. - ConstraintLayout constraints where metadata is
available. - Layout variants by orientation, size, density, and
locale. - Menus/navigation metadata. - Compose detection and honest
fallback when runtime reconstruction is unavailable.

Label all output `Reconstructed`. Identify approximations. A rendered
result is not proof of actual runtime behaviour.

### 6.2 Actual App Preview

Supported baseline: 1. Confirm native Android host and plugin
capabilities. 2. Validate APK or complete split set. 3. Display package,
version, signer, SDK requirements, and requested permissions. 4. Explain
install/replace implications. 5. Use Android's supported package
installation flow and user confirmation. 6. Observe the real install
result. 7. Verify installed package identity. 8. Launch the installed
package/activity through supported Android APIs. 9. Return to Inspector
with real status and available diagnostics. 10. Offer cleanup only where
permitted and explicitly confirmed.

If already installed, verify package identity and signer/version before
offering launch. Never silently replace an installed app.

### 6.3 No false embedded-execution promise

A normal Android app cannot draw an arbitrary APK's real UI inside its
own Activity merely by adding a dependency. The target expects its own
package identity, process, class loader, resources, permissions, and
framework environment.

Do not claim "embedded actual preview" unless a separately engineered
runtime has been validated across supported Android versions and passed
security and policy review. The default actual preview is native
install-and-launch, not an in-process imitation.

# PART C --- RECONSTRUCTED PREVIEW REPAIR

## 7. APK intake and validation

Implement: - APK signature and ZIP structure validation. - APK vs
split-set detection. - APKS/XAPK recognition only where supported. -
Base/configuration/feature split relationship validation. -
Missing/duplicate split detection. - File-size and decompression
limits. - ZIP path traversal protection. - Malformed archive
rejection. - Cancellation and progress. - Immutable source copy and
isolated working directory.

Do not treat a base APK as a complete installable package if required
splits are missing.

## 8. Independent manifest/resource decoding

Create independently diagnosable stages: 1. `AndroidManifest.xml`
decoding. 2. `resources.arsc` parsing. 3. Binary XML decoding. 4.
Resource ID/name mapping. 5. Resource configuration selection. 6. Layout
resource discovery. 7. Theme/style resolution. 8. Drawable and dimension
resolution.

Each stage returns structured success, partial success, or failure with
error code and source location. Do not collapse every error into "Unable
to compile layout IR."

## 9. Trace SplashActivity to its UI source

For the selected activity: - Read manifest declaration, launcher intent
filter, exported state, and theme. - Inspect DEX/Smali for
`setContentView(int)`, `setContentView(View)`, `LayoutInflater.inflate`,
Compose setup, fragment transactions, and navigation setup. - Trace
referenced resource IDs to layout resources. - Inspect
application/activity theme and window background. - Check aliases and
splash-screen APIs. - Determine whether the activity immediately
forwards to another activity. - Check whether required resources live in
a split APK.

A splash activity may legitimately have no conventional XML layout. In
that case show "No XML layout attached" with theme/resource/code
inspection---not a fake empty layout.

## 10. Staged Layout IR compiler

Stages: 1. Parse XML into a syntax tree. 2. Resolve resource references.
3. Resolve style/theme inheritance. 4. Resolve dimensions, colors,
strings, and drawable references. 5. Normalize supported tags and
attributes. 6. Resolve includes and merge nodes. 7. Convert supported
elements into typed IR nodes. 8. Record unsupported elements as explicit
unsupported IR nodes. 9. Validate parent/child constraints and layout
parameters. 10. Produce diagnostics and a partial renderable tree where
safe.

One unsupported custom view must not erase supported siblings.

### Required IR node fields

-   Stable node ID.
-   Source file and line/column where available.
-   Original XML tag.
-   Resolved widget type.
-   Parent/child relationships.
-   Original and resolved attributes.
-   Width/height/margins/padding/gravity.
-   Visibility/enabled state.
-   Text/content description.
-   Resolved colors, dimensions, and resource references.
-   Background/drawable metadata.
-   Click/focus metadata without executing target code.
-   Unsupported/approximation flags.
-   Diagnostics.

Map rendered nodes back to source XML/resource IDs.

## 11. Capability-based renderer registry

Use a registry, not one monolithic switch statement. Each renderer
declares supported tags/attributes, required metadata, implementation,
approximation limits, fallback, and tests.

Initial priority: - TextView and common variants. - ImageView. - Button
and common controls. - LinearLayout. - FrameLayout. - RelativeLayout. -
ScrollView / HorizontalScrollView. - ConstraintLayout with constraint
diagnostics. - RecyclerView as a clearly labelled placeholder unless
adapter data can be statically recovered. - Common Material widgets as
approximations when exact library rendering is unavailable. - Custom
views as labelled placeholders with source navigation.

Never execute target custom-view constructors or application code inside
the inspector renderer.

## 12. Compose and programmatic UI

Detect Compose indicators from dependencies and DEX references. Do not
assume a Compose activity has XML.

For Compose/programmatic UI: - Show `Compose / Programmatic UI detected`
or `Layout not statically reconstructable`. - Provide DEX/Smali
navigation and resource inspection. - Show a static approximation only
when reliable metadata exists. - Never label guessed content as a real
reconstruction. - Keep Actual App Preview available through native
execution when supported.

## 13. Replace the generic zero-node state

  -----------------------------------------------------------------------
  Condition                           Required UI
  ----------------------------------- -----------------------------------
  Layout found and compiled           Render node tree and real node
                                      count

  Partially supported                 Render supported nodes; list
                                      unsupported reasons

  No XML layout attached              Explain likely
                                      programmatic/Compose/theme UI and
                                      offer source inspection

  Resource unresolved                 Show missing ID/name and resolver
                                      stage

  Binary XML decode failed            Show decoder error and safe
                                      diagnostics

  IR compilation failed               Show stage, source location,
                                      exception category, recovery action

  Split APK missing                   Identify missing package split

  Cancelled                           Show cancellation, not APK
                                      corruption
  -----------------------------------------------------------------------

`0 nodes` must never be the only diagnostic.

## 14. Raw XML, Resources, Unsupported tabs

-   Raw XML shows decoded XML and source identity; if decode fails,
    label the data as undecoded binary XML.
-   Provide syntax highlighting, search, and open-in-editor.
-   `Res (0)` must be computed from actual extraction/resolution
    results, not hardcoded.
-   `Unsup. (0)` must be computed from actual unsupported
    nodes/features.
-   Every unsupported item includes reason, source reference, and
    fallback.
-   Distinguish missing resources from resources irrelevant to the
    selected layout.

# PART D --- ACTUAL PREVIEW AND NATIVE BRIDGE

## 15. One authoritative capability contract

Use one typed contract; names may follow existing project conventions:

``` ts
type HostRuntime = "browser" | "android-native" | "external-emulator" | "unknown";

interface PreviewCapabilities {
  hostRuntime: HostRuntime;
  nativeBridgeAvailable: boolean;
  packageInstallerAvailable: boolean;
  canInstallApk: boolean;
  canInstallSplitSet: boolean;
  canLaunchInstalledPackage: boolean;
  canObserveInstallStatus: boolean;
  canCaptureScreen: boolean;
  androidApiLevel?: number;
  appVersion?: string;
  pluginVersion?: string;
  limitations: string[];
}
```

Rules: - Browser always reports APK installation/execution
unavailable. - Capacitor presence alone does not prove the custom native
plugin works. - Native mode requires a real handshake. - Missing method,
exception, unsupported API, or permission denial becomes a structured
capability result. - All screens use the same service. - Refresh when
host/activity resumes where appropriate. - Remove hardcoded host labels
and static compatibility flags.

## 16. Resolve contradictory host labels

Search for every source of: -
`Active Host: Native Android Capacitor Bridge` - `BROWSER RUNTIME` -
`Host Execution Environment — BLOCKING`

Inspect duplicate capability services, hardcoded demo data, browser
fallbacks, stale state, and separate environment detection functions.

Add tests proving all screens display the same host and capability
result for the same session.

## 17. Native Capacitor plugin

Implement a dedicated Kotlin Android plugin with narrow typed methods: -
`getCapabilities()` - `inspectPackage(uriOrManagedReference)` -
`validateInstallSet(...)` - `beginInstallSession(...)` -
`commitInstallSession(...)` - `getInstallStatus(sessionId)` -
`launchInstalledPackage(packageName, activityName?)` -
`getInstalledPackageInfo(packageName)` -
`cancelInstallSession(sessionId)` where supported -
`getLastOperationDiagnostics()`

Do not expose arbitrary shell commands, arbitrary file paths, or
unrestricted PackageManager operations to JavaScript.

Use documented Android APIs and user-consent flows. Handle
unknown-source settings, install permission, device policy restrictions,
and pending user action accurately.

## 18. PackageInstaller workflow

1.  Validate archive and split metadata.
2.  Create install session.
3.  Stream APK bytes into the session; never load a large APK fully into
    memory.
4.  Commit using supported Android APIs.
5.  Receive and persist result callback.
6.  Distinguish success, pending user action, blocked, incompatible,
    invalid APK, signature conflict, insufficient storage, and
    cancellation.
7.  Re-query installed package after success.
8.  Verify package name, version, and signer identity.
9.  Offer launch only after verification.
10. Preserve original APK and provide cleanup guidance.

Never silently uninstall or overwrite an existing application. Do not
bypass signature/package conflicts.

## 19. Launch workflow

-   Verify installation.
-   Resolve launch intent or selected exported activity safely.
-   Respect exported-component and permission restrictions.
-   Launch through supported Android APIs.
-   Report when no launchable activity exists.
-   Do not use reflection or hidden APIs to bypass Android restrictions.
-   Do not promise target-app introspection beyond legitimate Android
    access.

## 20. Optional screen capture

If an in-workspace live visual feed is required: - Evaluate Android
MediaProjection and its user-consent requirements. - Show system capture
consent. - Indicate when capture is active. - Stop when user ends it or
lifecycle rules require. - Avoid capturing unrelated screens without
explicit consent. - Meet applicable foreground-service and notification
requirements. - Label it screen mirroring/capture, not embedded
execution.

If capture is unavailable, retain install-and-launch and let the user
return to Inspector manually. Never fabricate a live feed.

# PART E --- VIRTUALIZATION FEASIBILITY

## 21. Keep unverified options blocked

Use truthful statuses: - `SUPPORTED` - `SUPPORTED_WITH_USER_CONSENT` -
`DEVICE_TEST_REQUIRED` - `NOT_INSTALLED` - `NOT_EMBEDDED` -
`OS_RESTRICTED` - `UNSUPPORTED_ON_THIS_HOST` - `BLOCKED_BY_POLICY` -
`ERROR`

Every status needs evidence, reason, and next action.

### VirtualApp and BlackBox / SandVXposed

Before considering integration, review: - Current upstream maintenance
and Android API support. - License and redistribution terms. - Required
hooks/hidden APIs. - Process/package isolation boundaries. - Supported
Android versions and OEM devices. - Security implications of executing
untrusted APKs. - Native ABI support. - Build reproducibility and
supply-chain risk. - Whether the code can legally and technically be
embedded.

Do not report embedded until exact library/source is present, built,
packaged, and device-tested. Do not silently enable unsupported hooks.

### AVF / pKVM Microdroid

Treat this as optional platform infrastructure, not a normal app plugin.
Detect support only through documented APIs and device capability
checks. If unavailable, report `OS_RESTRICTED`. Never attempt privilege
escalation, exploit-based enablement, or hidden-API bypasses.

### Recommended default

Ship native PackageInstaller install-and-launch as the actual-preview
baseline. Keep reconstructed preview available in browser and native
hosts. Experimental isolation stays disabled until it passes dedicated
security and device compatibility review.

# PART F --- LIVE EDITING AND WORKSPACE

## 22. Approved editing modes

The agreed product choices are: - **Preview:** both Reconstructed
Preview and Actual App Preview. - **Editing:** both live updates and
rebuild/reload. - **Workspace:** split/resizable.

These are different workflows.

## 23. Reconstructed Preview live updates

When supported XML/resource properties are edited: 1. Save to working
copy. 2. Validate changed source. 3. Re-run only affected
parser/resolver stages. 4. Rebuild affected IR subtree. 5. Update
renderer. 6. Preserve selection, zoom, bounds, and scroll. 7. Show
invalid-edit diagnostics inline. 8. Support undo/redo and revert. 9.
Never mutate original APK.

Use debounced updates for text editing and immediate updates for
discrete property controls. Cancel obsolete jobs when newer edits
arrive.

Track dependencies: layout → included layouts; layout → styles/themes;
layout → strings/dimensions/colors/drawables; resources → configuration
variants; activity → theme and layout/code entry points. Use full
rebuild if dependency tracking is incomplete.

## 24. Actual App Preview rebuild/reload

Actual preview cannot safely hot-swap arbitrary target classes/resources
into a running ART process.

Workflow: 1. Edit working copy. 2. Validate XML/resources/code. 3. Show
change summary. 4. Rebuild APK/split set. 5. Align and sign using
explicit signing configuration. 6. Validate archive, manifest, DEX,
resources, and signature. 7. Compare package, version, signer, and
install compatibility. 8. Ask before installing/updating. 9. Install
through PackageInstaller. 10. Relaunch after successful install. 11. On
failure, show diagnostics and retain previous artifact.

Never call a reconstructed renderer refresh "Actual App Preview live
update."

## 25. Split/resizable workspace

Target panes: - Left: project tree, activities, resources, files, code
explorer. - Centre: selected preview/editor. - Right: properties,
bounds, diagnostics, resource details.

Requirements: - Resizable dividers and minimum pane sizes. - Persisted
pane sizes and selected workspace mode. - Mobile collapse/expand or
stacked mode. - Tabs for Preview, Raw XML, Resources, Unsupported,
Diagnostics. - Unsaved-change indicator. - Stable selection across
tabs. - No edit loss when resizing or changing preview mode.

On narrow phones, do not force three unreadably narrow columns.

# PART G --- DEPENDENCIES AND EMBEDDED ENGINES

## 26. Dependency policy

Do not add every available library blindly. Each dependency needs: - A
specific feature owner. - Supported Android/JDK/Gradle range. -
Maintained source and license review. - Pinned version in version
catalog. - Vulnerability and conflict check. - Minimal proof-of-concept
test. - Reason it must run on-device. - Removal plan if incompatible.

Use existing project versions as baseline. Select exact versions only
after inspecting Gradle wrapper, Android Gradle Plugin, Kotlin,
compileSdk, minSdk, Java/JDK, Capacitor, and current lockfiles. Do not
invent version numbers or paste arbitrary old tutorial versions.

## 27. Required dependency categories

The following is a candidate shortlist, not a declaration that these
libraries are already installed or all must be bundled.

### Android foundation

  -----------------------------------------------------------------------
  Capability              Candidate technology    Integration notes
  ----------------------- ----------------------- -----------------------
  Native language         Kotlin                  Native plugin and
                                                  Android integration

  UI                      Existing app UI stack;  Do not migrate the
                          Compose only if already entire app just for
                          used or justified       this feature

  Async work              Kotlin Coroutines       Background parsing,
                                                  streaming, cancellation

  Lifecycle               AndroidX Lifecycle      Lifecycle-aware
                                                  operations

  File access             Storage Access          User-selected APKs and
                          Framework / AndroidX    persisted URI access
                          DocumentFile            

  Background jobs         WorkManager             Cancellable
                                                  long-running
                                                  analysis/build tasks
                                                  where appropriate

  Local database          Existing DB; Room if    Projects, metadata,
                          needed                  operation history

  Preferences             Existing settings store Workspace and user
                          / DataStore if needed   preferences

  Bridge                  Existing Capacitor core Web/native boundary
                          and Android integration 

  Custom plugin           Project-owned Capacitor PackageInstaller and
                          Android plugin          native capability
                                                  methods
  -----------------------------------------------------------------------

### APK archive and package inspection

  -----------------------------------------------------------------------
  Capability              Candidate               Notes
  ----------------------- ----------------------- -----------------------
  ZIP parsing             `java.util.zip` for     Enforce size,
                          basic safe reads;       entry-count, path, and
                          maintained archive      decompression limits
                          library if needed       

  7z/RAR                  Only if product scope   Not needed for APK
                          requires and            baseline
                          licensing/platform      
                          support is verified     

  APK container           Dedicated APK parser or Validate split sets
                          controlled              
                          ZIP/manifest/resource   
                          pipeline                

  Binary XML              Android resource        Test against real APK
                          decoder /               corpus
                          Apktool-compatible      
                          decoder                 

  Resource table          Apktool-compatible      IDs, qualifiers,
                          resource decoder        references, malformed
                                                  tables

  Manifest                Binary XML decoder plus Independent of UI
                          typed manifest model    renderer
  -----------------------------------------------------------------------

### DEX and Smali

  ------------------------------------------------------------------------
  Capability               Candidate               Notes
  ------------------------ ----------------------- -----------------------
  DEX parsing              dexlib2                 DEX
                                                   structure/instruction
                                                   access

  Smali                    smali / baksmali        Pin mutually compatible
  assembler/disassembler   compatible toolchain    versions

  Java-like decompilation  JADX core               Run Android
                                                   compatibility/memory
                                                   spike; desktop JADX is
                                                   not automatically
                                                   Android-embeddable

  DEX metadata             dexlib2                 Activities, methods,
                                                   references, strings,
                                                   navigation
  ------------------------------------------------------------------------

Do not assume desktop JADX dependencies work on Android. If it cannot
run safely on-device, use a separately packaged analysis worker or
explicitly configured backend; do not ship an incomplete decompiler
silently.

### Resource/layout processing

Required capabilities: - Binary XML decoder. - `resources.arsc`
parser. - Resource ID/name index. - Density/orientation/locale
resolver. - Namespace-aware XML parser. - Typed layout IR and
diagnostics. - Drawable metadata parser. - Theme/style inheritance
resolver.

Potential technologies include Apktool-compatible components, Android
XML pull parsing, and project-owned resolver/compiler modules. Choose
after a compatibility spike against the actual min SDK and toolchain.

### Rendering/editor

  -----------------------------------------------------------------------
  Capability              Candidate               Notes
  ----------------------- ----------------------- -----------------------
  Reconstructed renderer  Existing UI framework   Render IR; never load
                                                  target app code

  Code editor             Existing editor or      XML/Smali editing and
                          maintained Android code diagnostics
                          editor                  

  Syntax highlighting     Editor-native support   Must handle large files
                          or maintained tokenizer 

  Diff                    Small tested diff       Original vs working
                          implementation or       copy
                          maintained library      

  Undo/redo               Editor/state layer      Working-copy change
                                                  model

  Zoom/pan                Existing preview canvas Preserve bounds and
                                                  selection
  -----------------------------------------------------------------------

### Build/alignment/signing

Evaluate compatible versions of: - Apktool-compatible resource rebuild
components. - DEX/Smali assembler. - Android build tools for
alignment. - APK signing implementation. - Signature verification
implementation. - ZIP/package validation. - Manifest/resource
validation.

Signing requirements: - Never use a hidden default key and imply it is
the developer's production identity. - Distinguish test signing from
user-supplied signing. - Explain that editing generally invalidates the
original APK signature. - Do not claim an edited APK can update the
installed original unless package identity and signer compatibility
permit it. - Never overwrite original APK. - Verify output signature and
package metadata before offering installation.

### Optional screen capture

Use documented Android MediaProjection through a native component with
explicit consent and required foreground-service handling. Do not add a
third-party capture SDK unless a demonstrated platform gap requires it.

## 28. Native plugin integration checklist

-   [ ] Plugin source exists.
-   [ ] Plugin is registered in Android application.
-   [ ] Typed JS/TS request/response models match native methods.
-   [ ] Permission and consent flows work.
-   [ ] Unsupported APIs return structured errors.
-   [ ] Browser implementation returns `UNSUPPORTED_ON_THIS_HOST`.
-   [ ] Native handshake returns actual Android API and plugin version.
-   [ ] Install callbacks survive activity recreation where required.
-   [ ] Pending user action is surfaced.
-   [ ] Split install sessions are tested.
-   [ ] Large APKs are streamed.
-   [ ] Cancellation and cleanup work.
-   [ ] No arbitrary shell or unrestricted hidden API is exposed.
-   [ ] Tests cover success and failure.
-   [ ] Physical-device test verifies the packaged plugin, not a mock.

# PART H --- SECURITY, PERFORMANCE AND TESTING

## 29. Untrusted APK handling

Treat every APK as untrusted input: - Validate ZIP entry paths; prevent
traversal. - Limit compressed/expanded sizes, entry count, and
nesting. - Detect decompression bombs. - Stream large files. - Set
timeouts and cancellation. - Never execute target code during static
analysis. - Never invoke target constructors or static initializers. -
Never load target DEX into Inspector process. - Do not trust manifest
strings, resource names, or archive metadata. - Sanitize displayed
text/XML. - Isolate temporary files and clean safely. - Preserve source
integrity. - Keep signing secrets and sensitive paths out of logs.

## 30. Performance

-   Parse large APKs off the UI thread.
-   Stream archive entries.
-   Use bounded caches for resources and IR.
-   Cancel obsolete parse/compile jobs.
-   Avoid full recompilation after every keystroke.
-   Show progress for extraction, DEX analysis, resource decoding,
    rebuild, signing, installation.
-   Keep UI responsive.
-   Apply memory/time limits to hostile or unusually large APKs.
-   Benchmark small, medium, and large representative APKs.

## 31. Structured error model

Every operation returns: - Stable error code. - Human-readable
message. - Operation/stage. - Relevant file/resource/activity. -
Recoverability. - Suggested action. - Safe diagnostic details. -
Correlation/operation ID.

Never swallow exceptions and turn them into an empty preview, zero
resources, or generic unsupported result.

## 32. Test APK corpus

Create or obtain legally usable fixtures covering: 1. Simple XML
activity. 2. Splash theme with no content layout. 3. Programmatic View
UI. 4. Jetpack Compose UI. 5. Nested include/merge. 6. Multiple resource
qualifiers. 7. Styles and theme inheritance. 8. ConstraintLayout. 9.
Custom views. 10. RecyclerView. 11. Binary XML edge cases. 12. Missing
resource. 13. Corrupt resource table. 14. Single APK. 15. Base plus
configuration splits. 16. Missing split. 17. Invalid ZIP. 18. Archive
rejected by decompression limits. 19. Large APK. 20. Native libraries
for multiple ABIs.

Record provenance, expected behaviour, and results.

## 33. Reconstructed Preview tests

-   [ ] Correctly identifies activity and layout when statically
    discoverable.
-   [ ] Distinguishes splash theme from content layout.
-   [ ] Decodes binary XML.
-   [ ] Resolves resource references.
-   [ ] Renders supported nodes.
-   [ ] Unsupported custom nodes do not erase supported siblings.
-   [ ] Reports unsupported nodes accurately.
-   [ ] Shows correct node/resource counts.
-   [ ] Maps preview selection to source.
-   [ ] Updates after supported XML edits.
-   [ ] Shows diagnostics rather than unexplained zero nodes.
-   [ ] Never executes target code.
-   [ ] Handles Compose/programmatic UI honestly.

## 34. Actual Preview tests

On supported physical devices/API levels: - \[ \] Browser reports actual
APK execution unsupported. - \[ \] Packaged native plugin handshake
succeeds. - \[ \] All screens report same host runtime. - \[ \] APK
validation works. - \[ \] Split validation/install works. - \[ \] User
confirmation is respected. - \[ \] Pending user action is handled. - \[
\] Signature conflicts are reported. - \[ \] Install failure is
accurate. - \[ \] Successful install is verified through
PackageManager. - \[ \] Valid launchable package launches. - \[ \]
No-launcher activity is reported. - \[ \] Existing package is not
silently replaced. - \[ \] Cancellation and cleanup work. - \[ \]
Optional capture requests consent and stops correctly.

## 35. Dependency/build verification

Before adding a library: - \[ \] Confirm Gradle wrapper. - \[ \] Confirm
Android Gradle Plugin. - \[ \] Confirm Kotlin. - \[ \] Confirm
compileSdk, targetSdk, minSdk. - \[ \] Confirm Capacitor and plugin API
compatibility. - \[ \] Confirm Java/JDK toolchain. - \[ \] Review
transitive dependencies and duplicate classes. - \[ \] Review
licenses/redistribution. - \[ \] Run vulnerability scan. - \[ \] Build
minimal proof of concept. - \[ \] Test minimum supported and current
target Android API. - \[ \] Pin version in catalog. - \[ \] Document
dependency rationale.

## 36. Evidence to collect for a true root-cause report

### Project/build

-   Repository URL, branch, commit, `git status`.
-   `settings.gradle` / `.kts`.
-   Root and app Gradle files.
-   Gradle wrapper properties.
-   Version catalog.
-   `package.json` and lockfile if web UI is used.
-   Capacitor config and plugin registration.
-   Android manifest and native plugin source.

### Reconstructed Preview

-   Selected APK and hash.
-   Decoded manifest.
-   Activity and intent-filter model.
-   Layout/resource IDs referenced by activity.
-   Binary XML decoder logs.
-   Resource resolver logs.
-   Layout IR compiler logs and stack trace.
-   Raw XML if present.
-   Node registry and unsupported-feature diagnostics.

### Actual Preview

-   Device model and Android API.
-   App build variant and host URL/runtime.
-   Native plugin registration output.
-   Capability handshake request/response.
-   PackageInstaller result callback.
-   Relevant logcat output.
-   Installed package metadata before/after.
-   Reproduction steps for conflicting host labels.

Never include signing passwords, private keys, access tokens, or secrets
in logs.

# PART I --- IMPLEMENTATION PHASES

## 37. Phase 0: Baseline/source audit

1.  Inspect repository, branch, commit, and working tree.
2.  Map preview components/routes.
3.  Find code producing `0 nodes`.
4.  Find Layout IR compiler and error handling.
5.  Find host-runtime detection.
6.  Find both host labels and their sources.
7.  Find native plugin registration and implementation.
8.  Find virtualization feasibility checks.
9.  Inventory dependencies and licenses.
10. Reproduce each screenshot state with diagnostics enabled.

**Exit gate:** source-linked root-cause report for each visible failure.

## 38. Phase 1: Capability detection

1.  Define single capability contract.
2.  Implement browser adapter.
3.  Implement native bridge handshake.
4.  Remove duplicate/static host detection.
5.  Update every screen to use one service.
6.  Add unit/integration tests.
7.  Test browser build and packaged Android build separately.

**Exit gate:** no contradictory host labels; browser correctly blocks
actual execution; native capability comes from real handshake.

## 39. Phase 2: Static extraction and IR

1.  Harden APK intake.
2.  Decode manifest, binary XML, and resources independently.
3.  Trace activity to UI source.
4.  Implement resource resolution.
5.  Implement typed IR.
6.  Add partial rendering and unsupported-node records.
7.  Add no-layout/Compose/programmatic states.
8.  Improve Raw XML, Resources, Unsupported, Diagnostics.

**Exit gate:** test corpus produces a correct render, partial render, or
precise unsupported explanation. No unexplained zero-node state.

## 40. Phase 3: Reconstructed live editing

1.  Implement working copy.
2.  Add source-to-node mapping.
3.  Add edit validation and diagnostics.
4.  Add incremental recompilation.
5.  Add preview update events.
6.  Add undo/redo and revert.
7.  Preserve zoom, bounds, selection, scroll.

**Exit gate:** supported layout edit updates reconstructed preview
without APK rebuild or execution.

## 41. Phase 4: Native Actual App Preview

1.  Implement Capacitor plugin.
2.  Implement package/split validation.
3.  Implement PackageInstaller session workflow.
4.  Handle pending user action.
5.  Persist and verify install result.
6.  Implement safe package launch.
7.  Add optional consent-based capture only if required.
8.  Add cleanup with explicit confirmation.

**Exit gate:** real APK installs and launches on physical device through
supported Android workflow; browser remains unsupported.

## 42. Phase 5: Rebuild/reload editing

1.  Build resource/manifest patch pipeline.
2.  Build Smali/DEX patch pipeline.
3.  Repackage and align.
4.  Sign using explicit configuration.
5.  Verify signature and package metadata.
6.  Show change summary and compatibility.
7.  Ask before installation.
8.  Install/relaunch through native plugin.
9.  Preserve previous artifact and rollback state.

**Exit gate:** modified test APK rebuilds, verifies, installs, and
launches where signing/package compatibility permits. Original remains
untouched.

## 43. Phase 6: Workspace/UI polish

1.  Implement split/resizable workspace.
2.  Keep both preview modes.
3.  Synchronize editor and preview.
4.  Improve mobile pane behaviour.
5.  Add loading, empty, unsupported, blocked, and error states.
6.  Ensure each action has a real result.
7.  Remove misleading capability indicators.

**Exit gate:** workflows work on phones and larger screens without
overlap or edit loss.

## 44. Phase 7: Release readiness

-   Frontend type checks, lint, tests, production build.
-   Android unit tests and Gradle build.
-   Native plugin tests.
-   APK corpus tests.
-   Physical-device tests across supported API levels.
-   Dependency/security checks.
-   Release signing verification.
-   Update implementation status, architecture, audit, test report, and
    user docs.
-   Separate verified, emulator-only, and physical-device-only results.

**Exit gate:** no feature is labelled fully supported without the
required evidence.

# PART J --- UI AND ACCEPTANCE CRITERIA

## 45. Reconstructed Preview UI

Show: - Selected activity and source classification. - Resolved
layout/resource name where available. - Real node and unsupported
counts. - Preview canvas for supported nodes. - Diagnostics panel with
compiler/resolver failures. - Direct action to Raw XML or source code. -
Explicit no-XML/Compose/programmatic state.

Do not show zero nodes as though the activity has no UI when parsing
failed.

## 46. Actual App Preview UI

Show: - Current host: Browser or Native Android. - Native plugin
connection state. - Android API level when obtained from device. - APK
validation status. - Install and launch status. - Permission/user-action
requirements. - Browser limitation text. - Real install/launch actions
only when supported.

The host label must come from the live handshake.

## 47. Compatibility check UI

Each check includes status, evidence source, device/API/build,
limitation, and recommended action.

Examples: - PackageInstaller: available on this native device; user
confirmation required. - Actual execution: unavailable in browser
runtime. - SDK declaration: static manifest result, not proof of device
compatibility. - Native ABI directories: archive presence only, not
proof libraries load. - Runtime isolation: unavailable unless a
separately validated runtime exists.

Never convert static metadata into a runtime compatibility claim.

## 48. Final definition of done

### Reconstructed Preview

-   [ ] Root cause of current `0 nodes` state proven.
-   [ ] Activity UI source traced correctly.
-   [ ] XML/resource decoding independently diagnosable.
-   [ ] Typed IR produces supported nodes.
-   [ ] Unsupported nodes do not erase supported siblings.
-   [ ] No-layout, Compose, and programmatic UI distinguished.
-   [ ] Raw XML/source navigation works.
-   [ ] Resource/unsupported counts use real data.
-   [ ] Live edits update reconstructed preview.
-   [ ] Target APK code is never executed by renderer.

### Actual App Preview

-   [ ] Browser/native host detection is correct.
-   [ ] Conflicting host labels eliminated.
-   [ ] Native plugin packaged and registered.
-   [ ] PackageInstaller works on physical devices.
-   [ ] Consent and platform restrictions respected.
-   [ ] APK/split validation and install results are real.
-   [ ] Launch uses supported Android APIs.
-   [ ] Optional screen capture is consent-based.
-   [ ] No virtualization framework is falsely reported embedded.

### Editing/workspace

-   [ ] Both live reconstructed updates and rebuild/reload supported.
-   [ ] Edits use a working copy.
-   [ ] Original APK remains unchanged.
-   [ ] Signing/package conflicts explained.
-   [ ] Split/resizable workspace works.
-   [ ] State survives mode/pane changes.

### Engineering quality

-   [ ] Dependencies pinned and license-reviewed.
-   [ ] No unnecessary/unsafe runtime dependency bundled.
-   [ ] Parsing bounded and cancellable.
-   [ ] Tests cover success, partial, unsupported, and failure.
-   [ ] Physical-device evidence exists for native execution.
-   [ ] Documentation reports verified status honestly.

## 49. Final implementation instruction

Treat this as an implementation and root-cause repair task, not a
UI-only redesign.

First inspect the actual repository and reproduce all three screenshot
failure groups. Identify exact source files, functions, dependency
versions, native plugin registration, and capability paths. Then
implement the phases in order while preserving working features and
architecture.

Do not: - fake a successful preview; - report a dependency as embedded
merely because it appears in a status list; - claim a browser can
execute APKs; - enable unverified virtualization hooks; - execute
untrusted APK code in the Inspector process; - replace the original
APK; - bypass Android installation/signing restrictions; - claim
physical-device verification based only on browser preview or mocked
plugin.

Maintain the approved decisions: **both preview modes, both editing
modes, and a split/resizable workspace.**

The final engineering report must list every changed file, dependency
added/removed, root cause proven, test performed, test result, and
remaining limitation. Clearly separate source-verified fixes from
features requiring a physical Android device.

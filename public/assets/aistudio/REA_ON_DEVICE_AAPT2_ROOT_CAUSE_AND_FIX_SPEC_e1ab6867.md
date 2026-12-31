# REA --- On-Device AAPT2 Root-Cause Analysis and Fix Specification

**Scope:** Android-native AAPT2 resource compilation for REA\
**Audit baseline:** `Shubham312600/REA`, commit
`c0b91e4e75b87f041e6430eb72a72f2f1d5100f9`, app version `2.1.36`\
**Purpose:** Explain why on-device `compileResources()` is blocked,
identify the code and architecture changes required, and define how to
implement and verify a real fix.

> This document is specifically about the AAPT2 blocker. It
> intentionally excludes unrelated CI failures and unrelated repository
> issues.

## 1. Executive finding

The current on-device AAPT2 path is **not implemented**. The blocker is
not simply a missing library, a permission problem, or a runtime crash.

At the audited commit, `ReaApkBuilderPlugin.compileResources()` contains
two rejection paths:

1.  If `libaapt2.so` is not detected, it rejects with
    `TOOLCHAIN_DEPENDENCY_MISSING`.
2.  If `libaapt2.so` is detected, it still rejects with
    `NATIVE_AAPT2_EXECUTION_GATED`.

Therefore, adding a file named `libaapt2.so` alone cannot make resource
compilation work. The code has no completed native AAPT2 invocation, no
JNI execution path, and no demonstrated compile/link operation.

The repository also does not contain a packaged `libaapt2.so` payload at
the audited commit. The Android plugin injection script documents that
an ABI-matched native AAPT2 library must be supplied separately; it does
not build or package one.

**Root cause:** REA has a capability gate and a placeholder method, but
it does not yet have a functioning Android-compatible AAPT2 compiler
implementation connected to the build pipeline.

This is a genuine implementation gap, not merely a configuration switch.

## 2. Exact source-level cause

### 2.1 `compileResources()` always rejects

File: `native/android/plugins/ReaApkBuilderPlugin.kt`\
Audited section: approximately lines 493--509.

The current implementation follows this logic:

``` kotlin
@PluginMethod
fun compileResources(call: PluginCall) {
    if (!hasNativeLib("libaapt2.so")) {
        call.reject(
            "ABI-matched NDK libaapt2.so resource compiler is not bundled...",
            "TOOLCHAIN_DEPENDENCY_MISSING",
        )
        return
    }

    call.reject(
        "Bundled libaapt2.so detected, but direct native execution stays disabled...",
        "NATIVE_AAPT2_EXECUTION_GATED",
    )
}
```

The second rejection is unconditional after the presence check. There is
no branch that compiles resources.

**Required correction:** Replace the placeholder with a real call into a
native compiler interface. The method must validate inputs, invoke the
compiler, collect output and diagnostics, validate the output, and
return a structured result to the TypeScript build layer.

Source reference:

https://github.com/Shubham312600/REA/blob/c0b91e4e75b87f041e6430eb72a72f2f1d5100f9/native/android/plugins/ReaApkBuilderPlugin.kt#L493-L509

### 2.2 The native AAPT2 payload is absent

At the audited commit, the repository tree did not contain a packaged
`libaapt2.so` under the Android native library locations.

The plugin injection script also documents that an ABI-matched NDK
`libaapt2.so` is not supplied by the normal Google Maven dependency path
and must be provided separately.

File: `scripts/inject-android-plugins.mjs`\
Relevant section: approximately lines 296--350.

The current injection process does not produce a real AAPT2 native
library and does not establish that the Android application packages a
usable compiler for each supported ABI.

Source reference:

https://github.com/Shubham312600/REA/blob/c0b91e4e75b87f041e6430eb72a72f2f1d5100f9/scripts/inject-android-plugins.mjs#L296-L350

**Required correction:** Establish a reproducible, legally and
technically valid way to build or obtain the Android-compatible AAPT2
implementation, package it for supported ABIs, and verify the packaged
binary.

### 2.3 Capability detection checks presence, not operation

Two areas treat the presence of `libaapt2.so` as evidence that local
compilation is ready:

-   `native/android/plugins/ReaCapabilitiesPlugin.kt`, approximately
    lines 159--190.
-   `native/android/plugins/ReaApkBuilderPlugin.kt`, approximately lines
    130--160.

The capability logic checks whether a library file is present and uses
that value when calculating local compiler readiness or full local build
readiness.

That is insufficient. A file can exist but still be built for the wrong
ABI, missing required symbols, not loadable by Android's linker, missing
JNI bindings, incompatible with platform requirements, unable to execute
compile/link, or packaged with no working native integration.

The current capability check does not prove that the native library
loads, initializes, compiles a fixture resource, or links a resource
package.

**Required correction:** Replace file-presence readiness with a real
native self-test and report separate capability states for compiler
loading, resource compilation, and resource linking.

Source references:

https://github.com/Shubham312600/REA/blob/c0b91e4e75b87f041e6430eb72a72f2f1d5100f9/native/android/plugins/ReaCapabilitiesPlugin.kt#L159-L190

https://github.com/Shubham312600/REA/blob/c0b91e4e75b87f041e6430eb72a72f2f1d5100f9/native/android/plugins/ReaApkBuilderPlugin.kt#L130-L160

## 3. Important AAPT2 architecture distinction

The Android SDK's commonly used AAPT2 distribution is a **host-side
command-line executable**. It is normally run on a development/build
machine, such as Linux, Windows, or macOS.

An Android application cannot simply execute that host binary as if it
were an Android shared library.

A real on-device implementation needs an Android-compatible native build
and an integration layer. REA needs:

1.  AAPT2 source or a valid Android-compatible native build artifact.
2.  A reproducible NDK build configuration.
3.  ABI-specific shared-library outputs.
4.  Android packaging under the appropriate `jniLibs` ABI directories.
5.  A JNI/native interface exposing the required AAPT2 operations.
6.  Kotlin plugin methods that safely call the native interface.
7.  A TypeScript bridge that supplies inputs and consumes outputs.
8.  Build-pipeline integration that uses the produced resource
    artifacts.
9.  Runtime tests proving compilation and linking work.

Renaming a host executable to `libaapt2.so`, copying a host binary into
`jniLibs`, or adding an unrelated Maven dependency will not solve this
problem.

### 3.1 Two valid implementation strategies

#### Strategy A --- True on-device AAPT2

Build an Android-compatible AAPT2 native component and integrate it
through JNI.

Advantages: - Resource compilation can run locally on the Android
device. - It can support offline/local workflows after the required
toolchain is installed. - It avoids depending on a remote compiler for
the resource stage.

Costs and risks: - Native build and maintenance complexity. -
ABI-specific packaging and testing. - Android linker and platform
compatibility requirements. - Memory, storage, CPU and execution-time
constraints. - JNI lifecycle, cancellation and crash-isolation concerns.

This is the correct strategy if REA's product promise is genuine
on-device resource compilation.

#### Strategy B --- Host-side AAPT2 fallback

Run the official host-side AAPT2 executable in a controlled build worker
and return resource outputs to REA.

Advantages: - Uses the normal Android build-tool distribution model. -
Avoids pretending a host executable is an Android `.so`. - Usually
easier to align with the Android SDK build environment.

Costs and risks: - Requires a reachable build worker. - Does not qualify
as on-device compilation. - Requires secure upload/download, tenant
isolation, job tracking and artifact validation.

This can be a useful fallback, but the UI and capability reporting must
label it as **remote/host resource compilation**, not local native
compilation.

**Recommendation:** If true on-device execution is mandatory, implement
Strategy A as the local path. Strategy B may remain an explicitly
labelled fallback. Do not report the fallback as proof that local AAPT2
works.

## 4. Required implementation design

### 4.1 Native project structure

Use a clear native module layout. Exact paths can be adjusted to match
the existing Android project, but responsibilities must remain
separated.

``` text
native/android/
  plugins/
    ReaApkBuilderPlugin.kt
    ReaCapabilitiesPlugin.kt
  aapt2/
    CMakeLists.txt
    src/
      aapt2_jni.cpp
      aapt2_runner.cpp
      aapt2_diagnostics.cpp
    include/
      aapt2_bridge.h
  src/main/
    jniLibs/
      arm64-v8a/
        librea_aapt2.so
      armeabi-v7a/
        librea_aapt2.so
      x86_64/
        librea_aapt2.so
```

Only include ABIs that are actually built and tested. Do not create
empty ABI directories or copy one ABI's binary into another ABI
directory.

Prefer a wrapper library named `librea_aapt2.so` if that library embeds
or links the required AAPT2 implementation. If the implementation uses a
different valid native packaging design, document the actual library
names and dependency chain.

### 4.2 Build the native component reproducibly

Add a CMake/NDK build that:

-   Pins the NDK version used by CI and local builds.
-   Pins the AAPT2 source revision or other approved source artifact.
-   Records the source origin and license obligations.
-   Builds only explicitly supported Android ABIs.
-   Uses Android-compatible compiler and linker settings.
-   Produces deterministic, inspectable outputs where practical.
-   Fails the build if native compiler source or required symbols are
    missing.
-   Does not silently substitute a host executable.
-   Produces build metadata containing source revision, NDK version, ABI
    and artifact checksum.

Do not manually place opaque binaries in the repository without
provenance, reproducible build instructions, ABI verification and
licensing review.

### 4.3 Define a stable JNI contract

The JNI boundary should expose a small number of well-defined
operations. Avoid exposing raw internal C++ objects to Kotlin.

Minimum logical operations:

``` text
initialize()
getVersion()
compile(CompileRequest)
link(LinkRequest)
cancel(operationId)
selfTest()
```

A request should contain explicit fields rather than a single shell
command string.

Example compile request:

``` json
{
  "operationId": "resource-compile-001",
  "inputFiles": ["res/layout/main.xml", "res/drawable/icon.xml"],
  "resourceRoot": "workspace/res",
  "outputDirectory": "workspace/build/compiled-res",
  "includeDirectories": [],
  "pseudoLocalize": false
}
```

Example link request:

``` json
{
  "operationId": "resource-link-001",
  "compiledResourceFiles": ["workspace/build/compiled-res/main.xml.flat"],
  "manifest": "workspace/AndroidManifest.xml",
  "resourceDirectories": ["workspace/res"],
  "assetsDirectory": "workspace/assets",
  "androidJar": "workspace/toolchain/android.jar",
  "outputApk": "workspace/build/resources.ap_",
  "packageId": 127,
  "minSdk": 23,
  "targetSdk": 35
}
```

These are logical contract examples, not a claim that the current
implementation already supports these fields. The final schema must be
aligned with the selected AAPT2 build and actual resource workflow.

The JNI layer must:

-   Validate all required arguments.
-   Reject paths outside the operation's workspace.
-   Avoid shell interpretation and command-string concatenation.
-   Return structured diagnostics.
-   Propagate cancellation where the underlying operation permits it.
-   Convert native exceptions and failures into safe error results.
-   Never return success until the output has been written and
    validated.

### 4.4 Kotlin plugin implementation

Replace the unconditional rejection in
`ReaApkBuilderPlugin.compileResources()` with a real native call.

Responsibilities:

1.  Parse and validate the Capacitor call.
2.  Confirm the operation is permitted for the current workspace.
3.  Check that the requested ABI has a packaged native implementation.
4.  Load and initialize the native bridge.
5.  Validate input files and output directory.
6.  Invoke native `compile`.
7.  Collect compiler diagnostics and timing information.
8.  Verify expected output files exist and are non-empty.
9.  Return a structured success result only after validation.
10. Return a stable error code and safe diagnostic details on failure.

Add a separate resource-link method if the current plugin API does not
already provide one. AAPT2 compilation and linking are distinct
operations; a working compile method alone does not complete the
resource toolchain.

Do not hold the Android main/UI thread while compiling or linking. Use
controlled background execution and report progress safely.

### 4.5 TypeScript bridge

Update `src/features/apkBuild/nativeApkBuildBridge.ts` so it provides
typed request and response contracts for:

-   Native compiler initialization.
-   AAPT2 version and ABI information.
-   Resource compile.
-   Resource link.
-   Self-test/capability results.
-   Cancellation, if supported.

The bridge must not convert a rejected native call into a successful
empty result. It must preserve error codes and diagnostics so the build
UI can explain the real failure.

Validate paths and request sizes before sending data to the native
layer. Keep large resource files on disk and pass controlled workspace
paths or supported file references rather than unnecessarily copying
large binary payloads through JSON.

### 4.6 Build-pipeline integration

The native compiler must be connected to the actual APK rebuild
pipeline.

``` text
Imported APK / working project
          |
          v
Extract manifest, resources and assets
          |
          v
Prepare editable resource workspace
          |
          v
AAPT2 compile
          |
          v
Compiled .flat resource artifacts
          |
          v
AAPT2 link
          |
          v
Linked resource package / resources.arsc
          |
          v
Merge with rebuilt DEX, manifest and other APK entries
          |
          v
Align APK
          |
          v
Sign APK
          |
          v
Verify final APK
```

Important requirements:

-   Compiled `.flat` files must be passed to the link stage.
-   The link stage must produce the actual resource package consumed by
    final APK packaging.
-   The build system must not mark resources as compiled merely because
    an input directory exists.
-   The final APK packager must consume the real linked resource output.
-   Resource IDs and package ID handling must be explicit and consistent
    with the rebuild strategy.
-   Preserve untouched resources where the chosen rebuild mode requires
    it.
-   Report unsupported resource transformations rather than silently
    dropping them.
-   Store intermediate outputs in an operation-scoped workspace.
-   Record input/output hashes and stage provenance.

A successful AAPT2 invocation is not sufficient if its output is ignored
by final APK packaging.

## 5. Capability detection must be redesigned

### 5.1 Do not equate file presence with readiness

Replace the current `aapt2Present`-based readiness decision with a
layered status model.

Suggested capability response:

``` json
{
  "aapt2": {
    "packagedForDeviceAbi": true,
    "libraryLoadable": true,
    "jniInitialized": true,
    "compileSelfTestPassed": true,
    "linkSelfTestPassed": true,
    "localResourceCompileReady": true,
    "localResourceLinkReady": true,
    "version": "reported-native-version",
    "abi": "arm64-v8a",
    "failureCode": null,
    "message": "On-device AAPT2 compile and link self-tests passed."
  }
}
```

The values illustrate the desired schema. They must be populated from
real runtime checks, not hardcoded.

### 5.2 Required readiness states

Use distinct states such as:

-   `NOT_PACKAGED`
-   `UNSUPPORTED_ABI`
-   `LIBRARY_LOAD_FAILED`
-   `JNI_INITIALIZATION_FAILED`
-   `COMPILE_SELF_TEST_FAILED`
-   `LINK_SELF_TEST_FAILED`
-   `LOCAL_COMPILE_READY`
-   `LOCAL_LINK_READY`
-   `LOCAL_RESOURCE_TOOLCHAIN_READY`

If remote AAPT2 exists, report it independently:

-   `REMOTE_RESOURCE_TOOLCHAIN_READY`
-   `REMOTE_RESOURCE_TOOLCHAIN_UNAVAILABLE`

The UI should distinguish: - Local native AAPT2 ready. - Remote/host
AAPT2 available. - Resource compilation unavailable.

Do not show "full local build ready" unless all required local build
stages have been verified. AAPT2 readiness is only one part of a
complete local APK rebuild.

### 5.3 Runtime self-test

At app startup or when the user opens the build toolchain screen:

1.  Detect the actual device ABI.
2.  Resolve the packaged native library for that ABI.
3.  Load the library.
4.  Initialize the JNI bridge.
5.  Read the compiler version.
6.  Compile a tiny known-good XML resource fixture.
7.  Link a minimal fixture package using the required test inputs.
8.  Verify output files and expected structure.
9.  Cache the result for the current app process or toolchain version.
10. Re-run the test after a native toolchain update or explicit user
    request.

The self-test must use a dedicated temporary directory and clean it
safely. It must not modify the user's APK workspace.

## 6. Android ABI and compatibility requirements

### 6.1 ABI packaging

At minimum, decide whether REA supports:

-   `arm64-v8a`
-   `armeabi-v7a`
-   `x86_64`

Most modern physical Android devices use `arm64-v8a`, but the app must
detect the actual device ABI and never load a mismatched library.

For each supported ABI:

-   Build a separate native artifact.
-   Verify ELF architecture.
-   Verify required symbols.
-   Verify dynamic dependencies.
-   Verify Android linker compatibility.
-   Verify that the APK/AAB contains the library under the correct ABI
    directory.
-   Run a real device or emulator test for that ABI.

If only `arm64-v8a` is implemented initially, report other ABIs as
unsupported. Do not claim universal device support.

### 6.2 Android API compatibility

Define and test the minimum supported Android API level for the native
component. Check native API usage, C/C++ runtime dependency, dynamic
linker behavior, filesystem access and scoped-storage constraints,
memory limits, large-resource behavior, process termination and
cancellation.

### 6.3 16 KB page-size compatibility

Validate native libraries for modern Android devices that use 16 KB
memory pages.

Check:

-   ELF load-segment alignment.
-   Shared-library packaging alignment.
-   NDK/linker settings required by the supported toolchain.
-   Runtime loading on a 16 KB page-size environment.

Do not claim 16 KB compatibility solely because Gradle produced an APK.
Include explicit binary inspection and runtime testing.

## 7. Security, stability and resource handling

AAPT2 processes files originating from imported APKs and user-edited
projects. Treat all inputs as untrusted.

### 7.1 Workspace isolation

-   Give every build operation a unique workspace.
-   Resolve and canonicalize all paths before access.
-   Reject path traversal and symlink escapes.
-   Do not allow inputs to read arbitrary application-private or system
    files.
-   Keep temporary outputs separate from the original imported APK.
-   Clean temporary files only after the operation is complete and
    artifacts have been registered.

### 7.2 Resource limits

Enforce configurable limits for maximum input file count, total
uncompressed resource size, individual file size, XML size/depth,
compiler execution time, memory use where enforceable, and diagnostic
output size.

Return a clear resource-limit error instead of allowing an operation to
exhaust the app process.

### 7.3 Native failure handling

-   Catch JNI/native errors at the boundary.
-   Avoid allowing native exceptions to cross JNI.
-   Prevent concurrent operations from sharing mutable compiler state
    unless the implementation is proven thread-safe.
-   Support operation cancellation where possible.
-   Ensure a failed operation cannot leave a partial output marked as
    successful.
-   Record diagnostics without leaking private filesystem paths or
    sensitive content into remote telemetry.

### 7.4 W\^X and executable-memory policy

The existing source comments describe direct native execution as gated.
However, the audited implementation does not demonstrate a completed JNI
execution attempt or a measured W\^X runtime failure.

Therefore, W\^X should be treated as a **compatibility and security
requirement to validate**, not as the proven root cause of the current
blocker.

The implementation should use a normally packaged, signed native shared
library; avoid downloading and dynamically executing untrusted native
code; avoid generating executable memory at runtime unless absolutely
necessary and explicitly reviewed; and test library loading and compiler
execution on supported Android versions.

Do not remove the gate merely to make the UI report success. Remove it
only after the native implementation and its security checks are
complete.

## 8. Error model and diagnostics

Use stable machine-readable error codes.

  -----------------------------------------------------------------------
  Code                                Meaning
  ----------------------------------- -----------------------------------
  `AAPT2_NOT_PACKAGED`                No native AAPT2 payload for the
                                      device ABI

  `AAPT2_UNSUPPORTED_ABI`             Device ABI is not supported

  `AAPT2_LIBRARY_LOAD_FAILED`         Android linker could not load the
                                      native library

  `AAPT2_JNI_INIT_FAILED`             JNI/native initialization failed

  `AAPT2_COMPILE_FAILED`              Resource compilation failed

  `AAPT2_LINK_FAILED`                 Resource linking failed

  `AAPT2_INPUT_INVALID`               Input paths or resource files are
                                      invalid

  `AAPT2_OUTPUT_INVALID`              Expected output is missing, empty
                                      or malformed

  `AAPT2_CANCELLED`                   Operation was cancelled

  `AAPT2_TIMEOUT`                     Operation exceeded the configured
                                      time limit

  `AAPT2_RESOURCE_LIMIT`              An input or resource limit was
                                      exceeded

  `AAPT2_INTERNAL_ERROR`              Unexpected native or bridge failure
  -----------------------------------------------------------------------

Every operation result should include `success`, `operationId`, `stage`,
`errorCode` when failed, human-readable message, structured compiler
diagnostics, duration, output paths or artifact identifiers on success,
output hashes where practical, and native compiler version and ABI.

Never return `success: true` if output validation fails.

## 9. Implementation phases

### Phase 0 --- Architecture decision and dependency provenance

**Tasks**

1.  Decide whether true on-device AAPT2 is a release requirement.
2.  Select the AAPT2 source/build approach.
3.  Confirm source provenance and license obligations.
4.  Pin the AAPT2 revision and NDK version.
5.  Define supported ABIs and minimum Android API level.
6.  Define the JNI and TypeScript contracts.
7.  Document whether remote host AAPT2 is an optional fallback.

**Exit criteria:** Architecture decision documented; native
source/artifact provenance known; supported ABI matrix explicit; build
reproducible from documented inputs.

### Phase 1 --- Build and package the native AAPT2 implementation

**Tasks**

1.  Add the native build module and CMake configuration.
2.  Build the native AAPT2 implementation for the selected ABI.
3.  Add the JNI wrapper.
4.  Package the resulting shared library in the correct Android source
    set.
5.  Add ELF and dependency validation to the build.
6.  Confirm the final APK contains the expected ABI-specific library.
7.  Record compiler version and binary checksum.

**Exit criteria:** The Android package contains the correct native
library for every claimed ABI; the library loads on a supported Android
device/emulator; JNI initialization succeeds; compiler version can be
queried.

### Phase 2 --- Implement compile and link operations

**Tasks**

1.  Implement native resource compilation.
2.  Implement native resource linking.
3.  Add Kotlin plugin methods and structured result handling.
4.  Add typed TypeScript bridge methods.
5.  Add cancellation and progress support where practical.
6.  Add workspace and input validation.
7.  Add output verification.
8.  Remove the unconditional `NATIVE_AAPT2_EXECUTION_GATED` rejection
    only after the real invocation is connected.

**Exit criteria:** A known-good XML fixture compiles on-device; a
known-good fixture resource package links on-device; invalid input
returns a stable error; failed operations never report success; no
UI-thread blocking occurs.

### Phase 3 --- Connect AAPT2 to the APK rebuild pipeline

**Tasks**

1.  Connect extracted and edited resources to the compile stage.
2.  Pass actual compiled `.flat` outputs to the link stage.
3.  Pass the correct manifest, assets, framework inputs and package
    configuration.
4.  Register the linked resource package as a real build artifact.
5.  Feed that artifact into final APK assembly.
6.  Verify resource table and APK contents after assembly.
7.  Preserve operation provenance and artifact hashes.

**Exit criteria:** A resource edit is reflected in linked output; linked
output is consumed by final APK packaging; final APK contains expected
updated resources; build report identifies actual AAPT2 outputs and
stages.

### Phase 4 --- Capability detection and UI correction

**Tasks**

1.  Replace file-presence detection with native load and self-test
    results.
2.  Report compile and link readiness separately.
3.  Separate local and remote compiler status.
4.  Update toolchain UI to show the actual failure reason.
5.  Prevent "full local build ready" from appearing when resource
    compilation or linking is unavailable.
6.  Re-run capability checks after toolchain changes.

**Exit criteria:** Capability UI matches runtime behavior; a library
that merely exists cannot make the compiler appear ready; unsupported
ABI and failed self-test states are visible and actionable.

### Phase 5 --- Compatibility, security and regression testing

**Tasks**

1.  Test each supported ABI.
2.  Test minimum and current supported Android versions.
3.  Test 16 KB page-size compatibility.
4.  Test large resource projects and resource-limit handling.
5.  Test malformed XML and invalid resource inputs.
6.  Test cancellation, timeout and cleanup.
7.  Test concurrent build requests.
8.  Test that imported APK contents cannot escape the operation
    workspace.
9.  Test the complete rebuild path through final APK verification.

**Exit criteria:** All claimed ABIs pass runtime tests; native loading
and AAPT2 compile/link are demonstrated on device/emulator; resource
outputs are verified and consumed by APK assembly; failure paths do not
corrupt the original project or leave false-success artifacts.

## 10. Required test matrix

  ------------------------------------------------------------------------
  Test                    Expected result          Evidence required
  ----------------------- ------------------------ -----------------------
  Native library packaged Correct library is       APK contents and ABI
  for supported ABI       present                  inspection

  Native library load     Loads successfully       Device runtime
                                                   log/result

  JNI initialization      Returns initialized      Native self-test result
                          state                    

  Version query           Returns real AAPT2       Runtime response
                          version/build identity   

  Compile valid XML       Produces valid `.flat`   Output file and
                          output                   compiler result

  Compile invalid XML     Returns                  Diagnostic and test
                          `AAPT2_COMPILE_FAILED`   assertion

  Link valid compiled     Produces valid linked    Output inspection
  resources               resource package         

  Link with invalid       Returns link/input error Diagnostic and test
  manifest/input                                   assertion

  Missing ABI library     Reports                  Capability result
                          unsupported/missing      
                          payload                  

  Corrupt native library  Does not report ready    Load failure result

  Output missing or empty Operation fails          Error result
                          validation               

  Cancel operation        Stops or safely          Cancellation test
                          terminates supported     
                          work                     

  Resource limit exceeded Fails safely with limit  Test result
                          code                     

  Resource edit through   Final APK reflects the   APK inspection and
  full rebuild            edit                     install test

  16 KB page-size         Native library loads and Device/emulator
  environment             runs                     evidence
  ------------------------------------------------------------------------

A successful Android Gradle build is not evidence that AAPT2 works at
runtime. A passing unit test that mocks the JNI call is also not
evidence of real native execution.

## 11. Definition of done

The AAPT2 blocker is resolved only when all of the following are true:

-   [ ] A real Android-compatible AAPT2 implementation is built or
    obtained through a documented, valid process.
-   [ ] The implementation is packaged for every ABI REA claims to
    support.
-   [ ] The native library loads on a real supported Android runtime.
-   [ ] JNI initialization succeeds.
-   [ ] The actual AAPT2 version is reported.
-   [ ] A real XML resource fixture compiles on-device.
-   [ ] A real resource fixture links on-device.
-   [ ] Compile output is passed to the link stage.
-   [ ] Link output is consumed by final APK packaging.
-   [ ] The final APK's resource contents are inspected and validated.
-   [ ] Capability detection uses runtime proof rather than file
    presence.
-   [ ] The UI distinguishes local AAPT2 from remote/host fallback.
-   [ ] Error handling, cancellation, resource limits and workspace
    isolation are tested.
-   [ ] Supported ABI and Android-version tests pass.
-   [ ] 16 KB page-size compatibility is verified where claimed.
-   [ ] No placeholder rejection remains in the production compile/link
    path.

Until these conditions are met, REA must label on-device AAPT2 as
unavailable or incomplete. It must not claim the native resource
compiler is ready merely because other native tools are integrated.

## 12. Priority fix checklist

### P0 --- Must fix

1.  Replace the unconditional `compileResources()` rejection with a real
    native execution path.
2.  Build/package a genuine Android-compatible AAPT2 implementation.
3.  Implement the JNI bridge and native initialization.
4.  Implement both AAPT2 compile and link.
5.  Connect real outputs to final APK packaging.
6.  Stop using file presence as proof of local compiler readiness.

### P1 --- Required for reliable release

1.  Add ABI-specific packaging and validation.
2.  Add runtime self-tests.
3.  Add structured errors and compiler diagnostics.
4.  Add workspace isolation, input validation and resource limits.
5.  Add cancellation and safe cleanup.
6.  Test on supported Android versions and 16 KB page-size environments.

### P2 --- Quality and maintainability

1.  Make native builds reproducible and version-pinned.
2.  Record native artifact provenance and checksums.
3.  Add regression fixtures for common Android resource types.
4.  Add performance and memory benchmarks for larger projects.
5.  Document local-versus-remote resource compilation mode in the UI and
    build report.

## 13. Final conclusion

The current blocker is caused by an unfinished implementation, not by
one missing configuration value.

At the audited revision:

-   `compileResources()` always rejects.
-   The expected native AAPT2 payload is not packaged in the repository.
-   No real JNI-backed compile/link operation is connected.
-   Capability detection can mistake library presence for compiler
    readiness.
-   The final APK rebuild path therefore cannot rely on a proven
    on-device AAPT2 resource output.

The correct fix is to build and package a genuine Android-compatible
AAPT2 implementation, expose it through JNI, implement both compile and
link, connect their real outputs to APK assembly, and make capability
reporting depend on successful runtime self-tests.

**Do not close this issue when the library file is added. Close it only
when a real resource fixture is compiled and linked on a supported
Android runtime and the resulting resource output is verified inside a
rebuilt APK.**

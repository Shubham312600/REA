# REA --- Complete AOSP AAPT2 Native Backend, Android Packaging, and Rebuild Integration Plan

**Repository:** `Shubham312600/REA`\
**Branch:** `main`\
**Audited tree commit:** `80cd5d4713c7aaacfacae670c5a9e3940e34dfc2`\
**Package version observed:** `2.1.37`\
**Scope:** AAPT2 native backend only --- pinned AOSP source, dependency
builds, JNI, Android packaging, self-test, local build-executor
integration, CI, and runtime verification.\
**Audit type:** Repository source inspection. No native build or
physical-device test was executed during this audit.

------------------------------------------------------------------------

## 1. Executive conclusion

REA has a substantial AAPT2 integration foundation, but the complete
on-device AOSP AAPT2 toolchain is **not yet demonstrated as
production-complete**.

The repository contains:

-   A C++ JNI boundary and Kotlin bridge.
-   Compile/link request contracts and a native runner.
-   CMake configuration for `librea_aapt2.so`.
-   A canonical APK rebuild stage graph.
-   A Capacitor Android plugin injector.
-   Native and host-worker build orchestration and capability probing.

The critical gaps are:

1.  **Real AOSP implementation and dependencies are not reproducibly
    built by the repository.** CMake expects an externally prepared
    `REA_AAPT2_SOURCE_DIR` containing a custom `aapt2_embed`
    header/library and other static archives.
2.  **The custom `aapt2_embed_*` API is not automatically supplied by
    stock AOSP AAPT2.** REA needs an explicit embedding adapter for the
    pinned AOSP revision. Do not assume that checking out AOSP source
    produces the expected library.
3.  **Native `.so` generation and packaging are not automated.** The
    injector copies Kotlin bridge source and documents that ABI-specific
    `librea_aapt2.so` files must already exist under `jniLibs`.
4.  **The link self-test fixture is incomplete.** Kotlin creates a
    temporary directory but does not stage `android.jar`; C++ requires
    it for link self-test.
5.  **The canonical graph is not proof of executor integration.** The
    graph declares resource compilation, but the inspected
    `buildExecutionBridge.ts` does not directly dispatch local
    compile/link through the Kotlin AAPT2 bridge.
6.  **Timeout and cancellation are not proven to interrupt an active
    AOSP operation.** Current checks occur around validation and before
    the embedded call; request timeout fields alone do not establish
    hard timeout behavior.
7.  **Runtime proof is missing from this source audit.** No claim can be
    made that the native library has loaded and compiled/linked
    resources on a physical device.

**Priority:** Build and prove the real pinned AOSP backend first. Then
automate ABI packaging, fix the self-test fixture, connect the native
calls to the real executor, and perform device verification.

Do not report AAPT2 as "ready" merely because Kotlin source exists, JNI
compiles, a `.so` is present, Gradle succeeds, or the GitHub runner's
Android SDK `aapt2` works.

------------------------------------------------------------------------

## 2. Repository audit

### 2.1 Audited files and findings

  ----------------------------------------------------------------------------------------------------------------
  File                                               Responsibility          Finding
  -------------------------------------------------- ----------------------- -------------------------------------
  `native/android/aapt2/CMakeLists.txt`              Native build definition Requires external
                                                                             `REA_AAPT2_SOURCE_DIR` unless stub
                                                                             mode is enabled; links prebuilt
                                                                             archives but does not build the full
                                                                             AOSP dependency graph.

  `native/android/aapt2/include/aapt2_bridge.h`      C++ contract            Defines compile/link requests,
                                                                             resource limits, diagnostics,
                                                                             cancellation, and self-test
                                                                             structures.

  `native/android/aapt2/src/aapt2_jni.cpp`           JNI entry points        Exposes initialize, version, cancel,
                                                                             compile, link and self-test methods.
                                                                             JNI symbols are coupled to the
                                                                             current Kotlin package/object.

  `native/android/aapt2/src/aapt2_runner.cpp`        Native implementation   Calls `aapt2_embed_compile` and
                                                                             `aapt2_embed_link` only when
                                                                             `REA_HAVE_AOSP_AAPT2` is defined;
                                                                             otherwise fails explicitly with
                                                                             not-packaged/backend-not-linked
                                                                             errors.

  `native/android/aapt2/src/aapt2_diagnostics.cpp`   Diagnostics             Provides bounded diagnostic
                                                                             collection; retain redaction and size
                                                                             limits.

  `native/android/aapt2/kotlin/ReaAapt2Bridge.kt`    Kotlin bridge           Checks ABI, library presence/load,
                                                                             JNI, and self-test. Its self-test
                                                                             currently creates a temporary
                                                                             directory without staging the
                                                                             required framework jar.

  `native/android/plugins/ReaApkBuilderPlugin.kt`    Capacitor plugin        Must remain aligned with the Kotlin
                                                                             bridge and TypeScript payload
                                                                             contract.

  `scripts/inject-android-plugins.mjs`               Android project         Copies Kotlin bridge source. It
                                                     injection               explicitly says the native `.so` must
                                                                             be built and placed separately under
                                                                             `jniLibs/<abi>/`.

  `src/features/apkBuild/canonicalStageGraph.ts`     Build DAG               Declares resource rebuild and a
                                                                             distinct APK package stage. This is a
                                                                             plan/contract, not proof that local
                                                                             native calls execute.

  `src/features/apkBuild/buildExecutionBridge.ts`    Build orchestration     Contains capability probing and
                                                                             host-worker orchestration. The
                                                                             inspected source did not show direct
                                                                             local dispatch to
                                                                             `ReaAapt2Bridge.compileResources()`
                                                                             and `linkResources()`.

  `.github/workflows/android-apk.yml`                Android build/release   Generates/injects the Android project
                                                     CI                      and uses Android SDK build-tools
                                                                             AAPT2 to inspect APKs. That is not
                                                                             proof of REA's packaged native AAPT2.

  `.github/workflows/android-candidate.yml`          Candidate workflow      Builds and validates APKs; no
                                                                             dedicated pinned AOSP AAPT2
                                                                             build/package stage was established
                                                                             in the inspected workflow.

  `native/android/README.md`                         Native documentation    Describes source/injection status and
                                                                             leaves native runtime/device
                                                                             acceptance pending.
  ----------------------------------------------------------------------------------------------------------------

### 2.2 Existing code that should be retained

The native runner already has useful foundations:

-   Operation ID validation.
-   Workspace path containment checks.
-   Rejection of absolute/traversal paths.
-   Input file count and byte-size limits.
-   Regular-file checks.
-   Bounded diagnostics.
-   Explicit compile/link failure results.
-   Non-empty `.flat` output validation.
-   Non-empty link output validation.
-   Separate error codes and operation metadata.

These are good foundations, but they do not replace a real
compiler/linker backend or end-to-end tests.

### 2.3 Critical AOSP embedding issue

The runner expects these custom functions:

-   `aapt2_embed_init()`
-   `aapt2_embed_version()`
-   `aapt2_embed_compile(...)`
-   `aapt2_embed_link(...)`

These are an REA embedding contract. The implementation must create and
maintain an **REA AAPT2 embedding adapter** for the pinned AOSP
revision. The adapter must call the real AOSP implementation and be
linked into `librea_aapt2.so`.

Do not: - assume stock AOSP produces `aapt2_embed.h` and
`libaapt2_embed`; - create a dummy archive that returns success; -
rename a host executable to `.so`; - package a Linux host binary as an
Android library; - report the JNI shell as a working compiler.

If embedding AOSP internals is not technically maintainable for the
chosen revision, stop and document a proven alternative architecture
before implementing the adapter.

### 2.4 CMake findings

Current CMake:

-   Requires `REA_AAPT2_SOURCE_DIR`, unless `REA_ALLOW_STUB_BUILD=ON`.
-   Checks for expected AAPT2 headers.
-   Adds the external include and library directories.
-   Links `aapt2_embed`, `androidfw`, `base`, `ziparchive`,
    `protobuf-lite`, `expat`, and `z`.
-   Applies native hardening flags and 16 KB page-size linker flags.
-   Declares `arm64-v8a`, `armeabi-v7a`, and `x86_64`.

This is a final-link boundary, not a complete dependency build. The
build system must produce all required Android-target archives and the
custom adapter for each ABI. The dependency list must be verified
against the exact pinned AOSP revision; do not assume it is complete or
stable across revisions.

Stub mode may remain for explicit JNI boundary tests, but it must be
impossible to use in candidate/public release builds.

### 2.5 Self-test fixture defect

Kotlin creates a unique cache directory and calls
`nativeSelfTest(tempDir.canonicalPath)`.

C++ `RunSelfTest()`: 1. Creates a minimal `res/values/strings.xml`. 2.
Runs compile. 3. Creates a minimal manifest. 4. Requires
`<workspace>/android.jar`. 5. Runs link using that framework jar.

The Kotlin caller does not currently create or copy `android.jar`.
Therefore, the link self-test can fail even if the real compiler is
correctly linked and compile works.

Fix this with a deterministic, verified test fixture. Prefer a small,
documented framework stub jar containing only what the fixture needs, or
supply a platform jar through a controlled test harness. Do not bundle
an entire Android SDK platform into the user APK. Record fixture origin,
API level, licence, version and SHA-256.

### 2.6 Executor integration gap

The canonical graph declares `COMPILE_RESOURCES` / `REBUILD_RESOURCES`
and a separate `PACKAGE_APK` stage. This separation is correct.

However, the inspected `buildExecutionBridge.ts` does not directly show
local native AAPT2 compile/link dispatch. A graph node is not an
executor. The implementation must find the authoritative local stage
dispatcher and connect it to the Capacitor bridge. Do not introduce a
second competing pipeline.

------------------------------------------------------------------------

## 3. Target architecture

``` text
Pinned AOSP AAPT2 source + pinned dependencies
                    |
                    v
       Android-target dependency build
                    |
                    v
       REA AAPT2 embedding adapter
        (aapt2_embed contract)
                    |
                    v
       REA C++ runner + JNI boundary
                    |
                    v
   librea_aapt2.so for each supported ABI
                    |
                    v
       Android jniLibs packaging
                    |
                    v
       Kotlin ReaAapt2Bridge
                    |
                    v
       Capacitor ReaApkBuilderPlugin
                    |
                    v
        TypeScript native adapter
                    |
                    v
       Canonical local build executor
                    |
          +---------+---------+
          |                   |
          v                   v
     AAPT2 compile        AAPT2 link
       .flat files       resource archive
          |                   |
          +---------+---------+
                    v
            APK package stage
                    |
                    v
             zipalign/sign
                    |
                    v
       independent APK verification
```

Responsibilities must remain separated:

  -----------------------------------------------------------------------
  Layer                               Responsibility
  ----------------------------------- -----------------------------------
  AOSP source/dependency build        Produces real Android-target AAPT2
                                      code and dependencies.

  REA embedding adapter               Adapts the pinned AOSP
                                      implementation to REA's
                                      compile/link API.

  C++ runner                          Validates paths, limits, inputs,
                                      outputs and diagnostics.

  JNI                                 Safely converts arguments/results
                                      and contains native exceptions.

  Kotlin bridge                       Loads library, checks ABI, runs
                                      self-test and exposes native
                                      methods.

  Capacitor plugin                    Exposes operations and readiness to
                                      the app.

  TypeScript adapter                  Converts plugin calls into typed
                                      build results.

  Canonical executor                  Runs stages and passes real
                                      verified artifacts downstream.

  CI                                  Builds, verifies, packages and
                                      tests every ABI.

  Device harness                      Proves real runtime compile/link on
                                      Android.
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 4. Pin AOSP source and dependencies

### 4.1 Add a single toolchain lock manifest

Create:

`native/android/aapt2/toolchain.lock.json`

Record:

-   AOSP repository URL and exact immutable commit SHA.
-   AOSP project path and platform/build-tools release association.
-   Every additional repository required by the AOSP build.
-   Exact dependency revisions and build options.
-   Android NDK exact version.
-   CMake exact version.
-   Ninja version, if used.
-   Android API level for native compilation.
-   Minimum supported Android API level.
-   Supported ABIs.
-   Adapter version and expected adapter API.
-   Hashes of downloaded source archives and prebuilt inputs.
-   Expected native library name and output locations.

Do not use moving branch names or unpinned tags as provenance.

### 4.2 Source fetch script

Add `scripts/aapt2/fetch-aosp-source.mjs`.

It must:

1.  Read the lock manifest.
2.  Fetch the exact source revision.
3.  Verify the resolved commit SHA.
4.  Verify archive hashes where archives are used.
5.  Place sources in a deterministic generated build directory.
6.  Never mutate checked-in source during a build.
7.  Fail on missing or mismatched dependencies.
8.  Avoid executing fetched scripts before validating source identity.

If the AOSP build requires multiple repositories, pin each repository
independently.

### 4.3 Dependency build

Use the build system supported by the pinned AOSP revision where
practical. Build Android-target dependencies for each ABI using the
matching NDK toolchain.

For each ABI:

-   Use a separate build directory.
-   Verify compiler target triple and API level.
-   Verify every archive/object architecture.
-   Keep generated headers and libraries tied to the same source
    revision.
-   Avoid mixing host and Android objects.
-   Record toolchain versions and flags.
-   Make outputs deterministic where feasible.

The current CMake list is only a starting point. Derive the actual
transitive dependency graph from the pinned AOSP revision.

### 4.4 Embedding adapter

Add a dedicated adapter directory, for example:

`native/android/aapt2/adapter/`

It must implement the REA contract with real AOSP operations:

``` cpp
int aapt2_embed_init();
const char* aapt2_embed_version();

int aapt2_embed_compile(
    const char* const* input_files,
    std::size_t input_count,
    const char* output_directory,
    int pseudo_localize,
    char* error_buffer,
    std::size_t error_buffer_size
);

int aapt2_embed_link(
    const char* const* compiled_files,
    std::size_t compiled_count,
    const char* manifest,
    const char* android_jar,
    const char* output_archive,
    int package_id,
    int min_sdk,
    int target_sdk,
    char* error_buffer,
    std::size_t error_buffer_size
);
```

This illustrates the contract; exact signatures must match the final
header and implementation.

The adapter must: - call the pinned AOSP implementation directly; -
preserve AAPT2 diagnostics and failure codes; - avoid process-wide
mutable state that breaks concurrent operations; - never call `exit()`
or `abort()` for user input errors; - avoid writing outside the supplied
workspace; - return a version string containing AOSP revision and
adapter version; - reject unsupported options explicitly; - have real
compile/link tests.

------------------------------------------------------------------------

## 5. Native build and ABI packaging

### 5.1 Build entry point

Add `scripts/aapt2/build-native.mjs` with responsibilities:

1.  Validate prerequisites.
2.  Read and validate the lock manifest.
3.  Fetch and verify AOSP source.
4.  Build dependencies per ABI.
5.  Build the REA adapter.
6.  Configure and build `librea_aapt2.so`.
7.  Inspect ELF architecture and symbols.
8.  Verify dependencies and page-size alignment.
9.  Copy only validated libraries into `jniLibs`.
10. Generate a machine-readable provenance manifest.
11. Fail on stub mode, missing dependencies, wrong ABI or unresolved
    symbols.

Suggested commands:

``` bash
node scripts/aapt2/build-native.mjs --abi arm64-v8a
node scripts/aapt2/build-native.mjs --all
node scripts/aapt2/verify-native.mjs --all
```

### 5.2 CMake requirements

Strengthen `native/android/aapt2/CMakeLists.txt`:

-   Require a valid pinned revision.
-   Require adapter header and implementation.
-   Require every expected archive for the selected ABI.
-   Validate library paths before linking.
-   Reject `REA_AAPT2_REVISION=unset`.
-   Reject `REA_ALLOW_STUB_BUILD` in release mode.
-   Add adapter/API version definitions.
-   Keep hidden visibility and explicit JNI exports.
-   Keep `--no-undefined`.
-   Keep 16 KB linker flags where supported.
-   Generate link maps for diagnosis.
-   Verify `DT_NEEDED` dependencies and JNI exports after linking.

CMake should consume deterministic outputs generated by the pinned
dependency build, not an arbitrary developer path.

### 5.3 ABI matrix

The current declared matrix is:

-   `arm64-v8a`
-   `armeabi-v7a`
-   `x86_64`

Build a separate correct binary for every advertised ABI. Never copy one
ABI binary into another ABI directory.

If an ABI cannot be built and tested, remove it from the advertised
capability matrix until support is real.

### 5.4 Expected output layout

``` text
native/android/aapt2/out/
  arm64-v8a/librea_aapt2.so
  arm64-v8a/build-manifest.json
  armeabi-v7a/librea_aapt2.so
  armeabi-v7a/build-manifest.json
  x86_64/librea_aapt2.so
  x86_64/build-manifest.json

android/app/src/main/jniLibs/
  arm64-v8a/librea_aapt2.so
  armeabi-v7a/librea_aapt2.so
  x86_64/librea_aapt2.so
```

Generated native binaries should normally be CI artifacts rather than
checked-in files unless the repository has an explicit binary
distribution policy.

------------------------------------------------------------------------

## 6. ELF, JNI and security verification

### 6.1 ELF verifier

Extend `verifyAapt2ElfAbi()` and add a CLI verifier. Check:

-   ELF magic, class and endianness.
-   Machine architecture matches ABI.
-   ELF type is shared object (`ET_DYN`).
-   Expected SONAME where configured.
-   Required JNI exports exist.
-   No unresolved symbols.
-   No unexpected host dependencies.
-   16 KB `PT_LOAD` alignment where claimed.
-   Non-zero file size and valid version metadata.

A valid ELF header is not proof that AAPT2 works.

### 6.2 JNI contract parity

Keep these aligned:

-   Kotlin `external` declarations.
-   JNI exported names in `aapt2_jni.cpp`.
-   C++ declarations in `aapt2_bridge.h`.
-   Capacitor plugin method names and JSON fields.
-   TypeScript adapter types.

Add automated contract tests. If the Kotlin package/object changes,
update JNI symbol mapping and tests.

### 6.3 JNI hardening

-   Check for pending JNI exceptions after string/array operations.
-   Bound array sizes before allocating.
-   Release acquired strings and local references.
-   Avoid invalid UTF-8 passed to `NewStringUTF`.
-   Bound JSON response size.
-   Contain exceptions at JNI boundary.
-   Use structured error JSON.
-   Redact absolute workspace paths from diagnostics.

### 6.4 Workspace security

Retain and test:

-   Canonical workspace root.
-   Relative path-only inputs.
-   Traversal and absolute path rejection.
-   Symlink escape rejection.
-   Regular-file checks.
-   Per-file, total-byte and file-count limits.
-   Output containment.
-   Per-operation output directories.
-   Unique operation IDs.
-   Bounded diagnostic count and length.
-   Cleanup restricted to operation-owned files.

Add adversarial tests for `../`, symlink escapes, oversized inputs,
malformed paths and concurrent operation collisions.

------------------------------------------------------------------------

## 7. Compile operation

### 7.1 Inputs

The native adapter should receive:

-   Build/job ID and operation ID.
-   Canonical workspace root.
-   Resource root.
-   Explicit resource input file list.
-   Output directory.
-   Include directories if supported.
-   Pseudo-localization option if supported.
-   Deadline/timeout.
-   Cancellation handle.

All input/output paths should be workspace-relative.

### 7.2 Resource discovery

The executor must compile only relevant resource inputs:

-   Resource XML and supported resource files under `res/`.
-   Overlay-created or modified resources.
-   Resources from the final staged working copy.
-   Inputs required by the final manifest/resource graph.

Exclude unrelated APK staging files and stale prior outputs. Deletions
must invalidate stale compiled artifacts.

### 7.3 Output contract

Return:

-   success
-   operationId
-   stage
-   errorCode
-   message
-   bounded diagnostics
-   exact outputFiles
-   durationMs
-   AAPT2 version
-   ABI

Every output must be: - present inside workspace; - a regular, non-empty
`.flat` file; - hashed with SHA-256; - measured for byte size; -
registered with stable relative path; - unique to the current build
operation.

Success with zero valid `.flat` outputs is failure.

### 7.4 Compile test matrix

Test: - values strings and colors; - layout XML; - drawable and mipmap
resources; - density and locale qualifiers; - vector drawable XML; -
adaptive icons; - nine-patch inputs where applicable; - malformed XML; -
duplicate resource names; - invalid resource filenames; - unsupported
input types.

Preserve actual AAPT2 resource semantics; do not replace the operation
with generic XML conversion.

------------------------------------------------------------------------

## 8. Link operation

### 8.1 Inputs

Link must receive:

-   Exact `.flat` outputs from the immediately preceding compile stage.
-   Final staged `AndroidManifest.xml`.
-   Valid `android.jar` matching the selected compile platform.
-   Assets/resource directories if required by the selected AOSP API.
-   Package ID.
-   minSdk and targetSdk.
-   Output resource archive path.
-   Operation ID and deadline.

Do not link with an arbitrary or mismatched framework jar.

### 8.2 Framework jar management

For real builds: - Select `android.jar` from the configured trusted
Android platform/toolchain. - Record API level and SHA-256. - Validate
it as a JAR/ZIP. - Validate required framework entries. - Stage it into
the operation workspace using a trusted mechanism. - Do not bundle a
full SDK platform in the application.

For self-test: - Use a small documented framework fixture or a
controlled CI/device harness. - Record fixture source, licence, API
level, version and hash.

### 8.3 Output semantics

AAPT2 link output is a resource package/archive (commonly `.ap_`), **not
the final signed APK**.

Keep graph contracts distinct:

-   `compiled_resources_flata`
-   linked resource archive
-   `unsigned_apk`

The downstream package stage combines the linked resource archive with
DEX, assets, native libraries and other APK entries.

### 8.4 Link output validation

Require: - non-empty regular file; - valid ZIP structure where
applicable; - expected resource/manifest entries; - resource table when
expected; - no traversal entries; - SHA-256 and byte size; - registered
artifact metadata.

File existence alone is insufficient.

------------------------------------------------------------------------

## 9. Fix self-test end to end

### 9.1 Readiness layers

Expose separate states for:

1.  Library packaged for active ABI.
2.  ELF load succeeds.
3.  JNI symbols resolve.
4.  Native initialization succeeds.
5.  AOSP revision/version is valid.
6.  Compile self-test passes.
7.  Compile output validates.
8.  Link self-test passes.
9.  Link output validates.
10. Provenance metadata matches expected build.

### 9.2 Deterministic fixtures

Add `native/android/aapt2/test-fixtures/` containing:

-   minimal `res/values/strings.xml`;
-   minimal valid manifest;
-   compatible test framework jar or documented fixture-generation
    harness;
-   fixture hashes;
-   metadata identifying source and API level.

### 9.3 Kotlin repair

`ReaAapt2Bridge.runSelfTest()` must:

-   create a unique temporary workspace;
-   copy all required fixture files into expected relative paths;
-   verify copy success and SHA-256;
-   invoke JNI only after fixture validation;
-   clean its own temporary workspace in `finally`;
-   distinguish transient failures from permanent packaging failures;
-   support controlled retry/force refresh;
-   cache successful readiness only with library version, ABI and
    fixture identity in the cache key.

### 9.4 C++ repair

`RunSelfTest()` must:

-   validate workspace root;
-   use a unique subdirectory;
-   avoid overwriting unrelated files;
-   verify framework fixture;
-   run compile and validate `.flat` outputs;
-   run link and validate archive;
-   return distinct failure codes;
-   clean only self-test-owned files;
-   report AOSP revision, adapter version, ABI and duration.

Do not set `compilePassed=true` if output validation fails.

### 9.5 Readiness policy

Full local resource toolchain readiness is true only when correct ABI
library is packaged, ELF loads, JNI initializes, backend revision is
valid, compile self-test passes and link self-test passes.

If compile passes but link fails, expose partial readiness and disable
resource-link-dependent local builds. A host-worker route may remain
available but must be shown as a separate execution target.

------------------------------------------------------------------------

## 10. Connect to the real local build executor

### 10.1 One authoritative dispatcher

Trace and document the existing local orchestration across:

-   `src/features/apkBuild/buildExecutionBridge.ts`
-   `src/features/apkBuild/canonicalStageGraph.ts`
-   native TypeScript adapter
-   `native/android/plugins/ReaApkBuilderPlugin.kt`
-   native workspace staging/artifact APIs

Extend the existing dispatcher. Do not create a second competing build
pipeline.

### 10.2 Typed adapter

Expose typed methods equivalent to:

-   `getAapt2Status()`
-   `runAapt2SelfTest(forceRerun?)`
-   `compileResources(request)`
-   `linkResources(request)`
-   `cancelAapt2Operation(operationId)`

Every call returns a discriminated success/error result, not untyped
`any`.

### 10.3 Compile stage flow

When the canonical plan selects resource compilation:

1.  Resolve correct project working-copy revision.
2.  Stage final resource tree and manifest into app-private workspace.
3.  Discover deterministic resource input list.
4.  Verify path containment.
5.  Call native compile.
6.  Independently verify returned files.
7.  Hash each `.flat`.
8.  Persist stage receipt and artifact references.
9.  Pass exact `.flat` list to link.
10. Mark success only after validation.

Incremental skip is allowed only if a verified cached output matches
source, overlay, manifest, resource input and toolchain digests.

### 10.4 Resolve compile/link graph mismatch

The current graph describes one `REBUILD_RESOURCES` node while the
native API has separate compile and link calls.

**Recommended design:** introduce two explicit graph nodes: -
`COMPILE_RESOURCES` → `.flat` outputs; - `LINK_RESOURCES` → linked
resource archive.

Then make `PACKAGE_APK` depend on `LINK_RESOURCES` and DEX assembly.

If compatibility requires one client stage, it may internally run two
recorded substages, but its final output contract must be the linked
resource archive. Do not pass `.flat` files directly to packaging as if
they were linked.

### 10.5 Package stage

The package stage must consume the verified link archive. It must not
silently rerun compilation or assume `.flat` output is a linked resource
package.

### 10.6 Capability routing

-   Select local native target only when compile and link readiness both
    pass.
-   Select host worker only when worker health/toolchain probe succeeds.
-   Select JVM-only target only for operations it actually supports.
-   Otherwise fail closed with a clear capability error.

Do not silently route a local native failure to a host worker and label
it "local build". Record the actual execution target and provenance.

### 10.7 Cache identity

A compiled/linked artifact is reusable only when all relevant identities
match:

-   source APK digest;
-   project and revision IDs;
-   overlay digest;
-   resource input digest;
-   manifest digest;
-   AOSP revision;
-   adapter version;
-   ABI;
-   compile/link options;
-   framework jar digest and API level.

Invalidate cache when any of these change.

------------------------------------------------------------------------

## 11. Timeout, cancellation and concurrency

The current request structures accept timeout values and cancellation
IDs. The inspected code checks cancellation around validation and before
the AOSP call, but does not demonstrate hard timeout or interruption
during an active embedded operation.

Implement: - deadline propagation TypeScript → Kotlin → JNI → C++; -
checks before and after expensive phases; - cooperative cancellation if
supported by pinned AOSP APIs; - per-operation workspace and output
isolation; - bounded concurrent operations; - bounded operation
registry; - cleanup of cancellation state; - distinct timeout and
cancellation errors.

If the pinned AOSP API cannot be interrupted safely, mark cancellation
as requested, prevent later stages, wait for the native call to return,
then clean up. The UI must say "cancellation requested" until the
operation actually stops.

------------------------------------------------------------------------

## 12. GitHub Actions and APK integration

### 12.1 Dedicated native workflow

Create `.github/workflows/aapt2-native.yml`.

It should: 1. Run on AAPT2 source, lockfile, CMake, adapter and script
changes, plus manual dispatch. 2. Check out exact commit. 3. Install
pinned JDK/NDK/CMake/Ninja. 4. Validate toolchain lock. 5. Fetch and
verify AOSP source. 6. Build dependencies for each ABI. 7. Build the
adapter and `.so`. 8. Run ELF/symbol/dependency checks. 9. Run native
fixture tests. 10. Upload libraries and provenance manifests. 11. Fail
if a required ABI fails.

Never fetch a floating AOSP branch.

### 12.2 Integrate both Android workflows

Update: - `.github/workflows/android-apk.yml` -
`.github/workflows/android-candidate.yml`

Before Gradle build:

1.  Build or download native artifacts produced from the exact same
    commit and lock digest.
2.  Verify artifact provenance.
3.  Copy libraries to `android/app/src/main/jniLibs/<abi>/`.
4.  Run the Android injector.
5.  Verify libraries remain in generated Android project.
6.  Build APK.
7.  Inspect final APK ZIP and require expected
    `lib/<abi>/librea_aapt2.so`.
8.  Compare packaged library hashes to the native build manifest.

The injector must not pretend to build native libraries from Kotlin.

### 12.3 Release gates

-   Stub mode prohibited in candidate/public release.
-   Missing library fails build for any advertised ABI.
-   Release manifest records AOSP revision, adapter version, ABI list
    and native hashes.
-   Android SDK build-tools AAPT2 used for APK inspection must be
    reported separately from REA's packaged on-device AAPT2.
-   A Gradle build is not runtime proof.

### 12.4 Provenance manifest

Generate `aapt2-native-manifest.json` with:

-   AOSP source commit;
-   dependency lock SHA-256;
-   adapter version;
-   NDK/CMake versions;
-   ABI;
-   `.so` SHA-256 and byte size;
-   linker flags;
-   16 KB alignment result;
-   build commit and CI run;
-   stub build false.

Reference its digest in the final APK release manifest.

------------------------------------------------------------------------

## 13. Test strategy

### 13.1 Native adapter tests

Run real AAPT2 compile/link against a small fixture project,
including: - valid resources and manifest; - framework jar; -
qualifiers; - vector drawable; - duplicate resource; - malformed XML; -
missing manifest; - missing framework jar; - invalid package ID; -
unsupported SDK values; - empty compile inputs; - missing `.flat`; -
path traversal.

### 13.2 JNI tests

Verify: - `System.loadLibrary("rea_aapt2")`; - native initialization and
version; - compile/link round-trip; - error JSON parsing; -
cancellation; - oversized arrays rejected; - exception containment; -
malformed input does not crash process.

### 13.3 Kotlin/Capacitor tests

Verify: - supported and unsupported ABI; - missing library; - load
failure; - JNI init failure; - compile success/link failure state; -
full compile/link success; - retry after transient failure; - fixture
cleanup; - plugin/bridge payload parity.

### 13.4 TypeScript executor tests

Prove: - native selected only with full readiness; - resources/manifest
staged correctly; - compile receives correct files; - exact outputs
passed to link; - outputs independently hashed and verified; - package
consumes linked resource archive; - empty outputs cannot succeed; -
cache invalidated on toolchain change; - timeout/cancellation
behavior; - host-worker and local-native provenance remain separate.

### 13.5 Device tests

Test: - arm64-v8a physical Android device; - x86_64 emulator; -
armeabi-v7a device/emulator only if still advertised.

On each target: 1. Install candidate APK. 2. Verify active ABI native
library is packaged. 3. Verify library load and JNI initialization. 4.
Run self-test. 5. Compile a fixture. 6. Link fixture with framework jar.
7. Validate archive. 8. Run a real REA resource rebuild. 9. Confirm main
executor consumes outputs. 10. Capture redacted logs and artifact
hashes.

A Gradle build or emulator boot is not enough.

### 13.6 16 KB page-size

-   Verify ELF `PT_LOAD` alignment for every library.
-   Verify APK native ZIP alignment.
-   Test on a 16 KB page-size emulator/device where available.
-   Confirm native loading and compile/link.
-   Record 16 KB evidence separately from 4 KB device evidence.

Existing CMake flags are a start; final ELF/APK checks remain mandatory.

------------------------------------------------------------------------

## 14. Error model and UI states

Use stable codes across C++, JNI, Kotlin and TypeScript:

-   `AAPT2_NOT_PACKAGED`
-   `AAPT2_UNSUPPORTED_ABI`
-   `AAPT2_LIBRARY_LOAD_FAILED`
-   `AAPT2_JNI_INIT_FAILED`
-   `AAPT2_BACKEND_NOT_LINKED`
-   `AAPT2_REVISION_MISMATCH`
-   `AAPT2_COMPILE_FAILED`
-   `AAPT2_LINK_FAILED`
-   `AAPT2_INPUT_INVALID`
-   `AAPT2_OUTPUT_INVALID`
-   `AAPT2_CANCELLED`
-   `AAPT2_TIMEOUT`
-   `AAPT2_RESOURCE_LIMIT`
-   `AAPT2_FRAMEWORK_JAR_INVALID`
-   `AAPT2_FIXTURE_MISSING`
-   `AAPT2_INTERNAL_ERROR`

Expose separate status for: - native library packaged; - native library
loadable; - JNI initialized; - AOSP backend linked; - compile
self-test; - link self-test; - full local resource toolchain readiness.

Never show "Ready" if only the JNI shell is loaded.

------------------------------------------------------------------------

## 15. Implementation phases and deliverables

### Phase 0 --- Baseline and contract freeze

**Tasks** - Reconfirm latest main before implementation. - Inventory all
AAPT2 call sites and build scripts. - Freeze Kotlin/JNI/C++/TypeScript
contracts. - Identify authoritative local dispatcher. - Decide whether
compile and link are separate graph nodes.

**Deliverables** - Updated baseline audit. - AAPT2 interface contract. -
Stage-flow diagram.

**Exit:** every call site and artifact contract identified; no duplicate
executor planned.

### Phase 1 --- Pinned AOSP and dependencies

**Tasks** - Add `toolchain.lock.json`. - Implement verified source
fetch. - Pin NDK/CMake/Ninja. - Build Android-target dependencies. -
Implement and test actual embedding adapter. - Add licence/NOTICE
records.

**Deliverables** - Pinned source/dependency manifest. - Build scripts. -
Adapter source/tests. - Per-ABI dependency archives.

**Exit:** clean CI builds real adapter and passes compile/link fixture
tests with no stub.

### Phase 2 --- Native libraries and packaging

**Tasks** - Complete CMake. - Build each ABI. - Verify ELF, symbols,
dependencies and alignment. - Generate provenance. - Package under
`jniLibs`.

**Deliverables** - Real `librea_aapt2.so` per supported ABI. - ELF
verifier. - Build manifest. - Packaging script.

**Exit:** all advertised ABIs have validated libraries; release stub
mode is impossible.

### Phase 3 --- Self-test and fixtures

**Tasks** - Add deterministic fixture and hashes. - Stage fixture in
Kotlin. - Fix C++ self-test. - Validate compile/link outputs. - Add
instrumentation tests.

**Exit:** compile and link self-tests pass on each supported ABI;
missing fixture returns a clear fixture error.

### Phase 4 --- Executor integration

**Tasks** - Complete typed TypeScript adapter. - Connect canonical stage
to native compile/link. - Stage resources, manifest and framework jar. -
Pass `.flat` outputs to link. - Pass linked archive to package. - Verify
artifacts and provenance. - Add cancellation, timeout and cache
identity.

**Exit:** real local rebuild uses packaged AAPT2; no synthetic/empty
output can succeed.

### Phase 5 --- CI and device proof

**Tasks** - Add dedicated native workflow. - Integrate both Android
workflows. - Inspect final APK native entries. - Run
emulator/physical-device tests. - Test 16 KB compatibility. - Generate
release evidence.

**Exit:** build, package, load, compile, link and executor integration
are evidenced.

------------------------------------------------------------------------

## 16. Acceptance checklist --- definition of complete

### Source and build

-   [ ] Exact AOSP commit pinned.
-   [ ] All dependencies pinned and hash-verified.
-   [ ] REA adapter calls real AOSP implementation.
-   [ ] Clean CI builds every supported ABI.
-   [ ] Release workflows reject stub mode.
-   [ ] Native provenance manifest generated.

### Binary and packaging

-   [ ] Correct library exists for every advertised ABI.
-   [ ] ELF architecture matches ABI.
-   [ ] JNI exports match Kotlin declarations.
-   [ ] No unresolved or unexpected host dependencies.
-   [ ] 16 KB ELF alignment verified where claimed.
-   [ ] Final APK contains exact verified library hashes.

### Runtime

-   [ ] `System.loadLibrary` succeeds.
-   [ ] JNI initialization succeeds.
-   [ ] Runtime version matches pinned revision.
-   [ ] Compile self-test passes.
-   [ ] Link self-test passes.
-   [ ] Missing backend/fixture reported accurately.

### Executor

-   [ ] Canonical local stage calls native compile.
-   [ ] Compile outputs are verified and hashed.
-   [ ] Link consumes exact compile outputs.
-   [ ] Link produces valid resource archive.
-   [ ] Package consumes that archive.
-   [ ] Final APK independently verified.
-   [ ] Cache identity includes toolchain/framework.
-   [ ] Timeout/cancellation tested and honestly represented.

### Evidence

-   [ ] CI evidence for each ABI.
-   [ ] Emulator evidence.
-   [ ] Physical-device evidence for primary arm64 ABI.
-   [ ] 16 KB evidence if compatibility is claimed.
-   [ ] No source-only claim presented as runtime proof.

------------------------------------------------------------------------

## 17. Non-goals and safeguards

This plan does not authorize:

-   Replacing AOSP AAPT2 with a host executable while claiming on-device
    support.
-   Shipping a JNI stub as a working compiler.
-   Returning success when outputs are empty or missing.
-   Treating GitHub runner build-tools AAPT2 as proof of packaged native
    AAPT2.
-   Silently switching execution target and mislabelling the result as
    local.
-   Bundling a full Android SDK into the app.
-   Skipping ZIP, signature or final APK verification.
-   Advertising unsupported ABIs.

AAPT2 is only the Android resource compiler/linker part of the rebuild
pipeline. It does not replace DEX assembly, APK packaging, zipalign,
signing or independent verification.

------------------------------------------------------------------------

## 18. Recommended execution order

1.  Pin AOSP source and dependency revisions.
2.  Build and prove the REA embedding adapter against real AOSP.
3.  Build `librea_aapt2.so` for arm64-v8a first.
4.  Verify ELF and JNI loading on an arm64 Android target.
5.  Add remaining ABIs and automated packaging.
6.  Fix deterministic self-test fixtures and link readiness.
7.  Connect compile/link to the canonical local executor.
8.  Prove resource rebuild and final APK packaging.
9.  Add emulator, physical-device and 16 KB evidence.
10. Enable the feature in release only after all mandatory gates pass.

Starting with arm64 reduces initial complexity while the embedding API
is being proven. It does not establish support for other ABIs.

------------------------------------------------------------------------

## 19. Final implementation instruction

Treat this as a strict engineering specification, not a request to add
superficial scaffolding.

For every task: 1. Inspect latest repository state before editing. 2.
Identify exact files and interfaces affected. 3. Implement the real
mechanism, not a placeholder. 4. Add tests alongside implementation. 5.
Run tests and report exact results. 6. Keep host-worker and local-native
evidence separate. 7. Update documentation and provenance. 8. Never mark
a stage complete without a verified output artifact. 9. Never claim
device success without device evidence. 10. Report unsupported AOSP APIs
or dependencies as blockers rather than inventing implementations.

**Final definition:** REA's on-device AAPT2 backend is complete only
when a clean pinned build produces ABI-correct native libraries, those
exact libraries are packaged and loaded by the installed Android app,
real resource compile and link operations pass, and the main local APK
rebuild executor consumes the verified outputs to produce a final
independently verified APK.

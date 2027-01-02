# REA Native Android Capacitor Plugins & AAPT2 JNI Architecture

This directory holds the **reproducible source of truth** for REA's Capacitor Android plugins (`com.aistudio.apkinspector.vkmqtr.plugins`), native services, and the on-device AAPT2 C++/JNI bridge.

Because the generated `android/` directory is not committed to git, `scripts/inject-android-plugins.mjs` copies the 9 Kotlin `@CapacitorPlugin` files from `native/android/plugins/` (plus helper `native/android/aapt2/kotlin/ReaAapt2Bridge.kt` when `ReaApkBuilderPlugin.kt` is staged), configures Kotlin and Maven dependencies in Gradle, patches `MainActivity` to register each plugin, and updates `AndroidManifest.xml` with least-privilege declarations.

## Capacitor Plugins (`native/android/plugins/` — 9 plugins)
- `ReaApkBuilderPlugin.kt` — Pure-JVM zipalign (including 16 KB alignment), `smali`/`baksmali`, `apksig` signing & verification, scoped `readBuildTextFile` (2 MiB cap), and real JNI delegation to `ReaAapt2Bridge` (`compileResources`, `linkResources`, `selfTestAapt2`, `cancelAapt2Operation`).
- `ReaCapabilitiesPlugin.kt` — Device model, API level, ABIs, install permission status, internal storage stats, and `getBuildToolchainProbe` backed by `ReaAapt2Bridge.runSelfTest()`.
- `ReaDocumentPickerPlugin.kt` — Android SAF picker (`ACTION_OPEN_DOCUMENT`) and persisted URI grant listing/revocation.
- `ReaWorkspacePlugin.kt` — Canonical safe-path app-private workspace (`filesDir/rea_workspace`), free-space preflight, chunked SHA-256, and SAF export (`ACTION_CREATE_DOCUMENT`).
- `ReaPackageInstallerPlugin.kt` — Official `PackageInstaller` session flow (single or split APKs), explicit user confirmation, and post-install `PackageManager` verification.
- `ReaInstalledAppsPlugin.kt` — Package-visibility-aware installed apps listing (`<queries>` launcher intent only — **no `QUERY_ALL_PACKAGES`**), app details, launch, and system uninstall prompt.
- `ReaDiagnosticsPlugin.kt` — Redacted device memory/storage, thermal status, and REA JVM process health snapshot (**no `READ_LOGS`**).
- `ReaScreenCapturePlugin.kt` — Consent-gated Android 14+ MediaProjection capture plugin confined to app-private storage.
- `ReaShizukuPlugin.kt` — Optional least-privilege Shizuku lifecycle/UID identity and typed allowlisted operation bridge.

## On-Device AAPT2 JNI Sources (`native/android/aapt2/`)
- `CMakeLists.txt` — Android NDK build boundary for `librea_aapt2.so` (`arm64-v8a`, `armeabi-v7a`, `x86_64`) with 16 KB ELF alignment and hardening flags. Requires an externally supplied pinned AOSP AAPT2 static build and embedding adapter (`REA_AAPT2_SOURCE_DIR`).
- `include/aapt2_bridge.h` — Shared C++ request/result contracts, resource limits, and 16-code `ErrorCode` model aligned with TypeScript and Kotlin.
- `src/aapt2_diagnostics.cpp` — Stable `AAPT2_*` code mapping and bounded, path-redacted diagnostic collection.
- `src/aapt2_runner.cpp` — Canonical workspace confinement, bounded cancellation registry, deadline enforcement, optional-directory validation, ZIP header checks, `.flat`/`.ap_` validation, and self-test runner.
- `src/aapt2_jni.cpp` — Exception-contained JNI boundary with array-length caps, pending exception checks, UTF-8 sanitization, and bounded JSON response size.
- `kotlin/ReaAapt2Bridge.kt` — Kotlin JNI bridge reporting layered readiness (`NOT_PACKAGED` .. `LOCAL_RESOURCE_TOOLCHAIN_READY`) and gating compile/link on verified self-test state.

## Verification Status (`v2.2.21`, `versionCode: 298`)
- **Source & contract status:** The AAPT2 C++/JNI and Kotlin bridge sources are present. Their presence alone does not establish a working resource compiler.
- **AOSP AAPT2 native backend:** **NOT VERIFIED / NOT RELEASE-READY.** A functional build requires the pinned AOSP static archives and `include/aapt2_embed.h` adapter supplied through `REA_AAPT2_SOURCE_DIR`; the default manual workflow runs a stub-check unless explicitly configured for real AOSP prebuilts.
- **JNI packaging:** The injector now stages `dist/aapt2-jniLibs` only when a provenance manifest and ABI/checksum/alignment checks pass. Without that bundle, it reports `AAPT2_NOT_PACKAGED` and continues without claiming local resource compilation is available.
- **Kotlin compilation & APK packaging:** CI builds the Android project and verifies the APK structure/signature. That does not prove that a functional AOSP AAPT2 backend is embedded.
- **Acceptance:** **`NO-GO`** until real AOSP compile + link self-tests pass on supported Android ABIs, the exact release APK is installed/launched, and 16 KB page-size/device checks pass.

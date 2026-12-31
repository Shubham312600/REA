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

## Verification Status (`v2.1.38`, `versionCode: 265`)
- **Source, Contracts & Injection Logic:** Verified by Node/TypeScript unit tests (`src/engines/aapt2Batch1ContractsAndSafety.test.ts`, `src/engines/batch7NativeFoundation.test.ts`, etc.).
- **AOSP AAPT2 Native Compilation (`librea_aapt2.so`):** **NOT BUILT in this container** (requires pinned AOSP source, embedding adapter, Android NDK, CMake, and Ninja).
- **Kotlin Compilation & APK Packaging:** Runs inside `.github/workflows/android-apk.yml` (Java 21 + Android SDK). **Not executed in this container.**
- **Physical Device Acceptance:** **`NO-GO`** pending real Android 12–16 device/emulator and 16 KB page-size runtime verification.

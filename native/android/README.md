# REA Native Android Capacitor Plugins (Batch 7)

This directory holds the **reproducible source of truth** for REA's Capacitor 9 Android plugins (`com.aistudio.apkinspector.vkmqtr.plugins`).

Because the generated `android/` directory is not committed to git, `scripts/inject-android-plugins.mjs` copies these Kotlin plugins into `android/app/src/main/java/com/aistudio/apkinspector/vkmqtr/plugins/`, configures Kotlin support in Gradle, patches `MainActivity` to register each plugin, and updates `AndroidManifest.xml` with least-privilege declarations.

## Plugins Included
- `ReaCapabilitiesPlugin.kt` — Device model, API level, ABIs, install permission status, internal storage stats.
- `ReaDocumentPickerPlugin.kt` — Android SAF picker (`ACTION_OPEN_DOCUMENT`) and persisted URI grant listing/revocation.
- `ReaWorkspacePlugin.kt` — Canonical safe-path app-private workspace (`filesDir/rea_workspace`), free-space preflight, chunked SHA-256, and SAF export (`ACTION_CREATE_DOCUMENT`).
- `ReaPackageInstallerPlugin.kt` — Official `PackageInstaller` session flow (single or split APKs), explicit user confirmation, and post-install `PackageManager` verification.
- `ReaInstalledAppsPlugin.kt` — Package-visibility-aware installed apps listing (`<queries>` launcher intent only — **no `QUERY_ALL_PACKAGES`**), app details, launch, and system uninstall prompt.
- `ReaDiagnosticsPlugin.kt` — Redacted device memory/storage and REA JVM process health snapshot (**no `READ_LOGS`**).

## Verification Status
- **Source & Injection Logic:** Verified in unit tests (`src/engines/batch7NativeFoundation.test.ts`) against a synthetic Capacitor Android tree.
- **Kotlin Compilation & APK Packaging:** Runs inside `.github/workflows/android-apk.yml` (Java 21 + Android SDK). **Not executed in the browser-only AI Studio container.**
- **Physical Device Acceptance:** Pending owner testing on a physical Android device (Android 8–16) after CI builds the APK.

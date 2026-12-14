# Development Guide — APK Inspector Studio

## 1. Repository & Toolchain Compatibility Record

Recorded from the repository baseline and preserved intentionally without destabilizing toolchain upgrades:

| Property | Value |
| --- | --- |
| Namespace | `com.example` |
| Application ID | `com.aistudio.apkinspector.vkmqtr` |
| Entry Point | `com.example.MainActivity` (`com.example.ApkInspectorApplication`) |
| `minSdk` | 24 |
| `targetSdk` | 36 |
| `compileSdk` | 36 (minor API level 1) |
| Gradle | 9.3.1 |
| Android Gradle Plugin (AGP) | 9.1.1 |
| Kotlin | 2.4.21 |
| KSP | 2.3.14 |
| Java Toolchain | Java 11 (`sourceCompatibility` / `targetCompatibility`) |
| Jetpack Compose BOM | `2024.09.00` |
| Navigation Compose | `2.8.9` |
| Room | `2.7.0` (with KSP compiler) |
| DataStore Preferences | `1.1.7` |
| Kotlinx Coroutines | `1.10.2` |
| Robolectric | `4.16.1` (pinned `@Config(sdk = [36])`) |

## 2. Dependency Strategy

Dependencies are centrally managed in `gradle/libs.versions.toml`. Unused template cloud/networking libraries (Firebase, Retrofit, OkHttp, Moshi) are commented out in `app/build.gradle.kts` to preserve offline-first behavior, minimize APK size, and speed up builds.

Custom typography (`Space Grotesk`, `Inter`, `JetBrains Mono`) is bundled locally as `.ttf` assets under `app/src/main/res/font/` — no runtime downloadable font provider is required.

## 3. Repeatable Build & Verification Commands

Run from the repository root:

```bash
# Build debug APK
./gradlew :app:assembleDebug

# Run all JVM unit tests and Robolectric Compose UI tests
./gradlew :app:testDebugUnitTest
```

> **Note on Robolectric SDK Configuration**: Robolectric 4.16.1 tests are pinned to `@Config(sdk = [36])` and execute locally on the JVM without requiring an Android emulator or ADB.

## 4. Test Suite Coverage (Part 01)

- `AppResultAndErrorTest`: Verifies all 7 `AppError` categories, unique diagnostic IDs, `AppResult` combinators, and `CancellationException` propagation.
- `SafePathValidatorTest`: Verifies valid nested paths, `../` zip-slip traversal rejection, absolute/backslash rejection, null/control character rejection, sibling prefix boundary protection, and depth/length limits.
- `SecurityLimitsTest`: Verifies size and extraction budget validation across all presets.
- `LogRedactorAndLoggerTest`: Verifies redaction of tokens, passwords, JWTs, emails, `content://` URIs, external paths, log level filtering, enable/disable toggle, crash capture, and export payload formatting.
- `ApkInspectorDatabaseTest`: Robolectric test verifying Room in-memory persistence for `ProjectDao` and `AnalysisJobDao` (including cascade deletion).
- `AppNavigationAndSmokeTest`: Robolectric Compose UI test verifying app launch on Home, disabled Part 02 import button state, bottom navigation transitions across Home, Projects, and Settings, opening Diagnostics from Settings, and running a redaction self-check.

## 5. Exact Next Steps for Part 02

Do not begin Part 02 until Part 01 builds cleanly and all tests pass. Part 02 will introduce:

1. **Read-Only SAF APK Intake (`apk/`)**: Enable the Import APK actions on Home and Projects using `ActivityResultContracts.OpenDocument` filtered for APK archives.
2. **Untrusted Archive Intake Pipeline**: Stream user-selected APK bytes through `SecurityLimits` size validation, compute SHA-256 fingerprint, copy safely into `WorkspaceStorageManager.resolveProjectWorkingDirectory(...)` via `SafePathValidator`, and index the record into Room `ProjectDao`.
3. **Safe ZIP & Binary Manifest Inspection**: Parse ZIP central directory entries and decode `AndroidManifest.xml` metadata (package name, version, permissions, exported components) purely statically without executing or loading code.
4. **Project Detail Destination**: Add a Project Detail route connected to `ProjectsScreen` showing verified file metadata, entry explorer, and manifest inspection tabs.

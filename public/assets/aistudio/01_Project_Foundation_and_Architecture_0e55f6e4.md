# Part 01 --- Project Foundation and Architecture

## Project

**APK Inspector Studio** --- an Android-first, offline-first APK
analysis and reverse-engineering workstation.

## Purpose

Establish a stable, buildable Android project foundation before
implementing APK parsing, decompilation, preview, instrumentation,
editing, or rebuilding features.

This part must create the real application skeleton, architectural
boundaries, dependency strategy, build configuration, persistence
foundation, permission handling, logging, and automated test foundation.
Do not implement fake APK analysis or pretend runtime inspection.

## Core product requirements

-   Target: Android phones.
-   Primary language: Kotlin.
-   UI: Jetpack Compose and Material 3.
-   Architecture: modular Clean Architecture with MVVM at the feature
    presentation layer.
-   Offline-first: core functionality must not require an account,
    backend, cloud service, or paid API.
-   Local project storage with explicit user control.
-   Support broad APK analysis in later phases, while clearly
    distinguishing static analysis from runtime capabilities.
-   Root access is optional and must never be required for the standard
    app experience.
-   Treat every imported APK and its contents as untrusted input.

## Required technical decisions

1.  Inspect the current repository and existing Gradle configuration
    before changing anything.
2.  Use the repository's existing compatible Gradle, Android Gradle
    Plugin, Kotlin, Compose, and Java toolchain versions where
    practical. Do not upgrade multiple foundational toolchains without a
    documented compatibility reason.
3.  Use version catalogs (`gradle/libs.versions.toml`) if the project
    does not already have a dependency-management convention.
4.  Use Kotlin Coroutines and Flow for asynchronous work and observable
    state.
5.  Use Room for structured local metadata and session records in a
    later phase; in this part, establish the database module and a
    minimal schema only if needed.
6.  Use Android Storage Access Framework for user-selected files. Do not
    request broad storage access unless a later feature demonstrates a
    valid platform need.
7.  Use WorkManager only for deferrable persistent work; use
    lifecycle-aware coroutines for foreground interactive work.
8.  Use Hilt only if it fits the repository and dependency versions.
    Otherwise use a simple, testable dependency container. Do not
    introduce dependency injection complexity without need.
9.  Use structured logging with sensitive-data redaction. Never log APK
    contents, credentials, tokens, or personal data by default.

## Required project structure

Adapt names to the existing repository, but preserve these architectural
boundaries:

``` text
app/
core/
  common/
  model/
  storage/
  security/
  permissions/
  logging/
data/
  database/
  repositories/
domain/
  usecases/
features/
  home/
  projects/
  settings/
navigation/
```

Later phases will add:

``` text
apk/
analysis/
preview/
editor/
runtime/
build/
synchronization/
visualization/
```

Do not create empty placeholder modules for every future feature. Create
only modules that are useful and buildable now, and document the planned
extension points.

## Foundation implementation requirements

### A. Repository and build inspection

-   Inspect all existing files and identify the current application
    entry point.
-   Record current package name, application ID, minSdk, targetSdk,
    compileSdk, Kotlin version, AGP version, Gradle version, and Java
    toolchain.
-   Preserve working code and existing conventions.
-   Identify build warnings and baseline test status before
    modifications.

### B. App shell

-   Create or preserve a working `MainActivity`.
-   Configure edge-to-edge rendering correctly.
-   Set up a Material 3 theme with dark and light theme support.
-   Use a restrained developer-tool visual identity: dark navy/charcoal
    surfaces, purple accent, accessible contrast, readable typography.
-   Add a basic navigation host with Home, Projects, and Settings
    destinations.
-   Every visible navigation item must navigate to a real screen, even
    if a screen is initially minimal.

### C. Architecture contracts

Define clear interfaces and models for: - Project identity. - Imported
file metadata. - Analysis job state. - App-level error representation. -
Permission/ capability status. - Repository boundaries. - Background
operation status.

Keep Android framework types out of domain models wherever practical.

### D. Error handling

Create a consistent result/error model for: - Invalid input. -
Unsupported file. - Permission denied. - Storage unavailable. -
Operation cancelled. - Resource limit exceeded. - Internal processing
failure.

Errors must be understandable to users and include diagnostic
identifiers for logs. Never swallow exceptions silently.

### E. Security baseline

-   Do not automatically install or execute imported APKs.
-   Do not load extracted APK code into the inspector process.
-   Do not execute scripts or native libraries found inside an APK.
-   Use app-private directories for internal working files.
-   Validate canonical paths before writing extracted files in later
    phases.
-   Establish size and resource-limit configuration.
-   Keep original user-selected files read-only; later editing must use
    a working copy.
-   Ask only for permissions when a user invokes a feature that needs
    them.
-   Do not use Accessibility Service as a workaround for cross-app
    debugging restrictions.

### F. Observability

-   Add debug logging with levels.
-   Add crash-safe error reporting locally.
-   Redact sensitive values.
-   Add a diagnostics screen or developer-only diagnostics section.
-   Ensure logs can be disabled or exported by the user without exposing
    sensitive APK data.

### G. Testing foundation

Add: - Unit test configuration. - Compose UI test configuration. - A
smoke test for app launch. - Navigation tests for Home, Projects, and
Settings. - Tests for error/result models. - Tests for path-validation
utilities if implemented. - A repeatable build/test command documented
in the repository.

## Non-goals for Part 01

Do not implement: - APK decompilation. - DEX parsing. - Smali
assembly. - Actual target-app execution. - Root access. - Runtime
instrumentation. - Code editing. - APK rebuilding or signing. -
Simulated live execution data.

## Deliverables

1.  Buildable Android project foundation.
2.  Working app shell and navigation.
3.  Documented module boundaries.
4.  Dependency and SDK compatibility record.
5.  Security baseline.
6.  Unit/UI smoke tests.
7.  `docs/ARCHITECTURE.md`.
8.  `docs/SECURITY.md`.
9.  `docs/DEVELOPMENT.md`.

## Acceptance criteria

-   The project builds successfully from a clean checkout.
-   The app launches on a supported Android device or emulator.
-   Home, Projects, and Settings navigation works.
-   No visible button is inert; unfinished actions must be clearly
    labelled disabled or not yet available.
-   No APK is executed or installed automatically.
-   No broad storage permission is requested unnecessarily.
-   Tests pass.
-   No existing working functionality is removed.
-   No fake analysis or fake runtime events are displayed.

## Required final report from the coding agent

At completion, report: - Files created and modified. - Architecture
decisions. - Dependency versions and reasons. - Build command and
result. - Test command and result. - Known warnings. - Known
limitations. - Exact next steps for Part 02.

Do not begin Part 02 until Part 01 acceptance criteria pass.

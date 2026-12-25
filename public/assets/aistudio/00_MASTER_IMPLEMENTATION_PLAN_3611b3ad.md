# REA APK Inspector Studio --- Master Implementation Plan

**Target repository:** `Shubham312600/REA`\
**Branch baseline:** `main`\
**Observed package version:** `1.13.0`\
**Target:** A reliable, extensible APK inspection and authorized
reverse-engineering workstation.

## 1. Mission

Evolve REA from its existing browser-based APK inspection workstation
into a dependable, layered product for APK/APKS/XAPK intake, static
analysis, code navigation, safe editing, rebuilding/signing, authorized
runtime testing, and security reporting.

This plan is an implementation specification, not evidence that any
feature is already implemented. The agent must inspect the repository
and prove each capability through code and tests before marking it
complete.

## 2. Non-negotiable repository rules

1.  Inspect the actual repository, current branch, package scripts,
    source tree, tests, lockfiles, and recent commits before editing.
2.  Record the baseline commit SHA and working-tree state in the
    implementation report.
3.  Preserve existing working functionality. Do not replace existing DEX
    parsing, extraction, resource decoding, project storage, navigation,
    or preview modules merely to introduce a new library.
4.  Map every planned feature to existing code before creating files.
    Extend existing abstractions where appropriate; do not create
    duplicate engines or parallel registries.
5.  Do not upgrade all dependencies indiscriminately. Add a dependency
    only when a concrete implementation requires it, check its
    maintenance, license, bundle impact, security posture, and
    compatibility, and pin compatible versions through the repository's
    package manager.
6.  No fake controls, placeholder success states, simulated analysis
    results presented as real, or hard-coded APK findings.
7.  Keep browser-only, native Android, and optional isolated-worker
    capabilities clearly separated. A browser cannot silently gain
    native Android privileges.
8.  Never execute an imported APK automatically. Treat APK contents,
    names, manifests, resources, DEX, ELF, and metadata as untrusted
    input.
9.  Never claim runtime instrumentation, package installation, live
    device monitoring, or APK rebuilding is available unless the
    corresponding execution environment and end-to-end tests prove it.
10. Keep secrets and signing private keys out of source control, logs,
    analytics, and remote services.

## 3. Existing baseline to verify

Prior repository inspection identified a React 19 + TypeScript + Vite
application, with `fflate`, `lucide-react`, Tailwind CSS 4, and Vite 6
in the package manifest. The application has a capability registry and
modules for APK/APKS/XAPK intake, validation, extraction, DEX/Smali
inspection, resource and manifest decoding, code exploration, static
call graphing, working-copy editing, reconstructed UI preview,
ELF/network/SQLite inspection, diagnostics, and local project history.

These are previously observed indicators, not a substitute for a fresh
audit. Confirm current source files, behavior, and tests. The capability
registry's `READY` status is not proof of broad compatibility or test
coverage.

## 4. Required initial audit

Produce `docs/implementation/BASELINE_AUDIT.md` before major
implementation. Include:

-   commit SHA, branch, dirty files, package version, scripts, lockfile;
-   source tree and app entry points;
-   route-to-screen map and feature ownership;
-   engine/module dependency map;
-   existing capability registry and how each status is determined;
-   tests and actual coverage, including untested critical paths;
-   current storage model, IndexedDB schema/versioning, quotas, and
    recovery;
-   worker usage and main-thread heavy operations;
-   supported file formats and size limits;
-   known browser limitations and any native/backend components actually
    present;
-   dependency/license/security audit;
-   reproducible baseline build and test results.

Classify every feature as `implemented-and-tested`,
`implemented-not-adequately-tested`, `partial`, `UI-only`,
`unavailable`, or `blocked-by-platform`.

## 5. Target architecture

Use a capability-oriented, adapter-based architecture:

-   **Presentation layer:** existing React screens, accessible
    workflows, progress, cancellation, evidence views.
-   **Application services:** import, project lifecycle, analysis jobs,
    search, revision management, reports.
-   **Core domain:** format models, parser contracts, findings,
    provenance, validation, capability definitions.
-   **Browser engine:** Web Workers for CPU-heavy safe parsing;
    IndexedDB for project data and resumable jobs.
-   **Native Android adapter:** optional Kotlin/native host for
    device-only capabilities. It must be an explicit, permission-scoped
    integration.
-   **Isolated analysis worker/service:** optional separately deployed
    environment for mature JVM/CLI tooling such as JADX or Apktool. Do
    not bundle arbitrary native executables into the browser.
-   **Security boundary:** imported artifacts remain data; parsers are
    bounded, deterministic where possible, and isolated from privileged
    operations.

All engine adapters must expose explicit capability metadata:
availability, platform, requirements, limitations, version, and
evidence/test status.

## 6. Common implementation contract

Every feature must include: - typed input/output contracts and
validation; - resource limits and cancellation behavior; - progress
reporting for long tasks; - deterministic error codes and
user-actionable messages; - provenance (tool/version, input hash,
configuration, timestamp); - unit tests, malformed-input tests, and
integration tests; - UI states for loading, empty, partial, failed,
cancelled, and completed; - documentation and capability-registry
updates; - no false success when an optional engine is absent.

## 7. Delivery phases

1.  Baseline audit and regression suite.
2.  Core engine hardening and format coverage.
3.  Code Explorer/editor workflow improvements.
4.  Rebuild/signing pipeline in an isolated and explicit environment.
5.  Native Android adapter and authorized runtime workflow.
6.  Advanced static security and reverse-engineering analysis.
7.  Performance, reliability, accessibility, and release hardening.

Do not begin a later phase by disabling or bypassing failed tests from
an earlier phase. Use feature branches and small reviewable commits.

## 8. Security and authorization boundaries

Support analysis of apps the user owns or is authorized to assess. Do
not add functionality intended to bypass authentication, licensing, DRM,
anti-cheat, access controls, or platform security. Do not provide
stealth persistence, covert surveillance, credential extraction, or
unauthorized data collection. Runtime tests must be opt-in, visible,
scoped, and stoppable.

## 9. Acceptance criteria

The project is ready for release only when: - a clean install/build
succeeds from documented instructions; - all existing regression tests
pass; - critical import/parser/recovery paths have automated coverage; -
malformed and hostile archives fail safely; - long-running tasks can be
cancelled without corrupting project state; - browser/native capability
boundaries are enforced in code and UI; - no private signing key is
transmitted or logged; - capability statuses reflect tested reality; -
release notes document supported formats, known limitations, and
security boundaries.

## 10. Required final report

Return: 1. baseline commit and changed files; 2. feature-by-feature
implementation status; 3. tests executed and exact outcomes; 4.
build/lint/typecheck results; 5. new dependencies and license/security
review; 6. known limitations and platform blockers; 7. manual test
steps; 8. explicit list of features not implemented.

Do not report success based only on code generation or a passing
typecheck.

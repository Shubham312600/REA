# REA --- Performance, Testing, Reliability, and Release

## Objective

Make REA dependable on realistic projects, including large APKs and
interrupted analysis sessions, and establish release-quality
verification.

## 1. Performance audit

Measure current behavior before optimizing: - import time by APK size
and entry count; - peak memory during decompression and DEX parsing; -
time to first usable project view; - extraction/decompilation
throughput; - search latency and index size; - IndexedDB read/write
latency and quota failures; - UI responsiveness during analysis; -
worker startup, cancellation, and crash recovery.

Record device/browser and fixture characteristics.

## 2. Background processing

Move CPU-heavy operations off the UI thread using Web Workers where
suitable. Use bounded queues, progress events, cancellation tokens, and
worker restart behavior. Do not duplicate large buffers unnecessarily.
Transfer ArrayBuffers where ownership semantics are safe.

Persist resumable job checkpoints only when they can be validated
against input hashes and engine versions. Never resume from stale or
corrupted intermediate data.

## 3. Large project UX

Use virtualized trees/tables, incremental rendering, pagination, lazy
artifact loading, and search indexing. Provide progress stages and
estimated work only when estimates are meaningful. Keep the UI usable
while jobs run.

## 4. Storage and recovery

Handle IndexedDB unavailable, quota exceeded, transaction abort, schema
migration, browser storage eviction, and private browsing restrictions.
Explain whether project data is local-only and what may be lost if the
browser clears storage.

Never claim cloud backup or synchronization unless implemented and
tested.

## 5. Automated quality gates

Establish scripts for: - typecheck; - lint; - unit tests; - integration
tests; - browser end-to-end tests; - production build; -
dependency/license/security checks.

Use the repository's actual tooling. Do not invent package scripts or
silently skip failed checks.

## 6. Test matrix

Include: - supported browsers and minimum versions; - small, medium, and
large APK fixtures; - multidex and split packages; - malformed and
adversarial archives; - resource qualifiers and binary XML; - obfuscated
and non-obfuscated DEX; - ELF variants; - editor revisions and
recovery; - rebuild/signing pipeline if implemented; - native adapter
and permission states if implemented; - keyboard accessibility and
responsive layouts.

Use redistributable test fixtures or generated synthetic samples. Track
fixture provenance and licensing.

## 7. Release engineering

-   maintain semantic versioning and Android versionCode if a native app
    exists;
-   separate development, test, and release configurations;
-   never ship debug builds as stable;
-   generate release notes and known limitations;
-   verify source maps and production bundle configuration;
-   review CSP, trusted origins, dependency licenses, and supply-chain
    risks;
-   ensure no test secrets or signing keys are included;
-   verify clean install and upgrade paths.

## 8. Observability

Keep diagnostics local by default. If telemetry is ever added, make it
opt-in, privacy-preserving, documented, and free of APK contents, source
code, credentials, or personal data. Provide a diagnostic export users
can inspect before sharing.

## 9. Release acceptance checklist

-   [ ] Clean install/build succeeds from documented steps.
-   [ ] Typecheck, lint, unit, integration, and E2E tests pass.
-   [ ] No critical/high unresolved dependency vulnerabilities without
    documented mitigation.
-   [ ] Hostile archive fixtures fail safely.
-   [ ] Cancellation and recovery tests pass.
-   [ ] No false capability claims or UI-only features marked ready.
-   [ ] Browser/native separation and permission behavior verified.
-   [ ] Signing secrets are not committed, logged, or transmitted.
-   [ ] Accessibility and responsive smoke tests pass.
-   [ ] Release notes list supported formats and known limitations.

## 10. Final delivery report

Include commit SHA, changed files, feature status, tests and exact
results, build output, dependency/license changes, performance
measurements, security review, manual test steps, and remaining
limitations. Do not call the release complete if any mandatory gate is
skipped.

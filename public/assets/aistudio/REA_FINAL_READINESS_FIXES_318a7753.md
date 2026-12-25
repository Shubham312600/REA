# REA APK Inspector Studio — Final Production Readiness & Release Plan

**Repository:** `Shubham312600/REA`  
**Target branch:** `main` (work on a dedicated release-preparation branch first)  
**Observed baseline:** package version `1.21.0`; latest inspected commit `531f5bde5ac45cd83ff83dc70b88e3123de71a58`  
**Purpose:** Turn the current application into a verifiable, supportable production release without pretending unavailable capabilities exist.

> IMPORTANT: This document is an implementation and release specification. It does not itself make the repository production-ready. The implementation agent must change the code, run the checks, record the exact outputs, and leave any unverified feature disabled or clearly marked unavailable.

---

## 1. Production target and scope

The first production release should be a stable **browser-based APK static-inspection workstation**. Do not hold the entire release hostage to native Android integration, arbitrary APK execution, or live method hooking. Those are separate future capabilities.

### Production v1 scope

A user must be able to:
- import supported APK/APKS/XAPK files safely;
- validate archive structure and package/split relationships;
- inspect manifest, permissions, resources, DEX, Smali, strings, classes, methods, and native library metadata;
- browse/search project artifacts;
- inspect static call relationships with clear uncertainty labels;
- inspect supported SQLite and network-related static evidence;
- preview reconstructed layouts and inspect attached screenshots;
- make supported working-copy edits with validation, diffs, revision history, and recovery;
- export analysis reports;
- delete a project and its local data;
- understand precisely what is and is not supported.

### Explicitly out of scope for this production release unless independently implemented and verified

- installing arbitrary APKs from the browser;
- launching APKs inside REA;
- privileged live method hooking or device-wide instrumentation;
- APK rebuilding/signing if no end-to-end verified build engine is present;
- root-only functionality;
- cloud synchronization or remote backup unless implemented with secure multi-user ownership and tested;
- claims of recovering original Java/Kotlin source.

Do not display these as working buttons. Show them as unavailable/planned with a concise platform explanation, or omit them from the production UI.

---

## 2. Mandatory instructions to the implementation agent

1. Inspect the current `main` branch and record the exact HEAD SHA before editing.
2. Create a release-preparation branch, for example `release/1.22.0-readiness`. Do not force-push or rewrite history.
3. Inspect all existing source, tests, package scripts, lockfiles, capability registry, docs, and build configuration.
4. Preserve existing working modules. Extend them rather than replacing them.
5. Do not perform a broad dependency upgrade as a shortcut.
6. Do not invent passing test results, benchmark numbers, supported file limits, security certifications, or compatibility claims.
7. Do not mark a feature `READY` because its route, screen, or button exists.
8. Keep imported APK content untrusted. Never automatically execute, install, or launch imported code.
9. Keep original source artifacts immutable. Edits must remain in a working copy until a separate, verified export pipeline consumes them.
10. Make every long-running operation cancellable or explain why it cannot be cancelled.
11. If a requirement cannot be completed safely in this repository, document it as blocked and keep it disabled. Do not simulate it.
12. Do not release until every mandatory release gate in Section 12 passes.

---

## 3. Phase 0 — Reconfirm repository baseline

Create or update `docs/implementation/PRODUCTION_BASELINE_AUDIT.md` with:

- repository URL, branch, exact commit SHA, clean/dirty state;
- package version and app build metadata/version code;
- package manager and lockfile status;
- all package scripts;
- full source tree and route-to-screen map;
- all capability registry entries and their implementation owners;
- all tests and test runner configuration;
- browser support targets;
- storage databases, schema versions, migration logic, quotas, and deletion paths;
- worker architecture and any main-thread heavy processing;
- bundle output and largest chunks;
- security boundaries and content security policy;
- supported formats and measured limits;
- current known bugs and unresolved TODO/FIXME markers.

Reconcile the audit with the actual current branch. Earlier observations are not authoritative if the repository has since changed.

### Required capability status values

Use a controlled status vocabulary:
- `READY_TESTED`: end-to-end or integration tested on the stated supported platform.
- `IMPLEMENTED_LIMITED`: works only for a documented subset.
- `PARTIAL`: some real functionality exists but workflow is incomplete.
- `UI_ONLY`: presentation exists without a working engine.
- `BLOCKED_BY_PLATFORM`: not possible in the current browser/runtime.
- `DISABLED_SECURITY`: intentionally disabled for safety.
- `NOT_IMPLEMENTED`: no implementation exists.

Every status must include platform, requirements, limitations, and test evidence. Remove ambiguous `READY` labels.

---

## 4. Phase 1 — Build, type safety, tests, and CI

### 4.1 Reproducible installation

- Identify the package manager actually used by the repository.
- Commit its supported lockfile (`package-lock.json`, `pnpm-lock.yaml`, or `yarn.lock` as appropriate).
- Pin the package manager version through the repository's normal mechanism if feasible.
- Verify a clean install from an empty dependency directory.
- Do not commit `node_modules`, build output, local caches, or secrets.

### 4.2 Package scripts

Add or correct scripts to match the real tooling, for example:
- `typecheck`
- `lint`
- `test`
- `test:watch` (developer convenience)
- `test:coverage`
- `build`
- `preview`
- `check` (runs mandatory local gates)

Use the test framework already present if suitable. If none exists, select and configure one compatible with the current Vite/TypeScript setup. Do not add a script that simply exits successfully or skips tests.

### 4.3 Test compilation

Tests must be typechecked. Configure separate app and test TypeScript projects if necessary. Ensure the production build does not accidentally bundle test fixtures or test-only libraries.

### 4.4 CI workflow

Add a GitHub Actions workflow triggered on pull requests and pushes to the release branch. It must:
1. use a supported Node LTS version;
2. install from the lockfile with a frozen/clean install;
3. run typecheck;
4. run lint;
5. run unit and integration tests;
6. run production build;
7. upload test/build artifacts only when useful and safe.

Do not add secrets for a static browser build unless actually required. CI must fail on any required gate failure. Do not use `continue-on-error` to hide failures.

### 4.5 Coverage

Set meaningful coverage thresholds only after measuring the current baseline. Prioritize high-risk parser, archive, storage, revision, and security-boundary code. Do not inflate coverage with trivial tests.

---

## 5. Phase 2 — APK import and parser reliability

Audit and harden the existing import pipeline.

### Archive protections

Verify:
- file-size and entry-count ceilings;
- total uncompressed size and expansion-ratio ceilings;
- path traversal and absolute path rejection;
- duplicate normalized path handling;
- nested archive depth limits;
- malformed/truncated ZIP handling;
- CRC/decompression failures;
- suspicious file names and NUL bytes;
- cancellation and cleanup on partial extraction.

Use streaming or bounded processing where practical. Never extract outside the project sandbox. Never trust file extensions alone.

### APK/APKS/XAPK validation

Verify:
- base APK presence where required;
- split package-name and version consistency;
- duplicate split detection;
- unsupported container behavior;
- malformed manifest handling;
- stable SHA-256 calculation;
- clear warnings for incomplete or unsupported packages.

### Parser safety

For manifest, binary XML, ARSC, DEX, ELF, and SQLite:
- validate every offset, index, length, and count before reading;
- cap allocations and recursion;
- handle unknown versions and malformed input without crashing the application;
- return structured errors, not raw exceptions;
- keep the original bytes unchanged;
- preserve parser warnings in the project record.

### Required fixture matrix

Create or obtain fixtures with clear licensing/provenance:
- valid minimal APK;
- multidex APK;
- split APK set;
- XAPK;
- malformed and truncated archives;
- traversal attempt;
- duplicate normalized paths;
- high expansion-ratio archive;
- malformed binary manifest and ARSC;
- DEX with payload instructions and invalid indexes;
- obfuscated DEX;
- ELF variants, including stripped symbols;
- SQLite database with unusual schema;
- large but permitted assets.

For each fixture, assert expected result, error behavior, and no project corruption. Do not commit copyrighted APKs without permission; generate synthetic fixtures where possible.

---

## 6. Phase 3 — Background processing and large-project performance

The previously inspected project indicated heavy operations may still run on the main thread. Confirm this against the current source.

### Required changes

- Move CPU-heavy extraction, parsing, indexing, and supported decoding into Web Workers where appropriate.
- Use bounded job queues and concurrency limits.
- Add cancellation tokens and progress stages.
- Avoid unnecessary copies of large `ArrayBuffer` objects; use transferable buffers when ownership allows.
- Recover from worker exceptions and worker termination.
- Persist resumable checkpoints only when they are bound to source hash and engine version.
- Reject stale/corrupt checkpoints.
- Virtualize large file trees and result lists.
- Load large artifacts and code views lazily.
- Keep search incremental and cancellable.

### Performance measurements

Measure on documented hardware/browser configurations:
- import time for each fixture size;
- extraction throughput;
- peak memory where measurable;
- time to first usable project screen;
- DEX parse/index time;
- search latency;
- cancellation latency;
- UI responsiveness during analysis.

Do not invent a universal maximum APK size. Derive and document tested limits from actual measurements. If a file exceeds limits, reject it with a clear explanation rather than crashing or freezing.

---

## 7. Phase 4 — Local storage, privacy, and recovery

Inspect all IndexedDB databases and their lifecycle.

Required:
- versioned schema migrations;
- transaction-safe project creation and updates;
- quota-exceeded handling;
- storage unavailable/private browsing handling;
- partial import cleanup;
- crash/reload recovery;
- draft and revision integrity;
- project deletion across every related database and cache;
- explicit confirmation before destructive deletion;
- no orphaned records after project deletion;
- export/import backup only if implemented and validated.

Explain clearly that browser-local data can be removed by the browser or user and is not automatically cloud-backed-up.

Do not store authentication credentials, private signing keys, or unrelated sensitive user content in project records.

---

## 8. Phase 5 — Code Explorer, editor, preview, and reports

### Code Explorer

Verify:
- large tree virtualization;
- reliable symbol/string search;
- file/line/offset navigation;
- bookmarks and recent items;
- cross-reference provenance;
- correct empty, partial, error, and cancellation states.

### Safe editor

- Keep imported source immutable.
- Restrict editing to explicitly supported text formats.
- Validate before committing.
- Show a before/after diff.
- Keep append-only revision history.
- Use transactional multi-file commits.
- Recover drafts without applying them automatically.
- Detect stale revision conflicts.
- Make unsupported binary formats read-only.

### Reconstructed preview

- Label reconstructed UI as an approximation.
- Show unresolved resources and qualifier limitations.
- Never execute APK code to render a preview.
- Bound image dimensions, decoded pixels, and memory.
- Keep user-attached screenshots separate from reconstructed output.

### Reports

Provide a report export with:
- app/package metadata;
- artifact hashes;
- tool and parser versions;
- findings and evidence locations;
- warnings and unsupported areas;
- analysis timestamp;
- clear static-analysis disclaimer.

Offer JSON and a readable format such as HTML or Markdown only if each export is tested. Redact potentially sensitive values by default. Never include private keys or secrets.

---

## 9. Phase 6 — Security and privacy release hardening

Perform a focused threat model for:
- hostile archive input;
- parser memory exhaustion;
- path traversal;
- malicious filenames and content;
- stored/reflected XSS from imported content;
- unsafe Markdown/HTML rendering;
- unsafe SVG/image preview;
- Web Worker message validation;
- IndexedDB cross-project data leakage;
- accidental network transmission of APK data;
- dependency/supply-chain compromise;
- report export data leakage.

### Required controls

- Render imported text as text, not executable HTML.
- Sanitize any intentionally supported markup with a maintained, reviewed sanitizer.
- Do not inject untrusted SVG or HTML into privileged DOM contexts.
- Use a restrictive Content Security Policy compatible with the app.
- Validate worker messages and native bridge messages against schemas.
- Keep imported content isolated from privileged commands.
- Avoid `eval`, `new Function`, and dynamic script loading.
- Keep external network access off by default for analysis.
- Do not silently upload APKs, source code, logs, or reports.
- Make any optional external service use explicit and consent-based.
- Keep secrets out of logs, analytics, crash reports, and source control.
- Add a dependency audit and review licenses for newly added packages.

Document the threat model and mitigations in `docs/SECURITY_MODEL.md`.

---

## 10. Phase 7 — Capability truthfulness and product UX

Review every screen, navigation item, toolbar action, menu, and capability badge.

For each feature:
- connect the UI to a real service;
- show disabled reason if unavailable;
- display platform requirements;
- display progress and cancellation for long jobs;
- provide meaningful errors and recovery actions;
- remove dead controls and fake sample data from production;
- label sample/demo content unmistakably;
- ensure no placeholder result can be mistaken for an actual APK finding.

### Browser-only product boundaries

The production browser build must not imply it can:
- install arbitrary packages;
- launch imported APKs;
- read all installed applications;
- access device-wide logs;
- perform privileged method hooks;
- access root;
- use Android Keystore;
- persist SAF folder grants.

If a native companion is built later, it must be a separate audited release target with its own permissions, tests, privacy disclosures, and distribution requirements.

---

## 11. Phase 8 — Native integration and rebuild/signing: separate release tracks

These capabilities should not be falsely marked as part of the browser production release.

### Native Android integration

A native host requires a real Android project, Kotlin implementation, Gradle build, manifest, permission review, device tests, signing configuration, and release pipeline. A TypeScript bridge contract alone is not a native implementation.

If native work is started:
- use SAF and least privilege;
- avoid broad package visibility and all-files access unless specifically justified and policy-approved;
- restrict any WebView bridge to a trusted origin and strict command allowlist;
- never expose arbitrary shell or filesystem commands;
- test on emulator and physical device;
- keep device-only capabilities disabled in browser mode.

### APK rebuild/signing

A rebuild engine needs a real supported toolchain and end-to-end tests. Evaluate tool licensing and provenance before bundling or invoking tools. If a separate worker/backend is required, isolate it and enforce quotas.

Signing keys must remain under user control:
- never transmit private signing keys to a server;
- never log key material or passwords;
- distinguish debug and release signing;
- verify signatures and output hashes;
- explain that a changed signing identity may prevent updates to an existing installation.

Do not ship a rebuild/signing capability until a fixture APK has been modified, rebuilt, signed, and independently verified end to end.

---

## 12. Mandatory production release gates

All gates below are required for the browser-based production release.

### Gate A — Repository integrity
- [ ] Release branch created from the intended current `main` commit.
- [ ] Working tree and commit SHA recorded.
- [ ] Lockfile committed and clean install reproduced.
- [ ] No secrets, test credentials, signing keys, or local build artifacts committed.

### Gate B — Engineering quality
- [ ] Typecheck passes, including tests.
- [ ] Lint passes.
- [ ] Unit tests pass.
- [ ] Integration tests pass.
- [ ] Browser end-to-end smoke tests pass.
- [ ] Production build passes.
- [ ] CI reproduces the same checks on a clean runner.

### Gate C — Security and data integrity
- [ ] Malformed archive tests pass.
- [ ] Traversal and expansion-bomb tests pass.
- [ ] Parser bounds tests pass.
- [ ] Untrusted content cannot execute in privileged UI.
- [ ] No unexpected upload/network transmission of imported artifacts.
- [ ] Project deletion removes related local data.
- [ ] Quota and interrupted-import recovery tests pass.
- [ ] Dependency and license review completed.

### Gate D — Product behavior
- [ ] Every visible production control performs its advertised action.
- [ ] No fake or placeholder findings appear as real analysis.
- [ ] Capability registry matches tested behavior.
- [ ] Browser-only limitations are visible and accurate.
- [ ] Empty, error, partial, loading, and cancellation states work.
- [ ] Keyboard navigation and basic accessibility smoke tests pass.

### Gate E — Release verification
- [ ] Clean production build deployed to a staging URL.
- [ ] Tested on at least two supported browser engines or clearly documented browser support is narrowed.
- [ ] Tested on a real Android mobile browser if mobile use is advertised.
- [ ] Tested on desktop if desktop use is advertised.
- [ ] Upgrade and fresh-start flows verified.
- [ ] Release notes and known limitations published.
- [ ] Rollback procedure documented.
- [ ] Final release commit/tag points to the tested source.

A failed or skipped mandatory gate means **DO NOT RELEASE**. Record blockers and keep the build in preview/beta.

---

## 13. Release versioning

Do not assume the next version number. Inspect the current package version and any app build metadata immediately before release.

- Increment patch for fixes only.
- Increment minor for backward-compatible features.
- Increment major for incompatible changes.
- Keep package version, visible app version, build metadata, and release tag consistent.
- If a native Android target exists, manage `versionCode` independently and monotonically.
- Do not publish a debug build as stable.

---

## 14. Required deliverables

The implementation agent must provide:

1. `docs/implementation/PRODUCTION_BASELINE_AUDIT.md`
2. `docs/SECURITY_MODEL.md`
3. `docs/RELEASE_CHECKLIST.md`
4. Updated capability registry with evidence and limitations
5. Automated tests and fixtures with documented provenance
6. CI workflow
7. Lockfile and reproducible build instructions
8. Release notes and known limitations
9. Production build artifact or deployment reference, if the environment supports it
10. A final delivery report using the template below

### Final delivery report template

```text
REA Production Readiness Report

Repository:
Branch:
Baseline commit:
Final commit:
Package version:
Release tag:
Deployment target:

BUILD
- Clean install:
- Typecheck:
- Lint:
- Unit tests:
- Integration tests:
- E2E tests:
- Production build:
- CI run URL:

SECURITY
- Archive adversarial tests:
- Parser bounds tests:
- XSS/untrusted content tests:
- Storage isolation/deletion:
- Dependency/license audit:
- Network/data transmission review:

FEATURE STATUS
- APK/APKS/XAPK intake:
- Manifest/resources:
- DEX/Smali:
- Code Explorer:
- Static call graph:
- Editor/revisions:
- Reconstructed preview:
- SQLite/ELF/network static analysis:
- Report export:
- APK rebuild/signing:
- Native Android integration:
- Runtime instrumentation:

PERFORMANCE
- Fixture sizes and hardware/browser:
- Import/extraction timings:
- Peak memory:
- DEX/index timings:
- Cancellation results:

KNOWN LIMITATIONS:
UNRESOLVED BUGS:
MANUAL TESTS:
ROLLBACK PLAN:
RELEASE DECISION: GO / NO-GO
```

The report must include actual logs or links to CI runs. Do not fill missing results with assumptions.

---

## 15. Final instruction

The goal is a stable, honest, secure production release—not the largest feature list. First make the existing browser static-analysis workflow dependable. Keep native Android features, live runtime instrumentation, and APK rebuilding as separately gated tracks until their complete implementations are verified.

**Release decision must be `NO-GO` until every mandatory gate in Section 12 has evidence.**

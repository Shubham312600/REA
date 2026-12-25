# Baseline Audit — REA APK Inspector Studio

**Audit Date:** 2026-12-25 (UTC)  
**Target Repository:** `Shubham312600/REA` (rewritten in this workspace as a React + Vite + TypeScript SPA)  
**Document Purpose:** Phase 0/1 baseline audit required by Section 4 of `00_MASTER_IMPLEMENTATION_PLAN_3611b3ad.md`.

> Every statement in this audit was verified directly against the current workspace files and executed commands. Capabilities are not marked `implemented-and-tested` solely because the capability registry labels them `READY`.

---

## 1. Repository, Git, Package & Lockfile State

- **Git Commit SHA:** *Unavailable* (`git status` returns `fatal: not a git repository (or any of the parent directories): .git`).
- **Branch / Dirty Files:** *Unavailable* (no `.git` directory exists in this workspace).
- **Package Name:** `apk-inspector-studio` (`"private": true`, `"type": "module"`).
- **Package Version (at audit entry):** `1.14.0` (`APP_BUILD_INFO.versionName = '1.14'`, `versionCode = 15`). Note: Master Plan references an earlier observed version `1.13.0`; this workspace is already at `1.14.0` following Parts 15 and 16.
- **Package Scripts:**
  - `dev`: `vite --host 0.0.0.0 --port 3000`
  - `build`: `tsc --noEmit && vite build`
  - `preview`: `vite preview --host 0.0.0.0 --port 3000`
  - `lint`: `tsc --noEmit`
  - *Note:* No `test` script is defined in `package.json`; automated tests are executed via `npx --yes tsx --test`.
- **Lockfile:** `bun.lock` (`40,656` bytes). No `package-lock.json` or `pnpm-lock.yaml` exists, so `npm audit --omit=dev` fails with `ENOLOCK`.
- **TypeScript Config (`tsconfig.json`):** `target: ES2022`, `strict: true`, `noEmit: true`, `include: ["src"]`, `exclude: ["src/**/*.test.ts"]` (meaning `tsc --noEmit` / `npm run lint` does **not** typecheck test files).
- **Existing Documentation (`docs/`):**
  - `APK_EXTRACTION_ENGINE.md`
  - `APK_IMPORT_AND_VALIDATION.md`
  - `ARCHITECTURE.md`
  - `DECOMPILER_ENGINE_REPORT.md`
  - `DEVELOPMENT.md`
  - `SECURITY.md`
  - `UI_AND_DASHBOARD.md`

---

## 2. Source Tree & Application Entry Points

- **HTML Entry:** `/index.html` → `/src/main.tsx` → `/src/App.tsx` (wrapped in `AppStateContext`).
- **Build / Dev Config:** `/vite.config.ts` (React plugin + `@tailwindcss/vite`, port `3000`, `allowedHosts: true`).
- **Total Source Files:** `48` files under `src/` (`26,281` total lines including tests at audit entry):
  - **Core (`src/core/`):** `models.ts` (1,542 lines), `storage.ts` (368), `editorStorage.ts` (296), `security.ts` (244), `capabilities.ts` (180), `liveUpdateStorage.ts` (133), `advancedStorage.ts` (116), `logger.ts` (88), `format.ts` (55).
  - **Engines (`src/engines/`):** `editorEngine.ts` (1,758), `advancedInspectionEngine.ts` (1,354), `liveUpdateEngine.ts` (1,296), `callGraphEngine.ts` (1,216), `decompilerEngine.ts` (926), `apkEngine.ts` (634), `elfInspectorEngine.ts` (567), `binaryXmlDecoder.ts` (466), `previewEngine.ts` (405), `explorerEngine.ts` (347), `callGraphLayoutWorker.ts` (14).
  - **State (`src/state/`):** `AppStateContext.tsx` (463).
  - **Components (`src/components/`):** `WorkstationUI.tsx` (549), `RuntimeTimelineView.tsx` (462), `CallGraphCanvas.tsx` (372), `DiffViewer.tsx` (232).
  - **Screens (`src/screens/`):** 17 screen modules (`CodeEditorScreen.tsx` 1,795 lines down to `HistoryScreen.tsx` 167 lines).
  - **Tests (`src/engines/*.test.ts`):** `advancedInspectionEngine.test.ts` (506), `callGraphEngine.test.ts` (476), `editorEngine.test.ts` (461), `liveUpdateEngine.test.ts` (336), `integrationPart16.test.ts` (219).

---

## 3. Route-to-Screen Map & Feature Ownership

All routing is client-side state (`AppRoute` union in `src/state/AppStateContext.tsx`), rendered in `src/App.tsx`:

| Route Name | Screen Component | Top-Level Nav | Primary Engine(s) |
|---|---|---|---|
| `home` | `HomeScreen.tsx` | Yes (Home) | `capabilities.ts`, `storage.ts` |
| `projects` | `ProjectsScreen.tsx` | Yes (Projects) | `storage.ts` |
| `workspace` | `WorkspaceScreen.tsx` | Yes (Workspace) | `storage.ts`, `capabilities.ts` |
| `history` | `HistoryScreen.tsx` | Yes (History) | `storage.ts` |
| `settings` | `SettingsScreen.tsx` | Yes (Settings) | `security.ts`, `capabilities.ts`, `storage.ts` |
| `diagnostics` | `DiagnosticsScreen.tsx` | No | `logger.ts`, `storage.ts` |
| `import` | `ImportScreen.tsx` | No | `apkEngine.ts`, `binaryXmlDecoder.ts`, `security.ts` |
| `project_detail` | `ProjectDetailScreen.tsx` | No | `apkEngine.ts`, `storage.ts` |
| `decompiler` | `DecompilerScreen.tsx` | No | `decompilerEngine.ts`, `binaryXmlDecoder.ts` |
| `explorer` | `CodeExplorerScreen.tsx` | No | `explorerEngine.ts`, `storage.ts` |
| `preview` | `ReconstructedPreviewScreen.tsx` | No | `previewEngine.ts`, `liveUpdateEngine.ts` |
| `actual_preview` | `ActualPreviewScreen.tsx` | No | `previewEngine.ts` (compat report + user screenshots) |
| `runtime_monitor` | `RuntimeMonitorScreen.tsx` | No | `logger.ts`, `storage.ts` |
| `call_graph` | `CallGraphScreen.tsx` | No | `callGraphEngine.ts`, `callGraphLayoutWorker.ts` |
| `editor` | `CodeEditorScreen.tsx` | No | `editorEngine.ts`, `editorStorage.ts` |
| `live_update` | `LiveUpdateScreen.tsx` | No | `liveUpdateEngine.ts`, `liveUpdateStorage.ts`, `editorEngine.ts` |
| `advanced_tools` | `AdvancedToolsScreen.tsx` | No | `advancedInspectionEngine.ts`, `elfInspectorEngine.ts`, `advancedStorage.ts` |

---

## 4. Engine & Module Dependency Map

- `models.ts` — shared TypeScript interfaces/unions (leaf dependency).
- `security.ts` → `models.ts` (policy constants, limits presets, path/size/compression validators, Web Crypto SHA-256).
- `logger.ts` → `models.ts` (redaction + diagnostic log helpers).
- `binaryXmlDecoder.ts` → `models.ts`, `security.ts`.
- `apkEngine.ts` → `models.ts`, `security.ts`, `binaryXmlDecoder.ts`, `storage.ts`, `fflate`.
- `decompilerEngine.ts` → `models.ts`, `security.ts`, `storage.ts`, `binaryXmlDecoder.ts`.
- `explorerEngine.ts` → `models.ts` (pure, zero storage coupling).
- `previewEngine.ts` → `models.ts`, `format.ts`.
- `callGraphEngine.ts` → `models.ts`, `logger.ts` (pure; consumed by `callGraphLayoutWorker.ts`).
- `editorEngine.ts` → `models.ts`, `security.ts`.
- `liveUpdateEngine.ts` → `models.ts`, `editorEngine.ts`.
- `elfInspectorEngine.ts` → `models.ts` (pure).
- `advancedInspectionEngine.ts` → `models.ts`, `security.ts`, `advancedStorage.ts`, `elfInspectorEngine.ts`.
- `storage.ts` → `models.ts`, `security.ts`, `editorStorage.ts`, `liveUpdateStorage.ts`, `advancedStorage.ts` (cascade deletion across all 4 IndexedDB databases).

---

## 5. Capability Registry & Evidence-Based Classification

In `src/core/capabilities.ts`, most `READY` flags are **static declarations** rather than runtime feature probes or test-coverage gates (only `cap_private_storage` probes `indexedDB` and `cap_apk_import` probes `crypto.subtle`). Below is the honest baseline classification using the Master Plan taxonomy:

| Capability ID | Registry Status | Audited Classification | Evidence / Gap |
|---|---|---|---|
| `cap_saf` | `READY` | `partial` | Uses standard `<input type="file">`; read-only browser picker, no File System Access streaming handle or Android SAF. |
| `cap_private_storage` | `READY` (probes `indexedDB`) | `implemented-not-adequately-tested` | 4 isolated IndexedDB DBs with cascade delete added in Part 16; no automated IndexedDB integration/quota-exhaustion tests run in Node. |
| `cap_apk_import` | `READY` (probes `crypto.subtle`) | `implemented-not-adequately-tested` | Path/size/ratio validators tested in `integrationPart16.test.ts`; `runApkImport` and `classifyArchiveEntry` had zero unit tests at audit entry. |
| `cap_extraction_engine` | `READY` (hardcoded) | `implemented-not-adequately-tested` | `runArtifactExtraction` had zero unit tests at audit entry; runs on main thread. |
| `cap_decompiler_engine` | `READY` (hardcoded) | `implemented-not-adequately-tested` | `parseDexFile`, `parseProguardMapping`, `parseResourceTable`, `decodeBinaryXmlToString` had zero unit tests at audit entry. |
| `cap_code_explorer` | `READY` (hardcoded) | `implemented-not-adequately-tested` | `buildPackageTree`, `buildSearchIndex`, `validateSafeRegex`, `executeIndexedSearch`, `tokenizeCodeLine` had zero unit tests at audit entry. |
| `cap_call_graph_timeline` | `READY` (hardcoded) | `implemented-and-tested` | `callGraphEngine.test.ts` (7/7 passing) covers static resolution, runtime correlation, timeline ordering, layout capping, and redaction. |
| `cap_code_editor` | `READY` (hardcoded) | `implemented-and-tested` | `editorEngine.test.ts` (7/7 passing) covers capability matrix, XML/JSON/Smali validation, diff/undo/redo, atomic commit/rollback, drafts, and impact events. |
| `cap_live_update_engine` | `READY` (hardcoded) | `implemented-and-tested` | `liveUpdateEngine.test.ts` (5/5 passing) covers preview refresh, debug reload rules, `REBUILD_REQUIRED` guard, rollback, cancellation, and recovery. |
| `cap_advanced_inspection` | `READY` (hardcoded) | `implemented-and-tested` | `advancedInspectionEngine.test.ts` (6/6 passing) covers ELF32/64, malformed ELF bounds, network split/pinning, SQLite schema/redaction, permissions, and fail-closed root adapter. |
| `cap_static_engine` | `READY` (hardcoded) | `implemented-not-adequately-tested` | `previewEngine.ts` (`discoverPreviewScreens`, `compileLayoutToIr`, `buildCompatibilityReport`) had zero unit tests at audit entry; requires `DOMParser`. |
| `cap_runtime_instrumentation` | `READY` (hardcoded) | `partial` | Capability-gated self-test probe & redaction exist; real external Android app hooking/monitoring is blocked in browser. |
| `cap_rebuild_sign_pipeline` | `UNAVAILABLE` | `unavailable` | Part 14 (APK reassembly, explicit signing profile management, consent-first `PackageInstaller`) is deferred and not implemented. |
| `cap_actual_preview` | `UNAVAILABLE` | `blocked-by-platform` | Native `PackageInstaller` / `MediaProjection` are impossible in a browser sandbox; only static compat checks + manual screenshots are active. |
| `cap_runtime_isolation` | `ISOLATED` | `implemented-and-tested` | `SECURITY_POLICY` flags verified immutable in `integrationPart16.test.ts`; no `eval`/`new Function`/auto-install found. |
| `cap_optional_root` | `NOT_REQUIRED` | `blocked-by-platform` | Fail-closed disabled adapter verified in `advancedInspectionEngine.test.ts`; root never used or available in browser. |

---

## 6. Tests & Actual Coverage (at Audit Entry)

- **Baseline Test Command:** `npx --yes tsx --test src/engines/callGraphEngine.test.ts src/engines/editorEngine.test.ts src/engines/liveUpdateEngine.test.ts src/engines/advancedInspectionEngine.test.ts src/engines/integrationPart16.test.ts`
- **Baseline Result:** **30/30 passing, 0 failing** (`1.12s`).
- **Critical Untested Paths Identified at Audit Entry:**
  1. `src/engines/apkEngine.ts` — `classifyArchiveEntry`, `runApkImport`, `runArtifactExtraction` (0 tests).
  2. `src/engines/binaryXmlDecoder.ts` — `isBinaryXml`, `decodeStringPool`, `decodeBinaryXmlToString`, `parseStructuredManifest`, `readApkSigningInfo` (0 tests). *(Hostile `attrSize = 0` amplification bug discovered during this audit!)*
  3. `src/engines/decompilerEngine.ts` — `parseProguardMapping`, `parseDexFile`, `parseResourceTable`, `runDecompilation` (0 tests).
  4. `src/engines/explorerEngine.ts` — `buildPackageTree`, `buildSearchIndex`, `validateSafeRegex`, `executeIndexedSearch`, `tokenizeCodeLine` (0 tests).
  5. `src/engines/previewEngine.ts` — `discoverPreviewScreens`, `compileLayoutToIr`, `buildCompatibilityReport` (0 tests).
  6. Browser IndexedDB adapters (`storage.ts`, `editorStorage.ts`, `liveUpdateStorage.ts`, `advancedStorage.ts`) — no automated integration tests against `fake-indexeddb` or Playwright persistence round-trips.
  7. React screen error boundaries, cancellation mid-import/decompile, and quota-exceeded recovery paths.

---

## 7. Storage Model, IndexedDB Schema & Recovery

All persistence is browser-local and partitioned into **4 isolated IndexedDB databases** (`v1` each) plus `localStorage` metadata:

| Database Name | Version | Object Stores | Key Pattern | Recovery / Cascade |
|---|---|---|---|---|
| `apk_inspector_studio_db` | `1` | `project_blobs`, `extractions`, `extracted_entries`, `decompiler_data`, `actual_screenshots`, `runtime_events` | `projectId` or `${projectId}::${path}` | `deleteProjectWorkingData` keeps blobs; `deleteProjectCompletely` and `clearAllLocalData` cascade across all 4 DBs (Part 16 fix). |
| `apk_inspector_editor_db` | `1` | `working_revisions`, `working_drafts`, `change_events`, `original_hashes` | `${projectId}::${id}` | Crash-recoverable drafts; atomic multi-store `readwrite` transaction for commits. |
| `apk_inspector_live_update_db` | `1` | `update_transactions`, `preview_sync_state` | `${projectId}::${txId}` / `projectId` | Records pre/post hashes, rollback outcomes, and sync state. |
| `apk_inspector_advanced_db` | `1` | `advanced_snapshots`, `advanced_privacy_settings` | `projectId` | Isolated snapshot storage; defaults root adapter disabled and collection paused. |

- **`localStorage` Keys (`src/core/storage.ts`):** `settings`, `projects`, `jobs`, `activity`, `logs` (capped at 500), `crash`, `selectedProjectId`, `explorerStates`, `mappings`, `runtimeSessions`.
- **Quota Handling:** `SettingsScreen` estimates browser storage quota (fallback display `10.00 GB` free when StorageManager API unavailable); no automatic eviction policy yet for approaching quota.

---

## 8. Worker Usage & Main-Thread Heavy Operations

- **Existing Web Worker (1 total):** `src/engines/callGraphLayoutWorker.ts` (invoked from `src/screens/CallGraphScreen.tsx:210`) runs `computeDeterministicLayout`.
- **Main-Thread Heavy Operations (Phase 7 optimization targets):**
  - `fflate` ZIP scanning & decompression (`apkEngine.ts`).
  - Web Crypto SHA-256 hashing over full APK buffers (`security.ts`).
  - DEX binary parsing, Smali disassembly, and `resources.arsc` decoding (`decompilerEngine.ts`).
  - Search index construction and regex search (`explorerEngine.ts`).
  - ELF binary parsing and SQLite header/schema scanning (`elfInspectorEngine.ts`, `advancedInspectionEngine.ts`).
  - Bundle size warning: `dist/assets/index-*.js` is `1,220.67 kB` minified (`295.36 kB` gzip) with no route-level `React.lazy` splitting.

---

## 9. Supported File Formats & Security Limits

- **Supported Container Extensions:** `.apk` (`APK`), `.apks` (`APKS`), `.xapk` (`XAPK`). Unrecognized extensions classify as `UNKNOWN`.
- **Security Limit Presets (`src/core/security.ts`):**
  - **Conservative:** 100 MB APK, 10,000 entries, 512 MB extracted, 64 MB single entry, 50:1 compression cap, 512 char path, 32 depth.
  - **Standard (default):** 250 MB APK, 25,000 entries, 1 GB extracted, 128 MB single entry, 100:1 compression cap, 512 char path, 32 depth.
  - **Workstation:** 512 MB APK, 60,000 entries, 2 GB extracted, 256 MB single entry, 150:1 compression cap, 512 char path, 32 depth.
- **Compression Bomb Floor:** `minCompressionRatioCheckBytes = 64 KiB`.
- **Free Storage Buffer:** `minFreeStorageBufferBytes = 32 MiB`.

---

## 10. Browser Limitations & Native/Backend Components

- **Native Android Code Present:** **None** (zero Kotlin/Java/Gradle files remain in this web workspace).
- **Backend / Worker Service Present:** **None** (pure client-side Vite SPA; no Express/JVM/JADX/Apktool backend).
- **Hard Platform Blockers in Browser:**
  - Android `PackageInstaller` install/uninstall/launch workflows.
  - `MediaProjection` screen capture (manual screenshot attach only).
  - Live system logcat / `PACKAGE_USAGE_STATS` / socket packet capture.
  - Full APK rebuilding, `zipalign`, and `apksigner` v2/v3 signing pipeline without an isolated JVM/Android service.

---

## 11. Dependency, License & Security Audit

| Package | Manifest Range | Installed Version | License | Role |
|---|---|---|---|---|
| `fflate` | `^0.8.2` | `0.8.4` | MIT | ZIP archive reading/extraction |
| `lucide-react` | `^0.511.0` | `0.511.0` | ISC | Icon set |
| `react` | `^19.1.0` | `19.3.1` | MIT | UI runtime |
| `react-dom` | `^19.1.0` | `19.3.1` | MIT | DOM renderer |
| `tailwindcss` | `^4.1.7` | `4.3.5` | MIT | Styling (devDep) |
| `@tailwindcss/vite` | `^4.1.7` | `4.3.5` | MIT | Vite Tailwind plugin (devDep) |
| `vite` | `^6.3.5` | `6.4.6` | MIT | Bundler/dev server (devDep) |
| `typescript` | `^5.8.3` | `5.9.3` | Apache-2.0 | Compiler/typechecker (devDep) |
| `@vitejs/plugin-react` | `^4.5.0` | `4.7.0` | MIT | React Vite plugin (devDep) |

- **Automated Vulnerability Audit:** Blocked because repository uses `bun.lock` rather than `package-lock.json` (`npm audit` exits `ENOLOCK`). No copyleft (GPL/AGPL) dependencies are present.
- **Static Security Review Findings:**
  - Zero uses of `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `eval`, `new Function`, `window.alert`/`open`/`confirm`, or hardcoded secrets.
  - **Finding 1 (Fixed in `1.14.1`):** `src/engines/binaryXmlDecoder.ts` `decodeBinaryXmlToString` did not guard `attrSize < 20`, allowing a crafted binary XML with `attrSize = 0` and `attrCount = 65535` to repeat 65,535 attribute reads at the same offset.
  - **Finding 2 (Fixed in `1.14.1`):** `src/engines/explorerEngine.ts` `validateSafeRegex` did not reject large bounded quantifiers (e.g. `{1,10000}` / `{1000}`) or nested quantifiers inside `{...}` outer repeats.

---

## 12. Reproducible Baseline Build & Test Results

- **Baseline Typecheck/Lint:** `npm run lint` (`tsc --noEmit`) → **0 errors**.
- **Baseline Production Build:** `npm run build` (`tsc --noEmit && vite build`) → **Succeeded** (`5.71s`, `dist/assets/index-Du8iNYb_.js` `1,220.67 kB`).
- **Baseline Tests:** `npx --yes tsx --test src/engines/*.test.ts` → **30/30 passed, 0 failed**.
- **Browser Smoke (Headless Chromium):** Desktop `1440×900` + Mobile `390×844`, `0` console errors, `0` warnings, `0` horizontal overflow on Settings.

---

## 13. Recommended Next Phases (Ordered)

1. **Phase 1 (Complete in `1.14.1`):** Fixed `binaryXmlDecoder.ts` `attrSize` guard, hardened `validateSafeRegex`, and added `coreBaseline.test.ts` regression tests.
2. **Phase 2 (Complete in `1.15.0`):** Added ZIP magic verification, duplicate normalized path rejection, nested split safety auditing & package consistency checks, extended declared manifest metadata, Dalvik switch/array payload skipping, DEX table bounds warnings, Smali disassembly provenance header, and `buildCrossArtifactIndex`.
3. **Phase 3:** Move `apkEngine` extraction/hashing and `decompilerEngine` parsing into Web Workers with true `AbortSignal` cancellation and progress streams; add `previewEngine` DOM tests.
4. **Phase 4:** Add IndexedDB persistence & quota-recovery integration tests plus route-level `React.lazy` code splitting to reduce main JS chunk below `500 kB`.
5. **Phase 5:** Introduce an explicit, optional isolated JVM/CLI worker boundary for `Part 14` (APK rebuild/sign/verify) only when a backend/native execution environment is provisioned.

---

## 14. Core Intake & Static Analysis Pipeline Diagram

```text
User File Picker (read-only <input type="file">)
        │
        ▼
[1] Size & Extension Gate (.apk | .apks | .xapk)  ──► reject UNSUPPORTED_FORMAT / RESOURCE_LIMIT_EXCEEDED
        │
        ▼
[2] ZIP Magic Check (PK\x03\x04 | 0506 | 0708)     ──► reject CORRUPT_ARCHIVE (extension/MIME spoof)
        │
        ▼
[3] Web Crypto SHA-256 Digest (immutable source hash)
        │
        ▼
[4] Archive Safety Audit (outer + nested splits max depth 1)
    • entry count, single-entry & total extracted caps
    • path traversal, absolute, backslash, NUL, depth checks
    • duplicate normalized path rejection & case-collision warning
    • compression expansion ratio cap (> 64 KiB floor)
    • base/split package consistency check
        │
        ▼
[5] Persist Read-Only Source Blob → IndexedDB (apk_inspector_studio_db.project_blobs)
        │
        ▼
[6] Incremental Artifact Extraction (bounded payload storage ≤ 8 MiB/entry, ≤ 600 payloads)
    ├── AndroidManifest.xml ──► binaryXmlDecoder.ts (facts + warnings; attrSize ≥ 20 guard)
    ├── resources.arsc      ──► parseResourceTable()
    ├── classes*.dex        ──► parseDexFile() (table bounds warnings, payload-aware Smali disasm)
    ├── lib/**/*.so         ──► elfInspectorEngine.ts (static ELF32/64, never executed)
    └── res/layout/*.xml    ──► previewEngine.ts (static IR, no APK execution)
        │
        ▼
[7] Cross-Artifact Index (buildCrossArtifactIndex)
    • Manifest components ↔ DEX classes ↔ methods ↔ strings ↔ resources ↔ native libs ↔ assets
    • Every edge carries explicit provenance + confidence (DECLARED | STATIC_REFERENCE | HEURISTIC_LINK)
        │
        ▼
[8] Isolated Storage Partitions (never mutate original APK blob)
    • apk_inspector_studio_db      (source blob, extractions, decompiler data, traces)
    • apk_inspector_editor_db      (working-copy revisions, drafts, change events)
    • apk_inspector_live_update_db (update transactions, preview sync state)
    • apk_inspector_advanced_db    (inspection snapshots, privacy settings)
```


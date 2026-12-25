# Release Readiness & Performance Report — APK Inspector Studio (`1.20.0`)

**Date:** 2026-12-24  
**Version:** `1.20.0` (`versionCode: 23`, `applicationId: com.aistudio.apkinspector.vkmqtr`)  
**Git Commit SHA:** *N/A — no `.git` repository exists in this workspace.*  
**Execution Model:** Browser-only offline-first React SPA (no backend server, no native Android binary, no cloud sync).

---

## 1. Environment & Synthetic Performance Measurements

Measured on the container host (`node v22.24.0`, `linux/x64`, 4 vCPU, `4096 MB` RAM) using deterministic synthetic ZIP archives generated in-memory via `fflate`:

| Fixture | Entries | Compressed Size | Raw Size (approx.) | `unzipSync` | `auditArchiveEntries` | Process RSS | Result |
|---|---:|---:|---:|---:|---:|---:|---|
| Small | 13 | 4,845 B | ~12 KB | 4.45 ms | 2.13 ms | 173.5 MB | `ok: true` |
| Medium | 81 | 33,889 B | ~320 KB | 13.06 ms | 0.59 ms | 183.1 MB | `ok: true` |
| Large | 251 | 112,929 B | ~2.0 MB | 46.73 ms | 1.06 ms | 196.3 MB | `ok: true` |

Additional micro-benchmarks:
- **Log Redaction (`redactLogText`)**: 113,000 chars (1,000 lines, 3,000 secret matches) in **5.64 ms**.
- **Static Security Posture Engine (`evaluateStaticSecurityFindings`, missing-evidence path)**: **0.53 ms**.

> **Honest measurement caveat:** These figures measure Node-side pure-engine performance on synthetic fixtures. In-browser peak heap usage, IndexedDB read/write latency, and UI frame responsiveness during multi-DEX parsing vary by browser engine and hardware and must be profiled manually in Chromium DevTools on real large APKs (`50–250 MB`).

---

## 2. Background Processing, Storage & Reliability

- **Existing Web Worker:** `src/engines/callGraphLayoutWorker.ts` (`1.63 kB` bundled chunk) handles graph layout off the main thread. Other CPU-heavy parsing stages (`apkEngine`, `decompilerEngine`, `explorerEngine`) still execute on the main thread and remain a future worker-migration opportunity.
- **Checkpoint Integrity (`src/engines/reliabilityEngine.ts`):**
  - `createJobCheckpoint()` & `validateJobCheckpoint()` bind resumable checkpoints to `schemaVersion`, `inputSha256`, `engineVersion`, valid stage, bounded progress `[0, 1]`, and a SHA-256 `integrityHash`. Stale or tampered checkpoints are rejected instead of resumed.
  - `createBoundedJobQueue()` enforces a capped FIFO queue (`QUEUE_FULL`), `AbortSignal` cancellation, and idle/error recovery so a failed task never stalls queued work.
- **Storage & Recovery Hardening (`src/core/storage.ts`):**
  - Guards `typeof indexedDB === 'undefined'` cleanly.
  - Resets cached `dbPromise` on open failure, `onblocked`, or `onversionchange` so transient failures never poison subsequent calls.
  - Rejects on `tx.onabort` across all IndexedDB CRUD helpers.
  - `estimateStorageSummary()` reports `isWritable: typeof indexedDB !== 'undefined'` truthfully and labels storage explicitly as local-only (`IndexedDB / Local Browser Sandbox (local-only, no cloud sync)`).
  - `classifyStorageError()` provides actionable recovery guidance for `QuotaExceededError`, `SecurityError`/`InvalidStateError`, `AbortError`, `VersionError`, and unknown errors, always noting there is no cloud backup or sync.
- **Local-Only Observability:** `buildLocalDiagnosticBundle()` exports redacted logs, storage counts, build metadata, and capability states with `localOnly: true` and `telemetryEnabled: false`. No APK bytes, source code, credentials, or personal identifiers are included.

---

## 3. Automated Quality Gates & Exact Results

| Gate | Command / Tool | Status | Exact Result |
|---|---|---|---|
| Typecheck | `npm run typecheck` (`tsc --noEmit`) | PASS | Exit 0, 0 errors |
| Lint | `npm run lint` (`tsc --noEmit`) | PASS | Exit 0, 0 errors |
| Unit & Integration Tests | `npx --yes tsx --test <13 test files>` | PASS | **68/68 passed, 0 failed, 0 skipped** (`3.73 s`) |
| Production Build | `npm run build` (`tsc --noEmit && vite build`) | PASS | Exit 0, built in `6.89 s`, **0 `.map` files** |
| Browser Smoke & Responsive Check | `playwright-cli` headless Chromium on `http://localhost:3000` | PASS | Desktop `1440×900` (`overflowX: 0`), Mobile `390×844` (`mobileOverflowX: 0`), `hasMain/hasNav/hasH1: true`, **0 console errors, 0 warnings** |
| Dependency Vulnerability Audit | `npm audit` | **NOT RUN (no `package-lock.json`)** | Workspace uses `bun.lock` (`npm audit` returns `ENOLOCK`). |
| Multi-Browser Matrix (Firefox/Safari/Edge) | Manual / external CI | **NOT RUN** | Only headless Chromium is installed in this container. |

> **Note:** No standalone `test` script was added to `package.json` because `tsx` is not installed in `devDependencies` (tests run via `npx --yes tsx --test`).

### Production Bundle Output (`dist/assets/`, `sourcemap: false`)
- `index.html`: `1.02 kB` (`0.45 kB` gzip)
- `callGraphLayoutWorker-CZYzvf2S.js`: `1.63 kB`
- `zip-7Qrb_jNr.js`: `5.69 kB` (`2.85 kB` gzip)
- `react-Bp00lPu4.js`: `9.93 kB` (`3.13 kB` gzip)
- `index-HYdrXB7s.css`: `54.47 kB` (`10.00 kB` gzip)
- `icons-BHNkp0R0.js`: `56.14 kB` (`14.57 kB` gzip)
- `index-Bqv0kefM.js`: `1,151.65 kB` (`278.14 kB` gzip) — *Vite `> 500 kB` chunk warning remains because screen routes are statically imported.*

---

## 4. Dependency, License & Security Review

All direct dependencies use permissive licenses (verified from `node_modules/*/package.json`):
- **Runtime:** `fflate@0.8.4` (MIT), `lucide-react@0.511.0` (ISC), `react@19.3.1` (MIT), `react-dom@19.3.1` (MIT)
- **Dev:** `@tailwindcss/vite@4.3.5` (MIT), `@types/react@19.3.4` (MIT), `@types/react-dom@19.3.0` (MIT), `@vitejs/plugin-react@4.7.0` (MIT), `tailwindcss@4.3.5` (MIT), `typescript@5.9.3` (Apache-2.0), `vite@6.4.6` (MIT)

Static source scan across `src/` and `index.html`:
- Zero `dangerouslySetInnerHTML`, `eval(`, `new Function(`, `window.alert`, or `window.open`.
- Zero embedded private keys or real API keys (only synthetic test string `AIzaFakeKey123456` inside `runtimeEvidenceEngine.test.ts`).
- `sourcemap: false` configured explicitly in `vite.config.ts`.
- **CSP note:** No `<meta http-equiv="Content-Security-Policy">` header is embedded because hosting headers control final CSP; deploy with a strict CSP (`default-src 'self'`, `script-src 'self'`, `object-src 'none'`).

---

## 5. Changed Files in Release `1.20.0`

- `/package.json` — bumped `1.19.0` → `1.20.0`, added `typecheck` script.
- `/vite.config.ts` — explicit `build.sourcemap: false`, `target: 'es2022'`, vendor `manualChunks` (`react`, `icons`, `zip`).
- `/src/core/security.ts` — bumped `APP_BUILD_INFO` to `1.20.0` (`versionCode: 23`).
- `/src/engines/integrationPart16.test.ts` — aligned version assertions to `1.20.0` / `23`.
- `/src/core/storage.ts` — hardened IndexedDB lifecycle (`undefined` guard, promise reset on error/`onblocked`/`onversionchange`, `tx.onabort` handling, truthful `isWritable`, explicit local-only wording).
- `/src/engines/reliabilityEngine.ts` — checkpoint integrity validation, storage error classification, bounded cancellation-safe job queue, redacted local diagnostic bundle builder.
- `/src/engines/reliabilityEngine.test.ts` — unit tests for checkpoint validation, storage errors, queue recovery/cancellation, and diagnostic redaction.
- `/docs/implementation/RELEASE_READINESS_REPORT.md` — this report.

---

## 6. Test Matrix & Fixture Provenance

All automated test fixtures are synthetic and generated in-code (zero third-party copyrighted APKs or malware samples committed):
- Core/hostile archive/XML/regex guards (`coreBaseline.test.ts`, `coreAnalysisPart2.test.ts`)
- Search timeout/cancellation & stale-revision editor protection (`explorerEditorPart3.test.ts`, `editorEngine.test.ts`)
- Call graph, live update preview, advanced inspection (`callGraphEngine.test.ts`, `liveUpdateEngine.test.ts`, `advancedInspectionEngine.test.ts`)
- Rebuild preflight & secret hygiene (`rebuildPipelineEngine.test.ts`)
- Runtime log parsing, redaction & session diff (`runtimeEvidenceEngine.test.ts`)
- Native bridge allowlist & origin pinning (`nativeBridge.test.ts`)
- Static security findings, suppressions, build diff & redacted export (`securityPostureEngine.test.ts`)
- Checkpoints, storage failures, bounded queue & local diagnostics (`reliabilityEngine.test.ts`)
- End-to-end policy/redaction/immutability integration (`integrationPart16.test.ts`)

---

## 7. Release Notes & Known Limitations

**Supported in Browser-Only Build:**
- Read-only intake & structural validation of `.apk`, `.apks`, and `.xapk` archives (size/entry/path/ratio limits, duplicate-entry rejection, split package checks).
- Binary XML/ARSC decoding, pure-TS DEX/Smali disassembly, Java-like reconstruction, indexed search, isolated working-copy editor with revisions/rollback, static call graph, reconstructed preview, static ELF/SQLite/manifest inspection, bounded logcat/JSONL analysis, evidence-based static security indicators, and redacted diagnostic/report exports.

**Known Limitations / Unavailable in Browser:**
- Real APK rebuild, `zipalign`, `apksigner`, and `PackageInstaller` deployment remain **`UNAVAILABLE`** (require an isolated JVM/Android host).
- Live external app hooking, Frida/ptrace attachment, and device-wide traffic capture are blocked in the browser sandbox.
- Main-thread parsing for very large APKs (`> 100 MB`) and route-level code splitting for the `1.15 MB` main JS chunk are not yet implemented.
- Data is strictly local-only in browser storage (no cloud backup or sync).

---

## 8. Release Acceptance Checklist

- [x] Typecheck, lint, unit, and integration tests pass (`68/68`).
- [x] Production build succeeds with `sourcemap: false` and vendor chunk splitting.
- [x] Hostile archive, regex, XML, and path-traversal fixtures fail safely.
- [x] Cancellation, checkpoint integrity, and queue recovery tests pass.
- [x] No false capability claims (`cap_rebuild_sign_pipeline` and `cap_actual_preview` honestly marked `UNAVAILABLE`).
- [x] Browser/native separation and bridge allowlist verified.
- [x] No signing secrets or private keys committed, logged, or transmitted.
- [x] Chromium desktop/mobile responsive & landmark smoke test passed with 0 console errors/warnings.
- [x] Release notes list supported formats and known limitations.
- [ ] **Automated dependency vulnerability scan (`npm audit`)** — *skipped: workspace uses `bun.lock`, no `package-lock.json`.*
- [ ] **Cross-browser verification (Firefox, Safari, Edge)** & **real large-APK (`> 50 MB`) browser heap profiling** — *manual step required outside headless Chromium container.*

## 9. Manual Test Steps
1. Open the app in Chrome, Firefox, Edge, and Safari; verify Dashboard loads cleanly with zero console errors.
2. Import a real multi-DEX APK (`> 50 MB`) via **Import APK**; profile memory & main-thread tasks in DevTools Performance.
3. Open **Code Explorer**, **Call Graph**, **Editor**, and **Settings** on desktop and mobile widths; confirm keyboard focus rings and modal escape/cancel handling.
4. Test private browsing mode / cleared site data to verify graceful local-only storage behavior.

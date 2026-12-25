# Production Baseline Audit — APK Inspector Studio (`1.22.0`)

**Repository:** `Shubham312600/REA` (rewritten as React 19 + Vite 6 + TypeScript web SPA)  
**Branch / Commit SHA:** *N/A — no `.git` repository exists in this workspace.*  
**Package Version:** `1.22.0` (`APP_BUILD_INFO.versionCode: 25`, `applicationId: com.aistudio.apkinspector.vkmqtr`)  
**Package Manager / Lockfile:** `bun.lock` present; no `package-lock.json` / `pnpm-lock.yaml` / `yarn.lock`.  
**TODO/FIXME/HACK Scan:** `0` matches across `src/`.

## 1. Package Scripts
| Script | Command | Notes |
|---|---|---|
| `dev` | `vite --host 0.0.0.0 --port 3000` | Local dev server |
| `build` | `tsc --noEmit && vite build` | Typechecks + builds with `sourcemap: false` |
| `preview` | `vite preview --host 0.0.0.0 --port 3000` | Serves built `dist/` |
| `lint` | `tsc --noEmit` | TypeScript strict check |
| `typecheck` | `tsc --noEmit` | Explicit typecheck gate |
| `check` | `npm run typecheck && npm run build` | Local mandatory gate |

Tests execute via `npx --yes tsx --test src/engines/*.test.ts` (note `tsconfig.json` excludes `src/**/*.test.ts` because `@types/node` is not in `devDependencies`).

## 2. Route-to-Screen Map (17 Routes)
`home` (`HomeScreen`), `projects` (`ProjectsScreen`), `workspace` (`WorkspaceScreen`), `history` (`HistoryScreen`), `settings` (`SettingsScreen`), `diagnostics` (`DiagnosticsScreen`), `import` (`ImportScreen`), `project_detail` (`ProjectDetailScreen`), `decompiler` (`DecompilerScreen`), `explorer` (`CodeExplorerScreen`), `preview` (`ReconstructedPreviewScreen`), `actual_preview` (`ActualPreviewScreen`), `runtime_monitor` (`RuntimeMonitorScreen`), `call_graph` (`CallGraphScreen`), `editor` (`CodeEditorScreen`), `live_update` (`LiveUpdateScreen`), `advanced_tools` (`AdvancedToolsScreen`).

## 3. Storage Architecture (4 Isolated IndexedDB Stores + localStorage)
- `apk_inspector_studio_db` (`v1`) — source archives (read-only), extraction reports, extracted entries, decompiler data, runtime screenshots/events; hardened against missing `indexedDB`, `onblocked`, `onversionchange`, and `tx.onabort`.
- `apk_inspector_editor_db` — working-copy revisions, atomic commits, crash-recoverable drafts.
- `apk_inspector_live_update_db` — preview sync plans and rollback records.
- `apk_inspector_advanced_db` — advanced static inspection snapshots.
- Cascade deletion (`localStore.deleteProjectCompletely`) removes project records across all four databases and `localStorage`. Storage is strictly **local-only** (no cloud sync).

## 4. Capability Registry (Controlled Readiness Vocabulary)
All 16 entries in `src/core/capabilities.ts` now carry `readinessStatus`, `platform`, `limitations`, and `evidence`:
- `READY_TESTED`: `cap_apk_import`, `cap_code_explorer`, `cap_call_graph_timeline`, `cap_code_editor`, `cap_advanced_inspection`
- `IMPLEMENTED_LIMITED`: `cap_saf`, `cap_private_storage`, `cap_extraction_engine`, `cap_decompiler_engine`, `cap_live_update_engine`, `cap_static_engine`, `cap_runtime_instrumentation`
- `BLOCKED_BY_PLATFORM`: `cap_rebuild_sign_pipeline`, `cap_actual_preview`
- `DISABLED_SECURITY`: `cap_runtime_isolation`, `cap_optional_root`

## 5. Worker Architecture & Main-Thread Scope
- `src/engines/callGraphLayoutWorker.ts` (`1.63 kB` chunk) executes deterministic graph layout off the main thread with message schema validation, node/edge caps (`5,000` / `20,000`), exception isolation, and `onerror` fallback termination in `CallGraphScreen.tsx`.
- Heavy archive decompression, DEX parsing, and indexing still execute on the main thread and remain a known optimization target for very large APKs.

## 6. Bundle Configuration
`vite.config.ts` sets `build.sourcemap: false`, `build.target: 'es2022'`, and splits vendor chunks (`react`, `icons`, `zip`). Main app bundle remains `> 500 kB` because routes are statically imported.

## 7. Known Gaps & Blockers
- No `.git` repository in this workspace (no commit SHA, branch, or tag).
- No `package-lock.json`, so `npm audit` cannot run natively (`bun.lock` used instead).
- Cross-browser (Firefox/Safari/Edge), real mobile device, and real large-APK (`> 50 MB`) browser profiling have not been executed inside this headless Chromium container.
- Native Android integration and APK rebuild/signing remain out of scope for the browser v1 release.

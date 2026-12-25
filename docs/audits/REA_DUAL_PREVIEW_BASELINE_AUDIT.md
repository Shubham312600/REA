# REA — Dual Preview & Android Execution Baseline Audit (Phase 0)

**Reviewed Live Version:** `1.42.3` (`versionCode: 52`)  
**Application ID:** `com.aistudio.apkinspector.vkmqtr`  
**Audit Mode:** Read-only baseline reconciliation (no application code changes in Batch 1).  
**Git Metadata:** `BLOCKED` (no `.git` directory in container).  
**Real-Device Evidence Reviewed:** User screenshots on **`vivo V2545` (Android 16, API 36, `arm64-v8a`)**.

---

## 1. Reconciliation Against Supplied Specification

The supplied spec referenced an older `1.32.1` audit baseline and flagged several gaps that **are already implemented** at `v1.42.3`:

| Area | Spec Assumption | Live `v1.42.3` Reality | Status |
|---|---|---|---|
| Independent plugin health probes | Missing / hard-coded | Implemented in `src/core/providers/pluginHealth.ts` & Diagnostics → **Native Plugins** tab | **EXISTS** (fix display count bug below) |
| Streaming SAF staging & atomic rename | Incomplete | Implemented in `src/features/workspace/workspaceJournal.ts` & `ReaWorkspacePlugin.kt` | **EXISTS** (device test pending) |
| Non-exported `ReaPackageInstallerReceiver` manifest injection | Not injected | Implemented idempotently in `scripts/inject-android-plugins.mjs` lines 243–254 & `native/android/receivers/ReaPackageInstallerReceiver.kt` | **EXISTS** (verify in CI/device) |
| PackageInstaller state machine & preflight | Missing | Implemented in `src/features/install/installLifecycle.ts` & `ActualPreviewScreen.tsx` | **EXISTS** (missing launch op + Strategy A UX bugs below) |
| Runtime Monitor evidence provenance | Fake self-test/demo labeled observed | Fixed in `src/features/runtime/evidenceProvenance.ts` & `RuntimeMonitorScreen.tsx` | **EXISTS** (audit simulated preview linkage in Batch 6) |
| CI / lockfile consistency | `npm install` vs Bun | All 3 workflows enforce `bun install --frozen-lockfile` using `bun.lock` | **EXISTS** |
| Reconstructed Preview engine upgrades | Partial static engine | `src/engines/previewEngine.ts` still has heuristic matching, simplistic qualifier picking, no `COMPOSE_DESTINATION`/`DIALOG` discovery, no interactive simulation layer | **MISSING / INCOMPLETE** |
| Preview Lab unified entry & mode separation | Not unified | Separate `ReconstructedPreviewScreen.tsx` & `ActualPreviewScreen.tsx` without unified Preview Lab hub | **MISSING / INCOMPLETE** |
| Verified-package launch (`launchInstalledPackage`) | Missing | Not present in `ReaPackageInstallerPlugin.kt`, providers, bridge allowlist, or `ActualPreviewScreen.tsx` | **MISSING** |

---

## 2. Root-Cause Audit of New Real-Device Screenshot Bugs (Added to Batches)

### Bug A — Crushed/Clipped Class List Rows in `Decompiler Engine` (`Code Viewer (2400)`)
- **Screenshot evidence:** `MovieBox v4.0.04.1127.03 Premium` — every class row (`Loader`, `RouterMap`, `ServiceProvider`) is squished vertically to ~5px, clipping the bottom half of every glyph.
- **Exact root cause:** `src/screens/DecompilerScreen.tsx` lines 364–378 renders all `2400` `<button>` children inside `<div className="flex-1 overflow-y-auto flex flex-col gap-1">` **without `shrink-0`** and **without windowing/pagination**. Flexbox compresses every item to fit `max-h-[680px]`.
- **Planned fix:** **Batch 2** — Add `shrink-0` (or block flow) + bounded pagination / "Show more" windowing in `DecompilerScreen.tsx` so 2,400+ classes stay crisp and responsive on Android WebView.

### Bug B — `Resources (0)` on Real Production APKs (`MovieBox v4.0.04.1127.03 Premium`)
- **Screenshot evidence:** `Code Viewer (2400)` alongside `Resources (0)`.
- **Exact root causes (2 compounding issues):**
  1. `src/engines/apkEngine.ts` line 796 enforces `storedCount < 600` globally across all extracted files before storing payloads. On large APKs with 600+ `assets/` or `res/` entries, `resources.arsc` (and `AndroidManifest.xml`/DEX files appearing later in ZIP order) can be skipped silently, leaving `localStore.getExtractedEntry(project.id, 'resources.arsc')` returning `null`.
  2. `src/engines/decompilerEngine.ts` lines 995–1055 decodes `RES_TABLE_TYPE_TYPE (0x0201)` assuming 32-bit offset tables unconditionally, without handling `FLAG_SPARSE (0x01)` or `FLAG_OFFSET16 (0x02)` used by modern `aapt2` APKs, and silently caps `entryCount` at 500 per type / 2,000 total without surfacing a visible diagnostic when `resources.arsc` is missing or truncated.
- **Planned fix:** **Batch 2** — Always reserve/prioritize critical metadata entries (`AndroidManifest.xml`, `resources.arsc`, primary DEX, `res/layout*`) ahead of the `storedCount` cap (and surface an explicit warning if skipped), plus add safe `FLAG_OFFSET16`/`FLAG_SPARSE` handling in `parseResourceTable()`.

### Bug C — `Registered plugins: 1` on Real Android Device (`vivo V2545`, Android 16 / API 36)
- **Screenshot evidence:** `Actual App Preview` banner reads: `Connected to vivo V2545 (Android 16, API 36, arm64-v8a). Registered plugins: 1. Unknown-sources permission: Not granted.`
- **Exact root cause:** `native/android/plugins/ReaCapabilitiesPlugin.kt` lines 53–55 intentionally returns only `["ReaCapabilities"]` in `registeredPlugins` (so it does not vouch for other plugins without probing them). `src/screens/ActualPreviewScreen.tsx` line 602 displays `nativeHandshake.registeredPlugins.length` (**always `1`**) instead of the actual independent probe results from `pluginHealth.summary` (`X / 6 READY`).
- **Planned fix:** **Batch 5** — Display independent probe counts (`Verified plugins: X/6 ready`) from `pluginHealth` with a **Re-check Plugins** button and link to **Diagnostics → Native Plugins**.

### Bug D — No Immediate Action to Grant "Unknown-Sources" Permission
- **Screenshot evidence:** Banner warns `Unknown-sources permission: Not granted.`, yet Strategy A does not offer a button to open Android Settings because `evaluateInstallPreflight()` in `src/features/install/installLifecycle.ts` returns early before setting `requiresPermissionGrant = true` when no staged APK is linked.
- **Exact root cause:** Ordering bug between missing-staged-APK check and missing-install-permission check in UI/preflight UX.
- **Planned fix:** **Batch 5** — Expose a clear **Grant Install Permission** action (`openUnknownSourcesSettings()`) whenever `nativeHandshake.deviceInfo.canRequestPackageInstalls === false` on native Android, and automatically refresh capability/permission state on window `focus` / resume.

### Bug E — Strategy A Displays `READY` Badge While Button Is Locked (`Staged APK Required`)
- **Screenshot evidence:** `Strategy A: OS Install` shows a `READY` chip right above `"No verified native-staged APK is linked to this project. Import via native SAF first."` and disabled `Staged APK Required` button.
- **Exact root cause:** `src/screens/ActualPreviewScreen.tsx` lines 621–626 binds the `StatusChip` to `installerHealth?.state` (`READY`) rather than combined readiness (`preflight?.canInstall`).
- **Planned fix:** **Batch 5** — Reflect truthful combined state (`NEEDS STAGED APK`, `PERMISSION REQUIRED`, `PREFLIGHT BLOCKED`, `READY TO INSTALL`, or pending session state) and add an in-place **Stage APK via Android Picker** button right on Strategy A when no native-staged APK is linked.

---

## 3. Updated File-Impact Plan (Batches 2–7)

1. **Batch 2 — Fix Real-Device Decompiler Bugs (A & B) + Preview Contracts & Evidence Model (Phase 1):**
   - `src/screens/DecompilerScreen.tsx` (fix `shrink-0` + pagination for 2,400+ classes; visible notice if resources skipped/partial)
   - `src/engines/apkEngine.ts` (prioritize `AndroidManifest.xml`, `resources.arsc`, `DEX`, and `res/layout*` ahead of generic payload cap)
   - `src/engines/decompilerEngine.ts` (support `FLAG_OFFSET16` / `FLAG_SPARSE` in `parseResourceTable`, honest warning when `resources.arsc` absent)
   - `src/core/models.ts` (typed Preview Lab mode `RECONSTRUCTED` vs `ACTUAL_ANDROID`, expanded screen kinds, node evidence origins, `PREVIEW_*` diagnostics, interaction events)
   - New unit tests covering class list/ARSC extraction priority + preview contracts
2. **Batch 3 — Reconstructed Preview Engine Upgrades (Phase 2):**
   - `src/engines/previewEngine.ts` (multi-source deterministic discovery with `setContentView`/Fragment/NavGraph/Binding/Compose candidates + obfuscated/shared layout handling; best-match Android resource qualifier resolver with aliases, cycle detection, framework refs, style/theme inheritance; extended layout/widget IR; safe vector/shape/layer-list/adaptive-icon previews; content-hash cache invalidation)
   - New unit tests covering discovery, qualifier ranking, cycles, themes, drawables, XSS-safe text, cache invalidation
3. **Batch 4 — Unified Preview Lab & Safe Interactive Simulation (Phase 3 + §4):**
   - New unified Preview Lab hub view/route (or screen section) separating **Reconstructed Preview** and **Run on Android** cards with readiness gates
   - `src/screens/ReconstructedPreviewScreen.tsx` (persistent `RECONSTRUCTED · SIMULATED` badge, device profile controls, view-tree inspector, raw XML/source tabs, inert Compose/WebView/MapView placeholders, local-only interactive simulation layer with `isSimulated: true` event log + Reset Preview State, mobile collapsible panels)
4. **Batch 5 — Actual Android Execution Fixes (C, D & E) & Safe `launchInstalledPackage` (Phases 4–6):**
   - `native/android/plugins/ReaPackageInstallerPlugin.kt` (add narrow user-initiated `launchInstalledPackage(packageName)` using explicit launcher intent, no arbitrary component/extras)
   - `src/core/nativeBridge.ts`, `src/core/providers/*`, `src/features/install/installLifecycle.ts` (expose launch op, strict post-install verification gate, `INSTALL_SUCCEEDED_UNVERIFIED` / `LAUNCH_ACTIVITY_NOT_FOUND` / `LAUNCH_FAILED` codes)
   - `src/screens/ActualPreviewScreen.tsx` (fix `Registered plugins: 1` → independent `pluginHealth` count, add always-accessible **Grant Install Permission** button when denied + resume refresh, fix misleading `READY` chip, add in-place **Stage APK via Android Picker**, add **Launch Verified App** button gated strictly on verification)
   - Unit tests for launch guards, manifest receiver injection, and Strategy A state labeling
5. **Batch 6 — Evidence Boundary, Error Mapping & Browser A11y/Responsive Audit (Phase 7):**
   - Verify Runtime Monitor keeps static, `isSimulated: true`, `IMPORTED_LOG`, and device events strictly isolated
   - Verify all `PREVIEW_*` and execution error codes map to safe plain-language recovery guidance
   - Verify desktop (`1440×900`) and mobile (`390×844`) views of Decompiler, Preview Lab, Reconstructed Preview, and Actual Preview in headless Chromium
6. **Batch 7 — Final Verification, Fixture/Device Matrix & Delivery Report (Phase 8):**
   - Run full test suite, release-policy/secret scan, `tsc --noEmit`, and production build
   - Update `docs/device-tests/` with the 15-scenario execution & fixture checklist
   - Write final honest delivery report under `docs/implementation/REA_DUAL_PREVIEW_DELIVERY_REPORT.md`

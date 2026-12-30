# Local Android Execution Guide — REA / APK Inspector Studio

> **Current Verification Status (`v2.0.117`, `versionCode: 219`):** All TypeScript contracts, policies, UI screens, injector patches, and Kotlin plugin/service sources are staged and unit-tested. **Gradle/Kotlin compilation in GitHub Actions CI and physical Android 12–16 device acceptance tests remain pending** (`BLOCKED` / `NOT TESTED` in the browser-only build container).

## 1. Overview
REA's primary execution target is the **physical Android phone on which REA is installed**. Target APKs run as **separate Android applications** inside Android's own OS sandbox—never inside REA's JavaScript/WebView process, and never inside a required cloud emulator.

Legacy remote emulator hosting (`server/emulator/`, Redroid/QEMU/Docker/Oracle VM) was **retired in Batch 18** (`docs/FREE_CLOUD_EMULATOR_SETUP.md` now holds a migration note).

## 2. Three Execution Modes
| Mode | Privileges | Requires Shizuku | Typical Capabilities |
|---|---|---|---|
| **Standard** *(default)* | Ordinary Android public APIs | No | Select APK, SHA-256 preflight, PackageInstaller session install/verify, launch launcher-visible apps, public RAM/storage diagnostics, user-consented Accessibility/MediaProjection |
| **Shizuku ADB** | Shizuku Binder shell identity (`UID 2000`) | Yes (started via Wireless Debugging / ADB) | All Standard capabilities plus probe-gated ADB operations in the fixed registry (e.g., component state read, selected-package force-stop, bounded redacted logcat) |
| **Shizuku Root** | Shizuku Binder root identity (`UID 0`) | Yes (started via supported root backend) | Explicitly confirmed, visibly labeled root-backed operations from the same fixed allowlisted registry only—**zero arbitrary shell or `/data` browser** |

## 3. Standard Mode End-to-End Workflow
1. Open an imported project (`.apk`, `.apks`, or `.xapk`) in REA.
2. Open **Workspace → Local Execution** (or navigate from **Settings → Advanced Android Access → Open Local Execution**).
3. Review the **Preflight Summary**:
   - SHA-256 integrity hash, package name, versionName/versionCode, SDK range, ABIs, and signer summary.
   - Internal storage headroom (APK + extraction + staging margin) and current device memory/low-memory status.
   - Archive validation (duplicate entries, path traversal, split package/version/signer consistency).
4. Tap **Install on this device** and read the explicit warning confirming installation onto the **physical phone** (not a virtual emulator).
5. Grant **Install unknown apps** for REA in Android Settings if prompted; return to REA to auto-refresh status.
6. Approve Android's system `PackageInstaller` confirmation dialog.
7. Wait for `ReaPackageInstallerPlugin` receiver verification confirming the installed package name and version.
8. Tap **Launch & Test** to open the target app's launcher activity via `ReaInstalledAppsPlugin`.
9. Optionally start **Screen Observation** (`MediaProjection`, one-session OS consent + persistent foreground notification) and/or **Accessibility Automation** (user-enabled in Android Settings, scoped strictly to the bound target package).
10. Stop observation to immediately release `MediaProjection`, Accessibility hooks, Shizuku active operations, and temporary buffers.
11. Retain or uninstall the target app via Android's normal uninstall prompt.

## 4. Static Preview vs. Actual Device Execution
- **Reconstructed Preview / Preview Lab** are **static approximations** (`STATIC_ANALYSIS` provenance) built from decoded XML/ARSC/DEX without running target APK code.
- **Local Execution** runs the real installed package on Android (`OBSERVED_DEVICE` / `OBSERVED_TARGET_APP` provenance only when backed by real OS/plugin responses).
- Source/working-copy edits inside REA **never** hot-patch an installed release APK. To see edited changes on-device, rebuild/re-sign via an external host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`, reinstall, and relaunch.

## 5. Browser Sandbox Behavior
When REA runs inside a standard web browser:
- Host status honestly reports **Browser Sandbox (Unavailable)**.
- Native `PackageInstaller`, Shizuku, Accessibility, and `MediaProjection` actions fail closed.
- Static APK analysis, Decompiler, Explorer, Call Graph, Code Editor, Reconstructed Preview, and `TEST_FIXTURE` Testing Lab remain fully usable offline.

## 6. Settings: Advanced Android Access
Under **Settings → Advanced Android Access** (`src/components/localExecution/AdvancedAndroidAccessSection.tsx`), users can:
- Inspect host runtime (`Browser Sandbox (Unavailable)` vs. `Android Native Host`).
- Select preferred mode (`Standard`, `Shizuku ADB`, or `Shizuku Root` gated behind explicit phrase-matched `ConsentConfirmationDialog`).
- View capability boundaries (zero shell, protected consent package count, MediaProjection duration/byte caps, disabled-by-default destructive actions).
- Reset back to **Standard** mode at any time or jump straight to **Local Execution**.

## 7. Split APK / APKS / XAPK Notes
- Single APKs use a standard `PackageInstaller` session.
- `.apks` / `.xapk` bundles are validated by `src/features/localExecution/splitArchiveHardening.ts` before installation: only recognized APK splits are accepted; traversal, duplicate paths, unexpected files, and mismatched package/version/signing identities are rejected.
- Unsupported or corrupted bundles remain inspectable statically without triggering installation.

## 8. Resource Limits & Troubleshooting
- **Storage low / memory pressure:** REA reserves staging headroom before install and reduces/pauses frame capture or nonessential workers when under memory or thermal pressure (`src/features/localExecution/resourcePolicy.ts`).
- **Screen capture stopped automatically:** Capture is capped at `3 minutes` (`187,000 ms`), `12 MB` per frame, `50 MB` per session, and `10 fps`. Fresh OS consent is required for every new capture session.
- **No Shizuku installed or stopped:** Standard mode continues to work normally. See `docs/SHIZUKU_INTEGRATION.md` for onboarding and reboot behavior.
- **Destructive / privileged operations unavailable:** `PACKAGE_CLEAR_DATA_SELECTED` is disabled by default; unknown operations and arbitrary shell strings are rejected by design.

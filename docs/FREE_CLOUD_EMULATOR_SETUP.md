# Remote Cloud Emulator Retired — Use Local Android Execution (`v1.80.0`, `versionCode: 92`)

**Status:** **Retired in Batch 18 (`v1.80.0`, `versionCode: 92`).**

You **no longer need** Oracle Cloud Always Free VMs, Redroid, QEMU/KVM, Docker, DuckDNS, or a remote ADB gateway to run or test APKs with **REA / APK Inspector Studio**.

## What Replaced It
REA now targets **Local Android Execution** directly on the **physical Android phone where REA is installed**:
- **Standard mode (default):** Consent-first Android `PackageInstaller`, install verification, app launch, and public RAM/storage diagnostics — works without Shizuku or root.
- **Shizuku ADB mode (`UID 2000`):** Optional probe-gated privileged operations from the fixed allowlisted registry (no arbitrary shell).
- **Shizuku Root mode (`UID 0`):** Optional explicitly confirmed root-backed operations from the same allowlisted registry (no arbitrary shell or `/data` browser).
- **Browser Sandbox:** When running in a web browser, static APK inspection, Decompiler, Explorer, Call Graph, Code Editor, and Reconstructed Preview remain fully available offline without any cloud emulator.

## Removed Artifacts (Batch 18)
The following legacy remote-emulator paths were removed:
- `server/emulator/` (Docker Compose, Dockerfile, Caddyfile, HTTP/WS gateway, ADB adapter)
- `src/features/emulator/` (remote gateway client, stream/logcat transports, session store)
- `src/components/LiveEmulatorPanel.tsx`, `EmulatorLogcatDrawer.tsx`, `EmulatorInstallCaptureBar.tsx`
- `docs/LIVE_EMULATOR_OPERATOR_GUIDE.md`
- Emulator-only unit test files (`batch1EmulatorContracts.test.ts` through `batch8DockerStartupFix.test.ts`)

## Where to Go Next
- **`docs/LOCAL_ANDROID_EXECUTION_GUIDE.md`** — End-to-end Standard, Shizuku ADB, and Shizuku Root workflow.
- **`docs/SHIZUKU_INTEGRATION.md`** — Shizuku `13.1.5` setup, lifecycle, and UID mapping.
- **`docs/LOCAL_EXECUTION_SECURITY.md`** — Security boundaries, consent gates, and capture/resource caps.
- **`docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md`** — Physical Android 12–16 acceptance matrix (still required before public release).

> **Honesty Note:** Physical Android 12–16 acceptance testing and CI Kotlin/Gradle compilation were not run inside the browser-only build container; Batch 18 retirement was executed on explicit owner direction. Public production release remains **`NO-GO`** until external CI and hardware tests pass.

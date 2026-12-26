# Physical-Device Acceptance Testing — REA / APK Inspector Studio

> **Current Container Status:** `BLOCKED` — No physical Android devices, emulators, JDK, Gradle, or Android SDK are available in the build container. All physical-device scenarios remain `NOT TESTED` until executed on real hardware by the repository owner.

## Purpose
This directory stores repeatable, redacted physical-device test reports required before any public Android release (`P1-05` in the Master Plan). **CI compilation success and browser tests are never proof of physical-device behavior.**

## Required Test Matrix
Test across at least:
1. Supported minimum API level (Android 8.0 / API 26, Capacitor 9 baseline) or lowest available real device.
2. Current mainstream Android release (Android 14/15/16).
3. At least one low-memory or low-storage device (`<= 4 GB` RAM or `< 2 GB` free storage).
4. Relevant ABI variants (`arm64-v8a`, and `armeabi-v7a` if claimed).

Do **not** claim support for an Android API level or ABI until a physical report covering it is recorded here.

## How to Record a Report
1. Copy `PHYSICAL_DEVICE_ACCEPTANCE_TEMPLATE.md` to:
   `docs/device-tests/YYYY-MM-DD_<device-model>_api<NN>_v<versionName>.md`
2. Record exact device model, Android/API version, ABI, REA `versionName`, `versionCode`, git commit SHA, signed APK SHA-256, signing certificate SHA-256, and tester date.
3. Run all 15 mandatory scenarios and mark each as strictly one of:
   - `PASS` — Verified directly on hardware with redacted evidence attached.
   - `FAIL` — Behavior diverged from expected result (blocks release if P0/hash/signer/data-loss).
   - `BLOCKED` — Could not execute due to missing prerequisite (e.g., undeployed rebuild worker or live Companion agent).
   - `NOT TESTED` — Scenario not yet run.
4. **Redaction rules before committing:**
   - Remove personal emails, account names, device serials, Android IDs, IMEIs, Wi-Fi SSIDs, auth tokens, signing passwords, private notifications, and unrelated installed-app lists.
   - Never commit raw logcat dumps, keystores, or copyrighted third-party APKs.

## Mandatory NO-GO Release Triggers
A release is **`NO-GO`** if any of the following is true:
- Any `P0` criterion is `FAIL`, `BLOCKED`, or `NOT TESTED` for a claimed native workflow.
- Any signer or SHA-256 hash mismatch occurs on staging, export, rebuild download, or release APK.
- Any known data loss or unrecoverable workspace corruption occurs.
- Any fake/simulated live state appears as real device/runtime evidence.
- An ordinary push to `main` can publish a public release.
- A critical dependency vulnerability is unresolved without a documented exception.
- Physical-device acceptance is missing for claimed native functionality.

## Dual Preview & Android Execution Matrix (Batch 7)
When verifying Dual Preview (`v1.48.0`, `versionCode: 58`) on physical Android hardware, also execute the **12-fixture verification matrix** and acceptance checklist in `docs/implementation/REA_DUAL_PREVIEW_DELIVERY_REPORT.md` (covering Bugs A–E on `vivo V2545` / Android 16 or equivalent, `FLAG_OFFSET16`/`FLAG_SPARSE` ARSC decoding, `X/6 READY` plugin health, unknown-sources grant & auto-resume refresh, in-place SAF staging, `ReaPackageInstallerReceiver`, and verification-gated `launchInstalledPackage`).

## Local Android Execution Matrix (Required Before Public Release)
Complete `docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md` across Android 12/13/14/15/16 (API 31–36) plus all 12 failure, revocation, low-resource, background/foreground, and reboot scenarios before public release promotion. *(Legacy remote emulator retirement in Batch 18 was completed on explicit owner directive; device tests remain `NOT TESTED` in-container.)*

# Local Android Execution — Android 12–16 Physical-Device Test Matrix

> **Current Status (`v2.0.118`, `versionCode: 220`):** All entries below remain **`NOT TESTED`** until executed on real physical Android hardware by the repository owner. Public production release remains **`NO-GO`** until every mandatory row passes. *(Batch 18 remote emulator retirement was executed on explicit owner direction prior to hardware verification.)*

## 1. Execution Record Header (Copy per Test Run)
- **Tester / Date:** `TBD`
- **Device Model / OEM:** `TBD`
- **Android Version / API Level:** `TBD` (`12/API 31`, `13/API 33`, `14/API 34`, `15/API 35`, or `16/API 36`)
- **ABI / RAM / Free Storage:** `TBD`
- **REA `versionName` / `versionCode`:** `2.0.118` / `220`
- **Git Commit SHA:** `TBD`
- **Signed APK SHA-256 / Signer SHA-256:** `TBD`
- **Shizuku Version & Startup Backend:** `Not installed` / `ADB (UID 2000)` / `Root (UID 0)`

Allowed result values: `PASS` | `FAIL` | `BLOCKED` | `NOT TESTED` (never fabricate results; redact serials, emails, Wi-Fi SSIDs, tokens, and unrelated installed apps before committing).

---

## 2. Android OS Version Matrix
| Mode / Capability | Android 12 (API 31) | Android 13 (API 33) | Android 14 (API 34) | Android 15 (API 35) | Android 16 (API 36) |
|---|---|---|---|---|---|
| Standard: Import APK + SHA-256 + Preflight | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` |
| Standard: `PackageInstaller` Install & Verify | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` |
| Standard: Split APK (`.apks`/`.xapk`) Validation & Install | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` |
| Standard: Launch Bound Target Activity | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` |
| Standard: Public RAM / Storage Diagnostics | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` |
| Shizuku ADB (`UID 2000`): Detect + Auth + Probe | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` |
| Shizuku Root (`UID 0`): Explicit Consent + Probe | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` |
| Accessibility: Manual Enable + Scoped Action + Redaction | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` |
| `MediaProjection`: Consent + Foreground Notification + Stop | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` |
| CI Clean Build + Shizuku `13.1.5` Maven Resolution | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` | `NOT TESTED` |

---

## 3. Mandatory 12 Failure, Revocation, Pressure & Reboot Scenarios
| # | Scenario | Expected Safe Behavior | Android 12–16 Result | Evidence / Notes |
|---|---|---|---|---|
| 1 | Non-root, Shizuku **not installed** | Status `NOT_INSTALLED`; Standard mode install/launch/analysis work fully | `NOT TESTED` | `TBD` |
| 2 | Non-root, Shizuku **installed but stopped** | Status `SERVICE_NOT_RUNNING`; UI prompts user to start Shizuku (no silent startup) | `NOT TESTED` | `TBD` |
| 3 | Non-root, Shizuku ADB running, **REA not authorized** | Status `AUTHORIZATION_REQUIRED`; prompts only after explicit button tap | `NOT TESTED` | `TBD` |
| 4 | Non-root, Shizuku **ADB authorized** | UID `2000` mapped to `SHIZUKU_ADB`; only supported registry ops enabled; zero shell API | `NOT TESTED` | `TBD` |
| 5 | Rooted, Shizuku **Root authorized** | UID `0` mapped to `SHIZUKU_ROOT`; explicit phrase confirmation required; no arbitrary shell or `/data` browser | `NOT TESTED` | `TBD` |
| 6 | **Shizuku Binder death** during active operation | Immediately marks Shizuku unavailable, cancels pending ops, falls back safely to Standard where supported | `NOT TESTED` | `TBD` |
| 7 | Shizuku **stopped and restarted** | Auto-recheck on resume/recheck updates state accurately without stale cache | `NOT TESTED` | `TBD` |
| 8 | User **revokes Accessibility** in Android Settings | Service state updates accurately; automation stops cleanly; no crash | `NOT TESTED` | `TBD` |
| 9 | User **denies or revokes MediaProjection** | Live view stays hidden; no retry loop or cached token; clean `MEDIA_PROJECTION_REQUIRED` error | `NOT TESTED` | `TBD` |
| 10 | **Low-storage & low-memory** conditions | Preflight warns before install; frame rate/capture and nonessential work throttle or pause | `NOT TESTED` | `TBD` |
| 11 | **App background / foreground** & screen lock | Capture pauses/releases cleanly when hidden/locked; Shizuku & permission state re-verify on resume | `NOT TESTED` | `TBD` |
| 12 | **Device reboot** | Shizuku stopped on non-root until user restarts; Accessibility/install state re-probed honestly; persisted projects intact | `NOT TESTED` | `TBD` |

---

## 4. Security & Section 18 Acceptance Gate (Unlocks Batch 18)
- [ ] **Standard mode:** Import → SHA-256 → PackageInstaller prompt → install verify → launch → static Preview Lab all `PASS` without Shizuku.
- [ ] **Shizuku ADB:** UID `2000` detected, probe-gated, binder death fallback verified, zero generic shell endpoint.
- [ ] **Shizuku Root:** UID `0` clearly labeled, explicit confirmation required, allowlisted ops only, safe fallback on revoke/stop.
- [ ] **Accessibility:** Manual enable, strict target package scope, `BLOCKED_CONSENT_PACKAGES` untouched, password/OTP fields masked, instant stop works.
- [ ] **Screen Capture:** OS `MediaProjection` prompt every session, visible foreground notification, stop frees buffers, zero default uploads.
- [ ] **Resource Reporting:** Device RAM vs. REA JVM heap displayed distinctly; storage preflight blocks/warns safely; logs/frames bounded.
- [ ] **Build & Release:** Clean CI generates `android/`, injector idempotent, Shizuku `13.1.5` resolves, debug APK + signed release APK verify, `versionCode` parity intact.

**Batch 18 Retirement Status:** `COMPLETED (OWNER-DIRECTED)` — Legacy remote emulator code (`server/emulator/`, `src/features/emulator/`, emulator UI/docs/tests) was removed in `v1.80.0` (`versionCode: 92`) on explicit owner direction. All hardware acceptance items above remain **`NOT TESTED`** and **must pass before public release promotion**.

# Physical-Device Acceptance Report Template — REA / APK Inspector Studio

> Copy this template for each physical Android device tested. Keep all evidence redacted (no serial numbers, personal logs, notifications, auth tokens, or private APKs).

## Test Run Metadata
- **Date (ISO-8601):** `YYYY-MM-DD`
- **Tester:** `<redacted-initials>`
- **Device Model / OEM:** `<e.g., Pixel 8 / Samsung A14>`
- **Android Version / API Level:** `<e.g., Android 15 / API 35>`
- **Primary ABI(s):** `<arm64-v8a | armeabi-v7a>`
- **RAM / Free Storage at Start:** `<e.g., 8 GB RAM / 24 GB free>`
- **REA Version / versionCode:** `1.42.0` / `49`
- **Git Commit SHA:** `<sha>`
- **APK File SHA-256:** `<64-hex>`
- **Signing Cert SHA-256:** `<64-hex>`
- **Release Decision for This Device:** `NOT TESTED` *(change to `PASS` or `NO-GO`)*

## Mandatory 15-Scenario Checklist (`P1-05`)

| # | Scenario | Priority | Status | Expected Result | Actual Result & Redacted Evidence |
|---|---|---|---|---|---|
| 1 | **Fresh install and app upgrade** | P0 | `NOT TESTED` | Fresh install opens cleanly; upgrade from prior `versionCode` preserves IndexedDB/workspace data and shows accurate `PluginHealth` states in Diagnostics → Native Plugins. | _pending_ |
| 2 | **Small and large APK import** | P0 | `NOT TESTED` | SAF picker imports a small test APK (`< 10 MB`) and a large APK (`> 50 MB`) via streaming native staging without OOM; independent SHA-256 matches source file. | _pending_ |
| 3 | **Import cancel and storage exhaustion** | P0 | `NOT TESTED` | Canceling mid-stream aborts cleanly with zero orphan temp files; low-storage failure reports an honest error without corrupting existing projects. | _pending_ |
| 4 | **Hash mismatch detection** | P0 | `NOT TESTED` | Tampered/mismatched staged bytes fail SHA-256 verification and are quarantined (`QUARANTINED`), never promoted to an active project. | _pending_ |
| 5 | **Plugin missing and browser mode** | P0 | `NOT TESTED` | Running in mobile browser (or with missing native plugin) marks native capabilities `UNAVAILABLE` / `BLOCKED_BY_PLATFORM` and refuses fake install/staging/runtime success. | _pending_ |
| 6 | **Package install success / cancel / failure** | P0 | `NOT TESTED` | Actual Preview triggers Android `PackageInstaller` confirmation prompt; success verifies installed package; user cancel and failure record exact `ReaPackageInstallerReceiver` status and receipt. | _pending_ |
| 7 | **Signer conflict / downgrade / incompatible SDK** | P0 | `NOT TESTED` | Preflight detects or `PackageInstaller` surfaces signer mismatch, lower `versionCode` downgrade, or unsupported `minSdkVersion` with actionable guidance (never auto-uninstalls user app). | _pending_ |
| 8 | **Split package validation** | P1 | `NOT TESTED` | `.apks`/`.xapk` bundle checks package ID, versionCode, ABI, signer consistency, and base split presence before staging/install session writes. | _pending_ |
| 9 | **Background / process death during pending install** | P0 | `NOT TESTED` | Backgrounding or force-stopping REA while a `PackageInstaller` confirmation is pending preserves journal/session state and reconciles accurately upon relaunch. | _pending_ |
| 10 | **Export report and APK** | P1 | `NOT TESTED` | Exporting redacted JSON/SARIF/CSV/HTML report and working-copy/rebuilt APK completes safely with matching SHA-256 and zero leaked tokens/credentials. | _pending_ |
| 11 | **Delete project and recover interruption** | P0 | `NOT TESTED` | Cascade delete removes workspace + IndexedDB records cleanly; interrupting a staged write recovers or quarantines partial files on next startup. | _pending_ |
| 12 | **Corrupt / hostile archive handling** | P0 | `NOT TESTED` | Malformed ZIP headers, overlapping entries, path traversal (`../`), Bidi filenames, excessive compression ratio, and huge entry counts are rejected within configured bounds without crash/freeze. | _pending_ |
| 13 | **Rebuild service offline / network interruption** | P1 | `NOT TESTED` | Unconfigured or offline host rebuild worker fails closed (`503` / clear offline error), supports cancellation, and verifies SHA-256 on any downloaded output. | _pending_ |
| 14 | **Authorized Companion disconnect / reconnect** | P2 | `NOT TESTED` | Short-lived pairing code binds to exact target package/version; disconnect/reconnect deduplicates events; expired/replayed nonces are rejected; Runtime Monitor never invents target events. | _pending_ |
| 15 | **TalkBack, keyboard focus, and large text** | P2 | `NOT TESTED` | System font scaling (`200%`), TalkBack announcements, skip-to-main link, visible focus rings, and Diagnostics tab navigation remain usable with no clipped critical actions. | _pending_ |

## Defects & Follow-Up Issues
- None recorded yet (`NOT TESTED`).

## Redacted Evidence Index
- Screenshots: _attach redacted paths under `docs/device-tests/evidence/`_
- Logs: _paste only redacted excerpts showing REA error codes, hashes, or plugin health status_

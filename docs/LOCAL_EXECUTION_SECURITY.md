# Local Execution Security Specification — REA / APK Inspector Studio

**Version Reference:** `2.0.122` (`versionCode: 224`)  
**Enforcement Files:** `src/features/localExecution/providers/operationRegistry.ts`, `accessibilityPolicy.ts`, `screenCapturePolicy.ts`, `executionRedaction.ts`, `executionCoordinator.ts`, `splitArchiveHardening.ts`, `native/android/plugins/*`, `native/android/services/*`

## 1. Core Security Invariants
1. **No arbitrary shell execution:** Zero `executeShell`, `Runtime.getRuntime().exec`, `ProcessBuilder`, `pm install`, or free-form command-string endpoints exist in TypeScript or Kotlin plugins.
2. **Untrusted APK isolation:** Imported APKs are never executed via `DexClassLoader`, `System.load`, or WebView injection. Running an APK always goes through explicit user-approved OS installation into a separate Android process sandbox.
3. **Dual-layer validation:** TypeScript validation (`operationRegistry.ts`, `accessibilityPolicy.ts`, `screenCapturePolicy.ts`) is **never** the sole boundary—Kotlin plugins re-validate every package name, operation ID, argument key, numeric bound, timeout, and confirmation flag.
4. **Local-first privacy:** Screen frames, accessibility summaries, logs, and diagnostics stay on-device by default. Nothing is uploaded to Cloudflare or any external AI automatically.
5. **Least-privilege default:** REA boots in `STANDARD` mode. Shizuku, Accessibility, `MediaProjection`, and Root mode are strictly opt-in.

## 2. Explicit Consent Gates
Every sensitive action requires deliberate user action:
- **APK installation / update:** Explicit confirmation dialog naming package, version, signer, and warning that installation occurs on the **physical phone**. Android's OS `PackageInstaller` confirmation prompt always remains active.
- **Launch of newly selected package:** Bound via `targetAppBinding.ts`.
- **Shizuku authorization:** Triggered only by explicit user tap on permission request button.
- **Root mode (`SHIZUKU_ROOT`):** Never silently escalated from ADB; gated behind phrase-matched `ConsentConfirmationDialog` in Settings and Local Execution.
- **Accessibility automation:** Must be manually enabled by the user in Android Settings.
- **Screen capture (`MediaProjection`):** Fresh OS consent dialog per session; tokens are never cached or persisted.
- **Force-stop (`PACKAGE_FORCE_STOP_SELECTED`):** `EXPLICIT_CONFIRM` required.
- **Clear app data (`PACKAGE_CLEAR_DATA_SELECTED`):** `disabledByDefault: true`, requires `STRONG_CONFIRM`.
- **Uninstall target app:** Always routed to Android's system uninstall dialog.
- **Exporting logs/screenshots:** Redacted preview prior to export.

## 3. Fixed Safe Operation Registry (`operationRegistry.ts`)
Unknown operation IDs and unexpected/prohibited argument keys are rejected immediately with `UNKNOWN_OPERATION_ID` / `INVALID_ARGUMENT`.

| Operation ID | Minimum Mode | Confirmation Tier | Disabled by Default | Timeout Cap | Response Cap | Cancellable |
|---|---|---|---|---|---|---|
| `PACKAGE_LIST_LAUNCHER_VISIBLE` | `STANDARD` | `NONE` | No | `10 s` | `256 KB` | Yes |
| `PACKAGE_GET_DETAILS` | `STANDARD` | `NONE` | No | `8 s` | `64 KB` | Yes |
| `PACKAGE_INSTALL_STATUS` | `STANDARD` | `NONE` | No | `8 s` | `32 KB` | No |
| `PACKAGE_FORCE_STOP_SELECTED` | `SHIZUKU_ADB` | `EXPLICIT_CONFIRM` | No | `10 s` | `16 KB` | No |
| `PACKAGE_CLEAR_DATA_SELECTED` | `SHIZUKU_ADB` | `STRONG_CONFIRM` | **Yes** | `15 s` | `16 KB` | No |
| `LOGCAT_READ_BOUNDED` | `SHIZUKU_ADB` | `EXPLICIT_CONFIRM` | No | `10 s` | `128 KB` | Yes |
| `DEVICE_COMPONENT_STATE_READ` | `SHIZUKU_ADB` | `NONE` | No | `8 s` | `64 KB` | Yes |
| `DEVICE_RESOURCE_SNAPSHOT` | `STANDARD` | `NONE` | No | `5 s` | `32 KB` | No |

Every invocation emits a redacted `OperationAuditRecord` containing `operationId`, `provider`, `mode`, `redactedArgs`, `confirmationSatisfied`, `outcome`, `reasonCode`, and `timestampMs`.

## 4. Accessibility Scoping & Anti-Abuse Policy (`accessibilityPolicy.ts`)
- **Strict target equality:** Actions execute only when `candidatePackage === activeTargetPackage`.
- **Protected consent packages (`BLOCKED_CONSENT_PACKAGES`):** Refuses interaction unconditionally with:
  - `com.android.packageinstaller`
  - `com.google.android.packageinstaller`
  - `com.android.permissioncontroller`
  - `com.google.android.permissioncontroller`
  - `com.android.systemui`
  - `com.android.settings`
  - `moe.shizuku.privileged.api`
- **Allowlisted action set:** `CLICK_NODE`, `SCROLL_FORWARD`, `SCROLL_BACKWARD`, `GLOBAL_BACK`, `GLOBAL_HOME`.
- **Bounded hierarchy:** `MAX_HIERARCHY_NODES = 80`, `MAX_HIERARCHY_DEPTH = 8`.
- **Sensitive field blocking:** Password, OTP, PIN, passcode, and payment fields are masked completely via `redactAccessibilityNodeText` before display, persistence, or export.
- **Zero auto-consent / zero keylogging:** Accessibility cannot approve APK installs, permissions, Shizuku dialogs, or `MediaProjection` prompts.

## 5. Screen Capture Security Bounds (`screenCapturePolicy.ts`)
- **Single-session OS consent:** No cached/persisted projection tokens; fresh prompt required per session.
- **Foreground service transparency:** Persistent system notification while `ReaScreenCaptureService` runs.
- **Hard caps:**
  - `MAX_CAPTURE_DURATION_MS = 187_000` (3 minutes)
  - `MAX_SINGLE_SCREENSHOT_BYTES = 12 MB`
  - `MAX_SESSION_CAPTURE_BYTES = 50 MB`
  - `MAX_CAPTURE_FPS = 10`
  - `MAX_CAPTURE_WIDTH = 1280`, `MAX_CAPTURE_HEIGHT = 2560`
- **Path confinement:** Capture artifacts are confined strictly to app-private `rea_captures/<sessionId>/frame_NNNN.png` (rejects traversal, backslashes, null bytes, and leading slashes).

## 6. Split APK & Archive Hardening (`splitArchiveHardening.ts`)
- Rejects malformed archives, duplicate paths, path-traversal entries (`../`, absolute paths), unexpected non-APK payloads, and excessive expansion ratios.
- Verifies coherent package name, version, and signing identity across all split APKs before creating a `PackageInstaller` session.
- Blocks silent downgrades or silent replacement on signer mismatch.

## 7. Redaction & Evidence Provenance
- `executionRedaction.ts` scrubs tokens, bearer headers, passwords, OTPs, emails, phone numbers, and sensitive query parameters before audit records, logs, or exports leave the execution boundary.
- Evidence provenance is never blended:
  - `OBSERVED_DEVICE` / `OBSERVED_TARGET_APP` — real native plugin / Android OS / `MediaProjection` output.
  - `STATIC_ANALYSIS` — decoded XML/DEX/ARSC/Reconstructed Preview.
  - `TEST_FIXTURE` — deterministic in-memory unit/Testing Lab checks.
  - `USER_IMPORTED` — user-attached screenshots or log files.
  - `UNAVAILABLE` — browser sandbox or unsupported native capability.

## 8. Prohibited Features & Root Guardrails
- No `QUERY_ALL_PACKAGES`, `MANAGE_EXTERNAL_STORAGE`, or `READ_LOGS` in native plugin code.
- No root file browser over `/data`, no SELinux weakening, no Magisk modification, no bootloader/system-partition writes, and no credential collection.
- No AI-generated raw shell commands; AI/automation may only invoke fixed operation IDs with validated typed arguments subject to human confirmation.

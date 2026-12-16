# APK Inspector Studio — Part 08: Actual Application Preview Engine Report

## 1. Mission & Non-Negotiable Truthfulness Guarantees
- **Separate Actual Runtime Mode vs. Reconstructed Preview**:
  - **Actual App Preview** (`ActualPreviewScreen`, `actual_preview/{projectId}`) stages, installs, and launches the inspected APK as a separate Android application via supported Android OS APIs (`PackageInstaller.Session` + `PackageManager.getLaunchIntentForPackage`).
  - **Reconstructed Preview** (`PreviewScreen`, Part 07) remains strictly non-executing and static from layout XML + `resources.arsc`.
  - Both `WorkspaceScreen` (`PreviewMode.ACTUAL` vs. `PreviewMode.RECONSTRUCTED`) and `ActualPreviewScreen` (`actual_preview_truthfulness_banner`) explicitly state that target APKs run as independent OS processes and are never embedded inside APK Inspector Studio's Compose hierarchy.
- **No Simulated Telemetry**:
  - Process/runtime status, install commits, launch intents, and screenshots are reported solely from real Android platform signals (`PackageInstallerStatusReceiver` / `ActualPreviewInstallBus`, `PackageManager`, `ActivityManager` when permitted, Photo Picker, and consented single-frame `MediaProjection`).
  - No fake taps, fake screenshots, mocked running state, or Accessibility Service hooks exist anywhere in the codebase.

---

## 2. Mandatory Strategy B Feasibility Gate (Embedded Virtual Android OS)
Before designing Strategy B, candidate Android in-app containerization / virtualization engines were evaluated against Android API 24–36 compatibility, Play Store compliance, non-rooted device support, security boundaries, and maintenance health:

| Technology / Provider | Licensing & Distribution | Supported Android Versions & ABIs | Non-Rooted Stock Viability | Isolation Model | Compatibility Limits | Security Review | Maintenance Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **VirtualApp** (`asLody/VirtualApp` & commercial forks) | Historical Apache-2.0 early snapshots; modern Android 10–16 branches are closed-source commercial licenses. | Original OSS stops around Android 8/9; commercial forks claim up to Android 14–15 (`armeabi-v7a`, `arm64-v8a`). | Partial on older OSes via hidden API reflection & `Binder` hooking; broken or blocked on Android 12–16 hidden-API restrictions (`@UnsupportedAppUsage` / ART). | **Shared host UID & SELinux context**: target APK shares host process UID/permissions and private app data boundary—not OS-isolated. | Frequent crashes with Play Services, `WebView`, modern Jetpack profiles, WorkManager, and native Binder transactions. | **High Risk**: Hooks internal `IActivityManager`/`IPackageManager` proxies, expands attack surface, triggers Play Malware/DCL policy flags. | Open-source repo unmaintained/archived; commercial SDKs unsuitable for general inspection. |
| **BlackBox** (`CodingGay/BlackBox`) / **Box** (`FBlackBox`) | GPL-3.0 / Apache-2.0 community forks. | Partial Android 5–12; fragile on Android 13–16 (`arm64-v8a`, `armeabi-v7a`). | Requires hidden API exemptions and native PLT/inline hooking (`xHook`/`Dobby`). | **Weak shared-UID sandbox**: runs inside host's UID with simulated package manager state; no kernel/SELinux separation. | Fails on signature-protected APIs, Android 14+ target-SDK enforcement, FGS types, and split APKs with native `.so` mismatches. | **High Risk**: Relies on hidden API bypasses and dynamic code loading of third-party DEX inside host process—prohibited by Google Play System Integrity policies. | Fragmented/abandoned community forks; unreliable across OEM ROMs. |
| **Android Virtualization Framework (AVF / `pKVM`)** | AOSP System API (`android.system.virtualmachine`). | Android 13+ (privileged system/OEM partner builds on supported `arm64-v8a` SoCs). | **No** — requires `MANAGE_VIRTUAL_MACHINE` (signature/privileged system permission unavailable to standard Play apps). | Hardware hypervisor (`pKVM` protected VM). | Unavailable to normal user-installed apps; does not run arbitrary interactive Android GUI apps cleanly without full OS guest images. | Strongest hypervisor isolation, but restricted to system/privileged apps. | Active in AOSP for privileged/system use cases only. |

### Feasibility Decision
- **Strategy B (`ISOLATED_VIRTUAL_ENVIRONMENT`) is implemented via a pluggable `VirtualEnvironmentProvider` interface (`StockAndroidNoVirtualEnvProvider`) that truthfully reports `Unavailable` on stock non-rooted Android devices** and surfaces the full feasibility note (`actual_strategy_b_feasibility_dialog`).
- No fake emulator, hidden-API Binder proxy, or shared-UID dynamic-code-loader was added. If a future enterprise/privileged device supplies a compliant external provider, an adapter can be registered behind `VirtualEnvironmentProvider` without rewriting the UI or coordinator.

---

## 3. Architecture: Strategy A, Strategy C, Lifecycle & Observation Boundaries
- **Execution Strategies (`ActualPreviewStrategyAdapter.kt`)**:
  - **Strategy A (`AndroidPackageInstallLaunchAdapter`)**: Uses `PackageInstaller.Session` (`MODE_FULL_INSTALL`, `USER_ACTION_REQUIRED` on Android 12+) supporting both single `.apk` and complete split APK bundles (`.apks` / `.xapk`, selecting device-matching ABI config splits alongside base and resource/feature splits). Transitions through `PackageInstallerStatusReceiver` -> `ActualPreviewInstallBus`.
  - **Strategy B (`IsolatedVirtualEnvironmentAdapter`)**: Queries `VirtualEnvironmentProvider`; reports `Unavailable` cleanly on stock Android without silent fallback claims.
  - **Strategy C (`UnsupportedFallbackAdapter`)**: Activates whenever `CompatibilityAnalyzer` records `BLOCKING` issues (e.g., `MIN_SDK_TOO_HIGH`, `INCOMPATIBLE_ABI`, `SIGNATURE_CONFLICT`, `INCOMPLETE_SPLITS`, `LONE_SPLIT_APK`, `LOW_STORAGE`), preserving one-tap access to `Reconstructed Preview` and `Code Explorer`.
- **Pre-Launch Compatibility Report (`CompatibilityAnalyzer.kt` + `ApkSigningCertificateReader.kt`)**:
  - Reads package ID, version name/code, `minSdk` / `targetSdk`, requested permissions (from extracted `decoded_manifest.json`), native ABIs, APK Signing Block v2/v3 & v1 X.509 SHA-256 certificate digest (parsed directly without executing target code), split-set completeness, installed package version & signing digest conflict status, `canRequestPackageInstalls()`, launcher `MAIN`/`LAUNCHER` activity presence, 2x staging storage check, and multi-window eligibility (`resizeableActivity`, Android >= 7.0, screen width).
- **Explicit Consent & Anti-Tamper Safety**:
  - Tapping **Review & Install** opens `InstallConsentConfirmationDialog` (`actual_install_consent_dialog`) displaying package ID, version, bundle count/size, signing SHA-256, and requested permissions before staging a `PackageInstaller.Session`.
  - Signature conflicts (`SIGNATURE_MISMATCH`, `UNKNOWN_SIGNATURE`, `VERSION_DOWNGRADE_CONFLICT`) block installation and **never** automatically uninstall or overwrite existing apps; instead, a non-destructive link opens Android **App Info** (`ACTION_APPLICATION_DETAILS_SETTINGS`) if the user chooses to inspect/remove their existing install manually.
- **Session Lifecycle (`ActualSessionLifecycleState`) & Resume Reconciliation**:
  - Persists session metadata (`actual_preview_sessions`) and screenshots (`actual_preview_screenshots`) in `ApkInspectorDatabase` v8 (`MIGRATION_7_8` with `ON DELETE CASCADE` to `projects(id)`).
  - On `Lifecycle.Event.ON_RESUME` (`ActualPreviewScreen.kt`), `ActualPreviewCoordinator.refreshObservableLifecycleState` re-checks `PackageManager` and observable runtime state, immediately clearing stale `LAUNCHED_OBSERVED` / `LAUNCH_REQUESTED` states to `READY` or `AWAITING_USER_CONFIRMATION` if the target app stopped or was uninstalled externally.
- **Runtime Screenshots (`ScreenshotCaptureManager.kt` + `MediaProjectionCaptureService.kt`)**:
  - **Photo Picker (`ActivityResultContracts.PickVisualMedia`)**: Zero-permission import of user-selected screenshots, bounded-copied to app-private `actual_preview/screenshots/`.
  - **Optional Consented MediaProjection Capture**: Requires explicit `POST_NOTIFICATIONS` grant (Android 13+) + OS `MediaProjectionManager.createScreenCaptureIntent()` prompt, runs a non-exported foreground service (`foregroundServiceType="mediaProjection"`), captures a single bounded frame cleanly, and tears down the virtual display and service immediately.

---

## 4. Permission & Google Play Policy Decisions
| Capability | Manifest / API Choice | Play Policy & Least-Privilege Rationale |
| :--- | :--- | :--- |
| Package Installation | `REQUEST_INSTALL_PACKAGES` + `PackageInstaller.Session` | Strictly gated behind user review dialog + Android system confirmation prompt. No silent installs or `INSTALL_PACKAGES`. |
| Package Visibility | Targeted `<queries>` (`ACTION_MAIN` + `CATEGORY_LAUNCHER`) | **No `QUERY_ALL_PACKAGES`** declared; avoids broad installed-app enumeration policy violations. |
| Screen Capture | `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_MEDIA_PROJECTION` + `POST_NOTIFICATIONS` | Optional user-triggered capture only; explicit Android system consent dialog + visible active-capture notification. |
| Screenshot Import | `ActivityResultContracts.PickVisualMedia` | Zero broad media permissions (`READ_MEDIA_IMAGES` / `READ_EXTERNAL_STORAGE` omitted). |
| Accessibility | None | **No Accessibility Service** declared or used. |
| App Version Bump | `versionCode = 8`, `versionName = "1.7"` | Incremented in `/app/build.gradle.kts` per release workflow. |

---

## 5. Verification Results & Tested Matrix
- **Build & Compilation**: `compile_applet` succeeded (`Build succeeded - the applet is compiled`).
- **Tested Environment**: Local JVM + Robolectric SDK 36 (`./gradlew :app:testDebugUnitTest`, `qualifiers = w411dp-h891dp-port` compact and `w960dp-h720dp-land` wide). *Note: Automated container execution has no live ADB/physical device install session; `PackageInstaller.Session` commits and runtime launch transitions were verified with unit/receiver tests and deterministic platform bridge doubles, while real Android platform intents/queries compile against API 36.*
- **Test Suite Summary**: **106 / 106 unit, Room migration, and Robolectric Compose UI tests passed (0 failures, 0 errors)**:
  - `ApkInspectorDatabaseTest`: Verified Room v8 `actual_preview_sessions` & `actual_preview_screenshots` persistence, project cascade deletion, and `MIGRATION_7_8` preserving v7 `projects` rows.
  - `CompatibilityAnalyzerAndStrategyTest` (12-Case Testing Matrix + APK Sig Block v2 parser):
    1. Compatible single APK -> Strategy A recommended, consent built.
    2. `minSdk > deviceSdk` (`MIN_SDK_TOO_HIGH`) -> Blocked, Strategy C active fallback.
    3. Incompatible native ABI (`armeabi-v7a` on `arm64-v8a` device) -> Blocked (`INCOMPATIBLE_ABI`).
    4. Installed package conflict with unreadable APK signature -> Blocked (`PACKAGE_CONFLICT_UNKNOWN_SIG`), zero auto-uninstall.
    5. Signing certificate mismatch (`SIGNATURE_CONFLICT`) vs. matching-signer update/launch & downgrade block (`VERSION_DOWNGRADE_CONFLICT`).
    6. Complete split APK set (filters matching ABI split cleanly) vs. incomplete split APK set (`INCOMPLETE_SPLITS` blocked).
    7. Missing/denied `canRequestPackageInstalls` -> Warning surfaced (`INSTALL_PERMISSION_MISSING`), session commit returns `Failed` safely.
    8. `PackageInstallerStatusReceiver` `STATUS_FAILURE_ABORTED` & `STATUS_FAILURE_CONFLICT` -> Mapped cleanly to `Cancelled` / `Failed` on `ActualPreviewInstallBus`.
    9. Launch failure (`NoLauncherActivity` / `ActivityNotFoundException`) -> Handled cleanly without fake running state.
    10. Resume after external stop / external uninstall -> Clears stale `LAUNCHED_OBSERVED` to `READY` or `AWAITING_USER_CONFIRMATION`.
    11. Stock device virtual environment check -> Strategy B reports `Unavailable` with mandatory feasibility note.
    12. Multi-window checks (`resizeableActivity="false"`, compact `411dp`, wide `840dp` eligibility).
    13. `ApkSigningCertificateReader` binary APK Signature Scheme v2 (`APK Sig Block 42`) SHA-256 parsing test.
  - `ActualPreviewUiTest`: Verified compact portrait (`411x891dp`) rendering, explicit consent dialog gate (no commit before user confirmation), Strategy B feasibility dialog, wide (`960x720dp`) split layout with signature conflict banner and screenshot strip, and `WorkspaceScreen` -> `ActualPreviewScreen` navigation.

---

## 6. Known Unsupported Cases & Out-of-Scope Boundaries
- **No In-App Process Embedding on Non-Rooted Android**: Arbitrary third-party APKs launch as separate OS apps rather than embedded Compose child views.
- **Blocked Target Scenarios**: Unsigned/corrupt APKs when conflicting with installed apps, signature mismatches (until user manually removes the existing app), missing base/config splits, unsupported ABIs, and `minSdk` exceeding the host device API level.
- **Cross-App Process Visibility Limits**: Modern Android restricts `ActivityManager.runningAppProcesses` across unrelated packages; when cross-process foreground status is unobservable (`INSTALLED_FOREGROUND_UNOBSERVABLE`), APK Inspector Studio reports `Ready` instead of claiming a live running state.
- **Part 09 Explicitly Excluded**: Method-level tracing, call stacks, ART/JDWP hooks, and cross-process runtime instrumentation remain out of scope for Part 08.

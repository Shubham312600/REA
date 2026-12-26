# REA Local Android Execution Engine — Repository Removal & Full Implementation Specification

**Target repository:** `Shubham312600/REA`  
**Audited branch:** `main`  
**Audited commit:** `28fdc9a1a533a44e475cc5501adf5322d2360638`  
**Audited version:** `1.62.0`  
**Android versionCode:** `74`  
**Document status:** Implementation specification only — do not treat this document as authorization to modify the repository automatically.

---

## 1. Executive decision

REA must stop depending on a separately hosted Android emulator for its normal app-inspection and testing workflow.

The new primary execution target is the **physical Android device on which REA is installed**. REA will use Android's supported APIs for ordinary operations and optionally integrate **Shizuku** for additional system API access through an ADB-started or root-started Shizuku service.

The user keeps REA installed and running on their phone. When they choose to install and test an APK, REA stages the APK in its private workspace, asks Android to install it through the existing PackageInstaller implementation, launches the installed application, and offers permitted screen observation and UI automation. The target app runs as a separate Android application process under Android's normal application sandbox. It does not run inside REA's process.

### 1.1 What this architecture achieves

- No Redroid container is needed for ordinary local testing.
- No QEMU/KVM Android virtual machine is needed for ordinary local testing.
- No cloud server is needed to install, launch, inspect, or test an APK locally.
- The phone's CPU, RAM and storage are used by Android itself to run the target app.
- REA can observe device RAM/storage pressure and its own process health, without claiming access to all memory.
- Shizuku can expose additional operations where the user's Shizuku backend and Android version permit them.
- The feature works without Shizuku in Standard mode.
- The existing static APK analysis, decompiler, editor, preview and project features remain intact.

### 1.2 What this architecture does not promise

A normal Android app cannot obtain unrestricted access to every process, every private app directory, all RAM, all system logs, or silent control of the entire device simply because the user grants a broad permission.

Shizuku is not a universal permission bypass. Its ADB backend normally runs with shell UID `2000`; its root backend runs with UID `0`. Their capabilities differ, and Android version, SELinux, OEM policy, target API and service availability still matter.

REA must never label an operation as supported merely because Shizuku is installed. It must check the actual backend identity and test the exact capability before enabling that operation.

---

## 2. Repository audit findings

The audit was performed against the repository's latest `main` commit listed above.

### 2.1 Existing project architecture

The repository is a browser-first React 19 + Vite 6 + TypeScript + Tailwind CSS v4 application, optionally packaged as an Android app using Capacitor 9.1.1.

The current app already contains:

- Browser-side APK/APKS/XAPK intake and integrity analysis.
- Binary XML, DEX/Smali, resources, ELF and security inspection.
- APK comparison and duplicate detection.
- Working-copy editor and local persistence.
- Static reconstructed UI preview and Preview Lab.
- Testing Lab and runtime evidence parsing.
- Capacitor Android native bridge and six Kotlin plugins.
- A Docker-based Redroid/QEMU emulator host and client.
- A reference external rebuild-worker contract.
- An Authorized Companion pairing protocol.
- CI workflows that generate the Android project, inject Kotlin plugins and build a signed APK.

### 2.2 Existing native plugin source files to preserve and extend

Source of truth: `native/android/plugins/`

| Existing plugin | Existing responsibility | Decision |
|---|---|---|
| `ReaCapabilitiesPlugin.kt` | Android SDK/device/ABI/storage/install capability snapshot | KEEP; extend with execution and Shizuku capability summary |
| `ReaDocumentPickerPlugin.kt` | SAF picker and persisted URI grants | KEEP |
| `ReaWorkspacePlugin.kt` | App-private workspace, file staging, checksums, storage checks | KEEP; make it the APK staging foundation |
| `ReaPackageInstallerPlugin.kt` | Session-based PackageInstaller flow, status and verification | KEEP; integrate into local test lifecycle |
| `ReaInstalledAppsPlugin.kt` | Launcher-visible installed app metadata, launch, details and uninstall prompt | KEEP; add explicit target-app selection and verification |
| `ReaDiagnosticsPlugin.kt` | Device and REA JVM memory/storage diagnostics | KEEP; add clearly labelled process/device resource metrics |

These six plugins are already registered by `scripts/inject-android-plugins.mjs`. Do not duplicate them or replace their current public method contracts without a migration plan.

### 2.3 Existing remote emulator files

The current repository contains a substantial remote emulator implementation:

- `server/emulator/Dockerfile`
- `server/emulator/docker-compose.yml`
- `server/emulator/.env.example`
- `server/emulator/Caddyfile.example`
- `server/emulator/README.md`
- `server/emulator/adbAdapter.ts`
- `server/emulator/gatewayCore.ts`
- `server/emulator/gatewayServer.ts`
- `src/features/emulator/emulatorContracts.ts`
- `src/features/emulator/emulatorGatewayClient.ts`
- `src/features/emulator/emulatorInstallAndCapture.ts`
- `src/features/emulator/emulatorLogcatEngine.ts`
- `src/features/emulator/emulatorLogcatTransport.ts`
- `src/features/emulator/emulatorSessionStore.ts`
- `src/features/emulator/emulatorStreamTransport.ts`
- `src/features/emulator/emulatorStreamUtils.ts`
- `src/components/LiveEmulatorPanel.tsx`
- `src/components/EmulatorLogcatDrawer.tsx`
- `src/components/EmulatorInstallCaptureBar.tsx`
- `docs/FREE_CLOUD_EMULATOR_SETUP.md`
- `docs/LIVE_EMULATOR_OPERATOR_GUIDE.md`
- `docs/implementation/REA_LIVE_EMULATOR_DELIVERY_REPORT.md`

The current Docker stack expects a separate Linux host. Its Redroid container is privileged and requires host Binder/ashmem support; its optional QEMU backend requires `/dev/kvm`. These are not capabilities provided by Cloudflare Workers or a small shared LXC VPS.

### 2.4 Current build and injection mechanism

`package.json` reports version `1.62.0`. Its build/test scripts include TypeScript checks, Vite build and TypeScript tests.

The public Android release workflow:
1. Installs Node/Bun/Java and Android SDK.
2. Installs locked dependencies.
3. Runs typecheck, tests and web build.
4. Runs `npx cap add android` and `npx cap sync android`.
5. Runs `scripts/inject-android-plugins.mjs`.
6. Configures signing material from GitHub secrets.
7. Builds and verifies the signed APK.

The injector copies Kotlin sources from `native/android/plugins/`, optional receivers from `native/android/receivers/`, patches Gradle for Kotlin, registers plugin classes in `MainActivity`, and adds least-privilege manifest declarations.

**All Shizuku dependencies, provider declarations, services and plugin registration must be added to this reproducible source/injection path. Do not rely on manual edits to a generated `android/` directory.**

### 2.5 Existing security posture to preserve

The architecture documentation states that imported APKs are untrusted bytes and are not executed inside REA's JavaScript/WebView process. Original APKs are immutable; analysis uses bounded parsers and workers; native bridge calls use an allowlist; logs and diagnostics are redacted.

Preserve those invariants. Local execution must be a deliberate, separately consented install-and-run workflow, not a shortcut that dynamically loads or executes imported APK code inside REA.

---

## 3. Removal, retention and replacement matrix

Do not perform broad deletion by filename alone. Apply this matrix and verify imports, routes, tests, docs and release scripts before deleting anything.

### 3.1 Remove from the default architecture

| Existing item | Required action | Reason |
|---|---|---|
| Redroid Docker service/profile | REMOVE from the default REA deployment path | Local Android is the primary execution target |
| QEMU/KVM Docker service/profile | REMOVE from the default deployment path | No virtual Android OS is required locally |
| Redroid privileged container instructions | REMOVE from normal setup documentation | No remote privileged container is required |
| Binder/ashmem host-kernel setup for Redroid | REMOVE from normal setup documentation | Those modules were for the Linux-hosted emulator, not Shizuku on Android |
| `/dev/kvm` and nested virtualization requirements | REMOVE from normal setup documentation | Not used by local execution |
| Docker gateway deployment as a prerequisite | REMOVE | Local execution must work without a cloud host |
| DuckDNS/Caddy/Oracle setup as a prerequisite | REMOVE | No remote emulator endpoint is needed for local use |
| `EMULATOR_ADB_HOST`, `EMULATOR_ADB_ENABLE`, `EMULATOR_BACKEND` and remote host pairing configuration | REMOVE from the new local execution configuration | These are remote-host settings, not local Android capability settings |
| Cloud emulator pairing token requirement | REMOVE from local mode | Local calls are through Capacitor native plugins and Android authorization |
| Remote emulator boot/install/stop/wipe as the primary workflow | REPLACE | Use local target-app lifecycle |
| Remote emulator operator setup as the main getting-started guide | REPLACE | Provide Local Execution setup and Shizuku onboarding |

### 3.2 Remove only after migration and regression proof

These paths may be deleted only after the local engine is complete, the UI no longer imports them, tests pass and no supported remote-host mode is being retained.

- `server/emulator/` entire directory.
- `src/features/emulator/` entire directory.
- `src/components/LiveEmulatorPanel.tsx`.
- `src/components/EmulatorLogcatDrawer.tsx`.
- `src/components/EmulatorInstallCaptureBar.tsx`.
- Emulator-only environment variables and deployment scripts.
- Emulator-only tests and old emulator operator instructions.

Before deleting, identify any reusable code:
- Input event types and normalized coordinates.
- Session state concepts.
- APK SHA-256 validation.
- Redacted log processing.
- Screenshot metadata and bounded recording limits.
- Reconnect/backoff patterns.
- Capability contracts and UI state handling.

Move reusable, platform-neutral contracts into the new `src/features/localExecution/` domain; do not copy remote ADB or Docker implementations into the phone app.

### 3.3 Keep

| Existing feature | Why it remains |
|---|---|
| Static APK analysis engines | Core product value; does not require an emulator |
| APK integrity and hash checks | Used before installation |
| DEX/Smali/manifest/resource inspection | Remains useful even when no target app is installed |
| Preview Lab and reconstructed UI | Static preview is complementary to actual on-device execution |
| Working-copy editor | Source/working-copy inspection remains useful |
| Project/workspace/history/settings | Core app workflows |
| `ReaCapabilitiesPlugin` | Device facts and runtime capability handshake |
| `ReaDocumentPickerPlugin` | User-selected APK and export access |
| `ReaWorkspacePlugin` | Private staging, safe file operations and hashes |
| `ReaPackageInstallerPlugin` | Native install sessions and user-approved install |
| `ReaInstalledAppsPlugin` | Select/launch/verify target apps |
| `ReaDiagnosticsPlugin` | Resource and process diagnostics |
| `nativeBridge.ts` and provider contracts | Existing secure TypeScript/native boundary |
| `scripts/inject-android-plugins.mjs` | Reproducible native build injection |
| Android release signing and release policy | Still required for production APKs |
| Existing static Testing Lab | Keep fixture tests; add a separate real-device test evidence source |
| Existing rebuild worker contract | Keep as optional/future APK rebuild capability; do not confuse rebuilding with running/testing |
| Companion pairing protocol | Do not automatically delete; audit separately. Reuse its one-time challenge, nonce, replay prevention, quotas and redaction concepts only if a separate companion device is still a product requirement |

### 3.4 Cloudflare decision

Cloudflare is optional and not part of the local execution critical path.

If retained:
- Workers may host account sync, optional metadata APIs or a small control-plane API.
- R2 may store optional user-authorized backups/artifacts.
- D1 may store optional account/project metadata.
- Cloudflare must not be represented as the Android execution host.
- No APK upload to a Worker request body for large files; use direct object-storage upload with short-lived authorization and multipart/resumable upload when needed.
- Local install/test must continue when Cloudflare is unavailable.

---

## 4. New product terminology and UI

Rename the old product concept from **Live Emulator** to **Local Android Execution** or **On-Device Testing**.

Avoid calling the physical phone a virtual emulator. The target application runs natively on the phone as a separate installed Android package.

### 4.1 Main entry point

Add a clear entry to the existing project/workspace testing area:

**Local Execution**
- Device status: Connected / Limited / Not available.
- Execution mode: Standard / Shizuku ADB / Shizuku Root.
- Selected APK and package identity.
- Storage preflight.
- Target app installation state.
- Start Test / Launch / Stop Observation.
- Screen view (only when screen capture is active).
- Test steps, logs and evidence.
- Clear test data / uninstall target app (always with confirmation).

Do not leave the old remote gateway URL/token fields in the primary UI.

### 4.2 Settings screen

Add an **Advanced Android Access** section with:
- Shizuku detected: yes/no.
- Shizuku service state: running/not running.
- Shizuku authorization: granted/not granted.
- Backend identity: ADB shell UID / root UID / unknown.
- API version and Android SDK.
- Per-capability status and reason.
- Button to open Shizuku manager if installed.
- Setup instructions for wireless debugging or root-based startup.
- Recheck button.
- Disconnect/revoke guidance.
- Accessibility status.
- Screen-capture consent status (never assume it persists forever).
- Unknown Sources/install permission status for REA, where applicable.
- A clear “Standard mode only” fallback.

Never ask the user to provide ADB pairing codes, wireless debugging ports, Shizuku secrets or root credentials to REA's cloud backend.

### 4.3 Capability states

Use exact states:
- `AVAILABLE`
- `AVAILABLE_WITH_LIMITS`
- `REQUIRES_USER_ACTION`
- `NOT_INSTALLED`
- `SERVICE_NOT_RUNNING`
- `AUTHORIZATION_REQUIRED`
- `UNSUPPORTED_ON_DEVICE`
- `PERMISSION_REVOKED`
- `TEMPORARILY_UNAVAILABLE`
- `ERROR`

Every unavailable capability must include a stable reason code and a short user-facing explanation.

---

## 5. Execution architecture

### 5.1 High-level component diagram

```text
REA React / Capacitor WebView
│
├── Local Execution UI
│   ├── APK selection and preflight
│   ├── target-app selection
│   ├── execution session panel
│   ├── screen/evidence viewer
│   └── test results and diagnostics
│
├── TypeScript Local Execution Domain
│   ├── executionContracts.ts
│   ├── executionCoordinator.ts
│   ├── executionSessionStore.ts
│   ├── executionEvidence.ts
│   ├── executionRedaction.ts
│   └── providers/
│       ├── standardAndroidProvider.ts
│       ├── shizukuProvider.ts
│       └── capabilityResolver.ts
│
└── Secure Capacitor Native Bridge
    │
    ├── Existing native plugins
    │   ├── ReaCapabilities
    │   ├── ReaDocumentPicker
    │   ├── ReaWorkspace
    │   ├── ReaPackageInstaller
    │   ├── ReaInstalledApps
    │   └── ReaDiagnostics
    │
    ├── New native components
    │   ├── ReaShizukuPlugin
    │   ├── ReaAccessibilityService
    │   ├── ReaScreenCapturePlugin / foreground service
    │   └── ReaLocalExecutionPlugin (only if orchestration cannot cleanly live in existing plugins)
    │
    └── Android OS
        ├── PackageInstaller / PackageManager
        ├── ActivityManager / launch intents
        ├── Accessibility framework (user enabled)
        ├── MediaProjection (user consent)
        ├── Storage Access Framework
        ├── Log access supported by granted identity
        └── Shizuku Binder service (ADB UID 2000 or root UID 0)
```

### 5.2 Execution model

- REA's WebView sends a typed, validated request to a Capacitor plugin.
- Kotlin validates all fields again; TypeScript validation alone is not a security boundary.
- The plugin chooses the least-privileged provider that supports the requested operation.
- Standard Android APIs are preferred.
- Shizuku is used only for operations explicitly implemented and supported by the active Shizuku identity.
- The Android OS performs the install and launches the target application.
- The target application executes in its own Android process and sandbox.
- REA receives only the evidence that the Android API or authorized provider can actually supply.
- Every operation returns a structured result with `evidenceType`, `provider`, `capability`, timestamp and safe error code.

### 5.3 No virtual Android guest

There is no guest Android OS, no Redroid container and no QEMU guest in the default mode. The Android device itself is the execution host.

REA must not claim it can run multiple independent Android virtual devices on one phone. It can test installed apps sequentially or manage a limited number of app/test sessions subject to device resources and Android background restrictions.

---

## 6. Shizuku integration

### 6.1 Official integration references

- Shizuku project: https://github.com/RikkaApps/Shizuku
- Shizuku API developer guide: https://github.com/RikkaApps/Shizuku-API
- User setup guide: https://shizuku.rikka.app/

Use the official Shizuku API documentation as the implementation authority. Resolve the current compatible Maven Central API version at implementation time; do not invent or pin an unverified version from this specification.

The official API guide describes:
- `dev.rikka.shizuku:api`
- `dev.rikka.shizuku:provider`
- `ShizukuProvider` manifest registration
- Binder received/dead listeners
- Permission request/result handling
- `Shizuku.getUid()` to distinguish root UID `0` from ADB shell UID `2000`
- UserService for code that must run under the Shizuku server identity

### 6.2 Gradle and manifest integration

The repository does not currently declare Shizuku dependencies in `package.json` or its existing native plugin injector.

Implementation must:
1. Add Shizuku API and provider dependencies to the generated Android app Gradle configuration through the reproducible injector or a tracked native Gradle template.
2. Pin a verified compatible version and document the update process.
3. Add the official `ShizukuProvider` declaration exactly as documented by the official API guide, including the correct `${applicationId}.shizuku` authority and provider protection permission.
4. Avoid duplicate provider declarations on repeated CI runs.
5. Keep manifest merging deterministic.
6. Add dependency/license notices required by Apache-2.0.
7. Never reuse Shizuku's app name, package ID, manager icon assets or branding as REA branding.

Do not manually edit a generated `android/` directory as the only source of truth. `npx cap add android`, `npx cap sync android` and the plugin injector must recreate the same result in CI.

### 6.3 Shizuku connection lifecycle

`ReaShizukuPlugin` must expose typed methods similar to:
- `getShizukuStatus()`
- `requestShizukuPermission(requestCode)`
- `checkShizukuPermission()`
- `getShizukuBackendIdentity()`
- `checkShizukuCapability(operationId)`
- `addBinderLifecycleListener()` / native event forwarding
- `removeBinderLifecycleListener()`
- `checkHealth()`

The plugin must:
1. Check whether Shizuku API/provider can be initialized.
2. Check whether the Shizuku Binder is alive.
3. Register binder-received and binder-dead listeners.
4. Check whether REA has been authorized by the Shizuku manager.
5. Request authorization only after a user presses an explicit button.
6. On permission result, re-check the Binder and exact permission state.
7. Read the Shizuku backend UID.
8. Map UID `2000` to `SHIZUKU_ADB`; UID `0` to `SHIZUKU_ROOT`; anything else to `UNKNOWN`.
9. On binder death, immediately mark Shizuku capabilities unavailable, cancel pending operations safely and fall back only where the standard provider supports the operation.
10. Recheck when REA resumes from background.

Do not equate “Shizuku installed” with “Shizuku service running” or “REA authorized”.

### 6.4 Shizuku startup and onboarding

Non-root devices:
- Shizuku generally needs to be started through ADB.
- Android 11+ devices commonly support on-device Wireless debugging pairing/startup.
- Older Android versions may require a computer or another supported ADB setup.
- The user must start Shizuku again after reboot when required by Shizuku's setup model.
- REA should explain this; it must not imply it can silently start Shizuku on an unrooted device.

Root devices:
- Shizuku can use its root startup mode when the user has configured a supported root environment.
- Sui may be an optional compatible backend for rooted devices; do not require it for the first release.
- Root is not a prerequisite for Standard or Shizuku ADB mode.

REA must not collect root passwords or Magisk credentials.

### 6.5 ADB versus root capability rules

The provider resolver must use backend identity and capability probes.

| Operation | Standard Android | Shizuku ADB | Shizuku Root |
|---|---|---|---|
| Install APK through user-approved PackageInstaller | Yes | Not needed | Not needed |
| Launch exported app activity | Yes, subject to Android rules | Yes where supported | Yes where supported |
| List launcher-visible apps | Yes, `<queries>` scope | Broader query may be possible | Broader query may be possible |
| Inspect all installed packages | Restricted by package visibility | May be available depending on Android/API | Broader, still test |
| Read other app private data | No | Generally no | Possible only with additional policy/SELinux conditions; never assume |
| Read complete device logcat | No | Limited by Android release and identity | Broader, but sensitive |
| UI automation | Accessibility user opt-in | Not a replacement for accessibility | Not a replacement for accessibility |
| Screen capture | MediaProjection user consent | Not a replacement for MediaProjection | Not a replacement for MediaProjection |
| Read device total/available memory metrics | Public Android APIs | Not required | Not required |
| Access all RAM/process memory | No | No | No unrestricted guarantee |
| Force-stop or clear another app's data | Not generally available to ordinary app | May be allowed for some operations | May be allowed; explicit confirmation required |
| Change protected system settings | Limited | Only if shell identity has that permission | Depends on root/SELinux/OEM; probe |
| Arbitrary shell execution | Prohibited by REA design | Prohibited by REA design | Prohibited by REA design |

The table is a design guide, not a blanket capability guarantee. Each operation must be checked against the exact Android version and backend.

### 6.6 Safe Shizuku operation registry

Do not expose a generic `executeShell(command: String)` method to JavaScript or the AI.

Implement an operation registry with fixed operation IDs, typed arguments, validation, authorization requirements and bounded results. Examples:
- `PACKAGE_LIST_LAUNCHER_VISIBLE`
- `PACKAGE_GET_DETAILS`
- `PACKAGE_INSTALL_STATUS`
- `PACKAGE_FORCE_STOP_SELECTED` (only if explicitly supported and user confirmed)
- `PACKAGE_CLEAR_DATA_SELECTED` (high-risk; disabled by default and requires strong confirmation)
- `LOGCAT_READ_BOUNDED` (only where identity permits; strict redaction)
- `DEVICE_COMPONENT_STATE_READ`
- `DEVICE_RESOURCE_SNAPSHOT`

Every operation must have:
- stable operation ID;
- minimum provider level (`STANDARD`, `SHIZUKU_ADB`, `SHIZUKU_ROOT`);
- exact typed arguments;
- maximum execution time;
- maximum response bytes;
- cancellation support where possible;
- user confirmation classification;
- audit record with redacted arguments;
- explicit unsupported result if permission is insufficient.

AI-generated content may select an approved operation ID and fill validated typed arguments. It must never generate arbitrary shell text or bypass the operation registry.

---

## 7. Local Android execution workflow

### 7.1 End-to-end APK test sequence

1. User opens a project in REA.
2. User chooses an APK/APKS/XAPK from the existing file picker or workspace.
3. REA copies the selected input into its private working area; original import remains immutable.
4. REA calculates SHA-256 and validates file type, size, archive integrity and package metadata.
5. REA displays package name, version, SDK requirements, ABI information and signing metadata where available.
6. REA performs a storage and resource preflight.
7. User selects **Install on this device**.
8. REA warns that this installs the selected application on the physical phone, not a virtual emulator.
9. The existing `ReaPackageInstallerPlugin` creates the Android PackageInstaller session.
10. Android displays the required install confirmation/system UI. Unknown-app installation permission is handled through the OS settings flow if required.
11. REA receives install status through the existing receiver and verifies the installed package/version.
12. User chooses **Launch and test**.
13. `ReaInstalledAppsPlugin` obtains the launch intent and starts the target app.
14. If the user enabled Accessibility, REA may perform only the configured UI automation tasks.
15. If the user starts screen observation, REA requests MediaProjection consent and starts a foreground capture service as required by the Android release.
16. REA displays the captured frames in the Local Execution panel.
17. Test actions and observed evidence are stored with timestamps and provenance.
18. User stops observation and closes the test session.
19. REA releases MediaProjection, accessibility-related resources, Shizuku UserService resources and temporary buffers.
20. User may retain the app installed, uninstall it through Android's system flow, or clear its app data only when supported and after a separate warning.

### 7.2 Important distinction: install versus execute

An APK imported for static inspection must not automatically be installed or launched.

Static analysis is safe by default. Actual execution is a separate action that:
- clearly names the package;
- warns that the app will run on the user's real phone;
- obtains explicit confirmation;
- shows the target app's permissions and install prompts through Android;
- supports cancellation;
- never runs the APK inside REA's own process.

### 7.3 Split APK support

The current installer implementation must be audited for single APK, split APK, APK set and XAPK support before promising all formats.

- A single APK can use a normal PackageInstaller session.
- Split APKs must be installed as a coherent multi-package/session set.
- APKS/XAPK containers must be parsed safely and only recognized APK splits extracted.
- Reject malformed, duplicate, path-traversal or unexpected archive entries.
- Verify all split APKs belong to the same package/version/signing identity before installation.
- Never silently install unrelated APKs from an archive.
- If the format is unsupported, report it honestly and retain static inspection capability.

---

## 8. Accessibility and UI automation

### 8.1 New component

Add `ReaAccessibilityService` as a dedicated Android AccessibilityService, not as a hidden background trick.

The service must be:
- declared in the manifest with a dedicated XML configuration;
- disabled until the user explicitly enables it in Android Accessibility settings;
- scoped to the user's active testing session;
- stoppable immediately from REA;
- documented with a clear explanation of what it can observe and control.

### 8.2 Allowed initial features

- Detect window and view-tree events exposed by Android.
- Read accessible node labels and bounds where Android exposes them.
- Tap/click accessible nodes.
- Scroll and perform supported gestures.
- Enter text only into a user-selected test target and only when the test step requests it.
- Navigate Back/Home only after explicit test action.
- Record a structured sequence of test steps and outcomes.
- Capture accessibility hierarchy summaries with sensitive text redacted by default.

### 8.3 Prohibited behaviour

- No keylogging.
- No silent capture of passwords, OTPs or payment fields.
- No harvesting of content from unrelated apps.
- No hidden interaction with banking, payment, authentication or other sensitive screens.
- No bypassing app security controls or consent prompts.
- No use of AccessibilityService to fake user consent for APK installation, MediaProjection, permissions or Shizuku authorization.
- No auto-enable of the service.
- No sending raw accessibility trees or screen text to a cloud AI by default.

### 8.4 User-controlled test scope

Before automation begins, the user must see:
- target package name;
- target app label;
- requested actions;
- whether screen text will be read;
- whether screenshots are captured;
- whether any data will leave the device.

Default scope is only the selected target package. If the user switches to another app, REA pauses the automation and asks whether to continue with a newly selected target.

---

## 9. Screen capture and live display

### 9.1 MediaProjection

Use Android MediaProjection for actual screen capture. It requires the OS-provided user consent flow. Do not attempt to silently capture the screen through Shizuku or Accessibility.

Implement a native foreground service compatible with the target Android versions:
- show a persistent notification while capture is active;
- use the correct foreground-service type and manifest permissions required by the target SDK;
- handle user denial, revocation, screen lock, app backgrounding and process death;
- stop the projection and release all buffers on stop/disconnect;
- never restart capture without fresh OS consent when required.

### 9.2 Frame transport inside REA

The first implementation should render captured frames locally inside the REA app. Do not send frames to Cloudflare by default.

Requirements:
- bounded frame dimensions and frame rate;
- adaptive quality based on device load;
- pause capture when the viewer is hidden;
- no unbounded frame queue;
- no full-resolution frame retention by default;
- explicit save action for screenshots;
- optional bounded recording only after a separate user action;
- remove sensitive notification content or redact it when possible;
- do not capture other apps unless the user explicitly starts the selected test session and understands the scope.

### 9.3 Live update meaning

The screen shown in REA is a live view of the physical phone's display. It is not a separate virtual Android device.

When the target app is installed, launched or interacted with, REA can show the current device screen while MediaProjection is active. If the developer modifies the source project, the change does not magically appear in an already installed APK. REA must rebuild the APK, reinstall/update it, and relaunch the target app. Hot reload is only possible for projects/frameworks that explicitly support it.

---

## 10. RAM, CPU, storage and thermal management

### 10.1 Honest resource reporting

The current `ReaDiagnosticsPlugin` already reports:
- device available RAM;
- device low-memory state;
- REA JVM heap used/max;
- free internal storage.

Extend the UI and data model to distinguish:
- total device RAM (if public API provides it);
- currently available device RAM;
- REA process heap use;
- REA process memory (where safely available);
- target-app process memory only where Android permits a reliable measurement;
- free app-private storage;
- free shared storage only where public APIs/SAF permit;
- APK staging bytes;
- temporary capture buffer use.

Never label device-wide available RAM as “REA RAM used.” Never claim access to all process memory.

### 10.2 Preflight

Before installation or test execution:
- check available internal storage;
- estimate APK + extraction + install staging space;
- reserve a safety margin;
- check low-memory state;
- check battery and thermal status where available;
- warn if the phone is already under memory pressure;
- allow the user to cancel or proceed if safe.

### 10.3 Resource policy

- One active target-app execution session initially.
- One active screen capture session.
- Bounded log buffer.
- Bounded screenshot and recording size.
- No background polling at high frequency.
- Reduce frame rate when REA is backgrounded or device is hot.
- Pause nonessential analysis workers during live execution if the device is under pressure.
- Clean temporary APK copies after session expiry or explicit cleanup; never delete user-selected originals.

---

## 11. New source layout

Add the following source-of-truth files. Exact class names may be adapted to current conventions, but responsibilities must remain separated.

### 11.1 TypeScript

```text
src/features/localExecution/
  executionContracts.ts
  executionCoordinator.ts
  executionSessionStore.ts
  executionPreflight.ts
  executionEvidence.ts
  executionRedaction.ts
  executionErrorModel.ts
  capabilityResolver.ts
  providers/
    standardAndroidProvider.ts
    shizukuProvider.ts
  tests/
    executionContracts.test.ts
    executionCoordinator.test.ts
    capabilityResolver.test.ts
    executionRedaction.test.ts
```

Responsibilities:
- `executionContracts.ts`: versioned typed request/result/state contracts.
- `executionCoordinator.ts`: orchestration only; no direct raw native calls scattered through components.
- `executionSessionStore.ts`: session lifecycle and bounded in-memory/IndexedDB state.
- `executionPreflight.ts`: file, storage, SDK, ABI and resource checks.
- `executionEvidence.ts`: provenance and evidence classification.
- `executionRedaction.ts`: sensitive data removal before logs/export.
- `capabilityResolver.ts`: choose the least-privileged provider for a capability.
- providers: standard Android or Shizuku capability adapters.

### 11.2 Kotlin

```text
native/android/plugins/
  ReaShizukuPlugin.kt
  ReaScreenCapturePlugin.kt
  ReaLocalExecutionPlugin.kt       # only if a separate orchestration bridge is needed

native/android/services/
  ReaScreenCaptureService.kt

native/android/accessibility/
  ReaAccessibilityService.kt

native/android/res/xml/
  rea_accessibility_service_config.xml
```

The repository currently uses `native/android/plugins/` as the source for plugin injection. Extend `scripts/inject-android-plugins.mjs` to reproducibly copy and register the new plugin sources, services and accessibility classes from tracked directories.

Do not put all functionality into one giant Kotlin plugin. Keep Shizuku lifecycle, capture lifecycle and accessibility service separate.

### 11.3 UI

```text
src/screens/LocalExecutionScreen.tsx
src/components/localExecution/
  ExecutionDeviceCard.tsx
  ExecutionModeSelector.tsx
  ShizukuStatusCard.tsx
  ExecutionPreflightCard.tsx
  TargetAppCard.tsx
  LiveDeviceScreen.tsx
  ExecutionActionBar.tsx
  ExecutionTimeline.tsx
  ExecutionEvidencePanel.tsx
  ExecutionPermissionChecklist.tsx
```

Integrate into the existing route/navigation conventions rather than creating a second app shell.

---

## 12. Contracts and state machines

### 12.1 Execution modes

```ts
type ExecutionMode =
  | 'STANDARD'
  | 'SHIZUKU_ADB'
  | 'SHIZUKU_ROOT';

type ExecutionSessionState =
  | 'IDLE'
  | 'PREFLIGHT'
  | 'AWAITING_INSTALL_CONFIRMATION'
  | 'INSTALLING'
  | 'INSTALLED'
  | 'LAUNCHING'
  | 'RUNNING'
  | 'OBSERVING'
  | 'PAUSED'
  | 'STOPPING'
  | 'COMPLETED'
  | 'FAILED';
```

### 12.2 Capability contract

Every capability must carry:
- `id`
- `state`
- `provider`
- `requiredMode`
- `reasonCode`
- `safeMessage`
- `requiresUserAction`
- `lastCheckedAt`
- `androidSdk`
- `evidenceType`

Example provider labels:
- `ANDROID_PUBLIC_API`
- `PACKAGE_INSTALLER`
- `ACCESSIBILITY_SERVICE`
- `MEDIA_PROJECTION`
- `SHIZUKU_ADB`
- `SHIZUKU_ROOT`

### 12.3 Evidence provenance

Reuse the existing `EvidenceOrigin` model where compatible. Do not label a static fixture or inferred state as observed device evidence.

At minimum distinguish:
- `OBSERVED_DEVICE`
- `OBSERVED_TARGET_APP`
- `USER_IMPORTED`
- `STATIC_ANALYSIS`
- `TEST_FIXTURE`
- `INFERRED`
- `UNAVAILABLE`

A screenshot captured by MediaProjection is observed device evidence. A reconstructed preview from XML is static analysis. A deterministic test fixture remains a fixture. Do not blend these sources.

---

## 13. Security requirements

### 13.1 Consent gates

Require explicit confirmation for:
- installing an APK;
- launching an APK that has not been previously selected for the session;
- enabling Accessibility;
- starting MediaProjection;
- granting Shizuku authorization;
- switching to root-backed mode;
- force-stopping another app;
- clearing another app's data;
- uninstalling an app;
- exporting screenshots/logs;
- uploading any evidence to a cloud service.

### 13.2 No arbitrary command execution

- Do not expose arbitrary shell execution to React.
- Do not expose generic command strings to AI.
- Do not pass shell commands from a cloud backend to the phone.
- Use fixed operation IDs and typed arguments.
- Reject unknown operation IDs.
- Apply argument bounds, timeout, output size limit and cancellation.
- Never store shell output without redaction.
- High-risk operations must require a human confirmation screen.

### 13.3 Untrusted APK handling

- APKs remain untrusted input.
- Static parsing must be bounded and isolated from native execution.
- Installing an APK is a separate user decision.
- Show package identity and signer information before install.
- Warn if an update's signing identity differs from the installed app.
- Do not automatically downgrade, replace or uninstall user apps.
- Never execute an APK by loading its DEX or native libraries into REA.

### 13.4 Privacy

- Local-first: screen frames, accessibility text and logs stay on device by default.
- No analytics upload of target-app content.
- Redact passwords, OTPs, tokens, email addresses, phone numbers and obvious personal data from logs/evidence where possible.
- Let the user inspect exactly what will be exported.
- Delete temporary captures and APK copies when the session is cleared.
- Do not collect other apps' private data simply because Shizuku root is available.

### 13.5 Root safety

Root mode is optional and must be visibly identified. It is not required for normal operation.

- Detect actual UID and backend identity.
- Never silently switch from ADB to root.
- Require a separate root-mode confirmation.
- Keep a small allowlisted operation set.
- No root file browser over all of `/data` in the first release.
- No SELinux weakening, bootloader unlocking, root installation or Magisk modification.
- No system partition writes.
- No destructive command execution.
- Log the exact operation category, not secrets or private command output.

---

## 14. AI integration mechanism

The AI assistant may help create and run test plans, but it must not receive unrestricted device control.

### 14.1 Safe AI flow

1. User says: “Install and test this APK.”
2. AI identifies the selected project/APK.
3. REA runs static preflight.
4. AI presents the target package, version, signer and install consequences.
5. User confirms installation.
6. Native PackageInstaller performs the install and Android displays any required confirmation.
7. REA verifies install result.
8. AI proposes a bounded test plan, for example:
   - launch app;
   - wait for first screen;
   - capture screenshot;
   - inspect visible accessibility labels;
   - tap a named, unambiguous UI control;
   - wait for expected state;
   - capture evidence.
9. User approves the test plan.
10. The execution coordinator validates every action against the allowlist and target package.
11. Accessibility/MediaProjection/standard Android APIs perform the supported operations.
12. REA collects redacted evidence and summarizes pass/fail/blocked steps.
13. User can stop at any time.

### 14.2 AI cannot

- invent that an install succeeded;
- claim that a screen was observed when MediaProjection was not active;
- claim that a target app was launched without PackageManager/activity evidence;
- request arbitrary shell commands;
- silently grant Shizuku permission;
- silently enable Accessibility or MediaProjection;
- interact with a different package without user confirmation;
- bypass an app's login, payment, security or permission controls;
- claim complete device or RAM access.

### 14.3 Test result model

Each step returns one of:
- `PASSED`
- `FAILED`
- `BLOCKED_PERMISSION`
- `UNSUPPORTED`
- `TIMED_OUT`
- `CANCELLED`
- `INCONCLUSIVE`

Each result includes:
- test step ID;
- target package;
- operation ID;
- provider;
- timestamps;
- evidence references;
- redacted error;
- confidence/provenance label.

---

## 15. Cloud and networking

The local execution feature must work fully offline after REA and the target APK are installed, except for app-specific network requirements.

Cloud services are optional:
- user account and sync;
- backup of project metadata;
- user-requested artifact export;
- optional AI assistance;
- optional remote collaboration.

Cloud services must not be required for:
- detecting Shizuku;
- installing a selected APK locally;
- launching a selected app;
- accessibility-based automation;
- local screen capture;
- local evidence generation.

If a future remote-control feature is added, it must be a separate opt-in feature with a distinct security design. Do not expose Shizuku Binder or ADB directly to the internet.

---

## 16. Build-system and release integration

### 16.1 Injector changes

Extend `scripts/inject-android-plugins.mjs` so it:
- copies the new Shizuku plugin and local execution plugin(s);
- copies native services and accessibility classes to correct package paths;
- copies XML service configuration to `res/xml`;
- adds Shizuku API/provider Gradle dependencies exactly once;
- inserts ShizukuProvider exactly once;
- inserts accessibility service declaration exactly once;
- inserts MediaProjection foreground service declarations required for target SDK;
- registers Capacitor plugin classes exactly once;
- remains idempotent across repeated runs;
- fails with a clear message if source files or expected generated Android files are missing;
- prints a concise injection summary.

Add unit tests for every injector patch function and an idempotency test that runs injection twice and compares output.

### 16.2 CI workflow

Update `.github/workflows/android-apk.yml` only after local build testing:
- Keep current version/signing/release policy.
- Keep locked dependency installation.
- Run TypeScript typecheck and tests.
- Run injector tests.
- Generate Capacitor Android project.
- Sync Capacitor.
- Inject all native plugins/services/manifest/Gradle configuration.
- Build debug APK in CI for verification.
- Build signed release APK only in the existing protected release job.
- Verify APK signature and expected certificate as currently done.
- Upload APK and checksums.
- Never expose signing secrets in logs.
- Confirm Shizuku API dependencies resolve in a clean CI environment.

### 16.3 Compatibility matrix

Test at least:
- Android 12 / API 31;
- Android 13 / API 33;
- Android 14 / API 34;
- Android 15 / API 35;
- Android 16 / API 36 when the toolchain and test device are available.

Also test:
- non-root, Shizuku not installed;
- non-root, Shizuku installed but stopped;
- non-root, Shizuku started with ADB and REA not authorized;
- non-root, Shizuku ADB authorized;
- rooted, Shizuku root authorized;
- Shizuku binder death during an operation;
- Shizuku stopped/restarted;
- user revokes Accessibility;
- user denies MediaProjection;
- low-storage and low-memory conditions;
- app background/foreground;
- device reboot.

Do not claim all Android 12–16 support until these tests are completed.

---

## 17. Migration plan

Use incremental batches. Do not delete the remote emulator implementation before local execution is proven.

### Batch 0 — Freeze and baseline
- Record current main SHA and version.
- Create a feature branch.
- Run existing typecheck, tests and build.
- Record current Android release build status.
- Do not change the app ID, signing key, application package or versionCode policy.
- Confirm current native injector idempotency.

### Batch 1 — Contracts and capability resolver
- Add local execution contracts.
- Add session state machine.
- Add capability resolver.
- Add unit tests.
- No UI or Shizuku integration yet.

### Batch 2 — Native Shizuku bridge
- Verify current official Shizuku API and provider versions.
- Add Gradle dependencies through the injector.
- Add ShizukuProvider manifest declaration.
- Implement Binder lifecycle and authorization checks.
- Detect UID `2000` versus `0`.
- Add typed capability probes.
- Test ADB and root backend separately.
- Do not expose generic shell execution.

### Batch 3 — Local PackageInstaller integration
- Reuse and audit `ReaPackageInstallerPlugin`.
- Connect workspace staging and SHA-256.
- Add selected APK preflight.
- Verify install status and package identity.
- Test normal APK and supported split APKs.
- Ensure no silent install.

### Batch 4 — Launch and installed-app targeting
- Reuse `ReaInstalledAppsPlugin`.
- Add selected target package binding.
- Add launch/stop observation lifecycle.
- Verify actual launch and handle missing launcher activity.
- Do not force-stop/clear data without explicit consent.

### Batch 5 — Accessibility automation
- Add the user-enabled AccessibilityService.
- Add target package scope.
- Add a small structured action set.
- Add action confirmation, timeouts and cancellation.
- Test service revocation and device navigation.

### Batch 6 — Screen capture
- Add MediaProjection consent.
- Add compliant foreground service and notification.
- Add local frame stream to REA UI.
- Add adaptive frame rate and bounded memory.
- Test denial, stop, process death and screen lock.

### Batch 7 — Resource preflight and evidence
- Extend diagnostics.
- Add storage/RAM/thermal warnings.
- Add evidence provenance and redaction.
- Add local test timeline and export.
- Test low-resource devices.

### Batch 8 — UI integration
- Add Local Execution screen and settings.
- Replace primary Live Emulator entry with Local Execution.
- Keep Static Preview Lab as a separate feature.
- Clearly distinguish static preview from actual device observation.
- Add Shizuku onboarding and fallback Standard mode.

### Batch 9 — CI and physical-device validation
- Update injector and tests.
- Build clean Android APK.
- Install on a physical device.
- Verify all modes and permission denial paths.
- Check release signing and package identity.
- Run existing regression suite.

### Batch 10 — Remote emulator retirement
Only after all acceptance criteria pass:
- Remove Redroid/QEMU from the default product.
- Remove remote emulator UI/routes/client code if no remote mode is being retained.
- Delete `server/emulator/` only after dependency and import search.
- Archive old setup docs as historical or replace them with migration notes.
- Remove emulator environment variables and stale CI references.
- Update architecture docs and delivery report.
- Run full regression build after deletion.

---

## 18. Acceptance criteria

The migration is complete only when all of the following are demonstrated on a real physical Android device.

### Standard mode
- REA works without Shizuku installed.
- User can select an APK.
- REA computes SHA-256 and displays package metadata.
- User can approve installation through Android.
- REA verifies install status.
- REA launches the target app.
- REA can report truthful install/launch status.
- Static analysis and Preview Lab still work.

### Shizuku ADB mode
- REA detects Shizuku installed/running.
- REA displays authorization state.
- User explicitly authorizes REA.
- REA detects backend UID `2000`.
- Only supported ADB operations are enabled.
- Unsupported operations show a clear reason.
- Binder death disables privileged capabilities safely.
- No generic shell endpoint exists.

### Shizuku root mode
- REA detects UID `0`.
- Root mode is clearly labelled.
- User explicitly enables root-backed operations.
- Root-only operations are limited to the approved registry.
- No arbitrary shell, hidden file harvesting or destructive operation is exposed.
- Revoking/stopping Shizuku causes safe fallback.

### Accessibility
- User must enable it in Android Settings.
- REA shows service state accurately.
- Automation is scoped to the selected target app.
- User can stop it immediately.
- No password/OTP harvesting or hidden automation occurs.

### Screen capture
- Android's MediaProjection consent prompt is displayed.
- REA only shows a live view after permission.
- Foreground notification is visible while capture runs.
- Stop releases the projection and frame buffers.
- No frame is uploaded by default.

### Resource use
- REA reports actual device available memory and its own process memory distinctly.
- APK staging checks free storage before install.
- Frame queues and logs are bounded.
- Low-memory conditions reduce or pause nonessential work.
- No claim of unrestricted RAM access appears in the UI.

### Build/release
- Clean CI generates the Android project from tracked sources.
- Injector is idempotent.
- Typecheck, tests and Vite build pass.
- Android Gradle build succeeds.
- Release signing remains intact.
- Existing APK analysis features pass regression tests.
- No generated `android/` manual edit is required.

---

## 19. Documentation changes required

Create/update:
- `docs/ARCHITECTURE.md` — new local execution architecture and execution boundaries.
- `docs/LOCAL_ANDROID_EXECUTION_GUIDE.md` — user setup and workflow.
- `docs/SHIZUKU_INTEGRATION.md` — ADB/root setup, permission states and capability limits.
- `docs/LOCAL_EXECUTION_SECURITY.md` — consent, privacy, risk and safe operation registry.
- `docs/implementation/REA_LOCAL_EXECUTION_DELIVERY_REPORT.md` — implementation/test evidence.
- `docs/device-tests/` — physical-device test records for each Android version/backend.

Replace the old `docs/FREE_CLOUD_EMULATOR_SETUP.md` as the primary setup guide with a migration note explaining that Redroid is no longer needed for local device testing. Do not silently leave old instructions telling users to create Oracle VMs.

---

## 20. Explicit out-of-scope items for the first release

Do not build these into the first local execution release:
- a virtual Android guest;
- Redroid or QEMU server;
- remote cloud emulator hosting;
- multiple concurrent virtual Android devices;
- arbitrary root shell;
- unrestricted `/data` browser;
- unrestricted logcat capture;
- keylogging or background screen surveillance;
- automatic Shizuku startup on non-root devices;
- automatic Accessibility enablement;
- automatic MediaProjection approval;
- APK dynamic loading inside REA;
- automatic install/run of every imported APK;
- a cloud rebuild worker as a prerequisite for local testing.

The existing optional APK rebuild contract can remain separate. Rebuilding an APK from edited source/resources is not the same thing as installing and running an APK on the phone.

---

## 21. Final implementation instruction

Implement this as a controlled migration, not a destructive rewrite.

**Preserve** REA's static APK analysis, decompiler, editor, project system, Preview Lab, history, settings, native workspace, installer, installed-app manager, diagnostics and release signing.

**Add** a Local Android Execution Engine, Shizuku API integration, capability detection, user-authorized Accessibility, MediaProjection screen viewing, resource preflight, safe operation registry, evidence provenance and local test orchestration.

**Retire** Redroid/QEMU/Docker/remote emulator hosting from the default workflow only after the physical-device execution path has passed the acceptance criteria.

The final product must work in three clear modes:

1. **Standard:** ordinary Android APIs; no Shizuku required.
2. **Shizuku ADB:** additional supported operations using the shell/ADB identity.
3. **Shizuku Root:** optional additional supported operations using root identity.

Never market these modes as “complete access to the entire phone.” Describe exactly what each capability can and cannot do on the current device.

**End state:** REA remains installed on the user's phone; Android itself runs the selected target APK; REA orchestrates approved install, launch, observation and testing operations; Shizuku extends selected capabilities when authorized; cloud hosting and a separate Android emulator are optional rather than mandatory.

# APK Inspector Studio — Part 09: Runtime Instrumentation Engine Report

## 1. Mission & Non-Negotiable Truthfulness Guarantees
- **Explicit Distinction Between Runtime Evidence and Static Analysis**:
  - **Runtime Monitor** (`RuntimeMonitorScreen`, `runtime_monitor/{projectId}`) and **Workspace Execution** (`WorkspaceScreen` -> `ExecutionPanelCard`) surface only genuine events produced by registered `InstrumentationProvider` adapters during an active user-consented session.
  - Every captured event is tagged with an immutable provenance badge (`Observed`, `Sampled`, or `Unavailable`), `schemaVersion = 1`, provider identity/version, and diagnostic flags.
  - Static call graphs, manifest inspection, and decompiled signatures from Parts 05–07 are **never** presented as observed runtime execution traces or invented stack frames.
- **No Universal Arbitrary-APK Claims**:
  - Non-rooted Android isolates every installed application in its own Linux UID and SELinux context. Arbitrary release-signed third-party APKs cannot be method-traced, ART-hooked, or inspected internally from another user-installed app.
  - When a capability or event category is unsupported by OS security boundaries, the capability matrix explicitly disables it and marks it `Unavailable` with a clear technical explanation.

---

## 2. Mandatory Feasibility & Safety Gate
Before implementing the adapters, candidate Android runtime instrumentation mechanisms were evaluated against Android API 24–36 (`minSdk = 24`, `targetSdk = 36`), non-rooted stock devices, Google Play policies, licensing, and security boundaries:

| Mechanism / Provider Considered | Android Versions & ABIs | Root / Debuggable / Special Env Required | Permissions & Consent | Stock Android & Play Policy Status | Isolation & Security Risks | Maintenance & Limitations |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Permitted OS Session Telemetry** (`PackageInstaller` / `PackageManager` / permitted `ActivityManager` checks) | API 24–36; all ABIs (`arm64-v8a`, `armeabi-v7a`, `x86_64`) | **No root, no debuggable target required**. Works on stock devices. | Existing targeted `<queries>` (`LAUNCHER`) + explicit in-app session consent dialog (`RuntimeConsentDialog`). | **Fully supported & Play compliant**. Zero `QUERY_ALL_PACKAGES`, zero `PACKAGE_USAGE_STATS`, zero `READ_LOGS`, zero Accessibility Services. | Strict OS sandbox respected; zero cross-process memory or data access. | Only observes install/launch/session lifecycle and permitted process status; cross-app `runningAppProcesses` is restricted on modern Android (`SAMPLED` / `UNOBSERVABLE`), and deep internal categories remain `UNAVAILABLE`. |
| **Authorized Debug / Controlled Self-Test Probe** (`AuthorizedDebugTargetProbeProvider` + `SampleInstrumentedTargetActivity` + `AuthorizedProbeBus`) | API 24–36; all ABIs | **Requires authorized target** (built-in non-exported `SampleInstrumentedTargetActivity` or explicitly authorized debuggable probe emitter). Fails cleanly for external release APKs (`debuggable=false`). | Explicit in-app session consent dialog (`RuntimeConsentDialog`); zero extra dangerous OS permissions. | **Fully supported & Play compliant**. | Runs exclusively inside the non-exported controlled self-test target (`android:exported="false"`); never touches third-party app processes or private files. | Cannot hook arbitrary external third-party APKs on non-rooted stock Android; external debuggable apps in another UID also remain sandboxed unless integrated with an authorized probe SDK. |
| **JVMTI / ART Agent (`Debug.attachJvmtiAgent`)** | API 28+ (`arm64-v8a`, `armeabi-v7a`, `x86_64`) | Requires **same UID or `debuggable=true` target attached via ADB/run-as** + native `.so` agent. | Blocked cross-UID on stock Android without ADB/root. | **Blocked across apps on stock devices**; unsafe native dynamic code loading risks Play System Integrity rejection if used on arbitrary code. | High crash/stability risk in ART runtime if attached cross-process; disallowed across UIDs by SELinux. | Unavailable for cross-process inspection from a Play app. |
| **Frida / Xposed / LSPosed / Inline PLT Hooks (`Dobby`, `xHook`, `Pine`)** | Varies (API 24–35, primarily `arm64-v8a`) | **Requires Root, Magisk/Zygisk, or repackaged target APK + Frida-Gadget**. | Bypasses OS sandbox / modifies APK signature / requires privileged daemon. | **Prohibited**: violates Play Malware/System Integrity policies and security boundaries. | Severe: strips APK signature integrity, executes arbitrary injected native/DEX code, breaks Play Integrity / banking apps. | Explicitly **rejected** and never implemented. |
| **`AccessibilityService` UI Scraping / `UsageStatsManager` / `READ_LOGS`** | API 24–36 | `BIND_ACCESSIBILITY_SERVICE` / `PACKAGE_USAGE_STATS` / `adb grant READ_LOGS`. | Sensitive special permissions; high Play Store rejection risk for developer tools. | **Rejected under least-privilege & Play Creator Program compliance**. | Exposes unrelated user content across all installed apps, violating data minimization. | Deliberately **omitted** from `AndroidManifest.xml` (audited in `CapabilityInspector`). |
| **On-Device Loopback VPN / MITM TLS Interception** | API 24–36 | Requires `VpnService` + user CA certificate installation. | Full device network interception consent. | Heavyweight policy scope; breaks certificate-pinned apps and intercepts unrelated apps' traffic unless strictly scoped. | High privacy risk (exposes request/response payloads, tokens, cookies). | **Not implemented**; external `NETWORK_METADATA` remains `UNAVAILABLE` unless reported by the authorized self-test probe. |

### Feasibility Decision
APK Inspector Studio implements **two honest, capability-gated providers** behind `InstrumentationProvider`:
1. **`OsSessionTelemetryProvider` (`os_session_telemetry`)**: API 24–36 permitted OS install, launch, and process lifecycle observation (`OBSERVED` / `SAMPLED` for `SESSION_LIFECYCLE`, while `METHOD_TRACE`, `EXCEPTION`, `NETWORK_METADATA`, `FILE_DATABASE_METADATA`, `UI_CALLBACK`, and `CUSTOM_PROBE` remain strictly `UNAVAILABLE` for external release APKs).
2. **`AuthorizedDebugTargetProbeProvider` (`authorized_debug_probe`)**: Full 7-category real instrumentation (`System.nanoTime()` measured durations, Compose/Activity callbacks, caught exceptions, redacted HTTP metadata, app-private cache I/O byte counts/latencies, and 300-event burst overload generation) wired strictly to the built-in non-exported `SampleInstrumentedTargetActivity` via `AuthorizedProbeBus`.

---

## 3. Architecture & Data Pipeline (`com.example.runtime`)
- **Capability Negotiation & Consent Gate (`RuntimeInstrumentationCoordinator.kt`)**:
  - `negotiateCapabilities(project, compatibilityReport, decodedManifest)` evaluates device SDK, target `minSdk`, ABI compatibility, and `android:debuggable` status before a session can begin.
  - `buildConsentRequest(...)` builds a `RuntimeConsentRequest` showing target package, provider version, enabled categories, unavailable categories that will not be hooked, automatic redaction guarantees, and the project retention quota (`DEFAULT_MAX_EVENTS_PER_PROJECT = 1500`).
  - `startSession(...)` rejects unavailable providers or missing required permissions before opening any collection channel.
- **Versioned Normalized Event Schema (`RuntimeInstrumentationModels.kt`)**:
  - `RuntimeEvent` (`schemaVersion = 1`) captures `eventId`, `sessionId`, `projectId`, monotonic `sequenceNumber`, `monotonicNanos`, `wallClockEpochMs`, `packageName`, optional `processId`/`threadName`, `category`, `classOrComponent`, `methodOrAction`, measured `durationMicros`, `exceptionType`, `sanitizedDetail`, `providerId`, `providerVersion`, `provenance` (`OBSERVED`, `SAMPLED`, `UNAVAILABLE`), `droppedSincePrevious`, and `diagnosticFlags`.
- **Bounded Off-UI Collection Pipeline (`BoundedRuntimeCollector.kt`)**:
  - Uses a bounded `Channel<RawProviderEvent>` (`capacity = 256` default, clamped `[16, 4096]`) with non-blocking `channel.trySend(raw)` so provider bursts never block callers or stall the UI thread.
  - Atomically increments `totalDroppedCounter` and `droppedSinceAccepted` whenever the bounded queue overflows, annotating the next accepted event—or a synthetic trailing `BoundedRuntimeCollector::overflowDropSummary` record—with `RuntimeDiagnosticFlag.DROPPED_OVERFLOW_SUMMARY` and updating live UI/session counters.
  - Recovers cleanly from malformed provider payloads (unknown categories, blank package/action, non-positive clocks, negative durations) with `MALFORMED_PAYLOAD_RECOVERED` diagnostic records while preserving the valid monotonic clock baseline for detecting `DUPLICATE_TIMESTAMP` and `OUT_OF_ORDER_TIMESTAMP` events.
  - Flushes micro-batches (`BATCH_SIZE = 40`) to Room inside `@Transaction insertEventsWithQuota` to prevent UI churn and enforce project retention quotas.
  - Reconciles stale `ACTIVE` / `PAUSED` / `STOPPING` database sessions on startup or screen resume (`reconcileAfterProcessRestartOrResume`), transitioning orphaned records cleanly to `INTERRUPTED`.
- **Controlled Verification Target (`SampleInstrumentedTargetActivity.kt`)**:
  - Registered in `AndroidManifest.xml` with `android:exported="false"`. Emits real UI lifecycle callbacks, real `System.nanoTime()` timed operations, caught exceptions, app-private cache file writes, intentionally sensitive URL/header strings (to verify live redaction before storage), and a 300-event burst trigger when armed by an active `AuthorizedProbeBus` session.

---

## 4. Data Minimization, Privacy Controls & Local Storage
- **Synchronous Pre-Persistence Sanitization (`PrivacyRedactor.kt`)**:
  - Runs on every event (`detailText`, `methodOrAction`, `classOrComponent`, `exceptionType`, `providerDiagnosticsNote`) **before** any record enters Room or JSONL export:
    - Strips `Bearer` tokens (`Bearer [REDACTED_TOKEN]`), `Basic` auth credentials (`Basic [REDACTED_CREDENTIALS]`), JWTs (`[REDACTED_JWT]`), `Authorization`/`Cookie`/`Set-Cookie`/`X-Api-Key` headers, sensitive key/value parameters (`password`, `secret`, `token`, `api_key`, etc.), URL query strings (`?[REDACTED_QUERY]`), email addresses (`[REDACTED_EMAIL]`), and control characters.
    - Sets `RuntimeDiagnosticFlag.PRIVACY_REDACTED` whenever any field was scrubbed and enforces a `512`-character metadata length cap.
- **Persistence & Retention (`ApkInspectorDatabase` v9, `MIGRATION_8_9`)**:
  - Tables `runtime_sessions` and `runtime_events` use foreign keys with `ON DELETE CASCADE` to `projects(id)` and indexed lookups on `(project_id, wall_clock_epoch_ms, sequence_number)`.
  - `RuntimeInstrumentationDao.insertEventsWithQuota` atomically trims the oldest events whenever a project exceeds its quota (`maxEventsForProject`).
  - `LocalProjectRepository.deleteProjectWorkingData` and `clearAllLocalData` cascade/clean up all runtime trace records alongside project deletion.
- **Sanitized JSONL Export (`RuntimeTraceExporter.kt`)**:
  - Exports structured UTF-8 `.jsonl` (`TRACE_HEADER`, `SESSION_SUMMARY`, `RUNTIME_EVENT`) exclusively on user request via Android Storage Access Framework (`ActivityResultContracts.CreateDocument`), applying `PrivacyRedactor.sanitize` defensively even during export.

---

## 5. Runtime Monitor UI & Workspace Integration
- **Dedicated `RuntimeMonitorScreen` (`runtime_monitor/{projectId}`)**:
  - Adaptive compact (`LazyColumn`) and wide (`>= 600dp` two-pane split) layouts with `RuntimeTruthfulnessBanner`, live session elapsed timer (`ACTIVE` / `PAUSED` / `STOPPED` / `TARGET_EXITED` / `INTERRUPTED`), Start/Pause/Resume/Stop controls, visible dropped-event warning banner, interactive provider & category capability matrix (`OBSERVED` / `SAMPLED` / `UNAVAILABLE` badges), search + category filter chips, event timeline, and raw normalized event inspector (modal dialog on compact, side inspector on wide).
- **Entry Points**:
  - `WorkspaceScreen`: `ExecutionPanelCard` (`workspace_execution_ready_card`) displays live session state, observed/dropped counts, truthfulness summary, and **Open Runtime Monitor**.
  - `ProjectDetailScreen`: **Runtime Monitor** action button (`detail_open_runtime_monitor_button`).
  - `ActualPreviewScreen`: **Open Runtime Monitor** quick link (`actual_open_runtime_monitor_button`).
- **App Version Bump**: Updated `versionCode = 9`, `versionName = "1.8"` in `/app/build.gradle.kts`.

---

## 6. Verification Results & Tested Matrix
- **Build & Compilation**: `compile_applet` succeeded; full unit + Robolectric suite compiled cleanly.
- **Tested Environment**: Local JVM + Robolectric SDK 36 (`./gradlew :app:testDebugUnitTest`, `w411dp-h891dp-port` compact and `w960dp-h720dp-land` wide).
- **Test Suite Summary**: **122 / 122 unit, Room migration, and Robolectric Compose UI tests passed (0 failures, 0 errors)**:
  - **`ApkInspectorDatabaseTest`**:
    - Verified Room v9 `runtime_sessions` / `runtime_events` persistence, `insertEventsWithQuota` pruning oldest events, and `ON DELETE CASCADE` cleanup.
    - Verified `MIGRATION_8_9` preserves existing v8 project rows cleanly.
  - **`RuntimeInstrumentationEngineTest` (11-Case Part 09 Matrix)**:
    1. Release APK (`debuggable=false`): `OsSessionTelemetryProvider` marks `SESSION_LIFECYCLE` `OBSERVED` and keeps all internal hooks `UNAVAILABLE`; `AuthorizedDebugTargetProbeProvider` reports `isTargetDebuggable = false` with explicit non-debuggable reason.
    2. Coordinator blocks session start and saves zero session rows when a required permission is denied.
    3. Unsupported target `minSdk > deviceSdk` or incompatible native ABI disables OS telemetry cleanly with clear reasons.
    4. Target process exit mid-session updates persisted session to `TARGET_EXITED` with `endedAtEpochMs` and exit reason.
    5. Burst overload (200 events into 16-capacity channel under 120ms batch stall) completes without blocking, satisfies `observed + dropped == 200`, and persists `DROPPED_OVERFLOW_SUMMARY` markers.
    6. Malformed provider payloads (unknown category, blank package/action, non-positive timestamps, negative duration) recover cleanly with `MALFORMED_PAYLOAD_RECOVERED` without corrupting subsequent monotonic comparisons.
    7. Duplicate and out-of-order monotonic timestamps are preserved and flagged (`DUPLICATE_TIMESTAMP`, `OUT_OF_ORDER_TIMESTAMP`).
    8. Session cancellation/restart cleanly invokes `stop()` on replaced handles and resets event `sequenceNumber` counters.
    9. Inspector process-death recovery (`reconcileAfterProcessRestartOrResume`) transitions stale `ACTIVE` sessions to `INTERRUPTED`.
    10. `PrivacyRedactor` strips Bearer tokens, JWTs, cookies, passwords, emails, and query strings from both persisted Room `RuntimeEvent`s and exported `.jsonl` files.
    11. Storage quota cap (`maxEventsForProject = 12`) retains only the newest 12 events, and `clearTracesForProject` deletes all sessions and events.
  - **`RuntimeMonitorUiTest`**:
    - Compact portrait (`411x891dp`) `RuntimeMonitorScreen`: capability matrix, mandatory consent dialog cancel/confirm gate, live redacted event ingestion, and modal normalized event inspector.
    - Wide (`960x720dp`) `RuntimeMonitorScreen`: side-by-side layout with persistent detail inspector panel.
    - `WorkspaceScreen` Execution tab: renders truthfulness summary and navigates to `RuntimeMonitorScreen`.
    - `SampleInstrumentedTargetActivity`: Robolectric lifecycle setup/teardown verification with `AuthorizedProbeBus`.

---

## 7. Known Unsupported Cases & Out-of-Scope Boundaries
- **Arbitrary Release APKs**: Method entry/exit, caught exceptions, private file/DB I/O, UI callbacks, and HTTP metadata remain `UNAVAILABLE` for external release-signed APKs on non-rooted stock Android.
- **No Unconsented Background Monitoring**: Collection runs only after explicit user confirmation in `RuntimeConsentDialog`, exposes a persistent Stop button, and automatically reconciles interrupted sessions.
- **Parts 10–14 Excluded**: Source/bytecode click-through synchronization, static call-graph linking to runtime hits, live patching, and APK rebuilding are strictly out of scope for Part 09.

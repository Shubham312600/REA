# Shizuku Integration Guide — REA / APK Inspector Studio

> **Truthfulness Notice (`v2.0.121`, `versionCode: 223`):** Shizuku integration is source-staged in `native/android/plugins/ReaShizukuPlugin.kt`, `native/android/services/ReaShizukuSupport.kt`, and `scripts/inject-android-plugins.mjs`. **Maven resolution in GitHub Actions CI (`dev.rikka.shizuku:api` & `dev.rikka.shizuku:provider`) and real ADB/Root device tests have not yet run inside this container.**

## 1. Official References
- Shizuku project: <https://github.com/RikkaApps/Shizuku>
- Shizuku API developer guide: <https://github.com/RikkaApps/Shizuku-API>
- User onboarding guide: <https://shizuku.rikka.app/>

## 2. Reproducible Gradle & Manifest Injection
All Shizuku wiring is managed deterministically by `scripts/inject-android-plugins.mjs` (never via manual edits to a generated `android/` directory):

- **Pinned Maven version:** `DEFAULT_SHIZUKU_API_VERSION = '13.1.5'` (strict semver override supported via `REA_SHIZUKU_API_VERSION` env var).
- **Dependencies injected once** (guarded by `// REA_SHIZUKU_DEPENDENCIES`):
  - `implementation "dev.rikka.shizuku:api:${version}"`
  - `implementation "dev.rikka.shizuku:provider:${version}"`
- **Package visibility query injected once** (guarded by `<!-- REA_SHIZUKU_QUERY -->`):
  - `<package android:name="moe.shizuku.privileged.api" />`
- **Manifest provider injected once** (guarded by `<!-- REA_SHIZUKU_PROVIDER -->`):
  - `rikka.shizuku.ShizukuProvider` with `android:authorities="${applicationId}.shizuku"`
- **Idempotency:** Covered by `src/features/localExecution/tests/androidInjector.test.ts` and `src/features/localExecution/tests/reaShizukuPlugin.test.ts`.
- **Licensing:** Shizuku API is Apache-2.0 licensed. REA retains its own branding, package ID (`com.aistudio.apkinspector.vkmqtr`), and icons.

## 3. Native Plugin Surface (`ReaShizukuPlugin.kt`)
Exposed Capacitor `@PluginMethod` calls:
- `getShizukuStatus` — installed, binder alive, authorized, backend identity/UID, API version
- `checkShizukuPermission` — exact live permission check without prompting
- `requestShizukuPermission` — user-triggered explicit permission request only
- `getShizukuBackendIdentity` — maps `Shizuku.getUid()`:
  - `2000` → `SHIZUKU_ADB`
  - `0` → `SHIZUKU_ROOT`
  - any other value → `UNKNOWN`
- `getOperationRegistry` — exposes the fixed allowlisted operation IDs and constraints
- `checkShizukuCapability` — per-operation live capability probe returning exact `CapabilityState`
- `invokeRegisteredOperation` — strictly validates operation ID, typed arguments, confirmation tier, timeout, and response byte cap
- `readBoundedLogcat` — bounded, redacted logcat slice where backend identity permits
- `cancelActiveOperations` — immediately cancels pending operations (including on binder death)
- `addBinderLifecycleListener` / `removeBinderLifecycleListener` — forwards binder-received and binder-dead events to TypeScript
- `checkHealth` — standardized per-plugin health probe

## 4. Connection Lifecycle & State Mapping
REA **never** equates "Shizuku app installed" with "service running" or "REA authorized". Every state maps deterministically:
- `NOT_INSTALLED` — `moe.shizuku.privileged.api` not present on device.
- `SERVICE_NOT_RUNNING` — Shizuku manager installed, Binder not alive.
- `AUTHORIZATION_REQUIRED` — Binder alive, REA not yet granted permission.
- `PERMISSION_REVOKED` — user revoked REA permission in Shizuku manager.
- `AVAILABLE` / `AVAILABLE_WITH_LIMITS` — Binder alive, authorized, and exact capability probe passed for active UID (`2000` or `0`).
- `UNSUPPORTED_ON_DEVICE` — Android version, SELinux, or OEM policy blocks the operation.
- `TEMPORARILY_UNAVAILABLE` — Binder died mid-session or app background transition invalidated state.

On **binder death** or **activity resume**, REA immediately marks Shizuku capabilities unavailable, cancels active operations, and falls back to **Standard** mode only where the Standard provider supports the operation.

## 5. Non-Root (ADB) vs. Root Startup
- **Non-root (Android 11+):** Users start Shizuku themselves using Wireless Debugging pairing/startup in Android Developer Options + the Shizuku manager app. On older Android versions, USB ADB from a computer may be required. Shizuku must typically be restarted after reboot.
- **Rooted devices:** Users may start Shizuku in root mode via their existing root manager. Root is **never** required for Standard or Shizuku ADB mode.
- **REA boundaries:** REA **never** asks for ADB pairing codes, wireless debugging ports, Magisk/root passwords, or root credentials, and never attempts to start Shizuku silently on unrooted devices.

## 6. ADB vs. Root Capability Matrix
| Operation | Standard | Shizuku ADB (`UID 2000`) | Shizuku Root (`UID 0`) |
|---|---|---|---|
| Install APK via `PackageInstaller` | Yes (user prompt) | Not needed | Not needed |
| Launch exported Activity | Yes | Yes where supported | Yes where supported |
| `PACKAGE_LIST_LAUNCHER_VISIBLE` | Yes (`<queries>`) | Yes | Yes |
| `PACKAGE_GET_DETAILS` | Yes (visible apps) | Broader if permitted | Broader if permitted |
| `PACKAGE_INSTALL_STATUS` | Yes (REA sessions) | Yes | Yes |
| `PACKAGE_FORCE_STOP_SELECTED` | No | Probe-gated + explicit confirm | Probe-gated + explicit confirm |
| `PACKAGE_CLEAR_DATA_SELECTED` | No | Disabled by default + strong confirm | Disabled by default + strong confirm |
| `LOGCAT_READ_BOUNDED` | No | Probe-gated + explicit confirm + redaction | Probe-gated + explicit confirm + redaction |
| `DEVICE_COMPONENT_STATE_READ` | Limited | Probe-gated | Probe-gated |
| `DEVICE_RESOURCE_SNAPSHOT` | Yes (public APIs) | Not required | Not required |
| UI Automation (`Accessibility`) | User opt-in | Not a replacement | Not a replacement |
| Screen Capture (`MediaProjection`) | User consent | Not a replacement | Not a replacement |
| Read other apps' private `/data` | No | No | Prohibited in REA design |
| Arbitrary shell execution | **Prohibited** | **Prohibited** | **Prohibited** |

## 7. Updating the Shizuku Dependency Version
1. Confirm the new release on <https://github.com/RikkaApps/Shizuku-API> and Maven Central.
2. Test CI resolution via `REA_SHIZUKU_API_VERSION=<x.y.z>` in a branch run of `.github/workflows/android-apk.yml`.
3. Update `DEFAULT_SHIZUKU_API_VERSION` in `scripts/inject-android-plugins.mjs`, verify `androidInjector.test.ts` and `reaShizukuPlugin.test.ts`, and bump REA version/`versionCode`.

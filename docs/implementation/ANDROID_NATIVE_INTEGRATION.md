# Native Android Integration — Architecture Decision & Build Specification

**Date:** 2026-12-25 (UTC)  
**App Version:** `1.18.0` (`versionCode: 21`)  
**Active Engine in This Workspace:** **`BROWSER_ONLY`** (no Kotlin, Gradle, or Android SDK host files exist in this container).

---

## 1. Architecture Decision (Section 1)

**Chosen Model:** Retain the **browser-only React/Vite SPA** as the primary offline-first static workstation, with an **optional, separately maintained native Android companion/host** communicating solely through the strict allowlisted contract in `src/core/nativeBridge.ts`.

| Option | Pros | Cons / Risks | Decision |
|---|---|---|---|
| **Browser-only SPA + optional native companion** | Keeps static analysis sandboxed, portable, and zero-permission; native host is isolated and policy-reviewed independently. | Device-only capabilities remain `blocked-by-platform` when running solely in a browser. | **Selected.** |
| **Embed UI in WebView with broad JS bridge** | Single UI codebase. | Untrusted imported HTML/XML/JS inside an inspector risks XSS-to-native escalation if bridge exposure is overly broad. | Rejected unless strictly origin-pinned and session-bound via `validateNativeBridgeMessage()`. |
| **Capacitor/PWA claiming native parity** | Fast packaging. | PWAs cannot invoke `PackageInstaller`, Android Keystore, or SAF persisted tree grants for arbitrary APKs. | Rejected (misrepresents platform limits). |

---

## 2. Native Capability Candidates & Permission Policy (Sections 2–3)

Every native permission must be **least-privilege**, **just-in-time**, and **non-blocking** to static analysis if denied or revoked:

| Capability | Android API | Permission Required | Status in Browser |
|---|---|---|---|
| Read-only APK / document intake | Storage Access Framework (`ACTION_OPEN_DOCUMENT`) | None (per-URI user grant) | Fallback: `<input type="file">` |
| Persisted workspace folder export | `ACTION_OPEN_DOCUMENT_TREE` + `takePersistableUriPermission` | None (user-selected tree) | Unavailable |
| Authorized test-build launch | Explicit `Intent` / `PackageManager` with `<queries>` | Scoped `<queries>` only (no `QUERY_ALL_PACKAGES`) | `blocked-by-platform` |
| Screenshot import | SAF picker / Photo Picker | None | Active via manual file attach |
| Authorized screen capture | `MediaProjection` | Explicit user consent per session | `blocked-by-platform` |
| Prohibited / Not Requested | `MANAGE_EXTERNAL_STORAGE`, `QUERY_ALL_PACKAGES`, `BIND_ACCESSIBILITY_SERVICE`, `PACKAGE_USAGE_STATS`, `REQUEST_INSTALL_PACKAGES` | **Never requested by default** | `NOT_REQUESTED` |

---

## 3. Bridge Security Invariants (Section 4)

Enforced in `src/core/nativeBridge.ts`:
1. **Strict Origin Allowlist:** Rejects messages from any origin not explicitly pinned (e.g. `https://appassets.androidplatform.net`). Imported APK HTML/SVG/XML runs sandboxed and can never invoke privileged commands.
2. **Lifecycle-Bound Session Token:** Every request requires the host-issued `sessionToken` bound to the active foreground session.
3. **Command Allowlist Only:** Only 6 explicit commands are permitted (`GET_CAPABILITY_SNAPSHOT`, `SAF_PICK_FILE`, `SAF_GET_PERSISTED_GRANTS`, `EXPORT_WORKSPACE_FILE`, `REQUEST_LAUNCH_AUTHORIZED_APP`, `IMPORT_SCREENSHOT`). Unknown commands, arbitrary filesystem access, and shell execution are unconditionally rejected.
4. **Payload Ceiling:** Rejects serialized messages exceeding `64 KiB` (`MAX_BRIDGE_MESSAGE_BYTES`).
5. **Non-Leaking Logs:** Error messages never echo raw request payloads or tokens.

---

## 4. Storage Separation (Section 5)

- **Browser:** 4 isolated IndexedDB databases (`apk_inspector_studio_db`, `apk_inspector_editor_db`, `apk_inspector_live_update_db`, `apk_inspector_advanced_db`).
- **Native Android Host (future):** SAF URIs with explicit handling for revoked grants (`SecurityException`), moved/deleted documents, and removable storage unmount. Never conflated with IndexedDB paths.

---

## 5. Native Build & Release Specification (Section 6)

For a future native Android host repository (not present in this web container):
- **Minimum / Target SDK:** `minSdk = 26` (Android 8.0), `targetSdk = 35` (Android 15), `compileSdk = 35`.
- **Toolchain:** Kotlin `2.1.x`, Gradle `8.10+`, Android Gradle Plugin `8.7+`, Java `17`.
- **ABIs:** `arm64-v8a` primary (include `armeabi-v7a` / `x86_64` only if native helpers require them).
- **Signing:** Release signing keys stay outside source control (CI secret store or hardware-backed Android Keystore). Never ship a debug-signed build as a stable release.
- **Verification Gate:** No native feature may be marked `READY` in `src/core/capabilities.ts` until verified on an emulator and at least one physical Android device.

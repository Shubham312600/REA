# Isolated Host Rebuild Service Specification (v1.0)

> **Status:** Protocol specification and fail-closed TypeScript client contract (`src/engines/hostRebuildClient.ts`) are implemented. **No host rebuild server is bundled, hosted, or deployed by REA.** Running real APK reconstruction, resource compilation, Smali assembly, `zipalign`, and `apksigner` requires an external user-controlled host with pinned Android build tools.

## 1. Boundary & Trust Model

- **Browser / Android WebView cannot run JVM build tools safely.** By default, REA uses `createBrowserUnavailableRebuildAdapter()` and reports Stages 3–10 as `UNAVAILABLE`.
- **Opt-in only:** Users must explicitly configure and enable a trusted HTTPS endpoint (or local `http://localhost` / `http://127.0.0.1` / `http://[::1]` loopback host).
- **No ambient credentials:** Optional bearer tokens are kept in memory only and stripped/redacted from all logs and error responses.
- **No plaintext keystores over the wire:** The `SigningProfileSummary` contract explicitly rejects `password`, `storePassword`, `keyPassword`, `privateKey`, `privateKeyPem`, `keystoreBytes`, and `secret` keys. Signing must happen on the host using its own OS keychain, HSM, or interactive local prompt.
- **Zero silent fallback:** Any HTTP error, timeout, malformed schema, or missing artifact metadata fails closed with a typed error.

## 2. Companion Service Endpoints

### `GET /health`
Verifies reachability and reports the pinned toolchain versions available on the host.

**Headers (optional):** `Authorization: Bearer <ephemeral-token>`

**Response `200 OK`:**
```json
{
  "ok": true,
  "toolchainVersion": "android-build-tools-35.0.0",
  "tools": ["aapt2", "apktool", "baksmali", "smali", "zipalign", "apksigner"]
}
```

### `POST /v1/rebuild/stage`
Executes a single stage of the 10-stage pipeline (`RECONSTRUCT_STAGING`, `COMPILE_RESOURCES`, `ASSEMBLE_SMALI`, `PACKAGE_APK`, `ALIGN_APK`, `SIGN_APK`, `VERIFY_OUTPUT`).

**Request body (UTF-8 JSON, bounded by client `maxPayloadBytes` — default 2 MiB):**
```json
{
  "protocolVersion": "1.0",
  "stage": "COMPILE_RESOURCES",
  "projectId": "proj_123",
  "sourceApkSha256": "<64-char hex>",
  "sourcePackageName": "com.example.app",
  "sourceSigningCertSha256": "<64-char hex or null>",
  "signingProfile": {
    "profileId": "debug_local",
    "label": "Local Debug Profile",
    "kind": "DEBUG_TEST",
    "certSha256": "<64-char hex or null>",
    "keyCustody": "OS_KEYCHAIN"
  },
  "revisions": []
}
```

**Success response `200 OK`:**
```json
{
  "ok": true,
  "detail": "Compiled resources cleanly.",
  "output": {
    "packageName": "com.example.app",
    "versionCode": 12,
    "versionName": "1.2.0",
    "byteSize": 4194304,
    "sha256Hex": "<64-char hex>",
    "signatureValid": true,
    "signingCertSha256": "<64-char hex>",
    "zipIntegrityOk": true,
    "supportedAbiSet": ["arm64-v8a"],
    "changedPaths": ["res/values/strings.xml"]
  }
}
```
(`output` is required on `VERIFY_OUTPUT` and optional on earlier stages.)

**Failure response (`4xx` / `5xx`):**
```json
{
  "ok": false,
  "code": "AAPT2_COMPILE_FAILED",
  "message": "Resource compilation failed (redacted human-readable reason)."
}
```

### `DELETE /v1/rebuild/job/:id`
Recommended companion endpoint to allow immediate cancellation and cleanup of ephemeral job directories on the host.

## 3. Mandatory Host Security Requirements

1. **Ephemeral isolated workspace:** Execute each job in a dedicated temporary directory (or rootless container) and delete it immediately after completion, failure, or cancellation.
2. **Pinned toolchain versions:** Record exact tool versions and checksums (`aapt2`, `apktool`/`baksmali`/`smali`, `zipalign`, `apksigner`, JDK).
3. **Strict argument arrays:** Invoke binaries using `execFile` / `ProcessBuilder` argument lists — never shell string interpolation.
4. **Canonical path enforcement:** Reject any revision path containing traversal segments (`..`), absolute roots, backslashes, or null bytes before writing to disk.
5. **Resource caps:** Enforce CPU time, memory, output disk quota, and maximum concurrent jobs to guard against decompression bombs or crafted Smali inputs.
6. **Secret hygiene:** Never log bearer tokens, keystore paths, or signing credentials.

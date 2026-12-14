# Security Baseline — APK Inspector Studio

## 1. Threat Model

Every user-imported APK, archive entry, manifest, bytecode file, resource table, script, or native shared library is treated as **untrusted input**. The workstation must remain safe even when inspecting intentionally malformed or malicious APKs.

## 2. Non-Negotiable Invariants (`SecurityPolicy`)

- **No Automatic Installation or Execution**: Imported APKs are never installed or launched automatically. `REQUEST_INSTALL_PACKAGES` is not declared.
- **No Dynamic Code Loading (DCL)**: Extracted `.dex`, `.jar`, `.apk`, or `.so` files are never loaded into the APK Inspector Studio process via `DexClassLoader`, `PathClassLoader`, or `System.load()`.
- **No Script or Native Binary Execution**: Scripts or native binaries discovered inside an archive are treated strictly as inert byte streams.
- **Read-Only Original Sources**: Original user-selected files obtained via Android Storage Access Framework (SAF) remain read-only. Future editing phases must operate exclusively on app-private working copies.
- **No Accessibility Workarounds**: Accessibility Services are never declared or used to bypass Android cross-app sandboxing.
- **Root Is Optional and Never Required**: Standard analysis operates entirely as an unprivileged Android app.
- **Backup Disabled**: `android:allowBackup="false"` is configured in `AndroidManifest.xml` so app-private working copies and diagnostic logs are not silently synced to external cloud backup providers.

## 3. Canonical Path Validation (`SafePathValidator`)

Before any future archive extractor writes a file inside `filesDir/workspaces/<projectId>`, `SafePathValidator.resolveSafeChild(...)` enforces:

1. Rejects blank paths, null bytes (`\u0000`), and ASCII control characters (`< 0x20`).
2. Rejects leading `/`, Windows drive prefixes (`C:`), and backslashes (`\`).
3. Rejects any `.` or `..` path segment.
4. Enforces `maxEntryPathLength` (default 512) and `maxDirectoryDepth` (default 32).
5. Resolves `canonicalFile` for both root and candidate paths and verifies the candidate path starts with `canonicalRoot.path + File.separator` — preventing sibling prefix collisions (e.g., `/workspaces/proj` vs `/workspaces/proj2`).

## 4. Resource Limits & Zip-Bomb Guards (`SecurityLimits`)

Configurable presets persisted in DataStore guard against decompression bombs and memory exhaustion:

| Preset | Max APK Size | Max Archive Entries | Max Total Extracted | Max Single Entry |
| --- | --- | --- | --- | --- |
| Conservative | 100 MB | 10,000 | 512 MB | 64 MB |
| Standard (Default) | 250 MB | 25,000 | 1 GB | 128 MB |
| Workstation | 512 MB | 60,000 | 2 GB | 256 MB |

Exceeding any configured limit yields a typed `AppError.ResourceLimitExceeded` with a diagnostic ID rather than an unhandled OOM or storage crash.

## 5. Permission Policy (Least Privilege)

- **Zero Broad Storage Permissions**: `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, and `MANAGE_EXTERNAL_STORAGE` are not declared or requested.
- **SAF Only**: User file selection (Part 02) and diagnostic log export (Part 01) use Android Storage Access Framework (`ACTION_OPEN_DOCUMENT` / `ACTION_CREATE_DOCUMENT`).
- **Offline by Default**: `INTERNET` is not declared in Part 01.
- **Transparent Audit**: Settings includes a live **Permissions & Capability Audit** reading the actual runtime manifest permission set.

## 6. Redacted Observability & Local Crash Safety

- All log lines pass through `LogRedactor.redact(...)` before in-memory storage, file persistence, or SAF export.
- Redaction rules scrub bearer/authorization headers, key/value secrets (`api_key`, `token`, `secret`, `password`, `keystore`, `private_key`), JWTs, email addresses, `content://` URIs, external user file paths (`/storage/emulated/...`, `/sdcard/...`), and 32+ character hex secrets.
- `LocalCrashHandler` captures uncaught exceptions into a redacted `last_crash.txt` summary in app-private storage before delegating to the platform handler.
- Users can disable logging, adjust minimum severity, clear stored logs, or export redacted logs via SAF from the **Diagnostics Console**.

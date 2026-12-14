# APK Import and Validation (Part 03)

## Supported Formats & Exact Limitations

- **`.apk` (Standard Android Package)**: Full ZIP signature, EOCD, path safety, resource limits, binary `AndroidManifest.xml` (`AXML`), DEX magic/count, `resources.arsc` presence/simple `@string` label lookup, and native ABI (`lib/<abi>/*.so`) extraction.
- **`.apks` (Split APK Archive)**: Outer ZIP validation + safe canonical extraction of nested `.apk` files under app-private `splits/`. Identifies base APK, configuration splits (`config.*` / `split_config.*`), and feature splits; validates every inner APK independently; enforces matching `packageName` and `versionCode`; rejects missing or duplicate base APKs.
- **`.xapk` (XAPK Container)**: Validates outer ZIP, optional `manifest.json` (informational only — paths inside `manifest.json` are never trusted as output paths), and every nested `.apk` using the same split pipeline. OBB expansion files (`.obb`) are retained inside the archived source copy and surfaced as a non-fatal warning rather than unpacked or installed.
- **Unsupported**: Non-ZIP containers, arbitrary `.zip`/`.aab` files without supported extension/structure, unsupported ZIP compression methods (anything other than `STORED` or `DEFLATED`), APK installation, APK execution, and DEX/Smali decompilation (planned for Part 04+).

## Parser & Library Choices

- **Pure-Kotlin Streaming ZIP Scanner (`SafeArchiveScanner`)**: Built exclusively on JDK `java.util.zip` + custom counting `InputStream` (zero third-party dependencies). Measures true decompressed bytes and actual compressed bytes consumed from disk even when ZIP data descriptors omit `compressedSize`.
- **Pure-Kotlin Binary Manifest Parser (`BinaryManifestParser`)**: Built in-project (zero third-party dependencies, project-owned). Decodes `RES_XML_TYPE`, UTF-8/UTF-16LE `RES_STRING_POOL_TYPE`, `RES_XML_RESOURCE_MAP_TYPE`, and `RES_XML_START_ELEMENT_TYPE` chunks plus bounded `RES_TABLE_TYPE` lookup in `resources.arsc`. Avoids Android `PackageManager.getPackageArchiveInfo()` OEM variance and runs identically on Android and JVM tests.
- **JSON Parsing (`org.json.JSONObject`)**: Android standard library for optional XAPK `manifest.json` inspection.

## Storage Strategy

- **Copy to App-Private Workspace + Retain Read-Only SAF Reference**:
  - Requests `takePersistableUriPermission(FLAG_GRANT_READ_URI_PERMISSION)` when supported by the SAF provider.
  - Streams the source document once into `files/workspaces/<projectId>/staging/` while computing SHA-256 and enforcing size caps.
  - Promotes validated artifacts atomically into `source/`, `splits/`, and `metadata/import_summary.json` beneath `files/workspaces/<projectId>/`.
  - Original user files are never modified.
  - Any failure or user cancellation deletes the staging/project directory completely and writes zero Room records.

## Resource Limits & Safety Rules

- Configurable via Settings presets (`Conservative`, `Standard`, `Workstation`):
  - Max input APK size (`100 MB` / `250 MB` / `512 MB`)
  - Max archive entries (`10,000` / `25,000` / `60,000`)
  - Max total decompressed bytes (`512 MB` / `1 GB` / `2 GB`)
  - Max single entry bytes (`64 MB` / `128 MB` / `256 MB`)
  - Max compression ratio (`50:1` / `100:1` / `150:1` above a 64 KB floor)
  - Pre-flight free disk space check (`2x file size + 32 MB` safety buffer)
  - Canonical path validation (`SafePathValidator`) rejecting `..`, absolute paths, backslashes, control characters, and boundary escapes.

# APK Rebuild and Signing Pipeline — Feasibility Gate & Tool Evaluation

**Date:** 2026-12-25 (UTC)  
**App Version:** `1.16.0` (`versionCode: 19`)  
**Capability ID:** `cap_rebuild_sign_pipeline`  
**Current Browser Status:** **`UNAVAILABLE`** (Feasibility Gate: *Browser-only SPA cannot safely run JVM/Android build toolchains.*)

---

## 1. Execution Target Evaluation (Section 1 Feasibility Gate)

| Target | Can Run `aapt2` / `apktool` / `apksigner` / `zipalign`? | Offline Capable? | Signing Key Custody | Verdict for This Workspace |
|---|---|---|---|---|
| **Browser-only SPA** (current workspace) | **No** — no JVM, native binary execution, or Android SDK exists inside a browser sandbox. | Yes (for static analysis & preflight checks) | Browser IndexedDB/JS cannot provide OS keychain or Android Keystore isolation; plaintext passwords must never be stored. | **Preflight + contract only.** `cap_rebuild_sign_pipeline` remains `UNAVAILABLE`. No fake rebuild button. |
| **Native Android host** (Kotlin/Gradle wrapper) | Partial — `apksig` (JVM library) and Android `PackageInstaller` work natively; full `aapt2` compilation requires bundled native binaries + ABI constraints. | Yes | Android Keystore (hardware-backed where available) for app-generated keys; SAF URI read for user-supplied PKCS#12/JKS with ephemeral memory clearance. | **Recommended target** when a native Android host repository is available. |
| **Isolated backend/worker service** (ephemeral container) | **Yes** — full `apktool`, `aapt2`, `smali`/`baksmali`, `zipalign`, and `apksigner` with strict CPU/RAM/time/network isolation. | Only if self-hosted on localhost/LAN | Signing should remain client-side or use ephemeral KMS/HSM; **never** upload user release private keys to a shared remote service. | **Recommended target** for full desktop/server APK rebuilds without touching browser limitations. |

---

## 2. Toolchain Evaluation (Section 2)

No new dependencies are added to this browser SPA because none of the mature JVM/native tools can execute inside Vite/browser JS. Reference evaluation for future isolated worker or native host integration:

| Tool | License | Role | Provenance & Security Notes |
|---|---|---|---|
| **Apktool** (`iBotPeaches/Apktool`) | Apache-2.0 | Decode/rebuild resources (`aapt2` backend) & Smali orchestration | Requires JRE; pin official GitHub release JAR SHA-256; run inside sandboxed container with no network egress and read-only framework caches. |
| **`aapt2`** (Android Build Tools) | Apache-2.0 | Compile XML/resources & link manifest | Platform-specific native binary from Google Maven / Android SDK; verify official checksum; enforce strict memory & timeout limits on untrusted XML. |
| **`smali` / `baksmali`** (`google/smali`) | BSD-3-Clause | Disassemble/reassemble DEX bytecode | Pure JVM libraries; pin exact version; watch DEX API level support (v035–v040+). |
| **`zipalign`** (Android Build Tools) | Apache-2.0 | 4-byte / 16-KiB page alignment for uncompressed libs | Native binary; required before v2/v3 signing on modern Android targets. |
| **`apksigner` / `apksig`** (Android SDK) | Apache-2.0 | Sign & verify APK Signature Schemes v1/v2/v3/v4 | Official Android signing reference; verify signature after alignment; never pass passwords via world-readable command-line arguments (prefer stdin/file descriptor). |

---

## 3. Supported vs Unsupported Edit Types (Contract Boundary)

In `src/engines/rebuildPipelineEngine.ts`, preflight validation explicitly enforces:
- **Eligible for future isolated rebuild pipeline:** `DECODED_XML`, `TEXT_RESOURCE`, `SMALI` (only when `validationStatus !== 'INVALID'`).
- **Strictly rejected (fail closed):** `JAVA_LIKE_READONLY` (reconstructed pseudocode cannot be compiled), `DEX_BINARY`, `ARSC_BINARY`, `NATIVE_SO`, `SIGNING_MATERIAL`, `UNKNOWN_BINARY`.
- **Execution in browser SPA:** Even valid `DECODED_XML` / `TEXT_RESOURCE` / `SMALI` revisions stop cleanly after Stage 2 (`VALIDATE_EDITS`) with `UNAVAILABLE` at Stage 4 (`COMPILE_RESOURCES`), never emitting a bogus ZIP falsely labeled as an installable APK.

---

## 4. Signing Key Protection Policy (Section 4)

- **Debug/Test vs Release:** `SigningProfileSummary` requires an explicit `kind: 'DEBUG_TEST' | 'RELEASE'`.
- **No Plaintext Secrets:** Preflight rejects any profile containing plaintext password/key fields (`password`, `privateKeyPem`, `keystoreBytes`) and redacts secret patterns from all stage diagnostics using `sanitizeRuntimeDetail`.
- **Identity Change Warning:** Whenever `outputSigningCertSha256 !== sourceSigningCertSha256`, verification emits a `SIGNING_IDENTITY_CHANGED` warning explaining that Android will block in-place upgrades over an existing installed app with the previous certificate.
- **No Auto-Install:** Outputs require explicit user action to export and are never auto-installed.

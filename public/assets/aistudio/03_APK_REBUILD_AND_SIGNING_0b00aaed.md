# REA --- APK Rebuild and Signing Pipeline

## Objective

Add a truthful, auditable pipeline to rebuild supported APK
modifications and sign output with a key controlled by the user.

## 1. Feasibility gate

Before implementation, determine the execution target: - browser-only
implementation; - optional native Android host; - isolated
backend/worker service.

Do not assume browser JavaScript can run JVM tools or native
executables. Select a supported execution environment and document
deployment, resource limits, licensing, and offline behavior. If the
repository cannot host a safe build engine, expose a clear unavailable
capability rather than a fake rebuild button.

## 2. Tool evaluation

Evaluate mature tools such as Apktool and compatible DEX/Smali
assemblers where appropriate. Review: - license and redistribution
requirements; - supported Android build/resource versions; - maintenance
and security history; - binary provenance and checksums; - platform
compatibility; - sandboxing and update strategy.

Do not add a dependency until the chosen architecture and
proof-of-concept are documented.

## 3. Rebuild stages

Implement explicit stages: 1. validate source project and selected
revision; 2. validate supported modification types; 3. reconstruct a
clean staging tree; 4. compile resources and manifest; 5. assemble
supported Smali changes; 6. package APK; 7. align where required by the
selected toolchain; 8. sign; 9. verify signature and package metadata;
10. compare output against source and generate a report.

Each stage must produce structured diagnostics and be cancellable.
Failed stages must not leave a file presented as a valid output.

## 4. Signing key protection

-   Prefer Android Keystore when operating in a native Android host,
    subject to the intended key lifecycle.
-   For desktop/local tooling, use a secure OS-backed key store where
    available or require a user-provided key through a protected local
    workflow.
-   Never upload private keys or passwords to analytics, logs, crash
    reports, or a remote service.
-   Never commit keys, passwords, or sample production credentials.
-   Warn users that changing the signing identity can prevent updates
    over an existing installed app.
-   Clearly distinguish debug/test signing from release signing.

Do not store plaintext passwords in IndexedDB. Define how temporary key
material is cleared and what platform guarantees cannot be made.

## 5. Output verification

Verify: - APK structure and ZIP integrity; - package name and version
metadata; - expected DEX/resource changes; - signing certificate and
signature validity; - supported SDK/ABI constraints; - output hash; -
whether the signature differs from the original.

Do not claim that an output is installable merely because ZIP packaging
succeeded.

## 6. Safety and UX

Require explicit user action to rebuild and export. Do not install
output automatically. Display source hash, revision ID, toolchain
version, warnings, and signing identity. Make unsupported modifications
fail closed.

## 7. Tests

Use fixtures for text-resource edit, manifest edit, Smali edit, invalid
edit, resource compile failure, signing failure, wrong password, key
mismatch, corrupted output, unsupported framework resources,
cancellation, and interrupted jobs. Verify that private key material
never appears in logs or network requests.

## 8. Completion criteria

A rebuild capability is complete only after a clean end-to-end test
creates a verifiable APK from a fixture, verifies the signature, checks
expected modifications, and documents known limitations. If only some
edit types are supported, list them precisely.

# Isolated Host Rebuild Service Reference (`server/rebuild/`)

> **Status:** Reference contract, state machine, authorization queue, and fail-closed toolchain guard (`P1-02`). **No JVM/Android SDK build worker or signing key manager is bundled or deployed by REA.**

## Architecture Boundary
```text
REA Client
  -> HTTPS + Bearer Auth (verifyBearerTokenConstantTime)
  -> Rebuild Job Queue (createRebuildJobQueue: ownership, quota, allowlist, path checks)
  -> Disposable Isolated Worker (user-supplied rootless container with pinned aapt2/smali/zipalign/apksigner)
  -> Independent Output Verification + Short-Retention Artifact Store
  -> REA Client Download + verifyDownloadedRebuildArtifact (SHA-256 + byte-size verification)
```

## Security Guarantees Enforced Here
- Explicit allowlisted operations (`READ_ONLY_ANALYSIS`, `RESOURCE_EDIT`, `MANIFEST_EDIT`, `SMALI_DEX_EDIT`, `REPACKAGE`, `RESIGN`, `SPLIT_PROCESSING`).
- Rejects any submission containing keystore, password, private key, or shell/command fields.
- Rejects traversal, absolute, backslash, control, and Unicode Bidi characters in transformation target paths.
- Per-job owner isolation (`403 FORBIDDEN` on cross-user access), per-owner active job quotas (`429`), cancellation cleanup (`workerCleanedUp: true`), and automatic expiry (`410 ARTIFACT_EXPIRED`).
- `createUnconfiguredToolchainRunner()` always fails closed with `503 TOOLCHAIN_NOT_DEPLOYED` instead of fabricating outputs.

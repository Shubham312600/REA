# Isolated Host Rebuild Service (`server/rebuild/`)

> **Status:** Runnable authenticated reference server (`hostServer.ts`), safe `execFile` Android toolchain probe (`toolchainRunner.ts`), rootless worker recipe (`Dockerfile`), contract (`contracts.ts`), and job queue (`jobQueue.ts`). **No signing keys or Android SDK binaries are bundled inside REA itself**; deploy this service on your own Linux/Docker host with `REA_REBUILD_BEARER_TOKEN` set.

## Files
- `contracts.ts` — Allowlisted operations, state machine transitions, forbidden submission fields.
- `jobQueue.ts` — Owner-isolated queue, per-owner quotas, TTL expiry, constant-time Bearer token check.
- `toolchainRunner.ts` — Safe `execFile` probe for `java`, `aapt2`, `apktool`, `baksmali`, `smali`, `zipalign`, and `apksigner`.
- `hostServer.ts` — Standalone Node HTTP server exposing `GET /health`, `POST /v1/rebuild/stage`, `POST /v1/rebuild/jobs`, `GET /v1/rebuild/jobs/:id`, and `POST /v1/rebuild/jobs/:id/cancel`.
- `Dockerfile` — Rootless container recipe pinning OpenJDK 17, Android Build Tools 35.0.0, and Apktool 2.10.0.

## Architecture Boundary
```text
REA Client
  -> HTTPS + Bearer Auth (verifyBearerTokenConstantTime)
  -> hostServer.ts + Rebuild Job Queue (owner derived server-side, quota, allowlist, path checks)
  -> Disposable Isolated Worker (user-supplied rootless container with pinned aapt2/smali/zipalign/apksigner)
  -> Independent Output Verification + Short-Retention Artifact Store
  -> REA Client Download + verifyDownloadedRebuildArtifact (SHA-256 + byte-size verification)
```

## Security Guarantees Enforced Here
- Explicit allowlisted operations (`READ_ONLY_ANALYSIS`, `RESOURCE_EDIT`, `MANIFEST_EDIT`, `SMALI_DEX_EDIT`, `REPACKAGE`, `RESIGN`, `SPLIT_PROCESSING`).
- Rejects any submission containing keystore, password, private key, or shell/command fields.
- Rejects traversal, absolute, backslash, control, and Unicode Bidi characters in transformation target paths.
- Per-job owner isolation (`403 FORBIDDEN` on cross-user access), owner identity derived solely from the server auth context, per-owner active job quotas (`429`), cancellation cleanup (`workerCleanedUp: true`), and automatic expiry (`410 ARTIFACT_EXPIRED`).
- Strict origin allowlist (`REA_REBUILD_ALLOWED_ORIGIN`); never emits wildcard `*` CORS on authenticated endpoints.
- Fails closed with `503 TOOLCHAIN_NOT_DEPLOYED` when no Android build worker is wired or installed.

# Isolated Host Rebuild Service (`server/rebuild/`)

> **Status:** Runnable authenticated reference server (`hostServer.ts`), confined chunked artifact store (`artifactStore.ts`), allowlisted 8-stage executor (`stageExecutor.ts`), safe `execFile` Android toolchain probe (`toolchainRunner.ts`), rootless worker recipe (`Dockerfile`), contract (`contracts.ts`), and job queue (`jobQueue.ts`). **No signing keys or Android SDK binaries are bundled inside REA itself**; deploy this service on your own Linux/Docker host with `REA_REBUILD_BEARER_TOKEN` and `REA_REBUILD_WORKSPACE_ROOT` set.

## Files
- `contracts.ts` — Allowlisted operations, state machine transitions, forbidden submission fields.
- `jobQueue.ts` — Owner-isolated queue, per-owner quotas, TTL expiry, constant-time Bearer token check.
- `artifactStore.ts` — Confined workspace store supporting chunked binary uploads, SHA-256 + byte-size verification, streaming downloads with HTTP `Range`, symlink-safe path checks, owner isolation, and TTL cleanup.
- `toolchainRunner.ts` — Safe `execFile` probe for `java`, `aapt2`, `apktool`, `baksmali`, `smali`, `zipalign`, and `apksigner`.
- `stageExecutor.ts` — Allowlisted executor for all 8 stages (`DECODE_AND_STAGE`, `APPLY_EDITS`, `REBUILD_RESOURCES`, `ASSEMBLE_DEX`, `PACKAGE_APK`, `ZIPALIGN` with 4-byte & 16 KiB `-P 16` verify, `SIGN_APK` via server-side `--ks-pass env:<VAR>` + independent verify, and `VERIFY_OUTPUT` with cert digest/scheme parsing).
- `hostServer.ts` — Standalone Node HTTP server exposing:
  - `GET /health`
  - `POST /v1/rebuild/stage`
  - `POST /v1/rebuild/jobs`, `GET /v1/rebuild/jobs/:id`, `POST /v1/rebuild/jobs/:id/cancel`
  - `POST /v1/rebuild/uploads`, `PUT /v1/rebuild/uploads/:id/chunks/:idx`, `POST /v1/rebuild/uploads/:id/finalize`
  - `GET /v1/rebuild/artifacts/:id`, `GET /v1/rebuild/artifacts/:id/download` (`Range` supported), `DELETE /v1/rebuild/artifacts/:id`
- `Dockerfile` — Rootless container recipe pinning OpenJDK 17, Node 22, `tsx@4.23.16`, Android Build Tools 35.0.0, Apktool 2.10.0, and Smali 2.5.2, with writable `/home/rea/workspace` and `/health` `HEALTHCHECK`.
- `docker-compose.yml` — Hardened rootless Compose recipe (`read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`, loopback-bound `127.0.0.1:4100`, no container RAM cap, and runtime-only secrets).

## Security Guarantees Enforced Here
- Explicit allowlisted operations and stages; zero shell invocation (`execFile` with `shell: false`).
- Rejects any submission/stage payload containing keystore, password, private key, or shell/command fields.
- `SIGN_APK` resolves signing profiles exclusively on the server (`REA_SIGNING_PROFILES_JSON` referencing environment variable names via `--ks-pass env:<VAR>`) and independently verifies output via `apksigner verify --verbose --print-certs`.
- `ZIPALIGN` defaults to 16 KiB native page alignment (`-P 16 4`) and runs independent `zipalign -c -v` verification before succeeding.
- `APPLY_EDITS` validates per-file SHA-256, rejects stale `META-INF/*.{SF,RSA,DSA,EC,MF}` and key/cert extensions, blocks symlink escapes via `realpathSync`, and writes atomically.
- Per-job and per-artifact owner isolation (`403 FORBIDDEN`), constant-time Bearer auth (`401`), TTL expiry (`410`), and strict CORS origin allowlist (never wildcard `*`).
- Fails closed with `503 TOOLCHAIN_NOT_DEPLOYED` when required Android build tools are absent.

## Batch 8 — Deploy & Verify on Linux / Docker
1. **Start the worker** from the repository root with a freshly generated runtime token (never commit secrets):
   ```bash
   export REA_REBUILD_BEARER_TOKEN="$(openssl rand -hex 32)"
   export REA_REBUILD_ALLOWED_ORIGIN="https://your-rea-origin.example"
   docker compose -f server/rebuild/docker-compose.yml up -d --build
   ```
2. **Verify `/health` reports `deployed: true`** (confirms `java`, `aapt2`, `zipalign`, and `apksigner` are detected inside the container):
   ```bash
   curl -fsS http://127.0.0.1:4100/health | jq .
   ```
3. **Terminate TLS** in front of `127.0.0.1:4100` (Caddy, Nginx, or cloud ingress) before connecting from a remote browser/mobile device. *(Loopback HTTP `http://127.0.0.1:4100` is allowed only on the same machine.)*
4. **Connect in REA Build Studio:** Open **Build Studio → Host Worker Session**, paste your HTTPS endpoint URL and ephemeral Bearer token (held in memory only), and click **Probe Toolchain** to record `OBSERVED_HOST` evidence.
5. **Confirm auth fails closed** (expected HTTP `401`):
   ```bash
   curl -i -X POST http://127.0.0.1:4100/v1/rebuild/stage -H 'Content-Type: application/json' -d '{}'
   ```

## GitHub Codespaces Quick Start (Free `x86_64` + 4 GB RAM for 200 MB APKs)
1. On GitHub, open your repository → **Code → Codespaces → Create codespace on `main`** (`.devcontainer/devcontainer.json` enables Docker-in-Docker and forwards port `4100`).
2. In the Codespace terminal, run:
   ```bash
   bash scripts/start-codespace-worker.sh
   ```
   *(To connect from the Capacitor Android APK instead of the hosted web app, pass `REA_REBUILD_ALLOWED_ORIGIN="https://localhost" bash scripts/start-codespace-worker.sh`.)*
3. Copy the forwarded HTTPS URL for port `4100` from the **Ports** tab and the printed ephemeral **Session Token**, then paste both into **REA Build Studio → Host Worker Session** and click **Probe Toolchain**.
4. **Stop the Codespace** when you finish so you preserve your free monthly hours. *(If using a `Public` port visibility for mobile browser testing, always keep the worker protected by the ephemeral Bearer token.)*

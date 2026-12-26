# Self-Hosted Docker Android Emulator Stack & Gateway (`server/emulator/`)

> **Truthfulness Notice:** This directory ships the open-source Docker Compose profiles, hardened gateway Dockerfile, and authenticated HTTP/WebSocket streaming gateway (`gatewayCore.ts`, `gatewayServer.ts`). Live Android container execution, binder/ashmem kernel modules, `/dev/kvm`, and real ADB/scrcpy transport run on **your own Linux Docker host** — not inside this browser workstation container.

## Profiles
- **Default (`redroid`):** Fast containerized AOSP (`redroid/redroid:14.0.0-latest`) with lower RAM/CPU overhead. Requires Linux binder/ashmem kernel modules (`binder_linux`, `ashmem_linux`).
- **Optional (`qemu-kvm`):** Official AVD emulator (`budtmo/docker-android:emulator_14.0`) for Linux hosts with hardware virtualization (`/dev/kvm`).

## Quick Start (On Your Linux Docker Host)
```bash
cd server/emulator
cp .env.example .env
# Edit .env and set EMULATOR_PAIRING_TOKEN to a strong random value (openssl rand -hex 32)
# Set EMULATOR_ALLOWED_ORIGINS to your REA web workstation / Android WebView origins.

# Default Redroid stack:
docker compose --profile redroid up -d

# Or optional QEMU/KVM stack (set EMULATOR_BACKEND=qemu-kvm and EMULATOR_ADB_HOST=qemu-android:5555 in .env):
docker compose --profile qemu-kvm up -d rea-emulator-gateway qemu-android
```

Always front port `8787` with a TLS reverse proxy (Caddy, nginx, Traefik, or Tailscale/WireGuard) when connecting from remote devices or browsers. The REA client blocks plain `http://` URLs for non-loopback hosts unless private LAN HTTP is explicitly enabled.

## Gateway Endpoints
- `GET /health` — minimal unauthenticated liveness check
- `GET /v1/capabilities` — authenticated host capabilities (`apiLevel`, `supportedAbis`, backend engine, quotas)
- `GET /v1/sessions` / `POST /v1/sessions` — list/create owner-scoped emulator sessions
- `GET /v1/sessions/:id` — inspect owned session state
- `POST /v1/sessions/:id/boot` — transition session to `BOOTING` → `RUNNING` via backend adapter
- `POST /v1/sessions/:id/apk` — validate and install uploaded APK metadata/payload (SHA-256 verified, retains previous APK for rollback)
- `POST /v1/sessions/:id/launch` — validate package/activity and launch app via backend adapter
- `POST /v1/sessions/:id/input` — forward allowlisted structured input (`TOUCH`, `SCROLL`, `TEXT`, `KEY`, `BUTTON`)
- `GET /v1/sessions/:id/logcat?afterSeq=N` — fetch sequenced, redacted ring-buffer logcat lines
- `POST /v1/sessions/:id/screenshot` — capture PNG frame from backend adapter (returns honest `503` when no ADB adapter is attached)
- `POST /v1/sessions/:id/captures` — record capture metadata (bounded duration/bytes)
- `POST /v1/sessions/:id/ws-ticket` — mint single-use 30-second WebSocket upgrade ticket (keeps long-lived pairing tokens out of WebSocket URLs)
- `POST /v1/sessions/:id/stop` / `POST /v1/sessions/:id/wipe` — cleanly terminate/wipe session
- `WS /v1/sessions/:id/stream` — live state/video frames down, structured input events up
- `WS /v1/sessions/:id/logcat` — live sequenced redacted logcat stream

## Security Safeguards Enforced
- Constant-time Bearer token verification (`timingSafeEqual`) + single-use expiring WS tickets.
- Strict CORS `Origin` allowlist, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`.
- Zero raw shell/ADB/Docker pass-through: recursive rejection of forbidden keys (`cmd`, `command`, `shell`, `exec`, `args`, `dockerSocket`, `keystore`, `password`, etc.).
- Strict package/component regex validation, APK filename/traversal/bidi/extension/size/SHA-256 validation.
- Per-owner session isolation (`403 FORBIDDEN`), max session quota (`429`), sliding-window rate limiter (`429`), and idle auto-shutdown expiry.
- Gateway container runs non-root (`1000:1000`), `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, with **zero Docker socket mounts** and **zero host filesystem mounts**.
- Fail-closed default adapter (`createUnconfiguredAdbAdapter`): returns `503 EMULATOR_HOST_NOT_CONNECTED` rather than fabricating live frames, installs, or screenshots when no real Android container is attached.

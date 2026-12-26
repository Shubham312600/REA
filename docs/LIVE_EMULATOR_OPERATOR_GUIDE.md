# Live Docker Emulator — Self-Hosted Operator Guide

This guide explains how to deploy, secure, and connect a self-hosted Linux Docker Android emulator host to **APK Inspector Studio / REA** (both the web workstation and the Capacitor Android app).

> **Truthfulness Notice:** Docker, Redroid, QEMU/KVM, binder/ashmem kernel modules, and real ADB/scrcpy execution run on **your own Linux server or PC**. They are never bundled inside this browser workstation container.

## 1. Choose an Emulator Profile

| Profile | Image | Host Requirements | Best For |
| --- | --- | --- | --- |
| **`redroid` (default)** | `redroid/redroid:14.0.0-latest` | Linux kernel with `binder_linux` / `ashmem_linux` (4 GB+ RAM free, 2+ vCPU) | Standard Linux VPS or PC without nested `/dev/kvm` |
| **`qemu-kvm` (optional)** | `budtmo/docker-android:emulator_14.0` | Linux host with `/dev/kvm` hardware virtualization (6 GB+ RAM free, 4+ vCPU) | Full official AVD emulator parity |

## 2. Configure & Start on Your Linux Host

```bash
cd server/emulator
cp .env.example .env
openssl rand -hex 32
```

Edit `.env`:
- `EMULATOR_PAIRING_TOKEN`: paste the 64-char random hex token generated above (never commit `.env`).
- `EMULATOR_ALLOWED_ORIGINS`: list **exact** origins only (wildcards `*` are rejected at startup):
  ```env
  EMULATOR_ALLOWED_ORIGINS=https://your-rea-workstation.example.com,https://localhost
  ```
- `EMULATOR_BIND_ADDR`: keep `127.0.0.1` so port `8787` is reachable only via your TLS reverse proxy.
- `EMULATOR_MAX_SESSIONS`: default `2` concurrent sessions per gateway.
- `EMULATOR_MAX_SESSION_MINUTES`: default `60` minutes auto-expiry (triggers automatic stop + wipe).
- `EMULATOR_MAX_APK_BYTES`: default `209715200` (200 MB).

Start the default Redroid stack:
```bash
docker compose --profile redroid up -d
```

Or start the optional QEMU/KVM stack (set `EMULATOR_BACKEND=qemu-kvm` and `EMULATOR_ADB_HOST=qemu-android:5555` in `.env`):
```bash
docker compose --profile qemu-kvm up -d rea-emulator-gateway qemu-android
```

Check gateway health locally:
```bash
curl -fsS http://127.0.0.1:8787/health
```

## 3. Reverse Proxy & TLS (HTTPS + WSS)

The REA client refuses plain `http://` URLs for non-loopback hosts (unless private LAN HTTP is explicitly enabled for local testing). Always terminate TLS in front of port `8787`.

### Caddy Example (automatic HTTPS + WebSocket upgrade)
```caddyfile
emulator.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

### nginx Example
```nginx
server {
    listen 443 ssl http2;
    server_name emulator.example.com;

    ssl_certificate     /etc/letsencrypt/live/emulator.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/emulator.example.com/privkey.pem;

    client_max_body_size 210M;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
    }
}
```

## 4. Security Hardening Checklist
- **No Docker socket mounts:** `rea-emulator-gateway` runs non-root (`1000:1000`), `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, with `pids_limit: 128` and rotating logs (`10m × 3`).
- **Air-gapped APK testing:** To block outbound internet from untrusted APKs inside the container, set `internal: true` under `networks.emulator_internal` in `server/emulator/docker-compose.yml`.
- **Short-lived WebSocket tickets:** Long-lived Bearer tokens are never sent in WebSocket query strings; the client exchanges them over `POST /v1/sessions/:id/ws-ticket` for single-use 30-second tickets.
- **Token rotation:** Change `EMULATOR_PAIRING_TOKEN` in `.env` and run `docker compose up -d rea-emulator-gateway` to invalidate old sessions immediately.
- **Memory-only client auth:** Pairing tokens stay strictly in transient client memory inside REA and are never written to `localStorage`, `sessionStorage`, or logs.
- **Fail-closed unconfigured mode:** Without an attached live ADB/scrcpy adapter, the gateway returns `503 EMULATOR_HOST_NOT_CONNECTED` instead of fabricating boot, install, frame, or screenshot output.

## 5. Pair From REA (Browser or Android App)
1. Open a project in REA and navigate to **Actual App Preview → Live Emulator Stream (Self-Hosted Docker)**.
2. Enter your **Gateway URL** (e.g., `https://emulator.example.com`) and **Pairing Token**.
3. Click **Test Connection** to verify protocol version, backend engine, Android API level, and ABIs.
4. Click **Connect Host**, then **Boot Session**.
5. Use **Install & Launch** (or **Upload APK**) to run compatible APKs, interact with the device frame/buttons, inspect redacted logcat & grouped crashes, capture SHA-256 PNG screenshots, or record bounded `.webm` clips.

## 6. Troubleshooting
- **`ORIGIN_NOT_ALLOWED` (HTTP 403):** Add the exact scheme + hostname + port of your browser tab or `https://localhost` (Capacitor Android WebView) to `EMULATOR_ALLOWED_ORIGINS`.
- **`EMULATOR_HOST_NOT_CONNECTED` (HTTP 503):** The gateway is running with the fail-closed unconfigured adapter; wire your host's ADB/scrcpy adapter to the Redroid/QEMU container.
- **`COMPAT_BLOCKED` on install:** Check the project's `minSdkVersion`, `nativeAbis`, and `splitCount` against the connected emulator's advertised API level and ABIs.
- **WebSocket disconnects:** Verify your reverse proxy passes `Upgrade` / `Connection: upgrade` headers and has a high `proxy_read_timeout`.

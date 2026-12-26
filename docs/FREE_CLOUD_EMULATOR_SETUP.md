# Free Cloud Linux Emulator Setup (Solo User, Zero PC Needed)

This guide walks you through hosting REA's live Android emulator **for free** on an **Oracle Cloud Always Free ARM64 VM** so you can execute real APKs directly from your phone or browser with **no PC/laptop running**.

> **Why ARM64 is ideal:** Most Android APKs ship `arm64-v8a` native libraries, so Redroid on an ARM64 Linux VM runs them natively without slow x86 translation.

## 1. Create the Free Cloud VM
1. Sign up for **Oracle Cloud Always Free** (credit card is used only for identity verification — stays $0 when choosing Always Free shapes).
2. Create a compute instance:
   - **Image:** Ubuntu `22.04` or `24.04` (ARM64 / `aarch64`)
   - **Shape:** `VM.Standard.A1.Flex` (Always Free allows up to **4 OCPUs / 24 GB RAM**; **2 OCPUs / 8–12 GB RAM** is plenty for 1 solo emulator)
3. Open **only** TCP ports `80` and `443` (plus `22` for your SSH IP) in the Oracle VCN Security List. **Never expose port `8787` or `5555` directly to the internet.**

## 2. Enable Android `binder` Module & Install Docker
SSH into your Ubuntu VM and run:
```bash
sudo apt update && sudo apt install -y linux-modules-extra-$(uname -r) docker.io docker-compose-v2
sudo modprobe binder_linux devices="binder,hwbinder,vndbinder"
echo 'binder_linux' | sudo tee /etc/modules-load.d/redroid.conf
echo 'options binder_linux devices="binder,hwbinder,vndbinder"' | sudo tee /etc/modprobe.d/redroid.conf
sudo usermod -aG docker $USER
# Log out and back in once so docker group takes effect.
```

> Verify `/dev/binder` exists with `ls -l /dev/binder /dev/hwbinder /dev/vndbinder`.

## 3. Configure Free HTTPS Domain (DuckDNS) + Gateway
1. Grab a free subdomain at [duckdns.org](https://www.duckdns.org/) pointing to your VM's public IP (e.g. `my-rea-emu.duckdns.org`).
2. Copy the REA repository (or `server/emulator/` + `src/features/emulator/emulatorContracts.ts`) onto your VM.
3. Configure `.env` and `Caddyfile`:
```bash
cd server/emulator
cp .env.example .env
cp Caddyfile.example Caddyfile
openssl rand -hex 32
```
- Paste the generated 64-char hex token into `EMULATOR_PAIRING_TOKEN`.
- Set `EMULATOR_ALLOWED_ORIGINS` to your exact REA app origins:
  ```env
  EMULATOR_ALLOWED_ORIGINS=https://ais-pre-7f4anq4st4be3o274ekbxo-528403783033.asia-east1.run.app,https://localhost
  ```
- Keep `EMULATOR_ADB_ENABLE=true`, `EMULATOR_ADB_HOST=redroid:5555`, `EMULATOR_MAX_SESSIONS=1`, and `EMULATOR_FRAME_INTERVAL_MS=350` (lower traffic ≈ 3 FPS, easy on free CPU and mobile data).
- Replace `emulator.duckdns.org` in `Caddyfile` with your DuckDNS domain.

## 4. Start the Stack
```bash
docker compose --profile redroid --profile tls up -d --build
```
Check health:
```bash
curl -fsS https://my-rea-emu.duckdns.org/health
```
You should see `"adapterConnected": true`.

## 5. Connect From Your Phone or Browser
1. Open REA → any project → **Actual App Preview → Live Emulator Stream**.
2. Enter:
   - **Gateway URL:** `https://my-rea-emu.duckdns.org`
   - **Pairing Token:** your `EMULATOR_PAIRING_TOKEN`
3. Click **Test Connection**, then **Connect Host**, then **Boot Session**.
4. Install your APK with **Install & Launch** and control it straight from your phone!

## Data & Resource Saving Tips for Solo Use
- Increase `EMULATOR_FRAME_INTERVAL_MS` to `500`–`750` if you're on limited mobile data.
- Stop your session (`Stop` or `Wipe`) when finished so Redroid frees RAM immediately.
- To test untrusted APKs without outbound internet access, set `internal: true` on `networks.emulator_internal` (only after Caddy pulls its TLS certificate, or keep Caddy on its own `proxy` network).

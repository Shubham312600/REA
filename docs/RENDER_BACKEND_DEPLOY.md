# Deploy the REA Backend on Render

This repository includes a ready-to-deploy Render Blueprint (`render.yaml`) and Express proxy (`server.ts`) so your `GEMINI_API_KEY` stays strictly on the server while your web app and standalone Android APK connect over HTTPS.

## 1. Deploy on Render

1. Push this repository to GitHub.
2. Open the **Render Dashboard** and select **New → Blueprint** (or **New → Web Service**).
3. Choose this repository—Render automatically reads `render.yaml`:
   - **Build Command:** `npm install --include=dev && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/ai/health`
4. Set the **Environment Variables** in Render:
   - `GEMINI_API_KEY`: Your Gemini API key *(keep private—never put it in client code, Git, or the APK).*
   - *(Optional dedicated per-agent keys — fall back to `GEMINI_API_KEY` when unset)*:
     - `GEMINI_LEAD_API_KEY`
     - `GEMINI_DEVELOPER_API_KEY`
     - `GEMINI_REVIEWER_API_KEY`
     - `GEMINI_RESEARCH_API_KEY`
     - `GEMINI_TESTING_API_KEY`
   - `REA_ALLOWED_ORIGINS`: Comma-separated exact origins allowed to call your Render API from outside the hosted web page. For a Capacitor Android APK, use:
     ```text
     https://localhost,capacitor://localhost
     ```
   - `REA_AI_RATE_LIMIT_PER_MIN`: *(Optional, defaults to `30`)* Per-IP requests/min limit for `/api/ai/step` and multi-agent run creation/resume.
5. Deploy and verify `https://<your-service>.onrender.com/api/ai/health` returns `{ "ok": true, "configured": true, "model": "gemini-3.5-flash-lite", "toolCount": 40, "multiAgent": { "agentCount": 5, "unlimitedRunDuration": true, ... } }`.

> **Persistence Note:** The default server store is in-memory (`durable: false`) and does not survive Render restarts or redeploys. For durable multi-hour run checkpoints across restarts, apply `server/multiAgent/store/migrations/001_multi_agent.sql` to a PostgreSQL database and attach a Postgres `MultiAgentStore` implementation.

## 2. Connect the Standalone Android APK

The GitHub Actions workflow (`.github/workflows/android-apk.yml`) automatically passes the **public** backend URL (not an API key!) into the web bundle at build time:

1. In your GitHub repo, open **Settings → Secrets and variables → Actions → Variables**.
2. Create a repository variable named `VITE_AI_API_BASE_URL` with your Render service URL (no trailing slash), for example:
   ```text
   https://apk-inspector-rea-backend.onrender.com
   ```
3. Push a new version tag (e.g., `v2.0.37`) or run the **Public Android Release** workflow.

### Security Guarantees
- `GEMINI_API_KEY` and all optional `GEMINI_*_API_KEY` role keys are read strictly on the Render server from `process.env`.
- No API key is ever entered, stored, or shipped inside the browser bundle or Android APK.
- `/api/ai/health` reports only secret-free readiness flags (`role_key`, `shared_fallback`, or `missing`).
- Multi-agent run routes (`/api/ai/runs*`) enforce session-based owner isolation, CSRF/origin validation, single-use human approvals, and one-time cryptographic nonces for local IndexedDB tool results.
- Cross-origin requests use an explicit origin allowlist (`REA_ALLOWED_ORIGINS`) rather than a wildcard `*`.
- The client only accepts `https://` remote URLs for `VITE_AI_API_BASE_URL` (plus `http://localhost` / `http://127.0.0.1` for local dev).
- Note: Render's **Free** tier spins down after idle time, so the first request after sleep may take ~30–60 seconds to wake up.

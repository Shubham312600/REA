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
   - `REA_ALLOWED_ORIGINS`: Comma-separated exact origins allowed to call your Render API from outside the hosted web page. For a Capacitor Android APK, use:
     ```text
     https://localhost,capacitor://localhost
     ```
   - `REA_AI_RATE_LIMIT_PER_MIN`: *(Optional, defaults to `30`)* Per-IP requests/min limit for `/api/ai/step`.
5. Deploy and verify `https://<your-service>.onrender.com/api/ai/health` returns:
   ```json
   { "ok": true, "configured": true, "model": "gemini-3.5-flash-lite", "toolCount": 31 }
   ```

## 2. Connect the Standalone Android APK

The GitHub Actions workflow (`.github/workflows/android-apk.yml`) automatically passes the **public** backend URL (not an API key!) into the web bundle at build time:

1. In your GitHub repo, open **Settings → Secrets and variables → Actions → Variables**.
2. Create a repository variable named `VITE_AI_API_BASE_URL` with your Render service URL (no trailing slash), for example:
   ```text
   https://apk-inspector-rea-backend.onrender.com
   ```
3. Push a new version tag (e.g., `v1.89.0`) or run the **Public Android Release** workflow.

### Security Guarantees
- `GEMINI_API_KEY` is read strictly on the Render server from `process.env`.
- No API key is ever entered, stored, or shipped inside the browser bundle or Android APK.
- Cross-origin requests use an explicit origin allowlist (`REA_ALLOWED_ORIGINS`) rather than a wildcard `*`.
- The client only accepts `https://` remote URLs for `VITE_AI_API_BASE_URL` (plus `http://localhost` / `http://127.0.0.1` for local dev).
- `/api/ai/step` enforces per-IP rate limiting and bounded payload sizes.
- Note: Render's **Free** tier spins down after idle time, so the first request after sleep may take ~30–60 seconds to wake up.

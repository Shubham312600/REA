# Deploy the REA Backend on Render

This repository includes a ready-to-deploy Render Blueprint (`render.yaml`) and Express proxy (`server.ts`) so your `GEMINI_API_KEY` stays strictly on the server while your web app and standalone Android APK connect over HTTPS.

## 1. Deploy on Render

1. Push this repository to GitHub.
2. Open the **Render Dashboard** and select **New → Blueprint** (or **New → Web Service**).
3. Choose this repository—Render automatically reads `render.yaml`:
   - **Build Command:** `bun install --frozen-lockfile && bun run build` *(matches `.github/workflows/ci.yml` and `bun.lock`)*
   - **Start Command:** `bun run start`
   - **Health / Readiness Check Path:** `/api/ai/ready` *(returns `503` in production if PostgreSQL is unreachable or missing)*
4. Set the **Environment Variables** in Render:
   - **Durable PostgreSQL (required in production by default):**
     - `render.yaml` provisions a managed Render Postgres database (`apk-inspector-rea-db`, `plan: free`) and wires `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME` automatically via `fromDatabase` (zero `DATABASE_URL` needed).
     - `REA_REQUIRE_DURABLE_STORE`: `"true"` *(prevents silent fallback to volatile in-memory storage; set `REA_ALLOW_MEMORY_STORE=true` + `REA_REQUIRE_DURABLE_STORE=false` only for temporary non-durable testing)*
     - `REA_AUTO_MIGRATE`: `"true"` *(automatically runs idempotent migrations `001_multi_agent.sql` through `016_war_room_alerts_and_read_models.sql` and `017_autonomy_level_4_compile.sql` using `SQL_USER`/`SQL_PASSWORD` on a fresh database before accepting traffic)*
     - `SQL_SSL`: `"true"` and `SQL_SSL_REJECT_UNAUTHORIZED`: `"false"` *(encrypted TLS for Render's internal Postgres self-signed cert; omit `SQL_SSL_REJECT_UNAUTHORIZED=false` or keep it `true` for CA-verified hosts like Cloud SQL / Neon / Supabase)*.
     - Optional: `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` if startup migrations require elevated DDL privileges.
   - If attaching a Render Postgres database manually to an existing web service instead of syncing the Blueprint, create the Postgres DB in the **same Render region** and copy its internal **Hostname** (`SQL_HOST`), **Port** (`SQL_PORT=5432`), **Username** (`SQL_USER`), **Password** (`SQL_PASSWORD`), and **Database** (`SQL_DB_NAME`) into the web service's **Environment** tab alongside `REA_AUTO_MIGRATE=true`, `SQL_SSL=true`, and `SQL_SSL_REJECT_UNAUTHORIZED=false`.
   - `GEMINI_API_KEY`: Your Gemini API key *(keep private—never put it in client code, Git, or the APK).*
   - *(Optional dedicated per-agent keys — fall back to `GEMINI_API_KEY` when unset)*:
     - `GEMINI_LEAD_API_KEY`
     - `GEMINI_DEVELOPER_API_KEY`
     - `GEMINI_REVIEWER_API_KEY`
     - `GEMINI_RESEARCH_API_KEY`
     - `GEMINI_TESTING_API_KEY`
   - *(Optional dedicated per-specialist helper keys — fall back to parent core agent key, then `GEMINI_API_KEY`)*:
     - **Developer helpers:** `GEMINI_FRONTEND_API_KEY`, `GEMINI_BACKEND_API_KEY`, `GEMINI_ANDROID_API_KEY`, `GEMINI_DATABASE_API_KEY`, `GEMINI_INTEGRATION_API_KEY`
     - **Research helpers:** `GEMINI_REPOSITORY_EXPLORER_API_KEY`, `GEMINI_ARCHITECTURE_RESEARCH_API_KEY`, `GEMINI_DOCUMENTATION_RESEARCH_API_KEY`
     - **Reviewer helpers:** `GEMINI_CODE_ARCHITECTURE_REVIEW_API_KEY`, `GEMINI_SECURITY_REGRESSION_REVIEW_API_KEY`
     - **Testing helpers:** `GEMINI_UNIT_INTEGRATION_TESTING_API_KEY`, `GEMINI_UI_ANDROID_BUILD_TESTING_API_KEY`
   - `REA_ALLOWED_ORIGINS`: Comma-separated exact origins allowed to call your Render API from outside the hosted web page. For a Capacitor Android APK, use:
     ```text
     https://localhost,capacitor://localhost
     ```
   - `REA_AI_RATE_LIMIT_PER_MIN`: *(Optional, defaults to `30`)* Per-IP requests/min limit for `/api/ai/step` and multi-agent run creation/resume.
5. Deploy and verify:
   - `GET https://<your-service>.onrender.com/api/ai/ready` returns `{ "ok": true, "storageMode": "postgres", "durable": true, "dbReady": true, "schemaVersion": "017_autonomy_level_4_compile" }`.
   - `GET https://<your-service>.onrender.com/api/ai/health` returns `{ "ok": true, "configured": true, "model": "gemini-3.5-flash-lite", "toolCount": 40, "multiAgent": { "agentCount": 5, "storageMode": "postgres", "durable": true, "unlimitedRunDuration": true, ... } }`.

### Optional Workforce V2 Feature Flags (`REA_FF_*`)
All flags default to `"false"` in `render.yaml` and `.env.example` so staged rollout has zero side effects until explicitly enabled:
- `REA_FF_WORKFORCE_V2` *(parent gate required by every child flag below)*
- `REA_FF_REPO_INTEL` *(requires `REA_FF_WORKFORCE_V2=true`)* — repository indexing, graph fusion, impact analysis, drift detection
- `REA_FF_TASK_SWARMS` *(requires `REA_FF_WORKFORCE_V2=true`)* — task swarms, blackboard facts, dynamic allocation
- `REA_FF_ISOLATED_WORKSPACES` *(requires `REA_FF_WORKFORCE_V2=true`)* — isolated worker workspaces, leases, edit transactions
- `REA_FF_WAR_ROOM_LIVE` *(requires `REA_FF_WORKFORCE_V2=true`)* — live SSE War Room event stream, presence, alert aggregation
- `REA_FF_MISSION_MODE` *(requires `REA_FF_WORKFORCE_V2=true` AND `REA_FF_TASK_SWARMS=true`)* — 10-stage Project Mission Mode controller
- `REA_FF_LIVE_ADVISORIES` *(independent opt-in, default `false`)* — cached, rate-limited HTTPS-only `api.osv.dev` enrichment for `POST /workforce/supply-chain/audit` (`live_osv` vs `offline_static` provenance)

> **Persistence Guarantee:** In production (`NODE_ENV=production` or `REA_REQUIRE_DURABLE_STORE=true`), the server **fails closed** instead of silently falling back to `InMemoryMultiAgentStore` whenever `SQL_*` variables are missing or migrations fail. In-memory mode is permitted only in development/test or when `REA_ALLOW_MEMORY_STORE=true` is explicitly configured.

## 2. Connect the Standalone Android APK

The GitHub Actions workflow (`.github/workflows/android-apk.yml`) automatically passes the **public** backend URL (not an API key!) into the web bundle at build time:

1. In your GitHub repo, open **Settings → Secrets and variables → Actions → Variables**.
2. Create a repository variable named `VITE_AI_API_BASE_URL` with your Render service URL (no trailing slash), for example:
   ```text
   https://apk-inspector-rea-backend.onrender.com
   ```
3. Push a new version tag (e.g., `v2.1.14`) or run the **Public Android Release** workflow.

### Security Guarantees
- `GEMINI_API_KEY` and all optional `GEMINI_*_API_KEY` role keys are read strictly on the Render server from `process.env`.
- No API key is ever entered, stored, or shipped inside the browser bundle or Android APK.
- `/api/ai/health` reports only secret-free readiness flags (`role_key`, `shared_fallback`, or `missing`).
- Multi-agent run routes (`/api/ai/runs*`) enforce session-based owner isolation, CSRF/origin validation, single-use human approvals, and one-time cryptographic nonces for local IndexedDB tool results.
- Cross-origin requests use an explicit origin allowlist (`REA_ALLOWED_ORIGINS`) rather than a wildcard `*`.
- The client only accepts `https://` remote URLs for `VITE_AI_API_BASE_URL` (plus `http://localhost` / `http://127.0.0.1` for local dev).
- Note: Render's **Free** tier spins down after idle time, so the first request after sleep may take ~30–60 seconds to wake up.

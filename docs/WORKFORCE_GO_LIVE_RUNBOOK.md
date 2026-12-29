# Workforce V2 Go-Live Runbook (`NO-GO` → `GO`)

**Current Promotion Decision:** **`NO-GO`** *(remains `NO-GO` until every external gate below has recorded passing evidence).*

---

## 1. Verified In-Container Baseline
- All 6 originally planned backend/UI Workforce batches plus Spec 28 extras (Batches 8–11) are implemented and verified locally.
- Production web build (`npm run build`), TypeScript/lint (`tsc --noEmit`), signing-material & version-parity policy scan (`scripts/verify-release-policy.mjs --scan-secrets`), and full unit/integration test suite pass.
- 20,000-file mixed-language cold + 5-file incremental repository indexing benchmark completes in under `2s` in-container.
- Live `python3` read-only `ast.parse` adapter verified in-container with zero user code execution; `kotlinc`/`clangd` fall back honestly to comment/string-safe v2 parsers.
- War Room UI (10 top-level tabs + Repo Intel quality tools: Semantic Rename, Test Generator, Supply-Chain Audit) visually inspected in headless Chromium (`1440×900` desktop & `390×844` mobile).

## 2. Required External Gates Before Changing `NO-GO` → `GO`
1. **Workstation Git Commit & Tag** *(no `.git` directory exists in the build container)*
   - Commit the verified working tree and tag the matching release version from the owner workstation.
2. **CI Live PostgreSQL Migration Gate (`.github/workflows/ci.yml` → `postgres-workforce`)**
   - Confirm `postgres:16-alpine` service job passes both the cold run (applies migrations `001`–`016`, checks all 20 Workforce tables, runs rolled-back isolation probe) and the warm idempotency run.
   - Verify no `DATABASE_URL` variable is used anywhere; only `SQL_HOST`, `SQL_PORT`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_SSL`.
3. **Staging Render Live Smoke Test**
   - Deploy staging backend on Render and run:
     ```bash
     REA_VERIFY_BASE_URL="https://<your-staging-service>.onrender.com" \
     REA_VERIFY_BEARER_TOKEN="<short-lived-user-bearer-token>" \
     node scripts/verify-live-workforce.mjs
     ```
   - Confirm `healthOk: true`, `authGuard401Ok: true`, and `signedInChecks: "passed"` (do not paste or commit the token).
4. **Full Dependency Audit**
   - Run `bun audit` (matching authoritative `bun.lock`) and verify zero unmitigated high/critical advisories before promotion.
5. **Android CI & Physical Device Acceptance**
   - Confirm `.github/workflows/android-apk.yml` passes Kotlin plugin compilation and Shizuku `13.1.5` Maven resolution.
   - Complete physical Android 12–16 acceptance matrix (`docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md`).

## 3. Staged Feature-Flag Rollout Order
All flags default to `"false"` in `render.yaml` and `.env.example`. Enable one stage at a time, observing `/api/ai/health` and error rates for 24h between stages:

1. `REA_FF_WORKFORCE_V2=true` *(parent gate — enables pool/event plumbing only)*
2. `REA_FF_REPO_INTEL=true` *(enables repository indexing, graph fusion, drift detection)*
3. `REA_FF_TASK_SWARMS=true` *(enables task swarms, blackboard facts, dynamic allocation)*
4. `REA_FF_ISOLATED_WORKSPACES=true` *(enables isolated workspaces, fencing leases, edit transactions)*
5. `REA_FF_WAR_ROOM_LIVE=true` *(enables live SSE War Room stream, presence, alert aggregation)*
6. `REA_FF_MISSION_MODE=true` *(requires `REA_FF_WORKFORCE_V2=true` AND `REA_FF_TASK_SWARMS=true`)*
7. Optional independent opt-ins:
   - `REA_FF_EXTERNAL_PARSERS=true` *(enables read-only `python3` AST extraction via stdin)*
   - `REA_FF_LIVE_ADVISORIES=true` *(enables cached, rate-limited HTTPS-only `api.osv.dev` enrichment in `POST /workforce/supply-chain/audit`)*

## 4. Rollback Procedure
- Flip the affected `REA_FF_*` env var back to `"false"` in Render and redeploy/restart.
- No destructive database migration rollback is required: migrations `001`–`016` are strictly additive and safe with flags disabled.
- Keep `maxRunDurationMs: null`, the 5 core agent IDs (`lead`, `developer`, `reviewer`, `research`, `testing`), and Android app ID `com.aistudio.apkinspector.vkmqtr` unchanged.

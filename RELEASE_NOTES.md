# REA v2.0.40 — Fix Vertical Scrolling in Live Agent Inspector

Fixes the flexbox card-compression bug inside the Live Agent Inspector drawer so every AI output, tool call, message, and code block renders at full height and scrolls smoothly up and down on mobile touch and desktop.

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `2.0.40`
- **Version code:** `142`
- **Release tag:** `v2.0.40`
- **APK:** Signed release build (`app-release.apk`, published automatically to GitHub Releases when a new version is pushed to `main`, on stable `vX.Y.Z` tags, or via manual dispatch)

## Installation
Download `app-release.apk` from GitHub Releases and install it on your Android device, or deploy the web/API server to Render using `render.yaml` (`docs/RENDER_BACKEND_DEPLOY.md`).

## What's New in v2.0.40

- **Live Inspector Scroll Fix (`AgentLiveInspectorDrawer.tsx`):** Replaced the shrinking `flex-col` feed layout with a block `space-y-2.5` scroll container (`overscroll-contain`, `touch-pan-y`, `shrink-0` on every card) and removed nested vertical scroll traps inside `<pre>` blocks so long AI replies and code outputs scroll freely from top to bottom.

### Previous (v2.0.39)

- **Tap-to-Inspect Live Agent Drawer (`AgentLiveInspectorDrawer.tsx`, `MultiAgentControlRoom.tsx`):** Every agent card is now tappable with a live status preview line and opens a mobile-friendly slide-up sheet (desktop slide-over drawer) featuring a quick 5-agent switcher, `All` / `Code & Tools` / `Thinking` / `Messages` filters, copyable/collapsible monospace code blocks, live pending tool calls, and sticky auto-scroll.
- **Secret-Redacted Live Execution Events (`server/multiAgent/orchestrator.ts`, `agentLiveActivity.ts`):** Emits bounded, redacted `AGENT_TURN_STARTED`, `AGENT_THOUGHT`, `AGENT_TOOL_CALL`, `AGENT_TOOL_RESULT`, `AGENT_CODE_OUTPUT`, and `AGENT_QUOTA_PAUSE` events so each AI's real execution stream persists to Cloud SQL and updates live.

### Previous (v2.0.38)

- **Durable Cloud SQL PostgreSQL Store (`src/db/schema.ts`, `src/db/index.ts`, `server/multiAgent/store/postgresStore.ts`):** Provisions all 8 PostgreSQL tables (`users`, `ai_runs`, `ai_tasks`, `ai_messages`, `ai_evidence`, `ai_approvals`, `ai_agent_events`, `ai_checkpoints`) via Drizzle ORM using discrete `SQL_*` environment variables, lazy pooling, secret redaction, and sanitized error handling.
- **Firebase Auth & Account-Scoped Runs (`src/lib/firebase.ts`, `src/lib/firebase-admin.ts`, `src/middleware/auth.ts`, `MultiAgentControlRoom.tsx`):** Adds optional Google sign-in in the Control Room backed by server-verified Firebase ID tokens and atomic user syncing (`src/db/users.ts`) while keeping cookie-based sessions working smoothly.

### Previous (v2.0.37)

- **Architecture & Render Documentation (`docs/ARCHITECTURE.md`, `docs/RENDER_BACKEND_DEPLOY.md`):** Documents the 5 core agents, 40-tool hybrid server/IndexedDB bridge, optional per-agent keys, unlimited multi-hour resumable runs (`maxRunDurationMs: null`), live per-agent Time Tracker, REST routes, and PostgreSQL migration (`001_multi_agent.sql`).
- **Final Verification Gate (`src/engines/multiAgentFinalGate.test.ts`):** Locks in the 5-agent invariant (no standalone Security Agent), unlimited default duration, empty `.env.example` role key placeholders, idempotent SQL migration requirements, client secret/storage hygiene, and `NO-GO` checklist status.

### Previous (v2.0.36)

- **Multi-Agent Control Room (`src/components/ai/MultiAgentControlRoom.tsx`):** Provides Auto/Single/Multi mode switching, Autonomy 0–3 selection, live-ticking per-agent and total Time Tracker (active, paused, and elapsed separated cleanly), single-use human Approve/Reject banners, Resume/Cancel/Delete controls, Retry on failed tasks, and honest unlimited-duration / in-memory store notices.
- **View Models & AI Screen Integration (`controlRoomView.ts`, `AiScreen.tsx`):** Adds a clean Chat/Team tab toggle in the AI Controls Strip wired to the live workstation IndexedDB tool executor while leaving single-agent chat and scroll behavior untouched.

### Previous (v2.0.35)

- **Typed Multi-Agent Client (`src/features/ai/multiAgent/multiAgentClient.ts`):** Wraps every `/api/ai/runs` endpoint and `/api/ai/health` using the shared Render/local URL resolver, keeps bearer session tokens in memory only, and sends CSRF-safe headers on mutations.
- **Local Tool Runner & Adaptive Auto-Resuming Poller:** Executes pending workstation/IndexedDB tool calls with secret redaction and one-time nonce verification, polls snapshots and events incrementally without hard run timeouts, and auto-resumes quota-paused runs once their checkpoint cooldown passes.

### Previous (v2.0.34)

- **Multi-Agent REST Router (`server/multiAgent/router.ts`):** Exposes `/api/ai/runs` creation, listing, snapshot, cascade delete, cursor-based event polling, tasks with live timing, messages, evidence, human-only single-use approve/reject, quota resume, cancel, task retry, and nonce-verified client tool dispatch/result endpoints.
- **Session Isolation, CSRF Protection & Secret-Free Health (`server.ts`):** Binds runs to hashed session or GitHub OAuth owner identities, guards mutating routes with origin and cookie CSRF checks, preserves `POST /api/ai/step`, and reports 5-agent configuration status and `unlimitedRunDuration: true` without exposing keys.

### Previous (v2.0.33)

- **Deterministic Orchestrator (`server/multiAgent/orchestrator.ts`):** Coordinates all 5 core agents (`lead`, `developer`, `reviewer`, `research`, `testing`) across smart agent selection, DAG validation, bounded task scheduling, message bus, evidence store, hybrid tool broker, checkpointed pause/resume, and real per-agent/per-task time tracking.
- **Review/Testing Loops & Truthful Final Gate:** Caps `REQUEST_CHANGES` revision loops by `maxReviewCycles`, enforces single-use human approvals and owner isolation, and finalizes runs as `PARTIAL` rather than `COMPLETED` whenever review remains unresolved or tests are `NOT_RUN`.

### Previous (v2.0.32)

- **Per-Agent & Per-Task Time Tracker (`src/features/ai/multiAgent/timeTracker.ts`):** Measures exact queue wait, active work time (excluding quota/approval pauses), paused duration, total elapsed time, per-agent averages, live running elapsed helpers, and human-friendly formatting (`ms`, `s`, `m s`, `h m s`).
- **Multi-Hour Resumable Runner (`server/multiAgent/resumableRunner.ts`):** Saves sequential redacted checkpoints, pauses cleanly on quota/outage with `resumeAfterIso`, auto-resumes when ready, recovers active/paused runs across restarts, and stops stuck repeated-error loops — with no arbitrary wall-clock run cap.

### Previous (v2.0.31)

- **Per-Agent Gemini Adapter (`server/multiAgent/geminiAdapter.ts`):** Supports optional dedicated keys (`GEMINI_LEAD_API_KEY`, `GEMINI_DEVELOPER_API_KEY`, `GEMINI_REVIEWER_API_KEY`, `GEMINI_RESEARCH_API_KEY`, `GEMINI_TESTING_API_KEY`) with controlled fallback to `GEMINI_API_KEY`, secret-free status summaries, `store: false` calls, allowlist-filtered tool declarations, per-call network timeouts, one-retry transient handling (`502/503/504`), and `429` quota-pause classification with `retryAfterSeconds`.
- **Smart Agent Selector (`src/features/ai/multiAgent/agentSelector.ts`):** Routes short simple lookups to Lead AI alone in `auto` mode and coordinates specialist teams (`developer`, `reviewer`, `research`, `testing`) for edits, audits, compatibility research, and testing.

### Previous (v2.0.30)

- **Central Tool Broker (`server/multiAgent/toolBroker.ts`):** Authorizes every tool call against run ownership, assigned agent identity, tool-call budgets, `evaluateToolPolicy`, and single-use digest-bound approvals.
- **Hybrid Server/IndexedDB Bridge:** Runs the 9 Git proxy tools directly on the server and dispatches the 31 workstation/IndexedDB tools using cryptographic one-time nonces that block forged or replayed client results.

### Previous (v2.0.29)

- **Agent Message Bus (`server/multiAgent/messageBus.ts`):** Validates sender/recipient roles (no standalone Security Agent), run/task ownership, message types, payload sizes (32 KB), and per-run caps while redacting secrets and emitting `MESSAGE_SENT` audit events.
- **Evidence Store (`server/multiAgent/evidenceStore.ts`):** Computes SHA-256 content hashes, redacts sensitive fields, bounds summaries to 8 KB UTF-8, links evidence IDs to task outputs, and supports hash lookups.
- **Context Builder (`server/multiAgent/contextBuilder.ts`):** Assembles role-budgeted prompt context ordering raw artifact/revision/tool evidence ahead of peer prose summaries so Reviewer AI stays independent.

### Previous (v2.0.28)

- **Store Contract & In-Memory Fallback (`server/multiAgent/store/`):** Defines `MultiAgentStore` across runs, tasks, messages, evidence, approvals, events, and checkpoints with owner isolation, cascading delete, cursor-based event polling, resumable-run lookup, retention pruning (preserving active/paused multi-hour runs), deep secret redaction, and an honest `durable: false` notice until PostgreSQL is attached.
- **PostgreSQL Migration (`001_multi_agent.sql`):** Idempotent schema for `ai_runs`, `ai_tasks`, `ai_messages`, `ai_evidence`, `ai_approvals`, `ai_agent_events`, and `ai_checkpoints` with `ON DELETE CASCADE`, `timing_json`, heartbeat lease columns (`lease_worker_id`, `lease_expires_at`), `arguments_digest`, and query indexes.

### Previous (v2.0.27)

- **State Machines (`src/features/ai/multiAgent/stateMachine.ts`):** Orchestrator-only run state transitions and guarded task transitions with immutable terminal states (`COMPLETED`, `PARTIAL`, `FAILED`, `CANCELLED`).
- **DAG Plan Validator (`src/features/ai/multiAgent/planValidator.ts`):** 3-color cycle detection with exact cycle reporting, deterministic topological ordering, autonomy level verification, and read-only agent enforcement.
- **Long-Run Scheduler (`src/features/ai/multiAgent/scheduler.ts`):** Priority/dependency scheduling with bounded concurrency, explicit Lead dependency waivers, heartbeat lease renewal & restart reclamation, stuck-loop detection, and `maxRunDurationMs: null` unlimited runtime evaluation.

### Previous (v2.0.26)

- **Deterministic Tool Policy (`src/features/ai/multiAgent/toolPolicy.ts`):** Evaluates all 40 tools by registered core agent identity (no standalone Security Agent), role allowlist, autonomy levels 0–3, task read-only flags, project scope, and strict working-copy path/format checks (blocking traversal, `.git/`, `META-INF/`, `.dex`, `resources.arsc`, `.so`, `.apk`, and read-only `JAVA_LIKE` formats).
- **Single-Use Approval Service (`src/features/ai/multiAgent/approvalService.ts`):** Binds approvals to canonical SHA-256 `(toolName, arguments)` digests via Web Crypto, redacts secrets from displayed arguments and summaries, expires stale requests, rejects agent self-approval, and consumes each approval after one use so permissions never carry over.

### Previous (v2.0.25)

- **5-Agent Core Registry (`src/features/ai/multiAgent/agentRegistry.ts`):** Registers `lead`, `developer`, `reviewer`, `research`, and `testing` (no standalone Security Agent — deterministic checks stay in server policy code) with distinct instructions, key env references, thinking levels, and strict allowlists covering all 40 live REA tools (31 client IndexedDB + 9 server Git proxy).
- **Runtime Schemas & Validation (`src/features/ai/multiAgent/schemas.ts`):** Pure validators for Lead plans, Review decisions, Research references (HTTP/HTTPS only), truthful Test results (`PASSED` requires concrete evidence), Agent messages (cross-run & 32 KB bounds), and Run creation requests.
- **Unlimited Run Budget & Timing Types (`types.ts`):** Defaults `maxRunDurationMs` to `null` (no hard wall-clock run limit) while preserving per-call network timeouts and heartbeat leases, and defines per-task, per-agent, and per-run timing structures.

### Previous (v2.0.24)

- **Free-Scroll AI Chat (`src/features/ai/chatScrollPolicy.ts`, `src/screens/AiScreen.tsx`):** Replaces unconditional smooth `scrollIntoView` with a user-respecting sticky-follow policy. Scrolling up via mouse wheel, scrollbar, or touch immediately pauses auto-follow so streaming responses and approval cards never pull the page downward.
- **Jump to Latest Button (`AiScreen.tsx`):** Adds a floating **Jump to latest** button above the composer whenever you are scrolled above the bottom during new updates; sending a message, switching chats, or clicking the button smoothly resumes following.

### Previous (v2.0.23)

- **One-Command AI Bulk Export (`git_export_project_to_repo`, 40th AI tool):** Automatically runs extraction and decompilation on demand, collects `res/` XML layouts, redacted text assets/configs, native `.so` ELF reports, SQLite schema/preview reports, APK analysis summaries, saved edits, and verification CI checks, uploads everything across bounded chunks via **GitHub**, **GitLab**, or **Bitbucket**, and returns an honest exported-vs-skipped checklist (also supports `dryRun: true`).
- **Shared Checklist Report (`githubExportBuilder.ts`, `ProjectGitHubSyncCard.tsx`):** Adds a shared Markdown checklist formatter for the AI agent and a matching collapsible **Export Checklist** preview inside the GitHub Sync card.

### Previous (v2.0.22)

- **Multi-Provider Chunked Bulk Push (`server/gitService.ts`, `server.ts`):** Adds `POST /api/git/bulk-push` and `pushBulkChunkToProvider(...)` supporting **GitHub** (single atomic commit across chunks via Git Trees + base64 blobs, with empty-repository bootstrapping), **GitLab** (create/update detection, `start_branch`, and base64 actions), and **Bitbucket** (`multipart/form-data` text and binary blobs) with strict per-file/chunk bounds, duplicate/traversal blocking, remote HEAD conflict checks, and error redaction.
- **Client Chunk Orchestrator (`src/features/git/gitClient.ts`):** Adds `splitFilesIntoBulkChunks(...)` and `pushBulkFilesInChunks(...)` to upload large export bundles with progress reporting while tracking any oversized skipped files cleanly.

### Previous (v2.0.21)

- **Expanded Export Bundle (`githubExportBuilder.ts`, `githubExportExtras.ts`, `ProjectGitHubSyncCard.tsx`):** Adds optional toggles and automatic collection for redacted text `assets/` and config files, static native `.so` ELF reports (`reports/native-libs/`), SQLite schema and bounded redacted row previews (`reports/databases/`), APK analysis summaries (`reports/apk-analysis-summary.json`), `res/` XML layout mirroring with edits overlaid, and an executable verification check (`scripts/verify-export.mjs` + `.github/workflows/verify-export.yml`).
- **Truthful Export Checklist (`README.md`, `rea-export-manifest.json`):** Every export now records what is present, metadata/summary-only, skipped, or missing — explicitly noting that reconstructed Java-like views are not original Kotlin/Java source.

### Previous (v2.0.20)

- **Multi-Provider Git Backend (`server/gitService.ts`, `server.ts`):** Adds pure-HTTPS REST API routes (`/api/git/status`, `/connect`, `/disconnect`, `/repos`, `/clone`, `/pull`, `/files`, `/file/read`, `/file/write`, `/push`, `/remove`) for **GitHub**, **GitLab** (including nested groups), and **Bitbucket** with strict host allowlisting, no shell spawning, path traversal and `.git` write blocking, origin checks on mutations, secret redaction, and conflict-preserving pulls.
- **Built-in AI Agent Git Tools (`src/features/ai/reaAgentTools.ts`, `src/features/ai/reaToolExecutor.ts`, `src/features/git/gitClient.ts`):** Registers 8 new live tools (`git_get_status`, `git_list_repos`, `git_clone_repo`, `git_pull_repo`, `git_list_cloned_files`, `git_read_cloned_file`, `git_write_cloned_file`, `git_push_changes`) so the AI agent can clone, pull, edit, and push code directly from chat.
- **Git Repositories Workspace Card (`src/components/git/GitRepositoryManagerCard.tsx`, `src/screens/SettingsScreen.tsx`):** Adds **Settings → Git Repositories** to connect GitHub, GitLab, or Bitbucket in server memory (or automatically reuse your GitHub OAuth session), clone public or private repos by HTTPS URL, pull updates, edit/stage files, and push commits with a custom message.

### Previous (v2.0.19)

- **Android Deep-Link OAuth Return (`server/oauthHelpers.ts`, `server.ts`, `scripts/inject-android-plugins.mjs`):** Adds PKCE-bound (`S256`) Android OAuth states, short-lived single-use handoff codes (2-min TTL), a deep-link callback page redirecting to `apkinspector://oauth/callback` (with an **Open APK Inspector Studio** button fallback), an `<intent-filter>` and `MainActivity` handler in the Android injector, and Bearer opaque session token auth (`Authorization: Bearer ...`) so Android WebView does not depend on third-party cookies.
- **Seamless App Resume (`githubClient.ts`, `App.tsx`, `GitHubAccountCard.tsx`):** Exchanges the one-time handoff code even on cold start, verifies the saved PKCE verifier, guards against duplicate exchanges, refreshes GitHub status automatically on return, and keeps web browser popup OAuth completely unchanged.

### Previous (v2.0.18)

- **Safe `APP_URL` Normalization & Render Fallback (`server/oauthHelpers.ts`):** Normalizes `APP_URL` to a clean `http(s)` origin (stripping accidental paths/whitespace/trailing slashes) and automatically falls back to Render's built-in `RENDER_EXTERNAL_URL` when `APP_URL` is unset instead of emitting `http://localhost:3000/auth/callback`.
- **Full Callback URL Display (`GitHubAccountCard.tsx`):** Wraps the exact server-reported callback URL without truncation so you can compare it character-for-character with GitHub's Redirect URIs, warns when a server reports `localhost`, and reminds you to click **Update application** in GitHub OAuth App settings.

### Previous (v2.0.17)

- **Android APK Backend Routing (`githubClient.ts`, `GitHubAccountCard.tsx`):** Routes all GitHub API requests through `resolveAiApiUrl('/api/...')`, detects HTML fallback responses with actionable setup guidance, displays the server-provided OAuth callback URL, and disables **Connect GitHub** until a Render HTTPS server URL is configured in **AI → Server icon**.
- **Strict Render/Mobile Origin Support (`server/oauthHelpers.ts`, `server.ts`, `render.yaml`):** Returns `callbackUrl` from `/api/auth/status`, allows exact matches from `REA_ALLOWED_ORIGINS` alongside `APP_URL` on mutating endpoints (no wildcards), and documents `APP_URL`, `GITHUB_CLIENT_ID`, and `GITHUB_CLIENT_SECRET` in `render.yaml`.

### Previous (v2.0.16)

- **GitHub OAuth Integration (`server/oauthHelpers.ts`, `server.ts`, `GitHubAccountCard.tsx`):** Adds popup-based GitHub OAuth with server-side token storage (`HttpOnly; Secure; SameSite=None` session cookie), single-use browser-bound CSRF state verification, exact `Origin` checks on mutations, and a **Settings → GitHub Integration** card.
- **Decompiled Code & Edit Sync (`server/githubService.ts`, `githubExportBuilder.ts`, `ProjectGitHubSyncCard.tsx`):** Adds a **GitHub Repository Sync** card inside **Project Detail** to pick or create a repository, toggle Java-like / Smali / XML / Resources / AI & manual edits, overlay your latest saved working-copy revisions, and push everything in chunked atomic commits.

### Previous (v2.0.15)

- **Custom Auto-Continue Batches (`SettingsScreen.tsx`, `reaAutoContinue.ts`):** Adds a **Custom** chip and numeric input (`1–100` batches) alongside the `3 / 5 / 10 / 20` presets, persisted in local storage.
- **Custom Auto-Continue Duration (`SettingsScreen.tsx`, `AppStateContext.tsx`, `storage.ts`, `reaAutoContinue.ts`, `AiScreen.tsx`):** Adds **Max Continue Time** presets (`No limit`, `5 min`, `15 min`, `30 min`, `60 min`) plus a **Custom** minutes input (`0–240` min; `0` = batch cap only). The AI checkpoint banner shows the live remaining time budget and stops cleanly before starting another batch or wait that would exceed it.

### Previous (v2.0.13)

- **AI Auto-Continue Setting (`SettingsScreen.tsx`, `AppStateContext.tsx`, `storage.ts`):** Adds a persisted **Auto-Continue Checkpoints** switch (default off) and **Max Auto Batches** selector (`3`, `5`, `10`, `20` batches) under **Settings → AI Agent**.
- **Safe Automatic Resumption (`reaAutoContinue.ts`, `AiScreen.tsx`):** Automatically resumes step batch checkpoints after a brief 1s countdown and rate-limit pauses after their bounded cooldown (`5s–120s`), shows live countdown status with **Stop here** / **Continue now** controls, always stops on hard errors or user abort, and cancels cleanly on chat switch or unmount.

### Previous (v2.0.12)

- **Google Maven Central Mirror (`scripts/gradle-maven-mirror.init.gradle`):** Redirects `repo.maven.apache.org/maven2` and `repo1.maven.org/maven2` in place to Google's official mirror (`maven-central.storage-download.googleapis.com/maven2/`), preserving repository ordering (`google()` first) while avoiding shared-IP HTTP 429 throttling on GitHub Actions.
- **Gradle Caching & Retries (`.github/workflows/android-apk.yml`, `android-candidate.yml`, `ci.yml`):** Adds `gradle/actions/setup-gradle@v4` caching across jobs, configures Gradle HTTP timeouts/retries, and wraps `./gradlew` dependency checks and APK builds with 3-attempt retry/backoff.

### Previous (v2.0.11)

- **Diagnostic Log & Event Secret Redaction (`reaToolExecutor.ts`):** `get_diagnostics_and_logs` now runs `redactPotentialSecrets` over returned log messages and runtime event string fields before sending data back to the agent.
- **Explicit Invalid `projectId` Guards (`reaToolExecutor.ts`):** `get_diagnostics_and_logs` and `navigate_app_screen` now return `ok: false` when an explicitly requested `projectId` does not match any project instead of silently falling back to the active project.
- **Complete 22-Route Tool Description (`reaAgentTools.ts`):** Updated `navigate_app_screen` to list `ai` and `project_detail` alongside the other 20 routes so all 22 `AppRoute` destinations are advertised.

### Previous (v2.0.10)

- **Truthful Unavailable-Data Errors (`reaToolExecutor.ts`):** `analyze_security_posture`, `analyze_manifest_permissions`, `detect_packers`, and `discover_preview_screens_and_ir` now return `ok: false` when required extraction/decompilation data is unavailable instead of reporting a fake clean audit or empty result.
- **Explicit Traversal-Path Rejections (`reaToolExecutor.ts`):** `inspect_native_elf` and `inspect_sqlite_database` now check `fetched.rejected` before missing-byte fallbacks so unsafe paths clearly report `Unsafe ... path rejected`.
- **Blocked SQLite Query Visibility (`reaToolExecutor.ts`):** `inspect_sqlite_database` now surfaces blocked read-only policy rejections directly in its `summary` alongside `queryResult.allowed: false`, and reports the normalized archive path.
- **Null-Safe APK Hash Comparison (`apkCompareEngine.ts`):** `compareApkPackages` safely handles missing `sha256Hex` values on partial extraction records instead of throwing `Cannot read properties of undefined (reading 'toLowerCase')`.

### Previous (v2.0.9)

- **Block Read-Only Format Override Bypass (`reaToolExecutor.ts`):** `write_working_copy_file` now checks the detected format before honoring any `format` override, rejecting attempts to write over read-only targets like `classes.dex`, `resources.arsc`, `.so`, or reconstructed `.java` files.
- **Explicit String Guards (`reaToolExecutor.ts`):** Rejects omitted/non-string `newContent` in `write_working_copy_file`, omitted/non-string `replacement` in `patch_working_copy_file`, and empty `artifactPath`/`revisionId` in `restore_working_copy_revision`.
- **Normalized Revision Filtering (`reaToolExecutor.ts`):** `list_working_copy_revisions` normalizes `extracted/vN/` and `./` prefixes when filtering by `artifactPath`.
- **Sanitized Abort & Round-Limit Exits (`reaAgentClient.ts`):** Returns immediately on abort during the edit approval prompt and runs `sanitizeReplayStepsForThoughtSignatures` on all abort and round-limit returns so no dangling `function_call` remains.

### Previous (v2.0.8)

- **Two-Pass Search Indexing (`explorerEngine.ts`):** Indexes compact metadata (classes, methods, fields, string constants, ARSC resources, and `AndroidManifest.xml` components) across ALL classes before bulky Java-like/Smali text lines, so large APKs (>100 classes) no longer evict late strings, resources, or manifest components under the 25,000-entry cap.
- **`search_code` Regex Error Reporting (`reaToolExecutor.ts`):** Invalid or unsafe regex patterns now return `ok: false` with the validation error in `summary` instead of silently returning `ok: true` with 0 matches.
- **`list_classes` Empty-Filter Diagnostics (`reaToolExecutor.ts`):** Includes `totalUnfilteredClasses` and `availableDexFiles` so the agent immediately knows whether a `0 of 0` result came from a mismatched filter instead of an empty APK.
- **`read_class_code` Empty Identifier Guard (`reaToolExecutor.ts`):** Rejects empty/whitespace identifiers cleanly instead of matching the first class via `.includes('')`.
- **`read_manifest` & `read_xml_document` Truthful Errors (`reaToolExecutor.ts`):** Return `ok: false` when neither overview nor XML is available (or when listing XML docs fails decompilation).

### Previous (v2.0.7)

- **`select_project` Name & Query Fallback (`reaToolExecutor.ts`):** Resolves exact project name or package name passed in `projectId`, and falls back to `query` when a stale `projectId` does not match.
- **`sync_live_update_preview` Accurate Rebuild Status & Diagnostics (`reaToolExecutor.ts`):** Reports Smali-only or non-previewable edits cleanly as `ok: true` with `state: 'REBUILD_REQUIRED'` and includes `outcome` and full `diagnostics` so failed XML validation is immediately actionable.
- **`run_rebuild_preflight` Stage 2 Edit Checks (`reaToolExecutor.ts`):** Keeps Stage 1 fail-closed without a signing profile while still running Stage 2 working-copy checks so invalid, unsupported, or cross-project revisions are caught and reported immediately (`editsValidationOk`, `invalidRevisions`, `signingProfileRequired`).
- **`list_jobs_and_activity` Explicit Filtering (`reaToolExecutor.ts`):** Returns all workstation jobs when `projectId` is omitted and returns `ok: false` when an explicitly requested `projectId` does not exist instead of silently returning all jobs.

### Previous (v2.0.6)

- **Zero Lost Investigation History on Errors/Warnings (`reaAgentClient.ts`, `AiScreen.tsx`, `aiChatHistoryStore.ts`):** Any API error, HTTP 400/500 warning, or abort now keeps every completed tool call, reasoning thought, partial reply, and working-copy edit visible and saved in chat history with an inline error banner and **Retry from checkpoint** / **Stop here** controls instead of replacing the message with a bare error box.
- **Strict Gemini Turn-Order Enforcement (`reaAgentMemory.ts`, `server.ts`):** Always anchors a leading `user_input` turn when trimming long conversations, ensures every `function_call` turn immediately follows a `user_input` or `function_result` turn, and converts interrupted/dangling calls into compact plain-text context — fixing HTTP `400 Please ensure that function call turn comes immediately after a user turn or after a function response turn`.
- **Atomic `priorSteps` Compaction (`AiScreen.tsx`):** Replaced raw `result.nextSteps.slice(-60)` truncation with atomic turn compaction so long resumed sessions stay valid across batches.

### Previous (v2.0.5)
- **Thought-Signature Preservation (`reaAgentMemory.ts`):** Compaction no longer drops older `thought` steps that carry a cryptographic `signature` — it keeps the signature intact while stripping only verbose summary text, and keeps `thought + function_call + function_result` blocks grouped as single atomic turns when trimming.
- **Verbatim Signature Storage (`aiChatHistoryStore.ts`):** Skips secret redaction and length truncation on `signature` / `thought_signature` fields and trims saved `priorSteps` by whole model turns instead of slicing mid-turn.
- **Legacy Orphaned Tool-Call Repair (`reaAgentMemory.ts`, `server.ts`):** Both the client and `/api/ai/step` now automatically convert any older saved `function_call` / `function_result` missing its `thought_signature` into a compact plain-text context recap, preventing HTTP 400 errors even in existing conversations or older installed APKs.

### Previous (v2.0.4)
- **Valid Dalvik Smali Descriptors (`decompilerEngine.ts`):** Preserves raw Dalvik type descriptors alongside human-readable FQN names so newly disassembled `.field` and `.method` directives (and method metadata descriptors) emit standard Smali syntax (e.g., `.method public <init>()V`, `.field public static final COUNT:Ljava/lang/String;`) while keeping Java-like reconstruction readable.
- **Legacy Smali Auto-Normalization (`editorEngine.ts`, `CodeEditorScreen.tsx`, `DecompilerScreen.tsx`):** Automatically upgrades previously cached `.field` / `.method` lines using older `:void` / `:java.lang.String` notation to Dalvik descriptors on open so already-imported APKs show zero false-positive errors.
- **Refined Smali Return-Type Validator (`editorEngine.ts`):** Keeps strict `ERROR` checks on genuinely malformed descriptors while reporting raw legacy `:void`-style signatures as a helpful `WARN` (`SMALI_LEGACY_RETURN_TYPE`).

### Previous (v2.0.3)
- **Rate-Limit Pause & Resume (`reaAgentClient.ts`, `AiScreen.tsx`, `server.ts`):** When Gemini returns HTTP 429 (`RESOURCE_EXHAUSTED` / `RATE_LIMITED`), the agent preserves every fetched tool result, thought, partial reply, and working-copy edit instead of wiping the message with a red error box, and displays **Continue** (with `Retry-After` countdown) and **Stop here** buttons.
- **Cross-Chat Memory (`reaAgentMemory.ts`, `AiScreen.tsx`):** Automatically passes a compact, secret-redacted summary of previous chats (last tasks, inspected files, and working-copy edits, prioritizing the active APK) into new and switched chats, with a subtle active-memory badge on empty chats and **Paused** markers in Saved AI Chats.
- **Rate-Limit Step Compaction & Split Batches:** Compacts older oversized tool payloads before each model call, splits long prompts on paragraph boundaries, and pauses cleanly between 6-round tool batches so large investigations don't lose progress.
- **Cleaner Mobile Code Wrapping (`SafeMarkdownView.tsx`):** Keeps inline code identifiers whole on wrap instead of breaking mid-word on narrow phone screens.

### Previous (v2.0.2)
- **Fixed Extracted Text Asset Key Mismatch (`CodeEditorScreen.tsx`):** Replaced `entry.outputRelativePath` (`extracted/vN/...`) lookups with normalized `archivePath` lookups and batched on-demand archive reading so real `.json`, `.txt`, `.properties`, `.yaml`, `.cfg`, `.ini`, and other text assets actually load and become editable in working copies.
- **On-Demand Large-APK Entry Reader (`apkEngine.ts`, `reaToolExecutor.ts`):** Added safe, single-entry filtered ZIP reads (supporting both single `.apk` and split `.apks`/`.xapk` containers) so AI tools (`read_text_artifact`, `write_working_copy_file`, `inspect_native_elf`, `inspect_sqlite_database`) and the Code Editor can read files even when they exceeded the initial browser cache cap. Also prioritizes text assets ahead of binary images during extraction.
- **Honest, Clearer Read-Only UX (`CodeEditorScreen.tsx`):** Reconstructed Java-like views remain strictly read-only, now with a one-tap **Open Editable Smali** button inside the banner, a calm mobile **READ-ONLY** info bar with **Edit Smali** quick action (instead of a red `ERROR` bar), and **All / Edit / Locked** filter tabs in the Artifacts drawer.

### Previous (v2.0.1)
- **HTML Fallback Detection (`reaAgentClient.ts`):** Cleanly detects when `/api/ai/health` or `/api/ai/step` returns HTML (`index.html` SPA fallback with HTTP 200 inside Capacitor Android WebView) and shows a clear backend connection prompt instead of raw JSON parse errors.
- **Connect Backend URL Panel (`AiScreen.tsx`):** Added a public HTTPS server URL control (strictly validated — no API keys ever entered or stored in the app) so an installed Android APK can connect to a Render backend immediately without rebuilding, plus auto-expand when disconnected.
- **Render Cold-Start Hint:** Adds a helpful note on network errors that Render Free-tier servers may take 30–60s to wake up.

### Previous (v2.0.0)
- **Version Alignment for Public Release (`v2.0.0`, `versionCode: 102`):** Synchronized version metadata across `package.json`, `package-lock.json`, `src/core/security.ts`, `src/engines/testingLabEngine.ts`, release docs, workflow example, and version-parity tests.
- **Preserved Production Integrations:** Keeps application ID `com.aistudio.apkinspector.vkmqtr`, all 4 GitHub Android signing secrets, `VITE_AI_API_BASE_URL` Render backend routing, Shizuku integration, native plugins, and all release/secret policy checks intact.

### Previous (v1.89.0)
- **Render Build Fix (`render.yaml`):** Updated `buildCommand` to `npm install --include=dev && npm run build` while keeping `NODE_ENV=production`, ensuring TypeScript, Vite, `@types/react`, and `@types/react-dom` are installed during Render builds.
- **Vite Client Type Declarations (`src/vite-env.d.ts`):** Added `/// <reference types="vite/client" />` so CSS imports (`./index.css`) and `import.meta.env` are properly typed without workarounds.
- **Synchronized `package-lock.json`:** Generated/updated `package-lock.json` to match `package.json` (`react`/`react-dom` `^19.1.0`, `@types/react`/`@types/react-dom` `^19.1.5`) alongside the existing `bun.lock`.

### Previous (v1.88.0)
- **Render Blueprint (`render.yaml`):** Ready-to-deploy Node web service config using `npm install && npm run build`, `npm start`, and `/api/ai/health` health checks with `GEMINI_API_KEY` set strictly as a Render secret (`sync: false`).
- **CORS Allowlist & Reverse-Proxy Hardening (`server.ts`):** Added `trust proxy` support, exact-origin `REA_ALLOWED_ORIGINS` allowlisting (supporting Capacitor origins like `https://localhost` and `capacitor://localhost` without wildcard `*`), and same-origin protocol+host verification.
- **Per-IP Rate Limiting:** Added sliding-window rate limiting on `POST /api/ai/step` (`REA_AI_RATE_LIMIT_PER_MIN`, default `30`/min) returning HTTP `429` with `Retry-After`.
- **Android / External Backend Routing (`VITE_AI_API_BASE_URL`):** Added `resolveAiApiUrl` in the AI client (enforcing `https://` for remote backends or `http://localhost`/`127.0.0.1` for local dev), wired into `.github/workflows/android-apk.yml`, and documented in `docs/RENDER_BACKEND_DEPLOY.md`.

### Previous (v1.87.0)
- **Saved AI Chat History Drawer:** Added a **History** button in the AI header with search, **New AI Chat**, resume with saved conversation context, inline rename, delete, and 2-step **Clear All** confirmation.
- **AI Chats Inside Main History Tab:** Added an **AI Chats** filter chip to the bottom **History** tab so saved conversations can be browsed, deleted, or tapped to resume directly in the AI Agent.
- **Secret Redaction & Automatic Migration:** Compacted saved sessions redact potential secrets, strip oversized raw tool payloads, and auto-migrate legacy single-chat storage safely.
- **Clearer Key Messaging:** Updated server-missing-key notices to specify **AI Studio's Settings > Secrets** (the app itself intentionally keeps API keys strictly server-side with no key-entry UI).

### Previous (v1.86.0)
- **Autonomous End-to-End Task Execution:** Expanded the AI Agent from 24 to **31 live REA tools** with `select_project`, `run_artifact_extraction`, `run_decompilation`, `sync_live_update_preview`, `run_rebuild_preflight`, `run_self_diagnostics`, and `list_jobs_and_activity`.
- **On-Demand Auto-Extraction & Decompilation:** Read, search, analysis, and edit tools now automatically extract and decompile imported APKs inside the AI turn instead of returning "Run Decompiler first" errors.
- **No More Mid-Turn Redirects:** `navigate_app_screen` now attaches a non-disruptive **Open Screen** shortcut button by default so tasks finish completely in chat; explicit screen switches defer until after the reply finishes.
- **Live Sub-Step Progress & Higher Tool Cap:** Shows real-time extraction/decompilation progress in tool cards and raises the multi-step tool limit from 12 to 20 rounds.

### Previous (v1.85.0)
- Replaced the bottom-right Settings tab with the new **AI** page powered by **Gemini 3.5 Flash-Lite** via a server-side Express proxy (`/api/ai/step`, `/api/ai/health`).
- Connected **24 live REA tools** covering project overview, artifact browsing, class/code reading, indexed search, Manifest/XML/ARSC inspection, static call graph, security posture, permission analysis, packer detection, ELF parser, SQLite inspector, APK comparison, preview IR, diagnostics, navigation, and isolated working-copy editing (write, patch, restore).
- Added optional **Approve Edits** vs **Auto-Apply** confirmation gate, reasoning-level toggle (`minimal`/`low`/`medium`/`high`), snippet/file attachment, collapsible live tool-call traces, and safe React Markdown rendering.
- Kept **Settings** one tap away from the Home and AI headers plus the desktop side-rail footer.

### Previous (v1.84.0)
- **Runnable Isolated Host Rebuild Server:** Added `server/rebuild/hostServer.ts` exposing `GET /health`, `POST /v1/rebuild/stage`, `POST /v1/rebuild/jobs`, `GET /v1/rebuild/jobs/:id`, and `POST /v1/rebuild/jobs/:id/cancel` with constant-time Bearer auth (`REA_REBUILD_BEARER_TOKEN`), strict origin allowlisting (`REA_REBUILD_ALLOWED_ORIGIN`), server-derived owner isolation, forbidden-field rejection, and fail-closed `503 TOOLCHAIN_NOT_DEPLOYED` handling.
- **Safe Toolchain Probe & Rootless Docker Worker:** Added `server/rebuild/toolchainRunner.ts` (`execFile`, zero shell) and `server/rebuild/Dockerfile` pinning OpenJDK 17, Android Build Tools 35.0.0, and Apktool 2.10.0.
- **Live Update Host Probe & Debug Self-Test Bridge:** Added an in-memory-only Host Rebuild Service health check card in Live Update (tokens never saved to storage), added `src/engines/debugSelfTestBridge.ts` enforcing `android:debuggable="true"` + HTTPS/loopback + read-back hash checks + rollback, and cleaned up remaining `Part 12`/`Part 14` copy strings.
- **Shizuku UserService Lifecycle Host:** Added `native/android/services/ReaShizukuUserServiceHost.kt` providing `IBinder.DeathRecipient` teardown, `bindUserService`/`unbindUserService`, and a bounded in-memory `ReaBoundedMemoryLogReader` with zero shell execution, zero process spawning, and zero `READ_LOGS` permission.
- **Previously Included (`v1.83.0`–`v1.33.0`):** Paginated ARSC, Web Worker offload, 14+ packer catalog, pure-TS SQLite B-tree viewer & drawable `@color/*` resolution (`v1.83.0`); real-device UI fixes, Kotlin cleanup & packer stub warnings (`v1.82.0`); Kotlin compile fixes (`v1.81.0`); remote emulator retirement (`v1.80.0`); documentation, security spec, Android 12–16 matrix & CI hardening (`v1.79.0`); Settings "Advanced Android Access" (`v1.78.0`); Local Execution UI screen & 10 components (`v1.77.0`); diagnostics & resource policy upgrade (`v1.76.0`); Kotlin `ReaScreenCapturePlugin` & MediaProjection service (`v1.75.0`); Kotlin `ReaAccessibilityService` & XML config (`v1.74.0`); target-app binding & plugin lifecycle alignment (`v1.73.0`); `ReaPackageInstallerPlugin` & split APK hardening (`v1.72.0`); Kotlin Shizuku safe operation registry & bounded logcat (`v1.71.0`); Kotlin `ReaShizukuPlugin` lifecycle & UID identity (`v1.70.0`); plugin injector upgrade (`v1.69.0`); execution coordinator & consent gates (`v1.68.0`); capability resolver & preflight engine (`v1.67.0`); safe operation registry & provider contracts (`v1.66.0`); redaction & evidence provenance (`v1.65.0`); Local Execution session store & state machine (`v1.64.0`); contracts & error model (`v1.63.0`).

## Notes & Known Limitations
- Native Kotlin plugins under `native/android/` are source-staged and unit-tested for injection/hygiene, **not yet compiled inside this browser-only container**. CI compilation runs in `.github/workflows/android-apk.yml`.
- Physical Android 12–16 device acceptance testing in `docs/device-tests/LOCAL_EXECUTION_ANDROID_12_16_MATRIX.md` and deploying an external Docker build worker remain required before public production promotion.
- Browser mode remains offline-first and `BROWSER-ONLY` (IndexedDB/`localStorage`, no cloud sync, no `PackageInstaller`, no live external app hooking).
- Real APK rebuild/alignment/signing requires an external user-controlled host implementing `docs/HOST_REBUILD_SERVICE_SPEC.md`; no build server is bundled or hosted by REA.

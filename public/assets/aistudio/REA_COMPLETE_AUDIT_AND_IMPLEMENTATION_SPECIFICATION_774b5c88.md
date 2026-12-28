# REA — Complete Repository Audit, Fixes & Feature Implementation Specification

**Document type:** Implementation specification only  
**Target repository:** `Shubham312600/REA`  
**Baseline observed during audit:** commit `182df16e`, app version `2.0.40`, Android `versionCode 142`  
**Backend:** `https://apk-inspector-rea-backend-sri3.onrender.com`  
**Important:** This document does not modify the repository. It is a detailed plan for the coding agent to implement in controlled phases.

---

# 1. Mission and non-negotiable principles

The goal is to make REA a reliable Android reverse-engineering and APK analysis environment with coordinated AI agents, robust Android-device execution, durable backend jobs, safe code modification, and verifiable results.

This is an extension and hardening project, not a greenfield rewrite. The repository already contains substantial APK analysis, workspace, Android native integration, Shizuku, Gemini tool, and five-agent orchestration functionality. Inspect and reuse these systems before adding replacements.

## Non-negotiable rules

1. Do not rewrite working subsystems just to make the architecture look different.
2. Do not create a separate Security Agent. Security remains a deterministic policy and validation responsibility, supported by Reviewer and Testing.
3. Never fabricate APK findings, test results, tool execution, device capabilities, code changes, or verification status.
4. Distinguish real execution, static analysis, simulation, inference, and unverified results.
5. Never report a local Android operation as complete until the Android app returns its result and evidence.
6. Never silently overwrite original project files. Use isolated branches/workspaces and reviewable patches.
7. Keep API keys, signing credentials, tokens, and private configuration in approved secret storage. Never commit them.
8. Preserve Android application ID `com.aistudio.apkinspector.vkmqtr`.
9. Preserve signing/release configuration unless a deliberate, documented migration is approved.
10. A successful CI build does not prove physical-device functionality.
11. Implement small, independently testable phases, not a one-shot rewrite.
12. Every important capability needs an observable status, error path, and acceptance test.

# 2. Existing repository baseline — preserve and extend

The audit baseline identified the following architecture. Verify it against the latest repository before implementation because files may have changed.

## 2.1 Existing multi-agent backend

- `server/multiAgent/orchestrator.ts`
- `server/multiAgent/router.ts`
- `server/multiAgent/geminiAdapter.ts`
- `server/multiAgent/toolBroker.ts`
- `server/multiAgent/messageBus.ts`
- `server/multiAgent/resumableRunner.ts`
- `server/multiAgent/store/types.ts`
- `server/multiAgent/store/postgresStore.ts`
- `server/multiAgent/store/memoryStore.ts`
- `server/multiAgent/store/redact.ts`
- `server/multiAgent/contextBuilder.ts`
- `server/multiAgent/evidenceStore.ts`

## 2.2 Existing client multi-agent modules

- `src/features/ai/multiAgent/agentRegistry.ts`
- `src/features/ai/multiAgent/agentSelector.ts`
- `src/features/ai/multiAgent/planValidator.ts`
- `src/features/ai/multiAgent/approvalService.ts`
- `src/features/ai/multiAgent/scheduler.ts`
- `src/features/ai/multiAgent/toolPolicy.ts`
- `src/components/ai/MultiAgentControlRoom.tsx`
- `src/components/ai/AgentLiveInspectorDrawer.tsx`

## 2.3 Existing five-agent team

| Agent | Responsibility |
|---|---|
| Lead AI | Understands the request, plans, delegates, tracks progress, and produces the final response. |
| Developer | Performs approved code changes in an isolated workspace and reports exact diffs. |
| Reviewer | Independently checks plans, diffs, assumptions, safety, and evidence. |
| Research | Researches technical documentation, APIs, compatibility, and implementation options. |
| Testing | Creates and runs tests, validates behavior, and reports failures and coverage gaps. |

Agents may collaborate, challenge claims, and exchange evidence. They must not approve their own work as independent verification.

## 2.4 Existing Android/native architecture

Known native integrations include `ReaCapabilitiesPlugin`, `ReaDiagnosticsPlugin`, `ReaDocumentPickerPlugin`, `ReaInstalledAppsPlugin`, `ReaPackageInstallerPlugin`, `ReaScreenCapturePlugin`, `ReaShizukuPlugin`, and `ReaWorkspacePlugin`, plus the Capacitor bridge and Shizuku integration.

Preserve the current permission model. Standard Android, Shizuku ADB, and Shizuku Root are distinct capability levels. Root-only functionality must not be advertised as available on an ordinary non-rooted device.

## 2.5 Existing functionality to audit before changing

The repository already contains or has contained substantial implementations for APK import/workspaces, extraction/decompilation, static analysis, resource and manifest inspection, code/project browsing, call-graph analysis, preview/reconstruction, Gemini tool definitions, multi-agent orchestration, evidence and tool brokering, GitHub integration and working-copy/code-modification workflows, Android native plugins, Shizuku, and debug/signed-release CI.

Do not build duplicate engines. Map current entry points, data models, tool contracts, and UI screens first.

# 3. Critical fixes — P0 production reliability

## 3.1 Make PostgreSQL the durable production store

**Audit risk:** `createMultiAgentStore()` selects PostgreSQL only when the required `SQL_*` environment variables are present; otherwise it falls back to `InMemoryMultiAgentStore`. The audited Render blueprint did not visibly provision PostgreSQL. The live Render environment is not visible to a repository audit, so do not assume which store is currently active.

**Mechanism:**

1. Inspect `createMultiAgentStore()` and enumerate all required SQL variables.
2. Provision managed PostgreSQL or document repeatable attachment of a database to Render.
3. Configure production connection details through secret environment configuration.
4. Run schema migrations automatically before accepting traffic.
5. Add database readiness and schema-version checks.
6. In production, never silently fall back to memory. Fail startup or mark the service unhealthy if durable storage is required but unavailable.
7. Permit memory storage only when explicitly selected in development/test.
8. Expose safe diagnostics such as `storageMode` and `durable`; never expose credentials.
9. Add CI integration tests against real PostgreSQL.

**Acceptance:** tasks, agent messages, evidence, approvals, and checkpoints survive server restarts; migrations are repeatable; database loss is visible and cannot masquerade as healthy durable service.

## 3.2 Persist approvals and pending tool requests

**Audit risk:** `ApprovalService` has in-memory records in addition to database persistence. `CentralToolBroker` retains pending client tool requests and counters in process memory. Restart recovery is incomplete unless these are reconstructed correctly.

**Mechanism:** make the database the source of truth for approval requests, decisions, expiry, and consumption. Persist pending tool request IDs, target device/session, required capability, normalized-arguments hash, creation/expiry time, and status. Bind approval to the exact action, arguments, task, workspace, and requesting agent. Use one-time state transitions and database transactions/conditional updates. Reload valid pending work at startup and mark expired requests accurately.

**Acceptance:** restart does not lose valid approval state; approvals cannot be replayed with modified arguments; expired approvals cannot execute; concurrent requests cannot consume one approval twice.

## 3.3 Introduce a durable background worker

**Audit risk:** the router starts background work using an in-process promise. A Render restart, redeploy, sleep, or crash can interrupt it. `ResumableRunner` is a foundation, not a durable queue. Removing an application-level timeout does not make work durable across process restarts.

**Mechanism:** implement a PostgreSQL-backed job lifecycle:

`queued → claimed → running → waiting_for_device / waiting_for_approval → retry_wait → completed / failed / cancelled`

Each job records job/task IDs, user/project/workspace, plan/dependencies, current agent/step, attempt count, retry policy, lease owner/expiry, heartbeat, checkpoint, cancellation flag, idempotency key, timestamps, and sanitized errors/results.

Workers must claim jobs transactionally, renew leases with heartbeats, checkpoint meaningful progress, release leases while waiting for device/approval, recover expired leases, retry only retryable errors with exponential backoff and jitter, dead-letter permanent failures, respect quotas/concurrency, make tool calls idempotent, and shut down gracefully.

**Acceptance:** killing a worker mid-task allows another worker to resume from a valid checkpoint without duplicate non-idempotent side effects. Job state is visible in the UI.

## 3.4 Make Android ↔ backend tool execution reliable

**Audit risk:** APK/workspace, IndexedDB, and native-device tools execute on Android. Polling requires the app to be alive. The backend cannot continue local device work after the app closes.

**Mechanism:**

1. Backend creates a durable `client_tool_request` with unique request ID and idempotency key.
2. Android polls or receives pending requests.
3. Android validates schema, app session, workspace, permission, and capability.
4. Android acknowledges receipt before execution.
5. Android reports started/progress/final result.
6. Result includes structured output, timestamps, tool version, device capability context, and evidence references.
7. Backend verifies identity and stores result durably.
8. Android retries result delivery safely after network loss.
9. Backend deduplicates repeated acknowledgements/results.
10. Expired requests become `expired` and are not silently executed later.

States: `queued → delivered → acknowledged → running → result_pending → completed`, plus `waiting_for_device`, `waiting_for_permission`, `failed`, `expired`, and `cancelled`.

On disconnect, show “Waiting for Android device”, preserve job/checkpoint, do not claim local work completed, and resume only when the authorized app reconnects. Permit safe cancellation/retry.

**Acceptance:** app closure does not lose task state; reconnect resumes the correct request; duplicate polling does not execute twice; stale sessions cannot submit results for newer requests; final answers cite actual Android evidence.

# 4. Multi-agent intelligence and collaboration

## 4.1 Dynamic task decomposition

Lead AI creates a structured plan. Each task has objective, inputs, expected outputs, required tools, dependencies, risk, and acceptance criteria. `planValidator.ts` validates schema, dependency cycles, permissions, and tool availability. Independent tasks may run in parallel; dependent tasks wait. Plan revisions are versioned and recorded. No task is complete without a measurable completion condition.

## 4.2 Agent discussion and challenge protocol

1. Lead assigns a task.
2. Agent publishes a structured proposal/result to the message bus.
3. Relevant agents challenge assumptions or request evidence.
4. Research supplies source-backed technical information.
5. Developer supplies patch and implementation notes.
6. Testing supplies actual test output.
7. Reviewer independently checks result.
8. Lead resolves disagreement using evidence and acceptance criteria, not majority vote.

Message types should include `task_assigned`, `proposal`, `question`, `challenge`, `evidence_submitted`, `tool_requested`, `tool_result`, `review_requested`, `review_passed`, `review_rejected`, `task_blocked`, and `task_completed`. Every message links to run, task, agent, and timestamp.

## 4.3 Evidence-based disagreement resolution

Identify the disputed claim; record each position and evidence; ask Research to verify external claims; ask Testing for a reproducible check; ask Reviewer to assess independently; then have Lead record the decision and remaining uncertainty. Do not choose the most confident-sounding answer.

## 4.4 Independent Reviewer gate

Reviewer receives the actual plan, patch/diff, test output, tool receipts, and evidence—not merely Developer's summary. Check requirement coverage, correctness, regressions, security/permission boundaries, data integrity, error/retry paths, compatibility, tests, reproducibility, documentation, and whether claims match evidence.

Outcomes: `approved`, `approved_with_conditions`, `changes_requested`, `blocked_insufficient_evidence`. Developer cannot change a review result. A changed patch requires a new review.

## 4.5 Durable task memory

Store task-scoped project facts, approved constraints, relevant tool results, failed approaches, checkpoints, open questions, and assumptions. Scope memory by user/project, define retention, redact secrets, and provide suitable inspection/deletion controls. Never mix unrelated users' project context.

## 4.6 Model health, quota, and fallback

Existing code supports `GEMINI_LEAD_API_KEY`, `GEMINI_DEVELOPER_API_KEY`, `GEMINI_REVIEWER_API_KEY`, `GEMINI_RESEARCH_API_KEY`, and `GEMINI_TESTING_API_KEY`, with a shared `GEMINI_API_KEY` fallback. The audited Render blueprint explicitly declared the shared key; dedicated keys may need manual configuration in the live service. Do not assume they are present.

Add per-agent model/provider health checks; request/token/latency/retry/error accounting; quota detection; bounded concurrency; backoff; explicitly configured compatible fallback; and safe diagnostics that never expose key values. Separate API keys do not guarantee separate quotas; provider account/billing arrangements determine quota.

**Acceptance:** one agent's quota failure does not corrupt the run; blocked agent and reason are visible; secrets never appear in logs, UI, errors, or Git history.

# 5. Safe GitHub and code-modification workflow

## 5.1 Isolated working copies

Read repository/branch metadata; create a task branch from intended base; create isolated worktree; apply changes only there; record base SHA and changed files; run formatting, typecheck, tests, and build; generate unified diff; request Reviewer inspection; require explicit human approval before push/release.

## 5.2 Patch safety

Validate paths and reject traversal. Reject unexpected binary/oversized changes unless allowed. Detect generated files and lockfile changes. Preview destructive operations. Preserve edits made after task start. Use atomic writes and rollback metadata. Never run arbitrary shell commands without an allowlisted policy and approval rules.

## 5.3 Git workflow states

`created → editing → validation → review → awaiting_approval → ready_to_push → pushed`

Failure states: `validation_failed`, `review_rejected`, `approval_denied`, `conflict`, `rolled_back`.

## 5.4 Required UI information

Show repository/branch, base commit SHA, task ID, added/modified/deleted files, diff, exact tests and results, Reviewer decision, approval status, pushed commit SHA, and rollback availability. Use precise wording: proposed, applied in isolated workspace, tests passed, pushed. Never say “fixed” when only a patch was generated.

# 6. Android application reliability

## 6.1 Capability detection

Create one authoritative capability report. Each capability has ID, availability, required Android version/permission, Shizuku/root requirement, authorization state, last checked time, and failure/remediation. Distinguish Standard Android, Shizuku ADB-authorized, and Shizuku Root-authorized. A library being installed does not prove runtime authorization.

## 6.2 Shizuku lifecycle

Test initial availability, authorization, denial, service death/restart, device reboot, permission revocation, reconnection, version incompatibility, timeout, and cancellation. UI states must distinguish `not installed`, `not running`, `permission required`, `connected`, `disconnected`, and `unsupported`.

## 6.3 APK import and workspace integrity

Handle large APKs, supported split APKs/app bundles, duplicate imports, interrupted imports, low storage, corrupt APKs, SAF permission revocation, process death during extraction, and cleanup/recovery. Use temporary staging and atomic promotion. Never delete source APK unless explicitly requested.

## 6.4 Package installation and device actions

Show package/version/signing identity where available, requested permissions, and source file. Require explicit confirmation. Use Android's supported installer. Distinguish cancellation from failure. Never attempt silent installation on ordinary Android. Gate Shizuku/root behavior on verified authorization and explain it clearly.

## 6.5 Native plugin diagnostics

Report plugin registration, bridge connectivity, supported methods, permission state, last successful invocation, last error, Android API level, and app version. Do not expose sensitive device identifiers.

## 6.6 Performance and lifecycle

Test large APK analysis, memory pressure, background/foreground, rotation/activity recreation, process death/restore, low storage, network changes, battery restrictions, long-running progress, and cancellation. Heavy work must not block UI. Provide progress and resumability where practical.

# 7. Product features to add

Implement after P0 reliability, or in parallel only when isolated from critical paths.

## P1 — Core product improvements

### 7.1 Project Intelligence Graph

Create a navigable graph linking APK/package, modules/DEX, classes/methods, resources/layouts, manifest components, permissions, intents/deep links, API references, dependencies, call relationships, and findings.

**Mechanism:** reuse current parsers; normalize stable entity IDs; store edges with provenance/source locations; incrementally build graph; support search/filter/path exploration; selecting a node opens the existing inspector; label inferred relationships separately from extracted ones.

**Acceptance:** every edge has a source or inferred label; no duplicate parsing engine is introduced.

### 7.2 APK Comparison Workspace

Compare package/version metadata, signing certificate information where available, manifest/permission changes, added/removed classes and methods, resource/dependency changes, file sizes, and findings. Use stable normalized identifiers and content hashes. Provide side-by-side diffs and export. Mark incomplete comparisons clearly.

### 7.3 Evidence-linked findings and reports

Each finding includes ID/severity/title/explanation, source APK and analysis run, file/class/method/resource location, evidence, detection method, confidence/limitations, reproduction steps, recommendation, and observed/inferred/unverified classification. Export Markdown, JSON, and printable reports. Do not label heuristics as confirmed vulnerabilities without sufficient evidence.

### 7.4 AI Code Review Workspace

Show proposed change summary, file tree/unified diff, inline Reviewer comments, testing evidence, risk checklist, approval controls, and apply/reject/rollback. Connect to real task and Git state; no production demo data.

### 7.5 Automated Testing Lab

Generate plans, run static checks/unit/integration tests, request supported Android-device execution, collect logs/screenshots only with permission, compare expected/actual behavior, and attach evidence. Clearly distinguish executed tests, generated-but-not-run tests, simulations, and tests blocked by device/permission.

### 7.6 Agent Control Room improvements

Extend `MultiAgentControlRoom` and `AgentLiveInspectorDrawer`. Show run/task tree, agent state/assignment, messages, evidence, tool calls/results, approval waits, device state, retries/checkpoints, usage/latency, and errors. Support pause/resume/cancel/inspect/approve. Heartbeat expiry must prevent an unreachable agent appearing to think forever.

### 7.7 AI usage and performance dashboard

Show calls per agent, tokens and estimated usage when available, latency, error/retry rates, task outcomes, tool time, queue/device wait time, and provider health. Label estimates as estimates; never invent costs.

## P2 — Advanced features

### 7.8 Unified project search

Search decompiled source, manifest, resources, class/method names, strings, permissions, findings, agent messages, and evidence. Add filters, exact match, case sensitivity, and navigation to result location.

### 7.9 Smart investigation templates

Templates: understand app architecture, investigate permission, trace network endpoint, compare APKs, find entry points, inspect exported components, investigate crash, and review suspected security issue. Templates create plans using existing tools; no guaranteed outcome claims.

### 7.10 Reproducible investigation bundles

Export APK hash/metadata, tool/app versions, analysis configuration, findings/evidence, relevant logs, report, and reproduction steps. Exclude credentials/private keys/unrelated files. Let user inspect contents before export.

### 7.11 Project history and checkpoints

Timeline of imports, analyses, findings, agent tasks, code changes, reviews, approvals, and exports. Reopen prior results and compare runs. Make retention/deletion explicit.

# 8. Backend architecture and data model

Inspect existing SQL schema/store interfaces first. Extend existing tables/migrations where possible; do not create a parallel schema without justification.

Recommended logical entities:

| Entity | Purpose |
|---|---|
| `projects` | User-owned analysis projects and metadata. |
| `workspaces` | Isolated local/server workspace references. |
| `apk_artifacts` | APK metadata, hashes, storage references, import state. |
| `analysis_runs` | Versioned analysis execution and status. |
| `findings` | Normalized findings with provenance and confidence. |
| `agent_runs` | Multi-agent run lifecycle/configuration. |
| `agent_tasks` | Task graph, dependencies, state, attempts, checkpoints. |
| `agent_messages` | Durable agent communication. |
| `evidence_records` | Evidence and provenance references. |
| `approval_requests` | Action-bound approval state. |
| `tool_requests` | Server and Android-client tool request lifecycle. |
| `tool_receipts` | Immutable tool execution result record. |
| `worker_leases` | Job ownership and heartbeat. |
| `usage_events` | Provider usage, latency, and errors. |
| `audit_events` | Important user/system actions. |
| `schema_migrations` | Applied migration tracking if not already handled. |

Integrity requirements: foreign keys where appropriate, indexes for run/task/project lookups, unique idempotency keys, transactions for state transitions, UTC timestamps, large artifact storage outside relational rows where appropriate, retention rules, secret redaction, and user/project ownership enforcement on every API operation.

API requirements: validate requests/responses with schemas; authenticate user/session; enforce ownership server-side; paginate lists; return stable safe error codes; use request IDs/idempotency keys; version changed contracts; rate-limit expensive operations; never return raw stack traces or environment details.

# 9. Security, privacy, and safety controls

There is no separate Security Agent. Implement controls in application code, middleware, tool policy, Reviewer checks, and Testing.

## 9.1 Secret handling

Keep Gemini keys on backend; GitHub tokens in approved secret storage; signing credentials in GitHub Actions secrets/secret manager. Never put secrets in source, APK assets, logs, task messages, screenshots, or reports. Redact authorization headers, cookies, tokens, key-like strings, and private environment values. Rotate any exposed secret.

## 9.2 Authorization

Enforce ownership for projects, APKs, runs, evidence, and workspaces. Check permissions server-side for every sensitive action. Do not trust client-supplied user IDs/roles. Use short-lived scoped authorization. Require explicit approval for destructive/privileged actions.

## 9.3 Tool policy

Every tool declares ID/version, execution side, required capability, approval level, read/write/destructive classification, input/output schema, timeout/retry behavior, idempotency behavior, and evidence requirements. Reject unknown tools and invalid arguments. Never turn AI-generated text into unrestricted shell commands.

## 9.4 APK and file handling

Treat APK contents/decompiled source as untrusted. Prevent path traversal and archive extraction attacks. Apply size/decompression limits. Do not execute imported APK code on backend. Isolate parsers/external processes where practical. Validate file type by content, not filename. Clean temporary directories safely.

## 9.5 Audit trail

Record user task initiation, agent assignment, tool request/result, approval, file changes, test execution, push/release, cancellation, and rollback. Do not log secrets. Provide user-visible history for significant actions.

# 10. UI and user experience requirements

## 10.1 Global task status

Use explicit states: Queued, Planning, Running, Waiting for Android device, Waiting for permission, Waiting for approval, Reviewing, Testing, Completed, Completed with warnings, Failed, and Cancelled. Each state needs an explanation and relevant next action.

## 10.2 Agent cards

Show agent name/role, online/unavailable state, assignment, safe model label if available, last activity, state, message/evidence count, and error/quota state. Heartbeat expiry must prevent stale “thinking” status.

## 10.3 Evidence panel

Link each evidence entry to task, agent, tool, timestamp, APK/source, and test run. Mark missing evidence as missing; never use fake placeholder evidence that looks genuine.

## 10.4 Approval UX

Before approval show exact action, target project/workspace/device, affected files/operation, human-readable arguments, risk, reversibility, expiry, and approve/deny actions. Approval applies only to the displayed action and arguments.

## 10.5 Accessibility and responsive behavior

Support small Android screens, prevent horizontal overflow, keep status text readable, support keyboard navigation where applicable, label controls accessibly, respect font scaling/contrast, and design loading/empty/error/offline states.

# 11. CI, build, deployment, and release hardening

The audited repository had successful Android workflow run `52229091655` covering verification, debug APK, signed release APK, and immutable GitHub Release publication. This proves that workflow run succeeded; it does not prove physical-device acceptance.

## 11.1 Package manager consistency

The audit observed multiple lockfiles and a difference between CI's frozen Bun install and Render's `npm install --include=dev`.

Choose one authoritative package manager after inspecting scripts/hosting constraints. Keep only the intended lockfile unless justified. Pin runtime/package-manager versions. Use frozen/immutable installs in CI and deployment. Align local instructions with CI and verify a clean install from an empty cache. Do not change package manager casually.

## 11.2 CI gates

Formatting, lint, TypeScript typecheck, unit tests, integration tests, PostgreSQL migration/store tests, backend build, web build, Android debug build, signed release build, dependency vulnerability scan, secret scan, artifact verification, and release tag/version consistency. A failed gate must fail the workflow; do not weaken tests to make CI green.

## 11.3 Release rules

Preserve application ID. Keep package version/versionCode consistent with release policy. Never overwrite immutable releases or publish Debug APK as stable. Verify signed APK and certificate fingerprint. Keep signing material out of repository/logs. Publish checksums/release notes and disclose limitations/device-test status. Do not mark production-ready while mandatory physical tests remain pending.

## 11.4 Render deployment

Configure PostgreSQL/migrations, health/readiness checks, graceful shutdown, clear worker/web responsibilities, structured logs/correlation IDs, resource limits/timeouts, and documented free-tier sleep/cold-start behavior where applicable. Do not rely on in-process promises for durable work.

# 12. Testing strategy and acceptance matrix

## 12.1 Backend unit tests

Plan validation/dependency cycles; agent selection; message ordering/persistence; evidence/redaction; tool schema validation; approval binding/expiry; idempotency; retry classification; lease expiry/recovery; usage accounting; and ownership enforcement.

## 12.2 Backend integration tests

Against real PostgreSQL: create/reload agent run; task dependencies; messages/evidence; approval creation/consumption; client tool request persistence; restart/reconnect recovery; concurrent worker claims; migration from prior schema; and transaction rollback on partial failure.

## 12.3 Android tests

On supported physical devices/emulators: APK import/extraction; large APK; SAF permission loss; workspace recovery; native bridge; Shizuku absent/present/authorized/revoked; package installer success/cancel/failure; network loss/reconnect during client tool; process death; background/foreground; Android compatibility; memory/storage pressure.

## 12.4 End-to-end multi-agent tests

1. Lead creates multi-step plan.
2. Research returns source-backed information.
3. Developer creates patch in isolated workspace.
4. Testing executes real tests.
5. Reviewer inspects actual diff/results.
6. Lead resolves deliberately injected disagreement.
7. Protected action requires user approval.
8. Worker restarts mid-task and task resumes.
9. Android disconnects during local tool request and later reconnects.
10. Final report links real evidence and unresolved items.

## 12.5 Truthfulness tests

A queued tool cannot be described as executed. A generated test plan cannot be described as passed. Simulated output cannot be labelled a real device result. Build success cannot be labelled physical-device verification. Missing evidence blocks verified claims. Failed tests cannot be hidden by unrelated successful tests.

# 13. Implementation roadmap

Implement one phase at a time; do not start every phase in parallel.

## Phase 0 — Fresh baseline and architecture map

Fetch latest main; confirm branch/commit/version/workflows/package manager/deployment; map features to files/APIs/tables/UI; identify stale docs/dead code; produce verified baseline. **Exit:** every planned change maps to an existing module or justified new module.

## Phase 1 — Production persistence (P0)

PostgreSQL provisioning/configuration, migration automation, production fail-closed store selection, durable approvals/tool requests, real PostgreSQL tests. **Exit:** restart tests prove state recovery.

## Phase 2 — Durable worker and recovery (P0)

Database queue, leases/heartbeats, checkpoints, retries/backoff, idempotency, dead-letter state, graceful shutdown/cancellation. **Exit:** kill/restart tests recover without duplicate side effects.

## Phase 3 — Android client execution protocol (P0)

Durable request queue, acknowledgements/result receipts, reconnect, expiry/deduplication, device-wait UI, capability validation. **Exit:** disconnect/reconnect tests complete correctly without fabricated results.

## Phase 4 — Multi-agent quality (P1)

Dynamic decomposition, challenge/response, evidence-based disagreement resolution, independent Reviewer gate, durable task memory, provider health/usage. **Exit:** end-to-end run demonstrates collaboration and evidence-backed review.

## Phase 5 — Safe code changes (P1)

Isolated worktrees/branches, structured patch application, diff inspection, automated validation, Reviewer/human approval, rollback. **Exit:** original workspace remains unchanged until approved application.

## Phase 6 — Android reliability (P1)

Capability diagnostics, Shizuku lifecycle, import/workspace recovery, native diagnostics, performance/lifecycle tests. **Exit:** supported physical-device acceptance matrix completed.

## Phase 7 — Product features (P1/P2)

Project Intelligence Graph, APK Comparison Workspace, evidence-linked reports, AI Code Review Workspace, Automated Testing Lab, Control Room, usage dashboard, search/templates, reproducible bundles/history. **Exit:** each feature uses real data and has tests; no production demo data.

## Phase 8 — Release readiness

Dependency/security scans, reproducible install/build, full CI, physical-device acceptance, documentation, release notes/checksums, immutable signed release. **Exit:** mandatory criteria pass and limitations are disclosed.

# 14. Documentation to maintain

Create/update documentation following repository conventions:

1. Architecture overview/component map.
2. Local development setup.
3. Environment variable reference (names/purpose only, never values).
4. PostgreSQL setup/migration guide.
5. Worker deployment/recovery guide.
6. Android client tool protocol.
7. Multi-agent responsibilities/message protocol.
8. Tool policy/approval model.
9. Shizuku/Android capability matrix.
10. Testing guide/physical-device matrix.
11. Release/signing guide.
12. Troubleshooting guide.
13. Data retention/privacy behavior.
14. Known limitations/unsupported capabilities.

Update stale documents that describe implemented features as merely proposed. Do not mark proposed features implemented until code and tests exist.

# 15. Instructions to the implementation agent (Codex or other coding agent)

## Before editing

1. Fetch latest `main` and inspect exact commit.
2. Re-run repository tree/source audit.
3. Inspect scripts, lockfiles, CI, Render config, migrations, and tests.
4. Search for existing implementations of every requested feature.
5. Produce file-by-file change plan.
6. Identify migrations and compatibility risks.
7. Report discrepancies between this specification and current repository.

## While editing

1. Reuse existing modules/interfaces.
2. Do not duplicate APK parsers, analysis engines, orchestration, or native plugins.
3. Do not create a Security Agent.
4. Preserve application ID/signing configuration.
5. Keep secrets out of source/logs.
6. Add tests with meaningful changes.
7. Update types, API schemas, migrations, and docs together.
8. Keep changes small and phase-scoped.
9. Do not disable failing tests or weaken CI.
10. Do not replace real production operations with mock results.

## After each phase

Report phase/objective, exact files changed, migrations, API contracts changed, exact test commands/results, build result, remaining limitations, security/privacy implications, commit SHA, and whether changes are local/committed/pushed/released. Never claim a command ran unless it actually ran; never claim skipped/generated tests passed.

## Approval boundaries

Require explicit human approval before pushing to protected branches, publishing releases, deleting user data/artifacts, destructive workspace operations, device installation, material root/Shizuku actions, risky production schema changes, or production credential rotation.

## Completion definition

A phase is not complete merely because TypeScript compiles, a web build succeeds, an APK builds, CI is green, or an AI agent says it is done. Completion requires acceptance criteria, relevant integration tests, required device checks, and recorded evidence.

# 16. Do not create duplicate systems

Before creating anything new, verify and extend existing APK extraction/decompilation, manifest/resource inspection, static analysis/call graph, preview/reconstruction, Gemini tools, five-agent registry/orchestration, message bus, evidence store, tool broker, resumable runner, GitHub/working-copy workflow, Capacitor native bridge, Shizuku integration, and APK signing/release workflows.

If an existing subsystem is incomplete, repair it in place unless a documented technical reason requires replacement. A replacement proposal must include migration, compatibility, rollback, and why extension is insufficient.

# 17. Final definition of the target REA product

1. User imports APK into a recoverable project workspace.
2. REA records artifact hash and metadata.
3. Existing analysis engines inspect APK and create evidence-linked results.
4. User asks AI team to investigate a goal.
5. Lead creates a validated task graph.
6. Research, Developer, Testing, and Reviewer collaborate through durable messages/evidence.
7. Backend jobs continue safely across worker restarts.
8. Android-only tools wait for authorized device and resume after reconnection.
9. Developer changes code only in isolated workspace.
10. Testing executes real checks and records exact outputs.
11. Reviewer independently examines actual changes/evidence.
12. User sees complete diff and approves protected actions.
13. Approved changes can be committed/pushed with traceable SHA.
14. Reports and project history remain available after server restart.
15. Every claim is traceable to source data, tool output, or test evidence.

**Defining quality standard:** REA must be transparent about what it knows, what it inferred, what it actually executed, what is waiting, and what remains unverified. Reliability and evidence come before adding more AI features.

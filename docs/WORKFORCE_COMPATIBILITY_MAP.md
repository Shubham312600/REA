# REA Workforce V2 — Repository Compatibility Map (Batch 1)

This document maps the **Adaptive Hierarchical Multi-Agent Workforce** specification onto the verified existing REA repository at `v2.0.73` (`versionCode: 175`).

## 1. Architecture Invariant: One Workforce, Zero Parallel Systems

All Workforce V2 batches extend existing authoritative services rather than creating duplicate orchestrators, queues, approval stores, or history stores:

| Concern | Authoritative Existing File(s) | Strategy |
| --- | --- | --- |
| Core 5 Agents (`lead`, `developer`, `reviewer`, `research`, `testing`) | `src/features/ai/multiAgent/types.ts`, `agentRegistry.ts` | Keep unchanged; add 12 specialist role profiles underneath 4 departments (`security_regression_review` stays under `reviewer`). |
| Orchestrator | `server/multiAgent/orchestrator.ts` (`MultiAgentOrchestrator`) | Extend with worker pool, awareness, swarms, verification gates, and mission coordination. |
| Durable Job Queue & Worker | `server/multiAgent/durableWorker.ts` (`DurableJobWorker`) | Extend with worker capacities, preemption checkpoints, and fencing. |
| Resumable Runner | `server/multiAgent/resumableRunner.ts` (`ResumableRunner`) | Extend for Mission Mode checkpoints and safe resume. |
| Tool Broker & 40-Tool Catalog | `server/multiAgent/toolBroker.ts`, `src/features/ai/multiAgent/toolPolicy.ts`, `agentRegistry.ts` | Least-privilege specialist tool subsets strictly inherit parent core agent policy. |
| Message Bus | `server/multiAgent/messageBus.ts` (`AgentMessageBus`) | Extend for universal any-to-any messaging, outbox, delivery/ack lifecycle, and conversations. |
| Context Builder | `server/multiAgent/contextBuilder.ts` (`buildAgentTurnContext`) | Extend with repo-intelligence bounded retrieval, awareness snapshots, and zero-leak reset. |
| Provider Health & Quotas | `server/multiAgent/providerHealth.ts` (`ProviderHealthTracker`) | Reuse to dynamically throttle concurrency when rate-limited/degraded. |
| Evidence & Audit | `server/multiAgent/evidenceStore.ts`, `ai_audit_events` | Extend with exact command/env/exit-code/log provenance. |
| Safe Git Changesets | `server/gitService.ts`, `server/multiAgent/router.ts`, `ai_code_changesets` | Reuse as authoritative patch/review/approval/rollback ledger. |
| APK Intelligence Graph | `src/features/analysis/projectIntelligenceGraph.ts`, `src/engines/callGraphEngine.ts` | Fuse with new Git/code repository symbol index (Batch 4–5). |
| Control Room UI | `src/components/ai/MultiAgentControlRoom.tsx`, `AgentLiveInspectorDrawer.tsx`, `ProviderHealthPanel.tsx`, `TeamLeadReportChat.tsx` | Extend into the Unified AI War Room (Batches 16–17). |

## 2. Existing Database Tables & Migrations (`001`–`009`)

Migrations `001_multi_agent.sql` through `009_oauth_and_git_sessions.sql` remain **immutable**. Future additive migrations start at `010_*.sql` and must maintain dual-store parity across `src/db/schema.ts`, `server/multiAgent/store/postgresStore.ts`, and `server/multiAgent/store/memoryStore.ts`.

Verified existing tables (17):
- `users`
- `ai_runs`, `ai_tasks`, `ai_messages`, `ai_evidence`, `ai_approvals`
- `ai_tool_requests`, `ai_tool_receipts`
- `ai_agent_events` (contains monotonic `seq` bigserial for future cursor replay)
- `ai_checkpoints`, `ai_jobs`
- `ai_task_memory`, `ai_provider_usage`, `ai_audit_events`, `ai_code_changesets`
- `rea_oauth_sessions`, `rea_git_provider_sessions`
- `schema_migrations`

## 3. Feature Flags & Safe Rollout (`src/features/ai/multiAgent/featureFlags.ts`)

All new subsystems default to **`false`** until explicitly enabled by environment variable:

| Flag Key | Env Var | Parent Dependency |
| --- | --- | --- |
| `workforce_v2_enabled` | `REA_FF_WORKFORCE_V2` | — |
| `repo_intel_enabled` | `REA_FF_REPO_INTEL` | `workforce_v2_enabled` |
| `task_swarms_enabled` | `REA_FF_TASK_SWARMS` | `workforce_v2_enabled` |
| `isolated_workspaces_enabled` | `REA_FF_ISOLATED_WORKSPACES` | `workforce_v2_enabled` |
| `war_room_live_enabled` | `REA_FF_WAR_ROOM_LIVE` | `workforce_v2_enabled` |
| `mission_mode_enabled` | `REA_FF_MISSION_MODE` | `workforce_v2_enabled`, `task_swarms_enabled` |

## 4. Planned Additive Migrations (Batches 2–15)

- `010_workforce_roles_and_pool.sql` (Batch 2–3)
- `011_repository_intelligence.sql` (Batch 4)
- `012_task_graph_and_swarms.sql` (Batch 6)
- `013_comms_outbox_and_awareness.sql` (Batch 8)
- `014_layered_memory_and_missions.sql` (Batch 10)
- `015_workspaces_leases_and_transactions.sql` (Batch 11)
- `016_war_room_alerts_and_read_models.sql` (Batch 15)

## 5. Rollback & Truthfulness Boundaries

- Batch 1 introduces zero database schema changes and zero behavior changes to existing 5-agent TeamRuns.
- Rollback for Batch 1 is a single commit revert or keeping all `REA_FF_*` flags unset (`false`).
- Workforce implementation does **not** prove native Android Kotlin compilation, Shizuku `13.1.5` Maven resolution, or physical Android 12–16 device acceptance. Release status remains truthfully **`NO-GO`** in `RELEASE_NOTES.md` until external native/CI/device gates pass.

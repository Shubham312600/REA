# REA Complete UI/UX Transformation Plan

## Repository-specific redesign blueprint --- `Shubham312600/REA`

**Prepared:** 28 December 2026 (refreshed for v2.0.62)\
**Target branch inspected:** `main`\
**Purpose:** Plan a complete, premium redesign of REA without losing
existing data, capabilities, workflows, integrations, or Android
functionality.\
**Implementation status:** Planning only. No repository files have been
modified by this audit.

------------------------------------------------------------------------

# CURRENT REPOSITORY REFRESH — 28 DECEMBER 2026 (v2.0.62)

This is the authoritative repository snapshot for this revision. If an older section below conflicts with this refresh, the current source files and this section take precedence. Re-check `main` immediately before implementation because the repository is actively changing.

## Verified repository baseline

- Repository: `Shubham312600/REA`
- Branch: `main`
- Latest inspected commit: `60e318744489ff133e651265ed470c3def66d75f`
- Commit message: `feat: add session encryption key configuration and update release version to 2.0.62`
- Parent commit: `33073d6c659f3bc2b4d8e398fee15d07e7093bf7`
- App/package version: `2.0.62`
- Android `versionCode`: `164`
- Android application ID: `com.aistudio.apkinspector.vkmqtr`
- Package manager / authoritative lockfile: `bun.lock`; preserve it and the repository's frozen-lockfile CI policy.
- Frontend: React 19, TypeScript, Vite 6, Tailwind CSS 4, `lucide-react`.
- Android packaging: Capacitor 9.1.1 with Kotlin native plugin sources.
- Backend: Express 5 / TypeScript; durable persistence and worker/collaboration services are described in the current architecture and completion matrix.
- Current `package.json` scripts include `build`, `lint`, `typecheck`, `test`, and `check`. `test` runs `npx --yes tsx --test src/engines/*.test.ts src/features/localExecution/tests/*.test.ts`; the release checklist separately reports 561/561 tests across 125 suites. Do not equate this script's glob with exhaustive UI, Firestore-rules, native-device or browser-engine coverage.
- Latest release notes describe v2.0.62, v2.0.61, v2.0.60 and v2.0.59 changes; do not use v2.0.58 as the current baseline.

## Current shell, navigation and route contracts

`src/App.tsx` is the route dispatcher. Its five primary navigation items are Home, Projects, Workspace, History and AI; Settings is also a top-level route but is not in the five-item `NAV_ITEMS` list. The source is the authority here: some older architecture/UI documentation summarizes the primary destinations differently and must be reconciled during documentation cleanup.

`src/state/AppStateContext.tsx` owns the typed `AppRoute` union and central state. Preserve every route and typed payload, including AI chat/team mode and session/run IDs, project IDs, compare project IDs, initial document/method/artifact IDs, preview state, call-graph layer/symbol, diagnostics tab, editor mode, live-update target and advanced-tool tab. Keep desktop/mobile navigation, route-level lazy loading, OAuth handoff, snackbar, error boundary, keyboard/focus accessibility and back-stack behavior.

## Existing capabilities that remain in scope

The app remains an offline-first static APK inspection workstation. Existing areas include APK/APKS/XAPK intake and integrity validation; binary Android XML, DEX/Smali, ARSC and ELF inspection; decompiler and Code Explorer; indexed/unified search; call graph and timeline; APK comparison; manifest/security posture and SARIF; network/SQLite inspection; evidence-linked findings; Project Intelligence Graph; investigation templates and reproducible bundles; editor working copies, diffs and revision history; reconstructed preview and Preview Lab; runtime evidence and Testing Lab; AI chat and five-agent Team AI; safe Git changesets; Local Execution; diagnostics and Settings.

The original APK archive remains immutable. Editing applies only to isolated working copies. Static preview is an approximation, not execution of the imported APK. Runtime evidence must retain provenance. Never fabricate device observations, app execution, test outcomes, provider health, or successful Git receipts.

## New and changed functionality in v2.0.62

### 1. Dedicated APK extraction Web Worker

New modules:
- `src/engines/extractionWorker.ts`
- `src/engines/extractionWorkerHelpers.ts`
- `src/engines/extractionWorkerClient.ts`

`runArtifactExtractionWithWorker` is now wired into `ProjectDetailScreen` and the `reaToolExecutor`. APK/APKS/XAPK ZIP decompression and binary `AndroidManifest.xml` decoding are moved into a dedicated module Web Worker when supported. Worker messages and decoded payloads are schema-validated; abort is supported; the worker has a 45-second timeout; worker creation, runtime, message or timeout failures fall back to the synchronous main-thread implementation. Existing archive/path safety checks, SHA-256 hashing, IndexedDB persistence and extraction progress callbacks remain in the existing extraction engine.

**UI requirements:** show honest stages/progress from the extraction engine; keep the screen responsive while the worker runs; expose Cancel only where the `AbortSignal` is actually wired; distinguish cancellation from worker fallback and extraction failure; do not show a fake percentage or claim that the worker was used unless `usedWorker` confirms it. Do not create a second extraction pipeline in the UI. Large archives remain subject to in-memory browser limits.

### 2. Cloud backup for AI chat and Team Run history

v2.0.61 added Firestore cloud sync for two specific history collections:
- `/users/{userId}/chatSessions/{sessionId}`
- `/users/{userId}/teamRuns/{runId}`

`src/features/ai/historyCloudSyncHelpers.ts` sanitizes, validates, bounds and redacts data before upload/download. `src/features/ai/historyCloudSync.ts` implements the Firestore adapter and merge behavior. `localStorage` remains the offline-first history cache. Chat and Team histories remain separate; remote Team stubs must not overwrite richer full local Team reports. The History screen has a Cloud backup control bar, an explicit **Sync now** action, local-only/signed-out and email-verification states, and best-effort cloud deletion. Automatic pushes are debounced on chat save/rename and occur after terminal Team Run completion. There are no unauthenticated network calls on History mount.

Cloud sync is permitted only for a non-anonymous signed-in user with a valid UID and a verified email. The feature has bounded cloud history counts/payload sizes and secret-redacting sanitization. Local history must remain safe and usable when offline, signed out, unverified, denied by Firestore rules, or when cloud sync fails.

**Critical scope boundary:** this cloud feature syncs AI chat and Team Run history only. It does not mean APK archives, extracted source, project databases, editor working copies or all local workspace data are cloud-backed. The UI must say this clearly and must never label the entire app as cloud-synced.

**UI requirements:** show sync readiness, last successful sync time and separate chat/team counts only when backed by actual metadata; show progress/result/error states; explain verified-email requirement; offer a user-triggered sync; keep local records available; confirm deletion scope and make clear whether deletion is local, cloud, or both. Never make sign-in or cloud sync mandatory for local APK inspection.

### 3. Encrypted durable OAuth/Git provider sessions

v2.0.59 introduced AES-256-GCM encrypted PostgreSQL persistence for OAuth/Git provider sessions, with `server/sessionCrypto.ts`, `server/sessionPersistence.ts`, migration `009_oauth_and_git_sessions.sql`, and Drizzle tables `reaOauthSessions` / `reaGitProviderSessions`. The current `.env.example` documents the server-side `REA_SESSION_ENCRYPTION_KEY`; the v2.0.62 commit adds/retains this setting and updates release version parity. The key is server-side configuration, not an end-user preference.

**UI requirements:** show connected-provider/session state and safe connection errors only. Never display, echo, copy, log, or ask users to paste the encryption key or raw OAuth/Git tokens into the app. Do not add a client-side encryption-key field. Explain that session persistence depends on secure backend configuration without exposing the secret.

### 4. Provider health and Safe Git Changesets UI

v2.0.60 adds a live AI Provider Health panel in the Multi-Agent Control Room, including per-agent state, credential source category (never credential value), active/fallback model, request outcomes, retries, latency, token totals, cooldown and quota disclosure. It also adds owner-scoped Safe Git Changesets UI with diff preview, truthful workflow labels, reviewer notes, state transitions, rollback and HTTPS-only pushed commit links.

**UI requirements:** use server-returned state and receipts; never infer healthy status from configured credentials alone; redact secrets in provider and Git views; show exact changeset lifecycle state and distinguish save, approval, apply, push and rollback; only display a commit URL after a confirmed backend receipt.

## Current native Android and release status

`docs/ARCHITECTURE.md` and `docs/REA_SPEC_COMPLETION_MATRIX.md` report eight Kotlin Capacitor plugins, three native services and one package-installer receiver. Browser-side TypeScript analysis, editor, reconstructed preview, Testing Lab and Local Execution domain/UI are described as implemented/tested. Native Kotlin compilation, Shizuku `13.1.5` Maven resolution and physical Android 12–16 acceptance remain pending external CI and real-device execution. Accessibility and MediaProjection also require actual Android verification.

Legacy remote emulator hosting (Redroid/QEMU/Docker and its old UI) was retired in Batch 18. Do not reintroduce a remote emulator dashboard. Local execution on the physical phone is the intended Android execution model. Optional host rebuild service must be shown as unavailable until configured and its toolchain health is verified.

`docs/REA_SPEC_COMPLETION_MATRIX.md` and `docs/RELEASE_CHECKLIST.md` retain a **NO-GO** public release decision. Remaining gates include owner workstation Git commit/signed tag, remote GitHub Actions Kotlin compilation and Shizuku dependency resolution, full dependency audit, updated Firestore rules deployment, multi-browser verification and physical Android 12–16 device acceptance. A successful TypeScript build or headless Chromium run is not Android release acceptance.

## Current route inventory to preserve

The source `AppRoute` union includes:

- `home`, `projects`, `workspace`, `history`, `ai`, `settings`
- `diagnostics`, `import`, `project_detail`, `compare`, `installed_apps`
- `decompiler`, `explorer`, `preview_lab`, `preview`, `actual_preview`, `runtime_monitor`
- `local_execution`, `call_graph`, `editor`, `live_update`, `advanced_tools`

Keep every route, typed parameter, navigation entry point and return/back behavior. A new visual information architecture may use nested tabs, panels or labels, but must not silently rename or remove the route contract.

## New acceptance items for the redesign

- History Cloud backup states must be correct for signed out, anonymous, unverified, verified, offline, permission-denied, quota-limited, syncing and synced conditions.
- Chat and Team Run history must remain distinct in local storage, cloud collections, filters, search, deletion and deep links.
- A cloud sync merge must preserve the richer local Team report when a remote record is only a stub.
- APK extraction must behave correctly with Worker supported/unsupported, worker creation failure, invalid message, malformed payload, timeout, abort, worker runtime error and main-thread fallback.
- Settings/account UI must never reveal `REA_SESSION_ENCRYPTION_KEY`, OAuth tokens or Git credentials.
- Release UI and documentation must show v2.0.62 / versionCode 164 and retain the NO-GO status until every external gate is evidenced.

# 1. Executive direction

REA should become a premium reverse-engineering workstation: visually
polished, fast, information-dense where necessary, approachable for new
users, and powerful for advanced users.

This is not a request to replace the application with a static HTML
mockup. It is a request to redesign the actual application interface
and, where justified, reorganize navigation and component boundaries
while retaining the existing domain engines and their contracts.

The redesign should deliver:

-   A coherent visual identity across every screen.
-   A mobile-first experience that feels native on Android.
-   A professional desktop/tablet workstation layout.
-   Clear navigation between projects, analysis, AI, preview, editing,
    runtime and advanced inspection.
-   Better information hierarchy and less visual clutter.
-   Consistent, meaningful loading, empty, error, warning, permission
    and capability states.
-   Persistent user preferences and workspace continuity.
-   No loss of project files, analysis results, AI sessions, editor
    revisions, logs, settings, or existing workflows.
-   No fake data or misleading presentation of planned, unsupported,
    simulated, or unavailable capabilities.

**Core rule:** redesign the presentation and interaction architecture
around the existing engines. Do not casually rewrite the engines to make
the UI easier to build.

# 2. Repository audit snapshot

The repository is `Shubham312600/REA`, branch `main`. This refreshed snapshot is commit `60e318744489ff133e651265ed470c3def66d75f` (`feat: add session encryption key configuration and update release version to 2.0.62`), with package version `2.0.62`, Android `versionCode: 164` and application ID `com.aistudio.apkinspector.vkmqtr`. The preceding inspected baseline was `33073d6c659f3bc2b4d8e398fee15d07e7093bf7` / v2.0.58; it is historical, not current.

## 2.1 Current technology

  -----------------------------------------------------------------------------
  Layer                   Current implementation        Redesign decision
  ----------------------- ----------------------------- -----------------------
  UI                      React 19, TypeScript          Keep

  Build                   Vite 6                        Keep

  Styling                 Tailwind CSS 4,               Keep; establish tokens
                          `src/index.css`               and component rules

  Icons                   `lucide-react`                Keep one consistent
                                                        icon system

  Android container       Capacitor 9                   Keep

  Native Android          Kotlin Capacitor              Keep; modify only for
                          plugins/services              genuine native UI or
                                                        bridge requirements

  Backend                 Node.js / Express in          Preserve API contracts
                          `server.ts`                   

  AI                      Gemini client, AI             Preserve all existing
                          orchestration, tool broker,   behavior
                          multi-agent control room      

  Local data              `src/core/storage.ts`,        Preserve schemas and
                          IndexedDB/local settings      storage keys

  Domain models           `src/core/models.ts`          Treat as contracts;
                                                        migrate deliberately if
                                                        needed

  Native bridge           `src/core/nativeBridge.ts`,   Preserve capability
                          provider abstractions         boundaries

  Tests                   Node/TS test suites and CI    Expand with UI and
                                                        regression coverage
  -----------------------------------------------------------------------------

Do not migrate the application to Flutter, React Native, a second web
framework, or a separate native rewrite merely for visual reasons.
Multiple languages are already appropriate where they have clear
responsibilities: TypeScript/React for the interface and application
orchestration, CSS for visual presentation, Kotlin for Android-native
capabilities, and server-side TypeScript for backend work.

## 2.2 Existing application shell

`src/App.tsx` currently provides:

-   Five primary destinations: Home, Projects, Workspace, History and
    AI.
-   Settings as a separate top-level destination.
-   A desktop/tablet side navigation rail.
-   A mobile bottom navigation bar.
-   Route-based rendering, with lazy loading for many secondary screens.
-   A shared main content area and loading fallback.
-   GitHub native OAuth handoff handling and snackbar feedback.

The redesign may reorganize the shell and route presentation, but every
existing route and deep-link/navigation entry point must remain
reachable.

## 2.3 Existing state and persistence

`src/state/AppStateContext.tsx` owns or coordinates:

-   Navigation stack and current route.
-   Settings and theme mode.
-   Projects and selected project.
-   Analysis jobs and activity events.
-   Logs and crash reports.
-   Storage summaries and detailed storage statistics.
-   Native capability handshake and plugin health.
-   Snackbar messages and global error reporting.
-   Workspace layout and AI auto-continue settings.

`src/core/storage.ts` is a critical local persistence boundary. Other
important persistence modules include:

-   `src/core/editorStorage.ts`
-   `src/core/liveUpdateStorage.ts`
-   `src/core/installSessionStore.ts`
-   `src/core/nativeStagingStore.ts`
-   `src/features/ai/aiChatHistoryStore.ts`
-   `src/core/advancedStorage.ts`

These are not disposable UI implementation details. Their data must
survive the redesign.

## 2.4 Existing visual system

`src/index.css` already defines light and dark CSS variables, font faces
and Tailwind theme mappings.

Existing typefaces include:

-   Space Grotesk for display headings.
-   Inter for interface text.
-   JetBrains Mono for code, identifiers and technical values.

The current light theme uses a pale surface with purple primary accents.
The dark theme uses navy/charcoal surfaces with violet and cyan accents.

The new design should evolve this foundation into a more deliberate,
premium system rather than adding arbitrary colours and one-off CSS to
individual screens.

# 3. Product design concept

## 3.1 Product identity

**Design concept:** REA --- Reverse Engineering Workstation.

The interface should communicate:

-   Precision.
-   Technical depth.
-   Trustworthiness.
-   Control.
-   Clarity.
-   Professional engineering quality.

Avoid making the product look like a generic admin dashboard, a gaming
launcher, or a collection of unrelated cards.

## 3.2 Visual direction

Use a refined technical aesthetic:

-   Deep graphite/near-black surfaces in dark mode.
-   Clean pearl/off-white surfaces in light mode.
-   Restrained electric-blue/violet primary accent.
-   Cyan reserved for selected technical highlights.
-   Green for verified success, amber for caution, red for errors.
-   Fine separators and subtle surface elevation.
-   Strong typography hierarchy.
-   Carefully designed technical data tables and code panels.
-   Consistent icon sizes and stroke weights.
-   Motion used to explain state transitions, not as decoration.

Do not use excessive gradients, glowing borders, giant rounded cards,
emoji icons, or bright colours on every element.

## 3.3 Responsive design

Design three layout classes:

1.  **Compact Android phone:** one primary content column, bottom
    navigation, compact toolbars, bottom sheets and full-screen focused
    tools.
2.  **Large phone/tablet:** navigation rail or collapsible sidebar, more
    visible context, optional two-pane layouts.
3.  **Desktop/wide tablet:** persistent navigation sidebar, project
    context rail, multi-pane workspace, resizable inspectors and
    dockable utility panels where useful.

Respect Android system bars, keyboard insets, touch target sizes,
edge-to-edge behavior, orientation and safe areas.

# 4. New information architecture

Keep all existing destinations, but reorganize how users understand and
reach them.

## 4.1 Proposed primary navigation

1.  **Overview** --- dashboard and recent work.
2.  **Projects** --- imported APKs, project library and comparisons.
3.  **Workbench** --- active project's analysis and tools.
4.  **AI Lab** --- AI chat, tool activity and multi-agent collaboration.
5.  **Activity** --- analysis history, AI sessions and runtime sessions.

Settings remains accessible from the global profile/settings entry.
Diagnostics remains reachable from Settings and contextual error states.

On phones, use a compact bottom navigation for the five primary
destinations. Secondary routes open as focused screens with a consistent
back/context toolbar. On wide layouts, use a persistent sidebar with
clear active state.

## 4.2 Project-centred navigation

When a project is selected, show a consistent project context header:

-   Application icon, package name and project display name.
-   Version and file identity where available.
-   Validation and analysis state.
-   Current project actions.
-   A project-specific navigation structure.

The project workspace should group tools by the user's task rather than
expose every engine as a flat list.

Suggested groups:

**Understand** - Overview / project summary. - Manifest and resources. -
Decompiler. - Code Explorer and Search. - Call Graph. - APK comparison.

**Observe** - Actual Application Preview. - Reconstructed Preview. -
Preview Lab. - Runtime Monitor. - Diagnostics/evidence.

**Modify** - Code Editor. - Diff and impact analysis. - Live Update. -
Rebuild/signing workflow where actually supported.

**Advanced** - Native ELF. - Network inspection. - Database
inspection. - Security analysis. - Root adapter. - Installed Apps and
device integrations.

Do not hide a feature simply because it is advanced. Make it
discoverable with sensible grouping and progressive disclosure.

# 5. Screen-by-screen redesign specification

Every screen below is present in the current route/screen structure or
shared component inventory. Exact subfeatures must be verified against
the complete current implementation before changing each screen.

## 5.1 Overview / Home --- `src/screens/HomeScreen.tsx`

Current behavior includes:

-   Import APK entry point.
-   Project count and recent projects.
-   Recorded session count.
-   Storage summary.
-   Diagnostic log count.
-   Installed Apps shortcut.
-   Recent activity.
-   Capability and safety posture.

New design:

-   A concise welcome/header area with selected project context.
-   A primary Import APK action.
-   A recent project strip/list with real project identity and status.
-   A compact workstation status summary.
-   A "Continue where you left off" section based on actual persisted
    state.
-   Recent activity with meaningful event icons and timestamps.
-   A capability health section that links to the relevant diagnostic
    details.
-   Empty-state guidance that helps the first-time user import an APK.

Do not invent project metrics or pretend a capability is ready when its
provider is unavailable.

## 5.2 Projects --- `src/screens/ProjectsScreen.tsx`

Current behavior includes:

-   Search by project name, package hint and file name.
-   Sort by recent, name and size.
-   List/grid toggle.
-   Compare APKs.
-   Import APK.
-   Duplicate/same-package group detection.
-   Rename.
-   Remove from project list.
-   Delete working data.
-   Storage and indexed-project summary.

New design:

-   Search-first project library.
-   Refined list and grid cards with application icon, package, version,
    size, date and validation state.
-   Multi-select only if safely supported by the action model.
-   Clear separation between "remove from list" and "delete working
    data".
-   Context menu with explicit destructive-action wording.
-   Duplicate group indicator with direct compare action.
-   Sort/filter controls in a compact toolbar.
-   Persistent search/sort/layout preferences if consistent with
    existing state patterns.

Preserve the distinction between original user files and app-private
working copies.

## 5.3 Import APK --- `src/screens/ImportScreen.tsx`

Current behavior includes:

-   APK/APKS/XAPK format classification.
-   File picker.
-   Validation and staged import.
-   Progress stages and cancellation.
-   Native document picker/workspace readiness checks.
-   Duplicate matching.
-   Import result and error states.
-   Project creation and activity/job recording.

New design:

-   Large, accessible file drop/pick surface.
-   Supported format and size guidance.
-   Clear preflight validation summary.
-   A step-based progress display with real engine stage names.
-   Cancel action while cancellation is safe.
-   Duplicate resolution panel with compare/open-existing choices.
-   Final import receipt with package metadata and next actions.
-   Recovery guidance for permission, storage and validation failures.

Never bypass validation or change import safety rules for visual
convenience.

## 5.4 Workspace --- `src/screens/WorkspaceScreen.tsx`

Current behavior includes:

-   Selected-project workspace.
-   Actual Preview, Reconstructed Preview, Code and Execution tabs.
-   Preview mode selection.
-   Compact tabs/split panels and workspace layout settings.
-   Project metadata and capability checks.
-   Some deferred capabilities are explicitly marked unavailable.

New design:

-   Make this the central project workbench.
-   Use a stable project header and task-oriented navigation.
-   Phone: focused tabs and full-screen tool routes.
-   Tablet/desktop: resizable preview/code/inspector panes.
-   Preserve selected tab, preview mode, split ratio and dock state.
-   Keep unavailable features visible but honestly marked with reason
    and prerequisites.
-   Avoid a blank or misleading panel when a capability is not
    implemented.

## 5.5 AI Lab --- `src/screens/AiScreen.tsx`

Current behavior includes:

-   AI chat sessions and chat history.
-   Gemini backend health and configuration.
-   Message composer and attachments.
-   Tool-call traces, arguments, results and execution status.
-   Approval/denial for sensitive edits/actions.
-   AI memory and continuation behavior.
-   Multi-agent control room integration.
-   Navigation suggestions and editor handoff.
-   Tool activity and error states.

New design:

-   A professional AI workspace with a clear conversation area.
-   A compact conversation/session drawer.
-   A rich but restrained composer with attachment and send controls.
-   Tool execution rendered as expandable timeline events.
-   Clear pending-approval cards with exact action and impact.
-   AI backend status shown without exposing secrets.
-   A dedicated multi-agent view with agents, tasks, messages, evidence
    and summary.
-   Preserve chat IDs, messages, tool traces, approvals, memory and
    session metadata.
-   Keep AI responses readable with safe Markdown rendering and code
    blocks.

Do not make tool calls, approval states or AI outputs appear successful
before the actual operation reports success.

## 5.6 History / Activity --- `src/screens/HistoryScreen.tsx`

Current behavior includes:

-   Separate AI Chat and Team Run histories, plus recorded analysis/import/extraction/decompilation/self-test sessions where present.
-   Dedicated AI Chats and Team Runs filters, search and deep-opening into the correct AI mode.
-   Independent chat/team deletion and clear controls; deleting one history type must not clear the other.
-   A History Cloud backup bar backed by `historyCloudSync.ts`: signed-out/local-only state, verified-email requirement, explicit Sync now action, last-sync metadata, safe error messaging and best-effort cloud deletion.
-   Cloud sync only for chat sessions and Team Run history; project APKs and general workspace data remain local.

New design:

-   Unified chronological activity feed without collapsing the separate Chat and Team data domains.
-   Dedicated, persistent filter chips for AI Chats, Team Runs, analysis, import, extraction and other real session types.
-   Project selector/filter and source-aware detail drawer.
-   Resume/open action only where a real session can be resumed; deep links must preserve chat/team mode and session/run ID.
-   Cloud backup panel with truthful signed-out, anonymous, unverified, ready, syncing, synced, offline, permission-denied and quota/error states. Sync now must be user-triggered; no unauthenticated mount-time network calls.
-   Last successful sync time and separate chat/team counts only when supplied by actual sync metadata.
-   Deletion confirmation must state whether it removes a local item, cloud copy or both. Preserve local data on cloud failure.
-   Merge logic must never replace a complete local Team report with a remote summary/stub.
-   Preserve all underlying job, chat and Team Run records.

## 5.7 Settings --- `src/screens/SettingsScreen.tsx`

Current behavior includes:

-   Light/dark/system theme.
-   Workspace layout mode.
-   Security-limit presets.
-   Logging enablement and minimum log level.
-   AI auto-continue enablement, batch count, time limit and interval.
-   Storage information.
-   Clear local data.
-   Privacy/permission audit.
-   Advanced Android access section.
-   GitHub account and Git repository manager cards.
-   About/version information.
-   Server-side encrypted OAuth/Git session persistence (`REA_SESSION_ENCRYPTION_KEY`) is backend configuration, not a client preference; the key must never appear in Settings.
-   AI Chat/Team Run cloud backup controls live primarily in History; Settings may link to account/connection status but must not imply full project/workspace cloud backup.

New design:

-   Group settings into Appearance, Workspace, AI, Security, Storage,
    Android Access, Accounts/Integrations and About.
-   Use clear descriptions and current-value summaries.
-   Use previewable theme selection.
-   Explain destructive local-data clearing and its scope.
-   Keep all current settings values and persistence keys intact.
-   Keep GitHub and Android access controls functional.

## 5.8 Diagnostics --- `src/screens/DiagnosticsScreen.tsx`

Current behavior includes:

-   Logs and crash reports.
-   Log-level filters.
-   Redaction self-check.
-   Log export.
-   Diagnostic bundle export.
-   Native plugin health and retry.
-   Testing Lab.
-   Storage/cache inspection and cleanup.

New design:

-   A diagnostics overview with real health state.
-   Separate Logs, Native Plugins, Testing Lab and Storage sections.
-   Expandable log rows with readable timestamps and severity.
-   Plugin cards with state, safe message and retry.
-   Testing Lab results with clear pass/fail and disclaimer.
-   Storage usage visualization based only on measured values.
-   Export and cleanup actions with explicit confirmation.

## 5.9 Decompiler --- `src/screens/DecompilerScreen.tsx`

Current behavior includes:

-   Extraction/decompilation status.
-   Decompiled classes.
-   Java/Smali format selection.
-   Class search and in-class search.
-   Resources.
-   ProGuard mapping import/handling.
-   Progress and extraction state.

New design:

-   Three-pane wide layout: package/class tree, code viewer, contextual
    inspector.
-   On phones, use class list → code detail navigation.
-   Java/Smali switcher in the editor toolbar.
-   Search results with match counts and navigation.
-   Resource and mapping views with consistent tabs.
-   Preserve selected class, filters and loaded extraction state.

## 5.10 Code Explorer and Search --- `src/screens/CodeExplorerScreen.tsx`

Current behavior includes:

-   Package tree.
-   File browsing.
-   Bookmarks.
-   Recents.
-   Search.
-   Search scopes for classes/packages, methods, fields, strings,
    resources, manifest components, decompiled text and Smali.
-   Search-index build/consistency operations.
-   Initial document/method navigation.

New design:

-   Explorer sidebar with Tree, Files, Bookmarks and Recents.
-   Global project search with scope filters.
-   Results grouped by artifact type.
-   Code/document viewer with syntax-aware presentation.
-   Contextual actions to open in editor, decompiler or call graph.
-   Preserve bookmarks, recents, search preferences and index integrity.

## 5.11 Code Editor --- `src/screens/CodeEditorScreen.tsx`

Current behavior includes:

-   Editable artifact formats and read-only artifacts.
-   Working-copy drafts and revisions.
-   Undo/redo.
-   Find/replace.
-   Validation.
-   Diff.
-   Change-impact analysis.
-   History and events.
-   Explicit XML preview.
-   Reconstructed preview integration.

New design:

-   Real editor-first layout, not a generic form.
-   File/artifact navigator.
-   Code editor with line numbers, syntax highlighting and readable
    selection.
-   Sticky Save/Validate controls.
-   Clear Original vs Working Copy identity.
-   Diff, Impact, History and Events as inspector tabs.
-   Unsaved-change indicator and safe navigation guard.
-   Undo/redo and revert controls.
-   Validation errors linked to exact lines where possible.
-   Preserve editor drafts, revisions, undo/redo state and working-copy
    data.

A suitable editor library may be evaluated, but only after bundle-size,
Android WebView performance, accessibility, offline behavior and
licensing are checked. Do not add a heavyweight editor dependency
without a measured benefit.

## 5.12 Actual Application Preview --- `src/screens/ActualPreviewScreen.tsx`

Current behavior includes:

-   Execution strategy readiness.
-   Compatibility checks.
-   Native install/launch capability checks.
-   Install preflight and confirmation.
-   Installer lifecycle and verification.
-   Diagnostics and safety guardrails.
-   Runtime screenshot records where available.
-   Explicit capability restrictions.

New design:

-   Device-frame preview area where actual captured content exists.
-   Separate install/launch action panel.
-   Compatibility checklist with blocking/warning/info semantics.
-   Explicit permission and capability prerequisites.
-   Install confirmation with package identity and consequences.
-   Installer progress and verified final receipt.
-   Clear distinction between actual device execution and
    reconstructed/static preview.

Never label a reconstructed image or self-test as an actual target-app
runtime observation.

## 5.13 Reconstructed Preview --- `src/screens/ReconstructedPreviewScreen.tsx`

Current behavior includes:

-   Preview rendering from extracted APK resources/layout data.
-   Device/form-factor profiles.
-   Density and API-level controls.
-   Preview, raw XML, resources and unsupported-widget views.
-   Node inspector, events and diagnostics.
-   Layout diagnostics and recovery suggestions.
-   Working-copy XML edits.
-   Undo/redo and incremental recompilation.
-   Renderer capability registry.
-   Exported preview images.

New design:

-   Large central device canvas.
-   Device toolbar for form factor, density, API level, zoom and
    orientation.
-   Left screen/resource navigator on wide screens.
-   Right inspector for Node, Events and Diagnostics.
-   Bottom or secondary panel for Raw XML, Resources and Unsupported
    widgets.
-   Clear reconstructed/static labeling.
-   Highlight unsupported components and explain why they cannot render.
-   Preserve device profiles, selected screen, zoom, edits and
    working-copy state.

## 5.14 Preview Lab --- `src/screens/PreviewLabScreen.tsx`

Current behavior includes:

-   Preview readiness.
-   Manifest/layout/resource/class counts.
-   Discovered screens.
-   Packer/stub indicators.
-   Native preview capability assessment.
-   Navigation to preview and execution routes.

New design:

-   Readiness dashboard with evidence-backed counts.
-   Screen discovery list.
-   Renderer compatibility breakdown.
-   Explicit blockers and next actions.
-   Links to Reconstructed Preview or Actual Preview based on real
    capability.

## 5.15 Runtime Monitor --- `src/screens/RuntimeMonitorScreen.tsx`

Current behavior includes:

-   Runtime sessions and events.
-   Imported runtime logs.
-   Event categories and origin filters.
-   Evidence provenance.
-   Session controls and event queue.
-   Export.
-   A self-test/demo provider that is explicitly not the target APK.

New design:

-   Timeline-first runtime interface.
-   Session status and data-origin banner.
-   Filters for event category, evidence origin and time.
-   Expandable event details.
-   Clear observed/imported/static/self-test distinctions.
-   Import and export controls.
-   Empty state that explains the missing live provider honestly.

Never present `sandbox-self-test-demo` output as evidence from the
user's imported APK.

## 5.16 Call Graph --- `src/screens/CallGraphScreen.tsx`

Current behavior includes:

-   Static, runtime, timeline and comparison layers.
-   Search and filters.
-   Package/DEX/evidence/category/thread/session/time filters.
-   Graph canvas.
-   Node neighborhood exploration.
-   Timeline integration.
-   Graph and timeline exports.
-   Evidence styles for inferred, observed, external, unresolved,
    sampled and aggregated edges.

New design:

-   Interactive graph as the central canvas.
-   Search/filter command bar.
-   Evidence legend that remains visible.
-   Node inspector panel.
-   Timeline and comparison as dedicated modes.
-   Clear edge styles and provenance.
-   Zoom, fit, focus and export controls.
-   Phone layout should use graph-first full screen with a collapsible
    inspector.

## 5.17 APK Compare --- `src/screens/ApkCompareScreen.tsx`

Current behavior includes:

-   Select left/right projects.
-   Compare overview.
-   Permissions.
-   Components.
-   DEX/native.
-   Resources.
-   Files.
-   Duplicate and package identity classification.
-   JSON/Markdown report exports.

New design:

-   Two-project comparison header.
-   Side-by-side metadata and identity status.
-   Category tabs with added/removed/changed counts.
-   Search and filters within large differences.
-   Clear exact duplicate vs same package/version vs modified package
    distinctions.
-   Export controls and navigation back to either project.

## 5.18 Advanced Tools --- `src/screens/AdvancedToolsScreen.tsx`

Current behavior includes:

-   Capability registry.
-   Native ELF.
-   Network.
-   Database.
-   Manifest.
-   Security and SARIF.
-   Diagnostics.
-   Root adapter.
-   Privacy settings and tool-state reporting.

New design:

-   Advanced-tool landing page with categories and honest availability.
-   Each tool opens a focused workspace.
-   Show required inputs, permissions, provider and limitations before
    execution.
-   Distinguish available, gated, unsupported, planned and failed.
-   Read-only inspection should be visually distinct from actions that
    modify data.
-   Security findings should show severity, evidence, confidence and
    remediation context.

## 5.19 Installed Apps --- `src/screens/InstalledAppsScreen.tsx`

Current behavior includes:

-   Native installed-app inventory.
-   Search and app-kind filters.
-   Launch action.
-   Link installed app to imported projects.
-   Export inventory.
-   Unavailable-reason and visibility notes.
-   Uninstall confirmation/action where supported by provider.

New design:

-   App inventory with icon, label, package and app kind.
-   Search and type filters.
-   Explicit system/app distinction.
-   Launch, link and supported management actions.
-   Clear explanation of Android package visibility limits.
-   No fabricated inventory when native provider is unavailable.

## 5.20 Live Update --- `src/screens/LiveUpdateScreen.tsx`

Current behavior includes:

-   Working-copy revision selection.
-   Update target and compatibility planning.
-   Transaction states.
-   Host rebuild service health.
-   Interrupted transaction recovery.
-   Rollback and outcome reporting.

New design:

-   Change-set summary.
-   Target and compatibility panel.
-   Explicit plan before execution.
-   Transaction timeline.
-   Rollback/recovery status.
-   Clear distinction between live update, reload, rebuild, reinstall,
    unsupported and failed outcomes.

## 5.21 Shared components

`src/components/WorkstationUI.tsx` currently provides shared status
chips, section headers, empty states, loading indicators, error banners,
unavailable notices, workspace panels, search bars, top bars,
confirmation dialogs, filter chips and project cards.

These should become the foundation of a coherent component library, not
be replaced by unrelated per-screen implementations.

Other important shared UI components include:

-   `CallGraphCanvas`
-   `DiffViewer`
-   `RuntimeTimelineView`
-   `SafeMarkdownView`
-   `WorkstationUI`
-   `MultiAgentControlRoom`
-   `AgentLiveInspectorDrawer`
-   GitHub and Git repository cards
-   Local-execution capability, consent, preflight, logs and Shizuku
    panels

# 6. New design system and component architecture

Create a deliberate design system under `src/ui/` or an equivalent
existing structure. Do not move every file at once; migrate
incrementally.

Suggested structure:

``` text
src/
  ui/
    tokens/
      colors.css
      typography.css
      spacing.css
      motion.css
    components/
      Button.tsx
      IconButton.tsx
      Surface.tsx
      Card.tsx
      Badge.tsx
      StatusIndicator.tsx
      SearchField.tsx
      SegmentedControl.tsx
      Tabs.tsx
      Dialog.tsx
      BottomSheet.tsx
      Tooltip.tsx
      EmptyState.tsx
      LoadingState.tsx
      ErrorState.tsx
      ProgressStepper.tsx
      DataTable.tsx
      CodePanel.tsx
      DeviceFrame.tsx
    layout/
      AppShell.tsx
      DesktopSidebar.tsx
      MobileNavigation.tsx
      ProjectHeader.tsx
      PageHeader.tsx
      WorkbenchLayout.tsx
      SplitPane.tsx
```

The names are proposals, not a mandate to create duplicate components
where an existing component already serves the purpose.

## 6.1 Design tokens

Define tokens for:

-   Canvas, surface, raised surface, overlay and inverse surface.
-   Primary, secondary and tertiary accents.
-   Text primary, secondary, muted and inverse.
-   Borders and focus rings.
-   Success, warning, error and informational states.
-   Typography scale and code typography.
-   Spacing scale.
-   Radius scale.
-   Elevation/shadow scale.
-   Motion durations and easing.
-   Z-index/layer rules.
-   Responsive breakpoints.

Every component must use tokens. Avoid one-off hex colours and arbitrary
spacing in screen files.

## 6.2 Component behavior

Each shared component must support:

-   Light and dark themes.
-   Keyboard and screen-reader semantics.
-   Touch-friendly Android targets.
-   Disabled, loading, focus, pressed and error states.
-   Reduced-motion preference.
-   Long labels and narrow screens.
-   Consistent status semantics.

## 6.3 Technical visualizations

Use the right implementation for each task:

-   CSS/HTML for standard application layout and transitions.
-   SVG/Canvas for graphs, diagrams and interactive technical
    visualizations.
-   Existing React components for stateful interfaces.
-   Kotlin native views/services only when Android OS behavior or native
    APIs require them.

Do not use generated images as substitutes for interactive application
controls, real code editors, graphs, charts, or device previews.

# 7. Safe rewiring strategy

The user permits complete UI rewiring, but not data or feature loss. The
following separation is mandatory.

## 7.1 Keep domain logic separate from presentation

Treat these as protected integration boundaries unless a separately
reviewed defect requires changes:

-   `src/engines/`
-   `src/core/models.ts`
-   `src/core/storage.ts`
-   `src/features/`
-   `src/core/providers/`
-   `src/state/AppStateContext.tsx`
-   `server.ts` and server services
-   `native/android/`

The UI may receive cleaner adapters or view models, but must preserve
the semantics and error handling of the existing APIs.

## 7.2 Build a feature-to-action registry

Before removing or moving any control, record:

-   Screen and route.
-   Visible control label.
-   Callback/handler.
-   Engine/provider/API called.
-   Data read.
-   Data written.
-   Permissions required.
-   Confirmation requirement.
-   Success/failure states.
-   Tests covering it.

Every existing user-visible action must map to an equivalent action
after redesign.

## 7.3 Route compatibility

Preserve every route in `AppRoute`, route parameters, initial
tab/document/method identifiers and navigation handoffs.

If route names or structure change, add explicit compatibility mapping
and tests. Do not strand deep links, AI navigation suggestions, project
handoffs or editor-to-preview links.

## 7.4 State and data compatibility

Do not rename, delete or repurpose storage keys casually.

Before any data-model change:

1.  Inventory all keys, stores, object shapes and consumers.
2.  Record a versioned backup/export strategy.
3.  Add a migration that reads old data.
4.  Validate migrated records.
5.  Keep rollback compatibility where possible.
6.  Test with populated real-format fixtures.
7.  Verify data survives app restart and Android app update.

Preserve at minimum:

-   Imported APK project records.
-   Original APK blobs and metadata.
-   Extracted/decompiled artifacts.
-   Analysis reports and jobs.
-   AI chat sessions, messages and memory context.
-   Tool-call traces and approval state.
-   Editor working copies and revisions.
-   Undo/redo and change history where persisted.
-   Preview profiles and working-copy overlays.
-   Runtime sessions and imported logs.
-   Diagnostic logs and crash reports.
-   App settings and theme.
-   GitHub account/integration state where persisted.
-   Native workspace files and install-session records.

Do not use `clearAllLocalData`, reset IndexedDB, or change database
names during visual refactoring.

# 8. Implementation phases

## Phase 0 --- Baseline freeze and inventory

-   Record current `main` commit SHA and package/app version.
-   Capture screenshots of every screen and major dialog.
-   Export or create test fixtures from representative local data.
-   Inventory routes, buttons, handlers and navigation.
-   Record storage schemas and all persistent keys.
-   Run existing typecheck, tests and build.
-   Record known failures before changes.
-   Identify native-only and provider-dependent actions.

**Exit gate:** baseline is reproducible; no feature is unaccounted for.

## Phase 1 --- Design system foundation

-   Establish tokens for both themes.
-   Build typography, spacing, surfaces and elevation rules.
-   Standardize buttons, fields, chips, tabs, dialogs and bottom sheets.
-   Standardize loading, error, empty and unavailable states.
-   Add responsive breakpoints and safe-area handling.
-   Verify accessibility and touch targets.

**Exit gate:** a small design-system showcase works on phone, tablet and
desktop.

## Phase 2 --- App shell and navigation

-   Implement the new responsive AppShell.
-   Add sidebar and mobile bottom navigation.
-   Add consistent page headers and project context.
-   Add contextual navigation and breadcrumbs.
-   Preserve route compatibility and all existing destinations.
-   Add navigation restoration and back behavior tests.

**Exit gate:** every old route remains reachable and navigation state
remains correct.

## Phase 3 --- Core product surfaces

Redesign in this order:

1.  Home/Overview.
2.  Projects.
3.  Import APK.
4.  Workspace.
5.  History/Activity.
6.  Settings.
7.  Diagnostics.

**Exit gate:** core daily workflows work with real persisted projects
and settings.

## Phase 4 --- Analysis workbench

Redesign:

1.  Decompiler.
2.  Code Explorer and Search.
3.  Call Graph.
4.  APK Compare.
5.  Advanced Tools.
6.  Installed Apps.

**Exit gate:** existing search, filtering, graph, compare, export and
provider behavior is unchanged.

## Phase 5 --- Preview and runtime workbench

Redesign:

1.  Actual Preview.
2.  Reconstructed Preview.
3.  Preview Lab.
4.  Runtime Monitor.
5.  Live Update.

**Exit gate:** preview evidence and runtime provenance remain truthful;
editing and execution handoffs continue to work.

## Phase 6 --- AI and editor experience

Redesign:

1.  AI Lab.
2.  Multi-Agent Control Room.
3.  Agent activity inspector.
4.  Code Editor.
5.  Diff, impact, revision and event panels.

**Exit gate:** AI chat history, tool calls, approval policies, editor
changes and undo/redo are preserved.

## Phase 7 --- Android polish and native integration

-   Verify Capacitor status-bar and navigation-bar integration.
-   Verify keyboard resize and safe-area behavior.
-   Verify file picker and content URI flows.
-   Verify Shizuku and native plugin status surfaces.
-   Verify install/launch confirmations and lifecycle events.
-   Verify Android back gesture and orientation behavior.
-   Verify no UI claims a native capability without a successful
    handshake/health result.

**Exit gate:** tested on real Android devices and supported OS versions;
native features retain their actual permissions and behavior.

## Phase 8 --- Regression, performance and release

-   Run all existing tests.
-   Add UI tests for every route and critical action.
-   Run migration tests against populated fixtures.
-   Run accessibility checks.
-   Test small and large Android screens.
-   Test low-memory and interrupted-operation scenarios.
-   Measure bundle size, screen load time and large-list performance.
-   Verify CI and Android release workflows.
-   Generate screenshots and a final feature parity report.

**Exit gate:** no known data loss, no feature regression, no misleading
capability states, and a successful release build.

# 9. Feature-preservation test matrix

The following must be tested before declaring the redesign complete.

  -----------------------------------------------------------------------
  Area                                Required regression checks
  ----------------------------------- -----------------------------------
  Navigation                          Every route, back behavior, deep
                                      links and contextual handoffs

  Import                              APK/APKS/XAPK, cancellation,
                                      validation, duplicates and storage
                                      failures

  Projects                            Search, sort, list/grid, rename,
                                      remove and delete-working-data
                                      distinction

  Persistence                         Restart, app update, settings,
                                      project data and AI sessions

  AI                                  Chat, session switching, tool
                                      calls, approval/denial, errors and
                                      multi-agent activity

  Decompiler                          Extraction, Java/Smali, class
                                      search, resources and mappings

  Explorer                            Tree, search scopes, bookmarks,
                                      recents and index consistency

  Editor                              Save, validation, undo/redo, diff,
                                      impact, history, revert and preview
                                      handoff

  Preview                             Actual vs reconstructed
                                      distinction, device profile, XML,
                                      resources and diagnostics

  Runtime                             Imported logs, origin/provenance
                                      filters, self-test labeling and
                                      export

  Call Graph                          Static/runtime/timeline/compare
                                      layers, filters, evidence and
                                      export

  Compare                             Identity classification,
                                      permissions, components,
                                      DEX/native, resources and files

  Advanced                            Capability gates, read-only tools,
                                      security report and provider errors

  Installed Apps                      Native visibility, launch, linking,
                                      export and supported management
                                      actions

  Live Update                         Compatibility planning,
                                      transactions, recovery and rollback

  Diagnostics                         Logs, redaction, crash report,
                                      plugin retry, Testing Lab and
                                      storage

  Settings                            Theme, workspace mode, limits,
                                      logging, AI controls and clear-data
                                      confirmation

  Android                             Picker, permissions, Shizuku,
                                      install lifecycle, back gesture and
                                      safe areas
  -----------------------------------------------------------------------

# 10. UI quality requirements

The final application should meet these standards:

-   No screen should look like an unstyled HTML form.
-   No inconsistent button heights, corner radii, icon weights or text
    sizes.
-   No horizontal overflow on a narrow phone.
-   No clipped dialogs or bottom sheets behind system navigation.
-   No tiny tap targets.
-   No unexplained abbreviations in primary navigation.
-   No hidden destructive actions.
-   No fake progress percentages.
-   No invented storage, runtime or capability metrics.
-   No generic "Something went wrong" when a safe actionable error is
    available.
-   No blank screen when data is empty or a capability is unavailable.
-   No excessive nesting of cards inside cards.
-   No unnecessary animations that slow down technical workflows.
-   No dependency added without justification and Android WebView
    compatibility review.

# 11. Performance and maintainability

-   Preserve lazy loading of large screens.
-   Avoid importing every advanced tool into the initial app bundle.
-   Split large screens into feature panels only where it improves
    maintainability.
-   Use memoization and virtualization for large APK class/resource
    lists.
-   Keep graph rendering isolated from unrelated UI state.
-   Avoid unnecessary context-wide rerenders.
-   Keep code panes performant on Android WebView.
-   Preserve worker-based parsing/decompilation.
-   Keep server secrets on the server.
-   Keep native operations behind existing provider contracts and
    explicit capability checks.

# 12. Critical repository notes to resolve before implementation

1.  The current `package.json` reports version `2.0.40`. The current
    `docs/ARCHITECTURE.md` describes version `2.0.40` and Android
    versionCode `142`.
2.  `docs/audits/REA_CURRENT_BASELINE_AUDIT.md` is an older 25 December
    baseline describing version `1.32.1` and versionCode `39`. It must
    not be treated as the current source of truth.
3.  The architecture documentation reports that browser-side static
    analysis, decompiler, explorer, call graph, editor, reconstructed
    preview and local execution domain/UI/tests are available, while
    native Kotlin plugin compilation and physical-device acceptance
    require separate verification.
4.  Earlier deployment/build work exposed React type and JSX build
    failures. Before the redesign starts, re-run the current branch's
    CI/typecheck/build and record the actual present status rather than
    assuming an old report still applies.
5.  A source-level UI audit does not prove that every native operation
    works on a physical device. Device-specific claims must be validated
    separately.

# 13. Definition of done

The redesign is complete only when:

-   All current screens have been redesigned.
-   All current features and actions remain available.
-   All route parameters and handoffs remain compatible.
-   Existing user data survives upgrade.
-   No fake data has been introduced.
-   Native capability and permission boundaries remain intact.
-   Light and dark themes are consistent.
-   Small Android phones, large phones, tablets and desktop layouts are
    usable.
-   Existing automated tests pass and new regression tests cover
    redesigned workflows.
-   Android builds successfully.
-   Physical-device acceptance tests cover critical native workflows.
-   A screen-by-screen before/after visual review is complete.
-   A feature-parity checklist confirms no loss.

# 14. Implementation instruction for Codex

Treat this document as a planning and acceptance specification, not
permission to perform a blind rewrite.

Before implementation:

1.  Re-read the current repository and confirm the baseline commit.
2.  Produce a complete route/screen/control-to-handler inventory.
3.  Identify every persistence boundary and protected domain module.
4.  Present the design tokens and shell architecture.
5.  Implement one phase at a time on a dedicated branch.
6.  Keep each phase buildable and testable.
7.  Do not delete old UI paths until the replacement is verified.
8.  Do not change backend contracts, storage schemas, native plugin
    behavior or domain logic as part of a cosmetic refactor.
9.  For any necessary structural/data migration, provide a separate
    migration and rollback plan first.
10. Report changed files, tests, screenshots, feature parity and
    remaining risks after every phase.

**Final instruction:** REA must emerge as a completely redesigned,
high-end, production-quality reverse-engineering workstation while
retaining every existing capability, every user's data, and every
working workflow. Visual improvement is not acceptable if it comes at
the cost of functionality or data integrity.


------------------------------------------------------------------------

# 15. ADDITIONAL CURRENT-REPOSITORY UI FEATURES — REQUIRED IN THE REDESIGN

This section extends the earlier screen-by-screen plan with capabilities found in the current `main` branch. These are not optional decorative ideas: where the underlying feature is implemented, the redesign must preserve and expose it.

## 15.1 Project Detail as the project command centre

`ProjectDetailScreen` must become the project landing page after import/open. It should contain:

- App identity: icon/label, package, version/versionCode, SDK targets, APK container type and source file identity.
- Validation and integrity state, including warnings and hash identity.
- Extraction/decompiler status, artifact counts and last analysis state.
- A clear action launcher for Decompiler, Explorer, unified Search, Findings, Call Graph, Compare, Preview Lab, Reconstructed Preview, Actual Preview, Runtime Monitor, Local Execution, Editor and Advanced Tools.
- Recent project activity and history/checkpoints.
- Evidence-backed capability readiness and known blockers.

All counts and statuses must come from actual project records/engine results. Do not infer successful extraction from the existence of a project card.

## 15.2 Unified Search experience

Add a global/project search entry point with:

- Search across decompiled source, manifest, resources, symbols, strings, permissions, findings, agent messages and evidence.
- Scope selection, exact-match and case-sensitivity controls only where supported by the current search contract.
- Grouped results with match count, source location, snippet and evidence/provenance label.
- One-tap navigation to the relevant file, method, manifest node, finding or evidence item.
- Recent searches only if a safe persistence contract is defined; do not store sensitive raw search text in telemetry.

The UI should call the existing unified search implementation and index lifecycle APIs. Search indexing, consistency checks and errors need real progress and retry states.

## 15.3 Project Intelligence Graph

Create a dedicated graph view that connects the entities the existing analysis features know about: packages/classes/methods, manifest components, permissions, resources, findings, evidence and agent investigation references where the underlying graph model supports them.

Required interaction model:

- Zoom, pan, fit, focus selection and search.
- Node type filters and relationship/evidence filters.
- A side inspector with identity, source location, evidence, confidence and linked findings.
- Click-through to Decompiler, Explorer, Call Graph, Manifest, Findings or Editor where appropriate.
- Legend separating direct/static, inferred and runtime-observed relationships.
- Accessible non-canvas result/list alternative for mobile and assistive technology.

Do not invent graph edges or label inferred relationships as observed.

## 15.4 Findings and security posture workspace

Create a Findings area that includes:

- Severity, confidence, status and evidence classification filters.
- Finding summary, explanation, source APK, analysis run, file/symbol/line location, evidence snippets, limitations and remediation.
- Explicit observed / inferred / unverified distinctions.
- Link to source and relevant graph node.
- Export to the existing Markdown, JSON and printable HTML report formats.
- SARIF output where already supported by the engine.

The interface must preserve the invariant that heuristic findings are not confirmed vulnerabilities without direct verified evidence. Never use only red/green colour to communicate severity or certainty.

## 15.5 Investigation templates and reproducible bundles

Expose the eight existing smart investigation templates as guided workflows. Each template should show its purpose, required tools, steps and disclaimer. It must not promise a guaranteed finding.

For reproducible investigation bundles, provide:

- A contents preview before export.
- Source project/run identity.
- Included reports, evidence references and relevant artifacts.
- Explicit omission of secrets/credentials and sensitive transient values.
- Export status, checksum/receipt if supplied by the implementation, and clear failure recovery.

Do not silently upload bundles or include original APK bytes unless the existing user-authorized export contract explicitly calls for them.

## 15.6 Project history, checkpoints and run comparison

Provide a project timeline for import, validation, extraction, analysis, editor revisions, investigation runs, runtime sessions and exports where those events are recorded. Add checkpoint/run comparison using the existing model. Make it clear which entries are resumable and which are historical records only.

## 15.7 AI Team Run / Control Room

Expand the AI screen into a professional control room with:

- Chat and Team Run separated but connected.
- Five-agent roster only: Lead, Developer, Reviewer, Research and Testing.
- Task board with queued, ready, assigned, running, waiting, review, test, blocked, completed, failed and cancelled states as supported.
- Agent activity timeline and message types.
- Evidence attachments and source links.
- Disagreement/challenge resolution history.
- Approval queue with exact requested operation and scope.
- Lead report and team run history.
- Durable job heartbeat/retry/reconnect indicators when server state provides them.

The control room must distinguish proposal, requested tool call, approved action, executing action and successful receipt. Never style a proposal as an applied code change.

## 15.8 Safe Git changeset workspace

The repository has a safe Git workflow feature with isolated task branches, patch safety gates, secret-redacted diffs and rollback. Where enabled, add a Git Changesets panel showing:

- Current repository/branch context.
- Task branch and workflow state.
- Patch summary and changed-file list.
- Secret-redacted diff preview.
- Reviewer/safety gate result.
- Approval and apply action, if authorized.
- Commit/result receipt and rollback status.

Do not expose tokens, credentials, private keys or raw secret values in diffs, logs, screenshots or telemetry. Do not claim a change was committed/pushed unless the backend receipt confirms it.

## 15.9 Local Execution and Companion workspace

Make Local Execution a first-class project tool, not a hidden settings-only feature. It should include:

- Target package/version binding and clear target identity.
- Standard / Shizuku ADB / Shizuku Root mode selector.
- Device/plugin health and capability matrix.
- Permission and authorization prerequisites.
- Preflight report and explicit consent confirmation.
- Install/launch/session lifecycle with stop/pause/continue where supported.
- Screen-capture permission state and capture controls.
- Accessibility status and user-enabled state.
- Shizuku lifecycle, UID identity and permission state.
- Redacted session logs and event timeline.
- Runtime evidence provenance.
- Companion pairing and session status only where the live integration is actually available.

Use separate visual states for `AVAILABLE`, `AVAILABLE_WITH_LIMITS`, `REQUIRES_USER_ACTION`, `NOT_INSTALLED`, `SERVICE_NOT_RUNNING`, `AUTHORIZATION_REQUIRED`, `UNSUPPORTED_ON_DEVICE`, `PERMISSION_REVOKED`, `TEMPORARILY_UNAVAILABLE` and `ERROR`. Explain next action for each. Do not imply root access is present merely because Shizuku is installed; distinguish ADB UID 2000, root UID 0 and unknown UID.

## 15.10 Testing Lab and diagnostics evidence

The Testing Lab uses test fixtures and must be labeled as fixture-based verification, not a test of the imported APK. Show test ID/version, category, fixture identity/hash, environment, duration, pass/fail/skipped and logs. Diagnostics should also show redaction self-check, plugin health, storage and crash-report state without leaking sensitive values.

## 15.12 Background APK extraction and worker-aware progress

Use the existing `runArtifactExtractionWithWorker` integration for Project Detail and AI tool execution. The screen must display truthful phase/progress callbacks while archive decompression and binary manifest decoding run in a dedicated module Worker. Keep the worker's strict request/response validation, abort signal, 45-second timeout and synchronous fallback behavior intact. If the Worker fails or times out, continue through the existing fallback and show a non-alarming fallback status; do not lose the original path-safety validation, hashing, IndexedDB persistence or progress events. Do not build a parallel UI-side extraction implementation.

## 15.13 History Cloud backup and account-aware sync

Design a compact History backup panel for two separate datasets only: AI Chat sessions and Team Run history. It must use the current Firestore adapter and sanitizer/merge helpers, require a verified non-anonymous account, preserve local-first use, and never trigger unauthenticated requests on screen mount. Show local-only when signed out, a clear verify-email message when unverified, a ready state only when `canSyncWithCloud` is true, explicit Sync now progress/result, last sync metadata and actionable safe errors. Keep chat/team counts and deletion independent. Preserve richer local Team reports when remote data is a reduced stub. Make the scope explicit: no general APK/project/workspace cloud backup is implemented by this feature.

## 15.14 Server-side session encryption and secret-safe account UI

OAuth/Git provider sessions are persisted server-side using AES-256-GCM when the backend encryption configuration is present. `REA_SESSION_ENCRYPTION_KEY` belongs only in server environment configuration. The UI may show provider connection status or a safe backend readiness indicator, but must not request, display, copy, log or persist the encryption key or raw OAuth/Git credentials. Provider health UI may show credential source category, model, quota, cooldown, latency and outcomes only when supplied by the server and must redact secret values.

## 15.15 Safe Git changesets and provider-health status

Keep the v2.0.60 provider-health and Safe Git Changesets panels first-class in the Team Control Room / Git Repository Manager. Show per-agent health, retries, latency, quota and cooldown from actual server state. Changeset UI must show the real state machine, redacted diff, reviewer notes, approvals, apply/push receipt and rollback. Never imply a change was committed or pushed without the backend receipt.

## 15.11 Settings and account/provider management additions

Retain all existing preferences and add grouped surfaces for:

- Theme and appearance.
- Workspace layout and remembered panel arrangement.
- AI auto-continue limits and interval.
- Security resource limits and logging.
- Local storage/cache and data export/clear actions.
- Android access, Shizuku, Accessibility and screen-capture state.
- AI provider health/usage state without secrets.
- GitHub OAuth/repository connection and safe Git state.
- About/build identity and diagnostics export.

Settings must not become a dumping ground for project-specific actions. Project actions belong in the project context.

------------------------------------------------------------------------

# 16. UPDATED NAVIGATION AND WORKSPACE MODEL

The recommended visual information architecture is a UX layer over the current typed routes, not a breaking route rewrite.

## 16.1 Primary destinations

Use five primary destinations, mapping cleanly to current routes:

1. **Home** (`home`) — overview, continue work, import, recent projects and status.
2. **Projects** (`projects`) — project library and comparison entry point.
3. **Workbench** (`workspace`) — current project and tool launcher; retain route name `workspace`.
4. **AI Lab** (`ai`) — chat and Team Run modes; preserve session/team-run parameters.
5. **Activity** (`history`) — project and AI history; rename the visible label only if it remains understandable and route-compatible.

Settings remains a persistent global destination/action (`settings`). Diagnostics remains a secondary destination reachable from global status, Settings and error notices.

## 16.2 Project workspace navigation

Inside a project, use a project header and grouped navigation:

- **Overview:** project detail, validation, integrity, status and recent activity.
- **Analyze:** Decompiler, Explorer, Unified Search, Findings, Intelligence Graph, Call Graph, APK Compare, Advanced Tools.
- **Preview & Run:** Preview Lab, Reconstructed Preview, Actual Preview, Local Execution, Runtime Monitor.
- **Modify:** Code Editor, Diff, Impact, Revisions, Live Update and supported Git changesets.
- **Investigate:** Templates, agent evidence, investigation timeline and reproducible bundles.

On a phone, use a compact project toolbar and task list; open complex tools full-screen. On tablet/desktop, use a persistent project sub-navigation and split panes. Do not overload the bottom navigation with all project tools.

## 16.3 Global command/search palette

Add a keyboard-accessible command palette on desktop and a prominent search/command entry on Android. It should search projects, tools and (when a project is active) project content. Actions must be permission-aware and must not bypass confirmation. Recent commands must not persist secret-bearing arguments.

------------------------------------------------------------------------

# 17. UPDATED VISUAL DESIGN AND INTERACTION SPECIFICATION

## 17.1 Look and feel

Use a premium technical workstation visual language, but keep the product approachable:

- Dark theme: graphite/ink surfaces, restrained indigo-blue primary, cool cyan for technical focus, subtle borders.
- Light theme: warm pearl/off-white canvas, clean elevated surfaces, high-contrast typography.
- Status palette: green success, amber caution, red failure, blue information; always pair colour with text/icon.
- Display font for page titles, highly legible sans-serif for interface text and monospace for code, hashes, package IDs and logs.
- Avoid excessive gradients, neon glow, glassmorphism everywhere, oversized cards and ornamental dashboards.

## 17.2 High-value interaction patterns

- Contextual breadcrumbs and project identity on every project tool.
- Resizable split panes on wide displays, with saved ratios only if the existing workspace preference mechanism can persist them safely.
- Bottom sheets for compact-device filters and non-destructive secondary actions.
- Full-screen focused editors, graph canvas and preview on phones.
- Inspector drawers for evidence, node, file, agent and event details.
- Command palette and keyboard shortcuts on desktop, with visible alternatives on touch devices.
- Persistent but unobtrusive operation status for long-running jobs.
- Undo/redo and explicit dirty-state indicator for edits.
- Skeletons only when real data is loading; never fake progress.
- Motion for navigation, panel transitions and state changes; respect reduced-motion settings.

## 17.3 Screen-size behavior

Define responsive behavior by available width and input mode, not only device brand:

- Compact phone: one-pane screens, bottom navigation, bottom sheets, large touch targets, full-screen editors/previews.
- Large phone/foldable: optional two-pane layouts when width permits; preserve continuity across fold/unfold.
- Tablet/desktop: sidebar, project sub-navigation, resizable editor/preview/inspector panels, graph canvas and data tables.
- Landscape: use additional width without shrinking touch controls or clipping system insets.

## 17.4 Accessibility and usability

- WCAG-aligned contrast for text and status states.
- Semantic headings, landmarks, labels and button names.
- Visible keyboard focus and logical tab order.
- Screen-reader descriptions for graph nodes and chart summaries.
- No colour-only meaning.
- Dynamic type/zoom and long localization strings must not break layouts.
- Minimum comfortable Android touch targets and correct system-bar/IME insets.
- Respect reduced motion and Android back navigation.

------------------------------------------------------------------------

# 18. DATA, SECURITY AND FEATURE-PARITY PROTECTION — EXPANDED

## 18.1 Immutable source and working-copy separation

The original APK/source archive is immutable. Editing UI must operate on the isolated working copy/overlay and preserve the source hash. Every UI action that changes a working copy must identify the artifact and revision. Never write editor output back into the original imported archive as a side effect of a cosmetic UI change.

## 18.2 Preserve all current stores and durable records

The current repository includes local IndexedDB/storage and dedicated stores for editor revisions, live-update state, install sessions, native staging, AI chat history, advanced storage and workspace journal. The backend architecture also includes durable database migrations, approvals, tool requests/receipts, worker jobs, collaboration/memory, provider usage/audit and safe Git workflow records.

Before implementation, enumerate the actual store names, schema versions, keys and every read/write call from the current branch. The earlier list in this document is a minimum, not a complete inventory. Do not rename databases, object stores, SQL tables, migration IDs or API fields during UI work.

## 18.3 Security-sensitive UI rules

- Never render API keys, OAuth tokens, pairing nonces, private keys or raw credentials.
- Redact logs and diffs before display/export using existing redaction functions.
- Do not put secrets into React state longer than necessary.
- Do not send sensitive device identifiers to analytics.
- Do not add arbitrary shell-command text fields to execution UI.
- Preserve explicit consent and approval flows.
- Preserve target package binding and provider authorization checks.
- Show a clear distinction between user-approved action and automatic background analysis.

## 18.4 Feature parity ledger

Create a machine-readable and human-readable feature ledger before implementation. Each record should include:

`featureId`, route, screen, visible control, handler, engine/service, input data, output data, persistence effect, permission/consent, error states, evidence source, test ID, replacement component and migration status.

A feature is not preserved merely because a button with the same label exists. It is preserved only when its original behavior, data contract, safety checks and result handling still work.

------------------------------------------------------------------------

# 19. UPDATED PHASE PLAN AND ACCEPTANCE GATES

The original phases remain, with the following expanded order and dependencies.

## Phase 0 — Current baseline and feature ledger

- Pin commit `60e318744489ff133e651265ed470c3def66d75f` (v2.0.62 / versionCode 164) as the current audit baseline; re-check main before actual implementation because the branch may advance.
- Read the current architecture, completion matrix, security model, release checklist and native integration docs.
- Inventory all routes and route parameters from `AppRoute`.
- Inventory all controls/handlers and all project/AI/native flows.
- Inventory IndexedDB/local stores, backend migrations/API contracts and native plugin bridge methods.
- Capture baseline screenshots and record build/test/CI status.
- Produce the feature parity ledger.

**Gate:** no feature or persistent store is unaccounted for; baseline commit and test status recorded.

## Phase 1 — Design system and interaction primitives

Create tokens and shared UI primitives. Keep existing `WorkstationUI` functionality while migrating it to the new visual system. Add design-system showcase and visual regression snapshots.

**Gate:** all primitives work in light/dark, compact/wide layouts, keyboard and touch.

## Phase 2 — Responsive shell and project context

Refine `App.tsx` shell, route transitions, navigation, project header, breadcrumbs, command palette and operation status. Preserve OAuth handoff, snackbar, error boundary, skip link, deep links and back stack.

**Gate:** all current `AppRoute` variants still resolve with their typed payloads and correct back behavior.

## Phase 3 — Project lifecycle and overview

Home, Projects, Import, Project Detail, Workspace and History. Include integrity, worker-aware extraction progress/fallback, project command centre, project timeline, separate Chat/Team history, account-aware cloud backup and real capability state.

**Gate:** import/open/rename/remove/delete distinctions, project selection, persisted state and resume/open behavior remain intact.

## Phase 4 — Analysis and investigation experience

Decompiler, Explorer, Unified Search, Findings, Intelligence Graph, Call Graph, APK Compare, investigation templates, reproducible bundles and Advanced Tools.

**Gate:** source navigation, graph links, search index, evidence provenance, report exports and security classifications remain correct.

## Phase 5 — Preview, runtime and local Android execution

Preview Lab, Reconstructed Preview, Actual Preview, Local Execution, Runtime Monitor, Companion surfaces (only if connected) and Live Update.

**Gate:** static/reconstructed/observed/imported/self-test evidence is never conflated; native status is honest; install/launch/consent and recovery flows remain intact.

## Phase 6 — AI, collaboration and safe changes

AI chat, separate Team Run history, five-agent Control Room, durable job states, approvals, tool receipts, agent evidence, provider health, safe Git changesets, cloud backup status/Sync now, and Code Editor. Preserve offline-first local histories and verified-email cloud-sync gating.

**Gate:** chat/team sessions, task states, memory, approvals, tool receipts, code drafts, revisions, undo/redo and rollback remain intact.

## Phase 7 — Diagnostics, Settings and Android polish

Settings, Testing Lab, plugin health, logs, redaction, storage, permissions, Shizuku, Accessibility, screen capture, SAF, PackageInstaller and Android back/system bars.

**Gate:** settings and data survive app upgrade; native tests are run in CI and on physical devices; no capability is falsely marked ready.

## Phase 8 — Full regression and release readiness

Run typecheck, test, build, browser matrix, Android CI, dependency audit, Firestore rules deployment/verification and physical device matrix. Include worker abort/timeout/fallback tests and cloud-sync signed-out/unverified/verified/offline/permission-denied/merge/delete tests. Verify current `NO-GO` gates are resolved independently; a successful web build alone is not release acceptance.

**Gate:** signed-off feature parity, data migration tests, no critical regression, successful Android CI and physical-device acceptance.

------------------------------------------------------------------------

# 20. CODEx IMPLEMENTATION BRIEF — UPDATED

Use this as the implementation instruction after the audit and design proposal are approved:

> You are redesigning the existing `Shubham312600/REA` repository at the current approved baseline. Do not create a replacement app, static HTML prototype or parallel frontend. Keep React 19, TypeScript, Vite, Tailwind CSS 4 and Capacitor 9 unless a measured, documented blocker requires a change. Keep Kotlin for Android-native plugins/services and preserve the Express/backend contracts.
>
> First inventory every current route, screen, control, handler, engine, provider, persistence store, API, native plugin method and test. Build a feature parity ledger. Do not start broad visual rewrites until the ledger and baseline build/test status are complete.
>
> Implement the new design system and responsive shell first. Then redesign every screen in the approved phases. Add first-class UI for Project Intelligence Graph, unified search, evidence-linked findings, investigation templates, reproducible bundles, project history/checkpoints, five-agent Team Run control room, approval inbox, durable job status, safe Git changesets and Local Execution/Companion where current integrations are connected.
>
> Preserve every current route and its typed parameters. Preserve all existing features, data, database schemas, IndexedDB stores, local storage keys, server APIs, native bridge contracts, permissions, consent flows, redaction, approval and evidence-provenance rules. The original APK remains immutable; edits happen only in working copies. Do not reintroduce the retired remote emulator stack. Do not add a standalone Security Agent.
>
> Never use fake APK data, fake runtime events, fabricated progress, simulated provider health or mock success. Label static analysis, inferred findings, imported logs, Companion-observed events, REA self-tests and synthetic fixtures distinctly. A build or browser test is not proof that Kotlin plugins or physical-device features work.
>
> Work in small, reviewable phases on a dedicated branch. After each phase, report exact changed files, tests/build results, screenshots, feature parity, data migration status and remaining blockers. Do not delete old screens/components until their replacements pass parity tests. Stop and request approval before any schema migration, destructive data operation, backend contract change or native permission change.

------------------------------------------------------------------------

# 21. AUDIT LIMITATIONS AND REQUIRED REVALIDATION

This plan is based on source-level inspection of the public `main` branch at commit `60e318744489ff133e651265ed470c3def66d75f` (v2.0.62 / versionCode 164), package metadata, release notes, architecture/completion documentation, route definitions, core models, state context, screen modules, worker modules and cloud-sync/session contracts. It is not a successful runtime walkthrough of every screen.

Before coding, Codex must revalidate:

- Whether `main` has advanced beyond the inspected commit.
- Actual current build/typecheck/test results.
- Every screen's current controls and event handlers (the source-level list here is not a substitute for exhaustive control tracing).
- Actual persistence schema and backend API contracts.
- Whether Companion UI/provider integration is connected or only protocol/domain code exists.
- Whether optional rebuild/Git/provider services are configured in the target environment.
- Kotlin compilation and physical-device status from current CI and device tests.

Do not claim visual acceptance until screenshots are captured from the running app on supported form factors. Do not claim full feature preservation until the feature ledger has been tested against the redesigned implementation.


---

**Refresh record:** Updated 28 December 2026 against `main` commit `60e318744489ff133e651265ed470c3def66d75f` (REA v2.0.62 / Android versionCode 164). This is a planning document only; no GitHub repository files or application source files were changed.

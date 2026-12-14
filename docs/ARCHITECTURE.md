# Architecture — APK Inspector Studio

## 1. Architectural Style

APK Inspector Studio follows **Clean Architecture** paired with **MVVM** at the Jetpack Compose presentation layer, organized into strict package boundaries inside the `:app` module so builds remain fast while preserving module-extraction readiness for later phases.

```text
app (com.example)
├── core/
│   ├── common/       # AppResult, AppError (7 typed error categories), DiagnosticIdGenerator, DispatcherProvider
│   ├── model/        # Android-free domain models (ProjectId, InspectorProject, AnalysisJobState, AppSettings)
│   ├── security/     # SecurityPolicy invariants, SecurityLimits, SafePathValidator
│   ├── storage/      # WorkspaceStorageManager (app-private dirs + SAF text export)
│   ├── permissions/  # CapabilityInspector & PermissionAuditRecord
│   └── logging/      # LogLevel, LogEntry, LogRedactor, LocalAppLogger, LocalCrashHandler
├── data/
│   ├── database/     # Room ApkInspectorDatabase (v1), ProjectEntity, AnalysisJobEntity, DAOs
│   └── repositories/ # LocalProjectRepository, LocalSettingsRepository (DataStore), LocalDiagnosticsRepository
├── domain/
│   ├── repositories/ # Pure Kotlin repository interfaces
│   └── usecases/     # Single-responsibility workspace, settings, and diagnostics use cases
├── features/
│   ├── home/         # Workstation Dashboard screen & HomeViewModel
│   ├── projects/     # Searchable/sortable Projects screen & ProjectsViewModel
│   ├── workspace/    # Adaptive Portrait/Landscape Workspace shell & WorkspaceViewModel
│   ├── history/      # Filterable Analysis/Runtime History screen & HistoryViewModel
│   ├── settings/     # Appearance, layout, storage, security, data clear & SettingsViewModel
│   └── diagnostics/  # Redacted log viewer, self-check & SAF export screen & DiagnosticsViewModel
├── navigation/       # 5-destination ResponsiveScaffold shell & NavHost routes
└── ui/
    ├── theme/        # Dark Navy & Light Material 3 theme, bundled Space Grotesk / Inter / JetBrains Mono
    └── components/   # Reusable ProjectCard, WorkspacePanel, ResponsiveScaffold, SearchBar, dialogs, badges
```

## 2. Dependency Rules

- `core/common` and `core/model` contain **no Android framework types** (no `Context`, `Uri`, `Bundle`, or `Intent`).
- `domain/` depends only on `core/common`, `core/model`, `core/logging` (pure models), and Kotlin Coroutines.
- `data/` implements `domain/repositories` interfaces using Room, DataStore Preferences, and `core/storage`.
- `features/*` ViewModels depend on `domain/usecases` and `domain/repositories` contracts, exposing lifecycle-safe `StateFlow` UI states collected via `collectAsStateWithLifecycle()`.
- Composables never access Room DAOs, DataStore, or raw `File` APIs directly.

## 3. Dependency Injection Strategy

APK Inspector Studio uses a lightweight, constructor-injected `AppContainer` (`DefaultAppContainer`) owned by `ApkInspectorApplication` rather than Hilt. This avoids unnecessary KSP/plugin complexity while allowing unit and Robolectric tests to substitute fakes or in-memory Room databases cleanly.

## 4. Persistence & Offline-First Boundary

- **Room (`apk_inspector_studio.db`, v2 with `MIGRATION_1_2`)**: Stores structured local metadata for indexed projects (`projects`), analysis sessions (`analysis_jobs` with foreign-key cascade), and real application actions (`activity_events`).
- **DataStore Preferences (`workstation_settings`)**: Persists theme mode (`DARK` default, `LIGHT`, `SYSTEM`), default workspace layout (`AUTO_ADAPTIVE`, `COMPACT_TABS`, `SPLIT_PANELS`), selected workspace project ID, logging configuration, and security resource limit preset.
- **App-Private Files (`filesDir/workspaces`, `filesDir/diagnostics`)**: Stores internal working directories and bounded, redacted diagnostic log/crash files.
- **Zero Cloud/Account Requirement**: Core functionality operates 100% offline with no backend, telemetry, or required network permissions.

## 5. Error & Result Model

All fallible operations return `AppResult<T>` (`Success` / `Failure(AppError)`), preserving coroutine `CancellationException` propagation. `AppError` defines seven explicit categories:

1. `InvalidInput` (`INP-*`)
2. `UnsupportedFile` (`FIL-*`)
3. `PermissionDenied` (`PRM-*`)
4. `StorageUnavailable` (`STG-*`)
5. `OperationCancelled` (`CNC-*`)
6. `ResourceLimitExceeded` (`LIM-*`)
7. `InternalFailure` (`INT-*`)

Every `AppError` carries a human-readable `userMessage` and a unique `diagnosticId` correlated with `LocalAppLogger`.

## 6. Planned Extension Points (Parts 02+)

No empty placeholder modules were created in Part 01. Future phases will plug into the existing `domain`, `core/security`, `core/storage`, and `data/database` contracts along these planned boundaries:

- `apk/` — Read-only SAF APK intake, ZIP central-directory inspection, manifest/resource binary decoding, SHA-256 verification.
- `analysis/` — Static DEX/bytecode parsing, component/permission/certificate analyzers, string/endpoint indexing.
- `preview/` — Safe static resource, layout, and manifest previews.
- `editor/` — Working-copy text/Smali/resource editing (original source APK always read-only).
- `runtime/` — Explicitly opt-in, clearly separated runtime/device inspection capabilities (never required for static analysis).
- `build/` — Working-copy repackaging and user-controlled signing workflows.
- `synchronization/` — Optional explicit local export/archive sharing.
- `visualization/` — Package dependency, component, and call-graph views.

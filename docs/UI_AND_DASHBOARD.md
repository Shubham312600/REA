# UI and Dashboard Architecture — APK Inspector Studio (Part 02)

## 1. Navigation Structure

APK Inspector Studio provides five top-level destinations plus a secondary Diagnostics screen:

| Destination | Route Constant | Primary Purpose |
| --- | --- | --- |
| **Home** | `home` | App header + Settings shortcut, Import APK entry point, local project/storage/session summary, Recent Projects, Recent Activity, and capability posture |
| **Projects** | `projects` | Searchable, sortable (`Recent`, `Name`, `Size`), list/grid project workspace with open, rename, remove-from-list, and delete-working-data actions |
| **Workspace** | `workspace` | Adaptive inspection shell with Actual Preview, Reconstructed Preview, Code, and Execution engine panels clearly marked *Not implemented yet* |
| **History** | `history` | Recorded analysis sessions and future runtime sessions filterable by project and session type, with a Session Detail modal |
| **Settings** | `settings` | Theme mode, default workspace layout, local storage usage, security resource limits, logging/diagnostics controls, privacy/permissions audit, Clear Local Data, and About/version |
| **Diagnostics** *(sub-screen)* | `diagnostics` | Redacted structured local logs, level filtering, redaction self-check, crash report banner, and SAF log export |

## 2. Reusable Shared Design System Components

Located under `com.example.ui.components`:

- `ResponsiveScaffold`: Switches between bottom `NavigationBar` (portrait compact phones) and side `NavigationRail` (landscape or `>= 600dp` wide displays) with full edge-to-edge `WindowInsets.safeDrawing`.
- `ProjectCard`: Displays real available project metadata (name, package hint, version, import date, byte size, analysis `StatusChip`) in list or compact grid layouts with an overflow action menu.
- `WorkspacePanel`: Framed developer panel with title, engine icon, status chip, and optional expand/collapse control.
- `FeatureUnavailableNotice` / `FeatureUnavailableDialog`: Honest inline and modal notices explaining deferred Part 03+ capabilities without dead buttons or fake data.
- `StatusChip` / `StatusPill`: Icon/dot + text semantic indicators (never relying on color alone).
- `SectionHeader`, `EmptyState`, `LoadingIndicator`, `ConfirmActionDialog`, `SearchBar`, and `ErrorBanner`.

## 3. Portrait vs. Landscape Behavior

- **Portrait (`< 600dp` and `height >= width`)**:
  - Uses Material 3 bottom `NavigationBar` across the 5 primary destinations.
  - **Workspace** defaults to **Compact Tabs** (or **Split Panels** when selected in Settings or toggled in Workspace), letting users switch cleanly across *Actual Preview*, *Reconstructed*, *Code*, and *Execution*, or stack them vertically with adjustable ratios.
- **Landscape / Wide (`>= 600dp` or `width > height`)**:
  - Uses Material 3 side `NavigationRail` for ergonomic horizontal navigation.
  - **Workspace** renders resizable side-by-side **Preview** (Actual / Reconstructed toggle) and **Code** panels (`30%–70%` split via drag divider or `-`/`+` controls), with the **Execution** panel docked below and collapsible.

## 4. State Persistence & Integrity Guarantees

- **Persisted via DataStore**: `ThemeMode`, `WorkspaceLayoutMode`, `SecurityLimitPreset`, `loggingEnabled`, `minimumLogLevel`, and active `selectedProjectId`.
- **Persisted via Room (v2, `MIGRATION_1_2`)**: `projects`, `analysis_jobs`, and `activity_events`.
- **Preserved via `SavedStateHandle`**: Projects search query, sort order, list/grid mode; Workspace active tab, preview mode, portrait layout override, split ratio, and execution dock expansion; History project and session-type filters.
- **Zero Fabricated Data**: No synthetic APK analysis stats, fake Smali/Java code, or simulated runtime execution events are displayed.

## 5. Screenshots Note

The cloud build environment runs headlessly without an interactive ADB/emulator capture bridge; visual layout and orientation adaptations (portrait phone + `w840dp-h480dp-land` landscape) are verified programmatically via Robolectric Compose UI tests (`AppNavigationAndSmokeTest` and `LandscapeWorkspaceUiTest`).

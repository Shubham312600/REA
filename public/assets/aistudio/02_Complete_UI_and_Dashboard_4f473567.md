# Part 02 --- Complete UI and Dashboard

## Project

**APK Inspector Studio**

## Prerequisite

Part 01 must be complete, buildable, and tested. Read the existing
architecture and inspect the current UI before making changes. Do not
replace the project foundation.

## Objective

Implement the complete navigation shell and polished dashboard for the
APK Inspector Studio Android application. This part focuses on the UI
and interaction structure only. It must not invent APK-analysis results
or display fake runtime activity.

## Product design direction

-   Native Android interface using Kotlin and Jetpack Compose.
-   Material 3 components where suitable.
-   Dark developer-workstation theme as the primary appearance.
-   Optional light theme.
-   Charcoal/navy surfaces with restrained purple accents.
-   Strong readability, accessible contrast, clear status labels, and
    compact technical information.
-   Responsive portrait and landscape layouts.
-   Phone-first design; do not copy a desktop IDE literally onto a small
    screen.

## Main navigation

Create these primary destinations: 1. Home 2. Projects 3. Workspace 4.
History 5. Settings

The Workspace destination may show a clear empty state until a project
is selected. It must not display fabricated code or execution traces.

## Screen specifications

### A. Home dashboard

Include: - App title and settings shortcut. - "Import APK" primary
action. - Recent projects section. - Project count and locally stored
project summary, using real database values or truthful empty states. -
Quick access to Projects and History. - Recent activity based only on
actual recorded application actions. - Empty state explaining how to
import the first APK.

### B. Projects screen

Include: - Search field. - Sort control: recently added, name, size. -
List/grid toggle if practical. - Project cards showing real available
metadata: - User-defined project name. - Package name when known. -
Version when known. - Import date. - File size. - Analysis status. -
Project actions: open, rename, remove from project list, delete local
working data. - Destructive actions require confirmation. - Removing a
project must not delete the original file unless the user explicitly
confirms that exact action.

### C. Workspace screen

Create the final workspace shell with: - Preview panel placeholder. -
Code panel placeholder. - Execution panel placeholder. - Tabs or
controls for Actual Preview, Reconstructed Preview, Code, and
Execution. - Portrait layout: adjustable vertical panels or compact
panel switching. - Landscape layout: resizable side-by-side preview and
code panels, with execution panel docked below or collapsible. -
Preserve selected project and panel state. - Clearly label unavailable
engines as "Not implemented yet." - Do not imply that an arbitrary APK
is currently running.

### D. History screen

Include: - Analysis sessions when they exist. - Runtime sessions only
when real runtime collection has been implemented in a later phase. -
Filters by project and session type. - Honest empty state for no
recorded sessions. - Session detail placeholder with status and
timestamps from real records.

### E. Settings screen

Include: - Theme selection. - Default workspace layout preference. -
Storage usage summary if available. - Diagnostics/logging controls. -
Privacy and security information. - About/version information. - Clear
local data action with confirmation and clear consequences.

## Shared UI components

Create reusable components: - ProjectCard. - EmptyState. - StatusChip. -
SectionHeader. - ConfirmActionDialog. - SearchBar. - ErrorBanner. -
LoadingIndicator. - WorkspacePanel. - FeatureUnavailableNotice. -
ResponsiveScaffold.

## Interaction requirements

-   All buttons must have real actions.
-   Do not use placeholder click handlers that do nothing.
-   If a feature is not implemented yet, disable the action or open a
    truthful explanation.
-   Provide loading, success, empty, and error states.
-   Handle screen rotation and process recreation without losing
    important UI state.
-   Avoid excessive recomposition and large eager lists.
-   Use stable keys for lazy lists.

## Accessibility

-   Add content descriptions to meaningful icons.
-   Ensure touch targets are appropriately sized.
-   Support system font scaling.
-   Do not communicate status by color alone.
-   Ensure text contrast in both themes.

## State and persistence

-   Use ViewModels and StateFlow/Compose state appropriately.
-   Persist user preferences.
-   Read project data from the repository/database, not hardcoded sample
    lists.
-   Sample/demo data may be used only in an explicitly labelled demo
    mode and must never be mixed with real project data.

## Non-goals

Do not implement: - APK parsing or extraction. - Decompilation. -
Runtime instrumentation. - Target-app preview. - Reconstructed
rendering. - Code editing. - APK rebuilding. - Fake method execution
events.

## Deliverables

1.  Complete dashboard.
2.  Projects screen.
3.  Workspace shell.
4.  History screen.
5.  Settings screen.
6.  Reusable design system components.
7.  Portrait and landscape behavior.
8.  UI tests for navigation and key interactions.
9.  Updated UI documentation and screenshots if the development
    environment supports them.

## Acceptance criteria

-   All five destinations work.
-   Import action routes into the actual file-import flow when Part 03
    is implemented; until then, it must show a truthful unavailable
    state or a defined navigation entry point.
-   Projects screen uses real data and displays a correct empty state.
-   Workspace clearly distinguishes unavailable engines from working
    ones.
-   No fabricated APK statistics or execution events appear.
-   Destructive actions require confirmation.
-   Theme and layout preferences persist.
-   UI tests pass on supported screen sizes.
-   Existing Part 01 architecture and functionality remain intact.

## Required final report

Report: - Screens and components implemented. - Navigation routes. -
State and persistence approach. - Portrait/landscape behavior. - UI
tests and results. - Known visual or interaction limitations. - Exact
next steps for Part 03.

Do not begin Part 03 until Part 02 acceptance criteria pass.

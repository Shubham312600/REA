# APK Inspector Studio — Part 06: Code Explorer and Search Report

## 1. Navigation & Responsive Layout Model
- **Route & Entry Points**: Added `ROUTE_EXPLORER_PATTERN = "explorer/{projectId}"` in `ApkInspectorNavGraph.kt`, accessible from both `WorkspaceScreen` (`workspace_open_explorer_button`) and `ProjectDetailScreen` (`detail_open_explorer_button`).
- **Adaptive Breakpoint (`600.dp`)**:
  - **Compact (`< 600.dp`)**: `ModalNavigationDrawer` (`ExplorerNavigationPane` with sub-tabs: `Packages`, `Resources`, `Bookmarks`, `Recents`) paired with a bottom `NavigationBar` switching between `Files & Tree` (opens drawer), `Viewer` (`ExplorerCodePane`), `Search` (`ExplorerSearchPane`), and `Details` (`ExplorerDetailsPane`). `BackHandler` closes the drawer or returns to `Viewer`.
  - **Wide (`>= 600.dp`)**: Three-pane layout: left pane (30% weight, toggleable between `Browser` and `Search`), center pane (`ExplorerCodePane`, 45% or 70% weight), and toggleable right pane (`ExplorerDetailsPane`, 25% weight).
- **Package Tree (`PackageTreeBuilder`)**:
  - Builds a hierarchical tree directly from real `DecompiledClassRecord.descriptor` / `packageName` values without mutating original descriptors.
  - Supports multi-DEX filtering (`All` or per-DEX `classes.dex`, `classes2.dex`, ...), expand/collapse all, and path auto-expansion when jumping to a class.
  - Isolates classes without a package in `(default package)` and malformed descriptors in `(invalid descriptor)` fallback groups.
- **Cross-Navigation Links (`ExplorerDocumentLoader`)**:
  - Links `AndroidManifest.xml` components (`<activity>`, `<service>`, `<receiver>`, `<provider>`, `<application>`) to decompiled classes when present in the project, and vice versa.
  - Extracts cross-links from class superclasses, interfaces, fields, method parameter types, hex resource IDs (`0x7f......`), and XML `@type/name` references to decoded XML or `resources.arsc`.
- **Persistence (`ApkInspectorDatabase` v6 + `MIGRATION_5_6`)**:
  - Stores bookmarks (`explorer_bookmarks`), recent files/symbols (`explorer_recent_items`, trimmed to 40 per project), recent searches (`recent_searches`), search index tables (`search_index_meta`, `search_index_entries`), and per-project explorer state (`explorer_project_state`: last document, format, symbol, expanded packages, font size, word wrap, line/gutter toggle, details visibility). All tables cascade-delete on `projects(id)`.

## 2. Supported Document Formats & Honest Line/Offset Handling
- **Java-like Reconstructed (`JAVA_LIKE_RECONSTRUCTED`)**: Displays reconstructed Java-like class code with syntax highlighting (`CodeSyntaxHighlighter`). Line numbers are displayed **only** when DEX `debug_info_item` metadata exists (`hasLineNumbers == true`); otherwise line numbers are omitted (`hasMeaningfulLineNumbers = false`, `"No source lines"` chip) rather than fabricated.
- **Smali Bytecode (`SMALI`)**: Displays real Smali disassembly with `.line` / `@0xXXXX` bytecode offsets in the gutter (`Line/Off` or `Offset`) and highlights instruction offsets.
- **Format Switching Symbol Retention**: Switching between Java-like and Smali retains `selectedSymbolId` (`DecompiledMethodMetadata.stableId`) and scrolls to the corresponding method in the target representation.
- **Decoded Binary XML (`DECODED_XML`)**: Inspects decoded `AndroidManifest.xml` and `res/*.xml` files with XML syntax highlighting and real line numbers.
- **Resource Table (`RESOURCE_TABLE`)**: Displays decoded `resources.arsc` entries with IDs, types, qualifiers, and values (`gutterTitle = "—"`; line numbers omitted as non-applicable).
- **Text Resources & Assets (`TEXT_RAW`)**: Bounded read-only inspection (512 KB byte cap, binary-content guard, 4,000-line viewer cap) for extracted text/config/JSON/ProGuard assets.
- **Viewer Capabilities**: Virtualized `LazyColumn` rendering, horizontal scroll or word-wrap toggle, `SelectionContainer` text selection and copy, in-document find (`Ctrl+F` keyboard shortcut + toolbar button + prev/next match stepping), and font size control (`10sp`–`20sp`).

## 3. Search Strategy & Index Invalidation Rules
- **Indexed Search Architecture (`ExplorerSearchIndexer` + `ExplorerSearchEngine`)**:
  - Runs off the main thread (`Dispatchers.Default` / `Dispatchers.IO`) and emits cooperative `Indexing`, `Searching`, `Results`, `NoResults`, `Failed`, and `Idle` states.
  - **8 Explicit Scopes**: `CLASS_PACKAGE`, `METHOD_DESCRIPTOR`, `FIELD_NAME`, `STRING_CONSTANT`, `RESOURCE_NAME_VALUE`, `MANIFEST_COMPONENT`, `DECOMPILED_TEXT`, `SMALI_TEXT`.
  - **Match Modes & Filters**: `SUBSTRING`, `PREFIX`, `EXACT`, `REGEX`, plus `caseSensitive` toggle, `dexFilter`, `packagePrefixFilter`, `artifactFilter`, and `visibilityFilter`.
  - **Safe Regex Guard**: Rejects malformed patterns, patterns > 128 chars, and catastrophic nested quantifiers (e.g. `(.*)*`) before execution, and applies cooperative `ensureActive()` checks during sliced scans.
  - **Honest Result Navigation**: Clicking a result navigates directly to the exact `symbolId` / `lineNumber` when `locationResolvable == true`, or opens the document with a non-misleading notice when exact line numbers are unavailable (e.g., fields or debug-stripped classes).
  - **Incremental Loading & History**: Pages results incrementally (`DEFAULT_PAGE_SIZE = 80`) and records only successful/non-error queries in `recent_searches` (never persisting transient failures).
- **Index Invalidation Rules**:
  - `search_index_meta` stores a SHA-256 `indexFingerprint` derived from: `INDEX_SCHEMA_VERSION`, `extractionVersion`, `decompilationJob.jobId`, `decompilationJob.cacheKey`, `providerId`, `providerVersion`, `classes.size`, and `resources.size`.
  - Any change in extraction version, R8 mapping/decompilation `cacheKey`, or provider triggers an automatic transactional rebuild of `search_index_entries` scoped exclusively to the active `projectId`.

## 4. Measured Performance on Test Fixtures
Measured in `ExplorerTreeAndSearchTest` via `./gradlew :app:testDebugUnitTest` (Robolectric SDK 36, in-memory SQLite + real workspace extraction/decompilation pipeline):
- **Small Multi-DEX Fixture (3 classes across 2 DEX files + manifest + `resources.arsc`)**:
  - Index entries: `102`
  - Index build time: `6 ms`
  - Warm indexed search (`MainActivity`, `CLASS_PACKAGE`): `1.56 ms`
- **Multi-DEX Scaling Fixture (120 classes across 3 DEX files + manifest + `resources.arsc`)**:
  - Package tree build + flatten (`PackageTreeBuilder`): `2.68 ms`
  - Indexed entries persisted to Room: `3,733`
  - Room index build time: `148 ms`
  - Warm indexed search (`processBatch_3_25`, `METHOD_DESCRIPTOR`): `3.82 ms`

## 5. Verification Results
- **Compilation**: `compile_applet` succeeded cleanly.
- **Full Unit & Robolectric UI Test Suite (`./gradlew :app:testDebugUnitTest`)**: **77 / 77 tests passed, 0 failures, 0 errors** across 16 test suites:
  - `ApkInspectorDatabaseTest` (7/7 passed — including `migration 5 to 6 creates all explorer and search tables preserving v5 data`)
  - `ExplorerTreeAndSearchTest` (3/3 passed — tree fallback groups, all 8 scopes, case/match modes, filters, unsafe regex rejection, non-persisted failures, index invalidation, honest line numbers, symbol retention, cancellation, preferences persistence, 120-class 3-DEX benchmark)
  - `CodeExplorerUiTest` (2/2 passed — compact drawer/bookmarks/Smali/search navigation + wide 3-pane browser/search/details toggle)
  - All existing Parts 01–05 suites (65/65 passed — zero regressions).

## 6. Known Limitations
- **Text Artifact Line Indexing Bounds**: To prevent OOM and excessive database growth on very large APKs, `ExplorerSearchIndexer` bounds per-class source indexing to 400 lines, total source text entries to 12,000, and total project index entries to 25,000; document viewing truncates individual documents past 4,000 lines with an explicit warning banner.
- **Reconstructed Output Fidelity**: Reconstructed Java-like code reflects the Part 05 pure-Kotlin engine's structural/opcode output; when DEX `debug_info_item` is absent, exact original source line numbers cannot be recovered and are intentionally omitted.
- **Incremental Paging & Regex Scanning**: `REGEX` queries scan Room index slices cooperatively in chunks of 400 rows (with up to 500 matches per query) rather than using SQLite ICU `REGEXP`, avoiding native SQLite extension dependencies while staying cancelable.

# APK Inspector Studio --- Part 06: Code Explorer and Search

## 1. Mission

Build the code browsing experience on top of the real extraction and
decompilation outputs from Parts 03--05. The explorer must make large
APK projects understandable on a phone while preserving accurate links
to the underlying artifacts.

Do not generate placeholder classes or sample code and present them as
APK contents. Every displayed item must come from the active project
data.

## 2. Main explorer layout

Implement a responsive code workspace with: - project/package tree; -
class and file list; - central code/document viewer; - optional
details/metadata panel; - breadcrumb navigation; - search entry point; -
tabs or format switcher for Java-like decompiled output, Smali, XML, and
text resources where available.

On compact phones, use a navigation drawer or replaceable panels instead
of forcing an unusable three-column layout. Preserve the user's current
selection when changing orientation or panel arrangement.

## 3. Package and artifact navigation

-   Build a hierarchical package tree from actual class descriptors.
-   Group classes by package without losing their original descriptors.
-   Show DEX origin and artifact type.
-   Support expand/collapse, recent files, favorites/bookmarks, and
    recently visited symbols.
-   Allow navigation to manifest components, resources, and referenced
    classes when reliable relationships exist.
-   Show empty states when an artifact category is genuinely absent.
-   Keep unknown or invalid package names visible in a safe fallback
    group.

## 4. Code viewer

Support: - syntax highlighting for supported languages; - line numbers
where meaningful; - horizontal scrolling for long lines; - text
selection and copy; - find within current document; - jump to
class/method/field by stable symbol identifier; - show method
descriptors and access flags in a details panel; - switch between
decompiled Java-like view and Smali for the same method; - indicate when
a document is incomplete, approximate, or unavailable.

Do not fabricate line numbers for formats that do not have stable line
metadata. For Smali, use instruction offsets when supported and label
them accurately.

## 5. Search system

Implement a search service with separate, explicit search scopes: -
class/package names; - method names and descriptors; - field names; -
string constants; - resource names and values; - manifest component
names; - decompiled text; - Smali text.

Search behavior: - case-sensitive and case-insensitive options; - exact,
prefix, and substring matching; - optional regular expressions with safe
execution limits; - filters by DEX, package, artifact type, and
visibility; - result counts and incremental loading; - cancellation and
progress for large projects; - recent searches.

Avoid running broad text scans on the main thread. Use an indexed search
strategy where feasible. Index only artifacts that belong to the active
project and invalidate/rebuild indexes when their content or provider
version changes.

## 6. Search results and navigation

Each result must show: - matched text; - class/file/package; - method or
resource context when available; - DEX origin where applicable; - a
reliable location reference.

Selecting a result must open the actual corresponding document and
navigate to the match. If a location cannot be resolved, open the
document without pretending to jump to an exact line.

Provide "no results," "indexing," "partial results," and "search failed"
states. Never show a fabricated result count.

## 7. Performance and accessibility

-   Virtualize long lists and large documents.
-   Debounce interactive search input.
-   Avoid retaining entire decompiled projects in UI state.
-   Cache only bounded, project-scoped data.
-   Support keyboard navigation when a hardware keyboard is present.
-   Provide accessible labels and adequate touch targets.
-   Keep controls usable in portrait and landscape.
-   Preserve scroll position and selected symbol when navigating back.

## 8. Persistence

Persist: - last opened project and document; - selected code
representation; - expanded package nodes where reasonable; -
bookmarks/favorites; - recent files and searches; - user display
preferences.

Do not persist transient search errors as successful results. Store
stable artifact IDs rather than fragile display names or list indexes.

## 9. Deliverables

1.  Responsive code explorer UI.
2.  Package/class/resource navigation backed by real project data.
3.  Code viewer for supported document types.
4.  Search indexing and query service.
5.  Search filters and result navigation.
6.  Bookmarks and recent history.
7.  Persistence and restoration.
8.  UI, repository, indexing, and navigation tests.

## 10. Acceptance criteria

-   The explorer displays only items discovered in the active APK
    project.
-   A user can browse packages, classes, methods, resources, and
    manifest-linked items.
-   Search results open the correct underlying document and location
    when metadata supports it.
-   Large projects do not freeze the UI or cause unbounded memory
    growth.
-   Switching Java-like and Smali representations retains the selected
    method when possible.
-   Empty, partial, unsupported, and failed states are visibly distinct.
-   Navigation state survives app recreation according to the
    persistence design.
-   All search counts and locations are based on real indexed data.

## 11. Out of scope

Do not implement the reconstructed UI renderer, actual target-app
execution, runtime instrumentation, code editing, or rebuilding. Those
belong to later parts.

## 12. Completion report

Report the navigation model, search strategy, index invalidation rules,
supported formats, performance measurements on test fixtures, test
results, and known limitations. Do not proceed to Part 07 until build,
tests, and user review are complete.

# APK Inspector Studio --- Part 11: Interactive Call Graph and Timeline

## 1. Mission

Create interactive visual tools for understanding relationships between
methods and the chronological sequence of genuine runtime events. The
graph must distinguish static call relationships from observed runtime
calls. The timeline must represent actual collected events and disclose
sampling or dropped data.

## 2. Two separate evidence layers

### Static call graph

Derived from DEX/code analysis. It represents possible call
relationships, not proof that a call occurred during a particular
session.

### Runtime call graph

Derived only from supported runtime events collected in Part 09. It
represents observed calls within the collection scope and may be
incomplete due to provider limitations, sampling, or dropped events.

Use separate labels, filters, and visual styles. Never merge the layers
without a visible evidence legend.

## 3. Static graph generation

-   Consume parsed DEX method and instruction metadata.
-   Resolve call sites to candidate method descriptors where possible.
-   Preserve unresolved/external calls as explicit external or unknown
    nodes.
-   Support multidex projects and overloaded methods.
-   Track edge provenance and resolution confidence.
-   Avoid claiming complete whole-program reachability when reflection,
    dynamic loading, native code, or unresolved dispatch is present.

Static graph node data should include stable symbol ID, descriptor,
display name, DEX origin, and analysis status. Edge data should include
call-site identity, target resolution, and evidence.

## 4. Runtime graph generation

-   Consume only actual runtime events from Part 09.
-   Use parent/child call relationships only when the provider supplies
    reliable correlation data.
-   If the provider supplies method events without parent-child
    correlation, show an event sequence or method activity view instead
    of inventing edges.
-   Mark sampled, missing, or dropped events.
-   Keep process/thread/session boundaries visible.
-   Support filtering by time range, event type, package/class/method,
    thread, and session.

## 5. Timeline

Create a chronological timeline with: - monotonic ordering where
available; - readable wall-clock display where available; - event
category and symbol; - duration when measured; - thread/process identity
when available; - sampling/drop indicators; - selected-event details.

Provide zoom, pan, time-range selection, search, category filters, and
jump-to-event. For large traces, use virtualization or aggregation and
load details on demand.

Do not fabricate event timestamps or interpolate missing events as if
observed. Any aggregation must be labelled and preserve access to
underlying records.

## 6. Graph interaction

Support: - pan and zoom; - select node/edge; - expand/collapse
neighborhood; - search and focus a symbol; - filter by package, DEX,
category, or evidence type; - show node/edge details; - open a selected
method in the code explorer; - filter the timeline by selected symbol; -
reset layout and fit-to-screen.

On phones, provide a usable full-screen graph view and a compact details
sheet. Do not force dense graph labels into a tiny split panel.

## 7. Graph layout and performance

-   Use a graph model independent of the rendering library.
-   Run layout calculations off the main thread where practical.
-   Support large graphs with neighborhood expansion and bounded
    rendering.
-   Avoid rendering every node in huge projects at once.
-   Preserve node identity across filtering and refresh.
-   Provide deterministic fallback layouts for tests.
-   Ensure touch targets and gestures do not conflict with parent
    scrolling.

## 8. Data integrity and provenance

Every node and edge must identify whether it is: - statically
inferred; - runtime observed; - unresolved; - aggregated; - sampled or
potentially incomplete.

A runtime graph must be linked to its originating session. A static
graph must be linked to the exact project artifact/version. Do not
combine data from different APK builds or sessions without an explicit
comparison mode.

## 9. Export

Where feasible, allow export of: - filtered event timeline; - graph data
in a documented machine-readable format; - an image or report snapshot.

Exports must include project/session identity, timestamp, filters,
evidence labels, and limitations. Do not export secrets or sensitive
captured data by default.

## 10. Testing

Test: - static graph with direct, virtual, interface, external, and
unresolved calls; - multidex and overloaded methods; - runtime graph
with correlated and uncorrelated events; - dropped/sampled event
indicators; - large graph performance; - timeline ordering and equal
timestamps; - filtering, navigation, and selection persistence; - graph
data from mismatched project/session rejection; - export provenance.

## 11. Deliverables

1.  Static call graph builder.
2.  Runtime graph/sequence builder using real event data.
3.  Interactive graph visualization.
4.  Runtime timeline and filtering.
5.  Code explorer and mapping integration.
6.  Evidence legend and incomplete-data indicators.
7.  Export capability with provenance.
8.  Performance and correctness tests.

## 12. Acceptance criteria

-   Static possible calls and runtime observed calls are visibly
    distinct.
-   No runtime edge is invented when parent-child evidence is
    unavailable.
-   Timeline order and event details come from stored runtime records.
-   Sampling and dropped data are disclosed.
-   Selecting a symbol navigates to the correct code document when
    mapping evidence permits.
-   Large projects remain navigable without unbounded memory use.
-   Exports preserve provenance and limitations.

## 13. Out of scope

Do not implement editing, live patching, rebuild, signing, or
deployment. Those belong to Parts 12--14.

## 14. Completion report

Report graph evidence types, supported event correlation, performance on
large fixtures, export formats, test results, and known limitations. Do
not proceed to Part 12 until user review and all build/test checks pass.

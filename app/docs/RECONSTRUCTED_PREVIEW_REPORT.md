# APK Inspector Studio — Part 07: Reconstructed Preview Engine Report

## 1. Safety & Mode Distinction Guarantees
- **Strictly Non-Executing Static Reconstruction**: `PreviewEngine`, `ScreenDiscoveryEngine`, `QualifierResourceResolver`, `SafePreviewAssetLoader`, and `LayoutIrCompiler` operate purely on extracted workspace XML/binary-XML, `resources.arsc` entries, static decompiled Java-like/Smali class text, and bounded image/vector files. No target APK bytecode, DEX classes, custom `View` classes, `Application` subclasses, or native `.so` libraries are ever loaded or executed.
- **Explicit Mode Separation (`Reconstructed Preview` vs. `Actual App Preview`)**:
  - `ReconstructedPreviewScreen` renders a persistent truthfulness banner (`preview_truthfulness_banner`) and an info dialog (`preview_mode_comparison_dialog`) explaining that the view is an approximate static reconstruction from layout XML and `resources.arsc`, distinct from **Actual App Preview** (Part 08).
  - `WorkspaceScreen` preserves `PreviewMode.ACTUAL` as unavailable (`Not Implemented`), while `PreviewMode.RECONSTRUCTED` displays discovered screen counts, the active `DevicePreviewProfile`, and a direct `Open Reconstructed Preview` launcher (`workspace_open_reconstructed_preview_button`).
- **Entry Points & Persistence**:
  - Accessible from `WorkspaceScreen`, `ProjectDetailScreen` (`detail_open_preview_button`), and `ExplorerCodePane` (`explorer_preview_layout_button` on layout XML documents) via `preview/{projectId}?documentId={documentId}`.
  - Bidirectional deep links jump directly from inspected IR nodes or inferred activity components back into `CodeExplorerScreen` (`explorer/{projectId}?documentId={documentId}`).
  - Per-project device profile, last selected screen/layout path, zoom scale, hierarchy bounds toggle, and diagnostics summary persist across restarts in Room (`ApkInspectorDatabase` v7, `preview_sessions` table with `MIGRATION_6_7` and cascade delete on `projects(id)`).

## 2. Screen Discovery & Evidence Attribution
- **`ScreenDiscoveryEngine`** discovers previewable screens from two complementary sources:
  1. **Manifest Activities Matched to Layouts (`MANIFEST_LINKED`)**: Scans `decoded_manifest.json` (or `AndroidManifest.xml`), matches each `<activity>` to decompiled class code via `setContentView(...)`, `R.layout.<name>`, or resolved `0x7f......` layout hex constants (`ScreenLinkConfidence.HIGH`, `STATIC_CODE_REFERENCE`), or falls back to naming-convention matching (`activity_<stem>`, `screen_<stem>`, `fragment_<stem>`) tagged explicitly as `ScreenLinkConfidence.INFERRED` (`INFERRED_RELATIONSHIP`). Launcher activities (`MAIN` + `LAUNCHER`) are prioritized first.
  2. **All `res/layout/*.xml` Files (`LAYOUT_XML_ONLY`)**: Indexes every layout XML (and qualifier variants) so unlinked screens, fragments, dialogs, and row item templates can be inspected directly.
- **Per-Property Evidence Provenance (`PreviewEvidenceSource`)**: Every IR node and resolved property binding records its provenance:
  - `DECODED_XML_LAYOUT`: Direct XML tag/attribute structure from decoded layout XML.
  - `RESOURCE_TABLE_VALUE`: Resolved string, color, dimension, style, or file path from `resources.arsc`.
  - `MANIFEST_METADATA`: Activity/component metadata from decoded `AndroidManifest.xml`.
  - `STATIC_CODE_REFERENCE`: Layout binding or target screen transition discovered statically in decompiled activity code.
  - `INFERRED_RELATIONSHIP`: Heuristic activity-to-layout naming match, style approximation, or inferred button navigation (`Inferred Interaction` card in `ElementInspectorPanel`).
  - `UNSUPPORTED_OR_UNKNOWN`: Missing resources, cyclic references, custom views, or non-executable framework views.

## 3. Qualifier-Aware Resolution (`resources.arsc` + `res/`)
- **`ResourceTableDecoder` & `QualifierResourceResolver`** parse `ResTable_config` qualifiers (screen width `sw<N>dp`, `w<N>dp`, `h<N>dp`, screen size `small`/`normal`/`large`/`xlarge`, orientation `port`/`land`, night mode `night`/`notnight`, density `ldpi`/`mdpi`/`hdpi`/`xhdpi`/`xxhdpi`/`xxxhdpi`/`nodpi`/`anydpi`, API level `v<N>`, and BCP-47/legacy locale tags) from `resources.arsc` and extracted `res/` paths.
- **Scoring & Cycle Safety**:
  - Filters out incompatible higher-API (`v<N>`) and mismatched `land`/`port` or conflicting locale qualifiers, then ranks candidates by specificity across `DevicePreviewProfile` (`COMPACT` 411x891dp, `MEDIUM` 700x840dp, `EXPANDED` 1024x768dp; `PORTRAIT`/`LANDSCAPE`; `MDPI`–`XXXHDPI`; `API 26`/`31`/`35`; selectable locale).
  - Resolves chained `@string/`, `@color/`, `@dimen/`, `@drawable/`, `@mipmap/`, `@style/`, `@android:...`, and `0x7f......` hex IDs with a recursion guard (depth cap 8 + visited-ID cycle detection) and falls back to explicit missing-resource markers (`PreviewAsset.Missing` + `MISSING_RESOURCE` diagnostic).

## 4. Supported Widgets, Containers & Drawables
- **Containers & Widgets (`LayoutIrCompiler` + `ReconstructedPreviewCanvas`)**:
  - Containers: `LinearLayout` (horizontal/vertical, gravity, weights), `FrameLayout`, `ConstraintLayout` (parsed `app:layout_constraint*` summary + proportional layout fallback), `RelativeLayout`, `ScrollView`, `HorizontalScrollView`, `CardView` / `MaterialCardView`, `Toolbar` / `MaterialToolbar`, `BottomNavigationView`, `AppBarLayout`, `CoordinatorLayout`, `<include>` (with cyclic-include guard), and `<merge>`.
  - Interactive & Content Widgets: `TextView`, `Button` / `MaterialButton`, `ImageView` / `ImageButton`, `EditText` / `TextInputEditText` / `TextInputLayout`, `CheckBox`, `Switch` / `SwitchCompat` / `MaterialSwitch`, `RadioButton`, `ProgressBar`, `SeekBar`, `RecyclerView` / `ListView` (renders static placeholder skeleton rows plus `tools:listitem` / layout hint if present), and `View` / `Space` dividers.
- **Safe Bounded Assets (`SafePreviewAssetLoader`)**:
  - **Raster (`BitmapFactory.Options`)**: Enforces 8 MB max file size, bounds-only decode pass (`inJustDecodeBounds = true`), power-of-2 subsampling (`inSampleSize`) capping decoded dimensions at `512px` per axis, `RGB_565` / `ARGB_8888` safety, and an `18 MB` per-render asset memory budget; rejects SVG/AVIF/corrupt streams cleanly.
  - **Shape & Layer XML**: Parses `<shape>` (rectangle, oval, line, ring; `<solid>`, `<gradient>`, `<corners>`, `<stroke>`), `<selector>` (picks default/enabled item), `<layer-list>`, and `<inset>` into safe Compose `PreviewAsset.Shape` / `PreviewAsset.Layered` primitives.
  - **Vector XML (`VectorPathParser`)**: Parses `<vector>` `viewportWidth`/`viewportHeight`, `tint`, and `<path>` commands (`M`, `L`, `H`, `V`, `C`, `S`, `Q`, `T`, `A`, `Z` relative & absolute) into `PreviewAsset.Vector` rendered on Compose `Canvas`.

## 5. Known Approximations & Unsupported Constructs
- **Fault Isolation**: Unknown third-party widgets (`com.*`), `WebView`, `ComposeView`, `SurfaceView`, `TextureView`, `MapView`, `<fragment>`, `FragmentContainerView`, and `ViewStub` render inside clearly bordered `UNSUPPORTED` placeholder boxes on the blueprint canvas while keeping sibling nodes intact, and record `UNSUPPORTED_WIDGET` diagnostics with quick jump-to-node links.
- **Malformed XML Recovery**: Syntax errors during `XmlPullParser` traversal are caught safely (`PARTIAL_MALFORMED_XML` / `MALFORMED_LAYOUT_XML`), preserving all already-parsed IR nodes and displaying the full decoded raw XML with line numbers in the Diagnostics/XML pane.
- **Approximations Explicitly Disclosed**:
  - `ConstraintLayout` chains, `Barrier`/`Guideline` flows, custom runtime themes (`?attr/...`), `RecyclerView` runtime adapter data, animations, and dynamic fragment transactions are approximated or flagged rather than executed.

## 6. Verification Results
- **Compilation**: `compile_applet` succeeded cleanly.
- **Unit & Robolectric UI Tests (`./gradlew :app:testDebugUnitTest`)**: **88 / 88 tests passed, 0 failures, 0 errors** across all suites, including:
  - `ApkInspectorDatabaseTest`: verified Room v7 schema, `PreviewSessionEntity` round-trip/cascade delete, and `MIGRATION_6_7` data preservation.
  - `QualifierResourceResolverTest`: verified locale/orientation/density/API matching, cyclic reference protection, missing-resource reporting, hex/framework color parsing, and `dp`/`px`/`sp` unit parsing.
  - `LayoutIrCompilerAndAssetTest`: verified manifest-to-layout discovery (`STATIC_CODE_REFERENCE` vs `INFERRED_RELATIONSHIP`), standalone `res/layout/*.xml` discovery, bounded PNG downsampling (`<= 512px`), `<shape>` and `<vector>` parsing, `<include>` inlining, `WebView`/custom-view isolation, and partial malformed XML recovery.
  - `ReconstructedPreviewUiTest`: verified wide (`960x720dp`) 3-pane rendering, live locale switching (`default` → `fr`), node selection, `Inferred Interaction` inspection, Code Explorer deep-linking, raw XML diagnostics, compact (`411x891dp`) bottom-tab navigation without nested scroll crashes, and `WorkspaceScreen` Reconstructed vs Actual Preview distinction.
  - All Parts 01–06 regression tests passed without regression.

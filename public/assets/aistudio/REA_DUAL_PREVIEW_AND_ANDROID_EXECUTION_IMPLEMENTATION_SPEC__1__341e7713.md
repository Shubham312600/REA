# REA — Dual Preview & Android Execution Implementation Specification

**Repository:** `Shubham312600/REA`  
**Scope:** Reconstructed Interactive Preview + Actual Android Execution  
**Target implementation environment:** Google AI Studio  
**Reviewed snapshot:** `main` — `23b0643462c9f20ffa239e3179485474124cec00`  
**Package version at snapshot:** `1.42.3`  
**Status:** Specification only. No repository changes are authorized.

## 0. Documentation-only instruction

This document is an implementation plan, not an implementation. Do not edit the repository merely because this document is supplied. When implementation is later requested, first fetch the latest branch and commit, inspect all current files, reconcile differences from this audit, and produce a file-impact plan. Do not assume paths or code remain unchanged.

The audit document `docs/audits/REA_CURRENT_BASELINE_AUDIT.md` records an older `1.32.1` / `versionCode 39` baseline, while the reviewed `package.json` snapshot is `1.42.3`. Reconcile version metadata against the live repository before any future version bump.

## 1. Objective

Deliver two distinct preview modes for every imported APK:

1. **Reconstructed Interactive Preview:** REA renders screens inferred from decoded manifest, layout XML, resources and static code evidence. Controls may be simulated locally.
2. **Actual Android Execution:** REA stages the original APK/split APKs, installs through Android PackageInstaller, verifies the installed package, and launches the real app using Android APIs.

These modes must never be confused. Reconstructed Preview is not the target APK executing. Actual Execution is not a WebView or HTML imitation.

### User journey

1. Import APK using the existing import workflow.
2. Validate and create/open the existing REA project.
3. Run the existing extraction, manifest, resource and decompilation pipeline.
4. Build a screen inventory with evidence and confidence.
5. Open Preview Lab.
6. Choose Reconstructed Preview or Run on Android.
7. Reconstructed Preview opens from local static artifacts and clearly identifies limitations.
8. Run on Android performs native capability checks, preflight, explicit confirmation, PackageInstaller installation, post-install verification and launch.
9. User can return to the reconstructed screen or inspect diagnostics and evidence.

## 2. Existing baseline and confirmed gaps

Verify every finding against the latest source before coding.

### 2.1 Reconstructed Preview

The audited `src/engines/previewEngine.ts` already includes:

- `DEFAULT_DEVICE_PROFILE` and form-factor presets.
- `discoverPreviewScreens()` for manifest Activities and decoded layout candidates.
- `compileLayoutToIr()` to compile XML into an intermediate representation.
- Basic `resolveResourceValue()` behavior.
- Unsupported-widget diagnostics.

Known limitations:

- Activity-to-layout discovery depends on static code text and filename heuristics.
- Fragment, Navigation Component, Compose and dynamic UI discovery are incomplete.
- Resource resolution uses a simplistic locale/default/first-candidate preference, not Android's full qualifier matching.
- Theme/style inheritance and attribute resolution are incomplete.
- Many Android layout parameters and widget behaviors are missing.
- WebView, ComposeView, SurfaceView, TextureView, MapView, fragment, FragmentContainerView and ViewStub are treated as unsupported or placeholders.
- Inferred button navigation is only a hint, not proof of a listener or destination.
- The renderer is a partial static renderer, not Android's view system.

Extend this engine and its renderer. Do not replace the entire preview architecture without evidence that the current one cannot be extended.

### 2.2 Actual Android Execution

The audited repository contains:

- `src/screens/ActualPreviewScreen.tsx`
- `src/core/installSessionStore.ts`
- `src/core/nativeStagingStore.ts`
- Native provider contracts and Capacitor provider under `src/core/providers/`
- `native/android/plugins/ReaPackageInstallerPlugin.kt`
- `scripts/inject-android-plugins.mjs`

Audit gaps:

- `ActualPreviewScreen.tsx` has a hard-coded disabled state on the `Strategy A: OS Install` action.
- `ReaPackageInstallerPlugin.kt` commits a PackageInstaller session and broadcasts an install-status action.
- The receiver is not injected into the generated Android manifest by the plugin injection script.
- A complete preflight → confirmation → pending Android approval → install result → PackageManager verification → launch lifecycle is incomplete.
- Physical-device testing was not completed in the audited environment.

Do not merely enable the disabled button. Complete and test the full install lifecycle first.

### 2.3 Related engineering risks

The baseline audit also notes:

- Native capability reporting contains hard-coded assumptions and lacks independent plugin health checks.
- SAF intake returns a URI and metadata, but streaming staging with hash verification and atomic rename is incomplete.
- Runtime Monitor can label REA self-test/demo data as observed runtime evidence.
- An authenticated companion-agent protocol does not exist.
- Large/hostile-file processing needs more worker offloading and unified parser limits.
- CI uses a frozen Bun lockfile while the Android workflow uses `npm install` without a package-lock; reconcile deliberately if this blocks repeatable builds.
- Physical-device acceptance remains not tested.
- Host rebuild service is not deployed; neither preview mode may depend on it.

## 3. Architecture and safety boundaries

### 3.1 Mode separation

| Concern | Reconstructed Preview | Actual Android Execution |
|---|---|---|
| Runs target APK code | No | Yes, after Android installs it |
| Renderer | REA's IR renderer | Android OS and target app |
| Source | Decoded/static artifacts | Original APK/split set |
| Interaction | Local simulation only | Real app behavior |
| Target app permissions | Never granted by preview | Android permission system |
| Runtime evidence | Static/simulated | Only genuinely collected device evidence |
| Screenshot | REA-rendered image | Device capture only with explicit authorization |

Use an explicit mode field. Do not use one ambiguous `isRunning` boolean for both modes.

### 3.2 Browser/native boundary

- React/Vite remains the primary UI.
- Capacitor plugins are the only route to privileged Android functionality.
- Browser/PWA mode must report actual execution unavailable.
- Preserve strict origin allowlisting, lifecycle-bound session tokens, command allowlisting and payload limits in `src/core/nativeBridge.ts`.
- Imported XML, HTML, SVG, strings, manifest labels and decompiled code are untrusted data. Render them as text/data, never executable markup.
- Never load imported APK WebView content inside REA's privileged WebView.
- Never execute imported DEX, native libraries or scripts inside the REA process.
- No arbitrary shell, root, reflection, filesystem or intent bridge.

## 4. Preview Lab UI

### 4.1 Entry point

Provide one Preview Lab entry associated with the active APK project. Show:

- Project/APK name and package name.
- Analysis readiness: manifest, layouts, resources, code references.
- **Reconstructed Preview** card: “Explore screens built from decoded APK resources. Some controls and navigation are simulated.”
- **Run on Android** card: “Install and launch the original APK using Android. Requires native Android support and user approval.”
- Native capability state.
- Warnings for split APKs, unsupported formats, invalid files or install constraints.

Never show READY unless prerequisites passed.

### 4.2 Reconstructed Preview screen

Provide:

- Top bar with project, screen and persistent `RECONSTRUCTED · SIMULATED` label.
- Device-frame preview canvas.
- Screen navigator for Activities, Fragments, Compose candidates and layout-only files.
- Device profile controls: phone/foldable/tablet, dimensions, orientation, density, API level, locale, light/dark mode.
- View-tree inspector with ID, class, source XML, attributes, resolved values and evidence.
- Interaction tools: select, simulated tap, text entry, scroll, reset.
- Raw XML/resource/source tabs.
- Unsupported-content panel with reason and evidence.

On small screens, use collapsible panels or bottom sheets rather than shrinking the preview canvas to unusable dimensions.

### 4.3 Actual Execution screen

Show:

- Native capability probe.
- APK identity, package/version, SDK levels, signer summary, APK/split count and hashes.
- Preflight checklist.
- Install button only after preflight passes.
- Explicit confirmation explaining Android will install the selected package.
- Session progress and pending-approval state.
- Post-install verification result.
- Launch button only after verification.
- Clear failure details and safe retry path.
- Link back to Reconstructed Preview.

Do not use the reconstructed device frame to imply the real app is running.

## 5. Reconstructed Preview engineering

### 5.1 Typed evidence model

Extend the canonical models in `src/core/models.ts` or the current canonical location after inspection. Avoid duplicate type systems.

Each discovered screen should contain:

- Stable ID and title.
- Component class/name when known.
- One or more layout paths.
- Kind: `ACTIVITY`, `FRAGMENT`, `COMPOSE_DESTINATION`, `DIALOG`, `LAYOUT_ONLY`, `UNKNOWN`.
- Discovery method.
- Evidence list.
- Confidence: `HIGH`, `MEDIUM`, `LOW`.
- Qualifiers.
- Unsupported/runtime-dependent features.
- Optional parent/navigation relationship.
- Compilation status.

Each preview node should contain:

- Stable node ID and parent ID.
- Original Android class/tag and resource ID.
- Original attributes and resolved properties.
- Child nodes.
- Evidence origin per resolved property.
- Renderer component.
- Optional safe interaction descriptor.
- Unsupported reason and diagnostic IDs.

Evidence origins should include:

- `DECODED_LAYOUT_XML`
- `MANIFEST`
- `RESOURCE_TABLE`
- `DECODED_RESOURCE_FILE`
- `STATIC_CODE_REFERENCE`
- `NAVIGATION_GRAPH`
- `COMPOSE_STATIC_METADATA`
- `INFERRED_RELATIONSHIP`
- `USER_OVERRIDE`
- `SYNTHETIC_PLACEHOLDER`

A filename heuristic must never be presented as an explicit code reference.

### 5.2 Screen discovery

Implement in confidence order:

1. Manifest launcher Activity and all declared Activities.
2. Explicit `setContentView(R.layout...)` references from decoded Smali/decompiled code.
3. Statically identifiable Fragment transactions/references.
4. Navigation graph destinations and layout references.
5. Data Binding/View Binding generated references where available.
6. Compose entry-point candidates, clearly marked as static metadata only.
7. Unlinked layout XML as `LAYOUT_ONLY`.
8. Naming heuristics as low-confidence fallback.

Requirements:

- Handle obfuscated/nested class names.
- Support multiple layouts per Activity and shared layouts.
- Preserve ambiguous matches rather than silently choosing one.
- Do not assume `activity_<name>.xml` proves a relationship.
- Record why each candidate was discovered.
- Index paths/classes/resource IDs once; avoid repeated full scans for large APKs.
- Make discovery deterministic and unit-testable.

### 5.3 Resource resolver

Centralize Android resource resolution. Support progressively:

- `@string`, `@color`, `@dimen`, `@drawable`, `@mipmap`, `@font`, `@style`, `@layout`, `@menu`, `@anim`, `@bool`, `@integer`, `@array`, `@plurals`.
- `@+id` and ID references.
- Hex resource IDs mapped through the resource table.
- Theme attributes such as `?attr/...`.
- Framework references such as `@android:color/...`.
- Alias chains and cycle detection.
- Locale, density, night mode, orientation, screen size and API qualifiers.
- Explicit fallback diagnostics when no exact match exists.

Implement Android-like best-match qualifier selection rather than “first candidate wins.” Record the selected candidate and why alternatives were not selected. Unsupported qualifiers must be surfaced.

### 5.4 Layout compiler and renderer

Keep the compiler → intermediate representation → renderer architecture.

Common layouts to support:

- `LinearLayout`
- `FrameLayout`
- `RelativeLayout` (documented subset)
- `ConstraintLayout` (common constraints first; unsupported constraints diagnosed)
- `ScrollView`, `NestedScrollView`, `HorizontalScrollView`
- `TableLayout`, `TableRow`, `GridLayout`
- `CardView` and supported Material card subset
- `CoordinatorLayout` basic structure
- `DrawerLayout` static representation

Common widgets:

- `TextView`, `EditText`, `Button`, `ImageButton`, `ImageView`
- `CheckBox`, `RadioButton`, `RadioGroup`
- `Switch`, `SwitchCompat`
- `ProgressBar`, `SeekBar`, `RatingBar`, `Spinner`
- Supported Material progress indicators
- `RecyclerView` using only decoded/static children when available
- `ViewPager`, `TabLayout`
- `Toolbar`, `MaterialToolbar`, `FloatingActionButton`
- `Chip`, `ChipGroup`, `Divider`
- `WebView`, `MapView`, video/camera/SurfaceView/TextureView as inert placeholders

For each renderer:

- Convert dp/sp using selected profile.
- Support implemented width/height, weight, gravity, padding, margin, orientation, visibility and enabled state.
- Support basic text size/color/weight, background, radius and elevation where resolvable.
- Treat imported strings as text, not HTML.
- Preserve unknown attributes for inspection.
- Never silently drop an unsupported tag or property.

### 5.5 Drawables and images

Implement progressively:

1. Raster PNG/JPEG/WebP with safe decode limits.
2. Vector drawable subset: path, fill, stroke, viewport.
3. Shape drawable subset: solid, gradient, stroke, corners, padding.
4. Layer-list and selector subset.
5. Nine-patch with an explicitly documented approximation if exact rendering is unavailable.
6. Adaptive icon foreground/background layers, without claiming exact launcher-mask parity.

Enforce pixel/dimension/decoded-memory limits. Use workers where practical and cache by content hash plus profile.

### 5.6 Themes and typography

Support:

- Style parent inheritance.
- Theme attribute resolution.
- Basic Material/AppCompat color mapping.
- Text appearance subset.
- Font resources and safe fallback.
- Background/shape references.
- Light/dark theme selection.
- Statically represented state colors.

If theme resolution fails, use a neutral fallback and show a warning. Never invent the original appearance.

### 5.7 Safe interaction simulation

Build a separate deterministic simulation layer. It must never call target APK code.

Support:

- Button tap visual feedback and a “simulated tap” event.
- Text input stored only in preview state.
- Checkbox/radio/switch toggles.
- Spinner selection from decoded/static options.
- SeekBar local value.
- Scroll containers.
- Tabs where static content is known.
- RecyclerView scrolling over known static items.
- Dialog/menu display only when statically known or clearly labelled generic simulation.
- Navigation only when a static destination mapping exists or the user creates a preview link.

Every event must include timestamp, screen/node ID, action, result, evidence origin and `isSimulated: true`. If no listener/destination is known, show “No static navigation evidence found.” Do not guess. Provide Reset Preview State.

### 5.8 Compose and dynamic screens

Do not claim full Jetpack Compose reconstruction.

- Detect likely Compose entry points and metadata.
- Show a Compose candidate with available static evidence.
- Display “Runtime rendering unavailable in reconstructed mode.”
- Offer Actual Android Execution as the route to genuine rendering.
- Never execute DEX or invoke composable functions.

For custom views, server-driven UI and runtime-generated content, show a placeholder and explain what evidence is missing.

### 5.9 Cache and invalidation

Cache compiled IR by project ID, APK hash, layout/resource hash, device profile and renderer schema version.

Invalidate on APK replacement, decoded artifact changes, profile changes and renderer schema changes. Never reuse preview output across projects due to reused resource/node IDs.

## 6. Actual Android Execution engineering

### 6.1 Platform availability

Actual execution is available only in a compatible native Android build with registered, health-checked plugins. Browser/PWA mode must show “Android native execution is unavailable in this environment.” Never fake installation success.

Use Android PackageInstaller and PackageManager. Do not use shell, root, accessibility automation or arbitrary intent launching.

### 6.2 Independent native capability probes

Replace hard-coded assumptions with independent probes. Capability states:

- `AVAILABLE`
- `UNAVAILABLE`
- `NOT_REGISTERED`
- `PERMISSION_REQUIRED`
- `TEMPORARILY_UNAVAILABLE`
- `ERROR`
- `NOT_TESTED`

Probe plugin registration, native API compatibility, PackageInstaller, PackageManager query/launch, SAF staging, receiver registration and foreground Activity availability. Every probe needs a timeout and structured result. One plugin failure must not crash the app or disable unrelated capabilities.

### 6.3 SAF staging and integrity

Use Android Storage Access Framework for file selection and staging.

Pipeline:

1. User selects APK or split APKs.
2. Validate URI scheme and granted read access.
3. Stream to REA-controlled app-private staging.
4. Enforce per-file and total split-set limits.
5. Calculate SHA-256 while streaming.
6. Write temporary file, flush/fsync where supported, then atomically rename.
7. Re-read/verify hash and byte length.
8. Persist project-scoped staging metadata.
9. Handle revoked grants, moved/deleted documents, removable storage removal and low storage.

Do not load entire APK bytes into JavaScript memory. Do not trust extension or MIME type alone. Do not accept arbitrary filesystem paths from JavaScript.

### 6.4 Preflight

Before creating a PackageInstaller session, inspect and display:

- Readability and non-empty file.
- Package name, version name/code.
- minSdk and targetSdk.
- Signing certificate digest.
- APK/split count.
- Split package/version/signer consistency.
- Required split presence where detectable.
- Device SDK and ABI compatibility where detectable.
- Available storage estimate.
- Existing installed package identity/version/signature when queryable.
- Downgrade/signature mismatch risks.
- Unsupported or invalid format.

Outcomes: `PASS`, `PASS_WITH_WARNINGS`, `BLOCKED`, `UNKNOWN`.

Blocking conditions prevent session creation. Warnings must be shown before confirmation. Never bypass Android verification, signature checks, downgrade policy, unknown-source restrictions or user confirmation.

### 6.5 Typed install state machine

Use one state machine:

- `IDLE`
- `VALIDATING_INPUT`
- `STAGING_FILES`
- `PREFLIGHT_RUNNING`
- `PREFLIGHT_BLOCKED`
- `READY_FOR_USER_CONFIRMATION`
- `CREATING_SESSION`
- `WRITING_SESSION`
- `COMMITTING_SESSION`
- `AWAITING_ANDROID_USER_ACTION`
- `INSTALL_SUCCEEDED_UNVERIFIED`
- `VERIFYING_INSTALLED_PACKAGE`
- `INSTALLED`
- `INSTALL_FAILED`
- `INSTALL_CANCELLED`
- `SESSION_EXPIRED`
- `NATIVE_UNAVAILABLE`

Persist session ID, project ID, package identity, file hashes, state and timestamps. Do not persist credentials or signing private keys.

PackageInstaller callback is a signal, not final proof. After callback success, query PackageManager and verify package name, version and signing identity. Only then set `INSTALLED`.

On process restart, reconcile persisted sessions with PackageInstaller and PackageManager. Expire stale sessions safely. Prevent duplicate taps from creating duplicate sessions. Support cancellation/abandon only when valid. Never call an approval-pending install “installed.”

### 6.6 Receiver and generated manifest

Fix the audited receiver gap:

- Inspect generated manifest after `npx cap sync android` and plugin injection.
- Register `ReaPackageInstallerReceiver` with minimum required exported/permission attributes.
- Validate callback/session identity.
- Prevent spoofed broadcasts from other apps.
- Use correct PendingIntent mutability for supported API levels.
- Handle receiver callback when REA process is dead.
- Make injection deterministic and idempotent in `scripts/inject-android-plugins.mjs`.
- Add generated-manifest verification tests so clean CI builds catch a missing receiver.

Do not make a manual edit to a generated manifest the only fix. The generation/injection source must reproduce it.

### 6.7 Android confirmation

When Android requires user action:

- Surface a pending-confirmation state.
- Launch only the confirmation Intent associated with the current PackageInstaller session.
- Require a valid host Activity lifecycle state.
- If the Intent is no longer cached after process death, recover through supported APIs or show a safe retry path.
- Do not fabricate approval.
- Never imitate or overlay Android system confirmation UI.

### 6.8 Post-install verification

After Android reports success:

1. Query installed package.
2. Confirm exact package name.
3. Read version where permitted.
4. Compare signing identity where available.
5. Confirm launchability.
6. Record verification time and evidence origin.
7. Expose Launch only after verification.

If verification cannot finish, remain `INSTALL_SUCCEEDED_UNVERIFIED`; do not claim the package is ready.

### 6.9 Launch

Expose a narrow native operation such as `launchInstalledPackage(packageName)`.

- Accept only the package name verified for the current project/session.
- Resolve launcher Activity through PackageManager.
- Use an explicit launch intent.
- Reject arbitrary components and arbitrary extras from the web layer.
- Recheck package installation.
- Handle missing launcher Activity, disabled app, removed app and ActivityNotFoundException.
- Record only the launch request/result that REA can actually observe.
- A successful launch request is not proof the app rendered correctly or completed any action.
- Launch must be directly user initiated.

### 6.10 Installed app management (P1)

A later extension may list apps installed through REA's test workflow, show project/session association, launch verified apps, open Android app details and request uninstall through system UI. Never silently uninstall. Prefer scoped `<queries>` over broad package visibility; do not add `QUERY_ALL_PACKAGES` without a separately reviewed policy-compliant requirement.

## 7. Runtime evidence integrity

Correct the audit-identified Runtime Monitor issue before connecting execution data.

Use origins:

- `DEVICE_COMPANION`
- `IMPORTED_LOG`
- `STATIC_ANALYSIS`
- `REA_SELF_TEST`
- `SYNTHETIC_FIXTURE`
- `USER_REPORTED`

Each event needs origin, observed time, source session, project ID, confidence, simulated flag, collection method and limitations.

Rules:

- Static analysis is not runtime-observed.
- Reconstructed interactions are `REA_SELF_TEST` or `SYNTHETIC_FIXTURE`, with `isSimulated: true`.
- PackageInstaller state proves install progress, not app behavior.
- Launch request success does not prove successful rendering.
- Imported logcat is `IMPORTED_LOG`, not live telemetry.
- Live telemetry requires a separately designed authenticated, user-authorized companion protocol. Do not invent it as part of basic install/launch.

## 8. Security and privacy requirements

Mandatory:

1. Treat APK contents as hostile.
2. Keep imported XML/HTML/SVG/text inert.
3. Never execute DEX, dynamic code, shell, root or arbitrary intents.
4. Preserve strict native bridge origin/session/command validation.
5. Request least-privilege Android permissions only.
6. Do not request `MANAGE_EXTERNAL_STORAGE`, `QUERY_ALL_PACKAGES`, accessibility service, usage access or root for this feature.
7. Keep confirmation in Android system UI.
8. Validate package names/session IDs natively.
9. Enforce file-size, archive-entry, decompression-ratio, image-dimension and parser-depth limits.
10. Stream large files.
11. Redact sensitive data from logs.
12. Never log signing material or credentials.
13. Store staged files in app-private storage and clean abandoned data.
14. Bind install sessions to project and APK hashes.
15. Never use preview HTML as an execution surface.
16. External links from imported content require explicit safe user action and must not inherit native bridge privileges.

## 9. Performance and recovery

- Offload expensive XML/resource indexing and compilation to workers where practical.
- Keep UI responsive for large APKs.
- Support cancellation/progress for analysis and staging.
- Bound caches and key them by content hash.
- Avoid repeated full scans of decoded classes.
- Lazy-render long trees and large screen inventories.
- Limit image decoding and use thumbnails.
- Bound recursion and parser work.
- Recover install state after process death.
- Block duplicate install submissions.
- Preserve project data if preview compilation fails.
- Preview failure must not corrupt APK/decompilation workspace.

## 10. Diagnostics

Use stable error codes and plain-language recovery messages.

### Reconstructed Preview
- `PREVIEW_NO_LAYOUTS`
- `PREVIEW_NO_MANIFEST`
- `PREVIEW_MALFORMED_XML`
- `PREVIEW_RESOURCE_MISSING`
- `PREVIEW_RESOURCE_CYCLE`
- `PREVIEW_UNSUPPORTED_WIDGET`
- `PREVIEW_COMPOSE_RUNTIME_REQUIRED`
- `PREVIEW_DYNAMIC_CONTENT_UNKNOWN`
- `PREVIEW_RENDERER_ERROR`
- `PREVIEW_PROFILE_UNSUPPORTED`
- `PREVIEW_CACHE_INVALIDATED`

### Actual Android Execution
- `NATIVE_EXECUTION_UNAVAILABLE`
- `NATIVE_PLUGIN_NOT_REGISTERED`
- `NATIVE_CAPABILITY_TIMEOUT`
- `APK_STAGING_FAILED`
- `APK_HASH_MISMATCH`
- `APK_TOO_LARGE`
- `APK_INVALID_PACKAGE`
- `APK_SPLIT_SET_INVALID`
- `APK_SIGNATURE_MISMATCH`
- `APK_SDK_INCOMPATIBLE`
- `APK_ABI_INCOMPATIBLE`
- `INSTALL_STORAGE_INSUFFICIENT`
- `INSTALL_SESSION_CREATE_FAILED`
- `INSTALL_SESSION_WRITE_FAILED`
- `INSTALL_USER_ACTION_REQUIRED`
- `INSTALL_USER_CANCELLED`
- `INSTALL_FAILED`
- `INSTALL_SESSION_EXPIRED`
- `INSTALL_VERIFICATION_FAILED`
- `INSTALLED_PACKAGE_NOT_FOUND`
- `LAUNCH_ACTIVITY_NOT_FOUND`
- `LAUNCH_FAILED`

Each diagnostic should include stable code, safe message, redacted technical detail, retryability, project/session ID, evidence origin and suggested recovery. Do not make raw stack traces the primary UI message.

## 11. Testing strategy

### 11.1 Reconstructed Preview unit tests

Test:

- Manifest Activity discovery.
- Explicit layout references and obfuscated classes.
- Multiple layouts per Activity and shared layouts.
- Fragment/navigation references.
- Layout-only candidates.
- Confidence/evidence correctness.
- Resource aliases/cycles and qualifier selection.
- Missing resources.
- Theme/style inheritance.
- dp/sp conversion.
- Common layout behavior.
- Widget rendering and unsupported fallbacks.
- Vector/shape drawable parsing.
- HTML/script-like strings rendered only as text.
- Local simulated switch/checkbox/text input state.
- Navigation only when evidence exists.
- Simulated interaction evidence.
- Cache keys/invalidation.
- Deep/malformed XML and resource limits.

### 11.2 Actual Execution unit tests

Test:

- Capability states/timeouts.
- SAF streaming and SHA-256.
- Atomic staging.
- Revoked URI.
- Split identity consistency.
- Preflight results.
- State-machine transition validity.
- Duplicate install prevention.
- Session persistence/recovery/expiry.
- Callback validation.
- Pending confirmation recovery.
- Post-install verification.
- Launch package validation.
- No launcher Activity.
- Browser provider unavailable.
- Error mapping/redaction.

Mocks are permitted in unit tests only and must be labelled as test data. They must never appear as a real Android install in production UI.

### 11.3 Android instrumentation/device tests

At minimum, test on one supported emulator and one physical Android device:

1. Install a harmless authorized test APK.
2. Approve Android confirmation.
3. Verify package and signer.
4. Launch test app.
5. Return to REA and reconcile state.
6. Cancel at system confirmation.
7. Test incompatible minSdk.
8. Test corrupt APK.
9. Test mismatched split set.
10. Safely simulate low storage if feasible.
11. Kill REA during pending install and relaunch.
12. Reconcile after process death.
13. Test package without launcher Activity.
14. Test duplicate taps/retries.
15. Confirm browser-only mode disables native execution honestly.

Use only benign test APKs the tester is authorized to install.

### 11.4 Regression commands

Run the actual repository scripts, including:

- `npm run typecheck`
- `npm run test`
- `npm run build`
- Clean Android generation and plugin injection.
- Generated-manifest verification.
- Android Gradle debug/release build in CI.
- Instrumentation/device tests.

All existing tests must continue passing. Do not delete or weaken tests to make the new work pass. Resolve the Bun/npm lockfile inconsistency deliberately if it blocks repeatable builds; do not casually regenerate/delete lockfiles.

## 12. Implementation phases and exit gates

### Phase 0 — Fresh baseline
Fetch latest main, record commit/version/app ID, inspect current preview/native architecture and tests, reconcile stale audit metadata, produce file-impact list. No code changes.

**Exit:** accurate baseline and implementation map.

### Phase 1 — Preview contracts and evidence
Define typed screen/node/diagnostic/interaction/evidence models; deterministic discovery metadata; tests for confidence and provenance.

**Exit:** no inferred data is presented as confirmed.

### Phase 2 — Reconstructed Preview quality
Improve discovery, resource qualifier selection, IR, common widgets/layouts, drawable/theme support, placeholders, diagnostics, profiles and cache invalidation.

**Exit:** representative fixtures render; unsupported content is explicitly identified.

### Phase 3 — Interactive simulation
Implement local-only controls, simulated taps/text/toggles/scroll/navigation, interaction log and reset.

**Exit:** no target code runs; every event is labelled simulated.

### Phase 4 — Native capability and staging
Implement independent health checks, SAF streaming/hash/atomic staging, split validation and cleanup/recovery.

**Exit:** device tests prove staged hashes match selected files; no arbitrary path bridge.

### Phase 5 — PackageInstaller lifecycle
Fix receiver/manifest injection, typed state machine, preflight, confirmation, pending action, persistence/recovery and PackageManager verification.

**Exit:** install is never reported before verification.

### Phase 6 — Real launch
Add narrow verified-package launch, launcher resolution and error handling; record honest launch evidence.

**Exit:** benign test APK launches on emulator and physical device.

### Phase 7 — Evidence and polish
Fix Runtime Monitor provenance, separate static/simulated/imported/device evidence, improve errors, accessibility, mobile UI and performance.

**Exit:** no synthetic data appears as observed runtime evidence.

### Phase 8 — Release readiness
Run web/native tests, permission and bridge review, repeatable clean build, device tests, release checklist and delivery report.

**Exit:** all P0 acceptance criteria pass; untested capabilities remain `NOT_TESTED` or `BLOCKED`.

## 13. Acceptance checklist

### Reconstructed Preview
- [ ] Preview Lab opens for an imported APK.
- [ ] Activities/layout candidates display confidence and evidence.
- [ ] Explicit references are distinguished from heuristics.
- [ ] Common layouts/widgets render.
- [ ] Resource qualifier selection is deterministic and diagnosed.
- [ ] Unsupported custom/runtime widgets show reasons.
- [ ] Compose/dynamic screens are not falsely claimed as reconstructed.
- [ ] Device profile/orientation/locale/night mode can be changed.
- [ ] Simulated controls work locally.
- [ ] Navigation follows only evidenced/user-created preview links.
- [ ] Simulated events are clearly marked.
- [ ] Reset restores initial state.
- [ ] Imported content cannot execute scripts or access native bridge.
- [ ] Large/malformed input does not crash/hang REA.

### Actual Android Execution
- [ ] Browser mode reports native execution unavailable.
- [ ] Native plugin health is independently probed.
- [ ] SAF staging streams and verifies hashes.
- [ ] Split APK set is validated.
- [ ] Preflight blocks invalid/incompatible inputs.
- [ ] Install requires explicit user action.
- [ ] Android confirmation is shown when required.
- [ ] Receiver is present in clean generated builds.
- [ ] Session survives process restart/reconciliation.
- [ ] PackageManager verification precedes `INSTALLED`.
- [ ] Launch only applies to verified package.
- [ ] Launch uses narrow validated native operation.
- [ ] Cancellation/failure states are accurate.
- [ ] No shell/root/accessibility workaround is used.
- [ ] No arbitrary package/component/intent execution is exposed.
- [ ] Emulator and physical-device test evidence exists.

### Evidence/release
- [ ] Static, simulated, imported and device-observed evidence are distinct.
- [ ] Runtime Monitor never labels synthetic events observed.
- [ ] Existing tests pass.
- [ ] Clean Android generation/plugin injection is repeatable.
- [ ] Native capability is not READY without device evidence.
- [ ] Version metadata is synchronized only if a version bump is approved.
- [ ] No signing secrets are committed or printed.
- [ ] Delivery report separates tested and untested behavior.

## 14. Required fixture APKs

Create or obtain small, benign, authorized fixtures. Do not bundle proprietary third-party APKs.

Recommended fixtures:
- Single-Activity XML app.
- Multi-Activity app with explicit layout references.
- Fragment + Navigation Component app.
- RecyclerView app with static sample rows.
- Material widget app.
- Vector drawable/theme-heavy app.
- Matching split APK set.
- Deliberately mismatched split set.
- Compose app for honest runtime-required messaging.
- Custom View/WebView app for safe placeholders.
- App without launcher Activity.
- Corrupt APK.

Record fixture source/license, metadata and expected hashes.

## 15. Likely file impact

Verify exact paths and current abstractions before editing. Likely areas:

### Web
- `src/engines/previewEngine.ts`
- Existing renderer/components used by `ReconstructedPreviewScreen.tsx`
- `src/screens/ReconstructedPreviewScreen.tsx`
- `src/screens/ActualPreviewScreen.tsx`
- `src/core/models.ts`
- `src/core/capabilities.ts`
- `src/core/nativeBridge.ts`
- `src/core/providers/providerContracts.ts`
- `src/core/providers/capacitorAndroidProvider.ts`
- `src/core/installSessionStore.ts`
- `src/core/nativeStagingStore.ts`
- Runtime Monitor/evidence models
- Related engine tests

### Android/native generation
- `native/android/plugins/ReaPackageInstallerPlugin.kt`
- Existing receiver source (verify exact path/name)
- SAF/document picker/workspace plugin sources
- `scripts/inject-android-plugins.mjs`
- Generated-manifest verification tests/scripts

### Docs/CI
- `docs/ARCHITECTURE.md`
- `docs/SECURITY_MODEL.md`
- `docs/RELEASE_CHECKLIST.md`
- `docs/device-tests/`
- CI only where required for repeatable tests/builds

Do not create duplicate files if equivalent modules already exist. Do not assume every listed path exists in the live branch.

## 16. Explicitly out of scope

Unless separately approved, do not implement:

- Full Android emulator/virtual device inside REA.
- APK bytecode execution inside REA WebView.
- Unrelated decompiler redesign.
- Bypassing Android installation restrictions.
- Root-only installation or privileged package-manager behavior.
- Accessibility automation of the target app.
- Hidden/background installation.
- Unapproved screen capture or surveillance.
- Remote rebuild backend.
- Companion-agent telemetry protocol.
- Automated interaction with third-party apps.
- Unrelated app-wide UI redesign.
- Version bump solely to make the feature appear newer.

**Boundary:** Actual Android execution means installation and launch on the user's Android device. It does not mean embedding a full emulator inside REA. An in-app virtual Android device is a separate major architecture project requiring its own runtime, licensing, performance and security assessment.

## 17. Required delivery report

When implementation is eventually requested and completed, report:

1. Repository URL, branch and exact before/after commit SHA.
2. Package version, Android versionCode and app ID before/after.
3. Created/modified/deleted files and purpose.
4. Reconstructed Preview capabilities.
5. Actual install/launch capabilities.
6. Native bridge and permission changes.
7. Exact test commands and pass/fail counts.
8. Android build results.
9. Emulator test results.
10. Physical-device test results and Android version/device class.
11. Screenshots/logs only if genuinely captured.
12. Known limitations and untested cases.
13. Security review findings.
14. Acceptance checklist with `PASS`, `FAIL`, `NOT_TESTED` or `BLOCKED`.

Never report fully working if only browser tests passed. Never report install/launch if it was not tested on Android.

---

## Final instruction

Build both modes as one coherent Preview Lab experience while strictly separating static reconstruction from actual Android execution. Reuse the current REA architecture and native bridge. Prioritize correctness, evidence provenance, consent, security and recoverability over feature count.

**This document alone does not authorize repository edits. Implementation begins only after the user explicitly requests it.**

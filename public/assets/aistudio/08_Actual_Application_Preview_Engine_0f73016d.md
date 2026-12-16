# APK Inspector Studio --- Part 08: Actual Application Preview Engine

## 1. Mission

Implement a safe, truthful way to launch and observe the selected target
APK as an actual Android application, separate from the reconstructed
renderer.

This is a high-risk compatibility feature. Android does not generally
allow an arbitrary third-party APK to be embedded as a normal Compose
child view inside another app. Do not promise universal in-app
embedding. Use supported Android launch/install flows and, where
available and explicitly configured, a compatible isolated virtual
Android environment.

## 2. Non-negotiable distinctions

The workspace must show separate modes: - **Actual App Preview**: the
target APK is installed/launched by Android or a supported isolated
environment. - **Reconstructed Preview**: the inspector renders a
best-effort representation from APK artifacts.

Only report actual runtime state when it is observed from a real
supported execution session. Never create fake taps, screenshots,
process states, lifecycle events, network activity, or logs.

## 3. Execution strategies

Design an adapter-based strategy selection:

### Strategy A --- Android package installation and launch

-   Validate package identity, SDK requirements, ABI requirements,
    signing information, and install compatibility.
-   Ask the user before installing or updating a target package.
-   Use Android-supported package installation mechanisms and system
    confirmation flows where required.
-   Launch the target using supported package/intent APIs.
-   Keep the inspector's UI and project data intact when the user
    switches apps and returns.
-   Provide a clear route back to the inspector.

This strategy launches the app as a separate application. It is not a
split-screen embedding guarantee.

### Strategy B --- Isolated virtual Android environment

-   Treat this as an optional provider adapter, not a required
    dependency.
-   Check whether the environment is installed, licensed, compatible,
    and available on the device.
-   Verify Android version, ABI, graphics support, storage, and target
    APK compatibility.
-   Explain isolation boundaries and limitations to the user.
-   Do not silently fall back to a less isolated mode.

### Strategy C --- Unsupported device or APK

If neither strategy is supported, show a clear reason and preserve
access to Reconstructed Preview and static inspection. Do not pretend
the APK launched.

## 4. Pre-launch compatibility report

Before launch, provide a report covering where detectable: - package
name and version; - min/target SDK; - requested permissions; -
ABI/native library requirements; - signing certificate digest; - split
APK requirements; - installation/update conflict risks; - device/API
compatibility warnings; - storage and runtime prerequisites.

Unknown values must be marked unknown, not guessed. For split packages,
require a complete compatible set where needed; do not treat a lone base
APK as a complete install set when splits are mandatory.

## 5. User consent and installation safety

-   Never install or launch an imported APK automatically.
-   Present the package identity and requested permissions before
    installation.
-   Require explicit user action for install, update, and launch.
-   Never uninstall the user's existing app to resolve a signature
    conflict.
-   If package name matches an installed app but signatures differ, stop
    and explain the conflict.
-   Never overwrite or modify the original imported APK.
-   Do not request broad permissions without a concrete, user-visible
    requirement.
-   Do not use Accessibility Service as a workaround to inspect or
    control another app.
-   Follow Android's package visibility, installation, and background
    activity restrictions.

## 6. Preview workspace integration

The actual preview panel should: - display the current execution
strategy and target package; - show whether the app is installed, launch
requested, running/foreground if reliably observable, stopped, or
unavailable; - offer supported launch, return-to-inspector, and
session-end actions; - show captured screenshots only when obtained
through a supported, consented mechanism; - keep static code/resource
navigation available alongside the preview; - avoid implying that a
normal app process is rendered inside the inspector's own Compose
hierarchy.

On devices supporting Android multi-window, the user may manually place
the inspector and target app side by side. Explain that availability
depends on Android version, OEM behavior, app resize support, and device
screen size.

## 7. Session lifecycle and state

Model a preview session with explicit states: - not prepared; -
compatibility checking; - awaiting user confirmation; - installing; -
install failed; - ready; - launch requested; - launched/observed; -
session ended; - unsupported.

Persist session metadata, not assumptions about a process that may have
died. On app resume, re-check observable state instead of displaying
stale "running" status.

## 8. Capture and observation boundaries

Part 08 may implement only supported observations: - package/install
result; - launch intent result; - process or foreground state when
available through permitted APIs; - user-initiated screenshots through
an approved capture mechanism; - session timestamps and inspector-side
actions.

Detailed method tracing, call stacks, method-entry events, and
cross-process instrumentation are not part of this part; they belong to
Part 09 and require separate feasibility and permission checks.

Do not bypass Android sandboxing, signature checks, SELinux, permission
prompts, or protected APIs.

## 9. Testing matrix

Test: - a simple APK compatible with the device; - an APK requiring a
newer API; - incompatible ABI; - package name conflict; - signing
certificate conflict; - split APK set and incomplete split set; -
missing/denied permissions; - install cancellation; - launch failure; -
target process stopped externally; - device with no supported virtual
environment; - multi-window unavailable or unsupported.

Use test fixtures and dedicated test packages. Do not test by
overwriting a user's production app.

## 10. Deliverables

1.  Actual preview strategy interface and capability detection.
2.  Compatibility report.
3.  Consent-first install and launch workflow.
4.  Session state machine and lifecycle recovery.
5.  Optional isolated-environment adapter only if a real supported
    provider is available.
6.  Clear unsupported states and fallback to static/reconstructed
    inspection.
7.  Tests for install, conflict, launch, cancellation, and lifecycle
    scenarios.
8.  Device compatibility report and documented platform restrictions.

## 11. Acceptance criteria

-   The app never labels reconstructed output as actual execution.
-   Actual launch occurs only after explicit user confirmation and
    through supported Android mechanisms.
-   Signature conflicts never trigger automatic uninstall or
    replacement.
-   Unsupported APK/device combinations are reported honestly.
-   Session status is based on current observable facts, not stale
    cached assumptions.
-   The inspector remains usable after switching to the target app and
    returning.
-   No Accessibility Service or sandbox bypass is used.
-   The feature does not claim universal in-app embedding or universal
    APK compatibility.
-   All installation and launch outcomes are surfaced accurately.

## 12. Out of scope

Do not implement method-level instrumentation, call tracing, live code
synchronization, editing, rebuilding, or deployment automation. Those
belong to later parts and require their own feasibility gates.

## 13. Mandatory feasibility gate

Before implementing any virtualized or embedded execution provider,
produce a short feasibility note naming: - exact provider/technology; -
licensing and distribution constraints; - supported Android versions and
ABIs; - whether it can run on ordinary non-rooted devices; - isolation
model; - compatibility limits; - security review; - maintenance status.

If no viable provider is available, complete Strategy A and the honest
unsupported-state UX. Do not build a fake emulator or simulated runtime.

## 14. Completion report

Report actual tested devices/API levels, installation and launch test
results, compatibility limitations, provider details, security
decisions, and known unsupported cases. Do not begin Part 09 until the
user approves this part and all tests/build checks pass.

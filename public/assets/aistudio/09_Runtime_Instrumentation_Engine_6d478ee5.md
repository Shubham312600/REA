# APK Inspector Studio --- Part 09: Runtime Instrumentation Engine

## 1. Mission

Build a capability-gated runtime observation system for collecting real
events from a target application during an actual execution session. The
system must distinguish observed runtime facts from static analysis and
reconstructed-preview guesses.

Runtime instrumentation across process boundaries is restricted by
Android's application sandbox, OS version, signing, SELinux, and device
configuration. Do not promise universal instrumentation of arbitrary
APKs. Implement only supported, permission-compliant adapters and
clearly report when a target cannot be instrumented.

## 2. Mandatory feasibility and safety gate

Before implementation, create a feasibility report that identifies: -
exact instrumentation mechanisms and libraries considered; - supported
Android versions, ABIs, and device configurations; - whether root, a
debuggable target, a test build, or a special environment is required; -
permissions and user consent required; - whether the method is supported
by Android and the chosen distribution channel; - isolation and security
risks; - licensing, maintenance status, and known limitations.

Do not bypass Android's sandbox, SELinux, signature checks, runtime
permission model, or protected APIs. Do not use Accessibility Service as
a substitute for instrumentation. Do not silently root the device,
unlock bootloader, patch a user's installed production app, or inject
code into unrelated processes.

If no safe and viable method exists for a device/target combination,
implement the supported observation subset and show an explicit
unsupported state. Never fabricate runtime events.

## 3. Adapter-based architecture

Create a provider abstraction, for example: -
`InstrumentationProvider` - `InstrumentationCapabilities` -
`InstrumentationRequest` - `InstrumentationSession` - `RuntimeEvent` -
`InstrumentationDiagnostic` - `InstrumentationPermissionRequirement`

Providers must declare their capability matrix before a session begins.
The UI must not expose controls that imply unsupported capabilities are
available.

Possible supported modes may include: - instrumented test/debug builds
that the user owns or is authorized to inspect; - an explicitly
configured isolated Android environment with a documented
instrumentation interface; - permitted system-level diagnostics that do
not claim method-level tracing.

Do not treat ordinary release APK installation as proof that
method-level hooks are possible.

## 4. Runtime event model

Use a typed, versioned event schema. Include only fields genuinely
available from the provider: - event ID and schema version; - session
ID; - monotonic timestamp and wall-clock timestamp where available; -
process/package identity; - event category; - class/method descriptor
when actually observed; - thread/process identifier when permitted; -
duration when measured; - exception metadata when observed and
permitted; - provider identity/version; - source evidence and
confidence; - dropped-event or sampling metadata.

Potential event categories, only when supported: - process/session
lifecycle; - method entry and exit; - exception/throw events; - network
activity metadata; - file/database activity metadata; - UI/lifecycle
callbacks; - custom user-defined probes.

Never infer method entry from a static call graph. Never claim payload
visibility if only metadata is available. Avoid collecting secrets,
authentication tokens, personal content, or unrelated app data.

## 5. Collection pipeline

Implement: 1. capability negotiation; 2. explicit session consent and
configuration; 3. provider startup; 4. bounded event ingestion; 5. event
validation and normalization; 6. batching and persistence; 7. UI event
streaming; 8. cancellation and session shutdown; 9. integrity and
dropped-event reporting.

Use bounded queues and backpressure. If the collector cannot keep up,
record dropped-event counts or sampling decisions. Do not silently
discard data while displaying a complete trace.

Keep collection off the UI thread. Support cancellation, provider
failure, target process termination, and inspector process recreation.

## 6. Data minimization and privacy

-   Collect the minimum data needed for the selected inspection task.
-   Provide visible indicators while a session is active.
-   Require explicit user action before starting collection.
-   Provide a stop control that remains available.
-   Avoid recording request/response bodies, passwords, tokens,
    clipboard content, or personal documents by default.
-   If sensitive capture is technically possible, disable it by default
    and require a separate, clearly described opt-in only when lawful
    and supported.
-   Store traces in app-private project storage.
-   Provide deletion/export controls and document retention behavior.
-   Do not transmit traces to a server unless a separate feature
    explicitly requires it and the user consents.

## 7. Runtime monitor UI

Show: - provider and capability status; - target package/process; -
active/paused/stopped/failed session state; - elapsed time; - event
stream with category filters; - search and pause/resume where
supported; - dropped-event indicator; - clear provenance label:
**Observed**, **Sampled**, or **Unavailable**.

Selecting an event should reveal its raw normalized fields and provider
diagnostics. Do not display invented stack frames or source locations.

## 8. Testing

Use controlled test applications and fixtures. Test: - provider
unavailable; - permission denied; - unsupported Android version or
ABI; - target process exits; - collector overload and event drops; -
malformed provider events; - duplicate/out-of-order timestamps; -
cancellation and restart; - inspector process death; - privacy filters
and redaction; - storage limits and trace deletion.

Never test by instrumenting an unrelated third-party app without
authorization.

## 9. Deliverables

1.  Feasibility and compatibility report.
2.  Instrumentation provider interface and capability negotiation.
3.  Versioned runtime event schema.
4.  Bounded collection, persistence, and streaming pipeline.
5.  Runtime monitor UI and provenance labels.
6.  Consent, privacy, stop, and deletion controls.
7.  Automated tests and controlled sample target.
8.  Documentation of exactly which events are truly supported.

## 10. Acceptance criteria

-   The feature never claims arbitrary APK instrumentation is
    universally possible.
-   Every event is traceable to a real provider/session.
-   Unsupported capabilities are disabled or explicitly marked
    unavailable.
-   Collection is consent-based, bounded, cancellable, and
    privacy-conscious.
-   Event loss is visible and quantified when the provider reports it.
-   No sandbox or platform security bypass is used.
-   Tests cover provider failure, event integrity, cancellation, and
    privacy.
-   Static-analysis results are never presented as observed runtime
    events.

## 11. Out of scope

Do not implement code navigation synchronization, call graph
visualization, editing, live patching, or APK rebuilding here. Those
belong to Parts 10--14.

## 12. Completion report

Report the provider, exact device/OS compatibility, required permissions
or build conditions, event types tested, event-loss behavior, privacy
controls, test results, and unsupported cases. Do not proceed to Part 10
until the feasibility report and implementation are approved.

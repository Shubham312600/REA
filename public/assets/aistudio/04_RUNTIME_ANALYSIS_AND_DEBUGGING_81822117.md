# REA --- Authorized Runtime Analysis and Debugging

## Objective

Add opt-in runtime testing for applications the user owns or is
explicitly authorized to assess. Runtime analysis is separate from
static analysis and must never be implied by a static call graph.

## 1. Platform boundary

A browser-only web app cannot install arbitrary packages, attach
privileged debuggers, hook methods in other apps, or observe device-wide
traffic. Determine whether a native Android companion/host is available.
If not, mark device runtime features `blocked-by-platform`.

Do not fake runtime events from static metadata.

## 2. Supported authorized workflows

Potential workflows, subject to platform and authorization: - user
launches a test build in a controlled test environment; - user attaches
logcat/test logs or diagnostic artifacts; - app-owned debug builds emit
an opt-in structured probe stream; - user imports a recorded test
session; - controlled emulator instrumentation runs in an isolated
environment.

Any probe must be visible, scoped, bounded, and stoppable. Do not add
stealth hooks, covert monitoring, or persistence.

## 3. Event model

Define typed events with: - session ID; - timestamp and monotonic
sequence; - process/package identity; - event category; - source/probe
name and version; - redacted payload; - provenance and collection
limitations.

Use bounded buffers and explicit dropped-event counters. Protect against
unbounded log growth.

## 4. Privacy

Redact tokens, passwords, cookies, personal data, and sensitive request
fields by default. Avoid capturing message bodies or user content unless
essential, authorized, and explicitly enabled. Provide a preview of
collection scope and a clear stop/delete control.

## 5. Runtime vs static graph

Maintain separate graph layers: - static possible-call relationships; -
runtime-observed events/edges; - user-imported evidence.

Show source and confidence for every edge. A runtime observation proves
only that the event was observed in that session, not that all possible
paths were covered.

## 6. Network analysis

For authorized test sessions, support imported proxy/export logs or
app-owned debug telemetry. Parse endpoints, methods, status codes,
timing, and redacted headers. Do not collect secrets or intercept
unrelated apps. Do not bypass certificate pinning or access controls.

## 7. Debugging features

Where supported, provide: - session timeline; - crash/exception
grouping; - stack trace viewer; - process and thread context if
supplied; - event filters; - comparison between sessions; - exportable
evidence report.

Clearly identify missing permissions, missing symbols, sampling, dropped
events, and collection gaps.

## 8. Tests

Test malformed logs, huge event streams, timestamp disorder, duplicate
IDs, redaction, cancellation, dropped-event accounting, session
deletion, and static/runtime graph separation. Use synthetic fixtures
and authorized test apps.

## 9. Completion criteria

Runtime features must be disabled or marked unavailable when no
supported native/test adapter is present. Every displayed runtime record
must identify its source session and collection method.

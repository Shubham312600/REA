# REA --- Native Android Integration

## Objective

Define an explicit Android integration path for device-only capabilities
while preserving the existing web workstation where practical.

## 1. Architecture decision

Inspect the current repository and deployment. Decide whether to: -
retain a browser-only product and add a separately maintained Android
companion; - embed the React UI in a native Android shell with a Kotlin
bridge; - use a hybrid approach with a shared UI and native services.

Do not assume Capacitor, a WebView, or a PWA alone grants access to
every Android capability. Document bridge ownership, lifecycle,
permissions, supported Android versions, and fallback behavior.

## 2. Native capability candidates

Only implement capabilities that are technically supported and
policy-compliant: - Android Storage Access Framework file selection; -
user-selected document/tree access with persisted URI permissions where
permitted; - app-owned workspace import/export; - installed-app metadata
through allowed package visibility declarations; - user-triggered launch
of an installed app where allowed; - screenshot import or
user-authorized capture where platform rules allow; - controlled test
build launch and diagnostics for apps the user owns or is authorized to
test.

Do not request broad package visibility, all-files access, install
permission, accessibility, usage access, or screen-capture privileges
without a specific justified feature and policy review.

## 3. Permission design

Use least privilege and just-in-time requests. Explain why a permission
is needed before requesting it. Handle denial and revocation. Do not
block unrelated static analysis because a native permission is denied.

For package visibility, declare only justified package queries. Follow
current Android platform and Play policy requirements.

## 4. Bridge security

If a WebView/native bridge is used: - restrict bridge access to the
trusted app origin; - validate every message against a strict schema; -
reject unknown commands and oversized payloads; - avoid exposing generic
filesystem or shell execution; - authenticate bridge sessions and bind
them to app lifecycle; - prevent untrusted imported HTML/content from
invoking privileged bridge methods; - log security-relevant failures
without sensitive payloads.

Never expose arbitrary shell execution to web content.

## 5. Storage model

Use SAF for user-selected files and folders. Persist grants only when
user intent and platform APIs permit. Handle removable storage, revoked
grants, renamed/moved files, and provider errors. Keep browser IndexedDB
and native file storage abstractions separate behind typed adapters.

## 6. Native build and release

Document Gradle/Kotlin versions, SDK levels, signing, app ID,
versioning, ABI strategy, release build types, and reproducible build
steps. Never publish a debug build as a stable release. Keep signing
credentials out of the repository.

## 7. Tests

Add native unit/instrumentation tests for bridge allowlisting, malformed
messages, revoked URI grants, package visibility, permission denial,
lifecycle shutdown, large file transfer, and untrusted content
isolation. Test on supported Android versions and at least one real
device plus emulator where available.

## 8. Completion criteria

The UI must show which engine is active (browser/native), what
permissions are granted, and which capabilities are unavailable. No
native feature may be advertised as ready until tested on-device.

# REA v1.0.0 — First Public Release

The first official signed Android release of REA (APK Inspector Studio).

## Build Information
- **Android package:** Capacitor-based Android application (`com.aistudio.apkinspector.vkmqtr`)
- **App version:** `1.23.1`
- **Version code:** `29`
- **Release tag:** `v1.23.1`
- **APK:** Signed release build (`app-release.apk`)

## Installation
Download `app-release.apk` and install it on your Android device.

## What's Included
- Offline-first static inspection for `.apk`, `.apks`, and `.xapk` packages (with zip-bomb, traversal, and duplicate-entry checks).
- Binary AndroidManifest/XML/ARSC decoding, pure-TypeScript DEX/Smali disassembly, and reconstructed Java-like views.
- Code Explorer with indexed search, static call graph (with validated Web Worker layout), and reconstructed UI preview.
- Isolated working-copy editor for supported text formats (diffing, revisions, crash-recoverable drafts, atomic commits).
- Static ELF, SQLite, network, and evidence-based security posture analysis with redacted JSON/Markdown reports and local diagnostics.
- Light, Dark, and System theme selector in Settings with pre-paint anti-flash loading.

## Notes & Known Limitations
- This is the initial public release. Some advanced native APK inspection and modification capabilities require further implementation and physical device testing.
- Browser/WebView mode stores project data locally only (no cloud sync).
- Native `PackageInstaller` launching, live method hooking, root access, and in-app APK rebuild/signing remain unavailable in the WebView build.

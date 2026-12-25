# Security & Privacy Model — APK Inspector Studio (`1.22.0`)

## 1. Trust Boundaries
- **Untrusted Input:** Every imported `.apk`, `.apks`, `.xapk`, binary XML, ARSC, DEX, Smali, ELF, SQLite, mapping file, and runtime log is treated as hostile, untrusted data.
- **Browser Sandbox:** All processing runs client-side with zero backend server, zero automatic uploads, zero auto-install, and zero execution of imported code.
- **Immutable Source:** Original imported archive bytes and decompiled snapshots are read-only. Modifications happen exclusively in isolated working-copy revisions (`apk_inspector_editor_db`).

## 2. Threat Model & Implemented Mitigations

| Threat | Mitigation | Primary Files / Evidence |
|---|---|---|
| Hostile archives / zip bombs / path traversal | File-size, entry-count, single/total uncompressed byte, and compression-ratio caps; absolute/traversal/backslash/control-char rejection; duplicate normalized path rejection; nested split depth cap (1). | `src/core/security.ts`, `src/engines/apkEngine.ts`, `coreBaseline.test.ts`, `coreAnalysisPart2.test.ts` |
| Parser infinite loops / OOM | Bounds-checked Dalvik payload skipping (`0x0100`, `0x0200`, `0x0300`), binary XML `attrSize < 20` guard, bounded ELF rejection, bounded regex validation (`validateSafeRegex`), search timeout (`250 ms`). | `binaryXmlDecoder.ts`, `decompilerEngine.ts`, `explorerEngine.ts`, `elfInspectorEngine.ts` |
| XSS / untrusted content execution | React JSX text rendering only; static scan confirms zero `dangerouslySetInnerHTML`, `eval(`, `new Function(`, `window.alert`, or `window.open`. | `src/`, `index.html` |
| Malformed Web Worker / bridge messages | Strict schema validation & array caps (`5,000` nodes / `20,000` edges) + error recovery in `callGraphLayoutWorker.ts`; allowlisted commands, origin pinning, session-token binding, `64 KiB` cap, prototype-pollution guard in `nativeBridge.ts`. | `callGraphLayoutWorker.ts`, `src/core/nativeBridge.ts`, `nativeBridge.test.ts` |
| Cross-project data leakage / orphans | Project-scoped keys across all 4 IndexedDB databases; cascade delete (`deleteProjectCompletely`) removes records across all stores + `localStorage`. | `src/core/storage.ts` |
| Secret leakage in logs / exports / reports | `redactLogText` & `sanitizeRuntimeDetail` scrub Bearer tokens, JWTs, API keys, passwords, emails, query strings, local paths, and long hex tokens before storage, checkpoint summaries, diagnostic bundles, and security reports. | `src/core/logger.ts`, `securityPostureEngine.ts`, `reliabilityEngine.ts` |
| Source exposure in production | `build.sourcemap: false` in `vite.config.ts` (0 `.map` files emitted). | `vite.config.ts` |
| Stale/corrupted checkpoint resumption | SHA-256 `integrityHash`, `schemaVersion`, `inputSha256`, and `engineVersion` validation required before resuming. | `src/engines/reliabilityEngine.ts` |

## 3. Recommended Deployment CSP
Deploy the static bundle behind restrictive HTTP headers:
```http
Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';
```
*(Note: `'unsafe-inline'` on `script-src` is required only for the pre-paint theme script in `index.html`; move to a hash-based CSP directive in staging/production hosting.)*

## 4. Privacy Guarantee
- Zero telemetry (`telemetryEnabled: false`).
- Zero automatic network requests containing APK contents, source code, logs, or reports.
- Local-only persistence: clearing browser site data permanently removes all saved projects.

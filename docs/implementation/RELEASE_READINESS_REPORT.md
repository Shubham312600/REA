# Release Readiness Report — APK Inspector Studio / REA (`2.1.49`)

**Version:** `2.1.49` (`versionCode: 276`, `applicationId: com.aistudio.apkinspector.vkmqtr`)  
**Release Decision:** **`NO-GO`** (pending external CI, AOSP prebuilt archives, Firebase Console SHA registration, and physical Android 12–16 device acceptance tests listed in Section 4)  
**Package Manager:** `npm` (single authoritative `package-lock.json`; `bun.lock` absent)  
**Execution Model:** Full-stack React 19 + Vite 6 SPA with Express 5 backend (`server.ts`), optional Firebase Auth/Firestore sync (profiles, notes, chat sessions, team runs), and 10 reproducible Capacitor Android Kotlin plugins under `native/android/plugins/`.

---

## 1. Completed Milestones (Batches 1–9 + Closure Batches 1–2, `v2.1.39` → `v2.1.49`)

- **Batches 1–4 (`v2.1.39`–`v2.1.42`, `versionCode 266`–`269`):** Verified complete, standardized on `npm` with `package-lock.json` (`0` runtime production vulnerabilities), removed `bun.lock`, and restored `REA_FF_*` defaults in `.env.example`.
- **Batch 5 (`v2.1.43`, `versionCode 270`) — AAPT2 NDK CI Recipe & Fail-Closed Fallback:** Added `scripts/build-aapt2-ndk.sh` and `.github/workflows/aapt2-ndk-build.yml` for ABI-matched `librea_aapt2.so` (`arm64-v8a`, `armeabi-v7a`, `x86_64`), with truthful `aapt2.state` reporting and authenticated remote host worker fallback guidance in `buildExecutionBridge.ts` and `native_check_toolchain`.
- **Batch 6 (`v2.1.44`, `versionCode 271`) — Complete Native AI Tool Recall & Multi-Agent Routing:** Added 6 native Android builder AI tools (`native_stage_snapshot`, `native_package_apk`, `native_list_keystore_aliases`, `native_generate_keystore_key`, `native_compile_resources`, `native_link_resources`), bringing total parity to **`64` AI tools (`47` client / `17` server)** across declarations, executor, catalog, and multi-agent policies (with traversal guards, no plaintext secrets, and strict `keySize` validation).
- **Batch 7 (`v2.1.45`, `versionCode 272`) — Native Android Google Sign-In & Mobile Sync:** Added `native/android/plugins/ReaGoogleAuthPlugin.kt` (AndroidX Credential Manager + `GoogleIdTokenCredential`), `src/lib/nativeGoogleAuth.ts`, Gradle dependency injection in `scripts/inject-android-plugins.mjs`, and `signInWithCredential` token exchange in `src/lib/firebase.ts` (bringing native plugins to **`10` Kotlin plugins**).
- **Batch 8 (`v2.1.46`, `versionCode 273`) — Real-Only Cleanup:** Added `stripInternalAssetsPlugin()` to `vite.config.ts` to remove `dist/assets/aistudio` from production builds; removed synthetic demo toggles, fake JWT/key self-check literals, fabricated fallback artifacts, and static placeholder widgets across `DiagnosticsScreen`, `CodeEditorScreen`, `ReconstructedPreviewScreen`, and `RuntimeMonitorScreen`.
- **Batch 9 (`v2.1.47`, `versionCode 274`) — Zero-Warning Hardening & Release Gate:** Resolved all ESLint warnings (**0 errors, 0 warnings**), fixed 4 server TypeScript contract mismatches in `reaToolExecutor.ts`, added `import 'dotenv/config'` at startup in `server.ts`, updated test/doc parity counts (`64` tools, `10` Kotlin plugins, `2.1.47` / `274`), and verified `isDurableStoreRequired()` fail-closed behavior and `npm` lockfile hygiene.
- **Closure Batch 1 (`v2.1.48`, `versionCode 275`) — Cloud Notes Sync & Decompiler Pagination:** Added owner-scoped Firestore `users/{userId}/notes/{noteId}` sync (`src/features/notes/userNotesCloudSync.ts`, `src/components/ProjectNotesPanel.tsx`) mounted in `ProjectDetailScreen.tsx` with `ensureUserProfileDoc` and offline `localStorage` fallback; added paginated `baksmali` **Load more** hydration across `mobileDecompileRouter.ts`, `decompilerEngine.ts`, and `DecompilerScreen.tsx`; added unit coverage in `batch1NotesSyncAndDecompilerPagination.test.ts` and removed regenerated `bun.lock`.
- **Closure Batch 2 (`v2.1.49`, `versionCode 276`) — Real-Only Copy Closure & Release Parity:** Replaced remaining stale self-test / simulation / placeholder row copy across `CallGraphScreen.tsx`, `RuntimeTimelineView.tsx`, `HistoryScreen.tsx`, `rendererRegistry.ts`, and `ReconstructedPreviewScreen.tsx`; synced `docs/RELEASE_CHECKLIST.md`, `RELEASE_NOTES.md`, and this report; ran non-destructive `npm audit fix` confirming `0` production vulnerabilities (dev-only upstream advisories remain in `tar` via `@capacitor/cli` and `esbuild` via `drizzle-kit`); bumped all 17 parity files atomically to `2.1.49` (`276`).

---

## 2. Automated Quality Gates

| Gate | Command / Tool | Status | Result |
|---|---|---|---|
| Server & Shared Typecheck | `npm run typecheck:server` | PASS | Exit 0, 0 errors |
| ESLint | `npm run lint:eslint` | PASS | Exit 0, **0 errors, 0 warnings** |
| Release Policy Check | `node scripts/verify-release-policy.mjs` | PASS | Exit 0 |
| Full Unit & Integration Suite | `npm test` | PASS | **997/997 passed, 0 failed, 0 skipped** (242 suites) |
| Production Dependency Audit | `npm audit --omit=dev --audit-level=low` | PASS | **0 vulnerabilities** *(dev-only upstream advisories remain in `tar` via `@capacitor/cli` and `esbuild` via `drizzle-kit`)* |
| Lockfile Hygiene | `test ! -e bun.lock && test -f package-lock.json` | PASS | `package-lock.json` only |
| Production Build | `npm run build` | PASS | Verified via `compile_applet`; `dist/assets/aistudio` excluded |

---

## 3. Security & Privacy Hygiene

- **No plaintext signing secrets:** `AndroidKeyStore` keys are passwordless and hardware-backed; imported PKCS12/JKS passwords remain strictly transient in memory and are never logged, stored, or accepted through AI tools.
- **No fake runtime credentials:** Removed the hardcoded fake JWT and test API key string from `DiagnosticsScreen.tsx` and synthetic probe triggers from `RuntimeMonitorScreen.tsx`.
- **Fail-closed production durability:** `isDurableStoreRequired()` guards `server.ts` and `src/db/migrations.ts`.
- **Firebase isolation:** `firebase-applet-config.json` remains untouched; mobile sign-in exchanges native Credential Manager ID tokens with Firebase Auth without storing tokens in `localStorage`/`sessionStorage`.

---

## 4. External Gates Remaining (**`NO-GO`** Until Verified)

| External Gate | Status | Action Required |
|---|---|---|
| GitHub Actions Kotlin / Android APK Build | **`NO-GO` (Pending CI)** | Run `.github/workflows/android-apk.yml` and confirm compilation of all 10 Kotlin plugins, 3 services, 1 receiver, and `dev.rikka.shizuku:13.1.5` + Credential Manager Maven dependencies. |
| AOSP Prebuilt Static Libs (`librea_aapt2.so`) | **`NO-GO` (Pending External Artifact)** | Supply prebuilt AOSP AAPT2 static archives and `android.jar` fixture to `.github/workflows/aapt2-ndk-build.yml` for `arm64-v8a`, `armeabi-v7a`, and `x86_64`. On-device AAPT2 remains fail-closed until packaged. |
| Firebase Console Android SHA-1 / SHA-256 | **`NO-GO` (Pending Console Config)** | Register release and debug Android SHA-1/SHA-256 fingerprints in Firebase Console for live native Google Sign-In on physical devices. |
| Physical Android 12–16 Device Acceptance | **`NO-GO` (Pending Hardware)** | Execute `docs/device-tests/PHYSICAL_DEVICE_ACCEPTANCE_TEMPLATE.md` across Android 12–16 devices (PackageInstaller, Shizuku, MediaProjection, Credential Manager, and on-device build/sign). |
| Git Repository / Release Tag | **`NO-GO` (No `.git` in Container)** | Commit, push, and tag `v2.1.49` from the repository owner's workstation. |

---

## 5. Key Parity Counts

- **Version:** `2.1.49` (`versionCode: 276`)
- **AI Tools:** `64` (`47` client / `17` server)
- **Native Kotlin Plugins:** `10` (`native/android/plugins/`)
- **Native Services / Receivers:** `3` services + `1` non-exported receiver
- **Automated Tests:** `997` tests across `242` suites

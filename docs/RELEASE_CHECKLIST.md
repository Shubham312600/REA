# Production Release Checklist — APK Inspector Studio (`1.22.0`)

**Decision Rule:** Release decision is **`NO-GO`** until every mandatory gate below has verified evidence.

## Gate A — Repository Integrity
- [ ] Release branch created from intended `main` commit *(BLOCKED: no `.git` repository in this workspace)*
- [ ] Working tree and commit SHA recorded *(BLOCKED: no `.git` repository in this workspace)*
- [x] Lockfile present (`bun.lock`)
- [x] No secrets, private keys, or test credentials in source (`src/` & `index.html` scanned)

## Gate B — Engineering Quality
- [x] `npm run typecheck` passes (`tsc --noEmit`, 0 errors)
- [x] `npm run lint` passes (`tsc --noEmit`, 0 errors)
- [x] Unit & integration tests pass (`npx --yes tsx --test src/engines/*.test.ts` — 68/68)
- [x] Browser smoke tests pass in headless Chromium (`1440×900` & `390×844`, Light/Dark/System themes, 0 console errors/warnings)
- [x] Production build passes (`npm run build`, `sourcemap: false`, 0 `.map` files)
- [ ] Tests included in `tsc` project (`tsconfig.json` excludes `src/**/*.test.ts`; `@types/node` not installed)
- [ ] GitHub Actions CI run completed on clean runner *(workflow added at `.github/workflows/ci.yml`, not yet executed remotely)*

## Gate C — Security & Data Integrity
- [x] Malformed archive, traversal, duplicate-path, and expansion-ratio tests pass
- [x] Parser bounds checks pass (XML, DEX payloads, ELF, regex, search timeout)
- [x] Zero `dangerouslySetInnerHTML`, `eval`, `new Function`, `window.alert`, `window.open`
- [x] Worker message validation and error recovery added (`callGraphLayoutWorker.ts`)
- [x] Project cascade deletion wired across all 4 IndexedDB databases
- [x] Storage unavailability, `onblocked`, `onversionchange`, and `tx.onabort` handled
- [x] Secret redaction verified in logs, runtime imports, checkpoints, diagnostic bundles, and security reports
- [ ] Automated dependency vulnerability scan (`npm audit` unavailable — `bun.lock` used without `package-lock.json`)
- [x] Direct dependency licenses verified permissive (MIT, ISC, Apache-2.0)

## Gate D — Product Behavior
- [x] Capability registry carries controlled `readinessStatus`, `platform`, `limitations`, and `evidence` on all 16 entries
- [x] Out-of-scope browser-impossible capabilities (`cap_rebuild_sign_pipeline`, `cap_actual_preview`) truthfully marked `UNAVAILABLE` / `BLOCKED_BY_PLATFORM`
- [x] Static-analysis caveats distinguish indicators from runtime proof
- [x] Light, Dark, and System theme selector works with pre-paint anti-flash script and reload persistence

## Gate E — Release Verification
- [ ] Production build deployed to staging URL & smoke-tested
- [ ] Verified on at least two browser engines (Firefox/Safari/Edge alongside Chromium)
- [ ] Verified on a real Android mobile browser and real `> 50 MB` APK fixture
- [ ] Rollback procedure tested against previous release artifact/tag

## Rollback Plan
1. Keep the prior static build artifact (`dist/` from `1.21.0`) archived prior to promotion.
2. On regression, revert hosting deployment to the prior static artifact.
3. Because IndexedDB schemas (`v1`) remain backward-compatible, existing browser-local project data remains readable without destructive migration.

## Current Release Decision: **`NO-GO`** (Preview / Beta Ready)
All in-container code, test, build, security-boundary, and Chromium smoke checks pass. Release remains **`NO-GO`** for public production promotion until the unchecked external gates above (git branch/SHA/tag, remote CI execution, vulnerability audit, multi-browser & real-device/large-APK profiling) are completed.

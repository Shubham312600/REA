# REA Autonomous APK Reconstruction — Master Specification

> **Version Baseline:** `v2.0.110` (`versionCode: 212`) — *Single final version bump completed after Batch 15.*  
> **Companion Docs:** `REA_APK_RECONSTRUCTION_COMPLETE_AUDIT.md` · `REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md`

---

## 1. Purpose & Non-Negotiable Principles

REA must evolve from a read-only browser analyzer + edit preflight tool into a **real, local-first Android APK engineering platform** capable of importing, inspecting, editing, reconstructing, compiling, aligning, signing, independently verifying, installing, and testing supported APKs.

1. **Original APK is strictly read-only** — separate storage from working revisions, build staging, and outputs.
2. **Zero simulated builds** — every stage executes real logic/tools and independently verifies its output artifact.
3. **Local-first target with honest capabilities** — advertise on-device support *only* for profiles proven on real Android devices; keep `server/rebuild/` optional rather than mandatory.
4. **Single source of truth** — reuse `rebuildPipelineEngine.ts`, `workspaceJournal.ts`, `projectIntelligenceGraph.ts`, `apkCompareEngine.ts`, `rebuildGuardrails.ts`, `buildFailureInvestigator.ts`, and Workforce V2 instead of duplicating systems.
5. **Signing secret isolation** — private keys and passwords stay inside Android Keystore or ephemeral native prompts; never enter JS storage, DBs, logs, Git, or AI prompts.
6. **No false claims** — never claim private signing key recovery; never claim browser/unit tests prove Kotlin compilation or physical-device execution.

---

## 2. Unified Data & Execution Contracts

These extend existing types rather than replacing them:

- **`BuildJobRecord`** *(extends `rebuildPipelineEngine.ts` + `server/rebuild/contracts.ts`)*:
  `buildId`, `projectId`, `sourceRevisionIds[]`, `snapshotId`, `buildMode` (`'clean' | 'incremental'`), `targetFormat` (`'single_apk' | 'split_set'`), `toolchainProfileId`, `currentStage`, `status`, `createdAt`, `updatedAt`, `startedAt`, `completedAt`, `errorCode`, `errorDetails`, `outputArtifactIds[]`, `verificationReportId`.
- **`BuildArtifactRecord`** *(extends `workspaceJournal.ts`)*:
  `artifactId`, `projectId`, `buildId`, `artifactType`, `relativePath`, `sizeBytes`, `sha256`, `sourceRevisionId`, `producingStage`, `verificationState`, `retentionState`.
- **`BuildStageRecord`**:
  `stageId`, `buildId`, `canonicalStage` (unified mapping between the 10-stage client pipeline and 8-stage host service), `inputArtifactIds[]`, `outputArtifactIds[]`, `toolId`, `toolVersion`, `startedAt`, `endedAt`, `status` (`queued | preparing | running | succeeded | failed | cancelled | skipped | recovering`), `logs[]`, `exitStatus`, `errorClass`, `inputHashes`, `outputHashes`, `retryCount`.
- **`ToolchainAdapterContract`**:
  Exposes `probe()`, `toolIdentity`, `validateInputs()`, `execute(stageInput, signal)`, `verifyOutput(artifact)`.

### Canonical Stage Mapping

| Client Stage (`rebuildPipelineEngine.ts`) | Host Service Stage (`server/rebuild/hostServer.ts`) | Mandatory Independent Verification |
| --- | --- | --- |
| `VALIDATE_PROJECT` | *(preflight)* | Valid SHA-256 + signing profile hygiene |
| `VALIDATE_EDITS` | *(preflight)* | Revision belongs to project + supported format + valid syntax |
| `RECONSTRUCT_STAGING` | `DECODE_AND_STAGE` + `APPLY_EDITS` | Snapshot hash manifest matches materialized workspace |
| `COMPILE_RESOURCES` | `REBUILD_RESOURCES` | Valid `resources.arsc` header + binary `AndroidManifest.xml` parse |
| `ASSEMBLE_SMALI` | `ASSEMBLE_DEX` | Valid DEX magic (`dex\n03x\0`), Adler-32 checksum, SHA-1 signature, method/field index bounds |
| `PACKAGE_APK` | `PACKAGE_APK` | Valid ZIP EOCD, zero traversal/duplicate entries, stale `META-INF/*.{SF,RSA,DSA,EC}` stripped |
| `ALIGN_APK` | `ZIPALIGN` | Every uncompressed entry aligned to 4 bytes; uncompressed `.so` aligned to 16 KiB (Android 15+) |
| `SIGN_APK` | `SIGN_APK` | Cryptographic v2/v3 (+ optional v1) verification + cert SHA-256 recorded |
| `VERIFY_OUTPUT` | `VERIFY_OUTPUT` | All mandatory structural, metadata, ABI, alignment, and signature checks pass |
| `COMPARE_AND_REPORT` | *(post-verify)* | Diff vs original APK + immutable build record persisted |

---

## 3. Architecture of All 15 Batches

1. **Batch 1 — Local Build Foundation & Capability Registry:** Device ABI/API/RAM/storage probe, unified stage mapping, toolchain capability matrix, and honest unsupported-case reporting.
2. **Batch 2 — Unified Workspace & Immutable Build Snapshot Materialization:** Freeze editor revisions into SHA-256-verified immutable snapshots, extend `workspaceJournal.ts` with build-stage ops, atomic writes, and chunked transfer contracts for `ReaWorkspacePlugin.kt`.
3. **Batch 3 — APK Decode & Structural Reconstruction:** Complete ZIP/APK inventory, manifest/ARSC inspection, opaque binary preservation tracking, and reconciliation checks against the original archive.
4. **Batch 4 — Smali Validation & DEX Assembly Engine:** Strict Smali syntax/register/class-duplicate checks, multi-DEX planning, real DEX assembly adapter (`smali`/`baksmali` on host & JVM plugin contract), plus independent binary DEX header/checksum verifier.
5. **Batch 5 — Resource Compiler & Manifest Linker:** Safe XML/ARSC/string editing, resource ID preservation, reference resolution validation, and real `aapt2` / manifest reconstruction adapter.
6. **Batch 6 — Real APK Packager & Split APK Builder:** Deterministic ZIP writer (stored uncompressed `resources.arsc` & `.so`, deflated safe entries, stale `META-INF` stripping, duplicate/traversal rejection) and base+split consistency planner.
7. **Batch 7 — ZIP Alignment, APK Signing & Keystore Custody:** Real pure-TS/Kotlin 4-byte + 16 KiB `.so` aligner & alignment verifier, signing profile custody abstraction (Android Keystore / ephemeral prompt), `apksig` v1/v2/v3 adapter contract, and pre-install signer mismatch guardrails.
8. **Batch 8 — Independent Verification Engine & Failure Repair Loop:** Exhaustive structural/DEX/manifest/resource/ABI/alignment/signature/split verifier that blocks false successes, plus APK-specific error classifiers (`smali`, `aapt2`, `d8`, `zipalign`, `apksigner`) wired into `buildFailureInvestigator.ts` for minimal patch proposals.
9. **Batch 9 — Build Studio UI:** Real Build Studio view showing build overview, toolchain capabilities, live stage timeline (derived strictly from real stage events), artifact browser, redacted logs, signing setup, verification/compatibility reports, and build history.
10. **Batch 10 — Installation & Runtime Testing:** Wire verified outputs to `ReaPackageInstallerPlugin.kt` (no mandatory root; Shizuku optional), split set install flow, launch & crash-log capture, and honest `NOT_TESTED` / `VERIFIED` evidence recording.
11. **Batch 11 — APK Digital Twin:** Extend `projectIntelligenceGraph.ts` with `field`, `resource_id`, `asset`, `native_lib`, `build_artifact` nodes, `DYNAMIC` / `AI_HYPOTHESIZED` provenance, and stale-node tracking after edits.
12. **Batch 12 — Impact Prediction & Incremental Build Cache:** Extend `impactAnalyzer.ts` for APK-specific dependency closure, map edits to affected build stages & per-DEX targets, and cache stage outputs keyed by full input + toolchain + config hash.
13. **Batch 13 — Differential Analysis & Reproducible Build Records:** Upgrade `apkCompareEngine.ts` to compare original vs rebuilt APKs and split sets (DEX, manifest, resources, permissions, ABIs, certs, alignment, sizes) with immutable reproducible build manifests.
14. **Batch 14 — Durable Build Journal, Recovery & Resource Scheduling:** Extend `workspaceJournal.ts` into crash-safe stage checkpoints (resume only when snapshot, inputs, toolchain, and config hashes match), quarantine corrupted artifacts, and RAM/storage/thermal-aware scheduling.
15. **Batch 15 — AI Build War Room Integration & Final Release Gate:** Route real persisted build-stage events, failure investigations, repair proposals, and verification gates into the existing Workforce V2 War Room (zero duplicate workforce), run full end-to-end tests + security review, and perform the **single final version bump**.

---

## 4. Mandatory End-to-End Proof of Concept

Before claiming autonomous APK compilation is complete, prove on a legal/purpose-built test APK:
1. Import → hash → read-only preservation.
2. Modify one supported Smali method or resource → immutable revision → snapshot.
3. Reconstruct, assemble DEX / compile resources, package, align (4-byte + 16 KiB `.so`), sign (`v2`/`v3`), and independently verify.
4. Compare original vs rebuilt APK and check compatibility.
5. Install and launch on a physical Android 12–16 device with authorization, confirming the modification works.
6. Persist the full evidence-backed build report.

*(Explicitly state which profiles passed — e.g. single-DEX Smali vs multi-DEX vs resource-only vs split set.)*

---

## 5. Security & Verification Gates

- Zip-slip/traversal, decompression-bomb, duplicate-entry, and oversize caps on every archive stage.
- Zero plaintext passwords, keystores, or private keys in JS/TS state, logs, DBs, Git, or AI prompts.
- Constant-time auth and owner isolation on optional `server/rebuild/` routes.
- Mandatory independent output verification (`zipIntegrity`, `dexChecksum`, `alignment`, `signature`, `packageMatch`, `abiCompatibility`) before any build can transition to `SUCCEEDED`.
- Fail closed (`UNAVAILABLE` / `FAILED`) whenever required toolchains or inputs are absent.

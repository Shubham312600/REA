# APK Inspector Studio — Part 05 Decompiler Engine Technical Report

## 1. Architecture & Pluggable Provider Strategy
Part 05 implements a clean, isolated, pure-Kotlin static decompilation and resource decoding pipeline behind the pluggable `DecompilerProvider` interface (`com.example.decompiler.DecompilerProvider`) registered via `DecompilerProviderRegistry`.

- **Active Built-In Provider**: `BuiltInPureKotlinDecompilerProvider` (`providerId = "builtin_pure_kotlin_dex"`, `version = "1.0.0"`)
- **Zero Target Execution Guarantee**: Every DEX, ARSC, and binary XML file is parsed as untrusted read-only bytes via `ByteBuffer` and bounds-checked cursors. No `DexClassLoader`, `PathClassLoader`, reflection, `System.load`, or external subprocess is ever invoked.
- **Immutability Guarantee**: Immutable extraction outputs under `<projectDir>/extracted/v<N>/` are never modified. Decompilation outputs are written atomically to `<projectDir>/decompiled/.staging_<nonce>/` and promoted to `<projectDir>/decompiled/<cacheKey>/` only on usable completion (`COMPLETED` or `PARTIALLY_COMPLETED`).

## 2. Engines, Parsers, Versions & Licenses

| Component | Module / Class | Version | License | Role |
|---|---|---|---|---|
| DEX Binary Parser | `com.example.decompiler.DexBinaryParser` | 1.0.0 | Project Built-In (Pure Kotlin) | Bounds-checked DEX v035–v040 header, string/type/proto/field/method/class_def, annotations, static values, `code_item`, and `debug_info_item` parser |
| Dalvik Disassembler | `com.example.decompiler.DalvikDisassembler` | 1.0.0 | Project Built-In (Pure Kotlin) | Disassembles Dalvik opcodes + switch/array payloads into `.smali`, flagging unsupported/reserved/truncated opcodes explicitly |
| Java-Like Reconstructor | `com.example.decompiler.JavaLikeReconstructor` | 1.0.0 | Project Built-In (Pure Kotlin) | Reconstructs readable Java-like source with mandatory non-original-source disclaimer, DEX origin, obfuscation/missing-line notices, and optional opt-in R8/ProGuard display remapping |
| R8 / ProGuard Mapping Parser | `com.example.decompiler.ProguardMappingParser` | 1.0.0 | Project Built-In (Pure Kotlin) | Parses user-supplied SAF `mapping.txt` files for opt-in class/field/method display remapping while preserving original descriptors |
| Resource Table Decoder | `com.example.decompiler.ResourceTableDecoder` | 1.0.0 | Project Built-In (Pure Kotlin) | Decodes `resources.arsc` strings, colors, dimensions, fractions, booleans, integers, floats, references, styles/themes, arrays, and preserves unknown types by raw hex ID |
| Binary XML Decoder | `com.example.decompiler.BinaryXmlDecoder` | 1.0.0 | Project Built-In (Pure Kotlin) | Decodes Android Binary XML (`res/**/*.xml`) with namespace resolution and resource ID lookup |
| Persistence | AndroidX Room (`androidx.room:room-runtime`) | 2.7.0 | Apache-2.0 | Room v5 (`MIGRATION_4_5`) persisting `decompilation_jobs`, `decompiled_dex_units`, `decompiled_classes`, `decoded_resources`, and `mapping_files` |

## 3. Supported & Unsupported Formats / Cases

### Supported
- **DEX Versions**: Standard DEX `035`, `037`, `038`, `039`, `040` (single-DEX and multidex `classes.dex`, `classes2.dex`, `classesN.dex`).
- **Outputs**: Reconstructed Java-like text (clearly labeled as non-original source), Smali disassembly, decoded `resources.arsc` entries, and decoded `res/**/*.xml`.
- **Debug Info & Line Mapping**: Extracts real bytecode-offset-to-line mappings from `debug_info_item` when present; emits `.line` directives in Smali only when backed by real debug info; explicitly notes absence when stripped.
- **Obfuscation & R8/ProGuard Mapping**: Detects short/obfuscated symbols honestly without guessing names; supports user-supplied mapping import via SAF (`ActivityResultContracts.OpenDocument`) with explicit opt-in toggle.
- **Resource Boundary**: Decodes strictly `resources.arsc` and `res/**/*.xml`; arbitrary `assets/` files are never misclassified as Android resources.
- **Safety & Limits**: Enforces preset-driven DEX/resource file size caps, max class/method/resource counts, recursion depth, execution timeout, cooperative cancellation, and staging cleanup.

### Unsupported / Known Limitations
- **Control-Flow Structuring**: `JavaLikeReconstructor` produces statement-level structured Java-like reconstructions using explicit branch labels (`goto label_XXXX`) rather than full SSA/decompilation loop-structuring (e.g., `for`/`while`/`try-catch` graph recovery). Users should inspect Smali via **Jump to Smali** for exact control-flow semantics.
- **DEX Format 041+ / Compact DEX / Hidden API Extensions**: Non-standard or newer DEX versions (outside `035`–`040`) trigger `DEX_UNSUPPORTED_VERSION` warnings and best-effort parsing; reserved/experimental opcodes emit `UNSUPPORTED_OPCODE` diagnostics and `# UNSUPPORTED_OPCODE` / `/* UNSUPPORTED BYTECODE — inspect Smali */` markers.
- **Resource Qualifiers & Plural Edge Cases**: Resource configurations beyond default table entries are reported conservatively; unsupported `Res_value` types are preserved with raw `0x...` hex resource IDs and raw payload labels.
- **Out of Scope for Part 05**: Project-wide full-text code search and explorer (Part 06), reconstructed UI preview, target APK execution, code editing, rebuilding, and signing.

## 4. Deterministic Caching & Storage Layout
- Cache key is SHA-256 of `(extractionVersion, sortedInputArtifactHashes, providerId, providerVersion, limitsSignature, activeMappingSha256)`.
- Cached outputs are stored under `<projectDir>/decompiled/<cacheKey>/` and indexed in Room v5.
- Re-running with identical inputs and mapping hits cache immediately; changing the active mapping, security limit preset, or choosing **Re-run Decompiler** computes/writes a fresh output without corrupting prior usable caches if cancelled or failed.

## 5. Android Device Compatibility
- **Target Range**: `minSdk = 24` through `compileSdk / targetSdk = 36`.
- Pure-Kotlin implementation with zero native JNI binaries or desktop JVM dependencies (`java.nio.ByteBuffer` + standard Kotlin stdlib only), ensuring consistent behavior across arm64-v8a, armeabi-v7a, x86, and x86_64 Android devices.

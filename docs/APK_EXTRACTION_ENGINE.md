# APK Extraction Engine (Part 04)

## Overview
Part 04 extends the Part 03 import and validation pipeline with a safe, incremental, versioned extraction engine (`com.example.extraction`). It extracts and indexes all packaged artifacts needed by future decompilation, resource inspection, and preview reconstruction phases without ever executing target code, installing the APK, or modifying the user's original file.

## Pipeline Architecture
```text
Validated Project (source/ or splits/)
  -> ExtractionPlanner (workspace check, stale staging cleanup, version allocation vN, storage pre-flight)
  -> Streaming Archive Reader (re-validates ZIP signature, EOCD, entry paths, compression method, size/count/ratio limits)
  -> EntryClassifier (Manifest, unbounded Multi-DEX, Resources, Assets, Native Libraries, Other/Unknown)
  -> Atomic Staging (.part -> rename) + SHA-256 Computation + Structured Manifest Decoder
  -> Bounded Concurrent Verification (Semaphore(2))
  -> Atomic Version Promotion (extracted/.staging_vN_<nonce> -> extracted/vN)
  -> Transactional Room Persistence (extraction_reports + extracted_artifacts + project status + session + activity)
```

## App-Private Storage Layout
```text
files/workspaces/<projectId>/
  source/                       # Preserved original private working copy (Part 03)
  splits/                       # Preserved split APKs for .apks / .xapk (Part 03)
  metadata/import_summary.json  # Part 03 import summary
  extracted/
    v1/                         # Immutable completed extraction snapshot v1
      manifest/
        AndroidManifest.xml     # Original binary manifest bytes preserved untouched
        decoded_manifest.json   # Structured decoded manifest summary & limitations
      dex/
        classes.dex
        classes2.dex ...        # Unbounded numbered DEX support
      resources/
        resources.arsc
        res/<preserved tree>    # Full relative path preserved (drawable, mipmap, xml, raw, values, font...)
      assets/<preserved tree>
      native/lib/<abi>/*.so     # Known and unknown ABIs preserved separately
      other/                    # Known metadata (META-INF, kotlin, etc.) and other/unknown/
      extraction_report.json    # Complete artifact manifest & report snapshot
    v2/                         # Subsequent re-extraction snapshot (never overwrites v1 in place)
```

## Safety Guarantees
- Revalidates archive signatures and every entry path against `SafePathValidator` (rejects traversal `..`, absolute `/`, backslashes `\`, Windows drive prefixes `C:`, control chars, excessive depth/length, canonical boundary escapes).
- Enforces configurable `SecurityLimits` (max entry count, max single-entry bytes, max total extracted bytes, max compression ratio above 64 KB floor, and 32 MB free-storage buffer checked both pre-flight and mid-stream).
- Duplicate archive entries never silently overwrite earlier artifacts; distinct duplicates are written to non-colliding `__dup<N>` paths with explicit warnings, while byte-identical metadata duplicates are deduplicated with a warning.
- Failure or cancellation removes temporary `.staging_*` directories in `finally` and never commits dangling database artifact rows.

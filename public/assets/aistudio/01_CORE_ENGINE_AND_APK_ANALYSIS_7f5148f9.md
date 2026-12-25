# REA --- Core Engine and APK Analysis

## Objective

Harden and extend the existing APK/APKS/XAPK intake and static-analysis
pipeline without replacing working parsers or extraction logic
unnecessarily.

## 1. Audit first

Trace the current flow from file picker to validation, hashing, archive
inspection, extraction, artifact registration, DEX parsing, resource
decoding, and project persistence. Identify current limits and
duplicated parsing. Add a pipeline diagram to the baseline audit.

## 2. Intake and archive safety

Support `.apk`, `.apks`, `.xapk`, and explicitly documented supported
archive containers. Validate: - file size and entry count limits; -
compressed and uncompressed size limits and expansion ratio; - path
traversal, absolute paths, drive prefixes, NUL bytes, duplicate
normalized paths, symlink-like entries; - nested archive depth and
recursion limits; - CRC/decompression errors and truncated data; - split
package consistency and base/split relationships; - MIME/extension
mismatch without trusting extension alone.

Use streaming or bounded extraction where feasible. Never extract
outside the project sandbox. Reject or quarantine suspicious entries
with a clear reason. Do not silently skip critical errors.

## 3. APK metadata and manifest

Improve binary AndroidManifest parsing and structured presentation: -
package/application metadata; - min/target/max SDK where present; -
version name/code; - activities, services, receivers, providers; -
exported status and intent filters; - permissions and features; -
debuggable, backup, cleartext/network-security indicators where
derivable.

Preserve raw values and parser warnings. Distinguish declared facts from
inferred risk indicators. Handle malformed XML and unknown attributes
without crashing.

## 4. DEX and Smali

Audit the existing DEX parser before considering external libraries. Add
robust handling for: - multidex and cross-DEX references; -
string/type/prototype/field/method tables; - class hierarchy and method
metadata; - annotations and debug information where supported; -
instruction boundaries, payloads, switch/fill-array data; - malformed
offsets and index bounds; - obfuscated identifiers and
synthetic/compiler-generated constructs.

Smali output must be labeled as disassembly, not original source. A
Java-like view must be labeled reconstructed/pseudocode and must not
imply exact source recovery.

## 5. Resource decoding

Cover ARSC and binary XML with: - resource IDs and type/name
resolution; - locale, density, orientation, SDK and other qualifiers; -
references and unresolved-resource diagnostics; - safe
string/array/style extraction; - bounded drawable/image metadata and
previews.

Do not decode arbitrary content without size and pixel limits. Handle
corrupt image assets gracefully.

## 6. Native libraries and ELF

Inspect ELF headers, architecture/ABI, sections, segments, dynamic
dependencies, exported/imported symbols where supported, and build
identifiers. Validate offsets and sizes before reads. Label absent
symbol tables and stripped binaries accurately. Do not execute native
libraries.

## 7. Cross-artifact index

Build a project-scoped index connecting: - manifest components; - DEX
classes, methods, strings, and references; - resource IDs/names; -
native libraries and symbols; - assets and configuration files.

Every link must carry provenance and confidence. Static call edges are
possible relationships, not proof of runtime execution.

## 8. Engine design

Keep parser contracts typed and versioned. Use Web Workers for expensive
parsing, with message schemas, cancellation, bounded queues, and worker
crash recovery. Do not send huge binary buffers repeatedly; transfer
ownership where safe and keep project data in controlled storage.

## 9. Tests

Create a curated, redistributable fixture set or generated fixtures
for: - valid single APK and multidex APK; - split APK set and XAPK; -
malformed/truncated ZIP; - traversal and duplicate paths; - high
expansion ratio and entry-count abuse; - malformed binary manifest and
resource table; - DEX with payload instructions and bad indices; -
obfuscated and stripped ELF samples; - very large but permitted
assets; - cancellation during extraction and worker termination.

Assert safe failure, stable diagnostics, no sandbox escape, and no
partial project corruption.

## 10. Completion criteria

A parser is not `READY` merely because a screen exists. Mark it tested
only after fixtures cover normal, boundary, and malformed inputs.
Document supported format versions, limitations, resource ceilings, and
unsupported constructs.

# REA --- Advanced Security and Reverse-Engineering Analysis

## Objective

Build evidence-based static analysis that helps users understand APK
structure and security posture without overstating certainty or enabling
unauthorized access.

## 1. Analysis categories

Potential categories: - manifest and component exposure review; -
permission and feature inventory; - exported component and intent-filter
review; - cleartext/network security configuration indicators; -
backup/debuggable/test configuration indicators; - embedded endpoint and
certificate metadata inventory; - insecure configuration patterns in
decoded resources; - native library architecture and imported/exported
symbol review; - obfuscation indicators and mapping-file support; -
binary/resource differences between two user-supplied builds; -
dependency and metadata inventory where evidence is available.

## 2. Findings schema

Each finding should contain: - stable rule ID and rule version; -
severity and confidence; - title and concise explanation; - evidence
with file/offset/line references; - detection method and limitations; -
affected component/artifact; - remediation guidance; - false-positive
considerations.

Never generate a finding without evidence. Distinguish confirmed facts,
heuristics, and missing information.

## 3. Risk scoring

Avoid a single unexplained "security score." If a score is used, publish
the factors, weights, exclusions, confidence, and limitations. Missing
evidence must not be treated as proof of safety.

## 4. Obfuscation and reconstruction

Identify common obfuscation indicators, mapping-file availability,
package/class naming patterns, and metadata loss. Do not promise
original source recovery. Label decompiled Java-like output as
approximate. Keep original DEX/Smali and reconstructed output accessible
side by side.

## 5. Binary comparison

Compare two user-provided artifacts by hashes, package metadata,
manifest, DEX class/method inventories, resource identifiers, native
libraries, and selected assets. Report additions/removals/changes with
evidence. Avoid applying patches automatically.

## 6. Rule quality

Rules must be versioned and tested against positive, negative, and
ambiguous fixtures. Add suppressions with rationale and expiry or scope.
Allow exporting findings as JSON/HTML/Markdown without leaking sensitive
content by default.

## 7. Safety boundaries

Do not implement credential theft, stealth, persistence, payload
deployment, access-control bypass, DRM circumvention, or unauthorized
app modification. Keep the product focused on analysis and authorized
testing.

## 8. Tests

Cover rule precision, false positives, malformed input, missing
evidence, duplicate findings, suppression behavior, export redaction,
version migrations, and comparison determinism.

## 9. Completion criteria

Every finding must be traceable to evidence and a versioned rule. The
interface must clearly distinguish a static indicator from an
exploitable vulnerability or confirmed runtime behavior.

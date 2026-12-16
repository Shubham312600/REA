# APK Inspector Studio --- Part 10: Live Execution-to-Code Mapping

## 1. Mission

Connect genuine runtime events from Part 09 to the most accurate
available code representation from Parts 05--06. When a user selects an
observed event, the editor/explorer should navigate to the corresponding
class, method, instruction, or best available symbol.

This feature must preserve provenance. A mapping is not proof that the
displayed Java-like source is the original source code.

## 2. Evidence hierarchy

Use the strongest available evidence in this order: 1. Exact method
descriptor and DEX identity reported by the instrumentation provider. 2.
Exact DEX method index/class descriptor and instruction offset, when
available. 3. Valid debug/line metadata from the matching DEX. 4.
Explicitly supplied and correctly matched mapping files. 5. Static
symbol relationships with a clearly labelled approximate match. 6. No
mapping when evidence is insufficient.

Never invent a line number, method, stack frame, or instruction offset.
If only a method-level mapping is available, navigate to the method
header and label the precision as method-level.

## 3. Mapping architecture

Create a dedicated mapping service with typed models: -
`RuntimeSymbol` - `CodeSymbol` - `CodeLocation` - `MappingEvidence` -
`MappingPrecision` - `MappingResult` - `MappingDiagnostic`

The service should: - resolve runtime class/method descriptors to stable
project symbol IDs; - verify the event's DEX/module identity; -
translate instruction offsets to Smali locations where possible; - map
to decompiled Java-like documents only when a reliable relationship
exists; - retain ambiguity and multiple candidate matches; - return a
structured "unmapped" result rather than selecting an arbitrary
candidate.

Keep mapping logic out of UI components. Cache mappings using project
artifact identity, decompiler/provider version, mapping-file identity,
and event schema version.

## 4. User experience

When a runtime event is selected: - open the matching code document if a
reliable match exists; - highlight the mapped method or instruction; -
show mapping precision: exact method, exact instruction, source line,
approximate symbol, or unmapped; - show the evidence used and any
limitations; - offer a switch between Java-like decompiled view and
Smali when both are available; - preserve the selected event while
navigating code.

If no exact match exists, show the reason and provide safe candidate
navigation only when candidates are real and clearly labelled. Never
highlight an arbitrary line to make the feature look functional.

## 5. Bidirectional interaction

Where the provider and data support it: - selecting an event navigates
to code; - selecting a code method filters the timeline to events mapped
to that method; - selecting a Smali instruction filters to events with
compatible instruction-offset evidence.

Do not imply that selecting a source line causes execution or that a
highlighted line was necessarily executed unless the runtime provider
actually supplied matching evidence.

## 6. Handling obfuscation and source gaps

-   Preserve obfuscated descriptors as the authoritative runtime
    identity.
-   Apply a user-provided mapping file only after validating its
    package/version/build identity as far as possible.
-   Show original and mapped names side by side when both are known.
-   Do not claim that a mapping file is correct merely because it
    parses.
-   If the APK has no debug information, explain why exact source-line
    mapping may be impossible.
-   For optimized/inlined code, show the provider's actual method
    identity and disclose mapping ambiguity.

## 7. Performance and correctness

-   Resolve symbols asynchronously.
-   Batch map events when possible.
-   Avoid repeatedly parsing the same DEX metadata.
-   Use stable IDs rather than list indexes or display strings.
-   Handle missing classes, stale projects, changed decompiler output,
    and events from a different APK version.
-   Invalidate caches when the project or mapping inputs change.
-   Keep event timestamps and code selection independent so timeline
    scrolling does not cause accidental remapping.

## 8. Tests

Test: - exact descriptor match; - multidex class identity; -
instruction-offset mapping; - line metadata present and absent; - valid
and mismatched mapping files; - obfuscated names; - overloaded
methods; - inlined/optimized ambiguity; - stale event from another APK
version; - unmapped event; - multiple candidate symbols; - mapping cache
invalidation.

## 9. Deliverables

1.  Mapping service and typed evidence models.
2.  Descriptor/DEX/instruction resolution.
3.  Java-like and Smali navigation integration.
4.  Mapping precision and evidence UI.
5.  Bidirectional event/code filtering where supported.
6.  Cache and invalidation strategy.
7.  Automated tests for exact, approximate, ambiguous, and unmapped
    cases.

## 10. Acceptance criteria

-   Every navigation result displays its mapping precision and evidence.
-   Exact mappings use verified identities, not fuzzy name matching.
-   Ambiguous mappings remain ambiguous and are not silently resolved.
-   Missing debug information is reported honestly.
-   Events from another APK build cannot be mapped as if they belonged
    to the current project.
-   The selected event remains identifiable during code navigation.
-   Tests verify correct behavior for multidex, overloads, obfuscation,
    and missing metadata.

## 11. Out of scope

Do not build the full interactive graph/timeline visualization here;
that is Part 11. Do not edit source, patch running processes, or rebuild
APKs.

## 12. Completion report

Document mapping precision levels, supported evidence sources, cache
invalidation, obfuscation limitations, test coverage, and known
ambiguous cases. Do not proceed to Part 11 until build/tests pass and
the user approves.

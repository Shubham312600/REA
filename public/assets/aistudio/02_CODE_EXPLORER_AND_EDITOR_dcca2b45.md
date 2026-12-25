# REA --- Code Explorer and Safe Editor

## Objective

Deliver a fast, trustworthy project workspace for navigating, searching,
reviewing, and safely modifying supported decoded artifacts.

## 1. Preserve and map existing functionality

Inspect current routes, explorer tree, search/index services, editor
components, bookmarks, recents, working-copy model, revision history,
diffing, and draft recovery. Reuse existing components and state stores
where sound. Avoid a second project model.

## 2. Explorer experience

Provide: - project/package tree with lazy expansion; - filters for DEX
classes, Smali, manifest, XML, resources, assets, and native
libraries; - tabs and breadcrumbs; - class/method/resource navigation; -
symbol and string search; - cross-reference panels; - bookmarks, recent
files, and pinned items; - clear indicators for source, reconstructed
view, raw bytes, and generated output.

Virtualize large trees and result lists. Keep keyboard navigation, focus
visibility, screen-reader labels, and responsive layouts.

## 3. Search

Support exact, case-insensitive, and regex search only with safe limits.
Search indexed content incrementally and show: - match count and
truncation state; - file and line/offset; - contextual snippet; - filter
scope; - index freshness and source hash.

Protect against catastrophic regular expressions by limiting input,
execution time, and result count; consider a safe regex engine if
needed. Search cancellation must stop work.

## 4. Editor safety

Allow editing only explicitly supported text formats, such as selected
decoded XML, text resources, and Smali. Keep DEX binaries, ARSC, ELF,
signing material, and unknown binary files read-only unless a separately
tested editor is deliberately added.

Use immutable source artifacts and a working copy. Show: - unsaved
changes; - syntax/structure validation; - diagnostics; - before/after
diff; - revision author/time metadata where available; - save, discard,
and restore actions.

Do not overwrite original imported files.

## 5. Revision and recovery model

Use append-only revision records with content hashes. Commit multi-file
changes transactionally: 1. validate all edits; 2. stage new content; 3.
verify project quota and hashes; 4. atomically publish the new revision
pointer; 5. retain rollback metadata.

Recover drafts after reload/crash without applying them automatically.
Detect stale edits when the source revision changed elsewhere.

## 6. Navigation and evidence

Cross-navigation must preserve source location and explain the
relationship. For example, a manifest component may link to matching DEX
classes, but uncertain matching must be labeled as a heuristic.

## 7. Tests

Cover large projects, empty files, Unicode, long lines, malformed XML,
invalid Smali, stale revision conflicts, multi-file transaction failure,
quota exhaustion, draft recovery, undo/redo, keyboard-only use, and
virtualized-list navigation.

## 8. Completion criteria

No editor action may claim to have modified the original APK. All
changes must be visibly confined to a working copy until the rebuild
pipeline explicitly consumes a validated revision. Every save/commit
must be recoverable and testable.

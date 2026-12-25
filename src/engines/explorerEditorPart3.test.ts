import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { executeIndexedSearch } from './explorerEngine';
import {
  prepareAtomicTransaction,
  buildLineDiff,
  validateArtifactContent,
  createUndoRedoState,
  pushUndoState,
  undoState,
  redoState,
  createInMemoryEditorStore,
  computeSha256Hex,
} from './editorEngine';
import type { SearchIndexEntry, WorkingCopyRevision } from '../core/models';

describe('Phase 3 Code Explorer & Safe Editor Edge Cases', () => {
  it('truncates large search results, reports match counts/duration, and supports cancellation', () => {
    const bigIndex: SearchIndexEntry[] = Array.from({ length: 2000 }, (_, i) => ({
      id: `id_${i}`,
      scope: 'CLASS',
      title: `com.demo.Service${i}`,
      subtitle: 'classes.dex',
      snippet: `public class Service${i} {}`,
      dexFileName: 'classes.dex',
      documentId: `doc_${i}`,
      documentFormat: 'JAVA',
    }));

    const res = executeIndexedSearch(bigIndex, 'Service', new Set(['CLASS']), 'SUBSTRING', false, null, 50);
    assert.equal(res.error, null);
    assert.equal(res.cancelled, false);
    assert.equal(res.totalMatched, 2000);
    assert.equal(res.results.length, 50);
    assert.equal(res.truncated, true);
    assert.ok(res.durationMs >= 0);

    const ac = new AbortController();
    ac.abort();
    const cancelled = executeIndexedSearch(bigIndex, 'Service', new Set(), 'SUBSTRING', false, null, 50, {
      signal: ac.signal,
    });
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.results.length, 0);
  });

  it('detects stale-revision conflicts when expectedParentRevisionId does not match latest revision', async () => {
    const orig = '<resources><string name="app">One</string></resources>';
    const origHash = await computeSha256Hex(orig);

    const existingRev1: WorkingCopyRevision = {
      revisionId: 'rev_1',
      projectId: 'p3',
      artifactId: 'art_1',
      artifactPath: 'res/values/strings.xml',
      format: 'DECODED_XML',
      workingRevisionNumber: 1,
      parentRevisionId: null,
      restoredFromRevisionId: null,
      changeType: 'EDIT',
      timestampEpochMs: 1000,
      originalSha256: origHash,
      contentSha256: await computeSha256Hex(orig),
      byteSize: orig.length,
      content: orig,
      validationStatus: 'VALID',
      diagnosticsCount: 0,
      note: 'Rev 1',
    };

    // Editing from null (original) when rev_1 already exists -> STALE_REVISION
    const staleFromOriginal = await prepareAtomicTransaction(
      'p3',
      [
        {
          artifactId: 'art_1',
          artifactPath: 'res/values/strings.xml',
          format: 'DECODED_XML',
          originalContent: orig,
          originalSha256: origHash,
          newContent: '<resources><string name="app">Two</string></resources>',
          changeType: 'EDIT',
          expectedParentRevisionId: null,
        },
      ],
      2,
      () => existingRev1,
    );
    assert.equal(staleFromOriginal.ok, false);
    if (!staleFromOriginal.ok) {
      assert.equal(staleFromOriginal.code, 'STALE_REVISION');
    }

    // Matching expectedParentRevisionId succeeds cleanly
    const freshTx = await prepareAtomicTransaction(
      'p3',
      [
        {
          artifactId: 'art_1',
          artifactPath: 'res/values/strings.xml',
          format: 'DECODED_XML',
          originalContent: orig,
          originalSha256: origHash,
          newContent: '<resources><string name="app">Two</string></resources>',
          changeType: 'EDIT',
          expectedParentRevisionId: 'rev_1',
        },
      ],
      2,
      () => existingRev1,
    );
    assert.equal(freshTx.ok, true);
  });

  it('handles empty files, Unicode content, long lines, and undo/redo boundaries safely', () => {
    const emptyCheck = validateArtifactContent('res/raw/empty.txt', 'TEXT_RESOURCE', '');
    assert.equal(emptyCheck.status, 'VALID');

    const unicodeXml = '<resources><string name="greeting">こんにちは 🚀 café</string></resources>';
    const unicodeCheck = validateArtifactContent('res/values/strings.xml', 'DECODED_XML', unicodeXml);
    assert.equal(unicodeCheck.status, 'VALID');

    const longLine = `value=${'x'.repeat(10_000)}`;
    const diff = buildLineDiff('value=short', longLine);
    assert.ok(diff.some((d) => d.kind === 'added'));
    assert.ok(diff.some((d) => d.kind === 'removed'));

    // Undo / redo boundaries
    let s = createUndoRedoState('v0');
    assert.equal(undoState(s).present, 'v0');
    s = pushUndoState(s, 'v1');
    s = pushUndoState(s, 'v2');
    s = undoState(s);
    assert.equal(s.present, 'v1');
    s = redoState(s);
    assert.equal(s.present, 'v2');
    // New branch after undo clears future redo stack
    s = undoState(s);
    s = pushUndoState(s, 'v3');
    assert.equal(redoState(s).present, 'v3');
  });

  it('rolls back multi-file transactions cleanly when persistence fails (simulated quota error)', async () => {
    const failingStore = createInMemoryEditorStore({ failOnPersist: () => true });
    const orig = '<resources><string name="a">1</string></resources>';
    const hash = await computeSha256Hex(orig);

    const res = await failingStore.commitTransaction('p_quota', [
      {
        artifactId: 'a1',
        artifactPath: 'res/values/strings.xml',
        format: 'DECODED_XML',
        originalContent: orig,
        originalSha256: hash,
        newContent: '<resources><string name="a">2</string></resources>',
        changeType: 'EDIT',
      },
      {
        artifactId: 'a2',
        artifactPath: 'res/values/other.xml',
        format: 'DECODED_XML',
        originalContent: orig,
        originalSha256: hash,
        newContent: '<resources><string name="a">3</string></resources>',
        changeType: 'EDIT',
      },
    ]);

    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'PERSISTENCE_ERROR');
    assert.equal(await failingStore.getLatestWorkingRevisionNumber('p_quota'), 0);
    assert.equal(await failingStore.getLatestRevision('p_quota', 'a1'), undefined);
  });
});

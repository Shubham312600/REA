import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  NOTE_BODY_MAX_LEN,
  NOTE_TAGS_MAX_COUNT,
  NOTE_TAG_MAX_LEN,
  NOTE_TITLE_MAX_LEN,
  buildUserNoteCreatePayload,
  buildUserNoteUpdatePayload,
  deserializeCloudUserNote,
  isValidNoteId,
  mergeUserNotes,
  normalizeNoteTags,
  normalizeProjectKey,
  type UserNoteRecord,
} from '../features/notes/userNotesCloudSync.ts';
import { hydrateMoreBaksmaliClasses } from '../features/apkBuild/mobileDecompileRouter.ts';
import type { NativeApkBuildBridge } from '../features/apkBuild/nativeApkBuildBridge.ts';

describe('Closure Batch 1 — Owner-Scoped Firestore Notes Sync & Decompiler Pagination', () => {
  it('validates UserNote create/update payloads verbatim against firestore.rules constraints', () => {
    assert.equal(isValidNoteId('note_abc-123'), true);
    assert.equal(isValidNoteId('../bad'), false);
    assert.equal(normalizeProjectKey('com.example.app!@#'), 'com.example.app');

    const badTitle = buildUserNoteCreatePayload(
      { projectKey: 'com.example.app', title: '   ', body: 'ok' },
      'uid_user_1',
    );
    assert.equal(badTitle.ok, false);

    const created = buildUserNoteCreatePayload(
      {
        projectKey: 'com.example.app',
        title: 'A'.repeat(NOTE_TITLE_MAX_LEN + 20),
        body: 'B'.repeat(NOTE_BODY_MAX_LEN + 50),
        tags: ['auth', 'AUTH', 'network', ...Array.from({ length: 12 }, (_, i) => `tag_${i}_${'x'.repeat(50)}`)],
      },
      'uid_user_1',
    );
    assert.equal(created.ok, true);
    if (created.ok) {
      assert.deepEqual(
        Object.keys(created.payload).sort(),
        ['body', 'ownerId', 'projectKey', 'tags', 'title'],
      );
      assert.equal(created.payload.title.length, NOTE_TITLE_MAX_LEN);
      assert.equal(created.payload.body.length, NOTE_BODY_MAX_LEN);
      assert.equal(created.payload.tags.length, NOTE_TAGS_MAX_COUNT);
      assert.ok(created.payload.tags.every((t) => t.length >= 1 && t.length <= NOTE_TAG_MAX_LEN));
    }

    const updated = buildUserNoteUpdatePayload({
      title: 'Updated title',
      body: 'Updated body',
      tags: 'crypto,dex',
    });
    assert.equal(updated.ok, true);
    if (updated.ok) {
      assert.deepEqual(Object.keys(updated.payload).sort(), ['body', 'tags', 'title']);
      assert.deepEqual(updated.payload.tags, normalizeNoteTags(['crypto', 'dex']));
    }
  });

  it('merges local and remote Firestore notes cleanly without losing unsynced offline notes', () => {
    const remoteParsed = deserializeCloudUserNote('note_remote_1', {
      projectKey: 'com.example.app',
      title: 'Remote note',
      body: 'From cloud',
      tags: ['cloud'],
      createdAt: 1000,
      updatedAt: 2000,
    });
    assert.ok(remoteParsed);
    assert.equal(remoteParsed?.syncedToCloud, true);

    const localOnly: UserNoteRecord = {
      noteId: 'note_local_2',
      projectKey: 'com.example.app',
      title: 'Offline note',
      body: 'Local draft',
      tags: ['offline'],
      clientCreatedAtMs: 1500,
      clientUpdatedAtMs: 2500,
      syncedToCloud: false,
    };
    const merged = mergeUserNotes([localOnly], [remoteParsed!]);
    assert.equal(merged.merged.length, 2);
    assert.equal(merged.downloadedCount, 1);
    assert.equal(merged.toUpload.length, 1);
    assert.equal(merged.toUpload[0]?.noteId, 'note_local_2');
  });

  it('hydrates additional pages of baksmali files beyond 200 and fails closed on unsafe paths or unavailable bridge', async () => {
    const allFiles = Array.from({ length: 245 }, (_, i) => ({
      relativePath: `smali_baksmali/classes/pkg/Class${i}.smali`,
      byteSize: 64,
    }));

    const mockBridge = {
      isAvailable: true,
      listBuildSnapshotFiles: async (opts: { scope?: string; prefix?: string; offset?: number; limit?: number }) => {
        assert.equal(opts.scope, 'staging');
        assert.equal(opts.prefix, 'smali_baksmali/classes/');
        const start = opts.offset ?? 0;
        const limit = opts.limit ?? 500;
        const slice = allFiles.slice(start, start + limit);
        return {
          ok: true as const,
          data: {
            files: slice,
            totalFiles: allFiles.length,
            hasMore: start + slice.length < allFiles.length,
          },
        };
      },
      readSnapshotFileChunked: async (opts: { scope?: string; relativePath: string }) => {
        assert.equal(opts.scope, 'staging');
        assert.equal(opts.relativePath.startsWith('staging/'), false);
        return {
          ok: true as const,
          data: {
            relativePath: opts.relativePath,
            bytes: new TextEncoder().encode(`.class public L${opts.relativePath.replace('smali_baksmali/classes/', '').replace('.smali', '')};`),
            totalBytes: 64,
          },
        };
      },
    } as unknown as NativeApkBuildBridge;

    const page2 = await hydrateMoreBaksmaliClasses({
      projectId: 'proj_1',
      snapshotId: 'baksmali_auto',
      outputDirRelativePath: 'staging/smali_baksmali/classes',
      offset: 200,
      pageSize: 200,
      nativeBridge: mockBridge,
    });
    assert.equal(page2.ok, true);
    assert.equal(page2.totalDiscovered, 245);
    assert.equal(page2.loadedCount, 45);
    assert.equal(page2.nextOffset, 245);
    assert.equal(page2.hasMore, false);
    assert.ok(page2.smaliByDescriptor['Lpkg/Class244;']);

    const unsafe = await hydrateMoreBaksmaliClasses({
      projectId: 'proj_1',
      snapshotId: 'baksmali_auto',
      outputDirRelativePath: '../escape',
      offset: 0,
      nativeBridge: mockBridge,
    });
    assert.equal(unsafe.ok, false);
    assert.equal(unsafe.code, 'UNSAFE_PATH');

    const offline = await hydrateMoreBaksmaliClasses({
      projectId: 'proj_1',
      snapshotId: 'baksmali_auto',
      outputDirRelativePath: 'smali_baksmali/classes',
      offset: 0,
      nativeBridge: { isAvailable: false } as NativeApkBuildBridge,
    });
    assert.equal(offline.ok, false);
    assert.equal(offline.code, 'NATIVE_BRIDGE_UNAVAILABLE');
  });

  it('wires ProjectNotesPanel into ProjectDetailScreen and Load more pagination into DecompilerScreen', () => {
    const projectDetail = readFileSync('src/screens/ProjectDetailScreen.tsx', 'utf8');
    assert.match(projectDetail, /ProjectNotesPanel/);

    const decompilerScreen = readFileSync('src/screens/DecompilerScreen.tsx', 'utf8');
    assert.match(decompilerScreen, /hydrateMoreBaksmaliClasses/);
    assert.match(decompilerScreen, /pendingBaksmaliPages/);
    assert.match(decompilerScreen, /Load more \(\$\{remaining\} remaining\)/);
  });
});

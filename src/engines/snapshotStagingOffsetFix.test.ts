import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { executeReaTool, type ReaToolContext } from '../features/ai/reaToolExecutor.ts';
import {
  createNativeApkBuildBridge,
  MAX_NATIVE_SNAPSHOT_CHUNK_BYTES,
  type NativeApkBuildBridge,
  type ReaApkBuilderCapacitorPlugin,
  type ReaWorkspaceCapacitorPlugin,
} from '../features/apkBuild/nativeApkBuildBridge.ts';
import type { ApkProject } from '../types.ts';

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeProject(): ApkProject {
  return {
    id: 'proj_staging_test',
    name: 'SampleApp.apk',
    packageName: 'com.example.sample',
    versionName: '1.0.0',
    versionCode: 1,
    sizeBytes: 1024,
    importedAt: '2027-01-01T00:00:00.000Z',
    fileKind: 'APK',
    status: 'READY',
    files: [],
    manifestSummary: {
      packageName: 'com.example.sample',
      versionName: '1.0.0',
      versionCode: '1',
      minSdkVersion: '26',
      targetSdkVersion: '35',
      debuggable: true,
      permissions: [],
      activities: [],
      services: [],
      receivers: [],
      providers: [],
    },
    diagnostics: [],
    notes: [],
  } as unknown as ApkProject;
}

function makeNativeWorkspaceSimulator(opts?: {
  corruptFinalOffset?: boolean;
  corruptFinalSha?: boolean;
  recordedWrites?: Array<{ relativePath: string; offsetBytes: unknown; isFinal: boolean; size: number }>;
}) {
  const files = new Map<string, Uint8Array>();

  const workspace: Partial<ReaWorkspaceCapacitorPlugin> = {
    async writeBuildSnapshotChunk(req) {
      // Simulate strict native parseNonNegativeLongArg (accepts safe JS integers >= 0).
      if (
        typeof req.offsetBytes !== 'number' ||
        !Number.isSafeInteger(req.offsetBytes) ||
        req.offsetBytes < 0
      ) {
        const err = new Error('offsetBytes must be >= 0.') as Error & { code: string };
        err.code = 'INVALID_INPUT';
        throw err;
      }

      const chunk = new Uint8Array(Buffer.from(req.dataBase64, 'base64'));
      if (chunk.byteLength === 0) {
        const err = new Error('dataBase64 chunk must be non-empty.') as Error & { code: string };
        err.code = 'INVALID_INPUT';
        throw err;
      }
      if (chunk.byteLength > MAX_NATIVE_SNAPSHOT_CHUNK_BYTES) {
        const err = new Error('Chunk exceeds 512 KiB maximum.') as Error & { code: string };
        err.code = 'PAYLOAD_TOO_LARGE';
        throw err;
      }

      const targetRel = `projects/${req.projectId}/builds/${req.snapshotId}/staging/${req.relativePath}`;
      opts?.recordedWrites?.push({
        relativePath: req.relativePath,
        offsetBytes: req.offsetBytes,
        isFinal: Boolean(req.isFinal),
        size: chunk.byteLength,
      });

      const prev = files.get(targetRel) ?? new Uint8Array(0);
      if (req.offsetBytes !== prev.byteLength) {
        const err = new Error(
          `Chunk offset mismatch (expected=${prev.byteLength}, got=${req.offsetBytes}). Resume from currentOffsetBytes.`,
        ) as Error & { code: string };
        err.code = 'OFFSET_MISMATCH';
        throw err;
      }

      const next = new Uint8Array(prev.byteLength + chunk.byteLength);
      next.set(prev, 0);
      next.set(chunk, prev.byteLength);
      files.set(targetRel, next);

      const digest = req.isFinal ? sha256Hex(next) : undefined;
      if (req.isFinal && req.expectedSha256 && digest !== req.expectedSha256.toLowerCase()) {
        files.delete(targetRel);
        const err = new Error('Final snapshot file SHA-256 mismatch.') as Error & { code: string };
        err.code = 'HASH_MISMATCH';
        throw err;
      }

      return {
        written: true,
        relativePath: targetRel,
        bytesWritten: chunk.byteLength,
        currentOffsetBytes: opts?.corruptFinalOffset && req.isFinal ? next.byteLength + 1 : next.byteLength,
        finalized: Boolean(req.isFinal),
        ...(digest
          ? { sha256Hex: opts?.corruptFinalSha ? '0'.repeat(64) : digest }
          : {}),
        evidenceType: 'OBSERVED_DEVICE',
      };
    },
  };

  const bridge = createNativeApkBuildBridge({
    isNativeAvailable: true,
    plugins: {
      apkBuilder: {} as ReaApkBuilderCapacitorPlugin,
      workspace: workspace as ReaWorkspaceCapacitorPlugin,
    },
  });

  return { bridge, files };
}

function makeToolCtx(nativeBuildBridge: NativeApkBuildBridge, apkBytes: Uint8Array | null): ReaToolContext {
  const project = makeProject();
  return {
    projects: [project],
    activeProject: project,
    activeProjectId: project.id,
    activeFilePath: null,
    activeFileContent: '',
    searchQuery: '',
    activities: [],
    selectProject: () => {},
    openFile: () => {},
    navigate: () => {},
    runSearch: () => {},
    recordActivity: () => {},
    nativeBuildBridge,
    loadProjectApkBytes: async () => apkBytes,
  } as unknown as ReaToolContext;
}

describe('APK Snapshot Staging Offset Fix (ReaWorkspacePlugin + native_stage_snapshot)', () => {
  it('replaces broken Capacitor call.getLong("offsetBytes") with strict parseNonNegativeLongArg and hardens writes', () => {
    const kt = fs.readFileSync(path.resolve('native/android/plugins/ReaWorkspacePlugin.kt'), 'utf8');

    // Must NOT use Capacitor's PluginCall.getLong("offsetBytes") which returns null for JSON integers < 2 GiB
    assert.doesNotMatch(kt, /call\.getLong\("offsetBytes"\)/);
    assert.match(kt, /private fun parseNonNegativeLongArg\(call: PluginCall, name: String\): Long\?/);
    assert.match(kt, /is Int -> if \(raw >= 0\) raw\.toLong\(\) else null/);
    assert.match(kt, /is Long -> if \(raw >= 0L\) raw else null/);
    assert.match(kt, /is Double -> if/);
    assert.match(kt, /synchronized\(snapshotWriteLock\)/);
    assert.match(kt, /INSUFFICIENT_STORAGE/);
    assert.match(kt, /targetFile\.delete\(\)/);
    assert.match(kt, /OFFSET_MISMATCH/);
    assert.match(kt, /HASH_MISMATCH/);
    assert.match(kt, /offsetBytes must be >= 0\./);
  });

  it('stages multi-chunk base APK and normalized files via native_stage_snapshot without double staging/ nesting', async () => {
    const apkBytes = new Uint8Array(MAX_NATIVE_SNAPSHOT_CHUNK_BYTES * 2 + 17_321);
    for (let i = 0; i < apkBytes.byteLength; i += 97) apkBytes[i] = i & 0xff;
    const expectedSha = sha256Hex(apkBytes);

    const recordedWrites: Array<{ relativePath: string; offsetBytes: unknown; isFinal: boolean; size: number }> = [];
    const { bridge, files } = makeNativeWorkspaceSimulator({ recordedWrites });
    const ctx = makeToolCtx(bridge, apkBytes);

    const res = await executeReaTool(ctx, 'native_stage_snapshot', {
      projectId: 'proj_staging_test',
      snapshotId: 'snap_fix_1',
      includeBaseApk: true,
      files: [{ relativePath: 'staging/smali/Main.smali', content: '.class public LMain;' }],
    });

    assert.equal(res.ok, true);
    const baseWrites = recordedWrites.filter((w) => w.relativePath === 'base.apk');
    assert.equal(baseWrites.length, 3);
    assert.deepEqual(
      baseWrites.map((w) => w.offsetBytes),
      [0, MAX_NATIVE_SNAPSHOT_CHUNK_BYTES, MAX_NATIVE_SNAPSHOT_CHUNK_BYTES * 2],
    );
    assert.deepEqual(
      baseWrites.map((w) => w.isFinal),
      [false, false, true],
    );

    // Must land directly under staging/base.apk and staging/smali/Main.smali (never staging/staging/)
    assert.ok(files.has('projects/proj_staging_test/builds/snap_fix_1/staging/base.apk'));
    assert.ok(files.has('projects/proj_staging_test/builds/snap_fix_1/staging/smali/Main.smali'));
    assert.equal(files.has('projects/proj_staging_test/builds/snap_fix_1/staging/staging/base.apk'), false);
    assert.equal(
      sha256Hex(files.get('projects/proj_staging_test/builds/snap_fix_1/staging/base.apk')!),
      expectedSha,
    );
  });

  it('rejects empty inputs, offset mismatches, SHA-256 mismatches, and traversal paths', async () => {
    const sample = new Uint8Array(4096).fill(7);

    // Empty payload
    const emptySim = makeNativeWorkspaceSimulator();
    const emptyRes = await emptySim.bridge.writeSnapshotFileChunked({
      projectId: 'proj_staging_test',
      snapshotId: 'snap_empty',
      relativePath: 'base.apk',
      bytes: new Uint8Array(0),
    });
    assert.equal(emptyRes.ok, false);
    if (!emptyRes.ok) assert.equal(emptyRes.code, 'INVALID_INPUT');

    // Offset mismatch reported by native writer
    const mismatchSim = makeNativeWorkspaceSimulator({ corruptFinalOffset: true });
    const mismatchRes = await mismatchSim.bridge.writeSnapshotFileChunked({
      projectId: 'proj_staging_test',
      snapshotId: 'snap_off',
      relativePath: 'base.apk',
      bytes: sample,
    });
    assert.equal(mismatchRes.ok, false);
    if (!mismatchRes.ok) assert.equal(mismatchRes.code, 'OFFSET_MISMATCH');

    // Hash mismatch reported by native writer
    const hashSim = makeNativeWorkspaceSimulator({ corruptFinalSha: true });
    const hashRes = await hashSim.bridge.writeSnapshotFileChunked({
      projectId: 'proj_staging_test',
      snapshotId: 'snap_hash',
      relativePath: 'base.apk',
      bytes: sample,
    });
    assert.equal(hashRes.ok, false);
    if (!hashRes.ok) assert.equal(hashRes.code, 'HASH_MISMATCH');

    // Traversal attempts including staging/../escape.txt
    const safeSim = makeNativeWorkspaceSimulator();
    const ctx = makeToolCtx(safeSim.bridge, null);
    for (const badRel of ['../escape.txt', 'staging/../escape.txt']) {
      const travRes = await executeReaTool(ctx, 'native_stage_snapshot', {
        projectId: 'proj_staging_test',
        snapshotId: 'snap_trav',
        includeBaseApk: false,
        files: [{ relativePath: badRel, content: 'bad' }],
      });
      assert.equal(travRes.ok, false);
      assert.equal((travRes.data as { code?: string }).code, 'UNSAFE_PATH');
    }
  });
});

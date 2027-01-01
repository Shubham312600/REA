import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import {
  extractAndDecodeArchive,
  isExtractionWorkerDecodedPayload,
  isExtractionWorkerRequest,
} from './extractionWorkerHelpers.ts';
import { extractArchiveWithWorker } from './extractionWorkerClient.ts';
import { inspectCapabilities } from '../core/capabilities.ts';

describe('Batch 4 — Web Worker extraction, Dockerfile & docs sync', () => {
  it('validates extraction worker request and response schemas strictly', () => {
    assert.equal(
      isExtractionWorkerRequest({
        task: 'extractArchive',
        requestId: 1,
        containerType: 'APK',
        archiveBytes: new Uint8Array([1, 2, 3]),
      }),
      true,
    );
    assert.equal(isExtractionWorkerRequest(null), false);
    assert.equal(
      isExtractionWorkerRequest({
        task: 'other',
        requestId: 1,
        containerType: 'APK',
        archiveBytes: new Uint8Array([1]),
      }),
      false,
    );
    assert.equal(
      isExtractionWorkerRequest({
        task: 'extractArchive',
        requestId: -1,
        containerType: 'APK',
        archiveBytes: new Uint8Array([1]),
      }),
      false,
    );
    assert.equal(
      isExtractionWorkerRequest({
        task: 'extractArchive',
        requestId: 1,
        containerType: 'ZIP',
        archiveBytes: new Uint8Array([1]),
      }),
      false,
    );
    assert.equal(
      isExtractionWorkerRequest({
        task: 'extractArchive',
        requestId: 1,
        containerType: 'APK',
        archiveBytes: [1, 2, 3],
      }),
      false,
    );

    assert.equal(
      isExtractionWorkerDecodedPayload({ entries: {}, manifestOverview: null }),
      true,
    );
    assert.equal(
      isExtractionWorkerDecodedPayload({ entries: [], manifestOverview: null }),
      false,
    );
  });

  it('extracts APK and split APKS containers cleanly and rejects splits missing a base APK', () => {
    const apkBytes = zipSync({
      'classes.dex': strToU8('dex-stub'),
      'res/layout/activity_main.xml': strToU8('<LinearLayout/>'),
    });

    const apkRes = extractAndDecodeArchive('APK', apkBytes);
    assert.equal(apkRes.ok, true);
    if (apkRes.ok) {
      assert.ok(apkRes.payload.entries['classes.dex']);
      assert.ok(apkRes.payload.entries['res/layout/activity_main.xml']);
      assert.equal(apkRes.payload.manifestOverview, null);
    }

    const apksBytes = zipSync({
      'base.apk': apkBytes,
      'config.en.apk': zipSync({ 'resources.arsc': strToU8('arsc') }),
    });
    const splitRes = extractAndDecodeArchive('APKS', apksBytes);
    assert.equal(splitRes.ok, true);
    if (splitRes.ok) {
      assert.ok(splitRes.payload.entries['classes.dex']);
    }

    const emptySplit = zipSync({ 'readme.txt': strToU8('no apk here') });
    const badRes = extractAndDecodeArchive('XAPK', emptySplit);
    assert.equal(badRes.ok, false);
    if (!badRes.ok) {
      assert.equal(badRes.code, 'NO_BASE_APK');
    }
  });

  it('falls back safely when Web Worker is unavailable and respects AbortSignal', async () => {
    const apkBytes = zipSync({
      'assets/info.txt': strToU8('hello worker'),
    });

    const normal = await extractArchiveWithWorker('APK', apkBytes);
    assert.equal(normal.ok, true);
    if (normal.ok) {
      assert.equal(normal.usedWorker, false);
      assert.ok(normal.payload.entries['assets/info.txt']);
    }

    const controller = new AbortController();
    controller.abort();
    const aborted = await extractArchiveWithWorker('APK', apkBytes, controller.signal);
    assert.equal(aborted.ok, true);
    if (aborted.ok) {
      assert.equal(Object.keys(aborted.payload.entries).length, 0);
    }
  });

  it('wires extraction worker client into both ProjectDetailScreen and AI tool executor', () => {
    const detailScreen = fs.readFileSync('src/screens/ProjectDetailScreen.tsx', 'utf8');
    const aiExecutor = fs.readFileSync('src/features/ai/reaToolExecutor.ts', 'utf8');
    assert.match(detailScreen, /runArtifactExtractionWithWorker/);
    assert.match(aiExecutor, /runArtifactExtractionWithWorker/);
  });

  it('upgrades server/rebuild/Dockerfile to Node 22+ with pinned baksmali/smali wrappers', () => {
    const dockerfile = fs.readFileSync('server/rebuild/Dockerfile', 'utf8');
    assert.match(dockerfile, /NODE_MAJOR=22/);
    assert.match(dockerfile, /nodesource/);
    assert.match(dockerfile, /SMALI_VERSION=3\.0\.10/);
    assert.match(dockerfile, /\/usr\/local\/bin\/apktool/);
    assert.match(dockerfile, /\/usr\/local\/bin\/baksmali/);
    assert.match(dockerfile, /\/usr\/local\/bin\/smali/);
    assert.match(dockerfile, /USER rea/);
    assert.match(dockerfile, /TSX_VERSION=4\.23\.16/);
    assert.match(dockerfile, /CMD \["tsx", "server\/rebuild\/hostServer\.ts"\]/);
    assert.equal(/REA_REBUILD_BEARER_TOKEN=/.test(dockerfile), false);
  });

  it('keeps capabilities, ARCHITECTURE.md, and RELEASE_CHECKLIST.md in parity with disk', () => {
    const pluginFiles = fs
      .readdirSync('native/android/plugins')
      .filter((f) => f.endsWith('.kt'));
    assert.equal(pluginFiles.length, 10);

    const caps = inspectCapabilities();
    const extraction = caps.find((c) => c.id === 'cap_extraction_engine');
    const actual = caps.find((c) => c.id === 'cap_actual_preview');
    assert.match(extraction?.platform ?? '', /Web Worker/);
    assert.equal(extraction?.readinessStatus, 'READY_TESTED');
    assert.match(actual?.summary ?? '', /Ten reproducible Kotlin Capacitor plugins/);

    const archDoc = fs.readFileSync('docs/ARCHITECTURE.md', 'utf8');
    assert.match(archDoc, /10 Kotlin plugins/);
    assert.match(archDoc, /extractionWorker\.ts/);
    assert.match(archDoc, /decompilerWorker\.ts/);
    assert.match(archDoc, /callGraphLayoutWorker\.ts/);

    const checklist = fs.readFileSync('docs/RELEASE_CHECKLIST.md', 'utf8');
    assert.match(checklist, /extractionWorker\.ts/);
    assert.match(checklist, /decompilerWorker\.ts/);
    assert.match(checklist, /callGraphLayoutWorker\.ts/);
    assert.equal(/530\/530/.test(checklist), false);
  });
});

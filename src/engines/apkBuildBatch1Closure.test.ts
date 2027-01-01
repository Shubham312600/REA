import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
import {
  buildProjectIntelligenceGraph,
  INTELLIGENCE_NODE_KINDS,
  resolveNodeInspectorTarget,
  upsertIntelligenceNodesAndEdges,
} from '../features/analysis/projectIntelligenceGraph';
import { buildApkDigitalTwin } from '../features/apkBuild/apkDigitalTwin';
import { extractApkInventory } from '../features/apkBuild/apkInventory';
import { packApkArchive } from '../features/apkBuild/apkPackager';
import { extractAndDecodeArchive } from './extractionWorkerHelpers';
import {
  freezeBuildSnapshotFromEditor,
  getEditorRevisionSnapshotSummary,
} from '../core/editorStorage';

const enc = (s: string) => new TextEncoder().encode(s);

describe('APK Build Batch 1 Closure: Snapshots, Intake Inventory & Digital Twin', () => {
  it('enforces ReaWorkspacePlugin.kt writeBuildSnapshotChunk static hygiene and version 1.4.0', () => {
    const ktPath = path.resolve('native/android/plugins/ReaWorkspacePlugin.kt');
    const source = fs.readFileSync(ktPath, 'utf8');

    assert.match(source, /put\("pluginVersion", "1\.4\.0"\)/);
    assert.match(source, /put\("writeBuildSnapshotChunk"\)/);
    assert.match(source, /put\("readBuildSnapshotChunk"\)/);
    assert.match(source, /put\("listBuildSnapshotFiles"\)/);
    assert.match(source, /@PluginMethod\s+fun writeBuildSnapshotChunk\(call: PluginCall\)/);
    assert.match(source, /512\s*\*\s*1024/);
    assert.match(source, /OFFSET_MISMATCH/);
    assert.match(source, /HASH_MISMATCH/);
    assert.match(source, /resolveSafeChild\(/);
    assert.match(source, /BUILD_SNAPSHOT_CREATE/);

    // Ensure writeBuildSnapshotChunk calls the local computeSha256 helper (not computeFileSha256).
    assert.doesNotMatch(source, /\bcomputeFileSha256\b/);
    assert.match(source, /computeSha256\(targetFile\)\.second/);

    // Verify strict zero-shell / no-exec policy in the plugin.
    assert.doesNotMatch(source, /\bRuntime\.getRuntime\(\)\.exec\b/);
    assert.doesNotMatch(source, /\bProcessBuilder\b/);
    assert.doesNotMatch(source, /\b\/system\/bin\/sh\b/);
  });

  it('exports editorStorage snapshot freeze and summary helpers delegating to createImmutableBuildSnapshot', () => {
    assert.equal(typeof freezeBuildSnapshotFromEditor, 'function');
    assert.equal(typeof getEditorRevisionSnapshotSummary, 'function');

    const storagePath = path.resolve('src/core/editorStorage.ts');
    const source = fs.readFileSync(storagePath, 'utf8');
    assert.match(source, /import\s+\{[\s\S]*createImmutableBuildSnapshot[\s\S]*\}\s+from\s+'\.\.\/features\/apkBuild\/buildSnapshotManager'/);
    assert.match(source, /return createImmutableBuildSnapshot\(\{/);
  });

  it('attaches accurate inventorySummary in extractAndDecodeArchive worker helper', () => {
    const syntheticApk = zipSync({
      'AndroidManifest.xml': enc('axml-placeholder'),
      'resources.arsc': enc('arsc-bytes'),
      'classes.dex': enc('dex-1'),
      'classes2.dex': enc('dex-2'),
      'lib/arm64-v8a/libcore.so': enc('so-arm64'),
      'lib/armeabi-v7a/libcore.so': enc('so-armv7'),
      'META-INF/CERT.RSA': enc('sig'),
      'META-INF/MANIFEST.MF': enc('mf'),
      'assets/config.json': enc('{}'),
    });

    const decoded = extractAndDecodeArchive('APK', syntheticApk);
    assert.equal(decoded.ok, true);
    if (!decoded.ok) return;

    const summary = decoded.payload.inventorySummary;
    assert.ok(summary);
    assert.equal(summary.entryCount, 9);
    assert.equal(summary.dexCount, 2);
    assert.deepEqual(summary.nativeAbis, ['arm64-v8a', 'armeabi-v7a']);
    assert.equal(summary.storedCount, 3); // resources.arsc + 2 native .so libs
    assert.equal(summary.signatureMetaCount, 2); // CERT.RSA + MANIFEST.MF
  });

  it('wires extractApkInventory into apkEngine.ts runArtifactExtraction', () => {
    const enginePath = path.resolve('src/engines/apkEngine.ts');
    const source = fs.readFileSync(enginePath, 'utf8');
    assert.match(
      source,
      /import\s+\{\s*extractApkInventory\s*\}\s+from\s+'\.\.\/features\/apkBuild\/apkInventory'/,
    );
    assert.match(source, /await extractApkInventory\(baseApkBytesForInventory/);
    assert.match(source, /inventoryDigestSha256/);
    assert.match(source, /inventorySummary/);
  });

  it('expands ProjectIntelligenceGraph with 5 new node kinds, provenance counts, and monotonic edge upgrades', () => {
    for (const kind of ['field', 'resource_id', 'asset', 'native_lib', 'build_artifact'] as const) {
      assert.ok(INTELLIGENCE_NODE_KINDS.includes(kind), `Missing node kind: ${kind}`);
    }

    const graph = buildProjectIntelligenceGraph({
      projectId: 'proj_b1',
      packageName: 'com.example.batch1',
      dexModules: [{ name: 'classes.dex', sourceLocation: 'classes.dex' }],
      classes: [{ name: 'com.example.App', dexName: 'classes.dex', sourceLocation: 'smali/App.smali' }],
      methods: [
        { id: 'App.a', className: 'com.example.App', signature: 'a()V', sourceLocation: 'smali/App.smali' },
        { id: 'App.b', className: 'com.example.App', signature: 'b()V', sourceLocation: 'smali/App.smali' },
        { id: 'App.c', className: 'com.example.App', signature: 'c()V', sourceLocation: 'smali/App.smali' },
      ],
      fields: [
        { id: 'App.token', className: 'com.example.App', name: 'token', descriptor: 'Ljava/lang/String;', sourceLocation: 'smali/App.smali' },
      ],
      resourceIds: [
        { idHex: '0x7f080001', name: 'ic_launcher', type: 'drawable', sourceLocation: 'resources.arsc' },
      ],
      assets: [{ path: 'assets/data.json', sizeBytes: 128 }],
      nativeLibs: [{ path: 'lib/arm64-v8a/libnative.so', abi: 'arm64-v8a', sourceLocation: 'lib/arm64-v8a/libnative.so' }],
      buildArtifacts: [{ id: 'art_1', label: 'rebuilt-unsigned.apk', sha256: 'abc123', sourceLocation: 'builds/rebuilt-unsigned.apk' }],
      calls: [
        { fromMethodId: 'App.a', toMethodId: 'App.b', provenance: 'DYNAMIC', sourceLocation: 'runtime/trace.json' },
        { fromMethodId: 'App.b', toMethodId: 'App.c', provenance: 'AI_HYPOTHESIZED', sourceLocation: 'ai/hypothesis.json' },
      ],
      nowIso: '2026-12-30T00:00:00.000Z',
    });

    assert.equal(graph.dynamicEdgeCount, 1);
    assert.equal(graph.aiHypothesizedEdgeCount, 1);
    assert.ok(graph.nodes.some((n) => n.kind === 'field'));
    assert.ok(graph.nodes.some((n) => n.kind === 'resource_id'));
    assert.ok(graph.nodes.some((n) => n.kind === 'asset'));
    assert.ok(graph.nodes.some((n) => n.kind === 'native_lib'));
    assert.ok(graph.nodes.some((n) => n.kind === 'build_artifact'));

    // Verify inspector screen routing for all 5 new node kinds.
    assert.equal(resolveNodeInspectorTarget({ id: '1', kind: 'field', label: 'f', sourceLocation: 'a' }).screen, 'DECOMPILER');
    assert.equal(resolveNodeInspectorTarget({ id: '2', kind: 'resource_id', label: 'r', sourceLocation: 'a' }).screen, 'EXPLORER');
    assert.equal(resolveNodeInspectorTarget({ id: '3', kind: 'asset', label: 'as', sourceLocation: 'a' }).screen, 'EXPLORER');
    assert.equal(resolveNodeInspectorTarget({ id: '4', kind: 'native_lib', label: 'nl', sourceLocation: 'a' }).screen, 'ADVANCED_TOOLS');
    assert.equal(resolveNodeInspectorTarget({ id: '5', kind: 'build_artifact', label: 'ba', sourceLocation: 'a' }).screen, 'PROJECT_DASHBOARD');

    // Verify lower-confidence edges never overwrite EXTRACTED or DYNAMIC edges.
    const dynamicEdge = graph.edges.find((e) => e.provenance === 'DYNAMIC');
    assert.ok(dynamicEdge);
    const downgraded = upsertIntelligenceNodesAndEdges(
      graph,
      [],
      [{ ...dynamicEdge, provenance: 'INFERRED', sourceLocation: 'heuristic.txt' }],
    );
    assert.equal(
      downgraded.edges.find((e) => e.id === dynamicEdge.id)?.provenance,
      'DYNAMIC',
    );
    const downgradedAi = upsertIntelligenceNodesAndEdges(
      downgraded,
      [],
      [{ ...dynamicEdge, provenance: 'AI_HYPOTHESIZED', sourceLocation: 'ai.txt' }],
    );
    assert.equal(
      downgradedAi.edges.find((e) => e.id === dynamicEdge.id)?.provenance,
      'DYNAMIC',
    );
  });

  it('emits native_lib, asset, resource_id, field, and build_artifact nodes in buildApkDigitalTwin', async () => {
    const packed = await packApkArchive([
      { path: 'AndroidManifest.xml', data: enc('axml') },
      { path: 'resources.arsc', data: enc('arsc') },
      { path: 'classes.dex', data: enc('dex1') },
      { path: 'lib/arm64-v8a/libcore.so', data: enc('so-arm64') },
      { path: 'assets/config.json', data: enc('{}') },
    ]);
    assert.equal(packed.ok, true);
    if (!packed.ok) return;

    const inv = await extractApkInventory(packed.apkBytes);
    assert.equal(inv.ok, true);
    if (!inv.ok) return;

    const twin = buildApkDigitalTwin({
      projectId: 'proj_twin',
      packageName: 'com.example.twin',
      inventory: inv,
      classes: [{ name: 'com.example.Main', dexName: 'classes.dex', sourceLocation: 'smali/Main.smali' }],
      fields: [{ id: 'Main.flag', className: 'com.example.Main', name: 'flag', descriptor: 'Z', sourceLocation: 'smali/Main.smali' }],
      buildArtifacts: [{ id: 'out_1', label: 'candidate.apk', sha256: 'deadbeef', sourceLocation: 'builds/candidate.apk' }],
      methods: [
        { id: 'Main.a', className: 'com.example.Main', signature: 'a()V', sourceLocation: 'smali/Main.smali' },
        { id: 'Main.b', className: 'com.example.Main', signature: 'b()V', sourceLocation: 'smali/Main.smali' },
      ],
      calls: [
        { fromMethodId: 'Main.a', toMethodId: 'Main.b', provenance: 'DYNAMIC', sourceLocation: 'trace' },
      ],
      nowIso: '2026-12-30T00:00:00.000Z',
    });

    assert.equal(twin.summary.dynamicEdgeCount, 1);
    assert.equal(twin.summary.aiHypothesizedEdgeCount, 0);
    assert.ok(twin.graph.nodes.some((n) => n.kind === 'native_lib' && n.label === 'lib/arm64-v8a/libcore.so'));
    assert.ok(twin.graph.nodes.some((n) => n.kind === 'asset' && n.label === 'assets/config.json'));
    assert.ok(twin.graph.nodes.some((n) => n.kind === 'resource_id' && n.label === 'resources.arsc'));
    assert.ok(twin.graph.nodes.some((n) => n.kind === 'field'));
    assert.ok(twin.graph.nodes.some((n) => n.kind === 'build_artifact'));
  });
});

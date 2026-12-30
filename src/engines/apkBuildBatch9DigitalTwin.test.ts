import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { packApkArchive } from '../features/apkBuild/apkPackager';
import { extractApkInventory } from '../features/apkBuild/apkInventory';
import {
  buildApkDigitalTwin,
  diffApkDigitalTwins,
  queryDigitalTwinDependents,
} from '../features/apkBuild/apkDigitalTwin';

const enc = (s: string) => new TextEncoder().encode(s);

describe('APK Build Batch 9: APK Digital Twin & Intelligence Graph Extension', () => {
  it('builds a digital twin reusing ProjectIntelligenceGraph with inventory, ABIs, and call edges', async () => {
    const packed = await packApkArchive([
      { path: 'AndroidManifest.xml', data: enc('axml') },
      { path: 'resources.arsc', data: enc('arsc') },
      { path: 'classes.dex', data: enc('dex1') },
      { path: 'lib/arm64-v8a/libcore.so', data: enc('so-arm64') },
      { path: 'res/layout/activity_main.xml', data: enc('<LinearLayout/>') },
      { path: 'assets/config.json', data: enc('{}') },
    ]);
    assert.equal(packed.ok, true);
    if (!packed.ok) return;

    const inv = await extractApkInventory(packed.apkBytes);
    assert.equal(inv.ok, true);
    if (!inv.ok) return;

    const twin = buildApkDigitalTwin({
      projectId: 'proj_1',
      packageName: 'com.example.rea',
      inventory: inv,
      classes: [{ name: 'com.example.MainActivity', dexName: 'classes.dex', sourceLocation: 'smali/com/example/MainActivity.smali' }],
      methods: [
        { id: 'MainActivity.onCreate', className: 'com.example.MainActivity', signature: 'onCreate()V', sourceLocation: 'smali/com/example/MainActivity.smali' },
        { id: 'MainActivity.render', className: 'com.example.MainActivity', signature: 'render()V', sourceLocation: 'smali/com/example/MainActivity.smali' },
      ],
      calls: [
        {
          fromMethodId: 'MainActivity.onCreate',
          toMethodId: 'MainActivity.render',
          provenance: 'EXTRACTED',
          sourceLocation: 'smali/com/example/MainActivity.smali',
        },
      ],
      manifestComponents: [
        { name: 'com.example.MainActivity', componentType: 'activity', exported: true, sourceLocation: 'AndroidManifest.xml' },
      ],
      nowIso: '2026-12-30T00:00:00.000Z',
    });

    assert.equal(twin.summary.dexCount, 1);
    assert.equal(twin.summary.nativeAbiCount, 1);
    assert.equal(twin.summary.resourceCount, 2);
    assert.equal(twin.summary.manifestComponentCount, 1);
    assert.ok(twin.entryNodeIdsByPath['classes.dex']);
    assert.ok(twin.entryNodeIdsByPath['res/layout/activity_main.xml']);
    assert.ok(twin.summary.extractedEdgeCount > 0);

    // Traverse downstream from classes.dex -> MainActivity -> onCreate -> render
    const deps = queryDigitalTwinDependents(twin, twin.entryNodeIdsByPath['classes.dex'], 4);
    assert.ok(deps.some((d) => d.node.label === 'com.example.MainActivity'));
    assert.ok(deps.some((d) => d.node.label === 'onCreate()V'));
    assert.ok(deps.some((d) => d.node.label === 'render()V'));
  });

  it('diffs baseline vs candidate digital twins accurately across DEX, ABI, and node changes', async () => {
    const basePacked = await packApkArchive([
      { path: 'AndroidManifest.xml', data: enc('axml') },
      { path: 'classes.dex', data: enc('dex1') },
      { path: 'lib/arm64-v8a/libcore.so', data: enc('so-arm64') },
    ]);
    const candPacked = await packApkArchive([
      { path: 'AndroidManifest.xml', data: enc('axml') },
      { path: 'classes.dex', data: enc('dex1') },
      { path: 'classes2.dex', data: enc('dex2-new') },
      { path: 'lib/arm64-v8a/libcore.so', data: enc('so-arm64') },
      { path: 'lib/x86_64/libcore.so', data: enc('so-x86_64') },
    ]);
    assert.equal(basePacked.ok && candPacked.ok, true);
    if (!basePacked.ok || !candPacked.ok) return;

    const baseInv = await extractApkInventory(basePacked.apkBytes);
    const candInv = await extractApkInventory(candPacked.apkBytes);
    assert.equal(baseInv.ok && candInv.ok, true);
    if (!baseInv.ok || !candInv.ok) return;

    const baseTwin = buildApkDigitalTwin({ projectId: 'p1', packageName: 'com.example.rea', inventory: baseInv });
    const candTwin = buildApkDigitalTwin({ projectId: 'p1', packageName: 'com.example.rea', inventory: candInv });

    const diff = diffApkDigitalTwins(baseTwin, candTwin);
    assert.equal(diff.dexCountDelta, 1);
    assert.deepEqual(diff.addedAbis, ['x86_64']);
    assert.deepEqual(diff.removedAbis, []);
    assert.ok(diff.addedNodeIds.some((id) => id.includes('classes2.dex')));
    assert.ok(diff.uncompressedBytesDelta > 0);
  });
});

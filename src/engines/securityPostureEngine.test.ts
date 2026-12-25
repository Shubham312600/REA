import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  DecodedManifestOverview,
  DecompiledClassRecord,
  DecompilerProjectData,
} from '../core/models';
import {
  applyFindingSuppressions,
  compareApkBuilds,
  evaluateStaticSecurityFindings,
  exportSecurityReport,
  summarizeSecurityPosture,
  type BuildSnapshotInput,
} from './securityPostureEngine';

function makeManifest(overrides: Partial<DecodedManifestOverview> = {}): DecodedManifestOverview {
  return {
    packageName: 'com.example.demo',
    versionName: '1.0.0',
    versionCode: 10,
    minSdkVersion: 24,
    targetSdkVersion: 35,
    appLabel: 'Demo',
    debuggable: false,
    allowBackup: false,
    usesCleartextTraffic: false,
    networkSecurityConfig: null,
    resizeableActivity: true,
    permissions: ['android.permission.INTERNET'],
    components: [
      {
        kind: 'activity',
        name: 'com.example.demo.MainActivity',
        exported: true,
        isLauncher: true,
        intentActions: ['android.intent.action.MAIN'],
      },
    ],
    decodedXml: '<manifest />',
    isBinaryDecoded: true,
    warnings: [],
    ...overrides,
  };
}

function makeClass(overrides: Partial<DecompiledClassRecord> = {}): DecompiledClassRecord {
  return {
    classId: 'classes.dex::Lcom/example/demo/A;',
    dexFileName: 'classes.dex',
    descriptor: 'Lcom/example/demo/A;',
    packageName: 'com.example.demo',
    simpleName: 'A',
    effectiveDisplayName: 'com.example.demo.A',
    superClassDescriptor: 'Ljava/lang/Object;',
    interfaces: [],
    accessFlags: ['public'],
    fields: [],
    methods: [],
    stringConstants: [],
    hasLineNumbers: true,
    isObfuscated: false,
    javaLikeCode: 'public class A {}',
    smaliCode: '.class public Lcom/example/demo/A;',
    warnings: [],
    ...overrides,
  };
}

function makeDecompilerData(
  classes: DecompiledClassRecord[],
  activeMappingSha256: string | null = null,
): DecompilerProjectData {
  return {
    job: {
      jobId: 'job-1',
      projectId: 'proj-sec-1',
      cacheKey: 'cache-1',
      providerId: 'builtin-dex',
      providerVersion: '1.0',
      extractionVersion: 1,
      activeMappingSha256,
      status: 'COMPLETED',
      completedAtEpochMs: 1_700_000_000_000,
      totalDexCount: 1,
      totalClassCount: classes.length,
      decompiledClassCount: classes.length,
      totalMethodCount: 0,
      decodedResourceCount: 0,
      cacheHit: false,
      warnings: [],
    },
    classes,
    resources: [],
    xmlDocuments: [],
    dexVersions: [
      {
        dexFileName: 'classes.dex',
        version: '039',
        classCount: classes.length,
        methodCount: 0,
        stringCount: 0,
        warnings: [],
      },
    ],
  };
}

describe('securityPostureEngine', () => {
  it('emits manifest, component, cleartext URL, and obfuscation findings accurately while excluding launcher and namespace false positives', () => {
    const manifest = makeManifest({
      debuggable: true,
      allowBackup: true,
      usesCleartextTraffic: true,
      components: [
        {
          kind: 'activity',
          name: 'com.example.demo.MainActivity',
          exported: true,
          isLauncher: true,
          intentActions: ['android.intent.action.MAIN'],
        },
        {
          kind: 'provider',
          name: 'com.example.demo.DataProvider',
          exported: true,
          isLauncher: false,
          intentActions: [],
        },
      ],
    });

    const classes = [
      makeClass({
        classId: 'c1',
        descriptor: 'La/b/a;',
        isObfuscated: true,
        stringConstants: [
          'http://schemas.android.com/apk/res/android',
          'http://www.w3.org/2001/XMLSchema',
          'http://localhost:8080/debug',
          'http://127.0.0.1/health',
          'http://api.example.invalid/v1/items',
        ],
      }),
      makeClass({
        classId: 'c2',
        descriptor: 'La/b/b;',
        isObfuscated: true,
        stringConstants: [],
      }),
    ];

    const res = evaluateStaticSecurityFindings({
      manifest,
      decompilerData: makeDecompilerData(classes, null),
      nowEpochMs: 1_700_000_000_000,
    });

    const ruleIds = res.findings.map((f) => f.ruleId);
    assert.deepEqual(res.missingEvidence, []);
    assert.ok(ruleIds.includes('MAN-001'));
    assert.ok(ruleIds.includes('MAN-002'));
    assert.ok(ruleIds.includes('MAN-003'));
    assert.ok(ruleIds.includes('MAN-004'));
    assert.ok(ruleIds.includes('NET-001'));
    assert.ok(ruleIds.includes('OBF-001'));

    // Launcher activity must NOT trigger MAN-004
    const man004 = res.findings.filter((f) => f.ruleId === 'MAN-004');
    assert.equal(man004.length, 1);
    assert.equal(man004[0].affectedComponent, 'provider:com.example.demo.DataProvider');
    assert.equal(man004[0].severity, 'MEDIUM');
    assert.equal(man004[0].confidence, 'HEURISTIC');

    // Only the non-namespace, non-localhost cleartext URL triggers NET-001
    const net001 = res.findings.filter((f) => f.ruleId === 'NET-001');
    assert.equal(net001.length, 1);
    assert.equal(net001[0].evidence[0].snippet, 'http://api.example.invalid/v1/items');

    // Attaching a mapping file clears OBF-001
    const withMapping = evaluateStaticSecurityFindings({
      manifest,
      decompilerData: makeDecompilerData(classes, 'deadbeef'.repeat(8)),
      nowEpochMs: 1_700_000_000_000,
    });
    assert.equal(
      withMapping.findings.some((f) => f.ruleId === 'OBF-001'),
      false,
    );
  });

  it('reports explicit missing evidence gaps when manifest or decompiler artifacts are absent', () => {
    const res = evaluateStaticSecurityFindings({
      manifest: null,
      decompilerData: null,
      nowEpochMs: 1_700_000_000_000,
    });
    assert.equal(res.findings.length, 0);
    assert.equal(res.missingEvidence.length, 2);
    const summary = summarizeSecurityPosture(res.findings, res.missingEvidence);
    assert.equal(summary.missingEvidenceCount, 2);
    assert.match(summary.explanation, /evidence gap/i);
  });

  it('deduplicates repeated exported components and duplicate cleartext URL literals', () => {
    const manifest = makeManifest({
      components: [
        {
          kind: 'activity',
          name: 'com.example.demo.DeepLink',
          exported: true,
          isLauncher: false,
          intentActions: ['android.intent.action.VIEW'],
        },
        {
          kind: 'activity',
          name: 'com.example.demo.DeepLink',
          exported: true,
          isLauncher: false,
          intentActions: ['android.intent.action.VIEW'],
        },
      ],
    });
    const classes = [
      makeClass({
        classId: 'c1',
        descriptor: 'Lcom/example/demo/Net1;',
        stringConstants: ['http://dup.example.invalid/api', 'http://dup.example.invalid/api'],
      }),
      makeClass({
        classId: 'c2',
        descriptor: 'Lcom/example/demo/Net2;',
        stringConstants: ['http://dup.example.invalid/api'],
      }),
    ];

    const res = evaluateStaticSecurityFindings({
      manifest,
      decompilerData: makeDecompilerData(classes),
    });

    assert.equal(res.findings.filter((f) => f.ruleId === 'MAN-004').length, 1);
    assert.equal(res.findings.filter((f) => f.ruleId === 'NET-001').length, 1);
  });

  it('applies scoped, rationale-backed, unexpired suppressions and accurately summarizes posture', () => {
    const now = 2_000_000_000_000;
    const manifest = makeManifest({
      debuggable: true,
      allowBackup: true,
      components: [
        {
          kind: 'receiver',
          name: 'com.example.demo.KeepReceiver',
          exported: true,
          isLauncher: false,
          intentActions: [],
        },
        {
          kind: 'receiver',
          name: 'com.example.demo.SuppressReceiver',
          exported: true,
          isLauncher: false,
          intentActions: [],
        },
      ],
    });

    const analysis = evaluateStaticSecurityFindings({
      manifest,
      decompilerData: makeDecompilerData([]),
      nowEpochMs: now,
    });

    const suppressed = applyFindingSuppressions(
      analysis.findings,
      [
        // Empty rationale must be ignored
        { ruleId: 'MAN-001', rationale: '   ' },
        // Expired suppression must be ignored
        { ruleId: 'MAN-002', rationale: 'Old waiver', expiresAtEpochMs: now - 1 },
        // Scoped valid suppression must only match SuppressReceiver
        {
          ruleId: 'MAN-004',
          affectedComponent: 'receiver:com.example.demo.SuppressReceiver',
          rationale: 'Intentional widget broadcast receiver',
          expiresAtEpochMs: now + 60_000,
        },
      ],
      now,
    );

    const byId = new Map(suppressed.map((f) => [f.findingId, f]));
    assert.equal(byId.get('MAN-001::application')?.suppressed, false);
    assert.equal(byId.get('MAN-002::com.example.demo')?.suppressed, false);
    assert.equal(
      byId.get('MAN-004::receiver:com.example.demo.SuppressReceiver')?.suppressed,
      true,
    );
    assert.equal(
      byId.get('MAN-004::receiver:com.example.demo.KeepReceiver')?.suppressed,
      false,
    );

    const summary = summarizeSecurityPosture(suppressed, analysis.missingEvidence);
    assert.equal(summary.totalActive, 3);
    assert.equal(summary.totalSuppressed, 1);
    assert.equal(summary.bySeverity.HIGH, 1);
    assert.equal(summary.bySeverity.LOW, 2);
    assert.equal(summary.byConfidence.CONFIRMED_FACT, 2);
    assert.equal(summary.byConfidence.HEURISTIC, 1);
  });

  it('produces deterministic, sorted build comparison deltas without mutating inputs', () => {
    const left: BuildSnapshotInput = {
      label: 'v1.0',
      sha256Hex: 'aaaa',
      packageName: 'com.example.demo',
      versionName: '1.0',
      versionCode: 1,
      permissions: ['android.permission.CAMERA', 'android.permission.INTERNET'],
      classDescriptors: ['La/B;', 'La/A;'],
      resourceIds: ['0x7f010002', '0x7f010001'],
      nativeLibPaths: ['lib/arm64-v8a/libold.so'],
      assetPaths: ['assets/b.json'],
    };
    const right: BuildSnapshotInput = {
      label: 'v1.1',
      sha256Hex: 'bbbb',
      packageName: 'com.example.demo',
      versionName: '1.1',
      versionCode: 2,
      permissions: ['android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS'],
      classDescriptors: ['La/A;', 'La/D;', 'La/C;'],
      resourceIds: ['0x7f010001', '0x7f010003'],
      nativeLibPaths: ['lib/arm64-v8a/libnew.so'],
      assetPaths: ['assets/b.json', 'assets/a.json'],
    };

    const run1 = compareApkBuilds(left, right);
    const run2 = compareApkBuilds(left, right);
    assert.deepEqual(run1, run2);
    assert.equal(run1.identicalSha256, false);
    assert.deepEqual(run1.metadataChanges, [
      { field: 'versionName', before: '1.0', after: '1.1' },
      { field: 'versionCode', before: '1', after: '2' },
    ]);
    assert.deepEqual(run1.permissions, {
      added: ['android.permission.POST_NOTIFICATIONS'],
      removed: ['android.permission.CAMERA'],
    });
    assert.deepEqual(run1.classes, {
      added: ['La/C;', 'La/D;'],
      removed: ['La/B;'],
    });
    assert.deepEqual(run1.assets, {
      added: ['assets/a.json'],
      removed: [],
    });

    const same = compareApkBuilds(left, { ...left, label: 'copy' });
    assert.equal(same.identicalSha256, true);
    assert.equal(same.metadataChanges.length, 0);
    assert.deepEqual(same.permissions, { added: [], removed: [] });
  });

  it('redacts embedded secrets and query parameters in JSON and Markdown exports', () => {
    const analysis = evaluateStaticSecurityFindings({
      manifest: makeManifest(),
      decompilerData: makeDecompilerData([
        makeClass({
          stringConstants: [
            'http://insecure.example.invalid/login?password=SuperSecret99&token=abc12345',
          ],
        }),
      ]),
      nowEpochMs: 1_700_000_000_000,
    });

    const jsonOut = exportSecurityReport(analysis, 'json');
    const mdOut = exportSecurityReport(analysis, 'markdown');

    assert.equal(jsonOut.includes('SuperSecret99'), false);
    assert.equal(jsonOut.includes('abc12345'), false);
    assert.equal(mdOut.includes('SuperSecret99'), false);
    assert.equal(mdOut.includes('abc12345'), false);
    assert.match(jsonOut, /REDACTED_QUERY/);
    assert.match(mdOut, /# Static Security Posture Report/);
    assert.match(mdOut, /REDACTED_QUERY/);

    const parsed = JSON.parse(jsonOut) as { summary: { totalActive: number }; caveat: string };
    assert.equal(parsed.summary.totalActive, 1);
    assert.match(parsed.caveat, /do NOT confirm exploitability/i);
  });
});

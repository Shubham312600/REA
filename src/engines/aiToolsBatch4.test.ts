import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import type {
  DecompilerProjectData,
  ExtractionReport,
  InspectorProject,
} from '../core/models';
import { localStore } from '../core/storage';
import { editorStorage } from '../core/editorStorage';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor';

function makeProject(id: string, name: string, pkg: string): InspectorProject {
  return {
    id,
    name,
    packageNameHint: pkg,
    versionName: '1.0.0',
    versionCode: 1,
    minSdkVersion: 24,
    targetSdkVersion: 34,
    appLabel: name,
    containerType: 'APK',
    internalSourceCopyPath: `projects/${id}/source.apk`,
    dexCount: 1,
    nativeAbis: ['arm64-v8a'],
    splitCount: 0,
    validationStatus: 'VALID',
    warningsSummary: null,
    projectState: 'READY',
    analysisStatus: 'INDEXED',
    latestExtractionStatus: 'COMPLETED',
    latestExtractionVersion: 1,
    fileMetadata: {
      displayName: `${name}.apk`,
      byteSize: 4096,
      mimeType: 'application/vnd.android.package-archive',
      sha256Hex: id === 'proj_a' ? 'a'.repeat(64) : 'b'.repeat(64),
      sourceUriReference: `local://${name}.apk`,
      importedAtEpochMs: 1000,
      isReadOnlySource: true,
    },
    workspaceRelativePath: `projects/${id}`,
    createdAtEpochMs: 1000,
    lastOpenedAtEpochMs: 2000,
  };
}

function buildMinimalElf64Arm64(): Uint8Array {
  const bytes = new Uint8Array(64);
  const dv = new DataView(bytes.buffer);
  bytes.set([0x7f, 0x45, 0x4c, 0x46], 0); // ELF magic
  bytes[4] = 2; // ELF64
  bytes[5] = 1; // little endian
  bytes[6] = 1; // version
  dv.setUint16(16, 3, true); // ET_DYN
  dv.setUint16(18, 183, true); // EM_AARCH64
  dv.setUint32(20, 1, true); // EV_CURRENT
  dv.setUint16(52, 64, true); // ehsize
  return bytes;
}

function buildMinimalSqliteDb(): Uint8Array {
  const pageSize = 4096;
  const bytes = new Uint8Array(pageSize);
  const enc = new TextEncoder();
  bytes.set(enc.encode('SQLite format 3\0'), 0);
  const dv = new DataView(bytes.buffer);
  dv.setUint16(16, pageSize, false); // page size
  bytes[18] = 1;
  bytes[19] = 1;
  dv.setUint32(28, 1, false); // 1 page
  // Leaf table B-tree header at offset 100
  const sql = 'CREATE TABLE users (id INTEGER, token TEXT)';
  const tbl = 'users';
  const nameBytes = enc.encode(tbl);
  const sqlBytes = enc.encode(sql);
  // Record payload: header_size + 5 serial types
  const stType = 2 * 5 + 13; // 'table'
  const stName = 2 * nameBytes.length + 13;
  const stTbl = 2 * nameBytes.length + 13;
  const stRoot = 1; // 1-byte int
  const stSql = 2 * sqlBytes.length + 13;
  const header = [0, stType, stName, stTbl, stRoot, stSql];
  header[0] = header.length;
  const body = [
    ...enc.encode('table'),
    ...nameBytes,
    ...nameBytes,
    1,
    ...sqlBytes,
  ];
  const payload = [...header, ...body];
  const cell = [payload.length, 1, ...payload];
  const cellStart = pageSize - cell.length;
  bytes.set(cell, cellStart);
  bytes[100] = 0x0d; // leaf table b-tree
  dv.setUint16(103, 1, false); // 1 cell
  dv.setUint16(105, cellStart, false);
  dv.setUint16(108, cellStart, false);
  return bytes;
}

const MANIFEST_XML =
  '<?xml version="1.0" encoding="utf-8"?>\n<manifest package="com.demo.b4">\n  <uses-permission android:name="android.permission.INTERNET" />\n  <application android:debuggable="true" android:usesCleartextTraffic="true">\n    <activity android:name="com.demo.b4.MainActivity" android:exported="true" />\n  </application>\n</manifest>';

function makeExtraction(projectId: string, permissions: string[] = ['android.permission.INTERNET']): ExtractionReport {
  return {
    projectId,
    extractionVersion: 1,
    status: 'COMPLETED',
    totalEntries: 4,
    totalUncompressedBytes: 8192,
    categoryCounts: { MANIFEST: 1, DEX: 1, RESOURCES: 0, LAYOUTS: 1, ASSETS: 1, NATIVE_LIBS: 1, SIGNING: 0, OTHER: 0 },
    artifacts: [
      { archivePath: 'AndroidManifest.xml', category: 'MANIFEST', byteSize: MANIFEST_XML.length, isText: true },
      { archivePath: 'res/layout/activity_main.xml', category: 'LAYOUTS', byteSize: 128, isText: true },
      { archivePath: 'lib/arm64-v8a/libdemo.so', category: 'NATIVE_LIBS', byteSize: 64, isText: false },
      { archivePath: 'assets/app.db', category: 'ASSETS', byteSize: 4096, isText: false },
    ],
    warnings: [],
    extractedAtEpochMs: 1000,
    manifestOverview: {
      packageName: 'com.demo.b4',
      versionName: '1.0.0',
      versionCode: 1,
      minSdkVersion: 24,
      targetSdkVersion: 34,
      appLabel: 'Batch4',
      permissions,
      features: [],
      components: [
        { kind: 'activity', name: 'com.demo.b4.MainActivity', exported: true, intentFilters: ['MAIN'] },
      ],
      decodedXml: MANIFEST_XML,
    },
  };
}

function makeDecompilerData(projectId: string, packerStub = false): DecompilerProjectData {
  const layoutXml =
    '<?xml version="1.0" encoding="utf-8"?><LinearLayout xmlns:android="http://schemas.android.com/apk/res/android" android:layout_width="match_parent" android:layout_height="match_parent"><TextView android:text="Hello REA" android:layout_width="wrap_content" android:layout_height="wrap_content" /></LinearLayout>';
  return {
    job: {
      jobId: 'dec_b4',
      projectId,
      status: 'COMPLETED',
      totalDexCount: 1,
      totalClassCount: 2,
      decompiledClassCount: 2,
      totalMethodCount: 2,
      decodedResourceCount: 1,
      cacheHit: false,
      warnings: [],
      startedAtEpochMs: 1000,
      completedAtEpochMs: 1100,
    },
    dexVersions: ['035'],
    classes: [
      {
        classId: 'c1',
        dexFileName: 'classes.dex',
        descriptor: packerStub ? 'Lcom/stub/StubApp;' : 'Lcom/demo/b4/MainActivity;',
        packageName: packerStub ? 'com.stub' : 'com.demo.b4',
        simpleName: packerStub ? 'StubApp' : 'MainActivity',
        displayName: packerStub ? 'com.stub.StubApp' : 'com.demo.b4.MainActivity',
        mappedDisplayName: null,
        effectiveDisplayName: packerStub ? 'com.stub.StubApp' : 'com.demo.b4.MainActivity',
        superClassDescriptor: 'Ljava/lang/Object;',
        interfaces: [],
        accessFlags: ['public'],
        isObfuscated: false,
        fields: [],
        methods: [
          {
            stableId: 'c1::onCreate',
            name: 'onCreate',
            displayName: 'onCreate',
            descriptor: '()V',
            parameters: [],
            returnType: 'void',
            accessFlags: ['public'],
            javaLine: 2,
            callSites: [
              {
                callSiteId: 'cs_1',
                pcOffset: 4,
                invokeKind: 'INVOKE_DIRECT',
                targetClassDescriptor: 'Lcom/demo/b4/Helper;',
                targetMethodName: 'load',
                targetDescriptor: 'Lcom/demo/b4/Helper;->load()V',
                targetDisplayName: 'com.demo.b4.Helper.load()',
              },
            ],
          },
        ],
        methodRefs: [
          {
            callerClassDescriptor: packerStub ? 'Lcom/stub/StubApp;' : 'Lcom/demo/b4/MainActivity;',
            callerMethodName: 'onCreate',
            targetClassDescriptor: 'Lcom/demo/b4/Helper;',
            targetMethodName: 'load',
            fullDescriptor: 'Lcom/demo/b4/Helper;->load()V',
            invokeKind: 'DIRECT',
          },
        ],
        stringConstants: ['http://insecure.example.com/api'],
        javaLikeCode: 'public class MainActivity { void onCreate() {} }',
        smaliCode: '.class public Lcom/demo/b4/MainActivity;\n.super Ljava/lang/Object;\n',
        hasLineNumbers: true,
        warnings: [],
      },
      {
        classId: 'c2',
        dexFileName: 'classes.dex',
        descriptor: 'Lcom/demo/b4/Helper;',
        packageName: 'com.demo.b4',
        simpleName: 'Helper',
        displayName: 'com.demo.b4.Helper',
        mappedDisplayName: null,
        effectiveDisplayName: 'com.demo.b4.Helper',
        superClassDescriptor: 'Ljava/lang/Object;',
        interfaces: [],
        accessFlags: ['public'],
        isObfuscated: false,
        fields: [],
        methods: [
          {
            stableId: 'c2::load',
            name: 'load',
            displayName: 'load',
            descriptor: '()V',
            parameters: [],
            returnType: 'void',
            accessFlags: ['public'],
            javaLine: 2,
          },
        ],
        methodRefs: [],
        stringConstants: [],
        javaLikeCode: 'public class Helper { void load() {} }',
        smaliCode: '.class public Lcom/demo/b4/Helper;\n.super Ljava/lang/Object;\n',
        hasLineNumbers: true,
        warnings: [],
      },
    ],
    resources: [
      { resourceIdHex: '0x7f0e0001', type: 'string', name: 'app_name', qualifier: 'default', value: 'Batch4' },
    ],
    xmlDocuments: [
      { path: 'AndroidManifest.xml', type: 'MANIFEST', content: MANIFEST_XML },
      { path: 'res/layout/activity_main.xml', type: 'LAYOUT', content: layoutXml },
    ],
  };
}

describe('AI Tool Calling — Batch 4 (Security, Binary, Comparison & Preview: 9 tools)', () => {
  const archives = new Map<string, Uint8Array>();
  const extractions = new Map<string, ExtractionReport>();
  const decompilerData = new Map<string, DecompilerProjectData>();

  const originals = {
    getProjectArchive: localStore.getProjectArchive,
    getExtractionReport: localStore.getExtractionReport,
    saveExtractionReport: localStore.saveExtractionReport,
    getExtractedEntry: localStore.getExtractedEntry,
    getDecompilerData: localStore.getDecompilerData,
    getRevisions: editorStorage.getRevisions,
  };

  beforeEach(() => {
    archives.clear();
    extractions.clear();
    decompilerData.clear();

    const apk = zipSync({
      'AndroidManifest.xml': strToU8(MANIFEST_XML),
      'lib/arm64-v8a/libdemo.so': buildMinimalElf64Arm64(),
      'assets/app.db': buildMinimalSqliteDb(),
      'res/layout/activity_main.xml': strToU8('<LinearLayout><TextView android:text="Hi" /></LinearLayout>'),
    });
    archives.set('proj_a', apk);
    extractions.set('proj_a', makeExtraction('proj_a', ['android.permission.INTERNET']));
    decompilerData.set('proj_a', makeDecompilerData('proj_a', true));

    extractions.set('proj_b', makeExtraction('proj_b', ['android.permission.INTERNET', 'android.permission.CAMERA']));
    decompilerData.set('proj_b', makeDecompilerData('proj_b', false));

    localStore.getProjectArchive = async (pid) => archives.get(pid);
    localStore.getExtractionReport = async (pid) => extractions.get(pid);
    localStore.saveExtractionReport = async (pid, r) => {
      extractions.set(pid, r);
    };
    localStore.getExtractedEntry = async () => undefined;
    localStore.getDecompilerData = async (pid) => decompilerData.get(pid);
    editorStorage.getRevisions = async () => [];
  });

  afterEach(() => {
    localStore.getProjectArchive = originals.getProjectArchive;
    localStore.getExtractionReport = originals.getExtractionReport;
    localStore.saveExtractionReport = originals.saveExtractionReport;
    localStore.getExtractedEntry = originals.getExtractedEntry;
    localStore.getDecompilerData = originals.getDecompilerData;
    editorStorage.getRevisions = originals.getRevisions;
  });

  function makeCtx(projects: InspectorProject[] = [makeProject('proj_a', 'Alpha', 'com.demo.b4')]): ReaToolExecutionContext {
    return {
      projects,
      selectedProjectId: projects[0]?.id ?? null,
      activeProjectIdRef: { current: projects[0]?.id ?? null },
      logs: [],
      navigate: () => {},
      selectProject: () => {},
      recordActivity: () => {},
      appendLog: () => null,
      showSnackbar: () => {},
    };
  }

  it('1. analyze_call_graph: builds graph summary and bounded neighborhood', async () => {
    const ctx = makeCtx();
    const full = await executeReaTool(ctx, 'analyze_call_graph', {});
    assert.equal(full.ok, true);
    assert.ok((full.data as { totalNodes: number }).totalNodes >= 2);
    assert.ok((full.data as { totalEdges: number }).totalEdges >= 1);

    const hood = await executeReaTool(ctx, 'analyze_call_graph', { focusSymbol: 'helper', hops: 1, maxNodes: 20 });
    assert.equal(hood.ok, true);
    assert.ok((hood.data as { seedCount: number }).seedCount >= 1);
  });

  it('2. analyze_security_posture, 3. analyze_manifest_permissions, 4. detect_packers: return findings/signals and fail honestly when data unavailable', async () => {
    const ctx = makeCtx();
    const sec = await executeReaTool(ctx, 'analyze_security_posture', {});
    assert.equal(sec.ok, true);
    assert.ok((sec.data as { findings: unknown[] }).findings.length >= 1);

    const perm = await executeReaTool(ctx, 'analyze_manifest_permissions', {});
    assert.equal(perm.ok, true);
    assert.ok((perm.data as { permissions: unknown[] }).permissions.length >= 1);

    const pack = await executeReaTool(ctx, 'detect_packers', {});
    assert.equal(pack.ok, true);
    assert.ok(pack.data);

    // When neither extraction nor decompilation is available -> MUST fail honestly instead of returning fake clean bill of health!
    const bareCtx = makeCtx([makeProject('proj_empty', 'Empty', 'com.empty')]);
    assert.equal(
      (await executeReaTool(bareCtx, 'analyze_security_posture', {})).ok,
      false,
      'analyze_security_posture must return ok=false when no extraction/decompilation data exists',
    );
    assert.equal(
      (await executeReaTool(bareCtx, 'analyze_manifest_permissions', {})).ok,
      false,
      'analyze_manifest_permissions must return ok=false when extraction fails',
    );
    assert.equal(
      (await executeReaTool(bareCtx, 'detect_packers', {})).ok,
      false,
      'detect_packers must return ok=false when no extraction/decompilation data exists',
    );
  });

  it('5. inspect_native_elf & 6. inspect_sqlite_database: list, parse binaries, block mutations, and reject traversal paths explicitly', async () => {
    const ctx = makeCtx();

    // ELF list & parse
    const elfList = await executeReaTool(ctx, 'inspect_native_elf', {});
    assert.equal(elfList.ok, true);
    assert.equal((elfList.data as { total: number }).total, 1);

    const elfParsed = await executeReaTool(ctx, 'inspect_native_elf', { path: 'lib/arm64-v8a/libdemo.so' });
    assert.equal(elfParsed.ok, true);
    assert.match(elfParsed.summary, /arm64/i);

    const elfTrav = await executeReaTool(ctx, 'inspect_native_elf', { path: '../etc/ld.so' });
    assert.equal(elfTrav.ok, false);
    assert.match(elfTrav.summary, /unsafe|rejected/i, 'ELF traversal must report rejected unsafe path');

    // SQLite list, parse, safe SELECT, and blocked mutation
    const dbList = await executeReaTool(ctx, 'inspect_sqlite_database', {});
    assert.equal(dbList.ok, true);
    assert.equal((dbList.data as { total: number }).total, 1);

    const dbParsed = await executeReaTool(ctx, 'inspect_sqlite_database', {
      path: 'assets/app.db',
      readOnlyQuery: 'SELECT * FROM users',
    });
    assert.equal(dbParsed.ok, true);
    assert.equal((dbParsed.data as { info: { tables: unknown[] } }).info.tables.length, 1);

    const dbDrop = await executeReaTool(ctx, 'inspect_sqlite_database', {
      path: 'assets/app.db',
      readOnlyQuery: 'DROP TABLE users',
    });
    assert.equal(dbDrop.ok, true);
    assert.equal((dbDrop.data as { queryResult: { allowed: boolean } }).queryResult.allowed, false, 'DROP TABLE must be blocked by read-only SQLite guard');
    assert.match(dbDrop.summary, /blocked/i);

    const dbTrav = await executeReaTool(ctx, 'inspect_sqlite_database', { path: 'assets/%2e%2e/secret.db' });
    assert.equal(dbTrav.ok, false);
    assert.match(dbTrav.summary, /unsafe|rejected/i, 'SQLite traversal must report rejected unsafe path');
  });

  it('7. compare_apk_projects: diffs permissions between two projects and rejects missing IDs', async () => {
    const pA = makeProject('proj_a', 'Alpha', 'com.demo.b4');
    const pB = makeProject('proj_b', 'Beta', 'com.demo.b4');
    const ctx = makeCtx([pA, pB]);

    const cmp = await executeReaTool(ctx, 'compare_apk_projects', { leftProjectId: 'proj_a', rightProjectId: 'proj_b' });
    assert.equal(cmp.ok, true);
    assert.ok(JSON.stringify(cmp.data).includes('CAMERA'));

    const missing = await executeReaTool(ctx, 'compare_apk_projects', { leftProjectId: 'proj_a', rightProjectId: 'nope' });
    assert.equal(missing.ok, false);
  });

  it('8. discover_preview_screens_and_ir: lists screens, compiles layout IR, and fails honestly when data unavailable', async () => {
    const ctx = makeCtx();
    const list = await executeReaTool(ctx, 'discover_preview_screens_and_ir', {});
    assert.equal(list.ok, true);
    assert.ok((list.data as { total: number }).total >= 1);

    const ir = await executeReaTool(ctx, 'discover_preview_screens_and_ir', { layoutPath: 'res/layout/activity_main.xml' });
    assert.equal(ir.ok, true);
    assert.equal((ir.data as { hasRoot: boolean }).hasRoot, true);
    assert.ok((ir.data as { nodeCount: number }).nodeCount >= 1);

    const bareCtx = makeCtx([makeProject('proj_empty', 'Empty', 'com.empty')]);
    assert.equal(
      (await executeReaTool(bareCtx, 'discover_preview_screens_and_ir', {})).ok,
      false,
      'discover_preview_screens_and_ir must return ok=false when no extraction/decompilation data exists',
    );
  });

  it('9. run_self_diagnostics: executes real Testing Lab self-diagnostic suite with 0 failures', async () => {
    const ctx = makeCtx();
    const diag = await executeReaTool(ctx, 'run_self_diagnostics', {});
    assert.equal(diag.ok, true);
    const d = diag.data as { passedCount: number; failedCount: number };
    assert.ok(d.passedCount >= 10);
    assert.equal(d.failedCount, 0);
  });
});

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import type {
  DecompiledClassRecord,
  DecompilerProjectData,
  ExtractionReport,
  InspectorProject,
  WorkingCopyRevision,
} from '../core/models';
import { localStore } from '../core/storage';
import { editorStorage } from '../core/editorStorage';
import { sha256Hex } from '../core/security';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor';

function makeProject(overrides: Partial<InspectorProject> = {}): InspectorProject {
  return {
    id: 'proj_b2',
    name: 'Batch2App',
    packageNameHint: 'com.demo.b2',
    versionName: '1.0.0',
    versionCode: 10,
    minSdkVersion: 24,
    targetSdkVersion: 34,
    appLabel: 'Batch2App',
    containerType: 'APK',
    internalSourceCopyPath: 'projects/proj_b2/source.apk',
    dexCount: 2,
    nativeAbis: [],
    splitCount: 0,
    validationStatus: 'VALID',
    warningsSummary: null,
    projectState: 'READY',
    analysisStatus: 'INDEXED',
    latestExtractionStatus: 'COMPLETED',
    latestExtractionVersion: 1,
    fileMetadata: {
      displayName: 'batch2.apk',
      byteSize: 4096,
      mimeType: 'application/vnd.android.package-archive',
      sha256Hex: 'b'.repeat(64),
      sourceUriReference: 'local://batch2.apk',
      importedAtEpochMs: 1000,
      isReadOnlySource: true,
    },
    workspaceRelativePath: 'projects/proj_b2',
    createdAtEpochMs: 1000,
    lastOpenedAtEpochMs: 2000,
    ...overrides,
  };
}

function makeClass(
  id: string,
  descriptor: string,
  dexFileName: string,
  opts: {
    isObfuscated?: boolean;
    strings?: string[];
    javaLines?: string[];
    smaliLines?: string[];
  } = {},
): DecompiledClassRecord {
  const clean = descriptor.replace(/^L|;$/g, '');
  const parts = clean.split('/');
  const simpleName = parts[parts.length - 1];
  const packageName = parts.slice(0, -1).join('.');
  const displayName = packageName ? `${packageName}.${simpleName}` : simpleName;
  const javaLikeCode = (opts.javaLines ?? [
    `package ${packageName};`,
    `public class ${simpleName} {`,
    `  public void init() {}`,
    `}`,
  ]).join('\n');
  const smaliCode = (opts.smaliLines ?? [
    `.class public ${descriptor}`,
    `.super Ljava/lang/Object;`,
    `.method public init()V`,
    `    return-void`,
    `.end method`,
  ]).join('\n');
  return {
    classId: id,
    dexFileName,
    descriptor,
    packageName,
    simpleName,
    displayName,
    mappedDisplayName: null,
    effectiveDisplayName: displayName,
    superClassDescriptor: 'Ljava/lang/Object;',
    interfaces: [],
    accessFlags: ['public'],
    isObfuscated: Boolean(opts.isObfuscated),
    fields: [{ name: 'tag', displayName: 'tag', type: 'java.lang.String', accessFlags: ['private'] }],
    methods: [
      {
        stableId: `${id}::init`,
        name: 'init',
        displayName: 'init',
        descriptor: '()V',
        parameters: [],
        returnType: 'void',
        accessFlags: ['public'],
        javaLine: 3,
      },
    ],
    methodRefs: [],
    stringConstants: opts.strings ?? ['hello_world'],
    javaLikeCode,
    smaliCode,
    hasLineNumbers: true,
    warnings: [],
  };
}

function makeExtraction(projectId: string, manifestXml: string): ExtractionReport {
  return {
    projectId,
    extractionVersion: 1,
    status: 'COMPLETED',
    totalEntries: 6,
    totalUncompressedBytes: 2048,
    categoryCounts: {
      MANIFEST: 1,
      DEX: 2,
      RESOURCES: 1,
      LAYOUTS: 1,
      ASSETS: 1,
      NATIVE_LIBS: 0,
      SIGNING: 0,
      OTHER: 0,
    },
    artifacts: [
      { archivePath: 'AndroidManifest.xml', category: 'MANIFEST', byteSize: manifestXml.length, isText: true },
      { archivePath: 'classes.dex', category: 'DEX', byteSize: 512, isText: false },
      { archivePath: 'classes2.dex', category: 'DEX', byteSize: 512, isText: false },
      { archivePath: 'res/layout/activity_main.xml', category: 'LAYOUTS', byteSize: 200, isText: true },
      { archivePath: 'res/values/strings.xml', category: 'RESOURCES', byteSize: 150, isText: true },
      { archivePath: 'assets/config.json', category: 'ASSETS', byteSize: 80, isText: true },
    ],
    warnings: [],
    extractedAtEpochMs: 1000,
    manifestOverview: {
      packageName: 'com.demo.b2',
      versionName: '1.0.0',
      versionCode: 10,
      minSdkVersion: 24,
      targetSdkVersion: 34,
      appLabel: 'Batch2App',
      permissions: ['android.permission.INTERNET'],
      features: [],
      components: [
        { kind: 'activity', name: 'com.demo.b2.MainActivity', exported: true, intentFilters: ['MAIN'] },
      ],
      decodedXml: manifestXml,
    },
  };
}

function makeDecompilerData(projectId: string, manifestXml: string, classes: DecompiledClassRecord[]): DecompilerProjectData {
  return {
    job: {
      jobId: 'dec_1',
      projectId,
      status: 'COMPLETED',
      totalDexCount: 2,
      totalClassCount: classes.length,
      decompiledClassCount: classes.length,
      totalMethodCount: classes.reduce((s, c) => s + c.methods.length, 0),
      decodedResourceCount: 2,
      cacheHit: false,
      warnings: [],
      startedAtEpochMs: 1000,
      completedAtEpochMs: 1200,
    },
    dexVersions: ['035'],
    classes,
    resources: [
      { resourceIdHex: '0x7f0e0001', type: 'string', name: 'app_name', qualifier: 'default', value: 'Batch2App' },
      { resourceIdHex: '0x7f060002', type: 'color', name: 'brand_primary', qualifier: 'default', value: '#6366F1' },
    ],
    xmlDocuments: [
      { path: 'AndroidManifest.xml', type: 'MANIFEST', content: manifestXml },
      { path: 'res/layout/activity_main.xml', type: 'LAYOUT', content: '<LinearLayout android:id="@+id/root" />' },
      { path: 'res/values/strings.xml', type: 'VALUES', content: '<resources><string name="app_name">Batch2App</string></resources>' },
    ],
  };
}

function makeRevision(projectId: string, artifactPath: string, content: string, revNum = 1): WorkingCopyRevision {
  return {
    revisionId: `rev_${revNum}`,
    projectId,
    artifactId: artifactPath.startsWith('smali:') ? artifactPath : `file:${artifactPath}`,
    artifactPath,
    format: artifactPath.startsWith('smali:') ? 'SMALI' : artifactPath.endsWith('.xml') ? 'DECODED_XML' : 'TEXT_RESOURCE',
    workingRevisionNumber: revNum,
    parentRevisionId: null,
    restoredFromRevisionId: null,
    changeType: 'EDIT',
    timestampEpochMs: 5000 + revNum,
    originalSha256: '1'.repeat(64),
    contentSha256: '2'.repeat(64),
    byteSize: content.length,
    content,
    validationStatus: 'VALID',
    diagnosticsCount: 0,
    note: 'AI test edit',
  };
}

describe('AI Tool Calling — Batch 2 (Code, Manifest & Resource Reading: 8 tools)', () => {
  const archives = new Map<string, Uint8Array>();
  const extractions = new Map<string, ExtractionReport>();
  const extractedEntries = new Map<string, Uint8Array>();
  const decompilerData = new Map<string, DecompilerProjectData>();
  const revisionsByProject = new Map<string, WorkingCopyRevision[]>();

  const originals = {
    getProjectArchive: localStore.getProjectArchive,
    getExtractionReport: localStore.getExtractionReport,
    saveExtractionReport: localStore.saveExtractionReport,
    getExtractedEntry: localStore.getExtractedEntry,
    saveExtractedEntry: localStore.saveExtractedEntry,
    getDecompilerData: localStore.getDecompilerData,
    saveDecompilerData: localStore.saveDecompilerData,
    getRevisions: editorStorage.getRevisions,
  };

  beforeEach(() => {
    archives.clear();
    extractions.clear();
    extractedEntries.clear();
    decompilerData.clear();
    revisionsByProject.clear();

    localStore.getProjectArchive = async (pid) => archives.get(pid);
    localStore.getExtractionReport = async (pid) => extractions.get(pid);
    localStore.saveExtractionReport = async (pid, r) => {
      extractions.set(pid, r);
    };
    localStore.getExtractedEntry = async (pid, p) => extractedEntries.get(`${pid}::${p}`);
    localStore.saveExtractedEntry = async (pid, p, c) => {
      extractedEntries.set(`${pid}::${p}`, c);
    };
    localStore.getDecompilerData = async (pid) => decompilerData.get(pid);
    localStore.saveDecompilerData = async (pid, d) => {
      decompilerData.set(pid, d);
    };
    editorStorage.getRevisions = async (pid) => [...(revisionsByProject.get(pid) ?? [])];
  });

  afterEach(() => {
    localStore.getProjectArchive = originals.getProjectArchive;
    localStore.getExtractionReport = originals.getExtractionReport;
    localStore.saveExtractionReport = originals.saveExtractionReport;
    localStore.getExtractedEntry = originals.getExtractedEntry;
    localStore.saveExtractedEntry = originals.saveExtractedEntry;
    localStore.getDecompilerData = originals.getDecompilerData;
    localStore.saveDecompilerData = originals.saveDecompilerData;
    editorStorage.getRevisions = originals.getRevisions;
  });

  function makeCtx(projects: InspectorProject[], selectedProjectId: string | null = projects[0]?.id ?? null): ReaToolExecutionContext {
    return {
      projects,
      selectedProjectId,
      activeProjectIdRef: { current: selectedProjectId },
      logs: [],
      navigate: () => {},
      selectProject: () => {},
      recordActivity: () => {},
      appendLog: () => null,
      showSnackbar: () => {},
    };
  }

  const manifestXml =
    '<?xml version="1.0" encoding="utf-8"?>\n<manifest package="com.demo.b2">\n  <uses-permission android:name="android.permission.INTERNET" />\n  <application>\n    <activity android:name="com.demo.b2.MainActivity" android:exported="true" />\n  </application>\n</manifest>';

  it('1. list_artifacts: filters by category, pathContains, paginates, and rejects missing project', async () => {
    const p = makeProject();
    extractions.set(p.id, makeExtraction(p.id, manifestXml));
    const ctx = makeCtx([p]);

    assert.equal((await executeReaTool(makeCtx([]), 'list_artifacts', {})).ok, false);

    const byCat = await executeReaTool(ctx, 'list_artifacts', { category: 'dex' });
    assert.equal(byCat.ok, true);
    assert.equal((byCat.data as { total: number }).total, 2);

    const byPath = await executeReaTool(ctx, 'list_artifacts', { pathContains: 'JSON' });
    assert.equal(byPath.ok, true);
    assert.equal((byPath.data as { total: number; artifacts: Array<{ path: string }> }).artifacts[0].path, 'assets/config.json');

    const paged = await executeReaTool(ctx, 'list_artifacts', { offset: 1, limit: 2 });
    assert.equal(paged.ok, true);
    assert.equal((paged.data as { total: number; artifacts: unknown[] }).total, 6);
    assert.equal((paged.data as { artifacts: unknown[] }).artifacts.length, 2);
  });

  it('2. list_classes: filters by query, dexFileName, onlyObfuscated, paginates, and exposes availableDexFiles when 0 match', async () => {
    const p = makeProject();
    const classes = [
      makeClass('c1', 'Lcom/demo/b2/MainActivity;', 'classes.dex'),
      makeClass('c2', 'Lcom/demo/b2/UpdateDialog;', 'classes.dex'),
      makeClass('c3', 'La/b/c;', 'classes2.dex', { isObfuscated: true }),
    ];
    extractions.set(p.id, makeExtraction(p.id, manifestXml));
    decompilerData.set(p.id, makeDecompilerData(p.id, manifestXml, classes));
    const ctx = makeCtx([p]);

    assert.equal((await executeReaTool(makeCtx([]), 'list_classes', {})).ok, false);

    const obf = await executeReaTool(ctx, 'list_classes', { onlyObfuscated: true });
    assert.equal(obf.ok, true);
    assert.equal((obf.data as { total: number }).total, 1);

    const byDotPkg = await executeReaTool(ctx, 'list_classes', { query: 'com.demo.b2' });
    assert.equal((byDotPkg.data as { total: number }).total, 2);

    const bySlashPkg = await executeReaTool(ctx, 'list_classes', { query: 'com/demo/b2' });
    assert.equal((bySlashPkg.data as { total: number }).total, 2);

    const zeroMatch = await executeReaTool(ctx, 'list_classes', { dexFileName: 'classes9.dex' });
    assert.equal(zeroMatch.ok, true);
    assert.equal(zeroMatch.summary, 'Listed 0 of 0 classes.');
    const zd = zeroMatch.data as { totalUnfilteredClasses?: number; availableDexFiles?: string[] };
    assert.equal(zd.totalUnfilteredClasses, 3, 'Should include totalUnfilteredClasses so AI knows the APK is not empty');
    assert.deepEqual(zd.availableDexFiles, ['classes.dex', 'classes2.dex'], 'Should include availableDexFiles hint when filter matches 0');
  });

  it('3. search_code: supports modes/scopes, rejects empty & invalid regex, and still indexes manifest/resources/late strings on 150-class APKs', async () => {
    const p = makeProject();
    // 150 classes each with 120 Java + 120 Smali lines (~36,000 bulky lines > 25,000 cap!)
    const bigClasses: DecompiledClassRecord[] = [];
    for (let i = 0; i < 150; i++) {
      bigClasses.push(
        makeClass(`c_${i}`, `Lcom/big/Class${i};`, i < 100 ? 'classes.dex' : 'classes2.dex', {
          strings: i === 149 ? ['https://t.me/hidden_channel'] : ['noop'],
          javaLines: Array.from({ length: 120 }, (_, li) => `  String j${i}_${li} = "padding";`),
          smaliLines: Array.from({ length: 120 }, (_, li) => `    const-string v0, "s${i}_${li}"`),
        }),
      );
    }
    extractions.set(p.id, makeExtraction(p.id, manifestXml));
    decompilerData.set(p.id, makeDecompilerData(p.id, manifestXml, bigClasses));
    const ctx = makeCtx([p]);

    // Empty query rejected
    assert.equal((await executeReaTool(ctx, 'search_code', { query: '   ' })).ok, false);

    // Invalid regex must return ok: false instead of ok: true with 0 matches
    const badRegex = await executeReaTool(ctx, 'search_code', { query: '[unclosed', matchMode: 'REGEX' });
    assert.equal(badRegex.ok, false, 'Invalid regex must return ok: false');
    assert.ok((badRegex.data as { validationError?: string }).validationError);

    // Unsafe nested-quantifier regex rejected
    const unsafeRegex = await executeReaTool(ctx, 'search_code', { query: '(a+)+$', matchMode: 'REGEX' });
    assert.equal(unsafeRegex.ok, false, 'Unsafe regex must return ok: false');

    // Late class string constant, resource, and manifest component MUST be found even on a 150-class APK!
    const lateString = await executeReaTool(ctx, 'search_code', { query: 't.me/hidden_channel', scopes: ['STRING_CONSTANT'] });
    assert.equal((lateString.data as { totalMatches: number }).totalMatches, 1, 'String constant in class #149 must not be evicted by bulky text lines from earlier classes');

    const manifestHit = await executeReaTool(ctx, 'search_code', { query: 'MainActivity', scopes: ['MANIFEST_COMPONENT'] });
    assert.equal((manifestHit.data as { totalMatches: number }).totalMatches, 1, 'Manifest component must not be evicted by 25,000-entry line cap');

    const resHit = await executeReaTool(ctx, 'search_code', { query: 'brand_primary', scopes: ['RESOURCE_NAME_VALUE'] });
    assert.equal((resHit.data as { totalMatches: number }).totalMatches, 1, 'ARSC resource must not be evicted by 25,000-entry line cap');
  });

  it('4. read_class_code: resolves identifiers, formats, overlays Smali edits, and rejects empty identifier', async () => {
    const p = makeProject();
    const cls = makeClass('cls_main', 'Lcom/demo/b2/MainActivity;', 'classes.dex');
    extractions.set(p.id, makeExtraction(p.id, manifestXml));
    decompilerData.set(p.id, makeDecompilerData(p.id, manifestXml, [cls]));
    revisionsByProject.set(p.id, [
      makeRevision(p.id, 'smali:Lcom/demo/b2/MainActivity;', '.class public Lcom/demo/b2/MainActivity;\n# edited smali\n', 3),
    ]);
    const ctx = makeCtx([p]);

    const emptyId = await executeReaTool(ctx, 'read_class_code', { identifier: '   ' });
    assert.equal(emptyId.ok, false, 'Empty identifier must fail instead of returning first class via includes("")');

    const javaOnly = await executeReaTool(ctx, 'read_class_code', { identifier: 'cls_main', format: 'JAVA_LIKE' });
    assert.equal(javaOnly.ok, true);
    assert.ok((javaOnly.data as { javaLike?: unknown }).javaLike);
    assert.equal((javaOnly.data as { smali?: unknown }).smali, undefined);

    const smaliRev = await executeReaTool(ctx, 'read_class_code', { identifier: 'MainActivity', format: 'SMALI' });
    assert.equal(smaliRev.ok, true);
    assert.equal((smaliRev.data as { hasWorkingCopyEdit: boolean; workingRevisionNumber: number }).hasWorkingCopyEdit, true);
    assert.equal((smaliRev.data as { workingRevisionNumber: number }).workingRevisionNumber, 3);
    assert.match((smaliRev.data as { smali: { content: string } }).smali.content, /# edited smali/);

    const missing = await executeReaTool(ctx, 'read_class_code', { identifier: 'NonExistentClassXYZ' });
    assert.equal(missing.ok, false);
  });

  it('5. read_manifest: reads manifest + overview + overlay, and fails cleanly when neither archive nor extraction exists', async () => {
    const p = makeProject();
    const ctx = makeCtx([p]);

    // Missing archive & extraction -> must return ok: false
    const failRes = await executeReaTool(ctx, 'read_manifest', {});
    assert.equal(failRes.ok, false, 'read_manifest must return ok: false when neither extraction overview nor XML is available');

    extractions.set(p.id, makeExtraction(p.id, manifestXml));
    revisionsByProject.set(p.id, [
      makeRevision(p.id, 'AndroidManifest.xml', '<manifest package="com.demo.b2"><!-- rev 2 --></manifest>', 2),
    ]);
    const okRes = await executeReaTool(ctx, 'read_manifest', {});
    assert.equal(okRes.ok, true);
    assert.equal((okRes.data as { hasWorkingCopyEdit: boolean }).hasWorkingCopyEdit, true);
    assert.match((okRes.data as { xml: { content: string } }).xml.content, /rev 2/);
  });

  it('6. read_xml_document: lists docs with filter & edit flags, overlays edits, rejects traversal, and reports decompile failure on list', async () => {
    const p = makeProject();
    const ctx = makeCtx([p]);

    // No archive/decompile data -> listing must return ok: false
    const listFail = await executeReaTool(ctx, 'read_xml_document', {});
    assert.equal(listFail.ok, false, 'read_xml_document list must return ok: false when decompilation fails');

    extractions.set(p.id, makeExtraction(p.id, manifestXml));
    decompilerData.set(p.id, makeDecompilerData(p.id, manifestXml, []));
    revisionsByProject.set(p.id, [
      makeRevision(p.id, 'res/layout/activity_main.xml', '<FrameLayout android:id="@+id/patched" />', 4),
    ]);

    const listed = await executeReaTool(ctx, 'read_xml_document', { filter: 'layout' });
    assert.equal(listed.ok, true);
    const docs = (listed.data as { documents: Array<{ path: string; hasWorkingCopyEdit: boolean }> }).documents;
    assert.equal(docs.length, 1);
    assert.equal(docs[0].hasWorkingCopyEdit, true);

    const readLayout = await executeReaTool(ctx, 'read_xml_document', { path: 'res/layout/activity_main.xml' });
    assert.equal(readLayout.ok, true);
    assert.match((readLayout.data as { content: string }).content, /patched/);

    const traversal = await executeReaTool(ctx, 'read_xml_document', { path: '../etc/passwd.xml' });
    assert.equal(traversal.ok, false);
  });

  it('7. query_resources: filters by type, name, value, hex ID, and paginates', async () => {
    const p = makeProject();
    extractions.set(p.id, makeExtraction(p.id, manifestXml));
    decompilerData.set(p.id, makeDecompilerData(p.id, manifestXml, []));
    const ctx = makeCtx([p]);

    assert.equal((await executeReaTool(makeCtx([]), 'query_resources', {})).ok, false);

    const byType = await executeReaTool(ctx, 'query_resources', { type: 'COLOR' });
    assert.equal(byType.ok, true);
    assert.equal((byType.data as { total: number }).total, 1);

    const byHex = await executeReaTool(ctx, 'query_resources', { query: '0x7f0e0001' });
    assert.equal((byHex.data as { total: number }).total, 1);

    const byValue = await executeReaTool(ctx, 'query_resources', { query: '#6366f1' });
    assert.equal((byValue.data as { total: number }).total, 1);
  });

  it('8. read_text_artifact: reads uncached APK & split XAPK entries on demand, normalizes extracted/v1/, blocks traversal & binary NUL, hints on .java', async () => {
    const innerApk = zipSync({
      'AndroidManifest.xml': strToU8(manifestXml),
      'assets/therouter/routeMap.json': strToU8('[{"path":"/movies","class":"Main"}]'),
      'assets/blob.bin': new Uint8Array([0x01, 0x00, 0x02, 0x00]),
      'src/com/demo/Main.java': strToU8('public class Main {}'),
    });
    const splitXapk = zipSync({
      'base.apk': innerApk,
    });
    const p = makeProject({
      containerType: 'XAPK',
      fileMetadata: {
        ...makeProject().fileMetadata,
        sha256Hex: await sha256Hex(splitXapk),
      },
    });
    archives.set(p.id, splitXapk);
    extractions.set(p.id, makeExtraction(p.id, manifestXml));
    const ctx = makeCtx([p]);

    // Empty path rejected
    assert.equal((await executeReaTool(ctx, 'read_text_artifact', { path: '   ' })).ok, false);

    // On-demand split XAPK read with extracted/v1/ prefix normalization
    const route = await executeReaTool(ctx, 'read_text_artifact', { path: 'extracted/v1/assets/therouter/routeMap.json' });
    assert.equal(route.ok, true);
    assert.equal((route.data as { artifactPath: string }).artifactPath, 'assets/therouter/routeMap.json');
    assert.match((route.data as { content: string }).content, /\/movies/);

    // Working-copy overlay on text asset
    revisionsByProject.set(p.id, [
      makeRevision(p.id, 'assets/therouter/routeMap.json', '[{"path":"/patched"}]', 5),
    ]);
    const overlaid = await executeReaTool(ctx, 'read_text_artifact', { path: 'assets/therouter/routeMap.json' });
    assert.equal(overlaid.ok, true);
    assert.equal((overlaid.data as { hasWorkingCopyEdit: boolean }).hasWorkingCopyEdit, true);
    assert.match((overlaid.data as { content: string }).content, /patched/);

    // Path traversal & percent-encoded traversal blocked
    for (const bad of ['../secret.txt', 'assets/%2e%2e/secret.txt', '/etc/passwd', 'assets\\a.json', 'assets/a\0.json']) {
      const res = await executeReaTool(ctx, 'read_text_artifact', { path: bad });
      assert.equal(res.ok, false, `Expected traversal rejection for ${bad}`);
    }

    // Binary NUL bytes rejected
    const binRes = await executeReaTool(ctx, 'read_text_artifact', { path: 'assets/blob.bin' });
    assert.equal(binRes.ok, false);
    assert.match(binRes.summary, /binary|cannot be read/i);

    // Reconstructed Java-like read-only hint
    const javaRes = await executeReaTool(ctx, 'read_text_artifact', { path: 'src/com/demo/Main.java' });
    assert.equal(javaRes.ok, false);
    assert.match(javaRes.summary, /smali|read_class_code/i);
  });
});

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import type {
  ActivityEventRecord,
  AnalysisJobRecord,
  DecompilerProjectData,
  ExtractionReport,
  InspectorProject,
  LogEntry,
  ReconstructedPreviewSyncState,
  UpdateTransactionRecord,
  WorkingCopyRevision,
} from '../core/models';
import { localStore } from '../core/storage';
import { editorStorage } from '../core/editorStorage';
import { liveUpdateStorage } from '../core/liveUpdateStorage';
import { sha256Hex } from '../core/security';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor';

const encoder = new TextEncoder();

function writeUleb128(out: number[], value: number): void {
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
}

function computeAdler32(bytes: Uint8Array, offset: number): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = offset; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function buildMinimalValidDex(): Uint8Array {
  const strings = ['Ldemo/App;', 'V', 'run'];
  const headerSize = 112;
  const stringIdsOff = headerSize;
  const stringIdsSize = strings.length;
  const typeIdsOff = stringIdsOff + stringIdsSize * 4;
  const typeIdsSize = 2;
  const protoIdsOff = typeIdsOff + typeIdsSize * 4;
  const protoIdsSize = 1;
  const fieldIdsOff = protoIdsOff + protoIdsSize * 12;
  const methodIdsOff = fieldIdsOff;
  const methodIdsSize = 1;
  const classDefsOff = methodIdsOff + methodIdsSize * 8;
  const classDefsSize = 1;
  const dataOff = classDefsOff + classDefsSize * 32;

  const dataBytes: number[] = [];
  const align4 = () => {
    while (dataBytes.length % 4 !== 0) dataBytes.push(0);
  };

  const strDataOffs: number[] = [];
  for (const s of strings) {
    strDataOffs.push(dataOff + dataBytes.length);
    writeUleb128(dataBytes, s.length);
    for (const b of encoder.encode(s)) dataBytes.push(b);
    dataBytes.push(0);
  }

  align4();
  const codeOff = dataOff + dataBytes.length;
  const insns = [0x000e]; // return-void
  const codeHeader = new Uint8Array(16 + insns.length * 2);
  const cdv = new DataView(codeHeader.buffer);
  cdv.setUint16(0, 1, true);
  cdv.setUint16(2, 0, true);
  cdv.setUint16(4, 0, true);
  cdv.setUint16(6, 0, true);
  cdv.setUint32(8, 0, true);
  cdv.setUint32(12, insns.length, true);
  cdv.setUint16(16, insns[0], true);
  for (const b of codeHeader) dataBytes.push(b);

  const classDataOff = dataOff + dataBytes.length;
  writeUleb128(dataBytes, 0);
  writeUleb128(dataBytes, 0);
  writeUleb128(dataBytes, 1);
  writeUleb128(dataBytes, 0);
  writeUleb128(dataBytes, 0);
  writeUleb128(dataBytes, 0x0001);
  writeUleb128(dataBytes, codeOff);

  const totalSize = dataOff + dataBytes.length;
  const bytes = new Uint8Array(totalSize);
  const dv = new DataView(bytes.buffer);
  bytes.set(encoder.encode('dex\n035\0'), 0);
  dv.setUint32(32, totalSize, true);
  dv.setUint32(36, 112, true);
  dv.setUint32(40, 0x12345678, true);
  dv.setUint32(52, 0, true);
  dv.setUint32(56, stringIdsSize, true);
  dv.setUint32(60, stringIdsOff, true);
  dv.setUint32(64, typeIdsSize, true);
  dv.setUint32(68, typeIdsOff, true);
  dv.setUint32(72, protoIdsSize, true);
  dv.setUint32(76, protoIdsOff, true);
  dv.setUint32(80, 0, true);
  dv.setUint32(84, fieldIdsOff, true);
  dv.setUint32(88, methodIdsSize, true);
  dv.setUint32(92, methodIdsOff, true);
  dv.setUint32(96, classDefsSize, true);
  dv.setUint32(100, classDefsOff, true);
  dv.setUint32(104, dataBytes.length, true);
  dv.setUint32(108, dataOff, true);

  for (let i = 0; i < strDataOffs.length; i++) {
    dv.setUint32(stringIdsOff + i * 4, strDataOffs[i], true);
  }
  dv.setUint32(typeIdsOff, 0, true);
  dv.setUint32(typeIdsOff + 4, 1, true);
  dv.setUint32(protoIdsOff, 1, true);
  dv.setUint32(protoIdsOff + 4, 1, true);
  dv.setUint32(protoIdsOff + 8, 0, true);
  dv.setUint16(methodIdsOff, 0, true);
  dv.setUint16(methodIdsOff + 2, 0, true);
  dv.setUint32(methodIdsOff + 4, 2, true);
  dv.setUint32(classDefsOff, 0, true);
  dv.setUint32(classDefsOff + 4, 0x0001, true);
  dv.setUint32(classDefsOff + 8, 0xffffffff, true);
  dv.setUint32(classDefsOff + 24, classDataOff, true);
  bytes.set(dataBytes, dataOff);
  dv.setUint32(8, computeAdler32(bytes, 12), true);
  return bytes;
}

function buildTestApkBytes(): Uint8Array {
  return zipSync({
    'AndroidManifest.xml': strToU8(
      '<?xml version="1.0" encoding="utf-8"?><manifest package="com.demo.batch1" android:versionName="1.2.3" android:versionCode="42"></manifest>',
    ),
    'classes.dex': buildMinimalValidDex(),
    'res/layout/activity_main.xml': strToU8(
      '<?xml version="1.0" encoding="utf-8"?><LinearLayout xmlns:android="http://schemas.android.com/apk/res/android" android:layout_width="match_parent" android:layout_height="match_parent" />',
    ),
    'res/values/strings.xml': strToU8(
      '<?xml version="1.0" encoding="utf-8"?><resources><string name="app_name">Demo Batch1</string></resources>',
    ),
    'assets/config.json': strToU8('{"env":"test","enabled":true}'),
  });
}

function makeProject(overrides: Partial<InspectorProject> = {}): InspectorProject {
  return {
    id: 'proj_1',
    name: 'MovieBox Demo',
    packageNameHint: 'com.demo.batch1',
    versionName: '1.2.3',
    versionCode: 42,
    minSdkVersion: 24,
    targetSdkVersion: 34,
    appLabel: 'Demo Batch1',
    containerType: 'APK',
    internalSourceCopyPath: 'projects/proj_1/source.apk',
    dexCount: 1,
    nativeAbis: [],
    splitCount: 0,
    validationStatus: 'VALID',
    warningsSummary: null,
    projectState: 'READY',
    analysisStatus: 'NOT_ANALYZED',
    latestExtractionStatus: null,
    latestExtractionVersion: 0,
    fileMetadata: {
      displayName: 'moviebox-demo.apk',
      byteSize: 2048,
      mimeType: 'application/vnd.android.package-archive',
      sha256Hex: 'a'.repeat(64),
      sourceUriReference: 'local://moviebox-demo.apk',
      importedAtEpochMs: 1000,
      isReadOnlySource: true,
    },
    workspaceRelativePath: 'projects/proj_1',
    createdAtEpochMs: 1000,
    lastOpenedAtEpochMs: 2000,
    ...overrides,
  };
}

function makeRevision(overrides: Partial<WorkingCopyRevision> = {}): WorkingCopyRevision {
  return {
    revisionId: 'rev_1',
    projectId: 'proj_1',
    artifactId: 'file:res/values/strings.xml',
    artifactPath: 'res/values/strings.xml',
    format: 'DECODED_XML',
    workingRevisionNumber: 1,
    parentRevisionId: null,
    restoredFromRevisionId: null,
    changeType: 'EDIT',
    timestampEpochMs: 3000,
    originalSha256: '1'.repeat(64),
    contentSha256: '2'.repeat(64),
    byteSize: 96,
    content: '<?xml version="1.0" encoding="utf-8"?><resources><string name="app_name">Updated</string></resources>',
    validationStatus: 'VALID',
    diagnosticsCount: 0,
    note: 'Updated app_name',
    ...overrides,
  };
}

describe('AI Tool Calling — Batch 1 (Project & Pipeline: 8 tools)', () => {
  const archives = new Map<string, Uint8Array>();
  const extractions = new Map<string, ExtractionReport>();
  const extractedEntries = new Map<string, Uint8Array>();
  const decompilerData = new Map<string, DecompilerProjectData>();
  const revisionsByProject = new Map<string, WorkingCopyRevision[]>();
  const transactions = new Map<string, UpdateTransactionRecord>();
  const previewSyncStates = new Map<string, ReconstructedPreviewSyncState>();

  const originals = {
    getProjectArchive: localStore.getProjectArchive,
    getExtractionReport: localStore.getExtractionReport,
    saveExtractionReport: localStore.saveExtractionReport,
    getExtractedEntry: localStore.getExtractedEntry,
    saveExtractedEntry: localStore.saveExtractedEntry,
    getDecompilerData: localStore.getDecompilerData,
    saveDecompilerData: localStore.saveDecompilerData,
    getMappings: localStore.getMappings,
    getRevisions: editorStorage.getRevisions,
    saveTransaction: liveUpdateStorage.saveTransaction,
    getTransactions: liveUpdateStorage.getTransactions,
    getTransaction: liveUpdateStorage.getTransaction,
    savePreviewSyncState: liveUpdateStorage.savePreviewSyncState,
    getPreviewSyncState: liveUpdateStorage.getPreviewSyncState,
  };

  beforeEach(() => {
    archives.clear();
    extractions.clear();
    extractedEntries.clear();
    decompilerData.clear();
    revisionsByProject.clear();
    transactions.clear();
    previewSyncStates.clear();

    localStore.getProjectArchive = async (pid) => archives.get(pid);
    localStore.getExtractionReport = async (pid) => extractions.get(pid);
    localStore.saveExtractionReport = async (pid, report) => {
      extractions.set(pid, report);
    };
    localStore.getExtractedEntry = async (pid, path) => extractedEntries.get(`${pid}::${path}`);
    localStore.saveExtractedEntry = async (pid, path, content) => {
      extractedEntries.set(`${pid}::${path}`, content);
    };
    localStore.getDecompilerData = async (pid) => decompilerData.get(pid);
    localStore.saveDecompilerData = async (pid, data) => {
      decompilerData.set(pid, data);
    };
    localStore.getMappings = () => [];

    editorStorage.getRevisions = async (pid, artifactId) => {
      const list = revisionsByProject.get(pid) ?? [];
      return artifactId ? list.filter((r) => r.artifactId === artifactId) : [...list];
    };

    liveUpdateStorage.saveTransaction = async (rec) => {
      transactions.set(`${rec.projectId}::${rec.transactionId}`, rec);
    };
    liveUpdateStorage.getTransactions = async (pid) =>
      [...transactions.values()].filter((t) => t.projectId === pid);
    liveUpdateStorage.getTransaction = async (pid, txId) =>
      transactions.get(`${pid}::${txId}`);
    liveUpdateStorage.savePreviewSyncState = async (state) => {
      previewSyncStates.set(state.projectId, state);
    };
    liveUpdateStorage.getPreviewSyncState = async (pid) => previewSyncStates.get(pid);
  });

  afterEach(() => {
    localStore.getProjectArchive = originals.getProjectArchive;
    localStore.getExtractionReport = originals.getExtractionReport;
    localStore.saveExtractionReport = originals.saveExtractionReport;
    localStore.getExtractedEntry = originals.getExtractedEntry;
    localStore.saveExtractedEntry = originals.saveExtractedEntry;
    localStore.getDecompilerData = originals.getDecompilerData;
    localStore.saveDecompilerData = originals.saveDecompilerData;
    localStore.getMappings = originals.getMappings;
    editorStorage.getRevisions = originals.getRevisions;
    liveUpdateStorage.saveTransaction = originals.saveTransaction;
    liveUpdateStorage.getTransactions = originals.getTransactions;
    liveUpdateStorage.getTransaction = originals.getTransaction;
    liveUpdateStorage.savePreviewSyncState = originals.savePreviewSyncState;
    liveUpdateStorage.getPreviewSyncState = originals.getPreviewSyncState;
  });

  function makeCtx(overrides: Partial<ReaToolExecutionContext> = {}) {
    const activeProjectIdRef = overrides.activeProjectIdRef ?? { current: overrides.selectedProjectId ?? null };
    const recordedJobs: AnalysisJobRecord[] = [];
    const recordedActivity: Array<{ title: string; detail: string }> = [];
    const recordedLogs: LogEntry[] = [];
    const selectedHistory: Array<string | null> = [];
    const upserts: InspectorProject[] = [];
    const progress: string[] = [];

    const ctx: ReaToolExecutionContext = {
      projects: [],
      selectedProjectId: null,
      activeProjectIdRef,
      logs: recordedLogs,
      jobs: recordedJobs,
      activity: [],
      navigate: () => {},
      selectProject: (pid) => {
        selectedHistory.push(pid);
        ctx.selectedProjectId = pid;
      },
      upsertProject: (proj) => {
        upserts.push(proj);
      },
      recordJob: (job) => {
        recordedJobs.push(job);
      },
      recordActivity: (title, detail) => {
        recordedActivity.push({ title, detail });
      },
      appendLog: (level, tag, message, diagnosticId) => {
        const entry: LogEntry = {
          id: recordedLogs.length + 1,
          level,
          tag,
          message,
          timestampEpochMs: Date.now(),
          diagnosticId,
          redactionsApplied: 0,
        };
        recordedLogs.push(entry);
        return entry;
      },
      showSnackbar: () => {},
      onToolProgress: (msg) => {
        progress.push(msg);
      },
      ...overrides,
    };

    return { ctx, activeProjectIdRef, recordedJobs, recordedActivity, recordedLogs, selectedHistory, upserts, progress };
  }

  it('1. list_projects: handles empty workspace, multiple projects, and activeProjectIdRef precedence', async () => {
    const empty = makeCtx();
    const emptyRes = await executeReaTool(empty.ctx, 'list_projects', {});
    assert.equal(emptyRes.ok, true);
    assert.equal((emptyRes.data as { total: number }).total, 0);
    assert.equal(emptyRes.summary, 'Found 0 imported projects.');

    const p1 = makeProject({ id: 'proj_1', name: 'Alpha' });
    const p2 = makeProject({ id: 'proj_2', name: 'Beta', packageNameHint: 'com.beta.app' });
    const multi = makeCtx({
      projects: [p1, p2],
      selectedProjectId: 'proj_1',
      activeProjectIdRef: { current: 'proj_2' },
    });
    const res = await executeReaTool(multi.ctx, 'list_projects', {});
    assert.equal(res.ok, true);
    assert.equal(res.summary, 'Found 2 imported projects.');
    const data = res.data as {
      total: number;
      selectedProjectId: string | null;
      projects: Array<{ id: string; isSelected: boolean }>;
    };
    assert.equal(data.selectedProjectId, 'proj_2');
    assert.equal(data.projects.find((p) => p.id === 'proj_1')?.isSelected, false);
    assert.equal(data.projects.find((p) => p.id === 'proj_2')?.isSelected, true);
  });

  it('2. select_project: selects by id, query, packageName passed in projectId, fallback query, and rejects missing', async () => {
    const p1 = makeProject({ id: 'proj_1', name: 'MovieBox', packageNameHint: 'com.moviebox.app' });
    const p2 = makeProject({ id: 'proj_2', name: 'ChatDemo', packageNameHint: 'com.chat.demo' });
    const { ctx, activeProjectIdRef, selectedHistory } = makeCtx({ projects: [p1, p2] });

    // By exact id
    const byId = await executeReaTool(ctx, 'select_project', { projectId: 'proj_2' });
    assert.equal(byId.ok, true);
    assert.equal(activeProjectIdRef.current, 'proj_2');
    assert.equal(byId.mutated?.kind, 'SELECT_PROJECT');

    // By query substring
    const byQuery = await executeReaTool(ctx, 'select_project', { query: 'moviebox' });
    assert.equal(byQuery.ok, true);
    assert.equal(activeProjectIdRef.current, 'proj_1');

    // By packageName passed inside projectId
    const byPkgInId = await executeReaTool(ctx, 'select_project', { projectId: 'com.chat.demo' });
    assert.equal(byPkgInId.ok, true, 'select_project should resolve exact package name passed in projectId');
    assert.equal(activeProjectIdRef.current, 'proj_2');

    // When projectId does not match, query fallback should still work
    const fallbackQuery = await executeReaTool(ctx, 'select_project', { projectId: 'stale_id', query: 'MovieBox' });
    assert.equal(fallbackQuery.ok, true, 'select_project should fall back to query if projectId does not match');
    assert.equal(activeProjectIdRef.current, 'proj_1');

    // Unknown project fails cleanly
    const miss = await executeReaTool(ctx, 'select_project', { projectId: 'does_not_exist' });
    assert.equal(miss.ok, false);
    assert.equal((miss.data as { availableProjects: unknown[] }).availableProjects.length, 2);

    // Single-project implicit selection
    const single = makeCtx({ projects: [p1] });
    const auto = await executeReaTool(single.ctx, 'select_project', {});
    assert.equal(auto.ok, true);
    assert.equal(single.activeProjectIdRef.current, 'proj_1');
    assert.ok(selectedHistory.length >= 4);
  });

  it('3. run_artifact_extraction & 4. run_decompilation: run real APK extraction + DEX decompilation, cache hit, forceRerun, and missing-archive failure', async () => {
    const apkBytes = buildTestApkBytes();
    const apkSha = await sha256Hex(apkBytes);
    const project = makeProject({
      fileMetadata: {
        displayName: 'moviebox-demo.apk',
        byteSize: apkBytes.byteLength,
        mimeType: 'application/vnd.android.package-archive',
        sha256Hex: apkSha,
        sourceUriReference: 'local://moviebox-demo.apk',
        importedAtEpochMs: 1000,
        isReadOnlySource: true,
      },
    });
    archives.set(project.id, apkBytes);

    // No projects at all
    const empty = makeCtx();
    assert.equal((await executeReaTool(empty.ctx, 'run_artifact_extraction', {})).ok, false);
    assert.equal((await executeReaTool(empty.ctx, 'run_decompilation', {})).ok, false);

    // Real extraction
    const env = makeCtx({ projects: [project] });
    const ext1 = await executeReaTool(env.ctx, 'run_artifact_extraction', {});
    assert.equal(ext1.ok, true);
    const ext1Data = ext1.data as { autoRan: boolean; totalEntries: number; extractionVersion: number };
    assert.equal(ext1Data.autoRan, true);
    assert.equal(ext1Data.totalEntries, 5);
    assert.equal(ext1.mutated?.kind, 'EXTRACT');
    assert.equal(env.activeProjectIdRef.current, project.id);
    assert.equal(env.upserts.length, 1);
    assert.equal(env.recordedJobs.length, 1);
    assert.equal(env.recordedActivity.length, 1);

    // Cache hit on second call
    const ext2 = await executeReaTool(env.ctx, 'run_artifact_extraction', {});
    assert.equal(ext2.ok, true);
    assert.equal((ext2.data as { autoRan: boolean }).autoRan, false);

    // forceRerun re-extracts
    const ext3 = await executeReaTool(env.ctx, 'run_artifact_extraction', { forceRerun: true });
    assert.equal(ext3.ok, true);
    assert.equal((ext3.data as { autoRan: boolean }).autoRan, true);

    // Real decompilation (uses cached extraction)
    const dec1 = await executeReaTool(env.ctx, 'run_decompilation', {});
    assert.equal(dec1.ok, true);
    const dec1Data = dec1.data as {
      autoExtracted: boolean;
      autoRan: boolean;
      totalDexCount: number;
      totalClassCount: number;
      xmlDocumentsCount: number;
    };
    assert.equal(dec1Data.autoExtracted, false);
    assert.equal(dec1Data.autoRan, true);
    assert.equal(dec1Data.totalDexCount, 1);
    assert.equal(dec1Data.totalClassCount, 1);
    assert.equal(dec1Data.xmlDocumentsCount, 3);
    assert.equal(dec1.mutated?.kind, 'DECOMPILE');

    // Cache hit on second decompilation
    const dec2 = await executeReaTool(env.ctx, 'run_decompilation', {});
    assert.equal(dec2.ok, true);
    assert.equal((dec2.data as { autoRan: boolean }).autoRan, false);

    // forceRerun bypasses decompiler cache
    const dec3 = await executeReaTool(env.ctx, 'run_decompilation', { forceRerun: true });
    assert.equal(dec3.ok, true);
    assert.equal((dec3.data as { autoRan: boolean }).autoRan, true);

    // Auto-extract + decompile from scratch when neither cached
    extractions.clear();
    decompilerData.clear();
    const fresh = await executeReaTool(env.ctx, 'run_decompilation', {});
    assert.equal(fresh.ok, true);
    assert.equal((fresh.data as { autoExtracted: boolean; autoRan: boolean }).autoExtracted, true);
    assert.equal((fresh.data as { autoExtracted: boolean; autoRan: boolean }).autoRan, true);

    // Missing archive fails cleanly
    archives.delete(project.id);
    extractions.clear();
    decompilerData.clear();
    const missingExt = await executeReaTool(env.ctx, 'run_artifact_extraction', {});
    assert.equal(missingExt.ok, false);
    const missingDec = await executeReaTool(env.ctx, 'run_decompilation', {});
    assert.equal(missingDec.ok, false);
  });

  it('5. get_active_project_overview: handles missing project, unextracted project, and fully populated project', async () => {
    const empty = makeCtx();
    const noProj = await executeReaTool(empty.ctx, 'get_active_project_overview', {});
    assert.equal(noProj.ok, false);

    const apkBytes = buildTestApkBytes();
    const apkSha = await sha256Hex(apkBytes);
    const project = makeProject({
      fileMetadata: {
        displayName: 'moviebox-demo.apk',
        byteSize: apkBytes.byteLength,
        mimeType: 'application/vnd.android.package-archive',
        sha256Hex: apkSha,
        sourceUriReference: 'local://moviebox-demo.apk',
        importedAtEpochMs: 1000,
        isReadOnlySource: true,
      },
    });
    archives.set(project.id, apkBytes);

    const env = makeCtx({ projects: [project] });
    const bareOverview = await executeReaTool(env.ctx, 'get_active_project_overview', {});
    assert.equal(bareOverview.ok, true);
    assert.equal((bareOverview.data as { extraction: null; decompiler: null; workingCopyRevisionsCount: number }).extraction, null);
    assert.equal((bareOverview.data as { decompiler: null }).decompiler, null);
    assert.equal((bareOverview.data as { workingCopyRevisionsCount: number }).workingCopyRevisionsCount, 0);

    // Extract, decompile, add 1 working-copy revision
    await executeReaTool(env.ctx, 'run_decompilation', {});
    revisionsByProject.set(project.id, [makeRevision({ projectId: project.id })]);

    const fullOverview = await executeReaTool(env.ctx, 'get_active_project_overview', {});
    assert.equal(fullOverview.ok, true);
    const fullData = fullOverview.data as {
      project: { sha256: string };
      extraction: { totalEntries: number };
      decompiler: { totalClassCount: number; xmlDocumentsCount: number };
      workingCopyRevisionsCount: number;
    };
    assert.equal(fullData.project.sha256, apkSha);
    assert.equal(fullData.extraction.totalEntries, 5);
    assert.equal(fullData.decompiler.totalClassCount, 1);
    assert.equal(fullData.decompiler.xmlDocumentsCount, 3);
    assert.equal(fullData.workingCopyRevisionsCount, 1);
  });

  it('6. sync_live_update_preview: handles no project, no revisions, valid XML, Smali-only, mixed XML+Smali, and invalid XML with diagnostics', async () => {
    const empty = makeCtx();
    assert.equal((await executeReaTool(empty.ctx, 'sync_live_update_preview', {})).ok, false);

    const project = makeProject();
    const env = makeCtx({ projects: [project] });

    // No revisions yet
    const none = await executeReaTool(env.ctx, 'sync_live_update_preview', {});
    assert.equal(none.ok, true);
    assert.equal((none.data as { syncedCount: number }).syncedCount, 0);

    // Valid XML revision -> SUCCEEDED
    revisionsByProject.set(project.id, [makeRevision()]);
    const synced = await executeReaTool(env.ctx, 'sync_live_update_preview', {});
    assert.equal(synced.ok, true);
    assert.equal((synced.data as { state: string; appliedArtifactIds: string[] }).state, 'SUCCEEDED');
    assert.equal((synced.data as { appliedArtifactIds: string[] }).appliedArtifactIds.length, 1);
    assert.ok(previewSyncStates.has(project.id));

    // Mixed XML + Smali -> PARTIALLY_APPLIED
    revisionsByProject.set(project.id, [
      makeRevision({ revisionId: 'r1', workingRevisionNumber: 1 }),
      makeRevision({
        revisionId: 'r2',
        workingRevisionNumber: 2,
        artifactId: 'smali:Ldemo/App;',
        artifactPath: 'smali:Ldemo/App;',
        format: 'SMALI',
        content: '.class public Ldemo/App;\n.super Ljava/lang/Object;\n.method public run()V\n    return-void\n.end method\n',
      }),
    ]);
    const partial = await executeReaTool(env.ctx, 'sync_live_update_preview', {});
    assert.equal(partial.ok, true);
    assert.equal((partial.data as { state: string }).state, 'PARTIALLY_APPLIED');

    // Smali-only -> reports REBUILD_REQUIRED cleanly with diagnostics
    revisionsByProject.set(project.id, [
      makeRevision({
        revisionId: 'r3',
        workingRevisionNumber: 3,
        artifactId: 'smali:Ldemo/App;',
        artifactPath: 'smali:Ldemo/App;',
        format: 'SMALI',
        content: '.class public Ldemo/App;\n.super Ljava/lang/Object;\n.method public run()V\n    return-void\n.end method\n',
      }),
    ]);
    const smaliOnly = await executeReaTool(env.ctx, 'sync_live_update_preview', {});
    assert.equal((smaliOnly.data as { state: string }).state, 'REBUILD_REQUIRED');
    assert.equal(smaliOnly.ok, true, 'Smali-only sync should return ok=true with honest REBUILD_REQUIRED state');
    assert.match(smaliOnly.summary, /rebuild/i);

    // Invalid XML -> ok=false and returns diagnostics
    revisionsByProject.set(project.id, [
      makeRevision({
        revisionId: 'r4',
        workingRevisionNumber: 4,
        content: '<resources><string name="broken">unclosed</resources>',
        validationStatus: 'INVALID',
        diagnosticsCount: 1,
      }),
    ]);
    const invalid = await executeReaTool(env.ctx, 'sync_live_update_preview', {});
    assert.equal(invalid.ok, false);
    assert.equal((invalid.data as { state: string }).state, 'FAILED');
    assert.ok(Array.isArray((invalid.data as { diagnostics?: unknown[] }).diagnostics));
    assert.ok(((invalid.data as { diagnostics: unknown[] }).diagnostics.length) > 0);
  });

  it('7. run_rebuild_preflight: validates source integrity, catches invalid Stage 2 edits even without signing profile, and reports signing requirement honestly', async () => {
    const empty = makeCtx();
    assert.equal((await executeReaTool(empty.ctx, 'run_rebuild_preflight', {})).ok, false);

    const project = makeProject();
    const env = makeCtx({ projects: [project] });

    // No revisions -> preflightOk=false, honest signing note + edit validation
    const noRevs = await executeReaTool(env.ctx, 'run_rebuild_preflight', {});
    assert.equal(noRevs.ok, true);
    assert.equal((noRevs.data as { preflightOk: boolean }).preflightOk, false);
    assert.equal((noRevs.data as { revisionsCount: number }).revisionsCount, 0);

    // Valid revision -> Stage 2 edit validation checks pass, while Stage 1 honestly still requires signing profile
    revisionsByProject.set(project.id, [makeRevision()]);
    const validRev = await executeReaTool(env.ctx, 'run_rebuild_preflight', {});
    assert.equal(validRev.ok, true);
    const validData = validRev.data as {
      preflightOk: boolean;
      signingProfileRequired: boolean;
      editsValidationOk: boolean;
      invalidRevisions: string[];
    };
    assert.equal(validData.preflightOk, false, 'Full preflight must stay fail-closed without a signing profile');
    assert.equal(validData.signingProfileRequired, true);
    assert.equal(validData.editsValidationOk, true);
    assert.deepEqual(validData.invalidRevisions, []);

    // Invalid revision -> Stage 2 MUST catch it even without a signing profile
    revisionsByProject.set(project.id, [
      makeRevision({
        revisionId: 'rev_bad',
        artifactPath: 'res/values/strings.xml',
        validationStatus: 'INVALID',
        diagnosticsCount: 2,
      }),
    ]);
    const badRev = await executeReaTool(env.ctx, 'run_rebuild_preflight', {});
    assert.equal(badRev.ok, true);
    const badData = badRev.data as {
      preflightOk: boolean;
      editsValidationOk: boolean;
      invalidRevisions: string[];
      diagnostics: Array<{ stage: string; code: string }>;
    };
    assert.equal(badData.preflightOk, false);
    assert.equal(badData.editsValidationOk, false);
    assert.ok(badData.invalidRevisions.includes('res/values/strings.xml'));
    assert.ok(badData.diagnostics.some((d) => d.stage === 'VALIDATE_EDITS' && d.code === 'INVALID_REVISION_CONTENT'));
  });

  it('8. list_jobs_and_activity: returns all jobs when projectId omitted, filters strictly when supplied, rejects unknown projectId, and clamps limit', async () => {
    const p1 = makeProject({ id: 'proj_1', name: 'One' });
    const p2 = makeProject({ id: 'proj_2', name: 'Two' });
    const jobs: AnalysisJobRecord[] = [
      { jobId: 'j1', projectId: 'proj_1', projectName: 'One', sessionType: 'STATIC_ANALYSIS', jobType: 'EXTRACTION_V1', stateKind: 'SUCCEEDED', createdAtEpochMs: 1, updatedAtEpochMs: 1 },
      { jobId: 'j2', projectId: 'proj_2', projectName: 'Two', sessionType: 'STATIC_ANALYSIS', jobType: 'DEX_DECOMPILE', stateKind: 'SUCCEEDED', createdAtEpochMs: 2, updatedAtEpochMs: 2 },
      { jobId: 'j3', projectId: 'proj_1', projectName: 'One', sessionType: 'STATIC_ANALYSIS', jobType: 'DEX_DECOMPILE', stateKind: 'FAILED', createdAtEpochMs: 3, updatedAtEpochMs: 3 },
    ];
    const activity: ActivityEventRecord[] = [
      { id: 1, actionTitle: 'Imported One', detail: 'ok', timestampEpochMs: 1 },
      { id: 2, actionTitle: 'Imported Two', detail: 'ok', timestampEpochMs: 2 },
      { id: 3, actionTitle: 'Decompiled One', detail: 'ok', timestampEpochMs: 3 },
    ];
    const { ctx } = makeCtx({ projects: [p1, p2], selectedProjectId: 'proj_1', jobs, activity });

    // Omitted projectId should return ALL workstation jobs (not silently filtered to selectedProjectId)
    const allRes = await executeReaTool(ctx, 'list_jobs_and_activity', {});
    assert.equal(allRes.ok, true);
    assert.equal((allRes.data as { jobs: unknown[] }).jobs.length, 3);
    assert.equal((allRes.data as { activity: unknown[] }).activity.length, 3);

    // Explicit projectId filters strictly
    const p2Res = await executeReaTool(ctx, 'list_jobs_and_activity', { projectId: 'proj_2' });
    assert.equal(p2Res.ok, true);
    assert.equal((p2Res.data as { jobs: Array<{ jobId: string }> }).jobs.length, 1);
    assert.equal((p2Res.data as { jobs: Array<{ jobId: string }> }).jobs[0].jobId, 'j2');

    // Explicit unknown projectId must NOT silently return all jobs
    const badRes = await executeReaTool(ctx, 'list_jobs_and_activity', { projectId: 'nonexistent_proj' });
    assert.equal(badRes.ok, false);
    assert.equal((badRes.data as { jobs: unknown[] }).jobs.length, 0);

    // Limit clamping (0 -> min 1)
    const clamped = await executeReaTool(ctx, 'list_jobs_and_activity', { limit: 0 });
    assert.equal(clamped.ok, true);
    assert.equal((clamped.data as { jobs: unknown[] }).jobs.length, 1);
  });
});

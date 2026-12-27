import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import type {
  DecompilerProjectData,
  EditorTransactionInput,
  EditorTransactionResult,
  EditorTransactionError,
  ExtractionReport,
  InspectorProject,
  WorkingCopyDraft,
  WorkingCopyRevision,
} from '../core/models';
import { localStore } from '../core/storage';
import { editorStorage } from '../core/editorStorage';
import { prepareAtomicTransaction } from '../engines/editorEngine';
import { sha256Hex } from '../core/security';
import { runReaAgentTurn, type PendingEditApproval } from '../features/ai/reaAgentClient';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor';

function makeProject(): InspectorProject {
  return {
    id: 'proj_b3',
    name: 'Batch3EditApp',
    packageNameHint: 'com.demo.b3',
    versionName: '1.0.0',
    versionCode: 1,
    minSdkVersion: 24,
    targetSdkVersion: 34,
    appLabel: 'Batch3EditApp',
    containerType: 'APK',
    internalSourceCopyPath: 'projects/proj_b3/source.apk',
    dexCount: 1,
    nativeAbis: [],
    splitCount: 0,
    validationStatus: 'VALID',
    warningsSummary: null,
    projectState: 'READY',
    analysisStatus: 'INDEXED',
    latestExtractionStatus: 'COMPLETED',
    latestExtractionVersion: 1,
    fileMetadata: {
      displayName: 'batch3.apk',
      byteSize: 2048,
      mimeType: 'application/vnd.android.package-archive',
      sha256Hex: 'c'.repeat(64),
      sourceUriReference: 'local://batch3.apk',
      importedAtEpochMs: 1000,
      isReadOnlySource: true,
    },
    workspaceRelativePath: 'projects/proj_b3',
    createdAtEpochMs: 1000,
    lastOpenedAtEpochMs: 2000,
  };
}

const STRINGS_XML = '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <string name="app_name">Batch3</string>\n  <string name="greeting">Hello</string>\n</resources>';
const CONFIG_JSON = '{"mode":"prod","retries":3}';
const SMALI_SRC = '.class public Lcom/demo/b3/MainActivity;\n.super Ljava/lang/Object;\n.method public run()V\n    return-void\n.end method\n';

describe('AI Tool Calling — Batch 3 (Working-Copy Editing & Approval Gate: 4 tools)', () => {
  const archives = new Map<string, Uint8Array>();
  const extractions = new Map<string, ExtractionReport>();
  const decompilerData = new Map<string, DecompilerProjectData>();
  const revisionsStore = new Map<string, WorkingCopyRevision[]>();
  const draftsStore = new Map<string, WorkingCopyDraft[]>();

  const originals = {
    getProjectArchive: localStore.getProjectArchive,
    getExtractionReport: localStore.getExtractionReport,
    saveExtractionReport: localStore.saveExtractionReport,
    getExtractedEntry: localStore.getExtractedEntry,
    getDecompilerData: localStore.getDecompilerData,
    getRevisions: editorStorage.getRevisions,
    getProjectDrafts: editorStorage.getProjectDrafts,
    commitTransaction: editorStorage.commitTransaction,
    restoreRevision: editorStorage.restoreRevision,
    origFetch: globalThis.fetch,
  };

  beforeEach(async () => {
    archives.clear();
    extractions.clear();
    decompilerData.clear();
    revisionsStore.clear();
    draftsStore.clear();

    const apk = zipSync({
      'AndroidManifest.xml': strToU8('<manifest package="com.demo.b3" />'),
      'classes.dex': new Uint8Array([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x35, 0x00]),
      'res/values/strings.xml': strToU8(STRINGS_XML),
      'assets/config.json': strToU8(CONFIG_JSON),
      'src/com/demo/b3/MainActivity.java': strToU8('public class MainActivity {}'),
    });
    archives.set('proj_b3', apk);
    extractions.set('proj_b3', {
      projectId: 'proj_b3',
      extractionVersion: 1,
      status: 'COMPLETED',
      totalEntries: 5,
      totalUncompressedBytes: 1024,
      categoryCounts: { MANIFEST: 1, DEX: 1, RESOURCES: 1, LAYOUTS: 0, ASSETS: 1, NATIVE_LIBS: 0, SIGNING: 0, OTHER: 1 },
      artifacts: [
        { archivePath: 'AndroidManifest.xml', category: 'MANIFEST', byteSize: 32, isText: true },
        { archivePath: 'classes.dex', category: 'DEX', byteSize: 8, isText: false },
        { archivePath: 'res/values/strings.xml', category: 'RESOURCES', byteSize: STRINGS_XML.length, isText: true },
        { archivePath: 'assets/config.json', category: 'ASSETS', byteSize: CONFIG_JSON.length, isText: true },
        { archivePath: 'src/com/demo/b3/MainActivity.java', category: 'OTHER', byteSize: 28, isText: true },
      ],
      warnings: [],
      extractedAtEpochMs: 1000,
      manifestOverview: {
        packageName: 'com.demo.b3',
        versionName: '1.0.0',
        versionCode: 1,
        minSdkVersion: 24,
        targetSdkVersion: 34,
        appLabel: 'Batch3EditApp',
        permissions: [],
        features: [],
        components: [],
        decodedXml: '<manifest package="com.demo.b3" />',
      },
    });
    decompilerData.set('proj_b3', {
      job: {
        jobId: 'dec_b3',
        projectId: 'proj_b3',
        status: 'COMPLETED',
        totalDexCount: 1,
        totalClassCount: 1,
        decompiledClassCount: 1,
        totalMethodCount: 1,
        decodedResourceCount: 1,
        cacheHit: false,
        warnings: [],
        startedAtEpochMs: 1000,
        completedAtEpochMs: 1010,
      },
      dexVersions: ['035'],
      classes: [
        {
          classId: 'cls_1',
          dexFileName: 'classes.dex',
          descriptor: 'Lcom/demo/b3/MainActivity;',
          packageName: 'com.demo.b3',
          simpleName: 'MainActivity',
          displayName: 'com.demo.b3.MainActivity',
          mappedDisplayName: null,
          effectiveDisplayName: 'com.demo.b3.MainActivity',
          superClassDescriptor: 'Ljava/lang/Object;',
          interfaces: [],
          accessFlags: ['public'],
          isObfuscated: false,
          fields: [],
          methods: [],
          methodRefs: [],
          stringConstants: [],
          javaLikeCode: 'public class MainActivity {}',
          smaliCode: SMALI_SRC,
          hasLineNumbers: true,
          warnings: [],
        },
      ],
      resources: [],
      xmlDocuments: [{ path: 'res/values/strings.xml', type: 'VALUES', content: STRINGS_XML }],
    });

    localStore.getProjectArchive = async (pid) => archives.get(pid);
    localStore.getExtractionReport = async (pid) => extractions.get(pid);
    localStore.saveExtractionReport = async (pid, r) => {
      extractions.set(pid, r);
    };
    localStore.getExtractedEntry = async () => undefined;
    localStore.getDecompilerData = async (pid) => decompilerData.get(pid);

    editorStorage.getRevisions = async (pid, artifactId) => {
      const list = revisionsStore.get(pid) ?? [];
      return artifactId ? list.filter((r) => r.artifactId === artifactId) : [...list];
    };
    editorStorage.getProjectDrafts = async (pid) => [...(draftsStore.get(pid) ?? [])];
    editorStorage.commitTransaction = async (
      projectId: string,
      inputs: EditorTransactionInput[],
    ): Promise<EditorTransactionResult | EditorTransactionError> => {
      const existing = revisionsStore.get(projectId) ?? [];
      const nextRev = existing.reduce((m, r) => Math.max(m, r.workingRevisionNumber), 0) + 1;
      const prepared = await prepareAtomicTransaction(
        projectId,
        inputs,
        nextRev,
        (aid) => [...existing].reverse().find((r) => r.artifactId === aid),
      );
      if (!prepared.ok) return prepared;
      revisionsStore.set(projectId, [...existing, ...prepared.revisions]);
      return prepared;
    };
    editorStorage.restoreRevision = async (projectId, artifactId, targetRevisionId, originalContent, originalSha256, note) => {
      const list = revisionsStore.get(projectId) ?? [];
      const target = list.find((r) => r.revisionId === targetRevisionId && r.artifactId === artifactId);
      if (!target) {
        return { ok: false, code: 'PERSISTENCE_ERROR', message: 'Target revision not found.', artifactPath: '' };
      }
      return editorStorage.commitTransaction(projectId, [
        {
          artifactId,
          artifactPath: target.artifactPath,
          format: target.format,
          originalContent,
          originalSha256,
          newContent: target.content,
          changeType: 'RESTORE',
          note: note ?? `Restored from Rev #${target.workingRevisionNumber}`,
          restoredFromRevisionId: target.revisionId,
        },
      ]);
    };
  });

  afterEach(() => {
    localStore.getProjectArchive = originals.getProjectArchive;
    localStore.getExtractionReport = originals.getExtractionReport;
    localStore.saveExtractionReport = originals.saveExtractionReport;
    localStore.getExtractedEntry = originals.getExtractedEntry;
    localStore.getDecompilerData = originals.getDecompilerData;
    editorStorage.getRevisions = originals.getRevisions;
    editorStorage.getProjectDrafts = originals.getProjectDrafts;
    editorStorage.commitTransaction = originals.commitTransaction;
    editorStorage.restoreRevision = originals.restoreRevision;
    globalThis.fetch = originals.origFetch;
  });

  function makeCtx(projects: InspectorProject[] = [makeProject()]): ReaToolExecutionContext {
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

  it('1. write_working_copy_file: saves valid XML/JSON/Smali, rejects invalid XML/JSON, missing newContent, traversal, and read-only format override bypass', async () => {
    const ctx = makeCtx();

    // Missing/non-string newContent must fail instead of wiping file to ""
    const missingContent = await executeReaTool(ctx, 'write_working_copy_file', {
      artifactPath: 'assets/config.json',
    });
    assert.equal(missingContent.ok, false, 'Omitting newContent must not silently overwrite file with empty string');

    // Format override bypass on read-only classes.dex / .java must be rejected!
    const bypassDex = await executeReaTool(ctx, 'write_working_copy_file', {
      artifactPath: 'classes.dex',
      format: 'TEXT_RESOURCE',
      newContent: 'corrupted',
    });
    assert.equal(bypassDex.ok, false, 'Read-only classes.dex must not allow format override bypass');

    const bypassJava = await executeReaTool(ctx, 'write_working_copy_file', {
      artifactPath: 'src/com/demo/b3/MainActivity.java',
      format: 'TEXT_RESOURCE',
      newContent: 'public class Hacked {}',
    });
    assert.equal(bypassJava.ok, false, 'Read-only reconstructed .java must not allow format override bypass');

    // Traversal rejected
    const badPath = await executeReaTool(ctx, 'write_working_copy_file', {
      artifactPath: '../evil.xml',
      newContent: '<ok/>',
    });
    assert.equal(badPath.ok, false);

    // Invalid XML rejected by editor validation
    const badXml = await executeReaTool(ctx, 'write_working_copy_file', {
      artifactPath: 'res/values/strings.xml',
      newContent: '<resources><string name="broken">oops</resources>',
    });
    assert.equal(badXml.ok, false);

    // Invalid JSON rejected by editor validation
    const badJson = await executeReaTool(ctx, 'write_working_copy_file', {
      artifactPath: 'assets/config.json',
      newContent: '{"mode": broken}',
    });
    assert.equal(badJson.ok, false);

    // Valid JSON write succeeds
    const goodJson = await executeReaTool(ctx, 'write_working_copy_file', {
      artifactPath: 'assets/config.json',
      newContent: '{"mode":"staging","retries":5}',
      note: 'Switch to staging',
    });
    assert.equal(goodJson.ok, true);
    assert.equal(goodJson.mutated?.revisionNumber, 1);

    // Valid Smali write succeeds
    const goodSmali = await executeReaTool(ctx, 'write_working_copy_file', {
      artifactPath: 'smali:Lcom/demo/b3/MainActivity;',
      newContent: '.class public Lcom/demo/b3/MainActivity;\n.super Ljava/lang/Object;\n.method public run()V\n    nop\n    return-void\n.end method\n',
    });
    assert.equal(goodSmali.ok, true);
    assert.equal(goodSmali.mutated?.revisionNumber, 2);
  });

  it('2. patch_working_copy_file: patches unique target, rejects missing/multi/non-string replacement, supports replaceAll', async () => {
    const ctx = makeCtx();

    // Missing replacement must fail instead of silently deleting matched snippet
    const missingRepl = await executeReaTool(ctx, 'patch_working_copy_file', {
      artifactPath: 'res/values/strings.xml',
      target: 'Batch3',
    });
    assert.equal(missingRepl.ok, false, 'Omitting replacement must not silently delete target text');

    // Empty target rejected
    assert.equal(
      (await executeReaTool(ctx, 'patch_working_copy_file', { artifactPath: 'res/values/strings.xml', target: '', replacement: 'x' })).ok,
      false,
    );

    // Missing target snippet rejected
    assert.equal(
      (await executeReaTool(ctx, 'patch_working_copy_file', { artifactPath: 'res/values/strings.xml', target: 'NO_SUCH_TEXT', replacement: 'x' })).ok,
      false,
    );

    // Ambiguous multiple match rejected unless replaceAll=true
    const ambig = await executeReaTool(ctx, 'patch_working_copy_file', {
      artifactPath: 'res/values/strings.xml',
      target: '<string',
      replacement: '<string',
    });
    assert.equal(ambig.ok, false);
    assert.match(ambig.summary, /multiple/i);

    // Unique patch succeeds
    const patched = await executeReaTool(ctx, 'patch_working_copy_file', {
      artifactPath: 'res/values/strings.xml',
      target: '<string name="app_name">Batch3</string>',
      replacement: '<string name="app_name">Batch3 Patched</string>',
    });
    assert.equal(patched.ok, true);
    assert.equal((patched.data as { occurrencesReplaced: number }).occurrencesReplaced, 1);

    // replaceAll replaces both occurrences
    const allPatched = await executeReaTool(ctx, 'patch_working_copy_file', {
      artifactPath: 'res/values/strings.xml',
      target: '</string>',
      replacement: '!</string>',
      replaceAll: true,
    });
    assert.equal(allPatched.ok, true);
    assert.equal((allPatched.data as { occurrencesReplaced: number }).occurrencesReplaced, 2);
  });

  it('3. list_working_copy_revisions & 4. restore_working_copy_revision: lists filtered revisions (with prefix normalization), rolls back cleanly, rejects invalid IDs', async () => {
    const ctx = makeCtx();

    // Missing revisionId / artifactPath rejected cleanly
    assert.equal(
      (await executeReaTool(ctx, 'restore_working_copy_revision', { artifactPath: 'assets/config.json', revisionId: '' })).ok,
      false,
    );

    const w1 = await executeReaTool(ctx, 'write_working_copy_file', {
      artifactPath: 'assets/config.json',
      newContent: '{"v":1}',
    });
    const rev1Id = (w1.data as { revision: { revisionId: string } }).revision.revisionId;

    await executeReaTool(ctx, 'write_working_copy_file', {
      artifactPath: 'assets/config.json',
      newContent: '{"v":2}',
    });

    // Filter with extracted/v1/ prefix should still match assets/config.json
    const listedPrefixed = await executeReaTool(ctx, 'list_working_copy_revisions', {
      artifactPath: 'extracted/v1/assets/config.json',
    });
    assert.equal(listedPrefixed.ok, true);
    assert.equal(
      (listedPrefixed.data as { revisions: unknown[] }).revisions.length,
      2,
      'list_working_copy_revisions should normalize extracted/v1/ prefix',
    );

    // Nonexistent revisionId fails
    const badRestore = await executeReaTool(ctx, 'restore_working_copy_revision', {
      artifactPath: 'assets/config.json',
      revisionId: 'rev_does_not_exist',
    });
    assert.equal(badRestore.ok, false);

    // Valid rollback creates rev #3 with v1 content
    const restored = await executeReaTool(ctx, 'restore_working_copy_revision', {
      artifactPath: 'assets/config.json',
      revisionId: rev1Id,
      note: 'Rollback to v1',
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.mutated?.kind, 'RESTORE');
    assert.equal(restored.mutated?.revisionNumber, 3);

    const readBack = await executeReaTool(ctx, 'read_text_artifact', { path: 'assets/config.json' });
    assert.match((readBack.data as { content: string }).content, /"v":1/);
    assert.ok((await sha256Hex('x')).length === 64);
  });

  it('5. Approval Gate: handles Approve, Deny, and Abort while pending approval with valid sanitized nextSteps', async () => {
    const ctx = makeCtx();

    // Case A: Deny edit -> tool NOT executed, trace status = 'denied'
    let round = 0;
    globalThis.fetch = (async () => {
      round += 1;
      if (round === 1) {
        return new Response(
          JSON.stringify({
            ok: true,
            steps: [
              { type: 'thought', signature: 'sig_deny_1', summary: [{ type: 'text', text: 'Proposing edit' }] },
              {
                type: 'function_call',
                id: 'call_deny',
                name: 'write_working_copy_file',
                arguments: { artifactPath: 'assets/config.json', newContent: '{"denied":true}' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, output_text: 'Understood, edit skipped.', steps: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const ac1 = new AbortController();
    const denyRes = await runReaAgentTurn({
      userText: 'Change config',
      priorSteps: [],
      thinkingLevel: 'low',
      activeProjectContext: '',
      requireEditApproval: true,
      toolContext: ctx,
      signal: ac1.signal,
      onProgress: () => {},
      onRequestApproval: (pending: PendingEditApproval) => pending.resolve(false),
    });
    assert.equal(denyRes.toolCalls[0].status, 'denied');
    assert.equal((revisionsStore.get('proj_b3') ?? []).length, 0);

    // Case B: Approve edit -> tool executes and commits rev #1
    round = 0;
    globalThis.fetch = (async () => {
      round += 1;
      if (round === 1) {
        return new Response(
          JSON.stringify({
            ok: true,
            steps: [
              { type: 'thought', signature: 'sig_ok_1', summary: [{ type: 'text', text: 'Applying edit' }] },
              {
                type: 'function_call',
                id: 'call_ok',
                name: 'write_working_copy_file',
                arguments: { artifactPath: 'assets/config.json', newContent: '{"approved":true}' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, output_text: 'Saved rev #1.', steps: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const ac2 = new AbortController();
    const approveRes = await runReaAgentTurn({
      userText: 'Change config',
      priorSteps: [],
      thinkingLevel: 'low',
      activeProjectContext: '',
      requireEditApproval: true,
      toolContext: ctx,
      signal: ac2.signal,
      onProgress: () => {},
      onRequestApproval: (pending: PendingEditApproval) => pending.resolve(true),
    });
    assert.equal(approveRes.toolCalls[0].status, 'done');
    assert.equal((revisionsStore.get('proj_b3') ?? []).length, 1);

    // Case C: Abort while pending approval -> must return aborted=true and NO dangling function_call
    round = 0;
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          ok: true,
          steps: [
            { type: 'thought', signature: 'sig_ab_1', summary: [{ type: 'text', text: 'Waiting' }] },
            {
              type: 'function_call',
              id: 'call_ab',
              name: 'write_working_copy_file',
              arguments: { artifactPath: 'assets/config.json', newContent: '{"aborted":true}' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const ac3 = new AbortController();
    const abortRes = await runReaAgentTurn({
      userText: 'Change config',
      priorSteps: [],
      thinkingLevel: 'low',
      activeProjectContext: '',
      requireEditApproval: true,
      toolContext: ctx,
      signal: ac3.signal,
      onProgress: () => {},
      onRequestApproval: () => {
        setTimeout(() => ac3.abort(), 5);
      },
    });
    assert.equal(abortRes.aborted, true, 'Aborting during approval prompt must return aborted: true');
    assert.equal(abortRes.toolCalls[0].status, 'denied');
    const lastStep = abortRes.nextSteps[abortRes.nextSteps.length - 1] as { type?: string };
    assert.notEqual(lastStep?.type, 'function_call', 'Aborted approval must not leave a dangling function_call in nextSteps');
  });
});

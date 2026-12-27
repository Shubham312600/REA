import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeChangeImpact,
  assertSafeEditorPath,
  buildLineDiff,
  computeSha256Hex,
  createChangeEventContract,
  createInMemoryEditorStore,
  createUndoRedoState,
  DEFAULT_MAX_EDIT_BYTES,
  formatXmlExplicitPreview,
  getArtifactEditCapability,
  normalizeLegacySmaliDescriptors,
  previewFindReplace,
  pushUndoState,
  redoState,
  undoState,
  validateArtifactContent,
} from './editorEngine';
import type { DecompilerProjectData, DecodedManifestOverview } from '../core/models';

const SAMPLE_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <string name="app_name">Inspector</string>
  <color name="primary">#9D7BFF</color>
</resources>`;

const SAMPLE_SMALI = `.class public Lcom/example/MainActivity;
.super Ljava/lang/Object;

.method public onCreate(Landroid/os/Bundle;)V
  .registers 2
  const-string v0, "ready"
  invoke-virtual {p0}, Lcom/example/Helper;->ping()V
  return-void
.end method`;

const SAMPLE_DECOMPILER_DATA: DecompilerProjectData = {
  job: {
    jobId: 'job-1',
    projectId: 'proj-1',
    cacheKey: 'ck',
    providerId: 'builtin',
    providerVersion: '1.0',
    extractionVersion: 1,
    activeMappingSha256: null,
    status: 'SUCCEEDED',
    completedAtEpochMs: 1,
    totalDexCount: 1,
    totalClassCount: 2,
    decompiledClassCount: 2,
    totalMethodCount: 2,
    decodedResourceCount: 2,
    cacheHit: false,
    warnings: [],
  },
  classes: [
    {
      classId: 'cls-main',
      dexFileName: 'classes.dex',
      descriptor: 'Lcom/example/MainActivity;',
      packageName: 'com.example',
      simpleName: 'MainActivity',
      effectiveDisplayName: 'com.example.MainActivity',
      superClassDescriptor: 'Ljava/lang/Object;',
      interfaces: [],
      accessFlags: ['public'],
      fields: [],
      methods: [
        {
          methodId: 'm1',
          name: 'onCreate',
          displayName: 'onCreate',
          descriptor: '(Landroid/os/Bundle;)V',
          returnType: 'void',
          parameterTypes: ['android.os.Bundle'],
          accessFlags: ['public'],
          isStatic: false,
          isConstructor: false,
          codeSize: 10,
          hasLineNumbers: true,
          invokedMethods: [],
          callSites: [
            {
              opcode: 'invoke-virtual',
              targetClassDescriptor: 'Lcom/example/Helper;',
              targetMethodName: 'ping',
              targetDescriptor: '()V',
              targetDisplayName: 'Helper.ping',
            },
          ],
        },
      ],
      stringConstants: ['activity_main'],
      hasLineNumbers: true,
      isObfuscated: false,
      javaLikeCode: 'class MainActivity {}',
      smaliCode: SAMPLE_SMALI,
      warnings: [],
    },
    {
      classId: 'cls-helper',
      dexFileName: 'classes.dex',
      descriptor: 'Lcom/example/Helper;',
      packageName: 'com.example',
      simpleName: 'Helper',
      effectiveDisplayName: 'com.example.Helper',
      superClassDescriptor: 'Ljava/lang/Object;',
      interfaces: [],
      accessFlags: ['public'],
      fields: [],
      methods: [],
      stringConstants: [],
      hasLineNumbers: true,
      isObfuscated: false,
      javaLikeCode: 'class Helper {}',
      smaliCode: '.class public Lcom/example/Helper;\n.super Ljava/lang/Object;',
      warnings: [],
    },
  ],
  resources: [
    { resourceIdHex: '0x7f010001', type: 'string', name: 'app_name', qualifier: '', value: 'Inspector', isFilePath: false },
    { resourceIdHex: '0x7f020001', type: 'color', name: 'primary', qualifier: '', value: '#9D7BFF', isFilePath: false },
  ],
  xmlDocuments: [],
  dexVersions: [],
};

const SAMPLE_MANIFEST: DecodedManifestOverview = {
  packageName: 'com.example.demo',
  versionName: '1.0.0',
  versionCode: 1,
  minSdkVersion: 24,
  targetSdkVersion: 34,
  appLabel: 'Demo',
  debuggable: true,
  resizeableActivity: true,
  permissions: [],
  components: [],
  decodedXml: '',
  isBinaryDecoded: true,
  warnings: [],
};

describe('Part 12 editorEngine', () => {
  it('enforces strict editable vs read-only capability matrix', () => {
    assert.equal(getArtifactEditCapability('res/values/strings.xml').canSave, true);
    assert.equal(getArtifactEditCapability('assets/config.json').canSave, true);
    assert.equal(getArtifactEditCapability('smali/com/example/MainActivity.smali').canSave, true);

    const readOnlyCases = [
      ['src/com/example/MainActivity.java', 'JAVA_LIKE_RECONSTRUCTED'],
      ['resources.arsc', 'BINARY_RESOURCE_TABLE'],
      ['classes.dex', 'COMPILED_DEX'],
      ['lib/arm64-v8a/libnative.so', 'NATIVE_LIBRARY'],
      ['META-INF/CERT.RSA', 'SIGNING_META'],
      ['assets/blob.bin', 'BINARY_OR_UNKNOWN'],
    ] as const;

    for (const [path, expectedFormat] of readOnlyCases) {
      const cap = getArtifactEditCapability(path);
      assert.equal(cap.format, expectedFormat, `format for ${path}`);
      assert.equal(cap.supportLevel, 'READ_ONLY', `supportLevel for ${path}`);
      assert.equal(cap.canSave, false, `canSave must be false for ${path}`);
    }
  });

  it('validates well-formed XML, JSON, text, and Smali with accurate diagnostics', () => {
    const okXml = validateArtifactContent('res/values/strings.xml', 'DECODED_XML', SAMPLE_XML);
    assert.equal(okXml.status, 'VALID');

    const badXml = validateArtifactContent(
      'res/layout/activity_main.xml',
      'DECODED_XML',
      '<LinearLayout>\n  <TextView android:text="@string/missing" />\n</FrameLayout>',
      { knownResourceIds: new Set(['string/app_name']) },
    );
    assert.equal(badXml.status, 'INVALID');
    const mismatch = badXml.diagnostics.find((d) => d.code === 'XML_MISMATCHED_TAG');
    assert.ok(mismatch);
    assert.equal(mismatch.line, 3);
    assert.ok(badXml.diagnostics.some((d) => d.code === 'XML_UNRESOLVED_RESOURCE_REF'));

    const okJson = validateArtifactContent('assets/config.json', 'TEXT_RESOURCE', '{"enabled":true}');
    assert.equal(okJson.status, 'VALID');

    const badJson = validateArtifactContent('assets/config.json', 'TEXT_RESOURCE', '{\n  "a": 1,\n}');
    assert.equal(badJson.status, 'INVALID');
    assert.ok(badJson.diagnostics.some((d) => d.code === 'JSON_SYNTAX_ERROR'));

    const okSmali = validateArtifactContent('smali/MainActivity.smali', 'SMALI', SAMPLE_SMALI);
    assert.equal(okSmali.status, 'VALID');
    assert.ok(okSmali.diagnostics.some((d) => d.code === 'SMALI_DEX_REASSEMBLY_DEFERRED' && d.severity === 'INFO'));

    const badSmali = validateArtifactContent(
      'smali/Broken.smali',
      'SMALI',
      '.method public bad()\n  .registers abc\n  const-string v0, "unclosed',
    );
    assert.equal(badSmali.status, 'INVALID');
    assert.ok(badSmali.diagnostics.some((d) => d.code === 'SMALI_MISSING_CLASS'));
    assert.ok(badSmali.diagnostics.some((d) => d.code === 'SMALI_BAD_REGISTER_COUNT'));
    assert.ok(badSmali.diagnostics.some((d) => d.code === 'SMALI_UNCLOSED_STRING'));
    assert.ok(badSmali.diagnostics.some((d) => d.code === 'SMALI_UNCLOSED_METHOD'));
  });

  it('rejects encoding issues, oversized files, and unsafe paths', () => {
    const nullByte = validateArtifactContent('assets/note.txt', 'TEXT_RESOURCE', 'hello\0world');
    assert.equal(nullByte.status, 'INVALID');
    assert.equal(nullByte.encoding, 'UTF-8_WITH_ISSUES');
    assert.ok(nullByte.diagnostics.some((d) => d.code === 'ENCODING_NULL_BYTE'));

    const replacement = validateArtifactContent('assets/note.txt', 'TEXT_RESOURCE', 'hello\uFFFDworld');
    assert.equal(replacement.status, 'VALID_WITH_WARNINGS');

    const huge = 'a'.repeat(DEFAULT_MAX_EDIT_BYTES + 10);
    const tooLarge = validateArtifactContent('assets/huge.txt', 'TEXT_RESOURCE', huge);
    assert.equal(tooLarge.status, 'INVALID');
    assert.ok(tooLarge.diagnostics.some((d) => d.code === 'SIZE_LIMIT_EXCEEDED'));

    for (const badPath of ['../secret.xml', '/etc/passwd', 'res\\values\\strings.xml', 'res/a\0b.xml', 'res/%2e%2e/x.xml']) {
      const check = assertSafeEditorPath(badPath);
      assert.equal(check.ok, false, `must reject ${badPath}`);
    }
    const goodPath = assertSafeEditorPath('res/values/strings.xml');
    assert.equal(goodPath.ok, true);
  });

  it('supports explicit XML format preview, diffing, find/replace preview, and undo/redo', () => {
    const formatted = formatXmlExplicitPreview('<resources><string name="a">b</string></resources>');
    assert.equal(formatted.ok, true);
    if (formatted.ok) {
      assert.equal(formatted.formatted.split('\n')[0], '<resources>');
    }
    const formatBad = formatXmlExplicitPreview('<resources><string></resources>');
    assert.equal(formatBad.ok, false);

    const diff = buildLineDiff('line1\nline2\nline3', 'line1\nline2_mod\nline3\nline4');
    assert.ok(diff.some((d) => d.kind === 'removed' && d.text === 'line2'));
    assert.ok(diff.some((d) => d.kind === 'added' && d.text === 'line2_mod'));
    assert.ok(diff.some((d) => d.kind === 'added' && d.text === 'line4'));

    const replaceRes = previewFindReplace('foo bar FOO', 'foo', 'baz', { caseSensitive: false });
    assert.equal(replaceRes.ok, true);
    if (replaceRes.ok) {
      assert.equal(replaceRes.matchCount, 2);
      assert.equal(replaceRes.replacedText, 'baz bar baz');
    }
    const badRegex = previewFindReplace('abc', '[unclosed', 'x', { useRegex: true });
    assert.equal(badRegex.ok, false);

    let history = createUndoRedoState('v1');
    history = pushUndoState(history, 'v2');
    history = pushUndoState(history, 'v3');
    history = undoState(history);
    assert.equal(history.present, 'v2');
    history = undoState(history);
    assert.equal(history.present, 'v1');
    history = redoState(history);
    assert.equal(history.present, 'v2');
  });

  it('commits atomic multi-file transactions, rolls back on error, restores without deleting history, and never alters original hash', async () => {
    const originalApkBytes = 'PK\x03\x04_IMMUTABLE_ORIGINAL_APK_BYTES_v1';
    const originalApkHashBefore = await computeSha256Hex(originalApkBytes);
    const originalXmlHash = await computeSha256Hex(SAMPLE_XML);

    const store = createInMemoryEditorStore();

    // 1. Reject read-only Java-like save attempt
    const roAttempt = await store.commitTransaction('proj-1', [{
      artifactId: 'art-java',
      artifactPath: 'src/com/example/MainActivity.java',
      format: 'JAVA_LIKE_RECONSTRUCTED',
      originalContent: 'class MainActivity {}',
      originalSha256: await computeSha256Hex('class MainActivity {}'),
      newContent: 'class MainActivity { int x; }',
      changeType: 'EDIT',
    }]);
    assert.equal(roAttempt.ok, false);
    if (!roAttempt.ok) assert.equal(roAttempt.code, 'READ_ONLY_FORMAT');

    // 2. Multi-file atomic rollback when second file fails validation
    const badTx = await store.commitTransaction('proj-1', [
      {
        artifactId: 'art-xml',
        artifactPath: 'res/values/strings.xml',
        format: 'DECODED_XML',
        originalContent: SAMPLE_XML,
        originalSha256: originalXmlHash,
        newContent: SAMPLE_XML.replace('Inspector', 'Inspector Mod'),
        changeType: 'TRANSACTION_EDIT',
      },
      {
        artifactId: 'art-json',
        artifactPath: 'assets/config.json',
        format: 'TEXT_RESOURCE',
        originalContent: '{"a":1}',
        originalSha256: await computeSha256Hex('{"a":1}'),
        newContent: '{broken json',
        changeType: 'TRANSACTION_EDIT',
      },
    ]);
    assert.equal(badTx.ok, false);
    assert.equal((await store.getRevisions('proj-1')).length, 0, 'rollback must leave zero revisions');

    // 3. Valid multi-file commit succeeds atomically
    const goodTx1 = await store.commitTransaction('proj-1', [
      {
        artifactId: 'art-xml',
        artifactPath: 'res/values/strings.xml',
        format: 'DECODED_XML',
        originalContent: SAMPLE_XML,
        originalSha256: originalXmlHash,
        newContent: SAMPLE_XML.replace('Inspector', 'Inspector v2'),
        changeType: 'TRANSACTION_EDIT',
        note: 'Rename app',
      },
      {
        artifactId: 'art-json',
        artifactPath: 'assets/config.json',
        format: 'TEXT_RESOURCE',
        originalContent: '{"a":1}',
        originalSha256: await computeSha256Hex('{"a":1}'),
        newContent: '{"a":2}',
        changeType: 'TRANSACTION_EDIT',
        note: 'Bump config',
      },
    ]);
    assert.equal(goodTx1.ok, true);
    if (!goodTx1.ok) return;
    assert.equal(goodTx1.workingRevision, 1);
    const rev1XmlId = goodTx1.revisions[0].revisionId;
    assert.equal(goodTx1.changeEvents[0].appliedToRunningProcess, false);

    // 4. Second edit to XML creates Rev #2
    const goodTx2 = await store.commitTransaction('proj-1', [{
      artifactId: 'art-xml',
      artifactPath: 'res/values/strings.xml',
      format: 'DECODED_XML',
      originalContent: SAMPLE_XML,
      originalSha256: originalXmlHash,
      newContent: SAMPLE_XML.replace('Inspector', 'Inspector v3'),
      changeType: 'EDIT',
    }]);
    assert.equal(goodTx2.ok, true);

    // 5. Restore Rev #1 creates Rev #3 WITHOUT deleting Rev #1 or Rev #2
    const restored = await store.restoreRevision('proj-1', 'art-xml', rev1XmlId, SAMPLE_XML, originalXmlHash);
    assert.equal(restored.ok, true);
    const xmlHistory = await store.getRevisions('proj-1', 'art-xml');
    assert.equal(xmlHistory.length, 3);
    assert.equal(xmlHistory[2].changeType, 'RESTORE');
    assert.equal(xmlHistory[2].restoredFromRevisionId, rev1XmlId);
    assert.ok(xmlHistory[2].content.includes('Inspector v2'));

    // 6. Original hash guard refuses commit against mutated original baseline
    const mutatedBaseline = await store.commitTransaction('proj-1', [{
      artifactId: 'art-xml',
      artifactPath: 'res/values/strings.xml',
      format: 'DECODED_XML',
      originalContent: SAMPLE_XML + ' ',
      originalSha256: await computeSha256Hex(SAMPLE_XML + ' '),
      newContent: SAMPLE_XML,
      changeType: 'EDIT',
    }]);
    assert.equal(mutatedBaseline.ok, false);

    // 7. Confirm original APK bytes hash is unchanged byte-for-byte
    const originalApkHashAfter = await computeSha256Hex(originalApkBytes);
    assert.equal(originalApkHashAfter, originalApkHashBefore);
    assert.equal(await store.getRecordedOriginalHash('proj-1', 'art-xml'), originalXmlHash);
  });

  it('preserves recoverable working-copy drafts across simulated crash mid-save', async () => {
    let crash = false;
    const store = createInMemoryEditorStore({ failOnPersist: () => crash });
    const origHash = await computeSha256Hex(SAMPLE_XML);

    const initial = await store.commitTransaction('proj-1', [{
      artifactId: 'art-xml',
      artifactPath: 'res/values/strings.xml',
      format: 'DECODED_XML',
      originalContent: SAMPLE_XML,
      originalSha256: origHash,
      newContent: SAMPLE_XML.replace('Inspector', 'Stable v1'),
      changeType: 'EDIT',
    }]);
    assert.equal(initial.ok, true);

    const unsavedContent = SAMPLE_XML.replace('Inspector', 'Draft Crash Save');
    await store.saveDraft({
      projectId: 'proj-1',
      artifactId: 'art-xml',
      artifactPath: 'res/values/strings.xml',
      format: 'DECODED_XML',
      content: unsavedContent,
      baseRevisionId: initial.ok ? initial.revisions[0].revisionId : null,
      updatedAtEpochMs: Date.now(),
    });

    crash = true;
    const crashedTx = await store.commitTransaction('proj-1', [{
      artifactId: 'art-xml',
      artifactPath: 'res/values/strings.xml',
      format: 'DECODED_XML',
      originalContent: SAMPLE_XML,
      originalSha256: origHash,
      newContent: unsavedContent,
      changeType: 'EDIT',
    }]);
    assert.equal(crashedTx.ok, false);
    if (!crashedTx.ok) assert.equal(crashedTx.code, 'PERSISTENCE_ERROR');

    // Previous revision intact AND draft still recoverable
    const latest = await store.getLatestRevision('proj-1', 'art-xml');
    assert.ok(latest?.content.includes('Stable v1'));
    const recoveredDraft = await store.getDraft('proj-1', 'art-xml');
    assert.equal(recoveredDraft?.content, unsavedContent);
  });

  it('produces evidence-based impact analysis and stable Part 13 change event contract', () => {
    const manifestImpact = analyzeChangeImpact(
      'AndroidManifest.xml',
      'DECODED_XML',
      '<manifest package="com.example.demo"><application android:label="@string/app_name" android:icon="@drawable/missing_icon"/></manifest>',
      SAMPLE_DECOMPILER_DATA,
      SAMPLE_MANIFEST,
    );
    assert.ok(manifestImpact.items.some((i) => i.certainty === 'CERTAIN' && i.kind === 'MANIFEST'));
    assert.ok(manifestImpact.items.some((i) => i.certainty === 'CERTAIN' && i.label === '@string/app_name'));
    assert.ok(manifestImpact.items.some((i) => i.certainty === 'POSSIBLE_IMPACT' && i.label === '@drawable/missing_icon'));
    assert.equal(manifestImpact.requiresFullRebuild, true);

    const smaliImpact = analyzeChangeImpact(
      'smali/com/example/Helper.smali',
      'SMALI',
      '.class public Lcom/example/Helper;\n.super Ljava/lang/Object;',
      SAMPLE_DECOMPILER_DATA,
    );
    assert.ok(smaliImpact.items.some((i) => i.label.includes('com.example.MainActivity') && i.certainty === 'CERTAIN'));
    assert.ok(smaliImpact.items.some((i) => i.certainty === 'POSSIBLE_IMPACT' && i.label.toLowerCase().includes('reflection')));

    const evt = createChangeEventContract({
      eventId: 'evt-1',
      projectId: 'proj-1',
      workingRevision: 4,
      artifactId: 'art-1',
      artifactPath: 'res/layout/activity_main.xml',
      revisionId: 'rev-4',
      contentHash: 'abc123',
      changeType: 'EDIT',
      content: '<TextView android:text="@string/app_name" />',
      validationStatus: 'VALID',
    });
    assert.equal(evt.schemaVersion, '1.0');
    assert.equal(evt.appliedToRunningProcess, false);
    assert.equal(evt.requiresRebuild, true);
    assert.deepEqual(evt.affectedResourceIds, ['string/app_name']);
  });

  it('normalizes legacy disassembly Smali descriptors and avoids false-positive return type errors', () => {
    const legacy = [
      '# Disassembly (Smali bytecode representation — not original source)',
      '.class public La/RouterMap__TheRouter__208199;',
      '.super Ljava/lang/Object;',
      '.field public static final COUNT:java.lang.String',
      '.field private items:int[]',
      '',
      '.method public <init>():void',
      '    .registers 1',
      '    @0000: return-void',
      '.end method',
      '',
      '.method public static addRoute(java.lang.String, int[]):boolean',
      '    .registers 2',
      '    @0000: return v0',
      '.end method',
    ].join('\n');

    const normalized = normalizeLegacySmaliDescriptors(legacy);
    assert.ok(normalized.includes('.field public static final COUNT:Ljava/lang/String;'));
    assert.ok(normalized.includes('.field private items:[I'));
    assert.ok(normalized.includes('.method public <init>()V'));
    assert.ok(normalized.includes('.method public static addRoute(Ljava/lang/String;[I)Z'));

    const validNormalized = validateArtifactContent(
      'smali/a/RouterMap__TheRouter__208199.smali',
      'SMALI',
      normalized,
    );
    assert.equal(validNormalized.status, 'VALID');
    assert.equal(
      validNormalized.diagnostics.filter((d) => d.severity === 'ERROR').length,
      0,
    );

    const legacyValidation = validateArtifactContent(
      'smali/a/RouterMap__TheRouter__208199.smali',
      'SMALI',
      legacy,
    );
    assert.equal(
      legacyValidation.diagnostics.filter((d) => d.severity === 'ERROR').length,
      0,
    );
    assert.ok(
      legacyValidation.diagnostics.some(
        (d) => d.code === 'SMALI_LEGACY_RETURN_TYPE' && d.severity === 'WARN',
      ),
    );

    // Genuinely invalid return types must still error
    const invalidRet = validateArtifactContent(
      'smali/Broken.smali',
      'SMALI',
      '.class public Lcom/example/Broken;\n.method public oops():123bad\n  .registers 1\n.end method',
    );
    assert.equal(invalidRet.status, 'INVALID');
    assert.ok(invalidRet.diagnostics.some((d) => d.code === 'SMALI_BAD_RETURN_TYPE'));
  });
});

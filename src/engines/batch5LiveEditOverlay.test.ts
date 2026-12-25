import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyWorkingCopyEdit,
  buildEffectiveOverlayData,
  buildLayoutDependencyGraph,
  canRedoPath,
  canUndoPath,
  createStaleJobController,
  createWorkingCopyOverlay,
  extractLayoutDependencies,
  getEffectiveContent,
  recompileSubtreeIncremental,
  redoWorkingCopyEdit,
  resolveAffectedLayouts,
  revertAllWorkingCopyEdits,
  revertWorkingCopyFile,
  undoWorkingCopyEdit,
  validateLiveXmlEdit,
} from '../features/preview/liveEditOverlay';
import { DEFAULT_DEVICE_PROFILE } from '../engines/previewEngine';
import type {
  DecompilerProjectData,
  DiscoveredPreviewScreen,
  WorkingCopyRevision,
} from '../core/models';

const BASE_LAYOUT = `<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:orientation="vertical"
    android:layout_width="match_parent"
    android:layout_height="match_parent">
    <TextView
        android:id="@+id/title"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:text="@string/app_name"
        android:textColor="@color/primary" />
    <Button
        android:id="@+id/action"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:text="Continue" />
    <include layout="@layout/part_footer" />
</LinearLayout>`;

const FOOTER_LAYOUT = `<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="wrap_content"
    android:background="@drawable/bg_footer"
    android:padding="@dimen/space_md"
    style="@style/FooterBox" />`;

function createFixtureDecompilerData(): DecompilerProjectData {
  return {
    job: {
      projectId: 'proj-live-edit',
      status: 'COMPLETED',
    },
    projectId: 'proj-live-edit',
    sourceSha256: 'a'.repeat(64),
    engineVersion: '2.0.0',
    completedAt: 1000,
    dexClasses: [],
    xmlDocuments: [
      { path: 'res/layout/activity_main.xml', content: BASE_LAYOUT, type: 'layout' },
      { path: 'res/layout/part_footer.xml', content: FOOTER_LAYOUT, type: 'layout' },
      {
        path: 'res/values/strings.xml',
        content: `<resources><string name="app_name">Original Name</string></resources>`,
        type: 'values',
      },
      {
        path: 'res/values/colors.xml',
        content: `<resources><color name="primary">#112233</color></resources>`,
        type: 'values',
      },
      {
        path: 'res/values/dimens.xml',
        content: `<resources><dimen name="space_md">16dp</dimen></resources>`,
        type: 'values',
      },
      {
        path: 'res/drawable/bg_footer.xml',
        content: `<shape xmlns:android="http://schemas.android.com/apk/res/android"><solid android:color="#EEEEEE" /></shape>`,
        type: 'drawable',
      },
    ],
    resources: [
      {
        resourceIdHex: '0x7f0c0001',
        type: 'string',
        name: 'app_name',
        qualifier: 'default',
        value: 'Original Name',
        isFilePath: false,
      },
      {
        resourceIdHex: '0x7f040001',
        type: 'color',
        name: 'primary',
        qualifier: 'default',
        value: '#112233',
        isFilePath: false,
      },
      {
        resourceIdHex: '0x7f050001',
        type: 'dimen',
        name: 'space_md',
        qualifier: 'default',
        value: '16dp',
        isFilePath: false,
      },
    ],
    nativeLibraries: [],
    assets: [],
    manifestSummary: {
      packageName: 'com.example.live',
      versionName: '1.0',
      versionCode: 1,
      minSdk: 24,
      targetSdk: 35,
      permissions: [],
      exportedComponents: [],
      applicationLabel: 'Original Name',
      debuggable: false,
      allowBackup: true,
    },
    counts: {
      dexClassCount: 0,
      xmlDocumentCount: 6,
      resourceCount: 3,
      nativeLibCount: 0,
      assetCount: 0,
    },
    warnings: [],
    limitations: [],
  } as unknown as DecompilerProjectData;
}

const MAIN_SCREEN: DiscoveredPreviewScreen = {
  id: 'scr-main',
  displayName: 'MainActivity',
  className: 'com.example.live.MainActivity',
  layoutPath: 'res/layout/activity_main.xml',
  sourceKind: 'ACTIVITY_MANIFEST',
  kind: 'ACTIVITY',
  isLauncher: true,
  confidence: 'HIGH',
  evidence: ['manifest'],
  warnings: [],
};

describe('Batch 5: Reconstructed Preview Live Editing & Working-Copy Overlay', () => {
  it('supports edit, undo, redo, revert, and revert-all without mutating baseline', () => {
    const data = createFixtureDecompilerData();
    const originalSnapshot = JSON.stringify(data);
    let overlay = createWorkingCopyOverlay(data.xmlDocuments);

    assert.deepEqual(overlay.dirtyPaths, []);
    assert.equal(canUndoPath(overlay, 'res/layout/activity_main.xml'), false);
    assert.equal(canRedoPath(overlay, 'res/layout/activity_main.xml'), false);

    const editedV1 = BASE_LAYOUT.replace('Continue', 'Proceed');
    const editedV2 = editedV1.replace('Proceed', 'Launch');
    overlay = applyWorkingCopyEdit(overlay, 'res/layout/activity_main.xml', editedV1);
    overlay = applyWorkingCopyEdit(overlay, 'res/layout/activity_main.xml', editedV2);
    overlay = applyWorkingCopyEdit(
      overlay,
      'res/values/strings.xml',
      `<resources><string name="app_name">Overlay Name</string></resources>`,
    );

    assert.deepEqual(overlay.dirtyPaths, ['res/layout/activity_main.xml', 'res/values/strings.xml']);
    assert.equal(getEffectiveContent(overlay, 'res/layout/activity_main.xml'), editedV2);
    assert.equal(canUndoPath(overlay, 'res/layout/activity_main.xml'), true);

    overlay = undoWorkingCopyEdit(overlay, 'res/layout/activity_main.xml');
    assert.equal(getEffectiveContent(overlay, 'res/layout/activity_main.xml'), editedV1);
    assert.equal(canRedoPath(overlay, 'res/layout/activity_main.xml'), true);

    overlay = redoWorkingCopyEdit(overlay, 'res/layout/activity_main.xml');
    assert.equal(getEffectiveContent(overlay, 'res/layout/activity_main.xml'), editedV2);

    overlay = revertWorkingCopyFile(overlay, 'res/layout/activity_main.xml');
    assert.deepEqual(overlay.dirtyPaths, ['res/values/strings.xml']);
    assert.equal(getEffectiveContent(overlay, 'res/layout/activity_main.xml'), BASE_LAYOUT);

    overlay = revertAllWorkingCopyEdits(overlay);
    assert.deepEqual(overlay.dirtyPaths, []);
    assert.equal(JSON.stringify(data), originalSnapshot);
  });

  it('clears dirtyPaths automatically when content is edited back to original', () => {
    let overlay = createWorkingCopyOverlay([
      { path: 'res/layout/activity_main.xml', content: BASE_LAYOUT },
    ]);
    overlay = applyWorkingCopyEdit(
      overlay,
      'res/layout/activity_main.xml',
      BASE_LAYOUT.replace('Continue', 'Updated'),
    );
    assert.deepEqual(overlay.dirtyPaths, ['res/layout/activity_main.xml']);

    overlay = applyWorkingCopyEdit(overlay, 'res/layout/activity_main.xml', BASE_LAYOUT);
    assert.deepEqual(overlay.dirtyPaths, []);
  });

  it('builds isolated overlay data merging saved revisions and uncommitted values overrides', () => {
    const data = createFixtureDecompilerData();
    const originalSnapshot = JSON.stringify(data);
    const savedRevision: WorkingCopyRevision = {
      id: 'rev-1',
      projectId: 'proj-live-edit',
      artifactId: 'res/layout/part_footer.xml',
      artifactPath: 'res/layout/part_footer.xml',
      archivePath: 'res/layout/part_footer.xml',
      format: 'DECODED_XML',
      validationStatus: 'VALID',
      contentSha256: 'b'.repeat(64),
      workingRevisionNumber: 2,
      content: FOOTER_LAYOUT.replace('space_md', 'space_lg'),
      createdAt: 2000,
      savedAt: 2000,
      source: 'EDITOR',
    } as unknown as WorkingCopyRevision;

    let overlay = createWorkingCopyOverlay(data.xmlDocuments);
    overlay = applyWorkingCopyEdit(
      overlay,
      'res/values/strings.xml',
      `<resources><string name="app_name">Live String</string><string name="new_label">Added</string></resources>`,
    );
    overlay = applyWorkingCopyEdit(
      overlay,
      'res/values/colors.xml',
      `<resources><color name="primary">#FF00AA</color></resources>`,
    );
    overlay = applyWorkingCopyEdit(
      overlay,
      'res/values/dimens.xml',
      `<resources><dimen name="space_md">24dp</dimen></resources>`,
    );

    const merged = buildEffectiveOverlayData(data, [savedRevision], overlay);
    assert.equal(merged.isFromWorkingCopy, true);
    assert.ok(merged.previewCacheKey.includes('::live:'));
    assert.equal(
      merged.data?.resources.find((r) => r.type === 'string' && r.name === 'app_name')?.value,
      'Live String',
    );
    assert.equal(
      merged.data?.resources.find((r) => r.type === 'string' && r.name === 'new_label')?.value,
      'Added',
    );
    assert.equal(
      merged.data?.resources.find((r) => r.type === 'color' && r.name === 'primary')?.value,
      '#FF00AA',
    );
    assert.equal(
      merged.data?.resources.find((r) => r.type === 'dimen' && r.name === 'space_md')?.value,
      '24dp',
    );
    assert.equal(JSON.stringify(data), originalSnapshot);
  });

  it('tracks layout dependencies and resolves affected layouts across includes, styles, values, and drawables', () => {
    const data = createFixtureDecompilerData();
    const deps = extractLayoutDependencies(FOOTER_LAYOUT, 'res/layout/part_footer.xml');
    assert.deepEqual(deps.drawables, ['bg_footer']);
    assert.deepEqual(deps.dimens, ['space_md']);
    assert.deepEqual(deps.styles, ['FooterBox']);

    const graph = buildLayoutDependencyGraph(data.xmlDocuments);
    assert.deepEqual(resolveAffectedLayouts('res/layout/part_footer.xml', graph), [
      'res/layout/activity_main.xml',
      'res/layout/part_footer.xml',
    ]);
    assert.deepEqual(resolveAffectedLayouts('res/drawable/bg_footer.xml', graph), [
      'res/layout/part_footer.xml',
    ]);
    assert.deepEqual(
      resolveAffectedLayouts(
        'res/values/strings.xml',
        graph,
        `<resources><string name="app_name">X</string></resources>`,
      ),
      ['res/layout/activity_main.xml'],
    );
    assert.deepEqual(
      resolveAffectedLayouts(
        'res/values/styles.xml',
        graph,
        `<resources><style name="FooterBox" /></resources>`,
      ),
      ['res/layout/part_footer.xml'],
    );
  });

  it('reuses unchanged sibling subtrees during incremental IR recompilation', () => {
    const data = createFixtureDecompilerData();
    const first = recompileSubtreeIncremental({
      previousResult: null,
      screen: MAIN_SCREEN,
      rawXml: BASE_LAYOUT,
      resources: data.resources,
      profile: DEFAULT_DEVICE_PROFILE,
    });
    assert.equal(first.cancelled, false);
    assert.ok(first.result.root);

    const modifiedXml = BASE_LAYOUT.replace('Continue', 'Save Changes');
    const second = recompileSubtreeIncremental({
      previousResult: first.result,
      screen: MAIN_SCREEN,
      rawXml: modifiedXml,
      resources: data.resources,
      profile: DEFAULT_DEVICE_PROFILE,
    });
    assert.equal(second.cancelled, false);
    assert.equal(second.isIncremental, true);
    assert.ok(second.reusedSubtreeCount > 0);
    assert.ok(second.updatedSubtreeCount > 0);

    const prevTextNode = first.result.root.children.find((c) => c.resourceId?.includes('title'));
    const nextTextNode = second.result.root?.children.find((c) => c.resourceId?.includes('title'));
    const prevBtnNode = first.result.root.children.find((c) => c.resourceId?.includes('action'));
    const nextBtnNode = second.result.root?.children.find((c) => c.resourceId?.includes('action'));

    assert.equal(prevTextNode, nextTextNode);
    assert.notEqual(prevBtnNode, nextBtnNode);
  });

  it('returns inline parse diagnostics for empty/malformed XML and cancels stale jobs cleanly', () => {
    const emptyDiags = validateLiveXmlEdit('res/layout/activity_main.xml', '   ');
    assert.equal(emptyDiags.length, 1);
    assert.equal(emptyDiags[0].code, 'PREVIEW_EMPTY_XML');
    assert.equal(emptyDiags[0].stage, 'PARSE');

    const badDiags = validateLiveXmlEdit('res/layout/activity_main.xml', '<LinearLayout><TextView></LinearLayout>');
    assert.equal(badDiags.length, 1);
    assert.equal(badDiags[0].code, 'PREVIEW_MALFORMED_XML');
    assert.equal(badDiags[0].stage, 'PARSE');

    const ctrl = createStaleJobController();
    const job1 = ctrl.startNextJob();
    const job2 = ctrl.startNextJob();
    assert.equal(job1.isCurrent(), false);
    assert.equal(job1.signal.aborted, true);
    assert.equal(job2.isCurrent(), true);
    assert.equal(job2.signal.aborted, false);

    const data = createFixtureDecompilerData();
    const cancelledRes = recompileSubtreeIncremental({
      previousResult: null,
      screen: MAIN_SCREEN,
      rawXml: BASE_LAYOUT,
      resources: data.resources,
      profile: DEFAULT_DEVICE_PROFILE,
      options: { signal: job1.signal },
    });
    assert.equal(cancelledRes.cancelled, true);

    ctrl.cancelActive();
    assert.equal(job2.isCurrent(), false);
  });

  it('wires working-copy live editing controls and scroll preservation into ReconstructedPreviewScreen', () => {
    const src = readFileSync('src/screens/ReconstructedPreviewScreen.tsx', 'utf8');
    assert.match(src, /applyWorkingCopyEdit/);
    assert.match(src, /undoWorkingCopyEdit/);
    assert.match(src, /redoWorkingCopyEdit/);
    assert.match(src, /revertWorkingCopyFile/);
    assert.match(src, /recompileSubtreeIncremental/);
    assert.match(src, /createStaleJobController/);
    assert.match(src, /canvasScrollRef/);
    assert.match(src, /Original APK snapshot is never mutated/);
  });
});

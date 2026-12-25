import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DEVICE_PROFILE,
  compileLayoutToIr,
  compileLayoutToIrCached,
  discoverPreviewScreens,
} from './previewEngine';
import {
  createResourceResolver,
  resolveStyleChain,
  scoreQualifierForProfile,
} from '../features/preview/resourceResolver';
import {
  parseSafeDrawableXml,
  validateRasterDrawableBounds,
} from '../features/preview/drawablePreview';
import { parseXmlDocumentSafe } from '../features/preview/xmlLiteParser';
import { PreviewIrCache } from '../features/preview/previewCache';
import type {
  DecodedResourceEntry,
  DecompilerProjectData,
  DevicePreviewProfile,
  ExtractionReport,
} from '../core/models';

const darkTabletProfile: DevicePreviewProfile = {
  ...DEFAULT_DEVICE_PROFILE,
  formFactor: 'EXPANDED',
  orientation: 'LANDSCAPE',
  effectiveWidthDp: 1024,
  effectiveHeightDp: 768,
  densityBucket: 'hdpi',
  apiLevel: 31,
  localeTag: 'fr-FR',
  nightMode: true,
};

function makeMinimalExtraction(activities: Array<{ name: string; isLauncher: boolean }>): ExtractionReport {
  return {
    projectId: 'proj_test',
    extractionVersion: 1,
    extractedAtEpochMs: 1700000000000,
    totalEntries: activities.length,
    totalUncompressedBytes: 1024,
    categoryCounts: {
      MANIFEST: 1,
      DEX: 1,
      RESOURCES: 1,
      LAYOUTS: 5,
      ASSETS: 0,
      NATIVE_LIBS: 0,
      SIGNING: 0,
      OTHER: 0,
    },
    artifacts: [],
    warnings: [],
    manifestOverview: {
      packageName: 'com.example.demo',
      versionName: '1.0.0',
      versionCode: 1,
      minSdkVersion: 26,
      targetSdkVersion: 35,
      compileSdkVersion: 35,
      applicationLabel: 'Demo',
      debuggable: false,
      allowBackup: false,
      resizeableActivity: true,
      permissions: [],
      components: activities.map((a) => ({
        kind: 'activity' as const,
        name: a.name,
        exported: a.isLauncher,
        isLauncher: a.isLauncher,
        intentFilters: [],
      })),
      decodedXml: '<manifest/>',
      warnings: [],
    },
  };
}

function makeDecompilerData(overrides: Partial<DecompilerProjectData>): DecompilerProjectData {
  return {
    job: {
      jobId: 'job_1',
      projectId: 'proj_test',
      cacheKey: 'ck_1',
      providerId: 'builtin',
      providerVersion: '1.0.0',
      extractionVersion: 1,
      activeMappingSha256: null,
      status: 'COMPLETED',
      completedAtEpochMs: 1700000000000,
      totalDexCount: 1,
      totalClassCount: 0,
      decompiledClassCount: 0,
      totalMethodCount: 0,
      decodedResourceCount: 0,
      cacheHit: false,
      warnings: [],
    },
    classes: [],
    resources: [],
    xmlDocuments: [],
    dexVersions: [],
    ...overrides,
  };
}

describe('Batch 3 — Resource Resolver (qualifier scoring, aliases, cycles, theme)', () => {
  const resources: DecodedResourceEntry[] = [
    { resourceIdHex: '0x7f010001', type: 'string', name: 'hello', qualifier: 'default', value: 'Hello', isFilePath: false },
    { resourceIdHex: '0x7f010001', type: 'string', name: 'hello', qualifier: 'fr', value: 'Bonjour', isFilePath: false },
    { resourceIdHex: '0x7f010001', type: 'string', name: 'hello', qualifier: 'fr-rFR', value: 'Salut', isFilePath: false },
    { resourceIdHex: '0x7f010001', type: 'string', name: 'hello', qualifier: 'de', value: 'Hallo', isFilePath: false },
    { resourceIdHex: '0x7f020001', type: 'color', name: 'surface', qualifier: 'default', value: '#FFFFFF', isFilePath: false },
    { resourceIdHex: '0x7f020001', type: 'color', name: 'surface', qualifier: 'night', value: '#111827', isFilePath: false },
    { resourceIdHex: '0x7f020002', type: 'color', name: 'surface_alias', qualifier: 'default', value: '@color/surface', isFilePath: false },
    { resourceIdHex: '0x7f020003', type: 'color', name: 'cycle_a', qualifier: 'default', value: '@color/cycle_b', isFilePath: false },
    { resourceIdHex: '0x7f020004', type: 'color', name: 'cycle_b', qualifier: 'default', value: '@color/cycle_a', isFilePath: false },
    { resourceIdHex: '0x7f020005', type: 'color', name: 'sdk_color', qualifier: 'v26', value: '#111111', isFilePath: false },
    { resourceIdHex: '0x7f020005', type: 'color', name: 'sdk_color', qualifier: 'v35', value: '#353535', isFilePath: false },
  ];

  it('picks best-match locale, night mode, and rejects API qualifiers higher than profile', () => {
    const resolver = createResourceResolver(resources);
    const frPick = resolver.resolve('@string/hello', darkTabletProfile);
    assert.equal(frPick.value, 'Salut');
    assert.equal(frPick.selectedQualifier, 'fr-rFR');
    assert.ok((frPick.rejectedQualifiers ?? []).includes('default'));

    const nightPick = resolver.resolve('@color/surface_alias', darkTabletProfile);
    assert.equal(nightPick.value, '#111827');
    assert.equal(nightPick.selectedQualifier, 'default');

    const sdkPick = resolver.resolve('@color/sdk_color', darkTabletProfile); // apiLevel = 31
    assert.equal(sdkPick.value, '#111111');
  });

  it('detects alias cycles and resolves framework + theme fallback attributes honestly', () => {
    const resolver = createResourceResolver(resources);
    const cyc = resolver.resolve('@color/cycle_a', DEFAULT_DEVICE_PROFILE);
    assert.equal(cyc.cycleDetected, true);
    assert.equal(cyc.missing, true);

    const fw = resolver.resolve('@android:color/white', DEFAULT_DEVICE_PROFILE);
    assert.equal(fw.value, '#FFFFFF');
    assert.equal(fw.source, 'RESOURCE_TABLE');

    const themeAttr = resolver.resolve('?attr/colorPrimary', darkTabletProfile);
    assert.equal(themeAttr.value, '#818CF8');
    assert.equal(themeAttr.source, 'SYNTHETIC_PLACEHOLDER');
  });

  it('scores density downscale higher than upscale and reports unsupported qualifier tokens', () => {
    const higher = scoreQualifierForProfile('xxxhdpi-foo', DEFAULT_DEVICE_PROFILE);
    const lower = scoreQualifierForProfile('mdpi', DEFAULT_DEVICE_PROFILE);
    assert.ok(higher.eligible && lower.eligible);
    assert.ok(higher.score > lower.score);
    assert.deepEqual(higher.unsupported, ['foo']);
  });

  it('resolves style parent inheritance and guards style cycles', () => {
    const map = new Map<string, { parent?: string; items: Record<string, string> }>([
      ['Base', { items: { 'android:textSize': '14sp', 'android:textColor': '#000000' } }],
      ['Child', { parent: '@style/Base', items: { 'android:textColor': '#FF0000' } }],
      ['LoopA', { parent: 'LoopB', items: { a: '1' } }],
      ['LoopB', { parent: 'LoopA', items: { b: '2' } }],
    ]);
    const ok = resolveStyleChain('@style/Child', map);
    assert.equal(ok.cycleDetected, false);
    assert.equal(ok.attributes['android:textSize'], '14sp');
    assert.equal(ok.attributes['android:textColor'], '#FF0000');

    const loop = resolveStyleChain('LoopA', map);
    assert.equal(loop.cycleDetected, true);
  });
});

describe('Batch 3 — Drawable Preview & Raster Safety Guards', () => {
  it('validates PNG IHDR dimensions, nine-patch note, and rejects oversize/unknown rasters', () => {
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const dv = new DataView(png.buffer);
    dv.setUint32(16, 128, false);
    dv.setUint32(20, 64, false);
    const ok = validateRasterDrawableBounds('res/drawable/bg.9.png', png);
    assert.equal(ok.allowed, true);
    assert.equal(ok.isNinePatch, true);
    assert.equal(ok.width, 128);

    dv.setUint32(16, 8000, false);
    assert.equal(validateRasterDrawableBounds('res/drawable/huge.png', png).allowed, false);
    assert.equal(validateRasterDrawableBounds('res/drawable/bad.bin', new Uint8Array([1, 2, 3, 4])).allowed, false);
  });

  it('parses shape, vector, layer-list, selector, and adaptive-icon XML safely', () => {
    const shape = parseSafeDrawableXml(
      '<shape><solid android:color="#2563EB"/><corners android:radius="12dp"/><stroke android:width="2dp" android:color="#1D4ED8"/></shape>',
    );
    assert.equal(shape?.kind, 'SHAPE');
    assert.equal(shape?.solidColor, '#2563EB');
    assert.equal(shape?.cornerRadiusDp, 12);

    const vec = parseSafeDrawableXml(
      '<vector android:viewportWidth="24" android:viewportHeight="24"><path android:fillColor="#000000" android:pathData="M0,0 L24,24"/><path android:pathData="javascript:alert(1)"/></vector>',
    );
    assert.equal(vec?.kind, 'VECTOR');
    assert.equal(vec?.vectorPaths?.length, 1);

    assert.equal(parseSafeDrawableXml('<!DOCTYPE x><shape/>'), null);
    assert.equal(parseSafeDrawableXml('<adaptive-icon><background android:drawable="@color/bg"/><foreground android:drawable="@drawable/fg"/></adaptive-icon>')?.kind, 'ADAPTIVE_ICON');
    assert.equal(parseSafeDrawableXml('<layer-list><item/><item/></layer-list>')?.layerCount, 2);
    assert.equal(parseSafeDrawableXml('<selector><item android:state_pressed="true" android:drawable="#111"/><item android:drawable="#222"/></selector>')?.stateCount, 2);
  });
});

describe('Batch 3 — Safe Pure-TS XML Parser', () => {
  it('blocks DTD/ENTITY declarations and malformed tags while decoding entities', () => {
    assert.equal(parseXmlDocumentSafe('<!DOCTYPE foo [<!ENTITY x "boom">]><LinearLayout/>').ok, false);
    assert.equal(parseXmlDocumentSafe('<LinearLayout><TextView/></FrameLayout>').ok, false);
    const ok = parseXmlDocumentSafe('<LinearLayout android:orientation="vertical"><TextView android:text="A &amp; B"/></LinearLayout>');
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.root.children[0].attributes['android:text'], 'A & B');
    }
  });
});

describe('Batch 3 — Multi-Source Screen Discovery (spec §5.2)', () => {
  it('ranks explicit code, ViewBinding, Fragment, NavGraph, Compose, heuristic, and layout-only honestly', () => {
    const extraction = makeMinimalExtraction([
      { name: 'com.example.demo.MainActivity', isLauncher: true },
      { name: 'com.example.demo.ProfileActivity', isLauncher: false },
      { name: 'com.example.demo.ComposeActivity', isLauncher: false },
      { name: 'com.example.demo.LegacySettingsActivity', isLauncher: false },
    ]);

    const decompilerData = makeDecompilerData({
      classes: [
        {
          classId: 'c1',
          dexFileName: 'classes.dex',
          descriptor: 'Lcom/example/demo/MainActivity;',
          packageName: 'com.example.demo',
          simpleName: 'MainActivity',
          effectiveDisplayName: 'com.example.demo.MainActivity',
          superClassDescriptor: 'Landroidx/appcompat/app/AppCompatActivity;',
          interfaces: [],
          accessFlags: ['public'],
          fields: [],
          methods: [],
          stringConstants: [],
          hasLineNumbers: true,
          isObfuscated: false,
          javaLikeCode: 'setContentView(R.layout.activity_main); setContentView(R.layout.activity_main_alt);',
          smaliCode: '',
          warnings: [],
        },
        {
          classId: 'c2',
          dexFileName: 'classes.dex',
          descriptor: 'Lcom/example/demo/ProfileActivity;',
          packageName: 'com.example.demo',
          simpleName: 'ProfileActivity',
          effectiveDisplayName: 'com.example.demo.ProfileActivity',
          superClassDescriptor: 'Landroidx/appcompat/app/AppCompatActivity;',
          interfaces: [],
          accessFlags: ['public'],
          fields: [],
          methods: [],
          stringConstants: [],
          hasLineNumbers: true,
          isObfuscated: false,
          javaLikeCode: 'ActivityProfileBinding.inflate(getLayoutInflater());',
          smaliCode: '',
          warnings: [],
        },
        {
          classId: 'c3',
          dexFileName: 'classes.dex',
          descriptor: 'Lcom/example/demo/ComposeActivity;',
          packageName: 'com.example.demo',
          simpleName: 'ComposeActivity',
          effectiveDisplayName: 'com.example.demo.ComposeActivity',
          superClassDescriptor: 'Landroidx/activity/ComponentActivity;',
          interfaces: [],
          accessFlags: ['public'],
          fields: [],
          methods: [],
          stringConstants: [],
          hasLineNumbers: true,
          isObfuscated: false,
          javaLikeCode: 'import androidx.compose.runtime.Composer; setContent();',
          smaliCode: '',
          warnings: [],
        },
        {
          classId: 'c4',
          dexFileName: 'classes.dex',
          descriptor: 'Lcom/example/demo/FeedFragment;',
          packageName: 'com.example.demo',
          simpleName: 'FeedFragment',
          effectiveDisplayName: 'com.example.demo.FeedFragment',
          superClassDescriptor: 'Landroidx/fragment/app/Fragment;',
          interfaces: [],
          accessFlags: ['public'],
          fields: [],
          methods: [],
          stringConstants: [],
          hasLineNumbers: true,
          isObfuscated: false,
          javaLikeCode: 'inflater.inflate(R.layout.fragment_feed, container, false);',
          smaliCode: '',
          warnings: [],
        },
      ],
      xmlDocuments: [
        { path: 'res/layout/activity_main.xml', content: '<LinearLayout/>', type: 'layout' },
        { path: 'res/layout/activity_main_alt.xml', content: '<LinearLayout/>', type: 'layout' },
        { path: 'res/layout/activity_profile.xml', content: '<LinearLayout/>', type: 'layout' },
        { path: 'res/layout/fragment_feed.xml', content: '<LinearLayout/>', type: 'layout' },
        { path: 'res/layout/activity_legacy_settings.xml', content: '<LinearLayout/>', type: 'layout' },
        { path: 'res/layout/nav_detail.xml', content: '<LinearLayout/>', type: 'layout' },
        { path: 'res/layout/standalone_card.xml', content: '<LinearLayout/>', type: 'layout' },
        {
          path: 'res/navigation/main_graph.xml',
          type: 'resource_xml',
          content: '<navigation><fragment android:id="@+id/detailDest" android:name="com.example.demo.DetailFragment" tools:layout="@layout/nav_detail"><action android:id="@+id/go" app:destination="@+id/homeDest"/></fragment></navigation>',
        },
      ],
    });

    const screens = discoverPreviewScreens(extraction, decompilerData);
    assert.ok(screens.filter((s) => s.activityName === 'com.example.demo.MainActivity').length === 2, 'ambiguous/multiple layouts preserved');
    assert.ok(screens.some((s) => s.layoutPath === 'res/layout/activity_profile.xml' && s.evidenceSource === 'STATIC_CODE_REFERENCE'));
    assert.ok(screens.some((s) => s.kind === 'COMPOSE_DESTINATION' && s.compilationStatus === 'RUNTIME_REQUIRED'));
    assert.ok(screens.some((s) => s.kind === 'FRAGMENT' && s.layoutPath === 'res/layout/fragment_feed.xml'));
    assert.ok(screens.some((s) => s.evidenceSource === 'NAVIGATION_GRAPH' && s.navigationTargetIds?.includes('homeDest')));
    const heuristic = screens.find((s) => s.layoutPath === 'res/layout/activity_legacy_settings.xml');
    assert.equal(heuristic?.evidenceSource, 'INFERRED_RELATIONSHIP');
    assert.equal(heuristic?.confidenceLevel, 'LOW');
    assert.ok(screens.some((s) => s.kind === 'LAYOUT_ONLY' && s.layoutPath === 'res/layout/standalone_card.xml'));
  });
});

describe('Batch 3 — Layout Compiler IR & Bounded Content-Hash Cache', () => {
  it('compiles extended props, ComposeView/WebView placeholders, drawables, and caches by profile/hash', () => {
    const screen = {
      id: 'scr_1',
      title: 'Main',
      subtitle: 'res/layout/activity_main.xml',
      layoutPath: 'res/layout/activity_main.xml',
      isLauncher: true,
      sourceKind: 'MANIFEST_LINKED' as const,
      confidence: 'HIGH' as const,
      evidenceSource: 'STATIC_CODE_REFERENCE' as const,
      qualifierLabel: 'default',
    };
    const xml = `
      <LinearLayout android:orientation="vertical" android:paddingHorizontal="16dp" android:background="@drawable/card_bg">
        <Button android:id="@+id/btn_go" android:text="@string/cta" android:layout_weight="1" android:enabled="true" />
        <androidx.compose.ui.platform.ComposeView android:id="@+id/compose_slot" />
        <WebView android:id="@+id/web_slot" />
      </LinearLayout>`;
    const resources: DecodedResourceEntry[] = [
      { resourceIdHex: '0x7f010001', type: 'string', name: 'cta', qualifier: 'default', value: 'Continue', isFilePath: false },
      { resourceIdHex: '0x7f030001', type: 'drawable', name: 'card_bg', qualifier: 'default', value: 'res/drawable/card_bg.xml', isFilePath: true },
    ];
    const drawableXmlByPath = new Map([
      ['res/drawable/card_bg.xml', '<shape><solid android:color="#EEF2FF"/><corners android:radius="8dp"/></shape>'],
    ]);
    const cache = new PreviewIrCache(2);

    const first = compileLayoutToIrCached({
      projectId: 'p1',
      apkSha256: 'deadbeef00112233',
      screen,
      rawXml: xml,
      resources,
      profile: DEFAULT_DEVICE_PROFILE,
      options: { drawableXmlByPath },
      cache,
    });
    assert.equal(first.cacheHit, false);
    assert.equal(first.root?.resolvedProps.paddingLeftDp, 16);
    assert.equal(first.root?.resolvedProps.drawablePreview?.cornerRadiusDp, 8);
    assert.equal(first.root?.children[0].interactionDescriptor?.kind, 'BUTTON');
    assert.equal(first.root?.children[0].resolvedProps.text, 'Continue');
    assert.ok(first.diagnostics.some((d) => d.code === 'PREVIEW_COMPOSE_RUNTIME_REQUIRED'));
    assert.ok(first.diagnostics.some((d) => d.code === 'PREVIEW_UNSUPPORTED_WIDGET'));

    const second = compileLayoutToIrCached({
      projectId: 'p1',
      apkSha256: 'deadbeef00112233',
      screen,
      rawXml: xml,
      resources,
      profile: DEFAULT_DEVICE_PROFILE,
      options: { drawableXmlByPath },
      cache,
    });
    assert.equal(second.cacheHit, true);

    const dark = compileLayoutToIrCached({
      projectId: 'p1',
      apkSha256: 'deadbeef00112233',
      screen,
      rawXml: xml,
      resources,
      profile: darkTabletProfile,
      options: { drawableXmlByPath },
      cache,
    });
    assert.equal(dark.cacheHit, false);
    assert.notEqual(dark.cacheKey, first.cacheKey);

    assert.equal(cache.invalidateProject('p1'), 2);
    assert.equal(cache.size, 0);
  });

  it('returns PREVIEW_MALFORMED_XML diagnostic for invalid XML without throwing', () => {
    const res = compileLayoutToIr(
      {
        id: 's',
        title: 'Bad',
        subtitle: 'bad.xml',
        layoutPath: 'bad.xml',
        isLauncher: false,
        sourceKind: 'LAYOUT_XML_ONLY',
        confidence: 'HIGH',
        evidenceSource: 'DECODED_XML_LAYOUT',
        qualifierLabel: 'default',
      },
      '<!DOCTYPE boom><LinearLayout/>',
      [],
      DEFAULT_DEVICE_PROFILE,
    );
    assert.equal(res.root, null);
    assert.equal(res.screen.compilationStatus, 'ERROR');
    assert.equal(res.diagnostics[0].code, 'PREVIEW_MALFORMED_XML');
  });
});

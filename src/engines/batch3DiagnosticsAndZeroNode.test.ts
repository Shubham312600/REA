import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  DecompiledClassRecord,
  DecompilerProjectData,
  DiscoveredPreviewScreen,
  ExtractionReport,
} from '../core/models';
import {
  analyzeZeroNodeScreen,
  buildExtractionStageChecks,
  buildPreviewResourceStats,
  traceActivityUiSource,
} from '../features/preview/screenDiagnostics';
import { compileLayoutToIr, DEFAULT_DEVICE_PROFILE } from './previewEngine';

function makeExtraction(components: Array<{ name: string; isLauncher?: boolean }>): ExtractionReport {
  return {
    projectId: 'proj_b3',
    extractionVersion: 1,
    status: 'COMPLETED',
    completedAtEpochMs: 1000,
    totalEntries: 10,
    totalUncompressedBytes: 4096,
    categoryCounts: {
      MANIFEST: 1,
      DEX: 1,
      RESOURCE: 1,
      ASSET: 0,
      NATIVE_LIB: 0,
      SIGNATURE: 0,
      METADATA: 0,
      OTHER: 7,
    },
    warnings: [],
    manifestOverview: {
      packageName: 'com.community.oneroom',
      versionName: '4.0.04',
      versionCode: 4004,
      minSdkVersion: 23,
      targetSdkVersion: 35,
      appLabel: 'MovieBox',
      permissions: [],
      features: [],
      components: components.map((c) => ({
        kind: 'activity' as const,
        name: c.name,
        exported: Boolean(c.isLauncher),
        isLauncher: Boolean(c.isLauncher),
        intentActions: c.isLauncher ? ['android.intent.action.MAIN'] : [],
        intentCategories: c.isLauncher ? ['android.intent.category.LAUNCHER'] : [],
      })),
    },
    artifacts: [
      {
        path: 'resources.arsc',
        category: 'RESOURCE',
        compressedSize: 100,
        uncompressedSize: 500,
        crc32: '00000000',
        isBinaryXml: false,
      },
    ],
  };
}

function makeDecompiler(overrides?: Partial<DecompilerProjectData>): DecompilerProjectData {
  return {
    job: {
      jobId: 'job_1',
      projectId: 'proj_b3',
      cacheKey: 'k1',
      providerId: 'local',
      providerVersion: '1',
      extractionVersion: 1,
      activeMappingSha256: null,
      status: 'COMPLETED',
      completedAtEpochMs: 2000,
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
    dexVersions: [{ dexFileName: 'classes.dex', version: '039', classCount: 1, methodCount: 1, stringCount: 1, warnings: [] }],
    ...overrides,
  };
}

function makeSplashScreen(overrides?: Partial<DiscoveredPreviewScreen>): DiscoveredPreviewScreen {
  return {
    id: 'scr_manifest_com.transsion.subroom.activity.SplashActivity',
    title: 'SplashActivity',
    subtitle: 'com.transsion.subroom.activity.SplashActivity (no decoded layout linked)',
    layoutPath: '',
    activityName: 'com.transsion.subroom.activity.SplashActivity',
    isLauncher: true,
    sourceKind: 'MANIFEST_LINKED',
    confidence: 'HIGH',
    evidenceSource: 'MANIFEST',
    qualifierLabel: 'default',
    kind: 'ACTIVITY',
    ...overrides,
  };
}

function makeClass(overrides: Partial<DecompiledClassRecord>): DecompiledClassRecord {
  return {
    classId: 'cls_splash',
    dexFileName: 'classes.dex',
    descriptor: 'Lcom/transsion/subroom/activity/SplashActivity;',
    packageName: 'com.transsion.subroom.activity',
    simpleName: 'SplashActivity',
    effectiveDisplayName: 'com.transsion.subroom.activity.SplashActivity',
    superClassDescriptor: 'Landroid/app/Activity;',
    interfaces: [],
    accessFlags: ['public'],
    fields: [],
    methods: [],
    stringConstants: [],
    hasLineNumbers: false,
    isObfuscated: false,
    javaLikeCode: '',
    smaliCode: '',
    warnings: [],
    ...overrides,
  };
}

describe('Batch 3: Staged Diagnostics, UI-Source Tracing & Distinct Zero-Node States', () => {
  it('diagnoses MovieBox-style SplashActivity with 0 decoded resources as MISSING_RESOURCES_TABLE', () => {
    const ext = makeExtraction([{ name: 'com.transsion.subroom.activity.SplashActivity', isLauncher: true }]);
    const dec = makeDecompiler({ resources: [], xmlDocuments: [] });
    const screen = makeSplashScreen();

    const analysis = analyzeZeroNodeScreen({
      screen,
      rawXml: '',
      extraction: ext,
      decompilerData: dec,
      splitCount: 1,
    });

    assert.equal(analysis.reason, 'MISSING_RESOURCES_TABLE');
    assert.equal(analysis.badge, 'NO RESOURCES');
    const resStage = analysis.stageChecks.find((s) => s.id === 'resources');
    assert.equal(resStage?.status, 'WARN'); // resources.arsc present in extraction, 0 decoded
    assert.ok(analysis.actions.some((a) => a.target === 'DECOMPILER'));
  });

  it('diagnoses multi-split APK with 0 decoded resources as MISSING_SPLIT_RESOURCES', () => {
    const ext = makeExtraction([{ name: 'com.example.MainActivity', isLauncher: true }]);
    const dec = makeDecompiler({ resources: [], xmlDocuments: [] });
    const screen = makeSplashScreen({ title: 'MainActivity', activityName: 'com.example.MainActivity' });

    const analysis = analyzeZeroNodeScreen({
      screen,
      rawXml: '',
      extraction: ext,
      decompilerData: dec,
      splitCount: 4,
    });

    assert.equal(analysis.reason, 'MISSING_SPLIT_RESOURCES');
    assert.equal(analysis.stageChecks.find((s) => s.id === 'splits')?.status, 'WARN');
  });

  it('diagnoses SplashActivity with decoded resources as THEME_OR_SPLASH_BACKGROUND and links candidate XML + class', () => {
    const ext = makeExtraction([{ name: 'com.transsion.subroom.activity.SplashActivity', isLauncher: true }]);
    const cls = makeClass({ javaLikeCode: 'setTheme(0x7f110001); setContentView(0x7f0c0012);' });
    const dec = makeDecompiler({
      classes: [cls],
      resources: [
        { resourceIdHex: '0x7f110001', type: 'style', name: 'Theme.Splash', qualifier: 'default', value: '@drawable/splash_bg', isFilePath: false },
      ],
      xmlDocuments: [{ path: 'res/drawable/splash_bg.xml', content: '<shape/>', type: 'drawable' }],
    });
    const screen = makeSplashScreen();

    const analysis = analyzeZeroNodeScreen({
      screen,
      rawXml: '',
      extraction: ext,
      decompilerData: dec,
    });

    assert.equal(analysis.reason, 'THEME_OR_SPLASH_BACKGROUND');
    assert.equal(analysis.trace.matchedClassId, 'cls_splash');
    assert.equal(analysis.trace.hasSetContentViewCall, true);
    assert.deepEqual(analysis.trace.hexLayoutRefs, ['0x7f110001', '0x7f0c0012']);
    assert.deepEqual(analysis.trace.candidateXmlPaths, ['res/drawable/splash_bg.xml']);
    assert.ok(analysis.actions.some((a) => a.target === 'EXPLORER_CLASS' && a.targetId === 'class:cls_splash'));
    assert.ok(analysis.actions.some((a) => a.target === 'EXPLORER_XML' && a.targetId === 'xml:res/drawable/splash_bg.xml'));
  });

  it('diagnoses programmatic view construction and missing decompiler data distinctly', () => {
    const ext = makeExtraction([{ name: 'com.example.CodeActivity', isLauncher: true }]);
    const screen = makeSplashScreen({ title: 'CodeActivity', activityName: 'com.example.CodeActivity' });

    const noDec = analyzeZeroNodeScreen({ screen, rawXml: '', extraction: ext, decompilerData: null });
    assert.equal(noDec.reason, 'NO_DECOMPILER_DATA');

    const cls = makeClass({
      classId: 'cls_code',
      descriptor: 'Lcom/example/CodeActivity;',
      effectiveDisplayName: 'com.example.CodeActivity',
      javaLikeCode: 'FrameLayout root = new FrameLayout(this); root.addView(new TextView(this));',
    });
    const dec = makeDecompiler({
      classes: [cls],
      resources: [{ resourceIdHex: '0x7f010001', type: 'string', name: 'app_name', qualifier: 'default', value: 'App', isFilePath: false }],
    });
    const prog = analyzeZeroNodeScreen({ screen, rawXml: '', extraction: ext, decompilerData: dec });
    assert.equal(prog.reason, 'PROGRAMMATIC_VIEW_UI');
    assert.equal(prog.trace.hasDynamicViewConstruction, true);
    assert.ok(prog.actions.some((a) => a.target === 'ACTUAL_PREVIEW'));
  });

  it('distinguishes empty XML, malformed XML, and honest compileLayoutToIr diagnostic codes', () => {
    const ext = makeExtraction([{ name: 'com.example.EmptyActivity', isLauncher: true }]);
    const dec = makeDecompiler({
      xmlDocuments: [{ path: 'res/layout/activity_empty.xml', content: '   ', type: 'layout' }],
    });
    const screen = makeSplashScreen({
      title: 'EmptyActivity',
      activityName: 'com.example.EmptyActivity',
      layoutPath: 'res/layout/activity_empty.xml',
    });

    const compiledEmpty = compileLayoutToIr(screen, '   ', [], DEFAULT_DEVICE_PROFILE, {
      extraction: ext,
      decompilerData: dec,
    });
    assert.equal(compiledEmpty.root, null);
    assert.equal(compiledEmpty.zeroNodeReason, 'LAYOUT_XML_EMPTY');
    assert.ok(compiledEmpty.diagnostics.some((d) => d.code === 'PREVIEW_EMPTY_XML'));

    const compiledBad = compileLayoutToIr(screen, '<LinearLayout><unclosed>', [], DEFAULT_DEVICE_PROFILE, {
      extraction: ext,
      decompilerData: dec,
    });
    assert.equal(compiledBad.root, null);
    assert.equal(compiledBad.zeroNodeReason, 'MALFORMED_XML');
    assert.ok(compiledBad.diagnostics.some((d) => d.code === 'PREVIEW_MALFORMED_XML'));

    const stages = buildExtractionStageChecks({ extraction: ext, decompilerData: dec });
    assert.equal(stages.length, 6);

    const trace = traceActivityUiSource({ screen: makeSplashScreen(), extraction: ext, decompilerData: dec });
    assert.equal(trace.isClassMissingOrObfuscated, true);
  });

  it('computes honest Res/Unsup explanations and removes generic zero-node copy from ReconstructedPreviewScreen', () => {
    const statsNoDec = buildPreviewResourceStats({
      allNodes: [],
      resolvedCount: 0,
      unsupportedCount: 0,
      decompilerData: null,
    });
    assert.match(statsNoDec.resEmptyExplanation, /Decompiler has not decoded/);
    assert.match(statsNoDec.unsupEmptyExplanation, /no layout nodes were compiled/);

    const statsZeroRes = buildPreviewResourceStats({
      allNodes: [],
      resolvedCount: 0,
      unsupportedCount: 0,
      decompilerData: makeDecompiler({ resources: [] }),
      zeroNodeReason: 'MISSING_RESOURCES_TABLE',
    });
    assert.match(statsZeroRes.resEmptyExplanation, /resources\.arsc yielded 0 decoded entries/);

    const screenSrc = readFileSync(
      join(process.cwd(), 'src', 'screens', 'ReconstructedPreviewScreen.tsx'),
      'utf8',
    );
    assert.equal(
      screenSrc.includes('Unable to compile layout IR. Switch to Raw XML to inspect.'),
      false,
    );
    assert.match(screenSrc, /analyzeZeroNodeScreen\(/);
    assert.match(screenSrc, /buildPreviewResourceStats\(/);
    assert.match(screenSrc, /Extraction &amp; Decode Pipeline/);
    assert.match(screenSrc, /Activity UI-Source Trace/);
  });
});

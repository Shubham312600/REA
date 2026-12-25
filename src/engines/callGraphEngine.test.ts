import test from 'node:test';
import assert from 'node:assert/strict';
import type { DecompilerProjectData, RuntimeEvent } from '../core/models';
import {
  aggregateTimelineBuckets,
  buildGraphExportEnvelope,
  buildMergedComparisonGraph,
  buildRuntimeCallGraph,
  buildStaticCallGraph,
  buildTimelineExportEnvelope,
  computeDeterministicLayout,
  extractBoundedNeighborhood,
  filterTimelineEvents,
  renderGraphSvgSnapshot,
  sortRuntimeEventsChronologically,
} from './callGraphEngine';

const TEST_PROJECT = {
  id: 'proj_alpha',
  name: 'Alpha Fixture',
  packageNameHint: 'com.example.alpha',
  latestExtractionVersion: 2,
};

function makeStaticFixture(): DecompilerProjectData {
  return {
    job: {
      jobId: 'dec_1',
      projectId: TEST_PROJECT.id,
      cacheKey: 'cache_sha_abc',
      providerId: 'builtin-pure-ts',
      providerVersion: '1.0',
      extractionVersion: 2,
      activeMappingSha256: null,
      status: 'COMPLETED',
      completedAtEpochMs: 1700000000000,
      totalDexCount: 2,
      totalClassCount: 3,
      decompiledClassCount: 3,
      totalMethodCount: 5,
      decodedResourceCount: 0,
      cacheHit: false,
      warnings: [],
    },
    dexVersions: [
      { dexFileName: 'classes.dex', version: '039', classCount: 2, methodCount: 4, stringCount: 10, warnings: [] },
      { dexFileName: 'classes2.dex', version: '039', classCount: 1, methodCount: 1, stringCount: 4, warnings: [] },
    ],
    resources: [],
    xmlDocuments: [],
    classes: [
      {
        classId: 'classes.dex::Lcom/example/alpha/Main;',
        dexFileName: 'classes.dex',
        descriptor: 'Lcom/example/alpha/Main;',
        packageName: 'com.example.alpha',
        simpleName: 'Main',
        effectiveDisplayName: 'com.example.alpha.Main',
        superClassDescriptor: 'Landroid/app/Activity;',
        interfaces: [],
        accessFlags: ['public'],
        fields: [],
        stringConstants: [],
        hasLineNumbers: true,
        isObfuscated: false,
        javaLikeCode: '',
        smaliCode: '',
        warnings: [],
        methods: [
          {
            stableId: 'classes.dex::Lcom/example/alpha/Main;->onCreate#0',
            name: 'onCreate',
            displayName: 'onCreate',
            descriptor: 'Lcom/example/alpha/Main;->onCreate(android.os.Bundle)void',
            accessFlags: ['public'],
            returnType: 'void',
            parameters: ['android.os.Bundle'],
            codeOffset: 100,
            instructionCount: 12,
            hasDebugLines: true,
            startLine: 10,
            smaliLine: 5,
            javaLine: 10,
            isSyntheticOrObfuscated: false,
            callSites: [
              {
                callSiteId: 'cs_direct',
                pcOffset: 0,
                invokeKind: 'INVOKE_DIRECT',
                targetClassDescriptor: 'Lcom/example/alpha/Main;',
                targetMethodName: 'format',
                targetDescriptor: 'Lcom/example/alpha/Main;->format(int)void',
                targetDisplayName: 'com.example.alpha.Main.format(int)',
              },
              {
                callSiteId: 'cs_virtual',
                pcOffset: 3,
                invokeKind: 'INVOKE_VIRTUAL',
                targetClassDescriptor: 'Lcom/example/alpha/Main;',
                targetMethodName: 'format',
                targetDescriptor: 'Lcom/example/alpha/Main;->format(java.lang.String)void',
                targetDisplayName: 'com.example.alpha.Main.format(java.lang.String)',
              },
              {
                callSiteId: 'cs_iface',
                pcOffset: 6,
                invokeKind: 'INVOKE_INTERFACE',
                targetClassDescriptor: 'Lcom/example/alpha/Worker;',
                targetMethodName: 'runTask',
                targetDescriptor: 'Lcom/example/alpha/Worker;->runTask()void',
                targetDisplayName: 'com.example.alpha.Worker.runTask()',
              },
              {
                callSiteId: 'cs_ext',
                pcOffset: 9,
                invokeKind: 'INVOKE_STATIC',
                targetClassDescriptor: 'Ljava/lang/Class;',
                targetMethodName: 'forName',
                targetDescriptor: 'Ljava/lang/Class;->forName(java.lang.String)java.lang.Class',
                targetDisplayName: 'java.lang.Class.forName(java.lang.String)',
              },
              {
                callSiteId: 'cs_unres',
                pcOffset: 12,
                invokeKind: 'INVOKE_STATIC',
                targetClassDescriptor: 'Lcom/unknown/Dynamic;',
                targetMethodName: 'missingTarget',
                targetDescriptor: 'Lcom/unknown/Dynamic;->missingTarget()void',
                targetDisplayName: 'com.unknown.Dynamic.missingTarget()',
              },
            ],
          },
          {
            stableId: 'classes.dex::Lcom/example/alpha/Main;->format#1',
            name: 'format',
            displayName: 'format',
            descriptor: 'Lcom/example/alpha/Main;->format(int)void',
            accessFlags: ['private'],
            returnType: 'void',
            parameters: ['int'],
            codeOffset: 140,
            instructionCount: 4,
            hasDebugLines: false,
            startLine: null,
            smaliLine: 20,
            javaLine: 25,
            isSyntheticOrObfuscated: false,
            callSites: [],
          },
          {
            stableId: 'classes.dex::Lcom/example/alpha/Main;->format#2',
            name: 'format',
            displayName: 'format',
            descriptor: 'Lcom/example/alpha/Main;->format(java.lang.String)void',
            accessFlags: ['public'],
            returnType: 'void',
            parameters: ['java.lang.String'],
            codeOffset: 180,
            instructionCount: 5,
            hasDebugLines: false,
            startLine: null,
            smaliLine: 30,
            javaLine: 35,
            isSyntheticOrObfuscated: false,
            callSites: [],
          },
          {
            stableId: 'classes.dex::Lcom/example/alpha/Main;->nativeHook#3',
            name: 'nativeHook',
            displayName: 'nativeHook',
            descriptor: 'Lcom/example/alpha/Main;->nativeHook()void',
            accessFlags: ['public', 'native'],
            returnType: 'void',
            parameters: [],
            codeOffset: null,
            instructionCount: 0,
            hasDebugLines: false,
            startLine: null,
            smaliLine: 40,
            javaLine: 45,
            isSyntheticOrObfuscated: false,
            callSites: [],
          },
        ],
      },
      {
        classId: 'classes2.dex::Lcom/example/alpha/Worker;',
        dexFileName: 'classes2.dex',
        descriptor: 'Lcom/example/alpha/Worker;',
        packageName: 'com.example.alpha',
        simpleName: 'Worker',
        effectiveDisplayName: 'com.example.alpha.Worker',
        superClassDescriptor: null,
        interfaces: [],
        accessFlags: ['public', 'interface'],
        fields: [],
        stringConstants: [],
        hasLineNumbers: false,
        isObfuscated: false,
        javaLikeCode: '',
        smaliCode: '',
        warnings: [],
        methods: [
          {
            stableId: 'classes2.dex::Lcom/example/alpha/Worker;->runTask#0',
            name: 'runTask',
            displayName: 'runTask',
            descriptor: 'Lcom/example/alpha/Worker;->runTask()void',
            accessFlags: ['public', 'abstract'],
            returnType: 'void',
            parameters: [],
            codeOffset: null,
            instructionCount: 0,
            hasDebugLines: false,
            startLine: null,
            smaliLine: 5,
            javaLine: 5,
            isSyntheticOrObfuscated: false,
            callSites: [],
          },
        ],
      },
    ],
  };
}

function makeRuntimeEvent(overrides: Partial<RuntimeEvent> = {}): RuntimeEvent {
  return {
    schemaVersion: 1,
    eventId: 'ev_1',
    sessionId: 'sess_1',
    projectId: TEST_PROJECT.id,
    sequenceNumber: 1,
    monotonicNanos: 1_000_000,
    wallClockEpochMs: 1700000000100,
    packageName: 'com.example.alpha',
    threadName: 'main',
    category: 'UI_CALLBACK',
    classOrComponent: 'MainActivity',
    methodOrAction: 'onClick',
    durationMicros: 250,
    exceptionType: null,
    sanitizedDetail: 'button clicked',
    providerId: 'self-test',
    providerVersion: '1.0',
    provenance: 'OBSERVED',
    droppedSincePrevious: 0,
    diagnosticFlags: [],
    parentEventId: null,
    ...overrides,
  };
}

test('static call graph resolves direct, virtual, interface, external, unresolved, multidex, and overloaded methods', () => {
  const graph = buildStaticCallGraph(TEST_PROJECT, makeStaticFixture());
  assert.equal(graph.provenance.layer, 'STATIC');
  assert.equal(graph.provenance.extractionVersion, 2);
  assert.equal(graph.provenance.decompilerCacheKey, 'cache_sha_abc');
  assert.equal(graph.provenance.hasIncompleteReachability, true);

  // Overloaded format(int) and format(String) are distinct targets
  const intEdge = graph.edges.find((e) => e.targetId.endsWith('format#1'));
  const strEdge = graph.edges.find((e) => e.targetId.endsWith('format#2'));
  assert.ok(intEdge, 'should resolve direct call to format(int)');
  assert.ok(strEdge, 'should resolve virtual call to format(String)');
  assert.equal(intEdge.invokeKind, 'INVOKE_DIRECT');
  assert.equal(intEdge.confidence, 'EXACT');
  assert.equal(strEdge.invokeKind, 'INVOKE_VIRTUAL');
  assert.equal(strEdge.confidence, 'OVERLOAD_CANDIDATE');

  // Multidex interface call
  const workerNode = graph.nodes.find((n) => n.dexOrigin === 'classes2.dex');
  assert.ok(workerNode);
  const ifaceEdge = graph.edges.find((e) => e.targetId === workerNode.id);
  assert.ok(ifaceEdge);
  assert.equal(ifaceEdge.invokeKind, 'INVOKE_INTERFACE');
  assert.equal(ifaceEdge.isIncomplete, true);

  // External reflection node + unresolved node
  const extNode = graph.nodes.find((n) => n.evidence === 'EXTERNAL');
  const unresNode = graph.nodes.find((n) => n.evidence === 'UNRESOLVED');
  assert.ok(extNode);
  assert.ok(unresNode);
  assert.equal(extNode.isReflectionOrDynamic, true);
  assert.equal(extNode.shortLabel, 'Class.forName(String)');
  assert.equal(unresNode.status, 'UNRESOLVED');
  assert.equal(unresNode.shortLabel, 'Dynamic.missingTarget()');

  // Native boundary marked
  const nativeNode = graph.nodes.find((n) => n.isNative);
  assert.ok(nativeNode);
  assert.equal(nativeNode.status, 'NATIVE_BOUNDARY');
});

test('runtime graph does NOT invent call edges when events lack parent-child correlation', () => {
  const events = [
    makeRuntimeEvent({ eventId: 'e1', sequenceNumber: 1, methodOrAction: 'stepA', monotonicNanos: 100 }),
    makeRuntimeEvent({ eventId: 'e2', sequenceNumber: 2, methodOrAction: 'stepB', monotonicNanos: 200 }),
  ];
  const res = buildRuntimeCallGraph(TEST_PROJECT, events, 'sess_1');
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.mode, 'UNCORRELATED_SEQUENCE');
  assert.equal(res.graph.edges.length, 0);
  assert.equal(res.activityRows.length, 2);
  assert.equal(res.graph.provenance.hasReliableParentChildCorrelation, false);
});

test('runtime graph builds observed edges only when parentEventId correlation exists and tracks sampled/dropped', () => {
  const events = [
    makeRuntimeEvent({ eventId: 'parent', sequenceNumber: 1, methodOrAction: 'handleTap', monotonicNanos: 100 }),
    makeRuntimeEvent({
      eventId: 'child',
      sequenceNumber: 2,
      parentEventId: 'parent',
      methodOrAction: 'saveCache',
      provenance: 'SAMPLED',
      droppedSincePrevious: 14,
      monotonicNanos: 250,
    }),
  ];
  const res = buildRuntimeCallGraph(TEST_PROJECT, events, 'sess_1');
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.mode, 'CORRELATED_CALL_GRAPH');
  assert.equal(res.graph.edges.length, 1);
  assert.equal(res.graph.edges[0].evidence, 'SAMPLED_INCOMPLETE');
  assert.equal(res.graph.provenance.totalDroppedEvents, 14);
  assert.equal(res.graph.provenance.totalSampledEvents, 1);
});

test('runtime graph rejects mismatched project or session traces', () => {
  const wrongProject = [makeRuntimeEvent({ projectId: 'other_proj' })];
  const pRes = buildRuntimeCallGraph(TEST_PROJECT, wrongProject);
  assert.equal(pRes.ok, false);
  if (!pRes.ok) assert.equal(pRes.code, 'MISMATCHED_PROJECT');

  const wrongSession = [makeRuntimeEvent({ sessionId: 'sess_other' })];
  const sRes = buildRuntimeCallGraph(TEST_PROJECT, wrongSession, 'sess_expected');
  assert.equal(sRes.ok, false);
  if (!sRes.ok) assert.equal(sRes.code, 'MISMATCHED_SESSION');
});

test('timeline ordering handles monotonicNanos and equal timestamps stably and aggregates without losing IDs', () => {
  const events = [
    makeRuntimeEvent({ eventId: 'ev_b', sequenceNumber: 3, wallClockEpochMs: 1000, monotonicNanos: 500 }),
    makeRuntimeEvent({ eventId: 'ev_a', sequenceNumber: 2, wallClockEpochMs: 1000, monotonicNanos: 500 }),
    makeRuntimeEvent({ eventId: 'ev_0', sequenceNumber: 1, wallClockEpochMs: 1000, monotonicNanos: 100 }),
  ];
  const ordered = sortRuntimeEventsChronologically(events);
  assert.deepEqual(
    ordered.map((e) => e.eventId),
    ['ev_0', 'ev_a', 'ev_b'],
  );

  const buckets = aggregateTimelineBuckets(ordered, 2);
  assert.equal(buckets.length, 2);
  assert.deepEqual(buckets[0].eventIds, ['ev_0', 'ev_a']);
  assert.deepEqual(buckets[1].eventIds, ['ev_b']);

  const filtered = filterTimelineEvents(events, {
    search: '',
    categoryFilter: 'ALL',
    threadFilter: 'main',
    sessionFilter: 'sess_1',
    symbolFilter: 'MainActivity',
    timeRangeStartMs: 1000,
    timeRangeEndMs: 1000,
  });
  assert.equal(filtered.length, 3);
});

test('large graph neighborhood capping and deterministic layout complete quickly', () => {
  const nodeCount = 1200;
  const classes: DecompilerProjectData['classes'] = [
    {
      classId: 'classes.dex::Lcom/big/Hub;',
      dexFileName: 'classes.dex',
      descriptor: 'Lcom/big/Hub;',
      packageName: 'com.big',
      simpleName: 'Hub',
      effectiveDisplayName: 'com.big.Hub',
      superClassDescriptor: null,
      interfaces: [],
      accessFlags: ['public'],
      fields: [],
      stringConstants: [],
      hasLineNumbers: false,
      isObfuscated: false,
      javaLikeCode: '',
      smaliCode: '',
      warnings: [],
      methods: Array.from({ length: nodeCount }, (_, i) => ({
        stableId: `classes.dex::Lcom/big/Hub;->m${i}#${i}`,
        name: `m${i}`,
        displayName: `m${i}`,
        descriptor: `Lcom/big/Hub;->m${i}()void`,
        accessFlags: ['public'],
        returnType: 'void',
        parameters: [],
        codeOffset: i,
        instructionCount: 2,
        hasDebugLines: false,
        startLine: null,
        smaliLine: i,
        javaLine: i,
        isSyntheticOrObfuscated: false,
        callSites:
          i + 1 < nodeCount
            ? [
                {
                  callSiteId: `cs_${i}`,
                  pcOffset: 0,
                  invokeKind: 'INVOKE_VIRTUAL',
                  targetClassDescriptor: 'Lcom/big/Hub;',
                  targetMethodName: `m${i + 1}`,
                  targetDescriptor: `Lcom/big/Hub;->m${i + 1}()void`,
                  targetDisplayName: `com.big.Hub.m${i + 1}()`,
                },
              ]
            : [],
      })),
    },
  ];
  const data = makeStaticFixture();
  data.classes = classes;

  const t0 = performance.now();
  const bigGraph = buildStaticCallGraph(TEST_PROJECT, data, { maxNodes: 1500 });
  const bounded = extractBoundedNeighborhood(bigGraph, new Set(), 2, 60);
  const layoutA = computeDeterministicLayout(bounded.nodes, bounded.edges);
  const layoutB = computeDeterministicLayout(bounded.nodes, bounded.edges);
  const elapsedMs = performance.now() - t0;

  assert.equal(bigGraph.nodes.length, nodeCount);
  assert.equal(bounded.nodes.length, 60);
  assert.equal(bounded.hiddenNodeCount, nodeCount - 60);
  assert.deepEqual(layoutA, layoutB, 'layout must be deterministic');
  assert.ok(elapsedMs < 2000, `expected fast large graph build/layout, took ${elapsedMs.toFixed(1)}ms`);
});

test('comparison mode and exports preserve provenance and redact secrets by default', () => {
  const staticGraph = buildStaticCallGraph(TEST_PROJECT, makeStaticFixture());
  const rtRes = buildRuntimeCallGraph(
    TEST_PROJECT,
    [
      makeRuntimeEvent({
        sanitizedDetail: 'GET https://x.invalid/api?token=secret Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1In0.signature',
      }),
    ],
    'sess_1',
  );
  assert.equal(rtRes.ok, true);
  if (!rtRes.ok) return;

  const merged = buildMergedComparisonGraph(staticGraph, rtRes.graph);
  assert.equal(merged.provenance.layer, 'COMPARISON');
  assert.ok(merged.nodes.some((n) => n.evidence === 'STATICALLY_INFERRED'));
  assert.ok(merged.nodes.some((n) => n.evidence === 'RUNTIME_OBSERVED'));

  const graphExport = buildGraphExportEnvelope(merged, { dexFilter: 'classes.dex' });
  assert.equal(graphExport.projectIdentity.projectId, TEST_PROJECT.id);
  assert.equal(graphExport.sessionIdentity?.sessionId, 'sess_1');
  assert.ok(graphExport.limitations.length > 0);
  assert.ok(graphExport.evidenceLabels.includes('STATICALLY_INFERRED'));

  const timelineExport = buildTimelineExportEnvelope(TEST_PROJECT, rtRes.orderedEvents, {}, ['sample note']);
  const serialized = JSON.stringify(timelineExport);
  assert.equal(serialized.includes('eyJhbGciOiJIUzI1NiJ9'), false, 'JWT must be redacted');
  assert.equal(serialized.includes('token=secret'), false, 'query string must be redacted');

  const layout = computeDeterministicLayout(merged.nodes, merged.edges);
  const svg = renderGraphSvgSnapshot(merged, merged.nodes, merged.edges, layout);
  assert.ok(svg.startsWith('<?xml version="1.0"'));
  assert.ok(svg.includes('<svg'));
});

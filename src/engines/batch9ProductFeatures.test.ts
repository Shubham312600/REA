import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProjectIntelligenceGraph,
  filterIntelligenceGraph,
  findIntelligencePath,
  resolveNodeInspectorTarget,
  searchIntelligenceNodes,
} from '../features/analysis/projectIntelligenceGraph';
import {
  SMART_INVESTIGATION_TEMPLATES,
  buildProjectHistoryTimeline,
  buildReproducibleBundlePreview,
  compareHistoryRuns,
  exportEvidenceFindingsJson,
  exportEvidenceFindingsMarkdown,
  exportEvidenceFindingsPrintableHtml,
  normalizeEvidenceFinding,
  searchUnifiedProject,
} from '../features/analysis/investigationWorkspace';
import {
  computeAiUsageDashboard,
  evaluateAgentHeartbeatStatus,
} from '../features/analysis/agentAnalytics';

describe('Batch 9 — Project Intelligence Graph (Spec 7.1)', () => {
  it('links entities with explicit EXTRACTED vs INFERRED provenance and finds BFS paths', () => {
    const graph = buildProjectIntelligenceGraph({
      projectId: 'p1',
      packageName: 'com.example.rea',
      dexModules: [{ name: 'classes.dex', sourceLocation: 'classes.dex' }],
      classes: [{ name: 'com.example.rea.MainActivity', dexName: 'classes.dex', sourceLocation: 'MainActivity.java' }],
      methods: [
        { id: 'MainActivity.onCreate', className: 'com.example.rea.MainActivity', signature: 'onCreate()', sourceLocation: 'MainActivity.java:10' },
        { id: 'NetClient.send', className: 'com.example.rea.NetClient', signature: 'send()', sourceLocation: 'NetClient.java:20' },
      ],
      calls: [{ fromMethodId: 'MainActivity.onCreate', toMethodId: 'NetClient.send', provenance: 'INFERRED', sourceLocation: 'MainActivity.java:15' }],
      apiReferences: [{ urlOrSymbol: 'https://api.example.com/v1', callerId: 'NetClient.send', provenance: 'EXTRACTED', sourceLocation: 'NetClient.java:25' }],
      manifestComponents: [{ name: 'MainActivity', componentType: 'activity', exported: true, sourceLocation: 'AndroidManifest.xml' }],
      permissions: [{ name: 'android.permission.INTERNET', sourceLocation: 'AndroidManifest.xml' }],
      findings: [
        {
          id: 'F-1',
          ruleId: 'NET-1',
          ruleVersion: '1',
          parserVersion: '1',
          category: 'NETWORK',
          title: 'HTTP reference detected',
          severity: 'MEDIUM',
          confidence: 'MEDIUM',
          status: 'POTENTIAL',
          evidence: [{ artifactId: 'NetClient.java', path: 'NetClient.java', symbol: 'com.example.rea.NetClient' }],
          explanation: 'Heuristic URL match.',
        },
      ],
    });

    assert.equal(graph.extractedEdgeCount > 0, true);
    assert.equal(graph.inferredEdgeCount >= 2, true);
    assert.equal(graph.edges.every((e) => e.sourceLocation.length > 0), true);

    const hits = searchIntelligenceNodes(graph, 'api.example.com', ['api_reference']);
    assert.equal(hits.length, 1);

    const path = findIntelligencePath(graph, 'method:mainactivity.oncreate', 'api_reference:https://api.example.com/v1');
    assert.equal(path.found, true);
    assert.equal(path.edges.length, 2);

    const inferredOnly = filterIntelligenceGraph(graph, { provenance: 'INFERRED' });
    assert.equal(inferredOnly.edges.every((e) => e.provenance === 'INFERRED'), true);

    assert.equal(resolveNodeInspectorTarget(hits[0]).screen, 'ADVANCED_TOOLS');
  });
});

describe('Batch 9 — Findings, Search, Templates, Bundles & History (Spec 7.3, 7.8–7.11)', () => {
  it('never labels heuristic findings as confirmed vulnerabilities and escapes printable HTML', () => {
    const report = normalizeEvidenceFinding({
      finding: {
        id: 'F-99',
        ruleId: 'H-1',
        ruleVersion: '1',
        parserVersion: '1',
        category: 'SECURITY',
        title: 'Possible <script>alert(1)</script> pattern',
        severity: 'MEDIUM',
        confidence: 'LOW',
        status: 'POTENTIAL',
        evidence: [{ artifactId: 'a.java', path: 'a.java', snippet: 'Bearer secret1234567890' }],
        explanation: 'Heuristic match only.',
      },
      sourceApk: 'demo.apk',
      analysisRunId: 'run-1',
      detectionMethod: 'HEURISTIC',
    });

    assert.equal(report.classification, 'inferred');
    assert.equal(report.confirmedVulnerability, false);
    assert.equal(exportEvidenceFindingsMarkdown([report]).includes('never labeled as confirmed'), true);
    assert.equal(JSON.parse(exportEvidenceFindingsJson([report])).findings.length, 1);
    const html = exportEvidenceFindingsPrintableHtml([report]);
    assert.equal(html.includes('<script>'), false);
    assert.equal(html.includes('&lt;script&gt;'), true);
  });

  it('supports unified search with scope, exact match, and case sensitivity', () => {
    const docs = [
      { id: '1', scope: 'manifest' as const, title: 'MainActivity', content: 'exported=true', location: 'AndroidManifest.xml' },
      { id: '2', scope: 'permissions' as const, title: 'INTERNET', content: 'android.permission.INTERNET', location: 'AndroidManifest.xml' },
      { id: '3', scope: 'agent_messages' as const, title: 'Lead note', content: 'Check internet endpoint', location: 'run-1' },
    ];
    assert.equal(searchUnifiedProject(docs, 'internet').length, 2);
    assert.equal(searchUnifiedProject(docs, 'INTERNET', { caseSensitive: true, exactMatch: true }).length, 1);
    assert.equal(searchUnifiedProject(docs, 'internet', { scopes: ['agent_messages'] }).length, 1);
  });

  it('provides all 8 smart investigation templates with no-guarantee disclaimer', () => {
    assert.equal(SMART_INVESTIGATION_TEMPLATES.length, 8);
    assert.equal(
      SMART_INVESTIGATION_TEMPLATES.every((t) => t.disclaimer.toLowerCase().includes('do not guarantee')),
      true,
    );
  });

  it('excludes credentials/keystores from reproducible bundle preview and tracks project history', () => {
    const preview = buildReproducibleBundlePreview({
      apkFileName: 'demo.apk',
      apkSha256: 'abc123',
      packageName: 'com.example.demo',
      appVersion: '2.0.50 (152)',
      toolVersions: { rea: '2.0.50' },
      analysisConfig: { maxDepth: 4, githubToken: 'ghp_secret', apiKey: 'sk-123' },
      findings: [],
      logs: ['ok', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abcdef'],
      reproductionSteps: ['Import demo.apk'],
      extraFiles: [{ path: 'release-key.jks', kind: 'keystore' }],
    });
    assert.equal(preview.excludedItemCount, 3);
    assert.equal('githubToken' in preview.safeConfig, false);
    assert.equal(preview.redactedLogs[1].includes('eyJhbGciOiJIUzI1NiJ9'), false);

    const timeline = buildProjectHistoryTimeline([
      { id: '1', type: 'import', title: 'Imported v1', timestampIso: '2026-12-28T01:00:00Z', runId: 'r1', deletable: true, retentionLabel: 'local' },
      { id: '2', type: 'finding', title: 'Finding A', timestampIso: '2026-12-28T02:00:00Z', runId: 'r2', deletable: true, retentionLabel: 'local' },
    ]);
    assert.equal(timeline[0].id, '2');
    assert.deepEqual(compareHistoryRuns(timeline, 'r1', 'r2').addedTitles, ['Finding A']);
  });
});

describe('Batch 9 — Heartbeat watchdog & AI usage analytics (Spec 7.6–7.7)', () => {
  it('prevents stale agents from appearing stuck thinking', () => {
    const stale = evaluateAgentHeartbeatStatus({
      agentId: 'developer',
      reportedState: 'thinking',
      lastHeartbeatAtIso: '2026-12-28T00:00:00.000Z',
      nowMs: Date.parse('2026-12-28T00:05:00.000Z'),
      staleAfterMs: 60_000,
    });
    assert.equal(stale.heartbeatExpired, true);
    assert.equal(stale.effectiveState, 'unreachable');

    const fresh = evaluateAgentHeartbeatStatus({
      agentId: 'lead',
      reportedState: 'thinking',
      lastHeartbeatAtIso: '2026-12-28T00:04:40.000Z',
      nowMs: Date.parse('2026-12-28T00:05:00.000Z'),
      staleAfterMs: 60_000,
    });
    assert.equal(fresh.heartbeatExpired, false);
    assert.equal(fresh.effectiveState, 'thinking');
  });

  it('aggregates usage metrics, flags token estimates, and omits invented currency costs', () => {
    const dash = computeAiUsageDashboard([
      { agentId: 'lead', succeeded: true, retries: 0, latencyMs: 1000, toolTimeMs: 200, queueWaitMs: 50, inputTokens: 100, outputTokens: 50, taskOutcome: 'completed' },
      { agentId: 'developer', succeeded: false, retries: 2, latencyMs: 3000, toolTimeMs: 600, queueWaitMs: 150, inputTokens: 200, outputTokens: 0, tokensEstimated: true, taskOutcome: 'failed' },
    ], 'degraded');
    assert.equal(dash.totalCalls, 2);
    assert.equal(dash.totalErrors, 1);
    assert.equal(dash.totalRetries, 2);
    assert.equal(dash.totalTokens, 350);
    assert.equal(dash.tokensIncludeEstimate, true);
    assert.equal(dash.estimatedCurrencyCost, null);
    assert.equal(dash.providerHealthLabel, 'degraded');
    assert.equal(dash.taskOutcomes.completed, 1);
    assert.equal(dash.taskOutcomes.failed, 1);
  });
});

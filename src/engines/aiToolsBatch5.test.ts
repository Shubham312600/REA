import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { InspectorProject, LogEntry, RuntimeEventRecord } from '../core/models';
import { localStore } from '../core/storage';
import { REA_AGENT_TOOL_DECLARATIONS } from '../features/ai/reaAgentTools';
import { executeReaTool, type ReaToolExecutionContext } from '../features/ai/reaToolExecutor';

const GLOBAL_ROUTES = [
  'home',
  'projects',
  'workspace',
  'history',
  'ai',
  'settings',
  'diagnostics',
  'import',
  'installed_apps',
] as const;

const OPTIONAL_PROJECT_ROUTES = ['compare', 'local_execution'] as const;

const PROJECT_REQUIRED_ROUTES = [
  'project_detail',
  'decompiler',
  'explorer',
  'editor',
  'call_graph',
  'preview_lab',
  'preview',
  'actual_preview',
  'runtime_monitor',
  'live_update',
  'advanced_tools',
] as const;

const ALL_22_ROUTES = [
  ...GLOBAL_ROUTES,
  ...OPTIONAL_PROJECT_ROUTES,
  ...PROJECT_REQUIRED_ROUTES,
] as const;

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
      sha256Hex: 'a'.repeat(64),
      sourceUriReference: `local://${name}.apk`,
      importedAtEpochMs: 1000,
      isReadOnlySource: true,
    },
    workspaceRelativePath: `projects/${id}`,
    createdAtEpochMs: 1000,
    lastOpenedAtEpochMs: 2000,
  };
}

function makeLog(id: number, message: string): LogEntry {
  return {
    id,
    level: 'INFO',
    tag: 'REA',
    message,
    timestampEpochMs: 1000 + id,
    redactionsApplied: 0,
  };
}

function makeRuntimeEvent(id: number, projectId: string, summary: string): RuntimeEventRecord {
  return {
    id: `ev_${id}`,
    projectId,
    sessionId: 'sess_1',
    sequence: id,
    category: 'NETWORK',
    severity: 'INFO',
    title: `Event ${id}`,
    summary,
    timestampEpochMs: 2000 + id,
    sourceKind: 'IMPORTED_LOG',
    confidence: 'OBSERVED',
    redacted: false,
  } as unknown as RuntimeEventRecord;
}

describe('AI Tool Calling — Batch 5 (Diagnostics, Navigation & All 22 Routes)', () => {
  const eventsByProject = new Map<string, RuntimeEventRecord[]>();
  const origGetRuntimeEvents = localStore.getRuntimeEvents;

  beforeEach(() => {
    eventsByProject.clear();
    const events = Array.from({ length: 25 }, (_, i) =>
      makeRuntimeEvent(
        i + 1,
        'proj_a',
        i === 24 ? 'token=super_secret_token_999' : `req ${i + 1}`,
      ),
    );
    eventsByProject.set('proj_a', events);
    localStore.getRuntimeEvents = async (pid) => eventsByProject.get(pid) ?? [];
  });

  afterEach(() => {
    localStore.getRuntimeEvents = origGetRuntimeEvents;
  });

  function makeCtx(
    projects: InspectorProject[] = [makeProject('proj_a', 'Alpha', 'com.demo.alpha')],
    logs: LogEntry[] = [],
  ): ReaToolExecutionContext & { immediateNavCalls: number; selectedHistory: Array<string | null> } {
    const state = { immediateNavCalls: 0, selectedHistory: [] as Array<string | null> };
    return {
      projects,
      selectedProjectId: projects[0]?.id ?? null,
      activeProjectIdRef: { current: projects[0]?.id ?? null },
      logs,
      navigate: () => {
        state.immediateNavCalls += 1;
      },
      selectProject: (pid) => {
        state.selectedHistory.push(pid);
      },
      recordActivity: () => {},
      appendLog: () => null,
      showSnackbar: () => {},
      get immediateNavCalls() {
        return state.immediateNavCalls;
      },
      get selectedHistory() {
        return state.selectedHistory;
      },
    };
  }

  it('1. get_diagnostics_and_logs: clamps limits, redacts secrets, handles no project, and rejects invalid projectId', async () => {
    const secretLogs = [
      makeLog(1, 'Loaded key AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz12345'),
      makeLog(2, 'Header Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef'),
      makeLog(3, 'api_key="my_private_key_12345"'),
      ...Array.from({ length: 117 }, (_, idx) => makeLog(idx + 4, `line ${idx + 4}`)),
    ];
    const ctx = makeCtx([makeProject('proj_a', 'Alpha', 'com.demo.alpha')], secretLogs);

    const def = await executeReaTool(ctx, 'get_diagnostics_and_logs', {});
    assert.equal(def.ok, true);
    const defData = def.data as {
      logs: LogEntry[];
      runtimeEventsCount: number;
      recentRuntimeEvents: Array<Record<string, unknown>>;
      capabilities: unknown[];
    };
    assert.equal(defData.logs.length, 40, 'default logLimit must be 40');
    assert.equal(defData.runtimeEventsCount, 25);
    assert.equal(defData.recentRuntimeEvents.length, 20, 'recentRuntimeEvents capped at 20');
    assert.ok(defData.capabilities.length >= 1);

    // Ensure secrets in logs & runtime event summaries are redacted
    const serialized = JSON.stringify({ logs: defData.logs.slice(0, 3), events: defData.recentRuntimeEvents });
    assert.doesNotMatch(serialized, /AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz12345/);
    assert.doesNotMatch(serialized, /eyJhbGciOiJIUzI1NiJ9\.abcdef/);
    assert.doesNotMatch(serialized, /my_private_key_12345/);
    assert.doesNotMatch(serialized, /super_secret_token_999/);

    // Clamp low & high logLimit
    const low = await executeReaTool(ctx, 'get_diagnostics_and_logs', { logLimit: 0 });
    assert.equal((low.data as { logs: LogEntry[] }).logs.length, 1);

    const high = await executeReaTool(ctx, 'get_diagnostics_and_logs', { logLimit: 999 });
    assert.equal((high.data as { logs: LogEntry[] }).logs.length, 100);

    // Explicit invalid projectId must fail honestly
    const missingProj = await executeReaTool(ctx, 'get_diagnostics_and_logs', { projectId: 'does_not_exist' });
    assert.equal(missingProj.ok, false, 'invalid explicit projectId must return ok=false');

    // No active project still returns logs and capabilities
    const bareCtx = makeCtx([], [makeLog(1, 'hello')]);
    const bare = await executeReaTool(bareCtx, 'get_diagnostics_and_logs', {});
    assert.equal(bare.ok, true);
    assert.equal((bare.data as { runtimeEventsCount: number }).runtimeEventsCount, 0);
    assert.equal((bare.data as { logs: LogEntry[] }).logs.length, 1);
  });

  it('2. navigate_app_screen: resolves all 22 routes with project, rejects missing project where required, and honors deferred navigation', async () => {
    assert.equal(ALL_22_ROUTES.length, 22);
    const ctx = makeCtx([makeProject('proj_a', 'Alpha', 'com.demo.alpha')]);

    // All 22 routes succeed with an active project
    for (const screen of ALL_22_ROUTES) {
      const res = await executeReaTool(ctx, 'navigate_app_screen', { screen });
      assert.equal(res.ok, true, `Route "${screen}" should succeed with active project`);
      assert.equal(res.deferredRoute, undefined, `Route "${screen}" defaults to non-disruptive suggestion`);
      assert.equal(res.mutated?.kind, 'NAVIGATE_SUGGESTION');
      assert.equal((res.mutated?.route as { name: string }).name, screen);
    }
    assert.equal(ctx.immediateNavCalls, 0, 'navigate must never be called synchronously mid-turn');

    // Explicit openImmediately=true sets deferredRoute without calling navigate synchronously
    const imm = await executeReaTool(ctx, 'navigate_app_screen', {
      screen: '  DeCompiler  ',
      openImmediately: true,
    });
    assert.equal(imm.ok, true);
    assert.equal(imm.mutated?.kind, 'NAVIGATE');
    assert.deepEqual(imm.deferredRoute, { name: 'decompiler', projectId: 'proj_a' });
    assert.equal(ctx.immediateNavCalls, 0);

    // artifactId propagates to explorer, editor, and preview
    const exp = await executeReaTool(ctx, 'navigate_app_screen', { screen: 'explorer', artifactId: 'doc_1' });
    assert.deepEqual(exp.mutated?.route, { name: 'explorer', projectId: 'proj_a', documentId: 'doc_1' });

    const ed = await executeReaTool(ctx, 'navigate_app_screen', { screen: 'editor', artifactId: 'art_2' });
    assert.deepEqual(ed.mutated?.route, { name: 'editor', projectId: 'proj_a', initialArtifactId: 'art_2' });

    const prev = await executeReaTool(ctx, 'navigate_app_screen', { screen: 'preview', artifactId: 'lay_3' });
    assert.deepEqual(prev.mutated?.route, { name: 'preview', projectId: 'proj_a', documentId: 'lay_3' });

    // Explicit invalid projectId must NOT silently fall back to proj_a
    const badProj = await executeReaTool(ctx, 'navigate_app_screen', {
      screen: 'editor',
      projectId: 'nonexistent_project_id',
    });
    assert.equal(badProj.ok, false, 'invalid explicit projectId must fail instead of falling back to active project');

    // Unknown route returns ok=false
    const badRoute = await executeReaTool(ctx, 'navigate_app_screen', { screen: 'totally_fake_screen' });
    assert.equal(badRoute.ok, false);

    // Without any project: global & optional routes work, all 11 project-required routes fail
    const bareCtx = makeCtx([]);
    for (const screen of [...GLOBAL_ROUTES, ...OPTIONAL_PROJECT_ROUTES]) {
      const res = await executeReaTool(bareCtx, 'navigate_app_screen', { screen });
      assert.equal(res.ok, true, `Route "${screen}" should succeed without active project`);
    }
    for (const screen of PROJECT_REQUIRED_ROUTES) {
      const res = await executeReaTool(bareCtx, 'navigate_app_screen', { screen });
      assert.equal(res.ok, false, `Project-scoped route "${screen}" must fail without active project`);
    }
  });

  it('3. navigate_app_screen schema description lists all 22 supported routes', () => {
    const tool = REA_AGENT_TOOL_DECLARATIONS.find((t) => t.name === 'navigate_app_screen');
    assert.ok(tool);
    for (const screen of ALL_22_ROUTES) {
      assert.match(
        tool.description,
        new RegExp(`\\b${screen}\\b`),
        `navigate_app_screen description should advertise route "${screen}"`,
      );
    }
  });
});

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  TEAM_RUN_HISTORY_STORAGE_KEY,
  buildTeamHistoryMemoryContext,
  clearTeamRunHistory,
  deleteTeamRunHistory,
  getTeamRunHistoryEntry,
  loadTeamRunHistory,
  upsertTeamRunHistory,
  upsertTeamRunHistoryStubs,
  type MultiAgentRunSnapshot,
} from '../features/ai/multiAgent/index.ts';
import {
  REA_AGENT_TOOL_DECLARATIONS,
  REA_AI_SYSTEM_INSTRUCTION,
} from '../features/ai/reaAgentTools.ts';
import {
  executeReaTool,
  type ReaToolExecutionContext,
} from '../features/ai/reaToolExecutor.ts';
import { createSecurityLimitsFromPreset } from '../core/security.ts';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function makeSnapshot(opts?: {
  id?: string;
  projectId?: string | null;
  userRequest?: string;
  status?: MultiAgentRunSnapshot['run']['status'];
  finalSummary?: string | null;
  updatedAt?: string;
  taskOutput?: string;
}): MultiAgentRunSnapshot {
  const id = opts?.id ?? 'run_team_alpha';
  const updatedAt = opts?.updatedAt ?? '2026-12-28T10:10:00.000Z';
  const status = opts?.status ?? 'COMPLETED';
  return {
    ok: true,
    run: {
      id,
      ownerId: 'sess:test',
      projectId: opts?.projectId === undefined ? 'proj_moviebox' : opts.projectId,
      status,
      userRequest: opts?.userRequest ?? 'Audit MovieBox permissions and network endpoints',
      autonomyLevel: 2,
      agentMode: 'multi',
      modelName: 'gemini-3.5-flash-lite',
      preferences: {
        includeResearch: true,
        includeIndependentReview: true,
        runAvailableTests: true,
      },
      budget: {
        maxConcurrentAgents: 5,
        maxTasksPerRun: 12,
        maxTaskAttempts: 2,
        maxAgentTurnsPerTask: 6,
        maxToolCallsPerTask: 10,
        maxToolCallsPerRun: 40,
        maxMessagesPerRun: 60,
        maxRevisionCycles: 2,
        maxReviewCycles: 2,
        maxRunDurationMs: null,
        perCallTimeoutMs: 45_000,
        heartbeatLeaseMs: 30_000,
        maxMessagePayloadBytes: 32_768,
        maxEvidenceSummaryBytes: 4_096,
      },
      timing: {
        runId: id,
        startedAt: '2026-12-28T10:00:00.000Z',
        completedAt: updatedAt,
        totalElapsedMs: 120_000,
        totalActiveAgentMs: 95_000,
        totalPausedMs: 0,
        perAgent: {
          lead: {
            agentId: 'lead',
            displayName: 'Lead AI',
            taskCount: 0,
            completedCount: 0,
            failedCount: 0,
            totalActiveDurationMs: 0,
            totalQueueWaitMs: 0,
            totalPausedDurationMs: 0,
            averageTaskDurationMs: 0,
            activeRunStartedAt: null,
          },
          developer: {
            agentId: 'developer',
            displayName: 'Developer AI',
            taskCount: 1,
            completedCount: 1,
            failedCount: 0,
            totalActiveDurationMs: 55_000,
            totalQueueWaitMs: 0,
            totalPausedDurationMs: 0,
            averageTaskDurationMs: 55_000,
            activeRunStartedAt: null,
          },
          reviewer: {
            agentId: 'reviewer',
            displayName: 'Reviewer AI',
            taskCount: 1,
            completedCount: 1,
            failedCount: 0,
            totalActiveDurationMs: 40_000,
            totalQueueWaitMs: 0,
            totalPausedDurationMs: 0,
            averageTaskDurationMs: 40_000,
            activeRunStartedAt: null,
          },
          research: {
            agentId: 'research',
            displayName: 'Research AI',
            taskCount: 0,
            completedCount: 0,
            failedCount: 0,
            totalActiveDurationMs: 0,
            totalQueueWaitMs: 0,
            totalPausedDurationMs: 0,
            averageTaskDurationMs: 0,
            activeRunStartedAt: null,
          },
          testing: {
            agentId: 'testing',
            displayName: 'Testing AI',
            taskCount: 0,
            completedCount: 0,
            failedCount: 0,
            totalActiveDurationMs: 0,
            totalQueueWaitMs: 0,
            totalPausedDurationMs: 0,
            averageTaskDurationMs: 0,
            activeRunStartedAt: null,
          },
        },
      },
      finalSummary:
        opts?.finalSummary ??
        'Developer AI mapped cleartext endpoints; Reviewer AI verified exported components.',
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt,
      completedAt: updatedAt,
      lastCheckpointId: null,
    },
    tasks: [
      {
        taskId: `${id}_t1`,
        runId: id,
        ownerId: 'sess:test',
        assignedAgent: 'developer',
        title: 'Scan manifest permissions',
        objective: 'Check exported components and cleartext config',
        status: 'COMPLETED',
        dependsOn: [],
        priority: 1,
        attemptCount: 1,
        maxAttempts: 2,
        outputSummary:
          opts?.taskOutput ?? 'Found android:usesCleartextTraffic=true in AndroidManifest.xml',
        lastError: null,
        timing: {
          queuedAt: '2026-12-28T10:00:00.000Z',
          startedAt: '2026-12-28T10:00:05.000Z',
          completedAt: '2026-12-28T10:01:00.000Z',
          activeDurationMs: 55_000,
          queueWaitMs: 5_000,
          pausedDurationMs: 0,
          totalElapsedMs: 60_000,
        },
        createdAt: '2026-12-28T10:00:00.000Z',
        updatedAt: '2026-12-28T10:01:00.000Z',
      },
      {
        taskId: `${id}_t2`,
        runId: id,
        ownerId: 'sess:test',
        assignedAgent: 'reviewer',
        title: 'Independent security review',
        objective: 'Validate high-risk findings',
        status: 'COMPLETED',
        dependsOn: [`${id}_t1`],
        priority: 2,
        attemptCount: 1,
        maxAttempts: 2,
        outputSummary: 'Confirmed 2 exported activities lack permission guards.',
        lastError: null,
        timing: {
          queuedAt: '2026-12-28T10:01:00.000Z',
          startedAt: '2026-12-28T10:01:05.000Z',
          completedAt: '2026-12-28T10:01:45.000Z',
          activeDurationMs: 40_000,
          queueWaitMs: 5_000,
          pausedDurationMs: 0,
          totalElapsedMs: 45_000,
        },
        createdAt: '2026-12-28T10:01:00.000Z',
        updatedAt: '2026-12-28T10:01:45.000Z',
      },
    ],
    messages: [],
    evidence: [
      {
        id: `${id}_ev1`,
        runId: id,
        taskId: `${id}_t1`,
        ownerId: 'sess:test',
        agentId: 'developer',
        evidenceType: 'tool_output',
        sourceTool: 'search_working_copy',
        summary: 'usesCleartextTraffic="true" detected at line 14',
        confidence: 'high',
        contentHash: 'abc123def456',
        createdAt: '2026-12-28T10:00:50.000Z',
      },
    ],
    approvals: [],
    events: [],
    latestCheckpoint: null,
    storeInfo: { mode: 'memory', durable: false, note: 'test' },
    pendingClientTools: [],
  };
}

function makeToolContext(
  teamRunProvider?: ReaToolExecutionContext['teamRunProvider'],
): ReaToolExecutionContext {
  return {
    projects: [
      {
        id: 'proj_moviebox',
        name: 'MovieBox',
        sourceFileName: 'moviebox.apk',
        containerType: 'APK',
        sizeBytes: 1234,
        sha256: 'deadbeef',
        validationStatus: 'VALID',
        analysisStatus: 'COMPLETE',
        importedAtEpochMs: 1,
        updatedAtEpochMs: 1,
      } as never,
    ],
    selectedProjectId: 'proj_moviebox',
    activeProjectIdRef: { current: 'proj_moviebox' },
    logs: [],
    jobs: [],
    activity: [],
    securityLimits: createSecurityLimitsFromPreset('BALANCED'),
    navigate: () => {},
    selectProject: () => {},
    upsertProject: () => {},
    recordJob: () => {},
    recordActivity: () => {},
    appendLog: () => {},
    showSnackbar: () => {},
    teamRunProvider,
  };
}

describe('Separate Chat & Team History + Chat AI Team Awareness', () => {
  const originalLocalStorage = globalThis.localStorage;
  let memoryStorage: MemoryStorage;

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it('stores Team runs in a dedicated storage key and never clears Chat history', () => {
    const CHAT_KEY = 'apkinspector.ai_sessions.v1';
    assert.notEqual(TEAM_RUN_HISTORY_STORAGE_KEY, CHAT_KEY);

    memoryStorage.setItem(CHAT_KEY, JSON.stringify([{ id: 'chat_1', title: 'My chat' }]));
    upsertTeamRunHistory(makeSnapshot({ id: 'run_1' }), 'MovieBox');

    assert.equal(loadTeamRunHistory().length, 1);
    clearTeamRunHistory();
    assert.equal(loadTeamRunHistory().length, 0);
    // Chat history must remain completely untouched
    assert.ok(memoryStorage.getItem(CHAT_KEY)?.includes('chat_1'));
  });

  it('preserves full cached reports when stub metadata sync runs', () => {
    const snap = makeSnapshot({ id: 'run_rich', status: 'RUNNING' });
    upsertTeamRunHistory(snap, 'MovieBox');

    const stubRecord = {
      ...snap.run,
      status: 'COMPLETED' as const,
      finalSummary: 'Final merged summary from list endpoint.',
      updatedAt: '2026-12-28T10:15:00.000Z',
    };
    upsertTeamRunHistoryStubs([stubRecord], { proj_moviebox: 'MovieBox' });

    const entry = getTeamRunHistoryEntry('run_rich');
    assert.ok(entry);
    assert.equal(entry.hasFullReport, true);
    assert.equal(entry.status, 'COMPLETED');
    assert.equal(entry.agents.length, 2);
    assert.equal(entry.totalTasks, 2);
    assert.equal(entry.finalSummary, 'Final merged summary from list endpoint.');

    deleteTeamRunHistory('run_rich');
    assert.equal(getTeamRunHistoryEntry('run_rich'), null);
  });

  it('redacts potential secrets before persisting Team history entries', () => {
    const secret = 'AIzaSyFakeSecretToken1234567890abcdefghij';
    upsertTeamRunHistory(
      makeSnapshot({
        id: 'run_secret',
        finalSummary: `Leaked key ${secret} must be redacted`,
        taskOutput: `Found bearer token ${secret}`,
      }),
      'MovieBox',
    );
    const raw = memoryStorage.getItem(TEAM_RUN_HISTORY_STORAGE_KEY) ?? '';
    assert.equal(raw.includes(secret), false);
    assert.ok(raw.includes('[REDACTED]') || raw.includes('redacted'));
  });

  it('prioritizes active project and reports accurate overflow run count in Team memory context', () => {
    const entries = [
      upsertTeamRunHistory(
        makeSnapshot({
          id: 'run_other',
          projectId: 'proj_other',
          userRequest: 'Other project scan ' + 'x'.repeat(200),
          updatedAt: '2026-12-28T12:00:00.000Z',
        }),
        'OtherApp',
      )[0],
    ];
    upsertTeamRunHistory(
      makeSnapshot({
        id: 'run_active',
        projectId: 'proj_moviebox',
        userRequest: 'Active MovieBox scan',
        updatedAt: '2026-12-28T09:00:00.000Z',
      }),
      'MovieBox',
    );
    upsertTeamRunHistory(
      makeSnapshot({
        id: 'run_third',
        projectId: 'proj_third',
        userRequest: 'Third project scan',
        updatedAt: '2026-12-28T11:00:00.000Z',
      }),
      'ThirdApp',
    );
    assert.ok(entries.length >= 1);

    const all = loadTeamRunHistory();
    const ctx = buildTeamHistoryMemoryContext({
      entries: all,
      activeProjectId: 'proj_moviebox',
      maxChars: 800,
    });
    assert.equal(ctx.runCount, 3);
    assert.equal(ctx.taskCount, 6);
    assert.ok(ctx.contextText.indexOf('run_active') !== -1);
    assert.ok(ctx.contextText.length <= 800);
    // Overflow count must show positive remaining runs (never negative line count)
    const match = ctx.contextText.match(/…and (-?\d+) more run\(s\)/);
    if (match) {
      assert.ok(Number(match[1]) > 0 && Number(match[1]) < 3, `unexpected overflow: ${match[0]}`);
    }
  });

  it('declares list_team_runs and get_team_run_report tools and documents them in system instruction', () => {
    const names = REA_AGENT_TOOL_DECLARATIONS.map((t) => t.name);
    assert.ok(names.includes('list_team_runs'));
    assert.ok(names.includes('get_team_run_report'));
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /list_team_runs/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /get_team_run_report/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /Team AI history/i);
  });

  it('executes list_team_runs and get_team_run_report from local cache and merges live provider', async () => {
    // 1. Offline local cache fallback
    upsertTeamRunHistory(makeSnapshot({ id: 'run_cached_1' }), 'MovieBox');
    const offlineCtx = makeToolContext();

    const listRes = await executeReaTool(offlineCtx, 'list_team_runs', { limit: 10 });
    assert.equal(listRes.ok, true);
    assert.equal((listRes.data as { source: string }).source, 'local_team_history_cache');
    assert.equal((listRes.data as { runs: unknown[] }).runs.length, 1);

    const reportRes = await executeReaTool(offlineCtx, 'get_team_run_report', {
      runId: 'run_cached_1',
    });
    assert.equal(reportRes.ok, true);
    assert.equal((reportRes.data as { source: string }).source, 'local_team_history_cache');
    assert.equal((reportRes.data as { agents: unknown[] }).agents.length, 2);

    // 2. Missing run returns ok: false
    const missingRes = await executeReaTool(offlineCtx, 'get_team_run_report', {
      runId: 'run_does_not_exist',
    });
    assert.equal(missingRes.ok, false);

    // 3. Live provider refreshes snapshot and caches it locally
    const liveSnap = makeSnapshot({
      id: 'run_live_2',
      userRequest: 'Live server audit',
      updatedAt: '2026-12-28T14:00:00.000Z',
    });
    const liveCtx = makeToolContext({
      listRuns: async () => [liveSnap.run],
      getRunSnapshot: async (rid) => (rid === 'run_live_2' ? liveSnap : null),
    });

    const liveReport = await executeReaTool(liveCtx, 'get_team_run_report', {});
    assert.equal(liveReport.ok, true);
    assert.equal((liveReport.data as { source: string }).source, 'live_server');
    assert.equal((liveReport.data as { run: { runId: string } }).run.runId, 'run_live_2');
    assert.ok(getTeamRunHistoryEntry('run_live_2')?.hasFullReport);
  });

  it('wires separate Chat and Team history drawers in AiScreen and Team Runs chip in HistoryScreen', () => {
    const aiScreen = fs.readFileSync('src/screens/AiScreen.tsx', 'utf8');
    const historyScreen = fs.readFileSync('src/screens/HistoryScreen.tsx', 'utf8');
    const controlRoom = fs.readFileSync('src/components/ai/MultiAgentControlRoom.tsx', 'utf8');

    assert.match(aiScreen, /aria-label="Team history"/);
    assert.match(aiScreen, /aria-label="Chat history"/);
    assert.match(aiScreen, /Team Run History/);
    assert.match(aiScreen, /Clear Local Team History/);
    assert.match(aiScreen, /teamRunProvider/);
    assert.match(aiScreen, /buildTeamHistoryMemoryContext/);

    assert.match(historyScreen, /TEAM_RUNS/);
    assert.match(historyScreen, /Team Runs/);
    assert.match(historyScreen, /loadTeamRunHistory/);

    assert.match(controlRoom, /upsertTeamRunHistory/);
    assert.match(controlRoom, /upsertTeamRunHistoryStubs/);
    assert.match(controlRoom, /onAskChatAboutRun/);
  });
});

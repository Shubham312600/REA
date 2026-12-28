import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MAX_CLOUD_AGENTS_PER_RUN,
  MAX_CLOUD_FINAL_SUMMARY_CHARS,
  MAX_CLOUD_MESSAGES_PER_SESSION,
  MAX_CLOUD_MESSAGE_TEXT_CHARS,
  MAX_CLOUD_REPORT_MARKDOWN_CHARS,
  deserializeCloudChatSession,
  deserializeCloudTeamRun,
  isValidFirestoreDocId,
  mergeChatSessions,
  mergeTeamRuns,
  sanitizeChatSessionForCloud,
  sanitizeTeamRunForCloud,
} from '../features/ai/historyCloudSyncHelpers.ts';
import type { AiChatSession } from '../features/ai/aiChatHistoryStore.ts';
import type { TeamRunHistoryEntry } from '../features/ai/multiAgent/teamHistoryStore.ts';

function makeChatSession(overrides: Partial<AiChatSession> = {}): AiChatSession {
  return {
    id: 'chat_abc123',
    title: 'Inspect MovieBox',
    projectId: 'proj_1',
    projectName: 'MovieBox',
    thinkingLevel: 'medium',
    messages: [
      {
        id: 'm1',
        role: 'user',
        text: 'Hello agent',
        timestampEpochMs: 1_700_000_000_000,
      },
      {
        id: 'm2',
        role: 'assistant',
        text: 'Found 3 exported activities.',
        toolCalls: [
          {
            id: 'tc1',
            name: 'search_classes',
            arguments: { query: 'Main' },
            status: 'done',
            result: { secretRawPayload: 'should-not-upload' },
          },
        ],
        timestampEpochMs: 1_700_000_005_000,
      },
    ],
    priorSteps: [{ type: 'thought', text: 'local replay only' }],
    createdAtEpochMs: 1_700_000_000_000,
    updatedAtEpochMs: 1_700_000_005_000,
    ...overrides,
  };
}

function makeTeamRun(overrides: Partial<TeamRunHistoryEntry> = {}): TeamRunHistoryEntry {
  return {
    runId: 'run_xyz789',
    userRequest: 'Audit permissions and native libraries',
    projectId: 'proj_1',
    projectName: 'MovieBox',
    agentMode: 'multi',
    status: 'COMPLETED',
    overallVerdict: 'all_succeeded',
    overallLabel: 'Completed',
    assignedAgentsCount: 2,
    succeededAgentsCount: 2,
    failedAgentsCount: 0,
    totalTasks: 2,
    completedTasks: 2,
    failedTasks: 0,
    totalEvidenceCount: 1,
    formattedTotalActive: '1m 20s',
    formattedTotalElapsed: '1m 35s',
    finalSummary: 'All checks succeeded with zero critical issues.',
    agents: [
      {
        agentId: 'developer',
        displayName: 'Developer AI',
        verdict: 'succeeded',
        verdictLabel: 'Completed',
        taskCount: 1,
        completedCount: 1,
        failedCount: 0,
        formattedDuration: '45s',
        tasks: [
          {
            taskId: 't1',
            title: 'Inspect ELF libs',
            objective: 'Check .so hardening',
            status: 'COMPLETED',
            formattedDuration: '45s',
            attemptCount: 1,
            outputSummary: 'PIE and RELRO enabled',
            lastError: null,
            evidenceCount: 1,
          },
        ],
        highlights: ['PIE enabled'],
        evidenceItems: [
          {
            id: 'ev1',
            evidenceType: 'elf_inspection',
            sourceTool: 'inspect_native_lib',
            summary: 'libmain.so uses RELRO',
            confidence: 'high',
          },
        ],
        errors: [],
      },
    ],
    reportMarkdown: '## Team Run Report\n\nAll checks passed.',
    hasFullReport: true,
    createdAt: '2026-12-28T01:00:00.000Z',
    updatedAt: '2026-12-28T01:01:35.000Z',
    completedAt: '2026-12-28T01:01:35.000Z',
    cachedAtEpochMs: 1_700_000_100_000,
    ...overrides,
  };
}

describe('Batch 3 — Cloud-synced Chat & Team History', () => {
  it('validates Firestore document IDs strictly', () => {
    assert.equal(isValidFirestoreDocId('chat_abc-123'), true);
    assert.equal(isValidFirestoreDocId(''), false);
    assert.equal(isValidFirestoreDocId('bad/id'), false);
    assert.equal(isValidFirestoreDocId('a'.repeat(129)), false);
    assert.equal(isValidFirestoreDocId('has space'), false);
  });

  it('redacts secrets and enforces blueprint size bounds on chat sessions', () => {
    const fakeKey = ['AIza', 'SyFakeKeyValue12345678901234567890123'].join('');
    const oversizedMessages = Array.from({ length: 80 }, (_, idx) => ({
      id: `msg_${idx}`,
      role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `${'x'.repeat(5000)} apiKey=${fakeKey}`,
      timestampEpochMs: 1_700_000_000_000 + idx,
    }));

    const payload = sanitizeChatSessionForCloud(
      makeChatSession({
        title: `Audit ${fakeKey} ${'T'.repeat(200)}`,
        messages: oversizedMessages,
      }),
      'user_123',
    );

    assert.ok(payload);
    assert.equal(payload.ownerId, 'user_123');
    assert.equal(payload.messages.length, MAX_CLOUD_MESSAGES_PER_SESSION);
    assert.equal(payload.messageCount, MAX_CLOUD_MESSAGES_PER_SESSION);
    assert.ok(payload.title.length <= 120);
    assert.equal(payload.title.includes(fakeKey), false);
    for (const m of payload.messages) {
      assert.ok(m.text.length <= MAX_CLOUD_MESSAGE_TEXT_CHARS);
      assert.equal(m.text.includes(fakeKey), false);
      assert.equal('result' in m, false);
    }

    const roundTripped = deserializeCloudChatSession(payload as unknown as Record<string, unknown>);
    assert.ok(roundTripped);
    assert.equal(roundTripped.id, 'chat_abc123');
    assert.equal(roundTripped.priorSteps.length, 0);
    assert.equal(roundTripped.messages.length, MAX_CLOUD_MESSAGES_PER_SESSION);
  });

  it('redacts secrets and enforces blueprint size bounds on team runs', () => {
    const fakeToken = ['ghp_', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890'].join('');
    const payload = sanitizeTeamRunForCloud(
      makeTeamRun({
        userRequest: `Push ${fakeToken}`,
        finalSummary: `Summary ${fakeToken} ${'S'.repeat(3000)}`,
        reportMarkdown: `# Report ${fakeToken}\n${'R'.repeat(15000)}`,
        agents: Array.from({ length: 14 }, (_, idx) => ({
          ...makeTeamRun().agents[0]!,
          displayName: `Agent ${idx}`,
        })),
      }),
      'user_123',
    );

    assert.ok(payload);
    assert.equal(payload.ownerId, 'user_123');
    assert.equal(payload.userRequest.includes(fakeToken), false);
    assert.equal(payload.finalSummary.includes(fakeToken), false);
    assert.equal(payload.reportMarkdown.includes(fakeToken), false);
    assert.ok(payload.finalSummary.length <= MAX_CLOUD_FINAL_SUMMARY_CHARS);
    assert.ok(payload.reportMarkdown.length <= MAX_CLOUD_REPORT_MARKDOWN_CHARS);
    assert.equal(payload.agents.length, MAX_CLOUD_AGENTS_PER_RUN);

    const roundTripped = deserializeCloudTeamRun(payload as unknown as Record<string, unknown>);
    assert.ok(roundTripped);
    assert.equal(roundTripped.runId, 'run_xyz789');
    assert.equal(roundTripped.hasFullReport, true);
    assert.equal(roundTripped.agents.length, MAX_CLOUD_AGENTS_PER_RUN);
  });

  it('merges chat sessions by newest timestamp while preserving local priorSteps on ties', () => {
    const localOlder = makeChatSession({ id: 'c_old', title: 'Local Older', updatedAtEpochMs: 100 });
    const remoteNewer = makeChatSession({ id: 'c_old', title: 'Remote Newer', updatedAtEpochMs: 200, priorSteps: [] });
    const localNewer = makeChatSession({ id: 'c_new', title: 'Local Newer', updatedAtEpochMs: 500 });
    const remoteOlder = makeChatSession({ id: 'c_new', title: 'Remote Older', updatedAtEpochMs: 300, priorSteps: [] });
    const localTie = makeChatSession({ id: 'c_tie', updatedAtEpochMs: 400, priorSteps: [{ type: 'keep' }] });
    const remoteTie = makeChatSession({ id: 'c_tie', updatedAtEpochMs: 400, priorSteps: [] });
    const remoteOnly = makeChatSession({ id: 'c_remote', updatedAtEpochMs: 600, priorSteps: [] });

    const res = mergeChatSessions(
      [localOlder, localNewer, localTie],
      [remoteNewer, remoteOlder, remoteTie, remoteOnly],
    );

    assert.equal(res.merged.length, 4);
    assert.equal(res.downloadedCount, 2); // c_old (newer remote) + c_remote
    assert.deepEqual(res.toUpload.map((s) => s.id), ['c_new']);
    assert.equal(res.merged.find((s) => s.id === 'c_old')?.title, 'Remote Newer');
    assert.equal(res.merged.find((s) => s.id === 'c_tie')?.priorSteps.length, 1);
  });

  it('merges team runs without overwriting a full local report with a remote stub', () => {
    const localFull = makeTeamRun({
      runId: 'run_full',
      status: 'COMPLETED',
      hasFullReport: true,
      updatedAt: '2026-12-28T01:00:00.000Z',
    });
    const remoteStubNewer = makeTeamRun({
      runId: 'run_full',
      status: 'PARTIAL',
      hasFullReport: false,
      agents: [],
      reportMarkdown: '',
      updatedAt: '2026-12-28T02:00:00.000Z',
    });
    const remoteOnly = makeTeamRun({
      runId: 'run_remote',
      updatedAt: '2026-12-28T03:00:00.000Z',
    });

    const res = mergeTeamRuns([localFull], [remoteStubNewer, remoteOnly]);
    assert.equal(res.merged.length, 2);
    assert.equal(res.downloadedCount, 1); // run_remote only
    const mergedFull = res.merged.find((e) => e.runId === 'run_full');
    assert.equal(mergedFull?.hasFullReport, true);
    assert.equal(mergedFull?.agents.length, 1);
    assert.equal(mergedFull?.status, 'PARTIAL');
    assert.deepEqual(res.toUpload.map((e) => e.runId), ['run_full']);
  });

  it('keeps firestore.rules, firebase-blueprint.json, firebase.ts, and HistoryScreen strictly synchronized', () => {
    const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8')) as {
      entities?: Record<string, unknown>;
      firestore?: Record<string, unknown>;
    };
    assert.ok(blueprint.entities?.['ChatSessionRecord']);
    assert.ok(blueprint.entities?.['TeamRunRecord']);
    assert.ok(blueprint.firestore?.['/users/{userId}/chatSessions/{sessionId}']);
    assert.ok(blueprint.firestore?.['/users/{userId}/teamRuns/{runId}']);

    const rules = fs.readFileSync('firestore.rules', 'utf8');
    assert.match(rules, /match \/chatSessions\/\{sessionId\}/);
    assert.match(rules, /match \/teamRuns\/\{runId\}/);
    assert.match(rules, /isValidChatSession\(incoming\(\), userId, sessionId\)/);
    assert.match(rules, /isValidTeamRun\(incoming\(\), userId, runId\)/);
    assert.match(rules, /resource\.data\.ownerId == request\.auth\.uid/);
    assert.match(rules, /exists\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\)/);

    const fbSrc = fs.readFileSync('src/lib/firebase.ts', 'utf8');
    assert.equal(/localStorage|sessionStorage/.test(fbSrc), false);
    assert.equal(/doc\(db,\s*'test',\s*'connection'\)/.test(fbSrc), false);

    const historyScreen = fs.readFileSync('src/screens/HistoryScreen.tsx', 'utf8');
    assert.match(historyScreen, /syncAllHistoryWithCloud/);
    assert.match(historyScreen, /canSyncWithCloud/);
    assert.match(historyScreen, /deleteCloudChatSession/);
    assert.match(historyScreen, /deleteCloudTeamRun/);
    assert.match(historyScreen, /Local storage only/);
    assert.equal(/useEffect\(\(\) => \{\s*void syncAllHistoryWithCloud/m.test(historyScreen), false);
  });
});

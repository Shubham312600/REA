import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  buildAgentActivityEntries,
  filterAgentActivityEntries,
  getAgentLivePreviewLine,
} from '../features/ai/multiAgent/agentLiveActivity.ts';
import {
  InMemoryMultiAgentStore,
  MultiAgentOrchestrator,
} from '../../server/multiAgent/index.ts';

describe('Live Agent Code & Activity Inspector', () => {
  it('emits redacted live turn prompt, thoughts, tool calls/results, and code output per agent', async () => {
    const orch = new MultiAgentOrchestrator({
      store: new InMemoryMultiAgentStore(),
      agentInvoker: async ({ agentId }) => ({
        ok: true,
        agentId,
        model: 'gemini-3.5-flash-lite',
        credentialSource: 'role_key',
        text: `\`\`\`ts\nconst apiKey = "AIzaSySecretKeyValue123456789012345";\nexport const ok = true;\n\`\`\``,
        steps: [
          {
            type: 'thought',
            summary: [{ type: 'text', text: 'Checking AndroidManifest.xml with token=ghp_123456789012345678901234.' }],
          },
          {
            type: 'function_call',
            name: 'read_manifest',
            arguments: { path: 'AndroidManifest.xml', secret: 'plain-secret' },
          },
          {
            type: 'function_result',
            name: 'read_manifest',
            result: { exportedCount: 2 },
          },
        ],
        durationMs: 42,
        allowedToolsSent: ['read_manifest'],
      }),
    });

    const created = await orch.createRun({
      ownerId: 'tester_1',
      request: {
        input: 'Inspect manifest',
        projectId: 'proj_demo',
        autonomyLevel: 1,
        agentMode: 'single',
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const executed = await orch.executeRun({ ownerId: 'tester_1', runId: created.run.id });
    assert.equal(executed.ok, true);
    if (!executed.ok) return;

    const { snapshot } = executed;
    const types = snapshot.events.map((e) => e.eventType);
    assert.ok(types.includes('AGENT_TURN_STARTED'));
    assert.ok(types.includes('AGENT_THOUGHT'));
    assert.ok(types.includes('AGENT_TOOL_CALL'));
    assert.ok(types.includes('AGENT_TOOL_RESULT'));
    assert.ok(types.includes('AGENT_CODE_OUTPUT'));

    const entries = buildAgentActivityEntries({
      agentId: 'lead',
      tasks: snapshot.tasks,
      events: snapshot.events,
      messages: snapshot.messages,
      evidence: snapshot.evidence,
      approvals: snapshot.approvals,
      pendingClientTools: [
        {
          requestId: 'req_live_1',
          nonce: 'a'.repeat(32),
          runId: created.run.id,
          taskId: snapshot.tasks[0]!.taskId,
          agentId: 'lead',
          ownerId: 'tester_1',
          toolName: 'search_code',
          arguments: { query: 'https://' },
          createdAt: new Date().toISOString(),
          expiresAtMs: Date.now() + 60_000,
        },
      ],
    });

    // Live executing tool should be pinned at the bottom of the feed
    assert.equal(entries[entries.length - 1]?.kind, 'live_tool');
    assert.equal(entries[entries.length - 1]?.isLive, true);

    // Secrets must be redacted in every rendered code snippet
    const joined = entries.map((e) => `${e.title}\n${e.code ?? ''}`).join('\n');
    assert.equal(joined.includes('AIzaSySecretKeyValue123456789012345'), false);
    assert.equal(joined.includes('ghp_123456789012345678901234'), false);
    assert.equal(joined.includes('plain-secret'), false);

    // Filters separate code/tools, thinking, and messages cleanly
    const codeTools = filterAgentActivityEntries(entries, 'code_tools');
    assert.ok(codeTools.some((e) => e.kind === 'tool_call'));
    assert.ok(codeTools.some((e) => e.kind === 'tool_result'));
    assert.ok(codeTools.some((e) => e.kind === 'code_output'));
    assert.ok(codeTools.every((e) => e.kind !== 'thought'));

    const thinking = filterAgentActivityEntries(entries, 'thinking');
    assert.ok(thinking.some((e) => e.kind === 'thought'));

    const messagesOnly = filterAgentActivityEntries(entries, 'messages');
    assert.ok(messagesOnly.some((e) => e.kind === 'message'));

    // Uninvolved agent stays completely isolated
    const researchEntries = buildAgentActivityEntries({
      agentId: 'research',
      tasks: snapshot.tasks,
      events: snapshot.events,
      messages: snapshot.messages,
      evidence: snapshot.evidence,
    });
    assert.equal(researchEntries.length, 0);

    // Live preview line prioritizes active tool call
    const livePreview = getAgentLivePreviewLine({
      agentId: 'lead',
      tasks: snapshot.tasks,
      events: snapshot.events,
      pendingClientTools: [
        {
          requestId: 'req_live_1',
          nonce: 'a'.repeat(32),
          runId: created.run.id,
          taskId: snapshot.tasks[0]!.taskId,
          agentId: 'lead',
          ownerId: 'tester_1',
          toolName: 'search_code',
          arguments: { query: 'https://' },
          createdAt: new Date().toISOString(),
          expiresAtMs: Date.now() + 60_000,
        },
      ],
    });
    assert.match(livePreview, /search_code\(\)/);
  });

  it('keeps AgentLiveInspectorDrawer safe, free of restricted browser APIs, and vertically scrollable', () => {
    const src = fs.readFileSync('src/components/ai/AgentLiveInspectorDrawer.tsx', 'utf8');
    assert.equal(
      /dangerouslySetInnerHTML|window\.alert|window\.open|localStorage\.setItem|sessionStorage\.setItem/.test(
        src,
      ),
      false,
    );
    assert.match(src, /overscroll-contain/);
    assert.match(src, /touch-pan-y/);
    assert.match(src, /shrink-0 rounded-xl border overflow-hidden/);
    assert.equal(src.includes('max-h-[340px] overflow-y-auto'), false);
  });
});

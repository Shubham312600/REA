import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  MAX_AGENT_TOOL_ROUNDS,
  REA_AGENT_TOOL_DECLARATIONS,
  REA_AI_MODEL,
  REA_AI_SYSTEM_INSTRUCTION,
  isEditToolName,
  isValidThinkingLevel,
  redactPotentialSecrets,
  truncateToolText,
} from '../features/ai/reaAgentTools';
import {
  extractThoughtTexts,
  getStoredAiBackendUrl,
  normalizeAiApiBaseUrl,
  parseAiJsonResponse,
  resolveAiApiUrl,
  setStoredAiBackendUrl,
} from '../features/ai/reaAgentClient';
import { executeReaTool } from '../features/ai/reaToolExecutor';
import {
  LEGACY_AI_CHAT_STORAGE_KEY,
  clearAllAiChatSessions,
  countSessionToolCalls,
  deleteAiChatSession,
  deriveSessionTitle,
  filterAiChatSessions,
  loadAiChatSessions,
  renameAiChatSession,
  upsertAiChatSession,
} from '../features/ai/aiChatHistoryStore';

function collectClientFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectClientFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith('.test.ts') && !entry.endsWith('.test.tsx')) {
      out.push(full);
    }
  }
  return out;
}

describe('REA AI Agent (Gemini 3.5 Flash-Lite)', () => {
  it('uses gemini-3.5-flash-lite with valid unique lowercase JSON Schema tool declarations', () => {
    assert.equal(REA_AI_MODEL, 'gemini-3.5-flash-lite');
    assert.ok(REA_AI_SYSTEM_INSTRUCTION.length > 100);
    assert.ok(MAX_AGENT_TOOL_ROUNDS >= 20);
    assert.ok(REA_AGENT_TOOL_DECLARATIONS.length >= 30);

    const names = new Set<string>();
    const allowedPropTypes = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object']);

    for (const tool of REA_AGENT_TOOL_DECLARATIONS) {
      assert.equal(tool.type, 'function');
      assert.ok(tool.name.length > 0 && !names.has(tool.name), `Duplicate/empty tool: ${tool.name}`);
      names.add(tool.name);
      assert.ok(tool.description.length >= 20, `Short description on ${tool.name}`);
      assert.equal(tool.parameters.type, 'object');
      for (const [propName, rawSpec] of Object.entries(tool.parameters.properties)) {
        const spec = rawSpec as { type?: string };
        assert.ok(
          spec.type && allowedPropTypes.has(spec.type),
          `Invalid JSON schema type "${String(spec.type)}" for ${tool.name}.${propName}`,
        );
      }
    }

    for (const requiredTool of [
      'select_project',
      'run_artifact_extraction',
      'run_decompilation',
      'sync_live_update_preview',
      'run_rebuild_preflight',
      'run_self_diagnostics',
      'list_jobs_and_activity',
    ]) {
      assert.ok(names.has(requiredTool), `Missing autonomous tool: ${requiredTool}`);
    }
  });

  it('prevents mid-turn screen redirects by returning shortcuts or deferred routes', async () => {
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /NEVER redirect the user away/i);

    let immediateNavCalls = 0;
    const baseCtx = {
      projects: [],
      selectedProjectId: null,
      logs: [],
      navigate: () => {
        immediateNavCalls += 1;
      },
      selectProject: () => {},
      recordActivity: () => {},
      appendLog: () => null,
      showSnackbar: () => {},
    };

    const suggestion = await executeReaTool(baseCtx, 'navigate_app_screen', { screen: 'diagnostics' });
    assert.equal(suggestion.ok, true);
    assert.equal(immediateNavCalls, 0);
    assert.equal(suggestion.deferredRoute, undefined);
    assert.equal(suggestion.mutated?.kind, 'NAVIGATE_SUGGESTION');
    assert.deepEqual(suggestion.mutated?.route, { name: 'diagnostics' });

    const explicit = await executeReaTool(baseCtx, 'navigate_app_screen', {
      screen: 'settings',
      openImmediately: true,
    });
    assert.equal(explicit.ok, true);
    assert.equal(immediateNavCalls, 0);
    assert.deepEqual(explicit.deferredRoute, { name: 'settings' });
    assert.equal(explicit.mutated?.kind, 'NAVIGATE');
  });

  it('classifies edit tools, thinking levels, thought extraction, truncation, and redaction safely', () => {
    assert.equal(isEditToolName('write_working_copy_file'), true);
    assert.equal(isEditToolName('patch_working_copy_file'), true);
    assert.equal(isEditToolName('restore_working_copy_revision'), true);
    assert.equal(isEditToolName('search_code'), false);
    assert.equal(isEditToolName('read_class_code'), false);

    assert.equal(isValidThinkingLevel('minimal'), true);
    assert.equal(isValidThinkingLevel('low'), true);
    assert.equal(isValidThinkingLevel('medium'), true);
    assert.equal(isValidThinkingLevel('high'), true);
    assert.equal(isValidThinkingLevel('xhigh'), false);
    assert.equal(isValidThinkingLevel(''), false);

    const thoughts = extractThoughtTexts([
      {
        type: 'thought',
        summary: [
          { type: 'text', text: 'Inspecting manifest first. ' },
          { type: 'image', text: undefined },
          { type: 'text', text: 'Checking permissions.' },
        ],
      },
      { type: 'model_output', content: [{ type: 'text', text: 'Ignored here' }] },
    ]);
    assert.deepEqual(thoughts, ['Inspecting manifest first. Checking permissions.']);

    const redacted = redactPotentialSecrets(
      'key=AIzaSyDummyKey12345678901234567890 Authorization: Bearer abcdef123456789 token=supersecret123',
    );
    assert.equal(redacted.includes('AIzaSyDummyKey'), false);
    assert.equal(redacted.includes('abcdef123456789'), false);
    assert.equal(redacted.includes('supersecret123'), false);

    const capped = truncateToolText('a'.repeat(200), 50);
    assert.equal(capped.truncated, true);
    assert.match(capped.text, /truncated 150 chars/);
  });

  it('keeps @google/genai strictly server-side and wires bottom-right nav to AI page', () => {
    const serverSrc = readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /from '@google\/genai'/);
    assert.match(serverSrc, /'User-Agent': 'aistudio-build'/);
    assert.match(serverSrc, /ai\.interactions\.create/);
    assert.match(serverSrc, /store:\s*false/);
    assert.match(serverSrc, /tools:\s*REA_AGENT_TOOL_DECLARATIONS/);

    const envExample = readFileSync('.env.example', 'utf8');
    assert.match(envExample, /^GEMINI_API_KEY=\s*$/m);

    const clientFiles = collectClientFiles('src');
    for (const file of clientFiles) {
      const content = readFileSync(file, 'utf8');
      assert.equal(
        content.includes('@google/genai'),
        false,
        `Client file must not import @google/genai: ${file}`,
      );
      assert.equal(
        content.includes('GEMINI_API_KEY'),
        false,
        `Client file must not reference GEMINI_API_KEY: ${file}`,
      );
    }

    const appSrc = readFileSync('src/App.tsx', 'utf8');
    assert.match(appSrc, /\{ id: 'ai', label: 'AI', icon: Sparkles \}/);
    assert.equal(appSrc.includes("{ id: 'settings', label: 'Settings'"), false);
    assert.match(appSrc, /aria-current=\{route\.name === 'settings'/);
  });

  it('persists, migrates, redacts, searches, renames, and deletes local AI chat history', () => {
    const map = new Map<string, string>();
    const memStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };

    // Legacy single-chat migration
    memStorage.setItem(
      LEGACY_AI_CHAT_STORAGE_KEY,
      JSON.stringify([
        {
          id: 'm1',
          role: 'user',
          text: 'Inspect manifest for token=supersecretvalue99',
          timestampEpochMs: 1000,
        },
        {
          id: 'm2',
          role: 'assistant',
          text: 'Done inspecting.',
          toolCalls: [{ id: 't1', name: 'read_manifest', arguments: {}, status: 'done', result: { big: 'blob' } }],
          timestampEpochMs: 2000,
        },
      ]),
    );

    const migrated = loadAiChatSessions(memStorage);
    assert.equal(migrated.length, 1);
    assert.equal(memStorage.getItem(LEGACY_AI_CHAT_STORAGE_KEY), null);
    assert.equal(migrated[0].messages[0].text.includes('supersecretvalue99'), false);
    assert.equal(migrated[0].messages[1].toolCalls?.[0].result, undefined);
    assert.equal(countSessionToolCalls(migrated[0]), 1);

    // Upsert second chat & verify ordering
    const afterUpsert = upsertAiChatSession(
      {
        id: 'chat_2',
        title: deriveSessionTitle('Find hardcoded URLs inside MovieBox APK'),
        projectId: 'proj_1',
        projectName: 'MovieBox.apk',
        thinkingLevel: 'high',
        messages: [{ id: 'u1', role: 'user', text: 'Find hardcoded URLs', timestampEpochMs: 5000 }],
        priorSteps: [{ type: 'user_input', content: [{ type: 'text', text: 'api_key=abc123456789' }] }],
        createdAtEpochMs: 5000,
        updatedAtEpochMs: 5000,
      },
      memStorage,
    );
    assert.equal(afterUpsert.length, 2);
    assert.equal(afterUpsert[0].id, 'chat_2');
    assert.equal(JSON.stringify(afterUpsert[0].priorSteps).includes('abc123456789'), false);

    // Search & filter
    assert.equal(filterAiChatSessions(afterUpsert, 'moviebox').length, 1);
    assert.equal(filterAiChatSessions(afterUpsert, '', 'proj_1').length, 1);

    // Rename & delete
    const renamed = renameAiChatSession('chat_2', 'MovieBox URL Audit', memStorage);
    assert.equal(renamed.find((s) => s.id === 'chat_2')?.title, 'MovieBox URL Audit');

    const afterDelete = deleteAiChatSession('chat_2', memStorage);
    assert.equal(afterDelete.length, 1);

    clearAllAiChatSessions(memStorage);
    assert.equal(loadAiChatSessions(memStorage).length, 0);
  });

  it('validates Render backend base URLs and enforces CORS/rate-limit safeguards', () => {
    assert.equal(resolveAiApiUrl('/api/ai/step', ''), '/api/ai/step');
    assert.equal(
      resolveAiApiUrl('/api/ai/step', 'https://apk-inspector-rea-backend.onrender.com/'),
      'https://apk-inspector-rea-backend.onrender.com/api/ai/step',
    );
    assert.equal(
      resolveAiApiUrl('api/ai/health', 'http://localhost:3000'),
      'http://localhost:3000/api/ai/health',
    );
    assert.equal(resolveAiApiUrl('/api/ai/step', 'http://evil.example.com'), '/api/ai/step');
    assert.equal(resolveAiApiUrl('/api/ai/step', 'javascript:alert(1)'), '/api/ai/step');

    const serverSrc = readFileSync('server.ts', 'utf8');
    assert.match(serverSrc, /trust proxy/);
    assert.match(serverSrc, /REA_ALLOWED_ORIGINS/);
    assert.equal(serverSrc.includes("Access-Control-Allow-Origin', '*'"), false);
    assert.match(serverSrc, /RATE_LIMITED/);

    const renderYaml = readFileSync('render.yaml', 'utf8');
    assert.match(renderYaml, /buildCommand:\s*bun install --frozen-lockfile && bun run build/);
    assert.match(renderYaml, /startCommand:\s*bun run start/);
    assert.match(renderYaml, /key:\s*NODE_ENV\s*\n\s*value:\s*production/);
    assert.match(renderYaml, /healthCheckPath:\s*\/api\/ai\/ready/);
    assert.match(renderYaml, /key:\s*REA_REQUIRE_DURABLE_STORE/);
    assert.match(renderYaml, /key:\s*GEMINI_API_KEY/);
    assert.match(renderYaml, /sync:\s*false/);

    const viteEnv = readFileSync('src/vite-env.d.ts', 'utf8');
    assert.match(viteEnv, /\/\/\/\s*<reference types="vite\/client"\s*\/>/);

    // HTML SPA fallback (common in Capacitor Android WebView when VITE_AI_API_BASE_URL is unset)
    const htmlFallback = parseAiJsonResponse(
      '<!doctype html><html><body>App</body></html>',
      'text/html; charset=utf-8',
      '/api/ai/health',
    );
    assert.equal(htmlFallback.ok, false);
    assert.equal(htmlFallback.isHtmlFallback, true);
    assert.match(htmlFallback.error ?? '', /No AI backend API found/);

    const validJson = parseAiJsonResponse<{ ok: boolean; toolCount: number }>(
      '{"ok":true,"toolCount":31}',
      'application/json',
      'https://apk-inspector-rea-backend.onrender.com/api/ai/health',
    );
    assert.equal(validJson.ok, true);
    assert.equal(validJson.data?.toolCount, 31);

    // Strict backend URL validation & storage
    assert.equal(normalizeAiApiBaseUrl('https://user:pass@evil.example'), null);
    assert.equal(normalizeAiApiBaseUrl('https://ok.onrender.com/?q=1'), null);
    assert.equal(normalizeAiApiBaseUrl('http://remote.example.com'), null);
    assert.equal(
      normalizeAiApiBaseUrl('https://ok.onrender.com///'),
      'https://ok.onrender.com',
    );
    const store = new Map<string, string>();
    const mem = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    assert.equal(
      setStoredAiBackendUrl('https://ok.onrender.com/', mem),
      'https://ok.onrender.com',
    );
    assert.equal(getStoredAiBackendUrl(mem), 'https://ok.onrender.com');
    assert.throws(() => setStoredAiBackendUrl('http://insecure.example.com', mem));
    setStoredAiBackendUrl(null, mem);
    assert.equal(getStoredAiBackendUrl(mem), null);
  });
});

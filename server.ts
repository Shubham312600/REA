import express from 'express';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  REA_AGENT_TOOL_DECLARATIONS,
  REA_AI_MODEL,
  REA_AI_SYSTEM_INSTRUCTION,
  isValidThinkingLevel,
  redactPotentialSecrets,
  type ReaAiThinkingLevel,
} from './src/features/ai/reaAgentTools.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const MAX_INPUT_STEPS = 80;
const MAX_CONTEXT_CHARS = 2500;

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function classifyGeminiError(err: unknown): { status: number; code: string; message: string } {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const safeMsg = redactPotentialSecrets(raw);
  const statusMatch = /\b(400|401|403|404|429|500|502|503|504)\b/.exec(safeMsg);
  const numericStatus =
    typeof err === 'object' && err !== null && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : statusMatch
        ? Number(statusMatch[1])
        : 500;

  if (numericStatus === 403 || /PERMISSION_DENIED/i.test(safeMsg)) {
    return {
      status: 403,
      code: 'PERMISSION_DENIED',
      message: 'Gemini API access was denied. Check GEMINI_API_KEY in AI Studio Settings > Secrets.',
    };
  }
  if (numericStatus === 400 && /API_KEY_INVALID|invalid api key/i.test(safeMsg)) {
    return {
      status: 400,
      code: 'API_KEY_INVALID',
      message: 'The configured GEMINI_API_KEY appears invalid. Verify it in AI Studio Settings > Secrets.',
    };
  }
  if (numericStatus === 429 || /RESOURCE_EXHAUSTED/i.test(safeMsg)) {
    return {
      status: 429,
      code: 'RESOURCE_EXHAUSTED',
      message: 'Gemini API rate or quota limit reached. Wait a moment or check your billing tier in AI Studio Settings > Secrets.',
    };
  }
  if (numericStatus === 404 || /NOT_FOUND/i.test(safeMsg)) {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      message: `Model "${REA_AI_MODEL}" was not found by the Gemini API endpoint.`,
    };
  }
  return {
    status: numericStatus >= 400 && numericStatus < 600 ? numericStatus : 500,
    code: 'GEMINI_UPSTREAM_ERROR',
    message: safeMsg.slice(0, 420) || 'Gemini API request failed.',
  };
}

function isRetryableError(err: unknown): boolean {
  const info = classifyGeminiError(err);
  return info.status === 502 || info.status === 503 || info.status === 504;
}

async function runInteractionWithRetry(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI['interactions']['create']>[0],
) {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await ai.interactions.create(params);
    } catch (err) {
      lastErr = err;
      if (attempt === 0 && isRetryableError(err)) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function extractCombinedOutputText(steps: unknown[] | undefined, fallback?: string): string {
  if (typeof fallback === 'string' && fallback.length > 0) return fallback;
  if (!Array.isArray(steps)) return '';
  const chunks: string[] = [];
  for (const step of steps) {
    if (
      typeof step === 'object' &&
      step !== null &&
      (step as { type?: string }).type === 'model_output'
    ) {
      const content = (step as { content?: Array<{ type?: string; text?: string }> }).content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block && block.type === 'text' && typeof block.text === 'string') {
            chunks.push(block.text);
          }
        }
      }
    }
  }
  return chunks.join('');
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/ai/health', (_req, res) => {
    const configured = Boolean(process.env.GEMINI_API_KEY?.trim());
    res.json({
      ok: true,
      configured,
      model: REA_AI_MODEL,
      toolCount: REA_AGENT_TOOL_DECLARATIONS.length,
    });
  });

  app.post('/api/ai/step', async (req, res) => {
    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        ok: false,
        code: 'AI_NOT_CONFIGURED',
        message: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in AI Studio Settings > Secrets.',
      });
      return;
    }

    const body = (req.body ?? {}) as {
      input?: unknown;
      thinkingLevel?: unknown;
      activeProjectContext?: unknown;
    };

    const rawInput = body.input;
    const validStringInput = typeof rawInput === 'string' && rawInput.trim().length > 0;
    const validArrayInput =
      Array.isArray(rawInput) && rawInput.length > 0 && rawInput.length <= MAX_INPUT_STEPS;

    if (!validStringInput && !validArrayInput) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_INPUT',
        message: 'Request must include a non-empty input string or bounded step array.',
      });
      return;
    }

    const thinkingLevel: ReaAiThinkingLevel = isValidThinkingLevel(body.thinkingLevel)
      ? body.thinkingLevel
      : 'medium';

    const contextText =
      typeof body.activeProjectContext === 'string' && body.activeProjectContext.trim().length > 0
        ? redactPotentialSecrets(body.activeProjectContext.trim()).slice(0, MAX_CONTEXT_CHARS)
        : '';

    const systemInstruction = contextText
      ? `${REA_AI_SYSTEM_INSTRUCTION}\n\nActive workstation context:\n${contextText}`
      : REA_AI_SYSTEM_INSTRUCTION;

    try {
      const interaction = await runInteractionWithRetry(ai, {
        model: REA_AI_MODEL,
        input: rawInput as Parameters<GoogleGenAI['interactions']['create']>[0]['input'],
        system_instruction: systemInstruction,
        tools: REA_AGENT_TOOL_DECLARATIONS as Parameters<
          GoogleGenAI['interactions']['create']
        >[0]['tools'],
        generation_config: {
          thinking_level: thinkingLevel,
        },
        store: false,
      });

      const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
      const outputText = extractCombinedOutputText(steps, interaction.output_text);

      res.json({
        ok: true,
        id: interaction.id,
        status: interaction.status,
        model: REA_AI_MODEL,
        steps,
        output_text: outputText,
      });
    } catch (err) {
      const info = classifyGeminiError(err);
      res.status(info.status).json({
        ok: false,
        code: info.code,
        message: info.message,
      });
    }
  });

  // Catch-all for unknown /api routes so they return JSON instead of HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'API route not found.' });
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get(/.*/, (_req, res) => {
      res.sendFile(join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`REA server listening on http://0.0.0.0:${PORT} (model=${REA_AI_MODEL})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start REA server:', err);
  process.exit(1);
});

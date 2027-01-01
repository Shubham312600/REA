export interface StreamedInteractionResult {
  id?: string;
  status?: string;
  model: string;
  steps: Array<Record<string, unknown>>;
  output_text: string;
}

export interface StreamEventEmitter {
  (event: string, data: unknown): void;
}

export interface StreamRelayOptions {
  model: string;
  emit: StreamEventEmitter;
  isClosed: () => boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface RawStreamEvent {
  event_type?: string;
  index?: number;
  step?: Record<string, unknown>;
  delta?: Record<string, unknown>;
  interaction?: Record<string, unknown>;
  interaction_id?: string;
  status?: string;
  error?: { message?: string; code?: string | number };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  try {
    return structuredClone(value);
  } catch {
    return { ...value };
  }
}

function extractStepText(step: Record<string, unknown>): string {
  if (step['type'] !== 'model_output') return '';
  const content = step['content'];
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const block of content) {
    const obj = asObject(block);
    if (obj && obj['type'] === 'text' && typeof obj['text'] === 'string') {
      text += obj['text'];
    }
  }
  return text;
}

export function extractCombinedOutputText(
  steps: unknown[] | undefined,
  fallback?: string,
): string {
  if (typeof fallback === 'string' && fallback.length > 0) return fallback;
  if (!Array.isArray(steps)) return '';
  const chunks: string[] = [];
  for (const raw of steps) {
    const step = asObject(raw);
    if (!step) continue;
    const text = extractStepText(step);
    if (text) chunks.push(text);
  }
  return chunks.join('');
}

async function closeIterator(iterator: AsyncIterator<unknown> | null): Promise<void> {
  if (!iterator || typeof iterator.return !== 'function') return;
  try {
    await iterator.return();
  } catch {
    // Ignore close errors on aborted/expired upstream streams
  }
}

/**
 * Relays real Gemini Interactions API SSE events (`interaction.created`, `step.start`,
 * `step.delta`, `step.stop`, `interaction.status_update`, `interaction.completed`, `error`)
 * into downstream SSE events while assembling the full replayable `steps` array.
 */
export async function relayGeminiInteractionStream(
  streamIterable: AsyncIterable<unknown>,
  opts: StreamRelayOptions,
): Promise<StreamedInteractionResult> {
  const { emit, isClosed, signal } = opts;
  const timeoutMs = opts.timeoutMs ?? 55_000;

  let id: string | undefined;
  let status: string | undefined;
  let model = opts.model;
  let metaEmitted = false;
  let outputText = '';
  let completedSteps: Array<Record<string, unknown>> | null = null;
  let completedOutputText: string | undefined;

  const stepsByIndex = new Map<number, Record<string, unknown>>();
  const argBuffers = new Map<number, string>();
  const emittedStepText = new Map<number, string>();

  const ensureMeta = () => {
    if (metaEmitted || isClosed()) return;
    metaEmitted = true;
    emit('meta', { id, status, model });
  };

  const iterator = streamIterable[Symbol.asyncIterator]();
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let aborted = false;

  const onAbort = () => {
    aborted = true;
    void closeIterator(iterator);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const nextWithTimeout = async (): Promise<IteratorResult<unknown>> => {
    const remaining = timeoutMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      const timeoutErr = new Error(
        `Gemini upstream timed out after ${Math.round(timeoutMs / 1000)}s.`,
      );
      (timeoutErr as { status?: number }).status = 504;
      throw timeoutErr;
    }
    try {
      return await Promise.race([
        iterator.next(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const timeoutErr = new Error(
              `Gemini upstream timed out after ${Math.round(timeoutMs / 1000)}s.`,
            );
            (timeoutErr as { status?: number }).status = 504;
            reject(timeoutErr);
          }, remaining);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    }
  };

  try {
    while (!aborted && !isClosed()) {
      const next = await nextWithTimeout();
      if (next.done || aborted || isClosed()) break;

      const event = asObject(next.value) as RawStreamEvent | null;
      if (!event || typeof event.event_type !== 'string') continue;

      switch (event.event_type) {
        case 'interaction.created': {
          const inter = asObject(event.interaction);
          if (inter) {
            if (typeof inter['id'] === 'string') id = inter['id'];
            if (typeof inter['status'] === 'string') status = inter['status'];
            if (typeof inter['model'] === 'string') model = inter['model'];
          }
          ensureMeta();
          break;
        }

        case 'interaction.status_update': {
          if (typeof event.interaction_id === 'string') id = event.interaction_id;
          if (typeof event.status === 'string') status = event.status;
          ensureMeta();
          break;
        }

        case 'step.start': {
          const idx = typeof event.index === 'number' ? event.index : stepsByIndex.size;
          const stepObj = asObject(event.step);
          if (stepObj) {
            const cloned = cloneRecord(stepObj);
            stepsByIndex.set(idx, cloned);
            const initialText = extractStepText(cloned);
            if (initialText) {
              ensureMeta();
              emittedStepText.set(idx, initialText);
              outputText += initialText;
              emit('delta', { text: initialText, index: idx });
            }
          }
          break;
        }

        case 'step.delta': {
          const idx = typeof event.index === 'number' ? event.index : stepsByIndex.size;
          const delta = asObject(event.delta);
          if (!delta) break;
          const deltaType = delta['type'];

          if (deltaType === 'text' && typeof delta['text'] === 'string' && delta['text'].length > 0) {
            ensureMeta();
            const chunk = delta['text'];
            let step = stepsByIndex.get(idx);
            if (!step) {
              step = { type: 'model_output', content: [] };
              stepsByIndex.set(idx, step);
            }
            const content = Array.isArray(step['content'])
              ? (step['content'] as Array<Record<string, unknown>>)
              : [];
            const lastBlock = content[content.length - 1];
            if (lastBlock && lastBlock['type'] === 'text' && typeof lastBlock['text'] === 'string') {
              lastBlock['text'] = `${lastBlock['text']}${chunk}`;
            } else {
              content.push({ type: 'text', text: chunk });
            }
            step['content'] = content;

            emittedStepText.set(idx, `${emittedStepText.get(idx) ?? ''}${chunk}`);
            outputText += chunk;
            emit('delta', { text: chunk, index: idx });
          } else if (deltaType === 'thought_signature' && typeof delta['signature'] === 'string') {
            let step = stepsByIndex.get(idx);
            if (!step) {
              step = { type: 'thought' };
              stepsByIndex.set(idx, step);
            }
            step['signature'] = delta['signature'];
          } else if (deltaType === 'thought_summary' && delta['content']) {
            let step = stepsByIndex.get(idx);
            if (!step) {
              step = { type: 'thought', summary: [] };
              stepsByIndex.set(idx, step);
            }
            const summary = Array.isArray(step['summary']) ? [...step['summary']] : [];
            summary.push(delta['content']);
            step['summary'] = summary;
          } else if (deltaType === 'arguments_delta' && typeof delta['arguments'] === 'string') {
            argBuffers.set(idx, `${argBuffers.get(idx) ?? ''}${delta['arguments']}`);
          }
          break;
        }

        case 'step.stop': {
          const idx = typeof event.index === 'number' ? event.index : -1;
          const step = idx >= 0 ? stepsByIndex.get(idx) : undefined;
          const bufferedArgs = idx >= 0 ? argBuffers.get(idx) : undefined;
          if (step && typeof bufferedArgs === 'string' && bufferedArgs.length > 0) {
            try {
              const parsed = JSON.parse(bufferedArgs) as unknown;
              if (asObject(parsed)) {
                step['arguments'] = parsed;
              }
            } catch {
              // Keep whatever arguments object step.start supplied if partial JSON failed to parse
            }
            argBuffers.delete(idx);
          }
          if (step && !isClosed()) {
            ensureMeta();
            emit('step', { index: idx, step });
          }
          break;
        }

        case 'interaction.completed': {
          const inter = asObject(event.interaction);
          if (inter) {
            if (typeof inter['id'] === 'string') id = inter['id'];
            if (typeof inter['status'] === 'string') status = inter['status'];
            if (typeof inter['model'] === 'string') model = inter['model'];
            const rawSteps = inter['steps'];
            if (Array.isArray(rawSteps) && rawSteps.length > 0) {
              completedSteps = rawSteps.filter((s): s is Record<string, unknown> => Boolean(asObject(s)));
            }
            if (typeof inter['output_text'] === 'string' && inter['output_text'].length > 0) {
              completedOutputText = inter['output_text'];
            }
          }
          ensureMeta();
          break;
        }

        case 'error': {
          const msg =
            event.error?.message && event.error.message.trim().length > 0
              ? event.error.message.trim()
              : 'Gemini streaming interaction failed.';
          const err = new Error(msg);
          const code = event.error?.code;
          if (typeof code === 'number' && code >= 400 && code < 600) {
            (err as { status?: number }).status = code;
          }
          throw err;
        }

        default:
          break;
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (timer) clearTimeout(timer);
    if (aborted || isClosed()) {
      await closeIterator(iterator);
    }
  }

  ensureMeta();

  const accumulatedSteps = Array.from(stepsByIndex.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, step]) => step);
  const steps = completedSteps ?? accumulatedSteps;
  const finalOutputText =
    outputText.length > 0 ? outputText : extractCombinedOutputText(steps, completedOutputText);

  return {
    id,
    status,
    model,
    steps,
    output_text: finalOutputText,
  };
}

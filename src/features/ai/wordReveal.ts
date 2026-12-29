export interface SseEvent {
  event: string;
  data: string;
}

export const MAX_REVEAL_CHARS = 24_000;
export const MAX_REVEAL_TOKENS = 3_000;

export interface ShouldAnimateRevealParams {
  messageId: string;
  role: string;
  text: string;
  activeRevealId: string | null;
  completedIds: Set<string>;
  prefersReducedMotion?: boolean;
}

/**
 * Splits text into natural word/whitespace chunks so word-by-word reveal
 * preserves exact original spacing, newlines, and Markdown tokens.
 */
export function splitRevealTokens(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/(\S+\s*|\s+)/g);
  return matches ?? [text];
}

/**
 * Computes how many tokens to advance on the next animation tick.
 * Keeps normal replies crisp and word-by-word while gently accelerating
 * very long responses so users aren't stuck waiting > ~3.5 seconds.
 */
export function computeWordRevealStep(
  totalTokens: number,
  revealedTokens: number,
  baseChunkSize = 1,
): number {
  const safeTotal = Math.max(0, Math.floor(totalTokens));
  const safeRevealed = Math.max(0, Math.floor(revealedTokens));
  if (safeRevealed >= safeTotal) return 0;
  const remaining = safeTotal - safeRevealed;
  const base = Math.max(1, Math.floor(baseChunkSize));
  if (safeTotal <= 60) return Math.min(remaining, base);
  if (safeTotal <= 160) return Math.min(remaining, Math.max(base, 2));
  if (safeTotal <= 360) return Math.min(remaining, Math.max(base, 4));
  // Cap huge responses to finish in roughly ~40 frames (~2.0-2.4s) to prevent mobile WebView jank/OOM
  const adaptive = Math.ceil(safeTotal / 40);
  return Math.min(remaining, Math.max(base, adaptive));
}

/**
 * Closes any currently unclosed triple-backtick code fence while text is
 * actively revealing/streaming so SafeMarkdownView renders code blocks cleanly
 * instead of flashing raw backticks.
 */
export function ensureClosedMarkdownFences(partialMarkdown: string): string {
  if (!partialMarkdown) return '';
  const lines = partialMarkdown.split(/\r?\n/);
  let inFence = false;
  for (const line of lines) {
    if (!inFence) {
      if (/^```[A-Za-z0-9_+-]*\s*$/.test(line)) {
        inFence = true;
      }
    } else if (/^```\s*$/.test(line)) {
      inFence = false;
    }
  }
  if (!inFence) return partialMarkdown;
  const needsNewline = !partialMarkdown.endsWith('\n');
  return `${partialMarkdown}${needsNewline ? '\n' : ''}\`\`\``;
}

/**
 * Decides whether an assistant message should animate word-by-word.
 * Historical messages and reduced-motion users always render immediately.
 */
export function shouldAnimateMessageReveal(params: ShouldAnimateRevealParams): boolean {
  if (params.prefersReducedMotion) return false;
  if (params.role !== 'assistant') return false;
  if (!params.text || !params.text.trim()) return false;
  if (params.text.length > MAX_REVEAL_CHARS) return false;
  if (params.completedIds.has(params.messageId)) return false;
  if (params.activeRevealId && params.activeRevealId !== params.messageId) return false;
  return true;
}

/**
 * Returns the recommended tick delay in milliseconds balanced for smooth cadence
 * and low main-thread/GC pressure on mobile WebViews.
 */
export function getWordRevealDelayMs(totalTokens: number): number {
  if (totalTokens <= 30) return 48;
  if (totalTokens <= 90) return 42;
  if (totalTokens <= 240) return 38;
  return 50;
}

/**
 * Formats a single Server-Sent Event frame.
 */
export function formatSseEvent(event: string, data: unknown): string {
  const safeEvent = event.replace(/[\r\n]/g, '').trim() || 'message';
  const payload = typeof data === 'string' ? data : JSON.stringify(data);
  const dataLines = payload.split(/\r?\n/).map((line) => `data: ${line}`);
  return `event: ${safeEvent}\n${dataLines.join('\n')}\n\n`;
}

/**
 * Parses complete SSE event frames from a streaming text buffer and returns
 * any trailing incomplete chunk as `rest`.
 */
export function parseSseChunk(buffer: string): { events: SseEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const rest = parts.pop() ?? '';
  const events: SseEvent[] = [];

  for (const rawBlock of parts) {
    if (!rawBlock.trim()) continue;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of rawBlock.split('\n')) {
      if (line.startsWith(':')) continue; // comment/keepalive
      if (line.startsWith('event:')) {
        event = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^ /, ''));
      }
    }
    if (dataLines.length > 0) {
      events.push({ event, data: dataLines.join('\n') });
    }
  }

  return { events, rest };
}

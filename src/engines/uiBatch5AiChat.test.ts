import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  computeWordRevealStep,
  ensureClosedMarkdownFences,
  formatSseEvent,
  getWordRevealDelayMs,
  parseSseChunk,
  shouldAnimateMessageReveal,
  splitRevealTokens,
} from '../features/ai/wordReveal';

describe('UI Batch 5: AI Chat word-by-word reveal & SSE helpers', () => {
  it('splits text into word tokens preserving exact spacing and newlines', () => {
    const sample = 'Hello  world!\n```ts\nconst x = 1;\n```\nDone.';
    const tokens = splitRevealTokens(sample);
    assert.ok(tokens.length >= 6);
    assert.equal(tokens.join(''), sample);
    assert.deepEqual(splitRevealTokens(''), []);
  });

  it('computes adaptive word-reveal steps that stay snappy on long replies', () => {
    assert.equal(computeWordRevealStep(20, 0), 1);
    assert.equal(computeWordRevealStep(20, 20), 0);
    assert.equal(computeWordRevealStep(120, 10), 2);
    assert.equal(computeWordRevealStep(280, 10), 4);
    const largeStep = computeWordRevealStep(900, 0);
    assert.ok(largeStep >= 10, `expected adaptive step >= 10, got ${largeStep}`);
    assert.equal(computeWordRevealStep(10, 9, 5), 1);
  });

  it('closes unclosed triple-backtick code fences cleanly during streaming', () => {
    assert.equal(ensureClosedMarkdownFences(''), '');
    assert.equal(ensureClosedMarkdownFences('plain **bold** text'), 'plain **bold** text');
    assert.equal(
      ensureClosedMarkdownFences('```smali\nconst-string v0, "hi"'),
      '```smali\nconst-string v0, "hi"\n```',
    );
    assert.equal(
      ensureClosedMarkdownFences('```json\n{"ok":true}\n'),
      '```json\n{"ok":true}\n```',
    );
    const alreadyClosed = '```js\nconst a = 1;\n```\nAfter.';
    assert.equal(ensureClosedMarkdownFences(alreadyClosed), alreadyClosed);
  });

  it('animates only newly arrived assistant messages and respects reduced motion', () => {
    const completed = new Set(['old-1']);
    assert.equal(
      shouldAnimateMessageReveal({
        messageId: 'new-1',
        role: 'assistant',
        text: 'Hello there',
        activeRevealId: null,
        completedIds: completed,
      }),
      true,
    );
    assert.equal(
      shouldAnimateMessageReveal({
        messageId: 'old-1',
        role: 'assistant',
        text: 'Historical reply',
        activeRevealId: null,
        completedIds: completed,
      }),
      false,
    );
    assert.equal(
      shouldAnimateMessageReveal({
        messageId: 'u-1',
        role: 'user',
        text: 'Prompt',
        activeRevealId: null,
        completedIds: completed,
      }),
      false,
    );
    assert.equal(
      shouldAnimateMessageReveal({
        messageId: 'new-2',
        role: 'assistant',
        text: 'Hello there',
        activeRevealId: null,
        completedIds: completed,
        prefersReducedMotion: true,
      }),
      false,
    );
    assert.equal(
      shouldAnimateMessageReveal({
        messageId: 'new-3',
        role: 'assistant',
        text: 'Hello there',
        activeRevealId: 'new-1',
        completedIds: completed,
      }),
      false,
    );
  });

  it('chooses crisp cadence delays across response lengths', () => {
    assert.ok(getWordRevealDelayMs(15) >= getWordRevealDelayMs(60));
    assert.ok(getWordRevealDelayMs(60) >= getWordRevealDelayMs(200));
  });

  it('formats and parses SSE event chunks including multiline and partial trailing frames', () => {
    const frame1 = formatSseEvent('meta', { model: 'gemini-3.5-flash-lite' });
    const frame2 = formatSseEvent('delta', 'line1\nline2');
    const partial = 'event: delta\ndata: {"text":"hel';
    const parsed = parseSseChunk(frame1 + frame2 + partial);
    assert.equal(parsed.events.length, 2);
    assert.equal(parsed.events[0].event, 'meta');
    assert.deepEqual(JSON.parse(parsed.events[0].data), { model: 'gemini-3.5-flash-lite' });
    assert.equal(parsed.events[1].event, 'delta');
    assert.equal(parsed.events[1].data, 'line1\nline2');
    assert.equal(parsed.rest, partial);
  });

  it('preserves SafeMarkdownView streaming caret, AiScreen composer/drawers, and backward-compatible SSE route', () => {
    const markdown = fs.readFileSync('src/components/SafeMarkdownView.tsx', 'utf8');
    const aiScreen = fs.readFileSync('src/screens/AiScreen.tsx', 'utf8');
    const css = fs.readFileSync('src/index.css', 'utf8');
    const server = fs.readFileSync('server.ts', 'utf8');

    assert.match(markdown, /ensureClosedMarkdownFences/);
    assert.match(markdown, /rea-caret/);
    assert.match(markdown, /streaming\s*=\s*false/);

    assert.match(aiScreen, /SegmentedControl/);
    assert.match(aiScreen, /ariaLabel="AI workspace mode"/);
    assert.match(aiScreen, /aria-label="Show full response immediately"/);
    assert.match(aiScreen, /aria-label="Copy assistant response"/);
    assert.match(aiScreen, /rea-drawer-enter/);
    assert.match(aiScreen, /rea-bubble-enter/);
    assert.match(aiScreen, /markMessagesRevealed/);
    assert.doesNotMatch(aiScreen, /whitespace-nowrap overflow-hidden text-ellipsis/);

    assert.match(css, /\.rea-drawer-enter/);
    assert.match(css, /\.rea-bubble-enter/);

    assert.match(server, /app\.post\('\/api\/ai\/step'/);
    assert.match(server, /app\.post\('\/api\/ai\/step\/stream'/);
    assert.match(server, /text\/event-stream/);
  });

  it('guards against mobile WebView crashes during streaming reveal and nested inline markdown', () => {
    const oversized = 'word '.repeat(6_000);
    assert.equal(
      shouldAnimateMessageReveal({
        messageId: 'huge-1',
        role: 'assistant',
        text: oversized,
        activeRevealId: null,
        completedIds: new Set(),
      }),
      false,
    );
    const step = computeWordRevealStep(1200, 0);
    assert.ok(step >= 30, `expected <=40 frames for 1200 tokens, got step=${step}`);

    const markdown = fs.readFileSync('src/components/SafeMarkdownView.tsx', 'utf8');
    assert.match(markdown, /React\.memo/);
    assert.match(markdown, /SafeMarkdownErrorBoundary/);
    assert.match(markdown, /MAX_MARKDOWN_PARSE_CHARS/);
    assert.match(markdown, /renderInline\(token\.slice\(1, -1\), depth \+ 1\)/);

    const aiScreen = fs.readFileSync('src/screens/AiScreen.tsx', 'utf8');
    assert.match(aiScreen, /MAX_REVEAL_TOKENS/);
    assert.match(aiScreen, /requestAnimationFrame/);
    assert.match(aiScreen, /visibilitychange/);
    assert.match(aiScreen, /visibleText: prev\.visibleText \+ appended/);

    const teamChat = fs.readFileSync('src/components/ai/TeamLeadReportChat.tsx', 'utf8');
    assert.match(teamChat, /MAX_REVEAL_TOKENS/);
    assert.match(teamChat, /visibleText: prev\.visibleText \+ appended/);
  });
});

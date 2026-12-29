import React, { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { ensureClosedMarkdownFences } from '../features/ai/wordReveal';

const MAX_MARKDOWN_PARSE_CHARS = 80_000;
const MAX_INLINE_DEPTH = 2;

interface Block {
  kind: 'code' | 'heading' | 'list' | 'paragraph';
  lang?: string;
  level?: number;
  text?: string;
  items?: string[];
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = /^```([A-Za-z0-9_+-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] || 'text';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // skip closing fence
      blocks.push({ kind: 'code', lang, text: codeLines.join('\n') });
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Heading
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2].trim() });
      i += 1;
      continue;
    }

    // Bullet or numbered list
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*(?:[-*+]|\d+\.)\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'list', items });
      continue;
    }

    // Paragraph
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: para.join('\n') });
  }

  return blocks;
}

function renderInline(text: string, depth = 0): React.ReactNode[] {
  if (!text) return [];
  if (depth > MAX_INLINE_DEPTH) return [text];

  const nodes: React.ReactNode[] = [];
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`${depth}-${key++}`}
          className="font-mono-code text-[0.88em] rounded bg-surface-high px-1 py-0.5 text-tertiary inline-block max-w-full align-baseline break-words"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      nodes.push(
        <strong key={`${depth}-${key++}`} className="font-semibold text-ink-primary">
          {renderInline(token.slice(2, -2), depth + 1)}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      nodes.push(
        <em key={`${depth}-${key++}`} className="italic">
          {renderInline(token.slice(1, -1), depth + 1)}
        </em>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({
  lang,
  text,
  showCaret = false,
}: {
  lang: string;
  text: string;
  showCaret?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const onCopy = () => {
    navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="rea-surface-card rounded-xl border border-outline-variant bg-canvas overflow-hidden my-1.5">
      <div className="flex items-center justify-between px-3 py-1.5 bg-surface-high/60 border-b border-outline-variant/60">
        <span className="font-mono-code text-[10px] uppercase tracking-wider text-ink-secondary">
          {lang}
        </span>
        <button
          type="button"
          onClick={onCopy}
          aria-label="Copy code block"
          className="rea-press inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer transition-colors"
        >
          {copied ? <Check className="h-3 w-3 text-ready" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="p-3 overflow-x-auto text-xs leading-relaxed font-mono-code text-ink-primary m-0">
        <code>
          {text}
          {showCaret && <span className="rea-caret" aria-hidden="true" />}
        </code>
      </pre>
    </div>
  );
}

class SafeMarkdownErrorBoundary extends React.Component<
  { fallbackText: string; streaming: boolean; children: React.ReactNode },
  { hasError: boolean; lastFallback: string }
> {
  state = { hasError: false, lastFallback: '' };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    props: { fallbackText: string },
    state: { hasError: boolean; lastFallback: string },
  ) {
    if (state.hasError && props.fallbackText !== state.lastFallback) {
      return { hasError: false, lastFallback: props.fallbackText };
    }
    return { lastFallback: props.fallbackText };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col gap-2 text-sm leading-relaxed text-ink-primary break-words whitespace-pre-wrap">
          {this.props.fallbackText}
          {this.props.streaming && <span className="rea-caret" aria-hidden="true" />}
        </div>
      );
    }
    return this.props.children;
  }
}

export const SafeMarkdownView = React.memo(function SafeMarkdownView({
  content,
  streaming = false,
}: {
  content: string;
  streaming?: boolean;
}) {
  const safeContent = typeof content === 'string' ? content : String(content ?? '');
  const isOversized = safeContent.length > MAX_MARKDOWN_PARSE_CHARS;

  const blocks = useMemo(() => {
    if (isOversized) return [];
    try {
      const prepared = streaming ? ensureClosedMarkdownFences(safeContent) : safeContent;
      return parseBlocks(prepared);
    } catch {
      return [{ kind: 'paragraph' as const, text: safeContent }];
    }
  }, [safeContent, streaming, isOversized]);

  if (isOversized) {
    return (
      <div className="flex flex-col gap-2 text-sm leading-relaxed text-ink-primary break-words whitespace-pre-wrap">
        {safeContent}
        {streaming && <span className="rea-caret" aria-hidden="true" />}
      </div>
    );
  }

  return (
    <SafeMarkdownErrorBoundary fallbackText={safeContent} streaming={streaming}>
      <div className="flex flex-col gap-2 text-sm leading-relaxed text-ink-primary break-words">
        {blocks.length === 0 && streaming && (
          <span className="rea-caret" aria-hidden="true" />
        )}
        {blocks.map((block, idx) => {
          const isLast = streaming && idx === blocks.length - 1;
          if (block.kind === 'code') {
            return (
              <CodeBlock
                key={idx}
                lang={block.lang ?? 'text'}
                text={block.text ?? ''}
                showCaret={isLast}
              />
            );
          }
          if (block.kind === 'heading') {
            const cls =
              block.level === 1
                ? 'font-display text-base font-bold text-ink-primary pt-1'
                : block.level === 2
                  ? 'font-display text-sm font-bold text-ink-primary pt-1'
                  : 'text-xs font-semibold uppercase tracking-wide text-ink-secondary pt-0.5';
            return (
              <div key={idx} className={cls}>
                {renderInline(block.text ?? '')}
                {isLast && <span className="rea-caret" aria-hidden="true" />}
              </div>
            );
          }
          if (block.kind === 'list') {
            const items = block.items ?? [];
            return (
              <ul key={idx} className="list-disc pl-5 flex flex-col gap-1 my-0.5">
                {items.map((item, li) => (
                  <li key={li} className="text-sm text-ink-primary">
                    {renderInline(item)}
                    {isLast && li === items.length - 1 && (
                      <span className="rea-caret" aria-hidden="true" />
                    )}
                  </li>
                ))}
              </ul>
            );
          }
          return (
            <p key={idx} className="whitespace-pre-wrap text-sm text-ink-primary m-0">
              {renderInline(block.text ?? '')}
              {isLast && <span className="rea-caret" aria-hidden="true" />}
            </p>
          );
        })}
      </div>
    </SafeMarkdownErrorBoundary>
  );
});

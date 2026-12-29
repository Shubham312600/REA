import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GITHUB_RELEASE_BODY_MAX_CHARS = 125_000;
export const DEFAULT_SAFE_MAX_CHARS = 120_000;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extracts a single release section from a cumulative RELEASE_NOTES.md file
 * so GitHub Release creation stays well under the 125,000-character body limit.
 */
export function extractReleaseNotesSection(markdown, tag, maxChars = DEFAULT_SAFE_MAX_CHARS) {
  const source = String(markdown ?? '').replace(/\r\n/g, '\n');
  const limit = Math.max(256, Math.min(Number(maxChars) || DEFAULT_SAFE_MAX_CHARS, GITHUB_RELEASE_BODY_MAX_CHARS - 1_000));
  const cleanTag = String(tag ?? '').trim();

  const headerPositions = [];
  const headerRe = /^# REA v[^\s(]+/gm;
  let match;
  while ((match = headerRe.exec(source)) !== null) {
    headerPositions.push({ start: match.index, heading: match[0] });
  }

  let section = '';
  if (cleanTag) {
    const exactRe = new RegExp(`^# REA ${escapeRegex(cleanTag)}(?:\\s|\\(|$)`, 'm');
    const exactIdx = headerPositions.findIndex((h) => exactRe.test(h.heading));
    if (exactIdx !== -1) {
      const start = headerPositions[exactIdx].start;
      const end =
        exactIdx + 1 < headerPositions.length ? headerPositions[exactIdx + 1].start : source.length;
      section = source.slice(start, end).trim();
    }
  }

  if (!section && headerPositions.length > 0) {
    const start = headerPositions[0].start;
    const end = headerPositions.length > 1 ? headerPositions[1].start : source.length;
    section = source.slice(start, end).trim();
  }

  if (!section) {
    section = source.trim();
  }

  const footer =
    '\n\n---\nFull historical release notes are preserved in [`RELEASE_NOTES.md`](RELEASE_NOTES.md).';
  const truncationNotice =
    '\n\n*(Section truncated to stay within GitHub Release body limits.)*';

  if (section.length + footer.length <= limit) {
    return `${section}${footer}\n`;
  }

  const available = Math.max(0, limit - truncationNotice.length - footer.length - 1);
  return `${section.slice(0, available).trimEnd()}${truncationNotice}${footer}\n`;
}

function parseArgs(argv) {
  const opts = {
    tag: '',
    input: 'RELEASE_NOTES.md',
    output: '',
    maxChars: DEFAULT_SAFE_MAX_CHARS,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--tag' && argv[i + 1]) {
      opts.tag = argv[++i];
    } else if (token === '--input' && argv[i + 1]) {
      opts.input = argv[++i];
    } else if (token === '--output' && argv[i + 1]) {
      opts.output = argv[++i];
    } else if (token === '--max-chars' && argv[i + 1]) {
      opts.maxChars = Number(argv[++i]);
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(opts.input);
  const markdown = fs.readFileSync(inputPath, 'utf8');
  const extracted = extractReleaseNotesSection(markdown, opts.tag, opts.maxChars);

  if (opts.output) {
    fs.writeFileSync(path.resolve(opts.output), extracted, 'utf8');
    console.log(
      `Extracted ${extracted.length} chars for tag "${opts.tag || 'latest'}" to ${opts.output}`,
    );
  } else {
    process.stdout.write(extracted);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}

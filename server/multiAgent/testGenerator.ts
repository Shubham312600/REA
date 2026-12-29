import path from 'node:path';
import { redactForPersistence } from './store/redact.ts';
import { detectRepoLanguage } from './repoIntelligence/parser.ts';
import { parseTypeScriptWithAst } from './repoIntelligence/tsAstParser.ts';
import { normalizeSafeRepoPath } from './repoIntelligence/scanner.ts';

export type GeneratedTestCategory = 'unit' | 'integration' | 'contract' | 'ui' | 'regression';

export interface BugHistoryEntry {
  id: string;
  summary: string;
  reproHint?: string;
}

export interface GenerateCandidateTestsInput {
  sourcePath: string;
  sourceContent?: string;
  acceptanceCriteria?: readonly string[];
  uncoveredBranches?: readonly string[];
  bugHistory?: readonly BugHistoryEntry[];
  targetKind?: GeneratedTestCategory;
  maxCandidates?: number;
}

export interface TestAssertionAudit {
  meaningful: boolean;
  warnings: string[];
}

export interface GeneratedTestCandidate {
  id: string;
  title: string;
  category: GeneratedTestCategory;
  sourcePath: string;
  suggestedTestPath: string;
  targetSymbol: string | null;
  rationale: string;
  reviewStatus: 'requires_review';
  verified: false;
  assertionAudit: TestAssertionAudit;
  code: string;
}

export interface TestGenerationReport {
  sourcePath: string;
  suggestedTestPath: string;
  discoveredSymbols: string[];
  branchCount: number;
  candidates: GeneratedTestCandidate[];
  warnings: string[];
  disclosure: string;
}

const TAUTOLOGICAL_PATTERNS: ReadonlyArray<{ re: RegExp; message: string }> = [
  { re: /assert\.(?:ok|equal)\(\s*true\s*(?:,\s*true)?\s*\)/, message: 'Contains trivial constant-true assertion.' },
  { re: /assert\.(?:strictEqual|equal)\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*,\s*\1\s*\)/, message: 'Compares a variable to itself.' },
  { re: /expect\(\s*true\s*\)\.toBe\(\s*true\s*\)/, message: 'Contains trivial expect(true).toBe(true) assertion.' },
];

const REAL_ASSERTION_RE =
  /\bassert\.(?:equal|deepEqual|strictEqual|notEqual|throws|rejects|match|ok|doesNotThrow)\s*\(/;

function sanitizeString(input: string, maxLen = 180): string {
  return String(redactForPersistence(input.replace(/\s+/g, ' ').trim())).slice(0, maxLen);
}

function escapeSingleQuoted(input: string): string {
  return input.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
}

function deriveSuggestedTestPath(sourcePath: string): string {
  const dir = path.posix.dirname(sourcePath);
  const ext = path.posix.extname(sourcePath);
  const base = path.posix.basename(sourcePath, ext);
  if (base.endsWith('.test')) return sourcePath;
  const targetExt = ext === '.tsx' ? '.ts' : ext || '.ts';
  const joined = dir === '.' ? `${base}.test${targetExt}` : `${dir}/${base}.test${targetExt}`;
  return joined;
}

function countBranchSignals(content: string): number {
  const matches = content.match(/\b(if|else\s+if|switch|case|catch|throw|while|for)\b|\?\./g);
  return matches ? matches.length : 0;
}

/**
 * Flags trivial, tautological, or assertion-free generated tests so reviewers
 * never accept tests that merely mirror implementation or pass vacuously.
 */
export function auditGeneratedTestAssertions(code: string): TestAssertionAudit {
  const warnings: string[] = [];
  if (!REAL_ASSERTION_RE.test(code)) {
    warnings.push('No strict behavioral assertion detected.');
  }
  for (const rule of TAUTOLOGICAL_PATTERNS) {
    if (rule.re.test(code)) {
      warnings.push(rule.message);
    }
  }
  return {
    meaningful: warnings.length === 0,
    warnings,
  };
}

function buildTestBlock(params: {
  sourcePath: string;
  importPath: string;
  title: string;
  symbolName: string | null;
  bodyLines: string[];
}): string {
  const importStmt = params.symbolName
    ? `import { ${params.symbolName} } from '${escapeSingleQuoted(params.importPath)}';`
    : `// Source under test: ${params.sourcePath}`;
  return [
    `import assert from 'node:assert/strict';`,
    `import { describe, it } from 'node:test';`,
    importStmt,
    ``,
    `describe('${escapeSingleQuoted(params.sourcePath)}', () => {`,
    `  it('${escapeSingleQuoted(params.title)}', () => {`,
    ...params.bodyLines.map((line) => `    ${line}`),
    `  });`,
    `});`,
  ].join('\n');
}

/**
 * Spec 28.6.3 — Deterministic Test Generation Engine.
 * Produces review-required candidate unit, integration, contract, UI, and regression
 * tests from source AST symbols, acceptance criteria, uncovered branches, and bug history.
 * Never marks generated tests as verified or passing automatically.
 */
export function generateCandidateTests(input: GenerateCandidateTestsInput): TestGenerationReport {
  const normalizedPath = normalizeSafeRepoPath(input.sourcePath);
  if (!normalizedPath) {
    return {
      sourcePath: sanitizeString(input.sourcePath, 160),
      suggestedTestPath: '',
      discoveredSymbols: [],
      branchCount: 0,
      candidates: [],
      warnings: ['Invalid sourcePath; must be a safe relative path without traversal segments.'],
      disclosure: 'No candidate tests generated because sourcePath failed validation.',
    };
  }

  const maxCandidates = Math.max(1, Math.min(25, Math.floor(input.maxCandidates ?? 12)));
  const suggestedTestPath = deriveSuggestedTestPath(normalizedPath);
  const relativeImport = `./${path.posix.basename(normalizedPath)}`;
  const defaultCategory: GeneratedTestCategory = input.targetKind ?? 'unit';
  const warnings: string[] = [];

  let discoveredSymbols: string[] = [];
  let branchCount = 0;

  if (input.sourceContent) {
    const language = detectRepoLanguage(normalizedPath);
    branchCount = countBranchSignals(input.sourceContent);
    if (language === 'typescript' || language === 'javascript') {
      const parsed = parseTypeScriptWithAst(normalizedPath, input.sourceContent, language);
      if (parsed.parseStatus === 'partial' && parsed.disclosure) {
        warnings.push(parsed.disclosure);
      }
      discoveredSymbols = parsed.symbols
        .filter((s) => s.symbolKind === 'function' || s.symbolKind === 'class')
        .map((s) => s.symbolName)
        .slice(0, 12);
    }
  }

  const candidates: GeneratedTestCandidate[] = [];
  const pushCandidate = (candidate: Omit<GeneratedTestCandidate, 'id' | 'reviewStatus' | 'verified' | 'assertionAudit'>): void => {
    if (candidates.length >= maxCandidates) return;
    const assertionAudit = auditGeneratedTestAssertions(candidate.code);
    candidates.push({
      ...candidate,
      id: `tc_${candidates.length + 1}`,
      reviewStatus: 'requires_review',
      verified: false,
      assertionAudit,
    });
  };

  // 1. Regression tests from historical bugs
  for (const bug of input.bugHistory ?? []) {
    const safeSummary = sanitizeString(bug.summary, 140);
    const safeHint = bug.reproHint ? sanitizeString(bug.reproHint, 140) : 'supply failing input fixture';
    const primarySym = discoveredSymbols[0] ?? null;
    const title = `prevents regression [${sanitizeString(bug.id, 32)}]: ${safeSummary}`;
    const code = buildTestBlock({
      sourcePath: normalizedPath,
      importPath: relativeImport,
      title,
      symbolName: primarySym,
      bodyLines: [
        `// Regression scenario: ${safeHint}`,
        `const input = null; // TODO: replace with minimal reproducer from bug ${sanitizeString(bug.id, 32)}`,
        primarySym
          ? `assert.throws(() => ${primarySym}(input as never), /./);`
          : `assert.notEqual(input, undefined, 'Replace with concrete regression assertion.');`,
      ],
    });
    pushCandidate({
      title,
      category: 'regression',
      sourcePath: normalizedPath,
      suggestedTestPath,
      targetSymbol: primarySym,
      rationale: `Derived from recorded bug ${sanitizeString(bug.id, 32)} to guard against recurrence.`,
      code,
    });
  }

  // 2. Acceptance-criteria tests
  for (const criterion of input.acceptanceCriteria ?? []) {
    const safeCriterion = sanitizeString(criterion, 150);
    if (!safeCriterion) continue;
    const primarySym = discoveredSymbols[0] ?? null;
    const title = `satisfies acceptance criterion: ${safeCriterion}`;
    const code = buildTestBlock({
      sourcePath: normalizedPath,
      importPath: relativeImport,
      title,
      symbolName: primarySym,
      bodyLines: [
        `// Acceptance criterion: ${safeCriterion}`,
        `const expectedBehavior = 'VERIFIED_OUTPUT'; // TODO: set concrete expected contract output`,
        primarySym
          ? `const actual = ${primarySym}({} as never); // TODO: supply domain-valid input`
          : `const actual = null; // TODO: invoke target module and capture observed behavior`,
        `assert.deepEqual(actual, expectedBehavior);`,
      ],
    });
    pushCandidate({
      title,
      category: defaultCategory,
      sourcePath: normalizedPath,
      suggestedTestPath,
      targetSymbol: primarySym,
      rationale: 'Directly encodes stated acceptance criteria as a behavioral assertion.',
      code,
    });
  }

  // 3. Uncovered-branch tests
  for (const branch of input.uncoveredBranches ?? []) {
    const safeBranch = sanitizeString(branch, 140);
    if (!safeBranch) continue;
    const primarySym = discoveredSymbols[0] ?? null;
    const title = `covers uncovered branch: ${safeBranch}`;
    const code = buildTestBlock({
      sourcePath: normalizedPath,
      importPath: relativeImport,
      title,
      symbolName: primarySym,
      bodyLines: [
        `// Uncovered branch: ${safeBranch}`,
        `const branchResult = null; // TODO: drive branch condition and capture returned/thrown outcome`,
        `assert.notEqual(branchResult, null, 'Expected observable outcome for branch.');`,
      ],
    });
    pushCandidate({
      title,
      category: 'unit',
      sourcePath: normalizedPath,
      suggestedTestPath,
      targetSymbol: primarySym,
      rationale: 'Targets explicitly reported uncovered branch to close behavioral gaps.',
      code,
    });
  }

  // 4. Symbol-level edge-case & error-path candidates
  for (const sym of discoveredSymbols) {
    if (candidates.length >= maxCandidates) break;
    const title = `handles invalid or boundary input in ${sym}`;
    const code = buildTestBlock({
      sourcePath: normalizedPath,
      importPath: relativeImport,
      title,
      symbolName: sym,
      bodyLines: [
        `// Verify boundary/error handling rather than mirroring implementation`,
        `const outcome = ${sym}('' as never); // TODO: supply boundary or malformed fixture`,
        `assert.notEqual(outcome, undefined, '${sym} must return a defined contract value or throw explicitly.');`,
      ],
    });
    pushCandidate({
      title,
      category: defaultCategory,
      sourcePath: normalizedPath,
      suggestedTestPath,
      targetSymbol: sym,
      rationale: `Generated from AST symbol "${sym}" (detected ${branchCount} branch signal(s) in file).`,
      code,
    });
  }

  if (candidates.length === 0) {
    warnings.push('No symbols, acceptance criteria, uncovered branches, or bug history supplied; emitted 0 candidates.');
  }

  return {
    sourcePath: normalizedPath,
    suggestedTestPath,
    discoveredSymbols,
    branchCount,
    candidates,
    warnings,
    disclosure:
      'Generated tests are unverified candidates (reviewStatus=requires_review, verified=false). Replace TODO fixtures and execute in the test runner before claiming coverage.',
  };
}

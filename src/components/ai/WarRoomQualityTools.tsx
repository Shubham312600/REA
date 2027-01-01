import React, { useState } from 'react';
import { Copy, FlaskConical, GitCompare, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import type {
  SemanticRenamePreviewClient,
  SupplyChainAuditReportClient,
  TestGenerationReportClient,
  WarRoomApiClient,
} from '../../features/ai/multiAgent/warRoomClient';

export type WarRoomQualityToolId = 'rename' | 'tests' | 'supply_chain';

export interface WarRoomQualityToolsProps {
  tool: WarRoomQualityToolId;
  client: WarRoomApiClient;
  authRequired?: boolean;
  onShowSnackbar: (message: string) => void;
}

const RISK_TEXT_CLASS: Record<string, string> = {
  CRITICAL: 'text-error',
  HIGH: 'text-error',
  MEDIUM: 'text-caution',
  LOW: 'text-ready',
};

function safeError(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function WarRoomQualityTools({
  tool,
  client,
  authRequired = false,
  onShowSnackbar,
}: WarRoomQualityToolsProps) {
  // Semantic Rename Preview state
  const [renameTargetFile, setRenameTargetFile] = useState('src/math.ts');
  const [renameSymbol, setRenameSymbol] = useState('');
  const [renameNewName, setRenameNewName] = useState('');
  const [renameLine, setRenameLine] = useState('');
  const [allowGenerated, setAllowGenerated] = useState(false);
  const [virtualFiles, setVirtualFiles] = useState<Array<{ path: string; content: string }>>([
    { path: 'src/math.ts', content: '' },
  ]);
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameResult, setRenameResult] = useState<SemanticRenamePreviewClient | null>(null);

  // Test Generator state
  const [testSourcePath, setTestSourcePath] = useState('src/utils/parser.ts');
  const [testCategory, setTestCategory] = useState<
    'unit' | 'integration' | 'contract' | 'ui' | 'regression'
  >('unit');
  const [testSourceContent, setTestSourceContent] = useState('');
  const [testCriteria, setTestCriteria] = useState('');
  const [testBranches, setTestBranches] = useState('');
  const [testBusy, setTestBusy] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestGenerationReportClient | null>(null);

  // Supply-Chain Audit state
  const [pkgJson, setPkgJson] = useState('');
  const [prevPkgJson, setPrevPkgJson] = useState('');
  const [lockfileNames, setLockfileNames] = useState('package-lock.json');
  const [gradlePath, setGradlePath] = useState('android/app/build.gradle.kts');
  const [gradleContent, setGradleContent] = useState('');
  const [enableLiveAdvisories, setEnableLiveAdvisories] = useState(false);
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditResult, setAuditResult] = useState<SupplyChainAuditReportClient | null>(null);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onShowSnackbar(`Copied ${label}.`);
    } catch {
      onShowSnackbar('Clipboard unavailable in this browser context.');
    }
  };

  const handlePreviewRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authRequired) {
      setRenameError('Sign in to run preview-only semantic renames.');
      return;
    }
    const files = virtualFiles
      .map((f) => ({ path: f.path.trim(), content: f.content }))
      .filter((f) => f.path.length > 0);
    if (files.length === 0 || !renameTargetFile.trim() || !renameSymbol.trim() || !renameNewName.trim()) {
      setRenameError('Provide at least one file, targetFile, symbolName, and newName.');
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      const parsedLine = Number.parseInt(renameLine, 10);
      const res = await client.previewSemanticRename({
        files,
        targetFile: renameTargetFile.trim(),
        symbolName: renameSymbol.trim(),
        newName: renameNewName.trim(),
        ...(Number.isInteger(parsedLine) && parsedLine > 0 ? { line: parsedLine } : {}),
        allowGenerated,
      });
      setRenameResult(res);
      onShowSnackbar(res.ok ? `Prepared ${res.totalEdits} preview edit(s).` : `Rename blocked: ${res.code}.`);
    } catch (err) {
      setRenameError(safeError(err, 'Semantic rename preview failed.'));
      setRenameResult(null);
    } finally {
      setRenameBusy(false);
    }
  };

  const handleGenerateTests = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authRequired) {
      setTestError('Sign in to generate review-gated test candidates.');
      return;
    }
    if (!testSourcePath.trim()) {
      setTestError('sourcePath is required.');
      return;
    }
    setTestBusy(true);
    setTestError(null);
    try {
      const report = await client.generateCandidateTests({
        sourcePath: testSourcePath.trim(),
        sourceContent: testSourceContent.trim() ? testSourceContent : undefined,
        targetKind: testCategory,
        acceptanceCriteria: testCriteria
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
        uncoveredBranches: testBranches
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      });
      setTestResult(report);
      onShowSnackbar(`Generated ${report.candidates.length} candidate test(s) requiring review.`);
    } catch (err) {
      setTestError(safeError(err, 'Test candidate generation failed.'));
      setTestResult(null);
    } finally {
      setTestBusy(false);
    }
  };

  const handleAuditSupplyChain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authRequired) {
      setAuditError('Sign in to run the offline supply-chain audit.');
      return;
    }
    if (!pkgJson.trim()) {
      setAuditError('Paste package.json content to audit.');
      return;
    }
    setAuditBusy(true);
    setAuditError(null);
    try {
      const report = await client.auditSupplyChain({
        packageJsonContent: pkgJson,
        previousPackageJsonContent: prevPkgJson.trim() ? prevPkgJson : undefined,
        lockfileNames: lockfileNames
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        gradleFiles: gradleContent.trim()
          ? [{ path: gradlePath.trim() || 'build.gradle.kts', content: gradleContent }]
          : undefined,
        enableLiveAdvisories,
      });
      setAuditResult(report);
      onShowSnackbar(
        `Audit complete (${report.advisorySource ?? 'offline_static'}) — overall risk: ${report.overallRisk}.`,
      );
    } catch (err) {
      setAuditError(safeError(err, 'Supply-chain audit failed.'));
      setAuditResult(null);
    } finally {
      setAuditBusy(false);
    }
  };

  if (tool === 'rename') {
    return (
      <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
        <div className="px-4 py-3 border-b border-outline-variant flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitCompare className="h-4 w-4 text-ink-secondary shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-ink-primary">Semantic Rename Preview</h3>
              <p className="text-xs text-ink-secondary">
                Preview-only TypeScript Compiler API rename (never mutates files on disk)
              </p>
            </div>
          </div>
          <span className="text-[11px] font-mono-code text-ink-secondary">
            TS AST · disk untouched
          </span>
        </div>

        <form onSubmit={(e) => void handlePreviewRename(e)} className="p-4 flex flex-col gap-3 border-b border-outline-variant">
          {renameError && (
            <div className="rounded-lg border border-error/45 bg-error-container/30 px-3 py-2 text-xs text-ink-primary">
              {renameError}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Target File
              <input
                type="text"
                value={renameTargetFile}
                onChange={(e) => setRenameTargetFile(e.target.value)}
                placeholder="src/math.ts"
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Current Symbol
              <input
                type="text"
                value={renameSymbol}
                onChange={(e) => setRenameSymbol(e.target.value)}
                placeholder="computeTotal"
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              New Name
              <input
                type="text"
                value={renameNewName}
                onChange={(e) => setRenameNewName(e.target.value)}
                placeholder="calculateSum"
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Line (optional)
              <input
                type="number"
                min={1}
                value={renameLine}
                onChange={(e) => setRenameLine(e.target.value)}
                placeholder="Disambiguate"
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code tabular-nums text-ink-primary"
              />
            </label>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-primary">Virtual Workspace Files</span>
              <button
                type="button"
                onClick={() =>
                  setVirtualFiles((prev) =>
                    prev.length >= 10
                      ? prev
                      : [...prev, { path: `src/file_${prev.length + 1}.ts`, content: '' }],
                  )
                }
                className="inline-flex items-center gap-1 rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs text-ink-primary hover:bg-surface-container cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                Add File
              </button>
            </div>
            {virtualFiles.map((file, idx) => (
              <div key={idx} className="rounded-lg border border-outline-variant bg-surface-low p-2.5 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={file.path}
                    onChange={(e) =>
                      setVirtualFiles((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, path: e.target.value } : item)),
                      )
                    }
                    aria-label={`Virtual file path ${idx + 1}`}
                    className="flex-1 rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-mono-code text-ink-primary"
                  />
                  {virtualFiles.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setVirtualFiles((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label={`Remove file ${idx + 1}`}
                      className="rounded-md border border-outline-variant bg-surface p-1.5 text-ink-secondary hover:text-error cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <textarea
                  rows={4}
                  value={file.content}
                  onChange={(e) =>
                    setVirtualFiles((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, content: e.target.value } : item)),
                    )
                  }
                  placeholder="Paste TypeScript/JavaScript source here..."
                  aria-label={`Virtual file content ${idx + 1}`}
                  className="w-full rounded-md border border-outline-variant bg-surface px-2.5 py-1.5 text-xs font-mono-code text-ink-primary resize-y"
                />
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={allowGenerated}
                onChange={(e) => setAllowGenerated(e.target.checked)}
              />
              Allow generated/vendor files
            </label>
            <button
              type="submit"
              disabled={renameBusy}
              className="rounded-md bg-primary text-on-primary px-3 py-1.5 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {renameBusy ? 'Analyzing AST…' : 'Preview Rename'}
            </button>
          </div>
        </form>

        {!renameResult ? (
          <div className="p-6 text-center text-xs text-ink-secondary">
            Paste one or more TS/JS files above to preview AST-verified rename edits. Ambiguous declarations, reserved words, comments, and generated files are safely guarded.
          </div>
        ) : (
          <div className="p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-x-2 text-xs">
              <span className={`font-mono-code font-semibold ${renameResult.ok ? 'text-ready' : 'text-error'}`}>
                {renameResult.code}
              </span>
              <span aria-hidden="true" className="text-ink-secondary">·</span>
              <span className="font-mono-code text-ink-secondary">
                validation: {renameResult.validationStatus}
              </span>
              <span aria-hidden="true" className="text-ink-secondary">·</span>
              <span className="font-mono-code tabular-nums text-ink-secondary">
                {renameResult.totalEdits} edit(s)
              </span>
            </div>
            <p className="text-xs text-ink-primary break-words">{renameResult.reason}</p>
            {renameResult.diagnostics.length > 0 && (
              <ul className="text-xs text-caution font-mono-code list-disc pl-4 space-y-0.5">
                {renameResult.diagnostics.map((d, idx) => (
                  <li key={idx}>{d}</li>
                ))}
              </ul>
            )}
            {renameResult.files.length > 0 && (
              <div className="divide-y divide-outline-variant rounded-lg border border-outline-variant overflow-hidden">
                {renameResult.files.map((file) => (
                  <div key={file.filePath} className="p-3 flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono-code font-medium text-ink-primary">
                        {file.filePath} ({file.editCount})
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyText(file.updatedContent, file.filePath)}
                        className="inline-flex items-center gap-1 rounded-md border border-outline-variant bg-surface px-2 py-0.5 text-[11px] text-ink-primary hover:bg-surface-container cursor-pointer"
                      >
                        <Copy className="h-3 w-3" />
                        Copy Updated
                      </button>
                    </div>
                    <div className="space-y-1">
                      {file.edits.map((ed, i) => (
                        <div key={i} className="text-[11px] font-mono-code text-ink-secondary break-all">
                          {ed.line}:{ed.column} {ed.isDefinition ? '[def]' : '[ref]'} {ed.oldText} -&gt; {ed.newText} · {ed.previewLine}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    );
  }

  if (tool === 'tests') {
    return (
      <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
        <div className="px-4 py-3 border-b border-outline-variant flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-4 w-4 text-ink-secondary shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-ink-primary">Test Generation Engine</h3>
              <p className="text-xs text-ink-secondary">
                Generates unverified node:test candidates requiring human review before claiming coverage
              </p>
            </div>
          </div>
          <span className="text-[11px] font-mono-code text-ink-secondary">
            reviewStatus: requires_review
          </span>
        </div>

        <form onSubmit={(e) => void handleGenerateTests(e)} className="p-4 flex flex-col gap-3 border-b border-outline-variant">
          {testError && (
            <div className="rounded-lg border border-error/45 bg-error-container/30 px-3 py-2 text-xs text-ink-primary">
              {testError}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_180px] gap-2">
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Source Path
              <input
                type="text"
                value={testSourcePath}
                onChange={(e) => setTestSourcePath(e.target.value)}
                placeholder="src/utils/parser.ts"
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Category
              <select
                value={testCategory}
                onChange={(e) =>
                  setTestCategory(
                    e.target.value as 'unit' | 'integration' | 'contract' | 'ui' | 'regression',
                  )
                }
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs text-ink-primary"
              >
                <option value="unit">unit</option>
                <option value="integration">integration</option>
                <option value="contract">contract</option>
                <option value="ui">ui</option>
                <option value="regression">regression</option>
              </select>
            </label>
          </div>
          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            Source Content (optional, enables TS AST symbol & branch discovery)
            <textarea
              rows={4}
              value={testSourceContent}
              onChange={(e) => setTestSourceContent(e.target.value)}
              placeholder="export function parsePacket(raw: string) { ... }"
              className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary resize-y"
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Acceptance Criteria (one per line)
              <textarea
                rows={3}
                value={testCriteria}
                onChange={(e) => setTestCriteria(e.target.value)}
                placeholder="Returns trimmed payload for valid input"
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs text-ink-primary resize-y"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-secondary">
              Uncovered Branches (one per line)
              <textarea
                rows={3}
                value={testBranches}
                onChange={(e) => setTestBranches(e.target.value)}
                placeholder="Throws error when input is empty"
                className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs text-ink-primary resize-y"
              />
            </label>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={testBusy}
              className="rounded-md bg-primary text-on-primary px-3 py-1.5 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {testBusy ? 'Generating…' : 'Generate Candidates'}
            </button>
          </div>
        </form>

        {!testResult ? (
          <div className="p-6 text-center text-xs text-ink-secondary">
            Supply source code, acceptance criteria, or uncovered branches to generate review-required test skeletons.
          </div>
        ) : (
          <div className="p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-x-2 text-xs font-mono-code text-ink-secondary tabular-nums">
              <span className="text-ink-primary">{testResult.suggestedTestPath || testResult.sourcePath}</span>
              <span aria-hidden="true">·</span>
              <span>{testResult.discoveredSymbols.length} symbol(s)</span>
              <span aria-hidden="true">·</span>
              <span>{testResult.branchCount} branch signal(s)</span>
              <span aria-hidden="true">·</span>
              <span>{testResult.candidates.length} candidate(s)</span>
            </div>
            <p className="text-xs text-ink-secondary">{testResult.disclosure}</p>
            {testResult.warnings.length > 0 && (
              <ul className="text-xs text-caution list-disc pl-4 space-y-0.5">
                {testResult.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            )}
            <div className="divide-y divide-outline-variant rounded-lg border border-outline-variant overflow-hidden">
              {testResult.candidates.map((cand) => (
                <div key={cand.id} className="p-3 flex flex-col gap-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-ink-primary">{cand.title}</div>
                      <div className="text-[11px] font-mono-code text-ink-secondary">
                        {cand.category} · {cand.reviewStatus} · verified={String(cand.verified)} · assertionAudit: {cand.assertionAudit.meaningful ? 'meaningful' : 'weak'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void copyText(cand.code, cand.title)}
                      className="inline-flex items-center gap-1 rounded-md border border-outline-variant bg-surface px-2 py-1 text-[11px] text-ink-primary hover:bg-surface-container shrink-0 cursor-pointer"
                    >
                      <Copy className="h-3 w-3" />
                      Copy Test
                    </button>
                  </div>
                  <pre className="rounded-md border border-outline-variant bg-surface-low p-2.5 text-[11px] font-mono-code text-ink-primary overflow-x-auto max-h-56">
                    {cand.code}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    );
  }

  // tool === 'supply_chain'
  return (
    <section className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
      <div className="px-4 py-3 border-b border-outline-variant flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-ink-secondary shrink-0" />
          <div>
            <h3 className="text-sm font-semibold text-ink-primary">Supply-Chain Audit</h3>
            <p className="text-xs text-ink-secondary">
              Static manifest, lockfile, Gradle, license, and major-upgrade check (no auto-upgrades; optional OSV.dev lookup requires server opt-in)
            </p>
          </div>
        </div>
        <span className="text-[11px] font-mono-code text-ink-secondary">
          {auditResult?.advisorySource ?? 'offline_static'} · autoApplyAllowed=false
        </span>
      </div>

      <form onSubmit={(e) => void handleAuditSupplyChain(e)} className="p-4 flex flex-col gap-3 border-b border-outline-variant">
        {auditError && (
          <div className="rounded-lg border border-error/45 bg-error-container/30 px-3 py-2 text-xs text-ink-primary">
            {auditError}
          </div>
        )}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            Current package.json
            <textarea
              rows={5}
              value={pkgJson}
              onChange={(e) => setPkgJson(e.target.value)}
              placeholder='{"dependencies":{"express":"^5.0.0"}}'
              className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary resize-y"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            Previous package.json (optional upgrade diff)
            <textarea
              rows={5}
              value={prevPkgJson}
              onChange={(e) => setPrevPkgJson(e.target.value)}
              placeholder='{"dependencies":{"express":"^4.19.0"}}'
              className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary resize-y"
            />
          </label>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            Detected Lockfiles (comma-separated)
            <input
              type="text"
              value={lockfileNames}
              onChange={(e) => setLockfileNames(e.target.value)}
              placeholder="package-lock.json"
              className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-secondary">
            Gradle File Path (optional)
            <input
              type="text"
              value={gradlePath}
              onChange={(e) => setGradlePath(e.target.value)}
              className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary"
            />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-xs text-ink-secondary">
          Gradle Dependencies Snippet (optional)
          <textarea
            rows={2}
            value={gradleContent}
            onChange={(e) => setGradleContent(e.target.value)}
            placeholder='implementation("dev.rikka.shizuku:api:13.1.5")'
            className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-mono-code text-ink-primary resize-y"
          />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={enableLiveAdvisories}
              onChange={(e) => setEnableLiveAdvisories(e.target.checked)}
              className="rounded border-outline-variant"
            />
            Request live OSV.dev advisory lookup (requires server flag)
          </label>
          <button
            type="submit"
            disabled={auditBusy}
            className="rounded-md bg-primary text-on-primary px-3 py-1.5 text-xs font-medium hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {auditBusy ? 'Auditing…' : 'Run Supply-Chain Audit'}
          </button>
        </div>
      </form>

      {!auditResult ? (
        <div className="p-6 text-center text-xs text-ink-secondary">
          Paste package.json (and optional prior manifest or Gradle deps) to inspect floating versions, untrusted sources, lockfile drift, and major-upgrade risk offline.
        </div>
      ) : (
        <div className="p-4 flex flex-col gap-3">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-px bg-outline-variant border border-outline-variant rounded-lg overflow-hidden">
            <div className="bg-surface px-3 py-2">
              <div className="text-[11px] text-ink-secondary">Overall Risk</div>
              <div className={`text-sm font-mono-code font-semibold ${RISK_TEXT_CLASS[auditResult.overallRisk] ?? 'text-ink-primary'}`}>
                {auditResult.overallRisk}
              </div>
            </div>
            <div className="bg-surface px-3 py-2">
              <div className="text-[11px] text-ink-secondary">Critical</div>
              <div className="text-sm font-mono-code font-semibold tabular-nums text-error">{auditResult.summary.critical}</div>
            </div>
            <div className="bg-surface px-3 py-2">
              <div className="text-[11px] text-ink-secondary">High</div>
              <div className="text-sm font-mono-code font-semibold tabular-nums text-error">{auditResult.summary.high}</div>
            </div>
            <div className="bg-surface px-3 py-2">
              <div className="text-[11px] text-ink-secondary">Medium</div>
              <div className="text-sm font-mono-code font-semibold tabular-nums text-caution">{auditResult.summary.medium}</div>
            </div>
            <div className="bg-surface px-3 py-2">
              <div className="text-[11px] text-ink-secondary">Low</div>
              <div className="text-sm font-mono-code font-semibold tabular-nums text-ink-primary">{auditResult.summary.low}</div>
            </div>
          </div>
          <p className="text-xs text-ink-secondary">{auditResult.disclosure}</p>
          {auditResult.findings.length === 0 ? (
            <div className="p-4 text-center text-xs text-ready">No static supply-chain findings detected.</div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-outline-variant">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-outline-variant text-left text-ink-secondary">
                    <th className="px-3 py-2 font-medium">Severity</th>
                    <th className="px-3 py-2 font-medium">Package</th>
                    <th className="px-3 py-2 font-medium">Category</th>
                    <th className="px-3 py-2 font-medium">Finding & Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant">
                  {auditResult.findings.map((f) => (
                    <tr key={f.id}>
                      <td className={`px-3 py-2 font-mono-code font-medium ${RISK_TEXT_CLASS[f.severity] ?? 'text-ink-secondary'}`}>
                        {f.severity}
                      </td>
                      <td className="px-3 py-2 font-mono-code text-ink-primary">{f.packageName}</td>
                      <td className="px-3 py-2 font-mono-code text-ink-secondary">{f.category}</td>
                      <td className="px-3 py-2 text-ink-primary">
                        <div>{f.message}</div>
                        <div className="text-ink-secondary text-[11px] mt-0.5">{f.proposedAction}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

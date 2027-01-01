import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { WarRoomApiClient } from '../features/ai/multiAgent/warRoomClient.ts';

describe('Workforce Batch 8 — Quality Tools Client & War Room UI Contracts', () => {
  it('calls Batch 6 rename-preview, tests/generate, and supply-chain/audit routes with Bearer auth', async () => {
    const originalFetch = globalThis.fetch;
    const seen: Array<{ url: string; method: string; auth: string | null; body: string }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);
      seen.push({
        url,
        method: init?.method ?? 'GET',
        auth: headers.get('Authorization'),
        body: String(init?.body ?? ''),
      });
      if (url.endsWith('/workforce/repo/rename-preview')) {
        return new Response(
          JSON.stringify({
            ok: false,
            code: 'AMBIGUOUS_SYMBOL',
            reason: 'Found 2 declarations; specify line/column.',
            targetFile: 'src/a.ts',
            oldName: 'item',
            newName: 'entry',
            totalEdits: 0,
            files: [],
            skippedGeneratedFiles: [],
            diagnostics: [],
            validationStatus: 'blocked',
            parserEngine: 'typescript_ast',
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/workforce/tests/generate')) {
        return new Response(
          JSON.stringify({
            ok: true,
            report: {
              sourcePath: 'src/a.ts',
              suggestedTestPath: 'src/a.test.ts',
              discoveredSymbols: ['alpha'],
              branchCount: 1,
              candidates: [],
              warnings: [],
              disclosure: 'Unverified candidates.',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          report: {
            ok: true,
            overallRisk: 'LOW',
            totalDirectDependencies: 1,
            totalGradleDependencies: 0,
            lockfilesDetected: ['package-lock.json'],
            findings: [],
            proposedUpgrades: [],
            summary: { critical: 0, high: 0, medium: 0, low: 0 },
            disclosure: 'Offline static audit.',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const client = new WarRoomApiClient({ getAuthToken: async () => 'tok_batch8' });

      // Blocked rename (HTTP 400) returns structured guard reason cleanly
      const rename = await client.previewSemanticRename({
        files: [{ path: 'src/a.ts', content: 'const item = 1;' }],
        targetFile: 'src/a.ts',
        symbolName: 'item',
        newName: 'entry',
      });
      assert.equal(rename.ok, false);
      assert.equal(rename.code, 'AMBIGUOUS_SYMBOL');
      assert.ok(rename.reason.includes('2 declarations'));

      const tests = await client.generateCandidateTests({ sourcePath: 'src/a.ts' });
      assert.equal(tests.suggestedTestPath, 'src/a.test.ts');

      const audit = await client.auditSupplyChain({ packageJsonContent: '{"dependencies":{}}' });
      assert.equal(audit.overallRisk, 'LOW');

      assert.equal(seen.length, 3);
      for (const call of seen) {
        assert.equal(call.method, 'POST');
        assert.equal(call.auth, 'Bearer tok_batch8');
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('wires WarRoomQualityTools cleanly inside Repo Intel with safe bindings and honest disclosures', () => {
    const qualitySrc = fs.readFileSync('src/components/ai/WarRoomQualityTools.tsx', 'utf8');
    const part2Src = fs.readFileSync('src/components/ai/WarRoomPanelsPart2.tsx', 'utf8');

    assert.match(part2Src, /WarRoomQualityTools/);
    assert.match(part2Src, /Semantic Rename/);
    assert.match(part2Src, /Test Generator/);
    assert.match(part2Src, /Supply Chain/);

    assert.match(qualitySrc, /previewSemanticRename/);
    assert.match(qualitySrc, /generateCandidateTests/);
    assert.match(qualitySrc, /auditSupplyChain/);
    assert.match(qualitySrc, /never mutates files on disk/i);
    assert.match(qualitySrc, /requires_review/);
    assert.match(qualitySrc, /autoApplyAllowed=false/);

    assert.doesNotMatch(qualitySrc, /dangerouslySetInnerHTML/);
    assert.doesNotMatch(qualitySrc, /\.innerHTML\s*=/);
    assert.doesNotMatch(qualitySrc, /animate-pulse/);
    assert.doesNotMatch(qualitySrc, /border-l-[24]/);
  });
});

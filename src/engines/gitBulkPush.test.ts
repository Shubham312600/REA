import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_BULK_CHUNK_BYTES,
  MAX_BULK_FILES_PER_CHUNK,
  MAX_BULK_FILE_BYTES,
  normalizeAndValidateBulkFiles,
  pushBulkChunkToProvider,
} from '../../server/gitService.ts';
import {
  pushBulkFilesInChunks,
  splitFilesIntoBulkChunks,
  type GitBulkPushFile,
} from '../features/git/gitClient';

function mockJson(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
  });
}

describe('Multi-provider bulk push validation & chunking', () => {
  it('validates file paths, duplicates, base64 integrity, count, and size caps', () => {
    const ok = normalizeAndValidateBulkFiles([
      { path: 'README.md', content: '# Hi', encoding: 'utf8' },
      { path: 'assets/icon.bin', content: Buffer.from([1, 2, 3, 4]).toString('base64'), encoding: 'base64' },
    ]);
    assert.equal(ok.files.length, 2);
    assert.equal(ok.files[1].byteSize, 4);

    assert.throws(() => normalizeAndValidateBulkFiles([]), /1 to 100/);
    assert.throws(() => normalizeAndValidateBulkFiles([{ path: '../evil.txt', content: 'x' }]), /Unsafe/);
    assert.throws(() => normalizeAndValidateBulkFiles([{ path: '.git/config', content: 'x' }]), /Unsafe/);
    assert.throws(
      () =>
        normalizeAndValidateBulkFiles([
          { path: 'a.txt', content: '1' },
          { path: 'a.txt', content: '2' },
        ]),
      /Duplicate/,
    );
    assert.throws(
      () => normalizeAndValidateBulkFiles([{ path: 'bad.bin', content: '%%%not-base64%%%', encoding: 'base64' }]),
      /invalid base64/i,
    );

    const tooMany = Array.from({ length: MAX_BULK_FILES_PER_CHUNK + 1 }, (_, i) => ({
      path: `f/${i}.txt`,
      content: 'ok',
    }));
    assert.throws(() => normalizeAndValidateBulkFiles(tooMany), /maximum/);

    assert.throws(
      () =>
        normalizeAndValidateBulkFiles([
          { path: 'huge.txt', content: 'a'.repeat(MAX_BULK_FILE_BYTES + 10) },
        ]),
      /per-file limit/,
    );

    assert.throws(
      () =>
        normalizeAndValidateBulkFiles([
          { path: 'p1.txt', content: 'a'.repeat(30_000_000) },
          { path: 'p2.txt', content: 'b'.repeat(23_000_000) },
        ]),
      /size limit/,
    );
    assert.ok(MAX_BULK_CHUNK_BYTES >= 52_000_000);
  });

  it('splits 240+ files into bounded chunks, keeps >1.4 MB files, deduplicates paths, and tracks >50 MB skips', () => {
    const files: GitBulkPushFile[] = [
      ...Array.from({ length: 240 }, (_, i) => ({
        path: `sources/Class${i}.java`,
        content: `class Class${i} {}`,
      })),
      { path: 'sources/Class0.java', content: 'duplicate ignored' },
      { path: 'assets/large.json', content: Buffer.alloc(1_600_000, 7).toString('base64'), encoding: 'base64' },
      { path: 'lib/arm64-v8a/huge.bin', content: Buffer.alloc(50_000_100, 1).toString('base64'), encoding: 'base64' },
    ];

    const { chunks, skippedOversized } = splitFilesIntoBulkChunks(files);
    assert.ok(chunks.length >= 3);
    assert.ok(chunks.flat().some((f) => f.path === 'assets/large.json'));
    assert.equal(skippedOversized.length, 1);
    assert.equal(skippedOversized[0].path, 'lib/arm64-v8a/huge.bin');
  });
});

describe('pushBulkChunkToProvider across GitHub, GitLab, and Bitbucket', () => {
  it('chains multi-chunk GitHub atomic commits with mixed UTF-8 and base64 blobs', async () => {
    const origFetch = globalThis.fetch;
    const treeCalls: Array<Record<string, unknown>> = [];
    const blobCalls: Array<Record<string, unknown>> = [];
    const commitCalls: Array<Record<string, unknown>> = [];
    let refUpdatedTo = '';

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/git/ref/heads/main') && (!init?.method || init.method === 'GET')) {
        return mockJson({ object: { sha: '1111111111111111111111111111111111111111' } });
      }
      if (url.includes('/git/commits/1111111111111111111111111111111111111111')) {
        return mockJson({ tree: { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } });
      }
      if (url.endsWith('/git/blobs') && init?.method === 'POST') {
        blobCalls.push(JSON.parse(String(init.body)));
        return mockJson({ sha: '9999999999999999999999999999999999999999' });
      }
      if (url.endsWith('/git/trees') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        treeCalls.push(body);
        const sha = treeCalls.length === 1
          ? 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
          : 'cccccccccccccccccccccccccccccccccccccccc';
        return mockJson({ sha });
      }
      if (url.endsWith('/git/commits') && init?.method === 'POST') {
        commitCalls.push(JSON.parse(String(init.body)));
        return mockJson({
          sha: '2222222222222222222222222222222222222222',
          html_url: 'https://github.com/acme/rea/commit/22222222',
        });
      }
      if (url.includes('/git/refs/heads/main') && init?.method === 'PATCH') {
        refUpdatedTo = (JSON.parse(String(init.body)) as { sha: string }).sha;
        return mockJson({ object: { sha: refUpdatedTo } });
      }
      return mockJson({ message: `Unhandled URL: ${url}` }, 404);
    }) as typeof fetch;

    try {
      const chunk1 = await pushBulkChunkToProvider({
        provider: 'github',
        owner: 'acme',
        repo: 'rea',
        branch: 'main',
        token: 'ghp_test_token_123456',
        commitMessage: 'Full REA export',
        files: [
          { path: 'README.md', content: '# REA Export\n' },
          { path: 'assets/logo.bin', content: Buffer.from([0, 1, 2, 3]).toString('base64'), encoding: 'base64' },
        ],
        commitNow: false,
      });

      assert.equal(chunk1.commitNow, false);
      assert.equal(chunk1.treeSha, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
      assert.equal(blobCalls.length, 1);
      assert.equal(blobCalls[0].encoding, 'base64');
      assert.equal(commitCalls.length, 0);

      const chunk2 = await pushBulkChunkToProvider({
        provider: 'github',
        owner: 'acme',
        repo: 'rea',
        branch: 'main',
        token: 'ghp_test_token_123456',
        commitMessage: 'Full REA export',
        files: [{ path: 'sources/Main.java', content: 'class Main {}' }],
        baseTreeSha: chunk1.treeSha,
        parentCommitSha: chunk1.parentCommitSha,
        commitNow: true,
      });

      assert.equal(treeCalls[1].base_tree, chunk1.treeSha);
      assert.equal(commitCalls.length, 1);
      assert.equal(chunk2.commitSha, '2222222222222222222222222222222222222222');
      assert.equal(refUpdatedTo, chunk2.commitSha);

      // Stale expectedHeadSha must be rejected
      await assert.rejects(
        () =>
          pushBulkChunkToProvider({
            provider: 'github',
            owner: 'acme',
            repo: 'rea',
            branch: 'main',
            token: 'ghp_test_token_123456',
            commitMessage: 'Conflict check',
            files: [{ path: 'a.txt', content: 'hi' }],
            expectedHeadSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
            commitNow: true,
          }),
        /newer commits/,
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('bootstraps an empty GitHub repository before creating the tree', async () => {
    const origFetch = globalThis.fetch;
    let seeded = false;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/git/ref/heads/main')) {
        return mockJson({ message: 'Git Repository is empty.' }, 409);
      }
      if (url.endsWith('/repos/acme/empty')) {
        return mockJson({ default_branch: 'main' });
      }
      if (url.endsWith('/contents/README.md') && init?.method === 'PUT') {
        seeded = true;
        return mockJson({ commit: { sha: '1111111111111111111111111111111111111111' } });
      }
      if (url.includes('/git/commits/1111111111111111111111111111111111111111')) {
        return mockJson({ tree: { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } });
      }
      if (url.endsWith('/git/trees') && init?.method === 'POST') {
        return mockJson({ sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
      }
      if (url.endsWith('/git/commits') && init?.method === 'POST') {
        return mockJson({ sha: '2222222222222222222222222222222222222222' });
      }
      if (url.includes('/git/refs/heads/main') && init?.method === 'PATCH') {
        return mockJson({ object: { sha: '2222222222222222222222222222222222222222' } });
      }
      return mockJson({ message: `Unhandled URL: ${url}` }, 404);
    }) as typeof fetch;

    try {
      const res = await pushBulkChunkToProvider({
        provider: 'github',
        owner: 'acme',
        repo: 'empty',
        branch: 'main',
        token: 'ghp_test_token_123456',
        commitMessage: 'Bootstrap export',
        files: [{ path: 'reports/summary.json', content: '{}' }],
        commitNow: true,
      });
      assert.equal(seeded, true);
      assert.equal(res.commitSha, '2222222222222222222222222222222222222222');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('pushes mixed UTF-8 and base64 actions on GitLab with create/update detection and start_branch', async () => {
    const origFetch = globalThis.fetch;
    let commitPayload: Record<string, unknown> | null = null;
    let branchExists = true;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/repository/branches/feat')) {
        return branchExists
          ? mockJson({ commit: { id: 'aaaa1111' } })
          : mockJson({ message: '404 Branch Not Found' }, 404);
      }
      if (url.endsWith('/api/v4/projects/org%2Fteam%2Fapp')) {
        return mockJson({ default_branch: 'main' });
      }
      if (url.includes('/repository/branches/main')) {
        return mockJson({ commit: { id: 'main1111' } });
      }
      if (url.includes('/repository/tree?')) {
        return mockJson([{ type: 'blob', path: 'README.md' }], 200, { 'x-next-page': '' });
      }
      if (url.endsWith('/repository/commits') && init?.method === 'POST') {
        commitPayload = JSON.parse(String(init.body));
        return mockJson({ id: 'bbbb2222', web_url: 'https://gitlab.com/org/team/app/-/commit/bbbb2222' });
      }
      return mockJson({ message: `Unhandled URL: ${url}` }, 404);
    }) as typeof fetch;

    try {
      const res = await pushBulkChunkToProvider({
        provider: 'gitlab',
        owner: 'org/team',
        repo: 'app',
        branch: 'feat',
        token: 'glpat-test-token-123456',
        commitMessage: 'GitLab bulk export',
        files: [
          { path: 'README.md', content: '# Updated' },
          { path: 'assets/raw.bin', content: Buffer.from([9, 8, 7]).toString('base64'), encoding: 'base64' },
        ],
        commitNow: true,
      });

      assert.equal(res.commitSha, 'bbbb2222');
      assert.equal(res.committedPerChunk, true);
      const actions = commitPayload?.actions as Array<{ action: string; file_path: string; encoding: string }>;
      assert.equal(actions[0].action, 'update');
      assert.equal(actions[0].encoding, 'text');
      assert.equal(actions[1].action, 'create');
      assert.equal(actions[1].encoding, 'base64');

      branchExists = false;
      await pushBulkChunkToProvider({
        provider: 'gitlab',
        owner: 'org/team',
        repo: 'app',
        branch: 'feat',
        token: 'glpat-test-token-123456',
        commitMessage: 'New branch export',
        files: [{ path: 'new.txt', content: 'hello' }],
        commitNow: true,
      });
      assert.equal(commitPayload?.start_branch, 'main');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('pushes multipart UTF-8 and binary blobs on Bitbucket and redacts errors', async () => {
    const origFetch = globalThis.fetch;
    let headHash = '111111111111';
    let capturedForm: FormData | null = null;
    let failNext = false;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/refs/branches/main')) {
        return mockJson({ target: { hash: headHash } });
      }
      if (url.endsWith('/2.0/repositories/ws/demo/src') && init?.method === 'POST') {
        if (failNext) {
          return mockJson({ error: { message: 'Denied for ATBBsecretToken1234567890' } }, 403);
        }
        capturedForm = init.body as FormData;
        headHash = '222222222222';
        return new Response('', { status: 201 });
      }
      return mockJson({ message: `Unhandled URL: ${url}` }, 404);
    }) as typeof fetch;

    try {
      const res = await pushBulkChunkToProvider({
        provider: 'bitbucket',
        owner: 'ws',
        repo: 'demo',
        branch: 'main',
        token: 'ATBBtestToken123456',
        commitMessage: 'Bitbucket bulk export',
        files: [
          { path: 'README.md', content: '# BB Export' },
          { path: 'assets/data.bin', content: Buffer.from([10, 20, 30]).toString('base64'), encoding: 'base64' },
        ],
        commitNow: true,
      });

      assert.equal(res.commitSha, '222222222222');
      assert.equal(res.committedPerChunk, true);
      assert.ok(capturedForm instanceof FormData);
      const binEntry = capturedForm.get('assets/data.bin') as Blob;
      assert.equal(binEntry.size, 3);
      assert.equal(binEntry.type, 'application/octet-stream');

      failNext = true;
      await assert.rejects(
        () =>
          pushBulkChunkToProvider({
            provider: 'bitbucket',
            owner: 'ws',
            repo: 'demo',
            branch: 'main',
            token: 'ATBBtestToken123456',
            commitMessage: 'Should fail safely',
            files: [{ path: 'fail.txt', content: 'x' }],
            commitNow: true,
          }),
        (err: Error) => !err.message.includes('ATBBsecretToken') && err.message.includes('[REDACTED_TOKEN]'),
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('pushBulkFilesInChunks client orchestration', () => {
  it('chains GitHub chunks into a single atomic commit without adding part suffixes when using repoUrl', async () => {
    const origFetch = globalThis.fetch;
    const bodies: Array<Record<string, unknown>> = [];
    const progressEvents: number[] = [];

    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      const isLast = Boolean(body.commitNow);
      return mockJson({
        ok: true,
        provider: 'github',
        owner: 'acme',
        repo: 'demo',
        branch: 'main',
        repoKey: 'github:acme/demo@main',
        treeSha: `tree${bodies.length}`,
        parentCommitSha: isLast ? 'commitfinal' : 'commitbase',
        commitSha: isLast ? 'commitfinal' : undefined,
        commitUrl: isLast ? 'https://github.com/acme/demo/commit/commitfinal' : undefined,
        commitNow: isLast,
        committedPerChunk: false,
        pushedCount: (body.files as unknown[]).length,
        pushedFiles: (body.files as Array<{ path: string }>).map((f) => f.path),
      });
    }) as typeof fetch;

    try {
      const files: GitBulkPushFile[] = Array.from({ length: 5 }, (_, i) => ({
        path: `src/f${i}.java`,
        content: `class F${i} {}`,
      }));
      const result = await pushBulkFilesInChunks({
        repoUrl: 'https://github.com/acme/demo',
        branch: 'main',
        commitMessage: 'Full APK export',
        files,
        maxFilesPerChunk: 2,
        onProgress: (p) => progressEvents.push(p.pushedSoFar),
      });

      assert.equal(bodies.length, 3);
      assert.equal(bodies[0].commitNow, false);
      assert.equal(bodies[1].baseTreeSha, 'tree1');
      assert.equal(bodies[2].commitNow, true);
      assert.equal(bodies[2].commitMessage, 'Full APK export');
      assert.deepEqual(progressEvents, [2, 4, 5]);
      assert.equal(result.totalChunks, 3);
      assert.equal(result.commitSha, 'commitfinal');
      assert.equal(result.pushedFiles.length, 5);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

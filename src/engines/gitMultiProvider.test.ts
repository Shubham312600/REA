import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cloneRepository,
  deleteGitProviderToken,
  getGitProviderSession,
  getWorkspaceFromSession,
  isValidGitBranch,
  isValidGitOwnerPath,
  isValidGitRepo,
  listWorkspacesInSession,
  parseGitRepoUrl,
  pullRepository,
  pushWorkspaceChanges,
  redactGitError,
  removeWorkspaceFromSession,
  sanitizeGitFilePath,
  saveGitProviderToken,
  saveWorkspaceToSession,
} from '../../server/gitService.ts';
import { REA_AGENT_TOOL_DECLARATIONS, REA_AI_SYSTEM_INSTRUCTION, redactPotentialSecrets } from '../features/ai/reaAgentTools';

function mockJsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
  });
}

describe('Multi-provider Git URL parsing and SSRF protection', () => {
  it('accepts valid HTTPS repository URLs for GitHub, GitLab (nested groups), and Bitbucket', () => {
    const gh = parseGitRepoUrl('https://github.com/octocat/hello-world.git');
    assert.deepEqual(gh, {
      provider: 'github',
      owner: 'octocat',
      repo: 'hello-world',
      fullName: 'octocat/hello-world',
      branch: undefined,
      canonicalUrl: 'https://github.com/octocat/hello-world',
    });

    const ghBranch = parseGitRepoUrl('https://github.com/octocat/hello-world/tree/feat/ai-git');
    assert.equal(ghBranch?.branch, 'feat/ai-git');

    const gl = parseGitRepoUrl('https://gitlab.com/acme/mobile/android/rea-app.git');
    assert.deepEqual(gl, {
      provider: 'gitlab',
      owner: 'acme/mobile/android',
      repo: 'rea-app',
      fullName: 'acme/mobile/android/rea-app',
      branch: undefined,
      canonicalUrl: 'https://gitlab.com/acme/mobile/android/rea-app',
    });

    const glBranch = parseGitRepoUrl('https://gitlab.com/acme/team/rea-app/-/tree/develop');
    assert.equal(glBranch?.owner, 'acme/team');
    assert.equal(glBranch?.repo, 'rea-app');
    assert.equal(glBranch?.branch, 'develop');

    const bb = parseGitRepoUrl('https://bitbucket.org/my-ws/sample-repo');
    assert.deepEqual(bb, {
      provider: 'bitbucket',
      owner: 'my-ws',
      repo: 'sample-repo',
      fullName: 'my-ws/sample-repo',
      branch: undefined,
      canonicalUrl: 'https://bitbucket.org/my-ws/sample-repo',
    });
  });

  it('blocks non-HTTPS schemes, credentials, localhost, private IPs, and non-allowlisted hosts', () => {
    const rejected = [
      'http://github.com/octocat/hello-world',
      'ssh://git@github.com/octocat/hello-world.git',
      'file:///etc/passwd',
      'https://user:pass@github.com/octocat/hello-world',
      'https://127.0.0.1/octocat/hello-world',
      'https://localhost/octocat/hello-world',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/team/repo',
      'https://evil.example.com/owner/repo',
      'https://github.com/octocat/hello-world?token=secret',
      'https://github.com:8443/octocat/hello-world',
    ];
    for (const url of rejected) {
      assert.equal(parseGitRepoUrl(url), null, `Expected URL to be rejected: ${url}`);
    }
  });

  it('validates owner paths, repo names, branch names, and blocks path traversal / .git writes', () => {
    assert.equal(isValidGitOwnerPath('gitlab', 'org/sub/team'), true);
    assert.equal(isValidGitOwnerPath('github', 'org/sub'), false);
    assert.equal(isValidGitRepo('valid-repo.name_1'), true);
    assert.equal(isValidGitRepo('..'), false);
    assert.equal(isValidGitBranch('feature/v2.0'), true);
    assert.equal(isValidGitBranch('../main'), false);
    assert.equal(sanitizeGitFilePath('src/App.tsx'), 'src/App.tsx');
    assert.equal(sanitizeGitFilePath('../secret.txt'), null);
    assert.equal(sanitizeGitFilePath('.git/config'), null);
    assert.equal(sanitizeGitFilePath('a/b/\0c.txt'), null);
  });

  it('redacts GitHub, GitLab, and Bitbucket tokens from error strings', () => {
    const msg =
      'failed auth ghp_1234567890abcdefghij123456 glpat-abcdef1234567890xyz ATBBabcdef1234567890xyz';
    const redacted = redactGitError(msg);
    assert.ok(!redacted.includes('ghp_1234567890'));
    assert.ok(!redacted.includes('glpat-abcdef'));
    assert.ok(!redacted.includes('ATBBabcdef'));
    assert.ok(redacted.includes('[REDACTED_TOKEN]'));
    assert.ok(!redactPotentialSecrets(msg).includes('glpat-abcdef'));
  });
});

describe('Multi-provider Git sessions and mocked clone/pull/push flows', () => {
  it('stores and removes provider tokens and cloned workspaces per session', async () => {
    const sid = 'a'.repeat(64);
    saveGitProviderToken(sid, 'gitlab', 'glpat-mock-test-token-123456', {
      login: 'devuser',
      name: 'Dev User',
      avatarUrl: null,
    });
    assert.equal(getGitProviderSession(sid, 'gitlab')?.user.login, 'devuser');
    deleteGitProviderToken(sid, 'gitlab');
    assert.equal(getGitProviderSession(sid, 'gitlab'), null);
  });

  it('clones, detects updates on pull with conflict preservation, and pushes on GitHub', async () => {
    const origFetch = globalThis.fetch;
    let headSha = '1111111111111111111111111111111111111111';
    let readmeContent = '# Hello v1\n';
    let blobSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    let pushedBody: Record<string, unknown> | null = null;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/repos/acme/demo')) {
        return mockJsonResponse({ default_branch: 'main' });
      }
      if (url.includes('/git/ref/heads/main') && (!init?.method || init.method === 'GET')) {
        return mockJsonResponse({ object: { sha: headSha } });
      }
      if (url.includes(`/git/trees/${headSha}?recursive=1`)) {
        return mockJsonResponse({
          tree: [{ path: 'README.md', type: 'blob', size: readmeContent.length, sha: blobSha }],
          truncated: false,
        });
      }
      if (url.includes(`/git/blobs/${blobSha}`)) {
        return mockJsonResponse({
          encoding: 'base64',
          content: Buffer.from(readmeContent, 'utf8').toString('base64'),
        });
      }
      if (url.includes(`/git/commits/${headSha}`)) {
        return mockJsonResponse({ tree: { sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' } });
      }
      if (url.endsWith('/git/trees') && init?.method === 'POST') {
        return mockJsonResponse({ sha: 'cccccccccccccccccccccccccccccccccccccccc' });
      }
      if (url.endsWith('/git/commits') && init?.method === 'POST') {
        pushedBody = JSON.parse(String(init.body));
        return mockJsonResponse({
          sha: '3333333333333333333333333333333333333333',
          html_url: 'https://github.com/acme/demo/commit/33333333',
        });
      }
      if (url.includes('/git/refs/heads/main') && init?.method === 'PATCH') {
        headSha = '3333333333333333333333333333333333333333';
        return mockJsonResponse({ object: { sha: headSha } });
      }
      return mockJsonResponse({ message: `Unhandled URL: ${url}` }, 404);
    }) as typeof fetch;

    try {
      const sid = 'b'.repeat(64);
      const ws = await cloneRepository({ provider: 'github', owner: 'acme', repo: 'demo' });
      assert.equal(ws.branch, 'main');
      assert.equal(ws.files.get('README.md')?.content, '# Hello v1\n');
      saveWorkspaceToSession(sid, ws);
      assert.equal(listWorkspacesInSession(sid).length, 1);

      // Up-to-date pull
      const noopPull = await pullRepository(ws);
      assert.equal(noopPull.upToDate, true);

      // Local edit + remote move triggers conflict preservation on pull
      const readme = ws.files.get('README.md')!;
      readme.content = '# Local Edit\n';
      readme.dirty = true;
      headSha = '2222222222222222222222222222222222222222';
      blobSha = 'dddddddddddddddddddddddddddddddddddddddd';
      readmeContent = '# Remote Edit\n';

      const conflictPull = await pullRepository(ws);
      assert.deepEqual(conflictPull.conflicts, ['README.md']);
      assert.equal(ws.files.get('README.md')?.content, '# Local Edit\n');

      // Push succeeds after workspace HEAD synced
      const pushRes = await pushWorkspaceChanges({
        workspace: ws,
        token: 'ghp_test_token',
        commitMessage: 'Keep local README edit',
      });
      assert.equal(pushRes.commitSha, '3333333333333333333333333333333333333333');
      assert.equal(pushedBody?.['message'], 'Keep local README edit');
      assert.equal(ws.files.get('README.md')?.dirty, false);

      assert.equal(getWorkspaceFromSession(sid, ws.repoKey)?.repo, 'demo');
      assert.equal(removeWorkspaceFromSession(sid, ws.repoKey), true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('clones and pushes on GitLab REST API v4', async () => {
    const origFetch = globalThis.fetch;
    let postedCommit: Record<string, unknown> | null = null;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/v4/projects/team%2Fapp')) {
        return mockJsonResponse({ default_branch: 'main' });
      }
      if (url.includes('/repository/branches/main')) {
        return mockJsonResponse({ commit: { id: 'abc1234567' } });
      }
      if (url.includes('/repository/tree?')) {
        return mockJsonResponse([{ type: 'blob', path: 'hello.txt', id: 'f1' }], 200, { 'x-next-page': '' });
      }
      if (url.includes('/repository/files/hello.txt/raw?')) {
        return new Response('hello gitlab', { status: 200, headers: { 'Content-Type': 'text/plain' } });
      }
      if (url.endsWith('/repository/commits') && init?.method === 'POST') {
        postedCommit = JSON.parse(String(init.body));
        return mockJsonResponse({ id: 'def7654321', web_url: 'https://gitlab.com/team/app/-/commit/def7654321' });
      }
      return mockJsonResponse({ message: `Unhandled URL: ${url}` }, 404);
    }) as typeof fetch;

    try {
      const ws = await cloneRepository({ provider: 'gitlab', owner: 'team', repo: 'app', token: 'glpat-test' });
      assert.equal(ws.files.get('hello.txt')?.content, 'hello gitlab');
      const f = ws.files.get('hello.txt')!;
      f.content = 'updated gitlab';
      f.dirty = true;
      const pushRes = await pushWorkspaceChanges({
        workspace: ws,
        token: 'glpat-test',
        commitMessage: 'Update hello.txt',
      });
      assert.equal(pushRes.commitSha, 'def7654321');
      assert.equal(postedCommit?.['commit_message'], 'Update hello.txt');
      assert.equal((postedCommit?.['actions'] as Array<{ action: string }>)[0].action, 'update');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('clones and pushes on Bitbucket Cloud API 2.0', async () => {
    const origFetch = globalThis.fetch;
    let headHash = '111111111111';
    let postedFormData = false;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/2.0/repositories/ws/demo')) {
        return mockJsonResponse({ mainbranch: { name: 'main' } });
      }
      if (url.includes('/refs/branches/main')) {
        return mockJsonResponse({ target: { hash: headHash } });
      }
      if (url.includes('/src/111111111111/?pagelen=100')) {
        return mockJsonResponse({
          values: [{ path: 'note.md', type: 'commit_file', size: 10, commit: { hash: '111111111111' } }],
        });
      }
      if (url.endsWith('/src/111111111111/note.md')) {
        return new Response('# Bitbucket', { status: 200, headers: { 'Content-Type': 'text/plain' } });
      }
      if (url.endsWith('/2.0/repositories/ws/demo/src') && init?.method === 'POST') {
        postedFormData = init.body instanceof FormData;
        headHash = '222222222222';
        return new Response('', { status: 201 });
      }
      return mockJsonResponse({ message: `Unhandled URL: ${url}` }, 404);
    }) as typeof fetch;

    try {
      const ws = await cloneRepository({ provider: 'bitbucket', owner: 'ws', repo: 'demo', token: 'ATBBtest' });
      assert.equal(ws.files.get('note.md')?.content, '# Bitbucket');
      const f = ws.files.get('note.md')!;
      f.content = '# Bitbucket Updated';
      f.dirty = true;
      const pushRes = await pushWorkspaceChanges({
        workspace: ws,
        token: 'ATBBtest',
        commitMessage: 'Update note.md',
      });
      assert.equal(postedFormData, true);
      assert.equal(pushRes.commitSha, '222222222222');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('AI agent multi-provider Git tool declarations', () => {
  it('registers all 8 git_* tools and updates system instructions', () => {
    const names = new Set(REA_AGENT_TOOL_DECLARATIONS.map((t) => t.name));
    for (const expected of [
      'git_get_status',
      'git_list_repos',
      'git_clone_repo',
      'git_pull_repo',
      'git_list_cloned_files',
      'git_read_cloned_file',
      'git_write_cloned_file',
      'git_push_changes',
    ]) {
      assert.ok(names.has(expected), `Missing AI tool declaration: ${expected}`);
    }
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /GitHub.*GitLab.*Bitbucket/i);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /git_clone_repo/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /git_pull_repo/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /git_push_changes/);
  });
});

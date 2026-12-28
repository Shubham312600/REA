import { redactPotentialSecrets } from '../src/features/ai/reaAgentTools.ts';
import type { GitHubSessionUser } from './oauthHelpers.ts';

const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_API_HOST = 'api.github.com';
const GITHUB_FETCH_TIMEOUT_MS = 25_000;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,120}$/;

export interface GitHubRepoSummary {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  htmlUrl: string;
  updatedAt: string;
}

export interface GitHubPushFile {
  path: string;
  content: string;
}

export function isValidGithubOwner(owner: unknown): owner is string {
  return typeof owner === 'string' && OWNER_RE.test(owner);
}

export function isValidGithubRepo(repo: unknown): repo is string {
  return typeof repo === 'string' && REPO_RE.test(repo) && repo !== '.' && repo !== '..';
}

export function isValidGithubBranch(branch: unknown): branch is string {
  return (
    typeof branch === 'string' &&
    BRANCH_RE.test(branch) &&
    !branch.startsWith('/') &&
    !branch.endsWith('/') &&
    !branch.includes('..') &&
    !branch.includes('//')
  );
}

/**
 * Validates and normalizes repository file paths to prevent traversal or .git writes.
 */
export function sanitizeGithubFilePath(rawPath: unknown): string | null {
  if (typeof rawPath !== 'string') return null;
  const normalized = rawPath.replace(/\\/g, '/').trim().replace(/^\/+/, '');
  if (!normalized || normalized.length > 320 || /[\0-\x1f\x7f]/.test(normalized)) {
    return null;
  }
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.toLowerCase() === '.git') {
      return null;
    }
  }
  return parts.join('/');
}

async function githubFetch<T>(
  token: string,
  path: string,
  init?: RequestInit,
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; message: string }> {
  const safeUrl = new URL(`${GITHUB_API_BASE}${path.startsWith('/') ? path : `/${path}`}`);
  if (safeUrl.protocol !== 'https:' || safeUrl.hostname !== GITHUB_API_HOST) {
    return { ok: false, status: 400, message: 'Blocked request to non-allowlisted GitHub host.' };
  }

  let res: Response;
  try {
    res = await fetch(safeUrl.toString(), {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(GITHUB_FETCH_TIMEOUT_MS),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'APK-Inspector-Studio-REA',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Failed to reach GitHub API.';
    return { ok: false, status: 502, message: redactPotentialSecrets(raw).slice(0, 320) };
  }

  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message?: unknown }).message)
        : `GitHub API returned HTTP ${res.status}.`;
    return { ok: false, status: res.status, message: redactPotentialSecrets(errMsg).slice(0, 320) };
  }

  return { ok: true, status: res.status, data: json as T };
}

export async function fetchGitHubUser(token: string): Promise<GitHubSessionUser> {
  const res = await githubFetch<{ login: string; name?: string | null; avatar_url?: string | null }>(
    token,
    '/user',
  );
  if (!res.ok || !res.data?.login) {
    throw new Error(res.ok ? 'GitHub user profile missing login.' : res.message);
  }
  return {
    login: res.data.login,
    name: typeof res.data.name === 'string' ? res.data.name : null,
    avatarUrl: typeof res.data.avatar_url === 'string' ? res.data.avatar_url : null,
  };
}

export async function listGitHubRepos(token: string): Promise<GitHubRepoSummary[]> {
  const res = await githubFetch<
    Array<{
      id: number;
      name: string;
      full_name: string;
      owner?: { login?: string };
      private: boolean;
      default_branch: string;
      html_url: string;
      updated_at: string;
    }>
  >(token, '/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator');

  if (!res.ok) {
    throw new Error(res.message);
  }

  return (Array.isArray(res.data) ? res.data : []).map((r) => ({
    id: r.id,
    name: r.name,
    fullName: r.full_name,
    owner: r.owner?.login || r.full_name.split('/')[0] || '',
    private: Boolean(r.private),
    defaultBranch: r.default_branch || 'main',
    htmlUrl: r.html_url,
    updatedAt: r.updated_at,
  }));
}

export async function createGitHubRepo(
  token: string,
  params: { name: string; description?: string; isPrivate?: boolean },
): Promise<GitHubRepoSummary> {
  if (!isValidGithubRepo(params.name)) {
    throw new Error('Invalid repository name.');
  }
  const res = await githubFetch<{
    id: number;
    name: string;
    full_name: string;
    owner?: { login?: string };
    private: boolean;
    default_branch: string;
    html_url: string;
    updated_at: string;
  }>(token, '/user/repos', {
    method: 'POST',
    body: JSON.stringify({
      name: params.name,
      description: (params.description || '').slice(0, 300),
      private: params.isPrivate !== false,
      auto_init: true,
    }),
  });

  if (!res.ok) {
    throw new Error(res.message);
  }

  return {
    id: res.data.id,
    name: res.data.name,
    fullName: res.data.full_name,
    owner: res.data.owner?.login || res.data.full_name.split('/')[0] || '',
    private: Boolean(res.data.private),
    defaultBranch: res.data.default_branch || 'main',
    htmlUrl: res.data.html_url,
    updatedAt: res.data.updated_at,
  };
}

export async function pushChunkToGitHub(
  token: string,
  params: {
    owner: string;
    repo: string;
    branch: string;
    commitMessage: string;
    files: GitHubPushFile[];
    baseTreeSha?: string;
    parentCommitSha?: string;
    commitNow: boolean;
  },
): Promise<{
  treeSha: string;
  parentCommitSha: string;
  commitSha?: string;
  commitUrl?: string;
  pushedCount: number;
}> {
  const { owner, repo, branch } = params;
  const repoBase = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  let baseTreeSha = params.baseTreeSha;
  let parentCommitSha = params.parentCommitSha;

  if (!baseTreeSha || !parentCommitSha) {
    const refRes = await githubFetch<{ object?: { sha?: string } }>(
      token,
      `${repoBase}/git/ref/heads/${encodeURIComponent(branch)}`,
    );

    if (refRes.ok && refRes.data?.object?.sha) {
      parentCommitSha = refRes.data.object.sha;
      const commitRes = await githubFetch<{ tree?: { sha?: string } }>(
        token,
        `${repoBase}/git/commits/${parentCommitSha}`,
      );
      if (!commitRes.ok || !commitRes.data?.tree?.sha) {
        throw new Error(commitRes.ok ? 'Unable to read base tree.' : commitRes.message);
      }
      baseTreeSha = commitRes.data.tree.sha;
    } else if (refRes.status === 404 || refRes.status === 409) {
      // Branch missing or repository completely empty — check repo default branch first
      const repoRes = await githubFetch<{ default_branch?: string }>(token, repoBase);
      const defaultBranch = repoRes.ok && repoRes.data?.default_branch ? repoRes.data.default_branch : 'main';
      const defaultRef = await githubFetch<{ object?: { sha?: string } }>(
        token,
        `${repoBase}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
      );

      if (defaultRef.ok && defaultRef.data?.object?.sha) {
        parentCommitSha = defaultRef.data.object.sha;
        const commitRes = await githubFetch<{ tree?: { sha?: string } }>(
          token,
          `${repoBase}/git/commits/${parentCommitSha}`,
        );
        if (!commitRes.ok || !commitRes.data?.tree?.sha) {
          throw new Error(commitRes.ok ? 'Unable to read default branch tree.' : commitRes.message);
        }
        baseTreeSha = commitRes.data.tree.sha;
        // Create target branch from default branch SHA if different
        if (branch !== defaultBranch) {
          const createRefRes = await githubFetch(token, `${repoBase}/git/refs`, {
            method: 'POST',
            body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: parentCommitSha }),
          });
          if (!createRefRes.ok) {
            throw new Error(createRefRes.message);
          }
        }
      } else {
        // Completely empty repository: bootstrap an initial commit via Contents API
        const seedContent = Buffer.from(
          `# ${repo}\n\nInitialized by APK Inspector Studio (REA).\n`,
          'utf8',
        ).toString('base64');
        const seedRes = await githubFetch<{ commit?: { sha?: string } }>(
          token,
          `${repoBase}/contents/README.md`,
          {
            method: 'PUT',
            body: JSON.stringify({
              message: 'Initial commit (REA workspace)',
              content: seedContent,
              branch,
            }),
          },
        );
        if (!seedRes.ok || !seedRes.data?.commit?.sha) {
          throw new Error(seedRes.ok ? 'Failed to bootstrap empty repository.' : seedRes.message);
        }
        parentCommitSha = seedRes.data.commit.sha;
        const commitRes = await githubFetch<{ tree?: { sha?: string } }>(
          token,
          `${repoBase}/git/commits/${parentCommitSha}`,
        );
        if (!commitRes.ok || !commitRes.data?.tree?.sha) {
          throw new Error(commitRes.ok ? 'Unable to read bootstrapped tree.' : commitRes.message);
        }
        baseTreeSha = commitRes.data.tree.sha;
      }
    } else {
      throw new Error(!refRes.ok ? refRes.message : 'Unable to resolve branch ref.');
    }
  }

  const treeEntries = params.files.map((file) => ({
    path: file.path,
    mode: '100644' as const,
    type: 'blob' as const,
    content: file.content,
  }));

  const treeRes = await githubFetch<{ sha?: string }>(token, `${repoBase}/git/trees`, {
    method: 'POST',
    body: JSON.stringify({
      base_tree: baseTreeSha,
      tree: treeEntries,
    }),
  });

  if (!treeRes.ok || !treeRes.data?.sha) {
    throw new Error(treeRes.ok ? 'GitHub did not return a tree SHA.' : treeRes.message);
  }

  const newTreeSha = treeRes.data.sha;
  if (!params.commitNow) {
    return {
      treeSha: newTreeSha,
      parentCommitSha,
      pushedCount: treeEntries.length,
    };
  }

  const commitRes = await githubFetch<{ sha?: string; html_url?: string }>(
    token,
    `${repoBase}/git/commits`,
    {
      method: 'POST',
      body: JSON.stringify({
        message: params.commitMessage.slice(0, 500) || 'Sync decompiled APK & edits from REA',
        tree: newTreeSha,
        parents: [parentCommitSha],
      }),
    },
  );

  if (!commitRes.ok || !commitRes.data?.sha) {
    throw new Error(commitRes.ok ? 'GitHub did not return a commit SHA.' : commitRes.message);
  }

  const commitSha = commitRes.data.sha;
  const updateRefRes = await githubFetch(
    token,
    `${repoBase}/git/refs/heads/${encodeURIComponent(branch)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ sha: commitSha, force: false }),
    },
  );

  if (!updateRefRes.ok) {
    throw new Error(updateRefRes.message);
  }

  return {
    treeSha: newTreeSha,
    parentCommitSha: commitSha,
    commitSha,
    commitUrl:
      commitRes.data.html_url ||
      `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commit/${commitSha}`,
    pushedCount: treeEntries.length,
  };
}

import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  FileCode2,
  FolderGit2,
  GitBranch,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  AlertTriangle,
  FileDiff,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  GIT_PROVIDER_LABELS,
  cloneGitRepository,
  connectGitProvider,
  createGitTaskBranch,
  disconnectGitProvider,
  fetchGitStatus,
  fetchGitWorkspaceDiff,
  fetchProviderRepos,
  listClonedGitFiles,
  pullGitRepository,
  pushClonedGitChanges,
  readClonedGitFile,
  removeClonedGitRepo,
  rollbackGitWorkspace,
  writeClonedGitFile,
  type ClonedFileSummary,
  type ClonedRepoSummary,
  type GitProvider,
  type GitProviderStatus,
  type GitRepoSummary,
  type GitWorkspaceDiffResponse,
} from '../../features/git/gitClient';
import { MultiAgentApiClient } from '../../features/ai/multiAgent/multiAgentClient';
import { getFirebaseIdTokenOrNull } from '../../lib/firebase';
import { SafeGitChangesetsPanel } from './SafeGitChangesetsPanel';

interface GitRepositoryManagerCardProps {
  onMessage?: (message: string) => void;
}

const PROVIDERS: readonly GitProvider[] = ['github', 'gitlab', 'bitbucket'];

const EMPTY_PROVIDER_STATUS: Record<GitProvider, GitProviderStatus> = {
  github: { connected: false, source: null, user: null },
  gitlab: { connected: false, source: null, user: null },
  bitbucket: { connected: false, source: null, user: null },
};

export const GitRepositoryManagerCard: React.FC<GitRepositoryManagerCardProps> = ({
  onMessage,
}) => {
  const [activeProvider, setActiveProvider] = useState<GitProvider>('github');
  const [providerStatus, setProviderStatus] =
    useState<Record<GitProvider, GitProviderStatus>>(EMPTY_PROVIDER_STATUS);
  const [clonedRepos, setClonedRepos] = useState<ClonedRepoSummary[]>([]);
  const [availableRepos, setAvailableRepos] = useState<GitRepoSummary[]>([]);
  const [tokenInput, setTokenInput] = useState('');
  const [repoUrlInput, setRepoUrlInput] = useState('');
  const [branchInput, setBranchInput] = useState('');
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  // Active workspace file explorer & editor
  const [selectedRepoKey, setSelectedRepoKey] = useState<string | null>(null);
  const [repoFiles, setRepoFiles] = useState<ClonedFileSummary[]>([]);
  const [deletedPaths, setDeletedPaths] = useState<string[]>([]);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [editorDirtyLocal, setEditorDirtyLocal] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [commitMessage, setCommitMessage] = useState('Update files from APK Inspector Studio (REA)');
  const [diffPreview, setDiffPreview] = useState<GitWorkspaceDiffResponse | null>(null);
  const [lastPushSha, setLastPushSha] = useState<string | null>(null);
  const [lastPushUrl, setLastPushUrl] = useState<string | null>(null);
  const [changesetsRefreshNonce, setChangesetsRefreshNonce] = useState(0);

  const activeStatus = providerStatus[activeProvider];
  const selectedRepo = clonedRepos.find((r) => r.repoKey === selectedRepoKey) ?? null;

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    setErrorText(null);
    try {
      const status = await fetchGitStatus();
      setProviderStatus(status.providers);
      setClonedRepos(status.clonedRepos);
      setSelectedRepoKey((prev) =>
        prev && status.clonedRepos.some((r) => r.repoKey === prev)
          ? prev
          : status.clonedRepos[0]?.repoKey ?? null,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Unable to reach Git server endpoints.');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    setAvailableRepos([]);
  }, [activeProvider]);

  const loadFilesForRepo = useCallback(async (repoKey: string) => {
    try {
      const res = await listClonedGitFiles(repoKey);
      setRepoFiles(res.files);
      setDeletedPaths(res.deletedPaths);
      setClonedRepos((prev) => prev.map((r) => (r.repoKey === repoKey ? res.repo : r)));
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Unable to load workspace files.');
    }
  }, []);

  useEffect(() => {
    if (!selectedRepoKey) {
      setRepoFiles([]);
      setDeletedPaths([]);
      setSelectedFilePath(null);
      setEditorContent('');
      setEditorDirtyLocal(false);
      return;
    }
    void loadFilesForRepo(selectedRepoKey);
  }, [selectedRepoKey, loadFilesForRepo]);

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = tokenInput.trim();
    if (!token) {
      setErrorText(`Enter a ${GIT_PROVIDER_LABELS[activeProvider]} personal access token.`);
      return;
    }
    setBusyAction('connect');
    setErrorText(null);
    try {
      const res = await connectGitProvider(activeProvider, token);
      setTokenInput(''); // Immediately wipe raw token from React state
      setProviderStatus((prev) => ({
        ...prev,
        [activeProvider]: { connected: true, source: 'git_session', user: res.user },
      }));
      onMessage?.(`Connected ${GIT_PROVIDER_LABELS[activeProvider]} as @${res.user.login}`);
    } catch (err) {
      setTokenInput('');
      setErrorText(err instanceof Error ? err.message : 'Connection failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async () => {
    setBusyAction('disconnect');
    setErrorText(null);
    try {
      await disconnectGitProvider(activeProvider);
      setProviderStatus((prev) => ({
        ...prev,
        [activeProvider]: { connected: false, source: null, user: null },
      }));
      setAvailableRepos([]);
      onMessage?.(`Disconnected ${GIT_PROVIDER_LABELS[activeProvider]}.`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Disconnect failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleLoadRepos = async () => {
    setBusyAction('repos');
    setErrorText(null);
    try {
      const list = await fetchProviderRepos(activeProvider);
      setAvailableRepos(list);
      onMessage?.(`Loaded ${list.length} ${GIT_PROVIDER_LABELS[activeProvider]} repositories.`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Could not load repositories.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClone = async (urlOverride?: string, branchOverride?: string) => {
    const repoUrl = (urlOverride ?? repoUrlInput).trim();
    const branch = (branchOverride ?? branchInput).trim() || undefined;
    if (!repoUrl) {
      setErrorText('Enter an HTTPS repository URL on github.com, gitlab.com, or bitbucket.org.');
      return;
    }
    setBusyAction('clone');
    setErrorText(null);
    try {
      const res = await cloneGitRepository({ repoUrl, branch });
      setClonedRepos((prev) => {
        const filtered = prev.filter((r) => r.repoKey !== res.repo.repoKey);
        return [res.repo, ...filtered];
      });
      setSelectedRepoKey(res.repo.repoKey);
      setRepoFiles(res.files);
      setDeletedPaths([]);
      setSelectedFilePath(null);
      setEditorContent('');
      setEditorDirtyLocal(false);
      onMessage?.(`Cloned ${res.repo.fullName}@${res.repo.branch} (${res.repo.fileCount} files).`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Clone failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePull = async (repoKey: string) => {
    setBusyAction(`pull:${repoKey}`);
    setErrorText(null);
    try {
      const res = await pullGitRepository(repoKey);
      setClonedRepos((prev) => prev.map((r) => (r.repoKey === repoKey ? res.summary : r)));
      if (selectedRepoKey === repoKey) {
        await loadFilesForRepo(repoKey);
      }
      const msg = res.upToDate
        ? `${res.summary.fullName} is already up to date.`
        : `Pulled ${res.summary.fullName}: +${res.added.length} ~${res.modified.length} -${res.removed.length}${res.conflicts.length ? ` (${res.conflicts.length} conflict)` : ''}.`;
      onMessage?.(msg);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Pull failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePush = async (repoKey: string) => {
    setBusyAction(`push:${repoKey}`);
    setErrorText(null);
    try {
      const res = await pushClonedGitChanges({
        repoKey,
        commitMessage: commitMessage.trim() || 'Update files from APK Inspector Studio (REA)',
      });
      setClonedRepos((prev) => prev.map((r) => (r.repoKey === repoKey ? res.summary : r)));
      if (selectedRepoKey === repoKey) {
        await loadFilesForRepo(repoKey);
      }
      onMessage?.(
        `Pushed ${res.pushedFiles.length + res.deletedFiles.length} change(s) (${res.commitSha.slice(0, 7) || 'ok'}).`,
      );
      if (res.commitSha) {
        setLastPushSha(res.commitSha);
        setLastPushUrl(res.commitUrl || null);
      }
      setDiffPreview(null);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Push failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateTaskBranch = async (repoKey: string) => {
    setBusyAction(`branch:${repoKey}`);
    setErrorText(null);
    try {
      const res = await createGitTaskBranch({ repoKey });
      setClonedRepos((prev) => {
        const filtered = prev.filter((r) => r.repoKey !== res.repo.repoKey);
        return [res.repo, ...filtered];
      });
      setSelectedRepoKey(res.repo.repoKey);
      setDiffPreview(null);
      onMessage?.(
        `Created isolated task branch ${res.taskBranch} from ${res.baseBranch} (${res.baseCommitSha ? res.baseCommitSha.slice(0, 7) : 'base'}).`,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Failed to create isolated task branch.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleInspectDiff = async (repoKey: string) => {
    setBusyAction(`diff:${repoKey}`);
    setErrorText(null);
    try {
      const preview = await fetchGitWorkspaceDiff(repoKey);
      setDiffPreview(preview);
      onMessage?.(
        `Loaded diff preview: +${preview.addedPaths.length} ~${preview.modifiedPaths.length} -${preview.deletedPaths.length} (${preview.safetyReport.safeToApply ? 'safety check passed' : 'blocked findings'}).`,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Failed to inspect diff and safety.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRollback = async (repoKey: string) => {
    setBusyAction(`rollback:${repoKey}`);
    setErrorText(null);
    try {
      const res = await rollbackGitWorkspace(repoKey);
      setClonedRepos((prev) => prev.map((r) => (r.repoKey === repoKey ? res.repo : r)));
      if (selectedRepoKey === repoKey) {
        await loadFilesForRepo(repoKey);
      }
      setDiffPreview(null);
      onMessage?.(
        `Rolled back cleanly (${res.restoredCount} restored, ${res.deletedAddedCount} added file(s) removed).`,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Rollback blocked to protect newer edits.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemove = async (repoKey: string) => {
    setBusyAction(`remove:${repoKey}`);
    setErrorText(null);
    try {
      await removeClonedGitRepo(repoKey);
      setClonedRepos((prev) => {
        const next = prev.filter((r) => r.repoKey !== repoKey);
        if (selectedRepoKey === repoKey) {
          setSelectedRepoKey(next[0]?.repoKey ?? null);
        }
        return next;
      });
      onMessage?.('Removed cloned repository from session workspace.');
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Failed to remove workspace.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenFile = async (path: string) => {
    if (!selectedRepoKey) return;
    setBusyAction(`read:${path}`);
    setErrorText(null);
    try {
      const file = await readClonedGitFile(selectedRepoKey, path);
      setSelectedFilePath(file.path);
      setEditorContent(file.content);
      setEditorDirtyLocal(false);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Failed to open file.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveFile = async () => {
    if (!selectedRepoKey || !selectedFilePath) return;
    setBusyAction('save');
    setErrorText(null);
    try {
      const res = await writeClonedGitFile({
        repoKey: selectedRepoKey,
        path: selectedFilePath,
        content: editorContent,
      });
      setClonedRepos((prev) => prev.map((r) => (r.repoKey === selectedRepoKey ? res.repo : r)));
      await loadFilesForRepo(selectedRepoKey);
      setEditorDirtyLocal(false);
      onMessage?.(`Staged ${selectedFilePath} for push.`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Failed to stage file.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateFile = async () => {
    const cleanPath = newFilePath.trim();
    if (!selectedRepoKey || !cleanPath) return;
    setBusyAction('create');
    setErrorText(null);
    try {
      await writeClonedGitFile({ repoKey: selectedRepoKey, path: cleanPath, content: '' });
      setNewFilePath('');
      await loadFilesForRepo(selectedRepoKey);
      setSelectedFilePath(cleanPath);
      setEditorContent('');
      setEditorDirtyLocal(false);
      onMessage?.(`Created ${cleanPath} in workspace.`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Failed to create file.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteFile = async (path: string) => {
    if (!selectedRepoKey) return;
    setBusyAction(`delete:${path}`);
    setErrorText(null);
    try {
      await writeClonedGitFile({ repoKey: selectedRepoKey, path, action: 'delete' });
      if (selectedFilePath === path) {
        setSelectedFilePath(null);
        setEditorContent('');
        setEditorDirtyLocal(false);
      }
      await loadFilesForRepo(selectedRepoKey);
      onMessage?.(`Staged deletion of ${path}.`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Failed to stage deletion.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-ink-primary flex items-center gap-2">
            <FolderGit2 className="h-4 w-4 text-primary shrink-0" />
            <span>GitHub, GitLab &amp; Bitbucket Workspace</span>
          </div>
          <p className="text-xs text-ink-secondary leading-relaxed mt-0.5">
            Clone, pull, edit, and push repositories over HTTPS directly through the server session. Tokens are kept strictly in server memory and never stored in the browser.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshStatus()}
          disabled={loadingStatus}
          className="rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-primary hover:border-primary/50 flex items-center gap-1.5 shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Provider selector */}
      <div className="grid grid-cols-3 gap-2">
        {PROVIDERS.map((p) => {
          const st = providerStatus[p];
          const selected = activeProvider === p;
          return (
            <button
              key={p}
              type="button"
              onClick={() => {
                setActiveProvider(p);
                setErrorText(null);
              }}
              className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                selected
                  ? 'border-primary bg-primary/10 text-ink-primary'
                  : 'border-outline-variant bg-surface text-ink-secondary hover:border-primary/40 hover:text-ink-primary'
              }`}
            >
              <div className="text-xs font-semibold">{GIT_PROVIDER_LABELS[p]}</div>
              <div className="text-[11px] truncate mt-0.5 flex items-center gap-1">
                {st.connected ? (
                  <>
                    <CheckCircle2 className="h-3 w-3 text-ready shrink-0" />
                    <span className="truncate text-ready">@{st.user?.login}</span>
                  </>
                ) : (
                  <span className="text-ink-secondary">Not connected</span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Connection box for selected provider */}
      <div className="rounded-lg border border-outline-variant bg-surface p-3 flex flex-col gap-2.5">
        {activeStatus.connected ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-ink-primary flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-ready shrink-0" />
                <span>
                  Connected to {GIT_PROVIDER_LABELS[activeProvider]} as @{activeStatus.user?.login}
                </span>
              </div>
              <div className="text-[11px] text-ink-secondary mt-0.5">
                {activeStatus.source === 'github_oauth'
                  ? 'Using your active GitHub OAuth session.'
                  : 'Session token held in server memory only.'}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleLoadRepos()}
                disabled={busyAction === 'repos'}
                className="rounded-lg border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-medium text-ink-primary hover:border-primary/50 flex items-center gap-1.5"
              >
                {busyAction === 'repos' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <GitBranch className="h-3.5 w-3.5" />
                )}
                List Repos
              </button>
              <button
                type="button"
                onClick={() => void handleDisconnect()}
                disabled={busyAction === 'disconnect'}
                className="rounded-lg border border-outline-variant bg-surface-low px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:text-error hover:border-error/50 flex items-center gap-1.5"
              >
                <LogOut className="h-3.5 w-3.5" />
                Disconnect
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleConnect(e)} className="flex flex-col gap-2">
            <div className="text-xs font-medium text-ink-primary flex items-center gap-1.5">
              <KeyRound className="h-3.5 w-3.5 text-primary shrink-0" />
              <span>Connect {GIT_PROVIDER_LABELS[activeProvider]} access token</span>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="password"
                autoComplete="off"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder={`Paste ${GIT_PROVIDER_LABELS[activeProvider]} personal access token`}
                aria-label={`${GIT_PROVIDER_LABELS[activeProvider]} personal access token`}
                className="flex-1 min-w-0 rounded-lg border border-outline-variant bg-surface-low px-3 py-2 text-xs text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <button
                type="submit"
                disabled={busyAction === 'connect'}
                className="rounded-lg bg-primary text-on-primary px-4 py-2 text-xs font-semibold hover:opacity-90 disabled:opacity-60 flex items-center justify-center gap-1.5 shrink-0"
              >
                {busyAction === 'connect' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Connect
              </button>
            </div>
            <p className="text-[11px] text-ink-secondary">
              {activeProvider === 'github'
                ? 'Public repositories can be cloned without a token. Sign in with GitHub OAuth above or connect a repo-scoped token for private repos and pushes.'
                : `Required for listing private ${GIT_PROVIDER_LABELS[activeProvider]} repositories and pushing commits. Sent directly to the server session and cleared from this form.`}
            </p>
          </form>
        )}

        {availableRepos.length > 0 && (
          <div className="border-t border-outline-variant/60 pt-2.5 flex flex-col gap-1.5 max-h-44 overflow-y-auto">
            {availableRepos.map((repo) => (
              <div
                key={repo.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-outline-variant/60 bg-surface-low px-2.5 py-1.5"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-ink-primary truncate">{repo.fullName}</div>
                  <div className="text-[11px] text-ink-secondary font-mono-code truncate">
                    {repo.defaultBranch} · {repo.private ? 'Private' : 'Public'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setRepoUrlInput(repo.htmlUrl);
                    setBranchInput(repo.defaultBranch);
                    void handleClone(repo.htmlUrl, repo.defaultBranch);
                  }}
                  disabled={busyAction === 'clone'}
                  className="rounded-md bg-primary-container text-on-primary-container px-2.5 py-1 text-[11px] font-semibold hover:opacity-90 shrink-0"
                >
                  Clone
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Clone by URL */}
      <div className="rounded-lg border border-outline-variant bg-surface p-3 flex flex-col gap-2">
        <div className="text-xs font-semibold text-ink-primary">Clone by HTTPS Repository URL</div>
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="url"
            value={repoUrlInput}
            onChange={(e) => setRepoUrlInput(e.target.value)}
            placeholder="https://github.com/owner/repo or gitlab.com / bitbucket.org"
            aria-label="Repository HTTPS URL"
            className="flex-1 min-w-0 rounded-lg border border-outline-variant bg-surface-low px-3 py-2 text-xs font-mono-code text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:ring-2 focus:ring-primary"
          />
          <input
            type="text"
            value={branchInput}
            onChange={(e) => setBranchInput(e.target.value)}
            placeholder="Branch (optional)"
            aria-label="Branch name"
            className="w-full sm:w-36 rounded-lg border border-outline-variant bg-surface-low px-3 py-2 text-xs font-mono-code text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:ring-2 focus:ring-primary"
          />
          <button
            type="button"
            onClick={() => void handleClone()}
            disabled={busyAction === 'clone'}
            className="rounded-lg bg-primary text-on-primary px-4 py-2 text-xs font-semibold hover:opacity-90 disabled:opacity-60 flex items-center justify-center gap-1.5 shrink-0"
          >
            {busyAction === 'clone' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ArrowDownToLine className="h-3.5 w-3.5" />
            )}
            Clone
          </button>
        </div>
      </div>

      {errorText && (
        <div className="rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-xs text-error flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span className="break-words">{errorText}</span>
        </div>
      )}

      {/* Cloned workspace repos */}
      <div className="flex flex-col gap-2.5">
        <div className="text-xs font-semibold text-ink-primary">
          Cloned Workspace ({clonedRepos.length})
        </div>
        {clonedRepos.length === 0 ? (
          <div className="rounded-lg border border-dashed border-outline-variant p-3 text-xs text-ink-secondary">
            No repositories cloned in this session yet. Clone a public repository URL or connect an account above, or ask the AI agent to clone one for you.
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {clonedRepos.map((repo) => {
              const isSelected = repo.repoKey === selectedRepoKey;
              return (
                <div
                  key={repo.repoKey}
                  className={`rounded-lg border p-3 flex flex-col gap-2 ${
                    isSelected ? 'border-primary bg-primary/5' : 'border-outline-variant bg-surface'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedRepoKey(repo.repoKey)}
                      className="min-w-0 text-left flex-1"
                    >
                      <div className="text-xs font-semibold text-ink-primary truncate">
                        {GIT_PROVIDER_LABELS[repo.provider]} · {repo.fullName}
                      </div>
                      <div className="text-[11px] font-mono-code text-ink-secondary mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5">
                        <span>{repo.branch}</span>
                        <span>HEAD {repo.headCommitSha ? repo.headCommitSha.slice(0, 7) : 'empty'}</span>
                        <span>{repo.fileCount} files</span>
                        {repo.dirtyCount + repo.deletedCount > 0 && (
                          <span className="text-primary font-semibold">
                            {repo.dirtyCount + repo.deletedCount} modified
                          </span>
                        )}
                        {repo.conflictCount > 0 && (
                          <span className="text-error font-semibold">
                            {repo.conflictCount} conflict
                          </span>
                        )}
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handlePull(repo.repoKey)}
                        disabled={busyAction === `pull:${repo.repoKey}`}
                        className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-[11px] font-semibold text-ink-primary hover:border-primary/50 flex items-center gap-1"
                      >
                        <ArrowDownToLine className="h-3 w-3" />
                        Pull
                      </button>
                      <button
                        type="button"
                        onClick={() => void handlePush(repo.repoKey)}
                        disabled={
                          busyAction === `push:${repo.repoKey}` ||
                          repo.dirtyCount + repo.deletedCount === 0
                        }
                        className="rounded-md bg-primary text-on-primary px-2.5 py-1.5 text-[11px] font-semibold hover:opacity-90 disabled:opacity-45 flex items-center gap-1"
                      >
                        <ArrowUpFromLine className="h-3 w-3" />
                        Push
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemove(repo.repoKey)}
                        aria-label={`Remove ${repo.fullName}`}
                        className="rounded-md border border-outline-variant bg-surface-low p-1.5 text-ink-secondary hover:text-error hover:border-error/50"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected repo file editor + commit message */}
      {selectedRepo && (
        <div className="rounded-lg border border-outline-variant bg-surface p-3 flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="text-xs font-semibold text-ink-primary truncate">
              Files in {selectedRepo.fullName} ({repoFiles.length})
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newFilePath}
                onChange={(e) => setNewFilePath(e.target.value)}
                placeholder="path/to/new-file.txt"
                aria-label="New file path"
                className="flex-1 min-w-0 sm:w-48 rounded-md border border-outline-variant bg-surface-low px-2 py-1 text-[11px] font-mono-code text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <button
                type="button"
                onClick={() => void handleCreateFile()}
                disabled={!newFilePath.trim() || busyAction === 'create'}
                className="rounded-md border border-outline-variant bg-surface-low px-2 py-1 text-[11px] font-semibold text-ink-primary hover:border-primary/50 flex items-center gap-1 shrink-0 disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                Add
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="max-h-56 overflow-y-auto rounded-md border border-outline-variant/70 bg-surface-low divide-y divide-outline-variant/40">
              {repoFiles.map((file) => (
                <div
                  key={file.path}
                  className={`flex items-center justify-between gap-1 px-2 py-1.5 text-[11px] ${
                    selectedFilePath === file.path
                      ? 'bg-primary/15 text-ink-primary font-medium'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void handleOpenFile(file.path)}
                    className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
                  >
                    <FileCode2 className="h-3 w-3 shrink-0" />
                    <span className="truncate font-mono-code">{file.path}</span>
                    {file.dirty && <span className="text-primary font-bold shrink-0">*</span>}
                    {file.conflict && <span className="text-error font-bold shrink-0">!</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteFile(file.path)}
                    aria-label={`Delete ${file.path}`}
                    className="text-ink-secondary hover:text-error p-0.5 shrink-0"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
              {deletedPaths.map((p) => (
                <div key={`del:${p}`} className="px-2 py-1.5 text-[11px] font-mono-code text-error line-through truncate">
                  {p} (deleted)
                </div>
              ))}
            </div>

            <div className="md:col-span-2 flex flex-col gap-2">
              {selectedFilePath ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono-code text-ink-primary truncate">
                      {selectedFilePath}
                      {editorDirtyLocal ? ' (unsaved)' : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleSaveFile()}
                      disabled={busyAction === 'save'}
                      className="rounded-md bg-primary text-on-primary px-2.5 py-1 text-[11px] font-semibold hover:opacity-90 flex items-center gap-1 shrink-0"
                    >
                      <Save className="h-3 w-3" />
                      Stage Edit
                    </button>
                  </div>
                  <textarea
                    value={editorContent}
                    onChange={(e) => {
                      setEditorContent(e.target.value);
                      setEditorDirtyLocal(true);
                    }}
                    aria-label={`Edit ${selectedFilePath}`}
                    className="h-48 w-full rounded-md border border-outline-variant bg-surface-low p-2.5 font-mono-code text-xs text-ink-primary focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </>
              ) : (
                <div className="h-48 rounded-md border border-dashed border-outline-variant flex items-center justify-center text-xs text-ink-secondary p-4 text-center">
                  Select a file to view or edit it, then click Stage Edit and Push.
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-outline-variant/60">
            <button
              type="button"
              onClick={() => void handleCreateTaskBranch(selectedRepo.repoKey)}
              disabled={busyAction === `branch:${selectedRepo.repoKey}`}
              className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-[11px] font-semibold text-ink-primary hover:border-primary/50 flex items-center gap-1 disabled:opacity-45"
            >
              <GitBranch className="h-3 w-3" />
              New Task Branch
            </button>
            <button
              type="button"
              onClick={() => void handleInspectDiff(selectedRepo.repoKey)}
              disabled={busyAction === `diff:${selectedRepo.repoKey}`}
              className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-[11px] font-semibold text-ink-primary hover:border-primary/50 flex items-center gap-1 disabled:opacity-45"
            >
              <FileDiff className="h-3 w-3" />
              Inspect Diff &amp; Safety
            </button>
            <button
              type="button"
              onClick={() => void handleRollback(selectedRepo.repoKey)}
              disabled={
                busyAction === `rollback:${selectedRepo.repoKey}` ||
                selectedRepo.dirtyCount + selectedRepo.deletedCount === 0
              }
              className="rounded-md border border-outline-variant bg-surface-low px-2.5 py-1.5 text-[11px] font-semibold text-ink-secondary hover:text-error hover:border-error/50 flex items-center gap-1 disabled:opacity-45"
            >
              <RotateCcw className="h-3 w-3" />
              Rollback
            </button>
            {lastPushSha && (
              <span className="text-[11px] font-mono-code text-ready ml-auto truncate">
                Pushed SHA:{' '}
                {lastPushUrl ? (
                  <a
                    href={lastPushUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="underline hover:opacity-80"
                  >
                    {lastPushSha.slice(0, 7)}
                  </a>
                ) : (
                  lastPushSha.slice(0, 7)
                )}
              </span>
            )}
          </div>

          {diffPreview && (
            <div className="rounded-lg border border-outline-variant bg-surface-low p-2.5 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] font-semibold text-ink-primary flex items-center gap-1.5">
                  {diffPreview.safetyReport.safeToApply ? (
                    <ShieldCheck className="h-3.5 w-3.5 text-ready shrink-0" />
                  ) : (
                    <ShieldAlert className="h-3.5 w-3.5 text-error shrink-0" />
                  )}
                  <span>
                    {diffPreview.safetyReport.safeToApply
                      ? 'Patch safety passed — applied in isolated workspace'
                      : 'Push blocked by patch safety policy'}
                  </span>
                </div>
                <span className="text-[10px] font-mono-code text-ink-secondary">
                  {diffPreview.baseBranch} → {diffPreview.taskBranch} · base{' '}
                  {diffPreview.baseCommitSha ? diffPreview.baseCommitSha.slice(0, 7) : 'empty'}
                </span>
              </div>
              <div className="flex flex-wrap gap-3 text-[11px] font-mono-code text-ink-secondary">
                <span>+{diffPreview.addedPaths.length} added</span>
                <span>~{diffPreview.modifiedPaths.length} modified</span>
                <span>-{diffPreview.deletedPaths.length} deleted</span>
                <span>Rollback: {diffPreview.rollbackAvailable ? 'available' : 'none'}</span>
              </div>
              {diffPreview.safetyReport.findings.length > 0 && (
                <div className="flex flex-col gap-1">
                  {diffPreview.safetyReport.findings.map((f, idx) => (
                    <div
                      key={`${f.code}:${f.path}:${idx}`}
                      className={`text-[11px] rounded px-2 py-1 border ${
                        f.severity === 'block'
                          ? 'border-error/40 bg-error/10 text-error'
                          : 'border-amber-500/40 bg-amber-500/10 text-ink-primary'
                      }`}
                    >
                      <span className="font-mono-code font-semibold">{f.path}</span>: {f.message}
                    </div>
                  ))}
                </div>
              )}
              {diffPreview.unifiedDiff ? (
                <pre className="max-h-52 overflow-auto rounded border border-outline-variant/60 bg-surface p-2 text-[11px] font-mono-code text-ink-primary whitespace-pre">
                  {diffPreview.unifiedDiff}
                </pre>
              ) : (
                <div className="text-[11px] text-ink-secondary">No pending file diffs.</div>
              )}
              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={busyAction === 'changeset:save'}
                  onClick={() => {
                    if (!selectedRepo || !diffPreview) return;
                    setBusyAction('changeset:save');
                    setErrorText(null);
                    const client = new MultiAgentApiClient({
                      getAuthToken: () => getFirebaseIdTokenOrNull(),
                    });
                    const filesChanged = [
                      ...diffPreview.addedPaths.map((p) => ({
                        path: p,
                        action: 'add' as const,
                        existedBefore: false,
                        beforeRemoteSha: null,
                        byteSizeBefore: 0,
                        byteSizeAfter: 0,
                      })),
                      ...diffPreview.modifiedPaths.map((p) => ({
                        path: p,
                        action: 'modify' as const,
                        existedBefore: true,
                        beforeRemoteSha: null,
                        byteSizeBefore: 0,
                        byteSizeAfter: 0,
                      })),
                      ...diffPreview.deletedPaths.map((p) => ({
                        path: p,
                        action: 'delete' as const,
                        existedBefore: true,
                        beforeRemoteSha: null,
                        byteSizeBefore: 0,
                        byteSizeAfter: 0,
                      })),
                    ];
                    void client
                      .createChangeset({
                        repoKey: selectedRepo.repoKey,
                        provider: selectedRepo.provider,
                        repository: selectedRepo.fullName,
                        baseBranch: diffPreview.baseBranch,
                        taskBranch: diffPreview.taskBranch,
                        baseCommitSha: diffPreview.baseCommitSha,
                        status: diffPreview.safetyReport.safeToApply ? 'editing' : 'created',
                        filesChanged,
                        unifiedDiff: diffPreview.unifiedDiff,
                        safetyReport: diffPreview.safetyReport as unknown as Record<string, unknown>,
                        rollbackAvailable: diffPreview.rollbackAvailable,
                      })
                      .then((res) => {
                        setChangesetsRefreshNonce((n) => n + 1);
                        onMessage?.(`Saved durable changeset on branch ${res.changeset.taskBranch}.`);
                      })
                      .catch((err) => {
                        setErrorText(
                          err instanceof Error ? err.message : 'Unable to save durable changeset.',
                        );
                      })
                      .finally(() => setBusyAction(null));
                  }}
                  className="rounded-lg border border-outline-variant bg-surface px-3 py-1.5 text-[11px] font-semibold text-ink-primary hover:bg-surface-container disabled:opacity-45"
                >
                  {busyAction === 'changeset:save' ? 'Saving…' : 'Save as Changeset'}
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2 pt-1 border-t border-outline-variant/60">
            <input
              type="text"
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              placeholder="Commit message"
              aria-label="Commit message"
              className="flex-1 min-w-0 rounded-lg border border-outline-variant bg-surface-low px-3 py-2 text-xs text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:ring-2 focus:ring-primary"
            />
            <button
              type="button"
              onClick={() => void handlePush(selectedRepo.repoKey)}
              disabled={
                busyAction === `push:${selectedRepo.repoKey}` ||
                selectedRepo.dirtyCount + selectedRepo.deletedCount === 0 ||
                (diffPreview !== null && !diffPreview.safetyReport.safeToApply)
              }
              className="rounded-lg bg-primary text-on-primary px-4 py-2 text-xs font-semibold hover:opacity-90 disabled:opacity-45 flex items-center justify-center gap-1.5 shrink-0"
            >
              <ArrowUpFromLine className="h-3.5 w-3.5" />
              Push Changes
            </button>
          </div>
        </div>
      )}

      <SafeGitChangesetsPanel
        repoKey={selectedRepo?.repoKey}
        refreshNonce={changesetsRefreshNonce}
        onMessage={onMessage}
      />
    </div>
  );
};

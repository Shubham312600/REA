import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  GitBranch,
  GitCommitHorizontal,
  Plus,
  RefreshCw,
  Upload,
} from 'lucide-react';
import type {
  DecompilerProjectData,
  InspectorProject,
  WorkingCopyRevision,
} from '../../core/models';
import { editorStorage } from '../../core/editorStorage';
import { formatByteSize } from '../../core/format';
import { localStore } from '../../core/storage';
import {
  createGitHubRepository,
  fetchGitHubRepos,
  pushGitHubChunks,
  type GitHubAuthStatus,
  type GitHubRepoSummary,
} from '../../features/github/githubClient';
import {
  DEFAULT_GITHUB_EXPORT_OPTIONS,
  buildGitHubExportBundle,
  chunkFilesForUpload,
  getProjectGitHubLink,
  saveProjectGitHubLink,
  type GitHubExportExtras,
  type GitHubExportOptions,
  type ProjectGitHubLink,
} from '../../features/github/githubExportBuilder';
import { collectGitHubExportExtras } from '../../features/github/githubExportExtras';
import { FilterChip, SectionHeader, StatusChip } from '../WorkstationUI';
import { GitHubAccountCard } from './GitHubAccountCard';

function suggestRepoSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'decompiled-android-app';
}

export function ProjectGitHubSyncCard({
  project,
  onMessage,
}: {
  project: InspectorProject;
  onMessage: (msg: string) => void;
}) {
  const [authStatus, setAuthStatus] = useState<GitHubAuthStatus | null>(null);
  const [repos, setRepos] = useState<GitHubRepoSummary[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [decompiled, setDecompiled] = useState<DecompilerProjectData | null>(null);
  const [revisions, setRevisions] = useState<WorkingCopyRevision[]>([]);
  const [extras, setExtras] = useState<GitHubExportExtras | undefined>(undefined);
  const [loadingSource, setLoadingSource] = useState(true);

  const [savedLink, setSavedLink] = useState<ProjectGitHubLink | null>(() =>
    getProjectGitHubLink(project.id),
  );
  const [selectedFullName, setSelectedFullName] = useState<string>(
    savedLink ? `${savedLink.owner}/${savedLink.repo}` : '',
  );
  const [branch, setBranch] = useState<string>(savedLink?.branch || 'main');
  const [commitMessage, setCommitMessage] = useState<string>(
    `Sync decompiled code & edits for ${project.name}`,
  );
  const [options, setOptions] = useState<GitHubExportOptions>(DEFAULT_GITHUB_EXPORT_OPTIONS);

  const [createOpen, setCreateOpen] = useState(false);
  const [newRepoName, setNewRepoName] = useState(() =>
    suggestRepoSlug(project.packageNameHint || project.name),
  );
  const [newRepoPrivate, setNewRepoPrivate] = useState(true);
  const [creatingRepo, setCreatingRepo] = useState(false);

  const [pushing, setPushing] = useState(false);
  const [pushProgress, setPushProgress] = useState<{ chunkIndex: number; totalChunks: number; filesUploaded: number } | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);

  const loadLocalArtifacts = useCallback(async () => {
    setLoadingSource(true);
    try {
      const [ext, dec, revs] = await Promise.all([
        localStore.getExtractionReport(project.id),
        localStore.getDecompilerData(project.id),
        editorStorage.getRevisions(project.id),
      ]);
      const collected = await collectGitHubExportExtras(project, ext ?? null, dec ?? null);
      setDecompiled(dec ?? null);
      setRevisions(revs ?? []);
      setExtras(collected);
    } finally {
      setLoadingSource(false);
    }
  }, [project]);

  useEffect(() => {
    void loadLocalArtifacts();
    const link = getProjectGitHubLink(project.id);
    setSavedLink(link);
    setSelectedFullName(link ? `${link.owner}/${link.repo}` : '');
    setBranch(link?.branch || 'main');
    setCommitMessage(`Sync decompiled code & edits for ${project.name}`);
    setNewRepoName(suggestRepoSlug(project.packageNameHint || project.name));
  }, [project.id, project.name, project.packageNameHint, loadLocalArtifacts]);

  const loadRepos = useCallback(async () => {
    setLoadingRepos(true);
    setPushError(null);
    try {
      const list = await fetchGitHubRepos();
      setRepos(list);
      if (list.length > 0) {
        setSelectedFullName((prev) => {
          if (prev && list.some((r) => r.fullName === prev)) return prev;
          return list[0].fullName;
        });
      }
    } catch (err) {
      setPushError(err instanceof Error ? err.message : 'Unable to load repositories.');
    } finally {
      setLoadingRepos(false);
    }
  }, []);

  const handleStatusChange = useCallback(
    (next: GitHubAuthStatus) => {
      setAuthStatus(next);
      if (next.connected) {
        void loadRepos();
      } else {
        setRepos([]);
      }
    },
    [loadRepos],
  );

  const bundle = useMemo(
    () => buildGitHubExportBundle(project, decompiled, revisions, options, extras),
    [project, decompiled, revisions, options, extras],
  );

  const toggleOption = (key: keyof GitHubExportOptions) => {
    setOptions((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCreateRepo = async () => {
    const trimmed = newRepoName.trim();
    if (!trimmed) {
      setPushError('Enter a repository name.');
      return;
    }
    setCreatingRepo(true);
    setPushError(null);
    try {
      const created = await createGitHubRepository({
        name: trimmed,
        description: `Decompiled source & edits for ${project.name} (exported from REA)`,
        isPrivate: newRepoPrivate,
      });
      setRepos((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
      setSelectedFullName(created.fullName);
      setBranch(created.defaultBranch || 'main');
      setCreateOpen(false);
      onMessage(`Created repository ${created.fullName}.`);
    } catch (err) {
      setPushError(err instanceof Error ? err.message : 'Failed to create repository.');
    } finally {
      setCreatingRepo(false);
    }
  };

  const handlePush = async () => {
    const [owner, repo] = selectedFullName.split('/');
    const safeBranch = branch.trim() || 'main';
    if (!owner || !repo) {
      setPushError('Select or create a GitHub repository first.');
      return;
    }
    if (bundle.files.length === 0) {
      setPushError('No files selected to export.');
      return;
    }

    setPushing(true);
    setPushError(null);
    const chunks = chunkFilesForUpload(bundle.files);
    setPushProgress({ chunkIndex: 0, totalChunks: chunks.length, filesUploaded: 0 });

    try {
      const res = await pushGitHubChunks({
        owner,
        repo,
        branch: safeBranch,
        commitMessage: commitMessage.trim() || `Sync decompiled code & edits for ${project.name}`,
        chunks,
        onProgress: (info) => setPushProgress(info),
      });
      const updatedLink: ProjectGitHubLink = {
        owner,
        repo,
        branch: safeBranch,
        lastCommitSha: res.commitSha,
        lastCommitUrl: res.commitUrl,
        lastPushedAtEpochMs: Date.now(),
        lastFileCount: res.totalFiles,
      };
      saveProjectGitHubLink(project.id, updatedLink);
      setSavedLink(updatedLink);
      onMessage(`Pushed ${res.totalFiles} files to ${owner}/${repo} (${safeBranch}).`);
    } catch (err) {
      setPushError(err instanceof Error ? err.message : 'Failed to push code to GitHub.');
    } finally {
      setPushing(false);
      setPushProgress(null);
    }
  };

  const safeCommitUrl =
    savedLink?.lastCommitUrl && savedLink.lastCommitUrl.startsWith('https://github.com/')
      ? savedLink.lastCommitUrl
      : null;

  return (
    <div className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
      <SectionHeader
        title="GitHub Repository Sync"
        icon={<GitBranch className="h-4 w-4 text-primary" />}
        trailing={
          savedLink?.lastCommitSha ? (
            <StatusChip
              label={`Synced ${savedLink.lastCommitSha.slice(0, 7)}`}
              tone="ready"
              icon={<CheckCircle2 className="h-3 w-3" />}
            />
          ) : (
            <StatusChip label="Optional" tone="info" />
          )
        }
      />

      <p className="text-xs text-ink-secondary leading-snug">
        Export decompiled Java-like views, Smali, decoded XML/res/, resources, redacted text assets, native ELF &amp; SQLite reports, verification CI checks, and all saved user/AI working-copy edits to a GitHub repository.
      </p>

      <GitHubAccountCard compact onStatusChange={handleStatusChange} onMessage={onMessage} />

      {authStatus?.connected && (
        <div className="flex flex-col gap-3 pt-2 border-t border-outline-variant/60">
          {/* Source readiness summary */}
          <div className="rounded-lg bg-surface-container p-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="text-ink-secondary">
              {loadingSource ? (
                'Reading decompiled files & edits…'
              ) : (
                <>
                  Ready:{' '}
                  <span className="font-mono-code text-ink-primary">{bundle.files.length}</span> files ·{' '}
                  <span className="font-mono-code text-ink-primary">{formatByteSize(bundle.totalBytes)}</span> ·{' '}
                  <span className="font-mono-code text-primary">{bundle.counts.edits}</span> edits overlaid
                  {!decompiled && (
                    <span className="text-caution ml-1">(Run Decompiler first for full source)</span>
                  )}
                </>
              )}
            </div>
            <button
              type="button"
              aria-label="Refresh export files"
              onClick={() => void loadLocalArtifacts()}
              className="text-primary hover:underline inline-flex items-center gap-1"
            >
              <RefreshCw className={`h-3 w-3 ${loadingSource ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>

          {/* Export toggles */}
          <div className="flex flex-wrap gap-1.5">
            <FilterChip label="Java-like" selected={options.includeJavaLike} onClick={() => toggleOption('includeJavaLike')} />
            <FilterChip label="Smali" selected={options.includeSmali} onClick={() => toggleOption('includeSmali')} />
            <FilterChip label="Decoded XML" selected={options.includeXml} onClick={() => toggleOption('includeXml')} />
            <FilterChip label="res/ Mirror" selected={Boolean(options.includeAndroidResLayout)} onClick={() => toggleOption('includeAndroidResLayout')} />
            <FilterChip label="Resources JSON" selected={options.includeResources} onClick={() => toggleOption('includeResources')} />
            <FilterChip label="Assets & Configs" selected={Boolean(options.includeAssetsAndConfigs)} onClick={() => toggleOption('includeAssetsAndConfigs')} />
            <FilterChip label="Native ELF Reports" selected={Boolean(options.includeNativeReports)} onClick={() => toggleOption('includeNativeReports')} />
            <FilterChip label="DB Reports" selected={Boolean(options.includeDatabaseReports)} onClick={() => toggleOption('includeDatabaseReports')} />
            <FilterChip label="Checks & CI" selected={Boolean(options.includeCiAndChecks)} onClick={() => toggleOption('includeCiAndChecks')} />
            <FilterChip label="AI & Manual Edits" selected={options.includeEdits} onClick={() => toggleOption('includeEdits')} />
          </div>

          {bundle.checklist.length > 0 && (
            <details className="rounded-lg border border-outline-variant/70 bg-surface-container px-3 py-2 text-[11px]">
              <summary className="cursor-pointer select-none font-medium text-ink-primary">
                Export Checklist ({bundle.checklist.filter((c) => c.status === 'present').length} present ·{' '}
                {bundle.checklist.filter((c) => c.status === 'summary_only').length} report-only ·{' '}
                {bundle.checklist.filter((c) => c.status === 'missing').length} missing)
              </summary>
              <ul className="mt-2 flex flex-col gap-1 text-ink-secondary">
                {bundle.checklist.map((item) => (
                  <li key={item.label} className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-ink-primary font-medium">{item.label}</span>
                    <span className="font-mono-code text-[10px]">
                      {item.status === 'present'
                        ? 'Present'
                        : item.status === 'summary_only'
                          ? 'Report only'
                          : item.status === 'missing'
                            ? 'Missing'
                            : 'N/A'}{' '}
                      — {item.detail}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {/* Repository picker & New repo toggle */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-mono-code text-ink-secondary">REPOSITORY</label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadRepos()}
                  className="text-[11px] text-ink-secondary hover:text-ink-primary inline-flex items-center gap-1"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingRepos ? 'animate-spin' : ''}`} /> Refresh
                </button>
                <button
                  type="button"
                  onClick={() => setCreateOpen((v) => !v)}
                  className="text-[11px] text-primary hover:underline inline-flex items-center gap-1 font-medium"
                >
                  <Plus className="h-3 w-3" /> {createOpen ? 'Cancel' : 'New Repo'}
                </button>
              </div>
            </div>

            {createOpen ? (
              <div className="rounded-lg border border-outline-variant bg-surface-container p-2.5 flex flex-col gap-2">
                <input
                  type="text"
                  aria-label="New repository name"
                  value={newRepoName}
                  onChange={(e) => setNewRepoName(e.target.value)}
                  placeholder="my-decompiled-app"
                  className="w-full rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-xs font-mono-code text-ink-primary focus:outline-none focus:ring-2 focus:ring-primary"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <FilterChip label="Private" selected={newRepoPrivate} onClick={() => setNewRepoPrivate(true)} />
                    <FilterChip label="Public" selected={!newRepoPrivate} onClick={() => setNewRepoPrivate(false)} />
                  </div>
                  <button
                    type="button"
                    disabled={creatingRepo}
                    onClick={() => void handleCreateRepo()}
                    className="rounded-lg bg-primary text-on-primary px-3 py-1.5 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    {creatingRepo ? 'Creating…' : 'Create Repository'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select
                  aria-label="Target GitHub repository"
                  value={selectedFullName}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSelectedFullName(next);
                    const found = repos.find((r) => r.fullName === next);
                    if (found?.defaultBranch) setBranch(found.defaultBranch);
                  }}
                  className="sm:col-span-2 rounded-lg border border-outline-variant bg-surface px-2.5 py-2 text-xs text-ink-primary focus:outline-none focus:ring-2 focus:ring-primary"
                >
                  <option value="">{loadingRepos ? 'Loading repositories…' : 'Select repository…'}</option>
                  {repos.map((r) => (
                    <option key={r.id} value={r.fullName}>
                      {r.fullName} {r.private ? '(Private)' : '(Public)'}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  aria-label="Target branch"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="main"
                  className="rounded-lg border border-outline-variant bg-surface px-2.5 py-2 text-xs font-mono-code text-ink-primary focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
            )}
          </div>

          {/* Commit message */}
          <input
            type="text"
            aria-label="Commit message"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder="Commit message…"
            className="w-full rounded-lg border border-outline-variant bg-surface px-2.5 py-2 text-xs text-ink-primary focus:outline-none focus:ring-2 focus:ring-primary"
          />

          {pushError && (
            <div className="rounded-lg border border-error/50 bg-error-container/30 px-3 py-2 text-xs text-ink-primary">
              {pushError}
            </div>
          )}

          {pushing && pushProgress && (
            <div className="flex flex-col gap-1 text-[11px] text-ink-secondary">
              <div className="flex items-center justify-between">
                <span>
                  Uploading batch {Math.max(1, pushProgress.chunkIndex)}/{pushProgress.totalChunks}…
                </span>
                <span className="font-mono-code text-primary">
                  {pushProgress.filesUploaded}/{bundle.files.length} files
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-surface-container overflow-hidden">
                <div
                  className="h-full bg-primary transition-all"
                  style={{
                    width: `${Math.round((pushProgress.filesUploaded / Math.max(1, bundle.files.length)) * 100)}%`,
                  }}
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {safeCommitUrl && savedLink?.lastCommitSha ? (
              <a
                href={safeCommitUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-[11px] text-primary hover:underline font-mono-code truncate"
              >
                <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" />
                Last commit: {savedLink.lastCommitSha.slice(0, 7)} ({savedLink.lastFileCount ?? 0} files)
              </a>
            ) : (
              <span className="text-[11px] text-ink-secondary">
                {bundle.skippedOversized.length > 0
                  ? `${bundle.skippedOversized.length} oversized file(s) skipped (>1.4 MB)`
                  : 'All edits saved in REA are overlaid automatically.'}
              </span>
            )}
            <button
              type="button"
              disabled={pushing || loadingSource || !selectedFullName || bundle.files.length === 0}
              onClick={() => void handlePush()}
              className="ml-auto inline-flex items-center gap-1.5 rounded-xl bg-primary text-on-primary px-4 py-2 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              {pushing ? 'Pushing…' : 'Push Code & Edits to GitHub'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

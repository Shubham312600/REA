import React, { useMemo, useState } from 'react';
import {
  FileDiff,
  FolderSearch,
  HardDrive,
  Info,
  LayoutGrid,
  List,
  SearchX,
  Upload,
} from 'lucide-react';
import type { InspectorProject, ProjectSortOrder } from '../core/models';
import { formatMegabytes } from '../core/security';
import { findDuplicateGroups } from '../engines/apkCompareEngine';
import { useAppState } from '../state/AppStateContext';
import {
  ConfirmDialog,
  EmptyState,
  FilterChip,
  ProjectCard,
  SearchBar,
  StatusChip,
} from '../components/WorkstationUI';

export function ProjectsScreen() {
  const {
    projects,
    settings,
    storageSummary,
    navigate,
    selectProject,
    renameProject,
    removeProjectFromList,
    deleteProjectWorkingData,
  } = useAppState();

  const [searchQuery, setSearchQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<ProjectSortOrder>('RECENTLY_ADDED');
  const [isGridMode, setIsGridMode] = useState(false);

  const [renameTarget, setRenameTarget] = useState<InspectorProject | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [removeTarget, setRemoveTarget] = useState<InspectorProject | null>(null);
  const [clearWorkingTarget, setClearWorkingTarget] = useState<InspectorProject | null>(null);

  const visibleProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? projects.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            (p.packageNameHint ?? '').toLowerCase().includes(q) ||
            p.fileMetadata.displayName.toLowerCase().includes(q),
        )
      : projects;

    return [...filtered].sort((a, b) => {
      if (sortOrder === 'NAME') return a.name.localeCompare(b.name);
      if (sortOrder === 'SIZE') return b.fileMetadata.byteSize - a.fileMetadata.byteSize;
      return b.createdAtEpochMs - a.createdAtEpochMs;
    });
  }, [projects, searchQuery, sortOrder]);

  const duplicateGroups = useMemo(() => findDuplicateGroups(projects), [projects]);

  return (
    <div className="w-full max-w-[960px] mx-auto px-4 py-3.5 flex flex-col gap-3 pb-8">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold text-ink-primary">Projects</h1>
          <p className="text-xs text-ink-secondary">
            Locally indexed APK workspaces stored in app-private storage. Original user files stay read-only.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => navigate({ name: 'compare' })}
            className="h-10 px-3 rounded-xl border border-outline-variant bg-surface-low text-xs font-semibold text-ink-primary flex items-center gap-1.5 hover:bg-surface-container whitespace-nowrap"
          >
            <FileDiff className="h-3.5 w-3.5 text-primary" /> Compare APKs
          </button>
          {projects.length > 0 && (
            <button
              type="button"
              onClick={() => navigate({ name: 'import' })}
              className="h-10 px-4 rounded-xl bg-primary text-on-primary text-xs font-semibold flex items-center gap-1.5 hover:opacity-90 whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" /> Import APK
            </button>
          )}
        </div>
      </div>

      <SearchBar
        value={searchQuery}
        onChange={setSearchQuery}
        placeholder="Search by name, package, or file"
      />

      <div className="flex items-center gap-2">
        <FilterChip
          selected={sortOrder === 'RECENTLY_ADDED'}
          onClick={() => setSortOrder('RECENTLY_ADDED')}
          label="Recent"
          className="flex-1"
        />
        <FilterChip
          selected={sortOrder === 'NAME'}
          onClick={() => setSortOrder('NAME')}
          label="Name"
          className="flex-1"
        />
        <FilterChip
          selected={sortOrder === 'SIZE'}
          onClick={() => setSortOrder('SIZE')}
          label="Size"
          className="flex-1"
        />
        <button
          type="button"
          onClick={() => setIsGridMode((v) => !v)}
          aria-label={isGridMode ? 'Switch to list layout' : 'Switch to grid layout'}
          className="h-9 w-10 rounded-lg bg-primary-container text-on-primary-container flex items-center justify-center shrink-0 hover:opacity-90"
        >
          {isGridMode ? <List className="h-4 w-4" /> : <LayoutGrid className="h-4 w-4" />}
        </button>
      </div>

      <div className="rounded-xl border border-outline-variant bg-surface-container p-3 flex items-center gap-2.5">
        <HardDrive className="h-5 w-5 text-primary shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-mono-code text-ink-primary truncate">
            {storageSummary?.workspacePathLabel ?? 'App-Private Workspace'}
          </div>
          <div className="text-xs text-ink-secondary">
            Cap: {formatMegabytes(settings.securityLimits.maxApkSizeBytes)} APK • {projects.length} indexed
          </div>
        </div>
        <StatusChip label="Ready" tone="ready" dot />
      </div>

      {duplicateGroups.length > 0 && (
        <div className="rounded-xl border border-info/40 bg-info-container/25 px-3 py-2.5 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-xs text-info min-w-0">
            <Info className="h-4 w-4 shrink-0" />
            <span className="truncate">
              {duplicateGroups.length} duplicate or same-package group{duplicateGroups.length === 1 ? '' : 's'} detected.
            </span>
          </div>
          <button
            type="button"
            onClick={() =>
              navigate({
                name: 'compare',
                leftProjectId: duplicateGroups[0].projectIds[0],
                rightProjectId: duplicateGroups[0].projectIds[1],
              })
            }
            className="px-2.5 py-1 rounded-lg bg-primary-container text-on-primary-container text-[11px] font-semibold hover:opacity-90 shrink-0"
          >
            Compare
          </button>
        </div>
      )}

      {projects.length === 0 ? (
        <EmptyState
          icon={<FolderSearch className="h-7 w-7" />}
          title="No Projects Stored Locally"
          body="Use Import APK to validate an .apk, .apks, or .xapk package and create an isolated app-private workspace."
          action={
            <button
              type="button"
              onClick={() => navigate({ name: 'import' })}
              className="w-full h-11 rounded-xl bg-primary text-on-primary text-sm font-semibold flex items-center justify-center gap-2 hover:opacity-90"
            >
              <Upload className="h-4 w-4" /> Import APK
            </button>
          }
        />
      ) : visibleProjects.length === 0 ? (
        <EmptyState
          icon={<SearchX className="h-7 w-7" />}
          title="No Matching Projects"
          body="Try clearing your search query or adjusting the sort order."
        />
      ) : (
        <div
          className={
            isGridMode
              ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3'
              : 'flex flex-col gap-3'
          }
        >
          {visibleProjects.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              compactGrid={isGridMode}
              onOpen={() => {
                selectProject(project.id);
                navigate({ name: 'workspace' });
              }}
              onOpenDetails={() => navigate({ name: 'project_detail', projectId: project.id })}
              onRename={() => {
                setRenameTarget(project);
                setRenameDraft(project.name);
              }}
              onDeleteWorkingData={() => setClearWorkingTarget(project)}
              onRemove={() => setRemoveTarget(project)}
            />
          ))}
        </div>
      )}

      {/* Rename Dialog */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-3 shadow-xl">
            <h3 className="font-display text-lg font-semibold text-ink-primary">Rename Project</h3>
            <label className="text-xs text-ink-secondary">Project name</label>
            <input
              type="text"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              className="h-11 rounded-xl border border-outline-variant bg-surface-low px-3 text-sm text-ink-primary focus:outline-none focus:border-primary"
              autoFocus
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="px-4 py-2 rounded-lg text-sm text-ink-secondary hover:bg-surface-container"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!renameDraft.trim()}
                onClick={() => {
                  renameProject(renameTarget.id, renameDraft);
                  setRenameTarget(null);
                }}
                className="px-4 py-2 rounded-lg bg-primary text-on-primary text-sm font-semibold disabled:opacity-40"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={removeTarget !== null}
        title="Remove Project from List?"
        body={`${removeTarget?.name ?? ''}\n\nThis removes the project record and associated session index from APK Inspector Studio. Your original APK file will NOT be deleted.`}
        confirmLabel="Remove from List"
        onConfirm={() => {
          if (removeTarget) removeProjectFromList(removeTarget.id);
          setRemoveTarget(null);
        }}
        onCancel={() => setRemoveTarget(null)}
      />

      <ConfirmDialog
        open={clearWorkingTarget !== null}
        title="Delete Local Working Data?"
        body={`${clearWorkingTarget?.name ?? ''}\n\nThis removes extracted or temporary files inside the app-private working folder for this project. Your original APK file will NOT be deleted.`}
        confirmLabel="Delete Working Data"
        onConfirm={() => {
          if (clearWorkingTarget) deleteProjectWorkingData(clearWorkingTarget.id);
          setClearWorkingTarget(null);
        }}
        onCancel={() => setClearWorkingTarget(null)}
      />
    </div>
  );
}

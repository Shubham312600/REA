import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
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
  ProjectCard,
  SearchBar,
  StatusChip,
} from '../components/WorkstationUI';
import { SegmentedControl } from '../ui/primitives';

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

  useEffect(() => {
    if (!renameTarget) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setRenameTarget(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [renameTarget]);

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
    <div className="w-full max-w-[1120px] mx-auto px-4 sm:px-6 py-4 sm:py-5 flex flex-col gap-4 pb-10">
      <div className="flex items-start sm:items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold text-ink-primary">Projects</h1>
          <p className="text-xs text-ink-secondary mt-0.5">
            Locally indexed APK workspaces stored in app-private storage. Original user files stay read-only.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => navigate({ name: 'compare' })}
            className="rea-btn h-10 px-3.5 rounded-xl border border-outline-variant bg-surface-low text-xs font-semibold text-ink-primary flex items-center gap-1.5 hover:bg-surface-container whitespace-nowrap cursor-pointer"
          >
            <FileDiff className="h-3.5 w-3.5 text-primary shrink-0" /> Compare APKs
          </button>
          {projects.length > 0 && (
            <button
              type="button"
              onClick={() => navigate({ name: 'import' })}
              className="rea-btn rea-btn-primary h-10 px-4 rounded-xl bg-primary text-on-primary text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5 shrink-0" /> Import APK
            </button>
          )}
        </div>
      </div>

      <SearchBar
        value={searchQuery}
        onChange={setSearchQuery}
        placeholder="Search by name, package, or file"
      />

      <div className="flex items-center justify-between gap-2">
        <SegmentedControl<ProjectSortOrder>
          ariaLabel="Sort projects"
          value={sortOrder}
          onChange={setSortOrder}
          options={[
            { value: 'RECENTLY_ADDED', label: 'Recent' },
            { value: 'NAME', label: 'Name' },
            { value: 'SIZE', label: 'Size' },
          ]}
        />
        <button
          type="button"
          onClick={() => setIsGridMode((v) => !v)}
          aria-label={isGridMode ? 'Switch to list layout' : 'Switch to grid layout'}
          className="rea-press h-10 w-10 rounded-xl border border-outline-variant bg-surface-low text-ink-primary hover:bg-surface-container hover:border-primary/40 flex items-center justify-center shrink-0 cursor-pointer"
        >
          {isGridMode ? <List className="h-4 w-4 text-primary" /> : <LayoutGrid className="h-4 w-4 text-primary" />}
        </button>
      </div>

      <div className="rounded-xl border border-outline-variant bg-surface-low rea-surface-card p-3.5 flex items-center gap-3">
        <div className="rounded-lg bg-primary-container/70 text-primary p-2 shrink-0">
          <HardDrive className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-mono-code text-ink-primary truncate">
            {storageSummary?.workspacePathLabel ?? 'App-Private Workspace'}
          </div>
          <div className="text-xs text-ink-secondary tabular-nums">
            Cap: {formatMegabytes(settings.securityLimits.maxApkSizeBytes)} APK · {projects.length} indexed
          </div>
        </div>
        <StatusChip label="Ready" tone="ready" />
      </div>

      {duplicateGroups.length > 0 && (
        <div className="rea-enter rounded-xl border border-info/40 bg-info-container/25 px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap">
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
            className="rea-btn px-3 py-1.5 rounded-lg bg-primary-container text-on-primary-container text-[11px] font-semibold shrink-0 cursor-pointer"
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
              className="rea-btn rea-btn-primary w-full h-11 rounded-xl bg-primary text-on-primary text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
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
              ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 rea-stagger'
              : 'flex flex-col gap-3 rea-stagger'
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
      {renameTarget && (() => {
        const modal = (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Rename project"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4 rea-backdrop"
            onClick={() => setRenameTarget(null)}
          >
          <div
            className="w-full max-w-md rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-3 rea-surface-overlay rea-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-display text-lg font-semibold text-ink-primary">Rename Project</h3>
            <label htmlFor="rename-project-input" className="text-xs text-ink-secondary">
              Project name
            </label>
            <input
              id="rename-project-input"
              type="text"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && renameDraft.trim()) {
                  renameProject(renameTarget.id, renameDraft);
                  setRenameTarget(null);
                }
              }}
              className="h-11 rounded-xl border border-outline-variant bg-surface-low px-3 text-sm text-ink-primary focus:outline-none focus:border-primary"
              autoFocus
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rea-btn px-4 py-2 rounded-lg text-sm text-ink-secondary hover:bg-surface-container cursor-pointer"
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
                className="rea-btn rea-btn-primary px-4 py-2 rounded-lg bg-primary text-on-primary text-sm font-semibold disabled:opacity-40 cursor-pointer"
              >
                Save
              </button>
            </div>
          </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
      })()}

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

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowLeft,
  ChevronDown,
  ExternalLink,
  Hourglass,
  MoreVertical,
  Package,
  Pencil,
  Search,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppError,
  CapabilityStatus,
  InspectorProject,
  ProjectAnalysisStatus,
  ValidationStatus,
} from '../core/models';
import { formatByteSize, formatTimestamp, formatVersionDisplay } from '../core/format';

export function StatusChip({
  label,
  tone = 'secondary',
  icon,
  dot = false,
  pulse = false,
  className = '',
}: {
  label: string;
  tone?: 'primary' | 'secondary' | 'ready' | 'caution' | 'info' | 'error';
  icon?: React.ReactNode;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
}) {
  const styles: Record<string, string> = {
    primary: 'bg-primary-container text-on-primary-container border border-primary/20',
    secondary: 'bg-secondary-container text-on-secondary-container border border-outline-variant/60',
    ready: 'bg-ready-container text-ready border border-ready/25',
    caution: 'bg-caution-container text-caution border border-caution/25',
    info: 'bg-info-container text-info border border-info/25',
    error: 'bg-error-container text-on-error-container border border-error/30',
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap shrink-0 font-mono-code transition-colors ${styles[tone]} ${className}`}
    >
      {icon ? (
        <span className="shrink-0">{icon}</span>
      ) : dot ? (
        <span
          className={`h-1.5 w-1.5 rounded-full bg-current shrink-0 ${pulse ? 'rea-pulse-dot' : ''}`}
        />
      ) : null}
      <span className="truncate max-w-[180px]">{label}</span>
    </span>
  );
}

export function validationStatusTone(status: ValidationStatus): 'ready' | 'caution' | 'error' | 'secondary' {
  switch (status) {
    case 'VALID':
      return 'ready';
    case 'VALID_WITH_WARNINGS':
      return 'caution';
    case 'INVALID':
      return 'error';
    default:
      return 'secondary';
  }
}

export function capabilityStatusTone(status: CapabilityStatus): 'ready' | 'primary' | 'info' | 'caution' | 'error' {
  switch (status) {
    case 'READY':
      return 'ready';
    case 'ISOLATED':
      return 'primary';
    case 'NOT_REQUIRED':
      return 'info';
    case 'PLANNED_PART_02':
      return 'caution';
    case 'UNAVAILABLE':
      return 'error';
  }
}

export function capabilityStatusLabel(status: CapabilityStatus): string {
  switch (status) {
    case 'READY':
      return 'Ready';
    case 'ISOLATED':
      return 'Runtime Isolated';
    case 'NOT_REQUIRED':
      return 'Not Required';
    case 'PLANNED_PART_02':
      return 'Planned';
    case 'UNAVAILABLE':
      return 'Unavailable';
  }
}

export function analysisStatusTone(status: ProjectAnalysisStatus): 'ready' | 'info' | 'error' | 'secondary' {
  switch (status) {
    case 'INDEXED':
      return 'ready';
    case 'IN_PROGRESS':
      return 'info';
    case 'FAILED':
      return 'error';
    default:
      return 'secondary';
  }
}

export function SectionHeader({
  title,
  icon,
  trailing,
}: {
  title: string;
  icon: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2 pt-2 pb-1">
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-primary shrink-0">{icon}</span>
        <h2 className="font-display text-base font-medium text-ink-primary truncate">{title}</h2>
      </div>
      {trailing && <div className="shrink-0">{trailing}</div>}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="rea-enter rea-surface-card w-full rounded-2xl border border-outline-variant bg-surface-low px-6 py-8 flex flex-col items-center text-center gap-3">
      <div className="rounded-2xl bg-primary-container text-on-primary-container p-3.5 border border-primary/20 rea-pop">
        {icon}
      </div>
      <h3 className="font-display text-lg font-semibold text-ink-primary">{title}</h3>
      <p className="text-sm text-ink-secondary max-w-md leading-relaxed">{body}</p>
      {action && <div className="pt-1 w-full max-w-xs">{action}</div>}
    </div>
  );
}

export function LoadingIndicator({ caption = 'Loading workstation state…' }: { caption?: string }) {
  return (
    <div className="rea-enter p-8 flex flex-col items-center gap-3 text-ink-secondary">
      <div className="relative h-8 w-8">
        <div className="absolute inset-0 rounded-full border-2 border-primary/20" />
        <div className="absolute inset-0 rounded-full border-2 border-primary border-t-transparent animate-spin" />
      </div>
      <p className="text-xs font-medium tracking-wide">{caption}</p>
    </div>
  );
}

export function ErrorBanner({ error, onDismiss }: { error: AppError; onDismiss: () => void }) {
  return (
    <button
      type="button"
      role="alert"
      onClick={onDismiss}
      aria-label={`Dismiss error ${error.diagnosticId}`}
      className="rea-enter rea-press w-full text-left cursor-pointer rounded-xl border border-error/45 bg-error-container p-3.5 flex flex-col gap-1 text-on-error-container rea-surface-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error"
    >
      <div className="flex items-center justify-between gap-2 w-full">
        <div className="flex items-center gap-1.5 text-xs font-semibold font-mono-code">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error.category.replace(/_/g, ' ')}</span>
        </div>
        <span className="text-[10px] font-mono-code opacity-85">{error.diagnosticId}</span>
      </div>
      <p className="text-sm">{error.userMessage}</p>
    </button>
  );
}

export function FeatureUnavailableNotice({
  title,
  description,
  badgeLabel = 'Not implemented yet',
  icon,
}: {
  title: string;
  description: string;
  badgeLabel?: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-caution/35 bg-surface-container p-3.5 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-caution shrink-0">{icon ?? <Hourglass className="h-4 w-4" />}</span>
          <span className="text-sm font-semibold text-ink-primary truncate">{title}</span>
        </div>
        <StatusChip label={badgeLabel} tone="caution" />
      </div>
      <p className="text-xs text-ink-secondary">{description}</p>
    </div>
  );
}

export function WorkspacePanel({
  title,
  icon,
  statusLabel,
  statusTone = 'caution',
  collapsible = false,
  isExpanded = true,
  onToggleExpand,
  children,
  className = '',
}: {
  title: string;
  icon: React.ReactNode;
  statusLabel: string;
  statusTone?: 'primary' | 'secondary' | 'ready' | 'caution' | 'info' | 'error';
  collapsible?: boolean;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`rea-surface-card w-full rounded-xl border border-outline-variant bg-surface-low flex flex-col overflow-hidden transition-colors ${className}`}>
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-outline-variant/60">
        <span className="text-primary shrink-0">{icon}</span>
        <span className="text-sm font-semibold text-ink-primary truncate flex-1">{title}</span>
        <StatusChip label={statusLabel} tone={statusTone} />
        {collapsible && onToggleExpand && (
          <button
            type="button"
            onClick={onToggleExpand}
            aria-expanded={isExpanded}
            aria-label={`Toggle ${title}`}
            className="rea-press p-1.5 rounded-lg text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <ChevronDown
              className={`h-4 w-4 transition-transform duration-200 ${isExpanded ? 'rotate-0' : '-rotate-180'}`}
            />
          </button>
        )}
      </div>
      {isExpanded && <div className="rea-enter p-3.5 flex flex-col gap-2.5">{children}</div>}
    </div>
  );
}

export function SearchBar({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <div className="relative w-full">
      <Search className="h-4 w-4 text-ink-secondary absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full h-11 rounded-xl border border-outline-variant bg-surface-low pl-10 pr-10 text-sm text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="rea-press absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-ink-secondary hover:text-ink-primary hover:bg-surface-container cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

export function SubScreenTopBar({
  title,
  subtitle,
  onBack,
  actions,
}: {
  title: string;
  subtitle?: string;
  onBack: () => void;
  actions?: React.ReactNode;
}) {
  return (
    <div className="pt-safe sticky top-0 z-20 flex items-center gap-3 px-4 py-3 bg-canvas/90 backdrop-blur-md border-b border-outline-variant/80">
      <button
        type="button"
        onClick={onBack}
        aria-label="Navigate back"
        className="rea-press h-10 w-10 rounded-xl flex items-center justify-center text-ink-primary hover:bg-surface-container cursor-pointer shrink-0"
      >
        <ArrowLeft className="h-5 w-5" />
      </button>
      <div className="min-w-0 flex-1">
        <h1 className="font-display text-lg font-semibold text-ink-primary truncate">{title}</h1>
        {subtitle && (
          <p className="text-xs text-ink-secondary truncate font-mono-code">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  isDestructive = true,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  isDestructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;
  const titleId = `confirm-dialog-title-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;
  const modal = (
    <div
      className="rea-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="rea-pop rea-surface-overlay w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-3"
      >
        <h3 id={titleId} className="font-display text-lg font-semibold text-ink-primary">{title}</h3>
        <p className="text-sm text-ink-secondary whitespace-pre-line leading-relaxed">{body}</p>
        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="rea-btn px-4 py-2 rounded-xl text-sm font-medium text-ink-secondary hover:bg-surface-container cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rea-btn px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              isDestructive
                ? 'bg-error text-on-error hover:opacity-90'
                : 'rea-btn-primary bg-primary text-on-primary hover:opacity-95'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}

export function FilterChip({
  selected,
  onClick,
  label,
  className = '',
}: {
  selected: boolean;
  onClick: () => void;
  label: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`rea-press h-9 px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
        selected
          ? 'bg-primary-container border-primary/45 text-on-primary-container rea-surface-card'
          : 'bg-surface-low border-outline-variant text-ink-secondary hover:text-ink-primary hover:border-outline hover:bg-surface-container'
      } ${className}`}
    >
      {label}
    </button>
  );
}

export function ProjectCard({
  project,
  compactGrid = false,
  onOpen,
  onOpenDetails,
  onRename,
  onDeleteWorkingData,
  onRemove,
}: {
  project: InspectorProject;
  compactGrid?: boolean;
  onOpen: () => void;
  onOpenDetails: () => void;
  onRename: () => void;
  onDeleteWorkingData: () => void;
  onRemove: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pkg = project.packageNameHint || 'Package unknown';
  const version = formatVersionDisplay(project.versionName, project.versionCode);
  const techMeta = [
    project.latestExtractionVersion > 0 ? `Extracted v${project.latestExtractionVersion}` : null,
    project.dexCount > 0 ? `${project.dexCount} DEX` : null,
    project.splitCount > 0 ? `${project.splitCount} splits` : null,
    project.nativeAbis.length > 0 ? project.nativeAbis.join(', ') : null,
    project.minSdkVersion || project.targetSdkVersion
      ? `SDK ${project.minSdkVersion ?? '?'}→${project.targetSdkVersion ?? '?'}`
      : null,
  ]
    .filter(Boolean)
    .join(' • ');

  return (
    <div
      onClick={onOpen}
      className="rea-card-hover relative cursor-pointer rounded-xl border border-outline-variant bg-surface-low hover:border-primary/45 p-3.5 flex flex-col gap-2.5"
    >
      <div className="flex items-center gap-2.5">
        <div className="rounded-lg bg-primary-container text-on-primary-container p-2 shrink-0 border border-primary/15">
          <Smartphone className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-ink-primary truncate">{project.name}</div>
          <div className="text-[11px] font-mono-code text-primary truncate">{pkg}</div>
        </div>
        <div className="relative" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="More project actions"
            className="rea-press h-8 w-8 rounded-lg flex items-center justify-center text-ink-secondary hover:bg-surface-container hover:text-ink-primary cursor-pointer"
          >
            <MoreVertical className="h-4 w-4" />
          </button>
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
              <div className="rea-pop rea-surface-overlay absolute right-0 top-9 z-20 w-48 rounded-xl border border-outline-variant bg-surface py-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpen();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-ink-primary hover:bg-surface-container flex items-center gap-2"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Open
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenDetails();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-ink-primary hover:bg-surface-container flex items-center gap-2"
                >
                  <Package className="h-3.5 w-3.5" /> Details &amp; Extract
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onRename();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-ink-primary hover:bg-surface-container flex items-center gap-2"
                >
                  <Pencil className="h-3.5 w-3.5" /> Rename
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onDeleteWorkingData();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-ink-primary hover:bg-surface-container flex items-center gap-2"
                >
                  <X className="h-3.5 w-3.5" /> Delete Working Data
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onRemove();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-error hover:bg-error-container/40 flex items-center gap-2"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Remove from List
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <StatusChip label={project.containerType} tone="secondary" />
        <StatusChip label={project.validationStatus.replace(/_/g, ' ')} tone={validationStatusTone(project.validationStatus)} dot />
        {!compactGrid && (
          <span className="text-[11px] font-mono-code text-ink-secondary truncate">
            {version} • {formatByteSize(project.fileMetadata.byteSize)}
          </span>
        )}
      </div>

      {techMeta && !compactGrid && (
        <div className="text-[10px] font-mono-code text-ink-secondary truncate">{techMeta}</div>
      )}

      <div className="text-xs text-ink-secondary truncate">
        {compactGrid
          ? `${version} • ${formatByteSize(project.fileMetadata.byteSize)}`
          : `${project.fileMetadata.displayName} • ${formatTimestamp(project.fileMetadata.importedAtEpochMs)}`}
      </div>

      {!compactGrid && (
        <div className="flex items-center justify-end gap-2 pt-1" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={onOpenDetails}
            className="px-3.5 py-2 rounded-lg border border-outline-variant text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5"
          >
            <Package className="h-3.5 w-3.5" /> Details &amp; Extract
          </button>
          <button
            type="button"
            onClick={onOpen}
            className="px-3.5 py-2 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold hover:opacity-90 flex items-center gap-1.5"
          >
            <ExternalLink className="h-3.5 w-3.5" /> Open
          </button>
        </div>
      )}
    </div>
  );
}

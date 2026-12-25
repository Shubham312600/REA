import React from 'react';
import {
  ArrowRight,
  Cpu,
  FolderOpen,
  HardDrive,
  History,
  Settings,
  Shield,
  Smartphone,
  Terminal,
  Upload,
} from 'lucide-react';
import { inspectCapabilities } from '../core/capabilities';
import { formatByteSize, formatTimestamp } from '../core/format';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  SectionHeader,
  StatusChip,
  capabilityStatusLabel,
  capabilityStatusTone,
  validationStatusTone,
} from '../components/WorkstationUI';

export function HomeScreen() {
  const {
    projects,
    jobs,
    activity,
    logs,
    storageSummary,
    navigate,
    selectProject,
  } = useAppState();

  const capabilities = inspectCapabilities();
  const recentProjects = [...projects]
    .sort((a, b) => b.lastOpenedAtEpochMs - a.lastOpenedAtEpochMs)
    .slice(0, 4);
  const recentActivity = activity.slice(0, 6);

  return (
    <div className="w-full max-w-[960px] mx-auto px-4 py-3.5 flex flex-col gap-4 pb-8">
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-xl font-semibold text-ink-primary truncate">
            APK Inspector Studio
          </h1>
          <p className="text-xs text-ink-secondary truncate">
            Offline-First APK Analysis Workstation
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate({ name: 'settings' })}
          aria-label="Open settings"
          className="h-10 w-10 rounded-xl flex items-center justify-center text-ink-primary hover:bg-surface-container transition-colors shrink-0"
        >
          <Settings className="h-5 w-5" />
        </button>
      </div>

      {/* Hero Banner */}
      <div
        className="rounded-2xl border border-outline/55 p-4.5 flex flex-col gap-3"
        style={{
          background:
            'linear-gradient(135deg, color-mix(in srgb, var(--hero-glow-start) 55%, var(--surface-low)), color-mix(in srgb, var(--hero-glow-end) 85%, var(--surface-low)))',
        }}
      >
        <div className="flex items-center gap-2 flex-wrap">
          <StatusChip label="OFFLINE WORKSTATION" tone="primary" dot />
          <StatusChip label="Static Safe" tone="ready" dot />
        </div>
        <h2 className="font-display text-2xl font-bold text-ink-primary tracking-tight">
          Workstation Dashboard
        </h2>
        <p className="text-sm text-ink-secondary">
          Local-only APK inspection workspace. Imported APKs are treated as untrusted input and are never executed or installed automatically.
        </p>
        <button
          type="button"
          onClick={() => navigate({ name: 'import' })}
          className="w-full h-12 rounded-xl bg-primary text-on-primary text-sm font-semibold flex items-center justify-center gap-2 hover:opacity-90 transition-opacity"
        >
          <Upload className="h-4.5 w-4.5" />
          Import APK
        </button>
      </div>

      {/* Local Project Summary */}
      <SectionHeader
        title="Local Project Summary"
        icon={<HardDrive className="h-4.5 w-4.5" />}
      />

      <div className="grid grid-cols-2 gap-2.5">
        <MetricTile
          title="Stored Projects"
          value={String(projects.length)}
          subtitle="Browse Projects"
          icon={<FolderOpen className="h-4.5 w-4.5" />}
          onClick={() => navigate({ name: 'projects' })}
        />
        <MetricTile
          title="Recorded Sessions"
          value={String(jobs.length)}
          subtitle="View History"
          icon={<History className="h-4.5 w-4.5" />}
          onClick={() => navigate({ name: 'history' })}
        />
        <MetricTile
          title="Local Storage Free"
          value={storageSummary ? formatByteSize(storageSummary.availableBytes) : '--'}
          subtitle={storageSummary?.workspacePathLabel ?? 'IndexedDB'}
          icon={<HardDrive className="h-4.5 w-4.5" />}
          onClick={() => navigate({ name: 'settings' })}
        />
        <MetricTile
          title="Diagnostic Logs"
          value={String(logs.length)}
          subtitle="Diagnostics"
          icon={<Terminal className="h-4.5 w-4.5" />}
          onClick={() => navigate({ name: 'diagnostics' })}
        />
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        <button
          type="button"
          onClick={() => navigate({ name: 'projects' })}
          className="min-h-14 sm:min-h-12 rounded-xl bg-primary-container text-on-primary-container text-[11px] sm:text-xs font-semibold flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 hover:opacity-90 transition-opacity px-1.5 py-2 leading-tight text-center"
        >
          <FolderOpen className="h-4 w-4 shrink-0" /> <span>Projects</span>
        </button>
        <button
          type="button"
          onClick={() => navigate({ name: 'installed_apps' })}
          className="min-h-14 sm:min-h-12 rounded-xl bg-primary-container text-on-primary-container text-[11px] sm:text-xs font-semibold flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 hover:opacity-90 transition-opacity px-1.5 py-2 leading-tight text-center"
        >
          <Smartphone className="h-4 w-4 shrink-0" /> <span>Installed Apps</span>
        </button>
        <button
          type="button"
          onClick={() => navigate({ name: 'history' })}
          className="min-h-14 sm:min-h-12 rounded-xl bg-primary-container text-on-primary-container text-[11px] sm:text-xs font-semibold flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 hover:opacity-90 transition-opacity px-1.5 py-2 leading-tight text-center"
        >
          <History className="h-4 w-4 shrink-0" /> <span>History</span>
        </button>
      </div>

      {/* Recent Projects */}
      <SectionHeader
        title="Recent Projects"
        icon={<Smartphone className="h-4.5 w-4.5" />}
      />
      {recentProjects.length === 0 ? (
        <EmptyState
          icon={<Upload className="h-7 w-7" />}
          title="Ready for Your First APK"
          body="Select Import APK to choose a local .apk, .apks, or .xapk file, validate its structure, and save an isolated working copy."
        />
      ) : (
        <div className="flex flex-col gap-2">
          {recentProjects.map((project) => (
            <button
              key={project.id}
              type="button"
              onClick={() => {
                selectProject(project.id);
                navigate({ name: 'workspace' });
              }}
              className="w-full text-left rounded-xl border border-outline-variant bg-surface-low hover:border-primary/45 p-3.5 flex items-center gap-3 transition-colors"
            >
              <div className="rounded-lg bg-primary-container text-on-primary-container p-2 shrink-0">
                <Smartphone className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-ink-primary truncate">{project.name}</div>
                <div className="text-xs text-ink-secondary truncate">
                  {project.containerType} • {project.packageNameHint ?? project.fileMetadata.displayName} • {formatByteSize(project.fileMetadata.byteSize)}
                </div>
              </div>
              <StatusChip
                label={project.validationStatus.replace(/_/g, ' ')}
                tone={validationStatusTone(project.validationStatus)}
                dot
              />
            </button>
          ))}
        </div>
      )}

      {/* Recent Activity */}
      <SectionHeader
        title="Recent Activity"
        icon={<History className="h-4.5 w-4.5" />}
      />
      {recentActivity.length === 0 ? (
        <EmptyState
          icon={<Terminal className="h-7 w-7" />}
          title="No Application Activity Yet"
          body="Recorded workstation actions such as APK imports, theme changes, project edits, and diagnostic checks will appear here."
        />
      ) : (
        <div className="flex flex-col gap-2">
          {recentActivity.map((event) => (
            <div
              key={event.id}
              className="rounded-lg border border-outline-variant bg-surface-low p-3 flex flex-col gap-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-ink-primary truncate">{event.actionTitle}</span>
                <span className="text-[10px] font-mono-code text-ink-secondary whitespace-nowrap shrink-0">
                  {formatTimestamp(event.timestampEpochMs)}
                </span>
              </div>
              <p className="text-xs text-ink-secondary">{event.detail}</p>
            </div>
          ))}
        </div>
      )}

      {/* Capability Posture */}
      <SectionHeader
        title="Capability & Boundary Posture"
        icon={<Shield className="h-4.5 w-4.5" />}
      />
      <div className="flex flex-col gap-2.5">
        {capabilities.map((cap) => {
          const tone = capabilityStatusTone(cap.status);
          const icon =
            cap.category === 'STATIC_ANALYSIS' ? (
              <Cpu className="h-4.5 w-4.5" />
            ) : cap.category === 'STORAGE_AND_PERMISSIONS' ? (
              <HardDrive className="h-4.5 w-4.5" />
            ) : (
              <Shield className="h-4.5 w-4.5" />
            );
          return (
            <div
              key={cap.id}
              className="rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-primary shrink-0">{icon}</span>
                  <span className="text-sm font-semibold text-ink-primary truncate">{cap.title}</span>
                </div>
                <StatusChip label={capabilityStatusLabel(cap.status)} tone={tone} dot />
              </div>
              <p className="text-xs text-ink-secondary">{cap.summary}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MetricTile({
  title,
  value,
  subtitle,
  icon,
  onClick,
}: {
  title: string;
  value: string;
  subtitle: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-left rounded-xl border border-outline-variant bg-surface-container hover:border-primary/45 p-3.5 flex flex-col justify-between min-h-[108px] transition-colors"
    >
      <div className="flex items-center justify-between w-full">
        <span className="text-primary">{icon}</span>
        <ArrowRight className="h-3.5 w-3.5 text-ink-secondary" />
      </div>
      <div className="pt-2 flex flex-col gap-0.5">
        <span className="font-mono-code text-xl font-bold text-ink-primary tabular-nums truncate">
          {value}
        </span>
        <span className="text-sm font-semibold text-ink-primary truncate">{title}</span>
        <span className="text-xs text-ink-secondary truncate">{subtitle}</span>
      </div>
    </button>
  );
}

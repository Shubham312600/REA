import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Cpu,
  FolderOpen,
  HardDrive,
  History,
  Search,
  Settings,
  Shield,
  Smartphone,
  Terminal,
  Upload,
} from 'lucide-react';
import { inspectCapabilities } from '../core/capabilities';
import { formatByteSize, formatTimestamp } from '../core/format';
import { getCodespaceWorkerStatusClient } from '../features/github/codespacesClient';
import { isCapacitorAndroidOrigin } from '../lib/firebase';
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

  const isNativeAndroid = isCapacitorAndroidOrigin();
  const [workerStatus, setWorkerStatus] = useState<{ deployed: boolean; tools: string[] }>({
    deployed: false,
    tools: [],
  });

  useEffect(() => {
    let active = true;
    void getCodespaceWorkerStatusClient().then((status) => {
      if (!active) return;
      if (status.online && status.deployed) {
        setWorkerStatus({ deployed: true, tools: status.tools });
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const capabilities = inspectCapabilities({
    isNativeAndroid,
    hostWorkerReady: workerStatus.deployed,
    hostWorkerTools: workerStatus.tools,
  });
  const recentProjects = [...projects]
    .sort((a, b) => b.lastOpenedAtEpochMs - a.lastOpenedAtEpochMs)
    .slice(0, 4);
  const recentActivity = activity.slice(0, 6);

  return (
    <div className="w-full max-w-[1120px] mx-auto px-4 sm:px-6 py-4 sm:py-5 flex flex-col gap-5 pb-10">
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-xl sm:text-2xl font-bold text-ink-primary truncate">
            APK Inspector Studio
          </h1>
          <p className="text-xs text-ink-secondary truncate">
            Offline-First APK Analysis Workstation
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('rea:open-command-palette'))}
            aria-label="Open command palette"
            className="md:hidden h-10 w-10 rounded-xl border border-outline-variant bg-surface-low flex items-center justify-center text-ink-primary hover:bg-surface-container rea-press"
          >
            <Search className="h-4.5 w-4.5" />
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'settings' })}
            aria-label="Open settings"
            className="h-10 w-10 rounded-xl border border-outline-variant/70 bg-surface-low flex items-center justify-center text-ink-primary hover:bg-surface-container rea-press shrink-0"
          >
            <Settings className="h-4.5 w-4.5" />
          </button>
        </div>
      </div>

      {/* Hero Banner */}
      <section className="rea-hero-surface rea-surface-elevated rea-enter rounded-2xl border border-outline-variant p-5 sm:p-6 flex flex-col gap-3.5">
        <div className="flex items-center gap-2 text-xs font-medium text-ink-secondary">
          <span className="text-primary">Offline Workstation</span>
          <span aria-hidden="true">·</span>
          <span className="text-ready">Static Safe</span>
        </div>
        <div className="max-w-2xl flex flex-col gap-1.5">
          <h2 className="font-display text-2xl sm:text-3xl font-bold text-ink-primary tracking-tight text-balance">
            Workstation Dashboard
          </h2>
          <p className="text-sm text-ink-secondary leading-relaxed">
            Local-only APK inspection workspace. Imported APKs are treated as untrusted input and are never executed or installed automatically.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => navigate({ name: 'import' })}
            className="rea-btn rea-btn-primary w-full sm:w-auto sm:min-w-[200px] h-11 px-6 rounded-xl bg-primary text-on-primary text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <Upload className="h-4.5 w-4.5 shrink-0" />
            Import APK
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: projects.length > 0 ? 'workspace' : 'projects' })}
            className="rea-btn w-full sm:w-auto h-11 px-5 rounded-xl border border-outline-variant bg-surface text-ink-primary text-sm font-medium flex items-center justify-center gap-2 hover:bg-surface-container whitespace-nowrap cursor-pointer"
          >
            <FolderOpen className="h-4 w-4 text-primary shrink-0" />
            {projects.length > 0 ? 'Open Workspace' : 'Browse Projects'}
          </button>
        </div>
      </section>

      {/* Local Project Summary */}
      <div className="flex flex-col gap-3">
        <SectionHeader
          title="Local Project Summary"
          icon={<HardDrive className="h-4.5 w-4.5" />}
        />

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 rea-stagger">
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
          <QuickActionTile
            icon={<FolderOpen className="h-4 w-4 shrink-0 text-primary" />}
            label="Projects"
            onClick={() => navigate({ name: 'projects' })}
          />
          <QuickActionTile
            icon={<Smartphone className="h-4 w-4 shrink-0 text-primary" />}
            label="Installed Apps"
            onClick={() => navigate({ name: 'installed_apps' })}
          />
          <QuickActionTile
            icon={<History className="h-4 w-4 shrink-0 text-primary" />}
            label="History"
            onClick={() => navigate({ name: 'history' })}
          />
        </div>
      </div>

      {/* Recent Projects */}
      <div className="flex flex-col gap-3">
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
          <div className="flex flex-col gap-2.5 rea-stagger">
            {recentProjects.map((project) => (
              <button
                key={project.id}
                type="button"
                onClick={() => {
                  selectProject(project.id);
                  navigate({ name: 'workspace' });
                }}
                className="group rea-card-hover w-full text-left rounded-xl border border-outline-variant bg-surface-low hover:border-primary/45 p-3.5 flex items-center gap-3 cursor-pointer"
              >
                <div className="rounded-xl bg-primary-container text-on-primary-container p-2.5 shrink-0">
                  <Smartphone className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-ink-primary truncate">{project.name}</div>
                  <div className="text-xs text-ink-secondary truncate tabular-nums">
                    {project.containerType} · {project.packageNameHint ?? project.fileMetadata.displayName} · {formatByteSize(project.fileMetadata.byteSize)}
                  </div>
                </div>
                <StatusChip
                  label={project.validationStatus.replace(/_/g, ' ')}
                  tone={validationStatusTone(project.validationStatus)}
                />
                <ArrowRight className="h-4 w-4 text-ink-secondary shrink-0 transition-transform duration-150 group-hover:translate-x-0.5 hidden sm:block" />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Recent Activity */}
      <div className="flex flex-col gap-3">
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
          <div className="rounded-2xl border border-outline-variant bg-surface-low rea-surface-card divide-y divide-outline-variant/70 overflow-hidden">
            {recentActivity.map((event) => (
              <div
                key={event.id}
                className="px-4 py-3 flex flex-col gap-1 hover:bg-surface-container/50 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink-primary truncate">{event.actionTitle}</span>
                  <span className="text-[11px] font-mono-code text-ink-secondary whitespace-nowrap shrink-0 tabular-nums">
                    {formatTimestamp(event.timestampEpochMs)}
                  </span>
                </div>
                <p className="text-xs text-ink-secondary">{event.detail}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Capability Posture */}
      <div className="flex flex-col gap-3">
        <SectionHeader
          title="Capability & Boundary Posture"
          icon={<Shield className="h-4.5 w-4.5" />}
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 rea-stagger">
          {capabilities.map((cap) => {
            const tone = capabilityStatusTone(cap.status);
            const icon =
              cap.category === 'STATIC_ANALYSIS' ? (
                <Cpu className="h-4 w-4" />
              ) : cap.category === 'STORAGE_AND_PERMISSIONS' ? (
                <HardDrive className="h-4 w-4" />
              ) : (
                <Shield className="h-4 w-4" />
              );
            return (
              <div
                key={cap.id}
                className="rounded-xl border border-outline-variant bg-surface-low rea-surface-card p-3.5 flex flex-col gap-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-primary shrink-0">{icon}</span>
                    <span className="text-sm font-semibold text-ink-primary truncate">{cap.title}</span>
                  </div>
                  <StatusChip label={capabilityStatusLabel(cap.status)} tone={tone} />
                </div>
                <p className="text-xs text-ink-secondary leading-relaxed">{cap.summary}</p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function QuickActionTile({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rea-card-hover min-h-13 sm:min-h-11 rounded-xl border border-outline-variant bg-surface-low hover:border-primary/40 text-ink-primary text-[11px] sm:text-xs font-semibold flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 px-2 py-2 leading-tight text-center cursor-pointer"
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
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
      className="group rea-card-hover text-left rounded-xl border border-outline-variant bg-surface-low hover:border-primary/45 p-3.5 sm:p-4 flex flex-col justify-between min-h-[112px] cursor-pointer"
    >
      <div className="flex items-center justify-between w-full">
        <span className="rounded-lg bg-primary-container/70 text-primary p-1.5">{icon}</span>
        <ArrowRight className="h-3.5 w-3.5 text-ink-secondary transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-primary" />
      </div>
      <div className="pt-3 flex flex-col gap-0.5">
        <span className="font-mono-code text-xl font-bold text-ink-primary tabular-nums truncate">
          {value}
        </span>
        <span className="text-sm font-semibold text-ink-primary truncate">{title}</span>
        <span className="text-xs text-ink-secondary truncate">{subtitle}</span>
      </div>
    </button>
  );
}

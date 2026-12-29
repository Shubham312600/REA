import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Download,
  ExternalLink,
  FolderOpen,
  Info,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { getActiveNativeProvider } from '../core/providers';
import type { VisibleInstalledApp } from '../core/providers/providerContracts';
import { downloadBlob } from '../engines/previewExport';
import {
  INSTALLED_APPS_PRIVACY_WARNING,
  exportInstalledAppsInventoryJson,
  filterInstalledApps,
  linkInstalledAppToProjects,
  type InstalledAppKindFilter,
} from '../features/installedApps/installedAppsModel';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  FilterChip,
  LoadingIndicator,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

export function InstalledAppsScreen() {
  const { projects, goBack, navigate, selectProject, showSnackbar } = useAppState();
  const [apps, setApps] = useState<VisibleInstalledApp[]>([]);
  const [visibilityNote, setVisibilityNote] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<InstalledAppKindFilter>('ALL');
  const [uninstallTarget, setUninstallTarget] = useState<VisibleInstalledApp | null>(null);
  const [busyPkg, setBusyPkg] = useState<string | null>(null);

  const loadApps = useCallback(async () => {
    setLoading(true);
    setUnavailableReason(null);
    const provider = getActiveNativeProvider();
    const res = await provider.listVisibleApps();
    if (!res.ok) {
      setApps([]);
      setVisibilityNote('');
      setUnavailableReason(res.error.message);
    } else {
      setApps(res.data.apps);
      setVisibilityNote(res.data.visibilityNote);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadApps();
  }, [loadApps]);

  useEffect(() => {
    if (!uninstallTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUninstallTarget(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uninstallTarget]);

  const filteredApps = useMemo(
    () => filterInstalledApps(apps, searchQuery, kindFilter),
    [apps, searchQuery, kindFilter],
  );

  const handleLaunch = async (app: VisibleInstalledApp) => {
    setBusyPkg(app.packageName);
    const res = await getActiveNativeProvider().launchApp(app.packageName);
    setBusyPkg(null);
    if (!res.ok) {
      showSnackbar(res.error.message);
      void loadApps();
      return;
    }
    showSnackbar(res.data.launched ? `Launched ${app.label}.` : `${app.label} has no launch intent.`);
  };

  const handleOpenAppInfo = async (app: VisibleInstalledApp) => {
    setBusyPkg(app.packageName);
    const res = await getActiveNativeProvider().openAppDetails(app.packageName);
    setBusyPkg(null);
    if (!res.ok) {
      showSnackbar(res.error.message);
      void loadApps();
    }
  };

  const handleConfirmUninstall = async () => {
    if (!uninstallTarget) return;
    const target = uninstallTarget;
    setUninstallTarget(null);
    setBusyPkg(target.packageName);
    const res = await getActiveNativeProvider().requestUninstall(target.packageName);
    setBusyPkg(null);
    if (!res.ok) {
      showSnackbar(res.error.message);
      void loadApps();
      return;
    }
    showSnackbar(`Android uninstall confirmation requested for ${target.label}.`);
  };

  const handleExport = () => {
    const json = exportInstalledAppsInventoryJson(apps, visibilityNote);
    downloadBlob(
      new Blob([json], { type: 'application/json' }),
      `rea-visible-apps-${Date.now()}.json`,
    );
    showSnackbar('Exported visible apps inventory JSON with privacy notice.');
  };

  return (
    <div className="min-h-full flex flex-col">
      <SubScreenTopBar
        title="Installed Apps"
        subtitle="Package-visibility filtered Android inventory"
        onBack={goBack}
        actions={
          <div className="flex items-center gap-1.5">
            {apps.length > 0 && (
              <button
                type="button"
                onClick={handleExport}
                className="rea-press h-9 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1 hover:bg-surface-container cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-primary" /> Export
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadApps()}
              aria-label="Refresh installed apps"
              className="rea-press h-9 w-9 rounded-lg border border-outline-variant bg-surface-low text-ink-primary flex items-center justify-center hover:bg-surface-container cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        }
      />

      <div className="rea-enter w-full max-w-[960px] mx-auto px-4 py-4 flex flex-col gap-3 pb-10">
        <div className="rea-surface-card rounded-xl border border-info/40 bg-info-container/25 p-3 text-xs text-ink-primary flex items-start gap-2.5">
          <Info className="h-4 w-4 text-info shrink-0 mt-0.5" />
          <div className="flex flex-col gap-1">
            <span className="font-semibold text-info">Filtered Visibility &amp; Privacy Notice</span>
            <p className="text-ink-secondary">{INSTALLED_APPS_PRIVACY_WARNING}</p>
            {visibilityNote && (
              <p className="font-mono-code text-[11px] text-ink-primary">{visibilityNote}</p>
            )}
          </div>
        </div>

        {loading ? (
          <LoadingIndicator caption="Querying visible Android packages…" />
        ) : unavailableReason ? (
          <EmptyState
            icon={<Smartphone className="h-7 w-7" />}
            title="Native Installed-App Query Unavailable"
            body={`${unavailableReason} REA never fabricates installed apps or requests QUERY_ALL_PACKAGES. Open this screen inside the Capacitor Android build to inspect packages visible to <queries>.`}
          />
        ) : (
          <>
            <div className="flex flex-col sm:flex-row gap-2">
              <label className="relative flex-1">
                <Search className="h-4 w-4 text-ink-secondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search label, package name, or version…"
                  aria-label="Search installed apps"
                  className="w-full h-10 rounded-xl border border-outline-variant bg-surface-low pl-9 pr-3 text-xs text-ink-primary focus:outline-none focus:border-primary"
                />
              </label>
              <div className="flex items-center gap-1.5">
                {(['ALL', 'USER', 'SYSTEM'] as const).map((k) => (
                  <FilterChip
                    key={k}
                    selected={kindFilter === k}
                    onClick={() => setKindFilter(k)}
                    label={k === 'ALL' ? `All (${apps.length})` : k === 'USER' ? 'User' : 'System'}
                  />
                ))}
              </div>
            </div>

            {filteredApps.length === 0 ? (
              <EmptyState
                icon={<Smartphone className="h-7 w-7" />}
                title="No Matching Visible Packages"
                body="Adjust the search query or filter chips, or refresh if an app was installed or removed."
              />
            ) : (
              <div className="rea-stagger flex flex-col gap-2.5">
                {filteredApps.map((app) => {
                  const link = linkInstalledAppToProjects(app, projects);
                  const isBusy = busyPkg === app.packageName;
                  return (
                    <div
                      key={app.packageName}
                      className="rea-surface-card rea-card-hover rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2.5"
                    >
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-ink-primary truncate">
                              {app.label}
                            </span>
                            <StatusChip
                              label={app.isSystemApp ? 'SYSTEM' : 'USER'}
                              tone={app.isSystemApp ? 'secondary' : 'info'}
                            />
                            {link.status === 'EXACT_VERSION_MATCH' && (
                              <StatusChip label="Linked Project (Exact)" tone="ready" />
                            )}
                            {link.status === 'PACKAGE_MATCH_DIFF_VERSION' && (
                              <StatusChip label="Linked Package (Diff Version)" tone="caution" />
                            )}
                          </div>
                          <div className="text-[11px] font-mono-code text-ink-secondary break-all mt-0.5">
                            {app.packageName}
                          </div>
                          <div className="text-[11px] text-ink-secondary tabular-nums mt-1">
                            Version {app.versionName} (code {app.versionCode}) • targetSdk {app.targetSdk}
                            {app.installerSource ? ` • installer: ${app.installerSource}` : ''}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        {link.projectId && (
                          <button
                            type="button"
                            onClick={() => {
                              selectProject(link.projectId!);
                              navigate({ name: 'project_detail', projectId: link.projectId! });
                            }}
                            className="rea-press h-8 px-2.5 rounded-lg bg-primary-container text-on-primary-container text-xs font-medium flex items-center gap-1 hover:opacity-90 cursor-pointer"
                          >
                            <FolderOpen className="h-3.5 w-3.5" /> Open Project
                          </button>
                        )}
                        {app.canLaunch && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleLaunch(app)}
                            className="rea-press h-8 px-2.5 rounded-lg border border-outline-variant bg-surface text-xs text-ink-primary flex items-center gap-1 hover:bg-surface-container disabled:opacity-50 cursor-pointer"
                          >
                            <Play className="h-3.5 w-3.5 text-ready" /> Launch
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleOpenAppInfo(app)}
                          className="rea-press h-8 px-2.5 rounded-lg border border-outline-variant bg-surface text-xs text-ink-primary flex items-center gap-1 hover:bg-surface-container disabled:opacity-50 cursor-pointer"
                        >
                          <ExternalLink className="h-3.5 w-3.5 text-primary" /> App Info
                        </button>
                        {!app.isSystemApp && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setUninstallTarget(app)}
                            className="rea-press h-8 px-2.5 rounded-lg border border-error/40 bg-error-container/30 text-xs text-error flex items-center gap-1 hover:opacity-90 disabled:opacity-50 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Uninstall
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {uninstallTarget && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="uninstall-dialog-title"
          className="rea-backdrop fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setUninstallTarget(null);
          }}
        >
          <div className="rea-pop rea-surface-overlay w-full max-w-md rounded-2xl border border-outline-variant bg-surface-low p-5 flex flex-col gap-3 shadow-xl">
            <div className="flex items-center gap-2 text-error">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              <h2 id="uninstall-dialog-title" className="font-display text-base font-semibold">
                Request Android Uninstall
              </h2>
            </div>
            <p className="text-xs text-ink-secondary">
              This will ask Android to show its standard uninstall confirmation dialog for{' '}
              <span className="font-semibold text-ink-primary">{uninstallTarget.label}</span> (
              <span className="font-mono-code">{uninstallTarget.packageName}</span>). REA never
              uninstalls apps silently or clears app data.
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setUninstallTarget(null)}
                className="rea-press h-9 px-3 rounded-lg border border-outline-variant text-xs font-medium text-ink-primary hover:bg-surface-container cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmUninstall()}
                className="rea-btn h-9 px-3 rounded-lg bg-error text-on-error text-xs font-semibold hover:opacity-90 cursor-pointer"
              >
                Open System Prompt
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

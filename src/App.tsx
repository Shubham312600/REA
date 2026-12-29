import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import {
  FolderKanban,
  History,
  Home,
  LayoutGrid,
  Moon,
  Search,
  Settings,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { useAppState, type AppRoute } from './state/AppStateContext';
import {
  exchangeNativeGitHubHandoff,
  type NativeOAuthCallbackDetail,
} from './features/github/githubClient';
import { LoadingIndicator } from './components/WorkstationUI';
import { CommandPalette } from './ui/CommandPalette';
import { buildCommandItems, type CommandItem } from './ui/commandPaletteItems';
import { HomeScreen } from './screens/HomeScreen';
import { ProjectsScreen } from './screens/ProjectsScreen';
import { WorkspaceScreen } from './screens/WorkspaceScreen';
import { HistoryScreen } from './screens/HistoryScreen';
import { AiScreen } from './screens/AiScreen';
import { SettingsScreen } from './screens/SettingsScreen';

const DiagnosticsScreen = lazy(() =>
  import('./screens/DiagnosticsScreen').then((m) => ({ default: m.DiagnosticsScreen })),
);
const ImportScreen = lazy(() =>
  import('./screens/ImportScreen').then((m) => ({ default: m.ImportScreen })),
);
const ProjectDetailScreen = lazy(() =>
  import('./screens/ProjectDetailScreen').then((m) => ({ default: m.ProjectDetailScreen })),
);
const DecompilerScreen = lazy(() =>
  import('./screens/DecompilerScreen').then((m) => ({ default: m.DecompilerScreen })),
);
const CodeExplorerScreen = lazy(() =>
  import('./screens/CodeExplorerScreen').then((m) => ({ default: m.CodeExplorerScreen })),
);
const PreviewLabScreen = lazy(() =>
  import('./screens/PreviewLabScreen').then((m) => ({ default: m.PreviewLabScreen })),
);
const ReconstructedPreviewScreen = lazy(() =>
  import('./screens/ReconstructedPreviewScreen').then((m) => ({
    default: m.ReconstructedPreviewScreen,
  })),
);
const ActualPreviewScreen = lazy(() =>
  import('./screens/ActualPreviewScreen').then((m) => ({ default: m.ActualPreviewScreen })),
);
const RuntimeMonitorScreen = lazy(() =>
  import('./screens/RuntimeMonitorScreen').then((m) => ({ default: m.RuntimeMonitorScreen })),
);
const CallGraphScreen = lazy(() =>
  import('./screens/CallGraphScreen').then((m) => ({ default: m.CallGraphScreen })),
);
const CodeEditorScreen = lazy(() =>
  import('./screens/CodeEditorScreen').then((m) => ({ default: m.CodeEditorScreen })),
);
const LiveUpdateScreen = lazy(() =>
  import('./screens/LiveUpdateScreen').then((m) => ({ default: m.LiveUpdateScreen })),
);
const AdvancedToolsScreen = lazy(() =>
  import('./screens/AdvancedToolsScreen').then((m) => ({ default: m.AdvancedToolsScreen })),
);
const ApkCompareScreen = lazy(() =>
  import('./screens/ApkCompareScreen').then((m) => ({ default: m.ApkCompareScreen })),
);
const InstalledAppsScreen = lazy(() =>
  import('./screens/InstalledAppsScreen').then((m) => ({ default: m.InstalledAppsScreen })),
);
const LocalExecutionScreen = lazy(() =>
  import('./screens/LocalExecutionScreen').then((m) => ({ default: m.LocalExecutionScreen })),
);

type TopLevelTab = 'home' | 'projects' | 'workspace' | 'history' | 'ai';

const NAV_ITEMS: { id: TopLevelTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'projects', label: 'Projects', icon: FolderKanban },
  { id: 'workspace', label: 'Workspace', icon: LayoutGrid },
  { id: 'history', label: 'History', icon: History },
  { id: 'ai', label: 'AI', icon: Sparkles },
];

function renderRoute(route: AppRoute) {
  switch (route.name) {
    case 'home':
      return <HomeScreen />;
    case 'projects':
      return <ProjectsScreen />;
    case 'workspace':
      return <WorkspaceScreen />;
    case 'history':
      return <HistoryScreen />;
    case 'ai':
      return (
        <AiScreen
          initialSessionId={route.sessionId}
          initialMode={route.mode}
          initialTeamRunId={route.teamRunId}
        />
      );
    case 'settings':
      return <SettingsScreen />;
    case 'diagnostics':
      return <DiagnosticsScreen initialTab={route.initialTab} />;
    case 'import':
      return <ImportScreen />;
    case 'project_detail':
      return <ProjectDetailScreen projectId={route.projectId} />;
    case 'compare':
      return (
        <ApkCompareScreen
          leftProjectId={route.leftProjectId}
          rightProjectId={route.rightProjectId}
        />
      );
    case 'installed_apps':
      return <InstalledAppsScreen />;
    case 'decompiler':
      return <DecompilerScreen projectId={route.projectId} />;
    case 'explorer':
      return (
        <CodeExplorerScreen
          projectId={route.projectId}
          initialDocumentId={route.documentId}
          initialMethodId={route.methodId}
        />
      );
    case 'preview_lab':
      return <PreviewLabScreen projectId={route.projectId} />;
    case 'preview':
      return <ReconstructedPreviewScreen projectId={route.projectId} initialDocumentId={route.documentId} />;
    case 'actual_preview':
      return <ActualPreviewScreen projectId={route.projectId} />;
    case 'runtime_monitor':
      return <RuntimeMonitorScreen projectId={route.projectId} />;
    case 'local_execution':
      return <LocalExecutionScreen projectId={route.projectId} />;
    case 'call_graph':
      return (
        <CallGraphScreen
          projectId={route.projectId}
          initialLayer={route.initialLayer}
          initialSymbolId={route.initialSymbolId}
        />
      );
    case 'editor':
      return (
        <CodeEditorScreen
          projectId={route.projectId}
          initialArtifactId={route.initialArtifactId}
          initialMode={route.initialMode}
        />
      );
    case 'live_update':
      return (
        <LiveUpdateScreen
          projectId={route.projectId}
          initialTarget={route.initialTarget}
        />
      );
    case 'advanced_tools':
      return (
        <AdvancedToolsScreen
          projectId={route.projectId}
          initialTab={route.initialTab}
        />
      );
  }
}

function getRouteKey(route: AppRoute): string {
  switch (route.name) {
    case 'ai':
      return `ai:${route.mode ?? 'chat'}:${route.sessionId ?? ''}:${route.teamRunId ?? ''}`;
    case 'project_detail':
    case 'decompiler':
    case 'explorer':
    case 'preview_lab':
    case 'preview':
    case 'actual_preview':
    case 'runtime_monitor':
    case 'call_graph':
    case 'editor':
    case 'live_update':
    case 'advanced_tools':
      return `${route.name}:${route.projectId}`;
    case 'local_execution':
      return `local_execution:${route.projectId ?? 'none'}`;
    case 'compare':
      return `compare:${route.leftProjectId ?? ''}:${route.rightProjectId ?? ''}`;
    default:
      return route.name;
  }
}

export default function App() {
  const {
    route,
    navigate,
    projects,
    selectedProjectId,
    resolvedTheme,
    updateThemeMode,
    refreshStorage,
    snackbarMessage,
    consumeSnackbar,
    showSnackbar,
  } = useAppState();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const isTopLevel = NAV_ITEMS.some((item) => item.id === route.name) || route.name === 'settings';
  const routeKey = getRouteKey(route);

  const commandItems = useMemo(
    () =>
      buildCommandItems({
        projects,
        selectedProjectId,
        resolvedTheme,
      }),
    [projects, resolvedTheme, selectedProjectId],
  );

  const handleSelectCommand = useCallback(
    (item: CommandItem) => {
      setPaletteOpen(false);
      if (item.action.kind === 'route') {
        navigate(item.action.route);
        return;
      }
      if (item.action.kind === 'toggle_theme') {
        const next = resolvedTheme === 'DARK' ? 'LIGHT' : 'DARK';
        updateThemeMode(next);
        showSnackbar(`Switched to ${next === 'DARK' ? 'Dark' : 'Light'} mode.`);
        return;
      }
      if (item.action.kind === 'refresh_storage') {
        void refreshStorage();
        showSnackbar('Refreshing local storage summary…');
      }
    },
    [navigate, refreshStorage, resolvedTheme, showSnackbar, updateThemeMode],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    const onOpenEvent = () => setPaletteOpen(true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('rea:open-command-palette', onOpenEvent);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('rea:open-command-palette', onOpenEvent);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const processed = new Set<string>();
    const processHandoff = async (detail?: NativeOAuthCallbackDetail) => {
      if (!detail) return;
      if (detail.error) {
        if (processed.has('error:auth_failed')) return;
        processed.add('error:auth_failed');
        const msg = 'GitHub sign-in was cancelled or failed. Try again.';
        if (active) showSnackbar(msg);
        window.dispatchEvent(new CustomEvent('rea:github-auth-error', { detail: { message: msg } }));
        return;
      }
      if (!detail.handoff || processed.has(detail.handoff)) return;
      processed.add(detail.handoff);
      try {
        const { user } = await exchangeNativeGitHubHandoff(detail.handoff);
        if (active) showSnackbar(`GitHub connected as @${user.login}.`);
        window.dispatchEvent(new CustomEvent('rea:github-auth-updated'));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to finish GitHub sign-in.';
        if (active) showSnackbar(msg);
        window.dispatchEvent(new CustomEvent('rea:github-auth-error', { detail: { message: msg } }));
      }
    };

    if (window.__REA_PENDING_OAUTH_HANDOFF__) {
      const pending = window.__REA_PENDING_OAUTH_HANDOFF__;
      delete window.__REA_PENDING_OAUTH_HANDOFF__;
      void processHandoff(pending);
    }

    const onCallback = (event: Event) => {
      const custom = event as CustomEvent<NativeOAuthCallbackDetail>;
      delete window.__REA_PENDING_OAUTH_HANDOFF__;
      void processHandoff(custom.detail);
    };

    window.addEventListener('rea:oauth-callback', onCallback);
    return () => {
      active = false;
      window.removeEventListener('rea:oauth-callback', onCallback);
    };
  }, [showSnackbar]);

  return (
    <div className="h-screen w-screen overflow-hidden bg-canvas text-ink-primary flex flex-col md:flex-row">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:rounded-lg focus:bg-primary focus:px-3.5 focus:py-2 focus:text-xs focus:font-semibold focus:text-on-primary focus:shadow-lg"
      >
        Skip to main content
      </a>
      {/* Side Navigation Rail (md+ / landscape) */}
      {isTopLevel && (
        <aside
          aria-label="Primary navigation"
          className="hidden md:flex flex-col w-20 lg:w-60 shrink-0 border-r border-outline-variant bg-surface-low py-4 px-2.5 lg:px-3 gap-1.5"
        >
          <div className="flex items-center gap-2.5 px-2 pb-3.5 mb-1 border-b border-outline-variant/70">
            <img
              src="/icon.png"
              alt="APK Inspector Studio"
              className="h-8 w-8 rounded-lg shrink-0 object-cover rea-nav-icon"
            />
            <div className="hidden lg:block min-w-0">
              <div className="font-display text-sm font-bold text-ink-primary truncate">
                APK Inspector
              </div>
              <div className="text-[11px] text-ink-secondary truncate">Studio Workstation</div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Open command palette"
            className="mb-1.5 flex items-center justify-center lg:justify-between gap-2 rounded-xl border border-outline-variant bg-surface px-2 lg:px-3 py-2 text-xs text-ink-secondary hover:border-primary/40 hover:text-ink-primary hover:bg-surface-container rea-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <Search className="h-4 w-4 shrink-0" />
              <span className="hidden lg:inline truncate">Quick jump…</span>
            </span>
            <kbd className="hidden lg:inline-flex items-center rounded border border-outline-variant bg-surface-container px-1.5 py-0.5 font-mono-code text-[10px] text-ink-secondary shrink-0">
              ⌘K
            </kbd>
          </button>

          <nav aria-label="Workspace sections" className="flex flex-col gap-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = route.name === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => navigate({ name: item.id })}
                  className={`rea-rail-btn flex flex-col lg:flex-row items-center lg:gap-3 gap-1 rounded-xl px-2 lg:px-3 py-2.5 text-xs font-medium whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                    active
                      ? 'bg-primary-container text-on-primary-container rea-surface-card'
                      : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-container'
                  }`}
                >
                  <Icon className="rea-nav-icon h-4.5 w-4.5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="mt-auto pt-2.5 border-t border-outline-variant/70 flex flex-col gap-1">
            <button
              type="button"
              onClick={() => {
                const next = resolvedTheme === 'DARK' ? 'LIGHT' : 'DARK';
                updateThemeMode(next);
              }}
              aria-label={`Switch to ${resolvedTheme === 'DARK' ? 'light' : 'dark'} theme`}
              className="rea-rail-btn w-full flex flex-col lg:flex-row items-center lg:gap-3 gap-1 rounded-xl px-2 lg:px-3 py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-container whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {resolvedTheme === 'DARK' ? (
                <Sun className="rea-nav-icon h-4.5 w-4.5 shrink-0" />
              ) : (
                <Moon className="rea-nav-icon h-4.5 w-4.5 shrink-0" />
              )}
              <span className="hidden lg:inline truncate">
                {resolvedTheme === 'DARK' ? 'Light theme' : 'Dark theme'}
              </span>
            </button>

            <button
              type="button"
              aria-current={route.name === 'settings' ? 'page' : undefined}
              onClick={() => navigate({ name: 'settings' })}
              className={`rea-rail-btn w-full flex flex-col lg:flex-row items-center lg:gap-3 gap-1 rounded-xl px-2 lg:px-3 py-2.5 text-xs font-medium whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                route.name === 'settings'
                  ? 'bg-primary-container text-on-primary-container rea-surface-card'
                  : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-container'
              }`}
            >
              <Settings className="rea-nav-icon h-4.5 w-4.5 shrink-0" />
              <span className="truncate">Settings</span>
            </button>
          </div>
        </aside>
      )}

      {/* Main Content */}
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 min-w-0 min-h-0 overflow-y-auto flex flex-col focus:outline-none"
      >
        <Suspense fallback={<LoadingIndicator caption="Loading module…" />}>
          <div key={routeKey} className="rea-route-enter flex-1 min-h-0 flex flex-col">
            {renderRoute(route)}
          </div>
        </Suspense>
      </main>

      {/* Bottom Navigation Bar (mobile portrait) */}
      {isTopLevel && (
        <nav
          aria-label="Bottom navigation"
          className="md:hidden shrink-0 border-t border-outline-variant bg-surface-low/95 backdrop-blur-md px-1.5 pt-1.5 pb-safe flex items-center justify-around z-30"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = route.name === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate({ name: item.id })}
                className={`rea-rail-btn relative flex flex-col items-center justify-center gap-0.5 rounded-xl px-3 py-1.5 min-w-[60px] text-[11px] font-medium whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  active ? 'text-on-primary-container bg-primary-container' : 'text-ink-secondary'
                }`}
              >
                <Icon className="rea-nav-icon h-4.5 w-4.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Command Palette (Ctrl/Cmd+K) */}
      <CommandPalette
        open={paletteOpen}
        items={commandItems}
        onClose={() => setPaletteOpen(false)}
        onSelect={handleSelectCommand}
      />

      {/* Snackbar Toast */}
      {snackbarMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 md:bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-md w-[calc(100%-2rem)] rea-toast-enter"
        >
          <button
            type="button"
            onClick={consumeSnackbar}
            aria-label={`Dismiss notification: ${snackbarMessage}`}
            className="w-full flex items-center justify-between gap-3 rounded-xl border border-primary/40 bg-surface-container px-4 py-2.5 text-left text-xs font-medium text-ink-primary rea-surface-overlay rea-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span className="min-w-0 flex-1 leading-snug">{snackbarMessage}</span>
            <X className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
          </button>
        </div>
      )}
    </div>
  );
}

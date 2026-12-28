import React, { Suspense, lazy, useEffect } from 'react';
import {
  FolderKanban,
  History,
  Home,
  LayoutGrid,
  Settings,
  Sparkles,
} from 'lucide-react';
import { useAppState, type AppRoute } from './state/AppStateContext';
import {
  exchangeNativeGitHubHandoff,
  type NativeOAuthCallbackDetail,
} from './features/github/githubClient';
import { LoadingIndicator } from './components/WorkstationUI';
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

export default function App() {
  const { route, navigate, snackbarMessage, consumeSnackbar, showSnackbar } = useAppState();
  const isTopLevel = NAV_ITEMS.some((item) => item.id === route.name) || route.name === 'settings';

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
          className="hidden md:flex flex-col w-20 lg:w-52 shrink-0 border-r border-outline-variant bg-surface-low py-4 px-2.5 gap-1"
        >
          <div className="flex items-center gap-2.5 px-2 pb-4 mb-2 border-b border-outline-variant/60">
            <img
              src="/icon.png"
              alt="APK Inspector Studio"
              className="h-8 w-8 rounded-lg shrink-0 object-cover"
            />
            <div className="hidden lg:block min-w-0">
              <div className="font-display text-sm font-bold text-ink-primary truncate">
                APK Inspector
              </div>
              <div className="text-[10px] font-mono-code text-primary truncate">Studio</div>
            </div>
          </div>

          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = route.name === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate({ name: item.id })}
                className={`flex flex-col lg:flex-row items-center lg:gap-3 gap-1 rounded-xl px-2 lg:px-3 py-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  active
                    ? 'bg-primary-container text-on-primary-container'
                    : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-container'
                }`}
              >
                <Icon className="h-5 w-5 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}

          <div className="mt-auto pt-2 border-t border-outline-variant/60">
            <button
              type="button"
              aria-current={route.name === 'settings' ? 'page' : undefined}
              onClick={() => navigate({ name: 'settings' })}
              className={`w-full flex flex-col lg:flex-row items-center lg:gap-3 gap-1 rounded-xl px-2 lg:px-3 py-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                route.name === 'settings'
                  ? 'bg-primary-container text-on-primary-container'
                  : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-container'
              }`}
            >
              <Settings className="h-5 w-5 shrink-0" />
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
          {renderRoute(route)}
        </Suspense>
      </main>

      {/* Bottom Navigation Bar (mobile portrait) */}
      {isTopLevel && (
        <nav
          aria-label="Bottom navigation"
          className="md:hidden shrink-0 border-t border-outline-variant bg-surface-low px-2 py-1.5 flex items-center justify-around z-30"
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
                className={`flex flex-col items-center justify-center gap-0.5 rounded-xl px-3 py-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  active ? 'text-on-primary-container bg-primary-container' : 'text-ink-secondary'
                }`}
              >
                <Icon className="h-4.5 w-4.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Snackbar Toast */}
      {snackbarMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-18 md:bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-md w-[calc(100%-2rem)]"
        >
          <button
            type="button"
            onClick={consumeSnackbar}
            aria-label={`Dismiss notification: ${snackbarMessage}`}
            className="w-full rounded-xl border border-primary/40 bg-surface-container px-4 py-2.5 text-left text-xs font-medium text-ink-primary shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {snackbarMessage}
          </button>
        </div>
      )}
    </div>
  );
}

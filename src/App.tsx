import React from 'react';
import {
  FolderKanban,
  History,
  Home,
  LayoutGrid,
  Settings,
} from 'lucide-react';
import { useAppState, type AppRoute } from './state/AppStateContext';
import { HomeScreen } from './screens/HomeScreen';
import { ProjectsScreen } from './screens/ProjectsScreen';
import { WorkspaceScreen } from './screens/WorkspaceScreen';
import { HistoryScreen } from './screens/HistoryScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { DiagnosticsScreen } from './screens/DiagnosticsScreen';
import { ImportScreen } from './screens/ImportScreen';
import { ProjectDetailScreen } from './screens/ProjectDetailScreen';
import { DecompilerScreen } from './screens/DecompilerScreen';
import { CodeExplorerScreen } from './screens/CodeExplorerScreen';
import { ReconstructedPreviewScreen } from './screens/ReconstructedPreviewScreen';
import { ActualPreviewScreen } from './screens/ActualPreviewScreen';
import { RuntimeMonitorScreen } from './screens/RuntimeMonitorScreen';
import { CallGraphScreen } from './screens/CallGraphScreen';
import { CodeEditorScreen } from './screens/CodeEditorScreen';
import { LiveUpdateScreen } from './screens/LiveUpdateScreen';
import { AdvancedToolsScreen } from './screens/AdvancedToolsScreen';

type TopLevelTab = 'home' | 'projects' | 'workspace' | 'history' | 'settings';

const NAV_ITEMS: { id: TopLevelTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'projects', label: 'Projects', icon: FolderKanban },
  { id: 'workspace', label: 'Workspace', icon: LayoutGrid },
  { id: 'history', label: 'History', icon: History },
  { id: 'settings', label: 'Settings', icon: Settings },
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
    case 'settings':
      return <SettingsScreen />;
    case 'diagnostics':
      return <DiagnosticsScreen />;
    case 'import':
      return <ImportScreen />;
    case 'project_detail':
      return <ProjectDetailScreen projectId={route.projectId} />;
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
    case 'preview':
      return <ReconstructedPreviewScreen projectId={route.projectId} initialDocumentId={route.documentId} />;
    case 'actual_preview':
      return <ActualPreviewScreen projectId={route.projectId} />;
    case 'runtime_monitor':
      return <RuntimeMonitorScreen projectId={route.projectId} />;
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
  const { route, navigate, snackbarMessage, consumeSnackbar } = useAppState();
  const isTopLevel = NAV_ITEMS.some((item) => item.id === route.name);
  const mainRef = React.useRef<HTMLElement>(null);
  const previousRoute = React.useRef(route.name);

  React.useEffect(() => {
    if (previousRoute.current === route.name) return;
    previousRoute.current = route.name;
    mainRef.current?.scrollTo({ top: 0 });
    mainRef.current?.focus({ preventScroll: true });
  }, [route.name]);

  return (
    <div className="app-shell h-screen w-screen overflow-hidden bg-canvas text-ink-primary flex flex-col md:flex-row">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      {/* Side Navigation Rail (md+ / landscape) */}
      {isTopLevel && (
        <nav aria-label="Primary navigation" className="hidden md:flex flex-col w-20 lg:w-52 shrink-0 border-r border-outline-variant bg-surface-low py-4 px-2.5 gap-1">
          <div className="flex items-center gap-2.5 px-2 pb-4 mb-2 border-b border-outline-variant/60">
            <img
              src="/icon.png"
              alt=""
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
                className={`flex flex-col lg:flex-row items-center lg:gap-3 gap-1 rounded-xl px-2 lg:px-3 py-2.5 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-primary-container text-on-primary-container'
                    : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-container'
                }`}
              >
                <Icon aria-hidden="true" className="h-5 w-5 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Main Content */}
      <main id="main-content" ref={mainRef} tabIndex={-1} aria-label="Main content" className="flex-1 min-w-0 min-h-0 overflow-y-auto flex flex-col">
        {renderRoute(route)}
      </main>

      {/* Bottom Navigation Bar (mobile portrait) */}
      {isTopLevel && (
        <nav aria-label="Primary navigation" className="md:hidden shrink-0 border-t border-outline-variant bg-surface-low px-2 py-1.5 flex items-center justify-around z-30">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = route.name === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate({ name: item.id })}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-11 min-w-0 flex-1 rounded-xl px-1 py-1.5 text-[11px] font-medium transition-colors ${
                  active ? 'text-on-primary-container bg-primary-container' : 'text-ink-secondary'
                }`}
              >
                <Icon aria-hidden="true" className="h-4.5 w-4.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Snackbar Toast */}
      {snackbarMessage && (
        <div role="status" className="fixed bottom-18 md:bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-md w-[calc(100%-2rem)]">
          <button
            type="button"
            onClick={consumeSnackbar}
            className="w-full rounded-xl border border-primary/40 bg-surface-container px-4 py-2.5 text-left text-xs font-medium text-ink-primary shadow-lg"
          >
            {snackbarMessage}
          </button>
        </div>
      )}
    </div>
  );
}

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type {
  ActivityEventRecord,
  AnalysisJobRecord,
  AppSettings,
  CrashReport,
  DetailedStorageStats,
  InspectorProject,
  LogEntry,
  LogLevel,
  SecurityLimitPreset,
  ThemeMode,
  WorkspaceLayoutMode,
  WorkspaceStorageSummary,
} from '../core/models';
import { classifyUnknownError } from '../core/errorModel';
import { redactLogText, sanitizeRuntimeDetail, shouldLogLevel } from '../core/logger';
import {
  getActiveNativeProvider,
  isPluginHealthStale,
  mergeSinglePluginHealth,
  performAllPluginHealthChecks,
  performNativeCapabilityHandshake,
  performSinglePluginHealthCheck,
  type NativeCapabilityHandshake,
  type PluginHealthRegistrySnapshot,
  type ReaNativePluginId,
} from '../core/providers';
import { installSessionStore } from '../core/installSessionStore';
import { nativeStagingStore } from '../core/nativeStagingStore';
import { APP_BUILD_INFO, createSecurityLimitsFromPreset } from '../core/security';
import { localStore } from '../core/storage';
import {
  clampAutoContinueIntervalSeconds,
  clampAutoContinueMaxBatches,
  clampAutoContinueMaxMinutes,
} from '../features/ai/reaAutoContinue';

export type AppRoute =
  | { name: 'home' }
  | { name: 'projects' }
  | { name: 'workspace' }
  | { name: 'history' }
  | { name: 'ai'; sessionId?: string; mode?: 'chat' | 'team'; teamRunId?: string }
  | { name: 'settings' }
  | { name: 'diagnostics'; initialTab?: 'LOGS' | 'TESTING_LAB' | 'STORAGE' | 'NATIVE_PLUGINS' }
  | { name: 'import' }
  | { name: 'project_detail'; projectId: string }
  | { name: 'compare'; leftProjectId?: string; rightProjectId?: string }
  | { name: 'installed_apps' }
  | { name: 'decompiler'; projectId: string }
  | { name: 'explorer'; projectId: string; documentId?: string; methodId?: string }
  | { name: 'preview_lab'; projectId: string }
  | { name: 'preview'; projectId: string; documentId?: string }
  | { name: 'actual_preview'; projectId: string }
  | { name: 'runtime_monitor'; projectId: string }
  | { name: 'local_execution'; projectId?: string }
  | {
      name: 'call_graph';
      projectId: string;
      initialLayer?: 'STATIC' | 'RUNTIME' | 'TIMELINE' | 'COMPARE';
      initialSymbolId?: string;
    }
  | {
      name: 'editor';
      projectId: string;
      initialArtifactId?: string;
      initialMode?: 'EDIT' | 'DIFF' | 'REVISIONS';
    }
  | {
      name: 'live_update';
      projectId: string;
      initialTarget?: 'RECONSTRUCTED_PREVIEW' | 'DEBUG_SELF_TEST_TARGET' | 'IMPORTED_RELEASE_APK';
    }
  | {
      name: 'advanced_tools';
      projectId: string;
      initialTab?:
        | 'DASHBOARD'
        | 'NATIVE_ELF'
        | 'NETWORK'
        | 'DATABASE'
        | 'MANIFEST'
        | 'DIAGNOSTICS'
        | 'ROOT_ADAPTER';
    };

interface AppStateContextValue {
  route: AppRoute;
  canGoBack: boolean;
  navigate: (next: AppRoute, options?: { replace?: boolean }) => void;
  goBack: () => void;
  settings: AppSettings;
  resolvedTheme: 'DARK' | 'LIGHT';
  updateThemeMode: (mode: ThemeMode) => void;
  updateWorkspaceLayout: (mode: WorkspaceLayoutMode) => void;
  updateSecurityPreset: (preset: SecurityLimitPreset) => void;
  updateLoggingEnabled: (enabled: boolean) => void;
  updateMinLogLevel: (level: LogLevel) => void;
  updateAiAutoContinue: (enabled: boolean) => void;
  updateAiAutoContinueResponses: (enabled: boolean) => void;
  updateAiAutoContinueMaxBatches: (maxBatches: number) => void;
  updateAiAutoContinueMaxMinutes: (maxMinutes: number) => void;
  updateAiAutoContinueIntervalSeconds: (intervalSeconds: number) => void;
  projects: InspectorProject[];
  selectedProjectId: string | null;
  selectedProject: InspectorProject | null;
  selectProject: (projectId: string | null) => void;
  upsertProject: (project: InspectorProject) => void;
  renameProject: (projectId: string, newName: string) => void;
  removeProjectFromList: (projectId: string) => Promise<void>;
  deleteProjectWorkingData: (projectId: string) => Promise<void>;
  jobs: AnalysisJobRecord[];
  recordJob: (job: AnalysisJobRecord) => void;
  activity: ActivityEventRecord[];
  recordActivity: (title: string, detail: string) => void;
  logs: LogEntry[];
  appendLog: (level: LogLevel, tag: string, message: string, diagnosticId?: string) => LogEntry | null;
  clearLogs: () => void;
  crashReport: CrashReport | null;
  clearCrashReport: () => void;
  reportUnhandledError: (err: unknown, sourceStage: string) => void;
  lastOperation: string | null;
  storageSummary: WorkspaceStorageSummary | null;
  detailedStorageStats: DetailedStorageStats | null;
  refreshStorage: () => Promise<void>;
  clearDerivedCaches: () => Promise<void>;
  clearAllLocalData: () => Promise<void>;
  nativeHandshake: NativeCapabilityHandshake | null;
  refreshNativeHandshake: () => Promise<NativeCapabilityHandshake | null>;
  pluginHealth: PluginHealthRegistrySnapshot | null;
  pluginHealthChecking: boolean;
  refreshPluginHealth: (options?: { force?: boolean }) => Promise<PluginHealthRegistrySnapshot | null>;
  retryPluginHealth: (pluginId: ReaNativePluginId) => Promise<void>;
  snackbarMessage: string | null;
  showSnackbar: (message: string) => void;
  consumeSnackbar: () => void;
}

const AppStateContext = createContext<AppStateContextValue | null>(null);

function applyThemeClass(mode: ThemeMode): 'DARK' | 'LIGHT' {
  const root = document.documentElement;
  const prefersDark =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const isDark = mode === 'DARK' || (mode === 'SYSTEM' && prefersDark);
  root.classList.toggle('dark', isDark);
  root.style.colorScheme = isDark ? 'dark' : 'light';
  return isDark ? 'DARK' : 'LIGHT';
}

export function AppStateProvider({ children }: { children: React.ReactNode }) {
  const [navStack, setNavStack] = useState<AppRoute[]>([{ name: 'home' }]);
  const [settings, setSettings] = useState<AppSettings>(() => localStore.getSettings());
  const [projects, setProjects] = useState<InspectorProject[]>(() => localStore.getProjects());
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(() =>
    localStore.getSelectedProjectId(),
  );
  const [jobs, setJobs] = useState<AnalysisJobRecord[]>(() => localStore.getJobs());
  const [activity, setActivity] = useState<ActivityEventRecord[]>(() => localStore.getActivity());
  const [logs, setLogs] = useState<LogEntry[]>(() => localStore.getLogs());
  const [crashReport, setCrashReport] = useState<CrashReport | null>(() =>
    localStore.getCrashReport(),
  );
  const [lastOperation, setLastOperation] = useState<string | null>(null);
  const [storageSummary, setStorageSummary] = useState<WorkspaceStorageSummary | null>(null);
  const [detailedStorageStats, setDetailedStorageStats] = useState<DetailedStorageStats | null>(null);
  const [nativeHandshake, setNativeHandshake] = useState<NativeCapabilityHandshake | null>(null);
  const [pluginHealth, setPluginHealth] = useState<PluginHealthRegistrySnapshot | null>(null);
  const [pluginHealthChecking, setPluginHealthChecking] = useState(false);
  const [snackbarMessage, setSnackbarMessage] = useState<string | null>(null);

  const [resolvedTheme, setResolvedTheme] = useState<'DARK' | 'LIGHT'>(() =>
    applyThemeClass(localStore.getSettings().themeMode),
  );

  const refreshPluginHealth = useCallback(
    async (options?: { force?: boolean }): Promise<PluginHealthRegistrySnapshot | null> => {
      const force = Boolean(options?.force);
      if (
        !force &&
        pluginHealth &&
        !Object.values(pluginHealth.plugins).some((entry) =>
          isPluginHealthStale(entry, Date.now(), pluginHealth.staleAfterMs),
        )
      ) {
        return pluginHealth;
      }
      setPluginHealthChecking(true);
      try {
        const snapshot = await performAllPluginHealthChecks();
        setPluginHealth(snapshot);
        return snapshot;
      } catch {
        return null;
      } finally {
        setPluginHealthChecking(false);
      }
    },
    [pluginHealth],
  );

  const retryPluginHealth = useCallback(async (pluginId: ReaNativePluginId) => {
    setPluginHealth((prev) =>
      prev
        ? mergeSinglePluginHealth(prev, {
            ...prev.plugins[pluginId],
            state: 'CHECKING',
            safeMessage: `Rechecking ${pluginId}…`,
          })
        : prev,
    );
    const updated = await performSinglePluginHealthCheck(pluginId);
    setPluginHealth((prev) => (prev ? mergeSinglePluginHealth(prev, updated) : prev));
  }, []);

  const refreshNativeHandshake = useCallback(async (): Promise<NativeCapabilityHandshake | null> => {
    try {
      const result = await performNativeCapabilityHandshake();
      setNativeHandshake(result);
      return result;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    performNativeCapabilityHandshake()
      .then((result) => {
        if (active) setNativeHandshake(result);
      })
      .catch(() => {
        if (active) setNativeHandshake(null);
      });
    performAllPluginHealthChecks()
      .then((snapshot) => {
        if (active) setPluginHealth(snapshot);
      })
      .catch(() => {
        // Leave null; diagnostics tab allows retry
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshPluginHealth({ force: false });
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [refreshPluginHealth]);

  const route = navStack[navStack.length - 1];

  useEffect(() => {
    setResolvedTheme(applyThemeClass(settings.themeMode));
    if (settings.themeMode === 'SYSTEM' && typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const handler = () => setResolvedTheme(applyThemeClass('SYSTEM'));
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
      }
      mq.addListener(handler);
      return () => mq.removeListener(handler);
    }
  }, [settings.themeMode]);

  const refreshStorage = useCallback(async () => {
    const detailed = await localStore.estimateDetailedStorageStats();
    setDetailedStorageStats(detailed);
    setStorageSummary({
      workspacePathLabel: detailed.workspacePathLabel,
      availableBytes: detailed.availableBytes,
      usedWorkspaceBytes: detailed.usedWorkspaceBytes,
      usedDiagnosticsBytes: detailed.usedDiagnosticsBytes,
      isWritable: detailed.isWritable,
    });
  }, []);

  useEffect(() => {
    refreshStorage();
  }, [refreshStorage, projects.length, logs.length]);

  const showSnackbar = useCallback((message: string) => {
    setSnackbarMessage(message);
  }, []);

  const consumeSnackbar = useCallback(() => {
    setSnackbarMessage(null);
  }, []);

  useEffect(() => {
    if (!snackbarMessage) return;
    const t = setTimeout(() => setSnackbarMessage(null), 3200);
    return () => clearTimeout(t);
  }, [snackbarMessage]);

  const appendLog = useCallback(
    (level: LogLevel, tag: string, message: string, diagnosticId?: string): LogEntry | null => {
      if (!settings.loggingEnabled || !shouldLogLevel(level, settings.minimumLogLevel)) {
        return null;
      }
      const redacted = redactLogText(message);
      const entry: LogEntry = {
        id: Date.now() + Math.floor(Math.random() * 1000),
        level,
        tag,
        message: redacted.sanitizedText,
        timestampEpochMs: Date.now(),
        diagnosticId,
        redactionsApplied: redacted.redactionCount,
      };
      setLogs((prev) => {
        const next = [entry, ...prev].slice(0, 500);
        localStore.saveLogs(next);
        return next;
      });
      return entry;
    },
    [settings.loggingEnabled, settings.minimumLogLevel],
  );

  const recordActivity = useCallback((actionTitle: string, detail: string) => {
    setLastOperation(`${actionTitle}: ${detail}`.slice(0, 120));
    const event: ActivityEventRecord = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      actionTitle,
      detail,
      timestampEpochMs: Date.now(),
    };
    setActivity((prev) => {
      const next = [event, ...prev].slice(0, 100);
      localStore.saveActivity(next);
      return next;
    });
  }, []);

  const reportUnhandledError = useCallback(
    (err: unknown, sourceStage: string) => {
      const typed = classifyUnknownError(err, sourceStage);
      const rawStack = err instanceof Error ? err.stack : undefined;
      const report: CrashReport = {
        diagnosticId: typed.diagnosticId,
        exceptionType: err instanceof Error ? err.name || 'Error' : typed.category,
        errorCode: typed.code,
        redactedMessage: sanitizeRuntimeDetail(
          err instanceof Error ? err.message || typed.userMessage : typed.userMessage,
          320,
        ).text,
        redactedStack: rawStack ? sanitizeRuntimeDetail(rawStack, 1200).text : undefined,
        sourceStage: sanitizeRuntimeDetail(sourceStage, 80).text,
        lastOperation,
        projectId: selectedProjectId,
        appVersion: `${APP_BUILD_INFO.versionName} (${APP_BUILD_INFO.versionCode})`,
        timestampEpochMs: Date.now(),
      };
      localStore.saveCrashReport(report);
      setCrashReport(report);
      appendLog(
        'ERROR',
        'CrashCapture',
        `${report.exceptionType} (${report.sourceStage ?? 'runtime'}): ${report.redactedMessage}`,
        report.diagnosticId,
      );
    },
    [appendLog, lastOperation, selectedProjectId],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onWindowError = (event: ErrorEvent) => {
      reportUnhandledError(event.error ?? event.message, 'window_error');
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      reportUnhandledError(event.reason, 'unhandled_promise_rejection');
    };
    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  }, [reportUnhandledError]);

  const navigate = useCallback((next: AppRoute, options?: { replace?: boolean }) => {
    setNavStack((prev) => {
      if (options?.replace) {
        return [...prev.slice(0, -1), next];
      }
      const isTopLevel = ['home', 'projects', 'workspace', 'history', 'ai', 'settings'].includes(next.name);
      if (isTopLevel) {
        return [next];
      }
      return [...prev, next];
    });
  }, []);

  const goBack = useCallback(() => {
    setNavStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : [{ name: 'home' }]));
  }, []);

  const updateSettings = useCallback(
    (patch: Partial<AppSettings>, activityLabel: string, activityDetail: string) => {
      setSettings((prev) => {
        const next: AppSettings = { ...prev, ...patch };
        localStore.saveSettings(next);
        return next;
      });
      recordActivity(activityLabel, activityDetail);
    },
    [recordActivity],
  );

  const updateThemeMode = useCallback(
    (mode: ThemeMode) => updateSettings({ themeMode: mode }, 'Theme Changed', `Appearance set to ${mode}.`),
    [updateSettings],
  );

  const updateWorkspaceLayout = useCallback(
    (mode: WorkspaceLayoutMode) =>
      updateSettings({ defaultWorkspaceLayout: mode }, 'Workspace Layout Changed', `Default layout set to ${mode}.`),
    [updateSettings],
  );

  const updateSecurityPreset = useCallback(
    (preset: SecurityLimitPreset) =>
      updateSettings(
        { securityLimitPreset: preset, securityLimits: createSecurityLimitsFromPreset(preset) },
        'Security Limits Updated',
        `Safety cap preset switched to ${preset}.`,
      ),
    [updateSettings],
  );

  const updateLoggingEnabled = useCallback(
    (enabled: boolean) =>
      updateSettings({ loggingEnabled: enabled }, 'Logging Toggled', enabled ? 'Local logging resumed.' : 'Local logging paused.'),
    [updateSettings],
  );

  const updateMinLogLevel = useCallback(
    (level: LogLevel) =>
      updateSettings({ minimumLogLevel: level }, 'Log Level Changed', `Minimum level set to ${level}.`),
    [updateSettings],
  );

  const updateAiAutoContinue = useCallback(
    (enabled: boolean) =>
      updateSettings(
        { aiAutoContinue: enabled },
        'AI Auto-Continue Toggled',
        enabled
          ? 'AI will automatically resume batch checkpoints and rate-limit cooldowns.'
          : 'AI will pause and ask before continuing.',
      ),
    [updateSettings],
  );

  const updateAiAutoContinueResponses = useCallback(
    (enabled: boolean) =>
      updateSettings(
        { aiAutoContinueResponses: enabled },
        'AI Auto-Continue Responses Toggled',
        enabled
          ? 'AI will automatically continue long or incomplete responses.'
          : 'AI will pause long responses and show a Continue button.',
      ),
    [updateSettings],
  );

  const updateAiAutoContinueMaxBatches = useCallback(
    (maxBatches: number) => {
      const clamped = clampAutoContinueMaxBatches(maxBatches);
      updateSettings(
        { aiAutoContinueMaxBatches: clamped },
        'AI Auto-Continue Cap Changed',
        `Max automatic batches set to ${clamped}.`,
      );
    },
    [updateSettings],
  );

  const updateAiAutoContinueMaxMinutes = useCallback(
    (maxMinutes: number) => {
      const clamped = clampAutoContinueMaxMinutes(maxMinutes);
      updateSettings(
        { aiAutoContinueMaxMinutes: clamped },
        'AI Auto-Continue Time Limit Changed',
        clamped > 0
          ? `Max automatic continue duration set to ${clamped} minute${clamped === 1 ? '' : 's'}.`
          : 'Auto-continue time limit removed (batch cap only).',
      );
    },
    [updateSettings],
  );

  const updateAiAutoContinueIntervalSeconds = useCallback(
    (intervalSeconds: number) => {
      const clamped = clampAutoContinueIntervalSeconds(intervalSeconds);
      updateSettings(
        { aiAutoContinueIntervalSeconds: clamped },
        'AI Auto-Continue Interval Changed',
        `Auto-continue interval set to ${clamped} second${clamped === 1 ? '' : 's'}.`,
      );
    },
    [updateSettings],
  );

  const selectProject = useCallback((projectId: string | null) => {
    setSelectedProjectId(projectId);
    localStore.saveSelectedProjectId(projectId);
    if (projectId) {
      setProjects((prev) => {
        const next = prev.map((p) =>
          p.id === projectId ? { ...p, lastOpenedAtEpochMs: Date.now() } : p,
        );
        localStore.saveProjects(next);
        return next;
      });
    }
  }, []);

  const upsertProject = useCallback((project: InspectorProject) => {
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === project.id);
      const next = exists
        ? prev.map((p) => (p.id === project.id ? project : p))
        : [project, ...prev];
      localStore.saveProjects(next);
      return next;
    });
  }, []);

  const renameProject = useCallback(
    (projectId: string, newName: string) => {
      const cleaned = newName.trim();
      if (!cleaned) return;
      setProjects((prev) => {
        const next = prev.map((p) => (p.id === projectId ? { ...p, name: cleaned } : p));
        localStore.saveProjects(next);
        return next;
      });
      recordActivity('Project Renamed', `Renamed project to "${cleaned}".`);
      showSnackbar('Project renamed.');
    },
    [recordActivity, showSnackbar],
  );

  const removeProjectFromList = useCallback(
    async (projectId: string) => {
      const target = projects.find((p) => p.id === projectId);
      const nativeProvider = getActiveNativeProvider();
      if (nativeProvider.kind === 'NATIVE_ANDROID_HOST') {
        await nativeProvider.deleteProjectScoped(projectId).catch(() => undefined);
      }
      nativeStagingStore.removeProjectArtifacts(projectId);
      installSessionStore.removeProjectData(projectId);
      await localStore.deleteProjectCompletely(projectId);
      setProjects((prev) => {
        const next = prev.filter((p) => p.id !== projectId);
        localStore.saveProjects(next);
        return next;
      });
      setJobs((prev) => {
        const next = prev.filter((j) => j.projectId !== projectId);
        localStore.saveJobs(next);
        return next;
      });
      if (selectedProjectId === projectId) {
        setSelectedProjectId(null);
        localStore.saveSelectedProjectId(null);
      }
      recordActivity('Project Removed', `Removed "${target?.name ?? projectId}" from local workspace index.`);
      showSnackbar('Project removed from list.');
    },
    [projects, selectedProjectId, recordActivity, showSnackbar],
  );

  const deleteProjectWorkingData = useCallback(
    async (projectId: string) => {
      const target = projects.find((p) => p.id === projectId);
      await localStore.deleteProjectWorkingData(projectId);
      setProjects((prev) => {
        const next = prev.map((p) =>
          p.id === projectId
            ? {
                ...p,
                projectState: 'WORKING_DATA_CLEARED' as const,
                analysisStatus: 'NOT_ANALYZED' as const,
                latestExtractionStatus: null,
                latestExtractionVersion: 0,
              }
            : p,
        );
        localStore.saveProjects(next);
        return next;
      });
      recordActivity('Working Data Cleared', `Cleared extracted/cached data for "${target?.name ?? projectId}".`);
      showSnackbar('Working data cleared.');
    },
    [projects, recordActivity, showSnackbar],
  );

  const recordJob = useCallback((job: AnalysisJobRecord) => {
    setJobs((prev) => {
      const exists = prev.some((j) => j.jobId === job.jobId);
      const next = exists ? prev.map((j) => (j.jobId === job.jobId ? job : j)) : [job, ...prev];
      localStore.saveJobs(next);
      return next;
    });
  }, []);

  const clearLogs = useCallback(() => {
    setLogs([]);
    setCrashReport(null);
    localStore.saveLogs([]);
    localStore.saveCrashReport(null);
    recordActivity('Diagnostics Cleared', 'Cleared all stored local diagnostic logs.');
    showSnackbar('Diagnostic logs cleared.');
  }, [recordActivity, showSnackbar]);

  const clearCrashReport = useCallback(() => {
    setCrashReport(null);
    localStore.saveCrashReport(null);
    showSnackbar('Cleared saved crash report.');
  }, [showSnackbar]);

  const clearDerivedCaches = useCallback(async () => {
    await localStore.clearDerivedCaches();
    setProjects((prev) => {
      const next = prev.map((p) =>
        p.latestExtractionVersion > 0
          ? {
              ...p,
              analysisStatus: 'NOT_ANALYZED' as const,
              latestExtractionStatus: null,
              latestExtractionVersion: 0,
            }
          : p,
      );
      localStore.saveProjects(next);
      return next;
    });
    await refreshStorage();
    recordActivity(
      'Derived Cache Cleared',
      'Cleared extracted and decompiled caches. Original APK archives and editor revisions remain intact.',
    );
    showSnackbar('Derived caches cleared (original APKs preserved).');
  }, [recordActivity, refreshStorage, showSnackbar]);

  const clearAllLocalData = useCallback(async () => {
    await localStore.clearAllLocalData();
    setProjects([]);
    setJobs([]);
    setActivity([]);
    setLogs([]);
    setCrashReport(null);
    setLastOperation(null);
    setSelectedProjectId(null);
    setSettings(localStore.getSettings());
    await refreshStorage();
    showSnackbar('All local workstation data cleared.');
  }, [refreshStorage, showSnackbar]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  const value = useMemo<AppStateContextValue>(
    () => ({
      route,
      canGoBack: navStack.length > 1,
      navigate,
      goBack,
      settings,
      resolvedTheme,
      updateThemeMode,
      updateWorkspaceLayout,
      updateSecurityPreset,
      updateLoggingEnabled,
      updateMinLogLevel,
      updateAiAutoContinue,
      updateAiAutoContinueResponses,
      updateAiAutoContinueMaxBatches,
      updateAiAutoContinueMaxMinutes,
      updateAiAutoContinueIntervalSeconds,
      projects,
      selectedProjectId,
      selectedProject,
      selectProject,
      upsertProject,
      renameProject,
      removeProjectFromList,
      deleteProjectWorkingData,
      jobs,
      recordJob,
      activity,
      recordActivity,
      logs,
      appendLog,
      clearLogs,
      crashReport,
      clearCrashReport,
      reportUnhandledError,
      lastOperation,
      storageSummary,
      detailedStorageStats,
      refreshStorage,
      clearDerivedCaches,
      clearAllLocalData,
      nativeHandshake,
      refreshNativeHandshake,
      pluginHealth,
      pluginHealthChecking,
      refreshPluginHealth,
      retryPluginHealth,
      snackbarMessage,
      showSnackbar,
      consumeSnackbar,
    }),
    [
      route,
      navStack.length,
      navigate,
      goBack,
      settings,
      resolvedTheme,
      updateThemeMode,
      updateWorkspaceLayout,
      updateSecurityPreset,
      updateLoggingEnabled,
      updateMinLogLevel,
      updateAiAutoContinue,
      updateAiAutoContinueResponses,
      updateAiAutoContinueMaxBatches,
      updateAiAutoContinueMaxMinutes,
      updateAiAutoContinueIntervalSeconds,
      projects,
      selectedProjectId,
      selectedProject,
      selectProject,
      upsertProject,
      renameProject,
      removeProjectFromList,
      deleteProjectWorkingData,
      jobs,
      recordJob,
      activity,
      recordActivity,
      logs,
      appendLog,
      clearLogs,
      crashReport,
      clearCrashReport,
      reportUnhandledError,
      lastOperation,
      storageSummary,
      detailedStorageStats,
      refreshStorage,
      clearDerivedCaches,
      clearAllLocalData,
      nativeHandshake,
      refreshNativeHandshake,
      pluginHealth,
      pluginHealthChecking,
      refreshPluginHealth,
      retryPluginHealth,
      snackbarMessage,
      showSnackbar,
      consumeSnackbar,
    ],
  );

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}

export function useAppState(): AppStateContextValue {
  const ctx = useContext(AppStateContext);
  if (!ctx) throw new Error('useAppState must be used within AppStateProvider');
  return ctx;
}

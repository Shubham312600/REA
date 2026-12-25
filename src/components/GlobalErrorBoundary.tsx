import React from 'react';
import { AlertTriangle, Copy, Home, RotateCw } from 'lucide-react';
import type { CrashReport } from '../core/models';
import { classifyUnknownError } from '../core/errorModel';
import { sanitizeRuntimeDetail } from '../core/logger';
import { APP_BUILD_INFO } from '../core/security';
import { localStore } from '../core/storage';

interface GlobalErrorBoundaryProps {
  children: React.ReactNode;
}

interface GlobalErrorBoundaryState {
  crash: CrashReport | null;
  copied: boolean;
}

export class GlobalErrorBoundary extends React.Component<
  GlobalErrorBoundaryProps,
  GlobalErrorBoundaryState
> {
  state: GlobalErrorBoundaryState = {
    crash: null,
    copied: false,
  };

  static getDerivedStateFromError(error: Error): GlobalErrorBoundaryState {
    const typed = classifyUnknownError(error, 'react_error_boundary');
    const report: CrashReport = {
      diagnosticId: typed.diagnosticId,
      exceptionType: error.name || 'Error',
      errorCode: typed.code,
      redactedMessage: sanitizeRuntimeDetail(error.message || typed.userMessage, 320).text,
      redactedStack: error.stack ? sanitizeRuntimeDetail(error.stack, 1200).text : undefined,
      sourceStage: 'react_render',
      lastOperation: null,
      projectId: localStore.getSelectedProjectId(),
      appVersion: `${APP_BUILD_INFO.versionName} (${APP_BUILD_INFO.versionCode})`,
      timestampEpochMs: Date.now(),
    };
    return { crash: report, copied: false };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const prev = this.state.crash;
    const typed = classifyUnknownError(error, 'react_error_boundary');
    const report: CrashReport = {
      diagnosticId: prev?.diagnosticId ?? typed.diagnosticId,
      exceptionType: error.name || 'Error',
      errorCode: typed.code,
      redactedMessage: sanitizeRuntimeDetail(error.message || typed.userMessage, 320).text,
      redactedStack: error.stack ? sanitizeRuntimeDetail(error.stack, 1200).text : undefined,
      componentStack: info.componentStack
        ? sanitizeRuntimeDetail(info.componentStack, 800).text
        : undefined,
      sourceStage: 'react_render',
      lastOperation: null,
      projectId: localStore.getSelectedProjectId(),
      appVersion: `${APP_BUILD_INFO.versionName} (${APP_BUILD_INFO.versionCode})`,
      timestampEpochMs: Date.now(),
    };
    try {
      localStore.saveCrashReport(report);
      const logs = localStore.getLogs();
      localStore.saveLogs([
        {
          id: Date.now(),
          level: 'ERROR',
          tag: 'ErrorBoundary',
          message: `${report.exceptionType}: ${report.redactedMessage}`,
          timestampEpochMs: report.timestampEpochMs,
          diagnosticId: report.diagnosticId,
          redactionsApplied: 0,
        },
        ...logs,
      ]);
    } catch {
      // Never throw inside error boundary persistence
    }
    this.setState({ crash: report });
  }

  private handleCopy = async () => {
    const c = this.state.crash;
    if (!c) return;
    const summary = JSON.stringify(
      {
        diagnosticId: c.diagnosticId,
        exceptionType: c.exceptionType,
        errorCode: c.errorCode,
        appVersion: c.appVersion,
        sourceStage: c.sourceStage,
        redactedMessage: c.redactedMessage,
        redactedStack: c.redactedStack,
        timestampIso: new Date(c.timestampEpochMs).toISOString(),
      },
      null,
      2,
    );
    try {
      await navigator.clipboard.writeText(summary);
      this.setState({ copied: true });
    } catch {
      this.setState({ copied: false });
    }
  };

  private handleResetView = () => {
    this.setState({ crash: null, copied: false });
  };

  private handleReload = () => {
    window.location.reload();
  };

  render(): React.ReactNode {
    const { crash, copied } = this.state;
    if (!crash) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className="min-h-screen w-full bg-canvas text-ink-primary flex items-center justify-center p-6"
      >
        <div className="max-w-lg w-full rounded-2xl border border-error/45 bg-surface-low p-6 flex flex-col gap-4 shadow-xl">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-xl bg-error-container text-on-error-container flex items-center justify-center shrink-0">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-lg font-bold text-ink-primary">
                Unexpected Interface Error
              </h1>
              <p className="text-xs text-ink-secondary">
                A crash report was saved locally with sensitive values redacted. Your imported APK files were not modified.
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-outline-variant bg-surface p-3.5 flex flex-col gap-1.5 text-xs font-mono-code">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-semibold text-error">
                {crash.exceptionType} {crash.errorCode ? `(${crash.errorCode})` : ''}
              </span>
              <span className="text-ink-secondary">{crash.diagnosticId}</span>
            </div>
            <p className="text-ink-primary break-words">{crash.redactedMessage}</p>
            {crash.redactedStack && (
              <pre className="mt-1 max-h-36 overflow-auto text-[10px] text-ink-secondary whitespace-pre-wrap break-words">
                {crash.redactedStack}
              </pre>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={this.handleResetView}
              className="h-9 px-3.5 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold hover:opacity-90 flex items-center gap-1.5"
            >
              <Home className="h-3.5 w-3.5" /> Try Recovering
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="h-9 px-3.5 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5"
            >
              <RotateCw className="h-3.5 w-3.5" /> Reload App
            </button>
            <button
              type="button"
              onClick={this.handleCopy}
              className="h-9 px-3.5 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-container flex items-center gap-1.5"
            >
              <Copy className="h-3.5 w-3.5" /> {copied ? 'Copied' : 'Copy Details'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

import React, { useMemo, useState } from 'react';
import { History, Terminal } from 'lucide-react';
import type { AnalysisJobRecord, SessionType } from '../core/models';
import { formatTimestamp } from '../core/format';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  FeatureUnavailableNotice,
  FilterChip,
  StatusChip,
} from '../components/WorkstationUI';

export function HistoryScreen() {
  const { jobs, projects } = useAppState();
  const [typeFilter, setTypeFilter] = useState<SessionType | null>(null);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [inspected, setInspected] = useState<AnalysisJobRecord | null>(null);

  const filtered = useMemo(() => {
    return jobs.filter((j) => {
      if (typeFilter && j.sessionType !== typeFilter) return false;
      if (projectFilter && j.projectId !== projectFilter) return false;
      return true;
    });
  }, [jobs, typeFilter, projectFilter]);

  const stateTone = (kind: AnalysisJobRecord['stateKind']) => {
    switch (kind) {
      case 'SUCCEEDED':
        return { label: 'Completed', tone: 'ready' as const };
      case 'FAILED':
        return { label: 'Failed', tone: 'error' as const };
      case 'CANCELLED':
        return { label: 'Cancelled', tone: 'caution' as const };
      case 'RUNNING':
        return { label: 'Running', tone: 'info' as const };
      default:
        return { label: kind, tone: 'secondary' as const };
    }
  };

  return (
    <div className="w-full max-w-[960px] mx-auto px-4 py-3.5 flex flex-col gap-3 pb-8">
      <div>
        <h1 className="font-display text-2xl font-bold text-ink-primary">History</h1>
        <p className="text-sm text-ink-secondary">
          Recorded static analysis and runtime sessions stored locally.
        </p>
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        <FilterChip selected={typeFilter === null} onClick={() => setTypeFilter(null)} label="All Types" />
        <FilterChip
          selected={typeFilter === 'STATIC_ANALYSIS'}
          onClick={() => setTypeFilter('STATIC_ANALYSIS')}
          label="Analysis"
        />
        <FilterChip
          selected={typeFilter === 'RUNTIME_SESSION'}
          onClick={() => setTypeFilter('RUNTIME_SESSION')}
          label="Runtime"
        />
      </div>

      {projects.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <FilterChip
            selected={projectFilter === null}
            onClick={() => setProjectFilter(null)}
            label="All Projects"
          />
          {projects.map((p) => (
            <FilterChip
              key={p.id}
              selected={projectFilter === p.id}
              onClick={() => setProjectFilter(p.id)}
              label={p.name}
            />
          ))}
        </div>
      )}

      {typeFilter === 'RUNTIME_SESSION' && (
        <FeatureUnavailableNotice
          title="Runtime Collection Boundaries"
          description="Runtime sessions appear only after explicit user-authorized self-test probe sessions. No simulated external-APK events are recorded."
          icon={<Terminal className="h-4 w-4" />}
          badgeLabel="Capability-Gated"
        />
      )}

      {filtered.length === 0 ? (
        <EmptyState
          icon={<History className="h-7 w-7" />}
          title="No Recorded Sessions"
          body="Import, extraction, decompilation, and self-test runtime sessions are recorded automatically. No fake history entries are generated."
        />
      ) : (
        <div className="flex flex-col gap-2.5">
          {filtered.map((s) => {
            const st = stateTone(s.stateKind);
            return (
              <button
                key={s.jobId}
                type="button"
                onClick={() => setInspected(s)}
                className="text-left rounded-xl border border-outline-variant bg-surface-low hover:border-primary/45 p-3.5 flex flex-col gap-1.5 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-ink-primary truncate">
                      {s.projectName ?? s.projectId}
                    </div>
                    <div className="text-[11px] font-mono-code text-primary">
                      {s.sessionType === 'STATIC_ANALYSIS' ? 'Analysis' : 'Runtime'} • {s.jobType}
                    </div>
                  </div>
                  <StatusChip label={st.label} tone={st.tone} dot />
                </div>
                <div className="text-xs text-ink-secondary">
                  Updated {formatTimestamp(s.updatedAtEpochMs)}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {inspected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-outline-variant bg-surface p-5 flex flex-col gap-2.5 shadow-xl">
            <h3 className="font-display text-lg font-semibold text-ink-primary">Session Details</h3>
            <StatusChip label={stateTone(inspected.stateKind).label} tone={stateTone(inspected.stateKind).tone} dot />
            <div className="text-sm text-ink-primary">
              Project: {inspected.projectName ?? inspected.projectId}
            </div>
            <div className="text-xs font-mono-code text-ink-secondary">
              Session ID: {inspected.jobId}
            </div>
            <div className="text-xs text-ink-secondary">
              Type: {inspected.sessionType === 'STATIC_ANALYSIS' ? 'Analysis' : 'Runtime'} ({inspected.jobType})
            </div>
            <div className="text-xs font-mono-code text-ink-secondary">
              Created: {formatTimestamp(inspected.createdAtEpochMs)}
              <br />
              Updated: {formatTimestamp(inspected.updatedAtEpochMs)}
            </div>
            {inspected.error && (
              <div className="text-xs text-error">
                Error [{inspected.error.diagnosticId}]: {inspected.error.userMessage}
              </div>
            )}
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setInspected(null)}
                className="px-4 py-2 rounded-lg text-sm font-semibold text-primary hover:bg-surface-container"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

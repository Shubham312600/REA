import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ExternalLink,
  GitPullRequest,
  RefreshCw,
} from 'lucide-react';
import {
  MultiAgentApiClient,
  type TransitionChangesetInput,
} from '../../features/ai/multiAgent/multiAgentClient';
import type { CodeChangesetRecord } from '../../features/ai/multiAgent/types';
import {
  GIT_WORKFLOW_FAILURE_STATES,
  GIT_WORKFLOW_LABELS,
  GIT_WORKFLOW_STATES,
  canTransitionGitWorkflow,
  type GitWorkflowState,
} from '../../features/git/safeGitWorkflow';
import { auth, getFirebaseIdTokenOrNull, subscribeAuthState } from '../../lib/firebase';

const TRANSITION_BUTTON_LABELS: Record<GitWorkflowState, string> = {
  created: 'Reset to Proposed',
  editing: 'Move to Editing',
  validation: 'Start Validation',
  review: 'Send to Review',
  awaiting_approval: 'Request Approval',
  ready_to_push: 'Approve for Push',
  pushed: 'Mark Pushed',
  validation_failed: 'Flag Validation Failed',
  review_rejected: 'Request Changes',
  approval_denied: 'Deny Approval',
  conflict: 'Flag Conflict',
  rolled_back: 'Rollback',
};

function getPrimaryTransitions(status: GitWorkflowState): GitWorkflowState[] {
  return GIT_WORKFLOW_STATES.filter((candidate) => canTransitionGitWorkflow(status, candidate));
}

function isSafeHttpsUrl(raw: string | null): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface SafeGitChangesetsPanelProps {
  client?: MultiAgentApiClient;
  repoKey?: string;
  refreshNonce?: number;
  onMessage?: (message: string) => void;
}

export const SafeGitChangesetsPanel: React.FC<SafeGitChangesetsPanelProps> = ({
  client: externalClient,
  repoKey,
  refreshNonce = 0,
  onMessage,
}) => {
  const client = useMemo(
    () => externalClient ?? new MultiAgentApiClient({ getAuthToken: () => getFirebaseIdTokenOrNull() }),
    [externalClient],
  );

  const [isSignedIn, setIsSignedIn] = useState(() => Boolean(auth.currentUser));
  const [changesets, setChangesets] = useState<CodeChangesetRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [noteById, setNoteById] = useState<Record<string, string>>({});

  useEffect(() => {
    return subscribeAuthState((user) => {
      setIsSignedIn(Boolean(user));
    });
  }, []);

  const loadChangesets = useCallback(async () => {
    setLoading(true);
    setErrorText(null);
    try {
      const res = await client.listChangesets(repoKey ? { repoKey, limit: 30 } : { limit: 30 });
      setChangesets(res.changesets);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load changesets.';
      if (/valid session required|unauthorized/i.test(msg)) {
        setErrorText(null);
      } else {
        setErrorText(msg);
      }
      setChangesets([]);
    } finally {
      setLoading(false);
    }
  }, [client, repoKey]);

  useEffect(() => {
    if (!isSignedIn && refreshNonce === 0) return;
    void loadChangesets();
  }, [loadChangesets, isSignedIn, refreshNonce]);

  const handleTransition = async (cs: CodeChangesetRecord, toStatus: GitWorkflowState) => {
    setBusyId(`${cs.id}:${toStatus}`);
    setErrorText(null);
    const note = noteById[cs.id]?.trim();
    const payload: TransitionChangesetInput = {
      toStatus,
      ...(note ? { reviewerNotes: note } : {}),
    };
    if (toStatus === 'ready_to_push') {
      payload.approvalStatus = 'approved';
      payload.reviewerDecision = 'approved';
    } else if (toStatus === 'approval_denied') {
      payload.approvalStatus = 'rejected';
    } else if (toStatus === 'review_rejected') {
      payload.reviewerDecision = 'changes_requested';
    }

    try {
      const res = await client.transitionChangeset(cs.id, payload);
      setChangesets((prev) => prev.map((item) => (item.id === cs.id ? res.changeset : item)));
      setNoteById((prev) => ({ ...prev, [cs.id]: '' }));
      onMessage?.(
        `Changeset ${cs.taskBranch} updated to "${GIT_WORKFLOW_LABELS[res.changeset.status]}".`,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Unable to update changeset status.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="rea-surface-card shrink-0 rounded-2xl border border-outline-variant bg-surface p-3.5 flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-8 w-8 rounded-xl bg-primary-container text-primary flex items-center justify-center shrink-0">
            <GitPullRequest className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-ink-primary truncate">
              Safe Git Changesets
            </h3>
            <p className="text-[11px] text-ink-secondary truncate">
              Isolated branch workflow · review, approval, and rollback tracking
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadChangesets()}
          disabled={loading}
          aria-label="Refresh changesets"
          className="rea-press min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl border border-outline-variant bg-surface-low text-ink-secondary hover:text-ink-primary hover:border-primary/45 hover:bg-surface-container cursor-pointer disabled:opacity-50 shrink-0 transition-colors"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {errorText && (
        <div className="rea-enter rounded-xl border border-error/40 bg-error-container/50 px-3 py-2 text-[11px] text-ink-primary flex items-center justify-between gap-2">
          <span className="min-w-0 break-words">{errorText}</span>
          <button
            type="button"
            onClick={() => void loadChangesets()}
            className="rea-press text-[11px] font-semibold text-primary shrink-0 whitespace-nowrap cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {loading && changesets.length === 0 ? (
        <div className="flex flex-col gap-2 py-2" aria-label="Loading durable changesets">
          <div className="rea-shimmer h-3.5 w-1/2 rounded-md" />
          <div className="rea-shimmer h-10 w-full rounded-xl" />
        </div>
      ) : changesets.length === 0 ? (
        <div className="text-[11px] text-ink-secondary py-1">
          No changesets recorded yet. Edit files in a cloned repository and click Save as Changeset inside the diff preview.
        </div>
      ) : (
        <div className="divide-y divide-outline-variant/60 border-t border-outline-variant/60">
          {changesets.map((cs) => {
            const expanded = expandedId === cs.id;
            const isFailure = GIT_WORKFLOW_FAILURE_STATES.has(cs.status);
            const transitions = getPrimaryTransitions(cs.status);
            const safeCommitUrl = isSafeHttpsUrl(cs.pushedCommitUrl) ? cs.pushedCommitUrl : null;

            return (
              <div key={cs.id} className="py-2.5 flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : cs.id)}
                  aria-expanded={expanded}
                  className="rea-press w-full text-left flex items-start justify-between gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-lg"
                >
                  <div className="min-w-0 flex flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <span className="font-semibold text-ink-primary break-all">
                        {cs.taskBranch}
                      </span>
                      <span
                        className={`text-[11px] font-medium ${
                          isFailure
                            ? 'text-error'
                            : cs.status === 'pushed'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-primary'
                        }`}
                      >
                        {GIT_WORKFLOW_LABELS[cs.status]}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono-code text-ink-secondary tabular-nums break-all">
                      {cs.provider} · {cs.repository} · {cs.baseBranch}
                      {cs.baseCommitSha ? ` (${cs.baseCommitSha.slice(0, 7)})` : ''}
                      {cs.filesChanged.length > 0 ? ` · ${cs.filesChanged.length} file(s)` : ''}
                    </div>
                  </div>
                  <ChevronDown
                    className={`h-4 w-4 text-ink-secondary shrink-0 mt-0.5 transition-transform duration-200 ${
                      expanded ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {expanded && (
                  <div className="rea-enter flex flex-col gap-2 pt-1 text-[11px]">
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-ink-secondary">
                      <span>
                        Review: <strong className="text-ink-primary">{cs.reviewerDecision}</strong>
                      </span>
                      <span>
                        Approval: <strong className="text-ink-primary">{cs.approvalStatus}</strong>
                      </span>
                      <span>
                        Validation:{' '}
                        <strong className="text-ink-primary">{cs.validationSummary.overall}</strong>
                      </span>
                      <span>
                        Rollback:{' '}
                        <strong className="text-ink-primary">
                          {cs.rollbackAvailable ? 'available' : 'unavailable'}
                        </strong>
                      </span>
                    </div>

                    {cs.reviewerNotes && (
                      <div className="text-ink-secondary bg-surface-low rounded-lg px-2.5 py-1.5 border border-outline-variant/60">
                        <span className="font-medium text-ink-primary">Notes:</span> {cs.reviewerNotes}
                      </div>
                    )}

                    {safeCommitUrl && (
                      <a
                        href={safeCommitUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-primary font-medium hover:underline w-fit"
                      >
                        View pushed commit {cs.pushedCommitSha ? cs.pushedCommitSha.slice(0, 7) : ''}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}

                    {cs.unifiedDiff && (
                      <pre className="max-h-48 overflow-auto rounded-lg border border-outline-variant/60 bg-surface-low p-2 text-[11px] font-mono-code text-ink-primary whitespace-pre">
                        {cs.unifiedDiff}
                      </pre>
                    )}

                    {transitions.length > 0 && (
                      <div className="flex flex-col gap-2 pt-1 border-t border-outline-variant/60">
                        <input
                          type="text"
                          value={noteById[cs.id] ?? ''}
                          onChange={(e) =>
                            setNoteById((prev) => ({ ...prev, [cs.id]: e.target.value }))
                          }
                          placeholder="Optional reviewer or transition note…"
                          aria-label={`Transition note for ${cs.taskBranch}`}
                          className="w-full rounded-lg border border-outline-variant bg-surface-low px-2.5 py-1.5 text-[11px] text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:ring-2 focus:ring-primary"
                        />
                        <div className="flex flex-wrap gap-1.5">
                          {transitions.map((next) => {
                            const isDestructive =
                              next === 'rolled_back' ||
                              next === 'approval_denied' ||
                              next === 'review_rejected' ||
                              next === 'validation_failed';
                            const isBusy = busyId !== null;
                            return (
                              <button
                                key={next}
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleTransition(cs, next)}
                                className={`rea-btn min-h-[34px] px-3 py-1 rounded-xl text-[11px] font-semibold border whitespace-nowrap cursor-pointer disabled:opacity-45 ${
                                  isDestructive
                                    ? 'border-error/40 text-error bg-surface-low hover:bg-error-container/40'
                                    : next === 'ready_to_push' || next === 'pushed'
                                      ? 'rea-btn-primary border-primary bg-primary text-on-primary hover:opacity-95'
                                      : 'border-outline-variant bg-surface-low text-ink-primary hover:border-primary/45 hover:bg-surface-container'
                                }`}
                              >
                                {busyId === `${cs.id}:${next}` ? 'Updating…' : TRANSITION_BUTTON_LABELS[next]}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

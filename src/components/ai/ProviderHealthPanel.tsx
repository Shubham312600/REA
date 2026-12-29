import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, RefreshCw } from 'lucide-react';
import type {
  MultiAgentApiClient,
  ProviderHealthAgentSnapshot,
  ProviderHealthResponse,
} from '../../features/ai/multiAgent/multiAgentClient';

const AGENT_DISPLAY_NAMES: Record<string, string> = {
  lead: 'Lead AI',
  developer: 'Developer AI',
  reviewer: 'Reviewer AI',
  research: 'Research AI',
  testing: 'Testing AI',
};

const SOURCE_LABELS: Record<ProviderHealthAgentSnapshot['source'], string> = {
  role_key: 'Dedicated key',
  shared_fallback: 'Shared fallback',
  missing: 'No key',
};

function getStateMeta(state: ProviderHealthAgentSnapshot['state']): {
  label: string;
  textClass: string;
} {
  switch (state) {
    case 'healthy':
      return { label: 'Healthy', textClass: 'text-emerald-600 dark:text-emerald-400' };
    case 'degraded':
      return { label: 'Degraded', textClass: 'text-caution' };
    case 'quota_paused':
      return { label: 'Quota paused', textClass: 'text-caution' };
    case 'unavailable':
      return { label: 'Unavailable', textClass: 'text-error' };
  }
}

export interface ProviderHealthPanelProps {
  client: MultiAgentApiClient;
  defaultExpanded?: boolean;
  refreshNonce?: number;
  title?: string;
}

export const ProviderHealthPanel: React.FC<ProviderHealthPanelProps> = ({
  client,
  defaultExpanded = false,
  refreshNonce = 0,
  title = 'AI Provider Health',
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [data, setData] = useState<ProviderHealthResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const hasLoadedRef = React.useRef(false);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setErrorText(null);
    try {
      const res = await client.getProviderHealth();
      hasLoadedRef.current = true;
      setData(res);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Unable to load provider health.');
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (!expanded && hasLoadedRef.current) return;
    void loadHealth();
  }, [expanded, refreshNonce, loadHealth]);

  const totalAgents = data?.agents.length ?? 0;
  const availableCount = data ? data.agents.filter((a) => a.available).length : 0;
  const cooldownCount = data
    ? data.agents.filter((a) => a.state === 'quota_paused').length
    : 0;

  return (
    <section className="rea-surface-card shrink-0 rounded-2xl border border-outline-variant bg-surface-low overflow-hidden">
      <div
        className={`flex items-center justify-between gap-2 px-3.5 py-2.5 bg-surface transition-colors ${
          expanded ? 'border-b border-outline-variant/60' : ''
        }`}
      >
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="rea-press flex-1 min-w-0 flex items-center justify-between gap-2 text-left py-1 min-h-[36px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-lg"
        >
          <div className="min-w-0">
            <div className="text-xs font-semibold text-ink-primary truncate">{title}</div>
            <div className="text-[11px] text-ink-secondary tabular-nums truncate">
              {data ? (
                <>
                  {availableCount}/{totalAgents} ready
                  <span aria-hidden="true"> · </span>
                  {cooldownCount > 0 ? `${cooldownCount} paused` : data.model}
                </>
              ) : loading ? (
                'Checking provider status…'
              ) : (
                'Per-agent keys, retries, and latency'
              )}
            </div>
          </div>
          <ChevronDown
            className={`h-4 w-4 text-ink-secondary shrink-0 transition-transform duration-200 ${
              expanded ? 'rotate-180' : ''
            }`}
          />
        </button>

        <button
          type="button"
          onClick={() => void loadHealth()}
          disabled={loading}
          aria-label="Refresh provider health"
          className="rea-press min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl border border-outline-variant bg-surface-low text-ink-secondary hover:text-ink-primary hover:border-primary/45 hover:bg-surface-container cursor-pointer disabled:opacity-50 shrink-0 transition-colors"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {expanded && (
        <div className="rea-enter p-3.5 flex flex-col gap-2.5 text-xs">
          {loading && !data && (
            <div className="flex flex-col gap-2 py-1" aria-hidden="true">
              <div className="rea-shimmer h-3 w-2/3 rounded-md" />
              <div className="rea-shimmer h-8 w-full rounded-lg" />
              <div className="rea-shimmer h-8 w-full rounded-lg" />
            </div>
          )}

          {errorText && (
            <div className="rounded-xl border border-error/40 bg-error-container/50 px-3 py-2 text-[11px] text-ink-primary flex items-center justify-between gap-2">
              <span className="min-w-0 break-words">{errorText}</span>
              <button
                type="button"
                onClick={() => void loadHealth()}
                className="rea-press text-[11px] font-semibold text-primary shrink-0 whitespace-nowrap cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {data && (
            <>
              <div className="text-[11px] text-ink-secondary leading-relaxed">
                <span className="text-ink-primary font-medium">Model:</span>{' '}
                <span className="font-mono-code">{data.model}</span>
                {data.fallbackModel && (
                  <>
                    <span aria-hidden="true"> · </span>
                    Fallback <span className="font-mono-code">{data.fallbackModel}</span>
                  </>
                )}
                {data.usingSharedFallback && (
                  <>
                    <span aria-hidden="true"> · </span>
                    Shared key fallback active
                  </>
                )}
              </div>

              <div className="divide-y divide-outline-variant/60 border-t border-b border-outline-variant/60">
                {data.agents.map((agent) => {
                  const meta = getStateMeta(agent.state);
                  return (
                    <div
                      key={agent.agentId}
                      className="py-2 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="font-semibold text-ink-primary">
                            {AGENT_DISPLAY_NAMES[agent.agentId] ?? agent.agentId}
                          </span>
                          <span className={`text-[11px] font-medium ${meta.textClass}`}>
                            {meta.label}
                          </span>
                          <span className="text-[11px] text-ink-secondary">
                            {SOURCE_LABELS[agent.source]}
                          </span>
                        </div>
                        <div className="text-[11px] text-ink-secondary font-mono-code truncate">
                          {agent.model}
                          {agent.lastErrorCode ? ` · Last error: ${agent.lastErrorCode}` : ''}
                          {agent.cooldownUntilIso
                            ? ` · Cooldown until ${new Date(agent.cooldownUntilIso).toLocaleTimeString()}`
                            : ''}
                        </div>
                      </div>

                      <div className="text-[11px] font-mono-code text-ink-secondary tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5 shrink-0">
                        <span className="text-ink-primary font-medium">
                          {agent.succeeded}/{agent.requests} ok
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{agent.retries} retries</span>
                        <span aria-hidden="true">·</span>
                        <span>{agent.avgLatencyMs}ms avg</span>
                        <span aria-hidden="true">·</span>
                        <span>{agent.totalTokens} tok</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {data.quotaDisclosure && (
                <p className="text-[11px] text-ink-secondary leading-relaxed">
                  {data.quotaDisclosure}
                </p>
              )}
            </>
          )}

          {!data && !errorText && !loading && (
            <div className="text-[11px] text-ink-secondary py-1">
              No provider health snapshot available yet.
            </div>
          )}
        </div>
      )}
    </section>
  );
};

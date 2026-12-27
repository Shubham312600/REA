import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  GitBranch,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import {
  disconnectGitHubAccount,
  fetchGitHubAuthStatus,
  fetchGitHubAuthUrl,
  getGitHubBackendBaseUrl,
  getGitHubCallbackUrl,
  isCapacitorLocalOrigin,
  isTrustedOAuthOrigin,
  startNativeGitHubOAuth,
  type GitHubAuthStatus,
} from '../../features/github/githubClient';
import { StatusChip } from '../WorkstationUI';

export function GitHubAccountCard({
  compact = false,
  onStatusChange,
  onMessage,
}: {
  compact?: boolean;
  onStatusChange?: (status: GitHubAuthStatus) => void;
  onMessage?: (msg: string) => void;
}) {
  const [status, setStatus] = useState<GitHubAuthStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const isNativeOrigin = isCapacitorLocalOrigin();
  const backendBaseUrl = getGitHubBackendBaseUrl();
  const isNativeWithoutBackend = isNativeOrigin && !backendBaseUrl;
  const callbackUrl = status?.callbackUrl || getGitHubCallbackUrl();

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchGitHubAuthStatus();
      setStatus(next);
      onStatusChange?.(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to check GitHub status.');
    } finally {
      setLoading(false);
    }
  }, [onStatusChange]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      const type = (event.data as { type?: string; error?: string } | null)?.type;
      if (type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setError(null);
        void refreshStatus();
        onMessage?.('GitHub account connected.');
      } else if (type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        const msg = (event.data as { error?: string } | null)?.error || 'GitHub sign-in failed.';
        setError(msg);
      }
    };
    const handleNativeUpdated = () => {
      stopPolling();
      popupRef.current = null;
      setConnecting(false);
      setError(null);
      void refreshStatus();
      onMessage?.('GitHub account connected.');
    };
    const handleNativeError = (event: Event) => {
      stopPolling();
      popupRef.current = null;
      setConnecting(false);
      const msg = (event as CustomEvent<{ message?: string }>).detail?.message || 'GitHub sign-in failed.';
      setError(msg);
    };
    const handleVisibilityChange = () => {
      if (isNativeOrigin && document.visibilityState === 'visible') {
        void refreshStatus();
      }
    };

    window.addEventListener('message', handleMessage);
    window.addEventListener('rea:github-auth-updated', handleNativeUpdated);
    window.addEventListener('rea:github-auth-error', handleNativeError);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('rea:github-auth-updated', handleNativeUpdated);
      window.removeEventListener('rea:github-auth-error', handleNativeError);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      stopPolling();
    };
  }, [refreshStatus, onMessage, isNativeOrigin]);

  const handleConnect = async () => {
    setError(null);
    setConnecting(true);
    try {
      if (isNativeOrigin) {
        const authUrl = await startNativeGitHubOAuth();
        // Open GitHub in the system browser; /auth/callback returns via apkinspector://oauth/callback.
        const launched = window.open(authUrl, '_blank', 'noopener,noreferrer');
        if (!launched) {
          setConnecting(false);
          window.location.href = authUrl;
          return;
        }
        // Reset spinner after a short delay in case the user cancels in Chrome without returning via deep link.
        window.setTimeout(() => {
          setConnecting(false);
        }, 12000);
        return;
      }

      const authUrl = await fetchGitHubAuthUrl();
      // Open the OAuth provider URL directly inside the popup (never a container route).
      const popup = window.open(authUrl, 'github_oauth_popup', 'width=600,height=720');
      if (!popup) {
        setConnecting(false);
        setError('Popups were blocked. Allow popups for this site and tap Connect GitHub again.');
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        try {
          const next = await fetchGitHubAuthStatus();
          setStatus(next);
          onStatusChange?.(next);
        } catch {
          // Keep current state if re-check fails
        }
      }, 600);
    } catch (err) {
      setConnecting(false);
      setError(err instanceof Error ? err.message : 'Unable to start GitHub OAuth.');
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setError(null);
    try {
      await disconnectGitHubAccount();
      await refreshStatus();
      onMessage?.('GitHub account disconnected.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect GitHub.');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleCopyCallback = async () => {
    try {
      await navigator.clipboard.writeText(callbackUrl);
      onMessage?.('Callback URL copied.');
    } catch {
      onMessage?.('Copy failed — select the URL manually.');
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-9 w-9 rounded-lg bg-surface-container border border-outline-variant flex items-center justify-center shrink-0">
            <GitBranch className="h-4.5 w-4.5 text-primary" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-ink-primary truncate">
              {status?.connected && status.user
                ? `@${status.user.login}`
                : 'GitHub Account'}
            </div>
            <div className="text-xs text-ink-secondary leading-snug truncate">
              {loading
                ? 'Checking connection…'
                : status?.connected
                  ? 'Ready to push decompiled code & AI/manual edits.'
                  : status?.configured === false
                    ? 'OAuth credentials needed on backend server.'
                    : 'Connect GitHub to create repos and push commits.'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {status?.connected ? (
            <>
              <StatusChip
                label="Connected"
                tone="ready"
                icon={<CheckCircle2 className="h-3 w-3" />}
              />
              <button
                type="button"
                disabled={disconnecting}
                onClick={() => void handleDisconnect()}
                className="inline-flex items-center gap-1 rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-high disabled:opacity-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                {disconnecting ? 'Signing out…' : 'Disconnect'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                aria-label="Refresh GitHub status"
                onClick={() => void refreshStatus()}
                className="p-2 rounded-lg border border-outline-variant bg-surface text-ink-secondary hover:text-ink-primary hover:bg-surface-high"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                disabled={connecting || loading || status?.configured === false || isNativeWithoutBackend}
                onClick={() => void handleConnect()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary text-on-primary px-3 py-1.5 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
              >
                <GitBranch className="h-3.5 w-3.5" />
                {connecting ? 'Waiting for GitHub…' : 'Connect GitHub'}
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-error/50 bg-error-container/30 px-3 py-2 text-xs text-ink-primary leading-snug">
          {error}
        </div>
      )}

      {!status?.connected && (!compact || status?.configured === false || isNativeWithoutBackend) && (
        <div className="rounded-lg border border-outline-variant/80 bg-surface-container p-3 flex flex-col gap-2 text-xs">
          <div className="font-medium text-ink-primary">
            {isNativeWithoutBackend
              ? 'Backend Server URL required on Android APK'
              : status?.configured === false
                ? 'Setup required before connecting'
                : 'GitHub OAuth callback URL'}
          </div>
          <p className="text-[11px] text-ink-secondary leading-snug">
            {isNativeWithoutBackend ? (
              <>
                This Android build runs locally on <span className="font-mono-code text-ink-primary">https://localhost</span> and cannot serve <span className="font-mono-code text-ink-primary">/api/*</span> itself. Open the <span className="text-ink-primary font-medium">AI tab → Server icon</span> and enter your deployed Render HTTPS URL (with <span className="font-mono-code text-ink-primary">APP_URL</span>, <span className="font-mono-code text-ink-primary">GITHUB_CLIENT_ID</span>, and <span className="font-mono-code text-ink-primary">GITHUB_CLIENT_SECRET</span> configured).
              </>
            ) : (
              <>
                Register a GitHub OAuth App at <span className="font-mono-code text-ink-primary">github.com/settings/developers</span>, add the callback URL below, and set <span className="font-mono-code text-ink-primary">GITHUB_CLIENT_ID</span> and <span className="font-mono-code text-ink-primary">GITHUB_CLIENT_SECRET</span> on your backend server (<span className="text-ink-primary font-medium">AI Studio Settings &gt; Secrets</span> or <span className="text-ink-primary font-medium">Render Environment</span>).
              </>
            )}
          </p>
          {!isNativeWithoutBackend && (
            <>
              <div className="flex items-start gap-2">
                <code className="flex-1 min-w-0 break-all rounded-md border border-outline-variant bg-surface px-2.5 py-1.5 text-[11px] font-mono-code text-ink-primary leading-relaxed select-all">
                  {callbackUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyCallback()}
                  className="inline-flex items-center gap-1 rounded-md border border-outline-variant bg-surface px-2.5 py-1.5 text-[11px] font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-high shrink-0"
                >
                  <Copy className="h-3 w-3" /> Copy
                </button>
              </div>
              {/^http:\/\/localhost(?::\d+)?\//.test(callbackUrl) && (
                <p className="rounded-md border border-caution/40 bg-caution-container/50 px-2.5 py-1.5 text-[11px] text-caution leading-snug">
                  Your backend is reporting <span className="font-mono-code">localhost</span> as its redirect URI. Set <span className="font-mono-code">APP_URL</span> to your live HTTPS server URL in Render Environment (and click <strong>Update application</strong> in GitHub OAuth App settings after adding the URL above).
                </p>
              )}
              <p className="text-[11px] text-ink-secondary leading-snug">
                If GitHub says <span className="text-ink-primary">redirect_uri is not associated with this application</span>, paste the exact URL above into your GitHub OAuth App&apos;s <span className="text-ink-primary">Redirect URIs</span> and click <span className="text-ink-primary font-medium">Update application</span>.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

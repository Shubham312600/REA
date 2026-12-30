import { useState } from 'react';
import {
  Database,
  FileText,
  GitBranch,
  HardDrive,
  HelpCircle,
  Info,
  LayoutPanelLeft,
  Lock,
  Monitor,
  Moon,
  Palette,
  Shield,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { LogLevel, SecurityLimitPreset, ThemeMode, WorkspaceLayoutMode } from '../core/models';
import { inspectPermissionAudit } from '../core/capabilities';
import { formatByteSize } from '../core/format';
import { APP_BUILD_INFO, formatMegabytes } from '../core/security';
import {
  AI_AUTO_CONTINUE_INTERVAL_OPTIONS,
  AI_AUTO_CONTINUE_MAX_BATCH_OPTIONS,
  AI_AUTO_CONTINUE_MAX_MINUTES_OPTIONS,
  MAX_AI_AUTO_CONTINUE_BATCHES,
  MAX_AI_AUTO_CONTINUE_INTERVAL_SECONDS,
  MAX_AI_AUTO_CONTINUE_MINUTES,
  MIN_AI_AUTO_CONTINUE_BATCHES,
  MIN_AI_AUTO_CONTINUE_INTERVAL_SECONDS,
  clampAutoContinueIntervalSeconds,
  clampAutoContinueMaxBatches,
  clampAutoContinueMaxMinutes,
} from '../features/ai/reaAutoContinue';
import { useAppState } from '../state/AppStateContext';
import {
  ConfirmDialog,
  FilterChip,
  SectionHeader,
  StatusChip,
} from '../components/WorkstationUI';
import { AdvancedAndroidAccessSection } from '../components/localExecution';
import { GitHubAccountCard } from '../components/github/GitHubAccountCard';
import { GitRepositoryManagerCard } from '../components/git/GitRepositoryManagerCard';

const THEME_OPTIONS: {
  value: ThemeMode;
  label: string;
  description: string;
  icon: typeof Sun;
}[] = [
  { value: 'LIGHT', label: 'Light', description: 'Crisp high-contrast day palette', icon: Sun },
  { value: 'DARK', label: 'Dark', description: 'Dark navy workstation palette', icon: Moon },
  { value: 'SYSTEM', label: 'System', description: 'Match your device appearance', icon: Monitor },
];

const LAYOUT_OPTIONS: { value: WorkspaceLayoutMode; label: string }[] = [
  { value: 'AUTO_ADAPTIVE', label: 'Auto Adaptive' },
  { value: 'COMPACT_TABS', label: 'Compact Tabs' },
  { value: 'SPLIT_PANELS', label: 'Split Panels' },
];

const PRESET_OPTIONS: { value: SecurityLimitPreset; label: string }[] = [
  { value: 'CONSERVATIVE', label: 'Conservative' },
  { value: 'STANDARD', label: 'Standard' },
  { value: 'WORKSTATION', label: 'Workstation' },
];

const LOG_LEVELS: LogLevel[] = ['DEBUG', 'INFO', 'WARN', 'ERROR'];

export function SettingsScreen() {
  const {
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
    storageSummary,
    logs,
    navigate,
    clearAllLocalData,
    showSnackbar,
  } = useAppState();

  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const isPresetBatches = (AI_AUTO_CONTINUE_MAX_BATCH_OPTIONS as readonly number[]).includes(
    settings.aiAutoContinueMaxBatches,
  );
  const isPresetMinutes = (AI_AUTO_CONTINUE_MAX_MINUTES_OPTIONS as readonly number[]).includes(
    settings.aiAutoContinueMaxMinutes,
  );
  const isPresetInterval = (AI_AUTO_CONTINUE_INTERVAL_OPTIONS as readonly number[]).includes(
    settings.aiAutoContinueIntervalSeconds,
  );
  const [showCustomBatches, setShowCustomBatches] = useState(!isPresetBatches);
  const [showCustomMinutes, setShowCustomMinutes] = useState(!isPresetMinutes);
  const [showCustomInterval, setShowCustomInterval] = useState(!isPresetInterval);
  const [customBatchesInput, setCustomBatchesInput] = useState(
    String(settings.aiAutoContinueMaxBatches),
  );
  const [customMinutesInput, setCustomMinutesInput] = useState(
    settings.aiAutoContinueMaxMinutes > 0 ? String(settings.aiAutoContinueMaxMinutes) : '',
  );
  const [customIntervalInput, setCustomIntervalInput] = useState(
    String(settings.aiAutoContinueIntervalSeconds),
  );
  const permissionAudit = inspectPermissionAudit();

  const applyCustomBatches = () => {
    const parsed = Number(customBatchesInput.trim());
    if (!customBatchesInput.trim() || !Number.isFinite(parsed)) {
      setCustomBatchesInput(String(settings.aiAutoContinueMaxBatches));
      showSnackbar(
        `Enter a batch count between ${MIN_AI_AUTO_CONTINUE_BATCHES} and ${MAX_AI_AUTO_CONTINUE_BATCHES}.`,
      );
      return;
    }
    const clamped = clampAutoContinueMaxBatches(parsed);
    updateAiAutoContinueMaxBatches(clamped);
    setCustomBatchesInput(String(clamped));
    setShowCustomBatches(!(AI_AUTO_CONTINUE_MAX_BATCH_OPTIONS as readonly number[]).includes(clamped));
    showSnackbar(`Auto-continue set to up to ${clamped} batch${clamped === 1 ? '' : 'es'}.`);
  };

  const applyCustomMinutes = () => {
    const raw = customMinutesInput.trim();
    if (!raw || raw === '0') {
      updateAiAutoContinueMaxMinutes(0);
      setCustomMinutesInput('');
      setShowCustomMinutes(false);
      showSnackbar('Auto-continue time limit removed (batch cap only).');
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setCustomMinutesInput(
        settings.aiAutoContinueMaxMinutes > 0 ? String(settings.aiAutoContinueMaxMinutes) : '',
      );
      showSnackbar(`Enter minutes between 0 and ${MAX_AI_AUTO_CONTINUE_MINUTES}.`);
      return;
    }
    const clamped = clampAutoContinueMaxMinutes(parsed);
    updateAiAutoContinueMaxMinutes(clamped);
    setCustomMinutesInput(clamped > 0 ? String(clamped) : '');
    setShowCustomMinutes(!(AI_AUTO_CONTINUE_MAX_MINUTES_OPTIONS as readonly number[]).includes(clamped));
    showSnackbar(
      clamped > 0
        ? `Auto-continue time limit set to ${clamped} minute${clamped === 1 ? '' : 's'}.`
        : 'Auto-continue time limit removed (batch cap only).',
    );
  };

  const applyCustomInterval = () => {
    const raw = customIntervalInput.trim();
    const parsed = Number(raw);
    if (!raw || !Number.isFinite(parsed)) {
      setCustomIntervalInput(String(settings.aiAutoContinueIntervalSeconds));
      showSnackbar(
        `Enter an interval between ${MIN_AI_AUTO_CONTINUE_INTERVAL_SECONDS} and ${MAX_AI_AUTO_CONTINUE_INTERVAL_SECONDS} seconds.`,
      );
      return;
    }
    const clamped = clampAutoContinueIntervalSeconds(parsed);
    updateAiAutoContinueIntervalSeconds(clamped);
    setCustomIntervalInput(String(clamped));
    setShowCustomInterval(
      !(AI_AUTO_CONTINUE_INTERVAL_OPTIONS as readonly number[]).includes(clamped),
    );
    showSnackbar(`Auto-continue interval set to ${clamped} second${clamped === 1 ? '' : 's'}.`);
  };

  return (
    <div className="min-h-full bg-canvas overflow-y-auto">
      <div className="rea-enter p-4 pb-24 max-w-4xl w-full mx-auto flex flex-col gap-4">
        <header className="pt-1">
          <h1 className="font-display text-2xl font-bold text-ink-primary">Settings</h1>
          <p className="text-xs text-ink-secondary">
            Workstation appearance, safety limits, privacy audit, and local storage controls.
          </p>
        </header>

        {/* Appearance */}
        <SectionHeader title="Appearance" icon={<Palette className="h-4.5 w-4.5" />} />
        <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-ink-secondary">
              Choose Light, Dark, or follow your device System setting.
            </p>
            {settings.themeMode === 'SYSTEM' && (
              <span className="text-[11px] font-mono-code text-ink-secondary">
                Active: {resolvedTheme === 'DARK' ? 'Dark' : 'Light'}
              </span>
            )}
          </div>
          <div
            role="radiogroup"
            aria-label="Theme mode"
            className="rea-stagger grid grid-cols-1 sm:grid-cols-3 gap-2.5"
          >
            {THEME_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const selected = settings.themeMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => updateThemeMode(opt.value)}
                  className={`rea-press rea-card-hover flex items-start gap-3 rounded-xl border p-3 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                    selected
                      ? 'border-primary bg-primary-container text-on-primary-container rea-surface-card'
                      : 'border-outline-variant bg-surface text-ink-primary hover:bg-surface-container'
                  }`}
                >
                  <Icon className="h-4.5 w-4.5 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">{opt.label}</div>
                    <div
                      className={`text-[11px] leading-snug ${
                        selected ? 'text-on-primary-container/80' : 'text-ink-secondary'
                      }`}
                    >
                      {opt.description}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Default Workspace Layout */}
        <SectionHeader title="Default Workspace Layout" icon={<LayoutPanelLeft className="h-4.5 w-4.5" />} />
        <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2.5">
          <p className="text-xs text-ink-secondary">
            Controls how Code Explorer and analysis panes adapt across screen sizes.
          </p>
          <div className="flex flex-wrap gap-2">
            {LAYOUT_OPTIONS.map((opt) => (
              <FilterChip
                key={opt.value}
                label={opt.label}
                selected={settings.defaultWorkspaceLayout === opt.value}
                onClick={() => updateWorkspaceLayout(opt.value)}
              />
            ))}
          </div>
        </div>

        {/* AI Agent */}
        <SectionHeader title="AI Agent" icon={<Sparkles className="h-4.5 w-4.5" />} />
        <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium text-ink-primary">Auto-Continue Checkpoints</div>
              <div className="text-xs text-ink-secondary leading-snug">
                Automatically resume after batch checkpoints and rate-limit cooldowns without tapping Continue. Always stops on hard errors or when you tap Stop.
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="Toggle AI auto-continue"
              aria-checked={settings.aiAutoContinue}
              onClick={() => updateAiAutoContinue(!settings.aiAutoContinue)}
              className={`h-6 w-11 rounded-full transition-colors p-0.5 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                settings.aiAutoContinue ? 'bg-primary' : 'bg-surface-container border border-outline-variant'
              }`}
            >
              <span
                className={`block h-5 w-5 rounded-full bg-white transition-transform ${
                  settings.aiAutoContinue ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          <div className="flex items-center justify-between gap-3 pt-3 border-t border-outline-variant/60">
            <div className="min-w-0">
              <div className="text-sm font-medium text-ink-primary">Auto-Continue Long Responses</div>
              <div className="text-xs text-ink-secondary leading-snug">
                Automatically continue long or incomplete AI replies part-by-part instead of pausing for a Continue tap. Helps prevent crashes and cut-off replies on mobile.
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="Toggle AI auto-continue responses"
              aria-checked={settings.aiAutoContinueResponses}
              onClick={() => updateAiAutoContinueResponses(!settings.aiAutoContinueResponses)}
              className={`h-6 w-11 rounded-full transition-colors p-0.5 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                settings.aiAutoContinueResponses
                  ? 'bg-primary'
                  : 'bg-surface-container border border-outline-variant'
              }`}
            >
              <span
                className={`block h-5 w-5 rounded-full bg-white transition-transform ${
                  settings.aiAutoContinueResponses ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          {(settings.aiAutoContinue || settings.aiAutoContinueResponses) && (
            <div className="flex flex-col gap-3 pt-2 border-t border-outline-variant/60">
              {/* Max auto batches */}
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-mono-code text-ink-secondary">
                    MAX AUTO BATCHES
                  </span>
                  <span className="text-[11px] font-mono-code text-primary">
                    {settings.aiAutoContinueMaxBatches}{' '}
                    {settings.aiAutoContinueMaxBatches === 1 ? 'batch' : 'batches'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {AI_AUTO_CONTINUE_MAX_BATCH_OPTIONS.map((count) => (
                    <FilterChip
                      key={count}
                      label={`${count} batches`}
                      selected={settings.aiAutoContinueMaxBatches === count && !showCustomBatches}
                      onClick={() => {
                        updateAiAutoContinueMaxBatches(count);
                        setCustomBatchesInput(String(count));
                        setShowCustomBatches(false);
                      }}
                    />
                  ))}
                  <FilterChip
                    label={
                      !isPresetBatches
                        ? `Custom (${settings.aiAutoContinueMaxBatches})`
                        : 'Custom'
                    }
                    selected={showCustomBatches || !isPresetBatches}
                    onClick={() => {
                      setCustomBatchesInput(String(settings.aiAutoContinueMaxBatches));
                      setShowCustomBatches(true);
                    }}
                  />
                </div>
                {(showCustomBatches || !isPresetBatches) && (
                  <div className="flex items-center gap-2 pt-0.5">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={MIN_AI_AUTO_CONTINUE_BATCHES}
                      max={MAX_AI_AUTO_CONTINUE_BATCHES}
                      aria-label="Custom auto-continue batches"
                      placeholder={`${MIN_AI_AUTO_CONTINUE_BATCHES}–${MAX_AI_AUTO_CONTINUE_BATCHES}`}
                      value={customBatchesInput}
                      onChange={(e) => setCustomBatchesInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          applyCustomBatches();
                        }
                      }}
                      className="w-28 rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-xs font-mono-code text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                    <span className="text-xs text-ink-secondary">batches</span>
                    <button
                      type="button"
                      onClick={applyCustomBatches}
                      className="ml-auto rounded-lg bg-primary text-on-primary px-3 py-1.5 text-xs font-semibold hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      Apply
                    </button>
                  </div>
                )}
              </div>

              {/* Max auto duration (minutes) */}
              <div className="flex flex-col gap-2 pt-2 border-t border-outline-variant/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-mono-code text-ink-secondary">
                    MAX CONTINUE TIME
                  </span>
                  <span className="text-[11px] font-mono-code text-primary">
                    {settings.aiAutoContinueMaxMinutes > 0
                      ? `${settings.aiAutoContinueMaxMinutes} min`
                      : 'No limit'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {AI_AUTO_CONTINUE_MAX_MINUTES_OPTIONS.map((mins) => (
                    <FilterChip
                      key={mins}
                      label={mins === 0 ? 'No limit' : `${mins} min`}
                      selected={settings.aiAutoContinueMaxMinutes === mins && !showCustomMinutes}
                      onClick={() => {
                        updateAiAutoContinueMaxMinutes(mins);
                        setCustomMinutesInput(mins > 0 ? String(mins) : '');
                        setShowCustomMinutes(false);
                      }}
                    />
                  ))}
                  <FilterChip
                    label={
                      !isPresetMinutes
                        ? `Custom (${settings.aiAutoContinueMaxMinutes}m)`
                        : 'Custom'
                    }
                    selected={showCustomMinutes || !isPresetMinutes}
                    onClick={() => {
                      setCustomMinutesInput(
                        settings.aiAutoContinueMaxMinutes > 0
                          ? String(settings.aiAutoContinueMaxMinutes)
                          : '',
                      );
                      setShowCustomMinutes(true);
                    }}
                  />
                </div>
                {(showCustomMinutes || !isPresetMinutes) && (
                  <div className="flex items-center gap-2 pt-0.5">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={MAX_AI_AUTO_CONTINUE_MINUTES}
                      aria-label="Custom auto-continue minutes"
                      placeholder={`1–${MAX_AI_AUTO_CONTINUE_MINUTES}`}
                      value={customMinutesInput}
                      onChange={(e) => setCustomMinutesInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          applyCustomMinutes();
                        }
                      }}
                      className="w-28 rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-xs font-mono-code text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                    <span className="text-xs text-ink-secondary">min (0 = off)</span>
                    <button
                      type="button"
                      onClick={applyCustomMinutes}
                      className="ml-auto rounded-lg bg-primary text-on-primary px-3 py-1.5 text-xs font-semibold hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      Apply
                    </button>
                  </div>
                )}
                <p className="text-[11px] text-ink-secondary leading-snug">
                  Stops starting new automatic batches once either the batch cap or time limit is reached.
                </p>
              </div>

              {/* Auto-continue interval (seconds) */}
              <div className="flex flex-col gap-2 pt-2 border-t border-outline-variant/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-mono-code text-ink-secondary">
                    AUTO-CONTINUE INTERVAL
                  </span>
                  <span className="text-[11px] font-mono-code text-primary">
                    {settings.aiAutoContinueIntervalSeconds} sec
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {AI_AUTO_CONTINUE_INTERVAL_OPTIONS.map((secs) => (
                    <FilterChip
                      key={secs}
                      label={`${secs}s`}
                      selected={
                        settings.aiAutoContinueIntervalSeconds === secs && !showCustomInterval
                      }
                      onClick={() => {
                        updateAiAutoContinueIntervalSeconds(secs);
                        setCustomIntervalInput(String(secs));
                        setShowCustomInterval(false);
                      }}
                    />
                  ))}
                  <FilterChip
                    label={
                      !isPresetInterval
                        ? `Custom (${settings.aiAutoContinueIntervalSeconds}s)`
                        : 'Custom'
                    }
                    selected={showCustomInterval || !isPresetInterval}
                    onClick={() => {
                      setCustomIntervalInput(String(settings.aiAutoContinueIntervalSeconds));
                      setShowCustomInterval(true);
                    }}
                  />
                </div>
                {(showCustomInterval || !isPresetInterval) && (
                  <div className="flex items-center gap-2 pt-0.5">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={MIN_AI_AUTO_CONTINUE_INTERVAL_SECONDS}
                      max={MAX_AI_AUTO_CONTINUE_INTERVAL_SECONDS}
                      aria-label="Custom auto-continue interval seconds"
                      placeholder={`${MIN_AI_AUTO_CONTINUE_INTERVAL_SECONDS}–${MAX_AI_AUTO_CONTINUE_INTERVAL_SECONDS}`}
                      value={customIntervalInput}
                      onChange={(e) => setCustomIntervalInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          applyCustomInterval();
                        }
                      }}
                      className="w-28 rounded-lg border border-outline-variant bg-surface px-2.5 py-1.5 text-xs font-mono-code text-ink-primary placeholder:text-ink-secondary focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                    <span className="text-xs text-ink-secondary">sec between batches</span>
                    <button
                      type="button"
                      onClick={applyCustomInterval}
                      className="ml-auto rounded-lg bg-primary text-on-primary px-3 py-1.5 text-xs font-semibold hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      Apply
                    </button>
                  </div>
                )}
                <p className="text-[11px] text-ink-secondary leading-snug">
                  Wait interval before each automatic batch continues. Rate-limit pauses wait at least the server cooldown.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* GitHub Integration */}
        <SectionHeader title="GitHub Integration" icon={<GitBranch className="h-4.5 w-4.5" />} />
        <div className="rounded-xl border border-outline-variant bg-surface-low p-4">
          <GitHubAccountCard onMessage={showSnackbar} />
        </div>

        {/* Multi-Provider Git Repositories */}
        <SectionHeader title="Git Repositories" icon={<GitBranch className="h-4.5 w-4.5" />} />
        <div className="rounded-xl border border-outline-variant bg-surface-low p-4">
          <GitRepositoryManagerCard onMessage={showSnackbar} />
        </div>

        {/* Local Storage Usage */}
        <SectionHeader title="Local Storage Usage" icon={<HardDrive className="h-4.5 w-4.5" />} />
        <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-mono-code text-ink-secondary">SANDBOX</span>
            <span className="text-sm font-medium text-ink-primary truncate">
              {storageSummary?.workspacePathLabel ?? 'IndexedDB'}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-mono-code text-ink-secondary">WORKSPACE / LOGS</span>
            <span className="text-sm font-mono-code font-medium text-ink-primary tabular-nums">
              {formatByteSize(storageSummary?.usedWorkspaceBytes ?? 0)} /{' '}
              {formatByteSize(storageSummary?.usedDiagnosticsBytes ?? 0)}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-mono-code text-ink-secondary">EST. AVAILABLE</span>
            <span className="text-sm font-mono-code font-medium text-ready tabular-nums">
              {formatByteSize(storageSummary?.availableBytes ?? 0)}
            </span>
          </div>
        </div>

        {/* Security & Resource Limits */}
        <SectionHeader title="Security & Resource Limits" icon={<Shield className="h-4.5 w-4.5" />} />
        <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {PRESET_OPTIONS.map((opt) => (
              <FilterChip
                key={opt.value}
                label={opt.label}
                selected={settings.securityLimitPreset === opt.value}
                onClick={() => updateSecurityPreset(opt.value)}
              />
            ))}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1 text-xs border-t border-outline-variant/60 tabular-nums">
            <div>
              <div className="text-[10px] font-mono-code text-ink-secondary">MAX APK SIZE</div>
              <div className="font-mono-code text-ink-primary">
                {formatMegabytes(settings.securityLimits.maxApkSizeBytes)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-mono-code text-ink-secondary">MAX ENTRIES</div>
              <div className="font-mono-code text-ink-primary">
                {settings.securityLimits.maxExtractedEntries.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-mono-code text-ink-secondary">MAX TOTAL EXTRACTED</div>
              <div className="font-mono-code text-ink-primary">
                {formatMegabytes(settings.securityLimits.maxTotalExtractedBytes)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-mono-code text-ink-secondary">MAX SINGLE ENTRY</div>
              <div className="font-mono-code text-ink-primary">
                {formatMegabytes(settings.securityLimits.maxSingleEntryBytes)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-mono-code text-ink-secondary">COMPRESSION CAP</div>
              <div className="font-mono-code text-ink-primary">
                {Math.floor(settings.securityLimits.maxCompressionRatio)}:1
              </div>
            </div>
            <div>
              <div className="text-[10px] font-mono-code text-ink-secondary">MAX DIR DEPTH</div>
              <div className="font-mono-code text-ink-primary">
                {settings.securityLimits.maxDirectoryDepth} levels
              </div>
            </div>
          </div>
        </div>

        {/* Observability & Diagnostics */}
        <SectionHeader title="Observability & Diagnostics" icon={<Terminal className="h-4.5 w-4.5" />} />
        <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium text-ink-primary">Local Diagnostic Logging</div>
              <div className="text-xs text-ink-secondary">
                All log entries are redacted locally before storage.
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="Toggle local diagnostic logging"
              aria-checked={settings.loggingEnabled}
              onClick={() => updateLoggingEnabled(!settings.loggingEnabled)}
              className={`rea-press h-6 w-11 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                settings.loggingEnabled ? 'bg-primary' : 'bg-surface-container border border-outline-variant'
              }`}
            >
              <span
                className={`block h-5 w-5 rounded-full bg-white transition-transform ${
                  settings.loggingEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-ink-secondary mr-1">Min level:</span>
            {LOG_LEVELS.map((lvl) => (
              <FilterChip
                key={lvl}
                label={lvl}
                selected={settings.minimumLogLevel === lvl}
                onClick={() => updateMinLogLevel(lvl)}
              />
            ))}
          </div>
          <div className="pt-1 border-t border-outline-variant/60 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-ink-secondary tabular-nums">
              {logs.length} stored log {logs.length === 1 ? 'entry' : 'entries'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => navigate({ name: 'diagnostics', initialTab: 'TESTING_LAB' })}
                className="rea-btn px-3 py-2 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5 cursor-pointer"
              >
                <ShieldCheck className="h-3.5 w-3.5" /> Testing Lab
              </button>
              <button
                type="button"
                onClick={() => navigate({ name: 'diagnostics' })}
                className="rea-btn rea-btn-primary px-3.5 py-2 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:opacity-95 flex items-center gap-1.5 cursor-pointer"
              >
                <FileText className="h-3.5 w-3.5" /> Open Diagnostics Console
              </button>
            </div>
          </div>
        </div>

        {/* Advanced Android Access */}
        <SectionHeader title="Advanced Android Access" icon={<Smartphone className="h-4.5 w-4.5" />} />
        <AdvancedAndroidAccessSection
          onOpenLocalExecution={() => navigate({ name: 'local_execution' })}
          onNotify={showSnackbar}
        />

        {/* Privacy & Permissions Audit */}
        <SectionHeader title="Privacy & Permissions Audit" icon={<ShieldCheck className="h-4.5 w-4.5" />} />
        <div className="rounded-xl border border-outline-variant bg-surface-low divide-y divide-outline-variant/60">
          {permissionAudit.map((rec) => (
            <div key={rec.permissionName} className="p-3.5 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-mono-code font-semibold text-ink-primary break-all">
                  {rec.permissionName}
                </span>
                <StatusChip
                  label={rec.isRequested ? 'REQUESTED' : 'NOT REQUESTED'}
                  tone={rec.isRequested ? 'caution' : 'ready'}
                />
              </div>
              <p className="text-xs text-ink-secondary">{rec.rationale}</p>
            </div>
          ))}
        </div>

        {/* Privacy & Data Handling */}
        <SectionHeader title="Privacy & Data Handling" icon={<Lock className="h-4.5 w-4.5" />} />
        <div className="rounded-xl border border-outline-variant bg-surface-low p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-primary">Local-Only Storage</span>
            <p className="text-ink-secondary leading-relaxed">
              Imported APKs, decoded caches, working copies, and diagnostic logs stay in your browser&apos;s IndexedDB and localStorage. Nothing is uploaded automatically.
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-primary">Zero Background Telemetry</span>
            <p className="text-ink-secondary leading-relaxed">
              No analytics trackers, ad SDKs, or silent crash uploads run inside REA. Diagnostic exports only happen when you click export.
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-primary">Automatic Secret Redaction</span>
            <p className="text-ink-secondary leading-relaxed">
              Logs, crash stacks, imported runtime text, and diagnostic bundles redact tokens, emails, local paths, and sensitive key-value strings before storage or export.
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-primary">Original Archives Stay Read-Only</span>
            <p className="text-ink-secondary leading-relaxed">
              Edits always write to isolated working-copy revisions. Clearing local data below permanently wipes all 4 local databases.
            </p>
          </div>
        </div>

        {/* Help & Troubleshooting */}
        <SectionHeader title="Help & Troubleshooting" icon={<HelpCircle className="h-4.5 w-4.5" />} />
        <div className="rounded-xl border border-outline-variant bg-surface-low divide-y divide-outline-variant/60 text-xs">
          <details className="group p-3.5">
            <summary className="cursor-pointer list-none font-medium text-ink-primary flex items-center justify-between gap-2">
              <span>Why was my APK/APKS/XAPK import rejected or marked corrupt?</span>
              <span className="text-ink-secondary text-[11px] group-open:rotate-180 transition-transform">▾</span>
            </summary>
            <p className="mt-2 text-ink-secondary leading-relaxed">
              REA enforces size, entry-count, directory-depth, path-traversal, and compression-ratio limits to prevent browser freezes and malformed archives. Try selecting the Workstation safety preset above if a legitimate archive exceeds the Standard limit, or verify the file SHA-256 and re-export it cleanly.
            </p>
          </details>
          <details className="group p-3.5">
            <summary className="cursor-pointer list-none font-medium text-ink-primary flex items-center justify-between gap-2">
              <span>Why did my saved projects disappear after clearing browser data?</span>
              <span className="text-ink-secondary text-[11px] group-open:rotate-180 transition-transform">▾</span>
            </summary>
            <p className="mt-2 text-ink-secondary leading-relaxed">
              All data is stored locally in IndexedDB with no cloud account. Clearing site data, using private/incognito browsing, or hitting device storage pressure can evict local caches. Export important reports and SARIF/JSON findings regularly.
            </p>
          </details>
          <details className="group p-3.5">
            <summary className="cursor-pointer list-none font-medium text-ink-primary flex items-center justify-between gap-2">
              <span>Why are APK rebuild, signing, and OS install unavailable in browser mode?</span>
              <span className="text-ink-secondary text-[11px] group-open:rotate-180 transition-transform">▾</span>
            </summary>
            <p className="mt-2 text-ink-secondary leading-relaxed">
              Browsers cannot safely execute Android JVM tools (aapt2, apktool, zipalign, apksigner) or invoke PackageInstaller. Native Kotlin Capacitor plugins are staged for Android CI builds, and APK rebuild requires an optional user-hosted isolated build service.
            </p>
          </details>
          <details className="group p-3.5">
            <summary className="cursor-pointer list-none font-medium text-ink-primary flex items-center justify-between gap-2">
              <span>How do I capture and share a safe bug report?</span>
              <span className="text-ink-secondary text-[11px] group-open:rotate-180 transition-transform">▾</span>
            </summary>
            <p className="mt-2 text-ink-secondary leading-relaxed">
              Open the Diagnostics Console above to inspect recent logs, run the Testing Lab fixture suite, and export a redacted JSON diagnostic bundle. Review the exported file before sharing it.
            </p>
          </details>
        </div>

        {/* Local Data Management */}
        <SectionHeader title="Local Data Management" icon={<Database className="h-4.5 w-4.5" />} />
        <div className="rea-surface-card rounded-2xl border border-error/35 bg-surface-low p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-ink-primary">Clear Local Workstation Data</div>
            <div className="text-xs text-ink-secondary">
              Removes imported APKs, extracted caches, decompiler results, working-copy revisions, live-update logs, advanced inspection snapshots, screenshots, traces, and logs from all 4 local databases.
            </div>
          </div>
          <button
            type="button"
            onClick={() => setClearDialogOpen(true)}
            className="rea-btn h-9 px-3.5 rounded-lg bg-error text-on-error text-xs font-semibold hover:opacity-90 flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" /> Clear Local Data
          </button>
        </div>

        {/* About */}
        <SectionHeader title="About" icon={<Info className="h-4.5 w-4.5" />} />
        <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs tabular-nums">
          <div>
            <div className="text-[10px] font-mono-code text-ink-secondary">VERSION</div>
            <div className="font-mono-code text-ink-primary">
              {APP_BUILD_INFO.versionName} ({APP_BUILD_INFO.versionCode})
            </div>
          </div>
          <div>
            <div className="text-[10px] font-mono-code text-ink-secondary">APPLICATION ID</div>
            <div className="font-mono-code text-ink-primary truncate">{APP_BUILD_INFO.applicationId}</div>
          </div>
          <div>
            <div className="text-[10px] font-mono-code text-ink-secondary">MODE</div>
            <div className="font-mono-code text-ready">{APP_BUILD_INFO.modeValue}</div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={clearDialogOpen}
        title="Clear All Local Data?"
        body="This permanently deletes every imported APK, extraction cache, decompiled database, working-copy revision, live-update transaction, advanced inspection snapshot, runtime trace, screenshot, and log stored in your browser. Settings will reset to defaults."
        confirmLabel="Clear Everything"
        onConfirm={async () => {
          setClearDialogOpen(false);
          await clearAllLocalData();
        }}
        onCancel={() => setClearDialogOpen(false)}
      />
    </div>
  );
}

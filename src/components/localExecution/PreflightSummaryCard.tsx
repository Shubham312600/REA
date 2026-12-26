import React from 'react';
import {
  formatBytesCompact,
  type DeviceResourceSnapshot,
  type ResourcePolicyEvaluation,
} from '../../features/localExecution/resourcePolicy';

const LEVEL_TONE: Record<ResourcePolicyEvaluation['level'], string> = {
  OK: 'text-ready',
  CAUTION: 'text-caution',
  CRITICAL: 'text-error',
};

export function PreflightSummaryCard({
  snapshot,
  evaluation,
}: {
  snapshot: DeviceResourceSnapshot;
  evaluation: ResourcePolicyEvaluation;
}) {
  const isObserved = snapshot.evidenceType === 'OBSERVED_DEVICE';

  return (
    <section
      aria-label="Resource and preflight summary"
      className="rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-ink-primary">
            Preflight &amp; Resource Policy
          </h2>
          <p className="text-xs text-ink-secondary">
            {isObserved ? 'Observed from device telemetry' : 'Unavailable in browser mode · Evaluated on Android host'}
          </p>
        </div>
        <span
          className={`font-mono-code text-xs font-semibold ${
            isObserved ? LEVEL_TONE[evaluation.level] : 'text-caution'
          }`}
        >
          {isObserved ? evaluation.level : 'UNAVAILABLE'}
        </span>
      </div>

      <dl className="grid grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-3 border-t border-outline-variant/60 pt-3 text-xs">
        <div>
          <dt className="text-ink-secondary">Available RAM</dt>
          <dd className="font-mono-code font-medium text-ink-primary tabular-nums mt-0.5">
            {formatBytesCompact(snapshot.deviceAvailableMemBytes)}
          </dd>
        </div>
        <div>
          <dt className="text-ink-secondary">Free Storage</dt>
          <dd className="font-mono-code font-medium text-ink-primary tabular-nums mt-0.5">
            {formatBytesCompact(snapshot.freeInternalStorageBytes)}
          </dd>
        </div>
        <div>
          <dt className="text-ink-secondary">Thermal State</dt>
          <dd className="font-mono-code font-medium text-ink-primary mt-0.5">
            {snapshot.thermalStatusLabel}
          </dd>
        </div>
        <div>
          <dt className="text-ink-secondary">Battery</dt>
          <dd className="font-mono-code font-medium text-ink-primary tabular-nums mt-0.5">
            {snapshot.batteryPercent !== null
              ? `${snapshot.batteryPercent}%${snapshot.batteryCharging ? ' (charging)' : ''}`
              : 'Unavailable'}
          </dd>
        </div>
        <div>
          <dt className="text-ink-secondary">Staging Bytes</dt>
          <dd className="font-mono-code font-medium text-ink-primary tabular-nums mt-0.5">
            {isObserved ? formatBytesCompact(snapshot.stagingBytes) : 'Unavailable'}
          </dd>
        </div>
        <div>
          <dt className="text-ink-secondary">Capture Bytes</dt>
          <dd className="font-mono-code font-medium text-ink-primary tabular-nums mt-0.5">
            {isObserved ? formatBytesCompact(snapshot.captureBytes) : 'Unavailable'}
          </dd>
        </div>
        <div>
          <dt className="text-ink-secondary">Heavy Ops</dt>
          <dd
            className={`font-mono-code font-medium mt-0.5 ${
              !isObserved
                ? 'text-ink-secondary'
                : evaluation.allowHeavyOperation
                  ? 'text-ready'
                  : 'text-error'
            }`}
          >
            {!isObserved ? 'Host Only' : evaluation.allowHeavyOperation ? 'Allowed' : 'Paused'}
          </dd>
        </div>
        <div>
          <dt className="text-ink-secondary">New Captures</dt>
          <dd
            className={`font-mono-code font-medium mt-0.5 ${
              !isObserved
                ? 'text-ink-secondary'
                : evaluation.allowNewCapture
                  ? 'text-ready'
                  : 'text-caution'
            }`}
          >
            {!isObserved ? 'Host Only' : evaluation.allowNewCapture ? 'Allowed' : 'Blocked'}
          </dd>
        </div>
      </dl>

      {evaluation.warnings.length > 0 && (
        <ul className="border-t border-outline-variant/60 pt-2.5 space-y-1 text-xs text-caution">
          {evaluation.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

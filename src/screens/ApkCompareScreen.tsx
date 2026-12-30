import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Download,
  FileDiff,
  Info,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import type { ExtractedArtifactCategory } from '../core/models';
import { formatByteSize, formatSdkRange, formatVersionDisplay } from '../core/format';
import { localStore } from '../core/storage';
import { readApkSigningInfo } from '../engines/binaryXmlDecoder';
import {
  compareApkPackages,
  compareOriginalVsRebuiltApk,
  exportComparisonReportJson,
  exportComparisonReportMarkdown,
  findDuplicateGroups,
  type ApkCompareIdentity,
  type ApkComparisonReport,
} from '../engines/apkCompareEngine';
import { publishLatestBuildDiffReport } from '../features/apkBuild/buildDiffHandoffStore';
import { downloadBlob } from '../engines/previewExport';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  FilterChip,
  LoadingIndicator,
  SectionHeader,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

type CompareTab = 'OVERVIEW' | 'PERMISSIONS' | 'COMPONENTS' | 'DEX_NATIVE' | 'RESOURCES' | 'FILES';

function formatDeltaBytes(delta: number): string {
  if (delta === 0) return '0 B';
  return `${delta > 0 ? '+' : '-'}${formatByteSize(Math.abs(delta))}`;
}

function identityMeta(identity: ApkCompareIdentity): { label: string; tone: 'ready' | 'info' | 'caution' | 'secondary' } {
  switch (identity) {
    case 'EXACT_BYTE_DUPLICATE':
      return { label: 'Exact Byte Duplicate (SHA-256 Match)', tone: 'ready' };
    case 'SAME_PACKAGE_VERSION_BUMP':
      return { label: 'Same Package • Version Change', tone: 'info' };
    case 'SAME_PACKAGE_MODIFIED':
      return { label: 'Same Package • Different Bytes', tone: 'caution' };
    default:
      return { label: 'Different Packages', tone: 'secondary' };
  }
}

export function ApkCompareScreen({
  leftProjectId,
  rightProjectId,
}: {
  leftProjectId?: string;
  rightProjectId?: string;
}) {
  const { projects, goBack, navigate, showSnackbar } = useAppState();
  const [leftId, setLeftId] = useState<string>(leftProjectId ?? projects[0]?.id ?? '');
  const [rightId, setRightId] = useState<string>(() => {
    if (rightProjectId) return rightProjectId;
    const alt = projects.find((p) => p.id !== (leftProjectId ?? projects[0]?.id));
    return alt?.id ?? '';
  });
  const [tab, setTab] = useState<CompareTab>('OVERVIEW');
  const [fileCatFilter, setFileCatFilter] = useState<'ALL' | ExtractedArtifactCategory>('ALL');
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<ApkComparisonReport | null>(null);

  useEffect(() => {
    if (!leftId && projects[0]) setLeftId(projects[0].id);
    if (!rightId && projects.length >= 2) {
      const alt = projects.find((p) => p.id !== (leftId || projects[0]?.id));
      if (alt) setRightId(alt.id);
    }
  }, [projects, leftId, rightId]);

  const duplicateGroups = useMemo(() => findDuplicateGroups(projects), [projects]);

  useEffect(() => {
    const leftProj = projects.find((p) => p.id === leftId);
    const rightProj = projects.find((p) => p.id === rightId);
    if (!leftProj || !rightProj || leftProj.id === rightProj.id) {
      setReport(null);
      return;
    }

    let active = true;
    setLoading(true);
    Promise.all([
      localStore.getExtractionReport(leftProj.id),
      localStore.getExtractionReport(rightProj.id),
      localStore.getProjectArchive(leftProj.id),
      localStore.getProjectArchive(rightProj.id),
    ])
      .then(async ([lExt, rExt, lBytes, rBytes]) => {
        const [lSig, rSig] = await Promise.all([
          lBytes ? readApkSigningInfo(lBytes).catch(() => ({ schemeLabel: null, certSha256: null })) : Promise.resolve({ schemeLabel: null, certSha256: null }),
          rBytes ? readApkSigningInfo(rBytes).catch(() => ({ schemeLabel: null, certSha256: null })) : Promise.resolve({ schemeLabel: null, certSha256: null }),
        ]);
        if (!active) return;
        const baselineInput = {
          project: leftProj,
          extraction: lExt ?? null,
          signingSchemeLabel: lSig.schemeLabel,
          signingDigestSha256: lSig.certSha256,
        };
        const candidateInput = {
          project: rightProj,
          extraction: rExt ?? null,
          signingSchemeLabel: rSig.schemeLabel,
          signingDigestSha256: rSig.certSha256,
        };
        const result = compareApkPackages(baselineInput, candidateInput);
        const differential = compareOriginalVsRebuiltApk({
          baseline: baselineInput,
          candidate: candidateInput,
          baselineSignerCertSha256: lSig.certSha256,
          candidateSignerCertSha256: rSig.certSha256,
        });
        publishLatestBuildDiffReport({
          leftProjectId: leftProj.id,
          rightProjectId: rightProj.id,
          report: differential,
        });
        setReport(result);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [leftId, rightId, projects]);

  const handleSwap = () => {
    setLeftId(rightId);
    setRightId(leftId);
  };

  const handleExport = (format: 'JSON' | 'MD') => {
    if (!report) return;
    const base = `rea-diff-${(report.left.packageName ?? 'a').replace(/[^a-zA-Z0-9._-]/g, '_')}-vs-${(report.right.packageName ?? 'b').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    if (format === 'JSON') {
      const json = exportComparisonReportJson(report);
      downloadBlob(new Blob([json], { type: 'application/json;charset=utf-8' }), `${base}.json`);
      showSnackbar('Exported APK comparison report (JSON).');
    } else {
      const md = exportComparisonReportMarkdown(report);
      downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `${base}.md`);
      showSnackbar('Exported APK comparison report (Markdown).');
    }
  };

  const visibleFileDiffs = useMemo(() => {
    if (!report) return [];
    if (tab === 'DEX_NATIVE') {
      return report.fileDiffs.filter((f) => f.category === 'DEX' || f.category === 'NATIVE_LIBS');
    }
    if (tab === 'RESOURCES') {
      return report.fileDiffs.filter(
        (f) => f.category === 'RESOURCES' || f.category === 'LAYOUTS' || f.category === 'ASSETS',
      );
    }
    return fileCatFilter === 'ALL'
      ? report.fileDiffs
      : report.fileDiffs.filter((f) => f.category === fileCatFilter);
  }, [report, tab, fileCatFilter]);

  const badge = report ? identityMeta(report.identity) : null;

  return (
    <div className="min-h-full flex flex-col">
      <SubScreenTopBar
        title="Compare APKs & Duplicates"
        subtitle="Side-by-side byte & semantic diff"
        onBack={goBack}
        actions={
          report ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleExport('JSON')}
                className="rea-press h-9 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1 hover:bg-surface-container cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-primary" /> JSON
              </button>
              <button
                type="button"
                onClick={() => handleExport('MD')}
                className="rea-press h-9 px-2.5 rounded-lg border border-outline-variant bg-surface-low text-xs text-ink-primary flex items-center gap-1 hover:bg-surface-container cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-primary" /> MD
              </button>
            </div>
          ) : undefined
        }
      />

      <div className="rea-enter w-full max-w-[1080px] mx-auto px-4 py-4 flex flex-col gap-3 pb-10">
        {projects.length < 2 ? (
          <EmptyState
            icon={<FileDiff className="h-7 w-7" />}
            title="Import a Second APK to Compare"
            body="Comparing byte-level and semantic differences requires at least two locally stored projects (for example, an original APK and an update or derivative build)."
            action={
              <button
                type="button"
                onClick={() => navigate({ name: 'import' })}
                className="rea-btn rea-btn-primary w-full h-11 rounded-xl bg-primary text-on-primary text-sm font-semibold flex items-center justify-center gap-2 hover:opacity-90 cursor-pointer"
              >
                <Upload className="h-4 w-4" /> Import Another APK
              </button>
            }
          />
        ) : (
          <>
            {/* Duplicate Group Summary */}
            {duplicateGroups.length > 0 && (
              <div className="rounded-xl border border-info/40 bg-info-container/25 p-3 flex flex-col gap-2">
                <div className="text-xs font-semibold text-info flex items-center gap-1.5">
                  <Info className="h-4 w-4 shrink-0" />
                  Detected Duplicate / Same-Package Groups ({duplicateGroups.length})
                </div>
                <div className="flex flex-col gap-1.5">
                  {duplicateGroups.map((g) => (
                    <div
                      key={g.key}
                      className="rounded-lg bg-surface-low/80 px-3 py-2 flex items-center justify-between gap-2 flex-wrap text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-mono-code font-semibold text-ink-primary">{g.label}</span>
                        <div className="text-[11px] text-ink-secondary truncate">
                          {g.projectNames.join(' • ')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (g.projectIds.length >= 2) {
                            setLeftId(g.projectIds[0]);
                            setRightId(g.projectIds[1]);
                          }
                        }}
                        className="rea-press px-2.5 py-1 rounded-lg bg-primary-container text-on-primary-container text-[11px] font-semibold hover:opacity-90 cursor-pointer"
                      >
                        Compare Pair
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Selectors */}
            <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-3 items-end">
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-semibold text-ink-secondary">Baseline (A)</span>
                <select
                  value={leftId}
                  onChange={(e) => setLeftId(e.target.value)}
                  className="h-10 rounded-xl border border-outline-variant bg-surface px-3 text-xs text-ink-primary focus:outline-none focus:border-primary"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({formatByteSize(p.fileMetadata.byteSize)})
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                onClick={handleSwap}
                aria-label="Swap baseline and candidate APKs"
                className="rea-btn h-10 px-3 rounded-xl border border-outline-variant bg-surface-container text-ink-primary flex items-center justify-center gap-1.5 text-xs font-medium hover:bg-surface-high cursor-pointer"
              >
                <ArrowLeftRight className="h-4 w-4 text-primary" />
                <span className="md:hidden">Swap A &amp; B</span>
              </button>

              <label className="flex flex-col gap-1 text-xs">
                <span className="font-semibold text-ink-secondary">Candidate (B)</span>
                <select
                  value={rightId}
                  onChange={(e) => setRightId(e.target.value)}
                  className="h-10 rounded-xl border border-outline-variant bg-surface px-3 text-xs text-ink-primary focus:outline-none focus:border-primary"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({formatByteSize(p.fileMetadata.byteSize)})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {leftId === rightId ? (
              <div className="rounded-xl border border-caution/40 bg-caution-container/25 p-3 text-xs text-caution flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                Select two different projects to compare.
              </div>
            ) : loading ? (
              <div className="py-12 flex justify-center">
                <LoadingIndicator caption="Computing byte-level and semantic diff…" />
              </div>
            ) : report && badge ? (
              <>
                {/* Identity Banner */}
                <div className="rea-surface-card rea-enter rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <StatusChip
                      label={badge.label}
                      tone={badge.tone}
                      icon={report.identity === 'EXACT_BYTE_DUPLICATE' ? <CheckCircle2 className="h-3.5 w-3.5" /> : undefined}
                    />
                    <span className="text-xs font-mono-code tabular-nums text-ink-secondary">
                      Size Δ {formatDeltaBytes(report.byteLevel.byteDelta)} • {report.byteLevel.changedFileCount} changed entries
                    </span>
                  </div>
                  <p className="text-[11px] text-ink-secondary">
                    Different SHA-256 hashes do not indicate malware or tampering. Normal updates, rebuilds, and re-signing change byte hashes.
                  </p>
                </div>

                {/* Tabs */}
                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  <FilterChip selected={tab === 'OVERVIEW'} onClick={() => setTab('OVERVIEW')} label="Overview" />
                  <FilterChip selected={tab === 'PERMISSIONS'} onClick={() => setTab('PERMISSIONS')} label={`Permissions (+${report.permissions.added.length}/-${report.permissions.removed.length})`} />
                  <FilterChip selected={tab === 'COMPONENTS'} onClick={() => setTab('COMPONENTS')} label={`Components (${report.components.changes.length})`} />
                  <FilterChip selected={tab === 'DEX_NATIVE'} onClick={() => setTab('DEX_NATIVE')} label="DEX & Native" />
                  <FilterChip selected={tab === 'RESOURCES'} onClick={() => setTab('RESOURCES')} label="Resources & Assets" />
                  <FilterChip selected={tab === 'FILES'} onClick={() => setTab('FILES')} label={`Changed Files (${report.byteLevel.changedFileCount})`} />
                </div>

                {tab === 'OVERVIEW' && (
                  <div key="OVERVIEW" className="rea-enter flex flex-col gap-3">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {/* Byte-level Card */}
                      <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2 text-xs">
                        <SectionHeader title="Byte-Level Differences" icon={<FileDiff className="h-4 w-4" />} />
                        <DiffRow label="SHA-256 Match" value={report.byteLevel.sha256Match === null ? 'Unknown' : report.byteLevel.sha256Match ? 'IDENTICAL' : 'DIFFERENT'} />
                        <DiffRow label="Baseline SHA-256" value={report.left.sha256Hex ? `${report.left.sha256Hex.slice(0, 16)}…` : 'Unavailable'} mono />
                        <DiffRow label="Candidate SHA-256" value={report.right.sha256Hex ? `${report.right.sha256Hex.slice(0, 16)}…` : 'Unavailable'} mono />
                        <DiffRow label="Archive Size" value={`${formatByteSize(report.left.byteSize)} → ${formatByteSize(report.right.byteSize)} (${formatDeltaBytes(report.byteLevel.byteDelta)})`} mono />
                        <DiffRow label="Container" value={`${report.left.containerType} → ${report.right.containerType}`} mono />
                        <DiffRow label="Entry Counts" value={`+${report.byteLevel.addedFileCount} / -${report.byteLevel.removedFileCount} / ~${report.byteLevel.modifiedFileCount}`} mono />
                      </div>

                      {/* Semantic Card */}
                      <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2 text-xs">
                        <SectionHeader title="Semantic Differences" icon={<Info className="h-4 w-4" />} />
                        <DiffRow label="Package A" value={report.left.packageName ?? 'Unknown'} mono />
                        <DiffRow label="Package B" value={report.right.packageName ?? 'Unknown'} mono />
                        <DiffRow
                          label="Version"
                          value={`${formatVersionDisplay(report.left.versionName, report.left.versionCode)} → ${formatVersionDisplay(report.right.versionName, report.right.versionCode)}`}
                          mono
                        />
                        <DiffRow
                          label="SDK Range"
                          value={`${formatSdkRange(report.left.minSdkVersion, report.left.targetSdkVersion)} → ${formatSdkRange(report.right.minSdkVersion, report.right.targetSdkVersion)}`}
                          mono
                        />
                        <DiffRow label="DEX / Splits" value={`DEX ${report.left.dexCount}→${report.right.dexCount} • Splits ${report.left.splitCount}→${report.right.splitCount}`} mono />
                        <DiffRow
                          label="Signing Digest"
                          value={`${report.signing.digestMatch === null ? 'Unavailable' : report.signing.digestMatch ? 'MATCH (metadata)' : 'DIFFERS (metadata)'} • UNVERIFIED`}
                          mono
                        />
                      </div>
                    </div>

                    {/* Signing Caveat */}
                    <div className="rounded-xl border border-caution/40 bg-caution-container/20 p-3 flex items-start gap-2 text-xs">
                      <ShieldAlert className="h-4 w-4 text-caution shrink-0 mt-0.5" />
                      <div className="text-ink-secondary">
                        <strong className="text-ink-primary">Signing Metadata (UNVERIFIED):</strong>{' '}
                        {report.signing.note}
                      </div>
                    </div>

                    {/* Category Breakdown */}
                    <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2">
                      <SectionHeader title="Category Byte & Count Breakdown" icon={<FileDiff className="h-4 w-4" />} />
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs font-mono-code tabular-nums">
                          <thead>
                            <tr className="text-left text-[11px] text-ink-secondary border-b border-outline-variant">
                              <th className="py-1.5 pr-3">Category</th>
                              <th className="py-1.5 px-2 text-right">A</th>
                              <th className="py-1.5 px-2 text-right">B</th>
                              <th className="py-1.5 px-2 text-right">Byte Δ</th>
                              <th className="py-1.5 pl-2 text-right">+/-/~</th>
                            </tr>
                          </thead>
                          <tbody>
                            {report.categories.map((c) => (
                              <tr key={c.category} className="border-b border-outline-variant/40">
                                <td className="py-1.5 pr-3 text-ink-primary">{c.category}</td>
                                <td className="py-1.5 px-2 text-right text-ink-secondary">{c.leftCount}</td>
                                <td className="py-1.5 px-2 text-right text-ink-secondary">{c.rightCount}</td>
                                <td className="py-1.5 px-2 text-right text-ink-primary">{formatDeltaBytes(c.byteDelta)}</td>
                                <td className="py-1.5 pl-2 text-right text-ink-secondary">
                                  +{c.addedCount}/-{c.removedCount}/~{c.modifiedCount}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}

                {tab === 'PERMISSIONS' && (
                  <div key="PERMISSIONS" className="rea-surface-card rea-enter rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3 text-xs">
                    <div className="text-ink-secondary tabular-nums">
                      Unchanged permissions: <strong className="text-ink-primary">{report.permissions.unchangedCount}</strong>
                    </div>
                    <div>
                      <div className="font-semibold text-ready mb-1.5 tabular-nums">Added in B ({report.permissions.added.length})</div>
                      {report.permissions.added.length === 0 ? (
                        <p className="text-ink-secondary">None.</p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {report.permissions.added.map((p) => (
                            <StatusChip key={p} label={`+ ${p.replace('android.permission.', '')}`} tone="ready" />
                          ))}
                        </div>
                      )}
                    </div>
                    <div>
                      <div className="font-semibold text-error mb-1.5 tabular-nums">Removed from A ({report.permissions.removed.length})</div>
                      {report.permissions.removed.length === 0 ? (
                        <p className="text-ink-secondary">None.</p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {report.permissions.removed.map((p) => (
                            <StatusChip key={p} label={`- ${p.replace('android.permission.', '')}`} tone="caution" />
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {tab === 'COMPONENTS' && (
                  <div key="COMPONENTS" className="rea-surface-card rea-enter rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2 text-xs">
                    <div className="text-ink-secondary pb-1 tabular-nums">
                      Unchanged: <strong className="text-ink-primary">{report.components.unchangedCount}</strong> • Added: {report.components.addedCount} • Removed: {report.components.removedCount} • Exported changed: {report.components.exportedChangedCount}
                    </div>
                    {report.components.changes.length === 0 ? (
                      <p className="text-ink-secondary py-2">No component changes detected.</p>
                    ) : (
                      report.components.changes.map((c) => (
                        <div
                          key={c.key}
                          className="rounded-lg bg-surface-container px-3 py-2 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="font-mono-code text-ink-primary truncate">{c.name}</div>
                            <div className="text-[10px] text-ink-secondary">
                              {c.kind}
                              {c.status === 'EXPORTED_CHANGED' ? ` • exported ${String(c.leftExported)} → ${String(c.rightExported)}` : ''}
                            </div>
                          </div>
                          <StatusChip
                            label={c.status.replace(/_/g, ' ')}
                            tone={c.status === 'ADDED' ? 'ready' : c.status === 'REMOVED' ? 'caution' : 'info'}
                          />
                        </div>
                      ))
                    )}
                  </div>
                )}

                {(tab === 'DEX_NATIVE' || tab === 'RESOURCES' || tab === 'FILES') && (
                  <div key={tab} className="rea-surface-card rea-enter rounded-xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
                    {tab === 'DEX_NATIVE' && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                        <div className="rounded-lg bg-surface-container p-2.5">
                          <div className="text-ink-secondary">DEX Units</div>
                          <div className="font-mono-code text-ink-primary">{report.left.dexCount} → {report.right.dexCount}</div>
                        </div>
                        <div className="rounded-lg bg-surface-container p-2.5">
                          <div className="text-ink-secondary">Added ABIs</div>
                          <div className="font-mono-code text-ready truncate">{report.splitsAndAbis.addedAbis.join(', ') || 'None'}</div>
                        </div>
                        <div className="rounded-lg bg-surface-container p-2.5">
                          <div className="text-ink-secondary">Removed ABIs</div>
                          <div className="font-mono-code text-caution truncate">{report.splitsAndAbis.removedAbis.join(', ') || 'None'}</div>
                        </div>
                      </div>
                    )}

                    {tab === 'FILES' && (
                      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                        {(['ALL', 'MANIFEST', 'DEX', 'RESOURCES', 'LAYOUTS', 'ASSETS', 'NATIVE_LIBS', 'SIGNING', 'OTHER'] as const).map((cat) => (
                          <FilterChip
                            key={cat}
                            selected={fileCatFilter === cat}
                            onClick={() => setFileCatFilter(cat)}
                            label={cat}
                          />
                        ))}
                      </div>
                    )}

                    {visibleFileDiffs.length === 0 ? (
                      <p className="text-xs text-ink-secondary py-2">
                        {report.left.extracted && report.right.extracted
                          ? 'No file differences in this view.'
                          : 'Extract artifacts on both projects to inspect entry-level file differences.'}
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1.5 max-h-[420px] overflow-y-auto">
                        {visibleFileDiffs.map((f) => (
                          <div
                            key={f.path}
                            className="rounded-lg bg-surface-container px-3 py-2 flex items-center justify-between gap-2 text-xs font-mono-code"
                          >
                            <div className="min-w-0">
                              <div className="text-ink-primary truncate">{f.path}</div>
                              <div className="text-[10px] text-ink-secondary">
                                {f.category} • Δ {formatDeltaBytes(f.byteDelta)}
                              </div>
                            </div>
                            <StatusChip
                              label={f.status}
                              tone={f.status === 'ADDED' ? 'ready' : f.status === 'REMOVED' ? 'caution' : 'info'}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                    {report.fileDiffsTruncated && (
                      <p className="text-[11px] text-ink-secondary">
                        Showing first {report.fileDiffs.length} changed entries.
                      </p>
                    )}
                  </div>
                )}

                {/* Caveats Footer */}
                <div className="rounded-xl border border-outline-variant bg-surface-container/60 p-3 flex flex-col gap-1 text-[11px] text-ink-secondary">
                  {report.caveats.map((c, idx) => (
                    <div key={idx}>• {c}</div>
                  ))}
                </div>
              </>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function DiffRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-outline-variant/40 py-1">
      <span className="text-ink-secondary shrink-0">{label}</span>
      <span className={`text-ink-primary text-right truncate ${mono ? 'font-mono-code tabular-nums' : ''}`}>{value}</span>
    </div>
  );
}

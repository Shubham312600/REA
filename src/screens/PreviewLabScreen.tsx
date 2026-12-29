import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Layers,
  ShieldCheck,
  Smartphone,
  XCircle,
} from 'lucide-react';
import type { DecompilerProjectData, ExtractionReport } from '../core/models';
import { localStore } from '../core/storage';
import { derivePreviewCapabilities } from '../core/providers';
import { detectPackerStubIndicators, discoverPreviewScreens } from '../engines/previewEngine';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  LoadingIndicator,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

export function PreviewLabScreen({ projectId }: { projectId: string }) {
  const { projects, goBack, navigate, nativeHandshake, pluginHealth } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [loading, setLoading] = useState(true);
  const [extraction, setExtraction] = useState<ExtractionReport | null>(null);
  const [decompilerData, setDecompilerData] = useState<DecompilerProjectData | null>(null);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      localStore.getExtractionReport(projectId),
      localStore.getDecompilerData(projectId),
    ])
      .then(([ext, dec]) => {
        setExtraction(ext ?? null);
        setDecompilerData(dec ?? null);
      })
      .finally(() => setLoading(false));
  }, [projectId]);

  const screens = useMemo(
    () => discoverPreviewScreens(extraction, decompilerData),
    [extraction, decompilerData],
  );

  const hasManifest = Boolean(extraction?.manifestOverview);
  const layoutCount =
    decompilerData?.xmlDocuments.filter((d) => d.type === 'layout' || d.path.startsWith('res/layout')).length ?? 0;
  const resourceCount = decompilerData?.resources.length ?? 0;
  const classCount = decompilerData?.classes.length ?? 0;
  const reconstructedReady = hasManifest && layoutCount > 0;

  const previewCapabilities = useMemo(
    () => derivePreviewCapabilities(nativeHandshake, pluginHealth),
    [nativeHandshake, pluginHealth],
  );
  const packerAssessment = useMemo(
    () => detectPackerStubIndicators(decompilerData, extraction),
    [decompilerData, extraction],
  );
  const isNativeAndroid = previewCapabilities.hostRuntime === 'android-native';
  const readyPluginCount = previewCapabilities.verifiedPluginsReady;
  const totalPluginCount = previewCapabilities.verifiedPluginsTotal;
  const installerReady = previewCapabilities.canInstallApk;

  if (loading) {
    return (
      <div className="min-h-full flex flex-col">
        <SubScreenTopBar title="Preview Lab" onBack={goBack} />
        <div className="flex-1 flex items-center justify-center">
          <LoadingIndicator caption="Evaluating preview readiness…" />
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="min-h-full flex flex-col">
        <SubScreenTopBar title="Preview Lab" onBack={goBack} />
        <div className="p-6">
          <EmptyState
            icon={<Layers className="h-7 w-7" />}
            title="Project Not Found"
            body="Select an imported APK project before opening Preview Lab."
          />
        </div>
      </div>
    );
  }

  const arscTruncated =
    resourceCount >= 25000 ||
    (decompilerData?.job.warnings ?? []).some((w) => w.includes('ARSC_TRUNCATED'));

  const warnings: string[] = [];
  if (!extraction) {
    warnings.push('Extraction has not run yet. Run extraction on Project Detail to inspect manifest, layouts, and resources.');
  }
  if (project.containerType !== 'APK') {
    warnings.push(`Split container detected (${project.containerType}, ${project.splitCount} splits). Verify matching base and config splits before native install.`);
  }
  if (extraction && resourceCount === 0) {
    warnings.push('No decoded resources.arsc entries yet. Run or re-run Decompiler to decode resources for preview.');
  }
  if (arscTruncated) {
    warnings.push('resources.arsc exceeded the 25,000-entry browser decode cap; remaining entries are omitted from static preview.');
  }
  if (decompilerData && layoutCount === 0) {
    if (packerAssessment.suspectedPacker) {
      const familyTag = packerAssessment.family ? `${packerAssessment.family} ` : '';
      warnings.push(
        `Possible ${familyTag}packer/stub detected (${packerAssessment.confidence} confidence: ${packerAssessment.indicators.join(', ')}). ${packerAssessment.remediation}`,
      );
    } else {
      warnings.push('No decoded XML layouts found. This APK may use Jetpack Compose or runtime-generated UI.');
    }
  }
  if (isNativeAndroid && readyPluginCount < totalPluginCount && previewCapabilities.limitations.length > 0) {
    warnings.push(previewCapabilities.limitations[previewCapabilities.limitations.length - 1]);
  }

  return (
    <div className="min-h-full flex flex-col">
      <SubScreenTopBar
        title="Preview Lab"
        subtitle={project.name}
        onBack={goBack}
      />

      <div className="rea-enter w-full max-w-[1040px] mx-auto px-4 py-4 flex flex-col gap-4 pb-10">
        {/* Project Identity */}
        <section className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-base font-bold text-ink-primary truncate">{project.name}</h2>
            <p className="text-xs font-mono-code text-ink-secondary truncate tabular-nums">
              {extraction?.manifestOverview?.packageName ?? project.packageNameHint ?? 'Package pending extraction'}
              {' • '}
              {project.containerType}
              {project.splitCount > 0 ? ` (${project.splitCount} splits)` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <StatusChip
              label={
                isNativeAndroid
                  ? `Android Host (${readyPluginCount}/${totalPluginCount} plugins)`
                  : previewCapabilities.hostLabel
              }
              tone={isNativeAndroid ? 'info' : 'caution'}
            />
          </div>
        </section>

        {/* Analysis Readiness Grid */}
        <section className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
          <h3 className="text-xs font-semibold text-ink-primary">Analysis Readiness</h3>
          <div className="rea-stagger grid grid-cols-2 sm:grid-cols-4 gap-2">
            <ReadinessTile label="Manifest" ready={hasManifest} detail={hasManifest ? 'Decoded' : 'Pending'} />
            <ReadinessTile label="Layouts" ready={layoutCount > 0} detail={`${layoutCount} XML`} />
            <ReadinessTile label="Resources" ready={resourceCount > 0} detail={`${resourceCount} ARSC`} />
            <ReadinessTile label="Code Refs" ready={classCount > 0} detail={`${classCount} classes`} />
          </div>
        </section>

        {/* Dual Mode Cards (Spec §4.1) */}
        <section className="rea-stagger grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Card 1: Reconstructed Interactive Preview */}
          <div className="rea-surface-card rea-card-hover rounded-2xl border border-outline-variant bg-surface-low p-5 flex flex-col justify-between gap-4">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-primary">
                  <Layers className="h-5 w-5" />
                  <h3 className="font-display text-base font-bold text-ink-primary">Reconstructed Preview</h3>
                </div>
                <StatusChip
                  label={reconstructedReady ? 'STATIC READY' : 'NEEDS DECOMPILE'}
                  tone={reconstructedReady ? 'ready' : 'caution'}
                />
              </div>
              <p className="text-xs text-ink-secondary leading-relaxed">
                Explore screens built from decoded APK resources. Some controls and navigation are simulated.
              </p>
              <ul className="text-[11px] font-mono-code text-ink-secondary flex flex-col gap-1 pt-1 tabular-nums">
                <li>• Discovered screens: {screens.length}</li>
                <li>• Runs target APK code: NO (static IR renderer)</li>
                <li>• Safe local simulation with Reset</li>
              </ul>
            </div>
            <button
              type="button"
              onClick={() => navigate({ name: 'preview', projectId })}
              className="rea-btn rea-btn-primary h-11 px-4 rounded-xl bg-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Open Reconstructed Preview <ArrowRight className="h-4 w-4" />
            </button>
          </div>

          {/* Card 2: Actual Android Execution */}
          <div className="rea-surface-card rea-card-hover rounded-2xl border border-outline-variant bg-surface-low p-5 flex flex-col justify-between gap-4">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-ink-primary">
                  <Smartphone className="h-5 w-5 text-info" />
                  <h3 className="font-display text-base font-bold text-ink-primary">Run on Android</h3>
                </div>
                <StatusChip
                  label={
                    installerReady
                      ? 'NATIVE CHECK'
                      : isNativeAndroid
                        ? 'SETUP NEEDED'
                        : 'UNAVAILABLE'
                  }
                  tone={installerReady ? 'info' : 'caution'}
                />
              </div>
              <p className="text-xs text-ink-secondary leading-relaxed">
                Install and launch the original APK using Android. Requires native Android support and user approval.
              </p>
              <ul className="text-[11px] font-mono-code text-ink-secondary flex flex-col gap-1 pt-1">
                <li>• Host: {previewCapabilities.hostLabel} ({previewCapabilities.hostStatusBadge})</li>
                <li>• Runs target APK code: YES (after OS approval)</li>
                <li>• Never fakes install or launch success</li>
              </ul>
            </div>
            <button
              type="button"
              onClick={() => navigate({ name: 'actual_preview', projectId })}
              className="rea-btn h-11 px-4 rounded-xl border border-outline-variant bg-surface-container text-ink-primary text-xs font-semibold flex items-center justify-center gap-2 hover:bg-surface-high cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Open Actual Execution <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </section>

        {/* Strict Separation Notice */}
        <section className="rounded-xl border border-info/40 bg-info-container/40 p-3.5 flex items-start gap-2.5 text-xs text-ink-primary">
          <ShieldCheck className="h-4 w-4 text-info shrink-0 mt-0.5" />
          <p>
            <strong>Strict mode separation:</strong> Reconstructed Preview renders static IR inside REA and never executes untrusted APK code. Run on Android uses Android&apos;s consent-first <span className="font-mono-code">PackageInstaller</span> outside REA&apos;s WebView.
          </p>
        </section>

        {/* Honest Warnings */}
        {warnings.length > 0 && (
          <section className="rounded-xl border border-caution/40 bg-caution-container/25 p-4 flex flex-col gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-caution">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              Warnings &amp; Prerequisites ({warnings.length})
            </div>
            <ul className="text-xs text-ink-primary flex flex-col gap-1.5">
              {warnings.map((w, i) => (
                <li key={i} className="leading-snug">• {w}</li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function ReadinessTile({ label, ready, detail }: { label: string; ready: boolean; detail: string }) {
  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container px-3 py-2 flex items-center justify-between gap-2">
      <div className="min-w-0">
        <div className="text-[11px] font-semibold text-ink-primary truncate">{label}</div>
        <div className="text-[10px] font-mono-code text-ink-secondary truncate tabular-nums">{detail}</div>
      </div>
      {ready ? (
        <CheckCircle2 className="h-4 w-4 text-ready shrink-0" />
      ) : (
        <XCircle className="h-4 w-4 text-caution shrink-0" />
      )}
    </div>
  );
}

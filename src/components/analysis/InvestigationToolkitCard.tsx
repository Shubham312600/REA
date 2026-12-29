import React, { useMemo, useState } from 'react';
import { Download, Layers, Search } from 'lucide-react';
import type { DecompilerProjectData, ExtractionReport, InspectorProject } from '../../core/models';
import { downloadTextFile } from '../../core/format';
import { APP_BUILD_INFO } from '../../core/security';
import {
  SMART_INVESTIGATION_TEMPLATES,
  UNIFIED_SEARCH_SCOPES,
  buildReproducibleBundlePreview,
  exportReproducibleBundleJson,
  searchUnifiedProject,
  type UnifiedSearchDocument,
  type UnifiedSearchScope,
} from '../../features/analysis/investigationWorkspace';
import { buildProjectIntelligenceGraph } from '../../features/analysis/projectIntelligenceGraph';

export function InvestigationToolkitCard({
  project,
  extraction,
  decompilerData,
}: {
  project: InspectorProject | null;
  extraction: ExtractionReport | null;
  decompilerData: DecompilerProjectData | null;
}) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'ALL' | UnifiedSearchScope>('ALL');
  const [exactMatch, setExactMatch] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(SMART_INVESTIGATION_TEMPLATES[0].id);

  const searchDocs = useMemo<UnifiedSearchDocument[]>(() => {
    const docs: UnifiedSearchDocument[] = [];
    if (project) {
      docs.push({
        id: `manifest:${project.id}`,
        scope: 'manifest',
        title: `${project.name} (${project.packageNameHint || 'unknown'})`,
        content: `package=${project.packageNameHint ?? ''} version=${project.versionName ?? ''} sha256=${project.fileMetadata.sha256Hex ?? ''}`,
        location: 'AndroidManifest.xml',
      });
    }
    if (extraction) {
      for (const perm of extraction.manifestOverview?.permissions ?? []) {
        docs.push({
          id: `perm:${perm}`,
          scope: 'permissions',
          title: perm,
          content: perm,
          location: 'AndroidManifest.xml',
        });
      }
      for (const entry of (extraction.artifacts ?? []).slice(0, 120)) {
        docs.push({
          id: `res:${entry.archivePath}`,
          scope: 'resources',
          title: entry.archivePath,
          content: entry.category,
          location: entry.archivePath,
        });
      }
    }
    if (decompilerData) {
      for (const cls of (decompilerData.classes ?? []).slice(0, 120)) {
        docs.push({
          id: `cls:${cls.classId}`,
          scope: 'symbols',
          title: cls.effectiveDisplayName,
          content: `${cls.simpleName} ${cls.packageName}`,
          location: `${cls.dexFileName}:${cls.effectiveDisplayName}`,
        });
      }
    }
    return docs;
  }, [project, extraction, decompilerData]);

  const searchResults = useMemo(
    () =>
      searchUnifiedProject(searchDocs, query, {
        scopes: scope === 'ALL' ? undefined : [scope],
        exactMatch,
        caseSensitive,
        limit: 20,
      }),
    [searchDocs, query, scope, exactMatch, caseSensitive],
  );

  const graphSummary = useMemo(() => {
    const g = buildProjectIntelligenceGraph({
      projectId: project?.id ?? 'unknown',
      packageName: project?.packageNameHint || project?.name || 'unknown.app',
      permissions: (extraction?.manifestOverview?.permissions ?? []).map((name) => ({
        name,
        sourceLocation: 'AndroidManifest.xml',
      })),
      classes: (decompilerData?.classes ?? []).slice(0, 80).map((c) => ({
        name: c.effectiveDisplayName,
        sourceLocation: `${c.dexFileName}:${c.effectiveDisplayName}`,
      })),
      resources: (extraction?.artifacts ?? []).slice(0, 60).map((e) => ({
        path: e.archivePath,
        kind: e.category,
      })),
    });
    return {
      nodes: g.nodes.length,
      extractedEdges: g.extractedEdgeCount,
      inferredEdges: g.inferredEdgeCount,
    };
  }, [project, extraction, decompilerData]);

  const bundlePreview = useMemo(
    () =>
      buildReproducibleBundlePreview({
        apkFileName: project?.fileMetadata.displayName ?? 'unknown.apk',
        apkSha256: project?.fileMetadata.sha256Hex ?? 'unavailable',
        packageName: project?.packageNameHint ?? 'unknown.app',
        appVersion: `${APP_BUILD_INFO.versionName} (${APP_BUILD_INFO.versionCode})`,
        toolVersions: {
          rea: APP_BUILD_INFO.versionName,
          intelligenceGraph: '1.0.0',
        },
        analysisConfig: {
          nodeCount: graphSummary.nodes,
          extractedEdges: graphSummary.extractedEdges,
          inferredEdges: graphSummary.inferredEdges,
        },
        findings: [],
        logs: [],
        reproductionSteps: [
          'Import the source APK matching the recorded SHA-256.',
          'Run extraction and inspect manifest/decompiler artifacts.',
        ],
      }),
    [project, graphSummary],
  );

  const activeTemplate =
    SMART_INVESTIGATION_TEMPLATES.find((t) => t.id === selectedTemplateId) ??
    SMART_INVESTIGATION_TEMPLATES[0];

  return (
    <section
      aria-label="Investigation toolkit"
      className="rea-surface-card rea-enter rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-display text-sm font-semibold text-ink-primary flex items-center gap-1.5">
            <Layers className="h-4 w-4 text-primary" />
            Project Intelligence, Search & Templates
          </h3>
          <p className="text-xs text-ink-secondary tabular-nums">
            Graph: {graphSummary.nodes} nodes · {graphSummary.extractedEdges} extracted · {graphSummary.inferredEdges} inferred edges
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            downloadTextFile(
              `rea_investigation_bundle_${project?.packageNameHint || 'project'}.json`,
              exportReproducibleBundleJson(bundlePreview),
              'application/json',
            )
          }
          className="rea-press h-9 px-3 rounded-xl border border-outline-variant bg-surface text-xs font-medium text-ink-primary hover:bg-surface-container flex items-center gap-1.5 cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" />
          Export Bundle ({bundlePreview.includedSections.length} sections)
        </button>
      </div>

      {/* Unified search */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search manifest, permissions, resources, symbols..."
              aria-label="Unified project search"
              className="w-full h-8 pl-8 pr-2.5 rounded-lg border border-outline-variant bg-surface text-xs text-ink-primary focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <select
            aria-label="Search scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as 'ALL' | UnifiedSearchScope)}
            className="h-8 px-2 rounded-lg border border-outline-variant bg-surface text-xs text-ink-primary"
          >
            <option value="ALL">All scopes</option>
            {UNIFIED_SEARCH_SCOPES.map((s) => (
              <option key={s} value={s}>
                {s.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
          <label className="text-[11px] text-ink-secondary flex items-center gap-1">
            <input type="checkbox" checked={exactMatch} onChange={(e) => setExactMatch(e.target.checked)} />
            Exact
          </label>
          <label className="text-[11px] text-ink-secondary flex items-center gap-1">
            <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} />
            Case
          </label>
        </div>

        {query.trim() && (
          <div className="rea-enter rounded-xl border border-outline-variant/70 bg-surface p-2.5 text-xs flex flex-col gap-1.5 max-h-40 overflow-y-auto">
            {searchResults.length === 0 ? (
              <span className="text-ink-secondary">No matches in indexed project artifacts.</span>
            ) : (
              searchResults.map((r) => (
                <div key={r.id} className="flex flex-col gap-0.5 border-b border-outline-variant/40 pb-1 last:border-b-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono-code font-medium text-ink-primary truncate">{r.title}</span>
                    <span className="text-[10px] font-mono-code text-ink-secondary shrink-0">{r.scope}</span>
                  </div>
                  <span className="text-[11px] text-ink-secondary truncate">{r.location}</span>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Investigation templates */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <label htmlFor="investigation-template-select" className="text-xs font-medium text-ink-primary">
            Smart Investigation Template
          </label>
          <select
            id="investigation-template-select"
            value={selectedTemplateId}
            onChange={(e) => setSelectedTemplateId(e.target.value)}
            className="h-8 px-2 rounded-lg border border-outline-variant bg-surface text-xs text-ink-primary"
          >
            {SMART_INVESTIGATION_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
        </div>
        <div className="rounded-lg border border-outline-variant/70 bg-surface p-3 text-xs flex flex-col gap-1.5">
          <p className="text-ink-primary font-medium">{activeTemplate.description}</p>
          <ol className="list-decimal list-inside text-ink-secondary space-y-0.5">
            {activeTemplate.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="text-[11px] text-ink-secondary">
            {activeTemplate.disclaimer} Bundle export excludes credentials and private keys ({bundlePreview.excludedItemCount} excluded).
          </p>
        </div>
      </div>
    </section>
  );
}

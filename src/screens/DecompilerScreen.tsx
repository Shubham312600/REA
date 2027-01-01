import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Copy,
  FileUp,
  Layers,
  Play,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type {
  DecompiledClassRecord,
  DecompilerProjectData,
  ExtractionReport,
  MappingFileRecord,
} from '../core/models';
import { sha256HexString } from '../core/security';
import { localStore } from '../core/storage';
import { parseProguardMapping } from '../engines/decompilerEngine';
import { normalizeLegacySmaliDescriptors } from '../engines/editorEngine';
import { runDecompilationWithWorker } from '../engines/decompilerWorkerClient';
import { createNativeApkBuildBridge } from '../features/apkBuild/nativeApkBuildBridge';
import { hydrateMoreBaksmaliClasses } from '../features/apkBuild/mobileDecompileRouter';
import { tokenizeCodeLine } from '../engines/explorerEngine';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  FilterChip,
  LoadingIndicator,
  SearchBar,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';
import { SegmentedControl } from '../ui/primitives';

type DecompilerTab = 'STATUS' | 'CODE' | 'RESOURCES' | 'MAPPINGS';

export function DecompilerScreen({ projectId }: { projectId: string }) {
  const { projects, settings, goBack, recordJob, recordActivity, showSnackbar } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [tab, setTab] = useState<DecompilerTab>('STATUS');
  const [loading, setLoading] = useState(true);
  const [extraction, setExtraction] = useState<ExtractionReport | null>(null);
  const [data, setData] = useState<DecompilerProjectData | null>(null);
  const [mappings, setMappings] = useState<MappingFileRecord[]>([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ percent: 0, detail: '' });

  const [selectedClassId, setSelectedClassId] = useState<string | null>(null);
  const [codeFormat, setCodeFormat] = useState<'JAVA' | 'SMALI'>('JAVA');
  const [classSearch, setClassSearch] = useState('');
  const [visibleClassCount, setVisibleClassCount] = useState(150);
  const [inClassFind, setInClassFind] = useState('');
  const [resSearch, setResSearch] = useState('');
  const [loadingMoreDex, setLoadingMoreDex] = useState<string | null>(null);
  const mappingInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setVisibleClassCount(150);
  }, [classSearch, projectId]);

  useEffect(() => {
    setLoading(true);
    setMappings(localStore.getMappings(projectId));
    Promise.all([
      localStore.getExtractionReport(projectId),
      localStore.getDecompilerData(projectId),
    ])
      .then(([ext, dec]) => {
        setExtraction(ext ?? null);
        setData(dec ?? null);
        if (dec && dec.classes.length > 0) {
          setSelectedClassId(dec.classes[0].classId);
        }
      })
      .finally(() => setLoading(false));
  }, [projectId]);

  const activeMapping = mappings.find((m) => m.isActive) ?? null;

  const handleRun = async (forceRerun: boolean) => {
    if (!project || !extraction) return;
    setRunning(true);
    setProgress({ percent: 5, detail: 'Preparing decompiler pipeline…' });
    const result = await runDecompilationWithWorker(
      project,
      extraction,
      activeMapping,
      settings.securityLimits,
      forceRerun,
      (percent, detail) => setProgress({ percent, detail }),
      {
        nativeBuildBridge: createNativeApkBuildBridge(),
        autoEscalateNativeBaksmali: true,
      },
    );
    setData(result);
    if (result.classes.length > 0) setSelectedClassId(result.classes[0].classId);
    setRunning(false);
    recordJob({
      jobId: result.job.jobId,
      projectId: project.id,
      projectName: project.name,
      sessionType: 'STATIC_ANALYSIS',
      jobType: 'DEX_DECOMPILE',
      stateKind: 'SUCCEEDED',
      completedAtEpochMs: Date.now(),
      createdAtEpochMs: Date.now(),
      updatedAtEpochMs: Date.now(),
    });
    recordActivity(
      'Decompilation Completed',
      `${result.job.decompiledClassCount} classes and ${result.job.decodedResourceCount} resources decoded.`,
    );
    showSnackbar(result.job.cacheHit ? 'Loaded cached decompiler output.' : 'Decompilation finished.');
  };

  const handleImportMapping = async (file: File) => {
    const rawText = await file.text();
    const parsed = parseProguardMapping(rawText);
    const hash = await sha256HexString(rawText);
    const rec: MappingFileRecord = {
      id: `map_${Date.now().toString(36)}`,
      projectId,
      fileName: file.name,
      sha256Hex: hash,
      classMappingsCount: parsed.classCount,
      memberMappingsCount: parsed.memberCount,
      uploadedAtEpochMs: Date.now(),
      isActive: false,
      rawText,
    };
    const next = [rec, ...mappings];
    setMappings(next);
    localStore.saveMappings(projectId, next);
    showSnackbar(`Imported ${parsed.classCount} class mappings.`);
  };

  const toggleMappingActive = (id: string) => {
    const next = mappings.map((m) => ({
      ...m,
      isActive: m.id === id ? !m.isActive : false,
    }));
    setMappings(next);
    localStore.saveMappings(projectId, next);
    showSnackbar('Active mapping updated. Re-run decompiler to apply.');
  };

  const deleteMapping = (id: string) => {
    const next = mappings.filter((m) => m.id !== id);
    setMappings(next);
    localStore.saveMappings(projectId, next);
  };

  const pendingBaksmaliPages = useMemo(
    () => (data?.nativeBaksmaliPages ?? []).filter((p) => p.hasMore),
    [data],
  );

  const handleLoadMoreBaksmali = async (
    page: NonNullable<DecompilerProjectData['nativeBaksmaliPages']>[number],
  ) => {
    if (!data || loadingMoreDex) return;
    setLoadingMoreDex(page.dexFileName);
    try {
      const res = await hydrateMoreBaksmaliClasses({
        projectId,
        snapshotId: page.snapshotId,
        outputDirRelativePath: page.outputDirRelativePath,
        offset: page.nextOffset,
        nativeBridge: createNativeApkBuildBridge(),
      });
      if (!res.ok) {
        showSnackbar(res.error ?? `Failed to load more baksmali (${res.code ?? 'UNKNOWN'}).`);
        return;
      }
      const nextClasses = data.classes.map((cls) => {
        const fullSmali = res.smaliByDescriptor[cls.descriptor];
        if (!fullSmali) return cls;
        const cleanedWarnings = cls.warnings.filter(
          (w) => !/UNSUPPORTED_OPCODE|truncated/i.test(w),
        );
        if (!cleanedWarnings.some((w) => w.startsWith('NATIVE_BAKSMALI_HYDRATED:'))) {
          cleanedWarnings.push('NATIVE_BAKSMALI_HYDRATED: Full Smali loaded from on-device Google baksmali.');
        }
        return {
          ...cls,
          smaliCode: fullSmali,
          warnings: cleanedWarnings,
        };
      });
      const nextPages = (data.nativeBaksmaliPages ?? []).map((p) =>
        p.dexFileName === page.dexFileName && p.outputDirRelativePath === page.outputDirRelativePath
          ? {
              ...p,
              hydratedCount: Math.min(res.totalDiscovered, p.hydratedCount + res.loadedCount),
              totalDiscovered: res.totalDiscovered,
              nextOffset: res.nextOffset,
              hasMore: res.hasMore,
            }
          : p,
      );
      const nextData: DecompilerProjectData = {
        ...data,
        classes: nextClasses,
        nativeBaksmaliPages: nextPages,
      };
      setData(nextData);
      await localStore.saveDecompilerData(projectId, nextData);
      showSnackbar(`Loaded ${res.loadedCount} more baksmali class(es) from device.`);
    } finally {
      setLoadingMoreDex(null);
    }
  };

  const filteredClasses = useMemo(() => {
    if (!data) return [];
    const q = classSearch.trim().toLowerCase();
    return q
      ? data.classes.filter(
          (c) =>
            c.effectiveDisplayName.toLowerCase().includes(q) ||
            c.descriptor.toLowerCase().includes(q),
        )
      : data.classes;
  }, [data, classSearch]);

  const selectedClass: DecompiledClassRecord | null =
    data?.classes.find((c) => c.classId === selectedClassId) ?? null;

  const filteredResources = useMemo(() => {
    if (!data) return [];
    const q = resSearch.trim().toLowerCase();
    return q
      ? data.resources.filter(
          (r) =>
            r.name.toLowerCase().includes(q) ||
            r.type.toLowerCase().includes(q) ||
            r.value.toLowerCase().includes(q) ||
            r.resourceIdHex.toLowerCase().includes(q),
        )
      : data.resources;
  }, [data, resSearch]);

  const activeCode = selectedClass
    ? codeFormat === 'JAVA'
      ? selectedClass.javaLikeCode
      : normalizeLegacySmaliDescriptors(selectedClass.smaliCode)
    : '';
  const codeLines = activeCode.split('\n');

  const syntaxColor = (kind: string) => {
    switch (kind) {
      case 'keyword': return 'var(--syntax-keyword)';
      case 'type': return 'var(--syntax-type)';
      case 'string': return 'var(--syntax-string)';
      case 'number': return 'var(--syntax-number)';
      case 'comment': return 'var(--syntax-comment)';
      case 'annotation': return 'var(--syntax-annotation)';
      case 'opcode': return 'var(--syntax-opcode)';
      case 'register': return 'var(--syntax-register)';
      default: return 'var(--ink-primary)';
    }
  };

  if (loading) {
    return (
      <div className="min-h-full flex flex-col">
        <SubScreenTopBar title="Decompiler Engine" onBack={goBack} />
        <div className="flex-1 flex items-center justify-center"><LoadingIndicator /></div>
      </div>
    );
  }

  return (
    <div className="min-h-full flex flex-col">
      <input
        ref={mappingInputRef}
        type="file"
        accept=".txt,.map"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) handleImportMapping(f);
        }}
      />

      <SubScreenTopBar
        title="Decompiler Engine"
        subtitle={project?.name}
        onBack={goBack}
      />

      <div className="rea-enter w-full max-w-[1160px] mx-auto px-4 py-3 flex flex-col gap-3 pb-10">
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <FilterChip selected={tab === 'STATUS'} onClick={() => setTab('STATUS')} label="Status" />
          <FilterChip selected={tab === 'CODE'} onClick={() => setTab('CODE')} label={`Code Viewer (${data?.classes.length ?? 0})`} />
          <FilterChip selected={tab === 'RESOURCES'} onClick={() => setTab('RESOURCES')} label={`Resources (${data?.resources.length ?? 0})`} />
          <FilterChip selected={tab === 'MAPPINGS'} onClick={() => setTab('MAPPINGS')} label={`Mappings (${mappings.length})`} />
        </div>

        {!extraction ? (
          <EmptyState
            icon={<Layers className="h-7 w-7" />}
            title="Extraction Required First"
            body="Extract this APK on the Project Detail screen before running the decompiler engine."
          />
        ) : tab === 'STATUS' ? (
          <div className="rea-enter flex flex-col gap-3">
            <div className="rea-surface-card rounded-xl border border-caution/45 bg-caution-container/40 p-3 flex items-start gap-2.5">
              <AlertTriangle className="h-4.5 w-4.5 text-caution shrink-0 mt-0.5" />
              <div className="text-xs">
                <div className="font-semibold text-ink-primary">
                  Reconstructed / Decompiled Output — Not Original Source
                </div>
                <p className="text-ink-secondary mt-0.5">
                  Java-like output is reconstructed statically from Dalvik bytecode. Verify exact instruction behavior in Smali.
                </p>
              </div>
            </div>

            <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-display text-base font-semibold text-ink-primary">
                  Built-In Pure TypeScript DEX Provider v1.0.0
                </span>
                {data && (
                  <div className="flex items-center gap-2">
                    {data.job.cacheHit && <StatusChip label="Cached Output" tone="info" />}
                    <StatusChip
                      label={data.job.warnings.length === 0 ? 'All Classes Succeeded' : 'Partial / Warnings'}
                      tone={data.job.warnings.length === 0 ? 'ready' : 'caution'}
                      dot
                    />
                  </div>
                )}
              </div>

              {running ? (
                <div className="flex flex-col gap-2">
                  <div className="flex justify-between text-xs">
                    <span className="text-ink-primary">{progress.detail}</span>
                    <span className="font-mono-code text-primary tabular-nums">{progress.percent}%</span>
                  </div>
                  <div className="h-2 rounded-full bg-surface-container overflow-hidden">
                    <div className="h-full bg-primary transition-all duration-200" style={{ width: `${progress.percent}%` }} />
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => handleRun(false)}
                    className="rea-btn rea-btn-primary h-11 px-5 rounded-xl bg-primary text-on-primary text-xs font-semibold flex items-center gap-2 cursor-pointer"
                  >
                    <Play className="h-4 w-4" /> Run Decompiler
                  </button>
                  {data && (
                    <button
                      type="button"
                      onClick={() => handleRun(true)}
                      className="rea-btn h-11 px-5 rounded-xl bg-primary-container text-on-primary-container text-xs font-semibold flex items-center gap-2 border border-primary/20 cursor-pointer"
                    >
                      <RefreshCw className="h-4 w-4" /> Re-run Decompiler
                    </button>
                  )}
                </div>
              )}

              {data && (
                <div className="rea-stagger grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
                  <StatBox label="DEX Units" value={data.job.totalDexCount} />
                  <StatBox label="Classes" value={data.job.decompiledClassCount} />
                  <StatBox label="Methods" value={data.job.totalMethodCount} />
                  <StatBox label="ARSC Resources" value={data.job.decodedResourceCount} />
                </div>
              )}
            </div>

            {data && data.dexVersions.length > 0 && (
              <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-4 flex flex-col gap-2">
                <h3 className="text-sm font-semibold text-ink-primary">DEX Units</h3>
                {data.dexVersions.map((dv) => (
                  <div
                    key={dv.dexFileName}
                    className="rounded-xl border border-outline-variant/60 bg-surface-container p-2.5 flex flex-col gap-1 text-xs font-mono-code tabular-nums"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-ink-primary">{dv.dexFileName} (DEX v{dv.version})</span>
                      <span className="text-ink-secondary">
                        {dv.classCount} cls • {dv.methodCount} mtd • {dv.stringCount} str
                      </span>
                    </div>
                    {dv.warnings.length > 0 && (
                      <div className="text-[11px] text-caution">
                        {dv.warnings.length} diagnostic{dv.warnings.length === 1 ? '' : 's'} recorded
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {data && data.job.warnings.length > 0 && (
              <div className="rea-surface-card rounded-2xl border border-caution/40 bg-caution-container/25 p-4 flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-sm font-semibold text-caution">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  Parser &amp; Opcode Diagnostics ({data.job.warnings.length})
                </div>
                <ul className="flex flex-col gap-1 text-xs font-mono-code text-ink-primary max-h-56 overflow-y-auto">
                  {data.job.warnings.slice(0, 40).map((w, idx) => (
                    <li key={idx} className="rounded bg-surface-low/80 px-2.5 py-1.5 break-words">
                      {w}
                    </li>
                  ))}
                  {data.job.warnings.length > 40 && (
                    <li className="text-[11px] text-ink-secondary px-2">
                      …and {data.job.warnings.length - 40} additional diagnostic(s).
                    </li>
                  )}
                </ul>
              </div>
            )}
          </div>
        ) : tab === 'CODE' ? (
          !data || data.classes.length === 0 ? (
            <EmptyState
              icon={<Code2 className="h-7 w-7" />}
              title="No Decompiled Classes Yet"
              body="Run the decompiler from the Status tab to inspect reconstructed Java-like source and Smali."
            />
          ) : (
            <div className="rea-enter flex flex-col gap-3">
              {pendingBaksmaliPages.length > 0 && (
                <div className="rea-surface-card rounded-xl border border-primary/35 bg-primary-container/20 p-3 flex items-center justify-between gap-2 flex-wrap">
                  {pendingBaksmaliPages.map((page) => {
                    const remaining = Math.max(0, page.totalDiscovered - page.nextOffset);
                    const isBusy = loadingMoreDex === page.dexFileName;
                    return (
                      <div key={`${page.dexFileName}:${page.outputDirRelativePath}`} className="w-full flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-xs text-ink-primary font-mono-code tabular-nums">
                          {page.dexFileName}: {page.hydratedCount} of {page.totalDiscovered} baksmali files hydrated
                        </span>
                        <button
                          type="button"
                          disabled={Boolean(loadingMoreDex)}
                          onClick={() => handleLoadMoreBaksmali(page)}
                          className="rea-press h-8 px-3 rounded-lg bg-primary text-on-primary text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                        >
                          {isBusy ? 'Loading…' : `Load more (${remaining} remaining)`}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-3">
              <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-2.5 flex flex-col gap-2 max-h-[680px]">
                <SearchBar value={classSearch} onChange={setClassSearch} placeholder="Filter classes…" />
                <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1 pr-1">
                  {filteredClasses.slice(0, visibleClassCount).map((cls) => (
                    <button
                      key={cls.classId}
                      type="button"
                      onClick={() => setSelectedClassId(cls.classId)}
                      className={`w-full shrink-0 text-left rounded-lg rea-press px-2.5 py-2 text-xs font-mono-code cursor-pointer transition-colors ${
                        cls.classId === selectedClassId
                          ? 'bg-primary-container text-on-primary-container border border-primary/25'
                          : 'text-ink-secondary hover:bg-surface-container hover:text-ink-primary'
                      }`}
                    >
                      <span className="block truncate font-medium leading-snug">{cls.simpleName}</span>
                      <span className="block text-[10px] opacity-75 truncate leading-snug">{cls.packageName || '(default)'}</span>
                    </button>
                  ))}
                  {filteredClasses.length > visibleClassCount && (
                    <button
                      type="button"
                      onClick={() => setVisibleClassCount((prev) => prev + 200)}
                      className="rea-press w-full shrink-0 rounded-lg border border-outline-variant bg-surface-container px-2.5 py-2 text-[11px] font-semibold text-primary hover:bg-surface-high cursor-pointer"
                    >
                      Show more ({filteredClasses.length - visibleClassCount} remaining)
                    </button>
                  )}
                </div>
              </div>

              <div className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low flex flex-col overflow-hidden min-h-[480px] max-h-[680px]">
                <div className="p-2.5 border-b border-outline-variant flex items-center justify-between gap-2 flex-wrap">
                  <SegmentedControl
                    ariaLabel="Decompiled output format"
                    value={codeFormat}
                    onChange={setCodeFormat}
                    options={[
                      { value: 'JAVA', label: 'Java-like' },
                      { value: 'SMALI', label: 'Smali' },
                    ]}
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={inClassFind}
                      onChange={(e) => setInClassFind(e.target.value)}
                      placeholder="Find in class…"
                      className="h-9 rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(activeCode);
                        showSnackbar('Copied decompiled code to clipboard.');
                      }}
                      className="rea-press h-9 px-3 rounded-lg border border-outline-variant bg-surface-container text-xs font-medium text-ink-primary flex items-center gap-1.5 hover:bg-surface-high cursor-pointer"
                    >
                      <Copy className="h-3.5 w-3.5" /> Copy
                    </button>
                  </div>
                </div>
                {selectedClass && selectedClass.warnings.length > 0 && (
                  <div className="px-3 py-2 border-b border-caution/35 bg-caution-container/25 flex items-start gap-2 text-[11px] text-caution">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <strong>Class diagnostics ({selectedClass.warnings.length}):</strong>{' '}
                      <span className="font-mono-code text-ink-primary break-words">
                        {selectedClass.warnings.slice(0, 3).join(' • ')}
                      </span>
                    </div>
                  </div>
                )}
                <div className="flex-1 overflow-auto p-3 font-mono-code text-xs leading-5 bg-canvas">
                  {codeLines.map((line, i) => {
                    const hit = inClassFind && line.toLowerCase().includes(inClassFind.toLowerCase());
                    return (
                      <div
                        key={i}
                        className="flex whitespace-pre"
                        style={hit ? { backgroundColor: 'var(--syntax-search-bg)' } : undefined}
                      >
                        <span className="w-10 pr-3 text-right select-none text-ink-secondary/60 shrink-0">
                          {selectedClass?.hasLineNumbers || codeFormat === 'SMALI' ? i + 1 : '·'}
                        </span>
                        <span>
                          {tokenizeCodeLine(line, codeFormat === 'JAVA' ? 'java' : 'smali').map((tok, ti) => (
                            <span key={ti} style={{ color: syntaxColor(tok.kind) }}>
                              {tok.text}
                            </span>
                          ))}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
              </div>
            </div>
          )
        ) : tab === 'RESOURCES' ? (
          <div className="rea-enter flex flex-col gap-3">
            <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-container p-3 text-xs text-ink-secondary">
              Decoded strictly from resources.arsc and res/**/*.xml. Arbitrary assets/ files remain separate and are never misclassified as Android resources.
            </div>
            <SearchBar value={resSearch} onChange={setResSearch} placeholder="Filter by @type, name, hex ID, or value…" />
            {filteredResources.length === 0 ? (
              <EmptyState
                icon={<Layers className="h-7 w-7" />}
                title={data && data.resources.length === 0 ? 'No Decoded Resources Found' : 'No Matching Resources'}
                body={
                  data && data.resources.length === 0
                    ? (data.job.warnings.find((w) => w.includes('ARSC')) ??
                      'resources.arsc may have been skipped before this update or uses an unsupported chunk encoding. Re-extract the APK and re-run decompilation to decode resources.')
                    : 'Clear or adjust your resource filter.'
                }
              />
            ) : (
              <div className="flex flex-col gap-1.5">
                {filteredResources.slice(0, 200).map((r, i) => (
                  <div
                    key={`${r.resourceIdHex}-${i}`}
                    className="rea-surface-card rounded-xl border border-outline-variant bg-surface-low px-3 py-2 flex items-center justify-between gap-3 text-xs font-mono-code"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="text-primary">@{r.type}/{r.name}</span>
                      <span className="text-ink-secondary ml-2">{r.resourceIdHex} ({r.qualifier})</span>
                    </div>
                    <span className="text-ink-primary truncate max-w-[45%]">{r.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="rea-enter flex flex-col gap-3">
            <div className="rea-surface-card rounded-xl border border-outline-variant bg-surface-container p-3 text-xs text-ink-secondary">
              Mapping files are stored per project and applied ONLY when explicitly enabled. Changing active mapping creates a separate cache key without altering extracted DEX files.
            </div>
            <button
              type="button"
              onClick={() => mappingInputRef.current?.click()}
              className="rea-btn rea-btn-primary h-11 px-4 rounded-xl bg-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-2 self-start cursor-pointer"
            >
              <FileUp className="h-4 w-4" /> Import R8 / ProGuard Mapping
            </button>
            {mappings.map((m) => (
              <div
                key={m.id}
                className="rea-surface-card rounded-2xl border border-outline-variant bg-surface-low p-3.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-ink-primary truncate">{m.fileName}</div>
                  <div className="text-xs font-mono-code text-ink-secondary tabular-nums">
                    {m.classMappingsCount} classes • {m.memberMappingsCount} members • {m.sha256Hex.slice(0, 12)}…
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => toggleMappingActive(m.id)}
                    className={`rea-press px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 cursor-pointer border ${
                      m.isActive
                        ? 'bg-ready-container text-ready border-ready/30'
                        : 'bg-surface-container text-ink-secondary border-outline-variant hover:text-ink-primary'
                    }`}
                  >
                    {m.isActive && <CheckCircle2 className="h-3.5 w-3.5" />}
                    {m.isActive ? 'Active' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteMapping(m.id)}
                    className="rea-press p-2 rounded-lg text-error hover:bg-error-container/40 cursor-pointer"
                    aria-label="Delete mapping"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatBox({ label, value }: { label: string; value: number }) {
  return (
    <div className="rea-surface-card rounded-xl border border-outline-variant/60 bg-surface-container p-3">
      <div className="font-mono-code text-lg font-bold text-ink-primary tabular-nums">{value}</div>
      <div className="text-[11px] text-ink-secondary">{label}</div>
    </div>
  );
}

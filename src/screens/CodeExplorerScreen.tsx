import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  FileCode2,
  FileEdit,
  Folder,
  GitBranch,
  Layers,
  RefreshCw,
  Search,
  WrapText,
} from 'lucide-react';
import type {
  DecompilerProjectData,
  ExplorerDocumentFormat,
  ExplorerProjectState,
  SearchMatchMode,
  SearchScope,
} from '../core/models';
import { localStore } from '../core/storage';
import {
  buildPackageTree,
  buildSearchIndex,
  checkSearchIndexConsistency,
  executeIndexedSearch,
  rebuildSearchIndex,
  tokenizeCodeLine,
  type PackageTreeNode,
  type SearchIndexConsistencyReport,
} from '../engines/explorerEngine';
import { useAppState } from '../state/AppStateContext';
import {
  EmptyState,
  FilterChip,
  LoadingIndicator,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';

const ALL_SCOPES: SearchScope[] = [
  'CLASS_PACKAGE',
  'METHOD_DESCRIPTOR',
  'FIELD_NAME',
  'STRING_CONSTANT',
  'RESOURCE_NAME_VALUE',
  'MANIFEST_COMPONENT',
  'DECOMPILED_TEXT',
  'SMALI_TEXT',
];

export function CodeExplorerScreen({
  projectId,
  initialDocumentId,
  initialMethodId,
}: {
  projectId: string;
  initialDocumentId?: string;
  initialMethodId?: string;
}) {
  const { projects, goBack, navigate, showSnackbar } = useAppState();
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<DecompilerProjectData | null>(null);
  const [prefs, setPrefs] = useState<ExplorerProjectState>(() => localStore.getExplorerState(projectId));
  const [leftTab, setLeftTab] = useState<'TREE' | 'FILES' | 'BOOKMARKS' | 'RECENTS' | 'SEARCH'>('TREE');
  const [expandedPkgs, setExpandedPkgs] = useState<Set<string>>(new Set());
  const [dexFilter, setDexFilter] = useState<string | null>(null);

  const [activeDocId, setActiveDocId] = useState<string | null>(initialDocumentId ?? null);
  const [format, setFormat] = useState<ExplorerDocumentFormat>(prefs.preferredFormat);
  const [inDocFind, setInDocFind] = useState('');

  // Search pane state
  const [query, setQuery] = useState('');
  const [matchMode, setMatchMode] = useState<SearchMatchMode>('SUBSTRING');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [activeScopes, setActiveScopes] = useState<Set<SearchScope>>(new Set());
  const [indexRev, setIndexRev] = useState(0);
  const [indexReport, setIndexReport] = useState<SearchIndexConsistencyReport | null>(null);

  useEffect(() => {
    setLoading(true);
    localStore
      .getDecompilerData(projectId)
      .then((dec) => {
        setData(dec ?? null);
        if (dec) {
          const initial =
            initialDocumentId ||
            prefs.lastDocumentId ||
            (dec.classes[0] ? `class:${dec.classes[0].classId}` : dec.xmlDocuments[0] ? `xml:${dec.xmlDocuments[0].path}` : null);
          setActiveDocId(initial);
        }
      })
      .finally(() => setLoading(false));
  }, [projectId, initialDocumentId]);

  const updatePrefs = (patch: Partial<ExplorerProjectState>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      localStore.saveExplorerState(projectId, next);
      return next;
    });
  };

  const dexNames = useMemo(
    () => (data ? Array.from(new Set(data.classes.map((c) => c.dexFileName))).sort() : []),
    [data],
  );

  const tree = useMemo(
    () => (data ? buildPackageTree(data.classes, dexFilter) : []),
    [data, dexFilter],
  );

  const searchIndex = useMemo(() => {
    if (!data) return [];
    return indexRev >= 0 ? buildSearchIndex(data) : [];
  }, [data, indexRev]);

  const searchOutcome = useMemo(
    () => executeIndexedSearch(searchIndex, query, activeScopes, matchMode, caseSensitive, dexFilter),
    [searchIndex, query, activeScopes, matchMode, caseSensitive, dexFilter],
  );

  const handleCheckIndex = () => {
    if (!data) return;
    const report = checkSearchIndexConsistency(searchIndex, data);
    setIndexReport(report);
    showSnackbar(report.healthy ? `Search index healthy (${report.entryCount} entries).` : `Search index has ${report.issues.length} issue(s).`);
  };

  const handleRebuildIndex = () => {
    if (!data) return;
    const { report } = rebuildSearchIndex(data);
    setIndexRev((r) => r + 1);
    setIndexReport(report);
    showSnackbar(`Rebuilt search index (${report.entryCount} entries).`);
  };

  const openDocument = (docId: string, label: string, fmt: ExplorerDocumentFormat) => {
    setActiveDocId(docId);
    setFormat(fmt);
    const nextRecents = [
      { id: `${docId}_${Date.now()}`, projectId, documentId: docId, label, format: fmt, openedAtEpochMs: Date.now() },
      ...prefs.recents.filter((r) => r.documentId !== docId),
    ].slice(0, 30);
    updatePrefs({ lastDocumentId: docId, preferredFormat: fmt, recents: nextRecents });
  };

  const activeDoc = useMemo(() => {
    if (!data || !activeDocId) return null;
    if (activeDocId.startsWith('class:')) {
      const cid = activeDocId.slice(6);
      const cls = data.classes.find((c) => c.classId === cid);
      if (!cls) return null;
      const isSmali = format === 'SMALI';
      const targetMethod = initialMethodId
        ? cls.methods.find((m) => m.stableId === initialMethodId)
        : undefined;
      return {
        title: cls.effectiveDisplayName,
        subtitle: `${cls.dexFileName} • ${cls.descriptor}`,
        text: isSmali ? cls.smaliCode : cls.javaLikeCode,
        mode: (isSmali ? 'smali' : 'java') as 'java' | 'smali' | 'xml',
        isLayout: false,
        hasLines: isSmali || cls.hasLineNumbers,
        docFormat: format,
        highlightLine: targetMethod ? (isSmali ? targetMethod.smaliLine : targetMethod.javaLine) : null,
      };
    }
    if (activeDocId.startsWith('xml:')) {
      const path = activeDocId.slice(4);
      const xml = data.xmlDocuments.find((x) => x.path === path);
      if (!xml) return null;
      return {
        title: path,
        subtitle: xml.type === 'layout' ? 'Decoded Layout XML' : 'Decoded XML',
        text: xml.content,
        mode: 'xml' as const,
        isLayout: xml.type === 'layout',
        hasLines: true,
        docFormat: 'DECODED_XML' as ExplorerDocumentFormat,
        highlightLine: null as number | null,
      };
    }
    if (activeDocId === 'resources:arsc') {
      const text = data.resources
        .map((r) => `${r.resourceIdHex}  @${r.type}/${r.name}  [${r.qualifier}]  =  ${r.value}`)
        .join('\n');
      return {
        title: 'resources.arsc',
        subtitle: `${data.resources.length} decoded entries`,
        text: text || '(no decoded entries)',
        mode: 'java' as const,
        isLayout: false,
        hasLines: false,
        docFormat: 'RESOURCE_TABLE' as ExplorerDocumentFormat,
        highlightLine: null as number | null,
      };
    }
    return null;
  }, [data, activeDocId, format, initialMethodId]);

  const isBookmarked = activeDocId
    ? prefs.bookmarks.some((b) => b.documentId === activeDocId)
    : false;

  const toggleBookmark = () => {
    if (!activeDocId || !activeDoc) return;
    if (isBookmarked) {
      updatePrefs({ bookmarks: prefs.bookmarks.filter((b) => b.documentId !== activeDocId) });
      showSnackbar('Removed from project bookmarks.');
    } else {
      updatePrefs({
        bookmarks: [
          {
            id: `bm_${Date.now()}`,
            projectId,
            documentId: activeDocId,
            label: activeDoc.title,
            format: activeDoc.docFormat,
            createdAtEpochMs: Date.now(),
          },
          ...prefs.bookmarks,
        ],
      });
      showSnackbar('Added to project bookmarks.');
    }
  };

  const renderTree = (nodes: PackageTreeNode[], depth = 0) =>
    nodes.map((node) => {
      if (node.isPackage) {
        const expanded = expandedPkgs.has(node.fullPackage);
        return (
          <div key={node.id}>
            <button
              type="button"
              onClick={() =>
                setExpandedPkgs((prev) => {
                  const next = new Set(prev);
                  if (next.has(node.fullPackage)) next.delete(node.fullPackage);
                  else next.add(node.fullPackage);
                  return next;
                })
              }
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              className="w-full py-1.5 pr-2 text-left text-xs font-mono-code text-ink-primary hover:bg-surface-container rounded-md flex items-center gap-1.5"
            >
              {expanded ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
              <Folder className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="truncate">{node.name}</span>
            </button>
            {expanded && renderTree(node.children, depth + 1)}
          </div>
        );
      }
      const docId = `class:${node.classRecord!.classId}`;
      return (
        <button
          key={node.id}
          type="button"
          onClick={() => openDocument(docId, node.name, format === 'SMALI' ? 'SMALI' : 'JAVA_LIKE_RECONSTRUCTED')}
          style={{ paddingLeft: `${20 + depth * 12}px` }}
          className={`w-full py-1.5 pr-2 text-left text-xs font-mono-code rounded-md flex items-center gap-1.5 truncate ${
            activeDocId === docId
              ? 'bg-primary-container text-on-primary-container'
              : 'text-ink-secondary hover:bg-surface-container hover:text-ink-primary'
          }`}
        >
          <FileCode2 className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{node.name}</span>
        </button>
      );
    });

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
        <SubScreenTopBar title="Code Explorer" onBack={goBack} />
        <div className="flex-1 flex items-center justify-center"><LoadingIndicator /></div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-full flex flex-col">
        <SubScreenTopBar title="Code Explorer" subtitle={project?.name} onBack={goBack} />
        <div className="flex-1 flex items-center justify-center p-4">
          <EmptyState
            icon={<Code2 className="h-7 w-7" />}
            title="Decompilation Needed for Code Tree"
            body="Extract and decompile this APK first to browse DEX packages, Java-like code, Smali, and decoded resources."
            action={
              <button
                type="button"
                onClick={() => navigate({ name: 'decompiler', projectId })}
                className="w-full h-11 rounded-xl bg-primary text-on-primary text-xs font-semibold"
              >
                Open Decompiler
              </button>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col overflow-hidden">
      <SubScreenTopBar
        title="Code Explorer"
        subtitle={project?.name}
        onBack={goBack}
        actions={
          activeDoc?.isLayout && activeDocId ? (
            <button
              type="button"
              onClick={() => navigate({ name: 'preview', projectId, documentId: activeDocId.slice(4) })}
              className="h-9 px-3 rounded-lg bg-primary-container text-on-primary-container text-xs font-semibold flex items-center gap-1.5"
            >
              <Layers className="h-3.5 w-3.5" /> Preview Layout
            </button>
          ) : undefined
        }
      />

      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[310px_1fr] overflow-hidden">
        {/* Left Navigation & Search Pane */}
        <div className="border-r border-outline-variant bg-surface-low flex flex-col min-h-0 overflow-hidden">
          <div className="flex items-center gap-1 p-2 border-b border-outline-variant overflow-x-auto">
            {(['TREE', 'FILES', 'SEARCH', 'BOOKMARKS', 'RECENTS'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setLeftTab(t)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium whitespace-nowrap ${
                  leftTab === t
                    ? 'bg-primary-container text-on-primary-container'
                    : 'text-ink-secondary hover:bg-surface-container'
                }`}
              >
                {t === 'TREE' ? 'Packages' : t === 'FILES' ? 'Resources' : t === 'SEARCH' ? 'Search' : t === 'BOOKMARKS' ? 'Bookmarks' : 'Recents'}
              </button>
            ))}
          </div>

          {leftTab === 'TREE' && (
            <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1">
              {dexNames.length > 1 && (
                <div className="flex items-center gap-1 pb-2 overflow-x-auto">
                  <FilterChip selected={dexFilter === null} onClick={() => setDexFilter(null)} label="All DEX" />
                  {dexNames.map((d) => (
                    <FilterChip key={d} selected={dexFilter === d} onClick={() => setDexFilter(d)} label={d} />
                  ))}
                </div>
              )}
              {renderTree(tree)}
            </div>
          )}

          {leftTab === 'FILES' && (
            <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1">
              <button
                type="button"
                onClick={() => openDocument('resources:arsc', 'resources.arsc', 'RESOURCE_TABLE')}
                className={`w-full text-left px-2.5 py-2 rounded-lg text-xs font-mono-code ${
                  activeDocId === 'resources:arsc'
                    ? 'bg-primary-container text-on-primary-container'
                    : 'text-ink-primary hover:bg-surface-container'
                }`}
              >
                resources.arsc ({data.resources.length})
              </button>
              {data.xmlDocuments.map((x) => (
                <button
                  key={x.path}
                  type="button"
                  onClick={() => openDocument(`xml:${x.path}`, x.path, 'DECODED_XML')}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-mono-code truncate ${
                    activeDocId === `xml:${x.path}`
                      ? 'bg-primary-container text-on-primary-container'
                      : 'text-ink-secondary hover:bg-surface-container hover:text-ink-primary'
                  }`}
                >
                  {x.path}
                </button>
              ))}
            </div>
          )}

          {leftTab === 'SEARCH' && (
            <div className="flex-1 min-h-0 flex flex-col p-2 gap-2 overflow-hidden">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search symbols, strings, code…"
                  className="w-full h-9 rounded-lg border border-outline-variant bg-surface pl-8 pr-2 text-xs text-ink-primary focus:outline-none focus:border-primary"
                />
              </div>
              <div className="flex items-center gap-1 flex-wrap">
                {(['SUBSTRING', 'PREFIX', 'EXACT', 'REGEX'] as SearchMatchMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMatchMode(m)}
                    className={`px-2 py-1 rounded text-[10px] font-mono-code ${
                      matchMode === m ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container text-ink-secondary'
                    }`}
                  >
                    {m}
                  </button>
                ))}
                <button
                  type="button"
                  aria-label="Toggle case sensitivity"
                  aria-pressed={caseSensitive}
                  onClick={() => setCaseSensitive((v) => !v)}
                  className={`px-2 py-1 rounded text-[10px] font-mono-code ${
                    caseSensitive ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container text-ink-secondary'
                  }`}
                >
                  Aa
                </button>
              </div>
              <div className="flex items-center gap-1 overflow-x-auto pb-1">
                {ALL_SCOPES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() =>
                      setActiveScopes((prev) => {
                        const next = new Set(prev);
                        if (next.has(s)) next.delete(s);
                        else next.add(s);
                        return next;
                      })
                    }
                    className={`px-2 py-0.5 rounded text-[10px] whitespace-nowrap ${
                      activeScopes.has(s)
                        ? 'bg-primary text-on-primary'
                        : 'bg-surface-container text-ink-secondary'
                    }`}
                  >
                    {s.replace(/_/g, ' ')}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-1.5 rounded-lg bg-surface-container px-2 py-1.5">
                <div className="text-[10px] font-mono-code text-ink-secondary truncate flex items-center gap-1">
                  {indexReport ? (
                    indexReport.healthy ? (
                      <CheckCircle2 className="h-3 w-3 text-ready shrink-0" />
                    ) : (
                      <AlertTriangle className="h-3 w-3 text-caution shrink-0" />
                    )
                  ) : null}
                  <span className="truncate">
                    {indexReport
                      ? indexReport.healthy
                        ? `Healthy • ${indexReport.entryCount}`
                        : `${indexReport.issues.length} issue(s)`
                      : `${searchIndex.length} indexed`}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={handleCheckIndex}
                    className="px-1.5 py-0.5 rounded bg-surface-low text-[10px] font-medium text-ink-primary hover:bg-surface-high"
                  >
                    Check
                  </button>
                  <button
                    type="button"
                    onClick={handleRebuildIndex}
                    aria-label="Rebuild search index"
                    className="px-1.5 py-0.5 rounded bg-surface-low text-[10px] font-medium text-primary hover:bg-surface-high flex items-center gap-0.5"
                  >
                    <RefreshCw className="h-2.5 w-2.5" /> Rebuild
                  </button>
                </div>
              </div>
              {indexReport && !indexReport.healthy && (
                <div className="text-[10px] font-mono-code text-caution bg-caution-container/25 rounded px-2 py-1">
                  {indexReport.issues.map((iss) => iss.detail).join(' ')}
                </div>
              )}
              {searchOutcome.error && (
                <div className="text-[11px] text-error font-mono-code">{searchOutcome.error}</div>
              )}
              {query.trim().length > 0 && !searchOutcome.error && (
                <div className="flex items-center justify-between text-[10px] font-mono-code text-ink-secondary">
                  <span>
                    {searchOutcome.truncated
                      ? `Showing ${searchOutcome.results.length} of ${searchOutcome.totalMatched} (truncated)`
                      : `${searchOutcome.totalMatched} match${searchOutcome.totalMatched === 1 ? '' : 'es'}`}
                  </span>
                  <span>{searchIndex.length} indexed</span>
                </div>
              )}
              <div className="flex-1 overflow-y-auto flex flex-col gap-1">
                {searchOutcome.results.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => openDocument(r.documentId, r.title, r.documentFormat)}
                    className="text-left rounded-lg bg-surface-container hover:bg-surface-high p-2 flex flex-col gap-0.5"
                  >
                    <div className="text-[11px] font-mono-code text-ink-primary truncate">{r.title}</div>
                    <div className="text-[10px] text-ink-secondary truncate">{r.snippet}</div>
                  </button>
                ))}
                {query && searchOutcome.results.length === 0 && !searchOutcome.error && (
                  <p className="text-xs text-ink-secondary text-center py-4">No matching artifacts.</p>
                )}
              </div>
            </div>
          )}

          {leftTab === 'BOOKMARKS' && (
            <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1.5">
              {prefs.bookmarks.length === 0 ? (
                <p className="text-xs text-ink-secondary text-center py-6">No bookmarks yet.</p>
              ) : (
                prefs.bookmarks.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => openDocument(b.documentId, b.label, b.format)}
                    className="text-left rounded-lg bg-surface-container p-2 text-xs font-mono-code text-ink-primary hover:bg-surface-high flex items-center gap-2"
                  >
                    <Bookmark className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="truncate">{b.label}</span>
                  </button>
                ))
              )}
            </div>
          )}

          {leftTab === 'RECENTS' && (
            <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1.5">
              {prefs.recents.length === 0 ? (
                <p className="text-xs text-ink-secondary text-center py-6">No recent history yet.</p>
              ) : (
                prefs.recents.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => openDocument(r.documentId, r.label, r.format)}
                    className="text-left rounded-lg bg-surface-container p-2 text-xs font-mono-code text-ink-primary hover:bg-surface-high flex items-center gap-2"
                  >
                    <Clock className="h-3.5 w-3.5 text-ink-secondary shrink-0" />
                    <span className="truncate">{r.label}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Center Code Viewer */}
        <div className="flex flex-col min-h-0 overflow-hidden bg-canvas">
          {!activeDoc ? (
            <div className="flex-1 flex items-center justify-center p-6 text-sm text-ink-secondary">
              Select a class, manifest, XML, or resource file from the explorer pane.
            </div>
          ) : (
            <>
              <div className="px-3 py-2 border-b border-outline-variant bg-surface-low flex items-center justify-between gap-2 flex-wrap shrink-0">
                <div className="min-w-0">
                  <div className="text-xs font-mono-code font-semibold text-ink-primary truncate">{activeDoc.title}</div>
                  <div className="text-[10px] font-mono-code text-ink-secondary truncate">{activeDoc.subtitle}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  {activeDocId?.startsWith('class:') && (
                    <>
                      <FilterChip
                        selected={format === 'JAVA_LIKE_RECONSTRUCTED'}
                        onClick={() => setFormat('JAVA_LIKE_RECONSTRUCTED')}
                        label="Java-like"
                      />
                      <FilterChip
                        selected={format === 'SMALI'}
                        onClick={() => setFormat('SMALI')}
                        label="Smali"
                      />
                    </>
                  )}
                  {!activeDoc.hasLines && <StatusChip label="No source lines" tone="secondary" />}
                  <input
                    type="text"
                    value={inDocFind}
                    onChange={(e) => setInDocFind(e.target.value)}
                    placeholder="Find…"
                    className="h-8 w-28 rounded-lg border border-outline-variant bg-surface px-2 text-xs text-ink-primary focus:outline-none focus:border-primary"
                  />
                  <button
                    type="button"
                    onClick={() => updatePrefs({ wordWrap: !prefs.wordWrap })}
                    aria-label="Toggle word wrap"
                    title="Toggle word wrap"
                    className={`h-8 w-8 rounded-lg flex items-center justify-center ${
                      prefs.wordWrap ? 'bg-primary-container text-on-primary-container' : 'hover:bg-surface-container text-ink-secondary'
                    }`}
                  >
                    <WrapText className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={toggleBookmark}
                    aria-label={isBookmarked ? 'Remove bookmark' : 'Add bookmark'}
                    aria-pressed={isBookmarked}
                    title="Toggle bookmark"
                    className={`h-8 w-8 rounded-lg flex items-center justify-center ${
                      isBookmarked ? 'bg-primary-container text-primary' : 'hover:bg-surface-container text-ink-secondary'
                    }`}
                  >
                    <Bookmark className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      navigate({
                        name: 'call_graph',
                        projectId,
                        initialLayer: 'STATIC',
                        initialSymbolId: initialMethodId,
                      })
                    }
                    title="Open Call Graph & Timeline"
                    className="h-8 w-8 rounded-lg flex items-center justify-center hover:bg-surface-container text-primary"
                  >
                    <GitBranch className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      let initialArtifactId: string | undefined;
                      if (activeDocId?.startsWith('xml:')) {
                        initialArtifactId = activeDocId;
                      } else if (activeDocId?.startsWith('class:')) {
                        const cid = activeDocId.slice(6);
                        initialArtifactId = format === 'SMALI' ? `smali:${cid}` : `java:${cid}`;
                      } else if (activeDocId === 'resources:arsc') {
                        initialArtifactId = 'ro:resources.arsc';
                      }
                      navigate({ name: 'editor', projectId, initialArtifactId });
                    }}
                    title="Open in Code Editor"
                    className="h-8 w-8 rounded-lg flex items-center justify-center hover:bg-surface-container text-ready"
                  >
                    <FileEdit className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(activeDoc.text);
                      showSnackbar('Copied to clipboard.');
                    }}
                    title="Copy document"
                    className="h-8 w-8 rounded-lg flex items-center justify-center hover:bg-surface-container text-ink-secondary"
                  >
                    <Copy className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div
                className="flex-1 overflow-auto p-3 font-mono-code leading-5"
                style={{ fontSize: `${prefs.fontSizePx}px` }}
              >
                {activeDoc.text.split('\n').map((line, idx) => {
                  const hit = inDocFind && line.toLowerCase().includes(inDocFind.toLowerCase());
                  const isTargetMethodLine = activeDoc.highlightLine === idx + 1;
                  return (
                    <div
                      key={idx}
                      ref={isTargetMethodLine ? (el) => el?.scrollIntoView({ block: 'center' }) : undefined}
                      className={`flex ${prefs.wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'} ${
                        isTargetMethodLine ? 'ring-1 ring-primary/50 rounded-sm' : ''
                      }`}
                      style={
                        hit || isTargetMethodLine
                          ? { backgroundColor: 'var(--syntax-search-bg)' }
                          : undefined
                      }
                    >
                      {prefs.showGutter && (
                        <span className="w-10 pr-3 text-right select-none text-ink-secondary/60 shrink-0">
                          {activeDoc.hasLines ? idx + 1 : '—'}
                        </span>
                      )}
                      <span>
                        {tokenizeCodeLine(line, activeDoc.mode).map((tok, ti) => (
                          <span key={ti} style={{ color: syntaxColor(tok.kind) }}>
                            {tok.text}
                          </span>
                        ))}
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

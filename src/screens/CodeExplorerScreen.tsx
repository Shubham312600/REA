import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { SegmentedControl } from '../ui/primitives';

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
  const [xmlFilter, setXmlFilter] = useState('');
  const [arscFilter, setArscFilter] = useState('');
  const [arscPage, setArscPage] = useState(0);
  const ARSC_PAGE_SIZE = 250;
  const [mobilePane, setMobilePane] = useState<'BROWSE' | 'VIEW'>(initialDocumentId ? 'VIEW' : 'BROWSE');

  // Search pane state
  const [query, setQuery] = useState('');
  const [matchMode, setMatchMode] = useState<SearchMatchMode>('SUBSTRING');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [activeScopes, setActiveScopes] = useState<Set<SearchScope>>(new Set());
  const [indexRev, setIndexRev] = useState(0);
  const [indexReport, setIndexReport] = useState<SearchIndexConsistencyReport | null>(null);

  const lastDocumentIdRef = useRef(prefs.lastDocumentId);
  useEffect(() => {
    lastDocumentIdRef.current = prefs.lastDocumentId;
  }, [prefs.lastDocumentId]);

  useEffect(() => {
    setLoading(true);
    localStore
      .getDecompilerData(projectId)
      .then((dec) => {
        setData(dec ?? null);
        if (dec) {
          const initial =
            initialDocumentId ||
            lastDocumentIdRef.current ||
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
    setMobilePane('VIEW');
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
      const needle = arscFilter.trim().toLowerCase();
      const filtered = needle
        ? data.resources.filter(
            (r) =>
              r.name.toLowerCase().includes(needle) ||
              r.type.toLowerCase().includes(needle) ||
              r.value.toLowerCase().includes(needle) ||
              r.resourceIdHex.toLowerCase().includes(needle),
          )
        : data.resources;
      const totalPages = Math.max(1, Math.ceil(filtered.length / ARSC_PAGE_SIZE));
      const safePage = Math.min(arscPage, totalPages - 1);
      const start = safePage * ARSC_PAGE_SIZE;
      const slice = filtered.slice(start, start + ARSC_PAGE_SIZE);
      const text = slice
        .map((r) => `${r.resourceIdHex}  @${r.type}/${r.name}  [${r.qualifier}]  =  ${r.value}`)
        .join('\n');
      return {
        title: 'resources.arsc',
        subtitle:
          filtered.length === 0
            ? `0 matching of ${data.resources.length.toLocaleString()} decoded entries`
            : `Rows ${(start + 1).toLocaleString()}–${(start + slice.length).toLocaleString()} of ${filtered.length.toLocaleString()} (page ${safePage + 1}/${totalPages})`,
        text: text || '(no matching decoded entries)',
        mode: 'java' as const,
        isLayout: false,
        hasLines: false,
        docFormat: 'RESOURCE_TABLE' as ExplorerDocumentFormat,
        highlightLine: null as number | null,
        arscMeta: { page: safePage, totalPages, totalFiltered: filtered.length },
      };
    }
    return null;
  }, [data, activeDocId, format, initialMethodId, arscFilter, arscPage]);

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
              className="w-full shrink-0 py-1.5 pr-2 text-left text-xs font-mono-code text-ink-primary hover:bg-surface-container rounded-md flex items-center gap-1.5"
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
          className={`w-full shrink-0 py-1.5 pr-2 text-left text-xs font-mono-code rounded-md flex items-center gap-1.5 truncate ${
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
                className="rea-btn rea-btn-primary w-full h-11 rounded-xl bg-primary text-on-primary text-xs font-semibold cursor-pointer"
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
              className="rea-press h-9 px-3 rounded-lg bg-primary-container text-on-primary-container border border-primary/20 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Layers className="h-3.5 w-3.5" /> Preview Layout
            </button>
          ) : undefined
        }
      />

      {/* Mobile Pane Switcher */}
      <div className="flex lg:hidden px-3 py-2 border-b border-outline-variant bg-surface-low shrink-0">
        <SegmentedControl
          ariaLabel="Code Explorer mobile pane"
          value={mobilePane}
          onChange={setMobilePane}
          className="w-full grid grid-cols-2"
          options={[
            { value: 'BROWSE', label: 'Browse Files' },
            { value: 'VIEW', label: activeDoc ? `Code: ${activeDoc.title.split('/').pop()}` : 'Code Viewer' },
          ]}
        />
      </div>

      <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[310px_1fr] overflow-hidden">
        {/* Left Navigation & Search Pane */}
        <div
          className={`border-r border-outline-variant bg-surface-low flex-col min-h-0 overflow-hidden flex-1 lg:flex-none ${
            mobilePane === 'BROWSE' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="flex items-center gap-1 p-2 border-b border-outline-variant overflow-x-auto shrink-0">
            {(['TREE', 'FILES', 'SEARCH', 'BOOKMARKS', 'RECENTS'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setLeftTab(t)}
                className={`rea-press px-2.5 py-1.5 rounded-lg text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  leftTab === t
                    ? 'bg-primary-container text-on-primary-container border border-primary/20'
                    : 'text-ink-secondary hover:bg-surface-container hover:text-ink-primary'
                }`}
              >
                {t === 'TREE' ? 'Packages' : t === 'FILES' ? 'Resources' : t === 'SEARCH' ? 'Search' : t === 'BOOKMARKS' ? 'Bookmarks' : 'Recents'}
              </button>
            ))}
          </div>

          {leftTab === 'TREE' && (
            <div className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-1">
              {dexNames.length > 1 && (
                <div className="flex items-center gap-1 pb-2 overflow-x-auto shrink-0">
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
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="p-2 border-b border-outline-variant/60 shrink-0">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={xmlFilter}
                    onChange={(e) => setXmlFilter(e.target.value)}
                    placeholder={`Filter ${data.xmlDocuments.length} XML files…`}
                    className="w-full h-8 rounded-lg border border-outline-variant bg-surface pl-8 pr-2 text-xs text-ink-primary focus:outline-none focus:border-primary"
                  />
                </div>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
                <button
                  type="button"
                  onClick={() => openDocument('resources:arsc', 'resources.arsc', 'RESOURCE_TABLE')}
                  className={`w-full shrink-0 text-left px-2.5 py-2 rounded-lg text-xs font-mono-code ${
                    activeDocId === 'resources:arsc'
                      ? 'bg-primary-container text-on-primary-container'
                      : 'text-ink-primary hover:bg-surface-container'
                  }`}
                >
                  resources.arsc ({data.resources.length.toLocaleString()}
                  {data.resources.length >= 25000 ||
                  data.job.warnings.some((w) => w.includes('ARSC_TRUNCATED'))
                    ? '+'
                    : ''})
                </button>
                {(data.resources.length >= 25000 ||
                  data.job.warnings.some((w) => w.includes('ARSC_TRUNCATED'))) && (
                  <div className="rounded-lg border border-caution/40 bg-caution-container/60 px-2.5 py-1.5 text-[10px] text-caution">
                    Large table capped at 25,000 decoded entries in browser memory (paginated at 250 rows/page).
                  </div>
                )}
                {data.xmlDocuments
                  .filter((x) => !xmlFilter.trim() || x.path.toLowerCase().includes(xmlFilter.trim().toLowerCase()))
                  .map((x) => (
                    <button
                      key={x.path}
                      type="button"
                      onClick={() => openDocument(`xml:${x.path}`, x.path, 'DECODED_XML')}
                      className={`w-full shrink-0 text-left px-2.5 py-2 rounded-lg text-xs font-mono-code truncate block ${
                        activeDocId === `xml:${x.path}`
                          ? 'bg-primary-container text-on-primary-container'
                          : 'text-ink-secondary hover:bg-surface-container hover:text-ink-primary'
                      }`}
                    >
                      {x.path}
                    </button>
                  ))}
              </div>
            </div>
          )}

          {leftTab === 'SEARCH' && (
            <div className="rea-enter flex-1 min-h-0 flex flex-col p-2 gap-2 overflow-hidden">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-ink-secondary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search symbols, strings, code…"
                  className="w-full h-9 rounded-lg border border-outline-variant bg-surface pl-8 pr-2 text-xs text-ink-primary focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                />
              </div>
              <div className="flex items-center gap-1 flex-wrap">
                {(['SUBSTRING', 'PREFIX', 'EXACT', 'REGEX'] as SearchMatchMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMatchMode(m)}
                    className={`rea-press px-2 py-1 rounded text-[10px] font-mono-code cursor-pointer transition-colors ${
                      matchMode === m
                        ? 'bg-primary-container text-on-primary-container border border-primary/25'
                        : 'bg-surface-container text-ink-secondary hover:text-ink-primary'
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
                  className={`rea-press px-2 py-1 rounded text-[10px] font-mono-code cursor-pointer transition-colors ${
                    caseSensitive
                      ? 'bg-primary-container text-on-primary-container border border-primary/25'
                      : 'bg-surface-container text-ink-secondary hover:text-ink-primary'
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
                    className={`rea-press px-2 py-0.5 rounded text-[10px] whitespace-nowrap cursor-pointer transition-colors ${
                      activeScopes.has(s)
                        ? 'bg-primary text-on-primary'
                        : 'bg-surface-container text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {s.replace(/_/g, ' ')}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-1.5 rounded-lg border border-outline-variant/60 bg-surface-container px-2 py-1.5">
                <div className="text-[10px] font-mono-code text-ink-secondary truncate flex items-center gap-1 tabular-nums">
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
                    className="rea-press px-1.5 py-0.5 rounded bg-surface-low text-[10px] font-medium text-ink-primary hover:bg-surface-high cursor-pointer"
                  >
                    Check
                  </button>
                  <button
                    type="button"
                    onClick={handleRebuildIndex}
                    aria-label="Rebuild search index"
                    className="rea-press px-1.5 py-0.5 rounded bg-surface-low text-[10px] font-medium text-primary hover:bg-surface-high flex items-center gap-0.5 cursor-pointer"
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
              <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1">
                {searchOutcome.results.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => openDocument(r.documentId, r.title, r.documentFormat)}
                    className="w-full shrink-0 text-left rounded-lg bg-surface-container hover:bg-surface-high p-2 flex flex-col gap-0.5"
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
            <div className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-1.5">
              {prefs.bookmarks.length === 0 ? (
                <p className="text-xs text-ink-secondary text-center py-6">No bookmarks yet.</p>
              ) : (
                prefs.bookmarks.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => openDocument(b.documentId, b.label, b.format)}
                    className="w-full shrink-0 text-left rounded-lg bg-surface-container p-2 text-xs font-mono-code text-ink-primary hover:bg-surface-high flex items-center gap-2"
                  >
                    <Bookmark className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="truncate">{b.label}</span>
                  </button>
                ))
              )}
            </div>
          )}

          {leftTab === 'RECENTS' && (
            <div className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-1.5">
              {prefs.recents.length === 0 ? (
                <p className="text-xs text-ink-secondary text-center py-6">No recent history yet.</p>
              ) : (
                prefs.recents.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => openDocument(r.documentId, r.label, r.format)}
                    className="w-full shrink-0 text-left rounded-lg bg-surface-container p-2 text-xs font-mono-code text-ink-primary hover:bg-surface-high flex items-center gap-2"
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
        <div
          className={`flex-col min-h-0 overflow-hidden bg-canvas flex-1 ${
            mobilePane === 'VIEW' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {!activeDoc ? (
            <div className="flex-1 flex items-center justify-center p-6 text-sm text-ink-secondary text-center">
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
                    <SegmentedControl
                      ariaLabel="Code format"
                      value={format === 'SMALI' ? 'SMALI' : 'JAVA_LIKE_RECONSTRUCTED'}
                      onChange={setFormat}
                      options={[
                        { value: 'JAVA_LIKE_RECONSTRUCTED', label: 'Java-like' },
                        { value: 'SMALI', label: 'Smali' },
                      ]}
                    />
                  )}
                  {!activeDoc.hasLines && <StatusChip label="Decompiled (no debug lines)" tone="secondary" />}
                  <input
                    type="text"
                    value={inDocFind}
                    onChange={(e) => setInDocFind(e.target.value)}
                    placeholder="Find…"
                    className="h-8 w-28 rounded-lg border border-outline-variant bg-surface px-2 text-xs text-ink-primary focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                  />
                  <button
                    type="button"
                    onClick={() => updatePrefs({ wordWrap: !prefs.wordWrap })}
                    aria-label="Toggle word wrap"
                    title="Toggle word wrap"
                    className={`rea-press h-8 w-8 rounded-lg flex items-center justify-center cursor-pointer transition-colors ${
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
                    className={`rea-press h-8 w-8 rounded-lg flex items-center justify-center cursor-pointer transition-colors ${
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
                    className="rea-press h-8 w-8 rounded-lg flex items-center justify-center hover:bg-surface-container text-primary cursor-pointer"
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
                    className="rea-press h-8 w-8 rounded-lg flex items-center justify-center hover:bg-surface-container text-ready cursor-pointer"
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
                    className="rea-press h-8 w-8 rounded-lg flex items-center justify-center hover:bg-surface-container text-ink-secondary cursor-pointer"
                  >
                    <Copy className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {activeDocId === 'resources:arsc' && 'arscMeta' in activeDoc && activeDoc.arscMeta && (
                <div className="px-3 py-2 border-b border-outline-variant bg-surface-low flex items-center justify-between gap-2 flex-wrap shrink-0">
                  <input
                    type="text"
                    value={arscFilter}
                    onChange={(e) => {
                      setArscFilter(e.target.value);
                      setArscPage(0);
                    }}
                    placeholder="Filter resources (name, type, value, hex)…"
                    className="h-8 flex-1 min-w-[160px] max-w-xs rounded-lg border border-outline-variant bg-surface px-2.5 text-xs text-ink-primary focus:outline-none focus:border-primary"
                  />
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={activeDoc.arscMeta.page <= 0}
                      onClick={() => setArscPage((p) => Math.max(0, p - 1))}
                      className="rea-press h-8 px-2.5 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary disabled:opacity-40 cursor-pointer"
                    >
                      Prev
                    </button>
                    <span className="text-[11px] font-mono-code text-ink-secondary px-1 tabular-nums">
                      {activeDoc.arscMeta.page + 1}/{activeDoc.arscMeta.totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={activeDoc.arscMeta.page + 1 >= activeDoc.arscMeta.totalPages}
                      onClick={() => setArscPage((p) => p + 1)}
                      className="rea-press h-8 px-2.5 rounded-lg border border-outline-variant bg-surface text-xs font-medium text-ink-primary disabled:opacity-40 cursor-pointer"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}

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
                        <span
                          className={`w-9 pr-2.5 text-right select-none shrink-0 tabular-nums ${
                            activeDoc.hasLines ? 'text-ink-secondary/60' : 'text-ink-secondary/40 italic'
                          }`}
                        >
                          {idx + 1}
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

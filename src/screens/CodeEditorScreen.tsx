import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Code2,
  FileCode2,
  FileText,
  FolderTree,
  GitCompare,
  History,
  Info,
  Layers,
  Lock,
  Radio,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { useAppState } from '../state/AppStateContext';
import { localStore } from '../core/storage';
import { editorStorage } from '../core/editorStorage';
import type {
  DecodedManifestOverview,
  DecompilerProjectData,
  EditableArtifactFormat,
  EditorToPreviewChangeEvent,
  EditorValidationResult,
  WorkingCopyDraft,
  WorkingCopyRevision,
} from '../core/models';
import {
  analyzeChangeImpact,
  computeSha256Hex,
  createUndoRedoState,
  DEFAULT_MAX_EDIT_BYTES,
  detectArtifactFormat,
  formatXmlExplicitPreview,
  getArtifactEditCapability,
  normalizeLegacySmaliDescriptors,
  previewFindReplace,
  pushUndoState,
  redoState,
  type UndoRedoState,
  undoState,
  validateArtifactContent,
} from '../engines/editorEngine';
import { isProbablyTextEntry, readProjectArchiveEntries } from '../engines/apkEngine';
import { tokenizeCodeLine } from '../engines/explorerEngine';
import {
  ConfirmDialog,
  EmptyState,
  LoadingIndicator,
  StatusChip,
  SubScreenTopBar,
} from '../components/WorkstationUI';
import { DiffViewer } from '../components/DiffViewer';

interface EditorArtifactItem {
  artifactId: string;
  artifactPath: string;
  displayName: string;
  group: 'XML' | 'TEXT' | 'SMALI' | 'READ_ONLY';
  format: EditableArtifactFormat;
  originalContent: string;
  originalSha256: string;
  byteSize: number;
}

type EditorTab = 'EDITOR' | 'DIFF' | 'IMPACT' | 'HISTORY' | 'EVENTS';

function tokenClassName(kind: string): string {
  switch (kind) {
    case 'keyword':
      return 'text-primary';
    case 'string':
      return 'text-ready';
    case 'comment':
      return 'text-slate-400 italic';
    case 'type':
      return 'text-cyan-300';
    case 'number':
      return 'text-caution';
    case 'register':
      return 'text-info';
    case 'opcode':
      return 'text-violet-300 font-medium';
    case 'annotation':
      return 'text-caution';
    default:
      return 'text-slate-100';
  }
}

function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function looksLikeUtf8Text(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) return false;
  }
  return true;
}

export function CodeEditorScreen({
  projectId,
  initialArtifactId,
  initialMode = 'EDIT',
}: {
  projectId: string;
  initialArtifactId?: string;
  initialMode?: 'EDIT' | 'DIFF' | 'REVISIONS';
}) {
  const { projects, goBack, navigate, showSnackbar, recordActivity } = useAppState();
  const project = projects.find((p) => p.id === projectId);

  const [loading, setLoading] = useState(true);
  const [decompilerData, setDecompilerData] = useState<DecompilerProjectData | undefined>();
  const [manifestOverview, setManifestOverview] = useState<DecodedManifestOverview | null>(null);
  const [artifacts, setArtifacts] = useState<EditorArtifactItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [treeFilter, setTreeFilter] = useState('');
  const [drawerFilter, setDrawerFilter] = useState<'ALL' | 'EDITABLE' | 'READ_ONLY'>('ALL');
  const [showMobileTree, setShowMobileTree] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(true);

  const [activeTab, setActiveTab] = useState<EditorTab>(
    initialMode === 'DIFF' ? 'DIFF' : initialMode === 'REVISIONS' ? 'HISTORY' : 'EDITOR',
  );

  // Per-artifact working buffers (undo/redo stacks) so unsaved multi-file edits persist cleanly
  const [buffers, setBuffers] = useState<Record<string, UndoRedoState>>({});
  const [revisionsByArtifact, setRevisionsByArtifact] = useState<Record<string, WorkingCopyRevision[]>>({});
  const [allEvents, setAllEvents] = useState<EditorToPreviewChangeEvent[]>([]);
  const [workingRevisionNum, setWorkingRevisionNum] = useState(0);
  const [pendingDrafts, setPendingDrafts] = useState<Record<string, WorkingCopyDraft>>({});

  // Diff selectors
  const [diffLeftId, setDiffLeftId] = useState<string>('ORIGINAL');
  const [diffRightId, setDiffRightId] = useState<string>('CURRENT');

  // Find / replace state
  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findUseRegex, setFindUseRegex] = useState(false);

  // Modals & confirmations
  const [saveNote, setSaveNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [formatPreviewModal, setFormatPreviewModal] = useState<{ open: boolean; formatted: string; error?: string }>({
    open: false,
    formatted: '',
  });
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const draftTimerRef = useRef<number | null>(null);
  const savedSelectionRef = useRef<{ start: number; end: number; scrollTop: number; scrollLeft: number } | null>(null);

  // Load artifacts + isolated working-copy revisions & drafts
  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const [dec, extraction, revisions, events, drafts] = await Promise.all([
          localStore.getDecompilerData(projectId),
          localStore.getExtractionReport(projectId),
          editorStorage.getRevisions(projectId),
          editorStorage.getChangeEvents(projectId),
          editorStorage.getProjectDrafts(projectId),
        ]);

        const built: EditorArtifactItem[] = [];
        const seenIds = new Set<string>();

        const pushArtifact = async (
          artifactId: string,
          artifactPath: string,
          displayName: string,
          group: EditorArtifactItem['group'],
          format: EditableArtifactFormat,
          content: string,
        ) => {
          if (seenIds.has(artifactId)) return;
          seenIds.add(artifactId);
          const originalSha256 = await computeSha256Hex(content);
          built.push({
            artifactId,
            artifactPath,
            displayName,
            group,
            format,
            originalContent: content,
            originalSha256,
            byteSize: new TextEncoder().encode(content).byteLength,
          });
        };

        // 1. Decoded XML documents (editable)
        if (dec) {
          for (const doc of dec.xmlDocuments) {
            await pushArtifact(
              `xml:${doc.path}`,
              doc.path,
              doc.path,
              'XML',
              'DECODED_XML',
              doc.content,
            );
          }
        }

        // 2. Extracted text assets & read-only binary markers
        // Uses normalized archivePath + batched on-demand archive fallback so assets
        // load properly even on large APKs where the initial browser cache cap was reached.
        if (extraction) {
          const textCandidates = extraction.artifacts
            .filter((e) => {
              const lower = e.archivePath.toLowerCase();
              if (lower.startsWith('meta-inf/')) return false;
              return (
                e.isText ||
                isProbablyTextEntry(lower) ||
                detectArtifactFormat(e.archivePath) === 'TEXT_RESOURCE'
              );
            })
            .filter((e) => !e.archivePath.toLowerCase().endsWith('.xml'))
            .slice(0, 120);

          const candidateRead = await readProjectArchiveEntries(
            {
              id: projectId,
              containerType: project?.containerType ?? 'APK',
            },
            textCandidates.map((e) => e.archivePath),
            { maxEntryBytes: DEFAULT_MAX_EDIT_BYTES },
          );

          for (const entry of textCandidates) {
            const pathKey = entry.archivePath.replace(/\\/g, '/').replace(/^\/+/, '');
            if (candidateRead.oversizedPaths.has(pathKey)) {
              await pushArtifact(
                `bin:${entry.archivePath}`,
                entry.archivePath,
                entry.archivePath,
                'READ_ONLY',
                'BINARY_OR_UNKNOWN',
                `[Read-only oversized entry: ${entry.archivePath} (${entry.byteSize.toLocaleString()} bytes exceeds ${(DEFAULT_MAX_EDIT_BYTES / (1024 * 1024)).toFixed(0)} MB text edit limit)]`,
              );
              continue;
            }
            const rawBytes = candidateRead.entries.get(pathKey) ?? candidateRead.entries.get(entry.archivePath);
            if (!rawBytes) continue;
            if (rawBytes.byteLength > DEFAULT_MAX_EDIT_BYTES || !looksLikeUtf8Text(rawBytes)) {
              await pushArtifact(
                `bin:${entry.archivePath}`,
                entry.archivePath,
                entry.archivePath,
                'READ_ONLY',
                'BINARY_OR_UNKNOWN',
                `[Read-only binary or oversized entry: ${entry.archivePath} (${rawBytes.byteLength.toLocaleString()} bytes)]`,
              );
            } else {
              const text = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
              await pushArtifact(
                `txt:${entry.archivePath}`,
                entry.archivePath,
                entry.archivePath,
                'TEXT',
                'TEXT_RESOURCE',
                text,
              );
            }
          }

          // Provide an explicit working-copy JSON config note if archive contains no plain text assets
          if (!built.some((a) => a.group === 'TEXT')) {
            await pushArtifact(
              'txt:assets/inspector_notes.json',
              'assets/inspector_notes.json',
              'assets/inspector_notes.json',
              'TEXT',
              'TEXT_RESOURCE',
              JSON.stringify(
                {
                  project: project?.fileMetadata.displayName ?? projectId,
                  packageName: extraction.manifestOverview?.packageName ?? project?.packageNameHint ?? 'unknown',
                  note: 'Working-copy text configuration asset.',
                  flags: {
                    strictValidation: true,
                    rebuildDeferredToPart14: true,
                  },
                },
                null,
                2,
              ),
            );
          }

          // Read-only binary / native / signing entries
          const roEntries = extraction.artifacts
            .filter(
              (e) =>
                /\.(arsc|dex|so|rsa|dsa|ec|sf)$/i.test(e.archivePath) ||
                e.archivePath.toLowerCase() === 'meta-inf/manifest.mf',
            )
            .slice(0, 18);
          for (const entry of roEntries) {
            const cap = getArtifactEditCapability(entry.archivePath);
            await pushArtifact(
              `ro:${entry.archivePath}`,
              entry.archivePath,
              entry.archivePath,
              'READ_ONLY',
              cap.format,
              `// READ-ONLY ARTIFACT: ${entry.archivePath}\n// Format: ${cap.label}\n// Size: ${entry.compressedSize.toLocaleString()} bytes (compressed) / ${entry.byteSize.toLocaleString()} bytes (uncompressed)\n// Reason: ${cap.reason}\n`,
            );
          }
        }

        // 3. Smali (editable) & Reconstructed Java-like (READ-ONLY)
        if (dec) {
          for (const cls of dec.classes.slice(0, 30)) {
            const smaliPath = `smali/${cls.descriptor.replace(/^L/, '').replace(/;$/, '')}.smali`;
            await pushArtifact(
              `smali:${cls.classId}`,
              smaliPath,
              `${cls.simpleName}.smali`,
              'SMALI',
              'SMALI',
              normalizeLegacySmaliDescriptors(cls.smaliCode),
            );
            const javaPath = `src/${cls.descriptor.replace(/^L/, '').replace(/;$/, '')}.java`;
            await pushArtifact(
              `java:${cls.classId}`,
              javaPath,
              `${cls.simpleName}.java`,
              'READ_ONLY',
              'JAVA_LIKE_RECONSTRUCTED',
              cls.javaLikeCode,
            );
          }
        }

        // Ensure readable fallback XML & read-only Java-like sample when project has no decompiled data yet
        if (built.length === 0) {
          await pushArtifact(
            'xml:AndroidManifest.xml',
            'AndroidManifest.xml',
            'AndroidManifest.xml',
            'XML',
            'DECODED_XML',
            `<?xml version="1.0" encoding="utf-8"?>\n<manifest package="${extraction?.manifestOverview?.packageName ?? project?.packageNameHint ?? 'com.example.app'}">\n  <application android:label="@string/app_name" />\n</manifest>`,
          );
          await pushArtifact(
            'txt:assets/inspector_notes.json',
            'assets/inspector_notes.json',
            'assets/inspector_notes.json',
            'TEXT',
            'TEXT_RESOURCE',
            JSON.stringify(
              {
                project: project?.fileMetadata.displayName ?? projectId,
                packageName: extraction?.manifestOverview?.packageName ?? project?.packageNameHint ?? 'unknown',
                note: 'Working-copy text resource.',
              },
              null,
              2,
            ),
          );
          await pushArtifact(
            'ro:classes.dex',
            'classes.dex',
            'classes.dex',
            'READ_ONLY',
            'COMPILED_DEX',
            '// READ-ONLY ARTIFACT: classes.dex\n// Compiled DEX bytecode cannot be edited directly as text.\n// Run Decompilation from Project Detail to inspect or edit reconstructed Smali.',
          );
        }

        if (cancelled) return;

        const revMap: Record<string, WorkingCopyRevision[]> = {};
        let maxRev = 0;
        for (const rev of revisions) {
          if (!revMap[rev.artifactId]) revMap[rev.artifactId] = [];
          revMap[rev.artifactId].push(rev);
          maxRev = Math.max(maxRev, rev.workingRevisionNumber);
        }

        const draftMap: Record<string, WorkingCopyDraft> = {};
        for (const d of drafts) {
          draftMap[d.artifactId] = d;
        }

        const initialBuffers: Record<string, UndoRedoState> = {};
        for (const art of built) {
          const hist = revMap[art.artifactId];
          const base = hist && hist.length > 0 ? hist[hist.length - 1].content : art.originalContent;
          initialBuffers[art.artifactId] = createUndoRedoState(base);
        }

        setDecompilerData(dec);
        setManifestOverview(extraction?.manifestOverview ?? null);
        setArtifacts(built);
        setRevisionsByArtifact(revMap);
        setAllEvents(events);
        setWorkingRevisionNum(maxRev);
        setPendingDrafts(draftMap);
        setBuffers(initialBuffers);

        const defaultArt =
          (initialArtifactId &&
            built.find((a) => a.artifactId === initialArtifactId || a.artifactPath === initialArtifactId)) ||
          built.find((a) => a.group === 'XML') ||
          built[0];
        if (defaultArt) setSelectedId(defaultArt.artifactId);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [projectId, initialArtifactId, project?.fileMetadata.displayName, project?.packageNameHint]);

  const activeArtifact = useMemo(
    () => artifacts.find((a) => a.artifactId === selectedId),
    [artifacts, selectedId],
  );

  const activeCapability = useMemo(
    () => (activeArtifact ? getArtifactEditCapability(activeArtifact.artifactPath, activeArtifact.format) : null),
    [activeArtifact],
  );

  // When viewing a read-only reconstructed Java-like file, link straight to its editable Smali counterpart
  const matchingSmaliArtifact = useMemo(() => {
    if (!activeArtifact || activeArtifact.format !== 'JAVA_LIKE_RECONSTRUCTED') return null;
    if (!activeArtifact.artifactId.startsWith('java:')) return null;
    const classId = activeArtifact.artifactId.slice('java:'.length);
    return artifacts.find((a) => a.artifactId === `smali:${classId}`) ?? null;
  }, [activeArtifact, artifacts]);

  const activeHistory = useMemo(
    () => (activeArtifact ? revisionsByArtifact[activeArtifact.artifactId] ?? [] : []),
    [activeArtifact, revisionsByArtifact],
  );

  const activeLatestRevision = activeHistory.length > 0 ? activeHistory[activeHistory.length - 1] : undefined;

  const activeBuffer = useMemo(() => {
    if (!activeArtifact) return createUndoRedoState('');
    return (
      buffers[activeArtifact.artifactId] ??
      createUndoRedoState(activeLatestRevision?.content ?? activeArtifact.originalContent)
    );
  }, [activeArtifact, buffers, activeLatestRevision]);

  const activeBaseContent = activeLatestRevision?.content ?? activeArtifact?.originalContent ?? '';
  const isDirty = Boolean(activeArtifact && activeCapability?.canSave && activeBuffer.present !== activeBaseContent);

  const knownResourceIds = useMemo(() => {
    const set = new Set<string>();
    decompilerData?.resources.forEach((r) => set.add(`${r.type}/${r.name}`));
    return set;
  }, [decompilerData]);

  // Live validation diagnostics (never silently mutates text)
  const validation: EditorValidationResult | null = useMemo(() => {
    if (!activeArtifact) return null;
    return validateArtifactContent(activeArtifact.artifactPath, activeArtifact.format, activeBuffer.present, {
      knownResourceIds,
    });
  }, [activeArtifact, activeBuffer.present, knownResourceIds]);

  const blockingErrorsCount = validation?.diagnostics.filter((d) => d.severity === 'ERROR').length ?? 0;
  const warningsCount = validation?.diagnostics.filter((d) => d.severity === 'WARN').length ?? 0;

  // Impact analysis
  const impactReport = useMemo(() => {
    if (!activeArtifact || !activeCapability?.canSave) return null;
    return analyzeChangeImpact(
      activeArtifact.artifactPath,
      activeArtifact.format,
      activeBuffer.present,
      decompilerData,
      manifestOverview,
    );
  }, [activeArtifact, activeCapability?.canSave, activeBuffer.present, decompilerData, manifestOverview]);

  // Find / Replace preview
  const findPreview = useMemo(() => {
    if (!showFind || !findQuery) return null;
    return previewFindReplace(activeBuffer.present, findQuery, replaceText, {
      caseSensitive: findCaseSensitive,
      useRegex: findUseRegex,
    });
  }, [showFind, findQuery, replaceText, activeBuffer.present, findCaseSensitive, findUseRegex]);

  // Dirty count across all artifacts for atomic multi-file commit
  const dirtyArtifacts = useMemo(() => {
    return artifacts.filter((art) => {
      const cap = getArtifactEditCapability(art.artifactPath, art.format);
      if (!cap.canSave) return false;
      const hist = revisionsByArtifact[art.artifactId];
      const base = hist && hist.length > 0 ? hist[hist.length - 1].content : art.originalContent;
      const buf = buffers[art.artifactId];
      return Boolean(buf && buf.present !== base);
    });
  }, [artifacts, revisionsByArtifact, buffers]);

  // Preserve selection & scroll when returning to editor tab
  useEffect(() => {
    if (activeTab === 'EDITOR' && textareaRef.current && savedSelectionRef.current) {
      const { start, end, scrollTop, scrollLeft } = savedSelectionRef.current;
      textareaRef.current.scrollTop = scrollTop;
      textareaRef.current.scrollLeft = scrollLeft;
      if (highlightRef.current) {
        highlightRef.current.scrollTop = scrollTop;
        highlightRef.current.scrollLeft = scrollLeft;
      }
      if (gutterRef.current) {
        gutterRef.current.scrollTop = scrollTop;
      }
      try {
        textareaRef.current.setSelectionRange(start, end);
      } catch {
        // ignore selection errors
      }
    }
  }, [activeTab, showMobileTree, showDiagnostics]);

  // Autosave crash-recoverable working-copy draft (debounced)
  const scheduleDraftSave = useCallback(
    (art: EditorArtifactItem, nextContent: string, baseRevId: string | null) => {
      if (draftTimerRef.current) window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = window.setTimeout(() => {
        const draft: WorkingCopyDraft = {
          projectId,
          artifactId: art.artifactId,
          artifactPath: art.artifactPath,
          format: art.format,
          content: nextContent,
          baseRevisionId: baseRevId,
          updatedAtEpochMs: Date.now(),
        };
        editorStorage.saveDraft(draft).catch(() => {
          // Non-fatal; UI still holds buffer
        });
      }, 400);
    },
    [projectId],
  );

  useEffect(() => {
    return () => {
      if (draftTimerRef.current) window.clearTimeout(draftTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!showMobileTree && !formatPreviewModal.open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (formatPreviewModal.open) setFormatPreviewModal({ open: false, formatted: '' });
        else if (showMobileTree) setShowMobileTree(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showMobileTree, formatPreviewModal.open]);

  const updateBufferText = useCallback(
    (nextText: string) => {
      if (!activeArtifact || !activeCapability?.canSave) return;
      setBuffers((prev) => {
        const cur = prev[activeArtifact.artifactId] ?? createUndoRedoState(activeBaseContent);
        return { ...prev, [activeArtifact.artifactId]: pushUndoState(cur, nextText) };
      });
      if (nextText !== activeBaseContent) {
        scheduleDraftSave(activeArtifact, nextText, activeLatestRevision?.revisionId ?? null);
      } else {
        editorStorage.deleteDraft(projectId, activeArtifact.artifactId).catch(() => {});
      }
    },
    [activeArtifact, activeCapability?.canSave, activeBaseContent, activeLatestRevision?.revisionId, scheduleDraftSave, projectId],
  );

  const handleUndo = useCallback(() => {
    if (!activeArtifact || !activeCapability?.canSave) return;
    setBuffers((prev) => {
      const cur = prev[activeArtifact.artifactId];
      if (!cur) return prev;
      return { ...prev, [activeArtifact.artifactId]: undoState(cur) };
    });
  }, [activeArtifact, activeCapability?.canSave]);

  const handleRedo = useCallback(() => {
    if (!activeArtifact || !activeCapability?.canSave) return;
    setBuffers((prev) => {
      const cur = prev[activeArtifact.artifactId];
      if (!cur) return prev;
      return { ...prev, [activeArtifact.artifactId]: redoState(cur) };
    });
  }, [activeArtifact, activeCapability?.canSave]);

  const handleDiscard = useCallback(async () => {
    if (!activeArtifact) return;
    setBuffers((prev) => ({
      ...prev,
      [activeArtifact.artifactId]: createUndoRedoState(activeBaseContent),
    }));
    await editorStorage.deleteDraft(projectId, activeArtifact.artifactId);
    setPendingDrafts((prev) => {
      const copy = { ...prev };
      delete copy[activeArtifact.artifactId];
      return copy;
    });
    setConfirmDiscardOpen(false);
    showSnackbar(`Discarded unsaved edits in ${activeArtifact.displayName}.`);
  }, [activeArtifact, activeBaseContent, projectId, showSnackbar]);

  const handleSaveActive = useCallback(async () => {
    if (!activeArtifact || !activeCapability?.canSave || !isDirty || blockingErrorsCount > 0) return;
    setSaving(true);
    try {
      const res = await editorStorage.commitTransaction(
        projectId,
        [
          {
            artifactId: activeArtifact.artifactId,
            artifactPath: activeArtifact.artifactPath,
            format: activeArtifact.format,
            originalContent: activeArtifact.originalContent,
            originalSha256: activeArtifact.originalSha256,
            newContent: activeBuffer.present,
            changeType: 'EDIT',
            note: saveNote.trim() || `Saved edit to ${activeArtifact.displayName}`,
          },
        ],
        { knownResourceIds },
      );

      if (!res.ok) {
        showSnackbar(res.message);
        return;
      }

      setRevisionsByArtifact((prev) => ({
        ...prev,
        [activeArtifact.artifactId]: [...(prev[activeArtifact.artifactId] ?? []), ...res.revisions],
      }));
      setAllEvents((prev) => [...prev, ...res.changeEvents]);
      setWorkingRevisionNum(res.workingRevision);
      setPendingDrafts((prev) => {
        const copy = { ...prev };
        delete copy[activeArtifact.artifactId];
        return copy;
      });
      setSaveNote('');
      recordActivity(
        'Working copy revision saved',
        `Rev #${res.workingRevision} • ${activeArtifact.artifactPath}`,
      );
      showSnackbar(`Saved working copy Rev #${res.workingRevision}. Running preview is not updated automatically.`);
    } finally {
      setSaving(false);
    }
  }, [
    activeArtifact,
    activeCapability?.canSave,
    isDirty,
    blockingErrorsCount,
    projectId,
    activeBuffer.present,
    saveNote,
    knownResourceIds,
    recordActivity,
    showSnackbar,
  ]);

  const handleCommitAllDirty = useCallback(async () => {
    if (dirtyArtifacts.length < 2) return;
    setSaving(true);
    try {
      const res = await editorStorage.commitTransaction(
        projectId,
        dirtyArtifacts.map((art) => ({
          artifactId: art.artifactId,
          artifactPath: art.artifactPath,
          format: art.format,
          originalContent: art.originalContent,
          originalSha256: art.originalSha256,
          newContent: buffers[art.artifactId].present,
          changeType: 'TRANSACTION_EDIT',
          note: `Atomic batch save (${dirtyArtifacts.length} files)`,
        })),
        { knownResourceIds },
      );

      if (!res.ok) {
        showSnackbar(res.message);
        return;
      }

      setRevisionsByArtifact((prev) => {
        const next = { ...prev };
        for (const rev of res.revisions) {
          next[rev.artifactId] = [...(next[rev.artifactId] ?? []), rev];
        }
        return next;
      });
      setAllEvents((prev) => [...prev, ...res.changeEvents]);
      setWorkingRevisionNum(res.workingRevision);
      recordActivity(
        'Atomic multi-file commit',
        `Rev #${res.workingRevision} • ${res.revisions.length} files`,
      );
      showSnackbar(`Committed ${res.revisions.length} files atomically as Rev #${res.workingRevision}.`);
    } finally {
      setSaving(false);
    }
  }, [dirtyArtifacts, projectId, buffers, knownResourceIds, recordActivity, showSnackbar]);

  const handleRestoreRevision = useCallback(
    async (rev: WorkingCopyRevision) => {
      if (!activeArtifact) return;
      const res = await editorStorage.restoreRevision(
        projectId,
        activeArtifact.artifactId,
        rev.revisionId,
        activeArtifact.originalContent,
        activeArtifact.originalSha256,
      );
      if (!res.ok) {
        showSnackbar(res.message);
        return;
      }
      setRevisionsByArtifact((prev) => ({
        ...prev,
        [activeArtifact.artifactId]: [...(prev[activeArtifact.artifactId] ?? []), ...res.revisions],
      }));
      setAllEvents((prev) => [...prev, ...res.changeEvents]);
      setWorkingRevisionNum(res.workingRevision);
      setBuffers((prev) => ({
        ...prev,
        [activeArtifact.artifactId]: createUndoRedoState(rev.content),
      }));
      recordActivity(
        'Revision restored',
        `Restored Rev #${rev.workingRevisionNumber} as Rev #${res.workingRevision} • ${activeArtifact.artifactPath}`,
      );
      showSnackbar(`Restored Rev #${rev.workingRevisionNumber} as new Rev #${res.workingRevision} (history preserved).`);
    },
    [activeArtifact, projectId, recordActivity, showSnackbar],
  );

  const handleRecoverDraft = useCallback(
    async (draft: WorkingCopyDraft) => {
      setBuffers((prev) => ({
        ...prev,
        [draft.artifactId]: pushUndoState(
          prev[draft.artifactId] ?? createUndoRedoState(activeBaseContent),
          draft.content,
        ),
      }));
      setPendingDrafts((prev) => {
        const copy = { ...prev };
        delete copy[draft.artifactId];
        return copy;
      });
      showSnackbar(`Recovered draft for ${draft.artifactPath}. Review and Save to commit.`);
    },
    [activeBaseContent, showSnackbar],
  );

  const handleDismissDraft = useCallback(
    async (draft: WorkingCopyDraft) => {
      await editorStorage.deleteDraft(projectId, draft.artifactId);
      setPendingDrafts((prev) => {
        const copy = { ...prev };
        delete copy[draft.artifactId];
        return copy;
      });
    },
    [projectId],
  );

  const handleOpenFormatPreview = useCallback(() => {
    if (!activeArtifact || activeArtifact.format !== 'DECODED_XML') return;
    const res = formatXmlExplicitPreview(activeBuffer.present);
    if (res.ok) {
      setFormatPreviewModal({ open: true, formatted: res.formatted });
    } else {
      setFormatPreviewModal({ open: true, formatted: '', error: res.reason });
    }
  }, [activeArtifact, activeBuffer.present]);

  const handleJumpToLine = useCallback((lineNumber: number) => {
    setActiveTab('EDITOR');
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      const lines = ta.value.split('\n');
      const clamped = Math.max(1, Math.min(lines.length, lineNumber));
      let offset = 0;
      for (let i = 0; i < clamped - 1; i++) offset += lines[i].length + 1;
      ta.focus();
      ta.setSelectionRange(offset, offset + (lines[clamped - 1]?.length ?? 0));
      const lineHeight = 19.2;
      ta.scrollTop = Math.max(0, (clamped - 4) * lineHeight);
      if (highlightRef.current) highlightRef.current.scrollTop = ta.scrollTop;
      if (gutterRef.current) gutterRef.current.scrollTop = ta.scrollTop;
      setCursorPos({ line: clamped, col: 1 });
    });
  }, []);

  const syncScroll = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = ta.scrollTop;
      highlightRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
    savedSelectionRef.current = {
      start: ta.selectionStart,
      end: ta.selectionEnd,
      scrollTop: ta.scrollTop,
      scrollLeft: ta.scrollLeft,
    };
  };

  const updateCursorFromTextarea = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    const before = ta.value.slice(0, ta.selectionStart);
    const line = before.split('\n').length;
    const col = before.length - before.lastIndexOf('\n');
    setCursorPos({ line, col });
    savedSelectionRef.current = {
      start: ta.selectionStart,
      end: ta.selectionEnd,
      scrollTop: ta.scrollTop,
      scrollLeft: ta.scrollLeft,
    };
  };

  const syntaxMode: 'java' | 'smali' | 'xml' =
    activeArtifact?.format === 'SMALI'
      ? 'smali'
      : activeArtifact?.format === 'JAVA_LIKE_RECONSTRUCTED'
        ? 'java'
        : 'xml';

  const codeLines = useMemo(() => activeBuffer.present.split('\n'), [activeBuffer.present]);
  const diagnosticLines = useMemo(() => {
    const map = new Map<number, 'ERROR' | 'WARN'>();
    validation?.diagnostics.forEach((d) => {
      if (!d.line) return;
      if (d.severity === 'ERROR') map.set(d.line, 'ERROR');
      else if (d.severity === 'WARN' && map.get(d.line) !== 'ERROR') map.set(d.line, 'WARN');
    });
    return map;
  }, [validation]);

  const drawerCounts = useMemo(() => {
    let editable = 0;
    let readOnly = 0;
    for (const a of artifacts) {
      if (a.group === 'READ_ONLY') readOnly++;
      else editable++;
    }
    return { all: artifacts.length, editable, readOnly };
  }, [artifacts]);

  const filteredTree = useMemo(() => {
    const q = treeFilter.trim().toLowerCase();
    return artifacts.filter((a) => {
      if (drawerFilter === 'EDITABLE' && a.group === 'READ_ONLY') return false;
      if (drawerFilter === 'READ_ONLY' && a.group !== 'READ_ONLY') return false;
      return !q || a.artifactPath.toLowerCase().includes(q) || a.displayName.toLowerCase().includes(q);
    });
  }, [artifacts, treeFilter, drawerFilter]);

  const groupedTree = useMemo(
    () => ({
      XML: filteredTree.filter((a) => a.group === 'XML'),
      TEXT: filteredTree.filter((a) => a.group === 'TEXT'),
      SMALI: filteredTree.filter((a) => a.group === 'SMALI'),
      READ_ONLY: filteredTree.filter((a) => a.group === 'READ_ONLY'),
    }),
    [filteredTree],
  );

  // Diff contents
  const diffLeftContent = useMemo(() => {
    if (!activeArtifact) return '';
    if (diffLeftId === 'ORIGINAL') return activeArtifact.originalContent;
    return activeHistory.find((r) => r.revisionId === diffLeftId)?.content ?? activeArtifact.originalContent;
  }, [activeArtifact, activeHistory, diffLeftId]);

  const diffLeftLabel = useMemo(() => {
    if (diffLeftId === 'ORIGINAL') return 'Original (Immutable)';
    const r = activeHistory.find((x) => x.revisionId === diffLeftId);
    return r ? `Rev #${r.workingRevisionNumber}` : 'Original (Immutable)';
  }, [activeHistory, diffLeftId]);

  const diffRightContent = useMemo(() => {
    if (!activeArtifact) return '';
    if (diffRightId === 'CURRENT') return activeBuffer.present;
    if (diffRightId === 'ORIGINAL') return activeArtifact.originalContent;
    return activeHistory.find((r) => r.revisionId === diffRightId)?.content ?? activeBuffer.present;
  }, [activeArtifact, activeHistory, diffRightId, activeBuffer.present]);

  const diffRightLabel = useMemo(() => {
    if (diffRightId === 'CURRENT') {
      return isDirty
        ? 'Working Copy (Unsaved)'
        : activeLatestRevision
          ? `Working Copy (Rev #${activeLatestRevision.workingRevisionNumber})`
          : 'Working Copy';
    }
    if (diffRightId === 'ORIGINAL') return 'Original (Immutable)';
    const r = activeHistory.find((x) => x.revisionId === diffRightId);
    return r ? `Rev #${r.workingRevisionNumber}` : 'Working Copy';
  }, [diffRightId, isDirty, activeLatestRevision, activeHistory]);

  if (!project) {
    return (
      <div className="flex h-full flex-col">
        <SubScreenTopBar title="Code Editor" onBack={goBack} />
        <EmptyState
          icon={<Code2 className="h-6 w-6" />}
          title="Project not found"
          body="Return to Projects and select an imported APK before opening the Code Editor."
        />
      </div>
    );
  }

  const activeDraft = activeArtifact ? pendingDrafts[activeArtifact.artifactId] : undefined;

  const renderTreeGroup = (title: string, items: EditorArtifactItem[], readOnlyGroup = false) => {
    if (items.length === 0) return null;
    return (
      <div className="mb-3">
        <div className="mb-1 flex items-center justify-between px-2 text-[10px] font-semibold uppercase tracking-wider text-ink-secondary">
          <span>{title}</span>
          <span>{items.length}</span>
        </div>
        <div className="space-y-0.5">
          {items.map((art) => {
            const isSelected = art.artifactId === selectedId;
            const hist = revisionsByArtifact[art.artifactId] ?? [];
            const base = hist.length > 0 ? hist[hist.length - 1].content : art.originalContent;
            const buf = buffers[art.artifactId];
            const artDirty = !readOnlyGroup && Boolean(buf && buf.present !== base);
            const hasDraft = Boolean(pendingDrafts[art.artifactId]);
            return (
              <button
                key={art.artifactId}
                type="button"
                onClick={() => {
                  setSelectedId(art.artifactId);
                  setDiffLeftId('ORIGINAL');
                  setDiffRightId('CURRENT');
                  setShowMobileTree(false);
                }}
                className={`rea-press flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-primary-container font-medium text-on-primary-container'
                    : 'text-ink-secondary hover:bg-surface-container hover:text-ink-primary'
                }`}
                title={art.artifactPath}
              >
                {readOnlyGroup ? (
                  <Lock className="h-3.5 w-3.5 shrink-0 text-ink-secondary/70" />
                ) : art.group === 'XML' ? (
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-info" />
                ) : art.group === 'SMALI' ? (
                  <Code2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                ) : (
                  <FileText className="h-3.5 w-3.5 shrink-0 text-ready" />
                )}
                <span className="min-w-0 flex-1 truncate font-mono-code text-[11px]">{art.displayName}</span>
                {artDirty && <span className="h-2 w-2 shrink-0 rounded-full bg-caution" title="Unsaved changes" />}
                {!artDirty && hasDraft && (
                  <span className="h-2 w-2 shrink-0 rounded-full bg-info" title="Recoverable draft" />
                )}
                {!artDirty && hist.length > 0 && (
                  <span className="shrink-0 rounded bg-surface-container px-1 text-[9px] font-mono-code text-ink-secondary">
                    r{hist[hist.length - 1].workingRevisionNumber}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-x-hidden bg-surface">
      <SubScreenTopBar
        title="Code Editor & Modifications"
        subtitle={`${project.fileMetadata.displayName} • Isolated working-copy layer`}
        onBack={goBack}
        actions={
          <div className="flex items-center gap-1.5">
            {dirtyArtifacts.length >= 2 && (
              <button
                type="button"
                onClick={handleCommitAllDirty}
                disabled={saving}
                className="rea-press inline-flex items-center gap-1 rounded-md border border-ready/40 bg-ready-container px-2.5 py-1 text-[11px] font-semibold text-ready hover:opacity-90 cursor-pointer"
              >
                <Layers className="h-3.5 w-3.5" />
                Commit All ({dirtyArtifacts.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate({ name: 'live_update', projectId, initialTarget: 'RECONSTRUCTED_PREVIEW' })}
              className="rea-press inline-flex items-center gap-1 rounded-md border border-info/40 bg-info-container px-2 py-1 text-[11px] font-medium text-info hover:opacity-90 cursor-pointer"
              title="Open Live Update & Preview Sync"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Live Update</span>
            </button>
            <button
              type="button"
              onClick={() => setShowDiagnostics((v) => !v)}
              className={`rea-press inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                showDiagnostics
                  ? 'border-primary/40 bg-primary-container text-on-primary-container'
                  : 'border-outline-variant bg-surface-low text-ink-secondary hover:text-ink-primary'
              }`}
              title="Toggle diagnostics panel"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Diagnostics</span>
              {(activeCapability?.canSave ? blockingErrorsCount > 0 || warningsCount > 0 : false) && (
                <span
                  className={`rounded px-1 font-mono-code text-[10px] ${
                    blockingErrorsCount > 0
                      ? 'bg-error-container text-on-error-container'
                      : 'bg-caution-container text-caution'
                  }`}
                >
                  {blockingErrorsCount > 0 ? blockingErrorsCount : warningsCount}
                </span>
              )}
            </button>
          </div>
        }
      />

      {/* Explicit 3-Layer Separation Banner */}
      <div className="flex flex-wrap items-center gap-2 border-b border-outline-variant bg-surface-low px-3 py-1.5 text-[11px]">
        <span className="inline-flex items-center gap-1 rounded border border-outline-variant bg-surface px-2 py-0.5 text-ink-secondary">
          <Lock className="h-3 w-3 text-info" />
          <strong className="text-ink-primary">Original APK</strong> Immutable
          {activeArtifact && (
            <span className="ml-1 hidden font-mono-code text-[10px] text-ink-secondary/80 sm:inline">
              {activeArtifact.originalSha256.slice(0, 8)}
            </span>
          )}
        </span>
        <span className="text-ink-secondary">→</span>
        <span className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary-container/60 px-2 py-0.5 text-on-primary-container">
          <Layers className="h-3 w-3" />
          <strong>Working Copy</strong> Rev #{workingRevisionNum}
        </span>
        <span className="text-ink-secondary">→</span>
        <span className="inline-flex items-center gap-1 rounded border border-caution/40 bg-caution-container px-2 py-0.5 text-caution">
          <ShieldAlert className="h-3 w-3" />
          <strong>Build Output</strong> Not rebuilt
        </span>
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center">
          <LoadingIndicator caption="Loading original artifacts and isolated working copy…" />
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {/* Desktop Artifact Sidebar */}
          <aside className="hidden w-72 shrink-0 flex-col border-r border-outline-variant bg-surface-low lg:flex">
            <div className="space-y-2 border-b border-outline-variant/70 p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-secondary" />
                <input
                  type="text"
                  value={treeFilter}
                  onChange={(e) => setTreeFilter(e.target.value)}
                  placeholder="Filter artifacts…"
                  className="w-full rounded-md border border-outline-variant bg-surface py-1.5 pl-8 pr-2 text-xs text-ink-primary placeholder:text-ink-secondary focus:border-primary focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-3 gap-1 text-[10px] font-medium">
                {(
                  [
                    { id: 'ALL', label: `All (${drawerCounts.all})` },
                    { id: 'EDITABLE', label: `Edit (${drawerCounts.editable})` },
                    { id: 'READ_ONLY', label: `Locked (${drawerCounts.readOnly})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setDrawerFilter(tab.id)}
                    className={`rounded border px-1.5 py-1 transition-colors ${
                      drawerFilter === tab.id
                        ? 'border-primary/50 bg-primary-container text-on-primary-container'
                        : 'border-outline-variant bg-surface text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {renderTreeGroup('Editable XML', groupedTree.XML)}
              {renderTreeGroup('Editable Text Assets', groupedTree.TEXT)}
              {renderTreeGroup('Editable Smali', groupedTree.SMALI)}
              {renderTreeGroup('Read-Only Artifacts', groupedTree.READ_ONLY, true)}
              {filteredTree.length === 0 && (
                <div className="px-2 py-4 text-center text-[11px] text-ink-secondary">
                  No artifacts match the current filter.
                </div>
              )}
            </div>
          </aside>

          {/* Mobile Artifact Drawer (portaled to body to avoid transform containment) */}
          {showMobileTree && typeof document !== 'undefined' && createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Project artifacts"
              className="fixed inset-0 z-40 flex lg:hidden"
            >
              <div
                className="rea-backdrop fixed inset-0 bg-black/60 backdrop-blur-[2px]"
                onClick={() => setShowMobileTree(false)}
              />
              <aside className="rea-drawer-enter rea-surface-overlay relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-outline-variant bg-surface-low shadow-2xl">
                <div className="flex items-center justify-between border-b border-outline-variant px-3 py-2">
                  <span className="text-xs font-semibold text-ink-primary">Artifacts</span>
                  <button
                    type="button"
                    onClick={() => setShowMobileTree(false)}
                    aria-label="Close artifacts drawer"
                    className="rea-press rounded p-1 text-ink-secondary hover:text-ink-primary cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="space-y-2 border-b border-outline-variant/70 p-2">
                  <input
                    type="text"
                    value={treeFilter}
                    onChange={(e) => setTreeFilter(e.target.value)}
                    placeholder="Filter artifacts…"
                    className="w-full rounded-md border border-outline-variant bg-surface px-2.5 py-1.5 text-xs text-ink-primary"
                  />
                  <div className="grid grid-cols-3 gap-1 text-[10px] font-medium">
                    {(
                      [
                        { id: 'ALL', label: `All (${drawerCounts.all})` },
                        { id: 'EDITABLE', label: `Edit (${drawerCounts.editable})` },
                        { id: 'READ_ONLY', label: `Locked (${drawerCounts.readOnly})` },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setDrawerFilter(tab.id)}
                        className={`rea-press rounded border px-1.5 py-1 transition-colors cursor-pointer ${
                          drawerFilter === tab.id
                            ? 'border-primary/50 bg-primary-container text-on-primary-container'
                            : 'border-outline-variant bg-surface text-ink-secondary hover:text-ink-primary'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
                  {renderTreeGroup('Editable XML', groupedTree.XML)}
                  {renderTreeGroup('Editable Text Assets', groupedTree.TEXT)}
                  {renderTreeGroup('Editable Smali', groupedTree.SMALI)}
                  {renderTreeGroup('Read-Only Artifacts', groupedTree.READ_ONLY, true)}
                  {filteredTree.length === 0 && (
                    <div className="px-2 py-4 text-center text-[11px] text-ink-secondary">
                      No artifacts match the current filter.
                    </div>
                  )}
                </div>
              </aside>
            </div>,
            document.body,
          )}

          {/* Main Workspace Area */}
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* Active Artifact Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant bg-surface-container/60 px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowMobileTree(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-outline-variant bg-surface px-2 py-1 text-[11px] font-medium text-ink-primary lg:hidden"
                >
                  <FolderTree className="h-3.5 w-3.5" />
                  Files
                </button>
                <span
                  className="truncate font-mono-code text-xs font-medium text-ink-primary"
                  title={activeArtifact?.artifactPath}
                >
                  {activeArtifact?.artifactPath}
                </span>
                {activeCapability && (
                  <StatusChip
                    label={activeCapability.canSave ? 'EDITABLE' : 'READ-ONLY'}
                    tone={activeCapability.canSave ? 'ready' : 'secondary'}
                  />
                )}
                {isDirty && (
                  <span className="rounded bg-caution-container px-1.5 py-0.5 text-[10px] font-semibold text-caution">
                    Unsaved
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={!activeCapability?.canSave || activeBuffer.past.length === 0}
                  className="rea-press rounded border border-outline-variant bg-surface p-1 text-ink-secondary hover:text-ink-primary disabled:opacity-40 cursor-pointer"
                  title="Undo"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleRedo}
                  disabled={!activeCapability?.canSave || activeBuffer.future.length === 0}
                  className="rea-press rounded border border-outline-variant bg-surface p-1 text-ink-secondary hover:text-ink-primary disabled:opacity-40 cursor-pointer"
                  title="Redo"
                >
                  <Redo2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowFind((v) => !v)}
                  className={`rea-press rounded border px-2 py-1 text-[11px] font-medium cursor-pointer ${
                    showFind
                      ? 'border-primary/50 bg-primary-container text-on-primary-container'
                      : 'border-outline-variant bg-surface text-ink-secondary hover:text-ink-primary'
                  }`}
                  title="Find & Replace"
                >
                  <Search className="h-3.5 w-3.5" />
                </button>
                {activeArtifact?.format === 'DECODED_XML' && (
                  <button
                    type="button"
                    onClick={handleOpenFormatPreview}
                    className="rea-press inline-flex items-center gap-1 rounded border border-outline-variant bg-surface px-2 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                    title="Preview explicit XML formatting (never runs automatically)"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Format Preview</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setConfirmDiscardOpen(true)}
                  disabled={!isDirty}
                  className="rea-press inline-flex items-center gap-1 rounded border border-outline-variant bg-surface px-2 py-1 text-[11px] font-medium text-ink-secondary hover:text-error disabled:opacity-40 cursor-pointer"
                  title="Discard unsaved changes"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Discard</span>
                </button>
                <button
                  type="button"
                  onClick={handleSaveActive}
                  disabled={!activeCapability?.canSave || !isDirty || blockingErrorsCount > 0 || saving}
                  className="rea-btn rea-btn-primary inline-flex items-center gap-1 rounded-md border border-transparent bg-primary px-2.5 py-1 text-[11px] font-semibold text-on-primary transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:border-outline-variant disabled:bg-surface-container disabled:text-ink-secondary cursor-pointer"
                  title={
                    !activeCapability?.canSave
                      ? 'Read-only format: saving is disabled'
                      : blockingErrorsCount > 0
                        ? 'Fix validation errors before saving'
                        : !isDirty
                          ? 'No unsaved changes'
                          : 'Save working-copy revision'
                  }
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? 'Saving…' : 'Save Revision'}
                </button>
              </div>
            </div>

            {/* Read-Only Explanation Banner */}
            {activeCapability && !activeCapability.canSave && (
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-outline-variant bg-surface-container px-3 py-2 text-xs text-ink-secondary">
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0 text-caution" />
                  <div className="min-w-0">
                    <span className="font-semibold text-ink-primary">{activeCapability.label}.</span>{' '}
                    {activeCapability.reason}
                  </div>
                </div>
                {matchingSmaliArtifact && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedId(matchingSmaliArtifact.artifactId);
                      setDiffLeftId('ORIGINAL');
                      setDiffRightId('CURRENT');
                      setActiveTab('EDITOR');
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/40 bg-primary-container px-2.5 py-1 text-[11px] font-semibold text-on-primary-container hover:opacity-90"
                  >
                    <Code2 className="h-3.5 w-3.5" />
                    Open Editable Smali
                  </button>
                )}
              </div>
            )}

            {/* Crash-Recovery Draft Banner */}
            {activeDraft && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-info/40 bg-info-container px-3 py-2 text-xs">
                <div className="flex items-center gap-2 text-info">
                  <Info className="h-4 w-4 shrink-0" />
                  <span>
                    Recoverable working-copy draft found from <strong>{formatTime(activeDraft.updatedAtEpochMs)}</strong>.
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleRecoverDraft(activeDraft)}
                    className="rounded bg-info/20 px-2 py-0.5 font-semibold text-info hover:bg-info/30"
                  >
                    Recover Draft
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDismissDraft(activeDraft)}
                    className="rounded border border-outline-variant px-2 py-0.5 text-ink-secondary hover:text-ink-primary"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {/* Find / Replace Bar with Live Preview */}
            {showFind && (
              <div className="border-b border-outline-variant bg-surface-low px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={findQuery}
                    onChange={(e) => setFindQuery(e.target.value)}
                    placeholder="Find…"
                    className="w-40 rounded border border-outline-variant bg-surface px-2 py-1 font-mono-code text-xs text-ink-primary focus:border-primary focus:outline-none sm:w-48"
                  />
                  {activeCapability?.canSave && (
                    <input
                      type="text"
                      value={replaceText}
                      onChange={(e) => setReplaceText(e.target.value)}
                      placeholder="Replace with…"
                      className="w-40 rounded border border-outline-variant bg-surface px-2 py-1 font-mono-code text-xs text-ink-primary focus:border-primary focus:outline-none sm:w-48"
                    />
                  )}
                  <label className="inline-flex items-center gap-1 text-[11px] text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={findCaseSensitive}
                      onChange={(e) => setFindCaseSensitive(e.target.checked)}
                    />
                    Aa
                  </label>
                  <label className="inline-flex items-center gap-1 text-[11px] text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={findUseRegex}
                      onChange={(e) => setFindUseRegex(e.target.checked)}
                    />
                    Regex
                  </label>
                  {findPreview && findPreview.ok && (
                    <span className="text-[11px] font-mono-code text-ink-secondary">
                      {findPreview.matchCount} match{findPreview.matchCount === 1 ? '' : 'es'}
                    </span>
                  )}
                  {findPreview && !findPreview.ok && (
                    <span className="text-[11px] text-error">{findPreview.message}</span>
                  )}
                  {activeCapability?.canSave && findPreview && findPreview.ok && findPreview.matchCount > 0 && (
                    <button
                      type="button"
                      onClick={() => updateBufferText(findPreview.replacedText)}
                      className="rounded bg-primary-container px-2 py-1 text-[11px] font-semibold text-on-primary-container hover:opacity-90"
                    >
                      Replace All ({findPreview.matchCount})
                    </button>
                  )}
                </div>
                {findPreview && findPreview.ok && findPreview.matches.length > 0 && (
                  <div className="mt-1.5 max-h-20 overflow-y-auto rounded border border-outline-variant/60 bg-surface px-2 py-1 font-mono-code text-[10px]">
                    {findPreview.matches.slice(0, 6).map((m, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleJumpToLine(m.line)}
                        className="block w-full truncate text-left text-ink-secondary hover:text-ink-primary"
                      >
                        <span className="mr-2 text-primary">L{m.line}:{m.column}</span>
                        {m.before.trim()}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Mode Tabs */}
            <div className="flex items-center gap-1 overflow-x-auto border-b border-outline-variant bg-surface-low px-3">
              {(
                [
                  { id: 'EDITOR', label: 'Editor', icon: Code2 },
                  { id: 'DIFF', label: 'Diff', icon: GitCompare },
                  { id: 'IMPACT', label: 'Impact', icon: AlertTriangle },
                  { id: 'HISTORY', label: `History (${activeHistory.length})`, icon: History },
                  { id: 'EVENTS', label: `Pt 13 Events (${allEvents.length})`, icon: Radio },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`rea-press inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    activeTab === id
                      ? 'border-primary text-primary'
                      : 'border-transparent text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>

            {/* Tab Body */}
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {/* EDITOR TAB (kept mounted via CSS hidden to preserve cursor/selection/scroll!) */}
                <div className={`min-h-0 flex-1 flex-col overflow-hidden ${activeTab === 'EDITOR' ? 'flex' : 'hidden'}`}>
                  <div className="relative flex min-h-0 flex-1 overflow-hidden bg-[#080d1a]">
                    {/* Line Number Gutter */}
                    <div
                      ref={gutterRef}
                      className="w-12 shrink-0 select-none overflow-hidden border-r border-slate-800 bg-[#0c1222] py-3 text-right font-mono-code tabular-nums text-[12px] leading-[1.6] text-slate-500"
                    >
                      {codeLines.map((_, idx) => {
                        const lineNum = idx + 1;
                        const diag = diagnosticLines.get(lineNum);
                        return (
                          <div
                            key={lineNum}
                            className={`pr-2 ${
                              diag === 'ERROR'
                                ? 'bg-red-500/20 font-semibold text-red-400'
                                : diag === 'WARN'
                                  ? 'bg-amber-500/15 text-amber-400'
                                  : ''
                            }`}
                          >
                            {lineNum}
                          </div>
                        );
                      })}
                    </div>

                    {/* Syntax Highlight Overlay + Transparent Textarea */}
                    <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
                      <pre
                        ref={highlightRef}
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre p-3 font-mono-code text-[12px] leading-[1.6]"
                      >
                        {codeLines.map((line, i) => {
                          const tokens = tokenizeCodeLine(line, syntaxMode);
                          return (
                            <div key={i}>
                              {tokens.length === 0 ? ' ' : tokens.map((tok, j) => (
                                <span key={j} className={tokenClassName(tok.kind)}>
                                  {tok.text}
                                </span>
                              ))}
                              {line.length === 0 ? '\u200b' : null}
                            </div>
                          );
                        })}
                      </pre>
                      <textarea
                        ref={textareaRef}
                        value={activeBuffer.present}
                        readOnly={!activeCapability?.canSave}
                        spellCheck={false}
                        autoCapitalize="off"
                        autoCorrect="off"
                        onScroll={syncScroll}
                        onClick={updateCursorFromTextarea}
                        onKeyUp={updateCursorFromTextarea}
                        onChange={(e) => {
                          updateBufferText(e.target.value);
                          updateCursorFromTextarea();
                        }}
                        className="absolute inset-0 h-full w-full resize-none overflow-auto whitespace-pre bg-transparent p-3 font-mono-code text-[12px] leading-[1.6] text-transparent caret-primary focus:outline-none selection:bg-primary/30"
                        aria-label="Code editor input"
                      />
                    </div>
                  </div>

                  {/* Editor Status Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant bg-surface-low px-3 py-1.5 text-[10px] font-mono-code tabular-nums text-ink-secondary">
                    <div className="flex flex-wrap items-center gap-3">
                      <span>Ln {cursorPos.line}, Col {cursorPos.col}</span>
                      <span>{validation?.encoding ?? 'UTF-8'}</span>
                      <span>{validation?.lineEnding ?? 'LF'}</span>
                      <span>{(validation?.byteSize ?? 0).toLocaleString()} bytes</span>
                      {activeCapability?.validatorId && (
                        <span className="hidden sm:inline">
                          {activeCapability.validatorId} v{activeCapability.validatorVersion}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {activeCapability?.canSave && (
                        <input
                          type="text"
                          value={saveNote}
                          onChange={(e) => setSaveNote(e.target.value)}
                          placeholder="Optional revision note…"
                          className="hidden w-48 rounded border border-outline-variant bg-surface px-2 py-0.5 text-[10px] text-ink-primary placeholder:text-ink-secondary sm:inline-block"
                        />
                      )}
                      {validation?.status === 'VALID' && (
                        <span className="inline-flex items-center gap-1 text-ready">
                          <CheckCircle2 className="h-3 w-3" /> Valid
                        </span>
                      )}
                      {validation?.status === 'VALID_WITH_WARNINGS' && (
                        <span className="inline-flex items-center gap-1 text-caution">
                          <AlertTriangle className="h-3 w-3" /> {warningsCount} warning(s)
                        </span>
                      )}
                      {validation?.status === 'INVALID' && activeCapability?.canSave && (
                        <span className="inline-flex items-center gap-1 text-error">
                          <AlertCircle className="h-3 w-3" /> {blockingErrorsCount} error(s)
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* DIFF TAB */}
                {activeTab === 'DIFF' && activeArtifact && (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="flex flex-wrap items-center gap-2 border-b border-outline-variant/70 bg-surface px-3 py-1.5 text-[11px]">
                      <label className="inline-flex items-center gap-1 text-ink-secondary">
                        Compare:
                        <select
                          value={diffLeftId}
                          onChange={(e) => setDiffLeftId(e.target.value)}
                          className="rounded border border-outline-variant bg-surface-low px-1.5 py-0.5 text-ink-primary"
                        >
                          <option value="ORIGINAL">Original (Immutable)</option>
                          {activeHistory.map((r) => (
                            <option key={r.revisionId} value={r.revisionId}>
                              Rev #{r.workingRevisionNumber} ({r.changeType})
                            </option>
                          ))}
                        </select>
                      </label>
                      <span className="text-ink-secondary">against</span>
                      <select
                        value={diffRightId}
                        onChange={(e) => setDiffRightId(e.target.value)}
                        className="rounded border border-outline-variant bg-surface-low px-1.5 py-0.5 text-ink-primary"
                      >
                        <option value="CURRENT">Current Working Copy</option>
                        <option value="ORIGINAL">Original (Immutable)</option>
                        {activeHistory.map((r) => (
                          <option key={r.revisionId} value={r.revisionId}>
                            Rev #{r.workingRevisionNumber} ({r.changeType})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="min-h-0 flex-1">
                      <DiffViewer
                        leftLabel={diffLeftLabel}
                        rightLabel={diffRightLabel}
                        leftContent={diffLeftContent}
                        rightContent={diffRightContent}
                      />
                    </div>
                  </div>
                )}

                {/* IMPACT TAB */}
                {activeTab === 'IMPACT' && (
                  <div key="IMPACT" className="rea-enter min-h-0 flex-1 overflow-y-auto p-4">
                    {!impactReport ? (
                      <EmptyState
                        icon={<Lock className="h-5 w-5" />}
                        title="Read-only artifact"
                        body="Impact analysis applies to editable working-copy formats (Decoded XML, Text Resources, Smali)."
                      />
                    ) : (
                      <div className="space-y-3">
                        <div className="rounded-lg border border-caution/40 bg-caution-container p-3 text-xs text-caution">
                          {impactReport.disclaimer}
                        </div>
                        {impactReport.items.map((item) => (
                          <div
                            key={item.id}
                            className="rea-surface-card rounded-lg border border-outline-variant bg-surface-low p-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono-code text-xs font-semibold text-ink-primary">
                                {item.label}
                              </span>
                              <StatusChip
                                label={item.certainty === 'CERTAIN' ? 'CERTAIN' : 'POSSIBLE IMPACT'}
                                tone={item.certainty === 'CERTAIN' ? 'info' : 'caution'}
                              />
                            </div>
                            <p className="mt-1 text-xs text-ink-secondary">{item.detail}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* HISTORY TAB */}
                {activeTab === 'HISTORY' && (
                  <div key="HISTORY" className="rea-enter min-h-0 flex-1 overflow-y-auto p-4">
                    {activeHistory.length === 0 ? (
                      <EmptyState
                        icon={<History className="h-5 w-5" />}
                        title="No working-copy revisions yet"
                        body="Make an edit and click Save Revision. Original APK bytes are never overwritten, and all revisions stay append-only."
                      />
                    ) : (
                      <div className="space-y-2">
                        {[...activeHistory].reverse().map((rev) => (
                          <div
                            key={rev.revisionId}
                            className="rounded-lg border border-outline-variant bg-surface-low p-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono-code text-xs font-bold text-primary">
                                  Rev #{rev.workingRevisionNumber}
                                </span>
                                <StatusChip
                                  label={rev.changeType}
                                  tone={rev.changeType === 'RESTORE' ? 'info' : 'ready'}
                                />
                                <span className="text-[11px] text-ink-secondary">
                                  {formatTime(rev.timestampEpochMs)}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDiffLeftId('ORIGINAL');
                                    setDiffRightId(rev.revisionId);
                                    setActiveTab('DIFF');
                                  }}
                                  className="rounded border border-outline-variant px-2 py-0.5 text-[11px] text-ink-secondary hover:text-ink-primary"
                                >
                                  Diff vs Orig
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleRestoreRevision(rev)}
                                  className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary-container px-2 py-0.5 text-[11px] font-medium text-on-primary-container hover:opacity-90"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Restore
                                </button>
                              </div>
                            </div>
                            <p className="mt-1 text-xs text-ink-primary">{rev.note}</p>
                            <div className="mt-1 flex flex-wrap gap-3 font-mono-code text-[10px] text-ink-secondary">
                              <span>hash: {rev.contentSha256.slice(0, 12)}</span>
                              <span>orig: {rev.originalSha256.slice(0, 8)}</span>
                              <span>{rev.byteSize.toLocaleString()} B</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* PART 13 CHANGE EVENTS TAB */}
                {activeTab === 'EVENTS' && (
                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    <div className="mb-3 rounded-lg border border-info/40 bg-info-container p-3 text-xs text-info">
                      <strong>Sync Contract Notice:</strong> Saving edits writes only to the isolated working copy. Running apps and live runtime processes are <strong>never</strong> automatically patched (<code className="font-mono-code">appliedToRunningProcess: false</code>).
                    </div>
                    {allEvents.length === 0 ? (
                      <EmptyState
                        icon={<Radio className="h-5 w-5" />}
                        title="No change events emitted yet"
                        body="Save a working-copy revision to emit a stable schema v1.0 change event for preview synchronization."
                      />
                    ) : (
                      <pre className="overflow-x-auto rounded-lg border border-outline-variant bg-[#080d1a] p-3 font-mono-code text-[11px] text-slate-100">
                        {JSON.stringify([...allEvents].reverse().slice(0, 10), null, 2)}
                      </pre>
                    )}
                  </div>
                )}
              </div>

              {/* Diagnostics Side Panel (desktop xl+) */}
              {showDiagnostics && (
                <aside className="hidden w-80 shrink-0 flex-col border-l border-outline-variant bg-surface-low xl:flex">
                  <div className="flex items-center justify-between border-b border-outline-variant/70 px-3 py-2">
                    <span className="text-xs font-semibold text-ink-primary">Validation Diagnostics</span>
                    <span className="font-mono-code text-[10px] text-ink-secondary">
                      {validation?.diagnostics.length ?? 0} item(s)
                    </span>
                  </div>
                  <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
                    {!validation || validation.diagnostics.length === 0 ? (
                      <div className="rounded-lg border border-ready/30 bg-ready-container p-3 text-xs text-ready">
                        No validation errors or warnings. Content is structurally valid.
                      </div>
                    ) : (
                      validation.diagnostics.map((d) => {
                        const isReadOnlyNotice = d.code === 'READ_ONLY_FORMAT';
                        return (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() => d.line && handleJumpToLine(d.line)}
                            className={`block w-full rounded-lg border p-2.5 text-left transition-colors ${
                              isReadOnlyNotice
                                ? 'border-outline-variant bg-surface hover:bg-surface-container'
                                : d.severity === 'ERROR'
                                  ? 'border-error/40 bg-error-container/50 hover:bg-error-container/70'
                                  : d.severity === 'WARN'
                                    ? 'border-caution/40 bg-caution-container/70 hover:bg-caution-container'
                                    : 'border-outline-variant bg-surface hover:bg-surface-container'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-[10px] font-semibold">
                              <span
                                className={
                                  isReadOnlyNotice
                                    ? 'text-caution'
                                    : d.severity === 'ERROR'
                                      ? 'text-error'
                                      : d.severity === 'WARN'
                                        ? 'text-caution'
                                        : 'text-info'
                                }
                              >
                                {isReadOnlyNotice ? 'READ-ONLY' : d.severity} • {d.code}
                              </span>
                              {d.line && (
                                <span className="font-mono-code text-ink-secondary">
                                  L{d.line}{d.column ? `:${d.column}` : ''}
                                </span>
                              )}
                            </div>
                            <p className="mt-1 text-xs font-medium text-ink-primary">{d.message}</p>
                            <p className="mt-1 text-[11px] text-ink-secondary">{d.explanation}</p>
                            {d.repairHint && (
                              <p className="mt-1 text-[10px] text-info">Hint: {d.repairHint}</p>
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                </aside>
              )}
            </div>

            {/* Compact Diagnostics Strip on non-xl screens when open */}
            {showDiagnostics && validation && validation.diagnostics.length > 0 && (
              <div className="max-h-36 overflow-y-auto border-t border-outline-variant bg-surface-low p-2 xl:hidden">
                <div className="space-y-1">
                  {validation.diagnostics.map((d) => {
                    const isReadOnlyNotice = d.code === 'READ_ONLY_FORMAT';
                    return (
                      <div
                        key={d.id}
                        className={`flex w-full items-center gap-2 rounded border px-2 py-1.5 text-[11px] ${
                          isReadOnlyNotice
                            ? 'border-outline-variant bg-surface'
                            : 'border-outline-variant/60 bg-surface'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => d.line && handleJumpToLine(d.line)}
                          className="flex min-w-0 flex-1 items-start gap-2 text-left"
                        >
                          <span
                            className={`shrink-0 font-mono-code font-bold ${
                              isReadOnlyNotice
                                ? 'text-caution'
                                : d.severity === 'ERROR'
                                  ? 'text-error'
                                  : d.severity === 'WARN'
                                    ? 'text-caution'
                                    : 'text-info'
                            }`}
                          >
                            {isReadOnlyNotice ? 'READ-ONLY' : d.line ? `L${d.line}` : d.severity}
                          </span>
                          <span className="min-w-0 flex-1 text-ink-primary">{d.message}</span>
                        </button>
                        {isReadOnlyNotice && matchingSmaliArtifact && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedId(matchingSmaliArtifact.artifactId);
                              setDiffLeftId('ORIGINAL');
                              setDiffRightId('CURRENT');
                              setActiveTab('EDITOR');
                            }}
                            className="shrink-0 rounded border border-primary/40 bg-primary-container px-2 py-0.5 text-[10px] font-semibold text-on-primary-container hover:opacity-90"
                          >
                            Edit Smali
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </main>
        </div>
      )}

      {/* Discard Confirmation */}
      <ConfirmDialog
        open={confirmDiscardOpen}
        title="Discard unsaved changes?"
        body={`Revert ${activeArtifact?.displayName ?? 'this file'} back to the latest saved working-copy revision and clear its recovery draft.`}
        confirmLabel="Discard"
        isDestructive
        onCancel={() => setConfirmDiscardOpen(false)}
        onConfirm={handleDiscard}
      />

      {/* Explicit XML Format Preview Modal (portaled to body) */}
      {formatPreviewModal.open && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Explicit XML Format Preview"
          className="rea-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setFormatPreviewModal({ open: false, formatted: '' });
          }}
        >
          <div className="rea-pop rea-surface-overlay flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-outline-variant bg-surface-low shadow-2xl">
            <div className="flex items-center justify-between border-b border-outline-variant px-4 py-3">
              <h3 className="text-sm font-semibold text-ink-primary">Explicit XML Format Preview</h3>
              <button
                type="button"
                aria-label="Close XML format preview"
                onClick={() => setFormatPreviewModal({ open: false, formatted: '' })}
                className="rea-press rounded p-1 text-ink-secondary hover:text-ink-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-4">
              {formatPreviewModal.error ? (
                <div className="rounded-lg border border-error/40 bg-error-container p-3 text-xs text-on-error-container">
                  Cannot format invalid XML: {formatPreviewModal.error}
                </div>
              ) : (
                <>
                  <p className="mb-2 text-xs text-ink-secondary">
                    Formatting never happens silently on save. Review the preview below before applying it to your working copy.
                  </p>
                  <pre className="overflow-x-auto rounded-lg border border-outline-variant bg-[#080d1a] p-3 font-mono-code text-[11px] text-slate-100">
                    {formatPreviewModal.formatted}
                  </pre>
                </>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-outline-variant px-4 py-3">
              <button
                type="button"
                onClick={() => setFormatPreviewModal({ open: false, formatted: '' })}
                className="rea-press rounded-md border border-outline-variant px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
              >
                Cancel
              </button>
              {!formatPreviewModal.error && (
                <button
                  type="button"
                  onClick={() => {
                    updateBufferText(formatPreviewModal.formatted);
                    setFormatPreviewModal({ open: false, formatted: '' });
                    showSnackbar('Applied explicit XML formatting to working copy (not yet saved).');
                  }}
                  className="rea-btn rea-btn-primary rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary hover:opacity-90 cursor-pointer"
                >
                  Apply Formatting
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

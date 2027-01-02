import type {
  ActivityEventRecord,
  AnalysisJobRecord,
  DecompiledClassRecord,
  DecompilerProjectData,
  EditableArtifactFormat,
  ExtractionReport,
  InspectorProject,
  LogEntry,
  LogLevel,
  SearchMatchMode,
  SearchScope,
  SecurityLimits,
  WorkingCopyRevision,
} from '../../core/models';
import { inspectCapabilities } from '../../core/capabilities';
import { editorStorage } from '../../core/editorStorage';
import { liveUpdateStorage } from '../../core/liveUpdateStorage';
import { localStore } from '../../core/storage';
import { createSecurityLimitsFromPreset } from '../../core/security';
import { analyzeManifestAndPermissions, parseSqliteStatic, runReadOnlySqliteInspectQuery } from '../../engines/advancedInspectionEngine';
import { compareApkPackages } from '../../engines/apkCompareEngine';
import {
  DEFAULT_ON_DEMAND_ENTRY_MAX_BYTES,
  normalizeArchiveLookupPath,
  readProjectArchiveEntry,
} from '../../engines/apkEngine';
import { decodeBinaryXmlToString, isBinaryXml } from '../../engines/binaryXmlDecoder';
import { buildStaticCallGraph, extractBoundedNeighborhood } from '../../engines/callGraphEngine';
import { runDecompilationWithWorker } from '../../engines/decompilerWorkerClient';
import { runArtifactExtractionWithWorker } from '../../engines/extractionWorkerClient';
import {
  EDIT_CAPABILITY_MATRIX,
  computeSha256Hex,
  detectArtifactFormat,
} from '../../engines/editorEngine';
import { parseElfStatic } from '../../engines/elfInspectorEngine';
import { buildSearchIndex, executeIndexedSearch } from '../../engines/explorerEngine';
import {
  buildUpdateRequestFromRevisions,
  executeLiveUpdateTransaction,
  planLiveUpdate,
} from '../../engines/liveUpdateEngine';
import {
  DEFAULT_DEVICE_PROFILE,
  compileLayoutToIr,
  detectPackerStubIndicators,
  discoverPreviewScreens,
} from '../../engines/previewEngine';
import { evaluateRebuildPreflight } from '../../engines/rebuildPipelineEngine';
import { evaluateStaticSecurityFindings, summarizeSecurityPosture } from '../../engines/securityPostureEngine';
import { runTestingLabSuite } from '../../engines/testingLabEngine';
import type { AppRoute } from '../../state/AppStateContext';
import {
  cloneGitRepository,
  fetchGitStatus,
  fetchProviderRepos,
  listClonedGitFiles,
  pullGitRepository,
  pushBulkFilesInChunks,
  pushClonedGitChanges,
  readClonedGitFile,
  writeClonedGitFile,
  type GitProvider,
} from '../git/gitClient';
import {
  DEFAULT_GITHUB_EXPORT_OPTIONS,
  buildGitHubExportBundle,
  formatExportChecklistMarkdown,
  type GitHubExportOptions,
} from '../github/githubExportBuilder';
import { collectGitHubExportExtras } from '../github/githubExportExtras';
import {
  getCodespaceStatusClient,
  getCodespaceWorkerHealthClient,
  listCodespacesClient,
  resolveCodespaceAuthHeaders,
  resolveCodespaceAuthToken,
  runCodespaceWorkerStageClient,
  startCodespaceClient,
  stopCodespaceClient,
  type CodespaceAuthTokenProvider,
} from '../github/codespacesClient';
import {
  downloadAndVerifyCodespaceArtifact,
  saveBytesAsBrowserDownload,
  uploadApkBytesToCodespace,
} from '../github/codespacesArtifactBridge';
import {
  buildTeamRunHistoryEntry,
  loadTeamRunHistory,
  upsertTeamRunHistory,
  upsertTeamRunHistoryStubs,
  type TeamRunHistoryEntry,
} from './multiAgent/teamHistoryStore';
import type { MultiAgentRunSnapshot } from './multiAgent/multiAgentClient';
import type { RunRecord } from './multiAgent/types';
import { resolveAiApiUrl } from './reaAgentClient';
import {
  assessJsDecompileCompleteness,
  tryRouteDecompileToNativeBaksmali,
  type MobileBaksmaliEscalationResult,
} from '../apkBuild/mobileDecompileRouter';
import {
  createNativeApkBuildBridge,
  type NativeApkBuildBridge,
} from '../apkBuild/nativeApkBuildBridge';
import {
  normalizeAndValidateStageArgs,
  persistVerifiedApkToBuildHistory,
  uploadWorkingCopyOverlayToCodespace,
  validateDownloadedApkBytes,
} from './codespaceToolHelpers';
import type { BuildPersistenceStore } from '../apkBuild/buildPersistenceStore';
import { REA_EDITABLE_FORMATS, redactPotentialSecrets, truncateToolText } from './reaAgentTools';

export interface ReaToolExecutionContext {
  projects: InspectorProject[];
  selectedProjectId: string | null;
  activeProjectIdRef?: { current: string | null };
  logs: LogEntry[];
  jobs?: AnalysisJobRecord[];
  activity?: ActivityEventRecord[];
  securityLimits?: SecurityLimits;
  navigate: (next: AppRoute) => void;
  selectProject: (projectId: string | null) => void;
  upsertProject?: (project: InspectorProject) => void;
  recordJob?: (job: AnalysisJobRecord) => void;
  nativeBuildBridge?: NativeApkBuildBridge;
  /** Optional override for reading source APK archive bytes (defaults to localStore.getProjectArchive). */
  loadProjectApkBytes?: (project: InspectorProject) => Promise<Uint8Array | null | undefined>;
  recordActivity: (title: string, detail: string) => void;
  appendLog: (level: LogLevel, tag: string, message: string, diagnosticId?: string) => LogEntry | null;
  showSnackbar: (message: string) => void;
  onToolProgress?: (statusText: string) => void;
  /** Optional structured progress callback for long-running transfers. */
  onToolProgressDetail?: (detail: { message: string; percent?: number }) => void;
  signal?: AbortSignal;
  /** Optional caller auth token provider (Firebase ID token or in-memory Team AI session token). */
  getAuthToken?: CodespaceAuthTokenProvider;
  /** Optional build persistence store override for build-history writes on APK download. */
  buildPersistence?: BuildPersistenceStore;
  /** Trusted runtime caller identity for rebuild attribution (never read from model tool args). */
  caller?: 'chat_ai' | 'team_ai';
  /** Optional live Multi-Agent Team backend hooks so Chat AI can fetch fresh server runs/reports. */
  teamRunProvider?: {
    listRuns?: () => Promise<RunRecord[]>;
    getRunSnapshot?: (runId: string) => Promise<MultiAgentRunSnapshot | null>;
  };
}

export interface ReaToolExecutionResult {
  ok: boolean;
  summary: string;
  data: unknown;
  deferredRoute?: AppRoute;
  mutated?: {
    kind: 'EDIT' | 'RESTORE' | 'NAVIGATE' | 'NAVIGATE_SUGGESTION' | 'EXTRACT' | 'DECOMPILE' | 'LIVE_UPDATE' | 'SELECT_PROJECT';
    projectId?: string;
    artifactPath?: string;
    artifactId?: string;
    revisionNumber?: number;
    screen?: string;
    route?: AppRoute;
  };
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(min, Math.min(max, n));
}

function sliceLines(text: string, startLine = 1, maxLines = 220): {
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
} {
  const lines = text.split(/\r?\n/);
  const totalLines = lines.length;
  const safeStart = Math.max(1, Math.min(startLine, Math.max(1, totalLines)));
  const safeCount = Math.max(1, Math.min(maxLines, 500));
  const slice = lines.slice(safeStart - 1, safeStart - 1 + safeCount);
  const numbered = slice.map((l, idx) => `${safeStart + idx}: ${l}`).join('\n');
  const endLine = safeStart - 1 + slice.length;
  const { text: capped, truncated: charTruncated } = truncateToolText(numbered, 14000);
  return {
    content: capped,
    startLine: safeStart,
    endLine,
    totalLines,
    truncated: endLine < totalLines || charTruncated,
  };
}

function getCurrentProjectId(ctx: ReaToolExecutionContext): string | null {
  return ctx.activeProjectIdRef?.current ?? ctx.selectedProjectId;
}

function setCurrentProjectId(ctx: ReaToolExecutionContext, projectId: string | null): void {
  if (ctx.activeProjectIdRef) ctx.activeProjectIdRef.current = projectId;
  ctx.selectProject(projectId);
}

function resolveProject(ctx: ReaToolExecutionContext, requestedId?: unknown): InspectorProject | null {
  const req = typeof requestedId === 'string' && requestedId.trim() ? requestedId.trim() : null;
  if (req) {
    const exact = ctx.projects.find((p) => p.id === req);
    if (exact) return exact;
    const reqLower = req.toLowerCase();
    return (
      ctx.projects.find(
        (p) =>
          p.name.toLowerCase() === reqLower ||
          (p.packageNameHint ?? '').toLowerCase() === reqLower,
      ) ?? null
    );
  }
  const activeId = getCurrentProjectId(ctx);
  if (activeId) {
    const found = ctx.projects.find((p) => p.id === activeId);
    if (found) return found;
  }
  if (ctx.projects.length === 1) {
    return ctx.projects[0];
  }
  return null;
}

function getEffectiveLimits(ctx: ReaToolExecutionContext): SecurityLimits {
  return ctx.securityLimits ?? createSecurityLimitsFromPreset('STANDARD');
}

async function ensureExtraction(
  ctx: ReaToolExecutionContext,
  project: InspectorProject,
  forceRerun = false,
): Promise<{ ok: true; report: ExtractionReport; autoRan: boolean } | { ok: false; error: string }> {
  if (!forceRerun) {
    const existing = await localStore.getExtractionReport(project.id);
    if (existing) return { ok: true, report: existing, autoRan: false };
  }

  ctx.onToolProgress?.(`Extracting ${project.name}…`);
  const outcome = await runArtifactExtractionWithWorker(
    project,
    getEffectiveLimits(ctx),
    (percent, detail) => {
      ctx.onToolProgress?.(`Extracting (${Math.round(percent)}%): ${detail}`);
    },
    ctx.signal,
  );
  if (!outcome.ok) {
    return {
      ok: false,
      error: outcome.cancelled ? 'Extraction cancelled by user.' : outcome.error.userMessage,
    };
  }

  const report = outcome.report;
  ctx.upsertProject?.({
    ...project,
    latestExtractionStatus: report.status,
    latestExtractionVersion: report.extractionVersion,
    analysisStatus: project.analysisStatus === 'NOT_ANALYZED' ? 'INDEXED' : project.analysisStatus,
    packageNameHint: report.manifestOverview?.packageName ?? project.packageNameHint,
    minSdkVersion: report.manifestOverview?.minSdkVersion ?? project.minSdkVersion,
    targetSdkVersion: report.manifestOverview?.targetSdkVersion ?? project.targetSdkVersion,
    appLabel: report.manifestOverview?.appLabel ?? project.appLabel,
  });
  // Keep in-memory reference synced for subsequent steps in the same turn
  project.latestExtractionStatus = report.status;
  project.latestExtractionVersion = report.extractionVersion;
  if (report.manifestOverview?.packageName) project.packageNameHint = report.manifestOverview.packageName;
  if (report.manifestOverview?.minSdkVersion != null) project.minSdkVersion = report.manifestOverview.minSdkVersion;
  if (report.manifestOverview?.targetSdkVersion != null) project.targetSdkVersion = report.manifestOverview.targetSdkVersion;
  if (report.manifestOverview?.appLabel) project.appLabel = report.manifestOverview.appLabel;

  ctx.recordJob?.({
    jobId: `ext_ai_${Date.now().toString(36)}`,
    projectId: project.id,
    projectName: project.name,
    sessionType: 'STATIC_ANALYSIS',
    jobType: `EXTRACTION_V${report.extractionVersion}`,
    stateKind: 'SUCCEEDED',
    completedAtEpochMs: Date.now(),
    createdAtEpochMs: Date.now(),
    updatedAtEpochMs: Date.now(),
  });
  ctx.recordActivity('AI Extracted Artifacts', `${project.name} v${report.extractionVersion}: ${report.totalEntries} entries indexed.`);
  ctx.appendLog('INFO', 'AiAgent', `Extracted ${report.totalEntries} entries for ${project.name} (v${report.extractionVersion})`);

  return { ok: true, report, autoRan: true };
}

async function ensureDecompilation(
  ctx: ReaToolExecutionContext,
  project: InspectorProject,
  forceRerun = false,
): Promise<{ ok: true; data: DecompilerProjectData; extraction: ExtractionReport; autoRan: boolean; autoExtracted: boolean } | { ok: false; error: string }> {
  const extRes = await ensureExtraction(ctx, project, false);
  if (!extRes.ok) return { ok: false, error: extRes.error };

  if (!forceRerun) {
    const existing = await localStore.getDecompilerData(project.id);
    if (existing) {
      return { ok: true, data: existing, extraction: extRes.report, autoRan: false, autoExtracted: extRes.autoRan };
    }
  }

  ctx.onToolProgress?.(`Decompiling ${project.name}…`);
  const mappings = localStore.getMappings(project.id);
  const activeMapping = mappings.find((m) => m.isActive) ?? null;

  const data = await runDecompilationWithWorker(
    project,
    extRes.report,
    activeMapping,
    getEffectiveLimits(ctx),
    forceRerun,
    (percent, detail) => {
      ctx.onToolProgress?.(`Decompiling (${Math.round(percent)}%): ${detail}`);
    },
    {
      nativeBuildBridge: ctx.nativeBuildBridge ?? createNativeApkBuildBridge(),
      autoEscalateNativeBaksmali: true,
    },
  );

  ctx.recordJob?.({
    jobId: data.job.jobId,
    projectId: project.id,
    projectName: project.name,
    sessionType: 'STATIC_ANALYSIS',
    jobType: 'DEX_DECOMPILE',
    stateKind: 'SUCCEEDED',
    completedAtEpochMs: Date.now(),
    createdAtEpochMs: Date.now(),
    updatedAtEpochMs: Date.now(),
  });
  ctx.recordActivity(
    'AI Decompiled APK',
    `${data.job.decompiledClassCount} classes and ${data.job.decodedResourceCount} resources decoded for ${project.name}.`,
  );
  ctx.appendLog('INFO', 'AiAgent', `Decompiled ${project.name}: ${data.job.decompiledClassCount} classes, ${data.job.decodedResourceCount} resources`);

  return { ok: true, data, extraction: extRes.report, autoRan: true, autoExtracted: extRes.autoRan };
}

function makeArtifactIdForPath(artifactPath: string): string {
  if (artifactPath.startsWith('smali:')) {
    return `smali:${artifactPath.slice('smali:'.length)}`;
  }
  return `file:${artifactPath}`;
}

function findClassByIdentifier(
  classes: DecompiledClassRecord[],
  identifier: string,
): DecompiledClassRecord | undefined {
  const q = identifier.trim();
  if (!q) return undefined;
  const qLower = q.toLowerCase();
  return (
    classes.find((c) => c.classId === q) ??
    classes.find((c) => c.descriptor === q) ??
    classes.find((c) => c.effectiveDisplayName.toLowerCase() === qLower) ??
    classes.find((c) => c.simpleName.toLowerCase() === qLower) ??
    classes.find(
      (c) =>
        c.descriptor.toLowerCase().includes(qLower) ||
        c.effectiveDisplayName.toLowerCase().includes(qLower),
    )
  );
}

async function getLatestRevisionMap(projectId: string): Promise<Map<string, WorkingCopyRevision>> {
  const revisions = await editorStorage.getRevisions(projectId);
  const map = new Map<string, WorkingCopyRevision>();
  for (const rev of revisions) {
    map.set(rev.artifactPath, rev);
  }
  return map;
}

async function readArtifactWithOverlay(
  ctx: ReaToolExecutionContext,
  project: InspectorProject,
  artifactPath: string,
): Promise<{
  ok: true;
  artifactId: string;
  artifactPath: string;
  format: EditableArtifactFormat;
  originalContent: string;
  currentContent: string;
  originalSha256: string;
  latestRevision: WorkingCopyRevision | null;
} | {
  ok: false;
  error: string;
}> {
  const projectId = project.id;
  const cleanPath = artifactPath.trim();
  const extEnsured = await ensureExtraction(ctx, project, false);
  const ext = extEnsured.ok ? extEnsured.report : null;
  let dec = await localStore.getDecompilerData(projectId);
  const needsDecompile = cleanPath.startsWith('smali:') || cleanPath.toLowerCase().endsWith('.xml');
  if (!dec && needsDecompile && extEnsured.ok) {
    const decEnsured = await ensureDecompilation(ctx, project, false);
    if (decEnsured.ok) dec = decEnsured.data;
  }
  const revisions = await getLatestRevisionMap(projectId);

  // Case 1: Smali class (`smali:Lpkg/Class;` or matching descriptor)
  if (cleanPath.startsWith('smali:')) {
    const desc = cleanPath.slice('smali:'.length).trim();
    if (!dec) return { ok: false, error: 'Decompiler data is unavailable for this project.' };
    const cls = findClassByIdentifier(dec.classes, desc);
    if (!cls) return { ok: false, error: `Class not found for identifier: ${desc}` };
    const canonicalPath = `smali:${cls.descriptor}`;
    const latest = revisions.get(canonicalPath) ?? null;
    const originalContent = cls.smaliCode;
    return {
      ok: true,
      artifactId: makeArtifactIdForPath(canonicalPath),
      artifactPath: canonicalPath,
      format: 'SMALI',
      originalContent,
      currentContent: latest ? latest.content : originalContent,
      originalSha256: await computeSha256Hex(originalContent),
      latestRevision: latest,
    };
  }

  // Validate and normalize non-smali archive paths strictly against traversal
  // (also strips accidental `extracted/vN/` or leading `./` prefixes).
  const pathCheck = normalizeArchiveLookupPath(cleanPath, createSecurityLimitsFromPreset('STANDARD'));
  if (!pathCheck.ok) {
    return { ok: false, error: `Unsafe artifact path rejected: ${pathCheck.reason}` };
  }
  const normalizedPath = pathCheck.normalizedPath;

  const latest = revisions.get(normalizedPath) ?? revisions.get(cleanPath) ?? null;

  // Case 2: AndroidManifest.xml
  if (normalizedPath === 'AndroidManifest.xml') {
    let originalContent = ext?.manifestOverview?.decodedXml ?? '';
    if (!originalContent) {
      const fetched = await readProjectArchiveEntry(project, normalizedPath, {
        maxEntryBytes: DEFAULT_ON_DEMAND_ENTRY_MAX_BYTES,
      });
      if (fetched.bytes) {
        originalContent = isBinaryXml(fetched.bytes)
          ? decodeBinaryXmlToString(fetched.bytes).xml
          : new TextDecoder().decode(fetched.bytes);
      }
    }
    if (!originalContent) {
      return { ok: false, error: 'Decoded AndroidManifest.xml is not available for this project.' };
    }
    return {
      ok: true,
      artifactId: makeArtifactIdForPath(normalizedPath),
      artifactPath: normalizedPath,
      format: 'DECODED_XML',
      originalContent,
      currentContent: latest ? latest.content : originalContent,
      originalSha256: await computeSha256Hex(originalContent),
      latestRevision: latest,
    };
  }

  // Case 3: Decoded XML document in decompiler cache
  const xmlDoc = dec?.xmlDocuments.find((d) => d.path === normalizedPath);
  if (xmlDoc) {
    return {
      ok: true,
      artifactId: makeArtifactIdForPath(normalizedPath),
      artifactPath: normalizedPath,
      format: 'DECODED_XML',
      originalContent: xmlDoc.content,
      currentContent: latest ? latest.content : xmlDoc.content,
      originalSha256: await computeSha256Hex(xmlDoc.content),
      latestRevision: latest,
    };
  }

  // Case 4: Extracted cache or on-demand read from immutable APK archive
  const fetched = await readProjectArchiveEntry(project, normalizedPath, {
    maxEntryBytes: DEFAULT_ON_DEMAND_ENTRY_MAX_BYTES,
  });
  if (fetched.rejected) {
    return { ok: false, error: `Unsafe artifact path rejected: ${cleanPath}` };
  }
  if (fetched.oversized) {
    return {
      ok: false,
      error: `Artifact "${normalizedPath}" exceeds the ${(DEFAULT_ON_DEMAND_ENTRY_MAX_BYTES / (1024 * 1024)).toFixed(0)} MB text read/edit limit.`,
    };
  }
  const bytes = fetched.bytes;
  if (!bytes) {
    const hint = fetched.archiveMissing
      ? 'Source APK archive is unavailable in local storage.'
      : 'Entry was not found in the APK archive or extracted cache.';
    return { ok: false, error: `Could not read "${normalizedPath}". ${hint}` };
  }

  const format = detectArtifactFormat(normalizedPath);
  if (isBinaryXml(bytes)) {
    const decoded = decodeBinaryXmlToString(bytes).xml;
    return {
      ok: true,
      artifactId: makeArtifactIdForPath(normalizedPath),
      artifactPath: normalizedPath,
      format: 'DECODED_XML',
      originalContent: decoded,
      currentContent: latest ? latest.content : decoded,
      originalSha256: await computeSha256Hex(decoded),
      latestRevision: latest,
    };
  }

  if (!REA_EDITABLE_FORMATS.has(format)) {
    const extraHint =
      format === 'JAVA_LIKE_RECONSTRUCTED'
        ? ' Use read_class_code or edit the matching smali:<descriptor> artifact instead.'
        : '';
    return {
      ok: false,
      error: `Artifact "${normalizedPath}" is ${EDIT_CAPABILITY_MATRIX[format].label} and cannot be read/edited as text.${extraHint}`,
    };
  }

  const sampleLen = Math.min(bytes.byteLength, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) {
      return {
        ok: false,
        error: `Artifact "${normalizedPath}" contains binary NUL bytes and cannot be read or edited as UTF-8 text.`,
      };
    }
  }

  const originalContent = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return {
    ok: true,
    artifactId: makeArtifactIdForPath(normalizedPath),
    artifactPath: normalizedPath,
    format,
    originalContent,
    currentContent: latest ? latest.content : originalContent,
    originalSha256: await computeSha256Hex(originalContent),
    latestRevision: latest,
  };
}

function summarizeRevision(rev: WorkingCopyRevision) {
  return {
    revisionId: rev.revisionId,
    workingRevisionNumber: rev.workingRevisionNumber,
    artifactId: rev.artifactId,
    artifactPath: rev.artifactPath,
    format: rev.format,
    changeType: rev.changeType,
    validationStatus: rev.validationStatus,
    diagnosticsCount: rev.diagnosticsCount,
    byteSize: rev.byteSize,
    contentSha256: rev.contentSha256.slice(0, 16),
    note: rev.note,
    timestampEpochMs: rev.timestampEpochMs,
  };
}

function buildNavRoute(screen: string, projectId: string | null, artifactId?: string): AppRoute | null {
  const pid = projectId ?? undefined;
  switch (screen) {
    case 'home': return { name: 'home' };
    case 'projects': return { name: 'projects' };
    case 'workspace': return { name: 'workspace' };
    case 'history': return { name: 'history' };
    case 'ai': return { name: 'ai' };
    case 'settings': return { name: 'settings' };
    case 'diagnostics': return { name: 'diagnostics' };
    case 'import': return { name: 'import' };
    case 'installed_apps': return { name: 'installed_apps' };
    case 'compare': return { name: 'compare', leftProjectId: pid };
    case 'local_execution': return { name: 'local_execution', projectId: pid };
    case 'project_detail': return pid ? { name: 'project_detail', projectId: pid } : null;
    case 'decompiler': return pid ? { name: 'decompiler', projectId: pid } : null;
    case 'explorer': return pid ? { name: 'explorer', projectId: pid, documentId: artifactId } : null;
    case 'editor': return pid ? { name: 'editor', projectId: pid, initialArtifactId: artifactId } : null;
    case 'call_graph': return pid ? { name: 'call_graph', projectId: pid } : null;
    case 'preview_lab': return pid ? { name: 'preview_lab', projectId: pid } : null;
    case 'preview': return pid ? { name: 'preview', projectId: pid, documentId: artifactId } : null;
    case 'actual_preview': return pid ? { name: 'actual_preview', projectId: pid } : null;
    case 'runtime_monitor': return pid ? { name: 'runtime_monitor', projectId: pid } : null;
    case 'live_update': return pid ? { name: 'live_update', projectId: pid } : null;
    case 'advanced_tools': return pid ? { name: 'advanced_tools', projectId: pid } : null;
    default: return null;
  }
}

export async function executeReaTool(
  ctx: ReaToolExecutionContext,
  toolName: string,
  rawArgs: Record<string, unknown>,
): Promise<ReaToolExecutionResult> {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  try {
    switch (toolName) {
      case 'list_projects': {
        const list = ctx.projects.map((p) => ({
          id: p.id,
          name: p.name,
          packageName: p.packageNameHint,
          versionName: p.versionName,
          versionCode: p.versionCode,
          containerType: p.containerType,
          byteSize: p.fileMetadata.byteSize,
          validationStatus: p.validationStatus,
          analysisStatus: p.analysisStatus,
          latestExtractionStatus: p.latestExtractionStatus,
          isSelected: p.id === getCurrentProjectId(ctx),
          lastOpenedAtEpochMs: p.lastOpenedAtEpochMs,
        }));
        return {
          ok: true,
          summary: `Found ${list.length} imported project${list.length === 1 ? '' : 's'}.`,
          data: { total: list.length, selectedProjectId: getCurrentProjectId(ctx), projects: list },
        };
      }

      case 'select_project': {
        const reqId = asString(args.projectId).trim();
        const reqIdLower = reqId.toLowerCase();
        const query = asString(args.query).trim().toLowerCase();
        const match =
          (reqId
            ? ctx.projects.find((p) => p.id === reqId) ??
              ctx.projects.find(
                (p) =>
                  p.name.toLowerCase() === reqIdLower ||
                  (p.packageNameHint ?? '').toLowerCase() === reqIdLower,
              )
            : undefined) ??
          (query
            ? ctx.projects.find(
                (p) =>
                  p.name.toLowerCase().includes(query) ||
                  (p.packageNameHint ?? '').toLowerCase().includes(query) ||
                  p.id.toLowerCase().includes(query),
              )
            : undefined) ??
          (!reqId && !query && ctx.projects.length === 1 ? ctx.projects[0] : undefined);
        if (!match) {
          return {
            ok: false,
            summary: 'Project not found.',
            data: {
              error: 'No matching project found.',
              availableProjects: ctx.projects.map((p) => ({ id: p.id, name: p.name, packageName: p.packageNameHint })),
            },
          };
        }
        setCurrentProjectId(ctx, match.id);
        return {
          ok: true,
          summary: `Selected project "${match.name}".`,
          data: { selectedProjectId: match.id, name: match.name, packageName: match.packageNameHint },
          mutated: { kind: 'SELECT_PROJECT', projectId: match.id },
        };
      }

      case 'run_artifact_extraction': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'Import or select an APK project first.' } };
        const forceRerun = Boolean(args.forceRerun);
        const res = await ensureExtraction(ctx, project, forceRerun);
        if (!res.ok) return { ok: false, summary: 'Extraction failed.', data: { error: res.error } };
        setCurrentProjectId(ctx, project.id);
        return {
          ok: true,
          summary: `${res.autoRan ? 'Extracted' : 'Loaded existing extraction for'} ${project.name} (${res.report.totalEntries} entries).`,
          data: {
            projectId: project.id,
            autoRan: res.autoRan,
            status: res.report.status,
            extractionVersion: res.report.extractionVersion,
            totalEntries: res.report.totalEntries,
            totalUncompressedBytes: res.report.totalUncompressedBytes,
            categoryCounts: res.report.categoryCounts,
            warningsCount: res.report.warnings.length,
            manifestSummary: res.report.manifestOverview
              ? {
                  packageName: res.report.manifestOverview.packageName,
                  versionName: res.report.manifestOverview.versionName,
                  minSdkVersion: res.report.manifestOverview.minSdkVersion,
                  targetSdkVersion: res.report.manifestOverview.targetSdkVersion,
                  permissionsCount: res.report.manifestOverview.permissions.length,
                  componentsCount: res.report.manifestOverview.components.length,
                }
              : null,
          },
          mutated: { kind: 'EXTRACT', projectId: project.id },
        };
      }

      case 'run_decompilation': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'Import or select an APK project first.' } };
        const forceRerun = Boolean(args.forceRerun);
        const res = await ensureDecompilation(ctx, project, forceRerun);
        if (!res.ok) return { ok: false, summary: 'Decompilation failed.', data: { error: res.error } };
        setCurrentProjectId(ctx, project.id);
        return {
          ok: true,
          summary: `${res.autoRan ? 'Decompiled' : 'Loaded decompiled cache for'} ${project.name} (${res.data.job.totalClassCount} classes, ${res.data.job.decodedResourceCount} resources).`,
          data: {
            projectId: project.id,
            autoExtracted: res.autoExtracted,
            autoRan: res.autoRan,
            cacheHit: res.data.job.cacheHit,
            status: res.data.job.status,
            totalDexCount: res.data.job.totalDexCount,
            totalClassCount: res.data.job.totalClassCount,
            decompiledClassCount: res.data.job.decompiledClassCount,
            totalMethodCount: res.data.job.totalMethodCount,
            decodedResourceCount: res.data.job.decodedResourceCount,
            xmlDocumentsCount: res.data.xmlDocuments.length,
            warnings: res.data.job.warnings.slice(0, 12),
          },
          mutated: { kind: 'DECOMPILE', projectId: project.id },
        };
      }

      case 'sync_live_update_preview': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const allRevs = await editorStorage.getRevisions(project.id);
        const latestMap = new Map<string, WorkingCopyRevision>();
        for (const rev of allRevs) latestMap.set(rev.artifactPath, rev);
        const latestRevisions = [...latestMap.values()];
        if (latestRevisions.length === 0) {
          return { ok: true, summary: 'No working-copy revisions to sync yet.', data: { syncedCount: 0 } };
        }
        const request = buildUpdateRequestFromRevisions(
          project.id,
          'RECONSTRUCTED_PREVIEW',
          `${project.name} Reconstructed Preview`,
          false,
          latestRevisions,
        );
        const { plan, provider } = planLiveUpdate(request);
        const res = await executeLiveUpdateTransaction(plan, request, provider, liveUpdateStorage);
        ctx.recordActivity(
          'AI Live Update Sync',
          `Synced ${res.appliedArtifactIds.length} working-copy artifact(s) to Reconstructed Preview (${res.state}).`,
        );
        const summaryText =
          res.state === 'REBUILD_REQUIRED'
            ? `Live Update sync skipped: ${latestRevisions.length} working-copy edit(s) require a full APK rebuild (not preview-reloadable).`
            : `Live Update sync ${res.state}: ${res.appliedArtifactIds.length} applied, ${res.failedArtifactIds.length} skipped/failed.`;
        return {
          ok: res.state === 'SUCCEEDED' || res.state === 'PARTIALLY_APPLIED' || res.state === 'REBUILD_REQUIRED',
          summary: summaryText,
          data: {
            state: res.state,
            outcome: res.outcome,
            appliedArtifactIds: res.appliedArtifactIds,
            failedArtifactIds: res.failedArtifactIds,
            diagnostics: res.diagnostics,
            transactionId: res.transactionId,
          },
          mutated: { kind: 'LIVE_UPDATE', projectId: project.id },
        };
      }

      case 'run_rebuild_preflight': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const allRevs = await editorStorage.getRevisions(project.id);
        const latestMap = new Map<string, WorkingCopyRevision>();
        for (const rev of allRevs) latestMap.set(rev.artifactPath, rev);
        const latestRevisions = [...latestMap.values()];
        const preflight = evaluateRebuildPreflight({
          projectId: project.id,
          sourceApkSha256: project.fileMetadata.sha256Hex ?? '',
          sourcePackageName: project.packageNameHint ?? null,
          sourceSigningCertSha256: null,
          revisions: latestRevisions,
          signingProfile: null,
        });
        const diagnostics = [...preflight.diagnostics];
        const signingProfileRequired = diagnostics.some((d) => d.code === 'SIGNING_PROFILE_REQUIRED');
        const invalidRevisions: string[] = [];
        const supportedFormats = new Set<EditableArtifactFormat>(['DECODED_XML', 'TEXT_RESOURCE', 'SMALI']);
        if (!diagnostics.some((d) => d.stage === 'VALIDATE_EDITS')) {
          const now = Date.now();
          if (latestRevisions.length === 0) {
            diagnostics.push({
              stage: 'VALIDATE_EDITS',
              status: 'FAILED',
              code: 'NO_REVISIONS_SELECTED',
              message: 'No working-copy revisions selected for rebuild.',
              timestampEpochMs: now,
            });
          } else {
            for (const rev of latestRevisions) {
              if (rev.projectId !== project.id) {
                invalidRevisions.push(rev.artifactPath);
                diagnostics.push({
                  stage: 'VALIDATE_EDITS',
                  status: 'FAILED',
                  code: 'CROSS_PROJECT_REVISION',
                  message: `Revision ${rev.revisionId} does not belong to project ${project.id}.`,
                  timestampEpochMs: now,
                });
              } else if (!supportedFormats.has(rev.format)) {
                invalidRevisions.push(rev.artifactPath);
                diagnostics.push({
                  stage: 'VALIDATE_EDITS',
                  status: 'FAILED',
                  code: 'UNSUPPORTED_EDIT_FORMAT',
                  message: `Unsupported modification format "${rev.format}" on ${rev.artifactPath}; fail-closed.`,
                  timestampEpochMs: now,
                });
              } else if (rev.validationStatus === 'INVALID') {
                invalidRevisions.push(rev.artifactPath);
                diagnostics.push({
                  stage: 'VALIDATE_EDITS',
                  status: 'FAILED',
                  code: 'INVALID_REVISION_CONTENT',
                  message: `Revision ${rev.revisionId} (${rev.artifactPath}) has validation errors and cannot be rebuilt.`,
                  timestampEpochMs: now,
                });
              }
            }
            if (invalidRevisions.length === 0) {
              diagnostics.push({
                stage: 'VALIDATE_EDITS',
                status: 'SUCCEEDED',
                code: 'EDITS_VALIDATED',
                message: `Validated ${latestRevisions.length} supported working-copy revision(s).`,
                timestampEpochMs: now,
              });
            }
          }
        }
        const editsValidationOk = latestRevisions.length > 0 && invalidRevisions.length === 0;
        return {
          ok: true,
          summary: preflight.ok
            ? `Rebuild preflight passed (${latestRevisions.length} revisions).`
            : `Rebuild preflight reported: ${preflight.reason}${invalidRevisions.length > 0 ? ` (${invalidRevisions.length} invalid edit(s): ${invalidRevisions.join(', ')})` : ''}`,
          data: {
            preflightOk: preflight.ok,
            signingProfileRequired,
            editsValidationOk,
            invalidRevisions,
            revisionsCount: latestRevisions.length,
            revisions: latestRevisions.map(summarizeRevision),
            diagnostics,
            note: 'Full APK compilation, alignment, and signing require an external isolated JVM/Android build host.',
          },
        };
      }

      case 'run_self_diagnostics': {
        ctx.onToolProgress?.('Running Testing Lab self-diagnostics…');
        const report = await runTestingLabSuite({ environment: 'BROWSER_WEB' });
        return {
          ok: report.failedCount === 0,
          summary: `Self-diagnostics complete: ${report.passedCount} passed, ${report.failedCount} failed, ${report.skippedCount} skipped.`,
          data: {
            runnerVersion: report.runnerVersion,
            totalDurationMs: report.totalDurationMs,
            passedCount: report.passedCount,
            failedCount: report.failedCount,
            skippedCount: report.skippedCount,
            results: report.results.map((r) => ({
              testId: r.testId,
              title: r.title,
              category: r.category,
              outcome: r.outcome,
              durationMs: r.durationMs,
              diagnostic: r.diagnostic,
            })),
          },
        };
      }

      case 'list_jobs_and_activity': {
        const requestedProjectId = asString(args.projectId).trim();
        let project: InspectorProject | null = null;
        if (requestedProjectId) {
          project = resolveProject(ctx, requestedProjectId);
          if (!project) {
            return {
              ok: false,
              summary: 'Project not found.',
              data: { error: `No matching project found for "${requestedProjectId}".`, jobs: [], activity: [] },
            };
          }
        }
        const limit = asInt(args.limit, 25, 1, 60);
        const jobs = (ctx.jobs ?? []).filter((j) => (project ? j.projectId === project.id : true)).slice(0, limit);
        const activity = (ctx.activity ?? []).slice(0, limit);
        return {
          ok: true,
          summary: `Retrieved ${jobs.length} jobs and ${activity.length} activity events.`,
          data: { jobs, activity },
        };
      }

      case 'get_active_project_overview': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) {
          return { ok: false, summary: 'No project selected or found.', data: { error: 'Import or select an APK project first.' } };
        }
        const [ext, dec, revisions] = await Promise.all([
          localStore.getExtractionReport(project.id),
          localStore.getDecompilerData(project.id),
          editorStorage.getRevisions(project.id),
        ]);
        return {
          ok: true,
          summary: `Loaded overview for ${project.name}.`,
          data: {
            project: {
              id: project.id,
              name: project.name,
              containerType: project.containerType,
              fileName: project.fileMetadata.displayName,
              byteSize: project.fileMetadata.byteSize,
              sha256: project.fileMetadata.sha256Hex,
              packageName: project.packageNameHint,
              versionName: project.versionName,
              versionCode: project.versionCode,
              minSdk: project.minSdkVersion,
              targetSdk: project.targetSdkVersion,
              validationStatus: project.validationStatus,
              analysisStatus: project.analysisStatus,
              warningsSummary: project.warningsSummary,
            },
            extraction: ext
              ? {
                  status: ext.status,
                  totalEntries: ext.totalEntries,
                  totalUncompressedBytes: ext.totalUncompressedBytes,
                  categoryCounts: ext.categoryCounts,
                  warnings: ext.warnings.slice(0, 10),
                  manifestOverview: ext.manifestOverview
                    ? {
                        packageName: ext.manifestOverview.packageName,
                        versionName: ext.manifestOverview.versionName,
                        versionCode: ext.manifestOverview.versionCode,
                        minSdkVersion: ext.manifestOverview.minSdkVersion,
                        targetSdkVersion: ext.manifestOverview.targetSdkVersion,
                        appLabel: ext.manifestOverview.appLabel,
                        permissionsCount: ext.manifestOverview.permissions.length,
                        permissions: ext.manifestOverview.permissions.slice(0, 40),
                        componentCounts: {
                          activities: ext.manifestOverview.components.filter((c) => c.kind === 'activity').length,
                          services: ext.manifestOverview.components.filter((c) => c.kind === 'service').length,
                          receivers: ext.manifestOverview.components.filter((c) => c.kind === 'receiver').length,
                          providers: ext.manifestOverview.components.filter((c) => c.kind === 'provider').length,
                        },
                      }
                    : null,
                }
              : null,
            decompiler: dec
              ? {
                  status: dec.job.status,
                  totalDexCount: dec.job.totalDexCount,
                  totalClassCount: dec.job.totalClassCount,
                  totalMethodCount: dec.job.totalMethodCount,
                  decodedResourceCount: dec.job.decodedResourceCount,
                  xmlDocumentsCount: dec.xmlDocuments.length,
                  dexVersions: dec.dexVersions,
                  warnings: dec.job.warnings.slice(0, 10),
                }
              : null,
            workingCopyRevisionsCount: revisions.length,
          },
        };
      }

      case 'list_artifacts': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const extRes = await ensureExtraction(ctx, project, false);
        if (!extRes.ok) return { ok: false, summary: 'Extraction failed.', data: { error: extRes.error } };
        const ext = extRes.report;
        const category = asString(args.category).trim().toUpperCase();
        const pathContains = asString(args.pathContains).trim().toLowerCase();
        const offset = asInt(args.offset, 0, 0, 100000);
        const limit = asInt(args.limit, 80, 1, 200);
        let filtered = ext.artifacts;
        if (category) filtered = filtered.filter((a) => a.category === category);
        if (pathContains) filtered = filtered.filter((a) => a.archivePath.toLowerCase().includes(pathContains));
        const page = filtered.slice(offset, offset + limit).map((a) => ({
          path: a.archivePath,
          category: a.category,
          byteSize: a.byteSize,
          isText: a.isText,
        }));
        return {
          ok: true,
          summary: `Listed ${page.length} of ${filtered.length} artifacts.`,
          data: { total: filtered.length, offset, limit, artifacts: page },
        };
      }

      case 'list_classes': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const decRes = await ensureDecompilation(ctx, project, false);
        if (!decRes.ok) return { ok: false, summary: 'Decompilation failed.', data: { error: decRes.error } };
        const dec = decRes.data;
        const query = asString(args.query).trim().toLowerCase();
        const dexFilter = asString(args.dexFileName).trim();
        const onlyObfuscated = Boolean(args.onlyObfuscated);
        const offset = asInt(args.offset, 0, 0, 200000);
        const limit = asInt(args.limit, 60, 1, 150);
        let filtered = dec.classes;
        if (dexFilter) filtered = filtered.filter((c) => c.dexFileName === dexFilter);
        if (onlyObfuscated) filtered = filtered.filter((c) => c.isObfuscated);
        if (query) {
          filtered = filtered.filter(
            (c) =>
              c.descriptor.toLowerCase().includes(query) ||
              c.effectiveDisplayName.toLowerCase().includes(query) ||
              c.packageName.toLowerCase().includes(query),
          );
        }
        const page = filtered.slice(offset, offset + limit).map((c) => ({
          classId: c.classId,
          descriptor: c.descriptor,
          displayName: c.effectiveDisplayName,
          dexFileName: c.dexFileName,
          methods: c.methods.length,
          fields: c.fields.length,
          strings: c.stringConstants.length,
          isObfuscated: c.isObfuscated,
        }));
        const availableDexFiles = Array.from(new Set(dec.classes.map((c) => c.dexFileName))).sort();
        return {
          ok: true,
          summary: `Listed ${page.length} of ${filtered.length} classes.`,
          data: {
            total: filtered.length,
            totalUnfilteredClasses: dec.classes.length,
            availableDexFiles,
            offset,
            limit,
            classes: page,
          },
        };
      }

      case 'search_code': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const decRes = await ensureDecompilation(ctx, project, false);
        if (!decRes.ok) return { ok: false, summary: 'Decompilation failed.', data: { error: decRes.error } };
        const dec = decRes.data;
        const query = asString(args.query).trim();
        if (!query) return { ok: false, summary: 'Empty query.', data: { error: 'Provide a non-empty search query.' } };
        const rawMode = asString(args.matchMode, 'SUBSTRING').toUpperCase();
        const matchMode: SearchMatchMode =
          rawMode === 'PREFIX' || rawMode === 'EXACT' || rawMode === 'REGEX' ? rawMode : 'SUBSTRING';
        const validScopes: SearchScope[] = [
          'CLASS_PACKAGE',
          'METHOD_DESCRIPTOR',
          'FIELD_NAME',
          'STRING_CONSTANT',
          'RESOURCE_NAME_VALUE',
          'MANIFEST_COMPONENT',
          'DECOMPILED_TEXT',
          'SMALI_TEXT',
        ];
        const reqScopes = Array.isArray(args.scopes)
          ? (args.scopes.filter((s): s is SearchScope => typeof s === 'string' && validScopes.includes(s as SearchScope)))
          : [];
        const scopeSet = new Set<SearchScope>(reqScopes.length > 0 ? reqScopes : validScopes);
        const limit = asInt(args.limit, 40, 1, 100);
        const index = buildSearchIndex(dec);
        const searchRes = executeIndexedSearch(index, query, scopeSet, matchMode, Boolean(args.caseSensitive), null, limit);
        const matches = searchRes.results.map((entry) => ({
          scope: entry.scope,
          title: entry.title,
          snippet: entry.snippet,
          documentId: entry.documentId,
          documentFormat: entry.documentFormat,
          lineNumber: entry.lineNumber,
        }));
        if (searchRes.error) {
          return {
            ok: false,
            summary: `Search failed: ${searchRes.error}`,
            data: {
              query,
              matchMode,
              totalMatches: searchRes.totalMatched,
              truncated: searchRes.truncated,
              validationError: searchRes.error,
              matches,
            },
          };
        }
        return {
          ok: true,
          summary: `Found ${searchRes.totalMatched} match${searchRes.totalMatched === 1 ? '' : 'es'} for "${query}".`,
          data: {
            query,
            matchMode,
            totalMatches: searchRes.totalMatched,
            truncated: searchRes.truncated,
            validationError: searchRes.error,
            matches,
          },
        };
      }

      case 'read_class_code': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const decRes = await ensureDecompilation(ctx, project, false);
        if (!decRes.ok) return { ok: false, summary: 'Decompilation failed.', data: { error: decRes.error } };
        const dec = decRes.data;
        const identifier = asString(args.identifier).trim();
        if (!identifier) {
          return { ok: false, summary: 'Empty class identifier.', data: { error: 'Provide a classId, descriptor, or class name.' } };
        }
        const cls = findClassByIdentifier(dec.classes, identifier);
        if (!cls) return { ok: false, summary: `Class "${identifier}" not found.`, data: { error: `No class matched "${identifier}".` } };
        const format = asString(args.format, 'BOTH').toUpperCase();
        const startLine = asInt(args.startLine, 1, 1, 200000);
        const maxLines = asInt(args.maxLines, 220, 1, 500);
        const revisions = await getLatestRevisionMap(project.id);
        const smaliKey = `smali:${cls.descriptor}`;
        const latestRev = revisions.get(smaliKey) ?? null;
        const smaliCode = latestRev ? latestRev.content : cls.smaliCode;
        const completeness = assessJsDecompileCompleteness(cls);
        let nativeBaksmaliEscalation: MobileBaksmaliEscalationResult | undefined;
        if (completeness.shouldEscalateToBaksmali && format !== 'JAVA_LIKE') {
          const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
          if (bridge.isAvailable) {
            const dexBytes = await localStore.getExtractedEntry(project.id, cls.dexFileName).catch(() => null);
            nativeBaksmaliEscalation = await tryRouteDecompileToNativeBaksmali({
              projectId: project.id,
              dexFileName: cls.dexFileName,
              dexBytes,
              classDescriptors: [cls.descriptor],
              nativeBridge: bridge,
            });
          } else {
            nativeBaksmaliEscalation = {
              escalated: false,
              provider: 'js_disassembler',
              reason: 'NATIVE_BRIDGE_UNAVAILABLE',
              note: 'JS disassembler hit opcode/length limits. Open on the Android mobile app or run native_disassemble_dex for full Google baksmali output.',
            };
          }
        }

        const hydratedSmali =
          !latestRev && nativeBaksmaliEscalation?.escalated
            ? nativeBaksmaliEscalation.smaliByDescriptor?.[cls.descriptor]
            : undefined;
        const effectiveSmaliCode = hydratedSmali ?? smaliCode;
        const smaliProvider: 'working_copy_revision' | 'native_baksmali' | 'js_disassembler' =
          latestRev ? 'working_copy_revision' : hydratedSmali ? 'native_baksmali' : 'js_disassembler';

        return {
          ok: true,
          summary: `Read ${cls.effectiveDisplayName}${latestRev ? ` (Smali rev #${latestRev.workingRevisionNumber})` : ''}${hydratedSmali ? ' [full Smali from on-device baksmali]' : nativeBaksmaliEscalation?.escalated ? ' [auto-escalated to on-device baksmali]' : completeness.shouldEscalateToBaksmali ? ' [JS limit hit — baksmali recommended]' : ''}.`,
          data: {
            classId: cls.classId,
            descriptor: cls.descriptor,
            editableArtifactPath: smaliKey,
            hasWorkingCopyEdit: Boolean(latestRev),
            workingRevisionNumber: latestRev?.workingRevisionNumber ?? null,
            smaliProvider,
            superClass: cls.superClassDescriptor,
            interfaces: cls.interfaces,
            accessFlags: cls.accessFlags,
            fields: cls.fields.slice(0, 60),
            methods: cls.methods.slice(0, 80).map((m) => ({ name: m.name, descriptor: m.descriptor, displayName: m.displayName, accessFlags: m.accessFlags })),
            stringConstants: cls.stringConstants.slice(0, 80),
            javaLike: format === 'SMALI' ? undefined : sliceLines(cls.javaLikeCode, startLine, maxLines),
            smali: format === 'JAVA_LIKE' ? undefined : sliceLines(effectiveSmaliCode, startLine, maxLines),
            decompileCompleteness: completeness,
            ...(nativeBaksmaliEscalation ? { nativeBaksmaliEscalation } : {}),
          },
        };
      }

      case 'read_manifest': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const extRes = await ensureExtraction(ctx, project, false);
        const ext = extRes.ok ? extRes.report : null;
        const resolved = await readArtifactWithOverlay(ctx, project, 'AndroidManifest.xml');
        const hasOverview = Boolean(ext?.manifestOverview);
        if (!hasOverview && !resolved.ok) {
          return {
            ok: false,
            summary: 'AndroidManifest.xml is unavailable.',
            data: {
              overview: null,
              xml: null,
              hasWorkingCopyEdit: false,
              error: resolved.error,
            },
          };
        }
        return {
          ok: true,
          summary: resolved.ok
            ? `Read AndroidManifest.xml${resolved.latestRevision ? ` (rev #${resolved.latestRevision.workingRevisionNumber})` : ''}.`
            : 'Loaded structured manifest overview.',
          data: {
            overview: ext?.manifestOverview
              ? {
                  ...ext.manifestOverview,
                  decodedXml: undefined,
                }
              : null,
            xml: resolved.ok ? sliceLines(resolved.currentContent, 1, 350) : null,
            hasWorkingCopyEdit: resolved.ok ? Boolean(resolved.latestRevision) : false,
            error: resolved.ok ? undefined : resolved.error,
          },
        };
      }

      case 'read_xml_document': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const decRes = await ensureDecompilation(ctx, project, false);
        const dec = decRes.ok ? decRes.data : null;
        const path = asString(args.path).trim();
        if (!path) {
          if (!decRes.ok) {
            return { ok: false, summary: 'Decompilation failed.', data: { error: decRes.error } };
          }
          const filter = asString(args.filter).trim().toLowerCase();
          const docs = (dec?.xmlDocuments ?? []).filter((d) =>
            filter ? d.path.toLowerCase().includes(filter) : true,
          );
          const revisions = await getLatestRevisionMap(project.id);
          return {
            ok: true,
            summary: `Found ${docs.length} decoded XML documents.`,
            data: {
              total: docs.length,
              documents: docs.slice(0, 120).map((d) => ({
                path: d.path,
                type: d.type,
                hasWorkingCopyEdit: revisions.has(d.path),
              })),
            },
          };
        }
        const resolved = await readArtifactWithOverlay(ctx, project, path);
        if (!resolved.ok) return { ok: false, summary: `Could not read ${path}.`, data: { error: resolved.error } };
        const startLine = asInt(args.startLine, 1, 1, 200000);
        const maxLines = asInt(args.maxLines, 250, 1, 500);
        return {
          ok: true,
          summary: `Read ${resolved.artifactPath}${resolved.latestRevision ? ` (rev #${resolved.latestRevision.workingRevisionNumber})` : ''}.`,
          data: {
            artifactPath: resolved.artifactPath,
            format: resolved.format,
            hasWorkingCopyEdit: Boolean(resolved.latestRevision),
            workingRevisionNumber: resolved.latestRevision?.workingRevisionNumber ?? null,
            ...sliceLines(resolved.currentContent, startLine, maxLines),
          },
        };
      }

      case 'query_resources': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const decRes = await ensureDecompilation(ctx, project, false);
        if (!decRes.ok) return { ok: false, summary: 'Decompilation failed.', data: { error: decRes.error } };
        const dec = decRes.data;
        const typeFilter = asString(args.type).trim().toLowerCase();
        const query = asString(args.query).trim().toLowerCase();
        const offset = asInt(args.offset, 0, 0, 200000);
        const limit = asInt(args.limit, 60, 1, 200);
        let filtered = dec.resources;
        if (typeFilter) filtered = filtered.filter((r) => r.type.toLowerCase() === typeFilter);
        if (query) {
          filtered = filtered.filter(
            (r) =>
              r.name.toLowerCase().includes(query) ||
              r.value.toLowerCase().includes(query) ||
              r.resourceIdHex.toLowerCase().includes(query),
          );
        }
        return {
          ok: true,
          summary: `Matched ${filtered.length} resources.`,
          data: {
            total: filtered.length,
            offset,
            limit,
            resources: filtered.slice(offset, offset + limit),
          },
        };
      }

      case 'read_text_artifact': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const path = asString(args.path).trim();
        const resolved = await readArtifactWithOverlay(ctx, project, path);
        if (!resolved.ok) return { ok: false, summary: resolved.error, data: { error: resolved.error } };
        const startLine = asInt(args.startLine, 1, 1, 200000);
        const maxLines = asInt(args.maxLines, 220, 1, 500);
        return {
          ok: true,
          summary: `Read ${resolved.artifactPath}.`,
          data: {
            artifactPath: resolved.artifactPath,
            format: resolved.format,
            hasWorkingCopyEdit: Boolean(resolved.latestRevision),
            ...sliceLines(resolved.currentContent, startLine, maxLines),
          },
        };
      }

      case 'list_working_copy_revisions': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const rawFilterPath = asString(args.artifactPath).trim();
        const normalizedFilter = rawFilterPath && !rawFilterPath.startsWith('smali:')
          ? normalizeArchiveLookupPath(rawFilterPath, getEffectiveLimits(ctx))
          : null;
        const filterPath = normalizedFilter && normalizedFilter.ok ? normalizedFilter.normalizedPath : rawFilterPath;
        const revisions = await editorStorage.getRevisions(project.id);
        const filtered = filterPath ? revisions.filter((r) => r.artifactPath === filterPath || r.artifactPath === rawFilterPath) : revisions;
        const drafts = await editorStorage.getProjectDrafts(project.id);
        return {
          ok: true,
          summary: `Found ${filtered.length} revisions and ${drafts.length} drafts.`,
          data: {
            revisions: filtered.slice(-60).map(summarizeRevision),
            drafts: drafts.map((d) => ({
              artifactId: d.artifactId,
              artifactPath: d.artifactPath,
              format: d.format,
              updatedAtEpochMs: d.updatedAtEpochMs,
            })),
          },
        };
      }

      case 'write_working_copy_file': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const artifactPath = asString(args.artifactPath).trim();
        if (typeof args.newContent !== 'string') {
          return { ok: false, summary: 'Missing newContent.', data: { error: 'newContent must be a UTF-8 string.' } };
        }
        const newContent = args.newContent;
        const note = asString(args.note, 'Updated by REA AI Agent').slice(0, 200);
        if (!artifactPath) return { ok: false, summary: 'Missing artifactPath.', data: { error: 'artifactPath is required.' } };

        const resolved = await readArtifactWithOverlay(ctx, project, artifactPath);
        let format: EditableArtifactFormat;
        let originalContent = '';
        let originalSha256 = '';
        let artifactId = makeArtifactIdForPath(artifactPath);
        let canonicalPath = artifactPath;

        if (resolved.ok) {
          format = resolved.format;
          originalContent = resolved.originalContent;
          originalSha256 = resolved.originalSha256;
          artifactId = resolved.artifactId;
          canonicalPath = resolved.artifactPath;
        } else {
          // Reject unsafe paths and strictly disallow format-override bypasses on read-only formats
          const isSmaliPath = artifactPath.startsWith('smali:');
          if (!isSmaliPath) {
            const pathCheck = normalizeArchiveLookupPath(artifactPath, getEffectiveLimits(ctx));
            if (!pathCheck.ok) {
              return { ok: false, summary: 'Rejected unsafe path.', data: { error: resolved.error } };
            }
            canonicalPath = pathCheck.normalizedPath;
            artifactId = makeArtifactIdForPath(canonicalPath);
          }
          const detected = isSmaliPath ? 'SMALI' : detectArtifactFormat(canonicalPath);
          if (!REA_EDITABLE_FORMATS.has(detected)) {
            return { ok: false, summary: 'Read-only artifact.', data: { error: resolved.error } };
          }
          const reqFmt = asString(args.format).toUpperCase() as EditableArtifactFormat;
          format = REA_EDITABLE_FORMATS.has(reqFmt) ? reqFmt : detected;
          originalContent = '';
          originalSha256 = await computeSha256Hex('');
        }

        const commitRes = await editorStorage.commitTransaction(project.id, [
          {
            artifactId,
            artifactPath: canonicalPath,
            format,
            originalContent,
            originalSha256,
            newContent,
            changeType: 'EDIT',
            note,
          },
        ]);

        if (!commitRes.ok) {
          return {
            ok: false,
            summary: `Edit rejected (${commitRes.code}).`,
            data: commitRes,
          };
        }

        const saved = commitRes.revisions[0];
        ctx.recordActivity('AI Agent Working-Copy Edit', `Saved rev #${saved.workingRevisionNumber} for ${saved.artifactPath}.`);
        ctx.appendLog('INFO', 'AiAgent', `Saved working-copy revision #${saved.workingRevisionNumber} for ${saved.artifactPath}`);
        ctx.showSnackbar(`AI saved rev #${saved.workingRevisionNumber}: ${saved.artifactPath}`);

        return {
          ok: true,
          summary: `Saved working-copy rev #${saved.workingRevisionNumber} for ${saved.artifactPath}.`,
          data: {
            revision: summarizeRevision(saved),
            note: 'Original APK archive remains unmodified. Changes live in isolated working-copy storage.',
          },
          mutated: {
            kind: 'EDIT',
            projectId: project.id,
            artifactPath: saved.artifactPath,
            artifactId: saved.artifactId,
            revisionNumber: saved.workingRevisionNumber,
          },
        };
      }

      case 'patch_working_copy_file': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const artifactPath = asString(args.artifactPath).trim();
        const target = typeof args.target === 'string' ? args.target : '';
        if (typeof args.replacement !== 'string') {
          return { ok: false, summary: 'Missing replacement.', data: { error: 'replacement must be a string (use "" explicitly to delete text).' } };
        }
        const replacement = args.replacement;
        const replaceAll = Boolean(args.replaceAll);
        const note = asString(args.note, 'Patched by REA AI Agent').slice(0, 200);
        if (!artifactPath) {
          return { ok: false, summary: 'Missing artifactPath.', data: { error: 'artifactPath is required.' } };
        }
        if (!target) {
          return { ok: false, summary: 'Empty target snippet.', data: { error: 'target must be non-empty.' } };
        }
        const resolved = await readArtifactWithOverlay(ctx, project, artifactPath);
        if (!resolved.ok) return { ok: false, summary: `Cannot patch ${artifactPath}.`, data: { error: resolved.error } };

        const firstIdx = resolved.currentContent.indexOf(target);
        if (firstIdx === -1) {
          return { ok: false, summary: 'Target snippet not found.', data: { error: `Exact target snippet was not found in ${resolved.artifactPath}.` } };
        }
        if (!replaceAll && resolved.currentContent.indexOf(target, firstIdx + target.length) !== -1) {
          return {
            ok: false,
            summary: 'Target snippet matched multiple locations.',
            data: { error: 'Target matched multiple occurrences. Provide more surrounding context or set replaceAll=true.' },
          };
        }

        const updatedContent = replaceAll
          ? resolved.currentContent.split(target).join(replacement)
          : `${resolved.currentContent.slice(0, firstIdx)}${replacement}${resolved.currentContent.slice(firstIdx + target.length)}`;

        const commitRes = await editorStorage.commitTransaction(project.id, [
          {
            artifactId: resolved.artifactId,
            artifactPath: resolved.artifactPath,
            format: resolved.format,
            originalContent: resolved.originalContent,
            originalSha256: resolved.originalSha256,
            newContent: updatedContent,
            changeType: 'EDIT',
            note,
          },
        ]);

        if (!commitRes.ok) {
          return { ok: false, summary: `Patch rejected (${commitRes.code}).`, data: commitRes };
        }

        const saved = commitRes.revisions[0];
        ctx.recordActivity('AI Agent Patch', `Patched rev #${saved.workingRevisionNumber} for ${saved.artifactPath}.`);
        ctx.appendLog('INFO', 'AiAgent', `Patched working-copy revision #${saved.workingRevisionNumber} for ${saved.artifactPath}`);
        ctx.showSnackbar(`AI patched rev #${saved.workingRevisionNumber}: ${saved.artifactPath}`);

        return {
          ok: true,
          summary: `Patched ${saved.artifactPath} (rev #${saved.workingRevisionNumber}).`,
          data: {
            revision: summarizeRevision(saved),
            occurrencesReplaced: replaceAll ? resolved.currentContent.split(target).length - 1 : 1,
          },
          mutated: {
            kind: 'EDIT',
            projectId: project.id,
            artifactPath: saved.artifactPath,
            artifactId: saved.artifactId,
            revisionNumber: saved.workingRevisionNumber,
          },
        };
      }

      case 'restore_working_copy_revision': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const artifactPath = asString(args.artifactPath).trim();
        const revisionId = asString(args.revisionId).trim();
        const note = asString(args.note).trim() || undefined;
        if (!artifactPath || !revisionId) {
          return { ok: false, summary: 'Missing artifactPath or revisionId.', data: { error: 'Both artifactPath and revisionId are required.' } };
        }
        const resolved = await readArtifactWithOverlay(ctx, project, artifactPath);
        if (!resolved.ok) return { ok: false, summary: 'Could not resolve artifact.', data: { error: resolved.error } };
        const restored = await editorStorage.restoreRevision(
          project.id,
          resolved.artifactId,
          revisionId,
          resolved.originalContent,
          resolved.originalSha256,
          note,
        );
        if (!restored.ok) return { ok: false, summary: 'Restore failed.', data: restored };
        const saved = restored.revisions[0];
        ctx.recordActivity('AI Agent Restore', `Restored ${saved.artifactPath} as rev #${saved.workingRevisionNumber}.`);
        return {
          ok: true,
          summary: `Restored ${saved.artifactPath} as rev #${saved.workingRevisionNumber}.`,
          data: { revision: summarizeRevision(saved) },
          mutated: {
            kind: 'RESTORE',
            projectId: project.id,
            artifactPath: saved.artifactPath,
            artifactId: saved.artifactId,
            revisionNumber: saved.workingRevisionNumber,
          },
        };
      }

      case 'analyze_call_graph': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const decRes = await ensureDecompilation(ctx, project, false);
        if (!decRes.ok) return { ok: false, summary: 'Decompilation failed.', data: { error: decRes.error } };
        const dec = decRes.data;
        const graph = buildStaticCallGraph(project, dec, { includeExternalNodes: true, maxNodes: 1500 });
        const focus = asString(args.focusSymbol).trim().toLowerCase();
        const maxNodes = asInt(args.maxNodes, 30, 5, 80);
        if (focus) {
          const seeds = new Set(
            graph.nodes
              .filter(
                (n) =>
                  n.displayName.toLowerCase().includes(focus) ||
                  n.descriptor.toLowerCase().includes(focus),
              )
              .slice(0, 8)
              .map((n) => n.id),
          );
          const hops = asInt(args.hops, 1, 1, 3);
          const hood = extractBoundedNeighborhood(graph, seeds, hops, maxNodes);
          return {
            ok: true,
            summary: `Call graph neighborhood for "${focus}": ${hood.nodes.length} nodes, ${hood.edges.length} edges.`,
            data: {
              seedCount: seeds.size,
              nodes: hood.nodes.map((n) => ({
                id: n.id,
                displayName: n.displayName,
                descriptor: n.descriptor,
                status: n.status,
                inDegree: n.inDegree,
              })),
              edges: hood.edges.slice(0, 120).map((e) => ({
                source: e.sourceId,
                target: e.targetId,
                invokeKind: e.invokeKind,
                targetResolution: e.targetResolution,
              })),
              hiddenNodeCount: hood.hiddenNodeCount,
            },
          };
        }
        const degree = new Map<string, number>();
        for (const e of graph.edges) {
          degree.set(e.sourceId, (degree.get(e.sourceId) ?? 0) + 1);
          degree.set(e.targetId, (degree.get(e.targetId) ?? 0) + 1);
        }
        const topNodes = [...graph.nodes]
          .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0))
          .slice(0, maxNodes)
          .map((n) => ({
            id: n.id,
            displayName: n.displayName,
            descriptor: n.descriptor,
            status: n.status,
            degree: degree.get(n.id) ?? 0,
          }));
        return {
          ok: true,
          summary: `Built call graph: ${graph.nodes.length} nodes, ${graph.edges.length} edges.`,
          data: {
            totalNodes: graph.nodes.length,
            totalEdges: graph.edges.length,
            provenance: graph.provenance,
            topHubs: topNodes,
          },
        };
      }

      case 'analyze_security_posture': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const decRes = await ensureDecompilation(ctx, project, false);
        const ext = decRes.ok ? decRes.extraction : await localStore.getExtractionReport(project.id);
        const dec = decRes.ok ? decRes.data : await localStore.getDecompilerData(project.id);
        if (!ext && !dec) {
          return {
            ok: false,
            summary: 'Security audit unavailable: extraction and decompilation data are missing.',
            data: { error: decRes.ok ? 'No extracted manifest or decompiled code available.' : decRes.error },
          };
        }
        const analysis = evaluateStaticSecurityFindings({
          manifest: ext?.manifestOverview ?? null,
          decompilerData: dec ?? null,
        });
        const posture = summarizeSecurityPosture(analysis.findings, analysis.missingEvidence);
        return {
          ok: true,
          summary: `Security audit: ${analysis.findings.length} findings.`,
          data: {
            summary: posture,
            missingEvidence: analysis.missingEvidence,
            findings: analysis.findings.slice(0, 60).map((f) => ({
              id: f.findingId,
              ruleId: f.ruleId,
              title: f.title,
              severity: f.severity,
              confidence: f.confidence,
              category: f.category,
              location: f.evidence?.[0]?.artifactPath,
              explanation: f.explanation,
              limitations: f.limitations,
            })),
          },
        };
      }

      case 'analyze_manifest_permissions': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const extRes = await ensureExtraction(ctx, project, false);
        if (!extRes.ok) {
          return {
            ok: false,
            summary: 'Manifest analysis unavailable: extraction failed.',
            data: { error: extRes.error },
          };
        }
        const report = analyzeManifestAndPermissions(extRes.report, project);
        return {
          ok: true,
          summary: `Manifest analysis: ${report.permissions.length} permissions, ${report.exportedComponentCount} exported components.`,
          data: report,
        };
      }

      case 'detect_packers': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const decRes = await ensureDecompilation(ctx, project, false);
        const ext = decRes.ok ? decRes.extraction : await localStore.getExtractionReport(project.id);
        const dec = decRes.ok ? decRes.data : await localStore.getDecompilerData(project.id);
        if (!ext && !dec) {
          return {
            ok: false,
            summary: 'Packer detection unavailable: extraction and decompilation data are missing.',
            data: { error: decRes.ok ? 'No extracted archive or decompiled code available.' : decRes.error },
          };
        }
        const assessment = detectPackerStubIndicators(dec ?? null, ext ?? null);
        return {
          ok: true,
          summary: assessment.suspectedPacker
            ? `Detected packer indicator: ${assessment.suspectedPacker} (${assessment.confidence}).`
            : 'No known packer stub indicators detected.',
          data: assessment,
        };
      }

      case 'inspect_native_elf': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const extRes = await ensureExtraction(ctx, project, false);
        if (!extRes.ok) return { ok: false, summary: 'Extraction failed.', data: { error: extRes.error } };
        const ext = extRes.report;
        const path = asString(args.path).trim();
        if (!path) {
          const libs = ext.artifacts
            .filter((a) => a.category === 'NATIVE_LIBS' || a.archivePath.toLowerCase().endsWith('.so'))
            .map((a) => ({ path: a.archivePath, byteSize: a.byteSize }));
          return {
            ok: true,
            summary: `Found ${libs.length} native libraries (.so).`,
            data: { total: libs.length, libraries: libs.slice(0, 100) },
          };
        }
        const fetched = await readProjectArchiveEntry(project, path, {
          maxEntryBytes: 16 * 1024 * 1024,
        });
        if (fetched.rejected) {
          return { ok: false, summary: `Unsafe library path rejected: ${path}`, data: { error: `Path traversal or invalid archive path rejected for ${path}.` } };
        }
        if (fetched.oversized) {
          return { ok: false, summary: `Library exceeds 16 MB inspection cap: ${path}`, data: { error: `Native library ${path} exceeds 16 MB limit.` } };
        }
        const bytes = fetched.bytes;
        if (!bytes) return { ok: false, summary: `Library not found: ${path}`, data: { error: `No cached or archive bytes found for ${path}.` } };
        const parsed = parseElfStatic(bytes, fetched.normalizedPath ?? path);
        const maxSymbols = asInt(args.maxSymbols, 40, 1, 120);
        return {
          ok: true,
          summary: `Parsed ELF ${fetched.normalizedPath ?? path} (${parsed.abi}, ${parsed.machine}).`,
          data: {
            ...parsed,
            importedSymbols: parsed.importedSymbols.slice(0, maxSymbols),
            exportedSymbols: parsed.exportedSymbols.slice(0, maxSymbols),
          },
        };
      }

      case 'inspect_sqlite_database': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const extRes = await ensureExtraction(ctx, project, false);
        if (!extRes.ok) return { ok: false, summary: 'Extraction failed.', data: { error: extRes.error } };
        const ext = extRes.report;
        const path = asString(args.path).trim();
        if (!path) {
          const candidates = ext.artifacts
            .filter((a) => /\.(db|sqlite|sqlite3|db3)$/i.test(a.archivePath))
            .map((a) => ({ path: a.archivePath, byteSize: a.byteSize }));
          return {
            ok: true,
            summary: `Found ${candidates.length} candidate SQLite files.`,
            data: { total: candidates.length, databases: candidates.slice(0, 60) },
          };
        }
        const fetched = await readProjectArchiveEntry(project, path, {
          maxEntryBytes: 16 * 1024 * 1024,
        });
        if (fetched.rejected) {
          return { ok: false, summary: `Unsafe database path rejected: ${path}`, data: { error: `Path traversal or invalid archive path rejected for ${path}.` } };
        }
        if (fetched.oversized) {
          return { ok: false, summary: `Database exceeds 16 MB inspection cap: ${path}`, data: { error: `SQLite file ${path} exceeds 16 MB limit.` } };
        }
        const bytes = fetched.bytes;
        if (!bytes) return { ok: false, summary: `Database not found: ${path}`, data: { error: `No cached or archive bytes found for ${path}.` } };
        const resolvedPath = fetched.normalizedPath ?? path;
        const art = ext.artifacts.find((a) => a.archivePath === resolvedPath);
        const parsed = parseSqliteStatic(bytes, resolvedPath, art?.sha256Hex ?? '0'.repeat(64));
        const query = asString(args.readOnlyQuery).trim();
        const queryResult = query
          ? runReadOnlySqliteInspectQuery(parsed.info, query, 40, bytes)
          : null;
        const summary = queryResult && !queryResult.allowed
          ? `Parsed SQLite ${resolvedPath} (${parsed.info.tables.length} tables); query blocked: ${queryResult.error ?? 'read-only policy'}`
          : `Parsed SQLite ${resolvedPath} (${parsed.info.tables.length} tables).`;
        return {
          ok: true,
          summary,
          data: {
            info: parsed.info,
            redactedFieldCount: parsed.redactedFieldCount,
            queryResult,
          },
        };
      }

      case 'compare_apk_projects': {
        const leftId = asString(args.leftProjectId).trim();
        const rightId = asString(args.rightProjectId).trim();
        const leftProject = ctx.projects.find((p) => p.id === leftId);
        const rightProject = ctx.projects.find((p) => p.id === rightId);
        if (!leftProject || !rightProject) {
          return { ok: false, summary: 'One or both projects not found.', data: { error: 'Verify leftProjectId and rightProjectId via list_projects.' } };
        }
        const [leftExt, rightExt] = await Promise.all([
          localStore.getExtractionReport(leftId),
          localStore.getExtractionReport(rightId),
        ]);
        const report = compareApkPackages(
          { project: leftProject, extraction: leftExt ?? null },
          { project: rightProject, extraction: rightExt ?? null },
          { maxFileDiffs: 120 },
        );
        return {
          ok: true,
          summary: `Compared ${leftProject.name} vs ${rightProject.name}.`,
          data: report,
        };
      }

      case 'discover_preview_screens_and_ir': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const decRes = await ensureDecompilation(ctx, project, false);
        const ext = decRes.ok ? decRes.extraction : await localStore.getExtractionReport(project.id);
        const dec = decRes.ok ? decRes.data : await localStore.getDecompilerData(project.id);
        const layoutPath = asString(args.layoutPath).trim();
        if (!layoutPath && !ext && !dec) {
          return {
            ok: false,
            summary: 'Preview screen discovery unavailable: extraction and decompilation data are missing.',
            data: { error: decRes.ok ? 'No extracted layouts or decompiled code available.' : decRes.error },
          };
        }
        const screens = discoverPreviewScreens(ext ?? null, dec ?? null);
        if (!layoutPath) {
          return {
            ok: true,
            summary: `Discovered ${screens.length} preview screens.`,
            data: { total: screens.length, screens: screens.slice(0, 60) },
          };
        }
        const screen = screens.find((s) => s.layoutPath === layoutPath) ?? {
          id: `scr_${layoutPath}`,
          title: layoutPath.split('/').pop() ?? layoutPath,
          subtitle: layoutPath,
          layoutPath,
          activityName: undefined,
          isLauncher: false,
          sourceKind: 'LAYOUT_XML_ONLY' as const,
          confidence: 'INFERRED' as const,
          evidenceSource: 'DECODED_XML_LAYOUT' as const,
          qualifierLabel: 'default',
          kind: 'LAYOUT_ONLY' as const,
        };
        const resolved = await readArtifactWithOverlay(ctx, project, layoutPath);
        if (!resolved.ok) return { ok: false, summary: `Layout not readable: ${layoutPath}`, data: { error: resolved.error } };
        const ir = compileLayoutToIr(
          screen,
          resolved.currentContent,
          dec?.resources ?? [],
          DEFAULT_DEVICE_PROFILE,
          { extraction: ext ?? null, decompilerData: dec ?? null },
        );
        return {
          ok: true,
          summary: `Compiled layout IR for ${layoutPath} (${ir.diagnostics.length} diagnostics).`,
          data: {
            zeroNodeReason: ir.zeroNodeReason,
            nodeCount: ir.nodeCount,
            usedQualifiers: ir.usedQualifiers,
            diagnostics: ir.diagnostics.slice(0, 40),
            hasRoot: Boolean(ir.root),
            rootSummary: ir.root ? { id: ir.root.id, tag: ir.root.tag, childrenCount: ir.root.children.length } : null,
          },
        };
      }

      case 'get_diagnostics_and_logs': {
        const rawProjectId = asString(args.projectId).trim();
        const project = resolveProject(ctx, rawProjectId || undefined);
        if (rawProjectId && !project) {
          return {
            ok: false,
            summary: `Project not found: "${rawProjectId}".`,
            data: { error: `No project matched "${rawProjectId}". Call list_projects to verify valid IDs.` },
          };
        }
        const limit = asInt(args.logLimit, 40, 1, 100);
        const runtimeEvents = project ? await localStore.getRuntimeEvents(project.id) : [];
        const capabilities = inspectCapabilities().map((c) => ({
          id: c.id,
          title: c.title,
          status: c.status,
          readinessStatus: c.readinessStatus,
        }));
        const redactedLogs = ctx.logs.slice(0, limit).map((entry) => ({
          ...entry,
          message: redactPotentialSecrets(entry.message),
        }));
        const redactRecord = <T extends Record<string, unknown>>(rec: T): T => {
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(rec)) {
            out[k] = typeof v === 'string' ? redactPotentialSecrets(v) : v;
          }
          return out as T;
        };
        const redactedEvents = runtimeEvents
          .slice(-20)
          .map((ev) => redactRecord(ev as unknown as Record<string, unknown>));
        return {
          ok: true,
          summary: `Retrieved ${redactedLogs.length} diagnostic logs and ${runtimeEvents.length} runtime events.`,
          data: {
            logs: redactedLogs,
            runtimeEventsCount: runtimeEvents.length,
            recentRuntimeEvents: redactedEvents,
            capabilities,
          },
        };
      }

      case 'navigate_app_screen': {
        const screen = asString(args.screen).trim().toLowerCase();
        const rawProjectId = asString(args.projectId).trim();
        const project = resolveProject(ctx, rawProjectId || undefined);
        if (rawProjectId && !project) {
          return {
            ok: false,
            summary: `Project not found: "${rawProjectId}".`,
            data: { error: `No project matched "${rawProjectId}". Call list_projects to verify valid IDs.` },
          };
        }
        const targetId = project?.id ?? getCurrentProjectId(ctx);
        const route = buildNavRoute(screen, targetId, asString(args.artifactId).trim() || undefined);
        const openImmediately = Boolean(args.openImmediately);
        if (!route) {
          return {
            ok: false,
            summary: `Cannot open "${screen}".`,
            data: { error: `Unknown screen "${screen}" or no project selected for a project-scoped route.` },
          };
        }
        if (project) setCurrentProjectId(ctx, project.id);
        // Never navigate mid-turn (unmounting AiScreen aborts the agent loop).
        // By default attach a clickable Open button; if openImmediately=true, defer navigation until after the reply finishes.
        return {
          ok: true,
          summary: openImmediately
            ? `Will open ${screen} once this reply completes.`
            : `Added Open ${screen} shortcut (kept you in AI chat).`,
          data: { route, openImmediately },
          deferredRoute: openImmediately ? route : undefined,
          mutated: {
            kind: openImmediately ? 'NAVIGATE' : 'NAVIGATE_SUGGESTION',
            screen,
            projectId: targetId ?? undefined,
            artifactId: asString(args.artifactId).trim() || undefined,
            route,
          },
        };
      }

      case 'git_get_status': {
        const status = await fetchGitStatus();
        const connected = (['github', 'gitlab', 'bitbucket'] as GitProvider[]).filter(
          (p) => status.providers[p]?.connected,
        );
        return {
          ok: true,
          summary: `Connected Git providers: ${connected.length ? connected.join(', ') : 'none'}. Cloned repos: ${status.clonedRepos.length}.`,
          data: status,
        };
      }

      case 'git_list_repos': {
        const rawProvider = asString(args.provider).trim().toLowerCase();
        if (rawProvider !== 'github' && rawProvider !== 'gitlab' && rawProvider !== 'bitbucket') {
          return {
            ok: false,
            summary: 'Invalid Git provider.',
            data: { error: 'Provider must be github, gitlab, or bitbucket.' },
          };
        }
        const repos = await fetchProviderRepos(rawProvider);
        return {
          ok: true,
          summary: `Listed ${repos.length} ${rawProvider} repositories.`,
          data: { provider: rawProvider, total: repos.length, repos: repos.slice(0, 60) },
        };
      }

      case 'git_clone_repo': {
        const repoUrl = asString(args.repoUrl).trim() || undefined;
        const rawProvider = asString(args.provider).trim().toLowerCase();
        const provider: GitProvider | undefined =
          rawProvider === 'github' || rawProvider === 'gitlab' || rawProvider === 'bitbucket'
            ? rawProvider
            : undefined;
        const owner = asString(args.owner).trim() || undefined;
        const repo = asString(args.repo).trim() || undefined;
        const branch = asString(args.branch).trim() || undefined;
        const maxFiles = args.maxFiles !== undefined ? asInt(args.maxFiles, 150, 1, 250) : undefined;
        ctx.onToolProgress?.(`Cloning ${repoUrl ?? `${owner ?? ''}/${repo ?? ''}`}…`);
        const res = await cloneGitRepository({ repoUrl, provider, owner, repo, branch, maxFiles });
        ctx.recordActivity('AI Cloned Git Repository', `${res.repo.fullName} (${res.repo.branch}) — ${res.repo.fileCount} files.`);
        return {
          ok: true,
          summary: `Cloned ${res.repo.fullName}@${res.repo.branch} (${res.repo.fileCount} files, HEAD ${res.repo.headCommitSha.slice(0, 7) || 'empty'}).`,
          data: {
            repo: res.repo,
            files: res.files.slice(0, 120),
            filesListTruncated: res.files.length > 120,
          },
        };
      }

      case 'git_pull_repo': {
        const repoKey = asString(args.repoKey).trim();
        if (!repoKey) {
          return { ok: false, summary: 'Missing repoKey.', data: { error: 'Provide repoKey from git_clone_repo or git_get_status.' } };
        }
        ctx.onToolProgress?.(`Pulling latest changes for ${repoKey}…`);
        const res = await pullGitRepository(repoKey);
        ctx.recordActivity(
          'AI Pulled Git Updates',
          `${res.summary.fullName}@${res.summary.branch}: ${res.upToDate ? 'already up to date' : `+${res.added.length} ~${res.modified.length} -${res.removed.length} (${res.conflicts.length} conflicts)`}.`,
        );
        return {
          ok: true,
          summary: res.upToDate
            ? `${res.summary.fullName}@${res.summary.branch} is already up to date.`
            : `Pulled ${res.summary.fullName}@${res.summary.branch}: +${res.added.length} added, ~${res.modified.length} updated, -${res.removed.length} removed, ${res.conflicts.length} conflict(s).`,
          data: res,
        };
      }

      case 'git_list_cloned_files': {
        const repoKey = asString(args.repoKey).trim();
        if (!repoKey) {
          return { ok: false, summary: 'Missing repoKey.', data: { error: 'Provide repoKey.' } };
        }
        const pathContains = asString(args.pathContains).trim() || undefined;
        const res = await listClonedGitFiles(repoKey, pathContains);
        return {
          ok: true,
          summary: `Listed ${res.files.length} file(s) in ${res.repo.fullName}.`,
          data: {
            repo: res.repo,
            files: res.files.slice(0, 200),
            deletedPaths: res.deletedPaths,
          },
        };
      }

      case 'git_read_cloned_file': {
        const repoKey = asString(args.repoKey).trim();
        const path = asString(args.path).trim();
        if (!repoKey || !path) {
          return { ok: false, summary: 'Missing repoKey or path.', data: { error: 'Provide both repoKey and path.' } };
        }
        const file = await readClonedGitFile(repoKey, path);
        const sliced = sliceLines(file.content, asInt(args.startLine, 1, 1, 200000), asInt(args.maxLines, 250, 1, 500));
        return {
          ok: true,
          summary: `Read ${file.path} (lines ${sliced.startLine}-${sliced.endLine}/${sliced.totalLines}).`,
          data: {
            repoKey: file.repoKey,
            path: file.path,
            dirty: file.dirty,
            conflict: file.conflict,
            ...sliced,
          },
        };
      }

      case 'git_write_cloned_file': {
        const repoKey = asString(args.repoKey).trim();
        const path = asString(args.path).trim();
        const actionRaw = asString(args.action, 'upsert').trim().toLowerCase();
        const action: 'upsert' | 'delete' = actionRaw === 'delete' ? 'delete' : 'upsert';
        if (!repoKey || !path) {
          return { ok: false, summary: 'Missing repoKey or path.', data: { error: 'Provide repoKey and path.' } };
        }
        const content = action === 'upsert' ? asString(args.content) : undefined;
        const res = await writeClonedGitFile({ repoKey, path, content, action });
        ctx.recordActivity('AI Staged Git File', `${action === 'delete' ? 'Deleted' : 'Updated'} ${path} in ${res.repo.fullName}.`);
        return {
          ok: true,
          summary: action === 'delete'
            ? `Staged deletion of ${path} in ${res.repo.fullName}.`
            : `Staged update to ${path} in ${res.repo.fullName} (${res.repo.dirtyCount} dirty file(s)).`,
          data: res,
        };
      }

      case 'git_push_changes': {
        const repoKey = asString(args.repoKey).trim();
        const commitMessage = asString(args.commitMessage).trim();
        if (!repoKey || !commitMessage) {
          return { ok: false, summary: 'Missing repoKey or commitMessage.', data: { error: 'Provide repoKey and commitMessage.' } };
        }
        ctx.onToolProgress?.(`Pushing commit to ${repoKey}…`);
        const res = await pushClonedGitChanges({ repoKey, commitMessage });
        ctx.recordActivity('AI Pushed Git Commit', `${res.summary.fullName}@${res.summary.branch}: ${res.commitSha.slice(0, 7)}`);
        return {
          ok: true,
          summary: `Pushed ${res.pushedFiles.length} updated and ${res.deletedFiles.length} deleted file(s) to ${res.summary.fullName}@${res.summary.branch} (${res.commitSha.slice(0, 7) || 'committed'}).`,
          data: res,
        };
      }

      case 'git_export_project_to_repo': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) {
          return {
            ok: false,
            summary: 'No project selected.',
            data: { error: 'Import or select an APK project before exporting to Git.' },
          };
        }

        const repoKey = asString(args.repoKey).trim();
        const repoUrl = asString(args.repoUrl).trim();
        const branch = asString(args.branch).trim() || undefined;
        const dryRun = Boolean(args.dryRun);

        if (!dryRun && !repoKey && !repoUrl) {
          return {
            ok: false,
            summary: 'Missing target repository URL or repoKey.',
            data: { error: 'Provide either repoUrl (HTTPS GitHub/GitLab/Bitbucket URL) or repoKey of a cloned workspace, or set dryRun: true.' },
          };
        }

        const decRes = await ensureDecompilation(ctx, project, false);
        if (!decRes.ok) {
          return { ok: false, summary: 'Failed to prepare project for export.', data: { error: decRes.error } };
        }

        ctx.onToolProgress?.(`Collecting assets, native ELF & DB reports for ${project.name}…`);
        const revisions = await editorStorage.getRevisions(project.id);
        const extras = await collectGitHubExportExtras(project, decRes.extraction, decRes.data);

        const optBool = (key: keyof GitHubExportOptions): boolean =>
          typeof args[key] === 'boolean' ? Boolean(args[key]) : Boolean(DEFAULT_GITHUB_EXPORT_OPTIONS[key]);

        const options: GitHubExportOptions = {
          includeJavaLike: optBool('includeJavaLike'),
          includeSmali: optBool('includeSmali'),
          includeXml: optBool('includeXml'),
          includeResources: optBool('includeResources'),
          includeEdits: optBool('includeEdits'),
          includeAssetsAndConfigs: optBool('includeAssetsAndConfigs'),
          includeDatabaseReports: optBool('includeDatabaseReports'),
          includeNativeReports: optBool('includeNativeReports'),
          includeAndroidResLayout: optBool('includeAndroidResLayout'),
          includeCiAndChecks: optBool('includeCiAndChecks'),
        };

        const bundle = buildGitHubExportBundle(project, decRes.data, revisions, options, extras);
        const combinedSkipped: Array<{ path: string; reason: string }> = [];
        const seenSkipped = new Set<string>();
        const pushSkip = (path: string, reason: string) => {
          if (seenSkipped.has(path)) return;
          seenSkipped.add(path);
          combinedSkipped.push({ path, reason });
        };
        for (const p of bundle.skippedOversized) {
          pushSkip(p, 'Oversized (>50 MB per-file export limit)');
        }
        for (const item of bundle.skippedAssets) {
          pushSkip(item.path, item.reason);
        }

        if (dryRun) {
          const checklistMarkdown = formatExportChecklistMarkdown({
            checklist: bundle.checklist,
            exportedFileCount: bundle.files.length,
            skippedFiles: combinedSkipped,
            targetLabel: repoUrl || repoKey || project.name,
            dryRun: true,
          });
          return {
            ok: true,
            summary: `Dry-run export prepared: ${bundle.files.length} files, ${combinedSkipped.length} skipped item(s).`,
            data: {
              dryRun: true,
              projectId: project.id,
              projectName: project.name,
              autoExtracted: decRes.autoExtracted,
              autoDecompiled: decRes.autoRan,
              exportedFileCount: bundle.files.length,
              totalBytes: bundle.totalBytes,
              counts: bundle.counts,
              checklist: bundle.checklist,
              skippedFiles: combinedSkipped.slice(0, 100),
              totalSkippedCount: combinedSkipped.length,
              samplePaths: bundle.files.slice(0, 40).map((f) => f.path),
              checklistMarkdown,
            },
          };
        }

        const commitMessage =
          asString(args.commitMessage).trim() ||
          `Export full REA analysis & working-copy edits for ${project.name}`;

        ctx.onToolProgress?.(`Uploading ${bundle.files.length} file(s) in bounded chunks…`);
        const pushResult = await pushBulkFilesInChunks({
          repoKey: repoKey || undefined,
          repoUrl: repoUrl || undefined,
          branch,
          commitMessage,
          files: bundle.files.map((f) => ({ path: f.path, content: f.content, encoding: 'utf8' as const })),
          onProgress: (p) => {
            ctx.onToolProgress?.(
              `Uploading chunk ${p.chunkIndex}/${p.totalChunks} (${p.pushedSoFar}/${p.totalFiles} files)…`,
            );
          },
        });

        for (const sk of pushResult.skippedOversized) {
          pushSkip(sk.path, sk.reason);
        }

        const targetLabel = `${pushResult.provider}:${pushResult.owner}/${pushResult.repo}@${pushResult.branch}`;
        const checklistMarkdown = formatExportChecklistMarkdown({
          checklist: bundle.checklist,
          exportedFileCount: pushResult.pushedFiles.length,
          skippedFiles: combinedSkipped,
          targetLabel,
          commitSha: pushResult.commitSha,
          commitUrl: pushResult.commitUrl,
          totalChunks: pushResult.totalChunks,
        });

        ctx.recordActivity(
          'AI Exported Project to Git',
          `${pushResult.pushedFiles.length} files pushed to ${targetLabel} (${pushResult.commitSha.slice(0, 7) || 'committed'}).`,
        );

        return {
          ok: true,
          summary: `Exported ${pushResult.pushedFiles.length} file(s) across ${pushResult.totalChunks} chunk(s) to ${targetLabel} (${pushResult.commitSha.slice(0, 7) || 'committed'}). ${combinedSkipped.length} skipped item(s).`,
          data: {
            provider: pushResult.provider,
            owner: pushResult.owner,
            repo: pushResult.repo,
            branch: pushResult.branch,
            repoKey: pushResult.repoKey,
            commitSha: pushResult.commitSha,
            commitUrl: pushResult.commitUrl,
            commitShas: pushResult.commitShas,
            totalChunks: pushResult.totalChunks,
            committedPerChunk: pushResult.committedPerChunk,
            exportedFileCount: pushResult.pushedFiles.length,
            counts: bundle.counts,
            checklist: bundle.checklist,
            skippedFiles: combinedSkipped.slice(0, 100),
            totalSkippedCount: combinedSkipped.length,
            checklistMarkdown,
          },
        };
      }

      case 'list_team_runs': {
        const filterProjectId = asString(args.projectId).trim() || null;
        const filterStatus = asString(args.status).trim().toUpperCase() || null;
        const limit = asInt(args.limit, 15, 1, 30);

        const projectNameById: Record<string, string> = {};
        for (const p of ctx.projects) {
          projectNameById[p.id] = p.name;
        }

        let liveSynced = false;
        if (ctx.teamRunProvider?.listRuns) {
          try {
            const remoteRuns = await ctx.teamRunProvider.listRuns();
            if (Array.isArray(remoteRuns) && remoteRuns.length > 0) {
              upsertTeamRunHistoryStubs(remoteRuns, projectNameById);
              liveSynced = true;
            }
          } catch {
            // Fall back cleanly to local Team history cache when offline or signed out
          }
        }

        let entries: TeamRunHistoryEntry[] = loadTeamRunHistory();
        if (filterProjectId) {
          entries = entries.filter((e) => e.projectId === filterProjectId);
        }
        if (filterStatus) {
          entries = entries.filter((e) => e.status.toUpperCase() === filterStatus);
        }
        const sliced = entries.slice(0, limit);

        return {
          ok: true,
          summary:
            sliced.length === 0
              ? 'No Team AI runs found in Team history.'
              : `Found ${sliced.length} Team AI run(s)${liveSynced ? ' (synced with live server)' : ' (local Team history cache)'}.`,
          data: {
            source: liveSynced ? 'live_and_local_cache' : 'local_team_history_cache',
            totalMatching: entries.length,
            runs: sliced.map((r) => ({
              runId: r.runId,
              projectId: r.projectId,
              projectName: r.projectName,
              userRequest: r.userRequest,
              agentMode: r.agentMode,
              status: r.status,
              overallVerdict: r.overallVerdict,
              overallLabel: r.overallLabel,
              assignedAgentsCount: r.assignedAgentsCount,
              totalTasks: r.totalTasks,
              completedTasks: r.completedTasks,
              failedTasks: r.failedTasks,
              totalEvidenceCount: r.totalEvidenceCount,
              formattedTotalActive: r.formattedTotalActive,
              formattedTotalElapsed: r.formattedTotalElapsed,
              hasFullReport: r.hasFullReport,
              agents: r.agents.map((a) => ({
                agentId: a.agentId,
                displayName: a.displayName,
                verdict: a.verdict,
                verdictLabel: a.verdictLabel,
                taskCount: a.taskCount,
                completedCount: a.completedCount,
                failedCount: a.failedCount,
                formattedDuration: a.formattedDuration,
                taskTitles: a.tasks.map((t) => t.title),
              })),
              finalSummary: r.finalSummary,
              createdAt: r.createdAt,
              updatedAt: r.updatedAt,
              completedAt: r.completedAt,
            })),
          },
        };
      }

      case 'get_team_run_report': {
        const requestedRunId = asString(args.runId).trim() || null;
        const filterProjectId = asString(args.projectId).trim() || null;
        const includeMarkdown = args.includeMarkdown !== false;

        const projectNameById: Record<string, string> = {};
        for (const p of ctx.projects) {
          projectNameById[p.id] = p.name;
        }

        // Refresh list metadata from live backend when available so the newest run is found
        if (!requestedRunId && ctx.teamRunProvider?.listRuns) {
          try {
            const remoteRuns = await ctx.teamRunProvider.listRuns();
            if (Array.isArray(remoteRuns) && remoteRuns.length > 0) {
              upsertTeamRunHistoryStubs(remoteRuns, projectNameById);
            }
          } catch {
            // Use local cache if server unreachable or signed out
          }
        }

        const cachedRuns = loadTeamRunHistory();
        let targetEntry: TeamRunHistoryEntry | null = null;
        if (requestedRunId) {
          targetEntry = cachedRuns.find((e) => e.runId === requestedRunId) ?? null;
        } else if (filterProjectId) {
          targetEntry = cachedRuns.find((e) => e.projectId === filterProjectId) ?? null;
        } else if (ctx.selectedProjectId) {
          targetEntry =
            cachedRuns.find((e) => e.projectId === ctx.selectedProjectId) ??
            cachedRuns[0] ??
            null;
        } else {
          targetEntry = cachedRuns[0] ?? null;
        }

        const targetRunId = requestedRunId ?? targetEntry?.runId ?? null;
        if (!targetRunId) {
          return {
            ok: false,
            summary: 'No Team AI runs found in Team history yet.',
            data: {
              error: 'No Team AI runs have been recorded yet. Switch to Team mode and launch a run first.',
            },
          };
        }

        // Try fetching the live snapshot when available so task outputs/evidence are up to the second
        let liveFetched = false;
        if (ctx.teamRunProvider?.getRunSnapshot) {
          try {
            const snap = await ctx.teamRunProvider.getRunSnapshot(targetRunId);
            if (snap) {
              const pName = snap.run.projectId ? projectNameById[snap.run.projectId] ?? null : null;
              upsertTeamRunHistory(snap, pName);
              targetEntry = buildTeamRunHistoryEntry(snap, pName);
              liveFetched = true;
            }
          } catch {
            // Fall back cleanly to cached report
          }
        }

        if (!targetEntry) {
          return {
            ok: false,
            summary: `Team AI run "${targetRunId}" was not found.`,
            data: {
              error: `Run "${targetRunId}" does not exist in local Team history or could not be fetched from the server.`,
            },
          };
        }

        const mdInfo =
          includeMarkdown && targetEntry.reportMarkdown
            ? truncateToolText(targetEntry.reportMarkdown, 10000)
            : null;

        return {
          ok: true,
          summary: `Loaded Team AI report for "${targetEntry.userRequest.slice(0, 72)}" (${targetEntry.status}, ${targetEntry.completedTasks}/${targetEntry.totalTasks} tasks, ${targetEntry.agents.length} agent(s)${liveFetched ? ', live' : ', cached'}).`,
          data: {
            source: liveFetched ? 'live_server' : 'local_team_history_cache',
            hasFullReport: targetEntry.hasFullReport,
            run: {
              runId: targetEntry.runId,
              projectId: targetEntry.projectId,
              projectName: targetEntry.projectName,
              userRequest: targetEntry.userRequest,
              agentMode: targetEntry.agentMode,
              status: targetEntry.status,
              overallVerdict: targetEntry.overallVerdict,
              overallLabel: targetEntry.overallLabel,
              assignedAgentsCount: targetEntry.assignedAgentsCount,
              succeededAgentsCount: targetEntry.succeededAgentsCount,
              failedAgentsCount: targetEntry.failedAgentsCount,
              totalTasks: targetEntry.totalTasks,
              completedTasks: targetEntry.completedTasks,
              failedTasks: targetEntry.failedTasks,
              totalEvidenceCount: targetEntry.totalEvidenceCount,
              formattedTotalActive: targetEntry.formattedTotalActive,
              formattedTotalElapsed: targetEntry.formattedTotalElapsed,
              finalSummary: targetEntry.finalSummary,
              createdAt: targetEntry.createdAt,
              updatedAt: targetEntry.updatedAt,
              completedAt: targetEntry.completedAt,
            },
            agents: targetEntry.agents,
            reportMarkdown: mdInfo?.text ?? null,
            reportTruncated: mdInfo?.truncated ?? false,
          },
        };
      }

      case 'codespace_list': {
        const repoFilter = asString(args.repo).trim() || undefined;
        const authToken = await resolveCodespaceAuthToken(ctx.getAuthToken);
        const res = await listCodespacesClient(repoFilter, authToken);
        if (!res.ok) {
          const safeError = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `Could not list GitHub Codespaces (${res.code}).`,
            data: { code: res.code, error: safeError, status: res.status },
          };
        }
        return {
          ok: true,
          summary:
            res.data.length === 0
              ? `No GitHub Codespaces found${repoFilter ? ` for ${repoFilter}` : ''}.`
              : `Found ${res.data.length} GitHub Codespace(s)${repoFilter ? ` for ${repoFilter}` : ''}.`,
          data: {
            authSource: res.authSource,
            repoFilter: repoFilter ?? null,
            codespaces: res.data,
          },
        };
      }

      case 'codespace_status': {
        const codespaceName = asString(args.codespaceName).trim();
        if (!codespaceName) {
          return {
            ok: false,
            summary: 'Missing codespaceName.',
            data: { error: 'Provide the exact Codespace name from codespace_list.' },
          };
        }
        const authToken = await resolveCodespaceAuthToken(ctx.getAuthToken);
        const res = await getCodespaceStatusClient(codespaceName, authToken);
        if (!res.ok) {
          const safeError = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `Could not fetch status for "${codespaceName}" (${res.code}).`,
            data: { code: res.code, error: safeError, status: res.status },
          };
        }
        return {
          ok: true,
          summary: `Codespace "${res.data.name}" is currently ${res.data.state}.`,
          data: { authSource: res.authSource, codespace: res.data },
        };
      }

      case 'codespace_start': {
        const codespaceName = asString(args.codespaceName).trim();
        if (!codespaceName) {
          return {
            ok: false,
            summary: 'Missing codespaceName.',
            data: { error: 'Provide the exact Codespace name from codespace_list.' },
          };
        }
        ctx.onToolProgress?.(`Starting Codespace ${codespaceName}…`);
        const authToken = await resolveCodespaceAuthToken(ctx.getAuthToken);
        const res = await startCodespaceClient(codespaceName, authToken);
        if (!res.ok) {
          const safeError = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `Could not start Codespace "${codespaceName}" (${res.code}).`,
            data: { code: res.code, error: safeError, status: res.status },
          };
        }
        ctx.recordActivity('AI Started Codespace', `${res.data.name} → ${res.data.state}`);
        return {
          ok: true,
          summary: `Requested start for Codespace "${res.data.name}" (state: ${res.data.state}).`,
          data: {
            authSource: res.authSource,
            codespace: res.data,
            note:
              res.note ??
              'GitHub REST API starts the Codespace VM itself. Inside the Codespace, run `bash scripts/start-codespace-worker.sh` (or use a preconfigured startup hook) to start the Docker rebuild worker on port 4100.',
          },
        };
      }

      case 'codespace_stop': {
        const codespaceName = asString(args.codespaceName).trim();
        if (!codespaceName) {
          return {
            ok: false,
            summary: 'Missing codespaceName.',
            data: { error: 'Provide the exact Codespace name from codespace_list.' },
          };
        }
        ctx.onToolProgress?.(`Stopping Codespace ${codespaceName}…`);
        const authToken = await resolveCodespaceAuthToken(ctx.getAuthToken);
        const res = await stopCodespaceClient(codespaceName, authToken);
        if (!res.ok) {
          const safeError = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `Could not stop Codespace "${codespaceName}" (${res.code}).`,
            data: { code: res.code, error: safeError, status: res.status },
          };
        }
        ctx.recordActivity('AI Stopped Codespace', `${res.data.name} → ${res.data.state}`);
        return {
          ok: true,
          summary: `Requested stop for Codespace "${res.data.name}" (state: ${res.data.state}).`,
          data: { authSource: res.authSource, codespace: res.data },
        };
      }

      case 'codespace_worker_health': {
        const authToken = await resolveCodespaceAuthToken(ctx.getAuthToken);
        const res = await getCodespaceWorkerHealthClient(authToken);
        if (!res.ok) {
          const safeError = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `Could not reach Codespace rebuild worker (${res.code}).`,
            data: { code: res.code, error: safeError, status: res.status },
          };
        }
        if (res.data.deployed && res.data.apktoolUsesSystemAapt === false) {
          return {
            ok: false,
            summary:
              'Codespace rebuild worker container is outdated (missing --aapt fix for noexec /tmp). Run "git pull && bash scripts/start-codespace-worker.sh" inside your Codespace to rebuild and restart it before compiling.',
            data: {
              code: 'OUTDATED_WORKER_CONTAINER',
              health: res.data,
              error:
                'Run "git pull && bash scripts/start-codespace-worker.sh" inside your Codespace to rebuild the Docker worker image with --aapt support.',
            },
          };
        }
        return {
          ok: true,
          summary: res.data.deployed
            ? `Codespace rebuild worker is online with tools: ${res.data.tools.join(', ') || 'ready'}.`
            : 'Codespace rebuild worker responded, but Android build tools are not deployed yet.',
          data: { health: res.data },
        };
      }

      case 'codespace_run_rebuild_stage': {
        const rawStageCheck = asString(args.stage).trim().toUpperCase();
        if (!rawStageCheck) {
          return {
            ok: false,
            summary: 'Missing rebuild stage.',
            data: { code: 'INVALID_STAGE', error: 'Provide an allowlisted stage name (for example DECODE_AND_STAGE or VERIFY_OUTPUT).' },
          };
        }
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const sourceApkSha256 =
          asString(args.sourceApkSha256).trim().toLowerCase() ||
          project?.fileMetadata.sha256Hex?.toLowerCase() ||
          '';
        if (!projectId || !/^[a-f0-9]{64}$/.test(sourceApkSha256)) {
          return {
            ok: false,
            summary: 'Missing projectId or valid 64-char SHA-256 sourceApkSha256.',
            data: {
              error: 'Select an imported APK project or provide both projectId and a 64-character lowercase hex sourceApkSha256.',
            },
          };
        }
        const normalizedStage = normalizeAndValidateStageArgs(rawStageCheck, args);
        if (!normalizedStage.ok) {
          return {
            ok: false,
            summary: `Invalid rebuild stage request (${normalizedStage.code}): ${normalizedStage.message}`,
            data: { code: normalizedStage.code, error: normalizedStage.message },
          };
        }
        const stage = normalizedStage.stage;
        ctx.onToolProgress?.(`Running Codespace rebuild stage ${stage}…`);
        const authToken = await resolveCodespaceAuthToken(ctx.getAuthToken);
        const res = await runCodespaceWorkerStageClient({
          stage,
          projectId,
          sourceApkSha256,
          options: normalizedStage.options,
          authToken,
          signal: ctx.signal,
        });
        if (!res.ok) {
          const safeError = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `Rebuild stage "${stage}" failed (${res.code}).`,
            data: { code: res.code, error: safeError, status: res.status },
          };
        }
        ctx.recordActivity('AI Ran Worker Rebuild Stage', `${res.data.stage} (${projectId})`);
        return {
          ok: true,
          summary: `Completed Codespace rebuild stage "${res.data.stage}": ${res.data.detail}`,
          data: {
            stage: res.data.stage,
            detail: res.data.detail,
            output: res.data.output,
          },
        };
      }

      case 'codespace_upload_active_apk': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) {
          return {
            ok: false,
            summary: 'No active APK project selected to upload.',
            data: { error: 'Import or select an APK project first.' },
          };
        }
        const archiveBytes = await localStore.getProjectArchive(project.id);
        if (!archiveBytes || archiveBytes.byteLength === 0) {
          return {
            ok: false,
            summary: `Original APK bytes for "${project.name}" are not stored in IndexedDB.`,
            data: {
              projectId: project.id,
              error: 'Re-import the APK on this device before uploading to the Codespace worker.',
            },
          };
        }
        const fileName = asString(args.fileName).trim() || project.fileMetadata.displayName || 'input.apk';
        const chunkSizeRaw = typeof args.chunkSizeBytes === 'number' ? args.chunkSizeBytes : undefined;
        ctx.onToolProgress?.(`Uploading ${fileName} to Codespace worker…`);
        const uploaded = await uploadApkBytesToCodespace({
          projectId: project.id,
          fileName,
          bytes: archiveBytes,
          chunkSizeBytes: chunkSizeRaw,
          signal: ctx.signal,
          getAuthToken: ctx.getAuthToken,
          onProgress: (p) => {
            if (p.phase === 'hashing') {
              const msg = `Hashing ${fileName} (${Math.round(archiveBytes.byteLength / (1024 * 1024))} MiB)…`;
              ctx.onToolProgress?.(msg);
              ctx.onToolProgressDetail?.({ message: msg, percent: 12 });
            } else if (p.phase === 'init') {
              const msg = `Initializing upload for ${fileName}…`;
              ctx.onToolProgress?.(msg);
              ctx.onToolProgressDetail?.({ message: msg, percent: 15 });
            } else if (p.phase === 'uploading' && p.totalChunks) {
              const msg = `Uploading chunk ${p.chunkIndex}/${p.totalChunks} (${p.percent}%)…`;
              ctx.onToolProgress?.(msg);
              ctx.onToolProgressDetail?.({ message: msg, percent: p.percent });
            } else if (p.phase === 'finalizing') {
              const msg = 'Verifying uploaded APK on Codespace worker…';
              ctx.onToolProgress?.(msg);
              ctx.onToolProgressDetail?.({ message: msg, percent: 94 });
            }
          },
        });
        if (!uploaded.ok) {
          const detail = redactPotentialSecrets(uploaded.message || '').trim();
          return {
            ok: false,
            summary: detail
              ? `Failed to upload "${fileName}" to Codespace worker (${uploaded.code}): ${detail}`
              : `Failed to upload "${fileName}" to Codespace worker (${uploaded.code}).`,
            data: { code: uploaded.code, error: uploaded.message, status: uploaded.status },
          };
        }
        ctx.recordActivity('AI Uploaded APK to Worker', `${uploaded.artifact.fileName} (${uploaded.chunkCount} chunks)`);
        return {
          ok: true,
          summary: `Uploaded "${uploaded.artifact.fileName}" (${uploaded.artifact.byteSize} bytes in ${uploaded.chunkCount} verified chunk(s)). Ready for DECODE_AND_STAGE with inputArtifactId "${uploaded.artifact.artifactId}".`,
          data: {
            artifactId: uploaded.artifact.artifactId,
            relativePath: uploaded.artifact.relativePath,
            fileName: uploaded.artifact.fileName,
            byteSize: uploaded.artifact.byteSize,
            sha256Hex: uploaded.sha256Hex,
            chunkCount: uploaded.chunkCount,
          },
        };
      }

      case 'codespace_upload_working_copy_overlay': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) {
          return {
            ok: false,
            summary: 'No active APK project selected to bundle overlay revisions.',
            data: { code: 'PROJECT_NOT_SELECTED', error: 'Import or select an APK project first.' },
          };
        }
        const sourceApkSha256 = project.fileMetadata.sha256Hex?.trim().toLowerCase() || '';
        if (!/^[a-f0-9]{64}$/.test(sourceApkSha256)) {
          return {
            ok: false,
            summary: `Project "${project.name}" is missing a valid 64-char sourceApkSha256.`,
            data: { code: 'INVALID_SOURCE_HASH', error: 'Re-import the APK so its SHA-256 digest is recorded.' },
          };
        }
        const allRevs = await editorStorage.getRevisions(project.id);
        const requestedIds = Array.isArray(args.revisionIds)
          ? new Set(args.revisionIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()))
          : null;
        let selectedRevs: WorkingCopyRevision[];
        if (requestedIds && requestedIds.size > 0) {
          const byId = new Map(allRevs.map((r) => [r.revisionId, r]));
          const missingIds = [...requestedIds].filter((id) => !byId.has(id));
          if (missingIds.length > 0) {
            return {
              ok: false,
              summary: `Requested revision ID(s) not found in IndexedDB: ${missingIds.join(', ')}.`,
              data: { code: 'STALE_OR_MISSING_REVISION', missingRevisionIds: missingIds },
            };
          }
          selectedRevs = [...requestedIds].map((id) => byId.get(id)!);
        } else {
          const latestByPath = new Map<string, WorkingCopyRevision>();
          for (const rev of allRevs) {
            const existing = latestByPath.get(rev.artifactPath);
            if (!existing || rev.workingRevisionNumber >= existing.workingRevisionNumber) {
              latestByPath.set(rev.artifactPath, rev);
            }
          }
          selectedRevs = [...latestByPath.values()];
        }
        const deletedPaths = Array.isArray(args.deletedPaths)
          ? args.deletedPaths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
          : [];
        const preservedUnknownPaths = Array.isArray(args.preservedUnknownPaths)
          ? args.preservedUnknownPaths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
          : [];
        const rawSnapshotId = asString(args.snapshotId).trim();
        const snapshotId = rawSnapshotId || `snap_${sourceApkSha256.slice(0, 12)}`;
        const chunkSizeRaw = typeof args.chunkSizeBytes === 'number' ? args.chunkSizeBytes : undefined;

        ctx.onToolProgress?.(`Packing and uploading working-copy overlay (${selectedRevs.length} file(s))…`);
        const overlayRes = await uploadWorkingCopyOverlayToCodespace({
          projectId: project.id,
          snapshotId,
          sourceApkSha256,
          revisions: selectedRevs,
          deletedPaths,
          preservedUnknownPaths,
          chunkSizeBytes: chunkSizeRaw,
          signal: ctx.signal,
          getAuthToken: ctx.getAuthToken,
          onProgress: (p) => {
            if (p.phase === 'uploading' && p.totalChunks) {
              ctx.onToolProgress?.(`Uploading overlay chunk ${p.chunkIndex}/${p.totalChunks} (${p.percent}%)…`);
              ctx.onToolProgressDetail?.({ message: `Uploading overlay (${p.percent}%)…`, percent: p.percent });
            }
          },
        });
        if (!overlayRes.ok) {
          const safeError = redactPotentialSecrets(overlayRes.message);
          return {
            ok: false,
            summary: `Failed to upload working-copy overlay (${overlayRes.code}): ${safeError}`,
            data: { code: overlayRes.code, error: safeError, status: overlayRes.status },
          };
        }
        ctx.recordActivity(
          'AI Uploaded Working-Copy Overlay',
          `${overlayRes.overlayArtifactId} (${overlayRes.entryCount} entries, ${overlayRes.byteSize} bytes)`,
        );
        return {
          ok: true,
          summary: `Uploaded overlay.zip (${overlayRes.byteSize} bytes, ${overlayRes.entryCount} entries, ${overlayRes.chunkCount} chunk(s)). Pass overlayArtifactId "${overlayRes.overlayArtifactId}" and overlayManifestSha256 "${overlayRes.overlayManifestSha256}" to APPLY_EDITS or start_apk_rebuild.`,
          data: {
            overlayArtifactId: overlayRes.overlayArtifactId,
            overlayManifestSha256: overlayRes.overlayManifestSha256,
            snapshotId: overlayRes.snapshotId,
            sourceApkSha256: overlayRes.sourceApkSha256,
            byteSize: overlayRes.byteSize,
            entryCount: overlayRes.entryCount,
            revisionIds: overlayRes.revisionIds,
            chunkCount: overlayRes.chunkCount,
            sha256Hex: overlayRes.sha256Hex,
          },
        };
      }

      case 'codespace_download_artifact': {
        const artifactId = asString(args.artifactId).trim();
        if (!artifactId) {
          return {
            ok: false,
            summary: 'Missing artifactId.',
            data: { error: 'Provide the artifactId returned by SIGN_APK (with registerOutputArtifact: true) or codespace_upload_active_apk.' },
          };
        }
        const expectedSha256 = asString(args.expectedSha256).trim() || undefined;
        const project = resolveProject(ctx, args.projectId);
        const targetProjectId = asString(args.projectId).trim() || project?.id || '';
        const sourceApkSha256 = project?.fileMetadata.sha256Hex?.toLowerCase() || '';
        ctx.onToolProgress?.(`Downloading artifact ${artifactId}…`);
        const downloaded = await downloadAndVerifyCodespaceArtifact({
          artifactId,
          expectedSha256,
          signal: ctx.signal,
          getAuthToken: ctx.getAuthToken,
          onProgress: (p) => {
            if (p.phase === 'downloading' && p.percent > 0) {
              const msg = `Downloading built APK (${p.percent}%)…`;
              ctx.onToolProgress?.(msg);
              ctx.onToolProgressDetail?.({ message: msg, percent: p.percent });
            } else if (p.phase === 'verifying') {
              const msg = 'Verifying downloaded APK SHA-256…';
              ctx.onToolProgress?.(msg);
              ctx.onToolProgressDetail?.({ message: msg, percent: 94 });
            }
          },
        });
        if (!downloaded.ok) {
          const detail = redactPotentialSecrets(downloaded.message || '').trim();
          return {
            ok: false,
            summary: detail
              ? `Failed to download/verify artifact "${artifactId}" (${downloaded.code}): ${detail}`
              : `Failed to download/verify artifact "${artifactId}" (${downloaded.code}).`,
            data: { code: downloaded.code, error: redactPotentialSecrets(downloaded.message), status: downloaded.status },
          };
        }

        const apkCheck = validateDownloadedApkBytes(downloaded.bytes, downloaded.contentType);
        if (!apkCheck.ok) {
          return {
            ok: false,
            summary: `Downloaded artifact "${artifactId}" failed APK validation (${apkCheck.code}): ${apkCheck.message}`,
            data: { code: apkCheck.code, error: apkCheck.message },
          };
        }

        const signerCertSha256 = asString(args.signerCertSha256).trim() || null;
        const schemesApplied = Array.isArray(args.schemesApplied)
          ? args.schemesApplied.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : [];
        const persistRes = targetProjectId
          ? await persistVerifiedApkToBuildHistory({
              projectId: targetProjectId,
              sourceApkSha256: sourceApkSha256 || downloaded.sha256Hex,
              sourcePackageName: project?.packageNameHint ?? null,
              artifactId,
              fileName: downloaded.fileName,
              outputSha256Hex: downloaded.sha256Hex,
              byteSize: downloaded.byteSize,
              signerCertSha256,
              schemesApplied,
              signingProfileId: asString(args.signingProfileId).trim() || null,
              verifiedIndependently: args.verifiedIndependently === true,
              persistence: ctx.buildPersistence,
            })
          : {
              persisted: false,
              buildHistoryJobId: null,
              readyForInstallQueue: false,
              quotaExceeded: false,
              error: 'No project selected for build-history persistence.',
            };

        const savedLocally =
          args.skipBrowserDownload === true
            ? false
            : saveBytesAsBrowserDownload(
                downloaded.bytes,
                downloaded.fileName,
                downloaded.contentType,
              );
        ctx.recordActivity('AI Downloaded Built APK', `${downloaded.fileName} (${downloaded.byteSize} bytes)`);
        const persistNote = persistRes.persisted
          ? `persisted to build history (${persistRes.buildHistoryJobId})`
          : persistRes.quotaExceeded
            ? 'NOT persisted to build history (storage quota exceeded)'
            : `NOT persisted to build history (${persistRes.error ?? 'unknown error'})`;
        return {
          ok: true,
          summary: `Downloaded and verified "${downloaded.fileName}" (${downloaded.byteSize} bytes); ${persistNote}${savedLocally ? '; local browser download triggered' : ''}.`,
          data: {
            artifactId,
            fileName: downloaded.fileName,
            byteSize: downloaded.byteSize,
            sha256Hex: downloaded.sha256Hex,
            contentType: downloaded.contentType,
            persistedToBuildHistory: persistRes.persisted,
            buildHistoryJobId: persistRes.buildHistoryJobId,
            readyForInstallQueue: persistRes.readyForInstallQueue,
            quotaExceeded: persistRes.quotaExceeded,
            ...(persistRes.error ? { persistenceError: persistRes.error } : {}),
            savedLocally,
          },
        };
      }

      case 'start_apk_rebuild': {
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const sourceApkSha256 =
          asString(args.sourceApkSha256).trim().toLowerCase() ||
          project?.fileMetadata.sha256Hex?.toLowerCase() ||
          '';
        if (!projectId || !/^[a-f0-9]{64}$/.test(sourceApkSha256)) {
          return {
            ok: false,
            summary: 'Missing projectId or valid 64-char SHA-256 sourceApkSha256.',
            data: {
              error:
                'Select an imported APK project or provide both projectId and a 64-character lowercase hex sourceApkSha256.',
            },
          };
        }
        const headers = await resolveCodespaceAuthHeaders(
          { 'Content-Type': 'application/json' },
          ctx.getAuthToken,
        );
        const initiatedBy: 'chat_ai' | 'team_ai' =
          ctx.caller === 'team_ai' ? 'team_ai' : 'chat_ai';
        const payload: Record<string, unknown> = {
          projectId,
          sourceApkSha256,
          initiatedBy,
          mode: asString(args.mode).trim() === 'incremental' ? 'incremental' : 'clean',
          targetFormat:
            asString(args.targetFormat).trim() === 'split_apks' ? 'split_apks' : 'single_apk',
          hasResourceEdits: Boolean(args.hasResourceEdits),
          hasManifestEdits: Boolean(args.hasManifestEdits),
          hasSmaliEdits: Boolean(args.hasSmaliEdits),
        };
        const idempotencyKey = asString(args.idempotencyKey).trim();
        if (idempotencyKey) payload.idempotencyKey = idempotencyKey;
        const signingProfileId = asString(args.signingProfileId).trim();
        if (signingProfileId) payload.signingProfileId = signingProfileId;
        if (Array.isArray(args.revisionIds)) {
          payload.revisionIds = args.revisionIds.filter((x): x is string => typeof x === 'string');
        }
        const overlayArtifactId = asString(args.overlayArtifactId).trim();
        if (overlayArtifactId) payload.overlayArtifactId = overlayArtifactId;
        const overlayManifestSha256 = asString(args.overlayManifestSha256).trim().toLowerCase();
        if (overlayManifestSha256) payload.overlayManifestSha256 = overlayManifestSha256;
        const smaliDirRelativePath = asString(args.smaliDirRelativePath).trim();
        if (smaliDirRelativePath) payload.smaliDirRelativePath = smaliDirRelativePath;
        if (args.allowUnsignedOutput === true) payload.allowUnsignedOutput = true;
        if (Array.isArray(args.edits) && args.edits.length > 0) payload.edits = args.edits;
        if (Array.isArray(args.transformations) && args.transformations.length > 0) {
          payload.transformations = args.transformations;
        }
        if (Array.isArray(args.splitEntries) && args.splitEntries.length > 0) {
          payload.splitEntries = args.splitEntries;
        }
        ctx.onToolProgress?.('Queueing shared durable APK rebuild job…');
        const res = await fetch(resolveAiApiUrl('/api/rebuild-jobs'), {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify(payload),
          signal: ctx.signal,
        });
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok || !json.ok) {
          const safeError = redactPotentialSecrets(String(json.message ?? ''));
          return {
            ok: false,
            summary: `Could not queue shared APK rebuild (${String(json.code ?? res.status)}).`,
            data: { code: json.code, error: safeError || undefined, status: res.status },
          };
        }
        const build = json.build as { buildId?: string; status?: string } | undefined;
        ctx.recordActivity('AI Queued Shared Rebuild', `${build?.buildId ?? projectId} (${build?.status ?? 'QUEUED'})`);
        return {
          ok: true,
          summary: json.deduplicated
            ? `Returned existing shared rebuild job "${build?.buildId}" (deduplicated, status: ${build?.status}).`
            : `Queued shared durable APK rebuild job "${build?.buildId}" (status: ${build?.status}).`,
          data: {
            build: json.build,
            deduplicated: Boolean(json.deduplicated),
            durable: Boolean(json.durable),
          },
        };
      }

      case 'get_apk_rebuild_status': {
        const actionRaw = asString(args.action).trim().toLowerCase() || 'status';
        const allowedActions = new Set(['status', 'report', 'list', 'download']);
        if (!allowedActions.has(actionRaw)) {
          return {
            ok: false,
            summary: `Unsupported read-only action "${actionRaw}".`,
            data: {
              error:
                'get_apk_rebuild_status is strictly read-only. Allowed actions: "status", "report", "list", "download".',
            },
          };
        }
        const action = actionRaw;
        const buildId = asString(args.buildId).trim();
        const projectId = asString(args.projectId).trim();
        if (action !== 'list' && !buildId) {
          return {
            ok: false,
            summary: `Missing buildId for action "${action}".`,
            data: { error: 'Provide buildId returned by start_apk_rebuild, or use action: "list".' },
          };
        }
        const headers = await resolveCodespaceAuthHeaders(undefined, ctx.getAuthToken);
        let path = '/api/rebuild-jobs';
        if (action === 'list') {
          path = projectId
            ? `/api/rebuild-jobs?projectId=${encodeURIComponent(projectId)}`
            : '/api/rebuild-jobs';
        } else if (action === 'status') {
          path = `/api/rebuild-jobs/${encodeURIComponent(buildId)}`;
        } else if (action === 'report') {
          path = `/api/rebuild-jobs/${encodeURIComponent(buildId)}/report`;
        } else if (action === 'download') {
          path = `/api/rebuild-jobs/${encodeURIComponent(buildId)}/download`;
        }
        const res = await fetch(resolveAiApiUrl(path), {
          method: 'GET',
          credentials: 'include',
          headers,
          signal: ctx.signal,
        });
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok || !json.ok) {
          return {
            ok: false,
            summary: `Shared rebuild "${action}" failed (${String(json.code ?? res.status)}).`,
            data: { code: json.code, error: json.message, status: res.status },
          };
        }
        return {
          ok: true,
          summary: `Completed shared rebuild "${action}"${buildId ? ` for ${buildId}` : ''}.`,
          data: json,
        };
      }

      case 'native_check_toolchain': {
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        const statusRes = await bridge.checkToolchain();
        if (!statusRes.ok) {
          return {
            ok: false,
            summary: `On-device Android build toolchain unavailable (${statusRes.code}).`,
            data: { code: statusRes.code, error: statusRes.message, available: false },
          };
        }
        const includeProbe = args.includeDeviceProbe !== false;
        const probeRes = includeProbe ? await bridge.getBuildToolchainProbe() : null;
        return {
          ok: true,
          summary: statusRes.data.dexAndSignReady
            ? `On-device ReaApkBuilder ready: baksmali=${statusRes.data.baksmaliReady}, smali=${statusRes.data.smaliReady}, zipalign=${statusRes.data.zipAlignReady}, apksig=${statusRes.data.apksigReady}, aapt2=${statusRes.data.aapt2Ready}.`
            : 'On-device ReaApkBuilder responded, but one or more pure-JVM build libraries are unavailable.',
          data: {
            toolchain: statusRes.data,
            deviceProbe: probeRes && probeRes.ok ? probeRes.data : null,
            deviceProbeError: probeRes && !probeRes.ok ? { code: probeRes.code, message: probeRes.message } : null,
            note: statusRes.data.aapt2
              ? `[${statusRes.data.aapt2.state}] ${statusRes.data.aapt2.message}`
              : statusRes.data.aapt2Ready
                ? 'On-device librea_aapt2.so self-test passed for local compile/link.'
                : 'On-device librea_aapt2.so is unavailable; resource/manifest compilation routes to the authenticated remote host worker.',
            ...(!statusRes.data.aapt2Ready
              ? {
                  fallbackGuidance: {
                    reason: statusRes.data.aapt2?.state ?? 'AAPT2_NOT_PACKAGED',
                    pureJvmAlternative: statusRes.data.dexAndSignReady
                      ? 'DEX/Smali-only edits can still be assembled, packaged, aligned, and signed on-device via native_assemble_smali, native_package_apk, native_zipalign_apk, and native_sign_apk.'
                      : null,
                    remoteWorkerFlow: [
                      'codespace_worker_health',
                      'codespace_upload_active_apk',
                      'codespace_run_rebuild_stage',
                      'codespace_download_artifact',
                    ],
                    message:
                      'Use the authenticated remote host rebuild worker (or start_apk_rebuild) for XML/resource/manifest compilation when librea_aapt2.so is not packaged or fails self-test.',
                  },
                }
              : {}),
          },
        };
      }

      case 'native_disassemble_dex': {
        const isSafeRel = (p: string): boolean => {
          const clean = p.trim().replaceAll('\\', '/');
          return (
            clean.length > 0 &&
            !clean.startsWith('/') &&
            !clean.includes('\0') &&
            !clean.split('/').some((seg) => seg === '..' || seg === '.')
          );
        };
        const normalizeSnapRel = (raw: string, pid: string, sid: string): string => {
          const clean = raw.trim().replaceAll('\\', '/');
          const prefix = `projects/${pid}/builds/${sid}/`;
          return pid && sid && clean.startsWith(prefix) ? clean.slice(prefix.length) : clean;
        };
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const snapshotId = asString(args.snapshotId).trim();
        const rawInputDex = asString(args.inputDexRelativePath).trim();
        const inputDexRelativePath = normalizeSnapRel(rawInputDex, projectId, snapshotId);
        const outputDirRelativePath = normalizeSnapRel(
          asString(args.outputDirRelativePath).trim() || 'smali',
          projectId,
          snapshotId,
        );
        if (!projectId || !snapshotId || !isSafeRel(rawInputDex) || !isSafeRel(inputDexRelativePath) || !isSafeRel(outputDirRelativePath)) {
          return {
            ok: false,
            summary: 'Missing projectId, snapshotId, or inputDexRelativePath.',
            data: { error: 'Provide snapshotId and safe inputDexRelativePath (and select/pass projectId).' },
          };
        }
        if (inputDexRelativePath.toLowerCase().endsWith('.apk')) {
          return {
            ok: false,
            summary: `On-device baksmali disassembly failed (INVALID_DEX): received APK archive "${inputDexRelativePath}" instead of a DEX entry (pass "staging/classes.dex").`,
            data: { code: 'INVALID_DEX', error: `Pass a DEX entry path such as "staging/classes.dex" instead of "${inputDexRelativePath}".` },
          };
        }
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        ctx.onToolProgress?.(`Disassembling ${inputDexRelativePath} on-device with baksmali…`);
        const res = await bridge.disassembleDex({
          projectId,
          snapshotId,
          inputDexRelativePath,
          outputDirRelativePath,
          ...(typeof args.apiLevel === 'number' ? { apiLevel: Math.floor(args.apiLevel) } : {}),
          ...(Array.isArray(args.classes)
            ? { classes: args.classes.filter((c): c is string => typeof c === 'string' && c.trim().length > 0) }
            : {}),
        });
        if (!res.ok) {
          const safeMsg = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `On-device baksmali disassembly failed (${res.code}): ${safeMsg}`,
            data: { code: res.code, error: safeMsg },
          };
        }
        ctx.recordActivity('AI Disassembled DEX On-Device', `${inputDexRelativePath} → ${res.data.smaliFileCount} Smali files`);
        return {
          ok: true,
          summary: `Disassembled "${inputDexRelativePath}" on-device into ${res.data.smaliFileCount} .smali file(s) at "${res.data.outputDirRelativePath}".`,
          data: res.data,
        };
      }

      case 'native_assemble_smali': {
        const isSafeRel = (p: string): boolean => {
          const clean = p.trim().replaceAll('\\', '/');
          return (
            clean.length > 0 &&
            !clean.startsWith('/') &&
            !clean.includes('\0') &&
            !clean.split('/').some((seg) => seg === '..' || seg === '.')
          );
        };
        const normalizeSnapRel = (raw: string, pid: string, sid: string): string => {
          const clean = raw.trim().replaceAll('\\', '/');
          const prefix = `projects/${pid}/builds/${sid}/`;
          return pid && sid && clean.startsWith(prefix) ? clean.slice(prefix.length) : clean;
        };
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const snapshotId = asString(args.snapshotId).trim();
        const rawSmaliDir = asString(args.smaliDirRelativePath).trim();
        const smaliDirRelativePath = rawSmaliDir ? normalizeSnapRel(rawSmaliDir, projectId, snapshotId) : undefined;
        const rawSmaliPaths = Array.isArray(args.smaliRelativePaths)
          ? args.smaliRelativePaths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          : undefined;
        const smaliRelativePaths = rawSmaliPaths?.map((p) => normalizeSnapRel(p, projectId, snapshotId));
        const outputDexRelativePath = normalizeSnapRel(
          asString(args.outputDexRelativePath).trim() || 'classes.dex',
          projectId,
          snapshotId,
        );
        if (
          !projectId ||
          !snapshotId ||
          (!smaliDirRelativePath && (!smaliRelativePaths || smaliRelativePaths.length === 0)) ||
          (rawSmaliDir && (!isSafeRel(rawSmaliDir) || !smaliDirRelativePath || !isSafeRel(smaliDirRelativePath))) ||
          (rawSmaliPaths && !rawSmaliPaths.every(isSafeRel)) ||
          (smaliRelativePaths && !smaliRelativePaths.every(isSafeRel)) ||
          !isSafeRel(outputDexRelativePath)
        ) {
          return {
            ok: false,
            summary: 'Missing projectId, snapshotId, or Smali input paths.',
            data: { error: 'Provide snapshotId and safe smaliDirRelativePath or smaliRelativePaths.' },
          };
        }
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        ctx.onToolProgress?.('Assembling Smali to DEX on-device…');
        const res = await bridge.assembleSmali({
          projectId,
          snapshotId,
          smaliDirRelativePath,
          smaliRelativePaths,
          outputDexRelativePath,
          ...(typeof args.apiLevel === 'number' ? { apiLevel: Math.floor(args.apiLevel) } : {}),
        });
        if (!res.ok) {
          const safeMsg = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `On-device Smali assembly failed (${res.code}): ${safeMsg}`,
            data: { code: res.code, error: safeMsg },
          };
        }
        ctx.recordActivity('AI Assembled Smali On-Device', `${res.data.outputDexRelativePath} (${res.data.byteSize} bytes)`);
        return {
          ok: true,
          summary: `Assembled Smali on-device into "${res.data.outputDexRelativePath}" (${res.data.byteSize} bytes, SHA-256 ${res.data.sha256Hex.slice(0, 12)}…).`,
          data: res.data,
        };
      }

      case 'native_zipalign_apk': {
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const snapshotId = asString(args.snapshotId).trim();
        const snapPrefix = `projects/${projectId}/builds/${snapshotId}/`;
        const norm = (raw: string): string => {
          const clean = raw.trim().replaceAll('\\', '/');
          return projectId && snapshotId && clean.startsWith(snapPrefix) ? clean.slice(snapPrefix.length) : clean;
        };
        const inputRelativePath = norm(asString(args.inputRelativePath));
        const outputRelativePath = norm(asString(args.outputRelativePath));
        if (!projectId || !snapshotId || !inputRelativePath || !outputRelativePath) {
          return {
            ok: false,
            summary: 'Missing projectId, snapshotId, inputRelativePath, or outputRelativePath.',
            data: { error: 'Provide snapshotId, inputRelativePath, and outputRelativePath.' },
          };
        }
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        ctx.onToolProgress?.(`Zipaligning ${inputRelativePath} on-device…`);
        const res = await bridge.zipAlignApk({
          projectId,
          snapshotId,
          inputRelativePath,
          outputRelativePath,
          alignNative16Kb: args.alignNative16Kb !== false,
        });
        if (!res.ok) {
          const safeMsg = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `On-device zipalign failed (${res.code}): ${safeMsg}`,
            data: { code: res.code, error: safeMsg },
          };
        }
        ctx.recordActivity('AI Zipaligned APK On-Device', `${res.data.outputRelativePath} (16KB=${res.data.alignNative16Kb})`);
        return {
          ok: true,
          summary: `Zipaligned "${inputRelativePath}" on-device → "${res.data.outputRelativePath}" (${res.data.alignedStoredCount} stored entries aligned, SHA-256 ${res.data.sha256Hex.slice(0, 12)}…).`,
          data: res.data,
        };
      }

      case 'native_sign_apk': {
        // Strictly reject plaintext passwords or private key arguments in AI tool calls.
        if ('storePassword' in args || 'keyPassword' in args || 'privateKey' in args || 'keystoreBase64' in args) {
          return {
            ok: false,
            summary: 'Plaintext keystore passwords and private keys are forbidden in AI tool calls.',
            data: {
              code: 'NO_PLAINTEXT_SECRETS',
              error: 'Use passwordless ANDROID_KEYSTORE aliases from AI tools, or sign USER_KEYSTORE_FILE manually in Build Studio.',
            },
          };
        }
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const snapshotId = asString(args.snapshotId).trim();
        const snapPrefix = `projects/${projectId}/builds/${snapshotId}/`;
        const norm = (raw: string): string => {
          const clean = raw.trim().replaceAll('\\', '/');
          return projectId && snapshotId && clean.startsWith(snapPrefix) ? clean.slice(snapPrefix.length) : clean;
        };
        const inputRelativePath = norm(asString(args.inputRelativePath));
        const outputRelativePath = norm(asString(args.outputRelativePath));
        const keyAlias = asString(args.keyAlias).trim();
        if (!projectId || !snapshotId || !inputRelativePath || !outputRelativePath || !keyAlias) {
          return {
            ok: false,
            summary: 'Missing projectId, snapshotId, inputRelativePath, outputRelativePath, or keyAlias.',
            data: { error: 'Provide snapshotId, inputRelativePath, outputRelativePath, and AndroidKeyStore keyAlias.' },
          };
        }
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        ctx.onToolProgress?.(`Signing ${inputRelativePath} on-device via AndroidKeyStore…`);
        const res = await bridge.signApk({
          projectId,
          snapshotId,
          inputRelativePath,
          outputRelativePath,
          custodyMode: 'ANDROID_KEYSTORE',
          keyAlias,
          v1SigningEnabled: args.v1SigningEnabled !== false,
          v2SigningEnabled: args.v2SigningEnabled !== false,
          v3SigningEnabled: args.v3SigningEnabled !== false,
        });
        if (!res.ok) {
          const safeMsg = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `On-device APK signing failed (${res.code}): ${safeMsg}`,
            data: { code: res.code, error: safeMsg },
          };
        }
        ctx.recordActivity('AI Signed APK On-Device', `${res.data.outputRelativePath} (${res.data.schemesApplied.join(', ')})`);
        return {
          ok: true,
          summary: `Signed and verified "${res.data.outputRelativePath}" on-device (schemes: ${res.data.schemesApplied.join(', ') || 'none'}, cert: ${res.data.signerCertSha256?.slice(0, 12) ?? 'unknown'}…).`,
          data: res.data,
        };
      }

      case 'native_verify_apk': {
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const snapshotId = asString(args.snapshotId).trim();
        const snapPrefix = `projects/${projectId}/builds/${snapshotId}/`;
        const rawTarget = asString(args.targetRelativePath).trim().replaceAll('\\', '/');
        const targetRelativePath = projectId && snapshotId && rawTarget.startsWith(snapPrefix)
          ? rawTarget.slice(snapPrefix.length)
          : rawTarget;
        if (!projectId || !snapshotId || !targetRelativePath) {
          return {
            ok: false,
            summary: 'Missing projectId, snapshotId, or targetRelativePath.',
            data: { error: 'Provide snapshotId and targetRelativePath.' },
          };
        }
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        ctx.onToolProgress?.(`Verifying ${targetRelativePath} on-device with ApkVerifier…`);
        const res = await bridge.verifyApk({
          projectId,
          snapshotId,
          targetRelativePath,
        });
        if (!res.ok) {
          const safeMsg = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `On-device APK verification failed (${res.code}): ${safeMsg}`,
            data: { code: res.code, error: safeMsg },
          };
        }
        return {
          ok: true,
          summary: res.data.verified
            ? `Verified "${targetRelativePath}" on-device (schemes: ${res.data.schemesApplied.join(', ') || 'none'}, cert: ${res.data.signerCertSha256?.slice(0, 12) ?? 'unknown'}…).`
            : `Signature verification FAILED for "${targetRelativePath}" (${res.data.errorCount} error(s)).`,
          data: res.data,
        };
      }

      case 'native_stage_snapshot': {
        const isSafeRel = (p: string): boolean => {
          const clean = p.trim().replaceAll('\\', '/');
          return (
            clean.length > 0 &&
            !clean.startsWith('/') &&
            !clean.includes('\0') &&
            !clean.split('/').some((seg) => seg === '..' || seg === '.')
          );
        };
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const snapshotId = asString(args.snapshotId).trim();
        if (!projectId || !snapshotId || !/^[A-Za-z0-9._-]+$/.test(snapshotId)) {
          return {
            ok: false,
            summary: 'Missing or invalid projectId / snapshotId.',
            data: { code: 'INVALID_SNAPSHOT_ID', error: 'Provide a valid snapshotId (alphanumeric, dot, underscore, hyphen).' },
          };
        }
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        if (!bridge.isAvailable) {
          return {
            ok: false,
            summary: 'On-device Android workspace unavailable (NATIVE_BRIDGE_UNAVAILABLE).',
            data: { code: 'NATIVE_BRIDGE_UNAVAILABLE', error: 'Native Android workspace is unavailable in this browser runtime.' },
          };
        }
        const staged: Array<{
          relativePath: string;
          snapshotRelativePath: string;
          sha256Hex: string;
          totalBytes: number;
        }> = [];
        let baseApkRelativePath: string | undefined;
        const stagedSmaliPaths: string[] = [];
        if (args.includeBaseApk !== false && project) {
          const apkBytes = ctx.loadProjectApkBytes
            ? await ctx.loadProjectApkBytes(project)
            : await localStore.getProjectArchive(project.id);
          if (apkBytes && apkBytes.byteLength > 0) {
            ctx.onToolProgress?.('Staging active APK bytes to native snapshot…');
            const baseRes = await bridge.writeSnapshotFileChunked({
              projectId,
              snapshotId,
              relativePath: 'base.apk',
              bytes: apkBytes,
            });
            if (!baseRes.ok) {
              return {
                ok: false,
                summary: `Failed staging base APK (${baseRes.code}).`,
                data: { code: baseRes.code, error: redactPotentialSecrets(baseRes.message) },
              };
            }
            baseApkRelativePath = 'staging/base.apk';
            staged.push({
              relativePath: baseRes.data.relativePath,
              snapshotRelativePath: 'staging/base.apk',
              sha256Hex: baseRes.data.sha256Hex,
              totalBytes: baseRes.data.totalBytes,
            });
          }
        }
        const rawFiles = Array.isArray(args.files) ? args.files : [];
        const encoder = new TextEncoder();
        for (const entry of rawFiles.slice(0, 64)) {
          if (!entry || typeof entry !== 'object') continue;
          const rec = entry as Record<string, unknown>;
          const relPath = asString(rec.relativePath).trim().replaceAll('\\', '/');
          const content = typeof rec.content === 'string' ? rec.content : null;
          if (!isSafeRel(relPath) || content === null) {
            return {
              ok: false,
              summary: 'Unsafe or invalid file entry in native_stage_snapshot.',
              data: { code: 'UNSAFE_PATH', error: `Invalid relativePath "${relPath}".` },
            };
          }
          const stagingRelPath = relPath.startsWith('staging/') ? relPath.slice('staging/'.length) : relPath;
          if (!isSafeRel(stagingRelPath)) {
            return {
              ok: false,
              summary: 'Unsafe or invalid file entry in native_stage_snapshot.',
              data: { code: 'UNSAFE_PATH', error: `Invalid relativePath "${relPath}".` },
            };
          }
          const fRes = await bridge.writeSnapshotFileChunked({
            projectId,
            snapshotId,
            relativePath: stagingRelPath,
            bytes: encoder.encode(content),
          });
          if (!fRes.ok) {
            return {
              ok: false,
              summary: `Failed staging "${relPath}" (${fRes.code}).`,
              data: { code: fRes.code, error: redactPotentialSecrets(fRes.message) },
            };
          }
          const snapshotRelativePath = `staging/${stagingRelPath}`;
          if (stagingRelPath.endsWith('.smali')) {
            stagedSmaliPaths.push(snapshotRelativePath);
          }
          staged.push({
            relativePath: fRes.data.relativePath,
            snapshotRelativePath,
            sha256Hex: fRes.data.sha256Hex,
            totalBytes: fRes.data.totalBytes,
          });
        }
        if (staged.length === 0) {
          return {
            ok: false,
            summary: 'No base APK or files were provided to stage.',
            data: { code: 'EMPTY_STAGE', error: 'Select a project with APK bytes or pass files[] entries.' },
          };
        }
        ctx.recordActivity('AI Staged Native Build Snapshot', `${snapshotId} (${staged.length} file(s))`);
        const summaryParts = [`Staged ${staged.length} file(s) into native snapshot "${snapshotId}"`];
        if (baseApkRelativePath) summaryParts.push(`base APK at "${baseApkRelativePath}"`);
        if (stagedSmaliPaths.length > 0) summaryParts.push(`${stagedSmaliPaths.length} .smali file(s)`);
        return {
          ok: true,
          summary: `${summaryParts.join(', ')}. Use snapshotRelativePath values with native_assemble_smali, native_package_apk, native_zipalign_apk, native_sign_apk, and native_verify_apk.`,
          data: {
            projectId,
            snapshotId,
            ...(baseApkRelativePath ? { baseApkRelativePath } : {}),
            ...(stagedSmaliPaths.length > 0 ? { stagedSmaliPaths } : {}),
            stagedFiles: staged,
          },
        };
      }

      case 'native_package_apk': {
        const isSafeRel = (p: string): boolean => {
          const clean = p.trim().replaceAll('\\', '/');
          return (
            clean.length > 0 &&
            !clean.startsWith('/') &&
            !clean.includes('\0') &&
            !clean.split('/').some((seg) => seg === '..' || seg === '.')
          );
        };
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const snapshotId = asString(args.snapshotId).trim();
        const snapPrefix = `projects/${projectId}/builds/${snapshotId}/`;
        const norm = (raw: string): string => {
          const clean = raw.trim().replaceAll('\\', '/');
          return projectId && snapshotId && clean.startsWith(snapPrefix) ? clean.slice(snapPrefix.length) : clean;
        };
        const rawBaseApk = asString(args.baseApkRelativePath).trim();
        const rawOutput = asString(args.outputRelativePath).trim();
        const rawOverlay = asString(args.overlayApkRelativePath).trim();
        const baseApkRelativePath = norm(rawBaseApk);
        const outputRelativePath = norm(rawOutput);
        const overlayApkRelativePath = rawOverlay ? norm(rawOverlay) : undefined;
        if (
          !projectId ||
          !snapshotId ||
          !isSafeRel(rawBaseApk) ||
          !isSafeRel(baseApkRelativePath) ||
          !isSafeRel(rawOutput) ||
          !isSafeRel(outputRelativePath)
        ) {
          return {
            ok: false,
            summary: 'Invalid or missing snapshot/APK relative path.',
            data: { code: 'UNSAFE_PATH', error: 'Provide safe relative paths for baseApkRelativePath and outputRelativePath.' },
          };
        }
        if (rawOverlay && (!isSafeRel(rawOverlay) || !overlayApkRelativePath || !isSafeRel(overlayApkRelativePath))) {
          return {
            ok: false,
            summary: 'Unsafe overlayApkRelativePath.',
            data: { code: 'UNSAFE_PATH', error: 'overlayApkRelativePath must be a safe relative path.' },
          };
        }
        const dexEntries = Array.isArray(args.dexEntries)
          ? args.dexEntries
              .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
              .map((e) => {
                const rawEntryPath = asString(e.relativePath).trim();
                return {
                  entryName: asString(e.entryName).trim(),
                  rawEntryPath,
                  relativePath: norm(rawEntryPath),
                  ...(typeof e.expectedSha256 === 'string' && e.expectedSha256.trim()
                    ? { expectedSha256: e.expectedSha256.trim() }
                    : {}),
                };
              })
              .filter((e) => e.entryName && isSafeRel(e.rawEntryPath) && isSafeRel(e.relativePath))
              .map(({ rawEntryPath: _raw, ...rest }) => rest)
          : [];
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        if (typeof bridge.packageApk !== 'function') {
          return {
            ok: false,
            summary: 'Native bridge does not implement packageApk.',
            data: { code: 'NATIVE_BRIDGE_UNAVAILABLE', error: 'packageApk is unavailable in this runtime.' },
          };
        }
        ctx.onToolProgress?.(`Packaging APK on-device → ${outputRelativePath}…`);
        const res = await bridge.packageApk({
          projectId,
          snapshotId,
          baseApkRelativePath,
          outputRelativePath,
          dexEntries,
          overlayApkRelativePath,
          alignNative16Kb: args.alignNative16Kb !== false,
          stripStaleSignatures: args.stripStaleSignatures !== false && args.stripExistingSignatures !== false,
        });
        if (!res.ok) {
          const safeMsg = redactPotentialSecrets(res.message);
          return {
            ok: false,
            summary: `On-device APK packaging failed (${res.code}): ${safeMsg}`,
            data: { code: res.code, error: safeMsg },
          };
        }
        ctx.recordActivity('AI Packaged APK On-Device', `${res.data.outputRelativePath} (${res.data.byteSize} bytes)`);
        return {
          ok: true,
          summary: `Packaged "${res.data.outputRelativePath}" on-device (${res.data.byteSize} bytes, SHA-256 ${res.data.sha256Hex.slice(0, 12)}…).`,
          data: res.data,
        };
      }

      case 'native_list_keystore_aliases': {
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        if (typeof bridge.listKeystoreAliases !== 'function') {
          return {
            ok: false,
            summary: 'Native AndroidKeyStore listing unavailable.',
            data: { code: 'NATIVE_BRIDGE_UNAVAILABLE', error: 'listKeystoreAliases is unavailable in this runtime.' },
          };
        }
        const res = await bridge.listKeystoreAliases({ custodyMode: 'ANDROID_KEYSTORE' });
        if (!res.ok) {
          return {
            ok: false,
            summary: `Failed listing AndroidKeyStore aliases (${res.code}).`,
            data: { code: res.code, error: redactPotentialSecrets(res.message) },
          };
        }
        return {
          ok: true,
          summary: `Found ${res.data.aliases.length} signing key alias(es) in AndroidKeyStore.`,
          data: res.data,
        };
      }

      case 'native_generate_keystore_key': {
        if ('storePassword' in args || 'keyPassword' in args || 'privateKey' in args || 'keystoreBase64' in args) {
          return {
            ok: false,
            summary: 'Plaintext passwords and private keys are forbidden in native_generate_keystore_key.',
            data: { code: 'NO_PLAINTEXT_SECRETS', error: 'AndroidKeyStore keys are hardware-backed and passwordless.' },
          };
        }
        const keyAlias = asString(args.keyAlias).trim();
        if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyAlias)) {
          return {
            ok: false,
            summary: 'Invalid keyAlias.',
            data: { code: 'INVALID_KEY_ALIAS', error: 'keyAlias must match /^[A-Za-z0-9._-]{1,64}$/.' },
          };
        }
        const algorithm = asString(args.algorithm).trim().toUpperCase() === 'EC' ? 'EC' : 'RSA';
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        if (typeof bridge.generateKeystoreKey !== 'function') {
          return {
            ok: false,
            summary: 'Native AndroidKeyStore key generation unavailable.',
            data: { code: 'NATIVE_BRIDGE_UNAVAILABLE', error: 'generateKeystoreKey is unavailable in this runtime.' },
          };
        }
        let validatedKeySize: 256 | 2048 | 3072 | 4096 | undefined;
        if (typeof args.keySize === 'number') {
          const rounded = Math.floor(args.keySize);
          if (rounded === 256 || rounded === 2048 || rounded === 3072 || rounded === 4096) {
            validatedKeySize = rounded;
          } else {
            return {
              ok: false,
              summary: 'Invalid keySize.',
              data: { code: 'INVALID_KEY_SIZE', error: 'keySize must be one of 256, 2048, 3072, or 4096.' },
            };
          }
        }
        ctx.onToolProgress?.(`Generating ${algorithm} key "${keyAlias}" in AndroidKeyStore…`);
        const res = await bridge.generateKeystoreKey({
          keyAlias,
          algorithm,
          ...(validatedKeySize !== undefined ? { keySize: validatedKeySize } : {}),
          ...(typeof args.commonName === 'string' && args.commonName.trim() ? { commonName: args.commonName.trim() } : {}),
          ...(typeof args.validityDays === 'number' ? { validityDays: Math.min(3650, Math.max(1, Math.floor(args.validityDays))) } : {}),
        });
        if (!res.ok) {
          return {
            ok: false,
            summary: `Key generation failed (${res.code}).`,
            data: { code: res.code, error: redactPotentialSecrets(res.message) },
          };
        }
        ctx.recordActivity('AI Generated AndroidKeyStore Key', `${keyAlias} (${algorithm})`);
        return {
          ok: true,
          summary: `Generated ${algorithm} key "${keyAlias}" in AndroidKeyStore (cert ${res.data.certSha256?.slice(0, 12) ?? 'unknown'}…).`,
          data: res.data,
        };
      }

      case 'native_compile_resources': {
        const isSafeRel = (p: string): boolean => {
          const clean = p.trim().replaceAll('\\', '/');
          return (
            clean.length > 0 &&
            !clean.startsWith('/') &&
            !clean.includes('\0') &&
            !clean.split('/').some((seg) => seg === '..' || seg === '.')
          );
        };
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const snapshotId = asString(args.snapshotId).trim();
        const inputFiles = Array.isArray(args.inputFiles)
          ? args.inputFiles.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          : [];
        const resourceRoot = asString(args.resourceRoot).trim() || 'staging/res';
        const outputDirectory = asString(args.outputDirectory).trim() || 'out/compiled_res';
        if (!projectId || !snapshotId || inputFiles.length === 0 || !inputFiles.every(isSafeRel) || !isSafeRel(resourceRoot) || !isSafeRel(outputDirectory)) {
          return {
            ok: false,
            summary: 'Invalid or unsafe paths passed to native_compile_resources.',
            data: { code: 'UNSAFE_PATH', error: 'Provide safe relative paths for inputFiles, resourceRoot, and outputDirectory.' },
          };
        }
        const aapt2FallbackGuidance = {
          pureJvmAlternative:
            'If only Smali/DEX changed (no XML/resource/manifest edits), skip AAPT2 compile and use native_assemble_smali -> native_package_apk -> native_zipalign_apk -> native_sign_apk.',
          remoteWorkerFlow: [
            'codespace_worker_health',
            'codespace_upload_active_apk',
            'codespace_run_rebuild_stage',
            'codespace_download_artifact',
          ],
          message:
            'On-device librea_aapt2.so is unavailable. Check codespace_worker_health and route resource compilation to the authenticated remote host rebuild worker (or start_apk_rebuild).',
        };
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        if (typeof bridge.compileResources !== 'function') {
          return {
            ok: false,
            summary: 'On-device AAPT2 compile unavailable; route resource compilation to the authenticated remote host worker.',
            data: {
              code: 'AAPT2_NOT_PACKAGED',
              error: 'compileResources is unavailable on this runtime.',
              fallbackGuidance: aapt2FallbackGuidance,
            },
          };
        }
        ctx.onToolProgress?.('Compiling resources via on-device librea_aapt2.so…');
        const res = await bridge.compileResources({
          projectId,
          snapshotId,
          operationId: asString(args.operationId).trim() || `ai_compile_${Date.now()}`,
          inputFiles,
          resourceRoot,
          outputDirectory,
        });
        if (!res.ok) {
          return {
            ok: false,
            summary: `On-device AAPT2 compile failed (${res.code}); fall back to remote host worker if configured.`,
            data: {
              code: res.code,
              error: redactPotentialSecrets(res.message),
              fallbackGuidance: aapt2FallbackGuidance,
            },
          };
        }
        return {
          ok: res.data.success,
          summary: res.data.success
            ? `Compiled ${res.data.compiledFiles.length} resource file(s) on-device.`
            : `On-device AAPT2 compile returned errors.`,
          data: res.data,
        };
      }

      case 'native_link_resources': {
        const isSafeRel = (p: string): boolean => {
          const clean = p.trim().replaceAll('\\', '/');
          return (
            clean.length > 0 &&
            !clean.startsWith('/') &&
            !clean.includes('\0') &&
            !clean.split('/').some((seg) => seg === '..' || seg === '.')
          );
        };
        const project = resolveProject(ctx, args.projectId);
        const projectId = asString(args.projectId).trim() || project?.id || '';
        const snapshotId = asString(args.snapshotId).trim();
        const compiledResourceFiles = Array.isArray(args.compiledResourceFiles)
          ? args.compiledResourceFiles.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          : [];
        const manifest = asString(args.manifest).trim() || 'staging/AndroidManifest.xml';
        const androidJar = asString(args.androidJar).trim() || 'staging/android.jar';
        const outputApk = asString(args.outputApk).trim() || 'out/resources.ap_';
        if (
          !projectId ||
          !snapshotId ||
          !compiledResourceFiles.every(isSafeRel) ||
          !isSafeRel(manifest) ||
          !isSafeRel(androidJar) ||
          !isSafeRel(outputApk)
        ) {
          return {
            ok: false,
            summary: 'Invalid or unsafe paths passed to native_link_resources.',
            data: { code: 'UNSAFE_PATH', error: 'Provide safe relative paths for compiledResourceFiles, manifest, androidJar, and outputApk.' },
          };
        }
        const aapt2FallbackGuidance = {
          pureJvmAlternative:
            'If only Smali/DEX changed (no XML/resource/manifest edits), skip AAPT2 link and use native_assemble_smali -> native_package_apk -> native_zipalign_apk -> native_sign_apk.',
          remoteWorkerFlow: [
            'codespace_worker_health',
            'codespace_upload_active_apk',
            'codespace_run_rebuild_stage',
            'codespace_download_artifact',
          ],
          message:
            'On-device librea_aapt2.so is unavailable. Check codespace_worker_health and route resource linking to the authenticated remote host rebuild worker (or start_apk_rebuild).',
        };
        const bridge = ctx.nativeBuildBridge ?? createNativeApkBuildBridge();
        if (typeof bridge.linkResources !== 'function') {
          return {
            ok: false,
            summary: 'On-device AAPT2 link unavailable; route resource linking to the authenticated remote host worker.',
            data: {
              code: 'AAPT2_NOT_PACKAGED',
              error: 'linkResources is unavailable on this runtime.',
              fallbackGuidance: aapt2FallbackGuidance,
            },
          };
        }
        ctx.onToolProgress?.('Linking resources via on-device librea_aapt2.so…');
        const res = await bridge.linkResources({
          projectId,
          snapshotId,
          operationId: asString(args.operationId).trim() || `ai_link_${Date.now()}`,
          compiledResourceFiles,
          manifest,
          androidJar,
          outputApk,
          ...(typeof args.targetSdk === 'number' ? { targetSdk: Math.floor(args.targetSdk) } : {}),
        });
        if (!res.ok) {
          return {
            ok: false,
            summary: `On-device AAPT2 link failed (${res.code}); fall back to remote host worker if configured.`,
            data: {
              code: res.code,
              error: redactPotentialSecrets(res.message),
              fallbackGuidance: aapt2FallbackGuidance,
            },
          };
        }
        return {
          ok: res.data.success,
          summary: res.data.success
            ? `Linked resources on-device into "${res.data.outputApk}" (${res.data.byteSize} bytes).`
            : 'On-device AAPT2 link returned errors.',
          data: res.data,
        };
      }

      default:
        return {
          ok: false,
          summary: `Unknown tool "${toolName}".`,
          data: { error: `Tool "${toolName}" is not registered in REA.` },
        };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? 'Tool execution error');
    return {
      ok: false,
      summary: `Tool "${toolName}" failed.`,
      data: { error: msg },
    };
  }
}

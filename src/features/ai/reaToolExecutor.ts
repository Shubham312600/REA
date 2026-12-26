import type {
  DecompiledClassRecord,
  EditableArtifactFormat,
  InspectorProject,
  LogEntry,
  LogLevel,
  SearchMatchMode,
  SearchScope,
  WorkingCopyRevision,
} from '../../core/models';
import { inspectCapabilities } from '../../core/capabilities';
import { editorStorage } from '../../core/editorStorage';
import { localStore } from '../../core/storage';
import { createSecurityLimitsFromPreset, validateSafeArchivePath } from '../../core/security';
import { analyzeManifestAndPermissions, parseSqliteStatic, runReadOnlySqliteInspectQuery } from '../../engines/advancedInspectionEngine';
import { compareApkPackages } from '../../engines/apkCompareEngine';
import { decodeBinaryXmlToString, isBinaryXml } from '../../engines/binaryXmlDecoder';
import { buildStaticCallGraph, extractBoundedNeighborhood } from '../../engines/callGraphEngine';
import {
  EDIT_CAPABILITY_MATRIX,
  computeSha256Hex,
  detectArtifactFormat,
} from '../../engines/editorEngine';
import { parseElfStatic } from '../../engines/elfInspectorEngine';
import { buildSearchIndex, executeIndexedSearch } from '../../engines/explorerEngine';
import {
  DEFAULT_DEVICE_PROFILE,
  compileLayoutToIr,
  detectPackerStubIndicators,
  discoverPreviewScreens,
} from '../../engines/previewEngine';
import { evaluateStaticSecurityFindings, summarizeSecurityPosture } from '../../engines/securityPostureEngine';
import type { AppRoute } from '../../state/AppStateContext';
import { REA_EDITABLE_FORMATS, truncateToolText } from './reaAgentTools';

export interface ReaToolExecutionContext {
  projects: InspectorProject[];
  selectedProjectId: string | null;
  logs: LogEntry[];
  navigate: (next: AppRoute) => void;
  selectProject: (projectId: string | null) => void;
  recordActivity: (title: string, detail: string) => void;
  appendLog: (level: LogLevel, tag: string, message: string, diagnosticId?: string) => LogEntry | null;
  showSnackbar: (message: string) => void;
}

export interface ReaToolExecutionResult {
  ok: boolean;
  summary: string;
  data: unknown;
  mutated?: {
    kind: 'EDIT' | 'RESTORE' | 'NAVIGATE';
    projectId?: string;
    artifactPath?: string;
    artifactId?: string;
    revisionNumber?: number;
    screen?: string;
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

function resolveProject(ctx: ReaToolExecutionContext, requestedId?: unknown): InspectorProject | null {
  const id = typeof requestedId === 'string' && requestedId.trim() ? requestedId.trim() : ctx.selectedProjectId;
  if (!id) return null;
  return ctx.projects.find((p) => p.id === id) ?? null;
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
  projectId: string,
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
  const cleanPath = artifactPath.trim();
  const dec = await localStore.getDecompilerData(projectId);
  const ext = await localStore.getExtractionReport(projectId);
  const revisions = await getLatestRevisionMap(projectId);

  // Case 1: Smali class (`smali:Lpkg/Class;` or matching descriptor)
  if (cleanPath.startsWith('smali:')) {
    const desc = cleanPath.slice('smali:'.length).trim();
    if (!dec) return { ok: false, error: 'Decompiler data is not available yet. Run Decompiler first.' };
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

  // Validate non-smali archive paths strictly against traversal
  const pathCheck = validateSafeArchivePath(cleanPath, createSecurityLimitsFromPreset('STANDARD'));
  if (!pathCheck.ok) {
    return { ok: false, error: `Unsafe artifact path rejected: ${pathCheck.error.userMessage}` };
  }

  const latest = revisions.get(cleanPath) ?? null;

  // Case 2: AndroidManifest.xml
  if (cleanPath === 'AndroidManifest.xml') {
    const rawBytes = await localStore.getExtractedEntry(projectId, cleanPath);
    let originalContent = ext?.manifestOverview?.decodedXml ?? '';
    if (!originalContent && rawBytes) {
      originalContent = isBinaryXml(rawBytes)
        ? decodeBinaryXmlToString(rawBytes).xml
        : new TextDecoder().decode(rawBytes);
    }
    if (!originalContent) {
      return { ok: false, error: 'Decoded AndroidManifest.xml is not available for this project.' };
    }
    return {
      ok: true,
      artifactId: makeArtifactIdForPath(cleanPath),
      artifactPath: cleanPath,
      format: 'DECODED_XML',
      originalContent,
      currentContent: latest ? latest.content : originalContent,
      originalSha256: await computeSha256Hex(originalContent),
      latestRevision: latest,
    };
  }

  // Case 3: Decoded XML document in decompiler cache
  const xmlDoc = dec?.xmlDocuments.find((d) => d.path === cleanPath);
  if (xmlDoc) {
    return {
      ok: true,
      artifactId: makeArtifactIdForPath(cleanPath),
      artifactPath: cleanPath,
      format: 'DECODED_XML',
      originalContent: xmlDoc.content,
      currentContent: latest ? latest.content : xmlDoc.content,
      originalSha256: await computeSha256Hex(xmlDoc.content),
      latestRevision: latest,
    };
  }

  // Case 4: Raw extracted entry
  const bytes = await localStore.getExtractedEntry(projectId, cleanPath);
  if (!bytes) {
    return { ok: false, error: `Artifact not found in extracted cache: ${cleanPath}` };
  }

  const format = detectArtifactFormat(cleanPath);
  if (isBinaryXml(bytes)) {
    const decoded = decodeBinaryXmlToString(bytes).xml;
    return {
      ok: true,
      artifactId: makeArtifactIdForPath(cleanPath),
      artifactPath: cleanPath,
      format: 'DECODED_XML',
      originalContent: decoded,
      currentContent: latest ? latest.content : decoded,
      originalSha256: await computeSha256Hex(decoded),
      latestRevision: latest,
    };
  }

  if (!REA_EDITABLE_FORMATS.has(format)) {
    return {
      ok: false,
      error: `Artifact "${cleanPath}" is ${EDIT_CAPABILITY_MATRIX[format].label} and cannot be read/edited as text.`,
    };
  }

  const originalContent = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return {
    ok: true,
    artifactId: makeArtifactIdForPath(cleanPath),
    artifactPath: cleanPath,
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
          isSelected: p.id === ctx.selectedProjectId,
          lastOpenedAtEpochMs: p.lastOpenedAtEpochMs,
        }));
        return {
          ok: true,
          summary: `Found ${list.length} imported project${list.length === 1 ? '' : 's'}.`,
          data: { total: list.length, selectedProjectId: ctx.selectedProjectId, projects: list },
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
        const ext = await localStore.getExtractionReport(project.id);
        if (!ext) return { ok: false, summary: 'No extraction report.', data: { error: 'Run artifact extraction first.' } };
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
        const dec = await localStore.getDecompilerData(project.id);
        if (!dec) return { ok: false, summary: 'Not decompiled yet.', data: { error: 'Run Decompiler first.' } };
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
        return {
          ok: true,
          summary: `Listed ${page.length} of ${filtered.length} classes.`,
          data: { total: filtered.length, offset, limit, classes: page },
        };
      }

      case 'search_code': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const dec = await localStore.getDecompilerData(project.id);
        if (!dec) return { ok: false, summary: 'Not decompiled yet.', data: { error: 'Run Decompiler first.' } };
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
        const dec = await localStore.getDecompilerData(project.id);
        if (!dec) return { ok: false, summary: 'Not decompiled yet.', data: { error: 'Run Decompiler first.' } };
        const identifier = asString(args.identifier).trim();
        const cls = findClassByIdentifier(dec.classes, identifier);
        if (!cls) return { ok: false, summary: `Class "${identifier}" not found.`, data: { error: `No class matched "${identifier}".` } };
        const format = asString(args.format, 'BOTH').toUpperCase();
        const startLine = asInt(args.startLine, 1, 1, 200000);
        const maxLines = asInt(args.maxLines, 220, 1, 500);
        const revisions = await getLatestRevisionMap(project.id);
        const smaliKey = `smali:${cls.descriptor}`;
        const latestRev = revisions.get(smaliKey) ?? null;
        const smaliCode = latestRev ? latestRev.content : cls.smaliCode;

        return {
          ok: true,
          summary: `Read ${cls.effectiveDisplayName}${latestRev ? ` (Smali rev #${latestRev.workingRevisionNumber})` : ''}.`,
          data: {
            classId: cls.classId,
            descriptor: cls.descriptor,
            editableArtifactPath: smaliKey,
            hasWorkingCopyEdit: Boolean(latestRev),
            workingRevisionNumber: latestRev?.workingRevisionNumber ?? null,
            superClass: cls.superClassDescriptor,
            interfaces: cls.interfaces,
            accessFlags: cls.accessFlags,
            fields: cls.fields.slice(0, 60),
            methods: cls.methods.slice(0, 80).map((m) => ({ name: m.name, descriptor: m.descriptor, displayName: m.displayName, accessFlags: m.accessFlags })),
            stringConstants: cls.stringConstants.slice(0, 80),
            javaLike: format === 'SMALI' ? undefined : sliceLines(cls.javaLikeCode, startLine, maxLines),
            smali: format === 'JAVA_LIKE' ? undefined : sliceLines(smaliCode, startLine, maxLines),
          },
        };
      }

      case 'read_manifest': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const ext = await localStore.getExtractionReport(project.id);
        const resolved = await readArtifactWithOverlay(project.id, 'AndroidManifest.xml');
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
        const dec = await localStore.getDecompilerData(project.id);
        const path = asString(args.path).trim();
        if (!path) {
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
        const resolved = await readArtifactWithOverlay(project.id, path);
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
        const dec = await localStore.getDecompilerData(project.id);
        if (!dec) return { ok: false, summary: 'Not decompiled yet.', data: { error: 'Run Decompiler first.' } };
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
        const resolved = await readArtifactWithOverlay(project.id, path);
        if (!resolved.ok) return { ok: false, summary: `Could not read ${path}.`, data: { error: resolved.error } };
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
        const filterPath = asString(args.artifactPath).trim();
        const revisions = await editorStorage.getRevisions(project.id);
        const filtered = filterPath ? revisions.filter((r) => r.artifactPath === filterPath) : revisions;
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
        const newContent = typeof args.newContent === 'string' ? args.newContent : '';
        const note = asString(args.note, 'Updated by REA AI Agent').slice(0, 200);
        if (!artifactPath) return { ok: false, summary: 'Missing artifactPath.', data: { error: 'artifactPath is required.' } };

        const resolved = await readArtifactWithOverlay(project.id, artifactPath);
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
          // Allow rejecting read-only / unsafe formats cleanly
          const check = validateSafeArchivePath(
            artifactPath.replace(/^smali:/, ''),
            createSecurityLimitsFromPreset('STANDARD'),
          );
          if (!artifactPath.startsWith('smali:') && !check.ok) {
            return { ok: false, summary: 'Rejected unsafe path.', data: { error: resolved.error } };
          }
          const reqFmt = asString(args.format).toUpperCase() as EditableArtifactFormat;
          const detected = artifactPath.startsWith('smali:') ? 'SMALI' : detectArtifactFormat(artifactPath);
          format = REA_EDITABLE_FORMATS.has(reqFmt) ? reqFmt : detected;
          if (!REA_EDITABLE_FORMATS.has(format)) {
            return { ok: false, summary: 'Read-only artifact.', data: { error: resolved.error } };
          }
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
        const replacement = typeof args.replacement === 'string' ? args.replacement : '';
        const replaceAll = Boolean(args.replaceAll);
        const note = asString(args.note, 'Patched by REA AI Agent').slice(0, 200);
        if (!target) {
          return { ok: false, summary: 'Empty target snippet.', data: { error: 'target must be non-empty.' } };
        }
        const resolved = await readArtifactWithOverlay(project.id, artifactPath);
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
        const resolved = await readArtifactWithOverlay(project.id, artifactPath);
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
        const dec = await localStore.getDecompilerData(project.id);
        if (!dec) return { ok: false, summary: 'Not decompiled yet.', data: { error: 'Run Decompiler first.' } };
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
        const [ext, dec] = await Promise.all([
          localStore.getExtractionReport(project.id),
          localStore.getDecompilerData(project.id),
        ]);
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
        const ext = await localStore.getExtractionReport(project.id);
        const report = analyzeManifestAndPermissions(ext ?? null, project);
        return {
          ok: true,
          summary: `Manifest analysis: ${report.permissions.length} permissions, ${report.exportedComponentCount} exported components.`,
          data: report,
        };
      }

      case 'detect_packers': {
        const project = resolveProject(ctx, args.projectId);
        if (!project) return { ok: false, summary: 'Project not found.', data: { error: 'No active project.' } };
        const [ext, dec] = await Promise.all([
          localStore.getExtractionReport(project.id),
          localStore.getDecompilerData(project.id),
        ]);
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
        const ext = await localStore.getExtractionReport(project.id);
        if (!ext) return { ok: false, summary: 'No extraction report.', data: { error: 'Extract artifacts first.' } };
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
        const bytes = await localStore.getExtractedEntry(project.id, path);
        if (!bytes) return { ok: false, summary: `Library not found: ${path}`, data: { error: `No cached bytes for ${path}.` } };
        const parsed = parseElfStatic(bytes, path);
        const maxSymbols = asInt(args.maxSymbols, 40, 1, 120);
        return {
          ok: true,
          summary: `Parsed ELF ${path} (${parsed.abi}, ${parsed.machine}).`,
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
        const ext = await localStore.getExtractionReport(project.id);
        if (!ext) return { ok: false, summary: 'No extraction report.', data: { error: 'Extract artifacts first.' } };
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
        const bytes = await localStore.getExtractedEntry(project.id, path);
        if (!bytes) return { ok: false, summary: `Database not found: ${path}`, data: { error: `No cached bytes for ${path}.` } };
        const art = ext.artifacts.find((a) => a.archivePath === path);
        const parsed = parseSqliteStatic(bytes, path, art?.sha256Hex ?? '0'.repeat(64));
        const query = asString(args.readOnlyQuery).trim();
        const queryResult = query
          ? runReadOnlySqliteInspectQuery(parsed.info, query, 40, bytes)
          : null;
        return {
          ok: true,
          summary: `Parsed SQLite ${path} (${parsed.info.tables.length} tables).`,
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
        const [ext, dec] = await Promise.all([
          localStore.getExtractionReport(project.id),
          localStore.getDecompilerData(project.id),
        ]);
        const screens = discoverPreviewScreens(ext ?? null, dec ?? null);
        const layoutPath = asString(args.layoutPath).trim();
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
        const resolved = await readArtifactWithOverlay(project.id, layoutPath);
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
        const project = resolveProject(ctx, args.projectId);
        const limit = asInt(args.logLimit, 40, 1, 100);
        const runtimeEvents = project ? await localStore.getRuntimeEvents(project.id) : [];
        const capabilities = inspectCapabilities().map((c) => ({
          id: c.id,
          title: c.title,
          status: c.status,
          readinessStatus: c.readinessStatus,
        }));
        return {
          ok: true,
          summary: `Retrieved ${Math.min(limit, ctx.logs.length)} diagnostic logs and ${runtimeEvents.length} runtime events.`,
          data: {
            logs: ctx.logs.slice(0, limit),
            runtimeEventsCount: runtimeEvents.length,
            recentRuntimeEvents: runtimeEvents.slice(-20),
            capabilities,
          },
        };
      }

      case 'navigate_app_screen': {
        const screen = asString(args.screen).trim().toLowerCase();
        const project = resolveProject(ctx, args.projectId);
        const targetId = project?.id ?? ctx.selectedProjectId;
        const route = buildNavRoute(screen, targetId, asString(args.artifactId).trim() || undefined);
        if (!route) {
          return {
            ok: false,
            summary: `Cannot navigate to "${screen}".`,
            data: { error: `Unknown screen "${screen}" or no project selected for a project-scoped route.` },
          };
        }
        if (project) ctx.selectProject(project.id);
        ctx.navigate(route);
        return {
          ok: true,
          summary: `Navigated to ${screen}.`,
          data: { navigatedTo: route },
          mutated: { kind: 'NAVIGATE', screen, projectId: targetId ?? undefined },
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

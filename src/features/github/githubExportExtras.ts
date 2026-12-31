import type {
  DecompilerProjectData,
  ExtractionReport,
  InspectorProject,
} from '../../core/models';
import {
  analyzeManifestAndPermissions,
  parseSqliteStatic,
  runReadOnlySqliteInspectQuery,
} from '../../engines/advancedInspectionEngine';
import { readProjectArchiveEntry } from '../../engines/apkEngine';
import { parseElfStatic } from '../../engines/elfInspectorEngine';
import {
  evaluateStaticSecurityFindings,
  summarizeSecurityPosture,
} from '../../engines/securityPostureEngine';
import type {
  ExportDatabaseReport,
  ExportNativeLibReport,
  ExportTextAsset,
  GitHubExportExtras,
} from './githubExportBuilder';

const MAX_TEXT_ASSET_FILES = 500;
const MAX_TEXT_ASSET_BYTES = 50_000_000;
const MAX_NATIVE_LIBS = 40;
const MAX_NATIVE_READ_BYTES = 16 * 1024 * 1024;
const MAX_DATABASES = 20;
const MAX_DB_READ_BYTES = 16 * 1024 * 1024;

const TEXT_CONFIG_EXT_RE =
  /\.(json|txt|properties|xml|html|htm|css|js|mjs|cjs|ts|yaml|yml|ini|cfg|conf|toml|md|csv|svg|graphql)$/i;
const DB_EXT_RE = /\.(db|sqlite|sqlite3|db3)$/i;

function isBinaryBuffer(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.byteLength, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function isCandidateTextAssetPath(archivePath: string): boolean {
  const lower = archivePath.toLowerCase();
  if (lower.startsWith('meta-inf/') || lower.endsWith('.dex') || lower.endsWith('.so')) return false;
  if (lower === 'androidmanifest.xml' || lower === 'resources.arsc') return false;
  if (lower.startsWith('assets/') || lower.startsWith('res/raw/')) {
    return TEXT_CONFIG_EXT_RE.test(lower);
  }
  return TEXT_CONFIG_EXT_RE.test(lower) && !lower.startsWith('res/');
}

/**
 * Collects bounded, secret-redacted text assets/configs, native ELF metadata reports,
 * SQLite schema/preview reports, and APK analysis summary for full repository exports.
 */
export async function collectGitHubExportExtras(
  project: InspectorProject,
  extraction: ExtractionReport | null,
  decompiled: DecompilerProjectData | null,
): Promise<GitHubExportExtras> {
  const textAssets: ExportTextAsset[] = [];
  const skippedAssets: Array<{ path: string; reason: string }> = [];
  const nativeReports: ExportNativeLibReport[] = [];
  const databaseReports: ExportDatabaseReport[] = [];

  if (extraction) {
    // 1. Text assets & configuration files
    const assetCandidates = extraction.artifacts.filter((a) => isCandidateTextAssetPath(a.archivePath));
    for (const art of assetCandidates) {
      if (textAssets.length >= MAX_TEXT_ASSET_FILES) {
        skippedAssets.push({ path: art.archivePath, reason: `Exceeded ${MAX_TEXT_ASSET_FILES}-file text asset limit` });
        continue;
      }
      if (art.byteSize > MAX_TEXT_ASSET_BYTES) {
        skippedAssets.push({ path: art.archivePath, reason: 'Exceeded 50 MB text asset limit' });
        continue;
      }
      const fetched = await readProjectArchiveEntry(project, art.archivePath, {
        maxEntryBytes: MAX_TEXT_ASSET_BYTES,
      });
      if (!fetched.bytes || fetched.rejected || fetched.oversized) {
        skippedAssets.push({
          path: art.archivePath,
          reason: fetched.oversized ? 'Oversized' : fetched.rejected ? 'Unsafe path' : 'Unreadable',
        });
        continue;
      }
      if (isBinaryBuffer(fetched.bytes)) {
        skippedAssets.push({ path: art.archivePath, reason: 'Binary content' });
        continue;
      }
      const content = new TextDecoder('utf-8', { fatal: false }).decode(fetched.bytes);
      textAssets.push({
        archivePath: fetched.normalizedPath ?? art.archivePath,
        content,
        byteSize: fetched.bytes.byteLength,
      });
    }

    // Track skipped binary assets/libs explicitly for honest reporting
    for (const art of extraction.artifacts) {
      const lower = art.archivePath.toLowerCase();
      if (
        (lower.startsWith('assets/') || lower.startsWith('res/raw/')) &&
        !TEXT_CONFIG_EXT_RE.test(lower)
      ) {
        if (skippedAssets.length < 250) {
          skippedAssets.push({ path: art.archivePath, reason: 'Binary asset' });
        }
      }
    }

    // 2. Native .so ELF static metadata & symbol summaries
    const nativeCandidates = extraction.artifacts
      .filter((a) => a.category === 'NATIVE_LIBS' || a.archivePath.toLowerCase().endsWith('.so'))
      .slice(0, MAX_NATIVE_LIBS);
    for (const art of nativeCandidates) {
      const fetched = await readProjectArchiveEntry(project, art.archivePath, {
        maxEntryBytes: MAX_NATIVE_READ_BYTES,
      });
      if (!fetched.bytes || fetched.rejected || fetched.oversized) {
        skippedAssets.push({
          path: art.archivePath,
          reason: fetched.oversized ? 'Native library exceeds 16 MB ELF inspection cap' : 'Native library unreadable',
        });
        continue;
      }
      const resolvedPath = fetched.normalizedPath ?? art.archivePath;
      const parsed = parseElfStatic(fetched.bytes, resolvedPath, art.sha256Hex ?? null);
      nativeReports.push({
        archivePath: parsed.archivePath,
        abi: parsed.abi,
        byteSize: parsed.byteSize,
        sha256Hex: parsed.sha256Hex,
        parseStatus: parsed.parseStatus,
        elfClass: parsed.elfClass,
        machine: parsed.machine,
        soname: parsed.soname,
        hasRelro: parsed.hasRelro,
        hasExecutableStack: parsed.hasExecutableStack,
        neededLibraries: parsed.neededLibraries.slice(0, 80),
        exportedSymbols: parsed.exportedSymbols.slice(0, 80).map((s) => s.name),
        importedSymbols: parsed.importedSymbols.slice(0, 80).map((s) => s.name),
        warnings: parsed.warnings.slice(0, 20),
      });
    }

    // 3. SQLite database schemas & bounded redacted previews
    const dbCandidates = extraction.artifacts
      .filter((a) => DB_EXT_RE.test(a.archivePath))
      .slice(0, MAX_DATABASES);
    for (const art of dbCandidates) {
      const fetched = await readProjectArchiveEntry(project, art.archivePath, {
        maxEntryBytes: MAX_DB_READ_BYTES,
      });
      if (!fetched.bytes || fetched.rejected || fetched.oversized) {
        skippedAssets.push({
          path: art.archivePath,
          reason: fetched.oversized ? 'Database exceeds 16 MB inspection cap' : 'Database unreadable',
        });
        continue;
      }
      const resolvedPath = fetched.normalizedPath ?? art.archivePath;
      const parsed = parseSqliteStatic(
        fetched.bytes,
        resolvedPath,
        art.sha256Hex ?? '0'.repeat(64),
      );
      const tables = parsed.info.tables.slice(0, 30).map((t, idx) => {
        let sampleRows: Record<string, unknown>[] | undefined;
        if (idx < 5 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(t.tableName)) {
          const preview = runReadOnlySqliteInspectQuery(
            parsed.info,
            `SELECT * FROM ${t.tableName} LIMIT 10`,
            10,
            fetched.bytes!,
          );
          if (preview.allowed && Array.isArray(preview.rows) && preview.rows.length > 0) {
            const cols = Array.isArray(preview.columns) ? preview.columns : t.columns.map((c) => c.name);
            sampleRows = preview.rows.map((rowArr) => {
              const obj: Record<string, unknown> = {};
              for (let cIdx = 0; cIdx < cols.length; cIdx += 1) {
                obj[cols[cIdx] ?? `col_${cIdx}`] = rowArr[cIdx] ?? null;
              }
              return obj;
            });
          }
        }
        return {
          name: t.tableName,
          sql: t.createSqlRedacted || null,
          columns: t.columns.map((c) => ({ name: c.name, declaredType: c.type })),
          ...(sampleRows ? { sampleRows } : {}),
        };
      });
      databaseReports.push({
        archivePath: parsed.info.archivePath,
        byteSize: parsed.info.byteSize,
        sha256Hex: parsed.info.sha256Hex,
        parseStatus: parsed.info.parseStatus,
        pageSize: parsed.info.pageSize,
        textEncoding: parsed.info.textEncoding,
        redactedFieldCount: parsed.redactedFieldCount,
        tables,
        warnings: parsed.info.warnings.slice(0, 20),
      });
    }
  }

  // 4. Unified APK analysis summary (manifest + security posture + extraction stats)
  let analysisSummary: Record<string, unknown> | null = null;
  if (extraction || decompiled) {
    const manifestReport = extraction ? analyzeManifestAndPermissions(extraction, project) : null;
    const security = evaluateStaticSecurityFindings({
      manifest: extraction?.manifestOverview ?? null,
      decompilerData: decompiled ?? null,
    });
    const securitySummary = summarizeSecurityPosture(security.findings, security.missingEvidence);
    analysisSummary = {
      generatedAt: new Date().toISOString(),
      project: {
        id: project.id,
        name: project.name,
        packageName: project.packageNameHint,
        versionName: project.versionName,
        versionCode: project.versionCode,
        sha256: project.fileMetadata.sha256Hex,
      },
      extraction: extraction
        ? {
            status: extraction.status,
            extractionVersion: extraction.extractionVersion,
            totalEntries: extraction.totalEntries,
            totalUncompressedBytes: extraction.totalUncompressedBytes,
            categoryCounts: extraction.categoryCounts,
          }
        : null,
      decompilation: decompiled
        ? {
            status: decompiled.job.status,
            totalDexCount: decompiled.job.totalDexCount,
            totalClassCount: decompiled.job.totalClassCount,
            decompiledClassCount: decompiled.job.decompiledClassCount,
            totalMethodCount: decompiled.job.totalMethodCount,
            decodedResourceCount: decompiled.job.decodedResourceCount,
            xmlDocumentsCount: decompiled.xmlDocuments.length,
          }
        : null,
      manifestSummary: manifestReport
        ? {
            packageName: manifestReport.packageName,
            permissionsCount: manifestReport.permissions.length,
            exportedComponentCount: manifestReport.exportedComponentCount,
            permissions: manifestReport.permissions.slice(0, 100),
          }
        : null,
      securityPosture: {
        summary: securitySummary,
        findingsCount: security.findings.length,
        findings: security.findings.slice(0, 80).map((f) => ({
          ruleId: f.ruleId,
          title: f.title,
          severity: f.severity,
          confidence: f.confidence,
          category: f.category,
          location: f.evidence?.[0]?.artifactPath ?? null,
        })),
      },
    };
  }

  return {
    textAssets,
    skippedAssets,
    nativeReports,
    databaseReports,
    analysisSummary,
  };
}

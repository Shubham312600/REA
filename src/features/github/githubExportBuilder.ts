import type {
  DecompilerProjectData,
  InspectorProject,
  WorkingCopyRevision,
} from '../../core/models';
import { redactPotentialSecrets } from '../ai/reaAgentTools';

export interface GitHubExportFile {
  path: string;
  content: string;
  source: 'decompiled' | 'edited' | 'metadata';
}

export interface GitHubExportOptions {
  includeJavaLike: boolean;
  includeSmali: boolean;
  includeXml: boolean;
  includeResources: boolean;
  includeEdits: boolean;
  includeAssetsAndConfigs?: boolean;
  includeDatabaseReports?: boolean;
  includeNativeReports?: boolean;
  includeAndroidResLayout?: boolean;
  includeCiAndChecks?: boolean;
}

export interface ExportTextAsset {
  archivePath: string;
  content: string;
  byteSize: number;
}

export interface ExportNativeLibReport {
  archivePath: string;
  abi: string;
  byteSize: number;
  sha256Hex: string | null;
  parseStatus: string;
  elfClass: string;
  machine: string;
  soname: string | null;
  hasRelro?: boolean;
  hasExecutableStack?: boolean;
  neededLibraries: string[];
  exportedSymbols: string[];
  importedSymbols: string[];
  warnings: string[];
}

export interface ExportDatabaseReport {
  archivePath: string;
  byteSize: number;
  sha256Hex: string;
  parseStatus: string;
  pageSize: number | null;
  textEncoding: string | null;
  redactedFieldCount: number;
  tables: Array<{
    name: string;
    sql: string | null;
    columns: Array<{ name: string; declaredType: string }>;
    sampleRows?: Record<string, unknown>[];
  }>;
  warnings: string[];
}

export interface GitHubExportExtras {
  textAssets?: ExportTextAsset[];
  skippedAssets?: Array<{ path: string; reason: string }>;
  nativeReports?: ExportNativeLibReport[];
  databaseReports?: ExportDatabaseReport[];
  analysisSummary?: Record<string, unknown> | null;
}

export interface ExportChecklistItem {
  label: string;
  status: 'present' | 'summary_only' | 'missing' | 'not_applicable';
  detail: string;
}

export interface GitHubExportBundle {
  files: GitHubExportFile[];
  totalBytes: number;
  counts: {
    javaLike: number;
    smali: number;
    xml: number;
    resources: number;
    edits: number;
    assetsAndConfigs: number;
    databaseReports: number;
    nativeReports: number;
    androidResMirror: number;
    ciAndChecks: number;
    metadata: number;
  };
  skippedOversized: string[];
  skippedAssets: Array<{ path: string; reason: string }>;
  checklist: ExportChecklistItem[];
}

export interface ProjectGitHubLink {
  owner: string;
  repo: string;
  branch: string;
  lastCommitSha?: string;
  lastCommitUrl?: string;
  lastPushedAtEpochMs?: number;
  lastFileCount?: number;
}

const GITHUB_LINKS_STORAGE_KEY = 'apkinspector.github_links.v1';
const MAX_SINGLE_FILE_BYTES = 50_000_000;

export const DEFAULT_GITHUB_EXPORT_OPTIONS: GitHubExportOptions = {
  includeJavaLike: true,
  includeSmali: true,
  includeXml: true,
  includeResources: true,
  includeEdits: true,
  includeAssetsAndConfigs: true,
  includeDatabaseReports: true,
  includeNativeReports: true,
  includeAndroidResLayout: true,
  includeCiAndChecks: true,
};

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function safeSegment(raw: string): string {
  const cleaned = raw.replace(/\\/g, '/').replace(/[^A-Za-z0-9._-]/g, '_');
  return cleaned.length > 0 && cleaned !== '.' && cleaned !== '..' ? cleaned : 'item';
}

function normalizeRelativePath(raw: string): string {
  const normalized = raw.replace(/\\/g, '/').trim().replace(/^\/+/, '');
  return normalized
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..' && seg.toLowerCase() !== '.git')
    .map((seg) => safeSegment(seg))
    .join('/');
}

function descriptorToRelativeClassPath(descriptor: string, ext: 'java' | 'smali'): string {
  const stripped = descriptor.replace(/^L/, '').replace(/;$/, '');
  const parts = stripped.split('/').filter(Boolean).map(safeSegment);
  if (parts.length === 0) return `unknown/Class.${ext}`;
  return `${parts.join('/')}.${ext}`;
}

function buildVerifyExportScript(): string {
  return `#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const manifestPath = 'rea-export-manifest.json';
if (!existsSync(manifestPath)) {
  console.error('Missing rea-export-manifest.json');
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const required = ['README.md', 'rea-export-manifest.json'];
for (const rel of required) {
  if (!existsSync(rel)) {
    console.error(\`Missing required export file: \${rel}\`);
    process.exit(1);
  }
}

const SECRET_PATTERNS = [
  /AIza[0-9A-Za-z\\-_]{20,}/,
  /\\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9\\-_]{15,}|ATBB[A-Za-z0-9\\-_]{15,})\\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];

let scanned = 0;
let findings = 0;

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules') continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full);
      continue;
    }
    if (st.size > 1_500_000) continue;
    if (full.endsWith('scripts/verify-export.mjs')) continue;
    const text = readFileSync(full, 'utf8');
    scanned += 1;
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(text)) {
        console.error(\`Potential unredacted secret pattern in \${full}\`);
        findings += 1;
      }
    }
  }
}

walk('.');
console.log(\`Verified export for "\${manifest?.project?.name || 'unknown'}" — scanned \${scanned} files, \${findings} finding(s).\`);
if (findings > 0) {
  process.exit(1);
}
`;
}

function buildVerifyWorkflowYaml(): string {
  return `name: Verify REA Export

on:
  push:
    branches: [main]
  pull_request:

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - name: Verify exported manifest & scan for raw secrets
        run: node scripts/verify-export.mjs
`;
}

/**
 * Keeps only the highest workingRevisionNumber for each artifactPath so every
 * user or AI edit overlays cleanly onto the exported repository tree.
 */
export function selectLatestRevisions(
  revisions: WorkingCopyRevision[],
): WorkingCopyRevision[] {
  const byPath = new Map<string, WorkingCopyRevision>();
  for (const rev of revisions) {
    const key = normalizeRelativePath(rev.artifactPath);
    if (!key) continue;
    const prev = byPath.get(key);
    if (!prev || rev.workingRevisionNumber >= prev.workingRevisionNumber) {
      byPath.set(key, rev);
    }
  }
  return Array.from(byPath.values());
}

/**
 * Builds a clean, deterministic repository file tree from a project's
 * decompiled data, latest saved working-copy edits, and optional assets/reports/CI extras.
 */
export function buildGitHubExportBundle(
  project: Pick<InspectorProject, 'id' | 'name' | 'packageNameHint' | 'versionName' | 'versionCode'>,
  decompiled: DecompilerProjectData | null,
  revisions: WorkingCopyRevision[],
  options: GitHubExportOptions = DEFAULT_GITHUB_EXPORT_OPTIONS,
  extras?: GitHubExportExtras,
): GitHubExportBundle {
  const fileMap = new Map<string, GitHubExportFile>();
  const skippedOversized: string[] = [];
  const skippedAssets = extras?.skippedAssets ? [...extras.skippedAssets] : [];
  const counts = {
    javaLike: 0,
    smali: 0,
    xml: 0,
    resources: 0,
    edits: 0,
    assetsAndConfigs: 0,
    databaseReports: 0,
    nativeReports: 0,
    androidResMirror: 0,
    ciAndChecks: 0,
    metadata: 0,
  };

  const putFile = (path: string, content: string, source: GitHubExportFile['source']) => {
    const cleanPath = normalizeRelativePath(path);
    if (!cleanPath) return false;
    if (utf8ByteLength(content) > MAX_SINGLE_FILE_BYTES) {
      skippedOversized.push(cleanPath);
      return false;
    }
    fileMap.set(cleanPath, { path: cleanPath, content, source });
    return true;
  };

  const wantAssets = options.includeAssetsAndConfigs ?? false;
  const wantDbReports = options.includeDatabaseReports ?? false;
  const wantNativeReports = options.includeNativeReports ?? false;
  const wantResMirror = options.includeAndroidResLayout ?? false;
  const wantCi = options.includeCiAndChecks ?? false;

  if (decompiled) {
    if (options.includeXml) {
      for (const doc of decompiled.xmlDocuments) {
        const rel = normalizeRelativePath(doc.path);
        if (!rel) continue;
        const targetPath = rel.startsWith('xml/') ? rel : `xml/${rel}`;
        if (putFile(targetPath, doc.content, 'decompiled')) {
          counts.xml += 1;
        }
        if (wantResMirror && rel.startsWith('res/')) {
          if (putFile(rel, doc.content, 'decompiled')) {
            counts.androidResMirror += 1;
          }
        }
      }
    }

    if (options.includeJavaLike) {
      for (const cls of decompiled.classes) {
        if (!cls.javaLikeCode) continue;
        const targetPath = `java-like/${descriptorToRelativeClassPath(cls.descriptor, 'java')}`;
        if (putFile(targetPath, cls.javaLikeCode, 'decompiled')) {
          counts.javaLike += 1;
        }
      }
    }

    if (options.includeSmali) {
      for (const cls of decompiled.classes) {
        if (!cls.smaliCode) continue;
        const dexFolder = safeSegment(cls.dexFileName || 'classes.dex');
        const targetPath = `smali/${dexFolder}/${descriptorToRelativeClassPath(cls.descriptor, 'smali')}`;
        if (putFile(targetPath, cls.smaliCode, 'decompiled')) {
          counts.smali += 1;
        }
      }
    }

    if (options.includeResources && decompiled.resources.length > 0) {
      const json = JSON.stringify(decompiled.resources, null, 2);
      if (putFile('resources/decoded-resources.json', json, 'decompiled')) {
        counts.resources = 1;
      }
    }
  }

  // Overlay latest user and AI working-copy revisions directly onto exported paths
  const latestRevs = options.includeEdits ? selectLatestRevisions(revisions) : [];
  for (const rev of latestRevs) {
    const cleanRel = normalizeRelativePath(rev.artifactPath);
    if (!cleanRel) continue;
    let targetPath: string;
    if (rev.format === 'SMALI') {
      const existingSmali = Array.from(fileMap.keys()).find(
        (p) => p.startsWith('smali/') && p.endsWith(`/${cleanRel}`),
      );
      targetPath = existingSmali || `edits/${cleanRel}`;
    } else if (cleanRel.endsWith('.xml')) {
      const xmlTarget = cleanRel.startsWith('xml/') ? cleanRel : `xml/${cleanRel}`;
      targetPath = fileMap.has(xmlTarget) ? xmlTarget : `edits/${cleanRel}`;
      if (wantResMirror && cleanRel.startsWith('res/') && fileMap.has(cleanRel)) {
        putFile(cleanRel, rev.content, 'edited');
      }
    } else {
      targetPath = fileMap.has(cleanRel) ? cleanRel : `edits/${cleanRel}`;
    }
    if (putFile(targetPath, rev.content, 'edited')) {
      counts.edits += 1;
    }
  }

  // Text assets and configuration files (redacted against accidental raw secrets)
  if (wantAssets && extras?.textAssets && extras.textAssets.length > 0) {
    for (const asset of extras.textAssets) {
      const rel = normalizeRelativePath(asset.archivePath);
      if (!rel) continue;
      const targetPath =
        rel.startsWith('assets/') || rel.startsWith('res/') ? rel : `configs/${rel}`;
      const sanitized = redactPotentialSecrets(asset.content);
      if (putFile(targetPath, sanitized, 'decompiled')) {
        counts.assetsAndConfigs += 1;
      }
    }
  }

  // Native library ELF metadata & symbol reports
  if (wantNativeReports && extras?.nativeReports && extras.nativeReports.length > 0) {
    for (const report of extras.nativeReports) {
      const abi = safeSegment(report.abi || 'unknown');
      const fileName = safeSegment(report.archivePath.split('/').pop() || 'library.so');
      const reportPath = `reports/native-libs/${abi}/${fileName}.json`;
      const json = JSON.stringify(report, null, 2);
      if (putFile(reportPath, json, 'metadata')) {
        counts.nativeReports += 1;
      }
    }
    putFile(
      'reports/native-libs/index.json',
      JSON.stringify(
        {
          totalLibraries: extras.nativeReports.length,
          note: 'Static ELF metadata and symbols only; raw compiled .so binaries are excluded from text-only exports.',
          libraries: extras.nativeReports.map((r) => ({
            archivePath: r.archivePath,
            abi: r.abi,
            byteSize: r.byteSize,
            machine: r.machine,
            parseStatus: r.parseStatus,
            hasRelro: r.hasRelro ?? null,
            hasExecutableStack: r.hasExecutableStack ?? null,
            neededCount: r.neededLibraries.length,
            exportedCount: r.exportedSymbols.length,
            importedCount: r.importedSymbols.length,
          })),
        },
        null,
        2,
      ),
      'metadata',
    );
  }

  // SQLite database schema & redacted preview reports
  if (wantDbReports && extras?.databaseReports && extras.databaseReports.length > 0) {
    for (const report of extras.databaseReports) {
      const safeName = normalizeRelativePath(report.archivePath).replace(/\//g, '__');
      const reportPath = `reports/databases/${safeName}.json`;
      const json = JSON.stringify(report, null, 2);
      if (putFile(reportPath, json, 'metadata')) {
        counts.databaseReports += 1;
      }
    }
    putFile(
      'reports/databases/index.json',
      JSON.stringify(
        {
          totalDatabases: extras.databaseReports.length,
          note: 'Static SQLite schema and bounded redacted row previews only; raw binary database files are excluded.',
          databases: extras.databaseReports.map((r) => ({
            archivePath: r.archivePath,
            byteSize: r.byteSize,
            parseStatus: r.parseStatus,
            tableCount: r.tables.length,
            redactedFieldCount: r.redactedFieldCount,
          })),
        },
        null,
        2,
      ),
      'metadata',
    );
  }

  // APK analysis summary report
  if (extras?.analysisSummary) {
    putFile(
      'reports/apk-analysis-summary.json',
      redactPotentialSecrets(JSON.stringify(extras.analysisSummary, null, 2)),
      'metadata',
    );
  }

  // Verification script and GitHub Actions CI workflow
  if (wantCi) {
    if (putFile('scripts/verify-export.mjs', buildVerifyExportScript(), 'metadata')) {
      counts.ciAndChecks += 1;
    }
    if (putFile('.github/workflows/verify-export.yml', buildVerifyWorkflowYaml(), 'metadata')) {
      counts.ciAndChecks += 1;
    }
  }

  const hasManifest =
    fileMap.has('xml/AndroidManifest.xml') || fileMap.has('AndroidManifest.xml');

  const checklist: ExportChecklistItem[] = [
    {
      label: 'README.md',
      status: 'present',
      detail: 'Generated overview with export directory layout and counts.',
    },
    {
      label: 'AndroidManifest.xml',
      status: hasManifest ? 'present' : 'missing',
      detail: hasManifest ? 'Decoded manifest XML exported.' : 'Not available (run extraction/decompilation first).',
    },
    {
      label: 'APK analysis summary',
      status: fileMap.has('reports/apk-analysis-summary.json') ? 'present' : 'summary_only',
      detail: fileMap.has('reports/apk-analysis-summary.json')
        ? 'Manifest permissions, components, security findings, and counts included.'
        : 'Basic metadata in rea-export-manifest.json.',
    },
    {
      label: 'Reconstructed Java-like code',
      status: counts.javaLike > 0 ? 'present' : 'missing',
      detail:
        counts.javaLike > 0
          ? `${counts.javaLike} reconstructed class view(s) (reference only — APKs do not contain original Kotlin/Java source).`
          : 'No decompiled Java-like classes included.',
    },
    {
      label: 'DEX/Smali source files',
      status: counts.smali > 0 ? 'present' : 'missing',
      detail: counts.smali > 0 ? `${counts.smali} Smali class file(s) grouped per DEX.` : 'No Smali files included.',
    },
    {
      label: 'Android resources (res/ & ARSC)',
      status: counts.androidResMirror > 0 || counts.resources > 0 || counts.xml > 0 ? 'present' : 'missing',
      detail: `${counts.xml} decoded XML doc(s), ${counts.androidResMirror} mirrored under res/, ARSC JSON: ${counts.resources ? 'yes' : 'no'}.`,
    },
    {
      label: 'Text assets & configs',
      status: counts.assetsAndConfigs > 0 ? 'present' : skippedAssets.length > 0 ? 'summary_only' : 'missing',
      detail:
        counts.assetsAndConfigs > 0
          ? `${counts.assetsAndConfigs} redacted text asset/config file(s) exported (${skippedAssets.length} binary/large skipped).`
          : 'No text assets or config files exported.',
    },
    {
      label: 'Native libraries (ELF metadata)',
      status: counts.nativeReports > 0 ? 'summary_only' : 'not_applicable',
      detail:
        counts.nativeReports > 0
          ? `${counts.nativeReports} static ELF metadata/symbol report(s) under reports/native-libs/ (raw .so binaries excluded).`
          : 'No native .so library reports included.',
    },
    {
      label: 'Database exports (SQLite)',
      status: counts.databaseReports > 0 ? 'summary_only' : 'not_applicable',
      detail:
        counts.databaseReports > 0
          ? `${counts.databaseReports} schema + redacted row preview report(s) under reports/databases/.`
          : 'No SQLite database reports included.',
    },
    {
      label: 'Verification checks & CI workflow',
      status: counts.ciAndChecks > 0 ? 'present' : 'missing',
      detail:
        counts.ciAndChecks > 0
          ? 'Includes scripts/verify-export.mjs and .github/workflows/verify-export.yml.'
          : 'CI verification workflow omitted.',
    },
  ];

  const readmeLines = [
    `# ${project.name}`,
    '',
    'Exported from **APK Inspector Studio (REA)**.',
    '',
    `- **Package:** \`${project.packageNameHint || 'unknown'}\``,
    `- **Version:** \`${project.versionName || 'unknown'}\` (code \`${project.versionCode ?? 'n/a'}\`)`,
    `- **Reconstructed Java-like classes:** ${counts.javaLike}`,
    `- **Smali classes:** ${counts.smali}`,
    `- **Decoded XML files:** ${counts.xml}`,
    `- **Mirrored \`res/\` XML files:** ${counts.androidResMirror}`,
    `- **Text assets & configs:** ${counts.assetsAndConfigs}`,
    `- **Native ELF reports:** ${counts.nativeReports}`,
    `- **SQLite DB reports:** ${counts.databaseReports}`,
    `- **Saved user/AI edits overlaid:** ${counts.edits}`,
    `- **Verification checks & CI files:** ${counts.ciAndChecks}`,
    ...(skippedOversized.length > 0
      ? [`- **Skipped oversized files (>50 MB):** ${skippedOversized.length}`]
      : []),
    ...(skippedAssets.length > 0
      ? [`- **Skipped binary/oversized assets:** ${skippedAssets.length}`]
      : []),
    '',
    '## Export Completeness Checklist',
    ...checklist.map((item) => {
      const badge =
        item.status === 'present'
          ? 'Present'
          : item.status === 'summary_only'
            ? 'Metadata / Summary'
            : item.status === 'not_applicable'
              ? 'None / N/A'
              : 'Missing';
      return `- **${item.label}** — \`${badge}\` — ${item.detail}`;
    }),
    '',
    '## Directory Layout',
    '- `xml/` — Decoded `AndroidManifest.xml` and XML layouts/resources (with saved edits applied)',
    '- `res/` — Mirror of decoded Android resource XML files (when enabled)',
    '- `java-like/` — Reconstructed Java-like class views (for analysis; not original Kotlin/Java source)',
    '- `smali/` — Disassembled Smali organized per DEX file (with saved edits applied)',
    '- `resources/` — Decoded ARSC resource table JSON',
    '- `assets/` & `configs/` — Redacted text assets and configuration files',
    '- `reports/` — APK analysis summary, native `.so` ELF metadata, and SQLite schema/preview reports',
    '- `edits/` — Additional working-copy revisions saved in REA',
    '- `scripts/` & `.github/workflows/` — Export integrity check and CI workflow',
    '',
  ];
  if (putFile('README.md', readmeLines.join('\n'), 'metadata')) {
    counts.metadata += 1;
  }

  const manifestJson = JSON.stringify(
    {
      exportedBy: 'APK Inspector Studio (REA)',
      exportedAt: new Date().toISOString(),
      project: {
        id: project.id,
        name: project.name,
        packageNameHint: project.packageNameHint,
        versionName: project.versionName,
        versionCode: project.versionCode,
      },
      decompilerJob: decompiled?.job ?? null,
      dexVersions: decompiled?.dexVersions ?? [],
      counts,
      checklist,
      editedArtifacts: latestRevs.map((rev) => ({
        artifactPath: rev.artifactPath,
        revisionNumber: rev.workingRevisionNumber,
        changeType: rev.changeType,
        note: rev.note,
        timestampEpochMs: rev.timestampEpochMs,
      })),
      skippedOversized,
      skippedAssets,
    },
    null,
    2,
  );
  if (putFile('rea-export-manifest.json', manifestJson, 'metadata')) {
    counts.metadata += 1;
  }

  const files = Array.from(fileMap.values()).sort((a, b) => a.path.localeCompare(b.path));
  let totalBytes = 0;
  for (const file of files) {
    totalBytes += utf8ByteLength(file.content);
  }

  return { files, totalBytes, counts, skippedOversized, skippedAssets, checklist };
}

/**
 * Formats an honest Markdown checklist summarizing what was exported,
 * what is metadata/summary-only, and what was skipped or missing.
 */
export function formatExportChecklistMarkdown(params: {
  checklist: ExportChecklistItem[];
  exportedFileCount: number;
  skippedFiles?: Array<{ path: string; reason: string }>;
  targetLabel?: string;
  commitSha?: string;
  commitUrl?: string;
  totalChunks?: number;
  dryRun?: boolean;
}): string {
  const statusLabel: Record<ExportChecklistItem['status'], string> = {
    present: 'Present',
    summary_only: 'Summary/Report Only',
    missing: 'Missing',
    not_applicable: 'N/A',
  };

  const lines: string[] = [];
  lines.push(params.dryRun ? '### Export Preview Checklist (Dry Run)' : '### Repository Export Checklist');
  if (params.targetLabel) {
    lines.push(`- **Target:** \`${params.targetLabel}\``);
  }
  if (params.commitSha) {
    lines.push(
      params.commitUrl
        ? `- **Commit:** [\`${params.commitSha.slice(0, 7)}\`](${params.commitUrl}) (${params.totalChunks ?? 1} chunk${(params.totalChunks ?? 1) === 1 ? '' : 's'})`
        : `- **Commit:** \`${params.commitSha.slice(0, 7)}\` (${params.totalChunks ?? 1} chunk${(params.totalChunks ?? 1) === 1 ? '' : 's'})`,
    );
  }
  lines.push(`- **Files exported:** ${params.exportedFileCount}`);
  lines.push('');
  lines.push('| Section | Status | Detail |');
  lines.push('|---|---|---|');
  for (const item of params.checklist) {
    const detail = item.detail.replace(/\|/g, '\\|');
    lines.push(`| ${item.label} | ${statusLabel[item.status]} | ${detail} |`);
  }

  const skipped = params.skippedFiles ?? [];
  if (skipped.length > 0) {
    lines.push('');
    lines.push(`**Skipped (${skipped.length}):**`);
    for (const entry of skipped.slice(0, 25)) {
      lines.push(`- \`${entry.path}\` — ${entry.reason}`);
    }
    if (skipped.length > 25) {
      lines.push(`- …and ${skipped.length - 25} more skipped item(s).`);
    }
  } else {
    lines.push('');
    lines.push('**Skipped:** None.');
  }

  return lines.join('\n');
}

/**
 * Splits an export file list into request chunks that stay comfortably within
 * reverse-proxy and Express JSON body size limits.
 */
export function chunkFilesForUpload(
  files: GitHubExportFile[],
  limits: { maxFiles?: number; maxBytes?: number } = {},
): GitHubExportFile[][] {
  const maxFiles = limits.maxFiles ?? 100;
  const maxBytes = limits.maxBytes ?? 1_800_000;
  const chunks: GitHubExportFile[][] = [];
  let current: GitHubExportFile[] = [];
  let currentBytes = 0;

  for (const file of files) {
    const fileBytes = utf8ByteLength(file.content) + file.path.length + 64;
    if (
      current.length > 0 &&
      (current.length >= maxFiles || currentBytes + fileBytes > maxBytes)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(file);
    currentBytes += fileBytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export function getProjectGitHubLink(projectId: string): ProjectGitHubLink | null {
  try {
    const raw = localStorage.getItem(GITHUB_LINKS_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, ProjectGitHubLink>;
    return map[projectId] ?? null;
  } catch {
    return null;
  }
}

export function saveProjectGitHubLink(projectId: string, link: ProjectGitHubLink | null): void {
  try {
    const raw = localStorage.getItem(GITHUB_LINKS_STORAGE_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, ProjectGitHubLink>) : {};
    if (link) {
      map[projectId] = link;
    } else {
      delete map[projectId];
    }
    localStorage.setItem(GITHUB_LINKS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or restricted mode errors
  }
}

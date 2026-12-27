import type {
  DecompilerProjectData,
  InspectorProject,
  WorkingCopyRevision,
} from '../../core/models';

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
    metadata: number;
  };
  skippedOversized: string[];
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
const MAX_SINGLE_FILE_BYTES = 1_400_000;

export const DEFAULT_GITHUB_EXPORT_OPTIONS: GitHubExportOptions = {
  includeJavaLike: true,
  includeSmali: true,
  includeXml: true,
  includeResources: true,
  includeEdits: true,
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
 * Builds a clean, deterministic GitHub repository file tree from a project's
 * decompiled data plus the latest saved working-copy edits (manual and AI).
 */
export function buildGitHubExportBundle(
  project: Pick<InspectorProject, 'id' | 'name' | 'packageNameHint' | 'versionName' | 'versionCode'>,
  decompiled: DecompilerProjectData | null,
  revisions: WorkingCopyRevision[],
  options: GitHubExportOptions = DEFAULT_GITHUB_EXPORT_OPTIONS,
): GitHubExportBundle {
  const fileMap = new Map<string, GitHubExportFile>();
  const skippedOversized: string[] = [];
  const counts = {
    javaLike: 0,
    smali: 0,
    xml: 0,
    resources: 0,
    edits: 0,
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

  if (decompiled) {
    if (options.includeXml) {
      for (const doc of decompiled.xmlDocuments) {
        const rel = normalizeRelativePath(doc.path);
        if (!rel) continue;
        const targetPath = rel.startsWith('xml/') ? rel : `xml/${rel}`;
        if (putFile(targetPath, doc.content, 'decompiled')) {
          counts.xml += 1;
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
    } else {
      targetPath = fileMap.has(cleanRel) ? cleanRel : `edits/${cleanRel}`;
    }
    if (putFile(targetPath, rev.content, 'edited')) {
      counts.edits += 1;
    }
  }

  const readmeLines = [
    `# ${project.name}`,
    '',
    'Exported from **APK Inspector Studio (REA)**.',
    '',
    `- **Package:** \`${project.packageNameHint || 'unknown'}\``,
    `- **Version:** \`${project.versionName || 'unknown'}\` (code \`${project.versionCode ?? 'n/a'}\`)`,
    `- **Java-like classes:** ${counts.javaLike}`,
    `- **Smali classes:** ${counts.smali}`,
    `- **Decoded XML files:** ${counts.xml}`,
    `- **Saved user/AI edits overlaid:** ${counts.edits}`,
    ...(skippedOversized.length > 0
      ? [`- **Skipped oversized files (>1.4 MB):** ${skippedOversized.length}`]
      : []),
    '',
    '## Directory Layout',
    '- `xml/` — Decoded `AndroidManifest.xml` and XML layouts/resources (with saved edits applied)',
    '- `java-like/` — Reconstructed Java-like class views',
    '- `smali/` — Disassembled Smali organized per DEX file (with saved edits applied)',
    '- `resources/` — Decoded ARSC resource table JSON',
    '- `edits/` — Additional working-copy revisions saved in REA',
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
      editedArtifacts: latestRevs.map((rev) => ({
        artifactPath: rev.artifactPath,
        revisionNumber: rev.workingRevisionNumber,
        changeType: rev.changeType,
        note: rev.note,
        timestampEpochMs: rev.timestampEpochMs,
      })),
      skippedOversized,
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

  return { files, totalBytes, counts, skippedOversized };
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

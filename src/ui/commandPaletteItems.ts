import type { InspectorProject } from '../core/models';
import type { AppRoute } from '../state/AppStateContext';

export type CommandCategory = 'Navigation' | 'Projects' | 'Tools' | 'Actions';

export type CommandAction =
  | { kind: 'route'; route: AppRoute }
  | { kind: 'toggle_theme' }
  | { kind: 'refresh_storage' };

export interface CommandItem {
  id: string;
  label: string;
  subtitle: string;
  category: CommandCategory;
  keywords: string[];
  action: CommandAction;
  shortcut?: string;
}

export function buildCommandItems(params: {
  projects: InspectorProject[];
  selectedProjectId: string | null;
  resolvedTheme: 'DARK' | 'LIGHT';
}): CommandItem[] {
  const { projects, selectedProjectId, resolvedTheme } = params;
  const activeProject = selectedProjectId
    ? projects.find((project) => project.id === selectedProjectId) ?? null
    : projects[0] ?? null;

  const items: CommandItem[] = [
    {
      id: 'nav-home',
      label: 'Home Dashboard',
      subtitle: 'Overview, local summary, and capability posture',
      category: 'Navigation',
      keywords: ['home', 'dashboard', 'start', 'overview'],
      action: { kind: 'route', route: { name: 'home' } },
    },
    {
      id: 'nav-projects',
      label: 'Projects Library',
      subtitle: 'Browse and manage stored APK working copies',
      category: 'Navigation',
      keywords: ['projects', 'library', 'apk', 'apps'],
      action: { kind: 'route', route: { name: 'projects' } },
    },
    {
      id: 'nav-workspace',
      label: 'Workspace Hub',
      subtitle: 'Open active inspection modules and quick tools',
      category: 'Navigation',
      keywords: ['workspace', 'hub', 'modules'],
      action: { kind: 'route', route: { name: 'workspace' } },
    },
    {
      id: 'nav-history',
      label: 'History & Cloud Backup',
      subtitle: 'Separate Chat AI and Team AI run histories',
      category: 'Navigation',
      keywords: ['history', 'sessions', 'cloud', 'backup', 'runs', 'sync'],
      action: { kind: 'route', route: { name: 'history' } },
    },
    {
      id: 'nav-ai-chat',
      label: 'AI Chat',
      subtitle: 'Ask REA AI about your APK or recent Team AI runs',
      category: 'Navigation',
      keywords: ['ai', 'chat', 'assistant', 'report', 'summary'],
      action: { kind: 'route', route: { name: 'ai', mode: 'chat' } },
    },
    {
      id: 'nav-ai-team',
      label: 'Team AI Control Room',
      subtitle: 'Multi-agent runs, live activity, and approvals',
      category: 'Navigation',
      keywords: ['team', 'multi-agent', 'agents', 'control room', 'orchestrator'],
      action: { kind: 'route', route: { name: 'ai', mode: 'team' } },
    },
    {
      id: 'nav-import',
      label: 'Import APK / APKS / XAPK',
      subtitle: 'Validate and stage a new local package',
      category: 'Navigation',
      keywords: ['import', 'upload', 'open', 'apk', 'apks', 'xapk', 'add'],
      action: { kind: 'route', route: { name: 'import' } },
    },
    {
      id: 'nav-compare',
      label: 'Compare Two APKs',
      subtitle: 'Diff manifests, permissions, DEX, and resources',
      category: 'Navigation',
      keywords: ['compare', 'diff', 'side by side'],
      action: { kind: 'route', route: { name: 'compare' } },
    },
    {
      id: 'nav-installed',
      label: 'Installed Apps',
      subtitle: 'Inspect packages available via native Android bridge',
      category: 'Navigation',
      keywords: ['installed', 'device', 'packages', 'android'],
      action: { kind: 'route', route: { name: 'installed_apps' } },
    },
    {
      id: 'nav-local-execution',
      label: 'Local Execution Lab',
      subtitle: 'Standard, Shizuku, Accessibility, and capture workflows',
      category: 'Navigation',
      keywords: ['local', 'execution', 'shizuku', 'adb', 'run', 'device'],
      action: {
        kind: 'route',
        route: { name: 'local_execution', projectId: activeProject?.id },
      },
    },
    {
      id: 'nav-diagnostics',
      label: 'Diagnostics & Logs',
      subtitle: 'Inspect logs, testing lab, storage, and native plugins',
      category: 'Navigation',
      keywords: ['diagnostics', 'logs', 'testing', 'plugins', 'storage', 'health'],
      action: { kind: 'route', route: { name: 'diagnostics' } },
    },
    {
      id: 'nav-settings',
      label: 'Settings',
      subtitle: 'Theme, security limits, Git/GitHub, and AI preferences',
      category: 'Navigation',
      keywords: ['settings', 'preferences', 'theme', 'github', 'security', 'git'],
      action: { kind: 'route', route: { name: 'settings' } },
    },
  ];

  if (activeProject) {
    const pid = activeProject.id;
    const pname = activeProject.name;
    items.push(
      {
        id: 'tool-project-detail',
        label: `Open Project: ${pname}`,
        subtitle: activeProject.packageNameHint || activeProject.appLabel || 'Inspect metadata and extraction status',
        category: 'Tools',
        keywords: ['project', 'detail', 'overview', 'extract', pname],
        action: { kind: 'route', route: { name: 'project_detail', projectId: pid } },
      },
      {
        id: 'tool-decompiler',
        label: 'Decompiler & Smali',
        subtitle: `Open DEX and Smali view for ${pname}`,
        category: 'Tools',
        keywords: ['decompiler', 'smali', 'dex', 'java', pname],
        action: { kind: 'route', route: { name: 'decompiler', projectId: pid } },
      },
      {
        id: 'tool-explorer',
        label: 'Code Explorer',
        subtitle: `Browse packages and search code in ${pname}`,
        category: 'Tools',
        keywords: ['explorer', 'code', 'search', 'tree', 'files', pname],
        action: { kind: 'route', route: { name: 'explorer', projectId: pid } },
      },
      {
        id: 'tool-call-graph',
        label: 'Call Graph & Timeline',
        subtitle: `Explore static and runtime call paths in ${pname}`,
        category: 'Tools',
        keywords: ['call graph', 'graph', 'timeline', 'methods', pname],
        action: { kind: 'route', route: { name: 'call_graph', projectId: pid } },
      },
      {
        id: 'tool-editor',
        label: 'Code Editor',
        subtitle: `Edit decoded XML, text resources, and Smali in ${pname}`,
        category: 'Tools',
        keywords: ['editor', 'edit', 'modify', 'patch', 'xml', 'smali', pname],
        action: { kind: 'route', route: { name: 'editor', projectId: pid } },
      },
      {
        id: 'tool-preview-lab',
        label: 'Preview Lab',
        subtitle: `Reconstructed UI and pre-launch checks for ${pname}`,
        category: 'Tools',
        keywords: ['preview', 'ui', 'layout', 'lab', pname],
        action: { kind: 'route', route: { name: 'preview_lab', projectId: pid } },
      },
      {
        id: 'tool-live-update',
        label: 'Live Update Engine',
        subtitle: `Sync saved revisions to preview for ${pname}`,
        category: 'Tools',
        keywords: ['live update', 'revision', 'sync', 'rollback', pname],
        action: { kind: 'route', route: { name: 'live_update', projectId: pid } },
      },
      {
        id: 'tool-runtime-monitor',
        label: 'Runtime Monitor',
        subtitle: `Inspect logcat and JSONL evidence for ${pname}`,
        category: 'Tools',
        keywords: ['runtime', 'monitor', 'logcat', 'crash', 'evidence', pname],
        action: { kind: 'route', route: { name: 'runtime_monitor', projectId: pid } },
      },
      {
        id: 'tool-advanced',
        label: 'Advanced Inspection Tools',
        subtitle: `ELF, network, SQLite, and manifest checks for ${pname}`,
        category: 'Tools',
        keywords: ['advanced', 'elf', 'native', 'network', 'sqlite', 'database', 'manifest', pname],
        action: { kind: 'route', route: { name: 'advanced_tools', projectId: pid } },
      },
    );
  }

  for (const project of projects.slice(0, 8)) {
    items.push({
      id: `project-${project.id}`,
      label: project.name,
      subtitle: project.packageNameHint || project.appLabel || 'Stored APK project',
      category: 'Projects',
      keywords: [project.name, project.packageNameHint || '', project.appLabel || '', 'project'],
      action: { kind: 'route', route: { name: 'project_detail', projectId: project.id } },
    });
  }

  items.push(
    {
      id: 'action-toggle-theme',
      label: resolvedTheme === 'DARK' ? 'Switch to Light Mode' : 'Switch to Dark Mode',
      subtitle: `Currently using ${resolvedTheme === 'DARK' ? 'Graphite-Navy Dark' : 'Pearl Light'} theme`,
      category: 'Actions',
      keywords: ['theme', 'dark', 'light', 'appearance', 'color', 'mode'],
      action: { kind: 'toggle_theme' },
    },
    {
      id: 'action-refresh-storage',
      label: 'Refresh Storage Summary',
      subtitle: 'Recompute local IndexedDB usage and quota',
      category: 'Actions',
      keywords: ['storage', 'quota', 'refresh', 'indexeddb', 'disk'],
      action: { kind: 'refresh_storage' },
    },
  );

  return items;
}

export function filterCommandItems(items: CommandItem[], query: string): CommandItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return items;

  const terms = normalized.split(/\s+/).filter(Boolean);
  const scored: { item: CommandItem; score: number }[] = [];

  for (const item of items) {
    const label = item.label.toLowerCase();
    const subtitle = item.subtitle.toLowerCase();
    const category = item.category.toLowerCase();
    const keywords = item.keywords.map((k) => k.toLowerCase());
    const haystack = [label, subtitle, category, ...keywords].join(' ');

    if (!terms.every((term) => haystack.includes(term))) continue;

    let score = 0;
    if (label === normalized) score += 100;
    else if (label.startsWith(normalized)) score += 60;
    else if (label.includes(normalized)) score += 35;

    for (const term of terms) {
      if (label.startsWith(term)) score += 20;
      else if (label.includes(` ${term}`)) score += 14;
      else if (keywords.some((k) => k.startsWith(term))) score += 12;
      else if (keywords.some((k) => k.includes(term))) score += 8;
      else if (subtitle.includes(term)) score += 4;
    }

    scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));
  return scored.map((entry) => entry.item);
}

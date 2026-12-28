/**
 * Batch 9 — Spec Sections 7.3, 7.8, 7.9, 7.10, and 7.11:
 * - 7.3 Evidence-linked findings & safe Markdown / JSON / printable HTML exports
 * - 7.8 Unified project search across source, manifest, resources, findings, messages, and evidence
 * - 7.9 Smart investigation templates (8 exact spec templates, no guaranteed-outcome claims)
 * - 7.10 Reproducible investigation bundle builder with secret/credential exclusion and preview
 * - 7.11 Project history & checkpoints timeline with run comparison
 */

import { redactLocalExecutionText } from '../localExecution/executionRedaction';
import type { AnalysisFinding } from './analysisFindings';

/* -------------------------------------------------------------------------- */
/* 7.3 Evidence-Linked Findings & Reports                                     */
/* -------------------------------------------------------------------------- */

export type EvidenceVerificationClass = 'observed' | 'inferred' | 'unverified';

export interface EvidenceLinkedFindingReport {
  id: string;
  severity: AnalysisFinding['severity'];
  title: string;
  explanation: string;
  sourceApk: string;
  analysisRunId: string;
  location: string;
  evidenceSnippets: string[];
  detectionMethod: 'STATIC_EXTRACTION' | 'HEURISTIC' | 'RUNTIME_OBSERVATION' | 'COVERAGE_GAP';
  confidence: AnalysisFinding['confidence'];
  limitations: string;
  reproductionSteps: string[];
  recommendation: string;
  classification: EvidenceVerificationClass;
  confirmedVulnerability: boolean;
}

export function normalizeEvidenceFinding(input: {
  finding: AnalysisFinding;
  sourceApk: string;
  analysisRunId: string;
  detectionMethod?: EvidenceLinkedFindingReport['detectionMethod'];
  reproductionSteps?: readonly string[];
}): EvidenceLinkedFindingReport {
  const { finding } = input;
  const method =
    input.detectionMethod ??
    (finding.status === 'CONFIRMED'
      ? 'STATIC_EXTRACTION'
      : finding.status === 'NOT_ENOUGH_DATA'
        ? 'COVERAGE_GAP'
        : 'HEURISTIC');

  const classification: EvidenceVerificationClass =
    finding.status === 'CONFIRMED' && method !== 'HEURISTIC'
      ? 'observed'
      : finding.status === 'POTENTIAL'
        ? 'inferred'
        : 'unverified';

  const firstEv = finding.evidence[0];
  const location = [firstEv?.path ?? firstEv?.artifactId, firstEv?.symbol, firstEv?.line ? `L${firstEv.line}` : '']
    .filter(Boolean)
    .join(':') || 'unspecified';

  return {
    id: finding.id,
    severity: finding.severity,
    title: finding.title,
    explanation: redactLocalExecutionText(finding.explanation).text,
    sourceApk: input.sourceApk,
    analysisRunId: input.analysisRunId,
    location,
    evidenceSnippets: finding.evidence
      .map((e) => e.snippet)
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map((s) => redactLocalExecutionText(s).text),
    detectionMethod: method,
    confidence: finding.confidence,
    limitations:
      finding.limitation ??
      'Heuristic or static indicators require direct verification before confirming exploitability.',
    reproductionSteps: [...(input.reproductionSteps ?? [])],
    recommendation:
      finding.remediation ?? 'Review the cited location and verify behavior in a safe test environment.',
    classification,
    // Invariant: never label heuristic findings as confirmed vulnerabilities.
    confirmedVulnerability: classification === 'observed' && method === 'RUNTIME_OBSERVATION',
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function exportEvidenceFindingsMarkdown(
  reports: readonly EvidenceLinkedFindingReport[],
): string {
  const lines = [
    '# REA Evidence-Linked Findings Report',
    '',
    '> Heuristic and inferred findings are never labeled as confirmed vulnerabilities without direct verified evidence.',
    '',
  ];
  for (const r of reports) {
    lines.push(`## [${r.severity}] ${r.title} (\`${r.id}\`)`);
    lines.push(`- **Classification:** \`${r.classification}\` | **Method:** \`${r.detectionMethod}\` | **Confidence:** \`${r.confidence}\``);
    lines.push(`- **Source APK:** \`${r.sourceApk}\` | **Run:** \`${r.analysisRunId}\``);
    lines.push(`- **Location:** \`${r.location}\``);
    lines.push(`- **Explanation:** ${r.explanation}`);
    lines.push(`- **Limitations:** ${r.limitations}`);
    lines.push(`- **Recommendation:** ${r.recommendation}`);
    if (r.reproductionSteps.length > 0) {
      lines.push(`- **Reproduction Steps:** ${r.reproductionSteps.join(' -> ')}`);
    }
    if (r.evidenceSnippets.length > 0) {
      lines.push('- **Evidence:**');
      for (const s of r.evidenceSnippets) lines.push(`  - \`${s}\``);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function exportEvidenceFindingsJson(
  reports: readonly EvidenceLinkedFindingReport[],
): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      disclaimer: 'Inferred/heuristic findings are not confirmed vulnerabilities without direct evidence.',
      findings: reports,
    },
    null,
    2,
  );
}

export function exportEvidenceFindingsPrintableHtml(
  reports: readonly EvidenceLinkedFindingReport[],
): string {
  const items = reports
    .map(
      (r) => `<article>
  <h2>[${escapeHtml(r.severity)}] ${escapeHtml(r.title)}</h2>
  <p><strong>ID:</strong> ${escapeHtml(r.id)} | <strong>Classification:</strong> ${escapeHtml(r.classification)} | <strong>Confidence:</strong> ${escapeHtml(r.confidence)}</p>
  <p><strong>Location:</strong> ${escapeHtml(r.location)} | <strong>Source:</strong> ${escapeHtml(r.sourceApk)}</p>
  <p>${escapeHtml(r.explanation)}</p>
  <p><strong>Limitations:</strong> ${escapeHtml(r.limitations)}</p>
  <p><strong>Recommendation:</strong> ${escapeHtml(r.recommendation)}</p>
</article>`,
    )
    .join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>REA Findings Report</title></head><body><h1>REA Evidence-Linked Findings</h1>${items}</body></html>`;
}

/* -------------------------------------------------------------------------- */
/* 7.8 Unified Project Search                                                 */
/* -------------------------------------------------------------------------- */

export const UNIFIED_SEARCH_SCOPES = [
  'decompiled_source',
  'manifest',
  'resources',
  'symbols',
  'strings',
  'permissions',
  'findings',
  'agent_messages',
  'evidence',
] as const;

export type UnifiedSearchScope = (typeof UNIFIED_SEARCH_SCOPES)[number];

export interface UnifiedSearchDocument {
  id: string;
  scope: UnifiedSearchScope;
  title: string;
  content: string;
  location: string;
}

export interface UnifiedSearchResult {
  id: string;
  scope: UnifiedSearchScope;
  title: string;
  location: string;
  snippet: string;
  matchCount: number;
}

export function searchUnifiedProject(
  docs: readonly UnifiedSearchDocument[],
  query: string,
  options: {
    scopes?: readonly UnifiedSearchScope[];
    exactMatch?: boolean;
    caseSensitive?: boolean;
    limit?: number;
  } = {},
): UnifiedSearchResult[] {
  const rawQuery = query.trim();
  if (!rawQuery) return [];
  const scopeSet = options.scopes && options.scopes.length > 0 ? new Set(options.scopes) : null;
  const caseSensitive = Boolean(options.caseSensitive);
  const needle = caseSensitive ? rawQuery : rawQuery.toLowerCase();
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));

  const results: UnifiedSearchResult[] = [];
  for (const doc of docs) {
    if (scopeSet && !scopeSet.has(doc.scope)) continue;
    const haystackText = `${doc.title}\n${doc.content}`;
    const haystack = caseSensitive ? haystackText : haystackText.toLowerCase();

    let matchCount = 0;
    let firstIdx = -1;

    if (options.exactMatch) {
      const tokens = haystack.split(/[^a-zA-Z0-9_.$:/-]+/);
      matchCount = tokens.filter((t) => t === needle).length;
      if (matchCount > 0) firstIdx = haystack.indexOf(needle);
    } else {
      let from = 0;
      while (from < haystack.length) {
        const idx = haystack.indexOf(needle, from);
        if (idx < 0) break;
        if (firstIdx < 0) firstIdx = idx;
        matchCount += 1;
        from = idx + Math.max(1, needle.length);
      }
    }

    if (matchCount === 0) continue;
    const start = Math.max(0, firstIdx - 32);
    const end = Math.min(haystackText.length, firstIdx + needle.length + 64);
    results.push({
      id: doc.id,
      scope: doc.scope,
      title: doc.title,
      location: doc.location,
      snippet: redactLocalExecutionText(haystackText.slice(start, end).replace(/\s+/g, ' ').trim()).text,
      matchCount,
    });
    if (results.length >= limit) break;
  }
  return results;
}

/* -------------------------------------------------------------------------- */
/* 7.9 Smart Investigation Templates                                          */
/* -------------------------------------------------------------------------- */

export interface InvestigationTemplate {
  id: string;
  title: string;
  description: string;
  requiredTools: string[];
  steps: string[];
  disclaimer: string;
}

const NO_GUARANTEE_DISCLAIMER =
  'Templates guide structured investigation using existing tools; they do not guarantee findings or specific outcomes.';

export const SMART_INVESTIGATION_TEMPLATES: readonly InvestigationTemplate[] = [
  {
    id: 'understand_app_architecture',
    title: 'Understand App Architecture',
    description: 'Map package metadata, DEX modules, key components, dependencies, and entry points.',
    requiredTools: ['manifest_inspector', 'decompiler', 'project_intelligence_graph'],
    steps: ['Inspect manifest metadata and SDK targets', 'Enumerate DEX modules and top-level packages', 'Build intelligence graph to inspect module links'],
    disclaimer: NO_GUARANTEE_DISCLAIMER,
  },
  {
    id: 'investigate_permission',
    title: 'Investigate Permission Usage',
    description: 'Trace declared permissions to manifest components and code references.',
    requiredTools: ['manifest_inspector', 'unified_search', 'project_intelligence_graph'],
    steps: ['List requested permissions', 'Search source references for permission checks', 'Review whether usages are observed or inferred'],
    disclaimer: NO_GUARANTEE_DISCLAIMER,
  },
  {
    id: 'trace_network_endpoint',
    title: 'Trace Network Endpoint',
    description: 'Locate URLs, hosts, and HTTP client symbols referenced in static artifacts.',
    requiredTools: ['unified_search', 'advanced_network_inspector', 'decompiler'],
    steps: ['Search strings and decompiled code for HTTP/HTTPS patterns', 'Inspect network security config', 'Record evidence with source location'],
    disclaimer: NO_GUARANTEE_DISCLAIMER,
  },
  {
    id: 'compare_apks',
    title: 'Compare Two APKs',
    description: 'Diff metadata, manifest/permissions, signing info, file sizes, and components.',
    requiredTools: ['apk_compare_engine'],
    steps: ['Select baseline and target APKs', 'Review added/removed files and permissions', 'Flag any incomplete comparison inputs'],
    disclaimer: NO_GUARANTEE_DISCLAIMER,
  },
  {
    id: 'find_entry_points',
    title: 'Find Entry Points',
    description: 'Identify launcher activities, deep links, receivers, services, and providers.',
    requiredTools: ['manifest_inspector', 'project_intelligence_graph'],
    steps: ['Extract exported components and intent filters', 'Link entry points to classes/methods', 'Check for missing static inputs'],
    disclaimer: NO_GUARANTEE_DISCLAIMER,
  },
  {
    id: 'inspect_exported_components',
    title: 'Inspect Exported Components',
    description: 'Review exported activities, services, receivers, and content providers with caveats.',
    requiredTools: ['manifest_inspector', 'evidence_findings'],
    steps: ['Filter manifest components with exported=true', 'Inspect permission guards on each component', 'Classify results as observed vs inferred'],
    disclaimer: NO_GUARANTEE_DISCLAIMER,
  },
  {
    id: 'investigate_crash',
    title: 'Investigate Crash',
    description: 'Correlate redacted crash/log entries with static classes, methods, and native libs.',
    requiredTools: ['diagnostics', 'unified_search', 'decompiler'],
    steps: ['Collect redacted crash report or logs', 'Search symbols/stack frames in decompiled code', 'Document reproduction steps and limitations'],
    disclaimer: NO_GUARANTEE_DISCLAIMER,
  },
  {
    id: 'review_suspected_security_issue',
    title: 'Review Suspected Security Issue',
    description: 'Gather direct evidence, rule provenance, limitations, and remediation options.',
    requiredTools: ['security_posture_engine', 'evidence_findings', 'unified_search'],
    steps: ['Inspect the suspected rule and source location', 'Verify direct evidence vs heuristic guess', 'Export an evidence-linked Markdown or JSON report'],
    disclaimer: NO_GUARANTEE_DISCLAIMER,
  },
] as const;

/* -------------------------------------------------------------------------- */
/* 7.10 Reproducible Investigation Bundles                                    */
/* -------------------------------------------------------------------------- */

const EXCLUDED_BUNDLE_KEY_PATTERN =
  /(secret|token|password|passwd|apikey|api_key|privatekey|private_key|keystore|cookie|authorization|credential|signingkey)/i;

export interface ReproducibleBundleInput {
  apkFileName: string;
  apkSha256: string;
  packageName: string;
  appVersion: string;
  toolVersions: Record<string, string>;
  analysisConfig: Record<string, unknown>;
  findings: readonly EvidenceLinkedFindingReport[];
  logs: readonly string[];
  reproductionSteps: readonly string[];
  extraFiles?: readonly { path: string; kind: string }[];
  generatedAtIso?: string;
}

export interface ReproducibleBundlePreview {
  generatedAtIso: string;
  includedSections: string[];
  excludedItemCount: number;
  excludedReasons: string[];
  findingCount: number;
  logCount: number;
  safeConfig: Record<string, unknown>;
  redactedLogs: string[];
  bundle: {
    schemaVersion: 1;
    generatedAtIso: string;
    apk: { fileName: string; sha256: string; packageName: string };
    appVersion: string;
    toolVersions: Record<string, string>;
    analysisConfig: Record<string, unknown>;
    findings: EvidenceLinkedFindingReport[];
    redactedLogs: string[];
    reproductionSteps: string[];
  };
}

export function buildReproducibleBundlePreview(
  input: ReproducibleBundleInput,
): ReproducibleBundlePreview {
  const generatedAtIso = input.generatedAtIso ?? new Date().toISOString();
  const excludedReasons: string[] = [];
  let excludedItemCount = 0;

  const safeConfig: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input.analysisConfig)) {
    if (EXCLUDED_BUNDLE_KEY_PATTERN.test(k)) {
      excludedItemCount += 1;
      excludedReasons.push(`Excluded sensitive config key: ${k}`);
      continue;
    }
    safeConfig[k] = v;
  }

  for (const file of input.extraFiles ?? []) {
    if (EXCLUDED_BUNDLE_KEY_PATTERN.test(file.path) || file.path.endsWith('.jks') || file.path.endsWith('.keystore') || file.path.endsWith('.pem')) {
      excludedItemCount += 1;
      excludedReasons.push(`Excluded credential/key file: ${file.path}`);
    }
  }

  const redactedLogs = input.logs.map((line) => redactLocalExecutionText(line).text);

  const bundle = {
    schemaVersion: 1 as const,
    generatedAtIso,
    apk: {
      fileName: input.apkFileName,
      sha256: input.apkSha256,
      packageName: input.packageName,
    },
    appVersion: input.appVersion,
    toolVersions: { ...input.toolVersions },
    analysisConfig: safeConfig,
    findings: [...input.findings],
    redactedLogs,
    reproductionSteps: [...input.reproductionSteps],
  };

  return {
    generatedAtIso,
    includedSections: ['apk', 'appVersion', 'toolVersions', 'analysisConfig', 'findings', 'redactedLogs', 'reproductionSteps'],
    excludedItemCount,
    excludedReasons,
    findingCount: bundle.findings.length,
    logCount: redactedLogs.length,
    safeConfig,
    redactedLogs,
    bundle,
  };
}

export function exportReproducibleBundleJson(preview: ReproducibleBundlePreview): string {
  return JSON.stringify(preview.bundle, null, 2);
}

/* -------------------------------------------------------------------------- */
/* 7.11 Project History & Checkpoints Timeline                                */
/* -------------------------------------------------------------------------- */

export const PROJECT_HISTORY_EVENT_TYPES = [
  'import',
  'analysis',
  'finding',
  'agent_task',
  'code_change',
  'review',
  'approval',
  'export',
] as const;

export type ProjectHistoryEventType = (typeof PROJECT_HISTORY_EVENT_TYPES)[number];

export interface ProjectHistoryEntry {
  id: string;
  type: ProjectHistoryEventType;
  title: string;
  timestampIso: string;
  runId?: string;
  deletable: boolean;
  retentionLabel: string;
  summary?: string;
}

export function buildProjectHistoryTimeline(
  entries: readonly ProjectHistoryEntry[],
  options: { typeFilter?: readonly ProjectHistoryEventType[] } = {},
): ProjectHistoryEntry[] {
  const filterSet =
    options.typeFilter && options.typeFilter.length > 0 ? new Set(options.typeFilter) : null;
  return [...entries]
    .filter((e) => (!filterSet ? true : filterSet.has(e.type)))
    .sort((a, b) => Date.parse(b.timestampIso) - Date.parse(a.timestampIso));
}

export function compareHistoryRuns(
  entries: readonly ProjectHistoryEntry[],
  baselineRunId: string,
  targetRunId: string,
): {
  baselineCount: number;
  targetCount: number;
  addedTitles: string[];
  removedTitles: string[];
} {
  const baseline = entries.filter((e) => e.runId === baselineRunId);
  const target = entries.filter((e) => e.runId === targetRunId);
  const baseSet = new Set(baseline.map((e) => e.title));
  const targetSet = new Set(target.map((e) => e.title));
  return {
    baselineCount: baseline.length,
    targetCount: target.length,
    addedTitles: [...targetSet].filter((t) => !baseSet.has(t)),
    removedTitles: [...baseSet].filter((t) => !targetSet.has(t)),
  };
}

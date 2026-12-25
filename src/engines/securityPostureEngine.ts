import type {
  AdvancedInspectionSnapshot,
  DecodedManifestOverview,
  DecompilerProjectData,
} from '../core/models';
import { sanitizeRuntimeDetail } from '../core/logger';
import { APP_BUILD_INFO } from '../core/security';

export type SecurityFindingSeverity = 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH';
export type SecurityFindingConfidence = 'CONFIRMED_FACT' | 'HEURISTIC';

export interface FindingEvidence {
  artifactPath: string;
  lineOrOffset: string | null;
  snippet: string;
}

export interface SecurityFinding {
  findingId: string;
  ruleId: string;
  ruleVersion: string;
  category:
    | 'MANIFEST_EXPOSURE'
    | 'NETWORK_CONFIG'
    | 'COMPONENT_EXPOSURE'
    | 'OBFUSCATION_AND_MAPPING';
  severity: SecurityFindingSeverity;
  confidence: SecurityFindingConfidence;
  title: string;
  explanation: string;
  evidence: FindingEvidence[];
  detectionMethod: string;
  limitations: string;
  affectedComponent: string;
  remediation: string;
  falsePositiveNote: string;
  suppressed?: boolean;
  suppressionRationale?: string;
}

export interface FindingSuppressionRule {
  ruleId: string;
  affectedComponent?: string;
  rationale: string;
  expiresAtEpochMs?: number;
}

export interface StaticSecurityAnalysisResult {
  findings: SecurityFinding[];
  missingEvidence: string[];
  caveat: string;
  analyzedAtEpochMs: number;
}

export interface SecurityPostureSummary {
  totalActive: number;
  totalSuppressed: number;
  bySeverity: Record<SecurityFindingSeverity, number>;
  byConfidence: Record<SecurityFindingConfidence, number>;
  missingEvidenceCount: number;
  explanation: string;
}

const SAFE_XML_NAMESPACE_HOSTS = new Set([
  'schemas.android.com',
  'www.w3.org',
  'ns.adobe.com',
  'xml.org',
]);

function redact(text: string): string {
  return sanitizeRuntimeDetail(text).text;
}

function stableFindingId(ruleId: string, component: string): string {
  return `${ruleId}::${component}`.replace(/[^a-zA-Z0-9_.:/-]/g, '_');
}

function isNonNamespaceCleartextUrl(raw: string): boolean {
  const m = /^http:\/\/([^/\s:?#"']+)/i.exec(raw.trim());
  if (!m) return false;
  const host = m[1].toLowerCase();
  if (SAFE_XML_NAMESPACE_HOSTS.has(host)) return false;
  if (host === 'localhost' || host === '127.0.0.1') return false;
  return true;
}

/**
 * Evaluates versioned, evidence-backed static security indicators from manifest and
 * decompiler artifacts. Never emits a finding without concrete evidence, and reports
 * missing inputs explicitly so absent evidence is never misread as safety.
 */
export function evaluateStaticSecurityFindings(input: {
  manifest: DecodedManifestOverview | null;
  decompilerData: DecompilerProjectData | null;
  nowEpochMs?: number;
}): StaticSecurityAnalysisResult {
  const now = input.nowEpochMs ?? Date.now();
  const rawFindings: SecurityFinding[] = [];
  const missingEvidence: string[] = [];

  if (!input.manifest) {
    missingEvidence.push('AndroidManifest.xml overview unavailable — manifest exposure rules skipped.');
  } else {
    const m = input.manifest;

    if (m.debuggable) {
      rawFindings.push({
        findingId: stableFindingId('MAN-001', 'application'),
        ruleId: 'MAN-001',
        ruleVersion: '1.0',
        category: 'MANIFEST_EXPOSURE',
        severity: 'HIGH',
        confidence: 'CONFIRMED_FACT',
        title: 'Application declares android:debuggable="true"',
        explanation: 'Debuggable builds allow debugger attachment and expanded runtime inspection on test/user devices.',
        evidence: [
          {
            artifactPath: 'AndroidManifest.xml',
            lineOrOffset: 'application@android:debuggable',
            snippet: 'android:debuggable="true"',
          },
        ],
        detectionMethod: 'Structured manifest attribute check',
        limitations: 'Cannot confirm whether this artifact is an authorized internal debug build or a release build.',
        affectedComponent: m.packageName ?? 'application',
        remediation: 'Ensure release builds compile with debuggable disabled (default in Gradle release buildType).',
        falsePositiveNote: 'Expected for local developer and QA builds.',
      });
    }

    if (m.allowBackup === true) {
      rawFindings.push({
        findingId: stableFindingId('MAN-002', m.packageName ?? 'application'),
        ruleId: 'MAN-002',
        ruleVersion: '1.0',
        category: 'MANIFEST_EXPOSURE',
        severity: 'LOW',
        confidence: 'CONFIRMED_FACT',
        title: 'Application enables android:allowBackup="true"',
        explanation: 'App-private files may be included in device backup/restore unless restricted by backup extraction rules.',
        evidence: [
          {
            artifactPath: 'AndroidManifest.xml',
            lineOrOffset: 'application@android:allowBackup',
            snippet: 'android:allowBackup="true"',
          },
        ],
        detectionMethod: 'Structured manifest attribute check',
        limitations: 'Does not evaluate fullBackupContent or dataExtractionRules XML contents.',
        affectedComponent: m.packageName ?? 'application',
        remediation: 'Review whether sensitive tokens/data are excluded via dataExtractionRules or set allowBackup="false".',
        falsePositiveNote: 'Benign for apps storing only non-sensitive preferences or user-created documents.',
      });
    }

    if (m.usesCleartextTraffic === true) {
      rawFindings.push({
        findingId: stableFindingId('MAN-003', m.packageName ?? 'application'),
        ruleId: 'MAN-003',
        ruleVersion: '1.0',
        category: 'NETWORK_CONFIG',
        severity: 'MEDIUM',
        confidence: 'CONFIRMED_FACT',
        title: 'Application permits cleartext HTTP traffic',
        explanation: 'android:usesCleartextTraffic="true" weakens default platform protection against unencrypted network transport.',
        evidence: [
          {
            artifactPath: 'AndroidManifest.xml',
            lineOrOffset: 'application@android:usesCleartextTraffic',
            snippet: 'android:usesCleartextTraffic="true"',
          },
        ],
        detectionMethod: 'Structured manifest attribute check',
        limitations: 'Network Security Config XML may still restrict cleartext to specific domains.',
        affectedComponent: m.packageName ?? 'application',
        remediation: 'Prefer HTTPS and restrict cleartext exceptions to specific debug/local domains inside network_security_config.xml.',
        falsePositiveNote: 'Sometimes used intentionally for local LAN device communication or dev builds.',
      });
    }

    for (const comp of m.components) {
      if (comp.exported === true && !comp.isLauncher) {
        rawFindings.push({
          findingId: stableFindingId('MAN-004', `${comp.kind}:${comp.name}`),
          ruleId: 'MAN-004',
          ruleVersion: '1.0',
          category: 'COMPONENT_EXPOSURE',
          severity: comp.kind === 'provider' || comp.kind === 'service' ? 'MEDIUM' : 'LOW',
          confidence: 'HEURISTIC',
          title: `Exported ${comp.kind}: ${comp.name}`,
          explanation: 'Component is declared android:exported="true" and is not the launcher activity. Review whether external callers are intended and gated.',
          evidence: [
            {
              artifactPath: 'AndroidManifest.xml',
              lineOrOffset: `${comp.kind}[android:name="${comp.name}"]`,
              snippet: redact(`<${comp.kind} android:name="${comp.name}" android:exported="true">`),
            },
          ],
          detectionMethod: 'Manifest exported flag heuristic (non-launcher)',
          limitations: 'Does not evaluate runtime caller-UID checks or custom permissions defined in separate tags.',
          affectedComponent: `${comp.kind}:${comp.name}`,
          remediation: 'Confirm intentional external exposure and enforce appropriate android:permission or caller verification.',
          falsePositiveNote: 'Share targets, deep-link activities, widgets, and broadcast receivers are commonly exported intentionally.',
        });
      }
    }
  }

  if (!input.decompilerData) {
    missingEvidence.push('DEX decompilation data unavailable — cleartext URL and obfuscation indicator rules skipped.');
  } else {
    const data = input.decompilerData;
    const seenUrls = new Set<string>();
    let obfCount = 0;

    for (const cls of data.classes) {
      if (cls.isObfuscated) obfCount++;
      for (const s of cls.stringConstants) {
        if (isNonNamespaceCleartextUrl(s) && !seenUrls.has(s)) {
          seenUrls.add(s);
          rawFindings.push({
            findingId: stableFindingId('NET-001', `${cls.descriptor}:${s.slice(0, 48)}`),
            ruleId: 'NET-001',
            ruleVersion: '1.0',
            category: 'NETWORK_CONFIG',
            severity: 'LOW',
            confidence: 'HEURISTIC',
            title: 'Cleartext HTTP URL string literal detected',
            explanation: 'A non-namespace http:// URL literal appears in DEX string constants. Static presence does not prove runtime network use.',
            evidence: [
              {
                artifactPath: cls.dexFileName,
                lineOrOffset: cls.descriptor,
                snippet: redact(s),
              },
            ],
            detectionMethod: 'DEX const-string HTTP prefix scan (schema namespaces excluded)',
            limitations: 'Static strings may belong to unreachable code, comments, documentation, or test utilities.',
            affectedComponent: cls.descriptor,
            remediation: 'Replace active endpoints with HTTPS or verify the string is non-network metadata.',
            falsePositiveNote: 'XML namespaces, sample URLs, and localhost mocks can match heuristically.',
          });
        }
      }
    }

    const mappingApplied = Boolean(data.job.activeMappingSha256);
    const dexFileNames = data.dexVersions.map((d) => d.dexFileName);

    if (data.classes.length > 0 && obfCount / data.classes.length >= 0.4 && !mappingApplied) {
      rawFindings.push({
        findingId: stableFindingId('OBF-001', data.job.projectId),
        ruleId: 'OBF-001',
        ruleVersion: '1.0',
        category: 'OBFUSCATION_AND_MAPPING',
        severity: 'INFO',
        confidence: 'CONFIRMED_FACT',
        title: 'High proportion of short/obfuscated class identifiers without mapping file',
        explanation: `${obfCount} of ${data.classes.length} indexed classes exhibit short/obfuscated names and no ProGuard/R8 mapping is loaded.`,
        evidence: [
          {
            artifactPath: dexFileNames.join(', ') || 'classes.dex',
            lineOrOffset: null,
            snippet: `${obfCount}/${data.classes.length} obfuscated-likely classes; mappingApplied=false`,
          },
        ],
        detectionMethod: 'Class identifier length/pattern ratio vs activeMappingSha256 flag',
        limitations: 'Original source symbols cannot be recovered without the matching mapping.txt.',
        affectedComponent: data.job.projectId,
        remediation: 'If authorized to analyze this build, attach the corresponding ProGuard/R8 mapping.txt in Decompiler view.',
        falsePositiveNote: 'Minification is standard practice for production Android apps and is not a vulnerability.',
      });
    }
  }

  // Deduplicate stably by findingId
  const deduped = new Map<string, SecurityFinding>();
  for (const f of rawFindings) {
    if (!deduped.has(f.findingId)) {
      deduped.set(f.findingId, f);
    }
  }

  return {
    findings: Array.from(deduped.values()),
    missingEvidence,
    caveat:
      'Static indicators only — findings do NOT confirm exploitability or runtime execution. Missing evidence is listed separately and never implies safety.',
    analyzedAtEpochMs: now,
  };
}

/**
 * Applies scoped, rationale-backed finding suppressions. Expired suppressions are ignored.
 */
export function applyFindingSuppressions(
  findings: SecurityFinding[],
  suppressions: FindingSuppressionRule[],
  nowEpochMs = Date.now(),
): SecurityFinding[] {
  return findings.map((f) => {
    const match = suppressions.find((sup) => {
      if (sup.ruleId !== f.ruleId) return false;
      if (!sup.rationale.trim()) return false;
      if (sup.expiresAtEpochMs !== undefined && sup.expiresAtEpochMs <= nowEpochMs) return false;
      if (sup.affectedComponent && sup.affectedComponent !== f.affectedComponent) return false;
      return true;
    });
    if (!match) return { ...f, suppressed: false, suppressionRationale: undefined };
    return { ...f, suppressed: true, suppressionRationale: match.rationale.trim() };
  });
}

/**
 * Transparent severity/confidence summary (avoids opaque black-box security scores).
 */
export function summarizeSecurityPosture(
  findings: SecurityFinding[],
  missingEvidence: string[],
): SecurityPostureSummary {
  const bySeverity: Record<SecurityFindingSeverity, number> = { INFO: 0, LOW: 0, MEDIUM: 0, HIGH: 0 };
  const byConfidence: Record<SecurityFindingConfidence, number> = { CONFIRMED_FACT: 0, HEURISTIC: 0 };
  let totalActive = 0;
  let totalSuppressed = 0;

  for (const f of findings) {
    if (f.suppressed) {
      totalSuppressed++;
      continue;
    }
    totalActive++;
    bySeverity[f.severity]++;
    byConfidence[f.confidence]++;
  }

  return {
    totalActive,
    totalSuppressed,
    bySeverity,
    byConfidence,
    missingEvidenceCount: missingEvidence.length,
    explanation:
      missingEvidence.length > 0
        ? `${totalActive} active indicator(s) (${totalSuppressed} suppressed); ${missingEvidence.length} evidence gap(s) prevented full static coverage.`
        : `${totalActive} active indicator(s) (${totalSuppressed} suppressed) across manifest and DEX artifacts. No black-box score computed.`,
  };
}

export interface BuildSnapshotInput {
  label: string;
  sha256Hex: string;
  packageName: string | null;
  versionName: string | null;
  versionCode: number | null;
  permissions: string[];
  classDescriptors: string[];
  resourceIds: string[];
  nativeLibPaths: string[];
  assetPaths: string[];
}

export interface SetDelta {
  added: string[];
  removed: string[];
}

export interface BuildComparisonReport {
  leftLabel: string;
  rightLabel: string;
  identicalSha256: boolean;
  metadataChanges: { field: string; before: string; after: string }[];
  permissions: SetDelta;
  classes: SetDelta;
  resources: SetDelta;
  nativeLibs: SetDelta;
  assets: SetDelta;
}

function diffSets(before: string[], after: string[]): SetDelta {
  const a = new Set(before);
  const b = new Set(after);
  return {
    added: Array.from(b).filter((x) => !a.has(x)).sort(),
    removed: Array.from(a).filter((x) => !b.has(x)).sort(),
  };
}

/**
 * Deterministically compares two user-provided APK build snapshots without mutating either.
 */
export function compareApkBuilds(
  left: BuildSnapshotInput,
  right: BuildSnapshotInput,
): BuildComparisonReport {
  const metadataChanges: { field: string; before: string; after: string }[] = [];
  const fields: (keyof Pick<BuildSnapshotInput, 'packageName' | 'versionName' | 'versionCode'>)[] = [
    'packageName',
    'versionName',
    'versionCode',
  ];
  for (const field of fields) {
    const bVal = String(left[field] ?? 'null');
    const aVal = String(right[field] ?? 'null');
    if (bVal !== aVal) {
      metadataChanges.push({ field, before: bVal, after: aVal });
    }
  }

  return {
    leftLabel: left.label,
    rightLabel: right.label,
    identicalSha256: left.sha256Hex === right.sha256Hex,
    metadataChanges,
    permissions: diffSets(left.permissions, right.permissions),
    classes: diffSets(left.classDescriptors, right.classDescriptors),
    resources: diffSets(left.resourceIds, right.resourceIds),
    nativeLibs: diffSets(left.nativeLibPaths, right.nativeLibPaths),
    assets: diffSets(left.assetPaths, right.assetPaths),
  };
}

function sarifLevelFromSeverity(sev: SecurityFindingSeverity): 'error' | 'warning' | 'note' {
  switch (sev) {
    case 'HIGH':
      return 'error';
    case 'MEDIUM':
      return 'warning';
    case 'LOW':
    case 'INFO':
    default:
      return 'note';
  }
}

/**
 * Exports static security findings as a valid SARIF v2.1.0 document with
 * secret redaction, rule deduplication, suppressions, and explicit evidence gaps.
 */
export function exportSecurityReportSarif(
  analysis: StaticSecurityAnalysisResult,
  options: { toolVersion?: string } = {},
): string {
  const toolVersion = options.toolVersion ?? APP_BUILD_INFO.versionName;
  const sanitizedFindings = analysis.findings.map((f) => ({
    ...f,
    explanation: redact(f.explanation),
    evidence: f.evidence.map((e) => ({ ...e, snippet: redact(e.snippet) })),
  }));

  const ruleMap = new Map<string, SecurityFinding>();
  for (const f of sanitizedFindings) {
    if (!ruleMap.has(f.ruleId)) ruleMap.set(f.ruleId, f);
  }

  const rules = Array.from(ruleMap.values()).map((r) => ({
    id: r.ruleId,
    name: r.category,
    shortDescription: { text: r.title },
    fullDescription: { text: r.explanation },
    help: { text: `${r.remediation}\n\nFalse-positive caveat: ${r.falsePositiveNote}` },
    defaultConfiguration: { level: sarifLevelFromSeverity(r.severity) },
    properties: {
      ruleVersion: r.ruleVersion,
      category: r.category,
      classification: 'STATIC',
    },
  }));

  const results = sanitizedFindings.map((f) => ({
    ruleId: f.ruleId,
    level: sarifLevelFromSeverity(f.severity),
    message: {
      text: `${f.title} — ${f.explanation} (Caveat: ${f.falsePositiveNote})`,
    },
    locations: f.evidence.map((e) => ({
      physicalLocation: {
        artifactLocation: { uri: e.artifactPath },
        region: e.lineOrOffset ? { snippet: { text: e.snippet }, message: { text: e.lineOrOffset } } : { snippet: { text: e.snippet } },
      },
    })),
    partialFingerprints: {
      primaryLocationLineHash: f.findingId,
    },
    ...(f.suppressed
      ? {
          suppressions: [
            {
              kind: 'inSource',
              justification: f.suppressionRationale ?? 'Suppressed with rationale',
            },
          ],
        }
      : {}),
    properties: {
      ruleVersion: f.ruleVersion,
      severity: f.severity,
      confidence: f.confidence,
      classification: 'STATIC',
      affectedComponent: f.affectedComponent,
      detectionMethod: f.detectionMethod,
      limitations: f.limitations,
      falsePositiveNote: f.falsePositiveNote,
      remediation: f.remediation,
    },
  }));

  const sarif = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'REA Static Inspector',
            version: toolVersion,
            informationUri: 'https://github.com/Shubham312600/REA',
            rules,
          },
        },
        invocations: [
          {
            executionSuccessful: true,
            toolExecutionNotifications: analysis.missingEvidence.map((gap) => ({
              level: 'note',
              message: { text: `Missing evidence: ${gap}` },
            })),
          },
        ],
        results,
        properties: {
          caveat: analysis.caveat,
          analyzedAtEpochMs: analysis.analyzedAtEpochMs,
          missingEvidenceCount: analysis.missingEvidence.length,
        },
      },
    ],
  };

  return JSON.stringify(sarif, null, 2);
}

/**
 * Combines manifest/DEX static security findings with ELF hardening and network/pinning
 * findings from an AdvancedInspectionSnapshot so Advanced Tools can export one SARIF/JSON report.
 */
export function buildCombinedSecurityAnalysis(params: {
  manifest: DecodedManifestOverview | null;
  decompilerData: DecompilerProjectData | null;
  snapshot: AdvancedInspectionSnapshot | null;
  nowEpochMs?: number;
}): StaticSecurityAnalysisResult {
  const base = evaluateStaticSecurityFindings({
    manifest: params.manifest,
    decompilerData: params.decompilerData,
    nowEpochMs: params.nowEpochMs,
  });

  const extra: SecurityFinding[] = [];
  const missingEvidence = [...base.missingEvidence];

  if (!params.snapshot) {
    missingEvidence.push('Advanced static inspection snapshot unavailable — native ELF and pinning rules skipped.');
  } else {
    for (const elf of params.snapshot.nativeReport.elfResults) {
      for (const ind of elf.riskIndicators ?? []) {
        if (ind.severity === 'INFO') continue;
        extra.push({
          findingId: stableFindingId(`ELF-${ind.id}`, elf.archivePath),
          ruleId: `ELF-${ind.id.toUpperCase()}`,
          ruleVersion: '1.0',
          category: 'MANIFEST_EXPOSURE',
          severity: ind.severity === 'HIGH' ? 'HIGH' : 'MEDIUM',
          confidence: 'CONFIRMED_FACT',
          title: ind.title,
          explanation: ind.detail,
          evidence: [
            {
              artifactPath: elf.archivePath,
              lineOrOffset: ind.evidenceLocation,
              snippet: redact(ind.detail),
            },
          ],
          detectionMethod: 'Static ELF32/ELF64 program/section header inspection',
          limitations: ind.limitation,
          affectedComponent: elf.archivePath,
          remediation: 'Review native NDK compiler/linker hardening flags (e.g., -z noexecstack, -z relro,-z now).',
          falsePositiveNote: 'Intentional JIT segments or third-party vendor binaries may trigger hardening notices.',
        });
      }
    }

    const nsc = params.snapshot.networkReport.networkSecurityConfig;
    if (nsc?.trustsUserCertificates) {
      extra.push({
        findingId: stableFindingId('NET-NSC-USERCA', nsc.configPath),
        ruleId: 'NET-002',
        ruleVersion: '1.0',
        category: 'NETWORK_CONFIG',
        severity: 'MEDIUM',
        confidence: 'CONFIRMED_FACT',
        title: 'network_security_config.xml trusts user-installed CA certificates',
        explanation: 'Trusting user certificates in base/domain config allows user-added proxy CAs to intercept TLS connections.',
        evidence: [
          {
            artifactPath: nsc.configPath,
            lineOrOffset: 'certificates@src="user"',
            snippet: '<certificates src="user" />',
          },
        ],
        detectionMethod: 'Static network_security_config.xml attribute parse',
        limitations: 'Verify whether this occurs inside <debug-overrides> or release <base-config>.',
        affectedComponent: nsc.configPath,
        remediation: 'Restrict user CA trust strictly to <debug-overrides> for authorized debug builds.',
        falsePositiveNote: 'Enterprise MDM or debug builds intentionally trust user CAs in some setups.',
      });
    }
    if (nsc?.hasPinSet && nsc.pinExpiration) {
      const expMs = Date.parse(nsc.pinExpiration);
      if (!Number.isNaN(expMs) && expMs < (params.nowEpochMs ?? Date.now())) {
        extra.push({
          findingId: stableFindingId('NET-PIN-EXP', nsc.configPath),
          ruleId: 'NET-003',
          ruleVersion: '1.0',
          category: 'NETWORK_CONFIG',
          severity: 'LOW',
          confidence: 'CONFIRMED_FACT',
          title: `Certificate pin-set expiration date passed (${nsc.pinExpiration})`,
          explanation: 'Android disables enforcement of an expired <pin-set> automatically.',
          evidence: [
            {
              artifactPath: nsc.configPath,
              lineOrOffset: `pin-set@expiration="${nsc.pinExpiration}"`,
              snippet: `<pin-set expiration="${nsc.pinExpiration}">`,
            },
          ],
          detectionMethod: 'Static pin-set expiration date comparison',
          limitations: 'Date comparison uses the local system clock and may differ for archived old APKs.',
          affectedComponent: nsc.configPath,
          remediation: 'If actively maintained, update certificate pin digests and expiration before shipping new builds.',
          falsePositiveNote: 'Expected when inspecting historical archived APKs past their release window.',
        });
      }
    }
  }

  const deduped = new Map<string, SecurityFinding>();
  for (const f of [...base.findings, ...extra]) {
    if (!deduped.has(f.findingId)) deduped.set(f.findingId, f);
  }

  return {
    findings: Array.from(deduped.values()),
    missingEvidence,
    caveat: base.caveat,
    analyzedAtEpochMs: base.analyzedAtEpochMs,
  };
}

function escapeCsvCell(raw: string): string {
  const redacted = redact(String(raw ?? ''));
  const neutralized = /^[=+\-@\t\r]/.test(redacted) ? `'${redacted}` : redacted;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Exports static security findings as a redacted, formula-injection-safe CSV table.
 */
export function exportSecurityReportCsv(analysis: StaticSecurityAnalysisResult): string {
  const header = [
    'ruleId',
    'ruleVersion',
    'severity',
    'confidence',
    'suppressed',
    'affectedComponent',
    'title',
    'explanation',
    'artifactPath',
    'remediation',
  ].join(',');

  const rows = analysis.findings.map((f) =>
    [
      escapeCsvCell(f.ruleId),
      escapeCsvCell(f.ruleVersion),
      escapeCsvCell(f.severity),
      escapeCsvCell(f.confidence),
      escapeCsvCell(f.suppressed ? 'true' : 'false'),
      escapeCsvCell(f.affectedComponent),
      escapeCsvCell(f.title),
      escapeCsvCell(f.explanation),
      escapeCsvCell(f.evidence[0]?.artifactPath ?? ''),
      escapeCsvCell(f.remediation),
    ].join(','),
  );
  return [header, ...rows].join('\n');
}

/**
 * Exports static security findings as a self-contained, zero-script, strictly escaped HTML report.
 */
export function exportSecurityReportHtml(
  analysis: StaticSecurityAnalysisResult,
  options: { sourceSha256?: string | null; parserVersion?: string } = {},
): string {
  const sanitizedFindings = analysis.findings.map((f) => ({
    ...f,
    explanation: redact(f.explanation),
    evidence: f.evidence.map((e) => ({ ...e, snippet: redact(e.snippet) })),
  }));
  const summary = summarizeSecurityPosture(sanitizedFindings, analysis.missingEvidence);
  const generatedIso = new Date(analysis.analyzedAtEpochMs).toISOString();

  const rowsHtml =
    sanitizedFindings.length === 0
      ? '<tr><td colspan="5">No static indicators matched the loaded artifacts.</td></tr>'
      : sanitizedFindings
          .map(
            (f) =>
              `<tr>` +
              `<td><code>${escapeHtml(f.ruleId)}</code> v${escapeHtml(f.ruleVersion)}</td>` +
              `<td>${escapeHtml(f.severity)} / ${escapeHtml(f.confidence)}${f.suppressed ? ' [SUPPRESSED]' : ''}</td>` +
              `<td><code>${escapeHtml(f.affectedComponent)}</code></td>` +
              `<td><strong>${escapeHtml(f.title)}</strong><br/>${escapeHtml(f.explanation)}</td>` +
              `<td>${escapeHtml(f.remediation)}</td>` +
              `</tr>`,
          )
          .join('\n');

  const gapsHtml =
    analysis.missingEvidence.length === 0
      ? ''
      : `<section><h2>Missing Evidence</h2><ul>${analysis.missingEvidence
          .map((g) => `<li>${escapeHtml(g)}</li>`)
          .join('')}</ul></section>`;

  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"/>',
    '<title>REA Static Security Posture Report</title>',
    '<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#111;background:#fff}table{border-collapse:collapse;width:100%;margin-top:1rem}th,td{border:1px solid #d1d5db;padding:.5rem;text-align:left;vertical-align:top;font-size:.875rem}th{background:#f3f4f6}code{background:#f3f4f6;padding:.1rem .25rem;border-radius:3px}.caveat{background:#fef3c7;border:1px solid #f59e0b;padding:.75rem;border-radius:6px}</style>',
    '</head><body>',
    '<h1>REA Static Security Posture Report</h1>',
    `<p class="caveat">${escapeHtml(analysis.caveat)}</p>`,
    `<p><strong>REA Version:</strong> ${escapeHtml(APP_BUILD_INFO.versionName)} • <strong>Parser:</strong> ${escapeHtml(options.parserVersion ?? 'static-v1')} • <strong>Generated:</strong> ${escapeHtml(generatedIso)}${options.sourceSha256 ? ` • <strong>Source SHA-256:</strong> <code>${escapeHtml(options.sourceSha256)}</code>` : ''}</p>`,
    `<p><strong>Active:</strong> ${summary.totalActive} • <strong>Suppressed:</strong> ${summary.totalSuppressed} • <strong>HIGH:</strong> ${summary.bySeverity.HIGH} • <strong>MEDIUM:</strong> ${summary.bySeverity.MEDIUM} • <strong>LOW:</strong> ${summary.bySeverity.LOW} • <strong>Missing Evidence:</strong> ${summary.missingEvidenceCount}</p>`,
    gapsHtml,
    '<table><thead><tr><th>Rule</th><th>Severity / Confidence</th><th>Component</th><th>Finding</th><th>Remediation</th></tr></thead><tbody>',
    rowsHtml,
    '</tbody></table>',
    '</body></html>',
  ].join('\n');
}

/**
 * Exports static security findings as redacted JSON, Markdown, SARIF 2.1.0, CSV, or HTML.
 */
export function exportSecurityReport(
  analysis: StaticSecurityAnalysisResult,
  format: 'json' | 'markdown' | 'sarif' | 'csv' | 'html',
): string {
  if (format === 'sarif') {
    return exportSecurityReportSarif(analysis);
  }
  if (format === 'csv') {
    return exportSecurityReportCsv(analysis);
  }
  if (format === 'html') {
    return exportSecurityReportHtml(analysis);
  }

  const sanitizedFindings = analysis.findings.map((f) => ({
    ...f,
    classification: 'STATIC' as const,
    explanation: redact(f.explanation),
    evidence: f.evidence.map((e) => ({ ...e, snippet: redact(e.snippet) })),
  }));
  const summary = summarizeSecurityPosture(sanitizedFindings, analysis.missingEvidence);

  if (format === 'json') {
    return JSON.stringify(
      {
        schemaVersion: '1.1',
        toolVersion: APP_BUILD_INFO.versionName,
        classification: 'STATIC',
        summary,
        caveat: analysis.caveat,
        missingEvidence: analysis.missingEvidence,
        findings: sanitizedFindings,
      },
      null,
      2,
    );
  }

  const lines: string[] = [
    '# Static Security Posture Report',
    '',
    `> ${analysis.caveat}`,
    '',
    `- **Active Indicators:** ${summary.totalActive} (Suppressed: ${summary.totalSuppressed})`,
    `- **Severity Breakdown:** HIGH=${summary.bySeverity.HIGH}, MEDIUM=${summary.bySeverity.MEDIUM}, LOW=${summary.bySeverity.LOW}, INFO=${summary.bySeverity.INFO}`,
    `- **Confidence Breakdown:** CONFIRMED_FACT=${summary.byConfidence.CONFIRMED_FACT}, HEURISTIC=${summary.byConfidence.HEURISTIC}`,
    `- **Missing Evidence Gaps:** ${summary.missingEvidenceCount}`,
    '',
  ];

  if (analysis.missingEvidence.length > 0) {
    lines.push('## Missing Evidence', ...analysis.missingEvidence.map((g) => `- ${g}`), '');
  }

  lines.push('## Findings');
  if (sanitizedFindings.length === 0) {
    lines.push('- No static indicators matched the loaded artifacts.');
  } else {
    for (const f of sanitizedFindings) {
      const supTag = f.suppressed ? ' [SUPPRESSED]' : '';
      lines.push(`### ${f.ruleId} (v${f.ruleVersion}) — ${f.title}${supTag}`);
      lines.push(`- **Severity / Confidence:** ${f.severity} / ${f.confidence}`);
      lines.push(`- **Component:** \`${f.affectedComponent}\``);
      lines.push(`- **Explanation:** ${f.explanation}`);
      lines.push(`- **Remediation:** ${f.remediation}`);
      for (const e of f.evidence) {
        lines.push(`- **Evidence:** \`${e.artifactPath}\`${e.lineOrOffset ? ` (${e.lineOrOffset})` : ''} — \`${e.snippet}\``);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

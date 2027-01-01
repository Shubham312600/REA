import { redactForPersistence } from './store/redact.ts';

export type DependencyRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface DependencyAdvisory {
  packageName: string;
  severity: DependencyRiskLevel;
  id: string;
  summary: string;
  affectedRange?: string;
  fixedVersion?: string;
}

export interface SupplyChainFinding {
  id: string;
  ecosystem: 'npm' | 'gradle' | 'lockfile' | 'license' | 'infrastructure';
  packageName: string;
  specifier: string;
  severity: DependencyRiskLevel;
  category:
    | 'floating_version'
    | 'untrusted_source'
    | 'advisory_match'
    | 'license_violation'
    | 'unknown_license'
    | 'lockfile_issue'
    | 'major_upgrade_requires_review'
    | 'signing_infra_change';
  message: string;
  proposedAction: string;
  requiresReview: true;
  autoApplyAllowed: false;
}

export type AdvisoryProvenanceSource =
  | 'offline_static'
  | 'live_osv'
  | 'mixed_osv_and_caller';

export interface LiveAdvisoryAuditMeta {
  provider: 'osv.dev';
  queriedPackages: number;
  cacheHits: number;
  fetchedAdvisories: number;
  error: string | null;
}

export interface AuditSupplyChainInput {
  packageJsonContent: string;
  previousPackageJsonContent?: string;
  lockfileNames?: readonly string[];
  gradleFiles?: ReadonlyArray<{ path: string; content: string }>;
  advisories?: readonly DependencyAdvisory[];
  licenseInventory?: Readonly<Record<string, string>>;
  approvedLicenses?: readonly string[];
  advisorySource?: AdvisoryProvenanceSource;
  liveAdvisoryStatus?: 'disabled' | 'queried' | 'rate_limited' | 'unavailable';
  liveAdvisoryMeta?: LiveAdvisoryAuditMeta;
}

export interface SupplyChainAuditReport {
  ok: boolean;
  overallRisk: DependencyRiskLevel;
  totalDirectDependencies: number;
  totalGradleDependencies: number;
  lockfilesDetected: string[];
  findings: SupplyChainFinding[];
  proposedUpgrades: Array<{
    packageName: string;
    fromVersion: string;
    toVersion: string;
    isMajor: boolean;
    requiresReview: true;
    autoApplyAllowed: false;
  }>;
  summary: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  advisorySource: AdvisoryProvenanceSource;
  liveAdvisoryStatus: 'disabled' | 'queried' | 'rate_limited' | 'unavailable';
  liveAdvisoryMeta?: LiveAdvisoryAuditMeta;
  disclosure: string;
}

const DEFAULT_APPROVED_LICENSES = [
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'Unlicense',
  'CC0-1.0',
  'MPL-2.0',
];

const SENSITIVE_INFRA_PACKAGES = [
  '@capacitor/android',
  '@capacitor/cli',
  '@capacitor/core',
  'firebase-admin',
  'firebase',
  'pg',
  'drizzle-orm',
  'express',
  'vite',
];

function extractMajorVersion(spec: string): number | null {
  const m = spec.trim().match(/^[\^~>=<\s]*v?(\d+)/);
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
}

function safeStr(value: string, maxLen = 200): string {
  return String(redactForPersistence(value)).slice(0, maxLen);
}

function maxRisk(a: DependencyRiskLevel, b: DependencyRiskLevel): DependencyRiskLevel {
  const rank: Record<DependencyRiskLevel, number> = {
    LOW: 1,
    MEDIUM: 2,
    HIGH: 3,
    CRITICAL: 4,
  };
  return rank[b] > rank[a] ? b : a;
}

function isFloatingNpmSpecifier(spec: string): boolean {
  const trimmed = spec.trim();
  return (
    trimmed === '*' ||
    trimmed === '' ||
    trimmed === 'latest' ||
    trimmed === 'next' ||
    trimmed.includes('x') ||
    trimmed.startsWith('>=') ||
    trimmed.startsWith('>')
  );
}

function isUntrustedNpmSource(spec: string): boolean {
  const lower = spec.trim().toLowerCase();
  return (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('git://') ||
    lower.startsWith('git+ssh://') ||
    lower.startsWith('git+https://') ||
    lower.startsWith('github:') ||
    lower.startsWith('file:')
  );
}

/**
 * Spec 28.6.5 — Offline Deterministic Dependency & Supply-Chain Auditor.
 * Checks npm/Gradle manifests, lockfile coherence, licenses, major-upgrade diffs,
 * signing/release-sensitive packages, and caller-supplied advisories.
 * Never auto-upgrades dependencies or fabricates live CVE network checks.
 */
export function auditSupplyChain(input: AuditSupplyChainInput): SupplyChainAuditReport {
  const findings: SupplyChainFinding[] = [];
  const proposedUpgrades: SupplyChainAuditReport['proposedUpgrades'] = [];
  let seq = 0;

  const pushFinding = (
    item: Omit<SupplyChainFinding, 'id' | 'requiresReview' | 'autoApplyAllowed'>,
  ): void => {
    seq += 1;
    findings.push({
      ...item,
      id: `sc_${seq}`,
      specifier: safeStr(item.specifier, 160),
      message: safeStr(item.message, 260),
      proposedAction: safeStr(item.proposedAction, 220),
      requiresReview: true,
      autoApplyAllowed: false,
    });
  };

  let pkg: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(input.packageJsonContent) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      pkg = parsed as Record<string, unknown>;
    }
  } catch {
    return {
      ok: false,
      overallRisk: 'HIGH',
      totalDirectDependencies: 0,
      totalGradleDependencies: 0,
      lockfilesDetected: [...(input.lockfileNames ?? [])],
      findings: [
        {
          id: 'sc_1',
          ecosystem: 'npm',
          packageName: 'package.json',
          specifier: '',
          severity: 'HIGH',
          category: 'lockfile_issue',
          message: 'package.json could not be parsed as valid JSON.',
          proposedAction: 'Fix JSON syntax before running dependency verification.',
          requiresReview: true,
          autoApplyAllowed: false,
        },
      ],
      proposedUpgrades: [],
      summary: { critical: 0, high: 1, medium: 0, low: 0 },
      advisorySource: input.advisorySource ?? 'offline_static',
      liveAdvisoryStatus: input.liveAdvisoryStatus ?? 'disabled',
      ...(input.liveAdvisoryMeta ? { liveAdvisoryMeta: input.liveAdvisoryMeta } : {}),
      disclosure: 'Offline static audit failed because package.json was invalid JSON.',
    };
  }

  const directDeps: Array<{ name: string; version: string; section: string }> = [];
  for (const section of ['dependencies', 'devDependencies']) {
    const raw = pkg?.[section];
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [name, val] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof val === 'string') {
          directDeps.push({ name, version: val, section });
        }
      }
    }
  }

  // 1. Lockfile hygiene
  const lockfiles = Array.from(new Set((input.lockfileNames ?? []).map((f) => f.trim()).filter(Boolean)));
  if (input.lockfileNames !== undefined) {
    if (lockfiles.length === 0) {
      pushFinding({
        ecosystem: 'lockfile',
        packageName: 'lockfile',
        specifier: 'missing',
        severity: 'HIGH',
        category: 'lockfile_issue',
        message: 'No lockfile detected; builds are not reproducible.',
        proposedAction: 'Commit a single authoritative lockfile (e.g. package-lock.json) and enforce frozen installs.',
      });
    } else if (lockfiles.length > 1) {
      pushFinding({
        ecosystem: 'lockfile',
        packageName: 'lockfile',
        specifier: lockfiles.join(', '),
        severity: 'MEDIUM',
        category: 'lockfile_issue',
        message: `Multiple lockfiles detected (${lockfiles.join(', ')}); risk of dependency drift.`,
        proposedAction: 'Standardize on one authoritative lockfile and remove stale alternatives.',
      });
    }
  }

  // 2. Direct npm dependency checks
  const approvedLicenses = new Set(
    (input.approvedLicenses ?? DEFAULT_APPROVED_LICENSES).map((l) => l.toLowerCase()),
  );
  const advisoryMap = new Map<string, DependencyAdvisory[]>();
  for (const adv of input.advisories ?? []) {
    const list = advisoryMap.get(adv.packageName) ?? [];
    list.push(adv);
    advisoryMap.set(adv.packageName, list);
  }

  for (const dep of directDeps) {
    if (isUntrustedNpmSource(dep.version)) {
      pushFinding({
        ecosystem: 'npm',
        packageName: dep.name,
        specifier: dep.version,
        severity: 'HIGH',
        category: 'untrusted_source',
        message: `Dependency "${dep.name}" uses non-registry source specifier.`,
        proposedAction: 'Pin to a verified registry release with integrity hash in lockfile.',
      });
    } else if (isFloatingNpmSpecifier(dep.version)) {
      pushFinding({
        ecosystem: 'npm',
        packageName: dep.name,
        specifier: dep.version,
        severity: 'MEDIUM',
        category: 'floating_version',
        message: `Dependency "${dep.name}" uses floating version "${dep.version}".`,
        proposedAction: 'Pin to an explicit semantic version range verified in lockfile.',
      });
    }

    const matchingAdvs = advisoryMap.get(dep.name) ?? [];
    for (const adv of matchingAdvs) {
      pushFinding({
        ecosystem: 'npm',
        packageName: dep.name,
        specifier: dep.version,
        severity: adv.severity,
        category: 'advisory_match',
        message: `[${adv.id}] ${adv.summary}`,
        proposedAction: adv.fixedVersion
          ? `Review upgrade to ${adv.fixedVersion} and re-run full verification.`
          : 'Review advisory mitigation and vendor status before promotion.',
      });
      if (adv.fixedVersion) {
        const curMajor = extractMajorVersion(dep.version);
        const targetMajor = extractMajorVersion(adv.fixedVersion);
        proposedUpgrades.push({
          packageName: dep.name,
          fromVersion: dep.version,
          toVersion: adv.fixedVersion,
          isMajor: curMajor !== null && targetMajor !== null && targetMajor > curMajor,
          requiresReview: true,
          autoApplyAllowed: false,
        });
      }
    }

    if (input.licenseInventory) {
      const lic = input.licenseInventory[dep.name];
      if (!lic) {
        pushFinding({
          ecosystem: 'license',
          packageName: dep.name,
          specifier: dep.version,
          severity: 'LOW',
          category: 'unknown_license',
          message: `No license metadata recorded for "${dep.name}".`,
          proposedAction: 'Confirm SPDX license identifier before public distribution.',
        });
      } else if (!approvedLicenses.has(lic.trim().toLowerCase())) {
        pushFinding({
          ecosystem: 'license',
          packageName: dep.name,
          specifier: lic,
          severity: 'HIGH',
          category: 'license_violation',
          message: `License "${lic}" for "${dep.name}" is outside the approved license policy.`,
          proposedAction: 'Obtain legal/owner review or replace with a permissively licensed alternative.',
        });
      }
    }
  }

  // 3. Diff vs previous package.json for major upgrades & signing-infra sensitivity
  if (input.previousPackageJsonContent) {
    try {
      const prevPkg = JSON.parse(input.previousPackageJsonContent) as Record<string, unknown>;
      const prevMap = new Map<string, string>();
      for (const section of ['dependencies', 'devDependencies']) {
        const raw = prevPkg?.[section];
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            if (typeof v === 'string') prevMap.set(k, v);
          }
        }
      }
      for (const dep of directDeps) {
        const prev = prevMap.get(dep.name);
        if (!prev || prev === dep.version) continue;
        const prevMajor = extractMajorVersion(prev);
        const nextMajor = extractMajorVersion(dep.version);
        if (prevMajor !== null && nextMajor !== null && nextMajor > prevMajor) {
          pushFinding({
            ecosystem: 'npm',
            packageName: dep.name,
            specifier: `${prev} -> ${dep.version}`,
            severity: 'HIGH',
            category: 'major_upgrade_requires_review',
            message: `Major version upgrade detected for "${dep.name}" (${prev} -> ${dep.version}).`,
            proposedAction: 'Require explicit changelog review, regression tests, and human approval.',
          });
          proposedUpgrades.push({
            packageName: dep.name,
            fromVersion: prev,
            toVersion: dep.version,
            isMajor: true,
            requiresReview: true,
            autoApplyAllowed: false,
          });
        }
        if (SENSITIVE_INFRA_PACKAGES.includes(dep.name)) {
          pushFinding({
            ecosystem: 'infrastructure',
            packageName: dep.name,
            specifier: `${prev} -> ${dep.version}`,
            severity: 'HIGH',
            category: 'signing_infra_change',
            message: `Release/runtime-sensitive dependency "${dep.name}" changed (${prev} -> ${dep.version}).`,
            proposedAction: 'Verify native/backend build parity and signing provenance before release.',
          });
        }
      }
    } catch {
      pushFinding({
        ecosystem: 'npm',
        packageName: 'previousPackageJson',
        specifier: '',
        severity: 'LOW',
        category: 'lockfile_issue',
        message: 'previousPackageJsonContent could not be parsed; upgrade diff skipped.',
        proposedAction: 'Supply valid JSON to enable major-upgrade diffing.',
      });
    }
  }

  // 4. Gradle/Android dependency checks
  let totalGradleDependencies = 0;
  for (const gf of input.gradleFiles ?? []) {
    const depRe =
      /\b(?:implementation|api|testImplementation|androidTestImplementation|ksp|kapt|classpath)\s*\(?\s*['"]([^'"]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = depRe.exec(gf.content)) !== null) {
      const coord = m[1]!;
      totalGradleDependencies += 1;
      const parts = coord.split(':');
      const version = parts[2] ?? '';
      if (!version || version.includes('+') || /snapshot|latest/i.test(version)) {
        pushFinding({
          ecosystem: 'gradle',
          packageName: parts.slice(0, 2).join(':') || coord,
          specifier: coord,
          severity: 'HIGH',
          category: 'floating_version',
          message: `Dynamic or unpinned Gradle dependency in ${gf.path}: "${coord}".`,
          proposedAction: 'Pin to an exact Maven artifact version and verify checksums.',
        });
      }
    }
  }

  let overallRisk: DependencyRiskLevel = 'LOW';
  const summary = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) {
    overallRisk = maxRisk(overallRisk, f.severity);
    if (f.severity === 'CRITICAL') summary.critical += 1;
    else if (f.severity === 'HIGH') summary.high += 1;
    else if (f.severity === 'MEDIUM') summary.medium += 1;
    else summary.low += 1;
  }

  const advisorySource: AdvisoryProvenanceSource = input.advisorySource ?? 'offline_static';
  const liveAdvisoryStatus = input.liveAdvisoryStatus ?? 'disabled';
  const disclosure =
    advisorySource === 'live_osv'
      ? `Supply-chain audit enriched with live OSV.dev advisories (${input.liveAdvisoryMeta?.queriedPackages ?? 0} packages checked, ${input.liveAdvisoryMeta?.cacheHits ?? 0} cache hits). No dependency was modified.`
      : advisorySource === 'mixed_osv_and_caller'
        ? `Supply-chain audit combined live OSV.dev advisories (${input.liveAdvisoryMeta?.queriedPackages ?? 0} packages checked, ${input.liveAdvisoryMeta?.cacheHits ?? 0} cache hits) with caller-supplied advisories. No dependency was modified.`
        : liveAdvisoryStatus === 'rate_limited' || liveAdvisoryStatus === 'unavailable'
          ? `Supply-chain audit fell back to offline static checks (${input.liveAdvisoryMeta?.error ?? `OSV.dev ${liveAdvisoryStatus}`}). No dependency was modified.`
          : 'Offline static supply-chain audit completed. No live external CVE network lookup was performed; advisory checks reflect only caller-supplied advisories. No dependency was modified.';

  return {
    ok: true,
    overallRisk,
    totalDirectDependencies: directDeps.length,
    totalGradleDependencies,
    lockfilesDetected: lockfiles,
    findings,
    proposedUpgrades,
    summary,
    advisorySource,
    liveAdvisoryStatus,
    ...(input.liveAdvisoryMeta ? { liveAdvisoryMeta: input.liveAdvisoryMeta } : {}),
    disclosure,
  };
}

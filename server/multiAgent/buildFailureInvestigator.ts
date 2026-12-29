import { redactForPersistence } from './store/redact.ts';

export type BuildFailureClass =
  | 'source'
  | 'dependency'
  | 'configuration'
  | 'environment'
  | 'network'
  | 'signing'
  | 'test'
  | 'infrastructure'
  | 'unknown';

export interface BuildFailureHypothesis {
  title: string;
  evidenceLine: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  suggestedAction: string;
}

export interface RegressionMemoryEntry {
  signatureId: string;
  ownerId: string;
  failureClass: BuildFailureClass;
  fingerprint: string;
  rootCause: string;
  remedySummary: string;
  verifiedCommand: string;
  verifiedAt: string;
}

export interface BuildInvestigationReport {
  investigationId: string;
  ownerId: string;
  command: string;
  environment: string;
  failureClass: BuildFailureClass;
  earliestCausalError: string | null;
  fingerprint: string;
  linkedSymbolsOrPaths: string[];
  hypotheses: BuildFailureHypothesis[];
  matchingPriorHypotheses: Array<{
    signatureId: string;
    remedySummary: string;
    note: string;
  }>;
  verified: false; // Always false until the original command succeeds in a recorded rerun
  createdAt: string;
}

const ERROR_LINE_RE =
  /(error TS\d+|SyntaxError|TypeError|ReferenceError|AssertionError|ERR_[A-Z_]+|FATAL|FAILURE:|BUILD FAILED|Cannot find module|ENOENT|ECONNREFUSED|ETIMEDOUT|keystore|signing)/i;

const CLASS_PATTERNS: Array<{ cls: BuildFailureClass; re: RegExp }> = [
  { cls: 'signing', re: /(keystore|signing|jarsigner|apksigner|SHA-?256.*mismatch|signature)/i },
  { cls: 'dependency', re: /(Cannot find module|ERR_MODULE_NOT_FOUND|Could not resolve|peer dep|ERESOLVE|maven)/i },
  { cls: 'network', re: /(ECONNREFUSED|ETIMEDOUT|ENOTFOUND|network error|socket hang up|503 Service)/i },
  { cls: 'environment', re: /(ENOENT|permission denied|EACCES|command not found|JAVA_HOME|ANDROID_HOME)/i },
  { cls: 'configuration', re: /(tsconfig|eslint\.config|vite\.config|invalid configuration|YAML|env var)/i },
  { cls: 'test', re: /(AssertionError|ERR_ASSERTION|not ok \d+|test failed|expected .* actual)/i },
  { cls: 'infrastructure', re: /(out of memory|OOM|ENOMEM|disk space|ENOSPC|killed|SIGKILL)/i },
  { cls: 'source', re: /(error TS\d+|SyntaxError|TypeError|ReferenceError|unresolved reference|Compilation failed)/i },
];

const MAX_REGRESSIONS_PER_OWNER = 300;

/**
 * Build Failure Investigator & Regression Memory (Spec 28.6.2 & 28.6.8).
 * Redacts logs, locates the earliest causal error rather than final cascade,
 * links source paths, and treats prior regression matches strictly as hypotheses.
 */
export class BuildFailureInvestigator {
  private seq = 0;
  private readonly regressionsByOwner = new Map<string, RegressionMemoryEntry[]>();

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${Date.now()}_${this.seq}`;
  }

  investigate(input: {
    ownerId: string;
    command: string;
    environment?: string;
    rawLog: string;
    nowIso?: string;
  }): BuildInvestigationReport {
    const safeLog = String(redactForPersistence(input.rawLog)).slice(0, 64_000);
    const lines = safeLog.split(/\r?\n/);

    let earliestCausalError: string | null = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (ERROR_LINE_RE.test(trimmed)) {
        earliestCausalError = trimmed.slice(0, 400);
        break;
      }
    }

    let failureClass: BuildFailureClass = 'unknown';
    const classificationText = `${earliestCausalError ?? ''}\n${safeLog.slice(0, 8000)}`;
    for (const { cls, re } of CLASS_PATTERNS) {
      if (re.test(classificationText)) {
        failureClass = cls;
        break;
      }
    }

    const pathMatches = safeLog.match(/(?:src|server|android|scripts)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+/g) ?? [];
    const linkedSymbolsOrPaths = Array.from(new Set(pathMatches)).slice(0, 20);

    const fingerprint = (earliestCausalError ?? `${failureClass}:no_error_line`)
      .replace(/:\d+:\d+/g, ':L:C')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .slice(0, 180);

    const hypotheses: BuildFailureHypothesis[] = [];
    if (earliestCausalError) {
      hypotheses.push({
        title: `Likely ${failureClass} failure at earliest causal line`,
        evidenceLine: earliestCausalError,
        confidence: failureClass === 'unknown' ? 'LOW' : 'HIGH',
        suggestedAction:
          failureClass === 'dependency'
            ? 'Verify installed package/Maven artifact versions and lockfile resolution.'
            : failureClass === 'signing'
              ? 'Verify signing credentials/policy externally; never commit keystores to the repo.'
              : failureClass === 'test'
                ? 'Inspect the failing assertion and rerun the focused suite after fixing.'
                : 'Inspect the referenced source file and re-run the exact failing command.',
      });
    } else {
      hypotheses.push({
        title: 'No explicit causal error pattern matched',
        evidenceLine: safeLog.slice(-240),
        confidence: 'LOW',
        suggestedAction: 'Capture verbose command stderr and environment metadata before proposing a fix.',
      });
    }

    const prior = (this.regressionsByOwner.get(input.ownerId) ?? []).filter(
      (r) => r.failureClass === failureClass || (fingerprint.length > 8 && r.fingerprint.includes(fingerprint.slice(0, 24))),
    );
    const matchingPriorHypotheses = prior.slice(-5).map((r) => ({
      signatureId: r.signatureId,
      remedySummary: r.remedySummary,
      note: 'Prior remedy is a hypothesis only — must be revalidated against the current revision and environment.',
    }));

    return {
      investigationId: this.nextId('binv'),
      ownerId: input.ownerId,
      command: String(redactForPersistence(input.command.trim())).slice(0, 300),
      environment: (input.environment?.trim() || 'unspecified').slice(0, 120),
      failureClass,
      earliestCausalError,
      fingerprint,
      linkedSymbolsOrPaths,
      hypotheses,
      matchingPriorHypotheses,
      verified: false,
      createdAt: input.nowIso ?? new Date().toISOString(),
    };
  }

  recordVerifiedRemedy(input: {
    ownerId: string;
    failureClass: BuildFailureClass;
    fingerprint: string;
    rootCause: string;
    remedySummary: string;
    verifiedCommand: string;
    nowIso?: string;
  }): RegressionMemoryEntry {
    const entry: RegressionMemoryEntry = {
      signatureId: this.nextId('reg'),
      ownerId: input.ownerId,
      failureClass: input.failureClass,
      fingerprint: input.fingerprint.trim().toLowerCase().slice(0, 180),
      rootCause: String(redactForPersistence(input.rootCause.trim())).slice(0, 400),
      remedySummary: String(redactForPersistence(input.remedySummary.trim())).slice(0, 400),
      verifiedCommand: String(redactForPersistence(input.verifiedCommand.trim())).slice(0, 300),
      verifiedAt: input.nowIso ?? new Date().toISOString(),
    };
    const list = this.regressionsByOwner.get(input.ownerId) ?? [];
    list.push(entry);
    if (list.length > MAX_REGRESSIONS_PER_OWNER) list.shift();
    this.regressionsByOwner.set(input.ownerId, list);
    return { ...entry };
  }

  listRegressions(ownerId: string, limit = 50): RegressionMemoryEntry[] {
    return (this.regressionsByOwner.get(ownerId) ?? [])
      .slice(-Math.max(1, Math.min(200, Math.floor(limit))))
      .map((r) => ({ ...r }));
  }
}

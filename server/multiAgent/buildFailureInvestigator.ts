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
  | 'aapt2_link'
  | 'smali_syntax'
  | 'dex_verification'
  | 'zipalign'
  | 'manifest_invalid'
  | 'missing_resource'
  | 'oom_dex'
  | 'd8_desugar'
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

export interface MinimalPatchProposal {
  proposalId: string;
  targetPath: string | null;
  failureClass: BuildFailureClass;
  summary: string;
  rationale: string;
  minimalChangeSteps: string[];
  verificationCommand: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  requiresReview: true;
  autoApplyAllowed: false;
  verified: false;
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
  proposedPatches: MinimalPatchProposal[];
  matchingPriorHypotheses: Array<{
    signatureId: string;
    remedySummary: string;
    note: string;
  }>;
  verified: false; // Always false until the original command succeeds in a recorded rerun
  createdAt: string;
}

const ERROR_LINE_RE =
  /(error TS\d+|SyntaxError|TypeError|ReferenceError|AssertionError|ERR_[A-Z_]+|FATAL|FAILURE:|BUILD FAILED|Cannot find module|ENOENT|ECONNREFUSED|ETIMEDOUT|keystore|signing|aapt2|failed linking|no viable alternative|mismatched input|DEX_(?:ADLER32|SHA1|INVALID|NUMBERING)|ALIGNMENT_VERIFICATION_FAILED|UNBALANCED_XML|OutOfMemoryError|No resource found|D8:|com\.android\.tools\.r8|desugar|Invoke-customs are only supported)/i;

const CLASS_PATTERNS: Array<{ cls: BuildFailureClass; re: RegExp }> = [
  { cls: 'oom_dex', re: /(OutOfMemoryError|DEX.*heap|too many methods|65536|exceed.*method.*limit)/i },
  { cls: 'd8_desugar', re: /(D8:|com\.android\.tools\.r8|desugar(?:ing)?\s*(?:fail|error)|Invoke-customs are only supported starting with Android O|Type .* was not found, it is required for default or static interface methods desugaring)/i },
  { cls: 'dex_verification', re: /(DEX_ADLER32_MISMATCH|DEX_SHA1_MISMATCH|DEX_INVALID_MAGIC|DEX_NUMBERING_GAP|DEX_SECTION_OUT_OF_BOUNDS|classes\d*\.dex.*invalid)/i },
  { cls: 'smali_syntax', re: /(no viable alternative|mismatched input|Register .* out of range|\.smali.*error|SMALI_PREVALIDATION_FAILED|SMALI_ASSEMBLY_FAILED)/i },
  { cls: 'zipalign', re: /(ALIGNMENT_VERIFICATION_FAILED|zipalign.*fail|16 KiB.*align|page alignment|misaligned entry)/i },
  { cls: 'manifest_invalid', re: /(UNBALANCED_XML_ELEMENTS|UNBALANCED_XML_NAMESPACES|AndroidManifest\.xml.*(?:missing|invalid|error)|MANIFEST_AXML)/i },
  { cls: 'missing_resource', re: /(No resource found that matches|error:\s*resource .* not found|duplicate value for resource)/i },
  { cls: 'aapt2_link', re: /(aapt2|failed linking|RES_TABLE_TYPE|ARSC_PACKAGE_INVALID|RESOURCE_LINK_FAILED|BINARY_RESOURCE_VERIFICATION_FAILED)/i },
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

    const pathMatches = safeLog.match(/(?:src|server|android|scripts|smali|res)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+|AndroidManifest\.xml|resources\.arsc|classes\d*\.dex/g) ?? [];
    const linkedSymbolsOrPaths = Array.from(new Set(pathMatches)).slice(0, 20);

    const fingerprint = (earliestCausalError ?? `${failureClass}:no_error_line`)
      .replace(/:\d+:\d+/g, ':L:C')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .slice(0, 180);

    const hypotheses: BuildFailureHypothesis[] = [];
    if (earliestCausalError) {
      const actionByClass: Partial<Record<BuildFailureClass, string>> = {
        dependency: 'Verify installed package/Maven artifact versions and lockfile resolution.',
        signing: 'Verify signing credentials/policy externally; never commit keystores to the repo.',
        test: 'Inspect the failing assertion and rerun the focused suite after fixing.',
        aapt2_link: 'Check resource compilation logs and verify AXML/ARSC chunk structure with aapt2.',
        smali_syntax: 'Inspect the failing .smali line, register count, and method/field descriptors.',
        dex_verification: 'Re-assemble the affected Smali tree and verify Adler-32/SHA-1 headers and DEX numbering.',
        zipalign: 'Ensure native .so entries are stored uncompressed and re-run 4-byte / 16 KiB zipalign.',
        manifest_invalid: 'Validate AndroidManifest.xml element nesting, namespace declarations, and required attributes.',
        missing_resource: 'Restore the missing @string/@drawable/@layout reference or remove the dangling reference.',
        oom_dex: 'Split large DEX output across multi-DEX shards or run the build on a higher-memory host worker.',
        d8_desugar: 'Raise minSdkVersion or enable core library desugaring / add missing classpath libraries for D8/R8.',
      };
      hypotheses.push({
        title: `Likely ${failureClass} failure at earliest causal line`,
        evidenceLine: earliestCausalError,
        confidence: failureClass === 'unknown' ? 'LOW' : 'HIGH',
        suggestedAction:
          actionByClass[failureClass] ??
          'Inspect the referenced source file and re-run the exact failing command.',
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

    const safeCommand = String(redactForPersistence(input.command.trim())).slice(0, 300);
    const patchStepsByClass: Record<BuildFailureClass, { summary: string; steps: string[] }> = {
      aapt2_link: {
        summary: 'Fix AAPT2 resource linking error with minimal XML/ARSC correction',
        steps: [
          'Open the earliest failing resource XML or values file.',
          'Resolve malformed attribute types, duplicate keys, or invalid chunk references only.',
          'Re-run resource linking without modifying unrelated resources.',
        ],
      },
      smali_syntax: {
        summary: 'Correct failing Smali opcode/register syntax in place',
        steps: [
          'Inspect the exact failing line and surrounding .locals/.registers declaration.',
          'Adjust only the invalid register index, type descriptor, or directive syntax.',
          'Re-assemble the single modified .smali file and verify DEX headers.',
        ],
      },
      dex_verification: {
        summary: 'Re-assemble affected DEX shard and refresh header checksums',
        steps: [
          'Identify the failing classesN.dex shard and confirm contiguous numbering.',
          'Re-assemble from the clean snapshot overlay and repair Adler-32/SHA-1 header fields.',
          'Re-run independent DEX verification before packaging.',
        ],
      },
      d8_desugar: {
        summary: 'Align D8/R8 desugaring or minSdk compatibility settings',
        steps: [
          'Confirm whether the failing bytecode uses invoke-custom or default interface methods.',
          'Supply the missing classpath library or enable desugaring/raise minSdkVersion for the build target.',
          'Re-run D8/R8 conversion and verify output DEX version compatibility.',
        ],
      },
      zipalign: {
        summary: 'Restore uncompressed storage and page alignment for native/ARSC entries',
        steps: [
          'Ensure resources.arsc and lib/*/*.so entries are stored uncompressed (method 0).',
          'Re-run zipalign with 4-byte default and 16 KiB native library page alignment.',
          'Re-verify alignment before signing.',
        ],
      },
      manifest_invalid: {
        summary: 'Repair binary AndroidManifest.xml structure and namespace balance',
        steps: [
          'Locate unbalanced start/end elements or missing android: namespace declarations.',
          'Apply the smallest manifest edit preserving package name, versionCode, and exported flags.',
          'Validate binary XML balance and re-link against resources.arsc.',
        ],
      },
      missing_resource: {
        summary: 'Restore missing resource entry or remove dangling reference',
        steps: [
          'Confirm the missing @string/@drawable/@layout identifier from the causal line.',
          'Either re-add the resource definition in the overlay or remove the dangling reference.',
          'Re-run resource linking and verify resource table IDs.',
        ],
      },
      oom_dex: {
        summary: 'Reduce single-DEX pressure via multidex split or higher host worker memory',
        steps: [
          'Confirm method/field count or heap exhaustion from the compiler trace.',
          'Route the affected DEX assembly to multidex sharding or a higher-memory host worker.',
          'Keep original APK files untouched and re-run from the snapshot.',
        ],
      },
      signing: {
        summary: 'Verify external signing configuration without storing credentials in repo',
        steps: [
          'Confirm debug vs release signing profile and key custody outside the repository.',
          'Check certificate digest mismatch and expected signature schemes (v2/v3).',
          'Re-run apksigner verification externally before marking candidate installable.',
        ],
      },
      dependency: {
        summary: 'Resolve missing module or Maven/npm dependency version mismatch',
        steps: [
          'Confirm the exact missing artifact name and lockfile/Gradle version entry.',
          'Pin the compatible version without performing unrelated upgrades.',
          'Re-run dependency resolution and the original failing command.',
        ],
      },
      environment: {
        summary: 'Restore missing toolchain binary or environment variable',
        steps: [
          'Verify JAVA_HOME / ANDROID_HOME / binary PATH availability on the build host.',
          'Do not execute host binaries inside Android app sandboxes; route to a verified worker.',
          'Re-run the toolchain probe before retrying the stage.',
        ],
      },
      configuration: {
        summary: 'Fix invalid build/compiler configuration entry',
        steps: [
          'Inspect the failing config line flagged in the causal error.',
          'Correct the minimal invalid key or schema mismatch.',
          'Re-validate config parsing and rerun the build command.',
        ],
      },
      network: {
        summary: 'Retry transient network failure with bounded backoff',
        steps: [
          'Confirm remote endpoint reachability and timeout settings.',
          'Retry once upstream availability is restored without weakening TLS verification.',
          'Re-run the original failing command.',
        ],
      },
      test: {
        summary: 'Fix failing assertion root cause without weakening test coverage',
        steps: [
          'Inspect the expected vs actual values at the failing assertion line.',
          'Update either the defective implementation or stale fixture expectation with justification.',
          'Re-run the focused test suite and full regression gate.',
        ],
      },
      infrastructure: {
        summary: 'Mitigate host memory/disk exhaustion before retrying job',
        steps: [
          'Check free disk space, memory headroom, and stale snapshot staging directories.',
          'Clean only verified temporary staging files (never original APKs).',
          'Reschedule the stage from the last verified checkpoint.',
        ],
      },
      source: {
        summary: 'Apply minimal source fix at the earliest causal compiler error',
        steps: [
          'Inspect the referenced file and symbol at the earliest causal line.',
          'Fix the type/syntax/reference mismatch without altering unrelated code.',
          'Re-run the exact failing command to verify resolution.',
        ],
      },
      unknown: {
        summary: 'Capture bounded verbose stderr before applying code edits',
        steps: [
          'Reproduce with verbose logging and redaction enabled.',
          'Narrow down the earliest causal line before drafting a patch.',
          'Attach the captured evidence to the investigation report.',
        ],
      },
    };

    const template = patchStepsByClass[failureClass];
    const targetCandidates = linkedSymbolsOrPaths.length > 0 ? linkedSymbolsOrPaths.slice(0, 3) : [null];
    const proposedPatches: MinimalPatchProposal[] = targetCandidates.map((targetPath) => ({
      proposalId: this.nextId('patch'),
      targetPath,
      failureClass,
      summary: String(redactForPersistence(template.summary)).slice(0, 240),
      rationale: String(
        redactForPersistence(
          earliestCausalError
            ? `Grounded in earliest causal line: ${earliestCausalError}`
            : 'No deterministic causal line matched; diagnostic capture recommended before editing.',
        ),
      ).slice(0, 400),
      minimalChangeSteps: template.steps.map((s) => String(redactForPersistence(s)).slice(0, 240)),
      verificationCommand: safeCommand,
      confidence: failureClass === 'unknown' ? 'LOW' : earliestCausalError ? 'HIGH' : 'MEDIUM',
      requiresReview: true,
      autoApplyAllowed: false,
      verified: false,
    }));

    return {
      investigationId: this.nextId('binv'),
      ownerId: input.ownerId,
      command: safeCommand,
      environment: (input.environment?.trim() || 'unspecified').slice(0, 120),
      failureClass,
      earliestCausalError,
      fingerprint,
      linkedSymbolsOrPaths,
      hypotheses,
      proposedPatches,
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

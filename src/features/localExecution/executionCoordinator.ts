/**
 * Central Local Android Execution Coordinator with explicit consent gates,
 * AI-safe bounded test-plan validation, least-privilege provider routing,
 * binder-death downgrade, cancellation, and redacted evidence collection.
 *
 * Security invariants:
 * - Zero arbitrary shell execution, zero dynamic code loading, zero cloud uploads.
 * - Never invents install/launch/observation success when bridges are absent.
 * - Never silently escalates from STANDARD to SHIZUKU_ADB or from ADB to Root UID 0.
 * - Never allows a test plan to target another package without explicit approval.
 * - Requires explicit human confirmation before privileged, destructive, or root actions.
 */

import {
  containsForbiddenLocalExecutionKey,
  isValidAndroidPackageName,
  type ExecutionEvidenceType,
  type ExecutionMode,
  type ExecutionProviderId,
  type LocalOperationResult,
  type LocalTestStepResult,
  type TargetAppIdentity,
  type TestResultState,
} from './executionContracts';
import {
  createLocalExecutionError,
  type LocalExecutionError,
  type LocalExecutionReasonCode,
} from './executionErrorModel';
import {
  buildBoundedEvidenceExport,
  createLocalEvidenceItem,
  type LocalEvidenceExportBundle,
  type LocalEvidenceItem,
} from './executionEvidence';
import {
  resolveCapabilityMatrix,
  resolveOperationProvider,
  type CapabilityMatrixSnapshot,
} from './capabilityResolver';
import {
  runExecutionPreflight,
  type ExecutionPreflightReport,
  type PreflightArtifactEntry,
  type PreflightDeviceSnapshot,
  type PreflightPolicy,
} from './executionPreflight';
import {
  OPERATION_REGISTRY,
  validateOperationRequest,
  type LocalExecutionProvider,
  type OperationAuditRecord,
  type OperationConfirmationTier,
  type RegisteredOperationId,
} from './providers/operationRegistry';
import {
  createLocalExecutionStoreForTesting,
  type LocalExecutionSessionStore,
} from './executionSessionStore';

export const MAX_TEST_PLAN_STEPS = 25;
export const MAX_TEST_PLAN_STEP_TIMEOUT_MS = 15_000;
export const MAX_TEST_PLAN_DURATION_MS = 180_000;
export const DEFAULT_CONSENT_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const MAX_COORDINATOR_AUDITS = 500;
export const MAX_COORDINATOR_EVIDENCE = 500;

export type ConsentAction =
  | 'INSTALL_APK'
  | 'ENABLE_ROOT_MODE'
  | 'CLEAR_TARGET_DATA'
  | 'FORCE_STOP_TARGET'
  | 'READ_TARGET_LOGCAT'
  | 'START_SCREEN_CAPTURE'
  | 'ENABLE_ACCESSIBILITY'
  | 'APPROVE_TEST_PLAN'
  | 'SWITCH_TARGET_PACKAGE';

export interface ConsentPrompt {
  action: ConsentAction;
  tier: OperationConfirmationTier;
  targetPackage: string | null;
  title: string;
  consequences: string[];
  requiredPhrase: string | null;
}

export interface ConsentGrant {
  action: ConsentAction;
  targetPackage: string | null;
  grantedAtMs: number;
  expiresAtMs: number;
  confirmedPhrase?: string | null;
}

export function buildConsentPrompt(
  action: ConsentAction,
  targetPackage: string | null,
): ConsentPrompt {
  const pkg = targetPackage && isValidAndroidPackageName(targetPackage) ? targetPackage : null;
  switch (action) {
    case 'INSTALL_APK':
      return {
        action,
        tier: 'EXPLICIT_CONFIRM',
        targetPackage: pkg,
        title: 'Confirm APK Installation',
        consequences: [
          pkg
            ? `Android PackageInstaller will install or update ${pkg} only after you confirm the OS prompt.`
            : 'Android PackageInstaller will ask for your confirmation before installing.',
          'REA will never automatically uninstall any existing app on your phone.',
        ],
        requiredPhrase: null,
      };
    case 'ENABLE_ROOT_MODE':
      return {
        action,
        tier: 'STRONG_CONFIRM',
        targetPackage: pkg,
        title: 'Confirm Shizuku Root Mode (UID 0)',
        consequences: [
          'Shizuku is running with root UID 0 on this device.',
          'Only allowlisted operations in REA’s registry are permitted; arbitrary shell execution remains disabled.',
        ],
        requiredPhrase: 'ENABLE ROOT',
      };
    case 'CLEAR_TARGET_DATA':
      return {
        action,
        tier: 'STRONG_CONFIRM',
        targetPackage: pkg,
        title: 'Clear Target App Data (High Risk)',
        consequences: [
          pkg
            ? `All saved data, cache, and local sign-ins for ${pkg} will be permanently erased.`
            : 'All saved data for the selected target app will be permanently erased.',
          'This action cannot be undone.',
        ],
        requiredPhrase: pkg ?? 'CLEAR DATA',
      };
    case 'FORCE_STOP_TARGET':
      return {
        action,
        tier: 'EXPLICIT_CONFIRM',
        targetPackage: pkg,
        title: 'Force-Stop Selected App',
        consequences: [
          pkg
            ? `Stop all running processes belonging to ${pkg}.`
            : 'Stop all running processes belonging to the selected target app.',
        ],
        requiredPhrase: null,
      };
    case 'READ_TARGET_LOGCAT':
      return {
        action,
        tier: 'EXPLICIT_CONFIRM',
        targetPackage: pkg,
        title: 'Read Bounded Redacted Logs',
        consequences: [
          'REA will fetch up to 200 recent log lines scoped to the selected target package.',
          'Tokens, emails, phone numbers, OTPs, and card digits are redacted locally before display.',
        ],
        requiredPhrase: null,
      };
    case 'START_SCREEN_CAPTURE':
      return {
        action,
        tier: 'EXPLICIT_CONFIRM',
        targetPackage: pkg,
        title: 'Start Screen Observation',
        consequences: [
          'Android will display a system MediaProjection consent dialog.',
          'Capture stays local to this device and stops automatically when revoked or when the session ends.',
        ],
        requiredPhrase: null,
      };
    case 'ENABLE_ACCESSIBILITY':
      return {
        action,
        tier: 'EXPLICIT_CONFIRM',
        targetPackage: pkg,
        title: 'Enable Scoped Accessibility Automation',
        consequences: [
          'Enable REA Accessibility Service only for active testing of the selected target app.',
          'Sensitive password, OTP, PIN, and payment fields are blocked from text capture.',
        ],
        requiredPhrase: null,
      };
    case 'APPROVE_TEST_PLAN':
      return {
        action,
        tier: 'EXPLICIT_CONFIRM',
        targetPackage: pkg,
        title: 'Approve Bounded Test Plan',
        consequences: [
          pkg
            ? `Execute only the listed allowlisted steps strictly scoped to ${pkg}.`
            : 'Execute only the listed allowlisted steps.',
          'You can stop execution at any time.',
        ],
        requiredPhrase: null,
      };
    case 'SWITCH_TARGET_PACKAGE':
      return {
        action,
        tier: 'EXPLICIT_CONFIRM',
        targetPackage: pkg,
        title: 'Switch Target Package',
        consequences: [
          pkg
            ? `Change the active execution target to ${pkg}.`
            : 'Change the active execution target package.',
          'Previous accessibility scope will be cleared until reconfirmed.',
        ],
        requiredPhrase: null,
      };
  }
}

export function isConsentGrantValid(
  grant: ConsentGrant | null | undefined,
  expectedAction: ConsentAction,
  expectedTargetPackage: string | null,
  nowMs: number,
): boolean {
  if (!grant) return false;
  if (grant.action !== expectedAction) return false;
  if (nowMs > grant.expiresAtMs || grant.expiresAtMs < grant.grantedAtMs) return false;
  if (expectedTargetPackage !== null && grant.targetPackage !== expectedTargetPackage) {
    return false;
  }
  const prompt = buildConsentPrompt(expectedAction, expectedTargetPackage);
  if (prompt.requiredPhrase) {
    return (grant.confirmedPhrase ?? '').trim() === prompt.requiredPhrase;
  }
  return true;
}

function requiredConsentForOperation(opId: RegisteredOperationId): ConsentAction | null {
  switch (opId) {
    case 'PACKAGE_FORCE_STOP_SELECTED':
      return 'FORCE_STOP_TARGET';
    case 'PACKAGE_CLEAR_DATA_SELECTED':
      return 'CLEAR_TARGET_DATA';
    case 'LOGCAT_READ_BOUNDED':
      return 'READ_TARGET_LOGCAT';
    default:
      return null;
  }
}

export interface LocalTestPlanStep {
  stepId: string;
  label: string;
  operationId: string;
  args?: Record<string, unknown>;
  timeoutMs?: number;
}

export interface LocalTestPlan {
  planId: string;
  title: string;
  targetPackage: string;
  source: 'USER' | 'AI_SUGGESTED';
  steps: LocalTestPlanStep[];
}

export interface ValidatedTestPlanStep {
  stepId: string;
  label: string;
  operationId: RegisteredOperationId;
  args: Record<string, string | number | boolean>;
  timeoutMs: number;
  confirmation: OperationConfirmationTier;
  requiredConsent: ConsentAction | null;
}

export interface ValidatedTestPlan {
  planId: string;
  title: string;
  targetPackage: string;
  source: 'USER' | 'AI_SUGGESTED';
  steps: ValidatedTestPlanStep[];
  requiresHighRiskToggle: boolean;
  requiredConsents: ConsentAction[];
}

export type TestPlanValidationResult =
  | { ok: true; plan: ValidatedTestPlan }
  | { ok: false; code: LocalExecutionReasonCode; safeMessage: string; stepId: string | null };

/**
 * Validates user- or AI-proposed test plans against strict bounds, target-package
 * isolation, forbidden shell/credential keys, and the fixed operation allowlist.
 */
export function validateTestPlan(rawPlan: unknown): TestPlanValidationResult {
  if (!rawPlan || typeof rawPlan !== 'object') {
    return {
      ok: false,
      code: 'INVALID_ARGUMENT',
      safeMessage: 'Test plan must be an object.',
      stepId: null,
    };
  }
  const planObj = rawPlan as Record<string, unknown>;
  const rootWithoutSteps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(planObj)) {
    if (k !== 'steps') rootWithoutSteps[k] = v;
  }
  const forbiddenRoot = containsForbiddenLocalExecutionKey(rootWithoutSteps);
  if (forbiddenRoot) {
    return {
      ok: false,
      code: 'FORBIDDEN_PAYLOAD_KEY',
      safeMessage: `Test plan rejected because it contained prohibited field "${forbiddenRoot}".`,
      stepId: null,
    };
  }

  const plan = rawPlan as Partial<LocalTestPlan>;
  if (typeof plan.planId !== 'string' || !plan.planId.trim()) {
    return { ok: false, code: 'INVALID_ARGUMENT', safeMessage: 'planId is required.', stepId: null };
  }
  if (!isValidAndroidPackageName(plan.targetPackage)) {
    return {
      ok: false,
      code: 'INVALID_PACKAGE_NAME',
      safeMessage: 'Test plan requires a valid Android targetPackage.',
      stepId: null,
    };
  }
  const targetPackage = plan.targetPackage.trim();
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) {
    return {
      ok: false,
      code: 'INVALID_ARGUMENT',
      safeMessage: 'Test plan must contain at least one step.',
      stepId: null,
    };
  }
  if (plan.steps.length > MAX_TEST_PLAN_STEPS) {
    return {
      ok: false,
      code: 'OUTPUT_LIMIT_EXCEEDED',
      safeMessage: `Test plan exceeds maximum of ${MAX_TEST_PLAN_STEPS} steps.`,
      stepId: null,
    };
  }

  const seenStepIds = new Set<string>();
  const validatedSteps: ValidatedTestPlanStep[] = [];
  const requiredConsents = new Set<ConsentAction>(['APPROVE_TEST_PLAN']);
  let requiresHighRiskToggle = false;
  let totalTimeoutMs = 0;

  for (const step of plan.steps) {
    const stepId = typeof step?.stepId === 'string' ? step.stepId.trim() : '';
    if (!stepId || seenStepIds.has(stepId)) {
      return {
        ok: false,
        code: 'INVALID_ARGUMENT',
        safeMessage: 'Each test step must have a unique non-empty stepId.',
        stepId: stepId || null,
      };
    }
    const stepMetaWithoutArgs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(step as unknown as Record<string, unknown>)) {
      if (k !== 'args') stepMetaWithoutArgs[k] = v;
    }
    const forbiddenStepKey = containsForbiddenLocalExecutionKey(stepMetaWithoutArgs);
    if (forbiddenStepKey) {
      return {
        ok: false,
        code: 'FORBIDDEN_PAYLOAD_KEY',
        safeMessage: `Step "${stepId}" rejected because it contained prohibited field "${forbiddenStepKey}".`,
        stepId,
      };
    }
    seenStepIds.add(stepId);

    const validatedOp = validateOperationRequest({
      operationId: String(step.operationId ?? ''),
      args: step.args,
      timeoutMs:
        typeof step.timeoutMs === 'number'
          ? Math.min(step.timeoutMs, MAX_TEST_PLAN_STEP_TIMEOUT_MS)
          : MAX_TEST_PLAN_STEP_TIMEOUT_MS,
    });
    if (!validatedOp.ok) {
      return {
        ok: false,
        code: validatedOp.code,
        safeMessage: validatedOp.message,
        stepId,
      };
    }

    // Strict target-package isolation: never allow a plan step to act on another package.
    const stepPkg = validatedOp.request.args.packageName;
    if (typeof stepPkg === 'string' && stepPkg !== targetPackage) {
      return {
        ok: false,
        code: 'ACCESSIBILITY_TARGET_MISMATCH',
        safeMessage: `Step "${stepId}" targets ${stepPkg}, which differs from approved target ${targetPackage}.`,
        stepId,
      };
    }

    const boundedTimeout = Math.min(validatedOp.request.timeoutMs, MAX_TEST_PLAN_STEP_TIMEOUT_MS);
    totalTimeoutMs += boundedTimeout;
    if (totalTimeoutMs > MAX_TEST_PLAN_DURATION_MS) {
      return {
        ok: false,
        code: 'OPERATION_TIMED_OUT',
        safeMessage: `Test plan total timeout budget exceeds ${MAX_TEST_PLAN_DURATION_MS / 1000}s.`,
        stepId,
      };
    }

    const consent = requiredConsentForOperation(validatedOp.request.operationId);
    if (consent) requiredConsents.add(consent);
    if (validatedOp.spec.disabledByDefault) requiresHighRiskToggle = true;

    validatedSteps.push({
      stepId,
      label: typeof step.label === 'string' && step.label.trim() ? step.label.trim().slice(0, 120) : step.operationId,
      operationId: validatedOp.request.operationId,
      args: validatedOp.request.args,
      timeoutMs: boundedTimeout,
      confirmation: validatedOp.spec.confirmation,
      requiredConsent: consent,
    });
  }

  return {
    ok: true,
    plan: {
      planId: plan.planId.trim(),
      title: typeof plan.title === 'string' && plan.title.trim() ? plan.title.trim().slice(0, 120) : 'Local Test Plan',
      targetPackage,
      source: plan.source === 'AI_SUGGESTED' ? 'AI_SUGGESTED' : 'USER',
      steps: validatedSteps,
      requiresHighRiskToggle,
      requiredConsents: Array.from(requiredConsents),
    },
  };
}

function mapErrorCodeToTestStatus(code: string | null): TestResultState {
  switch (code) {
    case 'CONSENT_REQUIRED':
    case 'ROOT_MODE_CONFIRMATION_REQUIRED':
    case 'SHIZUKU_AUTH_REQUIRED':
    case 'HIGH_RISK_OPERATION_DISABLED':
    case 'UNKNOWN_SOURCES_PERMISSION_REQUIRED':
    case 'MEDIA_PROJECTION_REQUIRED':
    case 'MEDIA_PROJECTION_DENIED':
    case 'ACCESSIBILITY_NOT_ENABLED':
    case 'ACCESSIBILITY_REVOKED':
    case 'ACCESSIBILITY_TARGET_MISMATCH':
      return 'BLOCKED_PERMISSION';
    case 'OPERATION_NOT_SUPPORTED_FOR_MODE':
    case 'NATIVE_BRIDGE_UNAVAILABLE':
    case 'UNSUPPORTED_ON_DEVICE':
    case 'SHIZUKU_NOT_INSTALLED':
    case 'SHIZUKU_UID_UNKNOWN':
    case 'UNKNOWN_OPERATION_ID':
      return 'UNSUPPORTED';
    case 'OPERATION_TIMED_OUT':
      return 'TIMED_OUT';
    case 'USER_CANCELLED':
      return 'CANCELLED';
    case 'SHIZUKU_NOT_RUNNING':
    case 'SHIZUKU_BINDER_DEAD':
    case 'PACKAGE_VISIBILITY_LIMITED':
      return 'INCONCLUSIVE';
    default:
      return 'FAILED';
  }
}

export interface ExecutionCoordinatorConfig {
  store?: LocalExecutionSessionStore;
  standardProvider?: LocalExecutionProvider | null;
  shizukuProvider?: LocalExecutionProvider | null;
  androidSdk?: number | null;
  packageInstallerAvailable?: boolean | null;
  unknownSourcesAllowed?: boolean | null;
  accessibilityEnabled?: boolean | null;
  mediaProjectionGranted?: boolean | null;
  now?: () => number;
}

export interface CoordinatorTestPlanRunReport {
  planId: string;
  targetPackage: string;
  startedAtMs: number;
  endedAtMs: number;
  cancelled: boolean;
  passedCount: number;
  failedCount: number;
  blockedCount: number;
  unsupportedCount: number;
  timedOutCount: number;
  cancelledCount: number;
  inconclusiveCount: number;
  steps: LocalTestStepResult[];
}

export class LocalExecutionCoordinator {
  public readonly store: LocalExecutionSessionStore;
  private readonly standardProvider: LocalExecutionProvider | null;
  private readonly shizukuProvider: LocalExecutionProvider | null;
  private readonly androidSdk: number | null;
  private readonly packageInstallerAvailable: boolean | null;
  private readonly unknownSourcesAllowed: boolean | null;
  private readonly accessibilityEnabled: boolean | null;
  private readonly mediaProjectionGranted: boolean | null;
  private readonly now: () => number;

  private requestedMode: ExecutionMode = 'STANDARD';
  private rootModeConfirmed = false;
  private highRiskEnabled = false;
  private lastCapabilities: CapabilityMatrixSnapshot | null = null;
  private lastPreflight: ExecutionPreflightReport | null = null;
  private audits: OperationAuditRecord[] = [];
  private evidence: LocalEvidenceItem[] = [];
  private seq = 1;

  constructor(config: ExecutionCoordinatorConfig = {}) {
    this.store = config.store ?? createLocalExecutionStoreForTesting({ now: config.now });
    this.standardProvider = config.standardProvider ?? null;
    this.shizukuProvider = config.shizukuProvider ?? null;
    this.androidSdk = config.androidSdk ?? null;
    this.packageInstallerAvailable = config.packageInstallerAvailable ?? null;
    this.unknownSourcesAllowed = config.unknownSourcesAllowed ?? null;
    this.accessibilityEnabled = config.accessibilityEnabled ?? null;
    this.mediaProjectionGranted = config.mediaProjectionGranted ?? null;
    this.now = config.now ?? (() => Date.now());
  }

  getAuditLog(): ReadonlyArray<OperationAuditRecord> {
    return Object.freeze([...this.audits]);
  }

  getEvidenceItems(): ReadonlyArray<LocalEvidenceItem> {
    return Object.freeze([...this.evidence]);
  }

  getLastCapabilities(): CapabilityMatrixSnapshot | null {
    return this.lastCapabilities;
  }

  getLastPreflight(): ExecutionPreflightReport | null {
    return this.lastPreflight;
  }

  setRequestedMode(
    mode: ExecutionMode,
    options: { rootConsent?: ConsentGrant | null } = {},
  ): { ok: true; mode: ExecutionMode } | { ok: false; error: LocalExecutionError } {
    const nowMs = this.now();
    if (mode === 'SHIZUKU_ROOT') {
      const target = this.store.getSnapshot().session?.targetApp?.packageName ?? null;
      if (!isConsentGrantValid(options.rootConsent, 'ENABLE_ROOT_MODE', target, nowMs)) {
        return {
          ok: false,
          error: createLocalExecutionError('ROOT_MODE_CONFIRMATION_REQUIRED', { timestampMs: nowMs }),
        };
      }
      this.rootModeConfirmed = true;
    } else {
      this.rootModeConfirmed = false;
    }
    this.requestedMode = mode;
    this.store.setMode(mode);
    return { ok: true, mode };
  }

  setHighRiskEnabled(enabled: boolean): void {
    this.highRiskEnabled = Boolean(enabled);
  }

  private recordAudit(record: OperationAuditRecord): void {
    this.audits.push(record);
    if (this.audits.length > MAX_COORDINATOR_AUDITS) this.audits.shift();
  }

  private recordEvidence(input: {
    kind: LocalEvidenceItem['kind'];
    provider: ExecutionProviderId | null;
    sourceType: ExecutionEvidenceType;
    summary: string;
    detail?: string;
    sha256Hex?: string | null;
    byteSize?: number | null;
  }): LocalEvidenceItem {
    const session = this.store.getSnapshot().session;
    const item = createLocalEvidenceItem({
      id: `lev_${this.now()}_${this.seq++}`,
      sessionId: session?.sessionId ?? null,
      targetPackage: session?.targetApp?.packageName ?? null,
      provider: input.provider,
      sourceType: input.sourceType,
      kind: input.kind,
      summary: input.summary,
      detail: input.detail,
      sha256Hex: input.sha256Hex,
      byteSize: input.byteSize,
      createdAtMs: this.now(),
    });
    this.evidence.push(item);
    if (this.evidence.length > MAX_COORDINATOR_EVIDENCE) this.evidence.shift();
    if (session) this.store.addEvidenceRef(item.id);
    return item;
  }

  async refreshCapabilities(): Promise<CapabilityMatrixSnapshot> {
    const targetPkg = this.store.getSnapshot().session?.targetApp?.packageName ?? null;
    const snapshot = await resolveCapabilityMatrix({
      requestedMode: this.requestedMode,
      rootModeConfirmed: this.rootModeConfirmed,
      highRiskEnabled: this.highRiskEnabled,
      androidSdk: this.androidSdk,
      standardProvider: this.standardProvider,
      shizukuProvider: this.shizukuProvider,
      packageInstallerAvailable: this.packageInstallerAvailable,
      unknownSourcesAllowed: this.unknownSourcesAllowed,
      accessibilityEnabled: this.accessibilityEnabled,
      mediaProjectionGranted: this.mediaProjectionGranted,
      selectedTargetPackage: targetPkg,
      nowIso: new Date(this.now()).toISOString(),
    });
    this.lastCapabilities = snapshot;
    this.store.setMode(snapshot.effectiveMode);
    return snapshot;
  }

  startPreflightSession(input: {
    sessionId: string;
    projectId?: string | null;
    targetApp: TargetAppIdentity;
    artifacts: PreflightArtifactEntry[];
    device: PreflightDeviceSnapshot;
    policy?: PreflightPolicy;
    stagedApkSha256?: string | null;
  }):
    | { ok: true; preflight: ExecutionPreflightReport }
    | { ok: false; error: LocalExecutionError; preflight?: ExecutionPreflightReport } {
    const started = this.store.startSession({
      sessionId: input.sessionId,
      projectId: input.projectId ?? null,
      mode: this.requestedMode,
      targetApp: input.targetApp,
      stagedApkSha256: input.stagedApkSha256 ?? null,
    });
    if (!started.ok) {
      return { ok: false, error: started.error };
    }

    const report = runExecutionPreflight(
      input.artifacts,
      input.device,
      input.policy,
      new Date(this.now()).toISOString(),
    );
    this.lastPreflight = report;

    this.recordEvidence({
      kind: 'preflight',
      provider: 'PACKAGE_INSTALLER',
      sourceType: report.evidenceType,
      summary: `Preflight ${report.overallStatus} for ${input.targetApp.packageName}`,
      detail: report.checks.map((c) => `${c.id}:${c.status}:${c.reasonCode}`).join('; '),
      sha256Hex: input.stagedApkSha256 ?? null,
    });

    if (!report.canProceed) {
      const firstBlock = report.checks.find((c) => c.status === 'BLOCK');
      const error = createLocalExecutionError(firstBlock?.reasonCode ?? 'INTERNAL_ERROR', {
        safeMessage: firstBlock?.safeMessage,
        recommendedAction: firstBlock?.recommendedAction,
        evidenceType: report.evidenceType,
        timestampMs: this.now(),
      });
      this.store.transitionTo('FAILED', {
        label: 'Preflight blocked',
        detail: error.safeMessage,
        error,
        evidenceType: report.evidenceType,
      });
      return { ok: false, error, preflight: report };
    }

    this.store.appendLog({
      level: report.overallStatus === 'READY_WITH_WARNINGS' ? 'W' : 'I',
      tag: 'PREFLIGHT',
      message: `Preflight ${report.overallStatus} (${report.splitCount} artifact(s)).`,
      evidenceType: report.evidenceType,
    });
    return { ok: true, preflight: report };
  }

  /**
   * Transitions PREFLIGHT -> AWAITING_INSTALL_CONFIRMATION only with a passed preflight
   * and an explicit INSTALL_APK consent grant scoped to the target package.
   */
  requestInstallHandoff(
    consent: ConsentGrant | null | undefined,
  ): { ok: true } | { ok: false; error: LocalExecutionError } {
    const snap = this.store.getSnapshot();
    const targetPkg = snap.session?.targetApp?.packageName ?? null;
    const nowMs = this.now();

    if (!this.lastPreflight || !this.lastPreflight.canProceed) {
      return {
        ok: false,
        error: createLocalExecutionError('INVALID_STATE_TRANSITION', {
          safeMessage: 'Run a passing preflight before requesting install confirmation.',
          timestampMs: nowMs,
        }),
      };
    }
    if (!isConsentGrantValid(consent, 'INSTALL_APK', targetPkg, nowMs)) {
      return {
        ok: false,
        error: createLocalExecutionError('CONSENT_REQUIRED', {
          safeMessage: 'Explicit user confirmation is required before handing off APK installation.',
          timestampMs: nowMs,
        }),
      };
    }

    const res = this.store.transitionTo('AWAITING_INSTALL_CONFIRMATION', {
      label: 'Awaiting Android install prompt',
      detail: `Target package: ${targetPkg ?? 'unknown'}`,
      evidenceType: 'OBSERVED_DEVICE',
    });
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true };
  }

  async executeOperation(
    request: { operationId: string; args?: Record<string, unknown>; timeoutMs?: number },
    options: { consent?: ConsentGrant | null } = {},
  ): Promise<LocalOperationResult<unknown>> {
    const nowMs = this.now();
    if (this.store.getSnapshot().cancelRequested) {
      const err = createLocalExecutionError('USER_CANCELLED', { timestampMs: nowMs });
      return {
        ok: false,
        errorCode: err.code,
        safeMessage: err.safeMessage,
        evidenceType: err.evidenceType,
        provider: 'ANDROID_PUBLIC_API',
        capability: request.operationId,
        timestampMs: nowMs,
      };
    }

    const validation = validateOperationRequest(request);
    if (!validation.ok) {
      const err = createLocalExecutionError(validation.code, {
        safeMessage: validation.message,
        timestampMs: nowMs,
      });
      this.recordAudit({
        operationId: request.operationId,
        provider: 'ANDROID_PUBLIC_API',
        mode: this.requestedMode,
        redactedArgs: {},
        confirmationSatisfied: false,
        outcome: 'REJECTED',
        reasonCode: validation.code,
        timestampMs: nowMs,
      });
      return {
        ok: false,
        errorCode: err.code,
        safeMessage: err.safeMessage,
        evidenceType: err.evidenceType,
        provider: 'ANDROID_PUBLIC_API',
        capability: request.operationId,
        timestampMs: nowMs,
      };
    }

    const { spec, request: cleanReq } = validation;
    const activeTarget = this.store.getSnapshot().session?.targetApp?.packageName ?? null;
    const argPkg = typeof cleanReq.args.packageName === 'string' ? cleanReq.args.packageName : null;

    // Protect against silently acting on a different package than the active session target.
    if (activeTarget && argPkg && argPkg !== activeTarget) {
      const err = createLocalExecutionError('ACCESSIBILITY_TARGET_MISMATCH', {
        safeMessage: `Operation targets ${argPkg}, which differs from active session target ${activeTarget}.`,
        timestampMs: nowMs,
      });
      return {
        ok: false,
        errorCode: err.code,
        safeMessage: err.safeMessage,
        evidenceType: err.evidenceType,
        provider: 'ANDROID_PUBLIC_API',
        capability: spec.capabilityId,
        timestampMs: nowMs,
      };
    }

    const resolved = await resolveOperationProvider(spec.id, {
      requestedMode: this.requestedMode,
      rootModeConfirmed: this.rootModeConfirmed,
      highRiskEnabled: this.highRiskEnabled,
      androidSdk: this.androidSdk,
      standardProvider: this.standardProvider,
      shizukuProvider: this.shizukuProvider,
      nowIso: new Date(nowMs).toISOString(),
    });

    if (!resolved.selectedProvider) {
      return {
        ok: false,
        errorCode: resolved.descriptor.reasonCode,
        safeMessage: resolved.descriptor.safeMessage,
        evidenceType: resolved.descriptor.evidenceType,
        provider: resolved.descriptor.provider,
        capability: spec.capabilityId,
        timestampMs: this.now(),
      };
    }

    const requiredConsent = requiredConsentForOperation(spec.id);
    const consentOk =
      requiredConsent === null ||
      isConsentGrantValid(options.consent, requiredConsent, argPkg ?? activeTarget, this.now());

    if (spec.confirmation !== 'NONE' && !consentOk) {
      const err = createLocalExecutionError('CONSENT_REQUIRED', { timestampMs: this.now() });
      return {
        ok: false,
        errorCode: err.code,
        safeMessage: err.safeMessage,
        evidenceType: err.evidenceType,
        provider: resolved.descriptor.provider,
        capability: spec.capabilityId,
        timestampMs: this.now(),
      };
    }

    const result = await resolved.selectedProvider.execute(cleanReq, {
      confirmationSatisfied: consentOk,
      highRiskEnabled: this.highRiskEnabled,
      rootModeConfirmed: this.rootModeConfirmed,
      androidSdk: this.androidSdk,
      now: this.now,
      onAudit: (record) => this.recordAudit(record),
    });

    // Immediate safe downgrade on Shizuku binder death.
    if (result.errorCode === 'SHIZUKU_BINDER_DEAD') {
      this.requestedMode = 'STANDARD';
      this.rootModeConfirmed = false;
      this.store.setMode('STANDARD');
      this.store.appendLog({
        level: 'W',
        tag: 'SHIZUKU',
        message: 'Shizuku binder disconnected; downgraded safely to STANDARD mode.',
        evidenceType: 'OBSERVED_DEVICE',
      });
    }

    this.recordEvidence({
      kind: spec.id === 'LOGCAT_READ_BOUNDED' ? 'log' : spec.id === 'DEVICE_RESOURCE_SNAPSHOT' ? 'diagnostic' : 'test_step',
      provider: result.provider,
      sourceType: result.evidenceType,
      summary: `${spec.id}: ${result.ok ? 'OK' : result.errorCode ?? 'ERROR'}`,
      detail: result.safeMessage ?? '',
    });

    return result;
  }

  /**
   * Executes a validated test plan ONLY after explicit user approval.
   * Stops immediately on cancel or binder death and never spoofs live evidence.
   */
  async runApprovedTestPlan(
    rawPlan: unknown,
    options: {
      planApproved: boolean;
      approvalGrant?: ConsentGrant | null;
      stepConsents?: Partial<Record<ConsentAction, ConsentGrant>>;
    },
  ): Promise<
    | { ok: true; report: CoordinatorTestPlanRunReport }
    | { ok: false; error: LocalExecutionError }
  > {
    const startedAtMs = this.now();
    const validation = validateTestPlan(rawPlan);
    if (!validation.ok) {
      return {
        ok: false,
        error: createLocalExecutionError(validation.code, {
          safeMessage: validation.safeMessage,
          timestampMs: startedAtMs,
        }),
      };
    }
    const plan = validation.plan;

    if (
      !options.planApproved ||
      !isConsentGrantValid(options.approvalGrant, 'APPROVE_TEST_PLAN', plan.targetPackage, startedAtMs)
    ) {
      return {
        ok: false,
        error: createLocalExecutionError('CONSENT_REQUIRED', {
          safeMessage: 'Explicit user approval is required before executing a test plan.',
          timestampMs: startedAtMs,
        }),
      };
    }

    const steps: LocalTestStepResult[] = [];
    let cancelled = false;

    for (const step of plan.steps) {
      const stepStart = this.now();
      if (this.store.expireIfStale(stepStart) || this.store.getSnapshot().cancelRequested || cancelled) {
        cancelled = true;
        steps.push({
          stepId: step.stepId,
          targetPackage: plan.targetPackage,
          operationId: step.operationId,
          provider: 'ANDROID_PUBLIC_API',
          status: 'CANCELLED',
          startedAtMs: stepStart,
          endedAtMs: this.now(),
          evidenceRefs: [],
          redactedError: 'Execution cancelled before step started.',
          evidenceType: 'OBSERVED_DEVICE',
        });
        continue;
      }

      const stepConsent = step.requiredConsent ? options.stepConsents?.[step.requiredConsent] ?? null : null;
      const result = await this.executeOperation(
        {
          operationId: step.operationId,
          args: step.args,
          timeoutMs: step.timeoutMs,
        },
        { consent: stepConsent },
      );
      const stepEnd = this.now();
      const status: TestResultState = result.ok ? 'PASSED' : mapErrorCodeToTestStatus(result.errorCode);
      const ev = this.recordEvidence({
        kind: 'test_step',
        provider: result.provider,
        sourceType: result.evidenceType,
        summary: `Step ${step.stepId} (${step.operationId}): ${status}`,
        detail: result.safeMessage ?? '',
      });

      steps.push({
        stepId: step.stepId,
        targetPackage: plan.targetPackage,
        operationId: step.operationId,
        provider: result.provider,
        status,
        startedAtMs: stepStart,
        endedAtMs: stepEnd,
        evidenceRefs: [ev.id],
        redactedError: result.ok ? null : result.safeMessage ?? result.errorCode ?? 'Operation failed.',
        evidenceType: result.evidenceType,
      });

      if (result.errorCode === 'USER_CANCELLED') {
        cancelled = true;
      }
    }

    const endedAtMs = this.now();
    const report: CoordinatorTestPlanRunReport = {
      planId: plan.planId,
      targetPackage: plan.targetPackage,
      startedAtMs,
      endedAtMs,
      cancelled,
      passedCount: steps.filter((s) => s.status === 'PASSED').length,
      failedCount: steps.filter((s) => s.status === 'FAILED').length,
      blockedCount: steps.filter((s) => s.status === 'BLOCKED_PERMISSION').length,
      unsupportedCount: steps.filter((s) => s.status === 'UNSUPPORTED').length,
      timedOutCount: steps.filter((s) => s.status === 'TIMED_OUT').length,
      cancelledCount: steps.filter((s) => s.status === 'CANCELLED').length,
      inconclusiveCount: steps.filter((s) => s.status === 'INCONCLUSIVE').length,
      steps,
    };

    return { ok: true, report };
  }

  requestCancel(): void {
    this.store.requestCancel();
  }

  stopSession(reason = 'Stopped by user'): void {
    const state = this.store.getSnapshot().session?.state;
    if (!state || state === 'IDLE' || state === 'COMPLETED' || state === 'FAILED') {
      return;
    }
    this.store.requestCancel();
    this.store.transitionTo('STOPPING', {
      label: 'Stopping session',
      detail: reason,
      evidenceType: 'OBSERVED_DEVICE',
    });
    this.store.transitionTo('COMPLETED', {
      label: 'Session completed',
      detail: reason,
      evidenceType: 'OBSERVED_DEVICE',
    });
  }

  exportSessionEvidence(maxItems?: number): LocalEvidenceExportBundle {
    return buildBoundedEvidenceExport(this.evidence, {
      maxItems,
      exportedAtMs: this.now(),
    });
  }
}

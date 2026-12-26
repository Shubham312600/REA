/**
 * Least-privilege Capability Resolver for the REA Local Android Execution Engine.
 *
 * Security invariants:
 * - Always selects the least-privileged usable provider for a capability.
 * - Never silently escalates from STANDARD to SHIZUKU_ADB or from SHIZUKU_ADB to SHIZUKU_ROOT.
 * - Never reports a capability as AVAILABLE merely because Shizuku is installed.
 * - Validates every provider descriptor at runtime; malformed payloads fail closed.
 * - Reports browser-only / bridge-absent environments honestly with UNAVAILABLE evidence.
 */

import {
  CAPABILITY_IDS,
  isCapabilityUsable,
  isValidAndroidPackageName,
  validateCapabilityDescriptor,
  type CapabilityDescriptor,
  type ExecutionEvidenceType,
  type ExecutionMode,
  type ExecutionProviderId,
  type LocalCapabilityId,
} from './executionContracts';
import {
  createLocalExecutionError,
  type LocalExecutionReasonCode,
} from './executionErrorModel';
import {
  OPERATION_REGISTRY,
  REGISTERED_OPERATION_IDS,
  type LocalExecutionProvider,
  type RegisteredOperationId,
} from './providers/operationRegistry';

export interface CapabilityResolverInput {
  requestedMode: ExecutionMode;
  rootModeConfirmed?: boolean;
  highRiskEnabled?: boolean;
  androidSdk?: number | null;
  standardProvider?: LocalExecutionProvider | null;
  shizukuProvider?: LocalExecutionProvider | null;
  /** Live platform states observed by native plugins when available. */
  packageInstallerAvailable?: boolean | null;
  unknownSourcesAllowed?: boolean | null;
  accessibilityEnabled?: boolean | null;
  mediaProjectionGranted?: boolean | null;
  /** Target package presence check if known. */
  selectedTargetPackage?: string | null;
  nowIso?: string;
}

export interface ResolvedOperationCapability {
  operationId: RegisteredOperationId;
  capabilityId: LocalCapabilityId;
  selectedProvider: LocalExecutionProvider | null;
  selectedMode: ExecutionMode | null;
  descriptor: CapabilityDescriptor;
  /** Fallback explanation when the primary preferred path was unavailable. */
  notes: string[];
}

export interface CapabilityMatrixSnapshot {
  requestedMode: ExecutionMode;
  effectiveMode: ExecutionMode;
  androidSdk: number | null;
  checkedAt: string;
  capabilities: Record<LocalCapabilityId, CapabilityDescriptor>;
  operations: Record<RegisteredOperationId, ResolvedOperationCapability>;
}

export interface CapabilityMatrixSummary {
  total: number;
  available: number;
  availableWithLimits: number;
  requiresUserAction: number;
  unavailableOrBlocked: number;
  usableCapabilities: LocalCapabilityId[];
  actionRequiredCapabilities: LocalCapabilityId[];
}

function buildDescriptor(params: {
  id: LocalCapabilityId;
  provider: ExecutionProviderId;
  requiredMode: ExecutionMode;
  reasonCode: LocalExecutionReasonCode;
  androidSdk: number | null;
  nowIso: string;
  safeMessage?: string;
  evidenceType?: ExecutionEvidenceType;
}): CapabilityDescriptor {
  const err = createLocalExecutionError(params.reasonCode, {
    safeMessage: params.safeMessage,
    evidenceType: params.evidenceType,
  });
  return {
    id: params.id,
    state: err.state,
    provider: params.provider,
    requiredMode: params.requiredMode,
    reasonCode: err.code,
    safeMessage: err.safeMessage,
    requiresUserAction: err.requiresUserAction,
    lastCheckedAt: params.nowIso,
    androidSdk: params.androidSdk,
    evidenceType: params.evidenceType ?? err.evidenceType,
  };
}

function sanitizeDescriptor(
  raw: unknown,
  fallbackId: LocalCapabilityId,
  fallbackProvider: ExecutionProviderId,
  fallbackMode: ExecutionMode,
  androidSdk: number | null,
  nowIso: string,
): CapabilityDescriptor {
  const validation = validateCapabilityDescriptor(raw);
  if (validation.valid) {
    return raw as CapabilityDescriptor;
  }
  return buildDescriptor({
    id: fallbackId,
    provider: fallbackProvider,
    requiredMode: fallbackMode,
    reasonCode: 'INTERNAL_ERROR',
    androidSdk,
    nowIso,
    safeMessage: 'Native capability descriptor failed runtime validation and was blocked.',
    evidenceType: 'UNAVAILABLE',
  });
}

function isShizukuMode(mode: ExecutionMode): boolean {
  return mode === 'SHIZUKU_ADB' || mode === 'SHIZUKU_ROOT';
}

function applyPolicyGatesToShizukuDescriptor(
  descriptor: CapabilityDescriptor,
  operationId: RegisteredOperationId,
  input: CapabilityResolverInput,
  nowIso: string,
): CapabilityDescriptor {
  const spec = OPERATION_REGISTRY[operationId];

  // Never silently operate in root mode without explicit confirmation.
  if (
    descriptor.provider === 'SHIZUKU_ROOT' &&
    isCapabilityUsable(descriptor.state) &&
    !input.rootModeConfirmed
  ) {
    return buildDescriptor({
      id: spec.capabilityId,
      provider: 'SHIZUKU_ROOT',
      requiredMode: 'SHIZUKU_ROOT',
      reasonCode: 'ROOT_MODE_CONFIRMATION_REQUIRED',
      androidSdk: descriptor.androidSdk,
      nowIso,
      evidenceType: descriptor.evidenceType,
    });
  }

  // Keep high-risk operations (e.g. CLEAR_DATA) disabled unless explicitly enabled.
  if (spec.disabledByDefault && !input.highRiskEnabled) {
    return buildDescriptor({
      id: spec.capabilityId,
      provider: descriptor.provider,
      requiredMode: descriptor.requiredMode,
      reasonCode: 'HIGH_RISK_OPERATION_DISABLED',
      androidSdk: descriptor.androidSdk,
      nowIso,
      evidenceType: descriptor.evidenceType,
    });
  }

  // When a user explicitly opted into high-risk ops and the probe only blocked on disabledByDefault,
  // re-report as requiring strong confirmation rather than silently claiming unrestricted availability.
  if (
    spec.disabledByDefault &&
    input.highRiskEnabled &&
    descriptor.reasonCode === 'HIGH_RISK_OPERATION_DISABLED'
  ) {
    return buildDescriptor({
      id: spec.capabilityId,
      provider: descriptor.provider,
      requiredMode: descriptor.requiredMode,
      reasonCode: 'CONSENT_REQUIRED',
      androidSdk: descriptor.androidSdk,
      nowIso,
      safeMessage:
        'High-risk clear-data is enabled for this session. Strong confirmation is required before each execution.',
      evidenceType: descriptor.evidenceType,
    });
  }

  return descriptor;
}

/**
 * Resolves the least-privileged provider for a single registered operation.
 * Never silently escalates privileges.
 */
export async function resolveOperationProvider(
  operationId: RegisteredOperationId,
  input: CapabilityResolverInput,
): Promise<ResolvedOperationCapability> {
  const spec = OPERATION_REGISTRY[operationId];
  const androidSdk = input.androidSdk ?? null;
  const nowIso = input.nowIso ?? new Date().toISOString();
  const notes: string[] = [];

  // 1) Try Standard Android provider first whenever the operation supports STANDARD mode.
  //    This guarantees least-privilege even if Shizuku ADB or Root is authorized.
  if (spec.minMode === 'STANDARD') {
    if (input.standardProvider) {
      let raw: unknown;
      try {
        raw = await input.standardProvider.probeCapability(operationId, androidSdk);
      } catch {
        raw = null;
      }
      const stdDesc = sanitizeDescriptor(
        raw,
        spec.capabilityId,
        operationId === 'PACKAGE_INSTALL_STATUS' ? 'PACKAGE_INSTALLER' : 'ANDROID_PUBLIC_API',
        'STANDARD',
        androidSdk,
        nowIso,
      );
      if (isCapabilityUsable(stdDesc.state)) {
        if (isShizukuMode(input.requestedMode)) {
          notes.push('Selected Standard Android APIs (least-privilege) instead of Shizuku.');
        }
        return {
          operationId,
          capabilityId: spec.capabilityId,
          selectedProvider: input.standardProvider,
          selectedMode: 'STANDARD',
          descriptor: stdDesc,
          notes,
        };
      }
      // Do not silently escalate a failed STANDARD operation to Shizuku.
      return {
        operationId,
        capabilityId: spec.capabilityId,
        selectedProvider: null,
        selectedMode: null,
        descriptor: stdDesc,
        notes,
      };
    }

    return {
      operationId,
      capabilityId: spec.capabilityId,
      selectedProvider: null,
      selectedMode: null,
      descriptor: buildDescriptor({
        id: spec.capabilityId,
        provider: operationId === 'PACKAGE_INSTALL_STATUS' ? 'PACKAGE_INSTALLER' : 'ANDROID_PUBLIC_API',
        requiredMode: 'STANDARD',
        reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
        androidSdk,
        nowIso,
        evidenceType: 'UNAVAILABLE',
      }),
      notes,
    };
  }

  // 2) Privileged operation: requires explicit Shizuku mode request.
  if (!isShizukuMode(input.requestedMode)) {
    return {
      operationId,
      capabilityId: spec.capabilityId,
      selectedProvider: null,
      selectedMode: null,
      descriptor: buildDescriptor({
        id: spec.capabilityId,
        provider: 'SHIZUKU_ADB',
        requiredMode: spec.minMode,
        reasonCode: 'OPERATION_NOT_SUPPORTED_FOR_MODE',
        androidSdk,
        nowIso,
        evidenceType: input.standardProvider ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
      }),
      notes: ['Requires optional Shizuku ADB or confirmed Shizuku Root mode.'],
    };
  }

  if (!input.shizukuProvider) {
    return {
      operationId,
      capabilityId: spec.capabilityId,
      selectedProvider: null,
      selectedMode: null,
      descriptor: buildDescriptor({
        id: spec.capabilityId,
        provider: input.requestedMode === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
        requiredMode: spec.minMode,
        reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
        androidSdk,
        nowIso,
        evidenceType: 'UNAVAILABLE',
      }),
      notes,
    };
  }

  let rawShizuku: unknown;
  try {
    rawShizuku = await input.shizukuProvider.probeCapability(operationId, androidSdk);
  } catch {
    rawShizuku = null;
  }

  const checked = sanitizeDescriptor(
    rawShizuku,
    spec.capabilityId,
    input.requestedMode === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
    spec.minMode,
    androidSdk,
    nowIso,
  );

  // Never allow silently jumping to SHIZUKU_ROOT when the user asked for SHIZUKU_ADB
  // without explicit root confirmation.
  const gated = applyPolicyGatesToShizukuDescriptor(checked, operationId, input, nowIso);
  if (
    gated.provider === 'SHIZUKU_ROOT' &&
    input.requestedMode === 'SHIZUKU_ADB' &&
    !input.rootModeConfirmed &&
    gated.reasonCode !== 'ROOT_MODE_CONFIRMATION_REQUIRED'
  ) {
    return {
      operationId,
      capabilityId: spec.capabilityId,
      selectedProvider: null,
      selectedMode: null,
      descriptor: buildDescriptor({
        id: spec.capabilityId,
        provider: 'SHIZUKU_ROOT',
        requiredMode: 'SHIZUKU_ROOT',
        reasonCode: 'ROOT_MODE_CONFIRMATION_REQUIRED',
        androidSdk: gated.androidSdk,
        nowIso,
        evidenceType: gated.evidenceType,
      }),
      notes: ['Blocked silent escalation from ADB mode to Root UID 0.'],
    };
  }

  const usable = isCapabilityUsable(gated.state);
  const selectedMode: ExecutionMode | null = usable
    ? gated.provider === 'SHIZUKU_ROOT'
      ? 'SHIZUKU_ROOT'
      : 'SHIZUKU_ADB'
    : null;

  return {
    operationId,
    capabilityId: spec.capabilityId,
    selectedProvider: usable ? input.shizukuProvider : null,
    selectedMode,
    descriptor: gated,
    notes,
  };
}

function resolveInstallCapability(
  id: 'APK_INSTALL_SINGLE' | 'APK_INSTALL_SPLIT',
  input: CapabilityResolverInput,
  nowIso: string,
): CapabilityDescriptor {
  const androidSdk = input.androidSdk ?? null;
  const hasNative = Boolean(input.standardProvider) || input.packageInstallerAvailable === true;

  if (!hasNative && input.packageInstallerAvailable !== false) {
    return buildDescriptor({
      id,
      provider: 'PACKAGE_INSTALLER',
      requiredMode: 'STANDARD',
      reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
      androidSdk,
      nowIso,
      evidenceType: 'UNAVAILABLE',
    });
  }
  if (input.packageInstallerAvailable === false) {
    return buildDescriptor({
      id,
      provider: 'PACKAGE_INSTALLER',
      requiredMode: 'STANDARD',
      reasonCode: 'INSTALLER_UNAVAILABLE',
      androidSdk,
      nowIso,
      evidenceType: 'OBSERVED_DEVICE',
    });
  }
  if (input.unknownSourcesAllowed === false) {
    return buildDescriptor({
      id,
      provider: 'PACKAGE_INSTALLER',
      requiredMode: 'STANDARD',
      reasonCode: 'UNKNOWN_SOURCES_PERMISSION_REQUIRED',
      androidSdk,
      nowIso,
      evidenceType: 'OBSERVED_DEVICE',
    });
  }
  if (id === 'APK_INSTALL_SPLIT') {
    return buildDescriptor({
      id,
      provider: 'PACKAGE_INSTALLER',
      requiredMode: 'STANDARD',
      reasonCode: 'OK_WITH_LIMITS',
      androidSdk,
      nowIso,
      safeMessage:
        'Coherent APK split sets are supported through PackageInstaller; mismatched splits and unsupported archives are rejected.',
      evidenceType: 'OBSERVED_DEVICE',
    });
  }
  return buildDescriptor({
    id,
    provider: 'PACKAGE_INSTALLER',
    requiredMode: 'STANDARD',
    reasonCode: 'OK',
    androidSdk,
    nowIso,
    safeMessage: 'Single APK install uses Android PackageInstaller with user confirmation.',
    evidenceType: 'OBSERVED_DEVICE',
  });
}

function resolveAccessibilityCapability(
  input: CapabilityResolverInput,
  nowIso: string,
): CapabilityDescriptor {
  const androidSdk = input.androidSdk ?? null;
  if (input.accessibilityEnabled === true) {
    if (input.selectedTargetPackage && !isValidAndroidPackageName(input.selectedTargetPackage)) {
      return buildDescriptor({
        id: 'ACCESSIBILITY_AUTOMATION',
        provider: 'ACCESSIBILITY_SERVICE',
        requiredMode: 'STANDARD',
        reasonCode: 'INVALID_PACKAGE_NAME',
        androidSdk,
        nowIso,
        evidenceType: 'OBSERVED_DEVICE',
      });
    }
    return buildDescriptor({
      id: 'ACCESSIBILITY_AUTOMATION',
      provider: 'ACCESSIBILITY_SERVICE',
      requiredMode: 'STANDARD',
      reasonCode: 'OK_WITH_LIMITS',
      androidSdk,
      nowIso,
      safeMessage: 'Accessibility automation is enabled and scoped strictly to the selected target app.',
      evidenceType: 'OBSERVED_DEVICE',
    });
  }
  if (input.accessibilityEnabled === false) {
    return buildDescriptor({
      id: 'ACCESSIBILITY_AUTOMATION',
      provider: 'ACCESSIBILITY_SERVICE',
      requiredMode: 'STANDARD',
      reasonCode: 'ACCESSIBILITY_NOT_ENABLED',
      androidSdk,
      nowIso,
      evidenceType: 'OBSERVED_DEVICE',
    });
  }
  return buildDescriptor({
    id: 'ACCESSIBILITY_AUTOMATION',
    provider: 'ACCESSIBILITY_SERVICE',
    requiredMode: 'STANDARD',
    reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
    androidSdk,
    nowIso,
    evidenceType: 'UNAVAILABLE',
  });
}

function resolveScreenCaptureCapability(
  input: CapabilityResolverInput,
  nowIso: string,
): CapabilityDescriptor {
  const androidSdk = input.androidSdk ?? null;
  if (input.mediaProjectionGranted === true) {
    return buildDescriptor({
      id: 'SCREEN_CAPTURE',
      provider: 'MEDIA_PROJECTION',
      requiredMode: 'STANDARD',
      reasonCode: 'OK_WITH_LIMITS',
      androidSdk,
      nowIso,
      safeMessage: 'MediaProjection screen observation is active with adaptive frame-rate limits.',
      evidenceType: 'OBSERVED_DEVICE',
    });
  }
  if (input.mediaProjectionGranted === false) {
    return buildDescriptor({
      id: 'SCREEN_CAPTURE',
      provider: 'MEDIA_PROJECTION',
      requiredMode: 'STANDARD',
      reasonCode: 'MEDIA_PROJECTION_REQUIRED',
      androidSdk,
      nowIso,
      evidenceType: 'OBSERVED_DEVICE',
    });
  }
  return buildDescriptor({
    id: 'SCREEN_CAPTURE',
    provider: 'MEDIA_PROJECTION',
    requiredMode: 'STANDARD',
    reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
    androidSdk,
    nowIso,
    evidenceType: 'UNAVAILABLE',
  });
}

function deriveShizukuInfraDescriptor(
  id: 'SHIZUKU_BINDER' | 'SHIZUKU_AUTH',
  probe: CapabilityDescriptor | null,
  input: CapabilityResolverInput,
  nowIso: string,
): CapabilityDescriptor {
  const androidSdk = input.androidSdk ?? null;
  if (!input.shizukuProvider || !probe) {
    return buildDescriptor({
      id,
      provider: 'SHIZUKU_ADB',
      requiredMode: 'SHIZUKU_ADB',
      reasonCode: input.shizukuProvider ? 'SHIZUKU_NOT_RUNNING' : 'NATIVE_BRIDGE_UNAVAILABLE',
      androidSdk,
      nowIso,
      evidenceType: input.shizukuProvider ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
    });
  }

  const infraBlockers = new Set<LocalExecutionReasonCode>([
    'NATIVE_BRIDGE_UNAVAILABLE',
    'SHIZUKU_NOT_INSTALLED',
    'SHIZUKU_NOT_RUNNING',
    'SHIZUKU_BINDER_DEAD',
    'SHIZUKU_UID_UNKNOWN',
  ]);
  if (id === 'SHIZUKU_BINDER') {
    if (infraBlockers.has(probe.reasonCode as LocalExecutionReasonCode)) {
      return buildDescriptor({
        id,
        provider: probe.provider,
        requiredMode: 'SHIZUKU_ADB',
        reasonCode: probe.reasonCode as LocalExecutionReasonCode,
        androidSdk: probe.androidSdk,
        nowIso,
        evidenceType: probe.evidenceType,
      });
    }
    return buildDescriptor({
      id,
      provider: probe.provider,
      requiredMode: probe.provider === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
      reasonCode: 'OK',
      androidSdk: probe.androidSdk,
      nowIso,
      safeMessage:
        probe.provider === 'SHIZUKU_ROOT'
          ? 'Shizuku Binder is alive with root UID 0.'
          : 'Shizuku Binder is alive with ADB shell UID 2000.',
      evidenceType: probe.evidenceType,
    });
  }

  // SHIZUKU_AUTH
  if (
    infraBlockers.has(probe.reasonCode as LocalExecutionReasonCode) ||
    probe.reasonCode === 'SHIZUKU_AUTH_REQUIRED'
  ) {
    return buildDescriptor({
      id,
      provider: probe.provider,
      requiredMode: 'SHIZUKU_ADB',
      reasonCode: probe.reasonCode as LocalExecutionReasonCode,
      androidSdk: probe.androidSdk,
      nowIso,
      evidenceType: probe.evidenceType,
    });
  }
  if (probe.provider === 'SHIZUKU_ROOT' && !input.rootModeConfirmed) {
    return buildDescriptor({
      id,
      provider: 'SHIZUKU_ROOT',
      requiredMode: 'SHIZUKU_ROOT',
      reasonCode: 'ROOT_MODE_CONFIRMATION_REQUIRED',
      androidSdk: probe.androidSdk,
      nowIso,
      evidenceType: probe.evidenceType,
    });
  }
  return buildDescriptor({
    id,
    provider: probe.provider,
    requiredMode: probe.provider === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
    reasonCode: 'OK',
    androidSdk: probe.androidSdk,
    nowIso,
    safeMessage:
      probe.provider === 'SHIZUKU_ROOT'
        ? 'Shizuku root backend is authorized and confirmed by user.'
        : 'Shizuku ADB backend is authorized.',
    evidenceType: probe.evidenceType,
  });
}

/**
 * Evaluates the honest effective mode from a resolved capability matrix.
 * Never claims SHIZUKU_ROOT without confirmed UID 0 auth, or SHIZUKU_ADB without running+authorized binder.
 */
export function explainEffectiveMode(
  capabilities: Record<LocalCapabilityId, CapabilityDescriptor>,
  requestedMode: ExecutionMode,
): ExecutionMode {
  const binder = capabilities.SHIZUKU_BINDER;
  const auth = capabilities.SHIZUKU_AUTH;
  if (
    isShizukuMode(requestedMode) &&
    isCapabilityUsable(binder.state) &&
    isCapabilityUsable(auth.state)
  ) {
    if (auth.provider === 'SHIZUKU_ROOT') {
      return 'SHIZUKU_ROOT';
    }
    return 'SHIZUKU_ADB';
  }
  return 'STANDARD';
}

/** Resolves all 8 allowlisted operations and all 16 capability descriptors into one snapshot. */
export async function resolveCapabilityMatrix(
  input: CapabilityResolverInput,
): Promise<CapabilityMatrixSnapshot> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const androidSdk = input.androidSdk ?? null;
  const operations = {} as Record<RegisteredOperationId, ResolvedOperationCapability>;

  for (const opId of REGISTERED_OPERATION_IDS) {
    operations[opId] = await resolveOperationProvider(opId, { ...input, nowIso });
  }

  let shizukuInfraProbe: CapabilityDescriptor | null = null;
  if (input.shizukuProvider) {
    try {
      const raw = await input.shizukuProvider.probeCapability('PACKAGE_FORCE_STOP_SELECTED', androidSdk);
      shizukuInfraProbe = sanitizeDescriptor(
        raw,
        'PACKAGE_FORCE_STOP',
        input.requestedMode === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
        'SHIZUKU_ADB',
        androidSdk,
        nowIso,
      );
    } catch {
      shizukuInfraProbe = null;
    }
  }

  const shizukuBinder = deriveShizukuInfraDescriptor('SHIZUKU_BINDER', shizukuInfraProbe, input, nowIso);
  const shizukuAuth = deriveShizukuInfraDescriptor('SHIZUKU_AUTH', shizukuInfraProbe, input, nowIso);

  const packageListBroad: CapabilityDescriptor =
    isShizukuMode(input.requestedMode) &&
    isCapabilityUsable(shizukuBinder.state) &&
    isCapabilityUsable(shizukuAuth.state)
      ? buildDescriptor({
          id: 'PACKAGE_LIST_BROAD',
          provider: shizukuAuth.provider,
          requiredMode: shizukuAuth.provider === 'SHIZUKU_ROOT' ? 'SHIZUKU_ROOT' : 'SHIZUKU_ADB',
          reasonCode: 'OK_WITH_LIMITS',
          androidSdk: shizukuAuth.androidSdk,
          nowIso,
          safeMessage: 'Broader package inspection may be available via Shizuku subject to Android OS limits.',
          evidenceType: shizukuAuth.evidenceType,
        })
      : buildDescriptor({
          id: 'PACKAGE_LIST_BROAD',
          provider: 'SHIZUKU_ADB',
          requiredMode: 'SHIZUKU_ADB',
          reasonCode: isShizukuMode(input.requestedMode)
            ? (shizukuAuth.reasonCode as LocalExecutionReasonCode)
            : 'PACKAGE_VISIBILITY_LIMITED',
          androidSdk,
          nowIso,
          evidenceType: input.shizukuProvider || input.standardProvider ? 'OBSERVED_DEVICE' : 'UNAVAILABLE',
        });

  const appLaunchExported: CapabilityDescriptor = input.standardProvider
    ? buildDescriptor({
        id: 'APP_LAUNCH_EXPORTED',
        provider: 'ANDROID_PUBLIC_API',
        requiredMode: 'STANDARD',
        reasonCode: 'OK',
        androidSdk,
        nowIso,
        safeMessage: 'Exported launcher activities can be started through standard Android intents.',
        evidenceType: 'OBSERVED_DEVICE',
      })
    : buildDescriptor({
        id: 'APP_LAUNCH_EXPORTED',
        provider: 'ANDROID_PUBLIC_API',
        requiredMode: 'STANDARD',
        reasonCode: 'NATIVE_BRIDGE_UNAVAILABLE',
        androidSdk,
        nowIso,
        evidenceType: 'UNAVAILABLE',
      });

  const capabilities: Record<LocalCapabilityId, CapabilityDescriptor> = {
    APK_INSTALL_SINGLE: resolveInstallCapability('APK_INSTALL_SINGLE', input, nowIso),
    APK_INSTALL_SPLIT: resolveInstallCapability('APK_INSTALL_SPLIT', input, nowIso),
    APP_LAUNCH_EXPORTED: appLaunchExported,
    PACKAGE_LIST_LAUNCHER: operations.PACKAGE_LIST_LAUNCHER_VISIBLE.descriptor,
    PACKAGE_LIST_BROAD: packageListBroad,
    PACKAGE_DETAILS_READ: operations.PACKAGE_GET_DETAILS.descriptor,
    PACKAGE_INSTALL_STATUS: operations.PACKAGE_INSTALL_STATUS.descriptor,
    PACKAGE_FORCE_STOP: operations.PACKAGE_FORCE_STOP_SELECTED.descriptor,
    PACKAGE_CLEAR_DATA: operations.PACKAGE_CLEAR_DATA_SELECTED.descriptor,
    ACCESSIBILITY_AUTOMATION: resolveAccessibilityCapability(input, nowIso),
    SCREEN_CAPTURE: resolveScreenCaptureCapability(input, nowIso),
    LOGCAT_READ_BOUNDED: operations.LOGCAT_READ_BOUNDED.descriptor,
    DEVICE_COMPONENT_STATE_READ: operations.DEVICE_COMPONENT_STATE_READ.descriptor,
    DEVICE_RESOURCE_SNAPSHOT: operations.DEVICE_RESOURCE_SNAPSHOT.descriptor,
    SHIZUKU_BINDER: shizukuBinder,
    SHIZUKU_AUTH: shizukuAuth,
  };

  return {
    requestedMode: input.requestedMode,
    effectiveMode: explainEffectiveMode(capabilities, input.requestedMode),
    androidSdk,
    checkedAt: nowIso,
    capabilities,
    operations,
  };
}

export function summarizeCapabilityMatrix(snapshot: CapabilityMatrixSnapshot): CapabilityMatrixSummary {
  let available = 0;
  let availableWithLimits = 0;
  let requiresUserAction = 0;
  let unavailableOrBlocked = 0;
  const usableCapabilities: LocalCapabilityId[] = [];
  const actionRequiredCapabilities: LocalCapabilityId[] = [];

  for (const id of CAPABILITY_IDS) {
    const desc = snapshot.capabilities[id];
    if (desc.state === 'AVAILABLE') {
      available += 1;
      usableCapabilities.push(id);
    } else if (desc.state === 'AVAILABLE_WITH_LIMITS') {
      availableWithLimits += 1;
      usableCapabilities.push(id);
    } else {
      unavailableOrBlocked += 1;
    }
    if (desc.requiresUserAction) {
      requiresUserAction += 1;
      actionRequiredCapabilities.push(id);
    }
  }

  return {
    total: CAPABILITY_IDS.length,
    available,
    availableWithLimits,
    requiresUserAction,
    unavailableOrBlocked,
    usableCapabilities,
    actionRequiredCapabilities,
  };
}

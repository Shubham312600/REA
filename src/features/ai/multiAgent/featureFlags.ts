export const WORKFORCE_FEATURE_FLAG_KEYS = [
  'workforce_v2_enabled',
  'repo_intel_enabled',
  'task_swarms_enabled',
  'isolated_workspaces_enabled',
  'war_room_live_enabled',
  'mission_mode_enabled',
] as const;

export type WorkforceFeatureFlagKey = (typeof WORKFORCE_FEATURE_FLAG_KEYS)[number];

export type WorkforceFeatureFlagMap = Record<WorkforceFeatureFlagKey, boolean>;

export const WORKFORCE_FEATURE_FLAG_ENV_VARS: Record<WorkforceFeatureFlagKey, string> = {
  workforce_v2_enabled: 'REA_FF_WORKFORCE_V2',
  repo_intel_enabled: 'REA_FF_REPO_INTEL',
  task_swarms_enabled: 'REA_FF_TASK_SWARMS',
  isolated_workspaces_enabled: 'REA_FF_ISOLATED_WORKSPACES',
  war_room_live_enabled: 'REA_FF_WAR_ROOM_LIVE',
  mission_mode_enabled: 'REA_FF_MISSION_MODE',
};

/**
 * Flags that require parent flags to be enabled before they take effect.
 * Keeping dependencies explicit ensures UI and diagnostics report truthful state
 * instead of showing a child capability as active when its foundation is disabled.
 */
export const WORKFORCE_FEATURE_FLAG_DEPENDENCIES: Record<
  WorkforceFeatureFlagKey,
  readonly WorkforceFeatureFlagKey[]
> = {
  workforce_v2_enabled: [],
  repo_intel_enabled: ['workforce_v2_enabled'],
  task_swarms_enabled: ['workforce_v2_enabled'],
  isolated_workspaces_enabled: ['workforce_v2_enabled'],
  war_room_live_enabled: ['workforce_v2_enabled'],
  mission_mode_enabled: ['workforce_v2_enabled', 'task_swarms_enabled'],
};

export interface EffectiveWorkforceFlags {
  raw: WorkforceFeatureFlagMap;
  effective: WorkforceFeatureFlagMap;
  disabledReasons: Partial<Record<WorkforceFeatureFlagKey, string>>;
}

export const DEFAULT_WORKFORCE_FEATURE_FLAGS: WorkforceFeatureFlagMap = {
  workforce_v2_enabled: false,
  repo_intel_enabled: false,
  task_swarms_enabled: false,
  isolated_workspaces_enabled: false,
  war_room_live_enabled: false,
  mission_mode_enabled: false,
};

function parseBooleanFlag(rawValue: string | undefined): boolean | undefined {
  if (typeof rawValue !== 'string') return undefined;
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'on' || normalized === 'yes') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'no') {
    return false;
  }
  return undefined;
}

export function resolveEffectiveWorkforceFlags(
  rawOverrides?: Partial<WorkforceFeatureFlagMap>,
): EffectiveWorkforceFlags {
  const raw: WorkforceFeatureFlagMap = {
    ...DEFAULT_WORKFORCE_FEATURE_FLAGS,
    ...(rawOverrides ?? {}),
  };

  const effective: WorkforceFeatureFlagMap = { ...DEFAULT_WORKFORCE_FEATURE_FLAGS };
  const disabledReasons: Partial<Record<WorkforceFeatureFlagKey, string>> = {};

  const resolveKey = (key: WorkforceFeatureFlagKey, visiting = new Set<WorkforceFeatureFlagKey>()): boolean => {
    if (visiting.has(key)) {
      effective[key] = false;
      disabledReasons[key] = 'Cyclic feature-flag dependency detected.';
      return false;
    }
    if (!raw[key]) {
      effective[key] = false;
      return false;
    }
    visiting.add(key);
    const deps = WORKFORCE_FEATURE_FLAG_DEPENDENCIES[key];
    for (const dep of deps) {
      if (!resolveKey(dep, visiting)) {
        effective[key] = false;
        disabledReasons[key] = `Requires "${dep}" to be enabled.`;
        visiting.delete(key);
        return false;
      }
    }
    visiting.delete(key);
    effective[key] = true;
    return true;
  };

  for (const key of WORKFORCE_FEATURE_FLAG_KEYS) {
    resolveKey(key);
  }

  return { raw, effective, disabledReasons };
}

export function readWorkforceFeatureFlagsFromEnv(
  env?: Readonly<Record<string, string | undefined>>,
): EffectiveWorkforceFlags {
  const source = env ?? {};
  const overrides: Partial<WorkforceFeatureFlagMap> = {};
  for (const key of WORKFORCE_FEATURE_FLAG_KEYS) {
    const envName = WORKFORCE_FEATURE_FLAG_ENV_VARS[key];
    const parsed = parseBooleanFlag(source[envName]);
    if (parsed !== undefined) {
      overrides[key] = parsed;
    }
  }
  return resolveEffectiveWorkforceFlags(overrides);
}

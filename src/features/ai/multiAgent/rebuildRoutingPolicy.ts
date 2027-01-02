export type RebuildExecutionMode = 'local_pure_jvm' | 'codespace';

export interface RebuildEditFlags {
  hasOverlayOrEdits?: boolean;
  hasSmaliEdits?: boolean;
  hasResourceEdits?: boolean;
  hasManifestEdits?: boolean;
}

export interface RebuildRouteInput extends RebuildEditFlags {
  explicitMode?: RebuildExecutionMode | null;
  localDexAndSignReady?: boolean;
  localAapt2Ready?: boolean;
  isAndroidNative?: boolean;
}

export interface RebuildRouteDecision {
  executionMode: RebuildExecutionMode;
  reason: string;
  requiresAapt2: boolean;
  fallbackAllowed: boolean;
  blocker?: string;
}

export type PlannedStageStatus = 'required' | 'skipped';

export interface PlannedRebuildStage {
  stage: string;
  status: PlannedStageStatus;
  reason: string;
}

export interface RebuildStagePlan {
  executionMode: RebuildExecutionMode;
  stages: PlannedRebuildStage[];
  requiredStages: string[];
  skippedStages: Array<{ stage: string; reason: string }>;
}

const NO_EDITS_EXPLICIT_RE =
  /\b(no\s+(?:code\s+|working[- ]copy\s+|apk\s+)?edits?|without\s+(?:making\s+)?(?:any\s+)?edits?|no\s+changes?|unchanged|as[- ]is|re[- ]?sign\s+only|verify\s+only)\b/i;

const EDIT_ACTION_VERB_RE =
  /\b(edit|edits|edited|editing|modify|modifies|modified|modifying|patch|patches|patched|patching|change|changes|changed|changing|update|updates|updated|updating|replace|replaces|replaced|replacing|add|adds|added|adding|remove|removes|removed|removing|fix|fixes|fixed|fixing|rename|renames|renamed|renaming|inject|injects|injected|apply|applies|applied)\b/i;

const MANIFEST_TARGET_RE =
  /\b(AndroidManifest\.xml|manifest(?:\.xml)?|uses-permission|android:debuggable|android:exported|minSdkVersion|targetSdkVersion|versionCode|versionName|intent-filter|deep\s*link)\b/i;

const RESOURCE_TARGET_RE =
  /\b(res\/|resources\.arsc|strings\.xml|colors\.xml|styles\.xml|themes\.xml|attrs\.xml|bools\.xml|dimens\.xml|arrays\.xml|layout\/|values\/|drawable\/|mipmap\/|app_name|app\s+name|resource(?:s)?|\.xml\b|xml\s+(?:file|layout|value|edit|change)|theme\s+color)\b/i;

const SMALI_TARGET_RE =
  /\b(smali|\.dex\b|classes\d*\.dex|baksmali|bytecode|method\s+body|opcode|register\s+patch)\b/i;

const OVERLAY_PHRASE_RE =
  /\b(apply[-_\s]+edits|working[- ]copy\s+(?:edit|edits|revision|overlay|patch)|overlay\s+(?:edit|edits|patch|files?)|patched\s+(?:apk|file|files)|with\s+(?:my|the|applied)\s+(?:edit|edits|changes|patch|patches))\b/i;

/**
 * Pure deterministic inference of APK edit flags from a user/task request string.
 * Generic "compile, sign, and verify the APK" requests without edit intent
 * return all-false so APPLY_EDITS, REBUILD_RESOURCES, and ASSEMBLE_DEX are skipped.
 */
export function inferEditFlagsFromRequestText(text: string): RebuildEditFlags {
  const normalized = typeof text === 'string' ? text.trim() : '';
  if (!normalized) {
    return {
      hasOverlayOrEdits: false,
      hasSmaliEdits: false,
      hasResourceEdits: false,
      hasManifestEdits: false,
    };
  }

  // Strip negated "no edits" phrases before checking positive edit verbs.
  const stripped = normalized.replace(new RegExp(NO_EDITS_EXPLICIT_RE.source, 'gi'), ' ');
  const hasExplicitNoEdits = NO_EDITS_EXPLICIT_RE.test(normalized);
  const hasEditVerb = EDIT_ACTION_VERB_RE.test(stripped);

  const mentionsManifest = MANIFEST_TARGET_RE.test(stripped);
  const mentionsResource = RESOURCE_TARGET_RE.test(stripped);
  const mentionsSmali = SMALI_TARGET_RE.test(stripped);
  const mentionsOverlay = OVERLAY_PHRASE_RE.test(stripped);

  // If the user explicitly asked for no edits and did not name a specific edit target + action, keep all false.
  const hasManifestEdits = mentionsManifest && hasEditVerb;
  const hasResourceEdits = mentionsResource && hasEditVerb;
  const hasSmaliEdits = mentionsSmali && (hasEditVerb || /smali[- ]only/i.test(stripped));

  // Treat "Smali-only" phrases (e.g. "rebuild for a Smali-only edit") as strictly Smali without resource/manifest edits.
  const smaliOnly = /\bsmali[- ]only\b/i.test(stripped);
  const effectiveResourceEdits = smaliOnly && !/xml|res\/|resources\.arsc|strings\.xml|layout\//i.test(stripped)
    ? false
    : hasResourceEdits;
  const effectiveManifestEdits = smaliOnly && !/AndroidManifest\.xml/i.test(stripped)
    ? false
    : hasManifestEdits;

  const hasOverlayOrEdits =
    !hasExplicitNoEdits
      ? Boolean(hasSmaliEdits || effectiveResourceEdits || effectiveManifestEdits || mentionsOverlay)
      : Boolean(hasSmaliEdits || effectiveResourceEdits || effectiveManifestEdits);

  return {
    hasOverlayOrEdits,
    hasSmaliEdits,
    hasResourceEdits: effectiveResourceEdits,
    hasManifestEdits: effectiveManifestEdits,
  };
}

/**
 * Single deterministic routing policy shared by Chat AI, Lead AI, Developer AI,
 * and the Team AI orchestrator. Worker health probes never override the chosen mode.
 */
export function resolveRebuildRoute(input: RebuildRouteInput): RebuildRouteDecision {
  const requiresAapt2 = Boolean(input.hasResourceEdits || input.hasManifestEdits);
  const isAndroid = input.isAndroidNative === true;
  const localAapt2Ready = input.localAapt2Ready === true;
  const localDexAndSignReady = input.localDexAndSignReady === true;

  if (input.explicitMode === 'local_pure_jvm') {
    if (requiresAapt2 && !localAapt2Ready) {
      return {
        executionMode: 'local_pure_jvm',
        requiresAapt2: true,
        fallbackAllowed: true,
        blocker:
          'LOCAL_AAPT2_NOT_READY: Resource or manifest edits require AAPT2 (librea_aapt2.so), which is not verified ready on this device. Switch to the Codespace rebuild worker or complete local AAPT2 provisioning.',
        reason:
          'Explicit local_pure_jvm mode was requested, but resource/manifest edits require AAPT2 which is not verified ready.',
      };
    }
    if (input.isAndroidNative === false) {
      return {
        executionMode: 'local_pure_jvm',
        requiresAapt2,
        fallbackAllowed: true,
        blocker:
          'LOCAL_RUNTIME_UNAVAILABLE: On-device pure-JVM build tools are only available inside the Android app runtime. Use the Codespace rebuild worker instead.',
        reason: 'Explicit local_pure_jvm mode was requested outside the Android native runtime.',
      };
    }
    return {
      executionMode: 'local_pure_jvm',
      requiresAapt2,
      fallbackAllowed: !requiresAapt2,
      reason: requiresAapt2
        ? 'Explicit local_pure_jvm mode selected with verified local AAPT2 ready.'
        : 'Explicit local_pure_jvm mode selected for a non-resource rebuild.',
    };
  }

  if (input.explicitMode === 'codespace') {
    return {
      executionMode: 'codespace',
      requiresAapt2,
      fallbackAllowed: !requiresAapt2 && isAndroid && localDexAndSignReady,
      reason: 'Explicit codespace rebuild worker mode selected.',
    };
  }

  if (requiresAapt2) {
    if (isAndroid && localAapt2Ready) {
      return {
        executionMode: 'local_pure_jvm',
        requiresAapt2: true,
        fallbackAllowed: true,
        reason:
          'Resource/manifest edits routed to on-device build tools because librea_aapt2.so is verified ready.',
      };
    }
    return {
      executionMode: 'codespace',
      requiresAapt2: true,
      fallbackAllowed: false,
      reason:
        'Resource or manifest edits require AAPT2; routed to the Codespace rebuild worker because local librea_aapt2.so is not verified ready.',
    };
  }

  if (input.hasSmaliEdits && isAndroid && localDexAndSignReady) {
    return {
      executionMode: 'local_pure_jvm',
      requiresAapt2: false,
      fallbackAllowed: true,
      reason:
        'Smali-only edits routed to the on-device pure-JVM pipeline (dexAndSignReady === true on Android).',
    };
  }

  return {
    executionMode: 'codespace',
    requiresAapt2: false,
    fallbackAllowed: !requiresAapt2,
    reason:
      'Routed to the Codespace rebuild worker as the default host compiler (on-device fallback is permitted only on Android when AAPT2 is not required).',
  };
}

/**
 * Produces a deterministic stage plan for Codespace rebuild jobs so no-edit runs
 * never force APPLY_EDITS (which returns 400 EMPTY_EDITS), and resource/manifest
 * or Smali edits explicitly require REBUILD_RESOURCES / ASSEMBLE_DEX.
 */
export function planCodespaceRebuildStages(flags: RebuildEditFlags = {}): RebuildStagePlan {
  const hasResourceOrManifest = Boolean(flags.hasResourceEdits || flags.hasManifestEdits);
  const hasSmali = Boolean(flags.hasSmaliEdits);
  const hasAnyEdit = Boolean(flags.hasOverlayOrEdits || hasSmali || hasResourceOrManifest);

  const stages: PlannedRebuildStage[] = [
    {
      stage: 'DECODE_AND_STAGE',
      status: 'required',
      reason: 'Stage and decode the input APK inside the tenant workspace.',
    },
    hasAnyEdit
      ? {
          stage: 'APPLY_EDITS',
          status: 'required',
          reason: 'Apply requested overlay, Smali, resource, or manifest edits.',
        }
      : {
          stage: 'APPLY_EDITS',
          status: 'skipped',
          reason: 'SKIPPED_NO_EDITS: No overlay, Smali, resource, or manifest edits were requested.',
        },
    hasResourceOrManifest
      ? {
          stage: 'REBUILD_RESOURCES',
          status: 'required',
          reason: 'Recompile XML, resources, or AndroidManifest.xml with AAPT2.',
        }
      : {
          stage: 'REBUILD_RESOURCES',
          status: 'skipped',
          reason:
            'SKIPPED_NO_RESOURCE_EDITS: No XML, resource, or manifest edits require AAPT2 recompilation.',
        },
    hasSmali
      ? {
          stage: 'ASSEMBLE_DEX',
          status: 'required',
          reason: 'Reassemble edited Smali files into DEX bytecode.',
        }
      : {
          stage: 'ASSEMBLE_DEX',
          status: 'skipped',
          reason: 'SKIPPED_NO_SMALI_EDITS: No Smali or DEX edits require bytecode reassembly.',
        },
    {
      stage: 'PACKAGE_APK',
      status: 'required',
      reason: 'Package the rebuilt APK archive.',
    },
    {
      stage: 'ZIPALIGN',
      status: 'required',
      reason: 'Align APK archive entries for Android installation.',
    },
    {
      stage: 'SIGN_APK',
      status: 'required',
      reason: 'Sign the APK and register the output artifact.',
    },
    {
      stage: 'VERIFY_OUTPUT',
      status: 'required',
      reason: 'Independently verify signature schemes, alignment, and SHA-256 digest.',
    },
  ];

  const requiredStages = stages.filter((s) => s.status === 'required').map((s) => s.stage);
  const skippedStages = stages
    .filter((s) => s.status === 'skipped')
    .map((s) => ({ stage: s.stage, reason: s.reason }));

  return {
    executionMode: 'codespace',
    stages,
    requiredStages,
    skippedStages,
  };
}

export function formatStagePlanSummary(plan: RebuildStagePlan): string {
  const skippedPart =
    plan.skippedStages.length > 0
      ? ` Skipped stages: ${plan.skippedStages.map((s) => `${s.stage} (${s.reason.split(':')[0]})`).join(', ')}.`
      : '';
  return `Required stages: ${plan.requiredStages.join(' -> ')}.${skippedPart}`;
}

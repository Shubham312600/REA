import type {
  DevicePreviewProfile,
  PreviewConfidenceLevel,
  PreviewDiagnostic,
  PreviewDiagnosticCode,
  PreviewEvidenceSource,
  PreviewInteractionEvent,
  PreviewMode,
} from '../../core/models';

export const PREVIEW_IR_SCHEMA_VERSION = '2.0.0';

export interface PreviewDiagnosticMeta {
  code: PreviewDiagnosticCode;
  defaultSeverity: 'INFO' | 'WARN' | 'ERROR';
  summary: string;
  recovery: string;
}

export const PREVIEW_DIAGNOSTIC_CATALOG: Readonly<Record<PreviewDiagnosticCode, PreviewDiagnosticMeta>> = {
  PREVIEW_NO_LAYOUTS: {
    code: 'PREVIEW_NO_LAYOUTS',
    defaultSeverity: 'INFO',
    summary: 'No decoded XML layout files were found for this APK.',
    recovery: 'Re-run extraction and decompilation, or open Actual Android Execution on a native Android host if this app uses Compose/dynamic UI.',
  },
  PREVIEW_NO_MANIFEST: {
    code: 'PREVIEW_NO_MANIFEST',
    defaultSeverity: 'WARN',
    summary: 'Decoded AndroidManifest.xml is unavailable, so launcher Activity relationships cannot be verified.',
    recovery: 'Re-extract the APK to recover AndroidManifest.xml metadata.',
  },
  PREVIEW_MALFORMED_XML: {
    code: 'PREVIEW_MALFORMED_XML',
    defaultSeverity: 'ERROR',
    summary: 'Decoded layout XML could not be parsed safely.',
    recovery: 'Inspect the raw XML tab for malformed tags or truncated AXML encoding.',
  },
  PREVIEW_RESOURCE_MISSING: {
    code: 'PREVIEW_RESOURCE_MISSING',
    defaultSeverity: 'WARN',
    summary: 'A referenced Android resource could not be found in resources.arsc.',
    recovery: 'Check whether the APK uses split resource packs or run extraction again.',
  },
  PREVIEW_RESOURCE_CYCLE: {
    code: 'PREVIEW_RESOURCE_CYCLE',
    defaultSeverity: 'WARN',
    summary: 'A resource alias chain looped back to an already visited ID.',
    recovery: 'Inspect the resource ID in Decompiler → Resources; REA stopped traversal to prevent hangs.',
  },
  PREVIEW_UNSUPPORTED_WIDGET: {
    code: 'PREVIEW_UNSUPPORTED_WIDGET',
    defaultSeverity: 'INFO',
    summary: 'Widget requires Android runtime rendering and is shown as an inert placeholder.',
    recovery: 'Use Run on Android to inspect real runtime rendering.',
  },
  PREVIEW_COMPOSE_RUNTIME_REQUIRED: {
    code: 'PREVIEW_COMPOSE_RUNTIME_REQUIRED',
    defaultSeverity: 'INFO',
    summary: 'Jetpack Compose UI is generated at runtime and cannot be reconstructed statically.',
    recovery: 'Review static Compose candidates here or use Run on Android on a supported device.',
  },
  PREVIEW_DYNAMIC_CONTENT_UNKNOWN: {
    code: 'PREVIEW_DYNAMIC_CONTENT_UNKNOWN',
    defaultSeverity: 'INFO',
    summary: 'Content is created dynamically or loaded remotely at runtime.',
    recovery: 'Do not assume static placeholders match runtime output.',
  },
  PREVIEW_RENDERER_ERROR: {
    code: 'PREVIEW_RENDERER_ERROR',
    defaultSeverity: 'ERROR',
    summary: 'Preview renderer encountered an error while rendering this node.',
    recovery: 'Reset preview state or inspect raw XML directly.',
  },
  PREVIEW_PROFILE_UNSUPPORTED: {
    code: 'PREVIEW_PROFILE_UNSUPPORTED',
    defaultSeverity: 'WARN',
    summary: 'Requested qualifier/profile configuration is not fully matched by decoded resources.',
    recovery: 'Showing closest static fallback qualifier with diagnostics.',
  },
  PREVIEW_CACHE_INVALIDATED: {
    code: 'PREVIEW_CACHE_INVALIDATED',
    defaultSeverity: 'INFO',
    summary: 'Compiled preview cache was rebuilt because APK bytes, working copy, profile, or schema changed.',
    recovery: 'No action needed.',
  },
  PREVIEW_DECOMPILER_REQUIRED: {
    code: 'PREVIEW_DECOMPILER_REQUIRED',
    defaultSeverity: 'INFO',
    summary: 'Decompiler has not decoded DEX classes, XML layouts, or resources.arsc yet.',
    recovery: 'Open Decompiler Engine and run decoding before inspecting static previews.',
  },
  PREVIEW_NO_LAYOUT_LINKED: {
    code: 'PREVIEW_NO_LAYOUT_LINKED',
    defaultSeverity: 'INFO',
    summary: 'No decoded res/layout XML file could be linked to this Activity.',
    recovery: 'Inspect the Activity class/Smali in Code Explorer or preview a standalone file under Layouts.',
  },
  PREVIEW_MISSING_RESOURCES: {
    code: 'PREVIEW_MISSING_RESOURCES',
    defaultSeverity: 'WARN',
    summary: 'The decoded resources.arsc table contains 0 entries, preventing resource ID resolution.',
    recovery: 'Open Decompiler → Resources to check for decoder warnings or missing split APKs.',
  },
  PREVIEW_SPLIT_RESOURCE_MISSING: {
    code: 'PREVIEW_SPLIT_RESOURCE_MISSING',
    defaultSeverity: 'WARN',
    summary: 'This multi-split APK package is missing decoded resource entries.',
    recovery: 'Import the complete .apks or .xapk bundle containing base and resource splits.',
  },
  PREVIEW_EMPTY_XML: {
    code: 'PREVIEW_EMPTY_XML',
    defaultSeverity: 'WARN',
    summary: 'The linked XML layout entry exists but its decoded content is empty.',
    recovery: 'Check Raw XML or Decompiler status warnings for truncated AXML output.',
  },
  PREVIEW_THEME_SPLASH_ONLY: {
    code: 'PREVIEW_THEME_SPLASH_ONLY',
    defaultSeverity: 'INFO',
    summary: 'This splash/launch Activity likely renders via a manifest theme/windowBackground or forwards immediately to another Activity.',
    recovery: 'Inspect manifest theme/drawable XMLs and the Activity class in Code Explorer.',
  },
  PREVIEW_PROGRAMMATIC_UI: {
    code: 'PREVIEW_PROGRAMMATIC_UI',
    defaultSeverity: 'INFO',
    summary: 'This Activity appears to construct views programmatically in code rather than inflating a static XML layout.',
    recovery: 'Open the matched class in Code Explorer or run on an Android device for genuine UI output.',
  },
  PREVIEW_RESOURCE_UNRESOLVED: {
    code: 'PREVIEW_RESOURCE_UNRESOLVED',
    defaultSeverity: 'WARN',
    summary: 'One or more numeric resource IDs referenced by this Activity could not be matched to a decoded XML layout.',
    recovery: 'Open Theme / Resources or Code Explorer to inspect the unresolved 0x7f... resource IDs.',
  },
  PREVIEW_BINARY_XML_ERROR: {
    code: 'PREVIEW_BINARY_XML_ERROR',
    defaultSeverity: 'ERROR',
    summary: 'Binary XML (AXML) decoding failed or reported truncation warnings for this layout.',
    recovery: 'Inspect the Raw XML tab and Decompiler warnings for decoder errors or missing split packs.',
  },
  PREVIEW_CANCELLED: {
    code: 'PREVIEW_CANCELLED',
    defaultSeverity: 'INFO',
    summary: 'Layout IR compilation was cancelled before completion (for example after a rapid screen switch).',
    recovery: 'Re-select the screen or trigger refresh to compile the layout again.',
  },
  PREVIEW_CONSTRAINT_INCOMPLETE: {
    code: 'PREVIEW_CONSTRAINT_INCOMPLETE',
    defaultSeverity: 'WARN',
    summary: 'A child inside ConstraintLayout is missing horizontal or vertical constraint anchors.',
    recovery: 'Add missing app:layout_constraint* attributes or inspect the source XML line.',
  },
};

const CONFIRMED_STATIC_ORIGINS = new Set<PreviewEvidenceSource>([
  'DECODED_XML_LAYOUT',
  'DECODED_RESOURCE_FILE',
  'RESOURCE_TABLE_VALUE',
  'RESOURCE_TABLE',
  'MANIFEST_METADATA',
  'MANIFEST',
  'STATIC_CODE_REFERENCE',
  'NAVIGATION_GRAPH',
]);

export function mapEvidenceToConfidence(origin: PreviewEvidenceSource): PreviewConfidenceLevel {
  if (CONFIRMED_STATIC_ORIGINS.has(origin)) return 'HIGH';
  if (origin === 'COMPOSE_STATIC_METADATA' || origin === 'USER_OVERRIDE') return 'MEDIUM';
  return 'LOW';
}

export function isHeuristicEvidence(origin: PreviewEvidenceSource): boolean {
  return origin === 'INFERRED_RELATIONSHIP' || origin === 'SYNTHETIC_PLACEHOLDER' || origin === 'UNSUPPORTED_OR_UNKNOWN';
}

export function createPreviewDiagnostic(
  code: PreviewDiagnosticCode,
  message?: string,
  nodeId?: string,
  severity?: 'INFO' | 'WARN' | 'ERROR',
  extra?: Pick<PreviewDiagnostic, 'stage' | 'sourceLocation' | 'recoveryAction'>,
): PreviewDiagnostic {
  const meta = PREVIEW_DIAGNOSTIC_CATALOG[code];
  return {
    severity: severity ?? meta.defaultSeverity,
    code: meta.code,
    message: message ?? meta.summary,
    nodeId,
    recovery: meta.recovery,
    stage: extra?.stage,
    sourceLocation: extra?.sourceLocation,
    recoveryAction: extra?.recoveryAction,
  };
}

let simSeq = 0;

export function createSimulatedInteractionEvent(params: {
  screenId: string;
  nodeId: string;
  action: PreviewInteractionEvent['action'];
  result: string;
  evidenceOrigin: PreviewEvidenceSource;
  nowMs?: number;
}): PreviewInteractionEvent {
  simSeq += 1;
  return {
    id: `sim_${(params.nowMs ?? Date.now()).toString(36)}_${simSeq}`,
    timestampIso: new Date(params.nowMs ?? Date.now()).toISOString(),
    screenId: params.screenId,
    nodeId: params.nodeId,
    action: params.action,
    result: params.result,
    evidenceOrigin: params.evidenceOrigin,
    isSimulated: true,
  };
}

export function computePreviewCacheKey(params: {
  projectId: string;
  apkSha256: string;
  layoutHash: string;
  resourceHash: string;
  profile: DevicePreviewProfile;
  schemaVersion?: string;
}): string {
  const p = params.profile;
  return [
    params.schemaVersion ?? PREVIEW_IR_SCHEMA_VERSION,
    params.projectId,
    params.apkSha256.slice(0, 16),
    params.layoutHash.slice(0, 16),
    params.resourceHash.slice(0, 16),
    `${p.formFactor}:${p.orientation}:${p.effectiveWidthDp}x${p.effectiveHeightDp}:${p.densityBucket}:api${p.apiLevel}:${p.localeTag}:${p.nightMode ? 'dark' : 'light'}`,
  ].join('|');
}

export function describePreviewModeBoundary(mode: PreviewMode): {
  mode: PreviewMode;
  badge: string;
  runsTargetCode: boolean;
  rendererLabel: string;
} {
  if (mode === 'ACTUAL_ANDROID') {
    return {
      mode,
      badge: 'ACTUAL ANDROID EXECUTION',
      runsTargetCode: true,
      rendererLabel: 'Android OS & PackageInstaller',
    };
  }
  return {
    mode,
    badge: 'RECONSTRUCTED · SIMULATED',
    runsTargetCode: false,
    rendererLabel: 'REA Static IR Renderer',
  };
}

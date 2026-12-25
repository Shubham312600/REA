import type {
  DecompiledClassRecord,
  DecompilerProjectData,
  DiscoveredPreviewScreen,
  ExtractionReport,
  PreviewIrNode,
} from '../../core/models';

/**
 * Distinct, honest zero-node diagnostic reasons (Batch 3 — Repair Plan §§8–11).
 * Replaces the single generic "Unable to compile layout IR. Switch to Raw XML to inspect." fallback.
 */
export type ZeroNodeReason =
  | 'NO_DECOMPILER_DATA'
  | 'COMPOSE_RUNTIME_REQUIRED'
  | 'MALFORMED_XML'
  | 'BINARY_XML_DECODE_FAILED'
  | 'LAYOUT_XML_EMPTY'
  | 'LAYOUT_XML_MISSING'
  | 'MISSING_RESOURCES_TABLE'
  | 'MISSING_SPLIT_RESOURCES'
  | 'RESOURCE_UNRESOLVED'
  | 'THEME_OR_SPLASH_BACKGROUND'
  | 'PROGRAMMATIC_VIEW_UI'
  | 'NO_LAYOUT_LINKED'
  | 'CANCELLED'
  | 'UNEXPECTED_COMPILER_ERROR';

export interface ExtractionStageCheck {
  id:
    | 'manifest'
    | 'dex'
    | 'resources'
    | 'binary_xml'
    | 'id_mapping'
    | 'qualifiers'
    | 'layouts'
    | 'theme_style'
    | 'drawables'
    | 'splits';
  label: string;
  status: 'OK' | 'WARN' | 'MISSING' | 'EMPTY';
  count: number;
  detail: string;
}

export interface ActivityUiSourceTrace {
  activityName: string | null;
  matchedClassId: string | null;
  matchedClassName: string | null;
  isClassMissingOrObfuscated: boolean;
  hasSetContentViewCall: boolean;
  hasLayoutInflaterCall: boolean;
  hasComposeHint: boolean;
  hasFragmentOrNavHint: boolean;
  hasDynamicViewConstruction: boolean;
  forwardingTargets: string[];
  hexLayoutRefs: string[];
  hasThemeOrWindowBgHint: boolean;
  candidateXmlPaths: string[];
  splitCount: number;
}

export interface ZeroNodeActionLink {
  id: string;
  label: string;
  target:
    | 'RAW_XML'
    | 'RESOURCES_TAB'
    | 'DIAGNOSTICS_TAB'
    | 'EXPLORER_CLASS'
    | 'EXPLORER_XML'
    | 'DECOMPILER'
    | 'ACTUAL_PREVIEW';
  targetId?: string;
}

export interface ZeroNodeAnalysis {
  reason: ZeroNodeReason;
  badge: string;
  tone: 'error' | 'caution' | 'info';
  headline: string;
  explanation: string;
  recoverySteps: string[];
  stageChecks: ExtractionStageCheck[];
  trace: ActivityUiSourceTrace;
  actions: ZeroNodeActionLink[];
}

export interface PreviewResourceStats {
  resolvedCount: number;
  totalDecodedResources: number;
  unsupportedCount: number;
  compiledNodeCount: number;
  resEmptyExplanation: string;
  unsupEmptyExplanation: string;
}

function normalizeName(value: string): string {
  return value
    .replace(/^L/, '')
    .replace(/;$/, '')
    .replace(/\//g, '.')
    .replace(/^\./, '')
    .toLowerCase();
}

function matchesComponent(cls: DecompiledClassRecord, activityName: string): boolean {
  const target = normalizeName(activityName);
  const byDesc = normalizeName(cls.descriptor);
  const byDisplay = normalizeName(cls.effectiveDisplayName);
  return (
    byDesc === target ||
    byDisplay === target ||
    byDesc.endsWith(`.${target}`) ||
    byDisplay.endsWith(`.${target}`)
  );
}

function extractSimpleStem(name: string): string {
  const last = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
  return last
    .replace(/Activity$/i, '')
    .replace(/Fragment$/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[$]/g, '_')
    .toLowerCase();
}

export function buildExtractionStageChecks(params: {
  extraction: ExtractionReport | null;
  decompilerData: DecompilerProjectData | null;
  splitCount?: number;
}): ExtractionStageCheck[] {
  const { extraction, decompilerData } = params;
  const splitCount = params.splitCount ?? 1;
  const manifestComponents = extraction?.manifestOverview?.components.length ?? 0;
  const dexCount =
    decompilerData?.dexVersions.length ??
    extraction?.categoryCounts?.DEX ??
    0;
  const classCount = decompilerData?.classes.length ?? 0;
  const resources = decompilerData?.resources ?? [];
  const resourceCount = resources.length;
  const xmlDocs = decompilerData?.xmlDocuments ?? [];
  const layoutDocs = xmlDocs.filter((d) => d.type === 'layout' || d.path.startsWith('res/layout'));
  const drawableDocs = xmlDocs.filter(
    (d) => d.path.startsWith('res/drawable') || d.path.startsWith('res/mipmap'),
  );
  const themeStyleDocs = xmlDocs.filter(
    (d) => d.path.startsWith('res/values') || /styles?|themes?/i.test(d.path),
  );
  const styleResources = resources.filter((r) => r.type === 'style' || r.type === 'attr' || r.type === 'color');
  const rawArscEntries =
    extraction?.artifacts.filter((a) => a.archivePath.endsWith('resources.arsc')).length ?? 0;
  const rawBinaryXmlEntries =
    extraction?.artifacts.filter((a) => !a.isText && a.archivePath.toLowerCase().endsWith('.xml')).length ?? 0;
  const binaryXmlWarnings = (decompilerData?.job.warnings ?? []).filter((w) =>
    /binary\s*xml|axml|decode.*xml|xml.*fail/i.test(w),
  );
  const mappedIdCount = resources.filter((r) => /^0x7f[0-9a-f]{6}$/i.test(r.resourceIdHex)).length;
  const qualifierSet = new Set(
    resources.map((r) => (r.qualifier || 'default').trim()).filter(Boolean),
  );
  const layoutQualifierMatches = layoutDocs.filter((d) => /res\/layout-[^/]+\//i.test(d.path)).length;
  const totalQualifiers = qualifierSet.size + (layoutQualifierMatches > 0 ? 1 : 0);

  return [
    {
      id: 'manifest',
      label: 'Manifest',
      status: extraction?.manifestOverview ? 'OK' : 'MISSING',
      count: manifestComponents,
      detail: extraction?.manifestOverview
        ? `${manifestComponents} declared component${manifestComponents === 1 ? '' : 's'}`
        : 'AndroidManifest.xml overview unavailable',
    },
    {
      id: 'dex',
      label: 'DEX / Classes',
      status: !decompilerData
        ? 'MISSING'
        : classCount > 0
          ? 'OK'
          : 'EMPTY',
      count: classCount,
      detail: !decompilerData
        ? 'Decompiler has not run yet'
        : `${classCount} class${classCount === 1 ? '' : 'es'} across ${dexCount} DEX file${dexCount === 1 ? '' : 's'}`,
    },
    {
      id: 'resources',
      label: 'resources.arsc',
      status: !decompilerData
        ? 'MISSING'
        : resourceCount > 0
          ? 'OK'
          : rawArscEntries > 0
            ? 'WARN'
            : 'EMPTY',
      count: resourceCount,
      detail: !decompilerData
        ? 'resources.arsc not decoded yet'
        : resourceCount > 0
          ? `${resourceCount} decoded entries`
          : rawArscEntries > 0
            ? 'resources.arsc present but 0 entries decoded'
            : 'No decoded resource entries (check split packs)',
    },
    {
      id: 'binary_xml',
      label: 'Binary XML',
      status: !decompilerData
        ? 'MISSING'
        : binaryXmlWarnings.length > 0
          ? 'WARN'
          : xmlDocs.length > 0
            ? 'OK'
            : rawBinaryXmlEntries > 0
              ? 'WARN'
              : 'EMPTY',
      count: xmlDocs.length,
      detail: !decompilerData
        ? 'Binary XML decoder has not run'
        : binaryXmlWarnings.length > 0
          ? `${binaryXmlWarnings.length} AXML warning${binaryXmlWarnings.length === 1 ? '' : 's'} (${xmlDocs.length} decoded)`
          : xmlDocs.length > 0
            ? `${xmlDocs.length} XML doc${xmlDocs.length === 1 ? '' : 's'} decoded`
            : rawBinaryXmlEntries > 0
              ? `${rawBinaryXmlEntries} binary XML entries not yet decoded`
              : '0 decoded XML documents',
    },
    {
      id: 'id_mapping',
      label: 'ID Mapping',
      status: !decompilerData
        ? 'MISSING'
        : mappedIdCount > 0
          ? 'OK'
          : resourceCount > 0
            ? 'WARN'
            : 'EMPTY',
      count: mappedIdCount,
      detail: !decompilerData
        ? '0x7f resource ID table unavailable'
        : mappedIdCount > 0
          ? `${mappedIdCount} mapped 0x7f... IDs`
          : '0 numeric 0x7f... resource IDs indexed',
    },
    {
      id: 'qualifiers',
      label: 'Qualifiers',
      status: !decompilerData
        ? 'MISSING'
        : totalQualifiers > 0
          ? 'OK'
          : 'EMPTY',
      count: totalQualifiers,
      detail: !decompilerData
        ? 'Qualifier resolution unavailable'
        : totalQualifiers > 0
          ? `${qualifierSet.size} resource qualifier${qualifierSet.size === 1 ? '' : 's'}, ${layoutQualifierMatches} alt layout${layoutQualifierMatches === 1 ? '' : 's'}`
          : 'Only default/empty qualifier state',
    },
    {
      id: 'layouts',
      label: 'Layout Discovery',
      status: !decompilerData
        ? 'MISSING'
        : layoutDocs.length > 0
          ? 'OK'
          : 'EMPTY',
      count: layoutDocs.length,
      detail: !decompilerData
        ? 'Decompiler has not decoded XML layouts'
        : layoutDocs.length > 0
          ? `${layoutDocs.length} decoded layout file${layoutDocs.length === 1 ? '' : 's'}`
          : '0 decoded res/layout/*.xml files',
    },
    {
      id: 'theme_style',
      label: 'Theme / Styles',
      status: !decompilerData
        ? 'MISSING'
        : styleResources.length > 0 || themeStyleDocs.length > 0
          ? 'OK'
          : 'EMPTY',
      count: styleResources.length + themeStyleDocs.length,
      detail: !decompilerData
        ? 'Theme/style resources not decoded'
        : styleResources.length + themeStyleDocs.length > 0
          ? `${styleResources.length} style/attr/color entries, ${themeStyleDocs.length} values XML`
          : '0 decoded style/theme resources',
    },
    {
      id: 'drawables',
      label: 'Drawables',
      status: !decompilerData
        ? 'MISSING'
        : drawableDocs.length > 0
          ? 'OK'
          : 'EMPTY',
      count: drawableDocs.length,
      detail: !decompilerData
        ? 'Not decoded yet'
        : `${drawableDocs.length} decoded drawable/mipmap XML file${drawableDocs.length === 1 ? '' : 's'}`,
    },
    {
      id: 'splits',
      label: 'APK / Splits',
      status: splitCount > 1 && resourceCount === 0 ? 'WARN' : 'OK',
      count: splitCount,
      detail:
        splitCount > 1
          ? resourceCount === 0
            ? `${splitCount} splits detected — resource split may be missing`
            : `${splitCount} split artifacts indexed`
          : 'Single APK container',
    },
  ];
}

export function traceActivityUiSource(params: {
  screen: DiscoveredPreviewScreen;
  extraction: ExtractionReport | null;
  decompilerData: DecompilerProjectData | null;
  splitCount?: number;
}): ActivityUiSourceTrace {
  const { screen, extraction, decompilerData } = params;
  const splitCount = params.splitCount ?? 1;
  const activityName = screen.activityName ?? null;
  const classes = decompilerData?.classes ?? [];
  const xmlDocs = decompilerData?.xmlDocuments ?? [];

  const matchedClass = activityName
    ? classes.find((cls) => matchesComponent(cls, activityName)) ?? null
    : null;

  const combinedCode = matchedClass
    ? `${matchedClass.javaLikeCode}\n${matchedClass.smaliCode}`
    : '';
  const hasSetContentViewCall = matchedClass
    ? /\bsetContentView\b|\bDataBindingUtil\.setContentView\b/.test(combinedCode)
    : false;
  const hasLayoutInflaterCall = matchedClass
    ? /\bLayoutInflater\b|\binflate\s*\(/.test(combinedCode)
    : false;
  const hasComposeHint = matchedClass
    ? /\bsetContent\s*\{|\bComposeView\b|@Composable|\bandroidx\.compose\b/.test(combinedCode)
    : false;
  const hasFragmentOrNavHint = matchedClass
    ? /\bFragmentTransaction\b|\bsupportFragmentManager\b|\bgetSupportFragmentManager\b|\bNavHostFragment\b|\bfindNavController\b|\bFragmentContainerView\b/.test(
        combinedCode,
      )
    : false;
  const hasDynamicViewConstruction = matchedClass
    ? /\bnew\s+(?:LinearLayout|FrameLayout|RelativeLayout|ConstraintLayout|WebView|SurfaceView|TextView|View)\b|\baddView\s*\(/.test(
        combinedCode,
      )
    : false;

  const forwardingSet = new Set<string>();
  if (combinedCode) {
    const intentRe = /Intent\s*\([^)]*?([A-Za-z0-9_.$]+)\.(?:class|class\.java)\s*\)/g;
    let im: RegExpExecArray | null;
    while ((im = intentRe.exec(combinedCode)) !== null && forwardingSet.size < 5) {
      if (im[1] && im[1] !== screen.title) {
        forwardingSet.add(im[1]);
      }
    }
    const smaliIntentRe = /const-class\s+v\d+,\s*L([A-Za-z0-9_/$]+);/g;
    while ((im = smaliIntentRe.exec(combinedCode)) !== null && forwardingSet.size < 5) {
      const dotted = im[1].replace(/\//g, '.');
      if (dotted && !/Activity$/i.test(dotted) && !dotted.includes('$')) continue;
      if (activityName && dotted.endsWith(activityName)) continue;
      forwardingSet.add(dotted.includes('.') ? dotted.slice(dotted.lastIndexOf('.') + 1) : dotted);
    }
  }

  const hexSet = new Set<string>();
  if (combinedCode) {
    const hexRe = /\b(0x7f[0-9a-fA-F]{6})\b/g;
    let m: RegExpExecArray | null;
    while ((m = hexRe.exec(combinedCode)) !== null && hexSet.size < 8) {
      hexSet.add(m[1].toLowerCase());
    }
  }

  const isSplashLike =
    Boolean(activityName && /splash|launch|welcome|boot|entry/i.test(activityName)) ||
    /splash|launch/i.test(screen.title);
  const manifestThemeHint = Boolean(
    extraction?.manifestOverview?.components.some(
      (c) =>
        c.name === activityName &&
        c.exported &&
        /splash|launch/i.test(c.name),
    ),
  );
  const codeThemeHint = Boolean(
    combinedCode && /windowBackground|SplashScreen|installSplashScreen|setTheme/i.test(combinedCode),
  );
  const hasThemeOrWindowBgHint = isSplashLike || manifestThemeHint || codeThemeHint;

  // Look for similarly named layout or drawable XML candidates
  const stem = activityName ? extractSimpleStem(activityName) : extractSimpleStem(screen.title);
  const candidateXmlPaths: string[] = [];
  if (stem.length >= 3) {
    for (const doc of xmlDocs) {
      const lower = doc.path.toLowerCase();
      if (
        (lower.startsWith('res/layout') || lower.startsWith('res/drawable')) &&
        lower.includes(stem)
      ) {
        candidateXmlPaths.push(doc.path);
        if (candidateXmlPaths.length >= 6) break;
      }
    }
  }

  return {
    activityName,
    matchedClassId: matchedClass?.classId ?? null,
    matchedClassName: matchedClass?.effectiveDisplayName ?? null,
    isClassMissingOrObfuscated: Boolean(activityName && !matchedClass),
    hasSetContentViewCall,
    hasLayoutInflaterCall,
    hasComposeHint,
    hasFragmentOrNavHint,
    hasDynamicViewConstruction,
    forwardingTargets: Array.from(forwardingSet),
    hexLayoutRefs: Array.from(hexSet),
    hasThemeOrWindowBgHint,
    candidateXmlPaths,
    splitCount,
  };
}

export function analyzeZeroNodeScreen(params: {
  screen: DiscoveredPreviewScreen;
  rawXml: string;
  extraction: ExtractionReport | null;
  decompilerData: DecompilerProjectData | null;
  splitCount?: number;
  diagnostics?: Array<{ code: string; message: string }>;
}): ZeroNodeAnalysis {
  const { screen, rawXml, extraction, decompilerData, diagnostics = [] } = params;
  const splitCount = params.splitCount ?? 1;
  const stageChecks = buildExtractionStageChecks({ extraction, decompilerData, splitCount });
  const trace = traceActivityUiSource({ screen, extraction, decompilerData, splitCount });
  const resourceCount = decompilerData?.resources.length ?? 0;
  const hasCancelledDiag = diagnostics.some((d) => d.code === 'PREVIEW_CANCELLED');
  const hasBinaryXmlDiag = diagnostics.some((d) => d.code === 'PREVIEW_BINARY_XML_ERROR');
  const hasBinaryXmlWarning = Boolean(
    decompilerData?.job.warnings.some((w) => {
      const lower = w.toLowerCase();
      const mentionsAxml = /binary\s*xml|axml|decode.*xml|xml.*fail/.test(lower);
      if (!mentionsAxml) return false;
      if (screen.layoutPath) {
        return lower.includes(screen.layoutPath.toLowerCase()) || !lower.includes('res/');
      }
      return !screen.layoutPath;
    }),
  );
  const hasMalformedDiag = diagnostics.some((d) => d.code === 'PREVIEW_MALFORMED_XML');
  const hasUnexpectedDiag = diagnostics.some((d) => d.code === 'PREVIEW_RENDERER_ERROR');

  let reason: ZeroNodeReason;
  let badge: string;
  let tone: ZeroNodeAnalysis['tone'] = 'caution';
  let headline: string;
  let explanation: string;
  let recoverySteps: string[];

  if (hasCancelledDiag) {
    reason = 'CANCELLED';
    badge = 'CANCELLED';
    tone = 'info';
    headline = 'Layout Compilation Cancelled';
    explanation =
      diagnostics.find((d) => d.code === 'PREVIEW_CANCELLED')?.message ??
      'Compilation stopped before finishing because a newer preview request superseded it.';
    recoverySteps = [
      'Re-select this screen or click refresh to run layout IR compilation again.',
      'Open Raw XML to inspect decoded source markup immediately.',
    ];
  } else if (screen.kind === 'COMPOSE_DESTINATION' || (trace.hasComposeHint && !screen.layoutPath)) {
    reason = 'COMPOSE_RUNTIME_REQUIRED';
    badge = 'RUNTIME REQUIRED';
    headline = 'Compose UI Requires Android Runtime';
    explanation =
      'This screen appears to use Jetpack Compose, which builds UI in Kotlin bytecode instead of static res/layout/*.xml files.';
    recoverySteps = [
      'Inspect the Activity class in Code Explorer / Decompiler for static clues.',
      'Use Actual Android Execution on a physical Android device to view genuine output.',
    ];
  } else if (!decompilerData) {
    reason = 'NO_DECOMPILER_DATA';
    badge = 'DECOMPILER NEEDED';
    tone = 'info';
    headline = 'Decompiler Has Not Run Yet';
    explanation =
      'Archive extraction is complete, but DEX classes, decoded XML layouts, and resources.arsc have not been decoded yet.';
    recoverySteps = [
      'Open Decompiler Engine and run decoding for this project.',
      'Return to Reconstructed Preview once XML and resource tables are populated.',
    ];
  } else if (hasUnexpectedDiag) {
    reason = 'UNEXPECTED_COMPILER_ERROR';
    badge = 'COMPILER ERROR';
    tone = 'error';
    headline = 'Layout Compiler Error';
    explanation =
      diagnostics.find((d) => d.code === 'PREVIEW_RENDERER_ERROR')?.message ??
      'An unexpected error stopped static layout IR compilation.';
    recoverySteps = [
      'Inspect the Raw XML and Diag tabs for the failing tag or attribute.',
      'Report the diagnostic message if the XML appears valid.',
    ];
  } else if (hasBinaryXmlDiag || (hasBinaryXmlWarning && rawXml.trim() === '')) {
    reason = 'BINARY_XML_DECODE_FAILED';
    badge = 'AXML DECODE FAILED';
    tone = 'error';
    headline = 'Binary XML (AXML) Decode Failed';
    explanation =
      diagnostics.find((d) => d.code === 'PREVIEW_BINARY_XML_ERROR')?.message ??
      decompilerData.job.warnings.find((w) => /binary\s*xml|axml|decode.*xml|xml.*fail/i.test(w)) ??
      'The binary XML decoder reported a failure or truncation for this screen layout.';
    recoverySteps = [
      'Inspect Decompiler warnings and Theme / Resources for partial extraction details.',
      'Open the Activity class in Code Explorer to check which layout ID it inflates.',
    ];
  } else if (hasMalformedDiag) {
    reason = 'MALFORMED_XML';
    badge = 'XML DECODE ERROR';
    tone = 'error';
    headline = 'Layout XML Could Not Be Parsed';
    explanation =
      diagnostics.find((d) => d.code === 'PREVIEW_MALFORMED_XML')?.message ??
      'The decoded XML payload for this layout appears malformed or truncated.';
    recoverySteps = [
      'Switch to the Raw XML tab to inspect the exact decoded payload.',
      'Re-run Decompiler Engine or inspect the entry directly inside Explorer.',
    ];
  } else if (screen.layoutPath && rawXml.trim() === '') {
    const existsInDocs = decompilerData.xmlDocuments.some((d) => d.path === screen.layoutPath);
    if (existsInDocs) {
      reason = 'LAYOUT_XML_EMPTY';
      badge = 'EMPTY XML';
      headline = 'Decoded Layout XML Is Empty';
      explanation = `${screen.layoutPath} is present in the decoded workspace, but contains no XML markup to render.`;
      recoverySteps = [
        'Inspect the file in Raw XML or Code Explorer to confirm whether AXML decoding was partial.',
        'Check Decompiler status warnings for decoder errors or truncation.',
      ];
    } else {
      reason = 'LAYOUT_XML_MISSING';
      badge = 'MISSING LAYOUT';
      headline = 'Linked Layout File Not Found';
      explanation = `Screen metadata references ${screen.layoutPath}, but that XML document is absent from decoded artifacts.`;
      recoverySteps = [
        'Verify whether this layout lives inside a missing split APK or was skipped by parser limits.',
        'Re-run extraction and decompilation if the APK is complete.',
      ];
    }
  } else if (trace.hasDynamicViewConstruction && !screen.layoutPath) {
    reason = 'PROGRAMMATIC_VIEW_UI';
    badge = 'CODE-BUILT UI';
    tone = 'info';
    headline = 'Programmatic UI Detected (No XML Layout)';
    explanation = `${trace.matchedClassName ?? screen.title} appears to construct views in code rather than referencing a static res/layout XML file.`;
    recoverySteps = [
      'Open the matched class in Code Explorer / Smali to inspect view creation logic.',
      'Use Actual Android Execution on a native Android host for live visual verification.',
    ];
  } else if (splitCount > 1 && resourceCount === 0 && !screen.layoutPath) {
    reason = 'MISSING_SPLIT_RESOURCES';
    badge = 'SPLIT RESOURCES';
    headline = 'Split APK Resources Missing';
    explanation = `This multi-split package (${splitCount} splits) has 0 decoded entries in resources.arsc, so layout IDs for ${screen.title} could not be resolved.`;
    recoverySteps = [
      'Import the complete .apks / .xapk bundle including the base and resource splits.',
      'Check Decompiler → Resources to confirm whether resources.arsc decoded.',
    ];
  } else if (resourceCount === 0 && !screen.layoutPath) {
    reason = 'MISSING_RESOURCES_TABLE';
    badge = 'NO RESOURCES';
    headline = 'Resource Table Not Decoded (0 Entries)';
    explanation = `No decoded resource entries were found for this APK, and no XML layout is linked to ${screen.title}. This commonly happens when resources.arsc decoding was skipped, truncated, or obfuscated.`;
    recoverySteps = [
      'Open Decompiler → Resources to check whether resources.arsc returned warnings.',
      trace.matchedClassId
        ? `Inspect ${trace.matchedClassName} in Code Explorer for setContentView(0x7f...) or splash theme calls.`
        : 'Inspect the Activity class in Code Explorer for obfuscated or delegated layout loading.',
    ];
  } else if (trace.hasThemeOrWindowBgHint && !screen.layoutPath) {
    reason = 'THEME_OR_SPLASH_BACKGROUND';
    badge = 'THEME / SPLASH';
    tone = 'info';
    headline = 'Splash Screen Uses Theme or Window Background';
    explanation = `${screen.title} has no static XML layout linked. Many Android splash Activities render via android:windowBackground, SplashScreen API themes, or immediately forward to a main Activity.`;
    recoverySteps = [
      trace.candidateXmlPaths.length > 0
        ? `Inspect candidate splash/drawable XMLs below (${trace.candidateXmlPaths[0]}).`
        : 'Inspect manifest theme/drawable resources and Decompiler → Code Viewer.',
      trace.forwardingTargets.length > 0
        ? `Detected potential forward target: ${trace.forwardingTargets.join(', ')}.`
        : trace.matchedClassId
          ? `Open ${trace.matchedClassName} to trace its redirect target or setContentView call.`
          : 'Check the Activity list or Decompiler classes for the main destination Activity.',
    ];
  } else if (trace.hexLayoutRefs.length > 0 && !screen.layoutPath && resourceCount > 0) {
    reason = 'RESOURCE_UNRESOLVED';
    badge = 'UNRESOLVED RES ID';
    tone = 'caution';
    headline = 'Referenced Resource ID Could Not Be Resolved';
    explanation = `${screen.title} references numeric resource ID(s) (${trace.hexLayoutRefs.slice(0, 3).join(', ')}), which could not be mapped to a decoded res/layout/*.xml file in resources.arsc.`;
    recoverySteps = [
      'Open Theme / Resources to check whether these IDs belong to another resource type or split.',
      trace.matchedClassId
        ? `Open ${trace.matchedClassName} in Code Explorer to inspect the call site.`
        : 'Inspect Decompiler → Resources and verify split APK completeness.',
    ];
  } else {
    reason = 'NO_LAYOUT_LINKED';
    badge = 'UNLINKED ACTIVITY';
    tone = 'info';
    headline = 'No Decoded XML Layout Linked';
    explanation = `${screen.title} is declared in AndroidManifest.xml, but static analysis did not find a decoded res/layout/*.xml file linked to it.`;
    recoverySteps = [
      trace.matchedClassId
        ? `Inspect ${trace.matchedClassName} in Code Explorer for dynamic inflation or wrapper calls.`
        : 'Check Decompiler → Code Viewer — this class may be obfuscated, inside another DEX, or delegated.',
      'Select a layout from the Layouts tab to preview decoded XML screens directly.',
    ];
  }

  // Build direct, valid source-navigation actions
  const actions: ZeroNodeActionLink[] = [];
  if (rawXml && rawXml.trim()) {
    actions.push({ id: 'raw_xml', label: 'Inspect Raw XML', target: 'RAW_XML' });
  }
  if (screen.layoutPath && decompilerData?.xmlDocuments.some((d) => d.path === screen.layoutPath)) {
    actions.push({
      id: 'explorer_xml',
      label: 'Open Layout XML',
      target: 'EXPLORER_XML',
      targetId: `xml:${screen.layoutPath}`,
    });
  }
  if (
    resourceCount > 0 ||
    reason === 'THEME_OR_SPLASH_BACKGROUND' ||
    reason === 'RESOURCE_UNRESOLVED' ||
    reason === 'MISSING_RESOURCES_TABLE' ||
    reason === 'MISSING_SPLIT_RESOURCES'
  ) {
    actions.push({
      id: 'resources_tab',
      label: 'Theme / Resources',
      target: 'RESOURCES_TAB',
    });
  }
  if (trace.matchedClassId) {
    actions.push({
      id: 'explorer_class',
      label: 'Open Class / Smali',
      target: 'EXPLORER_CLASS',
      targetId: `class:${trace.matchedClassId}`,
    });
  }
  if (trace.candidateXmlPaths[0]) {
    actions.push({
      id: 'candidate_xml',
      label: 'Open Candidate XML',
      target: 'EXPLORER_XML',
      targetId: `xml:${trace.candidateXmlPaths[0]}`,
    });
  }
  actions.push({
    id: 'decompiler',
    label: resourceCount === 0 ? 'Check Decompiler / Resources' : 'Open Decompiler',
    target: 'DECOMPILER',
  });
  actions.push({
    id: 'diagnostics',
    label: 'View Diagnostics',
    target: 'DIAGNOSTICS_TAB',
  });
  if (
    screen.kind === 'COMPOSE_DESTINATION' ||
    trace.hasComposeHint ||
    trace.hasDynamicViewConstruction
  ) {
    actions.push({
      id: 'actual_preview',
      label: 'Actual Android Execution',
      target: 'ACTUAL_PREVIEW',
    });
  }

  return {
    reason,
    badge,
    tone,
    headline,
    explanation,
    recoverySteps,
    stageChecks,
    trace,
    actions,
  };
}

export function buildPreviewResourceStats(params: {
  allNodes: PreviewIrNode[];
  resolvedCount: number;
  unsupportedCount: number;
  decompilerData: DecompilerProjectData | null;
  zeroNodeReason?: ZeroNodeReason | null;
}): PreviewResourceStats {
  const { allNodes, resolvedCount, unsupportedCount, decompilerData, zeroNodeReason } = params;
  const totalDecodedResources: number = decompilerData?.resources.length ?? 0;
  const compiledNodeCount = allNodes.length;

  let resEmptyExplanation: string;
  if (compiledNodeCount === 0) {
    if (!decompilerData) {
      resEmptyExplanation =
        '0 resources resolved because Decompiler has not decoded this APK yet.';
    } else if (totalDecodedResources === 0) {
      resEmptyExplanation =
        '0 resources resolved because no XML layout is compiled and resources.arsc yielded 0 decoded entries.';
    } else if (zeroNodeReason === 'CANCELLED') {
      resEmptyExplanation =
        '0 resources resolved because layout compilation was cancelled before finishing.';
    } else if (zeroNodeReason === 'BINARY_XML_DECODE_FAILED') {
      resEmptyExplanation =
        '0 resources resolved because binary XML (AXML) decoding failed for this screen.';
    } else if (zeroNodeReason === 'RESOURCE_UNRESOLVED') {
      resEmptyExplanation = `0 layout resources resolved because referenced 0x7f... IDs could not be matched to a decoded XML layout (${totalDecodedResources} entries exist in resources.arsc).`;
    } else if (zeroNodeReason === 'THEME_OR_SPLASH_BACKGROUND') {
      resEmptyExplanation = `0 layout resources resolved because this splash/theme screen has no compiled XML layout (${totalDecodedResources} resources exist in resources.arsc).`;
    } else {
      resEmptyExplanation = `0 layout resources resolved because this screen has 0 compiled nodes (${totalDecodedResources} entries are available in resources.arsc).`;
    }
  } else if (totalDecodedResources === 0) {
    resEmptyExplanation = `0 resource references resolved across ${compiledNodeCount} nodes because resources.arsc yielded 0 decoded entries.`;
  } else {
    resEmptyExplanation = `0 resource references matched on ${compiledNodeCount} compiled nodes (${totalDecodedResources} entries available in resources.arsc — attributes may use inline literals or unresolved IDs).`;
  }

  let unsupEmptyExplanation: string;
  if (compiledNodeCount === 0) {
    unsupEmptyExplanation =
      '0 unsupported widgets counted because no layout nodes were compiled for this screen (not a guarantee that runtime UI is fully supported).';
  } else {
    unsupEmptyExplanation = `0 unsupported widgets flagged across ${compiledNodeCount} compiled static node${compiledNodeCount === 1 ? '' : 's'}.`;
  }

  return {
    resolvedCount,
    totalDecodedResources,
    unsupportedCount,
    compiledNodeCount,
    resEmptyExplanation,
    unsupEmptyExplanation,
  };
}

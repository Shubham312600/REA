import type {
  CompatibilityCheckItem,
  CompatibilityReport,
  CompiledLayoutResult,
  DecodedResourceEntry,
  DecompilerProjectData,
  DevicePreviewProfile,
  DiscoveredPreviewScreen,
  ExtractionReport,
  InspectorProject,
  PreviewDiagnostic,
  PreviewEvidenceSource,
  PreviewIrNode,
  PreviewScreenKind,
  SafeDrawablePreview,
} from '../core/models';
import { formatVersionDisplay } from '../core/format';
import {
  createPreviewDiagnostic,
  mapEvidenceToConfidence,
  PREVIEW_IR_SCHEMA_VERSION,
} from '../features/preview/previewContracts';
import { createResourceResolver, type ResourceResolverIndex } from '../features/preview/resourceResolver';
import { buildResourceColorMap, parseSafeDrawableXml } from '../features/preview/drawablePreview';
import { parseXmlDocumentSafe, type SafeXmlElement } from '../features/preview/xmlLiteParser';
import { defaultPreviewIrCache, fastContentHash, type PreviewIrCache } from '../features/preview/previewCache';
import { analyzeZeroNodeScreen } from '../features/preview/screenDiagnostics';
import {
  buildLayoutDiagnostic,
  evaluateConstraintLayoutDiagnostics,
  resolveWidgetCapability,
} from '../features/preview/rendererRegistry';
import type { PreviewCapabilities } from '../core/providers/previewCapabilities';

export const DEFAULT_DEVICE_PROFILE: DevicePreviewProfile = {
  formFactor: 'COMPACT',
  orientation: 'PORTRAIT',
  effectiveWidthDp: 411,
  effectiveHeightDp: 891,
  densityBucket: 'xxhdpi',
  apiLevel: 35,
  localeTag: 'default',
  nightMode: false,
};

export const FORM_FACTOR_PRESETS: Record<DevicePreviewProfile['formFactor'], { w: number; h: number; label: string }> = {
  COMPACT: { w: 411, h: 891, label: 'Compact Phone (411×891dp)' },
  MEDIUM: { w: 700, h: 840, label: 'Medium Foldable (700×840dp)' },
  EXPANDED: { w: 1024, h: 768, label: 'Expanded Tablet (1024×768dp)' },
};

function extractQualifierFromPath(path: string): string {
  const match = /res\/layout-([^/]+)\//i.exec(path);
  return match ? match[1] : 'default';
}

function layoutStemFromPath(path: string): string {
  return (path.split('/').pop() ?? '').replace(/\.xml$/i, '').toLowerCase();
}

function classNameMatchesComponent(classFqnOrDescriptor: string, componentName: string): boolean {
  const cleanCls = classFqnOrDescriptor
    .replace(/^L/, '')
    .replace(/;$/, '')
    .replace(/\//g, '.')
    .toLowerCase();
  const cleanComp = componentName.replace(/^\./, '').toLowerCase();
  return cleanCls === cleanComp || cleanCls.endsWith(`.${cleanComp}`);
}

function extractSimpleName(name: string): string {
  const noInner = name.includes('/') ? name.slice(name.lastIndexOf('/') + 1) : name;
  return noInner.includes('.') ? noInner.slice(noInner.lastIndexOf('.') + 1) : noInner;
}

function pascalToSnake(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[$]/g, '_')
    .toLowerCase();
}

function bindingClassToLayoutStem(bindingName: string): string | null {
  if (!bindingName.endsWith('Binding')) return null;
  const stem = bindingName.slice(0, -'Binding'.length);
  if (!stem) return null;
  return pascalToSnake(stem);
}

interface NavGraphDestination {
  id: string;
  tag: 'fragment' | 'activity' | 'dialog';
  componentName?: string;
  layoutName?: string;
  label?: string;
  actionTargets: string[];
  graphPath: string;
}

function parseNavigationGraphs(
  xmlDocs: Array<{ path: string; content: string; type: string }>,
): NavGraphDestination[] {
  const results: NavGraphDestination[] = [];
  const navDocs = xmlDocs.filter((d) => d.path.includes('res/navigation/') && d.path.endsWith('.xml'));

  for (const doc of navDocs) {
    const parsed = parseXmlDocumentSafe(doc.content);
    if (!parsed.ok) continue;

    const visit = (el: SafeXmlElement) => {
      if (el.tagName === 'fragment' || el.tagName === 'activity' || el.tagName === 'dialog') {
        const id = (el.attributes['android:id'] ?? '').replace(/^@\+?id\//, '');
        const layoutAttr = el.attributes['tools:layout'] ?? el.attributes['app:layout'] ?? '';
        const layoutName = layoutAttr ? layoutAttr.replace(/^@layout\//, '').toLowerCase() : undefined;
        const actionTargets = el.children
          .filter((c) => c.tagName === 'action')
          .map((c) => (c.attributes['app:destination'] ?? '').replace(/^@\+?id\//, ''))
          .filter(Boolean);

        results.push({
          id: id || `${doc.path}:${el.tagName}`,
          tag: el.tagName,
          componentName: el.attributes['android:name'],
          layoutName,
          label: el.attributes['android:label'],
          actionTargets,
          graphPath: doc.path,
        });
      }
      for (const child of el.children) visit(child);
    };

    visit(parsed.root);
  }
  return results;
}

function collectExplicitLayoutRefs(
  codeText: string,
  layoutByStem: Map<string, Array<{ path: string; content: string }>>,
  layoutByHex: Map<string, Array<{ path: string; content: string }>>,
): {
  explicitStems: Set<string>;
  bindingStems: Set<string>;
  hasComposeSignal: boolean;
} {
  const explicitStems = new Set<string>();
  const bindingStems = new Set<string>();

  // 1) setContentView(R.layout.foo) / inflate(R.layout.foo)
  const rLayoutRe = /(?:setContentView|inflate)\s*\([^)]*?R\.layout\.([A-Za-z0-9_]+)/g;
  let m: RegExpExecArray | null;
  while ((m = rLayoutRe.exec(codeText)) !== null) {
    const stem = m[1].toLowerCase();
    if (layoutByStem.has(stem)) explicitStems.add(stem);
  }

  // 2) setContentView(0x7f......) hex references
  const hexRe = /setContentView\s*\(\s*(0x[0-9a-fA-F]{8})\s*\)/g;
  while ((m = hexRe.exec(codeText)) !== null) {
    const hex = m[1].toLowerCase();
    if (layoutByHex.has(hex)) {
      for (const l of layoutByHex.get(hex)!) {
        explicitStems.add(layoutStemFromPath(l.path));
      }
    }
  }

  // 3) View Binding / Data Binding references (e.g., ActivityMainBinding.inflate / DataBindingUtil.setContentView)
  const bindingRe = /\b([A-Z][A-Za-z0-9_]*Binding)\.(?:inflate|bind)\b/g;
  while ((m = bindingRe.exec(codeText)) !== null) {
    const stem = bindingClassToLayoutStem(m[1]);
    if (stem && layoutByStem.has(stem)) bindingStems.add(stem);
  }

  // 4) Compose static metadata candidates
  const hasComposeSignal =
    /androidx\/compose|androidx\.compose|setContent\s*\(|ComposeView|@Composable|Composer;/.test(codeText);

  return { explicitStems, bindingStems, hasComposeSignal };
}

function makeScreenEvidenceConfidence(source: PreviewEvidenceSource): 'HIGH' | 'INFERRED' {
  return source === 'INFERRED_RELATIONSHIP' || source === 'SYNTHETIC_PLACEHOLDER' ? 'INFERRED' : 'HIGH';
}

/**
 * Deterministic single-pass screen discovery ordered by spec §5.2 confidence:
 * 1) Manifest launcher/declared Activities
 * 2) Explicit setContentView / inflate R.layout or hex references
 * 3) Static Fragment references
 * 4) Navigation graph destinations (res/navigation/*.xml)
 * 5) View Binding / Data Binding generated references
 * 6) Compose entry-point candidates (static metadata only)
 * 7) Unlinked layout XML (LAYOUT_ONLY)
 * 8) Naming heuristics (explicitly marked LOW confidence / INFERRED_RELATIONSHIP)
 */
export function discoverPreviewScreens(
  extraction: ExtractionReport | null,
  decompilerData: DecompilerProjectData | null,
): DiscoveredPreviewScreen[] {
  const screens: DiscoveredPreviewScreen[] = [];
  if (!extraction) return screens;

  const xmlDocs = decompilerData?.xmlDocuments ?? [];
  const layouts = xmlDocs.filter((d) => d.type === 'layout' || d.path.startsWith('res/layout'));
  const resources = decompilerData?.resources ?? [];
  const classes = decompilerData?.classes ?? [];
  const manifestComponents = extraction.manifestOverview?.components.filter((c) => c.kind === 'activity') ?? [];

  // Single-pass indices for large APKs
  const layoutByStem = new Map<string, Array<{ path: string; content: string }>>();
  for (const l of layouts) {
    const stem = layoutStemFromPath(l.path);
    const list = layoutByStem.get(stem);
    if (list) list.push(l);
    else layoutByStem.set(stem, [l]);
  }

  const layoutByHex = new Map<string, Array<{ path: string; content: string }>>();
  for (const r of resources) {
    if (r.type === 'layout') {
      const stem = r.name.toLowerCase();
      const matched = layoutByStem.get(stem);
      if (matched && matched.length > 0) {
        layoutByHex.set(r.resourceIdHex.toLowerCase(), matched);
      }
    }
  }

  const navDestinations = parseNavigationGraphs(xmlDocs);
  const linkedLayoutPaths = new Set<string>();
  const addedScreenIds = new Set<string>();

  const pushUnique = (screen: DiscoveredPreviewScreen) => {
    if (addedScreenIds.has(screen.id)) return;
    addedScreenIds.add(screen.id);
    screens.push(screen);
  };

  // Pre-scan classes once for explicit layout refs, bindings, fragments & Compose signals
  const classSignals = classes.map((cls) => {
    const combined = `${cls.javaLikeCode}\n${cls.smaliCode}`;
    const refs = collectExplicitLayoutRefs(combined, layoutByStem, layoutByHex);
    const isFragment =
      /Fragment;|androidx\.fragment|android\.app\.Fragment/.test(
        `${cls.superClassDescriptor ?? ''} ${combined}`,
      );
    return { cls, ...refs, isFragment };
  });

  // 1 & 2 & 5 & 6 & 8: Declared Manifest Activities
  for (const act of manifestComponents) {
    const simpleAct = extractSimpleName(act.name);
    const snakeAct = pascalToSnake(simpleAct.replace(/Activity$/i, ''));
    const matchingSignals = classSignals.filter(
      (s) => classNameMatchesComponent(s.cls.descriptor, act.name) ||
             classNameMatchesComponent(s.cls.effectiveDisplayName, act.name),
    );

    let linkedAny = false;

    for (const sig of matchingSignals) {
      // Tier 2: Explicit setContentView / hex ID
      for (const stem of sig.explicitStems) {
        const matches = layoutByStem.get(stem) ?? [];
        for (const l of matches) {
          linkedAny = true;
          linkedLayoutPaths.add(l.path);
          pushUnique({
            id: `scr_act_${act.name}::${l.path}`,
            title: simpleAct,
            subtitle: l.path,
            layoutPath: l.path,
            activityName: act.name,
            isLauncher: act.isLauncher,
            sourceKind: 'MANIFEST_LINKED',
            confidence: 'HIGH',
            confidenceLevel: mapEvidenceToConfidence('STATIC_CODE_REFERENCE'),
            evidenceSource: 'STATIC_CODE_REFERENCE',
            qualifierLabel: extractQualifierFromPath(l.path),
            kind: 'ACTIVITY',
            discoveryMethod: 'Manifest Activity + explicit setContentView/inflate reference',
            evidence: [
              `AndroidManifest.xml declares activity ${act.name}`,
              `Class ${sig.cls.effectiveDisplayName} references layout "${stem}"`,
            ],
            compilationStatus: 'PENDING',
          });
        }
      }

      // Tier 5: View Binding / Data Binding
      for (const stem of sig.bindingStems) {
        const matches = layoutByStem.get(stem) ?? [];
        for (const l of matches) {
          linkedAny = true;
          linkedLayoutPaths.add(l.path);
          pushUnique({
            id: `scr_act_${act.name}::${l.path}`,
            title: simpleAct,
            subtitle: l.path,
            layoutPath: l.path,
            activityName: act.name,
            isLauncher: act.isLauncher,
            sourceKind: 'MANIFEST_LINKED',
            confidence: 'HIGH',
            confidenceLevel: mapEvidenceToConfidence('STATIC_CODE_REFERENCE'),
            evidenceSource: 'STATIC_CODE_REFERENCE',
            qualifierLabel: extractQualifierFromPath(l.path),
            kind: 'ACTIVITY',
            discoveryMethod: 'Manifest Activity + ViewBinding/DataBinding reference',
            evidence: [
              `AndroidManifest.xml declares activity ${act.name}`,
              `Binding class maps deterministically to ${l.path}`,
            ],
            compilationStatus: 'PENDING',
          });
        }
      }

      // Tier 6: Compose entry-point candidate (static metadata only)
      if (!linkedAny && sig.hasComposeSignal) {
        linkedAny = true;
        pushUnique({
          id: `scr_compose_${act.name}`,
          title: `${simpleAct} (Compose)`,
          subtitle: `${act.name} — runtime rendering required`,
          layoutPath: '',
          activityName: act.name,
          isLauncher: act.isLauncher,
          sourceKind: 'MANIFEST_LINKED',
          confidence: 'INFERRED',
          confidenceLevel: mapEvidenceToConfidence('COMPOSE_STATIC_METADATA'),
          evidenceSource: 'COMPOSE_STATIC_METADATA',
          qualifierLabel: 'default',
          kind: 'COMPOSE_DESTINATION',
          discoveryMethod: 'Compose static metadata detected in Activity class',
          evidence: [
            `AndroidManifest.xml declares activity ${act.name}`,
            `Static Compose reference detected in ${sig.cls.effectiveDisplayName}`,
          ],
          unsupportedFeatures: ['Jetpack Compose UI is generated at runtime and cannot be executed statically.'],
          compilationStatus: 'RUNTIME_REQUIRED',
        });
      }
    }

    // Tier 8: Low-confidence naming heuristic fallback (explicitly marked INFERRED_RELATIONSHIP / LOW)
    if (!linkedAny) {
      const heuristicMatches = layouts.filter((l) => {
        const lStem = layoutStemFromPath(l.path);
        return (
          lStem === `activity_${snakeAct}` ||
          lStem === `screen_${snakeAct}` ||
          lStem === snakeAct
        );
      });
      for (const l of heuristicMatches) {
        linkedAny = true;
        linkedLayoutPaths.add(l.path);
        pushUnique({
          id: `scr_heur_${act.name}::${l.path}`,
          title: simpleAct,
          subtitle: `${l.path} (heuristic match)`,
          layoutPath: l.path,
          activityName: act.name,
          isLauncher: act.isLauncher,
          sourceKind: 'MANIFEST_LINKED',
          confidence: 'INFERRED',
          confidenceLevel: mapEvidenceToConfidence('INFERRED_RELATIONSHIP'),
          evidenceSource: 'INFERRED_RELATIONSHIP',
          qualifierLabel: extractQualifierFromPath(l.path),
          kind: 'ACTIVITY',
          discoveryMethod: 'Filename naming heuristic (NOT proof of code linkage)',
          evidence: [
            `AndroidManifest.xml declares activity ${act.name}`,
            `Heuristic matched layout filename "${layoutStemFromPath(l.path)}"`,
          ],
          compilationStatus: 'PENDING',
        });
      }
    }

    // Ensure launcher / declared Activity with no matching layout still appears honestly
    if (!linkedAny && act.isLauncher) {
      pushUnique({
        id: `scr_manifest_${act.name}`,
        title: simpleAct,
        subtitle: `${act.name} (no decoded layout linked)`,
        layoutPath: '',
        activityName: act.name,
        isLauncher: true,
        sourceKind: 'MANIFEST_LINKED',
        confidence: 'HIGH',
        confidenceLevel: mapEvidenceToConfidence('MANIFEST'),
        evidenceSource: 'MANIFEST',
        qualifierLabel: 'default',
        kind: 'ACTIVITY',
        discoveryMethod: 'Manifest launcher Activity declaration',
        evidence: [`AndroidManifest.xml marks ${act.name} as MAIN/LAUNCHER`],
        unsupportedFeatures: ['No decoded XML layout could be linked to this launcher Activity.'],
        compilationStatus: 'PARTIAL',
      });
    }
  }

  // Tier 3: Statically identifiable Fragments
  for (const sig of classSignals) {
    if (!sig.isFragment) continue;
    const stems = new Set([...sig.explicitStems, ...sig.bindingStems]);
    for (const stem of stems) {
      const matches = layoutByStem.get(stem) ?? [];
      for (const l of matches) {
        linkedLayoutPaths.add(l.path);
        const fTitle = extractSimpleName(sig.cls.effectiveDisplayName);
        pushUnique({
          id: `scr_frag_${sig.cls.classId}::${l.path}`,
          title: fTitle,
          subtitle: l.path,
          layoutPath: l.path,
          activityName: sig.cls.effectiveDisplayName,
          isLauncher: false,
          sourceKind: 'MANIFEST_LINKED',
          confidence: makeScreenEvidenceConfidence('STATIC_CODE_REFERENCE'),
          confidenceLevel: mapEvidenceToConfidence('STATIC_CODE_REFERENCE'),
          evidenceSource: 'STATIC_CODE_REFERENCE',
          qualifierLabel: extractQualifierFromPath(l.path),
          kind: 'FRAGMENT',
          discoveryMethod: 'Static Fragment class layout/binding reference',
          evidence: [`Fragment class ${sig.cls.effectiveDisplayName} references ${l.path}`],
          compilationStatus: 'PENDING',
        });
      }
    }
  }

  // Tier 4: Navigation Graph Destinations
  for (const dest of navDestinations) {
    const matchedLayouts = dest.layoutName ? (layoutByStem.get(dest.layoutName) ?? []) : [];
    const kind: PreviewScreenKind =
      dest.tag === 'dialog' ? 'DIALOG' : dest.tag === 'fragment' ? 'FRAGMENT' : 'ACTIVITY';
    if (matchedLayouts.length > 0) {
      for (const l of matchedLayouts) {
        linkedLayoutPaths.add(l.path);
        pushUnique({
          id: `scr_nav_${dest.id}::${l.path}`,
          title: dest.label || extractSimpleName(dest.componentName || dest.id),
          subtitle: `${l.path} (${dest.graphPath})`,
          layoutPath: l.path,
          activityName: dest.componentName,
          isLauncher: false,
          sourceKind: 'MANIFEST_LINKED',
          confidence: 'HIGH',
          confidenceLevel: mapEvidenceToConfidence('NAVIGATION_GRAPH'),
          evidenceSource: 'NAVIGATION_GRAPH',
          qualifierLabel: extractQualifierFromPath(l.path),
          kind,
          discoveryMethod: `Navigation graph destination in ${dest.graphPath}`,
          evidence: [
            `${dest.graphPath} declares <${dest.tag} android:id="@+id/${dest.id}">`,
            `Layout hint points to ${l.path}`,
          ],
          navigationTargetIds: dest.actionTargets.length > 0 ? dest.actionTargets : undefined,
          compilationStatus: 'PENDING',
        });
      }
    }
  }

  // Tier 7: Remaining unlinked layout XML files (LAYOUT_ONLY)
  for (const layout of layouts) {
    if (linkedLayoutPaths.has(layout.path)) continue;
    const fileName = layout.path.split('/').pop() ?? layout.path;
    const stem = fileName.replace(/\.xml$/i, '');
    const kind: PreviewScreenKind = stem.toLowerCase().includes('dialog') ? 'DIALOG' : 'LAYOUT_ONLY';
    pushUnique({
      id: `scr_xml_${layout.path}`,
      title: stem,
      subtitle: layout.path,
      layoutPath: layout.path,
      isLauncher: false,
      sourceKind: 'LAYOUT_XML_ONLY',
      confidence: 'HIGH',
      confidenceLevel: mapEvidenceToConfidence('DECODED_XML_LAYOUT'),
      evidenceSource: 'DECODED_XML_LAYOUT',
      qualifierLabel: extractQualifierFromPath(layout.path),
      kind,
      discoveryMethod: 'Standalone decoded layout XML',
      evidence: [`Decoded XML artifact ${layout.path}`],
      compilationStatus: 'PENDING',
    });
  }

  screens.sort((a, b) => {
    if (a.isLauncher !== b.isLauncher) return a.isLauncher ? -1 : 1;
    const confRank = (c?: string) => (c === 'HIGH' ? 0 : c === 'MEDIUM' ? 1 : 2);
    const rankDiff = confRank(a.confidenceLevel) - confRank(b.confidenceLevel);
    if (rankDiff !== 0) return rankDiff;
    if (a.sourceKind !== b.sourceKind) return a.sourceKind === 'MANIFEST_LINKED' ? -1 : 1;
    return a.title.localeCompare(b.title);
  });

  return screens;
}

function parseDpNumber(raw?: string): number | undefined {
  if (!raw) return undefined;
  const m = /^(-?\d+(?:\.\d+)?)\s*(?:dp|dip|sp|px)?$/i.exec(raw.trim());
  if (!m) return undefined;
  return Number(m[1]);
}

function parseFloatNum(raw?: string): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) ? n : undefined;
}

function classifyInteractionDescriptor(
  simpleTag: string,
  staticDestination?: string,
): PreviewIrNode['interactionDescriptor'] {
  if (simpleTag === 'Button' || simpleTag === 'ImageButton' || simpleTag === 'FloatingActionButton' || simpleTag === 'Chip') {
    return { kind: 'BUTTON', staticDestination };
  }
  if (simpleTag === 'EditText' || simpleTag === 'TextInputEditText' || simpleTag === 'AutoCompleteTextView') {
    return { kind: 'INPUT' };
  }
  if (simpleTag === 'CheckBox' || simpleTag === 'RadioButton' || simpleTag === 'Switch' || simpleTag === 'SwitchCompat' || simpleTag === 'SwitchMaterial') {
    return { kind: 'TOGGLE' };
  }
  if (simpleTag === 'SeekBar' || simpleTag === 'Slider') {
    return { kind: 'SEEK' };
  }
  if (simpleTag === 'Spinner') {
    return { kind: 'SPINNER' };
  }
  if (simpleTag === 'TabLayout' || simpleTag === 'ViewPager' || simpleTag === 'ViewPager2') {
    return { kind: 'TAB' };
  }
  if (simpleTag === 'RecyclerView' || simpleTag === 'ListView') {
    return { kind: 'LIST' };
  }
  if (simpleTag === 'ScrollView' || simpleTag === 'NestedScrollView' || simpleTag === 'HorizontalScrollView') {
    return { kind: 'SCROLL' };
  }
  return { kind: 'NONE' };
}

export interface CompileLayoutOptions {
  resolver?: ResourceResolverIndex;
  drawableXmlByPath?: Map<string, string>;
  staticNavByNodeId?: Map<string, string>;
  extraction?: ExtractionReport | null;
  decompilerData?: DecompilerProjectData | null;
  splitCount?: number;
  signal?: AbortSignal;
}

export function compileLayoutToIr(
  screen: DiscoveredPreviewScreen,
  rawXml: string,
  resources: DecodedResourceEntry[],
  profile: DevicePreviewProfile,
  options?: CompileLayoutOptions,
): CompiledLayoutResult {
  const diagnostics: PreviewDiagnostic[] = [];
  const usedQualifiers = new Set<string>([screen.qualifierLabel]);
  const resolver = options?.resolver ?? createResourceResolver(resources);
  const resourceColorMap = buildResourceColorMap(resources);
  const resolveDrawableColor = (ref: string) => resourceColorMap.get(ref);
  let nodeCounter = 0;

  if (options?.signal?.aborted) {
    diagnostics.push(
      createPreviewDiagnostic(
        'PREVIEW_CANCELLED',
        'Layout IR compilation was cancelled before parsing started.',
      ),
    );
    return {
      screen: { ...screen, compilationStatus: 'PENDING' },
      root: null,
      rawXml: rawXml ?? '',
      diagnostics,
      nodeCount: 0,
      usedQualifiers: Array.from(usedQualifiers),
      zeroNodeReason: 'CANCELLED',
      schemaVersion: PREVIEW_IR_SCHEMA_VERSION,
    };
  }

  if (!rawXml || !rawXml.trim()) {
    const analysis = analyzeZeroNodeScreen({
      screen,
      rawXml: rawXml ?? '',
      extraction: options?.extraction ?? null,
      decompilerData: options?.decompilerData ?? (resources.length > 0 || options?.extraction ? {
        job: {
          jobId: 'inline',
          projectId: options?.extraction?.projectId ?? '',
          cacheKey: 'inline',
          providerId: 'inline',
          providerVersion: '1',
          extractionVersion: options?.extraction?.extractionVersion ?? 1,
          activeMappingSha256: null,
          status: 'COMPLETED',
          completedAtEpochMs: 0,
          totalDexCount: 0,
          totalClassCount: 0,
          decompiledClassCount: 0,
          totalMethodCount: 0,
          decodedResourceCount: resources.length,
          cacheHit: false,
          warnings: [],
        },
        classes: [],
        resources,
        xmlDocuments: [],
        dexVersions: [],
      } : null),
      splitCount: options?.splitCount ?? 1,
    });

    if (screen.kind === 'COMPOSE_DESTINATION') {
      diagnostics.push(
        createPreviewDiagnostic(
          'PREVIEW_COMPOSE_RUNTIME_REQUIRED',
          analysis.explanation,
        ),
      );
    } else if (analysis.reason === 'NO_DECOMPILER_DATA') {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_DECOMPILER_REQUIRED', analysis.explanation));
    } else if (analysis.reason === 'LAYOUT_XML_EMPTY') {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_EMPTY_XML', analysis.explanation));
    } else if (analysis.reason === 'MISSING_SPLIT_RESOURCES') {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_SPLIT_RESOURCE_MISSING', analysis.explanation));
      diagnostics.push(createPreviewDiagnostic('PREVIEW_NO_LAYOUT_LINKED', analysis.headline));
    } else if (analysis.reason === 'MISSING_RESOURCES_TABLE') {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_MISSING_RESOURCES', analysis.explanation));
      diagnostics.push(createPreviewDiagnostic('PREVIEW_NO_LAYOUT_LINKED', analysis.headline));
    } else if (analysis.reason === 'BINARY_XML_DECODE_FAILED') {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_BINARY_XML_ERROR', analysis.explanation));
    } else if (analysis.reason === 'RESOURCE_UNRESOLVED') {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_RESOURCE_UNRESOLVED', analysis.explanation));
    } else if (analysis.reason === 'THEME_OR_SPLASH_BACKGROUND') {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_THEME_SPLASH_ONLY', analysis.explanation));
    } else if (analysis.reason === 'PROGRAMMATIC_VIEW_UI') {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_PROGRAMMATIC_UI', analysis.explanation));
    } else if (analysis.reason === 'LAYOUT_XML_MISSING') {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_NO_LAYOUTS', analysis.explanation));
    } else if (analysis.reason === 'CANCELLED') {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_CANCELLED', analysis.explanation));
    } else {
      diagnostics.push(createPreviewDiagnostic('PREVIEW_NO_LAYOUT_LINKED', analysis.explanation));
    }

    return {
      screen: {
        ...screen,
        compilationStatus: screen.kind === 'COMPOSE_DESTINATION' ? 'RUNTIME_REQUIRED' : 'PARTIAL',
      },
      root: null,
      rawXml: rawXml ?? '',
      diagnostics,
      nodeCount: 0,
      usedQualifiers: Array.from(usedQualifiers),
      zeroNodeReason: analysis.reason,
      schemaVersion: PREVIEW_IR_SCHEMA_VERSION,
    };
  }

  try {
    const parsed = parseXmlDocumentSafe(rawXml);
    if (!parsed.ok) {
      diagnostics.push(
        createPreviewDiagnostic(
          'PREVIEW_MALFORMED_XML',
          `Decoded XML could not be parsed safely: ${parsed.reason}`,
          undefined,
          undefined,
          {
            stage: 'PARSE',
            sourceLocation: { layoutPath: screen.layoutPath || undefined },
            recoveryAction: screen.layoutPath
              ? { label: 'Open Source XML', target: 'EXPLORER_XML', targetId: `xml:${screen.layoutPath}` }
              : { label: 'Inspect Raw XML', target: 'RAW_XML' },
          },
        ),
      );
      return {
        screen: { ...screen, compilationStatus: 'ERROR' },
        root: null,
        rawXml,
        diagnostics,
        nodeCount: 0,
        usedQualifiers: Array.from(usedQualifiers),
        zeroNodeReason: 'MALFORMED_XML',
        schemaVersion: PREVIEW_IR_SCHEMA_VERSION,
      };
    }

    const resolveAttr = (
      val: string | undefined,
      nodeId: string,
      label: string,
      diagIds: string[],
      sourceLine?: number,
      tag?: string,
    ) => {
      if (!val) return null;
      const res = resolver.resolve(val, profile);
      const location = { layoutPath: screen.layoutPath || undefined, line: sourceLine, tag, nodeId };
      if (res.selectedQualifier) usedQualifiers.add(res.selectedQualifier);
      if (res.unsupportedQualifiers && res.unsupportedQualifiers.length > 0) {
        const d = createPreviewDiagnostic(
          'PREVIEW_PROFILE_UNSUPPORTED',
          `Fallback qualifier/theme used for ${label} (${val}): ${res.unsupportedQualifiers.join(', ')}.`,
          nodeId,
          undefined,
          {
            stage: 'RESOURCE_RESOLVE',
            sourceLocation: location,
            recoveryAction: { label: 'Theme / Resources', target: 'RESOURCES_TAB' },
          },
        );
        diagIds.push(d.code);
        diagnostics.push(d);
      }
      if (res.cycleDetected) {
        const d = createPreviewDiagnostic(
          'PREVIEW_RESOURCE_CYCLE',
          `Resource alias cycle stopped while resolving ${val} on ${label}.`,
          nodeId,
          undefined,
          {
            stage: 'RESOURCE_RESOLVE',
            sourceLocation: location,
            recoveryAction: { label: 'Theme / Resources', target: 'RESOURCES_TAB' },
          },
        );
        diagIds.push(d.code);
        diagnostics.push(d);
      } else if (res.missing) {
        const d = createPreviewDiagnostic(
          'PREVIEW_RESOURCE_MISSING',
          `Unresolved resource ${val} for ${label}.`,
          nodeId,
          undefined,
          {
            stage: 'RESOURCE_RESOLVE',
            sourceLocation: location,
            recoveryAction: { label: 'Theme / Resources', target: 'RESOURCES_TAB' },
          },
        );
        diagIds.push(d.code);
        diagnostics.push(d);
      }
      return res;
    };

    const walk = (el: SafeXmlElement, parentId: string | null): PreviewIrNode => {
      const id = `node_${nodeCounter++}`;
      const tag = el.tagName;
      const simpleTag = tag.includes('.') ? tag.slice(tag.lastIndexOf('.') + 1) : tag;
      const attrs = el.attributes;
      const diagIds: string[] = [];

      const evidence: Record<string, PreviewEvidenceSource> = {
        tag: 'DECODED_XML_LAYOUT',
      };

      const sourceLine = el.sourceLine;
      const resText = resolveAttr(attrs['android:text'] ?? attrs['tools:text'], id, `${simpleTag}.text`, diagIds, sourceLine, tag);
      if (resText) evidence.text = resText.source;

      const resHint = resolveAttr(attrs['android:hint'], id, `${simpleTag}.hint`, diagIds, sourceLine, tag);
      if (resHint) evidence.hint = resHint.source;

      const resBg = resolveAttr(
        attrs['android:background'] ?? attrs['app:cardBackgroundColor'],
        id,
        `${simpleTag}.background`,
        diagIds,
        sourceLine,
        tag,
      );
      if (resBg) evidence.background = resBg.source;

      const resColor = resolveAttr(attrs['android:textColor'], id, `${simpleTag}.textColor`, diagIds, sourceLine, tag);
      if (resColor) evidence.textColor = resColor.source;

      const resHintColor = resolveAttr(attrs['android:textColorHint'], id, `${simpleTag}.hintColor`, diagIds, sourceLine, tag);
      if (resHintColor) evidence.hintColor = resHintColor.source;

      const resTint = resolveAttr(attrs['app:tint'] ?? attrs['android:tint'], id, `${simpleTag}.tint`, diagIds, sourceLine, tag);
      if (resTint) evidence.tint = resTint.source;

      const resSrc = resolveAttr(attrs['android:src'] ?? attrs['app:srcCompat'], id, `${simpleTag}.src`, diagIds, sourceLine, tag);
      if (resSrc) evidence.src = resSrc.source;

      const resContentDesc = resolveAttr(attrs['android:contentDescription'], id, `${simpleTag}.contentDescription`, diagIds, sourceLine, tag);
      if (resContentDesc) evidence.contentDescription = resContentDesc.source;

      const resEntries = resolveAttr(attrs['android:entries'], id, `${simpleTag}.entries`, diagIds, sourceLine, tag);
      const parsedEntries = resEntries?.value
        ? resEntries.value.split(/[|,]/).map((s) => s.trim()).filter(Boolean)
        : undefined;

      // Safe drawable preview metadata for background/src when XML drawable is stored
      let drawablePreview: SafeDrawablePreview | undefined;
      const candidatePath =
        (resBg?.value?.startsWith('res/') ? resBg.value : undefined) ??
        (resSrc?.value?.startsWith('res/') ? resSrc.value : undefined);
      if (candidatePath && options?.drawableXmlByPath?.has(candidatePath)) {
        drawablePreview =
          parseSafeDrawableXml(options.drawableXmlByPath.get(candidatePath)!, {
            resolveColor: resolveDrawableColor,
          }) ?? undefined;
      }

      const capability = resolveWidgetCapability(tag);
      const isComposeTag = Boolean(capability.isCompose);
      const isUnsupported = capability.isUnsupported;
      const nodeLocation = {
        layoutPath: screen.layoutPath || undefined,
        line: sourceLine,
        tag,
        nodeId: id,
      };

      if (isComposeTag) {
        const d = createPreviewDiagnostic(
          'PREVIEW_COMPOSE_RUNTIME_REQUIRED',
          `${tag} renders Jetpack Compose UI at runtime; static preview shows an inert placeholder.`,
          id,
          undefined,
          {
            stage: 'REGISTRY',
            sourceLocation: nodeLocation,
            recoveryAction: { label: 'Actual Android Execution', target: 'ACTUAL_PREVIEW' },
          },
        );
        diagIds.push(d.code);
        diagnostics.push(d);
      } else if (isUnsupported) {
        const d = createPreviewDiagnostic(
          'PREVIEW_UNSUPPORTED_WIDGET',
          `${tag} requires Android runtime rendering or custom code; shown as an inert placeholder so siblings stay visible.`,
          id,
          undefined,
          {
            stage: 'REGISTRY',
            sourceLocation: nodeLocation,
            recoveryAction:
              capability.sourceLinkHint === 'EXPLORER_CLASS'
                ? { label: 'Actual Android Execution', target: 'ACTUAL_PREVIEW' }
                : { label: 'Inspect Raw XML', target: 'RAW_XML' },
          },
        );
        diagIds.push(d.code);
        diagnostics.push(d);
      }

      const rawId = attrs['android:id']?.replace(/^@\+?id\//, '');
      const staticDestination = rawId ? options?.staticNavByNodeId?.get(rawId) : undefined;
      const inferredNav = staticDestination
        ? `Static destination: ${staticDestination}`
        : undefined;

      const basePadding = parseDpNumber(attrs['android:padding']);
      const baseMargin = parseDpNumber(attrs['android:layout_margin']);

      // Isolate each child so a single broken widget never hides its siblings
      const children: PreviewIrNode[] = el.children.map((child) => {
        try {
          return walk(child, id);
        } catch (childErr) {
          const fallbackId = `node_${nodeCounter++}`;
          const msg = `Isolated compilation failure on <${child.tagName}>: ${childErr instanceof Error ? childErr.message : 'unknown error'}`;
          diagnostics.push(
            buildLayoutDiagnostic({
              severity: 'ERROR',
              code: 'PREVIEW_RENDERER_ERROR',
              stage: 'COMPILATION',
              nodeId: fallbackId,
              message: msg,
              recovery: 'Inspect the failing tag in Raw XML; sibling widgets remain visible.',
              sourceLocation: {
                layoutPath: screen.layoutPath || undefined,
                line: child.sourceLine,
                tag: child.tagName,
                nodeId: fallbackId,
              },
              recoveryAction: { label: 'Inspect Raw XML', target: 'RAW_XML' },
            }),
          );
          return {
            id: fallbackId,
            parentId: id,
            tag: child.tagName,
            displayLabel: `${child.tagName} (isolated error)`,
            attributes: child.attributes,
            resolvedProps: {},
            evidence: { tag: 'DECODED_XML_LAYOUT' },
            isUnsupported: true,
            unsupportedReason: msg,
            diagnosticIds: ['PREVIEW_RENDERER_ERROR'],
            sourceLine: child.sourceLine,
            rendererId: 'custom_view_placeholder',
            supportTier: 'PLACEHOLDER',
            approximationLimits: ['Isolated after a compilation error so siblings remain rendered.'],
            children: [],
          };
        }
      });

      if (capability.rendererKey === 'constraint' && children.length > 0) {
        const constraintDiags = evaluateConstraintLayoutDiagnostics({
          layoutPath: screen.layoutPath || undefined,
          children: children.map((c) => ({
            nodeId: c.id,
            tag: c.tag,
            sourceLine: c.sourceLine,
            attributes: c.attributes,
          })),
        });
        for (const cd of constraintDiags) {
          diagnostics.push(cd);
          const targetChild = children.find((c) => c.id === cd.nodeId);
          if (targetChild) {
            targetChild.diagnosticIds = [...(targetChild.diagnosticIds ?? []), cd.code];
          }
        }
      }

      return {
        id,
        parentId,
        resourceId: attrs['android:id'],
        tag,
        displayLabel: rawId ? `${simpleTag} (${rawId})` : simpleTag,
        attributes: attrs,
        resolvedProps: {
          text: resText?.value,
          hint: resHint?.value,
          background: resBg?.value,
          textColor: resColor?.value,
          hintColor: resHintColor?.value,
          tint: resTint?.value,
          alpha: parseFloatNum(attrs['android:alpha']),
          textSizeDp: parseDpNumber(attrs['android:textSize']),
          textStyle: attrs['android:textStyle'],
          fontFamily: attrs['android:fontFamily'],
          maxLines: parseFloatNum(attrs['android:maxLines']),
          widthMode: attrs['android:layout_width'],
          heightMode: attrs['android:layout_height'],
          weight: parseFloatNum(attrs['android:layout_weight']),
          orientation: attrs['android:orientation'] === 'horizontal' ? 'horizontal' : 'vertical',
          paddingDp: basePadding,
          paddingTopDp: parseDpNumber(attrs['android:paddingTop'] ?? attrs['android:paddingVertical']) ?? basePadding,
          paddingRightDp: parseDpNumber(attrs['android:paddingRight'] ?? attrs['android:paddingEnd'] ?? attrs['android:paddingHorizontal']) ?? basePadding,
          paddingBottomDp: parseDpNumber(attrs['android:paddingBottom'] ?? attrs['android:paddingVertical']) ?? basePadding,
          paddingLeftDp: parseDpNumber(attrs['android:paddingLeft'] ?? attrs['android:paddingStart'] ?? attrs['android:paddingHorizontal']) ?? basePadding,
          marginDp: baseMargin,
          marginTopDp: parseDpNumber(attrs['android:layout_marginTop'] ?? attrs['android:layout_marginVertical']) ?? baseMargin,
          marginRightDp: parseDpNumber(attrs['android:layout_marginRight'] ?? attrs['android:layout_marginEnd'] ?? attrs['android:layout_marginHorizontal']) ?? baseMargin,
          marginBottomDp: parseDpNumber(attrs['android:layout_marginBottom'] ?? attrs['android:layout_marginVertical']) ?? baseMargin,
          marginLeftDp: parseDpNumber(attrs['android:layout_marginLeft'] ?? attrs['android:layout_marginStart'] ?? attrs['android:layout_marginHorizontal']) ?? baseMargin,
          cornerRadiusDp: parseDpNumber(attrs['app:cardCornerRadius'] ?? attrs['app:cornerRadius']),
          elevationDp: parseDpNumber(attrs['android:elevation'] ?? attrs['app:cardElevation']),
          src: resSrc?.value ?? attrs['android:src'] ?? attrs['app:srcCompat'],
          contentDescription: resContentDesc?.value,
          gravity: attrs['android:gravity'],
          visibility: attrs['android:visibility'],
          enabled: attrs['android:enabled'] === 'false' ? false : true,
          checked: attrs['android:checked'] === 'true',
          progress: parseFloatNum(attrs['android:progress']),
          maxProgress: parseFloatNum(attrs['android:max']),
          entries: parsedEntries,
          themeStyleName: attrs['style'] ?? attrs['android:theme'],
          drawablePreview,
          layoutId: rawId,
        },
        evidence,
        isUnsupported,
        unsupportedReason: isComposeTag
          ? 'Jetpack Compose UI requires Android runtime rendering.'
          : isUnsupported
          ? capability.approximationLimits[0] ?? 'Custom or runtime-backed view isolated from static execution.'
          : undefined,
        inferredNavigationTarget: inferredNav,
        interactionDescriptor: classifyInteractionDescriptor(simpleTag, staticDestination),
        diagnosticIds: diagIds.length > 0 ? diagIds : undefined,
        sourceLine,
        rendererId: capability.id,
        supportTier: capability.supportTier,
        approximationLimits: [...capability.approximationLimits],
        children,
      };
    };

    const root = walk(parsed.root, null);
    const hasError = diagnostics.some((d) => d.severity === 'ERROR');
    const hasWarn = diagnostics.some((d) => d.severity === 'WARN');

    return {
      screen: {
        ...screen,
        compilationStatus: hasError ? 'ERROR' : hasWarn ? 'PARTIAL' : 'READY',
      },
      root,
      rawXml,
      diagnostics,
      nodeCount: nodeCounter,
      usedQualifiers: Array.from(usedQualifiers),
      schemaVersion: PREVIEW_IR_SCHEMA_VERSION,
    };
  } catch (err) {
    diagnostics.push(
      createPreviewDiagnostic(
        'PREVIEW_RENDERER_ERROR',
        `Unexpected error while compiling layout IR: ${err instanceof Error ? err.message : 'unknown error'}`,
      ),
    );
    return {
      screen: { ...screen, compilationStatus: 'ERROR' },
      root: null,
      rawXml,
      diagnostics,
      nodeCount: 0,
      usedQualifiers: Array.from(usedQualifiers),
      zeroNodeReason: 'UNEXPECTED_COMPILER_ERROR',
      schemaVersion: PREVIEW_IR_SCHEMA_VERSION,
    };
  }
}

/**
 * Compiles a layout XML with bounded LRU caching keyed by project ID, APK hash,
 * layout content hash, resource signature, device profile, and schema version.
 */
export function compileLayoutToIrCached(params: {
  projectId: string;
  apkSha256: string;
  screen: DiscoveredPreviewScreen;
  rawXml: string;
  resources: DecodedResourceEntry[];
  profile: DevicePreviewProfile;
  options?: CompileLayoutOptions;
  cache?: PreviewIrCache;
}): CompiledLayoutResult {
  const cache = params.cache ?? defaultPreviewIrCache;
  const resourceSignature = fastContentHash(
    params.resources.map((r) => `${r.resourceIdHex}:${r.qualifier}:${r.value}`).join('|'),
  );
  const key = cache.buildKey({
    projectId: params.projectId,
    apkSha256: params.apkSha256,
    layoutXml: params.rawXml,
    resourceSignature,
    profile: params.profile,
    schemaVersion: PREVIEW_IR_SCHEMA_VERSION,
  });

  const cached = cache.get(key);
  if (cached) return cached;

  const compiled = compileLayoutToIr(
    params.screen,
    params.rawXml,
    params.resources,
    params.profile,
    params.options,
  );
  const stamped: CompiledLayoutResult = {
    ...compiled,
    cacheKey: key,
    cacheHit: false,
    schemaVersion: PREVIEW_IR_SCHEMA_VERSION,
  };
  cache.set(key, stamped);
  return stamped;
}

export function buildCompatibilityReport(
  project: InspectorProject,
  extraction: ExtractionReport | null,
  capabilities?: PreviewCapabilities | null,
): CompatibilityReport {
  const manifest = extraction?.manifestOverview ?? null;
  const minSdk = manifest?.minSdkVersion ?? project.minSdkVersion;
  const targetSdk = manifest?.targetSdkVersion ?? project.targetSdkVersion;
  const hasLauncher = manifest?.components.some((c) => c.isLauncher) ?? false;
  const resizeable = manifest?.resizeableActivity ?? true;
  const permissions = manifest?.permissions ?? [];

  const isNative = capabilities?.hostRuntime === 'android-native';
  const deviceApi = isNative ? capabilities?.androidApiLevel : undefined;
  const deviceAbis = isNative ? capabilities?.supportedAbis ?? [] : [];

  const sdkStatus: CompatibilityCheckItem['status'] =
    minSdk === null
      ? 'WARN'
      : deviceApi !== undefined
      ? deviceApi >= minSdk
        ? 'PASS'
        : 'BLOCKING'
      : 'INFO';

  const abiMatches =
    project.nativeAbis.length === 0 ||
    deviceAbis.length === 0 ||
    project.nativeAbis.some((abi) => deviceAbis.includes(abi));

  const abiStatus: CompatibilityCheckItem['status'] =
    isNative && deviceAbis.length > 0 && project.nativeAbis.length > 0
      ? abiMatches
        ? 'PASS'
        : 'BLOCKING'
      : project.nativeAbis.length === 0 || project.nativeAbis.includes('arm64-v8a')
      ? 'INFO'
      : 'WARN';

  const hostCheck: CompatibilityCheckItem = isNative
    ? {
        id: 'chk_browser_sandbox',
        label: 'Host Execution Environment',
        value: capabilities.deviceLabel ?? 'Native Android Capacitor Bridge',
        status: capabilities.canInstallApk ? 'PASS' : 'WARN',
        evidenceSource: 'OBSERVED_DEVICE',
        detail: capabilities.canInstallApk
          ? `Connected to native Android host (${capabilities.verifiedPluginsReady}/${capabilities.verifiedPluginsTotal} plugins READY). User-confirmed PackageInstaller flow is available.`
          : `Connected to native Android host (${capabilities.verifiedPluginsReady}/${capabilities.verifiedPluginsTotal} plugins READY). ${capabilities.limitations[0] ?? 'Complete installer setup before installing.'}`,
        limitation: capabilities.canInstallApk
          ? 'Target APKs still require explicit Android PackageInstaller confirmation and never execute inside REA.'
          : capabilities.limitations.join(' '),
      }
    : {
        id: 'chk_browser_sandbox',
        label: 'Host Execution Environment',
        value: 'Web Browser Sandbox',
        status: 'BLOCKING',
        evidenceSource: 'BROWSER_RUNTIME',
        detail:
          'Browsers cannot invoke Android PackageInstaller or execute Dalvik/ART APKs natively. Use Reconstructed Preview & Code Explorer for static inspection, or install REA on a physical Android device.',
        limitation: 'Requires a native Android Capacitor plugin with PackageInstaller on a physical device.',
      };

  const checks: CompatibilityCheckItem[] = [
    hostCheck,
    {
      id: 'chk_sdk',
      label:
        deviceApi !== undefined
          ? 'SDK Compatibility (Live Device)'
          : 'SDK Declaration (Static)',
      value:
        deviceApi !== undefined
          ? `API ${deviceApi} vs minSdk ${minSdk ?? '?'} / targetSdk ${targetSdk ?? '?'}`
          : `minSdk ${minSdk ?? '?'} / targetSdk ${targetSdk ?? '?'}`,
      status: sdkStatus,
      evidenceSource: deviceApi !== undefined ? 'OBSERVED_DEVICE' : 'STATIC_ANALYSIS',
      detail:
        minSdk === null
          ? 'Extract artifacts to read uses-sdk values from AndroidManifest.xml.'
          : deviceApi !== undefined
          ? deviceApi >= minSdk
            ? `Host API ${deviceApi} satisfies declared minSdk=${minSdk} (targetSdk=${targetSdk ?? 'unspecified'}).`
            : `Host API ${deviceApi} is lower than declared minSdk=${minSdk}; Android will reject installation.`
          : `Manifest declares minSdk=${minSdk} and targetSdk=${targetSdk ?? 'unspecified'}. Actual device compatibility must be verified against a connected Android API level.`,
      limitation:
        deviceApi !== undefined
          ? 'API level verified against live host handshake; OS-level runtime behavior still requires launch testing.'
          : 'Static manifest check only — no physical device API level connected.',
    },
    {
      id: 'chk_abi',
      label:
        isNative && deviceAbis.length > 0
          ? 'Native ABI Match (Live Device)'
          : 'Native ABI Directories (Static)',
      value:
        isNative && deviceAbis.length > 0
          ? `${project.nativeAbis.length > 0 ? project.nativeAbis.join(', ') : 'No native libs'} vs ${deviceAbis.join(', ')}`
          : project.nativeAbis.length > 0
          ? project.nativeAbis.join(', ')
          : 'No lib/ .so entries found',
      status: abiStatus,
      evidenceSource: isNative && deviceAbis.length > 0 ? 'OBSERVED_DEVICE' : 'STATIC_ANALYSIS',
      detail:
        project.nativeAbis.length === 0
          ? 'No native shared-library directories detected in archive entries (pure DEX/universal).'
          : isNative && deviceAbis.length > 0
          ? abiMatches
            ? `Archive ABI (${project.nativeAbis.join(', ')}) overlaps with target ABIs (${deviceAbis.join(', ')}).`
            : `Archive ABIs (${project.nativeAbis.join(', ')}) do not match target ABIs (${deviceAbis.join(', ')}).`
          : `Archive contains ABI directory entries (${project.nativeAbis.join(', ')}). Presence does not prove library loadability on a target device.`,
      limitation:
        isNative && deviceAbis.length > 0
          ? 'ABI list match only — does not verify dynamic linking or 16 KB page-size alignment.'
          : 'Directory presence check only — does not verify runtime linking or device ABI.',
    },
    {
      id: 'chk_splits',
      label: 'Package / Split Set (Static)',
      value: project.splitCount > 0 ? `${project.containerType} (${project.splitCount} splits)` : `Single ${project.containerType}`,
      status: project.containerType === 'APK' || project.splitCount >= 2 ? 'INFO' : 'WARN',
      evidenceSource: 'STATIC_ANALYSIS',
      detail:
        project.containerType === 'APK'
          ? 'Single APK container detected (signature/split compatibility still requires OS verification).'
          : 'Split container detected; verify base APK and matching config splits share package, version, and signing cert.',
      limitation: 'Container metadata check only — OS PackageInstaller validation not run.',
    },
    {
      id: 'chk_launcher',
      label: 'Launcher Activity (Static)',
      value: hasLauncher ? 'MAIN / LAUNCHER declared' : manifest ? 'Not declared' : 'Pending extraction',
      status: hasLauncher ? 'INFO' : manifest ? 'WARN' : 'INFO',
      evidenceSource: 'STATIC_ANALYSIS',
      detail: hasLauncher
        ? 'Manifest contains an activity with MAIN/LAUNCHER intent filter. Runtime launch has not been tested.'
        : 'Packages without a LAUNCHER activity cannot be launched directly from a home screen.',
      limitation: 'Static manifest declaration only — exported/enabled launch not verified on device.',
    },
    {
      id: 'chk_multiwindow',
      label: 'Multi-Window Attribute (Static)',
      value: resizeable ? 'resizeableActivity not false' : 'resizeableActivity="false"',
      status: resizeable ? 'INFO' : 'WARN',
      evidenceSource: 'STATIC_ANALYSIS',
      detail: resizeable
        ? 'Manifest does not explicitly disable resizing. Actual split-screen behavior depends on device OS and activity code.'
        : 'Manifest explicitly declares resizeableActivity="false".',
      limitation: 'Static manifest attribute only — runtime multi-window behavior not verified.',
    },
  ];

  const blockingCount = checks.filter((c) => c.status === 'BLOCKING').length;
  return {
    packageName: manifest?.packageName ?? project.packageNameHint,
    versionLabel: formatVersionDisplay(project.versionName, project.versionCode),
    minSdk,
    targetSdk,
    nativeAbis: project.nativeAbis,
    signingSchemeLabel: null,
    signingCertSha256: null,
    splitCount: project.splitCount,
    hasLauncherActivity: hasLauncher,
    resizeableActivity: resizeable,
    requestedPermissions: permissions,
    recommendedStrategy: blockingCount > 0 ? 'STRATEGY_C_STATIC_FALLBACK' : 'STRATEGY_A_OS_INSTALL',
    blockingCount,
    checks,
  };
}

export interface PackerStubAssessment {
  suspectedPacker: boolean;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';
  family?: string;
  indicators: string[];
  remediation: string;
}

interface PackerRule {
  label: string;
  family: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  re: RegExp;
}

const PACKER_CLASS_OR_CODE_PATTERNS: ReadonlyArray<PackerRule> = [
  { label: 'Native dexloader stub', family: 'Dexloader', confidence: 'HIGH', re: /loadLibrary\s*\(\s*["']dexloader["']\s*\)|libdexloader\.so|\bAbdullah[./]loader\b/i },
  { label: 'Qihoo 360 Jiagu packer', family: 'Jiagu', confidence: 'HIGH', re: /libjiagu(?:_a64|_x86|_ls)?\.so|com\.stub\.StubApp|com\.qihoo\.util/i },
  { label: 'Bangcle / SecNeo packer', family: 'Bangcle/SecNeo', confidence: 'HIGH', re: /lib(?:secmain|secexe|DexHelper|bangcle|secpreload)\.so|com\.secneo\.apkwrapper/i },
  { label: 'Ijiami packer', family: 'Ijiami', confidence: 'HIGH', re: /libexec(?:main)?\.so|s\.h\.e\.l\.l\.S|ijiami\.dat/i },
  { label: 'Tencent Legu packer', family: 'Tencent Legu', confidence: 'HIGH', re: /libtup\.so|libshell[a-z0-9_]*\.so|com\.tencent\.StubShell|mixz?\.dex/i },
  { label: 'Alibaba AliProtect / Mobisec', family: 'AliProtect', confidence: 'HIGH', re: /libmobisec(?:main)?\.so|libsgmain\.so|com\.ali\.mobisecenhance/i },
  { label: 'Baidu Protect packer', family: 'Baidu Protect', confidence: 'HIGH', re: /libbaiduprotect(?:_art)?\.so|com\.baidu\.protect/i },
  { label: 'DexProtector protector', family: 'DexProtector', confidence: 'HIGH', re: /libdexprotector\.so|dp\.arm(?:-v7a)?\.so\.dat|assets\/dp\.mp3/i },
  { label: 'DexGuard / GuardSquare shield', family: 'DexGuard', confidence: 'MEDIUM', re: /o\.dexguard|assets\/o[0-9a-f]{6}\.|classes\.dat\.enc/i },
  { label: 'AppGuard / AppSealing', family: 'AppSealing', confidence: 'HIGH', re: /libcovault|libsealing|libappguard|com\.inka\.appsealing/i },
  { label: 'NPManager / ApkProtect', family: 'NPManager/ApkProtect', confidence: 'HIGH', re: /libapkprotect[0-9]*\.so|np\.manager\.|protect\.so/i },
  { label: 'Stub Application wrapper', family: 'Generic Stub', confidence: 'MEDIUM', re: /\b(?:StubApp|StubApplication|ProxyApplication|DelegateApplication|WrapperProxyApplication)\b/i },
  { label: 'Runtime DEX loading call', family: 'Dynamic DEX Loader', confidence: 'LOW', re: /dalvik\.system\.(?:DexClassLoader|InMemoryDexClassLoader)/i },
  { label: 'Encrypted DEX payload asset', family: 'Encrypted Asset Stub', confidence: 'MEDIUM', re: /assets\/(?:jiagu_data\.bin|ijm_lib|shell_data|encrypted\.dex|classes\.enc|payload\.bin)/i },
];

const CONFIDENCE_RANK: Record<PackerStubAssessment['confidence'], number> = {
  NONE: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
};

/**
 * Pure static heuristic identifying 14+ real-world Android packers, protectors, and DEX stubs
 * so Preview Lab reports accurately why zero XML layouts were decoded instead of blaming Compose.
 */
export function detectPackerStubIndicators(
  decompilerData: DecompilerProjectData | null | undefined,
  extraction: ExtractionReport | null | undefined,
): PackerStubAssessment {
  const indicators = new Set<string>();
  const haystacks: string[] = [];

  if (extraction?.artifacts) {
    for (const art of extraction.artifacts) {
      haystacks.push(art.archivePath);
    }
  }
  if (decompilerData?.classes) {
    for (const cls of decompilerData.classes.slice(0, 120)) {
      haystacks.push(cls.descriptor);
      haystacks.push(cls.effectiveDisplayName);
      haystacks.push(cls.javaLikeCode.slice(0, 1200));
    }
  }

  const combined = haystacks.join('\n');
  let bestConfidence: PackerStubAssessment['confidence'] = 'NONE';
  let bestFamily: string | undefined;

  for (const rule of PACKER_CLASS_OR_CODE_PATTERNS) {
    if (rule.re.test(combined)) {
      indicators.add(rule.label);
      if (CONFIDENCE_RANK[rule.confidence] > CONFIDENCE_RANK[bestConfidence]) {
        bestConfidence = rule.confidence;
        bestFamily = rule.family;
      }
    }
  }

  if ((decompilerData?.classes.length ?? 0) > 0 && (decompilerData?.classes.length ?? 0) <= 5) {
    if (combined.includes('loadLibrary') && combined.includes('Application')) {
      indicators.add('Minimal Application stub with native library load');
      if (CONFIDENCE_RANK.MEDIUM > CONFIDENCE_RANK[bestConfidence]) {
        bestConfidence = 'MEDIUM';
        bestFamily = bestFamily ?? 'Native Application Stub';
      }
    }
  }

  const suspectedPacker = bestConfidence === 'HIGH' || bestConfidence === 'MEDIUM' || indicators.size >= 2;
  const remediation = suspectedPacker
    ? 'Encrypted or runtime-loaded DEX/layouts cannot be unpacked statically. Use Actual Preview on a physical Android device for authorized inspection.'
    : 'No packer stub signatures detected.';

  return {
    suspectedPacker,
    confidence: indicators.size === 0 ? 'NONE' : bestConfidence,
    family: bestFamily,
    indicators: Array.from(indicators),
    remediation,
  };
}

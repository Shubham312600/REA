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
} from '../core/models';
import { formatVersionDisplay } from '../core/format';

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

const UNSUPPORTED_WIDGET_TAGS = new Set([
  'WebView',
  'ComposeView',
  'SurfaceView',
  'TextureView',
  'MapView',
  'fragment',
  'FragmentContainerView',
  'ViewStub',
]);

export function discoverPreviewScreens(
  extraction: ExtractionReport | null,
  decompilerData: DecompilerProjectData | null,
): DiscoveredPreviewScreen[] {
  const screens: DiscoveredPreviewScreen[] = [];
  if (!extraction) return screens;

  const layouts =
    decompilerData?.xmlDocuments.filter((d) => d.type === 'layout' || d.path.startsWith('res/layout')) ?? [];
  const manifestComponents = extraction.manifestOverview?.components.filter((c) => c.kind === 'activity') ?? [];
  const linkedLayoutPaths = new Set<string>();

  for (const act of manifestComponents) {
    const simpleAct = act.name.includes('.') ? act.name.slice(act.name.lastIndexOf('.') + 1) : act.name;
    const stem = simpleAct.replace(/Activity$/i, '').toLowerCase();

    // Check decompiled code for explicit layout references
    const cls = decompilerData?.classes.find((c) => c.descriptor.includes(simpleAct));
    let matchedLayout = layouts.find((l) => {
      const lStem = (l.path.split('/').pop() ?? '').replace(/\.xml$/i, '').toLowerCase();
      return (
        cls &&
        (cls.smaliCode.includes(lStem) || cls.javaLikeCode.includes(`layout.${lStem}`))
      );
    });
    let confidence: 'HIGH' | 'INFERRED' = 'HIGH';
    let evidenceSource: PreviewEvidenceSource = 'STATIC_CODE_REFERENCE';

    if (!matchedLayout) {
      matchedLayout = layouts.find((l) => {
        const lStem = (l.path.split('/').pop() ?? '').replace(/\.xml$/i, '').toLowerCase();
        return (
          lStem === `activity_${stem}` ||
          lStem === `screen_${stem}` ||
          lStem === stem ||
          lStem.includes(stem)
        );
      });
      confidence = 'INFERRED';
      evidenceSource = 'INFERRED_RELATIONSHIP';
    }

    if (matchedLayout) {
      linkedLayoutPaths.add(matchedLayout.path);
      screens.push({
        id: `scr_act_${act.name}`,
        title: simpleAct,
        subtitle: matchedLayout.path,
        layoutPath: matchedLayout.path,
        activityName: act.name,
        isLauncher: act.isLauncher,
        sourceKind: 'MANIFEST_LINKED',
        confidence,
        evidenceSource,
        qualifierLabel: extractQualifierFromPath(matchedLayout.path),
      });
    }
  }

  for (const layout of layouts) {
    if (linkedLayoutPaths.has(layout.path)) continue;
    const fileName = layout.path.split('/').pop() ?? layout.path;
    screens.push({
      id: `scr_xml_${layout.path}`,
      title: fileName.replace(/\.xml$/i, ''),
      subtitle: layout.path,
      layoutPath: layout.path,
      isLauncher: false,
      sourceKind: 'LAYOUT_XML_ONLY',
      confidence: 'HIGH',
      evidenceSource: 'DECODED_XML_LAYOUT',
      qualifierLabel: extractQualifierFromPath(layout.path),
    });
  }

  screens.sort((a, b) => {
    if (a.isLauncher !== b.isLauncher) return a.isLauncher ? -1 : 1;
    if (a.sourceKind !== b.sourceKind) return a.sourceKind === 'MANIFEST_LINKED' ? -1 : 1;
    return a.title.localeCompare(b.title);
  });

  return screens;
}

function extractQualifierFromPath(path: string): string {
  const match = /res\/layout-([^/]+)\//i.exec(path);
  return match ? match[1] : 'default';
}

function resolveResourceValue(
  raw: string,
  resources: DecodedResourceEntry[],
  profile: DevicePreviewProfile,
  visited = new Set<string>(),
): { value: string; source: PreviewEvidenceSource; missing?: boolean } {
  if (!raw) return { value: '', source: 'DECODED_XML_LAYOUT' };
  if (!raw.startsWith('@') && !raw.startsWith('?')) {
    return { value: raw, source: 'DECODED_XML_LAYOUT' };
  }
  if (raw.startsWith('@android:')) {
    return { value: raw.replace('@android:', ''), source: 'RESOURCE_TABLE_VALUE' };
  }
  if (visited.has(raw) || visited.size > 8) {
    return { value: `[cycle: ${raw}]`, source: 'UNSUPPORTED_OR_UNKNOWN', missing: true };
  }
  visited.add(raw);

  // Match @type/name or @0x7f......
  const hexMatch = /^@(0x[0-9a-fA-F]{8})$/.exec(raw);
  const nameMatch = /^@([a-z]+)\/([A-Za-z0-9_.-]+)$/.exec(raw);

  const candidates = resources.filter((r) => {
    if (hexMatch) return r.resourceIdHex.toLowerCase() === hexMatch[1].toLowerCase();
    if (nameMatch) return r.type === nameMatch[1] && r.name === nameMatch[2];
    return false;
  });

  if (candidates.length === 0) {
    return { value: raw, source: 'UNSUPPORTED_OR_UNKNOWN', missing: true };
  }

  // Prefer matching locale qualifier
  const targetLocale = profile.localeTag === 'default' ? 'default' : profile.localeTag;
  const pick =
    candidates.find((c) => c.qualifier === targetLocale) ??
    candidates.find((c) => c.qualifier === 'default') ??
    candidates[0];

  if (pick.value.startsWith('@')) {
    return resolveResourceValue(pick.value, resources, profile, visited);
  }
  return { value: pick.value, source: 'RESOURCE_TABLE_VALUE' };
}

function parseDpNumber(raw?: string): number | undefined {
  if (!raw) return undefined;
  const m = /^(-?\d+(?:\.\d+)?)\s*(dp|sp|px)?$/i.exec(raw.trim());
  if (!m) return undefined;
  return Number(m[1]);
}

export function compileLayoutToIr(
  screen: DiscoveredPreviewScreen,
  rawXml: string,
  resources: DecodedResourceEntry[],
  profile: DevicePreviewProfile,
): CompiledLayoutResult {
  const diagnostics: PreviewDiagnostic[] = [];
  const usedQualifiers = new Set<string>([screen.qualifierLabel]);
  let nodeCounter = 0;

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawXml, 'text/xml');
    if (doc.querySelector('parsererror')) {
      diagnostics.push({
        severity: 'ERROR',
        code: 'MALFORMED_LAYOUT_XML',
        message: 'Decoded XML contains syntax errors; showing raw XML pane for manual inspection.',
      });
      return { screen, root: null, rawXml, diagnostics, nodeCount: 0, usedQualifiers: Array.from(usedQualifiers) };
    }

    const walk = (el: Element): PreviewIrNode => {
      const id = `node_${nodeCounter++}`;
      const tag = el.tagName;
      const simpleTag = tag.includes('.') ? tag.slice(tag.lastIndexOf('.') + 1) : tag;
      const attrs: Record<string, string> = {};
      for (let i = 0; i < el.attributes.length; i++) {
        const a = el.attributes[i];
        attrs[a.name] = a.value;
      }

      const evidence: Record<string, PreviewEvidenceSource> = {
        tag: 'DECODED_XML_LAYOUT',
      };

      const rawText = attrs['android:text'] ?? attrs['tools:text'];
      const resText = rawText ? resolveResourceValue(rawText, resources, profile) : null;
      if (resText?.missing) {
        diagnostics.push({
          severity: 'WARN',
          code: 'MISSING_RESOURCE',
          message: `Unresolved text resource ${rawText} on ${simpleTag}`,
          nodeId: id,
        });
      }
      if (resText) evidence.text = resText.source;

      const rawHint = attrs['android:hint'];
      const resHint = rawHint ? resolveResourceValue(rawHint, resources, profile) : null;
      if (resHint) evidence.hint = resHint.source;

      const rawBg = attrs['android:background'] ?? attrs['app:cardBackgroundColor'];
      const resBg = rawBg ? resolveResourceValue(rawBg, resources, profile) : null;
      if (resBg) evidence.background = resBg.source;

      const rawColor = attrs['android:textColor'];
      const resColor = rawColor ? resolveResourceValue(rawColor, resources, profile) : null;
      if (resColor) evidence.textColor = resColor.source;

      const isUnsupported = UNSUPPORTED_WIDGET_TAGS.has(simpleTag) || (tag.includes('.') && !tag.startsWith('androidx.') && !tag.startsWith('com.google.android.material.'));
      if (isUnsupported) {
        diagnostics.push({
          severity: 'INFO',
          code: 'UNSUPPORTED_WIDGET',
          message: `${tag} cannot be executed statically; rendered as isolated blueprint placeholder.`,
          nodeId: id,
        });
      }

      const rawId = attrs['android:id']?.replace(/^@\+?id\//, '');
      const inferredNav =
        simpleTag.includes('Button') && rawId
          ? `Static ID "${rawId}" (check Explorer for click listener)`
          : undefined;

      const children: PreviewIrNode[] = [];
      for (let i = 0; i < el.children.length; i++) {
        children.push(walk(el.children[i]));
      }

      return {
        id,
        tag,
        displayLabel: rawId ? `${simpleTag} (${rawId})` : simpleTag,
        attributes: attrs,
        resolvedProps: {
          text: resText?.value,
          hint: resHint?.value,
          background: resBg?.value,
          textColor: resColor?.value,
          textSizeDp: parseDpNumber(attrs['android:textSize']),
          widthMode: attrs['android:layout_width'],
          heightMode: attrs['android:layout_height'],
          orientation: attrs['android:orientation'] === 'horizontal' ? 'horizontal' : 'vertical',
          paddingDp: parseDpNumber(attrs['android:padding']),
          marginDp: parseDpNumber(attrs['android:layout_margin']),
          src: attrs['android:src'] ?? attrs['app:srcCompat'],
          gravity: attrs['android:gravity'],
          visibility: attrs['android:visibility'],
          checked: attrs['android:checked'] === 'true',
          layoutId: rawId,
        },
        evidence,
        isUnsupported,
        unsupportedReason: isUnsupported
          ? 'Custom or runtime-backed view isolated from static execution.'
          : undefined,
        inferredNavigationTarget: inferredNav,
        children,
      };
    };

    const root = doc.documentElement ? walk(doc.documentElement) : null;
    return {
      screen,
      root,
      rawXml,
      diagnostics,
      nodeCount: nodeCounter,
      usedQualifiers: Array.from(usedQualifiers),
    };
  } catch {
    diagnostics.push({
      severity: 'ERROR',
      code: 'XML_COMPILE_FAILED',
      message: 'Unexpected error while compiling layout IR.',
    });
    return { screen, root: null, rawXml, diagnostics, nodeCount: 0, usedQualifiers: Array.from(usedQualifiers) };
  }
}

export function buildCompatibilityReport(
  project: InspectorProject,
  extraction: ExtractionReport | null,
): CompatibilityReport {
  const manifest = extraction?.manifestOverview ?? null;
  const minSdk = manifest?.minSdkVersion ?? project.minSdkVersion;
  const targetSdk = manifest?.targetSdkVersion ?? project.targetSdkVersion;
  const hasLauncher = manifest?.components.some((c) => c.isLauncher) ?? false;
  const resizeable = manifest?.resizeableActivity ?? true;
  const permissions = manifest?.permissions ?? [];

  const checks: CompatibilityCheckItem[] = [
    {
      id: 'chk_browser_sandbox',
      label: 'Host Execution Environment',
      value: 'Web Browser Sandbox',
      status: 'BLOCKING',
      detail:
        'Browsers cannot invoke Android PackageInstaller or execute Dalvik/ART APKs natively. Use Reconstructed Preview & Code Explorer for static inspection.',
    },
    {
      id: 'chk_sdk',
      label: 'SDK Compatibility',
      value: `minSdk ${minSdk ?? '?'} / targetSdk ${targetSdk ?? '?'}`,
      status: minSdk !== null && minSdk <= 35 ? 'PASS' : 'WARN',
      detail:
        minSdk !== null
          ? `Compatible with Android API ${minSdk}–36 host devices.`
          : 'Extract artifacts to verify exact uses-sdk levels.',
    },
    {
      id: 'chk_abi',
      label: 'Native ABI Coverage',
      value: project.nativeAbis.length > 0 ? project.nativeAbis.join(', ') : 'Pure Dalvik / No .so',
      status: project.nativeAbis.length === 0 || project.nativeAbis.includes('arm64-v8a') ? 'PASS' : 'WARN',
      detail:
        project.nativeAbis.length === 0
          ? 'Architecture-independent bytecode.'
          : 'Checked against standard 64-bit arm64-v8a Android hosts.',
    },
    {
      id: 'chk_splits',
      label: 'Package / Split Set',
      value: project.splitCount > 0 ? `${project.containerType} (${project.splitCount} splits)` : `Single ${project.containerType}`,
      status: project.containerType === 'APK' || project.splitCount >= 2 ? 'PASS' : 'WARN',
      detail:
        project.containerType === 'APK'
          ? 'Standalone single APK.'
          : 'Verify base APK + matching ABI config split are present.',
    },
    {
      id: 'chk_launcher',
      label: 'Launcher Activity',
      value: hasLauncher ? 'MAIN / LAUNCHER detected' : manifest ? 'Not found' : 'Pending extraction',
      status: hasLauncher ? 'PASS' : manifest ? 'WARN' : 'INFO',
      detail: hasLauncher
        ? 'Primary launch entry point resolved from AndroidManifest.xml.'
        : 'Packages without a LAUNCHER activity cannot be launched directly.',
    },
    {
      id: 'chk_multiwindow',
      label: 'Android Multi-Window',
      value: resizeable ? 'Resizeable' : 'Fixed orientation / non-resizeable',
      status: resizeable ? 'PASS' : 'WARN',
      detail: resizeable
        ? 'Supports split-screen and wide-screen adaptive resizing.'
        : 'Manifest declares resizeableActivity="false".',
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

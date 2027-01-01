import type {
  LayoutDiagnostic,
  LayoutDiagnosticLocation,
  LayoutDiagnosticRecoveryAction,
  LayoutDiagnosticRecoveryTarget,
  LayoutDiagnosticStage,
  PreviewDiagnosticCode,
  WidgetSupportTier,
} from '../../core/models';

export type WidgetRendererFamily =
  | 'TEXT'
  | 'IMAGE'
  | 'BUTTON'
  | 'INPUT'
  | 'TOGGLE'
  | 'SLIDER'
  | 'SPINNER'
  | 'PROGRESS'
  | 'TABS'
  | 'DIVIDER'
  | 'CONTAINER'
  | 'LIST'
  | 'MATERIAL'
  | 'UNSUPPORTED'
  | 'CUSTOM_VIEW';

export type WidgetRendererKey =
  | 'text'
  | 'image'
  | 'button'
  | 'input'
  | 'toggle'
  | 'slider'
  | 'spinner'
  | 'progress'
  | 'tabs'
  | 'divider'
  | 'linear'
  | 'frame'
  | 'relative'
  | 'scroll'
  | 'hscroll'
  | 'constraint'
  | 'list_placeholder'
  | 'material_container'
  | 'compose_placeholder'
  | 'unsupported_placeholder'
  | 'custom_view_placeholder';

export interface WidgetRendererCapability {
  id: string;
  family: WidgetRendererFamily;
  rendererKey: WidgetRendererKey;
  label: string;
  tags: readonly string[];
  supportTier: WidgetSupportTier;
  supportedAttributes: readonly string[];
  approximationLimits: readonly string[];
  fallbackStrategy: string;
  sourceLinkHint: LayoutDiagnosticRecoveryTarget;
  isUnsupported: boolean;
  isCompose?: boolean;
}

export const KNOWN_FRAMEWORK_PREFIXES: readonly string[] = [
  'android.',
  'androidx.',
  'com.google.android.material.',
  'com.google.android.flexbox.',
];

export const WIDGET_RENDERER_REGISTRY: readonly WidgetRendererCapability[] = [
  {
    id: 'text_view',
    family: 'TEXT',
    rendererKey: 'text',
    label: 'TextView',
    tags: ['TextView', 'AppCompatTextView', 'MaterialTextView', 'CheckedTextView'],
    supportTier: 'FULL_STATIC',
    supportedAttributes: [
      'android:text',
      'tools:text',
      'android:hint',
      'android:textColor',
      'android:textSize',
      'android:textStyle',
      'android:maxLines',
      'android:gravity',
      'android:background',
      'android:visibility',
    ],
    approximationLimits: [
      'Custom typefaces/font XMLs fall back to the workstation font stack.',
      'Dynamic SpannableString or runtime-bound text is not executed.',
    ],
    fallbackStrategy: 'Displays android:hint or tag name when text is unset.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'image_view',
    family: 'IMAGE',
    rendererKey: 'image',
    label: 'ImageView',
    tags: ['ImageView', 'AppCompatImageView', 'ShapeableImageView', 'CircleImageView'],
    supportTier: 'APPROXIMATED',
    supportedAttributes: [
      'android:src',
      'app:srcCompat',
      'android:contentDescription',
      'android:background',
      'app:tint',
      'android:tint',
      'android:alpha',
      'android:visibility',
    ],
    approximationLimits: [
      'Inline vector XML drawables render via bounded SVG paths; raster/network images show labelled placeholders.',
      'ScaleType cropping and Glide/Coil runtime image loads are not executed.',
    ],
    fallbackStrategy: 'Shows a labelled image placeholder preserving sibling layout.',
    sourceLinkHint: 'RESOURCES_TAB',
    isUnsupported: false,
  },
  {
    id: 'button_control',
    family: 'BUTTON',
    rendererKey: 'button',
    label: 'Button / Action Control',
    tags: ['Button', 'AppCompatButton', 'ImageButton', 'ToggleButton'],
    supportTier: 'FULL_STATIC',
    supportedAttributes: [
      'android:text',
      'android:textColor',
      'android:background',
      'android:src',
      'app:srcCompat',
      'android:enabled',
      'android:visibility',
    ],
    approximationLimits: [
      'Tap events are simulated locally (isSimulated: true) without invoking target click listeners.',
      'Ripple/state-list animations are not executed.',
    ],
    fallbackStrategy: 'Falls back to button tag name if android:text is absent.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'material_button',
    family: 'MATERIAL',
    rendererKey: 'button',
    label: 'Material Action Control',
    tags: ['MaterialButton', 'FloatingActionButton', 'ExtendedFloatingActionButton', 'Chip'],
    supportTier: 'APPROXIMATED',
    supportedAttributes: [
      'android:text',
      'android:background',
      'app:backgroundTint',
      'app:cornerRadius',
      'android:src',
      'app:srcCompat',
      'android:enabled',
    ],
    approximationLimits: [
      'Material theme attributes (?attr/colorPrimary, shapeAppearance) are approximated using workstation tokens.',
      'Elevation shadows and state-layer ripples are approximated.',
    ],
    fallbackStrategy: 'Renders as a labelled Material button approximation with simulated tap.',
    sourceLinkHint: 'RESOURCES_TAB',
    isUnsupported: false,
  },
  {
    id: 'input_control',
    family: 'INPUT',
    rendererKey: 'input',
    label: 'EditText / Text Input',
    tags: ['EditText', 'AppCompatEditText', 'TextInputEditText', 'AutoCompleteTextView'],
    supportTier: 'FULL_STATIC',
    supportedAttributes: [
      'android:text',
      'android:hint',
      'android:textColor',
      'android:textColorHint',
      'android:enabled',
      'android:background',
    ],
    approximationLimits: [
      'TextWatchers, inputFilters, and IME behaviors are not executed.',
      'Typing modifies local simulation state only.',
    ],
    fallbackStrategy: 'Renders editable browser input bound to simulated state.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'toggle_control',
    family: 'TOGGLE',
    rendererKey: 'toggle',
    label: 'Toggle / Check Control',
    tags: ['CheckBox', 'AppCompatCheckBox', 'RadioButton', 'AppCompatRadioButton', 'Switch', 'SwitchCompat', 'SwitchMaterial', 'MaterialCheckBox', 'MaterialRadioButton'],
    supportTier: 'FULL_STATIC',
    supportedAttributes: ['android:text', 'android:checked', 'android:enabled', 'android:visibility'],
    approximationLimits: [
      'Checked state toggles local simulation state only; listeners are not executed.',
      'Custom button/thumb drawables are approximated with native controls.',
    ],
    fallbackStrategy: 'Renders labelled native checkbox/radio toggle.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'slider_control',
    family: 'SLIDER',
    rendererKey: 'slider',
    label: 'SeekBar / Slider',
    tags: ['SeekBar', 'AppCompatSeekBar', 'Slider', 'RangeSlider'],
    supportTier: 'APPROXIMATED',
    supportedAttributes: ['android:progress', 'android:max', 'android:enabled', 'android:visibility'],
    approximationLimits: [
      'RangeSlider dual thumbs and custom tick drawables are approximated as a single-thumb range control.',
    ],
    fallbackStrategy: 'Defaults progress to 40 / 100 when unset.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'spinner_control',
    family: 'SPINNER',
    rendererKey: 'spinner',
    label: 'Spinner',
    tags: ['Spinner', 'AppCompatSpinner'],
    supportTier: 'APPROXIMATED',
    supportedAttributes: ['android:entries', 'android:enabled', 'android:visibility'],
    approximationLimits: [
      'Runtime Adapter datasets cannot be executed statically; only android:entries literals are shown.',
    ],
    fallbackStrategy: 'Shows static placeholder options when android:entries is empty.',
    sourceLinkHint: 'RESOURCES_TAB',
    isUnsupported: false,
  },
  {
    id: 'progress_control',
    family: 'PROGRESS',
    rendererKey: 'progress',
    label: 'Progress Indicator',
    tags: ['ProgressBar', 'LinearProgressIndicator', 'CircularProgressIndicator'],
    supportTier: 'APPROXIMATED',
    supportedAttributes: ['android:progress', 'android:max', 'android:visibility'],
    approximationLimits: [
      'Indeterminate spinning animations and circular track rendering are approximated as a static bar.',
    ],
    fallbackStrategy: 'Shows a 50% static bar when progress is unset.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'tab_layout',
    family: 'MATERIAL',
    rendererKey: 'tabs',
    label: 'TabLayout',
    tags: ['TabLayout'],
    supportTier: 'APPROXIMATED',
    supportedAttributes: ['android:entries', 'android:background', 'android:visibility'],
    approximationLimits: [
      'Tabs populated programmatically via TabLayoutMediator / ViewPager2 are not known statically.',
    ],
    fallbackStrategy: 'Displays only statically parsed tab labels, or an honest empty notice when populated at runtime.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'divider_spacer',
    family: 'DIVIDER',
    rendererKey: 'divider',
    label: 'View / Divider / Space',
    tags: ['View', 'Divider', 'MaterialDivider', 'Space'],
    supportTier: 'FULL_STATIC',
    supportedAttributes: ['android:background', 'android:layout_width', 'android:layout_height', 'android:visibility'],
    approximationLimits: ['Fixed-height spacer sizing is approximated inside flex containers.'],
    fallbackStrategy: 'Renders as a lightweight hairline divider or spacer block.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'linear_layout',
    family: 'CONTAINER',
    rendererKey: 'linear',
    label: 'LinearLayout',
    tags: ['LinearLayout', 'RadioGroup', 'ChipGroup', 'TableLayout', 'TableRow'],
    supportTier: 'FULL_STATIC',
    supportedAttributes: [
      'android:orientation',
      'android:layout_weight',
      'android:padding',
      'android:gravity',
      'android:background',
      'android:visibility',
    ],
    approximationLimits: ['Baseline alignment and exact dp measure passes are approximated via CSS flexbox.'],
    fallbackStrategy: 'Renders children sequentially in row/column order.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'frame_layout',
    family: 'CONTAINER',
    rendererKey: 'frame',
    label: 'FrameLayout',
    tags: ['FrameLayout', 'merge', 'include', 'CoordinatorLayout'],
    supportTier: 'APPROXIMATED',
    supportedAttributes: ['android:background', 'android:padding', 'android:visibility'],
    approximationLimits: [
      'Overlapping z-order children stack vertically in static preview to keep every sibling inspectable.',
      'CoordinatorLayout Behaviors are not executed.',
    ],
    fallbackStrategy: 'Renders all children inside a labelled stacked frame container.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'relative_layout',
    family: 'CONTAINER',
    rendererKey: 'relative',
    label: 'RelativeLayout',
    tags: ['RelativeLayout'],
    supportTier: 'APPROXIMATED',
    supportedAttributes: ['android:background', 'android:padding', 'android:gravity', 'android:visibility'],
    approximationLimits: [
      'Sibling anchor rules (layout_below, layout_toEndOf, layout_alignParentBottom) are approximated as flow layout.',
    ],
    fallbackStrategy: 'Renders children sequentially inside a labelled RelativeLayout box so none are hidden.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'scroll_view',
    family: 'CONTAINER',
    rendererKey: 'scroll',
    label: 'ScrollView',
    tags: ['ScrollView', 'NestedScrollView'],
    supportTier: 'FULL_STATIC',
    supportedAttributes: ['android:background', 'android:padding', 'android:visibility'],
    approximationLimits: ['Nested scrolling handoffs and overscroll effects are not simulated.'],
    fallbackStrategy: 'Uses bounded vertical scroll container.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'horizontal_scroll_view',
    family: 'CONTAINER',
    rendererKey: 'hscroll',
    label: 'HorizontalScrollView',
    tags: ['HorizontalScrollView'],
    supportTier: 'FULL_STATIC',
    supportedAttributes: ['android:background', 'android:padding', 'android:visibility'],
    approximationLimits: ['Snap/fling physics are not simulated.'],
    fallbackStrategy: 'Uses bounded horizontal scroll row.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'constraint_layout',
    family: 'CONTAINER',
    rendererKey: 'constraint',
    label: 'ConstraintLayout',
    tags: ['ConstraintLayout', 'MotionLayout'],
    supportTier: 'APPROXIMATED',
    supportedAttributes: [
      'android:background',
      'android:padding',
      'app:layout_constraintTop_toTopOf',
      'app:layout_constraintBottom_toBottomOf',
      'app:layout_constraintStart_toStartOf',
      'app:layout_constraintEnd_toEndOf',
      'app:layout_constraintLeft_toLeftOf',
      'app:layout_constraintRight_toRightOf',
    ],
    approximationLimits: [
      'Constraint chains, bias ratios, guidelines, barriers, and MotionLayout keyframes are not solved geometrically.',
      'Missing horizontal/vertical constraints emit structured LAYOUT_ENGINE diagnostics.',
    ],
    fallbackStrategy: 'Displays children inside a labelled ConstraintLayout flow container so siblings remain visible.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'material_container',
    family: 'MATERIAL',
    rendererKey: 'material_container',
    label: 'Material Container',
    tags: [
      'CardView',
      'MaterialCardView',
      'AppBarLayout',
      'CollapsingToolbarLayout',
      'Toolbar',
      'MaterialToolbar',
      'TextInputLayout',
      'BottomNavigationView',
      'NavigationBarView',
      'DrawerLayout',
      'SwipeRefreshLayout',
      'ViewPager',
      'ViewPager2',
    ],
    supportTier: 'APPROXIMATED',
    supportedAttributes: [
      'app:cardBackgroundColor',
      'app:cardCornerRadius',
      'app:cardElevation',
      'android:background',
      'android:padding',
      'android:visibility',
    ],
    approximationLimits: [
      'Material container behaviors (collapsing scroll, swipe-to-refresh, drawer gestures, ViewPager adapters) are approximated statically.',
    ],
    fallbackStrategy: 'Preserves child hierarchy inside an elevated/labelled Material container.',
    sourceLinkHint: 'RESOURCES_TAB',
    isUnsupported: false,
  },
  {
    id: 'list_placeholder',
    family: 'LIST',
    rendererKey: 'list_placeholder',
    label: 'RecyclerView / List Placeholder',
    tags: ['RecyclerView', 'ListView', 'GridView', 'ExpandableListView'],
    supportTier: 'PLACEHOLDER',
    supportedAttributes: [
      'android:id',
      'app:layoutManager',
      'tools:listitem',
      'tools:itemCount',
      'android:background',
    ],
    approximationLimits: [
      'Adapter-backed items are bound at runtime and are not fabricated in static preview.',
      'Displays a labelled placeholder referencing tools:listitem / app:layoutManager when present.',
    ],
    fallbackStrategy: 'Shows a clearly labelled list placeholder while keeping any static children visible.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  },
  {
    id: 'compose_placeholder',
    family: 'UNSUPPORTED',
    rendererKey: 'compose_placeholder',
    label: 'ComposeView',
    tags: ['ComposeView'],
    supportTier: 'RUNTIME_REQUIRED',
    supportedAttributes: ['android:id', 'android:layout_width', 'android:layout_height'],
    approximationLimits: [
      'Jetpack Compose UI is built in Kotlin bytecode at runtime and cannot be reconstructed from static XML.',
    ],
    fallbackStrategy: 'Isolated inert Compose placeholder; siblings continue to render normally.',
    sourceLinkHint: 'ACTUAL_PREVIEW',
    isUnsupported: true,
    isCompose: true,
  },
  {
    id: 'unsupported_runtime',
    family: 'UNSUPPORTED',
    rendererKey: 'unsupported_placeholder',
    label: 'Runtime-Backed View',
    tags: [
      'WebView',
      'SurfaceView',
      'TextureView',
      'MapView',
      'VideoView',
      'CameraView',
      'PreviewView',
      'fragment',
      'FragmentContainerView',
      'ViewStub',
      'AdView',
      'PlayerView',
    ],
    supportTier: 'RUNTIME_REQUIRED',
    supportedAttributes: ['android:id', 'android:layout_width', 'android:layout_height', 'android:name'],
    approximationLimits: [
      'Requires native Android runtime rendering, media pipeline, WebView engine, or fragment transaction.',
    ],
    fallbackStrategy: 'Isolated inert placeholder; never throws or hides sibling widgets.',
    sourceLinkHint: 'ACTUAL_PREVIEW',
    isUnsupported: true,
  },
];

const TAG_INDEX = new Map<string, WidgetRendererCapability>();
for (const entry of WIDGET_RENDERER_REGISTRY) {
  for (const tag of entry.tags) {
    TAG_INDEX.set(tag, entry);
  }
}

export function extractSimpleTagName(tag: string): string {
  return tag.includes('.') ? tag.slice(tag.lastIndexOf('.') + 1) : tag;
}

export function isCustomViewTag(tag: string): boolean {
  return tag.includes('.') && !KNOWN_FRAMEWORK_PREFIXES.some((prefix) => tag.startsWith(prefix));
}

export function buildCustomViewCapability(tag: string): WidgetRendererCapability {
  return {
    id: 'custom_view_placeholder',
    family: 'CUSTOM_VIEW',
    rendererKey: 'custom_view_placeholder',
    label: `Custom View (${extractSimpleTagName(tag)})`,
    tags: [],
    supportTier: 'PLACEHOLDER',
    supportedAttributes: ['android:id', 'android:layout_width', 'android:layout_height', 'android:visibility'],
    approximationLimits: [
      `Custom class ${tag} is not executed in static preview; internal onDraw/layout logic requires Android runtime.`,
    ],
    fallbackStrategy: 'Rendered as an isolated inert placeholder so sibling views remain visible.',
    sourceLinkHint: 'EXPLORER_CLASS',
    isUnsupported: true,
  };
}

export function resolveWidgetCapability(tag: string): WidgetRendererCapability {
  const simple = extractSimpleTagName(tag);
  const direct = TAG_INDEX.get(simple) ?? TAG_INDEX.get(tag);
  if (direct) return direct;
  if (isCustomViewTag(tag)) return buildCustomViewCapability(tag);
  return {
    id: 'generic_container_fallback',
    family: 'CONTAINER',
    rendererKey: 'linear',
    label: simple || 'ViewGroup',
    tags: [],
    supportTier: 'APPROXIMATED',
    supportedAttributes: ['android:id', 'android:background', 'android:padding', 'android:visibility'],
    approximationLimits: [
      `Unrecognized tag <${tag}> is approximated as a generic container so its children remain inspectable.`,
    ],
    fallbackStrategy: 'Falls back to sequential container layout without discarding children.',
    sourceLinkHint: 'RAW_XML',
    isUnsupported: false,
  };
}

export function buildLayoutDiagnostic(params: {
  severity: 'INFO' | 'WARN' | 'ERROR';
  code: PreviewDiagnosticCode | string;
  message: string;
  stage: LayoutDiagnosticStage;
  nodeId?: string;
  recovery?: string;
  sourceLocation?: LayoutDiagnosticLocation;
  recoveryAction?: LayoutDiagnosticRecoveryAction;
}): LayoutDiagnostic {
  return {
    severity: params.severity,
    code: params.code,
    message: params.message,
    nodeId: params.nodeId,
    recovery: params.recovery,
    stage: params.stage,
    sourceLocation: params.sourceLocation,
    recoveryAction: params.recoveryAction,
  };
}

const HORIZONTAL_CONSTRAINT_RE =
  /^app:layout_constraint(?:Left|Right|Start|End|Baseline)_to|^app:layout_constraintHorizontal_/;
const VERTICAL_CONSTRAINT_RE =
  /^app:layout_constraint(?:Top|Bottom|Baseline)_to|^app:layout_constraintVertical_/;
const NON_CONSTRAINED_HELPER_TAGS = new Set([
  'Guideline',
  'Barrier',
  'Group',
  'Layer',
  'Placeholder',
  'Flow',
]);

export function evaluateConstraintLayoutDiagnostics(params: {
  layoutPath?: string;
  children: Array<{
    nodeId: string;
    tag: string;
    sourceLine?: number;
    attributes: Record<string, string>;
  }>;
}): LayoutDiagnostic[] {
  const out: LayoutDiagnostic[] = [];
  for (const child of params.children) {
    const simple = extractSimpleTagName(child.tag);
    if (NON_CONSTRAINED_HELPER_TAGS.has(simple)) continue;

    const attrKeys = Object.keys(child.attributes);
    const hasHorizontal = attrKeys.some((k) => HORIZONTAL_CONSTRAINT_RE.test(k));
    const hasVertical = attrKeys.some((k) => VERTICAL_CONSTRAINT_RE.test(k));
    const hasEditorPos = Boolean(
      child.attributes['tools:layout_editor_absoluteX'] ||
        child.attributes['tools:layout_editor_absoluteY'],
    );

    if (!hasHorizontal || !hasVertical) {
      const missingAxes = [
        !hasHorizontal ? 'horizontal (Start/End/Left/Right)' : null,
        !hasVertical ? 'vertical (Top/Bottom)' : null,
      ].filter(Boolean);
      const idHint = child.attributes['android:id']?.replace(/^@\+?id\//, '');
      const label = idHint ? `${simple} (@id/${idHint})` : simple;
      out.push(
        buildLayoutDiagnostic({
          severity: 'WARN',
          code: 'PREVIEW_CONSTRAINT_INCOMPLETE',
          stage: 'LAYOUT_ENGINE',
          nodeId: child.nodeId,
          message: `${label} inside ConstraintLayout is missing ${missingAxes.join(' and ')} constraint anchors${hasEditorPos ? ' (only tools:layout_editor_absolute* present)' : ''}.`,
          recovery: 'Add missing app:layout_constraint* attributes; static preview keeps this widget visible in flow order.',
          sourceLocation: {
            layoutPath: params.layoutPath,
            line: child.sourceLine,
            tag: child.tag,
            nodeId: child.nodeId,
          },
          recoveryAction: params.layoutPath
            ? {
                label: 'Open Source XML',
                target: 'EXPLORER_XML',
                targetId: `xml:${params.layoutPath}`,
              }
            : { label: 'Inspect Raw XML', target: 'RAW_XML' },
        }),
      );
    }
  }
  return out;
}

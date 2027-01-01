// Core domain models ported from com.example.core.model and engine model packages

export type ThemeMode = 'DARK' | 'LIGHT' | 'SYSTEM';
export type WorkspaceLayoutMode = 'AUTO_ADAPTIVE' | 'COMPACT_TABS' | 'SPLIT_PANELS';
export type SecurityLimitPreset = 'CONSERVATIVE' | 'STANDARD' | 'WORKSTATION';
export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export type ProjectSortOrder = 'RECENTLY_ADDED' | 'NAME' | 'SIZE';
export type SessionType = 'STATIC_ANALYSIS' | 'RUNTIME_SESSION';
export type ApkContainerType = 'APK' | 'APKS' | 'XAPK' | 'UNKNOWN';
export type ValidationStatus = 'UNVALIDATED' | 'VALID' | 'VALID_WITH_WARNINGS' | 'INVALID';
export type ProjectLifecycleState = 'IMPORTED' | 'READY' | 'FAILED' | 'WORKING_DATA_CLEARED';
export type ProjectAnalysisStatus = 'NOT_ANALYZED' | 'INDEXED' | 'IN_PROGRESS' | 'FAILED';
export type ProjectArtifactType =
  | 'SOURCE_ARCHIVE'
  | 'BASE_APK'
  | 'CONFIG_SPLIT_APK'
  | 'FEATURE_SPLIT_APK'
  | 'EXTRACTED_METADATA';

export type ErrorCategory =
  | 'INVALID_INPUT'
  | 'PERMISSION_DENIED'
  | 'STORAGE_UNAVAILABLE'
  | 'QUOTA_EXCEEDED'
  | 'RESOURCE_LIMIT_EXCEEDED'
  | 'CORRUPT_ARCHIVE'
  | 'UNSUPPORTED_FORMAT'
  | 'PARSER_FAILURE'
  | 'BRIDGE_UNAVAILABLE'
  | 'PROVIDER_UNAVAILABLE'
  | 'SIGNING_FAILURE'
  | 'INSTALL_FAILURE'
  | 'INTEGRITY_MISMATCH'
  | 'CANCELLED'
  | 'INTERNAL';

export interface AppError {
  category: ErrorCategory;
  code?: string;
  userMessage: string;
  technicalDetail?: string;
  retryable?: boolean;
  remediation?: string;
  sourceStage?: string;
  diagnosticId: string;
}

export interface SecurityLimits {
  maxApkSizeBytes: number;
  maxExtractedEntries: number;
  maxTotalExtractedBytes: number;
  maxSingleEntryBytes: number;
  maxEntryPathLength: number;
  maxDirectoryDepth: number;
  maxCompressionRatio: number;
  minCompressionRatioCheckBytes: number;
  minFreeStorageBufferBytes: number;
}

export interface AppSettings {
  themeMode: ThemeMode;
  defaultWorkspaceLayout: WorkspaceLayoutMode;
  loggingEnabled: boolean;
  minimumLogLevel: LogLevel;
  securityLimitPreset: SecurityLimitPreset;
  securityLimits: SecurityLimits;
  aiAutoContinue: boolean;
  aiAutoContinueResponses: boolean;
  aiAutoContinueMaxBatches: number;
  aiAutoContinueMaxMinutes: number;
  aiAutoContinueIntervalSeconds: number;
}

export interface ImportedFileMetadata {
  displayName: string;
  byteSize: number;
  mimeType: string;
  sha256Hex: string | null;
  sourceUriReference: string;
  importedAtEpochMs: number;
  isReadOnlySource: boolean;
}

export type ExtractionStatus =
  | 'NOT_EXTRACTED'
  | 'EXTRACTING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_WARNINGS'
  | 'FAILED'
  | 'CANCELLED';

export interface InspectorProject {
  id: string;
  name: string;
  packageNameHint: string | null;
  versionName: string | null;
  versionCode: number | null;
  minSdkVersion: number | null;
  targetSdkVersion: number | null;
  appLabel: string | null;
  containerType: ApkContainerType;
  internalSourceCopyPath: string | null;
  dexCount: number;
  nativeAbis: string[];
  splitCount: number;
  validationStatus: ValidationStatus;
  warningsSummary: string | null;
  projectState: ProjectLifecycleState;
  analysisStatus: ProjectAnalysisStatus;
  latestExtractionStatus: ExtractionStatus | null;
  latestExtractionVersion: number;
  fileMetadata: ImportedFileMetadata;
  workspaceRelativePath: string;
  createdAtEpochMs: number;
  lastOpenedAtEpochMs: number;
}

export interface SplitArtifactSummary {
  splitIdentifier: string;
  artifactType: ProjectArtifactType;
  byteSize: number;
  dexCount: number;
  nativeAbis: string[];
  sha256Hex: string;
  archiveEntryName: string;
}

export interface ImportWarning {
  code: string;
  title: string;
  detail: string;
}

export interface ApkValidationSummary {
  containerType: ApkContainerType;
  validationStatus: ValidationStatus;
  packageName: string | null;
  versionName: string | null;
  versionCode: number | null;
  minSdkVersion: number | null;
  targetSdkVersion: number | null;
  appLabel: string | null;
  dexCount: number;
  nativeAbis: string[];
  totalArchiveEntries: number;
  totalUncompressedBytes: number;
  splits: SplitArtifactSummary[];
  warnings: ImportWarning[];
  signingSchemeLabel: string | null;
  signingCertSha256: string | null;
  debuggable: boolean;
  resizeableActivity: boolean;
  hasLauncherActivity: boolean;
  requestedPermissions: string[];
}

export type StorageOutcome =
  | 'COPIED_WITH_SOURCE_REFERENCE'
  | 'COPIED_ONLY'
  | 'TEMP_CLEANED'
  | 'REJECTED';

export interface ApkImportResult {
  project: InspectorProject;
  validationSummary: ApkValidationSummary;
  storageOutcome: StorageOutcome;
}

export type AnalysisJobStateKind =
  | 'IDLE'
  | 'QUEUED'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'CANCELLED'
  | 'FAILED';

export interface AnalysisJobRecord {
  jobId: string;
  projectId: string;
  projectName: string | null;
  sessionType: SessionType;
  jobType: string;
  stateKind: AnalysisJobStateKind;
  progressPercent?: number;
  stageLabel?: string;
  completedAtEpochMs?: number;
  error?: AppError;
  createdAtEpochMs: number;
  updatedAtEpochMs: number;
}

export interface ActivityEventRecord {
  id: number;
  actionTitle: string;
  detail: string;
  timestampEpochMs: number;
}

export interface LogEntry {
  id: number;
  level: LogLevel;
  tag: string;
  message: string;
  timestampEpochMs: number;
  diagnosticId?: string;
  redactionsApplied: number;
}

export interface CrashReport {
  diagnosticId: string;
  exceptionType: string;
  errorCode?: string;
  redactedMessage: string;
  redactedStack?: string;
  componentStack?: string;
  sourceStage?: string;
  lastOperation?: string | null;
  projectId?: string | null;
  appVersion?: string;
  timestampEpochMs: number;
}

export interface DetailedStorageStats {
  workspacePathLabel: string;
  availableBytes: number;
  usedWorkspaceBytes: number;
  sourceBlobsBytes: number;
  sourceBlobsCount: number;
  derivedCacheBytes: number;
  derivedCacheEntries: number;
  usedDiagnosticsBytes: number;
  isWritable: boolean;
  evictionWarning: string;
}

export type TestingLabEvidenceType = 'TEST_FIXTURE';
export type TestingLabOutcome = 'PASS' | 'FAIL' | 'SKIPPED';

export interface TestingLabCaseResult {
  testId: string;
  testVersion: string;
  title: string;
  category:
    | 'IMPORT_VALIDATION'
    | 'ARCHIVE_INTEGRITY'
    | 'PARSERS'
    | 'SECURITY_RULES'
    | 'EDITOR_SAFETY'
    | 'BRIDGE_AND_CAPS'
    | 'RELIABILITY';
  fixtureId: string;
  fixtureSha256: string;
  environment: 'BROWSER_WEB' | 'NODE_TEST';
  startedAtIso: string;
  endedAtIso: string;
  durationMs: number;
  outcome: TestingLabOutcome;
  evidenceType: TestingLabEvidenceType;
  logs: string[];
  diagnostic?: string;
}

export interface TestingLabRunReport {
  schemaVersion: string;
  runnerVersion: string;
  evidenceType: TestingLabEvidenceType;
  environment: 'BROWSER_WEB' | 'NODE_TEST';
  startedAtIso: string;
  endedAtIso: string;
  totalDurationMs: number;
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  disclaimer: string;
  results: TestingLabCaseResult[];
}

export interface WorkspaceStorageSummary {
  workspacePathLabel: string;
  availableBytes: number;
  usedWorkspaceBytes: number;
  usedDiagnosticsBytes: number;
  isWritable: boolean;
}

export type CapabilityCategory =
  | 'STATIC_ANALYSIS'
  | 'STORAGE_AND_PERMISSIONS'
  | 'RUNTIME_ISOLATION';

export type CapabilityStatus =
  | 'READY'
  | 'NOT_REQUIRED'
  | 'PLANNED_PART_02'
  | 'ISOLATED'
  | 'UNAVAILABLE';

export type CapabilityReadinessStatus =
  | 'READY_TESTED'
  | 'IMPLEMENTED_LIMITED'
  | 'PARTIAL'
  | 'UI_ONLY'
  | 'BLOCKED_BY_PLATFORM'
  | 'DISABLED_SECURITY'
  | 'NOT_IMPLEMENTED';

export interface CapabilityItem {
  id: string;
  title: string;
  summary: string;
  category: CapabilityCategory;
  status: CapabilityStatus;
  readinessStatus?: CapabilityReadinessStatus;
  platform?: string;
  limitations?: string;
  evidence?: string;
}

export interface PermissionAuditRecord {
  permissionName: string;
  isRequested: boolean;
  rationale: string;
}

// Extraction Engine Models
export type ExtractedArtifactCategory =
  | 'MANIFEST'
  | 'DEX'
  | 'RESOURCES'
  | 'LAYOUTS'
  | 'ASSETS'
  | 'NATIVE_LIBS'
  | 'SIGNING'
  | 'OTHER';

export interface ExtractedArtifactEntry {
  id: string;
  projectId: string;
  extractionVersion: number;
  archivePath: string;
  outputRelativePath: string;
  category: ExtractedArtifactCategory;
  byteSize: number;
  compressedSize: number;
  sha256Hex: string;
  isText: boolean;
  storedContent?: boolean;
}

export interface ManifestComponentRecord {
  kind: 'activity' | 'service' | 'receiver' | 'provider';
  name: string;
  exported: boolean | null;
  isLauncher: boolean;
  intentActions: string[];
}

export interface DecodedManifestOverview {
  packageName: string | null;
  versionName: string | null;
  versionCode: number | null;
  minSdkVersion: number | null;
  targetSdkVersion: number | null;
  maxSdkVersion?: number | null;
  appLabel: string | null;
  debuggable: boolean;
  allowBackup?: boolean | null;
  usesCleartextTraffic?: boolean | null;
  networkSecurityConfig?: string | null;
  resizeableActivity: boolean;
  permissions: string[];
  features?: string[];
  components: ManifestComponentRecord[];
  decodedXml: string;
  isBinaryDecoded: boolean;
  warnings: string[];
}

export interface ExtractionWarning {
  code: string;
  title: string;
  detail: string;
  entryPath?: string;
}

export interface ExtractionInventorySummary {
  entryCount: number;
  dexCount: number;
  nativeAbis: string[];
  storedCount: number;
  signatureMetaCount: number;
}

export interface ExtractionReport {
  projectId: string;
  extractionVersion: number;
  status: ExtractionStatus;
  completedAtEpochMs: number;
  totalEntries: number;
  totalUncompressedBytes: number;
  categoryCounts: Record<ExtractedArtifactCategory, number>;
  warnings: ExtractionWarning[];
  manifestOverview: DecodedManifestOverview | null;
  artifacts: ExtractedArtifactEntry[];
  inventoryDigestSha256?: string;
  inventorySummary?: ExtractionInventorySummary;
}

// Decompiler Engine Models
export type DecompilationStatus =
  | 'COMPLETED'
  | 'PARTIALLY_COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface DecompiledMethodMetadata {
  stableId: string;
  name: string;
  displayName: string;
  descriptor: string;
  accessFlags: string[];
  returnType: string;
  parameters: string[];
  codeOffset: number | null;
  instructionCount: number;
  hasDebugLines: boolean;
  startLine: number | null;
  smaliLine: number | null;
  javaLine: number | null;
  isSyntheticOrObfuscated: boolean;
  callSites?: StaticCallSiteMetadata[];
}

export type CallInvokeKind =
  | 'INVOKE_DIRECT'
  | 'INVOKE_VIRTUAL'
  | 'INVOKE_SUPER'
  | 'INVOKE_STATIC'
  | 'INVOKE_INTERFACE'
  | 'UNKNOWN';

export interface StaticCallSiteMetadata {
  callSiteId: string;
  pcOffset: number;
  invokeKind: CallInvokeKind;
  targetClassDescriptor: string;
  targetMethodName: string;
  targetDescriptor: string;
  targetDisplayName: string;
}

export interface DecompiledFieldMetadata {
  name: string;
  displayName: string;
  type: string;
  accessFlags: string[];
  isStatic: boolean;
}

export interface DecompiledClassRecord {
  classId: string;
  dexFileName: string;
  descriptor: string;
  packageName: string;
  simpleName: string;
  effectiveDisplayName: string;
  superClassDescriptor: string | null;
  interfaces: string[];
  accessFlags: string[];
  fields: DecompiledFieldMetadata[];
  methods: DecompiledMethodMetadata[];
  stringConstants: string[];
  hasLineNumbers: boolean;
  isObfuscated: boolean;
  javaLikeCode: string;
  smaliCode: string;
  warnings: string[];
}

export interface DecodedResourceEntry {
  resourceIdHex: string;
  type: string;
  name: string;
  qualifier: string;
  value: string;
  isFilePath: boolean;
}

export interface MappingFileRecord {
  id: string;
  projectId: string;
  fileName: string;
  sha256Hex: string;
  classMappingsCount: number;
  memberMappingsCount: number;
  uploadedAtEpochMs: number;
  isActive: boolean;
  rawText: string;
}

export interface DecompilationJobSummary {
  jobId: string;
  projectId: string;
  cacheKey: string;
  providerId: string;
  providerVersion: string;
  extractionVersion: number;
  activeMappingSha256: string | null;
  status: DecompilationStatus;
  completedAtEpochMs: number;
  totalDexCount: number;
  totalClassCount: number;
  decompiledClassCount: number;
  totalMethodCount: number;
  decodedResourceCount: number;
  cacheHit: boolean;
  warnings: string[];
}

export interface NativeBaksmaliHydrationPage {
  dexFileName: string;
  snapshotId: string;
  outputDirRelativePath: string;
  hydratedCount: number;
  totalDiscovered: number;
  hasMore: boolean;
  nextOffset: number;
}

export interface DecompilerProjectData {
  job: DecompilationJobSummary;
  classes: DecompiledClassRecord[];
  resources: DecodedResourceEntry[];
  xmlDocuments: { path: string; content: string; type: string }[];
  dexVersions: { dexFileName: string; version: string; classCount: number; methodCount: number; stringCount: number; warnings: string[] }[];
  completenessLedger?: import('../features/apkBuild/decompilationCompletenessLedger').DecompilationCompletenessLedger;
  nativeBaksmaliPages?: NativeBaksmaliHydrationPage[];
}

// Explorer & Search Models
export type ExplorerDocumentFormat =
  | 'JAVA_LIKE_RECONSTRUCTED'
  | 'SMALI'
  | 'DECODED_XML'
  | 'RESOURCE_TABLE'
  | 'TEXT_RAW';

export type SearchScope =
  | 'CLASS_PACKAGE'
  | 'METHOD_DESCRIPTOR'
  | 'FIELD_NAME'
  | 'STRING_CONSTANT'
  | 'RESOURCE_NAME_VALUE'
  | 'MANIFEST_COMPONENT'
  | 'DECOMPILED_TEXT'
  | 'SMALI_TEXT';

export type SearchMatchMode = 'SUBSTRING' | 'PREFIX' | 'EXACT' | 'REGEX';

export interface SearchIndexEntry {
  id: string;
  scope: SearchScope;
  title: string;
  snippet: string;
  documentId: string;
  documentFormat: ExplorerDocumentFormat;
  dexFileName?: string;
  packageName?: string;
  symbolId?: string;
  lineNumber: number | null;
  locationResolvable: boolean;
}

export interface ExplorerBookmark {
  id: string;
  projectId: string;
  documentId: string;
  label: string;
  format: ExplorerDocumentFormat;
  symbolId?: string;
  createdAtEpochMs: number;
}

export interface ExplorerRecentItem {
  id: string;
  projectId: string;
  documentId: string;
  label: string;
  format: ExplorerDocumentFormat;
  openedAtEpochMs: number;
}

export interface ExplorerProjectState {
  lastDocumentId: string | null;
  preferredFormat: ExplorerDocumentFormat;
  fontSizePx: number;
  wordWrap: boolean;
  showGutter: boolean;
  showDetailsPane: boolean;
  bookmarks: ExplorerBookmark[];
  recents: ExplorerRecentItem[];
  recentSearches: string[];
}

// Reconstructed Preview & Dual Preview Models
export type PreviewMode = 'RECONSTRUCTED' | 'ACTUAL_ANDROID';

export type PreviewEvidenceSource =
  | 'DECODED_XML_LAYOUT'
  | 'DECODED_RESOURCE_FILE'
  | 'RESOURCE_TABLE_VALUE'
  | 'RESOURCE_TABLE'
  | 'MANIFEST_METADATA'
  | 'MANIFEST'
  | 'STATIC_CODE_REFERENCE'
  | 'NAVIGATION_GRAPH'
  | 'COMPOSE_STATIC_METADATA'
  | 'INFERRED_RELATIONSHIP'
  | 'USER_OVERRIDE'
  | 'SYNTHETIC_PLACEHOLDER'
  | 'UNSUPPORTED_OR_UNKNOWN';

export type PreviewScreenKind =
  | 'ACTIVITY'
  | 'FRAGMENT'
  | 'COMPOSE_DESTINATION'
  | 'DIALOG'
  | 'LAYOUT_ONLY'
  | 'UNKNOWN';

export type PreviewConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW';

export type PreviewDiagnosticCode =
  | 'PREVIEW_NO_LAYOUTS'
  | 'PREVIEW_NO_MANIFEST'
  | 'PREVIEW_MALFORMED_XML'
  | 'PREVIEW_RESOURCE_MISSING'
  | 'PREVIEW_RESOURCE_CYCLE'
  | 'PREVIEW_UNSUPPORTED_WIDGET'
  | 'PREVIEW_COMPOSE_RUNTIME_REQUIRED'
  | 'PREVIEW_DYNAMIC_CONTENT_UNKNOWN'
  | 'PREVIEW_RENDERER_ERROR'
  | 'PREVIEW_PROFILE_UNSUPPORTED'
  | 'PREVIEW_CACHE_INVALIDATED'
  | 'PREVIEW_DECOMPILER_REQUIRED'
  | 'PREVIEW_NO_LAYOUT_LINKED'
  | 'PREVIEW_MISSING_RESOURCES'
  | 'PREVIEW_SPLIT_RESOURCE_MISSING'
  | 'PREVIEW_EMPTY_XML'
  | 'PREVIEW_THEME_SPLASH_ONLY'
  | 'PREVIEW_PROGRAMMATIC_UI'
  | 'PREVIEW_RESOURCE_UNRESOLVED'
  | 'PREVIEW_BINARY_XML_ERROR'
  | 'PREVIEW_CANCELLED'
  | 'PREVIEW_CONSTRAINT_INCOMPLETE';

export type LayoutDiagnosticStage =
  | 'PARSE'
  | 'RESOURCE_RESOLVE'
  | 'REGISTRY'
  | 'LAYOUT_ENGINE'
  | 'RENDER'
  | 'COMPILATION';

export type LayoutDiagnosticRecoveryTarget =
  | 'RAW_XML'
  | 'RESOURCES_TAB'
  | 'EXPLORER_XML'
  | 'EXPLORER_CLASS'
  | 'ACTUAL_PREVIEW';

export interface LayoutDiagnosticLocation {
  layoutPath?: string;
  line?: number;
  tag?: string;
  nodeId?: string;
}

export interface LayoutDiagnosticRecoveryAction {
  label: string;
  target: LayoutDiagnosticRecoveryTarget;
  targetId?: string;
}

export type WidgetSupportTier =
  | 'FULL_STATIC'
  | 'APPROXIMATED'
  | 'PLACEHOLDER'
  | 'RUNTIME_REQUIRED';

export interface PreviewInteractionEvent {
  id: string;
  timestampIso: string;
  screenId: string;
  nodeId: string;
  action: 'TAP' | 'TEXT_INPUT' | 'TOGGLE' | 'SELECT' | 'SEEK' | 'SCROLL' | 'TAB' | 'NAVIGATE' | 'RESET';
  result: string;
  evidenceOrigin: PreviewEvidenceSource;
  isSimulated: true;
}

export type DeviceFormFactor = 'COMPACT' | 'MEDIUM' | 'EXPANDED';
export type DensityBucket = 'mdpi' | 'hdpi' | 'xhdpi' | 'xxhdpi' | 'xxxhdpi';

export interface DevicePreviewProfile {
  formFactor: DeviceFormFactor;
  orientation: 'PORTRAIT' | 'LANDSCAPE';
  effectiveWidthDp: number;
  effectiveHeightDp: number;
  densityBucket: DensityBucket;
  apiLevel: 26 | 31 | 35;
  localeTag: string;
  nightMode: boolean;
}

export interface DiscoveredPreviewScreen {
  id: string;
  title: string;
  subtitle: string;
  layoutPath: string;
  activityName?: string;
  isLauncher: boolean;
  sourceKind: 'MANIFEST_LINKED' | 'LAYOUT_XML_ONLY';
  confidence: 'HIGH' | 'INFERRED';
  evidenceSource: PreviewEvidenceSource;
  qualifierLabel: string;
  // Extended Dual Preview provenance fields (optional for backward compatibility)
  kind?: PreviewScreenKind;
  discoveryMethod?: string;
  evidence?: string[];
  confidenceLevel?: PreviewConfidenceLevel;
  unsupportedFeatures?: string[];
  parentScreenId?: string;
  navigationTargetIds?: string[];
  compilationStatus?: 'PENDING' | 'READY' | 'PARTIAL' | 'ERROR' | 'RUNTIME_REQUIRED';
}

export interface SafeDrawablePreview {
  kind: 'SHAPE' | 'VECTOR' | 'LAYER_LIST' | 'SELECTOR' | 'ADAPTIVE_ICON' | 'RASTER' | 'NINE_PATCH_APPROX';
  solidColor?: string;
  gradientColors?: string[];
  gradientAngle?: number;
  strokeColor?: string;
  strokeWidthDp?: number;
  cornerRadiusDp?: number;
  cornerRadiiDp?: {
    topLeft?: number;
    topRight?: number;
    bottomRight?: number;
    bottomLeft?: number;
  };
  paddingDp?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  vectorPaths?: Array<{
    d: string;
    fillColor?: string;
    strokeColor?: string;
    strokeWidth?: number;
  }>;
  layerCount?: number;
  layerDrawables?: string[];
  stateCount?: number;
  foregroundRef?: string;
  backgroundRef?: string;
  note?: string;
}

export interface PreviewIrNode {
  id: string;
  parentId?: string | null;
  resourceId?: string;
  tag: string;
  displayLabel: string;
  attributes: Record<string, string>;
  resolvedProps: {
    text?: string;
    hint?: string;
    background?: string;
    textColor?: string;
    hintColor?: string;
    tint?: string;
    alpha?: number;
    textSizeDp?: number;
    textStyle?: string;
    fontFamily?: string;
    maxLines?: number;
    widthMode?: string;
    heightMode?: string;
    weight?: number;
    orientation?: 'horizontal' | 'vertical';
    paddingDp?: number;
    paddingTopDp?: number;
    paddingRightDp?: number;
    paddingBottomDp?: number;
    paddingLeftDp?: number;
    marginDp?: number;
    marginTopDp?: number;
    marginRightDp?: number;
    marginBottomDp?: number;
    marginLeftDp?: number;
    cornerRadiusDp?: number;
    elevationDp?: number;
    src?: string;
    contentDescription?: string;
    gravity?: string;
    visibility?: string;
    enabled?: boolean;
    checked?: boolean;
    progress?: number;
    maxProgress?: number;
    entries?: string[];
    themeStyleName?: string;
    drawablePreview?: SafeDrawablePreview;
    layoutId?: string;
  };
  evidence: Record<string, PreviewEvidenceSource>;
  isUnsupported: boolean;
  unsupportedReason?: string;
  inferredNavigationTarget?: string;
  interactionDescriptor?: {
    kind: 'BUTTON' | 'INPUT' | 'TOGGLE' | 'SEEK' | 'SPINNER' | 'TAB' | 'LIST' | 'SCROLL' | 'NONE';
    staticDestination?: string;
  };
  diagnosticIds?: string[];
  sourceLine?: number;
  rendererId?: string;
  supportTier?: WidgetSupportTier;
  approximationLimits?: string[];
  children: PreviewIrNode[];
}

export interface PreviewDiagnostic {
  severity: 'WARN' | 'ERROR' | 'INFO';
  code: string;
  message: string;
  nodeId?: string;
  recovery?: string;
  stage?: LayoutDiagnosticStage;
  sourceLocation?: LayoutDiagnosticLocation;
  recoveryAction?: LayoutDiagnosticRecoveryAction;
}

export interface LayoutDiagnostic extends PreviewDiagnostic {
  stage: LayoutDiagnosticStage;
}

export interface CompiledLayoutResult {
  screen: DiscoveredPreviewScreen;
  root: PreviewIrNode | null;
  rawXml: string;
  diagnostics: PreviewDiagnostic[];
  nodeCount: number;
  usedQualifiers: string[];
  zeroNodeReason?: string;
  cacheKey?: string;
  cacheHit?: boolean;
  schemaVersion?: string;
}

// Actual Preview Models
export type ActualSessionLifecycleState =
  | 'NOT_PREPARED'
  | 'READY_FOR_CONSENT'
  | 'AWAITING_USER_CONFIRMATION'
  | 'BLOCKED'
  | 'UNAVAILABLE_IN_BROWSER';

export interface CompatibilityCheckItem {
  id: string;
  label: string;
  value: string;
  status: 'PASS' | 'WARN' | 'BLOCKING' | 'INFO';
  detail: string;
  evidenceSource?: 'STATIC_ANALYSIS' | 'BROWSER_RUNTIME' | 'OBSERVED_DEVICE' | 'UNAVAILABLE';
  limitation?: string;
}

export interface CompatibilityReport {
  packageName: string | null;
  versionLabel: string;
  minSdk: number | null;
  targetSdk: number | null;
  nativeAbis: string[];
  signingSchemeLabel: string | null;
  signingCertSha256: string | null;
  splitCount: number;
  hasLauncherActivity: boolean;
  resizeableActivity: boolean;
  requestedPermissions: string[];
  recommendedStrategy: 'STRATEGY_A_OS_INSTALL' | 'STRATEGY_B_VIRTUAL_ENV' | 'STRATEGY_C_STATIC_FALLBACK';
  blockingCount: number;
  checks: CompatibilityCheckItem[];
}

export interface RuntimeScreenshotRecord {
  id: string;
  projectId: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
  capturedAtEpochMs: number;
  sourceLabel: string;
  dataUrl: string;
}

// Runtime Instrumentation Models
export type RuntimeEventCategory =
  | 'SESSION_LIFECYCLE'
  | 'UI_CALLBACK'
  | 'METHOD_TRACE'
  | 'EXCEPTION'
  | 'NETWORK_METADATA'
  | 'FILE_DATABASE_METADATA'
  | 'CUSTOM_PROBE';

export type RuntimeProvenance = 'OBSERVED' | 'SAMPLED' | 'UNAVAILABLE';

export type EvidenceOrigin =
  | 'DEVICE_COMPANION'
  | 'IMPORTED_LOG'
  | 'STATIC_ANALYSIS'
  | 'REA_SELF_TEST'
  | 'SYNTHETIC_FIXTURE';

export type EvidenceConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

export type RuntimeDiagnosticFlag =
  | 'PRIVACY_REDACTED'
  | 'DROPPED_OVERFLOW_SUMMARY'
  | 'MALFORMED_PAYLOAD_RECOVERED'
  | 'DUPLICATE_TIMESTAMP'
  | 'OUT_OF_ORDER_TIMESTAMP';

export type RuntimeSessionState = 'IDLE' | 'ACTIVE' | 'PAUSED' | 'STOPPED' | 'INTERRUPTED';

export interface RuntimeEvent {
  schemaVersion: 1;
  eventId: string;
  sessionId: string;
  projectId: string;
  sequenceNumber: number;
  monotonicNanos: number;
  wallClockEpochMs: number;
  packageName: string;
  threadName: string;
  category: RuntimeEventCategory;
  classOrComponent: string;
  methodOrAction: string;
  durationMicros: number | null;
  exceptionType: string | null;
  sanitizedDetail: string;
  providerId: string;
  providerVersion: string;
  provenance: RuntimeProvenance;
  evidenceOrigin?: EvidenceOrigin;
  confidence?: EvidenceConfidence;
  sourceLineNumber?: number | null;
  sourceFileName?: string | null;
  sourceFileHash?: string | null;
  parserVersion?: string | null;
  droppedSincePrevious: number;
  diagnosticFlags: RuntimeDiagnosticFlag[];
  parentEventId?: string | null;
  processName?: string | null;
}

export interface RuntimeSessionSummary {
  sessionId: string;
  projectId: string;
  providerId: string;
  providerName: string;
  state: RuntimeSessionState;
  startedAtEpochMs: number;
  endedAtEpochMs: number | null;
  totalObservedEvents: number;
  totalDroppedEvents: number;
  redactionCount: number;
}

// Part 11: Interactive Call Graph and Timeline Models
export type GraphLayerKind = 'STATIC' | 'RUNTIME' | 'COMPARISON';

export type GraphEvidenceType =
  | 'STATICALLY_INFERRED'
  | 'RUNTIME_OBSERVED'
  | 'UNRESOLVED'
  | 'EXTERNAL'
  | 'AGGREGATED'
  | 'SAMPLED_INCOMPLETE';

export type GraphNodeStatus =
  | 'INTERNAL_DEX'
  | 'EXTERNAL_LIBRARY'
  | 'UNRESOLVED'
  | 'RUNTIME_COMPONENT'
  | 'NATIVE_BOUNDARY'
  | 'AGGREGATED_GROUP';

export type ResolutionConfidence = 'EXACT' | 'OVERLOAD_CANDIDATE' | 'HEURISTIC' | 'UNRESOLVED' | 'OBSERVED';

export interface CallGraphNode {
  id: string;
  stableSymbolId: string;
  descriptor: string;
  displayName: string;
  shortLabel: string;
  packageName: string;
  dexOrigin: string | null;
  classId?: string;
  methodId?: string;
  smaliLine?: number | null;
  javaLine?: number | null;
  status: GraphNodeStatus;
  evidence: GraphEvidenceType;
  isSampledOrIncomplete: boolean;
  isObfuscated?: boolean;
  isNative?: boolean;
  isReflectionOrDynamic?: boolean;
  inDegree: number;
  outDegree: number;
  observedCallCount?: number;
  totalDurationMicros?: number | null;
  sessionId?: string | null;
  threadNames?: string[];
  category?: RuntimeEventCategory | null;
  warnings: string[];
}

export interface CallGraphEdge {
  id: string;
  sourceId: string;
  targetId: string;
  callSiteId: string;
  invokeKind: CallInvokeKind | 'RUNTIME_CORRELATED';
  targetResolution: string;
  evidence: GraphEvidenceType;
  confidence: ResolutionConfidence;
  pcOffset?: number | null;
  callCount: number;
  isIncomplete: boolean;
  sessionId?: string | null;
  threadName?: string | null;
  durationMicros?: number | null;
  eventIds?: string[];
}

export interface CallGraphProvenance {
  layer: GraphLayerKind;
  projectId: string;
  projectName: string;
  packageName: string | null;
  extractionVersion: number | null;
  decompilerCacheKey: string | null;
  sessionId: string | null;
  providerId: string | null;
  generatedAtEpochMs: number;
  hasIncompleteReachability: boolean;
  limitations: string[];
  totalDroppedEvents: number;
  totalSampledEvents: number;
  hasReliableParentChildCorrelation: boolean;
}

export interface CallGraphModel {
  provenance: CallGraphProvenance;
  nodes: CallGraphNode[];
  edges: CallGraphEdge[];
  totalRawNodeCount: number;
  totalRawEdgeCount: number;
}

export interface RuntimeActivityRow {
  id: string;
  symbolKey: string;
  classOrComponent: string;
  methodOrAction: string;
  category: RuntimeEventCategory;
  threadName: string;
  eventCount: number;
  sampledCount: number;
  droppedCount: number;
  totalDurationMicros: number;
  firstMonotonicNanos: number;
  lastMonotonicNanos: number;
  firstWallClockMs: number;
  lastWallClockMs: number;
  eventIds: string[];
  evidence: GraphEvidenceType;
}

export interface RuntimeGraphResult {
  ok: true;
  mode: 'CORRELATED_CALL_GRAPH' | 'UNCORRELATED_SEQUENCE';
  graph: CallGraphModel;
  activityRows: RuntimeActivityRow[];
  orderedEvents: RuntimeEvent[];
  threads: string[];
  sessionIds: string[];
}

export interface RuntimeGraphError {
  ok: false;
  code: 'MISMATCHED_PROJECT' | 'MISMATCHED_SESSION' | 'NO_EVENTS';
  message: string;
}

export interface TimelineAggregationBucket {
  id: string;
  label: string;
  startEpochMs: number;
  endEpochMs: number;
  startMonotonicNanos: number;
  endMonotonicNanos: number;
  eventCount: number;
  droppedCount: number;
  sampledCount: number;
  errorCount: number;
  redactedCount: number;
  categories: Partial<Record<RuntimeEventCategory, number>>;
  eventIds: string[];
}

export interface LayoutPoint {
  x: number;
  y: number;
  layer: number;
}

export interface CallGraphLayoutResult {
  positions: Record<string, LayoutPoint>;
  width: number;
  height: number;
  usedFallback: boolean;
}

export interface CallGraphFilterState {
  search: string;
  packageFilter: string;
  dexFilter: string;
  evidenceFilter: 'ALL' | GraphEvidenceType;
  categoryFilter: 'ALL' | RuntimeEventCategory;
  threadFilter: string;
  sessionFilter: string;
  symbolFilter: string;
  timeRangeStartMs: number | null;
  timeRangeEndMs: number | null;
}

export interface CallGraphExportEnvelope {
  schemaVersion: '1.0';
  exportType: 'CALL_GRAPH' | 'RUNTIME_TIMELINE';
  exportedAtEpochMs: number;
  projectIdentity: {
    projectId: string;
    projectName: string;
    packageName: string | null;
    extractionVersion: number | null;
    decompilerCacheKey: string | null;
  };
  sessionIdentity: {
    sessionId: string | null;
    providerId: string | null;
  } | null;
  evidenceLabels: GraphEvidenceType[];
  filters: Partial<CallGraphFilterState>;
  limitations: string[];
  redactionNotice: string;
  payload: unknown;
}

// Part 12: Code Editor and Modification System Models
export type EditableArtifactFormat =
  | 'DECODED_XML'
  | 'TEXT_RESOURCE'
  | 'SMALI'
  | 'JAVA_LIKE_RECONSTRUCTED'
  | 'BINARY_RESOURCE_TABLE'
  | 'COMPILED_DEX'
  | 'NATIVE_LIBRARY'
  | 'SIGNING_META'
  | 'BINARY_OR_UNKNOWN';

export type EditSupportLevel = 'EDITABLE' | 'READ_ONLY';

export interface ArtifactEditCapability {
  format: EditableArtifactFormat;
  supportLevel: EditSupportLevel;
  canSave: boolean;
  label: string;
  reason: string;
  validatorId: string | null;
  validatorVersion: string | null;
  writeBackPath: string | null;
}

export type EditorDiagnosticSeverity = 'ERROR' | 'WARN' | 'INFO';

export interface EditorDiagnostic {
  id: string;
  severity: EditorDiagnosticSeverity;
  code: string;
  message: string;
  line: number | null;
  column: number | null;
  explanation: string;
  repairHint?: string;
}

export type EditorValidationStatus = 'VALID' | 'VALID_WITH_WARNINGS' | 'INVALID';

export interface EditorValidationResult {
  status: EditorValidationStatus;
  validatorId: string;
  validatorVersion: string;
  diagnostics: EditorDiagnostic[];
  encoding: 'UTF-8' | 'UTF-8_WITH_ISSUES';
  lineEnding: 'LF' | 'CRLF' | 'MIXED' | 'NONE';
  byteSize: number;
  validatedAtEpochMs: number;
}

export type RevisionChangeType = 'EDIT' | 'RESTORE' | 'FORMAT_EXPLICIT' | 'TRANSACTION_EDIT';

export interface WorkingCopyRevision {
  revisionId: string;
  projectId: string;
  artifactId: string;
  artifactPath: string;
  format: EditableArtifactFormat;
  workingRevisionNumber: number;
  parentRevisionId: string | null;
  restoredFromRevisionId: string | null;
  changeType: RevisionChangeType;
  timestampEpochMs: number;
  originalSha256: string;
  contentSha256: string;
  byteSize: number;
  content: string;
  validationStatus: EditorValidationStatus;
  diagnosticsCount: number;
  note: string;
}

export interface WorkingCopyDraft {
  projectId: string;
  artifactId: string;
  artifactPath: string;
  format: EditableArtifactFormat;
  content: string;
  baseRevisionId: string | null;
  updatedAtEpochMs: number;
}

export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  originalLine: number | null;
  modifiedLine: number | null;
  text: string;
}

export interface ImpactDependencyItem {
  id: string;
  kind: 'RESOURCE' | 'MANIFEST' | 'LAYOUT' | 'CLASS_SYMBOL' | 'BUILD_IMPLICATION';
  label: string;
  certainty: 'CERTAIN' | 'POSSIBLE_IMPACT';
  detail: string;
}

export interface ChangeImpactReport {
  artifactPath: string;
  format: EditableArtifactFormat;
  items: ImpactDependencyItem[];
  hasUncertainDependencies: boolean;
  requiresFullRebuild: boolean;
  disclaimer: string;
}

export interface EditorToPreviewChangeEvent {
  eventId: string;
  schemaVersion: '1.0';
  projectId: string;
  workingRevision: number;
  artifactId: string;
  artifactPath: string;
  revisionId: string;
  contentHash: string;
  changeType: RevisionChangeType;
  affectedResourceIds: string[];
  affectedSymbolIds: string[];
  validationResult: EditorValidationStatus;
  requiresRebuild: boolean;
  appliedToRunningProcess: false;
  emittedAtEpochMs: number;
}

export interface EditorTransactionInput {
  artifactId: string;
  artifactPath: string;
  format: EditableArtifactFormat;
  originalContent: string;
  originalSha256: string;
  newContent: string;
  changeType: RevisionChangeType;
  note?: string;
  restoredFromRevisionId?: string | null;
  expectedParentRevisionId?: string | null;
}

export interface EditorTransactionResult {
  ok: true;
  workingRevision: number;
  revisions: WorkingCopyRevision[];
  changeEvents: EditorToPreviewChangeEvent[];
}

export interface EditorTransactionError {
  ok: false;
  code: 'READ_ONLY_FORMAT' | 'VALIDATION_FAILED' | 'PATH_REJECTED' | 'SIZE_LIMIT_EXCEEDED' | 'STALE_REVISION' | 'PERSISTENCE_ERROR';
  message: string;
  artifactPath: string;
  diagnostics?: EditorDiagnostic[];
}

// Part 13: Live Update Engine Models
export type UpdateOutcome =
  | 'NO_CHANGES'
  | 'LIVE_UPDATE_SUPPORTED'
  | 'RELOAD_REQUIRED'
  | 'PROCESS_RESTART_REQUIRED'
  | 'REBUILD_REQUIRED'
  | 'REINSTALL_REQUIRED'
  | 'UNSUPPORTED'
  | 'FAILED'
  | 'PARTIALLY_APPLIED';

export type UpdateTargetType =
  | 'RECONSTRUCTED_PREVIEW'
  | 'DEBUG_SELF_TEST_TARGET'
  | 'IMPORTED_RELEASE_APK'
  | 'UNKNOWN_TARGET';

export type UpdateMode =
  | 'IN_PLACE'
  | 'RESOURCE_RELOAD'
  | 'PROCESS_RESTART'
  | 'REBUILD_REQUIRED'
  | 'UNSUPPORTED';

export type RollbackSupport = 'SUPPORTED' | 'BEST_EFFORT' | 'UNAVAILABLE';

export type UpdateTransactionState =
  | 'STAGED'
  | 'APPLYING'
  | 'VERIFYING'
  | 'SUCCEEDED'
  | 'PARTIALLY_APPLIED'
  | 'ROLLED_BACK'
  | 'FAILED'
  | 'CANCELLED'
  | 'REBUILD_REQUIRED'
  | 'PROCESS_DIED_RECOVERY_REQUIRED';

export interface UpdateDiagnostic {
  id: string;
  severity: 'ERROR' | 'WARN' | 'INFO';
  code: string;
  message: string;
  detail: string;
  artifactPath?: string;
}

export interface LiveUpdateCapabilities {
  providerId: string;
  providerName: string;
  providerVersion: string;
  availableInCurrentEnvironment: boolean;
  supportedTargetTypes: UpdateTargetType[];
  supportedBuildModes: ('INSPECTOR_PREVIEW' | 'DEBUGGABLE_SELF_TEST' | 'RELEASE_APK')[];
  supportedArtifactFormats: EditableArtifactFormat[];
  requiredConfiguration: string;
  supportedAndroidVersions: string;
  updateMode: UpdateMode;
  rollbackSupport: RollbackSupport;
  rollbackLimitation: string;
  verificationMethod: string;
  limitations: string[];
  affectsRunningTargetApk: boolean;
}

export interface UpdateArtifactChange {
  artifactId: string;
  artifactPath: string;
  format: EditableArtifactFormat;
  revisionId: string;
  workingRevisionNumber: number;
  preUpdateSha256: string;
  postUpdateSha256: string;
  content: string;
  validationStatus: EditorValidationStatus;
  affectedResourceIds: string[];
  affectedSymbolIds: string[];
}

export interface UpdateRequest {
  requestId: string;
  projectId: string;
  targetType: UpdateTargetType;
  targetLabel: string;
  isDebuggableTarget: boolean;
  changes: UpdateArtifactChange[];
  requestedAtEpochMs: number;
}

export interface UpdateVerification {
  verified: boolean;
  method: string;
  checkedAtEpochMs: number;
  expectedHash: string;
  observedHash: string | null;
  mismatchDetected: boolean;
  summary: string;
  evidence: string[];
}

export interface UpdatePlan {
  planId: string;
  requestId: string;
  projectId: string;
  providerId: string;
  providerName: string;
  targetType: UpdateTargetType;
  targetLabel: string;
  outcome: UpdateOutcome;
  actionLabel: string;
  canExecuteNow: boolean;
  requiresConfirmation: boolean;
  expectedInterruption: string;
  rollbackSupport: RollbackSupport;
  rollbackWarning: string | null;
  affectsRunningTargetApk: boolean;
  requiresPart14BuildPipeline: boolean;
  validationPassed: boolean;
  changedArtifacts: {
    artifactId: string;
    artifactPath: string;
    format: EditableArtifactFormat;
    preUpdateSha256: string;
    postUpdateSha256: string;
    revisionNumber: number;
    outcome: UpdateOutcome;
  }[];
  affectedResourceIds: string[];
  affectedSymbolIds: string[];
  warnings: string[];
  diagnostics: UpdateDiagnostic[];
  plannedAtEpochMs: number;
}

export interface UpdateResult {
  transactionId: string;
  planId: string;
  providerId: string;
  outcome: UpdateOutcome;
  state: UpdateTransactionState;
  appliedArtifactIds: string[];
  failedArtifactIds: string[];
  verification: UpdateVerification | null;
  rollbackAttempted: boolean;
  rollbackSucceeded: boolean | null;
  rollbackDetail: string | null;
  diagnostics: UpdateDiagnostic[];
  startedAtEpochMs: number;
  completedAtEpochMs: number;
}

export interface UpdateTransactionRecord {
  transactionId: string;
  projectId: string;
  plan: UpdatePlan;
  state: UpdateTransactionState;
  preUpdateHashes: Record<string, string>;
  postUpdateHashes: Record<string, string>;
  appliedArtifactIds: string[];
  failedArtifactIds: string[];
  verification: UpdateVerification | null;
  rollbackAttempted: boolean;
  rollbackSucceeded: boolean | null;
  rollbackDetail: string | null;
  diagnostics: UpdateDiagnostic[];
  startedAtEpochMs: number;
  updatedAtEpochMs: number;
  completedAtEpochMs: number | null;
}

export interface ReconstructedPreviewSyncState {
  projectId: string;
  workingRevision: number;
  previewCacheKey: string;
  syncedArtifactIds: string[];
  syncedAtEpochMs: number;
  unresolvedResourceRefs: string[];
  sourceLabel: 'WORKING_COPY' | 'ORIGINAL_EXTRACTED';
}

export interface LiveUpdateProvider {
  readonly capabilities: LiveUpdateCapabilities;
  evaluatePlan(request: UpdateRequest): UpdatePlan;
  apply(
    plan: UpdatePlan,
    request: UpdateRequest,
    options?: {
      signal?: AbortSignal;
      onProgress?: (state: UpdateTransactionState, detail: string) => void;
    },
  ): Promise<{
    outcome: UpdateOutcome;
    appliedArtifactIds: string[];
    failedArtifactIds: string[];
    observedHash: string | null;
    targetProcessTerminated?: boolean;
    diagnostics: UpdateDiagnostic[];
  }>;
  verify(
    plan: UpdatePlan,
    request: UpdateRequest,
    observedHash: string | null,
  ): Promise<UpdateVerification>;
  rollback?(
    plan: UpdatePlan,
    request: UpdateRequest,
    appliedArtifactIds: string[],
  ): Promise<{ ok: boolean; detail: string }>;
}

// Part 15: Advanced Inspection Tools Models
export type AdvancedToolId =
  | 'native_elf_inspector'
  | 'network_static_analyzer'
  | 'network_runtime_provider'
  | 'database_static_inspector'
  | 'database_runtime_provider'
  | 'manifest_permission_analyzer'
  | 'resource_component_diagnostics'
  | 'optional_root_adapter';

export type AdvancedToolState =
  | 'AVAILABLE'
  | 'REQUIRES_USER_SETUP'
  | 'REQUIRES_DEBUG_BUILD'
  | 'REQUIRES_ISOLATED_ENV'
  | 'REQUIRES_ROOT_OR_SPECIAL_CONFIG'
  | 'UNSUPPORTED_ON_DEVICE'
  | 'DISABLED_BY_USER';

export type ConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW';
export type DiagnosticSeverity = 'INFO' | 'NOTICE' | 'WARN' | 'HIGH';
export type EvidenceSourceKind =
  | 'STATIC_MANIFEST'
  | 'STATIC_BINARY_ELF'
  | 'STATIC_DEX_OR_CODE'
  | 'STATIC_RESOURCE_XML'
  | 'STATIC_ARCHIVE_ENTRY'
  | 'STATIC_SQLITE_FILE'
  | 'AUTHORIZED_RUNTIME_PROVIDER'
  | 'UNAVAILABLE_RUNTIME_SOURCE';

export interface EvidenceRef {
  sourceKind: EvidenceSourceKind;
  location: string;
  excerpt?: string;
}

export interface AdvancedToolCapability {
  id: AdvancedToolId;
  title: string;
  summary: string;
  state: AdvancedToolState;
  defaultEnabled: boolean;
  isOptional: boolean;
  readsDescription: string;
  evidenceSource: string;
  requirements: string;
  privacyImpact: string;
  limitations: string[];
  deviceCompatibility: string;
}

export interface ElfSectionInfo {
  name: string;
  type: string;
  offset: number;
  size: number;
  flags: string[];
  address: string;
}

export interface ElfSymbolInfo {
  name: string;
  binding: 'LOCAL' | 'GLOBAL' | 'WEAK' | 'OTHER';
  symbolType: 'NOTYPE' | 'OBJECT' | 'FUNC' | 'SECTION' | 'FILE' | 'OTHER';
  visibility: 'EXPORTED' | 'IMPORTED' | 'LOCAL';
  sectionIndex: number;
  valueHex: string;
  size: number;
}

export interface ElfProgramHeaderInfo {
  type: string;
  flags: string[];
  offset: number;
  fileSize: number;
  memSize: number;
  align: number;
}

export interface ElfRelocationSectionInfo {
  name: string;
  type: string;
  entryCount: number;
}

export interface ElfRiskIndicator {
  id: string;
  severity: 'INFO' | 'WARN' | 'HIGH';
  title: string;
  detail: string;
  evidenceLocation: string;
  limitation: string;
}

export interface ElfAnalysisResult {
  archivePath: string;
  abi: string;
  byteSize: number;
  sha256Hex: string | null;
  parseStatus: 'PARSED' | 'PARSED_WITH_LIMITS' | 'MALFORMED' | 'LIMIT_EXCEEDED';
  errorMessage: string | null;
  elfClass: 'ELF32' | 'ELF64' | 'UNKNOWN';
  endianness: 'LITTLE' | 'BIG' | 'UNKNOWN';
  objectType: string;
  machine: string;
  entryPointHex: string | null;
  soname: string | null;
  rpath?: string | null;
  runpath?: string | null;
  buildIdHex?: string | null;
  gnuProperties?: string[];
  programHeaders?: ElfProgramHeaderInfo[];
  hasRelro?: boolean;
  hasExecutableStack?: boolean;
  relocationCount?: number;
  relocationSections?: ElfRelocationSectionInfo[];
  riskIndicators?: ElfRiskIndicator[];
  abiCompatibilityNote?: string;
  sectionCount: number;
  sections: ElfSectionInfo[];
  symbolsTruncated: boolean;
  exportedSymbols: ElfSymbolInfo[];
  importedSymbols: ElfSymbolInfo[];
  neededLibraries: string[];
  stringsTruncated: boolean;
  printableStrings: string[];
  warnings: string[];
  limitations: string[];
}

export interface NativeLibraryInventoryItem {
  archivePath: string;
  abi: string;
  fileName: string;
  byteSize: number;
  sha256Hex: string;
  hasStoredBytes: boolean;
}

export interface NativeInspectionReport {
  analyzedAtEpochMs: number;
  libraries: NativeLibraryInventoryItem[];
  elfResults: ElfAnalysisResult[];
  abisDetected: string[];
  parserLimits: {
    maxFileBytes: number;
    maxSections: number;
    maxSymbols: number;
    maxStrings: number;
  };
  executedAnyLibrary: false;
  limitations: string[];
}

export interface NetworkSecurityConfigSummary {
  configPath: string;
  baseCleartextPermitted: boolean | null;
  domainRules: { domain: string; includeSubdomains: boolean; cleartextPermitted: boolean | null }[];
  hasPinSet: boolean;
  pinDigestsCount: number;
  pinAlgorithms?: string[];
  pinExpiration?: string | null;
  pinDigestsRedacted?: string[];
  debugOverridesPresent?: boolean;
  debugOverridesTrustsUserCerts?: boolean;
  trustsUserCertificates: boolean;
  trustsSystemCertificates: boolean;
  rawExcerptRedacted: string;
}

export interface NetworkStaticIndicator {
  id: string;
  kind: 'PERMISSION' | 'CLEARTEXT_FLAG' | 'URL_STRING' | 'HOST_REFERENCE' | 'NETWORK_API_REF' | 'PINNING_CONFIG';
  value: string;
  redactionsApplied: number;
  evidence: EvidenceRef;
  confidence: ConfidenceLevel;
  note: string;
  charOffset?: number | null;
  scheme?: 'http' | 'https' | 'ws' | 'wss' | 'other';
  isSampleOrTestHost?: boolean;
  libraryName?: string;
}

export interface NetworkRuntimeObservation {
  id: string;
  observedAtEpochMs: number;
  providerId: string;
  domain: string;
  port: number | null;
  protocol: string;
  tlsVersion: string | null;
  certificateSummary: string | null;
  direction: 'OUTBOUND' | 'UNKNOWN';
  sourceNote: string;
}

export interface NetworkAnalysisReport {
  analyzedAtEpochMs: number;
  declaredNetworkPermissions: string[];
  usesCleartextTraffic: boolean | null;
  networkSecurityConfig: NetworkSecurityConfigSummary | null;
  staticIndicators: NetworkStaticIndicator[];
  runtimeProviderAvailable: boolean;
  runtimeProviderStatus: string;
  runtimeObservations: NetworkRuntimeObservation[];
  tlsPinningLimitations: string[];
  privacyGuarantees: string[];
  falsePositiveNotice: string;
}

export interface DatabaseColumnInfo {
  name: string;
  type: string;
  isSensitiveName: boolean;
}

export interface DatabaseTableSchema {
  tableName: string;
  columns: DatabaseColumnInfo[];
  createSqlRedacted: string;
  sampleRowsRedactedCount: number;
  evidenceLocation: string;
}

export interface DatabaseSchemaObject {
  objectType: 'view' | 'index' | 'trigger';
  name: string;
  tableName: string;
  sqlRedacted: string;
  evidenceLocation: string;
}

export interface DatabaseIntegrityCheckResult {
  status: 'OK' | 'WARNING' | 'INVALID';
  pageCountHeader: number | null;
  computedPageCount: number | null;
  freelistPageCount: number | null;
  writeVersion: number | null;
  readVersion: number | null;
  applicationId: number | null;
  notes: string[];
}

export interface DatabaseStaticFileInfo {
  archivePath: string;
  byteSize: number;
  sha256Hex: string;
  isSqliteMagicValid: boolean;
  pageSize: number | null;
  textEncoding: string | null;
  userVersion: number | null;
  schemaVersion: number | null;
  journalMode?: 'LEGACY_ROLLBACK' | 'WAL' | 'UNKNOWN';
  walCompanionPresent?: boolean;
  shmCompanionPresent?: boolean;
  rollbackJournalPresent?: boolean;
  integrity?: DatabaseIntegrityCheckResult;
  views?: DatabaseSchemaObject[];
  indexes?: DatabaseSchemaObject[];
  triggers?: DatabaseSchemaObject[];
  sourceClassification?: 'STATIC_PACKAGED_FILE' | 'LIVE_DEBUG_PROVIDER';
  parseStatus: 'PARSED' | 'HEADER_ONLY' | 'MALFORMED' | 'NOT_CACHED' | 'LIMIT_EXCEEDED';
  tables: DatabaseTableSchema[];
  warnings: string[];
}

export interface DatabaseCodeReference {
  kind: 'SQLITE_API' | 'ROOM_DB' | 'SHARED_PREFS' | 'DATASTORE' | 'STORAGE_PERMISSION';
  label: string;
  evidence: EvidenceRef;
}

export interface DatabaseStorageReport {
  analyzedAtEpochMs: number;
  databaseFiles: DatabaseStaticFileInfo[];
  codeAndPermissionReferences: DatabaseCodeReference[];
  runtimeProviderAvailable: boolean;
  runtimeProviderStatus: string;
  runtimeAccessScopeNote: string;
  sensitiveRedactionActive: boolean;
  redactedFieldCount: number;
  limitations: string[];
}

export type PermissionCapabilityGroup =
  | 'NETWORK'
  | 'LOCATION'
  | 'CAMERA_AUDIO'
  | 'STORAGE_MEDIA'
  | 'CONTACTS_CALLS_SMS'
  | 'NOTIFICATIONS_UI'
  | 'DEVICE_SYSTEM'
  | 'CUSTOM_OR_OTHER';

export interface ManifestPermissionDetail {
  name: string;
  shortName: string;
  group: PermissionCapabilityGroup;
  protectionLevel: 'NORMAL' | 'DANGEROUS' | 'SIGNATURE_OR_PRIVILEGED' | 'SPECIAL' | 'UNKNOWN';
  isSensitive: boolean;
  neutralExplanation: string;
  evidence: EvidenceRef;
}

export interface ManifestComponentDetail {
  kind: 'activity' | 'service' | 'receiver' | 'provider';
  name: string;
  exported: boolean | null;
  effectiveExportedReason: string;
  isLauncher: boolean;
  intentActions: string[];
  requiredPermission: string | null;
  providerAuthorities: string | null;
  evidence: EvidenceRef;
}

export interface ManifestAnalysisReport {
  analyzedAtEpochMs: number;
  packageName: string | null;
  versionName: string | null;
  versionCode: number | null;
  minSdkVersion: number | null;
  targetSdkVersion: number | null;
  debuggable: boolean | null;
  allowBackup: boolean | null;
  usesCleartextTraffic: boolean | null;
  networkSecurityConfigRef: string | null;
  permissions: ManifestPermissionDetail[];
  components: ManifestComponentDetail[];
  exportedComponentCount: number;
  providerCount: number;
  sensitivePermissionCount: number;
  runtimeGrantDisclaimer: string;
  limitations: string[];
}

export type AdvancedDiagnosticCategory =
  | 'DUPLICATE_RESOURCE'
  | 'UNRESOLVED_RESOURCE'
  | 'MISSING_VARIANT'
  | 'MANIFEST_REFERENCE'
  | 'EXPORTED_COMPONENT'
  | 'PREVIEW_LIMITATION'
  | 'HARDCODED_ENDPOINT_OR_STRING'
  | 'LARGE_RESOURCE'
  | 'NATIVE_ABI_GAP';

export interface AdvancedDiagnosticFinding {
  id: string;
  category: AdvancedDiagnosticCategory;
  severity: DiagnosticSeverity;
  confidence: ConfidenceLevel;
  title: string;
  explanation: string;
  severityRationale: string;
  limitation: string;
  evidence: EvidenceRef;
}

export interface RootAdapterSessionState {
  enabledForSession: boolean;
  riskAcknowledged: boolean;
  environmentSupported: false;
  failClosedReason: string;
  lastAttemptAtEpochMs: number | null;
  changesSystemSettings: false;
  readsUnrelatedApps: false;
}

export interface AdvancedPrivacySettings {
  runtimeCollectionPaused: boolean;
  redactSensitiveValues: true;
  disabledToolIds: AdvancedToolId[];
  retentionNote: string;
}

export interface AdvancedInspectionSnapshot {
  projectId: string;
  generatedAtEpochMs: number;
  appVersion: string;
  nativeReport: NativeInspectionReport;
  networkReport: NetworkAnalysisReport;
  databaseReport: DatabaseStorageReport;
  manifestReport: ManifestAnalysisReport;
  diagnostics: AdvancedDiagnosticFinding[];
  privacyNote: string;
  limitations: string[];
}

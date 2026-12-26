import { readSqliteTableRows } from './sqliteBtreeReader';
import type {
  AdvancedDiagnosticFinding,
  AdvancedInspectionSnapshot,
  AdvancedPrivacySettings,
  AdvancedToolCapability,
  AdvancedToolId,
  DatabaseCodeReference,
  DatabaseColumnInfo,
  DatabaseIntegrityCheckResult,
  DatabaseSchemaObject,
  DatabaseStaticFileInfo,
  DatabaseStorageReport,
  DatabaseTableSchema,
  DecompilerProjectData,
  ExtractionReport,
  InspectorProject,
  ManifestAnalysisReport,
  ManifestComponentDetail,
  ManifestPermissionDetail,
  NativeInspectionReport,
  NetworkAnalysisReport,
  NetworkRuntimeObservation,
  NetworkSecurityConfigSummary,
  NetworkStaticIndicator,
  PermissionCapabilityGroup,
  RootAdapterSessionState,
} from '../core/models';
import { APP_BUILD_INFO } from '../core/security';
import type { AdvancedInspectionStore } from '../core/advancedStorage';
import { buildNativeInspectionReport } from './elfInspectorEngine';

export interface RuntimeNetworkMetadataProvider {
  readonly providerId: string;
  readonly isConsented: boolean;
  readonly availableInEnvironment: boolean;
  getObservations(projectId: string): Promise<NetworkRuntimeObservation[]>;
}

export const SQLITE_MAX_FILE_BYTES = 32 * 1024 * 1024; // 32 MiB cap
const LARGE_RESOURCE_THRESHOLD_BYTES = 1024 * 1024; // 1 MiB notice

const SENSITIVE_NAME_RE =
  /(pass(word|wd)?|secret|token|api[_-]?key|auth|bearer|cookie|session|credential|ssn|credit|card|cvv|email|phone|mobile|address|refresh|private[_-]?key)/i;

const SENSITIVE_QUERY_RE =
  /([?&](?:token|access_token|id_token|refresh_token|api_key|apikey|key|secret|password|passwd|auth|signature|sig|session|cookie)=)([^&#\s]+)/gi;

export function redactUrlTokens(rawUrl: string): { value: string; redactionsApplied: number } {
  let count = 0;
  // Redact basic-auth user:pass@host embedded credentials
  let sanitized = rawUrl.replace(/^([a-z]+:\/\/)([^/@\s:]+):([^/@\s]+)@/i, (_m, scheme: string) => {
    count++;
    return `${scheme}[USER]:[REDACTED]@`;
  });
  sanitized = sanitized.replace(SENSITIVE_QUERY_RE, (_m, prefix: string) => {
    count++;
    return `${prefix}[REDACTED]`;
  });
  return { value: sanitized, redactionsApplied: count };
}

function classifyUrlScheme(rawUrl: string): NetworkStaticIndicator['scheme'] {
  const lower = rawUrl.toLowerCase();
  if (lower.startsWith('https://')) return 'https';
  if (lower.startsWith('http://')) return 'http';
  if (lower.startsWith('wss://')) return 'wss';
  if (lower.startsWith('ws://')) return 'ws';
  return 'other';
}

function isSampleOrTestHost(rawUrl: string): boolean {
  const m = /^[a-z]+:\/\/(?:[^/@\s]+@)?([^/:?#\s]+)/i.exec(rawUrl);
  if (!m) return false;
  const host = m[1].toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '10.0.2.2' ||
    host === '0.0.0.0' ||
    host === 'example.com' ||
    host === 'example.org' ||
    host === 'example.net' ||
    host.endsWith('.example.com') ||
    host.endsWith('.example.invalid') ||
    host.endsWith('.local') ||
    host.endsWith('.test') ||
    host.startsWith('test.') ||
    host.startsWith('staging.') ||
    host.startsWith('dev.')
  );
}

export function redactSensitiveValue(raw: string): { value: string; redactionsApplied: number } {
  let count = 0;
  let out = raw;
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+=]{8,}/gi, () => {
    count++;
    return 'Bearer [REDACTED]';
  });
  out = out.replace(
    /((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key)\s*[:=]\s*['"]?)([^'"\s&;,}]{4,})/gi,
    (_m, prefix: string) => {
      count++;
      return `${prefix}[REDACTED]`;
    },
  );
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, () => {
    count++;
    return '[EMAIL_REDACTED]';
  });
  const urlRes = redactUrlTokens(out);
  count += urlRes.redactionsApplied;
  return { value: urlRes.value, redactionsApplied: count };
}

export function buildAdvancedToolsRegistry(
  options: {
    disabledToolIds?: AdvancedToolId[];
    runtimeNetworkProviderAvailable?: boolean;
    runtimeDatabaseProviderAvailable?: boolean;
    isDebuggableTarget?: boolean;
    isBrowserEnvironment?: boolean;
  } = {},
): AdvancedToolCapability[] {
  const disabled = new Set<AdvancedToolId>(options.disabledToolIds ?? ['optional_root_adapter']);
  const isBrowser = options.isBrowserEnvironment ?? true;
  const hasNetProvider = Boolean(options.runtimeNetworkProviderAvailable);
  const hasDbProvider = Boolean(options.runtimeDatabaseProviderAvailable);
  const isDebuggable = Boolean(options.isDebuggableTarget);

  const applyDisable = (
    id: AdvancedToolId,
    defaultState: AdvancedToolCapability['state'],
  ): AdvancedToolCapability['state'] => (disabled.has(id) ? 'DISABLED_BY_USER' : defaultState);

  return [
    {
      id: 'native_elf_inspector',
      title: 'Native ELF Static Inspector',
      summary:
        'Parses .so headers, ABI, architecture, sections, symbols, DT_NEEDED dependencies, and printable strings without executing native code.',
      state: applyDisable('native_elf_inspector', 'AVAILABLE'),
      defaultEnabled: true,
      isOptional: true,
      readsDescription: 'Extracted lib/<abi>/*.so bytes cached locally in the project workspace.',
      evidenceSource: 'Static binary ELF headers, section tables, .dynsym/.symtab, .dynamic, .rodata.',
      requirements: 'Extracted APK containing cached native .so files (size limit: 64 MiB per library).',
      privacyImpact: 'Local read-only inspection; token-like strings are redacted automatically.',
      limitations: [
        'Never loads or executes extracted native binaries.',
        'Stripped libraries omit .symtab; no native disassembly or JNI runtime resolution.',
      ],
      deviceCompatibility: 'Supported in web browsers and workstation runtimes.',
    },
    {
      id: 'network_static_analyzer',
      title: 'Network Static Indicator Analyzer',
      summary:
        'Inspects declared network permissions, cleartext flags, network_security_config.xml, pinning hints, and URL/endpoint string references.',
      state: applyDisable('network_static_analyzer', 'AVAILABLE'),
      defaultEnabled: true,
      isOptional: true,
      readsDescription: 'Decoded AndroidManifest.xml, res/xml/network_security_config.xml, DEX strings, and XML docs.',
      evidenceSource: 'Static manifest attributes, resource XML, and decompiled string constants.',
      requirements: 'Extracted APK (decompilation improves URL/API indicator coverage).',
      privacyImpact: 'Local only. Query tokens, API keys, and bearer credentials are redacted by default.',
      limitations: [
        'Static URL strings do NOT prove a network request occurred at runtime.',
        'Does not decrypt traffic, install proxy CAs, or bypass certificate pinning.',
      ],
      deviceCompatibility: 'Supported in web browsers and workstation runtimes.',
    },
    {
      id: 'network_runtime_provider',
      title: 'Runtime Network Metadata Provider',
      summary:
        'Displays observed domains, ports, protocols, and TLS metadata ONLY when supplied by an authorized, consented provider.',
      state: applyDisable(
        'network_runtime_provider',
        hasNetProvider
          ? 'AVAILABLE'
          : isBrowser
          ? 'UNSUPPORTED_ON_DEVICE'
          : isDebuggable
          ? 'REQUIRES_USER_SETUP'
          : 'REQUIRES_DEBUG_BUILD',
      ),
      defaultEnabled: false,
      isOptional: true,
      readsDescription: 'Consented metadata events from an explicitly attached debug/proxy provider.',
      evidenceSource: hasNetProvider
        ? 'Authorized runtime metadata provider (header/endpoint metadata only).'
        : 'Unavailable — no consented runtime network provider is attached.',
      requirements: 'Separate feasibility/security consent + authorized debuggable build or supported isolated environment.',
      privacyImpact: 'No request/response bodies, passwords, cookies, or personal payloads are captured.',
      limitations: [
        'No packet capture or interception certificate installation in standard browser mode.',
        'Certificate pinning and TLS 1.3 prevent lawful inspection without target cooperation.',
      ],
      deviceCompatibility: isBrowser
        ? 'Unsupported in standard web browser sandbox without an external consented bridge.'
        : 'Requires supported isolated device/debug configuration.',
    },
    {
      id: 'database_static_inspector',
      title: 'Database & Storage Static Inspector',
      summary:
        'Lists packaged SQLite files, parses SQLite headers and table schemas where readable, and catalogs storage APIs/permissions.',
      state: applyDisable('database_static_inspector', 'AVAILABLE'),
      defaultEnabled: true,
      isOptional: true,
      readsDescription: 'Packaged .db/.sqlite/.sqlite3 entries, manifest permissions, and DEX storage references.',
      evidenceSource: 'Static SQLite 3 binary headers, page-1 sqlite_master schemas, and manifest/DEX references.',
      requirements: 'Extracted APK with cached database entries (max 32 MiB per file).',
      privacyImpact: 'Does not dump row payloads; sensitive column names are flagged and literals redacted.',
      limitations: [
        'Encrypted databases (e.g., SQLCipher) cannot be parsed without user-supplied tooling.',
        'Only inspects static packaged files; does not inspect live app private directories.',
      ],
      deviceCompatibility: 'Supported in web browsers and workstation runtimes.',
    },
    {
      id: 'database_runtime_provider',
      title: 'Live Database / Sandbox Inspector',
      summary:
        'Inspects runtime app storage strictly through a consented debug/test provider inside an authorized isolated environment.',
      state: applyDisable(
        'database_runtime_provider',
        hasDbProvider
          ? 'AVAILABLE'
          : isBrowser
          ? 'UNSUPPORTED_ON_DEVICE'
          : isDebuggable
          ? 'REQUIRES_ISOLATED_ENV'
          : 'REQUIRES_DEBUG_BUILD',
      ),
      defaultEnabled: false,
      isOptional: true,
      readsDescription: 'Only tables explicitly exposed by the target debug/test provider.',
      evidenceSource: hasDbProvider
        ? 'Authorized debug/test storage provider.'
        : 'Unavailable — Android sandboxing and web runtime block private directory browsing.',
      requirements: 'debuggable=true target build with consented in-app debug provider inside an isolated environment.',
      privacyImpact: 'Sensitive values redacted by default; never reads unrelated apps or other users.',
      limitations: [
        'Never bypasses Android sandboxing or uses broad filesystem workarounds.',
      ],
      deviceCompatibility: isBrowser
        ? 'Unsupported in web browser sandbox.'
        : 'Requires authorized debug/test build.',
    },
    {
      id: 'manifest_permission_analyzer',
      title: 'Manifest & Permission Analyzer',
      summary:
        'Groups requested permissions by capability, lists protection levels, highlights exported components, providers, SDK limits, and cleartext flags.',
      state: applyDisable('manifest_permission_analyzer', 'AVAILABLE'),
      defaultEnabled: true,
      isOptional: false,
      readsDescription: 'Decoded AndroidManifest.xml and manifest overview metadata.',
      evidenceSource: 'Static AndroidManifest.xml declarations.',
      requirements: 'Extracted APK with decoded manifest.',
      privacyImpact: 'Local read-only analysis; zero threat verdicts or external lookups.',
      limitations: [
        'A declared permission does NOT prove runtime grant or actual execution/use.',
        'Component exported state follows Android manifest attributes and intent-filter heuristics.',
      ],
      deviceCompatibility: 'Supported in web browsers and workstation runtimes.',
    },
    {
      id: 'resource_component_diagnostics',
      title: 'Resource & Component Diagnostics',
      summary:
        'Identifies duplicate/unresolved resources, missing density/locale hints, exported components, Compose/custom view limits, large files, and ABI gaps.',
      state: applyDisable('resource_component_diagnostics', 'AVAILABLE'),
      defaultEnabled: true,
      isOptional: true,
      readsDescription: 'Indexed artifact list, decoded resources, XML layouts, manifest, and native ABI list.',
      evidenceSource: 'Static artifact registry, decoded XML/ARSC entries, and manifest declarations.',
      requirements: 'Extracted APK (decompiled resources improve resolution checks).',
      privacyImpact: 'Local only; any hard-coded URL or token-like string is redacted.',
      limitations: [
        'Static diagnostics are indicators only and do not prove runtime bugs or malicious intent.',
      ],
      deviceCompatibility: 'Supported in web browsers and workstation runtimes.',
    },
    {
      id: 'optional_root_adapter',
      title: 'Optional Root-Dependent Adapter',
      summary:
        'Separated placeholder adapter for privileged device setups. Disabled by default and never required for core analysis.',
      state: disabled.has('optional_root_adapter')
        ? 'DISABLED_BY_USER'
        : 'REQUIRES_ROOT_OR_SPECIAL_CONFIG',
      defaultEnabled: false,
      isOptional: true,
      readsDescription: 'None in current build — fails closed without explicit verified session authorization.',
      evidenceSource: 'None (unavailable in browser sandbox).',
      requirements: 'Separate security review, explicit per-session opt-in, and verified isolated device.',
      privacyImpact: 'Never requests root automatically, never alters system security, and never inspects unrelated apps.',
      limitations: [
        'Root access is NOT encouraged or required for standard APK inspection.',
        'Browser and unprivileged devices fail closed automatically.',
      ],
      deviceCompatibility: 'Unsupported on standard devices and web browsers.',
    },
  ];
}

// =====================================================================
// Network Behavior Analyzer (Section 4)
// =====================================================================
const NETWORK_PERMISSIONS = new Set([
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_WIFI_STATE',
  'android.permission.CHANGE_NETWORK_STATE',
  'android.permission.CHANGE_WIFI_STATE',
  'android.permission.NEARBY_WIFI_DEVICES',
]);

function parseBooleanAttr(xml: string, attrName: string): boolean | null {
  const re = new RegExp(`(?:android:)?${attrName}\\s*=\\s*["'](true|false)["']`, 'i');
  const m = xml.match(re);
  if (!m) return null;
  return m[1].toLowerCase() === 'true';
}

function parseNetworkSecurityConfig(
  xmlDocs: { path: string; content: string; type: string }[],
): NetworkSecurityConfigSummary | null {
  const doc = xmlDocs.find(
    (d) =>
      d.path.toLowerCase().includes('network_security_config') ||
      d.content.includes('<network-security-config'),
  );
  if (!doc) return null;
  const content = doc.content;
  const baseMatch = content.match(/<base-config[^>]*cleartextTrafficPermitted\s*=\s*["'](true|false)["']/i);
  const baseCleartextPermitted = baseMatch ? baseMatch[1].toLowerCase() === 'true' : null;

  const domainRules: NetworkSecurityConfigSummary['domainRules'] = [];
  const blockRe = /<domain-config([^>]*)>([\s\S]*?)<\/domain-config>/gi;
  let bm: RegExpExecArray | null;
  while ((bm = blockRe.exec(content)) !== null && domainRules.length < 40) {
    const attrs = bm[1];
    const body = bm[2];
    const clearMatch = attrs.match(/cleartextTrafficPermitted\s*=\s*["'](true|false)["']/i);
    const cleartext = clearMatch ? clearMatch[1].toLowerCase() === 'true' : null;
    const domRe = /<domain(?:\s+includeSubdomains\s*=\s*["'](true|false)["'])?[^>]*>([^<]+)<\/domain>/gi;
    let dm: RegExpExecArray | null;
    while ((dm = domRe.exec(body)) !== null && domainRules.length < 40) {
      domainRules.push({
        domain: dm[2].trim(),
        includeSubdomains: dm[1]?.toLowerCase() === 'true',
        cleartextPermitted: cleartext,
      });
    }
  }

  const pinSetMatch = content.match(/<pin-set([^>]*)>([\s\S]*?)<\/pin-set>/i);
  const pinExpMatch = pinSetMatch?.[1]?.match(/expiration\s*=\s*["']([^"']+)["']/i);
  const pinExpiration = pinExpMatch ? pinExpMatch[1].trim() : null;

  const pinTagRe = /<pin(?:\s+digest\s*=\s*["']([^"']+)["'])?[^>]*>([^<]*)<\/pin>/gi;
  const pinAlgorithmsSet = new Set<string>();
  const pinDigestsRedacted: string[] = [];
  let pm: RegExpExecArray | null;
  let pinTagCount = 0;
  while ((pm = pinTagRe.exec(content)) !== null && pinTagCount < 25) {
    pinTagCount++;
    const alg = (pm[1] ?? 'SHA-256').toUpperCase();
    pinAlgorithmsSet.add(alg);
    const val = (pm[2] ?? '').trim();
    pinDigestsRedacted.push(val.length > 8 ? `${alg}:${val.slice(0, 6)}…[REDACTED]` : `${alg}:[REDACTED]`);
  }
  const fallbackPinTags = content.match(/<pin(?:\s[^>]*)?>/gi) ?? [];
  const totalPinDigests = Math.max(pinTagCount, fallbackPinTags.length);
  const hasPinSet = /<pin-set\b/i.test(content) || totalPinDigests > 0;

  const debugBlockMatch = content.match(/<debug-overrides\b[^>]*>([\s\S]*?)<\/debug-overrides>/i);
  const debugOverridesPresent = Boolean(debugBlockMatch);
  const debugOverridesTrustsUserCerts = debugBlockMatch
    ? /<certificates[^>]*src\s*=\s*["']user["']/i.test(debugBlockMatch[1])
    : false;

  // Distinguish user CA trust outside <debug-overrides>
  const contentWithoutDebug = debugBlockMatch
    ? content.replace(debugBlockMatch[0], '')
    : content;
  const trustsUserCertificates = /<certificates[^>]*src\s*=\s*["']user["']/i.test(contentWithoutDebug);
  const trustsSystemCertificates = /<certificates[^>]*src\s*=\s*["']system["']/i.test(content);
  const redacted = redactSensitiveValue(content.slice(0, 600)).value;

  return {
    configPath: doc.path,
    baseCleartextPermitted,
    domainRules,
    hasPinSet,
    pinDigestsCount: totalPinDigests,
    pinAlgorithms: Array.from(pinAlgorithmsSet),
    pinExpiration,
    pinDigestsRedacted,
    debugOverridesPresent,
    debugOverridesTrustsUserCerts,
    trustsUserCertificates,
    trustsSystemCertificates,
    rawExcerptRedacted: redacted,
  };
}

export async function analyzeNetworkBehavior(
  projectId: string,
  extraction: ExtractionReport | null,
  decompilerData: DecompilerProjectData | null,
  runtimeProvider: RuntimeNetworkMetadataProvider | null = null,
  runtimeCollectionPaused = true,
): Promise<NetworkAnalysisReport> {
  const manifestXml = extraction?.manifestOverview?.decodedXml ?? '';
  const allPerms = extraction?.manifestOverview?.permissions ?? [];
  const declaredNetworkPermissions = allPerms.filter((p) => NETWORK_PERMISSIONS.has(p));
  const usesCleartextTraffic = manifestXml ? parseBooleanAttr(manifestXml, 'usesCleartextTraffic') : null;
  const xmlDocs = decompilerData?.xmlDocuments ?? [];
  const networkSecurityConfig = parseNetworkSecurityConfig(xmlDocs);

  const indicators: NetworkStaticIndicator[] = [];
  const seenUrls = new Set<string>();
  let idx = 1;

  for (const perm of declaredNetworkPermissions) {
    indicators.push({
      id: `net_${idx++}`,
      kind: 'PERMISSION',
      value: perm,
      redactionsApplied: 0,
      evidence: { sourceKind: 'STATIC_MANIFEST', location: 'AndroidManifest.xml', excerpt: `<uses-permission android:name="${perm}" />` },
      confidence: 'HIGH',
      note: 'Declared permission only; does not prove runtime grant or active network traffic.',
    });
  }

  if (usesCleartextTraffic !== null) {
    indicators.push({
      id: `net_${idx++}`,
      kind: 'CLEARTEXT_FLAG',
      value: `usesCleartextTraffic=${usesCleartextTraffic}`,
      redactionsApplied: 0,
      evidence: { sourceKind: 'STATIC_MANIFEST', location: 'AndroidManifest.xml', excerpt: `android:usesCleartextTraffic="${usesCleartextTraffic}"` },
      confidence: 'HIGH',
      note: usesCleartextTraffic
        ? 'Manifest allows plain HTTP traffic unless restricted by network_security_config.xml.'
        : 'Manifest disables plain HTTP cleartext traffic by default.',
    });
  }

  if (networkSecurityConfig?.hasPinSet) {
    const expText = networkSecurityConfig.pinExpiration ? ` • expires ${networkSecurityConfig.pinExpiration}` : '';
    const algText = networkSecurityConfig.pinAlgorithms?.length
      ? ` [${networkSecurityConfig.pinAlgorithms.join(', ')}]`
      : '';
    indicators.push({
      id: `net_${idx++}`,
      kind: 'PINNING_CONFIG',
      value: `pin-set detected (${networkSecurityConfig.pinDigestsCount} pin digest(s)${algText}${expText})`,
      redactionsApplied: networkSecurityConfig.pinDigestsRedacted?.length ?? 0,
      evidence: { sourceKind: 'STATIC_RESOURCE_XML', location: networkSecurityConfig.configPath },
      confidence: 'HIGH',
      note: 'Static pinning configuration detected. Inspector will never bypass certificate pinning.',
      charOffset: null,
    });
  }

  // Extract HTTP/HTTPS/WS/WSS URL strings with exact char offsets from XML docs, resources, and DEX constants
  const urlRe = /(?:https?|wss?):\/\/[A-Za-z0-9.\-:_~/?#[\]@!$&'()*+,;=%]{4,180}/gi;
  const collectUrlsFromText = (
    text: string,
    sourceKind: NetworkStaticIndicator['evidence']['sourceKind'],
    location: string,
  ) => {
    urlRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = urlRe.exec(text)) !== null) {
      if (indicators.length >= 160) return;
      const raw = m[0];
      const charOffset = m.index;
      // Skip XML schema namespace declarations (common false positives!)
      if (
        raw.startsWith('http://schemas.android.com/') ||
        raw.startsWith('http://www.w3.org/') ||
        raw.startsWith('http://apache.org/') ||
        raw.startsWith('http://ns.adobe.com/')
      ) {
        continue;
      }
      const { value, redactionsApplied } = redactUrlTokens(raw);
      const dedupeKey = `${value}@${location}`;
      if (seenUrls.has(dedupeKey)) continue;
      seenUrls.add(dedupeKey);
      const sampleHost = isSampleOrTestHost(raw);
      const scheme = classifyUrlScheme(raw);
      indicators.push({
        id: `net_${idx++}`,
        kind: 'URL_STRING',
        value,
        redactionsApplied,
        evidence: {
          sourceKind,
          location: `${location} (char +${charOffset})`,
          excerpt: value,
        },
        confidence: 'LOW',
        note: sampleHost
          ? 'Sample/test/localhost URL reference — do not treat as a production endpoint.'
          : 'Static URL string reference only — does NOT prove a request occurred at runtime.',
        charOffset,
        scheme,
        isSampleOrTestHost: sampleHost,
      });
    }
  };

  for (const doc of xmlDocs) {
    collectUrlsFromText(doc.content, 'STATIC_RESOURCE_XML', doc.path);
  }
  for (const res of decompilerData?.resources ?? []) {
    if (res.type === 'string' && /(?:https?|wss?):\/\//i.test(res.value)) {
      collectUrlsFromText(res.value, 'STATIC_RESOURCE_XML', `resources.arsc:${res.name}`);
    }
  }
  const apiHits = [
    ['java.net.httpurlconnection', 'HttpURLConnection'],
    ['javax.net.ssl.httpsurlconnection', 'HttpsURLConnection'],
    ['okhttp3', 'OkHttp3'],
    ['retrofit2', 'Retrofit2'],
    ['com.android.volley', 'Volley'],
    ['io.ktor.client', 'Ktor Client'],
    ['org.chromium.net', 'Cronet'],
    ['javax.net.ssl.certificatepinner', 'TLS CertificatePinner'],
    ['okhttp3.certificatepinner', 'OkHttp3 CertificatePinner'],
    ['okhttp3.websocket', 'OkHttp3 WebSocket'],
  ] as const;

  for (const cls of decompilerData?.classes ?? []) {
    for (let sIdx = 0; sIdx < cls.stringConstants.length; sIdx++) {
      const s = cls.stringConstants[sIdx];
      if (/(?:https?|wss?):\/\//i.test(s)) {
        collectUrlsFromText(s, 'STATIC_DEX_OR_CODE', `${cls.dexFileName}:${cls.descriptor}:const[${sIdx}]`);
      }
    }
    const combinedCode = `${cls.smaliCode}\n${cls.javaLikeCode}`;
    const lowerCode = combinedCode.toLowerCase();
    for (const [needle, label] of apiHits) {
      const hitPos = lowerCode.indexOf(needle);
      if (hitPos >= 0 && !seenUrls.has(`api:${label}:${cls.descriptor}`) && indicators.length < 160) {
        seenUrls.add(`api:${label}:${cls.descriptor}`);
        const snippet = redactSensitiveValue(combinedCode.slice(Math.max(0, hitPos - 16), hitPos + needle.length + 32)).value.replace(/\s+/g, ' ').trim();
        indicators.push({
          id: `net_${idx++}`,
          kind: 'NETWORK_API_REF',
          value: `${label} client/API reference`,
          redactionsApplied: 0,
          evidence: {
            sourceKind: 'STATIC_DEX_OR_CODE',
            location: `${cls.dexFileName}:${cls.descriptor} (char +${hitPos})`,
            excerpt: snippet,
          },
          confidence: 'MEDIUM',
          note: 'Static bytecode reference indicates library presence, not active runtime transmission.',
          charOffset: hitPos,
          libraryName: label,
        });
      }
    }
  }

  // Runtime observations ONLY from an explicitly attached, consented provider when not paused
  let runtimeProviderAvailable = false;
  let runtimeProviderStatus = 'No authorized runtime network provider attached (standard web browser sandbox).';
  let runtimeObservations: NetworkRuntimeObservation[] = [];

  if (runtimeProvider) {
    if (!runtimeProvider.availableInEnvironment) {
      runtimeProviderStatus = `Provider "${runtimeProvider.providerId}" is unavailable in the current environment.`;
    } else if (!runtimeProvider.isConsented) {
      runtimeProviderStatus = `Provider "${runtimeProvider.providerId}" requires explicit user consent before reading runtime metadata.`;
    } else if (runtimeCollectionPaused) {
      runtimeProviderAvailable = true;
      runtimeProviderStatus = `Provider "${runtimeProvider.providerId}" is connected but paused by user privacy controls.`;
    } else {
      runtimeProviderAvailable = true;
      runtimeProviderStatus = `Connected to consented metadata provider "${runtimeProvider.providerId}" (headers/bodies excluded).`;
      const rawObs = await runtimeProvider.getObservations(projectId);
      runtimeObservations = rawObs.slice(0, 200);
    }
  }

  return {
    analyzedAtEpochMs: Date.now(),
    declaredNetworkPermissions,
    usesCleartextTraffic,
    networkSecurityConfig,
    staticIndicators: indicators,
    runtimeProviderAvailable,
    runtimeProviderStatus,
    runtimeObservations,
    tlsPinningLimitations: [
      'Inspector never bypasses TLS certificate pinning, decrypts traffic, or installs interception root certificates.',
      'Observed TLS/certificate details are available only through lawful, consented provider metadata.',
    ],
    privacyGuarantees: [
      'Request/response bodies, passwords, cookies, bearer tokens, and personal payloads are never captured.',
      'Query-string secrets in static URL references are redacted automatically.',
    ],
    falsePositiveNotice:
      'Static URL strings, permissions, and HTTP client references never prove a network connection occurred at runtime.',
  };
}

// =====================================================================
// Database & Local Storage Inspector (Section 5)
// =====================================================================
const SQLITE_MAGIC = 'SQLite format 3\0';

function parseSqliteColumnsFromCreateSql(createSql: string): { columns: DatabaseColumnInfo[]; sensitiveCount: number } {
  const columns: DatabaseColumnInfo[] = [];
  let sensitiveCount = 0;
  const openIdx = createSql.indexOf('(');
  const closeIdx = createSql.lastIndexOf(')');
  if (openIdx < 0 || closeIdx <= openIdx) return { columns, sensitiveCount };
  const inside = createSql.slice(openIdx + 1, closeIdx);
  const parts = inside.split(',');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (/^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)\b/i.test(trimmed)) continue;
    const tokens = trimmed.split(/\s+/);
    const colName = (tokens[0] ?? '').replace(/^[`"[]|[`"\]]$/g, '');
    if (!colName) continue;
    const colType = (tokens[1] ?? 'ANY').toUpperCase();
    const isSensitiveName = SENSITIVE_NAME_RE.test(colName);
    if (isSensitiveName) sensitiveCount++;
    columns.push({ name: colName, type: colType, isSensitiveName });
  }
  return { columns, sensitiveCount };
}

function readSqliteVarint(bytes: Uint8Array, offset: number): { value: number; length: number } {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    if (offset + i >= bytes.length) return { value, length: i };
    const b = bytes[offset + i];
    value = value * 128 + (b & 0x7f);
    if ((b & 0x80) === 0) return { value, length: i + 1 };
  }
  if (offset + 8 < bytes.length) {
    value = value * 256 + bytes[offset + 8];
    return { value, length: 9 };
  }
  return { value, length: 8 };
}

function serialTypeByteLength(serialType: number): number {
  if (serialType === 0 || serialType === 8 || serialType === 9) return 0;
  if (serialType === 1) return 1;
  if (serialType === 2) return 2;
  if (serialType === 3) return 3;
  if (serialType === 4) return 4;
  if (serialType === 5) return 6;
  if (serialType === 6 || serialType === 7) return 8;
  if (serialType >= 12 && serialType % 2 === 0) return (serialType - 12) / 2;
  if (serialType >= 13 && serialType % 2 === 1) return (serialType - 13) / 2;
  return 0;
}

function isValidSqlitePageSize(pageSize: number): boolean {
  if (pageSize === 65536) return true;
  if (pageSize < 512 || pageSize > 32768) return false;
  return (pageSize & (pageSize - 1)) === 0;
}

/**
 * Pure-TS bounded SQLite 3 static header, integrity check, and page-1 sqlite_master
 * schema parser (tables, views, indexes, triggers). Never dumps live row payloads.
 */
export function parseSqliteStatic(
  bytes: Uint8Array,
  archivePath: string,
  sha256Hex: string,
  companions: { wal?: boolean; shm?: boolean; journal?: boolean } = {},
): { info: DatabaseStaticFileInfo; redactedFieldCount: number } {
  const warnings: string[] = [];
  let redactedFieldCount = 0;

  if (bytes.byteLength > SQLITE_MAX_FILE_BYTES) {
    return {
      info: {
        archivePath,
        byteSize: bytes.byteLength,
        sha256Hex,
        isSqliteMagicValid: false,
        pageSize: null,
        textEncoding: null,
        userVersion: null,
        schemaVersion: null,
        journalMode: 'UNKNOWN',
        walCompanionPresent: Boolean(companions.wal),
        shmCompanionPresent: Boolean(companions.shm),
        rollbackJournalPresent: Boolean(companions.journal),
        sourceClassification: 'STATIC_PACKAGED_FILE',
        parseStatus: 'LIMIT_EXCEEDED',
        tables: [],
        views: [],
        indexes: [],
        triggers: [],
        warnings: [`Database file exceeds ${SQLITE_MAX_FILE_BYTES / (1024 * 1024)} MiB safety cap.`],
      },
      redactedFieldCount: 0,
    };
  }

  if (bytes.byteLength < 100) {
    return {
      info: {
        archivePath,
        byteSize: bytes.byteLength,
        sha256Hex,
        isSqliteMagicValid: false,
        pageSize: null,
        textEncoding: null,
        userVersion: null,
        schemaVersion: null,
        journalMode: 'UNKNOWN',
        walCompanionPresent: Boolean(companions.wal),
        shmCompanionPresent: Boolean(companions.shm),
        rollbackJournalPresent: Boolean(companions.journal),
        sourceClassification: 'STATIC_PACKAGED_FILE',
        parseStatus: 'MALFORMED',
        tables: [],
        views: [],
        indexes: [],
        triggers: [],
        warnings: ['File is smaller than the 100-byte SQLite 3 header.'],
      },
      redactedFieldCount: 0,
    };
  }

  let magicOk = true;
  for (let i = 0; i < SQLITE_MAGIC.length; i++) {
    if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) {
      magicOk = false;
      break;
    }
  }
  if (!magicOk) {
    return {
      info: {
        archivePath,
        byteSize: bytes.byteLength,
        sha256Hex,
        isSqliteMagicValid: false,
        pageSize: null,
        textEncoding: null,
        userVersion: null,
        schemaVersion: null,
        journalMode: 'UNKNOWN',
        walCompanionPresent: Boolean(companions.wal),
        shmCompanionPresent: Boolean(companions.shm),
        rollbackJournalPresent: Boolean(companions.journal),
        sourceClassification: 'STATIC_PACKAGED_FILE',
        parseStatus: 'MALFORMED',
        tables: [],
        views: [],
        indexes: [],
        triggers: [],
        warnings: ['Missing "SQLite format 3" header magic (file may be encrypted, e.g., SQLCipher, or not a SQLite database).'],
      },
      redactedFieldCount: 0,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawPageSize = view.getUint16(16, false);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  const writeVersion = bytes[18];
  const readVersion = bytes[19];
  const pageCountHeader = view.getUint32(28, false);
  const freelistPageCount = view.getUint32(36, false);
  const schemaVersion = view.getUint32(40, false);
  const encCode = view.getUint32(56, false);
  const userVersion = view.getUint32(60, false);
  const applicationId = view.getUint32(68, false);
  const textEncoding =
    encCode === 1 ? 'UTF-8' : encCode === 2 ? 'UTF-16le' : encCode === 3 ? 'UTF-16be' : `Unknown (${encCode})`;

  const journalMode: DatabaseStaticFileInfo['journalMode'] =
    writeVersion === 2 || readVersion === 2 ? 'WAL' : writeVersion === 1 && readVersion === 1 ? 'LEGACY_ROLLBACK' : 'UNKNOWN';

  // Header-level structural integrity checks
  const integrityNotes: string[] = [];
  let integrityStatus: DatabaseIntegrityCheckResult['status'] = 'OK';
  const validPage = isValidSqlitePageSize(pageSize);
  if (!validPage) {
    integrityStatus = 'INVALID';
    integrityNotes.push(`Invalid SQLite page size (${pageSize}); expected power of two in [512..65536].`);
    warnings.push(`Invalid SQLite page size (${pageSize}).`);
  }
  const computedPageCount = validPage ? Math.floor(bytes.byteLength / pageSize) : null;
  if (validPage && bytes.byteLength % pageSize !== 0) {
    if (integrityStatus === 'OK') integrityStatus = 'WARNING';
    integrityNotes.push(`File size (${bytes.byteLength} B) is not an exact multiple of page size (${pageSize} B).`);
  }
  if (validPage && pageCountHeader > 0 && computedPageCount !== null && pageCountHeader !== computedPageCount) {
    if (integrityStatus === 'OK') integrityStatus = 'WARNING';
    integrityNotes.push(`Header page count (${pageCountHeader}) differs from byte-derived page count (${computedPageCount}).`);
  }
  if (computedPageCount !== null && freelistPageCount > computedPageCount) {
    integrityStatus = 'INVALID';
    integrityNotes.push(`Freelist page count (${freelistPageCount}) exceeds total pages (${computedPageCount}).`);
  }
  if (companions.wal || journalMode === 'WAL') {
    if (companions.wal) {
      if (integrityStatus === 'OK') integrityStatus = 'WARNING';
      integrityNotes.push('Companion -wal journal file present; uncommitted transactions are not replayed in static read-only mode.');
    } else {
      integrityNotes.push('Header indicates WAL mode (version 2); inspect companion -wal/-shm files if present.');
    }
  }
  if (companions.shm) {
    integrityNotes.push('Companion -shm shared-memory index file detected alongside database.');
  }
  if (companions.journal) {
    if (integrityStatus === 'OK') integrityStatus = 'WARNING';
    integrityNotes.push('Companion -journal rollback file detected; database may reflect an incomplete transaction.');
  }
  if (encCode < 1 || encCode > 3) {
    if (integrityStatus === 'OK') integrityStatus = 'WARNING';
    integrityNotes.push(`Unexpected text encoding code (${encCode}).`);
  }
  if (integrityNotes.length === 0) {
    integrityNotes.push('Header magic, page size, page count, freelist bounds, and encoding checks passed.');
  }

  // Parse page-1 B-tree leaf table (type 0x0d) for sqlite_master entries
  const tables: DatabaseTableSchema[] = [];
  const views: DatabaseSchemaObject[] = [];
  const indexes: DatabaseSchemaObject[] = [];
  const triggers: DatabaseSchemaObject[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const pageEnd = validPage ? Math.min(bytes.byteLength, pageSize) : Math.min(bytes.byteLength, 4096);

  if (pageEnd > 108 && bytes[100] === 0x0d) {
    const cellCount = view.getUint16(103, false);
    const maxCells = Math.min(cellCount, 128);
    for (let i = 0; i < maxCells; i++) {
      const ptrOff = 108 + i * 2;
      if (ptrOff + 2 > pageEnd) break;
      const cellOff = view.getUint16(ptrOff, false);
      if (cellOff < 108 || cellOff >= pageEnd) continue;

      const payloadLen = readSqliteVarint(bytes, cellOff);
      const rowId = readSqliteVarint(bytes, cellOff + payloadLen.length);
      const recStart = cellOff + payloadLen.length + rowId.length;
      if (recStart >= pageEnd) continue;

      const hdrLen = readSqliteVarint(bytes, recStart);
      const hdrEnd = Math.min(pageEnd, recStart + hdrLen.value);
      let stOff = recStart + hdrLen.length;
      const serialTypes: number[] = [];
      while (stOff < hdrEnd && serialTypes.length < 6) {
        const st = readSqliteVarint(bytes, stOff);
        serialTypes.push(st.value);
        stOff += st.length;
      }
      if (serialTypes.length < 5) continue;

      // sqlite_master columns: (type, name, tbl_name, rootpage, sql)
      let valOff = hdrEnd;
      const colStrings: (string | null)[] = [];
      for (let c = 0; c < 5; c++) {
        const st = serialTypes[c];
        const len = serialTypeByteLength(st);
        if (valOff + len > pageEnd) break;
        if (st >= 13 && st % 2 === 1) {
          colStrings.push(decoder.decode(bytes.subarray(valOff, valOff + len)));
        } else {
          colStrings.push(null);
        }
        valOff += len;
      }

      const objType = (colStrings[0] ?? '').toLowerCase();
      const objName = colStrings[1] ?? colStrings[2] ?? '';
      const tblName = colStrings[2] ?? objName;
      const createSql = colStrings[4] ?? '';
      if (!objName) continue;
      const sqlRedacted = createSql ? redactSensitiveValue(createSql).value : '';

      if (objType === 'table' && createSql) {
        const { columns, sensitiveCount } = parseSqliteColumnsFromCreateSql(createSql);
        redactedFieldCount += sensitiveCount;
        tables.push({
          tableName: tblName,
          columns,
          createSqlRedacted: sqlRedacted,
          sampleRowsRedactedCount: sensitiveCount,
          evidenceLocation: `${archivePath} (sqlite_master page 1)`,
        });
      } else if (objType === 'view' || objType === 'index' || objType === 'trigger') {
        const entry: DatabaseSchemaObject = {
          objectType: objType,
          name: objName,
          tableName: tblName,
          sqlRedacted,
          evidenceLocation: `${archivePath} (sqlite_master page 1)`,
        };
        if (objType === 'view') views.push(entry);
        else if (objType === 'index') indexes.push(entry);
        else triggers.push(entry);
      }
    }
  } else {
    warnings.push('sqlite_master spans multiple pages or uses an interior B-tree; showing SQLite header metadata only.');
  }

  return {
    info: {
      archivePath,
      byteSize: bytes.byteLength,
      sha256Hex,
      isSqliteMagicValid: true,
      pageSize,
      textEncoding,
      userVersion,
      schemaVersion,
      journalMode,
      walCompanionPresent: Boolean(companions.wal),
      shmCompanionPresent: Boolean(companions.shm),
      rollbackJournalPresent: Boolean(companions.journal),
      integrity: {
        status: integrityStatus,
        pageCountHeader: pageCountHeader > 0 ? pageCountHeader : null,
        computedPageCount,
        freelistPageCount,
        writeVersion,
        readVersion,
        applicationId,
        notes: integrityNotes,
      },
      views,
      indexes,
      triggers,
      sourceClassification: 'STATIC_PACKAGED_FILE',
      parseStatus: tables.length > 0 || views.length > 0 || indexes.length > 0 || triggers.length > 0 ? 'PARSED' : 'HEADER_ONLY',
      tables,
      warnings,
    },
    redactedFieldCount,
  };
}

export interface ReadOnlySqliteQueryResult {
  allowed: boolean;
  query: string;
  columns: string[];
  rows: string[][];
  truncated: boolean;
  error?: string;
  note: string;
}

const MUTATING_SQL_RE =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ANALYZE|LOAD_EXTENSION)\b/i;

/**
 * Pure read-only query evaluator over parsed static SQLite schema metadata.
 * Strictly blocks mutating SQL and multi-statement queries, caps rows/bytes,
 * and never fabricates row data for live tables.
 */
export function runReadOnlySqliteInspectQuery(
  db: DatabaseStaticFileInfo,
  rawQuery: string,
  maxRows = 50,
  rawBytes?: Uint8Array,
): ReadOnlySqliteQueryResult {
  const query = rawQuery.trim();
  if (!query) {
    return {
      allowed: false,
      query,
      columns: [],
      rows: [],
      truncated: false,
      error: 'Enter a read-only SQLite metadata query.',
      note: 'Read-only static schema inspector.',
    };
  }
  const strippedTrailingSemi = query.replace(/;+\s*$/, '');
  if (strippedTrailingSemi.includes(';')) {
    return {
      allowed: false,
      query,
      columns: [],
      rows: [],
      truncated: false,
      error: 'Blocked: multiple SQL statements are disallowed in read-only mode.',
      note: 'Single read-only statement only.',
    };
  }
  if (MUTATING_SQL_RE.test(strippedTrailingSemi) || /^PRAGMA\s+[a-z0-9_]+\s*=/i.test(strippedTrailingSemi)) {
    return {
      allowed: false,
      query,
      columns: [],
      rows: [],
      truncated: false,
      error: 'Blocked: mutating or write SQL statements are strictly prohibited in read-only mode.',
      note: 'Only metadata SELECT / PRAGMA read queries are allowed.',
    };
  }

  const cap = Math.max(1, Math.min(maxRows, 200));

  if (/^PRAGMA\s+integrity_check$/i.test(strippedTrailingSemi)) {
    const notes = db.integrity?.notes ?? ['No header integrity notes recorded.'];
    return {
      allowed: true,
      query,
      columns: ['status', 'detail'],
      rows: notes.slice(0, cap).map((n) => [db.integrity?.status ?? 'UNKNOWN', n]),
      truncated: notes.length > cap,
      note: 'Static header-level structural check (full checksum verification requires native SQLite).',
    };
  }

  const tableInfoMatch = /^PRAGMA\s+table_info\(\s*[`"']?([A-Za-z0-9_]+)[`"']?\s*\)$/i.exec(strippedTrailingSemi);
  if (tableInfoMatch) {
    const tblName = tableInfoMatch[1].toLowerCase();
    const tbl = db.tables.find((t) => t.tableName.toLowerCase() === tblName);
    if (!tbl) {
      return {
        allowed: true,
        query,
        columns: ['cid', 'name', 'type', 'sensitive'],
        rows: [],
        truncated: false,
        note: `Table "${tableInfoMatch[1]}" not found in page-1 sqlite_master.`,
      };
    }
    return {
      allowed: true,
      query,
      columns: ['cid', 'name', 'type', 'sensitive'],
      rows: tbl.columns.slice(0, cap).map((c, idx) => [String(idx), c.name, c.type, c.isSensitiveName ? 'YES [REDACTED]' : 'no']),
      truncated: tbl.columns.length > cap,
      note: 'Schema columns parsed from CREATE TABLE statement (no row values accessed).',
    };
  }

  if (/^SELECT\b[\s\S]*\bFROM\s+(sqlite_master|sqlite_schema)\b/i.test(strippedTrailingSemi) || /^SHOW\s+TABLES$/i.test(strippedTrailingSemi)) {
    const allRows: string[][] = [
      ...db.tables.map((t) => ['table', t.tableName, t.tableName, t.createSqlRedacted.slice(0, 160)]),
      ...(db.views ?? []).map((v) => ['view', v.name, v.tableName, v.sqlRedacted.slice(0, 160)]),
      ...(db.indexes ?? []).map((x) => ['index', x.name, x.tableName, x.sqlRedacted.slice(0, 160)]),
      ...(db.triggers ?? []).map((g) => ['trigger', g.name, g.tableName, g.sqlRedacted.slice(0, 160)]),
    ];
    return {
      allowed: true,
      query,
      columns: ['type', 'name', 'tbl_name', 'sql_redacted'],
      rows: allRows.slice(0, cap),
      truncated: allRows.length > cap,
      note: 'Static sqlite_master metadata from page 1.',
    };
  }

  const selectTableMatch = /^SELECT\s+(.+?)\s+FROM\s+[`"']?([A-Za-z_][A-Za-z0-9_]*)[`"']?(?:\s+LIMIT\s+(\d+))?$/i.exec(
    strippedTrailingSemi,
  );
  if (selectTableMatch && rawBytes) {
    const selectClause = selectTableMatch[1].trim();
    const targetTable = selectTableMatch[2];
    const reqLimit = selectTableMatch[3] ? Math.min(Number(selectTableMatch[3]), cap) : cap;
    const effectiveLimit = Math.max(1, Number.isFinite(reqLimit) ? reqLimit : cap);
    const btree = readSqliteTableRows(rawBytes, targetTable, { maxRows: effectiveLimit });
    if (!btree.ok) {
      return {
        allowed: false,
        query,
        columns: [],
        rows: [],
        truncated: false,
        error: btree.error ?? `Unable to read B-tree rows for "${targetTable}".`,
        note: 'Pure-TS read-only SQLite B-tree reader.',
      };
    }

    let outCols = btree.columns;
    let outRows = btree.rows;
    if (selectClause !== '*') {
      const requested = selectClause
        .split(',')
        .map((c) => c.trim().replace(/^[`"']|[`"']$/g, ''))
        .filter(Boolean);
      const colIndexes = requested
        .map((name) => btree.columns.findIndex((c) => c.toLowerCase() === name.toLowerCase()))
        .filter((i) => i >= 0);
      if (colIndexes.length > 0) {
        outCols = colIndexes.map((i) => btree.columns[i]);
        outRows = btree.rows.map((r) => colIndexes.map((i) => r[i] ?? 'NULL'));
      }
    }

    const redactNote =
      btree.redactedColumns.length > 0
        ? ` Redacted sensitive column(s): ${btree.redactedColumns.join(', ')}.`
        : '';
    return {
      allowed: true,
      query,
      columns: outCols,
      rows: outRows,
      truncated: btree.truncated,
      note: `Decoded ${outRows.length} row(s) from ${btree.pagesVisited} SQLite B-tree page(s) (read-only).${redactNote}`,
    };
  }

  return {
    allowed: false,
    query,
    columns: [],
    rows: [],
    truncated: false,
    error: 'Unsupported query in browser static schema mode. Supported: "SELECT * FROM sqlite_master", "PRAGMA table_info(<table>)", "PRAGMA integrity_check", and "SELECT ... FROM <table> [LIMIT N]" when database bytes are cached.',
    note: 'Row-level SELECT queries require cached extracted SQLite bytes.',
  };
}

export async function inspectDatabasesAndStorage(
  extraction: ExtractionReport | null,
  decompilerData: DecompilerProjectData | null,
  readBytes: (archivePath: string) => Promise<Uint8Array | undefined>,
  runtimeProviderAvailable = false,
): Promise<DatabaseStorageReport> {
  const dbFiles: DatabaseStaticFileInfo[] = [];
  let redactedFieldCount = 0;

  const allPaths = new Set((extraction?.artifacts ?? []).map((a) => a.archivePath));
  const dbEntries = (extraction?.artifacts ?? []).filter((a) =>
    /\.(db|sqlite|sqlite3|db3)$/i.test(a.archivePath),
  );

  for (const entry of dbEntries) {
    const companions = {
      wal: allPaths.has(`${entry.archivePath}-wal`),
      shm: allPaths.has(`${entry.archivePath}-shm`),
      journal: allPaths.has(`${entry.archivePath}-journal`),
    };
    const bytes = await readBytes(entry.archivePath);
    if (!bytes || bytes.byteLength === 0) {
      dbFiles.push({
        archivePath: entry.archivePath,
        byteSize: entry.byteSize,
        sha256Hex: entry.sha256Hex,
        isSqliteMagicValid: false,
        pageSize: null,
        textEncoding: null,
        userVersion: null,
        schemaVersion: null,
        journalMode: 'UNKNOWN',
        walCompanionPresent: companions.wal,
        shmCompanionPresent: companions.shm,
        rollbackJournalPresent: companions.journal,
        sourceClassification: 'STATIC_PACKAGED_FILE',
        parseStatus: 'NOT_CACHED',
        tables: [],
        views: [],
        indexes: [],
        triggers: [],
        warnings: ['Database entry bytes were not cached during extraction; only inventory metadata is available.'],
      });
      continue;
    }
    const parsed = parseSqliteStatic(bytes, entry.archivePath, entry.sha256Hex, companions);
    dbFiles.push(parsed.info);
    redactedFieldCount += parsed.redactedFieldCount;
  }

  const refs: DatabaseCodeReference[] = [];
  const seenRefs = new Set<string>();
  const addRef = (ref: DatabaseCodeReference) => {
    const key = `${ref.kind}:${ref.label}:${ref.evidence.location}`;
    if (seenRefs.has(key) || refs.length >= 60) return;
    seenRefs.add(key);
    refs.push(ref);
  };

  for (const perm of extraction?.manifestOverview?.permissions ?? []) {
    if (/(READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|MANAGE_EXTERNAL_STORAGE|READ_MEDIA_)/i.test(perm)) {
      addRef({
        kind: 'STORAGE_PERMISSION',
        label: perm,
        evidence: { sourceKind: 'STATIC_MANIFEST', location: 'AndroidManifest.xml' },
      });
    }
  }

  for (const cls of decompilerData?.classes ?? []) {
    const code = `${cls.smaliCode}\n${cls.javaLikeCode}`;
    if (/SQLiteOpenHelper|SQLiteDatabase/i.test(code)) {
      addRef({
        kind: 'SQLITE_API',
        label: `SQLite API usage in ${cls.effectiveDisplayName}`,
        evidence: { sourceKind: 'STATIC_DEX_OR_CODE', location: `${cls.dexFileName}:${cls.descriptor}` },
      });
    }
    if (/androidx\.room|RoomDatabase/i.test(code)) {
      addRef({
        kind: 'ROOM_DB',
        label: `Room database reference in ${cls.effectiveDisplayName}`,
        evidence: { sourceKind: 'STATIC_DEX_OR_CODE', location: `${cls.dexFileName}:${cls.descriptor}` },
      });
    }
    if (/SharedPreferences/i.test(code)) {
      addRef({
        kind: 'SHARED_PREFS',
        label: `SharedPreferences reference in ${cls.effectiveDisplayName}`,
        evidence: { sourceKind: 'STATIC_DEX_OR_CODE', location: `${cls.dexFileName}:${cls.descriptor}` },
      });
    }
    if (/DataStore/i.test(code)) {
      addRef({
        kind: 'DATASTORE',
        label: `DataStore reference in ${cls.effectiveDisplayName}`,
        evidence: { sourceKind: 'STATIC_DEX_OR_CODE', location: `${cls.dexFileName}:${cls.descriptor}` },
      });
    }
  }

  return {
    analyzedAtEpochMs: Date.now(),
    databaseFiles: dbFiles,
    codeAndPermissionReferences: refs,
    runtimeProviderAvailable,
    runtimeProviderStatus: runtimeProviderAvailable
      ? 'Authorized debug/test storage provider connected.'
      : 'Runtime database inspection unavailable — private app directories are never browsed without an authorized debug/test provider.',
    runtimeAccessScopeNote: 'Strictly scoped to the selected project; unrelated apps and other users are never read.',
    sensitiveRedactionActive: true,
    redactedFieldCount,
    limitations: [
      'Static schema inspection reads page-1 sqlite_master metadata only and does not dump row contents.',
      'Encrypted databases (e.g., SQLCipher) are reported as unreadable without user-supplied keys/tooling.',
      'Live device storage inspection requires a consented debug/test provider inside an isolated environment.',
    ],
  };
}

// =====================================================================
// Manifest & Permission Analyzer (Section 6)
// =====================================================================
interface PermCatalogEntry {
  group: PermissionCapabilityGroup;
  protectionLevel: ManifestPermissionDetail['protectionLevel'];
  isSensitive: boolean;
  explanation: string;
}

const PERMISSION_CATALOG: Record<string, PermCatalogEntry> = {
  'android.permission.INTERNET': {
    group: 'NETWORK',
    protectionLevel: 'NORMAL',
    isSensitive: false,
    explanation: 'Allows opening network sockets. Commonly requested by apps with online APIs, analytics, or WebViews.',
  },
  'android.permission.ACCESS_NETWORK_STATE': {
    group: 'NETWORK',
    protectionLevel: 'NORMAL',
    isSensitive: false,
    explanation: 'Allows checking whether the device has network connectivity.',
  },
  'android.permission.ACCESS_WIFI_STATE': {
    group: 'NETWORK',
    protectionLevel: 'NORMAL',
    isSensitive: false,
    explanation: 'Allows reading Wi-Fi connection metadata.',
  },
  'android.permission.ACCESS_FINE_LOCATION': {
    group: 'LOCATION',
    protectionLevel: 'DANGEROUS',
    isSensitive: true,
    explanation: 'Requests precise GPS/network location access; requires runtime user grant on Android 6+.',
  },
  'android.permission.ACCESS_COARSE_LOCATION': {
    group: 'LOCATION',
    protectionLevel: 'DANGEROUS',
    isSensitive: true,
    explanation: 'Requests approximate city-level location access; requires runtime user grant on Android 6+.',
  },
  'android.permission.ACCESS_BACKGROUND_LOCATION': {
    group: 'LOCATION',
    protectionLevel: 'DANGEROUS',
    isSensitive: true,
    explanation: 'Allows location access when the app is not in the foreground; requires separate user approval.',
  },
  'android.permission.CAMERA': {
    group: 'CAMERA_AUDIO',
    protectionLevel: 'DANGEROUS',
    isSensitive: true,
    explanation: 'Allows capturing photos or video through the camera hardware; requires runtime grant.',
  },
  'android.permission.RECORD_AUDIO': {
    group: 'CAMERA_AUDIO',
    protectionLevel: 'DANGEROUS',
    isSensitive: true,
    explanation: 'Allows microphone recording; requires runtime user grant.',
  },
  'android.permission.READ_EXTERNAL_STORAGE': {
    group: 'STORAGE_MEDIA',
    protectionLevel: 'DANGEROUS',
    isSensitive: true,
    explanation: 'Requests read access to shared storage (legacy on Android 13+, replaced by granular media permissions).',
  },
  'android.permission.WRITE_EXTERNAL_STORAGE': {
    group: 'STORAGE_MEDIA',
    protectionLevel: 'DANGEROUS',
    isSensitive: true,
    explanation: 'Requests write access to shared storage (scoped storage restricts this on Android 10+).',
  },
  'android.permission.MANAGE_EXTERNAL_STORAGE': {
    group: 'STORAGE_MEDIA',
    protectionLevel: 'SPECIAL',
    isSensitive: true,
    explanation: 'Special all-files access permission intended mainly for file managers or backup tools; requires Settings toggle.',
  },
  'android.permission.READ_CONTACTS': {
    group: 'CONTACTS_CALLS_SMS',
    protectionLevel: 'DANGEROUS',
    isSensitive: true,
    explanation: 'Allows reading user contacts; requires runtime grant.',
  },
  'android.permission.READ_SMS': {
    group: 'CONTACTS_CALLS_SMS',
    protectionLevel: 'DANGEROUS',
    isSensitive: true,
    explanation: 'Allows reading SMS messages; restricted on modern app stores unless core SMS handler.',
  },
  'android.permission.POST_NOTIFICATIONS': {
    group: 'NOTIFICATIONS_UI',
    protectionLevel: 'DANGEROUS',
    isSensitive: false,
    explanation: 'Required on Android 13+ to display app notifications.',
  },
  'android.permission.SYSTEM_ALERT_WINDOW': {
    group: 'NOTIFICATIONS_UI',
    protectionLevel: 'SPECIAL',
    isSensitive: true,
    explanation: 'Allows drawing overlays above other apps; requires explicit user toggle in System Settings.',
  },
  'android.permission.BIND_ACCESSIBILITY_SERVICE': {
    group: 'DEVICE_SYSTEM',
    protectionLevel: 'SIGNATURE_OR_PRIVILEGED',
    isSensitive: true,
    explanation: 'Declares an accessibility service binding guard; user must enable it manually in Accessibility Settings.',
  },
  'android.permission.FOREGROUND_SERVICE': {
    group: 'DEVICE_SYSTEM',
    protectionLevel: 'NORMAL',
    isSensitive: false,
    explanation: 'Allows running foreground services with a persistent user-visible notification.',
  },
};

export function analyzeManifestAndPermissions(
  extraction: ExtractionReport | null,
  project: InspectorProject | null,
): ManifestAnalysisReport {
  const overview = extraction?.manifestOverview ?? null;
  const xml = overview?.decodedXml ?? '';

  const allowBackup = xml ? parseBooleanAttr(xml, 'allowBackup') : null;
  const usesCleartextTraffic = xml ? parseBooleanAttr(xml, 'usesCleartextTraffic') : null;
  const nscMatch = xml.match(/networkSecurityConfig\s*=\s*["']([^"']+)["']/i);
  const networkSecurityConfigRef = nscMatch ? nscMatch[1] : null;

  const permissions: ManifestPermissionDetail[] = (overview?.permissions ?? []).map((perm) => {
    const entry = PERMISSION_CATALOG[perm];
    const shortName = perm.replace(/^android\.permission\./, '');
    return {
      name: perm,
      shortName,
      group: entry?.group ?? 'CUSTOM_OR_OTHER',
      protectionLevel: entry?.protectionLevel ?? 'UNKNOWN',
      isSensitive: entry?.isSensitive ?? false,
      neutralExplanation:
        entry?.explanation ??
        'Custom or platform-specific permission. Review its declaration and documentation; declaring a permission does not imply misuse.',
      evidence: {
        sourceKind: 'STATIC_MANIFEST',
        location: 'AndroidManifest.xml',
        excerpt: `<uses-permission android:name="${perm}" />`,
      },
    };
  });

  const components: ManifestComponentDetail[] = (overview?.components ?? []).map((c) => {
    let exported = c.exported;
    let reason = 'Declared explicitly in manifest.';
    if (exported === null) {
      if (c.intentActions.length > 0 || c.isLauncher) {
        exported = true;
        reason = 'Inferred as exported (legacy pre-API 31 rule: component declares intent-filter without explicit android:exported).';
      } else {
        exported = false;
        reason = 'Inferred as non-exported (no intent-filter declared and android:exported omitted).';
      }
    }

    // Attempt to pull android:permission / android:authorities heuristically from decoded XML
    const escapedName = c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const tagRe = new RegExp(`<${c.kind}[^>]*android:name\\s*=\\s*["']${escapedName}["'][^>]*>`, 'i');
    const tagMatch = xml.match(tagRe)?.[0] ?? '';
    const permMatch = tagMatch.match(/android:permission\s*=\s*["']([^"']+)["']/i);
    const authMatch = c.kind === 'provider' ? tagMatch.match(/android:authorities\s*=\s*["']([^"']+)["']/i) : null;

    return {
      kind: c.kind,
      name: c.name,
      exported,
      effectiveExportedReason: reason,
      isLauncher: c.isLauncher,
      intentActions: c.intentActions,
      requiredPermission: permMatch ? permMatch[1] : null,
      providerAuthorities: authMatch ? authMatch[1] : null,
      evidence: {
        sourceKind: 'STATIC_MANIFEST',
        location: 'AndroidManifest.xml',
        excerpt: tagMatch ? tagMatch.slice(0, 140) : `${c.kind}: ${c.name}`,
      },
    };
  });

  return {
    analyzedAtEpochMs: Date.now(),
    packageName: overview?.packageName ?? project?.packageNameHint ?? null,
    versionName: overview?.versionName ?? project?.versionName ?? null,
    versionCode: overview?.versionCode ?? project?.versionCode ?? null,
    minSdkVersion: overview?.minSdkVersion ?? project?.minSdkVersion ?? null,
    targetSdkVersion: overview?.targetSdkVersion ?? project?.targetSdkVersion ?? null,
    debuggable: overview?.debuggable ?? null,
    allowBackup,
    usesCleartextTraffic,
    networkSecurityConfigRef,
    permissions,
    components,
    exportedComponentCount: components.filter((c) => c.exported === true).length,
    providerCount: components.filter((c) => c.kind === 'provider').length,
    sensitivePermissionCount: permissions.filter((p) => p.isSensitive).length,
    runtimeGrantDisclaimer:
      'Declared permissions in AndroidManifest.xml do NOT prove the permission was granted at runtime or actually invoked by the app.',
    limitations: [
      'Static manifest parsing cannot detect runtime permission state, dynamic BroadcastReceivers, or OEM policy overrides.',
      'Neutral explanations describe platform API capabilities only — never a malware verdict.',
    ],
  };
}

// =====================================================================
// Resource & Component Diagnostics (Section 7)
// =====================================================================
export function runAdvancedDiagnostics(
  extraction: ExtractionReport | null,
  decompilerData: DecompilerProjectData | null,
  manifestReport: ManifestAnalysisReport,
  networkReport: NetworkAnalysisReport,
  nativeReport: NativeInspectionReport,
): AdvancedDiagnosticFinding[] {
  const findings: AdvancedDiagnosticFinding[] = [];
  let idx = 1;
  const add = (f: Omit<AdvancedDiagnosticFinding, 'id'>) => {
    if (findings.length >= 150) return;
    findings.push({ id: `diag_${idx++}`, ...f });
  };

  // 1. Duplicate resources
  const resMap = new Map<string, number>();
  for (const r of decompilerData?.resources ?? []) {
    const key = `${r.type}/${r.name}@${r.qualifier || 'default'}`;
    resMap.set(key, (resMap.get(key) ?? 0) + 1);
  }
  for (const [key, count] of resMap.entries()) {
    if (count > 1) {
      add({
        category: 'DUPLICATE_RESOURCE',
        severity: 'NOTICE',
        confidence: 'HIGH',
        title: `Duplicate resource definition: ${key}`,
        explanation: `Found ${count} entries sharing the same resource type, name, and qualifier.`,
        severityRationale: 'Duplicate definitions may indicate merged library conflicts or packaging redundancy.',
        limitation: 'Static ARSC entry check only; Android resource overlay rules determine which value wins at runtime.',
        evidence: { sourceKind: 'STATIC_RESOURCE_XML', location: `resources.arsc:${key}` },
      });
    }
  }

  // 2. Unresolved @type/name references inside decoded XML layouts
  const definedResources = new Set<string>(
    (decompilerData?.resources ?? []).map((r) => `@${r.type}/${r.name}`),
  );
  if (definedResources.size > 0) {
    const refRe = /@(string|color|dimen|drawable|layout|style)\/([A-Za-z0-9_.]+)/g;
    const seenUnresolved = new Set<string>();
    for (const doc of decompilerData?.xmlDocuments ?? []) {
      let m: RegExpExecArray | null;
      while ((m = refRe.exec(doc.content)) !== null) {
        const ref = `@${m[1]}/${m[2]}`;
        if (!definedResources.has(ref) && !seenUnresolved.has(ref)) {
          seenUnresolved.add(ref);
          add({
            category: 'UNRESOLVED_RESOURCE',
            severity: 'WARN',
            confidence: 'MEDIUM',
            title: `Unresolved resource reference: ${ref}`,
            explanation: `Referenced in ${doc.path} but not found in the decoded resource table.`,
            severityRationale: 'Could affect static Reconstructed Preview accuracy or indicate split/missing resource packs.',
            limitation: 'Resource may reside in an unimported split APK or be resolved by the partial ARSC decoder.',
            evidence: { sourceKind: 'STATIC_RESOURCE_XML', location: doc.path, excerpt: ref },
          });
        }
      }
    }
  }

  // 3. Missing density / locale variant hint
  const resourcePaths = (extraction?.artifacts ?? []).map((a) => a.archivePath);
  const densityDirs = new Set(
    resourcePaths
      .map((p) => p.match(/res\/drawable-(mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi)\//i)?.[1]?.toLowerCase())
      .filter((x): x is string => Boolean(x)),
  );
  if (densityDirs.size === 1) {
    const only = Array.from(densityDirs)[0];
    add({
      category: 'MISSING_VARIANT',
      severity: 'INFO',
      confidence: 'LOW',
      title: `Single drawable density bucket detected (${only})`,
      explanation: `Only res/drawable-${only}/ entries were seen in this artifact; other buckets may live in density split APKs.`,
      severityRationale: 'Informational packaging hint for cross-density UI scaling checks.',
      limitation: 'App Bundles frequently deliver density variants as separate split APKs.',
      evidence: { sourceKind: 'STATIC_ARCHIVE_ENTRY', location: `res/drawable-${only}/` },
    });
  }

  // 4. Exported components without explicit permission guard
  for (const comp of manifestReport.components) {
    if (comp.exported === true && !comp.isLauncher && !comp.requiredPermission) {
      add({
        category: 'EXPORTED_COMPONENT',
        severity: comp.kind === 'provider' ? 'WARN' : 'NOTICE',
        confidence: 'HIGH',
        title: `Exported ${comp.kind} without manifest permission guard`,
        explanation: `${comp.name} is exported (${comp.effectiveExportedReason}) with no android:permission attribute.`,
        severityRationale: 'Exported non-launcher components may be reachable by other apps unless protected inside component code.',
        limitation: 'Code-level caller checks (e.g., UID/signature verification) are not evaluated by this static manifest check.',
        evidence: comp.evidence,
      });
    }
  }

  // 5. Compose / custom view / preview limitations
  for (const doc of decompilerData?.xmlDocuments ?? []) {
    if (doc.type === 'layout' && /ComposeView|WebView|SurfaceView|TextureView/i.test(doc.content)) {
      add({
        category: 'PREVIEW_LIMITATION',
        severity: 'INFO',
        confidence: 'HIGH',
        title: `Dynamic/custom view surface in ${doc.path}`,
        explanation: 'Layout references ComposeView, WebView, SurfaceView, or TextureView which cannot be rendered accurately by static XML preview.',
        severityRationale: 'Explains why Reconstructed Preview may show placeholder bounds for this widget.',
        limitation: 'Static inspection only; actual visual output depends on runtime rendering.',
        evidence: { sourceKind: 'STATIC_RESOURCE_XML', location: doc.path },
      });
    }
  }

  // 6. Hard-coded URL/endpoint indicators (redacted)
  for (const ind of networkReport.staticIndicators.filter((i) => i.kind === 'URL_STRING').slice(0, 10)) {
    add({
      category: 'HARDCODED_ENDPOINT_OR_STRING',
      severity: ind.value.startsWith('http://') ? 'NOTICE' : 'INFO',
      confidence: 'LOW',
      title: ind.value.startsWith('http://')
        ? 'Plain HTTP URL string reference detected'
        : 'Hard-coded HTTPS URL string reference',
      explanation: `Static reference "${ind.value}" found in ${ind.evidence.location}.`,
      severityRationale: 'HTTP URLs may be rejected by cleartext policies; HTTPS URLs are informational inventory.',
      limitation: 'String presence does not confirm the endpoint is contacted at runtime or unsafe.',
      evidence: ind.evidence,
    });
  }

  // 7. Large resources (> 1 MiB)
  for (const art of extraction?.artifacts ?? []) {
    if (
      art.byteSize >= LARGE_RESOURCE_THRESHOLD_BYTES &&
      (art.category === 'RESOURCES' || art.category === 'ASSETS' || art.category === 'NATIVE_LIBS')
    ) {
      add({
        category: 'LARGE_RESOURCE',
        severity: 'INFO',
        confidence: 'HIGH',
        title: `Large packaged file (${(art.byteSize / (1024 * 1024)).toFixed(2)} MiB)`,
        explanation: `${art.archivePath} exceeds the 1 MiB size diagnostic threshold.`,
        severityRationale: 'Large assets or libraries increase download size and memory extraction cost.',
        limitation: 'Size alone does not indicate a defect; media/ML/game assets are commonly large.',
        evidence: { sourceKind: 'STATIC_ARCHIVE_ENTRY', location: art.archivePath },
      });
    }
  }

  // 8. Native ABI gap check (32-bit present without 64-bit arm64-v8a)
  const abis = new Set(nativeReport.abisDetected);
  if (abis.has('armeabi-v7a') && !abis.has('arm64-v8a')) {
    add({
      category: 'NATIVE_ABI_GAP',
      severity: 'WARN',
      confidence: 'HIGH',
      title: 'Native ABI gap: armeabi-v7a without arm64-v8a',
      explanation: 'Detected 32-bit ARM native libraries without a corresponding 64-bit arm64-v8a directory in this artifact.',
      severityRationale: '64-bit-only Android devices and Play Store requirements may reject packages lacking arm64-v8a.',
      limitation: 'If imported as a single split APK, arm64-v8a may exist in another split file.',
      evidence: { sourceKind: 'STATIC_BINARY_ELF', location: 'lib/armeabi-v7a/' },
    });
  }

  return findings;
}

// =====================================================================
// Optional Root Adapter (Section 8 — fail closed, disabled by default)
// =====================================================================
export function createDefaultRootAdapterState(): RootAdapterSessionState {
  return {
    enabledForSession: false,
    riskAcknowledged: false,
    environmentSupported: false,
    failClosedReason:
      'Root-dependent adapter is disabled by default and unavailable inside the web browser sandbox. Standard inspection does not require root.',
    lastAttemptAtEpochMs: null,
    changesSystemSettings: false,
    readsUnrelatedApps: false,
  };
}

export function attemptRootSessionOptIn(
  current: RootAdapterSessionState,
  riskAcknowledged: boolean,
): RootAdapterSessionState {
  if (!riskAcknowledged) {
    return {
      ...current,
      enabledForSession: false,
      riskAcknowledged: false,
      lastAttemptAtEpochMs: Date.now(),
      failClosedReason: 'Opt-in cancelled: explicit risk acknowledgment is required before any privileged check.',
    };
  }
  // Fail closed: no authorized root bridge exists in the browser runtime
  return {
    ...current,
    enabledForSession: false,
    riskAcknowledged: true,
    environmentSupported: false,
    lastAttemptAtEpochMs: Date.now(),
    failClosedReason:
      'Failed closed: no supported root/isolated privileged adapter is present in this environment. System settings and unrelated apps were never accessed.',
  };
}

// =====================================================================
// Full Suite Runner & Redacted JSON Export
// =====================================================================
export async function runAdvancedInspectionSuite(params: {
  project: InspectorProject | null;
  extraction: ExtractionReport | null;
  decompilerData: DecompilerProjectData | null;
  readBytes: (archivePath: string) => Promise<Uint8Array | undefined>;
  privacySettings: AdvancedPrivacySettings;
  runtimeNetworkProvider?: RuntimeNetworkMetadataProvider | null;
  runtimeDatabaseProviderAvailable?: boolean;
}): Promise<AdvancedInspectionSnapshot> {
  const { project, extraction, decompilerData, readBytes, privacySettings } = params;
  const projectId = project?.id ?? extraction?.projectId ?? 'unknown';

  const nativeReport = await buildNativeInspectionReport(extraction, readBytes);
  const manifestReport = analyzeManifestAndPermissions(extraction, project);
  const networkReport = await analyzeNetworkBehavior(
    projectId,
    extraction,
    decompilerData,
    params.runtimeNetworkProvider ?? null,
    privacySettings.runtimeCollectionPaused,
  );
  const databaseReport = await inspectDatabasesAndStorage(
    extraction,
    decompilerData,
    readBytes,
    Boolean(params.runtimeDatabaseProviderAvailable),
  );
  const diagnostics = runAdvancedDiagnostics(
    extraction,
    decompilerData,
    manifestReport,
    networkReport,
    nativeReport,
  );

  return {
    projectId,
    generatedAtEpochMs: Date.now(),
    appVersion: APP_BUILD_INFO.versionName,
    nativeReport,
    networkReport,
    databaseReport,
    manifestReport,
    diagnostics,
    privacyNote:
      'All findings are generated locally inside app-private storage. Sensitive tokens, credentials, and emails are redacted by default. Nothing is transmitted off-device.',
    limitations: [
      'Static indicators never prove runtime execution, permission grant, or malicious intent.',
      'No APK native library is executed, and no TLS interception or sandbox bypass is performed.',
    ],
  };
}

export function exportRedactedAdvancedReport(snapshot: AdvancedInspectionSnapshot): string {
  const json = JSON.stringify(snapshot, null, 2);
  // Defense-in-depth final redaction pass before export
  return redactSensitiveValue(json).value;
}

export function createInMemoryAdvancedStore(): AdvancedInspectionStore {
  const snaps = new Map<string, AdvancedInspectionSnapshot>();
  const priv = new Map<string, AdvancedPrivacySettings>();
  return {
    async saveSnapshot(snapshot) {
      snaps.set(snapshot.projectId, structuredClone(snapshot));
    },
    async getSnapshot(projectId) {
      const s = snaps.get(projectId);
      return s ? structuredClone(s) : undefined;
    },
    async savePrivacySettings(projectId, settings) {
      priv.set(projectId, structuredClone(settings));
    },
    async getPrivacySettings(projectId) {
      const s = priv.get(projectId);
      return s
        ? structuredClone(s)
        : {
            runtimeCollectionPaused: true,
            redactSensitiveValues: true,
            disabledToolIds: ['optional_root_adapter'],
            retentionNote: 'In-memory isolated test store.',
          };
    },
    async deleteProjectAdvancedData(projectId) {
      snaps.delete(projectId);
      priv.delete(projectId);
    },
  };
}

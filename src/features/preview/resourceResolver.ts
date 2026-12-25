import type {
  DecodedResourceEntry,
  DensityBucket,
  DevicePreviewProfile,
  PreviewEvidenceSource,
} from '../../core/models';

export interface ResolvedResourceResult {
  raw: string;
  value: string;
  source: PreviewEvidenceSource;
  missing?: boolean;
  cycleDetected?: boolean;
  selectedQualifier?: string;
  rejectedQualifiers?: string[];
  unsupportedQualifiers?: string[];
  resourceIdHex?: string;
  type?: string;
  name?: string;
}

const DENSITY_ORDER: Record<DensityBucket, number> = {
  mdpi: 160,
  hdpi: 240,
  xhdpi: 320,
  xxhdpi: 480,
  xxxhdpi: 640,
};

const DENSITY_TOKENS: Record<string, number> = {
  ldpi: 120,
  mdpi: 160,
  tvdpi: 213,
  hdpi: 240,
  xhdpi: 320,
  xxhdpi: 480,
  xxxhdpi: 640,
  nodpi: -1,
  anydpi: -2,
};

const SUPPORTED_TYPES = new Set([
  'string',
  'color',
  'dimen',
  'drawable',
  'mipmap',
  'font',
  'style',
  'layout',
  'menu',
  'anim',
  'bool',
  'integer',
  'array',
  'plurals',
  'id',
  'attr',
]);

const FRAMEWORK_COLOR_FALLBACKS: Record<string, string> = {
  white: '#FFFFFF',
  black: '#000000',
  transparent: 'transparent',
  darker_gray: '#AAAAAA',
  holo_blue_light: '#33B5E5',
  holo_blue_dark: '#0099CC',
  holo_red_light: '#FF4444',
  holo_green_light: '#99CC00',
};

const THEME_ATTR_LIGHT_FALLBACKS: Record<string, string> = {
  colorPrimary: '#4F46E5',
  colorPrimaryDark: '#3730A3',
  colorSecondary: '#0EA5E9',
  colorAccent: '#0EA5E9',
  colorBackground: '#FFFFFF',
  colorSurface: '#F8FAFC',
  colorOnSurface: '#0F172A',
  colorOnPrimary: '#FFFFFF',
  textColorPrimary: '#0F172A',
  textColorSecondary: '#475569',
  windowBackground: '#FFFFFF',
};

const THEME_ATTR_DARK_FALLBACKS: Record<string, string> = {
  colorPrimary: '#818CF8',
  colorPrimaryDark: '#4F46E5',
  colorSecondary: '#38BDF8',
  colorAccent: '#38BDF8',
  colorBackground: '#0F172A',
  colorSurface: '#1E293B',
  colorOnSurface: '#F8FAFC',
  colorOnPrimary: '#0F172A',
  textColorPrimary: '#F8FAFC',
  textColorSecondary: '#CBD5E1',
  windowBackground: '#0F172A',
};

interface ParsedQualifier {
  raw: string;
  lang?: string;
  region?: string;
  densityDpi?: number;
  nightMode?: boolean;
  orientation?: 'PORTRAIT' | 'LANDSCAPE';
  sdkVersion?: number;
  minWidthDp?: number;
  smallestWidthDp?: number;
  screenSize?: 'small' | 'normal' | 'large' | 'xlarge';
  unsupported: string[];
}

export function parseAndroidQualifier(qualifier: string): ParsedQualifier {
  const result: ParsedQualifier = { raw: qualifier || 'default', unsupported: [] };
  if (!qualifier || qualifier === 'default') return result;

  const tokens = qualifier.split('-').filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const rawTok = tokens[i];
    const tok = rawTok.toLowerCase();

    if (/^[a-z]{2}$/.test(tok) && !result.lang) {
      result.lang = tok;
      if (i + 1 < tokens.length && /^r[A-Za-z]{2}$/.test(tokens[i + 1])) {
        result.region = tokens[i + 1].slice(1).toLowerCase();
        i += 1;
      }
    } else if (tok === 'night') {
      result.nightMode = true;
    } else if (tok === 'notnight') {
      result.nightMode = false;
    } else if (tok === 'land') {
      result.orientation = 'LANDSCAPE';
    } else if (tok === 'port') {
      result.orientation = 'PORTRAIT';
    } else if (tok in DENSITY_TOKENS) {
      result.densityDpi = DENSITY_TOKENS[tok];
    } else if (/^(\d+)dpi$/.test(tok)) {
      result.densityDpi = Number(/^(\d+)dpi$/.exec(tok)![1]);
    } else if (/^v(\d+)$/.test(tok)) {
      result.sdkVersion = Number(/^v(\d+)$/.exec(tok)![1]);
    } else if (/^sw(\d+)dp$/.test(tok)) {
      result.smallestWidthDp = Number(/^sw(\d+)dp$/.exec(tok)![1]);
    } else if (/^w(\d+)dp$/.test(tok)) {
      result.minWidthDp = Number(/^w(\d+)dp$/.exec(tok)![1]);
    } else if (tok === 'small' || tok === 'normal' || tok === 'large' || tok === 'xlarge') {
      result.screenSize = tok;
    } else {
      result.unsupported.push(rawTok);
    }
  }
  return result;
}

function profileScreenSizeRank(profile: DevicePreviewProfile): number {
  const sw = Math.min(profile.effectiveWidthDp, profile.effectiveHeightDp);
  if (sw >= 720) return 3; // xlarge
  if (sw >= 600) return 2; // large
  if (sw >= 360) return 1; // normal
  return 0; // small
}

function sizeTokenRank(token: ParsedQualifier['screenSize']): number {
  if (token === 'xlarge') return 3;
  if (token === 'large') return 2;
  if (token === 'normal') return 1;
  return 0;
}

export interface QualifierMatchScore {
  eligible: boolean;
  score: number;
  unsupported: string[];
}

export function scoreQualifierForProfile(qualifier: string, profile: DevicePreviewProfile): QualifierMatchScore {
  const parsed = parseAndroidQualifier(qualifier);
  const profileLang = profile.localeTag && profile.localeTag !== 'default'
    ? profile.localeTag.split(/[-_]/)[0].toLowerCase()
    : null;
  const profileRegion = profile.localeTag && /[-_]/.test(profile.localeTag)
    ? profile.localeTag.split(/[-_]/)[1].toLowerCase()
    : null;
  const targetDpi = DENSITY_ORDER[profile.densityBucket] ?? 480;
  const targetSw = Math.min(profile.effectiveWidthDp, profile.effectiveHeightDp);

  // Hard rejections matching Android resource resolution precedence
  if (parsed.sdkVersion !== undefined && parsed.sdkVersion > profile.apiLevel) {
    return { eligible: false, score: -1, unsupported: parsed.unsupported };
  }
  if (parsed.nightMode !== undefined && parsed.nightMode !== profile.nightMode) {
    return { eligible: false, score: -1, unsupported: parsed.unsupported };
  }
  if (parsed.orientation !== undefined && parsed.orientation !== profile.orientation) {
    return { eligible: false, score: -1, unsupported: parsed.unsupported };
  }
  if (parsed.smallestWidthDp !== undefined && parsed.smallestWidthDp > targetSw) {
    return { eligible: false, score: -1, unsupported: parsed.unsupported };
  }
  if (parsed.minWidthDp !== undefined && parsed.minWidthDp > profile.effectiveWidthDp) {
    return { eligible: false, score: -1, unsupported: parsed.unsupported };
  }
  if (parsed.screenSize !== undefined && sizeTokenRank(parsed.screenSize) > profileScreenSizeRank(profile)) {
    return { eligible: false, score: -1, unsupported: parsed.unsupported };
  }
  if (parsed.lang && profileLang && parsed.lang !== profileLang) {
    return { eligible: false, score: -1, unsupported: parsed.unsupported };
  }
  if (parsed.lang && !profileLang) {
    // When profile is 'default', prefer unqualified resources strongly over foreign locales
    return { eligible: true, score: 1, unsupported: parsed.unsupported };
  }

  let score = 100; // Base eligible score (default unqualified sits at 100)
  if (parsed.lang && profileLang && parsed.lang === profileLang) {
    score += 10000;
    if (parsed.region && profileRegion && parsed.region === profileRegion) {
      score += 5000;
    } else if (parsed.region && profileRegion && parsed.region !== profileRegion) {
      score -= 200;
    }
  }
  if (parsed.nightMode !== undefined && parsed.nightMode === profile.nightMode) {
    score += 4000;
  }
  if (parsed.smallestWidthDp !== undefined) {
    score += 2000 + parsed.smallestWidthDp;
  }
  if (parsed.minWidthDp !== undefined) {
    score += 1500 + parsed.minWidthDp;
  }
  if (parsed.screenSize !== undefined) {
    score += 1000 + sizeTokenRank(parsed.screenSize) * 100;
  }
  if (parsed.orientation !== undefined) {
    score += 800;
  }
  if (parsed.densityDpi !== undefined) {
    if (parsed.densityDpi === -2) {
      score += 650; // anydpi
    } else if (parsed.densityDpi === -1) {
      score += 200; // nodpi
    } else if (parsed.densityDpi === targetDpi) {
      score += 700;
    } else if (parsed.densityDpi > targetDpi) {
      // Android prefers scaling down from higher density over upscaling
      score += 500 - Math.min(400, (parsed.densityDpi - targetDpi) / 2);
    } else {
      score += 300 - Math.min(250, (targetDpi - parsed.densityDpi) / 2);
    }
  }
  if (parsed.sdkVersion !== undefined) {
    score += 100 + parsed.sdkVersion;
  }

  return { eligible: true, score, unsupported: parsed.unsupported };
}

export function selectBestQualifiedEntry(
  candidates: DecodedResourceEntry[],
  profile: DevicePreviewProfile,
): {
  selected: DecodedResourceEntry;
  rejectedQualifiers: string[];
  unsupportedQualifiers: string[];
} {
  const scored = candidates.map((entry) => ({
    entry,
    meta: scoreQualifierForProfile(entry.qualifier, profile),
  }));

  const eligible = scored.filter((s) => s.meta.eligible);
  const pool = eligible.length > 0 ? eligible : scored;
  pool.sort((a, b) => {
    if (b.meta.score !== a.meta.score) return b.meta.score - a.meta.score;
    return a.entry.qualifier.localeCompare(b.entry.qualifier);
  });

  const best = pool[0];
  const rejectedQualifiers = candidates
    .filter((c) => c !== best.entry)
    .map((c) => c.qualifier);
  const unsupportedQualifiers = Array.from(
    new Set(best.meta.unsupported),
  );

  return {
    selected: best.entry,
    rejectedQualifiers,
    unsupportedQualifiers,
  };
}

export interface ResourceResolverIndex {
  byHex: Map<string, DecodedResourceEntry[]>;
  byTypeName: Map<string, DecodedResourceEntry[]>;
  totalEntries: number;
  resolve(raw: string, profile: DevicePreviewProfile, visited?: Set<string>): ResolvedResourceResult;
  lookupByTypeName(type: string, name: string): DecodedResourceEntry[];
}

export function createResourceResolver(resources: DecodedResourceEntry[]): ResourceResolverIndex {
  const byHex = new Map<string, DecodedResourceEntry[]>();
  const byTypeName = new Map<string, DecodedResourceEntry[]>();

  for (const r of resources) {
    const hexKey = r.resourceIdHex.toLowerCase();
    const hexList = byHex.get(hexKey);
    if (hexList) hexList.push(r);
    else byHex.set(hexKey, [r]);

    const nameKey = `@${r.type}/${r.name}`;
    const nameList = byTypeName.get(nameKey);
    if (nameList) nameList.push(r);
    else byTypeName.set(nameKey, [r]);
  }

  const resolve = (
    raw: string,
    profile: DevicePreviewProfile,
    visited = new Set<string>(),
  ): ResolvedResourceResult => {
    if (!raw) return { raw: '', value: '', source: 'DECODED_XML_LAYOUT' };

    const trimmed = raw.trim();
    if (!trimmed.startsWith('@') && !trimmed.startsWith('?')) {
      return { raw, value: trimmed, source: 'DECODED_XML_LAYOUT' };
    }

    // Handle @+id / @id declarations
    if (/^@\+?id\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
      return {
        raw,
        value: trimmed.replace(/^@\+?id\//, ''),
        source: 'DECODED_XML_LAYOUT',
        type: 'id',
        name: trimmed.replace(/^@\+?id\//, ''),
      };
    }

    // Handle theme attributes: ?attr/name, ?android:attr/name, or ?name
    if (trimmed.startsWith('?')) {
      const attrName = trimmed
        .replace(/^\?(?:android:)?(?:attr\/)?/, '')
        .trim();
      const table = profile.nightMode ? THEME_ATTR_DARK_FALLBACKS : THEME_ATTR_LIGHT_FALLBACKS;
      const fallback = table[attrName];
      if (fallback) {
        return {
          raw,
          value: fallback,
          source: 'SYNTHETIC_PLACEHOLDER',
          type: 'attr',
          name: attrName,
          unsupportedQualifiers: ['theme-attr-neutral-fallback'],
        };
      }
      return {
        raw,
        value: trimmed,
        source: 'UNSUPPORTED_OR_UNKNOWN',
        missing: true,
        type: 'attr',
        name: attrName,
      };
    }

    // Handle framework references like @android:color/white
    if (trimmed.startsWith('@android:')) {
      const inner = trimmed.slice('@android:'.length);
      const [fwType, fwName] = inner.split('/');
      if (fwType === 'color' && fwName && FRAMEWORK_COLOR_FALLBACKS[fwName]) {
        return {
          raw,
          value: FRAMEWORK_COLOR_FALLBACKS[fwName],
          source: 'RESOURCE_TABLE',
          type: fwType,
          name: fwName,
        };
      }
      return {
        raw,
        value: inner,
        source: 'RESOURCE_TABLE',
        type: fwType,
        name: fwName,
      };
    }

    // Cycle & depth guard for alias chains
    if (visited.has(trimmed) || visited.size >= 10) {
      return {
        raw,
        value: `[cycle: ${trimmed}]`,
        source: 'UNSUPPORTED_OR_UNKNOWN',
        missing: true,
        cycleDetected: true,
      };
    }
    const nextVisited = new Set(visited);
    nextVisited.add(trimmed);

    const hexMatch = /^@(0x[0-9a-fA-F]{8})$/.exec(trimmed);
    const nameMatch = /^@([a-z]+)\/([A-Za-z0-9_.-]+)$/.exec(trimmed);

    let candidates: DecodedResourceEntry[] = [];
    if (hexMatch) {
      candidates = byHex.get(hexMatch[1].toLowerCase()) ?? [];
    } else if (nameMatch && SUPPORTED_TYPES.has(nameMatch[1])) {
      candidates = byTypeName.get(`@${nameMatch[1]}/${nameMatch[2]}`) ?? [];
    }

    if (candidates.length === 0) {
      return {
        raw,
        value: trimmed,
        source: 'UNSUPPORTED_OR_UNKNOWN',
        missing: true,
      };
    }

    const pick = selectBestQualifiedEntry(candidates, profile);
    const selected = pick.selected;

    // Follow resource alias chains (@color/a -> @color/b or ?attr/...)
    if (selected.value.startsWith('@') || selected.value.startsWith('?')) {
      // Avoid breaking on self-referential unresolved placeholder like "@0x7f010000 (unresolved)"
      if (!selected.value.includes('(unresolved)')) {
        const chained = resolve(selected.value, profile, nextVisited);
        return {
          ...chained,
          raw,
          selectedQualifier: selected.qualifier,
          rejectedQualifiers: pick.rejectedQualifiers,
          unsupportedQualifiers: Array.from(
            new Set([...(chained.unsupportedQualifiers ?? []), ...pick.unsupportedQualifiers]),
          ),
          resourceIdHex: selected.resourceIdHex,
          type: selected.type,
          name: selected.name,
        };
      }
    }

    return {
      raw,
      value: selected.value,
      source: selected.isFilePath ? 'DECODED_RESOURCE_FILE' : 'RESOURCE_TABLE',
      selectedQualifier: selected.qualifier,
      rejectedQualifiers: pick.rejectedQualifiers,
      unsupportedQualifiers: pick.unsupportedQualifiers,
      resourceIdHex: selected.resourceIdHex,
      type: selected.type,
      name: selected.name,
    };
  };

  return {
    byHex,
    byTypeName,
    totalEntries: resources.length,
    resolve,
    lookupByTypeName: (type: string, name: string) => byTypeName.get(`@${type}/${name}`) ?? [],
  };
}

/**
 * Resolves simple Material/AppCompat style inheritance chains from decoded
 * XML style documents with cycle protection.
 */
export function resolveStyleChain(
  styleName: string,
  stylesByName: Map<string, { parent?: string; items: Record<string, string> }>,
): {
  attributes: Record<string, string>;
  inheritanceChain: string[];
  cycleDetected: boolean;
} {
  const chain: string[] = [];
  const visited = new Set<string>();
  let current: string | undefined = styleName.replace(/^@style\//, '');
  let cycleDetected = false;

  while (current && chain.length < 12) {
    if (visited.has(current)) {
      cycleDetected = true;
      break;
    }
    visited.add(current);
    chain.push(current);
    const def = stylesByName.get(current);
    if (!def) break;
    current = def.parent ? def.parent.replace(/^@style\//, '') : undefined;
  }

  // Apply from root parent down to child so child overrides parent
  const merged: Record<string, string> = {};
  for (let i = chain.length - 1; i >= 0; i--) {
    const def = stylesByName.get(chain[i]);
    if (!def) continue;
    for (const [k, v] of Object.entries(def.items)) {
      merged[k] = v;
    }
  }

  return { attributes: merged, inheritanceChain: chain, cycleDetected };
}

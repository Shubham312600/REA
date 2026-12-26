import type { DecodedResourceEntry, SafeDrawablePreview } from '../../core/models';

export const RASTER_MAX_WIDTH = 4096;
export const RASTER_MAX_HEIGHT = 4096;
export const RASTER_MAX_BYTES = 4 * 1024 * 1024;
const VECTOR_MAX_PATHS = 64;
const VECTOR_MAX_PATH_LEN = 4096;

export interface DrawableParseOptions {
  resolveColor?: (ref: string) => string | undefined;
}

/**
 * Normalizes Android `#AARRGGBB` / `#RRGGBB` / `#ARGB` / `#RGB` literals into CSS-safe color strings.
 */
function normalizeAndroidColor(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{8}$/i.test(trimmed)) {
    const a = trimmed.slice(1, 3);
    const rgb = trimmed.slice(3);
    return `#${rgb}${a}`;
  }
  return undefined;
}

/**
 * Builds a lookup map of `@color/<name>` and `<name>` → CSS hex color from decoded resources.arsc entries.
 */
export function buildResourceColorMap(resources: DecodedResourceEntry[]): Map<string, string> {
  const map = new Map<string, string>();
  const pendingRefs: Array<{ key: string; target: string }> = [];

  for (const res of resources) {
    if (res.type !== 'color') continue;
    const key = `@color/${res.name}`;
    const isDefault = !res.qualifier || res.qualifier === 'default';
    if (!isDefault && map.has(key)) continue;

    const hex = normalizeAndroidColor(res.value);
    if (hex) {
      map.set(key, hex);
      if (!map.has(res.name) || isDefault) map.set(res.name, hex);
    } else if (res.value.startsWith('@color/')) {
      pendingRefs.push({ key, target: res.value });
    }
  }

  // One-pass alias resolution (handles simple @color/a -> @color/b chains safely without cycles)
  for (const { key, target } of pendingRefs) {
    if (map.has(key)) continue;
    const resolved = map.get(target);
    if (resolved) map.set(key, resolved);
  }

  return map;
}

function resolveColorToken(raw: string | undefined, resolveColor?: (ref: string) => string | undefined): string | undefined {
  if (!raw) return undefined;
  const direct = normalizeAndroidColor(raw);
  if (direct) return direct;
  if (resolveColor) {
    const mapped = resolveColor(raw.trim());
    if (mapped) return mapped;
  }
  return raw;
}

export interface RasterValidationResult {
  allowed: boolean;
  format: 'PNG' | 'JPEG' | 'WEBP' | 'UNKNOWN';
  isNinePatch: boolean;
  width?: number;
  height?: number;
  reason?: string;
}

/**
 * Validates raster drawable bytes using magic headers and safe pixel/size bounds
 * without decoding full image bitmaps in memory.
 */
export function validateRasterDrawableBounds(
  archivePath: string,
  bytes: Uint8Array,
): RasterValidationResult {
  const isNinePatch = /\.9\.png$/i.test(archivePath);
  if (bytes.byteLength === 0) {
    return { allowed: false, format: 'UNKNOWN', isNinePatch, reason: 'Empty drawable payload.' };
  }
  if (bytes.byteLength > RASTER_MAX_BYTES) {
    return {
      allowed: false,
      format: 'UNKNOWN',
      isNinePatch,
      reason: `Image exceeds ${RASTER_MAX_BYTES} byte preview limit.`,
    };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR width/height at offsets 16..24
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width === 0 || height === 0 || width > RASTER_MAX_WIDTH || height > RASTER_MAX_HEIGHT) {
      return {
        allowed: false,
        format: 'PNG',
        isNinePatch,
        width,
        height,
        reason: `PNG dimensions ${width}×${height} exceed ${RASTER_MAX_WIDTH}×${RASTER_MAX_HEIGHT} safety cap.`,
      };
    }
    return {
      allowed: true,
      format: 'PNG',
      isNinePatch,
      width,
      height,
      reason: isNinePatch ? 'Nine-patch stretch markers approximated in static preview.' : undefined,
    };
  }

  // JPEG: FF D8 FF
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { allowed: true, format: 'JPEG', isNinePatch: false };
  }

  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { allowed: true, format: 'WEBP', isNinePatch: false };
  }

  return {
    allowed: false,
    format: 'UNKNOWN',
    isNinePatch,
    reason: 'Unsupported or unrecognized raster magic signature.',
  };
}

function readAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${escaped}\\s*=\\s*"([^"]*)"`).exec(attrs);
  return m?.[1];
}

function parseNumericDp(raw?: string): number | undefined {
  if (!raw) return undefined;
  const m = /^(-?\d+(?:\.\d+)?)\s*(?:dp|dip|px|sp)?$/i.exec(raw.trim());
  return m ? Number(m[1]) : undefined;
}

/**
 * Parses a safe, static subset of Android drawable XML (`<shape>`, `<vector>`,
 * `<layer-list>`, `<selector>`, `<adaptive-icon>`) without executing markup or SVG scripts.
 * Accepts an optional `resolveColor` hook to resolve `@color/...` references from resources.arsc.
 */
export function parseSafeDrawableXml(
  rawXml: string,
  options?: DrawableParseOptions,
): SafeDrawablePreview | null {
  if (!rawXml || rawXml.length > 256 * 1024) return null;
  if (/<!DOCTYPE|<!ENTITY|<script/i.test(rawXml)) return null;

  const rootMatch = /<\s*(shape|vector|layer-list|selector|adaptive-icon)\b([^>]*)>/i.exec(rawXml);
  if (!rootMatch) return null;
  const rootTag = rootMatch[1].toLowerCase();
  const rootAttrs = rootMatch[2] ?? '';
  const resolveColor = options?.resolveColor;

  if (rootTag === 'shape') {
    const preview: SafeDrawablePreview = { kind: 'SHAPE' };
    const solidMatch = /<\s*solid\b([^>]*)\/?>/i.exec(rawXml);
    if (solidMatch) preview.solidColor = resolveColorToken(readAttr(solidMatch[1], 'android:color'), resolveColor);

    const gradMatch = /<\s*gradient\b([^>]*)\/?>/i.exec(rawXml);
    if (gradMatch) {
      const colors = [
        resolveColorToken(readAttr(gradMatch[1], 'android:startColor'), resolveColor),
        resolveColorToken(readAttr(gradMatch[1], 'android:centerColor'), resolveColor),
        resolveColorToken(readAttr(gradMatch[1], 'android:endColor'), resolveColor),
      ].filter((c): c is string => Boolean(c));
      if (colors.length > 0) preview.gradientColors = colors;
      const angle = parseNumericDp(readAttr(gradMatch[1], 'android:angle'));
      if (angle !== undefined) preview.gradientAngle = angle;
    }

    const strokeMatch = /<\s*stroke\b([^>]*)\/?>/i.exec(rawXml);
    if (strokeMatch) {
      preview.strokeColor = resolveColorToken(readAttr(strokeMatch[1], 'android:color'), resolveColor);
      preview.strokeWidthDp = parseNumericDp(readAttr(strokeMatch[1], 'android:width'));
    }

    const cornersMatch = /<\s*corners\b([^>]*)\/?>/i.exec(rawXml);
    if (cornersMatch) {
      const cAttrs = cornersMatch[1];
      preview.cornerRadiusDp = parseNumericDp(readAttr(cAttrs, 'android:radius'));
      const topLeft = parseNumericDp(readAttr(cAttrs, 'android:topLeftRadius'));
      const topRight = parseNumericDp(readAttr(cAttrs, 'android:topRightRadius'));
      const bottomRight = parseNumericDp(readAttr(cAttrs, 'android:bottomRightRadius'));
      const bottomLeft = parseNumericDp(readAttr(cAttrs, 'android:bottomLeftRadius'));
      if (
        topLeft !== undefined ||
        topRight !== undefined ||
        bottomRight !== undefined ||
        bottomLeft !== undefined
      ) {
        preview.cornerRadiiDp = {
          topLeft: topLeft ?? preview.cornerRadiusDp,
          topRight: topRight ?? preview.cornerRadiusDp,
          bottomRight: bottomRight ?? preview.cornerRadiusDp,
          bottomLeft: bottomLeft ?? preview.cornerRadiusDp,
        };
      }
    }

    const paddingMatch = /<\s*padding\b([^>]*)\/?>/i.exec(rawXml);
    if (paddingMatch) {
      preview.paddingDp = parseNumericDp(
        readAttr(paddingMatch[1], 'android:left') ?? readAttr(paddingMatch[1], 'android:top'),
      );
    }
    return preview;
  }

  if (rootTag === 'vector') {
    const viewportWidth = parseNumericDp(readAttr(rootAttrs, 'android:viewportWidth')) ?? 24;
    const viewportHeight = parseNumericDp(readAttr(rootAttrs, 'android:viewportHeight')) ?? 24;
    const vectorPaths: NonNullable<SafeDrawablePreview['vectorPaths']> = [];
    const pathRe = /<\s*path\b([^>]*)\/?>/gi;
    let m: RegExpExecArray | null;
    while ((m = pathRe.exec(rawXml)) !== null && vectorPaths.length < VECTOR_MAX_PATHS) {
      const attrs = m[1] ?? '';
      const d = readAttr(attrs, 'android:pathData');
      // Only allow safe SVG path command characters
      if (!d || d.length > VECTOR_MAX_PATH_LEN || !/^[MmLlHhVvCcSsQqTtAaZz0-9.,eE+\-\s]+$/.test(d)) {
        continue;
      }
      vectorPaths.push({
        d,
        fillColor: resolveColorToken(readAttr(attrs, 'android:fillColor'), resolveColor),
        strokeColor: resolveColorToken(readAttr(attrs, 'android:strokeColor'), resolveColor),
        strokeWidth: parseNumericDp(readAttr(attrs, 'android:strokeWidth')),
      });
    }
    return {
      kind: 'VECTOR',
      viewportWidth: Math.min(Math.max(viewportWidth, 1), 1024),
      viewportHeight: Math.min(Math.max(viewportHeight, 1), 1024),
      vectorPaths,
      note: vectorPaths.length === 0 ? 'No safe vector path data extracted.' : undefined,
    };
  }

  if (rootTag === 'layer-list') {
    const itemRe = /<\s*item\b([^>]*)\/?>/gi;
    const layerDrawables: string[] = [];
    let itemCount = 0;
    let m: RegExpExecArray | null;
    while ((m = itemRe.exec(rawXml)) !== null) {
      itemCount++;
      const dRef = readAttr(m[1] ?? '', 'android:drawable');
      if (dRef && layerDrawables.length < 16) {
        layerDrawables.push(resolveColorToken(dRef, resolveColor) ?? dRef);
      }
    }
    const firstColor = layerDrawables.find((d) => d.startsWith('#'));
    return {
      kind: 'LAYER_LIST',
      layerCount: itemCount,
      layerDrawables: layerDrawables.length > 0 ? layerDrawables : undefined,
      solidColor: firstColor,
      note: `Layer-list with ${itemCount} static layer(s).`,
    };
  }

  if (rootTag === 'selector') {
    const itemCount = (rawXml.match(/<\s*item\b/gi) ?? []).length;
    const defaultItem = /<\s*item\b(?![^>]*state_pressed="true")(?![^>]*state_enabled="false")([^>]*)\/?>/i.exec(rawXml);
    const drawableRef = defaultItem ? readAttr(defaultItem[1], 'android:drawable') : undefined;
    const resolvedColor = drawableRef ? resolveColorToken(drawableRef, resolveColor) : undefined;
    return {
      kind: 'SELECTOR',
      stateCount: itemCount,
      solidColor: resolvedColor && resolvedColor.startsWith('#') ? resolvedColor : undefined,
      note: `State selector (${itemCount} states); showing default static state.`,
    };
  }

  if (rootTag === 'adaptive-icon') {
    const bgMatch = /<\s*background\b([^>]*)\/?>/i.exec(rawXml);
    const fgMatch = /<\s*foreground\b([^>]*)\/?>/i.exec(rawXml);
    const bgRef = bgMatch ? readAttr(bgMatch[1], 'android:drawable') : undefined;
    const fgRef = fgMatch ? readAttr(fgMatch[1], 'android:drawable') : undefined;
    return {
      kind: 'ADAPTIVE_ICON',
      backgroundRef: resolveColorToken(bgRef, resolveColor) ?? bgRef,
      foregroundRef: resolveColorToken(fgRef, resolveColor) ?? fgRef,
      note: 'Adaptive icon layers shown without OEM launcher mask parity.',
    };
  }

  return null;
}

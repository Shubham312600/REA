import type { SafeDrawablePreview } from '../../core/models';

export const RASTER_MAX_WIDTH = 4096;
export const RASTER_MAX_HEIGHT = 4096;
export const RASTER_MAX_BYTES = 4 * 1024 * 1024;
const VECTOR_MAX_PATHS = 64;
const VECTOR_MAX_PATH_LEN = 4096;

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
 */
export function parseSafeDrawableXml(rawXml: string): SafeDrawablePreview | null {
  if (!rawXml || rawXml.length > 256 * 1024) return null;
  if (/<!DOCTYPE|<!ENTITY|<script/i.test(rawXml)) return null;

  const rootMatch = /<\s*(shape|vector|layer-list|selector|adaptive-icon)\b([^>]*)>/i.exec(rawXml);
  if (!rootMatch) return null;
  const rootTag = rootMatch[1].toLowerCase();
  const rootAttrs = rootMatch[2] ?? '';

  if (rootTag === 'shape') {
    const preview: SafeDrawablePreview = { kind: 'SHAPE' };
    const solidMatch = /<\s*solid\b([^>]*)\/?>/i.exec(rawXml);
    if (solidMatch) preview.solidColor = readAttr(solidMatch[1], 'android:color');

    const gradMatch = /<\s*gradient\b([^>]*)\/?>/i.exec(rawXml);
    if (gradMatch) {
      const colors = [
        readAttr(gradMatch[1], 'android:startColor'),
        readAttr(gradMatch[1], 'android:centerColor'),
        readAttr(gradMatch[1], 'android:endColor'),
      ].filter((c): c is string => Boolean(c));
      if (colors.length > 0) preview.gradientColors = colors;
      const angle = parseNumericDp(readAttr(gradMatch[1], 'android:angle'));
      if (angle !== undefined) preview.gradientAngle = angle;
    }

    const strokeMatch = /<\s*stroke\b([^>]*)\/?>/i.exec(rawXml);
    if (strokeMatch) {
      preview.strokeColor = readAttr(strokeMatch[1], 'android:color');
      preview.strokeWidthDp = parseNumericDp(readAttr(strokeMatch[1], 'android:width'));
    }

    const cornersMatch = /<\s*corners\b([^>]*)\/?>/i.exec(rawXml);
    if (cornersMatch) {
      preview.cornerRadiusDp = parseNumericDp(readAttr(cornersMatch[1], 'android:radius'));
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
        fillColor: readAttr(attrs, 'android:fillColor'),
        strokeColor: readAttr(attrs, 'android:strokeColor'),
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
    const itemCount = (rawXml.match(/<\s*item\b/gi) ?? []).length;
    return {
      kind: 'LAYER_LIST',
      layerCount: itemCount,
      note: `Layer-list with ${itemCount} static layer(s).`,
    };
  }

  if (rootTag === 'selector') {
    const itemCount = (rawXml.match(/<\s*item\b/gi) ?? []).length;
    const defaultItem = /<\s*item\b(?![^>]*state_pressed="true")(?![^>]*state_enabled="false")([^>]*)\/?>/i.exec(rawXml);
    const drawableRef = defaultItem ? readAttr(defaultItem[1], 'android:drawable') : undefined;
    return {
      kind: 'SELECTOR',
      stateCount: itemCount,
      solidColor: drawableRef && drawableRef.startsWith('#') ? drawableRef : undefined,
      note: `State selector (${itemCount} states); showing default static state.`,
    };
  }

  if (rootTag === 'adaptive-icon') {
    const bgMatch = /<\s*background\b([^>]*)\/?>/i.exec(rawXml);
    const fgMatch = /<\s*foreground\b([^>]*)\/?>/i.exec(rawXml);
    return {
      kind: 'ADAPTIVE_ICON',
      backgroundRef: bgMatch ? readAttr(bgMatch[1], 'android:drawable') : undefined,
      foregroundRef: fgMatch ? readAttr(fgMatch[1], 'android:drawable') : undefined,
      note: 'Adaptive icon layers shown without OEM launcher mask parity.',
    };
  }

  return null;
}

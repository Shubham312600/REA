import type {
  CompiledLayoutResult,
  DevicePreviewProfile,
  DiscoveredPreviewScreen,
  PreviewIrNode,
} from '../core/models';

export const RECONSTRUCTED_WATERMARK_TEXT =
  'Reconstructed preview — static estimate, not the original app running';

function escapeSvgText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeLabel(value: string, maxLen = 64): string {
  const cleaned = value.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

interface LayoutBox {
  node: PreviewIrNode;
  x: number;
  y: number;
  w: number;
  h: number;
}

function estimateNodeHeight(node: PreviewIrNode): number {
  const simpleTag = node.tag.includes('.') ? node.tag.slice(node.tag.lastIndexOf('.') + 1) : node.tag;
  if (node.isUnsupported) return 32;
  if (simpleTag.includes('Image')) return 56;
  if (simpleTag.includes('Button')) return 34;
  if (simpleTag.includes('EditText')) return 34;
  if (simpleTag.includes('TextView')) return 24;
  if (node.children.length === 0) return 28;
  const isRow = node.resolvedProps.orientation === 'horizontal';
  if (isRow) {
    let maxChild = 28;
    for (const c of node.children) {
      maxChild = Math.max(maxChild, estimateNodeHeight(c));
    }
    return maxChild + 16;
  }
  let total = 16;
  for (let i = 0; i < node.children.length; i++) {
    total += estimateNodeHeight(node.children[i]);
    if (i > 0) total += 6;
  }
  return total;
}

function flattenLayout(node: PreviewIrNode, x: number, y: number, w: number, out: LayoutBox[]): number {
  const h = estimateNodeHeight(node);
  out.push({ node, x, y, w, h });
  if (node.children.length === 0 || node.isUnsupported) return h;

  const pad = 8;
  const innerX = x + pad;
  const innerY = y + pad;
  const innerW = Math.max(24, w - pad * 2);
  const isRow = node.resolvedProps.orientation === 'horizontal';

  if (isRow) {
    const gap = 6;
    const childW = Math.max(20, (innerW - gap * Math.max(0, node.children.length - 1)) / node.children.length);
    for (let i = 0; i < node.children.length; i++) {
      flattenLayout(node.children[i], innerX + i * (childW + gap), innerY, childW, out);
    }
  } else {
    let curY = innerY;
    for (const child of node.children) {
      const ch = flattenLayout(child, innerX, curY, innerW, out);
      curY += ch + 6;
    }
  }
  return h;
}

/**
 * Generates a self-contained, inert SVG snapshot of the reconstructed UI blueprint
 * stamped with a mandatory visible "Reconstructed preview" watermark.
 * Never embeds scripts, event handlers, or external URLs.
 */
export function renderPreviewIrToSvg(
  screen: DiscoveredPreviewScreen,
  compiled: CompiledLayoutResult,
  profile: DevicePreviewProfile,
  options?: {
    projectName?: string;
    workingRevision?: number | null;
    timestampIso?: string;
    showBounds?: boolean;
  },
): string {
  const width = Math.max(320, Math.min(profile.effectiveWidthDp, 480)) + 48;
  const frameX = 24;
  const frameW = width - 48;
  const headerH = 64;
  const frameTop = headerH;
  const innerTop = frameTop + 36;
  const innerPad = 12;

  const boxes: LayoutBox[] = [];
  const rootHeight = compiled.root
    ? flattenLayout(compiled.root, frameX + innerPad, innerTop, frameW - innerPad * 2, boxes)
    : 80;

  const frameH = Math.max(180, rootHeight + 52);
  const footerH = 54;
  const height = frameTop + frameH + footerH;
  const timestamp = options?.timestampIso ?? new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z';
  const showBounds = options?.showBounds ?? true;

  const titleText = escapeSvgText(sanitizeLabel(screen.title, 48));
  const subtitleText = escapeSvgText(
    sanitizeLabel(
      `${options?.projectName ? `${options.projectName} • ` : ''}${screen.layoutPath} • ${profile.effectiveWidthDp}x${profile.effectiveHeightDp}dp (${profile.densityBucket})`,
      88,
    ),
  );
  const revTag = options?.workingRevision ? ` • Working Copy Rev #${options.workingRevision}` : '';
  const watermarkText = escapeSvgText(RECONSTRUCTED_WATERMARK_TEXT);

  const nodeSvgs: string[] = [];
  const maxNodes = Math.min(boxes.length, 300);
  for (let i = 0; i < maxNodes; i++) {
    const { node, x, y, w, h } = boxes[i];
    const simpleTag = node.tag.includes('.') ? node.tag.slice(node.tag.lastIndexOf('.') + 1) : node.tag;
    const tx = Math.round(x);
    const ty = Math.round(y);
    const tw = Math.round(w);
    const th = Math.round(h);

    if (node.isUnsupported) {
      nodeSvgs.push(
        `<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="6" fill="#3a2f15" stroke="#eab308" stroke-dasharray="4 3" stroke-width="1"/>`,
        `<text x="${tx + 8}" y="${ty + 20}" font-family="ui-monospace,monospace" font-size="10" fill="#fde047">[UNSUPPORTED] ${escapeSvgText(sanitizeLabel(simpleTag, 32))}</text>`,
      );
    } else if (simpleTag.includes('Button')) {
      const label = escapeSvgText(sanitizeLabel(node.resolvedProps.text ?? simpleTag, 36));
      nodeSvgs.push(
        `<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="8" fill="#6366f1"/>`,
        `<text x="${tx + tw / 2}" y="${ty + 21}" text-anchor="middle" font-family="system-ui,sans-serif" font-size="11" font-weight="600" fill="#ffffff">${label}</text>`,
      );
    } else if (simpleTag.includes('TextView')) {
      const label = escapeSvgText(sanitizeLabel(node.resolvedProps.text ?? node.resolvedProps.hint ?? 'TextView', 44));
      const stroke = showBounds ? ' stroke="#475569" stroke-width="0.75"' : '';
      nodeSvgs.push(
        `<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="4" fill="transparent"${stroke}/>`,
        `<text x="${tx + 6}" y="${ty + 16}" font-family="system-ui,sans-serif" font-size="11" fill="#f1f5f9">${label}</text>`,
      );
    } else if (simpleTag.includes('EditText')) {
      const label = escapeSvgText(sanitizeLabel(node.resolvedProps.hint ?? node.resolvedProps.text ?? 'Input field', 40));
      nodeSvgs.push(
        `<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="6" fill="#1e293b" stroke="#64748b" stroke-width="1"/>`,
        `<text x="${tx + 8}" y="${ty + 21}" font-family="system-ui,sans-serif" font-size="11" fill="#94a3b8">${label}</text>`,
      );
    } else if (simpleTag.includes('Image')) {
      const label = escapeSvgText(sanitizeLabel(node.resolvedProps.src ? `Image: ${node.resolvedProps.src}` : 'ImageView', 40));
      nodeSvgs.push(
        `<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="8" fill="#1e293b" stroke="#475569" stroke-width="1"/>`,
        `<text x="${tx + tw / 2}" y="${ty + 32}" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="#94a3b8">${label}</text>`,
      );
    } else {
      const stroke = showBounds ? ' stroke="#334155" stroke-width="1"' : '';
      nodeSvgs.push(
        `<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" rx="8" fill="none"${stroke}/>`,
      );
      if (node.children.length === 0) {
        nodeSvgs.push(
          `<text x="${tx + 8}" y="${ty + 18}" font-family="ui-monospace,monospace" font-size="10" fill="#94a3b8">${escapeSvgText(sanitizeLabel(node.displayLabel, 40))}</text>`,
        );
      }
    }
  }

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Reconstructed preview watermarked export">`,
    `<rect width="${width}" height="${height}" fill="#0b1120"/>`,
    `<rect x="0" y="0" width="${width}" height="${headerH - 12}" fill="#172554"/>`,
    `<text x="20" y="24" font-family="ui-monospace,monospace" font-size="11" font-weight="700" fill="#93c5fd">RECONSTRUCTED PREVIEW${escapeSvgText(revTag)}</text>`,
    `<text x="20" y="41" font-family="ui-monospace,monospace" font-size="10" fill="#cbd5e1">${subtitleText}</text>`,
    `<rect x="${frameX}" y="${frameTop}" width="${frameW}" height="${frameH}" rx="16" fill="#0f172a" stroke="#475569" stroke-width="2"/>`,
    `<text x="${frameX + 14}" y="${frameTop + 22}" font-family="ui-monospace,monospace" font-size="10" fill="#94a3b8">${titleText}</text>`,
    `<text x="${frameX + frameW - 14}" y="${frameTop + 22}" text-anchor="end" font-family="ui-monospace,monospace" font-size="10" fill="#94a3b8">${compiled.nodeCount} nodes</text>`,
    `<line x1="${frameX + 12}" y1="${frameTop + 29}" x2="${frameX + frameW - 12}" y2="${frameTop + 29}" stroke="#334155" stroke-width="1"/>`,
    ...nodeSvgs,
    // Prominent diagonal watermark over frame
    `<g transform="translate(${width / 2}, ${frameTop + frameH / 2}) rotate(-24)" opacity="0.26" pointer-events="none">`,
    `<text x="0" y="0" text-anchor="middle" font-family="ui-monospace,monospace" font-size="22" font-weight="800" fill="#e2e8f0" letter-spacing="2">RECONSTRUCTED PREVIEW</text>`,
    `</g>`,
    // Persistent footer watermark bar
    `<rect x="0" y="${height - footerH}" width="${width}" height="${footerH}" fill="#0f172a"/>`,
    `<line x1="0" y1="${height - footerH}" x2="${width}" y2="${height - footerH}" stroke="#334155" stroke-width="1"/>`,
    `<text x="20" y="${height - 30}" font-family="ui-monospace,monospace" font-size="10" font-weight="700" fill="#fbbf24">${watermarkText}</text>`,
    `<text x="20" y="${height - 14}" font-family="ui-monospace,monospace" font-size="9" fill="#94a3b8">Exported ${escapeSvgText(timestamp)} • Evidence: STATIC_RECONSTRUCTION</text>`,
    `</svg>`,
  ].join('\n');
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Exports the watermarked reconstructed preview SVG as a PNG image via offscreen canvas,
 * falling back to downloading the inert watermarked SVG if canvas rasterization fails.
 */
export async function exportWatermarkedPreviewPng(
  svgString: string,
  baseFileName: string,
): Promise<'PNG' | 'SVG'> {
  const safeBase = baseFileName.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'reconstructed-preview';
  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return 'SVG';
  }

  return new Promise<'PNG' | 'SVG'>((resolve) => {
    const svgUrl = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = 2;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, img.width * scale);
        canvas.height = Math.max(1, img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(svgUrl);
          downloadBlob(svgBlob, `${safeBase}-reconstructed.svg`);
          resolve('SVG');
          return;
        }
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0);
        URL.revokeObjectURL(svgUrl);
        canvas.toBlob((pngBlob) => {
          if (pngBlob) {
            downloadBlob(pngBlob, `${safeBase}-reconstructed.png`);
            resolve('PNG');
          } else {
            downloadBlob(svgBlob, `${safeBase}-reconstructed.svg`);
            resolve('SVG');
          }
        }, 'image/png');
      } catch {
        URL.revokeObjectURL(svgUrl);
        downloadBlob(svgBlob, `${safeBase}-reconstructed.svg`);
        resolve('SVG');
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(svgUrl);
      downloadBlob(svgBlob, `${safeBase}-reconstructed.svg`);
      resolve('SVG');
    };
    img.src = svgUrl;
  });
}

import type { DecodedManifestOverview, ManifestComponentRecord } from '../core/models';
import { sha256Hex } from '../core/security';

const RES_NULL_TYPE = 0x0000;
const RES_STRING_POOL_TYPE = 0x0001;
const RES_XML_TYPE = 0x0003;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;
const RES_XML_START_NAMESPACE_TYPE = 0x0100;
const RES_XML_END_NAMESPACE_TYPE = 0x0101;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_END_ELEMENT_TYPE = 0x0103;
const RES_XML_CDATA_TYPE = 0x0104;

const TYPE_NULL = 0x00;
const TYPE_REFERENCE = 0x01;
const TYPE_ATTRIBUTE = 0x02;
const TYPE_STRING = 0x03;
const TYPE_FLOAT = 0x04;
const TYPE_DIMENSION = 0x05;
const TYPE_FRACTION = 0x06;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const TYPE_INT_BOOLEAN = 0x12;
const TYPE_FIRST_COLOR_INT = 0x1c;
const TYPE_LAST_COLOR_INT = 0x1f;

const DIM_UNITS = ['px', 'dp', 'sp', 'pt', 'in', 'mm'];
const FRAC_UNITS = ['%', '%p'];

const textDecoderUtf8 = new TextDecoder('utf-8', { fatal: false });
const textDecoderUtf16 = new TextDecoder('utf-16le', { fatal: false });

export function isBinaryXml(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint16(0, true) === RES_XML_TYPE;
}

export function decodeStringPool(
  bytes: Uint8Array,
  offset: number,
): { strings: string[]; nextOffset: number; warnings: string[] } {
  const warnings: string[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (offset < 0 || offset + 28 > bytes.byteLength) {
    warnings.push(`STRING_POOL_TRUNCATED: header exceeds buffer at offset 0x${Math.max(0, offset).toString(16)}.`);
    return { strings: [], nextOffset: bytes.byteLength, warnings };
  }
  const chunkType = view.getUint16(offset, true);
  if (chunkType !== RES_STRING_POOL_TYPE) {
    warnings.push(`STRING_POOL_TYPE_MISMATCH: expected 0x0001 at 0x${offset.toString(16)}, got 0x${chunkType.toString(16).padStart(4, '0')}.`);
    return { strings: [], nextOffset: offset, warnings };
  }
  const headerSize = view.getUint16(offset + 2, true);
  const chunkSize = view.getUint32(offset + 4, true);
  if (headerSize < 28) {
    warnings.push(`STRING_POOL_HEADER_SIZE: invalid headerSize (${headerSize}) at offset 0x${offset.toString(16)}.`);
  }
  const chunkEnd = chunkSize >= 8 && offset + chunkSize <= bytes.byteLength
    ? offset + chunkSize
    : bytes.byteLength;
  if (chunkSize < 28 || offset + chunkSize > bytes.byteLength) {
    warnings.push(`STRING_POOL_BOUNDS: chunkSize (${chunkSize}) invalid or truncated at offset 0x${offset.toString(16)}.`);
  }

  const stringCount = view.getUint32(offset + 8, true);
  const flags = view.getUint32(offset + 16, true);
  const stringsStart = view.getUint32(offset + 20, true);
  const isUtf8 = (flags & (1 << 8)) !== 0;

  const strings: string[] = [];
  const offsetsBase = offset + Math.max(28, headerSize);
  const dataBase = offset + stringsStart;
  const maxStrings = Math.min(stringCount, 200_000);
  if (stringCount > 200_000) {
    warnings.push(`STRING_POOL_CAPPED: capped ${stringCount} strings to 200000 for safety.`);
  }
  if (stringCount > 0 && (stringsStart < 28 || dataBase > chunkEnd)) {
    warnings.push(`STRING_POOL_START_INVALID: stringsStart (0x${stringsStart.toString(16)}) out of chunk bounds at 0x${offset.toString(16)}.`);
    return { strings: [], nextOffset: offset + Math.max(8, Math.min(chunkSize, bytes.byteLength - offset)), warnings };
  }
  if (stringCount > 0 && offsetsBase + maxStrings * 4 > chunkEnd) {
    warnings.push(`STRING_POOL_OFFSETS_TRUNCATED: string offset table exceeds chunk bounds at 0x${offset.toString(16)}.`);
  }

  let truncatedEntries = 0;
  for (let i = 0; i < maxStrings; i++) {
    const offPos = offsetsBase + i * 4;
    if (offPos + 4 > chunkEnd) {
      truncatedEntries++;
      break;
    }
    const strRel = view.getUint32(offPos, true);
    let pos = dataBase + strRel;
    if (pos < dataBase || pos >= chunkEnd) {
      truncatedEntries++;
      strings.push('');
      continue;
    }

    if (isUtf8) {
      // UTF-16 length (1 or 2 bytes)
      let len16 = bytes[pos++];
      if ((len16 & 0x80) !== 0) {
        if (pos >= chunkEnd) {
          truncatedEntries++;
          strings.push('');
          continue;
        }
        pos++;
      }
      // UTF-8 byte length (1 or 2 bytes)
      if (pos >= chunkEnd) {
        truncatedEntries++;
        strings.push('');
        continue;
      }
      let byteLen = bytes[pos++];
      if ((byteLen & 0x80) !== 0) {
        if (pos >= chunkEnd) {
          truncatedEntries++;
          strings.push('');
          continue;
        }
        byteLen = ((byteLen & 0x7f) << 8) | bytes[pos++];
      }
      if (pos + byteLen > chunkEnd) truncatedEntries++;
      const end = Math.min(pos + byteLen, chunkEnd);
      strings.push(textDecoderUtf8.decode(bytes.subarray(pos, end)));
    } else {
      if (pos + 2 > chunkEnd) {
        truncatedEntries++;
        strings.push('');
        continue;
      }
      let charLen = view.getUint16(pos, true);
      pos += 2;
      if ((charLen & 0x8000) !== 0) {
        if (pos + 2 > chunkEnd) {
          truncatedEntries++;
          strings.push('');
          continue;
        }
        charLen = ((charLen & 0x7fff) << 16) | view.getUint16(pos, true);
        pos += 2;
      }
      if (pos + charLen * 2 > chunkEnd) truncatedEntries++;
      const end = Math.min(pos + charLen * 2, chunkEnd);
      strings.push(textDecoderUtf16.decode(bytes.subarray(pos, end)));
    }
  }

  if (truncatedEntries > 0) {
    warnings.push(`STRING_POOL_ENTRY_BOUNDS: ${truncatedEntries} string entr${truncatedEntries === 1 ? 'y' : 'ies'} out of bounds or truncated at 0x${offset.toString(16)}.`);
  }

  const safeNext = offset + Math.max(8, Math.min(chunkSize, bytes.byteLength - offset));
  return { strings, nextOffset: safeNext, warnings };
}

function decodeComplex(raw: number): number {
  const mantissa = (raw >> 8) & 0xffffff;
  const signedMantissa = mantissa >= 0x800000 ? mantissa - 0x1000000 : mantissa;
  const radix = (raw >> 4) & 0x3;
  const scales = [1, 1 / (1 << 7), 1 / (1 << 15), 1 / (1 << 23)];
  return signedMantissa * scales[radix];
}

function formatTypedValue(
  type: number,
  data: number,
  rawStrIdx: number,
  strings: string[],
  resIdLookup?: Map<number, string>,
): string {
  if (rawStrIdx >= 0 && rawStrIdx < strings.length && type === TYPE_STRING) {
    return strings[rawStrIdx];
  }
  switch (type) {
    case TYPE_NULL:
      return data === 1 ? '@empty' : '@null';
    case TYPE_STRING:
      return strings[data] ?? '';
    case TYPE_REFERENCE: {
      if (data === 0) return '@null';
      const named = resIdLookup?.get(data);
      return named ?? `@0x${data.toString(16).padStart(8, '0')}`;
    }
    case TYPE_ATTRIBUTE:
      return `?0x${data.toString(16).padStart(8, '0')}`;
    case TYPE_FLOAT: {
      const buf = new ArrayBuffer(4);
      const dv = new DataView(buf);
      dv.setUint32(0, data, true);
      return dv.getFloat32(0, true).toFixed(2);
    }
    case TYPE_DIMENSION: {
      const val = decodeComplex(data);
      const unit = DIM_UNITS[data & 0xf] ?? 'px';
      return `${Number.isInteger(val) ? val : val.toFixed(1)}${unit}`;
    }
    case TYPE_FRACTION: {
      const val = decodeComplex(data) * 100;
      const unit = FRAC_UNITS[data & 0xf] ?? '%';
      return `${val.toFixed(1)}${unit}`;
    }
    case TYPE_INT_DEC:
      return String(data | 0);
    case TYPE_INT_HEX:
      return `0x${(data >>> 0).toString(16)}`;
    case TYPE_INT_BOOLEAN:
      return data !== 0 ? 'true' : 'false';
    default:
      if (type >= TYPE_FIRST_COLOR_INT && type <= TYPE_LAST_COLOR_INT) {
        return `#${(data >>> 0).toString(16).padStart(8, '0').toUpperCase()}`;
      }
      if (rawStrIdx >= 0 && rawStrIdx < strings.length) return strings[rawStrIdx];
      return `0x${(data >>> 0).toString(16)}`;
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function decodeBinaryXmlToString(
  bytes: Uint8Array,
  resIdLookup?: Map<number, string>,
): { xml: string; isBinary: boolean; warnings: string[] } {
  const warnings: string[] = [];
  if (!isBinaryXml(bytes)) {
    const rawText = textDecoderUtf8.decode(bytes);
    return { xml: rawText, isBinary: false, warnings };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const declaredSize = view.getUint32(4, true);
  if (declaredSize > bytes.byteLength) {
    warnings.push(`XML_TRUNCATED_HEADER: declared size (${declaredSize}) exceeds buffer length (${bytes.byteLength}).`);
  }
  const totalSize = Math.min(declaredSize || bytes.byteLength, bytes.byteLength);
  const rootHeaderSize = view.getUint16(2, true);
  if (rootHeaderSize < 8 || rootHeaderSize > totalSize) {
    warnings.push(`XML_HEADER_SIZE_INVALID: root headerSize (${rootHeaderSize}) out of bounds.`);
    return { xml: '<?xml version="1.0" encoding="utf-8"?>', isBinary: true, warnings };
  }
  let pos = rootHeaderSize;
  let strings: string[] = [];
  const nsPrefixMap = new Map<string, string>();
  const pendingNs: { prefix: string; uri: string }[] = [];
  const lines: string[] = ['<?xml version="1.0" encoding="utf-8"?>'];
  const openTagStack: string[] = [];
  let indent = 0;
  let badStringIndexCount = 0;
  const unknownChunks = new Set<string>();

  const safeString = (idx: number, fallback: string): string => {
    if (idx < 0) return fallback;
    if (idx >= strings.length) {
      badStringIndexCount++;
      return fallback;
    }
    return strings[idx];
  };

  while (pos + 8 <= totalSize) {
    const chunkType = view.getUint16(pos, true);
    const headerSize = view.getUint16(pos + 2, true);
    const chunkSize = view.getUint32(pos + 4, true);
    if (chunkSize < 8 || headerSize < 8 || headerSize > chunkSize || pos + chunkSize > bytes.byteLength) {
      warnings.push(`XML_CHUNK_BOUNDS: Truncated XML chunk 0x${chunkType.toString(16).padStart(4, '0')} at offset 0x${pos.toString(16)}.`);
      break;
    }

    if (chunkType === RES_STRING_POOL_TYPE) {
      const pool = decodeStringPool(bytes, pos);
      strings = pool.strings;
      if (pool.warnings.length > 0) warnings.push(...pool.warnings);
    } else if (chunkType === RES_XML_START_NAMESPACE_TYPE && pos + 24 <= bytes.byteLength) {
      const prefixIdx = view.getInt32(pos + 16, true);
      const uriIdx = view.getInt32(pos + 20, true);
      const prefix = prefixIdx >= 0 ? safeString(prefixIdx, '') : '';
      const uri = uriIdx >= 0 ? safeString(uriIdx, '') : '';
      if (uri) {
        nsPrefixMap.set(uri, prefix);
        pendingNs.push({ prefix, uri });
      }
    } else if (chunkType === RES_XML_END_NAMESPACE_TYPE && pos + 24 <= bytes.byteLength) {
      const uriIdx = view.getInt32(pos + 20, true);
      const uri = uriIdx >= 0 ? safeString(uriIdx, '') : '';
      nsPrefixMap.delete(uri);
    } else if (chunkType === RES_XML_START_ELEMENT_TYPE && pos + 36 <= bytes.byteLength) {
      const nsIdx = view.getInt32(pos + 16, true);
      const nameIdx = view.getInt32(pos + 20, true);
      const attrStart = view.getUint16(pos + 24, true);
      const attrSize = view.getUint16(pos + 26, true);
      const attrCount = view.getUint16(pos + 28, true);

      const tagName = nameIdx >= 0 ? safeString(nameIdx, 'unknown') : 'unknown';
      const nsUri = nsIdx >= 0 ? safeString(nsIdx, '') : '';
      const nsPrefix = nsUri ? nsPrefixMap.get(nsUri) : undefined;
      const fullTag = nsPrefix ? `${nsPrefix}:${tagName}` : tagName;

      const attrs: string[] = [];
      if (indent === 0 && pendingNs.length > 0) {
        for (const ns of pendingNs) {
          attrs.push(ns.prefix ? `xmlns:${ns.prefix}="${escapeXml(ns.uri)}"` : `xmlns="${escapeXml(ns.uri)}"`);
        }
        pendingNs.length = 0;
      }

      const attrBase = pos + 16 + attrStart;
      if (attrCount > 0 && attrSize < 20) {
        warnings.push(`Invalid attribute entry size (${attrSize}) at offset 0x${pos.toString(16)}; skipping attributes.`);
      } else if (attrCount > 0 && attrBase > pos + chunkSize) {
        warnings.push(`XML_ATTR_OFFSET_INVALID: attrStart (0x${attrStart.toString(16)}) exceeds element chunk at 0x${pos.toString(16)}.`);
      } else {
        for (let i = 0; i < attrCount; i++) {
          const aPos = attrBase + i * attrSize;
          if (aPos + 20 > pos + chunkSize) {
            warnings.push(`XML_ATTR_TRUNCATED: attribute ${i} exceeds element chunk bounds at 0x${pos.toString(16)}.`);
            break;
          }
          const aNsIdx = view.getInt32(aPos, true);
          const aNameIdx = view.getInt32(aPos + 4, true);
          const aRawIdx = view.getInt32(aPos + 8, true);
          const aType = bytes[aPos + 15];
          const aData = view.getUint32(aPos + 16, true);

          const aName = aNameIdx >= 0 ? safeString(aNameIdx, `attr_${i}`) : `attr_${i}`;
          const aNsUri = aNsIdx >= 0 ? safeString(aNsIdx, '') : '';
          const aPrefix = aNsUri ? nsPrefixMap.get(aNsUri) || (aNsUri.includes('android') ? 'android' : '') : '';
          const fullAttr = aPrefix ? `${aPrefix}:${aName}` : aName;
          const val = formatTypedValue(aType, aData, aRawIdx, strings, resIdLookup);
          attrs.push(`${fullAttr}="${escapeXml(val)}"`);
        }
      }

      const pad = '  '.repeat(indent);
      if (attrs.length === 0) {
        lines.push(`${pad}<${fullTag}>`);
      } else if (attrs.length <= 2) {
        lines.push(`${pad}<${fullTag} ${attrs.join(' ')}>`);
      } else {
        lines.push(`${pad}<${fullTag}`);
        for (let i = 0; i < attrs.length; i++) {
          lines.push(`${pad}    ${attrs[i]}${i === attrs.length - 1 ? '>' : ''}`);
        }
      }
      openTagStack.push(fullTag);
      indent++;
    } else if (chunkType === RES_XML_END_ELEMENT_TYPE && pos + 24 <= bytes.byteLength) {
      indent = Math.max(0, indent - 1);
      const nsIdx = view.getInt32(pos + 16, true);
      const nameIdx = view.getInt32(pos + 20, true);
      const tagName = nameIdx >= 0 ? safeString(nameIdx, 'unknown') : 'unknown';
      const nsUri = nsIdx >= 0 ? safeString(nsIdx, '') : '';
      const nsPrefix = nsUri ? nsPrefixMap.get(nsUri) : undefined;
      const fullTag = nsPrefix ? `${nsPrefix}:${tagName}` : tagName;
      const expected = openTagStack.pop();
      if (expected && expected !== fullTag) {
        warnings.push(`XML_TAG_MISMATCH: expected </${expected}>, got </${fullTag}> at offset 0x${pos.toString(16)}.`);
      }
      lines.push(`${'  '.repeat(indent)}</${fullTag}>`);
    } else if (chunkType === RES_XML_CDATA_TYPE && pos + 20 <= bytes.byteLength) {
      const dataIdx = view.getInt32(pos + 16, true);
      const textVal = dataIdx >= 0 ? safeString(dataIdx, '') : '';
      if (textVal) {
        lines.push(`${'  '.repeat(indent)}${escapeXml(textVal)}`);
      }
    } else if (chunkType === RES_XML_RESOURCE_MAP_TYPE) {
      const mapBytes = chunkSize - headerSize;
      if (mapBytes < 0 || mapBytes % 4 !== 0) {
        warnings.push(`XML_RESOURCE_MAP_MISALIGNED: payload (${mapBytes} bytes) is not a multiple of 4 at 0x${pos.toString(16)}.`);
      }
    } else if (chunkType === RES_NULL_TYPE) {
      // Explicit null padding chunk
    } else {
      unknownChunks.add(`0x${chunkType.toString(16).padStart(4, '0')}`);
    }

    pos += chunkSize;
  }

  if (pos < totalSize) {
    warnings.push(`XML_TRAILING_BYTES: ${totalSize - pos} unread trailing byte(s) after chunk stream.`);
  }
  if (badStringIndexCount > 0) {
    warnings.push(`XML_STRING_INDEX_OUT_OF_RANGE: ${badStringIndexCount} string pool index reference(s) exceeded pool length (${strings.length}).`);
  }
  if (unknownChunks.size > 0) {
    warnings.push(`UNKNOWN_XML_CHUNK: skipped unrecognized chunk type(s): ${Array.from(unknownChunks).sort().join(', ')}.`);
  }
  if (openTagStack.length > 0) {
    warnings.push(`XML_UNCLOSED_ELEMENTS: ${openTagStack.length} unclosed tag(s) at EOF (${openTagStack.slice(-3).join(', ')}).`);
  }

  return { xml: lines.join('\n'), isBinary: true, warnings };
}

export function parseStructuredManifest(
  bytes: Uint8Array,
  resIdLookup?: Map<number, string>,
): DecodedManifestOverview {
  const { xml, isBinary, warnings } = decodeBinaryXmlToString(bytes, resIdLookup);
  const overview: DecodedManifestOverview = {
    packageName: null,
    versionName: null,
    versionCode: null,
    minSdkVersion: null,
    targetSdkVersion: null,
    appLabel: null,
    debuggable: false,
    resizeableActivity: true,
    permissions: [],
    components: [],
    decodedXml: xml,
    isBinaryDecoded: isBinary,
    warnings,
  };

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xml, 'text/xml');
    const parseError = doc.querySelector('parsererror');
    if (parseError) {
      overview.warnings.push('Manifest XML contains syntax issues; metadata may be partial.');
      return overview;
    }

    const root = doc.documentElement;
    if (root) {
      overview.packageName = root.getAttribute('package') || null;
      overview.versionName = root.getAttribute('android:versionName') || null;
      const vc = root.getAttribute('android:versionCode');
      if (vc && !Number.isNaN(Number(vc))) overview.versionCode = Number(vc);
    }

    const usesSdk = doc.getElementsByTagName('uses-sdk')[0];
    if (usesSdk) {
      const minSdk = usesSdk.getAttribute('android:minSdkVersion');
      const targetSdk = usesSdk.getAttribute('android:targetSdkVersion');
      const maxSdk = usesSdk.getAttribute('android:maxSdkVersion');
      if (minSdk && !Number.isNaN(Number(minSdk))) overview.minSdkVersion = Number(minSdk);
      if (targetSdk && !Number.isNaN(Number(targetSdk))) overview.targetSdkVersion = Number(targetSdk);
      if (maxSdk && !Number.isNaN(Number(maxSdk))) overview.maxSdkVersion = Number(maxSdk);
    }

    const appEl = doc.getElementsByTagName('application')[0];
    if (appEl) {
      const label = appEl.getAttribute('android:label');
      if (label && !label.startsWith('@0x')) overview.appLabel = label;
      overview.debuggable = appEl.getAttribute('android:debuggable') === 'true';
      const backupAttr = appEl.getAttribute('android:allowBackup');
      if (backupAttr === 'true' || backupAttr === 'false') {
        overview.allowBackup = backupAttr === 'true';
      }
      const cleartextAttr = appEl.getAttribute('android:usesCleartextTraffic');
      if (cleartextAttr === 'true' || cleartextAttr === 'false') {
        overview.usesCleartextTraffic = cleartextAttr === 'true';
      }
      const nscAttr = appEl.getAttribute('android:networkSecurityConfig');
      if (nscAttr) {
        overview.networkSecurityConfig = nscAttr;
      }
      if (appEl.getAttribute('android:resizeableActivity') === 'false') {
        overview.resizeableActivity = false;
      }
    }

    const permNodes = doc.getElementsByTagName('uses-permission');
    const permSet = new Set<string>();
    for (let i = 0; i < permNodes.length; i++) {
      const name = permNodes[i].getAttribute('android:name');
      if (name) permSet.add(name);
    }
    overview.permissions = Array.from(permSet).sort();

    const featNodes = doc.getElementsByTagName('uses-feature');
    const featSet = new Set<string>();
    for (let i = 0; i < featNodes.length; i++) {
      const name = featNodes[i].getAttribute('android:name');
      if (name) featSet.add(name);
    }
    if (featSet.size > 0) {
      overview.features = Array.from(featSet).sort();
    }

    const componentKinds: ManifestComponentRecord['kind'][] = [
      'activity',
      'service',
      'receiver',
      'provider',
    ];
    for (const kind of componentKinds) {
      const nodes = doc.getElementsByTagName(kind);
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        const name = el.getAttribute('android:name') || '(unnamed)';
        const exp = el.getAttribute('android:exported');
        const exported = exp === 'true' ? true : exp === 'false' ? false : null;
        const intentActions: string[] = [];
        let hasMain = false;
        let hasLauncher = false;

        const actions = el.getElementsByTagName('action');
        for (let j = 0; j < actions.length; j++) {
          const an = actions[j].getAttribute('android:name');
          if (an) {
            intentActions.push(an);
            if (an === 'android.intent.action.MAIN') hasMain = true;
          }
        }
        const cats = el.getElementsByTagName('category');
        for (let j = 0; j < cats.length; j++) {
          const cn = cats[j].getAttribute('android:name');
          if (cn === 'android.intent.category.LAUNCHER') hasLauncher = true;
        }

        overview.components.push({
          kind,
          name,
          exported,
          isLauncher: kind === 'activity' && hasMain && hasLauncher,
          intentActions,
        });
      }
    }
  } catch {
    overview.warnings.push('Failed to parse decoded manifest DOM.');
  }

  return overview;
}

/**
 * Reads APK Signing Block v2/v3 ("APK Sig Block 42") right before the ZIP Central Directory
 * without executing any code (ApkSigningCertificateReader.kt).
 */
export async function readApkSigningInfo(
  bytes: Uint8Array,
): Promise<{ schemeLabel: string | null; certSha256: string | null }> {
  if (bytes.byteLength < 64) return { schemeLabel: null, certSha256: null };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate ZIP End of Central Directory (0x06054b50)
  const searchStart = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return { schemeLabel: null, certSha256: null };

  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset < 32 || cdOffset > bytes.byteLength) return { schemeLabel: null, certSha256: null };

  // Magic at cdOffset - 16 is "APK Sig Block 42"
  const magic = textDecoderUtf8.decode(bytes.subarray(cdOffset - 16, cdOffset));
  if (magic !== 'APK Sig Block 42') {
    return { schemeLabel: null, certSha256: null };
  }

  const sizeLo = view.getUint32(cdOffset - 24, true);
  const blockStart = cdOffset - sizeLo - 8;
  if (blockStart < 0 || blockStart + 8 > cdOffset - 24) {
    return { schemeLabel: 'APK Signature Block (malformed)', certSha256: null };
  }

  let pos = blockStart + 8;
  let schemeLabel: string | null = null;
  let certBytes: Uint8Array | null = null;

  while (pos + 12 <= cdOffset - 24) {
    const pairLen = view.getUint32(pos, true);
    pos += 8;
    if (pairLen < 4 || pos + pairLen > cdOffset - 24) break;
    const id = view.getUint32(pos, true);
    const valStart = pos + 4;
    const valLen = pairLen - 4;
    if (id === 0xf05368c0) {
      schemeLabel = 'APK Signature Scheme v3';
      certBytes = bytes.subarray(valStart, valStart + valLen);
    } else if (id === 0x7109871a && !schemeLabel) {
      schemeLabel = 'APK Signature Scheme v2';
      certBytes = bytes.subarray(valStart, valStart + valLen);
    }
    pos += pairLen;
  }

  if (certBytes) {
    const digest = await sha256Hex(certBytes);
    return { schemeLabel, certSha256: digest };
  }
  return { schemeLabel: schemeLabel ?? 'APK Sig Block Present', certSha256: null };
}

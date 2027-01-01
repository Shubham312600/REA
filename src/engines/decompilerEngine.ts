import type {
  CallInvokeKind,
  DecodedResourceEntry,
  DecompilationJobSummary,
  DecompiledClassRecord,
  DecompiledFieldMetadata,
  DecompiledMethodMetadata,
  DecompilerProjectData,
  ExtractionReport,
  InspectorProject,
  MappingFileRecord,
  SecurityLimits,
  StaticCallSiteMetadata,
} from '../core/models';
import { sha256HexString } from '../core/security';
import { localStore } from '../core/storage';
import {
  classifyApkEntry,
  type ApkEntryCategory,
  type ApkInventoryEntry,
  type ApkInventorySuccess,
} from '../features/apkBuild/apkInventory';
import {
  buildDecompilationCompletenessLedger,
  recordEntryDecodeFailures,
  type EntryDecodeFailureInput,
} from '../features/apkBuild/decompilationCompletenessLedger';
import {
  findClassesNeedingNativeBaksmali,
  tryRouteDecompileToNativeBaksmali,
} from '../features/apkBuild/mobileDecompileRouter';
import type { NativeApkBuildBridge } from '../features/apkBuild/nativeApkBuildBridge';
import { decodeBinaryXmlToString, decodeStringPool } from './binaryXmlDecoder';

export interface ProguardMapping {
  classMap: Map<string, string>;
  memberMap: Map<string, string>;
  classCount: number;
  memberCount: number;
}

export function parseProguardMapping(rawText: string): ProguardMapping {
  const classMap = new Map<string, string>();
  const memberMap = new Map<string, string>();
  let currentOrigClass: string | null = null;
  let memberCount = 0;

  const lines = rawText.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t') && trimmed.endsWith(':')) {
      const arrowIdx = trimmed.indexOf('->');
      if (arrowIdx > 0) {
        const orig = trimmed.slice(0, arrowIdx).trim();
        const obf = trimmed.slice(arrowIdx + 2, -1).trim();
        if (orig && obf) {
          classMap.set(obf, orig);
          currentOrigClass = obf;
        }
      }
    } else if (currentOrigClass && trimmed.includes('->')) {
      const arrowIdx = trimmed.indexOf('->');
      const left = trimmed.slice(0, arrowIdx).trim();
      const obfMember = trimmed.slice(arrowIdx + 2).trim();
      const parts = left.split(/\s+/);
      const origRaw = parts[parts.length - 1] ?? '';
      const origName = origRaw.includes('(') ? origRaw.slice(0, origRaw.indexOf('(')) : origRaw;
      const cleanOrig = origName.replace(/^\d+:\d+:/, '').split(':').pop() ?? '';
      if (cleanOrig && obfMember) {
        memberMap.set(`${currentOrigClass}.${obfMember}`, cleanOrig);
        memberCount++;
      }
    }
  }

  return { classMap, memberMap, classCount: classMap.size, memberCount };
}

function readUleb128(bytes: Uint8Array, posRef: { p: number }): number {
  let result = 0;
  let shift = 0;
  while (posRef.p < bytes.byteLength && shift < 35) {
    const b = bytes[posRef.p++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return result >>> 0;
}

function descriptorToFqn(desc: string): string {
  if (!desc) return 'unknown';
  if (desc.startsWith('L') && desc.endsWith(';')) {
    return desc.slice(1, -1).replace(/\//g, '.');
  }
  const primitives: Record<string, string> = {
    V: 'void',
    Z: 'boolean',
    B: 'byte',
    S: 'short',
    C: 'char',
    I: 'int',
    J: 'long',
    F: 'float',
    D: 'double',
  };
  if (primitives[desc]) return primitives[desc];
  if (desc.startsWith('[')) return `${descriptorToFqn(desc.slice(1))}[]`;
  return desc;
}

function formatAccessFlags(flags: number, isClass: boolean): string[] {
  const out: string[] = [];
  if (flags & 0x0001) out.push('public');
  if (flags & 0x0002) out.push('private');
  if (flags & 0x0004) out.push('protected');
  if (flags & 0x0008) out.push('static');
  if (flags & 0x0010) out.push('final');
  if (!isClass && flags & 0x0020) out.push('synchronized');
  if (!isClass && flags & 0x0100) out.push('native');
  if (isClass && flags & 0x0200) out.push('interface');
  if (flags & 0x0400) out.push('abstract');
  if (flags & 0x1000) out.push('synthetic');
  return out;
}

function isLikelyObfuscated(name: string): boolean {
  const simple = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
  return simple.length <= 2 && /^[a-z]+$/.test(simple);
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

interface ResolvedMethodRef {
  classDesc: string;
  name: string;
  fullDescriptor: string;
  displayName: string;
}

/**
 * Computes Adler-32 checksum used by Android DEX headers (bytes [12..end]).
 */
export function computeAdler32(bytes: Uint8Array, startOffset = 0): number {
  const MOD_ADLER = 65521;
  let a = 1;
  let b = 0;
  for (let i = startOffset; i < bytes.byteLength; i++) {
    a = (a + bytes[i]) % MOD_ADLER;
    b = (b + a) % MOD_ADLER;
  }
  return ((b << 16) | a) >>> 0;
}

export interface DexHeaderValidation {
  valid: boolean;
  version: string;
  declaredFileSize: number;
  actualFileSize: number;
  headerSize: number;
  endianTag: number;
  checksumDeclared: number;
  checksumComputed: number;
  checksumOk: boolean;
  mapOffset: number;
  warnings: string[];
}

export function validateDexHeader(dexFileName: string, bytes: Uint8Array): DexHeaderValidation {
  const warnings: string[] = [];
  if (bytes.byteLength < 112) {
    return {
      valid: false,
      version: 'invalid',
      declaredFileSize: 0,
      actualFileSize: bytes.byteLength,
      headerSize: 0,
      endianTag: 0,
      checksumDeclared: 0,
      checksumComputed: 0,
      checksumOk: false,
      mapOffset: 0,
      warnings: [`${dexFileName} is smaller than a valid DEX header (112 bytes).`],
    };
  }

  const magic = utf8Decoder.decode(bytes.subarray(0, 8));
  if (!magic.startsWith('dex\n')) {
    return {
      valid: false,
      version: 'invalid',
      declaredFileSize: 0,
      actualFileSize: bytes.byteLength,
      headerSize: 0,
      endianTag: 0,
      checksumDeclared: 0,
      checksumComputed: 0,
      checksumOk: false,
      mapOffset: 0,
      warnings: [`${dexFileName} has invalid DEX magic header.`],
    };
  }

  const version = magic.slice(4, 7).trim();
  if (!['035', '037', '038', '039', '040', '041'].includes(version)) {
    warnings.push(`DEX_UNSUPPORTED_VERSION: ${version} (best-effort parse)`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const checksumDeclared = view.getUint32(8, true);
  const checksumComputed = computeAdler32(bytes, 12);
  const checksumOk = checksumDeclared === checksumComputed;
  if (!checksumOk) {
    warnings.push(
      `DEX_CHECKSUM_MISMATCH: header Adler-32 0x${checksumDeclared.toString(16).padStart(8, '0')} != computed 0x${checksumComputed.toString(16).padStart(8, '0')} in ${dexFileName}.`,
    );
  }

  const declaredFileSize = view.getUint32(32, true);
  if (declaredFileSize !== bytes.byteLength) {
    warnings.push(
      `DEX_FILE_SIZE_MISMATCH: header declares ${declaredFileSize} bytes, actual buffer is ${bytes.byteLength} bytes in ${dexFileName}.`,
    );
  }

  const headerSize = view.getUint32(36, true);
  if (headerSize !== 112) {
    warnings.push(`DEX_HEADER_SIZE_INVALID: expected 112 bytes, got ${headerSize} in ${dexFileName}.`);
  }

  const endianTag = view.getUint32(40, true);
  if (endianTag !== 0x12345678) {
    warnings.push(
      `DEX_ENDIAN_TAG_UNSUPPORTED: expected 0x12345678 (little-endian), got 0x${endianTag.toString(16).padStart(8, '0')} in ${dexFileName}.`,
    );
  }

  const mapOffset = view.getUint32(52, true);
  if (mapOffset > 0) {
    if (mapOffset + 4 > bytes.byteLength) {
      warnings.push(`DEX_MAP_BOUNDS: map_off (0x${mapOffset.toString(16)}) exceeds ${dexFileName} size.`);
    } else {
      const mapCount = view.getUint32(mapOffset, true);
      if (mapOffset + 4 + mapCount * 12 > bytes.byteLength) {
        warnings.push(`DEX_MAP_TRUNCATED: map_list (${mapCount} items) exceeds ${dexFileName} size.`);
      }
    }
  }

  const dataSize = view.getUint32(104, true);
  const dataOff = view.getUint32(108, true);
  if (dataSize > 0 && (dataOff >= bytes.byteLength || dataOff + dataSize > bytes.byteLength)) {
    warnings.push(`DEX_BOUNDS_WARNING: data section exceeds ${dexFileName} size.`);
  }

  return {
    valid: headerSize === 112 && endianTag === 0x12345678,
    version,
    declaredFileSize,
    actualFileSize: bytes.byteLength,
    headerSize,
    endianTag,
    checksumDeclared,
    checksumComputed,
    checksumOk,
    mapOffset,
    warnings,
  };
}

export const DEFAULT_DEX_MAX_CLASSES = 1_000;
export const DEFAULT_DEX_MAX_CODE_UNITS = 2_000;
export const DEFAULT_DEX_MAX_INSNS_PER_METHOD = 240;
export const DEFAULT_DEX_MAX_MEMBERS_PER_KIND = 500;

export interface DexDecodeOptions {
  /** Maximum classes indexed per DEX file (default 1000, max 10000). */
  maxClasses?: number;
  /** Maximum 16-bit code units scanned per method (default 2000, max 20000). */
  maxCodeUnits?: number;
  /** Maximum instructions emitted per method (default 240, max 2000). */
  maxInsnsPerMethod?: number;
  /** Maximum fields/methods per kind per class (default 500, max 2000). */
  maxMembersPerKind?: number;
}

const IF_OPS: Record<number, { mnemonic: string; symbol: string }> = {
  0x32: { mnemonic: 'if-eq', symbol: '==' },
  0x33: { mnemonic: 'if-ne', symbol: '!=' },
  0x34: { mnemonic: 'if-lt', symbol: '<' },
  0x35: { mnemonic: 'if-ge', symbol: '>=' },
  0x36: { mnemonic: 'if-gt', symbol: '>' },
  0x37: { mnemonic: 'if-le', symbol: '<=' },
};

const IFZ_OPS: Record<number, { mnemonic: string; symbol: string }> = {
  0x38: { mnemonic: 'if-eqz', symbol: '==' },
  0x39: { mnemonic: 'if-nez', symbol: '!=' },
  0x3a: { mnemonic: 'if-ltz', symbol: '<' },
  0x3b: { mnemonic: 'if-gez', symbol: '>=' },
  0x3c: { mnemonic: 'if-gtz', symbol: '>' },
  0x3d: { mnemonic: 'if-lez', symbol: '<=' },
};

const CMP_MNEMONICS: Record<number, string> = {
  0x2d: 'cmpl-float',
  0x2e: 'cmpg-float',
  0x2f: 'cmpl-double',
  0x30: 'cmpg-double',
  0x31: 'cmp-long',
};

const UNOP_MNEMONICS: Record<number, string> = {
  0x7b: 'neg-int',
  0x7c: 'not-int',
  0x7d: 'neg-long',
  0x7e: 'not-long',
  0x7f: 'neg-float',
  0x80: 'neg-double',
  0x81: 'int-to-long',
  0x82: 'int-to-float',
  0x83: 'int-to-double',
  0x84: 'long-to-int',
  0x85: 'long-to-float',
  0x86: 'long-to-double',
  0x87: 'float-to-int',
  0x88: 'float-to-long',
  0x89: 'float-to-double',
  0x8a: 'double-to-int',
  0x8b: 'double-to-long',
  0x8c: 'double-to-float',
  0x8d: 'int-to-byte',
  0x8e: 'int-to-char',
  0x8f: 'int-to-short',
};

const BINOP_NAMES: readonly string[] = [
  'add-int', 'sub-int', 'mul-int', 'div-int', 'rem-int',
  'and-int', 'or-int', 'xor-int', 'shl-int', 'shr-int', 'ushr-int',
  'add-long', 'sub-long', 'mul-long', 'div-long', 'rem-long',
  'and-long', 'or-long', 'xor-long', 'shl-long', 'shr-long', 'ushr-long',
  'add-float', 'sub-float', 'mul-float', 'div-float', 'rem-float',
  'add-double', 'sub-double', 'mul-double', 'div-double', 'rem-double',
];

const BINOP_SYMBOLS: readonly string[] = [
  '+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>', '>>>',
  '+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>', '>>>',
  '+', '-', '*', '/', '%',
  '+', '-', '*', '/', '%',
];

const LIT_OP_NAMES: readonly string[] = [
  'add-int', 'rsub-int', 'mul-int', 'div-int', 'rem-int', 'and-int', 'or-int', 'xor-int',
  'shl-int', 'shr-int', 'ushr-int',
];

const LIT_OP_SYMBOLS: readonly string[] = [
  '+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>', '>>>',
];

const ARRAY_ACCESS_SUFFIXES: readonly string[] = [
  '', '-wide', '-object', '-boolean', '-byte', '-char', '-short',
];

function formatLabel(targetPc: number): string {
  return `label_${Math.max(0, targetPc).toString(16).padStart(4, '0')}`;
}

function disassembleCodeItem(
  bytes: Uint8Array,
  view: DataView,
  codeOff: number,
  strings: string[],
  types: string[],
  methodNames: string[],
  fieldNames: string[],
  methodRefs?: ResolvedMethodRef[],
  callerIdPrefix = 'cs',
  limits?: { maxCodeUnits?: number; maxInsnsPerMethod?: number },
): {
  smaliLines: string[];
  javaStatements: string[];
  insnsCount: number;
  hasDebugLines: boolean;
  warnings: string[];
  callSites: StaticCallSiteMetadata[];
  unsupportedOpcodeCount: number;
} {
  const smaliLines: string[] = [];
  const javaStatements: string[] = [];
  const warnings: string[] = [];
  const callSites: StaticCallSiteMetadata[] = [];
  const unsupportedOpcodes = new Set<string>();
  let unsupportedOpcodeCount = 0;

  if (codeOff <= 0 || codeOff + 16 > bytes.byteLength) {
    if (codeOff > 0) warnings.push(`CODE_ITEM_BOUNDS: code_off 0x${codeOff.toString(16)} exceeds file size.`);
    return {
      smaliLines,
      javaStatements,
      insnsCount: 0,
      hasDebugLines: false,
      warnings,
      callSites,
      unsupportedOpcodeCount,
    };
  }

  const regs = view.getUint16(codeOff, true);
  const triesSize = view.getUint16(codeOff + 6, true);
  const debugInfoOff = view.getUint32(codeOff + 8, true);
  const insnsSize = view.getUint32(codeOff + 12, true);
  const insnsStart = codeOff + 16;
  const availableWords = Math.floor(Math.max(0, bytes.byteLength - insnsStart) / 2);
  if (insnsSize > availableWords) {
    warnings.push(`CODE_ITEM_TRUNCATED: declared ${insnsSize} code units, only ${availableWords} available.`);
  }
  const maxCodeUnits = Math.max(
    64,
    Math.min(limits?.maxCodeUnits ?? DEFAULT_DEX_MAX_CODE_UNITS, 20_000),
  );
  const maxInsns = Math.max(
    16,
    Math.min(limits?.maxInsnsPerMethod ?? DEFAULT_DEX_MAX_INSNS_PER_METHOD, 2_000),
  );
  const maxWords = Math.min(insnsSize, availableWords, maxCodeUnits);
  if (triesSize > 0) {
    const paddingWords = insnsSize % 2 === 1 ? 1 : 0;
    const triesOff = insnsStart + (insnsSize + paddingWords) * 2;
    if (triesOff + triesSize * 8 > bytes.byteLength) {
      warnings.push(`CODE_ITEM_TRIES_BOUNDS: ${triesSize} try_item(s) exceed file bounds.`);
    }
  }

  smaliLines.push(`    .registers ${regs}`);
  if (debugInfoOff > 0 && debugInfoOff < bytes.byteLength) {
    smaliLines.push(`    .line 1`);
  }

  const branchTargets = new Set<number>();
  const javaEntries: Array<{ pc: number; text: string }> = [];
  let branchCount = 0;
  let loopBackEdgeCount = 0;
  let switchCount = 0;

  let pc = 0;
  let emitted = 0;
  while (pc < maxWords && emitted < maxInsns) {
    const entryPc = pc;
    const pos = insnsStart + pc * 2;
    const unit = view.getUint16(pos, true);
    const op = unit & 0xff;
    const addr = pc.toString(16).padStart(4, '0');
    const pushJava = (text: string) => javaEntries.push({ pc: entryPc, text });

    // Core Dalvik opcodes & pseudo-instruction payloads
    if (unit === 0x0100 && pc + 2 <= maxWords) {
      // packed-switch-payload: ident(1) + size(1) + first_key(2) + targets(size * 2)
      const payloadSize = view.getUint16(pos + 2, true);
      const unitLen = payloadSize * 2 + 4;
      smaliLines.push(`    @${addr}: .packed-switch-payload (${payloadSize} entries, ${unitLen} units)`);
      pushJava(`/* packed-switch table (${payloadSize} entries) */`);
      pc += Math.min(unitLen, maxWords - pc);
    } else if (unit === 0x0200 && pc + 2 <= maxWords) {
      // sparse-switch-payload: ident(1) + size(1) + keys(size * 2) + targets(size * 2)
      const payloadSize = view.getUint16(pos + 2, true);
      const unitLen = payloadSize * 4 + 2;
      smaliLines.push(`    @${addr}: .sparse-switch-payload (${payloadSize} entries, ${unitLen} units)`);
      pushJava(`/* sparse-switch table (${payloadSize} entries) */`);
      pc += Math.min(unitLen, maxWords - pc);
    } else if (unit === 0x0300 && pc + 4 <= maxWords) {
      // fill-array-data-payload: ident(1) + element_width(1) + size(2) + data((size * width + 1) / 2)
      const elemWidth = view.getUint16(pos + 2, true);
      const elemCount = view.getUint32(pos + 4, true);
      const dataUnits = elemWidth > 0 ? Math.floor((elemCount * elemWidth + 1) / 2) : 0;
      const unitLen = dataUnits + 4;
      smaliLines.push(`    @${addr}: .fill-array-data-payload (width=${elemWidth}, count=${elemCount})`);
      pushJava(`/* fill-array-data payload (${elemCount} elements) */`);
      pc += Math.min(Math.max(unitLen, 4), maxWords - pc);
    } else if (op === 0x00) {
      smaliLines.push(`    @${addr}: nop`);
      pc += 1;
    } else if (op === 0x01 || op === 0x04 || op === 0x07) {
      const vA = (unit >> 8) & 0xf;
      const vB = (unit >> 12) & 0xf;
      const mn = op === 0x01 ? 'move' : op === 0x04 ? 'move-wide' : 'move-object';
      smaliLines.push(`    @${addr}: ${mn} v${vA}, v${vB}`);
      pc += 1;
    } else if ((op === 0x02 || op === 0x05 || op === 0x08) && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const vB = view.getUint16(pos + 2, true);
      const mn = op === 0x02 ? 'move/from16' : op === 0x05 ? 'move-wide/from16' : 'move-object/from16';
      smaliLines.push(`    @${addr}: ${mn} v${vA}, v${vB}`);
      pc += 2;
    } else if ((op === 0x03 || op === 0x06 || op === 0x09) && pc + 2 < maxWords) {
      const vA = view.getUint16(pos + 2, true);
      const vB = view.getUint16(pos + 4, true);
      const mn = op === 0x03 ? 'move/16' : op === 0x06 ? 'move-wide/16' : 'move-object/16';
      smaliLines.push(`    @${addr}: ${mn} v${vA}, v${vB}`);
      pc += 3;
    } else if (op === 0x0a || op === 0x0b || op === 0x0c) {
      const vA = (unit >> 8) & 0xff;
      const mn = op === 0x0a ? 'move-result' : op === 0x0b ? 'move-result-wide' : 'move-result-object';
      smaliLines.push(`    @${addr}: ${mn} v${vA}`);
      pc += 1;
    } else if (op === 0x0d) {
      const vA = (unit >> 8) & 0xff;
      smaliLines.push(`    @${addr}: move-exception v${vA}`);
      pushJava(`catch (Throwable v${vA}) /* exception handler */`);
      pc += 1;
    } else if (op === 0x0e) {
      smaliLines.push(`    @${addr}: return-void`);
      pushJava('return;');
      pc += 1;
    } else if (op === 0x0f || op === 0x10 || op === 0x11) {
      const vA = (unit >> 8) & 0xff;
      smaliLines.push(`    @${addr}: return v${vA}`);
      pushJava(`return v${vA};`);
      pc += 1;
    } else if (op === 0x12) {
      const vA = (unit >> 8) & 0xf;
      let lit = (unit >> 12) & 0xf;
      if (lit >= 8) lit -= 16;
      smaliLines.push(`    @${addr}: const/4 v${vA}, ${lit}`);
      pushJava(`int v${vA} = ${lit};`);
      pc += 1;
    } else if (op === 0x13 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const lit = view.getInt16(pos + 2, true);
      smaliLines.push(`    @${addr}: const/16 v${vA}, ${lit}`);
      pushJava(`int v${vA} = ${lit};`);
      pc += 2;
    } else if (op === 0x14 && pc + 2 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const lit = view.getInt32(pos + 2, true);
      smaliLines.push(`    @${addr}: const v${vA}, 0x${(lit >>> 0).toString(16)}`);
      pushJava(`int v${vA} = 0x${(lit >>> 0).toString(16)};`);
      pc += 3;
    } else if (op === 0x15 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const hi = view.getUint16(pos + 2, true);
      const val = (hi << 16) >>> 0;
      smaliLines.push(`    @${addr}: const/high16 v${vA}, 0x${val.toString(16)}`);
      pushJava(`int v${vA} = 0x${val.toString(16)};`);
      pc += 2;
    } else if (op === 0x16 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const lit = view.getInt16(pos + 2, true);
      smaliLines.push(`    @${addr}: const-wide/16 v${vA}, ${lit}L`);
      pushJava(`long v${vA} = ${lit}L;`);
      pc += 2;
    } else if (op === 0x17 && pc + 2 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const lit = view.getInt32(pos + 2, true);
      smaliLines.push(`    @${addr}: const-wide/32 v${vA}, ${lit}L`);
      pushJava(`long v${vA} = ${lit}L;`);
      pc += 3;
    } else if (op === 0x18 && pc + 4 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const lo = view.getUint32(pos + 2, true);
      const hi = view.getUint32(pos + 6, true);
      const hex = `0x${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}L`;
      smaliLines.push(`    @${addr}: const-wide v${vA}, ${hex}`);
      pushJava(`long v${vA} = ${hex};`);
      pc += 5;
    } else if (op === 0x19 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const hi = view.getUint16(pos + 2, true);
      const hex = `0x${hi.toString(16).padStart(4, '0')}000000000000L`;
      smaliLines.push(`    @${addr}: const-wide/high16 v${vA}, ${hex}`);
      pushJava(`long v${vA} = ${hex};`);
      pc += 2;
    } else if (op === 0x1a && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const sIdx = view.getUint16(pos + 2, true);
      const sVal = (strings[sIdx] ?? '').replace(/\n/g, '\\n').replace(/"/g, '\\"').slice(0, 64);
      smaliLines.push(`    @${addr}: const-string v${vA}, "${sVal}"`);
      pushJava(`String v${vA} = "${sVal}";`);
      pc += 2;
    } else if (op === 0x1b && pc + 2 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const sIdx = view.getUint32(pos + 2, true);
      const sVal = (strings[sIdx] ?? '').replace(/\n/g, '\\n').replace(/"/g, '\\"').slice(0, 64);
      smaliLines.push(`    @${addr}: const-string/jumbo v${vA}, "${sVal}"`);
      pushJava(`String v${vA} = "${sVal}";`);
      pc += 3;
    } else if (op === 0x1c && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const tIdx = view.getUint16(pos + 2, true);
      const tVal = types[tIdx] ?? `type_${tIdx}`;
      smaliLines.push(`    @${addr}: const-class v${vA}, ${tVal}`);
      pushJava(`Class<?> v${vA} = ${descriptorToFqn(tVal)}.class;`);
      pc += 2;
    } else if (op === 0x1d || op === 0x1e) {
      const vA = (unit >> 8) & 0xff;
      const mn = op === 0x1d ? 'monitor-enter' : 'monitor-exit';
      smaliLines.push(`    @${addr}: ${mn} v${vA}`);
      pushJava(op === 0x1d ? `synchronized (v${vA}) {` : `} /* monitor-exit v${vA} */`);
      pc += 1;
    } else if (op === 0x1f && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const tIdx = view.getUint16(pos + 2, true);
      const tVal = types[tIdx] ?? `type_${tIdx}`;
      smaliLines.push(`    @${addr}: check-cast v${vA}, ${tVal}`);
      pushJava(`v${vA} = (${descriptorToFqn(tVal)}) v${vA};`);
      pc += 2;
    } else if (op === 0x20 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xf;
      const vB = (unit >> 12) & 0xf;
      const tIdx = view.getUint16(pos + 2, true);
      const tVal = types[tIdx] ?? `type_${tIdx}`;
      smaliLines.push(`    @${addr}: instance-of v${vA}, v${vB}, ${tVal}`);
      pushJava(`boolean v${vA} = v${vB} instanceof ${descriptorToFqn(tVal)};`);
      pc += 2;
    } else if (op === 0x21) {
      const vA = (unit >> 8) & 0xf;
      const vB = (unit >> 12) & 0xf;
      smaliLines.push(`    @${addr}: array-length v${vA}, v${vB}`);
      pushJava(`int v${vA} = v${vB}.length;`);
      pc += 1;
    } else if (op === 0x22 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const tIdx = view.getUint16(pos + 2, true);
      const tVal = types[tIdx] ?? `type_${tIdx}`;
      smaliLines.push(`    @${addr}: new-instance v${vA}, ${tVal}`);
      pushJava(`Object v${vA} = new ${descriptorToFqn(tVal)}();`);
      pc += 2;
    } else if (op === 0x23 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xf;
      const vB = (unit >> 12) & 0xf;
      const tIdx = view.getUint16(pos + 2, true);
      const tVal = types[tIdx] ?? `type_${tIdx}`;
      smaliLines.push(`    @${addr}: new-array v${vA}, v${vB}, ${tVal}`);
      pushJava(`Object v${vA} = new ${descriptorToFqn(tVal)}[v${vB}];`);
      pc += 2;
    } else if ((op === 0x24 || op === 0x25) && pc + 2 < maxWords) {
      const tIdx = view.getUint16(pos + 2, true);
      const tVal = types[tIdx] ?? `type_${tIdx}`;
      const mn = op === 0x24 ? 'filled-new-array' : 'filled-new-array/range';
      smaliLines.push(`    @${addr}: ${mn} ${tVal}`);
      pushJava(`/* ${mn} ${descriptorToFqn(tVal)} */`);
      pc += 3;
    } else if (op === 0x26 && pc + 2 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const rel = view.getInt32(pos + 2, true);
      const targetLabel = formatLabel(pc + rel);
      branchTargets.add(pc + rel);
      smaliLines.push(`    @${addr}: fill-array-data v${vA}, ${targetLabel}`);
      pushJava(`/* fill-array-data v${vA} from ${targetLabel} */`);
      pc += 3;
    } else if (op === 0x27) {
      const vA = (unit >> 8) & 0xff;
      smaliLines.push(`    @${addr}: throw v${vA}`);
      pushJava(`throw v${vA};`);
      pc += 1;
    } else if (op >= 0x28 && op <= 0x2a) {
      let rel = 0;
      let width = 1;
      let mnemonic = 'goto';
      if (op === 0x28) {
        rel = (unit >> 8) & 0xff;
        if (rel >= 128) rel -= 256;
        width = 1;
      } else if (op === 0x29 && pc + 1 < maxWords) {
        rel = view.getInt16(pos + 2, true);
        width = 2;
        mnemonic = 'goto/16';
      } else if (op === 0x2a && pc + 2 < maxWords) {
        rel = view.getInt32(pos + 2, true);
        width = 3;
        mnemonic = 'goto/32';
      }
      const targetPc = pc + rel;
      const targetLabel = formatLabel(targetPc);
      branchTargets.add(targetPc);
      branchCount += 1;
      const isBackEdge = rel < 0;
      if (isBackEdge) loopBackEdgeCount += 1;
      smaliLines.push(`    @${addr}: ${mnemonic} ${targetLabel} (${rel >= 0 ? '+' : ''}${rel})`);
      pushJava(`// ${mnemonic} ${targetLabel}${isBackEdge ? ' /* loop back-edge */' : ''}`);
      pc += width;
    } else if ((op === 0x2b || op === 0x2c) && pc + 2 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const rel = view.getInt32(pos + 2, true);
      const targetPc = pc + rel;
      const targetLabel = formatLabel(targetPc);
      const mn = op === 0x2b ? 'packed-switch' : 'sparse-switch';
      branchTargets.add(targetPc);
      switchCount += 1;
      smaliLines.push(`    @${addr}: ${mn} v${vA}, ${targetLabel}`);
      pushJava(`switch (v${vA}) { /* ${mn} table @${targetLabel} */ }`);
      pc += 3;
    } else if (op >= 0x2d && op <= 0x31 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const vB = view.getUint8(pos + 2);
      const vC = view.getUint8(pos + 3);
      const mn = CMP_MNEMONICS[op] ?? 'cmp';
      smaliLines.push(`    @${addr}: ${mn} v${vA}, v${vB}, v${vC}`);
      pushJava(`int v${vA} = ${mn.replace(/-/g, '_')}(v${vB}, v${vC});`);
      pc += 2;
    } else if (op >= 0x32 && op <= 0x37 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xf;
      const vB = (unit >> 12) & 0xf;
      const rel = view.getInt16(pos + 2, true);
      const targetPc = pc + rel;
      const targetLabel = formatLabel(targetPc);
      const spec = IF_OPS[op]!;
      branchTargets.add(targetPc);
      branchCount += 1;
      const isBackEdge = rel < 0;
      if (isBackEdge) loopBackEdgeCount += 1;
      smaliLines.push(`    @${addr}: ${spec.mnemonic} v${vA}, v${vB}, ${targetLabel}`);
      pushJava(`if (v${vA} ${spec.symbol} v${vB}) goto ${targetLabel};${isBackEdge ? ' /* loop back-edge */' : ''}`);
      pc += 2;
    } else if (op >= 0x38 && op <= 0x3d && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const rel = view.getInt16(pos + 2, true);
      const targetPc = pc + rel;
      const targetLabel = formatLabel(targetPc);
      const spec = IFZ_OPS[op]!;
      branchTargets.add(targetPc);
      branchCount += 1;
      const isBackEdge = rel < 0;
      if (isBackEdge) loopBackEdgeCount += 1;
      smaliLines.push(`    @${addr}: ${spec.mnemonic} v${vA}, ${targetLabel}`);
      pushJava(`if (v${vA} ${spec.symbol} 0) goto ${targetLabel};${isBackEdge ? ' /* loop back-edge */' : ''}`);
      pc += 2;
    } else if (op >= 0x44 && op <= 0x51 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const vB = view.getUint8(pos + 2);
      const vC = view.getUint8(pos + 3);
      const isPut = op >= 0x4b;
      const suffix = ARRAY_ACCESS_SUFFIXES[(isPut ? op - 0x4b : op - 0x44)] ?? '';
      smaliLines.push(`    @${addr}: ${isPut ? 'aput' : 'aget'}${suffix} v${vA}, v${vB}, v${vC}`);
      pushJava(isPut ? `v${vB}[v${vC}] = v${vA};` : `v${vA} = v${vB}[v${vC}];`);
      pc += 2;
    } else if (op >= 0x52 && op <= 0x6d && pc + 1 < maxWords) {
      const fIdx = view.getUint16(pos + 2, true);
      const fVal = fieldNames[fIdx] ?? `field_${fIdx}`;
      const isPut = (op >= 0x59 && op <= 0x5f) || (op >= 0x67 && op <= 0x6d);
      smaliLines.push(`    @${addr}: ${isPut ? 'sput/iput' : 'sget/iget'} ${fVal}`);
      pushJava(isPut ? `${fVal} = /* register */;` : `/* reg */ = ${fVal};`);
      pc += 2;
    } else if (((op >= 0x6e && op <= 0x72) || (op >= 0x74 && op <= 0x78)) && pc + 2 < maxWords) {
      const isRange = op >= 0x74;
      const baseOp = isRange ? op - 6 : op;
      const mIdx = view.getUint16(pos + 2, true);
      const mVal = methodNames[mIdx] ?? `method_${mIdx}`;
      const mnBase =
        baseOp === 0x6e
          ? 'invoke-virtual'
          : baseOp === 0x6f
          ? 'invoke-super'
          : baseOp === 0x70
          ? 'invoke-direct'
          : baseOp === 0x71
          ? 'invoke-static'
          : 'invoke-interface';
      const mn = isRange ? `${mnBase}/range` : mnBase;
      const invokeKind: CallInvokeKind =
        baseOp === 0x6e
          ? 'INVOKE_VIRTUAL'
          : baseOp === 0x6f
          ? 'INVOKE_SUPER'
          : baseOp === 0x70
          ? 'INVOKE_DIRECT'
          : baseOp === 0x71
          ? 'INVOKE_STATIC'
          : 'INVOKE_INTERFACE';
      const ref = methodRefs?.[mIdx];
      callSites.push({
        callSiteId: `${callerIdPrefix}@${addr}`,
        pcOffset: pc,
        invokeKind,
        targetClassDescriptor: ref?.classDesc ?? '',
        targetMethodName: ref?.name ?? mVal,
        targetDescriptor: ref?.fullDescriptor ?? mVal,
        targetDisplayName: ref?.displayName ?? mVal,
      });
      smaliLines.push(`    @${addr}: ${mn} ${mVal}`);
      pushJava(`${mVal.replace(/->/, '.')}(...);`);
      pc += 3;
    } else if (op >= 0x7b && op <= 0x8f) {
      const vA = (unit >> 8) & 0xf;
      const vB = (unit >> 12) & 0xf;
      const mn = UNOP_MNEMONICS[op] ?? `unop_0x${op.toString(16)}`;
      smaliLines.push(`    @${addr}: ${mn} v${vA}, v${vB}`);
      pushJava(`v${vA} = /* ${mn} */ v${vB};`);
      pc += 1;
    } else if (op >= 0x90 && op <= 0xaf && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const vB = view.getUint8(pos + 2);
      const vC = view.getUint8(pos + 3);
      const idx = op - 0x90;
      const mn = BINOP_NAMES[idx] ?? `binop_0x${op.toString(16)}`;
      const sym = BINOP_SYMBOLS[idx] ?? '?';
      smaliLines.push(`    @${addr}: ${mn} v${vA}, v${vB}, v${vC}`);
      pushJava(`v${vA} = v${vB} ${sym} v${vC};`);
      pc += 2;
    } else if (op >= 0xb0 && op <= 0xcf) {
      const vA = (unit >> 8) & 0xf;
      const vB = (unit >> 12) & 0xf;
      const idx = op - 0xb0;
      const mn = `${BINOP_NAMES[idx] ?? `binop_0x${op.toString(16)}`}/2addr`;
      const sym = BINOP_SYMBOLS[idx] ?? '?';
      smaliLines.push(`    @${addr}: ${mn} v${vA}, v${vB}`);
      pushJava(`v${vA} ${sym}= v${vB};`);
      pc += 1;
    } else if (op >= 0xd0 && op <= 0xd7 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xf;
      const vB = (unit >> 12) & 0xf;
      const lit = view.getInt16(pos + 2, true);
      const idx = op - 0xd0;
      const mn = `${LIT_OP_NAMES[idx] ?? `lit16_0x${op.toString(16)}`}/lit16`;
      const sym = LIT_OP_SYMBOLS[idx] ?? '?';
      smaliLines.push(`    @${addr}: ${mn} v${vA}, v${vB}, ${lit}`);
      pushJava(`v${vA} = v${vB} ${sym} ${lit};`);
      pc += 2;
    } else if (op >= 0xd8 && op <= 0xe2 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const vB = view.getUint8(pos + 2);
      const lit = view.getInt8(pos + 3);
      const idx = op - 0xd8;
      const mn = `${LIT_OP_NAMES[idx] ?? `lit8_0x${op.toString(16)}`}/lit8`;
      const sym = LIT_OP_SYMBOLS[idx] ?? '?';
      smaliLines.push(`    @${addr}: ${mn} v${vA}, v${vB}, ${lit}`);
      pushJava(`v${vA} = v${vB} ${sym} ${lit};`);
      pc += 2;
    } else if (op === 0xfa && pc + 3 < maxWords) {
      const mIdx = view.getUint16(pos + 2, true);
      const mVal = methodNames[mIdx] ?? `method_${mIdx}`;
      smaliLines.push(`    @${addr}: invoke-polymorphic ${mVal}`);
      pushJava(`/* invoke-polymorphic */ ${mVal.replace(/->/, '.')}(...);`);
      pc += 4;
    } else if (op === 0xfc && pc + 2 < maxWords) {
      const csIdx = view.getUint16(pos + 2, true);
      smaliLines.push(`    @${addr}: invoke-custom call_site_${csIdx}`);
      pushJava(`/* invoke-custom call_site_${csIdx} — see Smali */`);
      pc += 3;
    } else {
      const hexOp = `0x${op.toString(16).padStart(2, '0')}`;
      unsupportedOpcodeCount++;
      unsupportedOpcodes.add(hexOp);
      smaliLines.push(`    @${addr}: op_${hexOp} ; unsupported opcode (raw=0x${unit.toString(16).padStart(4, '0')})`);
      pushJava(`/* UNSUPPORTED OPCODE ${hexOp} at @${addr} — inspect raw Smali */`);
      pc += 1;
    }
    emitted++;
  }

  // Emit structured control-flow summary and branch target labels in Java-like view
  if (branchCount > 0 || switchCount > 0 || triesSize > 0) {
    const parts: string[] = [];
    if (branchCount > 0) parts.push(`${branchCount} branch(es)`);
    if (loopBackEdgeCount > 0) parts.push(`${loopBackEdgeCount} loop back-edge(s)`);
    if (switchCount > 0) parts.push(`${switchCount} switch(es)`);
    if (triesSize > 0) parts.push(`${triesSize} try/catch region(s)`);
    javaStatements.push(`// cfg: ${parts.join(', ')}`);
  }
  const emittedLabels = new Set<number>();
  for (const entry of javaEntries) {
    if (branchTargets.has(entry.pc) && !emittedLabels.has(entry.pc)) {
      emittedLabels.add(entry.pc);
      javaStatements.push(`${formatLabel(entry.pc)}:`);
    }
    javaStatements.push(entry.text);
  }

  if (unsupportedOpcodeCount > 0) {
    const sample = Array.from(unsupportedOpcodes).slice(0, 6).join(', ');
    warnings.push(
      `UNSUPPORTED_OPCODE: ${unsupportedOpcodeCount} unrecognized opcode unit(s) preserved (${sample}${unsupportedOpcodes.size > 6 ? ', …' : ''}).`,
    );
  }

  if (pc < insnsSize) {
    smaliLines.push(`    # … ${insnsSize - pc} additional code unit(s) truncated for viewport safety`);
    javaStatements.push(`/* UNSUPPORTED / TRUNCATED BYTECODE (${insnsSize - pc} units) — inspect Smali */`);
    warnings.push('Bytecode stream truncated for safe display.');
  }

  return {
    smaliLines,
    javaStatements,
    insnsCount: insnsSize,
    hasDebugLines: debugInfoOff > 0 && debugInfoOff < bytes.byteLength,
    warnings,
    callSites,
    unsupportedOpcodeCount,
  };
}

export function parseDexFile(
  dexFileName: string,
  bytes: Uint8Array,
  mapping?: ProguardMapping | null,
  maxClassesOrOptions: number | DexDecodeOptions = DEFAULT_DEX_MAX_CLASSES,
): {
  classes: DecompiledClassRecord[];
  version: string;
  methodCount: number;
  stringCount: number;
  warnings: string[];
} {
  const opts: DexDecodeOptions =
    typeof maxClassesOrOptions === 'number'
      ? { maxClasses: maxClassesOrOptions }
      : maxClassesOrOptions ?? {};
  const maxClasses = Math.max(1, Math.min(opts.maxClasses ?? DEFAULT_DEX_MAX_CLASSES, 10_000));
  const maxMembersPerKind = Math.max(
    1,
    Math.min(opts.maxMembersPerKind ?? DEFAULT_DEX_MAX_MEMBERS_PER_KIND, 2_000),
  );
  const codeLimits = {
    maxCodeUnits: opts.maxCodeUnits,
    maxInsnsPerMethod: opts.maxInsnsPerMethod,
  };
  const headerCheck = validateDexHeader(dexFileName, bytes);
  const warnings: string[] = [...headerCheck.warnings];
  if (headerCheck.version === 'invalid') {
    return {
      classes: [],
      version: 'invalid',
      methodCount: 0,
      stringCount: 0,
      warnings,
    };
  }
  const version = headerCheck.version;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const stringIdsSize = Math.min(view.getUint32(56, true), 150_000);
  const stringIdsOff = view.getUint32(60, true);
  const typeIdsSize = Math.min(view.getUint32(64, true), 100_000);
  const typeIdsOff = view.getUint32(68, true);
  const protoIdsSize = Math.min(view.getUint32(72, true), 100_000);
  const protoIdsOff = view.getUint32(76, true);
  const fieldIdsSize = Math.min(view.getUint32(80, true), 100_000);
  const fieldIdsOff = view.getUint32(84, true);
  const methodIdsSize = Math.min(view.getUint32(88, true), 150_000);
  const methodIdsOff = view.getUint32(92, true);
  const classDefsSize = view.getUint32(96, true);
  const classDefsOff = view.getUint32(100, true);

  // Explicit bounds diagnostics for malformed DEX headers
  if (stringIdsSize > 0 && (stringIdsOff >= bytes.byteLength || stringIdsOff + stringIdsSize * 4 > bytes.byteLength)) {
    warnings.push(`DEX_BOUNDS_WARNING: string_ids table exceeds ${dexFileName} size.`);
  }
  if (typeIdsSize > 0 && (typeIdsOff >= bytes.byteLength || typeIdsOff + typeIdsSize * 4 > bytes.byteLength)) {
    warnings.push(`DEX_BOUNDS_WARNING: type_ids table exceeds ${dexFileName} size.`);
  }
  if (protoIdsSize > 0 && (protoIdsOff >= bytes.byteLength || protoIdsOff + protoIdsSize * 12 > bytes.byteLength)) {
    warnings.push(`DEX_BOUNDS_WARNING: proto_ids table exceeds ${dexFileName} size.`);
  }
  if (fieldIdsSize > 0 && (fieldIdsOff >= bytes.byteLength || fieldIdsOff + fieldIdsSize * 8 > bytes.byteLength)) {
    warnings.push(`DEX_BOUNDS_WARNING: field_ids table exceeds ${dexFileName} size.`);
  }
  if (methodIdsSize > 0 && (methodIdsOff >= bytes.byteLength || methodIdsOff + methodIdsSize * 8 > bytes.byteLength)) {
    warnings.push(`DEX_BOUNDS_WARNING: method_ids table exceeds ${dexFileName} size.`);
  }
  if (classDefsSize > 0 && (classDefsOff >= bytes.byteLength || classDefsOff + 32 > bytes.byteLength)) {
    warnings.push(`DEX_BOUNDS_WARNING: class_defs table exceeds ${dexFileName} size.`);
  }

  // Parse Strings
  const strings: string[] = new Array(stringIdsSize);
  for (let i = 0; i < stringIdsSize; i++) {
    const offPos = stringIdsOff + i * 4;
    if (offPos + 4 > bytes.byteLength) break;
    const strDataOff = view.getUint32(offPos, true);
    if (strDataOff >= bytes.byteLength) {
      strings[i] = '';
      continue;
    }
    const posRef = { p: strDataOff };
    readUleb128(bytes, posRef); // UTF-16 length
    let end = posRef.p;
    while (end < bytes.byteLength && bytes[end] !== 0 && end - posRef.p < 2048) end++;
    strings[i] = utf8Decoder.decode(bytes.subarray(posRef.p, end));
  }

  // Parse Types
  const types: string[] = new Array(typeIdsSize);
  for (let i = 0; i < typeIdsSize; i++) {
    const offPos = typeIdsOff + i * 4;
    if (offPos + 4 > bytes.byteLength) break;
    const sIdx = view.getUint32(offPos, true);
    types[i] = strings[sIdx] ?? `Lunknown_${i};`;
  }

  // Parse Protos (preserving both human-readable FQN types and raw Dalvik descriptors)
  const protos: {
    returnType: string;
    returnTypeDescriptor: string;
    params: string[];
    paramDescriptors: string[];
  }[] = new Array(protoIdsSize);
  for (let i = 0; i < protoIdsSize; i++) {
    const offPos = protoIdsOff + i * 12;
    if (offPos + 12 > bytes.byteLength) break;
    const retTypeIdx = view.getUint32(offPos + 4, true);
    const paramsOff = view.getUint32(offPos + 8, true);
    const params: string[] = [];
    const paramDescriptors: string[] = [];
    if (paramsOff > 0 && paramsOff + 4 <= bytes.byteLength) {
      const count = Math.min(view.getUint32(paramsOff, true), 32);
      for (let j = 0; j < count; j++) {
        if (paramsOff + 4 + j * 2 + 2 > bytes.byteLength) break;
        const tIdx = view.getUint16(paramsOff + 4 + j * 2, true);
        const rawParamDesc = types[tIdx] ?? 'Ljava/lang/Object;';
        paramDescriptors.push(rawParamDesc);
        params.push(descriptorToFqn(rawParamDesc));
      }
    }
    const rawRetDesc = types[retTypeIdx] ?? 'V';
    protos[i] = {
      returnType: descriptorToFqn(rawRetDesc),
      returnTypeDescriptor: rawRetDesc,
      params,
      paramDescriptors,
    };
  }

  // Parse Field names
  const fieldLookup: { classDesc: string; name: string; type: string; typeDescriptor: string }[] = new Array(fieldIdsSize);
  const fieldNames: string[] = new Array(fieldIdsSize);
  for (let i = 0; i < fieldIdsSize; i++) {
    const offPos = fieldIdsOff + i * 8;
    if (offPos + 8 > bytes.byteLength) break;
    const cIdx = view.getUint16(offPos, true);
    const tIdx = view.getUint16(offPos + 2, true);
    const nIdx = view.getUint32(offPos + 4, true);
    const cDesc = types[cIdx] ?? '';
    const fName = strings[nIdx] ?? `f_${i}`;
    const fTypeDesc = types[tIdx] ?? 'Ljava/lang/Object;';
    const fType = descriptorToFqn(fTypeDesc);
    fieldLookup[i] = { classDesc: cDesc, name: fName, type: fType, typeDescriptor: fTypeDesc };
    fieldNames[i] = `${descriptorToFqn(cDesc)}->${fName}`;
  }

  // Parse Method names
  const methodLookup: { classDesc: string; name: string; protoIdx: number }[] = new Array(methodIdsSize);
  const methodNames: string[] = new Array(methodIdsSize);
  const methodRefs: ResolvedMethodRef[] = new Array(methodIdsSize);
  for (let i = 0; i < methodIdsSize; i++) {
    const offPos = methodIdsOff + i * 8;
    if (offPos + 8 > bytes.byteLength) break;
    const cIdx = view.getUint16(offPos, true);
    const pIdx = view.getUint16(offPos + 2, true);
    const nIdx = view.getUint32(offPos + 4, true);
    const cDesc = types[cIdx] ?? '';
    const mName = strings[nIdx] ?? `m_${i}`;
    const proto = protos[pIdx] ?? {
      returnType: 'void',
      returnTypeDescriptor: 'V',
      params: [],
      paramDescriptors: [],
    };
    const fqnClass = descriptorToFqn(cDesc);
    const mappedClass = mapping?.classMap.get(fqnClass) ?? fqnClass;
    const mappedMethod = mapping?.memberMap.get(`${fqnClass}.${mName}`) ?? mName;
    methodLookup[i] = { classDesc: cDesc, name: mName, protoIdx: pIdx };
    methodNames[i] = `${fqnClass}->${mName}`;
    methodRefs[i] = {
      classDesc: cDesc,
      name: mName,
      fullDescriptor: `${cDesc}->${mName}(${proto.paramDescriptors.join('')})${proto.returnTypeDescriptor}`,
      displayName: `${mappedClass}.${mappedMethod}(${proto.params.join(', ')})`,
    };
  }

  const classes: DecompiledClassRecord[] = [];
  const cap = Math.min(classDefsSize, maxClasses);
  if (classDefsSize > maxClasses) {
    warnings.push(`Indexed first ${maxClasses} of ${classDefsSize} classes in ${dexFileName} for browser memory safety.`);
  }

  let totalMethods = 0;
  for (let i = 0; i < cap; i++) {
    const cPos = classDefsOff + i * 32;
    if (cPos + 32 > bytes.byteLength) break;
    const classIdx = view.getUint32(cPos, true);
    const accessFlags = view.getUint32(cPos + 4, true);
    const superclassIdx = view.getUint32(cPos + 8, true);
    const interfacesOff = view.getUint32(cPos + 12, true);
    const classDataOff = view.getUint32(cPos + 24, true);

    const descriptor = types[classIdx] ?? `Lunknown/Class${i};`;
    const fqn = descriptorToFqn(descriptor);
    const mappedFqn = mapping?.classMap.get(fqn) ?? fqn;
    const lastDot = mappedFqn.lastIndexOf('.');
    const packageName = lastDot >= 0 ? mappedFqn.slice(0, lastDot) : '';
    const simpleName = lastDot >= 0 ? mappedFqn.slice(lastDot + 1) : mappedFqn;
    const superClassDescriptor = superclassIdx !== 0xffffffff ? types[superclassIdx] ?? null : null;

    const interfaces: string[] = [];
    if (interfacesOff > 0 && interfacesOff + 4 <= bytes.byteLength) {
      const iCount = Math.min(view.getUint32(interfacesOff, true), 32);
      for (let j = 0; j < iCount; j++) {
        if (interfacesOff + 4 + j * 2 + 2 > bytes.byteLength) break;
        const ti = view.getUint16(interfacesOff + 4 + j * 2, true);
        interfaces.push(types[ti] ?? '');
      }
    }

    const fields: DecompiledFieldMetadata[] = [];
    const methods: DecompiledMethodMetadata[] = [];
    const stringConstants = new Set<string>();
    const classWarnings: string[] = [];
    let hasLineNumbers = false;

    const flagsList = formatAccessFlags(accessFlags, true);
    const smaliOut: string[] = [
      '# Disassembly (Smali bytecode representation — not original source)',
      `# Origin: ${dexFileName} (DEX v${version})`,
      `.class ${flagsList.join(' ')} ${descriptor}`.replace(/\s+/g, ' '),
      superClassDescriptor ? `.super ${superClassDescriptor}` : '',
      ...interfaces.map((iface) => `.implements ${iface}`),
      '',
    ].filter((l) => l !== '');

    const javaOut: string[] = [
      '/*',
      ' * Reconstructed / Decompiled Output — Not Original Source',
      ` * Origin: ${dexFileName} (DEX v${version})`,
      ` * Descriptor: ${descriptor}`,
      mapping?.classMap.has(fqn) ? ` * Remapped via R8/ProGuard mapping (original: ${fqn})` : '',
      isLikelyObfuscated(fqn) && !mapping?.classMap.has(fqn)
        ? ' * Notice: Short/obfuscated symbol detected; original name unavailable without mapping.txt.'
        : '',
      ' */',
      packageName ? `package ${packageName};` : '// (default package)',
      '',
      `${flagsList.join(' ')} ${flagsList.includes('interface') ? '' : 'class '}${simpleName}${
        superClassDescriptor && superClassDescriptor !== 'Ljava/lang/Object;'
          ? ` extends ${descriptorToFqn(superClassDescriptor)}`
          : ''
      }${interfaces.length > 0 ? ` implements ${interfaces.map(descriptorToFqn).join(', ')}` : ''} {`.replace(/\s+/g, ' '),
    ].filter((l) => l !== '');

    if (classDataOff > 0 && classDataOff < bytes.byteLength) {
      const posRef = { p: classDataOff };
      const staticFieldsSize = Math.min(readUleb128(bytes, posRef), maxMembersPerKind);
      const instanceFieldsSize = Math.min(readUleb128(bytes, posRef), maxMembersPerKind);
      const directMethodsSize = Math.min(readUleb128(bytes, posRef), maxMembersPerKind);
      const virtualMethodsSize = Math.min(readUleb128(bytes, posRef), maxMembersPerKind);

      let fieldIdx = 0;
      for (let f = 0; f < staticFieldsSize + instanceFieldsSize; f++) {
        const diff = readUleb128(bytes, posRef);
        const fFlags = readUleb128(bytes, posRef);
        if (f === staticFieldsSize) fieldIdx = 0;
        fieldIdx += diff;
        const fl = fieldLookup[fieldIdx];
        if (!fl) continue;
        const isStatic = f < staticFieldsSize;
        const mappedName = mapping?.memberMap.get(`${fqn}.${fl.name}`) ?? fl.name;
        const fFlagList = formatAccessFlags(fFlags, false);
        fields.push({
          name: fl.name,
          displayName: mappedName,
          type: fl.type,
          accessFlags: fFlagList,
          isStatic,
        });
        smaliOut.push(`.field ${fFlagList.join(' ')} ${fl.name}:${fl.typeDescriptor}`.replace(/\s+/g, ' '));
        javaOut.push(`    ${fFlagList.join(' ')} ${fl.type} ${mappedName};`.replace(/\s+/g, ' '));
      }

      if (fields.length > 0) {
        javaOut.push('');
        smaliOut.push('');
      }

      let methodIdx = 0;
      for (let m = 0; m < directMethodsSize + virtualMethodsSize; m++) {
        const diff = readUleb128(bytes, posRef);
        const mFlags = readUleb128(bytes, posRef);
        const codeOff = readUleb128(bytes, posRef);
        if (m === directMethodsSize) methodIdx = 0;
        methodIdx += diff;
        const ml = methodLookup[methodIdx];
        if (!ml) continue;
        const proto = protos[ml.protoIdx] ?? {
          returnType: 'void',
          returnTypeDescriptor: 'V',
          params: [],
          paramDescriptors: [],
        };
        const mappedName = mapping?.memberMap.get(`${fqn}.${ml.name}`) ?? ml.name;
        const mFlagList = formatAccessFlags(mFlags, false);
        const methodStableId = `${dexFileName}::${descriptor}->${ml.name}#${m}`;
        const disasm =
          codeOff > 0
            ? disassembleCodeItem(
                bytes,
                view,
                codeOff,
                strings,
                types,
                methodNames,
                fieldNames,
                methodRefs,
                methodStableId,
                codeLimits,
              )
            : {
                smaliLines: [],
                javaStatements: [],
                insnsCount: 0,
                hasDebugLines: false,
                warnings: [],
                callSites: [],
                unsupportedOpcodeCount: 0,
              };
        if (disasm.hasDebugLines) hasLineNumbers = true;
        for (const mw of disasm.warnings) {
          if (classWarnings.length < 12) {
            const tagged = `${mappedName}: ${mw}`;
            if (!classWarnings.includes(tagged)) classWarnings.push(tagged);
          }
        }

        // Collect string literals referenced in this method
        for (const sl of disasm.smaliLines) {
          const match = /const-string(?:\/jumbo)?\s+v\d+,\s+"([^"]*)"/.exec(sl);
          if (match && match[1]) stringConstants.add(match[1]);
        }

        const smaliLine = smaliOut.length + 1;
        const javaLine = javaOut.length + 1;

        smaliOut.push(
          `.method ${mFlagList.join(' ')} ${ml.name}(${proto.paramDescriptors.join('')})${proto.returnTypeDescriptor}`.replace(/\s+/g, ' '),
        );
        smaliOut.push(...disasm.smaliLines);
        smaliOut.push('.end method', '');

        const paramList = proto.params.map((p, idx) => `${p} p${idx}`).join(', ');
        javaOut.push(`    ${mFlagList.join(' ')} ${proto.returnType} ${mappedName}(${paramList}) {`.replace(/\s+/g, ' '));
        if (disasm.javaStatements.length === 0) {
          javaOut.push(mFlagList.includes('abstract') ? '        // abstract method' : '        // empty / native method body');
        } else {
          for (const stmt of disasm.javaStatements) {
            javaOut.push(`        ${stmt}`);
          }
        }
        javaOut.push('    }', '');

        methods.push({
          stableId: methodStableId,
          name: ml.name,
          displayName: mappedName,
          descriptor: `${descriptor}->${ml.name}(${proto.paramDescriptors.join('')})${proto.returnTypeDescriptor}`,
          accessFlags: mFlagList,
          returnType: proto.returnType,
          parameters: proto.params,
          codeOffset: codeOff > 0 ? codeOff : null,
          instructionCount: disasm.insnsCount,
          hasDebugLines: disasm.hasDebugLines,
          startLine: disasm.hasDebugLines ? javaLine : null,
          smaliLine,
          javaLine,
          isSyntheticOrObfuscated: mFlagList.includes('synthetic') || isLikelyObfuscated(ml.name),
          callSites: disasm.callSites,
        });
        totalMethods++;
      }
    }

    javaOut.push('}');

    classes.push({
      classId: `${dexFileName}::${descriptor}`,
      dexFileName,
      descriptor,
      packageName,
      simpleName,
      effectiveDisplayName: mappedFqn,
      superClassDescriptor,
      interfaces,
      accessFlags: flagsList,
      fields,
      methods,
      stringConstants: Array.from(stringConstants).slice(0, 60),
      hasLineNumbers,
      isObfuscated: isLikelyObfuscated(fqn),
      javaLikeCode: javaOut.join('\n'),
      smaliCode: smaliOut.join('\n'),
      warnings: classWarnings,
    });
  }

  const unsupportedClassCount = classes.filter((c) =>
    c.warnings.some((w) => w.includes('UNSUPPORTED_OPCODE')),
  ).length;
  if (unsupportedClassCount > 0) {
    warnings.push(
      `UNSUPPORTED_OPCODE: ${unsupportedClassCount} class(es) in ${dexFileName} contain unrecognized Dalvik opcodes preserved as raw units.`,
    );
  }

  return {
    classes,
    version,
    methodCount: totalMethods,
    stringCount: stringIdsSize,
    warnings,
  };
}

export interface ArscDecodeOptions {
  maxEntries?: number;
  maxEntriesPerType?: number;
  offset?: number;
}

export interface ArscParseResult {
  entries: DecodedResourceEntry[];
  idLookup: Map<number, string>;
  warnings: string[];
  totalScanned: number;
  truncated: boolean;
  nextOffset: number | null;
}

export interface DecompilerParserHooks {
  parseArsc?: (bytes: Uint8Array, options?: ArscDecodeOptions) => Promise<ArscParseResult> | ArscParseResult;
  parseDex?: (
    fileName: string,
    bytes: Uint8Array,
    mappingRawText: string | null,
  ) => Promise<ReturnType<typeof parseDexFile>> | ReturnType<typeof parseDexFile>;
  /** Optional pure-TS DEX decode cap overrides. */
  dexOptions?: DexDecodeOptions;
  /** Optional override for max decoded XML resource files per project (default 800, max 2000). */
  maxDecodedXmlFiles?: number;
  /** Optional Android native build bridge for automatic Google baksmali escalation on JS limits. */
  nativeBuildBridge?: NativeApkBuildBridge;
  /** Automatically route classes exceeding JS opcode/instruction limits to on-device baksmali (defaults to true when bridge is provided). */
  autoEscalateNativeBaksmali?: boolean;
}

export const DEFAULT_ARSC_MAX_ENTRIES = 25000;
export const DEFAULT_ARSC_MAX_PER_TYPE = 10000;
export const DEFAULT_MAX_DECODED_XML_FILES = 800;

/**
 * Decodes Android resources.arsc binary table (ResTable_header, global string pool, packages, types, entries).
 * Supports configurable pagination (`offset`, `maxEntries`, `maxEntriesPerType`) for large APKs.
 */
export function parseResourceTable(
  bytes: Uint8Array,
  options?: ArscDecodeOptions,
): ArscParseResult {
  const maxEntries = Math.max(1, Math.min(options?.maxEntries ?? DEFAULT_ARSC_MAX_ENTRIES, 50000));
  const maxEntriesPerType = Math.max(1, Math.min(options?.maxEntriesPerType ?? DEFAULT_ARSC_MAX_PER_TYPE, 50000));
  const offset = Math.max(0, options?.offset ?? 0);

  const entries: DecodedResourceEntry[] = [];
  const idLookup = new Map<number, string>();
  const warnings: string[] = [];

  if (bytes.byteLength < 12) {
    return { entries, idLookup, warnings: ['resources.arsc is too small.'], totalScanned: 0, truncated: false, nextOffset: null };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rootType = view.getUint16(0, true);
  if (rootType !== 0x0002) {
    return { entries, idLookup, warnings: ['Invalid resources.arsc table header.'], totalScanned: 0, truncated: false, nextOffset: null };
  }

  const rootHeaderSize = view.getUint16(2, true);
  const declaredTotal = view.getUint32(4, true);
  if (rootHeaderSize < 12 || rootHeaderSize > bytes.byteLength) {
    return {
      entries,
      idLookup,
      warnings: [`ARSC_HEADER_SIZE_INVALID: headerSize (${rootHeaderSize}) out of bounds.`],
      totalScanned: 0,
      truncated: false,
      nextOffset: null,
    };
  }
  if (declaredTotal > bytes.byteLength) {
    warnings.push(`ARSC_TRUNCATED: declared table size (${declaredTotal}) exceeds buffer (${bytes.byteLength}).`);
  }

  let pos = rootHeaderSize;
  const totalSize = Math.min(declaredTotal || bytes.byteLength, bytes.byteLength);
  let globalStrings: string[] = [];
  const unknownChunks = new Set<string>();
  let unresolvedRefCount = 0;
  let totalScanned = 0;
  let truncated = false;

  while (pos + 8 <= totalSize) {
    const chunkType = view.getUint16(pos, true);
    const headerSize = view.getUint16(pos + 2, true);
    const chunkSize = view.getUint32(pos + 4, true);
    if (chunkSize < 8 || headerSize < 8 || headerSize > chunkSize || pos + chunkSize > bytes.byteLength) {
      warnings.push(`ARSC_CHUNK_BOUNDS: malformed chunk 0x${chunkType.toString(16).padStart(4, '0')} at 0x${pos.toString(16)}.`);
      break;
    }

    if (chunkType === 0x0001 && globalStrings.length === 0) {
      const pool = decodeStringPool(bytes, pos);
      globalStrings = pool.strings;
      warnings.push(...pool.warnings.map((w) => `ARSC: ${w}`));
    } else if (chunkType === 0x0200 && pos + 288 <= bytes.byteLength) {
      // RES_TABLE_PACKAGE_TYPE
      const pkgId = view.getUint32(pos + 8, true);
      const typeStringsOff = view.getUint32(pos + 268, true);
      const keyStringsOff = view.getUint32(pos + 276, true);
      const pkgEnd = Math.min(pos + chunkSize, bytes.byteLength);

      let typeStrings: string[] = [];
      if (typeStringsOff > 0) {
        if (pos + typeStringsOff >= pkgEnd) {
          warnings.push(`ARSC_TYPE_POOL_BOUNDS: typeStringsOff (0x${typeStringsOff.toString(16)}) exceeds package chunk.`);
        } else {
          const tp = decodeStringPool(bytes, pos + typeStringsOff);
          typeStrings = tp.strings;
          warnings.push(...tp.warnings.map((w) => `ARSC typeStrings: ${w}`));
        }
      }

      let keyStrings: string[] = [];
      if (keyStringsOff > 0) {
        if (pos + keyStringsOff >= pkgEnd) {
          warnings.push(`ARSC_KEY_POOL_BOUNDS: keyStringsOff (0x${keyStringsOff.toString(16)}) exceeds package chunk.`);
        } else {
          const kp = decodeStringPool(bytes, pos + keyStringsOff);
          keyStrings = kp.strings;
          warnings.push(...kp.warnings.map((w) => `ARSC keyStrings: ${w}`));
        }
      }

      let innerPos = pos + headerSize;
      while (innerPos + 8 <= pkgEnd) {
        const iType = view.getUint16(innerPos, true);
        const iHeaderSize = view.getUint16(innerPos + 2, true);
        const iChunkSize = view.getUint32(innerPos + 4, true);
        if (iChunkSize < 8 || iHeaderSize < 8 || iHeaderSize > iChunkSize || innerPos + iChunkSize > pkgEnd) {
          warnings.push(`ARSC_INNER_CHUNK_BOUNDS: malformed chunk 0x${iType.toString(16).padStart(4, '0')} at 0x${innerPos.toString(16)}.`);
          break;
        }

        if (iType === 0x0201 && innerPos + 20 <= pkgEnd) {
          // RES_TABLE_TYPE_TYPE (supports standard 32-bit offsets, FLAG_SPARSE 0x01, and FLAG_OFFSET16 0x02)
          const typeId = bytes[innerPos + 8];
          const typeFlags = bytes[innerPos + 9];
          const rawEntryCount = view.getUint32(innerPos + 12, true);
          const entryCount = Math.min(rawEntryCount, maxEntriesPerType);
          if (rawEntryCount > maxEntriesPerType) {
            truncated = true;
          }
          const entriesStart = view.getUint32(innerPos + 16, true);
          const typeName = typeStrings[typeId - 1] ?? `type_${typeId}`;

          const isSparse = (typeFlags & 0x01) !== 0;
          const isOffset16 = (typeFlags & 0x02) !== 0;

          // Read locale, density, and SDK qualifiers from ResTable_config when available
          const qualParts: string[] = [];
          const configSize = iHeaderSize >= 24 && innerPos + 24 <= pkgEnd
            ? view.getUint32(innerPos + 20, true)
            : 0;
          if (configSize >= 12 && innerPos + 30 <= pkgEnd) {
            const lang0 = bytes[innerPos + 28];
            const lang1 = bytes[innerPos + 29];
            if (lang0 >= 0x61 && lang0 <= 0x7a && lang1 >= 0x61 && lang1 <= 0x7a) {
              qualParts.push(String.fromCharCode(lang0, lang1));
            }
          }
          if (configSize >= 16 && innerPos + 36 <= pkgEnd) {
            const density = view.getUint16(innerPos + 34, true);
            if (density === 120) qualParts.push('ldpi');
            else if (density === 160) qualParts.push('mdpi');
            else if (density === 240) qualParts.push('hdpi');
            else if (density === 320) qualParts.push('xhdpi');
            else if (density === 480) qualParts.push('xxhdpi');
            else if (density === 640) qualParts.push('xxxhdpi');
            else if (density > 0 && density < 0xfffe) qualParts.push(`${density}dpi`);
          }
          if (configSize >= 28 && innerPos + 46 <= pkgEnd) {
            const sdkVersion = view.getUint16(innerPos + 44, true);
            if (sdkVersion > 0) qualParts.push(`v${sdkVersion}`);
          }
          const qualifier = qualParts.length > 0 ? qualParts.join('-') : 'default';

          const offsetsStart = innerPos + iHeaderSize;
          for (let slot = 0; slot < entryCount; slot++) {
            let eIdx = slot;
            let entryRel = 0xffffffff;

            if (isSparse) {
              const pairPos = offsetsStart + slot * 4;
              if (pairPos + 4 > pkgEnd) break;
              eIdx = view.getUint16(pairPos, true);
              const off16 = view.getUint16(pairPos + 2, true);
              entryRel = off16 === 0xffff ? 0xffffffff : off16 * 4;
            } else if (isOffset16) {
              const offPos = offsetsStart + slot * 2;
              if (offPos + 2 > pkgEnd) break;
              const off16 = view.getUint16(offPos, true);
              entryRel = off16 === 0xffff ? 0xffffffff : off16 * 4;
            } else {
              const offPos = offsetsStart + slot * 4;
              if (offPos + 4 > pkgEnd) break;
              entryRel = view.getUint32(offPos, true);
            }

            if (entryRel === 0xffffffff) continue;
            const ePos = innerPos + entriesStart + entryRel;
            if (ePos + 8 > pkgEnd) continue;

            const eSize = view.getUint16(ePos, true);
            const eFlags = view.getUint16(ePos + 2, true);
            const keyIdx = view.getUint32(ePos + 4, true);
            const keyName = keyStrings[keyIdx] ?? `res_${eIdx}`;
            const resId = ((pkgId & 0xff) << 24) | ((typeId & 0xff) << 16) | (eIdx & 0xffff);
            const resIdHex = `0x${(resId >>> 0).toString(16).padStart(8, '0')}`;
            // Always populate idLookup so cross-references resolve even across paginated windows.
            idLookup.set(resId >>> 0, `@${typeName}/${keyName}`);

            const currentIndex = totalScanned++;
            if (currentIndex < offset) continue;
            if (entries.length >= maxEntries) {
              truncated = true;
              continue;
            }

            if ((eFlags & 0x0001) !== 0) {
              entries.push({
                resourceIdHex: resIdHex,
                type: typeName,
                name: keyName,
                qualifier,
                value: '(complex style/bag entry)',
                isFilePath: false,
              });
            } else if (ePos + eSize + 8 <= pkgEnd) {
              const vType = bytes[ePos + eSize + 3];
              const vData = view.getUint32(ePos + eSize + 4, true);
              let value = `0x${(vData >>> 0).toString(16)}`;
              let isFilePath = false;

              if (vType === 0x03) {
                value = globalStrings[vData] ?? '';
                if (value.startsWith('res/')) isFilePath = true;
              } else if (vType === 0x01) {
                const resolved = idLookup.get(vData >>> 0);
                if (resolved) {
                  value = resolved;
                } else {
                  unresolvedRefCount++;
                  value = `@0x${(vData >>> 0).toString(16).padStart(8, '0')} (unresolved)`;
                }
              } else if (vType === 0x10) {
                value = String(vData | 0);
              } else if (vType === 0x12) {
                value = vData !== 0 ? 'true' : 'false';
              } else if (vType >= 0x1c && vType <= 0x1f) {
                value = `#${(vData >>> 0).toString(16).padStart(8, '0').toUpperCase()}`;
              }

              entries.push({
                resourceIdHex: resIdHex,
                type: typeName,
                name: keyName,
                qualifier,
                value,
                isFilePath,
              });
            }
          }
        } else if (iType !== 0x0202 && iType !== 0x0203 && iType !== 0x0000) {
          unknownChunks.add(`0x${iType.toString(16).padStart(4, '0')}`);
        }
        innerPos += iChunkSize;
      }
    } else if (chunkType !== 0x0000) {
      unknownChunks.add(`0x${chunkType.toString(16).padStart(4, '0')}`);
    }

    pos += chunkSize;
  }

  const nextOffset = offset + entries.length < totalScanned ? offset + entries.length : null;

  if (unknownChunks.size > 0) {
    warnings.push(`UNKNOWN_ARSC_CHUNK: skipped unrecognized chunk type(s): ${Array.from(unknownChunks).sort().join(', ')}.`);
  }
  if (unresolvedRefCount > 0) {
    warnings.push(`ARSC_UNRESOLVED_REFS: ${unresolvedRefCount} resource reference(s) remained unresolved.`);
  }
  if (truncated || nextOffset !== null) {
    warnings.push(
      `ARSC_TRUNCATED: resources.arsc decoded ${entries.length.toLocaleString()} of ${totalScanned.toLocaleString()}+ entries (browser cap ${maxEntries.toLocaleString()}).`,
    );
  }

  return { entries, idLookup, warnings, totalScanned, truncated: truncated || nextOffset !== null, nextOffset };
}

export async function runDecompilation(
  project: InspectorProject,
  extraction: ExtractionReport,
  activeMapping: MappingFileRecord | null,
  limits: SecurityLimits,
  forceRerun: boolean,
  onProgress: (percent: number, detail: string) => void,
  parsers?: DecompilerParserHooks,
): Promise<DecompilerProjectData> {
  const providerId = 'builtin_pure_kotlin_dex_ts';
  const providerVersion = '1.2.0';

  const cacheKeyInput = JSON.stringify({
    extractionVersion: extraction.extractionVersion,
    providerId,
    providerVersion,
    maxApk: limits.maxApkSizeBytes,
    mappingSha: activeMapping?.sha256Hex ?? 'none',
  });
  const cacheKey = await sha256HexString(cacheKeyInput);

  if (!forceRerun) {
    const existing = await localStore.getDecompilerData(project.id);
    if (existing && existing.job.cacheKey === cacheKey) {
      return {
        ...existing,
        job: { ...existing.job, cacheHit: true },
      };
    }
  }

  onProgress(10, 'Decoding resources.arsc table…');
  const arscBytes = await localStore.getExtractedEntry(project.id, 'resources.arsc');
  const resResult: ArscParseResult = arscBytes
    ? await (parsers?.parseArsc
        ? parsers.parseArsc(arscBytes, { maxEntries: DEFAULT_ARSC_MAX_ENTRIES, maxEntriesPerType: DEFAULT_ARSC_MAX_PER_TYPE })
        : parseResourceTable(arscBytes, { maxEntries: DEFAULT_ARSC_MAX_ENTRIES, maxEntriesPerType: DEFAULT_ARSC_MAX_PER_TYPE }))
    : {
        entries: [],
        idLookup: new Map<number, string>(),
        warnings: [
          'ARSC_NOT_STORED: resources.arsc was not found in extracted browser storage. Re-extract the APK to prioritize resources.arsc ahead of generic assets.',
        ],
        totalScanned: 0,
        truncated: false,
        nextOffset: null,
      };

  const mappingRawText = activeMapping?.rawText ?? null;
  const mapping = mappingRawText && !parsers?.parseDex ? parseProguardMapping(mappingRawText) : null;

  const dexEntries = extraction.artifacts.filter(
    (a) => a.category === 'DEX' && a.storedContent,
  );
  const allClasses: DecompiledClassRecord[] = [];
  const dexVersions: DecompilerProjectData['dexVersions'] = [];
  const nativeBaksmaliPages: NonNullable<DecompilerProjectData['nativeBaksmaliPages']> = [];
  const warnings: string[] = [...resResult.warnings];
  const decodeFailures: EntryDecodeFailureInput[] = [];
  const decodedPaths = new Set<string>();
  if (arscBytes) {
    decodedPaths.add('resources.arsc');
    if (resResult.warnings.length > 0) {
      decodeFailures.push({
        normalizedPath: 'resources.arsc',
        severity: 'partial',
        reason: resResult.warnings[0]!,
      });
    }
  } else {
    decodeFailures.push({
      normalizedPath: 'resources.arsc',
      severity: 'unsupported',
      reason: 'resources.arsc was not extracted into browser storage.',
    });
  }
  let totalMethods = 0;

  for (let i = 0; i < dexEntries.length; i++) {
    const entry = dexEntries[i];
    const cleanPath = entry.archivePath;
    onProgress(
      20 + Math.round(((i + 1) / Math.max(1, dexEntries.length)) * 55),
      `Disassembling ${cleanPath}…`,
    );
    const dexBytes = await localStore.getExtractedEntry(project.id, cleanPath);
    if (!dexBytes) continue;
    const parsed = await (parsers?.parseDex
      ? parsers.parseDex(cleanPath, dexBytes, mappingRawText)
      : parseDexFile(cleanPath, dexBytes, mapping, parsers?.dexOptions));
    const dexWarnings = [...parsed.warnings];
    const escalationNeed = findClassesNeedingNativeBaksmali(parsed.classes);
    if (
      escalationNeed.affectedDescriptors.length > 0 &&
      parsers?.nativeBuildBridge &&
      parsers.autoEscalateNativeBaksmali !== false
    ) {
      onProgress(
        20 + Math.round(((i + 1) / Math.max(1, dexEntries.length)) * 55),
        `Escalating ${cleanPath} (${escalationNeed.affectedDescriptors.length} class(es)) to on-device baksmali…`,
      );
      const esc = await tryRouteDecompileToNativeBaksmali({
        projectId: project.id,
        dexFileName: cleanPath,
        dexBytes,
        classDescriptors: escalationNeed.affectedDescriptors,
        nativeBridge: parsers.nativeBuildBridge,
      });
      if (esc.escalated && esc.smaliByDescriptor) {
        let hydratedCount = 0;
        for (const cls of parsed.classes) {
          const fullSmali = esc.smaliByDescriptor[cls.descriptor];
          if (typeof fullSmali === 'string' && fullSmali.trim().length > 0) {
            cls.smaliCode = fullSmali;
            cls.warnings = cls.warnings.filter(
              (w) => !/UNSUPPORTED_OPCODE|truncated/i.test(w),
            );
            cls.warnings.push('NATIVE_BAKSMALI_HYDRATED: Full Smali loaded from on-device Google baksmali.');
            hydratedCount += 1;
          }
        }
        dexWarnings.push(
          `NATIVE_BAKSMALI_ESCALATED: ${esc.note}${hydratedCount > 0 ? ` Hydrated ${hydratedCount} class(es) with full Smali.` : ''}`,
        );
        if (esc.outputDirRelativePath && esc.totalDiscoveredSmaliFiles !== undefined) {
          const pageHydrated = esc.hydratedCount ?? hydratedCount;
          nativeBaksmaliPages.push({
            dexFileName: cleanPath,
            snapshotId: esc.snapshotId ?? 'baksmali_auto',
            outputDirRelativePath: esc.outputDirRelativePath,
            hydratedCount: pageHydrated,
            totalDiscovered: esc.totalDiscoveredSmaliFiles,
            hasMore: Boolean(esc.truncatedHydration && esc.totalDiscoveredSmaliFiles > pageHydrated),
            nextOffset: pageHydrated,
          });
        }
      } else {
        dexWarnings.push(
          esc.escalated
            ? `NATIVE_BAKSMALI_ESCALATED: ${esc.note}`
            : `NATIVE_BAKSMALI_HINT: ${esc.reason} — ${esc.note}`,
        );
      }
    }
    allClasses.push(...parsed.classes);
    totalMethods += parsed.methodCount;
    warnings.push(...dexWarnings);
    decodedPaths.add(cleanPath);
    if (dexWarnings.length > 0) {
      const hasFatal = dexWarnings.some((w) => /INVALID|BOUNDS|UNSUPPORTED_VERSION/i.test(w));
      decodeFailures.push({
        normalizedPath: cleanPath,
        severity: hasFatal ? 'unsupported' : 'partial',
        reason: dexWarnings[0]!,
      });
    }
    dexVersions.push({
      dexFileName: cleanPath,
      version: parsed.version,
      classCount: parsed.classes.length,
      methodCount: parsed.methodCount,
      stringCount: parsed.stringCount,
      warnings: dexWarnings,
    });
    await new Promise((r) => setTimeout(r, 0));
  }

  // Decode XML documents (AndroidManifest + res/**/*.xml)
  onProgress(82, 'Decoding binary XML resources & layouts…');
  const xmlDocuments: { path: string; content: string; type: string }[] = [];
  if (extraction.manifestOverview) {
    xmlDocuments.push({
      path: 'AndroidManifest.xml',
      content: extraction.manifestOverview.decodedXml,
      type: 'manifest',
    });
  }
  const allXmlEntries = extraction.artifacts
    .filter((a) => (a.category === 'LAYOUTS' || a.category === 'RESOURCES') && a.archivePath.endsWith('.xml') && a.storedContent);
  const maxXmlFiles = Math.max(
    1,
    Math.min(parsers?.maxDecodedXmlFiles ?? DEFAULT_MAX_DECODED_XML_FILES, 2_000),
  );
  const xmlEntries = allXmlEntries.slice(0, maxXmlFiles);
  if (allXmlEntries.length > maxXmlFiles) {
    warnings.push(
      `XML_DECODE_CAP: decoded first ${maxXmlFiles} of ${allXmlEntries.length} XML files to protect browser memory.`,
    );
  }

  for (const xe of xmlEntries) {
    const bytes = await localStore.getExtractedEntry(project.id, xe.archivePath);
    if (!bytes) continue;
    const decoded = decodeBinaryXmlToString(bytes, resResult.idLookup);
    if (decoded.warnings.length > 0) {
      warnings.push(...decoded.warnings.slice(0, 3).map((w) => `${xe.archivePath}: ${w}`));
      decodeFailures.push({
        normalizedPath: xe.archivePath,
        severity: 'partial',
        reason: decoded.warnings[0]!,
      });
    }
    decodedPaths.add(xe.archivePath);
    xmlDocuments.push({
      path: xe.archivePath,
      content: decoded.xml,
      type: xe.category === 'LAYOUTS' ? 'layout' : 'resource_xml',
    });
  }

  if (extraction.manifestOverview) {
    decodedPaths.add('AndroidManifest.xml');
  }

  const categoryCounts: Record<ApkEntryCategory, number> = {
    MANIFEST: 0,
    RESOURCES_ARSC: 0,
    DEX: 0,
    NATIVE_LIB: 0,
    RES_XML: 0,
    RES_OTHER: 0,
    ASSET: 0,
    SIGNATURE_META: 0,
    META_INF_OTHER: 0,
    KOTLIN_METADATA: 0,
    OTHER: 0,
  };
  const inventoryEntries: ApkInventoryEntry[] = [];
  const dexPaths: string[] = [];
  const nativeAbis = new Set<string>();
  const signatureMetaPaths: string[] = [];
  const preservedMetaInfPaths: string[] = [];
  let totalCompressedBytes = 0;
  let totalUncompressedBytes = 0;
  for (const art of extraction.artifacts) {
    const cls = classifyApkEntry(art.archivePath);
    categoryCounts[cls.category] += 1;
    if (cls.category === 'DEX') dexPaths.push(cls.normalizedPath);
    if (cls.abi) nativeAbis.add(cls.abi);
    if (cls.isSignatureMeta) signatureMetaPaths.push(cls.normalizedPath);
    else if (cls.category === 'META_INF_OTHER') preservedMetaInfPaths.push(cls.normalizedPath);
    const comp = typeof art.compressedSize === 'number' ? art.compressedSize : 0;
    const uncomp = typeof art.byteSize === 'number' ? art.byteSize : 0;
    totalCompressedBytes += comp;
    totalUncompressedBytes += uncomp;
    inventoryEntries.push({
      ...cls,
      compressionMethod: 8,
      isStored: false,
      crc32: 0,
      compressedSize: comp,
      uncompressedSize: uncomp,
      localHeaderOffset: 0,
      requiredAlignmentBytes: cls.category === 'NATIVE_LIB' ? 16384 : 4,
    });
  }
  const inventory: ApkInventorySuccess = {
    ok: true,
    targetApi: 35,
    entryCount: inventoryEntries.length,
    totalCompressedBytes,
    totalUncompressedBytes,
    dexPaths,
    nativeAbis: Array.from(nativeAbis).sort(),
    signatureMetaPaths,
    preservedMetaInfPaths,
    categoryCounts,
    entries: inventoryEntries,
    inventoryDigestSha256: cacheKey,
  };
  const baseLedger = buildDecompilationCompletenessLedger({
    projectId: project.id,
    sourceApkSha256: project.fileMetadata.sha256Hex ?? cacheKey,
    inventory,
    decodedPaths,
    dexVersions: dexVersions.map((d) => d.version),
  });
  const completenessLedger = recordEntryDecodeFailures(baseLedger, decodeFailures);

  const job: DecompilationJobSummary = {
    jobId: `dec_${Date.now().toString(36)}`,
    projectId: project.id,
    cacheKey,
    providerId,
    providerVersion,
    extractionVersion: extraction.extractionVersion,
    activeMappingSha256: activeMapping?.sha256Hex ?? null,
    status: warnings.length > 0 ? 'PARTIALLY_COMPLETED' : 'COMPLETED',
    completedAtEpochMs: Date.now(),
    totalDexCount: dexEntries.length,
    totalClassCount: allClasses.length,
    decompiledClassCount: allClasses.length,
    totalMethodCount: totalMethods,
    decodedResourceCount: resResult.entries.length,
    cacheHit: false,
    warnings,
  };

  const result: DecompilerProjectData = {
    job,
    classes: allClasses,
    resources: resResult.entries,
    xmlDocuments,
    dexVersions,
    completenessLedger,
    ...(nativeBaksmaliPages.length > 0 ? { nativeBaksmaliPages } : {}),
  };

  await localStore.saveDecompilerData(project.id, result);
  onProgress(100, 'Decompilation cached.');
  return result;
}

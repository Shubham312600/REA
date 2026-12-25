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
import { sha256Hex, sha256HexString } from '../core/security';
import { localStore } from '../core/storage';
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
): {
  smaliLines: string[];
  javaStatements: string[];
  insnsCount: number;
  hasDebugLines: boolean;
  warnings: string[];
  callSites: StaticCallSiteMetadata[];
} {
  const smaliLines: string[] = [];
  const javaStatements: string[] = [];
  const warnings: string[] = [];
  const callSites: StaticCallSiteMetadata[] = [];

  if (codeOff <= 0 || codeOff + 16 > bytes.byteLength) {
    return { smaliLines, javaStatements, insnsCount: 0, hasDebugLines: false, warnings, callSites };
  }

  const regs = view.getUint16(codeOff, true);
  const debugInfoOff = view.getUint32(codeOff + 8, true);
  const insnsSize = view.getUint32(codeOff + 12, true);
  const insnsStart = codeOff + 16;
  const maxWords = Math.min(insnsSize, Math.floor((bytes.byteLength - insnsStart) / 2), 600);

  smaliLines.push(`    .registers ${regs}`);
  if (debugInfoOff > 0 && debugInfoOff < bytes.byteLength) {
    smaliLines.push(`    .line 1`);
  }

  let pc = 0;
  let emitted = 0;
  while (pc < maxWords && emitted < 80) {
    const pos = insnsStart + pc * 2;
    const unit = view.getUint16(pos, true);
    const op = unit & 0xff;
    const addr = pc.toString(16).padStart(4, '0');

    // Core Dalvik opcodes & pseudo-instruction payloads
    if (unit === 0x0100 && pc + 2 <= maxWords) {
      // packed-switch-payload: ident(1) + size(1) + first_key(2) + targets(size * 2)
      const payloadSize = view.getUint16(pos + 2, true);
      const unitLen = payloadSize * 2 + 4;
      smaliLines.push(`    @${addr}: .packed-switch-payload (${payloadSize} entries, ${unitLen} units)`);
      javaStatements.push(`/* packed-switch table (${payloadSize} entries) */`);
      pc += Math.min(unitLen, maxWords - pc);
    } else if (unit === 0x0200 && pc + 2 <= maxWords) {
      // sparse-switch-payload: ident(1) + size(1) + keys(size * 2) + targets(size * 2)
      const payloadSize = view.getUint16(pos + 2, true);
      const unitLen = payloadSize * 4 + 2;
      smaliLines.push(`    @${addr}: .sparse-switch-payload (${payloadSize} entries, ${unitLen} units)`);
      javaStatements.push(`/* sparse-switch table (${payloadSize} entries) */`);
      pc += Math.min(unitLen, maxWords - pc);
    } else if (unit === 0x0300 && pc + 4 <= maxWords) {
      // fill-array-data-payload: ident(1) + element_width(1) + size(2) + data((size * width + 1) / 2)
      const elemWidth = view.getUint16(pos + 2, true);
      const elemCount = view.getUint32(pos + 4, true);
      const dataUnits = elemWidth > 0 ? Math.floor((elemCount * elemWidth + 1) / 2) : 0;
      const unitLen = dataUnits + 4;
      smaliLines.push(`    @${addr}: .fill-array-data-payload (width=${elemWidth}, count=${elemCount})`);
      javaStatements.push(`/* fill-array-data payload (${elemCount} elements) */`);
      pc += Math.min(Math.max(unitLen, 4), maxWords - pc);
    } else if (op === 0x00) {
      smaliLines.push(`    @${addr}: nop`);
      pc += 1;
    } else if (op === 0x0e) {
      smaliLines.push(`    @${addr}: return-void`);
      javaStatements.push('return;');
      pc += 1;
    } else if (op === 0x0f || op === 0x10 || op === 0x11) {
      const vA = (unit >> 8) & 0xff;
      smaliLines.push(`    @${addr}: return v${vA}`);
      javaStatements.push(`return v${vA};`);
      pc += 1;
    } else if (op === 0x12) {
      const vA = (unit >> 8) & 0xf;
      let lit = (unit >> 12) & 0xf;
      if (lit >= 8) lit -= 16;
      smaliLines.push(`    @${addr}: const/4 v${vA}, ${lit}`);
      javaStatements.push(`int v${vA} = ${lit};`);
      pc += 1;
    } else if (op === 0x13 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const lit = view.getInt16(pos + 2, true);
      smaliLines.push(`    @${addr}: const/16 v${vA}, ${lit}`);
      javaStatements.push(`int v${vA} = ${lit};`);
      pc += 2;
    } else if (op === 0x14 && pc + 2 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const lit = view.getInt32(pos + 2, true);
      smaliLines.push(`    @${addr}: const v${vA}, 0x${(lit >>> 0).toString(16)}`);
      javaStatements.push(`int v${vA} = 0x${(lit >>> 0).toString(16)};`);
      pc += 3;
    } else if (op === 0x1a && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const sIdx = view.getUint16(pos + 2, true);
      const sVal = (strings[sIdx] ?? '').replace(/\n/g, '\\n').replace(/"/g, '\\"').slice(0, 64);
      smaliLines.push(`    @${addr}: const-string v${vA}, "${sVal}"`);
      javaStatements.push(`String v${vA} = "${sVal}";`);
      pc += 2;
    } else if (op === 0x1b && pc + 2 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const sIdx = view.getUint32(pos + 2, true);
      const sVal = (strings[sIdx] ?? '').replace(/\n/g, '\\n').replace(/"/g, '\\"').slice(0, 64);
      smaliLines.push(`    @${addr}: const-string/jumbo v${vA}, "${sVal}"`);
      javaStatements.push(`String v${vA} = "${sVal}";`);
      pc += 3;
    } else if (op === 0x1c && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const tIdx = view.getUint16(pos + 2, true);
      const tVal = types[tIdx] ?? `type_${tIdx}`;
      smaliLines.push(`    @${addr}: const-class v${vA}, ${tVal}`);
      javaStatements.push(`Class<?> v${vA} = ${descriptorToFqn(tVal)}.class;`);
      pc += 2;
    } else if (op === 0x22 && pc + 1 < maxWords) {
      const vA = (unit >> 8) & 0xff;
      const tIdx = view.getUint16(pos + 2, true);
      const tVal = types[tIdx] ?? `type_${tIdx}`;
      smaliLines.push(`    @${addr}: new-instance v${vA}, ${tVal}`);
      javaStatements.push(`Object v${vA} = new ${descriptorToFqn(tVal)}();`);
      pc += 2;
    } else if (op >= 0x52 && op <= 0x6d && pc + 1 < maxWords) {
      const fIdx = view.getUint16(pos + 2, true);
      const fVal = fieldNames[fIdx] ?? `field_${fIdx}`;
      const isPut = (op >= 0x59 && op <= 0x5f) || (op >= 0x67 && op <= 0x6d);
      smaliLines.push(`    @${addr}: ${isPut ? 'sput/iput' : 'sget/iget'} ${fVal}`);
      javaStatements.push(isPut ? `${fVal} = /* register */;` : `/* reg */ = ${fVal};`);
      pc += 2;
    } else if (op >= 0x6e && op <= 0x72 && pc + 2 < maxWords) {
      const mIdx = view.getUint16(pos + 2, true);
      const mVal = methodNames[mIdx] ?? `method_${mIdx}`;
      const mn =
        op === 0x6e
          ? 'invoke-virtual'
          : op === 0x6f
          ? 'invoke-super'
          : op === 0x70
          ? 'invoke-direct'
          : op === 0x71
          ? 'invoke-static'
          : 'invoke-interface';
      const invokeKind: CallInvokeKind =
        op === 0x6e
          ? 'INVOKE_VIRTUAL'
          : op === 0x6f
          ? 'INVOKE_SUPER'
          : op === 0x70
          ? 'INVOKE_DIRECT'
          : op === 0x71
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
      javaStatements.push(`${mVal.replace(/->/, '.')}(...);`);
      pc += 3;
    } else if (op >= 0x28 && op <= 0x2a) {
      smaliLines.push(`    @${addr}: goto label_${addr}`);
      javaStatements.push(`// goto label_${addr}`);
      pc += op === 0x28 ? 1 : op === 0x29 ? 2 : 3;
    } else if (op === 0x27) {
      const vA = (unit >> 8) & 0xff;
      smaliLines.push(`    @${addr}: throw v${vA}`);
      javaStatements.push(`throw v${vA};`);
      pc += 1;
    } else if (op === 0x0a || op === 0x0b || op === 0x0c) {
      const vA = (unit >> 8) & 0xff;
      smaliLines.push(`    @${addr}: move-result v${vA}`);
      pc += 1;
    } else if (op === 0x01 || op === 0x04 || op === 0x07) {
      const vA = (unit >> 8) & 0xf;
      const vB = (unit >> 12) & 0xf;
      smaliLines.push(`    @${addr}: move v${vA}, v${vB}`);
      pc += 1;
    } else {
      smaliLines.push(`    @${addr}: op_0x${op.toString(16).padStart(2, '0')} ; raw=0x${unit.toString(16).padStart(4, '0')}`);
      pc += 1;
    }
    emitted++;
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
  };
}

export function parseDexFile(
  dexFileName: string,
  bytes: Uint8Array,
  mapping?: ProguardMapping | null,
  maxClasses = 400,
): {
  classes: DecompiledClassRecord[];
  version: string;
  methodCount: number;
  stringCount: number;
  warnings: string[];
} {
  const warnings: string[] = [];
  if (bytes.byteLength < 112) {
    return {
      classes: [],
      version: 'invalid',
      methodCount: 0,
      stringCount: 0,
      warnings: [`${dexFileName} is smaller than a valid DEX header (112 bytes).`],
    };
  }

  const magic = utf8Decoder.decode(bytes.subarray(0, 8));
  if (!magic.startsWith('dex\n')) {
    return {
      classes: [],
      version: 'invalid',
      methodCount: 0,
      stringCount: 0,
      warnings: [`${dexFileName} has invalid DEX magic header.`],
    };
  }

  const version = magic.slice(4, 7).trim();
  if (!['035', '037', '038', '039', '040'].includes(version)) {
    warnings.push(`DEX_UNSUPPORTED_VERSION: ${version} (best-effort parse)`);
  }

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

  // Parse Protos (simplified)
  const protos: { returnType: string; params: string[] }[] = new Array(protoIdsSize);
  for (let i = 0; i < protoIdsSize; i++) {
    const offPos = protoIdsOff + i * 12;
    if (offPos + 12 > bytes.byteLength) break;
    const retTypeIdx = view.getUint32(offPos + 4, true);
    const paramsOff = view.getUint32(offPos + 8, true);
    const params: string[] = [];
    if (paramsOff > 0 && paramsOff + 4 <= bytes.byteLength) {
      const count = Math.min(view.getUint32(paramsOff, true), 32);
      for (let j = 0; j < count; j++) {
        if (paramsOff + 4 + j * 2 + 2 > bytes.byteLength) break;
        const tIdx = view.getUint16(paramsOff + 4 + j * 2, true);
        params.push(descriptorToFqn(types[tIdx] ?? 'Ljava/lang/Object;'));
      }
    }
    protos[i] = {
      returnType: descriptorToFqn(types[retTypeIdx] ?? 'V'),
      params,
    };
  }

  // Parse Field names
  const fieldLookup: { classDesc: string; name: string; type: string }[] = new Array(fieldIdsSize);
  const fieldNames: string[] = new Array(fieldIdsSize);
  for (let i = 0; i < fieldIdsSize; i++) {
    const offPos = fieldIdsOff + i * 8;
    if (offPos + 8 > bytes.byteLength) break;
    const cIdx = view.getUint16(offPos, true);
    const tIdx = view.getUint16(offPos + 2, true);
    const nIdx = view.getUint32(offPos + 4, true);
    const cDesc = types[cIdx] ?? '';
    const fName = strings[nIdx] ?? `f_${i}`;
    const fType = descriptorToFqn(types[tIdx] ?? 'Ljava/lang/Object;');
    fieldLookup[i] = { classDesc: cDesc, name: fName, type: fType };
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
    const proto = protos[pIdx] ?? { returnType: 'void', params: [] };
    const fqnClass = descriptorToFqn(cDesc);
    const mappedClass = mapping?.classMap.get(fqnClass) ?? fqnClass;
    const mappedMethod = mapping?.memberMap.get(`${fqnClass}.${mName}`) ?? mName;
    methodLookup[i] = { classDesc: cDesc, name: mName, protoIdx: pIdx };
    methodNames[i] = `${fqnClass}->${mName}`;
    methodRefs[i] = {
      classDesc: cDesc,
      name: mName,
      fullDescriptor: `${cDesc}->${mName}(${proto.params.join(',')})${proto.returnType}`,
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
      const staticFieldsSize = Math.min(readUleb128(bytes, posRef), 200);
      const instanceFieldsSize = Math.min(readUleb128(bytes, posRef), 200);
      const directMethodsSize = Math.min(readUleb128(bytes, posRef), 200);
      const virtualMethodsSize = Math.min(readUleb128(bytes, posRef), 200);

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
        smaliOut.push(`.field ${fFlagList.join(' ')} ${fl.name}:${fl.type}`.replace(/\s+/g, ' '));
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
        const proto = protos[ml.protoIdx] ?? { returnType: 'void', params: [] };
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
              )
            : { smaliLines: [], javaStatements: [], insnsCount: 0, hasDebugLines: false, warnings: [], callSites: [] };
        if (disasm.hasDebugLines) hasLineNumbers = true;

        // Collect string literals referenced in this method
        for (const sl of disasm.smaliLines) {
          const match = /const-string(?:\/jumbo)?\s+v\d+,\s+"([^"]*)"/.exec(sl);
          if (match && match[1]) stringConstants.add(match[1]);
        }

        const smaliLine = smaliOut.length + 1;
        const javaLine = javaOut.length + 1;

        smaliOut.push(`.method ${mFlagList.join(' ')} ${ml.name}(${proto.params.join(', ')}):${proto.returnType}`.replace(/\s+/g, ' '));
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
          descriptor: `${descriptor}->${ml.name}(${proto.params.join(',')})${proto.returnType}`,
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

  return {
    classes,
    version,
    methodCount: totalMethods,
    stringCount: stringIdsSize,
    warnings,
  };
}

/**
 * Decodes Android resources.arsc binary table (ResTable_header, global string pool, packages, types, entries).
 */
export function parseResourceTable(bytes: Uint8Array): {
  entries: DecodedResourceEntry[];
  idLookup: Map<number, string>;
  warnings: string[];
} {
  const entries: DecodedResourceEntry[] = [];
  const idLookup = new Map<number, string>();
  const warnings: string[] = [];

  if (bytes.byteLength < 12) {
    return { entries, idLookup, warnings: ['resources.arsc is too small.'] };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rootType = view.getUint16(0, true);
  if (rootType !== 0x0002) {
    return { entries, idLookup, warnings: ['Invalid resources.arsc table header.'] };
  }

  let pos = view.getUint16(2, true);
  const totalSize = Math.min(view.getUint32(4, true), bytes.byteLength);
  let globalStrings: string[] = [];

  while (pos + 8 <= totalSize) {
    const chunkType = view.getUint16(pos, true);
    const headerSize = view.getUint16(pos + 2, true);
    const chunkSize = view.getUint32(pos + 4, true);
    if (chunkSize < 8 || pos + chunkSize > bytes.byteLength) break;

    if (chunkType === 0x0001 && globalStrings.length === 0) {
      globalStrings = decodeStringPool(bytes, pos).strings;
    } else if (chunkType === 0x0200 && pos + 288 <= bytes.byteLength) {
      // RES_TABLE_PACKAGE_TYPE
      const pkgId = view.getUint32(pos + 8, true);
      const typeStringsOff = view.getUint32(pos + 268, true);
      const keyStringsOff = view.getUint32(pos + 276, true);
      const typeStrings = typeStringsOff > 0 ? decodeStringPool(bytes, pos + typeStringsOff).strings : [];
      const keyStrings = keyStringsOff > 0 ? decodeStringPool(bytes, pos + keyStringsOff).strings : [];

      let innerPos = pos + headerSize;
      const pkgEnd = Math.min(pos + chunkSize, bytes.byteLength);
      while (innerPos + 8 <= pkgEnd && entries.length < 2000) {
        const iType = view.getUint16(innerPos, true);
        const iHeaderSize = view.getUint16(innerPos + 2, true);
        const iChunkSize = view.getUint32(innerPos + 4, true);
        if (iChunkSize < 8 || innerPos + iChunkSize > pkgEnd) break;

        if (iType === 0x0201 && innerPos + 20 <= pkgEnd) {
          // RES_TABLE_TYPE_TYPE
          const typeId = bytes[innerPos + 8];
          const entryCount = Math.min(view.getUint32(innerPos + 12, true), 500);
          const entriesStart = view.getUint32(innerPos + 16, true);
          const typeName = typeStrings[typeId - 1] ?? `type_${typeId}`;

          // Read minimal qualifier locale from ResTable_config if present
          let qualifier = 'default';
          if (iHeaderSize >= 28 && innerPos + 36 <= pkgEnd) {
            const lang0 = bytes[innerPos + 28];
            const lang1 = bytes[innerPos + 29];
            if (lang0 >= 0x61 && lang0 <= 0x7a && lang1 >= 0x61 && lang1 <= 0x7a) {
              qualifier = String.fromCharCode(lang0, lang1);
            }
          }

          const offsetsStart = innerPos + iHeaderSize;
          for (let eIdx = 0; eIdx < entryCount && entries.length < 2000; eIdx++) {
            const offPos = offsetsStart + eIdx * 4;
            if (offPos + 4 > pkgEnd) break;
            const entryRel = view.getUint32(offPos, true);
            if (entryRel === 0xffffffff) continue;
            const ePos = innerPos + entriesStart + entryRel;
            if (ePos + 8 > pkgEnd) continue;

            const eSize = view.getUint16(ePos, true);
            const eFlags = view.getUint16(ePos + 2, true);
            const keyIdx = view.getUint32(ePos + 4, true);
            const keyName = keyStrings[keyIdx] ?? `res_${eIdx}`;
            const resId = ((pkgId & 0xff) << 24) | ((typeId & 0xff) << 16) | (eIdx & 0xffff);
            const resIdHex = `0x${(resId >>> 0).toString(16).padStart(8, '0')}`;
            idLookup.set(resId >>> 0, `@${typeName}/${keyName}`);

            if ((eFlags & 0x0001) !== 0) {
              // Complex/bag entry (style, array, plurals)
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
                value = idLookup.get(vData >>> 0) ?? `@0x${(vData >>> 0).toString(16).padStart(8, '0')}`;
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
        }
        innerPos += iChunkSize;
      }
    }

    pos += chunkSize;
  }

  return { entries, idLookup, warnings };
}

export async function runDecompilation(
  project: InspectorProject,
  extraction: ExtractionReport,
  activeMapping: MappingFileRecord | null,
  limits: SecurityLimits,
  forceRerun: boolean,
  onProgress: (percent: number, detail: string) => void,
): Promise<DecompilerProjectData> {
  const providerId = 'builtin_pure_kotlin_dex_ts';
  const providerVersion = '1.0.0';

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
  const resResult = arscBytes
    ? parseResourceTable(arscBytes)
    : { entries: [], idLookup: new Map<number, string>(), warnings: [] };

  const mapping = activeMapping ? parseProguardMapping(activeMapping.rawText) : null;

  const dexEntries = extraction.artifacts.filter(
    (a) => a.category === 'DEX' && a.storedContent,
  );
  const allClasses: DecompiledClassRecord[] = [];
  const dexVersions: DecompilerProjectData['dexVersions'] = [];
  const warnings: string[] = [...resResult.warnings];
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
    const parsed = parseDexFile(cleanPath, dexBytes, mapping);
    allClasses.push(...parsed.classes);
    totalMethods += parsed.methodCount;
    warnings.push(...parsed.warnings);
    dexVersions.push({
      dexFileName: cleanPath,
      version: parsed.version,
      classCount: parsed.classes.length,
      methodCount: parsed.methodCount,
      stringCount: parsed.stringCount,
      warnings: parsed.warnings,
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
  const xmlEntries = extraction.artifacts
    .filter((a) => (a.category === 'LAYOUTS' || a.category === 'RESOURCES') && a.archivePath.endsWith('.xml') && a.storedContent)
    .slice(0, 120);

  for (const xe of xmlEntries) {
    const bytes = await localStore.getExtractedEntry(project.id, xe.archivePath);
    if (!bytes) continue;
    const decoded = decodeBinaryXmlToString(bytes, resResult.idLookup);
    xmlDocuments.push({
      path: xe.archivePath,
      content: decoded.xml,
      type: xe.category === 'LAYOUTS' ? 'layout' : 'resource_xml',
    });
  }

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
  };

  await localStore.saveDecompilerData(project.id, result);
  onProgress(100, 'Decompilation cached.');
  return result;
}

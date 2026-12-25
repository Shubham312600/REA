import type {
  ElfAnalysisResult,
  ElfSectionInfo,
  ElfSymbolInfo,
  ExtractionReport,
  NativeInspectionReport,
  NativeLibraryInventoryItem,
} from '../core/models';

export const ELF_PARSER_LIMITS = {
  maxFileBytes: 64 * 1024 * 1024, // 64 MiB hard cap per .so in browser
  maxSections: 256,
  maxSymbols: 600,
  maxStrings: 250,
  maxStringLength: 160,
  minStringLength: 5,
  maxStringScanBytes: 2 * 1024 * 1024, // Cap raw string scanning to 2 MiB
} as const;

const ET_NAMES: Record<number, string> = {
  0: 'ET_NONE',
  1: 'ET_REL (Relocatable)',
  2: 'ET_EXEC (Executable)',
  3: 'ET_DYN (Shared Object)',
  4: 'ET_CORE (Core)',
};

const EM_NAMES: Record<number, string> = {
  3: 'x86 (EM_386)',
  8: 'MIPS (EM_MIPS)',
  40: 'ARM 32-bit (EM_ARM)',
  62: 'x86-64 (EM_X86_64)',
  183: 'AArch64 / ARM64 (EM_AARCH64)',
  243: 'RISC-V (EM_RISCV)',
};

const SHT_NAMES: Record<number, string> = {
  0: 'NULL',
  1: 'PROGBITS',
  2: 'SYMTAB',
  3: 'STRTAB',
  4: 'RELA',
  5: 'HASH',
  6: 'DYNAMIC',
  7: 'NOTE',
  8: 'NOBITS',
  9: 'REL',
  11: 'DYNSYM',
  14: 'INIT_ARRAY',
  15: 'FINI_ARRAY',
  0x6ffffff6: 'GNU_HASH',
  0x6fffffff: 'GNU_VERSYM',
  0x6ffffffe: 'GNU_VERNEED',
};

const STB_NAMES: Record<number, ElfSymbolInfo['binding']> = {
  0: 'LOCAL',
  1: 'GLOBAL',
  2: 'WEAK',
};

const STT_NAMES: Record<number, ElfSymbolInfo['symbolType']> = {
  0: 'NOTYPE',
  1: 'OBJECT',
  2: 'FUNC',
  3: 'SECTION',
  4: 'FILE',
};

function readCString(bytes: Uint8Array, tableOffset: number, tableSize: number, strIndex: number): string {
  if (strIndex < 0 || tableOffset < 0 || tableOffset >= bytes.length) return '';
  const start = tableOffset + strIndex;
  const maxEnd = Math.min(bytes.length, tableOffset + tableSize);
  if (start < tableOffset || start >= maxEnd) return '';
  let end = start;
  const hardLimit = Math.min(maxEnd, start + 512);
  while (end < hardLimit && bytes[end] !== 0) {
    end++;
  }
  let out = '';
  for (let i = start; i < end; i++) {
    const c = bytes[i];
    out += c >= 0x20 && c <= 0x7e ? String.fromCharCode(c) : '?';
  }
  return out;
}

function readU64AsSafeNumber(view: DataView, offset: number, littleEndian: boolean): { num: number; hex: string } {
  const low = littleEndian ? view.getUint32(offset, true) : view.getUint32(offset + 4, false);
  const high = littleEndian ? view.getUint32(offset + 4, true) : view.getUint32(offset, false);
  const hex = high === 0
    ? `0x${low.toString(16)}`
    : `0x${high.toString(16)}${low.toString(16).padStart(8, '0')}`;
  // Safe JS integer up to 2^53 - 1
  const num = high <= 0x1fffff ? high * 0x100000000 + low : Number.MAX_SAFE_INTEGER;
  return { num, hex };
}

function formatSectionFlags(flagsNum: number): string[] {
  const out: string[] = [];
  if (flagsNum & 0x1) out.push('W');
  if (flagsNum & 0x2) out.push('A');
  if (flagsNum & 0x4) out.push('X');
  if (flagsNum & 0x10) out.push('M');
  if (flagsNum & 0x20) out.push('S');
  return out;
}

function redactPotentialSecretString(raw: string): string {
  // Never leak literal bearer tokens or long key=value credentials from native strings
  if (/Bearer\s+[A-Za-z0-9._-]{12,}/i.test(raw)) {
    return raw.replace(/Bearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [REDACTED]');
  }
  if (/(api[_-]?key|secret|password|token)\s*[:=]\s*[^\s&'"]{6,}/i.test(raw)) {
    return raw.replace(
      /(api[_-]?key|secret|password|token)\s*[:=]\s*[^\s&'"]{6,}/gi,
      '$1=[REDACTED]',
    );
  }
  return raw;
}

export function extractAbiFromPath(archivePath: string): string {
  const parts = archivePath.replace(/^\/+/, '').split('/');
  const libIdx = parts.indexOf('lib');
  if (libIdx >= 0 && parts.length > libIdx + 2) {
    return parts[libIdx + 1];
  }
  return 'unknown';
}

function extractBoundedStrings(
  bytes: Uint8Array,
  startOffset: number,
  length: number,
  maxStrings: number,
): { strings: string[]; truncated: boolean } {
  const results: string[] = [];
  const seen = new Set<string>();
  const end = Math.min(bytes.length, startOffset + Math.min(length, ELF_PARSER_LIMITS.maxStringScanBytes));
  let truncated = startOffset + length > end;
  let current = '';

  const flush = () => {
    if (current.length >= ELF_PARSER_LIMITS.minStringLength) {
      const sanitized = redactPotentialSecretString(current.slice(0, ELF_PARSER_LIMITS.maxStringLength));
      if (!seen.has(sanitized)) {
        seen.add(sanitized);
        results.push(sanitized);
      }
    }
    current = '';
  };

  for (let i = Math.max(0, startOffset); i < end; i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) {
      if (current.length < ELF_PARSER_LIMITS.maxStringLength) {
        current += String.fromCharCode(b);
      }
    } else {
      flush();
      if (results.length >= maxStrings) {
        truncated = true;
        break;
      }
    }
  }
  if (results.length < maxStrings) {
    flush();
  }
  return { strings: results, truncated };
}

/**
 * Pure-TypeScript static ELF32/ELF64 binary parser.
 * Treats all bytes as untrusted input. Never loads or executes native code.
 */
export function parseElfStatic(
  bytes: Uint8Array,
  archivePath: string,
  sha256Hex: string | null = null,
  limits = ELF_PARSER_LIMITS,
): ElfAnalysisResult {
  const abi = extractAbiFromPath(archivePath);
  const warnings: string[] = [];
  const limitations: string[] = [
    'Static binary header/table inspection only; native library is never loaded or executed.',
    'Stripped ELF binaries may omit .symtab; only .dynsym runtime symbols remain visible.',
    'No native disassembly, CFG lifting, or dynamic JNI resolution is performed in-browser.',
  ];

  const baseError = (
    status: 'MALFORMED' | 'LIMIT_EXCEEDED',
    errorMessage: string,
  ): ElfAnalysisResult => ({
    archivePath,
    abi,
    byteSize: bytes.byteLength,
    sha256Hex,
    parseStatus: status,
    errorMessage,
    elfClass: 'UNKNOWN',
    endianness: 'UNKNOWN',
    objectType: 'UNKNOWN',
    machine: 'UNKNOWN',
    entryPointHex: null,
    soname: null,
    sectionCount: 0,
    sections: [],
    symbolsTruncated: false,
    exportedSymbols: [],
    importedSymbols: [],
    neededLibraries: [],
    stringsTruncated: false,
    printableStrings: [],
    warnings,
    limitations,
  });

  if (bytes.byteLength > limits.maxFileBytes) {
    return baseError(
      'LIMIT_EXCEEDED',
      `ELF file (${bytes.byteLength} bytes) exceeds parser safety limit (${limits.maxFileBytes} bytes).`,
    );
  }
  if (bytes.byteLength < 52) {
    return baseError('MALFORMED', `File too short to contain an ELF header (${bytes.byteLength} bytes).`);
  }
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
    return baseError('MALFORMED', 'Invalid ELF magic bytes (expected 0x7F 45 4C 46).');
  }

  const eiClass = bytes[4];
  const eiData = bytes[5];
  if (eiClass !== 1 && eiClass !== 2) {
    return baseError('MALFORMED', `Unsupported ELF class byte: ${eiClass}.`);
  }
  if (eiData !== 1 && eiData !== 2) {
    return baseError('MALFORMED', `Unsupported ELF endianness byte: ${eiData}.`);
  }

  const is64 = eiClass === 2;
  const littleEndian = eiData === 1;
  if (is64 && bytes.byteLength < 64) {
    return baseError('MALFORMED', `File too short for ELF64 header (${bytes.byteLength} bytes).`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eType = view.getUint16(16, littleEndian);
  const eMachine = view.getUint16(18, littleEndian);

  const entry = is64
    ? readU64AsSafeNumber(view, 24, littleEndian)
    : { num: view.getUint32(24, littleEndian), hex: `0x${view.getUint32(24, littleEndian).toString(16)}` };

  const eShoff = is64
    ? readU64AsSafeNumber(view, 40, littleEndian).num
    : view.getUint32(32, littleEndian);
  const eShentsize = view.getUint16(is64 ? 58 : 46, littleEndian);
  const eShnum = view.getUint16(is64 ? 60 : 48, littleEndian);
  const eShstrndx = view.getUint16(is64 ? 62 : 50, littleEndian);

  const minShentsize = is64 ? 64 : 40;
  let limited = false;

  interface RawSection {
    shName: number;
    shType: number;
    shFlags: number;
    shAddrHex: string;
    shOffset: number;
    shSize: number;
    shLink: number;
    shEntsize: number;
    name: string;
  }

  const rawSections: RawSection[] = [];
  if (eShoff > 0 && eShnum > 0) {
    if (eShentsize < minShentsize) {
      return baseError('MALFORMED', `Invalid section header entry size (${eShentsize}, expected >= ${minShentsize}).`);
    }
    const maxCount = Math.min(eShnum, limits.maxSections);
    if (eShnum > limits.maxSections) {
      limited = true;
      warnings.push(`Section header count (${eShnum}) exceeds cap (${limits.maxSections}); truncated.`);
    }
    for (let i = 0; i < maxCount; i++) {
      const off = eShoff + i * eShentsize;
      if (off < 0 || off + minShentsize > bytes.byteLength) {
        limited = true;
        warnings.push(`Section table truncated at entry #${i} (offset ${off} out of bounds).`);
        break;
      }
      const shName = view.getUint32(off, littleEndian);
      const shType = view.getUint32(off + 4, littleEndian);
      const shFlags = is64
        ? readU64AsSafeNumber(view, off + 8, littleEndian).num
        : view.getUint32(off + 8, littleEndian);
      const shAddrHex = is64
        ? readU64AsSafeNumber(view, off + 16, littleEndian).hex
        : `0x${view.getUint32(off + 12, littleEndian).toString(16)}`;
      const shOffset = is64
        ? readU64AsSafeNumber(view, off + 24, littleEndian).num
        : view.getUint32(off + 16, littleEndian);
      const shSize = is64
        ? readU64AsSafeNumber(view, off + 32, littleEndian).num
        : view.getUint32(off + 20, littleEndian);
      const shLink = view.getUint32(off + (is64 ? 40 : 24), littleEndian);
      const shEntsize = is64
        ? readU64AsSafeNumber(view, off + 56, littleEndian).num
        : view.getUint32(off + 36, littleEndian);

      rawSections.push({
        shName,
        shType,
        shFlags,
        shAddrHex,
        shOffset,
        shSize,
        shLink,
        shEntsize,
        name: '',
      });
    }

    const shstr = eShstrndx < rawSections.length ? rawSections[eShstrndx] : null;
    if (shstr && shstr.shOffset < bytes.byteLength && shstr.shSize > 0) {
      for (const sec of rawSections) {
        sec.name = readCString(bytes, shstr.shOffset, shstr.shSize, sec.shName) || `section_${sec.shName}`;
      }
    } else {
      for (let i = 0; i < rawSections.length; i++) {
        rawSections[i].name = SHT_NAMES[rawSections[i].shType] ?? `section_${i}`;
      }
    }
  } else {
    warnings.push('ELF has no section header table (common in aggressively stripped or packed binaries).');
  }

  const sections: ElfSectionInfo[] = rawSections.map((s) => ({
    name: s.name,
    type: SHT_NAMES[s.shType] ?? `0x${s.shType.toString(16)}`,
    offset: s.shOffset,
    size: s.shSize,
    flags: formatSectionFlags(s.shFlags),
    address: s.shAddrHex,
  }));

  // Parse .dynamic for DT_NEEDED and DT_SONAME
  const neededLibraries: string[] = [];
  let soname: string | null = null;
  const dynamicSec = rawSections.find((s) => s.shType === 6 || s.name === '.dynamic');
  if (dynamicSec && dynamicSec.shOffset < bytes.byteLength && dynamicSec.shSize > 0) {
    const dynStr = dynamicSec.shLink < rawSections.length
      ? rawSections[dynamicSec.shLink]
      : rawSections.find((s) => s.name === '.dynstr');
    const entSize = dynamicSec.shEntsize >= (is64 ? 16 : 8) ? dynamicSec.shEntsize : is64 ? 16 : 8;
    const end = Math.min(bytes.byteLength, dynamicSec.shOffset + dynamicSec.shSize);
    for (let off = dynamicSec.shOffset; off + entSize <= end; off += entSize) {
      const tag = is64
        ? readU64AsSafeNumber(view, off, littleEndian).num
        : view.getUint32(off, littleEndian);
      if (tag === 0) break; // DT_NULL
      const val = is64
        ? readU64AsSafeNumber(view, off + 8, littleEndian).num
        : view.getUint32(off + 4, littleEndian);
      if (dynStr && dynStr.shOffset < bytes.byteLength) {
        if (tag === 1) {
          const lib = readCString(bytes, dynStr.shOffset, dynStr.shSize, val);
          if (lib && !neededLibraries.includes(lib)) neededLibraries.push(lib);
        } else if (tag === 14) {
          soname = readCString(bytes, dynStr.shOffset, dynStr.shSize, val) || null;
        }
      }
      if (neededLibraries.length >= 128) {
        limited = true;
        warnings.push('DT_NEEDED dependency list truncated at 128 entries.');
        break;
      }
    }
  }

  // Parse .dynsym (preferred) and .symtab (if present)
  const exportedSymbols: ElfSymbolInfo[] = [];
  const importedSymbols: ElfSymbolInfo[] = [];
  const seenSyms = new Set<string>();
  let symbolsTruncated = false;

  const symSections = rawSections.filter((s) => s.shType === 11 || s.shType === 2);
  for (const symSec of symSections) {
    if (symSec.shOffset >= bytes.byteLength || symSec.shSize <= 0) continue;
    const strSec = symSec.shLink < rawSections.length ? rawSections[symSec.shLink] : null;
    if (!strSec || strSec.shOffset >= bytes.byteLength) continue;
    const entSize = is64 ? 24 : 16;
    const actualEnt = symSec.shEntsize >= entSize ? symSec.shEntsize : entSize;
    const end = Math.min(bytes.byteLength, symSec.shOffset + symSec.shSize);

    for (let off = symSec.shOffset; off + entSize <= end; off += actualEnt) {
      if (exportedSymbols.length + importedSymbols.length >= limits.maxSymbols) {
        symbolsTruncated = true;
        limited = true;
        break;
      }
      const stName = view.getUint32(off, littleEndian);
      if (stName === 0) continue;
      const name = readCString(bytes, strSec.shOffset, strSec.shSize, stName);
      if (!name) continue;

      let stInfo = 0;
      let stShndx = 0;
      let valueHex = '0x0';
      let size = 0;
      if (is64) {
        stInfo = bytes[off + 4];
        stShndx = view.getUint16(off + 6, littleEndian);
        valueHex = readU64AsSafeNumber(view, off + 8, littleEndian).hex;
        size = readU64AsSafeNumber(view, off + 16, littleEndian).num;
      } else {
        valueHex = `0x${view.getUint32(off + 4, littleEndian).toString(16)}`;
        size = view.getUint32(off + 8, littleEndian);
        stInfo = bytes[off + 12];
        stShndx = view.getUint16(off + 14, littleEndian);
      }

      const bindingRaw = (stInfo >> 4) & 0xf;
      const typeRaw = stInfo & 0xf;
      const binding: ElfSymbolInfo['binding'] = STB_NAMES[bindingRaw] ?? 'OTHER';
      const symbolType: ElfSymbolInfo['symbolType'] = STT_NAMES[typeRaw] ?? 'OTHER';
      if (symbolType === 'SECTION' || symbolType === 'FILE') continue;

      const isImported = stShndx === 0;
      const isExported = !isImported && (binding === 'GLOBAL' || binding === 'WEAK');
      const key = `${isImported ? 'I' : isExported ? 'E' : 'L'}:${name}`;
      if (seenSyms.has(key)) continue;
      seenSyms.add(key);

      const sym: ElfSymbolInfo = {
        name,
        binding,
        symbolType,
        visibility: isImported ? 'IMPORTED' : isExported ? 'EXPORTED' : 'LOCAL',
        sectionIndex: stShndx,
        valueHex,
        size,
      };
      if (isImported) importedSymbols.push(sym);
      else if (isExported) exportedSymbols.push(sym);
    }
    if (symbolsTruncated) break;
  }

  if (symbolsTruncated) {
    warnings.push(`Symbol list truncated at safety cap (${limits.maxSymbols} symbols).`);
  }

  // Extract printable strings preferentially from .rodata then .dynstr, fallback to bounded raw scan
  const rodata = rawSections.find((s) => s.name === '.rodata');
  let stringsResult: { strings: string[]; truncated: boolean };
  if (rodata && rodata.shOffset < bytes.byteLength && rodata.shSize > 0) {
    stringsResult = extractBoundedStrings(bytes, rodata.shOffset, rodata.shSize, limits.maxStrings);
  } else {
    stringsResult = extractBoundedStrings(bytes, 0, bytes.byteLength, limits.maxStrings);
  }
  if (stringsResult.truncated) limited = true;

  return {
    archivePath,
    abi,
    byteSize: bytes.byteLength,
    sha256Hex,
    parseStatus: limited ? 'PARSED_WITH_LIMITS' : 'PARSED',
    errorMessage: null,
    elfClass: is64 ? 'ELF64' : 'ELF32',
    endianness: littleEndian ? 'LITTLE' : 'BIG',
    objectType: ET_NAMES[eType] ?? `0x${eType.toString(16)}`,
    machine: EM_NAMES[eMachine] ?? `Unknown (${eMachine})`,
    entryPointHex: entry.hex,
    soname,
    sectionCount: sections.length,
    sections,
    symbolsTruncated,
    exportedSymbols,
    importedSymbols,
    neededLibraries,
    stringsTruncated: stringsResult.truncated,
    printableStrings: stringsResult.strings,
    warnings,
    limitations,
  };
}

export async function buildNativeInspectionReport(
  extraction: ExtractionReport | null,
  readBytes: (archivePath: string) => Promise<Uint8Array | undefined>,
): Promise<NativeInspectionReport> {
  const libraries: NativeLibraryInventoryItem[] = [];
  const elfResults: ElfAnalysisResult[] = [];
  const abiSet = new Set<string>();

  const nativeEntries = (extraction?.artifacts ?? []).filter(
    (a) => a.category === 'NATIVE_LIBS' || a.archivePath.toLowerCase().endsWith('.so'),
  );

  for (const entry of nativeEntries) {
    const abi = extractAbiFromPath(entry.archivePath);
    if (abi !== 'unknown') abiSet.add(abi);
    const bytes = await readBytes(entry.archivePath);
    const fileName = entry.archivePath.split('/').pop() ?? entry.archivePath;
    libraries.push({
      archivePath: entry.archivePath,
      abi,
      fileName,
      byteSize: entry.byteSize,
      sha256Hex: entry.sha256Hex,
      hasStoredBytes: Boolean(bytes && bytes.byteLength > 0),
    });

    if (bytes && bytes.byteLength > 0) {
      elfResults.push(parseElfStatic(bytes, entry.archivePath, entry.sha256Hex));
    } else {
      elfResults.push({
        archivePath: entry.archivePath,
        abi,
        byteSize: entry.byteSize,
        sha256Hex: entry.sha256Hex,
        parseStatus: 'LIMIT_EXCEEDED',
        errorMessage: 'Raw binary bytes were not cached during extraction; only inventory metadata is available.',
        elfClass: 'UNKNOWN',
        endianness: 'UNKNOWN',
        objectType: 'UNKNOWN',
        machine: 'UNKNOWN',
        entryPointHex: null,
        soname: null,
        sectionCount: 0,
        sections: [],
        symbolsTruncated: false,
        exportedSymbols: [],
        importedSymbols: [],
        neededLibraries: [],
        stringsTruncated: false,
        printableStrings: [],
        warnings: ['Extract this library with content caching enabled to inspect ELF headers, symbols, and dependencies.'],
        limitations: ['Static inventory only — library bytes unavailable in local cache.'],
      });
    }
  }

  return {
    analyzedAtEpochMs: Date.now(),
    libraries,
    elfResults,
    abisDetected: Array.from(abiSet).sort(),
    parserLimits: {
      maxFileBytes: ELF_PARSER_LIMITS.maxFileBytes,
      maxSections: ELF_PARSER_LIMITS.maxSections,
      maxSymbols: ELF_PARSER_LIMITS.maxSymbols,
      maxStrings: ELF_PARSER_LIMITS.maxStrings,
    },
    executedAnyLibrary: false,
    limitations: [
      'No APK native library (.so) is ever loaded into memory as executable code or run by the inspector.',
      'Binary parsing enforces strict bounds, section, symbol, and string limits against malformed inputs.',
    ],
  };
}

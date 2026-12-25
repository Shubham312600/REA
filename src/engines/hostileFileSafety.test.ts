import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkUnicodePathSafety,
  createAnalysisLimits,
  createDeadlineGuard,
  sliceBoundedLogLines,
  validateBoundedNesting,
  validateDexCount,
  validateReportByteSize,
  validateSafeIntegerRange,
  validateStringTableCount,
} from '../core/analysisLimits';
import { validateSafeArchivePath } from '../core/security';
import { inspectZipStructure } from './archiveIntegrityEngine';
import { parseImportedRuntimeLog } from './runtimeEvidenceEngine';

interface SyntheticZipEntry {
  name: string;
  flags?: number;
  method?: number;
  compressedSize?: number;
  uncompressedSize?: number;
  payload?: Uint8Array;
  localHeaderOffsetOverride?: number;
  cdSigOverride?: number;
}

function buildSyntheticZip(entries: SyntheticZipEntry[], opts?: {
  totalEntriesOverride?: number;
  cdSizeOverride?: number;
  cdOffsetOverride?: number;
}): Uint8Array {
  const enc = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const cdChunks: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const payload = e.payload ?? new Uint8Array(e.compressedSize ?? 4);
    const compressedSize = e.compressedSize ?? payload.byteLength;
    const uncompressedSize = e.uncompressedSize ?? payload.byteLength;
    const flags = e.flags ?? 0;
    const method = e.method ?? 0;

    const local = new Uint8Array(30 + nameBytes.byteLength + payload.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, 0, true);
    lv.setUint32(18, compressedSize, true);
    lv.setUint32(22, uncompressedSize, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(payload, 30 + nameBytes.byteLength);
    localChunks.push(local);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, e.cdSigOverride ?? 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, 0, true);
    cv.setUint32(20, compressedSize, true);
    cv.setUint32(24, uncompressedSize, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint32(42, e.localHeaderOffsetOverride ?? offset, true);
    cd.set(nameBytes, 46);
    cdChunks.push(cd);

    offset += local.byteLength;
  }

  const cdOffset = offset;
  const cdSize = cdChunks.reduce((sum, c) => sum + c.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, opts?.totalEntriesOverride ?? entries.length, true);
  ev.setUint16(10, opts?.totalEntriesOverride ?? entries.length, true);
  ev.setUint32(12, opts?.cdSizeOverride ?? cdSize, true);
  ev.setUint32(16, opts?.cdOffsetOverride ?? cdOffset, true);

  const out = new Uint8Array(cdOffset + cdSize + eocd.byteLength);
  let pos = 0;
  for (const c of localChunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  for (const c of cdChunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  out.set(eocd, pos);
  return out;
}

describe('Phase 5 (P0-07): Hostile-File & Large APK Safety', () => {
  it('enforces monotonic AnalysisLimits across CONSERVATIVE, STANDARD, and WORKSTATION presets', () => {
    const conservative = createAnalysisLimits('CONSERVATIVE');
    const standard = createAnalysisLimits('STANDARD');
    const workstation = createAnalysisLimits('WORKSTATION');

    assert.ok(conservative.maxNestingDepth < standard.maxNestingDepth);
    assert.ok(standard.maxNestingDepth < workstation.maxNestingDepth);
    assert.ok(conservative.maxDexFiles < standard.maxDexFiles);
    assert.ok(standard.maxDexFiles < workstation.maxDexFiles);
    assert.ok(conservative.maxStringTableEntries < standard.maxStringTableEntries);
    assert.ok(standard.maxStringTableEntries < workstation.maxStringTableEntries);
    assert.ok(conservative.maxParserTimeMs < standard.maxParserTimeMs);
    assert.ok(standard.maxParserTimeMs < workstation.maxParserTimeMs);
    assert.ok(conservative.maxLogLines < standard.maxLogLines);
    assert.ok(standard.maxLogLines < workstation.maxLogLines);
    assert.ok(conservative.maxReportBytes < standard.maxReportBytes);
    assert.ok(standard.maxReportBytes < workstation.maxReportBytes);
    assert.equal(conservative.rejectBidiControls, true);
    assert.equal(standard.rejectBidiControls, true);
    assert.equal(workstation.rejectBidiControls, true);
  });

  it('rejects control characters, DEL, Unicode Bidi spoofing, traversal, and overlong paths', () => {
    const limits = createAnalysisLimits('STANDARD');
    const hostilePaths = [
      'res/raw/bad\u0000.xml',
      'res/raw/del\u007f.xml',
      'res/raw/trojan\u202Etxt.apk',
      'res/raw/isolate\u2066name.xml',
      '../classes.dex',
      '/etc/passwd',
      'C:\\Windows\\System32\\cmd.exe',
      'a\\b.txt',
      'x'.repeat(limits.maxEntryPathLength + 1),
      'd/'.repeat(limits.maxDirectoryDepth + 1) + 'leaf.xml',
    ];

    for (const path of hostilePaths) {
      assert.equal(validateSafeArchivePath(path, limits).ok, false, `Expected reject for ${JSON.stringify(path)}`);
    }

    assert.equal(checkUnicodePathSafety('classes.dex', limits).ok, true);
    assert.equal(checkUnicodePathSafety('res/layout/\u202Emain.xml', limits).ok, false);
    assert.equal(checkUnicodePathSafety('res/layout/null\u0000.xml', limits).ok, false);
    assert.equal(checkUnicodePathSafety('res/layout/del\u007f.xml', limits).ok, false);
    assert.equal(checkUnicodePathSafety('a'.repeat(limits.maxEntryPathLength + 1), limits).ok, false);
  });

  it('blocks integer overflow, negative offsets, out-of-bounds slices, and parser count limits', () => {
    const limits = createAnalysisLimits('CONSERVATIVE');

    assert.equal(validateSafeIntegerRange(0, 10, 100, 'test').ok, true);
    assert.equal(validateSafeIntegerRange(-1, 10, 100, 'test').ok, false);
    assert.equal(validateSafeIntegerRange(95, 10, 100, 'test').ok, false);
    assert.equal(validateSafeIntegerRange(Number.MAX_SAFE_INTEGER, 2, Number.MAX_SAFE_INTEGER, 'test').ok, false);
    assert.equal(validateSafeIntegerRange(Number.NaN, 5, 100, 'test').ok, false);

    assert.equal(validateBoundedNesting(limits.maxNestingDepth, limits).ok, true);
    assert.equal(validateBoundedNesting(limits.maxNestingDepth + 1, limits).ok, false);
    assert.equal(validateDexCount(limits.maxDexFiles, limits).ok, true);
    assert.equal(validateDexCount(limits.maxDexFiles + 1, limits).ok, false);
    assert.equal(validateStringTableCount(limits.maxStringTableEntries, limits).ok, true);
    assert.equal(validateStringTableCount(limits.maxStringTableEntries + 1, limits).ok, false);
    assert.equal(validateReportByteSize(limits.maxReportBytes, limits).ok, true);
    assert.equal(validateReportByteSize(limits.maxReportBytes + 1, limits).ok, false);
  });

  it('enforces AbortSignal cancellation and deterministic parser deadline timeouts', () => {
    const controller = new AbortController();
    let now = 1_000;
    const guard = createDeadlineGuard(500, controller.signal, () => now);

    assert.equal(guard.check().ok, true);
    now = 1_600;
    const timeoutRes = guard.check();
    assert.equal(timeoutRes.ok, false);
    if (!timeoutRes.ok) {
      assert.equal(timeoutRes.code, 'PARSER_TIMEOUT');
    }

    controller.abort();
    const cancelRes = guard.check();
    assert.equal(cancelRes.ok, false);
    if (!cancelRes.ok) {
      assert.equal(cancelRes.code, 'OPERATION_CANCELLED');
    }
  });

  it('bounds hostile minified and high-line-count logs cleanly without hanging or crashing', () => {
    const hugeSingleLine = 'A'.repeat(12_000);
    const slicedLong = sliceBoundedLogLines(hugeSingleLine, { maxLogLines: 10, maxLogLineLength: 256 });
    assert.equal(slicedLong.lines.length, 1);
    assert.equal(slicedLong.lines[0].length, 256);
    assert.equal(slicedLong.truncatedLineCount, 1);
    assert.equal(slicedLong.limitReached, false);

    const manyLines = Array.from({ length: 150 }, (_, i) => `line-${i}`).join('\n');
    const slicedMany = sliceBoundedLogLines(manyLines, { maxLogLines: 25, maxLogLineLength: 128 });
    assert.equal(slicedMany.lines.length, 25);
    assert.equal(slicedMany.limitReached, true);
    assert.equal(slicedMany.droppedExcessLines, 125);

    const ac = new AbortController();
    ac.abort();
    const cancelled = sliceBoundedLogLines(manyLines, { maxLogLines: 100, maxLogLineLength: 128 }, ac.signal);
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.lines.length, 0);
  });

  it('rejects synthetic hostile ZIP archives (truncation, fuzz bytes, ZIP64, bad CD, duplicate, encrypted, method, bomb, overlap)', () => {
    const limits = createAnalysisLimits('CONSERVATIVE');

    for (const len of [0, 1, 10, 21]) {
      const res = inspectZipStructure(new Uint8Array(len), limits, 'truncated.apk');
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.category, 'TRUNCATED_ARCHIVE');
    }

    // Deterministic pseudo-random garbage must never throw
    const garbage = new Uint8Array(256);
    let seed = 0x1337c0de;
    for (let i = 0; i < garbage.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      garbage[i] = (seed >>> 24) & 0xff;
    }
    const fuzzRes = inspectZipStructure(garbage, limits, 'fuzz.apk');
    assert.equal(fuzzRes.ok, false);

    const zip64 = buildSyntheticZip([{ name: 'classes.dex' }], { totalEntriesOverride: 0xffff });
    const zip64Res = inspectZipStructure(zip64, limits, 'zip64.apk');
    assert.equal(zip64Res.ok, false);
    if (!zip64Res.ok) assert.equal(zip64Res.category, 'ZIP64_UNSUPPORTED');

    const badCd = buildSyntheticZip([{ name: 'classes.dex', cdSigOverride: 0xdeadbeef }]);
    const badCdRes = inspectZipStructure(badCd, limits, 'badcd.apk');
    assert.equal(badCdRes.ok, false);
    if (!badCdRes.ok) assert.equal(badCdRes.category, 'CORRUPT_CENTRAL_DIR');

    const dup = buildSyntheticZip([{ name: 'classes.dex' }, { name: 'classes.dex' }]);
    const dupRes = inspectZipStructure(dup, limits, 'dup.apk');
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) assert.equal(dupRes.category, 'DUPLICATE_ENTRY');

    const enc = buildSyntheticZip([{ name: 'classes.dex', flags: 0x0001 }]);
    const encRes = inspectZipStructure(enc, limits, 'encrypted.apk');
    assert.equal(encRes.ok, false);
    if (!encRes.ok) assert.equal(encRes.category, 'ENCRYPTED_ENTRY');

    const badMethod = buildSyntheticZip([{ name: 'classes.dex', method: 9 }]);
    const methodRes = inspectZipStructure(badMethod, limits, 'deflate64.apk');
    assert.equal(methodRes.ok, false);
    if (!methodRes.ok) assert.equal(methodRes.category, 'UNSUPPORTED_COMPRESSION');

    const bomb = buildSyntheticZip([{
      name: 'bomb.bin',
      method: 8,
      compressedSize: 4,
      uncompressedSize: 20 * 1024 * 1024,
      payload: new Uint8Array([1, 2, 3, 4]),
    }]);
    const bombRes = inspectZipStructure(bomb, limits, 'bomb.apk');
    assert.equal(bombRes.ok, false);
    if (!bombRes.ok) assert.equal(bombRes.category, 'RESOURCE_LIMIT_EXCEEDED');

    const overlap = buildSyntheticZip([
      { name: 'a.bin', compressedSize: 24, uncompressedSize: 24, payload: new Uint8Array(16) },
      { name: 'b.bin', payload: new Uint8Array(16) },
    ]);
    const overlapRes = inspectZipStructure(overlap, limits, 'overlap.apk');
    assert.equal(overlapRes.ok, false);
    if (!overlapRes.ok) assert.equal(overlapRes.category, 'OVERLAPPING_ENTRY');

    const ac = new AbortController();
    ac.abort();
    const valid = buildSyntheticZip([{ name: 'classes.dex' }]);
    const abortedRes = inspectZipStructure(valid, limits, 'aborted.apk', { signal: ac.signal });
    assert.equal(abortedRes.ok, false);
    if (!abortedRes.ok) assert.equal(abortedRes.category, 'RESOURCE_LIMIT_EXCEEDED');
  });

  it('safely handles deeply nested/malformed JSONL and oversized lines in parseImportedRuntimeLog', () => {
    const deepJson = `${'{"a":'.repeat(250)}1${'}'.repeat(250)}`;
    const brokenJson = '{"eventId":"bad", "detail": ' + 'x'.repeat(3000);
    const raw = [deepJson, brokenJson, '12-25 04:15:00.123  1000  1001 I OkHttp  : https://example.test/ok'].join('\n');

    const res = parseImportedRuntimeLog(raw, {
      projectId: 'proj_fuzz',
      sessionId: 'sess_fuzz',
      limits: {
        maxLogLines: 20,
        maxLogLineLength: 1024,
        maxParserTimeMs: 5_000,
      },
    });

    assert.equal(res.cancelled, false);
    assert.equal(res.parsedCount, 1);
    assert.ok(res.malformedCount >= 1);
    assert.ok(res.warnings.some((w) => w.includes('truncated safely')));
  });
});

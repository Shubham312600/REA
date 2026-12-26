export interface SqliteBtreeReadOptions {
  maxRows?: number;
  maxPages?: number;
  maxValueChars?: number;
}

export interface SqliteBtreeReadResult {
  ok: boolean;
  tableName: string;
  columns: string[];
  rows: string[][];
  truncated: boolean;
  redactedColumns: string[];
  pagesVisited: number;
  error?: string;
}

const SQLITE_MAGIC = 'SQLite format 3\0';
const DEFAULT_MAX_ROWS = 100;
const DEFAULT_MAX_PAGES = 64;
const DEFAULT_MAX_VALUE_CHARS = 160;

export const SENSITIVE_COLUMN_RE =
  /(password|passwd|pwd|token|secret|auth|api_?key|private_?key|cookie|session|email|phone|mobile|ssn|credit|card_?num|bearer|refresh)/i;

function readVarint(bytes: Uint8Array, offset: number, end: number): { value: number; next: number } {
  let result = 0;
  let pos = offset;
  for (let i = 0; i < 9 && pos < end; i++) {
    const b = bytes[pos++];
    if (i === 8) {
      result = result * 256 + b;
      return { value: result, next: pos };
    }
    result = result * 128 + (b & 0x7f);
    if ((b & 0x80) === 0) {
      return { value: result, next: pos };
    }
  }
  return { value: result, next: pos };
}

function decodeText(bytes: Uint8Array, start: number, len: number, encodingCode: number): string {
  const slice = bytes.subarray(start, start + len);
  if (encodingCode === 2) {
    return new TextDecoder('utf-16le', { fatal: false }).decode(slice);
  }
  if (encodingCode === 3) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(slice);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(slice);
}

function readBigEndianSignedInt(bytes: Uint8Array, start: number, byteCount: number): number | bigint {
  if (byteCount === 0) return 0;
  if (byteCount <= 6) {
    let val = 0;
    for (let i = 0; i < byteCount; i++) {
      val = val * 256 + bytes[start + i];
    }
    const signBit = Math.pow(2, byteCount * 8 - 1);
    if (val >= signBit) val -= signBit * 2;
    return val;
  }
  let big = 0n;
  for (let i = 0; i < byteCount; i++) {
    big = (big << 8n) | BigInt(bytes[start + i]);
  }
  const bits = BigInt(byteCount * 8);
  const sign = 1n << (bits - 1n);
  if (big >= sign) big -= 1n << bits;
  return big;
}

function serialTypeByteLen(serialType: number): number {
  if (serialType >= 13 && (serialType & 1) === 1) return Math.floor((serialType - 13) / 2);
  if (serialType >= 12 && (serialType & 1) === 0) return Math.floor((serialType - 12) / 2);
  switch (serialType) {
    case 0:
    case 8:
    case 9:
      return 0;
    case 1:
      return 1;
    case 2:
      return 2;
    case 3:
      return 3;
    case 4:
      return 4;
    case 5:
      return 6;
    case 6:
    case 7:
      return 8;
    default:
      return 0;
  }
}

function decodeRecordValues(
  bytes: Uint8Array,
  payloadStart: number,
  payloadLen: number,
  encodingCode: number,
  maxValueChars: number,
): { rawValues: Array<string | number | null>; redactedFlags: boolean[] } {
  const payloadEnd = Math.min(bytes.byteLength, payloadStart + payloadLen);
  if (payloadStart >= payloadEnd) return { rawValues: [], redactedFlags: [] };

  const hdrVar = readVarint(bytes, payloadStart, payloadEnd);
  const headerSize = hdrVar.value;
  if (headerSize <= 0 || payloadStart + headerSize > payloadEnd) {
    return { rawValues: [], redactedFlags: [] };
  }

  const serialTypes: number[] = [];
  let hp = hdrVar.next;
  const headerEnd = payloadStart + headerSize;
  while (hp < headerEnd && serialTypes.length < 128) {
    const st = readVarint(bytes, hp, headerEnd);
    serialTypes.push(st.value);
    if (st.next <= hp) break;
    hp = st.next;
  }

  const rawValues: Array<string | number | null> = [];
  const redactedFlags: boolean[] = [];
  let dp = headerEnd;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (const st of serialTypes) {
    const len = serialTypeByteLen(st);
    if (dp + len > payloadEnd) {
      rawValues.push(null);
      redactedFlags.push(false);
      break;
    }

    if (st === 0) {
      rawValues.push(null);
    } else if (st === 8) {
      rawValues.push(0);
    } else if (st === 9) {
      rawValues.push(1);
    } else if (st >= 1 && st <= 6) {
      const iv = readBigEndianSignedInt(bytes, dp, len);
      rawValues.push(typeof iv === 'bigint' ? iv.toString() : iv);
    } else if (st === 7) {
      rawValues.push(view.getFloat64(dp, false));
    } else if (st >= 12 && (st & 1) === 0) {
      rawValues.push(`[BLOB ${len} bytes]`);
    } else if (st >= 13 && (st & 1) === 1) {
      const txt = decodeText(bytes, dp, len, encodingCode).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
      rawValues.push(txt.length > maxValueChars ? `${txt.slice(0, maxValueChars)}…` : txt);
    } else {
      rawValues.push(null);
    }
    redactedFlags.push(false);
    dp += len;
  }

  return { rawValues, redactedFlags };
}

function parseTableColumnsFromCreateSql(sql: string): string[] {
  const openIdx = sql.indexOf('(');
  const closeIdx = sql.lastIndexOf(')');
  if (openIdx < 0 || closeIdx <= openIdx) return [];
  const body = sql.slice(openIdx + 1, closeIdx);
  const cols: string[] = [];
  let depth = 0;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));

  for (const rawPart of parts) {
    const trimmed = rawPart.trim();
    if (!trimmed) continue;
    if (/^(PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY|CONSTRAINT)\b/i.test(trimmed)) continue;
    const match = /^[`"'\[]?([A-Za-z_][A-Za-z0-9_]*)[`"'\]]?/.exec(trimmed);
    if (match) cols.push(match[1]);
  }
  return cols;
}

interface PageWalkOutput {
  records: Array<{ rowid: number; values: Array<string | number | null> }>;
  truncated: boolean;
  pagesVisited: number;
}

function walkTableBtree(
  bytes: Uint8Array,
  pageSize: number,
  rootPageNumber: number,
  encodingCode: number,
  maxRows: number,
  maxPages: number,
  maxValueChars: number,
): PageWalkOutput {
  const records: Array<{ rowid: number; values: Array<string | number | null> }> = [];
  const visited = new Set<number>();
  const stack: number[] = [rootPageNumber];
  let truncated = false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  while (stack.length > 0) {
    if (visited.size >= maxPages || records.length >= maxRows) {
      truncated = true;
      break;
    }
    const pageNum = stack.pop()!;
    if (pageNum < 1 || visited.has(pageNum)) continue;
    const pageOffset = (pageNum - 1) * pageSize;
    if (pageOffset >= bytes.byteLength) continue;
    const pageEnd = Math.min(bytes.byteLength, pageOffset + pageSize);
    const hdrOffset = pageNum === 1 ? 100 : pageOffset;
    if (hdrOffset + 8 > pageEnd) continue;

    visited.add(pageNum);
    const pageType = bytes[hdrOffset];
    const cellCount = view.getUint16(hdrOffset + 3, false);

    if (pageType === 0x05) {
      // Interior table B-tree page: push right-most pointer first so DFS reads in ascending rowid order
      if (hdrOffset + 12 > pageEnd) continue;
      const rightMost = view.getUint32(hdrOffset + 8, false);
      const ptrStart = hdrOffset + 12;
      const children: number[] = [];
      for (let i = 0; i < cellCount; i++) {
        const ptrPos = ptrStart + i * 2;
        if (ptrPos + 2 > pageEnd) break;
        const cellRel = view.getUint16(ptrPos, false);
        const cellPos = pageOffset + cellRel;
        if (cellPos + 4 > pageEnd) continue;
        children.push(view.getUint32(cellPos, false));
      }
      if (rightMost > 0) stack.push(rightMost);
      for (let i = children.length - 1; i >= 0; i--) {
        if (children[i] > 0) stack.push(children[i]);
      }
    } else if (pageType === 0x0d) {
      // Leaf table B-tree page
      const ptrStart = hdrOffset + 8;
      for (let i = 0; i < cellCount; i++) {
        if (records.length >= maxRows) {
          truncated = true;
          break;
        }
        const ptrPos = ptrStart + i * 2;
        if (ptrPos + 2 > pageEnd) break;
        const cellRel = view.getUint16(ptrPos, false);
        const cellPos = pageOffset + cellRel;
        if (cellPos >= pageEnd) continue;

        const payloadLenVar = readVarint(bytes, cellPos, pageEnd);
        const rowidVar = readVarint(bytes, payloadLenVar.next, pageEnd);
        const payloadStart = rowidVar.next;
        // Guard overflow payloads cleanly (only inline payload slice is decoded safely).
        const maxLocal = Math.min(payloadLenVar.value, pageEnd - payloadStart);
        if (maxLocal <= 0) continue;

        const decoded = decodeRecordValues(bytes, payloadStart, maxLocal, encodingCode, maxValueChars);
        records.push({ rowid: rowidVar.value, values: decoded.rawValues });
      }
    }
  }

  return { records, truncated, pagesVisited: visited.size };
}

function validateSqliteHeader(bytes: Uint8Array): { ok: true; pageSize: number; encodingCode: number } | { ok: false; error: string } {
  if (bytes.byteLength < 108) {
    return { ok: false, error: 'Database file is too small to contain a valid SQLite header.' };
  }
  const magic = new TextDecoder('ascii').decode(bytes.subarray(0, 16));
  if (magic !== SQLITE_MAGIC) {
    return { ok: false, error: 'Invalid SQLite format 3 header signature.' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawPageSize = view.getUint16(16, false);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) {
    return { ok: false, error: `Unsupported SQLite page size (${pageSize}).` };
  }
  const encodingCode = view.getUint32(56, false) || 1;
  return { ok: true, pageSize, encodingCode };
}

/**
 * Pure TypeScript, bounded, read-only SQLite 3 table B-tree reader.
 * Reads interior (0x05) and leaf (0x0d) table pages directly from extracted APK database bytes
 * with strict cycle/page/row limits and automatic redaction of sensitive column names.
 */
export function readSqliteTableRows(
  bytes: Uint8Array,
  tableName: string,
  options?: SqliteBtreeReadOptions,
): SqliteBtreeReadResult {
  const maxRows = Math.max(1, Math.min(options?.maxRows ?? DEFAULT_MAX_ROWS, 200));
  const maxPages = Math.max(1, Math.min(options?.maxPages ?? DEFAULT_MAX_PAGES, 128));
  const maxValueChars = Math.max(16, Math.min(options?.maxValueChars ?? DEFAULT_MAX_VALUE_CHARS, 512));

  const hdr = validateSqliteHeader(bytes);
  if (!hdr.ok) {
    return {
      ok: false,
      tableName,
      columns: [],
      rows: [],
      truncated: false,
      redactedColumns: [],
      pagesVisited: 0,
      error: hdr.error,
    };
  }

  // Step 1: Walk sqlite_master (root page 1) to find the requested table's root page & CREATE TABLE SQL
  const masterWalk = walkTableBtree(bytes, hdr.pageSize, 1, hdr.encodingCode, 500, 16, 4096);
  const lowerTarget = tableName.toLowerCase();

  let rootPage = -1;
  let createSql = '';
  for (const rec of masterWalk.records) {
    const objType = String(rec.values[0] ?? '').toLowerCase();
    const objName = String(rec.values[1] ?? '').toLowerCase();
    const pageNum = Number(rec.values[3] ?? -1);
    const sql = String(rec.values[4] ?? '');
    if (objType === 'table' && objName === lowerTarget && Number.isInteger(pageNum) && pageNum >= 1) {
      rootPage = pageNum;
      createSql = sql;
      break;
    }
  }

  if (rootPage < 1) {
    return {
      ok: false,
      tableName,
      columns: [],
      rows: [],
      truncated: false,
      redactedColumns: [],
      pagesVisited: masterWalk.pagesVisited,
      error: `Table "${tableName}" not found in SQLite B-tree schema.`,
    };
  }

  const parsedCols = parseTableColumnsFromCreateSql(createSql);
  const tableWalk = walkTableBtree(bytes, hdr.pageSize, rootPage, hdr.encodingCode, maxRows, maxPages, maxValueChars);

  const colCount = Math.max(
    parsedCols.length,
    tableWalk.records.reduce((m, r) => Math.max(m, r.values.length), 0),
  );
  const columns: string[] = [];
  for (let i = 0; i < colCount; i++) {
    columns.push(parsedCols[i] ?? `col_${i + 1}`);
  }

  const redactedMask = columns.map((c) => SENSITIVE_COLUMN_RE.test(c));
  const redactedColumns = columns.filter((_, i) => redactedMask[i]);

  const rows: string[][] = tableWalk.records.map((rec) =>
    columns.map((col, idx) => {
      if (redactedMask[idx]) return '[REDACTED]';
      const val = rec.values[idx];
      if (val === null || val === undefined) {
        if (idx === 0 && /^id$/i.test(col) && rec.rowid > 0) return String(rec.rowid);
        return 'NULL';
      }
      return String(val);
    }),
  );

  return {
    ok: true,
    tableName,
    columns,
    rows,
    truncated: tableWalk.truncated,
    redactedColumns,
    pagesVisited: masterWalk.pagesVisited + tableWalk.pagesVisited,
  };
}

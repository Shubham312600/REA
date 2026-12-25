import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecompilerProjectData, ExtractionReport } from '../core/models';
import {
  analyzeNetworkBehavior,
  parseSqliteStatic,
  redactUrlTokens,
  runReadOnlySqliteInspectQuery,
} from './advancedInspectionEngine';
import { parseElfStatic } from './elfInspectorEngine';
import {
  applyFindingSuppressions,
  buildCombinedSecurityAnalysis,
  evaluateStaticSecurityFindings,
  exportSecurityReport,
  exportSecurityReportSarif,
} from './securityPostureEngine';

function encodeVarint(n: number): number[] {
  if (n < 128) return [n];
  return [((n >> 7) & 0x7f) | 0x80, n & 0x7f];
}

function buildSqliteRecord(typeStr: string, nameStr: string, tblStr: string, rootPage: number, sqlStr: string): number[] {
  const enc = new TextEncoder();
  const c0 = enc.encode(typeStr);
  const c1 = enc.encode(nameStr);
  const c2 = enc.encode(tblStr);
  const c4 = enc.encode(sqlStr);
  const stBytes = [
    ...encodeVarint(c0.length * 2 + 13),
    ...encodeVarint(c1.length * 2 + 13),
    ...encodeVarint(c2.length * 2 + 13),
    ...encodeVarint(1),
    ...encodeVarint(c4.length * 2 + 13),
  ];
  const hdrLen = 1 + stBytes.length;
  const header = [...encodeVarint(hdrLen), ...stBytes];
  return [...header, ...c0, ...c1, ...c2, rootPage, ...c4];
}

function buildRichSyntheticSqliteDb(options: { walHeader?: boolean; badPageSize?: boolean; freelistOverflow?: boolean } = {}): Uint8Array {
  const pageSize = 4096;
  const buf = new Uint8Array(pageSize * 2);
  const enc = new TextEncoder();
  const view = new DataView(buf.buffer);

  buf.set(enc.encode('SQLite format 3\0'), 0);
  view.setUint16(16, options.badPageSize ? 1234 : pageSize, false);
  buf[18] = options.walHeader ? 2 : 1; // write version
  buf[19] = options.walHeader ? 2 : 1; // read version
  view.setUint32(28, 2, false); // page count in header
  view.setUint32(36, options.freelistOverflow ? 99 : 0, false); // freelist count
  view.setUint32(40, 12, false); // schema version
  view.setUint32(56, 1, false); // UTF-8
  view.setUint32(60, 4, false); // user version
  view.setUint32(68, 0x1234, false); // application_id

  const records = [
    buildSqliteRecord('table', 'accounts', 'accounts', 2, 'CREATE TABLE accounts (id INTEGER PRIMARY KEY, email TEXT, auth_token TEXT)'),
    buildSqliteRecord('view', 'v_accounts', 'accounts', 0, 'CREATE VIEW v_accounts AS SELECT id FROM accounts'),
    buildSqliteRecord('index', 'idx_accounts_email', 'accounts', 3, 'CREATE INDEX idx_accounts_email ON accounts(email)'),
    buildSqliteRecord('trigger', 'trg_accounts_audit', 'accounts', 0, 'CREATE TRIGGER trg_accounts_audit AFTER INSERT ON accounts BEGIN SELECT 1; END'),
  ];

  buf[100] = 0x0d; // leaf table B-tree
  view.setUint16(103, records.length, false);
  let cursor = pageSize;
  for (let i = 0; i < records.length; i++) {
    const payload = records[i];
    const cell = [...encodeVarint(payload.length), ...encodeVarint(i + 1), ...payload];
    cursor -= cell.length;
    buf.set(cell, cursor);
    view.setUint16(108 + i * 2, cursor, false);
  }
  view.setUint16(105, cursor, false);
  return buf;
}

function buildAdvancedSyntheticElf64(): Uint8Array {
  const enc = new TextEncoder();
  const shstrStr = '\0.shstrtab\0.dynstr\0.dynamic\0.dynsym\0.rela.plt\0.note.gnu.build-id\0.note.gnu.property\0';
  const dynstrStr = '\0liblog.so\0libsec.so\0/vendor/lib64\0/system/lib64\0dlopen\0Java_com_rea_check\0';

  const shstrBytes = enc.encode(shstrStr);
  const dynstrBytes = enc.encode(dynstrStr);

  // Offsets inside .dynstr:
  const offLiblog = 1;
  const offSoname = dynstrStr.indexOf('libsec.so');
  const offRpath = dynstrStr.indexOf('/vendor/lib64');
  const offRunpath = dynstrStr.indexOf('/system/lib64');
  const offDlopen = dynstrStr.indexOf('dlopen');
  const offJni = dynstrStr.indexOf('Java_com_rea_check');

  // .dynamic: DT_NEEDED, DT_SONAME, DT_RPATH(15), DT_RUNPATH(29), DT_NULL
  const dynamicBytes = new Uint8Array(16 * 5);
  const dv = new DataView(dynamicBytes.buffer);
  dv.setUint32(0, 1, true); dv.setUint32(8, offLiblog, true);
  dv.setUint32(16, 14, true); dv.setUint32(24, offSoname, true);
  dv.setUint32(32, 15, true); dv.setUint32(40, offRpath, true);
  dv.setUint32(48, 29, true); dv.setUint32(56, offRunpath, true);
  dv.setUint32(64, 0, true);

  // .dynsym: NULL + dlopen (imported) + Java_com_rea_check (exported)
  const dynsymBytes = new Uint8Array(24 * 3);
  const sv = new DataView(dynsymBytes.buffer);
  sv.setUint32(24, offDlopen, true);
  dynsymBytes[24 + 4] = (1 << 4) | 2;
  sv.setUint16(24 + 6, 0, true); // SHN_UNDEF
  sv.setUint32(48, offJni, true);
  dynsymBytes[48 + 4] = (1 << 4) | 2;
  sv.setUint16(48 + 6, 1, true);

  // .rela.plt: 2 entries * 24 bytes
  const relaBytes = new Uint8Array(48);

  // .note.gnu.build-id: namesz=4 ("GNU\0"), descsz=4 (0xde,0xad,0xbe,0xef), type=3
  const buildIdNote = new Uint8Array(20);
  const bv = new DataView(buildIdNote.buffer);
  bv.setUint32(0, 4, true);
  bv.setUint32(4, 4, true);
  bv.setUint32(8, 3, true);
  buildIdNote.set([0x47, 0x4e, 0x55, 0x00, 0xde, 0xad, 0xbe, 0xef], 12);

  // .note.gnu.property: namesz=4 ("GNU\0"), descsz=16, type=5, AArch64 feature (0xc0000000) with BTI+PAC (0x3)
  const propNote = new Uint8Array(32);
  const pv = new DataView(propNote.buffer);
  pv.setUint32(0, 4, true);
  pv.setUint32(4, 16, true);
  pv.setUint32(8, 5, true);
  propNote.set([0x47, 0x4e, 0x55, 0x00], 12);
  pv.setUint32(16, 0xc0000000, true); // GNU_PROPERTY_AARCH64_FEATURE_1_AND
  pv.setUint32(20, 4, true);
  pv.setUint32(24, 3, true); // BTI | PAC

  // 2 program headers: PT_GNU_STACK (RWE=7 => exec stack!), PT_LOAD (no PT_GNU_RELRO)
  const phoff = 64;
  const phnum = 2;
  const offShstr = phoff + phnum * 56;
  const offDynstr = offShstr + shstrBytes.length;
  const offDynamic = offDynstr + dynstrBytes.length;
  const offDynsym = offDynamic + dynamicBytes.length;
  const offRela = offDynsym + dynsymBytes.length;
  const offBuildId = offRela + relaBytes.length;
  const offProp = offBuildId + buildIdNote.length;
  const shoff = offProp + propNote.length;
  const numSections = 8; // NULL + 7
  const buf = new Uint8Array(shoff + numSections * 64);
  const view = new DataView(buf.buffer);

  buf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
  view.setUint16(16, 3, true); // ET_DYN
  view.setUint16(18, 183, true); // EM_AARCH64
  view.setUint32(32, phoff, true); // e_phoff
  view.setUint32(40, shoff, true); // e_shoff
  view.setUint16(52, 64, true);
  view.setUint16(54, 56, true); // e_phentsize
  view.setUint16(56, phnum, true); // e_phnum
  view.setUint16(58, 64, true); // e_shentsize
  view.setUint16(60, numSections, true);
  view.setUint16(62, 1, true); // e_shstrndx

  // Program header 0: PT_GNU_STACK with PF_R|PF_W|PF_X
  view.setUint32(phoff, 0x6474e551, true);
  view.setUint32(phoff + 4, 7, true);
  // Program header 1: PT_LOAD with PF_R|PF_X
  view.setUint32(phoff + 56, 1, true);
  view.setUint32(phoff + 56 + 4, 5, true);

  buf.set(shstrBytes, offShstr);
  buf.set(dynstrBytes, offDynstr);
  buf.set(dynamicBytes, offDynamic);
  buf.set(dynsymBytes, offDynsym);
  buf.set(relaBytes, offRela);
  buf.set(buildIdNote, offBuildId);
  buf.set(propNote, offProp);

  const writeSec = (idx: number, name: string, type: number, offset: number, size: number, link: number, entsize: number) => {
    const o = shoff + idx * 64;
    view.setUint32(o, shstrStr.indexOf(name), true);
    view.setUint32(o + 4, type, true);
    view.setUint32(o + 24, offset, true);
    view.setUint32(o + 32, size, true);
    view.setUint32(o + 40, link, true);
    view.setUint32(o + 56, entsize, true);
  };
  writeSec(1, '.shstrtab', 3, offShstr, shstrBytes.length, 0, 0);
  writeSec(2, '.dynstr', 3, offDynstr, dynstrBytes.length, 0, 0);
  writeSec(3, '.dynamic', 6, offDynamic, dynamicBytes.length, 2, 16);
  writeSec(4, '.dynsym', 11, offDynsym, dynsymBytes.length, 2, 24);
  writeSec(5, '.rela.plt', 4, offRela, relaBytes.length, 4, 24);
  writeSec(6, '.note.gnu.build-id', 7, offBuildId, buildIdNote.length, 0, 0);
  writeSec(7, '.note.gnu.property', 7, offProp, propNote.length, 0, 0);

  return buf;
}

describe('Batch 4 advanced inspection upgrades', () => {
  it('validates SQLite header integrity, WAL/SHM companions, views/indexes/triggers, and read-only query guard', () => {
    const okDb = parseSqliteStatic(
      buildRichSyntheticSqliteDb({ walHeader: true }),
      'assets/data.db',
      'h1',
      { wal: true, shm: true },
    );
    assert.equal(okDb.info.parseStatus, 'PARSED');
    assert.equal(okDb.info.journalMode, 'WAL');
    assert.equal(okDb.info.walCompanionPresent, true);
    assert.equal(okDb.info.shmCompanionPresent, true);
    assert.equal(okDb.info.integrity?.status, 'WARNING');
    assert.equal(okDb.info.tables.length, 1);
    assert.equal(okDb.info.views?.length, 1);
    assert.equal(okDb.info.indexes?.length, 1);
    assert.equal(okDb.info.triggers?.length, 1);
    assert.equal(okDb.info.sourceClassification, 'STATIC_PACKAGED_FILE');
    assert.ok(okDb.redactedFieldCount >= 2); // email, auth_token

    const invalidDb = parseSqliteStatic(
      buildRichSyntheticSqliteDb({ badPageSize: true, freelistOverflow: true }),
      'assets/corrupt.db',
      'h2',
    );
    assert.equal(invalidDb.info.integrity?.status, 'INVALID');

    // Read-only query runner
    const masterRes = runReadOnlySqliteInspectQuery(okDb.info, 'SELECT * FROM sqlite_master');
    assert.equal(masterRes.allowed, true);
    assert.equal(masterRes.rows.length, 4);

    const tblRes = runReadOnlySqliteInspectQuery(okDb.info, 'PRAGMA table_info(accounts)');
    assert.equal(tblRes.allowed, true);
    assert.equal(tblRes.rows.length, 3);
    assert.match(tblRes.rows[2][3], /REDACTED/);

    const integRes = runReadOnlySqliteInspectQuery(okDb.info, 'PRAGMA integrity_check');
    assert.equal(integRes.allowed, true);
    assert.ok(integRes.rows.length >= 1);

    // Strictly block mutating / multi-statement queries
    assert.equal(runReadOnlySqliteInspectQuery(okDb.info, 'DROP TABLE accounts').allowed, false);
    assert.equal(runReadOnlySqliteInspectQuery(okDb.info, 'DELETE FROM accounts').allowed, false);
    assert.equal(runReadOnlySqliteInspectQuery(okDb.info, 'SELECT * FROM sqlite_master; DROP TABLE accounts').allowed, false);
    assert.equal(runReadOnlySqliteInspectQuery(okDb.info, 'PRAGMA writable_schema = ON').allowed, false);
    assert.equal(runReadOnlySqliteInspectQuery(okDb.info, 'SELECT * FROM accounts').allowed, false);
  });

  it('extracts ws/wss URLs with offsets, redacts basic-auth creds, flags sample hosts, and parses pin-set expiry & debug-overrides', async () => {
    const basicAuth = redactUrlTokens('https://admin:SecretPass99@api.prod.example/v1?api_key=XYZ123456');
    assert.equal(basicAuth.value.includes('SecretPass99'), false);
    assert.equal(basicAuth.value.includes('XYZ123456'), false);
    assert.equal(basicAuth.redactionsApplied, 2);

    const extraction: ExtractionReport = {
      projectId: 'p-net',
      extractionVersion: 1,
      status: 'COMPLETED',
      completedAtEpochMs: 1000,
      totalEntries: 1,
      totalUncompressedBytes: 100,
      categoryCounts: { MANIFEST: 1, DEX: 0, RESOURCES: 0, LAYOUTS: 0, ASSETS: 0, NATIVE_LIBS: 0, SIGNING: 0, OTHER: 0 },
      warnings: [],
      manifestOverview: {
        packageName: 'com.demo.net',
        versionName: '1.0',
        versionCode: 1,
        minSdkVersion: 24,
        targetSdkVersion: 35,
        appLabel: 'Net',
        debuggable: false,
        resizeableActivity: true,
        permissions: ['android.permission.INTERNET'],
        components: [],
        decodedXml: '<manifest />',
        isBinaryDecoded: true,
        warnings: [],
      },
      artifacts: [],
    };
    const dec: DecompilerProjectData = {
      job: {
        jobId: 'j1',
        projectId: 'p-net',
        cacheKey: 'k1',
        providerId: 'builtin',
        providerVersion: '1',
        extractionVersion: 1,
        activeMappingSha256: null,
        status: 'COMPLETED',
        completedAtEpochMs: 1000,
        totalDexCount: 1,
        totalClassCount: 1,
        decompiledClassCount: 1,
        totalMethodCount: 1,
        decodedResourceCount: 0,
        cacheHit: false,
        warnings: [],
      },
      classes: [
        {
          classId: 'c1',
          dexFileName: 'classes.dex',
          descriptor: 'Lcom/demo/net/SocketClient;',
          packageName: 'com.demo.net',
          simpleName: 'SocketClient',
          effectiveDisplayName: 'SocketClient',
          superClassDescriptor: null,
          interfaces: [],
          accessFlags: ['public'],
          fields: [],
          methods: [],
          stringConstants: [
            'prefix wss://stream.example.com/live?token=TOPSECRET',
            'http://real-endpoint.company.invalid/v2',
          ],
          hasLineNumbers: false,
          isObfuscated: false,
          javaLikeCode: 'import com.android.volley.RequestQueue; import io.ktor.client.HttpClient;',
          smaliCode: '',
          warnings: [],
        },
      ],
      resources: [],
      xmlDocuments: [
        {
          path: 'res/xml/network_security_config.xml',
          type: 'xml',
          content: `<network-security-config>
            <domain-config><pin-set expiration="2020-01-01"><pin digest="SHA-256">ABCDEFGHIJKLMNOP</pin></pin-set></domain-config>
            <debug-overrides><trust-anchors><certificates src="user" /></trust-anchors></debug-overrides>
          </network-security-config>`,
        },
      ],
      dexVersions: [],
    };

    const report = await analyzeNetworkBehavior('p-net', extraction, dec, null, true);
    assert.equal(report.networkSecurityConfig?.pinExpiration, '2020-01-01');
    assert.deepEqual(report.networkSecurityConfig?.pinAlgorithms, ['SHA-256']);
    assert.equal(report.networkSecurityConfig?.debugOverridesPresent, true);
    assert.equal(report.networkSecurityConfig?.debugOverridesTrustsUserCerts, true);
    // user CA inside <debug-overrides> must NOT flip base trustsUserCertificates
    assert.equal(report.networkSecurityConfig?.trustsUserCertificates, false);

    const wssInd = report.staticIndicators.find((i) => i.scheme === 'wss');
    assert.ok(wssInd);
    assert.equal(wssInd.charOffset, 7); // "prefix " length
    assert.equal(wssInd.isSampleOrTestHost, true);
    assert.equal(wssInd.value.includes('TOPSECRET'), false);

    assert.ok(report.staticIndicators.some((i) => i.libraryName === 'Volley'));
    assert.ok(report.staticIndicators.some((i) => i.libraryName === 'Ktor Client'));
  });

  it('extracts ELF Build-ID, GNU properties, RPATH/RUNPATH, relocations, program headers, and risk indicators', () => {
    const elf = parseElfStatic(buildAdvancedSyntheticElf64(), 'lib/arm64-v8a/libsec.so', 'sha');
    assert.equal(elf.parseStatus, 'PARSED');
    assert.equal(elf.soname, 'libsec.so');
    assert.equal(elf.rpath, '/vendor/lib64');
    assert.equal(elf.runpath, '/system/lib64');
    assert.equal(elf.buildIdHex, 'deadbeef');
    assert.deepEqual(elf.gnuProperties, ['AArch64_BTI', 'AArch64_PAC']);
    assert.equal(elf.relocationCount, 2);
    assert.equal(elf.hasExecutableStack, true);
    assert.equal(elf.hasRelro, false);
    assert.ok(elf.riskIndicators?.some((r) => r.id === 'elf_exec_stack' && r.severity === 'HIGH'));
    assert.ok(elf.riskIndicators?.some((r) => r.id === 'elf_no_relro'));
    assert.ok(elf.riskIndicators?.some((r) => r.id === 'elf_rpath_present'));
    assert.ok(elf.riskIndicators?.some((r) => r.id === 'elf_dynamic_loader_refs'));
    assert.ok(elf.riskIndicators?.some((r) => r.id === 'elf_jni_exports'));
    assert.match(elf.abiCompatibilityNote ?? '', /64-bit ARM/);
  });

  it('exports valid redacted SARIF 2.1.0 with rule dedup, suppressions, missing evidence, and combined ELF/NSC findings', () => {
    const base = evaluateStaticSecurityFindings({
      manifest: {
        packageName: 'com.demo.sarif',
        versionName: '1.0',
        versionCode: 1,
        minSdkVersion: 24,
        targetSdkVersion: 35,
        appLabel: 'Sarif',
        debuggable: true,
        allowBackup: false,
        usesCleartextTraffic: false,
        resizeableActivity: true,
        permissions: [],
        components: [],
        decodedXml: '<manifest />',
        isBinaryDecoded: true,
        warnings: [],
      },
      decompilerData: null,
      nowEpochMs: 1_700_000_000_000,
    });
    const suppressed = {
      ...base,
      findings: applyFindingSuppressions(
        base.findings,
        [{ ruleId: 'MAN-001', rationale: 'Internal QA build' }],
        1_700_000_000_000,
      ),
    };

    const sarifStr = exportSecurityReportSarif(suppressed, { toolVersion: '1.28.0' });
    const sarif = JSON.parse(sarifStr) as {
      version: string;
      runs: {
        tool: { driver: { name: string; version: string; rules: { id: string }[] } };
        invocations: { toolExecutionNotifications: { message: { text: string } }[] }[];
        results: { ruleId: string; level: string; suppressions?: { justification: string }[]; properties: { classification: string } }[];
      }[];
    };
    assert.equal(sarif.version, '2.1.0');
    assert.equal(sarif.runs[0].tool.driver.version, '1.28.0');
    assert.equal(sarif.runs[0].tool.driver.rules.length, 1);
    assert.equal(sarif.runs[0].results[0].ruleId, 'MAN-001');
    assert.equal(sarif.runs[0].results[0].level, 'error');
    assert.equal(sarif.runs[0].results[0].suppressions?.[0].justification, 'Internal QA build');
    assert.equal(sarif.runs[0].results[0].properties.classification, 'STATIC');
    assert.ok(sarif.runs[0].invocations[0].toolExecutionNotifications.length >= 1);

    const viaWrapper = exportSecurityReport(suppressed, 'sarif');
    assert.equal(JSON.parse(viaWrapper).version, '2.1.0');

    const combined = buildCombinedSecurityAnalysis({
      manifest: null,
      decompilerData: null,
      snapshot: null,
    });
    assert.equal(combined.missingEvidence.length, 3);
  });
});

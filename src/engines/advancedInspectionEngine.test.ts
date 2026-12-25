import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  DecompilerProjectData,
  ExtractionReport,
  InspectorProject,
} from '../core/models';
import { ELF_PARSER_LIMITS, parseElfStatic } from './elfInspectorEngine';
import {
  analyzeManifestAndPermissions,
  analyzeNetworkBehavior,
  attemptRootSessionOptIn,
  buildAdvancedToolsRegistry,
  createDefaultRootAdapterState,
  createInMemoryAdvancedStore,
  exportRedactedAdvancedReport,
  parseSqliteStatic,
  redactSensitiveValue,
  runAdvancedDiagnostics,
  runAdvancedInspectionSuite,
} from './advancedInspectionEngine';

// Helper to synthesize a minimal valid ELF64 LSB shared object with .shstrtab, .dynstr, .dynamic, .dynsym, .rodata
function buildSyntheticElf64(): Uint8Array {
  const enc = new TextEncoder();
  const shstrStr = '\0.shstrtab\0.dynstr\0.dynamic\0.dynsym\0.rodata\0';
  const dynstrStr = '\0liblog.so\0libnative.so\0Java_com_demo_init\0__android_log_print\0';
  const rodataStr = 'hello_native_ok\0api_key=SECRET12345678\0';

  const shstrBytes = enc.encode(shstrStr);
  const dynstrBytes = enc.encode(dynstrStr);
  const rodataBytes = enc.encode(rodataStr);

  // .dynamic: DT_NEEDED (liblog.so), DT_SONAME (libnative.so), DT_NULL
  const dynamicBytes = new Uint8Array(16 * 3);
  const dynView = new DataView(dynamicBytes.buffer);
  dynView.setUint32(0, 1, true); // DT_NEEDED
  dynView.setUint32(8, 1, true); // offset of "liblog.so"
  dynView.setUint32(16, 14, true); // DT_SONAME
  dynView.setUint32(24, 11, true); // offset of "libnative.so"
  dynView.setUint32(32, 0, true); // DT_NULL

  // .dynsym: NULL, Java_com_demo_init (GLOBAL FUNC, shndx=5), __android_log_print (GLOBAL FUNC, shndx=0 => IMPORTED)
  const dynsymBytes = new Uint8Array(24 * 3);
  const symView = new DataView(dynsymBytes.buffer);
  // Entry 1: exported
  symView.setUint32(24, 24, true); // offset of "Java_com_demo_init"
  dynsymBytes[24 + 4] = (1 << 4) | 2; // STB_GLOBAL | STT_FUNC
  symView.setUint16(24 + 6, 5, true); // defined in section 5 (.rodata dummy)
  symView.setUint32(24 + 8, 0x1040, true);
  symView.setUint32(24 + 16, 32, true);
  // Entry 2: imported
  symView.setUint32(48, 43, true); // offset of "__android_log_print"
  dynsymBytes[48 + 4] = (1 << 4) | 2; // STB_GLOBAL | STT_FUNC
  symView.setUint16(48 + 6, 0, true); // SHN_UNDEF

  const offShstr = 64;
  const offDynstr = offShstr + shstrBytes.length;
  const offDynamic = offDynstr + dynstrBytes.length;
  const offDynsym = offDynamic + dynamicBytes.length;
  const offRodata = offDynsym + dynsymBytes.length;
  const shoff = offRodata + rodataBytes.length;
  const numSections = 6; // NULL + 5
  const total = shoff + numSections * 64;

  const buf = new Uint8Array(total);
  const view = new DataView(buf.buffer);
  // ELF header
  buf[0] = 0x7f; buf[1] = 0x45; buf[2] = 0x4c; buf[3] = 0x46;
  buf[4] = 2; // ELF64
  buf[5] = 1; // LSB
  buf[6] = 1; // EV_CURRENT
  view.setUint16(16, 3, true); // ET_DYN
  view.setUint16(18, 183, true); // EM_AARCH64
  view.setUint32(20, 1, true);
  view.setUint32(24, 0x1000, true); // e_entry
  view.setUint32(40, shoff, true); // e_shoff
  view.setUint16(52, 64, true); // e_ehsize
  view.setUint16(58, 64, true); // e_shentsize
  view.setUint16(60, numSections, true); // e_shnum
  view.setUint16(62, 1, true); // e_shstrndx = .shstrtab

  buf.set(shstrBytes, offShstr);
  buf.set(dynstrBytes, offDynstr);
  buf.set(dynamicBytes, offDynamic);
  buf.set(dynsymBytes, offDynsym);
  buf.set(rodataBytes, offRodata);

  const writeSec = (idx: number, nameOff: number, type: number, flags: number, offset: number, size: number, link: number, entsize: number) => {
    const o = shoff + idx * 64;
    view.setUint32(o, nameOff, true);
    view.setUint32(o + 4, type, true);
    view.setUint32(o + 8, flags, true);
    view.setUint32(o + 24, offset, true);
    view.setUint32(o + 32, size, true);
    view.setUint32(o + 40, link, true);
    view.setUint32(o + 56, entsize, true);
  };
  writeSec(1, 1, 3, 0, offShstr, shstrBytes.length, 0, 0); // .shstrtab
  writeSec(2, 11, 3, 2, offDynstr, dynstrBytes.length, 0, 0); // .dynstr
  writeSec(3, 19, 6, 3, offDynamic, dynamicBytes.length, 2, 16); // .dynamic -> .dynstr
  writeSec(4, 28, 11, 2, offDynsym, dynsymBytes.length, 2, 24); // .dynsym -> .dynstr
  writeSec(5, 36, 1, 2, offRodata, rodataBytes.length, 0, 0); // .rodata

  return buf;
}

// Helper to synthesize a minimal valid ELF32 LSB shared object header
function buildSyntheticElf32Arm(): Uint8Array {
  const buf = new Uint8Array(52);
  const view = new DataView(buf.buffer);
  buf[0] = 0x7f; buf[1] = 0x45; buf[2] = 0x4c; buf[3] = 0x46;
  buf[4] = 1; // ELF32
  buf[5] = 1; // LSB
  buf[6] = 1;
  view.setUint16(16, 3, true); // ET_DYN
  view.setUint16(18, 40, true); // EM_ARM
  view.setUint32(24, 0x800, true);
  return buf;
}

// Helper to synthesize a minimal valid SQLite 3 database with 1 table on page 1
function buildSyntheticSqliteDb(): Uint8Array {
  const pageSize = 4096;
  const buf = new Uint8Array(pageSize);
  const enc = new TextEncoder();
  const view = new DataView(buf.buffer);

  buf.set(enc.encode('SQLite format 3\0'), 0);
  view.setUint16(16, pageSize, false);
  view.setUint32(40, 7, false); // schema version
  view.setUint32(56, 1, false); // UTF-8
  view.setUint32(60, 2, false); // user version

  // Page 1 B-tree leaf table header at offset 100
  buf[100] = 0x0d; // leaf table B-tree
  view.setUint16(103, 1, false); // 1 cell

  const colType = enc.encode('table');
  const colName = enc.encode('users');
  const colTbl = enc.encode('users');
  const colSql = enc.encode('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, password_hash TEXT, api_token TEXT)');

  // Record header: hdrLen, st(type), st(name), st(tbl), st(rootpage=int8), st(sql)
  const st0 = colType.length * 2 + 13;
  const st1 = colName.length * 2 + 13;
  const st2 = colTbl.length * 2 + 13;
  const st3 = 1; // 1-byte int
  const st4 = colSql.length * 2 + 13;

  const encodeVarint = (n: number): number[] => {
    if (n < 128) return [n];
    return [((n >> 7) & 0x7f) | 0x80, n & 0x7f];
  };

  const stBytes = [
    ...encodeVarint(st0),
    ...encodeVarint(st1),
    ...encodeVarint(st2),
    ...encodeVarint(st3),
    ...encodeVarint(st4),
  ];
  const hdrLenVar = encodeVarint(1 + stBytes.length); // approximate; ensure exact:
  const hdrLen = hdrLenVar.length + stBytes.length;
  const header = [...encodeVarint(hdrLen), ...stBytes];

  const payload = [
    ...header,
    ...colType,
    ...colName,
    ...colTbl,
    2, // rootpage = 2
    ...colSql,
  ];
  const cell = [...encodeVarint(payload.length), ...encodeVarint(1), ...payload];
  const cellStart = pageSize - cell.length;
  buf.set(cell, cellStart);
  view.setUint16(105, cellStart, false); // cell content area
  view.setUint16(108, cellStart, false); // cell pointer #0
  return buf;
}

describe('Part 15 advancedInspectionEngine', () => {
  it('parses valid ELF64 (arm64-v8a) and ELF32 (armeabi-v7a) statically with redaction', () => {
    const elf64 = parseElfStatic(buildSyntheticElf64(), 'lib/arm64-v8a/libnative.so', 'abc123');
    assert.equal(elf64.parseStatus, 'PARSED');
    assert.equal(elf64.elfClass, 'ELF64');
    assert.equal(elf64.endianness, 'LITTLE');
    assert.equal(elf64.machine, 'AArch64 / ARM64 (EM_AARCH64)');
    assert.equal(elf64.abi, 'arm64-v8a');
    assert.equal(elf64.soname, 'libnative.so');
    assert.deepEqual(elf64.neededLibraries, ['liblog.so']);
    assert.ok(elf64.exportedSymbols.some((s) => s.name === 'Java_com_demo_init'));
    assert.ok(elf64.importedSymbols.some((s) => s.name === '__android_log_print'));
    assert.ok(elf64.printableStrings.some((s) => s.includes('hello_native_ok')));
    assert.ok(!elf64.printableStrings.some((s) => s.includes('SECRET12345678')));
    assert.ok(elf64.printableStrings.some((s) => s.includes('[REDACTED]')));

    const elf32 = parseElfStatic(buildSyntheticElf32Arm(), 'lib/armeabi-v7a/libold.so', 'def456');
    assert.equal(elf32.parseStatus, 'PARSED');
    assert.equal(elf32.elfClass, 'ELF32');
    assert.equal(elf32.machine, 'ARM 32-bit (EM_ARM)');
    assert.equal(elf32.abi, 'armeabi-v7a');
  });

  it('rejects malformed ELFs and enforces parser size limits safely', () => {
    const badMagic = parseElfStatic(new Uint8Array(64), 'lib/arm64-v8a/bad.so');
    assert.equal(badMagic.parseStatus, 'MALFORMED');
    assert.match(badMagic.errorMessage ?? '', /magic/i);

    const truncated = parseElfStatic(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1]), 'lib/arm64-v8a/trunc.so');
    assert.equal(truncated.parseStatus, 'MALFORMED');

    const tooBig = parseElfStatic(new Uint8Array(100), 'lib/arm64-v8a/huge.so', null, {
      ...ELF_PARSER_LIMITS,
      maxFileBytes: 50,
    });
    assert.equal(tooBig.parseStatus, 'LIMIT_EXCEEDED');
  });

  it('separates static network indicators from runtime observations, detects pinning, and redacts tokens', async () => {
    const extraction: ExtractionReport = {
      projectId: 'p1',
      extractionVersion: 1,
      status: 'COMPLETED',
      completedAtEpochMs: 1000,
      totalEntries: 2,
      totalUncompressedBytes: 1000,
      categoryCounts: { MANIFEST: 1, DEX: 0, RESOURCES: 1, LAYOUTS: 0, ASSETS: 0, NATIVE_LIBS: 0, SIGNING: 0, OTHER: 0 },
      warnings: [],
      manifestOverview: {
        packageName: 'com.demo.net',
        versionName: '1.0',
        versionCode: 1,
        minSdkVersion: 24,
        targetSdkVersion: 34,
        appLabel: 'Demo',
        debuggable: false,
        resizeableActivity: true,
        permissions: ['android.permission.INTERNET'],
        components: [],
        decodedXml: '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:usesCleartextTraffic="true"/></manifest>',
        isBinaryDecoded: true,
        warnings: [],
      },
      artifacts: [],
    };
    const dec: DecompilerProjectData = {
      job: {
        jobId: 'j1',
        projectId: 'p1',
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
        decodedResourceCount: 1,
        cacheHit: false,
        warnings: [],
      },
      classes: [
        {
          classId: 'c1',
          dexFileName: 'classes.dex',
          descriptor: 'Lcom/demo/net/ApiClient;',
          packageName: 'com.demo.net',
          simpleName: 'ApiClient',
          effectiveDisplayName: 'ApiClient',
          superClassDescriptor: null,
          interfaces: [],
          accessFlags: ['public'],
          fields: [],
          methods: [],
          stringConstants: ['https://api.example.com/v1?access_token=SUPERSECRET999'],
          hasLineNumbers: false,
          isObfuscated: false,
          javaLikeCode: 'import okhttp3.OkHttpClient;',
          smaliCode: '',
          warnings: [],
        },
      ],
      resources: [],
      xmlDocuments: [
        {
          path: 'res/xml/network_security_config.xml',
          type: 'xml',
          content: '<network-security-config><base-config cleartextTrafficPermitted="false"><pin-set><pin digest="SHA-256">AAAA</pin></pin-set></base-config></network-security-config>',
        },
      ],
      dexVersions: [],
    };

    // No runtime provider attached
    const noProv = await analyzeNetworkBehavior('p1', extraction, dec, null, true);
    assert.equal(noProv.runtimeProviderAvailable, false);
    assert.equal(noProv.runtimeObservations.length, 0);
    assert.equal(noProv.networkSecurityConfig?.hasPinSet, true);
    assert.equal(noProv.networkSecurityConfig?.pinDigestsCount, 1);
    assert.ok(!noProv.staticIndicators.some((i) => i.value.includes('SUPERSECRET999')));
    assert.ok(noProv.staticIndicators.some((i) => i.value.includes('[REDACTED]')));
    // XML namespace URL must be filtered out as non-endpoint false positive
    assert.ok(!noProv.staticIndicators.some((i) => i.value.includes('schemas.android.com')));
    assert.match(noProv.falsePositiveNotice, /does NOT|never prove/i);

    // Consented provider when unpaused
    const withProv = await analyzeNetworkBehavior(
      'p1',
      extraction,
      dec,
      {
        providerId: 'debug_net_probe',
        isConsented: true,
        availableInEnvironment: true,
        getObservations: async () => [
          {
            id: 'obs1',
            observedAtEpochMs: 2000,
            providerId: 'debug_net_probe',
            domain: 'api.example.com',
            port: 443,
            protocol: 'HTTPS',
            tlsVersion: 'TLSv1.3',
            certificateSummary: 'CN=api.example.com',
            direction: 'OUTBOUND',
            sourceNote: 'Authorized self-test metadata',
          },
        ],
      },
      false,
    );
    assert.equal(withProv.runtimeProviderAvailable, true);
    assert.equal(withProv.runtimeObservations.length, 1);
  });

  it('parses SQLite 3 header & schema, flags sensitive columns, and handles malformed DBs', () => {
    const valid = parseSqliteStatic(buildSyntheticSqliteDb(), 'assets/app.db', 'hash1');
    assert.equal(valid.info.isSqliteMagicValid, true);
    assert.equal(valid.info.parseStatus, 'PARSED');
    assert.equal(valid.info.pageSize, 4096);
    assert.equal(valid.info.textEncoding, 'UTF-8');
    assert.equal(valid.info.tables.length, 1);
    assert.equal(valid.info.tables[0].tableName, 'users');
    assert.ok(valid.redactedFieldCount >= 3); // email, password_hash, api_token

    const encrypted = parseSqliteStatic(new Uint8Array(128).fill(0x55), 'assets/secret.db', 'hash2');
    assert.equal(encrypted.info.parseStatus, 'MALFORMED');
    assert.match(encrypted.info.warnings[0] ?? '', /SQLCipher|magic/i);
  });

  it('analyzes manifest permissions neutrally and detects ABI gaps, large files, and evidence', () => {
    const extraction: ExtractionReport = {
      projectId: 'p2',
      extractionVersion: 1,
      status: 'COMPLETED',
      completedAtEpochMs: 1000,
      totalEntries: 2,
      totalUncompressedBytes: 2_500_000,
      categoryCounts: { MANIFEST: 1, DEX: 0, RESOURCES: 0, LAYOUTS: 0, ASSETS: 1, NATIVE_LIBS: 1, SIGNING: 0, OTHER: 0 },
      warnings: [],
      manifestOverview: {
        packageName: 'com.demo.sample',
        versionName: '2.0',
        versionCode: 2,
        minSdkVersion: 23,
        targetSdkVersion: 34,
        appLabel: 'Sample',
        debuggable: false,
        resizeableActivity: true,
        permissions: ['android.permission.CAMERA', 'android.permission.INTERNET'],
        components: [
          { kind: 'provider', name: 'com.demo.sample.DataProvider', exported: true, isLauncher: false, intentActions: [] },
        ],
        decodedXml: '<manifest><provider android:name="com.demo.sample.DataProvider" android:authorities="com.demo.sample.provider" android:exported="true"/></manifest>',
        isBinaryDecoded: true,
        warnings: [],
      },
      artifacts: [
        {
          id: 'a1',
          projectId: 'p2',
          extractionVersion: 1,
          archivePath: 'assets/model.bin',
          outputRelativePath: 'assets/model.bin',
          category: 'ASSETS',
          byteSize: 2_000_000,
          compressedSize: 1_000_000,
          sha256Hex: 'h1',
          isText: false,
        },
      ],
    };

    const manifestReport = analyzeManifestAndPermissions(extraction, null);
    assert.equal(manifestReport.sensitivePermissionCount, 1);
    assert.equal(manifestReport.exportedComponentCount, 1);
    assert.equal(manifestReport.components[0].providerAuthorities, 'com.demo.sample.provider');
    assert.match(manifestReport.runtimeGrantDisclaimer, /do NOT prove/i);
    assert.ok(!JSON.stringify(manifestReport).toLowerCase().includes('this app is malicious'));

    const diags = runAdvancedDiagnostics(
      extraction,
      null,
      manifestReport,
      {
        analyzedAtEpochMs: 1,
        declaredNetworkPermissions: ['android.permission.INTERNET'],
        usesCleartextTraffic: null,
        networkSecurityConfig: null,
        staticIndicators: [],
        runtimeProviderAvailable: false,
        runtimeProviderStatus: 'none',
        runtimeObservations: [],
        tlsPinningLimitations: [],
        privacyGuarantees: [],
        falsePositiveNotice: 'static',
      },
      {
        analyzedAtEpochMs: 1,
        libraries: [],
        elfResults: [],
        abisDetected: ['armeabi-v7a'],
        parserLimits: { maxFileBytes: 1, maxSections: 1, maxSymbols: 1, maxStrings: 1 },
        executedAnyLibrary: false,
        limitations: [],
      },
    );
    assert.ok(diags.some((d) => d.category === 'EXPORTED_COMPONENT'));
    assert.ok(diags.some((d) => d.category === 'LARGE_RESOURCE'));
    assert.ok(diags.some((d) => d.category === 'NATIVE_ABI_GAP'));
    for (const d of diags) {
      assert.ok(d.evidence.location.length > 0);
      assert.ok(d.limitation.length > 0);
      assert.ok(d.severityRationale.length > 0);
    }
  });

  it('keeps root adapter disabled and failing closed, enforces project isolation & redaction on export', async () => {
    const registry = buildAdvancedToolsRegistry();
    const rootCap = registry.find((c) => c.id === 'optional_root_adapter');
    assert.equal(rootCap?.state, 'DISABLED_BY_USER');

    const rootInit = createDefaultRootAdapterState();
    assert.equal(rootInit.enabledForSession, false);
    const declined = attemptRootSessionOptIn(rootInit, false);
    assert.equal(declined.enabledForSession, false);
    const acked = attemptRootSessionOptIn(rootInit, true);
    assert.equal(acked.enabledForSession, false); // Fails closed!
    assert.equal(acked.changesSystemSettings, false);
    assert.equal(acked.readsUnrelatedApps, false);

    // Project isolation & deletion in isolated store
    const store = createInMemoryAdvancedStore();
    const baseProject: InspectorProject = {
      id: 'projA',
      name: 'Project A',
      packageNameHint: 'com.a',
      versionName: '1.0',
      versionCode: 1,
      minSdkVersion: 24,
      targetSdkVersion: 34,
      appLabel: 'A',
      containerType: 'APK',
      internalSourceCopyPath: null,
      dexCount: 0,
      nativeAbis: [],
      splitCount: 0,
      validationStatus: 'VALID',
      warningsSummary: null,
      projectState: 'READY',
      analysisStatus: 'INDEXED',
      latestExtractionStatus: 'COMPLETED',
      latestExtractionVersion: 1,
      fileMetadata: { displayName: 'a.apk', byteSize: 100, mimeType: 'application/vnd.android.package-archive', sha256Hex: 'aa', sourceUriReference: 'file', importedAtEpochMs: 1, isReadOnlySource: true },
      workspaceRelativePath: 'projA',
      createdAtEpochMs: 1,
      lastOpenedAtEpochMs: 1,
    };

    const snapA = await runAdvancedInspectionSuite({
      project: baseProject,
      extraction: null,
      decompilerData: null,
      readBytes: async () => undefined,
      privacySettings: { runtimeCollectionPaused: true, redactSensitiveValues: true, disabledToolIds: ['optional_root_adapter'], retentionNote: 'local' },
    });
    const snapB = { ...snapA, projectId: 'projB' };
    await store.saveSnapshot(snapA);
    await store.saveSnapshot(snapB);
    await store.deleteProjectAdvancedData('projA');
    assert.equal(await store.getSnapshot('projA'), undefined);
    assert.equal((await store.getSnapshot('projB'))?.projectId, 'projB');

    const redacted = redactSensitiveValue('Bearer eyJhbGciOiJIUzI1NiJ9 email=user@example.com');
    assert.ok(!redacted.value.includes('user@example.com'));
    assert.ok(!redacted.value.includes('eyJhbGciOiJIUzI1NiJ9'));

    const exported = exportRedactedAdvancedReport(snapB);
    assert.ok(exported.includes('"executedAnyLibrary": false'));
  });
});

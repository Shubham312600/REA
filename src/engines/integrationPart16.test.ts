import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_BUILD_INFO,
  SECURITY_POLICY,
  createSecurityLimitsFromPreset,
  validateApkSize,
  validateCompressionRatio,
  validateSafeArchivePath,
  validateSingleEntrySize,
} from '../core/security';
import { inspectCapabilities, inspectPermissionAudit } from '../core/capabilities';
import { redactLogText, sanitizeRuntimeDetail } from '../core/logger';
import {
  applyWorkingCopyToDecompilerData,
  buildUpdateRequestFromRevisions,
  createImportedApkProvider,
  planLiveUpdate,
} from './liveUpdateEngine';
import { parseElfStatic } from './elfInspectorEngine';
import { runAdvancedInspectionSuite } from './advancedInspectionEngine';
import type { DecompilerProjectData, WorkingCopyRevision } from '../core/models';

describe('Part 16 Final Integration, Security & Performance', () => {
  it('enforces immutable security policy flags and blocks adversarial archive inputs', () => {
    assert.equal(SECURITY_POLICY.AUTO_INSTALL_ALLOWED, false);
    assert.equal(SECURITY_POLICY.DYNAMIC_CODE_LOADING_ALLOWED, false);
    assert.equal(SECURITY_POLICY.EXTRACTED_NATIVE_EXECUTION_ALLOWED, false);
    assert.equal(SECURITY_POLICY.ORIGINAL_SOURCE_READ_ONLY, true);
    assert.equal(SECURITY_POLICY.BROAD_STORAGE_PERMISSION_REQUIRED, false);
    assert.equal(SECURITY_POLICY.ACCESSIBILITY_WORKAROUND_ALLOWED, false);
    assert.equal(SECURITY_POLICY.ROOT_REQUIRED_FOR_STANDARD_MODE, false);
    assert.equal(APP_BUILD_INFO.versionName, '2.0.117');
    assert.equal(APP_BUILD_INFO.versionCode, 219);

    const limits = createSecurityLimitsFromPreset('STANDARD');
    const badPaths = [
      '',
      '../evil.so',
      'lib/../../etc/passwd',
      '/absolute/path.xml',
      '\\windows\\system32\\cmd.exe',
      'C:/secret.jks',
      'res/values/ok\x00.xml',
      'a/'.repeat(limits.maxDirectoryDepth + 2) + 'x.xml',
      'a'.repeat(limits.maxEntryPathLength + 5),
    ];
    for (const p of badPaths) {
      const res = validateSafeArchivePath(p, limits);
      assert.equal(res.ok, false, `Expected path to be rejected: ${JSON.stringify(p)}`);
    }

    const okPath = validateSafeArchivePath('res/values/strings.xml', limits);
    assert.equal(okPath.ok, true);
    if (okPath.ok) assert.equal(okPath.normalizedPath, 'res/values/strings.xml');

    assert.ok(validateApkSize(0, limits) !== null);
    assert.ok(validateApkSize(limits.maxApkSizeBytes + 1, limits) !== null);
    assert.ok(validateSingleEntrySize(limits.maxSingleEntryBytes + 1, limits) !== null);
    assert.ok(validateCompressionRatio(1000, 200_000, limits) !== null); // 200:1 bomb >= 64 KiB
    assert.equal(validateCompressionRatio(100_000, 200_000, limits), null); // 2:1 normal
  });

  it('redacts sensitive secrets from operational logs and runtime details', () => {
    const raw =
      'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c api_key=sk-test-secret123 user=analyst@example.com content://com.demo/private/1 path=/Users/dev/keystore.jks sig=0123456789abcdef0123456789abcdef';
    const logRes = redactLogText(raw);
    assert.ok(logRes.redactionCount >= 5);
    assert.ok(!logRes.sanitizedText.includes('sk-test-secret123'));
    assert.ok(!logRes.sanitizedText.includes('analyst@example.com'));
    assert.ok(!logRes.sanitizedText.includes('/Users/dev/keystore.jks'));
    assert.ok(!logRes.sanitizedText.includes('0123456789abcdef0123456789abcdef'));

    const rtRes = sanitizeRuntimeDetail('https://example.com/auth?token=MY_SECRET_TOKEN\x00\x07');
    assert.equal(rtRes.redacted, true);
    assert.ok(!rtRes.text.includes('MY_SECRET_TOKEN'));
    assert.ok(!rtRes.text.includes('\x00'));
  });

  it('preserves original APK/decompiler immutability across edit -> preview sync -> release guard (Workflows B & E)', () => {
    const original: DecompilerProjectData = {
      job: {
        jobId: 'j16',
        projectId: 'p16',
        cacheKey: 'orig_k1',
        providerId: 'builtin',
        providerVersion: '1',
        extractionVersion: 1,
        activeMappingSha256: null,
        status: 'COMPLETED',
        completedAtEpochMs: 1000,
        totalDexCount: 1,
        totalClassCount: 0,
        decompiledClassCount: 0,
        totalMethodCount: 0,
        decodedResourceCount: 1,
        cacheHit: false,
        warnings: [],
      },
      classes: [],
      resources: [
        {
          resourceIdHex: '0x7f010001',
          type: 'string',
          name: 'app_name',
          qualifier: '',
          value: 'Original Title',
          isFilePath: false,
        },
      ],
      xmlDocuments: [
        {
          path: 'res/values/strings.xml',
          type: 'values',
          content: '<resources><string name="app_name">Original Title</string></resources>',
        },
      ],
      dexVersions: [],
    };
    const originalSnapshot = JSON.stringify(original);

    const workingRev: WorkingCopyRevision = {
      revisionId: 'rev_1',
      projectId: 'p16',
      artifactId: 'art_strings',
      artifactPath: 'res/values/strings.xml',
      format: 'DECODED_XML',
      workingRevisionNumber: 1,
      parentRevisionId: null,
      restoredFromRevisionId: null,
      changeType: 'EDIT',
      timestampEpochMs: 2000,
      originalSha256: 'orig_hash_123',
      contentSha256: 'new_hash_456',
      byteSize: 78,
      content: '<resources><string name="app_name">Updated Working Copy</string></resources>',
      validationStatus: 'VALID',
      diagnosticsCount: 0,
      note: 'Workflow B edit',
    };

    const overlay = applyWorkingCopyToDecompilerData(original, [workingRev]);
    assert.equal(overlay.isFromWorkingCopy, true);
    assert.equal(overlay.data?.resources[0].value, 'Updated Working Copy');
    // Original MUST remain byte-for-byte unchanged
    assert.equal(JSON.stringify(original), originalSnapshot);

    // Workflow E guard: arbitrary/release APK always requires Part 14 rebuild
    const req = buildUpdateRequestFromRevisions(
      'p16',
      'IMPORTED_RELEASE_APK',
      'Imported Release APK',
      false,
      [workingRev],
    );
    const guardProvider = createImportedApkProvider();
    const { plan } = planLiveUpdate(req, [guardProvider]);
    assert.equal(plan.outcome, 'REBUILD_REQUIRED');
    assert.equal(plan.canExecuteNow, false);
    assert.equal(plan.rollbackSupport, 'UNAVAILABLE');
    assert.equal(plan.requiresPart14BuildPipeline, true);
  });

  it('reports capabilities and permission audits truthfully', () => {
    const caps = inspectCapabilities();
    assert.ok(caps.length >= 16);
    for (const c of caps) {
      assert.ok(c.readinessStatus, `Missing readinessStatus for ${c.id}`);
      assert.ok(c.platform && c.platform.length > 0, `Missing platform for ${c.id}`);
      assert.ok(c.limitations && c.limitations.length > 0, `Missing limitations for ${c.id}`);
      assert.ok(c.evidence && c.evidence.length > 0, `Missing evidence for ${c.id}`);
    }
    assert.equal(caps.find((c) => c.id === 'cap_rebuild_sign_pipeline')?.status, 'UNAVAILABLE');
    assert.equal(caps.find((c) => c.id === 'cap_rebuild_sign_pipeline')?.readinessStatus, 'BLOCKED_BY_PLATFORM');
    assert.equal(caps.find((c) => c.id === 'cap_actual_preview')?.status, 'UNAVAILABLE');
    assert.equal(caps.find((c) => c.id === 'cap_actual_preview')?.readinessStatus, 'BLOCKED_BY_PLATFORM');
    assert.equal(caps.find((c) => c.id === 'cap_optional_root')?.status, 'NOT_REQUIRED');
    assert.equal(caps.find((c) => c.id === 'cap_optional_root')?.readinessStatus, 'DISABLED_SECURITY');
    assert.equal(caps.find((c) => c.id === 'cap_advanced_inspection')?.status, 'READY');
    assert.equal(caps.find((c) => c.id === 'cap_runtime_instrumentation')?.readinessStatus, 'IMPLEMENTED_LIMITED');

    const perms = inspectPermissionAudit();
    assert.ok(perms.length >= 6);
    assert.ok(perms.every((p) => p.isRequested === false));
  });

  it('completes representative parsing, redaction, and inspection benchmarks cleanly', async () => {
    const limits = createSecurityLimitsFromPreset('STANDARD');

    const t0 = performance.now();
    for (let i = 0; i < 500; i++) {
      validateSafeArchivePath(`res/drawable-xxhdpi/ic_item_${i}.png`, limits);
    }
    const pathMs = performance.now() - t0;

    const t1 = performance.now();
    for (let i = 0; i < 500; i++) {
      redactLogText(`api_key=secret_${i} user=u${i}@example.com Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.sig_${i}`);
    }
    const redactMs = performance.now() - t1;

    // 1 MiB synthetic invalid ELF rejection time
    const bigBuf = new Uint8Array(1024 * 1024);
    const t2 = performance.now();
    const elfRes = parseElfStatic(bigBuf, 'lib/arm64-v8a/libtest.so');
    const elfMs = performance.now() - t2;
    assert.equal(elfRes.parseStatus, 'MALFORMED');

    const t3 = performance.now();
    const snap = await runAdvancedInspectionSuite({
      project: null,
      extraction: null,
      decompilerData: null,
      readBytes: async () => undefined,
      privacySettings: {
        runtimeCollectionPaused: true,
        redactSensitiveValues: true,
        disabledToolIds: ['optional_root_adapter'],
        retentionNote: 'test',
      },
    });
    const suiteMs = performance.now() - t3;
    assert.equal(snap.nativeReport.executedAnyLibrary, false);

    console.info(
      `[Part16 Perf] path500=${pathMs.toFixed(2)}ms redact500=${redactMs.toFixed(2)}ms elfReject1MiB=${elfMs.toFixed(2)}ms advSuiteEmpty=${suiteMs.toFixed(2)}ms`,
    );
    assert.ok(pathMs < 2000 && redactMs < 2000 && elfMs < 2000 && suiteMs < 2000);
  });
});

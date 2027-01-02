import type {
  DatabaseStaticFileInfo,
  TestingLabCaseResult,
  TestingLabRunReport,
} from '../core/models';
import {
  APP_BUILD_INFO,
  createSecurityLimitsFromPreset,
  sha256HexString,
  validateApkSize,
  validateCompressionRatio,
  validateSafeArchivePath,
} from '../core/security';
import { inspectCapabilities, inspectPermissionAudit } from '../core/capabilities';
import { redactLogText, sanitizeRuntimeDetail } from '../core/logger';
import {
  getActiveExecutionEngine,
  validateNativeBridgeMessage,
} from '../core/nativeBridge';
import { classifyUnknownError, mapNativeBridgeErrorToAppError } from '../core/errorModel';
import { inspectZipStructure } from './archiveIntegrityEngine';
import { parseElfStatic } from './elfInspectorEngine';
import { redactUrlTokens, runReadOnlySqliteInspectQuery } from './advancedInspectionEngine';
import { getArtifactEditCapability } from './editorEngine';
import {
  buildCombinedSecurityAnalysis,
  exportSecurityReportSarif,
} from './securityPostureEngine';
import { createBrowserUnavailableRebuildAdapter } from './rebuildPipelineEngine';
import {
  createJobCheckpoint,
  validateJobCheckpoint,
} from './reliabilityEngine';
import { parseImportedRuntimeLog } from './runtimeEvidenceEngine';

export const TESTING_LAB_SCHEMA_VERSION = '1.0';
export const TESTING_LAB_VERSION = APP_BUILD_INFO.versionName;

export const TESTING_LAB_DISCLAIMER =
  'TEST_FIXTURE ONLY: Every result below executes against small, deterministic in-memory fixtures. These checks verify REA engine logic—they are never proof that your imported APK passed.';

interface TestingLabCaseDefinition {
  testId: string;
  testVersion: string;
  title: string;
  category: TestingLabCaseResult['category'];
  fixtureId: string;
  fixturePayload: string;
  run: () => Promise<{ logs: string[]; outcome?: 'PASS' | 'SKIPPED' }>;
}

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`ASSERTION_FAILED: ${message}`);
  }
}

export const TESTING_LAB_CASES: readonly TestingLabCaseDefinition[] = [
  {
    testId: 'lab_import_path_safety',
    testVersion: '1.0',
    title: 'Import Path Traversal & Control-Char Guard',
    category: 'IMPORT_VALIDATION',
    fixtureId: 'fixture-paths-v1',
    fixturePayload: JSON.stringify([
      '../evil.so',
      'lib/../../etc/passwd',
      '/abs/path.xml',
      'C:/secret.jks',
      'res/values/ok\x00.xml',
      'res/values/strings.xml',
    ]),
    run: async () => {
      const limits = createSecurityLimitsFromPreset('STANDARD');
      const rejected = [
        '../evil.so',
        'lib/../../etc/passwd',
        '/abs/path.xml',
        'C:/secret.jks',
        'res/values/ok\x00.xml',
      ];
      for (const p of rejected) {
        const res = validateSafeArchivePath(p, limits);
        assertCondition(!res.ok, `Expected rejection for ${p}`);
      }
      const allowed = validateSafeArchivePath('res/values/strings.xml', limits);
      assertCondition(allowed.ok && allowed.normalizedPath === 'res/values/strings.xml', 'Valid POSIX path rejected');
      return { logs: [`Rejected ${rejected.length}/5 unsafe paths`, 'Accepted canonical res/values/strings.xml'] };
    },
  },
  {
    testId: 'lab_import_size_bomb_guards',
    testVersion: '1.0',
    title: 'Archive Size & Zip-Bomb Ratio Caps',
    category: 'IMPORT_VALIDATION',
    fixtureId: 'fixture-limits-v1',
    fixturePayload: JSON.stringify({ zero: 0, ratioBomb: [1000, 200000], ratioSafe: [100000, 200000] }),
    run: async () => {
      const limits = createSecurityLimitsFromPreset('STANDARD');
      assertCondition(validateApkSize(0, limits) !== null, 'Zero-byte file should be rejected');
      assertCondition(validateCompressionRatio(1000, 200_000, limits) !== null, '200:1 bomb should be blocked');
      assertCondition(validateCompressionRatio(100_000, 200_000, limits) === null, '2:1 normal ratio should pass');
      return { logs: ['Blocked 0-byte input', 'Blocked 200:1 compression ratio', 'Allowed 2:1 normal ratio'] };
    },
  },
  {
    testId: 'lab_archive_integrity_truncated',
    testVersion: '1.0',
    title: 'Archive Central-Directory Truncation Check',
    category: 'ARCHIVE_INTEGRITY',
    fixtureId: 'fixture-truncated-zip-v1',
    fixturePayload: 'NOT_A_ZIP_TRUNCATED_12',
    run: async () => {
      const limits = createSecurityLimitsFromPreset('STANDARD');
      const truncated = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00]);
      const res = inspectZipStructure(truncated, limits, 'fixture.apk');
      if (res.ok || res.category !== 'TRUNCATED_ARCHIVE') {
        throw new Error(`ASSERTION_FAILED: Expected TRUNCATED_ARCHIVE classification, got ${res.ok ? 'ok' : res.category}`);
      }
      return { logs: [`Classified 8-byte archive as ${res.category}`] };
    },
  },
  {
    testId: 'lab_elf_malformed_guard',
    testVersion: '1.0',
    title: 'Malformed ELF Rejection (Static Only)',
    category: 'PARSERS',
    fixtureId: 'fixture-bad-elf-v1',
    fixturePayload: 'BAD_ELF_HEADER_BYTES_64',
    run: async () => {
      const badElf = new Uint8Array(64);
      badElf.fill(0xaa);
      const parsed = parseElfStatic(badElf, 'lib/arm64-v8a/libfixture.so');
      assertCondition(parsed.parseStatus === 'MALFORMED', `Expected MALFORMED, got ${parsed.parseStatus}`);
      return { logs: [`parseStatus=${parsed.parseStatus}`, 'Zero native code loaded or executed'] };
    },
  },
  {
    testId: 'lab_sqlite_readonly_guard',
    testVersion: '1.0',
    title: 'SQLite Read-Only Query Mutation Blocker',
    category: 'PARSERS',
    fixtureId: 'fixture-sqlite-guard-v1',
    fixturePayload: JSON.stringify(['DROP TABLE accounts', 'SELECT * FROM sqlite_master']),
    run: async () => {
      const mockDb: DatabaseStaticFileInfo = {
        archivePath: 'assets/fixture.db',
        byteSize: 4096,
        sha256Hex: '0'.repeat(64),
        isSqliteMagicValid: true,
        pageSize: 4096,
        textEncoding: 'UTF-8',
        userVersion: 1,
        schemaVersion: 1,
        journalMode: 'LEGACY_ROLLBACK',
        sourceClassification: 'STATIC_PACKAGED_FILE',
        parseStatus: 'PARSED',
        tables: [
          {
            tableName: 'accounts',
            columns: [{ name: 'id', type: 'INTEGER', isSensitiveName: false }],
            createSqlRedacted: 'CREATE TABLE accounts (id INTEGER)',
            sampleRowsRedactedCount: 0,
            evidenceLocation: 'page1:sqlite_master',
          },
        ],
        warnings: [],
      };
      const blocked = runReadOnlySqliteInspectQuery(mockDb, 'DROP TABLE accounts');
      assertCondition(!blocked.allowed, 'DROP TABLE must be blocked');
      const allowed = runReadOnlySqliteInspectQuery(mockDb, 'SELECT * FROM sqlite_master');
      assertCondition(allowed.allowed && allowed.rows.length === 1, 'SELECT * FROM sqlite_master should return schema row');
      return { logs: ['Blocked mutating DROP TABLE statement', 'Allowed read-only sqlite_master metadata query'] };
    },
  },
  {
    testId: 'lab_network_secret_redaction',
    testVersion: '1.0',
    title: 'Network URL Basic-Auth & Query Secret Redaction',
    category: 'SECURITY_RULES',
    fixtureId: 'fixture-net-redact-v1',
    fixturePayload: 'https://alice:SuperPass@api.example.com/v1?token=SecretTok123',
    run: async () => {
      const res = redactUrlTokens('https://alice:SuperPass@api.example.com/v1?token=SecretTok123');
      assertCondition(!res.value.includes('SuperPass'), 'Basic-auth password leaked');
      assertCondition(!res.value.includes('SecretTok123'), 'Query token leaked');
      assertCondition(res.redactionsApplied >= 2, 'Expected >= 2 redactions');
      return { logs: [`Redacted ${res.redactionsApplied} secrets`, `Output: ${res.value}`] };
    },
  },
  {
    testId: 'lab_security_sarif_export',
    testVersion: '1.0',
    title: 'SARIF v2.1.0 Static Security Report Schema',
    category: 'SECURITY_RULES',
    fixtureId: 'fixture-sarif-v1',
    fixturePayload: JSON.stringify({ packageName: 'com.fixture.test', debuggable: true }),
    run: async () => {
      const analysis = buildCombinedSecurityAnalysis({
        manifest: {
          packageName: 'com.fixture.test',
          versionName: '1.0',
          versionCode: 1,
          minSdkVersion: 24,
          targetSdkVersion: 35,
          appLabel: 'Fixture App',
          permissions: ['android.permission.CAMERA'],
          debuggable: true,
          allowBackup: false,
          usesCleartextTraffic: true,
          resizeableActivity: false,
          components: [],
          decodedXml: '<manifest package="com.fixture.test" />',
          isBinaryDecoded: true,
          warnings: [],
        },
        decompilerData: null,
        snapshot: null,
        nowEpochMs: 1_700_000_000_000,
      });
      const sarifJson = exportSecurityReportSarif(analysis, { toolVersion: APP_BUILD_INFO.versionName });
      const parsed = JSON.parse(sarifJson) as { version?: string; runs?: { results?: unknown[] }[] };
      assertCondition(parsed.version === '2.1.0', 'SARIF version must be 2.1.0');
      const runs = parsed.runs;
      if (!Array.isArray(runs) || runs.length !== 1) {
        throw new Error('ASSERTION_FAILED: Expected 1 SARIF run');
      }
      assertCondition((runs[0].results?.length ?? 0) >= 1, 'Expected >= 1 static finding');
      return { logs: [`SARIF version=${parsed.version}`, `Findings exported=${runs[0].results?.length ?? 0}`] };
    },
  },
  {
    testId: 'lab_editor_binary_readonly',
    testVersion: '1.0',
    title: 'Code Editor Binary Read-Only Protection',
    category: 'EDITOR_SAFETY',
    fixtureId: 'fixture-editor-matrix-v1',
    fixturePayload: JSON.stringify(['classes.dex', 'resources.arsc', 'lib/arm64-v8a/liba.so', 'res/values/strings.xml']),
    run: async () => {
      assertCondition(!getArtifactEditCapability('classes.dex').canSave, 'DEX must remain read-only');
      assertCondition(!getArtifactEditCapability('resources.arsc').canSave, 'ARSC must remain read-only');
      assertCondition(!getArtifactEditCapability('lib/arm64-v8a/liba.so').canSave, 'Native ELF must remain read-only');
      assertCondition(getArtifactEditCapability('res/values/strings.xml').canSave, 'Decoded XML should be editable');
      return { logs: ['Blocked text editing for DEX, ARSC, and ELF', 'Allowed decoded XML working-copy editing'] };
    },
  },
  {
    testId: 'lab_native_bridge_fail_closed',
    testVersion: '1.0',
    title: 'Native Bridge Origin & Prototype-Pollution Guard',
    category: 'BRIDGE_AND_CAPS',
    fixtureId: 'fixture-bridge-v1',
    fixturePayload: '{"protocolVersion":1,"command":"GET_CAPABILITY_SNAPSHOT","payload":{"__proto__":{}}}',
    run: async () => {
      const env = getActiveExecutionEngine();
      assertCondition(env.activeEngine === 'BROWSER_ONLY', 'Browser mode must report BROWSER_ONLY');
      assertCondition(env.nativeHostAvailable === false, 'nativeHostAvailable must be false in browser');
      const bad = validateNativeBridgeMessage(
        '{"protocolVersion":1,"requestId":"r1","sessionToken":"tok","origin":"https://evil.example","command":"GET_CAPABILITY_SNAPSHOT"}',
        'https://evil.example',
        { trustedOrigins: ['https://app.local'], expectedSessionToken: 'tok' },
      );
      if (bad.ok || bad.code !== 'UNTRUSTED_ORIGIN') {
        throw new Error(`ASSERTION_FAILED: Expected UNTRUSTED_ORIGIN rejection, got ${bad.ok ? 'ok' : bad.code}`);
      }
      const mapped = mapNativeBridgeErrorToAppError(bad);
      assertCondition(mapped.code === 'BRIDGE_UNTRUSTED_ORIGIN', 'Typed bridge error mapping mismatch');
      return { logs: [`activeEngine=${env.activeEngine}`, `Mapped rejection=${mapped.code}`] };
    },
  },
  {
    testId: 'lab_capability_truth_audit',
    testVersion: '1.0',
    title: 'Capability & Permission Honesty Audit',
    category: 'BRIDGE_AND_CAPS',
    fixtureId: 'fixture-caps-v1',
    fixturePayload: 'inspectCapabilities()+inspectPermissionAudit()',
    run: async () => {
      const caps = inspectCapabilities();
      const rebuild = caps.find((c) => c.id === 'cap_rebuild_sign_pipeline');
      const actual = caps.find((c) => c.id === 'cap_actual_preview');
      const root = caps.find((c) => c.id === 'cap_optional_root');
      assertCondition(rebuild?.readinessStatus === 'BLOCKED_BY_PLATFORM', 'Rebuild must stay BLOCKED_BY_PLATFORM');
      assertCondition(actual?.readinessStatus === 'BLOCKED_BY_PLATFORM', 'Actual preview must stay BLOCKED_BY_PLATFORM');
      assertCondition(root?.readinessStatus === 'DISABLED_SECURITY', 'Optional root must stay DISABLED_SECURITY');
      const perms = inspectPermissionAudit();
      assertCondition(perms.every((p) => !p.isRequested), 'Browser build must not request Android permissions');
      return { logs: [`Audited ${caps.length} capabilities`, `Audited ${perms.length} permission declarations`] };
    },
  },
  {
    testId: 'lab_logger_redaction_check',
    testVersion: '1.0',
    title: 'Logger & Error Model Secret Redaction',
    category: 'RELIABILITY',
    fixtureId: 'fixture-logger-v1',
    fixturePayload: 'api_key=FixtureKey123 user=dev@example.com path=/Users/dev/key.jks',
    run: async () => {
      const raw = 'api_key=FixtureKey123 user=dev@example.com path=/Users/dev/key.jks';
      const logRes = redactLogText(raw);
      assertCondition(!logRes.sanitizedText.includes('FixtureKey123'), 'API key leaked');
      assertCondition(!logRes.sanitizedText.includes('dev@example.com'), 'Email leaked');
      assertCondition(!logRes.sanitizedText.includes('/Users/dev/key.jks'), 'Local path leaked');
      const typed = classifyUnknownError(new DOMException('Quota exceeded', 'QuotaExceededError'), 'lab_check');
      assertCondition(typed.category === 'QUOTA_EXCEEDED' && typed.code === 'ERR_QUOTA_EXCEEDED', 'Error classifier mismatch');
      const clean = sanitizeRuntimeDetail('https://x.test/cb?secret=Oops123');
      assertCondition(!clean.text.includes('Oops123'), 'Query secret leaked');
      return { logs: [`Redacted ${logRes.redactionCount} log tokens`, `Classified DOMException -> ${typed.code}`] };
    },
  },
  {
    testId: 'lab_checkpoint_tamper_guard',
    testVersion: '1.0',
    title: 'Resumable Checkpoint Tamper Detection',
    category: 'RELIABILITY',
    fixtureId: 'fixture-checkpoint-v1',
    fixturePayload: JSON.stringify({ jobId: 'lab-cp', stage: 'MANIFEST_DECODED', engineVersion: APP_BUILD_INFO.versionName }),
    run: async () => {
      const hash = 'c'.repeat(64);
      const cp = await createJobCheckpoint({
        jobId: 'lab-cp',
        inputSha256: hash,
        engineVersion: APP_BUILD_INFO.versionName,
        stage: 'MANIFEST_DECODED',
        progressFraction: 0.5,
        payloadSummary: 'fixture summary',
        nowEpochMs: 1_700_000_000_000,
      });
      const valid = await validateJobCheckpoint(cp, { inputSha256: hash, engineVersion: APP_BUILD_INFO.versionName });
      assertCondition(valid.valid, 'Valid checkpoint failed verification');
      const tampered = await validateJobCheckpoint(
        { ...cp, payloadSummary: 'tampered' },
        { inputSha256: hash, engineVersion: APP_BUILD_INFO.versionName },
      );
      assertCondition(!tampered.valid && tampered.reason === 'INTEGRITY_CHECK_FAILED', 'Tampered checkpoint must fail');
      return { logs: ['Accepted intact SHA-256 checkpoint', 'Rejected tampered checkpoint payload'] };
    },
  },
  {
    testId: 'lab_rebuild_browser_unavailable',
    testVersion: '1.0',
    title: 'Rebuild Adapter Fail-Closed in Browser',
    category: 'BRIDGE_AND_CAPS',
    fixtureId: 'fixture-rebuild-adapter-v1',
    fixturePayload: 'createBrowserUnavailableRebuildAdapter().probe()',
    run: async () => {
      const adapter = createBrowserUnavailableRebuildAdapter();
      const available = adapter.isAvailable();
      assertCondition(!available, 'Browser rebuild adapter must report unavailable');
      return { logs: [`adapter=${adapter.id}`, `available=${available}`, `target=${adapter.executionTarget}`] };
    },
  },
  {
    testId: 'lab_runtime_evidence_empty_guard',
    testVersion: '1.0',
    title: 'Runtime Log Parser Empty / Redaction Guard',
    category: 'RELIABILITY',
    fixtureId: 'fixture-runtime-log-v1',
    fixturePayload: '',
    run: async () => {
      const empty = parseImportedRuntimeLog('', {
        projectId: 'fixture-proj',
        sessionId: 'fixture-sess',
      });
      assertCondition(empty.events.length === 0 && empty.parsedCount === 0, 'Empty log must yield zero events');
      return { logs: ['Confirmed zero fabricated events for empty runtime input'] };
    },
  },
];

export async function runTestingLabSuite(options: {
  environment?: 'BROWSER_WEB' | 'NODE_TEST';
  onCaseComplete?: (result: TestingLabCaseResult) => void;
} = {}): Promise<TestingLabRunReport> {
  const environment = options.environment ?? (typeof window === 'undefined' ? 'NODE_TEST' : 'BROWSER_WEB');
  const suiteStartMs = Date.now();
  const startedAtIso = new Date(suiteStartMs).toISOString();
  const results: TestingLabCaseResult[] = [];
  let passedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;

  for (const def of TESTING_LAB_CASES) {
    const startMs = Date.now();
    const startPerf = typeof performance !== 'undefined' ? performance.now() : startMs;
    const fixtureSha256 = await sha256HexString(def.fixturePayload);
    try {
      const out = await def.run();
      const endMs = Date.now();
      const endPerf = typeof performance !== 'undefined' ? performance.now() : endMs;
      const outcome = out.outcome ?? 'PASS';
      if (outcome === 'PASS') passedCount += 1;
      else skippedCount += 1;
      const result: TestingLabCaseResult = {
        testId: def.testId,
        testVersion: def.testVersion,
        title: def.title,
        category: def.category,
        fixtureId: def.fixtureId,
        fixtureSha256,
        environment,
        startedAtIso: new Date(startMs).toISOString(),
        endedAtIso: new Date(endMs).toISOString(),
        durationMs: Math.max(0, Number((endPerf - startPerf).toFixed(2))),
        outcome,
        evidenceType: 'TEST_FIXTURE',
        logs: out.logs,
      };
      results.push(result);
      options.onCaseComplete?.(result);
    } catch (err) {
      failedCount += 1;
      const endMs = Date.now();
      const endPerf = typeof performance !== 'undefined' ? performance.now() : endMs;
      const classified = classifyUnknownError(err, `testing_lab:${def.testId}`);
      const result: TestingLabCaseResult = {
        testId: def.testId,
        testVersion: def.testVersion,
        title: def.title,
        category: def.category,
        fixtureId: def.fixtureId,
        fixtureSha256,
        environment,
        startedAtIso: new Date(startMs).toISOString(),
        endedAtIso: new Date(endMs).toISOString(),
        durationMs: Math.max(0, Number((endPerf - startPerf).toFixed(2))),
        outcome: 'FAIL',
        evidenceType: 'TEST_FIXTURE',
        logs: [classified.userMessage],
        diagnostic: `${classified.diagnosticId} • ${classified.technicalDetail ?? classified.code ?? ''}`.trim(),
      };
      results.push(result);
      options.onCaseComplete?.(result);
    }
  }

  const suiteEndMs = Date.now();
  return {
    schemaVersion: TESTING_LAB_SCHEMA_VERSION,
    runnerVersion: TESTING_LAB_VERSION,
    evidenceType: 'TEST_FIXTURE',
    environment,
    startedAtIso,
    endedAtIso: new Date(suiteEndMs).toISOString(),
    totalDurationMs: Math.max(0, suiteEndMs - suiteStartMs),
    passedCount,
    failedCount,
    skippedCount,
    disclaimer: TESTING_LAB_DISCLAIMER,
    results,
  };
}

export function buildTestingLabReportExport(report: TestingLabRunReport): string {
  return JSON.stringify(
    {
      ...report,
      exportedByAppVersion: APP_BUILD_INFO.versionName,
      exportedByVersionCode: APP_BUILD_INFO.versionCode,
      localOnly: true,
    },
    null,
    2,
  );
}

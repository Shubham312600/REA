import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { AGENT_REGISTRY, DEFAULT_RUN_BUDGET } from '../features/ai/multiAgent/agentRegistry';
import { GIT_WORKFLOW_LABELS } from '../features/git/safeGitWorkflow';
import { deriveShizukuLifecycleState, sanitizePluginDiagnosticsReport } from '../features/localExecution/androidReliability';
import { buildReproducibleBundlePreview, normalizeEvidenceFinding } from '../features/analysis/investigationWorkspace';
import { APP_BUILD_INFO } from '../core/security';
import { TESTING_LAB_VERSION } from './testingLabEngine';

describe('Batch 10 — Release Readiness, Truthfulness & Spec Compliance (Sections 11–12)', () => {
  it('enforces strictly 5 core agents with no standalone Security Agent and unlimited run duration', () => {
    const ids = Object.keys(AGENT_REGISTRY).sort();
    assert.deepEqual(ids, ['developer', 'lead', 'research', 'reviewer', 'testing']);
    assert.equal('security' in AGENT_REGISTRY, false);
    assert.equal(DEFAULT_RUN_BUDGET.maxRunDurationMs, null);
  });

  it('keeps baseline migrations 001-009 immutable, includes ordered Workforce migrations, and has zero DATABASE_URL references', () => {
    const migrationFiles = readdirSync('server/multiAgent/store/migrations').sort();
    const expectedBaseline = [
      '001_multi_agent.sql',
      '002_schema_migrations.sql',
      '003_approvals_and_tool_requests.sql',
      '004_worker_jobs_and_leases.sql',
      '005_client_tool_protocol.sql',
      '006_collaboration_and_memory.sql',
      '007_provider_usage_and_audit.sql',
      '008_safe_git_changesets.sql',
      '009_oauth_and_git_sessions.sql',
      '010_workforce_roles_and_pool.sql',
    ];
    assert.deepEqual(migrationFiles.slice(0, expectedBaseline.length), expectedBaseline);
    for (const file of migrationFiles) {
      assert.match(file, /^\d{3}_[a-z0-9_]+\.sql$/);
    }

    const checkedPaths = [
      'src/db/schema.ts',
      'server/multiAgent/store/postgresStore.ts',
      'server/multiAgent/store/migrate.ts',
      'render.yaml',
      ...migrationFiles.map((f) => `server/multiAgent/store/migrations/${f}`),
    ];
    for (const filePath of checkedPaths) {
      if (!existsSync(filePath)) continue;
      const content = readFileSync(filePath, 'utf8');
      assert.equal(
        /\bDATABASE_URL\b/.test(content),
        false,
        `Forbidden DATABASE_URL reference found in ${filePath}`,
      );
    }
  });

  it('enforces authoritative lockfile, app ID preservation, and zero browser storage writes in auth/control room modules', () => {
    assert.equal(existsSync('package-lock.json'), true);
    const noStorageWriteFiles = [
      'src/features/ai/multiAgent/multiAgentClient.ts',
      'src/components/ai/MultiAgentControlRoom.tsx',
      'src/lib/firebase.ts',
    ];
    for (const filePath of noStorageWriteFiles) {
      if (!existsSync(filePath)) continue;
      const content = readFileSync(filePath, 'utf8');
      assert.equal(
        /(localStorage|sessionStorage)\.setItem\s*\(/.test(content),
        false,
        `Unexpected Web Storage write in ${filePath}`,
      );
    }

    const capConfig = readFileSync('capacitor.config.ts', 'utf8');
    assert.match(capConfig, /com\.aistudio\.apkinspector\.vkmqtr/);
  });

  it('enforces Section 12.5 truthfulness invariants across Git, findings, Shizuku, diagnostics, and bundles', () => {
    // Proposed/created patch cannot say "fixed" or "pushed"
    assert.equal(/fixed/i.test(GIT_WORKFLOW_LABELS.created), false);
    assert.equal(/pushed/i.test(GIT_WORKFLOW_LABELS.created), false);
    assert.equal(/fixed/i.test(GIT_WORKFLOW_LABELS.ready_to_push), false);

    // Heuristic finding cannot be marked confirmed vulnerability
    const heuristicReport = normalizeEvidenceFinding({
      finding: {
        id: 'F-TRUTH-1',
        ruleId: 'R-1',
        ruleVersion: '1',
        parserVersion: '1',
        category: 'SECURITY',
        title: 'Heuristic check',
        severity: 'MEDIUM',
        confidence: 'LOW',
        status: 'POTENTIAL',
        evidence: [],
        explanation: 'Pattern match only.',
      },
      sourceApk: 'app.apk',
      analysisRunId: 'run-1',
      detectionMethod: 'HEURISTIC',
    });
    assert.equal(heuristicReport.confirmedVulnerability, false);
    assert.equal(heuristicReport.classification, 'inferred');

    // Shizuku installed never proves runtime authorized
    const shizuku = deriveShizukuLifecycleState({
      bridgeAvailable: true,
      status: { installed: true, binderAlive: false, authorized: false, backendUid: null, apiVersion: 13, androidSdk: 34 },
    });
    assert.equal(shizuku.authorized, false);
    assert.equal(shizuku.canInvokePrivileged, false);

    // Diagnostics strips sensitive device IDs
    const diag = sanitizePluginDiagnosticsReport({
      androidApiLevel: 34,
      appVersion: APP_BUILD_INFO.versionName,
      bridgeConnected: true,
      plugins: [{
        pluginId: 'ReaDiagnostics',
        registered: true,
        bridgeConnected: true,
        supportedMethods: ['checkHealth'],
        permissionState: 'NOT_REQUIRED',
        metadata: { imei: '000', android_id: '111', serial: '222', macAddress: '333' },
      }],
    });
    assert.equal(diag.strippedSensitiveFieldCount, 4);

    // Reproducible bundle excludes keystores and token keys
    const bundle = buildReproducibleBundlePreview({
      apkFileName: 'test.apk',
      apkSha256: 'abc',
      packageName: 'com.example.test',
      appVersion: APP_BUILD_INFO.versionName,
      toolVersions: { rea: APP_BUILD_INFO.versionName },
      analysisConfig: { apiToken: 'secret', depth: 2 },
      findings: [],
      logs: [],
      reproductionSteps: [],
      extraFiles: [{ path: 'signing.keystore', kind: 'keystore' }],
    });
    assert.equal(bundle.excludedItemCount, 2);
  });

  it('maintains version parity (>= 2.2.4 / 281) and keeps release decision at NO-GO', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    assert.equal(pkg.version, APP_BUILD_INFO.versionName);
    assert.ok(APP_BUILD_INFO.versionCode >= 281);
    assert.equal(TESTING_LAB_VERSION, APP_BUILD_INFO.versionName);

    const checklist = readFileSync('docs/RELEASE_CHECKLIST.md', 'utf8');
    assert.match(checklist, /NO-GO/);

    const notes = readFileSync('RELEASE_NOTES.md', 'utf8');
    assert.ok(notes.startsWith(`# REA v${APP_BUILD_INFO.versionName}`), 'RELEASE_NOTES.md top heading must match current version');
    assert.match(notes, /NO-GO/);

    const wf = readFileSync('.github/workflows/android-apk.yml', 'utf8');
    assert.match(wf, /e\.g\., v\d+\.\d+\.\d+/);
  });
});

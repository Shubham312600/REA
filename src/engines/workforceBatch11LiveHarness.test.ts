import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  EXPECTED_WORKFORCE_TABLES,
  runDryRunReport,
  validateVerifyBaseUrl,
} from '../../scripts/verify-live-workforce.mjs';

describe('Workforce Batch 11 — Live Postgres Harness, CI Job & Go-Live Runbook', () => {
  it('validates dry-run report covers all 16 migrations and 20 Workforce tables', () => {
    const report = runDryRunReport();
    assert.equal(report.ok, true);
    assert.equal(report.migrationCount, 16);
    assert.equal(report.latestMigration, '016_war_room_alerts_and_read_models.sql');
    assert.equal(report.expectedWorkforceTables.length, 20);
    assert.equal(EXPECTED_WORKFORCE_TABLES.includes('repository_indexes'), true);
    assert.equal(EXPECTED_WORKFORCE_TABLES.includes('war_room_alerts'), true);

    // Confirm every expected table appears in migrations 010-016 SQL.
    const sqlText = report.migrations
      .filter((m) => /^01[0-6]_/.test(m))
      .map((m) => fs.readFileSync(`server/multiAgent/store/migrations/${m}`, 'utf8'))
      .join('\n');
    for (const table of EXPECTED_WORKFORCE_TABLES) {
      assert.ok(
        sqlText.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
        `Expected table "${table}" in migrations 010-016`,
      );
    }

    // Confirm war_room_alerts smoke insert matches migration 016 required columns.
    const scriptSrc = fs.readFileSync('scripts/verify-live-workforce.mjs', 'utf8');
    assert.ok(scriptSrc.includes('project_id, dedup_key'));
    assert.doesNotMatch(scriptSrc, /DATABASE_URL/);
    // Ensure pg is lazy-loaded so --base-url and --dry-run work without node_modules.
    assert.doesNotMatch(scriptSrc, /^import\s+pg\s+from\s+['"]pg['"]/m);
    assert.match(scriptSrc, /await\s+import\(['"]pg['"]\)/);
    // Ensure metrics probe uses the real project-scoped War Room route.
    assert.doesNotMatch(scriptSrc, /\/api\/ai\/workforce\/metrics/);
    assert.ok(scriptSrc.includes('/war-room/metrics'));
  });

  it('enforces HTTPS or local loopback HTTP URLs only in live verification harness', () => {
    assert.equal(
      validateVerifyBaseUrl('https://apk-inspector-rea-backend-sri3.onrender.com/'),
      'https://apk-inspector-rea-backend-sri3.onrender.com',
    );
    assert.equal(validateVerifyBaseUrl('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
    assert.equal(validateVerifyBaseUrl('http://localhost:3000/'), 'http://localhost:3000');

    assert.throws(() => validateVerifyBaseUrl('http://example.com'), /Unsafe base URL/);
    assert.throws(() => validateVerifyBaseUrl('https://user:pass@example.com'), /credentials/);
    assert.throws(() => validateVerifyBaseUrl('file:///etc/passwd'), /Unsafe base URL/);
  });

  it('configures CI postgres-workforce service job and NO-GO to GO go-live runbook cleanly', () => {
    const ciYaml = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
    assert.match(ciYaml, /postgres-workforce:/);
    assert.match(ciYaml, /postgres:16-alpine/);
    assert.match(ciYaml, /SQL_HOST:\s*127\.0\.0\.1/);
    assert.match(ciYaml, /node scripts\/verify-live-workforce\.mjs --postgres/);
    assert.doesNotMatch(ciYaml, /DATABASE_URL/);

    const runbook = fs.readFileSync('docs/WORKFORCE_GO_LIVE_RUNBOOK.md', 'utf8');
    assert.ok(runbook.includes('NO-GO'));
    assert.ok(runbook.includes('REA_FF_WORKFORCE_V2=true'));
    assert.ok(runbook.includes('REA_FF_REPO_INTEL=true'));
    assert.ok(runbook.includes('REA_FF_TASK_SWARMS=true'));
    assert.ok(runbook.includes('REA_FF_ISOLATED_WORKSPACES=true'));
    assert.ok(runbook.includes('REA_FF_WAR_ROOM_LIVE=true'));
    assert.ok(runbook.includes('REA_FF_MISSION_MODE=true'));
    assert.ok(runbook.includes('REA_FF_EXTERNAL_PARSERS=true'));
    assert.ok(runbook.includes('REA_FF_LIVE_ADVISORIES=true'));
    assert.ok(runbook.includes('com.aistudio.apkinspector.vkmqtr'));
  });
});

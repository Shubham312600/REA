import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  EXPECTED_MIN_MIGRATIONS,
  EXPECTED_WORKFORCE_CONSTRAINTS,
  runDryRunReport,
} from '../../scripts/verify-live-workforce.mjs';
import { REA_AI_SYSTEM_INSTRUCTION } from '../features/ai/reaAgentTools.ts';
import { AGENT_REGISTRY } from '../features/ai/multiAgent/agentRegistry.ts';

describe('Autonomous Rebuild Audit Remediation — Batch 1 (CI Migration Parity & Capability Truth)', () => {
  it('keeps CI workflow and verify-live-workforce.mjs aligned on migrations 001-017 and Level 4 constraint', () => {
    assert.equal(EXPECTED_MIN_MIGRATIONS, 17);
    assert.ok(EXPECTED_WORKFORCE_CONSTRAINTS.includes('ai_runs_autonomy_level_check'));

    const report = runDryRunReport();
    assert.equal(report.ok, true);
    assert.equal(report.expectedMinMigrations, 17);
    assert.equal(report.sequentialMigrations, true);
    assert.equal(report.migrationCount, 17);
    assert.equal(report.latestMigration, '017_autonomy_level_4_compile.sql');
    assert.ok(report.expectedWorkforceConstraints.includes('ai_runs_autonomy_level_check'));

    const ciYaml = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
    assert.match(ciYaml, /Apply migrations 001-017/);
    assert.doesNotMatch(ciYaml, /Apply migrations 001-016/);

    const verifierSrc = fs.readFileSync('scripts/verify-live-workforce.mjs', 'utf8');
    assert.match(verifierSrc, /ai_runs_autonomy_level_check/);
    assert.match(verifierSrc, /BETWEEN\\s\+0\\s\+AND\\s\+4/);
  });

  it('keeps Chat AI and Team AI instructions truthful and free of legacy contradictions', () => {
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /compileResources.*blocked/i);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /libaapt2\.so/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /codespace_worker_health/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /codespace_download_artifact/);
    assert.match(REA_AI_SYSTEM_INSTRUCTION, /signerCertSha256/);
    assert.doesNotMatch(
      REA_AI_SYSTEM_INSTRUCTION,
      /remind the user honestly that full APK recompilation\/re-signing requires an external isolated Android build host/i,
    );

    assert.match(AGENT_REGISTRY.lead.systemInstruction, /compileResources.*blocked/i);
    assert.match(AGENT_REGISTRY.lead.systemInstruction, /artifactId/);
    assert.match(AGENT_REGISTRY.developer.systemInstruction, /compileResources.*blocked/i);
    assert.match(AGENT_REGISTRY.developer.systemInstruction, /health\.deployed === true/);
    assert.match(AGENT_REGISTRY.developer.systemInstruction, /registerOutputArtifact:true/);
    assert.match(AGENT_REGISTRY.testing.systemInstruction, /static checks, emulator checks, and physical Android 12–16 device checks strictly separate/i);
  });

  it('syncs audit doc migration counts and exact pinned Dockerfile vs Android Maven versions', () => {
    const audit = fs.readFileSync('docs/REA_APK_RECONSTRUCTION_COMPLETE_AUDIT.md', 'utf8');
    assert.match(audit, /PARTIALLY IMPLEMENTED — END-TO-END REBUILD NOT YET ACCEPTANCE-VERIFIED/);
    assert.match(audit, /017_autonomy_level_4_compile\.sql/);
    assert.doesNotMatch(audit, /SOURCE-COMPLETE \(PENDING EXTERNAL CI/);
    assert.match(audit, /eclipse-temurin:17-jdk-jammy/);
    assert.match(audit, /35\.0\.0/);
    assert.match(audit, /2\.10\.0/);
    assert.match(audit, /2\.5\.2/);
    assert.match(audit, /8\.7\.3/);
    assert.match(audit, /3\.0\.10/);
    assert.match(audit, /NATIVE_AAPT2_EXECUTION_GATED/);

    const roadmap = fs.readFileSync('docs/REA_APK_RECONSTRUCTION_IMPLEMENTATION_ROADMAP.md', 'utf8');
    assert.match(roadmap, /Remediation Batch 1 \(`v2\.1\.16`, `versionCode: 243`\)/);
    assert.match(roadmap, /Remediation Batch 2 \(`v2\.1\.17`, `versionCode: 244`\)/);
    assert.match(roadmap, /Remediation Batch 3 \(`v2\.1\.18`, `versionCode: 245`\)/);
    assert.match(roadmap, /Remediation Batch 4 \(`v2\.1\.19`, `versionCode: 246`\)/);
    assert.match(roadmap, /Remediation Batch 5 \(`v2\.1\.20`, `versionCode: 247`\)/);
    assert.match(roadmap, /Remediation Batch 6 \(`v2\.1\.21`, `versionCode: 248`\)/);
    assert.match(roadmap, /Remediation Batch 7 \(`v2\.1\.22`, `versionCode: 249`\)/);
    assert.match(roadmap, /Remediation Batch 8 \(`v2\.1\.23`, `versionCode: 250`\)/);
  });
});

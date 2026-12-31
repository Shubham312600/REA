#!/usr/bin/env node
/**
 * External Batch 9 Acceptance Gate Runner & Evidence Validator.
 *
 * Truthfully probes the current environment for external release gates WITHOUT
 * ever fabricating Codespace worker deployments, GitHub Actions CI runs, or
 * physical Android 12–16 device acceptance results:
 *   1. Remote GitHub Actions CI & docker-rebuild-worker smoke execution
 *   2. Live Codespace host rebuild worker deployment & /health acceptance (P0-07)
 *   3. Physical Android 12–16 device acceptance matrix (P1-10, libaapt2.so W^X)
 *
 * Usage:
 *   node scripts/verify-external-batch9.mjs --dry-run
 *   node scripts/verify-external-batch9.mjs --dry-run --json
 *   node scripts/verify-external-batch9.mjs --evidence-file path/to/evidence.json
 *   node scripts/verify-external-batch9.mjs --evidence-file path/to/evidence.json --require-go
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const BATCH9_REPORT_SCHEMA = 'rea.batch9_external_acceptance.v1';

const FORBIDDEN_SECRET_KEY_RE =
  /(storepassword|keypassword|keystorepassword|keystorepass|privatekey|secret|apikey|accesstoken|bearertoken|shellcommand)/i;

const SHA256_RE = /^[a-f0-9]{64}$/;

function hasCommand(cmd) {
  try {
    execFileSync(cmd, ['--version'], { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function detectConnectedAdbDevices() {
  if (!hasCommand('adb')) {
    return { adbAvailable: false, deviceCount: 0 };
  }
  try {
    const out = execFileSync('adb', ['devices'], { encoding: 'utf8', timeout: 4000 });
    const lines = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('List of devices'));
    const connected = lines.filter((l) => /\tdevice$/.test(l));
    return { adbAvailable: true, deviceCount: connected.length };
  } catch {
    return { adbAvailable: true, deviceCount: 0 };
  }
}

export function probeEnvironmentCapabilities(cwd = process.cwd(), env = process.env) {
  const hasGitDir = existsSync(path.join(cwd, '.git'));
  const dockerAvailable = hasCommand('docker');
  const adb = detectConnectedAdbDevices();
  const workerUrlConfigured = Boolean(env.REA_REBUILD_WORKER_URL && env.REA_REBUILD_WORKER_URL.trim());
  const workerTokenConfigured = Boolean(
    env.REA_REBUILD_BEARER_TOKEN && env.REA_REBUILD_BEARER_TOKEN.trim(),
  );
  return {
    hasGitDir,
    dockerAvailable,
    adbAvailable: adb.adbAvailable,
    connectedAndroidDeviceCount: adb.deviceCount,
    workerUrlConfigured,
    workerTokenConfigured,
  };
}

export function validateExternalEvidenceRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { ok: false, reason: 'Evidence entry must be a JSON object.' };
  }
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_SECRET_KEY_RE.test(key)) {
      return { ok: false, reason: `Forbidden secret/shell key "${key}" rejected.` };
    }
  }
  const tier = String(record.tier ?? '');
  const status = String(record.status ?? '');
  const source = String(record.source ?? '');
  const sha = typeof record.outputSha256Hex === 'string' ? record.outputSha256Hex.trim().toLowerCase() : null;
  if (sha !== null && !SHA256_RE.test(sha)) {
    return { ok: false, reason: 'outputSha256Hex must be a 64-char hex string or null.' };
  }
  if (status === 'PASS') {
    if (source === 'UNAVAILABLE') {
      return { ok: false, reason: 'Cannot mark PASS with source=UNAVAILABLE.' };
    }
    if (!record.observedAtIso) {
      return { ok: false, reason: 'PASS evidence requires observedAtIso.' };
    }
    if (tier === 'PHYSICAL_DEVICE_ANDROID_12_16') {
      const api = Number(record.deviceApiLevel);
      if (source !== 'OBSERVED_DEVICE') {
        return { ok: false, reason: 'Physical Android 12–16 PASS requires source=OBSERVED_DEVICE.' };
      }
      if (!Number.isInteger(api) || api < 31 || api > 36) {
        return { ok: false, reason: 'Physical Android 12–16 PASS requires deviceApiLevel 31..36.' };
      }
      if (!sha) {
        return { ok: false, reason: 'Physical Android 12–16 PASS requires verified outputSha256Hex.' };
      }
    }
  }
  return { ok: true, tier, status, source };
}

export function buildBatch9AcceptanceReport({
  envCaps,
  evidenceRecords = [],
  nowIso = new Date().toISOString(),
}) {
  const pkg = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  const invalidEvidence = [];
  let hasCiPass = false;
  let hasWorkerHealthPass = false;
  let hasPhysicalAndroidPass = false;
  let anyFailure = false;

  for (const rec of evidenceRecords) {
    const check = validateExternalEvidenceRecord(rec);
    if (!check.ok) {
      invalidEvidence.push({ evidenceId: rec?.evidenceId ?? 'unknown', reason: check.reason });
      anyFailure = true;
      continue;
    }
    if (check.status === 'FAIL') anyFailure = true;
    if (check.status === 'PASS') {
      if (check.source === 'CI_RUNNER') hasCiPass = true;
      if (
        String(rec.checkName ?? '').toLowerCase().includes('worker_health') &&
        (check.source === 'CI_RUNNER' || check.source === 'OBSERVED_DEVICE')
      ) {
        hasWorkerHealthPass = true;
      }
      if (check.tier === 'PHYSICAL_DEVICE_ANDROID_12_16' && check.source === 'OBSERVED_DEVICE') {
        hasPhysicalAndroidPass = true;
      }
    }
  }

  const gates = [
    {
      id: 'remote_github_actions_ci',
      label: 'Remote GitHub Actions CI & docker-rebuild-worker smoke',
      status: hasCiPass ? 'PASS' : envCaps.hasGitDir ? 'NOT_RUN' : 'BLOCKED',
      reason: hasCiPass
        ? 'Verified CI_RUNNER evidence recorded.'
        : envCaps.hasGitDir
          ? 'Push tag to GitHub and supply CI_RUNNER evidence.'
          : 'No .git directory in this container; push/tag via GitHub panel and run remote CI.',
    },
    {
      id: 'codespace_worker_health',
      label: 'Live Codespace host rebuild worker /health acceptance (P0-07)',
      status: hasWorkerHealthPass
        ? 'PASS'
        : envCaps.workerUrlConfigured && envCaps.workerTokenConfigured
          ? 'NOT_RUN'
          : 'BLOCKED',
      reason: hasWorkerHealthPass
        ? 'Verified worker /health acceptance evidence recorded.'
        : envCaps.workerUrlConfigured && envCaps.workerTokenConfigured
          ? 'Worker env configured; run authenticated /health + stage acceptance check.'
          : 'REA_REBUILD_WORKER_URL / REA_REBUILD_BEARER_TOKEN not configured and Docker daemon unavailable.',
    },
    {
      id: 'physical_android_12_16_matrix',
      label: 'Physical Android 12–16 device acceptance matrix (P1-10)',
      status: hasPhysicalAndroidPass
        ? 'PASS'
        : envCaps.connectedAndroidDeviceCount > 0
          ? 'NOT_RUN'
          : 'BLOCKED',
      reason: hasPhysicalAndroidPass
        ? 'Verified OBSERVED_DEVICE Android 12–16 evidence recorded.'
        : envCaps.connectedAndroidDeviceCount > 0
          ? 'Device connected via adb; execute matrix and attach OBSERVED_DEVICE evidence.'
          : 'No physical Android 12–16 device attached in this environment.',
    },
  ];

  const pendingGates = gates.filter((g) => g.status !== 'PASS').map((g) => g.id);
  const releaseDecision =
    pendingGates.length === 0 && !anyFailure ? 'READY_FOR_OWNER_REVIEW' : 'NO-GO';

  return {
    schema: BATCH9_REPORT_SCHEMA,
    version: pkg.version,
    generatedAtIso: nowIso,
    environment: envCaps,
    gates,
    invalidEvidence,
    pendingGates,
    releaseDecision,
  };
}

function parseArgs(argv) {
  const opts = { json: false, requireGo: false, evidenceFile: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--require-go') opts.requireGo = true;
    else if (arg === '--evidence-file' && argv[i + 1]) {
      opts.evidenceFile = argv[i + 1];
      i += 1;
    }
  }
  return opts;
}

const isDirectMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectMain) {
  const opts = parseArgs(process.argv.slice(2));
  const envCaps = probeEnvironmentCapabilities(process.cwd(), process.env);
  let evidenceRecords = [];
  if (opts.evidenceFile) {
    const resolved = path.resolve(opts.evidenceFile);
    if (!existsSync(resolved)) {
      console.error(`ERROR: Evidence file not found: ${resolved}`);
      process.exit(2);
    }
    const parsed = JSON.parse(readFileSync(resolved, 'utf8'));
    if (!Array.isArray(parsed)) {
      console.error('ERROR: Evidence file must contain a JSON array of RuntimeEvidenceRecord objects.');
      process.exit(2);
    }
    evidenceRecords = parsed;
  }

  const report = buildBatch9AcceptanceReport({ envCaps, evidenceRecords });
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`REA Batch 9 External Acceptance Report (v${report.version})`);
    console.log(`Release Decision : ${report.releaseDecision}`);
    for (const gate of report.gates) {
      console.log(`  [${gate.status}] ${gate.label} — ${gate.reason}`);
    }
    if (report.invalidEvidence.length > 0) {
      console.log(`Invalid Evidence : ${report.invalidEvidence.length} rejected`);
    }
  }

  if (opts.requireGo && report.releaseDecision !== 'READY_FOR_OWNER_REVIEW') {
    process.exit(1);
  }
}

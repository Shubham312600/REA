import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEMVER_TAG_RE = /^v(\d+\.\d+\.\d+(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?)$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$/;
const FORBIDDEN_SIGNING_FILE_RE = /(?:^|\/)(?:keystore\.properties|release-key\.pem|.*\.(?:jks|keystore|p12|pfx))$/i;
const SKIP_SCAN_DIRS = new Set(['node_modules', 'dist', '.git', '.aistudio', 'android']);

export function validateVersionParity(repoRoot = process.cwd()) {
  const pkgPath = join(repoRoot, 'package.json');
  const secPath = join(repoRoot, 'src', 'core', 'security.ts');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const pkgVersion = String(pkg.version ?? '').trim();
  if (!SEMVER_RE.test(pkgVersion)) {
    throw new Error(`Invalid package.json version format: "${pkgVersion}"`);
  }

  const secText = readFileSync(secPath, 'utf8');
  const nameMatch = /versionName\s*:\s*['"]([^'"]+)['"]/.exec(secText);
  const codeMatch = /versionCode\s*:\s*(\d+)/.exec(secText);
  if (!nameMatch || !codeMatch) {
    throw new Error('Could not locate versionName/versionCode in src/core/security.ts.');
  }

  const versionName = nameMatch[1].trim();
  const versionCode = Number(codeMatch[1]);
  if (versionName !== pkgVersion) {
    throw new Error(
      `Version mismatch: package.json has "${pkgVersion}" but src/core/security.ts has "${versionName}".`,
    );
  }
  if (!Number.isSafeInteger(versionCode) || versionCode < 1) {
    throw new Error(`Invalid versionCode in src/core/security.ts: ${codeMatch[1]}`);
  }
  return { versionName, versionCode };
}

export function validateReleaseTag(rawTag, expectedVersion) {
  const tag = String(rawTag ?? '').trim();
  const match = SEMVER_TAG_RE.exec(tag);
  if (!match) {
    throw new Error(
      `Invalid release tag format "${tag}". Expected "v<major>.<minor>.<patch>" (optional prerelease suffix).`,
    );
  }
  const tagVersion = match[1];
  if (expectedVersion && tagVersion !== expectedVersion) {
    throw new Error(
      `Release tag "${tag}" does not match app version "${expectedVersion}" in package.json.`,
    );
  }
  const isPrerelease = tagVersion.includes('-');
  return { tag, version: tagVersion, isPrerelease };
}

export function normalizeFingerprint(fp) {
  return String(fp ?? '').replace(/[:\s-]/g, '').toUpperCase();
}

export function validateSha256Fingerprint(actualFingerprint, expectedFingerprint) {
  const actual = normalizeFingerprint(actualFingerprint);
  if (!/^[0-9A-F]{64}$/.test(actual)) {
    throw new Error('Actual APK certificate SHA-256 fingerprint is missing or malformed.');
  }
  const expectedRaw = String(expectedFingerprint ?? '').trim();
  if (!expectedRaw) {
    return { verified: true, pinned: false, actual };
  }
  const expected = normalizeFingerprint(expectedRaw);
  if (!/^[0-9A-F]{64}$/.test(expected)) {
    throw new Error('Configured EXPECTED_CERT_SHA256 is malformed (expected 64 hex chars).');
  }
  if (actual !== expected) {
    throw new Error(
      `APK signing certificate SHA-256 mismatch (actual=${actual.slice(0, 12)}..., expected=${expected.slice(0, 12)}...).`,
    );
  }
  return { verified: true, pinned: true, actual };
}

export function scanForbiddenSigningFiles(relativePaths) {
  return relativePaths.filter((p) => {
    const normalized = String(p).replace(/\\/g, '/');
    return FORBIDDEN_SIGNING_FILE_RE.test(normalized);
  });
}

function collectRepoFiles(dir, rootDir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_SCAN_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectRepoFiles(full, rootDir, out);
    } else {
      out.push(full.slice(rootDir.length + 1).replace(/\\/g, '/'));
    }
  }
  return out;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--tag' && i + 1 < argv.length) {
      args.tag = argv[++i];
    } else if (token === '--scan-secrets') {
      args.scanSecrets = true;
    } else if (token === '--actual-cert-sha256' && i + 1 < argv.length) {
      args.actualCert = argv[++i];
    } else if (token === '--expected-cert-sha256' && i + 1 < argv.length) {
      args.expectedCert = argv[++i];
    } else if (token === '--github-output') {
      args.githubOutput = true;
    }
  }
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const repoRoot = process.cwd();
  const { versionName, versionCode } = validateVersionParity(repoRoot);

  if (args.scanSecrets) {
    const files = collectRepoFiles(repoRoot, repoRoot);
    const forbidden = scanForbiddenSigningFiles(files);
    if (forbidden.length > 0) {
      throw new Error(`Forbidden signing material found in repository: ${forbidden.join(', ')}`);
    }
    console.log(`Signing-material scan passed (${files.length} files inspected).`);
  }

  let tagResult = null;
  if (args.tag !== undefined) {
    tagResult = validateReleaseTag(args.tag, versionName);
    console.log(
      `Release tag policy verified: ${tagResult.tag} (prerelease=${tagResult.isPrerelease}, versionCode=${versionCode}).`,
    );
  } else {
    console.log(`Version parity verified: ${versionName} (versionCode=${versionCode}).`);
  }

  if (args.actualCert !== undefined) {
    const fpResult = validateSha256Fingerprint(args.actualCert, args.expectedCert ?? '');
    console.log(
      fpResult.pinned
        ? `Certificate SHA-256 matched expected pin (${fpResult.actual.slice(0, 12)}...).`
        : `Certificate SHA-256 extracted (${fpResult.actual.slice(0, 12)}..., no pin configured).`,
    );
  }

  if (args.githubOutput && process.env.GITHUB_OUTPUT && existsSync(process.env.GITHUB_OUTPUT)) {
    const lines = [
      `version_name=${versionName}`,
      `version_code=${versionCode}`,
      ...(tagResult ? [`tag=${tagResult.tag}`, `prerelease=${tagResult.isPrerelease}`] : []),
    ];
    const existing = readFileSync(process.env.GITHUB_OUTPUT, 'utf8');
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `${existing && !existing.endsWith('\n') ? '\n' : ''}${lines.join('\n')}\n`,
    );
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}

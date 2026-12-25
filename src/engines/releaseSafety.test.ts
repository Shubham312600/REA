import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizeFingerprint,
  scanForbiddenSigningFiles,
  validateReleaseTag,
  validateSha256Fingerprint,
  validateVersionParity,
} from '../../scripts/verify-release-policy.mjs';

describe('Phase 6 (P0-08): CI, Candidate & Public Release Safety', () => {
  it('validates repository version parity between package.json and src/core/security.ts', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    const parity = validateVersionParity(process.cwd());
    assert.equal(parity.versionName, pkg.version);
    assert.ok(Number.isSafeInteger(parity.versionCode) && parity.versionCode >= 45);
  });

  it('enforces strict release tag format, version match, and prerelease detection', () => {
    assert.deepEqual(validateReleaseTag('v1.38.0', '1.38.0'), {
      tag: 'v1.38.0',
      version: '1.38.0',
      isPrerelease: false,
    });
    assert.deepEqual(validateReleaseTag('v1.38.0-rc.1', '1.38.0-rc.1'), {
      tag: 'v1.38.0-rc.1',
      version: '1.38.0-rc.1',
      isPrerelease: true,
    });

    assert.throws(() => validateReleaseTag('1.38.0', '1.38.0'), /Invalid release tag/);
    assert.throws(() => validateReleaseTag('v1.38.0; rm -rf /', '1.38.0'), /Invalid release tag/);
    assert.throws(() => validateReleaseTag('v1.37.0', '1.38.0'), /does not match app version/);
  });

  it('normalizes and verifies optional pinned APK signing certificate SHA-256 fingerprints', () => {
    const rawHex = 'ab:cd:ef:01:23:45:67:89'.repeat(4);
    const normalized = normalizeFingerprint(rawHex);
    assert.equal(normalized.length, 64);

    assert.deepEqual(validateSha256Fingerprint(rawHex, ''), {
      verified: true,
      pinned: false,
      actual: normalized,
    });
    assert.deepEqual(validateSha256Fingerprint(rawHex, normalized.toLowerCase()), {
      verified: true,
      pinned: true,
      actual: normalized,
    });
    assert.throws(() => validateSha256Fingerprint('not-a-hash', ''), /malformed/);
    assert.throws(() => validateSha256Fingerprint(rawHex, '00'.repeat(32)), /mismatch/);
  });

  it('flags forbidden keystore and credential files while allowing normal source files', () => {
    const flagged = scanForbiddenSigningFiles([
      'src/App.tsx',
      'docs/ANDROID_APK_BUILD_AND_SIGNING.md',
      'rea-release.jks',
      'android/app/debug.keystore',
      'certs/upload.p12',
      'secrets/signing.pfx',
      'android/keystore.properties',
      'native/release-key.pem',
    ]);
    assert.deepEqual(flagged, [
      'rea-release.jks',
      'android/app/debug.keystore',
      'certs/upload.p12',
      'secrets/signing.pfx',
      'android/keystore.properties',
      'native/release-key.pem',
    ]);
  });

  it('separates CI, signed candidate, and immutable tag-only public release workflows safely', () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    const candidate = readFileSync('.github/workflows/android-candidate.yml', 'utf8');
    const release = readFileSync('.github/workflows/android-apk.yml', 'utf8');

    // Authoritative frozen lockfile across all 3 workflows (no unpinned npm install)
    for (const [name, content] of [['ci.yml', ci], ['android-candidate.yml', candidate], ['android-apk.yml', release]]) {
      assert.match(content, /bun install --frozen-lockfile/, `${name} must use frozen bun lockfile`);
      assert.equal(/npm install\b/.test(content), false, `${name} must not run unpinned npm install`);
      assert.match(content, /verify-release-policy\.mjs/, `${name} must run release policy verification`);
    }

    // CI: read-only, debug APK only, zero release secrets, zero release creation
    assert.match(ci, /permissions:\s*\n\s*contents:\s*read/);
    assert.equal(/contents:\s*write/.test(ci), false);
    assert.equal(/ANDROID_KEYSTORE_BASE64/.test(ci), false);
    assert.equal(/gh release/.test(ci), false);
    assert.match(ci, /assembleDebug/);

    // Signed candidate: read-only, protected environment, cleanup, NO public release publishing
    assert.match(candidate, /permissions:\s*\n\s*contents:\s*read/);
    assert.equal(/contents:\s*write/.test(candidate), false);
    assert.equal(/gh release/.test(candidate), false);
    assert.match(candidate, /environment:\s*android-signing/);
    assert.match(candidate, /EXPECTED_CERT_SHA256/);
    assert.match(candidate, /if:\s*always\(\)/);
    assert.match(candidate, /rm -f android\/app\/release-key\.jks android\/keystore\.properties/);

    // Prevent mutually exclusive GitHub Actions push filters (causes immediate workflow syntax failure)
    for (const [name, content] of [['ci.yml', ci], ['android-candidate.yml', candidate], ['android-apk.yml', release]]) {
      assert.equal(
        /\btags:\s*[\s\S]*?\btags-ignore:/.test(content),
        false,
        `${name} must not combine tags and tags-ignore under on.push`,
      );
      assert.equal(
        /\bbranches:\s*[\s\S]*?\bbranches-ignore:/.test(content),
        false,
        `${name} must not combine branches and branches-ignore under on.push`,
      );
    }

    // Public release (owner-confirmed auto-publish on main + stable tags): NO --clobber overwrite, sha256sum -c, cleanup always
    assert.equal(/--clobber/.test(release), false);
    assert.match(release, /branches:\s*\n\s*-\s*main/);
    assert.match(release, /tags:\s*\n\s*-\s*'v\[0-9\]\*\.\[0-9\]\*\.\[0-9\]\*'\s*\n\s*-\s*'!v\*-\*'/);
    assert.match(release, /!contains\(github\.ref_name,\s*'-'\)/);
    assert.match(release, /TAG="v\$\(node -p "require\('\.\/package\.json'\)\.version"\)"/);
    assert.match(release, /confirm_public_release:[\s\S]*?default:\s*false/);
    assert.match(release, /environment:\s*production-release/);
    assert.match(release, /sha256sum -c app-release\.apk\.sha256/);
    assert.match(release, /if:\s*always\(\)/);
    assert.match(release, /rm -f android\/app\/release-key\.jks android\/keystore\.properties/);

    // Both signed workflows must parse both legacy "Signer #1" and modern "V2 Signer:" apksigner outputs
    const apksignerCertRe = /^\s*(Signer #[0-9]+|V[0-9]+(\.[0-9]+)? Signer( #[0-9]+)?):? certificate SHA-256 digest:\s*([0-9a-f]{64})/im;
    for (const [name, content] of [['android-candidate.yml', candidate], ['android-apk.yml', release]]) {
      assert.equal(content.includes("grep -m1 'Signer #1 certificate SHA-256 digest:'"), false, `${name} must not hardcode legacy Signer #1 grep`);
      assert.match(content, /V\[0-9\]\+\(\\\.\[0-9\]\+\)\? Signer/, `${name} must match modern V1/V2/V3 apksigner output`);
    }
    const sampleModern = [
      'V2 Signer: certificate DN: CN=Shubham',
      'V2 Signer: certificate SHA-256 digest: 3993fd7de0e9a1a5fa137557b1e3b7a6d56686c84c6802434ac8230f078f9e8f',
      'V2 Signer: public key SHA-256 digest: cb7643cbcff2733561b3546f5b9434b38bfa9025172dcbb67758b9e08936ce6',
    ].join('\n');
    const sampleLegacy = [
      'Signer #1 certificate DN: CN=Shubham',
      'Signer #1 certificate SHA-256 digest: 3993fd7de0e9a1a5fa137557b1e3b7a6d56686c84c6802434ac8230f078f9e8f',
      'Signer #1 public key SHA-256 digest: cb7643cbcff2733561b3546f5b9434b38bfa9025172dcbb67758b9e08936ce6',
    ].join('\n');
    assert.equal(apksignerCertRe.exec(sampleModern)?.[4], '3993fd7de0e9a1a5fa137557b1e3b7a6d56686c84c6802434ac8230f078f9e8f');
    assert.equal(apksignerCertRe.exec(sampleLegacy)?.[4], '3993fd7de0e9a1a5fa137557b1e3b7a6d56686c84c6802434ac8230f078f9e8f');
    assert.equal(apksignerCertRe.exec('V2 Signer: public key SHA-256 digest: cb7643cbcff2733561b3546f5b9434b38bfa9025172dcbb67758b9e08936ce6'), null);
  });
});

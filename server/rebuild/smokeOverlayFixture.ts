/**
 * Self-contained smoke test verifying that runtime dependencies (including `fflate`)
 * resolve inside the isolated Docker worker image and that `overlayMaterializer`
 * atomically applies a valid `rea.build_input_manifest.v1` ZIP bundle while
 * rejecting corrupted archives with a structured error.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import {
  OVERLAY_MANIFEST_FORMAT,
  OVERLAY_MANIFEST_SCHEMA_VERSION,
  materializeOverlayBundleAtomic,
} from './overlayMaterializer';

export async function runOverlayMaterializerSmokeCheck(): Promise<{
  ok: true;
  appliedCount: number;
  invalidBundleCode: string;
}> {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'rea-overlay-smoke-'));
  try {
    const projectId = 'proj_smoke';
    const snapshotId = 'snap_smoke';
    const sourceApkSha256 = 'a'.repeat(64);
    const stagingDir = path.join(tempDir, 'staging');
    mkdirSync(path.join(stagingDir, 'res', 'values'), { recursive: true });
    writeFileSync(
      path.join(stagingDir, 'res', 'values', 'strings.xml'),
      '<resources><string name="app_name">Old</string></resources>',
      'utf8',
    );

    const newXml = strToU8('<resources><string name="app_name">New</string></resources>');
    const newSha256 = createHash('sha256').update(newXml).digest('hex');
    const manifestBody = {
      schemaVersion: OVERLAY_MANIFEST_SCHEMA_VERSION,
      format: OVERLAY_MANIFEST_FORMAT,
      projectId,
      snapshotId,
      sourceApkSha256,
      createdAtIso: new Date().toISOString(),
      overlays: [
        {
          op: 'write' as const,
          targetPath: 'res/values/strings.xml',
          bundleEntryPath: 'files/res/values/strings.xml',
          revisionId: null,
          workingRevisionNumber: null,
          oldSha256: null,
          newSha256,
          byteSize: newXml.byteLength,
          provenance: 'SMOKE_TEST',
        },
      ],
      preservedUnknownPaths: [],
      totalOverlayBytes: newXml.byteLength,
    };
    const manifestDigestSha256 = createHash('sha256')
      .update(JSON.stringify(manifestBody), 'utf8')
      .digest('hex');
    const fullManifest = { ...manifestBody, manifestDigestSha256 };

    const bundleBytes = zipSync({
      'manifest.json': strToU8(JSON.stringify(fullManifest)),
      'files/res/values/strings.xml': newXml,
    });
    const validBundlePath = path.join(tempDir, 'overlay.zip');
    writeFileSync(validBundlePath, bundleBytes);

    const okRes = await materializeOverlayBundleAtomic({
      bundlePath: validBundlePath,
      stagingDir,
      projectId,
      sourceApkSha256,
      expectedManifestDigestSha256: manifestDigestSha256,
    });
    assert.equal(okRes.ok, true, `Expected valid overlay bundle to succeed: ${okRes.ok ? '' : okRes.message}`);
    assert.equal(okRes.data.appliedCount, 1);
    assert.match(
      readFileSync(path.join(stagingDir, 'res', 'values', 'strings.xml'), 'utf8'),
      />New</,
    );

    const badBundlePath = path.join(tempDir, 'bad.zip');
    writeFileSync(badBundlePath, Buffer.from('not-a-valid-zip-archive'));
    const badRes = await materializeOverlayBundleAtomic({
      bundlePath: badBundlePath,
      stagingDir,
      projectId,
      sourceApkSha256,
    });
    assert.equal(badRes.ok, false, 'Invalid overlay bundle must fail with a structured error.');

    return {
      ok: true,
      appliedCount: okRes.data.appliedCount,
      invalidBundleCode: badRes.code,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const isDirectMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith('smokeOverlayFixture.ts');

if (isDirectMain) {
  runOverlayMaterializerSmokeCheck()
    .then((res) => {
      console.log(`Overlay materializer smoke passed: applied=${res.appliedCount}, invalidCode=${res.invalidBundleCode}`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

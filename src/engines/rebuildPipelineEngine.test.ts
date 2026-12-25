import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  REBUILD_PIPELINE_STAGES,
  validateSigningProfileHygiene,
  evaluateRebuildPreflight,
  verifyRebuildOutput,
  executeRebuildPipeline,
  type RebuildArtifactMetadata,
  type RebuildRequest,
  type RebuildToolchainAdapter,
  type SigningProfileSummary,
} from './rebuildPipelineEngine';
import type { WorkingCopyRevision } from '../core/models';

const SRC_HASH = 'a'.repeat(64);
const OUT_HASH = 'b'.repeat(64);
const CERT_ORIG = '1'.repeat(64);
const CERT_NEW = '2'.repeat(64);

function makeRevision(overrides: Partial<WorkingCopyRevision> = {}): WorkingCopyRevision {
  return {
    revisionId: 'rev_1',
    projectId: 'proj_rb',
    artifactId: 'art_1',
    artifactPath: 'res/values/strings.xml',
    format: 'DECODED_XML',
    workingRevisionNumber: 1,
    parentRevisionId: null,
    restoredFromRevisionId: null,
    changeType: 'EDIT',
    timestampEpochMs: 1000,
    originalSha256: SRC_HASH,
    contentSha256: OUT_HASH,
    byteSize: 120,
    content: '<resources><string name="app_name">Edited</string></resources>',
    validationStatus: 'VALID',
    diagnosticsCount: 0,
    note: 'Updated app_name',
    ...overrides,
  };
}

function makeProfile(overrides: Partial<SigningProfileSummary> = {}): SigningProfileSummary {
  return {
    profileId: 'prof_dbg',
    label: 'Local Debug Key',
    kind: 'DEBUG_TEST',
    certSha256: CERT_NEW,
    keyCustody: 'ANDROID_KEYSTORE',
    ...overrides,
  };
}

function makeRequest(overrides: Partial<RebuildRequest> = {}): RebuildRequest {
  return {
    projectId: 'proj_rb',
    sourceApkSha256: SRC_HASH,
    sourcePackageName: 'com.demo.app',
    sourceSigningCertSha256: CERT_ORIG,
    revisions: [makeRevision()],
    signingProfile: makeProfile(),
    ...overrides,
  };
}

describe('Phase 4 APK Rebuild & Signing Pipeline Contract', () => {
  it('validates text-resource, manifest, and Smali edits, then fails closed with default browser adapter', async () => {
    const req = makeRequest({
      revisions: [
        makeRevision({ revisionId: 'r1', artifactPath: 'res/values/strings.xml', format: 'DECODED_XML' }),
        makeRevision({ revisionId: 'r2', artifactPath: 'AndroidManifest.xml', format: 'DECODED_XML' }),
        makeRevision({ revisionId: 'r3', artifactPath: 'smali/com/demo/Main.smali', format: 'SMALI' }),
        makeRevision({ revisionId: 'r4', artifactPath: 'res/raw/cfg.txt', format: 'TEXT_RESOURCE' }),
      ],
    });

    const result = await executeRebuildPipeline(req);
    assert.equal(result.status, 'UNAVAILABLE');
    assert.equal(result.outputArtifact, null);
    assert.equal(result.verification, null);
    assert.equal(result.stages.length, REBUILD_PIPELINE_STAGES.length);
    assert.equal(result.stages[0].status, 'SUCCEEDED');
    assert.equal(result.stages[1].status, 'SUCCEEDED');
    assert.equal(result.stages[2].status, 'UNAVAILABLE');
  });

  it('rejects invalid edits, unsupported read-only formats, and cross-project revisions', () => {
    const invalidEdit = evaluateRebuildPreflight(
      makeRequest({ revisions: [makeRevision({ validationStatus: 'INVALID' })] }),
    );
    assert.equal(invalidEdit.ok, false);

    const readOnlyEdit = evaluateRebuildPreflight(
      makeRequest({ revisions: [makeRevision({ format: 'JAVA_LIKE_READONLY' })] }),
    );
    assert.equal(readOnlyEdit.ok, false);
    if (!readOnlyEdit.ok) assert.match(readOnlyEdit.reason, /Unsupported modification format/i);

    const crossProject = evaluateRebuildPreflight(
      makeRequest({ revisions: [makeRevision({ projectId: 'other_proj' })] }),
    );
    assert.equal(crossProject.ok, false);

    const emptyRevs = evaluateRebuildPreflight(makeRequest({ revisions: [] }));
    assert.equal(emptyRevs.ok, false);

    const badHash = evaluateRebuildPreflight(makeRequest({ sourceApkSha256: 'not-a-sha256' }));
    assert.equal(badHash.ok, false);
  });

  it('rejects plaintext passwords/private keys on signing profiles and redacts secrets in diagnostics', async () => {
    const unsafeProfile = {
      ...makeProfile(),
      password: 'SuperSecretPassword123',
    } as unknown as SigningProfileSummary;

    const hygiene = validateSigningProfileHygiene(unsafeProfile);
    assert.equal(hygiene.ok, false);
    if (!hygiene.ok) assert.equal(hygiene.code, 'PLAINTEXT_SECRET_REJECTED');

    const secretLeakingAdapter: RebuildToolchainAdapter = {
      id: 'test_leak',
      label: 'UnitTest Adapter',
      version: '1.0.0',
      executionTarget: 'ISOLATED_WORKER',
      isAvailable: () => true,
      async runStage(stage) {
        if (stage === 'SIGN_APK') {
          return {
            ok: false,
            code: 'SIGN_FAILED',
            message: 'apksigner failed with password=my_top_secret_pass and token=Bearer abcdef123456',
          };
        }
        return { ok: true, detail: 'ok' };
      },
    };

    const res = await executeRebuildPipeline(makeRequest(), secretLeakingAdapter);
    assert.equal(res.status, 'FAILED');
    assert.equal(res.outputArtifact, null);
    assert.ok(!res.failureReason?.includes('my_top_secret_pass'));
    assert.ok(!res.stages.some((s) => s.message.includes('my_top_secret_pass')));
  });

  it('handles resource compile failure, corrupted output, key mismatch, and signing-identity change warning', async () => {
    const compileFailAdapter: RebuildToolchainAdapter = {
      id: 'test_compile_fail',
      label: 'UnitTest Compile Fail',
      version: '1.0.0',
      executionTarget: 'ISOLATED_WORKER',
      isAvailable: () => true,
      async runStage(stage) {
        if (stage === 'COMPILE_RESOURCES') {
          return { ok: false, code: 'AAPT2_ERROR', message: 'Unsupported framework resource @android:attr/missing' };
        }
        return { ok: true, detail: 'ok' };
      },
    };
    const compileFail = await executeRebuildPipeline(makeRequest(), compileFailAdapter);
    assert.equal(compileFail.status, 'FAILED');
    assert.equal(compileFail.outputArtifact, null);
    assert.equal(compileFail.stages.at(-1)?.stage, 'COMPILE_RESOURCES');

    // Corrupted output + wrong package + wrong cert
    const badOutput: RebuildArtifactMetadata = {
      packageName: 'com.other.pkg',
      versionCode: 1,
      versionName: '1.0',
      byteSize: 0,
      sha256Hex: OUT_HASH,
      signatureValid: false,
      signingCertSha256: 'f'.repeat(64),
      zipIntegrityOk: false,
      supportedAbiSet: ['arm64-v8a'],
      changedPaths: [],
    };
    const badReport = verifyRebuildOutput(makeRequest(), badOutput);
    assert.equal(badReport.installableCandidate, false);
    assert.ok(badReport.checks.some((c) => c.id === 'chk_zip_integrity' && !c.passed));
    assert.ok(badReport.checks.some((c) => c.id === 'chk_package_match' && !c.passed));
    assert.ok(badReport.checks.some((c) => c.id === 'chk_signature_valid' && !c.passed));

    // Valid output with different signing cert -> installableCandidate true + identity change warning
    const goodOutput: RebuildArtifactMetadata = {
      packageName: 'com.demo.app',
      versionCode: 2,
      versionName: '1.1',
      byteSize: 2048,
      sha256Hex: OUT_HASH,
      signatureValid: true,
      signingCertSha256: CERT_NEW,
      zipIntegrityOk: true,
      supportedAbiSet: ['arm64-v8a'],
      changedPaths: ['res/values/strings.xml'],
    };
    const goodReport = verifyRebuildOutput(makeRequest(), goodOutput);
    assert.equal(goodReport.installableCandidate, true);
    assert.equal(goodReport.signingIdentityChanged, true);
    assert.ok(goodReport.checks.some((c) => c.id === 'chk_signing_identity_changed' && c.severity === 'WARNING'));
  });

  it('halts cleanly on AbortSignal cancellation before releasing output', async () => {
    const ac = new AbortController();
    const cancelAdapter: RebuildToolchainAdapter = {
      id: 'test_cancel',
      label: 'UnitTest Cancel',
      version: '1.0.0',
      executionTarget: 'ISOLATED_WORKER',
      isAvailable: () => true,
      async runStage(stage) {
        if (stage === 'PACKAGE_APK') ac.abort();
        return { ok: true, detail: 'ok' };
      },
    };

    const res = await executeRebuildPipeline(makeRequest(), cancelAdapter, ac.signal);
    assert.equal(res.status, 'CANCELLED');
    assert.equal(res.outputArtifact, null);
    assert.equal(res.stages.at(-1)?.stage, 'ALIGN_APK');
    assert.equal(res.stages.at(-1)?.status, 'CANCELLED');
  });
});

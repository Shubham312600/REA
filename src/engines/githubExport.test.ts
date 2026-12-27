import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  isValidGithubBranch,
  isValidGithubOwner,
  isValidGithubRepo,
  sanitizeGithubFilePath,
} from '../../server/githubService';
import {
  consumeNativeOAuthHandoff,
  consumeOAuthState,
  consumeOAuthStateRecord,
  createAndroidOAuthState,
  createNativeOAuthHandoff,
  createOAuthState,
  getAppUrl,
  getRedirectUri,
  isAllowedRequestOrigin,
  renderNativeOAuthCallbackHtml,
  renderOAuthCallbackHtml,
} from '../../server/oauthHelpers';
import {
  buildGitHubExportBundle,
  chunkFilesForUpload,
  selectLatestRevisions,
} from '../features/github/githubExportBuilder';
import type { DecompilerProjectData, WorkingCopyRevision } from '../core/models';

describe('GitHub integration helpers & export bundler', () => {
  it('validates GitHub owner, repo, branch, and blocks unsafe file paths', () => {
    assert.equal(isValidGithubOwner('octocat'), true);
    assert.equal(isValidGithubOwner('my-org-1'), true);
    assert.equal(isValidGithubOwner('../bad'), false);
    assert.equal(isValidGithubOwner('-leading'), false);

    assert.equal(isValidGithubRepo('my-apk.export_1'), true);
    assert.equal(isValidGithubRepo('..'), false);
    assert.equal(isValidGithubRepo('bad/name'), false);

    assert.equal(isValidGithubBranch('main'), true);
    assert.equal(isValidGithubBranch('feature/decompile-sync'), true);
    assert.equal(isValidGithubBranch('bad..branch'), false);
    assert.equal(isValidGithubBranch('/leading'), false);

    assert.equal(sanitizeGithubFilePath('xml/AndroidManifest.xml'), 'xml/AndroidManifest.xml');
    assert.equal(sanitizeGithubFilePath('/smali/classes.dex/A.smali'), 'smali/classes.dex/A.smali');
    assert.equal(sanitizeGithubFilePath('../secret'), null);
    assert.equal(sanitizeGithubFilePath('.git/config'), null);
    assert.equal(sanitizeGithubFilePath('a/b/\0c.txt'), null);
  });

  it('enforces single-use browser-bound OAuth state and escapes callback HTML', () => {
    const { state, nonce } = createOAuthState();
    assert.equal(consumeOAuthState(state, 'wrong-nonce'), false);
    // Consumed on first lookup (single-use)
    assert.equal(consumeOAuthState(state, nonce), false);

    const second = createOAuthState();
    assert.equal(consumeOAuthState(second.state, second.nonce), true);
    assert.equal(consumeOAuthState(second.state, second.nonce), false);

    const html = renderOAuthCallbackHtml(false, '</script><script>alert(1)</script>');
    assert.equal(html.includes('</script><script>alert(1)</script>'), false);
    assert.equal(html.includes('\\u003c/script>'), true);
  });

  it('validates request origins strictly against APP_URL and explicit allowlist', () => {
    const prevAppUrl = process.env['APP_URL'];
    try {
      process.env['APP_URL'] = 'https://rea-backend.example.com/';
      const allowlist = new Set(['https://localhost', 'capacitor://localhost']);

      assert.equal(isAllowedRequestOrigin(undefined, allowlist), false);
      assert.equal(isAllowedRequestOrigin('', allowlist), false);
      assert.equal(isAllowedRequestOrigin('https://rea-backend.example.com', allowlist), true);
      assert.equal(isAllowedRequestOrigin('https://localhost', allowlist), true);
      assert.equal(isAllowedRequestOrigin('capacitor://localhost', allowlist), true);
      assert.equal(isAllowedRequestOrigin('https://evil.example', allowlist), false);
      assert.equal(isAllowedRequestOrigin('https://localhost'), false);
    } finally {
      if (prevAppUrl === undefined) {
        delete process.env['APP_URL'];
      } else {
        process.env['APP_URL'] = prevAppUrl;
      }
    }
  });

  it('normalizes APP_URL to origin and falls back to RENDER_EXTERNAL_URL', () => {
    const prevAppUrl = process.env['APP_URL'];
    const prevRenderUrl = process.env['RENDER_EXTERNAL_URL'];
    try {
      process.env['APP_URL'] = '  https://my-app.onrender.com/auth/callback/  ';
      process.env['RENDER_EXTERNAL_URL'] = 'https://other.onrender.com';
      assert.equal(getAppUrl(), 'https://my-app.onrender.com');
      assert.equal(getRedirectUri('/auth/callback'), 'https://my-app.onrender.com/auth/callback');

      delete process.env['APP_URL'];
      process.env['RENDER_EXTERNAL_URL'] = 'https://rea-api.onrender.com/';
      assert.equal(getAppUrl(), 'https://rea-api.onrender.com');
      assert.equal(getRedirectUri('/auth/callback'), 'https://rea-api.onrender.com/auth/callback');

      process.env['APP_URL'] = 'javascript:alert(1)';
      delete process.env['RENDER_EXTERNAL_URL'];
      assert.equal(getAppUrl(), 'http://localhost:3000');
    } finally {
      if (prevAppUrl === undefined) delete process.env['APP_URL'];
      else process.env['APP_URL'] = prevAppUrl;
      if (prevRenderUrl === undefined) delete process.env['RENDER_EXTERNAL_URL'];
      else process.env['RENDER_EXTERNAL_URL'] = prevRenderUrl;
    }
  });

  it('enforces PKCE-bound single-use native Android OAuth handoff and deep-link HTML safety', () => {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const wrongVerifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');

    const { state } = createAndroidOAuthState(challenge);
    const consumed = consumeOAuthStateRecord(state, undefined);
    assert.deepEqual(consumed, { mode: 'android', codeChallenge: challenge });
    assert.equal(consumeOAuthStateRecord(state, undefined), null);

    const badHandoff = createNativeOAuthHandoff('session-abc', challenge);
    assert.equal(consumeNativeOAuthHandoff(badHandoff, wrongVerifier), null);
    // Single-use: even the right verifier cannot replay a failed attempt
    assert.equal(consumeNativeOAuthHandoff(badHandoff, verifier), null);

    const goodHandoff = createNativeOAuthHandoff('session-xyz', challenge);
    assert.equal(consumeNativeOAuthHandoff(goodHandoff, verifier), 'session-xyz');
    assert.equal(consumeNativeOAuthHandoff(goodHandoff, verifier), null);

    const successHtml = renderNativeOAuthCallbackHtml(true, goodHandoff);
    assert.equal(successHtml.includes(`apkinspector://oauth/callback?handoff=${goodHandoff}`), true);
    assert.equal(successHtml.includes('session-xyz'), false);

    const errorHtml = renderNativeOAuthCallbackHtml(false, '<script>alert(1)</script>');
    assert.equal(errorHtml.includes('apkinspector://oauth/callback?error=auth_failed'), true);
    assert.equal(errorHtml.includes('<script>alert(1)</script>'), false);
  });

  it('bundles decompiled source and overlays latest user/AI edits cleanly', () => {
    const decompiled: DecompilerProjectData = {
      job: {
        jobId: 'job-1',
        projectId: 'proj-1',
        cacheKey: 'k1',
        providerId: 'local',
        providerVersion: '1.0',
        extractionVersion: 1,
        activeMappingSha256: null,
        status: 'COMPLETED',
        completedAtEpochMs: 1_700_000_000_000,
        totalDexCount: 1,
        totalClassCount: 1,
        decompiledClassCount: 1,
        totalMethodCount: 1,
        decodedResourceCount: 1,
        cacheHit: false,
        warnings: [],
      },
      classes: [
        {
          classId: 'c1',
          dexFileName: 'classes.dex',
          descriptor: 'Lcom/example/app/MainActivity;',
          packageName: 'com.example.app',
          simpleName: 'MainActivity',
          effectiveDisplayName: 'MainActivity',
          superClassDescriptor: 'Landroid/app/Activity;',
          interfaces: [],
          accessFlags: ['public'],
          fields: [],
          methods: [],
          stringConstants: [],
          hasLineNumbers: false,
          isObfuscated: false,
          javaLikeCode: 'public class MainActivity {}',
          smaliCode: '.class public Lcom/example/app/MainActivity;',
          warnings: [],
        },
      ],
      resources: [
        {
          resourceIdHex: '0x7f010001',
          type: 'string',
          name: 'app_name',
          qualifier: 'default',
          value: 'DemoApp',
          isFilePath: false,
        },
      ],
      xmlDocuments: [
        {
          path: 'AndroidManifest.xml',
          content: '<manifest package="com.example.app" />',
          type: 'MANIFEST',
        },
      ],
      dexVersions: [
        {
          dexFileName: 'classes.dex',
          version: '035',
          classCount: 1,
          methodCount: 1,
          stringCount: 1,
          warnings: [],
        },
      ],
    };

    const revisions: WorkingCopyRevision[] = [
      {
        revisionId: 'r1',
        projectId: 'proj-1',
        artifactId: 'a1',
        artifactPath: 'AndroidManifest.xml',
        format: 'XML',
        workingRevisionNumber: 1,
        parentRevisionId: null,
        restoredFromRevisionId: null,
        changeType: 'EDIT',
        timestampEpochMs: 1_700_000_001_000,
        originalSha256: 'aa',
        contentSha256: 'bb',
        byteSize: 40,
        content: '<manifest package="com.example.app" v="1" />',
        validationStatus: 'VALID',
        diagnosticsCount: 0,
        note: 'First edit',
      },
      {
        revisionId: 'r2',
        projectId: 'proj-1',
        artifactId: 'a1',
        artifactPath: 'AndroidManifest.xml',
        format: 'XML',
        workingRevisionNumber: 2,
        parentRevisionId: 'r1',
        restoredFromRevisionId: null,
        changeType: 'EDIT',
        timestampEpochMs: 1_700_000_002_000,
        originalSha256: 'aa',
        contentSha256: 'cc',
        byteSize: 45,
        content: '<manifest package="com.example.app" v="ai-2" />',
        validationStatus: 'VALID',
        diagnosticsCount: 0,
        note: 'AI patch',
      },
    ];

    assert.equal(selectLatestRevisions(revisions).length, 1);
    assert.equal(selectLatestRevisions(revisions)[0].workingRevisionNumber, 2);

    const bundle = buildGitHubExportBundle(
      {
        id: 'proj-1',
        name: 'DemoApp',
        packageNameHint: 'com.example.app',
        versionName: '1.0.0',
        versionCode: 1,
      },
      decompiled,
      revisions,
    );

    const manifest = bundle.files.find((f) => f.path === 'xml/AndroidManifest.xml');
    assert.ok(manifest);
    assert.equal(manifest.source, 'edited');
    assert.equal(manifest.content, '<manifest package="com.example.app" v="ai-2" />');
    assert.ok(bundle.files.some((f) => f.path === 'java-like/com/example/app/MainActivity.java'));
    assert.ok(bundle.files.some((f) => f.path === 'smali/classes.dex/com/example/app/MainActivity.smali'));
    assert.ok(bundle.files.some((f) => f.path === 'resources/decoded-resources.json'));
    assert.ok(bundle.files.some((f) => f.path === 'README.md'));
    assert.ok(bundle.files.some((f) => f.path === 'rea-export-manifest.json'));
    assert.equal(bundle.counts.edits, 1);

    const chunks = chunkFilesForUpload(bundle.files, { maxFiles: 2 });
    assert.equal(chunks.length, Math.ceil(bundle.files.length / 2));
    assert.equal(chunks.flat().length, bundle.files.length);
  });
});

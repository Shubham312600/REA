import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { User } from 'firebase/auth';
import {
  clearNativeGoogleAuthSession,
  isValidGoogleIdTokenShape,
  isValidGoogleOAuthClientId,
  mapNativeGoogleAuthError,
  requestNativeGoogleIdToken,
  type NativeGoogleAuthPluginContract,
} from '../lib/nativeGoogleAuth.ts';
import {
  formatFirebaseAuthError,
  isCapacitorAndroidOrigin,
  signInWithGoogleWithDeps,
} from '../lib/firebase.ts';
import { canSyncWithCloud, toSafeUserError } from '../features/ai/historyCloudSync.ts';

const VALID_CLIENT_ID = '956214855171-udje0e96sadumcj9fik0c0f09ch077t9.apps.googleusercontent.com';
const SAMPLE_JWT = [
  'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6InRlc3Qta2lkLTEyMzQifQ',
  'eyJpc3MiOiJodHRwczovL2FjY291bnRzLmdvb2dsZS5jb20iLCJzdWIiOiIxMjM0NTY3ODkwIn0',
  'dGVzdC1zaWduYXR1cmUtYnl0ZXMtZm9yLXVuaXQtdGVzdC1vbmx5LTAxMjM0NTY3ODkw',
].join('.');

function makeMockUser(overrides: Partial<User> = {}): User {
  return {
    uid: 'user_abc123',
    email: 'dev@example.com',
    emailVerified: true,
    isAnonymous: false,
    ...overrides,
  } as User;
}

describe('APK Build Batch 7: Native Android Google Sign-In & Mobile Firestore Sync', () => {
  it('validates Google OAuth client IDs and ID token JWT shapes strictly', () => {
    assert.equal(isValidGoogleOAuthClientId(VALID_CLIENT_ID), true);
    assert.equal(isValidGoogleOAuthClientId(''), false);
    assert.equal(isValidGoogleOAuthClientId('not-a-client-id'), false);
    assert.equal(isValidGoogleOAuthClientId('12345.example.com'), false);

    assert.equal(isValidGoogleIdTokenShape(SAMPLE_JWT), true);
    assert.equal(isValidGoogleIdTokenShape(''), false);
    assert.equal(isValidGoogleIdTokenShape('short.jwt.tok'), false);
    assert.equal(isValidGoogleIdTokenShape('not a jwt at all'), false);
  });

  it('routes Capacitor Android sign-in through native ID-token exchange and keeps web popup separate', async () => {
    assert.equal(isCapacitorAndroidOrigin('https://localhost', false), true);
    assert.equal(isCapacitorAndroidOrigin('capacitor://localhost', false), true);
    assert.equal(isCapacitorAndroidOrigin('http://localhost', true), false);

    let exchangedToken: string | null = null;
    const androidPlugin: NativeGoogleAuthPluginContract = {
      async signIn(opts) {
        assert.equal(opts.serverClientId, VALID_CLIENT_ID);
        return {
          idToken: SAMPLE_JWT,
          email: 'dev@example.com',
          displayName: 'Dev User',
          provider: 'google.com',
        };
      },
      async signOut() {
        return { ok: true };
      },
      async checkHealth() {
        return { pluginId: 'ReaGoogleAuth', pluginVersion: '1.0.0', contractVersion: 1, state: 'READY' };
      },
    };

    const androidUser = await signInWithGoogleWithDeps({
      isAndroidOrigin: true,
      serverClientId: VALID_CLIENT_ID,
      nativePlugin: androidPlugin,
      exchangeCredential: async (idToken) => {
        exchangedToken = idToken;
        return makeMockUser();
      },
      webPopupSignIn: async () => {
        throw new Error('webPopupSignIn must not run on Android origin');
      },
    });
    assert.equal(androidUser.uid, 'user_abc123');
    assert.equal(exchangedToken, SAMPLE_JWT);
    assert.equal(await clearNativeGoogleAuthSession(androidPlugin), true);

    let webCalled = false;
    const webUser = await signInWithGoogleWithDeps({
      isAndroidOrigin: false,
      webPopupSignIn: async () => {
        webCalled = true;
        return makeMockUser({ uid: 'web_user_1' });
      },
      nativePlugin: null,
    });
    assert.equal(webCalled, true);
    assert.equal(webUser.uid, 'web_user_1');
  });

  it('surfaces honest cancel, missing-credential, invalid-token, and unavailable-plugin errors', async () => {
    const missing = await requestNativeGoogleIdToken({
      serverClientId: VALID_CLIENT_ID,
      pluginOverride: null,
    });
    assert.equal(missing.ok, false);
    if (!missing.ok) {
      assert.equal(missing.code, 'BRIDGE_UNAVAILABLE');
      assert.match(missing.message, /ReaGoogleAuthPlugin|SHA-1/);
    }

    const cancelledPlugin: NativeGoogleAuthPluginContract = {
      async signIn() {
        const err = Object.assign(new Error('User cancelled'), { code: 'AUTH_CANCELLED' });
        throw err;
      },
      async signOut() {
        return { ok: true };
      },
      async checkHealth() {
        return { pluginId: 'ReaGoogleAuth', pluginVersion: '1.0.0', contractVersion: 1, state: 'READY' };
      },
    };
    await assert.rejects(
      () =>
        signInWithGoogleWithDeps({
          isAndroidOrigin: true,
          serverClientId: VALID_CLIENT_ID,
          nativePlugin: cancelledPlugin,
        }),
      /cancelled/i,
    );

    const noCred = mapNativeGoogleAuthError(
      Object.assign(new Error('No credential'), { code: 'AUTH_NO_CREDENTIAL' }),
    );
    assert.equal(noCred.code, 'AUTH_NO_CREDENTIAL');
    assert.match(noCred.message, /SHA-1\/SHA-256/);

    const providerDown = mapNativeGoogleAuthError(
      Object.assign(new Error('Provider unavailable'), { code: 'AUTH_PROVIDER_UNAVAILABLE' }),
    );
    assert.equal(providerDown.code, 'AUTH_PROVIDER_UNAVAILABLE');

    const badJwtPlugin: NativeGoogleAuthPluginContract = {
      async signIn() {
        return { idToken: 'bad' };
      },
      async signOut() {
        return { ok: true };
      },
      async checkHealth() {
        return { pluginId: 'ReaGoogleAuth', pluginVersion: '1.0.0', contractVersion: 1, state: 'READY' };
      },
    };
    const badJwt = await requestNativeGoogleIdToken({
      serverClientId: VALID_CLIENT_ID,
      pluginOverride: badJwtPlugin,
    });
    assert.equal(badJwt.ok, false);
    if (!badJwt.ok) assert.equal(badJwt.code, 'AUTH_CREDENTIAL_INVALID');

    assert.match(
      formatFirebaseAuthError({ code: 'auth/popup-closed-by-user' }),
      /closed before completing/i,
    );
  });

  it('guards Firestore sync by verified owner identity and maps sync failures safely', () => {
    assert.equal(canSyncWithCloud(null), false);
    assert.equal(canSyncWithCloud(makeMockUser({ emailVerified: false })), false);
    assert.equal(canSyncWithCloud(makeMockUser({ isAnonymous: true })), false);
    assert.equal(canSyncWithCloud(makeMockUser({ uid: 'bad/id' })), false);
    assert.equal(canSyncWithCloud(makeMockUser()), true);

    assert.match(
      toSafeUserError(new Error('permission-denied: Missing or insufficient permissions')),
      /Firestore security rules/i,
    );
    assert.match(toSafeUserError(new Error('client is offline')), /Cannot reach cloud backup/i);
    assert.match(toSafeUserError(new Error('resource-exhausted quota')), /quota reached/i);
    assert.match(toSafeUserError(new Error('unexpected failure')), /local history was kept unchanged/i);

    const fbConfig = JSON.parse(readFileSync('firebase-applet-config.json', 'utf8')) as {
      oAuthClientId?: string;
    };
    assert.equal(isValidGoogleOAuthClientId(fbConfig.oAuthClientId), true);

    const ktPlugin = readFileSync('native/android/plugins/ReaGoogleAuthPlugin.kt', 'utf8');
    assert.match(ktPlugin, /@CapacitorPlugin\(name = "ReaGoogleAuth"\)/);
    assert.match(ktPlugin, /CredentialManager/);
    assert.match(ktPlugin, /GoogleIdTokenCredential/);
    assert.equal(ktPlugin.includes(VALID_CLIENT_ID), false);
  });
});

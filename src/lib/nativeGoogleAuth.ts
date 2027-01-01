import { Capacitor, registerPlugin } from '@capacitor/core';

export type NativeGoogleAuthErrorCode =
  | 'BRIDGE_UNAVAILABLE'
  | 'AUTH_INVALID_CLIENT_ID'
  | 'AUTH_ACTIVITY_UNAVAILABLE'
  | 'AUTH_CANCELLED'
  | 'AUTH_NO_CREDENTIAL'
  | 'AUTH_PROVIDER_UNAVAILABLE'
  | 'AUTH_CREDENTIAL_INVALID'
  | 'AUTH_SIGN_IN_FAILED'
  | 'AUTH_SIGN_OUT_FAILED';

export interface NativeGoogleSignInPayload {
  idToken: string;
  email?: string;
  displayName?: string;
  photoUrl?: string;
  provider?: string;
}

export interface NativeGoogleAuthPluginContract {
  signIn(options: {
    serverClientId: string;
    filterByAuthorizedAccounts?: boolean;
  }): Promise<NativeGoogleSignInPayload>;
  signOut(): Promise<{ ok: boolean }>;
  checkHealth(): Promise<{
    pluginId: string;
    pluginVersion: string;
    contractVersion: number;
    state: string;
  }>;
}

export type NativeGoogleAuthResult =
  | {
      ok: true;
      idToken: string;
      email: string | null;
      displayName: string | null;
      photoUrl: string | null;
    }
  | {
      ok: false;
      code: NativeGoogleAuthErrorCode;
      message: string;
    };

const OAUTH_CLIENT_ID_RE = /^[0-9]+-[a-zA-Z0-9._-]+\.apps\.googleusercontent\.com$/;
const JWT_LIKE_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

let cachedPlugin: NativeGoogleAuthPluginContract | null = null;

export function isValidGoogleOAuthClientId(clientId: string | undefined | null): boolean {
  if (typeof clientId !== 'string') return false;
  return OAUTH_CLIENT_ID_RE.test(clientId.trim());
}

export function isValidGoogleIdTokenShape(token: string | undefined | null): boolean {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  return trimmed.length >= 64 && JWT_LIKE_RE.test(trimmed);
}

export function resolveNativeGoogleAuthPlugin(
  override?: NativeGoogleAuthPluginContract | null,
): NativeGoogleAuthPluginContract | null {
  if (override !== undefined) return override;
  try {
    if (typeof Capacitor?.isNativePlatform === 'function' && !Capacitor.isNativePlatform()) {
      return null;
    }
    if (typeof Capacitor?.isPluginAvailable === 'function' && !Capacitor.isPluginAvailable('ReaGoogleAuth')) {
      return null;
    }
    if (!cachedPlugin) {
      cachedPlugin = registerPlugin<NativeGoogleAuthPluginContract>('ReaGoogleAuth');
    }
    return cachedPlugin;
  } catch {
    return null;
  }
}

export function mapNativeGoogleAuthError(err: unknown): {
  code: NativeGoogleAuthErrorCode;
  message: string;
} {
  const rawCode =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  const rawMsg = err instanceof Error ? err.message : String(err ?? '');

  if (rawCode === 'AUTH_CANCELLED' || /cancel/i.test(rawMsg)) {
    return {
      code: 'AUTH_CANCELLED',
      message: 'Google Sign-In was cancelled before completing. You can keep working offline or try again.',
    };
  }
  if (rawCode === 'AUTH_NO_CREDENTIAL' || /no.*credential/i.test(rawMsg)) {
    return {
      code: 'AUTH_NO_CREDENTIAL',
      message:
        'No Google credential is available for this Android build. Register the app SHA-1/SHA-256 fingerprints in Firebase Console → Project settings → Your Android app and rebuild, or continue offline.',
    };
  }
  if (rawCode === 'AUTH_PROVIDER_UNAVAILABLE' || /play services|unsupported|provider/i.test(rawMsg)) {
    return {
      code: 'AUTH_PROVIDER_UNAVAILABLE',
      message:
        'Android Credential Manager / Google Play services is unavailable on this device. You can keep using REA offline.',
    };
  }
  if (rawCode === 'AUTH_INVALID_CLIENT_ID') {
    return {
      code: 'AUTH_INVALID_CLIENT_ID',
      message:
        'Google OAuth client ID is missing or invalid in firebase-applet-config.json.',
    };
  }
  if (rawCode === 'AUTH_ACTIVITY_UNAVAILABLE') {
    return {
      code: 'AUTH_ACTIVITY_UNAVAILABLE',
      message: 'Android screen is not ready to launch Google Sign-In. Please try again.',
    };
  }
  if (rawCode === 'AUTH_CREDENTIAL_INVALID') {
    return {
      code: 'AUTH_CREDENTIAL_INVALID',
      message: 'Android returned an invalid Google ID token. Please try signing in again.',
    };
  }
  if (rawCode === 'UNIMPLEMENTED' || /not implemented|plugin.*not found/i.test(rawMsg)) {
    return {
      code: 'BRIDGE_UNAVAILABLE',
      message:
        'Native Android Google Sign-In plugin (ReaGoogleAuth) is not bundled in this APK build. Rebuild the Android APK with the latest plugins and register SHA-1/SHA-256 in Firebase Console.',
    };
  }
  return {
    code: 'AUTH_SIGN_IN_FAILED',
    message: 'Native Google Sign-In could not complete. Check your network and Firebase Android SHA-1/SHA-256 settings.',
  };
}

export async function requestNativeGoogleIdToken(options: {
  serverClientId: string;
  filterByAuthorizedAccounts?: boolean;
  pluginOverride?: NativeGoogleAuthPluginContract | null;
}): Promise<NativeGoogleAuthResult> {
  const clientId = options.serverClientId?.trim() ?? '';
  if (!isValidGoogleOAuthClientId(clientId)) {
    return {
      ok: false,
      code: 'AUTH_INVALID_CLIENT_ID',
      message: 'Google OAuth client ID is missing or invalid in firebase-applet-config.json.',
    };
  }

  const plugin = resolveNativeGoogleAuthPlugin(options.pluginOverride);
  if (!plugin || typeof plugin.signIn !== 'function') {
    return {
      ok: false,
      code: 'BRIDGE_UNAVAILABLE',
      message:
        'Native Android Google Sign-In bridge (ReaGoogleAuth) is unavailable in this build. Rebuild the Android APK with ReaGoogleAuthPlugin and register SHA-1/SHA-256 in Firebase Console.',
    };
  }

  try {
    const response = await plugin.signIn({
      serverClientId: clientId,
      filterByAuthorizedAccounts: Boolean(options.filterByAuthorizedAccounts),
    });
    if (!isValidGoogleIdTokenShape(response?.idToken)) {
      return {
        ok: false,
        code: 'AUTH_CREDENTIAL_INVALID',
        message: 'Native Google Sign-In returned an invalid or empty ID token.',
      };
    }
    return {
      ok: true,
      idToken: response.idToken.trim(),
      email: typeof response.email === 'string' && response.email.trim() ? response.email.trim() : null,
      displayName:
        typeof response.displayName === 'string' && response.displayName.trim()
          ? response.displayName.trim()
          : null,
      photoUrl:
        typeof response.photoUrl === 'string' && response.photoUrl.trim()
          ? response.photoUrl.trim()
          : null,
    };
  } catch (err) {
    const mapped = mapNativeGoogleAuthError(err);
    return { ok: false, code: mapped.code, message: mapped.message };
  }
}

export async function clearNativeGoogleAuthSession(
  pluginOverride?: NativeGoogleAuthPluginContract | null,
): Promise<boolean> {
  const plugin = resolveNativeGoogleAuthPlugin(pluginOverride);
  if (!plugin || typeof plugin.signOut !== 'function') return false;
  try {
    const res = await plugin.signOut();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

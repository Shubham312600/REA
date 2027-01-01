import { getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserPopupRedirectResolver,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  clearNativeGoogleAuthSession,
  requestNativeGoogleIdToken,
  type NativeGoogleAuthPluginContract,
} from './nativeGoogleAuth';

const app = getApps().length > 0 ? getApps()[0]! : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/**
 * On-demand connectivity check against the authenticated user's own profile doc.
 * Intentionally does not run automatically on module load against a denied path.
 */
export async function testConnection(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const currentUser = auth.currentUser;
  if (!currentUser) return false;
  try {
    await getDocFromServer(doc(db, 'users', currentUser.uid));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return false;
  }
}

export function isCapacitorAndroidOrigin(originOverride?: string, isDevOverride?: boolean): boolean {
  const origin =
    originOverride ?? (typeof window !== 'undefined' ? window.location.origin : '');
  if (!origin) return false;
  const meta = import.meta as unknown as { env?: { DEV?: boolean } };
  const isDev = isDevOverride ?? Boolean(meta.env?.DEV);
  return (
    origin === 'https://localhost' ||
    (origin === 'http://localhost' && !isDev) ||
    origin === 'capacitor://localhost'
  );
}

export interface GoogleSignInDependencies {
  isAndroidOrigin?: boolean;
  serverClientId?: string;
  nativePlugin?: NativeGoogleAuthPluginContract | null;
  exchangeCredential?: (idToken: string) => Promise<User>;
  webPopupSignIn?: () => Promise<User>;
}

export function formatFirebaseAuthError(err: unknown, hostnameOverride?: string): string {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed before completing. You can still run the AI team right away without signing in.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google sign-in popup. Allow popups for this site — or start AI runs directly without signing in.';
    case 'auth/unauthorized-domain': {
      const host =
        hostnameOverride ??
        (typeof window !== 'undefined' && window.location?.hostname ? window.location.hostname : '');
      const domainHint = host ? ` (${host})` : '';
      return `This app URL${domainHint} is not yet in Firebase Authorized Domains. Add it in Firebase Console → Authentication → Settings → Authorized domains. You can still run AI tasks now without signing in.`;
    }
    case 'auth/operation-not-supported-in-this-environment':
      return 'Google sign-in popup is not supported inside this embedded browser view. Open the app in a regular tab to sign in, or run AI tasks directly now.';
    case 'auth/operation-not-allowed':
      return 'Google Sign-In is disabled in Firebase Console → Authentication → Sign-in method.';
    case 'auth/network-request-failed':
      return 'Network error while reaching Google Sign-In. Check your connection and try again.';
    default: {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      if (/invalid/i.test(msg)) {
        return 'Google sign-in could not complete in this mobile/embedded view. Open the app in a regular tab and make sure this domain is authorized in Firebase — or start AI runs directly right now without signing in.';
      }
      return msg;
    }
  }
}

export function subscribeAuthState(listener: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, listener);
}

export async function completePendingRedirectSignIn(): Promise<User | null> {
  if (isCapacitorAndroidOrigin()) return null;
  try {
    const result = await getRedirectResult(auth, browserPopupRedirectResolver);
    return result?.user ?? null;
  } catch {
    return null;
  }
}

export async function signInWithGoogleWithDeps(deps: GoogleSignInDependencies = {}): Promise<User> {
  const isAndroid = deps.isAndroidOrigin ?? isCapacitorAndroidOrigin();
  if (isAndroid) {
    const serverClientId = deps.serverClientId ?? firebaseConfig.oAuthClientId ?? '';
    const nativeRes = await requestNativeGoogleIdToken({
      serverClientId,
      pluginOverride: deps.nativePlugin,
    });
    if (!nativeRes.ok) {
      throw new Error(nativeRes.message);
    }
    try {
      if (deps.exchangeCredential) {
        return await deps.exchangeCredential(nativeRes.idToken);
      }
      const credential = GoogleAuthProvider.credential(nativeRes.idToken);
      const userCredential = await signInWithCredential(auth, credential);
      return userCredential.user;
    } catch (err) {
      throw new Error(formatFirebaseAuthError(err));
    }
  }
  try {
    if (deps.webPopupSignIn) {
      return await deps.webPopupSignIn();
    }
    const result = await signInWithPopup(auth, googleAuthProvider, browserPopupRedirectResolver);
    return result.user;
  } catch (err) {
    throw new Error(formatFirebaseAuthError(err));
  }
}

export async function signInWithGoogle(): Promise<User> {
  return signInWithGoogleWithDeps();
}

export async function logOut(): Promise<void> {
  if (isCapacitorAndroidOrigin()) {
    await clearNativeGoogleAuthSession();
  }
  await signOut(auth);
}

export async function getFirebaseIdTokenOrNull(forceRefresh = false): Promise<string | null> {
  const currentUser = auth.currentUser;
  if (!currentUser) return null;
  try {
    return await currentUser.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

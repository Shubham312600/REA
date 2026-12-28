import { getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserPopupRedirectResolver,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length > 0 ? getApps()[0]! : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export function formatFirebaseAuthError(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed before completing. You can still run the AI team right away without signing in.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google sign-in popup. Allow popups for this site — or start AI runs directly without signing in.';
    case 'auth/unauthorized-domain':
      return 'This app URL is not yet in Firebase Authorized Domains. Add it in Firebase Console → Authentication → Settings → Authorized domains. You can still run AI tasks now without signing in.';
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
  try {
    const result = await getRedirectResult(auth, browserPopupRedirectResolver);
    return result?.user ?? null;
  } catch {
    return null;
  }
}

export async function signInWithGoogle(): Promise<User> {
  try {
    const result = await signInWithPopup(auth, googleAuthProvider, browserPopupRedirectResolver);
    return result.user;
  } catch (err) {
    throw new Error(formatFirebaseAuthError(err));
  }
}

export async function logOut(): Promise<void> {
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

import {
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import { auth, firebasePersistenceReady } from './firebase';

const SUPER_ADMIN_GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];

let cachedGoogleAccessToken: string | null = null;

export async function signInSuperAdminWithGoogle(): Promise<{
  accessToken: string | null;
  idToken: string;
  email: string;
  displayName: string;
}> {
  await firebasePersistenceReady;
  const provider = new GoogleAuthProvider();
  SUPER_ADMIN_GOOGLE_SCOPES.forEach((scope) => provider.addScope(scope));
  provider.setCustomParameters({ prompt: 'select_account' });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken ?? null;
  const idToken = await result.user.getIdToken(true);

  if (!idToken && !accessToken) {
    throw new Error('Google Sign-In did not return a verification token. Please try again.');
  }

  cachedGoogleAccessToken = accessToken;

  return {
    accessToken,
    idToken,
    email: result.user.email ?? '',
    displayName: result.user.displayName ?? 'Super Admin',
  };
}

export function getCachedGoogleAccessToken(): string | null {
  return cachedGoogleAccessToken;
}

export async function signOutGoogle(): Promise<void> {
  cachedGoogleAccessToken = null;
  try {
    await signOut(auth);
  } catch {
    // Ignore if user signed in with email/password rather than Google
  }
}

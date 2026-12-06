import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
const auth = getAuth(app);

const SUPER_ADMIN_GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];

let cachedGoogleAccessToken: string | null = null;

export async function signInSuperAdminWithGoogle(): Promise<{
  accessToken: string;
  email: string;
  displayName: string;
}> {
  const provider = new GoogleAuthProvider();
  SUPER_ADMIN_GOOGLE_SCOPES.forEach((scope) => provider.addScope(scope));
  provider.setCustomParameters({ prompt: 'select_account' });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken ?? null;

  if (!accessToken) {
    throw new Error('Google Sign-In did not return an access token. Please try again.');
  }

  cachedGoogleAccessToken = accessToken;

  return {
    accessToken,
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

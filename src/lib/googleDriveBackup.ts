import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import { auth } from './firebase';

/**
 * Combined Workspace OAuth scopes (preserving existing userinfo scopes + least-privilege drive.file).
 * `drive.file` accesses ONLY the specific folder and backup files created by this app in the NGO Admin's Drive.
 */
export const GOOGLE_DRIVE_BACKUP_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/drive.file',
] as const;

export interface DriveFolderInfo {
  id: string;
  name: string;
  webViewLink?: string;
}

export interface DriveBackupFileItem {
  id: string;
  name: string;
  modifiedTime: string;
  size?: string;
  webViewLink?: string;
}

// Strict in-memory token cache (NEVER persisted in localStorage or sessionStorage)
let isSigningInForDrive = false;
let cachedDriveAccessToken: string | null = null;
let cachedDriveUserEmail: string | null = null;

export function initDriveAuthListener(
  onAuthActive?: (user: User, token: string) => void,
  onAuthNeeded?: () => void
): () => void {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user && cachedDriveAccessToken) {
      cachedDriveUserEmail = user.email ?? cachedDriveUserEmail;
      onAuthActive?.(user, cachedDriveAccessToken);
    } else if (!isSigningInForDrive) {
      cachedDriveAccessToken = null;
      cachedDriveUserEmail = null;
      onAuthNeeded?.();
    }
  });
}

export function getDriveAccessToken(): string | null {
  return cachedDriveAccessToken;
}

export function getConnectedDriveEmail(): string | null {
  return cachedDriveUserEmail;
}

export function clearDriveTokenCache(): void {
  cachedDriveAccessToken = null;
  cachedDriveUserEmail = null;
}

/**
 * Triggers Google Sign-In popup requesting `drive.file` permission for the NGO Admin's Google Drive.
 * Must be called directly from a user click interaction.
 */
export async function connectNgoGoogleDrive(
  loginHintEmail?: string | null
): Promise<{ user: User; accessToken: string; email: string }> {
  const provider = new GoogleAuthProvider();
  GOOGLE_DRIVE_BACKUP_SCOPES.forEach((scope) => provider.addScope(scope));
  const customParams: Record<string, string> = { prompt: 'select_account' };
  if (loginHintEmail && loginHintEmail.includes('@')) {
    customParams.login_hint = loginHintEmail.trim();
  }
  provider.setCustomParameters(customParams);

  try {
    isSigningInForDrive = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Google Drive access permission was not returned. Please sign in again and allow Google Drive access.'
      );
    }
    cachedDriveAccessToken = credential.accessToken;
    cachedDriveUserEmail = result.user.email ?? '';
    return {
      user: result.user,
      accessToken: cachedDriveAccessToken,
      email: cachedDriveUserEmail,
    };
  } finally {
    isSigningInForDrive = false;
  }
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function driveJsonFetch<T>(url: string, accessToken: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    cachedDriveAccessToken = null;
    throw new Error('Google Drive session expired. Please sign in with Google again.');
  }
  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(errBody?.error?.message || `Google Drive API error (${res.status})`);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

/**
 * Automatically finds or creates the NGO's dedicated backup folder in the signed-in Google Drive.
 */
export async function ensureNgoDriveFolder(
  accessToken: string,
  folderName: string,
  preferredFolderId?: string | null
): Promise<DriveFolderInfo> {
  const cleanName = folderName.trim().slice(0, 100) || 'ImpactMIS NGO Backup';

  // 1. Verify preferred folder ID if we already have one saved
  if (preferredFolderId) {
    try {
      const existing = await driveJsonFetch<{
        id: string;
        name: string;
        trashed?: boolean;
        webViewLink?: string;
      }>(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          preferredFolderId
        )}?fields=id,name,trashed,webViewLink`,
        accessToken
      );
      if (existing?.id && !existing.trashed) {
        return { id: existing.id, name: existing.name, webViewLink: existing.webViewLink };
      }
    } catch {
      // Folder may have been deleted or belong to a different account; search/create below
    }
  }

  // 2. Search for an existing non-trashed folder created by this app with the same name
  const q = `mimeType='application/vnd.google-apps.folder' and name='${escapeDriveQueryValue(
    cleanName
  )}' and trashed=false`;
  const searchRes = await driveJsonFetch<{ files?: DriveFolderInfo[] }>(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      q
    )}&fields=files(id,name,webViewLink)&pageSize=5`,
    accessToken
  );

  if (searchRes.files && searchRes.files.length > 0) {
    return searchRes.files[0];
  }

  // 3. Automatically create the folder in the NGO Admin's Google Drive
  const created = await driveJsonFetch<DriveFolderInfo>(
    `https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink`,
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: cleanName,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    }
  );
  return created;
}

/**
 * Lists backup JSON files inside the NGO's Google Drive folder (newest first).
 */
export async function listDriveBackups(
  accessToken: string,
  folderId: string
): Promise<DriveBackupFileItem[]> {
  const q = `'${escapeDriveQueryValue(folderId)}' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder'`;
  const res = await driveJsonFetch<{ files?: DriveBackupFileItem[] }>(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      q
    )}&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime,size,webViewLink)&pageSize=25`,
    accessToken
  );
  return res.files ?? [];
}

/**
 * Uploads or updates a JSON backup file inside the NGO's Google Drive folder via multipart upload.
 */
export async function uploadJsonBackupToDrive(
  accessToken: string,
  folderId: string,
  fileName: string,
  payload: unknown,
  overwriteFileId?: string | null
): Promise<DriveBackupFileItem> {
  const boundary = `impactmis_drive_boundary_${Date.now()}`;
  const metadata = overwriteFileId
    ? { name: fileName, mimeType: 'application/json' }
    : { name: fileName, mimeType: 'application/json', parents: [folderId] };

  const jsonContent = JSON.stringify(payload, null, 2);
  const multipartBody = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json',
    '',
    jsonContent,
    `--${boundary}--`,
    '',
  ].join('\r\n');

  const url = overwriteFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
        overwriteFileId
      )}?uploadType=multipart&fields=id,name,modifiedTime,size,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size,webViewLink`;

  return driveJsonFetch<DriveBackupFileItem>(url, accessToken, {
    method: overwriteFileId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });
}

/**
 * Downloads and parses a JSON backup file from Google Drive.
 */
export async function downloadDriveBackupJson(
  accessToken: string,
  fileId: string
): Promise<Record<string, unknown>> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (res.status === 401) {
    cachedDriveAccessToken = null;
    throw new Error('Google Drive session expired. Please sign in with Google again.');
  }
  if (!res.ok) {
    throw new Error(`Unable to download backup file from Google Drive (${res.status})`);
  }
  return (await res.json()) as Record<string, unknown>;
}

/**
 * Deletes an app-created backup file from Google Drive (must ONLY be invoked after explicit user confirmation).
 */
export async function deleteDriveBackupFile(
  accessToken: string,
  fileId: string
): Promise<void> {
  await driveJsonFetch<void>(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    accessToken,
    { method: 'DELETE' }
  );
}

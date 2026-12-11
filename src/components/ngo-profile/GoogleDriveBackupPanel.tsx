import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  Download,
  ExternalLink,
  FolderCheck,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  clearDriveTokenCache,
  connectNgoGoogleDrive,
  deleteDriveBackupFile,
  downloadDriveBackupJson,
  ensureNgoDriveFolder,
  getConnectedDriveEmail,
  getDriveAccessToken,
  initDriveAuthListener,
  listDriveBackups,
  uploadJsonBackupToDrive,
  type DriveBackupFileItem,
} from '../../lib/googleDriveBackup';
import {
  clearAllUserDataExplicitly,
  getActiveDataOwnerId,
  listPersistentRecordsForOwner,
} from '../../lib/persistentDataStore';

interface StorageSettings {
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  adminEmail: string;
  storageMode: 'GOOGLE_DRIVE_ONLY' | 'CLOUD_SYNC';
  driveEmail: string | null;
  driveFolderId: string | null;
  driveFolderName: string;
  driveAutoBackup: boolean;
  lastDriveBackupAt: string | null;
}

interface OrgBackupExportResponse {
  ok: boolean;
  backup: {
    format: string;
    exportedAt: string;
    organizationId: string;
    organizationName: string;
    organizationSlug: string;
    totalRows: number;
    tableCounts: Record<string, number>;
    chunks: unknown[];
  };
}

type PendingConfirmation =
  | {
      kind: 'OVERWRITE_DRIVE_BACKUP';
      fileName: string;
      existingFileId: string | null;
      folderName: string;
    }
  | {
      kind: 'RESTORE_DRIVE_BACKUP';
      file: DriveBackupFileItem;
    }
  | {
      kind: 'DELETE_DRIVE_BACKUP';
      file: DriveBackupFileItem;
    }
  | {
      kind: 'RESTORE_LOCAL_BACKUP';
      fileName: string;
      backupPayload: Record<string, unknown>;
      totalRows: number;
    }
  | {
      kind: 'CLEAR_LOCAL_CACHE';
      recordCount: number;
    };

function formatBytes(size?: string): string {
  const n = Number(size ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Not backed up yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const GoogleDriveBackupPanel: React.FC = () => {
  const localRestoreInputRef = useRef<HTMLInputElement | null>(null);
  const [settings, setSettings] = useState<StorageSettings | null>(null);
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  const [driveConnected, setDriveConnected] = useState<boolean>(() => Boolean(getDriveAccessToken()));
  const [driveEmailInSession, setDriveEmailInSession] = useState<string | null>(() =>
    getConnectedDriveEmail()
  );
  const [connectingDrive, setConnectingDrive] = useState(false);
  const [folderWebLink, setFolderWebLink] = useState<string | null>(null);

  const [driveFiles, setDriveFiles] = useState<DriveBackupFileItem[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [workingAction, setWorkingAction] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
  const [localCacheCount, setLocalCacheCount] = useState<number>(0);

  const refreshLocalCacheCount = useCallback(async () => {
    const records = await listPersistentRecordsForOwner(getActiveDataOwnerId());
    setLocalCacheCount(records.length);
  }, []);

  const loadSettings = useCallback(async () => {
    setLoadingSettings(true);
    try {
      const res = await apiFetch<{ settings: StorageSettings }>('/api/org-backup/storage-settings');
      setSettings(res.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load storage & backup settings.');
    } finally {
      setLoadingSettings(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
    void refreshLocalCacheCount();
    const unsub = initDriveAuthListener(
      (u, _token) => {
        setDriveConnected(true);
        setDriveEmailInSession(u.email ?? null);
      },
      () => {
        setDriveConnected(false);
        setDriveEmailInSession(null);
      }
    );
    return unsub;
  }, [loadSettings, refreshLocalCacheCount]);

  const refreshDriveFileList = useCallback(async (folderId: string) => {
    const token = getDriveAccessToken();
    if (!token || !folderId) return;
    setLoadingFiles(true);
    try {
      const files = await listDriveBackups(token, folderId);
      setDriveFiles(files);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load backup files from Google Drive.');
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    if (driveConnected && settings?.driveFolderId) {
      void refreshDriveFileList(settings.driveFolderId);
    }
  }, [driveConnected, settings?.driveFolderId, refreshDriveFileList]);

  async function saveStorageSettingsPatch(patch: Partial<StorageSettings>, successText?: string) {
    setSavingSettings(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; settings: Partial<StorageSettings> }>(
        '/api/org-backup/storage-settings',
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      );
      setSettings((prev) => (prev ? { ...prev, ...res.settings } : prev));
      if (successText) setNotice(successText);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save storage settings.');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleConnectGoogleDrive() {
    if (!settings) return;
    setConnectingDrive(true);
    setError(null);
    setNotice(null);
    try {
      const { accessToken, email } = await connectNgoGoogleDrive(
        settings.driveEmail || settings.adminEmail
      );
      setDriveConnected(true);
      setDriveEmailInSession(email);

      // Automatically create (or locate) the dedicated NGO folder in the NGO Admin's Google Drive
      const folder = await ensureNgoDriveFolder(
        accessToken,
        settings.driveFolderName || `ImpactMIS Backup — ${settings.organizationName}`,
        settings.driveFolderId
      );
      setFolderWebLink(folder.webViewLink ?? null);

      await saveStorageSettingsPatch(
        {
          driveEmail: email,
          driveFolderId: folder.id,
          driveFolderName: folder.name,
        },
        `Connected Google Drive (${email}) and prepared folder "${folder.name}".`
      );
      await refreshDriveFileList(folder.id);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not connect Google Drive. Please try signing in again.'
      );
    } finally {
      setConnectingDrive(false);
    }
  }

  function handleDisconnectSession() {
    clearDriveTokenCache();
    setDriveConnected(false);
    setDriveEmailInSession(null);
    setDriveFiles([]);
    setNotice('Disconnected active Google Drive session from this browser tab.');
  }

  function requestDriveBackup(mode: 'NEW_SNAPSHOT' | 'OVERWRITE_LATEST') {
    if (!settings) return;
    setError(null);
    const slug = settings.organizationSlug || 'ngo';
    if (mode === 'OVERWRITE_LATEST') {
      const latestName = `impactmis-${slug}-latest-backup.json`;
      const existing = driveFiles.find((f) => f.name === latestName);
      setPendingConfirm({
        kind: 'OVERWRITE_DRIVE_BACKUP',
        fileName: latestName,
        existingFileId: existing?.id ?? null,
        folderName: settings.driveFolderName,
      });
      return;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
    const snapshotName = `impactmis-${slug}-backup-${stamp}.json`;
    void executeDriveBackup(snapshotName, null);
  }

  async function executeDriveBackup(fileName: string, overwriteFileId: string | null) {
    if (!settings) return;
    const token = getDriveAccessToken();
    if (!token) {
      setError('Please sign in with Google first to save your NGO backup to Google Drive.');
      return;
    }

    setWorkingAction('backup');
    setError(null);
    setNotice(null);
    try {
      const folder = await ensureNgoDriveFolder(
        token,
        settings.driveFolderName,
        settings.driveFolderId
      );
      setFolderWebLink(folder.webViewLink ?? null);

      const exportRes = await apiFetch<OrgBackupExportResponse>('/api/org-backup/export');
      const uploaded = await uploadJsonBackupToDrive(
        token,
        folder.id,
        fileName,
        exportRes.backup,
        overwriteFileId
      );

      const nowIso = new Date().toISOString();
      await saveStorageSettingsPatch({
        driveFolderId: folder.id,
        driveFolderName: folder.name,
        driveEmail: driveEmailInSession || settings.driveEmail,
        lastDriveBackupAt: nowIso,
      });

      await refreshDriveFileList(folder.id);
      setNotice(
        `Saved ${exportRes.backup.totalRows} NGO records into Google Drive folder "${folder.name}" as ${uploaded.name}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive backup failed.');
    } finally {
      setWorkingAction(null);
    }
  }

  async function executeDriveRestore(file: DriveBackupFileItem) {
    const token = getDriveAccessToken();
    if (!token) {
      setError('Please sign in with Google first to restore from Google Drive.');
      return;
    }

    setWorkingAction('restore');
    setError(null);
    setNotice(null);
    try {
      const payload = await downloadDriveBackupJson(token, file.id);
      const res = await apiFetch<{
        ok: boolean;
        restoredRows: number;
        tablesRestored: string[];
      }>('/api/org-backup/restore', {
        method: 'POST',
        body: JSON.stringify({ backup: payload }),
      });
      setNotice(
        `Restored ${res.restoredRows} record(s) from "${file.name}" into your NGO workspace.`
      );
      window.dispatchEvent(new Event('impactmis:submissions-updated'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restore backup from Google Drive.');
    } finally {
      setWorkingAction(null);
    }
  }

  async function executeDriveDelete(file: DriveBackupFileItem) {
    const token = getDriveAccessToken();
    if (!token || !settings?.driveFolderId) {
      setError('Please sign in with Google first.');
      return;
    }

    setWorkingAction('delete');
    setError(null);
    setNotice(null);
    try {
      await deleteDriveBackupFile(token, file.id);
      setDriveFiles((prev) => prev.filter((f) => f.id !== file.id));
      setNotice(`Deleted backup file "${file.name}" from Google Drive.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete backup file.');
    } finally {
      setWorkingAction(null);
    }
  }

  async function handleDownloadLocalBackup() {
    setWorkingAction('local-download');
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<OrgBackupExportResponse>('/api/org-backup/export');
      const slug = res.backup.organizationSlug || 'ngo';
      const dateStr = new Date().toISOString().slice(0, 10);
      const blob = new Blob([JSON.stringify(res.backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `impactmis-${slug}-backup-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(`Downloaded complete NGO backup (${res.backup.totalRows} records) to your device.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download local backup.');
    } finally {
      setWorkingAction(null);
    }
  }

  async function handleLocalRestoreFileSelected(file: File | null) {
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (!Array.isArray(parsed.chunks) || parsed.chunks.length === 0) {
        throw new Error('Selected file is not a valid ImpactMIS NGO backup JSON file.');
      }
      setPendingConfirm({
        kind: 'RESTORE_LOCAL_BACKUP',
        fileName: file.name,
        backupPayload: parsed,
        totalRows: Number(parsed.totalRows ?? 0),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read selected backup file.');
    }
  }

  async function executeLocalRestore(payload: Record<string, unknown>, fileName: string) {
    setWorkingAction('restore');
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: boolean; restoredRows: number }>('/api/org-backup/restore', {
        method: 'POST',
        body: JSON.stringify({ backup: payload }),
      });
      setNotice(`Restored ${res.restoredRows} record(s) from local file "${fileName}".`);
      window.dispatchEvent(new Event('impactmis:submissions-updated'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Local backup restore failed.');
    } finally {
      setWorkingAction(null);
    }
  }

  async function handleConfirmPendingAction() {
    if (!pendingConfirm) return;
    const action = pendingConfirm;
    setPendingConfirm(null);
    if (action.kind === 'OVERWRITE_DRIVE_BACKUP') {
      await executeDriveBackup(action.fileName, action.existingFileId);
    } else if (action.kind === 'RESTORE_DRIVE_BACKUP') {
      await executeDriveRestore(action.file);
    } else if (action.kind === 'DELETE_DRIVE_BACKUP') {
      await executeDriveDelete(action.file);
    } else if (action.kind === 'RESTORE_LOCAL_BACKUP') {
      await executeLocalRestore(action.backupPayload, action.fileName);
    } else if (action.kind === 'CLEAR_LOCAL_CACHE') {
      const removed = await clearAllUserDataExplicitly(getActiveDataOwnerId());
      await refreshLocalCacheCount();
      setNotice(
        `Cleared ${removed} locally cached browser record(s). Your server and Google Drive data remain untouched.`
      );
    }
  }

  if (loadingSettings) {
    return (
      <div className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm text-sm text-slate-500">
        Loading Google Drive storage &amp; backup settings...
      </div>
    );
  }

  if (!settings) return null;

  const isPrivateDriveOnly = settings.storageMode === 'GOOGLE_DRIVE_ONLY';

  return (
    <section
      aria-labelledby="ngo-drive-storage-heading"
      className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-sm space-y-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-emerald-100 pb-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-800">
            <HardDrive className="h-5 w-5" />
          </div>
          <div>
            <h2 id="ngo-drive-storage-heading" className="text-base font-bold text-emerald-950">
              NGO Private Google Drive Storage &amp; Backup Settings
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Save all NGO records into an automatically created folder inside the NGO Admin&apos;s own Google Drive so your data stays private and is not collected on central Firebase or Cloud servers.
            </p>
          </div>
        </div>
        <div
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold ${
            isPrivateDriveOnly
              ? 'bg-emerald-100 text-emerald-900 border border-emerald-200'
              : 'bg-amber-50 text-amber-900 border border-amber-200'
          }`}
        >
          {isPrivateDriveOnly ? (
            <>
              <CloudOff className="h-3.5 w-3.5 text-emerald-700" />
              Private Drive Only (Firebase / Cloud Sync OFF)
            </>
          ) : (
            <>
              <ShieldCheck className="h-3.5 w-3.5 text-amber-700" />
              Central Cloud Sync Enabled
            </>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-900"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-700" />
          <span>{notice}</span>
        </div>
      )}

      {/* Privacy Mode Toggle */}
      <div className="rounded-xl border border-emerald-100 bg-emerald-50/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <label htmlFor="private-drive-mode-toggle" className="text-sm font-bold text-emerald-950 block">
            Keep NGO Data Strictly in NGO Admin&apos;s Google Drive (Skip Firebase &amp; Cloud Sync)
          </label>
          <p className="text-xs text-slate-600">
            When enabled, this NGO&apos;s projects, grants, finance vouchers, staff, and field submissions are excluded from central Firebase Firestore and Cloud SQL exports.
          </p>
        </div>
        <button
          id="private-drive-mode-toggle"
          type="button"
          role="switch"
          aria-checked={isPrivateDriveOnly}
          disabled={savingSettings}
          onClick={() =>
            void saveStorageSettingsPatch(
              {
                storageMode: isPrivateDriveOnly ? 'CLOUD_SYNC' : 'GOOGLE_DRIVE_ONLY',
              },
              isPrivateDriveOnly
                ? 'Central Cloud Sync turned ON for this NGO workspace.'
                : 'Private Google Drive Only mode enabled. NGO data will NOT be uploaded to Firebase or Cloud SQL.'
            )
          }
          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
            isPrivateDriveOnly ? 'bg-emerald-700' : 'bg-slate-300'
          }`}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
              isPrivateDriveOnly ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {/* Auto-created Drive Folder Configuration & Connection */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Left: Folder Name & Account Connection */}
        <div className="rounded-xl border border-slate-200 p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold uppercase tracking-wide text-emerald-900">
              1. NGO Admin Google Drive Account &amp; Auto-Folder
            </div>
            {driveConnected && (
              <span className="text-[11px] font-bold text-emerald-700">Connected</span>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="drive-folder-name" className="text-xs font-semibold text-slate-700">
              Auto-Created Google Drive Folder Name
            </label>
            <div className="flex gap-2">
              <input
                id="drive-folder-name"
                type="text"
                value={settings.driveFolderName}
                onChange={(e) =>
                  setSettings((prev) =>
                    prev ? { ...prev, driveFolderName: e.target.value } : prev
                  )
                }
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                placeholder="ImpactMIS Backup — Your NGO Name"
              />
              <button
                type="button"
                disabled={savingSettings}
                onClick={() =>
                  void saveStorageSettingsPatch(
                    { driveFolderName: settings.driveFolderName },
                    'Google Drive folder name updated.'
                  )
                }
                className="rounded-lg border border-emerald-700 bg-white px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50 cursor-pointer"
              >
                Save Name
              </button>
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">NGO Login Email:</span>
              <span className="font-mono font-semibold text-slate-800">{settings.adminEmail}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Linked Drive Email:</span>
              <span className="font-mono font-semibold text-emerald-800">
                {driveEmailInSession || settings.driveEmail || 'Not linked yet'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Last Drive Backup:</span>
              <span className="font-semibold text-slate-700">
                {formatTimestamp(settings.lastDriveBackupAt)}
              </span>
            </div>
          </div>

          {!driveConnected ? (
            <div className="space-y-2 pt-1">
              {/* Official-style Sign in with Google button */}
              <button
                type="button"
                disabled={connectingDrive}
                onClick={() => void handleConnectGoogleDrive()}
                className="inline-flex w-full items-center justify-center gap-3 rounded-lg border border-[#747775] bg-white px-4 py-2.5 text-sm font-medium text-[#1f1f1f] shadow-xs hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer"
              >
                {connectingDrive ? (
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-700" />
                ) : (
                  <svg
                    version="1.1"
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 48 48"
                    className="h-5 w-5 shrink-0"
                    aria-hidden="true"
                  >
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    />
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    />
                  </svg>
                )}
                <span>{connectingDrive ? 'Connecting Google Drive...' : 'Sign in with Google'}</span>
              </button>
              <p className="text-[11px] text-slate-500">
                Sign in with your NGO Admin Gmail/Workspace account to automatically create your dedicated backup folder in Google Drive.
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={workingAction !== null}
                onClick={() => requestDriveBackup('NEW_SNAPSHOT')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
              >
                {workingAction === 'backup' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                Backup Now to Google Drive
              </button>
              <button
                type="button"
                disabled={workingAction !== null}
                onClick={() => requestDriveBackup('OVERWRITE_LATEST')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-700 bg-white px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50 cursor-pointer"
              >
                <FolderCheck className="h-3.5 w-3.5" />
                Update Latest Backup
              </button>
              {folderWebLink && (
                <a
                  href={folderWebLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Open Folder
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
              <button
                type="button"
                onClick={handleDisconnectSession}
                className="rounded-xl border border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Disconnect Session
              </button>
            </div>
          )}
        </div>

        {/* Right: Backup Files in Google Drive + Local Backup/Restore */}
        <div className="rounded-xl border border-slate-200 p-4 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold uppercase tracking-wide text-emerald-900">
                2. Saved Google Drive Backups ({driveFiles.length})
              </div>
              {driveConnected && settings.driveFolderId && (
                <button
                  type="button"
                  disabled={loadingFiles}
                  onClick={() => void refreshDriveFileList(settings.driveFolderId!)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingFiles ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              )}
            </div>

            {!driveConnected ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-600">
                Sign in with Google on the left to view, restore, or manage backup snapshots saved inside{' '}
                <strong>{settings.driveFolderName}</strong>.
              </div>
            ) : loadingFiles ? (
              <div className="flex items-center gap-2 text-xs text-slate-500 py-3">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-700" />
                Loading backups from Google Drive...
              </div>
            ) : driveFiles.length === 0 ? (
              <div className="rounded-lg border border-dashed border-emerald-200 bg-emerald-50/30 p-4 text-xs text-emerald-900">
                Your folder <strong>{settings.driveFolderName}</strong> is ready in Google Drive. Click{' '}
                <strong>Backup Now to Google Drive</strong> to save your first backup.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 max-h-48 overflow-y-auto">
                {driveFiles.map((file) => (
                  <div
                    key={file.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 truncate">{file.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {formatTimestamp(file.modifiedTime)} · {formatBytes(file.size)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={workingAction !== null}
                        aria-label={`Restore backup ${file.name}`}
                        onClick={() =>
                          setPendingConfirm({ kind: 'RESTORE_DRIVE_BACKUP', file })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Restore
                      </button>
                      <button
                        type="button"
                        disabled={workingAction !== null}
                        aria-label={`Delete backup ${file.name}`}
                        onClick={() =>
                          setPendingConfirm({ kind: 'DELETE_DRIVE_BACKUP', file })
                        }
                        className="inline-flex items-center justify-center rounded-lg border border-red-200 bg-white p-1.5 text-red-600 hover:bg-red-50 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Local Device Backup & Restore Fallback */}
          <div className="border-t border-slate-100 pt-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-slate-500">
              Offline / Device Copy:
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={localRestoreInputRef}
                type="file"
                accept="application/json,.json"
                aria-label="Restore NGO Backup JSON File"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  void handleLocalRestoreFileSelected(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={workingAction !== null}
                onClick={() => void handleDownloadLocalBackup()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                {workingAction === 'local-download' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                Download Backup (.json)
              </button>
              <button
                type="button"
                disabled={workingAction !== null}
                onClick={() => localRestoreInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Restore Local (.json)
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Persistent Local Vault (IndexedDB) — Explicit Delete Only */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="text-xs font-bold text-slate-900">
            Persistent Local Browser Vault (IndexedDB): {localCacheCount} cached dataset(s)
          </div>
          <p className="text-[11px] text-slate-600">
            Your data stays visible on this browser even if your session expires or you sign out. It is only cleared if you explicitly delete it below.
          </p>
        </div>
        <button
          type="button"
          disabled={localCacheCount === 0}
          onClick={() =>
            setPendingConfirm({ kind: 'CLEAR_LOCAL_CACHE', recordCount: localCacheCount })
          }
          className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-40 cursor-pointer"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Delete My Data (Clear Local Cache)
        </button>
      </div>

      {/* Explicit Confirmation Modal for Overwrite / Restore / Delete */}
      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="drive-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/55 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-2xl border border-emerald-200 bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  pendingConfirm.kind === 'DELETE_DRIVE_BACKUP' ||
                  pendingConfirm.kind === 'CLEAR_LOCAL_CACHE'
                    ? 'bg-red-100 text-red-700'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h3 id="drive-confirm-title" className="text-base font-bold text-slate-900">
                  {pendingConfirm.kind === 'OVERWRITE_DRIVE_BACKUP'
                    ? pendingConfirm.existingFileId
                      ? 'Overwrite Existing Google Drive Backup?'
                      : 'Save Latest Backup to Google Drive?'
                    : pendingConfirm.kind === 'RESTORE_DRIVE_BACKUP'
                    ? 'Restore Backup from Google Drive?'
                    : pendingConfirm.kind === 'DELETE_DRIVE_BACKUP'
                    ? 'Delete Backup from Google Drive?'
                    : pendingConfirm.kind === 'CLEAR_LOCAL_CACHE'
                    ? 'Clear Local Browser Data Cache?'
                    : 'Restore Backup from Local File?'}
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {pendingConfirm.kind === 'OVERWRITE_DRIVE_BACKUP' &&
                    (pendingConfirm.existingFileId
                      ? `This will replace the contents of "${pendingConfirm.fileName}" inside Google Drive folder "${pendingConfirm.folderName}" with your latest NGO records.`
                      : `This will create "${pendingConfirm.fileName}" inside Google Drive folder "${pendingConfirm.folderName}" with your NGO records.`)}
                  {pendingConfirm.kind === 'RESTORE_DRIVE_BACKUP' &&
                    `This will restore NGO records from "${pendingConfirm.file.name}" (${formatTimestamp(
                      pendingConfirm.file.modifiedTime
                    )}) into your current workspace.`}
                  {pendingConfirm.kind === 'DELETE_DRIVE_BACKUP' &&
                    `Are you sure you want to permanently delete "${pendingConfirm.file.name}" from your Google Drive? This action cannot be undone.`}
                  {pendingConfirm.kind === 'RESTORE_LOCAL_BACKUP' &&
                    `This will restore ${pendingConfirm.totalRows || 'all'} NGO record(s) from "${pendingConfirm.fileName}" into your current workspace.`}
                  {pendingConfirm.kind === 'CLEAR_LOCAL_CACHE' &&
                    `This will remove ${pendingConfirm.recordCount} cached dataset(s) stored in this browser's IndexedDB vault. Your server records and Google Drive backups will NOT be affected.`}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmPendingAction()}
                className={`rounded-xl px-4 py-2 text-xs font-bold text-white cursor-pointer ${
                  pendingConfirm.kind === 'DELETE_DRIVE_BACKUP' ||
                  pendingConfirm.kind === 'CLEAR_LOCAL_CACHE'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-emerald-700 hover:bg-emerald-800'
                }`}
              >
                {pendingConfirm.kind === 'DELETE_DRIVE_BACKUP'
                  ? 'Delete File'
                  : pendingConfirm.kind === 'CLEAR_LOCAL_CACHE'
                  ? 'Clear Local Cache'
                  : pendingConfirm.kind === 'OVERWRITE_DRIVE_BACKUP'
                  ? 'Confirm & Save'
                  : 'Confirm Restore'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

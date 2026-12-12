import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowLeftCircle,
  CheckCircle2,
  CheckSquare,
  Eye,
  FolderKanban,
  LayoutDashboard,
  Loader2,
  LogIn,
  Menu,
  RefreshCw,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import {
  apiFetch,
  getAuthToken,
  registerSessionRecoveryHandler,
  registerUnauthorizedHandler,
  setAuthToken,
} from './lib/api';
import { signOutGoogle } from './lib/googleAuth';
import { clearDriveTokenCache } from './lib/googleDriveBackup';
import {
  clearLastProfileMetaOnly,
  countOperationalSnapshotRows,
  getActiveDataOwnerId,
  hasMissingCoreTablesOnServer,
  listPersistentRecordsForOwner,
  loadFullWorkspaceSnapshot,
  loadLastProfileMeta,
  saveFullWorkspaceSnapshot,
  saveLastProfileMeta,
  setActiveDataOwnerId,
  type StoredWorkspaceSnapshot,
} from './lib/persistentDataStore';
import { auth, authFetch, testConnection } from './lib/firebase';
import {
  isFirebaseReadyAndSignedIn,
  loadWorkspaceBackupChunksFromFirestore,
  saveWorkspaceBackupChunksToFirestore,
  type FirestoreWorkspaceBackupChunk,
} from './lib/firestoreService';
import { FINANCE_ROLES, LEADERSHIP_ROLES, type AuthUser } from './types/mis';
import { LoginView } from './components/auth/LoginView';
import { ReLoginModal } from './components/auth/ReLoginModal';
import { Sidebar, type AppRoute } from './components/layout/Sidebar';
import { OfflineIndicator } from './components/pwa/OfflineIndicator';
import { SuperAdminView } from './components/super-admin/SuperAdminView';
import { NgoProfileView } from './components/ngo-profile/NgoProfileView';
import { StaffView } from './components/staff/StaffView';
import { ProjectsView } from './components/projects/ProjectsView';
import { FormsView } from './components/forms/FormsView';
import { FieldCollectView } from './components/field/FieldCollectView';
import { ApprovalsView } from './components/approvals/ApprovalsView';
import { DashboardView } from './components/dashboard/DashboardView';
import { FinanceView } from './components/finance/FinanceView';
import { ReportsView } from './components/reports/ReportsView';

import { useOnlineStatus } from './hooks/useOnlineStatus';

function defaultRouteFor(user: AuthUser): AppRoute {
  if (user.role === 'SUPER_ADMIN') return 'super-admin';
  if (user.role === 'FIELD_STAFF' || user.role === 'VOLUNTEER') return 'field-collect';
  return 'dashboard';
}

function canAccessRoute(user: AuthUser, route: AppRoute): boolean {
  if (route === 'super-admin') return user.role === 'SUPER_ADMIN';
  if (user.role === 'SUPER_ADMIN') return false;
  if (route === 'finance') return FINANCE_ROLES.includes(user.role);
  if (route === 'forms') return LEADERSHIP_ROLES.includes(user.role);
  if (route === 'staff' || route === 'ngo-profile') return user.role === 'NGO_ADMIN';
  if (route === 'approvals') {
    return uHasApprovalRights(user);
  }
  return true;
}

function uHasApprovalRights(user: AuthUser): boolean {
  return user.isReportingOfficer || user.role === 'NGO_ADMIN' || user.role === 'DIRECTOR';
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [restoringSession, setRestoringSession] = useState<boolean>(true);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState<boolean>(false);
  const [reLoginModalOpen, setReLoginModalOpen] = useState<boolean>(false);
  const [dataSyncBanner, setDataSyncBanner] = useState<{
    kind: 'loading' | 'syncing' | 'restored';
    message: string;
  } | null>(null);
  const [adminBackup, setAdminBackup] = useState<{
    user: AuthUser;
    token: string | null;
    returnRoute: AppRoute;
  } | null>(null);
  const [activeRoute, setActiveRoute] = useState<AppRoute>('dashboard');
  const [selectedReportKey, setSelectedReportKey] = useState<string>('module1_activities');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [cloudSyncRevision, setCloudSyncRevision] = useState(0);
  const { isOnline, simulatedOffline, setSimulatedOffline } = useOnlineStatus();

  const userRef = useRef<AuthUser | null>(null);
  const adminBackupRef = useRef<{
    user: AuthUser;
    token: string | null;
    returnRoute: AppRoute;
  } | null>(null);
  const cloudRestoredRef = useRef<boolean>(false);
  const cloudRestoreInProgressRef = useRef<boolean>(false);
  const cloudBackupInFlightRef = useRef<Promise<void> | null>(null);
  const cloudBackupTimerRef = useRef<number | null>(null);
  const localSnapTimerRef = useRef<number | null>(null);
  const localSnapAllowShrinkRef = useRef<boolean>(false);
  const localSyncInFlightRef = useRef<boolean>(false);
  const bannerTimerRef = useRef<number | null>(null);
  userRef.current = user;
  adminBackupRef.current = adminBackup;

  function showTransientDataBanner(
    kind: 'loading' | 'syncing' | 'restored',
    message: string,
    autoClearMs?: number
  ) {
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = null;
    }
    setDataSyncBanner({ kind, message });
    if (autoClearMs) {
      bannerTimerRef.current = window.setTimeout(() => {
        bannerTimerRef.current = null;
        setDataSyncBanner(null);
      }, autoClearMs);
    }
  }

  function canSyncOrgSnapshot(targetUser: AuthUser | null): boolean {
    if (!targetUser || !targetUser.organizationId) return false;
    return (
      targetUser.role === 'NGO_ADMIN' ||
      targetUser.role === 'DIRECTOR' ||
      targetUser.role === 'PROGRAM_MANAGER'
    );
  }

  async function captureOrgSnapshotToIndexedDb(
    targetUser: AuthUser,
    allowShrink = false
  ): Promise<StoredWorkspaceSnapshot | null> {
    if (!canSyncOrgSnapshot(targetUser)) return null;
    try {
      const res = await apiFetch<{
        ok: boolean;
        backup?: Omit<StoredWorkspaceSnapshot, 'operationalRows'>;
      }>('/api/org-backup/export');
      if (!res?.ok || !res.backup) return null;
      const ownerId = getActiveDataOwnerId(targetUser);
      const saved = await saveFullWorkspaceSnapshot(ownerId, res.backup, { allowShrink });
      return saved.snapshot;
    } catch {
      return null;
    }
  }

  /**
   * Reconciles local IndexedDB data with the server on login/re-login or empty-server detection.
   * - If server returned empty after restart while IndexedDB has saved data:
   *   preserves local data, shows "Local data found, syncing...", pushes local snapshot to server,
   *   and restores live views without EVER wiping user data!
   */
  async function reconcileWorkspaceOnLogin(
    targetUser: AuthUser,
    options: { showWelcomeBack?: boolean } = {}
  ): Promise<void> {
    if (localSyncInFlightRef.current) return;
    const ownerId = getActiveDataOwnerId(targetUser);
    localSyncInFlightRef.current = true;
    try {
      const [localSnap, localRecords] = await Promise.all([
        loadFullWorkspaceSnapshot(ownerId),
        listPersistentRecordsForOwner(ownerId),
      ]);
      const hasLocalRecords = localRecords.length > 0 || (localSnap?.operationalRows ?? 0) > 0;

      if (hasLocalRecords && options.showWelcomeBack) {
        showTransientDataBanner('loading', 'Loading your saved data...');
      }

      if (canSyncOrgSnapshot(targetUser)) {
        const serverRes = await apiFetch<{
          ok: boolean;
          backup?: Omit<StoredWorkspaceSnapshot, 'operationalRows'>;
        }>('/api/org-backup/export').catch(() => null);

        if (serverRes?.ok && serverRes.backup) {
          const serverOpRows = countOperationalSnapshotRows(serverRes.backup.tableCounts);

          const missingMasterTables =
            localSnap &&
            hasMissingCoreTablesOnServer(localSnap.tableCounts, serverRes.backup.tableCounts);

          if (localSnap && localSnap.operationalRows > 0 && (serverOpRows === 0 || missingMasterTables)) {
            // Server came back empty or lost core master tables while browser IndexedDB has real saved data — push back!
            showTransientDataBanner(
              'syncing',
              'Local data found, syncing your saved records back to the workspace...'
            );
            const restoreRes = await apiFetch<{ ok: boolean; restoredRows?: number }>(
              '/api/org-backup/restore',
              {
                method: 'POST',
                body: JSON.stringify({ backup: localSnap }),
              }
            ).catch(() => null);

            if (restoreRes?.ok) {
              setCloudSyncRevision((prev) => prev + 1);
              window.dispatchEvent(new Event('impactmis:submissions-updated'));
              showTransientDataBanner(
                'restored',
                'Welcome back! Your data has been restored.',
                6000
              );
              return;
            }
          } else {
            // Server has live data — save/refresh protected IndexedDB snapshot
            await saveFullWorkspaceSnapshot(ownerId, serverRes.backup, { allowShrink: false });
          }
        }
      }

      if (options.showWelcomeBack) {
        showTransientDataBanner(
          'restored',
          'Welcome back! Your data has been restored.',
          5000
        );
      } else {
        setDataSyncBanner(null);
      }
    } finally {
      localSyncInFlightRef.current = false;
    }
  }

  function getActiveSuperAdminToken(): string | null {
    if (userRef.current?.role === 'SUPER_ADMIN') {
      return getAuthToken();
    }
    if (adminBackupRef.current?.user.role === 'SUPER_ADMIN' && adminBackupRef.current.token) {
      return adminBackupRef.current.token;
    }
    return null;
  }

  async function waitForFirebaseAuthReady(timeoutMs = 1500): Promise<FirebaseUser | null> {
    if (auth.currentUser) return auth.currentUser;
    return new Promise<FirebaseUser | null>((resolve) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          unsubscribe();
          resolve(auth.currentUser);
        }
      }, timeoutMs);
      const unsubscribe = onAuthStateChanged(auth, (u) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          unsubscribe();
          resolve(u);
        }
      });
    });
  }

  async function backupWorkspacesToCloud(explicitToken?: string | null): Promise<void> {
    if (cloudRestoreInProgressRef.current) return;
    const token = explicitToken ?? getActiveSuperAdminToken();
    if (!token || !isFirebaseReadyAndSignedIn()) return;

    if (cloudBackupInFlightRef.current) {
      await cloudBackupInFlightRef.current;
      return;
    }

    const task = (async () => {
      try {
        const res = await fetch('/api/cloud-backup/export', {
          credentials: 'same-origin',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        if (!res.ok) return;
        const body = (await res.json().catch(() => null)) as {
          ok?: boolean;
          chunks?: FirestoreWorkspaceBackupChunk[];
        } | null;
        if (!body?.ok || !Array.isArray(body.chunks)) return;
        await saveWorkspaceBackupChunksToFirestore(body.chunks);
        try {
          await authFetch('/api/cloudsql/workspace/sync', { method: 'POST' });
        } catch {
          // Non-blocking Cloud SQL sync when running outside Cloud SQL runtime
        }
      } catch {
        // Non-blocking background backup; will retry on next mutation or logout
      }
    })();

    cloudBackupInFlightRef.current = task;
    try {
      await task;
    } finally {
      if (cloudBackupInFlightRef.current === task) {
        cloudBackupInFlightRef.current = null;
      }
    }
  }

  async function restoreWorkspacesFromCloudIfNeeded(explicitToken?: string | null): Promise<number> {
    if (cloudRestoredRef.current) return 0;
    const token = explicitToken ?? getActiveSuperAdminToken();
    if (!token) return 0;

    await waitForFirebaseAuthReady(1500);
    if (!isFirebaseReadyAndSignedIn()) return 0;

    cloudRestoredRef.current = true;
    cloudRestoreInProgressRef.current = true;
    try {
      let pgRestoredRows = 0;
      try {
        const pgRes = await authFetch('/api/cloudsql/workspace');
        if (pgRes.ok) {
          const pgBody = (await pgRes.json().catch(() => null)) as {
            ok?: boolean;
            restoredRows?: number;
          } | null;
          pgRestoredRows = Number(pgBody?.restoredRows ?? 0);
        }
      } catch {
        // Fall through to Firestore restore if Cloud SQL endpoint is unavailable
      }

      const chunks = await loadWorkspaceBackupChunksFromFirestore();
      if (chunks.length === 0) {
        // No snapshot in Firestore yet — seed initial cloud backup from current workspace
        cloudRestoreInProgressRef.current = false;
        void backupWorkspacesToCloud(token);
        if (pgRestoredRows > 0) {
          setCloudSyncRevision((prev) => prev + 1);
          window.dispatchEvent(new Event('impactmis:submissions-updated'));
        }
        return pgRestoredRows;
      }
      const res = await fetch('/api/cloud-backup/restore', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ chunks }),
      });
      if (!res.ok) return pgRestoredRows;
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        restoredRows?: number;
      } | null;
      const restoredRows = Math.max(pgRestoredRows, Number(body?.restoredRows ?? 0));
      if (restoredRows > 0) {
        setCloudSyncRevision((prev) => prev + 1);
        window.dispatchEvent(new Event('impactmis:submissions-updated'));
      }
      return restoredRows;
    } catch {
      cloudRestoredRef.current = false;
      return 0;
    } finally {
      cloudRestoreInProgressRef.current = false;
    }
  }

  async function tryFirebaseSessionRestore(
    explicitFbUser?: FirebaseUser | null
  ): Promise<{ token: string; user: AuthUser } | null> {
    try {
      const fbUser =
        explicitFbUser !== undefined
          ? explicitFbUser
          : await waitForFirebaseAuthReady(2000);

      if (!fbUser || !fbUser.email) return null;
      const idToken = await fbUser.getIdToken();
      if (!idToken) return null;

      for (const endpoint of [
        '/api/auth/firebase-session-refresh',
        '/api/auth/firebase-super-admin-refresh',
      ]) {
        const res = await fetch(endpoint, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        if (!res.ok) continue;
        const body = (await res.json().catch(() => null)) as {
          token?: string;
          user?: AuthUser;
        } | null;
        if (body?.token && body?.user) {
          setAuthToken(body.token);
          return { token: body.token, user: body.user };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  useEffect(() => {
    void testConnection();
    let cancelled = false;

    const hydrateFromLastProfile = (markExpired: boolean) => {
      const lastProfile = loadLastProfileMeta();
      if (!lastProfile) {
        setAuthToken(null);
        return false;
      }
      if (markExpired) {
        setAuthToken(null);
      }
      setActiveDataOwnerId(lastProfile.user);
      setUser(lastProfile.user);
      const restoredRoute = canAccessRoute(lastProfile.user, lastProfile.lastRoute as AppRoute)
        ? (lastProfile.lastRoute as AppRoute)
        : defaultRouteFor(lastProfile.user);
      setActiveRoute(restoredRoute);
      setSessionExpired(markExpired);
      return true;
    };

    const fetchSessionWithRetry = async () => {
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch('/api/auth/session', {
            credentials: 'same-origin',
            headers: { 'X-Requested-With': 'XMLHttpRequest' },
          });
          if (res.status === 502 || res.status === 503 || res.status === 504) {
            lastErr = new Error(`Server waking up (${res.status})`);
            await new Promise((resolve) => window.setTimeout(resolve, 800 * (attempt + 1)));
            continue;
          }
          if (!res.ok) {
            throw new Error(`Session check failed (${res.status})`);
          }
          return (await res.json()) as {
            authenticated: boolean;
            user: AuthUser | null;
            token?: string;
          };
        } catch (err) {
          lastErr = err;
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw err;
          }
          if (attempt < 2) {
            await new Promise((resolve) => window.setTimeout(resolve, 800 * (attempt + 1)));
          }
        }
      }
      throw lastErr ?? new Error('Unable to reach server');
    };

    (async () => {
      try {
        const res = await fetchSessionWithRetry();
        if (cancelled) return;
        if (res.authenticated && res.user) {
          if (res.token) setAuthToken(res.token);
          setActiveDataOwnerId(res.user);
          if (res.user.role === 'SUPER_ADMIN') {
            await Promise.race([
              restoreWorkspacesFromCloudIfNeeded(res.token ?? getAuthToken()),
              new Promise<void>((resolve) => window.setTimeout(resolve, 4500)),
            ]);
          }
          if (cancelled) return;
          const lastProfile = loadLastProfileMeta();
          const preferredRoute =
            lastProfile &&
            lastProfile.user.id === res.user.id &&
            canAccessRoute(res.user, lastProfile.lastRoute as AppRoute)
              ? (lastProfile.lastRoute as AppRoute)
              : defaultRouteFor(res.user);
          setSessionExpired(false);
          setUser(res.user);
          setActiveRoute(preferredRoute);
          return;
        }
        // If server session was reset (e.g. cold restart), silently restore via verified Firebase Auth
        const restored = await tryFirebaseSessionRestore();
        if (cancelled) return;
        if (restored) {
          setActiveDataOwnerId(restored.user);
          if (restored.user.role === 'SUPER_ADMIN') {
            await Promise.race([
              restoreWorkspacesFromCloudIfNeeded(restored.token),
              new Promise<void>((resolve) => window.setTimeout(resolve, 4500)),
            ]);
          }
          if (cancelled) return;
          const lastProfile = loadLastProfileMeta();
          const preferredRoute =
            lastProfile &&
            lastProfile.user.id === restored.user.id &&
            canAccessRoute(restored.user, lastProfile.lastRoute as AppRoute)
              ? (lastProfile.lastRoute as AppRoute)
              : defaultRouteFor(restored.user);
          setSessionExpired(false);
          setUser(restored.user);
          setActiveRoute(preferredRoute);
        } else {
          // Session genuinely absent on server: keep workspace visible in Read-Only mode from IndexedDB!
          hydrateFromLastProfile(true);
        }
      } catch {
        if (cancelled) return;
        // Offline or temporary server wake-up: hydrate from IndexedDB WITHOUT falsely marking Session Expired!
        hydrateFromLastProfile(false);
      } finally {
        if (!cancelled) setRestoringSession(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist non-secret profile pointer & active route so a reload after session expiry
  // stays on the exact screen in Read-Only mode with IndexedDB data intact.
  useEffect(() => {
    if (!user || sessionExpired) return;
    const safeRoute = canAccessRoute(user, activeRoute) ? activeRoute : defaultRouteFor(user);
    saveLastProfileMeta(user, safeRoute);
  }, [user, activeRoute, sessionExpired]);

  // Automatically back up workspace to Firebase Firestore (Super Admin) AND local IndexedDB snapshot (NGO leaders)
  // after any create/update/import, and push local IndexedDB back to server if an empty server response is detected.
  useEffect(() => {
    if (!user || sessionExpired) return;

    const scheduleLocalSnapshot = (allowShrink = false) => {
      if (!canSyncOrgSnapshot(user)) return;
      if (allowShrink) {
        localSnapAllowShrinkRef.current = true;
      }
      if (localSnapTimerRef.current !== null) {
        window.clearTimeout(localSnapTimerRef.current);
      }
      localSnapTimerRef.current = window.setTimeout(() => {
        localSnapTimerRef.current = null;
        const shrink = localSnapAllowShrinkRef.current;
        localSnapAllowShrinkRef.current = false;
        void captureOrgSnapshotToIndexedDb(user, shrink);
      }, allowShrink ? 300 : 1500);
    };

    const handleMutation = () => {
      scheduleLocalSnapshot(false);
      if (cloudRestoreInProgressRef.current) return;
      if (!getActiveSuperAdminToken() || !isFirebaseReadyAndSignedIn()) return;
      if (cloudBackupTimerRef.current !== null) {
        window.clearTimeout(cloudBackupTimerRef.current);
      }
      cloudBackupTimerRef.current = window.setTimeout(() => {
        cloudBackupTimerRef.current = null;
        void backupWorkspacesToCloud();
      }, 1200);
    };

    const handleExplicitDelete = () => {
      localSnapAllowShrinkRef.current = true;
      scheduleLocalSnapshot(true);
      if (!cloudRestoreInProgressRef.current && getActiveSuperAdminToken() && isFirebaseReadyAndSignedIn()) {
        if (cloudBackupTimerRef.current !== null) {
          window.clearTimeout(cloudBackupTimerRef.current);
          cloudBackupTimerRef.current = null;
        }
        void backupWorkspacesToCloud();
      }
    };

    const handleLocalSyncNeeded = () => {
      void reconcileWorkspaceOnLogin(user, { showWelcomeBack: false });
    };

    const handleImmediateFlush = () => {
      scheduleLocalSnapshot(false);
      if (cloudRestoreInProgressRef.current) return;
      if (!getActiveSuperAdminToken() || !isFirebaseReadyAndSignedIn()) return;
      if (cloudBackupTimerRef.current !== null) {
        window.clearTimeout(cloudBackupTimerRef.current);
        cloudBackupTimerRef.current = null;
      }
      void backupWorkspacesToCloud();
    };

    // Initial silent reconciliation & local snapshot refresh on workspace mount
    void reconcileWorkspaceOnLogin(user, { showWelcomeBack: false });

    window.addEventListener('impactmis:data-mutated', handleMutation);
    window.addEventListener('impactmis:explicit-delete', handleExplicitDelete);
    window.addEventListener('impactmis:local-data-sync-needed', handleLocalSyncNeeded);
    window.addEventListener('impactmis:flush-cloud-backup', handleImmediateFlush);
    return () => {
      window.removeEventListener('impactmis:data-mutated', handleMutation);
      window.removeEventListener('impactmis:explicit-delete', handleExplicitDelete);
      window.removeEventListener('impactmis:local-data-sync-needed', handleLocalSyncNeeded);
      window.removeEventListener('impactmis:flush-cloud-backup', handleImmediateFlush);
      if (cloudBackupTimerRef.current !== null) {
        window.clearTimeout(cloudBackupTimerRef.current);
        cloudBackupTimerRef.current = null;
      }
      if (localSnapTimerRef.current !== null) {
        window.clearTimeout(localSnapTimerRef.current);
        localSnapTimerRef.current = null;
      }
    };
  }, [user, adminBackup, sessionExpired]);

  useEffect(() => {
    registerSessionRecoveryHandler(async () => {
      try {
        // 1. Check whether the HttpOnly cookie session is still valid on the server
        const sessRes = await fetch('/api/auth/session', {
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
        });
        let baseToken: string | null = null;
        let baseUser: AuthUser | null = null;
        if (sessRes.ok) {
          const sess = (await sessRes.json().catch(() => null)) as {
            authenticated?: boolean;
            user?: AuthUser | null;
            token?: string;
          } | null;
          if (sess?.authenticated && sess.user && sess.token) {
            baseToken = sess.token;
            baseUser = sess.user;
          }
        }

        // 2. If server cookie is gone, try silent recovery via verified Firebase Auth
        if (!baseToken || !baseUser) {
          const restored = await tryFirebaseSessionRestore(auth.currentUser);
          if (restored) {
            baseToken = restored.token;
            baseUser = restored.user;
          }
        }

        if (!baseToken || !baseUser) return null;

        // 3. If user was impersonating a staff member, transparently re-issue impersonation token
        const activeBackup = adminBackupRef.current;
        const activeUser = userRef.current;
        if (activeBackup && activeUser && activeUser.id !== baseUser.id) {
          const impRes = await fetch('/api/auth/impersonate', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${baseToken}`,
              'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({ targetUserId: activeUser.id }),
          });
          if (impRes.ok) {
            const impData = (await impRes.json().catch(() => null)) as {
              token?: string;
              user?: AuthUser;
            } | null;
            if (impData?.token && impData?.user) {
              setAdminBackup({ ...activeBackup, token: baseToken, user: baseUser });
              setAuthToken(impData.token);
              setUser(impData.user);
              return impData.token;
            }
          }
        }

        setAuthToken(baseToken);
        setUser(baseUser);
        return baseToken;
      } catch {
        return null;
      }
    });

    registerUnauthorizedHandler(() => {
      // CRITICAL: Clear ONLY the auth token. NEVER clear user state or IndexedDB data!
      // Keep the user on the current screen in Read-Only mode with the Session Expired banner.
      setAuthToken(null);
      setSessionExpired(true);
    });

    return () => {
      registerSessionRecoveryHandler(null);
      registerUnauthorizedHandler(null);
    };
  }, []);

  // Continuously keep the 365-day rolling session alive every 10 minutes and on tab focus/visibility/online
  useEffect(() => {
    if (!user) return;
    let lastRefreshAt = 0;

    const keepAlive = (force = false) => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const now = Date.now();
      if (!force && now - lastRefreshAt < 2 * 60 * 1000) return;
      lastRefreshAt = now;

      if (sessionExpired) {
        // Silently check if session or Firebase auth recovered once back online/focused
        void fetch('/api/auth/session', {
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
        })
          .then((r) => (r.ok ? r.json() : null))
          .then(async (sess: { authenticated?: boolean; token?: string; user?: AuthUser } | null) => {
            if (sess?.authenticated && sess.user) {
              if (sess.token) setAuthToken(sess.token);
              setUser(sess.user);
              setSessionExpired(false);
              setReLoginModalOpen(false);
              return;
            }
            const fbRecovered = await tryFirebaseSessionRestore(auth.currentUser);
            if (fbRecovered) {
              setUser(fbRecovered.user);
              setSessionExpired(false);
              setReLoginModalOpen(false);
            }
          })
          .catch(() => {
            // Stay calmly in Read-Only mode
          });
        return;
      }

      void apiFetch<{ ok: boolean; token?: string }>('/api/auth/refresh', {
        method: 'POST',
      })
        .then((res) => {
          if (res?.token) setAuthToken(res.token);
        })
        .catch(() => {
          // Handled transparently by recovery handler if needed
        });
    };

    const intervalId = window.setInterval(() => keepAlive(false), 10 * 60 * 1000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        keepAlive(false);
      }
    };
    const handleFocus = () => keepAlive(false);
    const handleOnline = () => keepAlive(true);

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
    };
  }, [user, sessionExpired]);

  async function handleAuthenticated(nextUser: AuthUser) {
    setSessionNotice(null);
    setSessionExpired(false);
    setReLoginModalOpen(false);
    setAdminBackup(null);
    setActiveDataOwnerId(nextUser);
    setRestoringSession(true);
    try {
      if (nextUser.role === 'SUPER_ADMIN') {
        cloudRestoredRef.current = false;
        await Promise.race([
          restoreWorkspacesFromCloudIfNeeded(getAuthToken()),
          new Promise<void>((resolve) => window.setTimeout(resolve, 4500)),
        ]);
      } else if (canSyncOrgSnapshot(nextUser)) {
        // Reconcile local IndexedDB <-> server BEFORE mounting views so the very first render
        // shows complete persisted data with zero empty flash!
        await Promise.race([
          reconcileWorkspaceOnLogin(nextUser, { showWelcomeBack: true }),
          new Promise<void>((resolve) => window.setTimeout(resolve, 3500)),
        ]);
      }
    } finally {
      setRestoringSession(false);
    }
    setUser(nextUser);
    const nextRoute = defaultRouteFor(nextUser);
    setActiveRoute(nextRoute);
    saveLastProfileMeta(nextUser, nextRoute);
    setCloudSyncRevision((prev) => prev + 1);
    if (nextUser.role === 'SUPER_ADMIN' || !canSyncOrgSnapshot(nextUser)) {
      void reconcileWorkspaceOnLogin(nextUser, { showWelcomeBack: true });
    }
  }

  async function handleReAuthenticated(reAuthUser: AuthUser) {
    setSessionExpired(false);
    setReLoginModalOpen(false);
    setSessionNotice(null);
    setActiveDataOwnerId(reAuthUser);
    if (canSyncOrgSnapshot(reAuthUser)) {
      await Promise.race([
        reconcileWorkspaceOnLogin(reAuthUser, { showWelcomeBack: true }),
        new Promise<void>((resolve) => window.setTimeout(resolve, 3000)),
      ]);
    } else {
      void reconcileWorkspaceOnLogin(reAuthUser, { showWelcomeBack: true });
    }
    const isSameUser = userRef.current?.id === reAuthUser.id;
    const nextRoute =
      isSameUser && canAccessRoute(reAuthUser, activeRoute)
        ? activeRoute
        : defaultRouteFor(reAuthUser);
    setUser(reAuthUser);
    setActiveRoute(nextRoute);
    saveLastProfileMeta(reAuthUser, nextRoute);
    setCloudSyncRevision((prev) => prev + 1);
    window.dispatchEvent(new Event('impactmis:submissions-updated'));
  }

  function handleStartImpersonation(targetUser: AuthUser, targetToken: string) {
    const currentToken = getAuthToken();
    if (user && !adminBackup) {
      setAdminBackup({
        user,
        token: currentToken,
        returnRoute: user.role === 'SUPER_ADMIN' ? 'super-admin' : 'staff',
      });
    }
    // CRITICAL: Switch active IndexedDB data owner immediately to the impersonated NGO!
    setActiveDataOwnerId(targetUser);
    setAuthToken(targetToken);
    const nextRoute = defaultRouteFor(targetUser);
    setUser(targetUser);
    setActiveRoute(nextRoute);
    saveLastProfileMeta(targetUser, nextRoute);
    setMobileMenuOpen(false);
    void reconcileWorkspaceOnLogin(targetUser, { showWelcomeBack: false });
  }

  async function handleReturnToAdmin() {
    if (!adminBackup) return;
    // Flush the impersonated NGO's latest snapshot into IndexedDB BEFORE switching back!
    if (userRef.current && canSyncOrgSnapshot(userRef.current)) {
      await Promise.race([
        captureOrgSnapshotToIndexedDb(userRef.current, false),
        new Promise<void>((resolve) => window.setTimeout(resolve, 2000)),
      ]);
    }
    if (adminBackup.user.role === 'SUPER_ADMIN' && adminBackup.token) {
      void backupWorkspacesToCloud(adminBackup.token);
    }
    setActiveDataOwnerId(adminBackup.user);
    setAuthToken(adminBackup.token);
    setUser(adminBackup.user);
    setActiveRoute(adminBackup.returnRoute);
    saveLastProfileMeta(adminBackup.user, adminBackup.returnRoute);
    setAdminBackup(null);
    setMobileMenuOpen(false);
  }

  async function handleLogout() {
    if (cloudBackupTimerRef.current !== null) {
      window.clearTimeout(cloudBackupTimerRef.current);
      cloudBackupTimerRef.current = null;
    }
    // Flush latest workspace snapshot to Firebase Firestore BEFORE signing out of Google Auth
    const superToken = getActiveSuperAdminToken();
    if (superToken && isFirebaseReadyAndSignedIn()) {
      await Promise.race([
        backupWorkspacesToCloud(superToken),
        new Promise<void>((resolve) => window.setTimeout(resolve, 4000)),
      ]);
    }
    // Flush latest NGO workspace snapshot to local IndexedDB BEFORE signing out
    if (userRef.current && canSyncOrgSnapshot(userRef.current)) {
      await Promise.race([
        captureOrgSnapshotToIndexedDb(userRef.current, false),
        new Promise<void>((resolve) => window.setTimeout(resolve, 2500)),
      ]);
    }
    cloudRestoredRef.current = false;
    await Promise.race([
      apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {}),
      new Promise<void>((resolve) => window.setTimeout(resolve, 2500)),
    ]);
    // CRITICAL: Clear ONLY authentication tokens & session pointers.
    // NEVER clear IndexedDB (ImpactMIS_PersistentVault) or user data on logout!
    setAuthToken(null);
    clearDriveTokenCache();
    clearLastProfileMetaOnly();
    setAdminBackup(null);
    setUser(null);
    setSessionExpired(false);
    setReLoginModalOpen(false);
    setDataSyncBanner(null);
    setSessionNotice(null);
    setMobileMenuOpen(false);
    void signOutGoogle();
  }

  function handleSwitchAccountFromExpired() {
    // Switch account without wiping IndexedDB data
    setAuthToken(null);
    clearDriveTokenCache();
    clearLastProfileMetaOnly();
    setAdminBackup(null);
    setUser(null);
    setSessionExpired(false);
    setReLoginModalOpen(false);
    setSessionNotice(null);
    setMobileMenuOpen(false);
  }

  function navigateTo(route: AppRoute) {
    if (!user) return;
    if (!canAccessRoute(user, route)) {
      setActiveRoute(defaultRouteFor(user));
      return;
    }
    setActiveRoute(route);
  }

  function handleOpenAutoReport(reportKey: string) {
    setSelectedReportKey(reportKey);
    navigateTo('reports');
  }

  if (restoringSession) {
    return (
      <div className="min-h-screen bg-[#f2f9f5] flex items-center justify-center p-6">
        <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-white px-6 py-4 shadow-sm">
          <Loader2 className="h-5 w-5 animate-spin text-emerald-700" />
          <span className="text-sm font-semibold text-emerald-950">Restoring your workspace...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginView onAuthenticated={handleAuthenticated} sessionNotice={sessionNotice} />;
  }

  const effectiveRoute = canAccessRoute(user, activeRoute)
    ? activeRoute
    : defaultRouteFor(user);

  const mobileTabs: { id: AppRoute; label: string; icon: typeof LayoutDashboard }[] =
    user.role === 'SUPER_ADMIN'
      ? []
      : [
          { id: 'dashboard', label: 'MIS', icon: LayoutDashboard },
          { id: 'field-collect', label: 'Collect', icon: Smartphone },
          ...(uHasApprovalRights(user)
            ? [{ id: 'approvals' as AppRoute, label: 'Approve', icon: CheckSquare }]
            : []),
          { id: 'projects', label: 'Areas', icon: FolderKanban },
          { id: 'reports', label: 'Reports', icon: Sparkles },
        ];

  return (
    <div className="min-h-screen bg-[#f2f9f5] text-emerald-950 flex flex-col md:flex-row">
      <Sidebar
        user={user}
        activeRoute={effectiveRoute}
        onNavigate={navigateTo}
        onLogout={handleLogout}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <OfflineIndicator isOnline={isOnline} />

        {/* Graceful Session Expired Banner — keeps user on current page with data intact */}
        {sessionExpired && (
          <div
            role="alert"
            aria-live="assertive"
            data-testid="session-expired-banner"
            className="sticky top-0 z-40 flex flex-wrap items-center justify-between gap-3 border-b border-red-700 bg-red-600 px-4 py-2.5 text-white shadow-md"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-100" aria-hidden="true" />
              <span className="text-xs sm:text-sm font-semibold">
                Session expired. Please re-login to edit. Your data is safe.
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setReLoginModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-1.5 text-xs font-bold text-red-700 shadow-xs hover:bg-red-50 transition-colors cursor-pointer"
              >
                <LogIn className="h-3.5 w-3.5" />
                Re-login
              </button>
              <button
                type="button"
                onClick={handleSwitchAccountFromExpired}
                className="rounded-lg border border-red-300/60 bg-red-700/60 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700 transition-colors cursor-pointer"
              >
                Switch Account
              </button>
            </div>
          </div>
        )}

        {/* Data Restoration & Sync Feedback Banner (reassures user on re-login) */}
        {dataSyncBanner && !sessionExpired && (
          <div
            role="status"
            aria-live="polite"
            data-testid="data-sync-banner"
            className={`flex items-center justify-between gap-3 border-b px-4 py-2 text-xs sm:text-sm font-semibold ${
              dataSyncBanner.kind === 'restored'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-amber-200 bg-amber-50 text-amber-900'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {dataSyncBanner.kind === 'restored' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-amber-700" aria-hidden="true" />
              )}
              <span>{dataSyncBanner.message}</span>
            </div>
            <button
              type="button"
              aria-label="Dismiss data status message"
              onClick={() => setDataSyncBanner(null)}
              className="rounded-lg p-1 hover:bg-black/5 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Mobile Top Bar (Dark Green) */}
        <header className="flex items-center justify-between border-b border-emerald-900 bg-emerald-950 px-4 py-3 text-white md:hidden">
          <button
            type="button"
            aria-label="Open navigation menu"
            onClick={() => setMobileMenuOpen(true)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-800 bg-emerald-900/70 text-emerald-200 hover:text-white"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex items-center justify-center gap-2 text-center min-w-0 px-2">
            {user.organizationLogoUrl && (
              <div className="h-8 w-8 shrink-0 rounded-lg bg-white p-0.5 overflow-hidden flex items-center justify-center">
                <img
                  src={user.organizationLogoUrl}
                  alt={user.organizationName ?? 'NGO Logo'}
                  className="h-full w-full object-contain"
                />
              </div>
            )}
            <div className="min-w-0">
              <div className="truncate text-sm font-bold text-white">
                {user.organizationName ?? 'ImpactMIS Global'}
              </div>
              <div className="truncate text-[11px] text-emerald-300">
                {user.fullName} · {user.role.replaceAll('_', ' ')}
              </div>
            </div>
          </div>
          <div className="w-10" />
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 pb-28 md:pb-12">
          {effectiveRoute === 'super-admin' && (
            <SuperAdminView key={cloudSyncRevision} onImpersonateStaff={handleStartImpersonation} />
          )}
          {effectiveRoute === 'ngo-profile' && (
            <NgoProfileView
              key={cloudSyncRevision}
              onProfileUpdated={(patch) =>
                setUser((prev) => (prev ? { ...prev, ...patch } : prev))
              }
            />
          )}
          {effectiveRoute === 'staff' && (
            <StaffView
              key={cloudSyncRevision}
              currentUserId={user.id}
              onImpersonateStaff={handleStartImpersonation}
            />
          )}
          {effectiveRoute === 'projects' && (
            <ProjectsView user={user} cloudSyncRevision={cloudSyncRevision} />
          )}
          {effectiveRoute === 'forms' && (
            <FormsView
              key={cloudSyncRevision}
              user={user}
              onOpenAutoReport={handleOpenAutoReport}
              onNavigateToDashboard={() => navigateTo('dashboard')}
            />
          )}
          {effectiveRoute === 'field-collect' && (
            <FieldCollectView
              user={user}
              isOnline={isOnline}
              simulatedOffline={simulatedOffline}
              onToggleSimulatedOffline={() => setSimulatedOffline((prev) => !prev)}
            />
          )}
          {effectiveRoute === 'approvals' && <ApprovalsView key={cloudSyncRevision} />}
          {effectiveRoute === 'dashboard' && (
            <DashboardView
              key={cloudSyncRevision}
              user={user}
              onOpenBranding={() => navigateTo('ngo-profile')}
            />
          )}
          {effectiveRoute === 'finance' && (
            <FinanceView key={cloudSyncRevision} user={user} />
          )}
          {effectiveRoute === 'reports' && (
            <ReportsView
              key={cloudSyncRevision}
              user={user}
              initialReportKey={selectedReportKey}
              onNavigate={navigateTo}
            />
          )}
        </main>

        {/* Floating "Return to Admin" Bar during Staff View Impersonation */}
        {adminBackup && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-16 md:bottom-6 right-4 md:right-6 z-50 flex flex-wrap items-center gap-3 rounded-2xl border border-emerald-400/50 bg-emerald-950 px-4 py-3 text-white shadow-2xl shadow-emerald-950/40 max-w-[calc(100vw-2rem)]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
                <Eye className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  Staff View Active
                </div>
                <div className="truncate text-xs font-medium text-white">
                  Viewing as <span className="font-bold">{user.fullName}</span> (
                  {user.role.replaceAll('_', ' ')})
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleReturnToAdmin}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400 px-3.5 py-2 text-xs font-bold text-emerald-950 hover:bg-emerald-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeftCircle className="h-4 w-4" />
              Return to Admin
            </button>
          </div>
        )}

        {/* Mobile Bottom Quick Nav (compact, <= 60px) */}
        {mobileTabs.length > 0 && (
          <nav
            aria-label="Mobile quick navigation"
            className="fixed bottom-0 inset-x-0 z-30 flex items-center justify-around border-t border-emerald-100 bg-white px-2 py-1.5 shadow-lg md:hidden"
          >
            {mobileTabs.map((t) => {
              const Icon = t.icon;
              const active = effectiveRoute === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => navigateTo(t.id)}
                  className={`flex flex-col items-center gap-0.5 rounded-xl px-2.5 py-1 text-[11px] font-semibold ${
                    active ? 'text-emerald-700 bg-emerald-50' : 'text-slate-500'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </nav>
        )}
        {/* In-Place Re-Login Modal (never navigates away or wipes local data) */}
        <ReLoginModal
          open={reLoginModalOpen}
          initialEmail={user.email}
          userRole={user.role}
          onClose={() => setReLoginModalOpen(false)}
          onReAuthenticated={handleReAuthenticated}
        />
      </div>
    </div>
  );
}

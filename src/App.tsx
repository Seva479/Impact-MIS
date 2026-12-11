import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  ArrowLeftCircle,
  CheckSquare,
  Eye,
  FolderKanban,
  LayoutDashboard,
  Loader2,
  Menu,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import {
  apiFetch,
  getAuthToken,
  registerSessionRecoveryHandler,
  registerUnauthorizedHandler,
  setAuthToken,
} from './lib/api';
import { signOutGoogle } from './lib/googleAuth';
import { auth, authFetch, testConnection } from './lib/firebase';
import {
  isFirebaseReadyAndSignedIn,
  loadWorkspaceBackupChunksFromFirestore,
  saveWorkspaceBackupChunksToFirestore,
  type FirestoreWorkspaceBackupChunk,
} from './lib/firestoreService';
import { FINANCE_ROLES, LEADERSHIP_ROLES, type AuthUser } from './types/mis';
import { LoginView } from './components/auth/LoginView';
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
  userRef.current = user;
  adminBackupRef.current = adminBackup;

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

  async function tryFirebaseSuperAdminRestore(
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

      const res = await fetch('/api/auth/firebase-super-admin-refresh', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      if (!res.ok) return null;
      const body = (await res.json().catch(() => null)) as {
        token?: string;
        user?: AuthUser;
      } | null;
      if (!body?.token || !body?.user) return null;
      setAuthToken(body.token);
      return { token: body.token, user: body.user };
    } catch {
      return null;
    }
  }

  useEffect(() => {
    void testConnection();
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch<{
          authenticated: boolean;
          user: AuthUser | null;
          token?: string;
        }>('/api/auth/session');
        if (cancelled) return;
        if (res.authenticated && res.user) {
          if (res.token) setAuthToken(res.token);
          if (res.user.role === 'SUPER_ADMIN') {
            await Promise.race([
              restoreWorkspacesFromCloudIfNeeded(res.token ?? getAuthToken()),
              new Promise<void>((resolve) => window.setTimeout(resolve, 4500)),
            ]);
          }
          if (cancelled) return;
          setUser(res.user);
          setActiveRoute(defaultRouteFor(res.user));
          return;
        }
        // If server session was reset (e.g. cold restart), silently restore Super Admin via Firebase Auth
        const restored = await tryFirebaseSuperAdminRestore();
        if (cancelled) return;
        if (restored) {
          if (restored.user.role === 'SUPER_ADMIN') {
            await Promise.race([
              restoreWorkspacesFromCloudIfNeeded(restored.token),
              new Promise<void>((resolve) => window.setTimeout(resolve, 4500)),
            ]);
          }
          if (cancelled) return;
          setUser(restored.user);
          setActiveRoute(defaultRouteFor(restored.user));
        } else {
          setAuthToken(null);
        }
      } catch {
        if (cancelled) return;
        setAuthToken(null);
      } finally {
        if (!cancelled) setRestoringSession(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Automatically back up full workspace to Firebase Firestore 2 seconds after any create/update/delete,
  // and immediately when impactmis:flush-cloud-backup is dispatched (e.g., after NGO creation or password reset).
  useEffect(() => {
    if (!user) return;
    const handleMutation = () => {
      if (cloudRestoreInProgressRef.current) return;
      if (!getActiveSuperAdminToken() || !isFirebaseReadyAndSignedIn()) return;
      if (cloudBackupTimerRef.current !== null) {
        window.clearTimeout(cloudBackupTimerRef.current);
      }
      cloudBackupTimerRef.current = window.setTimeout(() => {
        cloudBackupTimerRef.current = null;
        void backupWorkspacesToCloud();
      }, 2000);
    };

    const handleImmediateFlush = () => {
      if (cloudRestoreInProgressRef.current) return;
      if (!getActiveSuperAdminToken() || !isFirebaseReadyAndSignedIn()) return;
      if (cloudBackupTimerRef.current !== null) {
        window.clearTimeout(cloudBackupTimerRef.current);
        cloudBackupTimerRef.current = null;
      }
      void backupWorkspacesToCloud();
    };

    window.addEventListener('impactmis:data-mutated', handleMutation);
    window.addEventListener('impactmis:flush-cloud-backup', handleImmediateFlush);
    return () => {
      window.removeEventListener('impactmis:data-mutated', handleMutation);
      window.removeEventListener('impactmis:flush-cloud-backup', handleImmediateFlush);
      if (cloudBackupTimerRef.current !== null) {
        window.clearTimeout(cloudBackupTimerRef.current);
        cloudBackupTimerRef.current = null;
      }
    };
  }, [user, adminBackup]);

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

        // 2. If server cookie is gone, try silent Super Admin recovery via Firebase Auth
        if (!baseToken || !baseUser) {
          const restored = await tryFirebaseSuperAdminRestore(auth.currentUser);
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
      setAuthToken(null);
      setAdminBackup(null);
      setUser(null);
      setMobileMenuOpen(false);
      setSessionNotice('Your session expired. Please sign in again to continue.');
    });

    return () => {
      registerSessionRecoveryHandler(null);
      registerUnauthorizedHandler(null);
    };
  }, []);

  // Keep active sessions alive automatically every 15 minutes and whenever returning to the tab
  useEffect(() => {
    if (!user) return;
    let lastRefreshAt = Date.now();
    const keepAlive = () => {
      const now = Date.now();
      if (now - lastRefreshAt < 5 * 60 * 1000) return;
      lastRefreshAt = now;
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

    const intervalId = window.setInterval(keepAlive, 15 * 60 * 1000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        keepAlive();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [user]);

  async function handleAuthenticated(nextUser: AuthUser) {
    setSessionNotice(null);
    setAdminBackup(null);
    if (nextUser.role === 'SUPER_ADMIN') {
      setRestoringSession(true);
      cloudRestoredRef.current = false;
      try {
        await Promise.race([
          restoreWorkspacesFromCloudIfNeeded(getAuthToken()),
          new Promise<void>((resolve) => window.setTimeout(resolve, 4500)),
        ]);
      } finally {
        setRestoringSession(false);
      }
    }
    setUser(nextUser);
    setActiveRoute(defaultRouteFor(nextUser));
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
    setAuthToken(targetToken);
    setUser(targetUser);
    setActiveRoute(defaultRouteFor(targetUser));
    setMobileMenuOpen(false);
  }

  function handleReturnToAdmin() {
    if (!adminBackup) return;
    if (adminBackup.user.role === 'SUPER_ADMIN' && adminBackup.token) {
      void backupWorkspacesToCloud(adminBackup.token);
    }
    setAuthToken(adminBackup.token);
    setUser(adminBackup.user);
    setActiveRoute(adminBackup.returnRoute);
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
    cloudRestoredRef.current = false;
    void apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setAuthToken(null);
    setAdminBackup(null);
    setUser(null);
    setSessionNotice(null);
    setMobileMenuOpen(false);
    void signOutGoogle();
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
              onProfileUpdated={(patch) =>
                setUser((prev) => (prev ? { ...prev, ...patch } : prev))
              }
            />
          )}
          {effectiveRoute === 'staff' && (
            <StaffView
              currentUserId={user.id}
              onImpersonateStaff={handleStartImpersonation}
            />
          )}
          {effectiveRoute === 'projects' && <ProjectsView user={user} />}
          {effectiveRoute === 'forms' && (
            <FormsView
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
          {effectiveRoute === 'approvals' && <ApprovalsView />}
          {effectiveRoute === 'dashboard' && (
            <DashboardView
              user={user}
              onOpenBranding={() => navigateTo('ngo-profile')}
            />
          )}
          {effectiveRoute === 'finance' && <FinanceView user={user} />}
          {effectiveRoute === 'reports' && (
            <ReportsView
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
      </div>
    </div>
  );
}

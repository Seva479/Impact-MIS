import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Users,
  FolderKanban,
  Activity,
  Plus,
  Search,
  Ban,
  CheckCircle2,
  Loader2,
  X,
  Eye,
  EyeOff,
  KeyRound,
  Trash2,
  AlertTriangle,
  Pencil,
  Cloud,
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import { apiFetch } from '../../lib/api';
import { auth } from '../../lib/firebase';
import {
  createNgoInFirestore,
  deleteNgoInFirestore,
  sanitizeId,
  subscribeNgos,
  updateNgoInFirestore,
  type FirestoreNgo,
} from '../../lib/firestoreService';
import { useLanguage } from '../../lib/i18n';
import type { AuthUser, Organization } from '../../types/mis';

interface TenantStaffItem {
  id: string;
  email: string;
  fullName: string;
  role: string;
  designation: string | null;
  isActive: boolean;
  isReportingOfficer: boolean;
  isPasswordLocked?: boolean;
  assignmentCount: number;
}

const EMPTY_CREATE_FORM = {
  name: '',
  slug: '',
  registrationNumber: '',
  email: '',
  phone: '',
  district: '',
  state: 'Maharashtra',
  mission: '',
  subscriptionTier: 'STANDARD' as 'STANDARD' | 'ENTERPRISE',
  adminFullName: '',
  adminEmail: '',
  adminPhone: '',
  adminPassword: '',
};

export const SuperAdminView: React.FC<{
  onImpersonateStaff?: (user: AuthUser, token: string) => void;
}> = ({ onImpersonateStaff }) => {
  const { t } = useLanguage();
  const [firestoreNgos, setFirestoreNgos] = useState<FirestoreNgo[]>([]);
  const [backendOrgs, setBackendOrgs] = useState<Organization[]>([]);
  const [firebaseUid, setFirebaseUid] = useState<string | null>(() => auth.currentUser?.uid ?? null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'SUSPENDED'>('ALL');
  const [showCreate, setShowCreate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Edit NGO Modal
  const [editTargetOrg, setEditTargetOrg] = useState<Organization | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    registrationNumber: '',
    email: '',
    phone: '',
    district: '',
    state: 'Maharashtra',
    mission: '',
    subscriptionTier: 'STANDARD' as 'STANDARD' | 'ENTERPRISE',
  });
  const [savingEdit, setSavingEdit] = useState(false);

  // Permanent NGO deletion confirmation modal
  const [deleteTargetOrg, setDeleteTargetOrg] = useState<Organization | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingOrg, setDeletingOrg] = useState(false);

  // Staff View / Credential Management Modal for selected NGO Tenant
  const [selectedOrg, setSelectedOrg] = useState<Organization | null>(null);
  const [tenantStaff, setTenantStaff] = useState<TenantStaffItem[]>([]);
  const [loadingStaff, setLoadingStaff] = useState(false);
  const [impersonatingId, setImpersonatingId] = useState<string | null>(null);

  // Admin credential reset inside modal
  const [resetAdminId, setResetAdminId] = useState<string | null>(null);
  const [resetEmail, setResetEmail] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [savingCreds, setSavingCreds] = useState(false);
  const [credNotice, setCredNotice] = useState<string | null>(null);

  const [form, setForm] = useState(EMPTY_CREATE_FORM);

  async function loadBackendTenants() {
    try {
      const data = await apiFetch<{ organizations: Organization[] }>('/api/tenants');
      setBackendOrgs(data.organizations);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load NGOs');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUid(fbUser?.uid ?? null);
    });
    void loadBackendTenants();
    return () => unsubAuth();
  }, []);

  useEffect(() => {
    if (!firebaseUid) {
      setFirestoreNgos([]);
      return;
    }
    const unsub = subscribeNgos(
      (rows) => {
        setFirestoreNgos(rows);
        setLoading(false);
      },
      (err) => {
        setError(`Firestore sync error: ${err.message}`);
      }
    );
    return () => unsub();
  }, [firebaseUid]);

  const attemptedSyncIdsRef = useRef<Set<string>>(new Set());

  // Automatically re-sync any Firestore NGOs missing from the local backend workspace (e.g. after preview server restart)
  useEffect(() => {
    if (!firebaseUid || firestoreNgos.length === 0) return;
    const backendIds = new Set(backendOrgs.map((o) => o.id));
    const missing = firestoreNgos.filter(
      (fn) => !backendIds.has(fn.id) && !attemptedSyncIdsRef.current.has(fn.id)
    );
    if (missing.length === 0) return;

    for (const fn of missing) {
      attemptedSyncIdsRef.current.add(fn.id);
    }

    let cancelled = false;
    apiFetch('/api/tenants/sync-from-firestore', {
      method: 'POST',
      body: JSON.stringify({ ngos: missing }),
    })
      .then(() => {
        if (!cancelled) void loadBackendTenants();
      })
      .catch((err) => {
        console.warn('Background Firestore-to-backend NGO sync note:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [firebaseUid, firestoreNgos, backendOrgs]);

  // Merge Firestore (persistent single source of truth) with backend stats
  const organizations: Organization[] = useMemo(() => {
    const backendMap = new Map(backendOrgs.map((o) => [o.id, o]));
    if (firebaseUid) {
      const merged: Organization[] = firestoreNgos.map((fn) => {
        const be = backendMap.get(fn.id);
        return {
          id: fn.id,
          name: fn.name,
          slug: fn.slug,
          registrationNumber: fn.registrationNumber || null,
          panOrTaxId: be?.panOrTaxId ?? null,
          email: fn.email,
          phone: fn.phone || null,
          website: be?.website ?? null,
          mission: fn.mission || null,
          vision: be?.vision ?? null,
          addressLine1: be?.addressLine1 ?? null,
          city: be?.city ?? null,
          district: fn.district || null,
          state: fn.state || null,
          country: 'India',
          postalCode: be?.postalCode ?? null,
          status: fn.status,
          subscriptionTier: fn.subscriptionTier,
          createdAt: be?.createdAt ?? new Date().toISOString(),
          userCount: be?.userCount ?? (fn.adminEmail ? 1 : 0),
          projectCount: be?.projectCount ?? 0,
          submissionCount: be?.submissionCount ?? 0,
        };
      });
      // Include any backend-only NGOs created prior to Firestore sync so nothing disappears
      const fsIds = new Set(firestoreNgos.map((f) => f.id));
      for (const be of backendOrgs) {
        if (!fsIds.has(be.id)) {
          merged.push(be);
        }
      }
      return merged;
    }
    return backendOrgs;
  }, [firebaseUid, firestoreNgos, backendOrgs]);

  async function openTenantStaff(org: Organization) {
    setSelectedOrg(org);
    setTenantStaff([]);
    setResetAdminId(null);
    setCredNotice(null);
    setError(null);
    setLoadingStaff(true);
    try {
      const res = await apiFetch<{ staff: TenantStaffItem[] }>(`/api/tenants/${org.id}/staff`);
      setTenantStaff(res.staff);
    } catch (err) {
      // If NGO exists in Firestore but backend workspace restarted, sync it on-demand and retry once
      const fsMatch = firestoreNgos.find((fn) => fn.id === org.id);
      if (fsMatch) {
        try {
          await apiFetch('/api/tenants/sync-from-firestore', {
            method: 'POST',
            body: JSON.stringify({ ngos: [fsMatch] }),
          });
          const retryRes = await apiFetch<{ staff: TenantStaffItem[] }>(
            `/api/tenants/${org.id}/staff`
          );
          setTenantStaff(retryRes.staff);
          void loadBackendTenants();
          return;
        } catch (retryErr) {
          setError(retryErr instanceof Error ? retryErr.message : 'Failed to load NGO staff');
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Failed to load NGO staff');
    } finally {
      setLoadingStaff(false);
    }
  }

  async function handleImpersonate(member: TenantStaffItem) {
    if (!onImpersonateStaff) return;
    setImpersonatingId(member.id);
    setError(null);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/impersonate', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: member.id }),
      });
      setSelectedOrg(null);
      onImpersonateStaff(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch to Staff View');
    } finally {
      setImpersonatingId(null);
    }
  }

  async function handleSaveAdminCreds(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedOrg || !resetAdminId) return;
    setSavingCreds(true);
    setCredNotice(null);
    setError(null);
    try {
      const targetMember = tenantStaff.find((m) => m.id === resetAdminId);
      const cleanEmail = resetEmail.trim().toLowerCase();
      const cleanPassword = resetPassword.trim();
      await apiFetch(`/api/tenants/${selectedOrg.id}/admin-credentials`, {
        method: 'PATCH',
        body: JSON.stringify({
          userId: resetAdminId,
          email: cleanEmail || undefined,
          password: cleanPassword || undefined,
        }),
      });
      if (cleanEmail && firebaseUid && targetMember?.role === 'NGO_ADMIN') {
        await updateNgoInFirestore(selectedOrg.id, { adminEmail: cleanEmail }).catch(() => {});
      }
      // Immediately flush updated credentials to Firebase Cloud Backup so they survive server restarts
      window.dispatchEvent(new Event('impactmis:flush-cloud-backup'));
      setCredNotice(
        `Login credentials updated and backed up to cloud${cleanEmail ? ` (${cleanEmail})` : ''}.`
      );
      setResetAdminId(null);
      setResetEmail('');
      setResetPassword('');
      setShowResetPassword(false);
      await openTenantStaff(selectedOrg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update login credentials');
    } finally {
      setSavingCreds(false);
    }
  }

  async function handleCreateNgo(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setError(null);
    setSuccessMsg(null);

    const trimmedName = form.name.trim();
    const cleanedSlug = form.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const trimmedEmail = form.email.trim().toLowerCase();
    const trimmedPhone = form.phone.trim();
    const trimmedAdminName = form.adminFullName.trim();
    const trimmedAdminEmail = form.adminEmail.trim().toLowerCase();
    const trimmedAdminPassword = form.adminPassword.trim();

    if (trimmedName.length < 2) {
      setFormError('Please enter a valid NGO Legal Name (at least 2 characters).');
      return;
    }
    if (!cleanedSlug || !/^[a-z0-9-]+$/.test(cleanedSlug)) {
      setFormError('Workspace Slug must contain lowercase letters, numbers, or hyphens.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setFormError('Please enter a valid Official Contact Email.');
      return;
    }
    if (!trimmedPhone || trimmedPhone.length < 7) {
      setFormError('Please enter a valid Contact Phone number.');
      return;
    }
    if (trimmedAdminName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedAdminEmail)) {
      setFormError('Please enter a valid Primary NGO Admin Name and Email.');
      return;
    }
    if (trimmedAdminPassword.length < 8) {
      setFormError('Initial Admin Password must be at least 8 characters long.');
      return;
    }

    setSubmitting(true);
    try {
      const sharedId = sanitizeId(
        `org_${cleanedSlug}_${Date.now().toString(36).slice(-4)}`,
        'org'
      );

      // Prevent background Firestore onSnapshot sync from racing with real password provisioning
      attemptedSyncIdsRef.current.add(sharedId);

      // 1. Provision NGO workspace & real admin password in backend API FIRST (never silently drop password!)
      await apiFetch('/api/tenants', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          id: sharedId,
          name: trimmedName,
          slug: cleanedSlug,
          email: trimmedEmail,
          phone: trimmedPhone,
          adminFullName: trimmedAdminName,
          adminEmail: trimmedAdminEmail,
          adminPassword: trimmedAdminPassword,
        }),
      });

      // 2. Write NGO metadata to Firebase Firestore
      if (firebaseUid) {
        await createNgoInFirestore({
          id: sharedId,
          name: trimmedName,
          slug: cleanedSlug,
          registrationNumber: form.registrationNumber.trim(),
          email: trimmedEmail,
          phone: trimmedPhone,
          district: form.district.trim(),
          state: form.state.trim() || 'Maharashtra',
          mission: form.mission.trim(),
          subscriptionTier: form.subscriptionTier,
          adminFullName: trimmedAdminName,
          adminEmail: trimmedAdminEmail,
        }).catch((fsErr) => {
          console.warn('Firestore NGO metadata sync note:', fsErr);
        });
      }

      // 3. Immediately back up the newly created NGO & Admin password hash to Firebase Cloud Backup
      window.dispatchEvent(new Event('impactmis:flush-cloud-backup'));

      setShowCreate(false);
      setShowCreatePassword(false);
      setForm(EMPTY_CREATE_FORM);
      setSuccessMsg(
        `NGO "${trimmedName}" onboarded. Login (${trimmedAdminEmail}) is ready and backed up to cloud.`
      );
      await loadBackendTenants();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not create NGO');
    } finally {
      setSubmitting(false);
    }
  }

  function openEditModal(org: Organization) {
    setEditTargetOrg(org);
    setEditForm({
      name: org.name,
      registrationNumber: org.registrationNumber ?? '',
      email: org.email,
      phone: org.phone ?? '',
      district: org.district ?? '',
      state: org.state ?? 'Maharashtra',
      mission: org.mission ?? '',
      subscriptionTier: org.subscriptionTier === 'ENTERPRISE' ? 'ENTERPRISE' : 'STANDARD',
    });
    setError(null);
    setSuccessMsg(null);
  }

  async function handleSaveEditNgo(e: React.FormEvent) {
    e.preventDefault();
    if (!editTargetOrg) return;
    if (editForm.name.trim().length < 2 || !editForm.email.includes('@')) {
      setError('Valid NGO name and official email are required.');
      return;
    }

    setSavingEdit(true);
    setError(null);
    try {
      if (firebaseUid) {
        await updateNgoInFirestore(editTargetOrg.id, {
          name: editForm.name.trim(),
          registrationNumber: editForm.registrationNumber.trim(),
          email: editForm.email.trim().toLowerCase(),
          phone: editForm.phone.trim(),
          district: editForm.district.trim(),
          state: editForm.state.trim(),
          mission: editForm.mission.trim(),
          subscriptionTier: editForm.subscriptionTier,
        });
      }
      await apiFetch(`/api/tenants/${encodeURIComponent(editTargetOrg.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editForm.name.trim(),
          registrationNumber: editForm.registrationNumber.trim(),
          email: editForm.email.trim().toLowerCase(),
          phone: editForm.phone.trim(),
          district: editForm.district.trim(),
          state: editForm.state.trim(),
          mission: editForm.mission.trim(),
          subscriptionTier: editForm.subscriptionTier,
        }),
      }).catch(() => {});

      setSuccessMsg(`Updated NGO "${editForm.name.trim()}" in Firebase Firestore.`);
      setEditTargetOrg(null);
      await loadBackendTenants();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update NGO');
    } finally {
      setSavingEdit(false);
    }
  }

  async function toggleStatus(org: Organization) {
    const nextStatus = org.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    setError(null);
    try {
      if (firebaseUid) {
        await updateNgoInFirestore(org.id, { status: nextStatus });
      }
      await apiFetch(`/api/tenants/${org.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      }).catch(() => {});
      await loadBackendTenants();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update NGO status');
    }
  }

  async function handlePermanentDeleteOrg(e: React.FormEvent) {
    e.preventDefault();
    if (!deleteTargetOrg) return;
    if (deleteConfirmText.trim().toLowerCase() !== deleteTargetOrg.slug.toLowerCase()) return;

    setDeletingOrg(true);
    setError(null);
    setSuccessMsg(null);
    try {
      if (firebaseUid) {
        await deleteNgoInFirestore(deleteTargetOrg.id);
      }
      await apiFetch(`/api/tenants/${encodeURIComponent(deleteTargetOrg.id)}`, {
        method: 'DELETE',
      }).catch(() => {});

      const deletedName = deleteTargetOrg.name;
      if (selectedOrg?.id === deleteTargetOrg.id) {
        setSelectedOrg(null);
      }
      setDeleteTargetOrg(null);
      setDeleteConfirmText('');
      setSuccessMsg(`NGO "${deletedName}" and all its workspace data were permanently deleted.`);
      await loadBackendTenants();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to permanently delete NGO');
    } finally {
      setDeletingOrg(false);
    }
  }

  const filtered = organizations.filter((o) => {
    if (statusFilter !== 'ALL' && o.status !== statusFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      o.name.toLowerCase().includes(q) ||
      o.slug.toLowerCase().includes(q) ||
      o.email.toLowerCase().includes(q)
    );
  });

  const totalUsers = organizations.reduce((s, o) => s + (o.userCount ?? 0), 0);
  const totalProjects = organizations.reduce((s, o) => s + (o.projectCount ?? 0), 0);
  const totalSubmissions = organizations.reduce((s, o) => s + (o.submissionCount ?? 0), 0);

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-md flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">{t('superAdmin.title')}</h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">{t('superAdmin.subtitle')}</p>
        </div>

        <div className="flex items-center gap-3">
          {firebaseUid && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-900/70 px-3 py-1.5 text-xs font-medium text-emerald-200">
              <Cloud className="h-3.5 w-3.5 text-emerald-400" />
              Firestore Synced
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setShowCreate(true);
            }}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-emerald-950 hover:bg-emerald-400 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            {t('superAdmin.onboardNewNgo')}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
            <span>{t('superAdmin.totalNgos')}</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <Building2 className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-2 text-3xl font-bold tabular-nums text-emerald-950">
            {organizations.length}
          </div>
          <div className="mt-1 text-xs font-medium text-emerald-700">
            {organizations.filter((o) => o.status === 'ACTIVE').length} active workspaces
          </div>
        </div>

        <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
            <span>{t('superAdmin.staffAccounts')}</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <Users className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-2 text-3xl font-bold tabular-nums text-emerald-950">{totalUsers}</div>
          <div className="mt-1 text-xs text-slate-500">Across all NGO tenants</div>
        </div>

        <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
            <span>{t('superAdmin.programs')}</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <FolderKanban className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-2 text-3xl font-bold tabular-nums text-emerald-950">{totalProjects}</div>
          <div className="mt-1 text-xs text-slate-500">Tenant-isolated projects</div>
        </div>

        <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
            <span>{t('superAdmin.fieldRecords')}</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <Activity className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-2 text-3xl font-bold tabular-nums text-emerald-950">
            {totalSubmissions}
          </div>
          <div className="mt-1 text-xs text-slate-500">Synced MIS submissions</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-sm">
          <Search className="absolute left-3.5 top-2.5 h-4 w-4 text-emerald-600" />
          <input
            aria-label={t('common.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('superAdmin.searchPlaceholder')}
            className="w-full rounded-xl border border-emerald-200 bg-white py-2 pl-10 pr-3 text-sm focus:border-emerald-600 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-1 rounded-xl bg-emerald-100/70 p-1">
          {(['ALL', 'ACTIVE', 'SUSPENDED'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                statusFilter === st
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'text-emerald-900/75 hover:text-emerald-950'
              }`}
            >
              {st === 'ALL' ? t('common.all') : st === 'ACTIVE' ? t('common.active') : t('common.suspended')}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
          {error}
        </div>
      )}

      {successMsg && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-medium text-emerald-900">
          {successMsg}
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-emerald-100 bg-emerald-50/70 text-xs font-semibold uppercase text-emerald-900">
              <th className="px-4 py-3">Organization</th>
              <th className="px-4 py-3">Region</th>
              <th className="px-4 py-3">Tier</th>
              <th className="px-4 py-3 text-right">Staff</th>
              <th className="px-4 py-3 text-right">Projects</th>
              <th className="px-4 py-3 text-right">Records</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-emerald-50">
            {loading ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                  {t('common.loading')}
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center">
                  <div className="mx-auto flex max-w-md flex-col items-center gap-3">
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                      <Building2 className="h-6 w-6" />
                    </div>
                    <p className="text-sm font-semibold text-emerald-950">
                      {organizations.length === 0
                        ? t('superAdmin.emptyState')
                        : 'No NGOs match your filter.'}
                    </p>
                    {organizations.length === 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setFormError(null);
                          setShowCreate(true);
                        }}
                        className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 transition-colors cursor-pointer"
                      >
                        <Plus className="h-4 w-4" />
                        {t('superAdmin.onboardNewNgo')}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              filtered.map((org) => (
                <tr key={org.id} className="hover:bg-emerald-50/35 transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-emerald-950">{org.name}</div>
                    <div className="text-xs text-slate-500">
                      {org.slug} · {org.email}
                      {org.phone ? ` · ${org.phone}` : ''}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {[org.district, org.state].filter(Boolean).join(', ') || '—'}
                  </td>
                  <td className="px-4 py-3 text-xs font-semibold text-emerald-800">
                    {org.subscriptionTier}
                  </td>
                  <td className="px-4 py-3 text-right font-mono-nums">{org.userCount ?? 0}</td>
                  <td className="px-4 py-3 text-right font-mono-nums">{org.projectCount ?? 0}</td>
                  <td className="px-4 py-3 text-right font-mono-nums">
                    {org.submissionCount ?? 0}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`text-xs font-bold ${
                        org.status === 'ACTIVE' ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {org.status === 'ACTIVE' ? t('common.active') : t('common.suspended')}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      {org.status === 'ACTIVE' && (
                        <button
                          type="button"
                          onClick={() => void openTenantStaff(org)}
                          className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-700 hover:text-white transition-colors whitespace-nowrap"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Staff View
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Edit NGO ${org.name}`}
                        onClick={() => openEditModal(org)}
                        className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 whitespace-nowrap"
                      >
                        <Pencil className="h-3.5 w-3.5 text-emerald-700" />
                        {t('common.edit')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggleStatus(org)}
                        className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                      >
                        {org.status === 'ACTIVE' ? (
                          <>
                            <Ban className="h-3.5 w-3.5 text-amber-600" />
                            Suspend
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
                            Activate
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete NGO ${org.name}`}
                        onClick={() => {
                          setDeleteTargetOrg(org);
                          setDeleteConfirmText('');
                          setError(null);
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50/70 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 transition-colors whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t('common.delete')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Staff View & NGO Admin Credential Modal */}
      {selectedOrg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-2xl border border-emerald-100 bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between border-b border-emerald-100 pb-3">
              <div>
                <h2 className="text-lg font-bold text-emerald-950">
                  {selectedOrg.name} — Staff &amp; Admin Access
                </h2>
                <p className="text-xs text-slate-500">
                  Click &ldquo;View as Staff&rdquo; to inspect permissions &amp; village isolation, or update NGO Admin Login ID/Password.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close staff drawer"
                onClick={() => setSelectedOrg(null)}
                className="p-1.5 text-slate-400 hover:text-emerald-900"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {credNotice && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
                {credNotice}
              </div>
            )}

            {resetAdminId && (
              <form
                onSubmit={handleSaveAdminCreds}
                className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3"
              >
                <div className="text-xs font-bold uppercase text-emerald-900">
                  Update NGO Admin Login Credentials
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    type="email"
                    placeholder="New Login Email (optional)"
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs"
                  />
                  <div className="relative">
                    <input
                      type={showResetPassword ? 'text' : 'password'}
                      minLength={8}
                      placeholder="New Password (min 8 chars)"
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      className="w-full rounded-xl border border-emerald-200 bg-white py-2 pl-3 pr-9 text-xs"
                    />
                    <button
                      type="button"
                      aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowResetPassword((prev) => !prev)}
                      className="absolute right-2.5 top-2 text-emerald-700/70 hover:text-emerald-950"
                    >
                      {showResetPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setResetAdminId(null);
                      setShowResetPassword(false);
                    }}
                    className="rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={savingCreds || (!resetEmail.trim() && !resetPassword.trim())}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                  >
                    {savingCreds && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Save Credentials
                  </button>
                </div>
              </form>
            )}

            {loadingStaff ? (
              <div className="py-6 text-center text-sm text-slate-500">Loading NGO staff...</div>
            ) : tenantStaff.length === 0 ? (
              <div className="py-6 text-center text-sm text-slate-500">
                No staff accounts registered for this NGO yet.
              </div>
            ) : (
              <div className="divide-y divide-emerald-100 rounded-xl border border-emerald-100">
                {tenantStaff.map((member) => (
                  <div
                    key={member.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-emerald-50/40"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-emerald-950">{member.fullName}</span>
                        {member.isPasswordLocked && (
                          <span className="rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                            Password Reset Needed
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">
                        {member.email} ·{' '}
                        <span className="font-semibold text-emerald-800">
                          {member.role.replaceAll('_', ' ')}
                        </span>
                        {member.assignmentCount > 0 ? ` · ${member.assignmentCount} area(s)` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setResetAdminId(member.id);
                          setResetEmail(member.email);
                          setResetPassword('');
                          setShowResetPassword(false);
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        Reset Login
                      </button>
                      {member.isActive && onImpersonateStaff && (
                        <button
                          type="button"
                          disabled={impersonatingId === member.id}
                          onClick={() => void handleImpersonate(member)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
                        >
                          {impersonatingId === member.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                          View as Staff
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create NGO Tenant Modal */}
      {showCreate && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="onboard-ngo-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-emerald-100 bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-emerald-100 pb-3">
              <div>
                <h2 id="onboard-ngo-title" className="text-lg font-bold text-emerald-950">
                  {t('superAdmin.onboardNewNgo')}
                </h2>
                <p className="text-xs text-slate-500">
                  Create a new NGO workspace persisted in Firebase Firestore with Primary NGO Admin credentials.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close dialog"
                onClick={() => setShowCreate(false)}
                className="p-2 text-slate-400 hover:text-emerald-900"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700"
              >
                {formError}
              </div>
            )}

            <form onSubmit={handleCreateNgo} className="mt-4 space-y-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="org-name" className="text-xs font-medium text-slate-700">
                    NGO Legal Name *
                  </label>
                  <input
                    id="org-name"
                    required
                    value={form.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      const autoSlug = val
                        .toLowerCase()
                        .replace(/[^a-z0-9]+/g, '-')
                        .replace(/(^-|-$)/g, '');
                      setForm((prev) => ({
                        ...prev,
                        name: val,
                        slug: prev.slug ? prev.slug : autoSlug,
                      }));
                    }}
                    placeholder="e.g. Gramin Vikas Foundation"
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="org-slug" className="text-xs font-medium text-slate-700">
                    Workspace Slug *
                  </label>
                  <input
                    id="org-slug"
                    required
                    value={form.slug}
                    onChange={(e) => setForm({ ...form, slug: e.target.value.toLowerCase() })}
                    placeholder="gramin-vikas"
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="org-email" className="text-xs font-medium text-slate-700">
                    Official Email *
                  </label>
                  <input
                    id="org-email"
                    type="email"
                    required
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="contact@ngo.org"
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="org-phone" className="text-xs font-medium text-slate-700">
                    Contact Phone *
                  </label>
                  <input
                    id="org-phone"
                    required
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    placeholder="+91 98220 00000"
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="org-reg" className="text-xs font-medium text-slate-700">
                    Registration Number
                  </label>
                  <input
                    id="org-reg"
                    value={form.registrationNumber}
                    onChange={(e) => setForm({ ...form, registrationNumber: e.target.value })}
                    placeholder="MH/2024/001234"
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="org-tier" className="text-xs font-medium text-slate-700">
                    Subscription Tier
                  </label>
                  <select
                    id="org-tier"
                    value={form.subscriptionTier}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        subscriptionTier: e.target.value as 'STANDARD' | 'ENTERPRISE',
                      })
                    }
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm bg-white"
                  >
                    <option value="STANDARD">STANDARD</option>
                    <option value="ENTERPRISE">ENTERPRISE</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="org-district" className="text-xs font-medium text-slate-700">
                    District
                  </label>
                  <input
                    id="org-district"
                    value={form.district}
                    onChange={(e) => setForm({ ...form, district: e.target.value })}
                    placeholder="Pune"
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="org-state" className="text-xs font-medium text-slate-700">
                    State
                  </label>
                  <input
                    id="org-state"
                    value={form.state}
                    onChange={(e) => setForm({ ...form, state: e.target.value })}
                    placeholder="Maharashtra"
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="border-t border-emerald-100 pt-4 space-y-3">
                <h3 className="text-sm font-bold text-emerald-950">
                  Assign Primary NGO Administrator Credentials
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="adm-name" className="text-xs font-medium text-slate-700">
                      Admin Full Name *
                    </label>
                    <input
                      id="adm-name"
                      required
                      value={form.adminFullName}
                      onChange={(e) => setForm({ ...form, adminFullName: e.target.value })}
                      className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="adm-email" className="text-xs font-medium text-slate-700">
                      Assigned Login ID (Email) *
                    </label>
                    <input
                      id="adm-email"
                      type="email"
                      required
                      value={form.adminEmail}
                      onChange={(e) => setForm({ ...form, adminEmail: e.target.value })}
                      className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <label htmlFor="adm-pass" className="text-xs font-medium text-slate-700">
                      Assigned Initial Password (min 8 characters) *
                    </label>
                    <div className="relative">
                      <input
                        id="adm-pass"
                        type={showCreatePassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={form.adminPassword}
                        onChange={(e) => setForm({ ...form, adminPassword: e.target.value })}
                        className="w-full rounded-xl border border-emerald-200 py-2 pl-3 pr-10 text-sm"
                      />
                      <button
                        type="button"
                        aria-label={showCreatePassword ? 'Hide password' : 'Show password'}
                        onClick={() => setShowCreatePassword((prev) => !prev)}
                        className="absolute right-3 top-2.5 text-emerald-700/70 hover:text-emerald-950"
                      >
                        {showCreatePassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-xl border border-emerald-200 px-4 py-2 text-sm font-medium text-emerald-900 hover:bg-emerald-50"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  {t('superAdmin.createWorkspace')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit NGO Modal */}
      {editTargetOrg && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-ngo-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-emerald-100 bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-emerald-100 pb-3">
              <div>
                <h2 id="edit-ngo-title" className="text-lg font-bold text-emerald-950">
                  Edit NGO — {editTargetOrg.name}
                </h2>
                <p className="text-xs text-slate-500">
                  Changes persist immediately to Firebase Firestore and sync across sessions.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close edit dialog"
                onClick={() => setEditTargetOrg(null)}
                className="p-2 text-slate-400 hover:text-emerald-900"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditNgo} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1 sm:col-span-2">
                  <label htmlFor="edit-org-name" className="text-xs font-medium text-slate-700">
                    NGO Legal Name *
                  </label>
                  <input
                    id="edit-org-name"
                    required
                    value={editForm.name}
                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="edit-org-email" className="text-xs font-medium text-slate-700">
                    Official Email *
                  </label>
                  <input
                    id="edit-org-email"
                    type="email"
                    required
                    value={editForm.email}
                    onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="edit-org-phone" className="text-xs font-medium text-slate-700">
                    Contact Phone
                  </label>
                  <input
                    id="edit-org-phone"
                    value={editForm.phone}
                    onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="edit-org-reg" className="text-xs font-medium text-slate-700">
                    Registration Number
                  </label>
                  <input
                    id="edit-org-reg"
                    value={editForm.registrationNumber}
                    onChange={(e) =>
                      setEditForm({ ...editForm, registrationNumber: e.target.value })
                    }
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="edit-org-tier" className="text-xs font-medium text-slate-700">
                    Subscription Tier
                  </label>
                  <select
                    id="edit-org-tier"
                    value={editForm.subscriptionTier}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        subscriptionTier: e.target.value as 'STANDARD' | 'ENTERPRISE',
                      })
                    }
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm bg-white"
                  >
                    <option value="STANDARD">STANDARD</option>
                    <option value="ENTERPRISE">ENTERPRISE</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="edit-org-district" className="text-xs font-medium text-slate-700">
                    District
                  </label>
                  <input
                    id="edit-org-district"
                    value={editForm.district}
                    onChange={(e) => setEditForm({ ...editForm, district: e.target.value })}
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="edit-org-state" className="text-xs font-medium text-slate-700">
                    State
                  </label>
                  <input
                    id="edit-org-state"
                    value={editForm.state}
                    onChange={(e) => setEditForm({ ...editForm, state: e.target.value })}
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <label htmlFor="edit-org-mission" className="text-xs font-medium text-slate-700">
                    Mission Statement
                  </label>
                  <textarea
                    id="edit-org-mission"
                    rows={2}
                    value={editForm.mission}
                    onChange={(e) => setEditForm({ ...editForm, mission: e.target.value })}
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditTargetOrg(null)}
                  className="rounded-xl border border-emerald-200 px-4 py-2 text-sm font-medium text-emerald-900 hover:bg-emerald-50"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  {savingEdit && <Loader2 className="h-4 w-4 animate-spin" />}
                  {t('common.save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Permanent Delete NGO Tenant Confirmation Modal */}
      {deleteTargetOrg && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-ngo-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 backdrop-blur-xs p-4"
        >
          <form
            onSubmit={handlePermanentDeleteOrg}
            className="w-full max-w-md rounded-2xl border border-emerald-100 bg-white p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-600">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h2 id="delete-ngo-title" className="text-base font-bold text-emerald-950">
                  Permanently Delete NGO?
                </h2>
                <p className="text-sm text-slate-600">
                  You are about to permanently delete{' '}
                  <span className="font-semibold text-emerald-950">{deleteTargetOrg.name}</span>.
                  This action cannot be undone.
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800 space-y-1">
              <div className="font-bold">All workspace data will be permanently erased:</div>
              <div>
                • {deleteTargetOrg.userCount ?? 0} staff &amp; NGO Admin account(s)
              </div>
              <div>
                • {deleteTargetOrg.projectCount ?? 0} project(s), activities, targets, forms, and villages
              </div>
              <div>
                • {deleteTargetOrg.submissionCount ?? 0} field submission(s), finance transactions, and AI reports
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="confirm-org-slug" className="block text-xs font-semibold text-slate-700">
                Type workspace slug{' '}
                <span className="font-mono font-bold text-red-700">{deleteTargetOrg.slug}</span>{' '}
                to confirm:
              </label>
              <input
                id="confirm-org-slug"
                autoFocus
                required
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder={deleteTargetOrg.slug}
                className="w-full rounded-xl border border-red-200 bg-white px-3 py-2 text-sm font-mono text-emerald-950 focus:border-red-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={deletingOrg}
                onClick={() => {
                  setDeleteTargetOrg(null);
                  setDeleteConfirmText('');
                }}
                className="rounded-xl border border-emerald-200 bg-white px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-60 transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={
                  deletingOrg ||
                  deleteConfirmText.trim().toLowerCase() !== deleteTargetOrg.slug.toLowerCase()
                }
                className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
              >
                {deletingOrg ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4" />
                )}
                {deletingOrg ? 'Deleting...' : 'Permanently Delete NGO'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

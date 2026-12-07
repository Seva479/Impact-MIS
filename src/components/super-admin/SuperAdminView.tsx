import React, { useEffect, useState } from 'react';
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
  KeyRound,
  Trash2,
  AlertTriangle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type { AuthUser, Organization } from '../../types/mis';

interface TenantStaffItem {
  id: string;
  email: string;
  fullName: string;
  role: string;
  designation: string | null;
  isActive: boolean;
  isReportingOfficer: boolean;
  assignmentCount: number;
}

export const SuperAdminView: React.FC<{
  onImpersonateStaff?: (user: AuthUser, token: string) => void;
}> = ({ onImpersonateStaff }) => {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [showCreate, setShowCreate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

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
  const [savingCreds, setSavingCreds] = useState(false);
  const [credNotice, setCredNotice] = useState<string | null>(null);

  const [form, setForm] = useState({
    name: '',
    slug: '',
    registrationNumber: '',
    email: '',
    phone: '',
    district: '',
    state: 'Maharashtra',
    mission: '',
    subscriptionTier: 'STANDARD',
    adminFullName: '',
    adminEmail: '',
    adminPhone: '',
    adminPassword: '',
  });

  async function loadTenants() {
    setLoading(true);
    try {
      const data = await apiFetch<{ organizations: Organization[] }>('/api/tenants');
      setOrganizations(data.organizations);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load NGOs');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadTenants();
  }, []);

  async function openTenantStaff(org: Organization) {
    setSelectedOrg(org);
    setTenantStaff([]);
    setResetAdminId(null);
    setCredNotice(null);
    setLoadingStaff(true);
    try {
      const res = await apiFetch<{ staff: TenantStaffItem[] }>(`/api/tenants/${org.id}/staff`);
      setTenantStaff(res.staff);
    } catch (err) {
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
      await apiFetch(`/api/tenants/${selectedOrg.id}/admin-credentials`, {
        method: 'PATCH',
        body: JSON.stringify({
          userId: resetAdminId,
          email: resetEmail.trim() || undefined,
          password: resetPassword || undefined,
        }),
      });
      setCredNotice('NGO Admin credentials updated successfully.');
      setResetAdminId(null);
      setResetEmail('');
      setResetPassword('');
      await openTenantStaff(selectedOrg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update NGO Admin credentials');
    } finally {
      setSavingCreds(false);
    }
  }

  async function handleCreateNgo(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/tenants', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setShowCreate(false);
      setForm({
        name: '',
        slug: '',
        registrationNumber: '',
        email: '',
        phone: '',
        district: '',
        state: 'Maharashtra',
        mission: '',
        subscriptionTier: 'STANDARD',
        adminFullName: '',
        adminEmail: '',
        adminPhone: '',
        adminPassword: '',
      });
      await loadTenants();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create NGO');
    } finally {
      setSubmitting(false);
    }
  }

  async function toggleStatus(org: Organization) {
    const nextStatus = org.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    await apiFetch(`/api/tenants/${org.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    await loadTenants();
  }

  async function handlePermanentDeleteOrg(e: React.FormEvent) {
    e.preventDefault();
    if (!deleteTargetOrg) return;
    if (deleteConfirmText.trim().toLowerCase() !== deleteTargetOrg.slug.toLowerCase()) return;

    setDeletingOrg(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiFetch(`/api/tenants/${encodeURIComponent(deleteTargetOrg.id)}`, {
        method: 'DELETE',
      });
      const deletedName = deleteTargetOrg.name;
      if (selectedOrg?.id === deleteTargetOrg.id) {
        setSelectedOrg(null);
      }
      setDeleteTargetOrg(null);
      setDeleteConfirmText('');
      setSuccessMsg(`NGO "${deletedName}" and all its workspace data were permanently deleted.`);
      await loadTenants();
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
          <h1 className="text-2xl font-bold text-white">Multi-NGO Control Plane</h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">
            Onboard isolated NGO tenants, assign NGO Admin credentials, and inspect workspaces via Staff View.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-emerald-950 hover:bg-emerald-400 transition-colors whitespace-nowrap"
        >
          <Plus className="h-4 w-4" />
          Onboard New NGO
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
            <span>Total NGOs</span>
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
            <span>Staff Accounts</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <Users className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-2 text-3xl font-bold tabular-nums text-emerald-950">{totalUsers}</div>
          <div className="mt-1 text-xs text-slate-500">Across all NGO tenants</div>
        </div>

        <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
            <span>Programs</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <FolderKanban className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-2 text-3xl font-bold tabular-nums text-emerald-950">{totalProjects}</div>
          <div className="mt-1 text-xs text-slate-500">Tenant-isolated projects</div>
        </div>

        <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
            <span>Field Records</span>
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
            aria-label="Search NGOs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search NGO name, slug, or email..."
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
              {st === 'ALL' ? 'All' : st === 'ACTIVE' ? 'Active' : 'Suspended'}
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
                  Loading organizations...
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                  No NGOs match your filter.
                </td>
              </tr>
            ) : (
              filtered.map((org) => (
                <tr key={org.id} className="hover:bg-emerald-50/35 transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-emerald-950">{org.name}</div>
                    <div className="text-xs text-slate-500">
                      {org.slug} · {org.email}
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
                      {org.status === 'ACTIVE' ? 'Active' : 'Suspended'}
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
                        Delete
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
                  <input
                    type="password"
                    minLength={8}
                    placeholder="New Password (min 8 chars)"
                    value={resetPassword}
                    onChange={(e) => setResetPassword(e.target.value)}
                    className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setResetAdminId(null)}
                    className="rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingCreds || (!resetEmail.trim() && !resetPassword)}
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
                      <div className="text-sm font-bold text-emerald-950">{member.fullName}</div>
                      <div className="text-xs text-slate-500">
                        {member.email} ·{' '}
                        <span className="font-semibold text-emerald-800">
                          {member.role.replaceAll('_', ' ')}
                        </span>
                        {member.assignmentCount > 0 ? ` · ${member.assignmentCount} area(s)` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {member.role === 'NGO_ADMIN' && (
                        <button
                          type="button"
                          onClick={() => {
                            setResetAdminId(member.id);
                            setResetEmail(member.email);
                            setResetPassword('');
                          }}
                          className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          Reset Login
                        </button>
                      )}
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-emerald-100 bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-emerald-100 pb-3">
              <div>
                <h2 className="text-lg font-bold text-emerald-950">Onboard New NGO Tenant</h2>
                <p className="text-xs text-slate-500">
                  Only Super Admin can create NGO workspaces and assign initial NGO Admin Login ID &amp; Password.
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
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="org-district" className="text-xs font-medium text-slate-700">
                    District
                  </label>
                  <input
                    id="org-district"
                    value={form.district}
                    onChange={(e) => setForm({ ...form, district: e.target.value })}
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
                    <input
                      id="adm-pass"
                      type="password"
                      required
                      minLength={8}
                      value={form.adminPassword}
                      onChange={(e) => setForm({ ...form, adminPassword: e.target.value })}
                      className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-xl border border-emerald-200 px-4 py-2 text-sm font-medium text-emerald-900 hover:bg-emerald-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  Create NGO Workspace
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
                Cancel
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

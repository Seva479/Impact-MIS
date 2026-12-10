import React, { useEffect, useState } from 'react';
import {
  Eye,
  EyeOff,
  GitBranch,
  KeyRound,
  Loader2,
  MapPin,
  Plus,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type { AuthUser, District, Project, SystemRole, Taluka, Village } from '../../types/mis';

interface StaffMember {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: SystemRole;
  designation: string | null;
  isReportingOfficer: boolean;
  reportingToId: string | null;
  reportingToName: string | null;
  isActive: boolean;
  assignmentCount: number;
}

interface AssignmentItem {
  id: string;
  userId: string;
  userName: string;
  userRole: string;
  projectId: string | null;
  projectCode: string | null;
  projectName: string | null;
  districtName: string | null;
  talukaName: string | null;
  villageName: string | null;
  canView: boolean;
  canSubmit: boolean;
  canVerify: boolean;
}

const ASSIGNABLE_ROLES: { value: SystemRole; label: string }[] = [
  { value: 'DIRECTOR', label: 'Director / Project Director' },
  { value: 'PROGRAM_MANAGER', label: 'Program Manager' },
  { value: 'PROJECT_COORDINATOR', label: 'Project Coordinator' },
  { value: 'FIELD_COORDINATOR', label: 'Field Coordinator' },
  { value: 'FIELD_STAFF', label: 'Field Staff' },
  { value: 'VOLUNTEER', label: 'Volunteer' },
  { value: 'ACCOUNTANT', label: 'Accountant (Finance)' },
  { value: 'FINANCE_HEAD', label: 'Finance Head (Finance)' },
  { value: 'NGO_ADMIN', label: 'NGO Admin' },
];

export const StaffView: React.FC<{
  currentUserId?: string;
  onImpersonateStaff?: (user: AuthUser, token: string) => void;
}> = ({ currentUserId, onImpersonateStaff }) => {
  const [tab, setTab] = useState<'directory' | 'hierarchy' | 'assignments'>('directory');
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [assignments, setAssignments] = useState<AssignmentItem[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [districts, setDistricts] = useState<District[]>([]);
  const [talukas, setTalukas] = useState<Taluka[]>([]);
  const [villages, setVillages] = useState<Village[]>([]);
  const [loading, setLoading] = useState(true);
  const [impersonatingId, setImpersonatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [resetTarget, setResetTarget] = useState<StaffMember | null>(null);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [showResetPw, setShowResetPw] = useState(false);
  const [savingResetPw, setSavingResetPw] = useState(false);

  const [showCreateStaff, setShowCreateStaff] = useState(false);
  const [savingStaff, setSavingStaff] = useState(false);
  const [staffForm, setStaffForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    password: '',
    role: 'FIELD_STAFF' as SystemRole,
    designation: '',
    isReportingOfficer: false,
    reportingToId: '',
  });

  const [savingAssign, setSavingAssign] = useState(false);
  const [assignForm, setAssignForm] = useState({
    userId: '',
    projectId: '',
    districtId: '',
    talukaId: '',
    villageId: '',
    canView: true,
    canSubmit: true,
    canVerify: false,
  });

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [sRes, aRes, pRes, gRes] = await Promise.all([
        apiFetch<{ staff: StaffMember[] }>('/api/staff'),
        apiFetch<{ assignments: AssignmentItem[] }>('/api/assignments'),
        apiFetch<{ projects: Project[] }>('/api/projects'),
        apiFetch<{ districts: District[]; talukas: Taluka[]; villages: Village[] }>('/api/geography'),
      ]);
      setStaff(sRes.staff);
      setAssignments(aRes.assignments);
      setProjects(pRes.projects);
      setDistricts(gRes.districts);
      setTalukas(gRes.talukas);
      setVillages(gRes.villages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load staff data');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleImpersonate(member: StaffMember) {
    if (!onImpersonateStaff) return;
    setImpersonatingId(member.id);
    setError(null);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/impersonate', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: member.id }),
      });
      onImpersonateStaff(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch to Staff View');
    } finally {
      setImpersonatingId(null);
    }
  }

  async function handleCreateStaff(e: React.FormEvent) {
    e.preventDefault();
    setSavingStaff(true);
    setError(null);
    try {
      await apiFetch('/api/staff', {
        method: 'POST',
        body: JSON.stringify({
          ...staffForm,
          reportingToId: staffForm.reportingToId || null,
        }),
      });
      setShowCreateStaff(false);
      setStaffForm({
        fullName: '',
        email: '',
        phone: '',
        password: '',
        role: 'FIELD_STAFF',
        designation: '',
        isReportingOfficer: false,
        reportingToId: '',
      });
      window.dispatchEvent(new Event('impactmis:flush-cloud-backup'));
      setNotice('Staff account created and backed up.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create staff account');
    } finally {
      setSavingStaff(false);
    }
  }

  async function handleResetStaffPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    const cleanPw = resetNewPassword.trim();
    if (cleanPw.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    setSavingResetPw(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/staff/${resetTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ newPassword: cleanPw, isActive: true }),
      });
      window.dispatchEvent(new Event('impactmis:flush-cloud-backup'));
      setNotice(`Password updated for ${resetTarget.fullName} (${resetTarget.email}).`);
      setResetTarget(null);
      setResetNewPassword('');
      setShowResetPw(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset staff password');
    } finally {
      setSavingResetPw(false);
    }
  }

  async function handleUpdateStaff(
    id: string,
    patch: { isReportingOfficer?: boolean; reportingToId?: string | null; isActive?: boolean }
  ) {
    setError(null);
    try {
      await apiFetch(`/api/staff/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update staff member');
    }
  }

  async function handleCreateAssignment(e: React.FormEvent) {
    e.preventDefault();
    setSavingAssign(true);
    setError(null);
    try {
      await apiFetch('/api/assignments', {
        method: 'POST',
        body: JSON.stringify({
          userId: assignForm.userId,
          projectId: assignForm.projectId || null,
          districtId: assignForm.districtId || null,
          talukaId: assignForm.talukaId || null,
          villageId: assignForm.villageId || null,
          canView: assignForm.canView,
          canSubmit: assignForm.canSubmit,
          canVerify: assignForm.canVerify,
        }),
      });
      setAssignForm({
        userId: '',
        projectId: '',
        districtId: '',
        talukaId: '',
        villageId: '',
        canView: true,
        canSubmit: true,
        canVerify: false,
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to assign project/area');
    } finally {
      setSavingAssign(false);
    }
  }

  async function handleDeleteAssignment(id: string) {
    setError(null);
    try {
      await apiFetch(`/api/assignments/${id}`, { method: 'DELETE' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove assignment');
    }
  }

  const reportingOfficers = staff.filter((s) => s.isReportingOfficer && s.isActive);
  const filteredTalukas = assignForm.districtId
    ? talukas.filter((t) => t.districtId === assignForm.districtId)
    : talukas;
  const filteredVillages = assignForm.talukaId
    ? villages.filter((v) => v.talukaId === assignForm.talukaId)
    : assignForm.districtId
      ? villages.filter((v) => v.districtId === assignForm.districtId)
      : villages;

  const renderTreeNodes = (parentId: string | null, depth = 0): React.ReactNode => {
    const children = staff.filter((s) => s.reportingToId === parentId);
    if (children.length === 0) return null;
    return (
      <div className={depth > 0 ? 'ml-6 border-l-2 border-emerald-200 pl-4 space-y-2.5' : 'space-y-3'}>
        {children.map((member) => (
          <div key={member.id} className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-100 bg-white px-4 py-3 shadow-xs">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-emerald-950">{member.fullName}</span>
                  <span className="text-xs text-slate-600">
                    {member.designation || member.role.replaceAll('_', ' ')}
                  </span>
                  {member.isReportingOfficer && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                      · <ShieldCheck className="h-3.5 w-3.5" />
                      Reporting Officer
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">
                  {member.email} · {member.assignmentCount} area assignments
                </div>
              </div>
              <div className="flex items-center gap-2">
                {member.isActive && member.id !== currentUserId && onImpersonateStaff && (
                  <button
                    type="button"
                    disabled={impersonatingId === member.id}
                    onClick={() => void handleImpersonate(member)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 transition-colors"
                  >
                    {impersonatingId === member.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                    View as Staff
                  </button>
                )}
                <span className="text-xs font-mono text-emerald-700 font-semibold">
                  {member.isActive ? 'Active' : 'Inactive'}
                </span>
              </div>
            </div>
            {renderTreeNodes(member.id, depth + 1)}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Staff, Reporting Hierarchy &amp; Isolation</h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">
            Manage NGO staff accounts, designate Reporting Officers, enforce village isolation, and preview Staff View.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreateStaff(true)}
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-emerald-950 hover:bg-emerald-400 whitespace-nowrap shrink-0 transition-colors"
        >
          <UserPlus className="h-4 w-4" />
          Add Staff Account
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
          {error}
        </div>
      )}

      {notice && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-medium text-emerald-800">
          {notice}
        </div>
      )}

      {resetTarget && (
        <form
          onSubmit={handleResetStaffPassword}
          className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 flex flex-wrap items-end justify-between gap-3"
        >
          <div className="space-y-1 flex-1 min-w-[220px]">
            <label htmlFor="staff-reset-pw" className="block text-xs font-bold text-emerald-950">
              Reset Password for {resetTarget.fullName} ({resetTarget.email})
            </label>
            <div className="relative max-w-md">
              <input
                id="staff-reset-pw"
                type={showResetPw ? 'text' : 'password'}
                required
                minLength={8}
                placeholder="Enter new password (min 8 characters)"
                value={resetNewPassword}
                onChange={(e) => setResetNewPassword(e.target.value)}
                className="w-full rounded-xl border border-emerald-200 bg-white py-2 pl-3 pr-10 text-sm"
              />
              <button
                type="button"
                aria-label={showResetPw ? 'Hide password' : 'Show password'}
                onClick={() => setShowResetPw((prev) => !prev)}
                className="absolute right-3 top-2.5 text-emerald-700/70 hover:text-emerald-950"
              >
                {showResetPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setResetTarget(null);
                setResetNewPassword('');
                setShowResetPw(false);
              }}
              className="rounded-xl border border-emerald-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingResetPw || resetNewPassword.trim().length < 8}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              {savingResetPw && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save New Password
            </button>
          </div>
        </form>
      )}

      <div className="flex flex-wrap gap-2 border-b border-emerald-200/70 pb-2.5">
        {[
          { id: 'directory' as const, label: `Staff Directory (${staff.length})` },
          { id: 'hierarchy' as const, label: 'Reporting Hierarchy Tree' },
          { id: 'assignments' as const, label: `Project & Village Assignments (${assignments.length})` },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`rounded-xl px-4 py-2 text-sm font-semibold transition-colors whitespace-nowrap ${
              tab === item.id
                ? 'bg-emerald-700 text-white shadow-xs'
                : 'text-emerald-900/75 hover:bg-emerald-100/70 hover:text-emerald-950'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="text-sm text-slate-500">Loading staff records...</div>
      ) : tab === 'directory' ? (
        <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs uppercase text-emerald-900">
              <tr>
                <th className="px-4 py-3 font-semibold">Staff Member</th>
                <th className="px-4 py-3 font-semibold">Role &amp; Designation</th>
                <th className="px-4 py-3 font-semibold">Reporting Officer</th>
                <th className="px-4 py-3 font-semibold">Reports To</th>
                <th className="px-4 py-3 font-semibold text-right">Areas</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold text-right">Staff View</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-emerald-50">
              {staff.map((m) => (
                <tr key={m.id} className="hover:bg-emerald-50/35 transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-emerald-950">{m.fullName}</div>
                    <div className="text-xs text-slate-500">{m.email}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-xs font-semibold text-emerald-900">
                      {m.role.replaceAll('_', ' ')}
                    </div>
                    {m.designation && (
                      <div className="text-xs text-slate-500">{m.designation}</div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={m.isReportingOfficer}
                        onChange={(e) =>
                          handleUpdateStaff(m.id, { isReportingOfficer: e.target.checked })
                        }
                        className="h-4 w-4 rounded border-emerald-300 text-emerald-700"
                      />
                      <span>Designate Officer</span>
                    </label>
                  </td>
                  <td className="px-4 py-3">
                    <select
                      aria-label={`Reporting officer for ${m.fullName}`}
                      value={m.reportingToId ?? ''}
                      onChange={(e) =>
                        handleUpdateStaff(m.id, {
                          reportingToId: e.target.value || null,
                        })
                      }
                      className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-950"
                    >
                      <option value="">None (Top Level)</option>
                      {reportingOfficers
                        .filter((o) => o.id !== m.id)
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.fullName} ({o.role.replaceAll('_', ' ')})
                          </option>
                        ))}
                    </select>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums font-semibold text-emerald-900">
                    {m.assignmentCount}
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => handleUpdateStaff(m.id, { isActive: !m.isActive })}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold border ${
                        m.isActive
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-slate-100 text-slate-600'
                      }`}
                    >
                      {m.isActive ? 'Active' : 'Inactive'}
                    </button>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setResetTarget(m);
                          setResetNewPassword('');
                          setShowResetPw(false);
                          setNotice(null);
                          setError(null);
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 whitespace-nowrap"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        Reset Password
                      </button>
                      {m.isActive && m.id !== currentUserId && onImpersonateStaff ? (
                        <button
                          type="button"
                          disabled={impersonatingId === m.id}
                          onClick={() => void handleImpersonate(m)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-700 hover:text-white transition-colors whitespace-nowrap"
                        >
                          {impersonatingId === m.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                          View as Staff
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400 px-1">
                          {m.id === currentUserId ? 'Current' : '—'}
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : tab === 'hierarchy' ? (
        <div className="rounded-2xl border border-emerald-100 bg-emerald-50/40 p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
            <GitBranch className="h-4 w-4 text-emerald-700" />
            Organizational Reporting Tree (Subordinate Verification Chain)
          </div>
          {renderTreeNodes(null) ?? (
            <p className="text-sm text-slate-500">No hierarchy nodes found.</p>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateAssignment}
            className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-4"
          >
            <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
              <MapPin className="h-4 w-4 text-emerald-700" />
              Assign Project / Village Area (Strict Isolation)
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
              <select
                required
                aria-label="Select Staff Member"
                value={assignForm.userId}
                onChange={(e) => setAssignForm({ ...assignForm, userId: e.target.value })}
                className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select Staff *</option>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.fullName} ({s.role.replaceAll('_', ' ')})
                  </option>
                ))}
              </select>

              <select
                aria-label="Select Project"
                value={assignForm.projectId}
                onChange={(e) => setAssignForm({ ...assignForm, projectId: e.target.value })}
                className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
              >
                <option value="">Any / Select Project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Select District"
                value={assignForm.districtId}
                onChange={(e) =>
                  setAssignForm({
                    ...assignForm,
                    districtId: e.target.value,
                    talukaId: '',
                    villageId: '',
                  })
                }
                className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
              >
                <option value="">District (Optional)</option>
                {districts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Select Taluka"
                value={assignForm.talukaId}
                onChange={(e) =>
                  setAssignForm({ ...assignForm, talukaId: e.target.value, villageId: '' })
                }
                className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
              >
                <option value="">Taluka (Optional)</option>
                {filteredTalukas.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Select Village"
                value={assignForm.villageId}
                onChange={(e) => setAssignForm({ ...assignForm, villageId: e.target.value })}
                className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
              >
                <option value="">Village (Optional)</option>
                {filteredVillages.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
              <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700">
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={assignForm.canView}
                    onChange={(e) => setAssignForm({ ...assignForm, canView: e.target.checked })}
                  />
                  Can View
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={assignForm.canSubmit}
                    onChange={(e) => setAssignForm({ ...assignForm, canSubmit: e.target.checked })}
                  />
                  Can Submit Field Data
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={assignForm.canVerify}
                    onChange={(e) => setAssignForm({ ...assignForm, canVerify: e.target.checked })}
                  />
                  Can Verify
                </label>
              </div>
              <button
                type="submit"
                disabled={savingAssign}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap transition-colors"
              >
                {savingAssign ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                Assign Access
              </button>
            </div>
          </form>

          <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs uppercase text-emerald-900">
                <tr>
                  <th className="px-4 py-3 font-semibold">Staff Member</th>
                  <th className="px-4 py-3 font-semibold">Project</th>
                  <th className="px-4 py-3 font-semibold">Geographic Scope</th>
                  <th className="px-4 py-3 font-semibold">Permissions</th>
                  <th className="px-4 py-3 font-semibold text-right">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-emerald-50">
                {assignments.map((a) => (
                  <tr key={a.id} className="hover:bg-emerald-50/35">
                    <td className="px-4 py-3">
                      <div className="font-medium text-emerald-950">{a.userName}</div>
                      <div className="text-xs text-slate-500">{a.userRole.replaceAll('_', ' ')}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {a.projectName ? `${a.projectCode} · ${a.projectName}` : 'All / Area-only'}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {[a.villageName, a.talukaName, a.districtName].filter(Boolean).join(', ') ||
                        'Project-wide'}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {[
                        a.canView ? 'View' : null,
                        a.canSubmit ? 'Submit' : null,
                        a.canVerify ? 'Verify' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        aria-label={`Remove assignment for ${a.userName}`}
                        onClick={() => handleDeleteAssignment(a.id)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showCreateStaff && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-2xl border border-emerald-100 bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-emerald-100 pb-3">
              <h2 className="text-lg font-bold text-emerald-950">Create Staff Account</h2>
              <button
                type="button"
                aria-label="Close staff modal"
                onClick={() => setShowCreateStaff(false)}
                className="p-1 text-slate-400 hover:text-emerald-900"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleCreateStaff} className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="st-name" className="text-xs font-medium text-slate-700">
                    Full Name *
                  </label>
                  <input
                    id="st-name"
                    required
                    value={staffForm.fullName}
                    onChange={(e) => setStaffForm({ ...staffForm, fullName: e.target.value })}
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="st-email" className="text-xs font-medium text-slate-700">
                    Email *
                  </label>
                  <input
                    id="st-email"
                    type="email"
                    required
                    value={staffForm.email}
                    onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })}
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="st-role" className="text-xs font-medium text-slate-700">
                    System Role *
                  </label>
                  <select
                    id="st-role"
                    value={staffForm.role}
                    onChange={(e) =>
                      setStaffForm({ ...staffForm, role: e.target.value as SystemRole })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
                  >
                    {ASSIGNABLE_ROLES.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="st-desig" className="text-xs font-medium text-slate-700">
                    Designation Title
                  </label>
                  <input
                    id="st-desig"
                    value={staffForm.designation}
                    onChange={(e) => setStaffForm({ ...staffForm, designation: e.target.value })}
                    placeholder="e.g. Taluka Coordinator"
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="st-pass" className="text-xs font-medium text-slate-700">
                    Password (min 8 chars) *
                  </label>
                  <input
                    id="st-pass"
                    type="password"
                    required
                    minLength={8}
                    value={staffForm.password}
                    onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })}
                    className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="st-mgr" className="text-xs font-medium text-slate-700">
                    Reports To (Officer)
                  </label>
                  <select
                    id="st-mgr"
                    value={staffForm.reportingToId}
                    onChange={(e) => setStaffForm({ ...staffForm, reportingToId: e.target.value })}
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">None</option>
                    {reportingOfficers.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.fullName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 pt-1 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={staffForm.isReportingOfficer}
                  onChange={(e) =>
                    setStaffForm({ ...staffForm, isReportingOfficer: e.target.checked })
                  }
                />
                Designate as Reporting Officer (can verify subordinate submissions)
              </label>

              <div className="flex justify-end gap-2 pt-3 border-t border-emerald-100">
                <button
                  type="button"
                  onClick={() => setShowCreateStaff(false)}
                  className="rounded-xl border border-emerald-200 px-4 py-2 text-sm font-medium text-emerald-900 hover:bg-emerald-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingStaff}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  {savingStaff && <Loader2 className="h-4 w-4 animate-spin" />}
                  Create Staff
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  FolderPlus,
  Loader2,
  Lock,
  MapPin,
  Pencil,
  Plus,
  Target,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { downloadMasterTemplate, type MasterSheetKind } from '../../utils/projectsBulkExcel';
import { formatDateDDMMYYYY } from '../../utils/dateFormat';
import { DateInputDDMMYYYY } from '../common/DateInputDDMMYYYY';
import { ProjectsBulkImportModal } from './ProjectsBulkImportModal';
import {
  LEADERSHIP_ROLES,
  type Activity,
  type AuthUser,
  type District,
  type IndicatorLevel,
  type Project,
  type Taluka,
  type TargetItem,
  type Village,
} from '../../types/mis';

export const ProjectsView: React.FC<{ user: AuthUser }> = ({ user }) => {
  const canEdit = LEADERSHIP_ROLES.includes(user.role);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [targets, setTargets] = useState<TargetItem[]>([]);
  const [districts, setDistricts] = useState<District[]>([]);
  const [talukas, setTalukas] = useState<Taluka[]>([]);
  const [villages, setVillages] = useState<Village[]>([]);
  const [unrestricted, setUnrestricted] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<'projects' | 'targets' | 'geography'>('projects');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [updatingActivity, setUpdatingActivity] = useState(false);
  const [updatingTarget, setUpdatingTarget] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [bulkModalKind, setBulkModalKind] = useState<MasterSheetKind | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{
    type: 'project' | 'activity' | 'target';
    id: string;
    label: string;
  } | null>(null);
  const [editingActivity, setEditingActivity] = useState<{
    id: string;
    projectId: string;
    name: string;
    unit: string;
    category: IndicatorLevel;
  } | null>(null);
  const [editingTarget, setEditingTarget] = useState<{
    id: string;
    projectId: string;
    activityId: string;
    villageId: string;
    geoLevel: 'VILLAGE' | 'TALUKA' | 'DISTRICT' | 'STATE';
    level: IndicatorLevel;
    title: string;
    unit: string;
    targetQuantity: string;
    targetBeneficiaries: string;
    periodStart: string;
    periodEnd: string;
  } | null>(null);

  const [projForm, setProjForm] = useState({
    code: '',
    name: '',
    sector: 'WASH',
    donorName: '',
    totalBudget: '',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
  });

  const [actForm, setActForm] = useState({
    projectId: '',
    code: '',
    name: '',
    unit: 'Households',
    category: 'OUTPUT' as IndicatorLevel,
  });

  const [tgtForm, setTgtForm] = useState({
    projectId: '',
    activityId: '',
    villageId: '',
    geoLevel: 'VILLAGE' as 'VILLAGE' | 'TALUKA' | 'DISTRICT' | 'STATE',
    level: 'OUTPUT' as IndicatorLevel,
    title: '',
    unit: 'Beneficiaries',
    targetQuantity: '',
    targetBeneficiaries: '',
    periodStart: '2026-01-01',
    periodEnd: '2026-12-31',
  });

  const [geoLevel, setGeoLevel] = useState<'DISTRICT' | 'TALUKA' | 'VILLAGE'>('VILLAGE');
  const [geoForm, setGeoForm] = useState({
    name: '',
    state: 'Maharashtra',
    districtId: '',
    talukaId: '',
    latitude: '18.42',
    longitude: '73.68',
    population: '',
    totalHouseholds: '',
  });

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [pRes, aRes, tRes, gRes] = await Promise.all([
        apiFetch<{ projects: Project[]; unrestricted: boolean }>('/api/projects'),
        apiFetch<{ activities: Activity[] }>('/api/activities'),
        apiFetch<{ targets: TargetItem[] }>('/api/targets'),
        apiFetch<{
          districts: District[];
          talukas: Taluka[];
          villages: Village[];
          unrestricted: boolean;
        }>('/api/geography'),
      ]);
      setProjects(pRes.projects);
      setActivities(aRes.activities);
      setTargets(tRes.targets);
      setDistricts(gRes.districts);
      setTalukas(gRes.talukas);
      setVillages(gRes.villages);
      setUnrestricted(pRes.unrestricted && gRes.unrestricted);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load projects & areas');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          ...projForm,
          totalBudget: Number(projForm.totalBudget || 0),
        }),
      });
      setProjForm({
        code: '',
        name: '',
        sector: 'WASH',
        donorName: '',
        totalBudget: '',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create project');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateActivity(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/activities', {
        method: 'POST',
        body: JSON.stringify(actForm),
      });
      setActForm({
        projectId: '',
        code: '',
        name: '',
        unit: 'Households',
        category: 'OUTPUT',
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create activity');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateTarget(e: React.FormEvent) {
    e.preventDefault();
    if (tgtForm.periodStart && tgtForm.periodEnd && tgtForm.periodEnd < tgtForm.periodStart) {
      setError('Target "Period To" date must be on or after "Period From" date.');
      return;
    }
    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiFetch('/api/targets', {
        method: 'POST',
        body: JSON.stringify({
          ...tgtForm,
          activityId: tgtForm.activityId || null,
          villageId: tgtForm.villageId || null,
          targetQuantity: Number(tgtForm.targetQuantity || 0),
          targetBeneficiaries: Number(tgtForm.targetBeneficiaries || 0),
        }),
      });
      const createdTitle = tgtForm.title.trim();
      setTgtForm({
        projectId: '',
        activityId: '',
        villageId: '',
        geoLevel: 'VILLAGE',
        level: 'OUTPUT',
        title: '',
        unit: 'Beneficiaries',
        targetQuantity: '',
        targetBeneficiaries: '',
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
      });
      setSuccessMsg(`Indicator target "${createdTitle}" saved & live-synced to Field Default Form.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create target');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateGeo(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/geography', {
        method: 'POST',
        body: JSON.stringify({
          level: geoLevel,
          ...geoForm,
        }),
      });
      setGeoForm({ ...geoForm, name: '', population: '', totalHouseholds: '' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save location');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDelete) return;
    setDeleting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const endpoint =
        confirmDelete.type === 'project'
          ? `/api/projects/${encodeURIComponent(confirmDelete.id)}`
          : confirmDelete.type === 'activity'
            ? `/api/activities/${encodeURIComponent(confirmDelete.id)}`
            : `/api/targets/${encodeURIComponent(confirmDelete.id)}`;

      await apiFetch(endpoint, { method: 'DELETE' });

      if (confirmDelete.type === 'project') {
        if (actForm.projectId === confirmDelete.id) {
          setActForm((prev) => ({ ...prev, projectId: '' }));
        }
        if (tgtForm.projectId === confirmDelete.id) {
          setTgtForm((prev) => ({ ...prev, projectId: '', activityId: '' }));
        }
        setSuccessMsg(`Project "${confirmDelete.label}" deleted successfully.`);
      } else if (confirmDelete.type === 'activity') {
        if (tgtForm.activityId === confirmDelete.id) {
          setTgtForm((prev) => ({ ...prev, activityId: '' }));
        }
        setSuccessMsg(`Activity "${confirmDelete.label}" deleted successfully.`);
      } else {
        if (editingTarget?.id === confirmDelete.id) {
          setEditingTarget(null);
        }
        window.dispatchEvent(new Event('impactmis:flush-cloud-backup'));
        setSuccessMsg(`Indicator target "${confirmDelete.label}" deleted successfully.`);
      }

      setConfirmDelete(null);
      await loadAll();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to delete ${confirmDelete.type}`
      );
      setConfirmDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  async function handleUpdateActivity(e: React.FormEvent) {
    e.preventDefault();
    if (!editingActivity) return;
    setUpdatingActivity(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiFetch(`/api/activities/${encodeURIComponent(editingActivity.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          projectId: editingActivity.projectId,
          name: editingActivity.name,
          unit: editingActivity.unit,
          category: editingActivity.category,
        }),
      });
      const updatedName = editingActivity.name.trim();
      setEditingActivity(null);
      setSuccessMsg(`Activity "${updatedName}" updated successfully.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update activity');
    } finally {
      setUpdatingActivity(false);
    }
  }

  async function handleUpdateTarget(e: React.FormEvent) {
    e.preventDefault();
    if (!editingTarget) return;
    if (
      editingTarget.periodStart &&
      editingTarget.periodEnd &&
      editingTarget.periodEnd < editingTarget.periodStart
    ) {
      setError('Target "Period To" date must be on or after "Period From" date.');
      return;
    }
    setUpdatingTarget(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiFetch(`/api/targets/${encodeURIComponent(editingTarget.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          projectId: editingTarget.projectId,
          activityId: editingTarget.activityId || null,
          villageId: editingTarget.villageId || null,
          geoLevel: editingTarget.geoLevel,
          level: editingTarget.level,
          title: editingTarget.title,
          unit: editingTarget.unit,
          targetQuantity: Number(editingTarget.targetQuantity || 0),
          targetBeneficiaries: Number(editingTarget.targetBeneficiaries || 0),
          periodStart: editingTarget.periodStart,
          periodEnd: editingTarget.periodEnd,
        }),
      });
      const updatedTitle = editingTarget.title.trim();
      setEditingTarget(null);
      setSuccessMsg(`Indicator target "${updatedTitle}" updated & live-synced to Field Default Form.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update indicator target');
    } finally {
      setUpdatingTarget(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm">
        <h1 className="text-2xl font-bold text-white">Projects, Targets &amp; Operational Villages</h1>
        <p className="text-sm text-emerald-200/90 mt-0.5">
          {unrestricted
            ? 'Full organization visibility across all projects, activities, targets, and villages.'
            : 'Area isolation active: you only see projects and villages explicitly assigned to you.'}
        </p>
      </div>

      {!unrestricted && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 shadow-xs">
          <Lock className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
          <div>
            <span className="font-semibold">Area Isolation Enforced:</span> Showing{' '}
            <span className="font-semibold tabular-nums">{projects.length}</span> assigned project(s) and{' '}
            <span className="font-semibold tabular-nums">{villages.length}</span> assigned village(s).
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {successMsg && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-900">
          {successMsg}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-200/70 pb-3">
        <div className="flex flex-wrap gap-2">
          {[
            { id: 'projects' as const, label: `Projects & Activities (${projects.length})` },
            { id: 'targets' as const, label: `Indicators & Targets (${targets.length})` },
            { id: 'geography' as const, label: `Assigned Villages (${villages.length})` },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`rounded-xl px-4 py-2 text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                tab === t.id
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'text-emerald-900/75 hover:bg-emerald-100/70 hover:text-emerald-950'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => downloadMasterTemplate(tab)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 transition-colors cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-emerald-700" />
              {tab === 'projects'
                ? 'Projects Template (.xlsx)'
                : tab === 'targets'
                  ? 'Targets Template (.xlsx)'
                  : 'Villages Template (.xlsx)'}
            </button>
            <button
              type="button"
              onClick={() => setBulkModalKind(tab)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 transition-colors cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload Excel / CSV
            </button>
          </div>
        )}
      </div>

      {canEdit && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-emerald-200/80 bg-emerald-50/70 px-4 py-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <FileSpreadsheet className="h-5 w-5 text-emerald-700 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-xs font-bold text-emerald-950">
                Excel Templates &amp; Bulk Upload for All 3 Sheets (No Manual Entry Needed)
              </div>
              <div className="text-xs text-emerald-800/85">
                Download individual templates or the combined 3-sheet master workbook, fill in Excel, and upload directly.
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => downloadMasterTemplate('projects')}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100/70 transition-colors cursor-pointer"
            >
              <Download className="h-3 w-3 text-emerald-700" />
              Projects &amp; Activities
            </button>
            <button
              type="button"
              onClick={() => downloadMasterTemplate('targets')}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100/70 transition-colors cursor-pointer"
            >
              <Download className="h-3 w-3 text-emerald-700" />
              Indicators &amp; Targets
            </button>
            <button
              type="button"
              onClick={() => downloadMasterTemplate('geography')}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100/70 transition-colors cursor-pointer"
            >
              <Download className="h-3 w-3 text-emerald-700" />
              Assigned Villages
            </button>
            <button
              type="button"
              onClick={() => downloadMasterTemplate('all')}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-700 bg-emerald-950 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-900 transition-colors cursor-pointer"
            >
              <Download className="h-3 w-3 text-emerald-300" />
              All 3 Sheets (.xlsx)
            </button>
            <button
              type="button"
              onClick={() => setBulkModalKind('all')}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-800 transition-colors cursor-pointer"
            >
              <Upload className="h-3 w-3" />
              Upload Data
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">Loading workspace projects...</div>
      ) : tab === 'projects' ? (
        <div className="space-y-6">
          {canEdit && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <form
                onSubmit={handleCreateProject}
                className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3"
              >
                <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                  <FolderPlus className="h-4 w-4 text-emerald-700" />
                  Create New Project
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <input
                    required
                    placeholder="Code (e.g. EDU-2026)"
                    value={projForm.code}
                    onChange={(e) => setProjForm({ ...projForm, code: e.target.value })}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    required
                    placeholder="Project Name *"
                    value={projForm.name}
                    onChange={(e) => setProjForm({ ...projForm, name: e.target.value })}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    placeholder="Sector (WASH, Health...)"
                    value={projForm.sector}
                    onChange={(e) => setProjForm({ ...projForm, sector: e.target.value })}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    placeholder="Donor Name"
                    value={projForm.donorName}
                    onChange={(e) => setProjForm({ ...projForm, donorName: e.target.value })}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="number"
                    placeholder="Budget (INR)"
                    value={projForm.totalBudget}
                    onChange={(e) => setProjForm({ ...projForm, totalBudget: e.target.value })}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
                  >
                    {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                    Add Project
                  </button>
                </div>
              </form>

              <form
                onSubmit={handleCreateActivity}
                className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3"
              >
                <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                  <Plus className="h-4 w-4 text-emerald-700" />
                  Add Project Activity
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <select
                    required
                    value={actForm.projectId}
                    onChange={(e) => setActForm({ ...actForm, projectId: e.target.value })}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Select Project *</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} — {p.name}
                      </option>
                    ))}
                  </select>
                  <input
                    required
                    placeholder="Activity Name *"
                    value={actForm.name}
                    onChange={(e) => setActForm({ ...actForm, name: e.target.value })}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    placeholder="Unit (Sessions, Households)"
                    value={actForm.unit}
                    onChange={(e) => setActForm({ ...actForm, unit: e.target.value })}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <select
                    value={actForm.category}
                    onChange={(e) =>
                      setActForm({ ...actForm, category: e.target.value as IndicatorLevel })
                    }
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="INPUT">INPUT</option>
                    <option value="ACTIVITY">ACTIVITY</option>
                    <option value="OUTPUT">OUTPUT</option>
                    <option value="OUTCOME">OUTCOME</option>
                    <option value="IMPACT">IMPACT</option>
                  </select>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-950 disabled:opacity-60 transition-colors"
                  >
                    Save Activity
                  </button>
                </div>
              </form>
            </div>
          )}

          <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs uppercase text-emerald-900">
                <tr>
                  <th className="px-4 py-3 font-semibold">Code</th>
                  <th className="px-4 py-3 font-semibold">Project Name</th>
                  <th className="px-4 py-3 font-semibold">Sector &amp; Donor</th>
                  <th className="px-4 py-3 font-semibold">Period</th>
                  <th className="px-4 py-3 font-semibold text-right">Budget (INR)</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  {canEdit && <th className="px-4 py-3 font-semibold text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {projects.length === 0 ? (
                  <tr>
                    <td colSpan={canEdit ? 7 : 6} className="px-4 py-6 text-center text-slate-500">
                      No projects assigned to your account.
                    </td>
                  </tr>
                ) : (
                  projects.map((p) => (
                    <tr key={p.id} className="hover:bg-emerald-50/30 transition-colors">
                      <td className="px-4 py-3 font-mono text-xs font-semibold text-teal-800">
                        {p.code}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">{p.name}</td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {[p.sector, p.donorName].filter(Boolean).join(' · ') || '—'}
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums text-slate-600">
                        {formatDateDDMMYYYY(p.startDate)} → {p.endDate ? formatDateDDMMYYYY(p.endDate) : 'Ongoing'}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-medium text-slate-800">
                        {p.totalBudget.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium text-emerald-700">{p.status}</td>
                      {canEdit && (
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            aria-label={`Delete project ${p.name}`}
                            onClick={() =>
                              setConfirmDelete({
                                type: 'project',
                                id: p.id,
                                label: `${p.code} — ${p.name}`,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50/70 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 transition-colors"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete
                          </button>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
            <div className="border-b border-emerald-100 bg-emerald-50/70 px-4 py-2.5 text-xs font-bold uppercase text-emerald-900">
              Configured Activities ({activities.length})
            </div>
            <table className="w-full text-left text-sm">
              <tbody className="divide-y divide-emerald-50">
                {activities.length === 0 ? (
                  <tr>
                    <td colSpan={canEdit ? 5 : 4} className="px-4 py-6 text-center text-slate-500">
                      No project activities configured yet.
                    </td>
                  </tr>
                ) : (
                  activities.map((a) => (
                    <tr key={a.id} className="hover:bg-emerald-50/30 transition-colors">
                      <td className="px-4 py-2.5 font-medium text-emerald-950">{a.name}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{a.projectName}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">Unit: {a.unit}</td>
                      <td className="px-4 py-2.5 text-xs font-semibold text-emerald-700">{a.category}</td>
                      {canEdit && (
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-label={`Edit activity ${a.name}`}
                              onClick={() =>
                                setEditingActivity({
                                  id: a.id,
                                  projectId: a.projectId,
                                  name: a.name,
                                  unit: a.unit,
                                  category: a.category,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 transition-colors"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Edit
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete activity ${a.name}`}
                              onClick={() =>
                                setConfirmDelete({
                                  type: 'activity',
                                  id: a.id,
                                  label: a.name,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50/70 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 transition-colors"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'targets' ? (
        <div className="space-y-6">
          {canEdit && (
            <form
              onSubmit={handleCreateTarget}
              className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3"
            >
              <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                <Target className="h-4 w-4 text-emerald-700" />
                Set Project / Activity Target
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                <select
                  required
                  value={tgtForm.projectId}
                  onChange={(e) => setTgtForm({ ...tgtForm, projectId: e.target.value })}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">Select Project *</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.name}
                    </option>
                  ))}
                </select>
                <select
                  value={tgtForm.activityId}
                  onChange={(e) => setTgtForm({ ...tgtForm, activityId: e.target.value })}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">All / Select Activity</option>
                  {activities
                    .filter((a) => !tgtForm.projectId || a.projectId === tgtForm.projectId)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
                <select
                  value={tgtForm.level}
                  onChange={(e) =>
                    setTgtForm({ ...tgtForm, level: e.target.value as IndicatorLevel })
                  }
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="ACTIVITY">ACTIVITY</option>
                  <option value="OUTPUT">OUTPUT</option>
                  <option value="OUTCOME">OUTCOME</option>
                  <option value="IMPACT">IMPACT</option>
                </select>
                <input
                  required
                  placeholder="Target Indicator Title *"
                  value={tgtForm.title}
                  onChange={(e) => setTgtForm({ ...tgtForm, title: e.target.value })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
                <select
                  aria-label="Target Geographic Level"
                  value={tgtForm.geoLevel}
                  onChange={(e) =>
                    setTgtForm({
                      ...tgtForm,
                      geoLevel: e.target.value as 'VILLAGE' | 'TALUKA' | 'DISTRICT' | 'STATE',
                    })
                  }
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="VILLAGE">Level: Village</option>
                  <option value="TALUKA">Level: Taluka</option>
                  <option value="DISTRICT">Level: District</option>
                  <option value="STATE">Level: State</option>
                </select>
                <select
                  aria-label="Target Operational Village"
                  value={tgtForm.villageId}
                  onChange={(e) => setTgtForm({ ...tgtForm, villageId: e.target.value })}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">All Operational Villages</option>
                  {villages.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.districtName})
                    </option>
                  ))}
                </select>
                <input
                  required
                  type="number"
                  placeholder="Target Quantity *"
                  value={tgtForm.targetQuantity}
                  onChange={(e) => setTgtForm({ ...tgtForm, targetQuantity: e.target.value })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  required
                  type="number"
                  placeholder="Target Beneficiaries *"
                  value={tgtForm.targetBeneficiaries}
                  onChange={(e) => setTgtForm({ ...tgtForm, targetBeneficiaries: e.target.value })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  placeholder="Unit (Households, Women)"
                  value={tgtForm.unit}
                  onChange={(e) => setTgtForm({ ...tgtForm, unit: e.target.value })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3 items-end">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="tgt-period-from"
                    className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800"
                  >
                    Period From *
                  </label>
                  <DateInputDDMMYYYY
                    id="tgt-period-from"
                    required
                    aria-label="Target Period From"
                    value={tgtForm.periodStart}
                    onChange={(iso) =>
                      setTgtForm((prev) => ({
                        ...prev,
                        periodStart: iso,
                        periodEnd:
                          prev.periodEnd && iso && prev.periodEnd < iso
                            ? iso
                            : prev.periodEnd,
                      }))
                    }
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-emerald-950"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="tgt-period-to"
                    className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800"
                  >
                    Period To *
                  </label>
                  <DateInputDDMMYYYY
                    id="tgt-period-to"
                    required
                    min={tgtForm.periodStart || undefined}
                    aria-label="Target Period To"
                    value={tgtForm.periodEnd}
                    onChange={(iso) => setTgtForm({ ...tgtForm, periodEnd: iso })}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-emerald-950"
                  />
                </div>
                <div className="flex md:justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="w-full md:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
                  >
                    {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                    Save Target
                  </button>
                </div>
              </div>
            </form>
          )}

          <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs uppercase text-emerald-900">
                <tr>
                  <th className="px-4 py-3 font-semibold">Indicator Target</th>
                  <th className="px-4 py-3 font-semibold">Project / Activity</th>
                  <th className="px-4 py-3 font-semibold">Level</th>
                  <th className="px-4 py-3 font-semibold text-right">Target Qty</th>
                  <th className="px-4 py-3 font-semibold text-right">Target Beneficiaries</th>
                  <th className="px-4 py-3 font-semibold">Period</th>
                  {canEdit && <th className="px-4 py-3 font-semibold text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-emerald-50">
                {targets.length === 0 ? (
                  <tr>
                    <td colSpan={canEdit ? 7 : 6} className="px-4 py-6 text-center text-slate-500">
                      No indicator targets configured yet.
                    </td>
                  </tr>
                ) : (
                  targets.map((t) => (
                    <tr key={t.id} className="hover:bg-emerald-50/30 transition-colors">
                      <td className="px-4 py-3 font-medium text-emerald-950">{t.title}</td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {t.projectName}
                        {t.activityName ? ` · ${t.activityName}` : ''}
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold text-emerald-700">
                        <div>{t.level}</div>
                        <div className="text-[11px] font-normal text-slate-500">
                          {t.geoLevel ?? 'VILLAGE'}
                          {t.villageName ? ` · ${t.villageName}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {t.targetQuantity.toLocaleString('en-IN')} {t.unit}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {t.targetBeneficiaries.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums text-slate-500 whitespace-nowrap">
                        {formatDateDDMMYYYY(t.periodStart)} → {formatDateDDMMYYYY(t.periodEnd)}
                      </td>
                      {canEdit && (
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              aria-label={`Edit target ${t.title}`}
                              onClick={() =>
                                setEditingTarget({
                                  id: t.id,
                                  projectId: t.projectId,
                                  activityId: t.activityId ?? '',
                                  villageId: t.villageId ?? '',
                                  geoLevel: t.geoLevel ?? 'VILLAGE',
                                  level: t.level,
                                  title: t.title,
                                  unit: t.unit,
                                  targetQuantity: String(t.targetQuantity),
                                  targetBeneficiaries: String(t.targetBeneficiaries),
                                  periodStart: t.periodStart,
                                  periodEnd: t.periodEnd,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 transition-colors cursor-pointer"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Edit
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete target ${t.title}`}
                              onClick={() =>
                                setConfirmDelete({
                                  type: 'target',
                                  id: t.id,
                                  label: t.title,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50/70 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 transition-colors cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {canEdit && (
            <form
              onSubmit={handleCreateGeo}
              className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                  <MapPin className="h-4 w-4 text-emerald-700" />
                  Add Geographic Location
                </div>
                <div className="flex gap-1">
                  {(['DISTRICT', 'TALUKA', 'VILLAGE'] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setGeoLevel(lvl)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                        geoLevel === lvl
                          ? 'bg-emerald-700 text-white'
                          : 'border border-emerald-200 text-emerald-800 hover:bg-emerald-50'
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                {(geoLevel === 'TALUKA' || geoLevel === 'VILLAGE') && (
                  <select
                    required
                    value={geoForm.districtId}
                    onChange={(e) =>
                      setGeoForm({ ...geoForm, districtId: e.target.value, talukaId: '' })
                    }
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Select District *</option>
                    {districts.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                )}
                {geoLevel === 'VILLAGE' && (
                  <select
                    required
                    value={geoForm.talukaId}
                    onChange={(e) => setGeoForm({ ...geoForm, talukaId: e.target.value })}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Select Taluka *</option>
                    {talukas
                      .filter((t) => !geoForm.districtId || t.districtId === geoForm.districtId)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                )}
                <input
                  required
                  placeholder={`${geoLevel} Name *`}
                  value={geoForm.name}
                  onChange={(e) => setGeoForm({ ...geoForm, name: e.target.value })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                {geoLevel === 'VILLAGE' && (
                  <>
                    <input
                      type="number"
                      step="0.0001"
                      placeholder="Latitude"
                      value={geoForm.latitude}
                      onChange={(e) => setGeoForm({ ...geoForm, latitude: e.target.value })}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                    <input
                      type="number"
                      step="0.0001"
                      placeholder="Longitude"
                      value={geoForm.longitude}
                      onChange={(e) => setGeoForm({ ...geoForm, longitude: e.target.value })}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </>
                )}
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
                >
                  Save {geoLevel}
                </button>
              </div>
            </form>
          )}

          <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs uppercase text-emerald-900">
                <tr>
                  <th className="px-4 py-3 font-semibold">Village</th>
                  <th className="px-4 py-3 font-semibold">Taluka</th>
                  <th className="px-4 py-3 font-semibold">District</th>
                  <th className="px-4 py-3 font-semibold text-right">Population</th>
                  <th className="px-4 py-3 font-semibold text-right">Households</th>
                  <th className="px-4 py-3 font-semibold text-right">Coordinates</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {villages.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      No villages assigned to your account.
                    </td>
                  </tr>
                ) : (
                  villages.map((v) => (
                    <tr key={v.id}>
                      <td className="px-4 py-3 font-medium text-slate-900">{v.name}</td>
                      <td className="px-4 py-3 text-slate-600">{v.talukaName}</td>
                      <td className="px-4 py-3 text-slate-600">{v.districtName}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-700">
                        {v.population?.toLocaleString('en-IN') ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-700">
                        {v.totalHouseholds?.toLocaleString('en-IN') ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-slate-500">
                        {v.latitude?.toFixed(3)}, {v.longitude?.toFixed(3)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* In-App Edit Project Activity Modal */}
      {editingActivity && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-activity-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/50 p-4 backdrop-blur-xs"
        >
          <form
            onSubmit={handleUpdateActivity}
            className="w-full max-w-md rounded-2xl border border-emerald-100 bg-white p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                  <Pencil className="h-4 w-4" />
                </div>
                <h2 id="edit-activity-title" className="text-base font-bold text-emerald-950">
                  Edit Project Activity
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close edit dialog"
                onClick={() => setEditingActivity(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-emerald-50 hover:text-emerald-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-emerald-900 mb-1">
                  Project *
                </label>
                <select
                  required
                  value={editingActivity.projectId}
                  onChange={(e) =>
                    setEditingActivity({ ...editingActivity, projectId: e.target.value })
                  }
                  className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-emerald-900 mb-1">
                  Activity Name *
                </label>
                <input
                  required
                  minLength={2}
                  value={editingActivity.name}
                  onChange={(e) =>
                    setEditingActivity({ ...editingActivity, name: e.target.value })
                  }
                  className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Unit
                  </label>
                  <input
                    value={editingActivity.unit}
                    onChange={(e) =>
                      setEditingActivity({ ...editingActivity, unit: e.target.value })
                    }
                    placeholder="Households, Sessions..."
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Logframe Category
                  </label>
                  <select
                    value={editingActivity.category}
                    onChange={(e) =>
                      setEditingActivity({
                        ...editingActivity,
                        category: e.target.value as IndicatorLevel,
                      })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  >
                    <option value="INPUT">INPUT</option>
                    <option value="ACTIVITY">ACTIVITY</option>
                    <option value="OUTPUT">OUTPUT</option>
                    <option value="OUTCOME">OUTCOME</option>
                    <option value="IMPACT">IMPACT</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={updatingActivity}
                onClick={() => setEditingActivity(null)}
                className="rounded-xl border border-emerald-200 bg-white px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-60 transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={updatingActivity}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
              >
                {updatingActivity && <Loader2 className="h-4 w-4 animate-spin" />}
                {updatingActivity ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* In-App Edit Indicator / Activity Target Modal */}
      {editingTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-target-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/50 p-4 backdrop-blur-xs"
        >
          <form
            onSubmit={handleUpdateTarget}
            className="w-full max-w-lg rounded-2xl border border-emerald-100 bg-white p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                  <Target className="h-4 w-4" />
                </div>
                <h2 id="edit-target-title" className="text-base font-bold text-emerald-950">
                  Edit Indicator / Activity Target
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close edit target dialog"
                onClick={() => setEditingTarget(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-emerald-50 hover:text-emerald-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Project *
                  </label>
                  <select
                    required
                    value={editingTarget.projectId}
                    onChange={(e) => {
                      const nextProjectId = e.target.value;
                      const stillValid = activities.some(
                        (a) => a.id === editingTarget.activityId && a.projectId === nextProjectId
                      );
                      setEditingTarget({
                        ...editingTarget,
                        projectId: nextProjectId,
                        activityId: stillValid ? editingTarget.activityId : '',
                      });
                    }}
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} — {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Activity
                  </label>
                  <select
                    value={editingTarget.activityId}
                    onChange={(e) =>
                      setEditingTarget({ ...editingTarget, activityId: e.target.value })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  >
                    <option value="">All / Project-Level</option>
                    {activities
                      .filter((a) => a.projectId === editingTarget.projectId)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Geographic Level
                  </label>
                  <select
                    value={editingTarget.geoLevel}
                    onChange={(e) =>
                      setEditingTarget({
                        ...editingTarget,
                        geoLevel: e.target.value as 'VILLAGE' | 'TALUKA' | 'DISTRICT' | 'STATE',
                      })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  >
                    <option value="VILLAGE">Village</option>
                    <option value="TALUKA">Taluka</option>
                    <option value="DISTRICT">District</option>
                    <option value="STATE">State</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Target Village (Optional)
                  </label>
                  <select
                    value={editingTarget.villageId}
                    onChange={(e) =>
                      setEditingTarget({ ...editingTarget, villageId: e.target.value })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  >
                    <option value="">All Operational Villages</option>
                    {villages.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.districtName})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Target Indicator Title *
                  </label>
                  <input
                    required
                    minLength={2}
                    value={editingTarget.title}
                    onChange={(e) =>
                      setEditingTarget({ ...editingTarget, title: e.target.value })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Indicator Type
                  </label>
                  <select
                    value={editingTarget.level}
                    onChange={(e) =>
                      setEditingTarget({
                        ...editingTarget,
                        level: e.target.value as IndicatorLevel,
                      })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  >
                    <option value="ACTIVITY">ACTIVITY</option>
                    <option value="OUTPUT">OUTPUT</option>
                    <option value="OUTCOME">OUTCOME</option>
                    <option value="IMPACT">IMPACT</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Target Qty *
                  </label>
                  <input
                    required
                    type="number"
                    min={0}
                    value={editingTarget.targetQuantity}
                    onChange={(e) =>
                      setEditingTarget({ ...editingTarget, targetQuantity: e.target.value })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Beneficiaries *
                  </label>
                  <input
                    required
                    type="number"
                    min={0}
                    value={editingTarget.targetBeneficiaries}
                    onChange={(e) =>
                      setEditingTarget({ ...editingTarget, targetBeneficiaries: e.target.value })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-emerald-900 mb-1">
                    Unit
                  </label>
                  <input
                    value={editingTarget.unit}
                    onChange={(e) =>
                      setEditingTarget({ ...editingTarget, unit: e.target.value })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="edit-tgt-period-from"
                    className="block text-xs font-semibold text-emerald-900 mb-1"
                  >
                    Period From *
                  </label>
                  <DateInputDDMMYYYY
                    id="edit-tgt-period-from"
                    required
                    aria-label="Edit Target Period From"
                    value={editingTarget.periodStart}
                    onChange={(iso) =>
                      setEditingTarget((prev) =>
                        prev
                          ? {
                              ...prev,
                              periodStart: iso,
                              periodEnd:
                                prev.periodEnd && iso && prev.periodEnd < iso
                                  ? iso
                                  : prev.periodEnd,
                            }
                          : null
                      )
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="edit-tgt-period-to"
                    className="block text-xs font-semibold text-emerald-900 mb-1"
                  >
                    Period To *
                  </label>
                  <DateInputDDMMYYYY
                    id="edit-tgt-period-to"
                    required
                    min={editingTarget.periodStart || undefined}
                    aria-label="Edit Target Period To"
                    value={editingTarget.periodEnd}
                    onChange={(iso) =>
                      setEditingTarget({ ...editingTarget, periodEnd: iso })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={updatingTarget}
                onClick={() => setEditingTarget(null)}
                className="rounded-xl border border-emerald-200 bg-white px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-60 transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={updatingTarget}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
              >
                {updatingTarget && <Loader2 className="h-4 w-4 animate-spin" />}
                {updatingTarget ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* In-App Delete Confirmation Modal */}
      {confirmDelete && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/50 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-2xl border border-emerald-100 bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-600">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h2 id="delete-confirm-title" className="text-base font-bold text-emerald-950">
                  Delete{' '}
                  {confirmDelete.type === 'project'
                    ? 'Project'
                    : confirmDelete.type === 'activity'
                      ? 'Project Activity'
                      : 'Indicator Target'}
                  ?
                </h2>
                <p className="text-sm text-slate-600">
                  Are you sure you want to permanently delete{' '}
                  <span className="font-semibold text-emerald-950">{confirmDelete.label}</span>?
                </p>
                {confirmDelete.type === 'project' ? (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-lg p-2.5 mt-2">
                    Deleting this project will also permanently remove its linked activities,
                    targets, forms, field submissions, and project finance entries.
                  </p>
                ) : confirmDelete.type === 'target' ? (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-lg p-2.5 mt-2">
                    Deleting this indicator target will also remove any daily field activity entries
                    logged specifically against this indicator.
                  </p>
                ) : (
                  <p className="text-xs text-slate-500 mt-1">
                    Existing field submissions and targets will remain intact with this activity
                    unlinked.
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDelete(null)}
                className="rounded-xl border border-emerald-200 bg-white px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-60 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60 transition-colors"
              >
                {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                {deleting ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
      {bulkModalKind && (
        <ProjectsBulkImportModal
          kind={bulkModalKind}
          onClose={() => setBulkModalKind(null)}
          onImported={(msg) => {
            setSuccessMsg(msg);
            void loadAll();
          }}
        />
      )}
    </div>
  );
};

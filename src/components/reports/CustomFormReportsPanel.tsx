import React, { useEffect, useMemo, useState } from 'react';
import { formatDateDDMMYYYY } from '../../utils/dateFormat';
import { DateInputDDMMYYYY } from '../common/DateInputDDMMYYYY';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { onAuthStateChanged } from 'firebase/auth';
import {
  ArrowLeft,
  BarChart3,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Filter,
  Inbox,
  Layers,
  Printer,
  RotateCcw,
  Search,
  Table2,
  TrendingUp,
  Upload,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { auth } from '../../lib/firebase';
import {
  subscribeCustomForms,
  subscribeCustomFormSubmissions,
  type FirestoreCustomForm,
  type FirestoreCustomFormSubmission,
} from '../../lib/firestoreService';
import { useI18n } from '../../lib/i18n';
import { buildSafeCsv } from '../../utils/dynamicEngine';
import {
  BulkExcelUploadModal,
  downloadCustomFormExcelTemplate,
} from '../forms/BulkExcelUploadModal';
import type { AuthUser, FormSubmission, FormTemplate, Project } from '../../types/mis';
import type { AppRoute } from '../layout/Sidebar';

const REPORT_COLORS = [
  '#047857',
  '#10b981',
  '#0f766e',
  '#34d399',
  '#15803d',
  '#65a30d',
  '#0284c7',
  '#059669',
];

interface UnifiedFormMeta {
  id: string;
  title: string;
  ngoName: string;
  projectId: string;
  projectName: string;
  fields: { fieldKey: string; label: string; fieldType: string }[];
}

interface UnifiedSubmission {
  id: string;
  formId: string;
  formTitle: string;
  ngoId: string;
  ngoName: string;
  projectId: string;
  projectName: string;
  submittedAt: string;
  fields: Record<string, string | number | boolean | null>;
  source: 'form_submission' | 'excel_upload';
}

function getIsoWeekKey(dateStr: string): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return 'Unknown';
  const temp = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = temp.getUTCDay() || 7;
  temp.setUTCDate(temp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((temp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${temp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export const CustomFormReportsPanel: React.FC<{
  user: AuthUser;
  onNavigate?: (route: AppRoute) => void;
}> = ({ user, onNavigate }) => {
  const { t } = useI18n();
  const [viewMode, setViewMode] = useState<'list' | 'summary' | 'detail'>('list');
  const [selectedFormId, setSelectedFormId] = useState<string | null>(null);

  const [fsForms, setFsForms] = useState<FirestoreCustomForm[]>([]);
  const [fsSubs, setFsSubs] = useState<FirestoreCustomFormSubmission[]>([]);
  const [apiForms, setApiForms] = useState<FormTemplate[]>([]);
  const [apiSubs, setApiSubs] = useState<FormSubmission[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [firebaseUid, setFirebaseUid] = useState<string | null>(() => auth.currentUser?.uid ?? null);
  const [loading, setLoading] = useState(true);
  const [bulkUploadOpen, setBulkUploadOpen] = useState(false);

  // Live Filters
  const [projectFilter, setProjectFilter] = useState('ALL');
  const [formFilter, setFormFilter] = useState('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [timeGranularity, setTimeGranularity] = useState<'month' | 'week'>('month');

  // Raw data table pagination & column search
  const [tableSearch, setTableSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (u) => setFirebaseUid(u?.uid ?? null));
    return () => unsubAuth();
  }, []);

  useEffect(() => {
    if (!firebaseUid) {
      setFsForms([]);
      setFsSubs([]);
      return;
    }
    const ngoFilter = user.organizationId ?? null;
    const unsubF = subscribeCustomForms(ngoFilter, (rows) => setFsForms(rows));
    const unsubS = subscribeCustomFormSubmissions(ngoFilter, (rows) => {
      setFsSubs(rows);
      setLoading(false);
    });
    return () => {
      unsubF();
      unsubS();
    };
  }, [firebaseUid, user.organizationId]);

  useEffect(() => {
    let cancelled = false;
    async function loadApiData() {
      try {
        const [fRes, sRes, pRes] = await Promise.all([
          apiFetch<{ forms: FormTemplate[] }>('/api/forms'),
          apiFetch<{ submissions: FormSubmission[] }>('/api/submissions'),
          apiFetch<{ projects: Project[] }>('/api/projects'),
        ]);
        if (cancelled) return;
        setApiForms(fRes.forms);
        setApiSubs(sRes.submissions);
        setProjects(pRes.projects);
      } catch {
        // non-fatal
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadApiData();
    const handler = () => void loadApiData();
    window.addEventListener('impactmis:submissions-updated', handler);
    return () => {
      cancelled = true;
      window.removeEventListener('impactmis:submissions-updated', handler);
    };
  }, []);

  // Merge forms from Firestore + API
  const allForms: UnifiedFormMeta[] = useMemo(() => {
    const projMap = new Map(projects.map((p) => [p.id, p.name]));
    const byId = new Map<string, UnifiedFormMeta>();

    for (const f of apiForms) {
      byId.set(f.id, {
        id: f.id,
        title: f.title,
        ngoName: user.organizationName ?? 'NGO Workspace',
        projectId: f.projectId,
        projectName: f.projectName || projMap.get(f.projectId) || 'General Program',
        fields: f.fields.map((fld) => ({
          fieldKey: fld.fieldKey,
          label: fld.label,
          fieldType: fld.fieldType,
        })),
      });
    }
    for (const f of fsForms) {
      byId.set(f.id, {
        id: f.id,
        title: f.title,
        ngoName: f.ngoName || user.organizationName || 'NGO Workspace',
        projectId: f.projectId,
        projectName: f.projectName || projMap.get(f.projectId) || 'General Program',
        fields: (f.fields || []).map((fld) => ({
          fieldKey: fld.fieldKey,
          label: fld.label,
          fieldType: fld.fieldType,
        })),
      });
    }
    // Also discover any forms present only in submissions
    for (const s of fsSubs) {
      if (!byId.has(s.formId)) {
        const inferredFields = Object.keys(s.fields || {}).map((k) => ({
          fieldKey: k,
          label: k.replace(/_/g, ' '),
          fieldType: typeof s.fields[k] === 'number' ? 'NUMBER' : 'TEXT',
        }));
        byId.set(s.formId, {
          id: s.formId,
          title: s.formTitle || s.formId,
          ngoName: s.ngoName || user.organizationName || 'NGO Workspace',
          projectId: s.projectId,
          projectName: s.projectName || 'General Program',
          fields: inferredFields,
        });
      }
    }
    return Array.from(byId.values());
  }, [apiForms, fsForms, fsSubs, projects, user.organizationName]);

  // Merge submissions from Firestore + API
  const allSubmissions: UnifiedSubmission[] = useMemo(() => {
    const formMap = new Map(allForms.map((f) => [f.id, f]));
    const projMap = new Map(projects.map((p) => [p.id, p.name]));
    const byId = new Map<string, UnifiedSubmission>();

    for (const s of apiSubs) {
      const fm = formMap.get(s.formId);
      byId.set(s.id, {
        id: s.id,
        formId: s.formId,
        formTitle: s.formTitle || fm?.title || 'Custom Form',
        ngoId: user.organizationId ?? 'org_workspace',
        ngoName: user.organizationName ?? 'NGO Workspace',
        projectId: s.projectId,
        projectName: s.projectName || projMap.get(s.projectId) || 'General Program',
        submittedAt: s.collectedAt,
        fields: (s.dataJson ?? {}) as Record<string, string | number | boolean | null>,
        source: 'form_submission',
      });
    }
    for (const fs of fsSubs) {
      byId.set(fs.id, {
        id: fs.id,
        formId: fs.formId,
        formTitle: fs.formTitle || formMap.get(fs.formId)?.title || fs.formId,
        ngoId: fs.ngoId,
        ngoName: fs.ngoName || user.organizationName || 'NGO Workspace',
        projectId: fs.projectId,
        projectName: fs.projectName || projMap.get(fs.projectId) || 'General Program',
        submittedAt: fs.submittedAt,
        fields: fs.fields || {},
        source: fs.source || 'form_submission',
      });
    }
    return Array.from(byId.values()).sort((a, b) =>
      String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''))
    );
  }, [allForms, apiSubs, fsSubs, projects, user.organizationId, user.organizationName]);

  // Apply Live Filters (Project/Program, Date Range, Form)
  const filteredSubmissions = useMemo(() => {
    return allSubmissions.filter((s) => {
      if (projectFilter !== 'ALL' && s.projectName !== projectFilter && s.projectId !== projectFilter) {
        return false;
      }
      if (formFilter !== 'ALL' && s.formId !== formFilter) {
        return false;
      }
      const datePart = String(s.submittedAt || '').slice(0, 10);
      if (startDate && datePart < startDate) return false;
      if (endDate && datePart > endDate) return false;
      return true;
    });
  }, [allSubmissions, projectFilter, formFilter, startDate, endDate]);

  const projectOptions = useMemo(() => {
    const names = new Set<string>();
    for (const p of projects) names.add(p.name);
    for (const s of allSubmissions) if (s.projectName) names.add(s.projectName);
    return Array.from(names).sort();
  }, [projects, allSubmissions]);

  // Report List View rows
  const formListRows = useMemo(() => {
    return allForms
      .filter((f) => formFilter === 'ALL' || f.id === formFilter)
      .map((f) => {
        const subs = filteredSubmissions.filter((s) => s.formId === f.id);
        const lastDate = subs.length > 0 ? formatDateDDMMYYYY(subs[0].submittedAt) : '—';
        return {
          form: f,
          totalSubmissions: subs.length,
          lastSubmissionDate: lastDate,
        };
      });
  }, [allForms, filteredSubmissions, formFilter]);

  // --- CROSS-FORM SUMMARY ("All Forms Summary") ---
  const crossFormStats = useMemo(() => {
    const perFormMap = new Map<string, number>();
    const perProjectFormMap = new Map<string, Record<string, string | number>>();
    const formNames = new Set<string>();

    for (const s of filteredSubmissions) {
      const fTitle = s.formTitle || s.formId;
      formNames.add(fTitle);
      perFormMap.set(fTitle, (perFormMap.get(fTitle) ?? 0) + 1);

      const pName = s.projectName || 'General Program';
      if (!perProjectFormMap.has(pName)) {
        perProjectFormMap.set(pName, { project: pName });
      }
      const row = perProjectFormMap.get(pName)!;
      row[fTitle] = Number(row[fTitle] ?? 0) + 1;
    }

    return {
      total: filteredSubmissions.length,
      perForm: Array.from(perFormMap.entries()).map(([name, count]) => ({ name, count })),
      stackedByProject: Array.from(perProjectFormMap.values()),
      formSeriesKeys: Array.from(formNames).slice(0, 8),
      recent20: filteredSubmissions.slice(0, 20),
    };
  }, [filteredSubmissions]);

  // --- INDIVIDUAL FORM REPORT ---
  const activeForm = useMemo(
    () => allForms.find((f) => f.id === selectedFormId) ?? null,
    [allForms, selectedFormId]
  );

  const activeFormSubmissions = useMemo(
    () => (selectedFormId ? filteredSubmissions.filter((s) => s.formId === selectedFormId) : []),
    [filteredSubmissions, selectedFormId]
  );

  const individualAnalysis = useMemo(() => {
    if (!activeForm) return null;
    const subs = activeFormSubmissions;
    const uniqueNgos = new Set(subs.map((s) => s.ngoName || s.ngoId)).size;
    const dates = subs
      .map((s) => String(s.submittedAt || '').slice(0, 10))
      .filter(Boolean)
      .sort();
    const dateRange = dates.length > 0 ? `${dates[0]} → ${dates[dates.length - 1]}` : '—';

    // Discover all fields (defined + dynamic from submissions)
    const fieldDefsMap = new Map<string, { fieldKey: string; label: string; fieldType: string }>();
    for (const f of activeForm.fields) {
      fieldDefsMap.set(f.fieldKey, f);
    }
    for (const s of subs) {
      for (const [k, v] of Object.entries(s.fields || {})) {
        if (!fieldDefsMap.has(k)) {
          fieldDefsMap.set(k, {
            fieldKey: k,
            label: k.replace(/_/g, ' '),
            fieldType: typeof v === 'number' ? 'NUMBER' : 'TEXT',
          });
        }
      }
    }
    const fieldDefs = Array.from(fieldDefsMap.values());

    // Build Field-wise breakdown
    const numericFields: {
      fieldKey: string;
      label: string;
      sum: number;
      avg: number;
      min: number;
      max: number;
      count: number;
    }[] = [];

    const textFields: {
      fieldKey: string;
      label: string;
      topValues: { value: string; count: number }[];
    }[] = [];

    const dateFields: {
      fieldKey: string;
      label: string;
      monthly: { month: string; count: number }[];
    }[] = [];

    const selectFields: {
      fieldKey: string;
      label: string;
      options: { name: string; value: number }[];
    }[] = [];

    for (const fd of fieldDefs) {
      const vals = subs
        .map((s) => s.fields?.[fd.fieldKey])
        .filter((v) => v !== null && v !== undefined && String(v).trim() !== '');

      const upperType = (fd.fieldType || 'TEXT').toUpperCase();
      if (upperType === 'NUMBER' || upperType === 'DECIMAL') {
        const nums = vals.map((v) => Number(v)).filter((n) => Number.isFinite(n));
        if (nums.length > 0) {
          const sum = nums.reduce((a, b) => a + b, 0);
          numericFields.push({
            fieldKey: fd.fieldKey,
            label: fd.label,
            sum: Math.round(sum * 100) / 100,
            avg: Math.round((sum / nums.length) * 100) / 100,
            min: Math.min(...nums),
            max: Math.max(...nums),
            count: nums.length,
          });
        }
      } else if (upperType === 'DATE') {
        const monthMap = new Map<string, number>();
        for (const v of vals) {
          const ym = String(v).slice(0, 7);
          if (/^\d{4}-\d{2}$/.test(ym)) {
            monthMap.set(ym, (monthMap.get(ym) ?? 0) + 1);
          }
        }
        dateFields.push({
          fieldKey: fd.fieldKey,
          label: fd.label,
          monthly: Array.from(monthMap.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([month, count]) => ({ month, count })),
        });
      } else if (upperType === 'SELECT' || upperType === 'RADIO' || upperType === 'CHECKBOX') {
        const optMap = new Map<string, number>();
        for (const v of vals) {
          const label = typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v).trim();
          optMap.set(label, (optMap.get(label) ?? 0) + 1);
        }
        selectFields.push({
          fieldKey: fd.fieldKey,
          label: fd.label,
          options: Array.from(optMap.entries())
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value),
        });
      } else {
        const freq = new Map<string, number>();
        for (const v of vals) {
          const sv = String(v).trim();
          freq.set(sv, (freq.get(sv) ?? 0) + 1);
        }
        textFields.push({
          fieldKey: fd.fieldKey,
          label: fd.label,
          topValues: Array.from(freq.entries())
            .map(([value, count]) => ({ value, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 10),
        });
      }
    }

    // Project / Program breakdown
    const projCount = new Map<string, number>();
    for (const s of subs) {
      const p = s.projectName || 'General Program';
      projCount.set(p, (projCount.get(p) ?? 0) + 1);
    }
    const projectBreakdown = Array.from(projCount.entries())
      .map(([project, count]) => ({
        project,
        count,
        sharePct: subs.length > 0 ? Math.round((count / subs.length) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    // Time-series (month or week)
    const timeMap = new Map<string, number>();
    for (const s of subs) {
      const key =
        timeGranularity === 'month'
          ? String(s.submittedAt || '').slice(0, 7)
          : getIsoWeekKey(s.submittedAt);
      if (key) timeMap.set(key, (timeMap.get(key) ?? 0) + 1);
    }
    const timeSeries = Array.from(timeMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([period, count]) => ({ period, count }));

    return {
      total: subs.length,
      uniqueNgos,
      dateRange,
      fieldDefs,
      numericFields,
      textFields,
      dateFields,
      selectFields,
      projectBreakdown,
      timeSeries,
    };
  }, [activeForm, activeFormSubmissions, timeGranularity]);

  // Paginated & filtered raw table for individual form report
  const searchedRawRows = useMemo(() => {
    if (!tableSearch.trim()) return activeFormSubmissions;
    const q = tableSearch.toLowerCase();
    return activeFormSubmissions.filter((s) => {
      if (
        s.projectName.toLowerCase().includes(q) ||
        s.ngoName.toLowerCase().includes(q) ||
        s.submittedAt.toLowerCase().includes(q)
      ) {
        return true;
      }
      return Object.values(s.fields || {}).some((v) => String(v ?? '').toLowerCase().includes(q));
    });
  }, [activeFormSubmissions, tableSearch]);

  const totalPages = Math.max(1, Math.ceil(searchedRawRows.length / pageSize));
  const pagedRawRows = searchedRawRows.slice((page - 1) * pageSize, page * pageSize);

  function exportCsv(rowsToExport: UnifiedSubmission[], filePrefix: string) {
    const dynamicKeys = Array.from(
      new Set(rowsToExport.flatMap((r) => Object.keys(r.fields || {})))
    );
    const cols = ['Submission ID', 'Form Name', 'NGO Name', 'Project / Program', 'Submitted At', 'Source', ...dynamicKeys];
    const flatRows = rowsToExport.map((r) => {
      const obj: Record<string, unknown> = {
        'Submission ID': r.id,
        'Form Name': r.formTitle,
        'NGO Name': r.ngoName,
        'Project / Program': r.projectName,
        'Submitted At': r.submittedAt,
        Source: r.source,
      };
      for (const k of dynamicKeys) {
        obj[k] = r.fields?.[k] ?? '';
      }
      return obj;
    });
    const csv = buildSafeCsv(cols, flatRows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${filePrefix}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function handleExportPdf() {
    window.print();
  }

  function resetFilters() {
    setProjectFilter('ALL');
    setFormFilter('ALL');
    setStartDate('');
    setEndDate('');
  }

  const hasAnyFormsOrSubs = allForms.length > 0 || allSubmissions.length > 0;

  return (
    <div className="space-y-5">
      {/* Header & Mode Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-100 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setViewMode('list');
              setSelectedFormId(null);
            }}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold transition-colors ${
              viewMode === 'list'
                ? 'bg-emerald-700 text-white'
                : 'bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
            }`}
          >
            All Custom Forms ({allForms.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('summary')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors ${
              viewMode === 'summary'
                ? 'bg-emerald-700 text-white'
                : 'bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            {t('reports.allFormsSummary', 'All Forms Summary')}
          </button>
          {viewMode === 'detail' && activeForm && (
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t('common.back')} to List
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const target =
                activeForm ??
                allForms.find((f) => f.id === formFilter) ??
                allForms[0] ??
                null;
              downloadCustomFormExcelTemplate(target);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-emerald-700" />
            {t('forms.downloadTemplate', 'Download Template')} (.xlsx)
          </button>
          <button
            type="button"
            onClick={() => setBulkUploadOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-800 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-900 transition-colors cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5 text-emerald-300" />
            {t('forms.uploadExcel', 'Upload Excel')}
          </button>
          <button
            type="button"
            onClick={() =>
              exportCsv(
                viewMode === 'detail' ? activeFormSubmissions : filteredSubmissions,
                viewMode === 'detail' && activeForm ? activeForm.title.replace(/\s+/g, '_') : 'all_custom_forms_report'
              )
            }
            disabled={filteredSubmissions.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-emerald-700" />
            {t('common.exportCsv')}
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
          >
            <Printer className="h-3.5 w-3.5" />
            {t('common.printPdf')}
          </button>
        </div>
      </div>

      {/* Live Filters Bar */}
      <div className="rounded-2xl border border-emerald-100 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-900 pb-2">
            <Filter className="h-4 w-4 text-emerald-700" />
            Live Filters:
          </div>
          <div>
            <label htmlFor="cfr-proj" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Project / Program
            </label>
            <select
              id="cfr-proj"
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              className="rounded-xl border border-emerald-200 bg-white px-3 py-1.5 text-xs"
            >
              <option value="ALL">All Projects</option>
              {projectOptions.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="cfr-form" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Custom Form
            </label>
            <select
              id="cfr-form"
              value={formFilter}
              onChange={(e) => setFormFilter(e.target.value)}
              className="rounded-xl border border-emerald-200 bg-white px-3 py-1.5 text-xs"
            >
              <option value="ALL">All Custom Forms</option>
              {allForms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.title}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="cfr-from" className="block text-[11px] font-semibold text-slate-600 mb-1">
              From Date
            </label>
            <DateInputDDMMYYYY
              id="cfr-from"
              aria-label="From Date"
              value={startDate}
              onChange={(iso) => setStartDate(iso)}
              className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label htmlFor="cfr-to" className="block text-[11px] font-semibold text-slate-600 mb-1">
              To Date
            </label>
            <DateInputDDMMYYYY
              id="cfr-to"
              aria-label="To Date"
              min={startDate || undefined}
              value={endDate}
              onChange={(iso) => setEndDate(iso)}
              className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs"
            />
          </div>
          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>
        </div>
      </div>

      {/* Empty State */}
      {!loading && !hasAnyFormsOrSubs ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-emerald-200 bg-white py-14 px-6 text-center shadow-sm">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
            <Inbox className="h-7 w-7" />
          </div>
          <h3 className="mt-3 text-base font-bold text-emerald-950">
            {t('dashboard.noCustomFormData', 'No custom form data yet')}
          </h3>
          <p className="mt-1 max-w-md text-xs text-slate-600">
            Create your first custom form or submit field/Excel data to automatically unlock field-wise analytics, project breakdowns, and exportable reports.
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            {onNavigate && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('forms')}
                  className="rounded-xl bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800"
                >
                  {t('forms.createForm', 'Create a Custom Form')}
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('field-collect')}
                  className="rounded-xl border border-emerald-200 bg-white px-4 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-50"
                >
                  {t('forms.submitData', 'Submit Data')}
                </button>
              </>
            )}
          </div>
        </div>
      ) : viewMode === 'list' ? (
        /* REPORT LIST VIEW */
        <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-emerald-100 bg-emerald-50/70 text-xs font-semibold uppercase text-emerald-900">
                <th className="px-4 py-3">Form Name</th>
                <th className="px-4 py-3">NGO Name</th>
                <th className="px-4 py-3 text-right">Total Submissions</th>
                <th className="px-4 py-3">Last Submission Date</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-emerald-50">
              {formListRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-500">
                    No custom forms match your filters.
                  </td>
                </tr>
              ) : (
                formListRows.map(({ form, totalSubmissions, lastSubmissionDate }) => (
                  <tr key={form.id} className="hover:bg-emerald-50/35 transition-colors">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-emerald-950">{form.title}</div>
                      <div className="text-xs text-slate-500">
                        {form.projectName} · {form.fields.length} field(s)
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{form.ngoName}</td>
                    <td className="px-4 py-3 text-right font-bold tabular-nums text-emerald-900">
                      {totalSubmissions}
                    </td>
                    <td className="px-4 py-3 text-slate-600 tabular-nums">{lastSubmissionDate}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedFormId(form.id);
                          setPage(1);
                          setTableSearch('');
                          setViewMode('detail');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800"
                      >
                        <BarChart3 className="h-3.5 w-3.5" />
                        {t('common.viewReport', 'View Report')}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : viewMode === 'summary' ? (
        /* CROSS-FORM "ALL FORMS SUMMARY" */
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm">
              <div className="text-xs font-semibold uppercase text-emerald-800/75">
                Total Submissions (All Forms)
              </div>
              <div className="mt-2 text-3xl font-bold tabular-nums text-emerald-950">
                {crossFormStats.total}
              </div>
            </div>
            <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm">
              <div className="text-xs font-semibold uppercase text-emerald-800/75">
                Active Custom Forms
              </div>
              <div className="mt-2 text-3xl font-bold tabular-nums text-emerald-950">
                {allForms.length}
              </div>
            </div>
            <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm">
              <div className="text-xs font-semibold uppercase text-emerald-800/75">
                Projects Covered
              </div>
              <div className="mt-2 text-3xl font-bold tabular-nums text-emerald-950">
                {crossFormStats.stackedByProject.length}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Submissions per Form Bar Chart */}
            <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm">
              <h3 className="mb-3 text-sm font-bold text-emerald-950">Submissions per Form</h3>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={crossFormStats.perForm} margin={{ top: 8, right: 12, left: -12, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                    <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#064e3b' }} interval={0} angle={-12} textAnchor="end" />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#064e3b' }} />
                    <Tooltip />
                    <Bar dataKey="count" name="Submissions" fill="#047857" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Submissions per Project/Program Stacked Bar Chart */}
            <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm">
              <h3 className="mb-3 text-sm font-bold text-emerald-950">
                Submissions per Project / Program (Stacked by Form)
              </h3>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={crossFormStats.stackedByProject}
                    margin={{ top: 8, right: 12, left: -12, bottom: 20 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                    <XAxis dataKey="project" tick={{ fontSize: 10, fill: '#064e3b' }} interval={0} angle={-12} textAnchor="end" />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#064e3b' }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    {crossFormStats.formSeriesKeys.map((fk, idx) => (
                      <Bar
                        key={fk}
                        dataKey={fk}
                        stackId="a"
                        fill={REPORT_COLORS[idx % REPORT_COLORS.length]}
                      />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Recent 20 Activity Feed */}
          <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
            <div className="border-b border-emerald-100 bg-emerald-50/70 px-5 py-3 text-sm font-bold text-emerald-950">
              Recent Activity Feed (Latest 20 Submissions Across All Forms)
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-emerald-100 bg-emerald-50/40 font-semibold uppercase text-emerald-900">
                <tr>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Form</th>
                  <th className="px-4 py-2.5">Project</th>
                  <th className="px-4 py-2.5">NGO</th>
                  <th className="px-4 py-2.5">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-emerald-50">
                {crossFormStats.recent20.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      No submissions recorded yet.
                    </td>
                  </tr>
                ) : (
                  crossFormStats.recent20.map((s) => (
                    <tr key={s.id} className="hover:bg-emerald-50/30">
                      <td className="px-4 py-2.5 tabular-nums text-slate-600">
                        {formatDateDDMMYYYY(s.submittedAt)}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-emerald-950">{s.formTitle}</td>
                      <td className="px-4 py-2.5 text-slate-700">{s.projectName}</td>
                      <td className="px-4 py-2.5 text-slate-700">{s.ngoName}</td>
                      <td className="px-4 py-2.5">
                        <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                          {s.source === 'excel_upload' ? 'Excel Upload' : 'Form Entry'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* INDIVIDUAL FORM REPORT */
        activeForm &&
        individualAnalysis && (
          <div className="space-y-6">
            {/* Summary KPIs */}
            <div className="rounded-2xl bg-emerald-950 px-6 py-4 text-white flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                  Individual Custom Form Report
                </div>
                <h2 className="text-xl font-bold text-white">{activeForm.title}</h2>
                <p className="text-xs text-emerald-200">
                  {activeForm.ngoName} · {activeForm.projectName}
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <div className="rounded-xl bg-emerald-900/70 border border-emerald-800 px-4 py-2">
                  <div className="text-[10px] uppercase text-emerald-300">Total Submissions</div>
                  <div className="text-xl font-bold tabular-nums">{individualAnalysis.total}</div>
                </div>
                <div className="rounded-xl bg-emerald-900/70 border border-emerald-800 px-4 py-2">
                  <div className="text-[10px] uppercase text-emerald-300">Unique NGOs</div>
                  <div className="text-xl font-bold tabular-nums">
                    {individualAnalysis.uniqueNgos}
                  </div>
                </div>
                <div className="rounded-xl bg-emerald-900/70 border border-emerald-800 px-4 py-2">
                  <div className="text-[10px] uppercase text-emerald-300">Date Range</div>
                  <div className="text-sm font-bold tabular-nums pt-0.5">
                    {individualAnalysis.dateRange}
                  </div>
                </div>
              </div>
            </div>

            {individualAnalysis.total === 0 ? (
              <div className="rounded-2xl border border-dashed border-emerald-200 bg-white p-10 text-center">
                <p className="text-sm font-semibold text-emerald-950">
                  No submissions found for this form in the selected date/project range.
                </p>
              </div>
            ) : (
              <>
                {/* Time-Series + Project Breakdown */}
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                        <TrendingUp className="h-4 w-4 text-emerald-700" />
                        Time-Series Submissions
                      </h3>
                      <div className="flex items-center gap-1 rounded-lg bg-emerald-50 p-0.5 text-xs">
                        <button
                          type="button"
                          onClick={() => setTimeGranularity('month')}
                          className={`rounded-md px-2.5 py-1 font-semibold ${
                            timeGranularity === 'month'
                              ? 'bg-emerald-700 text-white'
                              : 'text-emerald-900'
                          }`}
                        >
                          Monthly
                        </button>
                        <button
                          type="button"
                          onClick={() => setTimeGranularity('week')}
                          className={`rounded-md px-2.5 py-1 font-semibold ${
                            timeGranularity === 'week'
                              ? 'bg-emerald-700 text-white'
                              : 'text-emerald-900'
                          }`}
                        >
                          Weekly
                        </button>
                      </div>
                    </div>
                    <div className="h-60 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={individualAnalysis.timeSeries}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                          <XAxis dataKey="period" tick={{ fontSize: 11, fill: '#064e3b' }} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#064e3b' }} />
                          <Tooltip />
                          <Line
                            type="monotone"
                            dataKey="count"
                            name="Submissions"
                            stroke="#047857"
                            strokeWidth={2.5}
                            dot={{ r: 4, fill: '#10b981' }}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3">
                    <h3 className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                      <FileSpreadsheet className="h-4 w-4 text-emerald-700" />
                      Project / Program Breakdown
                    </h3>
                    <div className="h-44 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={individualAnalysis.projectBreakdown}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                          <XAxis dataKey="project" tick={{ fontSize: 10, fill: '#064e3b' }} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#064e3b' }} />
                          <Tooltip />
                          <Bar dataKey="count" name="Submissions" fill="#10b981" radius={[6, 6, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                    <table className="w-full text-left text-xs border-t border-emerald-100">
                      <thead>
                        <tr className="text-emerald-900 font-semibold">
                          <th className="py-1.5">Project</th>
                          <th className="py-1.5 text-right">Count</th>
                          <th className="py-1.5 text-right">Share</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-emerald-50">
                        {individualAnalysis.projectBreakdown.map((p) => (
                          <tr key={p.project}>
                            <td className="py-1.5 font-medium text-emerald-950">{p.project}</td>
                            <td className="py-1.5 text-right tabular-nums">{p.count}</td>
                            <td className="py-1.5 text-right tabular-nums">{p.sharePct}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Numeric Field Breakdown (Table + Bar Chart) */}
                {individualAnalysis.numericFields.length > 0 && (
                  <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-4">
                    <h3 className="text-sm font-bold text-emerald-950">
                      Numeric Fields Breakdown (Sum, Average, Min, Max)
                    </h3>
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-emerald-100 bg-emerald-50/70 text-emerald-900 font-semibold">
                            <tr>
                              <th className="px-3 py-2">Field</th>
                              <th className="px-3 py-2 text-right">Sum</th>
                              <th className="px-3 py-2 text-right">Avg</th>
                              <th className="px-3 py-2 text-right">Min</th>
                              <th className="px-3 py-2 text-right">Max</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-emerald-50">
                            {individualAnalysis.numericFields.map((nf) => (
                              <tr key={nf.fieldKey}>
                                <td className="px-3 py-2 font-semibold text-emerald-950">{nf.label}</td>
                                <td className="px-3 py-2 text-right tabular-nums font-bold">{nf.sum.toLocaleString()}</td>
                                <td className="px-3 py-2 text-right tabular-nums">{nf.avg.toLocaleString()}</td>
                                <td className="px-3 py-2 text-right tabular-nums">{nf.min.toLocaleString()}</td>
                                <td className="px-3 py-2 text-right tabular-nums">{nf.max.toLocaleString()}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="h-56 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={individualAnalysis.numericFields}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                            <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#064e3b' }} />
                            <YAxis tick={{ fontSize: 11, fill: '#064e3b' }} />
                            <Tooltip />
                            <Bar dataKey="sum" name="Sum" fill="#047857" radius={[6, 6, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  </div>
                )}

                {/* Dropdown / Select Fields (Pie Charts) */}
                {individualAnalysis.selectFields.length > 0 && (
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    {individualAnalysis.selectFields.map((sf) => (
                      <div
                        key={sf.fieldKey}
                        className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm"
                      >
                        <h3 className="mb-3 text-sm font-bold text-emerald-950">
                          {sf.label} — Option Distribution
                        </h3>
                        <div className="h-56 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <PieChart>
                              <Pie
                                data={sf.options}
                                dataKey="value"
                                nameKey="name"
                                cx="50%"
                                cy="50%"
                                outerRadius={78}
                                label
                              >
                                {sf.options.map((_, idx) => (
                                  <Cell
                                    key={idx}
                                    fill={REPORT_COLORS[idx % REPORT_COLORS.length]}
                                  />
                                ))}
                              </Pie>
                              <Tooltip />
                              <Legend wrapperStyle={{ fontSize: '11px' }} />
                            </PieChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Date Fields (Line Charts grouped by Month) */}
                {individualAnalysis.dateFields.length > 0 && (
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    {individualAnalysis.dateFields.map((df) => (
                      <div
                        key={df.fieldKey}
                        className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm"
                      >
                        <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-emerald-950">
                          <Calendar className="h-4 w-4 text-emerald-700" />
                          {df.label} — Grouped by Month
                        </h3>
                        <div className="h-52 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={df.monthly}>
                              <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                              <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#064e3b' }} />
                              <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#064e3b' }} />
                              <Tooltip />
                              <Line
                                type="monotone"
                                dataKey="count"
                                name="Entries"
                                stroke="#0f766e"
                                strokeWidth={2}
                              />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Text Fields (Top 10 Most Frequent Values — Table + Bar Chart) */}
                {individualAnalysis.textFields.length > 0 && (
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    {individualAnalysis.textFields.slice(0, 6).map((tf) => (
                      <div
                        key={tf.fieldKey}
                        className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3"
                      >
                        <h3 className="text-sm font-bold text-emerald-950">
                          {tf.label} — Top {tf.topValues.length} Frequent Values
                        </h3>
                        <div className="h-44 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={tf.topValues} layout="vertical" margin={{ left: 10 }}>
                              <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                              <XAxis type="number" allowDecimals={false} tick={{ fontSize: 10 }} />
                              <YAxis
                                type="category"
                                dataKey="value"
                                width={110}
                                tick={{ fontSize: 10, fill: '#064e3b' }}
                              />
                              <Tooltip />
                              <Bar dataKey="count" name="Count" fill="#059669" radius={[0, 4, 4, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                        <div className="max-h-36 overflow-y-auto border-t border-emerald-100 pt-2">
                          <table className="w-full text-left text-xs">
                            <tbody className="divide-y divide-emerald-50">
                              {tf.topValues.map((tv) => (
                                <tr key={tv.value}>
                                  <td className="py-1 text-emerald-950">{tv.value}</td>
                                  <td className="py-1 text-right font-semibold tabular-nums text-emerald-800">
                                    {tv.count}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Paginated Raw Data Table with Search + CSV Export */}
                <div className="rounded-2xl border border-emerald-100 bg-white shadow-sm overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-100 bg-emerald-50/70 px-5 py-3">
                    <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                      <Table2 className="h-4 w-4 text-emerald-700" />
                      Raw Submissions Table ({searchedRawRows.length} rows)
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative">
                        <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-emerald-600" />
                        <input
                          aria-label="Filter raw rows"
                          value={tableSearch}
                          onChange={(e) => {
                            setTableSearch(e.target.value);
                            setPage(1);
                          }}
                          placeholder="Filter values..."
                          className="rounded-lg border border-emerald-200 bg-white pl-8 pr-2.5 py-1 text-xs"
                        />
                      </div>
                      <select
                        aria-label="Rows per page"
                        value={pageSize}
                        onChange={(e) => {
                          setPageSize(Number(e.target.value));
                          setPage(1);
                        }}
                        className="rounded-lg border border-emerald-200 bg-white px-2 py-1 text-xs"
                      >
                        <option value={10}>10 / page</option>
                        <option value={25}>25 / page</option>
                        <option value={50}>50 / page</option>
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          exportCsv(searchedRawRows, activeForm.title.replace(/\s+/g, '_'))
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-800"
                      >
                        <Download className="h-3.5 w-3.5" />
                        CSV
                      </button>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-emerald-100 bg-emerald-50/40 font-semibold uppercase text-emerald-900">
                        <tr>
                          <th className="px-3.5 py-2.5 whitespace-nowrap">Date</th>
                          <th className="px-3.5 py-2.5 whitespace-nowrap">Project</th>
                          <th className="px-3.5 py-2.5 whitespace-nowrap">Source</th>
                          {individualAnalysis.fieldDefs.map((fd) => (
                            <th key={fd.fieldKey} className="px-3.5 py-2.5 whitespace-nowrap">
                              {fd.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-emerald-50">
                        {pagedRawRows.map((row) => (
                          <tr key={row.id} className="hover:bg-emerald-50/30">
                            <td className="px-3.5 py-2 tabular-nums whitespace-nowrap text-slate-600">
                              {formatDateDDMMYYYY(row.submittedAt)}
                            </td>
                            <td className="px-3.5 py-2 whitespace-nowrap font-medium text-emerald-950">
                              {row.projectName}
                            </td>
                            <td className="px-3.5 py-2 whitespace-nowrap text-slate-600">
                              {row.source === 'excel_upload' ? 'Excel' : 'Form'}
                            </td>
                            {individualAnalysis.fieldDefs.map((fd) => (
                              <td key={fd.fieldKey} className="px-3.5 py-2 text-slate-700 max-w-[200px] truncate">
                                {String(row.fields?.[fd.fieldKey] ?? '—')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex items-center justify-between border-t border-emerald-100 px-4 py-2.5 text-xs text-slate-600">
                    <span>
                      Page {page} of {totalPages}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 px-2.5 py-1 font-semibold text-emerald-900 disabled:opacity-40"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        Prev
                      </button>
                      <button
                        type="button"
                        disabled={page >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 px-2.5 py-1 font-semibold text-emerald-900 disabled:opacity-40"
                      >
                        Next
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )
      )}

      {bulkUploadOpen && (
        <BulkExcelUploadModal
          key={selectedFormId || formFilter || 'reports-upload'}
          open={bulkUploadOpen}
          onClose={() => setBulkUploadOpen(false)}
          user={user}
          forms={apiForms}
          projects={projects}
          initialFormId={
            selectedFormId ?? (formFilter !== 'ALL' ? formFilter : apiForms[0]?.id)
          }
          existingSubmissions={fsSubs}
          onCompleted={() => {
            window.dispatchEvent(new Event('impactmis:submissions-updated'));
          }}
          onNavigateToDashboard={onNavigate ? () => onNavigate('dashboard') : undefined}
        />
      )}
    </div>
  );
};

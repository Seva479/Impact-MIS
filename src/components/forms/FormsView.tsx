import React, { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  CheckCircle2,
  Download,
  FileBarChart2,
  FileSpreadsheet,
  GripVertical,
  LayoutDashboard,
  Loader2,
  MapPin,
  Plus,
  Send,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, fileToBase64 } from '../../lib/api';
import {
  addCustomFormSubmissionInFirestore,
  saveCustomFormInFirestore,
  subscribeCustomFormSubmissions,
  type FirestoreCustomFormSubmission,
} from '../../lib/firestoreService';
import { useI18n } from '../../lib/i18n';
import { BulkExcelUploadModal, downloadCustomFormExcelTemplate } from './BulkExcelUploadModal';
import { formatDateDDMMYYYY } from '../../utils/dateFormat';
import { DateInputDDMMYYYY } from '../common/DateInputDDMMYYYY';
import type { AutoFormAnalytics } from '../../utils/dynamicEngine';
import type {
  Activity,
  AggregationType,
  AuthUser,
  DashboardMetricCategory,
  DashboardWidget,
  FieldType,
  FormField,
  FormTemplate,
  Project,
  WidgetType,
} from '../../types/mis';

const AUTO_CHART_COLORS = ['#047857', '#10b981', '#065f46', '#34d399', '#15803d', '#0f766e'];

interface AutoDashboardPayload {
  form: {
    id: string;
    title: string;
    description: string | null;
    projectName: string;
    fields: FormField[];
  };
  analytics: AutoFormAnalytics;
  submissions: {
    id: string;
    status: string;
    beneficiaryCount: number;
    villageName: string | null;
    submittedByName: string;
    collectedAt: string;
    dataJson: Record<string, unknown>;
  }[];
}

const FIELD_TYPES: { value: FieldType; label: string }[] = [
  { value: 'TEXT', label: 'Short Text' },
  { value: 'TEXTAREA', label: 'Long Paragraph' },
  { value: 'NUMBER', label: 'Whole Number' },
  { value: 'DECIMAL', label: 'Decimal Number' },
  { value: 'DATE', label: 'Date Picker' },
  { value: 'SELECT', label: 'Dropdown Select' },
  { value: 'RADIO', label: 'Single Choice (Radio)' },
  { value: 'CHECKBOX', label: 'Checkbox (Yes/No)' },
  { value: 'GPS_LOCATION', label: 'GPS Coordinates' },
];

const WIDGET_TYPES: WidgetType[] = ['KPI_CARD', 'BAR_CHART', 'DONUT_CHART', 'LINE_CHART'];
const METRIC_CATEGORIES: DashboardMetricCategory[] = [
  'OUTPUT',
  'OUTCOME',
  'IMPACT',
  'BENEFICIARIES',
  'ACTIVITIES',
  'INDICATORS',
  'PHYSICAL_PROGRESS',
];

function slugKey(label: string, idx: number) {
  const s = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return s || `field_${idx + 1}`;
}

export const FormsView: React.FC<{
  user?: AuthUser;
  onOpenAutoReport?: (reportKey: string) => void;
  onNavigateToDashboard?: () => void;
}> = ({ user, onOpenAutoReport, onNavigateToDashboard }) => {
  const { t } = useI18n();
  const [forms, setForms] = useState<FormTemplate[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Module 3: Auto-Generated Form Dashboard Modal
  const [autoDashOpen, setAutoDashOpen] = useState(false);
  const [autoDashLoading, setAutoDashLoading] = useState(false);
  const [autoDashData, setAutoDashData] = useState<AutoDashboardPayload | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState('');
  const [activityId, setActivityId] = useState('');
  const [sourceType, setSourceType] = useState<'BUILDER' | 'EXCEL_IMPORT'>('BUILDER');
  const [fields, setFields] = useState<FormField[]>([
    {
      fieldKey: 'beneficiaries_reached',
      label: 'Beneficiaries Reached',
      fieldType: 'NUMBER',
      isRequired: true,
      orderIndex: 0,
      optionsJson: null,
    },
  ]);
  const [widgets, setWidgets] = useState<DashboardWidget[]>([]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  // 4.4 Bulk Excel Upload Modal + Firestore existing submissions for duplicate check
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkModalFormId, setBulkModalFormId] = useState<string | undefined>(undefined);
  const [fsExistingSubmissions, setFsExistingSubmissions] = useState<FirestoreCustomFormSubmission[]>([]);

  // Quick Submit Custom Form Data Modal
  const [submitModalForm, setSubmitModalForm] = useState<FormTemplate | null>(null);
  const [submitValues, setSubmitValues] = useState<Record<string, string>>({});
  const [submitDate, setSubmitDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [submittingEntry, setSubmittingEntry] = useState(false);

  async function openAutoDashboard(form: FormTemplate) {
    setAutoDashOpen(true);
    setAutoDashLoading(true);
    setAutoDashData(null);
    setError(null);
    try {
      const payload = await apiFetch<AutoDashboardPayload>(
        `/api/forms/${encodeURIComponent(form.id)}/auto-analytics`
      );
      setAutoDashData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load auto-generated dashboard');
      setAutoDashOpen(false);
    } finally {
      setAutoDashLoading(false);
    }
  }

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [fRes, pRes, aRes] = await Promise.all([
        apiFetch<{ forms: FormTemplate[] }>('/api/forms'),
        apiFetch<{ projects: Project[] }>('/api/projects'),
        apiFetch<{ activities: Activity[] }>('/api/activities'),
      ]);
      setForms(fRes.forms);
      setProjects(pRes.projects);
      setActivities(aRes.activities);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load forms');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
    const unsub = subscribeCustomFormSubmissions(user?.organizationId ?? null, (rows) => {
      setFsExistingSubmissions(rows);
    });
    return () => unsub();
  }, [user?.organizationId]);

  function openNewBuilder() {
    setEditingId(null);
    setTitle('');
    setDescription('');
    setProjectId(projects[0]?.id ?? '');
    setActivityId('');
    setSourceType('BUILDER');
    setFields([
      {
        fieldKey: 'beneficiaries_reached',
        label: 'Beneficiaries Reached',
        fieldType: 'NUMBER',
        isRequired: true,
        orderIndex: 0,
        optionsJson: null,
      },
    ]);
    setWidgets([
      {
        title: 'Total Beneficiaries Reached',
        widgetType: 'KPI_CARD',
        metricCategory: 'BENEFICIARIES',
        metricFieldKey: 'beneficiaries_reached',
        aggregation: 'SUM',
        groupByFieldKey: null,
        targetValue: null,
      },
    ]);
    setBuilderOpen(true);
  }

  function openEditBuilder(f: FormTemplate) {
    setEditingId(f.id);
    setTitle(f.title);
    setDescription(f.description ?? '');
    setProjectId(f.projectId);
    setActivityId(f.activityId ?? '');
    setSourceType(f.sourceType);
    setFields(f.fields.map((fld, idx) => ({ ...fld, orderIndex: idx })));
    setWidgets(f.widgets);
    setBuilderOpen(true);
  }

  async function handleExcelAutoGen(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const base64 = await fileToBase64(file);
      const preview = await apiFetch<{
        fields: FormField[];
        suggestedTitle: string;
        sampleRowCount: number;
      }>('/api/forms/excel-preview', {
        method: 'POST',
        body: JSON.stringify({ base64 }),
      });

      setEditingId(null);
      setTitle(preview.suggestedTitle || file.name.replace(/\.[^.]+$/, ''));
      setDescription(`Auto-generated from ${file.name} (${preview.sampleRowCount} sample rows scanned)`);
      setProjectId(projects[0]?.id ?? '');
      setActivityId('');
      setSourceType('EXCEL_IMPORT');
      setFields(preview.fields);
      const firstNum = preview.fields.find((f) => f.fieldType === 'NUMBER' || f.fieldType === 'DECIMAL');
      setWidgets(
        firstNum
          ? [
              {
                title: `Total ${firstNum.label}`,
                widgetType: 'KPI_CARD',
                metricCategory: 'OUTPUT',
                metricFieldKey: firstNum.fieldKey,
                aggregation: 'SUM',
              },
            ]
          : []
      );
      setBuilderOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse spreadsheet');
    } finally {
      e.target.value = '';
    }
  }

  function moveField(from: number, to: number) {
    if (to < 0 || to >= fields.length) return;
    const copy = [...fields];
    const [item] = copy.splice(from, 1);
    copy.splice(to, 0, item);
    setFields(copy.map((f, idx) => ({ ...f, orderIndex: idx })));
  }

  async function handleSaveForm(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const normalizedFields = fields.map((f, idx) => ({
        ...f,
        fieldKey: f.fieldKey || slugKey(f.label, idx),
        orderIndex: idx,
      }));
      const payload = {
        title,
        description,
        projectId,
        activityId: activityId || null,
        sourceType,
        isPublished: true,
        fields: normalizedFields,
        widgets,
      };
      let savedFormId = editingId;
      if (editingId) {
        await apiFetch(`/api/forms/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        const res = await apiFetch<{ form?: { id: string }; id?: string }>('/api/forms', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        savedFormId = res?.form?.id ?? res?.id ?? null;
      }

      // Persist form definition to Firebase Firestore as well
      const linkedProj = projects.find((p) => p.id === projectId);
      try {
        await saveCustomFormInFirestore({
          id: savedFormId ?? undefined,
          ngoId: user?.organizationId || 'org_workspace',
          ngoName: user?.organizationName || 'NGO Workspace',
          projectId: projectId || 'general',
          projectName: linkedProj?.name || 'General Program',
          title,
          description,
          fields: normalizedFields.map((f) => ({
            fieldKey: f.fieldKey,
            label: f.label,
            fieldType: f.fieldType,
            isRequired: Boolean(f.isRequired),
            options: Array.isArray(f.optionsJson) ? f.optionsJson : undefined,
          })),
        });
      } catch {
        // Non-fatal if user is signed in via local NGO staff session without Firebase Auth
      }

      setBuilderOpen(false);
      setNotice(t('forms.savedSuccess', 'Custom form saved & published.'));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save custom form');
    } finally {
      setSaving(false);
    }
  }

  function openQuickSubmit(form: FormTemplate) {
    const defaults: Record<string, string> = {};
    for (const fld of form.fields) {
      defaults[fld.fieldKey] = fld.fieldType === 'DATE' ? new Date().toISOString().slice(0, 10) : '';
    }
    setSubmitValues(defaults);
    setSubmitDate(new Date().toISOString().slice(0, 10));
    setSubmitModalForm(form);
    setError(null);
  }

  async function handleQuickSubmitEntry(e: React.FormEvent) {
    e.preventDefault();
    if (!submitModalForm) return;
    setSubmittingEntry(true);
    setError(null);
    setNotice(null);
    try {
      const parsedData: Record<string, string | number | boolean | null> = {};
      let beneficiaryCount = 0;
      for (const fld of submitModalForm.fields) {
        const raw = submitValues[fld.fieldKey] ?? '';
        if (fld.fieldType === 'NUMBER' || fld.fieldType === 'DECIMAL') {
          const n = raw === '' ? null : Number(raw);
          parsedData[fld.fieldKey] = n !== null && Number.isFinite(n) ? n : null;
          if (
            n !== null &&
            Number.isFinite(n) &&
            /beneficiar|participant|farmer|member|count/i.test(fld.label + ' ' + fld.fieldKey)
          ) {
            beneficiaryCount = Math.max(beneficiaryCount, Math.round(n));
          }
        } else if (fld.fieldType === 'CHECKBOX') {
          parsedData[fld.fieldKey] = raw === 'true' || raw === 'Yes';
        } else {
          parsedData[fld.fieldKey] = raw;
        }
      }

      const clientUuid = `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const collectedIso = new Date(`${submitDate}T12:00:00Z`).toISOString();

      await apiFetch('/api/submissions/sync', {
        method: 'POST',
        body: JSON.stringify({
          submissions: [
            {
              clientSubmissionId: clientUuid,
              formId: submitModalForm.id,
              beneficiaryCount,
              collectedAt: collectedIso,
              dataJson: parsedData,
            },
          ],
        }),
      });

      const linkedProj = projects.find((p) => p.id === submitModalForm.projectId);
      try {
        await addCustomFormSubmissionInFirestore({
          id: clientUuid,
          formId: submitModalForm.id,
          formTitle: submitModalForm.title,
          ngoId: user?.organizationId || 'org_workspace',
          ngoName: user?.organizationName || 'NGO Workspace',
          projectId: submitModalForm.projectId || 'general',
          projectName: linkedProj?.name || submitModalForm.projectName || 'General Program',
          submittedAt: collectedIso,
          fields: parsedData,
          source: 'form_submission',
          uploadedBy: user?.email || user?.fullName || 'staff',
        });
      } catch {
        // Non-fatal if NGO staff session is not Google-authenticated
      }

      window.dispatchEvent(new Event('impactmis:submissions-updated'));
      setSubmitModalForm(null);
      setNotice(t('forms.entrySubmitted', 'Form entry saved and reflected in Dashboard & Reports!'));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit form entry');
    } finally {
      setSubmittingEntry(false);
    }
  }

  function handleDownloadTemplate(form?: FormTemplate | null) {
    setError(null);
    try {
      downloadCustomFormExcelTemplate(form ?? forms[0] ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Template download failed');
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">
            {t('forms.title', 'Custom MIS Forms & Bulk Excel Upload')}
          </h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">
            {t(
              'forms.subtitle',
              'Build custom field templates, upload Excel data in bulk, submit entries, and view live auto-generated dashboards & reports.'
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleDownloadTemplate(forms[0] ?? null)}
            className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/70 bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-emerald-100 hover:bg-emerald-800 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Download className="h-4 w-4 text-emerald-300" />
            {t('forms.downloadTemplate', 'Download Template')} (.xlsx)
          </button>
          <button
            type="button"
            onClick={() => {
              setBulkModalFormId(forms[0]?.id);
              setBulkModalOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/70 bg-emerald-800 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Upload className="h-4 w-4 text-emerald-300" />
            {t('forms.uploadExcel', 'Upload Excel')}
          </button>
          {forms.length > 0 && (
            <button
              type="button"
              onClick={() => openQuickSubmit(forms[0])}
              className="inline-flex items-center gap-2 rounded-xl border border-emerald-600/60 bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-emerald-100 hover:bg-emerald-800 whitespace-nowrap shrink-0 transition-colors"
            >
              <Send className="h-4 w-4 text-emerald-300" />
              {t('forms.submitData', 'Submit Data')}
            </button>
          )}
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-emerald-600/60 bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-emerald-100 hover:bg-emerald-800 whitespace-nowrap shrink-0 transition-colors">
            <FileSpreadsheet className="h-4 w-4 text-emerald-300" />
            {t('forms.autoGenExcel', 'Auto-Generate from Excel')}
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={handleExcelAutoGen}
              className="hidden"
            />
          </label>
          <button
            type="button"
            onClick={openNewBuilder}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-emerald-950 hover:bg-emerald-400 whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="h-4 w-4" />
            {t('forms.buildNew', 'Build New Form')}
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {notice}
        </div>
      )}

      {builderOpen && (
        <form
          onSubmit={handleSaveForm}
          className="rounded-2xl border border-slate-200 bg-white p-6 space-y-6"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-lg font-bold text-slate-900">
              {editingId ? 'Edit MIS Form & Linked Widgets' : 'Custom Form Builder'}
            </h2>
            <button
              type="button"
              onClick={() => setBuilderOpen(false)}
              className="p-1 text-slate-400 hover:text-slate-700"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="fb-title" className="text-xs font-medium text-slate-700">
                Form Title *
              </label>
              <input
                id="fb-title"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Household Water Tap Survey"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="fb-proj" className="text-xs font-medium text-slate-700">
                Linked Project *
              </label>
              <select
                id="fb-proj"
                required
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select Project *</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="fb-act" className="text-xs font-medium text-slate-700">
                Linked Activity
              </label>
              <select
                id="fb-act"
                value={activityId}
                onChange={(e) => setActivityId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">None / General</option>
                {activities
                  .filter((a) => !projectId || a.projectId === projectId)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="fb-desc" className="text-xs font-medium text-slate-700">
              Field Guidance / Description
            </label>
            <input
              id="fb-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Form Questions (Drag or use arrows to reorder)
              </h3>
              <button
                type="button"
                onClick={() =>
                  setFields([
                    ...fields,
                    {
                      fieldKey: `field_${fields.length + 1}`,
                      label: `Question ${fields.length + 1}`,
                      fieldType: 'TEXT',
                      isRequired: false,
                      orderIndex: fields.length,
                      optionsJson: null,
                    },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Question
              </button>
            </div>

            <div className="space-y-2">
              {fields.map((fld, idx) => (
                <div
                  key={`${fld.fieldKey}-${idx}`}
                  draggable
                  onDragStart={() => setDragIndex(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragIndex !== null && dragIndex !== idx) {
                      moveField(dragIndex, idx);
                    }
                    setDragIndex(null);
                  }}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <GripVertical className="h-4 w-4 text-slate-400 cursor-grab shrink-0" />
                    <input
                      required
                      aria-label="Question label"
                      value={fld.label}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFields(
                          fields.map((item, i) =>
                            i === idx
                              ? {
                                  ...item,
                                  label: val,
                                  fieldKey: editingId ? item.fieldKey : slugKey(val, idx),
                                }
                              : item
                          )
                        );
                      }}
                      placeholder="Question label"
                      className="flex-1 min-w-[180px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                    />
                    <select
                      aria-label="Field type"
                      value={fld.fieldType}
                      onChange={(e) =>
                        setFields(
                          fields.map((item, i) =>
                            i === idx
                              ? { ...item, fieldType: e.target.value as FieldType }
                              : item
                          )
                        )
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      {FIELD_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 px-2">
                      <input
                        type="checkbox"
                        checked={fld.isRequired}
                        onChange={(e) =>
                          setFields(
                            fields.map((item, i) =>
                              i === idx ? { ...item, isRequired: e.target.checked } : item
                            )
                          )
                        }
                      />
                      Required
                    </label>
                    <button
                      type="button"
                      aria-label="Move question up"
                      onClick={() => moveField(idx, idx - 1)}
                      className="rounded p-1 text-slate-500 hover:bg-white"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Move question down"
                      onClick={() => moveField(idx, idx + 1)}
                      className="rounded p-1 text-slate-500 hover:bg-white"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Remove question"
                      onClick={() => setFields(fields.filter((_, i) => i !== idx))}
                      className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {(fld.fieldType === 'SELECT' || fld.fieldType === 'RADIO') && (
                    <input
                      value={(fld.optionsJson ?? []).join(', ')}
                      onChange={(e) =>
                        setFields(
                          fields.map((item, i) =>
                            i === idx
                              ? {
                                  ...item,
                                  optionsJson: e.target.value
                                    .split(',')
                                    .map((s) => s.trim())
                                    .filter(Boolean),
                                }
                              : item
                          )
                        )
                      }
                      placeholder="Comma-separated options (e.g. Option A, Option B)"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-3 border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <BarChart3 className="h-4 w-4 text-teal-700" />
                Linked Dashboard Widgets
              </div>
              <button
                type="button"
                onClick={() =>
                  setWidgets([
                    ...widgets,
                    {
                      title: 'New Form Metric',
                      widgetType: 'KPI_CARD',
                      metricCategory: 'OUTPUT',
                      metricFieldKey: fields[0]?.fieldKey ?? '_count',
                      aggregation: 'SUM',
                      groupByFieldKey: null,
                      targetValue: null,
                    },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Link Widget
              </button>
            </div>

            {widgets.map((w, idx) => (
              <div
                key={idx}
                className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 md:grid-cols-6"
              >
                <input
                  required
                  value={w.title}
                  onChange={(e) =>
                    setWidgets(
                      widgets.map((item, i) => (i === idx ? { ...item, title: e.target.value } : item))
                    )
                  }
                  placeholder="Widget Title"
                  className="md:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <select
                  value={w.widgetType}
                  onChange={(e) =>
                    setWidgets(
                      widgets.map((item, i) =>
                        i === idx ? { ...item, widgetType: e.target.value as WidgetType } : item
                      )
                    )
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                >
                  {WIDGET_TYPES.map((wt) => (
                    <option key={wt} value={wt}>
                      {wt}
                    </option>
                  ))}
                </select>
                <select
                  value={w.metricCategory}
                  onChange={(e) =>
                    setWidgets(
                      widgets.map((item, i) =>
                        i === idx
                          ? { ...item, metricCategory: e.target.value as DashboardMetricCategory }
                          : item
                      )
                    )
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                >
                  {METRIC_CATEGORIES.map((mc) => (
                    <option key={mc} value={mc}>
                      {mc}
                    </option>
                  ))}
                </select>
                <select
                  value={w.metricFieldKey}
                  onChange={(e) =>
                    setWidgets(
                      widgets.map((item, i) =>
                        i === idx ? { ...item, metricFieldKey: e.target.value } : item
                      )
                    )
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                >
                  <option value="_count">Submission Count</option>
                  {fields.map((f) => (
                    <option key={f.fieldKey} value={f.fieldKey}>
                      {f.label}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-1">
                  <select
                    value={w.aggregation}
                    onChange={(e) =>
                      setWidgets(
                        widgets.map((item, i) =>
                          i === idx
                            ? { ...item, aggregation: e.target.value as AggregationType }
                            : item
                        )
                      )
                    }
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                  >
                    <option value="SUM">SUM</option>
                    <option value="COUNT">COUNT</option>
                    <option value="AVG">AVG</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setWidgets(widgets.filter((_, i) => i !== idx))}
                    className="rounded p-1.5 text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setBuilderOpen(false)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Save Form &amp; Publish
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">Loading MIS forms...</div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {forms.map((f) => (
            <div
              key={f.id}
              className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow space-y-3 flex flex-col justify-between"
            >
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-emerald-700">
                      {f.projectCode} · {f.sourceType === 'EXCEL_IMPORT' ? 'Excel Import' : 'Form Builder'} · v{f.version}
                    </div>
                    <h3 className="text-base font-bold text-emerald-950">{f.title}</h3>
                  </div>
                  <span className="text-xs tabular-nums font-semibold text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-lg whitespace-nowrap">
                    {f.submissionCount ?? 0} submissions
                  </span>
                </div>
                {f.description && <p className="text-xs text-slate-600">{f.description}</p>}
                <div className="text-xs text-slate-500 pt-1">
                  {f.fields.length} questions · {f.widgets.length} linked dashboard widget(s)
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-emerald-50 pt-3">
                <button
                  type="button"
                  onClick={() => openAutoDashboard(f)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap transition-colors"
                >
                  <LayoutDashboard className="h-3.5 w-3.5" />
                  {t('forms.autoDashboard', 'Auto Dashboard')}
                </button>
                {onOpenAutoReport && (
                  <button
                    type="button"
                    onClick={() => onOpenAutoReport(`form:${f.id}`)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 whitespace-nowrap transition-colors"
                  >
                    <FileBarChart2 className="h-3.5 w-3.5" />
                    {t('forms.autoReport', 'Auto Report')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openEditBuilder(f)}
                  className="rounded-xl border border-emerald-200 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 whitespace-nowrap transition-colors"
                >
                  Edit Builder
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadTemplate(f)}
                  className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 whitespace-nowrap transition-colors"
                >
                  <Download className="h-3.5 w-3.5" />
                  Template
                </button>
                <button
                  type="button"
                  onClick={() => openQuickSubmit(f)}
                  className="inline-flex items-center gap-1 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 whitespace-nowrap transition-colors"
                >
                  <Send className="h-3.5 w-3.5" />
                  {t('forms.submitData', 'Submit Data')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBulkModalFormId(f.id);
                    setBulkModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-xl border border-emerald-800 bg-emerald-950 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-900 whitespace-nowrap transition-colors"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {t('forms.uploadExcel', 'Upload Excel')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Module 3: Auto-Generated Form Dashboard Modal */}
      {autoDashOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="auto-dash-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 p-4"
        >
          <div className="w-full max-w-5xl max-h-[90vh] overflow-y-auto rounded-2xl border border-emerald-100 bg-[#f6fbf8] shadow-2xl">
            <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-emerald-200 bg-emerald-950 px-6 py-4 text-white">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  Zero-Code Auto-Generated Form Dashboard
                </div>
                <h2 id="auto-dash-title" className="text-lg font-bold text-white">
                  {autoDashData?.form.title ?? 'Loading Form Analytics...'}
                </h2>
                {autoDashData?.form.projectName && (
                  <p className="text-xs text-emerald-200/90">{autoDashData.form.projectName}</p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {autoDashData && (
                  <>
                    <button
                      type="button"
                      onClick={() => downloadCustomFormExcelTemplate(autoDashData.form)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/70 bg-emerald-900 px-3 py-2 text-xs font-semibold text-emerald-100 hover:bg-emerald-800 whitespace-nowrap transition-colors cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5 text-emerald-300" />
                      Download Template (.xlsx)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBulkModalFormId(autoDashData.form.id);
                        setBulkModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/70 bg-emerald-800 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 whitespace-nowrap transition-colors cursor-pointer"
                    >
                      <Upload className="h-3.5 w-3.5 text-emerald-300" />
                      Upload Excel Data
                    </button>
                  </>
                )}
                {autoDashData && onOpenAutoReport && (
                  <button
                    type="button"
                    onClick={() => {
                      const formId = autoDashData.form.id;
                      setAutoDashOpen(false);
                      onOpenAutoReport(`form:${formId}`);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-emerald-950 hover:bg-emerald-400 whitespace-nowrap transition-colors cursor-pointer"
                  >
                    <FileBarChart2 className="h-3.5 w-3.5" />
                    Open Full Report &amp; Export
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Close auto dashboard"
                  onClick={() => setAutoDashOpen(false)}
                  className="rounded-lg p-1.5 text-emerald-200 hover:bg-emerald-900 hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-6">
              {autoDashLoading || !autoDashData ? (
                <div className="flex items-center justify-center gap-2 py-16 text-sm text-emerald-800">
                  <Loader2 className="h-5 w-5 animate-spin text-emerald-700" />
                  Generating live charts from form schema &amp; submissions...
                </div>
              ) : (
                <>
                  {/* 4 Auto-Computed KPI Cards */}
                  <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                    <div className="rounded-2xl border border-emerald-100 bg-white p-4 shadow-xs">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                        <BarChart3 className="h-4 w-4 text-emerald-600" />
                        Total Submissions
                      </div>
                      <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-950">
                        {autoDashData.analytics.totalSubmissions.toLocaleString('en-IN')}
                      </div>
                      <div className="mt-1 text-xs text-slate-500">
                        {autoDashData.analytics.pendingCount} pending review
                      </div>
                    </div>

                    <div className="rounded-2xl border border-emerald-100 bg-white p-4 shadow-xs">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        Approved Records
                      </div>
                      <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-700">
                        {autoDashData.analytics.approvedCount.toLocaleString('en-IN')}
                      </div>
                      <div className="mt-1 text-xs text-slate-500">
                        {autoDashData.analytics.totalSubmissions > 0
                          ? `${Math.round(
                              (autoDashData.analytics.approvedCount /
                                autoDashData.analytics.totalSubmissions) *
                                100
                            )}% verification rate`
                          : 'Awaiting submissions'}
                      </div>
                    </div>

                    <div className="rounded-2xl border border-emerald-100 bg-white p-4 shadow-xs">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                        <Users className="h-4 w-4 text-emerald-600" />
                        Total Beneficiaries
                      </div>
                      <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-950">
                        {autoDashData.analytics.totalBeneficiaries.toLocaleString('en-IN')}
                      </div>
                      <div className="mt-1 text-xs text-slate-500">
                        Across {autoDashData.analytics.geographySeries.length} village(s)
                      </div>
                    </div>

                    <div className="rounded-2xl border border-emerald-100 bg-white p-4 shadow-xs">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                        <MapPin className="h-4 w-4 text-emerald-600" />
                        {autoDashData.analytics.primaryMetricLabel}
                      </div>
                      <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-950">
                        {autoDashData.analytics.primaryMetricSum.toLocaleString('en-IN')}
                      </div>
                      <div className="mt-1 text-xs text-slate-500">Auto-detected numeric sum</div>
                    </div>
                  </div>

                  {/* Auto-Generated Charts Row */}
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    {/* Trend Chart */}
                    <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs space-y-3">
                      <h3 className="text-sm font-bold text-emerald-950">
                        Monthly Trend (Beneficiaries &amp; Count)
                      </h3>
                      {autoDashData.analytics.trendSeries.length === 0 ? (
                        <div className="py-12 text-center text-xs text-slate-500">
                          No time-series submissions yet.
                        </div>
                      ) : (
                        <div className="h-56 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={autoDashData.analytics.trendSeries}>
                              <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                              <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#064e3b' }} />
                              <YAxis tick={{ fontSize: 11, fill: '#064e3b' }} width={40} />
                              <Tooltip />
                              <Legend wrapperStyle={{ fontSize: '11px' }} />
                              <Bar
                                dataKey="beneficiaries"
                                name="Beneficiaries"
                                fill="#047857"
                                radius={[5, 5, 0, 0]}
                                isAnimationActive={false}
                              />
                              <Bar
                                dataKey="submissions"
                                name="Submissions"
                                fill="#34d399"
                                radius={[5, 5, 0, 0]}
                                isAnimationActive={false}
                              />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      )}
                    </div>

                    {/* Geography Chart */}
                    <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs space-y-3">
                      <h3 className="text-sm font-bold text-emerald-950">
                        Geography Split by Village
                      </h3>
                      {autoDashData.analytics.geographySeries.length === 0 ? (
                        <div className="py-12 text-center text-xs text-slate-500">
                          No village-tagged records yet.
                        </div>
                      ) : (
                        <div className="h-56 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart
                              data={autoDashData.analytics.geographySeries.slice(0, 8)}
                              layout="vertical"
                              margin={{ left: 10, right: 16 }}
                            >
                              <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                              <XAxis type="number" tick={{ fontSize: 11, fill: '#064e3b' }} />
                              <YAxis
                                type="category"
                                dataKey="name"
                                width={95}
                                tick={{ fontSize: 11, fill: '#064e3b' }}
                              />
                              <Tooltip />
                              <Bar
                                dataKey="beneficiaries"
                                name="Beneficiaries"
                                fill="#059669"
                                radius={[0, 5, 5, 0]}
                                isAnimationActive={false}
                              />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Category / Beneficiary Split + Status Donut */}
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs space-y-3">
                      <h3 className="text-sm font-bold text-emerald-950">
                        {autoDashData.analytics.categoryBreakdown
                          ? `Category Breakdown · ${autoDashData.analytics.categoryBreakdown.fieldLabel}`
                          : 'Workflow Status Breakdown'}
                      </h3>
                      {(() => {
                        const pieData =
                          autoDashData.analytics.categoryBreakdown?.items ??
                          autoDashData.analytics.statusSplit;
                        if (pieData.length === 0) {
                          return (
                            <div className="py-12 text-center text-xs text-slate-500">
                              No categorical responses recorded yet.
                            </div>
                          );
                        }
                        return (
                          <div className="h-52 w-full">
                            <ResponsiveContainer width="100%" height="100%">
                              <PieChart>
                                <Pie
                                  data={pieData}
                                  dataKey="value"
                                  nameKey="name"
                                  innerRadius={38}
                                  outerRadius={68}
                                  paddingAngle={2}
                                  isAnimationActive={false}
                                >
                                  {pieData.map((_, i) => (
                                    <Cell
                                      key={i}
                                      fill={AUTO_CHART_COLORS[i % AUTO_CHART_COLORS.length]}
                                    />
                                  ))}
                                </Pie>
                                <Tooltip />
                                <Legend wrapperStyle={{ fontSize: '11px' }} />
                              </PieChart>
                            </ResponsiveContainer>
                          </div>
                        );
                      })()}
                    </div>

                    {/* Recent Submissions Snapshot */}
                    <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs space-y-3">
                      <h3 className="text-sm font-bold text-emerald-950">
                        Recent Field Submissions ({autoDashData.submissions.length})
                      </h3>
                      <div className="max-h-52 overflow-y-auto divide-y divide-emerald-50 text-xs">
                        {autoDashData.submissions.length === 0 ? (
                          <p className="py-10 text-center text-slate-500">
                            No submissions yet for this form.
                          </p>
                        ) : (
                          autoDashData.submissions.slice(0, 8).map((s) => (
                            <div
                              key={s.id}
                              className="flex items-center justify-between gap-2 py-2.5"
                            >
                              <div>
                                <div className="font-semibold text-emerald-950">
                                  {s.villageName ?? 'General Area'} · {s.submittedByName}
                                </div>
                                <div className="text-slate-500">
                                  {formatDateDDMMYYYY(s.collectedAt)} · {s.status}
                                </div>
                              </div>
                              <div className="font-bold tabular-nums text-emerald-700 whitespace-nowrap">
                                {s.beneficiaryCount.toLocaleString('en-IN')} ben.
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 4.4 Bulk Excel Upload Modal (Firestore writeBatch + Mapping + Validation) */}
      {bulkModalOpen && (
        <BulkExcelUploadModal
          key={bulkModalFormId || 'new-upload'}
          open={bulkModalOpen}
          onClose={() => setBulkModalOpen(false)}
          user={user}
          forms={forms}
          projects={projects}
          initialFormId={bulkModalFormId}
          existingSubmissions={fsExistingSubmissions}
          onCompleted={() => {
            window.dispatchEvent(new Event('impactmis:submissions-updated'));
            void loadAll();
            if (autoDashOpen && autoDashData) {
              const target = forms.find((f) => f.id === autoDashData.form.id);
              if (target) void openAutoDashboard(target);
            }
          }}
          onNavigateToDashboard={onNavigateToDashboard}
        />
      )}

      {/* Quick Submit Entry Modal */}
      {submitModalForm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="quick-submit-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 p-4"
        >
          <form
            onSubmit={handleQuickSubmitEntry}
            className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-emerald-100 bg-white p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-emerald-100 pb-3">
              <div>
                <h2 id="quick-submit-title" className="text-base font-bold text-emerald-950">
                  {t('forms.submitData', 'Submit Data')} · {submitModalForm.title}
                </h2>
                <p className="text-xs text-slate-500">
                  Data is saved directly to Firestore and immediately updates Dashboard Insights &amp; Reports.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close submit modal"
                onClick={() => setSubmitModalForm(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-emerald-50 hover:text-emerald-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Submission Date *
                </label>
                <DateInputDDMMYYYY
                  required
                  aria-label="Submission Date"
                  value={submitDate}
                  onChange={(iso) => setSubmitDate(iso)}
                  className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
                />
              </div>

              {submitModalForm.fields.map((fld) => (
                <div key={fld.fieldKey}>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {fld.label} {fld.isRequired ? '*' : ''}
                  </label>
                  {fld.fieldType === 'SELECT' || fld.fieldType === 'RADIO' ? (
                    <select
                      required={fld.isRequired}
                      value={submitValues[fld.fieldKey] ?? ''}
                      onChange={(e) =>
                        setSubmitValues((prev) => ({ ...prev, [fld.fieldKey]: e.target.value }))
                      }
                      className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
                    >
                      <option value="">Select...</option>
                      {(fld.optionsJson ?? []).map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  ) : fld.fieldType === 'CHECKBOX' ? (
                    <select
                      value={submitValues[fld.fieldKey] ?? 'false'}
                      onChange={(e) =>
                        setSubmitValues((prev) => ({ ...prev, [fld.fieldKey]: e.target.value }))
                      }
                      className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
                    >
                      <option value="false">No</option>
                      <option value="true">Yes</option>
                    </select>
                  ) : fld.fieldType === 'TEXTAREA' ? (
                    <textarea
                      rows={3}
                      required={fld.isRequired}
                      value={submitValues[fld.fieldKey] ?? ''}
                      onChange={(e) =>
                        setSubmitValues((prev) => ({ ...prev, [fld.fieldKey]: e.target.value }))
                      }
                      className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm text-emerald-950"
                    />
                  ) : fld.fieldType === 'DATE' ? (
                    <DateInputDDMMYYYY
                      required={fld.isRequired}
                      aria-label={fld.label}
                      value={submitValues[fld.fieldKey] ?? ''}
                      onChange={(iso) =>
                        setSubmitValues((prev) => ({ ...prev, [fld.fieldKey]: iso }))
                      }
                      className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
                    />
                  ) : (
                    <input
                      type={
                        fld.fieldType === 'NUMBER' || fld.fieldType === 'DECIMAL'
                          ? 'number'
                          : 'text'
                      }
                      step={fld.fieldType === 'DECIMAL' ? 'any' : undefined}
                      required={fld.isRequired}
                      value={submitValues[fld.fieldKey] ?? ''}
                      onChange={(e) =>
                        setSubmitValues((prev) => ({ ...prev, [fld.fieldKey]: e.target.value }))
                      }
                      className="w-full rounded-xl border border-emerald-200 px-3 py-2 text-sm text-emerald-950"
                    />
                  )}
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 border-t border-emerald-100 pt-3">
              <button
                type="button"
                onClick={() => setSubmitModalForm(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={submittingEntry}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                {submittingEntry && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('common.save', 'Save Submission')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

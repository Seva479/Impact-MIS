import React, { useEffect, useMemo, useState } from 'react';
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
  BarChart3,
  FileSpreadsheet,
  Inbox,
  Layers,
  PieChart as PieChartIcon,
  TrendingUp,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { auth } from '../../lib/firebase';
import {
  subscribeCustomFormSubmissions,
  type FirestoreCustomFormSubmission,
} from '../../lib/firestoreService';
import { useI18n } from '../../lib/i18n';
import type { AuthUser, FormSubmission, FormTemplate, Project } from '../../types/mis';

const CHART_COLORS = [
  '#047857',
  '#10b981',
  '#0f766e',
  '#34d399',
  '#15803d',
  '#65a30d',
  '#0d9488',
  '#059669',
];

export interface UnifiedSubmissionRecord {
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

export const CustomFormInsightsSection: React.FC<{
  user?: AuthUser;
  projects: Project[];
}> = ({ user, projects }) => {
  const { t } = useI18n();
  const [fsSubmissions, setFsSubmissions] = useState<FirestoreCustomFormSubmission[]>([]);
  const [apiSubmissions, setApiSubmissions] = useState<UnifiedSubmissionRecord[]>([]);
  const [firebaseUid, setFirebaseUid] = useState<string | null>(() => auth.currentUser?.uid ?? null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUid(fbUser?.uid ?? null);
    });
    return () => unsubAuth();
  }, []);

  // Real-time Firestore onSnapshot listener on custom_form_submissions
  useEffect(() => {
    if (!firebaseUid) {
      setFsSubmissions([]);
      return;
    }
    const ngoFilter = user?.organizationId ?? null;
    const unsub = subscribeCustomFormSubmissions(ngoFilter, (rows) => {
      setFsSubmissions(rows);
      setLoading(false);
    });
    return () => unsub();
  }, [firebaseUid, user?.organizationId]);

  // Also fetch backend custom form submissions so email/password NGO sessions always reflect live data
  useEffect(() => {
    let cancelled = false;
    async function loadApiSubmissions() {
      try {
        const [subRes, formRes] = await Promise.all([
          apiFetch<{ submissions: FormSubmission[] }>('/api/submissions'),
          apiFetch<{ forms: FormTemplate[] }>('/api/forms'),
        ]);
        if (cancelled) return;
        const formMap = new Map(formRes.forms.map((f) => [f.id, f]));
        const projectMap = new Map(projects.map((p) => [p.id, p.name]));
        const mapped: UnifiedSubmissionRecord[] = subRes.submissions.map((s) => {
          const fm = formMap.get(s.formId);
          return {
            id: s.id,
            formId: s.formId,
            formTitle: s.formTitle || fm?.title || 'Custom Form',
            ngoId: user?.organizationId ?? 'org_workspace',
            ngoName: user?.organizationName ?? 'NGO Workspace',
            projectId: s.projectId,
            projectName: s.projectName || projectMap.get(s.projectId) || 'General Program',
            submittedAt: s.collectedAt,
            fields: (s.dataJson ?? {}) as Record<string, string | number | boolean | null>,
            source: 'form_submission',
          };
        });
        setApiSubmissions(mapped);
      } catch {
        // non-fatal if user doesn't have API access
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadApiSubmissions();
    const handler = () => void loadApiSubmissions();
    window.addEventListener('impactmis:submissions-updated', handler);
    return () => {
      cancelled = true;
      window.removeEventListener('impactmis:submissions-updated', handler);
    };
  }, [projects, user?.organizationId, user?.organizationName]);

  // Merge Firestore (primary real-time source) + API submissions deduplicated by id
  const submissions: UnifiedSubmissionRecord[] = useMemo(() => {
    const byId = new Map<string, UnifiedSubmissionRecord>();
    for (const s of apiSubmissions) {
      byId.set(s.id, s);
    }
    for (const fs of fsSubmissions) {
      byId.set(fs.id, {
        id: fs.id,
        formId: fs.formId,
        formTitle: fs.formTitle || fs.formId,
        ngoId: fs.ngoId,
        ngoName: fs.ngoName || user?.organizationName || 'NGO',
        projectId: fs.projectId,
        projectName: fs.projectName || 'General Program',
        submittedAt: fs.submittedAt,
        fields: fs.fields || {},
        source: fs.source || 'form_submission',
      });
    }
    return Array.from(byId.values()).sort((a, b) =>
      String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''))
    );
  }, [apiSubmissions, fsSubmissions, user?.organizationName]);

  // 1. Submissions grouped by Project/Program (BarChart)
  const byProject = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of submissions) {
      const label = s.projectName || 'Unassigned Program';
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
  }, [submissions]);

  // 2. Submissions over time (LineChart grouped by YYYY-MM-DD or YYYY-MM)
  const overTime = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of submissions) {
      const iso = String(s.submittedAt || '').slice(0, 10);
      const bucket = iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : 'Unknown';
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .filter(([k]) => k !== 'Unknown')
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, submissionsCount]) => ({ date, submissions: submissionsCount }));
  }, [submissions]);

  // 3. Key field distributions (detect best categorical field for PieChart + numeric fields for BarChart)
  const { categoricalFieldName, categoricalData, numericTotals } = useMemo(() => {
    const catMap = new Map<string, Map<string, number>>();
    const numMap = new Map<string, { sum: number; count: number }>();

    for (const s of submissions) {
      for (const [key, val] of Object.entries(s.fields || {})) {
        if (val === null || val === undefined || val === '') continue;
        if (typeof val === 'number' && Number.isFinite(val)) {
          const prev = numMap.get(key) ?? { sum: 0, count: 0 };
          numMap.set(key, { sum: prev.sum + val, count: prev.count + 1 });
        } else if (typeof val === 'string' && !Number.isNaN(Number(val)) && val.trim() !== '') {
          const n = Number(val);
          const prev = numMap.get(key) ?? { sum: 0, count: 0 };
          numMap.set(key, { sum: prev.sum + n, count: prev.count + 1 });
        } else {
          const strVal = typeof val === 'boolean' ? (val ? 'Yes' : 'No') : String(val).trim();
          if (!strVal || strVal.length > 60) continue;
          if (!catMap.has(key)) catMap.set(key, new Map());
          const inner = catMap.get(key)!;
          inner.set(strVal, (inner.get(strVal) ?? 0) + 1);
        }
      }
    }

    // Pick categorical field with highest coverage and 2-12 distinct options
    let bestCatKey = '';
    let bestCatScore = -1;
    for (const [k, inner] of catMap.entries()) {
      const distinct = inner.size;
      const total = Array.from(inner.values()).reduce((a, b) => a + b, 0);
      if (distinct >= 1 && distinct <= 12 && total > bestCatScore) {
        bestCatKey = k;
        bestCatScore = total;
      }
    }

    const catDist = bestCatKey
      ? Array.from(catMap.get(bestCatKey)!.entries())
          .map(([name, value]) => ({ name, value }))
          .sort((a, b) => b.value - a.value)
          .slice(0, 8)
      : [];

    const numDist = Array.from(numMap.entries())
      .map(([field, stats]) => ({
        field: field.replace(/_/g, ' '),
        total: Math.round(stats.sum * 100) / 100,
        average: Math.round((stats.sum / stats.count) * 100) / 100,
      }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 6);

    return {
      categoricalFieldName: bestCatKey.replace(/_/g, ' '),
      categoricalData: catDist,
      numericTotals: numDist,
    };
  }, [submissions]);

  const excelCount = submissions.filter((s) => s.source === 'excel_upload').length;
  const uniqueFormsCount = new Set(submissions.map((s) => s.formId)).size;

  return (
    <section
      aria-labelledby="custom-form-insights-heading"
      className="rounded-2xl border border-emerald-200/80 bg-white p-6 shadow-sm space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-100 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-800">
            <FileSpreadsheet className="h-5 w-5" />
          </div>
          <div>
            <h2
              id="custom-form-insights-heading"
              className="text-lg font-bold text-emerald-950"
            >
              {t('dashboard.customFormInsights', 'Custom Form Insights')}
            </h2>
            <p className="text-xs text-slate-600">
              {t(
                'dashboard.customFormInsightsSub',
                'Live real-time analytics from all submitted custom forms and bulk Excel uploads.'
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <div className="rounded-xl border border-emerald-100 bg-emerald-50/70 px-3.5 py-2 text-right">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800/80">
              {t('dashboard.totalSubmissions', 'Total Submissions')}
            </div>
            <div className="text-xl font-bold tabular-nums text-emerald-950">
              {submissions.length}
            </div>
          </div>
          <div className="rounded-xl border border-emerald-100 bg-slate-50 px-3.5 py-2 text-right">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Active Forms
            </div>
            <div className="text-xl font-bold tabular-nums text-emerald-950">
              {uniqueFormsCount}
            </div>
          </div>
          {excelCount > 0 && (
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/40 px-3.5 py-2 text-right">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
                Excel Imports
              </div>
              <div className="text-xl font-bold tabular-nums text-emerald-950">{excelCount}</div>
            </div>
          )}
        </div>
      </div>

      {loading && submissions.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-500">{t('common.loading')}</div>
      ) : submissions.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-emerald-200 bg-emerald-50/40 py-12 px-4 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-emerald-700 shadow-xs">
            <Inbox className="h-6 w-6" />
          </div>
          <p className="mt-3 text-base font-bold text-emerald-950">
            {t('dashboard.noCustomFormData', 'No custom form data yet')}
          </p>
          <p className="mt-1 max-w-md text-xs text-slate-600">
            Submit a custom form entry or upload a bulk Excel sheet to see real-time graphs here automatically.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Submissions by Project / Program (Bar Chart) */}
          <div className="rounded-xl border border-emerald-100 bg-emerald-50/20 p-4">
            <div className="mb-3 flex items-center gap-2 text-sm font-bold text-emerald-950">
              <BarChart3 className="h-4 w-4 text-emerald-700" />
              {t('dashboard.submissionsByProject', 'Submissions by Project / Program')}
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={byProject} margin={{ top: 8, right: 12, left: -12, bottom: 18 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                  <XAxis
                    dataKey="name"
                    tick={{ fontSize: 11, fill: '#064e3b' }}
                    interval={0}
                    angle={-15}
                    textAnchor="end"
                  />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#064e3b' }} />
                  <Tooltip />
                  <Bar dataKey="count" name="Submissions" fill="#047857" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Submissions Over Time (Line Chart) */}
          <div className="rounded-xl border border-emerald-100 bg-emerald-50/20 p-4">
            <div className="mb-3 flex items-center gap-2 text-sm font-bold text-emerald-950">
              <TrendingUp className="h-4 w-4 text-emerald-700" />
              {t('dashboard.submissionsOverTime', 'Submissions Over Time')}
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={overTime} margin={{ top: 8, right: 16, left: -12, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#064e3b' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#064e3b' }} />
                  <Tooltip />
                  <Line
                    type="monotone"
                    dataKey="submissions"
                    name="Submissions"
                    stroke="#047857"
                    strokeWidth={2.5}
                    dot={{ r: 4, fill: '#10b981' }}
                    activeDot={{ r: 6 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Key Field Distribution — Categorical Pie Chart */}
          {categoricalData.length > 0 && (
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/20 p-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-bold text-emerald-950">
                <PieChartIcon className="h-4 w-4 text-emerald-700" />
                {t('dashboard.fieldDistributions', 'Key Field Distributions')}:{' '}
                <span className="capitalize text-emerald-700">{categoricalFieldName}</span>
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={categoricalData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      outerRadius={82}
                      label
                    >
                      {categoricalData.map((_, idx) => (
                        <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* Key Field Distribution — Numeric Field Totals Bar Chart */}
          {numericTotals.length > 0 && (
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/20 p-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-bold text-emerald-950">
                <Layers className="h-4 w-4 text-emerald-700" />
                Numeric Field Totals (Custom Form Metrics)
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={numericTotals} margin={{ top: 8, right: 16, left: 0, bottom: 18 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                    <XAxis
                      dataKey="field"
                      tick={{ fontSize: 11, fill: '#064e3b' }}
                      interval={0}
                      angle={-12}
                      textAnchor="end"
                    />
                    <YAxis tick={{ fontSize: 11, fill: '#064e3b' }} />
                    <Tooltip />
                    <Bar dataKey="total" name="Sum" fill="#10b981" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

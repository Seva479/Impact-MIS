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
  BarChart3,
  Calendar,
  FileText,
  Loader2,
  MapPin,
  Printer,
  Sparkles,
  Target,
  Users,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { parseMarkdownToStructuredBlocks } from '../../utils/misLogic';
import type { AnalyticalReport, Project, Village } from '../../types/mis';

interface ReportSnapshot {
  kpis?: {
    totalSubmissions?: number;
    approvedSubmissions?: number;
    pendingApprovals?: number;
    totalBeneficiaries?: number;
    targetBeneficiaries?: number;
    physicalProgressPct?: number;
  };
  monthlyTrend?: { month: string; beneficiaries: number; submissions: number }[];
  villageStats?: { name: string; beneficiaries: number; submissions: number }[];
  targetProgress?: {
    id: string;
    title: string;
    level: string;
    actualQuantity: number;
    targetQuantity: number;
    attainmentPct: number;
  }[];
}

const REPORT_GREEN_COLORS = ['#047857', '#10b981', '#065f46', '#34d399', '#15803d', '#65a30d'];

function renderInlineBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*.*?\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-emerald-950">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part.replace(/\*(.*?)\*/g, '$1')}</React.Fragment>;
  });
}

function renderStructuredMarkdown(markdown: string) {
  const blocks = parseMarkdownToStructuredBlocks(markdown);

  return blocks.map((block, idx) => {
    switch (block.type) {
      case 'hr':
        return <hr key={idx} className="my-4 border-emerald-100" />;
      case 'heading':
        if (block.level === 2) {
          return (
            <h3
              key={idx}
              className="mt-5 mb-2 border-l-4 border-emerald-600 pl-3 text-base font-bold text-emerald-950"
            >
              {renderInlineBold(block.text)}
            </h3>
          );
        }
        return (
          <h4 key={idx} className="mt-3 mb-1.5 text-sm font-bold text-emerald-900">
            {renderInlineBold(block.text)}
          </h4>
        );
      case 'paragraph':
        return (
          <p key={idx} className="text-sm text-slate-700 leading-relaxed">
            {renderInlineBold(block.text)}
          </p>
        );
      case 'list':
        return (
          <ul key={idx} className="my-2 space-y-1.5 pl-5 list-disc marker:text-emerald-600">
            {block.items.map((item, li) => (
              <li key={li} className="text-sm text-slate-700 leading-relaxed">
                {renderInlineBold(item)}
              </li>
            ))}
          </ul>
        );
      case 'table':
        return (
          <div
            key={idx}
            className="my-4 overflow-x-auto rounded-xl border border-emerald-100 bg-white shadow-xs"
          >
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="border-b border-emerald-100 bg-emerald-50/80 text-xs font-bold uppercase text-emerald-900">
                <tr>
                  {block.headers.map((h, hi) => (
                    <th key={hi} className="px-3.5 py-2.5 whitespace-nowrap">
                      {renderInlineBold(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-emerald-50">
                {block.rows.map((row, ri) => (
                  <tr key={ri} className="hover:bg-emerald-50/35">
                    {row.map((cell, ci) => (
                      <td
                        key={ci}
                        className={`px-3.5 py-2.5 text-slate-700 ${
                          ci === 0 ? 'font-semibold text-emerald-950' : 'tabular-nums'
                        }`}
                      >
                        {renderInlineBold(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      default:
        return null;
    }
  });
}

export const ReportsView: React.FC = () => {
  const [reports, setReports] = useState<AnalyticalReport[]>([]);
  const [selected, setSelected] = useState<AnalyticalReport | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [villages, setVillages] = useState<Village[]>([]);

  const [title, setTitle] = useState('');
  const [filters, setFilters] = useState({
    projectId: 'ALL',
    villageId: 'ALL',
    startDate: '',
    endDate: '',
  });

  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [rRes, pRes, gRes] = await Promise.all([
        apiFetch<{ reports?: AnalyticalReport[] }>('/api/reports'),
        apiFetch<{ projects?: Project[] }>('/api/projects'),
        apiFetch<{ villages?: Village[] }>('/api/geography'),
      ]);
      const safeReports = Array.isArray(rRes?.reports)
        ? rRes.reports.filter((r): r is AnalyticalReport => Boolean(r && r.id))
        : [];
      const safeProjects = Array.isArray(pRes?.projects)
        ? pRes.projects.filter((p): p is Project => Boolean(p && p.id))
        : [];
      const safeVillages = Array.isArray(gRes?.villages)
        ? gRes.villages.filter((v): v is Village => Boolean(v && v.id))
        : [];

      setReports(safeReports);
      if (safeReports[0] && !selected) setSelected(safeReports[0]);
      setProjects(safeProjects);
      setVillages(safeVillages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load reports');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    setGenerating(true);
    setError(null);
    try {
      const res = await apiFetch<{ report?: AnalyticalReport }>('/api/reports/generate', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim() || undefined,
          filters,
        }),
      });
      if (!res?.report?.id) {
        throw new Error('AI report response was incomplete. Please try again.');
      }
      const created = res.report;
      setReports((prev) => [created, ...prev.filter((item) => Boolean(item && item.id))]);
      setSelected(created);
      setTitle('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI report generation failed');
    } finally {
      setGenerating(false);
    }
  }

  const validReports = reports.filter((r): r is AnalyticalReport => Boolean(r && r.id));
  const snapshot = (selected?.metricsSnapshotJson ?? {}) as ReportSnapshot;
  const monthlyTrend = Array.isArray(snapshot.monthlyTrend) ? snapshot.monthlyTrend : [];
  const villageStats = Array.isArray(snapshot.villageStats) ? snapshot.villageStats : [];

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-md flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-300">
            <Sparkles className="h-3.5 w-3.5" />
            Executive MEAL Intelligence
          </div>
          <h1 className="text-2xl font-bold text-white mt-0.5">AI-Powered Analytical Reports</h1>
          <p className="text-sm text-emerald-200/90">
            Generates comprehensive multi-section donor reports with embedded charts, graph narratives, structured tables, and strategic recommendations.
          </p>
        </div>
        {selected && (
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-emerald-950 hover:bg-emerald-400 transition-colors whitespace-nowrap"
          >
            <Printer className="h-4 w-4" />
            Print / Save PDF
          </button>
        )}
      </div>

      {/* Report Filter & Generator Bar */}
      <form
        onSubmit={handleGenerate}
        className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3.5"
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-6">
          <input
            placeholder="Report Title (e.g. Q4 Donor Impact Brief)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="md:col-span-2 rounded-xl border border-emerald-200 bg-emerald-50/30 px-3.5 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:bg-white focus:outline-none"
          />
          <select
            aria-label="Report Project Filter"
            value={filters.projectId}
            onChange={(e) => setFilters({ ...filters, projectId: e.target.value })}
            className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
          >
            <option value="ALL">All Projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Report Village Filter"
            value={filters.villageId}
            onChange={(e) => setFilters({ ...filters, villageId: e.target.value })}
            className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
          >
            <option value="ALL">All Villages</option>
            {villages.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          <input
            type="date"
            aria-label="Report Start Date"
            value={filters.startDate}
            onChange={(e) => setFilters({ ...filters, startDate: e.target.value })}
            className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950"
          />
          <input
            type="date"
            aria-label="Report End Date"
            value={filters.endDate}
            onChange={(e) => setFilters({ ...filters, endDate: e.target.value })}
            className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2 text-xs text-emerald-800/80">
            <Calendar className="h-3.5 w-3.5 text-emerald-600" />
            <span>
              Includes Executive Summary, Target &amp; Village Data Tables, Visual Charts + Graph Narratives, and Strategic Recommendations.
            </span>
          </div>
          <button
            type="submit"
            disabled={generating}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap transition-colors"
          >
            {generating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            {generating ? 'Synthesizing Report...' : 'Generate Comprehensive AI Report'}
          </button>
        </div>
      </form>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          {error}
        </div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">Loading analytical reports...</div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Saved Reports Rail */}
          <div className="lg:col-span-4 rounded-2xl border border-emerald-100 bg-white p-4 shadow-sm space-y-2.5 h-fit">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-emerald-900 pb-1 border-b border-emerald-50">
              <FileText className="h-3.5 w-3.5 text-emerald-700" />
              Generated Reports ({validReports.length})
            </div>
            {validReports.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                No reports generated yet. Select filters above and generate your first AI brief.
              </p>
            ) : (
              <div className="space-y-2">
                {validReports.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelected(r)}
                    className={`w-full rounded-xl border p-3.5 text-left transition-all ${
                      selected?.id === r.id
                        ? 'border-emerald-600 bg-emerald-50/80 shadow-xs'
                        : 'border-emerald-100 hover:bg-emerald-50/40'
                    }`}
                  >
                    <div className="text-sm font-bold text-emerald-950">{r.title}</div>
                    <div className="mt-1 text-xs text-slate-500">
                      {r.generatedByName} · {(r.createdAt ?? '').slice(0, 10)}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Executive Report Canvas */}
          <div className="lg:col-span-8 rounded-2xl border border-emerald-100 bg-white p-6 md:p-7 shadow-sm space-y-6">
            {selected ? (
              <>
                <div className="border-b border-emerald-100 pb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-emerald-700">
                      ImpactMIS Analytical Dossier
                    </div>
                    <h2 className="text-xl font-bold text-emerald-950 mt-0.5">{selected.title}</h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Prepared by {selected.generatedByName} on {(selected.createdAt ?? '').slice(0, 10)}
                    </p>
                  </div>
                </div>

                {/* Live Snapshot KPI Strip */}
                {snapshot.kpis && (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-3.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-emerald-800">
                        <Users className="h-3.5 w-3.5 text-emerald-700" />
                        Beneficiaries
                      </div>
                      <div className="mt-1 text-xl font-bold tabular-nums text-emerald-950">
                        {(snapshot.kpis.totalBeneficiaries ?? 0).toLocaleString('en-IN')}
                      </div>
                    </div>
                    <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-3.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-emerald-800">
                        <Target className="h-3.5 w-3.5 text-emerald-700" />
                        Attainment
                      </div>
                      <div className="mt-1 text-xl font-bold tabular-nums text-emerald-700">
                        {snapshot.kpis.physicalProgressPct ?? 0}%
                      </div>
                    </div>
                    <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-3.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-emerald-800">
                        <BarChart3 className="h-3.5 w-3.5 text-emerald-700" />
                        Records
                      </div>
                      <div className="mt-1 text-xl font-bold tabular-nums text-emerald-950">
                        {snapshot.kpis.totalSubmissions ?? 0}
                      </div>
                    </div>
                    <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-3.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-emerald-800">
                        <MapPin className="h-3.5 w-3.5 text-emerald-700" />
                        Villages
                      </div>
                      <div className="mt-1 text-xl font-bold tabular-nums text-emerald-950">
                        {villageStats.length}
                      </div>
                    </div>
                  </div>
                )}

                {/* Embedded Visual Graphs matching the AI Graph Descriptions */}
                {(monthlyTrend.length > 0 || villageStats.length > 0) && (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {monthlyTrend.length > 0 && (
                      <div className="rounded-xl border border-emerald-100 bg-emerald-50/25 p-4 space-y-2">
                        <div className="text-xs font-bold uppercase tracking-wide text-emerald-900">
                          Figure 1 · Monthly Beneficiary Reach Trend
                        </div>
                        <div className="h-48 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={monthlyTrend}>
                              <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                              <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#064e3b' }} />
                              <YAxis tick={{ fontSize: 11, fill: '#064e3b' }} width={36} />
                              <Tooltip />
                              <Bar
                                dataKey="beneficiaries"
                                name="Beneficiaries"
                                fill="#047857"
                                radius={[5, 5, 0, 0]}
                              />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    )}

                    {villageStats.length > 0 && (
                      <div className="rounded-xl border border-emerald-100 bg-emerald-50/25 p-4 space-y-2">
                        <div className="text-xs font-bold uppercase tracking-wide text-emerald-900">
                          Figure 2 · Village Beneficiary Distribution
                        </div>
                        <div className="h-48 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <PieChart>
                              <Pie
                                data={villageStats}
                                dataKey="beneficiaries"
                                nameKey="name"
                                innerRadius={32}
                                outerRadius={58}
                                paddingAngle={2}
                              >
                                {villageStats.map((_, idx) => (
                                  <Cell
                                    key={idx}
                                    fill={REPORT_GREEN_COLORS[idx % REPORT_GREEN_COLORS.length]}
                                  />
                                ))}
                              </Pie>
                              <Tooltip />
                              <Legend wrapperStyle={{ fontSize: '11px' }} />
                            </PieChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Structured AI Insights + Rendered HTML Data Tables */}
                <div className="space-y-2">
                  {renderStructuredMarkdown(selected.aiInsightsMarkdown ?? '')}
                </div>
              </>
            ) : (
              <div className="text-sm text-slate-500 py-12 text-center">
                Select filters above and click <strong>Generate Comprehensive AI Report</strong> to synthesize charts, tables, and strategic insights.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

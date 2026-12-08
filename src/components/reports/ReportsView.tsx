import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as XLSX from 'xlsx';
import { formatDateDDMMYYYY } from '../../utils/dateFormat';
import { DateInputDDMMYYYY } from '../common/DateInputDDMMYYYY';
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
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  Loader2,
  Mail,
  Map as MapIcon,
  MapPin,
  Printer,
  RotateCcw,
  Sparkles,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useI18n } from '../../lib/i18n';
import { buildSafeCsv } from '../../utils/dynamicEngine';
import { parseMarkdownToStructuredBlocks } from '../../utils/misLogic';
import { CustomFormReportsPanel } from './CustomFormReportsPanel';
import { UcPreviewModal } from '../finance/UcPreviewModal';
import type { AppRoute } from '../layout/Sidebar';
import type {
  AnalyticalReport,
  AuthUser,
  FinancialTransaction,
  GrantConfig,
  ScheduledReport,
} from '../../types/mis';

interface CatalogItem {
  key: string;
  module: 'MODULE_1' | 'MODULE_2' | 'CUSTOM_FORM';
  title: string;
  subtitle: string;
  recordCount?: number;
}

interface CatalogFilters {
  projects: { id: string; code: string; name: string }[];
  targets: { id: string; title: string; projectId: string }[];
  districts: { id: string; name: string }[];
  talukas: { id: string; name: string; districtId: string }[];
  villages: {
    id: string;
    name: string;
    talukaId: string;
    districtId: string;
    latitude: number | null;
    longitude: number | null;
  }[];
  grants: { id: string; name: string; donorName: string }[];
  users: { id: string; fullName: string; role: string }[];
}

interface ReportDatasetResponse {
  reportKey: string;
  module: 'MODULE_1' | 'MODULE_2' | 'CUSTOM_FORM';
  title: string;
  kpis: { label: string; value: string }[];
  columns: string[];
  rows: Record<string, unknown>[];
  analyzedSummaryRows: Record<string, unknown>[];
  charts: {
    trendLabel: string;
    trend: { label: string; value: number; secondary?: number }[];
    breakdownLabel: string;
    breakdown: { name: string; value: number }[];
  };
  mapPoints: {
    id: string;
    name: string;
    lat: number;
    lng: number;
    value: number;
    count: number;
    metricLabel: string;
  }[];
}

const REPORT_GREEN_COLORS = ['#047857', '#10b981', '#065f46', '#34d399', '#15803d', '#0f766e'];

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
            <h3 key={idx} className="mt-5 mb-2 text-base font-bold text-emerald-950">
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
            className="my-4 overflow-x-auto rounded-xl border border-emerald-100 bg-white"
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

const ReportLeafletMap: React.FC<{
  points: ReportDatasetResponse['mapPoints'];
}> = ({ points }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }

    const center: [number, number] =
      points.length > 0 ? [points[0].lat, points[0].lng] : [18.5204, 73.8567];

    const map = L.map(containerRef.current, {
      center,
      zoom: 9,
      scrollWheelZoom: false,
    });
    mapRef.current = map;

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);

    if (points.length > 0) {
      const bounds: L.LatLngExpression[] = [];
      for (const pt of points) {
        bounds.push([pt.lat, pt.lng]);
        const radius = Math.min(22, Math.max(8, 8 + Math.log10(Math.max(1, pt.value)) * 4));
        const marker = L.circleMarker([pt.lat, pt.lng], {
          radius,
          color: '#064e3b',
          weight: 2,
          fillColor: '#10b981',
          fillOpacity: 0.72,
        }).addTo(map);

        // Safe DOM popup without raw HTML injection
        const popupEl = document.createElement('div');
        const strong = document.createElement('strong');
        strong.textContent = pt.name;
        const br = document.createElement('br');
        const span = document.createElement('span');
        span.textContent = pt.metricLabel;
        popupEl.appendChild(strong);
        popupEl.appendChild(br);
        popupEl.appendChild(span);
        marker.bindPopup(popupEl);
      }
      if (bounds.length > 1) {
        map.fitBounds(L.latLngBounds(bounds), { padding: [36, 36] });
      }
    }

    return () => {
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
  }, [points]);

  return (
    <div className="space-y-4">
      <div
        ref={containerRef}
        className="h-[360px] w-full rounded-xl border border-emerald-200 bg-emerald-50/40 z-0"
      />
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {points.length === 0 ? (
          <div className="col-span-full rounded-xl border border-emerald-100 bg-emerald-50/30 p-4 text-center text-xs text-slate-600">
            No geo-tagged records match the current filters.
          </div>
        ) : (
          points.map((pt) => (
            <div
              key={pt.id}
              className="flex items-start justify-between gap-2 rounded-xl border border-emerald-100 bg-emerald-50/35 px-3.5 py-2.5 text-xs"
            >
              <div>
                <div className="font-bold text-emerald-950 flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                  {pt.name}
                </div>
                <div className="text-slate-600 mt-0.5">{pt.metricLabel}</div>
              </div>
              <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap">
                {pt.lat.toFixed(2)}, {pt.lng.toFixed(2)}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export const ReportsView: React.FC<{
  user: AuthUser;
  initialReportKey?: string;
  onNavigate?: (route: AppRoute) => void;
}> = ({ user, initialReportKey, onNavigate }) => {
  const { lang, t } = useI18n();
  const [hubMode, setHubMode] = useState<'explorer' | 'custom-forms' | 'saved'>('explorer');

  // Module 4 Dynamic Report Catalog & Dataset
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [filterMeta, setFilterMeta] = useState<CatalogFilters>({
    projects: [],
    targets: [],
    districts: [],
    talukas: [],
    villages: [],
    grants: [],
    users: [],
  });
  const [selectedKey, setSelectedKey] = useState<string>(
    initialReportKey || 'module1_activities'
  );
  const [filters, setFilters] = useState({
    startDate: '',
    endDate: '',
    projectId: 'ALL',
    targetId: 'ALL',
    districtId: 'ALL',
    talukaId: 'ALL',
    villageId: 'ALL',
    grantId: 'ALL',
    userId: 'ALL',
  });
  const [viewMode, setViewMode] = useState<'table' | 'charts' | 'map'>('table');
  const [dataset, setDataset] = useState<ReportDatasetResponse | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [loadingDataset, setLoadingDataset] = useState(false);

  // AI Analytical Summary per active report
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  // Scheduled Email Reports Modal
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [schedules, setSchedules] = useState<ScheduledReport[]>([]);
  const [schedForm, setSchedForm] = useState({
    frequency: 'WEEKLY' as 'DAILY' | 'WEEKLY' | 'MONTHLY',
    format: 'EXCEL' as 'EXCEL' | 'CSV' | 'PDF',
    recipients: user.email || '',
  });
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Saved Executive AI Briefs (secondary tab)
  const [savedBriefs, setSavedBriefs] = useState<AnalyticalReport[]>([]);
  const [selectedBrief, setSelectedBrief] = useState<AnalyticalReport | null>(null);
  const [briefTitle, setBriefTitle] = useState('');
  const [generatingBrief, setGeneratingBrief] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // UC (Utilization Certificate) 6-sheet Excel Preview Modal for Finance Report
  const [ucModalOpen, setUcModalOpen] = useState(false);
  const [ucLoading, setUcLoading] = useState(false);
  const [ucGrants, setUcGrants] = useState<GrantConfig[]>([]);
  const [ucTransactions, setUcTransactions] = useState<FinancialTransaction[]>([]);

  async function handleOpenUcPreview() {
    setUcLoading(true);
    setError(null);
    try {
      const [sRes, fRes] = await Promise.all([
        apiFetch<{ grants: GrantConfig[] }>('/api/default-forms/expenditure'),
        apiFetch<{ transactions: FinancialTransaction[] }>('/api/finance?projectId=ALL'),
      ]);
      setUcGrants(sRes.grants ?? []);
      setUcTransactions(fRes.transactions ?? []);
      setUcModalOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load finance data for UC report');
    } finally {
      setUcLoading(false);
    }
  }

  useEffect(() => {
    if (initialReportKey) {
      setSelectedKey(initialReportKey);
      setHubMode('explorer');
    }
  }, [initialReportKey]);

  async function loadCatalogAndMeta() {
    setLoadingCatalog(true);
    setError(null);
    try {
      const [catRes, schedRes, briefRes] = await Promise.all([
        apiFetch<{ catalog: CatalogItem[]; filters: CatalogFilters }>('/api/reports/catalog'),
        apiFetch<{ schedules: ScheduledReport[] }>('/api/reports/schedules'),
        apiFetch<{ reports?: AnalyticalReport[] }>('/api/reports'),
      ]);
      const safeCatalog = Array.isArray(catRes?.catalog) ? catRes.catalog : [];
      setCatalog(safeCatalog);
      if (catRes?.filters) {
        setFilterMeta({
          projects: catRes.filters.projects ?? [],
          targets: catRes.filters.targets ?? [],
          districts: catRes.filters.districts ?? [],
          talukas: catRes.filters.talukas ?? [],
          villages: catRes.filters.villages ?? [],
          grants: catRes.filters.grants ?? [],
          users: catRes.filters.users ?? [],
        });
      }
      setSchedules(Array.isArray(schedRes?.schedules) ? schedRes.schedules : []);
      const safeBriefs = Array.isArray(briefRes?.reports)
        ? briefRes.reports.filter((r): r is AnalyticalReport => Boolean(r && r.id))
        : [];
      setSavedBriefs(safeBriefs);
      if (safeBriefs[0] && !selectedBrief) setSelectedBrief(safeBriefs[0]);

      if (
        safeCatalog.length > 0 &&
        !safeCatalog.some((c) => c.key === selectedKey) &&
        !initialReportKey
      ) {
        setSelectedKey(safeCatalog[0].key);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load reports catalog');
    } finally {
      setLoadingCatalog(false);
    }
  }

  useEffect(() => {
    loadCatalogAndMeta();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadDataset(reportKey: string, currentFilters = filters) {
    setLoadingDataset(true);
    setError(null);
    setAiSummary(null);
    try {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(currentFilters)) {
        if (v && v !== 'ALL') qs.set(k, v);
      }
      const query = qs.toString() ? `?${qs.toString()}` : '';
      const res = await apiFetch<ReportDatasetResponse>(
        `/api/reports/dataset/${encodeURIComponent(reportKey)}${query}`
      );
      setDataset(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load report dataset');
      setDataset(null);
    } finally {
      setLoadingDataset(false);
    }
  }

  useEffect(() => {
    if (!loadingCatalog && selectedKey) {
      loadDataset(selectedKey, filters);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingCatalog, selectedKey, filters]);

  const filteredTalukas = useMemo(() => {
    if (filters.districtId === 'ALL') return filterMeta.talukas;
    return filterMeta.talukas.filter((tk) => tk.districtId === filters.districtId);
  }, [filterMeta.talukas, filters.districtId]);

  const filteredVillages = useMemo(() => {
    return filterMeta.villages.filter((v) => {
      if (filters.districtId !== 'ALL' && v.districtId !== filters.districtId) return false;
      if (filters.talukaId !== 'ALL' && v.talukaId !== filters.talukaId) return false;
      return true;
    });
  }, [filterMeta.villages, filters.districtId, filters.talukaId]);

  function resetFilters() {
    setFilters({
      startDate: '',
      endDate: '',
      projectId: 'ALL',
      targetId: 'ALL',
      districtId: 'ALL',
      talukaId: 'ALL',
      villageId: 'ALL',
      grantId: 'ALL',
      userId: 'ALL',
    });
  }

  // --- EXPORTS (Excel, Safe CSV, PDF Print, Raw+Analyzed Data Sheet) ---

  function slugFile(name: string) {
    return (name || 'report').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48);
  }

  function handleExportCsv() {
    if (!dataset) return;
    const csv = buildSafeCsv(dataset.columns, dataset.rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slugFile(dataset.title)}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function handleExportExcel() {
    if (!dataset) return;
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(
      dataset.rows.length > 0 ? dataset.rows : [{ Notice: 'No rows match current filters' }]
    );
    XLSX.utils.book_append_sheet(wb, ws, 'Report Data');
    XLSX.writeFile(wb, `${slugFile(dataset.title)}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  function handleDownloadDataSheet() {
    if (!dataset) return;
    const wb = XLSX.utils.book_new();
    const kpiRows = dataset.kpis.map((k) => ({ Metric: k.label, Value: k.value }));
    const wsKpi = XLSX.utils.json_to_sheet(kpiRows);
    XLSX.utils.book_append_sheet(wb, wsKpi, 'KPI Overview');

    const wsAnalyzed = XLSX.utils.json_to_sheet(
      dataset.analyzedSummaryRows.length > 0
        ? dataset.analyzedSummaryRows
        : [{ Notice: 'No aggregated rows available' }]
    );
    XLSX.utils.book_append_sheet(wb, wsAnalyzed, 'Analyzed Summary');

    const wsRaw = XLSX.utils.json_to_sheet(
      dataset.rows.length > 0 ? dataset.rows : [{ Notice: 'No raw records available' }]
    );
    XLSX.utils.book_append_sheet(wb, wsRaw, 'Raw Data');

    if (aiSummary) {
      const wsAi = XLSX.utils.json_to_sheet([{ AI_Analytical_Summary: aiSummary }]);
      XLSX.utils.book_append_sheet(wb, wsAi, 'AI Insights');
    }

    XLSX.writeFile(
      wb,
      `${slugFile(dataset.title)}-datasheet-raw-analyzed-${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  }

  async function handleGenerateAiSummary() {
    if (!dataset) return;
    setAiLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ markdown: string }>('/api/reports/analyze-dataset', {
        method: 'POST',
        body: JSON.stringify({
          reportTitle: dataset.title,
          kpis: dataset.kpis,
          summaryRows: dataset.analyzedSummaryRows,
          sampleRows: dataset.rows.slice(0, 15),
          filters,
          language: lang,
        }),
      });
      setAiSummary(res.markdown);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI analytical summary failed');
    } finally {
      setAiLoading(false);
    }
  }

  async function handleSaveSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!dataset) return;
    setSavingSchedule(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/reports/schedules', {
        method: 'POST',
        body: JSON.stringify({
          reportKey: dataset.reportKey,
          reportTitle: dataset.title,
          frequency: schedForm.frequency,
          format: schedForm.format,
          recipients: schedForm.recipients,
          filters,
        }),
      });
      const res = await apiFetch<{ schedules: ScheduledReport[] }>('/api/reports/schedules');
      setSchedules(res.schedules ?? []);
      setNotice(`Scheduled ${schedForm.frequency.toLowerCase()} email delivery for "${dataset.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create email schedule');
    } finally {
      setSavingSchedule(false);
    }
  }

  async function handleDeleteSchedule(id: string) {
    setError(null);
    try {
      await apiFetch(`/api/reports/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setSchedules((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove schedule');
    }
  }

  async function handleGenerateExecutiveBrief(e: React.FormEvent) {
    e.preventDefault();
    setGeneratingBrief(true);
    setError(null);
    try {
      const res = await apiFetch<{ report?: AnalyticalReport }>('/api/reports/generate', {
        method: 'POST',
        body: JSON.stringify({
          title: briefTitle.trim() || undefined,
          filters: {
            projectId: filters.projectId,
            villageId: filters.villageId,
            startDate: filters.startDate,
            endDate: filters.endDate,
          },
        }),
      });
      if (!res?.report?.id) throw new Error('Incomplete AI report response');
      const created = res.report;
      setSavedBriefs((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
      setSelectedBrief(created);
      setBriefTitle('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Executive brief generation failed');
    } finally {
      setGeneratingBrief(false);
    }
  }

  const module1Items = catalog.filter((c) => c.module === 'MODULE_1');
  const module2Items = catalog.filter((c) => c.module === 'MODULE_2');
  const customFormItems = catalog.filter((c) => c.module === 'CUSTOM_FORM');

  return (
    <div className="space-y-6">
      {/* Top Header Banner */}
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-300">
            <BarChart3 className="h-3.5 w-3.5" />
            Central MEAL &amp; Finance Intelligence
          </div>
          <h1 className="text-2xl font-bold text-white mt-0.5">
            {t('reports.title', 'Reports & Analytics Hub')}
          </h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">
            {t(
              'reports.subtitle',
              'Unified reports across Projects & Targets, Finance & Grants, and all Custom Forms with AI insights, map view, exports & scheduling.'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-emerald-900/90 p-1 border border-emerald-800">
            <button
              type="button"
              onClick={() => setHubMode('explorer')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                hubMode === 'explorer'
                  ? 'bg-emerald-500 text-emerald-950'
                  : 'text-emerald-100 hover:text-white'
              }`}
            >
              Dynamic Reports ({catalog.length})
            </button>
            <button
              type="button"
              onClick={() => setHubMode('custom-forms')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                hubMode === 'custom-forms'
                  ? 'bg-emerald-500 text-emerald-950'
                  : 'text-emerald-100 hover:text-white'
              }`}
            >
              {t('reports.customFormReports', 'Custom Form Reports')} ({customFormItems.length})
            </button>
            <button
              type="button"
              onClick={() => setHubMode('saved')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                hubMode === 'saved'
                  ? 'bg-emerald-500 text-emerald-950'
                  : 'text-emerald-100 hover:text-white'
              }`}
            >
              Saved AI Briefs ({savedBriefs.length})
            </button>
          </div>

          <button
            type="button"
            onClick={() => setScheduleModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-600/70 bg-emerald-900 px-3.5 py-2 text-xs font-semibold text-emerald-100 hover:bg-emerald-800 whitespace-nowrap transition-colors"
          >
            <Mail className="h-3.5 w-3.5 text-emerald-300" />
            {t('reports.schedule', 'Schedule Email Report')} ({schedules.length})
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {hubMode === 'explorer' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left Report Catalog Rail */}
          <aside className="lg:col-span-3 rounded-2xl border border-emerald-100 bg-white p-4 shadow-sm space-y-4 h-fit">
            <div className="flex items-center justify-between border-b border-emerald-100 pb-2.5">
              <span className="text-xs font-bold uppercase tracking-wider text-emerald-900">
                All Reports Catalog
              </span>
              <span className="text-xs font-semibold tabular-nums text-emerald-700">
                {catalog.length}
              </span>
            </div>

            {loadingCatalog ? (
              <div className="py-6 text-center text-xs text-slate-500">Loading catalog...</div>
            ) : (
              <div className="space-y-4">
                {/* Module 1 */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Module 1 · Field &amp; Targets
                  </div>
                  {module1Items.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setSelectedKey(item.key)}
                      className={`w-full rounded-xl border p-3 text-left transition-all ${
                        selectedKey === item.key
                          ? 'border-emerald-600 bg-emerald-50/90 text-emerald-950'
                          : 'border-emerald-100 hover:bg-emerald-50/40 text-slate-800'
                      }`}
                    >
                      <div className="text-xs font-bold">{item.title}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                        {item.subtitle}
                      </div>
                    </button>
                  ))}
                </div>

                {/* Module 2 (RBAC-filtered by server) */}
                {module2Items.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Module 2 · Finance &amp; Grants
                    </div>
                    {module2Items.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setSelectedKey(item.key)}
                        className={`w-full rounded-xl border p-3 text-left transition-all ${
                          selectedKey === item.key
                            ? 'border-emerald-600 bg-emerald-50/90 text-emerald-950'
                            : 'border-emerald-100 hover:bg-emerald-50/40 text-slate-800'
                        }`}
                      >
                        <div className="text-xs font-bold">{item.title}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                          {item.subtitle}
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {/* Module 3: Every Custom Form Auto-Report */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Module 3 · Custom Form Reports ({customFormItems.length})
                  </div>
                  {customFormItems.length === 0 ? (
                    <p className="text-xs text-slate-400 px-1">No custom forms published yet.</p>
                  ) : (
                    customFormItems.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setSelectedKey(item.key)}
                        className={`w-full rounded-xl border p-3 text-left transition-all ${
                          selectedKey === item.key
                            ? 'border-emerald-600 bg-emerald-50/90 text-emerald-950'
                            : 'border-emerald-100 hover:bg-emerald-50/40 text-slate-800'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-bold">{item.title}</span>
                          {item.recordCount !== undefined && (
                            <span className="text-[11px] font-semibold tabular-nums text-emerald-700 shrink-0">
                              {item.recordCount}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-1">
                          {item.subtitle}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </aside>

          {/* Main Right Analytics Workspace */}
          <div className="lg:col-span-9 space-y-5">
            {/* Comprehensive Multi-Dimension Filter Bar */}
            <div className="rounded-2xl border border-emerald-100 bg-white p-4 shadow-sm space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-900">
                  <Filter className="h-3.5 w-3.5 text-emerald-700" />
                  Report Filters
                </div>
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-900"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
                <DateInputDDMMYYYY
                  aria-label="Filter Start Date"
                  placeholder="From (DD/MM/YYYY)"
                  value={filters.startDate}
                  onChange={(iso) => setFilters({ ...filters, startDate: iso })}
                  className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-950"
                />
                <DateInputDDMMYYYY
                  aria-label="Filter End Date"
                  placeholder="To (DD/MM/YYYY)"
                  min={filters.startDate || undefined}
                  value={filters.endDate}
                  onChange={(iso) => setFilters({ ...filters, endDate: iso })}
                  className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-950"
                />
                <select
                  aria-label="Filter Project"
                  value={filters.projectId}
                  onChange={(e) => setFilters({ ...filters, projectId: e.target.value })}
                  className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-950"
                >
                  <option value="ALL">All Projects</option>
                  {filterMeta.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.name}
                    </option>
                  ))}
                </select>

                {selectedKey === 'module2_finance' ? (
                  <select
                    aria-label="Filter Grant"
                    value={filters.grantId}
                    onChange={(e) => setFilters({ ...filters, grantId: e.target.value })}
                    className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-950"
                  >
                    <option value="ALL">All Grants</option>
                    {filterMeta.grants.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <select
                    aria-label="Filter Indicator"
                    value={filters.targetId}
                    onChange={(e) => setFilters({ ...filters, targetId: e.target.value })}
                    className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-950"
                  >
                    <option value="ALL">All Indicators</option>
                    {filterMeta.targets.map((tg) => (
                      <option key={tg.id} value={tg.id}>
                        {tg.title}
                      </option>
                    ))}
                  </select>
                )}

                <select
                  aria-label="Filter District"
                  value={filters.districtId}
                  onChange={(e) =>
                    setFilters({
                      ...filters,
                      districtId: e.target.value,
                      talukaId: 'ALL',
                      villageId: 'ALL',
                    })
                  }
                  className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-950"
                >
                  <option value="ALL">All Districts</option>
                  {filterMeta.districts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter Taluka"
                  value={filters.talukaId}
                  onChange={(e) =>
                    setFilters({ ...filters, talukaId: e.target.value, villageId: 'ALL' })
                  }
                  className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-950"
                >
                  <option value="ALL">All Talukas</option>
                  {filteredTalukas.map((tk) => (
                    <option key={tk.id} value={tk.id}>
                      {tk.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter Village"
                  value={filters.villageId}
                  onChange={(e) => setFilters({ ...filters, villageId: e.target.value })}
                  className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-950"
                >
                  <option value="ALL">All Villages</option>
                  {filteredVillages.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter User"
                  value={filters.userId}
                  onChange={(e) => setFilters({ ...filters, userId: e.target.value })}
                  className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-950"
                >
                  <option value="ALL">All Staff Users</option>
                  {filterMeta.users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.fullName}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Active Report Canvas */}
            {loadingDataset || !dataset ? (
              <div className="rounded-2xl border border-emerald-100 bg-white p-12 text-center text-sm text-emerald-800 shadow-sm flex items-center justify-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-700" />
                Loading report dataset...
              </div>
            ) : (
              <div className="space-y-5">
                {/* Report Title + View Switcher + Export Bar */}
                <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                        {dataset.module.replace('_', ' ')} · {dataset.rows.length} record(s)
                      </div>
                      <h2 className="text-lg font-bold text-emerald-950">{dataset.title}</h2>
                    </div>

                    {/* View Modes: Table / Charts / Map */}
                    <div className="inline-flex rounded-xl border border-emerald-200 bg-emerald-50/50 p-1">
                      <button
                        type="button"
                        onClick={() => setViewMode('table')}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                          viewMode === 'table'
                            ? 'bg-emerald-700 text-white shadow-xs'
                            : 'text-emerald-900 hover:bg-emerald-100'
                        }`}
                      >
                        <Table2 className="h-3.5 w-3.5" />
                        {t('reports.tableView', 'Table')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('charts')}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                          viewMode === 'charts'
                            ? 'bg-emerald-700 text-white shadow-xs'
                            : 'text-emerald-900 hover:bg-emerald-100'
                        }`}
                      >
                        <BarChart3 className="h-3.5 w-3.5" />
                        {t('reports.chartView', 'Charts')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('map')}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                          viewMode === 'map'
                            ? 'bg-emerald-700 text-white shadow-xs'
                            : 'text-emerald-900 hover:bg-emerald-100'
                        }`}
                      >
                        <MapIcon className="h-3.5 w-3.5" />
                        {t('reports.mapView', 'Map')}
                      </button>
                    </div>
                  </div>

                  {/* Export & AI Action Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-emerald-50 pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {dataset.reportKey === 'module2_finance' && (
                        <button
                          type="button"
                          disabled={ucLoading}
                          onClick={handleOpenUcPreview}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap transition-colors"
                        >
                          {ucLoading ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-300" />
                          )}
                          {t('finance.downloadUc', 'Download UC')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleDownloadDataSheet}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap transition-colors"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5" />
                        {t('common.downloadDataSheet', 'Download Data Sheet')}
                      </button>
                      <button
                        type="button"
                        onClick={handleExportExcel}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 whitespace-nowrap transition-colors"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {t('common.exportExcel', 'Export Excel')}
                      </button>
                      <button
                        type="button"
                        onClick={handleExportCsv}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 whitespace-nowrap transition-colors"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {t('common.exportCsv', 'Export CSV')}
                      </button>
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 whitespace-nowrap transition-colors"
                      >
                        <Printer className="h-3.5 w-3.5" />
                        {t('common.printPdf', 'Print / PDF')}
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={aiLoading}
                      onClick={handleGenerateAiSummary}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-950 px-4 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-900 disabled:opacity-60 whitespace-nowrap transition-colors"
                    >
                      {aiLoading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                      )}
                      {aiLoading
                        ? 'Analyzing Dataset...'
                        : t('reports.aiSummary', 'Generate AI Analytical Summary')}
                    </button>
                  </div>

                  {/* 4 Live KPI Cards */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 pt-1">
                    {dataset.kpis.map((kpi) => (
                      <div
                        key={kpi.label}
                        className="rounded-xl border border-emerald-100 bg-emerald-50/45 px-3.5 py-3"
                      >
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
                          {kpi.label}
                        </div>
                        <div className="mt-1 text-lg font-bold tabular-nums text-emerald-950">
                          {kpi.value}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* AI Analytical Summary Card */}
                {aiSummary && (
                  <div className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-sm space-y-3">
                    <div className="flex items-center justify-between border-b border-emerald-100 pb-3">
                      <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                        <Sparkles className="h-4 w-4 text-emerald-600" />
                        AI Analytical Summary · {dataset.title}
                      </div>
                      <button
                        type="button"
                        onClick={() => setAiSummary(null)}
                        className="rounded-lg p-1 text-slate-400 hover:text-slate-700"
                        aria-label="Dismiss AI summary"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="space-y-1">{renderStructuredMarkdown(aiSummary)}</div>
                  </div>
                )}

                {/* Active View Mode Body: Table / Charts / Map */}
                <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm">
                  {viewMode === 'table' && (
                    <div className="space-y-4">
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs sm:text-sm">
                          <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs font-bold uppercase text-emerald-900">
                            <tr>
                              {dataset.columns.map((col) => (
                                <th key={col} className="px-3.5 py-2.5 whitespace-nowrap">
                                  {col}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-emerald-50">
                            {dataset.rows.length === 0 ? (
                              <tr>
                                <td
                                  colSpan={Math.max(1, dataset.columns.length)}
                                  className="px-4 py-8 text-center text-slate-500"
                                >
                                  No records match the selected filters.
                                </td>
                              </tr>
                            ) : (
                              dataset.rows.map((row, rIdx) => (
                                <tr key={rIdx} className="hover:bg-emerald-50/30">
                                  {dataset.columns.map((col, cIdx) => {
                                    const val = row[col];
                                    const isNumeric = typeof val === 'number';
                                    return (
                                      <td
                                        key={col}
                                        className={`px-3.5 py-2.5 text-slate-700 whitespace-nowrap ${
                                          cIdx === 0 ? 'font-medium text-emerald-950' : ''
                                        } ${isNumeric ? 'tabular-nums font-semibold' : ''}`}
                                      >
                                        {isNumeric
                                          ? val.toLocaleString('en-IN')
                                          : String(val ?? '—')}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>

                      {dataset.analyzedSummaryRows.length > 0 && (
                        <div className="border-t border-emerald-100 pt-4 space-y-2">
                          <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-900">
                            Analyzed Rollup Summary
                          </h3>
                          <div className="overflow-x-auto rounded-xl border border-emerald-100">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-emerald-50/60 text-emerald-900 font-semibold">
                                <tr>
                                  {Object.keys(dataset.analyzedSummaryRows[0]).map((k) => (
                                    <th key={k} className="px-3 py-2 whitespace-nowrap">
                                      {k}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-emerald-50">
                                {dataset.analyzedSummaryRows.map((sRow, idx) => (
                                  <tr key={idx}>
                                    {Object.entries(sRow).map(([k, v]) => (
                                      <td
                                        key={k}
                                        className={`px-3 py-2 text-slate-700 whitespace-nowrap ${
                                          typeof v === 'number' ? 'tabular-nums font-medium' : ''
                                        }`}
                                      >
                                        {typeof v === 'number'
                                          ? v.toLocaleString('en-IN')
                                          : String(v ?? '—')}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {viewMode === 'charts' && (
                    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                      <div className="space-y-3">
                        <h3 className="text-sm font-bold text-emerald-950">
                          {dataset.charts.trendLabel}
                        </h3>
                        {dataset.charts.trend.length === 0 ? (
                          <div className="py-16 text-center text-xs text-slate-500">
                            No trend data available for current filters.
                          </div>
                        ) : (
                          <div className="h-64 w-full">
                            <ResponsiveContainer width="100%" height="100%">
                              <BarChart data={dataset.charts.trend}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#064e3b' }} />
                                <YAxis tick={{ fontSize: 11, fill: '#064e3b' }} width={52} />
                                <Tooltip />
                                <Bar
                                  dataKey="value"
                                  name={dataset.charts.trendLabel}
                                  fill="#047857"
                                  radius={[6, 6, 0, 0]}
                                  isAnimationActive={false}
                                />
                              </BarChart>
                            </ResponsiveContainer>
                          </div>
                        )}
                      </div>

                      <div className="space-y-3">
                        <h3 className="text-sm font-bold text-emerald-950">
                          {dataset.charts.breakdownLabel}
                        </h3>
                        {dataset.charts.breakdown.length === 0 ? (
                          <div className="py-16 text-center text-xs text-slate-500">
                            No breakdown data available for current filters.
                          </div>
                        ) : (
                          <div className="h-64 w-full">
                            <ResponsiveContainer width="100%" height="100%">
                              <PieChart>
                                <Pie
                                  data={dataset.charts.breakdown}
                                  dataKey="value"
                                  nameKey="name"
                                  innerRadius={44}
                                  outerRadius={78}
                                  paddingAngle={2}
                                  isAnimationActive={false}
                                >
                                  {dataset.charts.breakdown.map((_, i) => (
                                    <Cell
                                      key={i}
                                      fill={REPORT_GREEN_COLORS[i % REPORT_GREEN_COLORS.length]}
                                    />
                                  ))}
                                </Pie>
                                <Tooltip />
                                <Legend wrapperStyle={{ fontSize: '11px' }} />
                              </PieChart>
                            </ResponsiveContainer>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {viewMode === 'map' && <ReportLeafletMap points={dataset.mapPoints} />}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : hubMode === 'custom-forms' ? (
        <CustomFormReportsPanel user={user} onNavigate={onNavigate} />
      ) : (
        /* Saved Executive AI Briefs Tab */
        <div className="space-y-5">
          <form
            onSubmit={handleGenerateExecutiveBrief}
            className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm flex flex-wrap items-center gap-3"
          >
            <input
              placeholder="Executive Brief Title (e.g. Q3 Donor Impact Review)"
              value={briefTitle}
              onChange={(e) => setBriefTitle(e.target.value)}
              className="flex-1 min-w-[240px] rounded-xl border border-emerald-200 bg-emerald-50/30 px-3.5 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={generatingBrief}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap transition-colors"
            >
              {generatingBrief ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {generatingBrief ? 'Generating Brief...' : 'Generate & Archive AI Brief'}
            </button>
          </form>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-4 rounded-2xl border border-emerald-100 bg-white p-4 shadow-sm space-y-2.5 h-fit">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-emerald-900 pb-2 border-b border-emerald-50">
                <FileText className="h-3.5 w-3.5 text-emerald-700" />
                Archived AI Briefs ({savedBriefs.length})
              </div>
              {savedBriefs.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">No saved briefs yet.</p>
              ) : (
                savedBriefs.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelectedBrief(r)}
                    className={`w-full rounded-xl border p-3.5 text-left transition-all ${
                      selectedBrief?.id === r.id
                        ? 'border-emerald-600 bg-emerald-50/80'
                        : 'border-emerald-100 hover:bg-emerald-50/40'
                    }`}
                  >
                    <div className="text-sm font-bold text-emerald-950">{r.title}</div>
                    <div className="mt-1 text-xs text-slate-500">
                      {r.generatedByName} · {formatDateDDMMYYYY(r.createdAt)}
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="lg:col-span-8 rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-4">
              {selectedBrief ? (
                <>
                  <div className="flex items-start justify-between border-b border-emerald-100 pb-3">
                    <div>
                      <h2 className="text-xl font-bold text-emerald-950">{selectedBrief.title}</h2>
                      <p className="text-xs text-slate-500 mt-1">
                        Prepared by {selectedBrief.generatedByName} on{' '}
                        {formatDateDDMMYYYY(selectedBrief.createdAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-50"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      Print PDF
                    </button>
                  </div>
                  <div className="space-y-1">
                    {renderStructuredMarkdown(selectedBrief.aiInsightsMarkdown ?? '')}
                  </div>
                </>
              ) : (
                <div className="py-12 text-center text-sm text-slate-500">
                  Select a saved brief or generate a new one above.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Scheduled Email Reports Modal */}
      {scheduleModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="schedule-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 p-4"
        >
          <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-emerald-100 bg-white p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-emerald-100 pb-3">
              <div className="flex items-center gap-2">
                <Clock className="h-5 w-5 text-emerald-700" />
                <div>
                  <h2 id="schedule-modal-title" className="text-base font-bold text-emerald-950">
                    Scheduled Email Reports
                  </h2>
                  <p className="text-xs text-slate-500">
                    Automate daily, weekly, or monthly delivery for {dataset?.title ?? 'selected report'}.
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close schedule modal"
                onClick={() => setScheduleModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-emerald-50 hover:text-emerald-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveSchedule} className="space-y-3 rounded-xl bg-emerald-50/45 p-4 border border-emerald-100">
              <div className="text-xs font-bold text-emerald-950">
                Create Schedule for: {dataset?.title ?? 'Active Report'}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-emerald-800 mb-1">
                    Frequency
                  </label>
                  <select
                    value={schedForm.frequency}
                    onChange={(e) =>
                      setSchedForm({
                        ...schedForm,
                        frequency: e.target.value as 'DAILY' | 'WEEKLY' | 'MONTHLY',
                      })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950"
                  >
                    <option value="DAILY">Daily</option>
                    <option value="WEEKLY">Weekly</option>
                    <option value="MONTHLY">Monthly</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-emerald-800 mb-1">
                    Attachment Format
                  </label>
                  <select
                    value={schedForm.format}
                    onChange={(e) =>
                      setSchedForm({
                        ...schedForm,
                        format: e.target.value as 'EXCEL' | 'CSV' | 'PDF',
                      })
                    }
                    className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950"
                  >
                    <option value="EXCEL">Excel (.xlsx)</option>
                    <option value="CSV">CSV (.csv)</option>
                    <option value="PDF">PDF Summary</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase text-emerald-800 mb-1">
                  Recipient Emails (comma-separated) *
                </label>
                <input
                  required
                  value={schedForm.recipients}
                  onChange={(e) => setSchedForm({ ...schedForm, recipients: e.target.value })}
                  placeholder="director@ngo.org, donor@foundation.org"
                  className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingSchedule || !dataset}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  {savingSchedule && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save Email Schedule
                </button>
              </div>
            </form>

            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-emerald-900">
                Active Schedules ({schedules.length})
              </div>
              {schedules.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500">
                  No scheduled email reports configured yet.
                </p>
              ) : (
                <div className="divide-y divide-emerald-100 rounded-xl border border-emerald-100">
                  {schedules.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-start justify-between gap-3 p-3 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="font-bold text-emerald-950">{s.reportTitle}</div>
                        <div className="text-slate-600">
                          {s.frequency} · {s.format} · To: {s.recipients.join(', ')}
                        </div>
                        <div className="text-[11px] text-emerald-700 flex items-center gap-1">
                          <Calendar className="h-3 w-3" />
                          Next run: {formatDateDDMMYYYY(s.nextRunAt)}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={`Delete schedule for ${s.reportTitle}`}
                        onClick={() => handleDeleteSchedule(s.id)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <UcPreviewModal
        open={ucModalOpen}
        onClose={() => setUcModalOpen(false)}
        user={user}
        grants={ucGrants}
        transactions={ucTransactions}
        initialGrantId={filters.grantId !== 'ALL' ? filters.grantId : undefined}
      />
    </div>
  );
};

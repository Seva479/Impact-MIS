import React, { useCallback, useEffect, useState } from 'react';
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
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Filter,
  Lock,
  MapPin,
  PieChart as PieChartIcon,
  RotateCcw,
  Target,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type { Activity, AuthUser, District, Project, Taluka, Village } from '../../types/mis';
import { VillageMap, type VillageMapPoint } from './VillageMap';
import { CustomFormInsightsSection } from './CustomFormInsightsSection';
import { DateInputDDMMYYYY } from '../common/DateInputDDMMYYYY';

interface DashboardData {
  unrestricted: boolean;
  kpis: {
    totalSubmissions: number;
    approvedSubmissions: number;
    pendingApprovals: number;
    totalBeneficiaries: number;
    targetBeneficiaries: number;
    physicalProgressPct: number;
    indicatorsCount: number;
    activitiesCount: number;
    outputCount: number;
    outcomeCount: number;
    impactCount: number;
  };
  financeSummary: {
    totalBudget: number;
    totalGrants: number;
    totalExpenditure: number;
    utilizationPct: number;
  } | null;
  targetProgress: {
    id: string;
    title: string;
    projectName: string;
    level: string;
    unit: string;
    targetQuantity: number;
    actualQuantity: number;
    targetBeneficiaries: number;
    actualBeneficiaries: number;
    actualSubmissions: number;
    attainmentPct: number;
  }[];
  monthlyTrend: { month: string; beneficiaries: number; submissions: number }[];
  villageStats: VillageMapPoint[];
  linkedWidgets: {
    id: string;
    title: string;
    formTitle: string;
    widgetType: string;
    metricCategory: string;
    aggregation: string;
    value: number;
    targetValue: number | null;
    breakdown: { name: string; value: number }[];
  }[];
}

const GREEN_CHART_PALETTE = [
  '#047857', // emerald-700
  '#10b981', // emerald-500
  '#065f46', // emerald-800
  '#34d399', // emerald-400
  '#15803d', // green-700
  '#65a30d', // lime-600
];

export const DashboardView: React.FC<{
  user?: AuthUser;
  onOpenBranding?: () => void;
}> = ({ user, onOpenBranding }) => {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [districts, setDistricts] = useState<District[]>([]);
  const [talukas, setTalukas] = useState<Taluka[]>([]);
  const [villages, setVillages] = useState<Village[]>([]);

  const [filters, setFilters] = useState({
    startDate: '',
    endDate: '',
    projectId: 'ALL',
    activityId: 'ALL',
    districtId: 'ALL',
    talukaId: 'ALL',
    villageId: 'ALL',
  });

  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [pRes, aRes, gRes] = await Promise.all([
          apiFetch<{ projects: Project[] }>('/api/projects'),
          apiFetch<{ activities: Activity[] }>('/api/activities'),
          apiFetch<{ districts: District[]; talukas: Taluka[]; villages: Village[] }>('/api/geography'),
        ]);
        setProjects(pRes.projects);
        setActivities(aRes.activities);
        setDistricts(gRes.districts);
        setTalukas(gRes.talukas);
        setVillages(gRes.villages);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load filter lists');
      }
    })();
  }, []);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams(filters).toString();
      const res = await apiFetch<DashboardData>(`/api/dashboard?${qs}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard metrics');
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const filteredActivities =
    filters.projectId === 'ALL'
      ? activities
      : activities.filter((a) => a.projectId === filters.projectId);
  const filteredTalukas =
    filters.districtId === 'ALL'
      ? talukas
      : talukas.filter((t) => t.districtId === filters.districtId);
  const filteredVillages =
    filters.talukaId !== 'ALL'
      ? villages.filter((v) => v.talukaId === filters.talukaId)
      : filters.districtId !== 'ALL'
        ? villages.filter((v) => v.districtId === filters.districtId)
        : villages;

  const logframeDonut = data
    ? [
        { name: 'Output', value: data.kpis.outputCount },
        { name: 'Outcome', value: data.kpis.outcomeCount },
        { name: 'Impact', value: data.kpis.impactCount },
      ].filter((d) => d.value > 0)
    : [];

  return (
    <div className="space-y-6">
      {/* Executive Dark-Green Header Banner */}
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-md shadow-emerald-950/10 flex flex-wrap items-center justify-between gap-5">
        <div className="flex items-center gap-4 min-w-0">
          {user?.organizationLogoUrl && (
            <div className="h-14 w-14 shrink-0 rounded-2xl bg-white p-1.5 shadow-md ring-1 ring-emerald-400/40 overflow-hidden flex items-center justify-center">
              <img
                src={user.organizationLogoUrl}
                alt={user.organizationName ?? 'NGO Logo'}
                className="h-full w-full object-contain"
              />
            </div>
          )}
          <div className="space-y-1 min-w-0">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-300">
              <TrendingUp className="h-3.5 w-3.5" />
              {user?.organizationName ? `${user.organizationName} · Live Impact Intelligence` : 'Live Impact Intelligence'}
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              MIS Monitoring &amp; Impact Dashboard
            </h1>
            <p className="text-sm text-emerald-100/80">
              Real-time indicators, target attainment, village geographic coverage, and linked form analytics.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {user?.organizationPhotoUrl && (
            <div className="h-20 w-36 sm:h-24 sm:w-44 shrink-0 rounded-xl border border-emerald-400/35 bg-emerald-900/60 shadow-lg overflow-hidden">
              <img
                src={user.organizationPhotoUrl}
                alt={`${user.organizationName ?? 'NGO'} Featured Photo`}
                className="h-full w-full object-cover"
              />
            </div>
          )}

          {user?.role === 'NGO_ADMIN' && onOpenBranding && (
            <button
              type="button"
              onClick={onOpenBranding}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-900/70 px-3.5 py-2 text-xs font-semibold text-emerald-100 hover:bg-emerald-800 hover:text-white transition-colors whitespace-nowrap"
            >
              <Camera className="h-3.5 w-3.5 text-emerald-300" />
              {user.organizationLogoUrl || user.organizationPhotoUrl
                ? 'Update Logo / Photo'
                : 'Upload Logo / Photo'}
            </button>
          )}

          {data && !data.unrestricted && (
            <div className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-900/70 px-3.5 py-2 text-xs font-semibold text-emerald-100">
              <Lock className="h-3.5 w-3.5 text-emerald-300" />
              Scoped to Assigned Villages &amp; Projects
            </div>
          )}
        </div>
      </div>

      {/* Filter Bar */}
      <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-emerald-800">
            <Filter className="h-3.5 w-3.5 text-emerald-600" />
            Interactive MIS Filters
          </div>
          <button
            type="button"
            onClick={() =>
              setFilters({
                startDate: '',
                endDate: '',
                projectId: 'ALL',
                activityId: 'ALL',
                districtId: 'ALL',
                talukaId: 'ALL',
                villageId: 'ALL',
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Filters
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-7">
          <DateInputDDMMYYYY
            aria-label="Start Date"
            placeholder="From (DD/MM/YYYY)"
            value={filters.startDate}
            onChange={(iso) => setFilters({ ...filters, startDate: iso })}
            className="rounded-xl border border-emerald-200 bg-emerald-50/30 px-3 py-2 text-xs text-emerald-950 focus:border-emerald-600 focus:bg-white focus:outline-none"
          />
          <DateInputDDMMYYYY
            aria-label="End Date"
            placeholder="To (DD/MM/YYYY)"
            min={filters.startDate || undefined}
            value={filters.endDate}
            onChange={(iso) => setFilters({ ...filters, endDate: iso })}
            className="rounded-xl border border-emerald-200 bg-emerald-50/30 px-3 py-2 text-xs text-emerald-950 focus:border-emerald-600 focus:bg-white focus:outline-none"
          />
          <select
            aria-label="Filter by Project"
            value={filters.projectId}
            onChange={(e) =>
              setFilters({ ...filters, projectId: e.target.value, activityId: 'ALL' })
            }
            className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950 focus:border-emerald-600 focus:outline-none"
          >
            <option value="ALL">All Projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by Activity"
            value={filters.activityId}
            onChange={(e) => setFilters({ ...filters, activityId: e.target.value })}
            className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950 focus:border-emerald-600 focus:outline-none"
          >
            <option value="ALL">All Activities</option>
            {filteredActivities.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by District"
            value={filters.districtId}
            onChange={(e) =>
              setFilters({
                ...filters,
                districtId: e.target.value,
                talukaId: 'ALL',
                villageId: 'ALL',
              })
            }
            className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950 focus:border-emerald-600 focus:outline-none"
          >
            <option value="ALL">All Districts</option>
            {districts.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by Taluka"
            value={filters.talukaId}
            onChange={(e) =>
              setFilters({ ...filters, talukaId: e.target.value, villageId: 'ALL' })
            }
            className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950 focus:border-emerald-600 focus:outline-none"
          >
            <option value="ALL">All Talukas</option>
            {filteredTalukas.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by Village"
            value={filters.villageId}
            onChange={(e) => setFilters({ ...filters, villageId: e.target.value })}
            className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950 focus:border-emerald-600 focus:outline-none"
          >
            <option value="ALL">All Villages</option>
            {filteredVillages.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading || !data ? (
        <div className="rounded-2xl border border-emerald-100 bg-white p-8 text-center text-sm text-emerald-800 shadow-sm">
          Computing live MIS indicators...
        </div>
      ) : (
        <>
          {/* Premium KPI Summary Row */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
              <div className="flex items-start justify-between gap-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
                  Project Beneficiaries
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                  <Users className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-2.5 text-3xl font-bold tabular-nums text-emerald-950">
                {data.kpis.totalBeneficiaries.toLocaleString('en-IN')}
              </div>
              <div className="mt-1.5 text-xs font-medium tabular-nums text-emerald-700">
                Target: {data.kpis.targetBeneficiaries.toLocaleString('en-IN')}
              </div>
            </div>

            <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
              <div className="flex items-start justify-between gap-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
                  Physical Progress
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                  <Target className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-2.5 text-3xl font-bold tabular-nums text-emerald-700">
                {data.kpis.physicalProgressPct}%
              </div>
              <div className="mt-1.5 text-xs font-medium tabular-nums text-slate-600">
                {data.kpis.indicatorsCount} Indicators · {data.kpis.activitiesCount} Activities
              </div>
            </div>

            <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
              <div className="flex items-start justify-between gap-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
                  Field Submissions
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                  <ClipboardCheck className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-2.5 text-3xl font-bold tabular-nums text-emerald-950">
                {data.kpis.totalSubmissions}
              </div>
              <div className="mt-1.5 text-xs font-medium tabular-nums text-slate-600">
                <span className="text-emerald-700 font-semibold">
                  {data.kpis.approvedSubmissions} Approved
                </span>{' '}
                · {data.kpis.pendingApprovals} Pending
              </div>
            </div>

            {data.financeSummary ? (
              <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
                    Finance Utilization
                  </div>
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                    <Wallet className="h-4.5 w-4.5" />
                  </div>
                </div>
                <div className="mt-2.5 text-3xl font-bold tabular-nums text-emerald-950">
                  {data.financeSummary.utilizationPct}%
                </div>
                <div className="mt-1.5 text-xs font-medium tabular-nums text-slate-600">
                  ₹{data.financeSummary.totalExpenditure.toLocaleString('en-IN')} / ₹
                  {data.financeSummary.totalGrants.toLocaleString('en-IN')} Grants
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-emerald-800/75">
                    Villages Covered
                  </div>
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                    <MapPin className="h-4.5 w-4.5" />
                  </div>
                </div>
                <div className="mt-2.5 text-3xl font-bold tabular-nums text-emerald-950">
                  {data.villageStats.length}
                </div>
                <div className="mt-1.5 text-xs font-medium text-emerald-700">
                  Active reporting communities
                </div>
              </div>
            )}
          </div>

          {/* Target Attainment + Geographic Map */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" />
                  </div>
                  <h2 className="text-base font-bold text-emerald-950">Target Attainment Progress</h2>
                </div>
                <span className="text-xs font-semibold text-emerald-700 tabular-nums">
                  {data.targetProgress.length} Indicators
                </span>
              </div>
              {data.targetProgress.length === 0 ? (
                <p className="text-sm text-slate-500">No targets configured for this filter.</p>
              ) : (
                <div className="space-y-4">
                  {data.targetProgress.map((tp) => (
                    <div
                      key={tp.id}
                      className="rounded-xl border border-emerald-50 bg-emerald-50/35 p-3.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-emerald-950">
                          {tp.title}{' '}
                          <span className="font-medium text-emerald-700">({tp.level})</span>
                        </span>
                        <span className="tabular-nums font-bold text-emerald-800 whitespace-nowrap">
                          {tp.actualQuantity.toLocaleString('en-IN')} /{' '}
                          {tp.targetQuantity.toLocaleString('en-IN')} ({tp.attainmentPct}%)
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-emerald-100">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-600 to-emerald-400 transition-all"
                          style={{ width: `${Math.min(100, tp.attainmentPct)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                    <MapPin className="h-4 w-4" />
                  </div>
                  <h2 className="text-base font-bold text-emerald-950">Village Geographic Coverage</h2>
                </div>
                <span className="text-xs font-semibold tabular-nums text-emerald-700">
                  {data.villageStats.length} village(s)
                </span>
              </div>
              <VillageMap points={data.villageStats} />
            </div>
          </div>

          {/* Recharts Analytics Row: Bar Chart + Donut Chart + Village Comparison */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-5 rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-3">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                  <BarChart3 className="h-4 w-4" />
                </div>
                <h2 className="text-base font-bold text-emerald-950">Monthly Beneficiary Reach</h2>
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.monthlyTrend}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                    <XAxis dataKey="month" tick={{ fontSize: 12, fill: '#064e3b' }} />
                    <YAxis tick={{ fontSize: 12, fill: '#064e3b' }} />
                    <Tooltip
                      contentStyle={{
                        borderRadius: '12px',
                        borderColor: '#a7f3d0',
                        fontSize: '12px',
                      }}
                    />
                    <Bar
                      dataKey="beneficiaries"
                      name="Beneficiaries"
                      fill="#047857"
                      radius={[6, 6, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-4 rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-3">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                  <BarChart3 className="h-4 w-4" />
                </div>
                <h2 className="text-base font-bold text-emerald-950">Beneficiaries by Village</h2>
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.villageStats}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#d1fae5" />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#064e3b' }} />
                    <YAxis tick={{ fontSize: 12, fill: '#064e3b' }} />
                    <Tooltip
                      contentStyle={{
                        borderRadius: '12px',
                        borderColor: '#a7f3d0',
                        fontSize: '12px',
                      }}
                    />
                    <Bar
                      dataKey="beneficiaries"
                      name="Beneficiaries"
                      fill="#10b981"
                      radius={[6, 6, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-3 rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-3">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                  <PieChartIcon className="h-4 w-4" />
                </div>
                <h2 className="text-base font-bold text-emerald-950">Logframe Mix</h2>
              </div>
              <div className="h-64 w-full">
                {logframeDonut.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-slate-500">
                    No activity records yet.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={logframeDonut}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={44}
                        outerRadius={72}
                        paddingAngle={3}
                      >
                        {logframeDonut.map((_, idx) => (
                          <Cell
                            key={idx}
                            fill={GREEN_CHART_PALETTE[idx % GREEN_CHART_PALETTE.length]}
                          />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={{
                          borderRadius: '12px',
                          borderColor: '#a7f3d0',
                          fontSize: '12px',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px' }} />
                    </PieChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>

          {/* Linked Form Widgets */}
          {data.linkedWidgets.length > 0 && (
            <div className="space-y-3.5">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-emerald-950">Linked Custom Form Widgets</h2>
                <span className="text-xs font-medium text-emerald-700">
                  Live metrics synced from published forms
                </span>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
                {data.linkedWidgets.map((w) => {
                  const pct =
                    w.targetValue && w.targetValue > 0
                      ? Math.min(100, Math.round((w.value / w.targetValue) * 100))
                      : null;
                  return (
                    <div
                      key={w.id}
                      className="flex flex-col justify-between rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm hover:shadow-md transition-shadow gap-3"
                    >
                      <div className="space-y-1.5">
                        <div className="text-xs font-semibold text-emerald-700 truncate">
                          {w.formTitle} · {w.metricCategory}
                        </div>
                        <div className="text-sm font-bold text-emerald-950">{w.title}</div>
                        <div className="flex items-baseline justify-between gap-2 pt-1">
                          <div className="text-2xl font-bold tabular-nums text-emerald-900">
                            {w.value.toLocaleString('en-IN')}
                            {w.targetValue ? (
                              <span className="ml-1.5 text-xs font-medium text-slate-500">
                                / {w.targetValue.toLocaleString('en-IN')}
                              </span>
                            ) : null}
                          </div>
                          {pct !== null && (
                            <span className="text-xs font-bold tabular-nums text-emerald-700">
                              {pct}%
                            </span>
                          )}
                        </div>
                      </div>

                      {w.breakdown.length === 0 && pct !== null && (
                        <div className="space-y-2 pt-2 border-t border-emerald-50">
                          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                            <span>Target Attainment</span>
                            <span className="font-semibold text-emerald-800">
                              {w.value.toLocaleString('en-IN')} achieved
                            </span>
                          </div>
                          <div className="h-2.5 w-full rounded-full bg-emerald-100 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-emerald-600 transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      )}

                      {w.breakdown.length > 0 && w.widgetType === 'DONUT_CHART' && (
                        <div className="space-y-2">
                          <div className="h-36 w-full">
                            <ResponsiveContainer width="100%" height="100%">
                              <PieChart>
                                <Pie
                                  data={w.breakdown}
                                  dataKey="value"
                                  nameKey="name"
                                  innerRadius={30}
                                  outerRadius={54}
                                  paddingAngle={2}
                                >
                                  {w.breakdown.map((_, idx) => (
                                    <Cell
                                      key={idx}
                                      fill={GREEN_CHART_PALETTE[idx % GREEN_CHART_PALETTE.length]}
                                    />
                                  ))}
                                </Pie>
                                <Tooltip />
                              </PieChart>
                            </ResponsiveContainer>
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600">
                            {w.breakdown.slice(0, 4).map((slice, idx) => (
                              <span key={slice.name} className="inline-flex items-center gap-1">
                                <span
                                  className="h-2 w-2 rounded-full shrink-0"
                                  style={{
                                    backgroundColor:
                                      GREEN_CHART_PALETTE[idx % GREEN_CHART_PALETTE.length],
                                  }}
                                />
                                <span className="truncate max-w-[110px]">{slice.name}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {w.breakdown.length > 0 && w.widgetType === 'BAR_CHART' && (
                        <div className="h-44 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={w.breakdown} margin={{ top: 4, right: 4, left: -12, bottom: 4 }}>
                              <XAxis
                                dataKey="name"
                                interval={0}
                                tick={{ fontSize: 9, fill: '#064e3b' }}
                                tickFormatter={(val: string) =>
                                  val.length > 10 ? `${val.slice(0, 9)}…` : val
                                }
                              />
                              <YAxis tick={{ fontSize: 10, fill: '#064e3b' }} width={34} />
                              <Tooltip />
                              <Bar dataKey="value" fill="#059669" radius={[4, 4, 0, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Executive Data Table: Village Impact Breakdown */}
          {data.villageStats.length > 0 && (
            <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
              <div className="border-b border-emerald-100 bg-emerald-50/70 px-5 py-3.5 flex items-center justify-between">
                <h2 className="text-sm font-bold text-emerald-950">
                  Village Performance &amp; Beneficiary Data Table
                </h2>
                <span className="text-xs font-medium text-emerald-700 tabular-nums">
                  {data.villageStats.length} Active Villages
                </span>
              </div>
              <table className="w-full text-left text-sm">
                <thead className="border-b border-emerald-100 bg-emerald-50/40 text-xs font-semibold uppercase text-emerald-900">
                  <tr>
                    <th className="px-5 py-3">Village</th>
                    <th className="px-5 py-3 text-right">Field Submissions</th>
                    <th className="px-5 py-3 text-right">Beneficiaries Reached</th>
                    <th className="px-5 py-3 text-right">Share of Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-emerald-50">
                  {[...data.villageStats]
                    .sort((a, b) => b.beneficiaries - a.beneficiaries)
                    .map((v) => {
                      const share =
                        data.kpis.totalBeneficiaries > 0
                          ? Math.round((v.beneficiaries / data.kpis.totalBeneficiaries) * 100)
                          : 0;
                      return (
                        <tr key={v.villageId} className="hover:bg-emerald-50/35 transition-colors">
                          <td className="px-5 py-3 font-semibold text-emerald-950">{v.name}</td>
                          <td className="px-5 py-3 text-right tabular-nums text-slate-700">
                            {v.submissions}
                          </td>
                          <td className="px-5 py-3 text-right tabular-nums font-bold text-emerald-800">
                            {v.beneficiaries.toLocaleString('en-IN')}
                          </td>
                          <td className="px-5 py-3 text-right tabular-nums text-slate-700">
                            {share}%
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* Custom Form Insights — Real-Time Firestore & MIS Graphs */}
      <CustomFormInsightsSection user={user} projects={projects} />
    </div>
  );
};

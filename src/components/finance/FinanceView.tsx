import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Landmark,
  Loader2,
  Plus,
  Receipt,
  Sparkles,
  Upload,
} from 'lucide-react';
import { apiFetch, fileToBase64 } from '../../lib/api';
import { saveGrantUcMetadataInFirestore } from '../../lib/firestoreService';
import { useI18n } from '../../lib/i18n';
import { UcPreviewModal } from './UcPreviewModal';
import { ExpenditureBulkImportModal } from './ExpenditureBulkImportModal';
import { DateInputDDMMYYYY } from '../common/DateInputDDMMYYYY';
import { formatDateDDMMYYYY } from '../../utils/dateFormat';
import { downloadExpenditureTemplate } from '../../utils/expenditureBulkExcel';
import type { GrantMetricsSummary } from '../../utils/dynamicEngine';
import type {
  AuthUser,
  FinancialTransaction,
  GrantConfig,
  Project,
  TransactionStatus,
  TransactionType,
} from '../../types/mis';

interface ExpenditureSchema {
  schemaVersion: string;
  generatedAt: string;
  grants: GrantConfig[];
  summary: GrantMetricsSummary;
  budgetHeads: string[];
  projects: { id: string; code: string; name: string }[];
  districts: { id: string; name: string }[];
  villages: { id: string; name: string; districtId: string; districtName: string; talukaName: string }[];
  approvers: { id: string; fullName: string; role: string }[];
  paymentModes: string[];
  workflowStages: string[];
}

export const FinanceView: React.FC<{ user?: AuthUser }> = ({ user }) => {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<'entry' | 'grants' | 'ledger'>('entry');
  const [ucModalOpen, setUcModalOpen] = useState(false);
  const [expBulkModalOpen, setExpBulkModalOpen] = useState(false);
  const [schema, setSchema] = useState<ExpenditureSchema | null>(null);
  const [transactions, setTransactions] = useState<FinancialTransaction[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectFilter, setProjectFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState<'ALL' | TransactionType>('ALL');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Auto-Default Expenditure Form state
  const [expForm, setExpForm] = useState({
    grantId: '',
    budgetHead: '',
    projectId: '',
    villageId: '',
    voucherNumber: '',
    transactionDate: new Date().toISOString().slice(0, 10),
    amount: '',
    paymentMode: 'NEFT_RTGS',
    vendorOrDonor: '',
    approvedById: '',
    remarks: '',
  });
  const [receiptBase64, setReceiptBase64] = useState<string | null>(null);
  const [receiptName, setReceiptName] = useState<string | null>(null);

  // Grant Master Config form state
  const [grantForm, setGrantForm] = useState({
    name: '',
    donorName: '',
    budgetHead: '',
    fundType: 'RESTRICTED' as 'RESTRICTED' | 'UNRESTRICTED',
    sanctionedAmount: '',
    periodStart: '2026-01-01',
    periodEnd: '2026-12-31',
    projectId: '',
    districtId: '',
    villageId: '',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sRes, fRes, pRes] = await Promise.all([
        apiFetch<ExpenditureSchema>('/api/default-forms/expenditure'),
        apiFetch<{ transactions: FinancialTransaction[] }>(
          `/api/finance?projectId=${projectFilter}`
        ),
        apiFetch<{ projects: Project[] }>('/api/projects'),
      ]);
      setSchema(sRes);
      setTransactions(fRes.transactions);
      setProjects(pRes.projects);

      if (sRes.grants.length > 0 && !expForm.grantId) {
        const g0 = sRes.grants[0];
        setExpForm((prev) => ({
          ...prev,
          grantId: g0.id,
          budgetHead: g0.budgetHead,
          projectId: g0.projectId,
          villageId: g0.villageId ?? '',
          approvedById: sRes.approvers[0]?.id ?? '',
        }));
      }
      if (pRes.projects[0] && !grantForm.projectId) {
        setGrantForm((prev) => ({ ...prev, projectId: pRes.projects[0].id }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load finance & grants module');
    } finally {
      setLoading(false);
    }
  }, [expForm.grantId, grantForm.projectId, projectFilter]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const selectedGrant = useMemo(
    () => schema?.grants.find((g) => g.id === expForm.grantId) ?? null,
    [schema, expForm.grantId]
  );

  function handleSelectGrant(grantId: string) {
    const g = schema?.grants.find((item) => item.id === grantId);
    setExpForm((prev) => ({
      ...prev,
      grantId,
      budgetHead: g ? g.budgetHead : prev.budgetHead,
      projectId: g ? g.projectId : prev.projectId,
      villageId: g?.villageId ?? prev.villageId,
    }));
  }

  async function handleReceiptPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setError('Bill / Receipt file must be under 2 MB.');
      e.target.value = '';
      return;
    }
    const b64 = await fileToBase64(file);
    setReceiptBase64(b64);
    setReceiptName(file.name);
    setError(null);
  }

  async function handleSubmitExpenditure(status: 'DRAFT' | 'SUBMITTED') {
    if (!expForm.projectId || !expForm.budgetHead || !(Number(expForm.amount) > 0)) {
      setError('Please select a Grant/Project, Budget Head, and enter a positive Amount.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/finance/expenditure', {
        method: 'POST',
        body: JSON.stringify({
          ...expForm,
          amount: Number(expForm.amount),
          receiptBase64,
          status,
        }),
      });
      setExpForm((prev) => ({
        ...prev,
        voucherNumber: '',
        amount: '',
        vendorOrDonor: '',
        remarks: '',
      }));
      setReceiptBase64(null);
      setReceiptName(null);
      setNotice(
        status === 'DRAFT'
          ? 'Expenditure saved as Draft in ledger.'
          : 'Expenditure submitted for finance approval workflow.'
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record expenditure');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateGrant(e: React.FormEvent) {
    e.preventDefault();
    if (grantForm.periodEnd < grantForm.periodStart) {
      setError('Grant Period End must be on or after Period Start.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const createdGrant = await apiFetch<{ grant?: { id: string }; id?: string }>('/api/grants', {
        method: 'POST',
        body: JSON.stringify({
          ...grantForm,
          sanctionedAmount: Number(grantForm.sanctionedAmount),
          districtId: grantForm.districtId || null,
          villageId: grantForm.villageId || null,
        }),
      });
      try {
        await saveGrantUcMetadataInFirestore({
          id: createdGrant?.grant?.id || createdGrant?.id || `grt_${Date.now().toString(36)}`,
          ngoId: user?.organizationId || 'org_workspace',
          ngoName: user?.organizationName || 'Partner NGO',
          name: grantForm.name,
          donorName: grantForm.donorName,
          budgetHead: grantForm.budgetHead,
          fundType: grantForm.fundType,
          sanctionedAmount: Number(grantForm.sanctionedAmount) || 0,
          periodStart: grantForm.periodStart,
          periodEnd: grantForm.periodEnd,
          projectId: grantForm.projectId || 'general',
        });
      } catch {
        // Non-fatal if user is on local NGO staff session
      }
      setGrantForm({
        name: '',
        donorName: '',
        budgetHead: '',
        fundType: 'RESTRICTED',
        sanctionedAmount: '',
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        projectId: projects[0]?.id ?? '',
        districtId: '',
        villageId: '',
      });
      setNotice('Grant configured! It now reflects immediately in the Auto-Default Expenditure Form.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to configure grant');
    } finally {
      setSaving(false);
    }
  }

  async function handleWorkflowUpdate(id: string, status: TransactionStatus) {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/finance/${id}/workflow`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice(`Voucher status updated to ${status}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update workflow status');
    }
  }

  const visibleTransactions = transactions.filter(
    (item) => typeFilter === 'ALL' || item.type === typeFilter
  );

  function handleExportExcel() {
    const rows = visibleTransactions.map((item) => ({
      Date: formatDateDDMMYYYY(item.transactionDate),
      Grant: item.grantName ?? item.vendorOrDonor ?? 'Direct',
      'Budget Head': item.budgetHead ?? item.category,
      'Fund Type': item.fundType ?? 'RESTRICTED',
      Project: item.projectName ?? '',
      Village: item.villageName ?? '',
      Voucher: item.voucherNumber ?? '',
      'Payment Mode': item.paymentMode ?? '',
      Status: item.status,
      'Amount (INR)': item.amount,
      'Approved By': item.approvedByName ?? '',
    }));
    const sheet = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, 'Finance Ledger');
    XLSX.writeFile(wb, `impactmis-finance-ledger-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  const summary = schema?.summary;

  const expenditureTemplateContext = useMemo(
    () => ({
      projects: schema?.projects ?? projects.map((p) => ({ code: p.code, name: p.name })),
      grants: (schema?.grants ?? []).map((g) => ({
        name: g.name,
        donorName: g.donorName,
        budgetHead: g.budgetHead,
      })),
      villages: schema?.villages ?? [],
      budgetHeads: schema?.budgetHeads ?? [],
    }),
    [schema, projects]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">{t('finance.title')}</h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">{t('finance.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setUcModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/70 bg-emerald-800 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 whitespace-nowrap transition-colors"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-300" />
            {t('finance.downloadUc', 'Download UC')}
          </button>
          <button
            type="button"
            disabled={visibleTransactions.length === 0}
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            {t('common.exportExcel')}
          </button>
        </div>
      </div>

      {/* Live Auto-Computed Financial KPI Strip */}
      {summary && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs">
            <div className="text-xs font-semibold text-emerald-800">Total Sanctioned Grants</div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-950">
              ₹{summary.totalSanctioned.toLocaleString('en-IN')}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {schema?.grants.length ?? 0} active grant allocations
            </div>
          </div>

          <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs">
            <div className="text-xs font-semibold text-emerald-800">Utilized &amp; Burn Rate</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums text-emerald-950">
                ₹{summary.totalUtilized.toLocaleString('en-IN')}
              </span>
              <span className="text-xs font-bold tabular-nums text-emerald-700">
                {summary.overallBurnRatePct}% burn
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-emerald-100 overflow-hidden">
              <div
                className="h-full bg-emerald-600"
                style={{ width: `${Math.min(100, summary.overallBurnRatePct)}%` }}
              />
            </div>
          </div>

          <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs">
            <div className="text-xs font-semibold text-emerald-800">Available Grant Balance</div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-700">
              ₹{summary.totalBalance.toLocaleString('en-IN')}
            </div>
            <div className="mt-1 text-xs text-slate-500">Remaining across active grants</div>
          </div>

          <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-xs">
            <div className="text-xs font-semibold text-emerald-800">Restricted vs Unrestricted</div>
            <div className="mt-1.5 space-y-1 text-xs tabular-nums">
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Restricted</span>
                <span className="font-bold text-emerald-950">
                  ₹{summary.restrictedSanctioned.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Unrestricted</span>
                <span className="font-bold text-emerald-700">
                  ₹{summary.unrestrictedSanctioned.toLocaleString('en-IN')}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl bg-emerald-100/70 p-1 w-fit">
        <button
          type="button"
          onClick={() => setSubTab('entry')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
            subTab === 'entry'
              ? 'bg-emerald-800 text-white shadow-xs'
              : 'text-emerald-900 hover:bg-white/70'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
          {t('finance.tabEntry')}
        </button>
        <button
          type="button"
          onClick={() => setSubTab('grants')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
            subTab === 'grants'
              ? 'bg-emerald-800 text-white shadow-xs'
              : 'text-emerald-900 hover:bg-white/70'
          }`}
        >
          <Landmark className="h-3.5 w-3.5" />
          {t('finance.tabGrants')} ({schema?.grants.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('ledger')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
            subTab === 'ledger'
              ? 'bg-emerald-800 text-white shadow-xs'
              : 'text-emerald-900 hover:bg-white/70'
          }`}
        >
          <Receipt className="h-3.5 w-3.5" />
          {t('finance.tabLedger')} ({transactions.length})
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-800"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {notice}
        </div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">Loading Finance &amp; Grants schema...</div>
      ) : subTab === 'entry' ? (
        /* AUTO-GENERATED EXPENDITURE ENTRY DEFAULT FORM */
        <div className="rounded-2xl border border-emerald-100 bg-white p-6 shadow-sm space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-emerald-50 pb-4">
            <div>
              <h2 className="text-base font-bold text-emerald-950">
                Expenditure Entry Default Form (Auto-Generated from Grants Master)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Enter single vouchers below or upload multiple expenditures in bulk using the Excel template.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => downloadExpenditureTemplate(expenditureTemplateContext)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 whitespace-nowrap transition-colors cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-emerald-700" />
                Download Excel Template (.xlsx)
              </button>
              <button
                type="button"
                onClick={() => setExpBulkModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 whitespace-nowrap transition-colors cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Excel Data
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="space-y-1 md:col-span-2">
              <label htmlFor="exp-grant" className="text-xs font-semibold text-slate-700">
                Grant &amp; Donor *
              </label>
              <select
                id="exp-grant"
                value={expForm.grantId}
                onChange={(e) => handleSelectGrant(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
              >
                <option value="">Direct / Unmapped Project Expense</option>
                {(schema?.grants ?? []).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.donorName} · {g.fundType} · Bal: ₹
                    {g.balanceAmount.toLocaleString('en-IN')})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-head" className="text-xs font-semibold text-slate-700">
                Budget Head *
              </label>
              <input
                id="exp-head"
                list="budget-heads-list"
                required
                value={expForm.budgetHead}
                onChange={(e) => setExpForm({ ...expForm, budgetHead: e.target.value })}
                placeholder="e.g. Civil Works & Pipelines"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <datalist id="budget-heads-list">
                {(schema?.budgetHeads ?? []).map((h) => (
                  <option key={h} value={h} />
                ))}
              </datalist>
            </div>
          </div>

          {/* Live Selected Grant Utilization Bar */}
          {selectedGrant && (
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-emerald-950">
                  {selectedGrant.name} · {selectedGrant.fundType}
                </span>
                <span className="tabular-nums font-semibold text-emerald-800">
                  Utilized ₹{selectedGrant.utilizedAmount.toLocaleString('en-IN')} / ₹
                  {selectedGrant.sanctionedAmount.toLocaleString('en-IN')} (
                  {selectedGrant.burnRatePct}% burn)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-emerald-100 overflow-hidden">
                <div
                  className={`h-full ${
                    selectedGrant.burnRatePct >= 90 ? 'bg-amber-500' : 'bg-emerald-600'
                  }`}
                  style={{ width: `${Math.min(100, selectedGrant.burnRatePct)}%` }}
                />
              </div>
              <div className="flex flex-wrap justify-between text-[11px] text-slate-600 tabular-nums">
                <span>Balance: ₹{selectedGrant.balanceAmount.toLocaleString('en-IN')}</span>
                <span>
                  Grant Period: {formatDateDDMMYYYY(selectedGrant.periodStart)} → {formatDateDDMMYYYY(selectedGrant.periodEnd)}
                </span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <div className="space-y-1">
              <label htmlFor="exp-project" className="text-xs font-semibold text-slate-700">
                Project *
              </label>
              <select
                id="exp-project"
                required
                value={expForm.projectId}
                onChange={(e) => setExpForm({ ...expForm, projectId: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select Project *</option>
                {(schema?.projects ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-village" className="text-xs font-semibold text-slate-700">
                Allocated Village
              </label>
              <select
                id="exp-village"
                value={expForm.villageId}
                onChange={(e) => setExpForm({ ...expForm, villageId: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Organization / Multi-Village</option>
                {(schema?.villages ?? []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.districtName})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-voucher" className="text-xs font-semibold text-slate-700">
                Voucher No. *
              </label>
              <input
                id="exp-voucher"
                required
                placeholder="e.g. VCH-2026-205"
                value={expForm.voucherNumber}
                onChange={(e) => setExpForm({ ...expForm, voucherNumber: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-date" className="text-xs font-semibold text-slate-700">
                Date *
              </label>
              <DateInputDDMMYYYY
                id="exp-date"
                required
                aria-label="Expenditure Date"
                value={expForm.transactionDate}
                onChange={(iso) => setExpForm({ ...expForm, transactionDate: iso })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-amount" className="text-xs font-semibold text-slate-700">
                Amount (INR) *
              </label>
              <input
                id="exp-amount"
                type="number"
                min="1"
                step="0.01"
                required
                placeholder="e.g. 45000"
                value={expForm.amount}
                onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-mode" className="text-xs font-semibold text-slate-700">
                Payment Mode *
              </label>
              <select
                id="exp-mode"
                value={expForm.paymentMode}
                onChange={(e) => setExpForm({ ...expForm, paymentMode: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {(schema?.paymentModes ?? ['NEFT_RTGS', 'PFMS', 'UPI', 'CHEQUE', 'CASH']).map(
                  (m) => (
                    <option key={m} value={m}>
                      {m.replaceAll('_', ' / ')}
                    </option>
                  )
                )}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-vendor" className="text-xs font-semibold text-slate-700">
                Vendor / Payee
              </label>
              <input
                id="exp-vendor"
                placeholder="e.g. JalTest Labs"
                value={expForm.vendorOrDonor}
                onChange={(e) => setExpForm({ ...expForm, vendorOrDonor: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="exp-approver" className="text-xs font-semibold text-slate-700">
                Approved By
              </label>
              <select
                id="exp-approver"
                value={expForm.approvedById}
                onChange={(e) => setExpForm({ ...expForm, approvedById: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Pending Approval</option>
                {(schema?.approvers ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.fullName} ({a.role.replaceAll('_', ' ')})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="md:col-span-2 space-y-1">
              <label htmlFor="exp-remarks" className="text-xs font-semibold text-slate-700">
                Remarks / Utilization Justification
              </label>
              <input
                id="exp-remarks"
                placeholder="Invoice reference, milestone justification, or field audit note..."
                value={expForm.remarks}
                onChange={(e) => setExpForm({ ...expForm, remarks: e.target.value })}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="space-y-1">
              <span className="block text-xs font-semibold text-slate-700">
                Bill / Receipt Upload (PDF/JPG/PNG)
              </span>
              <label className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-emerald-300 bg-emerald-50/40 px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 transition-colors">
                <Upload className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                <span className="truncate">{receiptName ?? 'Attach Bill / Receipt'}</span>
                <input
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp"
                  onChange={handleReceiptPick}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-emerald-50 pt-4">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSubmitExpenditure('DRAFT')}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-emerald-200 bg-white px-4 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-50"
            >
              <FileText className="h-3.5 w-3.5" />
              Save as Draft
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSubmitExpenditure('SUBMITTED')}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-700 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Submit Expenditure
            </button>
          </div>
        </div>
      ) : subTab === 'grants' ? (
        /* GRANT MASTER CONFIG */
        <div className="space-y-5">
          <form
            onSubmit={handleCreateGrant}
            className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-4"
          >
            <div className="text-sm font-bold text-emerald-950">
              Configure New Grant (Auto-Updates Expenditure Default Form)
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <input
                required
                placeholder="Grant Name *"
                value={grantForm.name}
                onChange={(e) => setGrantForm({ ...grantForm, name: e.target.value })}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                required
                placeholder="Donor Name *"
                value={grantForm.donorName}
                onChange={(e) => setGrantForm({ ...grantForm, donorName: e.target.value })}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                required
                placeholder="Budget Head *"
                value={grantForm.budgetHead}
                onChange={(e) => setGrantForm({ ...grantForm, budgetHead: e.target.value })}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <select
                aria-label="Fund restriction type"
                value={grantForm.fundType}
                onChange={(e) =>
                  setGrantForm({
                    ...grantForm,
                    fundType: e.target.value as 'RESTRICTED' | 'UNRESTRICTED',
                  })
                }
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="RESTRICTED">Restricted Fund</option>
                <option value="UNRESTRICTED">Unrestricted Fund</option>
              </select>
              <input
                required
                type="number"
                min="1"
                placeholder="Sanctioned Amount (INR) *"
                value={grantForm.sanctionedAmount}
                onChange={(e) => setGrantForm({ ...grantForm, sanctionedAmount: e.target.value })}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
              <select
                required
                aria-label="Mapped Project"
                value={grantForm.projectId}
                onChange={(e) => setGrantForm({ ...grantForm, projectId: e.target.value })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Mapped Project *</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Allocated District"
                value={grantForm.districtId}
                onChange={(e) => setGrantForm({ ...grantForm, districtId: e.target.value })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">All Districts</option>
                {(schema?.districts ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Allocated Village"
                value={grantForm.villageId}
                onChange={(e) => setGrantForm({ ...grantForm, villageId: e.target.value })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">All Villages</option>
                {(schema?.villages ?? []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
              <DateInputDDMMYYYY
                aria-label="Grant Period Start"
                placeholder="Start (DD/MM/YYYY)"
                value={grantForm.periodStart}
                onChange={(iso) => setGrantForm({ ...grantForm, periodStart: iso })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              />
              <DateInputDDMMYYYY
                aria-label="Grant Period End"
                placeholder="End (DD/MM/YYYY)"
                min={grantForm.periodStart || undefined}
                value={grantForm.periodEnd}
                onChange={(iso) => setGrantForm({ ...grantForm, periodEnd: iso })}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              />
              <div className="md:col-span-2 flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
                >
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  Save Grant Allocation
                </button>
              </div>
            </div>
          </form>

          <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs text-emerald-900">
                <tr>
                  <th className="px-4 py-3 font-semibold">Grant &amp; Donor</th>
                  <th className="px-4 py-3 font-semibold">Budget Head · Fund</th>
                  <th className="px-4 py-3 font-semibold">Project / Area</th>
                  <th className="px-4 py-3 font-semibold text-right">Sanctioned</th>
                  <th className="px-4 py-3 font-semibold text-right">Utilized</th>
                  <th className="px-4 py-3 font-semibold text-right">Balance</th>
                  <th className="px-4 py-3 font-semibold text-right">Burn %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(schema?.grants ?? []).map((g) => (
                  <tr key={g.id} className="hover:bg-emerald-50/30">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-emerald-950">{g.name}</div>
                      <div className="text-xs text-slate-500">
                        {g.donorName} · {formatDateDDMMYYYY(g.periodStart)} → {formatDateDDMMYYYY(g.periodEnd)}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-medium text-slate-800">{g.budgetHead}</div>
                      <div className="text-emerald-700 font-semibold">{g.fundType}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <div>{g.projectName}</div>
                      <div>{g.villageName || g.districtName || 'Org-wide'}</div>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums font-medium">
                      ₹{g.sanctionedAmount.toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-700">
                      ₹{g.utilizedAmount.toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums font-semibold text-emerald-800">
                      ₹{g.balanceAmount.toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums font-bold text-emerald-950">
                      {g.burnRatePct}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* LEDGER & APPROVAL WORKFLOW (DRAFT -> SUBMITTED -> APPROVED -> PAID) */
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter finance by project"
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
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
              aria-label="Filter finance by type"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'ALL' | TransactionType)}
              className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950"
            >
              <option value="ALL">All Entry Types</option>
              <option value="EXPENDITURE">Expenditures</option>
              <option value="FUND_GRANT">Fund Grants</option>
              <option value="INCOME">Income</option>
            </select>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs text-emerald-900">
                <tr>
                  <th className="px-4 py-3 font-semibold">Date &amp; Voucher</th>
                  <th className="px-4 py-3 font-semibold">Grant &amp; Budget Head</th>
                  <th className="px-4 py-3 font-semibold">Project / Village</th>
                  <th className="px-4 py-3 font-semibold">Mode &amp; Bill</th>
                  <th className="px-4 py-3 font-semibold">Workflow Stage</th>
                  <th className="px-4 py-3 font-semibold text-right">Amount (INR)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleTransactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-emerald-50/30">
                    <td className="px-4 py-3">
                      <div className="tabular-nums text-xs font-medium text-slate-900">
                        {formatDateDDMMYYYY(tx.transactionDate)}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {tx.voucherNumber || '—'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-semibold text-emerald-950">
                        {tx.grantName || tx.vendorOrDonor || tx.type.replaceAll('_', ' ')}
                      </div>
                      <div className="text-slate-500">
                        {tx.budgetHead || tx.category} · {tx.fundType || 'RESTRICTED'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      <div>{tx.projectName}</div>
                      <div className="text-slate-500">{tx.villageName || 'Org-wide'}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <div>{tx.paymentMode ? tx.paymentMode.replaceAll('_', '/') : '—'}</div>
                      {tx.receiptUrl && (
                        <a
                          href={tx.receiptUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium"
                        >
                          Receipt <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <select
                          aria-label={`Workflow status for ${tx.voucherNumber || tx.category}`}
                          value={
                            ['DRAFT', 'SUBMITTED', 'APPROVED', 'PAID', 'REJECTED'].includes(
                              tx.status
                            )
                              ? tx.status
                              : 'APPROVED'
                          }
                          onChange={(e) =>
                            void handleWorkflowUpdate(tx.id, e.target.value as TransactionStatus)
                          }
                          className="rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-xs font-semibold text-emerald-950"
                        >
                          <option value="DRAFT">DRAFT</option>
                          <option value="SUBMITTED">SUBMITTED</option>
                          <option value="APPROVED">APPROVED</option>
                          <option value="PAID">PAID</option>
                          <option value="REJECTED">REJECTED</option>
                        </select>
                      </div>
                    </td>
                    <td
                      className={`px-4 py-3 text-right tabular-nums font-semibold ${
                        tx.type === 'EXPENDITURE' ? 'text-slate-900' : 'text-emerald-700'
                      }`}
                    >
                      {tx.type === 'EXPENDITURE' ? '-' : '+'}₹{tx.amount.toLocaleString('en-IN')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <UcPreviewModal
        open={ucModalOpen}
        onClose={() => setUcModalOpen(false)}
        user={user}
        grants={schema?.grants ?? []}
        transactions={transactions}
        initialGrantId={expForm.grantId || undefined}
      />

      <ExpenditureBulkImportModal
        open={expBulkModalOpen}
        context={expenditureTemplateContext}
        onClose={() => setExpBulkModalOpen(false)}
        onImported={(summaryMessage) => {
          setNotice(summaryMessage);
          void loadAll();
        }}
      />
    </div>
  );
};

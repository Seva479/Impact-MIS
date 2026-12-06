import React, { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import { Download, Loader2, Plus } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  FinancialTransaction,
  Project,
  TransactionStatus,
  TransactionType,
} from '../../types/mis';

interface ProjectBudget {
  id: string;
  code: string;
  name: string;
  totalBudget: number;
  totalFundsReceived: number;
  totalExpenditure: number;
}

export const FinanceView: React.FC = () => {
  const [transactions, setTransactions] = useState<FinancialTransaction[]>([]);
  const [budgets, setBudgets] = useState<ProjectBudget[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectFilter, setProjectFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState<'ALL' | TransactionType>('ALL');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    projectId: '',
    type: 'EXPENDITURE' as TransactionType,
    category: 'Field Material & Supplies',
    amount: '',
    transactionDate: new Date().toISOString().slice(0, 10),
    voucherNumber: '',
    vendorOrDonor: '',
    description: '',
  });

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [fRes, pRes] = await Promise.all([
        apiFetch<{ transactions: FinancialTransaction[]; budgets: ProjectBudget[] }>(
          `/api/finance?projectId=${projectFilter}`
        ),
        apiFetch<{ projects: Project[] }>('/api/projects'),
      ]);
      setTransactions(fRes.transactions);
      setBudgets(fRes.budgets);
      setProjects(pRes.projects);
      if (pRes.projects[0] && !form.projectId) {
        setForm((prev) => ({ ...prev, projectId: pRes.projects[0].id }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load financial ledger');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [projectFilter]);

  async function handleRecord(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/finance', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          amount: Number(form.amount),
        }),
      });
      setForm({
        ...form,
        amount: '',
        voucherNumber: '',
        vendorOrDonor: '',
        description: '',
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record transaction');
    } finally {
      setSaving(false);
    }
  }

  async function handleStatusChange(id: string, status: TransactionStatus) {
    setError(null);
    try {
      await apiFetch(`/api/finance/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update ledger status');
    }
  }

  const visibleTransactions = transactions.filter(
    (t) => typeFilter === 'ALL' || t.type === typeFilter
  );

  function handleExportExcel() {
    const rows = visibleTransactions.map((t) => ({
      Date: t.transactionDate,
      Project: t.projectName ?? '',
      Type: t.type,
      Category: t.category,
      'Vendor / Donor': t.vendorOrDonor ?? '',
      Voucher: t.voucherNumber ?? '',
      'Amount (INR)': t.amount,
      Status: t.status,
      'Recorded By': t.recordedByName ?? '',
    }));
    const sheet = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, 'Finance Ledger');
    XLSX.writeFile(wb, `impactmis-finance-ledger-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-emerald-950 px-6 py-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Finance, Grants &amp; Expenditure</h1>
          <p className="text-sm text-emerald-200/90 mt-0.5">
            Restricted strictly to Finance Head, Accountant, Project Manager, and NGO Admin roles.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter finance by project"
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="rounded-xl border border-emerald-700 bg-emerald-900 px-3 py-2 text-sm text-white focus:outline-none"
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
            className="rounded-xl border border-emerald-700 bg-emerald-900 px-3 py-2 text-sm text-white focus:outline-none"
          >
            <option value="ALL">All Types</option>
            <option value="FUND_GRANT">Fund Grants</option>
            <option value="INCOME">Income</option>
            <option value="EXPENDITURE">Expenditures</option>
          </select>

          <button
            type="button"
            disabled={visibleTransactions.length === 0}
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            Export Excel
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Project Budget Summary */}
      <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
        <div className="border-b border-emerald-100 bg-emerald-50/70 px-5 py-3 text-xs font-bold uppercase tracking-wider text-emerald-900">
          Project Budget Utilization
        </div>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-emerald-100 text-xs text-emerald-800">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Project</th>
              <th className="px-4 py-2.5 font-semibold text-right">Sanctioned Budget</th>
              <th className="px-4 py-2.5 font-semibold text-right">Grants / Income</th>
              <th className="px-4 py-2.5 font-semibold text-right">Expenditure</th>
              <th className="px-4 py-2.5 font-semibold text-right">Available Balance</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {budgets.map((b) => {
              const balance = b.totalFundsReceived - b.totalExpenditure;
              return (
                <tr key={b.id}>
                  <td className="px-4 py-3 font-medium text-slate-900">
                    {b.code} — {b.name}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    ₹{b.totalBudget.toLocaleString('en-IN')}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-emerald-700 font-medium">
                    ₹{b.totalFundsReceived.toLocaleString('en-IN')}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-800 font-medium">
                    ₹{b.totalExpenditure.toLocaleString('en-IN')}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums font-semibold text-slate-900">
                    ₹{balance.toLocaleString('en-IN')}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Record Transaction */}
      <form
        onSubmit={handleRecord}
        className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm space-y-3"
      >
        <div className="text-sm font-bold text-emerald-950">
          Record Income / Grant or Expenditure Entry
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <select
            required
            aria-label="Project"
            value={form.projectId}
            onChange={(e) => setForm({ ...form, projectId: e.target.value })}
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
            aria-label="Entry Type"
            value={form.type}
            onChange={(e) => setForm({ ...form, type: e.target.value as TransactionType })}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="EXPENDITURE">Expenditure</option>
            <option value="FUND_GRANT">Fund Grant</option>
            <option value="INCOME">Income / Contribution</option>
          </select>
          <input
            required
            placeholder="Category (e.g. Hardware, Training) *"
            value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value })}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            required
            type="number"
            min="1"
            step="0.01"
            placeholder="Amount (INR) *"
            value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="date"
            value={form.transactionDate}
            onChange={(e) => setForm({ ...form, transactionDate: e.target.value })}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            placeholder="Voucher / Tranche No."
            value={form.voucherNumber}
            onChange={(e) => setForm({ ...form, voucherNumber: e.target.value })}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            placeholder="Vendor or Donor Name"
            value={form.vendorOrDonor}
            onChange={(e) => setForm({ ...form, vendorOrDonor: e.target.value })}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Post Ledger Entry
          </button>
        </div>
      </form>

      {/* Ledger Table */}
      {loading ? (
        <div className="text-sm text-slate-500">Loading ledger...</div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-emerald-100 bg-white shadow-sm">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-emerald-100 bg-emerald-50/70 text-xs uppercase text-emerald-900">
              <tr>
                <th className="px-4 py-3 font-semibold">Date</th>
                <th className="px-4 py-3 font-semibold">Project</th>
                <th className="px-4 py-3 font-semibold">Type &amp; Category</th>
                <th className="px-4 py-3 font-semibold">Vendor / Donor</th>
                <th className="px-4 py-3 font-semibold">Voucher</th>
                <th className="px-4 py-3 font-semibold">Audit Status</th>
                <th className="px-4 py-3 font-semibold text-right">Amount (INR)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleTransactions.map((t) => (
                <tr key={t.id}>
                  <td className="px-4 py-3 tabular-nums text-xs text-slate-600">
                    {t.transactionDate}
                  </td>
                  <td className="px-4 py-3 text-slate-800">{t.projectName}</td>
                  <td className="px-4 py-3">
                    <div className="text-xs font-semibold text-slate-900">
                      {t.type.replaceAll('_', ' ')}
                    </div>
                    <div className="text-xs text-slate-500">{t.category}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{t.vendorOrDonor || '—'}</td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-500">
                    {t.voucherNumber || '—'}
                  </td>
                  <td className="px-4 py-3">
                    <select
                      aria-label={`Verification status for ${t.voucherNumber || t.category}`}
                      value={t.status}
                      onChange={(e) =>
                        handleStatusChange(t.id, e.target.value as TransactionStatus)
                      }
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700"
                    >
                      <option value="PENDING">PENDING</option>
                      <option value="VERIFIED">VERIFIED</option>
                      <option value="APPROVED">APPROVED</option>
                      <option value="REJECTED">REJECTED</option>
                    </select>
                  </td>
                  <td
                    className={`px-4 py-3 text-right tabular-nums font-semibold ${
                      t.type === 'EXPENDITURE' ? 'text-slate-900' : 'text-emerald-700'
                    }`}
                  >
                    {t.type === 'EXPENDITURE' ? '-' : '+'}₹{t.amount.toLocaleString('en-IN')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

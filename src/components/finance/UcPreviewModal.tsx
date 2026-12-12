import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Filter,
  Loader2,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  loadGrantUcMetadataFromFirestore,
  saveGrantUcMetadataInFirestore,
} from '../../lib/firestoreService';
import { useI18n } from '../../lib/i18n';
import {
  computeUcWorkbookModel,
  downloadUcExcelWorkbook,
  type UcCategoryKey,
  type UcReconciliationInput,
} from '../../utils/ucExcelGenerator';
import {
  UC_DATE_FORMAT_OPTIONS,
  buildUcApiUrl,
  filterTransactionsByGrantPeriod,
  formatGrantPeriodLabel,
  formatIsoWithDisplayFormat,
  validateGrantPeriodRange,
  type UcDateDisplayFormat,
} from '../../utils/ucPeriodFilter';
import { DateInputDDMMYYYY } from '../common/DateInputDDMMYYYY';
import type { AuthUser, FinancialTransaction, GrantConfig } from '../../types/mis';

interface UcPreviewModalProps {
  open: boolean;
  onClose: () => void;
  user?: AuthUser;
  grants: GrantConfig[];
  transactions: FinancialTransaction[];
  initialGrantId?: string;
}

export const UcPreviewModal: React.FC<UcPreviewModalProps> = ({
  open,
  onClose,
  user,
  grants,
  transactions,
  initialGrantId,
}) => {
  const { t } = useI18n();
  const [selectedGrantId, setSelectedGrantId] = useState<string>(
    initialGrantId || grants[0]?.id || 'ALL_GRANTS'
  );
  const [theme, setTheme] = useState('Rural Development & Community Impact');
  const [grantCode, setGrantCode] = useState('');
  const [reconciliation, setReconciliation] = useState<UcReconciliationInput>({
    openingBalance: 0,
    fundsReceived: 0,
    interestEarned: 0,
    cashInHand: 0,
    cashAtBank: 0,
    fixedDeposits: 0,
    advances: 0,
    othersPayables: 0,
  });
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // Grant Period duration filter + search + pagination state
  const [draftFromDate, setDraftFromDate] = useState<string>('');
  const [draftToDate, setDraftToDate] = useState<string>('');
  const [draftSearch, setDraftSearch] = useState<string>('');
  const [appliedFromDate, setAppliedFromDate] = useState<string>('');
  const [appliedToDate, setAppliedToDate] = useState<string>('');
  const [appliedSearch, setAppliedSearch] = useState<string>('');
  const [isCustomPeriodActive, setIsCustomPeriodActive] = useState<boolean>(false);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [loadingFilteredUc, setLoadingFilteredUc] = useState<boolean>(false);
  const [serverFilteredTxs, setServerFilteredTxs] = useState<FinancialTransaction[] | null>(null);
  const [pagedTxs, setPagedTxs] = useState<FinancialTransaction[] | null>(null);
  const [ucPage, setUcPage] = useState<number>(1);
  const [ucTotalPages, setUcTotalPages] = useState<number>(1);
  const [ucTotalCount, setUcTotalCount] = useState<number>(0);
  const UC_PAGE_LIMIT = 8;

  // Flexible Grant Period display format preference (persisted locally)
  const [dateDisplayFormat, setDateDisplayFormat] = useState<UcDateDisplayFormat>(() => {
    try {
      const saved = window.localStorage.getItem('impactmis_uc_date_format_v1');
      if (
        saved === 'DD/MM/YYYY' ||
        saved === 'MM/DD/YYYY' ||
        saved === 'YYYY-MM-DD' ||
        saved === 'DD MMM YYYY'
      ) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 'DD/MM/YYYY';
  });

  function handleChangeDateDisplayFormat(next: UcDateDisplayFormat) {
    setDateDisplayFormat(next);
    try {
      window.localStorage.setItem('impactmis_uc_date_format_v1', next);
    } catch {
      // ignore storage errors
    }
  }

  useEffect(() => {
    if (open) {
      setSelectedGrantId(initialGrantId || grants[0]?.id || 'ALL_GRANTS');
      setSavedNotice(null);
      setFilterError(null);
    }
  }, [open, initialGrantId, grants]);

  const activeGrant = useMemo(() => {
    if (selectedGrantId && selectedGrantId !== 'ALL_GRANTS') {
      return grants.find((g) => g.id === selectedGrantId) ?? grants[0] ?? null;
    }
    return grants[0] ?? null;
  }, [grants, selectedGrantId]);

  const defaultPeriodStart = activeGrant?.periodStart || `${new Date().getFullYear()}-01-01`;
  const defaultPeriodEnd = activeGrant?.periodEnd || `${new Date().getFullYear()}-12-31`;

  // Sync Grant Period filter defaults whenever modal opens or selected grant changes
  useEffect(() => {
    if (!open) return;
    setDraftFromDate(defaultPeriodStart);
    setDraftToDate(defaultPeriodEnd);
    setAppliedFromDate(defaultPeriodStart);
    setAppliedToDate(defaultPeriodEnd);
    setDraftSearch('');
    setAppliedSearch('');
    setIsCustomPeriodActive(false);
    setFilterError(null);
    setServerFilteredTxs(null);
    setPagedTxs(null);
    setUcPage(1);
  }, [open, activeGrant?.id, defaultPeriodStart, defaultPeriodEnd]);

  // Live inline validation whenever From Date or To Date changes
  const liveValidation = useMemo(
    () => validateGrantPeriodRange(draftFromDate, draftToDate),
    [draftFromDate, draftToDate]
  );

  async function fetchFilteredUcFromApi(params: {
    fromIso: string;
    toIso: string;
    search: string;
    page: number;
    markCustom: boolean;
  }) {
    setLoadingFilteredUc(true);
    setFilterError(null);
    try {
      const url = buildUcApiUrl({
        grantId: activeGrant?.id || undefined,
        fromIso: params.fromIso,
        toIso: params.toIso,
        search: params.search,
        page: params.page,
        limit: UC_PAGE_LIMIT,
      });
      const res = await apiFetch<{
        ok: boolean;
        transactions: FinancialTransaction[];
        pagedTransactions: FinancialTransaction[];
        totalCount: number;
        page: number;
        totalPages: number;
      }>(url);
      setServerFilteredTxs(Array.isArray(res.transactions) ? res.transactions : []);
      setPagedTxs(Array.isArray(res.pagedTransactions) ? res.pagedTransactions : []);
      setUcTotalCount(Number(res.totalCount ?? 0));
      setUcPage(Number(res.page ?? 1));
      setUcTotalPages(Math.max(1, Number(res.totalPages ?? 1)));
      setAppliedFromDate(params.fromIso);
      setAppliedToDate(params.toIso);
      setAppliedSearch(params.search);
      setIsCustomPeriodActive(params.markCustom);
    } catch (err) {
      setFilterError(
        err instanceof Error ? err.message : 'Failed to apply Grant Period filter.'
      );
    } finally {
      setLoadingFilteredUc(false);
    }
  }

  function handleApplyGrantPeriodFilter(e?: React.FormEvent) {
    if (e) e.preventDefault();
    const check = validateGrantPeriodRange(draftFromDate, draftToDate);
    if (!check.valid) {
      setFilterError(check.error || 'From Date must be on or before To Date.');
      return;
    }
    void fetchFilteredUcFromApi({
      fromIso: check.fromIso,
      toIso: check.toIso,
      search: draftSearch.trim(),
      page: 1,
      markCustom: true,
    });
  }

  function handleClearGrantPeriodFilter() {
    setDraftFromDate(defaultPeriodStart);
    setDraftToDate(defaultPeriodEnd);
    setDraftSearch('');
    setAppliedFromDate(defaultPeriodStart);
    setAppliedToDate(defaultPeriodEnd);
    setAppliedSearch('');
    setIsCustomPeriodActive(false);
    setFilterError(null);
    setServerFilteredTxs(null);
    setPagedTxs(null);
    setUcPage(1);
    setUcTotalPages(1);
    setUcTotalCount(0);
  }

  function handleChangeUcPage(nextPage: number) {
    if (nextPage < 1 || nextPage > ucTotalPages) return;
    if (serverFilteredTxs !== null) {
      void fetchFilteredUcFromApi({
        fromIso: appliedFromDate,
        toIso: appliedToDate,
        search: appliedSearch,
        page: nextPage,
        markCustom: isCustomPeriodActive,
      });
    } else {
      setUcPage(nextPage);
    }
  }

  const baseGrantTransactions = useMemo(() => {
    if (!activeGrant) return transactions;
    const matched = transactions.filter(
      (tx) =>
        tx.grantId === activeGrant.id ||
        (!tx.grantId && tx.projectId === activeGrant.projectId)
    );
    return matched.length > 0 ? matched : transactions;
  }, [activeGrant, transactions]);

  const grantTransactions = useMemo(() => {
    if (serverFilteredTxs !== null) {
      return serverFilteredTxs;
    }
    if (!isCustomPeriodActive) {
      return baseGrantTransactions;
    }
    return filterTransactionsByGrantPeriod(baseGrantTransactions, appliedFromDate, appliedToDate);
  }, [serverFilteredTxs, isCustomPeriodActive, baseGrantTransactions, appliedFromDate, appliedToDate]);

  const displayLedgerRows = useMemo(() => {
    if (pagedTxs !== null) return pagedTxs;
    const start = (ucPage - 1) * UC_PAGE_LIMIT;
    return grantTransactions.slice(start, start + UC_PAGE_LIMIT);
  }, [pagedTxs, grantTransactions, ucPage]);

  const effectiveTotalRecords = serverFilteredTxs !== null ? ucTotalCount : grantTransactions.length;
  const effectiveTotalPages =
    serverFilteredTxs !== null
      ? ucTotalPages
      : Math.max(1, Math.ceil(grantTransactions.length / UC_PAGE_LIMIT));

  const expenseItems = useMemo(
    () =>
      grantTransactions
        .filter((tx) => tx.type === 'EXPENDITURE')
        .map((tx) => ({
          id: tx.id,
          amount: Number(tx.amount) || 0,
          transactionDate: tx.transactionDate,
          category: tx.category,
          budgetHead: tx.budgetHead,
          ucCategory: (tx.ucCategory as UcCategoryKey | null) ?? null,
          status: tx.status,
        })),
    [grantTransactions]
  );

  const computedFundsReceived = useMemo(() => {
    const grantReceipts = grantTransactions
      .filter((tx) => tx.type === 'FUND_GRANT' || tx.type === 'INCOME')
      .reduce((acc, tx) => acc + (Number(tx.amount) || 0), 0);
    if (grantReceipts > 0) return grantReceipts;
    return activeGrant?.sanctionedAmount ?? 0;
  }, [grantTransactions, activeGrant]);

  const computedTotalExpense = useMemo(
    () =>
      expenseItems
        .filter((e) => String(e.status || 'PAID').toUpperCase() !== 'REJECTED')
        .reduce((acc, e) => acc + e.amount, 0),
    [expenseItems]
  );

  // Load persisted UC reconciliation metadata from Firestore whenever grant changes
  useEffect(() => {
    if (!open) return;
    const gId = activeGrant?.id || 'consolidated_grant';
    const defaultCode = activeGrant
      ? `GRT-${activeGrant.id.slice(-6).toUpperCase()}`
      : 'GRT-CONSOLIDATED';
    setGrantCode(defaultCode);
    setTheme(activeGrant?.projectName || 'Rural Development & Impact');

    const defaultUnspent = Math.max(0, computedFundsReceived - computedTotalExpense);
    const defaults: UcReconciliationInput = {
      openingBalance: 0,
      fundsReceived: computedFundsReceived,
      interestEarned: 0,
      cashInHand: 0,
      cashAtBank: defaultUnspent,
      fixedDeposits: 0,
      advances: 0,
      othersPayables: 0,
    };
    setReconciliation(defaults);

    let cancelled = false;
    setLoadingMeta(true);
    loadGrantUcMetadataFromFirestore(gId)
      .then((saved) => {
        if (cancelled || !saved) return;
        if (saved.theme) setTheme(saved.theme);
        if (saved.grantCode) setGrantCode(saved.grantCode);
        setReconciliation({
          openingBalance: Number(saved.openingBalance) || 0,
          fundsReceived: computedFundsReceived,
          interestEarned: Number(saved.interestEarned) || 0,
          cashInHand: Number(saved.cashInHand) || 0,
          cashAtBank: Number(saved.cashAtBank) || 0,
          fixedDeposits: Number(saved.fixedDeposits) || 0,
          advances: Number(saved.advances) || 0,
          othersPayables: Number(saved.othersPayables) || 0,
        });
      })
      .catch(() => {
        // Non-fatal fallback to computed defaults
      })
      .finally(() => {
        if (!cancelled) setLoadingMeta(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, activeGrant, computedFundsReceived, computedTotalExpense]);

  const effectivePeriodStart = appliedFromDate || defaultPeriodStart;
  const effectivePeriodEnd = appliedToDate || defaultPeriodEnd;

  const ucInput = useMemo(
    () => ({
      ngoName: user?.organizationName || 'Partner NGO',
      grantId: activeGrant?.id || 'consolidated_grant',
      grantCode: grantCode || 'GRT-001',
      grantTitle: activeGrant?.name || 'Consolidated Grant Portfolio',
      donorName: activeGrant?.donorName || 'Multiple Donors',
      theme,
      periodStart: effectivePeriodStart,
      periodEnd: effectivePeriodEnd,
      sanctionedAmount:
        activeGrant?.sanctionedAmount ??
        grants.reduce((sum, g) => sum + (Number(g.sanctionedAmount) || 0), 0),
      expenses: expenseItems,
      reconciliation,
    }),
    [
      user?.organizationName,
      activeGrant,
      grantCode,
      theme,
      effectivePeriodStart,
      effectivePeriodEnd,
      grants,
      expenseItems,
      reconciliation,
    ]
  );

  const model = useMemo(() => computeUcWorkbookModel(ucInput), [ucInput]);

  if (!open) return null;

  function updateField(key: keyof UcReconciliationInput, raw: string) {
    const val = raw === '' ? 0 : Number(raw);
    setReconciliation((prev) => ({
      ...prev,
      [key]: Number.isFinite(val) ? val : 0,
    }));
  }

  function handleAutoBalanceBank() {
    const otherClosing =
      reconciliation.cashInHand +
      reconciliation.fixedDeposits +
      reconciliation.advances -
      reconciliation.othersPayables;
    const neededBank = Math.max(0, Math.round((model.reconciliation.unutilizedFund - otherClosing) * 100) / 100);
    setReconciliation((prev) => ({ ...prev, cashAtBank: neededBank }));
  }

  async function handleConfirmDownload() {
    setDownloading(true);
    setSavedNotice(null);
    try {
      // Persist UC reconciliation fields to Firestore grants collection
      try {
        await saveGrantUcMetadataInFirestore({
          id: ucInput.grantId,
          ngoId: user?.organizationId || 'org_workspace',
          ngoName: ucInput.ngoName,
          grantCode: ucInput.grantCode,
          name: ucInput.grantTitle,
          donorName: ucInput.donorName,
          theme: ucInput.theme,
          budgetHead: activeGrant?.budgetHead || 'Program Expenses',
          fundType: activeGrant?.fundType || 'RESTRICTED',
          sanctionedAmount: ucInput.sanctionedAmount,
          periodStart: ucInput.periodStart,
          periodEnd: ucInput.periodEnd,
          projectId: activeGrant?.projectId || 'general',
          openingBalance: reconciliation.openingBalance,
          interestEarned: reconciliation.interestEarned,
          cashInHand: reconciliation.cashInHand,
          cashAtBank: reconciliation.cashAtBank,
          fixedDeposits: reconciliation.fixedDeposits,
          advances: reconciliation.advances,
          othersPayables: reconciliation.othersPayables,
        });
      } catch {
        // Non-fatal if user is on local NGO staff session
      }

      const downloaded = downloadUcExcelWorkbook(ucInput);
      setSavedNotice(`Downloaded ${downloaded.filename} (6 sheets: Summary + Y1–Y5 Utilization).`);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="uc-preview-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/65 p-4"
    >
      <div className="w-full max-w-5xl max-h-[92vh] overflow-y-auto rounded-2xl border border-emerald-200 bg-white shadow-2xl">
        {/* Sticky Header */}
        <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-emerald-800 bg-emerald-950 px-6 py-4 text-white">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="h-5 w-5 text-emerald-300 shrink-0" />
            <div>
              <h2 id="uc-preview-title" className="text-base font-bold text-white">
                {t('finance.ucPreviewTitle', 'Utilization Certificate (UC) — 6-Sheet Excel Preview')}
              </h2>
              <p className="text-xs text-emerald-200/90">
                Includes Summary, Y1–Y5 Utilization, Fund Reconciliation, and Finance Checks
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close UC preview"
            onClick={onClose}
            className="rounded-lg p-1.5 text-emerald-200 hover:bg-emerald-900 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 space-y-6">
          {/* Grant Selector & Header Metadata */}
          <div className="grid grid-cols-1 gap-4 rounded-2xl border border-emerald-100 bg-emerald-50/45 p-4 md:grid-cols-3">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-emerald-900 mb-1">
                Select Grant
              </label>
              <select
                value={selectedGrantId}
                onChange={(e) => setSelectedGrantId(e.target.value)}
                className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs font-semibold text-emerald-950"
              >
                {grants.length === 0 ? (
                  <option value="ALL_GRANTS">Consolidated Grant Portfolio</option>
                ) : (
                  grants.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.donorName})
                    </option>
                  ))
                )}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-emerald-900 mb-1">
                Grant ID / Code
              </label>
              <input
                value={grantCode}
                onChange={(e) => setGrantCode(e.target.value)}
                className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-emerald-900 mb-1">
                Program Theme
              </label>
              <input
                value={theme}
                onChange={(e) => setTheme(e.target.value)}
                className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950"
              />
            </div>

            <div className="md:col-span-3 grid grid-cols-2 gap-3 border-t border-emerald-100 pt-3 text-xs sm:grid-cols-4">
              <div>
                <span className="text-slate-500">Partner NGO:</span>{' '}
                <strong className="text-emerald-950">{model.header.ngoName}</strong>
              </div>
              <div>
                <span className="text-slate-500">Grant Period:</span>{' '}
                <strong data-testid="uc-active-grant-period" className="text-emerald-950 tabular-nums">
                  {formatGrantPeriodLabel(effectivePeriodStart, effectivePeriodEnd, dateDisplayFormat)}
                </strong>
              </div>
              <div>
                <span className="text-slate-500">Duration:</span>{' '}
                <strong className="tabular-nums text-emerald-950">
                  {model.header.durationMonths} months (Y1–Y{model.header.activeYears} active)
                </strong>
              </div>
              <div>
                <span className="text-slate-500">Output File:</span>{' '}
                <strong className="text-emerald-800 break-all">{model.filename}</strong>
              </div>
            </div>
          </div>

          {/* Grant Period Duration Filter Bar */}
          <form
            onSubmit={handleApplyGrantPeriodFilter}
            data-testid="uc-grant-period-filter"
            className="rounded-2xl border border-emerald-200 bg-white p-4 shadow-xs space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Calendar className="h-4 w-4 text-emerald-700 shrink-0" />
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-950">
                  Grant Period:{' '}
                  <span
                    data-testid="uc-filter-grant-period-display"
                    className="font-semibold text-emerald-700 tabular-nums normal-case"
                  >
                    {formatGrantPeriodLabel(
                      draftFromDate || effectivePeriodStart,
                      draftToDate || effectivePeriodEnd,
                      dateDisplayFormat
                    )}
                  </span>
                </span>
                {/* Inline Date Format Switcher right where the Grant Period range is displayed */}
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2 py-0.5 text-[11px] font-medium text-emerald-900">
                  <span className="text-emerald-800/80">Format:</span>
                  <select
                    aria-label="Grant Period Display Format"
                    data-testid="uc-date-format-select"
                    value={dateDisplayFormat}
                    onChange={(e) =>
                      handleChangeDateDisplayFormat(e.target.value as UcDateDisplayFormat)
                    }
                    className="bg-transparent font-semibold text-emerald-950 focus:outline-none cursor-pointer"
                  >
                    {UC_DATE_FORMAT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {isCustomPeriodActive && (
                <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900">
                  Filtered · {effectiveTotalRecords} matching record(s)
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 items-end">
              <div>
                <label
                  htmlFor="uc-grant-period-from"
                  className="block text-[11px] font-semibold uppercase tracking-wide text-emerald-900 mb-1"
                >
                  From Date (DD/MM/YYYY)
                </label>
                <DateInputDDMMYYYY
                  id="uc-grant-period-from"
                  aria-label="Grant Period From Date"
                  value={draftFromDate}
                  onChange={(iso) => {
                    setDraftFromDate(iso);
                    setFilterError(null);
                  }}
                  className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="uc-grant-period-to"
                  className="block text-[11px] font-semibold uppercase tracking-wide text-emerald-900 mb-1"
                >
                  To Date (DD/MM/YYYY)
                </label>
                <DateInputDDMMYYYY
                  id="uc-grant-period-to"
                  aria-label="Grant Period To Date"
                  value={draftToDate}
                  onChange={(iso) => {
                    setDraftToDate(iso);
                    setFilterError(null);
                  }}
                  className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs text-emerald-950 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="uc-ledger-search"
                  className="block text-[11px] font-semibold uppercase tracking-wide text-emerald-900 mb-1"
                >
                  Search Voucher / Head
                </label>
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
                  <input
                    id="uc-ledger-search"
                    type="text"
                    placeholder="Voucher, head, vendor..."
                    value={draftSearch}
                    onChange={(e) => setDraftSearch(e.target.value)}
                    className="w-full rounded-xl border border-emerald-200 bg-white pl-8 pr-3 py-2 text-xs text-emerald-950 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={loadingFilteredUc || !liveValidation.valid}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 hover:bg-emerald-800 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {loadingFilteredUc ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Filter className="h-3.5 w-3.5" />
                  )}
                  Apply Filter
                </button>
                <button
                  type="button"
                  disabled={loadingFilteredUc}
                  onClick={handleClearGrantPeriodFilter}
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0 hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Clear Filter
                </button>
              </div>
            </div>

            {(!liveValidation.valid || filterError) && (
              <div
                role="alert"
                data-testid="uc-period-validation-error"
                className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{filterError || liveValidation.error}</span>
              </div>
            )}
          </form>

          {loadingMeta && (
            <div className="flex items-center gap-2 text-xs text-emerald-700">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading saved reconciliation metadata from Firestore...
            </div>
          )}

          {/* Section 1: Category-wise Utilization Table */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-emerald-950">
              1. Category-Wise Utilization Preview (Summary Sheet)
            </h3>
            <div className="overflow-x-auto rounded-xl border border-emerald-100">
              <table className="w-full text-left text-xs">
                <thead className="bg-emerald-50 text-emerald-900 font-bold uppercase">
                  <tr>
                    <th className="px-3 py-2.5">Budget Category</th>
                    <th className="px-3 py-2.5 text-right">Sanctioned (₹)</th>
                    <th className="px-3 py-2.5 text-right">Actual Utilized (₹)</th>
                    <th className="px-3 py-2.5 text-right">Variance (₹)</th>
                    <th className="px-3 py-2.5 text-right">% Utilized</th>
                    <th className="px-3 py-2.5">Status / Comments</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-emerald-50">
                  {model.summaryRows.map((row) => {
                    const isTotal = row.key === 'TOTAL';
                    return (
                      <tr
                        key={row.key}
                        className={isTotal ? 'bg-emerald-50/75 font-bold text-emerald-950' : ''}
                      >
                        <td className="px-3 py-2">{row.label}</td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {typeof row.budget === 'number'
                            ? row.budget.toLocaleString('en-IN')
                            : row.budget}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {typeof row.actual === 'number'
                            ? row.actual.toLocaleString('en-IN')
                            : row.actual}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {typeof row.variance === 'number'
                            ? row.variance.toLocaleString('en-IN')
                            : row.variance}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {typeof row.pctUtilized === 'number' ? `${row.pctUtilized}%` : row.pctUtilized}
                        </td>
                        <td className="px-3 py-2 text-slate-700">{row.comment}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Filtered UC Records Table with Pagination */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-emerald-950">
                UC Transactions in Grant Period ({effectiveTotalRecords})
              </h3>
              {effectiveTotalPages > 1 && (
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    disabled={ucPage <= 1 || loadingFilteredUc}
                    onClick={() => handleChangeUcPage(ucPage - 1)}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Prev
                  </button>
                  <span className="px-1.5 tabular-nums text-slate-600">
                    Page {ucPage} / {effectiveTotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={ucPage >= effectiveTotalPages || loadingFilteredUc}
                    onClick={() => handleChangeUcPage(ucPage + 1)}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-40 cursor-pointer"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
            <div className="overflow-x-auto rounded-xl border border-emerald-100">
              <table className="w-full text-left text-xs">
                <thead className="bg-emerald-50/80 text-emerald-900 font-bold uppercase">
                  <tr>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Voucher</th>
                    <th className="px-3 py-2">Budget Head</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2 text-right">Amount (₹)</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-emerald-50">
                  {displayLedgerRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-4 text-center text-slate-500">
                        No UC records fall within Grant Period{' '}
                        <span className="font-semibold text-emerald-900 tabular-nums">
                          {formatGrantPeriodLabel(effectivePeriodStart, effectivePeriodEnd, dateDisplayFormat)}
                        </span>
                        .
                      </td>
                    </tr>
                  ) : (
                    displayLedgerRows.map((tx) => (
                      <tr key={tx.id} className="hover:bg-emerald-50/30">
                        <td className="px-3 py-2 tabular-nums whitespace-nowrap text-slate-700">
                          {formatIsoWithDisplayFormat(tx.transactionDate, dateDisplayFormat)}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-700">
                          {tx.voucherNumber || '—'}
                        </td>
                        <td className="px-3 py-2 font-medium text-emerald-950">
                          {tx.budgetHead || tx.category}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{tx.type}</td>
                        <td className="px-3 py-2 text-right tabular-nums font-semibold text-emerald-950">
                          {(Number(tx.amount) || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{tx.status}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Section 2: Editable Fund Reconciliation & Section 3: Finance Checks */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Editable Reconciliation */}
            <div className="rounded-2xl border border-emerald-100 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-emerald-100 pb-2">
                <h3 className="text-sm font-bold text-emerald-950">
                  2. Fund Reconciliation (Editable)
                </h3>
                <button
                  type="button"
                  onClick={handleAutoBalanceBank}
                  className="text-[11px] font-semibold text-emerald-700 hover:underline"
                >
                  Auto-Balance Cash at Bank
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div>
                  <label className="block text-slate-600 mb-0.5">Opening Balance (₹)</label>
                  <input
                    type="number"
                    value={reconciliation.openingBalance}
                    onChange={(e) => updateField('openingBalance', e.target.value)}
                    className="w-full rounded-lg border border-emerald-200 px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-0.5">Funds Received (₹)</label>
                  <input
                    type="number"
                    value={reconciliation.fundsReceived}
                    onChange={(e) => updateField('fundsReceived', e.target.value)}
                    className="w-full rounded-lg border border-emerald-200 px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-0.5">Interest Earned (₹)</label>
                  <input
                    type="number"
                    value={reconciliation.interestEarned}
                    onChange={(e) => updateField('interestEarned', e.target.value)}
                    className="w-full rounded-lg border border-emerald-200 px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div className="rounded-lg bg-emerald-50 px-2.5 py-1.5 flex flex-col justify-center">
                  <span className="text-[10px] font-semibold uppercase text-emerald-800">
                    Unutilized Fund (A)
                  </span>
                  <span className="text-sm font-bold tabular-nums text-emerald-950">
                    ₹{model.reconciliation.unutilizedFund.toLocaleString('en-IN')}
                  </span>
                </div>

                <div>
                  <label className="block text-slate-600 mb-0.5">Cash in Hand (₹)</label>
                  <input
                    type="number"
                    value={reconciliation.cashInHand}
                    onChange={(e) => updateField('cashInHand', e.target.value)}
                    className="w-full rounded-lg border border-emerald-200 px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-0.5">Cash at Bank (₹)</label>
                  <input
                    type="number"
                    value={reconciliation.cashAtBank}
                    onChange={(e) => updateField('cashAtBank', e.target.value)}
                    className="w-full rounded-lg border border-emerald-200 px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-0.5">Fixed Deposits / FD (₹)</label>
                  <input
                    type="number"
                    value={reconciliation.fixedDeposits}
                    onChange={(e) => updateField('fixedDeposits', e.target.value)}
                    className="w-full rounded-lg border border-emerald-200 px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-0.5">Advances (₹)</label>
                  <input
                    type="number"
                    value={reconciliation.advances}
                    onChange={(e) => updateField('advances', e.target.value)}
                    className="w-full rounded-lg border border-emerald-200 px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-0.5">Less: Others / Payables (₹)</label>
                  <input
                    type="number"
                    value={reconciliation.othersPayables}
                    onChange={(e) => updateField('othersPayables', e.target.value)}
                    className="w-full rounded-lg border border-emerald-200 px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5 flex flex-col justify-center">
                  <span className="text-[10px] font-semibold uppercase text-slate-600">
                    Closing Balance (B)
                  </span>
                  <span className="text-sm font-bold tabular-nums text-slate-900">
                    ₹{model.reconciliation.totalClosingBalance.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>

              <div
                className={`flex items-center justify-between rounded-xl px-3 py-2 text-xs font-semibold ${
                  model.reconciliation.isReconciled
                    ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                    : 'bg-amber-50 text-amber-900 border border-amber-200'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {model.reconciliation.isReconciled ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                  )}
                  Difference (A - B)
                </span>
                <span className="tabular-nums font-bold">
                  ₹{model.reconciliation.difference.toLocaleString('en-IN')}
                </span>
              </div>
            </div>

            {/* Section 3: Overall Checks for Finance */}
            <div className="rounded-2xl border border-emerald-100 bg-white p-4 space-y-3">
              <h3 className="text-sm font-bold text-emerald-950 border-b border-emerald-100 pb-2">
                3. Overall Checks for Finance
              </h3>
              <dl className="divide-y divide-emerald-50 text-xs">
                <div className="flex items-center justify-between py-2">
                  <dt className="text-slate-600">Overall Utilisation %</dt>
                  <dd className="font-bold tabular-nums text-emerald-950">
                    {model.financeChecks.overallUtilisationPct}%
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2 gap-3">
                  <dt className="text-slate-600">Next Tranche Eligibility</dt>
                  <dd className="font-semibold text-right text-emerald-900">
                    {model.financeChecks.nextTrancheEligibility}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <dt className="text-slate-600">Monthly Burn Rate</dt>
                  <dd className="font-bold tabular-nums text-emerald-950">
                    ₹{model.financeChecks.monthlyBurnRate.toLocaleString('en-IN')} / mo
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2">
                  <dt className="text-slate-600">Months Manageable with Unspent</dt>
                  <dd className="font-bold tabular-nums text-emerald-950">
                    {model.financeChecks.monthsManageableWithUnspent} months
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2 gap-3">
                  <dt className="text-slate-600">FDs to Adjust</dt>
                  <dd className="font-semibold text-right text-slate-800">
                    {model.financeChecks.fdsToAdjust}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2 gap-3">
                  <dt className="text-slate-600">Liabilities &gt; 50% of Unspent</dt>
                  <dd className="font-semibold text-right text-slate-800">
                    {model.financeChecks.liabilitiesOver50PctFlag}
                  </dd>
                </div>
              </dl>

              <div className="rounded-xl bg-emerald-50/60 border border-emerald-100 p-3 text-[11px] text-emerald-900">
                Workbook sheets included: <strong>Summary</strong>,{' '}
                <strong>Y1 Utilization</strong>, <strong>Y2 Utilization</strong>,{' '}
                <strong>Y3 Utilization</strong>, <strong>Y4 Utilization</strong>,{' '}
                <strong>Y5 Utilization</strong>. Years outside the grant duration display{' '}
                <code>&quot;-&quot;</code>.
              </div>
            </div>
          </div>

          {savedNotice && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-900"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              {savedNotice}
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-emerald-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              {t('common.close', 'Close')}
            </button>
            <button
              type="button"
              disabled={downloading}
              onClick={handleConfirmDownload}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-60 transition-colors"
            >
              {downloading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              {t('finance.confirmDownloadUc', 'Confirm & Download UC (.xlsx)')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

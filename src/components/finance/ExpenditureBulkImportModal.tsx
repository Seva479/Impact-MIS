import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Landmark,
  Loader2,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatDateDDMMYYYY } from '../../utils/dateFormat';
import {
  downloadExpenditureTemplate,
  parseExpenditureExcelBuffer,
  type ExpenditureTemplateContext,
  type ParsedExpenditureWorkbook,
} from '../../utils/expenditureBulkExcel';
import { UC_CATEGORIES } from '../../utils/ucExcelGenerator';

interface BulkExpenditureResponse {
  ok: boolean;
  grantsImportedCount?: number;
  importedCount: number;
  approvalsUpdatedCount?: number;
  skippedCount: number;
  totalAmount: number;
  errors: { sheetName?: string; rowNumber: number; message: string }[];
}

interface Props {
  open: boolean;
  context: ExpenditureTemplateContext;
  onClose: () => void;
  onImported: (summaryMessage: string) => void;
}

export const ExpenditureBulkImportModal: React.FC<Props> = ({
  open,
  context,
  onClose,
  onImported,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedExpenditureWorkbook | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<BulkExpenditureResponse | null>(null);

  if (!open) return null;

  const totalPreviewAmount =
    parsed?.rows.reduce((sum, r) => sum + (Number.isFinite(r.amount) ? r.amount : 0), 0) ?? 0;
  const totalGrantAmount =
    parsed?.grantRows.reduce(
      (sum, g) => sum + (Number.isFinite(g.sanctionedAmount) ? g.sanctionedAmount : 0),
      0
    ) ?? 0;
  const totalValidItems =
    (parsed?.grantRows.length ?? 0) +
    (parsed?.rows.length ?? 0) +
    (parsed?.approvalUpdates.length ?? 0);

  async function handleFileSelect(file: File | null) {
    if (!file) return;
    setParseError(null);
    setResult(null);
    setFileName(file.name);
    try {
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      if (!['xlsx', 'xls', 'csv'].includes(ext)) {
        throw new Error('Please upload a valid .xlsx, .xls, or .csv Excel sheet.');
      }
      const buf = await file.arrayBuffer();
      const out = parseExpenditureExcelBuffer(buf);
      if (
        out.grantRows.length === 0 &&
        out.rows.length === 0 &&
        out.approvalUpdates.length === 0 &&
        out.errors.length === 0
      ) {
        setParsed(null);
        setParseError(
          'No Grant Master Config, Finance Entry, or Ledger Approval rows detected. Please download the 3-in-1 template above and fill your data.'
        );
        return;
      }
      setParsed(out);
    } catch (err) {
      setParsed(null);
      setParseError(
        err instanceof Error
          ? err.message
          : 'Unable to read this file. Please upload a valid .xlsx, .xls, or .csv file.'
      );
    }
  }

  async function handleConfirmImport() {
    if (!parsed || totalValidItems === 0) return;
    setImporting(true);
    setParseError(null);
    try {
      const res = await apiFetch<BulkExpenditureResponse>('/api/finance/expenditures/bulk-import', {
        method: 'POST',
        body: JSON.stringify({
          grantRows: parsed.grantRows,
          rows: parsed.rows,
          approvalUpdates: parsed.approvalUpdates,
        }),
      });
      setResult(res);
      const parts: string[] = [];
      if ((res.grantsImportedCount ?? 0) > 0) {
        parts.push(`${res.grantsImportedCount} grant(s)`);
      }
      if (res.importedCount > 0) {
        parts.push(
          `${res.importedCount} finance entry/entries (₹${res.totalAmount.toLocaleString('en-IN')})`
        );
      }
      if ((res.approvalsUpdatedCount ?? 0) > 0) {
        parts.push(`${res.approvalsUpdatedCount} ledger approval update(s)`);
      }
      const msg =
        parts.length > 0
          ? `Successfully imported ${parts.join(', ')}.`
          : 'No new rows were imported. Please check the row validation details.';
      onImported(msg);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Bulk finance upload failed.');
    } finally {
      setImporting(false);
    }
  }

  function handleResetAndClose() {
    setFileName('');
    setParsed(null);
    setParseError(null);
    setResult(null);
    onClose();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="expenditure-bulk-upload-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/55 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border border-emerald-200 bg-white shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-emerald-100 bg-emerald-950 px-6 py-4 text-white">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 id="expenditure-bulk-upload-title" className="text-base font-bold text-white">
                Unified Finance Excel Upload — Grant Master, Entries &amp; Ledger Approvals
              </h2>
              <p className="text-xs text-emerald-200/85 mt-0.5">
                One structured Excel workbook covers all 3 tabs: Grant Master Config, Finance Entries (Income / Grant / Expenditure + UC Heads), and Ledger &amp; Approvals.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close expenditure bulk upload modal"
            onClick={handleResetAndClose}
            className="rounded-lg p-1.5 text-emerald-200 hover:bg-emerald-900 hover:text-white transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Step 1: Download Template */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
            <div className="text-xs text-emerald-950 space-y-1">
              <div className="font-bold">
                Step 1: Download Unified 3-in-1 Finance Excel Template (.xlsx)
              </div>
              <div className="text-emerald-800/85">
                Includes 4 organized sheets: <strong>1_Grant_Master_Config</strong> (Grants),{' '}
                <strong>2_Finance_Entries_Ledger</strong> (Expenditure / Grant / Income + UC Heads),{' '}
                <strong>3_Ledger_Approvals_Update</strong> (Batch Approval Status), and{' '}
                <strong>4_Reference_Lists</strong>.
              </div>
            </div>
            <button
              type="button"
              onClick={() => downloadExpenditureTemplate(context)}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-700 bg-white px-3.5 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-700 hover:text-white transition-colors shrink-0 cursor-pointer"
            >
              <Download className="h-4 w-4" />
              Download 3-in-1 Template (.xlsx)
            </button>
          </div>

          {/* Step 2: Upload File */}
          <div>
            <div className="text-xs font-bold text-emerald-950 mb-2">
              Step 2: Upload Filled Finance Excel Workbook (.xlsx, .xls, or .csv)
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                void handleFileSelect(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0] ?? null;
                void handleFileSelect(file);
              }}
              className="w-full flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-emerald-300 bg-emerald-50/30 px-6 py-6 text-center hover:border-emerald-500 hover:bg-emerald-50/70 transition-colors cursor-pointer"
            >
              <Upload className="h-7 w-7 text-emerald-700" />
              <div className="text-sm font-semibold text-emerald-950">
                {fileName ? `Selected: ${fileName}` : 'Click to choose Excel / CSV file or drag & drop here'}
              </div>
              <div className="text-xs text-slate-500">
                Automatically detects Grant Master Config, Finance Entries (Expenditure / Grant / Income), and Ledger Approval Updates
              </div>
            </button>
          </div>

          {parseError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{parseError}</span>
            </div>
          )}

          {/* Parsed Preview across all 3 sections */}
          {parsed && !result && (
            <div className="space-y-4 rounded-xl border border-emerald-200 bg-white p-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="rounded-lg border border-emerald-100 bg-emerald-50/50 p-3">
                  <div className="flex items-center gap-1.5 font-semibold text-emerald-900">
                    <Landmark className="h-3.5 w-3.5 text-emerald-700" />
                    1. Grant Master Config
                  </div>
                  <div className="mt-1 text-base font-bold tabular-nums text-emerald-950">
                    {parsed.grantRows.length} Grant{parsed.grantRows.length === 1 ? '' : 's'}
                  </div>
                  <div className="text-[11px] text-slate-600 tabular-nums">
                    Sanctioned: ₹{totalGrantAmount.toLocaleString('en-IN')}
                  </div>
                </div>
                <div className="rounded-lg border border-emerald-100 bg-emerald-50/50 p-3">
                  <div className="flex items-center gap-1.5 font-semibold text-emerald-900">
                    <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-700" />
                    2. Finance Entries
                  </div>
                  <div className="mt-1 text-base font-bold tabular-nums text-emerald-950">
                    {parsed.rows.length} Entry Row{parsed.rows.length === 1 ? '' : 's'}
                  </div>
                  <div className="text-[11px] text-slate-600 tabular-nums">
                    Total: ₹{totalPreviewAmount.toLocaleString('en-IN')}
                  </div>
                </div>
                <div className="rounded-lg border border-emerald-100 bg-emerald-50/50 p-3">
                  <div className="flex items-center gap-1.5 font-semibold text-emerald-900">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
                    3. Ledger Approvals
                  </div>
                  <div className="mt-1 text-base font-bold tabular-nums text-emerald-950">
                    {parsed.approvalUpdates.length} Status Update
                    {parsed.approvalUpdates.length === 1 ? '' : 's'}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    Batch workflow transitions
                  </div>
                </div>
              </div>

              {/* Section 1 Preview: Grant Master Config */}
              {parsed.grantRows.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-emerald-950">
                    Sheet 1 Preview — Grant Master Config ({parsed.grantRows.length})
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-emerald-100 max-h-40">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-emerald-50 text-emerald-900 font-semibold sticky top-0">
                        <tr>
                          <th className="px-2.5 py-2">Grant Name &amp; Donor</th>
                          <th className="px-2.5 py-2">Project</th>
                          <th className="px-2.5 py-2">Budget Head</th>
                          <th className="px-2.5 py-2">Period</th>
                          <th className="px-2.5 py-2 text-right">Sanctioned (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-emerald-50">
                        {parsed.grantRows.slice(0, 8).map((g) => (
                          <tr key={g.rowNumber} className="hover:bg-emerald-50/30">
                            <td className="px-2.5 py-1.5">
                              <div className="font-semibold text-emerald-950">{g.name}</div>
                              <div className="text-[11px] text-slate-500">
                                {g.donorName} · {g.fundType}
                              </div>
                            </td>
                            <td className="px-2.5 py-1.5 text-slate-700">{g.projectCodeOrName}</td>
                            <td className="px-2.5 py-1.5 text-slate-700">{g.budgetHead}</td>
                            <td className="px-2.5 py-1.5 whitespace-nowrap tabular-nums text-slate-600">
                              {formatDateDDMMYYYY(g.periodStart)} – {formatDateDDMMYYYY(g.periodEnd)}
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-semibold tabular-nums text-emerald-900">
                              ₹{g.sanctionedAmount.toLocaleString('en-IN')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Section 2 Preview: Finance Entries */}
              {parsed.rows.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-emerald-950">
                    Sheet 2 Preview — Finance Entries ({parsed.rows.length})
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-emerald-100 max-h-48">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-emerald-50 text-emerald-900 font-semibold sticky top-0">
                        <tr>
                          <th className="px-2.5 py-2">Row</th>
                          <th className="px-2.5 py-2">Type</th>
                          <th className="px-2.5 py-2">Date</th>
                          <th className="px-2.5 py-2">Project / Grant</th>
                          <th className="px-2.5 py-2">UC Head &amp; Budget Head</th>
                          <th className="px-2.5 py-2">Voucher / Status</th>
                          <th className="px-2.5 py-2 text-right">Amount (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-emerald-50">
                        {parsed.rows.slice(0, 10).map((row) => {
                          const ucDef = UC_CATEGORIES.find((c) => c.key === row.ucCategory);
                          const typeLabel =
                            row.entryType === 'FUND_GRANT'
                              ? 'GRANT'
                              : row.entryType === 'INCOME'
                              ? 'INCOME'
                              : 'EXPENDITURE';
                          return (
                            <tr key={row.rowNumber} className="hover:bg-emerald-50/30">
                              <td className="px-2.5 py-1.5 font-mono text-slate-400">{row.rowNumber}</td>
                              <td className="px-2.5 py-1.5">
                                <span
                                  className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                    row.entryType === 'INCOME'
                                      ? 'bg-sky-100 text-sky-800'
                                      : row.entryType === 'FUND_GRANT'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-amber-100 text-amber-900'
                                  }`}
                                >
                                  {typeLabel}
                                </span>
                              </td>
                              <td className="px-2.5 py-1.5 whitespace-nowrap tabular-nums">
                                {formatDateDDMMYYYY(row.transactionDate)}
                              </td>
                              <td className="px-2.5 py-1.5">
                                <div className="font-semibold text-emerald-950 truncate max-w-[150px]">
                                  {row.projectCodeOrName || 'Auto from Grant'}
                                </div>
                                {row.grantName && (
                                  <div className="text-[11px] text-slate-500 truncate max-w-[150px]">
                                    {row.grantName}
                                  </div>
                                )}
                              </td>
                              <td className="px-2.5 py-1.5 text-slate-700">
                                <div className="font-medium text-emerald-950">
                                  {row.budgetHead || 'From Grant'}
                                </div>
                                <div className="text-[11px] text-emerald-700">
                                  {ucDef ? ucDef.label : row.ucCategory}
                                </div>
                              </td>
                              <td className="px-2.5 py-1.5">
                                <div className="font-mono text-slate-700">{row.voucherNumber || '—'}</div>
                                <div className="text-[10px] font-semibold text-slate-500">
                                  {row.status}
                                </div>
                              </td>
                              <td className="px-2.5 py-1.5 text-right font-semibold tabular-nums text-emerald-900">
                                ₹{row.amount.toLocaleString('en-IN')}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Section 3 Preview: Ledger Approvals Updates */}
              {parsed.approvalUpdates.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-emerald-950">
                    Sheet 3 Preview — Ledger &amp; Approvals Status Updates ({parsed.approvalUpdates.length})
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-emerald-100 max-h-36">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-emerald-50 text-emerald-900 font-semibold sticky top-0">
                        <tr>
                          <th className="px-2.5 py-2">Voucher No</th>
                          <th className="px-2.5 py-2">New Status</th>
                          <th className="px-2.5 py-2">Approver Email</th>
                          <th className="px-2.5 py-2">Remarks</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-emerald-50">
                        {parsed.approvalUpdates.slice(0, 8).map((u) => (
                          <tr key={u.rowNumber} className="hover:bg-emerald-50/30">
                            <td className="px-2.5 py-1.5 font-mono font-semibold text-emerald-950">
                              {u.voucherNumber}
                            </td>
                            <td className="px-2.5 py-1.5 font-bold text-emerald-800">{u.status}</td>
                            <td className="px-2.5 py-1.5 text-slate-600">{u.approverEmail || 'Current User'}</td>
                            <td className="px-2.5 py-1.5 text-slate-600 truncate max-w-[220px]">
                              {u.remarks || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {parsed.errors.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                  <div className="font-bold">
                    {parsed.errors.length} row(s) skipped due to format/validation issues:
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 max-h-28 overflow-y-auto">
                    {parsed.errors.slice(0, 15).map((e, i) => (
                      <li key={i}>
                        {e.sheetName ? `[${e.sheetName} · Row ${e.rowNumber}]` : `[Row ${e.rowNumber}]`}{' '}
                        {e.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Final Import Result */}
          {result && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                <CheckCircle2 className="h-5 w-5 text-emerald-700" />
                Unified Finance Excel Upload Completed
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-emerald-950">
                <div className="rounded-lg bg-white p-3 border border-emerald-100">
                  <div className="text-lg font-bold tabular-nums text-emerald-800">
                    {result.grantsImportedCount ?? 0}
                  </div>
                  <div className="text-slate-500">Grants Configured</div>
                </div>
                <div className="rounded-lg bg-white p-3 border border-emerald-100">
                  <div className="text-lg font-bold tabular-nums text-emerald-800">
                    {result.importedCount}
                  </div>
                  <div className="text-slate-500">Finance Entries Added</div>
                </div>
                <div className="rounded-lg bg-white p-3 border border-emerald-100">
                  <div className="text-lg font-bold tabular-nums text-emerald-950">
                    {result.approvalsUpdatedCount ?? 0}
                  </div>
                  <div className="text-slate-500">Approvals Updated</div>
                </div>
                <div className="rounded-lg bg-white p-3 border border-emerald-100">
                  <div className="text-lg font-bold tabular-nums text-amber-700">
                    {result.skippedCount}
                  </div>
                  <div className="text-slate-500">Rows Skipped</div>
                </div>
              </div>
              {result.errors.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                  <div className="font-bold mb-1">
                    {result.errors.length} row(s) could not be matched or saved:
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 max-h-28 overflow-y-auto">
                    {result.errors.slice(0, 15).map((e, i) => (
                      <li key={i}>
                        {e.sheetName ? `[${e.sheetName} · Row ${e.rowNumber}]` : `[Row ${e.rowNumber}]`}{' '}
                        {e.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-emerald-100 bg-slate-50 px-6 py-3.5">
          <button
            type="button"
            onClick={handleResetAndClose}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            {result ? 'Done' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="button"
              disabled={importing || !parsed || totalValidItems === 0}
              onClick={() => void handleConfirmImport()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {importing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Uploading...
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4" />
                  Import {totalValidItems > 0 ? `${totalValidItems} Item(s)` : 'Finance Data'}
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

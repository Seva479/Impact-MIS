import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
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
  importedCount: number;
  skippedCount: number;
  totalAmount: number;
  errors: { rowNumber: number; message: string }[];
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
      if (out.rows.length === 0 && out.errors.length === 0) {
        setParsed(null);
        setParseError(
          'No expenditure rows detected in this file. Please download the template above and add your vouchers.'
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
    if (!parsed || parsed.rows.length === 0) return;
    setImporting(true);
    setParseError(null);
    try {
      const res = await apiFetch<BulkExpenditureResponse>('/api/finance/expenditures/bulk-import', {
        method: 'POST',
        body: JSON.stringify({ rows: parsed.rows }),
      });
      setResult(res);
      const msg =
        res.importedCount > 0
          ? `Successfully imported ${res.importedCount} expenditure voucher(s) totalling ₹${res.totalAmount.toLocaleString('en-IN')}.`
          : 'No new expenditure rows were imported. Please check the row validation details.';
      onImported(msg);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Bulk expenditure upload failed.');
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
      <div className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl border border-emerald-200 bg-white shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-emerald-100 bg-emerald-950 px-6 py-4 text-white">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 id="expenditure-bulk-upload-title" className="text-base font-bold text-white">
                Finance Entry (Income, Grant &amp; Expenditure) — Bulk Excel Upload
              </h2>
              <p className="text-xs text-emerald-200/85 mt-0.5">
                Download the ready-to-fill Finance Excel Template (.xlsx) with Entry Types &amp; UC Budget Heads and upload multiple entries at once.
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
            <div className="text-xs text-emerald-950">
              <div className="font-bold">Step 1: Download Finance Entry Excel Template (.xlsx)</div>
              <div className="text-emerald-800/80 mt-0.5">
                Includes Entry Type (EXPENDITURE/GRANT/INCOME), UC Budget Head Category, DD/MM/YYYY date sample, and Reference_Lists with your active Projects, Grants, and UC Heads.
              </div>
            </div>
            <button
              type="button"
              onClick={() => downloadExpenditureTemplate(context)}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-700 bg-white px-3.5 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-700 hover:text-white transition-colors shrink-0 cursor-pointer"
            >
              <Download className="h-4 w-4" />
              Download Template (.xlsx)
            </button>
          </div>

          {/* Step 2: Upload File */}
          <div>
            <div className="text-xs font-bold text-emerald-950 mb-2">
              Step 2: Upload Filled Expenditure Sheet (.xlsx, .xls, or .csv)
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
              className="w-full flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-emerald-300 bg-emerald-50/30 px-6 py-7 text-center hover:border-emerald-500 hover:bg-emerald-50/70 transition-colors cursor-pointer"
            >
              <Upload className="h-7 w-7 text-emerald-700" />
              <div className="text-sm font-semibold text-emerald-950">
                {fileName ? `Selected: ${fileName}` : 'Click to choose Excel / CSV file or drag & drop here'}
              </div>
              <div className="text-xs text-slate-500">
                Supports .xlsx, .xls, and .csv up to 1,000 vouchers per upload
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

          {/* Parsed Preview */}
          {parsed && !result && (
            <div className="space-y-3 rounded-xl border border-emerald-200 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold uppercase tracking-wide text-emerald-900">
                  Preview — {parsed.rows.length} Valid Voucher Row{parsed.rows.length === 1 ? '' : 's'}
                </div>
                <div className="text-xs font-bold tabular-nums text-emerald-800">
                  Total Amount: ₹{totalPreviewAmount.toLocaleString('en-IN')}
                </div>
              </div>

              {parsed.rows.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-emerald-100 max-h-52">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-emerald-50 text-emerald-900 font-semibold sticky top-0">
                      <tr>
                        <th className="px-2.5 py-2">Row</th>
                        <th className="px-2.5 py-2">Type</th>
                        <th className="px-2.5 py-2">Date</th>
                        <th className="px-2.5 py-2">Project / Grant</th>
                        <th className="px-2.5 py-2">UC Head &amp; Budget Head</th>
                        <th className="px-2.5 py-2">Voucher</th>
                        <th className="px-2.5 py-2 text-right">Amount (₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-emerald-50">
                      {parsed.rows.slice(0, 12).map((row) => {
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
                              <div className="font-medium text-emerald-950">{row.budgetHead || 'From Grant'}</div>
                              <div className="text-[11px] text-emerald-700">
                                {ucDef ? ucDef.label : row.ucCategory}
                              </div>
                            </td>
                            <td className="px-2.5 py-1.5 font-mono text-slate-600">
                              {row.voucherNumber || '—'}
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
              )}

              {parsed.rows.length > 12 && (
                <div className="text-[11px] text-slate-500">
                  Showing first 12 of {parsed.rows.length} valid rows...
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
                        [Row {e.rowNumber}] {e.message}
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
                Expenditure Upload Completed
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-emerald-950">
                <div className="rounded-lg bg-white p-3 border border-emerald-100">
                  <div className="text-lg font-bold tabular-nums text-emerald-800">
                    {result.importedCount}
                  </div>
                  <div className="text-slate-500">Vouchers Imported</div>
                </div>
                <div className="rounded-lg bg-white p-3 border border-emerald-100">
                  <div className="text-lg font-bold tabular-nums text-emerald-950">
                    ₹{result.totalAmount.toLocaleString('en-IN')}
                  </div>
                  <div className="text-slate-500">Total Expenditure Added</div>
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
                        [Row {e.rowNumber}] {e.message}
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
              disabled={importing || !parsed || parsed.rows.length === 0}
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
                  Import {parsed && parsed.rows.length > 0 ? `${parsed.rows.length} Vouchers` : 'Vouchers'}
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

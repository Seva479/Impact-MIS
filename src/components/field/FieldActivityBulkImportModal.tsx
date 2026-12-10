import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileSpreadsheet,
  Loader2,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatDateDDMMYYYY } from '../../utils/dateFormat';
import type { FieldActivitySchemaPayload } from '../../utils/dynamicEngine';
import {
  autoMapFieldActivityColumns,
  downloadFieldActivityErrorReport,
  downloadFieldActivityTemplate,
  FIELD_ACTIVITY_SYSTEM_FIELDS,
  parseFieldActivityExcelBuffer,
  validateFieldActivityRows,
  type ErrorReportRowInput,
  type FieldActivityFieldKey,
  type ParsedRawExcelSheet,
} from '../../utils/fieldActivityBulkExcel';

interface ServerBulkImportResponse {
  ok: boolean;
  totalUploaded: number;
  importedCount: number;
  failedCount: number;
  duplicateCount: number;
  importedIds: string[];
  failedRows: ErrorReportRowInput[];
  duplicateRows: ErrorReportRowInput[];
}

interface FinalUploadSummary {
  totalUploaded: number;
  importedCount: number;
  failedCount: number;
  duplicateCount: number;
  reportRows: ErrorReportRowInput[];
}

interface Props {
  open: boolean;
  isOnline: boolean;
  schema: FieldActivitySchemaPayload | null;
  existingKeys: { targetId: string; villageId: string | null; activityDate: string }[];
  onClose: () => void;
  onImported: (summaryMessage: string) => void;
}

export const FieldActivityBulkImportModal: React.FC<Props> = ({
  open,
  isOnline,
  schema,
  existingKeys,
  onClose,
  onImported,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedRawExcelSheet | null>(null);
  const [columnMap, setColumnMap] = useState<Record<FieldActivityFieldKey, string>>(
    () => autoMapFieldActivityColumns([])
  );
  const [showMapping, setShowMapping] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [summary, setSummary] = useState<FinalUploadSummary | null>(null);

  const validation = useMemo(() => {
    if (!parsed || !schema) return null;
    return validateFieldActivityRows({
      parsed,
      columnMap,
      schema,
      existingKeys,
    });
  }, [parsed, columnMap, schema, existingKeys]);

  if (!open) return null;

  async function handleFileSelect(file: File | null) {
    if (!file) return;
    setParseError(null);
    setSummary(null);
    setFileName(file.name);

    try {
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      if (!['xlsx', 'xls', 'csv'].includes(ext)) {
        throw new Error('Unsupported file format. Please upload an Excel file (.xlsx or .xls).');
      }
      const buffer = await file.arrayBuffer();
      const rawSheet = parseFieldActivityExcelBuffer(buffer);
      const autoMapped = autoMapFieldActivityColumns(rawSheet.headers);
      setParsed(rawSheet);
      setColumnMap(autoMapped);
      // Automatically expand column mapping if any required column wasn't auto-matched
      const missingReqMap = FIELD_ACTIVITY_SYSTEM_FIELDS.some(
        (f) => f.required && !autoMapped[f.key]
      );
      setShowMapping(missingReqMap);
    } catch (err) {
      setParsed(null);
      setParseError(
        err instanceof Error
          ? err.message
          : 'Unable to read Excel file. Please upload a valid .xlsx or .xls workbook.'
      );
    }
  }

  async function handleImportData() {
    if (!parsed || !validation || validation.validRows.length === 0) return;
    if (!isOnline) {
      setParseError('Internet connection is required to bulk import Excel records to the server.');
      return;
    }

    setImporting(true);
    setParseError(null);

    try {
      const res = await apiFetch<ServerBulkImportResponse>('/api/daily-activities/bulk-import', {
        method: 'POST',
        body: JSON.stringify({
          rows: validation.validRows.map((r) => ({
            rowNumber: r.rowNumber,
            entryMode: r.entryMode,
            targetId: r.targetId,
            targetTitle: r.targetTitle,
            projectId: r.projectId,
            activityId: r.activityId,
            geoLevel: r.geoLevel,
            districtId: r.districtId,
            talukaId: r.talukaId,
            villageId: r.villageId,
            villageName: r.villageName,
            activityDate: r.activityDate,
            achievedQty: r.achievedQty,
            beneficiariesCount: r.beneficiariesCount,
            remarks: r.remarks,
            gpsLat: r.gpsLat,
            gpsLng: r.gpsLng,
            rawData: r.rawData,
          })),
        }),
      });

      const clientFailedReport: ErrorReportRowInput[] = validation.errorRows.map((r) => ({
        rowNumber: r.rowNumber,
        status: 'FAILED',
        reason: r.reasons.join('; '),
        rawData: r.rawData,
      }));
      const clientDuplicateReport: ErrorReportRowInput[] = validation.duplicateRows.map((r) => ({
        rowNumber: r.rowNumber,
        status: 'DUPLICATE',
        reason: r.reasons.join('; '),
        rawData: r.rawData,
      }));

      const allReportRows = [
        ...clientFailedReport,
        ...(res.failedRows ?? []),
        ...clientDuplicateReport,
        ...(res.duplicateRows ?? []),
      ].sort((a, b) => a.rowNumber - b.rowNumber);

      const finalSummary: FinalUploadSummary = {
        totalUploaded: validation.allRows.length,
        importedCount: res.importedCount,
        failedCount: clientFailedReport.length + (res.failedCount ?? 0),
        duplicateCount: clientDuplicateReport.length + (res.duplicateCount ?? 0),
        reportRows: allReportRows,
      };

      setSummary(finalSummary);

      if (res.importedCount > 0) {
        window.dispatchEvent(new Event('impactmis:flush-cloud-backup'));
        window.dispatchEvent(new Event('impactmis:submissions-updated'));
      }

      const msg =
        finalSummary.importedCount > 0
          ? `Successfully imported ${finalSummary.importedCount} field activity record(s) from Excel (${finalSummary.duplicateCount} duplicate, ${finalSummary.failedCount} failed).`
          : `No new field activity records were imported (${finalSummary.duplicateCount} duplicate, ${finalSummary.failedCount} failed).`;
      onImported(msg);
    } catch (err) {
      setParseError(
        err instanceof Error ? err.message : 'Failed to import field activity records.'
      );
    } finally {
      setImporting(false);
    }
  }

  function handleResetForNewUpload() {
    setFileName('');
    setParsed(null);
    setParseError(null);
    setSummary(null);
    setShowMapping(false);
  }

  function handleClose() {
    handleResetForNewUpload();
    onClose();
  }

  const preImportIssues: ErrorReportRowInput[] = validation
    ? [
        ...validation.errorRows.map((r) => ({
          rowNumber: r.rowNumber,
          status: 'FAILED' as const,
          reason: r.reasons.join('; '),
          rawData: r.rawData,
        })),
        ...validation.duplicateRows.map((r) => ({
          rowNumber: r.rowNumber,
          status: 'DUPLICATE' as const,
          reason: r.reasons.join('; '),
          rawData: r.rawData,
        })),
      ].sort((a, b) => a.rowNumber - b.rowNumber)
    : [];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="field-activity-bulk-upload-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/60 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-4xl max-h-[92vh] flex flex-col rounded-2xl border border-emerald-200 bg-white shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-emerald-100 bg-emerald-950 px-6 py-4 text-white">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="field-activity-bulk-upload-title"
                className="text-base font-bold text-white"
              >
                Field Activity — Excel Bulk Data Upload
              </h2>
              <p className="text-xs text-emerald-200/85 mt-0.5">
                Download the formatted Excel template, upload multiple field records (.xlsx / .xls),
                preview validation results, and import cleanly into MIS dashboards &amp; reports.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close Excel bulk upload modal"
            onClick={handleClose}
            className="rounded-lg p-1.5 text-emerald-200 hover:bg-emerald-900 hover:text-white transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {!summary ? (
            <>
              {/* Step 1: Download Excel Template */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                <div className="text-xs text-emerald-950">
                  <div className="font-bold">Step 1: Download Excel Template (.xlsx)</div>
                  <div className="text-emerald-800/80 mt-0.5">
                    Includes all required columns, 2 sample field entries, and a Reference_Lists tab
                    with your assigned Indicators, Projects, Activities, and Villages.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => downloadFieldActivityTemplate(schema)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-700 bg-white px-4 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-700 hover:text-white transition-colors shrink-0 cursor-pointer"
                >
                  <Download className="h-4 w-4" />
                  Download Excel Template
                </button>
              </div>

              {/* Step 2: Upload Excel File */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-emerald-950">
                    Step 2: Upload Filled Excel File (.xlsx or .xls)
                  </span>
                  {parsed && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 underline cursor-pointer"
                    >
                      Choose a different file
                    </button>
                  )}
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  aria-label="Upload Excel file"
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
                    {fileName
                      ? `Loaded: ${fileName} (${parsed?.rows.length ?? 0} rows)`
                      : 'Click to Upload Excel File (.xlsx, .xls) or drag & drop here'}
                  </div>
                  <div className="text-xs text-slate-500">
                    Columns are auto-mapped and validated row by row before importing (up to 1,000 rows)
                  </div>
                </button>
              </div>

              {parseError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-medium text-red-700"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{parseError}</span>
                </div>
              )}

              {/* Step 3: Column Mapping, Validation & Preview */}
              {parsed && validation && (
                <div className="space-y-4">
                  {/* Validation KPI Strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                      <div className="text-lg font-bold tabular-nums text-slate-900">
                        {validation.allRows.length}
                      </div>
                      <div className="text-[11px] font-semibold text-slate-600">
                        Total Records Uploaded
                      </div>
                    </div>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                      <div className="text-lg font-bold tabular-nums text-emerald-800">
                        {validation.validRows.length}
                      </div>
                      <div className="text-[11px] font-semibold text-emerald-900">
                        Valid Ready to Import
                      </div>
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                      <div className="text-lg font-bold tabular-nums text-amber-800">
                        {validation.duplicateRows.length}
                      </div>
                      <div className="text-[11px] font-semibold text-amber-900">
                        Duplicate Records
                      </div>
                    </div>
                    <div className="rounded-xl border border-red-200 bg-red-50/70 p-3">
                      <div className="text-lg font-bold tabular-nums text-red-700">
                        {validation.errorRows.length}
                      </div>
                      <div className="text-[11px] font-semibold text-red-800">
                        Invalid / Error Rows
                      </div>
                    </div>
                  </div>

                  {/* Auto Column Mapping Toggle */}
                  <div className="rounded-xl border border-emerald-100 bg-white">
                    <button
                      type="button"
                      onClick={() => setShowMapping((prev) => !prev)}
                      className="w-full flex items-center justify-between gap-2 px-4 py-3 text-xs font-bold text-emerald-950 hover:bg-emerald-50/50 transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <SlidersHorizontal className="h-4 w-4 text-emerald-700" />
                        Auto Column Mapping ({Object.values(columnMap).filter(Boolean).length} of{' '}
                        {FIELD_ACTIVITY_SYSTEM_FIELDS.length} matched) — Click to review or adjust
                      </span>
                      {showMapping ? (
                        <ChevronUp className="h-4 w-4 text-slate-500" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-slate-500" />
                      )}
                    </button>

                    {showMapping && (
                      <div className="border-t border-emerald-100 p-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {FIELD_ACTIVITY_SYSTEM_FIELDS.map((field) => (
                          <div
                            key={field.key}
                            className="flex items-center justify-between gap-2 rounded-lg border border-emerald-100 bg-emerald-50/25 px-3 py-2"
                          >
                            <label
                              htmlFor={`map-${field.key}`}
                              className="text-xs font-semibold text-emerald-950 truncate"
                            >
                              {field.label}
                              {field.required && <span className="text-red-600 ml-0.5">*</span>}
                            </label>
                            <select
                              id={`map-${field.key}`}
                              value={columnMap[field.key] ?? ''}
                              onChange={(e) =>
                                setColumnMap((prev) => ({ ...prev, [field.key]: e.target.value }))
                              }
                              className="w-48 rounded-lg border border-emerald-200 bg-white px-2 py-1 text-xs text-slate-800"
                            >
                              <option value="">— Not Mapped —</option>
                              {parsed.headers.map((h) => (
                                <option key={h} value={h}>
                                  {h}
                                </option>
                              ))}
                            </select>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Preview Table */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wide text-emerald-950">
                        Data Preview (Showing {Math.min(25, validation.allRows.length)} of{' '}
                        {validation.allRows.length} rows)
                      </h3>
                      {preImportIssues.length > 0 && (
                        <button
                          type="button"
                          onClick={() => downloadFieldActivityErrorReport(preImportIssues)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download Error Report (.xlsx)
                        </button>
                      )}
                    </div>

                    <div className="overflow-x-auto rounded-xl border border-emerald-100 max-h-64">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-emerald-50 text-emerald-900 font-semibold sticky top-0">
                          <tr>
                            <th className="px-2.5 py-2">Row</th>
                            <th className="px-2.5 py-2">Status</th>
                            <th className="px-2.5 py-2">Indicator / Target</th>
                            <th className="px-2.5 py-2">Village</th>
                            <th className="px-2.5 py-2">Date</th>
                            <th className="px-2.5 py-2 text-right">Achieved</th>
                            <th className="px-2.5 py-2 text-right">Beneficiaries</th>
                            <th className="px-2.5 py-2">Validation Notes</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-emerald-50">
                          {validation.allRows.slice(0, 25).map((row) => (
                            <tr
                              key={row.rowNumber}
                              className={
                                row.status === 'ERROR'
                                  ? 'bg-red-50/60'
                                  : row.status === 'DUPLICATE'
                                    ? 'bg-amber-50/60'
                                    : 'hover:bg-emerald-50/30'
                              }
                            >
                              <td className="px-2.5 py-2 font-mono text-slate-500">
                                {row.rowNumber}
                              </td>
                              <td className="px-2.5 py-2 whitespace-nowrap">
                                {row.status === 'VALID' ? (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                                    <CheckCircle2 className="h-3 w-3" />
                                    Valid
                                  </span>
                                ) : row.status === 'DUPLICATE' ? (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                                    <Copy className="h-3 w-3" />
                                    Duplicate
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700">
                                    <AlertTriangle className="h-3 w-3" />
                                    Error
                                  </span>
                                )}
                              </td>
                              <td className="px-2.5 py-2 max-w-[180px] truncate font-medium text-emerald-950">
                                {row.targetTitle || '—'}
                              </td>
                              <td className="px-2.5 py-2 whitespace-nowrap text-slate-700">
                                {row.villageName || row.talukaName || row.districtName || '—'}
                              </td>
                              <td className="px-2.5 py-2 whitespace-nowrap tabular-nums text-slate-700">
                                {row.activityDate ? formatDateDDMMYYYY(row.activityDate) : '—'}
                              </td>
                              <td className="px-2.5 py-2 text-right tabular-nums font-semibold text-emerald-900">
                                {row.achievedQty}
                              </td>
                              <td className="px-2.5 py-2 text-right tabular-nums text-slate-700">
                                {row.beneficiariesCount.toLocaleString('en-IN')}
                              </td>
                              <td className="px-2.5 py-2 text-[11px] text-slate-600 max-w-[240px]">
                                {row.reasons.length > 0 ? (
                                  <span
                                    className={
                                      row.status === 'ERROR'
                                        ? 'text-red-700 font-medium'
                                        : 'text-amber-800 font-medium'
                                    }
                                  >
                                    {row.reasons.join('; ')}
                                  </span>
                                ) : (
                                  <span className="text-emerald-700">Ready to import</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Row-Wise Errors & Duplicates Box */}
                  {preImportIssues.length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-950 space-y-1.5">
                      <div className="font-bold flex items-center gap-1.5">
                        <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" />
                        Row-Wise Validation Issues ({preImportIssues.length} row
                        {preImportIssues.length === 1 ? '' : 's'} will be skipped automatically)
                      </div>
                      <ul className="list-disc pl-5 space-y-0.5 max-h-28 overflow-y-auto text-[11px]">
                        {preImportIssues.slice(0, 20).map((issue, idx) => (
                          <li key={`${issue.rowNumber}-${idx}`}>
                            <strong>
                              Row {issue.rowNumber} ({issue.status}):
                            </strong>{' '}
                            {issue.reason}
                          </li>
                        ))}
                        {preImportIssues.length > 20 && (
                          <li className="font-semibold">
                            +{preImportIssues.length - 20} more issue(s) — download the Excel error
                            report to view all rows.
                          </li>
                        )}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            /* Post-Import Upload Summary */
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-6 space-y-5">
              <div className="flex flex-col items-center text-center space-y-2">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-700 text-white shadow-sm">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
                <h3 className="text-lg font-bold text-emerald-950">Upload Summary</h3>
                <p className="text-xs text-emerald-900 max-w-lg">
                  {summary.importedCount > 0
                    ? 'Valid field activity records have been saved to the database and reflected automatically across Field Activity logs, MIS Dashboard, and Reports.'
                    : 'No new records were imported. Review duplicate or failed rows below.'}
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 bg-white p-3.5 text-center">
                  <div className="text-2xl font-bold tabular-nums text-slate-900">
                    {summary.totalUploaded}
                  </div>
                  <div className="text-xs font-semibold text-slate-600 mt-0.5">
                    Total Records Uploaded
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-white p-3.5 text-center">
                  <div className="text-2xl font-bold tabular-nums text-emerald-700">
                    {summary.importedCount}
                  </div>
                  <div className="text-xs font-semibold text-emerald-900 mt-0.5">
                    Successfully Imported
                  </div>
                </div>
                <div className="rounded-xl border border-red-200 bg-white p-3.5 text-center">
                  <div className="text-2xl font-bold tabular-nums text-red-600">
                    {summary.failedCount}
                  </div>
                  <div className="text-xs font-semibold text-red-800 mt-0.5">Failed Records</div>
                </div>
                <div className="rounded-xl border border-amber-200 bg-white p-3.5 text-center">
                  <div className="text-2xl font-bold tabular-nums text-amber-700">
                    {summary.duplicateCount}
                  </div>
                  <div className="text-xs font-semibold text-amber-900 mt-0.5">
                    Duplicate Records
                  </div>
                </div>
              </div>

              {summary.reportRows.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-white p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-amber-950">
                      Skipped / Error Details ({summary.reportRows.length} rows)
                    </div>
                    <button
                      type="button"
                      onClick={() => downloadFieldActivityErrorReport(summary.reportRows)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-50 px-3.5 py-1.5 text-xs font-bold text-emerald-900 hover:bg-emerald-700 hover:text-white transition-colors cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download Error Report (.xlsx)
                    </button>
                  </div>
                  <ul className="list-disc pl-5 space-y-1 max-h-36 overflow-y-auto text-xs text-slate-700">
                    {summary.reportRows.slice(0, 20).map((item, idx) => (
                      <li key={`${item.rowNumber}-${idx}`}>
                        <strong>
                          Row {item.rowNumber} ({item.status}):
                        </strong>{' '}
                        {item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleResetForNewUpload}
                  className="rounded-xl border border-emerald-300 bg-white px-4 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-50 cursor-pointer"
                >
                  Upload Another Excel File
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-xl bg-emerald-700 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-800 cursor-pointer"
                >
                  Done &amp; View Records
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        {!summary && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-emerald-100 bg-slate-50 px-6 py-3.5">
            <div className="text-xs text-slate-600">
              {validation
                ? `${validation.validRows.length} valid record(s) ready to save${
                    validation.duplicateRows.length > 0
                      ? ` · ${validation.duplicateRows.length} duplicate(s) skipped`
                      : ''
                  }${
                    validation.errorRows.length > 0
                      ? ` · ${validation.errorRows.length} invalid row(s) skipped`
                      : ''
                  }`
                : 'Select an Excel file (.xlsx or .xls) to preview and validate records.'}
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleClose}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={importing || !validation || validation.validRows.length === 0 || !isOnline}
                onClick={() => void handleImportData()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 transition-colors cursor-pointer"
              >
                {importing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Importing Data...
                  </>
                ) : (
                  <>
                    <Upload className="h-4 w-4" />
                    Import Data{validation && validation.validRows.length > 0 ? ` (${validation.validRows.length})` : ''}
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

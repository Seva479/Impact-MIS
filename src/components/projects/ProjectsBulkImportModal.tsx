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
import {
  downloadMasterTemplate,
  parseMasterWorkbookBuffer,
  type MasterSheetKind,
  type ParsedMasterWorkbook,
} from '../../utils/projectsBulkExcel';

interface BulkImportSummary {
  projectsCreated: number;
  projectsSkipped: number;
  activitiesCreated: number;
  activitiesSkipped: number;
  districtsCreated: number;
  talukasCreated: number;
  villagesCreated: number;
  villagesSkipped: number;
  targetsCreated: number;
  targetsSkipped: number;
  errors: { sheet: string; rowNumber: number; message: string }[];
}

interface Props {
  kind: MasterSheetKind;
  onClose: () => void;
  onImported: (summaryMessage: string) => void;
}

const KIND_META: Record<
  MasterSheetKind,
  { title: string; subtitle: string; templateLabel: string }
> = {
  projects: {
    title: 'Bulk Upload — Projects & Activities',
    subtitle:
      'Upload an Excel (.xlsx) or CSV file with Projects and/or Activities sheets. Existing project codes are safely skipped.',
    templateLabel: 'Download Projects & Activities Template (.xlsx)',
  },
  targets: {
    title: 'Bulk Upload — Indicators & Targets',
    subtitle:
      'Upload an Excel (.xlsx) or CSV file with Indicator Targets. Rows automatically link to Projects, Activities, and Villages by code/name.',
    templateLabel: 'Download Indicators & Targets Template (.xlsx)',
  },
  geography: {
    title: 'Bulk Upload — Assigned Villages (Geography)',
    subtitle:
      'Upload an Excel (.xlsx) or CSV file with State, District, Taluka, and Village columns. Missing Districts and Talukas are created automatically.',
    templateLabel: 'Download Assigned Villages Template (.xlsx)',
  },
  all: {
    title: 'Bulk Upload — All 3 Sheets Master Workbook',
    subtitle:
      'Upload the 3-in-1 Master Excel Workbook to import Projects, Activities, Assigned Villages, and Indicators & Targets in one click.',
    templateLabel: 'Download All 3 Sheets Master Template (.xlsx)',
  },
};

export const ProjectsBulkImportModal: React.FC<Props> = ({ kind, onClose, onImported }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedKind, setSelectedKind] = useState<MasterSheetKind>(kind);
  const [fileName, setFileName] = useState<string>('');
  const [parsed, setParsed] = useState<ParsedMasterWorkbook | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<BulkImportSummary | null>(null);

  const meta = KIND_META[selectedKind];

  async function handleFileSelect(file: File | null) {
    if (!file) return;
    setParseError(null);
    setResult(null);
    setFileName(file.name);
    try {
      const buf = await file.arrayBuffer();
      const out = parseMasterWorkbookBuffer(buf, selectedKind);
      const totalRows =
        out.projects.length +
        out.activities.length +
        out.geography.length +
        out.targets.length;

      if (totalRows === 0 && out.errors.length === 0) {
        setParsed(null);
        setParseError(
          'No matching sheet or data rows detected. Please download the template above and fill in your rows.'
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
    if (!parsed) return;
    setImporting(true);
    setParseError(null);
    try {
      const res = await apiFetch<{ ok: boolean; summary: BulkImportSummary }>(
        '/api/workspace/master-bulk-import',
        {
          method: 'POST',
          body: JSON.stringify({
            projects: parsed.projects,
            activities: parsed.activities,
            geography: parsed.geography,
            targets: parsed.targets,
          }),
        }
      );
      setResult(res.summary);

      const parts: string[] = [];
      if (res.summary.projectsCreated > 0) parts.push(`${res.summary.projectsCreated} project(s)`);
      if (res.summary.activitiesCreated > 0)
        parts.push(`${res.summary.activitiesCreated} activity(ies)`);
      if (res.summary.villagesCreated > 0)
        parts.push(
          `${res.summary.villagesCreated} village(s)` +
            (res.summary.districtsCreated > 0
              ? ` (${res.summary.districtsCreated} district, ${res.summary.talukasCreated} taluka)`
              : '')
        );
      if (res.summary.targetsCreated > 0)
        parts.push(`${res.summary.targetsCreated} indicator target(s)`);

      const summaryText =
        parts.length > 0
          ? `Bulk upload complete: imported ${parts.join(', ')}.`
          : 'Bulk upload processed (matching records already existed in your workspace).';

      onImported(summaryText);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Bulk import failed. Please retry.');
    } finally {
      setImporting(false);
    }
  }

  const totalReady = parsed
    ? parsed.projects.length +
      parsed.activities.length +
      parsed.geography.length +
      parsed.targets.length
    : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="projects-bulk-upload-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/50 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-emerald-200 bg-white shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-emerald-100 bg-emerald-950 px-6 py-4 text-white">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 id="projects-bulk-upload-title" className="text-base font-bold text-white">
                {meta.title}
              </h2>
              <p className="text-xs text-emerald-200/85 mt-0.5">{meta.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close bulk upload modal"
            onClick={onClose}
            className="rounded-lg p-1.5 text-emerald-200 hover:bg-emerald-900 hover:text-white transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Sheet selector */}
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'projects', label: 'Projects & Activities' },
                { id: 'targets', label: 'Indicators & Targets' },
                { id: 'geography', label: 'Assigned Villages' },
                { id: 'all', label: 'All 3 Sheets Combined' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSelectedKind(opt.id);
                  setParsed(null);
                  setFileName('');
                  setParseError(null);
                  setResult(null);
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  selectedKind === opt.id
                    ? 'bg-emerald-700 text-white shadow-xs'
                    : 'bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Step 1: Download Template */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
            <div className="text-xs text-emerald-950">
              <div className="font-bold">Step 1: Download Ready-to-Use Excel Template</div>
              <div className="text-emerald-800/80 mt-0.5">
                Includes formatted headers and sample rows. Replace sample rows with your NGO data.
              </div>
            </div>
            <button
              type="button"
              onClick={() => downloadMasterTemplate(selectedKind)}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-700 bg-white px-3.5 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-700 hover:text-white transition-colors shrink-0 cursor-pointer"
            >
              <Download className="h-4 w-4" />
              {meta.templateLabel}
            </button>
          </div>

          {/* Step 2: Upload File */}
          <div>
            <div className="text-xs font-bold text-emerald-950 mb-2">
              Step 2: Upload Filled Excel (.xlsx / .xls) or CSV File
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
                {fileName ? `Selected: ${fileName}` : 'Click to choose file or drag & drop here'}
              </div>
              <div className="text-xs text-slate-500">
                Supports .xlsx, .xls, and .csv up to 2,000 rows per sheet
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
              <div className="text-xs font-bold uppercase tracking-wide text-emerald-900">
                Ready to Import ({totalReady} row{totalReady === 1 ? '' : 's'} detected)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl bg-emerald-50 p-3 text-center">
                  <div className="text-lg font-bold tabular-nums text-emerald-900">
                    {parsed.projects.length}
                  </div>
                  <div className="text-[11px] font-medium text-emerald-800">Projects</div>
                </div>
                <div className="rounded-xl bg-emerald-50 p-3 text-center">
                  <div className="text-lg font-bold tabular-nums text-emerald-900">
                    {parsed.activities.length}
                  </div>
                  <div className="text-[11px] font-medium text-emerald-800">Activities</div>
                </div>
                <div className="rounded-xl bg-emerald-50 p-3 text-center">
                  <div className="text-lg font-bold tabular-nums text-emerald-900">
                    {parsed.geography.length}
                  </div>
                  <div className="text-[11px] font-medium text-emerald-800">Villages</div>
                </div>
                <div className="rounded-xl bg-emerald-50 p-3 text-center">
                  <div className="text-lg font-bold tabular-nums text-emerald-900">
                    {parsed.targets.length}
                  </div>
                  <div className="text-[11px] font-medium text-emerald-800">Targets</div>
                </div>
              </div>

              {parsed.errors.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                  <div className="font-bold">
                    {parsed.errors.length} row(s) skipped due to validation issues:
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 max-h-28 overflow-y-auto">
                    {parsed.errors.slice(0, 15).map((e, i) => (
                      <li key={i}>
                        [{e.sheet} · Row {e.rowNumber}] {e.message}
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
                Upload Completed Successfully
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-emerald-950">
                <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                  <div className="font-bold tabular-nums">{result.projectsCreated}</div>
                  <div className="text-slate-500">
                    Projects added ({result.projectsSkipped} skipped)
                  </div>
                </div>
                <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                  <div className="font-bold tabular-nums">{result.activitiesCreated}</div>
                  <div className="text-slate-500">
                    Activities added ({result.activitiesSkipped} skipped)
                  </div>
                </div>
                <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                  <div className="font-bold tabular-nums">{result.villagesCreated}</div>
                  <div className="text-slate-500">
                    Villages added ({result.villagesSkipped} skipped)
                  </div>
                </div>
                <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                  <div className="font-bold tabular-nums">{result.targetsCreated}</div>
                  <div className="text-slate-500">Targets added</div>
                </div>
              </div>
              {result.errors.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                  <div className="font-bold mb-1">
                    {result.errors.length} row(s) could not be linked:
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 max-h-28 overflow-y-auto">
                    {result.errors.slice(0, 15).map((e, i) => (
                      <li key={i}>
                        [{e.sheet} · Row {e.rowNumber}] {e.message}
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
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            {result ? 'Done' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="button"
              disabled={importing || totalReady === 0}
              onClick={handleConfirmImport}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {importing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Importing...
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4" />
                  Import {totalReady > 0 ? `${totalReady} Rows` : 'Data'}
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

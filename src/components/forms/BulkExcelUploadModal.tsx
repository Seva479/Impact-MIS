import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Plus,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  batchWriteCustomFormSubmissions,
  saveCustomFormInFirestore,
  sanitizeId,
  type FirestoreCustomFormSubmission,
} from '../../lib/firestoreService';
import { useI18n } from '../../lib/i18n';
import { formatDateDDMMYYYY, parseFlexibleDateToISO } from '../../utils/dateFormat';
import type { AuthUser, FieldType, FormField, FormTemplate, Project } from '../../types/mis';

interface ParsedSheet {
  fileName: string;
  headers: string[];
  rows: Record<string, unknown>[];
}

interface RowValidationIssue {
  rowNumber: number;
  messages: string[];
}

function normalizeHeader(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function inferFieldTypeFromSamples(samples: unknown[]): FieldType {
  const nonEmpty = samples.filter((v) => v !== null && v !== undefined && String(v).trim() !== '');
  if (nonEmpty.length === 0) return 'TEXT';
  const allNums = nonEmpty.every((v) => !Number.isNaN(Number(v)) && String(v).trim() !== '');
  if (allNums) {
    const hasDecimal = nonEmpty.some((v) => String(v).includes('.'));
    return hasDecimal ? 'DECIMAL' : 'NUMBER';
  }
  const allDates = nonEmpty.every((v) => /^\d{4}-\d{2}-\d{2}/.test(String(v).trim()));
  if (allDates) return 'DATE';
  return 'TEXT';
}

function slugFieldKey(header: string, idx: number): string {
  const k = header
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return k || `col_${idx + 1}`;
}

export function downloadCustomFormExcelTemplate(
  form?: {
    title: string;
    fields: {
      fieldKey: string;
      label: string;
      fieldType: string;
      optionsJson?: string[] | string | null;
    }[];
  } | null
): void {
  const headers =
    form && form.fields.length > 0
      ? form.fields.map((f) => f.label)
      : ['Beneficiary Name', 'Village', 'Beneficiaries Reached', 'Activity Date', 'Category'];

  const sampleRow: Record<string, string | number> = {};
  if (form && form.fields.length > 0) {
    for (const f of form.fields) {
      if (f.fieldType === 'NUMBER' || f.fieldType === 'DECIMAL') sampleRow[f.label] = 25;
      else if (f.fieldType === 'DATE') sampleRow[f.label] = formatDateDDMMYYYY(new Date());
      else if (f.fieldType === 'CHECKBOX') sampleRow[f.label] = 'Yes';
      else if (f.optionsJson) {
        const opts = Array.isArray(f.optionsJson)
          ? f.optionsJson
          : (() => {
              try {
                return JSON.parse(String(f.optionsJson)) as string[];
              } catch {
                return [];
              }
            })();
        sampleRow[f.label] = opts[0] ?? 'Option 1';
      } else {
        sampleRow[f.label] = `Sample ${f.label}`;
      }
    }
  } else {
    sampleRow['Beneficiary Name'] = 'Sunita Patil';
    sampleRow['Village'] = 'Velhe';
    sampleRow['Beneficiaries Reached'] = 45;
    sampleRow['Activity Date'] = formatDateDDMMYYYY(new Date());
    sampleRow['Category'] = 'Training';
  }

  const ws = XLSX.utils.json_to_sheet([sampleRow], { header: headers });
  ws['!cols'] = headers.map((h) => ({ wch: Math.max(18, Math.min(34, h.length + 6)) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Template');
  const safeName = (form?.title || 'custom-form')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  XLSX.writeFile(wb, `${safeName || 'custom-form'}-upload-template.xlsx`);
}

export const BulkExcelUploadModal: React.FC<{
  open: boolean;
  onClose: () => void;
  user?: AuthUser;
  forms: FormTemplate[];
  projects: Project[];
  initialFormId?: string;
  existingSubmissions?: FirestoreCustomFormSubmission[];
  onCompleted: () => void;
  onNavigateToDashboard?: () => void;
}> = ({
  open,
  onClose,
  user,
  forms,
  projects,
  initialFormId,
  existingSubmissions = [],
  onCompleted,
  onNavigateToDashboard,
}) => {
  const { t } = useI18n();
  const [mode, setMode] = useState<'existing' | 'create'>(forms.length > 0 ? 'existing' : 'create');
  const [selectedFormId, setSelectedFormId] = useState<string>(initialFormId || forms[0]?.id || '');
  const [newFormTitle, setNewFormTitle] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState<string>(projects[0]?.id || '');

  const [parsed, setParsed] = useState<ParsedSheet | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  // Mapping: form fieldKey -> Excel header name (or '' if unmapped)
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});
  const [invalidPolicy, setInvalidPolicy] = useState<'skip' | 'abort'>('skip');
  const [uniqueKeyField, setUniqueKeyField] = useState<string>('');
  const [duplicatePolicy, setDuplicatePolicy] = useState<'skip' | 'overwrite'>('skip');

  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    imported: number;
    skippedInvalid: number;
    skippedDuplicates: number;
    overwritten: number;
    formTitle: string;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    if (initialFormId && forms.some((f) => f.id === initialFormId)) {
      setMode('existing');
      setSelectedFormId(initialFormId);
    } else if (forms.length > 0 && !selectedFormId) {
      setMode('existing');
      setSelectedFormId(forms[0].id);
    } else if (forms.length === 0) {
      setMode('create');
    }
    if (!selectedProjectId && projects[0]?.id) {
      setSelectedProjectId(projects[0].id);
    }
  }, [open, initialFormId, forms, projects, selectedFormId, selectedProjectId]);

  const selectedForm = useMemo(
    () => forms.find((f) => f.id === selectedFormId) ?? forms[0] ?? null,
    [forms, selectedFormId]
  );

  // Target fields either from selected form OR inferred from uploaded Excel headers in 'create' mode
  const targetFields: FormField[] = useMemo(() => {
    if (mode === 'existing' && selectedForm) {
      return selectedForm.fields;
    }
    if (mode === 'create' && parsed) {
      return parsed.headers.slice(0, 50).map((h, idx) => ({
        fieldKey: slugFieldKey(h, idx),
        label: h,
        fieldType: inferFieldTypeFromSamples(parsed.rows.slice(0, 20).map((r) => r[h])),
        isRequired: false,
        orderIndex: idx,
        optionsJson: null,
      }));
    }
    return [];
  }, [mode, selectedForm, parsed]);

  function autoMapColumns(fields: FormField[], headers: string[]): Record<string, string> {
    const map: Record<string, string> = {};
    const normHeaders = headers.map((h) => ({ raw: h, norm: normalizeHeader(h) }));
    for (const f of fields) {
      const targetNormKey = normalizeHeader(f.fieldKey);
      const targetNormLabel = normalizeHeader(f.label);
      const exact = normHeaders.find(
        (h) => h.norm === targetNormKey || h.norm === targetNormLabel
      );
      if (exact) {
        map[f.fieldKey] = exact.raw;
      } else {
        const partial = normHeaders.find(
          (h) =>
            (targetNormLabel.length >= 3 && h.norm.includes(targetNormLabel)) ||
            (h.norm.length >= 3 && targetNormLabel.includes(h.norm))
        );
        map[f.fieldKey] = partial ? partial.raw : '';
      }
    }
    return map;
  }

  function handleDownloadTemplate() {
    downloadCustomFormExcelTemplate(selectedForm);
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    setUploadError(null);
    setResult(null);

    try {
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      if (!['xlsx', 'xls', 'csv'].includes(ext)) {
        throw new Error('Unsupported file format. Please upload an .xlsx, .xls, or .csv file.');
      }
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        throw new Error('The uploaded workbook contains no readable worksheets.');
      }
      const sheet = workbook.Sheets[firstSheetName];
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: '',
        raw: false,
      });
      if (!rawRows || rawRows.length === 0) {
        throw new Error('The uploaded sheet has no data rows. Please include headers and at least 1 row.');
      }
      const headers = Object.keys(rawRows[0]).filter((h) => h.trim() !== '');
      if (headers.length === 0) {
        throw new Error('Could not detect any column headers in the first row.');
      }

      const nextParsed: ParsedSheet = {
        fileName: file.name,
        headers,
        rows: rawRows,
      };
      setParsed(nextParsed);
      if (mode === 'create' && !newFormTitle.trim()) {
        setNewFormTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
      }

      const fieldsForMap =
        mode === 'existing' && selectedForm
          ? selectedForm.fields
          : headers.slice(0, 50).map((h, idx) => ({
              fieldKey: slugFieldKey(h, idx),
              label: h,
              fieldType: inferFieldTypeFromSamples(rawRows.slice(0, 20).map((r) => r[h])),
              isRequired: false,
              orderIndex: idx,
              optionsJson: null,
            }));
      setColumnMap(autoMapColumns(fieldsForMap, headers));
    } catch (err) {
      setParsed(null);
      setParseError(
        err instanceof Error
          ? err.message
          : 'Failed to parse spreadsheet. Ensure the file is a valid Excel/CSV workbook.'
      );
    } finally {
      e.target.value = '';
    }
  }

  // Live row validation against targetFields + columnMap
  const validation = useMemo(() => {
    if (!parsed) {
      return {
        validRows: [] as { rowNumber: number; fields: Record<string, unknown> }[],
        issues: [] as RowValidationIssue[],
      };
    }

    const validRows: { rowNumber: number; fields: Record<string, unknown> }[] = [];
    const issues: RowValidationIssue[] = [];

    parsed.rows.forEach((rawRow, idx) => {
      const rowNumber = idx + 2; // Excel 1-indexed + header row
      const rowErrors: string[] = [];
      const mappedValues: Record<string, unknown> = {};

      for (const field of targetFields) {
        const header = columnMap[field.fieldKey];
        const rawVal = header ? rawRow[header] : '';
        const strVal = rawVal === null || rawVal === undefined ? '' : String(rawVal).trim();

        if (field.isRequired && strVal === '') {
          rowErrors.push(`Missing required "${field.label}"`);
          continue;
        }

        if (strVal === '') {
          mappedValues[field.fieldKey] = field.fieldType === 'NUMBER' || field.fieldType === 'DECIMAL' ? 0 : '';
          continue;
        }

        if (field.fieldType === 'NUMBER' || field.fieldType === 'DECIMAL') {
          const cleaned = strVal.replace(/,/g, '');
          const n = Number(cleaned);
          if (Number.isNaN(n)) {
            rowErrors.push(`"${field.label}" must be a valid number (got "${strVal}")`);
          } else {
            mappedValues[field.fieldKey] = field.fieldType === 'NUMBER' ? Math.round(n) : n;
          }
        } else if (field.fieldType === 'CHECKBOX') {
          const lower = strVal.toLowerCase();
          mappedValues[field.fieldKey] = ['yes', 'true', '1', 'y', 'passed'].includes(lower);
        } else if (field.fieldType === 'DATE') {
          const iso = parseFlexibleDateToISO(strVal, '');
          if (!iso) {
            rowErrors.push(`"${field.label}" is not a valid DD/MM/YYYY date (got "${strVal}")`);
          } else {
            mappedValues[field.fieldKey] = iso;
          }
        } else {
          mappedValues[field.fieldKey] = strVal;
        }
      }

      if (rowErrors.length > 0) {
        issues.push({ rowNumber, messages: rowErrors });
      } else {
        validRows.push({ rowNumber, fields: mappedValues });
      }
    });

    return { validRows, issues };
  }, [parsed, targetFields, columnMap]);

  async function handleConfirmUpload() {
    if (!parsed) return;
    if (invalidPolicy === 'abort' && validation.issues.length > 0) {
      setUploadError(
        `Upload aborted because ${validation.issues.length} row(s) have validation errors. Fix them or choose "Skip invalid rows".`
      );
      return;
    }
    if (validation.validRows.length === 0) {
      setUploadError('There are no valid rows to import.');
      return;
    }

    setUploading(true);
    setUploadError(null);
    try {
      let activeFormId = selectedForm?.id ?? '';
      let activeFormTitle = selectedForm?.title ?? '';
      let activeProjectId = selectedForm?.projectId || selectedProjectId || projects[0]?.id || 'general';
      let activeProjectName =
        projects.find((p) => p.id === activeProjectId)?.name ||
        selectedForm?.projectName ||
        'General Program';

      // Create new form on the fly if selected
      if (mode === 'create') {
        const title = newFormTitle.trim();
        if (title.length < 2) {
          throw new Error('Please enter a name for the new Custom Form.');
        }
        activeFormTitle = title;
        activeProjectId = selectedProjectId || projects[0]?.id || 'general';
        activeProjectName =
          projects.find((p) => p.id === activeProjectId)?.name || 'General Program';

        // Always create in backend API first so form & submissions persist across Logout & Email/Password logins
        // (Backend auto-creates a "General Program" project if the NGO has 0 projects yet)
        let createdId = sanitizeId(`frm_${Date.now().toString(36)}`, 'frm');
        let backendFormCreated = false;
        try {
          const apiRes = await apiFetch<{
            id: string;
            projectId?: string;
            projectName?: string;
          }>('/api/forms', {
            method: 'POST',
            body: JSON.stringify({
              title,
              description: `Auto-created via Bulk Excel Upload (${parsed.fileName})`,
              projectId: activeProjectId,
              sourceType: 'EXCEL_IMPORT',
              isPublished: true,
              fields: targetFields,
              widgets: [],
            }),
          });
          if (apiRes.id) {
            createdId = apiRes.id;
            backendFormCreated = true;
          }
          if (apiRes.projectId) activeProjectId = apiRes.projectId;
          if (apiRes.projectName) activeProjectName = apiRes.projectName;
        } catch (err) {
          console.warn('Backend custom form creation fallback:', err);
        }
        activeFormId = createdId;
        const savedFsForm = await saveCustomFormInFirestore({
          id: activeFormId,
          ngoId: user?.organizationId ?? 'org_workspace',
          ngoName: user?.organizationName ?? 'NGO Workspace',
          projectId: activeProjectId,
          projectName: activeProjectName,
          title: activeFormTitle,
          description: `Auto-created via Bulk Excel Upload (${parsed.fileName})`,
          fields: targetFields.map((f) => ({
            fieldKey: f.fieldKey,
            label: f.label,
            fieldType: f.fieldType,
            isRequired: f.isRequired,
          })),
        }).catch(() => null);
        if (!backendFormCreated && !savedFsForm) {
          throw new Error('Could not save the new Custom Form to the server. Please check your login and retry.');
        }
      }

      if (!activeFormId) {
        throw new Error('Please select a target Custom Form or create a new one.');
      }

      // Optional Duplicate Detection by Unique Key Column
      const existingByKey = new Map<string, string>();
      if (uniqueKeyField) {
        for (const sub of existingSubmissions) {
          if (sub.formId !== activeFormId) continue;
          const v = sub.fields?.[uniqueKeyField];
          if (v !== null && v !== undefined && String(v).trim() !== '') {
            existingByKey.set(String(v).trim().toLowerCase(), sub.id);
          }
        }
      }

      const nowIso = new Date().toISOString();
      const rowsToWrite: {
        id?: string;
        formId: string;
        formTitle: string;
        ngoId: string;
        ngoName: string;
        projectId: string;
        projectName: string;
        submittedAt: string;
        fields: Record<string, unknown>;
        uploadedBy: string;
      }[] = [];

      let skippedDuplicates = 0;
      let overwritten = 0;
      const seenInBatch = new Set<string>();

      for (let i = 0; i < validation.validRows.length; i++) {
        const vr = validation.validRows[i];
        let docId: string | undefined;

        if (uniqueKeyField) {
          const rawKey = vr.fields[uniqueKeyField];
          const normKey = rawKey !== null && rawKey !== undefined ? String(rawKey).trim().toLowerCase() : '';
          if (normKey) {
            const existingId = existingByKey.get(normKey);
            if (existingId || seenInBatch.has(normKey)) {
              if (duplicatePolicy === 'skip') {
                skippedDuplicates++;
                continue;
              } else if (existingId) {
                docId = existingId;
                overwritten++;
              }
            }
            seenInBatch.add(normKey);
          }
        }

        rowsToWrite.push({
          id: docId,
          formId: activeFormId,
          formTitle: activeFormTitle,
          ngoId: user?.organizationId ?? 'org_workspace',
          ngoName: user?.organizationName ?? 'NGO Workspace',
          projectId: activeProjectId,
          projectName: activeProjectName,
          submittedAt: nowIso,
          fields: vr.fields,
          uploadedBy: user?.email || 'admin@ngo.org',
        });
      }

      // 1. Batch write to Firestore in chunks of 500 (when signed in via Google/Firebase Auth)
      const firestoreWritten = await batchWriteCustomFormSubmissions(rowsToWrite).catch((err) => {
        console.warn('Firestore batch write note:', err);
        return 0;
      });

      // 2. Always sync to backend MIS API so email/password NGO users, Logout -> Re-login, & SQLite reports persist reliably
      let backendSynced = 0;
      let backendLastError: string | null = null;
      if (rowsToWrite.length > 0) {
        const CHUNK = 100;
        for (let i = 0; i < rowsToWrite.length; i += CHUNK) {
          const slice = rowsToWrite.slice(i, i + CHUNK);
          try {
            const syncRes = await apiFetch<{
              syncedIds?: string[];
              skippedIds?: string[];
              syncedCount?: number;
              skippedCount?: number;
              errors?: { clientSubmissionId: string; message: string }[];
            }>('/api/submissions/sync', {
              method: 'POST',
              body: JSON.stringify({
                submissions: slice.map((r, idx) => ({
                  clientSubmissionId:
                    r.id || `xls_${Date.now().toString(36)}_${i + idx}_${Math.random().toString(36).slice(2, 6)}`,
                  formId: r.formId,
                  projectId: r.projectId,
                  villageId: null,
                  dataJson: r.fields,
                  collectedAt: r.submittedAt,
                })),
              }),
            });
            const syncedLen = Array.isArray(syncRes?.syncedIds)
              ? syncRes.syncedIds.length
              : Number(syncRes?.syncedCount ?? 0);
            const skippedLen = Array.isArray(syncRes?.skippedIds)
              ? syncRes.skippedIds.length
              : Number(syncRes?.skippedCount ?? 0);
            backendSynced += syncedLen + skippedLen;
            if (Array.isArray(syncRes?.errors) && syncRes.errors.length > 0 && !backendLastError) {
              backendLastError = syncRes.errors[0].message;
            }
          } catch (err) {
            backendLastError = err instanceof Error ? err.message : 'Backend sync failed';
          }
        }
      }

      if (rowsToWrite.length > 0 && backendSynced === 0 && firestoreWritten === 0) {
        throw new Error(
          backendLastError || 'Unable to save imported rows to the server. Please refresh and try again.'
        );
      }

      window.dispatchEvent(new Event('impactmis:submissions-updated'));
      onCompleted();

      setResult({
        imported: rowsToWrite.length,
        skippedInvalid: validation.issues.length,
        skippedDuplicates,
        overwritten,
        formTitle: activeFormTitle,
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Bulk Excel upload failed.');
    } finally {
      setUploading(false);
    }
  }

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-excel-upload-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-emerald-950/60 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto rounded-2xl border border-emerald-100 bg-white p-6 shadow-2xl space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-emerald-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-800">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 id="bulk-excel-upload-title" className="text-lg font-bold text-emerald-950">
                {t('forms.uploadExcel', 'Upload Excel')} — Bulk Custom Form Import
              </h2>
              <p className="text-xs text-slate-600">
                Upload .xlsx, .xls, or .csv files with column mapping, row validation, duplicate checks, and Firestore batch sync.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close bulk upload modal"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-emerald-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Success Summary */}
        {result ? (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-6 space-y-4 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-600 text-white">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-emerald-950">
                Bulk Import Completed Successfully!
              </h3>
              <p className="mt-1 text-sm text-emerald-900">
                Imported <span className="font-bold">{result.imported}</span> row(s) into{' '}
                <span className="font-bold">{result.formTitle}</span>. Dashboard graphs and Custom Form Reports are now updated.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 text-xs font-semibold">
              <span className="rounded-lg bg-white px-3 py-1.5 text-emerald-800 border border-emerald-200">
                Imported: {result.imported}
              </span>
              {result.skippedInvalid > 0 && (
                <span className="rounded-lg bg-amber-50 px-3 py-1.5 text-amber-800 border border-amber-200">
                  Skipped Invalid: {result.skippedInvalid}
                </span>
              )}
              {result.skippedDuplicates > 0 && (
                <span className="rounded-lg bg-slate-100 px-3 py-1.5 text-slate-700 border border-slate-200">
                  Skipped Duplicates: {result.skippedDuplicates}
                </span>
              )}
              {result.overwritten > 0 && (
                <span className="rounded-lg bg-blue-50 px-3 py-1.5 text-blue-800 border border-blue-200">
                  Overwritten: {result.overwritten}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setResult(null);
                  setParsed(null);
                }}
                className="rounded-xl border border-emerald-300 bg-white px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-50"
              >
                Upload Another File
              </button>
              {onNavigateToDashboard && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateToDashboard();
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-800"
                >
                  View Dashboard Graphs
                  <ArrowRight className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Step 1: Select existing form OR create new on the fly */}
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/40 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setMode('existing')}
                    disabled={forms.length === 0}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                      mode === 'existing'
                        ? 'bg-emerald-700 text-white'
                        : 'bg-white text-emerald-900 border border-emerald-200 disabled:opacity-50'
                    }`}
                  >
                    Use Existing Custom Form
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('create')}
                    className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                      mode === 'create'
                        ? 'bg-emerald-700 text-white'
                        : 'bg-white text-emerald-900 border border-emerald-200'
                    }`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Create New Form from Excel
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t('forms.downloadTemplate', 'Download Template')} (.xlsx)
                </button>
              </div>

              {mode === 'existing' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="bulk-form-select" className="block text-xs font-semibold text-slate-700 mb-1">
                      Target Custom Form *
                    </label>
                    <select
                      id="bulk-form-select"
                      value={selectedForm?.id ?? ''}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setSelectedFormId(nextId);
                        const nextForm = forms.find((f) => f.id === nextId);
                        if (parsed && nextForm) {
                          setColumnMap(autoMapColumns(nextForm.fields, parsed.headers));
                        }
                      }}
                      className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
                    >
                      {forms.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.title} ({f.fields.length} fields)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="bulk-project-select" className="block text-xs font-semibold text-slate-700 mb-1">
                      Project / Program
                    </label>
                    <select
                      id="bulk-project-select"
                      value={selectedProjectId || selectedForm?.projectId || ''}
                      onChange={(e) => setSelectedProjectId(e.target.value)}
                      className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
                    >
                      {projects.length === 0 && <option value="general">General Program</option>}
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="new-form-name" className="block text-xs font-semibold text-slate-700 mb-1">
                      New Custom Form Name *
                    </label>
                    <input
                      id="new-form-name"
                      value={newFormTitle}
                      onChange={(e) => setNewFormTitle(e.target.value)}
                      placeholder="e.g. Village Health Camp Survey"
                      className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="new-form-proj" className="block text-xs font-semibold text-slate-700 mb-1">
                      Linked Project / Program
                    </label>
                    <select
                      id="new-form-proj"
                      value={selectedProjectId}
                      onChange={(e) => setSelectedProjectId(e.target.value)}
                      className="w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm"
                    >
                      {projects.length === 0 && <option value="general">General Program</option>}
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* Step 2: Upload Excel File */}
            <label className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-emerald-300 bg-emerald-50/30 p-6 cursor-pointer hover:bg-emerald-50/60 transition-colors">
              <Upload className="h-7 w-7 text-emerald-700" />
              <span className="mt-2 text-sm font-bold text-emerald-950">
                {parsed ? `Loaded: ${parsed.fileName} (${parsed.rows.length} rows)` : 'Click to select Excel (.xlsx, .xls) or CSV file'}
              </span>
              <span className="mt-0.5 text-xs text-slate-500">
                Client-side SheetJS parsing — preview & map columns before uploading
              </span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileSelect}
                className="hidden"
              />
            </label>

            {parseError && (
              <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-medium text-red-700">
                {parseError}
              </div>
            )}

            {/* Step 3: Preview, Column Mapping & Validation */}
            {parsed && (
              <div className="space-y-5">
                {/* Preview first 10 rows */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-emerald-950">
                      Data Preview (First {Math.min(10, parsed.rows.length)} of {parsed.rows.length} rows)
                    </h3>
                  </div>
                  <div className="overflow-x-auto rounded-xl border border-emerald-100 max-h-56">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-emerald-50 text-emerald-900 font-semibold sticky top-0">
                        <tr>
                          <th className="px-3 py-2">#</th>
                          {parsed.headers.map((h) => (
                            <th key={h} className="px-3 py-2 whitespace-nowrap">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-emerald-50">
                        {parsed.rows.slice(0, 10).map((r, ri) => (
                          <tr key={ri} className="hover:bg-emerald-50/30">
                            <td className="px-3 py-1.5 text-slate-400 font-mono">{ri + 2}</td>
                            {parsed.headers.map((h) => (
                              <td key={h} className="px-3 py-1.5 text-slate-700 whitespace-nowrap max-w-[180px] truncate">
                                {String(r[h] ?? '')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Column Mapping UI */}
                <div className="rounded-xl border border-emerald-100 p-4 space-y-3">
                  <h3 className="text-sm font-bold text-emerald-950">
                    Column Mapping (Auto-Matched — Adjust If Needed)
                  </h3>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {targetFields.map((f) => (
                      <div
                        key={f.fieldKey}
                        className="flex items-center justify-between gap-2 rounded-lg border border-emerald-100 bg-emerald-50/20 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-emerald-950 truncate">
                            {f.label} {f.isRequired && <span className="text-red-600">*</span>}
                          </div>
                          <div className="text-[10px] text-slate-500">{f.fieldType}</div>
                        </div>
                        <select
                          aria-label={`Map column for ${f.label}`}
                          value={columnMap[f.fieldKey] ?? ''}
                          onChange={(e) =>
                            setColumnMap((prev) => ({ ...prev, [f.fieldKey]: e.target.value }))
                          }
                          className="w-44 rounded-lg border border-emerald-200 bg-white px-2 py-1 text-xs"
                        >
                          <option value="">— Skip / Unmapped —</option>
                          {parsed.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Validation Summary + Duplicate Handling */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="rounded-xl border border-emerald-100 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-bold text-emerald-950">Validation Summary</h3>
                      <span
                        className={`text-xs font-bold ${
                          validation.issues.length === 0 ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {validation.validRows.length} valid, {validation.issues.length} errors
                      </span>
                    </div>

                    {validation.issues.length > 0 && (
                      <>
                        <div className="max-h-32 overflow-y-auto rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-xs text-amber-900 space-y-1">
                          {validation.issues.slice(0, 15).map((iss) => (
                            <div key={iss.rowNumber} className="flex items-start gap-1.5">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 mt-0.5" />
                              <span>
                                <strong>Row {iss.rowNumber}:</strong> {iss.messages.join('; ')}
                              </span>
                            </div>
                          ))}
                          {validation.issues.length > 15 && (
                            <div className="text-[11px] font-semibold">
                              +{validation.issues.length - 15} more error row(s)...
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-3 text-xs">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="radio"
                              name="invalidPolicy"
                              checked={invalidPolicy === 'skip'}
                              onChange={() => setInvalidPolicy('skip')}
                            />
                            Skip invalid rows &amp; import valid rows
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="radio"
                              name="invalidPolicy"
                              checked={invalidPolicy === 'abort'}
                              onChange={() => setInvalidPolicy('abort')}
                            />
                            Abort upload
                          </label>
                        </div>
                      </>
                    )}
                  </div>

                  <div className="rounded-xl border border-emerald-100 p-4 space-y-3">
                    <h3 className="text-sm font-bold text-emerald-950">
                      Optional Duplicate Detection
                    </h3>
                    <div className="space-y-2">
                      <label htmlFor="dup-key-select" className="block text-xs text-slate-600">
                        Unique Key Field (optional)
                      </label>
                      <select
                        id="dup-key-select"
                        value={uniqueKeyField}
                        onChange={(e) => setUniqueKeyField(e.target.value)}
                        className="w-full rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <option value="">None (Import all valid rows)</option>
                        {targetFields.map((f) => (
                          <option key={f.fieldKey} value={f.fieldKey}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                      {uniqueKeyField && (
                        <div className="flex items-center gap-4 pt-1 text-xs">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="radio"
                              name="dupPolicy"
                              checked={duplicatePolicy === 'skip'}
                              onChange={() => setDuplicatePolicy('skip')}
                            />
                            Skip duplicates
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="radio"
                              name="dupPolicy"
                              checked={duplicatePolicy === 'overwrite'}
                              onChange={() => setDuplicatePolicy('overwrite')}
                            />
                            Overwrite existing
                          </label>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {uploadError && (
              <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-medium text-red-700">
                {uploadError}
              </div>
            )}

            {/* Footer actions */}
            <div className="flex items-center justify-end gap-2.5 border-t border-emerald-100 pt-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-emerald-200 px-4 py-2 text-sm font-medium text-emerald-900 hover:bg-emerald-50"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={!parsed || uploading || validation.validRows.length === 0}
                onClick={() => void handleConfirmUpload()}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-5 py-2 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                {uploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
                )}
                {uploading
                  ? 'Importing to Firestore...'
                  : `Confirm & Import (${validation.validRows.length} rows)`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

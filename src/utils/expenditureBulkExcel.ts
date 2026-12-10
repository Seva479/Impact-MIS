import * as XLSX from 'xlsx';
import { formatDateDDMMYYYY, parseFlexibleDateToISO } from './dateFormat';

export type ExpenditurePaymentMode = 'NEFT_RTGS' | 'PFMS' | 'UPI' | 'CHEQUE' | 'CASH';
export type ExpenditureImportStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PAID';

export interface ExpenditureTemplateContext {
  projects?: { code: string; name: string }[];
  grants?: { name: string; donorName?: string; budgetHead: string; projectName?: string }[];
  villages?: { name: string; districtName?: string; talukaName?: string }[];
  budgetHeads?: string[];
}

export interface ParsedExpenditureRow {
  rowNumber: number;
  projectCodeOrName: string;
  grantName: string;
  budgetHead: string;
  villageName: string;
  voucherNumber: string;
  transactionDate: string; // canonical YYYY-MM-DD
  amount: number;
  paymentMode: ExpenditurePaymentMode;
  vendorOrDonor: string;
  status: ExpenditureImportStatus;
  remarks: string;
}

export interface ExpenditureParseError {
  rowNumber: number;
  message: string;
}

export interface ParsedExpenditureWorkbook {
  rows: ParsedExpenditureRow[];
  errors: ExpenditureParseError[];
}

export const VALID_PAYMENT_MODES: readonly ExpenditurePaymentMode[] = [
  'NEFT_RTGS',
  'PFMS',
  'UPI',
  'CHEQUE',
  'CASH',
];

export const VALID_IMPORT_STATUSES: readonly ExpenditureImportStatus[] = [
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'PAID',
];

export const EXPENDITURE_TEMPLATE_HEADERS = [
  'Project Code / Name *',
  'Grant Name (Optional)',
  'Budget Head *',
  'Village Name (Optional)',
  'Voucher No *',
  'Date (DD/MM/YYYY) *',
  'Amount (INR) *',
  'Payment Mode',
  'Vendor / Payee',
  'Status (DRAFT/SUBMITTED/APPROVED/PAID)',
  'Remarks',
] as const;

function normalizeHeaderKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function pickCell(row: Record<string, unknown>, aliases: string[]): unknown {
  const entries = Object.entries(row);
  for (const alias of aliases) {
    const target = normalizeHeaderKey(alias);
    for (const [k, v] of entries) {
      if (normalizeHeaderKey(k) === target) {
        return v;
      }
    }
  }
  for (const alias of aliases) {
    const target = normalizeHeaderKey(alias);
    for (const [k, v] of entries) {
      const nk = normalizeHeaderKey(k);
      if (target.length >= 4 && (nk.includes(target) || target.includes(nk))) {
        return v;
      }
    }
  }
  return '';
}

function cleanStr(v: unknown, maxLen = 250): string {
  if (v === null || v === undefined) return '';
  return String(v).trim().slice(0, maxLen);
}

export function normalizePaymentMode(raw: unknown): ExpenditurePaymentMode {
  const s = cleanStr(raw, 40)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
  if (!s) return 'NEFT_RTGS';
  if (s === 'NEFT' || s === 'RTGS' || s === 'NEFT_RTGS' || s === 'BANK' || s === 'BANK_TRANSFER' || s === 'IMPS') {
    return 'NEFT_RTGS';
  }
  if (s === 'PFMS') return 'PFMS';
  if (s === 'UPI' || s === 'GPAY' || s === 'PHONEPE' || s === 'BHIM') return 'UPI';
  if (s === 'CHEQUE' || s === 'CHECK' || s === 'CHQ' || s === 'DD') return 'CHEQUE';
  if (s === 'CASH') return 'CASH';
  return 'NEFT_RTGS';
}

export function normalizeImportStatus(raw: unknown): ExpenditureImportStatus {
  const s = cleanStr(raw, 30).toUpperCase();
  if (s === 'DRAFT') return 'DRAFT';
  if (s === 'APPROVED') return 'APPROVED';
  if (s === 'PAID') return 'PAID';
  return 'SUBMITTED';
}

export function parseAmountINR(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : NaN;
  }
  const s = cleanStr(raw, 60)
    .replace(/[₹,\s]/g, '')
    .replace(/^(rs\.?|inr)/i, '');
  if (!s) return NaN;
  return Number(s);
}

/**
 * Generates an Expenditure Entry Excel (.xlsx) workbook with:
 * - Sheet 1 ("Expenditures"): Formatted headers + sample rows prefilled with NGO's existing project/grant if available
 * - Sheet 2 ("Reference_Lists"): Active Projects, Grants, Budget Heads, Villages, and Payment Modes
 */
export function buildExpenditureTemplateWorkbook(
  context: ExpenditureTemplateContext = {}
): XLSX.WorkBook {
  const todayDmy = formatDateDDMMYYYY(new Date());
  const firstProj = context.projects?.[0];
  const firstGrant = context.grants?.[0];
  const firstVillage = context.villages?.[0];

  const sampleRows: Record<string, string | number>[] = [
    {
      'Project Code / Name *': firstProj?.code || 'PRJ-001',
      'Grant Name (Optional)': firstGrant?.name || '',
      'Budget Head *': firstGrant?.budgetHead || context.budgetHeads?.[0] || 'Program Operations',
      'Village Name (Optional)': firstVillage?.name || '',
      'Voucher No *': 'VCH-2026-001',
      'Date (DD/MM/YYYY) *': todayDmy,
      'Amount (INR) *': 15000,
      'Payment Mode': 'NEFT_RTGS',
      'Vendor / Payee': 'Sample Vendor Pvt Ltd',
      'Status (DRAFT/SUBMITTED/APPROVED/PAID)': 'SUBMITTED',
      Remarks: 'Sample row — replace with your NGO expenditure vouchers',
    },
  ];

  const wsMain = XLSX.utils.json_to_sheet(sampleRows, {
    header: [...EXPENDITURE_TEMPLATE_HEADERS],
  });
  wsMain['!cols'] = [
    { wch: 24 },
    { wch: 28 },
    { wch: 24 },
    { wch: 22 },
    { wch: 18 },
    { wch: 20 },
    { wch: 16 },
    { wch: 16 },
    { wch: 24 },
    { wch: 30 },
    { wch: 36 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsMain, 'Expenditures');

  // Sheet 2: Reference lists so NGO accountants can copy exact Project Codes, Grants, Villages, and Payment Modes
  const maxRefRows = Math.max(
    context.projects?.length ?? 0,
    context.grants?.length ?? 0,
    context.villages?.length ?? 0,
    VALID_PAYMENT_MODES.length,
    1
  );
  const refRows: Record<string, string>[] = [];
  for (let i = 0; i < maxRefRows; i++) {
    const p = context.projects?.[i];
    const g = context.grants?.[i];
    const v = context.villages?.[i];
    refRows.push({
      'Active Project Code': p?.code ?? '',
      'Project Name': p?.name ?? '',
      'Active Grant Name': g?.name ?? '',
      'Grant Budget Head': g?.budgetHead ?? '',
      'Village Name': v?.name ?? '',
      'District / Taluka': v ? [v.districtName, v.talukaName].filter(Boolean).join(' / ') : '',
      'Allowed Payment Modes': VALID_PAYMENT_MODES[i] ?? '',
      'Allowed Status': VALID_IMPORT_STATUSES[i] ?? '',
    });
  }
  const wsRef = XLSX.utils.json_to_sheet(refRows);
  wsRef['!cols'] = [
    { wch: 20 },
    { wch: 28 },
    { wch: 28 },
    { wch: 24 },
    { wch: 20 },
    { wch: 24 },
    { wch: 22 },
    { wch: 18 },
  ];
  XLSX.utils.book_append_sheet(wb, wsRef, 'Reference_Lists');

  return wb;
}

export function downloadExpenditureTemplate(context: ExpenditureTemplateContext = {}): void {
  const wb = buildExpenditureTemplateWorkbook(context);
  XLSX.writeFile(wb, `impactmis-expenditure-entry-template.xlsx`);
}

/**
 * Parses an uploaded .xlsx, .xls, or .csv ArrayBuffer into validated Expenditure rows.
 */
export function parseExpenditureExcelBuffer(buffer: ArrayBuffer | Uint8Array): ParsedExpenditureWorkbook {
  const wb = XLSX.read(buffer, { type: 'array', cellDates: false });
  const preferredSheet =
    wb.SheetNames.find((n) => /expenditure|voucher|expense|ledger/i.test(n)) ?? wb.SheetNames[0];

  if (!preferredSheet) {
    return { rows: [], errors: [{ rowNumber: 1, message: 'Workbook has no readable sheets.' }] };
  }

  const sheet = wb.Sheets[preferredSheet];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: true,
  });

  const rows: ParsedExpenditureRow[] = [];
  const errors: ExpenditureParseError[] = [];

  rawRows.forEach((raw, idx) => {
    const rowNumber = idx + 2; // 1-indexed header + row offset

    // Ignore completely blank rows
    const hasAnyValue = Object.values(raw).some((v) => cleanStr(v) !== '');
    if (!hasAnyValue) return;

    const projectCodeOrName = cleanStr(
      pickCell(raw, ['Project Code / Name *', 'Project Code', 'Project Name', 'Project']),
      160
    );
    const grantName = cleanStr(
      pickCell(raw, ['Grant Name (Optional)', 'Grant Name', 'Grant & Donor', 'Grant']),
      180
    );
    const budgetHead = cleanStr(
      pickCell(raw, ['Budget Head *', 'Budget Head', 'Category', 'Expense Head']),
      160
    );
    const villageName = cleanStr(
      pickCell(raw, ['Village Name (Optional)', 'Village Name', 'Allocated Village', 'Village']),
      120
    );
    const voucherNumber = cleanStr(
      pickCell(raw, ['Voucher No *', 'Voucher No.', 'Voucher No', 'Voucher Number', 'Voucher']),
      80
    );
    const rawDate = pickCell(raw, [
      'Date (DD/MM/YYYY) *',
      'Transaction Date',
      'Voucher Date',
      'Expenditure Date',
      'Date',
    ]);
    const rawAmount = pickCell(raw, ['Amount (INR) *', 'Amount (INR)', 'Amount', 'Expenditure Amount']);
    const rawMode = pickCell(raw, ['Payment Mode', 'Mode of Payment', 'Mode']);
    const vendorOrDonor = cleanStr(
      pickCell(raw, ['Vendor / Payee', 'Vendor', 'Payee', 'Party Name']),
      180
    );
    const rawStatus = pickCell(raw, [
      'Status (DRAFT/SUBMITTED/APPROVED/PAID)',
      'Workflow Status',
      'Status',
    ]);
    const remarks = cleanStr(pickCell(raw, ['Remarks', 'Description', 'Narration', 'Notes']), 500);

    const rowIssues: string[] = [];

    if (!projectCodeOrName && !grantName) {
      rowIssues.push('Project Code/Name (or Grant Name) is required');
    }
    if (!budgetHead && !grantName) {
      rowIssues.push('Budget Head is required');
    }

    const amount = parseAmountINR(rawAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      rowIssues.push(`Amount must be a positive number (got "${cleanStr(rawAmount, 30)}")`);
    } else if (amount > 1_000_000_000_000) {
      rowIssues.push('Amount exceeds maximum allowed limit');
    }

    const isoDate = parseFlexibleDateToISO(rawDate, '');
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
      rowIssues.push(
        `Valid Date in DD/MM/YYYY format is required (got "${cleanStr(rawDate, 30)}")`
      );
    }

    if (rowIssues.length > 0) {
      errors.push({ rowNumber, message: rowIssues.join('; ') });
      return;
    }

    rows.push({
      rowNumber,
      projectCodeOrName,
      grantName,
      budgetHead,
      villageName,
      voucherNumber,
      transactionDate: isoDate,
      amount: Math.round(amount * 100) / 100,
      paymentMode: normalizePaymentMode(rawMode),
      vendorOrDonor,
      status: normalizeImportStatus(rawStatus),
      remarks,
    });
  });

  return { rows, errors };
}

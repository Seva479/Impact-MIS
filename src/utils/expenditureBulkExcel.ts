import * as XLSX from 'xlsx';
import { formatDateDDMMYYYY, parseFlexibleDateToISO } from './dateFormat';
import {
  UC_CATEGORIES,
  classifyUcCategory,
  type UcCategoryKey,
} from './ucExcelGenerator';

export type FinanceEntryType = 'EXPENDITURE' | 'FUND_GRANT' | 'INCOME';
export type ExpenditurePaymentMode = 'NEFT_RTGS' | 'PFMS' | 'UPI' | 'CHEQUE' | 'CASH';
export type ExpenditureImportStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PAID';

export interface ExpenditureTemplateContext {
  projects?: { code: string; name: string }[];
  grants?: { name: string; donorName?: string; budgetHead: string; projectName?: string }[];
  villages?: { name: string; districtName?: string; talukaName?: string }[];
  budgetHeads?: string[];
  ucBudgetHeads?: { name: string; ucCategory: UcCategoryKey }[];
}

export interface ParsedExpenditureRow {
  rowNumber: number;
  entryType: FinanceEntryType;
  projectCodeOrName: string;
  grantName: string;
  ucCategory: UcCategoryKey;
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

export const VALID_ENTRY_TYPES: readonly FinanceEntryType[] = [
  'EXPENDITURE',
  'FUND_GRANT',
  'INCOME',
];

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
  'Entry Type (EXPENDITURE/GRANT/INCOME)',
  'Project Code / Name *',
  'Grant Name (Optional)',
  'UC Budget Head Category',
  'Budget Head *',
  'Village Name (Optional)',
  'Voucher No *',
  'Date (DD/MM/YYYY) *',
  'Amount (INR) *',
  'Payment Mode',
  'Vendor / Donor / Payee',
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

export function normalizeEntryType(raw: unknown): FinanceEntryType {
  const s = cleanStr(raw, 40)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
  if (!s) return 'EXPENDITURE';
  if (s === 'INCOME' || s === 'DONATION' || s === 'INTEREST' || s === 'LOCAL_INCOME' || s === 'RECEIPT') {
    return 'INCOME';
  }
  if (s === 'GRANT' || s === 'FUND_GRANT' || s === 'GRANT_RECEIPT' || s === 'TRANCHE' || s === 'FUNDS') {
    return 'FUND_GRANT';
  }
  return 'EXPENDITURE';
}

const VALID_UC_KEYS = new Set<UcCategoryKey>(UC_CATEGORIES.map((c) => c.key));

export function normalizeUcCategory(raw: unknown, fallbackText = ''): UcCategoryKey {
  const s = cleanStr(raw, 120);
  if (!s) {
    return classifyUcCategory(fallbackText);
  }
  const upper = s.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  if (VALID_UC_KEYS.has(upper as UcCategoryKey)) {
    return upper as UcCategoryKey;
  }
  const lower = s.toLowerCase();
  if (/^1a\b/.test(lower)) return 'SALARY_PROGRAM';
  if (/^1b\b/.test(lower)) return 'SALARY_ADMIN';
  if (/^2\b/.test(lower)) return 'CAPEX';
  if (/^3\b/.test(lower)) return 'TRAVEL';
  if (/^4\b/.test(lower)) return 'PROGRAM';
  if (/^5\b/.test(lower)) return 'ADMIN';
  return classifyUcCategory(s || fallbackText);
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
 * Generates a Finance Entry Excel (.xlsx) workbook supporting Expenditure, Grant, and Income entries with UC Budget Heads:
 * - Sheet 1 ("Expenditures"): Formatted headers + sample row prefilled with NGO's existing project/grant if available
 * - Sheet 2 ("Reference_Lists"): Active Projects, Grants, UC Categories, Custom UC Heads, Villages, and Payment Modes
 */
export function buildExpenditureTemplateWorkbook(
  context: ExpenditureTemplateContext = {}
): XLSX.WorkBook {
  const todayDmy = formatDateDDMMYYYY(new Date());
  const firstProj = context.projects?.[0];
  const firstGrant = context.grants?.[0];
  const firstVillage = context.villages?.[0];
  const sampleHead = firstGrant?.budgetHead || context.budgetHeads?.[0] || 'Program Operations';
  const sampleUcKey = classifyUcCategory(sampleHead);
  const sampleUcLabel =
    UC_CATEGORIES.find((c) => c.key === sampleUcKey)?.label ?? '4. Program expenses';

  const sampleRows: Record<string, string | number>[] = [
    {
      'Entry Type (EXPENDITURE/GRANT/INCOME)': 'EXPENDITURE',
      'Project Code / Name *': firstProj?.code || 'PRJ-001',
      'Grant Name (Optional)': firstGrant?.name || '',
      'UC Budget Head Category': sampleUcLabel,
      'Budget Head *': sampleHead,
      'Village Name (Optional)': firstVillage?.name || '',
      'Voucher No *': 'VCH-2026-001',
      'Date (DD/MM/YYYY) *': todayDmy,
      'Amount (INR) *': 15000,
      'Payment Mode': 'NEFT_RTGS',
      'Vendor / Donor / Payee': 'Sample Vendor Pvt Ltd',
      'Status (DRAFT/SUBMITTED/APPROVED/PAID)': 'SUBMITTED',
      Remarks: 'Sample row — use EXPENDITURE, GRANT, or INCOME in Entry Type column',
    },
  ];

  const wsMain = XLSX.utils.json_to_sheet(sampleRows, {
    header: [...EXPENDITURE_TEMPLATE_HEADERS],
  });
  wsMain['!cols'] = [
    { wch: 30 },
    { wch: 24 },
    { wch: 28 },
    { wch: 34 },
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

  // Sheet 2: Reference lists so NGO accountants can copy exact Project Codes, Grants, UC Categories, and Villages
  const maxRefRows = Math.max(
    context.projects?.length ?? 0,
    context.grants?.length ?? 0,
    context.villages?.length ?? 0,
    context.ucBudgetHeads?.length ?? 0,
    UC_CATEGORIES.length,
    VALID_PAYMENT_MODES.length,
    1
  );
  const refRows: Record<string, string>[] = [];
  for (let i = 0; i < maxRefRows; i++) {
    const p = context.projects?.[i];
    const g = context.grants?.[i];
    const v = context.villages?.[i];
    const uc = UC_CATEGORIES[i];
    const customHead = context.ucBudgetHeads?.[i];
    refRows.push({
      'Allowed Entry Types': ['EXPENDITURE', 'GRANT', 'INCOME'][i] ?? '',
      'UC Budget Head Categories': uc?.label ?? '',
      'Saved UC Budget Heads': customHead ? `${customHead.name} (${customHead.ucCategory})` : '',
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
    { wch: 36 },
    { wch: 32 },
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
  XLSX.writeFile(wb, `impactmis-finance-entry-template.xlsx`);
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

    const rawEntryType = pickCell(raw, [
      'Entry Type (EXPENDITURE/GRANT/INCOME)',
      'Entry Type',
      'Transaction Type',
      'Type',
    ]);
    const projectCodeOrName = cleanStr(
      pickCell(raw, ['Project Code / Name *', 'Project Code', 'Project Name', 'Project']),
      160
    );
    const grantName = cleanStr(
      pickCell(raw, ['Grant Name (Optional)', 'Grant Name', 'Grant & Donor', 'Grant']),
      180
    );
    const rawUcCategory = pickCell(raw, [
      'UC Budget Head Category',
      'UC Category',
      'UC Head',
      'UC Budget Head',
    ]);
    const budgetHead = cleanStr(
      pickCell(raw, ['Budget Head *', 'Budget Head', 'Expense Head', 'Category']),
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
      pickCell(raw, ['Vendor / Donor / Payee', 'Vendor / Payee', 'Vendor', 'Donor', 'Payee', 'Party Name']),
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
      entryType: normalizeEntryType(rawEntryType),
      projectCodeOrName,
      grantName,
      ucCategory: normalizeUcCategory(rawUcCategory, budgetHead),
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

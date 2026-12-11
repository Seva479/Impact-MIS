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
export type ApprovalUpdateStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PAID' | 'REJECTED';
export type GrantFundType = 'RESTRICTED' | 'UNRESTRICTED';
export type GrantImportStatus = 'ACTIVE' | 'CLOSED';

export interface ExpenditureTemplateContext {
  projects?: { code: string; name: string }[];
  grants?: { name: string; donorName?: string; budgetHead: string; projectName?: string }[];
  districts?: { name: string; state?: string | null }[];
  villages?: { name: string; districtName?: string; talukaName?: string }[];
  approvers?: { fullName: string; email?: string; role?: string }[];
  budgetHeads?: string[];
  ucBudgetHeads?: { name: string; ucCategory: UcCategoryKey }[];
}

export interface ParsedGrantConfigRow {
  rowNumber: number;
  name: string;
  donorName: string;
  ucCategory: UcCategoryKey;
  budgetHead: string;
  fundType: GrantFundType;
  sanctionedAmount: number;
  periodStart: string; // canonical YYYY-MM-DD
  periodEnd: string; // canonical YYYY-MM-DD
  projectCodeOrName: string;
  districtName: string;
  villageName: string;
  status: GrantImportStatus;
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
  approverEmail: string;
  remarks: string;
}

export interface ParsedApprovalUpdateRow {
  rowNumber: number;
  voucherNumber: string;
  status: ApprovalUpdateStatus;
  approverEmail: string;
  remarks: string;
}

export interface ExpenditureParseError {
  sheetName?: string;
  rowNumber: number;
  message: string;
}

export interface ParsedExpenditureWorkbook {
  grantRows: ParsedGrantConfigRow[];
  rows: ParsedExpenditureRow[];
  approvalUpdates: ParsedApprovalUpdateRow[];
  errors: ExpenditureParseError[];
}

export const SHEET_GRANT_MASTER_CONFIG = '1_Grant_Master_Config';
export const SHEET_FINANCE_ENTRIES = '2_Finance_Entries_Ledger';
export const SHEET_LEDGER_APPROVALS = '3_Ledger_Approvals_Update';
export const SHEET_REFERENCE_LISTS = '4_Reference_Lists';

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

export const VALID_APPROVAL_UPDATE_STATUSES: readonly ApprovalUpdateStatus[] = [
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'PAID',
  'REJECTED',
];

export const GRANT_CONFIG_TEMPLATE_HEADERS = [
  'Grant Name *',
  'Donor Name *',
  'UC Budget Head Category',
  'Budget Head *',
  'Fund Type (RESTRICTED/UNRESTRICTED)',
  'Sanctioned Amount (INR) *',
  'Period Start (DD/MM/YYYY) *',
  'Period End (DD/MM/YYYY) *',
  'Project Code / Name *',
  'District (Optional)',
  'Village (Optional)',
  'Grant Status (ACTIVE/CLOSED)',
] as const;

export const EXPENDITURE_TEMPLATE_HEADERS = [
  'Entry Type (EXPENDITURE/GRANT/INCOME) *',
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
  'Approval Status (DRAFT/SUBMITTED/APPROVED/PAID)',
  'Approver Email (Optional)',
  'Remarks',
] as const;

export const APPROVAL_UPDATE_TEMPLATE_HEADERS = [
  'Voucher No *',
  'New Approval Status (DRAFT/SUBMITTED/APPROVED/PAID/REJECTED) *',
  'Approver Email (Optional)',
  'Approval Remarks',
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
  if (
    s === 'INCOME' ||
    s === 'DONATION' ||
    s === 'INTEREST' ||
    s === 'LOCAL_INCOME' ||
    s === 'RECEIPT'
  ) {
    return 'INCOME';
  }
  if (
    s === 'GRANT' ||
    s === 'FUND_GRANT' ||
    s === 'GRANT_RECEIPT' ||
    s === 'TRANCHE' ||
    s === 'FUNDS'
  ) {
    return 'FUND_GRANT';
  }
  return 'EXPENDITURE';
}

export function normalizeFundType(raw: unknown): GrantFundType {
  const s = cleanStr(raw, 40)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
  if (s === 'UNRESTRICTED' || s === 'GENERAL' || s === 'CORE') {
    return 'UNRESTRICTED';
  }
  return 'RESTRICTED';
}

export function normalizeGrantStatus(raw: unknown): GrantImportStatus {
  const s = cleanStr(raw, 30).toUpperCase();
  if (s === 'CLOSED' || s === 'COMPLETED' || s === 'INACTIVE') {
    return 'CLOSED';
  }
  return 'ACTIVE';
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
  if (/^1c\b/.test(lower)) return 'TDS_DEDUCTION';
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
  if (
    s === 'NEFT' ||
    s === 'RTGS' ||
    s === 'NEFT_RTGS' ||
    s === 'BANK' ||
    s === 'BANK_TRANSFER' ||
    s === 'IMPS'
  ) {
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

export function normalizeApprovalUpdateStatus(raw: unknown): ApprovalUpdateStatus | null {
  const s = cleanStr(raw, 30).toUpperCase();
  if (
    s === 'DRAFT' ||
    s === 'SUBMITTED' ||
    s === 'APPROVED' ||
    s === 'PAID' ||
    s === 'REJECTED'
  ) {
    return s;
  }
  return null;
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
 * Generates the unified 3-in-1 Finance & Grants Excel (.xlsx) workbook covering:
 * - Sheet 1 ("1_Grant_Master_Config"): Configure / bulk-upload Grants & Donor sanctions
 * - Sheet 2 ("2_Finance_Entries_Ledger"): Expenditure Default Form entries (EXPENDITURE / GRANT / INCOME + UC Budget Head + Approval Status)
 * - Sheet 3 ("3_Ledger_Approvals_Update"): Batch Ledger & Approvals workflow status updates by Voucher No
 * - Sheet 4 ("4_Reference_Lists"): Live Projects, Grants, UC Categories, Custom UC Heads, Approvers, Districts, Villages, and Payment Modes
 */
export function buildExpenditureTemplateWorkbook(
  context: ExpenditureTemplateContext = {}
): XLSX.WorkBook {
  const todayDmy = formatDateDDMMYYYY(new Date());
  const firstProj = context.projects?.[0];
  const firstGrant = context.grants?.[0];
  const firstVillage = context.villages?.[0];
  const firstDistrict = context.districts?.[0];
  const firstApprover = context.approvers?.[0];
  const sampleHead = firstGrant?.budgetHead || context.budgetHeads?.[0] || 'Program Operations';
  const sampleUcKey = classifyUcCategory(sampleHead);
  const sampleUcLabel =
    UC_CATEGORIES.find((c) => c.key === sampleUcKey)?.label ?? '4. Program expenses';
  const sampleGrantName = firstGrant?.name || 'Sample Donor Grant FY26-27';
  const sampleProjectCode = firstProj?.code || 'PRJ-001';
  const sampleApproverEmail = firstApprover?.email || '';

  const wb = XLSX.utils.book_new();

  // Sheet 1: Grant Master Config
  const grantSampleRows: Record<string, string | number>[] = [
    {
      'Grant Name *': sampleGrantName,
      'Donor Name *': firstGrant?.donorName || 'Sample CSR Foundation',
      'UC Budget Head Category': sampleUcLabel,
      'Budget Head *': sampleHead,
      'Fund Type (RESTRICTED/UNRESTRICTED)': 'RESTRICTED',
      'Sanctioned Amount (INR) *': 500000,
      'Period Start (DD/MM/YYYY) *': '01/04/2026',
      'Period End (DD/MM/YYYY) *': '31/03/2027',
      'Project Code / Name *': sampleProjectCode,
      'District (Optional)': firstVillage?.districtName || firstDistrict?.name || '',
      'Village (Optional)': firstVillage?.name || '',
      'Grant Status (ACTIVE/CLOSED)': 'ACTIVE',
    },
  ];
  const wsGrants = XLSX.utils.json_to_sheet(grantSampleRows, {
    header: [...GRANT_CONFIG_TEMPLATE_HEADERS],
  });
  wsGrants['!cols'] = [
    { wch: 30 },
    { wch: 24 },
    { wch: 34 },
    { wch: 24 },
    { wch: 30 },
    { wch: 22 },
    { wch: 22 },
    { wch: 22 },
    { wch: 24 },
    { wch: 20 },
    { wch: 20 },
    { wch: 24 },
  ];
  XLSX.utils.book_append_sheet(wb, wsGrants, SHEET_GRANT_MASTER_CONFIG);

  // Sheet 2: Finance Entries (Expenditure Default Form + Initial Approval Status)
  const entrySampleRows: Record<string, string | number>[] = [
    {
      'Entry Type (EXPENDITURE/GRANT/INCOME) *': 'EXPENDITURE',
      'Project Code / Name *': sampleProjectCode,
      'Grant Name (Optional)': sampleGrantName,
      'UC Budget Head Category': sampleUcLabel,
      'Budget Head *': sampleHead,
      'Village Name (Optional)': firstVillage?.name || '',
      'Voucher No *': 'VCH-2026-001',
      'Date (DD/MM/YYYY) *': todayDmy,
      'Amount (INR) *': 15000,
      'Payment Mode': 'NEFT_RTGS',
      'Vendor / Donor / Payee': 'Sample Vendor Pvt Ltd',
      'Approval Status (DRAFT/SUBMITTED/APPROVED/PAID)': 'SUBMITTED',
      'Approver Email (Optional)': sampleApproverEmail,
      Remarks: 'Sample Expenditure voucher — edit or replace with your entries',
    },
    {
      'Entry Type (EXPENDITURE/GRANT/INCOME) *': 'GRANT',
      'Project Code / Name *': sampleProjectCode,
      'Grant Name (Optional)': sampleGrantName,
      'UC Budget Head Category': sampleUcLabel,
      'Budget Head *': sampleHead,
      'Village Name (Optional)': firstVillage?.name || '',
      'Voucher No *': 'GRT-2026-001',
      'Date (DD/MM/YYYY) *': todayDmy,
      'Amount (INR) *': 250000,
      'Payment Mode': 'PFMS',
      'Vendor / Donor / Payee': firstGrant?.donorName || 'Sample CSR Foundation',
      'Approval Status (DRAFT/SUBMITTED/APPROVED/PAID)': 'APPROVED',
      'Approver Email (Optional)': sampleApproverEmail,
      Remarks: 'Sample Grant tranche receipt linked to Grant Master Config',
    },
    {
      'Entry Type (EXPENDITURE/GRANT/INCOME) *': 'INCOME',
      'Project Code / Name *': sampleProjectCode,
      'Grant Name (Optional)': '',
      'UC Budget Head Category': '5. Administration cost',
      'Budget Head *': 'Bank Interest / Local Donation',
      'Village Name (Optional)': '',
      'Voucher No *': 'INC-2026-001',
      'Date (DD/MM/YYYY) *': todayDmy,
      'Amount (INR) *': 12500,
      'Payment Mode': 'NEFT_RTGS',
      'Vendor / Donor / Payee': 'Local Donor / Bank Interest',
      'Approval Status (DRAFT/SUBMITTED/APPROVED/PAID)': 'PAID',
      'Approver Email (Optional)': sampleApproverEmail,
      Remarks: 'Sample Unrestricted Income entry',
    },
  ];

  const wsMain = XLSX.utils.json_to_sheet(entrySampleRows, {
    header: [...EXPENDITURE_TEMPLATE_HEADERS],
  });
  wsMain['!cols'] = [
    { wch: 32 },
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
    { wch: 34 },
    { wch: 26 },
    { wch: 36 },
  ];
  XLSX.utils.book_append_sheet(wb, wsMain, SHEET_FINANCE_ENTRIES);

  // Sheet 3: Ledger & Approvals Batch Status Updates
  const approvalSampleRows: Record<string, string>[] = [
    {
      'Voucher No *': 'VCH-2026-001',
      'New Approval Status (DRAFT/SUBMITTED/APPROVED/PAID/REJECTED) *': 'APPROVED',
      'Approver Email (Optional)': sampleApproverEmail,
      'Approval Remarks': 'Verified bills and approved for disbursement',
    },
  ];
  const wsApprovals = XLSX.utils.json_to_sheet(approvalSampleRows, {
    header: [...APPROVAL_UPDATE_TEMPLATE_HEADERS],
  });
  wsApprovals['!cols'] = [{ wch: 20 }, { wch: 46 }, { wch: 28 }, { wch: 40 }];
  XLSX.utils.book_append_sheet(wb, wsApprovals, SHEET_LEDGER_APPROVALS);

  // Sheet 4: Reference Lists
  const maxRefRows = Math.max(
    context.projects?.length ?? 0,
    context.grants?.length ?? 0,
    context.districts?.length ?? 0,
    context.villages?.length ?? 0,
    context.approvers?.length ?? 0,
    context.ucBudgetHeads?.length ?? 0,
    UC_CATEGORIES.length,
    VALID_PAYMENT_MODES.length,
    VALID_APPROVAL_UPDATE_STATUSES.length,
    1
  );
  const refRows: Record<string, string>[] = [];
  for (let i = 0; i < maxRefRows; i++) {
    const p = context.projects?.[i];
    const g = context.grants?.[i];
    const d = context.districts?.[i];
    const v = context.villages?.[i];
    const a = context.approvers?.[i];
    const uc = UC_CATEGORIES[i];
    const customHead = context.ucBudgetHeads?.[i];
    refRows.push({
      'Allowed Entry Types': ['EXPENDITURE', 'GRANT', 'INCOME'][i] ?? '',
      'Allowed Fund Types': ['RESTRICTED', 'UNRESTRICTED'][i] ?? '',
      'Allowed Approval Statuses': VALID_APPROVAL_UPDATE_STATUSES[i] ?? '',
      'UC Budget Head Categories': uc?.label ?? '',
      'Saved UC Budget Heads': customHead ? `${customHead.name} (${customHead.ucCategory})` : '',
      'Active Project Code': p?.code ?? '',
      'Project Name': p?.name ?? '',
      'Active Grant Name': g?.name ?? '',
      'Grant Budget Head': g?.budgetHead ?? '',
      'District Name': d?.name ?? '',
      'Village Name': v?.name ?? '',
      'District / Taluka': v ? [v.districtName, v.talukaName].filter(Boolean).join(' / ') : '',
      'Approver Email': a?.email ?? '',
      'Approver Name': a?.fullName ?? '',
      'Allowed Payment Modes': VALID_PAYMENT_MODES[i] ?? '',
    });
  }
  const wsRef = XLSX.utils.json_to_sheet(refRows);
  wsRef['!cols'] = [
    { wch: 20 },
    { wch: 20 },
    { wch: 24 },
    { wch: 36 },
    { wch: 32 },
    { wch: 20 },
    { wch: 28 },
    { wch: 28 },
    { wch: 24 },
    { wch: 18 },
    { wch: 20 },
    { wch: 24 },
    { wch: 26 },
    { wch: 22 },
    { wch: 20 },
  ];
  XLSX.utils.book_append_sheet(wb, wsRef, SHEET_REFERENCE_LISTS);

  return wb;
}

export function downloadExpenditureTemplate(context: ExpenditureTemplateContext = {}): void {
  const wb = buildExpenditureTemplateWorkbook(context);
  XLSX.writeFile(wb, `impactmis-finance-master-template.xlsx`);
}

function parseGrantConfigSheet(
  sheet: XLSX.WorkSheet,
  sheetName: string,
  errors: ExpenditureParseError[]
): ParsedGrantConfigRow[] {
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: true,
  });
  const grantRows: ParsedGrantConfigRow[] = [];

  rawRows.forEach((raw, idx) => {
    const rowNumber = idx + 2;
    const hasAnyValue = Object.values(raw).some((v) => cleanStr(v) !== '');
    if (!hasAnyValue) return;

    const name = cleanStr(pickCell(raw, ['Grant Name *', 'Grant Name', 'Grant Title']), 180);
    const donorName = cleanStr(pickCell(raw, ['Donor Name *', 'Donor Name', 'Donor', 'Funding Agency']), 180);
    const rawUcCategory = pickCell(raw, ['UC Budget Head Category', 'UC Category', 'UC Head']);
    const budgetHead = cleanStr(pickCell(raw, ['Budget Head *', 'Budget Head', 'Primary Budget Head']), 160);
    const rawFundType = pickCell(raw, ['Fund Type (RESTRICTED/UNRESTRICTED)', 'Fund Type']);
    const rawAmount = pickCell(raw, ['Sanctioned Amount (INR) *', 'Sanctioned Amount', 'Grant Amount', 'Amount']);
    const rawStart = pickCell(raw, ['Period Start (DD/MM/YYYY) *', 'Period Start', 'Start Date']);
    const rawEnd = pickCell(raw, ['Period End (DD/MM/YYYY) *', 'Period End', 'End Date']);
    const projectCodeOrName = cleanStr(
      pickCell(raw, ['Project Code / Name *', 'Project Code', 'Project Name', 'Project']),
      160
    );
    const districtName = cleanStr(pickCell(raw, ['District (Optional)', 'District Name', 'District']), 120);
    const villageName = cleanStr(pickCell(raw, ['Village (Optional)', 'Village Name', 'Village']), 120);
    const rawGrantStatus = pickCell(raw, ['Grant Status (ACTIVE/CLOSED)', 'Grant Status', 'Status']);

    const rowIssues: string[] = [];
    if (!name) rowIssues.push('Grant Name is required');
    if (!donorName) rowIssues.push('Donor Name is required');
    if (!budgetHead) rowIssues.push('Budget Head is required');
    if (!projectCodeOrName) rowIssues.push('Project Code/Name is required');

    const sanctionedAmount = parseAmountINR(rawAmount);
    if (!Number.isFinite(sanctionedAmount) || sanctionedAmount <= 0) {
      rowIssues.push(`Sanctioned Amount must be a positive number (got "${cleanStr(rawAmount, 30)}")`);
    } else if (sanctionedAmount > 1_000_000_000_000) {
      rowIssues.push('Sanctioned Amount exceeds maximum allowed limit');
    }

    const periodStart = parseFlexibleDateToISO(rawStart, '');
    if (!periodStart || !/^\d{4}-\d{2}-\d{2}$/.test(periodStart)) {
      rowIssues.push(`Period Start in DD/MM/YYYY is required (got "${cleanStr(rawStart, 30)}")`);
    }
    const periodEnd = parseFlexibleDateToISO(rawEnd, '');
    if (!periodEnd || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) {
      rowIssues.push(`Period End in DD/MM/YYYY is required (got "${cleanStr(rawEnd, 30)}")`);
    }
    if (periodStart && periodEnd && periodEnd < periodStart) {
      rowIssues.push('Period End must be on or after Period Start');
    }

    if (rowIssues.length > 0) {
      errors.push({ sheetName, rowNumber, message: rowIssues.join('; ') });
      return;
    }

    grantRows.push({
      rowNumber,
      name,
      donorName,
      ucCategory: normalizeUcCategory(rawUcCategory, budgetHead),
      budgetHead,
      fundType: normalizeFundType(rawFundType),
      sanctionedAmount: Math.round(sanctionedAmount * 100) / 100,
      periodStart,
      periodEnd,
      projectCodeOrName,
      districtName,
      villageName,
      status: normalizeGrantStatus(rawGrantStatus),
    });
  });

  return grantRows;
}

function parseApprovalUpdatesSheet(
  sheet: XLSX.WorkSheet,
  sheetName: string,
  errors: ExpenditureParseError[]
): ParsedApprovalUpdateRow[] {
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: true,
  });
  const updates: ParsedApprovalUpdateRow[] = [];

  rawRows.forEach((raw, idx) => {
    const rowNumber = idx + 2;
    const hasAnyValue = Object.values(raw).some((v) => cleanStr(v) !== '');
    if (!hasAnyValue) return;

    const voucherNumber = cleanStr(
      pickCell(raw, ['Voucher No *', 'Voucher No', 'Voucher Number', 'Voucher']),
      80
    );
    const rawStatus = pickCell(raw, [
      'New Approval Status (DRAFT/SUBMITTED/APPROVED/PAID/REJECTED) *',
      'New Approval Status',
      'Approval Status',
      'Workflow Status',
      'Status',
    ]);
    const approverEmail = cleanStr(
      pickCell(raw, ['Approver Email (Optional)', 'Approver Email', 'Approved By']),
      160
    ).toLowerCase();
    const remarks = cleanStr(
      pickCell(raw, ['Approval Remarks', 'Remarks', 'Notes']),
      400
    );

    const status = normalizeApprovalUpdateStatus(rawStatus);
    const rowIssues: string[] = [];
    if (!voucherNumber) rowIssues.push('Voucher No is required');
    if (!status) {
      rowIssues.push(
        `New Approval Status must be DRAFT, SUBMITTED, APPROVED, PAID, or REJECTED (got "${cleanStr(rawStatus, 30)}")`
      );
    }

    if (rowIssues.length > 0 || !status) {
      errors.push({ sheetName, rowNumber, message: rowIssues.join('; ') });
      return;
    }

    updates.push({
      rowNumber,
      voucherNumber,
      status,
      approverEmail,
      remarks,
    });
  });

  return updates;
}

/**
 * Parses an uploaded .xlsx, .xls, or .csv ArrayBuffer covering:
 * - Sheet 1 (optional): Grant Master Config rows
 * - Sheet 2 (or legacy Expenditures sheet): Finance Entries (EXPENDITURE / GRANT / INCOME + UC Category + Approval Status)
 * - Sheet 3 (optional): Ledger & Approvals batch status updates
 */
export function parseExpenditureExcelBuffer(buffer: ArrayBuffer | Uint8Array): ParsedExpenditureWorkbook {
  const wb = XLSX.read(buffer, { type: 'array', cellDates: false });

  if (wb.SheetNames.length === 0) {
    return {
      grantRows: [],
      rows: [],
      approvalUpdates: [],
      errors: [{ rowNumber: 1, message: 'Workbook has no readable sheets.' }],
    };
  }

  const errors: ExpenditureParseError[] = [];

  // Locate optional Grant Master Config sheet (Sheet 1)
  const grantSheetName = wb.SheetNames.find((n) =>
    /grant[_\s-]*master|grant[_\s-]*config|^grants$/i.test(n)
  );
  const grantRows = grantSheetName
    ? parseGrantConfigSheet(wb.Sheets[grantSheetName], grantSheetName, errors)
    : [];

  // Identify optional Ledger Approvals Update sheet (Sheet 3)
  const approvalSheetName = wb.SheetNames.find(
    (n) =>
      n !== grantSheetName &&
      /approval|ledger[_\s-]*update/i.test(n) &&
      !/reference/i.test(n)
  );

  // Locate Finance Entries / Expenditures sheet (Sheet 2 — supports both new and legacy sheet names)
  const entrySheetName =
    wb.SheetNames.find(
      (n) =>
        n !== grantSheetName &&
        n !== approvalSheetName &&
        !/reference/i.test(n) &&
        /finance[_\s-]*entr|expenditure|voucher|expense|ledger/i.test(n)
    ) ??
    wb.SheetNames.find(
      (n) => n !== grantSheetName && n !== approvalSheetName && !/reference/i.test(n)
    );

  const rows: ParsedExpenditureRow[] = [];

  if (entrySheetName) {
    const sheet = wb.Sheets[entrySheetName];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
      defval: '',
      raw: true,
    });

    rawRows.forEach((raw, idx) => {
      const rowNumber = idx + 2;

      const hasAnyValue = Object.values(raw).some((v) => cleanStr(v) !== '');
      if (!hasAnyValue) return;

      const rawEntryType = pickCell(raw, [
        'Entry Type (EXPENDITURE/GRANT/INCOME) *',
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
        pickCell(raw, [
          'Vendor / Donor / Payee',
          'Vendor / Payee',
          'Vendor',
          'Donor',
          'Payee',
          'Party Name',
        ]),
        180
      );
      const rawStatus = pickCell(raw, [
        'Approval Status (DRAFT/SUBMITTED/APPROVED/PAID)',
        'Status (DRAFT/SUBMITTED/APPROVED/PAID)',
        'Approval Status',
        'Workflow Status',
        'Status',
      ]);
      const approverEmail = cleanStr(
        pickCell(raw, ['Approver Email (Optional)', 'Approver Email', 'Approved By']),
        160
      ).toLowerCase();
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
        errors.push({ sheetName: entrySheetName, rowNumber, message: rowIssues.join('; ') });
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
        approverEmail,
        remarks,
      });
    });
  }

  // Parse Sheet 3 (Ledger Approvals Update) after Sheet 2 so errors follow 1 -> 2 -> 3 sheet order
  const approvalUpdates = approvalSheetName
    ? parseApprovalUpdatesSheet(wb.Sheets[approvalSheetName], approvalSheetName, errors)
    : [];

  return { grantRows, rows, approvalUpdates, errors };
}

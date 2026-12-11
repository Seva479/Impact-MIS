import * as XLSX from 'xlsx';
import { formatDateDDMMYYYY } from './dateFormat.ts';

export type UcCategoryKey =
  | 'SALARY_PROGRAM'
  | 'SALARY_ADMIN'
  | 'TDS_DEDUCTION'
  | 'CAPEX'
  | 'TRAVEL'
  | 'PROGRAM'
  | 'ADMIN';

export interface UcCategoryDefinition {
  key: UcCategoryKey;
  code: string;
  label: string;
  defaultShare: number;
}

export const UC_CATEGORIES: UcCategoryDefinition[] = [
  {
    key: 'SALARY_PROGRAM',
    code: '1a',
    label: '1a. Salaries & Consultancy – Program staff',
    defaultShare: 0.25,
  },
  {
    key: 'SALARY_ADMIN',
    code: '1b',
    label: '1b. Salaries & Consultancy – Admin staff',
    defaultShare: 0.1,
  },
  {
    key: 'TDS_DEDUCTION',
    code: '1c',
    label: '1c. TDS Deduction',
    defaultShare: 0,
  },
  {
    key: 'CAPEX',
    code: '2',
    label: '2. CAPEX',
    defaultShare: 0.12,
  },
  {
    key: 'TRAVEL',
    code: '3',
    label: '3. Travel / Boarding & Lodging',
    defaultShare: 0.08,
  },
  {
    key: 'PROGRAM',
    code: '4',
    label: '4. Program expenses',
    defaultShare: 0.37,
  },
  {
    key: 'ADMIN',
    code: '5',
    label: '5. Administration cost',
    defaultShare: 0.08,
  },
];

export interface UcExpenseItem {
  id: string;
  amount: number;
  transactionDate: string;
  category?: string | null;
  budgetHead?: string | null;
  ucCategory?: UcCategoryKey | null;
  status?: string | null;
}

export interface UcReconciliationInput {
  openingBalance: number;
  fundsReceived: number;
  interestEarned: number;
  cashInHand: number;
  cashAtBank: number;
  fixedDeposits: number;
  advances: number;
  othersPayables: number;
}

export interface UcWorkbookInput {
  ngoName: string;
  grantId: string;
  grantCode: string;
  grantTitle: string;
  donorName: string;
  theme: string;
  periodStart: string;
  periodEnd: string;
  sanctionedAmount: number;
  categoryBudgets?: Partial<Record<UcCategoryKey, number>>;
  expenses: UcExpenseItem[];
  reconciliation: UcReconciliationInput;
  asOfDate?: string;
}

export interface UcLineRow {
  key: UcCategoryKey | 'TOTAL';
  label: string;
  budget: number | '-';
  actual: number | '-';
  variance: number | '-';
  pctUtilized: number | '-';
  cumulativeBudget?: number | '-';
  cumulativeActual?: number | '-';
  cumulativePct?: number | '-';
  comment: string;
}

export interface UcYearSheetModel {
  yearIndex: number; // 1..5
  sheetName: string;
  isActive: boolean;
  yearPeriodLabel: string;
  rows: UcLineRow[];
}

export interface UcReconciliationSummary {
  openingBalance: number;
  fundsReceived: number;
  interestEarned: number;
  totalFundsAvailable: number;
  totalExpenditure: number;
  unutilizedFund: number;
  cashInHand: number;
  cashAtBank: number;
  fixedDeposits: number;
  advances: number;
  othersPayables: number;
  totalClosingBalance: number;
  difference: number;
  isReconciled: boolean;
}

export interface UcFinanceChecks {
  overallUtilisationPct: number;
  sanctionedUtilisationPct: number;
  nextTrancheEligibility: string;
  elapsedMonths: number;
  monthlyBurnRate: number;
  monthsManageableWithUnspent: number;
  fdsToAdjust: string;
  liabilitiesOver50PctFlag: string;
}

export interface UcWorkbookModel {
  header: {
    ngoName: string;
    grantId: string;
    grantPeriod: string;
    theme: string;
    grantTitle: string;
    donorName: string;
    durationMonths: number;
    activeYears: number;
    reportMonthYear: string;
  };
  summaryRows: UcLineRow[];
  reconciliation: UcReconciliationSummary;
  financeChecks: UcFinanceChecks;
  yearSheets: UcYearSheetModel[];
  filename: string;
}

export function classifyUcCategory(
  text?: string | null,
  explicit?: UcCategoryKey | null
): UcCategoryKey {
  if (explicit && UC_CATEGORIES.some((c) => c.key === explicit)) {
    return explicit;
  }
  const s = (text || '').toLowerCase();
  if (/\btds\b|tax\s*deduct|withholding\s*tax|section\s*194/i.test(s)) {
    return 'TDS_DEDUCTION';
  }
  if (/capex|equipment|hardware|laptop|solar|vehicle|asset|infrastructure|pump|civil/i.test(s)) {
    return 'CAPEX';
  }
  if (/travel|board|lodg|conveyance|fuel|transport|ta\/da|field visit/i.test(s)) {
    return 'TRAVEL';
  }
  if (/(salary|salaries|consultan|honorarium|stipend|payroll|staff)/i.test(s)) {
    if (/admin|account|finance|office|hr|management/i.test(s)) {
      return 'SALARY_ADMIN';
    }
    return 'SALARY_PROGRAM';
  }
  if (/admin|office|rent|utility|electricity|stationery|audit|bank charge|overhead|misc/i.test(s)) {
    return 'ADMIN';
  }
  return 'PROGRAM';
}

export function computeDurationMonths(periodStart: string, periodEnd: string): number {
  const s = new Date(periodStart);
  const e = new Date(periodEnd);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) {
    return 12;
  }
  const years = e.getUTCFullYear() - s.getUTCFullYear();
  const months = e.getUTCMonth() - s.getUTCMonth();
  const dayBonus = e.getUTCDate() >= s.getUTCDate() ? 1 : 0;
  return Math.max(1, years * 12 + months + dayBonus);
}

export function evaluateUcStatusComment(
  key: UcCategoryKey | 'TOTAL',
  budget: number,
  actual: number,
  pct: number
): string {
  if (budget <= 0 && actual <= 0) return 'No allocation';
  if (key === 'CAPEX') {
    if (pct >= 100) return 'CAPEX fully utilized / review';
    if (pct >= 70 && pct <= 101) return 'Within expected utilization range';
    if (actual > 0) return 'Under-utilized — monitor pacing';
    return 'No expenditure recorded';
  }
  if (pct > 101) return 'Over-budget — variance justification required';
  if (pct >= 70 && pct <= 101) return 'Within expected utilization range';
  if (actual > 0) return 'Under-utilized — monitor pacing';
  return 'No expenditure recorded';
}

export function formatUcFilename(
  ngoName: string,
  grantCodeOrId: string,
  asOfDate?: string
): string {
  const safeNgo =
    (ngoName || 'NGO')
      .trim()
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'NGO';
  const safeGrant =
    (grantCodeOrId || 'GRANT')
      .trim()
      .replace(/[^a-zA-Z0-9-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32) || 'GRANT';

  const d = asOfDate ? new Date(asOfDate) : new Date();
  const validDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const monthNames = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const monthYear = `${monthNames[validDate.getUTCMonth()]}-${validDate.getUTCFullYear()}`;
  return `Fund_Utilization_Report_${safeNgo}_${safeGrant}_${monthYear}.xlsx`;
}

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function resolveYearBucket(periodStart: string, txDate: string, maxYears: number): number {
  const start = new Date(periodStart);
  const tx = new Date(txDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(tx.getTime())) {
    return 1;
  }
  const diffDays = (tx.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
  if (diffDays < 0) return 1;
  const yearIdx = Math.floor(diffDays / 365.25) + 1;
  return Math.min(Math.max(1, yearIdx), Math.max(1, maxYears));
}

export function computeUcWorkbookModel(input: UcWorkbookInput): UcWorkbookModel {
  const durationMonths = computeDurationMonths(input.periodStart, input.periodEnd);
  const activeYears = Math.min(5, Math.max(1, Math.ceil(durationMonths / 12)));
  const sanctioned = Math.max(0, Number(input.sanctionedAmount) || 0);

  // Resolve per-category total budget across grant duration
  const totalCategoryBudget: Record<UcCategoryKey, number> = {
    SALARY_PROGRAM: 0,
    SALARY_ADMIN: 0,
    TDS_DEDUCTION: 0,
    CAPEX: 0,
    TRAVEL: 0,
    PROGRAM: 0,
    ADMIN: 0,
  };
  const hasExplicitBudgets =
    input.categoryBudgets &&
    Object.values(input.categoryBudgets).some((v) => typeof v === 'number' && v > 0);

  if (hasExplicitBudgets) {
    for (const cat of UC_CATEGORIES) {
      totalCategoryBudget[cat.key] = round2(Math.max(0, Number(input.categoryBudgets?.[cat.key]) || 0));
    }
  } else {
    let allocated = 0;
    UC_CATEGORIES.forEach((cat, idx) => {
      if (idx === UC_CATEGORIES.length - 1) {
        totalCategoryBudget[cat.key] = round2(Math.max(0, sanctioned - allocated));
      } else {
        const shareAmt = round2(sanctioned * cat.defaultShare);
        totalCategoryBudget[cat.key] = shareAmt;
        allocated += shareAmt;
      }
    });
  }

  // Bucket actual expenses by year (1..5) and UC category
  const validExpenses = input.expenses.filter(
    (e) =>
      Number(e.amount) > 0 &&
      String(e.status || 'PAID').toUpperCase() !== 'REJECTED'
  );

  const actualByYear: Record<number, Record<UcCategoryKey, number>> = {
    1: { SALARY_PROGRAM: 0, SALARY_ADMIN: 0, TDS_DEDUCTION: 0, CAPEX: 0, TRAVEL: 0, PROGRAM: 0, ADMIN: 0 },
    2: { SALARY_PROGRAM: 0, SALARY_ADMIN: 0, TDS_DEDUCTION: 0, CAPEX: 0, TRAVEL: 0, PROGRAM: 0, ADMIN: 0 },
    3: { SALARY_PROGRAM: 0, SALARY_ADMIN: 0, TDS_DEDUCTION: 0, CAPEX: 0, TRAVEL: 0, PROGRAM: 0, ADMIN: 0 },
    4: { SALARY_PROGRAM: 0, SALARY_ADMIN: 0, TDS_DEDUCTION: 0, CAPEX: 0, TRAVEL: 0, PROGRAM: 0, ADMIN: 0 },
    5: { SALARY_PROGRAM: 0, SALARY_ADMIN: 0, TDS_DEDUCTION: 0, CAPEX: 0, TRAVEL: 0, PROGRAM: 0, ADMIN: 0 },
  };

  for (const exp of validExpenses) {
    const cat = classifyUcCategory(exp.budgetHead || exp.category, exp.ucCategory);
    const yr = resolveYearBucket(input.periodStart, exp.transactionDate, activeYears);
    actualByYear[yr][cat] = round2(actualByYear[yr][cat] + Number(exp.amount));
  }

  // Build Summary rows
  const summaryRows: UcLineRow[] = [];
  let sumBudget = 0;
  let sumActual = 0;

  for (const cat of UC_CATEGORIES) {
    const b = totalCategoryBudget[cat.key];
    const a = round2(
      actualByYear[1][cat.key] +
        actualByYear[2][cat.key] +
        actualByYear[3][cat.key] +
        actualByYear[4][cat.key] +
        actualByYear[5][cat.key]
    );
    const v = round2(b - a);
    const pct = b > 0 ? round2((a / b) * 100) : a > 0 ? 100 : 0;
    sumBudget = round2(sumBudget + b);
    sumActual = round2(sumActual + a);
    summaryRows.push({
      key: cat.key,
      label: cat.label,
      budget: b,
      actual: a,
      variance: v,
      pctUtilized: pct,
      comment: evaluateUcStatusComment(cat.key, b, a, pct),
    });
  }

  const totalPct = sumBudget > 0 ? round2((sumActual / sumBudget) * 100) : sumActual > 0 ? 100 : 0;
  summaryRows.push({
    key: 'TOTAL',
    label: 'Total Expenditure',
    budget: sumBudget,
    actual: sumActual,
    variance: round2(sumBudget - sumActual),
    pctUtilized: totalPct,
    comment: evaluateUcStatusComment('TOTAL', sumBudget, sumActual, totalPct),
  });

  // Build Y1..Y5 sheets (with cumulative columns on Y2..Y5, and "-" on years outside grant duration)
  const runningBudget: Record<UcCategoryKey, number> = {
    SALARY_PROGRAM: 0,
    SALARY_ADMIN: 0,
    TDS_DEDUCTION: 0,
    CAPEX: 0,
    TRAVEL: 0,
    PROGRAM: 0,
    ADMIN: 0,
  };
  const runningActual: Record<UcCategoryKey, number> = {
    SALARY_PROGRAM: 0,
    SALARY_ADMIN: 0,
    TDS_DEDUCTION: 0,
    CAPEX: 0,
    TRAVEL: 0,
    PROGRAM: 0,
    ADMIN: 0,
  };

  const yearSheets: UcYearSheetModel[] = [];
  const startYear = (() => {
    const d = new Date(input.periodStart);
    return Number.isNaN(d.getTime()) ? new Date().getUTCFullYear() : d.getUTCFullYear();
  })();

  for (let yr = 1; yr <= 5; yr++) {
    const isActive = yr <= activeYears;
    const sheetName = `Y${yr} Utilization`;
    const yearPeriodLabel = isActive
      ? `Year ${yr} (${startYear + yr - 1}–${startYear + yr})`
      : `Year ${yr} (Outside Grant Duration)`;

    if (!isActive) {
      const inactiveRows: UcLineRow[] = [
        ...UC_CATEGORIES.map((cat) => ({
          key: cat.key as UcCategoryKey,
          label: cat.label,
          budget: '-' as const,
          actual: '-' as const,
          variance: '-' as const,
          pctUtilized: '-' as const,
          ...(yr >= 2
            ? {
                cumulativeBudget: '-' as const,
                cumulativeActual: '-' as const,
                cumulativePct: '-' as const,
              }
            : {}),
          comment: '-',
        })),
        {
          key: 'TOTAL' as const,
          label: 'Total Expenditure',
          budget: '-' as const,
          actual: '-' as const,
          variance: '-' as const,
          pctUtilized: '-' as const,
          ...(yr >= 2
            ? {
                cumulativeBudget: '-' as const,
                cumulativeActual: '-' as const,
                cumulativePct: '-' as const,
              }
            : {}),
          comment: '-',
        },
      ];
      yearSheets.push({
        yearIndex: yr,
        sheetName,
        isActive: false,
        yearPeriodLabel,
        rows: inactiveRows,
      });
      continue;
    }

    const rows: UcLineRow[] = [];
    let yrTotalBudget = 0;
    let yrTotalActual = 0;
    let cumTotalBudget = 0;
    let cumTotalActual = 0;

    for (const cat of UC_CATEGORIES) {
      const yrBudget =
        yr === activeYears
          ? round2(Math.max(0, totalCategoryBudget[cat.key] - runningBudget[cat.key]))
          : round2(totalCategoryBudget[cat.key] / activeYears);
      const yrActual = actualByYear[yr][cat.key];
      const yrVariance = round2(yrBudget - yrActual);
      const yrPct = yrBudget > 0 ? round2((yrActual / yrBudget) * 100) : yrActual > 0 ? 100 : 0;

      runningBudget[cat.key] = round2(runningBudget[cat.key] + yrBudget);
      runningActual[cat.key] = round2(runningActual[cat.key] + yrActual);

      const cumB = runningBudget[cat.key];
      const cumA = runningActual[cat.key];
      const cumPct = cumB > 0 ? round2((cumA / cumB) * 100) : cumA > 0 ? 100 : 0;

      yrTotalBudget = round2(yrTotalBudget + yrBudget);
      yrTotalActual = round2(yrTotalActual + yrActual);
      cumTotalBudget = round2(cumTotalBudget + cumB);
      cumTotalActual = round2(cumTotalActual + cumA);

      rows.push({
        key: cat.key,
        label: cat.label,
        budget: yrBudget,
        actual: yrActual,
        variance: yrVariance,
        pctUtilized: yrPct,
        ...(yr >= 2
          ? {
              cumulativeBudget: cumB,
              cumulativeActual: cumA,
              cumulativePct: cumPct,
            }
          : {}),
        comment: evaluateUcStatusComment(cat.key, yr >= 2 ? cumB : yrBudget, yr >= 2 ? cumA : yrActual, yr >= 2 ? cumPct : yrPct),
      });
    }

    const yrTotalPct =
      yrTotalBudget > 0 ? round2((yrTotalActual / yrTotalBudget) * 100) : yrTotalActual > 0 ? 100 : 0;
    const cumTotalPct =
      cumTotalBudget > 0
        ? round2((cumTotalActual / cumTotalBudget) * 100)
        : cumTotalActual > 0
          ? 100
          : 0;

    rows.push({
      key: 'TOTAL',
      label: 'Total Expenditure',
      budget: yrTotalBudget,
      actual: yrTotalActual,
      variance: round2(yrTotalBudget - yrTotalActual),
      pctUtilized: yrTotalPct,
      ...(yr >= 2
        ? {
            cumulativeBudget: cumTotalBudget,
            cumulativeActual: cumTotalActual,
            cumulativePct: cumTotalPct,
          }
        : {}),
      comment: evaluateUcStatusComment(
        'TOTAL',
        yr >= 2 ? cumTotalBudget : yrTotalBudget,
        yr >= 2 ? cumTotalActual : yrTotalActual,
        yr >= 2 ? cumTotalPct : yrTotalPct
      ),
    });

    yearSheets.push({
      yearIndex: yr,
      sheetName,
      isActive: true,
      yearPeriodLabel,
      rows,
    });
  }

  // Fund Reconciliation
  const openingBalance = round2(Number(input.reconciliation.openingBalance) || 0);
  const fundsReceived = round2(Number(input.reconciliation.fundsReceived) || 0);
  const interestEarned = round2(Number(input.reconciliation.interestEarned) || 0);
  const totalFundsAvailable = round2(openingBalance + fundsReceived + interestEarned);
  const unutilizedFund = round2(totalFundsAvailable - sumActual);

  const cashInHand = round2(Number(input.reconciliation.cashInHand) || 0);
  const cashAtBank = round2(Number(input.reconciliation.cashAtBank) || 0);
  const fixedDeposits = round2(Number(input.reconciliation.fixedDeposits) || 0);
  const advances = round2(Number(input.reconciliation.advances) || 0);
  const othersPayables = round2(Number(input.reconciliation.othersPayables) || 0);
  const totalClosingBalance = round2(
    cashInHand + cashAtBank + fixedDeposits + advances - othersPayables
  );
  const difference = round2(unutilizedFund - totalClosingBalance);
  const isReconciled = Math.abs(difference) < 1;

  // Overall Checks for Finance
  const asOf = input.asOfDate ? new Date(input.asOfDate) : new Date();
  const startDt = new Date(input.periodStart);
  const rawElapsed =
    Number.isNaN(asOf.getTime()) || Number.isNaN(startDt.getTime()) || asOf < startDt
      ? 1
      : (asOf.getUTCFullYear() - startDt.getUTCFullYear()) * 12 +
        (asOf.getUTCMonth() - startDt.getUTCMonth()) +
        1;
  const elapsedMonths = Math.min(durationMonths, Math.max(1, rawElapsed));

  const overallUtilisationPct =
    totalFundsAvailable > 0 ? round2((sumActual / totalFundsAvailable) * 100) : 0;
  const sanctionedUtilisationPct = sumBudget > 0 ? round2((sumActual / sumBudget) * 100) : 0;
  const monthlyBurnRate = round2(sumActual / elapsedMonths);
  const monthsManageableWithUnspent =
    monthlyBurnRate > 0 ? round2(Math.max(0, unutilizedFund) / monthlyBurnRate) : 0;

  const nextTrancheEligibility =
    overallUtilisationPct >= 70 && isReconciled
      ? 'Eligible (>=70% utilized & reconciled)'
      : !isReconciled
        ? 'Hold — Resolve Fund Reconciliation difference first'
        : `Not Yet Eligible (${overallUtilisationPct}% utilized; 70% threshold required)`;

  const fdsToAdjust =
    fixedDeposits > 0
      ? `Yes — Adjust/liquidate FD of ₹${fixedDeposits.toLocaleString('en-IN')}`
      : 'None (₹0 FD held)';

  const liabilitiesOver50PctFlag =
    othersPayables > 0 && unutilizedFund > 0 && othersPayables > unutilizedFund * 0.5
      ? `WARNING — Liabilities (₹${othersPayables.toLocaleString('en-IN')}) exceed 50% of unspent funds`
      : 'Normal (<= 50% of unspent funds)';

  const d = input.asOfDate ? new Date(input.asOfDate) : new Date();
  const validD = Number.isNaN(d.getTime()) ? new Date() : d;
  const reportMonthYear = validD.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

  return {
    header: {
      ngoName: input.ngoName || 'Partner NGO',
      grantId: input.grantCode || input.grantId,
      grantPeriod: `${formatDateDDMMYYYY(input.periodStart)} to ${formatDateDDMMYYYY(input.periodEnd)}`,
      theme: input.theme || 'Rural Development & Impact',
      grantTitle: input.grantTitle,
      donorName: input.donorName,
      durationMonths,
      activeYears,
      reportMonthYear,
    },
    summaryRows,
    reconciliation: {
      openingBalance,
      fundsReceived,
      interestEarned,
      totalFundsAvailable,
      totalExpenditure: sumActual,
      unutilizedFund,
      cashInHand,
      cashAtBank,
      fixedDeposits,
      advances,
      othersPayables,
      totalClosingBalance,
      difference,
      isReconciled,
    },
    financeChecks: {
      overallUtilisationPct,
      sanctionedUtilisationPct,
      nextTrancheEligibility,
      elapsedMonths,
      monthlyBurnRate,
      monthsManageableWithUnspent,
      fdsToAdjust,
      liabilitiesOver50PctFlag,
    },
    yearSheets,
    filename: formatUcFilename(input.ngoName, input.grantCode || input.grantId, input.asOfDate),
  };
}

export function buildUcExcelWorkbook(input: UcWorkbookInput): {
  workbook: XLSX.WorkBook;
  model: UcWorkbookModel;
} {
  const model = computeUcWorkbookModel(input);
  const wb = XLSX.utils.book_new();

  // --- SHEET 1: Summary ---
  const summaryAoa: (string | number)[][] = [
    ['FUND UTILIZATION CERTIFICATE (UC) — SUMMARY REPORT'],
    ['Name of Partner NGO', model.header.ngoName, '', 'Grant ID', model.header.grantId],
    ['Grant Title', model.header.grantTitle, '', 'Donor', model.header.donorName],
    ['Theme', model.header.theme, '', 'Grant Period', model.header.grantPeriod],
    ['Duration (Months)', model.header.durationMonths, '', 'Reporting Month', model.header.reportMonthYear],
    [],
    ['1. CATEGORY-WISE UTILIZATION SUMMARY (INR)'],
    ['Budget Category', 'Sanctioned Budget (INR)', 'Actual Utilized (INR)', 'Variance (INR)', '% Utilized', 'Status / Comments'],
    ...model.summaryRows.map((r) => [
      r.label,
      r.budget,
      r.actual,
      r.variance,
      typeof r.pctUtilized === 'number' ? `${r.pctUtilized}%` : r.pctUtilized,
      r.comment,
    ]),
    [],
    ['2. FUND RECONCILIATION'],
    ['Particulars', 'Amount (INR)', 'Notes'],
    ['Opening Balance', model.reconciliation.openingBalance, 'Carried forward from prior period'],
    ['Add: Funds Received', model.reconciliation.fundsReceived, 'Grant tranches credited'],
    ['Add: Interest Earned', model.reconciliation.interestEarned, 'Bank / FD interest accrued'],
    ['Total Funds Available', model.reconciliation.totalFundsAvailable, 'Opening + Received + Interest'],
    ['Less: Total Expenditure', model.reconciliation.totalExpenditure, 'As per Category 1a–5 total'],
    ['Unutilized Fund (A)', model.reconciliation.unutilizedFund, 'Total Funds Available - Expenditure'],
    [],
    ['Closing Balance Breakdown', 'Amount (INR)', 'Verification'],
    ['Cash in hand', model.reconciliation.cashInHand, ''],
    ['Cash at bank', model.reconciliation.cashAtBank, ''],
    ['Fixed Deposits (FD)', model.reconciliation.fixedDeposits, ''],
    ['Advances', model.reconciliation.advances, 'Recoverable staff / vendor advances'],
    ['Less: Others / Payables', model.reconciliation.othersPayables, 'Accrued liabilities / payables'],
    ['Total Closing Balance (B)', model.reconciliation.totalClosingBalance, 'Cash + Bank + FD + Advances - Payables'],
    [
      'Difference (A - B)',
      model.reconciliation.difference,
      model.reconciliation.isReconciled
        ? 'Reconciled (Zero Variance)'
        : 'Mismatch — Verify Closing Balances',
    ],
    [],
    ['3. OVERALL CHECKS FOR FINANCE'],
    ['Check Parameter', 'Computed Value', 'Assessment'],
    ['Overall Utilisation % (vs Funds Available)', `${model.financeChecks.overallUtilisationPct}%`, `Sanctioned Util: ${model.financeChecks.sanctionedUtilisationPct}%`],
    ['Next Tranche Eligibility', model.financeChecks.nextTrancheEligibility, 'Threshold >= 70% & reconciled'],
    ['Monthly Burn Rate (INR/month)', model.financeChecks.monthlyBurnRate, `Across ${model.financeChecks.elapsedMonths} elapsed month(s)`],
    ['Months Manageable with Unspent Funds', model.financeChecks.monthsManageableWithUnspent, 'Unutilized Fund / Monthly Burn Rate'],
    ['FDs to Adjust', model.financeChecks.fdsToAdjust, 'Liquidity check'],
    ['Liabilities > 50% of Unspent Flag', model.financeChecks.liabilitiesOver50PctFlag, 'Payables risk check'],
  ];

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryAoa);
  wsSummary['!cols'] = [
    { wch: 42 },
    { wch: 24 },
    { wch: 24 },
    { wch: 20 },
    { wch: 16 },
    { wch: 38 },
  ];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  // --- SHEETS 2..6: Y1 Utilization .. Y5 Utilization ---
  for (const ys of model.yearSheets) {
    const isMultiYearCum = ys.yearIndex >= 2;
    const headerRow = isMultiYearCum
      ? [
          'Budget Category',
          `Y${ys.yearIndex} Budget (INR)`,
          `Y${ys.yearIndex} Actual (INR)`,
          `Y${ys.yearIndex} Variance (INR)`,
          `Y${ys.yearIndex} % Utilized`,
          `Cumulative Budget Y1–Y${ys.yearIndex} (INR)`,
          `Cumulative Actual Y1–Y${ys.yearIndex} (INR)`,
          `Cumulative % Utilized`,
          'Status / Comments',
        ]
      : [
          'Budget Category',
          'Y1 Budget (INR)',
          'Y1 Actual (INR)',
          'Y1 Variance (INR)',
          'Y1 % Utilized',
          'Status / Comments',
        ];

    const dataRows = ys.rows.map((r) =>
      isMultiYearCum
        ? [
            r.label,
            r.budget,
            r.actual,
            r.variance,
            typeof r.pctUtilized === 'number' ? `${r.pctUtilized}%` : r.pctUtilized,
            r.cumulativeBudget ?? '-',
            r.cumulativeActual ?? '-',
            typeof r.cumulativePct === 'number' ? `${r.cumulativePct}%` : (r.cumulativePct ?? '-'),
            r.comment,
          ]
        : [
            r.label,
            r.budget,
            r.actual,
            r.variance,
            typeof r.pctUtilized === 'number' ? `${r.pctUtilized}%` : r.pctUtilized,
            r.comment,
          ]
    );

    const aoa: (string | number)[][] = [
      [`FUND UTILIZATION — ${ys.sheetName.toUpperCase()}`],
      ['Name of Partner NGO', model.header.ngoName, '', 'Grant ID', model.header.grantId],
      ['Grant Title', model.header.grantTitle, '', 'Theme', model.header.theme],
      ['Grant Period', model.header.grantPeriod, '', 'Sheet Scope', ys.yearPeriodLabel],
      ['Duration (Months)', model.header.durationMonths, '', 'Status', ys.isActive ? 'Active Grant Year' : 'Outside Grant Duration ("-")'],
      [],
      headerRow,
      ...dataRows,
    ];

    const wsYear = XLSX.utils.aoa_to_sheet(aoa);
    wsYear['!cols'] = isMultiYearCum
      ? [
          { wch: 42 },
          { wch: 18 },
          { wch: 18 },
          { wch: 18 },
          { wch: 15 },
          { wch: 24 },
          { wch: 24 },
          { wch: 20 },
          { wch: 36 },
        ]
      : [
          { wch: 42 },
          { wch: 20 },
          { wch: 20 },
          { wch: 20 },
          { wch: 16 },
          { wch: 38 },
        ];
    XLSX.utils.book_append_sheet(wb, wsYear, ys.sheetName);
  }

  return { workbook: wb, model };
}

export function downloadUcExcelWorkbook(input: UcWorkbookInput): UcWorkbookModel {
  const { workbook, model } = buildUcExcelWorkbook(input);
  XLSX.writeFile(workbook, model.filename);
  return model;
}

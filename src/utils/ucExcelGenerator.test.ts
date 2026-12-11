import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUcExcelWorkbook,
  classifyUcCategory,
  computeDurationMonths,
  computeUcWorkbookModel,
  formatUcFilename,
} from './ucExcelGenerator';

describe('UC (Utilization Certificate) 6-Sheet Excel Generator', () => {
  it('generates exact 6 sheets: Summary and Y1..Y5 Utilization', () => {
    const { workbook, model } = buildUcExcelWorkbook({
      ngoName: 'Konkan Gram Vikas',
      grantId: 'grt_001',
      grantCode: 'GRT-2026-01',
      grantTitle: 'Watershed & Livelihoods Phase II',
      donorName: 'Green Futures Foundation',
      theme: 'Water Conservation',
      periodStart: '2025-04-01',
      periodEnd: '2027-03-31',
      sanctionedAmount: 1000000,
      expenses: [
        {
          id: 'e1',
          amount: 200000,
          transactionDate: '2025-08-15',
          budgetHead: 'Program Staff Salaries',
          status: 'PAID',
        },
        {
          id: 'e2',
          amount: 120000,
          transactionDate: '2025-10-01',
          budgetHead: 'CAPEX Solar Pumps',
          status: 'PAID',
        },
        {
          id: 'e3',
          amount: 350000,
          transactionDate: '2026-06-10',
          budgetHead: 'Farmer Field Training Program',
          status: 'APPROVED',
        },
      ],
      reconciliation: {
        openingBalance: 50000,
        fundsReceived: 800000,
        interestEarned: 10000,
        cashInHand: 10000,
        cashAtBank: 130000,
        fixedDeposits: 50000,
        advances: 10000,
        othersPayables: 10000,
      },
      asOfDate: '2026-12-07',
    });

    assert.deepEqual(workbook.SheetNames, [
      'Summary',
      'Y1 Utilization',
      'Y2 Utilization',
      'Y3 Utilization',
      'Y4 Utilization',
      'Y5 Utilization',
    ]);
    assert.equal(model.header.durationMonths, 24);
    assert.equal(model.header.activeYears, 2);
  });

  it('marks years outside grant duration with "-" and computes Y2 cumulative totals', () => {
    const model = computeUcWorkbookModel({
      ngoName: 'Sahyadri Trust',
      grantId: 'grt_2yr',
      grantCode: 'GRT-2YR',
      grantTitle: 'Rural Education',
      donorName: 'EduDonor',
      theme: 'Education',
      periodStart: '2025-01-01',
      periodEnd: '2026-12-31',
      sanctionedAmount: 500000,
      expenses: [
        { id: '1', amount: 100000, transactionDate: '2025-05-01', budgetHead: 'Program Activities' },
        { id: '2', amount: 80000, transactionDate: '2026-03-01', budgetHead: 'Program Activities' },
      ],
      reconciliation: {
        openingBalance: 0,
        fundsReceived: 300000,
        interestEarned: 0,
        cashInHand: 0,
        cashAtBank: 120000,
        fixedDeposits: 0,
        advances: 0,
        othersPayables: 0,
      },
      asOfDate: '2026-06-01',
    });

    const y2 = model.yearSheets[1];
    assert.equal(y2.isActive, true);
    const y2Total = y2.rows.find((r) => r.key === 'TOTAL')!;
    assert.equal(y2Total.actual, 80000);
    assert.equal(y2Total.cumulativeActual, 180000);

    const y3 = model.yearSheets[2];
    assert.equal(y3.isActive, false);
    const y3Total = y3.rows.find((r) => r.key === 'TOTAL')!;
    assert.equal(y3Total.budget, '-');
    assert.equal(y3Total.actual, '-');
    assert.equal(y3Total.cumulativeActual, '-');
    assert.equal(y3Total.comment, '-');
  });

  it('applies CAPEX >=100% review comment, 70-101% healthy comment, and reconciliation checks', () => {
    const model = computeUcWorkbookModel({
      ngoName: 'Vikas Samiti',
      grantId: 'g3',
      grantCode: 'VS-101',
      grantTitle: 'Clean Energy',
      donorName: 'SolarFund',
      theme: 'Energy',
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      sanctionedAmount: 100000,
      categoryBudgets: {
        SALARY_PROGRAM: 20000,
        SALARY_ADMIN: 10000,
        CAPEX: 20000,
        TRAVEL: 10000,
        PROGRAM: 30000,
        ADMIN: 10000,
      },
      expenses: [
        { id: 'c1', amount: 20000, transactionDate: '2026-02-01', ucCategory: 'CAPEX' },
        { id: 'p1', amount: 24000, transactionDate: '2026-03-01', ucCategory: 'PROGRAM' },
        { id: 's1', amount: 18000, transactionDate: '2026-04-01', ucCategory: 'SALARY_PROGRAM' },
        { id: 't1', amount: 12000, transactionDate: '2026-05-01', ucCategory: 'TRAVEL' },
      ],
      reconciliation: {
        openingBalance: 0,
        fundsReceived: 100000,
        interestEarned: 0,
        cashInHand: 6000,
        cashAtBank: 20000,
        fixedDeposits: 0,
        advances: 0,
        othersPayables: 0,
      },
      asOfDate: '2026-07-01',
    });

    const capexRow = model.summaryRows.find((r) => r.key === 'CAPEX')!;
    assert.equal(capexRow.pctUtilized, 100);
    assert.match(capexRow.comment, /CAPEX fully utilized/i);

    const progRow = model.summaryRows.find((r) => r.key === 'PROGRAM')!;
    assert.equal(progRow.pctUtilized, 80);
    assert.match(progRow.comment, /Within expected utilization range/i);

    const travelRow = model.summaryRows.find((r) => r.key === 'TRAVEL')!;
    assert.equal(travelRow.pctUtilized, 120);
    assert.match(travelRow.comment, /Over-budget/i);

    assert.equal(model.reconciliation.totalExpenditure, 74000);
    assert.equal(model.reconciliation.unutilizedFund, 26000);
    assert.equal(model.reconciliation.totalClosingBalance, 26000);
    assert.equal(model.reconciliation.difference, 0);
    assert.equal(model.reconciliation.isReconciled, true);
    assert.match(model.financeChecks.nextTrancheEligibility, /Eligible/i);
  });

  it('classifies budget heads including 1c. TDS Deduction and formats UC filename safely', () => {
    assert.equal(classifyUcCategory('Admin Staff Payroll'), 'SALARY_ADMIN');
    assert.equal(classifyUcCategory('Field Coordinator Salaries'), 'SALARY_PROGRAM');
    assert.equal(classifyUcCategory('TDS Deduction on Consultancy'), 'TDS_DEDUCTION');
    assert.equal(classifyUcCategory('Section 194J Tax Deducted'), 'TDS_DEDUCTION');
    assert.equal(classifyUcCategory('Solar Pump Equipment'), 'CAPEX');
    assert.equal(classifyUcCategory('Field Visit Travel & Lodging'), 'TRAVEL');
    assert.equal(classifyUcCategory('Office Rent & Utilities'), 'ADMIN');
    assert.equal(classifyUcCategory('SHG Training Workshop'), 'PROGRAM');

    const model = computeUcWorkbookModel({
      ngoName: 'Sarathi Sanstha',
      grantId: 'g_tds',
      grantCode: 'SAR-TDS',
      grantTitle: 'TDS Check Grant',
      donorName: 'Donor',
      theme: 'WASH',
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      sanctionedAmount: 100000,
      expenses: [
        { id: 'tds1', amount: 5000, transactionDate: '2026-04-10', ucCategory: 'TDS_DEDUCTION' },
      ],
      reconciliation: {
        openingBalance: 0,
        fundsReceived: 100000,
        interestEarned: 0,
        cashInHand: 0,
        cashAtBank: 95000,
        fixedDeposits: 0,
        advances: 0,
        othersPayables: 0,
      },
      asOfDate: '2026-06-01',
    });
    const tdsRow = model.summaryRows.find((r) => r.key === 'TDS_DEDUCTION');
    assert.ok(tdsRow);
    assert.equal(tdsRow.label, '1c. TDS Deduction');
    assert.equal(tdsRow.actual, 5000);
    assert.equal(model.summaryRows[2].key, 'TDS_DEDUCTION');

    assert.equal(computeDurationMonths('2026-01-01', '2026-12-31'), 12);
    assert.equal(
      formatUcFilename('Konkan Gram Vikas', 'GRT-2026/01', '2026-12-08'),
      'Fund_Utilization_Report_Konkan_Gram_Vikas_GRT-2026_01_Dec-2026.xlsx'
    );
  });
});

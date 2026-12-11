import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  SHEET_FINANCE_ENTRIES,
  SHEET_GRANT_MASTER_CONFIG,
  SHEET_LEDGER_APPROVALS,
  SHEET_REFERENCE_LISTS,
  buildExpenditureTemplateWorkbook,
  normalizeApprovalUpdateStatus,
  normalizeEntryType,
  normalizeFundType,
  normalizeImportStatus,
  normalizePaymentMode,
  normalizeUcCategory,
  parseAmountINR,
  parseExpenditureExcelBuffer,
} from './expenditureBulkExcel';

test('buildExpenditureTemplateWorkbook creates all 4 unified sheets (Grant Master, Finance Entries, Ledger Approvals, Reference Lists) and round-trips cleanly', () => {
  const wb = buildExpenditureTemplateWorkbook({
    projects: [{ code: 'WAT-2026', name: 'Clean Water Mission' }],
    grants: [
      {
        name: 'Tata Water Grant FY26',
        donorName: 'Tata Trusts',
        budgetHead: 'Civil Works & Pipelines',
      },
    ],
    districts: [{ name: 'Pune', state: 'Maharashtra' }],
    villages: [{ name: 'Velhe', districtName: 'Pune', talukaName: 'Velhe' }],
    approvers: [{ fullName: 'Finance Lead', email: 'finance@ngo.org', role: 'FINANCE_HEAD' }],
  });

  assert.deepEqual(wb.SheetNames, [
    SHEET_GRANT_MASTER_CONFIG,
    SHEET_FINANCE_ENTRIES,
    SHEET_LEDGER_APPROVALS,
    SHEET_REFERENCE_LISTS,
  ]);

  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as Uint8Array;
  const parsed = parseExpenditureExcelBuffer(buf);

  assert.equal(parsed.errors.length, 0);

  // Sheet 1: Grant Master Config
  assert.equal(parsed.grantRows.length, 1);
  assert.equal(parsed.grantRows[0].name, 'Tata Water Grant FY26');
  assert.equal(parsed.grantRows[0].donorName, 'Tata Trusts');
  assert.equal(parsed.grantRows[0].budgetHead, 'Civil Works & Pipelines');
  assert.equal(parsed.grantRows[0].ucCategory, 'CAPEX');
  assert.equal(parsed.grantRows[0].fundType, 'RESTRICTED');
  assert.equal(parsed.grantRows[0].sanctionedAmount, 500000);
  assert.equal(parsed.grantRows[0].periodStart, '2026-04-01');
  assert.equal(parsed.grantRows[0].periodEnd, '2027-03-31');
  assert.equal(parsed.grantRows[0].projectCodeOrName, 'WAT-2026');
  assert.equal(parsed.grantRows[0].districtName, 'Pune');
  assert.equal(parsed.grantRows[0].villageName, 'Velhe');

  // Sheet 2: Finance Entries (3 sample rows: EXPENDITURE, GRANT, INCOME)
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0].entryType, 'EXPENDITURE');
  assert.equal(parsed.rows[0].projectCodeOrName, 'WAT-2026');
  assert.equal(parsed.rows[0].grantName, 'Tata Water Grant FY26');
  assert.equal(parsed.rows[0].budgetHead, 'Civil Works & Pipelines');
  assert.equal(parsed.rows[0].ucCategory, 'CAPEX');
  assert.equal(parsed.rows[0].villageName, 'Velhe');
  assert.equal(parsed.rows[0].voucherNumber, 'VCH-2026-001');
  assert.equal(parsed.rows[0].amount, 15000);
  assert.equal(parsed.rows[0].status, 'SUBMITTED');
  assert.equal(parsed.rows[0].approverEmail, 'finance@ngo.org');

  assert.equal(parsed.rows[1].entryType, 'FUND_GRANT');
  assert.equal(parsed.rows[1].voucherNumber, 'GRT-2026-001');
  assert.equal(parsed.rows[1].amount, 250000);
  assert.equal(parsed.rows[1].status, 'APPROVED');

  assert.equal(parsed.rows[2].entryType, 'INCOME');
  assert.equal(parsed.rows[2].voucherNumber, 'INC-2026-001');
  assert.equal(parsed.rows[2].amount, 12500);
  assert.equal(parsed.rows[2].status, 'PAID');

  // Sheet 3: Ledger Approvals batch update
  assert.equal(parsed.approvalUpdates.length, 1);
  assert.equal(parsed.approvalUpdates[0].voucherNumber, 'VCH-2026-001');
  assert.equal(parsed.approvalUpdates[0].status, 'APPROVED');
  assert.equal(parsed.approvalUpdates[0].approverEmail, 'finance@ngo.org');
});

test('parseExpenditureExcelBuffer stays backward-compatible with legacy single-sheet Expenditures files and parses flexible dates/amounts', () => {
  const sheetData = [
    {
      'Entry Type (EXPENDITURE/GRANT/INCOME)': 'GRANT',
      'Project Code': 'PRJ-A',
      'Grant Name': 'Health Grant',
      'UC Budget Head Category': '2. CAPEX',
      'Budget Head': 'Medical Kits',
      'Village': 'Bhor',
      'Voucher No': 'V-101',
      'Date (DD/MM/YYYY)': '15/08/2026',
      'Amount (INR)': '₹1,25,500.50',
      'Payment Mode': 'UPI',
      'Vendor / Payee': 'MedCare Labs',
      'Status': 'APPROVED',
      'Remarks': 'Camp supplies',
    },
    {
      'Entry Type (EXPENDITURE/GRANT/INCOME)': 'INCOME',
      'Project Code': 'PRJ-B',
      'Grant Name': '',
      'UC Budget Head Category': '5. Administration cost',
      'Budget Head': 'Bank Interest',
      'Village': '',
      'Voucher No': 'V-102',
      'Date (DD/MM/YYYY)': '01042026',
      'Amount (INR)': 'Rs. 8,000',
      'Payment Mode': 'Cash',
      'Vendor / Payee': 'SBI Interest',
      'Status': 'draft',
      'Remarks': '',
    },
    {
      'Project Code': 'PRJ-C',
      'Grant Name': '',
      'Budget Head': 'Travel',
      'Village': '',
      'Voucher No': 'V-103',
      'Date (DD/MM/YYYY)': 46127, // 2026-04-15 in Excel serial
      'Amount (INR)': 2450,
      'Payment Mode': 'Cheque',
      'Vendor / Payee': 'Bus Operator',
      'Status': 'PAID',
      'Remarks': 'Field visit',
    },
  ];

  const ws = XLSX.utils.json_to_sheet(sheetData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Expenditures');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as Uint8Array;

  const parsed = parseExpenditureExcelBuffer(buf);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.grantRows.length, 0);
  assert.equal(parsed.approvalUpdates.length, 0);
  assert.equal(parsed.rows.length, 3);

  assert.equal(parsed.rows[0].entryType, 'FUND_GRANT');
  assert.equal(parsed.rows[0].ucCategory, 'CAPEX');
  assert.equal(parsed.rows[0].transactionDate, '2026-08-15');
  assert.equal(parsed.rows[0].amount, 125500.5);
  assert.equal(parsed.rows[0].paymentMode, 'UPI');
  assert.equal(parsed.rows[0].status, 'APPROVED');

  assert.equal(parsed.rows[1].entryType, 'INCOME');
  assert.equal(parsed.rows[1].ucCategory, 'ADMIN');
  assert.equal(parsed.rows[1].transactionDate, '2026-04-01');
  assert.equal(parsed.rows[1].amount, 8000);
  assert.equal(parsed.rows[1].paymentMode, 'CASH');
  assert.equal(parsed.rows[1].status, 'DRAFT');

  assert.equal(parsed.rows[2].entryType, 'EXPENDITURE');
  assert.equal(parsed.rows[2].ucCategory, 'TRAVEL');
  assert.equal(parsed.rows[2].transactionDate, '2026-04-15');
  assert.equal(parsed.rows[2].paymentMode, 'CHEQUE');
  assert.equal(parsed.rows[2].status, 'PAID');
});

test('parseExpenditureExcelBuffer reports clear sheet- and row-level errors across Grant Master, Entries, and Approval Updates', () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        'Grant Name *': '',
        'Donor Name *': 'CSR Trust',
        'Budget Head *': 'Program',
        'Sanctioned Amount (INR) *': -10,
        'Period Start (DD/MM/YYYY) *': '01/04/2026',
        'Period End (DD/MM/YYYY) *': '01/03/2026',
        'Project Code / Name *': 'PRJ-OK',
      },
    ]),
    SHEET_GRANT_MASTER_CONFIG
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        'Project Code': '',
        'Grant Name': '',
        'Budget Head': '',
        'Voucher No': 'BAD-1',
        'Date (DD/MM/YYYY)': 'not-a-date',
        'Amount (INR)': -500,
      },
      {
        'Project Code': 'PRJ-OK',
        'Budget Head': 'Operations',
        'Voucher No': 'OK-1',
        'Date (DD/MM/YYYY)': '10/05/2026',
        'Amount (INR)': 3200,
      },
    ]),
    SHEET_FINANCE_ENTRIES
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        'Voucher No *': 'OK-1',
        'New Approval Status': 'INVALID_STAGE',
      },
    ]),
    SHEET_LEDGER_APPROVALS
  );

  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as Uint8Array;
  const parsed = parseExpenditureExcelBuffer(buf);

  assert.equal(parsed.grantRows.length, 0);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].voucherNumber, 'OK-1');
  assert.equal(parsed.approvalUpdates.length, 0);
  assert.equal(parsed.errors.length, 3);
  assert.equal(parsed.errors[0].sheetName, SHEET_GRANT_MASTER_CONFIG);
  assert.equal(parsed.errors[1].sheetName, SHEET_FINANCE_ENTRIES);
  assert.equal(parsed.errors[2].sheetName, SHEET_LEDGER_APPROVALS);
});

test('entry type, fund type, UC category, payment mode, status, and INR amount helpers normalize safely', () => {
  assert.equal(normalizeEntryType('Income'), 'INCOME');
  assert.equal(normalizeEntryType('Grant'), 'FUND_GRANT');
  assert.equal(normalizeEntryType('FUND_GRANT'), 'FUND_GRANT');
  assert.equal(normalizeEntryType('Expenditure'), 'EXPENDITURE');
  assert.equal(normalizeEntryType(''), 'EXPENDITURE');

  assert.equal(normalizeFundType('UNRESTRICTED'), 'UNRESTRICTED');
  assert.equal(normalizeFundType('Core'), 'UNRESTRICTED');
  assert.equal(normalizeFundType('Restricted'), 'RESTRICTED');

  assert.equal(normalizeUcCategory('1a. Salaries & Consultancy – Program staff'), 'SALARY_PROGRAM');
  assert.equal(normalizeUcCategory('1b. Salaries & Consultancy – Admin staff'), 'SALARY_ADMIN');
  assert.equal(normalizeUcCategory('1c. TDS Deduction'), 'TDS_DEDUCTION');
  assert.equal(normalizeUcCategory('TDS_DEDUCTION'), 'TDS_DEDUCTION');
  assert.equal(normalizeUcCategory('2. CAPEX'), 'CAPEX');
  assert.equal(normalizeUcCategory('3. Travel / Boarding & Lodging'), 'TRAVEL');
  assert.equal(normalizeUcCategory('4. Program expenses'), 'PROGRAM');
  assert.equal(normalizeUcCategory('5. Administration cost'), 'ADMIN');
  assert.equal(normalizeUcCategory('', 'Solar Equipment Purchase'), 'CAPEX');

  assert.equal(normalizePaymentMode('NEFT / RTGS'), 'NEFT_RTGS');
  assert.equal(normalizePaymentMode('pfms'), 'PFMS');
  assert.equal(normalizePaymentMode('GPay'), 'UPI');
  assert.equal(normalizePaymentMode('DD'), 'CHEQUE');
  assert.equal(normalizePaymentMode('unknown'), 'NEFT_RTGS');

  assert.equal(normalizeImportStatus('draft'), 'DRAFT');
  assert.equal(normalizeImportStatus('PAID'), 'PAID');
  assert.equal(normalizeImportStatus('something_else'), 'SUBMITTED');

  assert.equal(normalizeApprovalUpdateStatus('rejected'), 'REJECTED');
  assert.equal(normalizeApprovalUpdateStatus('bogus'), null);

  assert.equal(parseAmountINR('₹ 45,000.75'), 45000.75);
  assert.ok(Number.isNaN(parseAmountINR('abc')));
});

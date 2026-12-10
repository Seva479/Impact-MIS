import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  buildExpenditureTemplateWorkbook,
  normalizeEntryType,
  normalizeImportStatus,
  normalizePaymentMode,
  normalizeUcCategory,
  parseAmountINR,
  parseExpenditureExcelBuffer,
} from './expenditureBulkExcel';

test('buildExpenditureTemplateWorkbook creates Expenditures and Reference_Lists sheets and round-trips cleanly', () => {
  const wb = buildExpenditureTemplateWorkbook({
    projects: [{ code: 'WAT-2026', name: 'Clean Water Mission' }],
    grants: [
      {
        name: 'Tata Water Grant FY26',
        donorName: 'Tata Trusts',
        budgetHead: 'Civil Works & Pipelines',
      },
    ],
    villages: [{ name: 'Velhe', districtName: 'Pune', talukaName: 'Velhe' }],
  });

  assert.deepEqual(wb.SheetNames, ['Expenditures', 'Reference_Lists']);

  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as Uint8Array;
  const parsed = parseExpenditureExcelBuffer(buf);

  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].entryType, 'EXPENDITURE');
  assert.equal(parsed.rows[0].projectCodeOrName, 'WAT-2026');
  assert.equal(parsed.rows[0].grantName, 'Tata Water Grant FY26');
  assert.equal(parsed.rows[0].budgetHead, 'Civil Works & Pipelines');
  assert.equal(parsed.rows[0].ucCategory, 'CAPEX');
  assert.equal(parsed.rows[0].villageName, 'Velhe');
  assert.equal(parsed.rows[0].voucherNumber, 'VCH-2026-001');
  assert.equal(parsed.rows[0].amount, 15000);
  assert.equal(parsed.rows[0].paymentMode, 'NEFT_RTGS');
  assert.equal(parsed.rows[0].status, 'SUBMITTED');
  assert.match(parsed.rows[0].transactionDate, /^\d{4}-\d{2}-\d{2}$/);
});

test('parseExpenditureExcelBuffer parses DD/MM/YYYY, DDMMYYYY, Excel serial dates, and ₹ formatted amounts', () => {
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

test('parseExpenditureExcelBuffer reports clear row-level errors for invalid rows', () => {
  const sheetData = [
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
  ];

  const ws = XLSX.utils.json_to_sheet(sheetData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Expenditures');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as Uint8Array;

  const parsed = parseExpenditureExcelBuffer(buf);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].voucherNumber, 'OK-1');
  assert.equal(parsed.errors.length, 1);
  assert.equal(parsed.errors[0].rowNumber, 2);
  assert.match(parsed.errors[0].message, /Project Code\/Name/i);
  assert.match(parsed.errors[0].message, /Amount must be a positive number/i);
  assert.match(parsed.errors[0].message, /DD\/MM\/YYYY/i);
});

test('entry type, UC category, payment mode, status, and INR amount helpers normalize safely', () => {
  assert.equal(normalizeEntryType('Income'), 'INCOME');
  assert.equal(normalizeEntryType('Grant'), 'FUND_GRANT');
  assert.equal(normalizeEntryType('FUND_GRANT'), 'FUND_GRANT');
  assert.equal(normalizeEntryType('Expenditure'), 'EXPENDITURE');
  assert.equal(normalizeEntryType(''), 'EXPENDITURE');

  assert.equal(normalizeUcCategory('1a. Salaries & Consultancy – Program staff'), 'SALARY_PROGRAM');
  assert.equal(normalizeUcCategory('1b. Salaries & Consultancy – Admin staff'), 'SALARY_ADMIN');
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

  assert.equal(parseAmountINR('₹ 45,000.75'), 45000.75);
  assert.ok(Number.isNaN(parseAmountINR('abc')));
});

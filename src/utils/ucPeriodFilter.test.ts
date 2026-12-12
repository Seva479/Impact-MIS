import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUcApiUrl,
  filterTransactionsByGrantPeriod,
  formatGrantPeriodLabel,
  formatIsoToDisplayDDMMYYYY,
  formatIsoToQueryDDMMYYYY,
  formatIsoWithDisplayFormat,
  parseUcDateParam,
  validateGrantPeriodRange,
} from './ucPeriodFilter';

test('parseUcDateParam parses DD/MM/YYYY, DD-MM-YYYY, and YYYY-MM-DD and rejects invalid calendar dates', () => {
  assert.equal(parseUcDateParam('01/04/2025'), '2025-04-01');
  assert.equal(parseUcDateParam('31-03-2026'), '2026-03-31');
  assert.equal(parseUcDateParam('2026-02-28'), '2026-02-28');
  assert.equal(parseUcDateParam('2026-02-28T10:30:00.000Z'), '2026-02-28');
  assert.equal(parseUcDateParam('29/02/2024'), '2024-02-29'); // leap year
  assert.equal(parseUcDateParam('29/02/2026'), null); // non-leap year
  assert.equal(parseUcDateParam('31/02/2026'), null); // impossible date
  assert.equal(parseUcDateParam('not-a-date'), null);
  assert.equal(parseUcDateParam(''), null);
});

test('format helpers output flexible display formats (DD/MM/YYYY, MM/DD/YYYY, YYYY-MM-DD, DD MMM YYYY) and DD-MM-YYYY API query params', () => {
  assert.equal(formatIsoToDisplayDDMMYYYY('2025-04-01'), '01/04/2025');
  assert.equal(formatIsoToQueryDDMMYYYY('2025-04-01'), '01-04-2025');
  assert.equal(formatIsoWithDisplayFormat('2026-02-01', 'DD/MM/YYYY'), '01/02/2026');
  assert.equal(formatIsoWithDisplayFormat('2026-02-01', 'MM/DD/YYYY'), '02/01/2026');
  assert.equal(formatIsoWithDisplayFormat('2026-02-01', 'YYYY-MM-DD'), '2026-02-01');
  assert.equal(formatIsoWithDisplayFormat('2026-02-01', 'DD MMM YYYY'), '01 Feb 2026');

  assert.equal(formatGrantPeriodLabel('2025-04-01', '2026-03-31'), '01/04/2025 to 31/03/2026');
  assert.equal(
    formatGrantPeriodLabel('2025-04-01', '2026-03-31', 'MM/DD/YYYY'),
    '04/01/2025 to 03/31/2026'
  );
  assert.equal(
    formatGrantPeriodLabel('2025-04-01', '2026-03-31', 'YYYY-MM-DD'),
    '2025-04-01 to 2026-03-31'
  );
  assert.equal(
    formatGrantPeriodLabel('2025-04-01', '2026-03-31', 'DD MMM YYYY'),
    '01 Apr 2025 to 31 Mar 2026'
  );
  assert.equal(formatGrantPeriodLabel('', ''), 'DD/MM/YYYY to DD/MM/YYYY');
});

test('validateGrantPeriodRange enforces From Date <= To Date and valid date syntax', () => {
  const validRange = validateGrantPeriodRange('2026-01-01', '2026-03-31');
  assert.equal(validRange.valid, true);
  assert.equal(validRange.error, null);
  assert.equal(validRange.fromIso, '2026-01-01');
  assert.equal(validRange.toIso, '2026-03-31');

  const sameDay = validateGrantPeriodRange('15/02/2026', '15/02/2026');
  assert.equal(sameDay.valid, true);
  assert.equal(sameDay.error, null);

  const inverted = validateGrantPeriodRange('20/03/2026', '01/02/2026');
  assert.equal(inverted.valid, false);
  assert.equal(inverted.error, 'From Date must be on or before To Date.');

  const malformed = validateGrantPeriodRange('31/02/2026', '31/03/2026');
  assert.equal(malformed.valid, false);
  assert.match(malformed.error || '', /valid From Date/i);
});

test('buildUcApiUrl encodes grant_period_from and grant_period_to in DD-MM-YYYY format along with pagination & search', () => {
  const url = buildUcApiUrl({
    grantId: 'grt_123',
    fromIso: '2026-02-01',
    toIso: '2026-02-28',
    search: 'salary',
    page: 2,
    limit: 8,
  });

  assert.equal(
    url,
    '/api/finance/uc?grantId=grt_123&grant_period_from=01-02-2026&grant_period_to=28-02-2026&search=salary&page=2&limit=8'
  );
});

test('filterTransactionsByGrantPeriod filters transactions inclusively by Grant Period bounds', () => {
  const txns = [
    { id: 'tx1', transactionDate: '2026-01-15', amount: 10000 },
    { id: 'tx2', transactionDate: '2026-02-01', amount: 20000 },
    { id: 'tx3', transactionDate: '2026-02-28', amount: 30000 },
    { id: 'tx4', transactionDate: '2026-03-01', amount: 40000 },
    { id: 'tx5', transactionDate: null, amount: 5000 },
  ];

  const febOnly = filterTransactionsByGrantPeriod(txns, '01/02/2026', '28/02/2026');
  assert.deepEqual(
    febOnly.map((t) => t.id),
    ['tx2', 'tx3']
  );

  const openEnd = filterTransactionsByGrantPeriod(txns, '2026-02-28', '');
  assert.deepEqual(
    openEnd.map((t) => t.id),
    ['tx3', 'tx4']
  );

  const noFilter = filterTransactionsByGrantPeriod(txns, '', '');
  assert.equal(noFilter.length, 5);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCustomFormAutoAnalytics,
  buildFieldActivityFormSchema,
  buildSafeCsv,
  computeGrantMetrics,
  sanitizeCsvCell,
  validateDailyActivityEntry,
} from './dynamicEngine';

test('buildFieldActivityFormSchema dynamically binds admin master tables', () => {
  const schema = buildFieldActivityFormSchema({
    targets: [
      {
        id: 't1',
        organizationId: 'org1',
        projectId: 'p1',
        activityId: 'a1',
        villageId: 'v1',
        level: 'OUTPUT',
        title: 'Farmers Trained',
        unit: 'Farmers',
        targetQuantity: 200,
        targetBeneficiaries: 200,
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        cumulativeAchieved: 80,
        cumulativeBeneficiaries: 80,
      },
    ],
    projects: [
      {
        id: 'p1',
        organizationId: 'org1',
        code: 'AGRI-26',
        name: 'Climate Farming',
        description: null,
        sector: 'Agriculture',
        donorName: 'NABARD',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        totalBudget: 1000000,
        currency: 'INR',
        status: 'ACTIVE',
        managerId: null,
      },
    ],
    activities: [
      {
        id: 'a1',
        organizationId: 'org1',
        projectId: 'p1',
        code: 'ACT-1',
        name: 'Organic Training',
        unit: 'Farmers',
        category: 'OUTPUT',
      },
    ],
    districts: [{ id: 'd1', organizationId: 'org1', name: 'Pune', state: 'Maharashtra' }],
    talukas: [{ id: 'tk1', organizationId: 'org1', districtId: 'd1', name: 'Velhe' }],
    villages: [
      {
        id: 'v1',
        organizationId: 'org1',
        districtId: 'd1',
        talukaId: 'tk1',
        name: 'Velhe Budruk',
        latitude: 18.29,
        longitude: 73.63,
        population: 2480,
        totalHouseholds: 520,
      },
    ],
  });

  const targetField = schema.fields.find((f) => f.key === 'targetId');
  assert.ok(targetField);
  assert.equal(targetField.options?.length, 1);
  assert.equal(targetField.options?.[0].value, 't1');
  assert.equal(schema.boundMasterTables.includes('targets'), true);
});

test('validateDailyActivityEntry warns without blocking on exceeded target and flags duplicates', () => {
  const res = validateDailyActivityEntry({
    targetId: 't1',
    villageId: 'v1',
    activityDate: '2026-11-15',
    achievedQty: 150,
    beneficiariesCount: 250,
    targetQuantity: 200,
    targetBeneficiaries: 200,
    priorAchievedQty: 80,
    priorBeneficiaries: 50,
    existingKeys: [{ targetId: 't1', villageId: 'v1', activityDate: '2026-11-15' }],
  });

  assert.equal(res.valid, true); // Warn, don't block on exceeded qty
  assert.equal(res.exceedsTargetQty, true);
  assert.equal(res.exceedsTargetBeneficiaries, true);
  assert.equal(res.isDuplicate, true);
  assert.equal(res.warnings.length, 3);
});

test('computeGrantMetrics accurately splits Restricted vs Unrestricted and computes burn rate', () => {
  const metrics = computeGrantMetrics([
    {
      id: 'g1',
      name: 'WASH Grant',
      donorName: 'Tata',
      budgetHead: 'Civil Works',
      fundType: 'RESTRICTED',
      sanctionedAmount: 1000000,
      utilizedAmount: 650000,
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
    },
    {
      id: 'g2',
      name: 'Core Fund',
      donorName: 'Corpus',
      budgetHead: 'Operations',
      fundType: 'UNRESTRICTED',
      sanctionedAmount: 500000,
      utilizedAmount: 100000,
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
    },
  ]);

  assert.equal(metrics.totalSanctioned, 1500000);
  assert.equal(metrics.totalUtilized, 750000);
  assert.equal(metrics.totalBalance, 750000);
  assert.equal(metrics.overallBurnRatePct, 50);
  assert.equal(metrics.restrictedSanctioned, 1000000);
  assert.equal(metrics.unrestrictedSanctioned, 500000);
  assert.equal(metrics.perGrant[0].burnRatePct, 65);
});

test('buildCustomFormAutoAnalytics generates trend, geography, and category charts automatically', () => {
  const result = buildCustomFormAutoAnalytics(
    [
      { fieldKey: 'households', label: 'Households', fieldType: 'NUMBER' },
      { fieldKey: 'mode', label: 'Mode', fieldType: 'SELECT' },
    ],
    [
      {
        status: 'APPROVED',
        beneficiaryCount: 100,
        villageName: 'Velhe',
        collectedAt: '2026-10-05T10:00:00Z',
        dataJson: { households: 25, mode: 'Tap' },
      },
      {
        status: 'SUBMITTED',
        beneficiaryCount: 60,
        villageName: 'Panshet',
        collectedAt: '2026-11-12T10:00:00Z',
        dataJson: { households: 15, mode: 'Check Dam' },
      },
    ]
  );

  assert.equal(result.totalSubmissions, 2);
  assert.equal(result.primaryMetricSum, 40);
  assert.equal(result.trendSeries.length, 2);
  assert.equal(result.geographySeries[0].name, 'Velhe');
  assert.equal(result.categoryBreakdown?.items.length, 2);
});

test('sanitizeCsvCell neutralizes spreadsheet formula injection and buildSafeCsv adds UTF-8 BOM', () => {
  assert.equal(sanitizeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"` );
  assert.equal(sanitizeCsvCell('+SUM(A1:A2)'), `'+SUM(A1:A2)`);
  const csv = buildSafeCsv(['Village', 'Note'], [{ Village: 'वेल्हे', Note: '=1+1' }]);
  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.ok(csv.includes("'=1+1"));
  assert.ok(csv.includes('वेल्हे'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  autoMapFieldActivityColumns,
  buildFieldActivityErrorReportWorkbook,
  buildFieldActivityTemplateWorkbook,
  parseFieldActivityExcelBuffer,
  validateFieldActivityRows,
} from './fieldActivityBulkExcel';
import type { FieldActivitySchemaPayload } from './dynamicEngine';

const sampleSchema: FieldActivitySchemaPayload = {
  schemaVersion: '1.0',
  generatedAt: '2026-12-10T00:00:00.000Z',
  boundMasterTables: ['targets', 'projects', 'activities', 'villages'],
  fields: [],
  targets: [
    {
      id: 'tgt_water',
      organizationId: 'org_1',
      projectId: 'prj_1',
      projectName: 'Jal Shakti',
      activityId: 'act_1',
      activityName: 'Check Dam Construction',
      villageId: 'vil_1',
      villageName: 'Velhe',
      geoLevel: 'VILLAGE',
      level: 'OUTPUT',
      title: 'Check Dams Constructed',
      unit: 'Units',
      targetQuantity: 100,
      targetBeneficiaries: 500,
      periodStart: '2026-04-01',
      periodEnd: '2027-03-31',
      cumulativeAchieved: 10,
      cumulativeBeneficiaries: 40,
    },
  ],
  projects: [
    {
      id: 'prj_1',
      organizationId: 'org_1',
      code: 'JAL-01',
      name: 'Jal Shakti',
      description: null,
      sector: 'Water',
      donorName: null,
      startDate: '2026-04-01',
      endDate: null,
      totalBudget: 1000000,
      currency: 'INR',
      status: 'ACTIVE',
      managerId: null,
    },
  ],
  activities: [
    {
      id: 'act_1',
      organizationId: 'org_1',
      projectId: 'prj_1',
      code: 'ACT-1',
      name: 'Check Dam Construction',
      unit: 'Units',
      category: 'OUTPUT',
    },
  ],
  districts: [{ id: 'dst_1', organizationId: 'org_1', name: 'Pune', state: 'Maharashtra' }],
  talukas: [{ id: 'tlk_1', organizationId: 'org_1', districtId: 'dst_1', name: 'Velhe' }],
  villages: [
    {
      id: 'vil_1',
      organizationId: 'org_1',
      districtId: 'dst_1',
      talukaId: 'tlk_1',
      districtName: 'Pune',
      talukaName: 'Velhe',
      name: 'Velhe',
      latitude: 18.297,
      longitude: 73.635,
      population: 1200,
      totalHouseholds: 250,
    },
    {
      id: 'vil_2',
      organizationId: 'org_1',
      districtId: 'dst_1',
      talukaId: 'tlk_1',
      districtName: 'Pune',
      talukaName: 'Velhe',
      name: 'Panshet',
      latitude: 18.382,
      longitude: 73.612,
      population: 950,
      totalHouseholds: 190,
    },
  ],
};

test('buildFieldActivityTemplateWorkbook creates Field_Activities & Reference_Lists sheets and round-trips cleanly', () => {
  const wb = buildFieldActivityTemplateWorkbook(sampleSchema);
  assert.deepEqual(wb.SheetNames, ['Field_Activities', 'Reference_Lists']);

  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const parsed = parseFieldActivityExcelBuffer(new Uint8Array(buf));
  assert.equal(parsed.rows.length, 2);

  const columnMap = autoMapFieldActivityColumns(parsed.headers);
  assert.equal(columnMap.targetTitle, 'Indicator / Target *');
  assert.equal(columnMap.villageName, 'Village *');
  assert.equal(columnMap.activityDate, 'Date (DD/MM/YYYY) *');

  const validated = validateFieldActivityRows({
    parsed,
    columnMap,
    schema: sampleSchema,
    existingKeys: [],
  });
  assert.equal(validated.validRows.length, 2);
  assert.equal(validated.errorRows.length, 0);
  assert.equal(validated.duplicateRows.length, 0);
  assert.equal(validated.validRows[0].targetId, 'tgt_water');
  assert.equal(validated.validRows[0].villageId, 'vil_1');
});

test('autoMapFieldActivityColumns maps alternate column headers accurately', () => {
  const mapped = autoMapFieldActivityColumns([
    'Indicator',
    'Project',
    'Village Name',
    'Activity Date',
    'Quantity',
    'Beneficiaries',
    'Notes',
  ]);
  assert.equal(mapped.targetTitle, 'Indicator');
  assert.equal(mapped.projectCodeOrName, 'Project');
  assert.equal(mapped.villageName, 'Village Name');
  assert.equal(mapped.activityDate, 'Activity Date');
  assert.equal(mapped.achievedQty, 'Quantity');
  assert.equal(mapped.beneficiariesCount, 'Beneficiaries');
  assert.equal(mapped.remarks, 'Notes');
});

test('validateFieldActivityRows flags missing fields, bad formats, in-file duplicates, and DB duplicates', () => {
  const ws = XLSX.utils.json_to_sheet([
    // Row 2: Valid row
    {
      'Indicator / Target *': 'Check Dams Constructed',
      'Village *': 'Velhe',
      'Date (DD/MM/YYYY) *': '10/12/2026',
      'Achieved Qty *': 5,
      'Beneficiaries Reached *': 25,
    },
    // Row 3: In-file duplicate of Row 2
    {
      'Indicator / Target *': 'Check Dams Constructed',
      'Village *': 'Velhe',
      'Date (DD/MM/YYYY) *': '10/12/2026',
      'Achieved Qty *': 3,
      'Beneficiaries Reached *': 10,
    },
    // Row 4: Already exists in DB
    {
      'Indicator / Target *': 'Check Dams Constructed',
      'Village *': 'Panshet',
      'Date (DD/MM/YYYY) *': '09/12/2026',
      'Achieved Qty *': 4,
      'Beneficiaries Reached *': 20,
    },
    // Row 5: Invalid date & negative qty & unknown village
    {
      'Indicator / Target *': 'Check Dams Constructed',
      'Village *': 'Unknown Village',
      'Date (DD/MM/YYYY) *': 'not-a-date',
      'Achieved Qty *': -2,
      'Beneficiaries Reached *': 10,
    },
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Field_Activities');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const parsed = parseFieldActivityExcelBuffer(new Uint8Array(buf));
  const columnMap = autoMapFieldActivityColumns(parsed.headers);

  const validated = validateFieldActivityRows({
    parsed,
    columnMap,
    schema: sampleSchema,
    existingKeys: [{ targetId: 'tgt_water', villageId: 'vil_2', activityDate: '2026-12-09' }],
  });

  assert.equal(validated.validRows.length, 1);
  assert.equal(validated.validRows[0].rowNumber, 2);
  assert.equal(validated.duplicateRows.length, 2);
  assert.deepEqual(
    validated.duplicateRows.map((r) => r.rowNumber),
    [3, 4]
  );
  assert.equal(validated.errorRows.length, 1);
  assert.equal(validated.errorRows[0].rowNumber, 5);
  assert.ok(validated.errorRows[0].reasons.some((m) => /Village/i.test(m)));
  assert.ok(validated.errorRows[0].reasons.some((m) => /Date/i.test(m)));
  assert.ok(validated.errorRows[0].reasons.some((m) => /Achieved Qty/i.test(m)));
});

test('buildFieldActivityErrorReportWorkbook generates downloadable Excel error report with row details', () => {
  const wb = buildFieldActivityErrorReportWorkbook([
    {
      rowNumber: 5,
      status: 'FAILED',
      reason: 'Village "Unknown" not found',
      rawData: { 'Indicator / Target *': 'Check Dams Constructed', 'Village *': 'Unknown' },
    },
    {
      rowNumber: 3,
      status: 'DUPLICATE',
      reason: 'Duplicate entry for same Indicator, Village, and Date',
      rawData: { 'Indicator / Target *': 'Check Dams Constructed', 'Village *': 'Velhe' },
    },
  ]);

  assert.deepEqual(wb.SheetNames, ['Upload_Error_Report']);
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets['Upload_Error_Report']);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]['Excel Row #'], 5);
  assert.equal(rows[0]['Status'], 'FAILED');
  assert.equal(rows[1]['Status'], 'DUPLICATE');
});

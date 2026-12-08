import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  buildAllThreeSheetsTemplateWorkbook,
  buildGeographyTemplateWorkbook,
  buildProjectsActivitiesTemplateWorkbook,
  buildTargetsTemplateWorkbook,
  normalizeExcelDate,
  parseMasterWorkbookBuffer,
} from './projectsBulkExcel';
import { formatDateDDMMYYYY } from './dateFormat';

function workbookToUint8Array(wb: XLSX.WorkBook): Uint8Array {
  const arr = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new Uint8Array(arr);
}

test('all-in-one 3-sheet template workbook round-trips cleanly through parser', () => {
  const wb = buildAllThreeSheetsTemplateWorkbook();
  assert.deepEqual(wb.SheetNames, [
    'Projects',
    'Activities',
    'Assigned Villages',
    'Indicators & Targets',
  ]);

  const parsed = parseMasterWorkbookBuffer(workbookToUint8Array(wb), 'all');
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.projects.length, 2);
  assert.equal(parsed.activities.length, 3);
  assert.equal(parsed.geography.length, 3);
  assert.equal(parsed.targets.length, 2);
  assert.equal(parsed.projects[0].code, 'WASH-2026');
  assert.equal(parsed.geography[0].districtName, 'Ratnagiri');
  assert.equal(parsed.targets[0].targetQuantity, 250);
});

test('individual templates parse cleanly for each tab kind', () => {
  const projParsed = parseMasterWorkbookBuffer(
    workbookToUint8Array(buildProjectsActivitiesTemplateWorkbook()),
    'projects'
  );
  assert.equal(projParsed.projects.length, 2);
  assert.equal(projParsed.activities.length, 3);
  assert.equal(projParsed.errors.length, 0);

  const tgtParsed = parseMasterWorkbookBuffer(
    workbookToUint8Array(buildTargetsTemplateWorkbook()),
    'targets'
  );
  assert.equal(tgtParsed.targets.length, 2);
  assert.equal(tgtParsed.errors.length, 0);

  const geoParsed = parseMasterWorkbookBuffer(
    workbookToUint8Array(buildGeographyTemplateWorkbook()),
    'geography'
  );
  assert.equal(geoParsed.geography.length, 3);
  assert.equal(geoParsed.errors.length, 0);
});

test('normalizeExcelDate handles DDMMYYYY, DD/MM/YYYY, Excel serial numbers, and ISO dates', () => {
  assert.equal(normalizeExcelDate('01042026'), '2026-04-01');
  assert.equal(normalizeExcelDate(15042026), '2026-04-15');
  assert.equal(normalizeExcelDate(46113), '2026-04-01');
  assert.equal(normalizeExcelDate('31/03/2027'), '2027-03-31');
  assert.equal(normalizeExcelDate('2026-06-15T00:00:00Z'), '2026-06-15');
  assert.equal(formatDateDDMMYYYY('2026-04-01'), '01/04/2026');
  assert.equal(formatDateDDMMYYYY('2027-03-31T14:30:00Z'), '31/03/2027');
});

test('parser reports clear validation errors for missing required fields and invalid date ranges', () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Project Code *', 'Indicator Title *', 'Target Quantity *', 'Period From *', 'Period To *'],
    ['', 'Missing Code', 100, '2026-04-01', '2027-03-31'],
    ['WASH-2026', 'Bad Date Range', 50, '2027-04-01', '2026-03-31'],
    ['WASH-2026', 'Valid Row', 75, '2026-04-01', '2027-03-31'],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Indicators & Targets');

  const parsed = parseMasterWorkbookBuffer(workbookToUint8Array(wb), 'targets');
  assert.equal(parsed.targets.length, 1);
  assert.equal(parsed.targets[0].title, 'Valid Row');
  assert.equal(parsed.errors.length, 2);
  assert.equal(parsed.errors[0].rowNumber, 2);
  assert.equal(parsed.errors[1].rowNumber, 3);
});

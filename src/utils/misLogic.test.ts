import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  wouldCreateHierarchyCycle,
  getSubordinateIds,
  computeTargetAttainment,
  evaluateWidgetValue,
  groupWidgetValues,
  parseExcelBufferToFields,
  validateBulkRows,
} from './misLogic';

test('wouldCreateHierarchyCycle detects direct and indirect loops', () => {
  const nodes = [
    { id: 'director', reportingToId: null },
    { id: 'manager', reportingToId: 'director' },
    { id: 'coord', reportingToId: 'manager' },
    { id: 'field', reportingToId: 'coord' },
  ];

  assert.equal(wouldCreateHierarchyCycle(nodes, 'director', 'director'), true);
  assert.equal(wouldCreateHierarchyCycle(nodes, 'director', 'field'), true);
  assert.equal(wouldCreateHierarchyCycle(nodes, 'field', 'director'), false);
  assert.equal(wouldCreateHierarchyCycle(nodes, 'coord', null), false);
});

test('getSubordinateIds returns full reporting subtree', () => {
  const nodes = [
    { id: 'director', reportingToId: null },
    { id: 'manager', reportingToId: 'director' },
    { id: 'field1', reportingToId: 'manager' },
    { id: 'field2', reportingToId: 'manager' },
    { id: 'other', reportingToId: null },
  ];

  assert.deepEqual(getSubordinateIds(nodes, 'director').sort(), ['field1', 'field2', 'manager']);
  assert.deepEqual(getSubordinateIds(nodes, 'field1'), []);
});

test('evaluateWidgetValue and groupWidgetValues aggregate metrics accurately', () => {
  const submissions = [
    { villageName: 'Velhe', dataJson: { households: 40, category: 'Water' } },
    { villageName: 'Velhe', dataJson: { households: 20, category: 'Sanitation' } },
    { villageName: 'Panshet', dataJson: { households: 30, category: 'Water' } },
  ];

  assert.equal(evaluateWidgetValue(submissions, 'households', 'SUM'), 90);
  assert.equal(evaluateWidgetValue(submissions, 'households', 'AVG'), 30);
  assert.equal(evaluateWidgetValue(submissions, '_count', 'COUNT'), 3);
  assert.equal(computeTargetAttainment(90, 120), 75);

  const grouped = groupWidgetValues(submissions, 'households', 'village', 'SUM');
  assert.deepEqual(grouped, [
    { name: 'Velhe', value: 60 },
    { name: 'Panshet', value: 30 },
  ]);
});

test('parseExcelBufferToFields and validateBulkRows infer types and catch invalid rows', () => {
  const rows = [
    {
      village_name: 'Velhe',
      'Beneficiaries Reached': 45,
      'Training Topic': 'Watershed',
      'Survey Date': '2026-11-10',
    },
    {
      village_name: 'Panshet',
      'Beneficiaries Reached': 30,
      'Training Topic': 'Sanitation',
      'Survey Date': '2026-11-11',
    },
    {
      village_name: 'Velhe',
      'Beneficiaries Reached': 25,
      'Training Topic': 'Watershed',
      'Survey Date': '2026-11-12',
    },
  ];
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Field Survey');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

  const inferred = parseExcelBufferToFields(buf);
  assert.equal(inferred.suggestedTitle, 'Field Survey');
  assert.equal(inferred.fields.length, 3);
  assert.equal(inferred.fields[0].fieldType, 'NUMBER');
  assert.equal(inferred.fields[1].fieldType, 'SELECT');
  assert.deepEqual(inferred.fields[1].optionsJson, ['Watershed', 'Sanitation']);

  // Validate bulk import with one bad numeric row
  const badRows = [
    { village_name: 'Velhe', beneficiaries_reached: 12, training_topic: 'Watershed', survey_date: '2026-11-12' },
    { village_name: 'Panshet', beneficiaries_reached: 'not-a-number', training_topic: 'UnknownOption', survey_date: '2026-11-12' },
  ];
  const ws2 = XLSX.utils.json_to_sheet(badRows);
  const wb2 = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb2, ws2, 'Sheet1');
  const buf2 = XLSX.write(wb2, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

  const validated = validateBulkRows(buf2, inferred.fields);
  assert.equal(validated.totalRows, 2);
  assert.equal(validated.validRows.length, 1);
  assert.equal(validated.errors.length, 1);
  assert.equal(validated.errors[0].rowNumber, 3);
});

test('parseMarkdownToStructuredBlocks parses headings, pipe tables, lists, and paragraphs', async () => {
  const { parseMarkdownToStructuredBlocks } = await import('./misLogic');
  const sample = `## 1. Executive Summary
Impact grew across 4 villages.

| Village | Beneficiaries | Share |
| --- | ---: | ---: |
| Velhe Budruk | 608 | 42% |
| Paud | 365 | 25% |

- Prioritize chlorination verification
- Expand SHG millet enterprises`;

  const blocks = parseMarkdownToStructuredBlocks(sample);
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'paragraph');
  assert.equal(blocks[2].type, 'table');
  if (blocks[2].type === 'table') {
    assert.deepEqual(blocks[2].headers, ['Village', 'Beneficiaries', 'Share']);
    assert.equal(blocks[2].rows.length, 2);
    assert.deepEqual(blocks[2].rows[0], ['Velhe Budruk', '608', '42%']);
  }
  assert.equal(blocks[3].type, 'list');
  if (blocks[3].type === 'list') {
    assert.equal(blocks[3].items.length, 2);
  }
});

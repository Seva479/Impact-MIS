import * as XLSX from 'xlsx';
import type { IndicatorLevel } from '../types/mis';
import { formatDateDDMMYYYY, parseFlexibleDateToISO } from './dateFormat';

export type MasterSheetKind = 'projects' | 'targets' | 'geography' | 'all';

export interface ParsedProjectRow {
  rowNumber: number;
  code: string;
  name: string;
  sector: string;
  donorName: string;
  totalBudget: number;
  startDate: string;
  endDate: string | null;
  description: string | null;
}

export interface ParsedActivityRow {
  rowNumber: number;
  projectCode: string;
  code: string | null;
  name: string;
  unit: string;
  category: IndicatorLevel;
}

export interface ParsedTargetRow {
  rowNumber: number;
  projectCode: string;
  activityName: string | null;
  title: string;
  level: IndicatorLevel;
  geoLevel: 'VILLAGE' | 'TALUKA' | 'DISTRICT' | 'STATE';
  villageName: string | null;
  unit: string;
  targetQuantity: number;
  targetBeneficiaries: number;
  periodStart: string;
  periodEnd: string;
}

export interface ParsedGeographyRow {
  rowNumber: number;
  state: string;
  districtName: string;
  talukaName: string;
  villageName: string;
  latitude: number | null;
  longitude: number | null;
  population: number | null;
  totalHouseholds: number | null;
}

export interface RowValidationError {
  sheet: string;
  rowNumber: number;
  message: string;
}

export interface ParsedMasterWorkbook {
  projects: ParsedProjectRow[];
  activities: ParsedActivityRow[];
  targets: ParsedTargetRow[];
  geography: ParsedGeographyRow[];
  errors: RowValidationError[];
}

const VALID_LEVELS: IndicatorLevel[] = ['INPUT', 'ACTIVITY', 'OUTPUT', 'OUTCOME', 'IMPACT'];
const VALID_GEO_LEVELS = ['VILLAGE', 'TALUKA', 'DISTRICT', 'STATE'] as const;
const MAX_ROWS_PER_SHEET = 2000;

function normalizeHeaderKey(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normalizeRowRecord(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    const nk = normalizeHeaderKey(k);
    if (nk) out[nk] = v;
  }
  return out;
}

function pickValue(row: Record<string, unknown>, aliases: string[]): string {
  for (const key of aliases) {
    const val = row[key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return '';
}

function parseOptionalNumber(raw: string): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[₹,\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function normalizeExcelDate(raw: unknown, fallback?: string): string {
  return parseFlexibleDateToISO(raw, fallback ?? '');
}

function isBlankRow(row: Record<string, unknown>): boolean {
  return Object.values(row).every((v) => v === undefined || v === null || String(v).trim() === '');
}

function addStyledSheet(
  wb: XLSX.WorkBook,
  sheetName: string,
  headers: string[],
  sampleRows: (string | number)[][],
  colWidths: number[]
) {
  const ws = XLSX.utils.aoa_to_sheet([headers, ...sampleRows]);
  ws['!cols'] = colWidths.map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
}

export function buildProjectsActivitiesTemplateWorkbook(): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  addStyledSheet(
    wb,
    'Projects',
    [
      'Project Code *',
      'Project Name *',
      'Sector',
      'Donor Name',
      'Budget (INR)',
      'Start Date (DD/MM/YYYY)',
      'End Date (DD/MM/YYYY)',
      'Description',
    ],
    [
      [
        'WASH-2026',
        'Clean Drinking Water & Watershed Program',
        'WASH',
        'Tata Trusts',
        2500000,
        '01/04/2026',
        '31/03/2027',
        'Check dams and household tap connections across target villages',
      ],
      [
        'LIV-2026',
        'Women SHG Livelihood Initiative',
        'Livelihoods',
        'NABARD',
        1800000,
        '01/04/2026',
        '31/03/2027',
        'Micro-enterprise training and market linkage for SHGs',
      ],
    ],
    [16, 38, 16, 22, 16, 22, 22, 44]
  );

  addStyledSheet(
    wb,
    'Activities',
    [
      'Project Code *',
      'Activity Code',
      'Activity Name *',
      'Unit',
      'Category (INPUT/ACTIVITY/OUTPUT/OUTCOME/IMPACT)',
    ],
    [
      ['WASH-2026', 'ACT-W1', 'Check Dam Desilting & Repair', 'Structures', 'OUTPUT'],
      ['WASH-2026', 'ACT-W2', 'Household Tap Water Connection', 'Households', 'OUTPUT'],
      ['LIV-2026', 'ACT-L1', 'SHG Enterprise Training Workshop', 'Sessions', 'ACTIVITY'],
    ],
    [16, 16, 36, 16, 44]
  );
  return wb;
}

export function buildTargetsTemplateWorkbook(): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  addStyledSheet(
    wb,
    'Indicators & Targets',
    [
      'Project Code *',
      'Activity Name',
      'Indicator Title *',
      'Level (INPUT/ACTIVITY/OUTPUT/OUTCOME/IMPACT)',
      'Geo Level (VILLAGE/TALUKA/DISTRICT/STATE)',
      'Village Name',
      'Unit',
      'Target Quantity *',
      'Target Beneficiaries',
      'Period From (DD/MM/YYYY) *',
      'Period To (DD/MM/YYYY) *',
    ],
    [
      [
        'WASH-2026',
        'Household Tap Water Connection',
        'Households Provided Clean Tap Water',
        'OUTPUT',
        'VILLAGE',
        'Khed',
        'Households',
        250,
        1100,
        '01/04/2026',
        '31/03/2027',
      ],
      [
        'LIV-2026',
        'SHG Enterprise Training Workshop',
        'Women Trained in Micro-Enterprise',
        'OUTCOME',
        'DISTRICT',
        '',
        'Women',
        300,
        300,
        '01/04/2026',
        '31/03/2027',
      ],
    ],
    [16, 30, 36, 38, 36, 20, 14, 18, 20, 24, 24]
  );
  return wb;
}

export function buildGeographyTemplateWorkbook(): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  addStyledSheet(
    wb,
    'Assigned Villages',
    [
      'State',
      'District Name *',
      'Taluka Name *',
      'Village Name *',
      'Latitude',
      'Longitude',
      'Population',
      'Total Households',
    ],
    [
      ['Maharashtra', 'Ratnagiri', 'Khed', 'Khed', 17.719, 73.396, 4200, 910],
      ['Maharashtra', 'Ratnagiri', 'Chiplun', 'Savarde', 17.392, 73.541, 3650, 780],
      ['Maharashtra', 'Pune', 'Velhe', 'Panshet', 18.382, 73.615, 2400, 520],
    ],
    [18, 22, 22, 24, 14, 14, 14, 18]
  );
  return wb;
}

export function buildAllThreeSheetsTemplateWorkbook(): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const projWb = buildProjectsActivitiesTemplateWorkbook();
  const geoWb = buildGeographyTemplateWorkbook();
  const tgtWb = buildTargetsTemplateWorkbook();

  for (const name of projWb.SheetNames) {
    XLSX.utils.book_append_sheet(wb, projWb.Sheets[name], name);
  }
  for (const name of geoWb.SheetNames) {
    XLSX.utils.book_append_sheet(wb, geoWb.Sheets[name], name);
  }
  for (const name of tgtWb.SheetNames) {
    XLSX.utils.book_append_sheet(wb, tgtWb.Sheets[name], name);
  }
  return wb;
}

export function downloadMasterTemplate(kind: MasterSheetKind): void {
  const map: Record<MasterSheetKind, { wb: XLSX.WorkBook; fileName: string }> = {
    projects: {
      wb: buildProjectsActivitiesTemplateWorkbook(),
      fileName: 'ImpactMIS_Projects_Activities_Template.xlsx',
    },
    targets: {
      wb: buildTargetsTemplateWorkbook(),
      fileName: 'ImpactMIS_Indicators_Targets_Template.xlsx',
    },
    geography: {
      wb: buildGeographyTemplateWorkbook(),
      fileName: 'ImpactMIS_Assigned_Villages_Template.xlsx',
    },
    all: {
      wb: buildAllThreeSheetsTemplateWorkbook(),
      fileName: 'ImpactMIS_All_3_Sheets_Master_Template.xlsx',
    },
  };
  const { wb, fileName } = map[kind];
  XLSX.writeFile(wb, fileName);
}

function classifySheetByNameOrHeaders(
  sheetName: string,
  headers: string[]
): 'projects' | 'activities' | 'targets' | 'geography' | null {
  const name = sheetName.toLowerCase();
  const headerSet = new Set(headers.map(normalizeHeaderKey));

  if (name.includes('activit') && !name.includes('project')) return 'activities';
  if (name.includes('target') || name.includes('indicator')) return 'targets';
  if (name.includes('village') || name.includes('geograph') || name.includes('area')) return 'geography';
  if (name.includes('project')) {
    if (headerSet.has('activity_name') && !headerSet.has('project_name')) return 'activities';
    return 'projects';
  }

  // Fallback: detect by column headers (supports single-sheet CSV uploads too!)
  if (headerSet.has('indicator_title') || headerSet.has('target_quantity')) return 'targets';
  if (headerSet.has('village_name') && (headerSet.has('taluka_name') || headerSet.has('district_name') || headerSet.has('taluka') || headerSet.has('district'))) {
    return 'geography';
  }
  if (headerSet.has('activity_name') && !headerSet.has('project_name')) return 'activities';
  if (headerSet.has('project_code') || headerSet.has('project_name') || headerSet.has('code')) return 'projects';
  return null;
}

export function parseProjectsSheetRows(
  rawRows: Record<string, unknown>[],
  sheetLabel = 'Projects'
): { rows: ParsedProjectRow[]; errors: RowValidationError[] } {
  const rows: ParsedProjectRow[] = [];
  const errors: RowValidationError[] = [];
  const limited = rawRows.slice(0, MAX_ROWS_PER_SHEET);

  limited.forEach((raw, idx) => {
    const rowNumber = idx + 2;
    if (isBlankRow(raw)) return;
    const r = normalizeRowRecord(raw);
    const code = pickValue(r, ['project_code', 'code']).toUpperCase();
    const name = pickValue(r, ['project_name', 'name', 'title']);
    const sector = pickValue(r, ['sector', 'theme']) || 'General';
    const donorName = pickValue(r, ['donor_name', 'donor', 'funder']);
    const budgetRaw = pickValue(r, ['budget', 'budget_inr', 'total_budget', 'sanctioned_budget']);
    const totalBudget = parseOptionalNumber(budgetRaw) ?? 0;
    const startDate = normalizeExcelDate(
      r.start_date ?? r.period_start ?? r.from_date,
      new Date().toISOString().slice(0, 10)
    );
    const endDateRaw = normalizeExcelDate(r.end_date ?? r.period_end ?? r.to_date, '');
    const description = pickValue(r, ['description', 'notes', 'summary']) || null;

    if (code.length < 2 || name.length < 2) {
      errors.push({
        sheet: sheetLabel,
        rowNumber,
        message: 'Project Code (min 2 chars) and Project Name (min 2 chars) are required.',
      });
      return;
    }
    if (totalBudget < 0) {
      errors.push({
        sheet: sheetLabel,
        rowNumber,
        message: 'Budget cannot be negative.',
      });
      return;
    }
    if (endDateRaw && startDate && endDateRaw < startDate) {
      errors.push({
        sheet: sheetLabel,
        rowNumber,
        message: `End Date (${formatDateDDMMYYYY(endDateRaw)}) cannot be earlier than Start Date (${formatDateDDMMYYYY(startDate)}).`,
      });
      return;
    }

    rows.push({
      rowNumber,
      code,
      name,
      sector,
      donorName,
      totalBudget,
      startDate,
      endDate: endDateRaw || null,
      description,
    });
  });

  return { rows, errors };
}

export function parseActivitiesSheetRows(
  rawRows: Record<string, unknown>[],
  sheetLabel = 'Activities'
): { rows: ParsedActivityRow[]; errors: RowValidationError[] } {
  const rows: ParsedActivityRow[] = [];
  const errors: RowValidationError[] = [];
  const limited = rawRows.slice(0, MAX_ROWS_PER_SHEET);

  limited.forEach((raw, idx) => {
    const rowNumber = idx + 2;
    if (isBlankRow(raw)) return;
    const r = normalizeRowRecord(raw);
    const projectCode = pickValue(r, ['project_code', 'project']).toUpperCase();
    const code = pickValue(r, ['activity_code', 'code']).toUpperCase() || null;
    const name = pickValue(r, ['activity_name', 'name', 'title']);
    const unit = pickValue(r, ['unit', 'measurement_unit']) || 'Count';
    const rawCat = pickValue(r, ['category', 'level', 'indicator_level']).toUpperCase();
    const category: IndicatorLevel = VALID_LEVELS.includes(rawCat as IndicatorLevel)
      ? (rawCat as IndicatorLevel)
      : 'OUTPUT';

    if (!projectCode || name.length < 2) {
      errors.push({
        sheet: sheetLabel,
        rowNumber,
        message: 'Project Code and Activity Name (min 2 chars) are required.',
      });
      return;
    }

    rows.push({
      rowNumber,
      projectCode,
      code,
      name,
      unit,
      category,
    });
  });

  return { rows, errors };
}

export function parseTargetsSheetRows(
  rawRows: Record<string, unknown>[],
  sheetLabel = 'Indicators & Targets'
): { rows: ParsedTargetRow[]; errors: RowValidationError[] } {
  const rows: ParsedTargetRow[] = [];
  const errors: RowValidationError[] = [];
  const limited = rawRows.slice(0, MAX_ROWS_PER_SHEET);

  limited.forEach((raw, idx) => {
    const rowNumber = idx + 2;
    if (isBlankRow(raw)) return;
    const r = normalizeRowRecord(raw);
    const projectCode = pickValue(r, ['project_code', 'project']).toUpperCase();
    const activityName = pickValue(r, ['activity_name', 'activity']) || null;
    const title = pickValue(r, ['indicator_title', 'target_title', 'title', 'indicator']);
    const rawLevel = pickValue(r, ['level', 'indicator_level', 'category']).toUpperCase();
    const level: IndicatorLevel = VALID_LEVELS.includes(rawLevel as IndicatorLevel)
      ? (rawLevel as IndicatorLevel)
      : 'OUTPUT';
    const rawGeo = pickValue(r, ['geo_level', 'geographic_level', 'area_level']).toUpperCase();
    const geoLevel = (VALID_GEO_LEVELS as readonly string[]).includes(rawGeo)
      ? (rawGeo as ParsedTargetRow['geoLevel'])
      : 'VILLAGE';
    const villageName = pickValue(r, ['village_name', 'village', 'operational_village']) || null;
    const unit = pickValue(r, ['unit', 'measurement_unit']) || 'Beneficiaries';
    const targetQuantity = parseOptionalNumber(
      pickValue(r, ['target_quantity', 'quantity', 'target_qty', 'target'])
    );
    const targetBeneficiaries =
      parseOptionalNumber(
        pickValue(r, ['target_beneficiaries', 'beneficiaries', 'planned_beneficiaries'])
      ) ?? 0;
    const periodStart = normalizeExcelDate(
      r.period_from ?? r.period_start ?? r.start_date ?? r.from_date,
      '2026-04-01'
    );
    const periodEnd = normalizeExcelDate(
      r.period_to ?? r.period_end ?? r.end_date ?? r.to_date,
      '2027-03-31'
    );

    if (!projectCode || title.length < 2) {
      errors.push({
        sheet: sheetLabel,
        rowNumber,
        message: 'Project Code and Indicator Title (min 2 chars) are required.',
      });
      return;
    }
    if (targetQuantity === null || targetQuantity < 0) {
      errors.push({
        sheet: sheetLabel,
        rowNumber,
        message: 'Target Quantity must be a valid non-negative number.',
      });
      return;
    }
    if (periodEnd < periodStart) {
      errors.push({
        sheet: sheetLabel,
        rowNumber,
        message: `Period To (${formatDateDDMMYYYY(periodEnd)}) must be on or after Period From (${formatDateDDMMYYYY(periodStart)}).`,
      });
      return;
    }

    rows.push({
      rowNumber,
      projectCode,
      activityName,
      title,
      level,
      geoLevel,
      villageName,
      unit,
      targetQuantity,
      targetBeneficiaries: Math.max(0, Math.round(targetBeneficiaries)),
      periodStart,
      periodEnd,
    });
  });

  return { rows, errors };
}

export function parseGeographySheetRows(
  rawRows: Record<string, unknown>[],
  sheetLabel = 'Assigned Villages'
): { rows: ParsedGeographyRow[]; errors: RowValidationError[] } {
  const rows: ParsedGeographyRow[] = [];
  const errors: RowValidationError[] = [];
  const limited = rawRows.slice(0, MAX_ROWS_PER_SHEET);

  limited.forEach((raw, idx) => {
    const rowNumber = idx + 2;
    if (isBlankRow(raw)) return;
    const r = normalizeRowRecord(raw);
    const state = pickValue(r, ['state', 'state_name']) || 'Maharashtra';
    const districtName = pickValue(r, ['district_name', 'district']);
    const talukaName = pickValue(r, ['taluka_name', 'taluka', 'block', 'tehsil']);
    const villageName = pickValue(r, ['village_name', 'village', 'gram_panchayat']);
    const latitude = parseOptionalNumber(pickValue(r, ['latitude', 'lat']));
    const longitude = parseOptionalNumber(pickValue(r, ['longitude', 'lng', 'lon']));
    const population = parseOptionalNumber(pickValue(r, ['population', 'total_population']));
    const totalHouseholds = parseOptionalNumber(
      pickValue(r, ['total_households', 'households', 'hh'])
    );

    if (districtName.length < 2 || talukaName.length < 2 || villageName.length < 2) {
      errors.push({
        sheet: sheetLabel,
        rowNumber,
        message: 'District Name, Taluka Name, and Village Name (min 2 chars each) are required.',
      });
      return;
    }

    rows.push({
      rowNumber,
      state,
      districtName,
      talukaName,
      villageName,
      latitude: latitude !== null && latitude >= -90 && latitude <= 90 ? latitude : null,
      longitude: longitude !== null && longitude >= -180 && longitude <= 180 ? longitude : null,
      population: population !== null && population >= 0 ? Math.round(population) : null,
      totalHouseholds:
        totalHouseholds !== null && totalHouseholds >= 0 ? Math.round(totalHouseholds) : null,
    });
  });

  return { rows, errors };
}

export function parseMasterWorkbookBuffer(
  data: ArrayBuffer | Uint8Array,
  expectedKind: MasterSheetKind
): ParsedMasterWorkbook {
  const wb = XLSX.read(data, { type: 'array' });
  const result: ParsedMasterWorkbook = {
    projects: [],
    activities: [],
    targets: [],
    geography: [],
    errors: [],
  };

  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    if (!sheet) continue;
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
      defval: '',
      raw: true,
    });
    if (rawRows.length === 0) continue;

    const headers = Object.keys(rawRows[0] ?? {});
    let classified = classifySheetByNameOrHeaders(sheetName, headers);

    // If user uploaded a single generic CSV/Sheet1 into a specific tab, honor expectedKind
    if (!classified && wb.SheetNames.length === 1 && expectedKind !== 'all') {
      classified = expectedKind;
    }
    if (!classified) continue;

    if (expectedKind !== 'all') {
      if (expectedKind === 'projects' && classified !== 'projects' && classified !== 'activities') {
        continue;
      }
      if (expectedKind === 'targets' && classified !== 'targets') {
        continue;
      }
      if (expectedKind === 'geography' && classified !== 'geography') {
        continue;
      }
    }

    if (classified === 'projects') {
      const parsed = parseProjectsSheetRows(rawRows, sheetName);
      result.projects.push(...parsed.rows);
      result.errors.push(...parsed.errors);
    } else if (classified === 'activities') {
      const parsed = parseActivitiesSheetRows(rawRows, sheetName);
      result.activities.push(...parsed.rows);
      result.errors.push(...parsed.errors);
    } else if (classified === 'targets') {
      const parsed = parseTargetsSheetRows(rawRows, sheetName);
      result.targets.push(...parsed.rows);
      result.errors.push(...parsed.errors);
    } else if (classified === 'geography') {
      const parsed = parseGeographySheetRows(rawRows, sheetName);
      result.geography.push(...parsed.rows);
      result.errors.push(...parsed.errors);
    }
  }

  return result;
}

import * as XLSX from 'xlsx';
import { formatDateDDMMYYYY, parseFlexibleDateToISO } from './dateFormat';
import type { FieldActivitySchemaPayload, GeoLevel } from './dynamicEngine';

export type FieldActivityEntryMode = 'DAILY' | 'ACTIVITY';

export interface FieldActivitySystemField {
  key: FieldActivityFieldKey;
  label: string;
  required: boolean;
  aliases: string[];
}

export type FieldActivityFieldKey =
  | 'entryMode'
  | 'targetTitle'
  | 'projectCodeOrName'
  | 'activityName'
  | 'geoLevel'
  | 'districtName'
  | 'talukaName'
  | 'villageName'
  | 'activityDate'
  | 'achievedQty'
  | 'beneficiariesCount'
  | 'remarks'
  | 'gpsLat'
  | 'gpsLng';

export const FIELD_ACTIVITY_TEMPLATE_HEADERS = [
  'Entry Mode (DAILY/ACTIVITY)',
  'Indicator / Target *',
  'Project Code / Name',
  'Activity Name (Optional)',
  'Geo Level (VILLAGE/TALUKA/DISTRICT/STATE)',
  'District',
  'Taluka',
  'Village *',
  'Date (DD/MM/YYYY) *',
  'Achieved Qty *',
  'Beneficiaries Reached *',
  'Remarks',
  'GPS Latitude (Optional)',
  'GPS Longitude (Optional)',
] as const;

export const FIELD_ACTIVITY_SYSTEM_FIELDS: readonly FieldActivitySystemField[] = [
  {
    key: 'entryMode',
    label: 'Entry Mode',
    required: false,
    aliases: ['Entry Mode (DAILY/ACTIVITY)', 'Entry Mode', 'Mode', 'Record Type'],
  },
  {
    key: 'targetTitle',
    label: 'Indicator / Target',
    required: true,
    aliases: [
      'Indicator / Target *',
      'Indicator / Target',
      'Indicator',
      'Target Title',
      'Target',
      'KPI',
      'Metric',
    ],
  },
  {
    key: 'projectCodeOrName',
    label: 'Project',
    required: false,
    aliases: ['Project Code / Name', 'Project Code', 'Project Name', 'Project', 'Program'],
  },
  {
    key: 'activityName',
    label: 'Activity',
    required: false,
    aliases: ['Activity Name (Optional)', 'Activity Name', 'Project Activity', 'Activity'],
  },
  {
    key: 'geoLevel',
    label: 'Geo Level',
    required: false,
    aliases: ['Geo Level (VILLAGE/TALUKA/DISTRICT/STATE)', 'Geo Level', 'Level', 'Geography Level'],
  },
  {
    key: 'districtName',
    label: 'District',
    required: false,
    aliases: ['District', 'District Name'],
  },
  {
    key: 'talukaName',
    label: 'Taluka',
    required: false,
    aliases: ['Taluka', 'Taluka Name', 'Block', 'Tehsil'],
  },
  {
    key: 'villageName',
    label: 'Village',
    required: true,
    aliases: ['Village *', 'Village Name', 'Village', 'Location', 'Hamlet'],
  },
  {
    key: 'activityDate',
    label: 'Date of Activity',
    required: true,
    aliases: ['Date (DD/MM/YYYY) *', 'Date of Activity', 'Activity Date', 'Date', 'Entry Date'],
  },
  {
    key: 'achievedQty',
    label: 'Achieved Qty',
    required: true,
    aliases: ['Achieved Qty *', 'Achieved Qty', 'Achieved Quantity', 'Achieved', 'Quantity', 'Qty'],
  },
  {
    key: 'beneficiariesCount',
    label: 'Beneficiaries Reached',
    required: true,
    aliases: [
      'Beneficiaries Reached *',
      'Beneficiaries Reached',
      'Beneficiaries Count',
      'Beneficiaries',
      'Total Beneficiaries',
      'Participants',
    ],
  },
  {
    key: 'remarks',
    label: 'Remarks',
    required: false,
    aliases: ['Remarks', 'Field Notes', 'Notes', 'Comments', 'Observations', 'Description'],
  },
  {
    key: 'gpsLat',
    label: 'GPS Latitude',
    required: false,
    aliases: ['GPS Latitude (Optional)', 'GPS Latitude', 'Latitude', 'GPS Lat', 'Lat'],
  },
  {
    key: 'gpsLng',
    label: 'GPS Longitude',
    required: false,
    aliases: ['GPS Longitude (Optional)', 'GPS Longitude', 'Longitude', 'GPS Lng', 'Lng', 'Lon'],
  },
];

export interface ParsedRawExcelSheet {
  sheetName: string;
  headers: string[];
  rows: { rowNumber: number; cells: Record<string, unknown> }[];
}

export interface ValidatedFieldActivityRow {
  rowNumber: number;
  status: 'VALID' | 'DUPLICATE' | 'ERROR';
  reasons: string[];
  rawData: Record<string, unknown>;
  // Canonical resolved values (populated when resolvable)
  entryMode: FieldActivityEntryMode;
  targetId: string;
  targetTitle: string;
  projectId: string;
  projectLabel: string;
  activityId: string | null;
  activityName: string;
  geoLevel: GeoLevel;
  districtId: string | null;
  districtName: string;
  talukaId: string | null;
  talukaName: string;
  villageId: string | null;
  villageName: string;
  activityDate: string; // YYYY-MM-DD
  achievedQty: number;
  beneficiariesCount: number;
  remarks: string;
  gpsLat: number | null;
  gpsLng: number | null;
}

export interface FieldActivityValidationResult {
  allRows: ValidatedFieldActivityRow[];
  validRows: ValidatedFieldActivityRow[];
  duplicateRows: ValidatedFieldActivityRow[];
  errorRows: ValidatedFieldActivityRow[];
}

export interface ErrorReportRowInput {
  rowNumber: number;
  status: 'FAILED' | 'DUPLICATE';
  reason: string;
  rawData?: Record<string, unknown>;
}

function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function cleanStr(v: unknown, maxLen = 400): string {
  if (v === null || v === undefined) return '';
  return String(v).trim().slice(0, maxLen);
}

export function normalizeEntryMode(raw: unknown): FieldActivityEntryMode {
  const s = cleanStr(raw, 30).toUpperCase();
  if (s === 'ACTIVITY' || s === 'ACTIVITY_BASED' || s === 'ACTIVITY-BASED') return 'ACTIVITY';
  return 'DAILY';
}

export function normalizeGeoLevel(raw: unknown): GeoLevel {
  const s = cleanStr(raw, 30).toUpperCase();
  if (s === 'STATE') return 'STATE';
  if (s === 'DISTRICT') return 'DISTRICT';
  if (s === 'TALUKA' || s === 'BLOCK') return 'TALUKA';
  return 'VILLAGE';
}

export function parseNumericCell(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  const s = cleanStr(raw, 60).replace(/,/g, '');
  if (!s) return NaN;
  return Number(s);
}

/**
 * Automatically maps uploaded Excel column headers to Field Activity database fields.
 */
export function autoMapFieldActivityColumns(
  headers: string[]
): Record<FieldActivityFieldKey, string> {
  const map = {} as Record<FieldActivityFieldKey, string>;
  const normalizedHeaders = headers.map((h) => ({ raw: h, norm: normalizeKey(h) }));
  const usedHeaders = new Set<string>();

  // Pass 1: Exact alias matches across all fields first (prevents earlier fields stealing later exact matches)
  for (const field of FIELD_ACTIVITY_SYSTEM_FIELDS) {
    let matched = '';
    for (const alias of field.aliases) {
      const target = normalizeKey(alias);
      const hit = normalizedHeaders.find((h) => !usedHeaders.has(h.raw) && h.norm === target);
      if (hit) {
        matched = hit.raw;
        break;
      }
    }
    map[field.key] = matched;
    if (matched) usedHeaders.add(matched);
  }

  // Pass 2: Partial contains matches only for still-unmapped fields
  for (const field of FIELD_ACTIVITY_SYSTEM_FIELDS) {
    if (map[field.key]) continue;
    let matched = '';
    for (const alias of field.aliases) {
      const target = normalizeKey(alias);
      if (target.length < 4) continue;
      const hit = normalizedHeaders.find(
        (h) =>
          !usedHeaders.has(h.raw) &&
          h.norm.length >= 4 &&
          (h.norm.includes(target) || target.includes(h.norm))
      );
      if (hit) {
        matched = hit.raw;
        break;
      }
    }
    if (matched) {
      map[field.key] = matched;
      usedHeaders.add(matched);
    }
  }

  return map;
}

/**
 * Builds a ready-to-fill Excel (.xlsx) template for Field Activity & Mobile Data Collection
 * with sample entries and a Reference_Lists sheet populated from the user's assigned schema.
 */
export function buildFieldActivityTemplateWorkbook(
  schema?: FieldActivitySchemaPayload | null
): XLSX.WorkBook {
  const today = new Date();
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  const todayDmy = formatDateDDMMYYYY(today);
  const yesterdayDmy = formatDateDDMMYYYY(yesterday);

  const t0 = schema?.targets?.[0];
  const t1 = schema?.targets?.[1] ?? t0;
  const p0 = schema?.projects?.find((p) => p.id === t0?.projectId) ?? schema?.projects?.[0];
  const p1 = schema?.projects?.find((p) => p.id === t1?.projectId) ?? p0;
  const a0 =
    schema?.activities?.find((a) => a.id === t0?.activityId) ??
    schema?.activities?.find((a) => a.projectId === p0?.id) ??
    schema?.activities?.[0];
  const a1 =
    schema?.activities?.find((a) => a.id === t1?.activityId) ??
    schema?.activities?.[1] ??
    a0;
  const v0 = schema?.villages?.find((v) => v.id === t0?.villageId) ?? schema?.villages?.[0];
  const v1 = schema?.villages?.[1] ?? v0;

  const sampleRows: Record<string, string | number>[] = [
    {
      'Entry Mode (DAILY/ACTIVITY)': 'DAILY',
      'Indicator / Target *': t0?.title ?? 'Sample Indicator Target',
      'Project Code / Name': p0 ? p0.code : 'PRJ-001',
      'Activity Name (Optional)': a0?.name ?? '',
      'Geo Level (VILLAGE/TALUKA/DISTRICT/STATE)': t0?.geoLevel ?? 'VILLAGE',
      District: v0?.districtName ?? schema?.districts?.[0]?.name ?? 'Pune',
      Taluka: v0?.talukaName ?? schema?.talukas?.[0]?.name ?? 'Velhe',
      'Village *': v0?.name ?? 'Sample Village',
      'Date (DD/MM/YYYY) *': todayDmy,
      'Achieved Qty *': 15,
      'Beneficiaries Reached *': 60,
      Remarks: 'Sample Row 1 — replace with actual field activity observations',
      'GPS Latitude (Optional)': v0?.latitude ?? '',
      'GPS Longitude (Optional)': v0?.longitude ?? '',
    },
    {
      'Entry Mode (DAILY/ACTIVITY)': 'ACTIVITY',
      'Indicator / Target *': t1?.title ?? 'Sample Indicator Target',
      'Project Code / Name': p1 ? p1.code : 'PRJ-001',
      'Activity Name (Optional)': a1?.name ?? '',
      'Geo Level (VILLAGE/TALUKA/DISTRICT/STATE)': t1?.geoLevel ?? 'VILLAGE',
      District: v1?.districtName ?? schema?.districts?.[0]?.name ?? 'Pune',
      Taluka: v1?.talukaName ?? schema?.talukas?.[0]?.name ?? 'Velhe',
      'Village *': v1?.name ?? 'Sample Village',
      'Date (DD/MM/YYYY) *': yesterdayDmy,
      'Achieved Qty *': 22,
      'Beneficiaries Reached *': 95,
      Remarks: 'Sample Row 2 — supports multiple field activity records in one sheet',
      'GPS Latitude (Optional)': v1?.latitude ?? '',
      'GPS Longitude (Optional)': v1?.longitude ?? '',
    },
  ];

  const wsMain = XLSX.utils.json_to_sheet(sampleRows, {
    header: [...FIELD_ACTIVITY_TEMPLATE_HEADERS],
  });
  wsMain['!cols'] = [
    { wch: 24 },
    { wch: 34 },
    { wch: 22 },
    { wch: 26 },
    { wch: 26 },
    { wch: 18 },
    { wch: 18 },
    { wch: 22 },
    { wch: 18 },
    { wch: 15 },
    { wch: 22 },
    { wch: 38 },
    { wch: 18 },
    { wch: 18 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsMain, 'Field_Activities');

  // Reference_Lists sheet for accurate copy-paste of assigned Targets, Projects, Activities & Villages
  const targets = schema?.targets ?? [];
  const projects = schema?.projects ?? [];
  const activities = schema?.activities ?? [];
  const villages = schema?.villages ?? [];
  const modes = ['DAILY', 'ACTIVITY'];
  const geoLevels = ['VILLAGE', 'TALUKA', 'DISTRICT', 'STATE'];

  const maxLen = Math.max(
    targets.length,
    projects.length,
    activities.length,
    villages.length,
    geoLevels.length,
    1
  );

  const refRows: Record<string, string>[] = [];
  for (let i = 0; i < maxLen; i++) {
    const t = targets[i];
    const p = projects[i];
    const a = activities[i];
    const v = villages[i];
    refRows.push({
      'Assigned Indicator / Target': t?.title ?? '',
      'Target Unit': t?.unit ?? '',
      'Target Qty': t ? String(t.targetQuantity) : '',
      'Project Code': p?.code ?? '',
      'Project Name': p?.name ?? '',
      'Activity Name': a?.name ?? '',
      'Village Name': v?.name ?? '',
      'Taluka / District': v ? [v.talukaName, v.districtName].filter(Boolean).join(' / ') : '',
      'Allowed Entry Modes': modes[i] ?? '',
      'Allowed Geo Levels': geoLevels[i] ?? '',
    });
  }

  const wsRef = XLSX.utils.json_to_sheet(refRows);
  wsRef['!cols'] = [
    { wch: 34 },
    { wch: 14 },
    { wch: 12 },
    { wch: 16 },
    { wch: 28 },
    { wch: 26 },
    { wch: 22 },
    { wch: 26 },
    { wch: 20 },
    { wch: 20 },
  ];
  XLSX.utils.book_append_sheet(wb, wsRef, 'Reference_Lists');

  return wb;
}

export function downloadFieldActivityTemplate(schema?: FieldActivitySchemaPayload | null): void {
  const wb = buildFieldActivityTemplateWorkbook(schema);
  XLSX.writeFile(wb, 'impactmis-field-activity-template.xlsx');
}

/**
 * Parses an uploaded .xlsx, .xls, or .csv ArrayBuffer into raw sheet headers + numbered rows.
 */
export function parseFieldActivityExcelBuffer(
  buffer: ArrayBuffer | Uint8Array
): ParsedRawExcelSheet {
  const wb = XLSX.read(buffer, { type: 'array', cellDates: false });
  const preferredSheet =
    wb.SheetNames.find((n) => /field|activit|collect|daily|progress/i.test(n)) ?? wb.SheetNames[0];

  if (!preferredSheet) {
    throw new Error('The uploaded workbook contains no readable sheets.');
  }

  const sheet = wb.Sheets[preferredSheet];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: true,
  });

  if (rawRows.length === 0) {
    throw new Error('The uploaded Excel file contains no data rows. Please add at least one record.');
  }

  const headers = Object.keys(rawRows[0]).filter((h) => h.trim() !== '' && !h.startsWith('__EMPTY'));
  if (headers.length === 0) {
    throw new Error('Could not detect any column headings in the first row.');
  }

  const numberedRows: { rowNumber: number; cells: Record<string, unknown> }[] = [];
  rawRows.forEach((raw, idx) => {
    const hasAnyValue = Object.values(raw).some((v) => cleanStr(v) !== '');
    if (!hasAnyValue) return;
    numberedRows.push({
      rowNumber: idx + 2, // 1-indexed Excel row number (header = row 1)
      cells: raw,
    });
  });

  if (numberedRows.length === 0) {
    throw new Error('All rows in the sheet appear blank. Please fill in at least one field activity row.');
  }

  if (numberedRows.length > 1000) {
    throw new Error(
      `Sheet contains ${numberedRows.length} rows. Please split uploads into files of 1,000 rows or fewer.`
    );
  }

  return {
    sheetName: preferredSheet,
    headers,
    rows: numberedRows,
  };
}

/**
 * Validates parsed rows using the active column mapping against the user's scoped schema
 * and existing database keys to flag missing fields, invalid formats, unauthorized areas,
 * and both in-file and database duplicates before final import.
 */
export function validateFieldActivityRows(params: {
  parsed: ParsedRawExcelSheet;
  columnMap: Record<FieldActivityFieldKey, string>;
  schema: FieldActivitySchemaPayload;
  existingKeys: { targetId: string; villageId: string | null; activityDate: string }[];
}): FieldActivityValidationResult {
  const { parsed, columnMap, schema, existingKeys } = params;

  const existingSet = new Set(
    existingKeys.map((k) => `${k.targetId}::${k.villageId ?? ''}::${k.activityDate}`)
  );
  const seenInBatch = new Set<string>();

  const targetsByNorm = new Map<string, FieldActivitySchemaPayload['targets'][number][]>();
  for (const t of schema.targets) {
    const key = t.title.trim().toLowerCase();
    const list = targetsByNorm.get(key) ?? [];
    list.push(t);
    targetsByNorm.set(key, list);
  }

  const projectsByNorm = new Map<string, FieldActivitySchemaPayload['projects'][number]>();
  for (const p of schema.projects) {
    projectsByNorm.set(p.id.toLowerCase(), p);
    projectsByNorm.set(p.code.trim().toLowerCase(), p);
    projectsByNorm.set(p.name.trim().toLowerCase(), p);
    projectsByNorm.set(`${p.code} — ${p.name}`.trim().toLowerCase(), p);
    projectsByNorm.set(`${p.code} - ${p.name}`.trim().toLowerCase(), p);
  }

  const allRows: ValidatedFieldActivityRow[] = [];
  const validRows: ValidatedFieldActivityRow[] = [];
  const duplicateRows: ValidatedFieldActivityRow[] = [];
  const errorRows: ValidatedFieldActivityRow[] = [];

  for (const item of parsed.rows) {
    const getCell = (fieldKey: FieldActivityFieldKey): unknown => {
      const header = columnMap[fieldKey];
      return header ? item.cells[header] : '';
    };

    const rawEntryMode = cleanStr(getCell('entryMode'), 40);
    const rawTarget = cleanStr(getCell('targetTitle'), 240);
    const rawProject = cleanStr(getCell('projectCodeOrName'), 180);
    const rawActivity = cleanStr(getCell('activityName'), 180);
    const rawGeoLevel = cleanStr(getCell('geoLevel'), 40);
    const rawDistrict = cleanStr(getCell('districtName'), 120);
    const rawTaluka = cleanStr(getCell('talukaName'), 120);
    const rawVillage = cleanStr(getCell('villageName'), 120);
    const rawDate = getCell('activityDate');
    const rawAchieved = getCell('achievedQty');
    const rawBeneficiaries = getCell('beneficiariesCount');
    const remarks = cleanStr(getCell('remarks'), 1200);
    const rawLat = getCell('gpsLat');
    const rawLng = getCell('gpsLng');

    const reasons: string[] = [];

    // 1. Entry Mode validation
    const upperMode = rawEntryMode.toUpperCase();
    if (
      rawEntryMode &&
      !['DAILY', 'ACTIVITY', 'ACTIVITY_BASED', 'ACTIVITY-BASED'].includes(upperMode)
    ) {
      reasons.push(`Invalid Entry Mode "${rawEntryMode}" (use DAILY or ACTIVITY)`);
    }
    const entryMode = normalizeEntryMode(rawEntryMode);

    // 2. Geo Level validation
    const upperGeo = rawGeoLevel.toUpperCase();
    if (rawGeoLevel && !['VILLAGE', 'TALUKA', 'BLOCK', 'DISTRICT', 'STATE'].includes(upperGeo)) {
      reasons.push(`Invalid Geo Level "${rawGeoLevel}" (use VILLAGE, TALUKA, DISTRICT, or STATE)`);
    }
    let geoLevel: GeoLevel = rawGeoLevel ? normalizeGeoLevel(rawGeoLevel) : 'VILLAGE';

    // 3. Project resolution (optional if unambiguous from Target)
    let matchedProject = rawProject ? projectsByNorm.get(rawProject.toLowerCase()) ?? null : null;
    if (rawProject && !matchedProject) {
      matchedProject =
        schema.projects.find(
          (p) =>
            p.code.toLowerCase() === rawProject.toLowerCase() ||
            p.name.toLowerCase().includes(rawProject.toLowerCase())
        ) ?? null;
      if (!matchedProject) {
        reasons.push(`Project "${rawProject}" not found in your assigned projects`);
      }
    }

    // 4. Target / Indicator resolution (mandatory)
    let matchedTarget: FieldActivitySchemaPayload['targets'][number] | null = null;
    if (!rawTarget) {
      reasons.push('Indicator / Target is required');
    } else {
      const exactList = targetsByNorm.get(rawTarget.toLowerCase()) ?? [];
      if (exactList.length > 0) {
        matchedTarget =
          (matchedProject
            ? exactList.find((t) => t.projectId === matchedProject!.id)
            : exactList[0]) ?? exactList[0];
      } else {
        matchedTarget =
          schema.targets.find(
            (t) =>
              t.id === rawTarget ||
              (matchedProject
                ? t.projectId === matchedProject.id &&
                  t.title.toLowerCase().includes(rawTarget.toLowerCase())
                : t.title.toLowerCase().includes(rawTarget.toLowerCase()))
          ) ?? null;
      }

      if (!matchedTarget) {
        reasons.push(`Indicator / Target "${rawTarget}" not found in your assigned indicators`);
      } else {
        if (!matchedProject) {
          matchedProject = schema.projects.find((p) => p.id === matchedTarget!.projectId) ?? null;
        } else if (matchedTarget.projectId !== matchedProject.id) {
          reasons.push(
            `Indicator "${matchedTarget.title}" belongs to project "${matchedTarget.projectName}", not "${matchedProject.name}"`
          );
        }
        if (!rawGeoLevel && matchedTarget.geoLevel) {
          geoLevel = matchedTarget.geoLevel;
        }
      }
    }

    // 5. Activity resolution (optional)
    let matchedActivity: FieldActivitySchemaPayload['activities'][number] | null = null;
    if (rawActivity) {
      matchedActivity =
        schema.activities.find(
          (a) =>
            (!matchedProject || a.projectId === matchedProject.id) &&
            (a.id === rawActivity ||
              a.name.trim().toLowerCase() === rawActivity.toLowerCase() ||
              (a.code && a.code.trim().toLowerCase() === rawActivity.toLowerCase()))
        ) ?? null;
      if (!matchedActivity) {
        reasons.push(`Activity "${rawActivity}" not found in the selected project`);
      }
    } else if (matchedTarget?.activityId) {
      matchedActivity =
        schema.activities.find((a) => a.id === matchedTarget!.activityId) ?? null;
    }

    // 6. Geography resolution (District / Taluka / Village)
    let matchedDistrict = rawDistrict
      ? schema.districts.find((d) => d.name.trim().toLowerCase() === rawDistrict.toLowerCase()) ??
        null
      : null;
    if (rawDistrict && !matchedDistrict) {
      reasons.push(`District "${rawDistrict}" not found in your assigned areas`);
    }

    let matchedTaluka = rawTaluka
      ? schema.talukas.find(
          (tk) =>
            tk.name.trim().toLowerCase() === rawTaluka.toLowerCase() &&
            (!matchedDistrict || tk.districtId === matchedDistrict.id)
        ) ?? null
      : null;
    if (rawTaluka && !matchedTaluka) {
      reasons.push(`Taluka "${rawTaluka}" not found in your assigned areas`);
    }

    let matchedVillage: FieldActivitySchemaPayload['villages'][number] | null = null;
    if (rawVillage) {
      matchedVillage =
        schema.villages.find(
          (v) =>
            v.name.trim().toLowerCase() === rawVillage.toLowerCase() &&
            (!matchedTaluka || v.talukaId === matchedTaluka.id) &&
            (!matchedDistrict || v.districtId === matchedDistrict.id)
        ) ??
        schema.villages.find((v) => v.name.trim().toLowerCase() === rawVillage.toLowerCase()) ??
        null;
      if (!matchedVillage) {
        reasons.push(`Village "${rawVillage}" not found in your assigned villages`);
      } else {
        matchedDistrict =
          schema.districts.find((d) => d.id === matchedVillage!.districtId) ?? matchedDistrict;
        matchedTaluka =
          schema.talukas.find((tk) => tk.id === matchedVillage!.talukaId) ?? matchedTaluka;
      }
    } else if (geoLevel === 'VILLAGE') {
      reasons.push('Village is required when Geo Level is VILLAGE');
    } else if (geoLevel === 'TALUKA' && !matchedTaluka) {
      reasons.push('Taluka is required when Geo Level is TALUKA');
    } else if (geoLevel === 'DISTRICT' && !matchedDistrict) {
      reasons.push('District is required when Geo Level is DISTRICT');
    }

    // 7. Activity Date (mandatory)
    const activityDate = parseFlexibleDateToISO(rawDate, '');
    if (!activityDate || !/^\d{4}-\d{2}-\d{2}$/.test(activityDate)) {
      reasons.push(
        `Valid Date in DD/MM/YYYY format is required (got "${cleanStr(rawDate, 30) || 'blank'}")`
      );
    }

    // 8. Achieved Qty (mandatory, >= 0)
    const achievedQty = parseNumericCell(rawAchieved);
    if (!Number.isFinite(achievedQty) || achievedQty < 0) {
      reasons.push(
        `Achieved Qty must be a valid non-negative number (got "${cleanStr(rawAchieved, 30) || 'blank'}")`
      );
    }

    // 9. Beneficiaries Reached (mandatory, >= 0 integer)
    const beneficiariesRaw = parseNumericCell(rawBeneficiaries);
    if (!Number.isFinite(beneficiariesRaw) || beneficiariesRaw < 0) {
      reasons.push(
        `Beneficiaries Reached must be a valid non-negative number (got "${cleanStr(rawBeneficiaries, 30) || 'blank'}")`
      );
    }
    const beneficiariesCount = Number.isFinite(beneficiariesRaw)
      ? Math.round(beneficiariesRaw)
      : 0;

    if (
      Number.isFinite(achievedQty) &&
      Number.isFinite(beneficiariesRaw) &&
      achievedQty === 0 &&
      beneficiariesCount === 0
    ) {
      reasons.push('Either Achieved Qty or Beneficiaries Reached must be greater than 0');
    }

    // 10. Optional GPS Coordinates
    let gpsLat: number | null = null;
    if (cleanStr(rawLat) !== '') {
      const latNum = parseNumericCell(rawLat);
      if (!Number.isFinite(latNum) || latNum < -90 || latNum > 90) {
        reasons.push(`GPS Latitude must be between -90 and 90 (got "${cleanStr(rawLat, 24)}")`);
      } else {
        gpsLat = Number(latNum.toFixed(6));
      }
    } else if (matchedVillage?.latitude !== null && matchedVillage?.latitude !== undefined) {
      gpsLat = matchedVillage.latitude;
    }

    let gpsLng: number | null = null;
    if (cleanStr(rawLng) !== '') {
      const lngNum = parseNumericCell(rawLng);
      if (!Number.isFinite(lngNum) || lngNum < -180 || lngNum > 180) {
        reasons.push(`GPS Longitude must be between -180 and 180 (got "${cleanStr(rawLng, 24)}")`);
      } else {
        gpsLng = Number(lngNum.toFixed(6));
      }
    } else if (matchedVillage?.longitude !== null && matchedVillage?.longitude !== undefined) {
      gpsLng = matchedVillage.longitude;
    }

    // Determine final status: ERROR > DUPLICATE > VALID
    let status: 'VALID' | 'DUPLICATE' | 'ERROR' = 'VALID';
    if (reasons.length > 0) {
      status = 'ERROR';
    } else if (matchedTarget && activityDate) {
      const dupKey = `${matchedTarget.id}::${matchedVillage?.id ?? ''}::${activityDate}`;
      if (existingSet.has(dupKey)) {
        status = 'DUPLICATE';
        reasons.push(
          'Duplicate record: an entry already exists in the database for the same Indicator, Village, and Date'
        );
      } else if (seenInBatch.has(dupKey)) {
        status = 'DUPLICATE';
        reasons.push(
          'Duplicate row inside uploaded Excel file for the same Indicator, Village, and Date'
        );
      } else {
        seenInBatch.add(dupKey);
      }
    }

    const validatedRow: ValidatedFieldActivityRow = {
      rowNumber: item.rowNumber,
      status,
      reasons,
      rawData: item.cells,
      entryMode,
      targetId: matchedTarget?.id ?? '',
      targetTitle: matchedTarget?.title ?? rawTarget,
      projectId: matchedProject?.id ?? matchedTarget?.projectId ?? '',
      projectLabel: matchedProject ? `${matchedProject.code} — ${matchedProject.name}` : rawProject,
      activityId: matchedActivity?.id ?? null,
      activityName: matchedActivity?.name ?? rawActivity,
      geoLevel,
      districtId: matchedDistrict?.id ?? null,
      districtName: matchedDistrict?.name ?? rawDistrict,
      talukaId: matchedTaluka?.id ?? null,
      talukaName: matchedTaluka?.name ?? rawTaluka,
      villageId: matchedVillage?.id ?? null,
      villageName: matchedVillage?.name ?? rawVillage,
      activityDate,
      achievedQty: Number.isFinite(achievedQty) ? Math.round(achievedQty * 100) / 100 : 0,
      beneficiariesCount,
      remarks,
      gpsLat,
      gpsLng,
    };

    allRows.push(validatedRow);
    if (status === 'VALID') validRows.push(validatedRow);
    else if (status === 'DUPLICATE') duplicateRows.push(validatedRow);
    else errorRows.push(validatedRow);
  }

  return { allRows, validRows, duplicateRows, errorRows };
}

/**
 * Generates an Excel (.xlsx) error & duplicate report so NGO staff can fix failed rows and re-upload.
 */
export function buildFieldActivityErrorReportWorkbook(
  rows: ErrorReportRowInput[]
): XLSX.WorkBook {
  const reportRows = rows.map((r) => {
    const base: Record<string, unknown> = {
      'Excel Row #': r.rowNumber,
      Status: r.status,
      'Error / Duplicate Reason': r.reason,
    };
    if (r.rawData) {
      for (const [k, v] of Object.entries(r.rawData)) {
        if (!k.startsWith('__EMPTY')) {
          base[k] = v ?? '';
        }
      }
    }
    return base;
  });

  const ws = XLSX.utils.json_to_sheet(
    reportRows.length > 0
      ? reportRows
      : [{ 'Excel Row #': '', Status: 'OK', 'Error / Duplicate Reason': 'No errors found' }]
  );
  const allKeys = Object.keys(reportRows[0] ?? { 'Excel Row #': '', Status: '', 'Error / Duplicate Reason': '' });
  ws['!cols'] = allKeys.map((k) => ({
    wch: k === 'Error / Duplicate Reason' ? 48 : Math.max(14, Math.min(28, k.length + 6)),
  }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Upload_Error_Report');
  return wb;
}

export function downloadFieldActivityErrorReport(rows: ErrorReportRowInput[]): void {
  const wb = buildFieldActivityErrorReportWorkbook(rows);
  const stamp = formatDateDDMMYYYY(new Date()).replace(/\//g, '-');
  XLSX.writeFile(wb, `field-activity-upload-errors-${stamp}.xlsx`);
}

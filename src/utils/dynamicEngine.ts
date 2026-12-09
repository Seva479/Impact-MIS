import type {
  Activity,
  District,
  FormField,
  FormSubmission,
  Project,
  Taluka,
  TargetItem,
  Village,
} from '../types/mis.ts';

export type GeoLevel = 'VILLAGE' | 'TALUKA' | 'DISTRICT' | 'STATE';
export type FundType = 'RESTRICTED' | 'UNRESTRICTED';
export type PaymentMode = 'NEFT_RTGS' | 'UPI' | 'CHEQUE' | 'CASH' | 'PFMS';
export type ExpenseWorkflowStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PAID' | 'REJECTED';

export interface DynamicSchemaField {
  key: string;
  labelEn: string;
  labelMr: string;
  type:
    | 'select'
    | 'number'
    | 'date'
    | 'textarea'
    | 'text'
    | 'gps'
    | 'file'
    | 'readonly_metric';
  required: boolean;
  sourceTable?: string;
  dependsOn?: string;
  helpEn?: string;
  helpMr?: string;
  options?: { value: string; label: string; meta?: Record<string, unknown> }[];
}

export interface FieldActivitySchemaPayload {
  schemaVersion: string;
  generatedAt: string;
  boundMasterTables: string[];
  fields: DynamicSchemaField[];
  targets: (TargetItem & {
    geoLevel?: GeoLevel;
    cumulativeAchieved: number;
    cumulativeBeneficiaries: number;
  })[];
  projects: Project[];
  activities: Activity[];
  districts: District[];
  talukas: Taluka[];
  villages: Village[];
}

export interface ActivityValidationInput {
  targetId: string;
  villageId: string | null;
  activityDate: string;
  achievedQty: number;
  beneficiariesCount: number;
  targetQuantity: number;
  targetBeneficiaries: number;
  priorAchievedQty: number;
  priorBeneficiaries: number;
  existingKeys: { targetId: string; villageId: string | null; activityDate: string }[];
}

export interface ActivityValidationResult {
  valid: boolean;
  isDuplicate: boolean;
  exceedsTargetQty: boolean;
  exceedsTargetBeneficiaries: boolean;
  warnings: string[];
  errors: string[];
}

/**
 * Dynamically builds the metadata/config JSON schema for the Daily / Activity Field Staff form
 * directly from Admin-configured Targets, Projects, Activities, and Geography tables.
 */
export function buildFieldActivityFormSchema(params: {
  targets: (TargetItem & {
    geoLevel?: GeoLevel;
    cumulativeAchieved?: number;
    cumulativeBeneficiaries?: number;
  })[];
  projects: Project[];
  activities: Activity[];
  districts: District[];
  talukas: Taluka[];
  villages: Village[];
}): FieldActivitySchemaPayload {
  const enrichedTargets = params.targets.map((t) => ({
    ...t,
    geoLevel: (t.geoLevel ?? 'VILLAGE') as GeoLevel,
    cumulativeAchieved: Number(t.cumulativeAchieved ?? 0),
    cumulativeBeneficiaries: Number(t.cumulativeBeneficiaries ?? 0),
  }));

  const fields: DynamicSchemaField[] = [
    {
      key: 'targetId',
      labelEn: 'Indicator / Target',
      labelMr: 'निर्देशांक / उद्दिष्ट',
      type: 'select',
      required: true,
      sourceTable: 'targets',
      helpEn: 'Auto-populated from Admin Indicators & Targets assigned to you.',
      helpMr: 'प्रशासकाने नेमलेल्या उद्दिष्टांमधून आपोआप भरलेले.',
      options: enrichedTargets.map((t) => ({
        value: t.id,
        label: `${t.title} (${t.targetQuantity} ${t.unit})`,
        meta: {
          projectId: t.projectId,
          activityId: t.activityId,
          villageId: t.villageId,
          level: t.level,
          geoLevel: t.geoLevel,
          targetQuantity: t.targetQuantity,
          targetBeneficiaries: t.targetBeneficiaries,
          unit: t.unit,
          periodStart: t.periodStart,
          periodEnd: t.periodEnd,
          cumulativeAchieved: t.cumulativeAchieved,
          cumulativeBeneficiaries: t.cumulativeBeneficiaries,
        },
      })),
    },
    {
      key: 'projectId',
      labelEn: 'Project',
      labelMr: 'प्रकल्प',
      type: 'select',
      required: true,
      sourceTable: 'projects',
      options: params.projects.map((p) => ({
        value: p.id,
        label: `${p.code} — ${p.name}`,
      })),
    },
    {
      key: 'activityId',
      labelEn: 'Activity',
      labelMr: 'उपक्रम / क्रियाकलाप',
      type: 'select',
      required: false,
      sourceTable: 'activities',
      dependsOn: 'projectId',
      options: params.activities.map((a) => ({
        value: a.id,
        label: a.name,
        meta: { projectId: a.projectId, unit: a.unit },
      })),
    },
    {
      key: 'geoLevel',
      labelEn: 'Geographic Level',
      labelMr: 'भौगोलिक स्तर',
      type: 'select',
      required: true,
      options: [
        { value: 'VILLAGE', label: 'Village / गाव' },
        { value: 'TALUKA', label: 'Taluka / तालुका' },
        { value: 'DISTRICT', label: 'District / जिल्हा' },
        { value: 'STATE', label: 'State / राज्य' },
      ],
    },
    {
      key: 'districtId',
      labelEn: 'District',
      labelMr: 'जिल्हा',
      type: 'select',
      required: true,
      sourceTable: 'districts',
      options: params.districts.map((d) => ({ value: d.id, label: d.name })),
    },
    {
      key: 'talukaId',
      labelEn: 'Taluka',
      labelMr: 'तालुका',
      type: 'select',
      required: false,
      sourceTable: 'talukas',
      dependsOn: 'districtId',
      options: params.talukas.map((t) => ({
        value: t.id,
        label: t.name,
        meta: { districtId: t.districtId },
      })),
    },
    {
      key: 'villageId',
      labelEn: 'Village',
      labelMr: 'गाव',
      type: 'select',
      required: true,
      sourceTable: 'villages',
      dependsOn: 'talukaId',
      options: params.villages.map((v) => ({
        value: v.id,
        label: v.name,
        meta: {
          districtId: v.districtId,
          talukaId: v.talukaId,
          latitude: v.latitude,
          longitude: v.longitude,
        },
      })),
    },
    {
      key: 'activityDate',
      labelEn: 'Date of Activity',
      labelMr: 'उपक्रमाची तारीख',
      type: 'date',
      required: true,
    },
    {
      key: 'achievedQty',
      labelEn: 'Achieved Quantity',
      labelMr: 'साध्य केलेले प्रमाण',
      type: 'number',
      required: true,
    },
    {
      key: 'beneficiariesCount',
      labelEn: 'Beneficiaries Reached',
      labelMr: 'लाभार्थी संख्या',
      type: 'number',
      required: true,
    },
    {
      key: 'remarks',
      labelEn: 'Remarks / Field Notes',
      labelMr: 'शेरा / क्षेत्र नोंदी',
      type: 'textarea',
      required: false,
    },
    {
      key: 'gps',
      labelEn: 'Geo-Tag (GPS)',
      labelMr: 'जिओ-टॅग (GPS)',
      type: 'gps',
      required: false,
    },
    {
      key: 'photo',
      labelEn: 'Field Photo Upload',
      labelMr: 'फोटो अपलोड',
      type: 'file',
      required: false,
    },
  ];

  return {
    schemaVersion: `dyn-${enrichedTargets.length}-${params.projects.length}-${params.villages.length}`,
    generatedAt: new Date().toISOString(),
    boundMasterTables: ['targets', 'projects', 'activities', 'districts', 'talukas', 'villages'],
    fields,
    targets: enrichedTargets,
    projects: params.projects,
    activities: params.activities,
    districts: params.districts,
    talukas: params.talukas,
    villages: params.villages,
  };
}

/**
 * Validates a Field Staff Daily/Activity entry:
 * - Achieved Qty > Target Qty -> WARN (do NOT block)
 * - Beneficiaries > Target Beneficiaries -> WARN (do NOT block)
 * - Duplicate (same indicator + village + date) -> flagged as duplicate
 */
export function validateDailyActivityEntry(
  input: ActivityValidationInput
): ActivityValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!input.targetId) errors.push('Indicator / Target is required.');
  if (!input.activityDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.activityDate)) {
    errors.push('Valid activity date (YYYY-MM-DD) is required.');
  }
  if (!Number.isFinite(input.achievedQty) || input.achievedQty < 0) {
    errors.push('Achieved quantity must be a non-negative number.');
  }
  if (!Number.isFinite(input.beneficiariesCount) || input.beneficiariesCount < 0) {
    errors.push('Beneficiaries count must be a non-negative number.');
  }

  const totalProjectedQty = input.priorAchievedQty + Math.max(0, input.achievedQty);
  const exceedsTargetQty =
    input.targetQuantity > 0 && totalProjectedQty > input.targetQuantity;

  if (exceedsTargetQty) {
    warnings.push(
      `Achieved total (${totalProjectedQty}) exceeds configured target quantity (${input.targetQuantity}). You may still submit, and your Reporting Officer will review.`
    );
  }

  const totalProjectedBen =
    input.priorBeneficiaries + Math.max(0, input.beneficiariesCount);
  const exceedsTargetBeneficiaries =
    input.targetBeneficiaries > 0 && totalProjectedBen > input.targetBeneficiaries;

  if (exceedsTargetBeneficiaries) {
    warnings.push(
      `Total beneficiaries (${totalProjectedBen}) exceeds target beneficiaries (${input.targetBeneficiaries}).`
    );
  }

  const isDuplicate = input.existingKeys.some(
    (k) =>
      k.targetId === input.targetId &&
      (k.villageId ?? null) === (input.villageId ?? null) &&
      k.activityDate === input.activityDate
  );

  if (isDuplicate) {
    warnings.push(
      'Duplicate entry detected for the same Indicator, Village, and Date.'
    );
  }

  return {
    valid: errors.length === 0,
    isDuplicate,
    exceedsTargetQty,
    exceedsTargetBeneficiaries,
    warnings,
    errors,
  };
}

export interface GrantSummaryInput {
  id: string;
  name: string;
  donorName: string;
  budgetHead: string;
  fundType: FundType;
  sanctionedAmount: number;
  utilizedAmount: number;
  periodStart: string;
  periodEnd: string;
}

export interface GrantMetricsSummary {
  totalSanctioned: number;
  totalUtilized: number;
  totalBalance: number;
  overallBurnRatePct: number;
  restrictedSanctioned: number;
  restrictedUtilized: number;
  unrestrictedSanctioned: number;
  unrestrictedUtilized: number;
  perGrant: (GrantSummaryInput & {
    balanceAmount: number;
    burnRatePct: number;
  })[];
}

/**
 * Computes Utilized vs Sanctioned, Burn Rate %, Balance, and Restricted vs Unrestricted fund splits.
 */
export function computeGrantMetrics(grants: GrantSummaryInput[]): GrantMetricsSummary {
  let totalSanctioned = 0;
  let totalUtilized = 0;
  let restrictedSanctioned = 0;
  let restrictedUtilized = 0;
  let unrestrictedSanctioned = 0;
  let unrestrictedUtilized = 0;

  const perGrant = grants.map((g) => {
    const sanctioned = Number.isFinite(g.sanctionedAmount) ? Math.max(0, g.sanctionedAmount) : 0;
    const utilized = Number.isFinite(g.utilizedAmount) ? Math.max(0, g.utilizedAmount) : 0;
    const balanceAmount = Math.round((sanctioned - utilized) * 100) / 100;
    const burnRatePct = sanctioned > 0 ? Math.round((utilized / sanctioned) * 1000) / 10 : 0;

    totalSanctioned += sanctioned;
    totalUtilized += utilized;
    if (g.fundType === 'RESTRICTED') {
      restrictedSanctioned += sanctioned;
      restrictedUtilized += utilized;
    } else {
      unrestrictedSanctioned += sanctioned;
      unrestrictedUtilized += utilized;
    }

    return {
      ...g,
      sanctionedAmount: sanctioned,
      utilizedAmount: utilized,
      balanceAmount,
      burnRatePct,
    };
  });

  const totalBalance = Math.round((totalSanctioned - totalUtilized) * 100) / 100;
  const overallBurnRatePct =
    totalSanctioned > 0 ? Math.round((totalUtilized / totalSanctioned) * 1000) / 10 : 0;

  return {
    totalSanctioned,
    totalUtilized,
    totalBalance,
    overallBurnRatePct,
    restrictedSanctioned,
    restrictedUtilized,
    unrestrictedSanctioned,
    unrestrictedUtilized,
    perGrant,
  };
}

export interface AutoFormAnalytics {
  totalSubmissions: number;
  approvedCount: number;
  pendingCount: number;
  totalBeneficiaries: number;
  primaryMetricLabel: string;
  primaryMetricSum: number;
  trendSeries: { month: string; submissions: number; beneficiaries: number }[];
  geographySeries: { name: string; submissions: number; beneficiaries: number }[];
  categoryBreakdown: {
    fieldLabel: string;
    items: { name: string; value: number }[];
  } | null;
  statusSplit: { name: string; value: number }[];
}

/**
 * Automatically builds a full Dashboard dataset (count, trend, geography, beneficiary & category split)
 * for ANY custom form without requiring manual widget configuration.
 */
export function buildCustomFormAutoAnalytics(
  fields: Pick<FormField, 'fieldKey' | 'label' | 'fieldType'>[],
  submissions: Pick<
    FormSubmission,
    'status' | 'beneficiaryCount' | 'villageName' | 'collectedAt' | 'dataJson'
  >[]
): AutoFormAnalytics {
  const totalSubmissions = submissions.length;
  const approvedCount = submissions.filter((s) => s.status === 'APPROVED').length;
  const pendingCount = submissions.filter(
    (s) => s.status === 'SUBMITTED' || s.status === 'UNDER_REVIEW'
  ).length;
  const totalBeneficiaries = submissions.reduce(
    (acc, s) => acc + (Number(s.beneficiaryCount) || 0),
    0
  );

  const numericField = fields.find(
    (f) => f.fieldType === 'NUMBER' || f.fieldType === 'DECIMAL'
  );
  const primaryMetricLabel = numericField ? numericField.label : 'Submissions';
  const primaryMetricSum = numericField
    ? Math.round(
        submissions.reduce((acc, s) => {
          const val = Number(s.dataJson?.[numericField.fieldKey]);
          return acc + (Number.isFinite(val) ? val : 0);
        }, 0) * 100
      ) / 100
    : totalSubmissions;

  // Trend by YYYY-MM
  const monthMap = new Map<string, { submissions: number; beneficiaries: number }>();
  for (const s of submissions) {
    const m = String(s.collectedAt || '').slice(0, 7) || 'Unknown';
    const curr = monthMap.get(m) ?? { submissions: 0, beneficiaries: 0 };
    curr.submissions += 1;
    curr.beneficiaries += Number(s.beneficiaryCount) || 0;
    monthMap.set(m, curr);
  }
  const trendSeries = Array.from(monthMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, v]) => ({ month, ...v }));

  // Geography breakdown by Village
  const geoMap = new Map<string, { submissions: number; beneficiaries: number }>();
  for (const s of submissions) {
    const vName = s.villageName || 'Unassigned';
    const curr = geoMap.get(vName) ?? { submissions: 0, beneficiaries: 0 };
    curr.submissions += 1;
    curr.beneficiaries += Number(s.beneficiaryCount) || 0;
    geoMap.set(vName, curr);
  }
  const geographySeries = Array.from(geoMap.entries())
    .map(([name, v]) => ({ name, ...v }))
    .sort((a, b) => b.beneficiaries - a.beneficiaries || b.submissions - a.submissions);

  // Category split on first SELECT / RADIO / CHECKBOX field
  const catField = fields.find(
    (f) =>
      f.fieldType === 'SELECT' ||
      f.fieldType === 'RADIO' ||
      f.fieldType === 'CHECKBOX'
  );
  let categoryBreakdown: AutoFormAnalytics['categoryBreakdown'] = null;
  if (catField) {
    const counts = new Map<string, number>();
    for (const s of submissions) {
      const raw = s.dataJson?.[catField.fieldKey];
      const key =
        catField.fieldType === 'CHECKBOX'
          ? raw
            ? 'Yes'
            : 'No'
          : String(raw ?? 'Unspecified').trim() || 'Unspecified';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    categoryBreakdown = {
      fieldLabel: catField.label,
      items: Array.from(counts.entries())
        .map(([name, value]) => ({ name, value }))
        .sort((a, b) => b.value - a.value),
    };
  }

  // Status split
  const statusMap = new Map<string, number>();
  for (const s of submissions) {
    statusMap.set(s.status, (statusMap.get(s.status) ?? 0) + 1);
  }
  const statusSplit = Array.from(statusMap.entries()).map(([name, value]) => ({
    name: name.replaceAll('_', ' '),
    value,
  }));

  return {
    totalSubmissions,
    approvedCount,
    pendingCount,
    totalBeneficiaries,
    primaryMetricLabel,
    primaryMetricSum,
    trendSeries,
    geographySeries,
    categoryBreakdown,
    statusSplit,
  };
}

/**
 * Prevents CSV spreadsheet formula injection (=, +, -, @, tab, CR) and quotes RFC 4180 safely.
 */
export function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function buildSafeCsv(headers: string[], rows: Record<string, unknown>[]): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(',');
  const bodyLines = rows.map((row) =>
    headers.map((h) => sanitizeCsvCell(row[h])).join(',')
  );
  // Prepend UTF-8 BOM so Marathi Unicode text opens cleanly in Microsoft Excel
  return `\uFEFF${[headerLine, ...bodyLines].join('\r\n')}`;
}

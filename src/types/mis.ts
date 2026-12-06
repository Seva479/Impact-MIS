export type OrganizationStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED';

export type SystemRole =
  | 'SUPER_ADMIN'
  | 'NGO_ADMIN'
  | 'DIRECTOR'
  | 'PROGRAM_MANAGER'
  | 'PROJECT_COORDINATOR'
  | 'FIELD_COORDINATOR'
  | 'FIELD_STAFF'
  | 'VOLUNTEER'
  | 'ACCOUNTANT'
  | 'FINANCE_HEAD';

export type ProjectStatus = 'PLANNED' | 'ACTIVE' | 'ON_HOLD' | 'COMPLETED' | 'ARCHIVED';
export type IndicatorLevel = 'INPUT' | 'ACTIVITY' | 'OUTPUT' | 'OUTCOME' | 'IMPACT';
export type FieldType =
  | 'TEXT'
  | 'TEXTAREA'
  | 'NUMBER'
  | 'DECIMAL'
  | 'DATE'
  | 'SELECT'
  | 'MULTI_SELECT'
  | 'RADIO'
  | 'CHECKBOX'
  | 'GPS_LOCATION'
  | 'PHOTO';

export type WidgetType = 'KPI_CARD' | 'DONUT_CHART' | 'BAR_CHART' | 'LINE_CHART' | 'DATA_TABLE';
export type AggregationType = 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';
export type DashboardMetricCategory =
  | 'INDICATORS'
  | 'ACTIVITIES'
  | 'BENEFICIARIES'
  | 'FINANCE'
  | 'PHYSICAL_PROGRESS'
  | 'OUTPUT'
  | 'OUTCOME'
  | 'IMPACT';

export type SubmissionStatus =
  | 'DRAFT'
  | 'PENDING_SYNC'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'REVISION_REQUESTED';

export type TransactionType = 'INCOME' | 'FUND_GRANT' | 'EXPENDITURE';
export type TransactionStatus = 'PENDING' | 'VERIFIED' | 'APPROVED' | 'REJECTED';

export const FINANCE_ROLES: SystemRole[] = [
  'NGO_ADMIN',
  'PROGRAM_MANAGER',
  'ACCOUNTANT',
  'FINANCE_HEAD',
];

export const LEADERSHIP_ROLES: SystemRole[] = ['NGO_ADMIN', 'DIRECTOR', 'PROGRAM_MANAGER'];

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: SystemRole;
  designation: string | null;
  organizationId: string | null;
  organizationName: string | null;
  organizationSlug: string | null;
  isReportingOfficer: boolean;
  reportingToId: string | null;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  registrationNumber: string | null;
  panOrTaxId: string | null;
  email: string;
  phone: string | null;
  website: string | null;
  mission: string | null;
  vision: string | null;
  addressLine1: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  country: string;
  postalCode: string | null;
  status: OrganizationStatus;
  subscriptionTier: string;
  createdAt: string;
  userCount?: number;
  projectCount?: number;
  submissionCount?: number;
}

export interface District {
  id: string;
  organizationId: string;
  name: string;
  state: string | null;
}

export interface Taluka {
  id: string;
  organizationId: string;
  districtId: string;
  districtName?: string;
  name: string;
}

export interface Village {
  id: string;
  organizationId: string;
  districtId: string;
  talukaId: string;
  districtName?: string;
  talukaName?: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  population: number | null;
  totalHouseholds: number | null;
}

export interface Project {
  id: string;
  organizationId: string;
  code: string;
  name: string;
  description: string | null;
  sector: string | null;
  donorName: string | null;
  startDate: string;
  endDate: string | null;
  totalBudget: number;
  currency: string;
  status: ProjectStatus;
  managerId: string | null;
  managerName?: string | null;
}

export interface Activity {
  id: string;
  organizationId: string;
  projectId: string;
  projectName?: string;
  code: string | null;
  name: string;
  unit: string;
  category: IndicatorLevel;
}

export interface TargetItem {
  id: string;
  organizationId: string;
  projectId: string;
  projectName?: string;
  activityId: string | null;
  activityName?: string | null;
  villageId: string | null;
  villageName?: string | null;
  level: IndicatorLevel;
  title: string;
  unit: string;
  targetQuantity: number;
  targetBeneficiaries: number;
  periodStart: string;
  periodEnd: string;
}

export interface FormField {
  id?: string;
  fieldKey: string;
  label: string;
  fieldType: FieldType;
  placeholder?: string | null;
  helpText?: string | null;
  sectionTitle?: string | null;
  isRequired: boolean;
  orderIndex: number;
  optionsJson?: string[] | null;
}

export interface DashboardWidget {
  id?: string;
  organizationId?: string;
  projectId?: string | null;
  formId?: string;
  title: string;
  widgetType: WidgetType;
  metricCategory: DashboardMetricCategory;
  metricFieldKey: string;
  aggregation: AggregationType;
  groupByFieldKey?: string | null;
  targetValue?: number | null;
}

export interface FormTemplate {
  id: string;
  organizationId: string;
  projectId: string;
  projectName?: string;
  projectCode?: string;
  activityId: string | null;
  activityName?: string | null;
  title: string;
  description: string | null;
  version: number;
  isPublished: boolean;
  sourceType: 'BUILDER' | 'EXCEL_IMPORT';
  createdAt: string;
  fields: FormField[];
  widgets: DashboardWidget[];
  submissionCount?: number;
}

export interface FormSubmission {
  id: string;
  clientSubmissionId: string | null;
  organizationId: string;
  formId: string;
  formTitle?: string;
  projectId: string;
  projectName?: string;
  activityId: string | null;
  activityName?: string | null;
  villageId: string | null;
  villageName?: string | null;
  talukaName?: string | null;
  districtName?: string | null;
  submittedById: string;
  submittedByName?: string;
  reviewedById: string | null;
  reviewedByName?: string | null;
  status: SubmissionStatus;
  dataJson: Record<string, unknown>;
  beneficiaryCount: number;
  gpsLat: number | null;
  gpsLng: number | null;
  collectedAt: string;
  syncedAt: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
}

export interface FinancialTransaction {
  id: string;
  organizationId: string;
  projectId: string;
  projectName?: string;
  activityId: string | null;
  activityName?: string | null;
  type: TransactionType;
  category: string;
  amount: number;
  currency: string;
  transactionDate: string;
  voucherNumber: string | null;
  vendorOrDonor: string | null;
  description: string | null;
  recordedById: string;
  recordedByName?: string;
  status: TransactionStatus;
}

export interface AnalyticalReport {
  id: string;
  organizationId: string;
  generatedById: string;
  generatedByName?: string;
  title: string;
  filtersJson: Record<string, string>;
  metricsSnapshotJson: Record<string, unknown>;
  aiInsightsMarkdown: string;
  createdAt: string;
}

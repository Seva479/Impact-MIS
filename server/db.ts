import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth';
import type { AuthUser, SystemRole } from '../src/types/mis';

const DATA_DIR = path.resolve(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'ngo_mis.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS organizations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    registration_number TEXT,
    pan_or_tax_id TEXT,
    email TEXT NOT NULL,
    phone TEXT,
    website TEXT,
    mission TEXT,
    vision TEXT,
    address_line1 TEXT,
    city TEXT,
    district TEXT,
    state TEXT,
    country TEXT NOT NULL DEFAULT 'India',
    postal_code TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    subscription_tier TEXT NOT NULL DEFAULT 'STANDARD',
    logo_url TEXT,
    photo_url TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    phone TEXT,
    role TEXT NOT NULL,
    designation TEXT,
    is_reporting_officer INTEGER NOT NULL DEFAULT 0,
    reporting_to_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS districts (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    state TEXT,
    UNIQUE(organization_id, name)
  );

  CREATE TABLE IF NOT EXISTS talukas (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    district_id TEXT NOT NULL REFERENCES districts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    UNIQUE(organization_id, district_id, name)
  );

  CREATE TABLE IF NOT EXISTS villages (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    district_id TEXT NOT NULL REFERENCES districts(id) ON DELETE CASCADE,
    taluka_id TEXT NOT NULL REFERENCES talukas(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    latitude REAL,
    longitude REAL,
    population INTEGER,
    total_households INTEGER,
    UNIQUE(organization_id, taluka_id, name)
  );

  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    sector TEXT,
    donor_name TEXT,
    start_date TEXT NOT NULL,
    end_date TEXT,
    total_budget REAL NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'INR',
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    manager_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    UNIQUE(organization_id, code)
  );

  CREATE TABLE IF NOT EXISTS activities (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    code TEXT,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'Count',
    category TEXT NOT NULL DEFAULT 'ACTIVITY'
  );

  CREATE TABLE IF NOT EXISTS targets (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    activity_id TEXT REFERENCES activities(id) ON DELETE SET NULL,
    village_id TEXT REFERENCES villages(id) ON DELETE SET NULL,
    level TEXT NOT NULL DEFAULT 'OUTPUT',
    title TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'Count',
    target_quantity REAL NOT NULL DEFAULT 0,
    target_beneficiaries INTEGER NOT NULL DEFAULT 0,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_assignments (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    district_id TEXT REFERENCES districts(id) ON DELETE CASCADE,
    taluka_id TEXT REFERENCES talukas(id) ON DELETE CASCADE,
    village_id TEXT REFERENCES villages(id) ON DELETE CASCADE,
    can_view INTEGER NOT NULL DEFAULT 1,
    can_submit INTEGER NOT NULL DEFAULT 1,
    can_verify INTEGER NOT NULL DEFAULT 0,
    assigned_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS form_templates (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    activity_id TEXT REFERENCES activities(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    description TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    is_published INTEGER NOT NULL DEFAULT 1,
    source_type TEXT NOT NULL DEFAULT 'BUILDER',
    created_by_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS form_fields (
    id TEXT PRIMARY KEY,
    form_id TEXT NOT NULL REFERENCES form_templates(id) ON DELETE CASCADE,
    field_key TEXT NOT NULL,
    label TEXT NOT NULL,
    field_type TEXT NOT NULL,
    placeholder TEXT,
    help_text TEXT,
    section_title TEXT,
    is_required INTEGER NOT NULL DEFAULT 0,
    order_index INTEGER NOT NULL,
    options_json TEXT,
    UNIQUE(form_id, field_key)
  );

  CREATE TABLE IF NOT EXISTS dashboard_widgets (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    form_id TEXT NOT NULL REFERENCES form_templates(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    widget_type TEXT NOT NULL,
    metric_category TEXT NOT NULL,
    metric_field_key TEXT NOT NULL,
    aggregation TEXT NOT NULL DEFAULT 'SUM',
    group_by_field_key TEXT,
    target_value REAL,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS bulk_import_jobs (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    form_id TEXT NOT NULL REFERENCES form_templates(id) ON DELETE CASCADE,
    uploaded_by_id TEXT NOT NULL REFERENCES users(id),
    file_name TEXT NOT NULL,
    total_rows INTEGER NOT NULL DEFAULT 0,
    success_rows INTEGER NOT NULL DEFAULT 0,
    failed_rows INTEGER NOT NULL DEFAULT 0,
    error_log_json TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS form_submissions (
    id TEXT PRIMARY KEY,
    client_submission_id TEXT,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    form_id TEXT NOT NULL REFERENCES form_templates(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    activity_id TEXT REFERENCES activities(id) ON DELETE SET NULL,
    village_id TEXT REFERENCES villages(id) ON DELETE SET NULL,
    submitted_by_id TEXT NOT NULL REFERENCES users(id),
    reviewed_by_id TEXT REFERENCES users(id),
    bulk_import_job_id TEXT REFERENCES bulk_import_jobs(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'SUBMITTED',
    data_json TEXT NOT NULL,
    beneficiary_count INTEGER NOT NULL DEFAULT 0,
    gps_lat REAL,
    gps_lng REAL,
    collected_at TEXT NOT NULL,
    synced_at TEXT,
    reviewed_at TEXT,
    review_notes TEXT,
    UNIQUE(organization_id, client_submission_id)
  );

  CREATE TABLE IF NOT EXISTS financial_transactions (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    activity_id TEXT REFERENCES activities(id) ON DELETE SET NULL,
    type TEXT NOT NULL,
    category TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'INR',
    transaction_date TEXT NOT NULL,
    voucher_number TEXT,
    vendor_or_donor TEXT,
    description TEXT,
    recorded_by_id TEXT NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'APPROVED'
  );

  CREATE TABLE IF NOT EXISTS analytical_reports (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    generated_by_id TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    filters_json TEXT NOT NULL,
    metrics_snapshot_json TEXT NOT NULL,
    ai_insights_markdown TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    organization_id TEXT,
    actor_id TEXT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    details_json TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS daily_activity_entries (
    id TEXT PRIMARY KEY,
    client_entry_id TEXT,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    entry_mode TEXT NOT NULL DEFAULT 'DAILY',
    target_id TEXT NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    activity_id TEXT REFERENCES activities(id) ON DELETE SET NULL,
    geo_level TEXT NOT NULL DEFAULT 'VILLAGE',
    district_id TEXT REFERENCES districts(id) ON DELETE SET NULL,
    taluka_id TEXT REFERENCES talukas(id) ON DELETE SET NULL,
    village_id TEXT REFERENCES villages(id) ON DELETE SET NULL,
    activity_date TEXT NOT NULL,
    target_qty REAL NOT NULL DEFAULT 0,
    achieved_qty REAL NOT NULL DEFAULT 0,
    target_beneficiaries INTEGER NOT NULL DEFAULT 0,
    beneficiaries_count INTEGER NOT NULL DEFAULT 0,
    exceeded_target_warning INTEGER NOT NULL DEFAULT 0,
    remarks TEXT,
    gps_lat REAL,
    gps_lng REAL,
    photo_url TEXT,
    submitted_by_id TEXT NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'SUBMITTED',
    reviewed_by_id TEXT REFERENCES users(id),
    reviewed_at TEXT,
    review_notes TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(organization_id, client_entry_id)
  );

  CREATE TABLE IF NOT EXISTS grants (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    donor_name TEXT NOT NULL,
    budget_head TEXT NOT NULL,
    fund_type TEXT NOT NULL DEFAULT 'RESTRICTED',
    sanctioned_amount REAL NOT NULL DEFAULT 0,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    district_id TEXT REFERENCES districts(id) ON DELETE SET NULL,
    village_id TEXT REFERENCES villages(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    created_by_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS scheduled_reports (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    report_key TEXT NOT NULL,
    report_title TEXT NOT NULL,
    frequency TEXT NOT NULL DEFAULT 'WEEKLY',
    recipients_json TEXT NOT NULL,
    format TEXT NOT NULL DEFAULT 'EXCEL',
    filters_json TEXT NOT NULL DEFAULT '{}',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_by_id TEXT NOT NULL REFERENCES users(id),
    next_run_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

// Idempotent migrations for pre-existing databases
(function ensureExtendedColumns() {
  const orgCols = new Set(
    (db.prepare(`PRAGMA table_info(organizations)`).all() as { name: string }[]).map((c) => c.name)
  );
  if (!orgCols.has('logo_url')) db.exec(`ALTER TABLE organizations ADD COLUMN logo_url TEXT`);
  if (!orgCols.has('photo_url')) db.exec(`ALTER TABLE organizations ADD COLUMN photo_url TEXT`);

  const targetCols = new Set(
    (db.prepare(`PRAGMA table_info(targets)`).all() as { name: string }[]).map((c) => c.name)
  );
  if (!targetCols.has('geo_level')) {
    db.exec(`ALTER TABLE targets ADD COLUMN geo_level TEXT NOT NULL DEFAULT 'VILLAGE'`);
  }

  const finCols = new Set(
    (db.prepare(`PRAGMA table_info(financial_transactions)`).all() as { name: string }[]).map((c) => c.name)
  );
  if (!finCols.has('grant_id')) db.exec(`ALTER TABLE financial_transactions ADD COLUMN grant_id TEXT`);
  if (!finCols.has('budget_head')) db.exec(`ALTER TABLE financial_transactions ADD COLUMN budget_head TEXT`);
  if (!finCols.has('fund_type')) {
    db.exec(`ALTER TABLE financial_transactions ADD COLUMN fund_type TEXT NOT NULL DEFAULT 'RESTRICTED'`);
  }
  if (!finCols.has('village_id')) db.exec(`ALTER TABLE financial_transactions ADD COLUMN village_id TEXT`);
  if (!finCols.has('district_id')) db.exec(`ALTER TABLE financial_transactions ADD COLUMN district_id TEXT`);
  if (!finCols.has('payment_mode')) db.exec(`ALTER TABLE financial_transactions ADD COLUMN payment_mode TEXT`);
  if (!finCols.has('receipt_url')) db.exec(`ALTER TABLE financial_transactions ADD COLUMN receipt_url TEXT`);
  if (!finCols.has('approved_by_id')) db.exec(`ALTER TABLE financial_transactions ADD COLUMN approved_by_id TEXT`);
})();

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
}

export function loadActiveUserById(userId: string): AuthUser | null {
  const row = db
    .prepare(
      `SELECT u.*, o.name AS org_name, o.slug AS org_slug, o.status AS org_status,
              o.logo_url AS org_logo_url, o.photo_url AS org_photo_url
       FROM users u
       LEFT JOIN organizations o ON o.id = u.organization_id
       WHERE u.id = ? AND u.is_active = 1`
    )
    .get(userId) as Record<string, unknown> | undefined;

  if (!row) return null;
  if (row.organization_id && row.org_status !== 'ACTIVE') return null;

  return {
    id: String(row.id),
    email: String(row.email),
    fullName: String(row.full_name),
    phone: row.phone ? String(row.phone) : null,
    role: String(row.role) as SystemRole,
    designation: row.designation ? String(row.designation) : null,
    organizationId: row.organization_id ? String(row.organization_id) : null,
    organizationName: row.org_name ? String(row.org_name) : null,
    organizationSlug: row.org_slug ? String(row.org_slug) : null,
    organizationLogoUrl: row.org_logo_url ? String(row.org_logo_url) : null,
    organizationPhotoUrl: row.org_photo_url ? String(row.org_photo_url) : null,
    isReportingOfficer: Boolean(row.is_reporting_officer),
    reportingToId: row.reporting_to_id ? String(row.reporting_to_id) : null,
  };
}

export interface ScopeFilter {
  unrestricted: boolean;
  projectIds: string[];
  villageIds: string[];
}

export function getUserScopeFilter(user: AuthUser): ScopeFilter {
  if (!user.organizationId || user.role === 'SUPER_ADMIN') {
    return { unrestricted: true, projectIds: [], villageIds: [] };
  }
  if (
    user.role === 'NGO_ADMIN' ||
    user.role === 'DIRECTOR' ||
    user.role === 'FINANCE_HEAD' ||
    user.role === 'ACCOUNTANT'
  ) {
    return { unrestricted: true, projectIds: [], villageIds: [] };
  }

  const assignments = db
    .prepare(
      `SELECT project_id, district_id, taluka_id, village_id
       FROM user_assignments
       WHERE organization_id = ? AND user_id = ? AND can_view = 1`
    )
    .all(user.organizationId, user.id) as Record<string, string | null>[];

  const projectIds = Array.from(
    new Set(assignments.map((a) => a.project_id).filter(Boolean) as string[])
  );

  const directVillages = assignments
    .map((a) => a.village_id)
    .filter(Boolean) as string[];
  const talukaIds = assignments
    .map((a) => a.taluka_id)
    .filter(Boolean) as string[];
  const districtIds = assignments
    .map((a) => a.district_id)
    .filter(Boolean) as string[];

  const expanded = new Set(directVillages);

  if (talukaIds.length > 0) {
    const placeholders = talukaIds.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT id FROM villages WHERE organization_id = ? AND taluka_id IN (${placeholders})`
      )
      .all(user.organizationId, ...talukaIds) as { id: string }[];
    rows.forEach((r) => expanded.add(r.id));
  }

  if (districtIds.length > 0) {
    const placeholders = districtIds.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT id FROM villages WHERE organization_id = ? AND district_id IN (${placeholders})`
      )
      .all(user.organizationId, ...districtIds) as { id: string }[];
    rows.forEach((r) => expanded.add(r.id));
  }

  return {
    unrestricted: false,
    projectIds,
    villageIds: Array.from(expanded),
  };
}

export function assertStaffAreaAccess(
  user: AuthUser,
  projectId: string,
  villageId?: string | null
): boolean {
  if (!user.organizationId) return false;
  if (user.role === 'NGO_ADMIN' || user.role === 'DIRECTOR') return true;
  const scope = getUserScopeFilter(user);
  if (!scope.projectIds.includes(projectId)) return false;
  if (villageId && !scope.villageIds.includes(villageId)) return false;
  return true;
}

export function ensureSuperAdminGoogleAccount(): void {
  const configuredEmail = (
    process.env.SUPER_ADMIN_EMAIL || 'seva.ecology@gmail.com'
  )
    .trim()
    .toLowerCase();
  if (!configuredEmail) return;

  const existing = db
    .prepare(`SELECT id, role FROM users WHERE LOWER(email) = ?`)
    .get(configuredEmail) as { id: string; role: string } | undefined;

  if (!existing) {
    const now = new Date().toISOString();
    // Password hash is an unguessable random secret; SUPER_ADMIN password login is blocked at API layer
    const lockedHash = hashPassword(crypto.randomBytes(32).toString('hex'));
    db.prepare(
      `INSERT INTO users (id, organization_id, email, password_hash, full_name, role, designation, is_reporting_officer, is_active, created_at)
       VALUES (?, NULL, ?, ?, ?, 'SUPER_ADMIN', 'Platform Super Administrator', 0, 1, ?)`
    ).run(uid('usr_sa'), configuredEmail, lockedHash, 'Platform Super Admin', now);
  }
}

export function seedDatabaseIfEmpty(): void {
  ensureSuperAdminGoogleAccount();

  const existing = db
    .prepare(`SELECT COUNT(*) AS cnt FROM organizations`)
    .get() as { cnt: number };
  if (existing.cnt > 0) {
    ensureDynamicModuleSeedData();
    return;
  }

  const now = new Date().toISOString();
  const demoPass = hashPassword('DemoPass@2026');

  // 1. Platform Super Admin (Google OAuth only — password login blocked in routes)
  const existingDefaultSa = db
    .prepare(`SELECT id FROM users WHERE LOWER(email) = 'superadmin@impactmis.org'`)
    .get();
  if (!existingDefaultSa) {
    db.prepare(
      `INSERT INTO users (id, organization_id, email, password_hash, full_name, role, designation, is_reporting_officer, is_active, created_at)
       VALUES (?, NULL, ?, ?, ?, 'SUPER_ADMIN', 'Platform Administrator', 0, 1, ?)`
    ).run('usr_superadmin', 'superadmin@impactmis.org', hashPassword(crypto.randomBytes(32).toString('hex')), 'Arjun Mehta (Super Admin)', now);
  }

  // 2. Tenant 1: Sahyadri Rural Development Trust
  db.prepare(
    `INSERT INTO organizations (id, name, slug, registration_number, pan_or_tax_id, email, phone, website, mission, vision, address_line1, city, district, state, country, postal_code, status, subscription_tier, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'India', ?, 'ACTIVE', 'ENTERPRISE', ?)`
  ).run(
    'org_sahyadri',
    'Sahyadri Rural Development Trust',
    'sahyadri-trust',
    'MH/PUNE/2016/004821',
    'AABTS8492K',
    'contact@sahyadri.org',
    '+91 20 2543 8810',
    'https://sahyadri.org',
    'Empowering rural watershed communities through participatory water conservation, clean sanitation, and women-led livelihoods.',
    'Resilient, water-secure villages across Western Maharashtra.',
    '42 Prabhat Road, Deccan Gymkhana',
    'Pune',
    'Pune',
    'Maharashtra',
    '411004',
    now
  );

  // Tenant 1 Staff & Reporting Hierarchy
  const insertUser = db.prepare(
    `INSERT INTO users (id, organization_id, email, password_hash, full_name, phone, role, designation, is_reporting_officer, reporting_to_id, is_active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  );
  insertUser.run('usr_asha', 'org_sahyadri', 'asha@sahyadri.org', demoPass, 'Asha Deshmukh', '+91 98220 11101', 'NGO_ADMIN', 'Managing Trustee & Admin', 1, null, now);
  insertUser.run('usr_rohit', 'org_sahyadri', 'rohit@sahyadri.org', demoPass, 'Rohit Kulkarni', '+91 98220 11102', 'PROGRAM_MANAGER', 'Program Manager (Reporting Officer)', 1, 'usr_asha', now);
  insertUser.run('usr_meera', 'org_sahyadri', 'meera@sahyadri.org', demoPass, 'Meera Joshi', '+91 98220 11103', 'FIELD_COORDINATOR', 'Cluster Field Coordinator', 1, 'usr_rohit', now);
  insertUser.run('usr_rahul', 'org_sahyadri', 'rahul@sahyadri.org', demoPass, 'Rahul Patil', '+91 98220 11104', 'FIELD_STAFF', 'Village Field Animator', 0, 'usr_meera', now);
  insertUser.run('usr_vikram', 'org_sahyadri', 'vikram@sahyadri.org', demoPass, 'Vikram Sawant', '+91 98220 11105', 'FINANCE_HEAD', 'Head of Finance & Grants', 0, 'usr_asha', now);

  // Geography for Tenant 1
  db.prepare(`INSERT INTO districts (id, organization_id, name, state) VALUES (?, ?, ?, ?)`).run('dist_pune', 'org_sahyadri', 'Pune', 'Maharashtra');
  db.prepare(`INSERT INTO districts (id, organization_id, name, state) VALUES (?, ?, ?, ?)`).run('dist_satara', 'org_sahyadri', 'Satara', 'Maharashtra');

  db.prepare(`INSERT INTO talukas (id, organization_id, district_id, name) VALUES (?, ?, ?, ?)`).run('tal_velhe', 'org_sahyadri', 'dist_pune', 'Velhe');
  db.prepare(`INSERT INTO talukas (id, organization_id, district_id, name) VALUES (?, ?, ?, ?)`).run('tal_mulshi', 'org_sahyadri', 'dist_pune', 'Mulshi');
  db.prepare(`INSERT INTO talukas (id, organization_id, district_id, name) VALUES (?, ?, ?, ?)`).run('tal_wai', 'org_sahyadri', 'dist_satara', 'Wai');

  const insVillage = db.prepare(
    `INSERT INTO villages (id, organization_id, district_id, taluka_id, name, latitude, longitude, population, total_households) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insVillage.run('vil_velhe', 'org_sahyadri', 'dist_pune', 'tal_velhe', 'Velhe Budruk', 18.2945, 73.6352, 2480, 520);
  insVillage.run('vil_panshet', 'org_sahyadri', 'org_sahyadri' === 'org_sahyadri' ? 'dist_pune' : 'dist_pune', 'tal_velhe', 'Panshet', 18.3822, 73.6144, 1890, 410);
  insVillage.run('vil_paud', 'org_sahyadri', 'dist_pune', 'tal_mulshi', 'Paud', 18.5261, 73.6122, 3150, 680);
  insVillage.run('vil_menavali', 'org_sahyadri', 'dist_satara', 'tal_wai', 'Menavali', 17.9514, 73.8452, 1620, 340);

  // Projects for Tenant 1
  const insProj = db.prepare(
    `INSERT INTO projects (id, organization_id, code, name, description, sector, donor_name, start_date, end_date, total_budget, currency, status, manager_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', 'ACTIVE', ?, ?)`
  );
  insProj.run('prj_wash', 'org_sahyadri', 'WASH-2026', 'Jal Jeevan Watershed & Sanitation', 'Check dam restoration, household tap connections, and village hygiene committees.', 'Water & Sanitation', 'Tata Water Foundation', '2026-01-01', '2026-12-31', 4500000, 'usr_rohit', now);
  insProj.run('prj_liv', 'org_sahyadri', 'LIV-2026', 'Gram Sakhi Rural Livelihoods', 'Women SHG micro-enterprises, kitchen gardens, and climate-resilient millet farming.', 'Livelihoods', 'NABARD Rural Fund', '2026-03-01', '2027-02-28', 2800000, 'usr_rohit', now);

  // Activities
  const insAct = db.prepare(
    `INSERT INTO activities (id, organization_id, project_id, code, name, unit, category) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  insAct.run('act_checkdam', 'org_sahyadri', 'prj_wash', 'ACT-01', 'Check Dam & Recharge Trench Construction', 'Cubic Meters', 'OUTPUT');
  insAct.run('act_tap', 'org_sahyadri', 'prj_wash', 'ACT-02', 'Household Tap & Hygiene Training', 'Households', 'OUTCOME');
  insAct.run('act_shg', 'org_sahyadri', 'prj_liv', 'ACT-03', 'SHG Enterprise & Seed Kit Distribution', 'SHG Members', 'IMPACT');

  // Targets
  const insTarget = db.prepare(
    `INSERT INTO targets (id, organization_id, project_id, activity_id, village_id, level, title, unit, target_quantity, target_beneficiaries, period_start, period_end)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insTarget.run('tgt_1', 'org_sahyadri', 'prj_wash', 'act_tap', null, 'OUTCOME', 'Household Clean Water Connections', 'Households', 450, 1800, '2026-01-01', '2026-12-31');
  insTarget.run('tgt_2', 'org_sahyadri', 'prj_wash', 'act_checkdam', null, 'OUTPUT', 'Watershed Desilting & Trenches', 'Structures', 40, 950, '2026-01-01', '2026-12-31');
  insTarget.run('tgt_3', 'org_sahyadri', 'prj_liv', 'act_shg', null, 'IMPACT', 'Women SHG Micro-Enterprise Enrollment', 'Members', 300, 300, '2026-03-01', '2027-02-28');

  // Strict Staff Area Assignments (Rahul Patil sees ONLY WASH-2026 + Velhe Budruk!)
  const insAssign = db.prepare(
    `INSERT INTO user_assignments (id, organization_id, user_id, project_id, district_id, taluka_id, village_id, can_view, can_submit, can_verify, assigned_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insAssign.run('asg_rahul', 'org_sahyadri', 'usr_rahul', 'prj_wash', 'dist_pune', 'tal_velhe', 'vil_velhe', 1, 1, 0, now);
  insAssign.run('asg_meera_1', 'org_sahyadri', 'usr_meera', 'prj_wash', 'dist_pune', 'tal_velhe', null, 1, 1, 1, now);
  insAssign.run('asg_rohit_1', 'org_sahyadri', 'usr_rohit', 'prj_wash', 'dist_pune', null, null, 1, 1, 1, now);
  insAssign.run('asg_rohit_2', 'org_sahyadri', 'usr_rohit', 'prj_liv', 'dist_satara', null, null, 1, 1, 1, now);

  // Forms + Fields + Linked Dashboard Widgets
  const insForm = db.prepare(
    `INSERT INTO form_templates (id, organization_id, project_id, activity_id, title, description, version, is_published, source_type, created_by_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, 1, 'BUILDER', 'usr_asha', ?)`
  );
  insForm.run('frm_wash', 'org_sahyadri', 'prj_wash', 'act_tap', 'Monthly Household Water & Hygiene Monitoring', 'Capture household tap connections, water quality test pass status, and beneficiaries reached.', now);
  insForm.run('frm_shg', 'org_sahyadri', 'prj_liv', 'act_shg', 'SHG Livelihood & Enterprise Progress', 'Track women SHG training sessions, seed kit distributions, and monthly household income growth.', now);

  const insField = db.prepare(
    `INSERT INTO form_fields (id, form_id, field_key, label, field_type, placeholder, section_title, is_required, order_index, options_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insField.run('fld_w1', 'frm_wash', 'households_connected', 'Households Connected', 'NUMBER', 'e.g. 25', 'Physical Output', 1, 0, null);
  insField.run('fld_w2', 'frm_wash', 'beneficiaries_reached', 'Total Beneficiaries Reached', 'NUMBER', 'e.g. 105', 'Beneficiary Reach', 1, 1, null);
  insField.run('fld_w3', 'frm_wash', 'intervention_type', 'Intervention Type', 'SELECT', null, 'Activity Details', 1, 2, JSON.stringify(['Tap Connection', 'Check Dam', 'Chlorination Camp', 'Hygiene Workshop']));
  insField.run('fld_w4', 'frm_wash', 'water_quality_passed', 'Water Quality Test Passed', 'CHECKBOX', null, 'Outcome Check', 0, 3, null);
  insField.run('fld_w5', 'frm_wash', 'field_notes', 'Village Observations', 'TEXTAREA', 'Key community feedback...', 'Notes', 0, 4, null);

  insField.run('fld_s1', 'frm_shg', 'shg_members_trained', 'SHG Members Trained', 'NUMBER', 'e.g. 20', 'Training Output', 1, 0, null);
  insField.run('fld_s2', 'frm_shg', 'enterprise_sector', 'Enterprise Sector', 'SELECT', null, 'Enterprise Type', 1, 1, JSON.stringify(['Dairy & Livestock', 'Millet Processing', 'Kitchen Garden', 'Tailoring']));
  insField.run('fld_s3', 'frm_shg', 'avg_monthly_income', 'Avg Monthly Income (INR)', 'DECIMAL', 'e.g. 6500', 'Outcome & Impact', 1, 2, null);

  const insWidget = db.prepare(
    `INSERT INTO dashboard_widgets (id, organization_id, project_id, form_id, title, widget_type, metric_category, metric_field_key, aggregation, group_by_field_key, target_value, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insWidget.run('wid_1', 'org_sahyadri', 'prj_wash', 'frm_wash', 'Households Connected (Output)', 'KPI_CARD', 'OUTPUT', 'households_connected', 'SUM', null, 450, 0);
  insWidget.run('wid_2', 'org_sahyadri', 'prj_wash', 'frm_wash', 'Intervention Mix', 'DONUT_CHART', 'ACTIVITIES', '_count', 'COUNT', 'intervention_type', null, 1);
  insWidget.run('wid_3', 'org_sahyadri', 'prj_liv', 'frm_shg', 'SHG Members Trained (Impact)', 'KPI_CARD', 'IMPACT', 'shg_members_trained', 'SUM', null, 300, 2);
  insWidget.run('wid_4', 'org_sahyadri', 'prj_liv', 'frm_shg', 'SHG Members by Sector', 'BAR_CHART', 'OUTCOME', 'shg_members_trained', 'SUM', 'enterprise_sector', null, 3);

  // Sample Field Submissions across Villages & Dates
  const insSub = db.prepare(
    `INSERT INTO form_submissions (id, client_submission_id, organization_id, form_id, project_id, activity_id, village_id, submitted_by_id, reviewed_by_id, status, data_json, beneficiary_count, gps_lat, gps_lng, collected_at, synced_at, reviewed_at, review_notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const sampleSubs = [
    ['sub_1', 'org_sahyadri', 'frm_wash', 'prj_wash', 'act_tap', 'vil_velhe', 'usr_rahul', 'usr_meera', 'APPROVED', { households_connected: 65, beneficiaries_reached: 270, intervention_type: 'Tap Connection', water_quality_passed: true, field_notes: 'Ward 1 & 2 pipeline pressurized.' }, 270, 18.2945, 73.6352, '2026-09-14T10:30:00.000Z', 'Verified with gram panchayat register.'],
    ['sub_2', 'org_sahyadri', 'frm_wash', 'prj_wash', 'act_tap', 'vil_velhe', 'usr_rahul', 'usr_meera', 'APPROVED', { households_connected: 48, beneficiaries_reached: 196, intervention_type: 'Hygiene Workshop', water_quality_passed: true, field_notes: 'School sanitation committee formed.' }, 196, 18.2951, 73.6361, '2026-10-08T11:15:00.000Z', 'Approved.'],
    ['sub_3', 'org_sahyadri', 'frm_wash', 'prj_wash', 'act_checkdam', 'vil_panshet', 'usr_meera', 'usr_rohit', 'APPROVED', { households_connected: 54, beneficiaries_reached: 230, intervention_type: 'Check Dam', water_quality_passed: true, field_notes: 'Silt removal 85% complete.' }, 230, 18.3822, 73.6144, '2026-10-22T09:40:00.000Z', 'Approved after site visit.'],
    ['sub_4', 'org_sahyadri', 'frm_wash', 'prj_wash', 'act_tap', 'vil_paud', 'usr_rohit', 'usr_asha', 'APPROVED', { households_connected: 72, beneficiaries_reached: 310, intervention_type: 'Tap Connection', water_quality_passed: true, field_notes: 'Solar pump installed.' }, 310, 18.5261, 73.6122, '2026-11-05T14:20:00.000Z', 'Verified.'],
    ['sub_5', 'org_sahyadri', 'frm_wash', 'prj_wash', 'act_tap', 'vil_velhe', 'usr_rahul', null, 'SUBMITTED', { households_connected: 34, beneficiaries_reached: 142, intervention_type: 'Chlorination Camp', water_quality_passed: true, field_notes: 'Awaiting Reporting Officer sign-off.' }, 142, 18.2939, 73.6348, '2026-11-28T16:10:00.000Z', null],
    ['sub_6', 'org_sahyadri', 'frm_wash', 'prj_wash', 'act_checkdam', 'vil_panshet', 'usr_meera', null, 'SUBMITTED', { households_connected: 28, beneficiaries_reached: 118, intervention_type: 'Check Dam', water_quality_passed: false, field_notes: 'Needs follow-up water test.' }, 118, 18.3831, 73.6151, '2026-12-01T08:50:00.000Z', null],
    ['sub_7', 'org_sahyadri', 'frm_shg', 'prj_liv', 'act_shg', 'vil_menavali', 'usr_rohit', 'usr_asha', 'APPROVED', { shg_members_trained: 68, enterprise_sector: 'Millet Processing', avg_monthly_income: 7400 }, 68, 17.9514, 73.8452, '2026-10-18T12:00:00.000Z', 'Excellent SHG ledger quality.'],
    ['sub_8', 'org_sahyadri', 'frm_shg', 'prj_liv', 'act_shg', 'vil_paud', 'usr_rohit', 'usr_asha', 'APPROVED', { shg_members_trained: 55, enterprise_sector: 'Dairy & Livestock', avg_monthly_income: 8200 }, 55, 18.5270, 73.6130, '2026-11-12T15:30:00.000Z', 'Verified.'],
    ['sub_9', 'org_sahyadri', 'frm_shg', 'prj_liv', 'act_shg', 'vil_velhe', 'usr_meera', 'usr_rohit', 'APPROVED', { shg_members_trained: 42, enterprise_sector: 'Kitchen Garden', avg_monthly_income: 4800 }, 42, 18.2940, 73.6350, '2026-11-24T11:05:00.000Z', 'Approved.'],
  ] as const;

  for (const s of sampleSubs) {
    insSub.run(
      s[0],
      `seed_${s[0]}`,
      s[1],
      s[2],
      s[3],
      s[4],
      s[5],
      s[6],
      s[7],
      s[8],
      JSON.stringify(s[9]),
      s[10],
      s[11],
      s[12],
      s[13],
      s[13],
      s[7] ? s[13] : null,
      s[14]
    );
  }

  // Financial Transactions for Tenant 1
  const insFin = db.prepare(
    `INSERT INTO financial_transactions (id, organization_id, project_id, activity_id, type, category, amount, currency, transaction_date, voucher_number, vendor_or_donor, description, recorded_by_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, 'APPROVED')`
  );
  insFin.run('fin_1', 'org_sahyadri', 'prj_wash', null, 'FUND_GRANT', 'Donor Tranche 1', 2600000, '2026-02-01', 'GRN-2026-01', 'Tata Water Foundation', 'Q1-Q3 watershed & household tap grant disbursement', 'usr_vikram');
  insFin.run('fin_2', 'org_sahyadri', 'prj_wash', 'act_checkdam', 'EXPENDITURE', 'Civil Works & Desilting', 980000, '2026-09-20', 'VCH-2026-114', 'Sahyadri Earthmovers Co-op', 'Check dam masonry & trench excavation across Velhe & Panshet', 'usr_vikram');
  insFin.run('fin_3', 'org_sahyadri', 'prj_wash', 'act_tap', 'EXPENDITURE', 'Plumbing & Water Testing Kits', 640000, '2026-10-15', 'VCH-2026-142', 'JalTest Labs & Pipes', 'HDPE pipelines, brass valves, and field testing kits', 'usr_vikram');
  insFin.run('fin_4', 'org_sahyadri', 'prj_liv', null, 'FUND_GRANT', 'NABARD Grant Tranche', 1450000, '2026-04-05', 'GRN-2026-04', 'NABARD Rural Fund', 'Initial SHG revolving enterprise fund', 'usr_vikram');
  insFin.run('fin_5', 'org_sahyadri', 'prj_liv', 'act_shg', 'EXPENDITURE', 'Millet Mills & Seed Kits', 520000, '2026-10-29', 'VCH-2026-179', 'Krishi Udyog Kendra', 'Mini millet processing units and organic seed kits', 'usr_vikram');

  // Tenant 2: Vidarbha Jal Samiti (Proves strict multi-tenant separation)
  db.prepare(
    `INSERT INTO organizations (id, name, slug, registration_number, email, phone, district, state, country, status, subscription_tier, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'India', 'ACTIVE', 'STANDARD', ?)`
  ).run('org_vidarbha', 'Vidarbha Jal Samiti', 'vidarbha-jal', 'MH/WRD/2019/00912', 'info@vidarbhajal.org', '+91 7152 240112', 'Wardha', 'Maharashtra', now);

  insertUser.run('usr_sunita', 'org_vidarbha', 'sunita@vidarbhajal.org', demoPass, 'Sunita Deshpande', '+91 94221 55001', 'NGO_ADMIN', 'Executive Director', 1, null, now);
  db.prepare(`INSERT INTO districts (id, organization_id, name, state) VALUES (?, ?, ?, ?)`).run('dist_wardha', 'org_vidarbha', 'Wardha', 'Maharashtra');
  db.prepare(`INSERT INTO talukas (id, organization_id, district_id, name) VALUES (?, ?, ?, ?)`).run('tal_hinganghat', 'org_vidarbha', 'dist_wardha', 'Hinganghat');
  insVillage.run('vil_wadner', 'org_vidarbha', 'dist_wardha', 'tal_hinganghat', 'Wadner', 20.4712, 78.7911, 2100, 440);
  insProj.run('prj_v_pond', 'org_vidarbha', 'VJS-2026', 'Farm Pond Revival Mission', 'Micro-irrigation ponds for cotton & pulse farmers.', 'Agriculture & Water', 'Vidarbha CSR Collective', '2026-02-01', '2026-12-31', 1900000, 'usr_sunita', now);

  ensureDynamicModuleSeedData();
}

export function ensureDynamicModuleSeedData(): void {
  const hasSahyadri = db
    .prepare(`SELECT id FROM organizations WHERE id = 'org_sahyadri'`)
    .get();
  if (!hasSahyadri) return;

  const now = new Date().toISOString();

  // 1. Seed Grants & link existing financial transactions if grants table is empty
  const grantCount = db
    .prepare(`SELECT COUNT(*) AS cnt FROM grants WHERE organization_id = 'org_sahyadri'`)
    .get() as { cnt: number };

  if (grantCount.cnt === 0) {
    const hasWash = db.prepare(`SELECT id FROM projects WHERE id = 'prj_wash'`).get();
    const hasLiv = db.prepare(`SELECT id FROM projects WHERE id = 'prj_liv'`).get();
    const hasVikram = db.prepare(`SELECT id FROM users WHERE id = 'usr_vikram'`).get();
    const hasAsha = db.prepare(`SELECT id FROM users WHERE id = 'usr_asha'`).get();
    const creator = hasVikram ? 'usr_vikram' : hasAsha ? 'usr_asha' : null;

    if (creator && hasWash) {
      const insGrant = db.prepare(
        `INSERT INTO grants (id, organization_id, name, donor_name, budget_head, fund_type, sanctioned_amount, period_start, period_end, project_id, district_id, village_id, status, created_by_id, created_at)
         VALUES (?, 'org_sahyadri', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
      );
      insGrant.run(
        'grt_wash_civil',
        'Tata Water WASH Civil & Tap Grant 2026',
        'Tata Water Foundation',
        'Civil Works & Pipelines',
        'RESTRICTED',
        2600000,
        '2026-01-01',
        '2026-12-31',
        'prj_wash',
        'dist_pune',
        'vil_velhe',
        creator,
        now
      );
      if (hasLiv) {
        insGrant.run(
          'grt_nabard_shg',
          'NABARD Gram Sakhi Enterprise Grant',
          'NABARD Rural Fund',
          'SHG Equipment & Training',
          'RESTRICTED',
          1450000,
          '2026-03-01',
          '2027-02-28',
          'prj_liv',
          'dist_satara',
          'vil_menavali',
          creator,
          now
        );
      }
      insGrant.run(
        'grt_core_ops',
        'General Corpus & Field Operations Fund',
        'Individual Philanthropy Corpus',
        'Field Logistics & Governance',
        'UNRESTRICTED',
        850000,
        '2026-01-01',
        '2026-12-31',
        'prj_wash',
        'dist_pune',
        null,
        creator,
        now
      );

      // Backfill existing seeded expenditures to link cleanly to the grants
      db.prepare(
        `UPDATE financial_transactions SET grant_id = 'grt_wash_civil', budget_head = 'Civil Works & Pipelines', fund_type = 'RESTRICTED', district_id = 'dist_pune', village_id = 'vil_velhe', payment_mode = 'NEFT_RTGS', status = 'PAID', approved_by_id = ? WHERE id IN ('fin_2', 'fin_3') AND grant_id IS NULL`
      ).run(hasAsha ? 'usr_asha' : creator);
      db.prepare(
        `UPDATE financial_transactions SET grant_id = 'grt_nabard_shg', budget_head = 'SHG Equipment & Training', fund_type = 'RESTRICTED', district_id = 'dist_satara', village_id = 'vil_menavali', payment_mode = 'PFMS', status = 'APPROVED', approved_by_id = ? WHERE id = 'fin_5' AND grant_id IS NULL`
      ).run(hasAsha ? 'usr_asha' : creator);
    }
  }

  // 2. Seed Daily Activity Entries if table is empty
  const actEntryCount = db
    .prepare(`SELECT COUNT(*) AS cnt FROM daily_activity_entries WHERE organization_id = 'org_sahyadri'`)
    .get() as { cnt: number };

  if (actEntryCount.cnt === 0) {
    const hasTgt1 = db.prepare(`SELECT id FROM targets WHERE id = 'tgt_1'`).get();
    const hasTgt2 = db.prepare(`SELECT id FROM targets WHERE id = 'tgt_2'`).get();
    const hasTgt3 = db.prepare(`SELECT id FROM targets WHERE id = 'tgt_3'`).get();
    const hasRahul = db.prepare(`SELECT id FROM users WHERE id = 'usr_rahul'`).get();
    const hasMeera = db.prepare(`SELECT id FROM users WHERE id = 'usr_meera'`).get();
    const hasRohit = db.prepare(`SELECT id FROM users WHERE id = 'usr_rohit'`).get();

    const insDaily = db.prepare(
      `INSERT INTO daily_activity_entries (id, client_entry_id, organization_id, entry_mode, target_id, project_id, activity_id, geo_level, district_id, taluka_id, village_id, activity_date, target_qty, achieved_qty, target_beneficiaries, beneficiaries_count, exceeded_target_warning, remarks, gps_lat, gps_lng, submitted_by_id, status, created_at)
       VALUES (?, ?, 'org_sahyadri', ?, ?, ?, ?, 'VILLAGE', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
    );

    if (hasTgt1 && hasRahul) {
      insDaily.run(
        'dae_1',
        'seed_dae_1',
        'DAILY',
        'tgt_1',
        'prj_wash',
        'act_tap',
        'dist_pune',
        'tal_velhe',
        'vil_velhe',
        '2026-10-12',
        450,
        42,
        1800,
        175,
        'Completed Ward 1 household tap installations and pressure test.',
        18.2945,
        73.6352,
        'usr_rahul',
        'APPROVED',
        '2026-10-12T15:30:00.000Z'
      );
      insDaily.run(
        'dae_2',
        'seed_dae_2',
        'ACTIVITY',
        'tgt_1',
        'prj_wash',
        'act_tap',
        'dist_pune',
        'tal_velhe',
        'vil_velhe',
        '2026-11-18',
        450,
        36,
        1800,
        148,
        'Hygiene sensitization and tap valve commissioning in Velhe Budruk.',
        18.2951,
        73.6360,
        'usr_rahul',
        'SUBMITTED',
        '2026-11-18T14:20:00.000Z'
      );
    }
    if (hasTgt2 && hasMeera) {
      insDaily.run(
        'dae_3',
        'seed_dae_3',
        'ACTIVITY',
        'tgt_2',
        'prj_wash',
        'act_checkdam',
        'dist_pune',
        'tal_velhe',
        'vil_panshet',
        '2026-11-02',
        40,
        14,
        950,
        320,
        'Desilted 14 contour recharge trenches above Panshet catchment.',
        18.3822,
        73.6144,
        'usr_meera',
        'APPROVED',
        '2026-11-02T16:10:00.000Z'
      );
    }
    if (hasTgt3 && hasRohit) {
      insDaily.run(
        'dae_4',
        'seed_dae_4',
        'DAILY',
        'tgt_3',
        'prj_liv',
        'act_shg',
        'dist_satara',
        'tal_wai',
        'vil_menavali',
        '2026-11-21',
        300,
        64,
        300,
        64,
        'Enrolled 5 new women SHGs into millet processing enterprise cohort.',
        17.9514,
        73.8452,
        'usr_rohit',
        'APPROVED',
        '2026-11-21T12:00:00.000Z'
      );
    }
  }

  // 3. Seed one sample Scheduled Report if empty
  const schedCount = db
    .prepare(`SELECT COUNT(*) AS cnt FROM scheduled_reports WHERE organization_id = 'org_sahyadri'`)
    .get() as { cnt: number };

  if (schedCount.cnt === 0) {
    const hasAsha = db.prepare(`SELECT id FROM users WHERE id = 'usr_asha'`).get();
    if (hasAsha) {
      db.prepare(
        `INSERT INTO scheduled_reports (id, organization_id, report_key, report_title, frequency, recipients_json, format, filters_json, is_active, created_by_id, next_run_at, created_at)
         VALUES ('sch_1', 'org_sahyadri', 'module1_activities', 'Weekly Projects & Targets Field Progress', 'WEEKLY', ?, 'EXCEL', '{}', 1, 'usr_asha', '2026-12-14T08:00:00.000Z', ?)`
      ).run(JSON.stringify(['asha@sahyadri.org', 'rohit@sahyadri.org']), now);
    }
  }
}

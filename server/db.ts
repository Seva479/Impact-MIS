import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, registerSessionStore, type TokenPayload } from './auth.ts';
import type { AuthUser, SystemRole } from '../src/types/mis.ts';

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

  CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    organization_id TEXT,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS revoked_sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );
`);

registerSessionStore({
  saveSession(tokenHash: string, payload: TokenPayload) {
    db.prepare(
      `INSERT OR REPLACE INTO user_sessions (token_hash, user_id, role, organization_id, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      tokenHash,
      payload.userId,
      payload.role,
      payload.organizationId,
      payload.exp,
      new Date().toISOString()
    );
  },
  findSession(tokenHash: string): TokenPayload | null {
    const row = db
      .prepare(
        `SELECT user_id, role, organization_id, expires_at
         FROM user_sessions
         WHERE token_hash = ? AND expires_at > ?`
      )
      .get(tokenHash, Date.now()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      userId: String(row.user_id),
      role: String(row.role) as SystemRole,
      organizationId: row.organization_id ? String(row.organization_id) : null,
      exp: Number(row.expires_at),
    };
  },
  touchSession(tokenHash: string, newExp: number) {
    db.prepare(`UPDATE user_sessions SET expires_at = ? WHERE token_hash = ?`).run(
      newExp,
      tokenHash
    );
  },
  deleteSession(tokenHash: string) {
    db.prepare(`DELETE FROM user_sessions WHERE token_hash = ?`).run(tokenHash);
  },
  revokeHash(tokenHash: string, expiresAt: number) {
    db.prepare(
      `INSERT OR REPLACE INTO revoked_sessions (token_hash, expires_at) VALUES (?, ?)`
    ).run(tokenHash, expiresAt);
  },
  isRevoked(tokenHash: string): boolean {
    const row = db
      .prepare(`SELECT 1 FROM revoked_sessions WHERE token_hash = ? AND expires_at > ?`)
      .get(tokenHash, Date.now());
    return Boolean(row);
  },
  pruneExpiredSessions(nowMs: number) {
    db.prepare(`DELETE FROM user_sessions WHERE expires_at <= ?`).run(nowMs);
    db.prepare(`DELETE FROM revoked_sessions WHERE expires_at <= ?`).run(nowMs);
  },
});

// Idempotent migrations for pre-existing databases
(function ensureExtendedColumns() {
  const orgCols = new Set(
    (db.prepare(`PRAGMA table_info(organizations)`).all() as { name: string }[]).map((c) => c.name)
  );
  if (!orgCols.has('logo_url')) db.exec(`ALTER TABLE organizations ADD COLUMN logo_url TEXT`);
  if (!orgCols.has('photo_url')) db.exec(`ALTER TABLE organizations ADD COLUMN photo_url TEXT`);
  if (!orgCols.has('storage_mode')) {
    db.exec(`ALTER TABLE organizations ADD COLUMN storage_mode TEXT NOT NULL DEFAULT 'GOOGLE_DRIVE_ONLY'`);
  }
  if (!orgCols.has('drive_email')) db.exec(`ALTER TABLE organizations ADD COLUMN drive_email TEXT`);
  if (!orgCols.has('drive_folder_id')) db.exec(`ALTER TABLE organizations ADD COLUMN drive_folder_id TEXT`);
  if (!orgCols.has('drive_folder_name')) db.exec(`ALTER TABLE organizations ADD COLUMN drive_folder_name TEXT`);
  if (!orgCols.has('drive_auto_backup')) {
    db.exec(`ALTER TABLE organizations ADD COLUMN drive_auto_backup INTEGER NOT NULL DEFAULT 1`);
  }
  if (!orgCols.has('last_drive_backup_at')) {
    db.exec(`ALTER TABLE organizations ADD COLUMN last_drive_backup_at TEXT`);
  }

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
  if (!finCols.has('uc_category')) db.exec(`ALTER TABLE financial_transactions ADD COLUMN uc_category TEXT`);

  db.exec(`
    CREATE TABLE IF NOT EXISTS uc_budget_heads (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      uc_category TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(organization_id, name)
    );
  `);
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

export function cleanupOrphanedRecords(): void {
  const fkViolations = db.prepare(`PRAGMA foreign_key_check`).all();
  if (fkViolations.length === 0) return;

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec(`
      DELETE FROM form_submissions WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR form_id NOT IN (SELECT id FROM form_templates)
        OR project_id NOT IN (SELECT id FROM projects)
        OR submitted_by_id NOT IN (SELECT id FROM users);
      DELETE FROM bulk_import_jobs WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR form_id NOT IN (SELECT id FROM form_templates)
        OR uploaded_by_id NOT IN (SELECT id FROM users);
      DELETE FROM form_fields WHERE form_id NOT IN (SELECT id FROM form_templates);
      DELETE FROM dashboard_widgets WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR form_id NOT IN (SELECT id FROM form_templates);
      DELETE FROM daily_activity_entries WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR target_id NOT IN (SELECT id FROM targets)
        OR project_id NOT IN (SELECT id FROM projects)
        OR submitted_by_id NOT IN (SELECT id FROM users);
      DELETE FROM financial_transactions WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR project_id NOT IN (SELECT id FROM projects)
        OR recorded_by_id NOT IN (SELECT id FROM users);
      DELETE FROM grants WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR project_id NOT IN (SELECT id FROM projects)
        OR created_by_id NOT IN (SELECT id FROM users);
      DELETE FROM scheduled_reports WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR created_by_id NOT IN (SELECT id FROM users);
      DELETE FROM analytical_reports WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR generated_by_id NOT IN (SELECT id FROM users);
      DELETE FROM user_assignments WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR user_id NOT IN (SELECT id FROM users)
        OR (project_id IS NOT NULL AND project_id NOT IN (SELECT id FROM projects))
        OR (district_id IS NOT NULL AND district_id NOT IN (SELECT id FROM districts))
        OR (taluka_id IS NOT NULL AND taluka_id NOT IN (SELECT id FROM talukas))
        OR (village_id IS NOT NULL AND village_id NOT IN (SELECT id FROM villages));
      DELETE FROM targets WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR project_id NOT IN (SELECT id FROM projects);
      DELETE FROM activities WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR project_id NOT IN (SELECT id FROM projects);
      DELETE FROM form_templates WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR project_id NOT IN (SELECT id FROM projects)
        OR created_by_id NOT IN (SELECT id FROM users);
      DELETE FROM projects WHERE organization_id NOT IN (SELECT id FROM organizations);
      DELETE FROM villages WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR district_id NOT IN (SELECT id FROM districts)
        OR taluka_id NOT IN (SELECT id FROM talukas);
      DELETE FROM talukas WHERE organization_id NOT IN (SELECT id FROM organizations)
        OR district_id NOT IN (SELECT id FROM districts);
      DELETE FROM districts WHERE organization_id NOT IN (SELECT id FROM organizations);
      DELETE FROM user_sessions WHERE user_id NOT IN (SELECT id FROM users);
      DELETE FROM users WHERE organization_id IS NOT NULL AND organization_id NOT IN (SELECT id FROM organizations);
    `);
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function seedDatabaseIfEmpty(): void {
  cleanupOrphanedRecords();
  ensureSuperAdminGoogleAccount();
}

export function ensureDynamicModuleSeedData(): void {
  // Intentionally empty: default/hardcoded NGO seed data has been removed.
  // All NGOs and workspace data are created by administrators and persisted in Firebase Firestore.
}

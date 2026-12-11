import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.ts';
import { exportWorkspaceChunks, restoreWorkspaceChunks } from './cloudBackup.ts';

function createTestSchema(db: DatabaseSync) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE organizations (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
      registration_number TEXT, pan_or_tax_id TEXT, email TEXT NOT NULL,
      phone TEXT, website TEXT, mission TEXT, vision TEXT, address_line1 TEXT,
      city TEXT, district TEXT, state TEXT, country TEXT NOT NULL DEFAULT 'India',
      postal_code TEXT, status TEXT NOT NULL DEFAULT 'ACTIVE',
      subscription_tier TEXT NOT NULL DEFAULT 'STANDARD',
      logo_url TEXT, photo_url TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE users (
      id TEXT PRIMARY KEY, organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
      email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, full_name TEXT NOT NULL,
      phone TEXT, role TEXT NOT NULL, designation TEXT,
      is_reporting_officer INTEGER NOT NULL DEFAULT 0,
      reporting_to_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );
    CREATE TABLE districts (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, name TEXT NOT NULL, state TEXT, UNIQUE(organization_id, name));
    CREATE TABLE talukas (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, district_id TEXT NOT NULL REFERENCES districts(id) ON DELETE CASCADE, name TEXT NOT NULL, UNIQUE(organization_id, district_id, name));
    CREATE TABLE villages (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, district_id TEXT NOT NULL REFERENCES districts(id) ON DELETE CASCADE, taluka_id TEXT NOT NULL REFERENCES talukas(id) ON DELETE CASCADE, name TEXT NOT NULL, latitude REAL, longitude REAL, population INTEGER, total_households INTEGER, UNIQUE(organization_id, taluka_id, name));
    CREATE TABLE projects (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, code TEXT NOT NULL, name TEXT NOT NULL, description TEXT, sector TEXT, donor_name TEXT, start_date TEXT NOT NULL, end_date TEXT, total_budget REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'INR', status TEXT NOT NULL DEFAULT 'ACTIVE', manager_id TEXT REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL, UNIQUE(organization_id, code));
    CREATE TABLE activities (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, code TEXT, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'Count', category TEXT NOT NULL DEFAULT 'ACTIVITY');
    CREATE TABLE targets (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, activity_id TEXT REFERENCES activities(id) ON DELETE SET NULL, village_id TEXT REFERENCES villages(id) ON DELETE SET NULL, geo_level TEXT NOT NULL DEFAULT 'VILLAGE', level TEXT NOT NULL DEFAULT 'OUTPUT', title TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'Count', target_quantity REAL NOT NULL DEFAULT 0, target_beneficiaries INTEGER NOT NULL DEFAULT 0, period_start TEXT NOT NULL, period_end TEXT NOT NULL);
    CREATE TABLE user_assignments (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, project_id TEXT, district_id TEXT, taluka_id TEXT, village_id TEXT, can_view INTEGER NOT NULL DEFAULT 1, can_submit INTEGER NOT NULL DEFAULT 1, can_verify INTEGER NOT NULL DEFAULT 0, assigned_at TEXT NOT NULL);
    CREATE TABLE grants (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, name TEXT NOT NULL, donor_name TEXT NOT NULL, budget_head TEXT NOT NULL, fund_type TEXT NOT NULL DEFAULT 'RESTRICTED', sanctioned_amount REAL NOT NULL DEFAULT 0, period_start TEXT NOT NULL, period_end TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, district_id TEXT, village_id TEXT, status TEXT NOT NULL DEFAULT 'ACTIVE', created_by_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL);
    CREATE TABLE financial_transactions (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, activity_id TEXT, grant_id TEXT, budget_head TEXT, fund_type TEXT NOT NULL DEFAULT 'RESTRICTED', village_id TEXT, district_id TEXT, payment_mode TEXT, receipt_url TEXT, approved_by_id TEXT, type TEXT NOT NULL, category TEXT NOT NULL, amount REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'INR', transaction_date TEXT NOT NULL, voucher_number TEXT, vendor_or_donor TEXT, description TEXT, recorded_by_id TEXT NOT NULL REFERENCES users(id), status TEXT NOT NULL DEFAULT 'APPROVED');
    CREATE TABLE daily_activity_entries (id TEXT PRIMARY KEY, client_entry_id TEXT, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, entry_mode TEXT NOT NULL DEFAULT 'DAILY', target_id TEXT NOT NULL REFERENCES targets(id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, activity_id TEXT, geo_level TEXT NOT NULL DEFAULT 'VILLAGE', district_id TEXT, taluka_id TEXT, village_id TEXT, activity_date TEXT NOT NULL, target_qty REAL NOT NULL DEFAULT 0, achieved_qty REAL NOT NULL DEFAULT 0, target_beneficiaries INTEGER NOT NULL DEFAULT 0, beneficiaries_count INTEGER NOT NULL DEFAULT 0, exceeded_target_warning INTEGER NOT NULL DEFAULT 0, remarks TEXT, gps_lat REAL, gps_lng REAL, photo_url TEXT, submitted_by_id TEXT NOT NULL REFERENCES users(id), status TEXT NOT NULL DEFAULT 'SUBMITTED', reviewed_by_id TEXT, reviewed_at TEXT, review_notes TEXT, created_at TEXT NOT NULL);
    CREATE TABLE form_templates (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, activity_id TEXT, title TEXT NOT NULL, description TEXT, version INTEGER NOT NULL DEFAULT 1, is_published INTEGER NOT NULL DEFAULT 1, source_type TEXT NOT NULL DEFAULT 'BUILDER', created_by_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL);
    CREATE TABLE form_fields (id TEXT PRIMARY KEY, form_id TEXT NOT NULL REFERENCES form_templates(id) ON DELETE CASCADE, field_key TEXT NOT NULL, label TEXT NOT NULL, field_type TEXT NOT NULL, placeholder TEXT, help_text TEXT, section_title TEXT, is_required INTEGER NOT NULL DEFAULT 0, order_index INTEGER NOT NULL, options_json TEXT);
    CREATE TABLE dashboard_widgets (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, project_id TEXT, form_id TEXT NOT NULL REFERENCES form_templates(id) ON DELETE CASCADE, title TEXT NOT NULL, widget_type TEXT NOT NULL, metric_category TEXT NOT NULL, metric_field_key TEXT NOT NULL, aggregation TEXT NOT NULL DEFAULT 'SUM', group_by_field_key TEXT, target_value REAL, sort_order INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE form_submissions (id TEXT PRIMARY KEY, client_submission_id TEXT, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, form_id TEXT NOT NULL REFERENCES form_templates(id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, activity_id TEXT, village_id TEXT, submitted_by_id TEXT NOT NULL REFERENCES users(id), reviewed_by_id TEXT, bulk_import_job_id TEXT, status TEXT NOT NULL DEFAULT 'SUBMITTED', data_json TEXT NOT NULL, beneficiary_count INTEGER NOT NULL DEFAULT 0, gps_lat REAL, gps_lng REAL, collected_at TEXT NOT NULL, synced_at TEXT, reviewed_at TEXT, review_notes TEXT);
    CREATE TABLE scheduled_reports (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, report_key TEXT NOT NULL, report_title TEXT NOT NULL, frequency TEXT NOT NULL DEFAULT 'WEEKLY', recipients_json TEXT NOT NULL, format TEXT NOT NULL DEFAULT 'EXCEL', filters_json TEXT NOT NULL DEFAULT '{}', is_active INTEGER NOT NULL DEFAULT 1, created_by_id TEXT NOT NULL REFERENCES users(id), next_run_at TEXT NOT NULL, created_at TEXT NOT NULL);
  `);
}

test('exportWorkspaceChunks and restoreWorkspaceChunks survive complete database wipe with zero FK violations', () => {
  const sourceDb = new DatabaseSync(':memory:');
  createTestSchema(sourceDb);

  const now = '2026-12-10T00:00:00.000Z';
  const pwHash = hashPassword('NgoSecret#2026');

  sourceDb
    .prepare(`INSERT INTO organizations (id, name, slug, email, created_at) VALUES ('org_1', 'Sarathi NGO', 'sarathi', 'admin@sarathi.org', ?)`)
    .run(now);
  sourceDb
    .prepare(`INSERT INTO users (id, organization_id, email, password_hash, full_name, role, is_reporting_officer, created_at) VALUES ('usr_1', 'org_1', 'admin@sarathi.org', ?, 'Sarathi Admin', 'NGO_ADMIN', 1, ?)`)
    .run(pwHash, now);
  sourceDb
    .prepare(`INSERT INTO districts (id, organization_id, name, state) VALUES ('dst_1', 'org_1', 'Pune', 'Maharashtra')`)
    .run();
  sourceDb
    .prepare(`INSERT INTO talukas (id, organization_id, district_id, name) VALUES ('tlk_1', 'org_1', 'dst_1', 'Velhe')`)
    .run();
  sourceDb
    .prepare(`INSERT INTO villages (id, organization_id, district_id, taluka_id, name) VALUES ('vlg_1', 'org_1', 'dst_1', 'tlk_1', 'Panshet')`)
    .run();
  sourceDb
    .prepare(`INSERT INTO projects (id, organization_id, code, name, start_date, total_budget, created_at) VALUES ('prj_1', 'org_1', 'WAT-01', 'Clean Water', '2026-01-01', 500000, ?)`)
    .run(now);
  sourceDb
    .prepare(`INSERT INTO grants (id, organization_id, name, donor_name, budget_head, sanctioned_amount, period_start, period_end, project_id, created_by_id, created_at) VALUES ('grt_1', 'org_1', 'Water Grant', 'Tata Trusts', 'Civil Works', 500000, '2026-01-01', '2026-12-31', 'prj_1', 'usr_1', ?)`)
    .run(now);
  sourceDb
    .prepare(`INSERT INTO financial_transactions (id, organization_id, project_id, grant_id, budget_head, type, category, amount, transaction_date, voucher_number, recorded_by_id, status) VALUES ('fin_1', 'org_1', 'prj_1', 'grt_1', 'Civil Works', 'EXPENDITURE', 'Civil Works', 24500, '2026-12-09', 'VCH-001', 'usr_1', 'SUBMITTED')`)
    .run();
  sourceDb
    .prepare(`INSERT INTO form_templates (id, organization_id, project_id, title, created_by_id, created_at) VALUES ('frm_1', 'org_1', 'prj_1', 'Health Camp', 'usr_1', ?)`)
    .run(now);
  sourceDb
    .prepare(`INSERT INTO form_fields (id, form_id, field_key, label, field_type, is_required, order_index) VALUES ('fld_1', 'frm_1', 'beneficiaries', 'Beneficiaries', 'NUMBER', 1, 0)`)
    .run();
  sourceDb
    .prepare(`INSERT INTO form_submissions (id, client_submission_id, organization_id, form_id, project_id, village_id, submitted_by_id, data_json, beneficiary_count, collected_at) VALUES ('sub_1', 'cli_1', 'org_1', 'frm_1', 'prj_1', 'vlg_1', 'usr_1', '{"beneficiaries":42}', 42, ?)`)
    .run(now);

  const exported = exportWorkspaceChunks(sourceDb);
  assert.equal(exported.totalRows, 11);
  assert.ok(exported.chunks.length >= 10);

  // Simulate Render container restart with fresh wiped SQLite DB + placeholder admin stub
  const freshDb = new DatabaseSync(':memory:');
  createTestSchema(freshDb);
  freshDb
    .prepare(`INSERT INTO organizations (id, name, slug, email, created_at) VALUES ('org_1', 'Sarathi NGO', 'sarathi', 'admin@sarathi.org', ?)`)
    .run(now);
  freshDb
    .prepare(`INSERT INTO users (id, organization_id, email, password_hash, full_name, role, is_reporting_officer, created_at) VALUES ('usr_placeholder', 'org_1', 'admin@sarathi.org', 'locked', 'Placeholder', 'NGO_ADMIN', 1, ?)`)
    .run(now);

  // Restore chunks in reversed order to verify dependency sorting works!
  const restored = restoreWorkspaceChunks(freshDb, [...exported.chunks].reverse());
  assert.equal(restored.restoredRows, 10); // org_1 already existed; 10 rows restored including replaced usr_1!

  // Verify foreign key integrity
  const fkErrors = freshDb.prepare(`PRAGMA foreign_key_check`).all();
  assert.equal(fkErrors.length, 0);

  // Verify original user ID & password hash survived (placeholder replaced!)
  const restoredUser = freshDb
    .prepare(`SELECT id, password_hash FROM users WHERE email = 'admin@sarathi.org'`)
    .get() as { id: string; password_hash: string };
  assert.equal(restoredUser.id, 'usr_1');
  assert.equal(restoredUser.password_hash, pwHash);

  // Verify expenditure & custom form submission restored cleanly
  const finRow = freshDb
    .prepare(`SELECT amount, voucher_number FROM financial_transactions WHERE id = 'fin_1'`)
    .get() as { amount: number; voucher_number: string };
  assert.equal(finRow.amount, 24500);
  assert.equal(finRow.voucher_number, 'VCH-001');

  const subRow = freshDb
    .prepare(`SELECT beneficiary_count, data_json FROM form_submissions WHERE id = 'sub_1'`)
    .get() as { beneficiary_count: number; data_json: string };
  assert.equal(subRow.beneficiary_count, 42);
  assert.equal(subRow.data_json, '{"beneficiaries":42}');

  // Idempotency check: second restore inserts 0 duplicates
  const second = restoreWorkspaceChunks(freshDb, exported.chunks);
  assert.equal(second.restoredRows, 0);
});

test('locked: placeholder users are never exported and real credentials overwrite same-ID or different-ID locked placeholders', () => {
  const now = new Date().toISOString();
  const realHash = hashPassword('MyRealPass@2026');

  const sourceDb = new DatabaseSync(':memory:');
  createTestSchema(sourceDb);
  sourceDb
    .prepare(`INSERT INTO organizations (id, name, slug, email, created_at) VALUES ('org_2', 'Test NGO', 'test-ngo', 'info@test.org', ?)`)
    .run(now);
  sourceDb
    .prepare(`INSERT INTO users (id, organization_id, email, password_hash, full_name, role, is_reporting_officer, created_at) VALUES ('usr_real', 'org_2', 'real@test.org', ?, 'Real Admin', 'NGO_ADMIN', 1, ?)`)
    .run(realHash, now);
  sourceDb
    .prepare(`INSERT INTO users (id, organization_id, email, password_hash, full_name, role, is_reporting_officer, created_at) VALUES ('usr_locked', 'org_2', 'locked@test.org', 'locked:abc:def', 'Locked Placeholder', 'NGO_ADMIN', 1, ?)`)
    .run(now);

  const exported = exportWorkspaceChunks(sourceDb);
  const userChunks = exported.chunks.filter((c) => c.tableName === 'users');
  assert.equal(userChunks.length, 1);
  assert.equal(userChunks[0].rows.length, 1, 'locked: placeholder must not be exported');
  assert.equal(userChunks[0].rows[0].id, 'usr_real');

  // Target DB has SAME id with a locked: placeholder password
  const targetDb = new DatabaseSync(':memory:');
  createTestSchema(targetDb);
  targetDb
    .prepare(`INSERT INTO organizations (id, name, slug, email, created_at) VALUES ('org_2', 'Test NGO', 'test-ngo', 'info@test.org', ?)`)
    .run(now);
  targetDb
    .prepare(`INSERT INTO users (id, organization_id, email, password_hash, full_name, role, is_reporting_officer, created_at) VALUES ('usr_real', 'org_2', 'real@test.org', 'locked:xyz:123', 'Placeholder', 'NGO_ADMIN', 1, ?)`)
    .run(now);

  const res = restoreWorkspaceChunks(targetDb, exported.chunks);
  assert.equal(res.restoredRows, 1);
  const upgraded = targetDb
    .prepare(`SELECT password_hash FROM users WHERE id = 'usr_real'`)
    .get() as { password_hash: string };
  assert.equal(upgraded.password_hash, realHash);
});

test('GOOGLE_DRIVE_ONLY organizations are strictly excluded from central Firebase/Cloud sync while single-NGO Drive backup/restore enforces tenant isolation', async () => {
  const { exportOrganizationBackup, restoreOrganizationBackup, isOrgPrivateDriveOnly } = await import(
    './cloudBackup.ts'
  );
  const now = '2026-12-11T00:00:00.000Z';
  const pwHash = hashPassword('DrivePass#2026');

  const sourceDb = new DatabaseSync(':memory:');
  createTestSchema(sourceDb);
  sourceDb.exec(`ALTER TABLE organizations ADD COLUMN storage_mode TEXT NOT NULL DEFAULT 'GOOGLE_DRIVE_ONLY'`);

  // Org A: Private Google Drive Only
  sourceDb
    .prepare(
      `INSERT INTO organizations (id, name, slug, email, storage_mode, created_at)
       VALUES ('org_private', 'Private Drive NGO', 'private-ngo', 'admin@private.org', 'GOOGLE_DRIVE_ONLY', ?)`
    )
    .run(now);
  sourceDb
    .prepare(
      `INSERT INTO users (id, organization_id, email, password_hash, full_name, role, is_reporting_officer, created_at)
       VALUES ('usr_priv', 'org_private', 'admin@private.org', ?, 'Private Admin', 'NGO_ADMIN', 1, ?)`
    )
    .run(pwHash, now);
  sourceDb
    .prepare(
      `INSERT INTO projects (id, organization_id, code, name, start_date, total_budget, created_at)
       VALUES ('prj_priv', 'org_private', 'PRIV-01', 'Private Soil Program', '2026-01-01', 200000, ?)`
    )
    .run(now);

  // Org B: Cloud Sync Enabled
  sourceDb
    .prepare(
      `INSERT INTO organizations (id, name, slug, email, storage_mode, created_at)
       VALUES ('org_cloud', 'Cloud NGO', 'cloud-ngo', 'admin@cloud.org', 'CLOUD_SYNC', ?)`
    )
    .run(now);
  sourceDb
    .prepare(
      `INSERT INTO projects (id, organization_id, code, name, start_date, total_budget, created_at)
       VALUES ('prj_cloud', 'org_cloud', 'CLD-01', 'Cloud Water Program', '2026-01-01', 300000, ?)`
    )
    .run(now);

  assert.equal(isOrgPrivateDriveOnly(sourceDb, 'org_private'), true);
  assert.equal(isOrgPrivateDriveOnly(sourceDb, 'org_cloud'), false);

  // 1. Central Firebase Firestore export MUST NOT contain any rows from org_private
  const centralExport = exportWorkspaceChunks(sourceDb);
  const centralNgoIds = new Set(centralExport.chunks.map((c) => c.ngoId));
  assert.equal(centralNgoIds.has('org_private'), false);
  assert.equal(centralNgoIds.has('org_cloud'), true);

  // 1b. Durable Cloud SQL server backing store export (excludePrivateDriveOrgs: false)
  // MUST include ALL organizations so ephemeral container restarts NEVER wipe NGO data!
  const durableServerExport = exportWorkspaceChunks(sourceDb, { excludePrivateDriveOrgs: false });
  const durableNgoIds = new Set(durableServerExport.chunks.map((c) => c.ngoId));
  assert.equal(durableNgoIds.has('org_private'), true);
  assert.equal(durableNgoIds.has('org_cloud'), true);

  // 2. Single-NGO export for org_private exports ONLY org_private rows
  const privBundle = exportOrganizationBackup(sourceDb, 'org_private');
  assert.equal(privBundle.organizationId, 'org_private');
  assert.equal(privBundle.totalRows, 3); // org + user + project
  assert.ok(privBundle.chunks.every((c) => c.ngoId === 'org_private'));

  // 3. Restoring a tampered payload containing cross-tenant rows into org_private rejects other org rows
  const targetDb = new DatabaseSync(':memory:');
  createTestSchema(targetDb);
  targetDb.exec(`ALTER TABLE organizations ADD COLUMN storage_mode TEXT NOT NULL DEFAULT 'GOOGLE_DRIVE_ONLY'`);
  targetDb
    .prepare(
      `INSERT INTO organizations (id, name, slug, email, storage_mode, created_at)
       VALUES ('org_private', 'Private Drive NGO', 'private-ngo', 'admin@private.org', 'GOOGLE_DRIVE_ONLY', ?)`
    )
    .run(now);

  const mixedChunks = [
    ...privBundle.chunks,
    ...exportOrganizationBackup(sourceDb, 'org_cloud').chunks,
  ];
  const restoreRes = restoreOrganizationBackup(targetDb, 'org_private', mixedChunks);
  assert.equal(restoreRes.restoredRows, 2); // usr_priv + prj_priv (org_private already exists)
  assert.equal(restoreRes.rejectedCrossTenantRows, 2); // org_cloud + prj_cloud rejected!

  const cloudProjectCount = targetDb
    .prepare(`SELECT COUNT(*) AS cnt FROM projects WHERE organization_id = 'org_cloud'`)
    .get() as { cnt: number };
  assert.equal(cloudProjectCount.cnt, 0);
});


